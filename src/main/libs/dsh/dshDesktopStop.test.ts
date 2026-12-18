import Database from 'better-sqlite3';
import { expect, test, vi } from 'vitest';

import { CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, DshRemoteTurnUnknownReason, DshStepContextSource } from '../../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import { RemoteStore } from '../../remote/remoteStore';
import { DshDesktopStop } from './dshDesktopStop';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from './dshRemoteTurnEvidence';
import type { DshTypertClient } from './dshTypertClient';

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
