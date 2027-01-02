import { isDeepStrictEqual } from 'node:util';

// A failed live flush must not turn the in-memory removal into an idle
// receipt. A remote stop can retry only its own previously verified removal.
const unflushed = new WeakMap();

export const hasUnflushedDesktopInput = agent => unflushed.has(agent.session);
export const markUnflushedDesktopInput = (agent, requestId) =>
  unflushed.set(agent.session, { agent, requestId, fromSeq: agent.session.seq });

// Only the original discard can be retried. A later input may still be
// present during the flush, but it must never receive a terminal receipt.
function matchesDiscard(events, discard) {
  const row = events[discard.seq];
  return row?.seq === discard.seq && row.type === splice && isDeepStrictEqual(row.data, discard.data);
}

export function pendingReturnedInputFlush(agent, requestId) {
  const failed = unflushed.get(agent.session);
  if (failed?.target && agent.status === 'idle' && canRetryInputFlush(agent, requestId, true)) return failed.target;
}

// Recovery may run after a stop-and-delete permit expires. It can finish
// persisting the exact events already published by that writer, never
// publish another discard. Neither a session id nor a reused agent suffices.
export function canRetryInputFlush(agent, requestId, includeReturned = false) {
  const pending = unflushed.get(agent.session);
  if (!pending?.published || pending.agent !== agent || pending.requestId !== requestId
    || pending.flushing || !includeReturned && pending.target) return false;
  const events = agent.session.snapshotEvents(0);
  return events.length === agent.session.seq && pending.published.every(row => isDeepStrictEqual(events[row.seq], row));
}

export async function flushDesktopInput(ctx, agent) {
  const { session } = agent;
  const pending = unflushed.get(session);
  if (!pending || pending.agent !== agent || pending.flushing) return false;
  if (!pending.published) {
    const events = session.snapshotEvents(0);
    const rows = events.slice(pending.fromSeq);
    if (events.length === session.seq && rows.length && rows.every((row, offset) =>
      row.seq === pending.fromSeq + offset && row.type === splice && row.data.outcome === 'canceled'
      && row.data.removedCount > 0 && !row.data.inserted.length)
      && (!pending.target || rows.length === 1 && matchesDiscard(events, pending.discard))) {
      pending.published = structuredClone(rows);
    }
  }
  pending.flushing = true;
  try {
    if (await ctx.get('sessions')?.flush(session) !== true || unflushed.get(session) !== pending) return false;
    unflushed.delete(session);
    return agent.session === session;
  } finally {
    pending.flushing = false;
  }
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

function unopenedInput(events, inherited, requestId, { turn, itemId }) {
  if (!Number.isSafeInteger(inherited) || inherited < 0 || !Number.isFinite(events.at(-1)?.time)) return;
  const matches = item => item?.id === itemId || item?.source?.rpcId === requestId;
  const admission = events.findIndex(row => row.type === splice && row.data.inserted.some(matches));
  if (admission < inherited) return;
  const original = singleInsertion(events[admission]);
  if (original?.id !== itemId || original.role !== 'user' || original.source?.kind !== 'user'
    || original.source.rpcId !== requestId || !Array.isArray(original.content)
    || events.some(row => row.type === 'user/message' && matches(row.data))) return;
  // A cold writer may have died between admission and turn/start. Nothing
  // except a title edit may follow that single, still unclaimed submission.
  if (turn === null) return events.slice(admission + 1).every(row => row.type === 'session/title') ? original : undefined;

  // returnClaims() prepends the exact unconsumed claim immediately before
  // turn/end. A queued id alone cannot distinguish it from a later submission.
  const start = events.findLastIndex(row => row.type === 'turn/start');
  const end = events.findLastIndex(row => row.type === 'turn/end');
  if (admission >= start || end <= start + 2 || events[start].data.turn !== turn || events[end].data.turn !== turn
    || events[end].data.reason?.kind !== 'aborted' || events[end].data.reason.reason?.kind !== 'user') return;
  const claim = events[start + 1];
  if (claim.type !== splice || claim.data.target !== target || claim.data.start !== 0 || claim.data.removedCount !== 1
    || claim.data.inserted.length || claim.data.outcome !== undefined
    || !isDeepStrictEqual(original, singleInsertion(events[end - 1]))) return;
  // Reject all other queue mutations, even if a competing input subsequently
  // disappeared. Never withdraw input that reached a step or another turn.
  for (const { seq, type } of events) {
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
  if (!agents || !sessions || (turn !== null && !Number.isSafeInteger(turn)) || typeof itemId !== 'string' || !itemId
    || payload.localSteerIds !== undefined && (!Array.isArray(payload.localSteerIds) || payload.localSteerIds.length)
    || payload.interaction || payload.afterSeq !== undefined) return unknown;
  const matchesTurn = (evidence, status = 'cancelled') =>
    evidence.status === status && evidence.turn === turn && evidence.accepted === true;
  const plan = (events, inherited) => {
    const before = inspect(events, inherited, requestId);
    if (!matchesTurn(before, turn === null ? 'queued' : 'cancelled')
      || !before.hasActiveRun || before.pendingItem !== itemId || before.activity?.nextTurn !== 1
      || before.activity.nextStep !== 0 || before.activity.children !== 0) return;
    const item = unopenedInput(events, inherited, requestId, expected);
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
    // A title edit can race the flush. Any other event requires a new inspection.
    if (!matchesDiscard(events, discard) || events.slice(discard.seq + 1)
      .some((entry, i) => entry.type !== 'session/title' || entry.seq !== discard.seq + 1 + i)) return unknown;
    const after = inspect(events, inherited, requestId);
    return matchesTurn(after) && after.hasActiveRun === false ? { status: after.status, turn, hasActiveRun: false } : unknown;
  };
  const agent = agents.get(sessionId);
  if (agent) {
    if (turn === null || agent.status !== 'idle' || !agent.runMaintenance || !sessions.flush) return unknown;
    return agent.runMaintenance(async signal => {
      const { session, inbox } = agent;
      const pending = unflushed.get(session);
      let discard;
      if (pending) {
        // An earlier call changed only memory. Never remove or retire twice.
        if (!isDeepStrictEqual(pendingReturnedInputFlush(agent, requestId), expected)) return unknown;
        discard = pending.discard;
      } else {
        const events = session.snapshotEvents(0);
        const proof = plan(events, session.inheritedEventCount);
        if (!proof || signal.aborted || agents.get(sessionId) !== agent || session.seq !== events.length
          || inbox.nextStep.length || inbox.nextTurn.length !== 1 || !isDeepStrictEqual(inbox.nextTurn[0], proof.item)) return unknown;
        discard = proof.discard;
        unflushed.set(session, { agent, requestId, fromSeq: discard.seq, discard, target: { turn, itemId } });
        if (!inbox.remove(itemId)) {
          if (session.seq === events.length) unflushed.delete(session);
          return unknown;
        }
        ctx.get('fileUploads')?.retirePrompt(agent, requestId);
      }
      if (signal.aborted || agents.get(sessionId) !== agent || !await flushDesktopInput(ctx, agent)
        || signal.aborted || agents.get(sessionId) !== agent || agent.status !== 'idle' || inbox.hasPending) return unknown;
      const fresh = session.snapshotEvents(0);
      return session.seq === fresh.length ? receipt(fresh, session.inheritedEventCount, discard) : unknown;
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
