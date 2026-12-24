import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

const { remoteTurnOperation, recoverDesktopSteers } = await import(
  pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/remote-turn.mjs')).href
);
const user = (rpcId: string, id = rpcId) => ({ id, role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text: id }] });
const event = (type: string, data: object) => ({ type, data });
const splice = (inserted: object[], removedCount = 0, target = 'next-step', outcome?: string) =>
  event('agent/inbox/spliced', { target, inserted, start: 0, removedCount, outcome });
const root = user('root');
const step = user('steer', 'original');
const start = [splice([root], 0, 'next-turn'), event('turn/start', { turn: 1 }), splice([], 1, 'next-turn'), event('user/message', root)];
const failed = event('turn/end', { turn: 1, reason: { kind: 'error' } });
const notice = { id: 'notice', source: { kind: 'working-directory' } };
const attestation = { ...event('plugin:lobsterai/passive-context', { id: notice.id, kind: notice.source.kind }), ignorable: true };
const params = { sessionId: 'native', requestId: 'root', localSteerIds: ['steer', 'second'] };
const expected = [{ id: step.id, rpcId: step.source.rpcId, content: step.content }];
const request = { ...params, expected };

function fixture(input: Array<ReturnType<typeof event>>, live?: object[]) {
  const events = input.map((row, seq) => ({ ...row, seq, time: seq + 1 }));
  const handle = {
    id: params.sessionId, access: 'write', inheritedEventCount: 0, state: {} as { tornTruncateTo?: number },
    read: async () => ({ events: [...events] }), close: vi.fn(), flush: vi.fn(),
    append: vi.fn(async (changes: typeof events) => { events.push(...changes); }),
  };
  const inbox = {
    nextTurn: [] as object[], nextStep: live ?? [], get hasPending() { return this.nextStep.length > 0; },
    remove: vi.fn((id: string) => {
      const index = inbox.nextStep.findIndex(item => (item as { id: string }).id === id);
      if (index < 0) return false;
      inbox.nextStep.splice(index, 1);
      events.push({ seq: events.length, time: 22, ...splice([], 1, 'next-step', 'canceled') });
      return true;
    }),
  };
  const agent = {
    status: 'idle', inbox, session: { snapshotEvents: () => events, inheritedEventCount: 0, get seq() { return events.length; } },
    runMaintenance: (job: (s: AbortSignal) => Promise<boolean>) => job(new AbortController().signal),
  };
  const services = {
    agents: { get: () => live ? agent : undefined },
    sessions: { get: vi.fn<() => object | undefined>(), flush: vi.fn(async () => true) },
    sessionPersistence: { open: vi.fn(async () => handle), stat: async () => ({ revision: events.length }) },
    fileUploads: { retirePrompt: vi.fn() },
  };
  const ctx = { get: (key: keyof typeof services) => services[key] };
  return { handle, events, services, agent, ctx, inspect: () => remoteTurnOperation(ctx, { ...params, afterSeq: -1 }, false) };
}

test('a previous desktop can recover the exact unclaimed steps, preserving passive notices and the failed terminal', async () => {
  const second = user('second');
  const f = fixture([...start, attestation, splice([step, notice, second]), failed]);
  const read = await f.inspect();
  expect(read).toMatchObject({ status: 'failed', hasActiveRun: true, activity: { nextStep: 3, linkedSteps: 2 } });
  expect(read.stranded.map((item: { id: string }) => item.id)).toEqual([step.id, second.id]);
  expect(f.handle.append).not.toHaveBeenCalled();
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(false);
  const batch = { ...params, expected: read.stranded };
  expect(await recoverDesktopSteers(f.ctx, batch)).toBe(true);
  expect(f.events.slice(-2).map(row => row.data)).toMatchObject([{ start: 2, outcome: 'canceled' }, { start: 0, outcome: 'canceled' }]);
  expect(f.handle.flush).toHaveBeenCalledTimes(1);
  expect(await f.inspect()).toMatchObject({ status: 'failed', hasActiveRun: false, activity: { nextStep: 1 }, discardedSteers: expect.any(Array) });
  expect(await recoverDesktopSteers(f.ctx, batch)).toBe(true);
  expect(f.handle.append).toHaveBeenCalledTimes(1);
});

test('live recovery checks the real queue and runs only inside idle maintenance', async () => {
  const f = fixture([...start, splice([step]), failed], [step]);
  f.agent.status = 'running';
  expect((await f.inspect()).stranded).toBeUndefined();
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(false);
  f.agent.status = 'idle';
  f.agent.inbox.nextStep[0] = { ...step, content: [] };
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(false);
  f.agent.inbox.nextStep[0] = step;
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(true);
  expect(f.services.fileUploads.retirePrompt).toHaveBeenCalledWith(f.agent, 'steer');
  expect(f.agent.inbox.remove).toHaveBeenCalledTimes(1);
  expect(f.services.sessions.flush).toHaveBeenCalledWith(f.agent.session);
  expect(await f.inspect()).toMatchObject({ status: 'failed', hasActiveRun: false, discardedSteers: expected });
});

test('passive notices are preserved only when the whole live inbox is accounted for', async () => {
  for (const kind of ['completed', 'error', 'interrupted', 'aborted']) {
    const f = fixture([...start, event('turn/end', { turn: 1, reason: { kind } }), attestation, splice([notice])], [notice]);
    expect((await f.inspect()).hasActiveRun).toBe(false);
    f.agent.inbox.nextTurn.push(user('other'));
    expect((await f.inspect()).hasActiveRun).toBe(true);
    expect(f.agent.inbox.remove).not.toHaveBeenCalled();
  }
  const unauthenticated = fixture([...start, failed, splice([notice])], [notice]);
  expect((await unauthenticated.inspect()).hasActiveRun).toBe(true);
});

test('a flush failure, a changed payload and a successor never produce confirmation', async () => {
  const f = fixture([...start, splice([step]), failed], [step]);
  const stale = [{ ...expected[0], content: [] }];
  expect(await recoverDesktopSteers(f.ctx, { ...params, expected: stale })).toBe(false);
  expect(f.agent.inbox.remove).not.toHaveBeenCalled();
  f.services.sessions.flush.mockResolvedValueOnce(false);
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(false);
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(true);
  expect(f.agent.inbox.remove).toHaveBeenCalledTimes(1);
  const cold = fixture([...start, splice([step]), failed]);
  cold.services.sessions.get.mockReturnValue({});
  expect(await recoverDesktopSteers(cold.ctx, request)).toBe(false);
  expect(cold.handle.append).not.toHaveBeenCalled();
});

test('only a post-terminal discard is recoverable after a previous Host disposed its inbox', async () => {
  const removed = splice([], 1, 'next-step', 'canceled');
  const before = fixture([...start, splice([step]), removed, failed]);
  const after = fixture([...start, splice([step]), failed, removed]);
  expect((await before.inspect()).discardedSteers).toBeUndefined();
  expect(await recoverDesktopSteers(before.ctx, request)).toBe(false);
  expect((await after.inspect()).discardedSteers).toEqual(expected);
  expect(await recoverDesktopSteers(after.ctx, request)).toBe(true);
  expect(after.handle.append).not.toHaveBeenCalled();
});

test('consumed and unconsumed linked steps remain distinct', async () => {
  const prior = user('second');
  const f = fixture([...start, splice([prior]), splice([], 1), event('user/message', prior), splice([step]), failed]);
  expect(await f.inspect()).toMatchObject({ stranded: expected, records: [{ data: prior }] });
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(true);
});

test('foreign, promoted, ambiguous, busy, consumed and superseded inputs cannot be released', async () => {
  for (const tail of [
    [splice([step])],
    [splice([step, user('other')]), failed],
    [splice([step, notice]), failed],
    [splice([step]), splice([user('other')], 0, 'next-turn'), failed],
    [splice([step], 0, 'next-turn'), failed],
    [splice([step]), event('subagent/catalog', { childId: 'child' }), failed],
    [splice([step]), event('user/message', step), failed],
    [splice([step]), splice([], 1), event('user/message', step), splice([user('steer', 'dup')]), failed],
    [splice([step]), failed, event('turn/start', { turn: 2 })],
    [failed, splice([step])],
    [splice([step]), event('turn/end', { turn: 1, reason: { kind: 'completed' } })],
  ]) {
    const f = fixture([...start, ...tail]);
    expect((await f.inspect()).stranded).toBeUndefined();
    expect(await recoverDesktopSteers(f.ctx, request)).toBe(false);
    expect(f.handle.append).not.toHaveBeenCalled();
  }
  const f = fixture([...start, splice([step]), failed]);
  expect((await remoteTurnOperation(f.ctx, { ...params, localSteerIds: [] }, false)).stranded).toBeUndefined();
  f.handle.state.tornTruncateTo = 9;
  expect(await recoverDesktopSteers(f.ctx, request)).toBe(false);
  expect(f.handle.append).not.toHaveBeenCalled();
});
