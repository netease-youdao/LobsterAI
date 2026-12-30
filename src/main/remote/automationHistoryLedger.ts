import type Database from 'better-sqlite3';

import { TaskStatus } from '../../scheduledTask/constants';
import { HistoryKind } from '../../shared/remote/automationHistory';
import { payloadHash } from './canonical';
import { replaceCoreTrigger } from './remoteCoreTriggers';

export function historyTable(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

const EVICTION_CONTEXT_TABLE = 'automation_eviction_context';
const NOT_LOCAL_EVICTION_SQL = `COALESCE((SELECT active FROM ${EVICTION_CONTEXT_TABLE} WHERE id=1), 0)=0`;
const tombstone = `UPDATE automation_objects SET deleted=1,revision=revision+1,accepted=0,verified=0,
  retry_at=0,digest=NULL WHERE deleted=0 AND `;
export function installHistoryLedger(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS automation_grants(
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, selector TEXT NOT NULL, kind TEXT NOT NULL,
    ref TEXT NOT NULL, generation INTEGER NOT NULL DEFAULT 1, fenced INTEGER NOT NULL DEFAULT 1, since INTEGER, anonymous INTEGER NOT NULL,
    UNIQUE(scope,selector));
    CREATE INDEX IF NOT EXISTS automation_by_ref ON automation_grants(kind,ref,since);
    CREATE TABLE IF NOT EXISTS automation_history_claims(
      kind TEXT NOT NULL, local_id TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY(kind,local_id));
    CREATE TABLE IF NOT EXISTS automation_objects(
      id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, local_id TEXT NOT NULL, session_id TEXT, answer_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1, generation INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
      accepted INTEGER NOT NULL DEFAULT 0, verified INTEGER NOT NULL DEFAULT 0, digest TEXT, retry_at INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX IF NOT EXISTS automation_unique ON automation_objects(grant_id,local_id) WHERE deleted=0;
    CREATE INDEX IF NOT EXISTS automation_pending ON automation_objects(grant_id,verified,retry_at);
    CREATE INDEX IF NOT EXISTS automation_session ON automation_objects(session_id);
    CREATE INDEX IF NOT EXISTS automation_local ON automation_objects(local_id);
    CREATE INDEX IF NOT EXISTS automation_answer ON automation_objects(answer_id);
    CREATE TABLE IF NOT EXISTS im_history_turns(
      user_id TEXT PRIMARY KEY, answer_id TEXT NOT NULL, session_id TEXT NOT NULL, selector TEXT NOT NULL,
      question_length INTEGER NOT NULL, question_hash TEXT NOT NULL, text_ranges TEXT NOT NULL, group_chat INTEGER NOT NULL, started INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS im_history_route ON im_history_turns(selector,started);
    CREATE INDEX IF NOT EXISTS im_history_answer ON im_history_turns(answer_id);
    CREATE TABLE IF NOT EXISTS ${EVICTION_CONTEXT_TABLE}(id INTEGER PRIMARY KEY CHECK(id=1), active INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO ${EVICTION_CONTEXT_TABLE}(id, active) VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS automation_auto_sync(scope TEXT PRIMARY KEY, since INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS automation_auto_catchup(
      grant_id TEXT PRIMARY KEY, scope TEXT NOT NULL, generation INTEGER NOT NULL,
      from_ms INTEGER NOT NULL, through_ms INTEGER NOT NULL, before_at, before_id TEXT, retry_at INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS automation_catchup_scope ON automation_auto_catchup(scope,retry_at);
  `);
  // Store references, never copies of conversations. Triggers cover cascade, offline
  // deletion and the window between a successful HTTP write and its local receipt.
  // Local capacity eviction opts out via automation_eviction_context so verified
  // cloud copies remain readable on mobile.
  db.transaction(() => {
    if (historyTable(db, 'cowork_sessions')) {
      replaceCoreTrigger(db, `CREATE TRIGGER automation_session_deleted BEFORE DELETE ON cowork_sessions
        WHEN ${NOT_LOCAL_EVICTION_SQL} BEGIN
        ${tombstone}session_id=OLD.id;
      END;`);
    }
    if (historyTable(db, 'cowork_messages')) {
      replaceCoreTrigger(db, `CREATE TRIGGER automation_message_deleted BEFORE DELETE ON cowork_messages
        WHEN ${NOT_LOCAL_EVICTION_SQL} BEGIN
        ${tombstone}(local_id=OLD.id OR answer_id=OLD.id);
        DELETE FROM im_history_turns WHERE user_id=OLD.id OR answer_id=OLD.id;
      END;`);
    }
    if (historyTable(db, 'lobster_scheduled_task_runs')) {
      replaceCoreTrigger(db, `CREATE TRIGGER automation_run_deleted BEFORE DELETE ON lobster_scheduled_task_runs
        WHEN ${NOT_LOCAL_EVICTION_SQL} BEGIN
        ${tombstone}local_id=OLD.id;
      END;`);
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS automation_run_done AFTER UPDATE OF status ON lobster_scheduled_task_runs
          WHEN OLD.status='${TaskStatus.Running}' AND NEW.status<>'${TaskStatus.Running}' BEGIN
          INSERT OR IGNORE INTO automation_objects(id,grant_id,local_id,session_id,generation,priority)
            SELECT lower(hex(randomblob(16))),id,NEW.id,NEW.session_id,generation,1 FROM automation_grants
            WHERE kind='${HistoryKind.Scheduled}' AND ref=NEW.task_id AND since IS NOT NULL
            AND NEW.started_at>strftime('%Y-%m-%dT%H:%M:%fZ',since/1000.0,'unixepoch');
        END;
        CREATE TRIGGER IF NOT EXISTS automation_delivery_changed AFTER UPDATE OF delivery_status,delivery_error ON lobster_scheduled_task_runs
          WHEN OLD.status<>'${TaskStatus.Running}' AND (NEW.delivery_status IS NOT OLD.delivery_status
              OR NEW.delivery_error IS NOT OLD.delivery_error) BEGIN
          UPDATE automation_objects SET revision=revision+1,accepted=0,verified=0,retry_at=0,digest=NULL
            WHERE deleted=0 AND local_id=NEW.id AND EXISTS(SELECT 1 FROM automation_grants g
              WHERE g.id=grant_id AND g.generation=automation_objects.generation AND g.since IS NOT NULL);
        END;`);
    }
  })();
}

/** Runs local storage eviction without emitting cloud deletion tombstones. */
export function withAutomationLocalEviction<T>(db: Database.Database, fn: () => T): T {
  if (!historyTable(db, 'automation_objects')) return fn();
  installHistoryLedger(db);
  db.prepare(`UPDATE ${EVICTION_CONTEXT_TABLE} SET active = active + 1 WHERE id = 1`).run();
  try {
    return fn();
  } finally {
    db.prepare(`UPDATE ${EVICTION_CONTEXT_TABLE} SET active = MAX(0, active - 1) WHERE id = 1`).run();
  }
}

export function imSelector(db: Database.Database, sessionId: string, platform: string, chat: string, agent: string): string {
  const row = db.prepare('SELECT generation FROM im_session_origins WHERE session_id=?').get(sessionId) as { generation: number } | undefined;
  return payloadHash([HistoryKind.Im, sessionId, platform, chat, agent, row?.generation ?? null]);
}

interface TurnMessage { id: string; type: string; content: string; metadata?: Record<string, unknown> }
export function recordImHistoryTurn(db: Database.Database, route: {
  storedPlatform: string; storedChatId: string; agentId: string;
}, sessionId: string, group: boolean, started: number, parts: string[], fresh: TurnMessage[], textLengths: number[]): void {
  if (!db || !historyTable(db, 'im_session_origins')) return;
  // The visible group transcript has sender names prepended. Retain only offsets of
  // the original inputs, including multi-line text, never the prefixes or file rows.
  if (parts.length !== textLengths.length || parts.some((part, i) => !Number.isSafeInteger(textLengths[i])
    || textLengths[i] < 0 || textLengths[i] > part.length)) return;
  const question = parts.join('\n');
  let offset = 0;
  const ranges = parts.map((part, index) => {
    const end = offset + part.length;
    offset = end + 1;
    return [end - textLengths[index], end];
  });
  const users = fresh.filter(item => item.type === 'user');
  const answer = fresh.filter(item => item.type === 'assistant' && !item.metadata?.isThinking && item.content?.trim()).pop();
  if (users.length !== 1 || !answer || !users[0].content.startsWith(question)
    || fresh.indexOf(users[0]) >= fresh.indexOf(answer)) return;
  const user = users[0];
  const selector = imSelector(db, sessionId, route.storedPlatform, route.storedChatId, route.agentId);
  if (!historyTable(db, 'im_history_turns')) installHistoryLedger(db);
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO im_history_turns VALUES(?,?,?,?,?,?,?,?,?)')
      .run(user.id, answer.id, sessionId, selector, question.length, payloadHash(question), JSON.stringify(ranges), Number(group), started);
    if (!group) {
      db.prepare(`INSERT OR IGNORE INTO automation_objects(id,grant_id,local_id,session_id,answer_id,generation,priority)
        SELECT lower(hex(randomblob(16))),id,?,?,?,generation,1 FROM automation_grants
        WHERE selector=? AND kind=? AND since IS NOT NULL AND since<?`)
        .run(user.id, sessionId, answer.id, selector, HistoryKind.Im, started);
    }
  })();
}
