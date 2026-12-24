import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';

import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import type { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { DSH_REMOTE_BINDING_VERSION } from '../libs/dsh/dshRemoteTurnEvidence';
import { recordRemoteSessionDeletion } from './remoteLocalGc';
import { RemoteStore } from './remoteStore';
import { SessionDeletionService } from './sessionDeletionService';

const databases: Database.Database[] = [];
const originalOwner: RemoteOwner = { userId: 'owner-a', scopeKey: 'personal' };
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllTimers();
  vi.useRealTimers();
  for (const db of databases.splice(0)) db.close();
});

function fixture(ids = ['first'], reconcileSession?: (sessionId: string) => Promise<boolean>) {
  vi.useFakeTimers();
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER)`);
  const remote = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  remote.transaction(() => {
    for (const id of ids) {
      db.prepare("INSERT INTO cowork_sessions VALUES (?, 'Task', 1, 1, 'idle')").run(id);
      remote.assignNew(id, originalOwner, 'local_create');
      remote.beginRun(id, `run-${id}`);
      remote.updateRun(id, RemoteRunStatus.Reconciling);
    }
  });
  let actor: RemoteOwner | null = originalOwner;
  let accountEpoch = 1;
  const runtime = {
    isSessionActive: vi.fn(() => false),
    cancelSessionConfirmed: vi.fn(async (_sessionId: string) => true),
  };
  const deletedRuns = new Map<string, ReturnType<RemoteStore['run']>>();
  const deleteSession = vi.fn((id: string) => {
    deletedRuns.set(id, remote.run(id));
    recordRemoteSessionDeletion(remote, id);
    db.prepare('DELETE FROM cowork_sessions WHERE id=?').run(id);
  });
  const core = { remote, runSessionTransaction: <T>(operation: () => T) => remote.transaction(operation), deleteSession } as unknown as CoworkStore;
  const cleanup = vi.fn();
  const service = new SessionDeletionService(core, runtime as unknown as CoworkRuntime, cleanup, () => actor, () => accountEpoch, reconcileSession);
  const updateRun = vi.spyOn(remote, 'updateRun');
  return { db, remote, runtime, service, cleanup, updateRun, deleteSession, deletedRuns,
    exists: (id = 'first') => Boolean(db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(id)),
    switchAccount: (owner: RemoteOwner | null) => { actor = owner; accountEpoch++; },
  };
}

function deferStop(f: ReturnType<typeof fixture>) {
  let confirm!: (confirmed: boolean) => void;
  f.runtime.cancelSessionConfirmed.mockImplementationOnce(() => new Promise<boolean>(resolve => { confirm = resolve; }));
  return (confirmed = true) => confirm(confirmed);
}

test('deletes a locally idle task with an old reconciling run only after confirmed stopping', async () => {
  const f = fixture();
  const confirm = deferStop(f);
  const operation = f.service.deleteLocal('first');
  expect(f.exists()).toBe(true);
  expect(f.updateRun).not.toHaveBeenCalled();
  confirm();
  await operation;
  expect(f.exists()).toBe(false);
  expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledExactlyOnceWith('first');
  expect(f.deletedRuns.get('first')?.status).toBe(RemoteRunStatus.Cancelled);
  expect(f.cleanup).toHaveBeenCalledExactlyOnceWith('first');
});

test.each([false, new Error('Gateway unavailable')])('preserves the run and task when stopping fails: %s', async result => {
  const f = fixture();
  if (result instanceof Error) f.runtime.cancelSessionConfirmed.mockRejectedValueOnce(result);
  else f.runtime.cancelSessionConfirmed.mockResolvedValueOnce(result);
  await expect(f.service.deleteLocal('first')).rejects.toThrow();
  expect(f.exists()).toBe(true);
  expect(f.remote.run('first')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(f.remote.get('localGcDeleted:first')).toBeNull();
  expect(f.updateRun).not.toHaveBeenCalled();
  expect(f.cleanup).not.toHaveBeenCalled();
});

test.each([false, true])('rejects an account change before writing stop state, including ABA=%s', async returnToOriginal => {
  const f = fixture();
  const confirm = deferStop(f);
  const operation = f.service.deleteLocal('first');
  f.switchAccount({ userId: 'owner-b', scopeKey: 'personal' });
  if (returnToOriginal) f.switchAccount(originalOwner);
  confirm();
  await expect(operation).rejects.toThrow();
  expect(f.exists()).toBe(true);
  expect(f.remote.run('first')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(f.updateRun).not.toHaveBeenCalled();
  expect(f.deleteSession).not.toHaveBeenCalled();
});

test.each(['guard', 'run', 'removed run'] as const)('rejects a changed %s before writing stop state', async changed => {
  const f = fixture();
  const confirm = deferStop(f);
  const operation = f.service.deleteLocal('first');
  if (changed === 'guard') f.remote.advanceDeletionGuard('first');
  else if (changed === 'run') f.remote.put('run:first', { ...f.remote.run('first'), runId: 'replacement-run' });
  else f.remote.remove('run:first');
  confirm();
  await expect(operation).rejects.toThrow();
  expect(f.exists()).toBe(true);
  expect(f.updateRun).not.toHaveBeenCalled();
  expect(f.deleteSession).not.toHaveBeenCalled();
});

test.each([RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Interrupted])('preserves a natural %s outcome observed while stopping', async status => {
  const f = fixture();
  const confirm = deferStop(f);
  const operation = f.service.deleteLocal('first');
  f.remote.updateRun('first', status);
  f.updateRun.mockClear();
  confirm();
  await operation;
  expect(f.exists()).toBe(false);
  expect(f.updateRun).not.toHaveBeenCalled();
  expect(f.deletedRuns.get('first')?.status).toBe(status);
});

test('checks every batch target after awaiting the first stop', async () => {
  const f = fixture(['first', 'second']);
  const confirm = deferStop(f);
  const operation = f.service.deleteLocalBatch(['first', 'second']);
  f.remote.advanceDeletionGuard('second');
  confirm();
  await expect(operation).rejects.toThrow();
  expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledExactlyOnceWith('first');
  expect(f.updateRun).not.toHaveBeenCalled();
  expect(f.exists('first')).toBe(true);
  expect(f.exists('second')).toBe(true);
});

test('checks already stopped batch targets while awaiting a later stop', async () => {
  const f = fixture(['first', 'second']);
  let confirmSecond!: (confirmed: boolean) => void;
  f.runtime.cancelSessionConfirmed.mockImplementation(async id => id === 'first'
    ? true : new Promise<boolean>(resolve => { confirmSecond = resolve; }));
  const operation = f.service.deleteLocalBatch(['first', 'second']);
  await Promise.resolve();
  f.remote.advanceDeletionGuard('first');
  f.updateRun.mockClear();
  confirmSecond(true);
  await expect(operation).rejects.toThrow();
  expect(f.updateRun).not.toHaveBeenCalled();
  expect(f.deleteSession).not.toHaveBeenCalled();
  expect(f.exists('first')).toBe(true);
  expect(f.exists('second')).toBe(true);
});

test('keeps every batch task when a later stop remains unconfirmed', async () => {
  const f = fixture(['first', 'second']);
  f.runtime.cancelSessionConfirmed.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.service.deleteLocalBatch(['first', 'second'])).rejects.toThrow();
  expect(f.exists('first')).toBe(true);
  expect(f.exists('second')).toBe(true);
  expect(f.remote.run('first')?.status).toBe(RemoteRunStatus.Cancelled);
  expect(f.remote.run('second')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(f.deleteSession).not.toHaveBeenCalled();
  expect(f.cleanup).not.toHaveBeenCalled();
});

test('allows deleting an inactive task stuck on a retired OpenClaw reconciling run without forging Cancelled', async () => {
  const f = fixture();
  f.remote.put('gatewayRun:first', {
    remoteRunId: 'run-first',
    runId: 'gateway-old',
    sessionKey: 'agent:main:lobsterai:first',
    gatewayBootId: 'openclaw-boot-uuid',
  });
  f.runtime.cancelSessionConfirmed.mockResolvedValueOnce(false);

  await f.service.deleteLocal('first');

  expect(f.exists()).toBe(false);
  expect(f.updateRun).not.toHaveBeenCalled();
  expect(f.deletedRuns.get('first')?.status).toBe(RemoteRunStatus.Reconciling);
  expect(f.cleanup).toHaveBeenCalledExactlyOnceWith('first');
});

test('still refuses deleting an unconfirmed DSH or active reconciling task when stop returns false', async () => {
  const f = fixture();
  f.remote.put('gatewayRun:first', {
    remoteRunId: 'run-first',
    runId: 'req-dsh',
    sessionKey: 'session-live',
    gatewayBootId: DSH_REMOTE_BINDING_VERSION,
  });
  f.runtime.cancelSessionConfirmed.mockResolvedValueOnce(false);
  await expect(f.service.deleteLocal('first')).rejects.toThrow();
  expect(f.exists()).toBe(true);

  // Even for a retired OpenClaw binding, an active runtime session still blocks deletion.
  f.remote.put('gatewayRun:first', {
    remoteRunId: 'run-first',
    runId: 'gateway-old',
    sessionKey: 'agent:main:lobsterai:first',
    gatewayBootId: 'openclaw-boot-uuid',
  });
  f.runtime.isSessionActive.mockReturnValue(true);
  f.runtime.cancelSessionConfirmed.mockResolvedValueOnce(false);
  await expect(f.service.deleteLocal('first')).rejects.toThrow();
  expect(f.exists()).toBe(true);
});

test('allows deleting an inactive non-mobile task stuck on MissingGatewayBinding once reconcileSession proves idle and settles it', async () => {
  let settle!: () => void;
  const reconcile = vi.fn(async () => {
    settle();
    return true;
  });
  const f = fixture(['first'], reconcile);
  settle = () => f.remote.updateRun('first', RemoteRunStatus.Interrupted);
  f.runtime.cancelSessionConfirmed.mockResolvedValueOnce(false);

  await f.service.deleteLocal('first');

  expect(reconcile).toHaveBeenCalledExactlyOnceWith('first');
  expect(f.exists()).toBe(false);
  expect(f.deletedRuns.get('first')?.status).toBe(RemoteRunStatus.Interrupted);
  expect(f.cleanup).toHaveBeenCalledExactlyOnceWith('first');
});

test('still refuses deleting an unbound reconciling task if reconcileSession leaves it unsettled or if it is mobile-originated', async () => {
  const unsettledReconcile = vi.fn(async () => false);
  const fUnsettled = fixture(['first'], unsettledReconcile);
  fUnsettled.runtime.cancelSessionConfirmed.mockResolvedValueOnce(false);
  await expect(fUnsettled.service.deleteLocal('first')).rejects.toThrow();
  expect(unsettledReconcile).toHaveBeenCalledExactlyOnceWith('first');
  expect(fUnsettled.exists()).toBe(true);

  const mobileReconcile = vi.fn(async () => true);
  const fMobile = fixture(['first'], mobileReconcile);
  fMobile.remote.put('runCommand:first', 'mobile-cmd-1');
  fMobile.runtime.cancelSessionConfirmed.mockResolvedValueOnce(false);
  await expect(fMobile.service.deleteLocal('first')).rejects.toThrow();
  expect(mobileReconcile).not.toHaveBeenCalled();
  expect(fMobile.exists()).toBe(true);
});

test('uses stopDesktopSession for local ActiveDshBinding runs, keeps cancelSessionConfirmed for mobile runs, and checks batch targets', async () => {
  const f = fixture(['first', 'second']);
  const stopDesktopSession = vi.fn(async (id: string, checkAccess?: () => void) => {
    checkAccess?.();
    f.remote.updateRun(id, RemoteRunStatus.Cancelled);
    return true;
  });
  Object.assign(f.runtime, { stopDesktopSession });
  for (const id of ['first', 'second']) {
    f.remote.put(`gatewayRun:${id}`, {
      remoteRunId: `run-${id}`,
      runId: `desktop-${id}`,
      sessionKey: `session-${id}`,
      gatewayBootId: DSH_REMOTE_BINDING_VERSION,
      localSteerIds: ['desktop-steer-1'],
    });
  }
  f.runtime.isSessionActive.mockReturnValue(true);

  await f.service.deleteLocal('first');
  expect(stopDesktopSession).toHaveBeenCalledExactlyOnceWith('first', expect.any(Function));
  expect(f.runtime.cancelSessionConfirmed).not.toHaveBeenCalled();
  expect(f.exists('first')).toBe(false);
  expect(f.deletedRuns.get('first')?.status).toBe(RemoteRunStatus.Cancelled);

  // Mobile-originated DSH run still goes through cancelSessionConfirmed, never stopDesktopSession.
  stopDesktopSession.mockClear();
  f.remote.put('runCommand:second', 'mobile-cmd-2');
  await f.service.deleteLocal('second');
  expect(stopDesktopSession).not.toHaveBeenCalled();
  expect(f.runtime.cancelSessionConfirmed).toHaveBeenCalledExactlyOnceWith('second');
  expect(f.exists('second')).toBe(false);

  // Batch target mutation during stopDesktopSession aborts before deletion.
  const fBatch = fixture(['first', 'second']);
  let resolveStop!: (ok: boolean) => void;
  let capturedCheck: (() => void) | undefined;
  Object.assign(fBatch.runtime, {
    stopDesktopSession: vi.fn((_id: string, checkAccess?: () => void) => {
      capturedCheck = checkAccess;
      return new Promise<boolean>(resolve => { resolveStop = resolve; });
    }),
  });
  for (const id of ['first', 'second']) {
    fBatch.remote.put(`gatewayRun:${id}`, {
      remoteRunId: `run-${id}`,
      runId: `desktop-${id}`,
      sessionKey: `session-${id}`,
      gatewayBootId: DSH_REMOTE_BINDING_VERSION,
    });
  }
  fBatch.runtime.isSessionActive.mockReturnValue(true);
  const batchOp = fBatch.service.deleteLocalBatch(['first', 'second']);
  fBatch.remote.advanceDeletionGuard('second');
  expect(() => capturedCheck?.()).toThrow();
  resolveStop(false);
  await expect(batchOp).rejects.toThrow();
  expect(fBatch.exists('first')).toBe(true);
  expect(fBatch.exists('second')).toBe(true);
});

test('allows local deletion of same-owner restored_readonly history without remote tombstones while rejecting foreign, quarantined, and remote deletion', async () => {
  const f = fixture(['readonly', 'live', 'foreign-readonly', 'quarantined']);
  f.db.prepare("UPDATE cowork_session_ownership SET ownership_status='restored_readonly' WHERE session_id='readonly'").run();
  f.db.prepare("UPDATE cowork_session_ownership SET ownership_status='restored_readonly', owner_user_id='other' WHERE session_id='foreign-readonly'").run();
  f.db.prepare("UPDATE cowork_session_ownership SET ownership_status='quarantined' WHERE session_id='quarantined'").run();
  f.db.prepare("DELETE FROM remote_sync WHERE local_id IN ('readonly', 'foreign-readonly')").run();
  f.remote.remove('run:readonly');
  f.remote.remove('deletionGuard:readonly');

  // Remote mobile deletion must still reject local restored_readonly history.
  expect(() => f.service.deleteRemote('readonly', owner, vi.fn())).toThrow();
  expect(f.exists('readonly')).toBe(true);

  // Foreign restored_readonly and quarantined sessions remain undeletable.
  await expect(f.service.deleteLocal('foreign-readonly')).rejects.toThrow();
  await expect(f.service.deleteLocal('quarantined')).rejects.toThrow();
  expect(f.exists('foreign-readonly')).toBe(true);
  expect(f.exists('quarantined')).toBe(true);

  // Local batch deletion handles mixed restored_readonly + live sessions without creating orphan guards or tombstones for read-only rows.
  f.remote.updateRun('live', RemoteRunStatus.Succeeded);
  await f.service.deleteLocalBatch(['readonly', 'live']);
  expect(f.exists('readonly')).toBe(false);
  expect(f.exists('live')).toBe(false);
  expect(f.remote.get('deletionGuard:readonly')).toBeNull();
  expect(f.remote.get('localGcDeleted:readonly')).toBeNull();
  expect(f.remote.get('localGcDeleted:live')).not.toBeNull();
  expect(f.cleanup).toHaveBeenCalledWith('readonly');
  expect(f.cleanup).toHaveBeenCalledWith('live');
});
