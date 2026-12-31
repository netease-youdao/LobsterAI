import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { ScheduleKind, TaskStatus } from '../../../scheduledTask/constants';
import { CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import { RemoteHistoryRestore, type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import { RemoteDeletion } from '../../../shared/remote/deletions';
import { ImInboundPhase } from '../../im/imInboundInbox';
import { TrustedWriteContext, withTrustedMigrationWrite } from '../../migration/remoteWriteContext';
import { matchesRestoreIdentity, remoteIdentityRoot } from '../../remote/installationIdentity';
import { isCloudSyncExcludedSession } from '../../remote/remoteCloudSyncPolicy';
import { hasNoRemotePublicationAuthority } from '../../remote/remotePublicationEvidence';
import { normalizePublicationRoute, RemotePublicationKind } from '../../remote/remotePublicationOrigins';
import { LocalDshSessionDeletions } from '../dsh/localDshSessionDeletions';
import type { PostRestoreSafeStoragePort } from './postRestoreSanitizer';
import { getSqliteTableColumns, sqliteTableExists as hasTable } from './sqliteMigrationSnapshot';

export interface DetachRemoteHistoryOptions {
  /**
   * Same-machine explicit credential reset only: keeps clean, terminal
   * sessions owned by this account/space as `confirmed` (detached from old
   * `remote_sync`, opting back into cloud sync when continued) while marking
   * other-account, foreign-route, and unsettled sessions as `restored_readonly`.
   */
  preserveWritableForOwner?: RemoteOwner | null;
  currentRoute?: string | null;
}

const TERMINAL_RUN_STATUSES = new Set<string>([
  RemoteRunStatus.Succeeded,
  RemoteRunStatus.Failed,
  RemoteRunStatus.Cancelled,
  RemoteRunStatus.Interrupted,
]);
const TERMINAL_COMMAND_STATUSES = new Set<string>(['applied', 'rejected', 'expired']);
const TERMINAL_IMPORT_STATES = new Set<string>(['committed', 'aborted', 'expired']);

function normalizeOptionalRoute(route: string | null | undefined): string | null {
  if (typeof route !== 'string' || !route.trim()) return null;
  try { return normalizePublicationRoute(route); } catch { return null; }
}

function extractScopedSessionId(key: string, prefix: string): string | null {
  if (!key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  const sep = rest.indexOf(':');
  const id = sep >= 0 ? rest.slice(0, sep) : rest;
  return id || null;
}

/**
 * Identifies sessions that still carry unsettled or corrupt remote execution state
 * prior to detaching old remote ledgers. Unparseable global records fail closed.
 */
function findUnsettledRemoteSessionIds(db: Database.Database): { unsettledIds: Set<string>; failClosedAll: boolean } {
  const unsettledIds = new Set<string>();
  let failClosedAll = false;

  if (hasTable(db, 'cowork_sessions')) {
    const columns = db.pragma('table_info(cowork_sessions)') as { name: string }[];
    if (columns.some(col => col.name === 'status')) {
      const runningIds = db.prepare('SELECT id FROM cowork_sessions WHERE status=?')
        .pluck().all(CoworkSessionStatusValue.Running) as string[];
      for (const id of runningIds) unsettledIds.add(id);
    }
  }

  if (hasTable(db, 'remote_run_isolation')) {
    const isolated = db.prepare('SELECT session_id FROM remote_run_isolation').pluck().all() as string[];
    for (const id of isolated) unsettledIds.add(id);
  }

  if (!hasTable(db, 'remote_state')) {
    return { unsettledIds, failClosedAll };
  }

  const rows = db.prepare(`SELECT key, value FROM remote_state WHERE
    key GLOB 'run:*' OR key GLOB 'approval:*' OR key GLOB 'question:*'
    OR key GLOB 'questionDecision:*' OR key GLOB 'inputFence:*'
    OR key GLOB 'dshPendingModelBinding:*' OR key GLOB 'import:*'
    OR key GLOB 'inbox:*' OR key GLOB ? OR key GLOB ?`)
    .all(`${RemoteDeletion.Fence}*`, `${RemoteDeletion.Closed}*`) as Array<{ key: string; value: string }>;

  for (const row of rows) {
    const { key, value } = row;
    if (key.startsWith('inputFence:')) {
      const id = extractScopedSessionId(key, 'inputFence:');
      if (id) unsettledIds.add(id);
      continue;
    }
    if (key.startsWith(RemoteDeletion.Fence)) {
      const id = extractScopedSessionId(key, RemoteDeletion.Fence);
      if (id) unsettledIds.add(id);
      continue;
    }
    if (key.startsWith(RemoteDeletion.Closed)) {
      const id = extractScopedSessionId(key, RemoteDeletion.Closed);
      if (id) unsettledIds.add(id);
      continue;
    }
    if (key.startsWith('dshPendingModelBinding:')) {
      const id = extractScopedSessionId(key, 'dshPendingModelBinding:');
      if (id) unsettledIds.add(id);
      continue;
    }

    let parsed: Record<string, any> | null = null;
    try {
      const raw = JSON.parse(value);
      parsed = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, any> : null;
    } catch {
      parsed = null;
    }

    if (key.startsWith('run:')) {
      const id = extractScopedSessionId(key, 'run:');
      if (id && (!parsed || !TERMINAL_RUN_STATUSES.has(String(parsed.status ?? '')))) {
        unsettledIds.add(id);
      }
      continue;
    }
    if (key.startsWith('approval:')) {
      const id = extractScopedSessionId(key, 'approval:');
      if (id && (!parsed || parsed.status === 'pending' || parsed.resolution?.phase === 'unknown')) {
        unsettledIds.add(id);
      }
      continue;
    }
    if (key.startsWith('question:')) {
      const id = extractScopedSessionId(key, 'question:');
      if (id && (!parsed || parsed.status === 'pending' || parsed.resolution?.phase === 'unknown')) {
        unsettledIds.add(id);
      }
      continue;
    }
    if (key.startsWith('questionDecision:')) {
      if (!parsed) { failClosedAll = true; continue; }
      const state = parsed.state;
      if (typeof state?.sessionId === 'string' && state.sessionId
        && (state.status === 'pending' || state.resolution?.phase === 'unknown')) {
        unsettledIds.add(state.sessionId);
      }
      continue;
    }
    if (key.startsWith('import:')) {
      const id = extractScopedSessionId(key, 'import:');
      if (id && (!parsed || !TERMINAL_IMPORT_STATES.has(String(parsed.state ?? '')))) {
        unsettledIds.add(id);
      }
      continue;
    }
    if (key.startsWith('inbox:')) {
      if (!parsed) { failClosedAll = true; continue; }
      const settled = TERMINAL_COMMAND_STATUSES.has(String(parsed.state ?? ''))
        && TERMINAL_COMMAND_STATUSES.has(String(parsed.command?.status ?? ''));
      if (!settled && typeof parsed.localSessionId === 'string' && parsed.localSessionId) {
        unsettledIds.add(parsed.localSessionId);
      }
    }
  }

  return { unsettledIds, failClosedAll };
}

function extractNativeDshSessionId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(DSH_SESSION_ID_PREFIX)) {
    const stripped = trimmed.slice(DSH_SESSION_ID_PREFIX.length).trim();
    return stripped || null;
  }
  return trimmed.startsWith('session-') ? trimmed : null;
}

function lineage(db: Database.Database): string | undefined {
  if (!hasTable(db, 'remote_state')) return undefined;
  const rows = db.prepare(`SELECT key, value FROM remote_state
    WHERE key IN ('databaseInstance','databaseCheckpoint','securityJournalHead','securityJournalConflict','securityJournalMigrated',?)
    ORDER BY key`).all(RemoteHistoryRestore.NamespaceKey) as { key: string; value: string }[];
  return rows.some(row => row.key === 'databaseInstance') ? JSON.stringify(rows) : undefined;
}

function hasColumns(db: Database.Database, table: string, required: string[]): boolean {
  if (!hasTable(db, table)) return false;
  const columns = getSqliteTableColumns(db, table);
  return required.every(column => columns.includes(column));
}

// A restored snapshot can predate delivery on the original machine. Keep the
// message keys and run history, but never dispatch the snapshot's queued work.
function retireRestoredQueues(db: Database.Database): void {
  if (hasColumns(db, 'im_inbound_inbox', ['phase', 'payload', 'closed_at'])) {
    const { Queued, Preparing, Declined } = ImInboundPhase;
    db.prepare(`UPDATE im_inbound_inbox SET payload=NULL,
      phase=CASE WHEN phase IN (?,?) THEN ? ELSE phase END,
      closed_at=CASE WHEN phase IN (?,?) THEN ? ELSE closed_at END
    WHERE phase IN (?,?) OR payload IS NOT NULL`)
      .run(Queued, Preparing, Declined, Queued, Preparing, Date.now(), Queued, Preparing);
  }

  if (!hasColumns(db, 'lobster_scheduled_tasks', ['id', 'schedule_json', 'state_json', 'enabled'])) return;
  // Only a deferred one-shot owns a retry reservation. Never stop unrelated
  // runs, including in-flight runs or other errors for the same task.
  const waiting = db.prepare(`SELECT id, json_extract(state_json, '$.waitingRun.id') AS runId
    FROM lobster_scheduled_tasks WHERE CASE WHEN json_valid(schedule_json) AND json_valid(state_json) THEN
      json_extract(schedule_json, '$.kind') = ? AND json_extract(state_json, '$.lastStatus') = ?
      AND json_extract(state_json, '$.runningAtMs') IS NULL AND json_type(state_json, '$.waitingRun.id') = 'text'
    END`).all(ScheduleKind.At, TaskStatus.Error) as { id: string; runId: string }[];
  if (!waiting.length) return;
  const disarm = db.prepare(`UPDATE lobster_scheduled_tasks SET enabled=0,
    state_json=json_set(json_remove(state_json, '$.waitingRun'), '$.nextRunAtMs', NULL,
      '$.lastStatus', ?, '$.lastError', NULL) WHERE id=?`);
  const stop = hasColumns(db, 'lobster_scheduled_task_runs', ['task_id', 'id', 'status', 'error'])
    ? db.prepare('UPDATE lobster_scheduled_task_runs SET status=?, error=NULL WHERE task_id=? AND id=? AND status=?')
    : null;
  for (const { id, runId } of waiting) {
    stop?.run(TaskStatus.Stopped, id, runId, TaskStatus.Error);
    disarm.run(TaskStatus.Stopped, id);
  }
}

/** The original archive retains its entire ledger. Only matching target lineages may reuse live remote state. */
export function prepareRestoredRemoteHistory(db: Database.Database, targetDbPath: string, crossMachine: boolean,
  appData?: string, cipher?: PostRestoreSafeStoragePort | null): string | undefined {
  const sourceHasRemote = hasTable(db, 'remote_state');
  let targetHasRemote = false;
  let matchingLineage = false;
  if (fs.existsSync(targetDbPath)) {
    let target: Database.Database | undefined;
    try {
      target = new Database(targetDbPath, { readonly: true, fileMustExist: true });
      targetHasRemote = hasTable(target, 'remote_state');
      const source = lineage(db);
      if (!crossMachine && source && source === lineage(target) && appData && cipher) {
        const entries = new Map((JSON.parse(source) as { key: string; value: string }[]).map(row => [row.key, JSON.parse(row.value) as unknown]));
        const root = remoteIdentityRoot(appData, entries.get(RemoteHistoryRestore.NamespaceKey) ?? null);
        matchingLineage = !entries.get('securityJournalConflict') && matchesRestoreIdentity(root, path.dirname(targetDbPath), cipher,
          entries.get('databaseInstance'), entries.get('databaseCheckpoint') ?? 0,
          entries.get('securityJournalMigrated') === true, entries.get('securityJournalHead'));
      }
    } catch { targetHasRemote = true; } finally { target?.close(); }
  }
  if (matchingLineage || (!sourceHasRemote && !targetHasRemote && !crossMachine)) {
    db.transaction(retireRestoredQueues)(db);
    return;
  }
  return detachRemoteHistory(db, randomUUID(), true);
}

export function detachRemoteHistory(
  db: Database.Database,
  namespace: string,
  detachNativeSessions: boolean,
  options?: DetachRemoteHistoryOptions,
): string {
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    // An identity reset also detaches remote history on a live database.
    // Its local inbox and scheduler still own their original queued work.
    if (detachNativeSessions) retireRestoredQueues(db);
    db.exec('CREATE TABLE IF NOT EXISTS remote_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

    const preserveOwner = !detachNativeSessions ? (options?.preserveWritableForOwner ?? null) : null;
    const normalizedCurrentRoute = normalizeOptionalRoute(options?.currentRoute);
    const hasOriginsTable = hasTable(db, 'remote_publication_origins');
    const preservedSessionIds = new Set<string>();
    // Keep the original publication boundary independently of whether a session
    // is writable today. A reset must not let a later continuation pick a new server.
    const retainedOrigins: Array<{ kind: string; id: string; route: string; space: string | null }> = [];

    if (preserveOwner && normalizedCurrentRoute && hasOriginsTable
      && hasTable(db, 'cowork_session_ownership') && hasTable(db, 'cowork_sessions')) {
      const { unsettledIds, failClosedAll } = findUnsettledRemoteSessionIds(db);
      const spaces = new Set<string>();
      if (hasTable(db, 'remote_publication_routes')) {
        const known = db.prepare(`
          SELECT data_space_id FROM remote_publication_routes
          WHERE owner_user_id=? AND owner_scope_key=? AND route=?
        `).pluck().all(preserveOwner.userId, preserveOwner.scopeKey, normalizedCurrentRoute) as string[];
        for (const space of known) spaces.add(space);
      }

      const knownSpace = spaces.size === 1 ? [...spaces][0] : null;
      const origins = db.prepare(`
        SELECT kind,local_id,route,data_space_id,owner_user_id,owner_scope_key
        FROM remote_publication_origins WHERE kind IN (?,?)
      `).all(RemotePublicationKind.Session, RemotePublicationKind.Agent) as Array<{
        kind: string; local_id: string; route: string | null; data_space_id: string | null;
        owner_user_id: string | null; owner_scope_key: string | null;
      }>;
      const tracked = new Set<string>();
      const compatible = new Set<string>();
      for (const origin of origins) {
        const isSession = origin.kind === RemotePublicationKind.Session;
        if (isSession) tracked.add(origin.local_id);
        if (origin.owner_user_id !== preserveOwner.userId || origin.owner_scope_key !== preserveOwner.scopeKey) continue;
        const space = origin.data_space_id;
        if (origin.route === null ? !space || !spaces.has(space) : origin.route !== normalizedCurrentRoute) continue;
        if (space && spaces.size && !spaces.has(space)) continue;
        if (spaces.size > 1 && !space) continue;
        if (isSession) {
          compatible.add(origin.local_id);
          if (isCloudSyncExcludedSession(db, origin.local_id)) continue;
        }
        retainedOrigins.push({ kind: origin.kind, id: origin.local_id, route: normalizedCurrentRoute, space: space ?? knownSpace });
      }

      const candidates = db.prepare(`
        SELECT o.session_id FROM cowork_session_ownership o
        JOIN cowork_sessions s ON s.id = o.session_id
        WHERE o.ownership_status='confirmed' AND o.owner_user_id=? AND o.owner_scope_key=?
      `).pluck().all(preserveOwner.userId, preserveOwner.scopeKey) as string[];
      const hasSync = hasTable(db, 'remote_sync');
      for (const id of candidates) {
        // Tasks created with sync disabled may have no origin. Only pristine
        // local history may acquire one, before the old delivery evidence is gone.
        if (!tracked.has(id) && hasSync && hasNoRemotePublicationAuthority(db, id)) {
          compatible.add(id);
          if (!isCloudSyncExcludedSession(db, id)) {
            retainedOrigins.push({ kind: RemotePublicationKind.Session, id, route: normalizedCurrentRoute, space: knownSpace });
          }
        }
        if (!failClosedAll && !unsettledIds.has(id) && compatible.has(id)) preservedSessionIds.add(id);
      }
    }

    if (hasTable(db, 'cowork_session_ownership')) {
      if (preservedSessionIds.size > 0) {
        db.prepare(`
          UPDATE cowork_session_ownership
          SET ownership_status=?
          WHERE ownership_status='confirmed'
            AND session_id NOT IN (SELECT value FROM json_each(?))
        `).run(RemoteHistoryRestore.ReadOnly, JSON.stringify([...preservedSessionIds]));
      } else {
        db.prepare("UPDATE cowork_session_ownership SET ownership_status=? WHERE ownership_status='confirmed'")
          .run(RemoteHistoryRestore.ReadOnly);
      }
      const columns = db.pragma('table_info(cowork_sessions)') as { name: string }[];
      if (detachNativeSessions && columns.some(row => row.name === 'claude_session_id')) {
        const restored = 'id IN (SELECT session_id FROM cowork_session_ownership)';
        const detachedDshIds = new Set<string>();
        const storedIds = db
          .prepare(`SELECT claude_session_id FROM cowork_sessions WHERE claude_session_id IS NOT NULL AND ${restored}`)
          .pluck()
          .all() as string[];
        for (const storedId of storedIds) {
          const nativeId = extractNativeDshSessionId(storedId);
          if (nativeId) detachedDshIds.add(nativeId);
        }
        const hasBindings = hasTable(db, 'local_dsh_session_bindings');
        if (hasBindings) {
          const boundIds = db
            .prepare('SELECT dsh_session_id FROM local_dsh_session_bindings WHERE cowork_session_id IN (SELECT session_id FROM cowork_session_ownership)')
            .pluck()
            .all() as string[];
          for (const boundId of boundIds) {
            const nativeId = extractNativeDshSessionId(boundId) ?? boundId.trim();
            if (nativeId) detachedDshIds.add(nativeId);
          }
        }
        withTrustedMigrationWrite(db, TrustedWriteContext.Session, () => {
          db.prepare(`UPDATE cowork_sessions SET claude_session_id=NULL WHERE claude_session_id IS NOT NULL AND ${restored}`).run();
          if (columns.some(row => row.name === 'status')) {
            db.prepare(`UPDATE cowork_sessions SET status=? WHERE status=? AND ${restored}`)
              .run(CoworkSessionStatusValue.Idle, CoworkSessionStatusValue.Running);
          }
        });
        if (hasBindings) {
          db.prepare('DELETE FROM local_dsh_session_bindings WHERE cowork_session_id IN (SELECT session_id FROM cowork_session_ownership)').run();
        }
        if (detachedDshIds.size > 0) {
          // Suppress DshExternalSessionSync rediscovery of detached restored journals
          // while preserving the underlying files on disk (`files_pending = 0`).
          const deletions = new LocalDshSessionDeletions(db);
          const stillBoundSessionStmt = db.prepare(
            'SELECT 1 FROM cowork_sessions WHERE claude_session_id = ? COLLATE NOCASE LIMIT 1',
          );
          const stillBoundBindingStmt = hasBindings
            ? db.prepare('SELECT 1 FROM local_dsh_session_bindings WHERE dsh_session_id = ? COLLATE NOCASE LIMIT 1')
            : null;
          for (const nativeId of detachedDshIds) {
            const stillReferencedByLiveSession = Boolean(
              stillBoundSessionStmt.get(DSH_SESSION_ID_PREFIX + nativeId)
              || (nativeId.startsWith('session-') && stillBoundSessionStmt.get(nativeId))
              || stillBoundBindingStmt?.get(nativeId),
            );
            if (!stillReferencedByLiveSession) {
              deletions.retainJournal(nativeId, null);
            }
          }
        }
      }
    }
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all() as string[];
    for (const table of tables) {
      if (!/^(?:remote_|availability_|local_execution_)[a-z0-9_]+$/.test(table)) continue;
      // Ownership is an access restriction. Retain it even though its old publication route is fenced.
      if (table === 'remote_write_context' || table === 'remote_source_owner'
        || table === 'remote_publication_origins' || table === 'remote_publication_policy') continue;
      db.exec(`DELETE FROM "${table}"`);
    }
    if (hasTable(db, 'remote_write_context')) db.exec('UPDATE remote_write_context SET trusted=0 WHERE id=1');
    if (hasOriginsTable) {
      db.exec("UPDATE remote_publication_origins SET route='', data_space_id=NULL");
      if (preserveOwner && retainedOrigins.length) {
        const keep = db.prepare(`
          INSERT INTO remote_publication_origins(kind, local_id, route, data_space_id, owner_user_id, owner_scope_key)
          VALUES(?,?,?,?,?,?) ON CONFLICT(kind,local_id) DO UPDATE SET route=excluded.route, data_space_id=excluded.data_space_id
        `);
        for (const { kind, id, route, space } of retainedOrigins) {
          keep.run(kind, id, route, space, preserveOwner.userId, preserveOwner.scopeKey);
        }
      }
    }
    if (preserveOwner) {
      db.prepare('INSERT INTO remote_state(key,value) VALUES(?,?)').run(RemoteHistoryRestore.OriginsPreserved, JSON.stringify(true));
    }
    db.prepare('INSERT INTO remote_state(key,value) VALUES(?,?)').run(RemoteHistoryRestore.NamespaceKey, JSON.stringify(namespace));
  })();
  return namespace;
}
