import { isDeepStrictEqual } from 'node:util';
import { flushDesktopInput, hasUnflushedDesktopInput, markUnflushedDesktopInput } from './returned-desktop-input.mjs';

const unknown = { status: 'unknown' };
const splice = 'agent/inbox/spliced';
const relay = 'agent-message';
const settlement = 'subagent-settled';
const localModes = new Set(['continuable', 'one-shot']);
const closedReasons = new Set(['completed', 'max-tokens', 'aborted', 'interrupted', 'error', 'blocked']);

// A sibling can wake a previous child without a parent send_message event.
// These reasons allow a read-only idle check, never attribution or cancellation.
export const CHILD_RETURN_REASON = {
  ForeignInput: 'foreign_input',
  AmbiguousChildren: 'ambiguous_children',
};
const childReturnReasons = new Set(Object.values(CHILD_RETURN_REASON));

function closed(events, inherited, analyzeIdle) {
  if (!Number.isSafeInteger(inherited) || inherited < 0 || inherited >= events.length) return false;
  const state = analyzeIdle(events, inherited);
  if (!state.valid || state.openTurn !== null || state.hasQueued || state.hasUnsettledJobs
    || state.ambiguousChildren || state.hasActiveExternalChildren || state.activeInternalChildren.length) return false;
  const calls = new Set();
  let ended = false;
  for (const { seq, type, data } of events) {
    if (seq < inherited) continue;
    if (type === 'tool/call') {
      if (!data.callId || calls.has(data.callId)) return false;
      calls.add(data.callId);
    }
    if (type === 'tool/result') calls.delete(data.callId ?? data.message?.toolCallId ?? data.message?.callId);
    if (type === 'turn/end') ended = closedReasons.has(data.reason?.kind);
  }
  return ended && !calls.size;
}

// A late reply from a previously catalogued child is not authority to cancel
// that child or attribute the output to this request. It can only prove that
// the last desktop request was consumed and there is no work left to resume.
function childReturns(events, inherited, requestId, turn, stoppedItems) {
  const catalog = new Map();
  const admitted = new Map();
  const delivered = new Set();
  const awaitingDelivery = new Set();
  const senders = new Map();
  const settled = new Set();
  const lastStart = events.findLastIndex(event => event.type === 'turn/start');
  if (lastStart < inherited || events[lastStart].data.turn !== turn) return;
  let original;
  let consumed = false;
  let inTurn = false;
  for (const { seq, type, data } of events) {
    if (type === 'turn/start') inTurn = true;
    if (type === 'turn/end') inTurn = false;
    if (type === 'subagent/catalog' && seq >= inherited) {
      if (catalog.has(data.childId)) return;
      catalog.set(data.childId, data);
    }
    const items = type === splice ? data.inserted : type === 'user/message' ? [data] : [];
    for (const item of items) {
      const source = item.source;
      const admission = type === splice;
      if (source?.rpcId === requestId) {
        if (seq < inherited || source.kind !== 'user' || !item.id || item.role !== 'user') return;
        if (admission) {
          if (original || data.target !== 'next-turn') return;
          original = item;
        } else {
          // The original input may belong to a previous turn when a verified
          // child settlement woke the latest one. No other user may intervene.
          if (consumed || !inTurn || original?.id !== item.id || !isDeepStrictEqual(original.source, source)
            || !Array.isArray(item.content) || !isDeepStrictEqual(original.content, item.content)) return;
          consumed = true;
        }
        continue;
      }
      if (seq < inherited) continue;
      if ((original || seq >= lastStart) && (source?.rpcId !== undefined || source?.kind === 'user' || source?.kind === 'retry')) return;
      if (source?.kind !== relay && source?.kind !== settlement) continue;
      if (admission) {
        if (!item.id || admitted.has(item.id)) return;
        admitted.set(item.id, item);
      }
      if (seq < lastStart && !stoppedItems?.some(entry => entry.id === item.id)) continue;
      const sender = source.senderSessionId;
      if (!sender || source.rpcId !== undefined || item.role !== 'user' || !Array.isArray(item.content) || !localModes.has(catalog.get(sender)?.mode)
        || source.form !== (source.kind === relay ? 'relay' : 'notice')) return;
      if (admission) {
        awaitingDelivery.add(item.id);
      } else {
        const admission = admitted.get(item.id);
        if (!inTurn || delivered.has(item.id) || !isDeepStrictEqual(source, admission?.source)
          || !isDeepStrictEqual(item.content, admission.content)) return;
        delivered.add(item.id);
        awaitingDelivery.delete(item.id);
      }
      senders.set(sender, catalog.get(sender));
      if (source.kind === settlement) settled.add(sender);
    }
  }
  if (!consumed || !senders.size || senders.size !== settled.size) return;
  if (stoppedItems) {
    if (!stoppedItems.some(item => item.source.kind === relay) || awaitingDelivery.size !== stoppedItems.length
      || stoppedItems.some(item => !awaitingDelivery.has(item.id) || !isDeepStrictEqual(admitted.get(item.id), item))) return;
  } else if (!delivered.size || awaitingDelivery.size) return;
  return senders.values();
}

// inspectRemoteTurn deliberately stops attributing children after a shared
// turn. One child may still have woken the next turn with its final notice.
// Check both deliveries in the full journal without changing that attribution.
function lateSettlementChildren(events, inherited, requestId, before, analyzeIdle) {
  const { turn, activity } = before;
  if (before.unknownReason !== CHILD_RETURN_REASON.AmbiguousChildren || before.foreignSourceKinds.length !== 1
    || before.foreignSourceKinds[0] !== settlement || activity?.children !== 1 || activity.nextTurn !== 0
    || activity.nextStep !== 0 || activity.linkedSteps !== 0 || !Number.isSafeInteger(turn + 1)) return;
  const root = events.findIndex(({ type, data }) => type === splice && data.inserted.some(item => item.source?.rpcId === requestId));
  if (root < inherited) return;
  const catalog = new Set();
  const admittedIds = new Set();
  let current;
  let boundary;
  let admitted;
  let taken = false;
  let original = false;
  let wake;
  for (let i = 0; i < events.length; i++) {
    const { type, data } = events[i];
    if (type === splice) for (const item of data.inserted) {
      if (i >= root && admittedIds.has(item.id)) return;
      admittedIds.add(item.id);
    }
    if (i < root) continue;
    if (type === 'turn/start') {
      if (data.turn !== (boundary ? turn + 1 : turn) || !admitted) return;
      current = data.turn;
    } else if (type === 'turn/end') {
      if (admitted || !closedReasons.has(data.reason?.kind)) return;
      if (current === turn) boundary = i + 1;
      else if (i !== events.length - 1) return;
      current = undefined;
    } else if (type === 'subagent/catalog') {
      if (current !== turn || !original || !localModes.has(data.mode)) return;
      catalog.add(data.childId);
    } else if (type === splice) {
      if (data.start !== 0 || data.outcome !== undefined || taken) return;
      if (!admitted) {
        if (data.removedCount || data.inserted.length !== 1 || wake) return;
        const item = data.inserted[0];
        if (data.target !== (current === turn ? 'next-step' : 'next-turn')) return;
        if (!item.id || item.role !== 'user' || i !== root && (item.source?.kind !== settlement || !original
          || item.source.form !== 'notice' || item.source.rpcId !== undefined)) return;
        if (boundary) {
          wake = item.source;
          if (current !== undefined || !catalog.has(wake.senderSessionId) || !closedReasons.has(wake.stopReason)) return;
        }
        admitted = { item, target: data.target };
      } else {
        if (current === undefined || data.target !== admitted.target || data.removedCount !== 1 || data.inserted.length) return;
        taken = true;
      }
    } else if (type === 'user/message') {
      if (!taken || data.id !== admitted.item.id || data.role !== 'user') return;
      // childReturns verifies the exact content, source, sender and request.
      original = true;
      taken = false;
      admitted = undefined;
    }
  }
  if (!wake || !boundary || admitted) return;
  const first = events.slice(0, boundary);
  const state = analyzeIdle(first, inherited);
  if (!state.valid || state.hasQueued || state.hasUnsettledJobs || state.hasActiveExternalChildren
    || state.ambiguousChildren || state.activeInternalChildren.length !== 1 || state.activeInternalChildren[0] !== wake.senderSessionId) return;
  const earlier = childReturns(first, inherited, requestId, turn);
  const later = childReturns(events, inherited, requestId, turn + 1);
  if (!earlier || !later) return;
  const children = [...earlier, ...later];
  for (const child of children) catalog.delete(child.childId);
  if (catalog.size) return;
  return { children, wake };
}

// A child that wakes a later turn must have consumed its parent's original
// relay. An admission id or a closed child alone cannot establish delivery.
function consumedParentTask(events, inherited, parentId, mode) {
  let descriptor = false;
  let task;
  let turn;
  let claimed = false;
  let opened = false;
  let delivered = false;
  for (const { seq, type, data } of events) {
    if (seq < inherited) continue;
    if (type === 'subagent/descriptor') {
      if (descriptor || data.version !== 3 || data.provider !== 'spawn' || data.mode !== mode) return false;
      descriptor = true;
    } else if (type === splice) {
      if (data.inserted.some(item => item.source?.kind === relay || item.id === task?.id)) {
        if (!descriptor || task || data.target !== 'next-turn' || data.start !== 0 || (data.removedCount ?? 0) !== 0
          || data.outcome !== undefined || data.inserted.length !== 1) return false;
        task = data.inserted[0];
        if (!task.id || task.role !== 'user' || !Array.isArray(task.content) || !task.content.length
          || task.source?.kind !== relay || task.source.form !== 'relay' || task.source.senderSessionId !== parentId
          || task.source.rpcId !== undefined) return false;
      } else if (task && !claimed && data.target === 'next-turn') {
        if (turn === undefined || data.start !== 0 || data.removedCount !== 1 || data.outcome !== undefined
          || data.inserted.length) return false;
        claimed = true;
      }
    } else if (type === 'turn/start' && !delivered) {
      if (!task || turn !== undefined) return false;
      turn = data.turn;
    } else if (type === 'step/start' && !delivered) {
      if (!claimed || opened || data.turn !== turn) return false;
      opened = true;
    } else if (type === 'user/message' && (data.id === task?.id || data.source?.kind === relay)) {
      if (!opened || delivered || data.id !== task.id || data.role !== task.role
        || !isDeepStrictEqual(data.source, task.source) || !isDeepStrictEqual(data.content, task.content)) return false;
      delivered = true;
    } else if (!delivered && (type === 'turn/end' || type === 'step/end')) return false;
  }
  return delivered;
}

// Hold cold writers until the parent proof is complete. For live agents,
// recheck all revisions after every asynchronous child inspection and flush.
export async function confirmDesktopChildren(ctx, payload, cancel, inspect, analyzeIdle, inspectChild, discardSeq) {
  const { sessionId, requestId } = payload;
  const turn = payload.confirmChildren?.turn;
  const agents = ctx.get('agents');
  const sessions = ctx.get('sessions');
  const rechecking = Number.isSafeInteger(discardSeq);
  const stopped = cancel || rechecking;
  const noRunningChildren = agent => !(ctx.get('subagents')?.capacityOf?.(agent)?.running > 0);
  if (!agents || !sessions || !Number.isSafeInteger(turn) || payload.localSteerIds?.length
    || payload.interaction || payload.afterSeq !== undefined) return unknown;
  const handles = [];
  const guards = [];
  const seen = new Set([sessionId]);
  const current = () => guards.every(check => check());
  const open = async id => {
    const handle = await ctx.get('sessionPersistence')?.open(id, 'write');
    if (!handle) return;
    handles.push(handle);
    guards.push(() => handle.id === id && handle.access === 'write' && !agents.get(id) && !sessions.get(id)
      && handle.state?.tornTruncateTo === undefined && !handle.state?.recoveredTail?.length);
    return handle;
  };
  const verifyChild = async ({ childId: id, childCreatedAt, mode }, parentId, depth, wake) => {
    if (!id || seen.has(id) || depth > 4 || !localModes.has(mode) || !Number.isFinite(childCreatedAt)) return false;
    seen.add(id);
    const live = agents.get(id);
    const session = live ? live.session : await open(id);
    const sameChild = () => session?.header?.origin === 'subagent' && session.header.parentSession === parentId
      && session.header.id === id && session.header.createdAt === childCreatedAt;
    if (!sameChild()) return false;
    guards.push(sameChild);
    const events = live ? session.snapshotEvents(0) : (await session.read(0)).events;
    const inherited = session.inheritedEventCount;
    if (live) {
      const revision = events.length;
      guards.push(() => agents.get(id) === live && live.session === session && live.status === 'idle'
        && live.inbox?.hasPending === false && session.seq === revision && !hasUnflushedDesktopInput(live) && noRunningChildren(live));
    }
    if (!current() || !closed(events, inherited, analyzeIdle)) return false;
    // A discard or a new child waking the next turn requires its original
    // activation. An older sibling may have been continued.
    const wokeParent = wake?.senderSessionId === id;
    if (wokeParent && (!consumedParentTask(events, inherited, parentId, mode)
      || events.findLast(event => event.type === 'turn/end')?.data.reason?.kind !== wake.stopReason)) return false;
    if ((stopped || wokeParent) && !inspectChild(events, session.header, parentId, { inheritedCount: inherited, desktopStop: true })) return false;
    for (const event of events) {
      if (event.seq < inherited || event.type !== 'subagent/catalog') continue;
      if (!await verifyChild(event.data, id, depth + 1)) return false;
    }
    return true;
  };
  const agent = agents.get(sessionId);
  const verify = async signal => {
    const session = agent ? agent.session : await open(sessionId);
    if (!session) return unknown;
    const events = agent ? session.snapshotEvents(0) : (await session.read(0)).events;
    const inherited = session.inheritedEventCount;
    const before = inspect(events, inherited, requestId, undefined, undefined, undefined, true);
    if (before.turn !== turn || !before.accepted || !Number.isFinite(events.at(-1)?.time)) return unknown;
    const prior = rechecking ? inspect(events.slice(0, discardSeq), inherited, requestId, undefined, undefined, undefined, true) : before;
    const items = stopped ? prior._stoppedNotices : undefined;
    const late = !stopped && before.hasActiveRun === true;
    if (stopped ? !items || prior.turn !== turn : before.status !== 'unknown' || !late && before.hasActiveRun !== false
      || !childReturnReasons.has(before.unknownReason) || !before.foreignSourceKinds?.length
      || !before.foreignSourceKinds.every(kind => kind === relay || kind === settlement)) return unknown;
    const discard = { type: splice, seq: events.length, time: events.at(-1).time,
      data: { target: 'next-step', start: 0, inserted: [], removedCount: items?.length, outcome: 'canceled' } };
    if (rechecking && (before._childDiscardSeq !== discardSeq || before.hasActiveRun !== false
      || !isDeepStrictEqual(events[discardSeq]?.data, discard.data))) return unknown;
    const projected = cancel ? events.concat(discard) : events;
    if (!closed(projected, inherited, analyzeIdle)) return unknown;
    const delivery = late ? lateSettlementChildren(events, inherited, requestId, before, analyzeIdle) : undefined;
    const children = late ? delivery?.children : childReturns(events, inherited, requestId, turn, items);
    if (!children) return unknown;
    const terminal = rows => {
      const proof = inspect(rows, inherited, requestId);
      return proof.status === 'cancelled' && proof.turn === turn && proof.hasActiveRun === false;
    };
    if (cancel && !terminal(projected)) return unknown;
    if (agent) guards.push(() => !signal.aborted && agents.get(sessionId) === agent && agent.session === session
      && agent.status === 'idle' && !hasUnflushedDesktopInput(agent) && noRunningChildren(agent));
    for (const child of children) if (!await verifyChild(child, sessionId, 1, delivery?.wake)) return unknown;
    if (agent && !stopped && await sessions.flush(session) !== true) return unknown;
    if (!current() || agent && (session.seq !== discard.seq || agent.inbox.nextTurn.length
      || !isDeepStrictEqual(agent.inbox.nextStep, cancel ? items : []) || !cancel && agent.inbox.hasPending)) return unknown;
    const receipt = { status: 'cancelled', hasActiveRun: false, turn, childDiscardConfirmed: true };
    if (rechecking) return receipt;
    if (!cancel) return { status: 'interrupted', turn, hasActiveRun: false, idleChildrenConfirmed: true,
      ...(late ? { lateSettlementTurn: turn + 1 } : {}) };
    if (agent) {
      markUnflushedDesktopInput(agent);
      agent.inbox.splice('next-step', 0, items.length, []);
      if (!await flushDesktopInput(ctx, agent) || agent.inbox.hasPending) return unknown;
    } else {
      await session.append([discard]);
      await session.flush();
    }
    const rows = agent ? session.snapshotEvents(0) : (await session.read(0)).events;
    return current() && rows.length === discard.seq + 1 && rows.at(-1).type === splice
      && isDeepStrictEqual(rows.at(-1).data, discard.data) && terminal(rows)
      ? receipt : unknown;
  };
  try {
    if (!agent) return await verify();
    if (agent.status !== 'idle' || !agent.runMaintenance || !sessions.flush) return unknown;
    return await agent.runMaintenance(verify);
  } catch (error) {
    if (error?.name === 'SessionAlreadyOwnedError' || error?.name === 'SessionPersistenceNotFoundError') return unknown;
    throw error;
  } finally {
    await Promise.all(handles.map(handle => handle.close()));
  }
}
