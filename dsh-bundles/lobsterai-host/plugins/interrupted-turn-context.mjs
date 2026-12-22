// The native model history excludes turn/end and assistant/attempt. Without
// a boundary, an unanswered input and the next prompt look like one request.
export const INTERRUPTED_TURN = 'lobsterai-interrupted-turn';
const summary = 'Previous turn interrupted';
const pageSize = 32;
const text = '<system-reminder>\nThe previous turn was interrupted. Its unanswered requests are history only. '
  + 'Do not answer or carry them out unless the new user message explicitly asks to resume them. '
  + 'Respond only to the new request that follows.\n</system-reminder>';

export const interruptedTurnNotice = {
  source: { kind: INTERRUPTED_TURN, form: 'notice', summary },
  content: [{ type: 'text', text }],
};

export function isInterruptedTurnNotice(message) {
  return message.role === 'user' && message.source?.kind === INTERRUPTED_TURN
    && message.source.rpcId === undefined && message.source.form === 'notice' && message.source.summary === summary
    && Array.isArray(message.content) && message.content.length === 1
    && message.content[0]?.type === 'text' && message.content[0].text === text;
}

function desktopInput(message) {
  return message?.role === 'user' && message.source?.kind === 'user'
    && typeof message.source.rpcId === 'string' && message.source.rpcId.startsWith('desktop-');
}

export async function needsInterruptedTurnNotice(session, bound, { turn, step, messages }) {
  if (step !== 1 || turn < 2 || session.header?.origin === 'subagent' || !bound?.coworkSessionId || bound.userQuestionsDisabled
    || bound.remoteRequestId || Array.isArray(bound.remoteAllowedAgentIds)
    || !messages.some(m => desktopInput(m) && m.source.rpcId === bound.requestId)) return false;

  // Match the actual surface, not a shadowed prompt, a queued steer or a
  // partial answer. Same-turn batches must still be answered together.
  const tail = session.deriveMessages().findLast(m => m.role === 'assistant' || m.role === 'tool' || m.source?.kind === 'user');
  if (!desktopInput(tail) || !tail.id) return false;

  // pre-step runs after turn/start and before committing the new input.
  // Read only the owned suffix, including on the first step after a restart.
  let closed = false;
  for (let end = session.seq; end > session.inheritedEventCount;) {
    const start = Math.max(session.inheritedEventCount, end - pageSize);
    const events = await session.readEvents(start, end);
    for (let i = events.length - 1; i >= 0; i--) {
      const { type, data } = events[i];
      if (type === 'turn/end') {
        const reason = data.reason;
        const stopped = reason?.kind === 'aborted' && reason.reason?.kind === 'user';
        if (closed || data.turn !== turn - 1 || (!stopped && reason?.kind !== 'interrupted')) return false;
        closed = true;
      }
      if (type === 'turn/start' && data.turn !== turn) return false;
      if (type === 'user/message' && data.source?.kind === 'user') return closed && data.id === tail.id;
    }
    end = start;
  }
  return false;
}
