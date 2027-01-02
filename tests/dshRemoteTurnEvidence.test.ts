import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

import { dsh } from '../package.json';
import { DshRemoteTurnUnknownReason, DshSessionIdleReason, DshStepContextSource } from '../src/shared/dshEngine/hostConstants';

const plugin = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/remote-turn.mjs')).href;
const { inspectRemoteTurn, inspectSessionIdle, remoteTurnOperation, repairInterruptedRemoteTurn } = await import(plugin);
const input = (id: string) => ({ id, source: { kind: 'user', rpcId: id } });
const row = (seq: number, type: string, data: object) => ({ seq, type, data });
const inbox = (seq: number, inserted: object[], removedCount = 0) =>
  row(seq, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount, inserted });
const start = (seq: number, turn: number) => row(seq, 'turn/start', { turn });
const end = (seq: number, turn: number) => row(seq, 'turn/end', { turn, reason: { kind: 'completed' } });

test('only a complete, idle, exclusively held journal can confirm non-admission', async () => {
  const events = [inbox(0, [input('previous')]), start(1, 1), inbox(2, [], 1), end(3, 1)];
  const writer = { id: 's', access: 'write', inheritedEventCount: 0, read: vi.fn(async () => ({ events })), close: vi.fn() };
  const open = vi.fn(async () => writer);
  let live = false;
  const ctx = { get: (key: string) => key === 'sessionPersistence' ? { open } : { get: () => live } };
  const confirm = (requestId = 'missing') => remoteTurnOperation(ctx, { sessionId: 's', requestId, confirmNotReceived: true }, false);
  expect(await confirm()).toMatchObject({ requestNotReceived: true });
  expect(open).toHaveBeenCalledWith('s', 'write');
  expect(await confirm('previous')).not.toHaveProperty('requestNotReceived', true);
  writer.read.mockResolvedValueOnce({ events: events.slice(1) });
  expect(await confirm()).not.toHaveProperty('requestNotReceived', true);
  writer.read.mockResolvedValueOnce({ events: events.slice(0, 3) });
  expect(await confirm()).not.toHaveProperty('requestNotReceived', true);
  expect(writer.close).toHaveBeenCalledTimes(4);
  open.mockRejectedValueOnce(Object.assign(new Error(), { name: 'SessionAlreadyOwnedError' }));
  expect(await confirm()).not.toHaveProperty('requestNotReceived', true);
  live = true;
  expect(await confirm()).not.toHaveProperty('requestNotReceived', true);
  expect(open).toHaveBeenCalledTimes(5);
});

test('explicit continuation forks only a closed idle prefix with no outstanding background work', async () => {
  const prefix = [inbox(0, [input('previous')]), start(1, 1), inbox(2, [], 1), end(3, 1)];
  const inspect = (events: typeof prefix, requestId = 'missing') => remoteTurnOperation({
    get: (key: string) => key === 'sessionPersistence' ? { open: async () => ({
      id: 's', access: 'write', inheritedEventCount: 0, read: async () => ({ events }), close: vi.fn(),
    }) } : undefined,
  }, { sessionId: 's', requestId, confirmContinuation: true }, false);
  expect(await inspect(prefix)).toMatchObject({ continuationBoundary: 3, journalRevision: expect.any(String) });
  expect(await inspect(prefix, 'previous')).not.toHaveProperty('continuationBoundary');
  expect(await inspect([prefix[0], ...prefix.slice(2)])).not.toHaveProperty('continuationBoundary');
  expect(await inspect([...prefix, inbox(4, [input('missing')])])).not.toHaveProperty('continuationBoundary');
  expect(await inspect([...prefix, row(4, 'job/registered', { jobId: 'job' })])).not.toHaveProperty('continuationBoundary');
  expect(await inspect([...prefix, start(4, 2)])).not.toHaveProperty('continuationBoundary');
});

test('a historical rollback must copy the exact prefix before the failed request entered the source', async () => {
  const prefix = [inbox(0, [input('previous')]), start(1, 1), inbox(2, [], 1), end(3, 1)];
  const source = [...prefix, inbox(4, [input('request')]), start(5, 2), inbox(6, [], 1),
    row(7, 'user/message', input('request')), row(8, 'turn/end', { turn: 2,
      reason: { kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED' } } })];
  const fork = [...prefix, row(4, 'session/end-seed', { inherited: true })];
  const payload = { sessionId: 'source', requestId: 'request', overflowRollbackSession: 'fork' };
  function inspect(original = source, copy = fork, request = payload.requestId) {
    const persistence = { open: async (id: string) => ({ inheritedEventCount: id === 'fork' ? prefix.length : 0,
      read: async () => ({ events: id === 'fork' ? copy : original }), close: async () => {} }) };
    return remoteTurnOperation({ get: (key: string) => key === 'sessionPersistence' ? persistence : undefined },
      { ...payload, requestId: request }, false);
  }
  expect(await inspect()).toEqual({ status: 'failed', hasActiveRun: false, overflowRollbackSession: 'fork' });
  expect(await inspect(source, [inbox(0, [input('other')]), ...fork.slice(1)])).toEqual({ status: 'unknown' });
  expect(await inspect(source, [...fork, start(5, 3)])).toEqual({ status: 'unknown' });
  expect(await inspect(source, fork, 'unrelated')).toEqual({ status: 'unknown' });
  expect(await inspect([...source.slice(0, 7), row(7, 'tool/call', {}), source[8]])).toEqual({ status: 'unknown' });
  expect(await inspect([...source.slice(0, 8), end(8, 2)])).toEqual({ status: 'unknown' });
});

test('an older request cannot cancel its successor even while the next turn is open', async () => {
  const events = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), end(3, 1),
    inbox(4, [input('b')]), start(5, 2), inbox(6, [], 1)];
  const cancel = vi.fn();
  const agent = { session: { snapshotEvents: () => events, inheritedEventCount: 0 }, cancel };
  const context = { get: () => ({ get: () => agent }) };
  expect(await remoteTurnOperation(context, { sessionId: 's', requestId: 'a' }, true))
    .toMatchObject({ status: 'succeeded', hasActiveRun: true, canCancel: false });
  expect(cancel).not.toHaveBeenCalled();
  await remoteTurnOperation(context, { sessionId: 's', requestId: 'b' }, true);
  expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true });
});

test('live stop receipts are bound to the original request and turn, including after a lost response', async () => {
  const events = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1)];
  const cancel = vi.fn();
  const agent = { session: { snapshotEvents: () => events, inheritedEventCount: 0 }, cancel };
  const context = { get: (key: string) => key === 'agents' ? { get: () => agent } : undefined };
  const target = { sessionId: 's', requestId: 'a', stopId: 'op' };
  const inspect = (stop: boolean) => remoteTurnOperation(context, target, stop, true);
  expect(await inspect(true)).toMatchObject({ stopId: 'op', cancelRequested: true, hasActiveRun: true });
  expect(await inspect(false)).toMatchObject({ stopId: 'op', cancelRequested: true });
  await inspect(true);
  expect(cancel).toHaveBeenCalledOnce();
  events.push(end(3, 1), inbox(4, [input('b')]), start(5, 2), inbox(6, [], 1));
  expect(await inspect(true)).toMatchObject({ status: 'succeeded', hasActiveRun: true });
  expect(cancel).toHaveBeenCalledOnce();
});

test.each(['bash', 'pwsh'])('%s foreground, promoted, detached and unrelated commands retain distinct ownership', async shell => {
  const { foregroundCommands, desktopCommands } = await import(
    pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/desktop-commands.mjs')).href
  );
  const jobs = ['fg', 'bg', 'other'].map((id, startedAt) => ({
    id, startedAt, owner: id === 'other' ? 'another' : 's', kind: shell, status: 'running', label: id,
  }));
  const events = [start(0, 2), ...jobs.flatMap((job, i) => [
    row(i * 2 + 1, 'tool/call', { name: shell, callId: job.id, arguments: JSON.stringify({
      command: job.label, run_in_background: job.id === 'bg',
    }) }),
    row(i * 2 + 2, 'job/registered', { ...job, jobId: job.id, toolCall: { callId: job.id, rootCallId: job.id } }),
  ])];
  const agent = { session: { snapshotEvents: () => events, inheritedEventCount: 0 } };
  const kill = vi.fn();
  const context = { get: (key: string) => key === 'agents' ? { get: () => agent } : { list: () => jobs, kill } };
  expect(foregroundCommands(context, 's', agent, 1, true)).toBe(0);
  expect(foregroundCommands(context, 's', agent, 2, true)).toBe(1);
  expect(kill.mock.calls.map(args => args[0])).toEqual(['fg']);
  expect(desktopCommands(context, { sessionId: 's' })).toMatchObject([{ id: 'bg', startedAt: 1 }]);
  expect(() => desktopCommands(context, { sessionId: 's', command: { id: 'bg', startedAt: 2 } })).toThrow();
  desktopCommands(context, { sessionId: 's', command: { id: 'bg', startedAt: 1 } });
  expect(kill.mock.calls.map(args => args[0])).toEqual(['fg', 'bg']);
  jobs[0].kind = shell === 'pwsh' ? 'bash' : 'pwsh';
  expect(foregroundCommands(context, 's', agent, 2, true)).toBe(0);
  expect(kill).toHaveBeenCalledTimes(2);
});

test('a replayed inherited identity and a batch of different users inputs cannot authorize cancellation', () => {
  const replay = [inbox(0, [input('a')]), row(1, 'agent/inbox/spliced',
    { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' }),
  inbox(2, [input('a')]), start(3, 1), inbox(4, [], 1)];
  expect(inspectRemoteTurn(replay, 2, 'a')).toMatchObject({ status: 'unknown', canCancel: false });
  const shared = [inbox(0, [input('a'), input('b')]), start(1, 1), inbox(2, [], 2)];
  expect(inspectRemoteTurn(shared, 0, 'a')).toMatchObject({ status: 'running', canCancel: false });
});

test('a delegated request completes only after the correlated child notice and parent continuation end', () => {
  const events = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1),
    row(3, 'subagent/catalog', { childId: 'child' }), end(4, 1)];
  expect(inspectRemoteTurn(events, 0, 'a')).toMatchObject({ status: 'running', hasActiveRun: true });
  const notice = { id: 'notice', source: { kind: 'subagent-settled', senderSessionId: 'child' } };
  const complete = [...events, inbox(5, [notice]), start(6, 2), inbox(7, [], 1),
    row(8, 'user/message', notice), end(9, 2)];
  expect(inspectRemoteTurn(complete, 0, 'a')).toMatchObject({ status: 'succeeded', hasActiveRun: false });
});

test('only unambiguous completed source turns can add messages to a recovery page', () => {
  const assistant = (seq: number) => row(seq, 'assistant/message', { content: 'reply' });
  const events = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), assistant(3), end(4, 1),
    inbox(5, [input('b')]), start(6, 2), inbox(7, [], 1), assistant(8), end(9, 2)];
  expect(inspectRemoteTurn(events, 0, 'a', -1).records.map((event: { seq: number }) => event.seq)).toEqual([3]);
  expect(inspectRemoteTurn(events, 0, 'a', 3).records).toEqual([]);
  const shared = [inbox(0, [input('a'), input('b')]), start(1, 1), inbox(2, [], 2), assistant(3), end(4, 1)];
  expect(inspectRemoteTurn(shared, 0, 'a', -1).records).toEqual([]);
});

test('only a durably linked desktop steer shares terminal and replay evidence, never cancellation or interaction authority', async () => {
  const both = [inbox(0, [input('a'), input('b')]), start(1, 1), inbox(2, [], 2),
    row(3, 'user/message', input('a')), row(4, 'user/message', input('b')),
    row(5, 'tool/call', { name: 'ask_user_question', callId: 'call' })];
  const ctx = { get: () => ({ get: () => ({ status: 'running', session: { inheritedEventCount: 0, snapshotEvents: () => both }, cancel: vi.fn() }) }) };
  const params = { sessionId: 'native', requestId: 'a', localSteerIds: ['b'] };
  expect(await remoteTurnOperation(ctx, { ...params, interaction: { toolName: 'ask_user_question', callId: 'call' } }, false))
    .toMatchObject({ interactionOwned: false });
  expect(await remoteTurnOperation(ctx, params, true)).toMatchObject({ canCancel: false });
  for (const [kind, status] of [['completed', 'succeeded'], ['max-tokens', 'succeeded'], ['interrupted', 'interrupted']]) {
    const terminal = [...both, row(6, 'turn/end', { turn: 1, reason: { kind } })];
    expect(inspectRemoteTurn(terminal, 0, 'a', -1)).toMatchObject({ status: 'unknown', canCancel: false, records: [] });
    expect(inspectRemoteTurn(terminal, 0, 'a', -1, undefined, ['b'])).toMatchObject({ status, canCancel: false, records: [both[4], both[5]] });
    expect(inspectRemoteTurn([...both, row(6, 'user/message', input('unrelated')), end(7, 1)], 0, 'a', -1, undefined, ['b']))
      .toMatchObject({ status: 'unknown', records: [] });
  }
});

test('a linked steer that woke a later native turn can replay only its own rows and never changes the original terminal', () => {
  const first = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', input('a')), end(4, 1)];
  const steer = [inbox(5, [input('b')]), start(6, 2), inbox(7, [], 1), row(8, 'user/message', input('b')),
    row(9, 'assistant/message', { content: 'steer output' }), row(10, 'turn/end', { turn: 2, reason: { kind: 'error' } })];
  expect(inspectRemoteTurn([...first, ...steer], 0, 'a', -1, undefined, ['b']))
    .toMatchObject({ status: 'succeeded', records: [steer[3], steer[4]], canCancel: false });
  const foreign = row(9, 'user/message', input('c'));
  expect(inspectRemoteTurn([...first, ...steer.slice(0, -1), foreign, steer[5]], 0, 'a', -1, undefined, ['b']))
    .toMatchObject({ status: 'succeeded', records: [] });
});

test('a settlement from a child spawned during a mixed turn cannot restore exclusive authority', () => {
  const other = { id: 'child-settled', source: { kind: 'subagent-settled', senderSessionId: 'child' } };
  const events = [inbox(0, [input('a'), input('b')]), start(1, 1), inbox(2, [], 2),
    row(3, 'user/message', input('a')), row(4, 'user/message', input('b')),
    row(5, 'subagent/catalog', { childId: 'child' }), end(6, 1), inbox(7, [other]), start(8, 2), inbox(9, [], 1)];
  expect(inspectRemoteTurn(events, 0, 'a')).toMatchObject({ status: 'unknown', canCancel: false });
  expect(inspectRemoteTurn([...events, end(10, 2)], 0, 'a', -1, undefined, ['b'])).toMatchObject({ status: 'unknown', records: [] });
});

const stepInput = (seq: number, message: object) => [
  row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [message] }),
  row(seq + 1, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] }),
  row(seq + 2, 'user/message', message),
];
const originalTurn = [inbox(0, [input('root')]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', input('root'))];
const childNotice = (id: string) => ({
  id: 'result-' + id, source: { kind: 'subagent-settled', senderSessionId: id, form: 'notice', stopReason: 'completed' },
});

test('cold repair recognizes a next-step steer carried into the same child’s settlement turn', async () => {
  const relay = { id: 'reply', source: { kind: 'agent-message', senderSessionId: 'child', form: 'relay' } };
  const notice = childNotice('child');
  const steer = input('desktop-steer-adjust');
  const [admit, claim, consumed] = stepInput(10, steer);
  const previous = [...originalTurn, row(4, 'subagent/catalog', { childId: 'child' }), end(5, 1),
    inbox(6, [relay]), start(7, 2), inbox(8, [], 1), row(9, 'user/message', relay)];
  const wake = [end(11, 2), inbox(12, [notice]), start(13, 3), inbox(14, [], 1), row(15, 'user/message', notice)];
  const tail = row(18, 'step/start', { turn: 3, step: 2 });
  const params = { sessionId: 'native', requestId: 'root', localSteerIds: [steer.id] };
  const journal = (rows: typeof previous) => rows.map((event, seq) => ({ ...event, seq }));
  const events = journal([...previous, admit, ...wake, claim, consumed, tail]);
  const append = vi.fn(async (rows: typeof events) => { events.push(...rows); });
  const open = vi.fn(async () => ({ id: params.sessionId, access: 'write', inheritedEventCount: 0,
    read: async () => ({ events }), append, flush: vi.fn(), close: vi.fn() }));
  const ctx = { get: (key: string) => key === 'sessionPersistence' ? { open } : undefined };
  const closeTurn = () => [row(events.length, 'turn/end', { turn: 3, reason: { kind: 'interrupted' } })];
  expect(await remoteTurnOperation(ctx, params, true, true)).toMatchObject({
    status: 'unknown', turn: 3, unknownReason: DshRemoteTurnUnknownReason.ColdRunning, mayRepairInterruptedTurn: true, canCancel: false,
  });
  expect(inspectRemoteTurn(events, 0, params.requestId, -1, undefined, params.localSteerIds))
    .toMatchObject({ canCancel: false, cancellableChildren: [], records: [] });
  expect(await repairInterruptedRemoteTurn(ctx, { ...params, localSteerIds: [] }, closeTurn)).toBe(false);
  expect(await repairInterruptedRemoteTurn(ctx, params, closeTurn)).toBe(true);
  expect(await repairInterruptedRemoteTurn(ctx, params, closeTurn)).toBe(false);
  expect(append).toHaveBeenCalledOnce();
  expect(await remoteTurnOperation(ctx, params, false, true)).toMatchObject({ status: 'interrupted', hasActiveRun: false });
  expect(await remoteTurnOperation(ctx, { ...params, afterSeq: -1 }, false))
    .toMatchObject({ status: 'interrupted', records: [expect.objectContaining({ type: 'user/message', data: steer })] });

  for (const middle of [
    [admit, ...wake.slice(0, -1), claim, consumed],
    [admit, ...wake.slice(0, -1), row(15, 'user/message', childNotice('unrelated')), claim, consumed],
    [admit, ...wake, claim, consumed, consumed],
    [admit, ...wake, claim],
    [admit, ...wake, claim, row(17, 'user/message', { ...steer, id: 'other' })],
    [admit, ...wake, claim, row(17, 'user/message', { ...input('other'), id: steer.id })],
    [admit, ...wake, consumed],
    [admit, end(11, 2), start(12, 3), end(13, 3), inbox(14, [notice]), start(15, 4), inbox(16, [], 1),
      row(17, 'user/message', notice), claim, consumed],
    [admit, row(11, 'turn/end', { turn: 2, reason: { kind: 'error' } }), ...wake.slice(1), claim, consumed],
    [admit, ...wake, claim, consumed, row(18, 'user/message', input('foreign'))],
    [admit, ...wake, claim, consumed, row(18, 'job/registered', { jobId: 'active' })],
    [admit, ...wake, claim, consumed, row(18, 'subagent/catalog', { childId: 'active' })],
    [admit, ...wake, claim, consumed, inbox(18, [input('successor')])],
    [admit, ...wake, claim, consumed, ...stepInput(18, { ...steer, id: 'duplicate' })],
    [admit, end(11, 2), start(12, 3), claim, consumed],
    [inbox(10, [steer]), end(11, 2), inbox(12, [notice]), start(13, 3), inbox(14, [], 2),
      row(15, 'user/message', notice), consumed],
  ]) {
    const evidence = inspectRemoteTurn(journal([...previous, ...middle, tail]), 0, params.requestId, -1, undefined, params.localSteerIds);
    expect(evidence._mayRepair).toBeUndefined();
    expect(evidence.canCancel).toBe(false);
  }
});

test('a consumed native next-step steer preserves the outcome and replay of its own delegated turn', () => {
  const events = [...originalTurn, row(4, 'subagent/catalog', { childId: 'A' }),
    ...stepInput(5, input('adjust')), row(8, 'subagent/catalog', { childId: 'B' }),
    ...stepInput(9, childNotice('A')), ...stepInput(12, input('more'))];
  const inspect = (tail: object[], linked = ['adjust', 'more']) =>
    inspectRemoteTurn([...events, ...tail], 0, 'root', -1, undefined, linked);
  expect(inspect([end(15, 1)])).toMatchObject({ status: 'running', hasActiveRun: true });
  const done = [...stepInput(15, childNotice('B')), end(18, 1)];
  expect(inspect(done)).toMatchObject({ status: 'succeeded', hasActiveRun: false, records: [events[7], events[14]] });
  expect(inspect(done, ['adjust'])).toMatchObject({ status: 'unknown', records: [] });
  expect(inspect([...stepInput(15, input('foreign')), end(18, 1)])).toMatchObject({ status: 'unknown', records: [] });
  expect(inspect([row(15, 'subagent/catalog', { childId: 'external', mode: 'external' }), end(16, 1)]))
    .toMatchObject({ status: 'unknown', records: [] });
  expect(inspect([inbox(15, [childNotice('B')]), end(16, 1), start(17, 2), inbox(18, [], 1),
    row(19, 'user/message', childNotice('B')), end(20, 2)])).toMatchObject({ status: 'succeeded', hasActiveRun: false });
});

test('local steer evidence never authorizes remote cancellation or approval of a delegated turn', async () => {
  const events = [...originalTurn, row(4, 'subagent/catalog', { childId: 'child' }), ...stepInput(5, input('adjust')),
    row(8, 'tool/call', { name: 'ask_user_question', callId: 'question' })];
  const cancel = vi.fn(), interrupt = vi.fn();
  const agent = { session: { inheritedEventCount: 0, snapshotEvents: () => events }, cancel };
  const ctx = { get: (key: string) => key === 'agents' ? new Map([['parent', agent]]) : { interrupt } };
  const params = { sessionId: 'parent', requestId: 'root', localSteerIds: ['adjust'] };
  expect(await remoteTurnOperation(ctx, params, true)).toMatchObject({ canCancel: false });
  expect(await remoteTurnOperation(ctx, { ...params, interaction: { toolName: 'ask_user_question', callId: 'question' } }, false))
    .toMatchObject({ interactionOwned: false });
  expect(cancel).not.toHaveBeenCalled();
  expect(interrupt).not.toHaveBeenCalled();
});

function stoppedWithLateNotice() {
  const abort = (seq: number, turn: number) => row(seq, 'turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  const root = { ...input('root'), role: 'user', content: [] };
  const catalog = (seq: number, childId: string) => row(seq, 'subagent/catalog', { childId, mode: 'continuable', childCreatedAt: 1000 });
  const notice = (id: string) => ({ ...childNotice(id), role: 'user', content: [] });
  const events: Array<ReturnType<typeof row> & { time?: number }> = [inbox(0, [root]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', root), catalog(4, 'A'), catalog(5, 'B'),
    abort(6, 1), inbox(7, [notice('A')]), start(8, 2), inbox(9, [], 1), row(10, 'user/message', notice('A')),
    ...stepInput(11, notice('B')).slice(0, 1), abort(12, 2)].map((event, index) => ({ ...event, time: index + 1000 }));
  const activation = { id: 'task', source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' } };
  const childEvents = [row(0, 'subagent/descriptor', { version: 3, provider: 'spawn', mode: 'continuable' }),
    inbox(1, [activation]), start(2, 1), inbox(3, [], 1), row(4, 'user/message', activation), end(5, 1)];
  const childAgent = (id: string) => ({
    status: 'idle', inbox: { hasPending: false },
    session: { inheritedEventCount: 0, header: { origin: 'subagent', parentSession: 'parent', id, createdAt: 1000 },
      get seq() { return childEvents.length; }, snapshotEvents: () => childEvents },
  });
  const child = childAgent('B');
  const nextStep = [notice('B')];
  const splice = vi.fn((target: string, start: number, removedCount: number, inserted: object[]) => {
    events.push({ ...row(events.length, 'agent/inbox/spliced', { target, start, removedCount, inserted, outcome: 'canceled' }), time: 1013 });
    nextStep.splice(start, removedCount);
  });
  const parent = { status: 'idle', runMaintenance: (job: (signal: AbortSignal) => unknown) => job(new AbortController().signal),
    session: { inheritedEventCount: 0, get seq() { return events.length; }, snapshotEvents: () => events },
    inbox: { nextStep, nextTurn: [], get hasPending() { return nextStep.length > 0; }, splice } };
  const agents = new Map<string, unknown>([['parent', parent], ['A', childAgent('A')], ['B', child]]);
  const sessions = { flush: vi.fn(async () => true) };
  const ctx = { get: (key: string) => key === 'agents' ? agents : key === 'sessions' ? sessions : undefined };
  const params = { sessionId: 'parent', requestId: 'root' };
  const stop = () => remoteTurnOperation(ctx, { ...params, confirmChildren: { turn: 2 } }, true, true);
  return { events, childEvents, agents, child, parent, ctx, params, stop, splice, sessions };
}

test('only the pending desktop stop can discard a verified child notice left after the second user abort', async () => {
  const { ctx, params, stop, splice, events } = stoppedWithLateNotice();
  expect(await remoteTurnOperation(ctx, params, true)).toMatchObject({ status: 'running', hasActiveRun: true });
  expect(await remoteTurnOperation(ctx, params, false, true)).toMatchObject({ canFinalizeChildren: true });
  expect(splice).not.toHaveBeenCalled();
  expect(await stop()).toMatchObject({ status: 'cancelled', hasActiveRun: false });
  expect(await remoteTurnOperation(ctx, params, true, true)).toMatchObject({ status: 'cancelled', hasActiveRun: false });
  expect(splice).toHaveBeenCalledExactlyOnceWith('next-step', 0, 1, []);
  expect(inspectRemoteTurn(events, 0, 'root')).toMatchObject({ status: 'cancelled', hasActiveRun: false });
  events.push(inbox(14, [input('successor')]), start(15, 3), inbox(16, [], 1), end(17, 3));
  expect(inspectRemoteTurn(events, 0, 'root')).toMatchObject({ status: 'cancelled', hasActiveRun: false });
});

test('a stopped notice cannot release the parent until a retry persists its removal', async () => {
  const { sessions, stop, splice, ctx, params } = stoppedWithLateNotice();
  sessions.flush.mockResolvedValueOnce(false);
  expect(await stop()).toMatchObject({ status: 'unknown' });
  expect(await remoteTurnOperation(ctx, params, false, true)).toMatchObject({ status: 'cancelled', hasActiveRun: false });
  expect(splice).toHaveBeenCalledOnce();
  expect(sessions.flush).toHaveBeenCalledTimes(2);
});

test('a stop preserves foreign, active, reused, mixed or changed queues and unsettled jobs', async () => {
  for (const change of [
    ({ child }) => { child.status = 'running'; },
    ({ child }) => { child.session.header.parentSession = 'different'; },
    ({ childEvents }) => { childEvents.push(inbox(6, [input('second')]), start(7, 2)); },
    ({ childEvents }) => { childEvents[0] = row(0, 'subagent/descriptor', { provider: 'other', mode: 'continuable' }); },
    ({ childEvents }) => { childEvents[1] = inbox(1, [{ id: 'task', source: { kind: 'agent-message', form: 'relay', senderSessionId: 'other' } }]); },
    ({ agents }) => { agents.delete('B'); },
    ({ events }) => { events.push(inbox(13, [input('another')])); },
    ({ events }) => { events[5] = row(5, 'subagent/catalog', { childId: 'B', mode: 'external' }); },
    ({ events }) => { events.push(row(13, 'job/registered', { jobId: 'job' })); },
    ({ events }) => { events.push(start(13, 3), end(14, 3)); },
    ({ events }) => { events[12] = end(12, 2); },
    ({ events }) => { queueMicrotask(() => events.push(inbox(13, [input('race')]))); },
  ] as Array<(fixture: ReturnType<typeof stoppedWithLateNotice>) => void>) {
    const fixture = stoppedWithLateNotice();
    change(fixture);
    await fixture.stop();
    expect(fixture.splice).not.toHaveBeenCalled();
  }
});

test('a spawned child initialized by its parent relay is stoppable only from the original desktop turn', async () => {
  const { agents, child, childEvents, params } = stoppedWithLateNotice();
  const interrupt = vi.fn();
  const cancel = vi.fn();
  const session = { inheritedEventCount: 0, snapshotEvents: () => [...originalTurn, row(4, 'subagent/catalog', { childId: 'B' })] };
  agents.set('parent', { session, cancel });
  child.status = 'running';
  childEvents[5] = row(5, 'tool/call', { name: 'ask_user_question', callId: 'question' });
  const ctx = { get: (key: string) => key === 'agents' ? agents : { interrupt } };
  expect(await remoteTurnOperation(ctx, { ...params, interaction: {
    childId: 'B', toolName: 'ask_user_question', callId: 'question',
  } }, false)).toMatchObject({ interactionOwned: false });
  await remoteTurnOperation(ctx, params, true);
  expect(interrupt).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
  await remoteTurnOperation(ctx, params, true, true);
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('B', { kind: 'ancestor', agent: agents.get('parent') });
  expect(cancel).toHaveBeenCalledOnce();
});

test('after restart only the exclusive stop writer can persist a discard, without activating or replaying a prompt', async () => {
  const { events, params, agents } = stoppedWithLateNotice();
  agents.delete('parent');
  const rows = events.map(event => ({ ...event, time: event.seq + 1000 }));
  const append = vi.fn((added: typeof rows) => rows.push(...added));
  const flush = vi.fn();
  const open = vi.fn(async (id: string, access: string) => ({
    id, access, inheritedEventCount: 0, read: async () => ({ events: rows }), append, flush, close: vi.fn(),
  }));
  const ctx = { get: (key: string) => key === 'agents' ? agents : { open, get: () => undefined } };
  await remoteTurnOperation(ctx, params, false, true);
  expect(append).not.toHaveBeenCalled();
  expect(await remoteTurnOperation(ctx, { ...params, confirmChildren: { turn: 2 } }, true, true))
    .toMatchObject({ status: 'cancelled', hasActiveRun: false });
  expect(open).toHaveBeenCalledWith('parent', 'write');
  expect(await remoteTurnOperation(ctx, params, false)).toMatchObject({ status: 'cancelled', hasActiveRun: false });
  expect(append).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ seq: 13, type: 'agent/inbox/spliced',
    data: { target: 'next-step', start: 0, inserted: [], removedCount: 1, outcome: 'canceled' } })]);
  expect(flush).toHaveBeenCalledOnce();
});

test('interrupts only the original active child through the native ancestor authority', async () => {
  const parentEvents = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), row(3, 'subagent/catalog', { childId: 'child' }), end(4, 1)];
  const childEvents = [inbox(0, [{ id: 'activation', source: { kind: 'user' } }]), start(1, 1), inbox(2, [], 1)];
  const parent = { session: { inheritedEventCount: 0, snapshotEvents: () => parentEvents }, cancel: vi.fn() };
  const child = { session: { header: { origin: 'subagent', parentSession: 'parent' }, inheritedEventCount: 0, snapshotEvents: () => childEvents }, status: 'running' };
  const interrupt = vi.fn();
  const ctx = { get: (key: string) => key === 'agents' ? { get: (id: string) => id === 'parent' ? parent : child } : { interrupt } };
  await remoteTurnOperation(ctx, { sessionId: 'parent', requestId: 'a' }, true);
  expect(interrupt).toHaveBeenCalledExactlyOnceWith('child', { kind: 'ancestor', agent: parent });
  expect(parent.cancel).not.toHaveBeenCalled();
  childEvents.push(end(3, 1), inbox(4, [input('other')]), start(5, 2), inbox(6, [], 1));
  await remoteTurnOperation(ctx, { sessionId: 'parent', requestId: 'a' }, true);
  expect(interrupt).toHaveBeenCalledOnce();
});

test('an absent cold native history yields unknown while I/O errors remain visible', async () => {
  const open = vi.fn().mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'SessionPersistenceNotFoundError' }))
    .mockRejectedValueOnce(new Error('read failed'));
  const ctx = { get: (key: string) => key === 'sessionPersistence' ? { open } : undefined };
  await expect(remoteTurnOperation(ctx, { sessionId: 'missing', requestId: 'a' }, false))
    .resolves.toEqual({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.SessionMissing });
  await expect(remoteTurnOperation(ctx, { sessionId: 'missing', requestId: 'a' }, false)).rejects.toThrow('read failed');
});

const PlanEvent = { Mode: 'plan/mode', Notice: 'plan-mode', Step: 'step/start' } as const;
const planNotice = (active: boolean) => {
  const text = active ? 'The user switched this session to plan mode.'
    : 'The user switched this session back to the default mode.';
  return { id: 'mode-' + active, role: 'user', source: { kind: PlanEvent.Notice, form: 'notice', summary: text },
    content: [{ type: 'text', text }] };
};

test.each([true, false])('a verified idle plan switch (%s) preserves cancellation, replay and completion', active => {
  const notice = planNotice(active);
  const prefix = [row(0, PlanEvent.Mode, { active }),
    row(1, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [notice] }),
    inbox(2, [input('a')]), start(3, 1),
    row(4, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [], removedCount: 1 }),
    inbox(5, [], 1), row(6, PlanEvent.Step, { turn: 1, step: 1 })];
  const running = [...prefix, row(7, 'user/message', notice), row(8, 'user/message', input('a'))];
  expect(inspectRemoteTurn(running, 0, 'a')).toMatchObject({ status: 'running', canCancel: true });
  expect(inspectRemoteTurn([...running, end(9, 1)], 0, 'a').status).toBe('succeeded');
  for (const events of [
    running.slice(1),
    [row(0, PlanEvent.Mode, { active: !active }), ...running.slice(1)],
    [...prefix, row(7, 'user/message', { ...notice, content: [] }), running[8]],
    [...running, row(9, 'user/message', notice)],
    [...running, row(9, 'user/message', input('b'))],
  ]) {
    expect(inspectRemoteTurn(events, 0, 'a').canCancel).toBe(false);
    expect(inspectRemoteTurn([...events, end(10, 1)], 0, 'a').unknownReason).toBe(DshRemoteTurnUnknownReason.ForeignInput);
  }
  expect(inspectRemoteTurn(running, 2, 'a').canCancel).toBe(false);
});

test('a queued plan switch can narrate once at its accepted step, never authorize another input', () => {
  const prefix = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', input('a')),
    row(4, PlanEvent.Mode, { active: true }), row(5, PlanEvent.Step, { turn: 1, step: 2 }),
    row(6, 'system/message', {})];
  const notice = planNotice(true);
  const message = row(7, 'user/message', notice);
  expect(inspectRemoteTurn([...prefix, message], 0, 'a').canCancel).toBe(true);
  for (const bad of [planNotice(false), { ...notice, source: { ...notice.source, rpcId: 'b' } },
    { ...notice, source: { ...notice.source, form: 'instructions' } }]) {
    expect(inspectRemoteTurn([...prefix, row(7, 'user/message', bad)], 0, 'a').canCancel).toBe(false);
  }
  expect(inspectRemoteTurn([...prefix, message, row(8, 'user/message', notice)], 0, 'a').canCancel).toBe(false);
});

test('native step context preserves call ownership while other admitted messages invalidate it', () => {
  const call = { toolName: 'ask_user_question', callId: 'ask-first' };
  const evidence = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1),
    row(3, 'user/message', { id: 'ctx', source: { kind: 'runtime-context', form: 'snapshot', sections: [] } }),
    row(4, 'tool/call', { callId: call.callId, name: call.toolName })];
  expect(inspectRemoteTurn(evidence, 0, 'a', undefined, call).interactionOwned).toBe(true);
  const unknown = row(5, 'user/message', { id: 'other', source: { kind: 'other-producer' } });
  expect(inspectRemoteTurn([...evidence, unknown], 0, 'a', undefined, call).interactionOwned).toBe(false);
  const otherRequest = row(5, 'user/message', { id: 'other', source: { kind: 'time-context', rpcId: 'b', form: 'snapshot', sections: [] } });
  expect(inspectRemoteTurn([...evidence, otherRequest], 0, 'a', undefined, call).interactionOwned).toBe(false);
});

const history = [
  inbox(0, [input('old')]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', input('old')),
  row(4, 'tool/result', { callId: 'old-call' }), end(5, 1),
  inbox(6, [input('current')]), start(7, 2), inbox(8, [], 1),
];
const prune = row(9, 'compaction/prune', { shadowedRange: { start: 4, end: 4 }, shadowedSeqs: [4] });
const prunedResult = { ...row(10, 'tool/result', { callId: 'old-call' }),
  surfaceOp: { op: 'replace', startSeq: 4, endSeq: 4 }, sourceEventSeqs: [4] };
const compaction = row(11, 'compaction/start', { compactionId: 'compact' });
const summary = row(12, 'compaction/summary', { compactionId: 'compact', shadowedRange: { start: 3, end: 10 }, shadowedSeqs: [3, 10] });
const checkpointMessage = { id: 'summary-message', role: 'user', source: { kind: 'compact-checkpoint', compactionId: 'compact' } };
const checkpoint = { ...row(13, 'user/message', checkpointMessage),
  surfaceOp: { op: 'replace', startSeq: 3, endSeq: 10 }, sourceEventSeqs: [11, 12, 3, 10] };

test.each([['completed', 'succeeded'], ['error', 'failed']])('compaction inside a %s turn preserves its terminal outcome and replay', async (kind, status) => {
  const reply = row(15, 'assistant/message', { content: 'current reply' });
  const events = [...history, prune, prunedResult, compaction, summary, checkpoint, row(14, 'compaction/end', { compactionId: 'compact' }),
    reply, row(16, 'turn/end', { turn: 2, reason: { kind } })];
  const payload = { sessionId: 'native', requestId: 'current', afterSeq: -1 };
  const live = { get: () => ({ get: () => ({ session: { inheritedEventCount: 0, snapshotEvents: () => events } }) }) };
  const cold = { get: (key: string) => key === 'sessionPersistence'
    ? { open: async () => ({ inheritedEventCount: 0, read: async () => ({ events }), close: vi.fn() }) } : undefined };
  for (const ctx of [live, cold]) {
    expect(await remoteTurnOperation(ctx, payload, false)).toMatchObject({ status, hasActiveRun: false, records: [reply] });
  }
});

test('an uncorrelated checkpoint or an admitted competing message keeps the turn ambiguous', () => {
  const prefix = [...history, prune, prunedResult, compaction];
  const finish = end(16, 2);
  const other = row(14, 'user/message', input('other'));
  const queued = [inbox(14, [checkpointMessage]), inbox(15, [], 1)];
  const invalid = [
    [checkpoint], [summary, { ...checkpoint, surfaceOp: { op: 'append' } }],
    [summary, { ...checkpoint, sourceEventSeqs: [11, 12, 3, 7] }],
    [summary, { ...checkpoint, data: { ...checkpointMessage, source: { ...checkpointMessage.source, compactionId: 'other' } } }],
    [summary, { ...checkpoint, data: { ...checkpointMessage, source: { ...checkpointMessage.source, sourceCommandId: 'manual' } } }],
    [summary, checkpoint, other], [summary, checkpoint, ...queued],
  ];
  for (const rows of invalid) {
    expect(inspectRemoteTurn([...prefix, ...rows, finish], 0, 'current', -1))
      .toMatchObject({ status: 'unknown', canCancel: false, records: [] });
  }
});

test.each([
  { kind: 'skill-catalog', form: 'catalog', entries: [{ name: 'a', description: 'demo' }] },
  { kind: 'model-selection', form: 'notice', summary: 'a to b' },
  { kind: 'working-directory' },
  { kind: 'repeat-tool-reminder', form: 'notice', summary: 'tool repeated' },
])('native $kind context in the inbox or step preserves ownership only with its producer receipt', source => {
  const notice = { id: 'context', source };
  const proof = { ...row(1, 'plugin:lobsterai/passive-context', { id: notice.id, kind: source.kind }), ignorable: true };
  const prefix = [inbox(0, [input('a')]), proof, start(2, 1), inbox(3, [], 1),
    inbox(4, [notice]), inbox(5, [], 1), row(6, 'user/message', input('a')), row(7, 'user/message', notice)];
  expect(inspectRemoteTurn(prefix, 0, 'a').canCancel).toBe(true);
  expect(inspectRemoteTurn([...prefix, end(8, 1)], 0, 'a').status).toBe('succeeded');
  expect(inspectRemoteTurn(prefix.filter(e => e !== proof), 0, 'a').canCancel).toBe(false);
  const spoof = { ...notice, id: 'foreign', source: { ...source, rpcId: 'b' } };
  expect(inspectRemoteTurn([...prefix, row(8, 'user/message', spoof)], 0, 'a').canCancel).toBe(false);
});

test('only a directly injected todo reminder with a matching producer receipt preserves turn ownership', () => {
  const kind = DshStepContextSource.TodoReminder;
  const text = '<system-reminder>Review the current todo list.</system-reminder>';
  const source = { kind, form: 'snapshot', sections: [{ name: kind, text }] };
  const notice = { id: 'todo-context', role: 'user', source, content: [{ type: 'text', text }] };
  const proof = { ...row(4, 'plugin:lobsterai/passive-context', { id: notice.id, kind }), ignorable: true };
  const prefix = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', input('a'))];
  const message = (data: object) => row(5, 'user/message', data);
  const valid = [...prefix, proof, message(notice)];
  expect(inspectRemoteTurn(valid, 0, 'a')).toMatchObject({ status: 'running', canCancel: true });
  expect(inspectRemoteTurn([...valid, end(6, 1)], 0, 'a')).toMatchObject({ status: 'succeeded', hasActiveRun: false });
  for (const extra of [
    [message(notice)],
    [{ ...proof, ignorable: false }, message(notice)],
    [proof, message({ ...notice, id: 'unrelated' })],
    [proof, message({ ...notice, source: { ...source, rpcId: 'other' } })],
    [proof, message({ ...notice, source: { ...source, sourceCommandId: 'other' } })],
    [proof, message({ ...notice, source: { ...source, sections: [] } })],
    [proof, message({ ...notice, content: [{ type: 'text', text: 'other input' }] })],
    [proof, inbox(5, [notice]), inbox(6, [], 1), row(7, 'user/message', notice)],
    [proof, message(notice), row(6, 'user/message', input('other'))],
  ]) {
    expect(inspectRemoteTurn([...prefix, ...extra], 0, 'a').canCancel).toBe(false);
    expect(inspectRemoteTurn([...prefix, ...extra, end(8, 1)], 0, 'a').status).toBe('unknown');
  }
});

test('a macOS activity projection with a producer receipt preserves desktop stop and completion', async () => {
  const notice = { id: 'window-notice', role: 'user', content: [{ type: 'text', text: 'Window activity' }],
    source: { kind: DshStepContextSource.CuaActivity, form: 'notice', summary: 'Computer use activity update' } };
  const proof = { ...row(4, 'plugin:lobsterai/passive-context', { id: notice.id, kind: notice.source.kind }), ignorable: true };
  const prefix = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', input('a'))];
  const projection = row(5, 'user/message', notice);
  expect(inspectRemoteTurn([...prefix, projection], 0, 'a', undefined, undefined, undefined, true))
    .toMatchObject({ status: 'running', canCancel: false, foreignSourceKinds: [notice.source.kind] });
  const events = [...prefix, proof, projection];
  const cancel = vi.fn(() => events.push(row(6, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })));
  const agent = { session: { inheritedEventCount: 0, snapshotEvents: () => events }, cancel };
  const ctx = { get: () => ({ get: () => agent }) };
  const stop = (requestId: string) => remoteTurnOperation(ctx, { sessionId: 's', requestId }, true, true);
  expect(inspectRemoteTurn([...events, end(6, 1)], 0, 'a').status).toBe('succeeded');
  for (const extra of [
    [projection],
    [{ ...proof, ignorable: false }, projection],
    [proof, row(5, 'user/message', { ...notice, id: 'other' })],
    [proof, row(5, 'user/message', { ...notice, source: { ...notice.source, rpcId: 'other' } })],
    [proof, row(5, 'user/message', { ...notice, source: { ...notice.source, form: 'instructions' } })],
    [proof, inbox(5, [notice]), inbox(6, [], 1), row(7, 'user/message', notice)],
    [proof, projection, row(6, 'user/message', input('unrelated'))],
  ]) {
    expect(inspectRemoteTurn([...prefix, ...extra], 0, 'a', undefined, undefined, undefined, true).canCancel).toBe(false);
  }
  await stop('previous');
  expect(cancel).not.toHaveBeenCalled();
  expect(await stop('a')).toMatchObject({ status: 'cancelled', hasActiveRun: false });
  await stop('a');
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'user' }, { keepInbox: true });
});

test('legacy window activity can only settle the last completed desktop stop without replay or cancellation', async () => {
  const requestId = 'desktop-original';
  const payload = { sessionId: 's', requestId, recoverCompletedCua: true };
  const notice = { id: 'activity', role: 'user',
    source: { kind: DshStepContextSource.CuaActivity, form: 'notice', summary: 'Computer use activity update' },
    content: [{ type: 'text', text: '<system-reminder>\nA user or an automated program interacted with window 12. '
      + 'Check its current state before acting on an earlier observation.\n</system-reminder>' }] };
  const append = (seq: number, data: object) => ({ ...row(seq, 'user/message', data), surfaceOp: 'append' });
  const prefix = [
    inbox(0, [input(requestId)]), start(1, 1), inbox(2, [], 1),
    row(3, 'step/start', { turn: 1, step: 1 }), append(4, { ...input(requestId), role: 'user' }),
    row(5, 'tool/call', { turn: 1, step: 1, name: 'cua_run_code', callId: 'tool' }),
    row(6, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'tool' } }),
    row(7, 'step/end', { turn: 1, step: 1 }), row(8, 'step/start', { turn: 1, step: 2 }),
  ];
  const open = [...prefix, append(9, notice)];
  const events = [...open, row(10, 'step/end', { turn: 1, step: 2 }), end(11, 1)];
  const writer = { id: 's', access: 'write', inheritedEventCount: 0, read: async () => ({ events }), close: vi.fn(), append: vi.fn() };
  const cold = { get: (key: string) => key === 'sessionPersistence' ? { open: async () => writer } : undefined };
  const cancel = vi.fn();
  const live = (rows = events, status = 'idle', hasPending = false) => ({ get: () => ({ get: () => ({
    session: { inheritedEventCount: 0, snapshotEvents: () => rows }, inbox: { hasPending }, status, cancel,
  }) }) });
  const stop = (ctx: object) => remoteTurnOperation(ctx, payload, true, true);
  for (const ctx of [live(), cold]) {
    expect(await stop(ctx)).toEqual({ status: 'succeeded', turn: 1, accepted: true, hasActiveRun: false, canCancel: false, recoveredCompletedCua: true });
    expect(await remoteTurnOperation(ctx, { ...payload, recoverCompletedCua: false }, true, true)).toMatchObject({ status: 'unknown' });
    expect(await remoteTurnOperation(ctx, payload, false, true)).toMatchObject({ status: 'unknown' });
    expect(await remoteTurnOperation(ctx, payload, true, false)).toMatchObject({ status: 'unknown' });
  }
  writer.access = 'read';
  const replace = (seq: number, entry: typeof events[number]) => events.map(e => e.seq === seq ? entry : e);
  for (const ctx of [
    cold, live(open, 'running'), live(events, 'running'), live(events, 'idle', true),
    live([...events, start(12, 2)]), live([...events, inbox(12, [input('successor')])]),
    live(replace(10, row(10, 'job/registered', { jobId: 'job' }))),
    live(replace(10, row(10, 'subagent/catalog', { childId: 'child', mode: 'external' }))),
    live(replace(9, append(9, { ...notice, source: { ...notice.source, rpcId: 'other' } }))),
    live(replace(9, append(9, { ...notice, content: [{ type: 'text', text: 'arbitrary' }] }))),
    live(replace(5, row(5, 'tool/call', { turn: 1, step: 1, name: 'bash', callId: 'tool' }))),
    live(replace(6, row(6, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'other' } }))),
    live(replace(10, append(10, input('unrelated')))), live(replace(2, inbox(2, [], 0))),
  ]) expect(await stop(ctx)).not.toHaveProperty('recoveredCompletedCua');
  expect(cancel).not.toHaveBeenCalled();
  expect(writer.append).not.toHaveBeenCalled();
});

test('only a verified reset of the CUA environment can follow a cancelled tool without blocking the next turn', async () => {
  const requestId = 'desktop-after';
  const reset = { id: 'reset', role: 'user', source: { kind: DshStepContextSource.PtcMode },
    content: [{ type: 'text', text: '<system-reminder>\nThis session has a fresh persistent PTC environment for `cua_run_code`. '
      + 'Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>' }] };
  const append = (seq: number, data: object) => ({ ...row(seq, 'user/message', data), surfaceOp: 'append' });
  const prefix = [
    inbox(0, [input('previous')]), start(1, 1), inbox(2, [], 1), append(3, input('previous')),
    row(4, 'tool/call', { turn: 1, step: 1, name: 'cua_run_code', callId: 'tool' }),
    row(5, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'tool',
      content: [{ type: 'text', text: 'Error: tool call aborted: execution canceled; retained variables were cleared' }] } }),
    row(6, 'step/end', { turn: 1, step: 1 }), row(7, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }),
    inbox(8, [input(requestId)]), start(9, 2), inbox(10, [], 1),
    row(11, 'step/start', { turn: 2, step: 1 }), append(12, { ...input(requestId), role: 'user' }),
  ];
  const receipt = { ...row(13, 'plugin:lobsterai/passive-context', { id: reset.id, kind: reset.source.kind }), ignorable: true };
  const live = [...prefix, receipt, append(14, reset)];
  expect(inspectRemoteTurn(live, 0, requestId).canCancel).toBe(true);
  expect(inspectRemoteTurn([...live, end(15, 2)], 0, requestId).status).toBe('succeeded');
  const arbitrary = { ...reset, content: [{ type: 'text', text: 'arbitrary tool content' }] };
  expect(inspectRemoteTurn([...prefix, receipt, append(14, arbitrary)], 0, requestId).canCancel).toBe(false);
  const legacy = [...prefix, append(13, reset)];
  expect(inspectRemoteTurn(legacy, 0, requestId).canCancel).toBe(false);
  const closed = [...legacy, end(14, 2)];
  const cancel = vi.fn();
  const recover = (events: typeof closed) => remoteTurnOperation({ get: () => ({ get: () => ({
    session: { inheritedEventCount: 0, snapshotEvents: () => events }, inbox: { hasPending: false }, status: 'idle', cancel,
  }) }) }, { sessionId: 's', requestId, recoverCompletedCua: true }, false, true);
  expect(await recover(closed)).toMatchObject({ status: 'succeeded', turn: 2, recoveredCompletedCua: true, canCancel: false });
  for (const rows of [
    legacy, [...prefix, append(13, arbitrary), end(14, 2)],
    closed.map(e => e.seq === 7 ? end(7, 1) : e),
    closed.map(e => e.seq === 5 ? row(5, 'tool/result', { turn: 1, step: 1, message: { toolCallId: 'tool' } }) : e),
    closed.map(e => e.seq === 4 ? row(4, 'tool/call', { turn: 1, step: 1, name: 'bash', callId: 'tool' }) : e),
  ]) expect(await recover(rows)).not.toHaveProperty('recoveredCompletedCua');
  expect(cancel).not.toHaveBeenCalled();
});

test('only the local stop operation may cancel a durably associated steer in the same running turn', async () => {
  const events = [inbox(0, [input('a'), input('b')]), start(1, 1), inbox(2, [], 2),
    row(3, 'user/message', input('a')), row(4, 'user/message', input('b'))];
  const cancel = vi.fn();
  const ctx = { get: () => ({ get: () => ({ session: { inheritedEventCount: 0, snapshotEvents: () => events }, cancel }) }) };
  const p = { sessionId: 'parent', requestId: 'a', localSteerIds: ['b'] };
  await remoteTurnOperation(ctx, p, true);
  expect(cancel).not.toHaveBeenCalled();
  await remoteTurnOperation(ctx, p, true, true);
  expect(cancel).toHaveBeenCalledOnce();
  events.push(row(5, 'user/message', input('foreign')));
  await remoteTurnOperation(ctx, p, true, true);
  expect(cancel).toHaveBeenCalledOnce();
});

test('stops proven live siblings and grandchildren when another original child has already ended', async () => {
  const childEvents = [inbox(0, [{ id: 'activation', source: { kind: 'user' } }]), start(1, 1), inbox(2, [], 1)];
  const root = { id: 'root', session: { inheritedEventCount: 0, snapshotEvents: () => [
    inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), row(3, 'subagent/catalog', { childId: 'ended' }),
    row(4, 'subagent/catalog', { childId: 'live' }), end(5, 1)] } };
  const child = (parent: string, events: object[], status: string) => ({ status, session: {
    inheritedEventCount: 0, header: { origin: 'subagent', parentSession: parent }, snapshotEvents: () => events } });
  const family: Record<string, unknown> = { root, ended: child('root', [...childEvents, end(3, 1)], 'idle'),
    live: child('root', [...childEvents, row(3, 'subagent/catalog', { childId: 'nested' })], 'running'),
    nested: child('live', childEvents, 'running') };
  const interrupt = vi.fn();
  const ctx = { get: (key: string) => key === 'agents' ? { get: (id: string) => family[id] } : { interrupt } };
  await remoteTurnOperation(ctx, { sessionId: 'root', requestId: 'a' }, true);
  expect(interrupt.mock.calls.map(call => call[0])).toEqual(['nested', 'live']);
});

test('a retired remote child requires a unique local relay from its actual parent in the current turn', async () => {
  const { ownsLocalChildRelay } = await import(plugin);
  const relay = { id: 'from-local-turn', source: { kind: 'agent-message', form: 'relay', senderSessionId: 'root' } };
  const history = [start(0, 1), row(1, 'user/message', input('old')), end(2, 1),
    start(3, 2), row(4, 'user/message', relay)];
  const child = { status: 'running', session: { header: { origin: 'subagent', parentSession: 'root' },
    seq: 5, inheritedEventCount: 0, snapshotEvents: (after: number) => history.slice(after) } };
  expect(ownsLocalChildRelay(child, 'root', new Set([relay.id]))).toBe(true);
  expect(ownsLocalChildRelay(child, 'other', new Set([relay.id]))).toBe(false);
  expect(ownsLocalChildRelay(child, 'root', new Set(['old']))).toBe(false);
  history.push(row(5, 'user/message', input('other')));
  expect(ownsLocalChildRelay(child, 'root', new Set([relay.id]))).toBe(false);
});

test('serves multiple durable replay pages from one verified revision and rereads changed logs', async () => {
  const events = [inbox(0, [input('owner')]), start(1, 1), inbox(2, [], 1)];
  for (let n = 0; n < 100; ++n) events.push(row(n + 3, 'assistant/message', { content: 'part' }));
  events.push(end(103, 1));
  let revision = 'one';
  const read = vi.fn(async () => ({ events }));
  const persistence = { stat: async () => ({ revision }), open: async () => ({ read, inheritedEventCount: 0, close: vi.fn() }) };
  const ctx = { get: (name: string) => name === 'sessionPersistence' ? persistence : undefined };
  const inspect = (afterSeq: number) => remoteTurnOperation(ctx, { sessionId: 's', requestId: 'owner', afterSeq }, false);
  const first = await inspect(-1);
  expect(first.records).toHaveLength(32);
  expect(first.hasMore).toBe(true);
  const second = await inspect(first.records.at(-1).seq);
  expect(second.records[0].seq).toBe(first.records.at(-1).seq + 1);
  expect((await inspect(102)).hasMore).toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
  revision = 'two';
  await inspect(64);
  expect(read).toHaveBeenCalledTimes(2);
  const foreign = await remoteTurnOperation(ctx, { sessionId: 's', requestId: 'other', afterSeq: -1 }, false);
  expect(foreign.records).toEqual([]);
});

test('cached root replay follows its direct child settlement and keeps grandchild records in their native session', async () => {
  const owner = 'mobile';
  const root = [inbox(0, [input(owner)]), start(1, 1), inbox(2, [], 1),
    row(3, 'subagent/catalog', { childId: 'child' }), end(4, 1)];
  const nested = [inbox(0, [input(owner)]), start(1, 1), inbox(2, [], 1),
    row(3, 'assistant/message', { content: 'private nested response' }), end(4, 1)];
  const journals = new Map([['root', root], ['grandchild', nested]]);
  const read = vi.fn((id: string) => ({ events: journals.get(id) }));
  const persistence = { stat: async (id: string) => ({ revision: journals.get(id)?.length }),
    open: async (id: string) => ({ inheritedEventCount: 0, read: () => read(id), close: vi.fn() }) };
  const ctx = { get: (name: string) => name === 'sessionPersistence' ? persistence : undefined };
  const page = (sessionId: string) => remoteTurnOperation(ctx, { sessionId, requestId: owner, afterSeq: -1 }, false);
  expect((await page('grandchild')).records).toEqual([nested[3]]);
  expect((await page('root')).records).toEqual([]);
  const notice = { id: 'settlement', source: { kind: 'subagent-settled', senderSessionId: 'child' } };
  root.push(inbox(5, [notice]), start(6, 2), inbox(7, [], 1), row(8, 'user/message', notice),
    row(9, 'assistant/message', { content: 'root final response' }), end(10, 2));
  expect(await page('root')).toMatchObject({ status: 'succeeded', records: [root[9]] });
  expect(await page('root')).toMatchObject({ status: 'succeeded', records: [root[9]] });
  expect(read).toHaveBeenCalledTimes(3);
});

test('a user-invoked skill must have both the native producer receipt and its original input in this turn', () => {
  const skill = { id: 'injected', source: { kind: 'skill-invocation', form: 'instructions', name: 'demo' } };
  const prefix = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1)];
  const marker = (cause: string, rpc = 'a') => ({ ...row(3, 'plugin:lobsterai/skill-invocation',
    { id: skill.id, name: 'demo', inputId: cause, requestId: rpc }), ignorable: true });
  const entry = row(4, 'user/message', skill);
  for (const invalid of [[], [marker('wrong')], [marker('a', 'other')]]) {
    expect(inspectRemoteTurn([...prefix, ...invalid, entry], 0, 'a').canCancel).toBe(false);
  }
  expect(inspectRemoteTurn([...prefix, marker('a'), entry, end(5, 1)], 0, 'a').status).toBe('succeeded');
});

test('an authenticated status-only idle job receipt can precede a new mobile approval', () => {
  const jobId = 'bash-1234567890abcdef';
  const summary = 'Background job settled: ' + jobId;
  const notice = { id: 'notice', role: 'user', source: { kind: 'tool-jobs', form: 'notice', summary },
    content: [{ type: 'text', text: summary }] };
  const proof = { ...row(0, 'plugin:lobsterai/quiet-job-receipt', { id: notice.id, jobId }), ignorable: true };
  const ownership = (attested: boolean, text: string) => {
    const message = { ...notice, content: [{ type: 'text', text }] };
    const events = [...attested ? [proof] : [], inbox(1, [message, input('mobile')]), start(2, 1), inbox(3, [], 2),
      row(4, 'user/message', message), row(5, 'user/message', input('mobile')), row(6, 'tool/call', { name: 'bash', callId: 'call' })];
    return inspectRemoteTurn(events, 0, 'mobile', undefined, { toolName: 'bash', callId: 'call' }).interactionOwned;
  };
  expect(ownership(true, summary)).toBe(true);
  expect(ownership(false, summary)).toBe(false);
  expect(ownership(true, summary + ' with job output')).toBe(false);
});

test('keep normal job output unless this job belonged to the last user-aborted turn', () => {
  const { isAbandonedShellJob } = require(`../scripts/dsh-patches/${dsh.version}/09-attest-quiet-job-receipt.cjs`);
  const registered = row(1, 'job/registered', { jobId: 'our-job' });
  const aborted = row(2, 'turn/end', { reason: { kind: 'aborted', reason: { kind: 'user' } } });
  const normal = row(2, 'turn/end', { reason: { kind: 'completed' } });
  const nextTurn = row(3, 'turn/start', {});
  const abandoned = (events: ReturnType<typeof row>[], id = 'our-job') =>
    isAbandonedShellJob({ seq: events.length, inheritedEventCount: 0, snapshotEvents: () => events }, id);
  expect(abandoned([registered, aborted])).toBe(true);
  expect(abandoned([registered, normal])).toBe(false);
  expect(abandoned([registered, aborted], 'another-job')).toBe(false);
  expect(abandoned([registered, aborted, nextTurn])).toBe(false);
  expect(abandoned([registered, normal, nextTurn, aborted])).toBe(false);
});

test('crash repair exclusively closes the original abandoned turn once', async () => {
  const { repairInterruptedRemoteTurn } = await import(plugin);
  const events = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1), row(3, 'tool/call', { callId: 'x' })];
  const close = vi.fn(), flush = vi.fn();
  const append = vi.fn(async (rows: typeof events) => { events.push(...rows); });
  const open = vi.fn(async () => ({ read: async () => ({ events }), inheritedEventCount: 0, close, flush, append }));
  const ctx = { get: (name: string) => name === 'sessionPersistence' ? { open } : undefined };
  const closers = () => [row(4, 'turn/end', { turn: 1, reason: { kind: 'interrupted' } })];
  const repair = (requestId: string) => repairInterruptedRemoteTurn(ctx, { sessionId: 's', requestId }, closers);
  expect(await repair('other')).toBe(false);
  open.mockRejectedValueOnce(Object.assign(new Error('owned'), { name: 'SessionAlreadyOwnedError' }));
  expect(await repair('a')).toBe(false);
  expect(append).not.toHaveBeenCalled();
  expect(await repair('a')).toBe(true);
  expect(open).toHaveBeenLastCalledWith('s', 'write');
  expect(await repair('a')).toBe(false);
  expect(append).toHaveBeenCalledTimes(1);
  expect(flush).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(3);
});

test('crash repair preserves shared turns, pending inputs and delegated work', async () => {
  const { repairInterruptedRemoteTurn } = await import(plugin);
  const base = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1)];
  for (const tail of [row(3, 'user/message', input('b')), inbox(3, [input('b')]), row(3, 'subagent/catalog', { childId: 'child' })]) {
    const append = vi.fn(), close = vi.fn();
    const ctx = { get: (name: string) => name === 'sessionPersistence' ? {
      open: async () => ({ read: async () => ({ events: [...base, tail] }), inheritedEventCount: 0, append, close }),
    } : undefined };
    expect(await repairInterruptedRemoteTurn(ctx, { sessionId: 's', requestId: 'a' },
      () => [row(4, 'turn/end', { turn: 1, reason: { kind: 'interrupted' } })])).toBe(false);
    expect(append).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  }
});

test('a verified approval policy notice preserves the request outcome and allows its desktop stop', async () => {
  const policy = (seq: number, value: string) => row(seq, 'approval/policy', { policy: value });
  const notice = { id: 'policy-notice', role: 'user', source: { kind: 'user-approval' },
    content: [{ type: 'text', text: 'The user changed the approval policy from "ask the user for approval" to "never ask the user for approval".' }] };
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const events = [policy(0, 'ask'), policy(1, 'never'), step(2, [notice]), inbox(3, [input('scheduled')]),
    start(4, 1), step(5, [], 1), inbox(6, [], 1), row(7, 'user/message', notice),
    row(8, 'user/message', input('scheduled')), row(9, 'assistant/message', { content: 'done' })];
  expect(inspectRemoteTurn([...events, end(10, 1)], 0, 'scheduled', -1)).toMatchObject({
    status: 'succeeded', accepted: true, records: [events[9]], hasActiveRun: false,
  });
  expect(inspectRemoteTurn(events, 0, 'scheduled')).toMatchObject({ canCancel: false });
  const shell = row(10, 'tool/call', { name: 'bash', callId: 'feishu-command' });
  const journal = [...events, shell];
  const interaction = { toolName: 'bash', callId: 'feishu-command' };
  const ownsCall = (rows: typeof journal) => inspectRemoteTurn(rows, 0, 'scheduled', undefined, interaction).interactionOwned;
  expect(ownsCall(journal)).toBe(true);
  expect(ownsCall([...journal, row(11, 'tool/result', { callId: interaction.callId })])).toBe(false);
  expect(ownsCall(journal.filter(event => event.seq !== 7))).toBe(false);
  expect(ownsCall(journal.filter(event => event.seq !== 8))).toBe(false);
  expect(ownsCall([...journal, row(11, 'user/message', notice)])).toBe(false);
  const midTurn = [policy(0, 'ask'), inbox(1, [input('scheduled')]), start(2, 1), inbox(3, [], 1),
    row(4, 'user/message', input('scheduled')), policy(5, 'never'), step(6, [notice]), step(7, [], 1),
    row(8, 'user/message', notice), events[9], shell];
  expect(ownsCall(midTurn)).toBe(false);
  const cancel = vi.fn(() => journal.push(row(11, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })));
  const agent = { session: { inheritedEventCount: 0, snapshotEvents: () => journal }, cancel };
  const context = { get: () => ({ get: () => agent }) };
  const params = { sessionId: 'native', requestId: 'scheduled' };
  await remoteTurnOperation(context, { ...params, requestId: 'previous' }, true, true);
  await remoteTurnOperation(context, params, true);
  expect(cancel).not.toHaveBeenCalled();
  expect(await remoteTurnOperation(context, params, true, true)).toMatchObject({ status: 'cancelled', hasActiveRun: false });
  expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'user' }, { keepInbox: true });

  for (const untrusted of [
    events.slice(1),
    [policy(0, 'never'), ...events.slice(1)],
    [...events.slice(0, 2), step(2, [{ ...notice, content: [{ type: 'text', text: 'another request' }] }]), ...events.slice(3)],
    [...events, row(10, 'user/message', input('unrelated'))],
  ]) {
    expect(ownsCall([...untrusted, row(11, 'tool/call', shell.data)])).toBe(false);
    expect(inspectRemoteTurn(untrusted, 0, 'scheduled', undefined, undefined, undefined, true).canCancel).toBe(false);
    expect(inspectRemoteTurn([...untrusted, end(11, 1)], 0, 'scheduled', -1)).toMatchObject({ status: 'unknown', records: [] });
  }
});

test('an agent-message relay from an owned pending child preserves turn attribution, while foreign relays do not', () => {
  const base = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1),
    row(3, 'subagent/catalog', { childId: 'child' }), end(4, 1)];
  const relay = { id: 'relay-1', source: { kind: 'agent-message', senderSessionId: 'child' } };
  const settled = { id: 'settled-1', source: { kind: 'subagent-settled', senderSessionId: 'child' } };
  const withRelay = [...base, inbox(5, [relay]), start(6, 2), inbox(7, [], 1), row(8, 'user/message', relay), end(9, 2)];
  expect(inspectRemoteTurn(withRelay, 0, 'a')).toMatchObject({ status: 'running', turn: 2, hasActiveRun: true });
  const complete = [...withRelay, inbox(10, [settled]), start(11, 3), inbox(12, [], 1), row(13, 'user/message', settled), end(14, 3)];
  expect(inspectRemoteTurn(complete, 0, 'a')).toMatchObject({ status: 'succeeded', turn: 3, hasActiveRun: false });

  const foreignChild = { id: 'relay-x', source: { kind: 'agent-message', senderSessionId: 'other-child' } };
  expect(inspectRemoteTurn([...base, inbox(5, [foreignChild]), start(6, 2), inbox(7, [], 1), row(8, 'user/message', foreignChild), end(9, 2)], 0, 'a'))
    .toMatchObject({ turn: 1 });
  expect(inspectRemoteTurn([...base, inbox(5, [settled, foreignChild]), start(6, 2), inbox(7, [], 2),
    row(8, 'user/message', settled), row(9, 'user/message', foreignChild), end(10, 2)], 0, 'a'))
    .toMatchObject({ status: 'unknown' });
  const rpcRelay = { id: 'relay-rpc', source: { kind: 'agent-message', senderSessionId: 'child', rpcId: 'external' } };
  expect(inspectRemoteTurn([...base, inbox(5, [settled, rpcRelay]), start(6, 2), inbox(7, [], 2),
    row(8, 'user/message', settled), row(9, 'user/message', rpcRelay), end(10, 2)], 0, 'a'))
    .toMatchObject({ status: 'unknown' });
});

test('settles a completed parent turn when all pending children have durably ended without delivering subagent-settled', async () => {
  const parentEvents = [inbox(0, [input('a')]), start(1, 1), inbox(2, [], 1),
    row(3, 'subagent/catalog', { version: 3, mode: 'local', name: 'research', childId: 'child' }),
    row(4, 'tool/result', { callId: 'spawn', meta: { kind: 'activation', name: 'research' } }), end(5, 1)];
  const endedChildEvents = [inbox(0, [{ id: 'act', source: { kind: 'user' } }]), start(1, 1), inbox(2, [], 1), end(3, 1)];
  const openChildEvents = [inbox(0, [{ id: 'act', source: { kind: 'user' } }]), start(1, 1), inbox(2, [], 1)];
  const makePersistence = (childEvents: object[]) => ({
    open: async (id: string) => id === 'parent'
      ? { header: {}, inheritedEventCount: 0, read: async () => ({ events: parentEvents }), close: async () => undefined }
      : { header: { origin: 'subagent', parentSession: 'parent' }, inheritedEventCount: 0, read: async () => ({ events: childEvents }), close: async () => undefined },
  });

  // Live idle parent + disposed/cold ended child -> settles to succeeded
  const liveCtx = {
    get: (name: string) => name === 'agents'
      ? new Map([['parent', { status: 'idle', session: { seq: parentEvents.length, inheritedEventCount: 0, snapshotEvents: () => parentEvents } }]])
      : name === 'sessionPersistence' ? makePersistence(endedChildEvents) : undefined,
  };
  const settledLive = await remoteTurnOperation(liveCtx, { sessionId: 'parent', requestId: 'a' }, false);
  expect(settledLive).toMatchObject({ status: 'succeeded', hasActiveRun: false, canCancel: false, cancellableChildren: [] });
  expect(settledLive).not.toHaveProperty('_pendingChildren');

  // Cold parent + cold ended child -> settles to succeeded
  const coldCtx = { get: (name: string) => name === 'sessionPersistence' ? makePersistence(endedChildEvents) : undefined };
  expect(await remoteTurnOperation(coldCtx, { sessionId: 'parent', requestId: 'a' }, false))
    .toMatchObject({ status: 'succeeded', hasActiveRun: false });

  // Live idle parent + child still open -> stays running (never prematurely settles)
  const openCtx = {
    get: (name: string) => name === 'agents'
      ? new Map([['parent', { status: 'idle', session: { seq: parentEvents.length, inheritedEventCount: 0, snapshotEvents: () => parentEvents } }]])
      : name === 'sessionPersistence' ? makePersistence(openChildEvents) : undefined,
  };
  expect(await remoteTurnOperation(openCtx, { sessionId: 'parent', requestId: 'a' }, false))
    .toMatchObject({ status: 'running', hasActiveRun: true });

  // Desktop stop (cancelDesktopTurn & inspectDesktopTurn) also settles when all children durably ended,
  // both on a cold/reaped parent and on a live idle parent whose child already went cold.
  expect(await remoteTurnOperation(coldCtx, { sessionId: 'parent', requestId: 'a' }, true, true))
    .toMatchObject({ status: 'succeeded', hasActiveRun: false, canCancel: false, cancellableChildren: [] });
  expect(await remoteTurnOperation(coldCtx, { sessionId: 'parent', requestId: 'a' }, false, true))
    .toMatchObject({ status: 'succeeded', hasActiveRun: false, canCancel: false, cancellableChildren: [] });
  expect(await remoteTurnOperation(liveCtx, { sessionId: 'parent', requestId: 'a' }, true, true))
    .toMatchObject({ status: 'succeeded', hasActiveRun: false, canCancel: false, cancellableChildren: [] });
  expect(await remoteTurnOperation(liveCtx, { sessionId: 'parent', requestId: 'a' }, false, true))
    .toMatchObject({ status: 'succeeded', hasActiveRun: false, canCancel: false, cancellableChildren: [] });

  // Cold parent + still-open child fails closed as unknown on desktop stop.
  const coldOpenCtx = { get: (name: string) => name === 'sessionPersistence' ? makePersistence(openChildEvents) : undefined };
  expect(await remoteTurnOperation(coldOpenCtx, { sessionId: 'parent', requestId: 'a' }, true, true))
    .toMatchObject({ status: 'unknown' });
});

test('name-only activation requires a unique catalog entry from the current turn', () => {
  const base = [inbox(0, [input('request')]), start(1, 1), inbox(2, [], 1)];
  const activation = row(5, 'tool/result', { callId: 'spawn', meta: { kind: 'activation', name: 'worker' } });
  const catalog = (seq: number, childId: string) => row(seq, 'subagent/catalog', { name: 'worker', childId });
  for (const entries of [[], [catalog(3, 'first'), catalog(4, 'second')]]) {
    expect(inspectRemoteTurn([...base, ...entries, activation, end(6, 1)], 0, 'request'))
      .toEqual({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.SubagentActivationAmbiguous });
  }
});

test('unified subagent activations with explicit childId stay deterministic even with repeated names in one turn', () => {
  const base = [inbox(0, [input('request')]), start(1, 1), inbox(2, [], 1)];
  const events = [
    ...base,
    row(3, 'subagent/catalog', { name: 'worker', childId: 'child-1' }),
    row(4, 'tool/result', { callId: 'c1', meta: { kind: 'activation', name: 'worker', childId: 'child-1' } }),
    row(5, 'subagent/catalog', { name: 'worker', childId: 'child-2' }),
    row(6, 'tool/result', { callId: 'c2', meta: { kind: 'activation', name: 'worker', childId: 'child-2' } }),
    end(7, 1),
  ];
  expect(inspectRemoteTurn(events, 0, 'request')).toMatchObject({ status: 'running', hasActiveRun: true });
});

test('crash repair closes an abandoned turn that received a verified approval policy notice', async () => {
  const policy = (seq: number, value: string) => row(seq, 'approval/policy', { policy: value });
  const notice = { id: 'policy-notice', role: 'user', source: { kind: 'user-approval' },
    content: [{ type: 'text', text: 'The user changed the approval policy from "ask the user for approval" to "never ask the user for approval".' }] };
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const journal = [policy(0, 'ask'), policy(1, 'never'), step(2, [notice]), inbox(3, [input('req')]),
    start(4, 1), step(5, [], 1), inbox(6, [], 1), row(7, 'user/message', notice),
    row(8, 'user/message', input('req')), row(9, 'tool/call', { name: 'pwsh', callId: 'c1' })];
  const persistence = {
    open: async (_id: string, mode: string) => ({
      inheritedEventCount: 0,
      read: async () => ({ events: [...journal] }),
      append: async (rows: object[]) => { if (mode === 'write') journal.push(...rows); },
      flush: async () => undefined,
      close: async () => undefined,
    }),
  };
  const ctx = { get: (name: string) => name === 'sessionPersistence' ? persistence : undefined };
  const cold = await remoteTurnOperation(ctx, { sessionId: 'native', requestId: 'req' }, false);
  expect(cold).toMatchObject({ status: 'unknown', mayRepairInterruptedTurn: true, canCancel: false });
  expect(cold).not.toHaveProperty('_mayRepair');

  const closers = (rows: unknown[]) => [row(rows.length, 'turn/end', { turn: 1, reason: { kind: 'interrupted' } })];
  expect(await repairInterruptedRemoteTurn(ctx, { sessionId: 'native', requestId: 'req' }, closers)).toBe(true);
  expect(await remoteTurnOperation(ctx, { sessionId: 'native', requestId: 'req' }, false))
    .toMatchObject({ status: 'interrupted', hasActiveRun: false });
});

test('a verified idle job settlement notice preserves the next turn outcome without granting remote tool authority', () => {
  const jobId = 'pwsh-aaa1b964743045ee';
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const notice = {
    id: 'job-notice',
    role: 'user',
    source: { kind: 'tool-jobs', form: 'notice', summary: 'pwsh cmd [status: completed, exit code: 0]' },
    content: [{ type: 'text', text: `background job ${jobId} (pwsh: cmd) finished [status: completed, exit code: 0]. Read its output with job_output.` }],
  };
  const openTurn = [
    row(0, 'job/registered', { jobId, kind: 'pwsh' }),
    row(1, 'job/settled', { jobId, kind: 'pwsh', status: 'completed' }),
    step(2, [notice]),
    inbox(3, [input('turn3')]),
    start(4, 3),
    step(5, [], 1),
    inbox(6, [], 1),
    row(7, 'user/message', notice),
    row(8, 'user/message', input('turn3')),
    row(9, 'tool/call', { name: 'pwsh', callId: 'call-1' }),
    row(10, 'assistant/message', { content: 'done' }),
  ];

  // Preserves terminal outcome & replay, while keeping remote interactionOwned and remote canCancel false
  expect(inspectRemoteTurn([...openTurn, end(11, 3)], 0, 'turn3', -1)).toMatchObject({
    status: 'succeeded', accepted: true, hasActiveRun: false, records: [openTurn[9], openTurn[10]],
  });
  expect(inspectRemoteTurn(openTurn, 0, 'turn3', undefined, { toolName: 'pwsh', callId: 'call-1' })).toMatchObject({
    canCancel: false, interactionOwned: false,
  });
  expect(inspectRemoteTurn(openTurn, 0, 'turn3', undefined, undefined, undefined, true)).toMatchObject({
    canCancel: true,
  });

  // Forged / unregistered / mismatched jobId notices must remain unknown
  for (const untrusted of [
    openTurn.slice(1), // missing job/registered
    [row(0, 'job/registered', { jobId: 'other-job', kind: 'pwsh' }), ...openTurn.slice(1)],
    [...openTurn.slice(0, 2), step(2, [{ ...notice, content: [{ type: 'text', text: 'unrelated text' }] }]), ...openTurn.slice(3)],
  ]) {
    expect(inspectRemoteTurn([...untrusted, end(11, 3)], 0, 'turn3', -1)).toMatchObject({
      status: 'unknown', records: [],
    });
  }
});

test('send_message waking a previously settled subagent preserves turn settlement in both same-turn and follow-up turns', () => {
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const settled1 = { id: 'settled-1', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };
  const relay2 = { id: 'relay-2', source: { kind: 'agent-message', senderSessionId: 'child-1' } };
  const settled2 = { id: 'settled-2', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };

  // Earlier turn creates and settles child-1
  const history = [
    inbox(0, [input('req-1')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-1')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
    end(5, 1),
    inbox(6, [settled1]),
    start(7, 2),
    inbox(8, [], 1),
    row(9, 'user/message', settled1),
    end(10, 2),
  ];

  // Follow-up turn wakes child-1 via send_message; child relays and settles within the same turn
  const sameTurn = [
    ...history,
    inbox(11, [input('req-2')]),
    start(12, 3),
    inbox(13, [], 1),
    row(14, 'user/message', input('req-2')),
    row(15, 'tool/call', { callId: 'sm-1', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'continue' }) }),
    row(16, 'tool/result', { callId: 'sm-1', message: { callId: 'sm-1', content: [{ type: 'text', text: 'message delivered to agent worker' }] } }),
    step(17, [relay2]),
    step(18, [], 1),
    row(19, 'user/message', relay2),
    step(20, [settled2]),
    step(21, [], 1),
    row(22, 'user/message', settled2),
    row(23, 'assistant/message', { content: 'all done' }),
    end(24, 3),
  ];
  expect(inspectRemoteTurn(sameTurn, 0, 'req-2', -1)).toMatchObject({
    status: 'succeeded', accepted: true, hasActiveRun: false, turn: 3,
  });

  // Follow-up turn wakes child-1 by childId and ends before child settles; stays running until next turn receives subagent-settled
  const beforeSettle = [
    ...history,
    inbox(11, [input('req-3')]),
    start(12, 3),
    inbox(13, [], 1),
    row(14, 'user/message', input('req-3')),
    row(15, 'tool/call', { callId: 'sm-2', name: 'send_message', arguments: JSON.stringify({ agent: 'child-1', message: 'continue' }) }),
    row(16, 'tool/result', { callId: 'sm-2', message: { callId: 'sm-2', content: [{ type: 'text', text: 'message delivered to agent child-1' }] } }),
    end(17, 3),
  ];
  expect(inspectRemoteTurn(beforeSettle, 0, 'req-3')).toMatchObject({
    status: 'running', accepted: true, hasActiveRun: true, turn: 3,
  });
  const afterSettle = [
    ...beforeSettle,
    inbox(18, [settled2]),
    start(19, 4),
    inbox(20, [], 1),
    row(21, 'user/message', settled2),
    end(22, 4),
  ];
  expect(inspectRemoteTurn(afterSettle, 0, 'req-3')).toMatchObject({
    status: 'succeeded', accepted: true, hasActiveRun: false, turn: 4,
  });
});

test('send_message fails closed on error results, inherited/unknown children, shared turns, and remote child interaction', async () => {
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const settled = { id: 'settled-2', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };
  const catalog = row(0, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' });

  // 1. Failed send_message must not authorize subsequent subagent-settled
  const failedSend = [
    catalog,
    inbox(1, [input('req-fail')]),
    start(2, 1),
    inbox(3, [], 1),
    row(4, 'user/message', input('req-fail')),
    row(5, 'tool/call', { callId: 'sm-err', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'hi' }) }),
    row(6, 'tool/result', { callId: 'sm-err', isError: true, message: { callId: 'sm-err', isError: true } }),
    step(7, [settled]),
    step(8, [], 1),
    row(9, 'user/message', settled),
    end(10, 1),
  ];
  expect(inspectRemoteTurn(failedSend, 0, 'req-fail')).toMatchObject({ status: 'unknown', hasActiveRun: false });

  // 2. Inherited subagent/catalog entry must not be attributed to this session
  const inheritedCatalog = [
    catalog,
    inbox(1, [input('req-inh')]),
    start(2, 1),
    inbox(3, [], 1),
    row(4, 'user/message', input('req-inh')),
    row(5, 'tool/call', { callId: 'sm-inh', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'hi' }) }),
    row(6, 'tool/result', { callId: 'sm-inh', message: { callId: 'sm-inh' } }),
    step(7, [settled]),
    step(8, [], 1),
    row(9, 'user/message', settled),
    end(10, 1),
  ];
  expect(inspectRemoteTurn(inheritedCatalog, 1, 'req-inh')).toMatchObject({ status: 'unknown', hasActiveRun: false });

  // 3. Shared turn with foreign input calling send_message still fails closed
  const shared = [
    catalog,
    inbox(1, [input('req-shared'), input('foreign')]),
    start(2, 1),
    inbox(3, [], 2),
    row(4, 'user/message', input('req-shared')),
    row(5, 'user/message', input('foreign')),
    row(6, 'tool/call', { callId: 'sm-sh', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'hi' }) }),
    row(7, 'tool/result', { callId: 'sm-sh', message: { callId: 'sm-sh' } }),
    step(8, [settled]),
    step(9, [], 1),
    row(10, 'user/message', settled),
    end(11, 1),
  ];
  expect(inspectRemoteTurn(shared, 0, 'req-shared')).toMatchObject({ status: 'unknown', hasActiveRun: false });

  // 4. Continued child woken by send_message does not grant remote interactionOwned via originalChild
  const parentOpen = [
    catalog,
    inbox(1, [input('req-mob')]),
    start(2, 1),
    inbox(3, [], 1),
    row(4, 'user/message', input('req-mob')),
    row(5, 'tool/call', { callId: 'sm-mob', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'hi' }) }),
    row(6, 'tool/result', { callId: 'sm-mob', message: { callId: 'sm-mob' } }),
    end(7, 1),
  ];
  const continuedChildEvents = [
    inbox(0, [{ id: 'act-1', source: { kind: 'user' } }]),
    start(1, 1),
    inbox(2, [], 1),
    end(3, 1),
    inbox(4, [{ id: 'relay-in', source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' } }]),
    start(5, 2),
    inbox(6, [], 1),
    row(7, 'user/message', { id: 'relay-in', source: { kind: 'agent-message', form: 'relay', senderSessionId: 'parent' } }),
    row(8, 'tool/call', { callId: 'child-bash', name: 'bash' }),
  ];
  const liveCtx = {
    get: (name: string) => name === 'agents'
      ? new Map([
          ['parent', { status: 'idle', session: { seq: parentOpen.length, inheritedEventCount: 0, snapshotEvents: () => parentOpen } }],
          ['child-1', { status: 'running', session: { seq: continuedChildEvents.length, inheritedEventCount: 0, header: { origin: 'subagent', parentSession: 'parent' }, snapshotEvents: () => continuedChildEvents } }],
        ])
      : undefined,
  };
  const interactionCheck = await remoteTurnOperation(liveCtx, {
    sessionId: 'parent', requestId: 'req-mob', interaction: { childId: 'child-1', toolName: 'bash', callId: 'child-bash' },
  }, false);
  expect(interactionCheck.interactionOwned).toBe(false);
});

test('send_message waking a child while its prior subagent-settled is still queued preserves both settlements', () => {
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const settled1 = { id: 'settled-1', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };
  const settled2 = { id: 'settled-2', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };

  // 1. Same-turn: settled-1 queued in next-step before send_message starts activation #2,
  // then settled-1 is claimed, then settled-2 arrives and is claimed in the same turn.
  const spawnAndWake = [
    inbox(0, [input('req-1')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-1')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
    row(5, 'tool/result', { callId: 'spawn-1', meta: { kind: 'activation', name: 'worker', childId: 'child-1' } }),
    step(6, [settled1]),
    row(7, 'tool/call', { callId: 'sm-1', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'follow-up' }) }),
    row(8, 'tool/result', { callId: 'sm-1', message: { callId: 'sm-1', content: [{ type: 'text', text: 'message delivered to agent worker' }] } }),
    step(9, [], 1),
    row(10, 'user/message', settled1),
  ];
  const finalReply = row(14, 'assistant/message', { content: 'done' });
  const sameTurn = [
    ...spawnAndWake,
    step(11, [settled2]),
    step(12, [], 1),
    row(13, 'user/message', settled2),
    finalReply,
    end(15, 1),
  ];
  expect(inspectRemoteTurn(sameTurn, 0, 'req-1', -1)).toMatchObject({
    status: 'succeeded',
    accepted: true,
    hasActiveRun: false,
    turn: 1,
  });
  expect(inspectRemoteTurn(sameTurn, 0, 'req-1', 13).records).toEqual([finalReply]);

  // 2. Cross-turn: Turn 1 ends after claiming settled-1 while activation #2 is still running;
  // stays running until Turn 2 receives settled-2.
  const beforeSecondSettle = [...spawnAndWake, end(11, 1)];
  expect(inspectRemoteTurn(beforeSecondSettle, 0, 'req-1')).toMatchObject({
    status: 'running',
    accepted: true,
    hasActiveRun: true,
    turn: 1,
  });
  const afterSecondSettle = [
    ...beforeSecondSettle,
    inbox(12, [settled2]),
    start(13, 2),
    inbox(14, [], 1),
    row(15, 'user/message', settled2),
    end(16, 2),
  ];
  expect(inspectRemoteTurn(afterSecondSettle, 0, 'req-1')).toMatchObject({
    status: 'succeeded',
    accepted: true,
    hasActiveRun: false,
    turn: 2,
  });

  // 3. Closing-wait race: settled-1 enters next-step between tool/call(send_message) and tool/result(send_message).
  const closingWaitRace = [
    inbox(0, [input('req-race')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-race')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
    row(5, 'tool/result', { callId: 'spawn-1', meta: { kind: 'activation', name: 'worker', childId: 'child-1' } }),
    row(6, 'tool/call', { callId: 'sm-race', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'follow-up' }) }),
    step(7, [settled1]),
    row(8, 'tool/result', { callId: 'sm-race', message: { callId: 'sm-race' } }),
    step(9, [], 1),
    row(10, 'user/message', settled1),
    step(11, [settled2]),
    step(12, [], 1),
    row(13, 'user/message', settled2),
    end(14, 1),
  ];
  expect(inspectRemoteTurn(closingWaitRace, 0, 'req-race')).toMatchObject({
    status: 'succeeded',
    accepted: true,
    hasActiveRun: false,
    turn: 1,
  });
});

test('steering an active child, fast concurrent activation settlement, and batched relay+settlement stay exact', () => {
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const relay1 = { id: 'relay-1', source: { kind: 'agent-message', senderSessionId: 'child-1' } };
  const settled1 = { id: 'settled-1', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };

  // 1. Steering a still-running child (no prior settlement queued) still completes on a single subagent-settled.
  const steerActive = [
    inbox(0, [input('req-steer')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-steer')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
    row(5, 'tool/result', { callId: 'spawn-1', meta: { kind: 'activation', name: 'worker', childId: 'child-1' } }),
    row(6, 'tool/call', { callId: 'sm-steer', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'steer' }) }),
    row(7, 'tool/result', { callId: 'sm-steer', message: { callId: 'sm-steer' } }),
    step(8, [settled1]),
    step(9, [], 1),
    row(10, 'user/message', settled1),
    end(11, 1),
  ];
  expect(inspectRemoteTurn(steerActive, 0, 'req-steer')).toMatchObject({
    status: 'succeeded',
    accepted: true,
    hasActiveRun: false,
    turn: 1,
  });

  // 2. Fast child settles between subagent/catalog and its matching activation tool/result in a concurrent batch.
  const fastSettleBeforeToolResult = [
    inbox(0, [input('req-fast')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-fast')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
    step(5, [settled1]),
    row(6, 'tool/result', { callId: 'spawn-1', meta: { kind: 'activation', name: 'worker', childId: 'child-1' } }),
    step(7, [], 1),
    row(8, 'user/message', settled1),
    end(9, 1),
  ];
  expect(inspectRemoteTurn(fastSettleBeforeToolResult, 0, 'req-fast')).toMatchObject({
    status: 'succeeded',
    accepted: true,
    hasActiveRun: false,
    turn: 1,
  });

  // 3. Child sends a closing agent-message relay right before subagent-settled while both wait in next-step.
  const batchedRelayAndSettled = [
    inbox(0, [input('req-batch')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-batch')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
    step(5, [relay1]),
    step(6, [settled1]),
    step(7, [], 2),
    row(8, 'user/message', relay1),
    row(9, 'user/message', settled1),
    end(10, 1),
  ];
  expect(inspectRemoteTurn(batchedRelayAndSettled, 0, 'req-batch')).toMatchObject({
    status: 'succeeded',
    accepted: true,
    hasActiveRun: false,
    turn: 1,
  });

  // 4. Turn ending while subagent-settled is still queued unclaimed stays running until the next turn claims it.
  const queuedAtTurnEnd = [
    inbox(0, [input('req-queued')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-queued')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
    inbox(5, [settled1]),
    end(6, 1),
  ];
  expect(inspectRemoteTurn(queuedAtTurnEnd, 0, 'req-queued')).toMatchObject({
    status: 'running',
    accepted: true,
    hasActiveRun: true,
    turn: 1,
  });
  const claimedInNextTurn = [
    ...queuedAtTurnEnd,
    start(7, 2),
    inbox(8, [], 1),
    row(9, 'user/message', settled1),
    end(10, 2),
  ];
  expect(inspectRemoteTurn(claimedInNextTurn, 0, 'req-queued')).toMatchObject({
    status: 'succeeded',
    accepted: true,
    hasActiveRun: false,
    turn: 2,
  });
});

test('unauthorized post-settlement relays, rpcId settlements, failed re-wakes, and canceled settlements fail closed', () => {
  const step = (seq: number, inserted: object[], removedCount = 0, outcome?: string) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted, ...(outcome ? { outcome } : {}) });
  const settled1 = { id: 'settled-1', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };
  const settled2 = { id: 'settled-2', source: { kind: 'subagent-settled', senderSessionId: 'child-1' } };
  const lateRelay = { id: 'relay-late', source: { kind: 'agent-message', senderSessionId: 'child-1' } };

  const base = [
    inbox(0, [input('req-sec')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-sec')),
    row(4, 'subagent/catalog', { version: 3, mode: 'continuable', name: 'worker', childId: 'child-1' }),
  ];

  // 1. Relay inserted after subagent-settled while child is no longer active must fail closed.
  const relayAfterSettlement = [
    ...base,
    step(5, [settled1]),
    step(6, [lateRelay]),
    step(7, [], 2),
    row(8, 'user/message', settled1),
    row(9, 'user/message', lateRelay),
    end(10, 1),
  ];
  expect(inspectRemoteTurn(relayAfterSettlement, 0, 'req-sec')).toMatchObject({ status: 'unknown', hasActiveRun: false });

  // 2. subagent-settled carrying an rpcId must not settle the child and must fail closed.
  const rpcSettled = { id: 'settled-rpc', source: { kind: 'subagent-settled', senderSessionId: 'child-1', rpcId: 'external' } };
  const withRpcSettled = [
    ...base,
    step(5, [rpcSettled]),
    step(6, [], 1),
    row(7, 'user/message', rpcSettled),
    end(8, 1),
  ];
  expect(inspectRemoteTurn(withRpcSettled, 0, 'req-sec')).toMatchObject({ status: 'unknown', hasActiveRun: true, canCancel: false });

  // 3. Failed send_message after settled-1 is queued does not authorize a second settlement.
  const failedRewake = [
    ...base,
    step(5, [settled1]),
    row(6, 'tool/call', { callId: 'sm-err', name: 'send_message', arguments: JSON.stringify({ agent: 'worker', message: 'hi' }) }),
    row(7, 'tool/result', { callId: 'sm-err', isError: true, message: { callId: 'sm-err', isError: true } }),
    step(8, [], 1),
    row(9, 'user/message', settled1),
    step(10, [settled2]),
    step(11, [], 1),
    row(12, 'user/message', settled2),
    end(13, 1),
  ];
  expect(inspectRemoteTurn(failedRewake, 0, 'req-sec')).toMatchObject({ status: 'unknown', hasActiveRun: false });

  // 4. Canceled queued settlement is removed from queuedSettlements so a later replayed settlement fails closed.
  const canceledThenReplayed = [
    ...base,
    step(5, [settled1]),
    step(6, [], 1, 'canceled'),
    step(7, [settled2]),
    step(8, [], 1),
    row(9, 'user/message', settled2),
    end(10, 1),
  ];
  expect(inspectRemoteTurn(canceledThenReplayed, 0, 'req-sec')).toMatchObject({ status: 'unknown', hasActiveRun: false });
});

test('attested lobsterai-output-continuation preserves ownership, replay, and cancellation in root and subagent turns', async () => {
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const continuationText = 'Your previous response reached its output limit. Continue the original task from the cutoff. '
    + 'Use existing results, avoid repeating text or completed actions, and give the answer or take the next concrete step.';
  const notice = {
    id: 'cont-1',
    role: 'user',
    source: { kind: 'lobsterai-output-continuation', withoutText: true },
    content: [{ type: 'text', text: continuationText }],
  };
  const proof = { ...row(5, 'plugin:lobsterai/passive-context', { id: notice.id, kind: 'lobsterai-output-continuation' }), ignorable: true };
  const truncated = row(4, 'assistant/message', {
    turn: 1,
    step: 0,
    message: { role: 'assistant', content: [{ type: 'reasoning', text: 'long thought' }] },
    stream: [{ type: 'chunk', time: 1, chunk: { type: 'finish', reason: { kind: 'max-tokens' } } }],
  });
  const reply = row(10, 'assistant/message', {
    turn: 1,
    step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] },
    stream: [{ type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'stop' } } }],
  });

  const openEvents = [
    inbox(0, [input('req-cont')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-cont')),
    truncated,
    proof,
    step(6, [notice]),
    step(7, [], 1),
    row(8, 'user/message', notice),
    row(9, 'tool/call', { name: 'read', callId: 'c1' }),
  ];

  expect(inspectRemoteTurn(openEvents, 0, 'req-cont', undefined, { toolName: 'read', callId: 'c1' })).toMatchObject({
    status: 'running', canCancel: true, interactionOwned: true,
  });
  expect(inspectRemoteTurn([...openEvents, reply, end(11, 1)], 0, 'req-cont', -1)).toMatchObject({
    status: 'succeeded', accepted: true, hasActiveRun: false, records: [truncated, openEvents[9], reply],
  });

  // Invalid shape or rpcId fails closed even with a passive-context proof.
  for (const bad of [
    { ...notice, role: 'assistant' },
    { ...notice, source: { kind: 'lobsterai-output-continuation', withoutText: 'yes' } },
    { ...notice, source: { kind: 'lobsterai-output-continuation', withoutText: true, rpcId: 'other' } },
  ]) {
    const events = [
      ...openEvents.slice(0, 6),
      step(6, [bad]),
      step(7, [], 1),
      row(8, 'user/message', bad),
      reply,
      end(11, 1),
    ];
    expect(inspectRemoteTurn(events, 0, 'req-cont')).toMatchObject({ status: 'unknown', canCancel: false });
  }

  // Attested continuation inside a subagent child still allows parent settlement.
  const childEvents = [
    inbox(0, [{ id: 'act-1', source: { kind: 'user' } }]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', { id: 'act-1', source: { kind: 'user' } }),
    truncated,
    proof,
    step(6, [notice]),
    step(7, [], 1),
    row(8, 'user/message', notice),
    reply,
    end(11, 1),
  ];
  const rootEvents = [
    inbox(0, [input('req-parent')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-parent')),
    row(4, 'subagent/catalog', { name: 'worker', childId: 'child-cont' }),
    end(5, 1),
  ];
  const persistence = {
    open: async (id: string) => ({
      inheritedEventCount: 0,
      header: id === 'child-cont' ? { origin: 'subagent', parentSession: 'root' } : undefined,
      read: async () => ({ events: id === 'child-cont' ? childEvents : rootEvents }),
      close: async () => undefined,
    }),
  };
  const ctx = { get: (name: string) => name === 'sessionPersistence' ? persistence : undefined };
  expect(await remoteTurnOperation(ctx, { sessionId: 'root', requestId: 'req-parent' }, false)).toMatchObject({
    status: 'succeeded', hasActiveRun: false,
  });
});

test('legacy unattested max-tokens continuation recovers stuck turns while rejecting forged notices', async () => {
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const continuationText = 'Your previous response reached its output limit. Continue the original task from the cutoff. '
    + 'Use existing results, avoid repeating text or completed actions, and give the answer or take the next concrete step.';
  const makeNotice = (id: string, withoutText: boolean) => ({
    id,
    role: 'user',
    source: { kind: 'lobsterai-output-continuation', withoutText },
    content: [{ type: 'text', text: continuationText }],
  });
  const makeTruncated = (seq: number, content: object[], finishKind = 'max-tokens', extra: object = {}) =>
    row(seq, 'assistant/message', {
      turn: 1,
      step: 0,
      message: { role: 'assistant', content },
      stream: [
        { type: 'chunk', time: 1, chunk: { type: 'finish', reason: { kind: finishKind } } },
        { type: 'chunk', time: 2, chunk: { type: 'usage', usage: { inputTokens: 100, outputTokens: 32768 } } },
      ],
      ...extra,
    });

  // 1. Reasoning-only max-tokens truncation (withoutText: true) followed immediately by seq+1 next-step splice.
  const reasoningOnly = makeTruncated(4, [{ type: 'reasoning', text: 'thinking...' }]);
  const noticeNoText = makeNotice('legacy-cont-1', true);
  const finalReply = row(9, 'assistant/message', {
    turn: 1,
    step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
    stream: [{ type: 'chunk', time: 3, chunk: { type: 'finish', reason: { kind: 'stop' } } }],
  });
  const legacyNoText = [
    inbox(0, [input('req-legacy')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-legacy')),
    reasoningOnly,
    step(5, [noticeNoText]),
    step(6, [], 1),
    row(7, 'user/message', noticeNoText),
    row(8, 'tool/call', { name: 'read', callId: 'c1' }),
    finalReply,
    end(10, 1),
  ];
  expect(inspectRemoteTurn(legacyNoText, 0, 'req-legacy', -1)).toMatchObject({
    status: 'succeeded', accepted: true, hasActiveRun: false, records: [reasoningOnly, legacyNoText[8], finalReply],
  });
  // While still queued in next-step before claim, ownership and child-cancel authority stay intact.
  expect(inspectRemoteTurn(legacyNoText.slice(0, 6), 0, 'req-legacy')).toMatchObject({
    status: 'running', canCancel: true,
  });

  // 2. Partial visible text max-tokens truncation (withoutText: false).
  const partialText = makeTruncated(4, [{ type: 'text', text: 'partial answer' }]);
  const noticeWithText = makeNotice('legacy-cont-2', false);
  const legacyWithText = [
    ...legacyNoText.slice(0, 4),
    partialText,
    step(5, [noticeWithText]),
    step(6, [], 1),
    row(7, 'user/message', noticeWithText),
    finalReply,
    end(10, 1),
  ];
  expect(inspectRemoteTurn(legacyWithText, 0, 'req-legacy', -1)).toMatchObject({
    status: 'succeeded', accepted: true, hasActiveRun: false, records: [partialText, finalReply],
  });

  // 3. Legacy unattested continuation inside a subagent child recovers cleanly.
  const childEvents = [
    inbox(0, [{ id: 'act-legacy', source: { kind: 'user' } }]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', { id: 'act-legacy', source: { kind: 'user' } }),
    reasoningOnly,
    step(5, [noticeNoText]),
    step(6, [], 1),
    row(7, 'user/message', noticeNoText),
    finalReply,
    end(10, 1),
  ];
  const rootEvents = [
    inbox(0, [input('req-parent-legacy')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req-parent-legacy')),
    row(4, 'subagent/catalog', { name: 'worker', childId: 'child-legacy' }),
    end(5, 1),
  ];
  const persistence = {
    open: async (id: string) => ({
      inheritedEventCount: 0,
      header: id === 'child-legacy' ? { origin: 'subagent', parentSession: 'root' } : undefined,
      read: async () => ({ events: id === 'child-legacy' ? childEvents : rootEvents }),
      close: async () => undefined,
    }),
  };
  const ctx = { get: (name: string) => name === 'sessionPersistence' ? persistence : undefined };
  expect(await remoteTurnOperation(ctx, { sessionId: 'root', requestId: 'req-parent-legacy' }, false)).toMatchObject({
    status: 'succeeded', hasActiveRun: false,
  });

  // 4. Forged / mismatched unattested continuation notices must fail closed to unknown.
  const forgedCases = [
    // Preceding assistant/message ended with stop instead of max-tokens.
    [...legacyNoText.slice(0, 4), makeTruncated(4, [{ type: 'reasoning', text: 'x' }], 'stop'), ...legacyNoText.slice(5)],
    // Preceding assistant/message was interrupted.
    [...legacyNoText.slice(0, 4), makeTruncated(4, [{ type: 'reasoning', text: 'x' }], 'max-tokens', { interrupted: true }), ...legacyNoText.slice(5)],
    // Gap between assistant/message (seq 4) and splice (seq 6).
    [...legacyNoText.slice(0, 5), row(5, 'step/end', { turn: 1, step: 0 }), step(6, [noticeNoText]), step(7, [], 1), row(8, 'user/message', noticeNoText), end(9, 1)],
    // withoutText flag disagrees with assistant/message content.
    [...legacyNoText.slice(0, 5), step(5, [makeNotice('legacy-cont-1', false)]), step(6, [], 1), row(7, 'user/message', makeNotice('legacy-cont-1', false)), end(8, 1)],
    // Altered prompt text.
    [...legacyNoText.slice(0, 5), step(5, [{ ...noticeNoText, content: [{ type: 'text', text: 'Do something else' }] }]), step(6, [], 1), row(7, 'user/message', { ...noticeNoText, content: [{ type: 'text', text: 'Do something else' }] }), end(8, 1)],
    // Non-empty rpcId on notice.
    [...legacyNoText.slice(0, 5), step(5, [{ ...noticeNoText, source: { ...noticeNoText.source, rpcId: 'foreign' } }]), step(6, [], 1), row(7, 'user/message', { ...noticeNoText, source: { ...noticeNoText.source, rpcId: 'foreign' } }), end(8, 1)],
    // Queued into next-turn instead of next-step.
    [...legacyNoText.slice(0, 5), inbox(5, [noticeNoText]), inbox(6, [], 1), row(7, 'user/message', noticeNoText), end(8, 1)],
    // Reused verified notice ID with altered content on user/message.
    [...legacyNoText.slice(0, 7), row(7, 'user/message', { ...noticeNoText, content: [{ type: 'text', text: 'spoofed' }] }), end(8, 1)],
  ];
  for (const events of forgedCases) {
    expect(inspectRemoteTurn(events, 0, 'req-legacy', -1)).toMatchObject({ status: 'unknown', records: [] });
  }
});

test('17-continue-truncated-step patch attests passive-context before injecting continuation notice and is idempotent', () => {
  const patch = require(`../scripts/dsh-patches/${dsh.version}/17-continue-truncated-step.cjs`);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-patch17-'));
  try {
    const targetFile = path.join(tmpRoot, 'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js');
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, [
      'import { SessionLogOffset } from "@deepseek-ai/dsh-session";',
      'function run() {',
      '  if (finish.kind === "max-tokens") return { kind: "max-tokens" };',
      '}',
    ].join('\n'));

    patch.apply(tmpRoot);
    const once = fs.readFileSync(targetFile, 'utf8');
    expect(once).toContain('import { appendPluginRecord as appendLobsterContinuationContext } from "@deepseek-ai/dsh-session-store";');
    expect(once).toContain('if (finish.kind === "max-tokens") return continueTruncatedStep(this, decision, message, signal);');
    const attestIdx = once.indexOf("appendLobsterContinuationContext(agent.session, 'plugin:lobsterai/passive-context', { id: notice.id, kind: sourceKind });");
    const injectIdx = once.indexOf('agent.inject(notice);');
    expect(attestIdx).toBeGreaterThan(-1);
    expect(injectIdx).toBeGreaterThan(attestIdx);

    patch.apply(tmpRoot);
    expect(fs.readFileSync(targetFile, 'utf8')).toBe(once);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('inspectSessionIdle proves idle sessions across live, cold, empty, missing, and child-settled states while failing closed on active work', async () => {
  const closedEvents = [
    inbox(0, [input('r1')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('r1')),
    { ...end(4, 1), time: 1_700_000_000_000 },
  ];

  // 1. Live agent active or queued -> not idle.
  const liveAgents = new Map<string, any>();
  const ctxLive = { get: (k: string) => (k === 'agents' ? liveAgents : undefined) };
  liveAgents.set('s-live', { status: 'running', inbox: { hasPending: false }, session: { inheritedEventCount: 0, snapshotEvents: () => closedEvents } });
  expect(await inspectSessionIdle(ctxLive, { sessionId: 's-live' })).toMatchObject({ idle: false, reason: DshSessionIdleReason.AgentActive });

  liveAgents.set('s-live', { status: 'idle', inbox: { hasPending: true }, session: { inheritedEventCount: 0, snapshotEvents: () => closedEvents } });
  expect(await inspectSessionIdle(ctxLive, { sessionId: 's-live' })).toMatchObject({ idle: false, reason: DshSessionIdleReason.AgentActive });

  // 2. Live idle agent with closed journal -> idle.
  liveAgents.set('s-live', { status: 'idle', inbox: { hasPending: false }, session: { inheritedEventCount: 0, snapshotEvents: () => closedEvents } });
  expect(await inspectSessionIdle(ctxLive, { sessionId: 's-live' })).toEqual({
    idle: true,
    reason: DshSessionIdleReason.JournalIdle,
    lastTurnEndAt: 1_700_000_000_000,
  });

  // 3. Cold sessions: closed journal, empty session, missing file, write-lock contention.
  const sessions = new Map<string, { events: any[]; header?: any; error?: Error }>();
  const persistence = {
    open: vi.fn(async (id: string, mode: string) => {
      const entry = sessions.get(id);
      if (entry?.error) throw entry.error;
      if (!entry) throw Object.assign(new Error('not found'), { name: 'SessionPersistenceNotFoundError' });
      return {
        id,
        access: mode,
        inheritedEventCount: 0,
        header: entry.header,
        read: async () => ({ events: entry.events }),
        close: async () => undefined,
      };
    }),
  };
  const ctxCold = { get: (k: string) => (k === 'sessionPersistence' ? persistence : undefined) };

  sessions.set('s-closed', { events: closedEvents });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-closed' })).toEqual({
    idle: true,
    reason: DshSessionIdleReason.JournalIdle,
    lastTurnEndAt: 1_700_000_000_000,
  });
  expect(persistence.open).toHaveBeenCalledWith('s-closed', 'write');

  sessions.set('s-empty', { events: [] });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-empty' })).toEqual({
    idle: true,
    reason: DshSessionIdleReason.SessionEmpty,
    lastTurnEndAt: null,
  });

  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-missing' })).toEqual({
    idle: true,
    reason: DshSessionIdleReason.SessionMissing,
    lastTurnEndAt: null,
  });

  sessions.set('s-owned', { events: [], error: Object.assign(new Error('owned'), { name: 'SessionAlreadyOwnedError' }) });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-owned' })).toEqual({
    idle: false,
    reason: DshSessionIdleReason.OwnedElsewhere,
    lastTurnEndAt: null,
  });

  // 4. Cold open turn: denied for same-boot, allowed only when caller confirms prior-boot orphan.
  sessions.set('s-open', { events: closedEvents.slice(0, 4) });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-open', allowOrphanedOpenTurn: false })).toMatchObject({
    idle: false,
    reason: DshSessionIdleReason.OpenTurn,
  });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-open', allowOrphanedOpenTurn: true })).toMatchObject({
    idle: true,
    reason: DshSessionIdleReason.ColdOrphanedTurn,
  });

  // 5. Pending inbox, unsettled background job, corrupted seq, active/external child fail closed.
  sessions.set('s-queued', { events: [...closedEvents, inbox(5, [input('r2')])] });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-queued' })).toMatchObject({
    idle: false,
    reason: DshSessionIdleReason.InboxPending,
  });

  sessions.set('s-job', { events: [...closedEvents.slice(0, 4), row(4, 'job/registered', { jobId: 'bash-1' }), end(5, 1)] });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-job' })).toMatchObject({
    idle: false,
    reason: DshSessionIdleReason.JobPending,
  });

  sessions.set('s-corrupt', { events: [closedEvents[1], closedEvents[2]] });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-corrupt' })).toMatchObject({
    idle: false,
    reason: DshSessionIdleReason.JournalInvalid,
  });

  sessions.set('s-ext-child', {
    events: [...closedEvents.slice(0, 4), row(4, 'subagent/catalog', { name: 'ext', childId: 'c-ext', mode: 'external' }), end(5, 1)],
  });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-ext-child' })).toMatchObject({
    idle: false,
    reason: DshSessionIdleReason.ExternalChild,
  });

  // 6. Internal child: active child fails closed, ended child allows idle settlement.
  sessions.set('s-parent', {
    events: [...closedEvents.slice(0, 4), row(4, 'subagent/catalog', { name: 'w', childId: 'c-1' }), end(5, 1)],
  });
  sessions.set('c-1', {
    header: { origin: 'subagent', parentSession: 's-parent' },
    events: [inbox(0, [{ id: 'a1', source: { kind: 'user' } }]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', { id: 'a1', source: { kind: 'user' } })],
  });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-parent' })).toMatchObject({
    idle: false,
    reason: DshSessionIdleReason.ChildrenActive,
  });

  sessions.set('c-1', {
    header: { origin: 'subagent', parentSession: 's-parent' },
    events: [inbox(0, [{ id: 'a1', source: { kind: 'user' } }]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', { id: 'a1', source: { kind: 'user' } }), end(4, 1)],
  });
  expect(await inspectSessionIdle(ctxCold, { sessionId: 's-parent' })).toMatchObject({
    idle: true,
    reason: DshSessionIdleReason.JournalIdle,
  });
});

test('inspectRemoteTurn and remoteTurnOperation attach diagnostic unknownReason and bounded foreignSourceKinds only on unknown outcomes', async () => {
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });

  // 1. Unattested foreign step message reports foreign_input with sanitized, bounded foreignSourceKinds.
  const foreignEvents = [
    inbox(0, [input('req')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req')),
    step(4, [
      { id: 'f1', source: { kind: 'plugin:other/unattested' } },
      { id: 'f2', source: { kind: 'invalid source with spaces & !@#' } },
      ...Array.from({ length: 10 }, (_, idx) => ({ id: `extra-${idx}`, source: { kind: `plugin:extra/k${idx}` } })),
    ]),
    step(5, [], 12),
    row(6, 'user/message', { id: 'f1', source: { kind: 'plugin:other/unattested' } }),
    end(7, 1),
  ];
  const foreignResult = inspectRemoteTurn(foreignEvents, 0, 'req');
  expect(foreignResult).toMatchObject({
    status: 'unknown',
    unknownReason: DshRemoteTurnUnknownReason.ForeignInput,
  });
  expect(foreignResult.foreignSourceKinds).toHaveLength(8);
  expect(foreignResult.foreignSourceKinds).toContain('plugin:other/unattested');
  expect(foreignResult.foreignSourceKinds).toContain('unspecified');

  // 2. Request absent from journal -> not_accepted.
  expect(inspectRemoteTurn([inbox(0, [input('other')]), start(1, 1), inbox(2, [], 1), end(3, 1)], 0, 'req'))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.NotAccepted });

  // 3. Malformed inbox splice or turn number -> journal_invalid.
  expect(inspectRemoteTurn([inbox(0, [], 2)], 0, 'req'))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.JournalInvalid });
  expect(inspectRemoteTurn([row(0, 'turn/start', { turn: 'bad' })], 0, 'req'))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.JournalInvalid });

  // 4. Unrecognized turn/end reason -> unrecognized_end_reason.
  expect(inspectRemoteTurn([
    inbox(0, [input('req')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req')),
    row(4, 'turn/end', { turn: 1, reason: { kind: 'mystery_reason' } }),
  ], 0, 'req')).toMatchObject({
    status: 'unknown',
    unknownReason: DshRemoteTurnUnknownReason.UnrecognizedEndReason,
  });

  // 5. Child spawned during a shared turn -> ambiguous_children.
  expect(inspectRemoteTurn([
    inbox(0, [input('req'), input('steer-1')]),
    start(1, 1),
    inbox(2, [], 2),
    row(3, 'user/message', input('req')),
    row(4, 'user/message', input('steer-1')),
    row(5, 'subagent/catalog', { name: 'worker', childId: 'c-1' }),
    end(6, 1),
  ], 0, 'req', undefined, undefined, ['steer-1'])).toMatchObject({
    status: 'unknown',
    unknownReason: DshRemoteTurnUnknownReason.AmbiguousChildren,
  });

  // 6. Settled turns omit unknownReason and foreignSourceKinds.
  const settled = inspectRemoteTurn([
    inbox(0, [input('req')]),
    start(1, 1),
    inbox(2, [], 1),
    row(3, 'user/message', input('req')),
    end(4, 1),
  ], 0, 'req');
  expect(settled.status).toBe('succeeded');
  expect(settled.unknownReason).toBeUndefined();
  expect(settled.foreignSourceKinds).toBeUndefined();

  // 7. remoteTurnOperation reports invalid_payload, persistence_unavailable, cold_queued, and cold_running.
  const emptyCtx = { get: () => undefined };
  expect(await remoteTurnOperation(emptyCtx, { sessionId: '', requestId: 'req' }, false))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.InvalidPayload });
  expect(await remoteTurnOperation(emptyCtx, { sessionId: 's', requestId: 'req' }, false))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.PersistenceUnavailable });

  const makeColdCtx = (events: object[]) => ({
    get: (key: string) => key === 'sessionPersistence'
      ? { open: async () => ({ inheritedEventCount: 0, read: async () => ({ events }), close: async () => undefined }) }
      : undefined,
  });
  expect(await remoteTurnOperation(makeColdCtx([inbox(0, [input('req')])]), { sessionId: 's', requestId: 'req' }, false))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.ColdQueued });
  expect(await remoteTurnOperation(makeColdCtx([inbox(0, [input('req')]), start(1, 1), inbox(2, [], 1)]), { sessionId: 's', requestId: 'req' }, false))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.ColdRunning });
});

test('crash repair closes interrupted cold turns with consumed or stranded linked desktop steers and stays fail-closed otherwise', async () => {
  const { recoverDesktopSteers } = await import(plugin);
  const step = (seq: number, inserted: object[], removedCount = 0) =>
    row(seq, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount, inserted });
  const userMsg = (rpcId: string, id = rpcId) => ({
    id, role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text: id }],
  });
  const root = userMsg('root');
  const steer1 = userMsg('steer-1');
  const steer2 = userMsg('steer-2');
  const notice = { id: 'wd-notice', source: { kind: 'working-directory' } };
  const attestation = { ...row(6, 'plugin:lobsterai/passive-context', { id: notice.id, kind: notice.source.kind }), ignorable: true };
  const closers = (rows: Array<{ seq: number; time?: number }>) => [
    { ...row(rows.length, 'turn/end', { turn: 1, reason: { kind: 'interrupted' } }), time: rows.at(-1)?.time ?? 1 },
  ];
  const makeFixture = (initial: object[], activeSession = false) => {
    const events = initial.map((entry, index) => ({ time: index + 1, ...entry, seq: index }));
    const append = vi.fn(async (rows: typeof events) => { events.push(...rows); });
    const flush = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);
    const handle = {
      id: 'native', access: 'write', inheritedEventCount: 0, state: {},
      read: async () => ({ events: [...events] }), append, flush, close,
    };
    const ctx = {
      get: (name: string) => name === 'sessionPersistence'
        ? { open: vi.fn(async () => handle), stat: async () => ({ revision: events.length }) }
        : name === 'sessions'
          ? { get: () => (activeSession ? {} : undefined) }
          : name === 'agents'
            ? { get: () => undefined }
            : undefined,
    };
    return { events, append, flush, close, ctx };
  };

  // 1. Consumed linked desktop steer in an open cold turn: requires localSteerIds to repair.
  const consumed = makeFixture([
    inbox(0, [root]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', root),
    step(4, [steer1]), step(5, [], 1), row(6, 'user/message', steer1),
  ]);
  expect(await remoteTurnOperation(consumed.ctx, { sessionId: 'native', requestId: 'root' }, false))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.ColdRunning });
  expect((await remoteTurnOperation(consumed.ctx, { sessionId: 'native', requestId: 'root' }, false)).mayRepairInterruptedTurn).toBeUndefined();
  expect(await repairInterruptedRemoteTurn(consumed.ctx, { sessionId: 'native', requestId: 'root' }, closers)).toBe(false);
  expect(await repairInterruptedRemoteTurn(consumed.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: [''] }, closers)).toBe(false);
  expect(consumed.append).not.toHaveBeenCalled();

  expect(await remoteTurnOperation(consumed.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: ['steer-1'] }, false))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.ColdRunning, mayRepairInterruptedTurn: true });
  expect(await repairInterruptedRemoteTurn(consumed.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: ['steer-1'] }, closers)).toBe(true);
  expect(consumed.append).toHaveBeenCalledOnce();
  expect(await remoteTurnOperation(consumed.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: ['steer-1'] }, false))
    .toMatchObject({ status: 'interrupted', hasActiveRun: false });

  // 2. Active session handle blocks cold repair even without a live agent.
  const busySession = makeFixture([
    inbox(0, [root]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', root),
    step(4, [steer1]), step(5, [], 1), row(6, 'user/message', steer1),
  ], true);
  expect(await repairInterruptedRemoteTurn(busySession.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: ['steer-1'] }, closers)).toBe(false);
  expect(busySession.append).not.toHaveBeenCalled();

  // 3. Open cold turn with consumed steer-1 + stranded steer-2 + attested passive notice in next-step:
  //    repair closes the open turn while preserving steer-2 for recoverDesktopSteers.
  const withStranded = makeFixture([
    inbox(0, [root]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', root),
    step(4, [steer1]), step(5, [], 1), attestation, row(7, 'user/message', steer1),
    step(8, [notice, steer2]),
  ]);
  const steerIds = ['steer-1', 'steer-2'];
  expect(await remoteTurnOperation(withStranded.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: steerIds }, false))
    .toMatchObject({ status: 'unknown', unknownReason: DshRemoteTurnUnknownReason.ColdRunning, mayRepairInterruptedTurn: true });
  expect(await repairInterruptedRemoteTurn(withStranded.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: steerIds }, closers)).toBe(true);
  const afterRepair = await remoteTurnOperation(withStranded.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: steerIds }, false);
  expect(afterRepair).toMatchObject({ status: 'interrupted', hasActiveRun: true });
  expect(afterRepair.stranded).toEqual([{ id: steer2.id, rpcId: 'steer-2', content: steer2.content }]);
  expect(await recoverDesktopSteers(withStranded.ctx, {
    sessionId: 'native', requestId: 'root', localSteerIds: steerIds, expected: afterRepair.stranded,
  })).toBe(true);
  expect(await remoteTurnOperation(withStranded.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: steerIds }, false))
    .toMatchObject({ status: 'interrupted', hasActiveRun: false });

  // 4. Competing next-turn input or unlinked next-step input still prevents cold repair.
  for (const extra of [inbox(4, [steer2]), step(4, [userMsg('foreign')])]) {
    const blocked = makeFixture([inbox(0, [root]), start(1, 1), inbox(2, [], 1), row(3, 'user/message', root), extra]);
    expect((await remoteTurnOperation(blocked.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: steerIds }, false)).mayRepairInterruptedTurn).toBeUndefined();
    expect(await repairInterruptedRemoteTurn(blocked.ctx, { sessionId: 'native', requestId: 'root', localSteerIds: steerIds }, closers)).toBe(false);
    expect(blocked.append).not.toHaveBeenCalled();
  }
});
