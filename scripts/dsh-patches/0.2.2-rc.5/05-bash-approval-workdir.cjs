'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Bind an approval to the exact Bash execution object that consumes it. If another
// action changes the session working directory while approval is open, refuse to run.
module.exports = {
  description: 'attest the effective default Bash workdir for an individual approval',
  apply(runtimeRoot) {
    const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai/dsh-tool-bash/lib/index.js');
    let source = fs.readFileSync(file, 'utf8');
    const symbol = 'lobsterai.bashApprovalWorkdir.v1';
    if (source.includes(symbol)) return 'Bash workdir attestation already installed';
    const replace = (from, to) => {
      if (source.split(from).length !== 2) throw new Error('Pinned Bash workdir implementation changed');
      source = source.replace(from, () => to);
    };
    replace('const bashTool = (jobs) => {', 'const approvalWorkdirs = new WeakMap();\n\tconst bashTool = (jobs) => {');
    replace('return defineTool({\n\t\t\tname: "bash"', 'const definition = defineTool({\n\t\t\tname: "bash"');
    replace('presentResult: presentBashResult\n\t\t});', `presentResult: presentBashResult
    });
    definition[Symbol.for("${symbol}")] = async exec => {
      if (!exec.agent || exec.arguments.workdir !== undefined) return;
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
      if (!cwd || !isAbsolute(cwd)) return;
      approvalWorkdirs.set(exec, cwd);
      return cwd;
    };
    return definition;`);
    const anchor = 'const workdir = resolveWorkdir(args.workdir, cwd);';
    replace(anchor, anchor + '\n\t\t\t\tif (approvalWorkdirs.has(exec) && approvalWorkdirs.get(exec) !== workdir) throw new Error("Bash working directory changed after approval.");');
    fs.writeFileSync(file, source);
    return 'installed execution-bound Bash workdir attestation';
  },
};
