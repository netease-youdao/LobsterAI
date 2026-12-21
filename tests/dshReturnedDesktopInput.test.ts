import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

import { DshRemoteTurnStatus } from '../src/main/libs/dsh/dshRemoteTurnEvidence';

const { remoteTurnOperation } = await import(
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
  return { agent, inbox, events, handle, services, confirm, observe, controller };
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
  flush.resolve(false);
  expect(await result).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(await f.observe()).toMatchObject({ hasActiveRun: true });
  expect(await f.observe(true)).toMatchObject(confirmed);
  expect(await f.observe()).toMatchObject(confirmed);
  expect(f.inbox.remove).toHaveBeenCalledOnce();
  expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledExactlyOnceWith(f.agent, params.requestId);
  expect(f.services.sessions.flush).toHaveBeenCalledTimes(2);
  expect(f.services.sessionPersistence.open).not.toHaveBeenCalled();
});

test('a new live input during flush prevents a terminal receipt and survives intact', async () => {
  const f = fixture(aborted, true);
  f.services.sessions.flush.mockImplementationOnce(async () => { f.inbox.nextTurn.push(other); return true; });
  expect(await f.confirm()).toMatchObject({ status: DshRemoteTurnStatus.Unknown });
  expect(f.inbox.nextTurn).toEqual([other]);
});
