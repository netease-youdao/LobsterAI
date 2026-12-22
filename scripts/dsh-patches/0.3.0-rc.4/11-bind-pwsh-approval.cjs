const fs = require('node:fs');
const path = require('node:path');

module.exports = {
  description: 'bind a mobile PowerShell approval to its arguments and effective working directory',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-tool-pwsh/lib/index.js');
    let source = fs.readFileSync(file, 'utf8');
    const marker = 'lobsterai.pwshApproval.v1';
    if (source.includes(marker)) return 'PowerShell approval binding already installed';
    function replace(from, to) {
      if (source.split(from).length !== 2) throw new Error('Pinned PowerShell implementation changed');
      source = source.replace(from, () => to);
    }
    replace('const pwshTool = (jobs) => {', 'const approvals = new WeakMap();\n\tconst pwshTool = (jobs) => {');
    replace('return defineTool({\n\t\t\tname: "pwsh"', 'const definition = defineTool({\n\t\t\tname: "pwsh"');
    const end = '\n\t};\n\tif (!backgroundEnabled)';
    replace(end, `
    definition[Symbol.for("${marker}")] = async exec => {
      if (!exec.agent) return;
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
      const workdir = resolveWorkdir(exec.arguments.workdir, cwd);
      if (!workdir || !isAbsolute(workdir)) return;
      approvals.set(exec, { args: JSON.stringify(exec.arguments), workdir });
      return workdir;
    };
    return definition;` + end);
    const validation = 'validatePwshArgs(args, {\n\t\t\t\t\tescalation: escalationModes.length > 0,\n\t\t\t\t\tbackground: backgroundEnabled\n\t\t\t\t});';
    replace(validation, validation + `
        const approved = approvals.get(exec);
        if (approved) {
          if (JSON.stringify(args) !== approved.args) throw new Error("PowerShell arguments changed after approval.");
          args = JSON.parse(approved.args);
        }`);
    const directory = 'const workdir = resolveWorkdir(args.workdir, cwd);';
    replace(directory, directory + '\n        if (approved && approved.workdir !== workdir) throw new Error("PowerShell working directory changed after approval.");');
    fs.writeFileSync(file, source);
    return 'installed execution-bound PowerShell approval';
  },
};
