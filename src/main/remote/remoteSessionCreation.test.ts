import Database from 'better-sqlite3';
import { EventEmitter } from 'events';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getAppPath: () => '/mock' } }));

import { delayed, fixture as childJournal, remoteTurnOperation, siblingReplyFixture, stopped } from '../../../tests/fixtures/dshDesktopChildRecovery';
import { AgentId } from '../../shared/agent/constants';
import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, DshPermissionPreset, DshRemoteTurnUnknownReason } from '../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../shared/remote/constants';
import { RemoteDeletion } from '../../shared/remote/deletions';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { AgentAccessError } from '../agentOwnership';
import { CoworkStore } from '../coworkStore';
import { buildExternalDshMessageId, DshExternalMessagePartKind } from '../libs/agentEngine/dshExternalEventTranslator';
import { DshRuntimeAdapter } from '../libs/agentEngine/dshRuntimeAdapter';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { reserveCoworkInput } from '../libs/cowork/coworkSubmissionService';
import { createSessionFromHistory, historyRecoveryToken } from '../libs/cowork/historyRecovery';
import { continueLegacySession, legacyContinuationToken, retiredDesktopSessionKey } from '../libs/cowork/legacySessionContinuation';
import { DshDesktopStop } from '../libs/dsh/dshDesktopStop';
import { withLocalGoalCommand } from '../libs/dsh/dshGoalPrompt';
import { applyDshTranscriptPage } from '../libs/dsh/dshRemoteTranscript';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from '../libs/dsh/dshRemoteTurnEvidence';
import { DshSessionPermissionUpdate } from '../libs/dsh/dshSessionPermissionUpdate';
import { ensureTranscriptPageIndexes } from '../libs/dsh/dshTranscriptPageRows';
import type { DshTypertClient } from '../libs/dsh/dshTypertClient';
import { OwnershipOperationGate } from '../ownershipOperationGate';
import { payloadHash } from './canonical';
import { type InboxEntry, RemoteBridge } from './remoteBridge';
import { LocalDispatchOrigin, LocalDispatchPhase } from './remoteStore';
import { currentRemoteExecution, SessionCommandService } from './sessionCommandService';
import { SessionDeletionService } from './sessionDeletionService';

const owner = { userId: '10001', scopeKey: 'personal' };
const databases: Database.Database[] = [];
const bridges: RemoteBridge[] = [];

async function closeFixtures(): Promise<void> {
  for (const bridge of bridges.splice(0)) await bridge.dispose();
  for (const db of databases.splice(0)) if (db.open) db.close();
}

async function removeFixtureDirectory(dir: string): Promise<void> {
  // Windows cannot remove the SQLite files while either database is still open.
  await closeFixtures();
  rmSync(dir, { recursive: true, force: true });
}

afterEach(async () => {
  try { await closeFixtures(); }
  finally { vi.restoreAllMocks(); }
});

function fixture(file = ':memory:') {
  const db = new Database(file);
  databases.push(db);
  // Keep session writes, ownership, run reservation and notification journals real.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'cowork_sessions'").get()) db.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, claude_session_id TEXT, scheduled_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle', pinned INTEGER NOT NULL DEFAULT 0, pin_order INTEGER,
      cwd TEXT NOT NULL, system_prompt TEXT NOT NULL DEFAULT '', model_override TEXT NOT NULL DEFAULT '', model_preset_id TEXT,
      context_window_override INTEGER, context_window_owner_key TEXT,
      thinking_level TEXT NOT NULL DEFAULT '', execution_mode TEXT NOT NULL DEFAULT 'local',
      active_skill_ids TEXT, agent_id TEXT DEFAULT 'main', goal_json TEXT,
      parent_session_id TEXT, forked_from_message_id TEXT, forked_at INTEGER,
      fork_mode TEXT DEFAULT 'none', fork_workspace_path TEXT, fork_git_branch TEXT, fork_git_base_ref TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, content TEXT NOT NULL,
      metadata TEXT, created_at INTEGER NOT NULL, sequence INTEGER);
    CREATE TABLE cowork_config (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE agents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', system_prompt TEXT DEFAULT '',
      identity TEXT DEFAULT '', model TEXT DEFAULT '', icon TEXT DEFAULT '', skill_ids TEXT DEFAULT '[]',
      enabled INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0, is_default INTEGER DEFAULT 0, source TEXT DEFAULT 'custom',
      preset_id TEXT DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO agents (id, name, is_default, created_at, updated_at) VALUES ('main', 'Main', 1, 1, 1);
  `);
  const store = new CoworkStore(db);
  const remote = store.remote;
  const runtime = new EventEmitter() as CoworkRuntime;
  const service = new SessionCommandService(store, runtime, () => owner, { gate: new OwnershipOperationGate() });
  const createSession = vi.spyOn(store, 'createSession');
  const committedObservations: any[] = [];
  const executionObservations: any[] = [];
  store.onSessionProjectionChanges(changes => {
    const localId = changes.changedSessionIds[0];
    committedObservations.push({
      changes, inTransaction: db.inTransaction, session: store.getSession(localId, 0),
      inbox: remote.get<InboxEntry>('inbox:command-1'), sync: remote.sync(localId),
      run: remote.run(localId), owner: remote.owner(localId),
    });
  });
  const start = vi.fn(async () => {
    const context = currentRemoteExecution()!;
    executionObservations.push({
      inTransaction: db.inTransaction, sessionId: context.preparedSessionId, runId: context.runId,
      inbox: remote.get<InboxEntry>('inbox:command-1'), notificationCount: committedObservations.length,
    });
    remote.markRunDispatched(context.preparedSessionId!);
    return { success: true };
  });
  service.configure(start, vi.fn());
  const request = {
    commandId: 'command-1', type: 'create_session', deviceId: 'desktop',
    expiresAt: new Date(Date.now() + 60000).toISOString(), payload: { text: '哈尔滨天气如何', workspaceId: 'workspace' },
  };
  const command = {
    sessionId: 'server-session', runId: 'server-run', commandId: request.commandId,
    type: request.type, status: 'claimed', statusVersion: '2', expiresAt: request.expiresAt,
  };
  const envelope = {
    command, request, requestHash: payloadHash(request), claimId: 'claim', claimToken: 'secret',
    claimUntil: new Date(Date.now() + 15000).toISOString(), statusVersion: '2',
  };
  const requestApi = vi.fn(async (_owner, pathname: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    let data: any;
    if (pathname.endsWith('/commands/claim')) data = { items: [envelope] };
    else if (pathname.includes('/commands?')) {
      data = { items: [{ command, request, requestHash: envelope.requestHash, currentClaimId: 'lost-claim' }], nextCursor: null };
    } else if (pathname.endsWith('/ack')) {
      data = { ...command, status: body.status, statusVersion: body.status === 'received' ? '3' : '4' };
    } else if (pathname.endsWith('/reconcile')) {
      data = body.observedExecution === 'not_started'
        ? { command, executionPermit: { claimId: 'replacement-claim', claimToken: 'replacement-secret', claimUntil: envelope.claimUntil } }
        : { command: { ...command, status: body.observedExecution === 'applied' ? 'applied' : 'unknown' }, executionPermit: null };
    } else throw new Error(`Unexpected request ${pathname}`);
    return new Response(JSON.stringify({ code: 0, message: 'success', data }));
  });
  const dependencies = {
    store: remote, identity: { installationId: 'instance', deviceKey: 'key', databaseId: 'database' },
    getOwner: () => owner, getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.com', request: requestApi,
    metadata: { name: 'Desktop', hostName: 'host', platform: 'macos', appVersion: '1', instanceLabel: 'default' },
    runSessionTransaction: <T>(operation: () => T): T => store.runSessionTransaction(operation),
    prepare: service.prepare.bind(service), execute: service.execute.bind(service), onAccountChange: vi.fn(),
  };
  const bridge: any = new RemoteBridge(dependencies);
  bridges.push(bridge);
  bridge.owner = owner;
  bridge.registration = { deviceId: 'desktop', ...owner, metadataVersion: '1' };
  bridge.generation = '1';
  bridge.sameAccountAccess = true;
  remote.setWake(() => {});
  remote.put('settings:10001:personal', {
    enabled: true, name: 'Desktop', settingsVersion: '1',
    workspaces: [{ workspaceId: 'workspace', name: 'Folder', path: tmpdir(), available: true }],
  });
  return { db, store, remote, runtime, service, bridge, start, command, request, createSession, committedObservations, executionObservations, requestApi };
}

describe.each(['claim', 'reconcile'] as const)('mobile session creation through %s', path => {
  it.each(['create_session', 'send_message'])('rejects a mobile goal before reserving %s', type => {
    const f = fixture();
    const request = { ...f.request, type, payload: { ...f.request.payload, text: ' /goal start task' } };
    expect(() => f.service.prepare({ ...f.command, type, request, requestHash: payloadHash(request) }, owner, '/private/tmp')).toThrow();
    expect(f.db.prepare('SELECT count(*) AS n FROM cowork_sessions').get()).toEqual({ n: 0 });
    expect(f.start).not.toHaveBeenCalled();
  });

  it('commits the real session, ownership, run and inbox before notifying or executing, without replay on retries', async () => {
    const { db, remote, bridge, start, createSession, committedObservations, executionObservations, requestApi } = fixture();
    await bridge[path]();

    const entry = remote.get<InboxEntry>('inbox:command-1');
    expect(entry).toMatchObject({ state: 'applied', remoteSessionId: 'server-session', runId: 'server-run', result: { outcome: 'started' } });
    const localId = entry!.localSessionId!;
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(committedObservations).toEqual([expect.objectContaining({
      inTransaction: false,
      changes: { changedSessionIds: [localId], deletedSessionIds: [], affectedArtifactIds: [] },
      session: expect.objectContaining({ id: localId, title: '哈尔滨天气如何', agentId: AgentId.Main }),
      inbox: expect.objectContaining({ state: 'prepared', localSessionId: localId, remoteSessionId: 'server-session', runId: 'server-run' }),
      sync: expect.objectContaining({ local_id: localId, session_id: 'server-session', device_id: 'desktop' }),
      run: expect.objectContaining({ runId: 'server-run', status: 'starting' }), owner,
    })]);
    expect(executionObservations).toEqual([expect.objectContaining({
      inTransaction: false, sessionId: localId, runId: 'server-run', notificationCount: 1,
      inbox: expect.objectContaining({ state: 'executing' }),
    })]);
    if (path === 'reconcile') {
      const reconciliation = requestApi.mock.calls.find(call => call[1].endsWith('/reconcile'))!;
      expect(JSON.parse(String(reconciliation[2].body))).toMatchObject({
        claimId: 'lost-claim', observedExecution: 'not_started', requestExecutionPermit: true,
        localEvidence: { databaseHealthy: true, historyComplete: true, inboxPersisted: true, executionNeverStarted: true },
      });
      expect(JSON.parse(String(reconciliation[2].body))).not.toHaveProperty('claimToken');
    }

    await bridge.claim();
    await bridge.reconcile();
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(committedObservations).toHaveLength(1);
    expect(db.prepare('SELECT id FROM cowork_sessions').all()).toEqual([{ id: localId }]);
  });

  it('rolls back all preparation writes and emits no notification when inbox persistence fails', async () => {
    const { db, remote, bridge, start, createSession, committedObservations } = fixture();
    const put = remote.put.bind(remote);
    let wrotePreparedInbox = false;
    vi.spyOn(remote, 'put').mockImplementation((key, value) => {
      put(key, value);
      if (key === 'inbox:command-1' && (value as InboxEntry).state === 'prepared') {
        wrotePreparedInbox = true;
        throw new Error('Injected failure after persisting the prepared inbox');
      }
    });

    await bridge[path]();

    expect(wrotePreparedInbox).toBe(true);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    expect(committedObservations).toEqual([]);
    for (const table of ['cowork_sessions', 'cowork_session_ownership', 'remote_sync', 'remote_outbox', 'remote_projection']) {
      expect(db.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([]);
    }
    expect(remote.entries('run:')).toEqual([]);
    expect(remote.entries('agentExecution:')).toEqual([]);
    expect(remote.entries('origin:')).toEqual([]);
    expect(db.inTransaction).toBe(false);
    if (path === 'claim') {
      expect(remote.get<InboxEntry>('inbox:command-1')).toMatchObject({ state: 'rejected', localSessionId: null });
    } else expect(remote.get('inbox:command-1')).toBeNull();
  });
});

it.each([false, true])('classifies an explicit admission failure using the committed dispatch evidence (sent=%s)', async sent => {
  const { start, bridge, remote } = fixture();
  start.mockImplementation(async () => {
    if (sent) remote.markRunDispatched(currentRemoteExecution()!.preparedSessionId!);
    return { success: false };
  });
  await bridge.claim();
  const entry = remote.get<InboxEntry>('inbox:command-1');
  expect(entry?.state).toBe(sent ? 'unknown' : 'rejected');
  expect(start).toHaveBeenCalledOnce();
  if (!sent) expect(remote.run(entry!.localSessionId!)?.status).toBe('failed');
});

it('commits a pending permission receipt with its session projection before admitting a mobile turn', async () => {
  const { start, store, remote, bridge } = fixture();
  start.mockImplementation(async () => {
    const id = currentRemoteExecution()!.preparedSessionId!;
    const permissions = new DshSessionPermissionUpdate(() => store);
    const receipt = { preset: 'read-only', appliedSessions: ['native'] };
    const original = store.getSession(id, 0)?.permissionPreset;
    await expect(permissions.apply(id, 'native', 'read-only', async () => receipt, () => {}, () => {
      store.updateSession(id, { permissionPreset: 'read-only' });
      throw new Error('injected rollback');
    })).rejects.toThrow('injected rollback');
    expect(store.getSession(id, 0)?.permissionPreset).toBe(original);
    const pending = permissions.get(id)!;
    expect(pending.preset).toBe('read-only');
    permissions.confirm(id, pending, receipt, () => store.updateSession(id, { permissionPreset: 'read-only' }));
    expect(permissions.get(id)).toBeNull();
    expect(store.getSession(id, 0)?.permissionPreset).toBe('read-only');
    remote.markRunDispatched(id);
    return { success: true };
  });
  await bridge.claim();
  expect(remote.get<InboxEntry>('inbox:command-1')?.state).toBe('applied');
});

it.each([false, true])('acknowledges an async admission exception only before native dispatch (sent=%s)', async sent => {
  const { start, store, remote, bridge, requestApi } = fixture();
  start.mockImplementation(async () => {
    const id = currentRemoteExecution()!.preparedSessionId!;
    const submission = reserveCoworkInput(store, id, 'prompt').prepare(() => owner, undefined, true);
    if (sent) submission.options.remoteTurn!.beforeDispatch('native', submission.options.requestId!);
    await submission.awaitAdmission(Promise.reject(new Error('private preparation detail')));
    return { success: true };
  });
  await bridge.claim();
  const entry = remote.get<InboxEntry>('inbox:command-1')!;
  await expect(start.mock.results[0].value).rejects.toThrow(sent ? 'private preparation detail' : 'EXECUTION_FAILED');
  expect(entry.state).toBe(sent ? 'unknown' : 'rejected');
  if (!sent) {
    expect(remote.run(entry.localSessionId!)?.status).toBe('failed');
    const ack = requestApi.mock.calls.filter(([, path]) => path.endsWith('/ack')).at(-1)!;
    expect(JSON.parse(String(ack[2].body))).toMatchObject({ status: 'rejected', runId: entry.runId });
    const failure = JSON.parse(String(ack[2].body)).error;
    expect(failure.reason).toBe('EXECUTION_FAILED');
    expect(failure.message).not.toBe(failure.reason);
    expect(ack[2].body).not.toContain('private preparation detail');
    expect(() => remote.beginRun(entry.localSessionId!)).not.toThrow();
  }
});

it('rolls back a failed transcript page and recovers it once after reopening the SQLite file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-recovery-'));
  const file = join(dir, 'cowork.sqlite');
  try {
    const first = fixture(file);
    await first.bridge.claim();
    const id = first.remote.get<InboxEntry>('inbox:command-1')!.localSessionId!;
    first.store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' });
    first.store.addMessage(id, { type: 'user', content: 'prompt', metadata: { requestId: 'request' } });
    first.remote.put(`gatewayRun:${id}`, { gatewayBootId: DSH_REMOTE_BINDING_VERSION, runId: 'request', sessionKey: 'native', remoteRunId: 'server-run' });
    first.remote.updateRun(id, 'reconciling');
    const cursor = `dshReplayCursor:${id}:request`;
    const records = [{ type: 'assistant/message', seq: 4, data: { content: 'completed reply' } }];
    const client = { callOps: vi.fn(async (_action, input) => ({ status: 'succeeded', hasActiveRun: false,
      records: input.afterSeq < 4 ? records : [], hasMore: false })) } as unknown as DshTypertClient;
    function connect(f: ReturnType<typeof fixture>, fail: boolean) {
      const evidence = new DshRemoteTurnEvidence(() => f.store, () => client, (localId, native, request, page) => {
        applyDshTranscriptPage({ getSession: f.store.getSession.bind(f.store), getTranscriptPageRows: f.store.getTranscriptPageRows.bind(f.store), addMessage: f.store.addMessage.bind(f.store),
          updateSession: f.store.updateSession.bind(f.store), runSessionTransaction: f.store.runSessionTransaction.bind(f.store),
          updateMessageContent: (id, messageId, content, metadata) => { f.store.updateMessage(id, messageId, { content, metadata }); } },
        localId, native, request, page, () => {});
        if (fail) throw new Error('injected failure before committing the cursor');
      });
      f.runtime.querySessionRecovery = (localId, request, _pid, check) => evidence.query(localId, request, check);
    }
    connect(first, true);
    expect(await first.service.reconcileSession(id)).toBe(false);
    expect(first.remote.get(cursor)).toBeNull();
    expect(first.store.getSession(id)?.messages.map(message => message.type)).toEqual(['user']);
    expect(first.remote.run(id)?.status).toBe('reconciling');
    connect(first, false);
    first.db.exec("CREATE TEMP TRIGGER inject_terminal BEFORE UPDATE OF status ON cowork_sessions WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'terminal interrupted'); END");
    await expect(first.service.reconcileSession(id)).rejects.toThrow('terminal interrupted');
    expect(first.remote.get(cursor)).toBe(4);
    expect(first.remote.run(id)?.status).toBe('reconciling');
    first.bridge.stop();
    first.db.close();

    const next = fixture(file);
    connect(next, false);
    await expect(next.service.reconcileSession(id)).resolves.toBe(true);
    await expect(next.service.reconcileSession(id)).resolves.toBe(true);
    expect(next.remote.owner(id)).toEqual(owner);
    expect(next.store.getSession(id)?.messages.map(message => message.content)).toEqual(['prompt', 'completed reply']);
    expect(next.store.getSession(id)?.status).toBe('completed');
    expect(next.remote.run(id)?.status).toBe('succeeded');
    expect(next.remote.get(cursor)).toBe(4);
    expect(first.start).toHaveBeenCalledOnce();
    expect(next.start).not.toHaveBeenCalled();
    next.bridge.stop();
    next.db.close();
  } finally { await removeFixtureDirectory(dir); }
});

it('isolates local goal messages and lifecycle from the previous run and preserves the next real prompt after reopening', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-goal-'));
  const file = join(dir, 'cowork.sqlite');
  try {
    const first = fixture(file);
    await first.bridge.claim();
    const id = first.remote.get<InboxEntry>('inbox:command-1')!.localSessionId!;
    expect(() => first.service.assertLocalGoalAvailable(id)).toThrow();
    first.remote.updateRun(id, 'succeeded');
    const old = first.remote.run(id);
    const reservation = reserveCoworkInput(first.store, id, '/goal status');
    expect(reservation.localReservation).toBeUndefined();
    const capture = vi.fn();
    await reservation.captureInput(capture, () => true, () => first.remote.assertActor(id, owner));
    expect(capture).not.toHaveBeenCalled();
    expect(reservation.prepare(() => owner, 'goal', true).options).toEqual({ requestId: 'goal' });
    await withLocalGoalCommand(id, '/goal status', async () => {
      first.runtime.emit('sessionStatus', id, 'running');
      const message = first.store.addMessage(id, { type: 'user', content: '/goal status' });
      expect(message.metadata?.remoteCommandId).toBeUndefined();
      expect(message.metadata?.remoteRunId).toBeUndefined();
      first.runtime.emit('complete', id);
    });
    expect(first.remote.run(id)).toEqual(old);
    first.bridge.stop();
    first.db.close();
    const next = fixture(file);
    expect(next.remote.run(id)).toEqual(old);
    const real = reserveCoworkInput(next.store, id, 'next prompt');
    expect(real.localReservation?.runId).toBeTruthy();
    expect(real.localReservation?.runId).not.toBe(old?.runId);
    expect(() => next.service.assertLocalGoalAvailable(id)).toThrow();
  } finally { await removeFixtureDirectory(dir); }
});

it('keeps a local steer attached to its original request across SQLite reopen and excludes it from control RPCs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-steer-'));
  const file = join(dir, 'cowork.sqlite');
  try {
    const first = fixture(file);
    await first.bridge.claim();
    const id = first.remote.get<InboxEntry>('inbox:command-1')!.localSessionId!;
    first.store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' });
    const writeBinding = (sessionRun: string) => first.remote.put(`gatewayRun:${id}`, {
      gatewayBootId: DSH_REMOTE_BINDING_VERSION, runId: 'original', remoteRunId: sessionRun, sessionKey: 'native',
    });
    const before = new DshRemoteTurnEvidence(() => first.store, () => null);
    writeBinding('server-run');
    expect(before.bindDesktopSteer(id, 'native', 'original', 'ui')).toBeUndefined();
    first.remote.updateRun(id, 'succeeded');
    const localRun = first.remote.beginRun(id);
    writeBinding(localRun.runId);
    first.store.addMessage(id, { type: 'user', content: 'original', metadata: { requestId: 'original' } });
    const steer = before.bindDesktopSteer(id, 'native', 'original', 'ui');
    expect(steer).toMatch(/^desktop-steer-/u);
    expect(before.bindDesktopSteer(id, 'native', 'original', 'ui')).toBe(steer);
    const ackLost = before.bindDesktopSteer(id, 'native', 'original', 'lost');
    first.store.addMessage(id, { type: 'user', content: 'steer', metadata: { steer: true, parentRequestId: 'original', nativeSteerId: steer } });
    first.bridge.stop();
    first.db.close();
    const next = fixture(file);
    const callOps = vi.fn(async () => ({ status: 'succeeded', hasActiveRun: false, records: [
      { type: 'user/message', seq: 2, data: { source: { kind: 'user', rpcId: steer }, content: 'steer' } },
      { type: 'user/message', seq: 3, data: { source: { kind: 'user', rpcId: ackLost }, content: 'accepted before crash' } },
      { type: 'assistant/message', seq: 4, data: { content: 'done' } },
    ] }));
    const recovered = new DshRemoteTurnEvidence(() => next.store, () => ({ callOps }) as unknown as DshTypertClient,
      (_id, _native, request, page) => applyDshTranscriptPage({ remote: next.remote, getSession: next.store.getSession.bind(next.store), getTranscriptPageRows: next.store.getTranscriptPageRows.bind(next.store),
        addMessage: next.store.addMessage.bind(next.store), updateSession: vi.fn(), runSessionTransaction: next.store.runSessionTransaction.bind(next.store),
        updateMessageContent: vi.fn() }, id, 'dsh:native', request, page, () => {}));
    expect(await recovered.query(id, 'original', () => {})).toMatchObject({ status: 'succeeded' });
    expect(callOps).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ localSteerIds: [steer, ackLost] }), expect.anything());
    expect(next.store.getSession(id)?.messages.map(row => row.content)).toEqual(['original', 'steer', 'accepted before crash', 'done']);
    let steerActive = false;
    const observe = vi.fn();
    const lateCalls = vi.fn(async (_action: unknown, input: { requestId: string }) => ({
      accepted: true, status: input.requestId === ackLost && steerActive ? 'running' : 'succeeded', hasActiveRun: steerActive, records: [],
    }));
    const late = new DshRemoteTurnEvidence(() => next.store, () => ({ callOps: lateCalls }) as unknown as DshTypertClient);
    await late.reconcileDesktopSteer(id, 'original', ackLost!, () => {}, observe);
    expect(observe).not.toHaveBeenCalled();
    steerActive = true;
    await late.reconcileDesktopSteer(id, 'original', ackLost!, () => {}, observe);
    expect(observe).toHaveBeenCalledExactlyOnceWith(localRun.runId, expect.objectContaining({ runId: 'original', status: 'running' }));
    expect(next.remote.run(id)?.runId).toBe(localRun.runId);
    await late.reconcileDesktopSteer(id, 'original', 'foreign', () => {}, observe);
    expect(observe).toHaveBeenCalledOnce();
    await recovered.ownsInteraction(id, 'original', 'native', 'ask_user_question', 'call');
    expect(callOps).toHaveBeenLastCalledWith(expect.anything(), expect.not.objectContaining({ localSteerIds: expect.anything() }), expect.anything());
    await recovered.cancel(id);
    expect(callOps).toHaveBeenLastCalledWith(expect.anything(), expect.not.objectContaining({ localSteerIds: expect.anything() }), expect.anything());
  } finally { await removeFixtureDirectory(dir); }
});

it.each([DshRemoteTurnStatus.Succeeded, DshRemoteTurnStatus.Interrupted])('admits a desktop follow-up after the completed stream has a matching %s outcome', async status => {
  const { store, remote, runtime, service } = fixture();
  const session = store.createSession('Queued follow-up', tmpdir(), '', 'local');
  const id = session.id;
  const run = remote.beginRun(id);
  const requestId = 'original-request';
  remote.markRunDispatched(id);
  remote.updateRun(id, RemoteRunStatus.Running);
  remote.put(`gatewayRun:${id}`, { gatewayBootId: DSH_REMOTE_BINDING_VERSION,
    sessionKey: 'native', runId: requestId, remoteRunId: run.runId });
  store.updateSession(id, { status: CoworkSessionStatusValue.Completed });

  const native = { sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION,
    runId: requestId, status, hasActiveRun: false };
  const query = vi.fn<NonNullable<CoworkRuntime['querySessionRecovery']>>()
    .mockResolvedValueOnce({ ...native, runId: 'another-request' })
    .mockResolvedValueOnce({ ...native, hasActiveRun: true })
    .mockResolvedValueOnce(native);
  runtime.querySessionRecovery = query;
  const send = vi.fn(async () => {
    expect(remote.run(id)?.status).toBe(status);
    return { success: true };
  });
  const followUp = () => service.submit({ sessionId: id }, false, send);

  expect((await followUp()).success).toBe(false);
  expect((await followUp()).success).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Running);
  expect((await followUp()).success).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(id, requestId, undefined);
});

function detachedDesktopTurn(file?: string) {
  const f = fixture(file);
  const { store, remote, runtime } = f;
  const { id } = store.createSession('Lost browser stream', tmpdir(), '', 'local', [], AgentId.Main, '', { owner });
  const native = 'session-browser';
  const requestId = 'desktop-original';
  const run = remote.beginRun(id);
  remote.prepareLocalDispatch(id);
  remote.markExecutionDispatch(id, run.runId);
  const binding = { gatewayBootId: DSH_REMOTE_BINDING_VERSION, sessionKey: native, runId: requestId,
    remoteRunId: run.runId, transportStarted: true };
  remote.put(`gatewayRun:${id}`, binding);
  store.addMessage(id, { type: 'user', content: 'original', metadata: { requestId } });
  store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + native, status: CoworkSessionStatusValue.Error });
  remote.updateRun(id, RemoteRunStatus.Running);
  remote.updateLocalApprovalBlocker(id, 'question', run.runId, true);
  remote.updateLocalApprovalBlocker(id, 'question', null, false);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.WaitingLocal);
  runtime.isSessionActive = vi.fn(() => false);
  const terminal = { ...binding, status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false };
  return { ...f, id, native, requestId, run, binding, terminal };
}

function closingDesktopFixture() {
  const f = detachedDesktopTurn();
  f.store.updateSession(f.id, { status: CoworkSessionStatusValue.Completed });
  f.remote.updateRun(f.id, RemoteRunStatus.Running);
  const send = vi.fn(async () => ({ success: true }));
  const submit = () => f.service.submit({ sessionId: f.id, submissionId: 'queued', prompt: 'continue' }, false, send);
  return { ...f, submit, send };
}

function childRecoveryRuntime(store: CoworkStore, journal: ReturnType<typeof childJournal>, stream?: object) {
  const promptSession = vi.fn();
  const callOps = vi.fn(async (action: string, params: { confirmChildren?: object }, signal: AbortSignal, check?: () => void) => {
    signal.throwIfAborted();
    check?.();
    if (action !== DshOpsAction.InspectRemoteTurn && action !== DshOpsAction.CancelDesktopTurn
      && action !== DshOpsAction.InspectDesktopTurn) throw new Error('Unexpected recovery operation ' + action);
    return remoteTurnOperation(journal.ctx, params, action === DshOpsAction.CancelDesktopTurn, action !== DshOpsAction.InspectRemoteTurn);
  });
  const client = { callOps, promptSession, ...stream } as unknown as DshTypertClient;
  const adapter = new DshRuntimeAdapter({
    store: {
      remote: store.remote, remoteCreationOwner: () => owner, desktopStopRoute: () => RemoteEnvironment.Test,
      runSessionTransaction: operation => store.runSessionTransaction(operation),
      getSession: (id, limit) => store.getSession(id, limit),
      addMessage: (...args) => store.addMessage(...args),
      updateMessageContent: (id, messageId, content, metadata) => store.updateMessage(id, messageId, { content, metadata }),
      updateSession: (id, updates) => store.updateSession(id, updates),
    },
    hostManager: { start: vi.fn(), isReady: () => true, getClient: () => client, bindSessionContext: vi.fn(), deleteSessionFiles: vi.fn() },
  });
  const service = new SessionCommandService(store, adapter, () => owner, {
    gate: new OwnershipOperationGate(), canRecover: () => true, recoveryTarget: () => RemoteEnvironment.Test,
  });
  return { adapter, service, callOps, promptSession };
}

it('stops a live request once and permits only a new follow-up after the last child reply', async () => {
  const { store, remote, id, requestId } = closingDesktopFixture();
  const journal = childJournal(stopped, true);
  const end = journal.events.splice(-2);
  const aborted = Promise.withResolvers<void>();
  const prompted = Promise.withResolvers<void>();
  journal.parent.status = DshRemoteTurnStatus.Running;
  const cancel = vi.fn(() => {
    journal.parent.status = CoworkSessionStatusValue.Idle;
    journal.events.push(...end);
    aborted.resolve();
  });
  Object.assign(journal.parent, { cancel });
  const { adapter, service, promptSession } = childRecoveryRuntime(store, journal, {
    onWaterfall: () => () => undefined,
    async *followSession() {
      await aborted.promise;
      yield { type: 'event', event: { seq: 1, type: 'turn/start', data: { turn: 2 } } };
      yield { type: 'event', event: end.at(-1) };
    },
  });
  promptSession.mockImplementationOnce(async () => { prompted.resolve(); return { accepted: true }; });
  try {
    const stream = adapter.continueSession(id, 'original', {
      requestId, skipInitialUserMessage: true, localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() },
    });
    await Promise.race([prompted.promise, stream]);
    const attempts = [adapter.stopDesktopSession(id), adapter.stopDesktopSession(id)];
    await stream;
    expect(await Promise.all(attempts)).toEqual([true, true]);
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: 'user' }, { keepInbox: true });
    expect(journal.splice).toHaveBeenCalledOnce();
    expect(adapter.isSessionActive(id)).toBe(false);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
    expect(store.getSession(id)?.status).toBe(CoworkSessionStatusValue.Idle);
    const send = vi.fn(async () => ({ success: true }));
    expect(await service.submit({ sessionId: id, prompt: 'next' }, false, send)).toEqual({ success: true });
    expect(send).toHaveBeenCalledOnce();
    expect(promptSession).toHaveBeenCalledOnce();
  } finally { service.recovery.dispose(); }
});

it.each([
  { scenario: 'stop', stop: true, createJournal: () => childJournal(stopped) },
  { scenario: 'delayed reply', stop: false, createJournal: () => childJournal(delayed) },
  { scenario: 'sibling reply', stop: false, createJournal: siblingReplyFixture },
])('upgrades a blocked desktop journal on readiness without user input or replay, $scenario', async ({ stop, createJournal }) => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-child-upgrade-'));
  onTestFinished(() => removeFixtureDirectory(dir));
  const file = join(dir, 'cowork.sqlite');
  const old = detachedDesktopTurn(file);
  const { id, requestId, native, run } = old;
  const journal = createJournal();
  old.store.updateSession(id, { status: stop ? CoworkSessionStatusValue.Idle : CoworkSessionStatusValue.Completed });
  old.remote.updateRun(id, RemoteRunStatus.Reconciling);
  if (stop) old.remote.put(`desktopStop:${id}`, { owner, route: RemoteEnvironment.Test, runId: run.runId, nativeId: native, requestId });
  old.remote.put(`pendingRunStop:${id}`, { owner, targetId: RemoteEnvironment.Test, runId: run.runId });
  const original = old.store.getSession(id)!;
  expect(historyRecoveryToken(old.store, original, owner, 'epoch')).toBeTruthy();
  old.bridge.stop();
  old.db.close();

  const upgraded = fixture(file);
  const { remote, store } = upgraded;
  const { service, callOps, promptSession } = childRecoveryRuntime(store, journal);
  const expected = stop ? RemoteRunStatus.Cancelled : RemoteRunStatus.Interrupted;
  try {
    expect(remote.isPriorDesktopDispatch(id, run.runId)).toBe(true);
    service.recovery.gatewayReady();
    service.recovery.gatewayReady();
    await vi.waitFor(() => expect(remote.run(id)?.status).toBe(expected));
    expect(await Promise.all([service.reconcileSession(id), service.reconcileSession(id)])).toEqual([true, true]);
    expect(remote.get(`desktopStop:${id}`)).toBeNull();
    expect(remote.get(`pendingRunStop:${id}`)).toBeNull();
    expect(store.getSession(id)?.messages).toEqual(original.messages);
    expect(store.getSession(id)?.status).toBe(CoworkSessionStatusValue.Idle);
    expect(historyRecoveryToken(store, store.getSession(id)!, owner, 'epoch')).toBeUndefined();
    expect(journal.append).toHaveBeenCalledTimes(stop ? 1 : 0);
    expect(callOps.mock.calls.filter(([, params]) => params.confirmChildren)).toHaveLength(1);
    expect(callOps.mock.calls.some(([action]) => action === DshOpsAction.CancelRemoteTurn)).toBe(false);
    expect(promptSession).not.toHaveBeenCalled();
  } finally { service.recovery.dispose(); }
  upgraded.bridge.stop();
  upgraded.db.close();
  const next = fixture(file);
  expect(next.remote.run(id)?.status).toBe(expected);
  const send = vi.fn(async () => ({ success: true }));
  expect(await next.service.submit({ sessionId: id, prompt: 'new instruction' }, false, send)).toEqual({ success: true });
  expect(send).toHaveBeenCalledOnce();
  expect(next.store.getSession(id)?.messages).toEqual(original.messages);
});

it('recovers a completed desktop stream with delayed child messages before restarting the app', async () => {
  const { store, remote, id } = closingDesktopFixture();
  const journal = childJournal(delayed, true);
  const { service, promptSession } = childRecoveryRuntime(store, journal);
  try {
    expect(await service.reconcileSession(id)).toBe(true);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Interrupted);
    expect(store.getSession(id)?.status).toBe(CoworkSessionStatusValue.Idle);
    expect(promptSession).not.toHaveBeenCalled();
    expect(journal.splice).not.toHaveBeenCalled();
  } finally { service.recovery.dispose(); }
});

it('rechecks sibling replies once and admits only the new desktop instruction after recovery', async () => {
  const { store, remote, id } = closingDesktopFixture();
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  const journal = siblingReplyFixture();
  const { service, callOps, promptSession } = childRecoveryRuntime(store, journal);
  const send = vi.fn(async () => ({ success: true }));
  try {
    journal.agent.status = DshRemoteTurnStatus.Running;
    expect(await service.submit({ sessionId: id, prompt: 'blocked' }, false, send)).toMatchObject({ recoveryRequired: true });
    expect(send).not.toHaveBeenCalled();
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    journal.agent.status = CoworkSessionStatusValue.Idle;
    callOps.mockClear();
    expect(await Promise.all([service.reconcileSession(id), service.reconcileSession(id)])).toEqual([true, true]);
    expect(callOps.mock.calls.filter(([, params]) => params.confirmChildren)).toHaveLength(1);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Interrupted);
    expect(promptSession).not.toHaveBeenCalled();
    expect(await service.submit({ sessionId: id, prompt: 'next' }, false, send)).toEqual({ success: true });
    expect(send).toHaveBeenCalledOnce();
  } finally { service.recovery.dispose(); }
});

it('recovers a waiting desktop only after all local decisions have cleared', async () => {
  const { store, remote, id, run } = detachedDesktopTurn();
  const { service, promptSession } = childRecoveryRuntime(store, childJournal(delayed));
  try {
    remote.updateLocalApprovalBlocker(id, 'approval', run.runId, true);
    expect(await service.reconcileSession(id)).toBe(false);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.WaitingLocal);
    remote.updateLocalApprovalBlocker(id, 'approval', null, false);
    expect(await service.reconcileSession(id)).toBe(true);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Interrupted);
    expect(promptSession).not.toHaveBeenCalled();
  } finally { service.recovery.dispose(); }
});

it('resumes an existing stop when the UI is idle but the run still says running', async () => {
  const { store, remote, id, native, requestId, run } = closingDesktopFixture();
  store.updateSession(id, { status: CoworkSessionStatusValue.Idle });
  remote.put(`desktopStop:${id}`, { owner, route: RemoteEnvironment.Test, runId: run.runId, nativeId: native, requestId });
  const journal = childJournal(stopped);
  const { service, promptSession } = childRecoveryRuntime(store, journal);
  try {
    expect(await service.reconcileSession(id)).toBe(true);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
    expect(journal.append).toHaveBeenCalledOnce();
    expect(promptSession).not.toHaveBeenCalled();
  } finally { service.recovery.dispose(); }
});

it('does not accept a cancellation with an active queue as a stop receipt', async () => {
  const { store, remote, id } = detachedDesktopTurn();
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  const { service, adapter, callOps } = childRecoveryRuntime(store, childJournal(stopped));
  const active = { status: DshRemoteTurnStatus.Cancelled, hasActiveRun: true, pendingItem: 'original' };
  try {
    callOps.mockResolvedValueOnce(active);
    expect(await adapter.cancelSessionConfirmed(id)).toBe(false);
    callOps.mockResolvedValueOnce({ status: DshRemoteTurnStatus.Cancelled });
    expect(await adapter.cancelSessionConfirmed(id)).toBe(false);
    callOps.mockResolvedValueOnce({ status: DshRemoteTurnStatus.Running, hasActiveRun: true }).mockResolvedValueOnce(active);
    expect(await adapter.cancelSessionConfirmed(id)).toBe(false);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
  } finally { service.recovery.dispose(); }
});

it('revalidates a lost child receipt on restart and keeps competing stop or approval records intact', async () => {
  const { store, remote, id, native, requestId, run } = detachedDesktopTurn();
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  remote.put(`desktopStop:${id}`, { owner, route: RemoteEnvironment.Test, runId: run.runId, nativeId: native, requestId });
  const journal = childJournal(stopped);
  expect((await journal.confirm()).status).toBe(DshRemoteTurnStatus.Cancelled);
  const { service, promptSession } = childRecoveryRuntime(store, journal);
  const quit = { owner, targetId: RemoteEnvironment.Test, runId: run.runId };
  try {
    remote.put(`pendingRunStop:${id}`, { ...quit, runId: 'other' });
    expect(await service.reconcileSession(id)).toBe(false);
    expect(remote.get(`pendingRunStop:${id}`)).toEqual({ ...quit, runId: 'other' });
    remote.put(`pendingRunStop:${id}`, quit);
    remote.updateLocalApprovalBlocker(id, 'approval', run.runId, true);
    expect(await service.reconcileSession(id)).toBe(false);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.WaitingLocal);
    expect(remote.get(`desktopStop:${id}`)).toBeTruthy();
    remote.updateLocalApprovalBlocker(id, 'approval', null, false);
    expect(await service.reconcileSession(id)).toBe(true);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
    expect(remote.get(`pendingRunStop:${id}`)).toBeNull();
    expect(journal.append).toHaveBeenCalledOnce();
    expect(promptSession).not.toHaveBeenCalled();
  } finally { service.recovery.dispose(); }
});

it('joins a slow pending stop, keeps new sends blocked, and accepts its eventual receipt once', async () => {
  const { store, remote, id, native, requestId, run } = detachedDesktopTurn();
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  remote.put(`desktopStop:${id}`, { owner, route: RemoteEnvironment.Test, runId: run.runId, nativeId: native, requestId });
  const journal = childJournal(stopped);
  const flush = Promise.withResolvers<boolean>();
  journal.flush.mockImplementationOnce(() => flush.promise);
  const { service, promptSession, callOps } = childRecoveryRuntime(store, journal);
  try {
    const send = vi.fn(async () => ({ success: true }));
    const first = service.reconcileSession(id);
    expect(service.reconcileSession(id)).toBe(first);
    expect(await first).toBe(false);
    expect((await service.submit({ sessionId: id, prompt: 'new' }, false, send)).success).toBe(false);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    expect(send).not.toHaveBeenCalled();
    expect(callOps).toHaveBeenCalledTimes(2);
    flush.resolve(true);
    await vi.waitFor(() => expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled));
    expect(journal.append).toHaveBeenCalledOnce();
    expect(promptSession).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  } finally { flush.resolve(true); service.recovery.dispose(); }
});

it('never releases idle child evidence when desktop authority is missing or changes during inspection', async () => {
  const { store, remote, id, run, binding } = detachedDesktopTurn();
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  const journal = childJournal(delayed);
  const { service, promptSession } = childRecoveryRuntime(store, journal);
  try {
    for (const [key, value] of [
      [`pendingRunStop:${id}`, { owner, targetId: 'other', runId: run.runId }],
      [`pendingRunStop:${id}`, { owner, targetId: RemoteEnvironment.Test, runId: 'other' }],
      [`runCommand:${id}`, 'mobile'],
    ] as const) {
      remote.put(key, value);
      expect(await service.reconcileSession(id)).toBe(false);
      expect(remote.get(key)).toEqual(value);
      remote.remove(key);
    }
    journal.childHandle.read.mockImplementationOnce(async () => {
      remote.put(`gatewayRun:${id}`, { ...binding, runId: 'successor' });
      return { events: journal.childEvents };
    });
    expect(await service.reconcileSession(id)).toBe(false);
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    expect(promptSession).not.toHaveBeenCalled();
    expect(journal.append).not.toHaveBeenCalled();
  } finally { service.recovery.dispose(); }
});

it('uses the same idle proof before deleting an unresolved local desktop history', async () => {
  const { store, remote, id, db } = detachedDesktopTurn();
  // This fixture intentionally omits unrelated memory and artifact tables.
  vi.spyOn(store, 'deleteSession').mockImplementation(sessionId => {
    expect(remote.run(sessionId)?.status).toBe(RemoteRunStatus.Interrupted);
    db.prepare('DELETE FROM cowork_sessions WHERE id=?').run(sessionId);
    return [];
  });
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  const { adapter, service, promptSession } = childRecoveryRuntime(store, childJournal(delayed));
  const cancel = vi.spyOn(adapter, 'cancelSessionConfirmed');
  try {
    const deletion = new SessionDeletionService(store, adapter, vi.fn(), () => owner, undefined, sessionId => service.reconcileSession(sessionId));
    await deletion.deleteLocal(id);
    expect(store.getSession(id)).toBeNull();
    expect(cancel).not.toHaveBeenCalled();
    expect(promptSession).not.toHaveBeenCalled();
  } finally { service.recovery.dispose(); }
});

it('holds one desktop follow-up across a late native completion and never retries the dispatch', async () => {
  const { service, runtime, terminal, submit, send, id, remote } = closingDesktopFixture();
  const query = vi.fn().mockResolvedValueOnce({ ...terminal, status: DshRemoteTurnStatus.Running, hasActiveRun: true })
    .mockResolvedValue(terminal);
  runtime.querySessionRecovery = query;
  const result = submit();
  expect(service.isSubmitting(id)).toBe(true);
  expect((await submit()).success).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(await result).toEqual({ success: true });
  expect(query).toHaveBeenCalledTimes(2);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Succeeded);
  expect(send).toHaveBeenCalledOnce();
  expect(service.isSubmitting(id)).toBe(false);
});

it('a closing local stream releases a follow-up only after the exact terminal and adapter cleanup', async () => {
  const { runtime, submit, send, id, requestId } = closingDesktopFixture();
  runtime.isSessionActive = () => true;
  const result = submit();
  runtime.emit('runTermination', id, requestId, RemoteRunStatus.Succeeded);
  expect(send).not.toHaveBeenCalled();
  runtime.isSessionActive = () => false;
  expect(await result).toEqual({ success: true });
  expect(send).toHaveBeenCalledOnce();
});

it('stop cancels a waiting follow-up even when the original completion arrives afterwards', async () => {
  const { runtime, service, submit, send, id, requestId } = closingDesktopFixture();
  runtime.isSessionActive = () => true;
  const result = submit();
  service.cancelPendingFollowUp(id);
  runtime.isSessionActive = () => false;
  runtime.emit('runTermination', id, requestId, RemoteRunStatus.Succeeded);
  expect(await result).toMatchObject({ success: false, cancelled: true });
  expect(send).not.toHaveBeenCalled();
  expect(service.isSubmitting(id)).toBe(false);
});

it('never transfers waiting input to another run, even if the successor also finished', async () => {
  const { remote, runtime, id, submit, send } = closingDesktopFixture();
  runtime.isSessionActive = () => true;
  const result = submit();
  remote.updateRun(id, RemoteRunStatus.Succeeded);
  remote.beginRun(id);
  remote.updateRun(id, RemoteRunStatus.Succeeded);
  runtime.isSessionActive = () => false;
  expect((await result).success).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it('keeps an unproven follow-up unsent and never surfaces the remote protocol busy code', async () => {
  const { runtime, submit, send, terminal, remote, id } = closingDesktopFixture();
  const query = vi.fn().mockResolvedValueOnce({ ...terminal, sessionKey: 'other' })
    .mockResolvedValue({ ...terminal, hasActiveRun: true });
  runtime.querySessionRecovery = query;
  expect(await submit()).toMatchObject({ success: false, error: expect.not.stringContaining('REMOTE_SESSION_BUSY') });
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Running);
  expect(send).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledTimes(2);
});

it('a stop issued while the observation opens cannot be overwritten by its late receipt', async () => {
  const { id, runtime, remote, service, binding, run } = closingDesktopFixture();
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  const opening = Promise.withResolvers<boolean>();
  runtime.querySessionRecovery = vi.fn().mockResolvedValue({ ...binding, status: DshRemoteTurnStatus.Running, hasActiveRun: true });
  runtime.restoreSessionObservation = vi.fn(() => opening.promise);
  const result = service.reconcileSession(id);
  await vi.waitFor(() => expect(runtime.restoreSessionObservation).toHaveBeenCalledOnce());
  remote.put(`desktopStop:${id}`, { runId: run.runId, requestId: binding.runId });
  opening.resolve(true);
  expect(await result).toBe(false);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
});

it('recovers a detached desktop question only after the original native turn ends and replays its missing reply once', async () => {
  const { id, native, requestId, store, remote, runtime, service } = detachedDesktopTurn();
  const toolName = 'mcp__lobster-browser__list_pages';
  store.addMessage(id, { type: 'tool_use', content: toolName, metadata: { seq: 128, toolUseId: 'call', dshSessionId: native } });
  const changed = vi.fn();
  const callOps = vi.fn().mockResolvedValueOnce({ status: DshRemoteTurnStatus.Running, hasActiveRun: true, records: [] })
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false, records: [
      { type: 'tool/call', seq: 128, data: { name: toolName, callId: 'call' } },
      { type: 'tool/result', seq: 129, data: { message: { callId: 'call', content: 'page closed' } } },
      { type: 'tool/call', seq: 133, data: { name: toolName, callId: 'second-call' } },
      { type: 'assistant/message', seq: 548, data: { message: { content: 'recovered reply' } } },
    ] });
  const evidence = new DshRemoteTurnEvidence(() => store, () => ({ callOps }) as unknown as DshTypertClient,
    (session, nativeId, request, events) => applyDshTranscriptPage({
      remote, getSession: store.getSession.bind(store), getTranscriptPageRows: store.getTranscriptPageRows.bind(store),
      addMessage: store.addMessage.bind(store), updateSession: store.updateSession.bind(store),
      runSessionTransaction: store.runSessionTransaction.bind(store), updateMessageContent: vi.fn(),
    }, session, DSH_SESSION_ID_PREFIX + nativeId, request, events, changed));
  runtime.querySessionRecovery = (session, request, _pid, check) => evidence.query(session, request, check);
  const send = vi.fn(async () => ({ success: true }));
  expect((await service.submit({ sessionId: id }, false, send)).success).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.WaitingLocal);
  expect(await service.reconcileSession(id)).toBe(true);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Succeeded);
  expect(store.getSession(id)?.status).toBe(CoworkSessionStatusValue.Completed);
  expect(remote.get(`dshReplayCursor:${id}:${requestId}`)).toBe(548);
  const messages = store.getSession(id)?.messages;
  expect(messages?.map(message => message.content)).toEqual(['original', toolName, 'page closed', toolName, 'recovered reply']);
  expect(messages?.[3].metadata?.isDshReplay).toBeUndefined();
  expect(changed.mock.calls[1][0].metadata).toMatchObject({ seq: 133, isDshReplay: true });
  expect(store.hasStoredMessage(buildExternalDshMessageId(native, 133, DshExternalMessagePartKind.ToolUse))).toBe(true);
  expect(store.hasStoredMessage(buildExternalDshMessageId(native, 548, DshExternalMessagePartKind.Assistant))).toBe(true);
  expect(changed).toHaveBeenCalledTimes(3);
  expect(await service.submit({ sessionId: id }, false, send)).toEqual({ success: true });
  expect(send).toHaveBeenCalledOnce();
  expect(callOps).toHaveBeenCalledTimes(2);
});

it('treats an external end as a hint and verifies the bound desktop request before releasing a stale wait', async () => {
  const { id, terminal, store, runtime, remote } = detachedDesktopTurn();
  store.updateSession(id, { status: CoworkSessionStatusValue.Completed });
  const query = vi.fn().mockResolvedValue(terminal);
  runtime.querySessionRecovery = query;
  runtime.emit('runTermination', id, '', RemoteRunStatus.Failed);
  await vi.waitFor(() => expect(remote.run(id)?.status).toBe(RemoteRunStatus.Succeeded));
  expect(query).toHaveBeenCalledExactlyOnceWith(id, terminal.runId, undefined, expect.any(Function));
});

it('does not recover a mobile command, a pending stop, a native decision or a different native session', async () => {
  const { id, terminal, runtime, remote, service, store } = detachedDesktopTurn();
  const query = vi.fn().mockResolvedValue(terminal);
  runtime.querySessionRecovery = query;
  for (const key of ['runCommand', 'pendingRunStop', 'desktopStop']) {
    remote.put(`${key}:${id}`, 'pending');
    runtime.emit('runTermination', id, '', RemoteRunStatus.Succeeded);
    expect(await service.reconcileSession(id)).toBe(false);
    remote.remove(`${key}:${id}`);
  }
  runtime.getPendingQuestions = vi.fn().mockReturnValueOnce([{ sessionId: id }]).mockReturnValue([]);
  expect(await service.reconcileSession(id)).toBe(false);
  runtime.listPendingPermissions = vi.fn().mockReturnValueOnce([{ sessionId: id }]).mockReturnValue([]);
  expect(await service.reconcileSession(id)).toBe(false);
  store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + 'different' });
  expect(await service.reconcileSession(id)).toBe(false);
  expect(query).not.toHaveBeenCalled();
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.WaitingLocal);
});

it('ignores late proof after an account transition or replacement run, and coalesces concurrent probes', async () => {
  const { id, terminal, runtime, remote, store } = detachedDesktopTurn();
  let generation = 1;
  const service = new SessionCommandService(store, runtime, () => owner, { getGeneration: () => generation });
  const query = vi.fn().mockResolvedValue(terminal);
  runtime.querySessionRecovery = query;
  const first = service.reconcileSession(id);
  expect(service.reconcileSession(id)).toBe(first);
  generation++;
  expect(await first).toBe(false);
  expect(query).toHaveBeenCalledOnce();
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.WaitingLocal);
  const second = service.reconcileSession(id);
  remote.updateRun(id, RemoteRunStatus.Interrupted);
  const replacement = remote.beginRun(id);
  expect(await second).toBe(false);
  expect(remote.run(id)).toEqual(replacement);
  expect(store.getSession(id)?.status).toBe(CoworkSessionStatusValue.Error);
});

it('preserves live turns, pending decisions, mismatched proofs and concurrent changes during detached recovery', async () => {
  const { id, terminal, runtime, remote, service, run, store } = detachedDesktopTurn();
  const query = vi.fn().mockResolvedValue(terminal);
  runtime.querySessionRecovery = query;
  runtime.isSessionActive = () => true;
  expect(await service.reconcileSession(id)).toBe(false);
  runtime.isSessionActive = () => false;
  remote.updateLocalApprovalBlocker(id, 'pending', run.runId, true);
  expect(await service.reconcileSession(id)).toBe(false);
  expect(query).not.toHaveBeenCalled();
  remote.updateLocalApprovalBlocker(id, 'pending', null, false);
  for (const patch of [{ runId: 'different' }, { sessionKey: 'different' }, { gatewayBootId: 'legacy' },
    { hasActiveRun: true }, { hasActiveRun: undefined }, { status: DshRemoteTurnStatus.Unknown }]) {
    query.mockResolvedValueOnce({ ...terminal, ...patch });
    expect(await service.reconcileSession(id)).toBe(false);
  }
  const pending = service.reconcileSession(id);
  remote.updateLocalApprovalBlocker(id, 'new', run.runId, true);
  expect(await pending).toBe(false);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.WaitingLocal);
  remote.updateLocalApprovalBlocker(id, 'new', null, false);
  remote.updateRun(id, RemoteRunStatus.Running);
  expect(await service.reconcileSession(id)).toBe(true);
  expect(store.getSession(id)?.status).toBe(CoworkSessionStatusValue.Completed);
});

it('acknowledges an engine-confirmed stop after committing the idle session and clearing the stop intent', async () => {
  const { bridge, store, remote, db } = fixture();
  await bridge.claim();
  const id = remote.get<InboxEntry>('inbox:command-1')!.localSessionId!;
  const requestId = 'original';
  store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + 'native', status: CoworkSessionStatusValue.Running });
  remote.put(`gatewayRun:${id}`, { gatewayBootId: DSH_REMOTE_BINDING_VERSION,
    sessionKey: 'native', runId: requestId, remoteRunId: remote.run(id)!.runId });
  const client = { callOps: vi.fn(async () => ({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false })) } as unknown as DshTypertClient;
  const onCommit = vi.fn();
  const stop = new DshDesktopStop({
    store: () => remote, runSessionTransaction: operation => store.runSessionTransaction(operation),
    owner: () => owner, route: () => RemoteEnvironment.Test, client: () => client,
    evidence: new DshRemoteTurnEvidence(() => store, () => client),
    settle: (sessionId, _, status) => {
      remote.updateRun(sessionId, status);
      store.updateSession(sessionId, { status: CoworkSessionStatusValue.Idle });
      remote.afterCommit(() => onCommit(db.inTransaction, remote.get(`desktopStop:${id}`), store.getSession(id, 0)?.status));
    },
  });

  expect(await stop.request(id, requestId)).toBe(true);
  expect(onCommit).toHaveBeenCalledExactlyOnceWith(false, null, CoworkSessionStatusValue.Idle);
  expect(remote.run(id)?.status).toBe(DshRemoteTurnStatus.Cancelled);
});

it('finalizes a verified late child notice once even if the parent turn number did not advance', async () => {
  const { remote, store, requestId, id } = closingDesktopFixture();
  const callOps = vi.fn()
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Running, turn: 2 })
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Running, turn: 2, canFinalizeStop: true })
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
  const client = { callOps } as unknown as DshTypertClient;
  const stop = new DshDesktopStop({
    store: () => remote, runSessionTransaction: operation => store.runSessionTransaction(operation),
    owner: () => owner, route: () => RemoteEnvironment.Test, client: () => client,
    evidence: new DshRemoteTurnEvidence(() => store, () => client),
    settle: (sessionId, _, status) => remote.updateRun(sessionId, status),
  });
  expect(await stop.request(id, requestId)).toBe(true);
  expect(callOps.mock.calls.map(([action]) => action)).toEqual([
    DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectDesktopTurn, DshOpsAction.CancelDesktopTurn,
  ]);
  expect(remote.get(`desktopStop:${id}`)).toBeNull();
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
});

const returnedInput = {
  status: DshRemoteTurnStatus.Cancelled, turn: 2, hasActiveRun: true, pendingItem: 'unopened',
  activity: { nextTurn: 1, nextStep: 0, children: 0 },
};
const withdrawn = { status: DshRemoteTurnStatus.Cancelled, turn: 2, hasActiveRun: false };

it('keeps the desktop in stopping state between a live stream abort and durable inbox confirmation', async () => {
  const { store, remote, id, requestId } = closingDesktopFixture();
  const abort = Promise.withResolvers<void>();
  const flushed = Promise.withResolvers<void>();
  const prompted = Promise.withResolvers<void>();
  const client = {
    promptSession: async () => { prompted.resolve(); return { accepted: true }; },
    onWaterfall: vi.fn(() => () => undefined),
    async *followSession() {
      await abort.promise;
      yield { type: 'event', event: { seq: 1, type: 'turn/start', data: { turn: 2 } } };
      yield { type: 'event', event: { seq: 2, type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } } };
    },
    callOps: vi.fn(async (action: string, params?: { confirmReturnedInput?: object }) => {
      if (action === DshOpsAction.CancelDesktopTurn) {
        if (!params?.confirmReturnedInput) {
          abort.resolve();
          return returnedInput;
        }
        await flushed.promise;
      }
      return { ...withdrawn, records: [], hasMore: false };
    }),
  };
  const adapter = new DshRuntimeAdapter({
    store: {
      remote, remoteCreationOwner: () => owner, runSessionTransaction: operation => store.runSessionTransaction(operation),
      getSession: (sessionId, limit) => store.getSession(sessionId, limit),
      addMessage: (...args) => store.addMessage(...args),
      updateMessageContent: (sessionId, messageId, content, metadata) => store.updateMessage(sessionId, messageId, { content, metadata }),
      updateSession: (sessionId, updates) => store.updateSession(sessionId, updates),
    },
    hostManager: { start: vi.fn(), isReady: () => true, getClient: () => client as unknown as DshTypertClient,
      bindSessionContext: vi.fn(), deleteSessionFiles: vi.fn() },
  });
  const status = vi.fn();
  const usage = vi.fn();
  adapter.on('sessionStatus', status);
  adapter.on('sessionStopped', usage);
  const stream = adapter.continueSession(id, 'original', {
    requestId, skipInitialUserMessage: true, localTurnEvidence: { beforeDispatch: vi.fn(), onAccepted: vi.fn() },
  });
  await Promise.race([prompted.promise, stream]);
  const stopping = adapter.stopDesktopSession(id);
  await stream;
  expect(usage).toHaveBeenCalledOnce();
  expect(status).not.toHaveBeenCalledWith(id, CoworkSessionStatusValue.Idle);
  expect(store.getSession(id, 0)?.status).toBe(CoworkSessionStatusValue.Running);
  expect(remote.get(`desktopStop:${id}`)).toBeTruthy();
  flushed.resolve();
  expect(await stopping).toBe(true);
  expect(usage).toHaveBeenCalledOnce();
  expect(status).toHaveBeenLastCalledWith(id, CoworkSessionStatusValue.Idle);
  expect(remote.get(`desktopStop:${id}`)).toBeNull();
});

function stoppedDesktopFixture(file?: string, beforeOfflineSettle?: () => Promise<void>) {
  const original = detachedDesktopTurn(file);
  const { id, requestId, native, run, binding } = original;
  const intent = { owner, route: RemoteEnvironment.Test, requestId, nativeId: native, runId: run.runId };
  original.remote.put(`desktopStop:${id}`, intent);
  original.remote.updateRun(id, RemoteRunStatus.Reconciling);
  original.store.updateSession(id, { status: CoworkSessionStatusValue.Idle });
  if (file) {
    original.bridge.stop();
    original.db.close();
  }
  const { remote, store, service } = file ? fixture(file) : original;
  const callOps = vi.fn().mockResolvedValueOnce(returnedInput).mockResolvedValue(withdrawn);
  const client = { callOps } as unknown as DshTypertClient;
  const actor = vi.fn(() => owner);
  const stop = new DshDesktopStop({
    store: () => remote, runSessionTransaction: operation => store.runSessionTransaction(operation),
    owner: actor, route: () => intent.route, client: () => client,
    beforeOfflineSettle,
    evidence: new DshRemoteTurnEvidence(() => store, () => client),
    settle: (sessionId, _, status) => remote.updateRun(sessionId, status),
  });
  return { remote, store, service, id, requestId, native, run, binding, stop, intent, actor, callOps,
    resume: () => stop.resumePending(id, requestId, () => {}) };
}

it('automatically recovers a persisted desktop stop after restart before any send and keeps the existing history', async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-returned-input-'));
  onTestFinished(() => removeFixtureDirectory(dir));
  const { stop, resume, callOps, remote, store, id, native, requestId, run, service } = stoppedDesktopFixture(join(dir, 'cowork.sqlite'));
  expect(remote.isPriorDesktopDispatch(id, run.runId)).toBe(true);
  const original = store.getSession(id)!.messages;
  stop.recover();
  stop.recover();
  await vi.waitFor(() => expect(remote.get(`desktopStop:${id}`)).toBeNull());
  expect(callOps.mock.calls.map(([action]) => action)).toEqual([
    DshOpsAction.CancelDesktopTurn, DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectDesktopTurn,
  ]);
  expect(callOps.mock.calls[1][1]).toMatchObject({ sessionId: native, requestId,
    confirmReturnedInput: { turn: returnedInput.turn, itemId: returnedInput.pendingItem } });
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
  expect(store.getSession(id)!.messages).toEqual(original);
  expect(resume()).toBeUndefined();
  const send = vi.fn(async () => ({ success: true }));
  expect(await service.submit({ sessionId: id, prompt: 'continue' }, false, send)).toEqual({ success: true });
  expect(send).toHaveBeenCalledOnce();
});

it('settles a lost discard receipt on fresh observation without resending the withdrawal', async () => {
  const { callOps, remote, id, resume } = stoppedDesktopFixture();
  callOps.mockRejectedValueOnce(new Error('reply lost'));
  expect(await resume()).toBe(false);
  expect(remote.get(`desktopStop:${id}`)).toBeTruthy();
  expect(await resume()).toBe(true);
  expect(callOps.mock.calls.filter(([, params]) => params.confirmReturnedInput)).toHaveLength(1);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
});

it('an existing deletion fence allows only an observation of the original stop, including an active stream without replay', async () => {
  const { stop, remote, store, id, requestId, callOps, resume } = stoppedDesktopFixture();
  remote.put(RemoteDeletion.Fence + id, { phase: RemoteDeletion.Reconciling });
  expect(stop.observePending(id, requestId, () => {})).toBeUndefined();
  expect(await resume()).toBe(false);
  expect(callOps).not.toHaveBeenCalled();
  const client = { callOps } as unknown as DshTypertClient;
  const evidence = new DshRemoteTurnEvidence(() => store, () => client);
  callOps.mockReset().mockResolvedValue(withdrawn);
  await evidence.query(id, requestId);
  expect(callOps.mock.calls[0][0]).toBe(DshOpsAction.InspectRemoteTurn);
  expect(callOps.mock.calls[0][1]).toMatchObject({ requestId, flushPendingDiscard: true });
  remote.remove(RemoteDeletion.Fence + id);
  await evidence.query(id, requestId);
  expect(callOps.mock.calls[1][1]).not.toHaveProperty('flushPendingDiscard');
});

it('a persisted stop can target one cold queued input only before any native turn has started', async () => {
  const { callOps, remote, id, resume } = stoppedDesktopFixture();
  const queued = { ...returnedInput, status: DshRemoteTurnStatus.Unknown, turn: null, accepted: true,
    unknownReason: DshRemoteTurnUnknownReason.ColdQueued };
  callOps.mockReset().mockResolvedValueOnce(queued).mockResolvedValueOnce(withdrawn);
  expect(await resume()).toBe(false);
  expect(remote.get(`desktopStop:${id}`)).toBeTruthy();
  callOps.mockResolvedValueOnce(queued).mockResolvedValue({ ...withdrawn, turn: null });
  expect(await resume()).toBe(true);
  expect(callOps.mock.calls[3][1].confirmReturnedInput).toEqual({ turn: null, itemId: queued.pendingItem });
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
});

it.each([DshRemoteTurnStatus.Succeeded, DshRemoteTurnStatus.Failed, DshRemoteTurnStatus.Interrupted])(
  'a successor arriving during replay blocks settlement of an earlier %s receipt', async status => {
    const replay = vi.fn(async () => {});
    const { callOps, remote, id, resume } = stoppedDesktopFixture(undefined, replay);
    const receipt = { ...withdrawn, status };
    callOps.mockReset().mockResolvedValueOnce(receipt).mockResolvedValueOnce({ ...receipt, hasActiveRun: true })
      .mockResolvedValue(receipt);
    expect(await resume()).toBe(false);
    expect(replay).toHaveBeenCalledOnce();
    expect(remote.get(`desktopStop:${id}`)).toBeTruthy();
    expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    expect(await resume()).toBe(true);
    expect(remote.run(id)?.status).toBe(status);
  },
);

it('retains the stop if a successor arrives during replay after the original withdrawal reply was lost', async () => {
  const replay = vi.fn(async () => {});
  const { callOps, remote, id, resume } = stoppedDesktopFixture(undefined, replay);
  callOps.mockRejectedValueOnce(new Error('reply lost'));
  expect(await resume()).toBe(false);
  callOps.mockResolvedValueOnce(withdrawn).mockResolvedValueOnce({ ...withdrawn, hasActiveRun: true });
  expect(await resume()).toBe(false);
  expect(replay).toHaveBeenCalledOnce();
  expect(remote.get(`desktopStop:${id}`)).toBeTruthy();
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
  expect(await resume()).toBe(true);
  expect(callOps.mock.calls.filter(([, params]) => params.confirmReturnedInput)).toHaveLength(1);
});

it('retries a failed durable withdrawal even after the Host acknowledged cancellation of the running turn', async () => {
  const { callOps, remote, id, resume, requestId } = stoppedDesktopFixture();
  const target = { turn: returnedInput.turn, itemId: returnedInput.pendingItem };
  callOps.mockReset().mockResolvedValueOnce({
    status: DshRemoteTurnStatus.Running, turn: target.turn, stopId: requestId, cancelRequested: true,
  }).mockResolvedValueOnce(returnedInput).mockRejectedValueOnce(new Error('disk full'))
    .mockResolvedValueOnce({ status: DshRemoteTurnStatus.Unknown, hasActiveRun: true, pendingReturnedInputFlush: target })
    .mockResolvedValue(withdrawn);
  expect(await resume()).toBe(false);
  expect(remote.get(`desktopStop:${id}`)).toBeTruthy();
  expect(await resume()).toBe(true);
  expect(callOps.mock.calls.map(([action]) => action)).toEqual([
    DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectDesktopTurn, DshOpsAction.CancelDesktopTurn,
    DshOpsAction.InspectDesktopTurn, DshOpsAction.CancelDesktopTurn, DshOpsAction.InspectDesktopTurn,
  ]);
  expect(callOps.mock.calls[4][1].confirmReturnedInput).toEqual(target);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Cancelled);
});

it('recovers an unopened input even when quitting saved a second stop for the same run', async () => {
  const { remote, id, resume, run, callOps } = stoppedDesktopFixture();
  remote.put(`pendingRunStop:${id}`, { owner, targetId: RemoteEnvironment.Test, runId: run.runId });
  expect(await resume()).toBe(true);
  expect(remote.get(`pendingRunStop:${id}`)).toBeNull();
  expect(remote.get(`desktopStop:${id}`)).toBeNull();
  expect(callOps.mock.calls.filter(([, params]) => params.confirmReturnedInput)).toHaveLength(1);
});

it('requires the same owner, stop intent, local dispatch and absence of other work for targeted withdrawal', async () => {
  const { remote, id, callOps, actor, run, resume, intent, binding } = stoppedDesktopFixture();
  callOps.mockResolvedValue(returnedInput);
  for (const prefix of ['runCommand:', 'inputFence:', 'pendingRunStop:']) {
    remote.put(prefix + id, 'other');
    expect(await resume()).toBe(false);
    remote.remove(prefix + id);
  }
  remote.updateLocalApprovalBlocker(id, 'approval', run.runId, true);
  expect(await resume()).toBe(false);
  remote.updateLocalApprovalBlocker(id, 'approval', null, false);
  remote.put(`gatewayRun:${id}`, { ...binding, localSteerIds: ['another'] });
  expect(await resume()).toBe(false);
  remote.put(`gatewayRun:${id}`, binding);
  actor.mockReturnValueOnce({ ...owner, userId: 'different' });
  expect(await resume()).toBe(false);
  const summary = vi.spyOn(remote, 'getDispatchSummary').mockReturnValueOnce(null);
  expect(await resume()).toBe(false);
  summary.mockReturnValueOnce({ origin: LocalDispatchOrigin.Mobile, phase: LocalDispatchPhase.Dispatching, isPriorBoot: true });
  expect(await resume()).toBe(false);
  summary.mockReturnValueOnce({ origin: LocalDispatchOrigin.Local, phase: LocalDispatchPhase.Prepared, isPriorBoot: true });
  expect(await resume()).toBe(false);
  vi.spyOn(remote, 'assertNoDeletionEffect').mockImplementationOnce(() => { throw new Error('deleting'); });
  expect(await resume()).toBe(false);
  expect(callOps.mock.calls.some(([, params]) => params.confirmReturnedInput)).toBe(false);
  expect(remote.get(`desktopStop:${id}`)).toEqual(intent);
});

it('rejects an owner change during withdrawal, an outdated receipt or a successor during replay', async () => {
  const { remote, id, callOps, actor, resume, intent } = stoppedDesktopFixture();
  callOps.mockImplementationOnce(async () => {
    actor.mockReturnValue({ ...owner, userId: 'different' });
    return withdrawn;
  });
  expect(await resume()).toBe(false);
  actor.mockReturnValue(owner);
  for (const reply of [returnedInput, { ...withdrawn, turn: 1 }, { ...withdrawn, hasActiveRun: undefined },
    { ...withdrawn, accepted: false }, { ...withdrawn, stopId: 'another' }]) {
    callOps.mockResolvedValueOnce(returnedInput).mockResolvedValueOnce(reply);
    expect(await resume()).toBe(false);
  }
  callOps.mockResolvedValueOnce(returnedInput).mockResolvedValueOnce(withdrawn).mockResolvedValueOnce({ ...withdrawn, hasActiveRun: true });
  expect(await resume()).toBe(false);
  expect(remote.get(`desktopStop:${id}`)).toEqual(intent);
  expect(remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
});

it('persists a desktop stop while the Host is offline and rechecks the original owner and route before recovery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-desktop-stop-'));
  const file = join(dir, 'cowork.sqlite');
  let open: ReturnType<typeof fixture> | undefined;
  try {
    open = fixture(file);
    await open.bridge.claim();
    const id = open.remote.get<InboxEntry>('inbox:command-1')!.localSessionId!;
    open.store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' });
    open.remote.put(`gatewayRun:${id}`, { gatewayBootId: DSH_REMOTE_BINDING_VERSION,
      sessionKey: 'native', runId: 'original', remoteRunId: open.remote.run(id)!.runId });
    const before = new DshDesktopStop({ store: () => open!.remote, owner: () => owner, route: () => 'old',
      runSessionTransaction: operation => open!.store.runSessionTransaction(operation),
      client: () => null, evidence: new DshRemoteTurnEvidence(() => open!.store, () => null), settle: vi.fn() });
    expect(await before.request(id, 'original')).toBe(false);
    expect(open.remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    const stopId = open.remote.get<{ stopId: string }>(`desktopStop:${id}`)?.stopId;
    expect(stopId).toEqual(expect.stringMatching(/\S/));
    const source = open.store.getSession(id)!;
    expect(historyRecoveryToken(open.store, source, owner, 'epoch', true)).toBeUndefined();
    expect(historyRecoveryToken(open.store, source, owner, 'epoch', false)).toEqual(expect.any(String));
    open.remote.put(`inputFence:${id}`, { operationId: 'previous-operation', gatewayBootId: 'older-engine' });
    expect(historyRecoveryToken(open.store, source, owner, 'epoch', true)).toEqual(expect.any(String));
    open.remote.remove(`inputFence:${id}`);
    open.bridge.stop(); open.db.close();

    open = fixture(file);
    let route = 'other';
    const callOps = vi.fn(async () => ({ status: 'succeeded', hasActiveRun: false }));
    const client = { callOps } as unknown as DshTypertClient;
    const settle = vi.fn();
    const after = new DshDesktopStop({ store: () => open!.remote, owner: () => owner, route: () => route,
      runSessionTransaction: operation => open!.store.runSessionTransaction(operation),
      client: () => client, evidence: new DshRemoteTurnEvidence(() => open!.store, () => client), settle });
    after.recover();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(callOps).not.toHaveBeenCalled();
    route = 'old'; after.recover();
    await vi.waitFor(() => expect(settle).toHaveBeenCalledExactlyOnceWith(id, 'original', 'succeeded'));
    expect(callOps).toHaveBeenCalledExactlyOnceWith(DshOpsAction.CancelDesktopTurn,
      { sessionId: 'native', requestId: 'original', stopId }, expect.anything(), expect.any(Function));
    expect(open.remote.get(`desktopStop:${id}`)).toBeNull();
  } finally {
    open?.bridge.stop();
    if (open?.db.open) open.db.close();
    await removeFixtureDirectory(dir);
  }
});

it.each([false, true])('keeps history recovery with the source Agent (legacy main copy=%s)', hasLegacyCopy => {
  const { store, remote, db, start } = fixture();
  const agentId = 'writer';
  db.prepare('INSERT INTO agents(id,name,created_at,updated_at) VALUES(?,?,1,1)').run(agentId, agentId);
  store.agentOwnership.transaction(() => store.agentOwnership.assignNew(agentId, owner));
  const source = store.createSession('draft', '/old-project', '', 'local', [], agentId, '', { owner });
  store.addMessage(source.id, { type: 'user', content: 'Original draft' });
  const run = remote.beginRun(source.id);
  remote.updateRun(source.id, RemoteRunStatus.Reconciling);
  const token = historyRecoveryToken(store, source, owner, 'epoch')!;
  const getCwd = vi.fn((id: string) => `/${id}`);
  const recover = () => createSessionFromHistory(store, source.id, token, owner, 'epoch', getCwd);

  let legacyId: string | undefined;
  if (hasLegacyCopy) {
    const legacy = store.createSession('legacy', '/main', '', 'local', [], AgentId.Main, '', { owner });
    legacyId = legacy.id;
    store.addMessage(legacy.id, { type: 'user', content: 'Later edits' });
    const identity = payloadHash([owner, source.id, run.runId, null, null]);
    remote.put(`historyRecoverySession:${identity}`, legacy.id);
  }

  const copy = recover();
  if (legacyId) {
    expect(copy.id).not.toBe(legacyId);
    expect(store.getSession(legacyId)?.messages[0].content).toBe('Later edits');
  }
  expect(store.getSession(copy.id)).toMatchObject({
    agentId, cwd: '/writer', permissionPreset: DshPermissionPreset.ReadOnly,
    messages: [{ content: 'Original draft' }],
  });
  expect(recover().id).toBe(copy.id);
  expect(getCwd).toHaveBeenCalledExactlyOnceWith(agentId);
  expect(start).not.toHaveBeenCalled();
});

it('rejects history recovery when the source Agent is unavailable', () => {
  const { store, remote, createSession } = fixture();
  const source = store.createSession('draft', '/old-project', '', 'local', [], 'missing', '', { owner });
  remote.beginRun(source.id);
  remote.updateRun(source.id, RemoteRunStatus.Reconciling);
  const token = historyRecoveryToken(store, source, owner, 'epoch')!;
  createSession.mockClear();
  expect(() => createSessionFromHistory(store, source.id, token, owner, 'epoch', () => '/main')).toThrow(AgentAccessError);
  expect(createSession).not.toHaveBeenCalled();
});

it('isolates search, totals, detail and history recovery across accounts in a file-backed database', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-history-access-'));
  try {
    const fixtureOwner = fixture(join(dir, 'desktop.sqlite'));
    const { store, remote, db } = fixtureOwner;
    db.exec('CREATE TABLE IF NOT EXISTS subagent_runs(parent_session_id TEXT, child_cowork_session_id TEXT)');
    const other = { ...owner, scopeKey: 'enterprise:12' };
    const a = store.createSession('sample A', '/a', '', 'local', [], AgentId.Main, '', { owner });
    const b = store.createSession('sample B', '/b', '', 'local', [], AgentId.Main, '', { owner: other });
    const guest = store.createSession('sample guest', '/guest');
    db.prepare("INSERT INTO agents(id,name,created_at,updated_at) VALUES('private','private',1,1)").run();
    store.agentOwnership.transaction(() => store.agentOwnership.assignNew('private', owner));
    const legacy = store.createSession('sample private', '/legacy', '', 'local', [], 'private');
    const q = { query: 'sample', limit: 1, offset: 0 };
    expect(store.listVisibleSessionPage(q, owner).total).toBe(3);
    expect(store.listVisibleSessionPage(q, other).total).toBe(2);
    expect(store.listVisibleSessionPage(q, null).sessions.map(row => row.id)).toEqual([guest.id]);
    const page = (offset: number) => store.listVisibleSessionPage({ ...q, offset }, other).sessions.map(row => row.id);
    expect(new Set([...page(0), ...page(1)])).toEqual(new Set([b.id, guest.id]));
    expect(() => remote.assertHistoryReader(legacy.id, other)).toThrow();
    expect(() => remote.assertHistoryReader(legacy.id, owner)).not.toThrow();

    remote.put(`inputFence:${a.id}`, { gatewayBootId: 'legacy-host', operationId: 'old-change' });
    const visible = store.addMessage(a.id, { type: 'user', content: 'Please help', metadata: { requestId: 'old' } });
    store.addMessage(a.id, { type: 'assistant', content: 'Private reasoning', metadata: { isThinking: true } });
    store.addMessage(a.id, { type: 'tool_result', content: 'Private tool output' });
    store.addMessage(a.id, { type: 'assistant', content: 'Summary. Cookie: unusable-marker' });
    ensureTranscriptPageIndexes(db);
    store.addMessage(a.id, { type: 'user', content: 'ongoing', metadata: { requestId: 'page-request' } });
    store.addMessage(a.id, { type: 'tool_use', content: 'settings', metadata: { toolName: 'LOBSTERAI_AGENT_SETTINGS', toolUseId: 'settings-call', seq: 1 } });
    store.addMessage(a.id, { type: 'assistant', content: 'committed', metadata: { seq: 2 } });
    store.addMessage(a.id, { type: 'assistant', content: 'unrelated seq', metadata: { seq: 3 } });
    const rows = store.getTranscriptPageRows(a.id, 'page-request', [2], 0, ['settings-call']);
    expect(rows.map(row => [row.type, row.metadata?.seq])).toEqual([['user', undefined], ['tool_use', 1], ['assistant', 2]]);
    const token = historyRecoveryToken(store, a, owner, 'epoch-a')!;
    expect(token).toEqual(expect.any(String));
    expect(historyRecoveryToken(store, a, other, 'epoch-b')).toBeUndefined();
    const getCwd = () => '/current';
    expect(() => createSessionFromHistory(store, a.id, token, owner, 'later', getCwd)).toThrow();
    const copy = createSessionFromHistory(store, a.id, token, owner, 'epoch-a', getCwd);
    expect(createSessionFromHistory(store, a.id, token, owner, 'epoch-a', getCwd).id).toBe(copy.id);
    expect(copy).toMatchObject({
      agentId: AgentId.Main, cwd: '/current', status: 'idle', permissionPreset: DshPermissionPreset.ReadOnly,
      claudeSessionId: null, activeSkillIds: [],
    });
    expect(copy.messages.map(message => message.content)).toEqual(['Please help', 'Summary. Cookie: [redacted]', 'ongoing', 'committed', 'unrelated seq']);
    expect(copy.messages[0].id).not.toBe(visible.id);
    expect(copy.messages[0].metadata?.requestId).toBeUndefined();
    expect(remote.run(copy.id)).toBeNull();
    expect(remote.get(`inputFence:${a.id}`)).toMatchObject({ operationId: 'old-change' });
    expect(fixtureOwner.start).not.toHaveBeenCalled();
  } finally { await removeFixtureDirectory(dir); }
});

it.each([true, false])('recovers Turn 3 after failed follow-ups only when its own transcript is complete (complete=%s)', async complete => {
  const dir = mkdtempSync(join(tmpdir(), 'lobster-sqlite-noop-replay-'));
  const file = join(dir, 'cowork.sqlite');
  try {
    const f = fixture(file);
    ensureTranscriptPageIndexes(f.db);
    const session = f.store.createSession('group:oc_42170f00fa1', '/project', '', 'local', [], AgentId.Main, '', { owner });
    const nativeId = 'session-a9229189-49c5-4b52-8879-3a0c1d1747b8';
    const requestId = '4d6b2488-cb5e-4ee2-9c1b-cce62ad5b515';
    f.store.updateSession(session.id, { claudeSessionId: DSH_SESSION_ID_PREFIX + nativeId, status: 'completed' });
    const run = f.remote.beginRun(session.id);
    f.remote.put(`gatewayRun:${session.id}`, {
      gatewayBootId: DSH_REMOTE_BINDING_VERSION, runId: requestId, sessionKey: nativeId, remoteRunId: run.runId,
    });
    f.remote.updateRun(session.id, 'reconciling');

    // Turn 3 messages already persisted during live streaming, followed by 2 failed follow-up user prompts.
    f.store.addMessage(session.id, { type: 'user', content: 'turn 3 prompt', metadata: { requestId } });
    f.store.addMessage(session.id, { type: 'tool_use', content: 'pwsh', metadata: { toolUseId: 'call-1', toolName: 'pwsh', seq: 132 } });
    const result = { type: 'tool_result' as const, content: 'ok', metadata: { toolUseId: 'call-1', seq: 133 } };
    if (complete) f.store.addMessage(session.id, result);
    f.store.addMessage(session.id, { type: 'assistant', content: 'turn 3 reply', metadata: { seq: 190, dshSessionId: DSH_SESSION_ID_PREFIX + nativeId } });
    f.store.addMessage(session.id, { type: 'user', content: 'failed follow-up 1', metadata: { requestId: 'failed-1' } });
    f.store.addMessage(session.id, { type: 'user', content: 'failed follow-up 2', metadata: { requestId: 'failed-2' } });
    if (!complete) f.store.addMessage(session.id, result); // A matching row in a later turn cannot fill the gap.
    const before = f.store.getSession(session.id)!.messages;
    expect(historyRecoveryToken(f.store, f.store.getSession(session.id)!, owner, 'epoch-1')).toEqual(expect.any(String));

    const { inspectRemoteTurn } = await import(new URL('../../../dsh-bundles/lobsterai-host/plugins/remote-turn.mjs', import.meta.url).href);
    const jobId = 'pwsh-aaa1b964743045ee';
    const jobNotice = {
      id: 'notice-1', role: 'user',
      source: { kind: 'tool-jobs', form: 'notice', summary: 'pwsh cmd [status: completed, exit code: 0]' },
      content: [{ type: 'text', text: `background job ${jobId} (pwsh: cmd) finished [status: completed, exit code: 0].` }],
    };
    const prompt3 = { id: 'u3', source: { kind: 'user', rpcId: requestId } };
    const dshEvents = [
      { seq: 110, type: 'job/registered', data: { jobId, kind: 'pwsh' } },
      { seq: 122, type: 'job/settled', data: { jobId, kind: 'pwsh', status: 'completed' } },
      { seq: 123, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 0, inserted: [jobNotice] } },
      { seq: 124, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [prompt3] } },
      { seq: 125, type: 'turn/start', data: { turn: 3 } },
      { seq: 126, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 1, inserted: [] } },
      { seq: 127, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { seq: 129, type: 'user/message', data: jobNotice },
      { seq: 130, type: 'user/message', data: prompt3 },
      { seq: 131, type: 'assistant/message', data: { message: { content: [{ type: 'tool-call' }] } } },
      { seq: 132, type: 'tool/call', data: { name: 'pwsh', callId: 'call-1', arguments: '{}' } },
      { seq: 133, type: 'tool/result', data: { message: { callId: 'call-1', content: 'ok' } } },
      { seq: 190, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'turn 3 reply' }] } } },
      { seq: 192, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
    ];
    const client = {
      callOps: vi.fn(async (_action, input: { afterSeq?: number }) => inspectRemoteTurn(dshEvents, 0, requestId, input.afterSeq)),
    } as unknown as DshTypertClient;
    const evidence = new DshRemoteTurnEvidence(() => f.store, () => client, (localId, native, req, page) => {
      applyDshTranscriptPage({
        remote: f.remote,
        getSession: f.store.getSession.bind(f.store),
        getTranscriptPageRows: f.store.getTranscriptPageRows.bind(f.store),
        addMessage: f.store.addMessage.bind(f.store),
        updateSession: f.store.updateSession.bind(f.store),
        runSessionTransaction: f.store.runSessionTransaction.bind(f.store),
        updateMessageContent: (sid, messageId, content, metadata) => { f.store.updateMessage(sid, messageId, { content, metadata }); },
      }, localId, DSH_SESSION_ID_PREFIX + native, req, page, () => {});
    });
    f.runtime.querySessionRecovery = (localId, req, _pid, check) => evidence.query(localId, req, check, true);

    const cursorKey = `dshReplayCursor:${session.id}:${requestId}`;
    expect(await f.service.reconcileSession(session.id)).toBe(complete);
    expect(f.store.getSession(session.id)?.messages).toEqual(before);
    if (!complete) {
      expect(f.remote.get(cursorKey)).toBeNull();
      expect(f.remote.run(session.id)?.status).toBe('reconciling');
      f.bridge.stop();
      f.db.close();
      return;
    }
    expect(f.remote.get(cursorKey)).toBe(190);
    expect(f.remote.run(session.id)?.status).toBe('succeeded');
    expect(f.store.getSession(session.id)?.status).toBe('completed');
    expect(historyRecoveryToken(f.store, f.store.getSession(session.id)!, owner, 'epoch-1')).toBeUndefined();

    const nextSend = vi.fn(async () => ({ success: true }));
    await expect(f.service.submit({ sessionId: session.id, prompt: 'next turn' }, false, nextSend)).resolves.toEqual({ success: true });
    expect(nextSend).toHaveBeenCalledTimes(1);

    f.bridge.stop();
    f.db.close();
  } finally { await removeFixtureDirectory(dir); }
});

it('continues an old desktop run in place only after the native boundary is revalidated', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-continue-'));
  const file = join(dir, 'test.sqlite');
  try {
    let f = fixture(file);
    const { id } = f.store.createSession('old', tmpdir(), '', 'local', [], AgentId.Main, '', { owner });
    const original = f.store.addMessage(id, { type: 'user', content: 'previous input' });
    f.store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + 'native' });
    const run = f.remote.beginRun(id);
    f.remote.prepareLocalDispatch(id);
    f.remote.markExecutionDispatch(id, run.runId);
    f.remote.put(`gatewayRun:${id}`, { sessionKey: 'native', runId: 'request', remoteRunId: run.runId, gatewayBootId: DSH_REMOTE_BINDING_VERSION });
    expect(legacyContinuationToken(f.store, id, owner, 'epoch')).toBeUndefined();
    f.bridge.stop(); f.db.close();
    f = fixture(file);
    await f.remote.waitRunRecovery();
    const token = legacyContinuationToken(f.store, id, owner, 'epoch')!;
    expect(f.remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);
    expect(f.remote.isPriorDesktopDispatch(id, run.runId)).toBe(true);
    expect(() => f.store.assertAgentAccess(AgentId.Main, owner)).not.toThrow();
    expect(token).toEqual(expect.any(String));
    const proof = { continuationBoundary: 7, journalRevision: 'digest' };
    const callOps = vi.fn().mockResolvedValueOnce(proof).mockResolvedValueOnce({ ...proof, journalRevision: 'changed' }).mockResolvedValue(proof);
    const discard = vi.fn(async () => {});
    const deps = { owner: () => owner, epoch: () => 'epoch', busy: () => false, client: { callOps } as unknown as DshTypertClient,
      fork: vi.fn(async () => ({ storedSessionId: 'dsh:successor', discard })), beginBinding: () => vi.fn(),
      persistBinding: vi.fn(), rebound: vi.fn() };
    await expect(continueLegacySession(f.store, id, token, deps)).rejects.toThrow();
    expect(discard).toHaveBeenCalledOnce();
    expect(f.remote.run(id)?.runId).toBe(run.runId);
    await expect(continueLegacySession(f.store, id, token, { ...deps, busy: () => true })).rejects.toThrow();
    expect(deps.fork).toHaveBeenCalledOnce();
    deps.persistBinding.mockImplementationOnce(() => { throw new Error('binding write failed'); });
    await expect(continueLegacySession(f.store, id, token, deps)).rejects.toThrow('binding write failed');
    expect(discard).toHaveBeenCalledTimes(2);
    expect(f.remote.get(retiredDesktopSessionKey('native'))).toBeNull();
    expect(f.remote.run(id)?.runId).toBe(run.runId);
    expect(f.store.getSession(id)?.claudeSessionId).toBe('dsh:native');
    expect(f.store.getSession(id)?.messages).toEqual([original]);
    await continueLegacySession(f.store, id, token, deps);
    expect(f.store.getSession(id)?.messages[0]).toEqual(original);
    expect(f.store.getSession(id)?.claudeSessionId).toBe('dsh:successor');
    expect(f.remote.get(retiredDesktopSessionKey('native'))).toMatchObject({ sessionId: id });
    expect(f.remote.get(`runHistory:${id}:${run.runId}`)).toMatchObject({ status: RemoteRunStatus.Reconciling });
    expect(f.remote.run(id)).toBeNull();
    await expect(continueLegacySession(f.store, id, token, deps)).rejects.toThrow();
    expect(deps.fork).toHaveBeenCalledTimes(3);
    f.bridge.stop(); f.db.close();
  } finally { await removeFixtureDirectory(dir); }
});

it('recovers and deletes a crashed cold desktop turn with consumed and stranded steers plus pendingRunStop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cold-steer-repair-'));
  const file = join(dir, 'test.sqlite');
  try {
    const { ensureRecoveredSteersTable, listRecoveredSteers } = await import('../libs/dsh/dshRecoveredSteers');
    const hostPlugin = pathToFileURL(join(process.cwd(), 'dsh-bundles/lobsterai-host/plugins/remote-turn.mjs')).href;
    const {
      remoteTurnOperation: runRemoteTurnOperation,
      repairInterruptedRemoteTurn,
      recoverDesktopSteers,
    } = await import(hostPlugin);

    let f = fixture(file);
    ensureRecoveredSteersTable(f.db);
    ensureTranscriptPageIndexes(f.db);
    const { id } = f.store.createSession('steered', tmpdir(), '', 'local', [], AgentId.Main, '', { owner });
    const native = 'session-steered-crash';
    const requestId = 'desktop-root-req';
    f.store.addMessage(id, { type: 'user', content: 'initial prompt', metadata: { requestId } });
    f.store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + native, status: CoworkSessionStatusValue.Running });
    const run = f.remote.beginRun(id);
    f.remote.prepareLocalDispatch(id);
    f.remote.markExecutionDispatch(id, run.runId);
    f.remote.put(`gatewayRun:${id}`, {
      sessionKey: native,
      runId: requestId,
      remoteRunId: run.runId,
      gatewayBootId: DSH_REMOTE_BINDING_VERSION,
    });
    const bindingEvidence = new DshRemoteTurnEvidence(() => f.store, () => null);
    const steer1Id = bindingEvidence.bindDesktopSteer(id, native, requestId, 'client-steer-1')!;
    const steer2Id = bindingEvidence.bindDesktopSteer(id, native, requestId, 'client-steer-2')!;
    f.store.addMessage(id, {
      type: 'user',
      content: 'first steer',
      metadata: { steer: true, parentRequestId: requestId, nativeSteerId: steer1Id },
    });
    f.remote.put(`pendingRunStop:${id}`, { owner, targetId: RemoteEnvironment.Test, runId: run.runId });
    f.bridge.stop(); f.db.close();

    // Restart with a cold journal that crashed mid-turn after consuming steer1 and queuing steer2 in next-step.
    f = fixture(file);
    ensureRecoveredSteersTable(f.db);
    ensureTranscriptPageIndexes(f.db);
    await f.remote.waitRunRecovery();
    expect(f.remote.run(id)?.status).toBe(RemoteRunStatus.Reconciling);

    const userItem = (rpcId: string, text: string, msgId = rpcId) => ({
      id: msgId, role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }],
    });
    const rootMsg = userItem(requestId, 'initial prompt', 'msg-root');
    const steer1Msg = userItem(steer1Id, 'first steer', 'msg-steer-1');
    const steer2Msg = userItem(steer2Id, 'second unsent steer', 'msg-steer-2');
    const journal: Array<Record<string, unknown>> = [
      { seq: 0, time: 1, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [rootMsg] } },
      { seq: 1, time: 2, type: 'turn/start', data: { turn: 1 } },
      { seq: 2, time: 3, type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
      { seq: 3, time: 4, type: 'user/message', data: rootMsg },
      { seq: 4, time: 5, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 0, inserted: [steer1Msg] } },
      { seq: 5, time: 6, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 1, inserted: [] } },
      { seq: 6, time: 7, type: 'user/message', data: steer1Msg },
      { seq: 7, time: 8, type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'working after steer 1' }] } } },
      { seq: 8, time: 9, type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, removedCount: 0, inserted: [steer2Msg] } },
    ];
    const handle = {
      id: native, access: 'write', inheritedEventCount: 0, state: {},
      read: async () => ({ events: [...journal] }),
      append: async (rows: Array<Record<string, unknown>>) => { journal.push(...rows); },
      flush: async () => undefined,
      close: async () => undefined,
    };
    const hostCtx = {
      get: (key: string) => key === 'sessionPersistence'
        ? { open: async () => handle, stat: async () => ({ revision: journal.length }) }
        : key === 'agents' || key === 'sessions'
          ? { get: () => undefined }
          : undefined,
    };
    const closers = (rows: Array<{ seq: number; time: number }>) => [
      { seq: rows.length, time: rows.at(-1)!.time, type: 'turn/end', data: { turn: 1, reason: { kind: 'interrupted' } } },
    ];
    const callOps = vi.fn(async (action: string, payload: Record<string, unknown>, signal: AbortSignal, check?: () => void) => {
      signal.throwIfAborted();
      check?.();
      if (action === DshOpsAction.InspectRemoteTurn) return runRemoteTurnOperation(hostCtx, payload, false);
      if (action === DshOpsAction.RepairInterruptedRemoteTurn) return repairInterruptedRemoteTurn(hostCtx, payload, closers);
      if (action === DshOpsAction.RecoverDesktopSteers) return recoverDesktopSteers(hostCtx, payload);
      throw new Error(`Unexpected ops action: ${action}`);
    });
    const client = { callOps } as unknown as DshTypertClient;
    const evidence = new DshRemoteTurnEvidence(() => f.store, () => client, (localId, nativeId, req, page) => {
      applyDshTranscriptPage({
        remote: f.remote,
        getSession: f.store.getSession.bind(f.store),
        getTranscriptPageRows: f.store.getTranscriptPageRows.bind(f.store),
        addMessage: f.store.addMessage.bind(f.store),
        updateSession: f.store.updateSession.bind(f.store),
        runSessionTransaction: f.store.runSessionTransaction.bind(f.store),
        updateMessageContent: (sid, messageId, content, metadata) => { f.store.updateMessage(sid, messageId, { content, metadata }); },
      }, localId, DSH_SESSION_ID_PREFIX + nativeId, req, page, () => {});
    });
    f.runtime.isSessionActive = () => false;
    f.runtime.querySessionRecovery = (localId, req, _pid, check) => evidence.query(localId, req, check, true);

    // Direct deletion while still reconciling triggers reconciliation, repairs the cold turn,
    // preserves/cleans the stranded steer, settles the run, and deletes cleanly in one step.
    let statusAtDelete: string | undefined;
    let recoveredDraftsBeforeDelete: ReturnType<typeof listRecoveredSteers> = [];
    let messagesAtDelete: string[] = [];
    vi.spyOn(f.store, 'deleteSession').mockImplementation(sessionId => {
      statusAtDelete = f.remote.run(sessionId)?.status;
      recoveredDraftsBeforeDelete = listRecoveredSteers(f.remote, sessionId);
      messagesAtDelete = f.store.getSession(sessionId)?.messages.map(m => m.content) ?? [];
      f.db.prepare('DELETE FROM cowork_sessions WHERE id=?').run(sessionId);
      return [];
    });
    const deletion = new SessionDeletionService(f.store, f.runtime as unknown as CoworkRuntime, vi.fn(), () => owner, undefined,
      sessionId => f.service.reconcileSession(sessionId));
    await deletion.deleteLocal(id);

    expect(statusAtDelete).toBe(RemoteRunStatus.Interrupted);
    expect(messagesAtDelete).toEqual(['initial prompt', 'first steer', 'working after steer 1']);
    expect(recoveredDraftsBeforeDelete).toMatchObject([{ text: 'second unsent steer', attachments: [] }]);
    expect(f.store.getSession(id)).toBeNull();
    expect(listRecoveredSteers(f.remote, id)).toEqual([]);

    f.bridge.stop(); f.db.close();
  } finally { await removeFixtureDirectory(dir); }
});
