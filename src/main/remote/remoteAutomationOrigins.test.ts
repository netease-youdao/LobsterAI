import { EventEmitter } from 'node:events';

import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getAppPath: () => '/mock' } }));

import { DeliveryMode, PayloadKind, TaskStatus } from '../../scheduledTask/constants';
import type { ScheduledTask } from '../../scheduledTask/types';
import { DSH_SESSION_ID_PREFIX } from '../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import type { RemoteSyncTargetIdentity } from '../../shared/remote/syncTarget';
import { type CoworkSession, CoworkStore } from '../coworkStore';
import type { CoworkStartOptions } from '../libs/agentEngine/types';
import { canConfirmDesktopRecovery, canWithdrawReturnedInput } from '../libs/dsh/dshDesktopChildRecovery';
import { DshRemoteTurnEvidence } from '../libs/dsh/dshRemoteTurnEvidence';
import { executeDshScheduledTask } from '../libs/dsh/dshScheduledTurn';
import type { DshTypertClient } from '../libs/dsh/dshTypertClient';
import { automationSessionOptions, prepareAutomationTurn } from './automationOwnership';
import { remotePublicationAllowed, RemotePublicationKind } from './remotePublicationOrigins';
import { RemoteStore } from './remoteStore';

const owner: RemoteOwner = { userId: 'automation-owner', scopeKey: 'personal' };
const routes = { test: 'https://test.example', production: 'https://production.example' };
const targets = {
  test: { version: 1, dataSpaceId: 'test-space', dataGeneration: '1' },
  production: { version: 1, dataSpaceId: 'production-space', dataGeneration: '1' },
} satisfies Record<string, RemoteSyncTargetIdentity>;
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

function fixture() {
  const db = new Database(':memory:'); databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,claude_session_id TEXT,scheduled_task_id TEXT,
    status TEXT,pinned INTEGER,cwd TEXT,system_prompt TEXT,model_override TEXT,thinking_level TEXT,execution_mode TEXT,permission_preset TEXT,
    active_skill_ids TEXT,agent_id TEXT,created_at INTEGER,updated_at INTEGER);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
    CREATE TABLE remote_sync_targets(target_id TEXT PRIMARY KEY,sync_target_json TEXT);`);
  const remote = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  let route = routes.test;
  let current: { owner: RemoteOwner; route: string; dataSpaceId: string } | null = null;
  remote.publicationOrigins.setRouteProvider(() => route);
  remote.publicationOrigins.setCurrentTargetProvider(() => current);
  const activate = (environment: keyof typeof targets) => {
    route = routes[environment];
    db.prepare('INSERT OR IGNORE INTO remote_sync_targets VALUES (?,?)').run(environment, JSON.stringify(targets[environment]));
    remote.publicationOrigins.confirm(owner, route, targets[environment]);
    current = { owner, route, dataSpaceId: targets[environment].dataSpaceId };
  };
  // Use the production creation method and its real ownership/source transaction.
  // Notification delivery and unrelated UI reads are outside this fixture.
  const sessions = new Map<string, CoworkSession>();
  const cowork = Object.assign(Object.create(CoworkStore.prototype) as CoworkStore, {
    db, remote, remoteCreationOwner: () => owner, remoteCloudSyncEnabled: () => true,
    writeSessionProjections: <T>(_ids: readonly string[], operation: () => T): T => remote.transaction(operation),
    getSession: (id: string) => sessions.get(id) ?? null,
    getSessionIdByScheduledTaskId: (id: string, agentId: string) => [...sessions.values()]
      .find(session => session.scheduledTaskId === id && session.agentId === agentId)?.id ?? null,
    createSession: (...args: Parameters<CoworkStore['createSession']>) => {
      const session = CoworkStore.prototype.createSession.apply(cowork, args);
      sessions.set(session.id, session); return session;
    },
  });
  const materialize = (sourceId: string): string =>
    cowork.createSession('Automation', '/tmp/automation-workspace', '', 'auto', [], 'main', '',
      automationSessionOptions(cowork, sourceId)).id;
  const allowed = (id: string, target = 'production') => remotePublicationAllowed(db, RemotePublicationKind.Session, id, owner, target);
  return { db, remote, cowork, materialize, activate, allowed };
}

it.each([
  { source: 'cron:test-job' },
  { source: 'im:feishu:test-bot' },
])('keeps a test-bound automation source out of production on first materialization: $source', ({ source }) => {
  const f = fixture(); f.activate('test'); f.remote.bindSource(source, owner);
  f.activate('production');
  const id = f.materialize(source);
  expect(id).toBeTruthy();
  expect(f.remote.owner(id!)).toEqual(owner);
  expect(f.allowed(id!)).toBe(false);
  expect(f.remote.sync(id!)).toBeNull();
});

it('inherits the source captured before an asynchronous binding finishes in another environment', () => {
  const f = fixture(); f.activate('test');
  const finishBinding = f.remote.prepareSourceBinding(owner);
  f.activate('production'); finishBinding('cron:delayed-job');
  const id = f.materialize('cron:delayed-job');
  expect(f.allowed(id)).toBe(false);
  expect(f.allowed(id, 'test')).toBe(true);
});

it('allows a newly bound production automation while retaining normal local ownership', () => {
  const f = fixture(); f.activate('production'); f.remote.bindSource('cron:production-job', owner);
  const id = f.materialize('cron:production-job');
  expect(f.remote.owner(id)).toEqual(owner);
  expect(f.allowed(id)).toBe(true);
  expect(f.remote.sync(id)).toBeNull();
});

it('does not assign the current environment to a legacy owner-only binding when it is saved again', () => {
  const f = fixture(); f.activate('test');
  f.db.prepare('INSERT INTO remote_source_owner VALUES (?,?)').run('cron:legacy-job', JSON.stringify(owner));
  f.activate('production'); f.remote.bindSource('cron:legacy-job', owner);
  const id = f.materialize('cron:legacy-job');
  expect(f.allowed(id)).toBe(false);
  expect(f.allowed(id, 'test')).toBe(false);
  expect(f.db.prepare("SELECT route,data_space_id FROM remote_publication_origins WHERE kind='session' AND local_id=?").get(id))
    .toEqual({ route: '', data_space_id: null });
});

it('keeps bound automation without a source ID local instead of treating it as a newly created production task', () => {
  const f = fixture(); f.activate('production');
  const session = f.cowork.createSession('Automation', '/tmp/automation-workspace', '', 'local', [], 'main', '', {
    owner, ownershipSource: 'bound_automation',
  });
  expect(f.remote.owner(session.id)).toEqual(owner);
  expect(f.allowed(session.id)).toBe(false);
  expect(f.db.prepare("SELECT route,data_space_id FROM remote_publication_origins WHERE kind='session' AND local_id=?").get(session.id))
    .toEqual({ route: '', data_space_id: null });
});

it('keeps the original mapping and gives later DSH cron sessions the same publication origin', () => {
  const f = fixture(); f.activate('test'); f.remote.bindSource('cron:existing-job', owner);
  const id = f.materialize('cron:existing-job');
  const original = f.remote.sync(id);
  f.activate('production');
  const next = f.materialize('cron:existing-job');
  expect(f.allowed(next)).toBe(false);
  expect(f.remote.sync(id)).toEqual(original);
  expect(f.allowed(id)).toBe(false);
  expect(f.allowed(id, 'test')).toBe(true);
});

it.each([
  { description: 'anonymous source cannot be claimed', originalOwner: null },
  { description: 'foreign origin without its owner binding cannot be rebound', originalOwner: { ...owner, userId: 'other-owner' } },
  { description: 'same-owner origin cannot recreate a missing owner binding', originalOwner: owner },
])('$description', ({ originalOwner }) => {
  const f = fixture(); f.activate('test');
  const sourceId = 'cron:protected-source';
  f.remote.bindSource(sourceId, originalOwner);
  // Reproduce origin-only evidence left by a damaged or partial old binding.
  if (originalOwner) f.db.prepare('DELETE FROM remote_source_owner WHERE source_id=?').run(sourceId);
  const read = () => ({
    owner: f.db.prepare('SELECT * FROM remote_source_owner WHERE source_id=?').get(sourceId),
    origin: f.db.prepare('SELECT * FROM remote_publication_origins WHERE kind=? AND local_id=?').get(RemotePublicationKind.Source, sourceId),
  });
  const before = read(); expect(before.owner).toBeUndefined(); expect(before.origin).toBeDefined();
  f.activate('production');
  expect(() => f.remote.bindSource(sourceId, owner)).toThrow();
  expect(read()).toEqual(before);
  expect(f.remote.sourceOwner(sourceId)).toBeNull();
  expect(f.remote.canUseSource(sourceId, owner)).toBe(originalOwner === null);
});

it('rolls back a new automation owner binding when saving its source fails', () => {
  const f = fixture(); f.activate('test');
  f.db.exec(`CREATE TRIGGER reject_source_origin BEFORE INSERT ON remote_publication_origins
    WHEN NEW.kind='${RemotePublicationKind.Source}' BEGIN SELECT RAISE(ABORT,'source write blocked'); END;`);
  expect(() => f.remote.bindSource('cron:failed-source', owner)).toThrow('source write blocked');
  expect(f.db.prepare('SELECT * FROM remote_source_owner').all()).toEqual([]);
  expect(f.db.prepare('SELECT * FROM remote_publication_origins').all()).toEqual([]);
});

it('binds the DSH request before IM dispatch and rejects retries after a scope switch', () => {
  const f = fixture(); f.activate('test');
  const source = 'im:feishu:automation-bot';
  f.remote.bindSource(source, owner);
  const sessionId = f.materialize(source);
  let current = owner;
  f.cowork.remoteCreationOwner = () => current;
  const hooks = prepareAutomationTurn(f.cowork, sessionId, source).localTurnEvidence!;
  const run = f.remote.beginRun(sessionId);
  hooks.beforeDispatch('native-1', 'request-1');
  hooks.beforeDispatch('native-1', 'request-1');
  expect(f.remote.get(`gatewayRun:${sessionId}`)).toMatchObject({ sessionKey: 'native-1', remoteRunId: run.runId, runId: 'request-1' });
  expect(() => hooks.onAccepted('native-1', 'request-2')).toThrow();
  expect(() => hooks.beforeDispatch('native-2', 'request-1')).toThrow();
  expect(() => hooks.onAccepted('native-1', 'request-1')).not.toThrow();
  current = { ...owner, scopeKey: 'enterprise' };
  expect(() => hooks.beforeDispatch('native-1', 'request-1')).toThrow();
});

it.each(['im:popo:bot', 'cron:daily'])('only permits the original stopped input from %s', source => {
  const f = fixture();
  f.activate('test');
  const { remote } = f;
  remote.bindSource(source, owner);
  const id = f.materialize(source);
  const hooks = prepareAutomationTurn(f.cowork, id, source);
  const { runId } = remote.beginRun(id);
  hooks.localTurnEvidence!.beforeDispatch('native', 'request');
  remote.updateRun(id, RemoteRunStatus.Reconciling);
  const allowed = (requestId = 'request') => canWithdrawReturnedInput(remote, id, runId, requestId, routes.test);
  const stop = { runId, requestId: 'request', nativeId: 'native', owner, route: routes.test };
  expect(allowed()).toBe(false);
  remote.put('desktopStop:' + id, stop);
  expect(allowed()).toBe(true);
  expect(canConfirmDesktopRecovery(remote, id, runId, routes.test)).toBe(false);
  remote.put('desktopStop:' + id, { ...stop, requestId: 'changed' });
  expect(allowed()).toBe(false);
  expect(allowed('changed')).toBe(false);
  remote.put('desktopStop:' + id, stop);
  remote.put('pendingRunStop:' + id, { runId, owner, targetId: routes.production });
  expect(allowed()).toBe(false);
  remote.remove('pendingRunStop:' + id);
  remote.put('inputFence:' + id, { runId });
  expect(allowed()).toBe(false);
  remote.remove('inputFence:' + id);
  remote.bindSource(source + '-other', owner);
  remote.bindExecutionSource(id, source + '-other');
  expect(allowed()).toBe(false);
  remote.bindExecutionSource(id, source);
  expect(allowed()).toBe(true);
  f.db.prepare('DELETE FROM local_execution_origin WHERE session_id=?').run(id);
  expect(allowed()).toBe(false);
});

it.each([true, false])('checks the prior scheduled run before starting a fresh native session (confirmed=%s)', async confirmed => {
  const f = fixture();
  f.activate('test');
  const source = 'cron:daily';
  f.remote.bindSource(source, owner);
  const sessionId = f.materialize(source);
  const previous = prepareAutomationTurn(f.cowork, sessionId, source);
  f.remote.beginRun(sessionId);
  previous.localTurnEvidence!.beforeDispatch('native-old', 'request-old');
  f.remote.updateRun(sessionId, 'reconciling');
  const task = { id: 'daily', agentId: 'main', payload: { kind: PayloadKind.AgentTurn, message: 'Check' },
    delivery: { mode: DeliveryMode.None } } as ScheduledTask;
  const emitter = new EventEmitter();
  const runtime = Object.assign(emitter, { stopSession: vi.fn(), startSession: vi.fn(async (_id: string, _prompt: string, options: CoworkStartOptions) => {
    if (!f.remote.activeDecisionRun(sessionId)) f.remote.beginRun(sessionId);
    options.localTurnEvidence!.beforeDispatch('native-new', options.requestId!);
    options.localTurnEvidence!.onAccepted('native-new', options.requestId!);
    emitter.emit('complete', sessionId);
  }) });
  const reconcile = vi.fn(async () => {
    if (confirmed) f.remote.updateRun(sessionId, 'succeeded');
    return confirmed;
  });
  const result = await executeDshScheduledTask({
    hostManager: { isReady: () => true, start: vi.fn() }, runtimeAdapter: runtime, getDefaultCwd: () => '/tmp',
    coworkStore: Object.assign(f.cowork, { prepareScheduledTaskSession: () => sessionId, getScheduledRunSummary: () => 'done' }),
    reconcileSession: reconcile,
  }, task, new AbortController().signal, 'request-new');
  expect(reconcile).toHaveBeenCalledExactlyOnceWith(sessionId);
  expect(runtime.startSession).toHaveBeenCalledTimes(confirmed ? 1 : 0);
  if (confirmed) expect(result.summary).toBe('done');
  else {
    expect(result.error).toBeTruthy();
    expect(result.blockedBeforeDispatch).toBe(true);
    expect(f.remote.get(`gatewayRun:${sessionId}`)).toMatchObject({ sessionKey: 'native-old' });
  }
});

it('recovers the original completed scheduled run after an older rerun replaced the native binding', async () => {
  const f = fixture();
  f.activate('test');
  const taskId = 'daily';
  const source = 'cron:daily';
  f.remote.bindSource(source, owner);
  const id = f.cowork.createSession('Daily', '/tmp', '', 'auto', [], 'main', '', {
    ...automationSessionOptions(f.cowork, source), scheduledTaskId: taskId,
  }).id;
  const hooks = prepareAutomationTurn(f.cowork, id, source);
  f.remote.beginRun(id);
  hooks.localTurnEvidence!.beforeDispatch('old', 'request-old');
  f.remote.updateRun(id, 'reconciling');
  f.db.exec('CREATE TABLE lobster_scheduled_task_runs(id TEXT PRIMARY KEY, task_id TEXT, session_id TEXT, status TEXT)');
  f.db.prepare('INSERT INTO lobster_scheduled_task_runs VALUES (?,?,?,?)').run('request-old', taskId, id, TaskStatus.Success);
  const session = f.cowork.getSession(id)!;
  session.claudeSessionId = DSH_SESSION_ID_PREFIX + 'replacement';
  const callOps = vi.fn(async () => ({ accepted: true, status: 'succeeded', hasActiveRun: false }));
  const apply = vi.fn();
  const evidence = new DshRemoteTurnEvidence(() => f.cowork, () => ({ callOps }) as unknown as DshTypertClient, apply);
  expect(await evidence.query(id, 'request-old', vi.fn())).toMatchObject({ sessionKey: 'old', status: 'succeeded' });
  expect(evidence.binding(id)).toBeNull();
  expect(apply).not.toHaveBeenCalled();
  expect(callOps).toHaveBeenCalledExactlyOnceWith(expect.anything(), { sessionId: 'old', requestId: 'request-old' }, expect.anything());
  f.db.prepare('UPDATE lobster_scheduled_task_runs SET task_id=?').run('other');
  expect(await evidence.query(id, 'request-old', vi.fn())).toBeNull();
  expect(callOps).toHaveBeenCalledOnce();
});
