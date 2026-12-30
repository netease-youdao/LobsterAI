import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DSH_SESSION_ID_PREFIX, DshPermissionPreset } from '../../shared/dshEngine/hostConstants';
import { OwnershipSyncState, OwnershipTargetKind } from '../../shared/ownership/constants';
import {
  RemoteAgentIcon,
  RemoteCapability,
  RemoteCommandKind,
  RemoteSyncFileIssueKind,
  RemoteSyncFileIssueReason,
  RemoteSyncFileIssueStatus,
  RemoteSyncHealthReason,
  RemoteSyncHealthStatus,
  RemoteSyncLaneStatus,
  RemoteSyncStatus,
} from '../../shared/remote/constants';
import { RemoteDeletion } from '../../shared/remote/deletions';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { RemoteInputCapability } from '../../shared/remote/input';
import { RemoteQuestion } from '../../shared/remote/questions';
import { RemoteReply } from '../../shared/remote/reply';
import { RemoteSyncTarget } from '../../shared/remote/syncTarget';
import { RemoteTaskCredits } from '../../shared/remote/taskCredits';
import type { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence } from '../libs/dsh/dshRemoteTurnEvidence';
import type { DshTypertClient } from '../libs/dsh/dshTypertClient';
import { OwnershipAssociationStore } from '../ownershipAssociationStore';
import { payloadHash, stableJson } from './canonical';
import { RemoteAgentError } from './remoteAgentCatalog';
import { RemoteApprovalError } from './remoteApproval';
import { type InboxEntry, RemoteApiError,RemoteBridge } from './remoteBridge';
import { RemoteDisplayHealthFailure, type RemoteDisplayHealthResult, RemoteDisplayHealthStatus } from './remoteDisplayHealth';
import { OwnershipClaimCapabilityState } from './remoteOwnershipClaimProbe';
import { RemoteQuestionError } from './remoteQuestionService';
import { RemoteStore } from './remoteStore';
import { RemoteSyncRepairKind, RemoteSyncRepairProtocol, RemoteSyncRepairReason } from './remoteSyncRepair';
import { SessionCommandService } from './sessionCommandService';

vi.mock('./remoteLogSink', () => ({ enqueueRemoteLog: (level: 'debug' | 'warn' | 'error' | 'info', message: string, fields: Record<string, unknown>) => console[level](message, fields) }));

const owner = { userId: '10001', scopeKey: 'personal' };
const databases: Database.Database[] = [];
type KnownDisplay = Extract<RemoteDisplayHealthResult, { status: typeof RemoteDisplayHealthStatus.Known }>;
function knownDisplay(overrides: Partial<KnownDisplay> = {}): KnownDisplay {
  return { status: RemoteDisplayHealthStatus.Known, observedAt: Date.now(), settings: null,
    pendingSettings: false, pendingName: false, catalogFailed: false,
    legacy: { pendingSessions: 0, oldest: null, lastSuccess: null }, availability: null, ...overrides };
}
function fixture() {
  const db = new Database(':memory:'); databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db);
  const request = { commandId: 'command-1', type: 'create_session', deviceId: 'desktop', expiresAt: new Date(Date.now() + 60000).toISOString(), payload: { text: 'hello', workspaceId: 'workspace' } };
  const command = { sessionId: 'remote', runId: 'server-run', commandId: request.commandId, type: request.type, status: 'claimed', statusVersion: '2', expiresAt: request.expiresAt };
  const envelope = { command, request, requestHash: payloadHash(request), claimId: 'claim', claimToken: 'secret', claimUntil: new Date(Date.now() + 15000).toISOString(), statusVersion: '2' };
  const calls: string[] = [];
  let disconnectOnReceipt = false;
  let receiptStatus = 'received';
  const execute = vi.fn(async (entry: InboxEntry, stillPermitted: () => boolean) => {
    expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe('executing');
    expect(stillPermitted()).toBe(true); calls.push('execute'); return { outcome: 'started' };
  });
  const requestApi = vi.fn(async (_owner, pathname, init) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push(`${pathname}:${body?.status || ''}`);
    let data: any;
    if (pathname.endsWith('/commands/claim')) data = { items: [envelope] };
    else if (pathname.endsWith('/ack')) {
      // Mirror RemoteCommandService.mapping/result/error validators, rather than a permissive self-mock.
      expect(body.sessionId).toBe(command.sessionId); expect(body.runId).toBe(command.runId);
      if (body.status === 'applied') expect(body.result).toEqual({ outcome: command.type === RemoteCommandKind.SetPermissionPreset ? 'permission_applied' : 'started' });
      else expect(body.result).toBeNull();
      if (body.error) {
        expect(Object.keys(body.error).sort()).toEqual(['code', 'message', 'reason', 'reasonDetail', 'retryAfterMs', 'retryable']);
        expect(typeof body.error.code).toBe('number'); expect(typeof body.error.retryable).toBe('boolean');
      }
      if (body.status === 'received') {
        expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe('prepared');
        if (disconnectOnReceipt) bridge.generation = null;
      }
      data = { ...command, status: body.status === 'received' ? receiptStatus : body.status, statusVersion: body.status === 'received' ? '3' : '4' };
    } else if (pathname.includes('/commands?')) data = { items: [envelope], nextCursor: null };
    else if (pathname.endsWith('/reconcile')) data = { command: { ...command, status: 'unknown', statusVersion: '4' }, executionPermit: null };
    else throw new Error(`Unexpected request ${pathname}`);
    return new Response(JSON.stringify({ code: 0, message: 'success', data }));
  });
  const bridge: any = new RemoteBridge({ store, identity: { installationId: 'instance', deviceKey: 'key', databaseId: 'db' },
    runSessionTransaction: <T>(operation: () => T) => store.transaction(operation),
    getOwner: () => owner, getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.com', request: requestApi,
    metadata: { name: 'Desktop', hostName: 'host', platform: 'macos', appVersion: '1', instanceLabel: 'default' },
    prepare: () => { store.db.prepare("INSERT INTO cowork_sessions VALUES ('local','hello',1,1,'idle')").run(); store.assignNew('local', owner, 'remote_command'); return { localSessionId: 'local', remoteSessionId: 'remote', runId: command.runId }; },
    execute, onAccountChange: vi.fn(),
  });
  bridge.owner = owner; bridge.registration = { deviceId: 'desktop', ...owner, metadataVersion: '1' }; bridge.generation = '1'; bridge.sameAccountAccess = true;
  store.put('settings:10001:personal', { enabled: true, name: 'Desktop', settingsVersion: '1', workspaces: [{ workspaceId: 'workspace', name: 'Folder', path: '/work', available: true }] });
  // In-memory fixtures cannot be opened by a worker; install an explicit display snapshot seam.
  let displayed: RemoteDisplayHealthResult | null = knownDisplay({ settings: bridge.settings() });
  const display = vi.spyOn(bridge.displaySnapshot, 'read').mockImplementation((key: unknown) => key ? displayed : null);
  const setDisplay = (value: RemoteDisplayHealthResult | null): void => { displayed = value; };
  return { store, bridge, envelope, calls, execute, requestApi, display, setDisplay,
    disconnect: () => { disconnectOnReceipt = true; }, terminalReceipt: () => { receiptStatus = 'applied'; } };
}
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

it('discards a delayed filesystem verification if the account epoch changed before the preparation transaction', async () => {
  const { bridge, store, execute } = fixture();
  let resume!: () => void;
  bridge.deps.verifyPreparation = async (_command: unknown, _owner: unknown, _workspace: string | null, check: () => void) => {
    await new Promise<void>(done => { resume = done; });
    return check;
  };
  const claim = bridge.claim();
  await vi.waitFor(() => expect(resume).toBeTypeOf('function'));
  bridge.accountGeneration++; resume();
  await claim;
  expect(store.get('inbox:command-1')).toBeNull();
  expect(store.db.prepare('SELECT id FROM cowork_sessions').all()).toEqual([]);
  expect(execute).not.toHaveBeenCalled();
  bridge.stop();
});

it('recovers a proven native admission after a lost ACK without replaying the executor', async () => {
  const f = fixture();
  const { store, bridge } = f;
  store.db.exec('ALTER TABLE cowork_sessions ADD COLUMN claude_session_id TEXT');
  const local = 'local', run = 'server-run', commandId = 'command-1', key = 'inbox:command-1';
  const native = DSH_SESSION_ID_PREFIX + 'native';
  store.transaction(() => {
    store.db.prepare("INSERT INTO cowork_sessions VALUES ('local','hello',1,1,'idle',?)").run(native);
    store.assignNew(local, owner, 'remote_command');
    store.bindRemote(local, 'remote', 'desktop');
    store.beginRun(local, run, commandId);
  });
  const { command, ...envelope } = f.envelope;
  const entry: InboxEntry = { owner, localSessionId: local, runId: run, remoteSessionId: 'remote',
    state: 'executing', result: null, command: { ...command, ...envelope } };
  const operation = { owner, commandId, sessionId: local, runId: run, phase: 'executing', inboxKey: key, requestHash: envelope.requestHash };
  const journal = { version: 1 as const, sequence: 1, operationId: commandId, operationDigest: payloadHash(operation),
    previousDigest: '0'.repeat(64), recordDigest: 'a'.repeat(64), identityDigest: 'b'.repeat(64) };
  store.put(key, entry);
  store.recordCommittedExecution(commandId, operation, journal);
  store.markExecutionDispatch(local, run);
  store.markRunDispatched(local);
  const requestId = 'mobile-' + createHash('sha256').update(run).digest('hex');
  const binding = { sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION, runId: requestId, remoteRunId: run };
  store.put('gatewayRun:local', binding);
  const client = { callOps: vi.fn().mockResolvedValue({ accepted: true, status: 'succeeded', records: [] }) } as unknown as DshTypertClient;
  const reader = new DshRemoteTurnEvidence(() => ({ remote: store, getSession: () => ({ claudeSessionId: native }),
    runSessionTransaction: operation => operation() }), () => client);
  await reader.query(local, requestId);
  expect(store.hasAcceptedMobileStart(entry, 'desktop', () => true)).toBe(false);
  await reader.query(local, requestId, () => {});
  expect(store.hasAcceptedMobileStart(entry, 'other', () => true)).toBe(false);
  expect(store.hasAcceptedMobileStart(entry, 'desktop', () => false)).toBe(false);
  expect(store.hasAcceptedMobileStart(entry, 'desktop', () => true)).toBe(true);
  store.put(`runPublished:${run}`, false);
  expect(store.hasAcceptedMobileStart(entry, 'desktop', () => true)).toBe(false);
  store.put(`runPublished:${run}`, true);
  bridge.deps.security = { verifyExecutionCommit: (record: typeof journal) => record.recordDigest === journal.recordDigest };
  await bridge.reconcile();
  const post = f.requestApi.mock.calls.find(([, path]) => path.endsWith('/reconcile'))!;
  expect(JSON.parse(String(post[2].body))).toMatchObject({ observedExecution: 'applied', result: { outcome: 'started' },
    runId: run, sessionId: 'remote', requestExecutionPermit: false, localEvidence: null });
  expect(f.execute).not.toHaveBeenCalled();
  bridge.stop();
});

describe('confirmed model catalog session refresh', () => {
  function modelFixture() {
    const f = fixture();
    f.bridge.targetId = 'target-a';
    f.bridge.inputCapabilities = [RemoteInputCapability.Schema];
    const publish = vi.fn(async () => true);
    const refresh = vi.fn();
    f.bridge.deps.input = { models: { publish }, preparations: {}, refreshSessionModel: refresh };
    const admitted = vi.spyOn(f.bridge.targets, 'isAdmitted').mockReturnValue(true);
    const scan = vi.spyOn(f.store, 'controlBindings');
    const histories = vi.spyOn(f.store, 'sessions');
    const snapshot = vi.spyOn(f.store, 'snapshot');
    const add = (id: string, taskOwner = owner): void => {
      f.store.transaction(() => {
        f.store.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,1,1,'idle')").run(id, id);
        f.store.assignNew(id, taskOwner, 'local_create');
        f.store.bindRemote(id, `remote-${id}`, 'desktop');
        f.store.db.prepare('UPDATE remote_sync SET sync_environment=? WHERE local_id=?').run('target-a', id);
      });
    };
    const run = async (): Promise<void> => {
      f.bridge.lastInputPublish = 0;
      f.bridge.startOptionalPublications(owner, f.bridge.accountGeneration);
      await f.bridge.optionalPublishWork;
    };
    return { ...f, publish, refresh, admitted, scan, histories, snapshot, add, run };
  }

  it('does not scan or refresh sessions when catalog publication remains unconfirmed', async () => {
    const f = modelFixture(); f.add('task'); f.publish.mockResolvedValue(false);
    await f.run();
    expect(f.publish).toHaveBeenCalledOnce();
    expect(f.scan).not.toHaveBeenCalled(); expect(f.refresh).not.toHaveBeenCalled();
    expect(f.histories).not.toHaveBeenCalled(); expect(f.snapshot).not.toHaveBeenCalled(); f.bridge.stop();
  });

  it('refreshes confirmed session selections in bounded pages without reading history', async () => {
    const f = modelFixture();
    const ids = Array.from({ length: 10 }, (_, index) => `task-${String(index).padStart(2, '0')}`);
    for (const id of ids) f.add(id);
    await f.run();
    expect(f.scan).toHaveBeenNthCalledWith(1, owner, 8, 0);
    expect(f.refresh.mock.calls.map(([id]) => id)).toEqual(ids.slice(0, 8));
    await f.run();
    expect(f.scan).toHaveBeenNthCalledWith(2, owner, 8, 8);
    expect(f.refresh.mock.calls.map(([id]) => id)).toEqual(ids);
    expect(f.bridge.inputModelRefresh.offset).toBe(0);
    expect(f.histories).not.toHaveBeenCalled(); expect(f.snapshot).not.toHaveBeenCalled(); f.bridge.stop();
  });

  it('excludes foreign identities, unadmitted, frozen and deleting sessions from refresh', async () => {
    const f = modelFixture();
    for (const id of ['valid', 'device', 'environment', 'migration', 'closed', 'input', 'deletion', 'gc', 'isolated', 'unadmitted']) f.add(id);
    f.add('foreign-owner', { userId: 'other-user', scopeKey: owner.scopeKey });
    f.add('foreign-scope', { ...owner, scopeKey: 'enterprise:other' });
    f.store.db.exec("UPDATE remote_sync SET device_id='other-device' WHERE local_id='device'; UPDATE remote_sync SET sync_environment='target-b' WHERE local_id='environment'; UPDATE remote_sync SET migration_frozen=1 WHERE local_id='migration'");
    f.store.put(`${RemoteDeletion.Closed}closed`, true);
    f.store.put('inputFence:input', { phase: 'prepared' });
    f.store.put(`${RemoteDeletion.Fence}deletion`, { phase: RemoteDeletion.Prepared });
    f.store.put('localGcDeleted:gc', { owner, sessionId: 'remote-gc', deviceId: 'desktop', environment: 'target-a', streamEpoch: null });
    f.store.db.prepare('INSERT INTO remote_run_isolation VALUES(?,?,?,?)').run('isolated', 'run', 'hash', 'local');
    f.admitted.mockImplementation((_owner, _deviceId, _targetId, id) => id !== 'unadmitted');
    await f.run(); await f.run();
    expect(f.scan).toHaveBeenNthCalledWith(1, owner, 8, 0);
    expect(f.scan).toHaveBeenNthCalledWith(2, owner, 8, 8);
    expect(f.refresh).toHaveBeenCalledExactlyOnceWith('valid');
    expect(f.histories).not.toHaveBeenCalled(); expect(f.snapshot).not.toHaveBeenCalled(); f.bridge.stop();
  });

  it.each(['target', 'connection'] as const)('abandons a confirmed publication after the %s changes while awaiting it', async change => {
    const f = modelFixture(); f.add('task');
    let release!: (confirmed: boolean) => void;
    f.publish.mockImplementationOnce(() => new Promise<boolean>(resolve => { release = resolve; }));
    const work = f.run();
    expect(f.publish).toHaveBeenCalledOnce();
    if (change === 'target') f.bridge.targetId = 'target-b';
    else f.bridge.generation = '2';
    release(true); await work;
    expect(f.scan).not.toHaveBeenCalled(); expect(f.refresh).not.toHaveBeenCalled(); f.bridge.stop();
  });

  it.each(['target', 'connection'] as const)('restarts a refresh page after the %s changes', async change => {
    const f = modelFixture();
    const ids = Array.from({ length: 10 }, (_, index) => `task-${String(index).padStart(2, '0')}`);
    for (const id of ids) f.add(id);
    await f.run(); expect(f.bridge.inputModelRefresh.offset).toBe(8);
    f.refresh.mockClear();
    if (change === 'target') {
      f.bridge.targetId = 'target-b';
      f.store.db.prepare('UPDATE remote_sync SET sync_environment=?').run('target-b');
    } else f.bridge.generation = '2';
    await f.run();
    expect(f.scan).toHaveBeenNthCalledWith(2, owner, 8, 0);
    expect(f.refresh.mock.calls.map(([id]) => id)).toEqual(ids.slice(0, 8)); f.bridge.stop();
  });
});

describe('remote command task admission', () => {
  it('announces only supported DSH operations and leaves claims untouched when all operations are unavailable', async () => {
    const f = fixture();
    f.bridge.deps.supportsCommand = (type: string) => type === 'send_message';
    expect(f.bridge.advertisedCapabilities()).toContain('session.continue');
    expect(f.bridge.advertisedCapabilities()).not.toContain('approval.respond');
    expect(f.bridge.advertisedCapabilities()).not.toContain('run.cancel');
    expect(f.bridge.supportsCommand('unknown')).toBe(false);
    f.bridge.deps.supportsCommand = () => false;
    expect(await f.bridge.claim()).toBe(false);
    expect(f.requestApi).not.toHaveBeenCalled();
  });

  it('rejects a fresh unsupported operation from a mixed claim without preparing or dispatching it', async () => {
    const f = fixture();
    f.bridge.deps.supportsCommand = (type: string) => type === 'send_message';
    await f.bridge.claim();
    expect(f.store.get('inbox:command-1')).toMatchObject({ state: 'rejected', result: { code: 47019 } });
    expect(f.execute).not.toHaveBeenCalled();
    f.bridge.stop();
  });

  it('does not claim new commands while shared execution evidence is unverified', async () => {
    const f = fixture(); f.store.setControlAdmission(() => false);
    expect(await f.bridge.claim()).toBe(false);
    expect(f.requestApi).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled();
    f.bridge.stop();
  });
  it('does not recover commands when the physical database health check returns false', async () => {
    const f = fixture(); vi.spyOn(f.store, 'verifyExecutionDatabaseHealth').mockResolvedValue(false);
    await expect(f.bridge.reconcile()).rejects.toThrow('REMOTE_EXECUTION_DATABASE_UNHEALTHY');
    expect(f.requestApi).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled(); f.bridge.stop();
  });
  it('preserves a claimed command without preparing an unadmitted existing task', async () => {
    const f = fixture();
    f.store.transaction(() => {
      f.store.db.exec("INSERT INTO cowork_sessions VALUES('existing','Existing',1,1,'idle')");
      f.store.assignNew('existing', owner, 'local_create'); f.store.bindRemote('existing', 'remote', 'desktop');
    });
    f.store.setTaskAdmission(id => id !== 'existing');
    const prepare = vi.spyOn(f.bridge.deps, 'prepare');
    await f.bridge.claim();
    expect(prepare).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled();
    expect(f.store.get('inbox:command-1')).toMatchObject({ state: 'unknown', localSessionId: 'existing', command: { claimId: 'claim', claimToken: 'secret' } });
    await f.bridge.reconcile();
    const body = JSON.parse(String(f.requestApi.mock.calls.find(([, pathname]) => pathname.endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'unknown', requestExecutionPermit: false, localEvidence: null });
    expect(prepare).not.toHaveBeenCalled(); f.bridge.stop();
  });
  it('requires admission after a newly created task is bound and before execution', async () => {
    const f = fixture(); f.store.setTaskAdmission(() => false);
    await f.bridge.claim();
    expect(f.store.sync('local')?.session_id).toBe('remote');
    expect(f.store.get('inbox:command-1')).toMatchObject({ state: 'prepared' });
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.requestApi.mock.calls.some(([, pathname]) => pathname.endsWith('/ack'))).toBe(false);
    f.bridge.stop();
  });
  it('checks admission again after persisting the executing journal', async () => {
    const f = fixture();
    f.bridge.deps.security = { commit: async (_id: string, _operation: unknown, apply: () => void) => { apply(); f.store.setTaskAdmission(() => false); } };
    await f.bridge.claim();
    expect(f.store.get('inbox:command-1')).toMatchObject({ state: 'executing' });
    expect(f.execute).not.toHaveBeenCalled();
    f.bridge.stop();
  });
  it('does not reconstruct a lost claim or infer not-started for an unadmitted task', async () => {
    const f = fixture();
    f.store.transaction(() => {
      f.store.db.exec("INSERT INTO cowork_sessions VALUES('existing','Existing',1,1,'idle')");
      f.store.assignNew('existing', owner, 'local_create'); f.store.bindRemote('existing', 'remote', 'desktop');
    });
    f.store.setTaskAdmission(() => false); (f.envelope as any).currentClaimId = 'lost-claim';
    const prepare = vi.spyOn(f.bridge.deps, 'prepare');
    await f.bridge.reconcile();
    expect(prepare).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled();
    const body = JSON.parse(String(f.requestApi.mock.calls.find(([, pathname]) => pathname.endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'unknown', requestExecutionPermit: false });
    expect(f.store.get('inbox:command-1')).toBeNull(); f.bridge.stop();
  });
  it('reconciles a factual applied result even when further execution is blocked', async () => {
    const f = fixture(); await f.bridge.claim();
    const saved = f.store.get<InboxEntry>('inbox:command-1')!;
    f.store.setControlAdmission(() => false); f.store.setTaskAdmission(() => false);
    await f.bridge.reconcile();
    const body = JSON.parse(String(f.requestApi.mock.calls.find(([, pathname]) => pathname.endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'applied', result: saved.result, requestExecutionPermit: false });
    expect(f.execute).toHaveBeenCalledTimes(1); f.bridge.stop();
  });
});

describe('device synchronization health', () => {
  it('reads only cached memory when SQLite throws and never converts unknown health into a disconnection', () => {
    const { bridge, store, setDisplay } = fixture(); bridge.lastPong = Date.now();
    const read = vi.spyOn(store.db, 'prepare').mockImplementation(() => { throw new Error('projection unavailable'); });
    const get = vi.spyOn(store, 'get').mockImplementation(() => { throw new Error('state unavailable'); });
    try {
      expect(bridge.state()).toMatchObject({ connected: true, syncHealth: { status: RemoteSyncHealthStatus.Idle } });
      setDisplay({ status: RemoteDisplayHealthStatus.Unknown, observedAt: Date.now(), reason: RemoteDisplayHealthFailure.Unavailable });
      expect(bridge.state()).toMatchObject({ connected: true, connectionStatus: 'online', sessionSyncStatus: RemoteSyncStatus.Pending,
        syncHealth: { status: RemoteSyncHealthStatus.Degraded, reason: RemoteSyncHealthReason.StorageDependency, pendingSessions: null } });
      expect(read).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled();
    } finally { read.mockRestore(); get.mockRestore(); bridge.stop(); }
  });
  it('uses the display owner cache for state while business mutations retain authoritative owner checks', async () => {
    const { bridge } = fixture(); bridge.lastPong = Date.now();
    bridge.deps.getDisplayOwner = () => owner;
    const getOwner = vi.spyOn(bridge.deps, 'getOwner').mockImplementation(() => { throw new Error('authoritative owner unavailable'); });
    try {
      expect(bridge.state()).toMatchObject({ owner, connected: true, syncHealth: { status: RemoteSyncHealthStatus.Idle } });
      expect(getOwner).not.toHaveBeenCalled();
      await expect(bridge.configure({ name: 'Requires authority' })).rejects.toThrow('authoritative owner unavailable');
      expect(getOwner).toHaveBeenCalledTimes(1);
    } finally { getOwner.mockRestore(); bridge.stop(); }
  });
  it.each(['pending', 'unknown'])('does not label %s statistics as synced while transport stays online', kind => {
    const { bridge, setDisplay } = fixture(); bridge.lastPong = Date.now();
    setDisplay(kind === 'pending' ? null : { status: RemoteDisplayHealthStatus.Unknown,
      observedAt: Date.now(), reason: RemoteDisplayHealthFailure.Unavailable });
    expect(bridge.state()).toMatchObject({ connected: true, settingsSyncStatus: RemoteSyncStatus.Pending,
      nameSyncStatus: RemoteSyncStatus.Pending, agentCatalogSyncStatus: RemoteSyncStatus.Pending, sessionSyncStatus: RemoteSyncStatus.Pending,
      syncHealth: { status: RemoteSyncHealthStatus.Degraded, statisticsUnavailable: true, pendingSessions: null, lastSuccessfulSyncAt: null } });
    bridge.stop();
  });
  it.each(['account', 'route', 'signout', 'owner-error', 'route-error'])('invalidates cached display data immediately after %s context changes', async change => {
    vi.useFakeTimers();
    const { bridge, display } = fixture(); bridge.lastPong = Date.now(); display.mockRestore();
    const produce = vi.spyOn(bridge.displaySnapshot.options, 'produce').mockResolvedValue(knownDisplay({
      legacy: { pendingSessions: 9, oldest: 1, lastSuccess: '2026-10-01T00:00:00.000Z' } }));
    try {
      expect(bridge.state().syncHealth.statisticsUnavailable).toBe(true);
      bridge.requestDisplaySnapshot();
      await vi.advanceTimersByTimeAsync(0);
      expect(bridge.state()).toMatchObject({ name: 'Desktop', deviceId: 'desktop', syncHealth: { pendingSessions: 9 } });
      const nextOwner = { userId: 'another-owner', scopeKey: 'personal' };
      if (change === 'account') vi.spyOn(bridge.deps, 'getOwner').mockReturnValue(nextOwner);
      if (change === 'signout') vi.spyOn(bridge.deps, 'getOwner').mockReturnValue(null);
      if (change === 'route') vi.spyOn(bridge.deps, 'getApiBaseUrl').mockReturnValue('https://another.example');
      if (change === 'owner-error') vi.spyOn(bridge.deps, 'getOwner').mockImplementation(() => { throw new Error('owner unavailable'); });
      if (change === 'route-error') vi.spyOn(bridge.deps, 'getApiBaseUrl').mockImplementation(() => { throw new Error('route unavailable'); });
      expect(bridge.state()).toMatchObject({ connected: false, name: 'host', deviceId: undefined, workspaces: [], accessRequests: [],
        error: undefined, sessionSyncStatus: RemoteSyncStatus.Pending,
        syncHealth: { statisticsUnavailable: true, pendingSessions: null, lastSuccessfulSyncAt: null } });
      expect(produce).toHaveBeenCalledTimes(1);
    } finally { bridge.stop(); await vi.advanceTimersByTimeAsync(0); vi.useRealTimers(); vi.restoreAllMocks(); }
  });
  it('returns saved local settings immediately while the display sample is unavailable', async () => {
    const { bridge, store, setDisplay, requestApi } = fixture(); setDisplay(null);
    vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
    const saved = await bridge.configure({ enabled: false, name: 'Renamed desktop' });
    expect(saved).toMatchObject({ enabled: false, name: 'Renamed desktop', nameSyncStatus: RemoteSyncStatus.Pending,
      syncHealth: { status: RemoteSyncHealthStatus.Paused, statisticsUnavailable: true } });
    expect(store.get<any>('settings:10001:personal')).toMatchObject({ enabled: false, name: 'Renamed desktop' });
    expect(requestApi).not.toHaveBeenCalled();
    const read = vi.spyOn(store.db, 'prepare').mockImplementation(() => { throw new Error('unavailable'); });
    try {
      expect(bridge.state()).toMatchObject({ enabled: false, name: 'Renamed desktop' });
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); bridge.stop(); }
  });
  it('refreshes the settings ACK while remote access is disabled without activating availability', async () => {
    vi.useFakeTimers();
    const { bridge, display, requestApi } = fixture(); display.mockRestore();
    vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
    const produce = vi.spyOn(bridge.displaySnapshot.options, 'produce').mockResolvedValue(knownDisplay({ settings: { enabled: false } }));
    const content = vi.spyOn(bridge.contentSnapshot, 'read');
    try {
      await bridge.configure({ enabled: false });
      expect(bridge.state().settingsSyncStatus).toBe(RemoteSyncStatus.Pending);
      bridge.requestDisplaySnapshot();
      await vi.advanceTimersByTimeAsync(0);
      expect(produce).toHaveBeenCalledOnce();
      expect(bridge.displayInput().availabilityScope).toBeNull();
      bridge.associationTaskSync({ kind: OwnershipTargetKind.Task, id: 'task' });
      expect(content).toHaveBeenCalledWith(null, 'task');
      expect(bridge.state()).toMatchObject({ enabled: false, connected: false, settingsSyncStatus: RemoteSyncStatus.Synced });
      expect(requestApi).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60000);
      expect(produce).toHaveBeenCalledOnce();
      expect(bridge.state().settingsSyncStatus).toBe(RemoteSyncStatus.Synced);
      bridge.queueControl({ ...bridge.settings(), createSessionAvailable: false });
      expect(bridge.state().settingsSyncStatus).toBe(RemoteSyncStatus.Pending);
      produce.mockResolvedValue(knownDisplay({ settings: { enabled: false }, pendingSettings: true }));
      bridge.requestDisplaySnapshot();
      await vi.advanceTimersByTimeAsync(0); expect(produce).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5000); expect(produce).toHaveBeenCalledTimes(2);
      bridge.requestDisplaySnapshot();
      await vi.advanceTimersByTimeAsync(0); expect(produce).toHaveBeenCalledTimes(3);
      await bridge.configure({ enabled: true });
      expect(bridge.state().settingsSyncStatus).toBe(RemoteSyncStatus.Pending);
    } finally { bridge.stop(); vi.useRealTimers(); vi.restoreAllMocks(); }
  });
  it('keeps incomplete counts separate from confirmed sync failures', () => {
    const { bridge, setDisplay } = fixture(); bridge.lastPong = Date.now();
    const availability = { sessions: 129, pendingSessions: 0, degraded: false, oldest: null, lastSuccess: null,
      lanes: { live: RemoteSyncLaneStatus.Idle }, countsTruncated: true };
    const taskHealth = { failedSessions: 0, isolatedSessions: 0, retryingSessions: 0, taskIssues: [], taskIssuesTruncated: false, countsTruncated: true };
    setDisplay(knownDisplay({ availability, taskHealth }));
    expect(bridge.state()).toMatchObject({ sessionSyncStatus: RemoteSyncStatus.Synced,
      syncHealth: { status: RemoteSyncHealthStatus.Idle, countsTruncated: true } });
    setDisplay(knownDisplay({ availability: { ...availability, pendingSessions: 1 }, taskHealth }));
    expect(bridge.state().syncHealth.status).toBe(RemoteSyncHealthStatus.Syncing);
    setDisplay(knownDisplay({ availability, taskHealth: { ...taskHealth, failedSessions: 1, isolatedSessions: 1 } }));
    expect(bridge.state()).toMatchObject({ sessionSyncStatus: RemoteSyncStatus.Error,
      syncHealth: { status: RemoteSyncHealthStatus.Degraded, failedSessions: 1 } });
    bridge.stop();
  });
  it('keeps acknowledged desktop-only content separate from failed object health in the cached state', () => {
    const { bridge, setDisplay } = fixture(); bridge.lastPong = Date.now();
    const availability = { sessions: 1, pendingSessions: 0, degraded: false, oldest: null, lastSuccess: null,
      lanes: { live: RemoteSyncLaneStatus.Idle }, countsTruncated: false, desktopOnlySessions: 1 };
    setDisplay(knownDisplay({ availability }));
    expect(bridge.state()).toMatchObject({ connected: true, sessionSyncStatus: RemoteSyncStatus.Synced,
      syncHealth: { status: RemoteSyncHealthStatus.Idle, pendingSessions: 0, desktopOnlySessions: 1 } });
    setDisplay(knownDisplay({ availability: { ...availability, pendingSessions: 1, degraded: true },
      taskHealth: { failedSessions: 1, isolatedSessions: 1, retryingSessions: 0, taskIssues: [], taskIssuesTruncated: false } }));
    expect(bridge.state()).toMatchObject({ connected: true, sessionSyncStatus: RemoteSyncStatus.Error,
      syncHealth: { status: RemoteSyncHealthStatus.Degraded, failedSessions: 1, desktopOnlySessions: 1 } });
    setDisplay(null);
    expect(bridge.state().syncHealth).toMatchObject({ statisticsUnavailable: true, pendingSessions: null });
    expect(bridge.state().syncHealth.desktopOnlySessions).toBeUndefined(); bridge.stop();
  });
  it('uses v3 publication health independently of its fenced legacy outbox and historical failure', () => {
    const { bridge, store, setDisplay } = fixture(); store.setEnabledOwner(owner); bridge.lastPong = Date.now();
    store.transaction(() => { store.db.exec("INSERT INTO cowork_sessions VALUES('v3-task','Task',1,1,'idle')"); store.assignNew('v3-task', owner, 'local_create'); });
    expect(store.sync('v3-task')!.needs_snapshot).toBeTruthy(); bridge.sessionSyncFailed = true;
    setDisplay(knownDisplay({ availability: { sessions: 1, pendingSessions: 0, degraded: false, oldest: null, lastSuccess: null, lanes: {}, countsTruncated: false } }));
    expect(bridge.state()).toMatchObject({ connected: true, sessionSyncStatus: RemoteSyncStatus.Synced, syncHealth: { status: RemoteSyncHealthStatus.Idle, pendingSessions: 0 } });
    bridge.stop();
  });
  it('merges current-scope in-flight and backoff state without synchronous storage reads or false idle', () => {
    const { bridge, store, setDisplay } = fixture(); bridge.lastPong = Date.now(); bridge.targetId = 'current-target';
    const scope = `current-target:${owner.userId}:${owner.scopeKey}:desktop`;
    bridge.availability.controlDeadlines.set(`${scope}:control:task`, Date.now() + 1000);
    const read = vi.spyOn(store.db, 'prepare').mockImplementation(() => { throw new Error('database unavailable'); });
    const get = vi.spyOn(store, 'get').mockImplementation(() => { throw new Error('state unavailable'); });
    const scan = vi.spyOn(bridge.availability, 'health').mockImplementation(() => { throw new Error('unexpected synchronous scan'); });
    try {
      expect(bridge.displayInput()).toMatchObject({ database: ':memory:', availabilityScope: scope });
      expect(bridge.state()).toMatchObject({ connected: true, syncHealth: { status: RemoteSyncHealthStatus.Syncing,
        pendingSessions: 1, lanes: { control: RemoteSyncLaneStatus.InFlight } } });
      bridge.availability.failures.set(`${scope}:live:task`, { count: 1, retryAt: Date.now() + 5000 });
      expect(bridge.state()).toMatchObject({ connected: true, sessionSyncStatus: RemoteSyncStatus.Error,
        syncHealth: { status: RemoteSyncHealthStatus.Degraded, pendingSessions: 1,
          lanes: { control: RemoteSyncLaneStatus.InFlight, live: RemoteSyncLaneStatus.Backoff } } });
      setDisplay(knownDisplay({ availability: { sessions: 1, pendingSessions: 0, degraded: false, oldest: null, lastSuccess: null,
        countsTruncated: false, lanes: { control: RemoteSyncLaneStatus.Unknown, live: RemoteSyncLaneStatus.Degraded, recovery: RemoteSyncLaneStatus.Degraded } } }));
      expect(bridge.state().syncHealth.lanes).toEqual({ control: RemoteSyncLaneStatus.Unknown, live: RemoteSyncLaneStatus.Degraded, recovery: RemoteSyncLaneStatus.Degraded });
      setDisplay(null);
      expect(bridge.state().syncHealth).toMatchObject({ status: RemoteSyncHealthStatus.Degraded, statisticsUnavailable: true, pendingSessions: null });
      expect(read).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled(); expect(scan).not.toHaveBeenCalled();
    } finally { read.mockRestore(); get.mockRestore(); scan.mockRestore(); bridge.stop(); }
  });
  it('does not let another environment, account or device transient failure contaminate current display health', () => {
    const { bridge, store } = fixture(); bridge.lastPong = Date.now(); bridge.targetId = 'current-target';
    for (const scope of [`other-target:${owner.userId}:${owner.scopeKey}:desktop`,
      `current-target:other-owner:${owner.scopeKey}:desktop`, `current-target:${owner.userId}:${owner.scopeKey}:other-device`]) {
      bridge.availability.controlDeadlines.set(`${scope}:control:task`, Date.now() + 1000);
      bridge.availability.failures.set(`${scope}:live:task`, { count: 1, retryAt: Date.now() + 5000 });
    }
    const read = vi.spyOn(store.db, 'prepare').mockImplementation(() => { throw new Error('database unavailable'); });
    const get = vi.spyOn(store, 'get').mockImplementation(() => { throw new Error('state unavailable'); });
    try {
      expect(bridge.state()).toMatchObject({ connected: true, sessionSyncStatus: RemoteSyncStatus.Synced,
        syncHealth: { status: RemoteSyncHealthStatus.Idle, pendingSessions: 0, lanes: {} } });
      expect(read).not.toHaveBeenCalled(); expect(get).not.toHaveBeenCalled();
    } finally { read.mockRestore(); get.mockRestore(); bridge.stop(); }
  });
  it('keeps an online idle device idle during and after an empty history scan', async () => {
    const { bridge, store, requestApi } = fixture();
    bridge.stopped = false; bridge.lastPong = Date.now();
    let release!: () => void;
    const scan = vi.spyOn(store, 'flushProjections').mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
    try {
      expect(bridge.state()).toMatchObject({ connected: true, syncHealth: { status: RemoteSyncHealthStatus.Idle, pendingSessions: 0 } });
      bridge.startHistorySync();
      const work = bridge.historyWork;
      expect(work).toBeInstanceOf(Promise);
      expect(bridge.state()).toMatchObject({ connected: true, syncHealth: { status: RemoteSyncHealthStatus.Idle, pendingSessions: 0 } });
      release(); await work;
      expect(bridge.state().syncHealth.status).toBe(RemoteSyncHealthStatus.Idle);
      expect(requestApi).not.toHaveBeenCalled();
    } finally {
      release?.(); await bridge.historyWork; scan.mockRestore(); bridge.stop();
    }
  });
  it('reflects pending content and its ACK on the next display snapshot without a synchronous scan', () => {
    const { bridge, store, setDisplay } = fixture(); store.setEnabledOwner(owner); bridge.lastPong = Date.now();
    bridge.stopped = false;
    bridge.targetId = bridge.targets.activateLegacy({ owner, deviceId: 'desktop' }).targetId;
    try {
      store.transaction(() => {
        store.db.exec("INSERT INTO cowork_sessions VALUES('pending-task','Task',1,1,'idle')");
        store.assignNew('pending-task', owner, 'local_create');
      });
      expect(bridge.historyWork).toBeNull();
      setDisplay(knownDisplay({ legacy: { pendingSessions: 1, oldest: 1, lastSuccess: null } }));
      expect(bridge.state()).toMatchObject({ connected: true, syncHealth: { status: RemoteSyncHealthStatus.Syncing, pendingSessions: 1 } });
      const snapshot = store.snapshot('pending-task');
      const row = store.sync('pending-task')!;
      store.bindRemote('pending-task', row.session_id, 'desktop');
      store.acknowledge('pending-task', 'desktop', row.session_id, snapshot.baseSourceSeq, '1', true, snapshot.snapshotEpoch);
      expect(bridge.state().syncHealth).toMatchObject({ status: RemoteSyncHealthStatus.Syncing, pendingSessions: 1 });
      setDisplay(knownDisplay());
      expect(bridge.state().syncHealth).toMatchObject({ status: RemoteSyncHealthStatus.Idle, pendingSessions: 0 });
    } finally { bridge.stop(); }
  });
  it('continues to surface pending files and failures independently of the history scheduler', () => {
    const { bridge } = fixture(); bridge.lastPong = Date.now();
    try {
      bridge.files = { health: () => ({ pending: 1, degraded: false }), pause: (): void => undefined };
      expect(bridge.state().syncHealth.status).toBe(RemoteSyncHealthStatus.Syncing);
      bridge.files = {
        health: () => ({ pending: 1, degraded: true }),
        issueSummary: () => ({
          total: 21,
          truncated: true,
          issues: [{
            id: 'artifact:s:a',
            kind: RemoteSyncFileIssueKind.Artifact,
            localSessionId: 's',
            sessionTitle: 'Report Task',
            fileName: 'report.pdf',
            status: RemoteSyncFileIssueStatus.Retrying,
            reason: RemoteSyncFileIssueReason.TransferBusy,
            nextRetryAt: Date.now() + 30_000,
            retryable: true,
          }],
        }),
        pause: (): void => undefined,
      };
      expect(bridge.state().syncHealth).toMatchObject({
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Files,
        failedFiles: 21,
        fileIssuesTruncated: true,
        fileIssues: [expect.objectContaining({ id: 'artifact:s:a', fileName: 'report.pdf', retryable: true })],
      });
      bridge.sessionSyncFailed = true;
      expect(bridge.state().syncHealth).toMatchObject({ status: RemoteSyncHealthStatus.Degraded, reason: RemoteSyncHealthReason.Projection });
    } finally { bridge.stop(); }
  });
});

describe('ownership association synchronization', () => {
  function claimed() {
    const value = fixture();
    value.bridge.targetId = RemoteEnvironment.Test;
    const { store } = value;
    store.db.exec("ALTER TABLE cowork_sessions ADD COLUMN agent_id TEXT; INSERT INTO cowork_sessions VALUES('claimed-task','History',1,1,'idle','claimed-agent'); INSERT INTO cowork_sessions VALUES('future-task','New',1,1,'idle','claimed-agent');");
    store.transaction(() => {
      store.assignNew('claimed-task', owner, 'manual_claim');
      store.assignNew('future-task', owner, 'local_create');
      new OwnershipAssociationStore(store).save({ operation_id: 'claim', owner_user_id: owner.userId, owner_scope_key: owner.scopeKey,
        request_id: 'request', commit_request_hash: 'request-hash', manifest_hash: 'manifest-hash', target_kind: OwnershipTargetKind.Agent,
        target_id: 'claimed-agent', associated_at: 1, remote_admissions_json: '{}', manifest_json: JSON.stringify({
          kind: OwnershipTargetKind.Agent, targetId: 'claimed-agent', agentId: 'claimed-agent', agentVersion: '2',
          associatedSessionIds: ['claimed-task'], retainedSessionIds: [], affectedAgentIds: ['claimed-agent'],
        }) });
    });
    return value;
  }
  it('blocks the whole unadmitted Agent including later tasks and does not admit from a detail read', () => {
    const { bridge, store } = claimed();
    expect(bridge.ownershipSyncBlocked('claimed-task')).toBe(true);
    expect(bridge.ownershipSyncBlocked('future-task')).toBe(true);
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'claimed-task' })).toBe(OwnershipSyncState.WaitingService);
    expect(new OwnershipAssociationStore(store).list(owner)[0].remote_admissions_json).toBe('{}');
    bridge.stop();
  });
  it('keeps admitted work recoverable after the flag turns off but gates a different device', () => {
    const { bridge, store } = claimed();
    bridge.ownershipClaimCapability = { environment: RemoteEnvironment.Test, owner, enabled: true };
    expect(bridge.ownershipSyncBlocked('claimed-task')).toBe(false);
    expect(new OwnershipAssociationStore(store).list(owner)[0].remote_admissions_json).not.toBe('{}');
    bridge.ownershipClaimCapability.enabled = false;
    expect(bridge.ownershipSyncBlocked('future-task')).toBe(false);
    bridge.registration.deviceId = 'replacement';
    expect(bridge.ownershipSyncBlocked('claimed-task')).toBe(true);
    bridge.stop();
  });
  it('reports pending and failed task persistence independently from a healthy websocket', () => {
    const { bridge, store } = claimed();
    bridge.ownershipClaimCapability = { environment: RemoteEnvironment.Test, owner, enabled: true };
    bridge.ownershipSyncBlocked('claimed-task');
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'claimed-task' })).toBe(OwnershipSyncState.Pending);
    store.put('syncFailure:claimed-task', { code: 47019 });
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'claimed-task' })).toBe(OwnershipSyncState.Failed);
    bridge.stop();
  });
  it('keeps an owned task pending while the bridge has not adopted the current login', () => {
    const { bridge } = claimed();
    bridge.owner = null;
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'claimed-task' })).toBe(OwnershipSyncState.Pending);
    bridge.stop();
  });
  it('decouples ownership claim capability snapshot from local cloudSync enabled flag while keeping remote admission gated', () => {
    const { bridge, store } = claimed();
    bridge.agentCatalog = {};
    bridge.accountRoute = 'https://example.com';
    bridge.accountRouteEpoch = 0;

    // Before capabilities are fetched, snapshot is Unknown (do not misreport as server unsupported).
    expect(bridge.getOwnershipClaimCapabilitySnapshot()).toEqual({
      state: OwnershipClaimCapabilityState.Unknown,
      fresh: false,
    });
    expect(bridge.isOwnershipClaimSupported()).toBe(true);
    expect(bridge.ownershipSyncBlocked('claimed-task')).toBe(true);

    // Once capabilities are verified as Supported, disabling local cloudSync still reports Supported
    // for batch preview, while remote admission stays blocked.
    bridge.ownershipClaimCapability = { environment: RemoteEnvironment.Test, owner, enabled: true };
    bridge.lastCapabilityCheck = Date.now();
    store.put(bridge.settingsKey(), { enabled: false, name: 'Desktop', settingsVersion: '1', workspaces: [] });
    expect(bridge.getOwnershipClaimCapabilitySnapshot()).toEqual({
      state: OwnershipClaimCapabilityState.Supported,
      fresh: true,
    });
    expect(bridge.isOwnershipClaimSupported()).toBe(true);
    expect(bridge.ownershipSyncBlocked('claimed-task')).toBe(true);

    // Explicit server lack of agent_ownership_claim_v1 reports Unsupported.
    bridge.ownershipClaimCapability = { environment: RemoteEnvironment.Test, owner, enabled: false };
    expect(bridge.getOwnershipClaimCapabilitySnapshot()).toEqual({
      state: OwnershipClaimCapabilityState.Unsupported,
      fresh: true,
    });
    expect(bridge.isOwnershipClaimSupported()).toBe(false);
    bridge.stop();
  });
});

describe('session synchronization recovery', () => {
  const bridges: RemoteBridge[] = [];
  afterEach(() => { for (const bridge of bridges.splice(0)) bridge.stop(); vi.restoreAllMocks(); });

  function syncing(beginCommitted = false) {
    const value = fixture();
    const { bridge, store, requestApi } = value;
    const target = bridge.targets.activateLegacy({ owner, deviceId: 'desktop', allowPartialLegacy: true });
    bridge.targetId = target.targetId;
    store.publicationOrigins.confirm(owner, 'https://example.com', null, target.targetId);
    store.setProjectionIdentity(target.targetId, owner, 'desktop');
    store.setFileEnvironment(target.targetId);
    bridges.push(bridge); store.setWake(() => {}); store.setEnabledOwner(owner);
    store.transaction(() => {
      store.db.prepare("INSERT INTO cowork_sessions VALUES ('sync-task','History',1,1,'idle')").run();
      store.assignNew('sync-task', owner, 'local_create');
    });
    store.snapshot('sync-task');
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    requestApi.mockImplementation(async (_owner, pathname) => {
      const saved = store.get<any>('import:sync-task')!;
      const receipt = { sessionId: saved.sessionId, committedSourceSeq: saved.baseSourceSeq, committedSeq: '1', stateVersion: '1' };
      let data: any;
      if (pathname.endsWith('/sync/imports')) data = { ...receipt, state: beginCommitted ? 'committed' : 'uploading' };
      else if (pathname.endsWith('/commit')) data = { ...receipt, state: 'committed' };
      else if (pathname.includes('/parts/')) data = {};
      else throw new Error(`Unexpected synchronization request ${pathname}`);
      return new Response(JSON.stringify({ code: 0, message: 'success', data }));
    });
    return { ...value, warning };
  }

  function expireTaskRetry(bridge: any, store: RemoteStore, id = 'sync-task'): void {
    const context = bridge.taskContext();
    store.db.prepare(`UPDATE remote_sync_task_state SET next_retry_at=0,server_retry_at=0
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?`)
      .run(context.owner.userId, context.owner.scopeKey, context.target, context.deviceId, id);
  }

  function acknowledgeSnapshot(store: RemoteStore): void {
    const snapshot = store.snapshot('sync-task');
    const row = store.sync('sync-task')!;
    store.bindRemote('sync-task', row.session_id, 'desktop');
    store.acknowledge('sync-task', 'desktop', row.session_id, snapshot.baseSourceSeq, '1', true, snapshot.snapshotEpoch);
  }

  it('replaces pre-upgrade plaintext with a new snapshot and preserves original event IDs and bytes until commit', async () => {
    const { bridge, store, requestApi } = syncing();
    acknowledgeSnapshot(store);
    const secret = 'legacy-private-value';
    store.transaction(() => store.db.prepare("INSERT INTO cowork_messages VALUES ('m','sync-task','user',?,NULL,2,2)").run(`password=${secret}`));
    // Represent the bytes and hashes written by the previous desktop release.
    store.db.prepare("UPDATE remote_outbox SET event_json=replace(event_json,'[redacted]',?) WHERE session_id='sync-task'").run(secret);
    store.db.prepare("UPDATE remote_projection SET hash='legacy',record_json=replace(record_json,'[redacted]',?) WHERE session_id='sync-task'").run(secret);
    store.db.exec('DROP TABLE remote_privacy_rebuilds');
    new RemoteStore(store.db, { restoreRuns: false });
    const originals = store.pending('sync-task'), oldAck = store.sync('sync-task')!.ack_seq;
    expect(JSON.stringify(originals)).toContain(secret);
    await bridge.syncSession(store.sync('sync-task'), () => true, bridge.taskContext(), false);
    expect(requestApi).not.toHaveBeenCalled();
    expect(store.sync('sync-task')).toMatchObject({ ack_seq: oldAck, needs_snapshot: 1 });
    expect(store.pending('sync-task').slice(0, originals.length)).toEqual(originals);
    const acceptedThrough = originals.at(-1)!.sourceSeq;
    requestApi.mockImplementationOnce(async (_owner, pathname) => {
      expect(pathname).toContain('/sync/state?');
      return new Response(JSON.stringify({ code: 0, data: { localSessionId: 'sync-task', sessionId: store.sync('sync-task')!.session_id,
        deviceId: 'desktop', lastSeq: '1', lastSourceSeq: acceptedThrough, syncProtocolVersion: 1 } }));
    });
    await bridge.syncSession(store.sync('sync-task'), () => true, bridge.taskContext(), false);
    const calls = requestApi.mock.calls;
    const begin = calls.find(([,path]) => path.endsWith('/sync/imports'))!;
    expect(JSON.parse(String(begin[2].body)).expectedSourceSeq).toBe(acceptedThrough);
    expect(calls.some(([,path]) => path.includes('/parts/'))).toBe(true);
    expect(calls.some(([,path]) => path.endsWith('/sync/batches'))).toBe(false);
    expect(JSON.stringify(calls)).not.toContain(secret);
    expect(JSON.stringify(calls)).toContain('[redacted]');
    expect(store.sync('sync-task')!.ack_seq).toBeGreaterThan(oldAck);
    expect(store.pending('sync-task')).toEqual([]);
  });

  it('aborts an attempted pre-upgrade import by its original ID and manifest before creating any replacement', async () => {
    const { bridge, store, requestApi } = syncing();
    const sessionId = 'sync-task', row = store.sync(sessionId)!;
    const snapshot = store.snapshot(sessionId), secret = 'old-import-private-value';
    const record = snapshot.records.find(item => item.payload.session)!;
    record.payload.session.preview = `cookie: ${secret}`;
    const payload = { records: snapshot.records };
    const descriptor = { partNo: 0, payloadHash: payloadHash(payload), byteSize: Buffer.byteLength(stableJson(payload)) };
    const original = { sessionId: row.session_id, importId: 'old-private-import', expectedSourceSeq: '0', expectedServerSeq: '0',
      baseSourceSeq: snapshot.baseSourceSeq, snapshotEpoch: snapshot.snapshotEpoch, beginAttempted: true, beginConfirmed: true,
      manifest: { partCount: 1, recordCounts: { 'session.upsert': 1 }, manifestHash: payloadHash([descriptor]) }, parts: [{ ...descriptor, payload }] };
    store.put(`import:${sessionId}`, original);
    store.db.prepare('INSERT INTO remote_privacy_rebuilds(session_id) VALUES(?)').run(sessionId);
    const receipt = { ...descriptor, importId: original.importId, sessionId: row.session_id, manifestHash: original.manifest.manifestHash,
      expectedSourceSeq: '0', expectedServerSeq: '0', baseSourceSeq: original.baseSourceSeq, stateVersion: '7' };
    let allowAbort = false;
    requestApi.mockImplementation(async (_owner, pathname, init) => {
      expect(store.get(`import:${sessionId}`)).toEqual(original);
      expect(String(init.body || '')).not.toContain(secret);
      if (pathname.endsWith('/abort')) {
        expect(JSON.parse(String(init.body)).expectedStateVersion).toBe('7');
        if (!allowAbort) throw new TypeError('offline');
      } else expect(pathname.endsWith(`/sync/imports/${original.importId}`) && init.method === 'GET').toBe(true);
      return new Response(JSON.stringify({ code: 0, data: { ...receipt, state: pathname.endsWith('/abort') ? 'aborted' : 'uploading' } }));
    });
    await expect(bridge.importSession(row, original)).rejects.toThrow('offline');
    expect(store.get(`import:${sessionId}`)).toEqual(original);
    allowAbort = true;
    await bridge.importSession(row, original);
    expect(store.get(`import:${sessionId}`)).toBeNull();
    expect(store.sync(sessionId)).toMatchObject({ ack_seq: row.ack_seq, needs_snapshot: 1 });
    expect(store.needsPrivacyRebuild(sessionId)).toBe(true);
  });

  it('persists a dependency transition only after real current-context HTTP success', async () => {
    const { bridge, requestApi } = syncing(); const context = bridge.taskContext();
    requestApi.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(bridge.api('/sync/state?localSessionId=sync-task')).rejects.toThrow('fetch failed');
    expect(bridge.recoveryDependency.epoch(context)).toBe(0);
    requestApi.mockResolvedValue(new Response(JSON.stringify({ code: 0, data: {} })));
    await bridge.api('/sync/state?localSessionId=sync-task'); expect(bridge.recoveryDependency.epoch(context)).toBe(1);
    requestApi.mockResolvedValue(new Response(JSON.stringify({ code: 0, data: {} })));
    await bridge.api('/sync/state?localSessionId=sync-task'); expect(bridge.recoveryDependency.epoch(context)).toBe(1);
  });
  it('does not treat a cached capability snapshot as restored network evidence', async () => {
    const { bridge, requestApi } = syncing(); const context = bridge.taskContext();
    requestApi.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(bridge.api('/sync/state?localSessionId=sync-task')).rejects.toThrow('fetch failed');
    const support = { enabled: true, protocolVersions: [1], projectionVersions: [1], capabilities: [RemoteCapability.SameAccountAccess] };
    await bridge.refreshCapabilities(support); expect(bridge.recoveryDependency.epoch(context)).toBe(0);
    requestApi.mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: support })));
    await bridge.refreshCapabilities(); expect(bridge.recoveryDependency.epoch(context)).toBe(1);
  });

  it('does not use a late HTTP response for a different registered device', async () => {
    const { bridge, requestApi } = syncing(); const context = bridge.taskContext();
    requestApi.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(bridge.api('/sync/state?localSessionId=sync-task')).rejects.toThrow('fetch failed');
    let resolve!: (value: Response) => void;
    requestApi.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const pending = bridge.api('/sync/state?localSessionId=sync-task');
    bridge.registration = { ...bridge.registration, deviceId: 'another-device' };
    resolve(new Response(JSON.stringify({ code: 0, data: {} }))); await pending;
    expect(bridge.recoveryDependency.epoch(context)).toBe(0); expect(bridge.recoveryDependency.epoch(bridge.taskContext())).toBe(0);
  });

  it.each(['committed', 'uploading', 'expired'])('automatically verifies an old isolated %s import before the original pipeline publishes', async terminal => {
    const { bridge, store, requestApi, execute } = syncing();
    requestApi.mockRejectedValueOnce(new RemoteApiError(47019, 'Invalid request', { reason: 'INVALID_REMOTE_REQUEST' }, 400));
    await bridge.syncSessions();
    const original = store.get<any>('import:sync-task')!;
    expect(original).not.toBeNull();
    const context = bridge.taskContext();
    store.db.prepare('UPDATE remote_sync_task_state SET auto_probe_next_at=0').run();
    const operations: Array<{ method: string; path: string; importId?: string }> = [];
    requestApi.mockImplementation(async (_owner, pathname, init) => {
      const saved = store.get<any>('import:sync-task') || original;
      const body = init.body ? JSON.parse(String(init.body)) : null;
      operations.push({ method: init.method, path: pathname, importId: body?.importId });
      const row = store.sync('sync-task')!;
      const receipt = { importId: saved.importId, sessionId: saved.sessionId, manifestHash: saved.manifest.manifestHash,
        baseSourceSeq: saved.baseSourceSeq, expectedSourceSeq: saved.expectedSourceSeq, expectedServerSeq: saved.expectedServerSeq,
        stateVersion: '2', committedSourceSeq: saved.baseSourceSeq, committedSeq: '1' };
      let data: any;
      if (pathname.includes('/sync/state?')) data = { deviceId: 'desktop', sessionId: row.session_id, localSessionId: row.local_id,
        syncProtocolVersion: 1, streamEpoch: null, lastSourceSeq: terminal === 'committed' ? original.baseSourceSeq : String(row.ack_seq),
        lastSeq: row.server_seq, sourcePurgeSeq: '0', eventPurgeSeq: '0', activeImport: null };
      else if (init.method === 'GET') data = { ...receipt, state: saved.importId === original.importId ? terminal : 'uploading' };
      else if (pathname.endsWith('/sync/imports')) data = { ...receipt, state: saved.importId === original.importId ? terminal : 'uploading' };
      else if (pathname.endsWith('/commit')) data = { ...receipt, state: 'committed' };
      else if (pathname.includes('/parts/')) { const part = saved.parts.find((value: any) => pathname.endsWith(`/parts/${value.partNo}`)); data = { partNo: part.partNo, payloadHash: part.payloadHash, byteSize: part.byteSize }; }
      else throw new Error('Unexpected recovery request');
      return new Response(JSON.stringify({ code: 0, data }));
    });
    await bridge.automaticRecovery.tick(context, bridge.syncContext());
    await bridge.automaticRecovery.tick(context, bridge.syncContext());
    expect(operations).toHaveLength(2); expect(operations.every(operation => operation.method === 'GET')).toBe(true);
    expect(bridge.taskSync.get(context, 'sync-task').phase).toBe('reconciling');
    expect(store.get('syncFailure:sync-task')).not.toBeNull();
    for (let turn = 0; turn < 12 && store.get('syncFailure:sync-task'); turn++) await bridge.syncSessions(true);
    const final = store.sync('sync-task')!;
    expect(final.ack_seq).toBe(final.source_seq); expect(final.needs_snapshot).toBe(0);
    expect(store.get('syncFailure:sync-task')).toBeNull(); expect(execute).not.toHaveBeenCalled();
    if (terminal === 'committed') expect(operations.every(operation => operation.method === 'GET')).toBe(true);
    if (terminal === 'uploading') expect(operations.filter(operation => operation.importId).every(operation => operation.importId === original.importId)).toBe(true);
  });

  it('clears a failed import after a later commit and logs no sensitive error content', async () => {
    const { bridge, store, requestApi, warning, setDisplay } = syncing();
    const secret = 'private conversation and device credential';
    requestApi.mockRejectedValueOnce(new RemoteApiError(503, secret, { reason: 'TEMPORARILY_UNAVAILABLE', accessToken: secret }, 503));
    await bridge.syncSessions();
    const failure = store.get<any>('syncFailure:sync-task');
    expect(failure.code).toBe(503);
    expect(store.get('import:sync-task')).not.toBeNull();
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'sync-task' })).toBe(OwnershipSyncState.Failed);
    setDisplay(knownDisplay({ taskHealth: { failedSessions: 1, retryingSessions: 1, isolatedSessions: 0, taskIssues: [], taskIssuesTruncated: false } }));
    expect(bridge.state()).toMatchObject({ error: undefined, errorCode: undefined, sessionSyncStatus: RemoteSyncStatus.Error });
    expect(warning.mock.calls.filter(([message]) => message === '[RemoteSync] Session synchronization failed')).toHaveLength(1);
    expect(JSON.stringify(warning.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(warning.mock.calls)).not.toContain('accessToken');
    expireTaskRetry(bridge, store);

    await bridge.syncSessions();
    expect(store.get('syncFailure:sync-task')).toBeNull();
    expect(store.get('import:sync-task')).toBeNull();
    expect(store.pending('sync-task')).toEqual([]);
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'sync-task' })).toBe(OwnershipSyncState.Synced);
    setDisplay(knownDisplay());
    expect(bridge.state()).toMatchObject({ error: undefined, errorCode: undefined, sessionSyncStatus: RemoteSyncStatus.Synced });
  });

  it('preserves quota dependency waits and original imports across an explicit reconnect', async () => {
    const { bridge, store, requestApi } = syncing();
    vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
    requestApi.mockRejectedValueOnce(new RemoteApiError(47012, 'quota exceeded', { reason: 'REPLY_CONTENT_QUOTA_EXCEEDED' }, 413));
    await bridge.syncSessions();
    const saved = store.get<any>('import:sync-task');
    const failure = store.get<any>('syncFailure:sync-task');
    store.put('syncFailure:sync-task', { ...failure, retryAt: 0 });
    await bridge.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(1);
    expect(store.get<any>('import:sync-task')?.importId).toBe(saved.importId);
    await bridge.configure({ retry: true });
    await bridge.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(1);
    expect(store.get<any>('syncFailure:sync-task')?.code).toBe(47012);
    expect(store.get<any>('import:sync-task')?.importId).toBe(saved.importId);
    expect(bridge.taskSync.get(bridge.taskContext(), 'sync-task').phase).toBe('waiting_dependency');
  });

  for (const change of ['stop', 'account', 'projection'] as const) it(`stops a snapshot publication when ${change} changes after content upload`, async () => {
    const { bridge, store, requestApi } = syncing();
    vi.spyOn(bridge, 'uploadReplyContents').mockImplementation(async () => {
      if (change === 'stop') bridge.stop();
      else if (change === 'account') bridge.deps.getOwner = () => ({ userId: 'other', scopeKey: 'personal' });
      else bridge.projectionVersion = 4;
    });
    await bridge.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(1);
    expect(requestApi.mock.calls[0][1]).toBe('/api/remote/v1/sync/imports');
    expect(store.get<any>('import:sync-task')?.beginConfirmed).toBe(true);
    expect(store.sync('sync-task')!.ack_seq).toBe(0);
  });

  for (const localExists of [true, false]) it(`stops retrying a remotely deleted session while preserving its local state (local exists: ${localExists})`, async () => {
    const { bridge, store, requestApi } = syncing();
    store.transaction(() => {
      store.db.prepare("INSERT INTO cowork_messages VALUES ('retained-message','sync-task','assistant','Keep local content',NULL,1,1)").run();
      store.project('sync-task');
    });
    if (!localExists) {
      store.transaction(() => { store.db.prepare('DELETE FROM cowork_sessions WHERE id=?').run('sync-task'); store.project('sync-task'); });
    }
    const pending = store.pending('sync-task');
    const before = store.sync('sync-task')!;
    const messages = store.db.prepare('SELECT * FROM cowork_messages WHERE session_id=?').all('sync-task');
    requestApi.mockRejectedValueOnce(new RemoteApiError(47010, 'Session deleted', { reason: 'SESSION_DELETED' }, 410));
    await bridge.syncSessions();
    const savedImport = store.get('import:sync-task');
    expect(savedImport).not.toBeNull();
    expect(store.get('syncFailure:sync-task')).toMatchObject({ code: 47010, httpStatus: 410, reason: 'SESSION_DELETED', blocked: true });
    await bridge.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(1);

    const restarted: any = new RemoteBridge(bridge.deps); bridges.push(restarted);
    restarted.owner = owner; restarted.registration = { ...bridge.registration }; restarted.generation = '1'; restarted.targetId = bridge.targetId;
    await restarted.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(1);
    expect(store.pending('sync-task')).toEqual(pending);
    expect(store.sync('sync-task')).toMatchObject({ session_id: before.session_id, ack_seq: before.ack_seq, source_seq: before.source_seq });
    expect(store.get('import:sync-task')).toEqual(savedImport);
    expect(!!store.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get('sync-task')).toBe(localExists);
    expect(store.db.prepare('SELECT * FROM cowork_messages WHERE session_id=?').all('sync-task')).toEqual(messages);

    store.transaction(() => {
      store.db.prepare("INSERT INTO cowork_sessions VALUES ('healthy-task','Other',1,1,'idle')").run();
      store.assignNew('healthy-task', owner, 'local_create');
    });
    requestApi.mockImplementation(async (_owner, pathname) => {
      const saved = store.get<any>('import:healthy-task')!;
      expect(saved).not.toBeNull();
      const data = { sessionId: saved.sessionId, committedSourceSeq: saved.baseSourceSeq, committedSeq: '1', stateVersion: '1', state: 'committed' };
      expect(pathname).toBe('/api/remote/v1/sync/imports');
      return new Response(JSON.stringify({ code: 0, data }));
    });
    await restarted.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(2);
    expect(store.sync('healthy-task')!.ack_seq).toBe(store.sync('healthy-task')!.source_seq);
    expect(store.get('syncFailure:healthy-task')).toBeNull();
    expect(store.get('import:sync-task')).toEqual(savedImport);
    expect(store.pending('sync-task')).toEqual(pending);
  });

  for (const failure of [
    new RemoteApiError(47010, 'Other error', { reason: 'OTHER_REASON' }, 410),
    new RemoteApiError(47019, 'Other error', { reason: 'SESSION_DELETED' }, 410),
    new RemoteApiError(47010, 'Other error', { reason: 'SESSION_DELETED' }, 503),
  ]) it(`never closes the stream on non-deletion errors (${failure.code}/${failure.httpStatus}/${failure.data.reason})`, async () => {
    const { bridge, store, requestApi } = syncing(true);
    requestApi.mockRejectedValueOnce(failure);
    await bridge.syncSessions();
    const saved = store.get<any>('syncFailure:sync-task');
    const retryable = failure.httpStatus >= 500;
    expect(bridge.taskSync.get(bridge.taskContext(), 'sync-task').phase).toBe(retryable ? 'backoff' : 'isolated');
    const originalImport = store.get<any>('import:sync-task');
    expireTaskRetry(bridge, store);
    await bridge.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(retryable ? 2 : 1);
    if (retryable) expect(store.get('syncFailure:sync-task')).toBeNull();
    else {
      expect(store.get('syncFailure:sync-task')).toEqual(saved);
      expect(store.get<any>('import:sync-task')?.importId).toBe(originalImport.importId);
    }
  });

  it('clears a previous failure when begin returns an already committed import', async () => {
    const { bridge, store, requestApi } = syncing(true);
    requestApi.mockRejectedValueOnce(new RemoteApiError(503, 'Begin acknowledgement was lost', null, 503));
    await bridge.syncSessions();
    const saved = store.get<any>('import:sync-task');
    expireTaskRetry(bridge, store);

    await bridge.syncSessions();
    expect(requestApi).toHaveBeenCalledTimes(2);
    expect(requestApi.mock.calls.every(call => call[1].endsWith('/sync/imports'))).toBe(true);
    expect(store.sync('sync-task')!.ack_seq).toBe(Number(saved.baseSourceSeq));
    expect(store.get('syncFailure:sync-task')).toBeNull();
    expect(store.get('import:sync-task')).toBeNull();
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'sync-task' })).toBe(OwnershipSyncState.Synced);
    expect(bridge.state()).toMatchObject({ error: undefined, errorCode: undefined, sessionSyncStatus: RemoteSyncStatus.Synced });
  });

  for (const failureAt of ['commit', 'ack'] as const) it(`preserves the failed import and outbox when ${failureAt} fails`, async () => {
    const { bridge, store, requestApi } = syncing();
    const successfulRequest = requestApi.getMockImplementation()!;
    requestApi.mockImplementation(async (actor, pathname, init) => {
      if (pathname.endsWith('/commit')) {
        if (failureAt === 'commit') throw new RemoteApiError(47025, 'Commit baseline changed');
        return new Response(JSON.stringify({ code: 0, data: { committedSourceSeq: '999', committedSeq: '1' } }));
      }
      return successfulRequest(actor, pathname, init);
    });
    store.put('syncFailure:sync-task', { code: 47019, retryAt: 0 });
    const pending = store.pending('sync-task');
    const before = store.sync('sync-task')!;
    // A malformed import receipt pauses that session without failing the independent control lane.
    await bridge.syncSessions();

    if (failureAt === 'commit') expect(store.get<any>('syncFailure:sync-task')?.code).toBe(47025);
    else expect(bridge.taskSync.get(bridge.taskContext(), 'sync-task')?.phase).toBe('isolated');
    expect(store.get<any>('import:sync-task')?.beginConfirmed).toBe(true);
    expect(store.pending('sync-task')).toEqual(pending);
    expect(store.sync('sync-task')!.ack_seq).toBe(before.ack_seq);
    expect(store.sync('sync-task')!.needs_snapshot).toBe(1);
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'sync-task' })).toBe(OwnershipSyncState.Failed);
  });

  it('persists a deferred failure after storage recovery before resuming the original task', async () => {
    const { bridge, store, requestApi } = syncing();
    requestApi.mockRejectedValueOnce(new RemoteApiError(503, 'Temporary transport failure', null, 503));
    vi.spyOn(bridge.taskSync, 'fail').mockImplementationOnce(() => { throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }); });
    await bridge.syncSessions();
    expect(bridge.taskMemoryBlocks.size).toBe(1);
    expect(bridge.state().syncHealth.reason).toBe(RemoteSyncHealthReason.StorageDependency);
    const operation = store.get<any>('import:sync-task');
    expect(operation).not.toBeNull();
    const sent = requestApi.mock.calls.length;
    bridge.taskMemoryBlocks.get('sync-task').retryAt = 0;
    await bridge.syncSessions();
    expect(bridge.taskMemoryBlocks.size).toBe(0);
    expect(bridge.taskSync.get(bridge.taskContext(), 'sync-task').phase).toBe('backoff');
    expect(store.get<any>('import:sync-task').importId).toBe(operation.importId);
    expect(requestApi).toHaveBeenCalledTimes(sent);
  });
  it('repairs an old failure marker on an acknowledged task before its retry deadline', async () => {
    const { bridge, store, requestApi } = syncing();
    acknowledgeSnapshot(store);
    bridge.sessionSyncFailed = true;
    store.put('syncFailure:sync-task', { code: 47019, retryAt: Date.now() + 60000 });

    await bridge.syncSessions();
    expect(requestApi).not.toHaveBeenCalled();
    expect(store.get('syncFailure:sync-task')).toBeNull();
    expect(bridge.associationSyncState({ kind: OwnershipTargetKind.Task, id: 'sync-task' })).toBe(OwnershipSyncState.Synced);
    expect(bridge.state()).toMatchObject({ error: undefined, errorCode: undefined, sessionSyncStatus: RemoteSyncStatus.Synced });
  });

  it('does not restore the previous account synchronization warning after a pending retention fence finishes', async () => {
    const { bridge, store, setDisplay } = syncing();
    const failure = { code: 47019, blocked: true };
    store.put('syncFailure:sync-task', failure);
    bridge.sessionSyncFailed = true;
    let currentOwner = owner;
    vi.spyOn(bridge.deps, 'getOwner').mockImplementation(() => currentOwner);
    vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
    let releaseFence!: () => void;
    const pendingFence = new Promise<void>(resolve => { releaseFence = resolve; });
    const fence = vi.spyOn(bridge, 'ensureRetentionFence').mockReturnValue(pendingFence);
    const sync = bridge.syncSessions();
    await vi.waitFor(() => expect(fence).toHaveBeenCalledTimes(1));
    currentOwner = { userId: '20002', scopeKey: 'personal' }; setDisplay(null);
    bridge.accountChanged();
    expect(bridge.state().sessionSyncStatus).toBe(RemoteSyncStatus.Pending);
    releaseFence();
    await sync;
    expect(bridge.state()).toMatchObject({ owner: currentOwner, sessionSyncStatus: RemoteSyncStatus.Pending });
    expect(store.get('syncFailure:sync-task')).toEqual(failure);
  });

  it('retains the synchronization summary while another owned task still has a failure', async () => {
    const { bridge, store, requestApi, setDisplay } = syncing();
    acknowledgeSnapshot(store);
    store.transaction(() => {
      store.db.prepare("INSERT INTO cowork_sessions VALUES ('other-task','Other',1,1,'idle')").run();
      store.assignNew('other-task', owner, 'local_create');
    });
    const failure = { code: 47019, retryAt: Date.now() + 60000 };
    store.put('syncFailure:sync-task', failure);
    store.put('syncFailure:other-task', failure);
    bridge.sessionSyncFailed = true;

    await bridge.syncSessions();
    expect(requestApi).not.toHaveBeenCalled();
    expect(store.get('syncFailure:sync-task')).toBeNull();
    expect(store.get('syncFailure:other-task')).toEqual(failure);
    setDisplay(knownDisplay({ taskHealth: { failedSessions: 1, retryingSessions: 1, isolatedSessions: 0, taskIssues: [], taskIssuesTruncated: false } }));
    expect(bridge.state()).toMatchObject({ error: undefined, errorCode: undefined, sessionSyncStatus: RemoteSyncStatus.Error });
  });

  for (const pendingState of ['snapshot', 'source', 'dirty', 'import', 'outbox', 'device'] as const) {
    it(`keeps an old failure marker while ${pendingState} still needs recovery`, async () => {
      const { bridge, store, requestApi } = syncing();
      acknowledgeSnapshot(store);
      if (pendingState === 'snapshot') store.requireSnapshot('sync-task');
      if (pendingState === 'source') store.db.prepare('UPDATE remote_sync SET source_seq=source_seq+1 WHERE local_id=?').run('sync-task');
      if (pendingState === 'dirty') {
        // Keep queued dirt visible while isolating the failure cleanup guard from admission transactions.
        vi.spyOn(bridge, 'ownershipSyncBlocked').mockReturnValue(false);
        store.db.prepare('INSERT OR IGNORE INTO remote_dirty VALUES (?)').run('sync-task');
      }
      if (pendingState === 'import') store.put('import:sync-task', { importId: 'pending' });
      if (pendingState === 'outbox') store.db.prepare('INSERT INTO remote_outbox VALUES (?,1,?)').run('sync-task', JSON.stringify({ sourceSeq: '1' }));
      if (pendingState === 'device') store.bindRemote('sync-task', store.sync('sync-task')!.session_id, 'other-device');
      const failure = { code: 47019, retryAt: Date.now() + 60000 };
      store.put('syncFailure:sync-task', failure);

      await bridge.syncSessions();
      expect(requestApi).not.toHaveBeenCalled();
      expect(store.get('syncFailure:sync-task')).toEqual(failure);
    });
  }
});

describe('command execution safety', () => {
  it('durably prepares before received ACK and dispatches only once across duplicate claims', async () => {
    const { bridge, execute, store, calls } = fixture();
    await bridge.claim(); await bridge.claim();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe('applied');
    expect(calls.indexOf('/api/remote/v1/commands/command-1/ack:received')).toBeLessThan(calls.indexOf('execute'));
    expect(store.sync('local')!.device_id).toBe('desktop'); bridge.stop();
  });
  it('does not dispatch after generation loss during received ACK', async () => {
    const { bridge, execute, store, disconnect } = fixture(); disconnect();
    await bridge.claim(); expect(execute).not.toHaveBeenCalled(); expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe('prepared'); bridge.stop();
  });
  it('rejects tampered request hashes without calling the executor', async () => {
    const { bridge, envelope, execute, store } = fixture(); envelope.request.payload.text = 'changed';
    await bridge.claim(); expect(execute).not.toHaveBeenCalled(); expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe('rejected'); bridge.stop();
  });
  it.each(['published-run', 'reserved-run', 'foreign-owner', 'wrong-identity', 'null-record', 'no-token', 'no-claim', 'old-version', 'terminal'])
  ('does not treat replayed or unverifiable start claims as fresh work (%s)', async scenario => {
    const { bridge, store, envelope, execute, requestApi } = fixture();
    const prepare = vi.spyOn(bridge.deps, 'prepare');
    if (scenario === 'published-run' || scenario === 'reserved-run') store.put('runPublished:server-run', scenario === 'published-run');
    if (scenario === 'foreign-owner' || scenario === 'wrong-identity') {
      store.put('inbox:command-1', { owner: scenario === 'foreign-owner' ? { ...owner, userId: 'another' } : owner,
        command: { ...envelope.command, commandId: scenario === 'wrong-identity' ? 'other' : envelope.command.commandId }, state: 'unknown' });
    }
    if (scenario === 'null-record') store.put('inbox:command-1', null);
    if (scenario === 'no-token') envelope.claimToken = '';
    if (scenario === 'no-claim') envelope.claimId = '';
    if (scenario === 'old-version') envelope.statusVersion = '4';
    if (scenario === 'terminal') envelope.command.status = 'applied';
    const before = store.get('inbox:command-1');
    await bridge.claim();
    expect(prepare).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(requestApi.mock.calls.some(([, route]) => route.endsWith('/ack'))).toBe(false);
    expect(store.get('inbox:command-1')).toEqual(before);
    bridge.stop();
  });

  it.each(['inbox-removed', 'inbox-changed', 'response-wrong-run', 'response-wrong-command', 'response-foreign-device',
    'response-old-version', 'response-claim-replaced', 'response-hash-changed'])
  ('retains durable evidence and stops when a first received ACK no longer matches the reservation (%s)', async scenario => {
    const { bridge, store, envelope, requestApi, execute } = fixture();
    const regular = requestApi.getMockImplementation()!;
    requestApi.mockImplementation(async (...args) => {
      if (!args[1].endsWith('/ack')) return regular(...args);
      if (scenario === 'inbox-removed') store.remove('inbox:command-1');
      if (scenario === 'inbox-changed') store.put('inbox:command-1', { ...store.get<InboxEntry>('inbox:command-1')!, state: 'unknown' });
      const response = { ...envelope.command, status: 'received', statusVersion: scenario === 'response-old-version' ? '1' : '3',
        ...(scenario === 'response-claim-replaced' ? { claimId: 'replacement' } : {}),
        ...(scenario === 'response-hash-changed' ? { requestHash: 'other-body' } : {}),
        runId: scenario === 'response-wrong-run' ? 'another-run' : envelope.command.runId,
        commandId: scenario === 'response-wrong-command' ? 'another-id' : envelope.command.commandId,
        deviceId: scenario === 'response-foreign-device' ? 'other' : envelope.request.deviceId };
      return Response.json({ code: 0, data: response });
    });
    await bridge.claim();
    expect(execute).not.toHaveBeenCalled();
    expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe(scenario === 'inbox-removed' ? undefined
      : scenario === 'inbox-changed' ? 'unknown' : 'prepared');
    expect(store.hasStateKey('inbox:another-id')).toBe(false);
    bridge.stop();
  });

  it.each(['wrong-run', 'wrong-command', 'wrong-claim', 'wrong-request', 'stale-version', 'inbox-changed', 'legacy', 'conflict'])
  ('preserves the original start proof across a mismatched final ACK (%s)', async scenario => {
    const { bridge, store, envelope, requestApi, execute } = fixture();
    const regular = requestApi.getMockImplementation()!;
    requestApi.mockImplementation(async (...args) => {
      if (!args[1].endsWith('/ack') || JSON.parse(String(args[2].body)).status !== 'applied') return regular(...args);
      if (scenario === 'inbox-changed') store.put('inbox:command-1', { ...store.get<InboxEntry>('inbox:command-1')!, state: 'unknown' });
      const response = { status: 'applied', statusVersion: scenario === 'stale-version' ? '2' : '4' };
      if (scenario === 'legacy') return Response.json({ code: 0, data: response });
      const result = { ...envelope.command, ...response,
        ...(scenario === 'wrong-claim' ? { claimId: 'different' } : {}),
        ...(scenario === 'wrong-request' ? { request: { ...envelope.request, deviceId: 'other' } } : {}),
        runId: scenario === 'wrong-run' || scenario === 'conflict' ? 'other' : envelope.command.runId,
        commandId: scenario === 'wrong-command' ? 'other' : envelope.command.commandId };
      return Response.json(scenario === 'conflict' ? { code: 47024, data: { currentCommand: result } } : { code: 0, data: result });
    });
    await bridge.claim();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.hasStateKey('inbox:other')).toBe(false);
    expect(store.get('inbox:command-1')).toMatchObject({
      command: { commandId: 'command-1', runId: 'server-run', claimId: 'claim', statusVersion: scenario === 'legacy' ? '4' : '3' },
      state: scenario === 'inbox-changed' ? 'unknown' : 'applied', result: { outcome: 'started' },
    });
    await bridge.claim(); expect(execute).toHaveBeenCalledTimes(1); bridge.stop();
  });

  it.each(['compacted', 'non-permit', 'paused', 'late-device'])
  ('keeps the original unknown receipt across incompatible recovery responses (%s)', async scenario => {
    const { bridge, store, envelope, requestApi, execute } = fixture();
    await bridge.claim();
    const saved = store.get<InboxEntry>('inbox:command-1')!;
    const original = { ...saved, state: 'unknown', result: null, command: { ...saved.command, status: 'received', statusVersion: '3' } };
    store.put('inbox:command-1', original);
    const response = { ...envelope.command, status: 'applied', statusVersion: '4',
      runId: scenario === 'late-device' ? envelope.command.runId : 'different', result: { outcome: 'started' } };
    requestApi.mockImplementation(async (_owner, path) => {
      if (path.includes('/commands?')) return Response.json({ code: 0, data: { items: [
        scenario === 'compacted' ? { ...response, detailState: 'compacted' } : envelope,
      ] } });
      if (scenario === 'late-device') bridge.registration = { ...bridge.registration, deviceId: 'other' };
      return Response.json({ code: 0, data: { command: response, executionPermit: null } });
    });
    if (scenario === 'paused') { bridge.quotaBlocked = true; await bridge.reconcilePaused(); }
    else await bridge.reconcile();
    expect(store.get('inbox:command-1')).toEqual(original);
    expect(execute).toHaveBeenCalledTimes(1); bridge.stop();
  });

  it.each(['dispatch', 'origin', 'history', 'broken-history', 'active', 'gateway', 'isolation'])
  ('does not re-prepare a start with surviving %s evidence after losing its original mapping', async source => {
    const { bridge, store, requestApi, execute, envelope } = fixture();
    const runId = envelope.command.runId;
    // Simulate a partial legacy restore with no inbox, mapping, or runPublished marker.
    if (source === 'dispatch') store.db.prepare("INSERT INTO local_execution_dispatch VALUES ('former',?,'mobile','owner','boot','dispatching',2)").run(runId);
    if (source === 'origin') store.db.prepare("INSERT INTO local_execution_origin VALUES ('former',?,'mobile','owner','{}')").run(runId);
    if (source === 'history') store.put(`runHistory:former:${runId}`, { runId, status: 'succeeded' });
    if (source === 'broken-history') store.db.prepare("INSERT INTO remote_state VALUES(?,'{')").run(`runHistory:former:${runId}`);
    if (source === 'isolation') store.db.prepare("INSERT INTO remote_run_isolation VALUES('former',?,'damaged','mobile')").run(runId);
    if (source === 'active') store.put('run:former', { runId, status: 'running' });
    if (source === 'gateway') store.put('gatewayRun:former', { remoteRunId: runId });
    const prepare = vi.spyOn(bridge.deps, 'prepare');
    await bridge.claim();
    (envelope as any).currentClaimId = 'claim';
    await bridge.reconcile();
    expect(prepare).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(store.hasStateKey('inbox:command-1')).toBe(false);
    expect(requestApi.mock.calls.some(([, path]) => path.endsWith('/ack'))).toBe(false);
    const reconcile = requestApi.mock.calls.find(([, path]) => path.endsWith('/reconcile'))!;
    expect(JSON.parse(String(reconcile[2].body))).toMatchObject({ observedExecution: 'unknown', requestExecutionPermit: false });
    bridge.stop();
  });

  it('finishes the lost-claim evidence check despite unrelated writes and preserves unreadable run blockers', () => {
    const { bridge, store, envelope } = fixture();
    store.transaction(() => {
      const insert = store.db.prepare('INSERT INTO remote_state VALUES(?,?)');
      for (let i = 0; i < 4096; i++) insert.run(`run:session-${i}`, JSON.stringify({ runId: `run-${i}` }));
    });
    for (let n = 0; n < 3; n++) {
      store.put('unrelated', n);
      expect(bridge.noMatchingRunEvidence(envelope.command)).toBe(true);
    }
    store.db.exec("INSERT INTO remote_state VALUES ('run:truncated','{')");
    expect(bridge.noMatchingRunEvidence(envelope.command)).toBe(false);
    store.put('run:truncated', { runId: 'another', data: 'x'.repeat(1048576) });
    expect(bridge.noMatchingRunEvidence(envelope.command)).toBe(false);
    store.put('run:truncated', { runId: envelope.command.runId });
    expect(bridge.noMatchingRunEvidence(envelope.command)).toBe(false);
    bridge.stop();
  });

  it.each(['claim', 'reconcile'])('rejects a historical command with a different run after a lost inbox and another turn (%s)', async path => {
    const { bridge, store, requestApi, execute, envelope } = fixture();
    const { command } = envelope;
    Object.assign(command, { type: 'send_message' });
    Object.assign(envelope.request, { type: 'send_message', sessionId: command.sessionId });
    envelope.requestHash = payloadHash(envelope.request);
    store.transaction(() => {
      store.db.exec("INSERT INTO cowork_sessions VALUES('local','Task',1,1,'idle')");
      store.assignNew('local', owner, 'remote_command');
      store.bindRemote('local', command.sessionId, 'desktop');
      store.beginRun('local', 'prior-run', command.commandId);
      store.db.prepare("INSERT INTO local_execution_origin VALUES('local','prior-run','mobile',?,?)").run(payloadHash(owner),
        JSON.stringify({ mobile: { deviceId: 'desktop', operation: { commandId: command.commandId, runId: 'prior-run' } } }));
      store.markRunDispatched('local');
      store.updateRun('local', 'succeeded');
      store.beginRun('local', 'second-run', 'second-command');
      store.markRunDispatched('local');
      store.updateRun('local', 'succeeded');
    });
    const prepare = vi.spyOn(bridge.deps, 'prepare').mockImplementation(() =>
      ({ localSessionId: 'local', remoteSessionId: command.sessionId, runId: command.runId }));
    if (path === 'claim') await bridge.claim();
    else {
      (envelope as any).currentClaimId = 'claim';
      await bridge.reconcile();
    }
    expect(prepare).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(store.hasStateKey('inbox:command-1')).toBe(false);
    expect(store.run('local')?.runId).toBe('second-run');
    expect(requestApi.mock.calls.some(([, route]) => route.endsWith('/ack'))).toBe(false);
    if (path === 'reconcile') {
      const reconcile = requestApi.mock.calls.find(([, route]) => route.endsWith('/reconcile'))!;
      expect(JSON.parse(String(reconcile[2].body))).toMatchObject({ observedExecution: 'unknown', requestExecutionPermit: false });
    }
    bridge.stop();
  });

  it.each([true, false])('does not recreate a lost inbox over a historical run after another turn (published marker: %s)', async marker => {
    const { bridge, store, envelope, execute, requestApi } = fixture();
    await bridge.claim();
    store.beginRun('local', envelope.command.runId, envelope.command.commandId);
    store.markRunDispatched('local');
    store.updateRun('local', 'succeeded');
    store.beginRun('local', 'new-turn');
    store.remove('inbox:command-1');
    if (!marker) {
      store.remove('runPublished:server-run');
      Object.assign(envelope.command, { type: 'send_message' });
      Object.assign(envelope.request, { type: 'send_message', sessionId: 'remote' });
      envelope.requestHash = payloadHash(envelope.request);
    }
    (envelope as any).currentClaimId = 'claim';
    const prepare = vi.spyOn(bridge.deps, 'prepare');
    execute.mockClear();
    await bridge.reconcile();
    expect(prepare).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(store.run('local')?.runId).toBe('new-turn');
    const reconcile = requestApi.mock.calls.find(([, path]) => path.endsWith('/reconcile'))!;
    expect(JSON.parse(String(reconcile[2].body))).toMatchObject({ observedExecution: 'unknown', requestExecutionPermit: false });
    bridge.stop();
  });

  it.each(['intact', 'prior-boot', 'missing-marker', 'entered-dispatch', 'different-command', 'late-dispatch', 'late-ack',
    'malformed-permit', 'expired-permit', 'stale-version', 'wrong-run', 'missing-ledger', 'committed-origin', 'corrupt-history'])
  ('accepts a renewed start permit only for a still-proven prepared reservation (%s)', async scenario => {
    const { bridge, store, envelope, execute, requestApi } = fixture();
    const { command } = envelope;
    if (scenario === 'prior-boot') {
      Object.assign(command, { type: 'send_message' });
      Object.assign(envelope.request, { type: 'send_message', sessionId: 'remote' });
      envelope.requestHash = payloadHash(envelope.request);
    }
    store.transaction(() => {
      store.db.exec("INSERT INTO cowork_sessions VALUES('local','Task',1,1,'idle')");
      store.assignNew('local', owner, 'remote_command');
      store.bindRemote('local', command.sessionId, 'desktop');
      store.beginRun('local', command.runId, command.commandId);
      store.put('inbox:command-1', { owner, command: { ...command, ...envelope, claimId: 'prior' },
        localSessionId: 'local', remoteSessionId: command.sessionId, runId: command.runId, state: 'prepared', result: null });
    });
    if (scenario === 'prior-boot') store.db.exec("UPDATE local_execution_dispatch SET boot_id='prior-boot'");
    if (scenario === 'committed-origin') store.db.exec("INSERT INTO local_execution_origin VALUES('local','server-run','mobile','owner','{}')");
    if (scenario === 'corrupt-history') store.put('runHistory:local:server-run', { runId: 'wrong' });
    if (scenario === 'missing-marker') store.remove('runPublished:server-run');
    if (scenario === 'entered-dispatch') store.markExecutionDispatch('local', command.runId);
    if (scenario === 'different-command') store.put('runCommand:local', 'different');
    if (scenario === 'missing-ledger') store.db.exec("DELETE FROM local_execution_dispatch WHERE session_id='local'");
    const regular = requestApi.getMockImplementation()!;
    requestApi.mockImplementation(async (...args) => {
      if (args[1].endsWith('/ack') && scenario === 'late-ack') store.markExecutionDispatch('local', command.runId);
      if (!args[1].endsWith('/reconcile')) return regular(...args);
      if (scenario === 'late-dispatch') store.markExecutionDispatch('local', command.runId);
      return new Response(JSON.stringify({ code: 0, data: { command: { ...command, status: 'accepted',
        runId: scenario === 'wrong-run' ? 'other' : command.runId, statusVersion: scenario === 'stale-version' ? '2' : '3' },
        executionPermit: { claimId: 'replacement', claimToken: 'new-token',
          claimUntil: scenario === 'malformed-permit' ? 'invalid' : new Date(Date.now() + (scenario === 'expired-permit' ? -1 : 15_000)).toISOString() } } }));
    });
    await bridge.reconcile();
    const reconcile = requestApi.mock.calls.find(([, path]) => path.endsWith('/reconcile'))!;
    const originallyPrepared = ['intact', 'prior-boot', 'late-dispatch', 'late-ack', 'malformed-permit', 'expired-permit', 'stale-version', 'wrong-run'].includes(scenario);
    expect(JSON.parse(String(reconcile[2].body))).toMatchObject({ observedExecution: originallyPrepared ? 'not_started' : 'unknown',
      requestExecutionPermit: originallyPrepared });
    const acks = requestApi.mock.calls.filter(([, path]) => path.endsWith('/ack'));
    if (scenario === 'intact' || scenario === 'prior-boot') {
      expect(execute).toHaveBeenCalledTimes(1);
      expect(() => store.markExecutionDispatch('local', command.runId)).not.toThrow();
      expect(JSON.parse(String(acks[0][2].body))).toMatchObject({ claimId: 'replacement', status: 'received' });
      expect(store.get('inbox:command-1')).toMatchObject({ state: 'applied' });
    } else {
      expect(execute).not.toHaveBeenCalled();
      expect(acks).toHaveLength(scenario === 'late-ack' ? 1 : 0);
      expect(store.get('inbox:command-1')).toMatchObject({ state: 'prepared', command: { claimId: scenario === 'late-ack' ? 'replacement' : 'prior' } });
    }
    bridge.stop();
  });

  it('reports uncertain execution after restart without requesting a new permit', async () => {
    const { bridge, execute, requestApi, store } = fixture(); await bridge.claim();
    const entry = store.get<InboxEntry>('inbox:command-1')!; entry.state = 'executing'; store.put('inbox:command-1', entry);
    execute.mockClear(); await bridge.reconcile(); expect(execute).not.toHaveBeenCalled();
    const reconcile = requestApi.mock.calls.find((call: any[]) => call[1].endsWith('/reconcile'))!;
    const body = JSON.parse(String(reconcile[2].body)); expect(body.observedExecution).toBe('unknown'); expect(body.requestExecutionPermit).toBe(false); bridge.stop();
  });
  it('merges terminal received responses without dispatching an already-applied command', async () => {
    const { bridge, execute, terminalReceipt, store } = fixture(); terminalReceipt();
    await bridge.claim(); expect(execute).not.toHaveBeenCalled(); expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe('applied'); bridge.stop();
  });
  it('does not cancel local runs when the remote socket closes', () => {
    const { bridge, execute } = fixture(); bridge.disconnect(); expect(execute).not.toHaveBeenCalled(); expect(bridge.generation).toBeNull(); bridge.stop();
  });
});


describe('settings intent ordering', () => {
  for (const pauseAt of ['GET', 'PATCH']) it(`preserves a newer disable while an older ${pauseAt} is in flight`, async () => {
    const { bridge, requestApi, store } = fixture();
    let release!: () => void;
    let reached!: () => void;
    const waiting = new Promise<void>(resolve => { reached = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const updates: boolean[] = [];
    let paused = false;
    requestApi.mockImplementation(async (_owner, pathname, init) => {
      if (pathname.endsWith('/settings')) {
        if (init.method === pauseAt && !paused) { paused = true; reached(); await gate; }
        if (init.method === 'PATCH') updates.push(JSON.parse(String(init.body)).remoteEnabled);
        return new Response(JSON.stringify({ code: 0, data: { settingsVersion: '2' } }));
      }
      if (pathname.endsWith('/metadata')) return new Response(JSON.stringify({ code: 0, data: { metadataVersion: '2' } }));
      throw new Error(`Unexpected ${pathname}`);
    });
    await bridge.configure({ enabled: true });
    const enable = bridge.writeSettings();
    await waiting;
    await bridge.configure({ enabled: false });
    const disable = bridge.writeSettings();
    await Promise.resolve(); await Promise.resolve();
    expect(store.get<any>('settings:10001:personal').enabled).toBe(false);
    release();
    await Promise.all([enable, disable]);
    expect(store.get<any>('settings:10001:personal').enabled).toBe(false);
    expect(updates.at(-1)).toBe(false);
    expect(updates).toEqual([true, false]);
    bridge.stop();
  });
});


describe('temporary rollout unavailability', () => {
  for (const code of [404, 47000]) it(`automatically probes again after ${code} without dropping durable work`, async () => {
    vi.useFakeTimers();
    const { bridge, store } = fixture();
    try {
      vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
      const registration = vi.spyOn(bridge, 'ensureRegistration').mockRejectedValueOnce(new RemoteApiError(code, 'temporarily unavailable')).mockResolvedValue(undefined);
      vi.spyOn(bridge, 'connect').mockResolvedValue(undefined);
      vi.spyOn(bridge, 'refreshCapabilities').mockResolvedValue(undefined);
      vi.spyOn(bridge, 'pollAccess').mockResolvedValue(undefined);
      vi.spyOn(bridge, 'reconcile').mockResolvedValue(undefined);
      const sync = vi.spyOn(bridge, 'syncSessions').mockResolvedValue(undefined);
      vi.spyOn(bridge, 'claim').mockResolvedValue(undefined);
      store.put('inbox:retained', { state: 'unknown' });
      await bridge.tick();
      expect(bridge.suspended).toBe(false); expect(bridge.backoff).toBe(60000);
      await bridge.tick(); expect(registration).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 60001);
      await bridge.tick();
      expect(registration).toHaveBeenCalledTimes(2); expect(sync).toHaveBeenCalledTimes(1);
      expect(store.get<any>('inbox:retained')).toEqual({ state: 'unknown' });
      expect(bridge.owner).toEqual(owner);
    } finally { bridge.stop(); vi.useRealTimers(); }
  });
});

describe('Agent protocol negotiation and lost claim recovery', () => {
  it('refreshes historical Agent avatars after the plaza loads with only session summary support', async () => {
    const { bridge, requestApi } = fixture();
    bridge.stopped = false;
    bridge.targetId = 'target-a';
    bridge.agentCapabilities = [RemoteCapability.SessionAgent];
    bridge.deps.expertAvatars = { getEndpoint: () => 'test', resolveIcon: () => null };
    const refreshSummaries = vi.fn();
    bridge.agentCatalog = { refreshSummaries };
    vi.spyOn(bridge, 'schedule').mockImplementation(() => undefined);
    const publish = async () => {
      bridge.startOptionalPublications(owner, bridge.accountGeneration);
      await bridge.optionalPublishWork;
    };
    await publish();
    await publish();
    expect(refreshSummaries).toHaveBeenCalledTimes(1);
    bridge.agentCatalogChanged();
    await publish();
    expect(refreshSummaries).toHaveBeenCalledTimes(2);
    expect(refreshSummaries).toHaveBeenLastCalledWith(owner);
    expect(requestApi).not.toHaveBeenCalled();
    bridge.stop();
  });
  it('requires creation, a workspace and the current catalog contract to advertise selection', async () => {
    const { bridge, store, requestApi } = fixture();
    let capabilities = [RemoteCapability.SameAccountAccess, RemoteCapability.SessionAgent, RemoteCapability.AgentCatalog, RemoteCapability.AgentSelection];
    requestApi.mockImplementation(async () => new Response(JSON.stringify({ code: 0, data: {
      enabled: true, protocolVersions: [1], capabilities, limits: { maxAgentCatalogItems: 200, maxAgentCatalogBytes: 262144 },
    } })));
    const extended: any = new RemoteBridge({ ...bridge.deps, agentOwnership: { subscribe: vi.fn() }, getAgentWorkspace: () => ({ path: '/private/tmp', name: 'Workspace' }) });
    extended.owner = owner; extended.registration = bridge.registration;
    await extended.refreshCapabilities();
    expect(extended.advertisedCapabilities()).toEqual(expect.arrayContaining([RemoteCapability.CreateSession, RemoteCapability.AgentSelection]));
    expect(extended.advertisedCapabilities(false)).not.toContain(RemoteCapability.CreateSession);
    expect(extended.advertisedCapabilities(false)).not.toContain(RemoteCapability.AgentSelection);
    expect(store.entries('agentCatalog:')).toHaveLength(0);
    store.put('controlQueue:10001:personal', []);
    capabilities = [RemoteCapability.SameAccountAccess];
    await extended.refreshCapabilities();
    expect(extended.agentCapabilities).toEqual([]);
    expect(extended.advertisedCapabilities()).not.toContain(RemoteCapability.AgentSelection);
    expect(store.get('controlQueue:10001:personal')).toHaveLength(1);
    extended.stop(); bridge.stop();
  });
  it('configures icon projection after verified target identity without removing selection support', () => {
    const { bridge, store } = fixture();
    const configureIconKeys = vi.fn();
    bridge.agentCatalog = { configureIconKeys, summary: vi.fn() };
    bridge.capabilitiesKnown = true;
    bridge.agentCapabilities = [RemoteCapability.SessionAgent, RemoteCapability.AgentCatalog, RemoteCapability.AgentSelection];
    bridge.capabilitySnapshot = { capabilities: [RemoteAgentIcon.Capability] };
    const setIdentity = vi.spyOn(store, 'setProjectionIdentity');
    bridge.applyProjectionCapabilities();
    expect(configureIconKeys).not.toHaveBeenCalled();
    bridge.targetId = 'target-a';
    bridge.applyProjectionCapabilities();
    expect(configureIconKeys).toHaveBeenLastCalledWith(owner, true);
    expect(setIdentity.mock.invocationCallOrder[0]).toBeLessThan(configureIconKeys.mock.invocationCallOrder[0]);
    bridge.capabilitySnapshot = { capabilities: [] };
    bridge.applyProjectionCapabilities();
    expect(configureIconKeys).toHaveBeenLastCalledWith(owner, false);
    expect(bridge.agentCapabilities).toContain(RemoteCapability.AgentSelection);
    bridge.capabilitiesKnown = false;
    bridge.applyProjectionCapabilities();
    expect(configureIconKeys).toHaveBeenCalledTimes(2);
  });
  for (const grantPermit of [false, true]) it(`recovers a lost claim with an invalid Agent using not-started evidence (new permit: ${grantPermit})`, async () => {
    const { bridge, store, envelope, execute, requestApi } = fixture();
    (envelope as any).currentClaimId = 'lost-claim';
    delete (envelope as any).claimToken;
    vi.spyOn(bridge, 'commandWorkspace').mockImplementation(() => { throw new RemoteAgentError(47029, 'AGENT_VERSION_CONFLICT', 'VERSION_CHANGED'); });
    const original = requestApi.getMockImplementation()!;
    requestApi.mockImplementation(async (...args) => {
      const [, pathname, init] = args;
      if (pathname.endsWith('/reconcile')) {
        const body = JSON.parse(String(init.body));
        expect(body.observedExecution).toBe('not_started');
        expect(body.claimToken).toBeUndefined();
        expect(body.localEvidence.executionNeverStarted).toBe(true);
        const error = { code: 47029, reason: 'AGENT_VERSION_CONFLICT', message: 'Changed', retryable: false, reasonDetail: null, retryAfterMs: null };
        const command = { ...envelope.command, status: grantPermit ? 'claimed' : 'rejected', statusVersion: '4', error };
        return new Response(JSON.stringify({ code: 0, data: { command, executionPermit: grantPermit ? {
          claimId: 'new-claim', claimToken: 'new-token', claimUntil: new Date(Date.now() + 15000).toISOString(), statusVersion: '4',
        } : null } }));
      }
      return original(...args);
    });
    await bridge.reconcile();
    expect(execute).not.toHaveBeenCalled();
    expect(store.get<any>('inbox:command-1')).toMatchObject({ state: 'rejected', localSessionId: null, command: { status: 'rejected' } });
    const acknowledgements = requestApi.mock.calls.filter(([, pathname]) => pathname.endsWith('/ack'));
    if (grantPermit) expect(JSON.parse(String(acknowledgements[0][2].body))).toMatchObject({ status: 'rejected', claimId: 'new-claim', claimToken: 'new-token' });
    else expect(acknowledgements).toHaveLength(0);
    bridge.stop();
  });
});

function approvalFixture() {
  const result = fixture();
  const envelope: any = result.envelope;
  envelope.command.type = 'approval_response';
  envelope.request = { ...envelope.request, type: 'approval_response', sessionId: 'remote', payload: {
    runId: 'server-run', approvalId: 'approval', approvalVersion: '1', operationDigest: 'digest', decision: 'approve',
  } };
  envelope.requestHash = payloadHash(envelope.request);
  const original = result.requestApi.getMockImplementation()!;
  result.requestApi.mockImplementation(async (ownerArg, pathname, init) => {
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (pathname.endsWith('/ack') && body.status === 'applied') {
      expect(body.result).toEqual({ outcome: 'approval_applied' });
      return new Response(JSON.stringify({ code: 0, data: { ...envelope.command, status: 'applied', statusVersion: '4' } }));
    }
    return original(ownerArg, pathname, init);
  });
  return result;
}
describe('dual approval command evidence', () => {
  it('maps a definitely rejected pre-dispatch decision to rejected while preserving the original claim', async () => {
    const { bridge, execute, store, requestApi } = approvalFixture();
    execute.mockRejectedValue(new RemoteApprovalError({ kind: 'known_not_applied', reason: 'NEVER_DISPATCHED' }));
    await bridge.claim();
    expect(store.get<InboxEntry>('inbox:command-1')).toMatchObject({ state: 'rejected', command: { claimId: 'claim', claimToken: 'secret' } });
    expect(requestApi.mock.calls.filter(call => call[1].endsWith('/ack')).map(call => JSON.parse(String(call[2].body)).status)).toEqual(['received', 'rejected']);
    bridge.stop();
  });
  it('keeps a dispatched timeout unknown and recovers a late confirmed result without another execute', async () => {
    const { bridge, execute, store, requestApi } = approvalFixture();
    execute.mockRejectedValue(new RemoteApprovalError({ kind: 'unknown', reason: 'RPC_TIMEOUT' }));
    await bridge.claim();
    expect(store.get<InboxEntry>('inbox:command-1')?.state).toBe('unknown');
    bridge.deps.reconcileApproval = vi.fn(async () => ({ kind: 'confirmed', decision: 'approve' }));
    await bridge.reconcile();
    const body = JSON.parse(String(requestApi.mock.calls.find(call => call[1].endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'applied', claimId: 'claim', claimToken: 'secret',
      result: { outcome: 'approval_applied' }, requestExecutionPermit: false });
    expect(execute).toHaveBeenCalledTimes(1); bridge.stop();
  });
  it('does not infer approval not_started from the containing run and never requests a replacement permit', async () => {
    const { bridge, disconnect, store, execute, requestApi } = approvalFixture(); disconnect();
    await bridge.claim();
    store.put('runPublished:server-run', false);
    bridge.deps.reconcileApproval = vi.fn(async () => null);
    await bridge.reconcile();
    const body = JSON.parse(String(requestApi.mock.calls.find(call => call[1].endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'unknown', requestExecutionPermit: false, localEvidence: null });
    expect(execute).not.toHaveBeenCalled(); bridge.stop();
  });
  it('reports a safely released reservation as not_applied on the original claim even when the run was published', async () => {
    const { bridge, execute, store, requestApi } = approvalFixture();
    execute.mockRejectedValue(new RemoteApprovalError({ kind: 'unknown', reason: 'RESULT_UNKNOWN' }));
    await bridge.claim(); store.put('runPublished:server-run', true);
    bridge.deps.reconcileApproval = vi.fn(async () => ({ kind: 'known_not_applied', reason: 'NEVER_DISPATCHED' }));
    await bridge.reconcile();
    const body = JSON.parse(String(requestApi.mock.calls.find(call => call[1].endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'not_applied', requestExecutionPermit: false, claimToken: 'secret',
      error: { code: 47007, reasonDetail: 'NEVER_DISPATCHED' } });
    expect(execute).toHaveBeenCalledTimes(1); bridge.stop();
  });
});
it('advertises verified dual approval support once and preserves projection/recovery when admission turns off', async () => {
  const { bridge, requestApi, store } = fixture();
  let enabled = true;
  bridge.deps.supportsDualApproval = () => true;
  bridge.deps.configureDualApproval = vi.fn();
  requestApi.mockImplementation(async () => new Response(JSON.stringify({ code: 0, data: {
    enabled: true, protocolVersions: [1], capabilities: [RemoteCapability.SameAccountAccess, ...(enabled ? [RemoteCapability.DualApproval] : [])],
  } })));
  await bridge.refreshCapabilities();
  expect(bridge.advertisedCapabilities()).toContain(RemoteCapability.DualApproval);
  expect(bridge.deps.configureDualApproval).toHaveBeenLastCalledWith({ enabled: true, projectionSupported: true, questionsEnabled: false });
  store.put('controlQueue:10001:personal', []);
  await bridge.refreshCapabilities();
  expect(store.get<any[]>('controlQueue:10001:personal')).toEqual([]);
  enabled = false; await bridge.refreshCapabilities();
  expect(bridge.advertisedCapabilities()).not.toContain(RemoteCapability.DualApproval);
  expect(bridge.deps.configureDualApproval).toHaveBeenLastCalledWith({ enabled: false, projectionSupported: true, questionsEnabled: false });
  expect(store.get<any[]>('controlQueue:10001:personal')).toHaveLength(1);
  bridge.stop();
});
it('waits for verified Gateway readiness and discovers it automatically without an Agent catalog', async () => {
  const { bridge, requestApi } = fixture();
  let ready = false;
  bridge.deps.supportsDualApproval = () => ready;
  bridge.deps.configureDualApproval = vi.fn();
  requestApi.mockImplementation(async () => new Response(JSON.stringify({ code: 0, data: {
    enabled: true, protocolVersions: [1], capabilities: [RemoteCapability.SameAccountAccess, RemoteCapability.DualApproval],
  } })));
  await bridge.refreshCapabilities();
  expect(bridge.advertisedCapabilities()).not.toContain(RemoteCapability.DualApproval);
  expect(bridge.deps.configureDualApproval).toHaveBeenLastCalledWith({ enabled: false, projectionSupported: false, questionsEnabled: false });
  bridge.writeSettings = vi.fn(async () => {}); bridge.reconcile = vi.fn(async () => {});
  bridge.syncSessions = vi.fn(async () => {}); bridge.claim = vi.fn(async () => {});
  bridge.socket = { close: vi.fn() };
  ready = true; bridge.lastCapabilityCheck = Date.now() - 45001;
  await bridge.tick();
  expect(bridge.advertisedCapabilities()).toContain(RemoteCapability.DualApproval);
  expect(bridge.deps.configureDualApproval).toHaveBeenLastCalledWith({ enabled: true, projectionSupported: true, questionsEnabled: false });
  // Losing the Host closes new admission while existing approvals retain their projection.
  ready = false; bridge.lastCapabilityCheck = Date.now() - 45001;
  await bridge.tick();
  expect(bridge.advertisedCapabilities()).not.toContain(RemoteCapability.DualApproval);
  expect(bridge.deps.configureDualApproval).toHaveBeenLastCalledWith({ enabled: false, projectionSupported: true, questionsEnabled: false });
  bridge.stop();
});


describe('v4 reply negotiation', () => {
  it('enables replies only with both the projection version and capability, then rebuilds on downgrade', async () => {
    const { bridge, store, requestApi } = fixture();
    requestApi.mockImplementation(async () => new Response(JSON.stringify({ code: 0, data: {
      enabled: true, protocolVersions: [1], projectionVersions: [1, 2, 3, 4], capabilities: [RemoteCapability.SameAccountAccess, RemoteReply.Capability],
    } })));
    await bridge.refreshCapabilities();
    expect(bridge.projectionVersion).toBe(RemoteReply.ProjectionVersion);
    expect(bridge.advertisedCapabilities()).toContain(RemoteReply.Capability);
    requestApi.mockImplementation(async () => new Response(JSON.stringify({ code: 0, data: {
      enabled: true, protocolVersions: [1], projectionVersions: [1, 2, 3], capabilities: [RemoteCapability.SameAccountAccess, RemoteReply.Capability],
    } })));
    await bridge.refreshCapabilities();
    expect(bridge.projectionVersion).toBe(1);
    expect(bridge.advertisedCapabilities()).not.toContain(RemoteReply.Capability);
    expect(store).toBeDefined(); bridge.stop();
  });
  it('aborts an outstanding old projection import before rebuilding a v4 snapshot', async () => {
    const { bridge, store, requestApi } = fixture();
    bridge.replySupported = true; bridge.projectionVersion = RemoteReply.ProjectionVersion;
    store.db.exec("INSERT INTO cowork_sessions VALUES ('switch','Task',1,1,'idle')");
    store.transaction(() => { store.assignNew('switch', owner, 'local_create'); store.bindRemote('switch', 'remote-switch', 'desktop'); });
    const saved = { importId: 'old-import', sessionId: 'remote-switch', projectionVersion: 3, beginConfirmed: true,
      snapshotEpoch: 1, parts: [], manifest: { recordCounts: {} } };
    store.put('import:switch', saved);
    const paths: string[] = [];
    requestApi.mockImplementation(async (_owner, pathname) => {
      paths.push(pathname);
      return new Response(JSON.stringify({ code: 0, data: pathname.endsWith('/abort') ? { state: 'aborted' } : { state: 'uploading', stateVersion: '3' } }));
    });
    await bridge.importSession(store.sync('switch'), saved);
    expect(paths).toEqual(['/api/remote/v1/sync/imports/old-import', '/api/remote/v1/sync/imports/old-import/abort']);
    expect(store.get('import:switch')).toBeNull();
    expect(store.sync('switch')?.needs_snapshot).toBe(1); bridge.stop();
  });
});

describe('history and command lane isolation', () => {
  it('claims and applies a command while a history upload remains unresolved', async () => {
    const { bridge, execute } = fixture();
    let release!: () => void;
    const history = vi.spyOn(bridge, 'syncSessions').mockReturnValue(new Promise<void>(resolve => { release = resolve; }));
    bridge.startHistorySync();
    expect(history).toHaveBeenCalledOnce();
    await bridge.claim();
    expect(execute).toHaveBeenCalledOnce();
    expect(bridge.historyWork).not.toBeNull();
    release(); await bridge.historyWork; bridge.stop();
  });
  it('preserves same-account switch intent and reports unknown when status storage reads fail', () => {
    const { bridge, store, setDisplay } = fixture();
    expect(bridge.state().enabled).toBe(true);
    setDisplay(null);
    const read = vi.spyOn(store, 'get').mockImplementation(() => { throw new Error('cache unavailable'); });
    expect(bridge.state()).toMatchObject({ enabled: true, connected: false, syncHealth: { status: 'degraded', reason: 'storage_dependency', pendingSessions: null } });
    expect(read).not.toHaveBeenCalled(); read.mockRestore(); bridge.stop();
  });
});


function questionFixture() {
  const result = fixture(), envelope: any = result.envelope;
  result.bridge.questionsSupported = true;
  envelope.command.type = RemoteQuestion.Command;
  envelope.request = { ...envelope.request, type: RemoteQuestion.Command, sessionId: 'remote', payload: {
    runId: 'server-run', questionId: 'question', questionVersion: '1', operationDigest: 'digest', action: 'answer', answers: { q_0: ['Yes'] },
  } };
  envelope.requestHash = payloadHash(envelope.request);
  return result;
}
describe('question command receipts and capability negotiation', () => {
  it('rejects a proven no-send failure with the original claim and question error contract', async () => {
    const f = questionFixture();
    f.execute.mockRejectedValue(new RemoteQuestionError({ kind: 'known_not_applied', reason: 'QUESTION_CHANGED' }));
    await f.bridge.claim();
    expect(f.store.get<InboxEntry>('inbox:command-1')).toMatchObject({ state: 'rejected', command: { claimId: 'claim', claimToken: 'secret' },
      result: { code: 47024, reason: 'COMMAND_STATE_CONFLICT', reasonDetail: 'QUESTION_CHANGED' } });
    f.bridge.stop();
  });
  it('keeps an uncertain answer unknown and applies a later exact receipt without replay', async () => {
    const f = questionFixture();
    f.execute.mockRejectedValue(new RemoteQuestionError({ kind: 'unknown', reason: 'QUESTION_RESULT_UNKNOWN' }));
    await f.bridge.claim();
    f.bridge.deps.reconcileQuestion = vi.fn(async () => ({ kind: 'confirmed', status: 'answered' }));
    await f.bridge.reconcile();
    const body = JSON.parse(String(f.requestApi.mock.calls.find(call => call[1].endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'applied', claimId: 'claim', claimToken: 'secret', result: { outcome: 'question_applied' }, requestExecutionPermit: false });
    expect(f.execute).toHaveBeenCalledTimes(1); f.bridge.stop();
  });
  it('converges only an existing question receipt while device synchronization is paused', async () => {
    const f = questionFixture();
    f.execute.mockRejectedValue(new RemoteQuestionError({ kind: 'unknown', reason: 'QUESTION_RESULT_UNKNOWN' }));
    await f.bridge.claim();
    f.bridge.connectionRemoved = true;
    f.bridge.deps.reconcileQuestion = vi.fn(async () => ({ kind: 'confirmed', status: 'answered' }));
    await f.bridge.reconcilePaused();
    const body = JSON.parse(String(f.requestApi.mock.calls.find(call => call[1].endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ mode: 'recovery', observedExecution: 'applied', result: { outcome: 'question_applied' }, requestExecutionPermit: false });
    expect(f.execute).toHaveBeenCalledTimes(1); f.bridge.stop();
  });
  it('never derives question execution from containing run evidence or asks for a fresh permit', async () => {
    const f = questionFixture(); f.disconnect();
    await f.bridge.claim(); f.store.put('runPublished:server-run', false);
    f.bridge.deps.reconcileQuestion = vi.fn(async () => null);
    await f.bridge.reconcile();
    const body = JSON.parse(String(f.requestApi.mock.calls.find(call => call[1].endsWith('/reconcile'))![2].body));
    expect(body).toMatchObject({ observedExecution: 'unknown', requestExecutionPermit: false, localEvidence: null });
    expect(f.execute).not.toHaveBeenCalled(); f.bridge.stop();
  });
  it('negotiates outer v5 only with question support and keeps reply content on its own v4 capability', async () => {
    const f = fixture(); f.bridge.deps.supportsQuestions = () => true;
    let enabled = true;
    f.requestApi.mockImplementation(async () => new Response(JSON.stringify({ code: 0, data: {
      enabled: true, protocolVersions: [1], projectionVersions: enabled ? [1, 2, 3, 4, 5] : [1, 2, 3, 4],
      capabilities: [RemoteCapability.SameAccountAccess, RemoteReply.Capability, RemoteQuestion.Capability],
    } })));
    await f.bridge.refreshCapabilities();
    expect(f.bridge.projectionVersion).toBe(5); expect(f.bridge.replySupported).toBe(true);
    expect(f.bridge.advertisedCapabilities()).toContain(RemoteQuestion.Capability);
    const supportsCommand = f.bridge.deps.supportsCommand;
    f.bridge.deps.supportsCommand = (type: string) => type !== RemoteQuestion.Command;
    expect(f.bridge.advertisedCapabilities()).not.toContain(RemoteQuestion.Capability);
    f.bridge.deps.supportsCommand = supportsCommand;
    enabled = false; await f.bridge.refreshCapabilities();
    expect(f.bridge.projectionVersion).toBe(4); expect(f.bridge.questionsSupported).toBe(false);
    expect(f.bridge.advertisedCapabilities()).not.toContain(RemoteQuestion.Capability);
    f.bridge.stop();
  });
});


describe('independent reply format inside question projection v5', () => {
  it.each([true, undefined])('aborts a prior inner reply format (%s) before rebuilding an unchanged v5 envelope', async replyProjection => {
    const { bridge, store, requestApi } = fixture();
    bridge.replySupported = false; bridge.questionsSupported = true; bridge.projectionVersion = 5;
    store.db.exec("INSERT INTO cowork_sessions VALUES ('switch','Task',1,1,'idle')");
    store.transaction(() => { store.assignNew('switch', owner, 'local_create'); store.bindRemote('switch', 'remote-switch', 'desktop'); });
    const saved = { importId: 'old-v5-import', sessionId: 'remote-switch', projectionVersion: 5,
      ...(replyProjection === undefined ? {} : { replyProjection }), beginConfirmed: true,
      snapshotEpoch: 1, parts: [], manifest: { recordCounts: {} } };
    store.put('import:switch', saved);
    const paths: string[] = [];
    requestApi.mockImplementation(async (_owner, pathname) => {
      paths.push(pathname);
      return new Response(JSON.stringify({ code: 0, data: pathname.endsWith('/abort') ? { state: 'aborted' } : { state: 'uploading', stateVersion: '3' } }));
    });
    await bridge.importSession(store.sync('switch'), saved);
    expect(paths).toEqual(['/api/remote/v1/sync/imports/old-v5-import', '/api/remote/v1/sync/imports/old-v5-import/abort']);
    expect(store.get('import:switch')).toBeNull(); expect(store.sync('switch')?.needs_snapshot).toBe(1);
    bridge.stop();
  });
  it('retains the verified target history format until the DSH question probe settles', async () => {
    const { bridge, store } = fixture();
    bridge.targetId = RemoteEnvironment.Test;
    const support = { enabled: true, protocolVersions: [1], projectionVersions: [1, 4, 5],
      capabilities: [RemoteCapability.SameAccountAccess, RemoteReply.Capability, RemoteQuestion.Capability] };
    let runtime: boolean | undefined = true;
    bridge.deps.supportsQuestions = () => runtime;
    await bridge.refreshCapabilities(support);
    store.db.exec("INSERT INTO cowork_sessions VALUES ('task','Task',1,1,'idle')");
    store.transaction(() => { store.assignNew('task', owner, 'local_create'); store.bindRemote('task', 'remote-task', 'desktop', bridge.targetId); });
    const rebuild = vi.spyOn(store, 'requireSnapshot');
    runtime = undefined;
    await bridge.refreshCapabilities(support);
    expect(bridge.advertisedCapabilities()).not.toContain(RemoteQuestion.Capability);
    expect(bridge.projectionVersion).toBe(RemoteQuestion.ProjectionVersion);
    runtime = true;
    await bridge.refreshCapabilities(support);
    expect(bridge.advertisedCapabilities()).toContain(RemoteQuestion.Capability);
    expect(rebuild).not.toHaveBeenCalled();
    runtime = false;
    await bridge.refreshCapabilities(support);
    await bridge.refreshCapabilities(support);
    expect(bridge.projectionVersion).toBe(4);
    expect(rebuild).toHaveBeenCalledExactlyOnceWith('task', 'question_projection_changed');
    bridge.stop();
  });
  it('uses only the registered target’s saved format and honors server downgrade during startup', async () => {
    const { bridge, store } = fixture();
    const support = { enabled: true, protocolVersions: [1], projectionVersions: [1, 4, 5],
      capabilities: [RemoteCapability.SameAccountAccess, RemoteReply.Capability, RemoteQuestion.Capability] };
    bridge.targetId = 'original';
    bridge.deps.supportsQuestions = () => true;
    await bridge.refreshCapabilities(support);
    bridge.deps.supportsQuestions = () => undefined;
    bridge.targetId = 'other';
    await bridge.refreshCapabilities(support);
    expect(bridge.projectionVersion).toBe(4);
    expect(store.savedQuestionProjection('original', owner, 'desktop')).toBe(true);
    bridge.targetId = 'original';
    await bridge.refreshCapabilities({ ...support, projectionVersions: [1, 4] });
    expect(bridge.projectionVersion).toBe(4);
    expect(store.savedQuestionProjection('original', owner, 'desktop')).toBe(false);
    bridge.stop();
  });
  it('withdraws question admission after the server switches it off', async () => {
    const f = fixture(); f.bridge.deps.supportsQuestions = () => true;
    f.bridge.deps.configureDualApproval = vi.fn();
    let admitted = true;
    f.requestApi.mockImplementation(async () => new Response(JSON.stringify({ code: 0, data: {
      enabled: true, protocolVersions: [1], projectionVersions: [1, 2, 3, 4, 5],
      capabilities: [RemoteCapability.SameAccountAccess, ...(admitted ? [RemoteQuestion.Capability] : [])],
    } })));
    await f.bridge.refreshCapabilities(); expect(f.bridge.questionsSupported).toBe(true);
    expect(f.bridge.deps.configureDualApproval).toHaveBeenLastCalledWith({ enabled: false, projectionSupported: false, questionsEnabled: true });
    admitted = false; await f.bridge.refreshCapabilities();
    expect(f.bridge.deps.configureDualApproval).toHaveBeenLastCalledWith({ enabled: false, projectionSupported: false, questionsEnabled: false });
    expect(f.bridge.questionsSupported).toBe(false); expect(f.bridge.advertisedCapabilities()).not.toContain(RemoteQuestion.Capability);
    f.bridge.stop();
  });
  it('stops an in-flight v6 publication and discards its unsent question records after a downgrade', async () => {
    const { bridge, store, requestApi } = fixture();
    bridge.projectionVersion = RemoteTaskCredits.ReaderProjectionVersion;
    bridge.replySupported = true;
    bridge.questionProjectionSupported = true;
    const current = bridge.syncContext();
    expect(current()).toBe(true);
    bridge.questionProjectionSupported = false;
    expect(current()).toBe(false);

    store.db.exec("INSERT INTO cowork_sessions VALUES ('downgrade','Task',1,1,'idle')");
    store.transaction(() => {
      store.assignNew('downgrade', owner, 'local_create');
      store.bindRemote('downgrade', 'remote-downgrade', 'desktop');
    });
    const saved = { importId: 'old-questions', sessionId: 'remote-downgrade', projectionVersion: RemoteTaskCredits.ReaderProjectionVersion,
      replyProjection: true, beginAttempted: false, snapshotEpoch: 1, parts: [], manifest: { recordCounts: { [RemoteQuestion.Event]: 1 } } };
    store.put('import:downgrade', saved);
    await bridge.importSession(store.sync('downgrade'), saved);
    expect(requestApi).not.toHaveBeenCalled();
    expect(store.get('import:downgrade')).toBeNull();
    expect(store.sync('downgrade')?.needs_snapshot).toBe(1);
    bridge.stop();
  });
  it('invalidates an in-flight sync context when only the inner reply format changes', () => {
    const { bridge } = fixture(); bridge.projectionVersion = 5; bridge.replySupported = true;
    const current = bridge.syncContext(); expect(current()).toBe(true);
    bridge.replySupported = false; expect(current()).toBe(false); bridge.stop();
  });
});


describe('bounded command recovery and claim fairness', () => {
  function multiFixture() {
    const f = fixture();
    const commands = ['a', 'b', 'c'].map(id => {
      const request = { ...f.envelope.request, commandId: `command-${id}` };
      return { ...f.envelope, command: { ...f.envelope.command, commandId: request.commandId, sessionId: `remote-${id}`, runId: `run-${id}` },
        request, requestHash: payloadHash(request) };
    });
    f.bridge.deps.prepare = (command: any) => {
      const localId = `local-${command.sessionId}`;
      if (!f.store.db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?').get(localId)) {
        f.store.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,1,1,?)').run(localId, 'task', 'idle');
        f.store.assignNew(localId, owner, 'remote_command');
      }
      return { localSessionId: localId, remoteSessionId: command.sessionId, runId: command.runId };
    };
    f.execute.mockImplementation(async (_entry, permitted) => { expect(permitted()).toBe(true); return { outcome: 'started' }; });
    let ack: (id: string, status: string) => Promise<void> = async () => {};
    f.requestApi.mockImplementation(async (_owner, pathname, init) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      let data: any;
      if (pathname.endsWith('/commands/claim')) data = { items: commands };
      else if (pathname.includes('/commands?')) data = { items: commands, nextCursor: null };
      else if (pathname.endsWith('/ack')) {
        const envelope = commands.find(item => pathname.includes(`/${item.command.commandId}/`))!;
        await ack(envelope.command.commandId, body.status);
        data = { ...envelope.command, status: body.status, statusVersion: body.status === 'received' ? '3' : '4' };
      } else throw new Error(`Unexpected ${pathname}`);
      return new Response(JSON.stringify({ code: 0, message: 'success', data }));
    });
    return { ...f, commands, setAck: (next: typeof ack) => { ack = next; } };
  }
  it('allows B and C to execute while A is waiting for its received ACK', async () => {
    const f = multiFixture(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    f.setAck(async (id, status) => { if (id === 'command-a' && status === 'received') await held; });
    const work = f.bridge.claim();
    try {
      await vi.waitFor(() => expect(f.execute.mock.calls.map(([entry]) => entry.command.commandId)).toEqual(['command-b', 'command-c']));
      expect(f.store.get<InboxEntry>('inbox:command-a')?.state).toBe('prepared');
    } finally { release(); await work; f.bridge.stop(); }
    expect(f.execute).toHaveBeenCalledTimes(3);
  });
  it('serializes two commands for one task and never overlaps its runner starts', async () => {
    const f = multiFixture(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    f.commands[1].command.sessionId = f.commands[0].command.sessionId;
    let bReceived = false;
    f.setAck(async (id, status) => {
      if (id === 'command-a' && status === 'received') await held;
      if (id === 'command-b' && status === 'received') bReceived = true;
    });
    const work = f.bridge.claim();
    try {
      await vi.waitFor(() => expect(f.execute.mock.calls.some(([entry]) => entry.command.commandId === 'command-c')).toBe(true));
      expect(bReceived).toBe(false);
    } finally { release(); await work; f.bridge.stop(); }
    expect(f.execute.mock.calls.map(([entry]) => entry.command.commandId)).toEqual(['command-c', 'command-a', 'command-b']);
  });
  it('does not isolate an authentication failure as one bad task or execute queued work', async () => {
    const f = multiFixture();
    f.setAck(async () => { throw new RemoteApiError(401, 'expired', null, 401); });
    await expect(f.bridge.claim()).rejects.toMatchObject({ code: 401 });
    expect(f.bridge.generation).toBeNull(); expect(f.execute).not.toHaveBeenCalled();
    expect(f.bridge.commandTaskRetryAt.size).toBe(0); f.bridge.stop();
  });
  it('stops a busy ACK batch without closing the socket or authorizing another execution', async () => {
    const f = multiFixture();
    f.setAck(async () => { throw new RemoteApiError(47011, 'busy', { retryAfterMs: 85000 }, 429); });
    const generation = f.bridge.generation;
    try {
      await expect(f.bridge.claim()).rejects.toMatchObject({ code: 47011 });
      expect(f.bridge.generation).toBe(generation);
      expect(f.execute).not.toHaveBeenCalled();
      for (const { command } of f.commands) {
        expect(f.store.get<InboxEntry>(`inbox:${command.commandId}`)).toMatchObject({ state: 'prepared', command: { claimToken: 'secret' } });
      }
      expect(f.bridge.commandTaskRetryAt.size).toBe(0);
      expect(f.bridge.commandRetryAt).toBeGreaterThan(Date.now() + 80000);
      const recover = vi.fn();
      await f.bridge.commandBatch(f.commands, recover, true);
      expect(recover).not.toHaveBeenCalled();
    } finally { f.bridge.stop(); }
  });
  it('honors database admission cooldown across a paused recovery page without erasing claims', async () => {
    const f = multiFixture();
    for (const { command, ...claim } of f.commands) {
      f.store.put(`inbox:${command.commandId}`, { owner, command: { ...command, ...claim }, runId: command.runId,
        localSessionId: null, remoteSessionId: command.sessionId, state: 'unknown', result: null });
    }
    f.bridge.connectionRemoved = true;
    f.requestApi.mockRejectedValue(new RemoteApiError(47011, 'busy', { limitKind: 'database_admission', retryAfterMs: 70000 }, 429));
    try {
      await f.bridge.reconcilePaused();
      await f.bridge.reconcilePaused();
      expect(f.requestApi).toHaveBeenCalledTimes(1);
      expect(f.store.get<InboxEntry>('inbox:command-c')?.command.claimToken).toBe('secret');
      expect(f.execute).not.toHaveBeenCalled();
    } finally { f.bridge.stop(); }
  });
  it('holds both command paths through WS wakes and keeps the longest admission delay', async () => {
    const f = multiFixture();
    const generation = f.bridge.generation, start = Date.now();
    const reconcile = vi.spyOn(f.bridge, 'reconcile').mockRejectedValue(new RemoteApiError(47011, 'busy',
      { limitKind: 'database_admission', retryAfterMs: 20000, syncDiagnostic: { version: 1, retryAfterMs: 90000 } }, 429, null, 80000));
    try {
      f.bridge.startCommandReconciliation();
      await f.bridge.reconcileWork;
      expect(f.bridge.generation).toBe(generation);
      const retry = f.bridge.commandRetryAt;
      expect(retry).toBeGreaterThanOrEqual(start + 90000);
      expect(f.bridge.reconcileRetryAt).toBe(retry);
      f.bridge.commandPollAt = 0;
      f.bridge.startCommandReconciliation();
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(f.bridge.deferBusyCommands(new RemoteApiError(47003, 'busy', { limitKind: 'database_admission' }, 503))).toBe(true);
      expect(f.bridge.deferBusyCommands(new RemoteApiError(47003, 'offline', null, 503))).toBe(false);
      expect(f.bridge.deferBusyCommands(new RemoteApiError(47013, 'denied', null, 429))).toBe(false);
      f.bridge.disconnect();
      expect(f.bridge.commandRetryAt).toBe(retry);
    } finally { f.bridge.stop(); }
  });
  it('keeps a slow reconciliation single-flight without waiting before claiming', async () => {
    const f = multiFixture(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const reconcile = vi.spyOn(f.bridge, 'reconcile').mockImplementation(() => held);
    for (const method of ['schedule', 'ensureAccount', 'startDeletionSync', 'startInputRecovery', 'startOptionalPublications', 'startHistorySync', 'syncFiles'])
      vi.spyOn(f.bridge, method).mockImplementation(() => undefined);
    for (const method of ['ensureRegistration', 'ensureDefaultWorkspace', 'refreshCapabilities', 'writeSettings', 'connect'])
      vi.spyOn(f.bridge, method).mockResolvedValue(undefined);
    try {
      await f.bridge.tick();
      expect(f.execute).toHaveBeenCalledTimes(3);
      f.bridge.commandPollAt = 0; await f.bridge.tick();
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(f.execute).toHaveBeenCalledTimes(3); // Duplicate claims still require reconciliation.
    } finally { release(); await f.bridge.reconcileWork; f.bridge.stop(); }
  });
  it('ignores an old connection recovery failure after a new connection is established', async () => {
    const f = multiFixture(); let reject!: (error: unknown) => void;
    f.requestApi.mockImplementation(async () => await new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }));
    f.bridge.startCommandReconciliation();
    await vi.waitFor(() => expect(reject).toBeTypeOf('function'));
    const work = f.bridge.reconcileWork;
    f.bridge.generation = '2'; f.bridge.unresolvedCursor = 'new-cursor';
    reject(new RemoteApiError(401, 'old request expired', null, 401)); await work;
    expect(f.bridge.generation).toBe('2'); expect(f.bridge.unresolvedCursor).toBe('new-cursor');
    expect(f.bridge.reconcileRetryAt).toBe(0); expect(f.bridge.commandRetryAt).toBe(0); f.bridge.stop();
  });
  it('backs off one recovery task without skipping its durable unknown evidence', async () => {
    const f = multiFixture(); const attempted: string[] = [];
    const recover = async (envelope: any) => { attempted.push(envelope.command.commandId); if (envelope.command.commandId === 'command-a') throw new Error('bad task record'); };
    await f.bridge.commandBatch(f.commands, recover, true);
    await f.bridge.commandBatch(f.commands, recover, true);
    expect(attempted.filter(id => id === 'command-a')).toHaveLength(1);
    expect(attempted.filter(id => id === 'command-b')).toHaveLength(2);
    expect(f.execute).not.toHaveBeenCalled(); f.bridge.stop();
  });
});

describe('read-only synchronization repair', () => {
  const syncTarget = { version: 1, dataSpaceId: 'space-a', dataGeneration: '3' };
  const applied = { kind: RemoteSyncRepairKind.Starts, reason: RemoteSyncRepairReason.Missing,
    commandId: 'command-1', runId: 'server-run', statusVersion: '4', sessionId: 'remote' };
  function repairFixture() {
    const f = fixture(), { bridge } = f;
    const target = bridge.targets.activate({ owner, deviceId: 'desktop', syncTarget, bootstrap: true, allowPartialLegacy: true });
    bridge.targetId = target.targetId;
    bridge.registration.syncTarget = syncTarget;
    bridge.capabilitySnapshot = { capabilities: [RemoteSyncTarget.Capability, RemoteSyncRepairProtocol.Capability] };
    return f;
  }
  it('opts in on v1 and forwards only verified identifiers to publication, never to a command action', async () => {
    const { bridge, store, requestApi, execute } = repairFixture();
    const publish = vi.spyOn(bridge.availability, 'repairCandidate').mockReturnValue(true);
    const verify = vi.fn(() => true);
    bridge.deps.security = { verifyExecutionCommit: verify };
    requestApi.mockResolvedValueOnce(Response.json({ code: 0, data: bridge.capabilitySnapshot }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { scanComplete: true,
        items: [{ ...applied, request: { text: 'not an instruction' }, executionPermit: 'ignored' }, applied] } }));
    try {
      await bridge.api('/capabilities', 'GET', undefined, false);
      const [, discovery, caps] = requestApi.mock.calls[0];
      expect(discovery).toBe('/api/remote/v1/capabilities');
      expect(caps.headers[RemoteSyncRepairProtocol.Header]).toBe(RemoteSyncRepairProtocol.Capability);
      await bridge.syncRepair.tick();
      expect(requestApi).toHaveBeenCalledTimes(2);
      const [, route, init] = requestApi.mock.calls[1];
      expect(route).toBe('/api/remote/v4/devices/desktop/sync-repair-candidates?kind=starts&limit=20');
      expect(init.method).toBe('GET');
      expect(init.body).toBeUndefined();
      expect(init.headers).toMatchObject({ 'X-Remote-Device-Credential': 'desktop.key', 'X-Remote-Connection-Generation': '1',
        [RemoteSyncTarget.SpaceHeader]: 'space-a', [RemoteSyncTarget.GenerationHeader]: '3',
        [RemoteSyncRepairProtocol.Header]: RemoteSyncRepairProtocol.Capability });
      expect(publish).toHaveBeenCalledExactlyOnceWith(applied, expect.any(Function));
      const proof = { sequence: 1 };
      expect((publish.mock.calls[0][1] as (record: unknown) => boolean)(proof)).toBe(true);
      expect(verify).toHaveBeenCalledWith(proof);
      expect(store.get('inbox:command-1')).toBeNull();
      expect(execute).not.toHaveBeenCalled();
    } finally { bridge.stop(); }
  });

  it('requires negotiation, active target and connection, and drops a late page after reconnect', async () => {
    const { bridge, requestApi, execute } = repairFixture();
    const publish = vi.spyOn(bridge.availability, 'repairCandidate');
    const caps = bridge.capabilitySnapshot;
    bridge.capabilitySnapshot = { capabilities: [RemoteSyncTarget.Capability] };
    await bridge.syncRepair.tick();
    bridge.capabilitySnapshot = caps;
    bridge.registration.syncTarget = { ...syncTarget, dataGeneration: '9' };
    await bridge.syncRepair.tick();
    bridge.registration.syncTarget = syncTarget;
    bridge.generation = null;
    await bridge.syncRepair.tick();
    expect(requestApi).not.toHaveBeenCalled();
    bridge.generation = '1';
    requestApi.mockImplementationOnce(async () => {
      bridge.generation = '2';
      return Response.json({ code: 0, data: { scanComplete: false, nextCursor: 'stale', items: [applied] } });
    }).mockResolvedValueOnce(Response.json({ code: 47017, message: 'unsupported' }, { status: 404 }));
    await bridge.syncRepair.tick();
    await bridge.syncRepair.tick();
    expect(requestApi).toHaveBeenCalledTimes(2);
    expect(requestApi.mock.calls[1][1]).not.toContain('cursor=');
    expect(bridge.generation).toBe('2');
    expect(bridge.commandRetryAt).toBe(0);
    expect(bridge.unresolvedCursor).toBeNull();
    expect(publish).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    bridge.stop();
  });

  it('invalidates only checks on the original confirmed legacy import, without resetting its durable state', async () => {
    const { bridge, store, requestApi, execute } = repairFixture();
    const schedule = vi.spyOn(bridge, 'scheduleHistorySync').mockImplementation(() => {});
    const saved = { importId: 'original', sessionId: 'remote', owner, deviceId: 'desktop', environment: bridge.targetId, beginConfirmed: true };
    store.transaction(() => {
      store.db.prepare("INSERT INTO cowork_sessions VALUES ('local','hello',1,1,'idle')").run();
      store.assignNew('local', owner, 'remote_command');
      store.bindRemote('local', 'remote', 'desktop', bridge.targetId);
      store.put('import:local', saved);
    });
    bridge.verifiedImports.set('original', saved);
    bridge.sessionChecks.add('local');
    store.put('localGcDeleted:local', true);
    bridge.recheckLegacyImport('remote');
    expect(schedule).not.toHaveBeenCalled();
    expect(bridge.verifiedImports.has('original')).toBe(true);
    store.remove('localGcDeleted:local');
    bridge.recheckLegacyImport('remote');
    expect(schedule).toHaveBeenCalledOnce();
    expect(bridge.verifiedImports.has('original')).toBe(false);
    expect(bridge.sessionChecks.has('local')).toBe(false);
    expect(store.get('import:local')).toEqual(saved);
    expect(requestApi).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    bridge.stop();
  });
});

describe('isolated command recovery compatibility', () => {
  it('negotiates v4 and retains unreadable execution evidence while reconciling healthy rows', async () => {
    const f = fixture();
    await f.bridge.claim();
    const saved = f.store.get<InboxEntry>('inbox:command-1')!;
    f.store.put('inbox:unreadable', { ...saved, state: 'unknown', command: { ...saved.command, commandId: 'unreadable' } });
    const before = f.store.get('inbox:unreadable');
    f.bridge.capabilitySnapshot = { capabilities: [RemoteCapability.IsolatedCommandRecovery] };
    const original = f.requestApi.getMockImplementation()!;
    f.requestApi.mockImplementation(async (owner, pathname, init) => {
      if (pathname.startsWith('/api/remote/v4/') && pathname.includes('/commands/unresolved?')) {
        expect(init.headers['X-Remote-Connection-Generation']).toBe('1');
        return new Response(JSON.stringify({ code: 0, data: { items: [f.envelope],
          unresolvedItems: [{ commandId: 'unreadable', sessionId: 'remote', diagnostic: { kind: 'stored_data_unavailable' } }],
          nextCursor: null, scanComplete: true } }));
      }
      return original(owner, pathname, init);
    });
    const callsBefore = f.requestApi.mock.calls.filter(([, pathname]) => pathname.endsWith('/reconcile')).length;
    await f.bridge.reconcile();
    expect(f.requestApi.mock.calls.filter(([, pathname]) => pathname.endsWith('/reconcile')).length).toBeGreaterThan(callsBefore);
    expect(f.store.get('inbox:unreadable')).toEqual(before); f.bridge.stop();
  });
  it.each([1, 4])('abandons an invalid repeated unresolved cursor before processing the page on v%s', async version => {
    const f = fixture();
    if (version === 4) f.bridge.capabilitySnapshot = { capabilities: [RemoteCapability.IsolatedCommandRecovery] };
    const paths: string[] = [];
    f.requestApi.mockImplementation(async (_owner, pathname) => {
      paths.push(pathname);
      const nextCursor = paths.length > 2 ? null : 'same-page';
      return Response.json({ code: 0, data: { items: [], unresolvedItems: [], nextCursor, scanComplete: !nextCursor } });
    });
    await f.bridge.reconcile();
    await expect(f.bridge.reconcile()).rejects.toThrow('REMOTE_COMMAND_RECOVERY_PAGE_INVALID');
    await f.bridge.reconcile();
    expect(paths.map(path => path.includes('cursor='))).toEqual([false, true, false]);
    f.bridge.stop();
  });

  it('restarts the signed cursor for a new connection and falls back to v1 for an old server', async () => {
    const f = fixture(); f.bridge.capabilitySnapshot = { capabilities: [RemoteCapability.IsolatedCommandRecovery] };
    const paths: string[] = [];
    f.requestApi.mockImplementation(async (_owner, pathname) => {
      paths.push(pathname);
      return new Response(JSON.stringify({ code: 0, data: { items: [], unresolvedItems: [], nextCursor: 'signed-next', scanComplete: false } }));
    });
    await f.bridge.reconcile(); f.bridge.generation = '2'; await f.bridge.reconcile();
    expect(paths).toHaveLength(2); expect(paths.every(path => !path.includes('cursor='))).toBe(true);
    f.bridge.capabilitySnapshot = { capabilities: [] };
    await f.bridge.reconcile();
    expect(paths[2]).toContain('/api/remote/v1/devices/desktop/commands?state=unresolved');
    expect(paths[2]).not.toContain('cursor='); f.bridge.stop();
  });
});


describe('quit keeps synchronization alive without accepting new work', () => {
  it('blocks new claims but does not stop the publisher or transport', async () => {
    const f = fixture(); const stop = vi.spyOn(f.bridge.availability, 'stop');
    f.bridge.beginShutdown();
    expect(await f.bridge.claim()).toBe(false);
    expect(f.bridge.commandAdmitted(f.envelope.command || f.envelope)).toBe(false);
    expect(f.requestApi).not.toHaveBeenCalled(); expect(f.execute).not.toHaveBeenCalled();
    expect(f.bridge.stopped).toBe(false); expect(stop).not.toHaveBeenCalled(); f.bridge.stop();
  });

  it('revokes a prepared command when quit starts while its received receipt is in flight', async () => {
    const f = fixture(); const original = f.requestApi.getMockImplementation()!;
    f.requestApi.mockImplementation(async (...args) => {
      const response = await original(...args);
      if (args[1].endsWith('/ack') && JSON.parse(String(args[2].body)).status === 'received') f.bridge.beginShutdown();
      return response;
    });
    await f.bridge.claim();
    expect(f.execute).not.toHaveBeenCalled(); f.bridge.stop();
  });
});


it('quit prioritizes only owned bound sessions and removes local delays without bypassing failures', async () => {
  const f = fixture();
  f.store.transaction(() => {
    for (const id of ['quitting', 'other', 'failed']) {
      f.store.db.prepare("INSERT INTO cowork_sessions VALUES(?,?,1,1,'idle')").run(id, id);
      f.store.assignNew(id, owner, 'local_create'); f.store.bindRemote(id, id + '-remote', 'desktop');
    }
  });
  vi.spyOn(f.bridge, 'schedule').mockImplementation(() => {});
  vi.spyOn(f.bridge.availability, 'wake').mockImplementation(() => {});
  const context = f.bridge.taskContext();
  f.bridge.taskSync.defer(context, 'quitting', 5000);
  f.bridge.taskSync.fail(context, 'failed', { phase: 'backoff', scope: 'service', reason: 'offline', retryAfterMs: 60000 });
  f.bridge.prioritizeRunUpdates(['quitting']);
  expect(f.bridge.quittingSessionIds.size).toBe(0); // Ordinary operation is unchanged.
  f.bridge.beginShutdown(); f.bridge.prioritizeRunUpdates(['quitting', 'failed', 'missing']);
  expect(f.bridge.quittingSyncRows(context).map((row: { local_id: string }) => row.local_id)).toEqual(['quitting']);
  expect(f.bridge.taskSync.eligible(context, 'failed')).toBe(false);
  vi.spyOn(f.bridge.availability, 'legacyHistoryAllowed').mockReturnValue(true);
  const sync = vi.spyOn(f.bridge, 'syncSession').mockResolvedValue(undefined);
  vi.spyOn(f.bridge, 'ensureRetentionFence').mockResolvedValue(undefined);
  vi.spyOn(f.store, 'flushProjections').mockResolvedValue(undefined);
  await f.bridge.syncSessions(true);
  expect(sync.mock.calls.map(args => (args[0] as { local_id: string }).local_id)).toEqual(['quitting']);
  expect(f.execute).not.toHaveBeenCalled();
  f.bridge.stop(); expect(f.bridge.quittingSessionIds.size).toBe(0);
});

it('applies cooldown to unchanged server-acknowledged unknown command reconciles and resumes when statusVersion changes', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    await f.bridge.claim();
    const saved = f.store.get<InboxEntry>('inbox:command-1')!;
    const unknownCommand = { ...saved.command, status: 'unknown', statusVersion: '3' };
    f.store.put('inbox:command-1', { ...saved, state: 'executing', command: unknownCommand });
    let serverVersion = '3';
    const reconcilePosts: string[] = [];
    const original = f.requestApi.getMockImplementation()!;
    f.requestApi.mockImplementation(async (reqOwner, pathname, init) => {
      if (pathname.includes('/commands?state=unresolved') || pathname.includes('/commands/unresolved?')) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [{ ...f.envelope, command: { ...unknownCommand, statusVersion: serverVersion }, status: 'unknown', statusVersion: serverVersion }],
            unresolvedItems: [],
            nextCursor: null,
            scanComplete: true,
          },
        }));
      }
      if (pathname.endsWith('/commands/command-1/reconcile')) {
        reconcilePosts.push(serverVersion);
        return new Response(JSON.stringify({
          code: 0,
          data: { command: { ...unknownCommand, status: 'unknown', statusVersion: serverVersion } },
        }));
      }
      return original(reqOwner, pathname, init);
    });

    await f.bridge.reconcile();
    expect(reconcilePosts).toEqual(['3']);

    // Polling again within the 10-minute cooldown with unchanged statusVersion skips redundant POST.
    await vi.advanceTimersByTimeAsync(60_000);
    await f.bridge.reconcile();
    expect(reconcilePosts).toEqual(['3']);

    // Server version change breaks cooldown immediately.
    serverVersion = '4';
    await f.bridge.reconcile();
    expect(reconcilePosts).toEqual(['3', '4']);

    // After the 10-minute cooldown elapses, unchanged version probes once again.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000 + 1);
    await f.bridge.reconcile();
    expect(reconcilePosts).toEqual(['3', '4', '4']);
    f.bridge.stop();
  } finally {
    vi.useRealTimers();
  }
});

it('claims a session permission change once, persists it and publishes the confirmed summary', async () => {
  const { bridge, envelope, store, calls } = fixture();
  store.db.exec('ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT');
  store.setEnabledOwner(owner);
  store.setPermissionDefault(DshPermissionPreset.WorkspaceWrite);
  store.transaction(() => {
    store.db.exec("INSERT INTO cowork_sessions VALUES ('local','task',1,1,'idle',NULL)");
    store.assignNew('local', owner, 'local_create');
    store.bindRemote('local', 'remote', 'desktop');
  });
  expect(bridge.advertisedCapabilities()).not.toContain(RemoteCapability.SessionPermissionPreset);
  bridge.capabilitySnapshot = { capabilities: [RemoteCapability.SessionPermissionPreset] };
  expect(bridge.advertisedCapabilities()).toContain(RemoteCapability.SessionPermissionPreset);
  store.setPermissionProjectionSupported(true);
  const type = RemoteCommandKind.SetPermissionPreset;
  Object.assign(envelope.request, { type, sessionId: 'remote', expectedControlVersion: store.controlVersion('local'),
    payload: { permissionPreset: DshPermissionPreset.ReadOnly } });
  Object.assign(envelope.command, { type, runId: null });
  envelope.requestHash = payloadHash(envelope.request);
  const setSessionPermissionPreset = vi.fn(async (preset, id, check) => {
    check();
    store.transaction(() => {
      store.db.prepare('UPDATE cowork_sessions SET permission_preset=? WHERE id=?').run(preset, id);
      store.permissionChanged(id);
    });
  });
  const runtime = Object.assign(new EventEmitter(), { setSessionPermissionPreset });
  const service = new SessionCommandService({ remote: store, getSession: () => ({}) } as unknown as CoworkStore,
    runtime as unknown as CoworkRuntime, () => owner);
  bridge.deps.prepare = service.prepare.bind(service);
  bridge.deps.execute = service.execute.bind(service);
  await bridge.claim();
  await bridge.claim();
  expect(setSessionPermissionPreset).toHaveBeenCalledTimes(1);
  expect(calls.some(path => path.endsWith('/ack:applied'))).toBe(true);
  expect(store.run('local')).toBeFalsy();
  store.project('local');
  expect(store.pending('local').filter(event => event.eventType === 'session.upsert').at(-1)?.payload.session.permissionPreset)
    .toBe(DshPermissionPreset.ReadOnly);
  bridge.stop();
});

describe('desktop default permission metadata', () => {
  it('publishes only on negotiated devices without rotating settings or changing sessions', async () => {
    const { bridge, store } = fixture();
    store.db.exec('ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT');
    store.setPermissionDefault(DshPermissionPreset.ReadOnly);
    store.setPermissionProjectionSupported(true);
    const api = vi.spyOn(bridge, 'api').mockResolvedValue({ metadataVersion: '2' });
    bridge.capabilitySnapshot = { capabilities: [RemoteCapability.CreatePermissionPreset] };
    await bridge.publishPermissionDefault();
    expect(api).not.toHaveBeenCalled();
    bridge.capabilitySnapshot.capabilities.push(RemoteCapability.PermissionDefault);
    await bridge.publishPermissionDefault();
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith('/devices/desktop/metadata', 'PATCH', {
      expectedMetadataVersion: '1', defaultPermissionPreset: DshPermissionPreset.ReadOnly,
    });
    store.setPermissionDefault(DshPermissionPreset.FullAccess);
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenLastCalledWith('/devices/desktop/metadata', 'PATCH', {
      expectedMetadataVersion: '2', defaultPermissionPreset: DshPermissionPreset.FullAccess,
    });
    expect(bridge.generation).toBe('1');
    expect(bridge.controls()).toHaveLength(0);
    expect(bridge.advertisedCapabilities(false)).not.toContain(RemoteCapability.PermissionDefault);
  });

  it('coalesces changes in flight and ignores a late reply after switching devices', async () => {
    const { bridge, store } = fixture();
    store.db.exec('ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT');
    store.setPermissionDefault(DshPermissionPreset.ReadOnly);
    store.setPermissionProjectionSupported(true);
    bridge.capabilitySnapshot = { capabilities: [RemoteCapability.CreatePermissionPreset, RemoteCapability.PermissionDefault] };
    let complete!: () => void;
    const api = vi.spyOn(bridge, 'api').mockImplementationOnce(() => new Promise(resolve => {
      complete = () => resolve({ metadataVersion: '2' });
    })).mockResolvedValue({ metadataVersion: '9' });
    const first = bridge.publishPermissionDefault();
    store.setPermissionDefault(DshPermissionPreset.FullAccess);
    store.setPermissionDefault(DshPermissionPreset.WorkspaceWrite);
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenCalledTimes(1);
    bridge.registration = { ...bridge.registration, deviceId: 'second', metadataVersion: '8' };
    complete();
    await first;
    expect(bridge.registration.metadataVersion).toBe('8');
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenCalledTimes(2);
    expect(api).toHaveBeenLastCalledWith('/devices/second/metadata', 'PATCH', {
      expectedMetadataVersion: '8', defaultPermissionPreset: DshPermissionPreset.WorkspaceWrite,
    });
  });

  it('reasserts the latest default when a timed-out change might have been applied', async () => {
    const { bridge, store } = fixture();
    store.db.exec('ALTER TABLE cowork_sessions ADD COLUMN permission_preset TEXT');
    store.setPermissionDefault(DshPermissionPreset.ReadOnly);
    store.setPermissionProjectionSupported(true);
    bridge.capabilitySnapshot = { capabilities: [RemoteCapability.CreatePermissionPreset, RemoteCapability.PermissionDefault] };
    const api = vi.spyOn(bridge, 'api').mockResolvedValue({ metadataVersion: '2' });
    await bridge.publishPermissionDefault();
    store.setPermissionDefault(DshPermissionPreset.WorkspaceWrite);
    api.mockRejectedValueOnce(new Error('timeout'));
    await bridge.publishPermissionDefault();
    store.setPermissionDefault(DshPermissionPreset.ReadOnly);
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenCalledTimes(2);
    bridge.permissionRetryAt = 0;
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenCalledTimes(3);
    expect(api).toHaveBeenLastCalledWith('/devices/desktop/metadata', 'PATCH', {
      expectedMetadataVersion: '2', defaultPermissionPreset: DshPermissionPreset.ReadOnly,
    });
    expect(bridge.generation).toBe('1');
  });

  it('recovers from metadata conflicts and republishes after registration changes', async () => {
    const { bridge, store } = fixture();
    store.setPermissionDefault(DshPermissionPreset.WorkspaceWrite);
    store.setPermissionProjectionSupported(true);
    bridge.capabilitySnapshot = { capabilities: [RemoteCapability.CreatePermissionPreset, RemoteCapability.PermissionDefault] };
    const api = vi.spyOn(bridge, 'api')
      .mockRejectedValueOnce(new RemoteApiError(47020, 'changed', { currentMetadataVersion: '5' }))
      .mockResolvedValue({ metadataVersion: '6' });
    await bridge.publishPermissionDefault();
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenLastCalledWith('/devices/desktop/metadata', 'PATCH', {
      expectedMetadataVersion: '5', defaultPermissionPreset: DshPermissionPreset.WorkspaceWrite,
    });
    bridge.registration = { ...bridge.registration, deviceId: 'second' };
    await bridge.publishPermissionDefault();
    expect(api).toHaveBeenCalledTimes(3);
    expect(api.mock.calls[2][0]).toBe('/devices/second/metadata');
  });
});
