import { isDeepStrictEqual } from 'node:util';

// A failed live flush must not turn the in-memory removal into an idle
// receipt. Only a subsequent explicit desktop stop may retry that flush.
const unflushed = new WeakSet();

export const hasUnflushedDesktopInput = agent => unflushed.has(agent.session);
export const markUnflushedDesktopInput = agent => unflushed.add(agent.session);

export async function flushDesktopInput(ctx, agent) {
  if (await ctx.get('sessions')?.flush(agent.session) !== true) return false;
  unflushed.delete(agent.session);
  return true;
}

const splice = 'agent/inbox/spliced';
const target = 'next-turn';
const unknown = { status: 'unknown' };
const execution = new Set(['step/start', 'step/end', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'subagent/catalog', 'job/registered']);

function singleInsertion(row) {
  const { type, data } = row;
  if (type === splice && data.target === target && data.start === 0 && !data.removedCount
    && data.outcome === undefined && data.inserted.length === 1) return data.inserted[0];
}

// returnClaims() prepends the exact unconsumed claim immediately before
// turn/end. A queued id alone cannot distinguish it from a later submission.
function returnedClaim(events, inherited, requestId, { turn, itemId }) {
  if (!Number.isSafeInteger(inherited) || inherited < 0 || !Number.isFinite(events.at(-1)?.time)) return;
  const start = events.findLastIndex(row => row.type === 'turn/start');
  const end = events.findLastIndex(row => row.type === 'turn/end');
  if (start < inherited || end <= start + 2 || events[start].data.turn !== turn || events[end].data.turn !== turn
    || events[end].data.reason?.kind !== 'aborted' || events[end].data.reason.reason?.kind !== 'user') return;
  const claim = events[start + 1];
  if (claim.type !== splice || claim.data.target !== target || claim.data.start !== 0 || claim.data.removedCount !== 1
    || claim.data.inserted.length || claim.data.outcome !== undefined) return;
  const matches = item => item?.id === itemId || item?.source?.rpcId === requestId;
  const admission = events.findIndex(row => row.type === splice && row.data.inserted.some(matches));
  if (admission < inherited || admission >= start) return;
  const original = singleInsertion(events[admission]);
  if (original?.id !== itemId || original.role !== 'user' || original.source?.kind !== 'user'
    || original.source.rpcId !== requestId || !Array.isArray(original.content)
    || !isDeepStrictEqual(original, singleInsertion(events[end - 1]))) return;
  // Reject all other queue mutations, even if a competing input subsequently
  // disappeared. Never withdraw input that reached a step or another turn.
  for (const { seq, type, data } of events) {
    if (type === 'user/message' && matches(data)) return;
    if (seq >= start && execution.has(type)) return;
    if (seq > admission && seq < start && (type === 'turn/start' || type === 'turn/end')) return;
    if (type === splice && seq > admission && seq !== start + 1 && seq !== end - 1) return;
  }
  return original;
}

// Called exclusively by the second, targeted cancelDesktopTurn RPC. The
// normal inspector supplies the same ownership and idle proofs as recovery.
export async function confirmReturnedDesktopInput(ctx, payload, inspect, analyzeIdle) {
  const { sessionId, requestId, confirmReturnedInput: expected } = payload;
  const { turn, itemId } = expected;
  const agents = ctx.get('agents');
  const sessions = ctx.get('sessions');
  if (!agents || !sessions || !Number.isSafeInteger(turn) || typeof itemId !== 'string' || !itemId
    || payload.localSteerIds?.length || payload.interaction || payload.afterSeq !== undefined) return unknown;
  const matchesTurn = evidence => evidence.status === 'cancelled' && evidence.turn === turn && evidence.accepted === true;
  const plan = (events, inherited) => {
    const before = inspect(events, inherited, requestId);
    if (!matchesTurn(before) || !before.hasActiveRun || before.pendingItem !== itemId || before.activity?.nextTurn !== 1
      || before.activity.nextStep !== 0 || before.activity.children !== 0) return;
    const item = returnedClaim(events, inherited, requestId, expected);
    if (!item) return;
    const discard = { type: splice, seq: events.length, time: events.at(-1).time,
      data: { target, start: 0, inserted: [], removedCount: 1, outcome: 'canceled' } };
    const projected = events.concat(discard);
    const idle = analyzeIdle(projected, inherited);
    if (!idle.valid || idle.openTurn !== null || idle.hasQueued || idle.hasUnsettledJobs || idle.ambiguousChildren
      || idle.hasActiveExternalChildren || idle.activeInternalChildren.length) return;
    const after = inspect(projected, inherited, requestId);
    if (matchesTurn(after) && after.hasActiveRun === false) return { item, discard };
  };
  const receipt = (events, inherited, discard) => {
    if (events.length !== discard.seq + 1 || events.at(-1).seq !== discard.seq || events.at(-1).type !== splice
      || !isDeepStrictEqual(events.at(-1).data, discard.data)) return unknown;
    const after = inspect(events, inherited, requestId);
    return matchesTurn(after) && after.hasActiveRun === false ? { status: after.status, turn, hasActiveRun: false } : unknown;
  };
  const agent = agents.get(sessionId);
  if (agent) {
    if (agent.status !== 'idle' || !agent.runMaintenance || !sessions.flush) return unknown;
    return agent.runMaintenance(async signal => {
      const { session, inbox } = agent;
      const events = session.snapshotEvents(0);
      const proof = plan(events, session.inheritedEventCount);
      if (!proof || signal.aborted || agents.get(sessionId) !== agent || session.seq !== events.length
        || inbox.nextStep.length || inbox.nextTurn.length !== 1 || !isDeepStrictEqual(inbox.nextTurn[0], proof.item)) return unknown;
      markUnflushedDesktopInput(agent);
      if (!inbox.remove(itemId)) return unknown;
      ctx.get('fileUploads')?.retirePrompt(agent, requestId);
      if (!await flushDesktopInput(ctx, agent) || signal.aborted || agents.get(sessionId) !== agent || inbox.hasPending) return unknown;
      return receipt(session.snapshotEvents(0), session.inheritedEventCount, proof.discard);
    });
  }
  const persistence = ctx.get('sessionPersistence');
  if (!persistence) return unknown;
  const handle = await persistence.open(sessionId, 'write');
  try {
    const { events } = await handle.read(0);
    const exclusive = () => handle.id === sessionId && handle.access === 'write' && !agents.get(sessionId) && !sessions.get(sessionId)
      && handle.state?.tornTruncateTo === undefined && !handle.state?.recoveredTail?.length;
    if (!exclusive()) return unknown;
    const proof = plan(events, handle.inheritedEventCount);
    if (!proof) return unknown;
    await handle.append([proof.discard]);
    await handle.flush();
    const fresh = await handle.read(0);
    return exclusive() ? receipt(fresh.events, handle.inheritedEventCount, proof.discard) : unknown;
  } finally {
    await handle.close();
  }
}
