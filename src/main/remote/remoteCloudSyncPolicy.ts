import type Database from 'better-sqlite3';

import { stateIdentitySql } from './remoteDisplayHealthAdmission';

export const AUTOMATION_OWNERSHIP_SOURCE = 'bound_automation';
// A replacement for a restored claim belongs to one IM conversation only.
// Keep it local even if its mapping is subsequently removed or reassigned.
export const RESTORED_IM_CLAIM_SOURCE = 'restored_im_claim';

export function isCloudSyncExcludedOwnershipSource(source: string | null | undefined): boolean {
  return source === AUTOMATION_OWNERSHIP_SOURCE || source === RESTORED_IM_CLAIM_SOURCE;
}

// Route deletion or reassignment must never make a previously mapped chat eligible
// for ordinary session upload. The marker is deliberately independent of grants.
export function preserveImOrigins(db: Database.Database): void {
  if (!tableHasColumn(db, 'im_session_mappings', 'cowork_session_id')) return;
  const routing = ['platform', 'agent_id', 'im_conversation_id'].filter(name => tableHasColumn(db, 'im_session_mappings', name));
  db.transaction(() => {
    const installed = db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='im_origin_insert'").get();
    db.exec(`CREATE TABLE IF NOT EXISTS im_session_origins (
        session_id TEXT PRIMARY KEY, generation INTEGER NOT NULL DEFAULT 1
      );
      ${installed ? '' : `INSERT OR IGNORE INTO im_session_origins(session_id)
        SELECT DISTINCT cowork_session_id FROM im_session_mappings WHERE cowork_session_id IS NOT NULL;`}
      CREATE TRIGGER IF NOT EXISTS im_origin_insert AFTER INSERT ON im_session_mappings BEGIN
        INSERT INTO im_session_origins(session_id) VALUES(NEW.cowork_session_id)
          ON CONFLICT(session_id) DO UPDATE SET generation=generation+1;
      END;
      CREATE TRIGGER IF NOT EXISTS im_origin_move BEFORE UPDATE OF cowork_session_id ON im_session_mappings
        WHEN OLD.cowork_session_id<>NEW.cowork_session_id BEGIN
        UPDATE im_session_origins SET generation=generation+1 WHERE session_id=OLD.cowork_session_id;
        INSERT INTO im_session_origins(session_id) VALUES(NEW.cowork_session_id)
          ON CONFLICT(session_id) DO UPDATE SET generation=generation+1;
      END;
      ${routing.length ? `CREATE TRIGGER IF NOT EXISTS im_origin_rekey BEFORE UPDATE OF ${routing.join(',')} ON im_session_mappings
        WHEN OLD.cowork_session_id=NEW.cowork_session_id AND (${routing.map(key => 'OLD.' + key + ' IS NOT NEW.' + key).join(' OR ')}) BEGIN
        UPDATE im_session_origins SET generation=generation+1 WHERE session_id=OLD.cowork_session_id;
      END;` : ''}
      CREATE TRIGGER IF NOT EXISTS im_origin_delete BEFORE DELETE ON im_session_mappings BEGIN
        UPDATE im_session_origins SET generation=generation+1 WHERE session_id=OLD.cowork_session_id;
      END;`);
  })();
}

interface PolicySchemaCache {
  originStmt: Database.Statement | null;
  schemaVersionStmt: Database.Statement;
  version: number;
  hasScheduledTaskColumn: boolean;
  hasImMappingsTable: boolean;
  hasOwnershipSourceColumn: boolean;
  hasRemoteStateTable: boolean;
  hasCoworkSessionsTable: boolean;
  scheduledTaskStmt: Database.Statement | null;
  imMappingStmt: Database.Statement | null;
  ownershipSourceStmt: Database.Statement | null;
  executionSourceStmt: Database.Statement | null;
  localGcDeletedStmt: Database.Statement | null;
  coworkSessionExistsStmt: Database.Statement | null;
}

const policyCacheByDb = new WeakMap<Database.Database, PolicySchemaCache>();

function tableExists(db: Database.Database, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function tableHasColumn(db: Database.Database, table: string, column: string): boolean {
  if (!tableExists(db, table)) return false;
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some(field => field.name === column);
}

function buildPolicySchemaCache(db: Database.Database, schemaVersionStmt: Database.Statement, version: number): PolicySchemaCache {
  const hasCoworkSessionsTable = tableExists(db, 'cowork_sessions');
  const hasScheduledTaskColumn = hasCoworkSessionsTable && tableHasColumn(db, 'cowork_sessions', 'scheduled_task_id');
  const hasImMappingsTable = tableExists(db, 'im_session_mappings');
  const hasOwnershipSourceColumn = tableHasColumn(db, 'cowork_session_ownership', 'source');
  const hasRemoteStateTable = tableExists(db, 'remote_state');
  return {
    schemaVersionStmt,
    version,
    originStmt: tableExists(db, 'im_session_origins') ? db.prepare('SELECT 1 FROM im_session_origins WHERE session_id=?') : null,
    hasScheduledTaskColumn,
    hasImMappingsTable,
    hasOwnershipSourceColumn,
    hasRemoteStateTable,
    hasCoworkSessionsTable,
    scheduledTaskStmt: hasScheduledTaskColumn ? db.prepare('SELECT scheduled_task_id FROM cowork_sessions WHERE id=?') : null,
    imMappingStmt: hasImMappingsTable ? db.prepare('SELECT 1 FROM im_session_mappings WHERE cowork_session_id=? LIMIT 1') : null,
    ownershipSourceStmt: hasOwnershipSourceColumn ? db.prepare('SELECT source FROM cowork_session_ownership WHERE session_id=?') : null,
    executionSourceStmt: hasRemoteStateTable ? db.prepare('SELECT 1 FROM remote_state WHERE key=?') : null,
    localGcDeletedStmt: hasRemoteStateTable ? db.prepare('SELECT 1 FROM remote_state WHERE key=?') : null,
    coworkSessionExistsStmt: hasCoworkSessionsTable ? db.prepare('SELECT 1 FROM cowork_sessions WHERE id=?') : null,
  };
}

function getPolicySchemaCache(db: Database.Database): PolicySchemaCache {
  let saved = policyCacheByDb.get(db);
  if (!saved) {
    const schemaVersionStmt = db.prepare('PRAGMA schema_version');
    const version = (schemaVersionStmt.get() as { schema_version: number }).schema_version;
    saved = buildPolicySchemaCache(db, schemaVersionStmt, version);
    policyCacheByDb.set(db, saved);
    return saved;
  }
  const currentVersion = (saved.schemaVersionStmt.get() as { schema_version: number }).schema_version;
  if (currentVersion !== saved.version) {
    saved = buildPolicySchemaCache(db, saved.schemaVersionStmt, currentVersion);
    policyCacheByDb.set(db, saved);
  }
  return saved;
}

/**
 * Returns a SQL boolean expression that evaluates to true when the session identified by
 * `sessionIdExpr` is excluded from cloud sync (scheduled tasks and IM bot conversations).
 * Probes table/column presence so minimal unit-test schemas degrade cleanly.
 */
export function cloudSyncExcludedSessionSql(db: Database.Database, sessionIdExpr: string): string {
  const cache = getPolicySchemaCache(db);
  const clauses: string[] = [];
  if (cache.hasScheduledTaskColumn) {
    clauses.push(`EXISTS(SELECT 1 FROM cowork_sessions cs_excl WHERE cs_excl.id=${sessionIdExpr} AND cs_excl.scheduled_task_id IS NOT NULL AND TRIM(cs_excl.scheduled_task_id)<>'')`);
  }
  if (cache.originStmt) {
    clauses.push(`EXISTS(SELECT 1 FROM im_session_origins io WHERE io.session_id=${sessionIdExpr})`);
  }
  if (cache.hasImMappingsTable) {
    clauses.push(`EXISTS(SELECT 1 FROM im_session_mappings im_excl WHERE im_excl.cowork_session_id=${sessionIdExpr})`);
  }
  if (cache.hasOwnershipSourceColumn) {
    clauses.push(`EXISTS(SELECT 1 FROM cowork_session_ownership own_excl WHERE own_excl.session_id=${sessionIdExpr} AND own_excl.source IN ('${AUTOMATION_OWNERSHIP_SOURCE}','${RESTORED_IM_CLAIM_SOURCE}'))`);
  }
  if (cache.hasRemoteStateTable) {
    clauses.push(`EXISTS(SELECT 1 FROM remote_state st_excl WHERE st_excl.key='executionSource:'||${sessionIdExpr})`);
  }
  return clauses.length ? `(${clauses.join(' OR ')})` : '0';
}

/**
 * SQL equivalent of `shouldSuppressRemoteUpload(db, sessionId)`: true when a session is excluded
 * from cloud sync AND does not have a pending local deletion tombstone to reconcile remotely.
 */
export function cloudSyncUploadSuppressedSessionSql(db: Database.Database, sessionIdExpr: string): string {
  const excludedSql = cloudSyncExcludedSessionSql(db, sessionIdExpr);
  if (excludedSql === '0') return '0';
  const cache = getPolicySchemaCache(db);
  const pendingDeletionClauses: string[] = [];
  if (cache.hasRemoteStateTable) {
    pendingDeletionClauses.push(`EXISTS(SELECT 1 FROM remote_state del_excl WHERE del_excl.key='localGcDeleted:'||${sessionIdExpr})`);
  }
  if (cache.hasCoworkSessionsTable) {
    pendingDeletionClauses.push(`NOT EXISTS(SELECT 1 FROM cowork_sessions cs_del_excl WHERE cs_del_excl.id=${sessionIdExpr})`);
  }
  if (!pendingDeletionClauses.length) return excludedSql;
  return `(${excludedSql} AND NOT (${pendingDeletionClauses.join(' OR ')}))`;
}

export function isCloudSyncExcludedSession(db: Database.Database, sessionId: string): boolean {
  if (!sessionId) return false;
  const cache = getPolicySchemaCache(db);
  if (cache.scheduledTaskStmt) {
    const row = cache.scheduledTaskStmt.get(sessionId) as { scheduled_task_id: string | null } | undefined;
    if (row?.scheduled_task_id && row.scheduled_task_id.trim().length > 0) return true;
  }
  if (cache.originStmt?.get(sessionId)) return true;
  if (cache.imMappingStmt) {
    if (cache.imMappingStmt.get(sessionId)) return true;
  }
  if (cache.ownershipSourceStmt) {
    const row = cache.ownershipSourceStmt.get(sessionId) as { source: string } | undefined;
    if (row && isCloudSyncExcludedOwnershipSource(row.source)) return true;
  }
  if (cache.executionSourceStmt) {
    if (cache.executionSourceStmt.get(`executionSource:${sessionId}`)) return true;
  }
  return false;
}

/** True when a local session deletion still needs to reconcile with the remote service. */
export function hasPendingLocalDeletion(db: Database.Database, sessionId: string): boolean {
  const cache = getPolicySchemaCache(db);
  if (cache.localGcDeletedStmt && cache.localGcDeletedStmt.get(`localGcDeleted:${sessionId}`)) {
    return true;
  }
  if (cache.coworkSessionExistsStmt && !cache.coworkSessionExistsStmt.get(sessionId)) {
    return true;
  }
  return false;
}

/**
 * Published legacy IM / scheduled sessions must stop pushing new content while preserving
 * deletion tombstone sync so deleting them on desktop still cleans up remote copies.
 */
export function shouldSuppressRemoteUpload(db: Database.Database, sessionId: string): boolean {
  return isCloudSyncExcludedSession(db, sessionId) && !hasPendingLocalDeletion(db, sessionId);
}

const PRISTINE_TRANSPORT_TABLES: ReadonlyArray<readonly [string, string]> = [
  ['remote_sync', 'local_id'],
  ['remote_dirty', 'session_id'],
  ['remote_content_dirty', 'session_id'],
  ['remote_projection', 'session_id'],
  ['remote_projection_failures', 'session_id'],
  ['remote_projection_publications', 'session_id'],
  ['remote_outbox', 'session_id'],
  ['remote_object_state', 'session_id'],
  ['remote_reply_contents', 'session_id'],
  ['remote_reply_chunks', 'session_id'],
];

/**
 * Safely unlinks legacy pristine (never-published) IM and scheduled-task rows from remote
 * transport tables while keeping local sessions, messages, ownership, and publication origins intact.
 */
export function prunePristineExcludedRemoteSyncRows(db: Database.Database): number {
  if (!tableExists(db, 'remote_sync')) return 0;
  const excludedSql = cloudSyncExcludedSessionSql(db, 's.local_id');
  if (excludedSql === '0') return 0;
  const hasEvidence = tableExists(db, 'remote_sync_admission_evidence');
  const hasJobs = tableExists(db, 'remote_sync_admission_jobs');
  const hasState = tableExists(db, 'remote_state');
  const hasOwnership = tableExists(db, 'cowork_session_ownership');
  const syncCols = new Set((db.prepare('PRAGMA table_info(remote_sync)').all() as Array<{ name: string }>).map(col => col.name));
  const pristineParts = ["s.device_id=''", 's.ack_seq=0', "s.server_seq='0'"];
  if (syncCols.has('sync_protocol_version')) pristineParts.push('s.sync_protocol_version=1');
  if (syncCols.has('stream_epoch')) pristineParts.push('s.stream_epoch IS NULL');
  const guards: string[] = [];
  if (hasState) {
    guards.push("NOT EXISTS(SELECT 1 FROM remote_state rs WHERE rs.key IN ('import:'||s.local_id,'localGcDeleted:'||s.local_id,'deletionClosed:'||s.local_id))");
    guards.push(`NOT EXISTS(SELECT 1 FROM remote_state ib WHERE ib.key>='inbox:' AND ib.key<'inbox;' AND ${stateIdentitySql('localSessionId')}=s.local_id)`);
  }
  for (const table of ['remote_object_state', 'remote_projection_publications']) {
    if (tableExists(db, table)) {
      guards.push(`NOT EXISTS(SELECT 1 FROM ${table} evidence WHERE evidence.session_id=s.local_id)`);
    }
  }
  if (hasEvidence) {
    guards.push("NOT EXISTS(SELECT 1 FROM remote_sync_admission_evidence ev WHERE ev.table_name='remote_sync' AND ev.row_key=s.local_id)");
  }
  if (hasJobs && hasOwnership) {
    guards.push(`NOT EXISTS(
      SELECT 1 FROM cowork_session_ownership own
      JOIN remote_sync_admission_jobs job
        ON job.owner_user_id=own.owner_user_id AND job.owner_scope_key=own.owner_scope_key
      WHERE own.session_id=s.local_id AND job.phase<>'complete'
    )`);
  }
  const where = [excludedSql, ...pristineParts, ...guards].join(' AND ');
  const ids = (db.prepare(`SELECT s.local_id FROM remote_sync s WHERE ${where}`).all() as Array<{ local_id: string }>)
    .map(row => row.local_id);
  if (!ids.length) return 0;

  return db.transaction(() => {
    const existingTables = PRISTINE_TRANSPORT_TABLES.filter(([table]) => tableExists(db, table));
    const jsonIds = JSON.stringify(ids);
    for (const [table, column] of existingTables) {
      db.prepare(`DELETE FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`).run(jsonIds);
    }
    return ids.length;
  })();
}
