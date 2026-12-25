import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getAppPath: () => '/mock' },
}));

import { AgentModelSelectionMode, SubagentCollaborationMode } from '../../../shared/agent/constants';
import { RemoteHistoryRestore, type RemoteOwner } from '../../../shared/remote/constants';
import { CoworkStore } from '../../coworkStore';
import { RemotePublicationKind } from '../../remote/remotePublicationOrigins';
import { detachRemoteHistory } from '../dataMigration/remoteHistoryRestore';
import { LocalDshSessionDeletions } from '../dsh/localDshSessionDeletions';
import { ensureContinuedSessionCloudSync } from './continueCloudSyncOptIn';
import { readOnlyRestoreToken, restoreReadOnlySession } from './readOnlySessionRestore';

const alice: RemoteOwner = { userId: 'alice', scopeKey: 'personal' };
const bob: RemoteOwner = { userId: 'bob', scopeKey: 'personal' };
const route = 'https://example.com';

const openDbs: Database.Database[] = [];
const tempDirs: string[] = [];
afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (db.open) db.close();
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function createFixture(filename = ':memory:') {
  const db = new Database(filename);
  openDbs.push(db);
  db.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      claude_session_id TEXT,
      scheduled_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      model_override TEXT NOT NULL DEFAULT '',
      model_preset_id TEXT,
      context_window_override INTEGER,
      context_window_owner_key TEXT,
      thinking_level TEXT NOT NULL DEFAULT '',
      execution_mode TEXT NOT NULL DEFAULT 'local',
      active_skill_ids TEXT,
      agent_id TEXT DEFAULT 'main',
      parent_session_id TEXT,
      forked_from_message_id TEXT,
      forked_at INTEGER,
      fork_mode TEXT NOT NULL DEFAULT 'none',
      fork_workspace_path TEXT,
      fork_git_branch TEXT,
      fork_git_base_ref TEXT,
      goal_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL,
      sequence INTEGER
    );
    CREATE TABLE subagent_runs (
      id TEXT PRIMARY KEY,
      parent_session_id TEXT,
      child_cowork_session_id TEXT,
      agent_id TEXT,
      status TEXT,
      session_key TEXT
    );
    CREATE TABLE cowork_config (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      identity TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      model_selection_mode TEXT NOT NULL DEFAULT '${AgentModelSelectionMode.Explicit}',
      thinking_level TEXT NOT NULL DEFAULT '',
      working_directory TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      icon_customized INTEGER,
      skill_ids TEXT NOT NULL DEFAULT '[]',
      subagent_collaboration_mode TEXT NOT NULL DEFAULT '${SubagentCollaborationMode.All}',
      subagent_allow_agent_ids TEXT NOT NULL DEFAULT '[]',
      subagent_allow_agent_ids_snapshot TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      sort_order INTEGER,
      is_default INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'custom',
      preset_id TEXT NOT NULL DEFAULT '',
      preset_revision INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO agents(id,name,is_default,created_at,updated_at) VALUES('main','LobsterAI',1,1,1);
    CREATE TABLE user_memories (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.75,
      is_explicit INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'created',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
    CREATE TABLE user_memory_sources (
      id TEXT PRIMARY KEY,
      memory_id TEXT NOT NULL,
      session_id TEXT,
      message_id TEXT,
      role TEXT NOT NULL DEFAULT 'user',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
  `);
  const store = new CoworkStore(db);
  store.remote.publicationOrigins.setRouteProvider(() => route);
  store.agentOwnership.publicationOrigins.setRouteProvider(() => route);
  store.remoteCloudSyncEnabled = () => true;
  const agent = store.createAgent({ name: 'Custom Agent' }, alice);
  const session = store.createSession('Long Project', '/tmp', '', 'local', [], agent.id, '', {
    owner: alice,
    syncEnabled: true,
  });
  store.updateSession(session.id, { claudeSessionId: 'dsh:session-long-project' });
  const mainSession = store.createSession('Main Chat', '/tmp', '', 'local', [], 'main', '', {
    owner: alice,
    syncEnabled: true,
  });
  store.updateSession(mainSession.id, { claudeSessionId: 'dsh:session-main-chat' });
  return { db, store, agent, session, mainSession };
}

describe('readOnlySessionRestore', () => {
  const namespace = '11111111-1111-4111-8111-111111111111';
  const otherRoute = 'https://other.example.com';
  const reset = ({ db, store }: ReturnType<typeof createFixture>, currentRoute = route) => {
    detachRemoteHistory(db, namespace, false, { preserveWritableForOwner: alice, currentRoute });
    store.remote.put(RemoteHistoryRestore.NewTasksOnly, true);
    store.remote.setOwnershipSigner((id, userId, scopeKey, opId) => `sig:${id}:${userId}:${scopeKey}:${opId}`);
  };

  test('a reset in another environment cannot authorize an old task or its custom agent, even on a second reset', () => {
    const f = createFixture();
    const { store, session, mainSession } = f;
    store.remote.publicationOrigins.setRouteProvider(() => otherRoute);
    for (const ns of [namespace, '44444444-4444-4444-8444-444444444444']) {
      detachRemoteHistory(f.db, ns, false, { preserveWritableForOwner: alice, currentRoute: otherRoute });
      store.remote.put(RemoteHistoryRestore.NewTasksOnly, true);
      for (const { id } of [session, mainSession]) {
        expect(store.remote.assertHistoryReader(id, alice)).toBe(true);
        expect(readOnlyRestoreToken(store, store.getSession(id)!, alice, 'epoch')).toBeUndefined();
        expect(() => restoreReadOnlySession(store, id, 'invalid', alice, 'epoch')).toThrow();
        expect(store.remote.sync(id)).toBeNull();
      }
    }
  });

  test('revalidates the route at restore time and keeps the origin when the user switches before continuing', () => {
    const f = createFixture();
    const { store, session, mainSession } = f;
    store.remote.put(`inputFence:${session.id}`, { pending: true });
    reset(f);
    const loaded = store.getSession(session.id)!;
    const token = readOnlyRestoreToken(store, loaded, alice, 'epoch')!;
    expect(token).toBeTruthy();
    store.remote.publicationOrigins.setRouteProvider(() => otherRoute);
    expect(() => restoreReadOnlySession(store, session.id, token, alice, 'epoch')).toThrow();
    store.remote.publicationOrigins.setRouteProvider(() => route);
    restoreReadOnlySession(store, session.id, token, alice, 'epoch');
    store.remote.publicationOrigins.setRouteProvider(() => otherRoute);
    for (const { id } of [session, mainSession]) {
      expect(store.remote.publicationOrigins.sourceFromSession(id, alice)?.route).toBe(route);
      expect(ensureContinuedSessionCloudSync({ store }, id, alice).committedSessionIds).toEqual([]);
      expect(store.remote.sync(id)).toBeNull();
    }
  });

  test('does not erase an already confirmed space or reuse its task under a new space at the same URL', () => {
    const f = createFixture();
    const { store, mainSession } = f;
    const origins = store.remote.publicationOrigins;
    origins.confirm(alice, route, { version: 1, dataSpaceId: 'first', dataGeneration: '1' });
    store.remote.put(`inputFence:${mainSession.id}`, { pending: true });
    reset(f);
    const loaded = store.getSession(mainSession.id)!;
    origins.setCurrentTargetProvider(() => ({ owner: alice, route, dataSpaceId: 'first' }));
    const token = readOnlyRestoreToken(store, loaded, alice, 'epoch')!;
    expect(token).toBeTruthy();
    origins.setCurrentTargetProvider(() => ({ owner: alice, route, dataSpaceId: 'second' }));
    expect(readOnlyRestoreToken(store, loaded, alice, 'epoch')).toBeUndefined();
    expect(() => restoreReadOnlySession(store, mainSession.id, token, alice, 'epoch')).toThrow();
    expect(origins.sourceFromSession(mainSession.id, alice)?.dataSpaceId).toBe('first');
  });

  test('a custom agent with a foreign origin blocks recovery of its otherwise eligible task', () => {
    const f = createFixture();
    const { db, store, session, agent } = f;
    db.prepare('UPDATE remote_publication_origins SET route=? WHERE kind=? AND local_id=?')
      .run(otherRoute, RemotePublicationKind.Agent, agent.id);
    store.remote.put(`inputFence:${session.id}`, { pending: true });
    reset(f);
    expect(store.remote.publicationOrigins.sourceFromSession(session.id, alice)?.route).toBe(route);
    expect(readOnlyRestoreToken(store, store.getSession(session.id)!, alice, 'epoch')).toBeUndefined();
  });

  test('keeps a legacy fence closed when its evidence is missing or corrupt', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-missing-'));
    tempDirs.push(dir);
    const { db, store, mainSession } = createFixture(path.join(dir, 'lobsterai.sqlite'));
    const evidence = path.join(dir, 'remote-restore-evidence');
    fs.mkdirSync(evidence);
    const file = path.join(evidence, namespace + '.sqlite');
    await db.backup(file);
    detachRemoteHistory(db, namespace, false);
    store.remote.put(RemoteHistoryRestore.NewTasksOnly, true);
    const loaded = store.getSession(mainSession.id)!;
    const token = readOnlyRestoreToken(store, loaded, alice, 'epoch')!;
    expect(token).toBeTruthy();
    fs.unlinkSync(file);
    expect(readOnlyRestoreToken(store, loaded, alice, 'epoch')).toBeUndefined();
    fs.writeFileSync(file, 'corrupt');
    expect(() => restoreReadOnlySession(store, loaded.id, token, alice, 'epoch')).toThrow();
    expect(store.remote.assertHistoryReader(loaded.id, alice)).toBe(true);
    expect(store.remote.sync(loaded.id)).toBeNull();
  });

  test('issues a restore token only for same-machine credential-reset read-only sessions and restores them in place for Plan A1 continuation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-history-'));
    tempDirs.push(dir);
    const { db, store, agent, session, mainSession } = createFixture(path.join(dir, 'lobsterai.sqlite'));
    const evidence = path.join(dir, 'remote-restore-evidence');
    fs.mkdirSync(evidence);
    await db.backup(path.join(evidence, namespace + '.sqlite'));
    // Simulate a legacy ExplicitReset before Plan A1: all sessions became restored_readonly with NewTasksOnly=true.
    detachRemoteHistory(db, '11111111-1111-4111-8111-111111111111', false);
    store.remote.put(RemoteHistoryRestore.NewTasksOnly, true);
    store.remote.put('databaseInstance', '22222222-2222-4222-8222-222222222222');
    store.remote.setOwnershipSigner((id, userId, scopeKey, opId) => `sig:${id}:${userId}:${scopeKey}:${opId}`);

    // Summary surfaces readOnlyHistory=true before restore.
    const beforeSummary = store.listSessions(50, 0, undefined, alice);
    expect(beforeSummary.find(item => item.id === session.id)?.readOnlyHistory).toBe(true);

    const loaded = store.getSession(session.id)!;
    store.remote.publicationOrigins.setRouteProvider(() => otherRoute);
    expect(readOnlyRestoreToken(store, loaded, alice, 'epoch-1')).toBeUndefined();
    store.remote.publicationOrigins.setRouteProvider(() => route);
    const token = readOnlyRestoreToken(store, loaded, alice, 'epoch-1');
    expect(token).toBeTruthy();

    // Foreign owner, logged out, wrong epoch, or invalid token are rejected.
    expect(readOnlyRestoreToken(store, loaded, bob, 'epoch-1')).toBeUndefined();
    expect(readOnlyRestoreToken(store, loaded, null, 'epoch-1')).toBeUndefined();
    expect(() => restoreReadOnlySession(store, session.id, token!, bob, 'epoch-1')).toThrow();
    expect(() => restoreReadOnlySession(store, session.id, token!, alice, 'epoch-2')).toThrow();
    expect(() => restoreReadOnlySession(store, session.id, 'bad-token', alice, 'epoch-1')).toThrow();

    // Restore original session and agent origins from the verified evidence.
    const restored = restoreReadOnlySession(store, session.id, token!, alice, 'epoch-1');
    expect(restored.id).toBe(session.id);
    expect(restored.claudeSessionId).toBe('dsh:session-long-project');
    expect(store.remote.assertHistoryReader(session.id, alice)).toBe(false);
    expect(() => store.remote.assertActor(session.id, alice)).not.toThrow();
    expect(store.remote.get(`ownershipProof:${session.id}`)).toBeTruthy();
    expect(store.remote.isLocalOnlyOwned(session.id, alice)).toBe(true);
    expect(store.remote.sync(session.id)).toBeNull();
    expect(readOnlyRestoreToken(store, restored, alice, 'epoch-1')).toBeUndefined();

    // The custom agent keeps its original route.
    const agentOrigin = db.prepare('SELECT route FROM remote_publication_origins WHERE kind=? AND local_id=?')
      .get(RemotePublicationKind.Agent, agent.id) as { route: string | null } | undefined;
    expect(agentOrigin?.route).toBe(route);

    // Other un-restored sessions remain read-only until explicitly restored.
    expect(store.remote.assertHistoryReader(mainSession.id, alice)).toBe(true);
    const afterSummary = store.listSessions(50, 0, undefined, alice);
    expect(afterSummary.find(item => item.id === session.id)?.readOnlyHistory).toBeUndefined();
    expect(afterSummary.find(item => item.id === mainSession.id)?.readOnlyHistory).toBe(true);

    // Plan A1: continuing the restored session with cloud sync enabled automatically enrolls it into remote_sync.
    const syncResult = ensureContinuedSessionCloudSync({ store }, session.id, alice);
    expect(syncResult.committedSessionIds).toContain(session.id);
    expect(store.remote.sync(session.id)).not.toBeNull();
    const sessionOrigin = db.prepare('SELECT route, owner_user_id, owner_scope_key FROM remote_publication_origins WHERE kind=? AND local_id=?')
      .get(RemotePublicationKind.Session, session.id) as { route: string | null; owner_user_id: string | null; owner_scope_key: string | null };
    expect(sessionOrigin).toEqual({ route, owner_user_id: alice.userId, owner_scope_key: alice.scopeKey });
  });

  test('never issues a restore token for cross-machine backup restores, startup history conflicts, or detached journals', () => {
    const { db, store, mainSession } = createFixture();
    // Cross-machine restore sets NamespaceKey with detachNativeSessions=true and never sets NewTasksOnly.
    detachRemoteHistory(db, '33333333-3333-4333-8333-333333333333', true);
    expect(readOnlyRestoreToken(store, store.getSession(mainSession.id)!, alice, 'epoch-1')).toBeUndefined();

    // Startup history conflict sets StartupHistoryRecovered=true alongside NewTasksOnly=true.
    store.remote.put(RemoteHistoryRestore.NewTasksOnly, true);
    store.remote.put(RemoteHistoryRestore.StartupHistoryRecovered, true);
    expect(readOnlyRestoreToken(store, store.getSession(mainSession.id)!, alice, 'epoch-1')).toBeUndefined();

    // Detached journal recorded in local_dsh_session_deletions also blocks restore.
    store.remote.remove(RemoteHistoryRestore.StartupHistoryRecovered);
    store.updateSession(mainSession.id, { claudeSessionId: 'dsh:session-detached-journal' });
    new LocalDshSessionDeletions(db).retainJournal('session-detached-journal', null);
    expect(readOnlyRestoreToken(store, store.getSession(mainSession.id)!, alice, 'epoch-1')).toBeUndefined();
  });
});
