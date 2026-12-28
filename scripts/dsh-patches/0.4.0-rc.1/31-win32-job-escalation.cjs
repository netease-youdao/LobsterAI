'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The Windows runner uniquely owns a kill-on-close Job. Wait for assignment
// before escalating: closing the runner during suspended process creation
// could otherwise leave an unassigned target behind.
const owned = 'lobster-job-owned';
const assigned = 'this.jobHandle = spawned.job;';
const message = 'child.on("message", (value) => {';
const signal = 'if (this.terminationSent || !this.runner.connected) return;';
const exit = 'const { exitCode, signal } = runnerExit;';
const launch = 'launchWindowsJob(spec, env) : launchLinuxScope';

const edits = [
  ['runner.js', [
    [assigned, `${assigned}
			sendMessage(this.host, { type: "${owned}" }).catch(() => {});`],
  ]],
  ['index.js', [
    [message, `${message}
		if (!owner.lobsterOwned && directResultType === void 0 && value?.type === "${owned}" && Object.keys(value).length === 1) {
			owner.lobsterOwned = true;
			if (owner.lobsterEscalationPending) owner.signal("SIGKILL");
			return;
		}`],
    // DSH's grace timer already dispatches SIGKILL. The ordinary terminate
    // request is sent just once, but must not swallow this second stage.
    [signal, `if (_signal === "SIGKILL" && this.terminationSent) {
			if (this.directResultType() !== void 0 || this.runner.exitCode !== null || this.runner.signalCode !== null || this.runner.killed) return;
			if (!this.lobsterOwned) {
				this.lobsterEscalationPending = true;
				return;
			}
			try {
				this.lobsterForced = this.runner.kill("SIGKILL");
				console.warn("[DshSubprocess] Windows Job runner did not report target exit within grace", { killRequested: this.lobsterForced });
			} catch {
				console.warn("[DshSubprocess] Unable to stop the unresponsive Windows Job runner");
			}
			return;
		}
		${signal}`],
    // Only retire the private handle once its runner has actually exited.
    // Keep the original failed direct/range observations: no synthetic exit
    // code, successful range proof or early completion on kill request.
    [exit, `${exit}
		if (owner.lobsterForced) internals.onForcedRunnerExit?.();`],
    [launch, 'launchWindowsJob(spec, env, { onForcedRunnerExit: () => this.live.delete(handle) }) : launchLinuxScope'],
  ]],
];

module.exports = {
  description: 'honor the kill grace for an unresponsive private Windows Job runner after verified assignment',
  apply(root) {
    const files = edits.map(([name, replacements]) => {
      const file = path.join(root, 'node_modules/@deepseek-ai/dsh-subprocess-local/lib', name);
      const source = fs.readFileSync(file, 'utf8');
      let result = source;
      for (const [before, after] of replacements) {
        const original = result.replaceAll(after, before);
        if (original.split(before).length !== 2) throw new Error('Unexpected Windows Job ownership site in ' + name);
        result = original.replace(before, () => after);
      }
      return { file, source, result };
    });
    for (const { file, source, result } of files) {
      if (result !== source) fs.writeFileSync(file, result);
    }
  },
};
