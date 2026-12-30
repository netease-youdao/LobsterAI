import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';

import { CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DesktopStopStage } from '../../../shared/cowork/desktopStop';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, DshRemoteTurnUnknownReason, DshStepContextSource } from '../../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import { RemoteStore } from '../../remote/remoteStore';
import { DshDesktopStop } from './dshDesktopStop';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from './dshRemoteTurnEvidence';
import type { DshTypertClient } from './dshTypertClient';

function desktopFixture(turn?: { requestId: string; dshSessionId: string; streamFinished: Promise<void> }) {
  const binding = { runId: 'request', sessionKey: 'session-1', remoteRunId: 'remote-1' };
  const kv = new Map<string, unknown>();
  const run = { status: RemoteRunStatus.Running as string, runId: binding.remoteRunId };
  const put = vi.fn((key: string, value: unknown) => kv.set(key, value));
  const store = {
    transaction: (operation: () => void) => operation(),
    get: (key: string) => kv.get(key) ?? null, put, remove: (key: string) => kv.delete(key),
    assertActor: vi.fn(), run: () => run, isPriorDesktopDispatch: () => false,
    updateRun: vi.fn((_id: string, status: string) => { run.status = status; }),
  };
  const callOps = vi.fn();
  const client = { callOps } as unknown as DshTypertClient;
  const settle = vi.fn((_id: string, _request: string, status: string) => { run.status = status; });
  const stops = new DshDesktopStop({
    store: () => store as unknown as RemoteStore, runSessionTransaction: store.transaction,
    evidence: { binding: () => binding } as unknown as DshRemoteTurnEvidence,
    owner: () => null, route: () => 'local', client: () => client, activeTurn: () => turn, settle,
  });
  return { stops, callOps, store, run, settle, binding, request: () => stops.request('s', binding.runId) };
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

test('unchanged cold stops keep retrying but only log changes and periodic reminders', async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    const { request, callOps, stops, settle, run } = desktopFixture();
    const cold = { status: DshRemoteTurnStatus.Unknown, unknownReason: DshRemoteTurnUnknownReason.ColdRunning,
      turn: 31, canCancel: false, hasActiveRun: true };
    callOps.mockResolvedValue(cold);
    expect(await request()).toBe(false);
    await vi.advanceTimersByTimeAsync(164_000);
    expect(callOps).toHaveBeenCalledTimes(7);
    expect(warn).toHaveBeenCalledOnce();
    expect(info).toHaveBeenCalledOnce();
    expect(run.status).toBe(RemoteRunStatus.Reconciling);
    expect(stops.isPending('s')).toBe(true);
    expect(settle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500_000);
    expect(warn).toHaveBeenCalledTimes(2);
    callOps.mockResolvedValue({ ...cold, turn: 32 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn).toHaveBeenCalledTimes(3);
    callOps.mockResolvedValue({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settle).toHaveBeenCalledOnce();
    expect(stops.isPending('s')).toBe(false);
  } finally {
    warn.mockRestore();
    info.mockRestore();
    vi.useRealTimers();
  }
});

test.each([true, false])('follow completion wakes a guarded inspection even if it precedes the receipt (%s)', async early => {
  const stream = Promise.withResolvers<void>();
  const { request, callOps, settle } = desktopFixture({ requestId: 'request', dshSessionId: 'session-1', streamFinished: stream.promise });
  const receipt = Promise.withResolvers<unknown>();
  const proof = Promise.withResolvers<unknown>();
  callOps.mockReturnValueOnce(receipt.promise).mockReturnValueOnce(proof.promise);
  const pending = request();
  if (early) stream.resolve();
  receipt.resolve({ status: DshRemoteTurnStatus.Running, turn: 3, hasActiveRun: true });
  if (!early) {
    await flush();
    expect(callOps).toHaveBeenCalledOnce();
    stream.resolve();
  }
  await flush();
  expect(callOps.mock.calls.map(args => args[0])).toEqual([DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectDesktopTurn]);
  expect(settle).not.toHaveBeenCalled();
  proof.resolve({ status: DshRemoteTurnStatus.Cancelled, turn: 3, hasActiveRun: false });
  expect(await pending).toBe(true);
  expect(settle).toHaveBeenCalledOnce();
});

test('a disconnected stream wakes only once and cannot release a live command', async () => {
  const { request, callOps, settle } = desktopFixture({ requestId: 'request', dshSessionId: 'session-1', streamFinished: Promise.resolve() });
  const active = { status: DshRemoteTurnStatus.Running, turn: 3, hasActiveRun: true, foreground: 1 };
  callOps.mockResolvedValueOnce(active).mockResolvedValueOnce(active)
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Cancelled, turn: 3, hasActiveRun: false });
  const pending = request();
  await flush();
  expect(callOps).toHaveBeenCalledTimes(2);
  expect(settle).not.toHaveBeenCalled();
  expect(await pending).toBe(true);
  expect(callOps.mock.calls.map(args => args[0])).toEqual([DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectDesktopTurn, DshOpsAction.InspectDesktopTurn]);
});

test('a different native session cannot wake polling for this request', async () => {
  const { request, callOps } = desktopFixture({ requestId: 'request', dshSessionId: 'other', streamFinished: Promise.resolve() });
  callOps.mockResolvedValueOnce({ status: DshRemoteTurnStatus.Running, turn: 3 })
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Cancelled, turn: 3, hasActiveRun: false });
  const pending = request();
  await flush();
  expect(callOps).toHaveBeenCalledOnce();
  expect(await pending).toBe(true);
});

test('seven clicks and history recovery join one durable operation, even with a lost cancellation reply', async () => {
  const { request, callOps, stops, store, settle, run } = desktopFixture();
  const receipt = Promise.withResolvers<unknown>();
  callOps.mockReturnValueOnce(receipt.promise)
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Cancelled, turn: 2, hasActiveRun: false });
  const clicks = Array.from({ length: 7 }, request);
  const history = stops.resumePending('s', 'request');
  expect(store.put).toHaveBeenCalledOnce();
  expect(store.updateRun).toHaveBeenCalledOnce();
  expect(stops.describe('s')).toMatchObject({ pending: true, stage: DesktopStopStage.Sending });
  expect(settle).not.toHaveBeenCalled();
  receipt.reject(new Error('simulated missing response'));
  expect(await Promise.all([...clicks, history])).toEqual(Array(8).fill(true));
  expect(callOps.mock.calls.map(args => args[0])).toEqual([DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectDesktopTurn]);
  expect(callOps.mock.calls[0][1].stopId).toBeTruthy();
  expect(callOps.mock.calls[0][1].stopId).toBe(callOps.mock.calls[1][1].stopId);
  expect(callOps.mock.calls[0][2]).not.toBe(callOps.mock.calls[1][2]);
  expect(settle).toHaveBeenCalledOnce();
  expect(run.status).toBe(RemoteRunStatus.Cancelled);
  expect(stops.isPending('s')).toBe(false);
});

test('a replaced stop is rechecked after an older in-flight response, even with the same request id', async () => {
  const { request, callOps, store, settle, stops } = desktopFixture();
  const response = Promise.withResolvers<unknown>();
  callOps.mockReturnValueOnce(response.promise)
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Interrupted, hasActiveRun: false });
  const initial = request();
  const saved = store.get('desktopStop:s') as Record<string, unknown>;
  store.put('desktopStop:s', { ...saved, stopId: 'replacement' });
  const successor = stops.resumePending('s', 'request');
  response.resolve({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
  expect(await initial).toBe(false);
  expect(await successor).toBe(true);
  expect(settle).toHaveBeenCalledExactlyOnceWith('s', 'request', RemoteRunStatus.Interrupted);
  expect(callOps.mock.calls[1][1].stopId).toBe('replacement');
});

test('a valid cancellation receipt does not settle a live tool and cannot be applied to its successor', async () => {
  const { request, callOps, stops, settle, binding } = desktopFixture();
  const follow = Promise.withResolvers<unknown>();
  callOps.mockImplementationOnce(async (_action, params) => ({
    stopId: params.stopId, status: DshRemoteTurnStatus.Running, turn: 3, canCancel: true,
    cancelRequested: true, foreground: 1, hasActiveRun: true,
  })).mockReturnValueOnce(follow.promise);
  const pending = request();
  await vi.waitFor(() => expect(callOps).toHaveBeenCalledTimes(2));
  expect(stops.describe('s')).toMatchObject({ pending: true, stage: DesktopStopStage.Draining, foreground: 1, canRestart: false });
  binding.remoteRunId = 'successor';
  follow.resolve({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
  expect(await pending).toBe(false);
  expect(settle).not.toHaveBeenCalled();
  expect(stops.isPending('s')).toBe(false);
});

test('a healthy service with an inconclusive stop does not offer shared restart or replace the original intent', async () => {
  const { request, callOps, stops, store } = desktopFixture();
  callOps.mockImplementation(async action => {
    if (action === DshOpsAction.Health) return {};
    throw new Error('unavailable operation');
  });
  expect(await request()).toBe(false);
  expect(await request()).toBe(false);
  expect(stops.describe('s')).toMatchObject({ pending: true, canRestart: false });
  expect(store.put).toHaveBeenCalledOnce();
  callOps.mockResolvedValue({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false });
  expect(await request()).toBe(true);
  expect(stops.isPending('s')).toBe(false);
});

test('recovery of a delivered reply after CUA reset rechecks ownership and pending input after inspection', async () => {
  const sessionKey = 'session-original', runId = 'desktop-resume';
  const binding = { sessionKey, runId, remoteRunId: 'original', gatewayBootId: DSH_REMOTE_BINDING_VERSION };
  let fenced = false;
  const remote = {
    run: () => ({ runId: binding.remoteRunId, status: RemoteRunStatus.Reconciling }),
    get: (key: string) => key === 'gatewayRun:s' ? binding : key === 'inputFence:s' && fenced ? {} : null,
    isPriorDesktopDispatch: () => true,
  } as unknown as RemoteStore;
  const unknown = { status: DshRemoteTurnStatus.Unknown, turn: 2, hasActiveRun: false, accepted: true,
    unknownReason: DshRemoteTurnUnknownReason.ForeignInput, foreignSourceKinds: [DshStepContextSource.PtcMode] };
  const proof = { status: DshRemoteTurnStatus.Succeeded, turn: 2, hasActiveRun: false, recoveredCompletedCua: true };
  const callOps = vi.fn().mockResolvedValueOnce(unknown)
    .mockResolvedValueOnce(unknown).mockResolvedValueOnce({ ...proof, turn: 1 })
    .mockResolvedValueOnce(unknown).mockImplementationOnce(async () => { fenced = true; return proof; })
    .mockResolvedValueOnce(unknown).mockResolvedValueOnce(proof);
  const evidence = new DshRemoteTurnEvidence(() => ({
    remote, runSessionTransaction: operation => operation(),
    getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + sessionKey, status: CoworkSessionStatusValue.Completed }),
  }), () => ({ callOps }) as unknown as DshTypertClient);
  expect((await evidence.query('s', runId))?.status).toBe(DshRemoteTurnStatus.Unknown);
  expect(callOps).toHaveBeenCalledOnce();
  const recover = () => evidence.query('s', runId, () => {});
  expect((await recover())?.status).toBe(DshRemoteTurnStatus.Unknown);
  expect((await recover())?.status).toBe(DshRemoteTurnStatus.Unknown);
  expect(fenced).toBe(true);
  fenced = false;
  expect((await recover())?.status).toBe(DshRemoteTurnStatus.Succeeded);
  expect(callOps).toHaveBeenLastCalledWith(DshOpsAction.InspectDesktopTurn,
    { sessionId: sessionKey, requestId: runId, recoverCompletedCua: true }, expect.any(AbortSignal));
});

test('only an earlier local dispatch may settle a completed legacy CUA stop without replay', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
      CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER);
      INSERT INTO cowork_sessions VALUES ('s', 'test', 1, 1, 'completed', 'main')`);
    const id = 's', requestId = 'desktop-original', nativeId = 'session-original', route = 'https://example.test';
    const owner = { userId: 'owner', scopeKey: 'personal' };
    let remote = new RemoteStore(db);
    remote.transaction(() => {
      remote.assignNew(id, owner, 'local_create');
      const run = remote.beginRun(id, 'original');
      remote.prepareLocalDispatch(id);
      remote.markExecutionDispatch(id, run.runId);
      remote.put(`gatewayRun:${id}`, {
        gatewayBootId: DSH_REMOTE_BINDING_VERSION, sessionKey: nativeId, runId: requestId, remoteRunId: run.runId,
      });
      remote.put(`desktopStop:${id}`, { owner, route, runId: run.runId, nativeId, requestId });
      remote.updateRun(id, RemoteRunStatus.Reconciling);
    });
    let active = false;
    const callOps = vi.fn(async () => ({
      status: DshRemoteTurnStatus.Succeeded, hasActiveRun: active, recoveredCompletedCua: true,
    }));
    const client = { callOps } as unknown as DshTypertClient;
    const replay = vi.fn();
    const runSessionTransaction = <T>(operation: () => T) => remote.transaction(operation);
    const evidence = new DshRemoteTurnEvidence(() => ({
      remote, runSessionTransaction, getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + nativeId }),
    }), () => client);
    const stops = new DshDesktopStop({
      store: () => remote, runSessionTransaction, evidence, owner: () => owner, route: () => route,
      client: () => client, beforeOfflineSettle: replay, settle: (sessionId, _, status) => remote.updateRun(sessionId, status),
    });
    const resume = () => stops.resumePending(id, requestId, () => {});
    expect(await resume()).toBe(false);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    remote = new RemoteStore(db, { restoreRuns: false });
    active = true;
    expect(await resume()).toBe(false);
    expect(stops.isPending(id)).toBe(true);
    active = false;
    expect(await resume()).toBe(true);
    expect(callOps).toHaveBeenLastCalledWith(DshOpsAction.CancelDesktopTurn,
      expect.objectContaining({ sessionId: nativeId, requestId, recoverCompletedCua: true }), expect.any(AbortSignal), expect.any(Function));
    expect(replay).not.toHaveBeenCalled();
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Succeeded);
    expect(remote.get(`desktopStop:${id}`)).toBeNull();
    expect(resume()).toBeUndefined();
  } finally {
    db.close();
  }
});

test('repairs a cold interrupted turn for pending desktopStop (with or without linked steers) and clears matching pendingRunStop', async () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, title TEXT, created_at INTEGER, updated_at INTEGER, status TEXT, agent_id TEXT);
      CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER);
      INSERT INTO cowork_sessions VALUES ('s1', 'test1', 1, 1, 'idle', 'main');
      INSERT INTO cowork_sessions VALUES ('s2', 'test2', 1, 1, 'idle', 'main');
      INSERT INTO cowork_sessions VALUES ('s3', 'test3', 1, 1, 'idle', 'main');
      INSERT INTO cowork_sessions VALUES ('s4', 'test4', 1, 1, 'idle', 'main')`);
    const route = 'https://example.test';
    const owner = { userId: 'owner', scopeKey: 'personal' };
    const remote = new RemoteStore(db);
    const setup = (id: string, localSteerIds?: string[], pendingStopRunId?: string) => {
      const nativeId = `session-${id}`;
      const requestId = `desktop-${id}`;
      let runId = '';
      remote.transaction(() => {
        remote.assignNew(id, owner, 'local_create');
        const run = remote.beginRun(id, `run-${id}`);
        runId = run.runId;
        remote.prepareLocalDispatch(id);
        remote.markExecutionDispatch(id, run.runId);
        remote.put(`gatewayRun:${id}`, {
          gatewayBootId: DSH_REMOTE_BINDING_VERSION,
          sessionKey: nativeId,
          runId: requestId,
          remoteRunId: run.runId,
          ...(localSteerIds ? { localSteerIds } : {}),
        });
        remote.put(`desktopStop:${id}`, { owner, route, runId: run.runId, nativeId, requestId });
        if (pendingStopRunId !== undefined) {
          remote.put(`pendingRunStop:${id}`, { owner, targetId: route, runId: pendingStopRunId || run.runId });
        }
        remote.updateRun(id, RemoteRunStatus.Reconciling);
      });
      return { nativeId, requestId, runId };
    };

    const s1 = setup('s1', undefined, '');
    const s2 = setup('s2', ['desktop-steer-1', 'desktop-steer-2'], '');
    const s3 = setup('s3', undefined, 'other-run');
    const s4 = setup('s4', ['desktop-steer-1'], '');

    const stranded = [{ id: 'm-steer-2', rpcId: 'desktop-steer-2', content: [{ type: 'text', text: 'follow up' }] }];
    const interrupted = { status: DshRemoteTurnStatus.Interrupted, turn: 31, hasActiveRun: false };
    const callOps = vi.fn()
      // Recheck the interrupted receipt after replay, before removing either marker.
      .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Unknown, unknownReason: DshRemoteTurnUnknownReason.ColdRunning, mayRepairInterruptedTurn: true, hasActiveRun: true })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(interrupted)
      .mockResolvedValueOnce(interrupted)
      // s2: CancelDesktopTurn -> cold_running + mayRepair -> Repair (with localSteerIds) -> Inspect -> stranded -> RecoverDesktopSteers -> Inspect -> interrupted
      .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Unknown, unknownReason: DshRemoteTurnUnknownReason.ColdRunning, mayRepairInterruptedTurn: true, hasActiveRun: true })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce({ ...interrupted, hasActiveRun: true, stranded })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(interrupted)
      .mockResolvedValueOnce(interrupted)
      // s3: matching repair but unrelated pendingRunStop stays intact
      .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Unknown, unknownReason: DshRemoteTurnUnknownReason.ColdRunning, mayRepairInterruptedTurn: true, hasActiveRun: true })
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(interrupted)
      .mockResolvedValueOnce(interrupted);

    const client = { callOps } as unknown as DshTypertClient;
    const replay = vi.fn(async () => undefined);
    const runSessionTransaction = <T>(operation: () => T) => remote.transaction(operation);
    const evidence = new DshRemoteTurnEvidence(() => ({
      remote, runSessionTransaction, getSession: id => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + `session-${id}` }),
    }), () => client);
    const stops = new DshDesktopStop({
      store: () => remote, runSessionTransaction, evidence, owner: () => owner, route: () => route,
      client: () => client, beforeOfflineSettle: replay, settle: (sessionId, _, status) => remote.updateRun(sessionId, status),
    });

    expect(await stops.resumePending('s1', s1.requestId, () => {})).toBe(true);
    expect(remote.run('s1')?.status).toBe(RemoteRunStatus.Interrupted);
    expect(remote.get('desktopStop:s1')).toBeNull();
    expect(remote.get('pendingRunStop:s1')).toBeNull();
    expect(callOps).toHaveBeenNthCalledWith(2, DshOpsAction.RepairInterruptedRemoteTurn,
      { sessionId: s1.nativeId, requestId: s1.requestId }, expect.any(AbortSignal), expect.any(Function));

    expect(await stops.resumePending('s2', s2.requestId, () => {})).toBe(true);
    expect(remote.run('s2')?.status).toBe(RemoteRunStatus.Interrupted);
    expect(remote.get('desktopStop:s2')).toBeNull();
    expect(remote.get('pendingRunStop:s2')).toBeNull();
    expect(callOps).toHaveBeenNthCalledWith(6, DshOpsAction.RepairInterruptedRemoteTurn,
      { sessionId: s2.nativeId, requestId: s2.requestId, localSteerIds: ['desktop-steer-1', 'desktop-steer-2'] },
      expect.any(AbortSignal), expect.any(Function));
    expect(callOps).toHaveBeenNthCalledWith(8, DshOpsAction.RecoverDesktopSteers,
      expect.objectContaining({ sessionId: s2.nativeId, requestId: s2.requestId, expected: stranded }),
      expect.any(AbortSignal), expect.any(Function));

    expect(await stops.resumePending('s3', s3.requestId, () => {})).toBe(true);
    expect(remote.run('s3')?.status).toBe(RemoteRunStatus.Interrupted);
    expect(remote.get('desktopStop:s3')).toBeNull();
    expect(remote.get('pendingRunStop:s3')).toEqual({ owner, targetId: route, runId: 'other-run' });
    expect(replay).toHaveBeenCalledTimes(3);

    // A previous worker may have committed the repair and lost the RPC reply.
    callOps.mockResolvedValueOnce(interrupted).mockResolvedValueOnce({ ...interrupted, hasActiveRun: true });
    expect(await stops.resumePending('s4', s4.requestId)).toBe(false);
    expect(remote.run('s4')?.status).toBe(RemoteRunStatus.Reconciling);
    expect(remote.get('desktopStop:s4')).toBeTruthy();
    expect(remote.get('pendingRunStop:s4')).toBeTruthy();
    callOps.mockResolvedValueOnce(interrupted).mockResolvedValueOnce(interrupted);
    expect(await stops.resumePending('s4', s4.requestId)).toBe(true);
    expect(remote.get('desktopStop:s4')).toBeNull();
    expect(remote.get('pendingRunStop:s4')).toBeNull();
  } finally {
    db.close();
  }
});
