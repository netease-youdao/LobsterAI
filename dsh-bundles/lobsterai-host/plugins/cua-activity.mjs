export const CUA_ACTIVITY = 'cua-activity';
export const PTC_MODE = 'ptc-mode';

// Only stateResetMessage is attested. Tool outputs can also have a ptc-mode source.
export function isPtcResetNotice(message) {
  return message?.source?.kind === PTC_MODE && message.source.rpcId === undefined && message.role === 'user'
    && Array.isArray(message.content) && message.content.length === 1 && message.content[0]?.type === 'text'
    && typeof message.content[0].text === 'string'
    && message.content[0].text.startsWith('<system-reminder>\nThis session has a fresh persistent PTC environment for `');
}

function followsClearedCua(events, start, message) {
  if (!isPtcResetNotice(message) || message.content[0].text !== '<system-reminder>\nThis session has a fresh persistent PTC environment for `cua_run_code`. '
    + 'Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>') return false;
  const end = events[start - 2], step = events[start - 3], result = events[start - 4];
  if (end?.type !== 'turn/end' || end.data.reason?.kind !== 'aborted' || end.data.reason.reason?.kind !== 'user'
    || step?.type !== 'step/end' || result?.type !== 'tool/result' || result.data.turn !== end.data.turn
    || step.data.turn !== end.data.turn || result.data.step !== step.data.step) return false;
  const { content, toolCallId } = result.data.message ?? {};
  if (!toolCallId || content?.length !== 1 || content[0]?.type !== 'text'
    || content[0].text !== 'Error: tool call aborted: execution canceled; retained variables were cleared') return false;
  const call = events.findLast(e => e.seq < result.seq && e.type === 'tool/call' && e.data.callId === toolCallId);
  return call?.data.name === 'cua_run_code' && call.data.turn === end.data.turn && call.data.step === step.data.step;
}

export function isCuaNotice(message) {
  const source = message?.source;
  return source?.kind === CUA_ACTIVITY && source.rpcId === undefined && message.role === 'user'
    && source.form === 'notice' && source.summary === 'Computer use activity update'
    && Array.isArray(message.content) && message.content.length === 1 && message.content[0]?.type === 'text'
    && typeof message.content[0].text === 'string';
}

// Older macOS providers had no producer receipts. Only recognize their exact
// projection at a step boundary after a matching native call and result.
// This witness is for settling an already completed stop, never for cancelling,
// replaying input, answering an interaction or rewriting a journal.
const legacyText = /^<system-reminder>\n(?:A user or an automated program|Another agent) interacted with window [1-9][0-9]{0,9}\. Check its current state before acting on an earlier observation\.\n<\/system-reminder>$/u;

export function completedLegacyCuaTurn(events, requestId, turn) {
  const start = events.findLastIndex(event => event.type === 'turn/start');
  const end = events.at(-1);
  if (start < 1 || end?.type !== 'turn/end' || end.data?.reason?.kind !== 'completed'
    || end.data.turn !== turn || events[start].data.turn !== turn) return false;
  const admission = events[start - 1];
  const consumed = events[start + 1];
  const input = admission.data?.inserted?.[0];
  if (admission.type !== 'agent/inbox/spliced' || admission.data.target !== 'next-turn'
    || admission.data.start !== 0 || admission.data.removedCount || admission.data.outcome
    || admission.data.inserted?.length !== 1 || !input?.id || input.source?.kind !== 'user'
    || input.source.rpcId !== requestId || consumed.type !== 'agent/inbox/spliced'
    || consumed.data.outcome || consumed.data.target !== 'next-turn' || consumed.data.start !== 0
    || consumed.data.removedCount !== 1 || consumed.data.inserted.length !== 0) return false;
  for (let i = 0; i < start - 1; i++) {
    const { type, data } = events[i];
    if (type === 'user/message' && data.source?.rpcId === requestId
      || type === 'agent/inbox/spliced' && data.inserted.some(item => item.source?.rpcId === requestId)) return false;
  }
  const calls = new Map();
  const ids = new Set([input.id]);
  let projected = false;
  for (let i = start + 2; i < events.length - 1; i++) {
    const { type, data, surfaceOp } = events[i];
    if (type === 'agent/inbox/spliced' || type === 'subagent/catalog') return false;
    if (type === 'tool/call') {
      if (!data.callId || calls.has(data.callId) || data.turn !== turn) return false;
      calls.set(data.callId, data);
    }
    if (type !== 'user/message') continue;
    if (surfaceOp !== 'append' || data.role !== 'user') return false;
    if (!projected) {
      if (data.id !== input.id || data.source?.kind !== 'user' || data.source.rpcId !== requestId) return false;
      projected = true;
      continue;
    }
    if (data.source?.kind === PTC_MODE && i === start + 4 && events[i - 2].type === 'step/start'
      && data.id && !ids.has(data.id) && followsClearedCua(events, start, data)) {
      ids.add(data.id);
      continue;
    }
    const step = events[i - 1], prior = events[i - 2], result = events[i - 3];
    const call = calls.get(result.data?.message?.toolCallId);
    if (!data.id || ids.has(data.id) || !isCuaNotice(data) || !legacyText.test(data.content[0].text)
      || step.type !== 'step/start' || prior.type !== 'step/end' || result.type !== 'tool/result'
      || step.data.turn !== turn || prior.data.turn !== turn || result.data.turn !== turn
      || !Number.isSafeInteger(prior.data.step) || prior.data.step + 1 !== step.data.step
      || result.data.step !== prior.data.step || call?.name !== 'cua_run_code' || call.step !== prior.data.step) return false;
    ids.add(data.id);
  }
  return projected && ids.size > 1;
}
