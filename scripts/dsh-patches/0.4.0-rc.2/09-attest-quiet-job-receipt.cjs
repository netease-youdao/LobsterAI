const fs = require('node:fs');
const path = require('node:path');

// Only discard the inline body of a job from the last user-aborted turn.
// Without a matching local registration, preserve the upstream notice and output.
function isAbandonedShellJob(session, jobId) {
  const from = Math.max(session.inheritedEventCount, session.seq - 1024);
  const events = session.snapshotEvents(from);
  let sawAbort = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type === 'turn/start') return false;
    if (event.type === 'turn/end') {
      if (sawAbort || event.data.reason?.kind !== 'aborted' || event.data.reason.reason?.kind !== 'user') return false;
      sawAbort = true;
    }
    if (sawAbort && event.type === 'job/registered' && event.data.jobId === jobId) return true;
  }
  return false;
}

// A shell finishing after its turn closed may share the next turn's inbox.
// Publish a status-only receipt there. Keep its output in job_output.
module.exports = {
  isAbandonedShellJob,
  description: 'attest status-only idle shell completions in quiet mode',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-tool-jobs/lib/index.js');
    let source = fs.readFileSync(file, 'utf8');
    const marker = 'lobsterai/quiet-job-receipt';
    if (source.includes(marker)) return 'quiet job receipts already installed';
    function replace(from, to) {
      if (source.split(from).length !== 2) throw new Error('Pinned job settlement producer changed');
      source = source.replace(from, () => to);
    }
    replace('const held = inlineBytes > 0', `const quietReceipt = delivery === "quiet" && owner.status === "idle"
      && event.job.kind === "bash" && /^bash-[a-f0-9]{16}$/.test(event.job.id)
      && isAbandonedShellJob(owner.session, event.job.id)
      ? "Background job settled: " + event.job.id : undefined;
    const held = !quietReceipt && inlineBytes > 0`);
    replace('text: inline ?? fitCompletionNotice(event.job)', 'text: quietReceipt ?? inline ?? fitCompletionNotice(event.job)');
    replace('summary: completionSummary(event.job)', 'summary: quietReceipt ?? completionSummary(event.job)');
    replace('pending.set(event.job.id, {', `if (quietReceipt) appendLobsterJobReceipt(owner.session, "plugin:${marker}", { id: message.id, jobId: event.job.id });
    pending.set(event.job.id, {`);
    fs.writeFileSync(file, 'import { appendPluginRecord as appendLobsterJobReceipt } from "@deepseek-ai/dsh-session-store";\n' + isAbandonedShellJob.toString() + '\n' + source);
    return 'installed quiet job receipts';
  },
};
