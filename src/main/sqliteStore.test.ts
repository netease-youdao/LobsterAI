import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test, vi } from 'vitest';

import {
  AgentAvatarSvg,
  AgentModelSelectionMode,
  AgentOwnerKind,
  AgentSource,
  DefaultAgentAvatarIcon,
  DefaultAgentProfile,
  encodeAgentAvatarIcon,
  SubagentCollaborationMode,
} from '../shared/agent';
import { CoworkSessionSource } from '../shared/cowork/constants';
import { OpenClawCronRunMetadataKey } from '../shared/cowork/openclawCronSessionKey';
import { DSH_SESSION_ID_PREFIX } from '../shared/dshEngine/hostConstants';
import { ModelThinkingLevel } from '../shared/providers/modelThinking';

vi.mock('electron', () => ({
  app: {
    getAppPath: () => process.cwd(),
    getPath: () => '/tmp',
  },
}));

import { CoworkSystemMessageKind } from '../common/coworkSystemMessages';
import { DB_FILENAME } from './appConstants';
import { CoworkStore } from './coworkStore';
import { buildExternalDshMessageId,DshExternalMessagePartKind } from './libs/agentEngine/dshExternalEventTranslator';
import { deriveForkToolUseId } from './libs/coworkForkToolUseIds';
import { LocalDshSessionBindingStore } from './libs/dsh/localDshSessionBindingStore';
import { LocalDshSessionDeletions } from './libs/dsh/localDshSessionDeletions';
import { EXTERNAL_SESSION_ORDER_REPAIR_KEY, FORK_TOOL_USE_ID_REPAIR_KEY, ORPHANED_DSH_RUNS_REPAIR_KEY, SqliteStore } from './sqliteStore';

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

const createTempUserDataPath = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-sqlite-store-'));
  tempDirs.push(dir);
  return dir;
};

const createLegacyDatabase = (userDataPath: string): void => {
  const db = new Database(path.join(userDataPath, DB_FILENAME));
  const now = Date.now();

  db.exec(`
    CREATE TABLE kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE cowork_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      identity TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      skill_ids TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'custom',
      preset_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  db.prepare('INSERT INTO cowork_config (key, value, updated_at) VALUES (?, ?, ?)')
    .run('workingDirectory', '/repo/legacy', now);
  db.prepare(
    `INSERT INTO agents (
      id, name, description, system_prompt, identity, model, icon, skill_ids,
      enabled, is_default, source, preset_id, created_at, updated_at
    ) VALUES (?, ?, '', '', '', '', '', '[]', 1, ?, 'custom', '', ?, ?)`,
  ).run('main', 'main', 1, now, now);
  db.prepare(
    `INSERT INTO agents (
      id, name, description, system_prompt, identity, model, icon, skill_ids,
      enabled, is_default, source, preset_id, created_at, updated_at
    ) VALUES (?, ?, '', '', '', '', '', '[]', 1, ?, 'custom', '', ?, ?)`,
  ).run('docs', 'Docs', 0, now, now);

  db.close();
};

test.each(['unbound', 'compaction-only', 'continued'] as const)(
  'repairs legacy DSH journal rediscovery without deleting native files or user messages (%s)',
  async (state) => {
    const dataPath = createTempUserDataPath();
    const sqlite = await SqliteStore.create(dataPath);
    const db = sqlite.getDatabase();
    const store = new CoworkStore(db);
    const bindings = new LocalDshSessionBindingStore(db);
    const deletions = new LocalDshSessionDeletions(db);
    try {
      const retiredDshId = 'retired-journal';
      const currentDshId = 'current-journal';
      const original = store.createSession('Existing work', dataPath);
      const historyId = buildExternalDshMessageId(retiredDshId, 6, DshExternalMessagePartKind.User);
      store.addMessage(original.id, { type: 'user', content: 'Retained conversation' }, 1000, { id: historyId });
      store.updateSession(original.id, { claudeSessionId: 'dsh:' + retiredDshId });
      expect(store.suppressLegacyDshReimport(retiredDshId, [historyId], null)).toBe(false);
      store.updateSession(original.id, { claudeSessionId: 'dsh:' + currentDshId });
      bindings.upsertBinding({ coworkSessionId: original.id, dshSessionId: currentDshId });

      let importedId: string | null = null;
      if (state !== 'unbound') {
        const imported = store.createSession('Old journal', dataPath, '', 'local', [], 'main', '', {
          source: CoworkSessionSource.DshExternal,
        });
        importedId = imported.id;
        store.updateSession(importedId, { claudeSessionId: 'dsh:' + retiredDshId });
        bindings.upsertBinding({ coworkSessionId: importedId, dshSessionId: retiredDshId });
        store.addMessage(importedId, { type: 'system', content: '', metadata: { kind: CoworkSystemMessageKind.ContextCompaction } });
        if (state === 'continued') store.addMessage(importedId, { type: 'user', content: 'Independent follow-up' });
      }

      expect(store.suppressLegacyDshReimport(retiredDshId, [historyId], importedId)).toBe(state !== 'continued');
      expect(deletions.has(retiredDshId)).toBe(state !== 'continued');
      expect(bindings.getByDshSessionId(retiredDshId)?.coworkSessionId).toBe(state === 'continued' ? importedId : undefined);
      expect(bindings.getByDshSessionId(currentDshId)?.coworkSessionId).toBe(original.id);
      expect(store.getMessage(original.id, historyId)?.content).toBe('Retained conversation');
      if (importedId) {
        if (state === 'continued') {
          expect(store.getSession(importedId)?.messages.at(-1)?.content).toBe('Independent follow-up');
        } else {
          expect(store.getSession(importedId)).toBeNull();
        }
      }
      const removeFiles = vi.fn();
      await deletions.cleanFiles(removeFiles);
      await bindings.cleanExcludedFiles(removeFiles);
      expect(bindings.listPendingFileCleanupSessionIds()).toEqual([]);
      expect(removeFiles).not.toHaveBeenCalled();
    } finally {
      sqlite.close();
    }
  },
);

test('cleans only orphaned native DSH runs and their cached messages on upgrade', async () => {
  const dataPath = createTempUserDataPath();
  const initial = await SqliteStore.create(dataPath);
  const db = initial.getDatabase();
  const store = new CoworkStore(db);
  const live = store.createSession('Live', dataPath, '', 'local', []);
  const independent = store.createSession('Kept', dataPath, '', 'local', []);
  store.addMessage(independent.id, { type: 'user', content: 'independent' });
  const add = db.prepare(`INSERT INTO subagent_runs
    (id, session_key, parent_session_id, child_cowork_session_id, created_at) VALUES (?, ?, ?, ?, 1)`);
  const orphan = DSH_SESSION_ID_PREFIX + 'orphan';
  const visible = DSH_SESSION_ID_PREFIX + 'visible';
  add.run(orphan, orphan, 'deleted', independent.id);
  add.run(visible, visible, live.id, null);
  add.run('legacy', 'agent:main:subagent:legacy', 'not-imported', null);
  db.exec(`INSERT INTO subagent_messages (id, run_id, type, content, created_at)
    SELECT id, id, 'user', 'saved', 1 FROM subagent_runs`);
  initial.delete(ORPHANED_DSH_RUNS_REPAIR_KEY);
  initial.close();

  const upgraded = await SqliteStore.create(dataPath);
  try {
    const repaired = upgraded.getDatabase();
    expect(repaired.prepare('SELECT id FROM subagent_runs ORDER BY id').pluck().all()).toEqual([visible, 'legacy']);
    expect(repaired.prepare('SELECT run_id FROM subagent_messages ORDER BY run_id').pluck().all()).toEqual([visible, 'legacy']);
    expect(new CoworkStore(repaired).getSession(independent.id)?.messages[0]?.content).toBe('independent');
    expect(upgraded.get(ORPHANED_DSH_RUNS_REPAIR_KEY)).toBe(true);
  } finally {
    upgraded.close();
  }
});

test('restores historical external session order once and preserves later conversations and pins', async () => {
  const dataPath = createTempUserDataPath();
  const initial = await SqliteStore.create(dataPath);
  const db = initial.getDatabase();
  const store = new CoworkStore(db);
  const create = (title: string, source: CoworkSessionSource, updatedAt?: number) =>
    store.createSession(title, dataPath, '', 'local', [], 'main', '', { source, updatedAt });

  const historical = create('Imported', CoworkSessionSource.DshExternal);
  store.addMessage(historical.id, { type: 'user', content: 'first' }, 1000);
  store.addMessage(historical.id, { type: 'user', content: 'second' }, 2000);
  store.addMessage(historical.id, { type: 'assistant', content: 'reply' }, 2100);
  store.updateSession(historical.id, { status: 'error' });
  store.setSessionPinned(historical.id, true);
  const pinOrder = store.getSession(historical.id)?.pinOrder;

  const continued = create('Continued', CoworkSessionSource.DshExternal);
  const later = continued.createdAt + 86_400_000;
  store.addMessage(continued.id, { type: 'user', content: 'follow-up' }, later);
  const desktop = create('Desktop', CoworkSessionSource.Desktop);
  store.addMessage(desktop.id, { type: 'user', content: 'old prompt' }, 1500);
  store.updateSession(desktop.id, { status: 'completed' });
  const desktopTime = store.getSession(desktop.id)?.updatedAt;
  const freshImport = create('New import', CoworkSessionSource.DshExternal, 3000);
  expect(store.getSession(freshImport.id)?.updatedAt).toBe(3000);
  initial.delete(EXTERNAL_SESSION_ORDER_REPAIR_KEY);
  initial.close();

  const upgraded = await SqliteStore.create(dataPath);
  const repaired = new CoworkStore(upgraded.getDatabase());
  expect(repaired.getSession(historical.id)).toMatchObject({
    updatedAt: 2000, status: 'error', pinned: true, pinOrder, totalMessages: 3,
  });
  expect(repaired.getSession(continued.id)?.updatedAt).toBe(later);
  expect(repaired.getSession(desktop.id)?.updatedAt).toBe(desktopTime);
  const byActivity = repaired.listSessions(10, 0, 'main', { pinnedFirst: false }).map(row => row.id);
  expect(byActivity).toEqual([continued.id, desktop.id, freshImport.id, historical.id]);
  expect(repaired.listSessions()[0]?.id).toBe(historical.id);
  expect(upgraded.get(EXTERNAL_SESSION_ORDER_REPAIR_KEY)).toBe('1');
  repaired.updateSession(historical.id, { status: 'running' });
  const liveTime = repaired.getSession(historical.id)?.updatedAt;
  expect(liveTime).toBeGreaterThan(2000);
  upgraded.close();

  const reopened = await SqliteStore.create(dataPath);
  expect(new CoworkStore(reopened.getDatabase()).getSession(historical.id)?.updatedAt).toBe(liveTime);
  reopened.close();
});

test('keeps startup available and retries a rolled-back external order repair', async () => {
  const dataPath = createTempUserDataPath();
  const initial = await SqliteStore.create(dataPath);
  const cowork = new CoworkStore(initial.getDatabase());
  const session = cowork.createSession('Imported', dataPath, '', 'local', [], 'main', '', {
    source: CoworkSessionSource.DshExternal,
  });
  cowork.addMessage(session.id, { type: 'user', content: 'history' }, 1000);
  cowork.updateSession(session.id, { status: 'error' });
  const previousTime = cowork.getSession(session.id)?.updatedAt;
  initial.delete(EXTERNAL_SESSION_ORDER_REPAIR_KEY);
  initial.getDatabase().exec(`
    CREATE TRIGGER fail_order_marker BEFORE INSERT ON kv
    WHEN NEW.key = '${EXTERNAL_SESSION_ORDER_REPAIR_KEY}'
    BEGIN SELECT RAISE(ABORT, 'interrupted repair'); END
  `);
  initial.close();

  const interrupted = await SqliteStore.create(dataPath);
  expect(interrupted.get(EXTERNAL_SESSION_ORDER_REPAIR_KEY)).toBeUndefined();
  expect(new CoworkStore(interrupted.getDatabase()).getSession(session.id)?.updatedAt).toBe(previousTime);
  interrupted.getDatabase().exec('DROP TRIGGER fail_order_marker');
  interrupted.close();

  const retried = await SqliteStore.create(dataPath);
  expect(retried.get(EXTERNAL_SESSION_ORDER_REPAIR_KEY)).toBe('1');
  expect(new CoworkStore(retried.getDatabase()).getSession(session.id)?.updatedAt).toBe(1000);
  retried.close();
});

test('model inheritance migration preserves legacy expert choices and survives a restart after opting in', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);
  const legacyDb = new Database(path.join(userDataPath, DB_FILENAME));
  legacyDb.prepare('UPDATE agents SET source = ?, preset_id = ?, model = ? WHERE id = ?')
    .run(AgentSource.Preset, 'legacy-expert', 'custom/user-choice', 'docs');
  legacyDb.close();

  const store = await SqliteStore.create(userDataPath);
  const coworkers = new CoworkStore(store.getDatabase());
  expect(coworkers.getAgent('docs')).toMatchObject({ model: 'custom/user-choice', modelSelectionMode: AgentModelSelectionMode.Explicit });
  coworkers.updateAgent('docs', { modelSelectionMode: AgentModelSelectionMode.Inherit, model: 'lobsterai-server/yd-fast', thinkingLevel: ModelThinkingLevel.High });
  store.close();

  const reopened = await SqliteStore.create(userDataPath);
  expect(new CoworkStore(reopened.getDatabase()).getAgent('docs')).toMatchObject({
    modelSelectionMode: AgentModelSelectionMode.Inherit, model: 'lobsterai-server/yd-fast', thinkingLevel: ModelThinkingLevel.High,
  });
  reopened.close();
});

test('backfills agent working directories from legacy cowork config only once', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const store = await SqliteStore.create(userDataPath);
  const db = store.getDatabase();
  const rows = db.prepare('SELECT id, working_directory FROM agents ORDER BY id')
    .all() as Array<{ id: string; working_directory: string }>;

  expect(rows).toEqual([
    { id: 'docs', working_directory: '/repo/legacy' },
    { id: 'main', working_directory: '/repo/legacy' },
  ]);

  db.prepare("UPDATE agents SET working_directory = '' WHERE id = 'docs'").run();
  store.close();

  const reopenedStore = await SqliteStore.create(userDataPath);
  const reopenedRows = reopenedStore.getDatabase()
    .prepare('SELECT id, working_directory FROM agents ORDER BY id')
    .all() as Array<{ id: string; working_directory: string }>;

  expect(reopenedRows).toEqual([
    { id: 'docs', working_directory: '' },
    { id: 'main', working_directory: '/repo/legacy' },
  ]);

  reopenedStore.close();
});

test('installs required thinking columns independently from best-effort legacy migrations', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const legacyDb = new Database(path.join(userDataPath, DB_FILENAME));
  const now = Date.now();
  legacyDb.exec(`
    ALTER TABLE agents ADD COLUMN WORKING_DIRECTORY TEXT NOT NULL DEFAULT '';
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      EXECUTION_MODE TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  legacyDb.prepare(
    `INSERT INTO cowork_sessions (
      id, title, status, cwd, created_at, updated_at
    ) VALUES ('legacy-session', 'Legacy Session', 'idle', '/repo/legacy', ?, ?)`,
  ).run(now, now);
  legacyDb.close();

  const store = await SqliteStore.create(userDataPath);
  const db = store.getDatabase();
  const session = db.prepare(
    "SELECT thinking_level FROM cowork_sessions WHERE id = 'legacy-session'",
  ).get() as { thinking_level: string };
  const agents = db.prepare(
    'SELECT id, thinking_level FROM agents ORDER BY id',
  ).all() as Array<{ id: string; thinking_level: string }>;

  expect(session.thinking_level).toBe('');
  expect(agents).toEqual([
    { id: 'docs', thinking_level: '' },
    { id: 'main', thinking_level: '' },
  ]);

  store.close();

  const reopenedStore = await SqliteStore.create(userDataPath);
  expect(
    reopenedStore.getDatabase().prepare(
      "SELECT thinking_level FROM cowork_sessions WHERE id = 'legacy-session'",
    ).get(),
  ).toEqual({ thinking_level: '' });
  reopenedStore.close();
});

test('adds nullable avatar ownership to legacy agents without classifying user data eagerly', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);
  const store = await SqliteStore.create(userDataPath);
  const rows = store.getDatabase().prepare('SELECT icon_customized FROM agents').all();
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every(row => (row as { icon_customized: number | null }).icon_customized === null)).toBe(true);
  store.close();
  const reopened = await SqliteStore.create(userDataPath);
  expect(reopened.getDatabase().prepare('SELECT icon_customized FROM agents').all()).toEqual(rows);
  reopened.close();
});

test('creates continuity capsule table during startup migration', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const store = await SqliteStore.create(userDataPath);
  const table = store.getDatabase()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cowork_session_capsules'")
    .get() as { name: string } | undefined;

  expect(table?.name).toBe('cowork_session_capsules');

  store.close();
});

test('upgrades legacy message ordering and creates an index-backed pagination path', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const legacyDb = new Database(path.join(userDataPath, DB_FILENAME));
  legacyDb.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL
    );
    INSERT INTO cowork_sessions (
      id, title, status, cwd, system_prompt, created_at, updated_at
    ) VALUES ('legacy-session', 'Legacy', 'idle', '/repo/legacy', '', 1, 1);
    INSERT INTO cowork_messages (
      id, session_id, type, content, metadata, created_at
    ) VALUES
      ('message-later', 'legacy-session', 'assistant', 'later', NULL, 20),
      ('message-earlier', 'legacy-session', 'user', 'earlier', NULL, 10);
  `);
  legacyDb.close();

  const store = await SqliteStore.create(userDataPath);
  const db = store.getDatabase();
  const orderedMessages = db.prepare(`
    SELECT id, sequence
    FROM cowork_messages
    WHERE session_id = ?
    ORDER BY COALESCE(sequence, created_at), created_at, ROWID
  `).all('legacy-session') as Array<{ id: string; sequence: number }>;
  const queryPlan = db.prepare(`
    EXPLAIN QUERY PLAN
    SELECT id
    FROM cowork_messages
    WHERE session_id = ?
      AND COALESCE(sequence, created_at) >= ?
      AND (
        COALESCE(sequence, created_at) > ?
        OR created_at > ?
        OR (created_at = ? AND ROWID > ?)
      )
    ORDER BY COALESCE(sequence, created_at), created_at, ROWID
    LIMIT ?
  `).all('legacy-session', 0, 0, 0, 0, 0, 50) as Array<{ detail: string }>;

  expect(orderedMessages).toEqual([
    { id: 'message-earlier', sequence: 1 },
    { id: 'message-later', sequence: 2 },
  ]);
  expect(queryPlan.some(row => row.detail.includes('idx_cowork_messages_session_order'))).toBe(true);
  expect(queryPlan.some(row => row.detail.includes('<expr>>?'))).toBe(true);
  expect(queryPlan.some(row => row.detail.includes('USE TEMP B-TREE FOR ORDER BY'))).toBe(false);

  store.close();
});

test('upgrades legacy default agent name during migration', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const store = await SqliteStore.create(userDataPath);
  const row = store.getDatabase()
    .prepare("SELECT name FROM agents WHERE id = 'main'")
    .get() as { name: string };

  expect(row.name).toBe(DefaultAgentProfile.Name);

  store.close();
});

test('migrates legacy agent icons to the default svg avatar', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const designedIcon = encodeAgentAvatarIcon({
    svg: AgentAvatarSvg.Code,
  });
  const db = new Database(path.join(userDataPath, DB_FILENAME));
  const now = Date.now();
  db.prepare("UPDATE agents SET icon = ? WHERE id = 'main'").run('legacy-icon');
  db.prepare(
    `INSERT INTO agents (
      id, name, description, system_prompt, identity, model, icon, skill_ids,
      enabled, is_default, source, preset_id, created_at, updated_at
    ) VALUES (?, ?, '', '', '', '', ?, '[]', 1, 0, 'custom', '', ?, ?)`,
  ).run('code', 'Code', designedIcon, now, now);
  db.prepare(
    `INSERT INTO agents (
      id, name, description, system_prompt, identity, model, icon, skill_ids,
      enabled, is_default, source, preset_id, created_at, updated_at
    ) VALUES (?, ?, '', '', '', '', ?, '[]', 1, 0, 'custom', '', ?, ?)`,
  ).run('legacy-designed', 'Legacy Designed', 'agent-avatar:blue:code', now, now);
  db.close();

  const store = await SqliteStore.create(userDataPath);
  const rows = store.getDatabase()
    .prepare('SELECT id, icon FROM agents ORDER BY id')
    .all() as Array<{ id: string; icon: string }>;

  expect(rows).toEqual([
    { id: 'code', icon: designedIcon },
    { id: 'docs', icon: DefaultAgentAvatarIcon },
    { id: 'legacy-designed', icon: DefaultAgentAvatarIcon },
    { id: 'main', icon: DefaultAgentAvatarIcon },
  ]);

  store.close();
});

test('adds agent model preference, pin, and sort columns during migration', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const store = await SqliteStore.create(userDataPath);
  const columns = store.getDatabase()
    .pragma('table_info(agents)') as Array<{ name: string }>;
  const columnNames = columns.map((column) => column.name);
  const rows = store.getDatabase()
    .prepare('SELECT id, thinking_level, pinned, pin_order, sort_order FROM agents ORDER BY id')
    .all() as Array<{
      id: string;
      thinking_level: string;
      pinned: number;
      pin_order: number | null;
      sort_order: number | null;
    }>;

  expect(columnNames).toContain('thinking_level');
  expect(columnNames).toContain('pinned');
  expect(columnNames).toContain('pin_order');
  expect(columnNames).toContain('sort_order');
  expect(rows).toEqual([
    { id: 'docs', thinking_level: '', pinned: 0, pin_order: null, sort_order: 2 },
    { id: 'main', thinking_level: '', pinned: 0, pin_order: null, sort_order: 1 },
  ]);

  store.close();
});

test('adds cowork fork columns during migration', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const legacyDb = new Database(path.join(userDataPath, DB_FILENAME));
  const now = Date.now();
  legacyDb.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      claude_session_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      model_override TEXT NOT NULL DEFAULT '',
      execution_mode TEXT,
      active_skill_ids TEXT,
      agent_id TEXT NOT NULL DEFAULT 'main',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  legacyDb.prepare(
    `INSERT INTO cowork_sessions (
      id, title, status, pinned, cwd, created_at, updated_at
    ) VALUES ('legacy-session', 'Legacy Session', 'idle', 0, '/repo/legacy', ?, ?)`,
  ).run(now, now);
  legacyDb.close();

  const store = await SqliteStore.create(userDataPath);
  const columns = store.getDatabase()
    .pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
  const columnNames = columns.map((column) => column.name);
  const row = store.getDatabase()
    .prepare(
      `SELECT parent_session_id, forked_from_message_id, forked_at, fork_mode,
              fork_workspace_path, fork_git_branch, fork_git_base_ref
       FROM cowork_sessions
       WHERE id = 'legacy-session'`,
    )
    .get() as {
      parent_session_id: string | null;
      forked_from_message_id: string | null;
      forked_at: number | null;
      fork_mode: string;
      fork_workspace_path: string | null;
      fork_git_branch: string | null;
      fork_git_base_ref: string | null;
    };

  expect(columnNames).toEqual(expect.arrayContaining([
    'parent_session_id',
    'forked_from_message_id',
    'forked_at',
    'fork_mode',
    'fork_workspace_path',
    'fork_git_branch',
    'fork_git_base_ref',
  ]));
  expect(row).toEqual({
    parent_session_id: null,
    forked_from_message_id: null,
    forked_at: null,
    fork_mode: 'none',
    fork_workspace_path: null,
    fork_git_branch: null,
    fork_git_base_ref: null,
  });

  store.close();
});

test('adds scheduled task ids and backfills existing cron sessions from message metadata', async () => {
  const userDataPath = createTempUserDataPath();
  createLegacyDatabase(userDataPath);

  const legacyDb = new Database(path.join(userDataPath, DB_FILENAME));
  const now = Date.now();
  legacyDb.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      claude_session_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      model_override TEXT NOT NULL DEFAULT '',
      execution_mode TEXT,
      active_skill_ids TEXT,
      agent_id TEXT NOT NULL DEFAULT 'main',
      parent_session_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  legacyDb.prepare(
    `INSERT INTO cowork_sessions (
      id, title, status, pinned, cwd, created_at, updated_at
    ) VALUES (?, ?, 'completed', 0, '/repo/legacy', ?, ?)`,
  ).run('legacy-cron-session', 'Renamed scheduled session', now, now);
  legacyDb.prepare(
    `INSERT INTO cowork_sessions (
      id, title, status, pinned, cwd, created_at, updated_at
    ) VALUES (?, ?, 'completed', 0, '/repo/legacy', ?, ?)`,
  ).run(
    'legacy-cron-session-newer',
    'Newer scheduled session',
    now + 3,
    now + 3,
  );
  legacyDb.prepare(
    `INSERT INTO cowork_sessions (
      id, title, status, pinned, cwd, parent_session_id, created_at, updated_at
    ) VALUES (?, ?, 'completed', 0, '/repo/legacy', ?, ?, ?)`,
  ).run(
    'legacy-cron-fork',
    'Forked scheduled session',
    'legacy-cron-session',
    now + 1,
    now + 1,
  );
  legacyDb.prepare(
    `INSERT INTO cowork_messages (
      id, session_id, type, content, metadata, created_at
    ) VALUES (?, ?, 'assistant', 'done', ?, ?)`,
  ).run(
    'legacy-cron-message',
    'legacy-cron-session',
    JSON.stringify({
      [OpenClawCronRunMetadataKey.SessionKey]: 'agent:main:cron:job-daily-summary:run:run-1',
    }),
    now,
  );
  legacyDb.prepare(
    `INSERT INTO cowork_messages (
      id, session_id, type, content, metadata, created_at
    ) VALUES (?, ?, 'assistant', 'newer done', ?, ?)`,
  ).run(
    'legacy-cron-newer-message',
    'legacy-cron-session-newer',
    JSON.stringify({
      [OpenClawCronRunMetadataKey.SessionKey]: 'agent:main:cron:job-daily-summary:run:run-2',
    }),
    now + 3,
  );
  legacyDb.prepare(
    `INSERT INTO cowork_messages (
      id, session_id, type, content, metadata, created_at
    ) VALUES (?, ?, 'assistant', 'malformed metadata', ?, ?)`,
  ).run(
    'legacy-cron-malformed-message',
    'legacy-cron-session',
    `{"${OpenClawCronRunMetadataKey.SessionKey}":`,
    now + 2,
  );
  legacyDb.prepare(
    `INSERT INTO cowork_messages (
      id, session_id, type, content, metadata, created_at
    ) VALUES (?, ?, 'assistant', 'forked done', ?, ?)`,
  ).run(
    'legacy-cron-fork-message',
    'legacy-cron-fork',
    JSON.stringify({
      [OpenClawCronRunMetadataKey.SessionKey]: 'agent:main:cron:job-daily-summary:run:run-1',
    }),
    now + 1,
  );
  legacyDb.close();

  const store = await SqliteStore.create(userDataPath);
  const columns = store.getDatabase()
    .pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
  const rows = store.getDatabase()
    .prepare('SELECT id, scheduled_task_id FROM cowork_sessions ORDER BY id')
    .all() as Array<{ id: string; scheduled_task_id: string | null }>;

  expect(columns.map(column => column.name)).toContain('scheduled_task_id');
  expect(rows).toEqual([
    { id: 'legacy-cron-fork', scheduled_task_id: null },
    { id: 'legacy-cron-session', scheduled_task_id: 'job-daily-summary' },
    { id: 'legacy-cron-session-newer', scheduled_task_id: 'job-daily-summary' },
  ]);
  expect(new CoworkStore(store.getDatabase()).getSessionIdByScheduledTaskId(
    'job-daily-summary',
    'main',
  )).toBe('legacy-cron-session-newer');

  store.close();

  const reopenedStore = await SqliteStore.create(userDataPath);
  const reopenedRows = reopenedStore.getDatabase()
    .prepare('SELECT id, scheduled_task_id FROM cowork_sessions ORDER BY id')
    .all() as Array<{ id: string; scheduled_task_id: string | null }>;
  expect(reopenedRows).toEqual(rows);
  expect(new CoworkStore(reopenedStore.getDatabase()).getSessionIdByScheduledTaskId(
    'job-daily-summary',
    'main',
  )).toBe('legacy-cron-session-newer');
  reopenedStore.close();
});


test('committed authentication fences precede optional observers and cannot be skipped by a broken observer', async () => {
  const store = await SqliteStore.create(createTempUserDataPath());
  try {
    const events: string[] = [];
    store.onDidChange('auth_tokens', () => { events.push('optional-failed'); throw new Error('optional'); });
    store.onCriticalChange('auth_tokens', () => { events.push('fenced'); });
    store.onDidChange('auth_tokens', () => { events.push('optional-next'); });
    expect(() => store.set('auth_tokens', { test: true })).not.toThrow();
    expect(events).toEqual(['fenced', 'optional-failed', 'optional-next']);
    store.onCriticalChange('auth_tokens', () => { throw new Error('security failure'); });
    expect(() => store.delete('auth_tokens')).toThrow('security failure');
  } finally { store.close(); }
  });

test('kv change listeners keep receiving previous values for the keys they watch', async () => {
  const store = await SqliteStore.create(createTempUserDataPath());
  const changes: Array<[unknown, unknown]> = [];
  const unsubscribe = store.onDidChange<number>('watched', (newValue, oldValue) => changes.push([newValue, oldValue]));

  store.set('watched', 1);
  store.set('watched', 2);
  store.set('unwatched', 3);
  store.delete('watched');
  expect(changes).toEqual([[1, undefined], [2, 1], [undefined, 2]]);
  expect(store.get('unwatched')).toBe(3);

  unsubscribe();
  unsubscribe();
  const second = store.onDidChange<number>('watched', (newValue, oldValue) => changes.push([newValue, oldValue]));
  store.set('watched', 4);
  expect(changes.at(-1)).toEqual([4, undefined]);
  second();
  store.set('watched', 5);
  expect(changes).toHaveLength(4);
  store.close();
});

test('kv delete of an unwatched key removes the value', async () => {
  const store = await SqliteStore.create(createTempUserDataPath());
  store.set('media.intentBody.v1:key', 'body');
  store.delete('media.intentBody.v1:key');
  expect(store.get('media.intentBody.v1:key')).toBeUndefined();
  store.close();
});


test('startup migrations update owned Agent layout and projections without changing ownership', async () => {
  const userDataPath = createTempUserDataPath();
  const store = await SqliteStore.create(userDataPath);
  const db = store.getDatabase();
  const cowork = new CoworkStore(db);
  const owner = { userId: 'migration-owner', scopeKey: 'personal' };
  const agent = cowork.createAgent({ name: 'Owned' }, owner);
  const quarantined = cowork.createAgent({ name: 'Quarantined' }, owner);
  cowork.agentOwnership.transaction(() => {
    db.prepare("UPDATE agents SET pinned=1,pin_order=NULL,sort_order=NULL,icon='legacy-icon',working_directory='' WHERE id=?").run(agent.id);
    db.prepare("UPDATE agents SET icon='legacy-icon' WHERE id=?").run(quarantined.id);
  });
  db.prepare("UPDATE agent_ownership SET owner_kind='quarantined' WHERE agent_id=?").run(quarantined.id);
  db.prepare("INSERT OR REPLACE INTO cowork_config(key,value,updated_at) VALUES('workingDirectory','/migration/workspace',1)").run();
  store.delete('agents.workingDirectoryBackfill.v1.completed');
  store.close();

  const reopened = await SqliteStore.create(userDataPath);
  try {
    const next = new CoworkStore(reopened.getDatabase());
    expect(next.getVisibleAgent(agent.id, owner)).toMatchObject({
      icon: DefaultAgentAvatarIcon, workingDirectory: '/migration/workspace', pinned: true,
    });
    const layout = reopened.getDatabase().prepare('SELECT sort_order,pin_order FROM agents WHERE id=?').get(agent.id) as {
      sort_order: number | null; pin_order: number | null;
    };
    expect(layout.sort_order).not.toBeNull();
    expect(layout.pin_order).not.toBeNull();
    expect(next.agentOwnership.get(agent.id)).toMatchObject({ ownerKind: AgentOwnerKind.Owned, owner });
    expect(next.agentOwnership.get(quarantined.id)?.ownerKind).toBe(AgentOwnerKind.Quarantined);
    expect(reopened.getDatabase().prepare('SELECT trusted FROM agent_write_context WHERE id=1').get()).toEqual({ trusted: 0 });
    expect(() => reopened.getDatabase().prepare("UPDATE agents SET name='External' WHERE id=?").run(agent.id)).toThrow();
  } finally { reopened.close(); }
});

test('restores tool call ids on forked messages once at startup', async () => {
  const userDataPath = createTempUserDataPath();
  const store = await SqliteStore.create(userDataPath);
  const db = store.getDatabase();
  const insertSession = db.prepare(`
    INSERT INTO cowork_sessions (id, title, cwd, parent_session_id, forked_at, created_at, updated_at)
    VALUES (?, 'session', '/repo', ?, ?, ?, ?)
  `);
  const insertMessage = db.prepare(`
    INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
    VALUES (?, ?, ?, '', ?, ?, ?)
  `);
  insertSession.run('source', null, null, 1000, 1000);
  insertMessage.run('src-use', 'source', 'tool_use', JSON.stringify({ toolUseId: 'call-1' }), 2000, 2);
  insertMessage.run('src-result', 'source', 'tool_result', JSON.stringify({ toolUseId: 'call-1' }), 2001, 3);
  insertSession.run('fork', 'source', 5000, 5000, 5000);
  insertMessage.run('fork-use', 'fork', 'tool_use', JSON.stringify({ toolName: 'write' }), 2000, 2);
  insertMessage.run('fork-result', 'fork', 'tool_result', JSON.stringify({ toolResult: 'ok' }), 2001, 3);
  store.delete(FORK_TOOL_USE_ID_REPAIR_KEY);
  store.close();

  const getToolUseIds = (database: Database.Database) => (
    database.prepare(`
      SELECT id, json_extract(metadata, '$.toolUseId') AS tool_use_id
      FROM cowork_messages WHERE session_id = 'fork' ORDER BY sequence
    `).all() as Array<{ id: string; tool_use_id: string | null }>
  );

  const reopenedStore = await SqliteStore.create(userDataPath);
  const repaired = getToolUseIds(reopenedStore.getDatabase());
  expect(repaired.map(row => row.tool_use_id)).toEqual([
    deriveForkToolUseId('fork', 'call-1'),
    deriveForkToolUseId('fork', 'call-1'),
  ]);
  expect(reopenedStore.get(FORK_TOOL_USE_ID_REPAIR_KEY)).toBe('1');

  reopenedStore.getDatabase()
    .prepare("UPDATE cowork_messages SET metadata = '{}' WHERE id = 'fork-use'")
    .run();
  reopenedStore.close();

  const thirdStore = await SqliteStore.create(userDataPath);
  expect(getToolUseIds(thirdStore.getDatabase())[0].tool_use_id).toBeNull();
  thirdStore.close();
});

test('migrates legacy agents to all collaboration mode unless an explicit allowlist exists', async () => {
  const userDataPath = createTempUserDataPath();
  const db = new Database(path.join(userDataPath, DB_FILENAME));
  const now = Date.now();
  db.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      identity TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      skill_ids TEXT NOT NULL DEFAULT '[]',
      subagent_allow_agent_ids TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      is_default INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'custom',
      preset_id TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  const insert = db.prepare(`
    INSERT INTO agents (
      id, name, description, system_prompt, identity, model, icon, skill_ids,
      subagent_allow_agent_ids, enabled, is_default, source, preset_id, created_at, updated_at
    ) VALUES (?, ?, '', '', '', '', '', '[]', ?, 1, ?, 'custom', '', ?, ?)
  `);
  insert.run('main', '主 Agent', '[]', 1, now, now);
  insert.run('translator', '翻译专家', '["translator"]', 0, now, now);
  insert.run('curated', '精选调度', '["blog-publisher"]', 0, now, now);
  db.close();

  const migrated = await SqliteStore.create(userDataPath);
  const coworkStore = new CoworkStore(migrated.getDatabase());
  expect(coworkStore.getAgent('main')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.All);
  expect(coworkStore.getAgent('translator')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.All);
  expect(coworkStore.getAgent('curated')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.Allowlist);
  expect(coworkStore.getAgent('curated')?.subagentAllowAgentIds).toEqual(['blog-publisher']);

  // Verify durable subagent agent bindings table was also created.
  const bindingsTable = migrated.getDatabase()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'dsh_subagent_agent_bindings'")
    .get() as { name: string } | undefined;
  expect(bindingsTable?.name).toBe('dsh_subagent_agent_bindings');
  migrated.close();
});

test('restores legacy selections after a downgrade and preserves explicit DSH modes', async () => {
  const userDataPath = createTempUserDataPath();
  const beforeFix = await SqliteStore.create(userDataPath);
  const agents = new CoworkStore(beforeFix.getDatabase());
  agents.createAgent({ id: 'owner', name: 'Owner' });
  agents.createAgent({ id: 'keep-all', name: 'Keep all', subagentAllowAgentIds: ['writer', 'reviewer'] });
  beforeFix.getDatabase().exec('ALTER TABLE agents DROP COLUMN subagent_allow_agent_ids_snapshot');
  beforeFix.close();

  const firstDsh = await SqliteStore.create(userDataPath);
  const firstAgents = new CoworkStore(firstDsh.getDatabase());
  expect(firstAgents.getAgent('keep-all')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.All);
  firstAgents.createAgent({
    id: 'keep-disabled',
    name: 'Keep disabled',
    subagentCollaborationMode: SubagentCollaborationMode.Disabled,
    subagentAllowAgentIds: ['writer'],
  });
  firstAgents.createAgent({ id: 'modern-write', name: 'Modern write' });
  firstAgents.updateAgent('modern-write', {
    subagentCollaborationMode: SubagentCollaborationMode.All,
    subagentAllowAgentIds: ['reviewer'],
  });
  firstAgents.createAgent({ id: 'self-only', name: 'Self only' });
  firstDsh.close();

  const legacy = new Database(path.join(userDataPath, DB_FILENAME));
  const saveLegacySelection = legacy.prepare('UPDATE agents SET subagent_allow_agent_ids = ? WHERE id = ?');
  saveLegacySelection.run('["writer"]', 'owner');
  saveLegacySelection.run('["reviewer", "writer"]', 'keep-all');
  saveLegacySelection.run('["reviewer"]', 'keep-disabled');
  saveLegacySelection.run('["self-only", " "]', 'self-only');
  legacy.prepare(`
    INSERT INTO agents (id, name, subagent_allow_agent_ids, created_at, updated_at)
    VALUES ('legacy-created', 'Legacy created', '["reviewer"]', 1, 1)
  `).run();
  legacy.close();

  const upgraded = await SqliteStore.create(userDataPath);
  const upgradedAgents = new CoworkStore(upgraded.getDatabase());
  expect(upgradedAgents.getAgent('owner')).toMatchObject({
    subagentCollaborationMode: SubagentCollaborationMode.Allowlist,
    subagentAllowAgentIds: ['writer'],
  });
  expect(upgradedAgents.getAgent('legacy-created')).toMatchObject({
    subagentCollaborationMode: SubagentCollaborationMode.Allowlist,
    subagentAllowAgentIds: ['reviewer'],
  });
  expect(upgradedAgents.getAgent('keep-all')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.All);
  expect(upgradedAgents.getAgent('keep-disabled')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.Disabled);
  expect(upgradedAgents.getAgent('modern-write')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.All);
  expect(upgradedAgents.getAgent('self-only')?.subagentCollaborationMode).toBe(SubagentCollaborationMode.All);
  upgradedAgents.updateAgent('owner', { subagentCollaborationMode: SubagentCollaborationMode.All });
  upgraded.close();

  const reopened = await SqliteStore.create(userDataPath);
  expect(new CoworkStore(reopened.getDatabase()).getAgent('owner')).toMatchObject({
    subagentCollaborationMode: SubagentCollaborationMode.All,
    subagentAllowAgentIds: ['writer'],
  });
  reopened.close();
});

test('adds required cowork_sessions.permission_preset column to legacy databases on open', async () => {
  const userDataPath = createTempUserDataPath();
  const legacyDb = new Database(path.join(userDataPath, DB_FILENAME));
  const now = Date.now();
  legacyDb.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      claude_session_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      execution_mode TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  legacyDb
    .prepare(
      "INSERT INTO cowork_sessions (id, title, cwd, execution_mode, created_at, updated_at) VALUES ('legacy-1', 'Legacy', '/tmp', 'auto', ?, ?)",
    )
    .run(now, now);
  legacyDb.close();

  const migrated = await SqliteStore.create(userDataPath);
  const cols = migrated.getDatabase().pragma('table_info(cowork_sessions)') as Array<{ name: string }>;
  expect(cols.map((c) => c.name)).toContain('permission_preset');

  const coworkStore = new CoworkStore(migrated.getDatabase());
  expect(coworkStore.getSession('legacy-1')?.permissionPreset).toBeNull();
  coworkStore.updateSession('legacy-1', { permissionPreset: 'read-only' });
  expect(coworkStore.getSession('legacy-1')?.permissionPreset).toBe('read-only');
  migrated.close();
});

test('quarantines a corrupted database file and reinitializes a usable store on startup', async () => {
  const userDataPath = createTempUserDataPath();
  const dbPath = path.join(userDataPath, DB_FILENAME);
  fs.writeFileSync(dbPath, 'not-a-valid-sqlite-database', 'utf8');
  fs.writeFileSync(`${dbPath}-wal`, 'stale-wal', 'utf8');
  fs.writeFileSync(`${dbPath}-shm`, 'stale-shm', 'utf8');

  const store = await SqliteStore.create(userDataPath);
  try {
    store.set('recovered', true);
    expect(store.get<boolean>('recovered')).toBe(true);

    const quarantineRoot = path.join(userDataPath, 'backups', 'sqlite', 'quarantine');
    const entries = fs.readdirSync(quarantineRoot);
    expect(entries).toHaveLength(1);
    const quarantinedDir = path.join(quarantineRoot, entries[0]);
    expect(fs.readFileSync(path.join(quarantinedDir, DB_FILENAME), 'utf8')).toBe('not-a-valid-sqlite-database');
    expect(store.getDatabase().prepare('PRAGMA quick_check').pluck().get()).toBe('ok');
    expect(store.getDatabase().pragma('journal_mode', { simple: true })).toBe('wal');
  } finally {
    store.close();
  }
});

test('account observers see one committed identity and no rolled-back token', async () => {
  const store = await SqliteStore.create(createTempUserDataPath());
  const events: unknown[] = [];
  try {
    store.onCriticalChange('auth_tokens', () => events.push([store.get('auth_tokens'), store.get('auth_user')]));
    store.transactionWithChanges(() => {
      store.set('auth_tokens', 'first');
      store.set('auth_user', 'owner-a');
    });
    expect(() => store.transactionWithChanges(() => {
      store.set('auth_tokens', 'second');
      throw new Error('scope unavailable');
    })).toThrow('scope unavailable');
    expect(events).toEqual([['first', 'owner-a']]);
    expect(store.get('auth_tokens')).toBe('first');
  } finally { store.close(); }
});
