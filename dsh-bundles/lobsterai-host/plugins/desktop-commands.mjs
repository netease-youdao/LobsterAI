// The registry owns the process handle and its termination sequence. A PID,
// a label or even a model-supplied call id alone is never authority to kill.
const shells = new Set(['bash', 'pwsh']);
const running = 'running';
const stopping = 'stopping';
const active = job => job.status === running || job.status === stopping;

function ownedCommands(ctx, sessionId, agent) {
  const registry = ctx.get('jobs');
  const live = registry?.list(sessionId).filter(job => job.owner === sessionId && shells.has(job.kind) && active(job));
  if (!live?.length || !agent) return [];
  const byId = new Map(live.map(job => [job.id, job]));
  const calls = new Map();
  const commands = [];
  let turn;
  for (const { type, data } of agent.session.snapshotEvents(agent.session.inheritedEventCount ?? 0)) {
    if (type === 'turn/start') {
      turn = data.turn;
      calls.clear();
    } else if (type === 'turn/end') {
      turn = undefined;
    } else if (type === 'tool/call' && shells.has(data.name) && Number.isSafeInteger(turn)) {
      let args = data.arguments;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { continue; }
      }
      if (typeof args?.command === 'string') calls.set(data.callId, { shell: data.name, args });
    } else if (type === 'job/registered' && data.owner === sessionId && shells.has(data.kind) && Number.isSafeInteger(turn)) {
      const job = byId.get(data.jobId);
      const call = calls.get(data.toolCall?.callId);
      if (!call || !job || call.shell !== data.kind || job.kind !== data.kind) continue;
      const { args } = call;
      if (job.startedAt !== data.startedAt || data.label !== job.label
        || args.command !== job.label || data.toolCall.callId !== data.toolCall.rootCallId) continue;
      commands.push({ job, turn, background: args.run_in_background === true });
    }
  }
  return commands;
}

export function desktopCommands(ctx, { sessionId, command }) {
  const agent = ctx.get('agents')?.get(sessionId);
  const commands = ownedCommands(ctx, sessionId, agent).filter(item => item.background);
  if (command) {
    const match = commands.find(({ job }) => job.id === command.id && job.startedAt === command.startedAt);
    if (!match) throw new Error('Background command ownership changed');
    if (match.job.status === running) ctx.get('jobs').kill(match.job.id, sessionId, 'stopped by user');
  }
  return commands.map(({ job }) => ({
    id: job.id, startedAt: job.startedAt, label: job.label,
    stopping: job.status === stopping || job.id === command?.id,
  }));
}

// Include commands promoted on timeout. Only explicitly detached jobs may
// survive their own turn's cancellation.
export function foregroundCommands(ctx, sessionId, agent, turn, cancel) {
  if (!Number.isSafeInteger(turn)) return 0;
  const commands = ownedCommands(ctx, sessionId, agent).filter(item => item.turn === turn && !item.background);
  if (cancel) {
    for (const { job } of commands) {
      if (job.status === running) ctx.get('jobs').kill(job.id, sessionId, 'tool call aborted');
    }
  }
  return commands.length;
}
