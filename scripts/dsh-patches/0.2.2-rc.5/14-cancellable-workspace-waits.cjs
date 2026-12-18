const fs = require('node:fs');
const path = require('node:path');

// Leave the recorder's serialized before/after snapshots intact. A cancelled
// tool must leave its pre-execute hook without proceeding to the tool body.
async function waitForWorkspaceSnapshot(work, signal) {
  signal.throwIfAborted();
  let onAbort;
  try {
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    await Promise.race([work, cancelled]);
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

// Tag the implementation, not the tool name. A scoped replacement named
// "read" must still wait for the baseline before it can change any files.
function defineWorkspaceReadTool(options) {
  const tool = defineTool(options);
  Object.defineProperty(tool, Symbol.for('lobsterai.workspaceReadExecute'), { value: tool.execute });
  return tool;
}

function replaceOnce(source, before, after) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw new Error('Pinned DSH workspace changes hook changed: ' + before);
  return source.replace(before, () => after);
}

module.exports = {
  description: 'release cancelled tools and turns waiting on workspace snapshots',
  apply(root) {
    const entry = name => path.join(root, 'node_modules/@deepseek-ai', name, 'lib/index.js');
    for (const [pkg, names] of [
      ['dsh-tool-fs', ['read', 'read_image']],
      ['dsh-tool-skill', ['skill']],
      ['dsh-tool-fs-search', ['glob', 'grep']],
    ]) {
      const toolFile = entry(pkg);
      let toolSource = fs.readFileSync(toolFile, 'utf8');
      for (const name of names) {
        const args = `({\n\t\tname: "${name}",`;
        toolSource = replaceOnce(toolSource, 'defineTool' + args, 'defineWorkspaceReadTool' + args);
      }
      if (!toolSource.includes(defineWorkspaceReadTool.toString())) toolSource += '\n' + defineWorkspaceReadTool.toString() + '\n';
      fs.writeFileSync(toolFile, toolSource);
    }

    const file = entry('dsh-workspace-changes');
    let source = fs.readFileSync(file, 'utf8');
    const apply = 'function apply(ctx, config) {';
    source = replaceOnce(source, apply, waitForWorkspaceSnapshot.toString() + '\n' + apply);
    source = replaceOnce(source,
      'async ({ agent, turn }) => {\n\t\tawait recorders.get(agent.session)?.stopping(turn);',
      'async ({ agent, turn, signal }) => {\n\t\tawait waitForWorkspaceSnapshot(recorders.get(agent.session)?.stopping(turn), signal);');
    // Read-only turns can publish their summary from the existing turn/end
    // hook. It queues the record before the next turn's baseline, preserving
    // the same boundary for subsequent writers and previously stopped turns.
    source = replaceOnce(source, 'if (turn !== state.turn) return Promise.resolve();',
      'if (turn !== state.turn || state.onlyWorkspaceReads === true) return Promise.resolve();');
    source = replaceOnce(source, 'capture(path) {\n\t\tconst state = this.state;',
      'capture(path) {\n\t\tconst state = this.state;\n\t\tstate.onlyWorkspaceReads = false;');
    source = replaceOnce(source, 'mutations.set(exec, recorder);\n\t\t\tawait recorder.settled();',
      `mutations.set(exec, recorder);
      const definition = ctx.get("tools")?.executable(exec.name, exec.agent, exec.toolSet);
      if (definition?.execute && definition[Symbol.for("lobsterai.workspaceReadExecute")] === definition.execute) {
        recorder.state.onlyWorkspaceReads ??= true;
        exec.signal.throwIfAborted();
      } else {
        recorder.state.onlyWorkspaceReads = false;
        await waitForWorkspaceSnapshot(recorder.settled(), exec.signal);
      }`);
    fs.writeFileSync(file, source);
    return 'workspace snapshot waits are cancellable';
  },
};
