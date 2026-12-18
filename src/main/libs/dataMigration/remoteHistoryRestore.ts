import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import { RemoteHistoryRestore } from '../../../shared/remote/constants';
import { TrustedWriteContext, withTrustedMigrationWrite } from '../../migration/remoteWriteContext';
import { matchesRestoreIdentity, remoteIdentityRoot } from '../../remote/installationIdentity';
import { LocalDshSessionDeletions } from '../dsh/localDshSessionDeletions';
import type { PostRestoreSafeStoragePort } from './postRestoreSanitizer';

const hasTable = (db: Database.Database, name: string): boolean =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));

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

/** The original archive retains its entire ledger. Only matching target lineages may reuse live remote state. */
export function prepareRestoredRemoteHistory(db: Database.Database, targetDbPath: string, crossMachine: boolean,
  appData?: string, cipher?: PostRestoreSafeStoragePort | null): string | undefined {
  const sourceHasRemote = hasTable(db, 'remote_state');
  let targetHasRemote = false;
  if (fs.existsSync(targetDbPath)) {
    let target: Database.Database | undefined;
    try {
      target = new Database(targetDbPath, { readonly: true, fileMustExist: true });
      targetHasRemote = hasTable(target, 'remote_state');
      const source = lineage(db);
      if (!crossMachine && source && source === lineage(target) && appData && cipher) {
        const entries = new Map((JSON.parse(source) as { key: string; value: string }[]).map(row => [row.key, JSON.parse(row.value) as unknown]));
        const root = remoteIdentityRoot(appData, entries.get(RemoteHistoryRestore.NamespaceKey) ?? null);
        if (!entries.get('securityJournalConflict') && matchesRestoreIdentity(root, path.dirname(targetDbPath), cipher,
          entries.get('databaseInstance'), entries.get('databaseCheckpoint') ?? 0,
          entries.get('securityJournalMigrated') === true, entries.get('securityJournalHead'))) return;
      }
    } catch { targetHasRemote = true; } finally { target?.close(); }
  }
  if (!sourceHasRemote && !targetHasRemote && !crossMachine) return;
  return detachRemoteHistory(db, randomUUID(), true);
}

export function detachRemoteHistory(db: Database.Database, namespace: string, detachNativeSessions: boolean): string {
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    db.exec('CREATE TABLE IF NOT EXISTS remote_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    if (hasTable(db, 'cowork_session_ownership')) {
      db.prepare("UPDATE cowork_session_ownership SET ownership_status=? WHERE ownership_status='confirmed'")
        .run(RemoteHistoryRestore.ReadOnly);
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
    if (hasTable(db, 'remote_publication_origins')) db.exec("UPDATE remote_publication_origins SET route='', data_space_id=NULL");
    db.prepare('INSERT INTO remote_state(key,value) VALUES(?,?)').run(RemoteHistoryRestore.NamespaceKey, JSON.stringify(namespace));
  })();
  return namespace;
}
