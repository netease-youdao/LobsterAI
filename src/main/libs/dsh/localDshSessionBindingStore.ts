// Device-local DSH session binding & event sync watermark store.
//
// This table is strictly device-local and must NEVER be replicated to cloud
// sync: local DSH session IDs and event sequence watermarks belong solely to
// the DSH Host running on this physical machine.
//
// Zero Electron imports — directly unit-testable under Node Vitest.

import type Database from 'better-sqlite3';

import {
  CoworkSessionSource,
  CoworkSessionStatusValue,
} from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX, DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { isDshHistoryStillReferenced, isSafeDshSessionDirName } from './localDshSessionDeletions';

export const LocalDshExcludedReason = {
  ScheduledRotation: 'scheduled-rotation',
  SessionDeleted: 'session-deleted',
  SessionReset: 'session-reset',
  SideChat: 'side-chat',
  Btw: 'btw',
} as const;
export type LocalDshExcludedReason = typeof LocalDshExcludedReason[keyof typeof LocalDshExcludedReason];

export interface LocalDshSessionBinding {
  coworkSessionId: string;
  dshSessionId: string;
  syncedSeq: number;
  origin: CoworkSessionSource;
  updatedAt: number;
}

export interface UpsertLocalDshSessionBindingInput {
  coworkSessionId: string;
  dshSessionId: string;
  syncedSeq?: number;
  origin?: CoworkSessionSource;
  pendingAgentIds?: readonly string[];
}

interface BindingRow {
  cowork_session_id: string;
  dsh_session_id: string;
  synced_seq: number;
  origin: string;
  updated_at: number;
}

function normalizeDshSessionId(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith(DSH_SESSION_ID_PREFIX)
    ? trimmed.slice(DSH_SESSION_ID_PREFIX.length)
    : trimmed;
}

export function ensureLocalDshExcludedSessionsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_dsh_excluded_sessions (
      dsh_session_id TEXT PRIMARY KEY,
      cowork_session_id TEXT,
      reason TEXT NOT NULL,
      needs_file_cleanup INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_local_dsh_excluded_cleanup
      ON local_dsh_excluded_sessions(needs_file_cleanup, created_at);
    CREATE INDEX IF NOT EXISTS idx_local_dsh_excluded_cowork
      ON local_dsh_excluded_sessions(cowork_session_id);
  `);
}

function normalizeOrigin(raw: string | undefined): CoworkSessionSource {
  switch (raw) {
    case CoworkSessionSource.DshExternal:
      return CoworkSessionSource.DshExternal;
    case CoworkSessionSource.Im:
      return CoworkSessionSource.Im;
    case CoworkSessionSource.Scheduled:
      return CoworkSessionSource.Scheduled;
    case CoworkSessionSource.Cloud:
      return CoworkSessionSource.Cloud;
    default:
      return CoworkSessionSource.Desktop;
  }
}

function rowToBinding(row: BindingRow): LocalDshSessionBinding {
  return {
    coworkSessionId: row.cowork_session_id,
    dshSessionId: row.dsh_session_id,
    syncedSeq: row.synced_seq,
    origin: normalizeOrigin(row.origin),
    updatedAt: row.updated_at,
  };
}

export function ensureLocalDshSessionBindingsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_dsh_session_bindings (
      cowork_session_id TEXT PRIMARY KEY,
      dsh_session_id TEXT NOT NULL UNIQUE,
      synced_seq INTEGER NOT NULL DEFAULT -1,
      title_seq INTEGER NOT NULL DEFAULT -1,
      pending_agent_ids TEXT,
      origin TEXT NOT NULL DEFAULT 'desktop',
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (cowork_session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_local_dsh_bindings_dsh_id
      ON local_dsh_session_bindings(dsh_session_id);
  `);
  const columns = db.pragma('table_info(local_dsh_session_bindings)') as Array<{ name: string }>;
  if (!columns.some(column => column.name === 'title_seq')) {
    db.exec('ALTER TABLE local_dsh_session_bindings ADD COLUMN title_seq INTEGER NOT NULL DEFAULT -1');
  }
  if (!columns.some(column => column.name === 'pending_agent_ids')) {
    db.exec('ALTER TABLE local_dsh_session_bindings ADD COLUMN pending_agent_ids TEXT');
  }
  ensureLocalDshExcludedSessionsTable(db);
}

export class LocalDshSessionBindingStore {
  private readonly cleanupInFlight = new Set<string>();

  constructor(private readonly db: Database.Database) {
    ensureLocalDshSessionBindingsTable(db);
  }

  getByCoworkSessionId(coworkSessionId: string): LocalDshSessionBinding | null {
    const row = this.db
      .prepare(
        `SELECT cowork_session_id, dsh_session_id, synced_seq, origin, updated_at
         FROM local_dsh_session_bindings
         WHERE cowork_session_id = ?`,
      )
      .get(coworkSessionId) as BindingRow | undefined;
    return row ? rowToBinding(row) : null;
  }

  getByDshSessionId(dshSessionId: string): LocalDshSessionBinding | null {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized) return null;
    const row = this.db
      .prepare(
        `SELECT cowork_session_id, dsh_session_id, synced_seq, origin, updated_at
         FROM local_dsh_session_bindings
         WHERE dsh_session_id = ?`,
      )
      .get(normalized) as BindingRow | undefined;
    return row ? rowToBinding(row) : null;
  }

  listAll(): LocalDshSessionBinding[] {
    const rows = this.db
      .prepare(
        `SELECT cowork_session_id, dsh_session_id, synced_seq, origin, updated_at
         FROM local_dsh_session_bindings
         ORDER BY updated_at DESC`,
      )
      .all() as BindingRow[];
    return rows.map(rowToBinding);
  }

  upsertBinding(input: UpsertLocalDshSessionBindingInput): LocalDshSessionBinding {
    const coworkSessionId = input.coworkSessionId.trim();
    const dshSessionId = normalizeDshSessionId(input.dshSessionId);
    const now = Date.now();
    const initialSeq = typeof input.syncedSeq === 'number' && Number.isInteger(input.syncedSeq)
      ? input.syncedSeq
      : -1;
    const origin = input.origin ?? CoworkSessionSource.Desktop;

    const existingByCowork = this.getByCoworkSessionId(coworkSessionId);
    if (existingByCowork && existingByCowork.dshSessionId !== dshSessionId) {
      // Session was rebound to a newer local DSH session (e.g. version switch/recreate).
      this.db
        .prepare('DELETE FROM local_dsh_session_bindings WHERE cowork_session_id = ?')
        .run(coworkSessionId);
    }

    const existingByDsh = this.getByDshSessionId(dshSessionId);
    if (existingByDsh && existingByDsh.coworkSessionId !== coworkSessionId) {
      this.db
        .prepare('DELETE FROM local_dsh_session_bindings WHERE dsh_session_id = ?')
        .run(dshSessionId);
    }

    this.db
      .prepare(
        `INSERT INTO local_dsh_session_bindings (cowork_session_id, dsh_session_id, synced_seq, origin, updated_at, pending_agent_ids)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(cowork_session_id) DO UPDATE SET
           dsh_session_id = excluded.dsh_session_id,
           synced_seq = MAX(local_dsh_session_bindings.synced_seq, excluded.synced_seq),
           updated_at = excluded.updated_at`,
      )
      .run(coworkSessionId, dshSessionId, initialSeq, origin, now,
        origin === CoworkSessionSource.DshExternal && input.pendingAgentIds?.length
          ? JSON.stringify(input.pendingAgentIds) : null);

    return this.getByCoworkSessionId(coworkSessionId) ?? {
      coworkSessionId,
      dshSessionId,
      syncedSeq: initialSeq,
      origin,
      updatedAt: now,
    };
  }

  pendingAgentIds(coworkSessionId: string): string[] | null {
    const row = this.db.prepare(
      'SELECT pending_agent_ids FROM local_dsh_session_bindings WHERE cowork_session_id=? AND origin=?',
    ).get(coworkSessionId, CoworkSessionSource.DshExternal) as { pending_agent_ids: string | null } | undefined;
    if (row?.pending_agent_ids == null) return null;
    try {
      const ids = JSON.parse(row.pending_agent_ids);
      return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }

  confirmAgent(coworkSessionId: string, dshSessionId: string, agentId: string): boolean {
    return this.db.transaction(() => {
      const binding = this.getByCoworkSessionId(coworkSessionId);
      if (binding?.dshSessionId !== dshSessionId || !this.pendingAgentIds(coworkSessionId)?.includes(agentId)) return false;
      const result = this.db.prepare(
        `UPDATE cowork_sessions SET agent_id=?, permission_preset=?
          WHERE id=? AND source=? AND status<>? AND claude_session_id=?`,
      ).run(agentId, DshPermissionPreset.ReadOnly, coworkSessionId, CoworkSessionSource.DshExternal,
        CoworkSessionStatusValue.Running, DSH_SESSION_ID_PREFIX + dshSessionId);
      if (result.changes !== 1) return false;
      this.db.prepare(
        'UPDATE local_dsh_session_bindings SET pending_agent_ids=NULL WHERE cowork_session_id=? AND dsh_session_id=?',
      ).run(coworkSessionId, dshSessionId);
      return true;
    })();
  }

  advanceSyncedSeq(dshSessionId: string, seq: number): boolean {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized || !Number.isInteger(seq) || seq < 0) return false;
    const result = this.db
      .prepare(
        `UPDATE local_dsh_session_bindings
         SET synced_seq = MAX(synced_seq, ?), updated_at = ?
         WHERE dsh_session_id = ?`,
      )
      .run(seq, Date.now(), normalized);
    return result.changes > 0;
  }

  getTitleSeq(dshSessionId: string): number {
    const row = this.db.prepare('SELECT title_seq FROM local_dsh_session_bindings WHERE dsh_session_id = ?')
      .get(dshSessionId) as { title_seq: number } | undefined;
    return row?.title_seq ?? -1;
  }

  recordTitleSeq(coworkSessionId: string, dshSessionId: string, seq: number): void {
    this.db.prepare(`UPDATE local_dsh_session_bindings SET title_seq = ?
      WHERE cowork_session_id = ? AND dsh_session_id = ? AND title_seq < ?`)
      .run(seq, coworkSessionId, dshSessionId, seq);
  }

  deleteByCoworkSessionId(coworkSessionId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM local_dsh_session_bindings WHERE cowork_session_id = ?')
      .run(coworkSessionId);
    return result.changes > 0;
  }

  deleteByDshSessionId(dshSessionId: string): boolean {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized) return false;
    const result = this.db
      .prepare('DELETE FROM local_dsh_session_bindings WHERE dsh_session_id = ?')
      .run(normalized);
    return result.changes > 0;
  }

  isHistoryStillReferenced(dshSessionId: string): boolean {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized) return false;
    return isDshHistoryStillReferenced(this.db, normalized);
  }

  private isRetainedInSessionDeletions(dshSessionId: string): boolean {
    const hasDeletionsTable = Boolean(
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_dsh_session_deletions'").get(),
    );
    if (!hasDeletionsTable) return false;
    return Boolean(
      this.db
        .prepare('SELECT 1 FROM local_dsh_session_deletions WHERE dsh_session_id = ? AND files_pending = 0 LIMIT 1')
        .get(dshSessionId),
    );
  }

  recordExcludedSession(
    dshSessionId: string,
    reason: LocalDshExcludedReason,
    options?: { coworkSessionId?: string | null; needsFileCleanup?: boolean },
  ): void {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized) return;
    const retained = this.isRetainedInSessionDeletions(normalized);
    const needsCleanup = retained || options?.needsFileCleanup === false ? 0 : 1;
    const coworkSessionId = options?.coworkSessionId?.trim() || null;
    this.db
      .prepare(
        `INSERT INTO local_dsh_excluded_sessions
           (dsh_session_id, cowork_session_id, reason, needs_file_cleanup, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(dsh_session_id) DO UPDATE SET
           cowork_session_id = COALESCE(excluded.cowork_session_id, local_dsh_excluded_sessions.cowork_session_id),
           reason = excluded.reason,
           needs_file_cleanup = CASE
             WHEN ? = 1 THEN 0
             ELSE MAX(local_dsh_excluded_sessions.needs_file_cleanup, excluded.needs_file_cleanup)
           END`,
      )
      .run(normalized, coworkSessionId, reason, needsCleanup, Date.now(), retained ? 1 : 0);
  }

  isExcludedSession(dshSessionId: string): boolean {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized) return false;
    const row = this.db
      .prepare('SELECT 1 AS found FROM local_dsh_excluded_sessions WHERE dsh_session_id = ? LIMIT 1')
      .get(normalized);
    return row !== undefined;
  }

  listPendingFileCleanupSessionIds(options?: { coworkSessionId?: string; limit?: number }): string[] {
    const coworkSessionId = options?.coworkSessionId?.trim() || null;
    const limit = typeof options?.limit === 'number' && Number.isInteger(options.limit) && options.limit > 0
      ? options.limit
      : 500;
    const rows = coworkSessionId
      ? (this.db
          .prepare(
            `SELECT dsh_session_id
             FROM local_dsh_excluded_sessions
             WHERE needs_file_cleanup = 1 AND cowork_session_id = ?
             ORDER BY created_at ASC
             LIMIT ?`,
          )
          .all(coworkSessionId, limit) as Array<{ dsh_session_id: string }>)
      : (this.db
          .prepare(
            `SELECT dsh_session_id
             FROM local_dsh_excluded_sessions
             WHERE needs_file_cleanup = 1
             ORDER BY created_at ASC
             LIMIT ?`,
          )
          .all(limit) as Array<{ dsh_session_id: string }>);
    return rows.map(row => row.dsh_session_id);
  }

  markFileCleanupCompleted(dshSessionId: string): boolean {
    const normalized = normalizeDshSessionId(dshSessionId);
    if (!normalized) return false;
    const result = this.db
      .prepare('UPDATE local_dsh_excluded_sessions SET needs_file_cleanup = 0 WHERE dsh_session_id = ?')
      .run(normalized);
    return result.changes > 0;
  }

  async cleanExcludedFiles(
    remove: (id: string) => Promise<Record<string, unknown> | void>,
  ): Promise<void> {
    let pendingIds: string[];
    try {
      pendingIds = this.listPendingFileCleanupSessionIds();
    } catch {
      return;
    }
    const eligible = pendingIds.filter(id => !this.cleanupInFlight.has(id) && isSafeDshSessionDirName(id));
    for (const id of eligible) this.cleanupInFlight.add(id);
    for (const id of eligible) {
      try {
        if (this.isRetainedInSessionDeletions(id)) {
          this.markFileCleanupCompleted(id);
          continue;
        }
        if (isDshHistoryStillReferenced(this.db, id)) {
          continue;
        }
        const result = await remove(id);
        if (!result || result.skipped !== true) {
          this.markFileCleanupCompleted(id);
        }
      } catch {
        // Retry on next connect/reconcile sweep.
      } finally {
        this.cleanupInFlight.delete(id);
      }
    }
  }

  /**
   * Idempotently backfill existing `cowork_sessions` backed by `dsh:*` into
   * `local_dsh_session_bindings`, seeding `synced_seq` from the highest DSH
   * event `seq` already recorded in `cowork_messages.metadata`.
   */
  backfillFromCoworkSessions(): number {
    const hasSessionsTable = Boolean(
      this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cowork_sessions'")
        .get(),
    );
    if (!hasSessionsTable) return 0;

    const hasMessagesTable = Boolean(
      this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cowork_messages'")
        .get(),
    );

    const rows = this.db
      .prepare(
        `SELECT id, claude_session_id, scheduled_task_id, updated_at
         FROM cowork_sessions
         WHERE claude_session_id LIKE ?`,
      )
      .all(`${DSH_SESSION_ID_PREFIX}%`) as Array<{
      id: string;
      claude_session_id: string;
      scheduled_task_id: string | null;
      updated_at: number;
    }>;

    if (rows.length === 0) return 0;

    const maxSeqStmt = hasMessagesTable
      ? this.db.prepare(
          `SELECT MAX(CAST(json_extract(metadata, '$.seq') AS INTEGER)) AS max_seq
           FROM cowork_messages
           WHERE session_id = ? AND metadata IS NOT NULL`,
        )
      : null;

    const insertStmt = this.db.prepare(
      `INSERT OR IGNORE INTO local_dsh_session_bindings
       (cowork_session_id, dsh_session_id, synced_seq, origin, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    );

    let inserted = 0;
    const runBatch = this.db.transaction(() => {
      for (const row of rows) {
        const dshSessionId = normalizeDshSessionId(row.claude_session_id);
        if (!dshSessionId) continue;
        let syncedSeq = -1;
        if (maxSeqStmt) {
          try {
            const seqRow = maxSeqStmt.get(row.id) as { max_seq: number | null } | undefined;
            if (typeof seqRow?.max_seq === 'number' && Number.isInteger(seqRow.max_seq) && seqRow.max_seq >= 0) {
              syncedSeq = seqRow.max_seq;
            }
          } catch {
            // Fallback to -1 if legacy metadata contains invalid JSON.
          }
        }
        const origin = row.scheduled_task_id
          ? CoworkSessionSource.Scheduled
          : CoworkSessionSource.Desktop;
        const res = insertStmt.run(
          row.id,
          dshSessionId,
          syncedSeq,
          origin,
          row.updated_at || Date.now(),
        );
        inserted += res.changes;
      }
    });
    runBatch();
    return inserted;
  }
}
