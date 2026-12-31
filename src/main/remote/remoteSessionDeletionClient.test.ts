import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, DshRemoteTurnUnknownReason } from '../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../shared/remote/constants';
import { type DeletionClaim, type DeletionReceipt,RemoteDeletion } from '../../shared/remote/deletions';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { RemoteSyncTarget } from '../../shared/remote/syncTarget';
import type { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { canConfirmIdleChildren, canWithdrawReturnedInput } from '../libs/dsh/dshDesktopChildRecovery';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from '../libs/dsh/dshRemoteTurnEvidence';
import type { DshTypertClient } from '../libs/dsh/dshTypertClient';
import { payloadHash } from './canonical';
import { migrateRemoteEnvironment } from './remoteEnvironmentMigration';
import { recordRemoteSessionDeletion, RemoteLocalGc } from './remoteLocalGc';
import { RemoteSessionDeletionClient } from './remoteSessionDeletionClient';
import { RemoteStore } from './remoteStore';
import { RemoteSyncTargetStore } from './remoteSyncTargetStore';
import { SessionDeletionService } from './sessionDeletionService';

const databases: Database.Database[] = [];
const owner = { userId: '7', scopeKey: 'personal' };
const environment = 'https://test.example.com';
const customEnvironment = 'https://custom-gateway.example.com';
afterEach(() => { vi.useRealTimers(); for (const db of databases.splice(0)) db.close(); });
function fixture(localEnvironment = environment, serviceScope = localEnvironment) {
  const db = new Database(':memory:'); databases.push(db);
  db.exec('CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT); CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER)');
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  store.transaction(() => { db.prepare("INSERT INTO cowork_sessions VALUES ('local','title',1,1,'idle')").run(); store.assignNew('local', owner, 'local_create'); });
  db.prepare('UPDATE remote_sync SET session_id=?,device_id=?,stream_epoch=?,sync_environment=?,source_seq=90,ack_seq=84,needs_snapshot=0 WHERE local_id=?')
    .run('session', 'device', 'epoch', localEnvironment, 'local');
  store.put('run:local', { runId: 'run', status: 'succeeded', statusVersion: '1' });
  const guard = store.deletionGuard('local');
  const claim: DeletionClaim = { operation: { operationId: 'op', sessionId: 'session', deviceId: 'device', deletionVersion: '1', stateVersion: '2', state: 'processing', action: RemoteDeletion.StopAndDelete, approvedGuard: guard },
    target: { ...owner, serviceScope, deviceId: 'device', sessionId: 'session', localSessionId: 'local', streamEpoch: 'epoch' },
    claim: { claimId: 'claim', claimToken: 'token', deletionVersion: '1', leaseUntil: new Date(Date.now() + 30000).toISOString() } };
  let active = false, enabled = true, claimed = false, loseReport = false, routeEpoch = 1;
  let operation: any = claim.operation;
  const runtime = { isSessionActive: () => active, stopSession: vi.fn(), cancelSessionConfirmed: vi.fn(async () => { active = false; return true; }) } as unknown as CoworkRuntime;
  const cleanup = vi.fn();
  const core = { remote: store, runSessionTransaction: <T>(fn: () => T) => store.transaction(fn), deleteSession: (id: string) => {
    recordRemoteSessionDeletion(store, id); db.prepare('DELETE FROM cowork_sessions WHERE id=?').run(id);
  } } as unknown as CoworkStore;
  const service = new SessionDeletionService(core, runtime, cleanup, () => owner);
  const completion = (receipt: DeletionReceipt) => ({ operationId: 'op', deletionVersion: '1', proofKind: 'remote_execution', owner, serviceScope,
    ...Object.fromEntries(['localReceiptId', 'receiptDigest', 'deviceId', 'sessionId', 'localSessionId', 'streamEpoch', 'guard', 'localDeletionRevision', 'closedSourceHighWatermark'].map(key => [key, (receipt as any)[key]])),
    committedDeletionSeq: '83', completedAt: new Date().toISOString() });
  const request = vi.fn(async (path: string, method?: string, body?: any): Promise<any> => {
    if (path.endsWith('/claim')) { if (claimed) return { items: [] }; claimed = true; return { items: [claim] }; }
    if (path.endsWith('/permit')) return { permitId: 'permit', permitToken: 'permit-token', permitUntil: new Date(Date.now() + 30000).toISOString(), serverTime: new Date().toISOString(), stateVersion: '3', executionAllowed: true, connectionGeneration: '1' };
    if (path.endsWith('/reports')) {
      if (body.result.kind === RemoteDeletion.Deleted) {
        const { receiptDigest, permitToken: _permitToken, ...fact } = body.result;
        expect(receiptDigest).toBe(payloadHash(fact));
        operation = { ...operation, state: RemoteDeletion.Completed, completionReceipt: completion(body.result) };
        if (loseReport) { loseReport = false; throw new Error('Response lost'); }
      } else operation = { ...operation, stateVersion: '4', state: body.result.kind === 'needs_confirmation' ? 'needs_confirmation' : RemoteDeletion.Reconciling };
      return operation;
    }
    if (method === undefined) return operation;
    throw new Error('Unexpected request');
  });
  const deps = { store, service, runtime, context: () => ({ owner, environment: localEnvironment, deviceId: 'device', generation: '1', enabled, routeEpoch }), request, reconcileStop: vi.fn(async () => false) };
  const client = new RemoteSessionDeletionClient(deps);
  return { db, store, claim, service, runtime, cleanup, request, client, deps, core, exists: () => !!db.prepare("SELECT 1 FROM cowork_sessions WHERE id='local'").get(),
    returnToSameRoute: () => { routeEpoch += 2; },
    active: () => { active = true; store.put('run:local', { runId: 'run', status: 'running', statusVersion: '1' }); }, disable: () => { enabled = false; }, requeue: () => { claimed = false; claim.claim.claimToken = 'rotated-token'; }, lose: () => { loseReport = true; } };
}

function returnedTurn(starting = false) {
  const f = fixture();
  const id = 'local', runId = 'desktop-run', requestId = 'desktop-request', sessionKey = 'session-native';
  const { store, core, runtime } = f;
  store.beginRun(id, runId);
  store.prepareLocalDispatch(id);
  store.markExecutionDispatch(id, runId);
  store.markRunDispatched(id);
  store.put('gatewayRun:local', { runId: requestId, remoteRunId: runId, sessionKey, gatewayBootId: DSH_REMOTE_BINDING_VERSION });
  if (!starting) store.updateRun(id, RemoteRunStatus.Running);
  f.claim.operation.approvedGuard = store.deletionGuard(id);
  const finalize = vi.fn(), updateSession = vi.fn();
  Object.assign(core, { getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + sessionKey }),
    finalizeStreamingMessages: finalize, updateSession });
  const returned = { status: DshRemoteTurnStatus.Cancelled, turn: 4, pendingItem: 'claim', hasActiveRun: true,
    activity: { nextTurn: 1, nextStep: 0, children: 0 } };
  const withdrawn = { status: DshRemoteTurnStatus.Cancelled, turn: 4, hasActiveRun: false };
  const callOps = vi.fn().mockResolvedValue(withdrawn);
  const client = { callOps } as unknown as DshTypertClient;
  const evidence = new DshRemoteTurnEvidence(() => core, () => client);
  vi.mocked(runtime.cancelSessionConfirmed!).mockImplementation((key, timeout, check, authorize) =>
    evidence.cancel(key, timeout, undefined, check, authorize).catch(() => false));
  return { ...f, id, runId, requestId, returned, withdrawn, callOps, finalize, updateSession };
}

describe('bidirectional session deletion control lane', () => {
  it('an admitted cold input can be stopped before the running event under the same deletion permit', async () => {
    const f = returnedTurn(true);
    f.callOps.mockResolvedValueOnce({ ...f.returned, turn: null, accepted: true,
      status: DshRemoteTurnStatus.Unknown, unknownReason: DshRemoteTurnUnknownReason.ColdQueued })
      .mockResolvedValue({ ...f.withdrawn, turn: null });
    await f.client.poll(true, true);
    expect(f.callOps.mock.calls[1][1]).toMatchObject({ requestId: f.requestId, confirmReturnedInput: { turn: null, itemId: 'claim' } });
    expect(f.exists()).toBe(false);
  });
  it.each([true, false])('uses the current stop-and-delete lease to withdraw exactly one claim (lost receipt: %s)', async lost => {
    const f = returnedTurn();
    f.callOps.mockResolvedValueOnce(f.returned);
    if (lost) f.callOps.mockRejectedValueOnce(new Error('Response lost'));
    await f.client.poll(true, true);
    expect(f.callOps.mock.calls.map(([action]) => action)).toEqual([
      DshOpsAction.InspectRemoteTurn, DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectRemoteTurn,
    ]);
    expect(f.callOps.mock.calls[1][1]).toMatchObject({ requestId: f.requestId, confirmReturnedInput: { turn: 4, itemId: 'claim' } });
    expect(f.finalize).toHaveBeenCalledExactlyOnceWith(f.id);
    expect(f.updateSession).toHaveBeenCalledWith(f.id, { status: CoworkSessionStatusValue.Idle }, { touchUpdatedAt: false });
    expect(f.store.get('pendingRunStop:local')).toBeNull();
    expect(f.exists()).toBe(false);
    expect(f.request.mock.calls.filter(([path]) => path.endsWith('/permit'))).toHaveLength(1);
  });

  it.each(['route', 'fence', 'permit', 'binding', 'approval'])('rejects a changed %s before a targeted delete POST', async change => {
    const f = returnedTurn();
    f.callOps.mockResolvedValueOnce(f.returned).mockImplementationOnce(async (_action, _params, _signal, check) => {
      check();
      if (change === 'route') f.returnToSameRoute();
      if (change === 'fence') f.store.put(RemoteDeletion.Fence + f.id, { localFenceId: 'successor' });
      if (change === 'permit') {
        const { key, value } = f.store.entries<any>(RemoteDeletion.Inbox)[0];
        value.permit.permitToken = 'replacement';
        f.store.put(key, value);
      }
      if (change === 'binding') f.store.put('gatewayRun:local', { runId: 'successor' });
      if (change === 'approval') f.store.put('inputFence:local', { operationId: 'model-change' });
      check();
      return f.withdrawn;
    }).mockResolvedValue(f.returned);
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true);
    expect(f.finalize).not.toHaveBeenCalled();
    expect(f.store.get('pendingRunStop:local')).toBeNull();
    expect(f.store.get(RemoteDeletion.Closed + f.id)).toBeNull();
    if (change === 'fence') expect(f.store.get(RemoteDeletion.Fence + f.id)).toEqual({ localFenceId: 'successor' });
    if (change === 'permit') expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.permit.permitToken).toBe('replacement');
  });

  it.each([true, false])('a stop-and-delete permit can finish a matching earlier stop only (matching: %s)', async matching => {
    const f = returnedTurn();
    f.store.put('pendingRunStop:local', { runId: f.runId, owner, targetId: matching ? environment : customEnvironment });
    f.store.put('desktopStop:local', { runId: f.runId, owner, requestId: f.requestId, nativeId: 'session-native', route: environment });
    f.callOps.mockResolvedValueOnce(f.returned);
    await f.client.poll(true, true);
    expect(f.exists()).toBe(!matching);
    expect(f.store.get('pendingRunStop:local') === null).toBe(matching);
    expect(f.store.get('desktopStop:local') === null).toBe(matching);
    expect(f.callOps.mock.calls.filter(([action]) => action === DshOpsAction.CancelDesktopTurn)).toHaveLength(matching ? 1 : 0);
    expect(f.store.get(RemoteDeletion.Fence + f.id)).toBeNull();
  });

  it.each([{}, { executionAllowed: false }, { connectionGeneration: 'other' }, { permitToken: 'rotated' },
    { permitId: 'other' }, { permitUntil: 'invalid' }])('validates the lease renewal before a delayed withdrawal %j', async change => {
    vi.useFakeTimers();
    const f = returnedTurn();
    const request = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (path, method, body) => {
      if (path.endsWith('/lease/renew')) return {
        permitId: 'permit', permitToken: 'permit-token', stateVersion: '3',
        serverTime: new Date().toISOString(), permitUntil: new Date(Date.now() + 30000).toISOString(), ...change,
      };
      return request(path, method, body);
    });
    f.callOps.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 12000));
      return f.returned;
    });
    const work = f.client.poll(true, true);
    await vi.advanceTimersByTimeAsync(12500);
    await work;
    const valid = Object.keys(change).length === 0;
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/lease/renew'))).toBe(true);
    expect(f.callOps.mock.calls.filter(([action]) => action === DshOpsAction.CancelDesktopTurn)).toHaveLength(valid ? 1 : 0);
    expect(f.exists()).toBe(!valid);
  });

  it('only observes a previously cancelled active stream after restart and requires a fresh delete-only permit', async () => {
    const f = returnedTurn();
    const active = vi.spyOn(f.runtime, 'isSessionActive').mockReturnValue(true);
    f.callOps.mockResolvedValueOnce(f.returned);
    await f.client.poll(true, true);
    expect(f.store.run(f.id)?.status).toBe(RemoteRunStatus.Reconciling);
    expect(f.store.get(RemoteDeletion.Fence + f.id)).toMatchObject({ phase: RemoteDeletion.Reconciling });
    expect(f.exists()).toBe(true);
    expect(f.finalize).not.toHaveBeenCalled();
    f.deps.reconcileStop.mockImplementation(async () => {
      f.store.updateRun(f.id, RemoteRunStatus.Cancelled);
      return true;
    });
    await new RemoteSessionDeletionClient(f.deps).poll(true, true);
    expect(f.exists()).toBe(true);
    active.mockReturnValue(false);
    await new RemoteSessionDeletionClient(f.deps).poll(true, true);
    expect(f.exists()).toBe(false);
    expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledOnce();
    expect(f.request.mock.calls.filter(([path]) => path.endsWith('/permit')).map(([, , body]) => body.phase))
      .toEqual([RemoteDeletion.Execute, RemoteDeletion.DeleteOnly]);
  });

  it('a deletion fence permits only observation of its exact idle children and never grants an ordinary withdrawal', async () => {
    const f = returnedTurn();
    f.callOps.mockResolvedValue({ status: DshRemoteTurnStatus.Unknown });
    await f.client.poll(true, true);
    const inspect = () => canConfirmIdleChildren(f.store, f.id, f.runId, f.requestId, environment, false);
    expect(inspect()).toBe(true);
    expect(canConfirmIdleChildren(f.store, f.id, f.runId, 'wrong-request', environment, false)).toBe(false);
    expect(() => canWithdrawReturnedInput(f.store, f.id, f.runId, f.requestId, environment)).toThrow();
    const original = f.store.deletionGuard(f.id);
    f.store.put(RemoteDeletion.Guard + f.id, { ...original, version: '999' });
    expect(inspect).toThrow();
    f.store.put(RemoteDeletion.Guard + f.id, original);
    f.store.put(RemoteDeletion.Fence + f.id, { phase: RemoteDeletion.Reconciling, localFenceId: 'successor' });
    expect(inspect).toThrow();
    expect(f.exists()).toBe(true);
  });

  it('wakes publication for the matching task only after a confirmed cancellation without a permit', async () => {
    const f = fixture(), onCancelled = vi.fn();
    const normal = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      if (args[0].endsWith('/permit')) throw new Error('connection lost');
      return normal(...args);
    });
    await new RemoteSessionDeletionClient({ ...f.deps, onCancelled }).poll(true, true);
    expect(onCancelled).not.toHaveBeenCalled();
    expect(f.store.get(RemoteDeletion.Fence + 'local')).toBeTruthy();
    f.request.mockResolvedValueOnce({ ...f.claim.operation, state: RemoteDeletion.Cancelled });
    await new RemoteSessionDeletionClient({ ...f.deps, onCancelled }).poll(true, false);
    expect(f.store.get(RemoteDeletion.Fence + 'local')).toBeFalsy();
    expect(onCancelled).toHaveBeenCalledWith('local', 'session');
    expect(f.exists()).toBe(true);
    expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
  });

  it.each([RemoteDeletion.Prepared, RemoteDeletion.Execute])('does not resume old deletion authorization after A → B → A during %s journal commit', async phase => {
    const f = fixture(); f.active();
    const client = new RemoteSessionDeletionClient({ ...f.deps, security: {
      commit: async <T>(_id: string, operation: unknown, apply: () => T): Promise<T> => {
        const result = apply();
        if ((operation as { phase: string }).phase === phase) f.returnToSameRoute();
        return result;
      },
    } });
    await client.poll(true, true);
    expect(f.exists()).toBe(true);
    expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
    expect(f.request.mock.calls.filter(([path]) => path.endsWith('/permit'))).toHaveLength(phase === RemoteDeletion.Prepared ? 0 : 1);
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/reports'))).toBe(false);
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.localFenceId).toEqual(expect.any(String));
  });

  it.each(['/claim', '/permit'])('does not apply a first-A %s response to the returned A context', async endpoint => {
    const f = fixture(); f.active();
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0].endsWith(endpoint)) f.returnToSameRoute();
      return result;
    });
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true); expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/reports'))).toBe(false);
    const entries = f.store.entries<any>(RemoteDeletion.Inbox);
    if (endpoint === '/claim') expect(entries).toHaveLength(0);
    else expect(entries[0].value).toMatchObject({ phase: RemoteDeletion.Prepared, permitRequestPending: true });
  });

  it('records a real old-context stop locally without deleting or reporting in the returned context', async () => {
    const f = fixture(); f.active();
    const stop = vi.mocked(f.runtime.cancelSessionConfirmed!);
    const original = stop.getMockImplementation()!;
    stop.mockImplementation(async (...args) => { const result = await original(...args); f.returnToSameRoute(); return result; });
    await f.client.poll(true, true);
    expect(stop).toHaveBeenCalledOnce(); expect(f.exists()).toBe(true);
    const entry = f.store.entries<any>(RemoteDeletion.Inbox)[0].value;
    expect(entry).toMatchObject({ phase: RemoteDeletion.Stopped, stopStatus: 'cancelled', report: { result: { kind: 'stopped_before_delete' } } });
    expect(f.store.run('local')?.status).toBe('cancelled');
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/reports'))).toBe(false);
    expect(f.store.get(`${RemoteDeletion.Closed}local`)).toBeNull();
  });

  it('preserves an already committed local deletion receipt and only reports it in a fresh poll', async () => {
    const f = fixture(); f.cleanup.mockImplementation(() => f.returnToSameRoute());
    await f.client.poll(true, true);
    expect(f.exists()).toBe(false);
    const saved = structuredClone(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.receipt);
    expect(saved).toBeDefined(); expect(f.store.get<any>('localGcDeleted:local').ackAt).toBeNull();
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/reports'))).toBe(false);
    await f.client.poll(true, false);
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value).toMatchObject({ phase: RemoteDeletion.Completed, receipt: saved });
    expect(f.request.mock.calls.filter(([path]) => path.endsWith('/permit'))).toHaveLength(1);
  });

  it('preserves corrupt pending and inbox records without starving a healthy new claim', async () => {
    const f = fixture();
    const badPending = `${RemoteDeletion.Pending}${RemoteDeletion.Inbox}bad:1:claim`;
    f.db.prepare('INSERT INTO remote_state VALUES(?,?)').run(badPending, '{');
    f.store.put(`${RemoteDeletion.Pending}${RemoteDeletion.Inbox}broken:1:claim`, { key: `${RemoteDeletion.Inbox}broken:1:claim` });
    f.db.prepare('INSERT INTO remote_state VALUES(?,?)').run(`${RemoteDeletion.Inbox}broken:1:claim`, '{');
    await f.client.poll(true, true);
    expect(f.exists()).toBe(false);
    expect(f.db.prepare('SELECT value FROM remote_state WHERE key=?').get(badPending)).toEqual({ value: '{' });
    expect(f.store.entries('deletionScanFault:')).toHaveLength(2);
  });
  it('keeps an unadmitted task intact without asking for a deletion permit', async () => {
    const f = fixture(); f.active(); f.store.setTaskAdmission(() => false);
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true); expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
    expect(f.request.mock.calls.find(([path]) => path.endsWith('/reports'))?.[2].result).toMatchObject({ kind: 'blocked', reason: 'LOCAL_RECOVERY_REQUIRED' });
  });
  it('does not claim deletions while shared control evidence is unverified', async () => {
    const f = fixture(); f.store.setControlAdmission(() => false);
    await f.client.poll(true, true);
    expect(f.request).not.toHaveBeenCalled(); expect(f.exists()).toBe(true);
  });
  it('rechecks task admission after preparing deletion evidence', async () => {
    const f = fixture(); f.active();
    const client = new RemoteSessionDeletionClient({ ...f.deps, security: {
      commit: async <T>(_id: string, _operation: unknown, apply: () => T): Promise<T> => { const result = apply(); f.store.setTaskAdmission(() => false); return result; },
    } });
    await client.poll(true, true);
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
    expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled(); expect(f.exists()).toBe(true);
  });
  it('does not stop or delete a task whose admission is lost while requesting a permit', async () => {
    const f = fixture(); f.active();
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0].endsWith('/permit')) f.store.setTaskAdmission(() => false);
      return result;
    });
    await f.client.poll(true, true);
    expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled(); expect(f.exists()).toBe(true);
    expect(f.request.mock.calls.find(([path]) => path.endsWith('/reports'))?.[2].result.kind).toBe('not_started');
  });
  it('recovers an existing deletion receipt even when new controls and task admission are blocked', async () => {
    const f = fixture(); f.lose(); await f.client.poll(true, true);
    expect(f.exists()).toBe(false);
    const receipt = structuredClone(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.receipt);
    f.store.setControlAdmission(() => false); f.store.setTaskAdmission(() => false);
    await new RemoteSessionDeletionClient(f.deps).poll(true, true);
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value).toMatchObject({ phase: RemoteDeletion.Completed, receipt });
    expect(f.store.get<any>('localGcDeleted:local').ackAt).not.toBeNull();
    expect(f.request.mock.calls.filter(([path]) => path.endsWith('/permit'))).toHaveLength(1);
  });
  it.each([true, false])('uses an authenticated data identity for a deletion created through a new domain (matching: %s)', async matching => {
    const targetId = 'verified-target';
    const f = fixture(targetId, 'https://new-alias.example.com');
    const identity = { version: RemoteSyncTarget.Version, dataSpaceId: 'original-space', dataGeneration: '1' };
    new RemoteSyncTargetStore(f.store);
    f.db.prepare('INSERT INTO remote_sync_targets VALUES (?,?,?,?,?)').run(targetId, owner.userId, owner.scopeKey, 'device', JSON.stringify(identity));
    f.claim.target.syncTarget = { ...identity, dataSpaceId: matching ? identity.dataSpaceId : 'other-space' };
    const originalScope = f.claim.target.serviceScope;
    await f.client.poll(true, true);
    expect(f.exists()).toBe(!matching);
    expect(f.claim.target.serviceScope).toBe(originalScope);
    if (matching) {
      expect(f.store.get<any>('localGcDeleted:local').ackAt).not.toBeNull();
      expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.completionReceipt.serviceScope).toBe(originalScope);
    } else expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
  });
  it.each([
    [RemoteEnvironment.Test, 'https://lobsterai-server-dev.inner.youdao.com'],
    [RemoteEnvironment.Test, 'https://lobsterai-server.inner.youdao.com'],
    [RemoteEnvironment.Test, 'https://lobsterai-server-test.youdao.com'],
    [RemoteEnvironment.Production, 'https://lobsterai-server.youdao.com'],
    ['https://lobsterai-server.inner.youdao.com', 'https://lobsterai-server-dev.inner.youdao.com'],
  ])('recovers historical deletion proof in %s without rewriting scope %s', async (localEnvironment, serviceScope) => {
    const f = fixture(localEnvironment, serviceScope);
    const target = structuredClone(f.claim.target);
    f.lose();
    await f.client.poll(true, true);
    expect(f.exists()).toBe(false);
    const saved = f.store.entries<any>(RemoteDeletion.Inbox)[0].value;
    const receipt = structuredClone(saved.receipt);
    expect(saved.target).toEqual(target);
    expect(saved.requestHash).toBe(payloadHash(target));
    expect(f.store.get<any>('localGcDeleted:local').ackAt).toBeNull();

    f.disable();
    await new RemoteSessionDeletionClient(f.deps).poll(true, false);
    const completed = f.store.entries<any>(RemoteDeletion.Inbox)[0].value;
    expect(completed.phase).toBe(RemoteDeletion.Completed);
    expect(completed.target).toEqual(target);
    expect(completed.receipt).toEqual(receipt);
    expect(completed.completionReceipt.serviceScope).toBe(serviceScope);
    expect(f.store.get<any>('localGcDeleted:local')).toMatchObject({ environment: localEnvironment, completionReceipt: completed.completionReceipt });
    f.db.prepare('INSERT INTO remote_projection VALUES (?,?,?,?,?)').run('local', 'message:m', 'h', 1, '{}');
    await new RemoteLocalGc({ store: f.store, cacheRoot: '/tmp/no-delete-fixture', owner: () => owner }).sweep(Date.now() + 86400001);
    expect(f.db.prepare('SELECT 1 FROM remote_projection').get()).toBeUndefined();
  });
  it.each([
    [RemoteEnvironment.Test, 'https://lobsterai-server.youdao.com'],
    [RemoteEnvironment.Production, 'https://lobsterai-server.inner.youdao.com'],
    [RemoteEnvironment.Test, 'https://test.example.com'],
    ['https://test.example.com', 'https://other.example.com'],
    ['https://test.example.com', 'https://test.example.com/'],
  ])('rejects deletion claims across distinct environments: %s and %s', async (localEnvironment, serviceScope) => {
    const f = fixture(localEnvironment, serviceScope);
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true);
    expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
  });
  it('recovers custom-domain deletion evidence using its persisted account and device alias', async () => {
    const f = fixture(RemoteEnvironment.Test, customEnvironment);
    migrateRemoteEnvironment(f.store, { owner, deviceId: 'device', environment: RemoteEnvironment.Test, legacyEnvironments: [customEnvironment] });
    const target = structuredClone(f.claim.target);
    f.lose();
    await f.client.poll(true, true);
    expect(f.exists()).toBe(false);
    const receipt = structuredClone(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.receipt);
    f.disable();
    await new RemoteSessionDeletionClient(f.deps).poll(true, false);
    const saved = f.store.entries<any>(RemoteDeletion.Inbox)[0].value;
    expect(saved.phase).toBe(RemoteDeletion.Completed);
    expect(saved.target).toEqual(target);
    expect(saved.requestHash).toBe(payloadHash(target));
    expect(saved.receipt).toEqual(receipt);
    expect(saved.completionReceipt.serviceScope).toBe(customEnvironment);
    expect(f.store.get<any>('localGcDeleted:local').ackAt).toEqual(expect.any(Number));
  });
  it.each([
    [{ ...owner, userId: 'other' }, 'device'],
    [owner, 'other-device'],
  ])('does not borrow a custom-domain alias from another identity: %j %s', async (aliasOwner, deviceId) => {
    const f = fixture(RemoteEnvironment.Test, customEnvironment);
    migrateRemoteEnvironment(f.store, { owner: aliasOwner, deviceId, environment: RemoteEnvironment.Test, legacyEnvironments: [customEnvironment] });
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true);
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
  });
  it.each(['https://lobsterai-server-dev.inner.youdao.com', customEnvironment])('requires completion proof scope to exactly match its immutable target %s', async serviceScope => {
    const f = fixture(RemoteEnvironment.Test, serviceScope);
    migrateRemoteEnvironment(f.store, { owner, deviceId: 'device', environment: RemoteEnvironment.Test, legacyEnvironments: [serviceScope] });
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (path, method, body) => {
      const response = await original(path, method, body);
      return response.completionReceipt
        ? { ...response, completionReceipt: { ...response.completionReceipt, serviceScope: RemoteEnvironment.Test } }
        : response;
    });
    await f.client.poll(true, true);
    expect(f.exists()).toBe(false);
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.target.serviceScope).toBe(serviceScope);
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.phase).not.toBe(RemoteDeletion.Completed);
    expect(f.store.get<any>('localGcDeleted:local').ackAt).toBeNull();
  });
  it('deletes only after permit, retains true source ACK, and requires completion for GC', async () => {
    const f = fixture();
    await f.client.poll(true, true);
    expect(f.exists()).toBe(false); expect(f.cleanup).toHaveBeenCalledOnce();
    expect(f.store.sync('local')).toMatchObject({ source_seq: 90, ack_seq: 84 });
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.phase).toBe(RemoteDeletion.Completed);
    f.store.project('local'); expect(f.store.pending('local')).toEqual([]);
    f.db.prepare('INSERT INTO remote_projection VALUES (?,?,?,?,?)').run('local', 'message:m', 'h', 1, '{}');
    const gc = new RemoteLocalGc({ store: f.store, cacheRoot: '/tmp/no-delete-fixture', owner: () => owner });
    await gc.sweep(Date.now() + 86400001);
    expect(f.db.prepare('SELECT 1 FROM remote_projection').get()).toBeUndefined();
    expect(f.store.sync('local')?.ack_seq).toBe(84);
  });
  it('new local generation requires confirmation and never obtains a permit', async () => {
    const f = fixture(); f.store.advanceDeletionGuard('local', 'new-run');
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true); expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
    expect(f.request.mock.calls.find(([path]) => path.endsWith('/reports'))?.[2].result).toMatchObject({ kind: 'needs_confirmation', observedGuard: { runId: 'new-run' } });
  });
  it('observation-only claim cannot execute even when the guard matches', async () => {
    const f = fixture(); f.claim.claim.observationOnly = true;
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true); expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
  });
  it('unknown stop keeps task and persistent fence; never mistakes request receipt for termination', async () => {
    const f = fixture(); f.active(); vi.mocked(f.runtime.cancelSessionConfirmed!).mockResolvedValue(false);
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true); expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.store.get<any>(`${RemoteDeletion.Fence}local`).phase).toBe(RemoteDeletion.Reconciling);
    expect(() => f.store.beginRun('local', 'later')).toThrow();
  });
  it('confirmed stop precedes commit and remote errors do not block local deletion', async () => {
    const f = fixture(); f.active();
    await f.service.deleteLocal('local');
    expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledOnce(); expect(f.exists()).toBe(false); expect(f.request).not.toHaveBeenCalled();
  });
  it('batch deletion commits no records when any task has an unconfirmed stop', async () => {
    const f = fixture();
    f.store.transaction(() => { f.db.prepare("INSERT INTO cowork_sessions VALUES ('second','title',1,1,'idle')").run(); f.store.assignNew('second', owner, 'local_create'); });
    f.active(); vi.mocked(f.runtime.cancelSessionConfirmed!).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(f.service.deleteLocalBatch(['local', 'second'])).rejects.toThrow();
    expect(f.exists()).toBe(true); expect(f.db.prepare("SELECT 1 FROM cowork_sessions WHERE id='second'").get()).toBeDefined();
    expect(f.cleanup).not.toHaveBeenCalled();
  });
  it('local stop failure preserves task for recovery', async () => {
    const f = fixture(); f.active(); vi.mocked(f.runtime.cancelSessionConfirmed!).mockResolvedValue(false);
    await expect(f.service.deleteLocal('local')).rejects.toThrow(); expect(f.exists()).toBe(true);
  });
  it('lost completion response recovers original receipt with remote disabled and never stops twice', async () => {
    const f = fixture(); f.active(); f.lose();
    await f.client.poll(true, true); f.disable();
    expect(f.exists()).toBe(false); expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.receipt).toBeDefined();
    await new RemoteSessionDeletionClient(f.deps).poll(true, false);
    expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledOnce();
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.phase).toBe(RemoteDeletion.Completed);
  });
  it('transport failure or ordinary 410 never authorizes local deletion', async () => {
    const f = fixture(); f.request.mockRejectedValue({ code: 47010, httpStatus: 410 });
    await f.client.poll(true, true); expect(f.exists()).toBe(true); expect(f.cleanup).not.toHaveBeenCalled();
  });
  it('expired or recovered non-executable permit is settled without a stop', async () => {
    const f = fixture(); const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (path, method, body) => {
      const result = await original(path, method, body);
      return path.endsWith('/permit') ? { ...result, executionAllowed: false } : result;
    });
    await f.client.poll(true, true);
    expect(f.exists()).toBe(true); expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
    const report = f.request.mock.calls.find(([path]) => path.endsWith('/reports'))?.[2];
    expect(report.result.kind).toBe('not_started'); expect(BigInt(report.result.evidence.journalRevision)).toBeGreaterThan(0n);
  });
  it('lost permit response replays the original body and settles never-started evidence after reconnect', async () => {
    const f = fixture(); const original = f.request.getMockImplementation()!; let failed = false; let permitBody: any;
    f.request.mockImplementation(async (path, method, body) => {
      if (path.endsWith('/permit')) {
        if (!failed) { failed = true; permitBody = body; throw new Error('Response lost'); }
        expect(body).toEqual(permitBody);
      }
      return original(path, method, body);
    });
    await f.client.poll(true, true); f.disable();
    await new RemoteSessionDeletionClient(f.deps).poll(true, false);
    expect(f.exists()).toBe(true); expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
    expect(f.request.mock.calls.find(([path]) => path.endsWith('/reports'))?.[2].result.kind).toBe('not_started');
  });
  it('post-commit cleanup survives failure and is retried from persistent state', async () => {
    vi.useFakeTimers(); const f = fixture(); f.cleanup.mockImplementationOnce(() => { throw new Error('Runtime busy'); });
    await f.service.deleteLocal('local');
    expect(f.exists()).toBe(false); expect(f.store.get('deletionCleanup:local')).toEqual({ sessionId: 'local' });
    await vi.advanceTimersByTimeAsync(30000);
    expect(f.store.get('deletionCleanup:local')).toBeNull(); expect(f.cleanup).toHaveBeenCalledTimes(2);
  });
  it('different owner or environment cannot execute a deletion claim', async () => {
    const f = fixture(); f.claim.target.userId = 'other';
    await f.client.poll(true, true); expect(f.exists()).toBe(true); expect(f.cleanup).not.toHaveBeenCalled();
  });
  it('server clock offset is honored without extending the monotonic permit deadline', async () => {
    const f = fixture(); const original = f.request.getMockImplementation()!; const serverNow = Date.now() - 3600000;
    f.request.mockImplementation(async (path, method, body) => {
      const result = await original(path, method, body);
      return path.endsWith('/permit') ? { ...result, serverTime: new Date(serverNow).toISOString(), permitUntil: new Date(serverNow + 30000).toISOString() } : result;
    });
    await f.client.poll(true, true); expect(f.exists()).toBe(false);
    const receipt = f.store.entries<any>(RemoteDeletion.Inbox)[0].value.receipt;
    expect(Date.parse(receipt.deletedAt)).toBeGreaterThanOrEqual(serverNow);
    expect(Date.parse(receipt.deletedAt)).toBeLessThan(serverNow + 30000);
    expect(f.db.prepare('SELECT 1 FROM remote_dirty').get()).toBeUndefined();
  });
  it('explicit never-issued proof safely settles a lost request and fences its late original', async () => {
    const f = fixture(); const original = f.request.getMockImplementation()!; let failed = false;
    f.request.mockImplementation(async (path, method, body) => {
      if (path.endsWith('/permit')) {
        if (!failed) { failed = true; throw new Error('No request reached the server'); }
        return { executionAllowed: false, recoveryProof: { permitIssued: false, claimId: body.claimId, localFenceId: body.localFenceId, deletionVersion: body.deletionVersion } };
      }
      return original(path, method, body);
    });
    await f.client.poll(true, true); f.disable();
    await new RemoteSessionDeletionClient(f.deps).poll(true, false);
    expect(f.exists()).toBe(true); expect(f.store.get(`${RemoteDeletion.Fence}local`)).toBeNull();
    expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
    expect(f.store.entries<any>(RemoteDeletion.Inbox)[0].value.permitRequestPending).toBe(false);
  });
  it('only negotiated projection includes the persistent deletion guard', () => {
    const f = fixture(); f.store.project('local');
    const projected = () => JSON.parse((f.db.prepare("SELECT record_json FROM remote_projection WHERE object_key='session'").get() as any).record_json).payload.session;
    expect(projected().deletionGuard).toBeUndefined();
    f.store.setDeletionProjectionSupported(true); f.store.project('local');
    expect(projected().deletionGuard).toEqual({ version: '1', runId: 'run' });
  });
  it('rotated no-permit claim resumes a safely settled local blocker using the new token', async () => {
    const f = fixture(); f.store.put('inputFence:local', { operationId: 'old-input' });
    await f.client.poll(true, true); expect(f.exists()).toBe(true);
    expect(f.request.mock.calls.some(([path]) => path.endsWith('/permit'))).toBe(false);
    f.store.remove('inputFence:local'); f.requeue();
    await new RemoteSessionDeletionClient(f.deps).poll(true, true);
    expect(f.exists()).toBe(false);
    expect(f.request.mock.calls.find(([path]) => path.endsWith('/permit'))?.[2].claimToken).toBe('rotated-token');
  });
  it('guard retains last accepted run across natural completion', () => {
    const f = fixture(); f.store.beginRun('local', 'next'); const current = f.store.deletionGuard('local');
    f.store.updateRun('local', 'succeeded'); expect(f.store.deletionGuard('local')).toEqual(current); expect(current.runId).toBe('next');
  });
});
