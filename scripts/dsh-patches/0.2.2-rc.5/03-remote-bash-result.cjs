const fs = require('node:fs');
const path = require('node:path');

module.exports = {
  description: 'retain the foreground shell exit status for desktop file delivery',
  apply(runtimeRoot) {
    const before = 'presentationMeta: (_args, value) => ({ cwd: value.cwd })';
    const after = `presentationMeta: (_args, value) => ({
          cwd: value.cwd,
          ...(value.kind === "foreground" && !value.aborted && !value.timedOut && !value.signal && !value.stopped && Number.isInteger(value.exitCode)
            ? { lobsterBashExitCode: value.exitCode } : {})
        })`;
    for (const shell of ['bash', 'pwsh']) {
      const file = path.join(runtimeRoot, 'node_modules', '@deepseek-ai', 'dsh-tool-' + shell, 'lib', 'index.js');
      const source = fs.readFileSync(file, 'utf8');
      if (source.includes(after)) continue;
      if (source.split(before).length !== 2) throw new Error('DSH result patch does not match pinned tool: ' + shell);
      fs.writeFileSync(file, source.replace(before, after));
    }
    return 'shell exit status installed';
  },
};
