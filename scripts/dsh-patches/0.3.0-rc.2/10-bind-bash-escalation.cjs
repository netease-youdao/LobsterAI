const fs = require('node:fs');
const path = require('node:path');

module.exports = {
  description: 'bind a mobile sandbox decision to the Bash arguments actually executed',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-tool-bash/lib/index.js');
    let source = fs.readFileSync(file, 'utf8');
    const marker = 'lobsterai.bashEscalationArguments.v1';
    if (source.includes(marker)) return 'sandbox argument binding already installed';
    function replace(from, to) {
      if (source.split(from).length !== 2) throw new Error('Pinned Bash escalation implementation changed');
      source = source.replace(from, () => to);
    }
    replace('const approvalWorkdirs = new WeakMap();', 'const approvalWorkdirs = new WeakMap();\n  const escalationArgs = new WeakMap();');
    const proof = 'definition[Symbol.for("lobsterai.bashApprovalWorkdir.v1")]';
    replace(proof, `definition[Symbol.for("${marker}")] = exec => {
      escalationArgs.set(exec, JSON.stringify(exec.arguments));
      return true;
    };
    ${proof}`);
    const launch = 'const dshEnv = ctx.shellEnv.collect(exec);';
    replace(launch, `if (escalationArgs.has(exec) && escalationArgs.get(exec) !== JSON.stringify(args))
      throw new Error("Bash arguments changed after sandbox approval.");
    ${launch}`);
    fs.writeFileSync(file, source);
    return 'installed execution-bound sandbox argument check';
  },
};
