'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Use the private runner's existing direct-exit message. Only a successful
// TerminateJobObject followed by the expected exit code can carry this tag.
const terminated = 'lobster-job-terminated';
const terminate = 'this.internals.terminateJob(this.api, job, 1);';
const exit = 'type: "target-exit",';
const parse = 'result = parseWindowsRunnerResult(value);';
const drain = 'pipeDrainTimer = setTimeout(() => {\n\t\t\t\tsettle(outcome);\n\t\t\t}, spec.graceMs);';
const edits = [
  ['runner.js', [
    [terminate, terminate + '\n\t\tthis.lobsterJobTerminated = true;'],
    [exit, `type: this.lobsterJobTerminated && exitCode === 1 ? "${terminated}" : "target-exit",`],
  ]],
  ['index.js', [
    [parse, `const terminated = owner.terminationSent && value?.type === "${terminated}" && value.exitCode === 1;
			result = parseWindowsRunnerResult(terminated ? { ...value, type: "target-exit" } : value);
			if (terminated) owner.lobsterJobTerminated = true;`],
  ]],
  // Only shorten the tail of captured output after direct exit. Keep the
  // kill grace, caller-owned pipes and independent Job-empty observer intact.
  ['runner-launch-2f_K_dxk.js', [
    [drain, `const cancelledCapture = terminationStarted && launch.owner.lobsterJobTerminated === true
				&& stdoutCollector !== void 0 && stderrCollector !== void 0;
			const drainMs = cancelledCapture ? Math.min(100, spec.graceMs) : spec.graceMs;
			pipeDrainTimer = setTimeout(() => {
				if (cancelledCapture) console.warn("[DshSubprocess] Windows Job terminated, output drain timed out", { drainMs });
				settle(outcome);
			}, drainMs);`],
  ]],
];

module.exports = {
  description: 'bound captured output drain after confirmed Windows Job termination and direct process exit',
  apply(root) {
    const files = edits.map(([name, replacements]) => {
      const file = path.join(root, 'node_modules/@deepseek-ai/dsh-subprocess-local/lib', name);
      const source = fs.readFileSync(file, 'utf8');
      let result = source;
      for (const [before, after] of replacements) {
        const original = result.replaceAll(after, before);
        if (original.split(before).length !== 2) throw new Error('Unexpected Windows Job cancellation site in ' + name);
        result = original.replace(before, () => after);
      }
      return { file, source, result };
    });
    for (const { file, source, result } of files) {
      if (result !== source) fs.writeFileSync(file, result);
    }
  },
};
