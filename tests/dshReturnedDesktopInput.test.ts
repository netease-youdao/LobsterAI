import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

import { DshRemoteTurnStatus } from '../src/main/libs/dsh/dshRemoteTurnEvidence';
import { returnedInputTarget } from '../src/main/libs/dsh/dshReturnedInput';
import { DshRemoteTurnUnknownReason } from '../src/shared/dshEngine/hostConstants';

const { inspectSessionIdle, remoteTurnOperation } = await import(
  pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/remote-turn.mjs')).href
);
const target = { Turn: 'next-turn', Step: 'next-step' } as const;
const row = (type: string, data: object) => ({ type, data });
const splice = (inserted: object[], removedCount = 0, queue: string = target.Turn, start = 0, outcome?: string) =>
  row('agent/inbox/spliced', { target: queue, start, inserted, removedCount, outcome });
const input = { id: 'original', role: 'user', source: { kind: 'user', rpcId: 'desktop-first' }, content: [{ type: 'text', text: 'old' }] };
const other = { ...input, id: 'new', source: { ...input.source, rpcId: 'desktop-second' } };
const add = splice([input]);
const start = row('turn/start', { turn: 2 });
const claim = splice([], 1);
const end = row('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } });
const aborted = [add, start, claim, add, end];
const params = { sessionId: 'native', requestId: input.source.rpcId };
const expected = { turn: 2, itemId: input.id };
const confirmed = { status: DshRemoteTurnStatus.Cancelled, turn: 2, hasActiveRun: false };

function fixture(rows = aborted, live = false) {
  const events = rows.map((event, seq) => ({ ...event, seq, time: seq + 1 }));
  const handle = {
    id: params.sessionId, access: 'write', inheritedEventCount: 0, state: {} as Record<string, unknown>,
    read: vi.fn(async () => ({ events: events.slice() })), close: vi.fn(), flush: vi.fn(),
    append: vi.fn(async (changes: typeof events) => { events.push(...changes); }),
  };
  const inbox = {
    nextTurn: [input], nextStep: [] as object[],
    get hasPending() { return this.nextTurn.length + this.nextStep.length > 0; },
    remove: vi.fn((id: string) => {
      if (inbox.nextTurn[0]?.id !== id) return false;
      inbox.nextTurn.shift();
      events.push({ ...splice([], 1, target.Turn, 0, 'canceled'), seq: events.length, time: 99 });
      return true;
    }),
  };
  const controller = new AbortController();
  const agent = {
    status: 'idle', inbox, session: { snapshotEvents: () => events.slice(), inheritedEventCount: 0, get seq() { return events.length; } },
    runMaintenance: vi.fn((job: (signal: AbortSignal) => Promise<unknown>) => job(controller.signal)),
  };
  const services = {
    agents: new Map(live ? [[params.sessionId, agent]] : []),
    sessions: { get: vi.fn<() => object | undefined>(), flush: vi.fn(async () => true) },
    sessionPersistence: { open: vi.fn(async () => handle) },
    fileUploads: { retirePrompt: vi.fn() },
  };
  const ctx = { get: (key: keyof typeof services) => services[key] };
  const confirm = (patch = {}, cancel = true, desktop = true) =>
    remoteTurnOperation(ctx, { ...params, confirmReturnedInput: expected, ...patch }, cancel, desktop);
  const observe = (cancel = false) => remoteTurnOperation(ctx, params, cancel, true);
  const remote = (requestId = params.requestId) => remoteTurnOperation(ctx, { ...params, requestId }, false, false);
  const read = (patch: object) => remoteTurnOperation(ctx, { ...params, ...patch }, false, false);
  const cancelRemote = () => remoteTurnOperation(ctx, params, true, false);
  const idle = () => inspectSessionIdle(ctx, params);
  const rename = () => events.push({ ...row('session/title', { title: 'renamed' }), seq: events.length, time: 100 });
  return { agent, inbox, events, handle, services, confirm, observe, remote, controller, cancelRemote, idle, rename, read };
}

test('a cold desktop stop discards exactly one returned claim and verifies the persisted event without activating an agent', async () => {
  const f = fixture([row('turn/start', { turn: 1 }), row('turn/end', { turn: 1, reason: { kind: 'completed' } }), ...aborted]);
  expect(await f.observe(true)).toMatchObject({ ...confirmed, hasActiveRun: true, pendingItem: input.id });
  expect(f.handle.append).not.toHaveBeenCalled();
  expect(await f.confirm()).toMatchObject(confirmed);
  expect(f.services.sessionPersistence.open).toHaveBeenLastCalledWith(params.sessionId, 'write');
  expect(f.events.at(-1)).toMatchObject(splice([], 1, target.Turn, 0, 'canceled'));
  expect(f.handle.read).toHaveBeenCalledTimes(3);
  expect(f.handle.flush).toHaveBeenCalledOnce();
  // A lost receipt is resolved by a new observation. A stale write cannot remove anything else.
  await f.confirm();
  expect(await f.observe(true)).toMatchObject(confirmed);
  expect(f.handle.append).toHaveBeenCalledOnce();
  expect(f.agent.runMaintenance).not.toHaveBeenCalled();
});

test('only a targeted stop can withdraw a cold input admitted just before a crash with no turn yet', async () => {
  const f = fixture([row('turn/start', { turn: 1 }), row('turn/end', { turn: 1, reason: { kind: 'completed' } }), add]);
  f.rename();
  const observation = await f.observe(true);
  expect(observation).toMatchObject({ status: DshRemoteTurnStatus.Unknown, accepted: true,
    unknownReason: DshRemoteTurnUnknownReason.ColdQueued, hasActiveRun: true, turn: null });
  const cold = { turn: null, itemId: input.id };
  expect(returnedInputTarget(observation)).toEqual(cold);
  expect(returnedInputTarget(await f.remote())).toEqual(cold);
  for (const patch of [{ accepted: false }, { turn: undefined }, { turn: 2 }, { unknownReason: undefined }]) {
    expect(returnedInputTarget({ ...observation, ...patch })).toBeUndefined();
  }
  await f.cancelRemote();
  await f.confirm({ confirmReturnedInput: cold }, true, false);
  await f.confirm({ confirmReturnedInput: cold }, false);
  await f.confirm({ confirmReturnedInput: { ...cold, itemId: other.id } });
  expect(f.handle.append).not.toHaveBeenCalled();
  expect(await f.confirm({ confirmReturnedInput: cold })).toMatchObject({ ...confirmed, turn: null });
  expect(await f.remote()).toMatchObject({ ...confirmed, turn: null });
  await f.confirm({ confirmReturnedInput: cold });
  expect(f.handle.append).toHaveBeenCalledOnce();
  expect(f.handle.flush).toHaveBeenCalledOnce();
  expect(f.agent.runMaintenance).not.toHaveBeenCalled();
});

test('cold queue withdrawal rejects live, consumed, inherited, changed, competing and unsafe inputs', async () => {
  const cold = { confirmReturnedInput: { turn: null, itemId: input.id } };
  for (const f of [
    fixture([add], true),
    fixture(aborted),
    fixture([add, start]),
    fixture([add, splice([other], 0, target.Turn, 1)]),
    fixture([add, claim, add]),
    fixture([row('user/message', input), add]),
    fixture([row('job/registered', { jobId: 'pending' }), add]),
    fixture([splice([{ ...input, source: other.source }])]),
    fixture([splice([{ ...input, id: other.id }])]),
    fixture([splice([input], 0, target.Step)]),
  ]) {
    expect(await f.confirm(cold)).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
    expect(f.handle.append).not.toHaveBeenCalled();
    expect(f.inbox.remove).not.toHaveBeenCalled();
  }
  const f = fixture([add]);
  f.handle.inheritedEventCount = 1;
  await f.confirm(cold);
  f.handle.inheritedEventCount = 0;
  f.services.sessions.get.mockReturnValueOnce({});
  await f.confirm(cold);
  f.handle.access = 'read';
  await f.confirm(cold);
  expect(f.handle.append).not.toHaveBeenCalled();
});

test.each([
  ['successor', [...aborted, splice([other], 0, target.Turn, 1)]],
  ['steer', [...aborted, splice([other], 0, target.Step)]],
  ['another claim', [splice([other]), start, claim, add, end]],
  ['changed id', [add, start, claim, splice([{ ...input, id: other.id }]), end]],
  ['changed content', [add, start, claim, splice([{ ...input, content: [] }]), end]],
  ['another RPC', [add, start, claim, splice([{ ...input, source: other.source }]), end]],
  ['already processed', [add, start, claim, row('user/message', input), add, end]],
  ['step started', [add, start, claim, row('step/start', { turn: 2, step: 1 }), add, end]],
  ['tool call', [add, start, claim, row('tool/call', { callId: 'call' }), add, end]],
  ['child', [add, start, claim, row('subagent/catalog', { childId: 'child' }), add, end]],
  ['background job', [row('job/registered', { jobId: 'job' }), ...aborted]],
  ['another turn', [...aborted, row('turn/start', { turn: 3 })]],
  ['another abort reason', [add, start, claim, add, row('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'disposed' } } })]],
  ['reinserted after end', [add, start, claim, end, add]],
  ['repeated admission', [add, splice([], 1, target.Turn, 0, 'canceled'), ...aborted]],
] as const)('cannot discard a claim with %s', async (_, rows) => {
  const f = fixture([...rows]);
  await f.confirm();
  expect(f.handle.append).not.toHaveBeenCalled();
});

test('only the authorized desktop cancel for the identified turn may withdraw an input', async () => {
  const f = fixture();
  await f.confirm({}, false);
  await f.confirm({}, true, false);
  await f.confirm({ requestId: other.source.rpcId });
  await f.confirm({ confirmReturnedInput: { ...expected, turn: 1 } });
  await f.confirm({ confirmReturnedInput: { ...expected, itemId: other.id } });
  await f.confirm({ localSteerIds: ['steer'] });
  await f.confirm({ localSteerIds: {} });
  expect(f.handle.append).not.toHaveBeenCalled();
});

test('inherited, damaged, incomplete and already-owned cold sessions stay untouched', async () => {
  const f = fixture();
  f.handle.inheritedEventCount = 1;
  await f.confirm();
  f.handle.inheritedEventCount = 0;
  f.handle.state = { tornTruncateTo: 0 };
  await f.confirm();
  f.handle.state = { recoveredTail: [end] };
  await f.confirm();
  f.handle.state = {};
  f.services.sessions.get.mockReturnValueOnce({});
  await f.confirm();
  f.events[0].seq = 9;
  await f.confirm();
  expect(f.handle.append).not.toHaveBeenCalled();
  expect(f.handle.close).toHaveBeenCalledTimes(5);
});

test('a cold flush failure or stale readback never confirms a stop', async () => {
  const f = fixture();
  f.handle.flush.mockRejectedValueOnce(new Error('disk full'));
  await expect(f.confirm()).rejects.toThrow('disk full');
  expect(f.handle.close).toHaveBeenCalledOnce();
  const stale = fixture();
  stale.handle.append.mockResolvedValueOnce(undefined);
  expect(await stale.confirm()).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
});

test('live maintenance checks status, actual queue and abort before removing anything', async () => {
  const f = fixture(aborted, true);
  f.agent.status = 'running';
  await f.confirm();
  expect(f.agent.runMaintenance).not.toHaveBeenCalled();
  f.agent.status = 'idle';
  f.inbox.nextTurn[0] = other;
  await f.confirm();
  f.inbox.nextTurn[0] = input;
  f.inbox.nextStep.push(other);
  await f.confirm();
  f.inbox.nextStep.pop();
  f.controller.abort();
  await f.confirm();
  expect(f.inbox.remove).not.toHaveBeenCalled();
  expect(f.services.sessions.flush).not.toHaveBeenCalled();
});

test('a failed live flush stays active on inspection until retried, with no second removal or attachment retirement', async () => {
  const f = fixture(aborted, true);
  const flush = Promise.withResolvers<boolean>();
  f.services.sessions.flush.mockReturnValueOnce(flush.promise);
  const result = f.confirm();
  expect(f.agent.runMaintenance).toHaveBeenCalledOnce();
  expect(f.inbox.remove).toHaveBeenCalledWith(input.id);
  expect(await f.observe()).toMatchObject({ hasActiveRun: true });
  expect(await f.idle()).toMatchObject({ idle: false });
  flush.resolve(false);
  expect(await result).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(await f.idle()).toMatchObject({ idle: false });
  expect(await f.observe()).toMatchObject({ hasActiveRun: true, pendingReturnedInputFlush: expected });
  expect(await f.observe(true)).toMatchObject({ hasActiveRun: true, pendingReturnedInputFlush: expected });
  expect(f.services.sessions.flush).toHaveBeenCalledOnce();
  expect(await f.confirm()).toMatchObject(confirmed);
  expect(await f.observe()).toMatchObject(confirmed);
  expect(await f.idle()).toMatchObject({ idle: true });
  expect(f.inbox.remove).toHaveBeenCalledOnce();
  expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledExactlyOnceWith(f.agent, params.requestId);
  expect(f.services.sessions.flush).toHaveBeenCalledTimes(2);
  expect(f.services.sessionPersistence.open).not.toHaveBeenCalled();
});

test.each([true, false])('a title update preserves the exact failed withdrawal (during flush=%s)', async during => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockImplementationOnce(async () => {
    if (during) f.rename();
    throw new Error('disk full');
  });
  await expect(f.confirm()).rejects.toThrow('disk full');
  if (!during) f.rename();
  for (const observe of [f.remote, f.observe]) {
    expect(await observe()).toMatchObject({ hasActiveRun: true, pendingReturnedInputFlush: expected });
  }
  f.services.sessions.flush.mockImplementationOnce(async () => { f.rename(); return true; });
  expect(await f.confirm()).toMatchObject(confirmed);
  expect(f.inbox.remove).toHaveBeenCalledOnce();
  expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledOnce();
  expect(f.services.sessions.flush).toHaveBeenCalledTimes(2);
});

test('a changed discard is not a valid retry, even after a title update', async () => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockResolvedValueOnce(false);
  await f.confirm();
  f.events.at(-1)!.data = splice([], 1).data;
  f.rename();
  expect(await f.remote()).not.toHaveProperty('pendingReturnedInputFlush');
  expect(await f.read({ afterSeq: -1 })).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(await f.confirm()).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(f.services.sessions.flush).toHaveBeenCalledOnce();
  expect(f.inbox.remove).toHaveBeenCalledOnce();
});

test.each([{ afterSeq: -1 }, { flushPendingDiscard: true }])(
  'read-only recovery can finish a previous discard after the deletion lease ends (%j)', async patch => {
    const f = fixture(aborted, true);
    f.services.sessions.flush.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    expect(await f.confirm()).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
    expect(await f.confirm()).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
    f.rename();
    const rows = structuredClone(f.events);
    expect(await f.read({ ...patch, requestId: other.source.rpcId })).toMatchObject({ hasActiveRun: true });
    expect(f.services.sessions.flush).toHaveBeenCalledTimes(2);
    expect(await f.read(patch)).toMatchObject(confirmed);
    expect(await f.read(patch)).toMatchObject(confirmed);
    expect(f.events).toEqual(rows);
    expect(f.inbox.remove).toHaveBeenCalledExactlyOnceWith(input.id);
    expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledExactlyOnceWith(f.agent, params.requestId);
    expect(f.services.sessions.flush).toHaveBeenCalledTimes(3);
  },
);

test('replay never transfers a failed flush to a reloaded session or a replacement writer', async () => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockResolvedValueOnce(false);
  await f.confirm();
  f.services.agents.set(params.sessionId, { ...f.agent });
  expect(await f.read({ afterSeq: -1 })).toMatchObject({ hasActiveRun: true });
  const replacement = fixture(aborted, true);
  f.services.agents.set(params.sessionId, replacement.agent);
  expect(await f.read({ afterSeq: -1 })).toMatchObject({ hasActiveRun: true, pendingItem: input.id });
  expect(f.services.sessions.flush).toHaveBeenCalledOnce();
  expect(replacement.inbox.remove).not.toHaveBeenCalled();
});

test('a successor admitted after the removal remains active and untouched on flush-only recovery', async () => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockResolvedValueOnce(false);
  await f.confirm();
  f.events.push({ ...splice([other]), seq: f.events.length, time: 101 });
  f.inbox.nextTurn.push(other);
  expect(await f.read({ afterSeq: -1 })).toMatchObject({ hasActiveRun: true });
  expect(await f.remote(other.source.rpcId)).toMatchObject({ status: DshRemoteTurnStatus.Queued });
  expect(f.inbox.nextTurn).toEqual([other]);
  expect(f.inbox.remove).toHaveBeenCalledOnce();
  expect(f.services.sessions.flush).toHaveBeenCalledTimes(2);
});

test.each([true, false])('a flush retry preserves a successor and leaves its result observable (queued=%s)', async queued => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockResolvedValueOnce(false);
  await f.confirm();
  const append = (event: ReturnType<typeof row>) => f.events.push({ ...event, seq: f.events.length, time: 100 + f.events.length });
  append(splice([other]));
  if (queued) f.inbox.nextTurn.push(other);
  else {
    append(row('turn/start', { turn: 3 }));
    append(claim);
    append(row('user/message', other));
    append(row('turn/end', { turn: 3, reason: { kind: 'completed' } }));
  }
  f.rename();
  expect(await f.observe()).toMatchObject({ hasActiveRun: true, pendingReturnedInputFlush: expected });
  expect(await f.confirm()).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(f.services.sessions.flush).toHaveBeenCalledTimes(2);
  expect(f.inbox.remove).toHaveBeenCalledExactlyOnceWith(input.id);
  expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledExactlyOnceWith(f.agent, params.requestId);
  expect(f.inbox.nextTurn).toEqual(queued ? [other] : []);
  expect(await f.remote(other.source.rpcId)).toMatchObject({
    status: queued ? DshRemoteTurnStatus.Queued : DshRemoteTurnStatus.Succeeded, hasActiveRun: queued,
  });
});

test.each([true, false])('plain queued cancellation requires a durable removal before settlement (desktop=%s)', async desktop => {
  const f = fixture([add], true);
  const flush = Promise.withResolvers<boolean>();
  f.services.sessions.flush.mockReturnValueOnce(flush.promise);
  const cancel = desktop ? f.observe(true) : f.cancelRemote();
  expect(f.inbox.remove).toHaveBeenCalledWith(input.id);
  expect(await f.remote()).toMatchObject({ hasActiveRun: true });
  expect(await f.idle()).toMatchObject({ idle: false });
  flush.reject(new Error('disk full'));
  await expect(cancel).rejects.toThrow('disk full');
  expect(await f.remote(other.source.rpcId)).toMatchObject({ hasActiveRun: true });
  expect(f.services.sessions.flush).toHaveBeenCalledOnce();
  f.services.sessions.flush.mockResolvedValueOnce(false);
  expect(await f.observe()).toMatchObject({ hasActiveRun: true });
  expect(await f.remote()).toMatchObject({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
  expect(f.services.sessions.flush).toHaveBeenCalledTimes(3);
  expect(f.inbox.remove).toHaveBeenCalledOnce();
  expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledExactlyOnceWith(f.agent, params.requestId);
});

test('plain queued cancellation cannot settle a replacement agent or a newly queued input', async () => {
  for (const replace of [true, false]) {
    const f = fixture([add], true);
    f.services.sessions.flush.mockImplementationOnce(async () => {
      if (replace) f.services.agents.delete(params.sessionId);
      else f.inbox.nextTurn.push(other);
      return true;
    });
    expect(await f.cancelRemote()).toMatchObject({ hasActiveRun: true });
    expect(f.inbox.remove).toHaveBeenCalledExactlyOnceWith(input.id);
    if (!replace) expect(f.inbox.nextTurn).toEqual([other]);
  }
});

test('a remote stop can retry a failed flush for just the original request without a second removal', async () => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockRejectedValueOnce(new Error('disk full'));
  await expect(f.confirm()).rejects.toThrow('disk full');
  expect(await f.remote(other.source.rpcId)).not.toHaveProperty('pendingReturnedInputFlush');
  expect(await f.remote()).toMatchObject({ status: DshRemoteTurnStatus.Unknown, hasActiveRun: true, pendingReturnedInputFlush: expected });
  expect(await f.confirm({ requestId: other.source.rpcId })).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(f.services.sessions.flush).toHaveBeenCalledOnce();
  expect(await f.confirm()).toMatchObject(confirmed);
  expect(await f.remote()).toMatchObject(confirmed);
  expect(f.services.sessions.flush).toHaveBeenCalledTimes(2);
  expect(f.inbox.remove).toHaveBeenCalledOnce();
  expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledOnce();
});

test('a new live input during flush prevents a terminal receipt and survives intact', async () => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockImplementationOnce(async () => { f.inbox.nextTurn.push(other); return true; });
  expect(await f.confirm()).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(f.inbox.nextTurn).toEqual([other]);
});
