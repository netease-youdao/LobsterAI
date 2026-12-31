import Database from 'better-sqlite3';
import { EventEmitter } from 'events';
import { afterEach, expect, it, vi } from 'vitest';

import { DSH_SESSION_ID_PREFIX, DshOpsAction, DshRemoteTurnUnknownReason, DshSessionIdleReason } from '../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import { RemoteInputOperationPhase } from '../../shared/remote/input';
import type { CoworkStore } from '../coworkStore';
import { type CoworkModelOperationProof, type CoworkRuntime, CoworkRuntimeDiagnosticEvent, type CoworkSessionRecoverySnapshot } from '../libs/agentEngine/types';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from '../libs/dsh/dshRemoteTurnEvidence';
import type { DshTypertClient } from '../libs/dsh/dshTypertClient';
import type { RemoteModelCatalog } from './remoteModelCatalog';
import { RemoteStore } from './remoteStore';
import { SessionCommandService } from './sessionCommandService';

const owner = { userId: 'A', scopeKey: 'personal' };
const dispose: Array<() => void> = [];
afterEach(() => { vi.useRealTimers(); for (const close of dispose.splice(0)) close(); });
function fixture() {
  const db = new Database(':memory:'); dispose.push(() => db.close());
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,agent_id TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const remote = new RemoteStore(db);
  remote.transaction(() => {
    for (const id of ['task', 'other']) {
      db.prepare("INSERT INTO cowork_sessions VALUES(?, 'Task', 1, 1, 'idle', 'main', 'provider/old', 'low')").run(id);
      remote.assignNew(id, owner, 'local_create');
    }
  });
  let actor: RemoteOwner | null = owner;
  let generation = 0;
  const store = { remote, runSessionTransaction: <T>(operation: () => T) => remote.transaction(operation), getSession: (id: string) => {
    const row = db.prepare('SELECT * FROM cowork_sessions WHERE id=?').get(id) as Record<string, string> | undefined;
    return row ? { id, agentId: 'main', cwd: '/tmp', modelOverride: row.model_override, thinkingLevel: row.thinking_level, status: row.status } : null;
  }, updateSession: (id: string, patch: Record<string, unknown>) => {
    remote.transaction(() => {
      for (const [key, column] of [['modelOverride', 'model_override'], ['thinkingLevel', 'thinking_level'], ['status', 'status']]) {
        if (patch[key] !== undefined) db.prepare(`UPDATE cowork_sessions SET ${column}=? WHERE id=?`).run(patch[key], id);
      }
    });
  }, getAgent: () => ({ enabled: true, model: 'provider/old' }), assertAgentAccess: vi.fn(),
  agentOwnership: { get: () => ({ version: '1' }), canView: () => true } } as unknown as CoworkStore;
  const runtime = Object.assign(new EventEmitter(), { cancelSessionConfirmed: vi.fn<NonNullable<CoworkRuntime['cancelSessionConfirmed']>>(async () => true), isSessionActive: vi.fn(() => false),
    stopSession: vi.fn(),
    querySessionRecovery: vi.fn(async (): Promise<CoworkSessionRecoverySnapshot | null> => null),
    restoreSessionObservation: vi.fn(() => true), patchSession: vi.fn(async () => ({ modelOverride: 'provider/new' })),
    getRecoveryGatewayBootId: () => 'boot', getRecoveryGatewayProcessPid: () => 1234 });
  const onRecovered = vi.fn();
  let ready = true;
  let target = 'test';
  const createService = () => {
    const value = new SessionCommandService(store, runtime as unknown as CoworkRuntime, () => actor,
      { getGeneration: () => generation, onRecovered, canRecover: () => ready, recoveryTarget: () => target });
    dispose.push(() => value.recovery.dispose());
    return value;
  };
  const service = createService();
  const snapshot = (patch: Partial<CoworkSessionRecoverySnapshot> = {}): CoworkSessionRecoverySnapshot => ({
    gatewayBootId: 'boot', gatewayProcessPid: 1234, sessionKey: 'agent:main:lobsterai:task', runId: 'gateway-run',
    status: 'unknown', hasActiveRun: false, configuration: { modelOverride: 'provider/new', thinkingLevel: 'high' }, ...patch });
  const pendingRun = () => {
    remote.beginRun('task', 'original-run', 'original-command');
    remote.put('gatewayRun:task', { runId: 'gateway-run', remoteRunId: 'original-run' });
    remote.updateRun('task', 'running');
    // Exercise the actual process-start reconciliation, retaining the same isolated database.
    new RemoteStore(db);
    expect(remote.run('task')?.status).toBe('reconciling');
  };
  return { db, remote, store, runtime, service, createService, snapshot, pendingRun, onRecovered,
    setReady: (next: boolean) => { ready = next; }, setTarget: (next: string) => { target = next; },
    switchAccount: (next: RemoteOwner | null) => { actor = next; generation++; } };
}

it('recovers a persisted exact run terminal without replaying the original command', async () => {
  const f = fixture(); f.pendingRun();
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'succeeded' }));
  const nextSend = vi.fn(async () => ({ success: true }));
  await expect(f.service.submit({ sessionId: 'task' }, false, nextSend)).resolves.toEqual({ success: true });
  expect(f.remote.run('task')).toMatchObject({ runId: 'original-run', status: 'succeeded' });
  expect(f.store.getSession('task')?.status).toBe('completed');
  expect(f.onRecovered).toHaveBeenCalledWith('task');
  expect(nextSend).toHaveBeenCalledTimes(1); expect(f.runtime.patchSession).not.toHaveBeenCalled();
  expect(f.runtime.restoreSessionObservation).not.toHaveBeenCalled();
});

it('releases a previous desktop dispatch only after the Host confirms non-admission', async () => {
  const f = fixture();
  const run = f.remote.beginRun('task');
  f.remote.prepareLocalDispatch('task');
  f.remote.markExecutionDispatch('task', run.runId);
  const binding = { runId: 'request', remoteRunId: run.runId, sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION };
  f.remote.put('gatewayRun:task', binding);
  const remote = new RemoteStore(f.db);
  const missing = { status: DshRemoteTurnStatus.Unknown, accepted: false, turn: null, hasActiveRun: false };
  const callOps = vi.fn().mockResolvedValueOnce(missing).mockResolvedValueOnce(missing).mockResolvedValueOnce({ ...missing, accepted: true, turn: 1 })
    .mockResolvedValueOnce({ ...missing, hasActiveRun: true }).mockResolvedValueOnce(missing)
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Unknown }) // older Host
    .mockResolvedValueOnce(missing).mockResolvedValueOnce({ requestNotReceived: true });
  const evidence = new DshRemoteTurnEvidence(() => ({ remote,
    getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' }),
    runSessionTransaction: operation => remote.transaction(operation) }), () => ({ callOps }) as unknown as DshTypertClient);
  f.runtime.querySessionRecovery.mockImplementation(() => evidence.query('task', 'request', () => {}));
  const send = vi.fn(async () => ({ success: true }));
  const followUp = () => f.service.submit({ sessionId: 'task' }, false, send);
  expect(f.remote.isPriorDesktopDispatch('task', run.runId)).toBe(false);
  // A truncated idle prefix looks exactly like non-admission. Legacy and sent
  // bindings must stay blocked even when the first inspection reports no input.
  expect(await followUp()).toMatchObject({ recoveryRequired: true });
  f.remote.put('gatewayRun:task', { ...binding, transportStarted: true });
  expect(await followUp()).toMatchObject({ recoveryRequired: true });
  expect(callOps).toHaveBeenCalledTimes(2);
  f.remote.put('gatewayRun:task', { ...binding, transportStarted: false });
  for (let attempt = 0; attempt < 3; attempt++) expect(await followUp()).toMatchObject({ recoveryRequired: true });
  expect(send).not.toHaveBeenCalled();
  expect(await followUp()).toEqual({ success: true });
  expect(send).toHaveBeenCalledOnce();
  expect(remote.run('task')).toMatchObject({ runId: run.runId, status: DshRemoteTurnStatus.Failed });
  expect(callOps).toHaveBeenLastCalledWith(DshOpsAction.InspectRemoteTurn, {
    sessionId: 'native', requestId: 'request', confirmNotReceived: true,
  }, expect.any(AbortSignal));
});

it('restores observation of the exact running task, without dispatching it again', async () => {
  const f = fixture(); f.pendingRun();
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'running', hasActiveRun: true }));
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.runtime.restoreSessionObservation).toHaveBeenCalledTimes(1);
  expect(f.remote.run('task')?.status).toBe('running');
  f.runtime.emit('complete', 'task');
  expect(f.remote.run('task')?.status).toBe('succeeded');
});

it('requires the original writer to exit even when a lost model ACK reads back the intended value', async () => {
  const f = fixture(); f.runtime.patchSession.mockImplementationOnce(async () => {
    f.remote.put('inputFence:task', { ...f.remote.get<Record<string, unknown>>('inputFence:task'), gatewayProcessPid: 1234 });
    throw new Error('lost ACK');
  });
  await expect(f.service.patchConfiguration('task', { model: 'provider/new', thinkingLevel: 'high' })).rejects.toThrow('lost ACK');
  expect(f.remote.get('inputFence:task')).toMatchObject({ target: { model: 'provider/new', thinkingLevel: 'high' }, gatewayProcessPid: 1234 });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot());
  await expect(f.createService().reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.get('inputFence:task')).not.toBeNull();
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ gatewayProcessPid: 5678, previousWriterStopped: true }));
  await expect(f.service.reconcileSession('task')).resolves.toBe(true);
  expect(f.store.getSession('task')).toMatchObject({ modelOverride: 'provider/new', thinkingLevel: 'high' });
  expect(f.remote.inputVersion('task')).toBe('1'); expect(f.remote.get('inputFence:task')).toBeNull();
  expect(f.runtime.patchSession).toHaveBeenCalledTimes(1);
});

it('does not treat an older actual value or a new server boot in the same process as a failed patch', async () => {
  const f = fixture(); f.remote.put('inputFence:task', { operationId: 'old', target: { model: 'provider/new' }, gatewayBootId: 'old', gatewayProcessPid: 1234 });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ gatewayBootId: 'new', configuration: { modelOverride: 'provider/old', thinkingLevel: 'low' } }));
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.get('inputFence:task')).not.toBeNull();
});

it('does not attribute a historical targetless fence to a later process', async () => {
  const f = fixture(); f.remote.put('inputFence:task', { operationId: 'legacy', phase: 'model_applying' });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ gatewayProcessPid: 5678, previousWriterStopped: true }));
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.get('inputFence:task')).toEqual({ operationId: 'legacy', phase: 'model_applying' });
});

it('adopts actual configuration only after the recorded original writer has exited', async () => {
  const f = fixture(); f.remote.put('inputFence:task', { operationId: 'old', phase: 'model_applying', gatewayProcessPid: 1234,
    target: { model: 'provider/attempted' } });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ gatewayProcessPid: 5678, previousWriterStopped: true }));
  await expect(f.service.reconcileSession('task')).resolves.toBe(true);
  expect(f.runtime.querySessionRecovery).toHaveBeenLastCalledWith('task', undefined, 1234);
  expect(f.remote.get('inputFence:task')).toBeNull();
  expect(f.store.getSession('task')?.modelOverride).toBe('provider/new');
});

it('does not terminate a task still active in this process even when an old terminal is returned', async () => {
  const f = fixture(); f.pendingRun(); f.runtime.isSessionActive.mockReturnValue(true);
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'succeeded' }));
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.run('task')?.status).toBe('reconciling');
});

it('rejects a late recovery response after account switch and preserves the original state', async () => {
  const f = fixture(); f.pendingRun(); let resolve!: (s: CoworkSessionRecoverySnapshot) => void;
  f.runtime.querySessionRecovery.mockImplementation(() => new Promise(r => { resolve = r; }));
  const pending = f.service.reconcileSession('task');
  f.switchAccount({ userId: 'B', scopeKey: 'personal' }); resolve(f.snapshot({ status: 'succeeded' }));
  await expect(pending).resolves.toBe(false); expect(f.remote.run('task')?.status).toBe('reconciling');
});

it('rejects an old recovery receipt after a new run replaced the captured run', async () => {
  const f = fixture(); f.pendingRun(); let resolve!: (s: CoworkSessionRecoverySnapshot) => void;
  f.runtime.querySessionRecovery.mockImplementation(() => new Promise(r => { resolve = r; }));
  const pending = f.service.reconcileSession('task');
  f.remote.updateRun('task', 'cancelled'); f.remote.beginRun('task', 'new-run'); resolve(f.snapshot({ status: 'succeeded' }));
  await expect(pending).resolves.toBe(false); expect(f.remote.run('task')).toMatchObject({ runId: 'new-run', status: 'starting' });
});

it('bounds and deduplicates unknown recovery while new tasks and unrelated sessions remain usable', async () => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun(); let resolve!: (s: CoworkSessionRecoverySnapshot) => void;
  f.runtime.querySessionRecovery.mockImplementation(() => new Promise(r => { resolve = r; }));
  const first = f.service.reconcileSession('task'); expect(f.service.reconcileSession('task')).toBe(first);
  const send = vi.fn(async () => ({ success: true }));
  await expect(f.service.submit({ agentId: 'main' }, true, send)).resolves.toEqual({ success: true });
  await expect(f.service.submit({ sessionId: 'other' }, false, send)).resolves.toEqual({ success: true });
  await vi.advanceTimersByTimeAsync(4500); await expect(first).resolves.toBe(false);
  resolve(f.snapshot({ status: 'succeeded' })); await Promise.resolve();
  expect(f.remote.run('task')?.status).toBe('reconciling'); expect(send).toHaveBeenCalledTimes(2);
});

it('local create, continue, model update and completion need neither a registered device nor remote transport', async () => {
  const f = fixture();
  const unreachableCatalog = { resolveRuntime: vi.fn(() => { throw new Error('HTTP 503 / WS disconnected'); }) } as unknown as RemoteModelCatalog;
  f.service.configureInput({ models: unreachableCatalog, preparations: {} as never, getDeviceId: () => undefined });
  const send = vi.fn(async () => ({ success: true }));
  await expect(f.service.submit({ agentId: 'main' }, true, send)).resolves.toEqual({ success: true });
  await expect(f.service.submit({ sessionId: 'task' }, false, send)).resolves.toEqual({ success: true });
  await expect(f.service.patchConfiguration('task', { model: 'provider/new' })).resolves.toMatchObject({ modelOverride: 'provider/new' });
  f.remote.beginRun('task', 'local'); f.runtime.emit('complete', 'task');
  expect(f.remote.run('task')?.status).toBe('succeeded');
  expect(unreachableCatalog.resolveRuntime).not.toHaveBeenCalled(); expect(f.runtime.querySessionRecovery).not.toHaveBeenCalled();
});

it('pages state keys without changing the single-argument entries contract', () => {
  const f = fixture(); for (const id of ['c', 'a', 'b']) f.remote.put(`page:${id}`, id);
  expect(f.remote.entries('page:')).toHaveLength(3);
  expect(f.remote.entries('page:', '', 2).map(x => x.key)).toEqual(['page:a', 'page:b']);
  expect(f.remote.entries('page:', 'page:b', 2).map(x => x.key)).toEqual(['page:c']);
});

it('clears a new prepared configuration only when the current process proves dispatch never occurred', async () => {
  const f = fixture();
  f.runtime.patchSession.mockRejectedValueOnce(new Error('gateway unavailable before dispatch'));
  await expect(f.service.patchConfiguration('task', { model: 'provider/new' })).rejects.toThrow('gateway unavailable');
  expect(f.remote.get('inputFence:task')).toBeNull();
  expect(f.remote.entries<{ phase: string }>('inputOperation:').at(-1)?.value.phase).toBe('known_not_applied');
  const send = vi.fn(async () => ({ success: true }));
  await expect(f.service.submit({ sessionId: 'task' }, false, send)).resolves.toEqual({ success: true });
  expect(send).toHaveBeenCalledOnce();
});

it('does not reinterpret a restored prepared record as proof of non-dispatch', async () => {
  const f = fixture();
  f.remote.put('inputFence:task', { schemaVersion: 2, phase: 'prepared', operationId: 'restored', preparedProcessId: 'previous-process' });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ previousWriterStopped: true }));
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.get('inputFence:task')).not.toBeNull();
});


it('automatically recovers after slow Gateway readiness, without opening history or sending again', async () => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun(); f.setReady(false);
  f.service.recovery.gatewayReady(); await vi.advanceTimersByTimeAsync(10000);
  expect(f.runtime.querySessionRecovery).not.toHaveBeenCalled();
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'succeeded' }));
  f.setReady(true); f.service.recovery.gatewayReady(); await vi.advanceTimersByTimeAsync(0);
  expect(f.remote.run('task')?.status).toBe('succeeded');
  expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
});

it('restarts an unfinished explicit stop automatically and retries a transient confirmation failure', async () => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun();
  f.service.recovery.rememberStop('task'); f.service.recovery.dispose();
  const restarted = f.createService();
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot());
  f.runtime.cancelSessionConfirmed.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  restarted.recovery.gatewayReady(); await vi.advanceTimersByTimeAsync(0);
  expect(f.remote.run('task')?.status).toBe('reconciling');
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.remote.run('task')?.status).toBe('cancelled');
  expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledTimes(2);
  expect(f.remote.get('pendingRunStop:task')).toBeNull();
});

it('ordinary reconnection restores a live run without cancelling or replaying it', async () => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun();
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'running', hasActiveRun: true }));
  f.service.recovery.gatewayReady(); f.service.recovery.gatewayReady();
  await vi.advanceTimersByTimeAsync(30000);
  expect(f.remote.run('task')?.status).toBe('running');
  expect(f.runtime.restoreSessionObservation).toHaveBeenCalledTimes(1);
  expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
});

it('keeps retry attempts bounded and allows a later readiness event to retry again', async () => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun();
  f.service.recovery.gatewayReady(); await vi.advanceTimersByTimeAsync(60000);
  expect(f.runtime.querySessionRecovery).toHaveBeenCalledTimes(4);
  expect(f.remote.run('task')?.status).toBe('reconciling');
  f.service.recovery.gatewayReady(); await vi.advanceTimersByTimeAsync(0);
  expect(f.runtime.querySessionRecovery).toHaveBeenCalledTimes(5);
});

it.each([true, false])('releases only the original failed run after an overflow fork (recorded=%s)', async recorded => {
  const f = fixture();
  f.pendingRun();
  const old = 'session-before', fork = 'session-after';
  let native = old;
  f.remote.put('gatewayRun:task', { runId: 'request', remoteRunId: 'original-run', sessionKey: old, gatewayBootId: DSH_REMOTE_BINDING_VERSION });
  const callOps = vi.fn(async (_action: string, payload: { overflowRollbackSession?: string }) => ({
    status: 'failed', hasActiveRun: false, overflowRollbackSession: payload.overflowRollbackSession,
  }));
  const apply = vi.fn();
  const proof = new DshRemoteTurnEvidence(() => ({ remote: f.remote, getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + native }),
    runSessionTransaction: operation => f.remote.transaction(operation) }), () => ({ callOps }) as unknown as DshTypertClient, apply);
  if (recorded) proof.recordRollback('task', old, fork, 'request');
  native = fork;
  expect(proof.binding('task', 'request')).toBeNull();
  expect(await proof.cancel('task', 1, 'request')).toBe(false);
  expect(await proof.query('task', 'wrong-request')).toBeNull();
  expect(callOps).not.toHaveBeenCalled();
  if (!recorded) {
    // A host predating rollback verification may ignore the extra RPC field.
    callOps.mockResolvedValueOnce({ status: 'failed', hasActiveRun: false, overflowRollbackSession: undefined });
    expect(await proof.query('task', 'request')).toBeNull();
  }
  const result = await proof.query('task', 'request', () => {});
  expect(result).toMatchObject({ status: 'failed', sessionKey: old, runId: 'request' });
  expect(proof.isRollbackSource(old)).toBe(true);
  expect(await proof.query('task', 'request', () => {})).toEqual(result);
  expect(callOps).toHaveBeenLastCalledWith(DshOpsAction.InspectRemoteTurn, { sessionId: old, requestId: 'request' }, expect.anything());
  expect(apply).not.toHaveBeenCalled();
  native = 'session-unrelated';
  expect(await proof.query('task', 'request')).toBeNull();
});

it('deduplicates concurrent stop requests and preserves natural completion', async () => {
  const f = fixture(); f.pendingRun();
  const response = Promise.withResolvers<boolean>(); f.runtime.cancelSessionConfirmed.mockReturnValue(response.promise);
  const first = f.service.recovery.requestStop('task');
  const second = f.service.recovery.requestStop('task');
  expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledTimes(1);
  f.runtime.emit('complete', 'task'); response.resolve(true);
  await Promise.all([first, second]);
  expect(f.remote.run('task')?.status).toBe('succeeded');
});

it.each(['account', 'target', 'run'])('rejects a stop result after changing %s', async change => {
  const f = fixture(); f.pendingRun();
  const response = Promise.withResolvers<boolean>(); f.runtime.cancelSessionConfirmed.mockReturnValue(response.promise);
  const stopping = f.service.recovery.requestStop('task');
  if (change === 'account') f.switchAccount({ userId: 'B', scopeKey: 'personal' });
  else if (change === 'target') f.setTarget('other');
  else { f.remote.updateRun('task', 'succeeded'); f.remote.beginRun('task', 'new-run'); }
  response.resolve(true); await expect(stopping).resolves.toBe(false);
  expect(f.remote.run('task')?.status).toBe(change === 'run' ? 'starting' : 'reconciling');
});

it.each(['account', 'target', 'deletion'])('never sends a native cancel when %s changes during the read-only inspection', async change => {
  const f = fixture();
  f.setReady(false);
  f.pendingRun();
  f.remote.put('gatewayRun:task', { runId: 'request', remoteRunId: 'original-run', sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION });
  const inspected = Promise.withResolvers<{ status: string; turn: number }>();
  const callOps = vi.fn(() => inspected.promise);
  const evidence = new DshRemoteTurnEvidence(() => ({ remote: f.remote,
    getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' }),
    runSessionTransaction: operation => f.remote.transaction(operation) }), () => ({ callOps }) as unknown as DshTypertClient);
  f.runtime.cancelSessionConfirmed.mockImplementation((id, timeout, check) => evidence.cancel(id, timeout, undefined, check));
  const stopping = f.service.recovery.requestStop('task');
  expect(callOps).toHaveBeenCalledExactlyOnceWith(DshOpsAction.InspectRemoteTurn,
    { sessionId: 'native', requestId: 'request' }, expect.anything());
  if (change === 'account') f.switchAccount(owner); // The same account can sign out and sign back in.
  else if (change === 'target') f.setTarget('other');
  else f.remote.advanceDeletionGuard('task');
  inspected.resolve({ status: 'running', turn: 1 });
  await expect(stopping).resolves.toBe(false);
  expect(callOps).toHaveBeenCalledOnce();
  expect(f.remote.run('task')?.status).toBe('reconciling');
});

it('does not resume a stop intent from another service environment', async () => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun(); f.service.recovery.rememberStop('task');
  f.setTarget('other'); f.service.recovery.gatewayReady(); await vi.advanceTimersByTimeAsync(0);
  expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
});

it('rechecks a cancelling run when a stop receipt arrives after its deadline', async () => {
  vi.useFakeTimers();
  const f = fixture(); f.pendingRun();
  f.remote.updateRun('task', RemoteRunStatus.Cancelling);
  const response = Promise.withResolvers<boolean>();
  f.runtime.cancelSessionConfirmed.mockReturnValue(response.promise);
  const stopping = f.service.recovery.requestStop('task', 100);
  await vi.advanceTimersByTimeAsync(101);
  response.resolve(true);
  expect(await stopping).toBe(false);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(f.remote.get('pendingRunStop:task')).toMatchObject({ runId: 'original-run' });
});

it('bounds quit confirmation and retains intent for next startup without letting late results mutate state', async () => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun(); f.service.recovery.rememberStop('task');
  f.service.recovery.dispose(); const response = Promise.withResolvers<boolean>();
  f.runtime.cancelSessionConfirmed.mockReturnValue(response.promise);
  const quit = f.service.recovery.finishShutdown(['task'], 3000);
  await vi.advanceTimersByTimeAsync(3000); await quit;
  expect(f.remote.get('pendingRunStop:task')).toMatchObject({ runId: 'original-run' });
  await vi.advanceTimersByTimeAsync(1); response.resolve(true); await Promise.resolve(); await Promise.resolve();
  expect(f.remote.run('task')?.status).toBe('reconciling');
  f.service.dispose();
  expect(vi.getTimerCount()).toBe(0);
});


it.each([{}, { owner: {} }, { owner: null }, { owner, targetId: 123 }])('ignores incomplete persisted stop intent %j', async fields => {
  vi.useFakeTimers(); const f = fixture(); f.pendingRun();
  f.remote.put('pendingRunStop:task', { runId: 'original-run', ...fields });
  f.service.recovery.gatewayReady(); await vi.advanceTimersByTimeAsync(60000);
  expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
  expect(f.remote.run('task')?.status).toBe('reconciling');
});

it('yields between history pages and still reaches the pending stop', async () => {
  const f = fixture(); f.pendingRun(); f.service.recovery.rememberStop('task');
  for (let index = 0; index < 70; index++) {
    f.remote.put(`run:history-${index}`, { runId: `old-${index}`, status: 'succeeded' });
  }
  const scan = f.remote.scanEntries.bind(f.remote);
  let yielded = false, pages = 0;
  const subsequentPageYields: boolean[] = [];
  const spy = vi.spyOn(f.remote, 'scanEntries').mockImplementation((...args) => {
    if (args[0] === 'run:') {
      if (++pages === 1) setImmediate(() => { yielded = true; });
      else subsequentPageYields.push(yielded);
    }
    return scan(...args);
  });
  try {
    f.service.recovery.gatewayReady();
    await vi.waitFor(() => expect(f.remote.run('task')?.status).toBe('cancelled'));
    expect(pages).toBeGreaterThan(1);
    expect(subsequentPageYields.every(Boolean)).toBe(true);
    expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledTimes(1);
  } finally { spy.mockRestore(); }
});

it('keeps a lost desktop model operation fenced across restart until its original Host receipt is available', async () => {
  const f = fixture();
  const proof = { nativeId: 'native', targetHash: 'a'.repeat(64) };
  let actualOperation = '';
  let canReadReceipt = false;
  const queryModelOperation = vi.fn(async (_id: string, operation: string, evidence: CoworkModelOperationProof) =>
    canReadReceipt && operation === actualOperation && evidence.targetHash === proof.targetHash && evidence.nativeId === proof.nativeId);
  Object.assign(f.runtime, {
    queryModelOperation,
    patchRemoteSession: async (_id: string, _patch: unknown, before: (evidence: CoworkModelOperationProof) => void, operation: string) => {
      before(proof); actualOperation = operation; throw new Error('lost model response');
    },
  });
  await expect(f.service.patchConfiguration('task', { model: 'provider/new', thinkingLevel: 'high' })).rejects.toThrow('lost model response');
  expect(f.remote.get('inputFence:task')).toMatchObject({ operationId: actualOperation, proof, phase: 'dispatched' });
  const restarted = f.createService();
  await expect(restarted.reconcileSession('task')).resolves.toBe(false);
  expect(f.store.getSession('task')?.modelOverride).toBe('provider/old');
  canReadReceipt = true;
  await expect(restarted.reconcileSession('task')).resolves.toBe(true);
  expect(f.store.getSession('task')).toMatchObject({ modelOverride: 'provider/new', thinkingLevel: 'high' });
  expect(f.remote.get('inputFence:task')).toBeNull();
  expect(f.runtime.querySessionRecovery).not.toHaveBeenCalled();
});

it.each([false, true])('clears an implicit effort rejected by the selected model (lost receipt=%s)', async lost => {
  const f = fixture();
  const proof = { nativeId: 'native', targetHash: 'c'.repeat(64) };
  Object.assign(f.runtime, {
    queryModelOperation: async () => ({ matched: true, reasoningFallback: true }),
    patchRemoteSession: async (_id: string, _patch: unknown, before: (evidence: CoworkModelOperationProof) => void) => {
      before(proof);
      if (lost) throw new Error('reply lost');
      return { modelOverride: 'provider/new', thinkingLevel: '' };
    },
  });
  const change = f.service.patchConfiguration('task', { model: 'provider/new' });
  if (lost) {
    await expect(change).rejects.toThrow('reply lost');
    await expect(f.createService().reconcileSession('task')).resolves.toBe(true);
  } else await change;
  expect(f.store.getSession('task')).toMatchObject({ modelOverride: 'provider/new', thinkingLevel: '' });
  expect(f.remote.get('inputFence:task')).toBeNull();
});

it('requires a previous desktop process and exclusive journal evidence to release a missing model operation', async () => {
  const f = fixture();
  const proof = { nativeId: 'native', targetHash: 'a'.repeat(64) };
  const inspect = vi.fn<NonNullable<CoworkRuntime['queryModelOperation']>>(async (_id, _operation, _proof, confirm) =>
    confirm ? RemoteInputOperationPhase.KnownNotApplied : false);
  Object.assign(f.runtime, {
    queryModelOperation: inspect,
    patchRemoteSession: async (_id: string, _patch: unknown, before: (evidence: CoworkModelOperationProof) => void) => {
      before(proof);
      throw new Error('session controller unavailable');
    },
  });
  await expect(f.service.patchConfiguration('task', { model: 'provider/new' })).rejects.toThrow('session controller unavailable');
  expect(await f.service.reconcileSession('task')).toBe(false);
  const prior = { ...f.remote.get<Record<string, unknown>>('inputFence:task'), preparedProcessId: 'previous-process' };
  f.remote.put('inputFence:task', { ...prior, syncTargetId: 'remote' });
  expect(await f.service.reconcileSession('task')).toBe(false);
  f.remote.put('inputFence:task', prior);
  f.remote.beginRun('task', 'old-run');
  f.remote.prepareLocalDispatch('task');
  expect(f.remote.settleUndispatchedRun('task', 'old-run')).toBe(true);
  const dispatch = vi.fn(async () => ({ success: true }));
  expect(await f.createService().submit({ sessionId: 'task' }, false, dispatch)).toEqual({ success: true });
  expect(dispatch).toHaveBeenCalledOnce();
  expect(f.store.getSession('task')?.modelOverride).toBe('provider/old');
  expect(f.remote.get('inputFence:task')).toBeNull();
});

it('settles only the original model refusal without changing the previous selection', async () => {
  const f = fixture();
  const proof: CoworkModelOperationProof = { nativeId: 'native', targetHash: 'b'.repeat(64) };
  const previous = f.store.getSession('task')?.modelOverride;
  let operationId = '';
  Object.assign(f.runtime, {
    queryModelOperation: async () => RemoteInputOperationPhase.KnownNotApplied,
    patchRemoteSession: async (_id: string, _patch: unknown, before: (evidence: CoworkModelOperationProof) => void, operation: string) => {
      before(proof); operationId = operation; throw new Error('reply lost');
    },
  });
  await expect(f.service.patchConfiguration('task', { model: 'provider/new' })).rejects.toThrow('reply lost');
  await expect(f.createService().reconcileSession('task')).resolves.toBe(true);
  expect(f.store.getSession('task')?.modelOverride).toBe(previous);
  expect(f.remote.get(`inputOperation:${operationId}`)).toEqual({ phase: RemoteInputOperationPhase.KnownNotApplied });
  expect(f.remote.get('inputFence:task')).toBeNull();
});

it('admits a new desktop message only after reading the repaired terminal for the original request', async () => {
  const f = fixture();
  f.pendingRun();
  f.remote.put('gatewayRun:task', { runId: 'request', remoteRunId: 'original-run', sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION });
  const callOps = vi.fn().mockResolvedValueOnce({ status: 'unknown', mayRepairInterruptedTurn: true })
    .mockResolvedValueOnce(true).mockResolvedValueOnce({ status: 'interrupted', hasActiveRun: false });
  const evidence = new DshRemoteTurnEvidence(() => ({ remote: f.remote,
    getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' }),
    runSessionTransaction: operation => f.remote.transaction(operation) }), () => ({ callOps }) as unknown as DshTypertClient);
  Object.assign(f.runtime, { querySessionRecovery: (id: string, request: string, _pid: number, check: () => void) =>
    evidence.query(id, request, check, true) });
  const dispatch = vi.fn(async () => ({ success: true }));
  expect(await f.service.submit({ sessionId: 'task' }, false, dispatch)).toEqual({ success: true });
  expect(callOps.mock.calls.map(([action]) => action)).toEqual([
    DshOpsAction.InspectRemoteTurn, DshOpsAction.RepairInterruptedRemoteTurn, DshOpsAction.InspectRemoteTurn,
  ]);
  expect(f.remote.run('task')?.status).toBe('interrupted');
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it('releases a retired legacy local inputFence on DSH when no run is pending, while preserving remote or active barriers', async () => {
  const f = fixture();
  Object.assign(f.runtime, { queryModelOperation: vi.fn(async () => false) });
  f.runtime.querySessionRecovery.mockResolvedValue(null);

  // Retired OpenClaw local model-switch fence with no pending run -> released on DSH
  f.remote.put('inputFence:task', { operationId: 'legacy-local', phase: 'model_applying', gatewayBootId: 'old-openclaw-uuid', gatewayProcessPid: 9999 });
  const dispatch = vi.fn(async () => ({ success: true }));
  await expect(f.service.submit({ sessionId: 'task' }, false, dispatch)).resolves.toEqual({ success: true });
  expect(f.remote.get('inputFence:task')).toBeNull();
  expect(f.remote.get('inputOperation:legacy-local')).toMatchObject({ phase: 'reconciled' });
  expect(f.onRecovered).toHaveBeenCalledWith('task');
  expect(dispatch).toHaveBeenCalledTimes(1);

  // Remote-origin legacy inputFence (has syncTargetId) -> still blocked conservatively
  f.remote.put('inputFence:task', { operationId: 'legacy-remote', phase: 'dispatched', gatewayBootId: 'old-openclaw-uuid', syncTargetId: 'target-1' });
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.get('inputFence:task')).not.toBeNull();

  // Legacy local inputFence paired with a reconciling run -> still blocked conservatively
  f.remote.put('inputFence:task', { operationId: 'legacy-with-run', phase: 'model_applying', gatewayBootId: 'old-openclaw-uuid' });
  f.pendingRun();
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.get('inputFence:task')).not.toBeNull();
});

it('releases retired legacy local inputFence entries automatically during startup recovery', async () => {
  vi.useFakeTimers();
  const f = fixture();
  Object.assign(f.runtime, { queryModelOperation: vi.fn(async () => false) });
  f.runtime.querySessionRecovery.mockResolvedValue(null);
  f.remote.put('inputFence:task', { operationId: 'legacy-startup', phase: 'model_applying', gatewayBootId: 'old-openclaw-uuid', gatewayProcessPid: 9999 });

  f.service.recovery.gatewayReady();
  await vi.advanceTimersByTimeAsync(0);

  expect(f.remote.get('inputFence:task')).toBeNull();
  expect(f.remote.get('inputOperation:legacy-startup')).toMatchObject({ phase: 'reconciled' });
  expect(f.onRecovered).toHaveBeenCalledWith('task');
});

it('retries the remaining legacy input fence after its run settles during the same startup scan', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.pendingRun();
  Object.assign(f.runtime, { queryModelOperation: vi.fn(async () => false) });
  f.remote.put('inputFence:task', { operationId: 'legacy', phase: 'model_applying', gatewayBootId: 'old-boot' });
  f.runtime.querySessionRecovery.mockResolvedValueOnce(f.snapshot({ status: 'succeeded' })).mockResolvedValue(null);
  f.service.recovery.gatewayReady();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.remote.run('task')?.status).toBe('succeeded');
  expect(f.remote.get('inputFence:task')).not.toBeNull();
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.remote.get('inputFence:task')).toBeNull();
  expect(f.remote.get('inputOperation:legacy')).toMatchObject({ phase: 'reconciled' });
});

it('recovers visible anonymous reconciling sessions while signed in without touching foreign sessions', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.remote.transaction(() => {
    f.db.prepare("INSERT INTO cowork_sessions VALUES('anon', 'Anon Task', 1, 1, 'idle', 'main', 'provider/old', 'low')").run();
    f.db.prepare("INSERT INTO cowork_sessions VALUES('foreign', 'Foreign Task', 1, 1, 'idle', 'main', 'provider/old', 'low')").run();
    f.remote.assignNew('foreign', { userId: 'B', scopeKey: 'personal' }, 'local_create');
    f.remote.beginRun('anon', 'anon-run');
    f.remote.put('gatewayRun:anon', { runId: 'gw-anon', remoteRunId: 'anon-run', sessionKey: 'native-anon', gatewayBootId: DSH_REMOTE_BINDING_VERSION });
    f.remote.updateRun('anon', RemoteRunStatus.Reconciling);
    f.remote.beginRun('foreign', 'foreign-run');
    f.remote.put('gatewayRun:foreign', { runId: 'gw-foreign', remoteRunId: 'foreign-run', sessionKey: 'native-foreign', gatewayBootId: DSH_REMOTE_BINDING_VERSION });
    f.remote.updateRun('foreign', RemoteRunStatus.Reconciling);
  });
  f.runtime.querySessionRecovery.mockImplementation(async (sessionId: string) => (
    sessionId === 'anon'
      ? f.snapshot({ runId: 'gw-anon', sessionKey: 'native-anon', gatewayBootId: DSH_REMOTE_BINDING_VERSION, status: 'succeeded', hasActiveRun: false })
      : null
  ));

  f.service.recovery.gatewayReady();
  await vi.advanceTimersByTimeAsync(0);

  expect(f.remote.run('anon')?.status).toBe(RemoteRunStatus.Succeeded);
  expect(f.remote.run('foreign')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(f.runtime.querySessionRecovery).not.toHaveBeenCalledWith('foreign', expect.anything(), expect.anything(), expect.anything());
});

it('stops startup retry loops after one attempt when a reconciling run is explicitly bound to retired OpenClaw', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.pendingRun();
  f.remote.put('gatewayRun:task', {
    runId: 'gateway-run',
    remoteRunId: 'original-run',
    sessionKey: 'agent:main:lobsterai:task',
    gatewayBootId: 'openclaw-retired-boot-uuid',
  });
  f.runtime.querySessionRecovery.mockResolvedValue(null);

  f.service.recovery.gatewayReady();
  await vi.advanceTimersByTimeAsync(60000);

  expect(f.runtime.querySessionRecovery).toHaveBeenCalledTimes(1);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);
});

it('releases an orphaned locally active turn when recovery confirms a reconciling run is durably terminal', async () => {
  const f = fixture();
  f.pendingRun();
  let active = true;
  Object.assign(f.runtime, {
    isSessionActive: () => active,
    reconcileTerminalActiveTurn: vi.fn(async (_sid: string, gatewayRunId: string, status: string, beforeApply?: () => void) => {
      expect(gatewayRunId).toBe('gateway-run');
      expect(status).toBe('succeeded');
      beforeApply?.();
      f.store.runSessionTransaction(() => {
        f.remote.updateRun('task', 'succeeded');
        f.store.updateSession('task', { status: 'completed' }, { touchUpdatedAt: false });
      });
      active = false;
      return true;
    }),
  });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'succeeded', hasActiveRun: false }));

  await expect(f.service.reconcileSession('task')).resolves.toBe(true);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Succeeded);
  expect(f.store.getSession('task', 0)?.status).toBe('completed');
  expect(f.onRecovered).toHaveBeenCalledWith('task');
});

it('keeps a reconciling run unsettled when reconcileTerminalActiveTurn declines because another turn is active', async () => {
  const f = fixture();
  f.pendingRun();
  Object.assign(f.runtime, {
    isSessionActive: () => true,
    reconcileTerminalActiveTurn: vi.fn(async () => false),
  });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'succeeded', hasActiveRun: false }));

  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(f.onRecovered).not.toHaveBeenCalled();
});

it('does not commit terminal without transcript replay when reconcileTerminalActiveTurn releases a stalled turn after a transient replay failure', async () => {
  const f = fixture();
  f.pendingRun();
  let active = true;
  Object.assign(f.runtime, {
    isSessionActive: () => active,
    reconcileTerminalActiveTurn: vi.fn(async () => {
      active = false;
      return false;
    }),
  });
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'succeeded', hasActiveRun: false }));

  // First pass aborted the wedged live stream and returned false -> must NOT commit succeeded yet.
  await expect(f.service.reconcileSession('task')).resolves.toBe(false);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);

  // Second pass sees locallyActive=false -> runs full recovery and settles cleanly.
  await expect(f.service.reconcileSession('task')).resolves.toBe(true);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Succeeded);
});

it('Tier 1 settles a prior-boot undispatched desktop reservation without needing a host idle query', async () => {
  const f = fixture();
  f.store.updateSession('task', { status: 'running' });
  const run = f.remote.beginRun('task', 'prepared-run');
  f.remote.prepareLocalDispatch('task', { prompt: 'hello' });
  // Simulate crash before beforeDispatch followed by process restart (new RemoteStore bootId).
  const restartedRemote = new RemoteStore(f.db);
  expect(restartedRemote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(restartedRemote.get('gatewayRun:task')).toBeNull();

  const querySessionIdle = vi.fn(async () => ({ idle: true, reason: DshSessionIdleReason.JournalIdle }));
  Object.assign(f.runtime, { querySessionIdle });
  const restartedStore = {
    ...f.store,
    remote: restartedRemote,
    runSessionTransaction: <T>(operation: () => T) => restartedRemote.transaction(operation),
    updateSession: (id: string, patch: Record<string, unknown>) => {
      restartedRemote.transaction(() => {
        for (const [key, column] of [['modelOverride', 'model_override'], ['thinkingLevel', 'thinking_level'], ['status', 'status']]) {
          if (patch[key] !== undefined) f.db.prepare(`UPDATE cowork_sessions SET ${column}=? WHERE id=?`).run(patch[key], id);
        }
      });
    },
  } as unknown as CoworkStore;
  const restartedService = new SessionCommandService(restartedStore, f.runtime as unknown as CoworkRuntime, () => owner, {
    onRecovered: f.onRecovered,
  });

  const send = vi.fn(async () => ({ success: true }));
  await expect(restartedService.submit({ sessionId: 'task' }, false, send)).resolves.toEqual({ success: true });
  expect(restartedRemote.run('task')).toMatchObject({ runId: run.runId, status: RemoteRunStatus.Interrupted });
  expect(f.store.getSession('task')?.status).toBe('idle');
  expect(querySessionIdle).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  expect(f.onRecovered).toHaveBeenCalledWith('task');
  restartedService.recovery.dispose();
});

it('Tier 2 settles an unbound desktop reconciling run (#3358 state) once the host proves the session idle', async () => {
  const f = fixture();
  const run = f.remote.beginRun('task', 'unbound-run');
  f.remote.prepareLocalDispatch('task', { prompt: 'follow up' });
  f.remote.markExecutionDispatch('task', run.runId);
  f.remote.updateRun('task', RemoteRunStatus.Running);
  f.remote.updateRun('task', RemoteRunStatus.Reconciling);
  expect(f.remote.run('task')).toMatchObject({ status: RemoteRunStatus.Reconciling, statusVersion: '3' });
  expect(f.remote.get('gatewayRun:task')).toBeNull();

  const querySessionIdle = vi.fn(async () => ({
    idle: true,
    reason: DshSessionIdleReason.JournalIdle,
    lastTurnEndAt: 1_700_000_000_000,
  }));
  Object.assign(f.runtime, { querySessionIdle });
  f.runtime.querySessionRecovery.mockResolvedValue(null);

  const send = vi.fn(async () => ({ success: true }));
  await expect(f.service.submit({ sessionId: 'task' }, false, send)).resolves.toEqual({ success: true });
  expect(querySessionIdle).toHaveBeenCalledWith('task', { allowOrphanedOpenTurn: false }, expect.any(Function));
  expect(f.remote.run('task')).toMatchObject({ runId: run.runId, status: RemoteRunStatus.Interrupted });
  expect(f.store.getSession('task')?.status).toBe('idle');
  expect(send).toHaveBeenCalledTimes(1);
  expect(f.onRecovered).toHaveBeenCalledWith('task');
});

it('Tier 2 preserves fail-closed barriers for mobile commands, non-idle hosts, input fences, retired OpenClaw bindings, and account switches', async () => {
  // 1. Mobile command with missing gatewayRun -> never calls querySessionIdle.
  const fMobile = fixture();
  fMobile.remote.beginRun('task', 'mobile-unbound', 'mobile-cmd-1');
  fMobile.remote.updateRun('task', RemoteRunStatus.Reconciling);
  const idleMobile = vi.fn(async () => ({ idle: true, reason: DshSessionIdleReason.JournalIdle }));
  Object.assign(fMobile.runtime, { querySessionIdle: idleMobile });
  await expect(fMobile.service.reconcileSession('task')).resolves.toBe(false);
  expect(idleMobile).not.toHaveBeenCalled();
  expect(fMobile.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);

  // 2. Desktop unbound run where host reports not idle -> stays reconciling.
  const fBusy = fixture();
  fBusy.remote.beginRun('task', 'desktop-busy');
  fBusy.remote.updateRun('task', RemoteRunStatus.Reconciling);
  const idleBusy = vi.fn(async () => ({ idle: false, reason: DshSessionIdleReason.AgentActive }));
  Object.assign(fBusy.runtime, { querySessionIdle: idleBusy });
  await expect(fBusy.service.reconcileSession('task')).resolves.toBe(false);
  expect(idleBusy).toHaveBeenCalledTimes(1);
  expect(fBusy.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);

  // 3. Retired OpenClaw binding -> never calls querySessionIdle.
  const fLegacy = fixture();
  fLegacy.remote.beginRun('task', 'openclaw-run');
  fLegacy.remote.put('gatewayRun:task', {
    runId: 'gw-old',
    remoteRunId: 'openclaw-run',
    sessionKey: 'agent:main:lobsterai:task',
    gatewayBootId: 'openclaw-uuid-123',
  });
  fLegacy.remote.updateRun('task', RemoteRunStatus.Reconciling);
  const idleLegacy = vi.fn(async () => ({ idle: true, reason: DshSessionIdleReason.JournalIdle }));
  Object.assign(fLegacy.runtime, { querySessionIdle: idleLegacy });
  await expect(fLegacy.service.reconcileSession('task')).resolves.toBe(false);
  expect(idleLegacy).not.toHaveBeenCalled();
  expect(fLegacy.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);

  // 4. Account switch mid-idle-query -> discards result and keeps reconciling.
  const fSwitch = fixture();
  fSwitch.remote.beginRun('task', 'switch-run');
  fSwitch.remote.updateRun('task', RemoteRunStatus.Reconciling);
  let resolveIdle!: (v: { idle: boolean; reason: typeof DshSessionIdleReason.JournalIdle }) => void;
  Object.assign(fSwitch.runtime, {
    querySessionIdle: vi.fn(() => new Promise(resolve => { resolveIdle = resolve; })),
  });
  const pending = fSwitch.service.reconcileSession('task');
  await vi.waitFor(() => expect(resolveIdle).toBeTypeOf('function'));
  fSwitch.switchAccount({ userId: 'B', scopeKey: 'personal' });
  resolveIdle({ idle: true, reason: DshSessionIdleReason.JournalIdle });
  await expect(pending).resolves.toBe(false);
  expect(fSwitch.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);
});

it('distinguishes a failed turn with pending work from model configuration recovery and reports only counts', async () => {
  const f = fixture();
  f.pendingRun();
  const activity = { nextStep: 2, nextTurn: 1, children: 0, linkedSteps: 0 };
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'failed', hasActiveRun: true, activity }));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const send = vi.fn();
    const blocked = await f.service.submit({ sessionId: 'task' }, false, send);
    expect(blocked.recoveryRequired).toBe(true);
    expect(blocked.error).toMatch(/待处理|pending/i);
    expect(blocked.error).not.toMatch(/模型|model/i);
    expect(send).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('[SessionCommand] Blocked by pending recovery',
      expect.objectContaining({ snapshotHasActiveRun: true, snapshotStatus: 'failed', snapshotActivity: activity }));
  } finally { warn.mockRestore(); }
});

it('forwards unknownReason diagnostics through DshRemoteTurnEvidence into blocked recovery warnings and clears them on settlement', async () => {
  const f = fixture();
  const run = f.remote.beginRun('task', 'diag-run');
  f.remote.put('gatewayRun:task', {
    runId: 'req-diag',
    remoteRunId: run.runId,
    sessionKey: 'native-diag',
    gatewayBootId: DSH_REMOTE_BINDING_VERSION,
  });
  f.remote.updateRun('task', RemoteRunStatus.Reconciling);

  const callOps = vi.fn()
    .mockResolvedValueOnce({
      status: DshRemoteTurnStatus.Unknown,
      hasActiveRun: false,
      unknownReason: DshRemoteTurnUnknownReason.ForeignInput,
      foreignSourceKinds: ['plugin:other/unattested', 'plugin:other/extra'],
    })
    .mockResolvedValueOnce({
      status: DshRemoteTurnStatus.Succeeded,
      hasActiveRun: false,
      unknownReason: DshRemoteTurnUnknownReason.ForeignInput,
      foreignSourceKinds: ['plugin:other/should-be-omitted'],
    });

  const evidence = new DshRemoteTurnEvidence(
    () => ({
      remote: f.remote,
      getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + 'native-diag' }),
      runSessionTransaction: operation => f.remote.transaction(operation),
    }),
    () => ({ callOps }) as unknown as DshTypertClient,
  );
  f.runtime.querySessionRecovery.mockImplementation(() => evidence.query('task', 'req-diag', () => {}));

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const blocked = await f.service.submit({ sessionId: 'task' }, false, async () => ({ success: true }));
    expect(blocked).toMatchObject({ recoveryRequired: true });
    expect(warnSpy).toHaveBeenCalledWith(
      '[SessionCommand] Blocked by pending recovery',
      expect.objectContaining({
        sessionId: 'task',
        action: 'submit',
        runId: 'diag-run',
        snapshotStatus: DshRemoteTurnStatus.Unknown,
        snapshotUnknownReason: DshRemoteTurnUnknownReason.ForeignInput,
        snapshotForeignSourceKinds: ['plugin:other/unattested', 'plugin:other/extra'],
      }),
    );

    // Settled snapshot omits unknownReason/foreignSourceKinds and clears cached diagnostics.
    const nextSend = vi.fn(async () => ({ success: true }));
    await expect(f.service.submit({ sessionId: 'task' }, false, nextSend)).resolves.toEqual({ success: true });
    expect(nextSend).toHaveBeenCalledTimes(1);

    // A later unrelated reconciling block without a snapshot must not log stale diagnostics.
    warnSpy.mockClear();
    f.remote.beginRun('task', 'next-run');
    f.remote.updateRun('task', RemoteRunStatus.Reconciling);
    f.runtime.querySessionRecovery.mockResolvedValueOnce(null);
    await expect(f.service.submit({ sessionId: 'task' }, false, async () => ({ success: true })))
      .resolves.toMatchObject({ recoveryRequired: true });
    expect(warnSpy).toHaveBeenCalledWith(
      '[SessionCommand] Blocked by pending recovery',
      expect.objectContaining({
        sessionId: 'task',
        runId: 'next-run',
        snapshotStatus: null,
        snapshotUnknownReason: null,
        snapshotForeignSourceKinds: null,
      }),
    );
  } finally {
    warnSpy.mockRestore();
  }
});

it('bounds rapid running-reconciling observation loss loops until a real gateway readiness event arrives', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.pendingRun();
  f.runtime.querySessionRecovery.mockResolvedValue(f.snapshot({ status: 'running', hasActiveRun: true }));
  // Simulate an observation stream that opens and immediately loses connectivity on every attempt.
  f.runtime.restoreSessionObservation.mockImplementation(async (sessionId: string) => {
    setTimeout(() => {
      f.runtime.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, sessionId, 'gateway-run');
    }, 50);
    return true;
  });

  f.runtime.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, 'task', 'gateway-run');
  await vi.advanceTimersByTimeAsync(180_000);

  // Backoff stops after the 6 bounded attempts instead of oscillating 180 times in 3 minutes.
  expect(f.runtime.restoreSessionObservation).toHaveBeenCalledTimes(6);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Reconciling);

  // A genuine gatewayReady resets flap backoff and restores observation cleanly.
  f.runtime.restoreSessionObservation.mockResolvedValue(true);
  f.service.recovery.gatewayReady();
  await vi.advanceTimersByTimeAsync(100);
  expect(f.runtime.restoreSessionObservation).toHaveBeenCalledTimes(7);
  expect(f.remote.run('task')?.status).toBe(RemoteRunStatus.Running);
});

it('settles an orphaned running task whose gateway binding is gone and releases its stale turn', () => {
  vi.useFakeTimers();
  const f = fixture();
  const run = f.remote.beginRun('task');
  f.remote.prepareLocalDispatch('task');
  f.remote.updateRun('task', 'running');
  // Aged past the live stall threshold with no gatewayRun binding for this run.
  f.remote.put('run:task', { ...f.remote.run('task')!, startedAt: new Date(Date.now() - 61 * 60_000).toISOString() });
  vi.advanceTimersByTime(5 * 60_000);
  expect(f.remote.run('task')).toMatchObject({ runId: run.runId, status: 'failed' });
  expect(f.runtime.stopSession).toHaveBeenCalledWith('task');
  expect(f.runtime.stopSession).toHaveBeenCalledTimes(1);
});

it('keeps an aged task alive while its gatewayRun binding still matches the current run', () => {
  vi.useFakeTimers();
  const f = fixture();
  const run = f.remote.beginRun('task');
  f.remote.prepareLocalDispatch('task');
  f.remote.updateRun('task', 'running');
  f.remote.put('gatewayRun:task', { runId: 'gateway-1', remoteRunId: run.runId, sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION });
  f.remote.put('run:task', { ...f.remote.run('task')!, startedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString() });
  vi.advanceTimersByTime(5 * 60_000);
  expect(f.remote.run('task')?.status).toBe('running');
  expect(f.runtime.stopSession).not.toHaveBeenCalled();
});

it('waits out the stall threshold before treating a missing gateway binding as orphaned', () => {
  vi.useFakeTimers();
  const f = fixture();
  f.remote.beginRun('task');
  f.remote.prepareLocalDispatch('task');
  f.remote.updateRun('task', 'running');
  f.remote.put('run:task', { ...f.remote.run('task')!, startedAt: new Date(Date.now() - 50 * 60_000).toISOString() });
  vi.advanceTimersByTime(5 * 60_000);
  expect(f.remote.run('task')?.status).toBe('running');
  expect(f.runtime.stopSession).not.toHaveBeenCalled();
});

it('settles an aged reconciling task after the shorter reconcile stall threshold', () => {
  vi.useFakeTimers();
  const f = fixture();
  f.remote.beginRun('task');
  f.remote.prepareLocalDispatch('task');
  f.remote.updateRun('task', 'reconciling');
  f.remote.put('run:task', { ...f.remote.run('task')!, startedAt: new Date(Date.now() - 31 * 60_000).toISOString() });
  vi.advanceTimersByTime(5 * 60_000);
  expect(f.remote.run('task')?.status).toBe('failed');
  expect(f.runtime.stopSession).toHaveBeenCalledWith('task');
});
