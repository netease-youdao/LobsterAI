import type Database from 'better-sqlite3';
import { createHash } from 'crypto';

import { RemoteInputReason } from '../../shared/remote/input';
import { RemoteSyncRecoveryState } from '../../shared/remote/recovery';
import { RemoteImportValidation } from '../../shared/remote/retention';
import { cloudSyncUploadSuppressedSessionSql } from './remoteCloudSyncPolicy';
import { displayTaskCanRetry, readRemoteDisplayTaskHealth, type TaskSyncContext, TaskSyncFailureReason, type TaskSyncHealth, TaskSyncPhase, type TaskSyncRecord } from './remoteDisplayHealthTask';
import { projectionFault, projectionProbeEligible } from './remoteProjectionFaults';
import { remotePublicationPendingSql } from './remotePublicationOrigins';
import type { SyncRow } from './remoteStore';
import { readRecoveryLedger, recoveryDisplay, type RecoveryLedger,RecoveryOutcome } from './remoteSyncRecoveryLedger';
import { ImportPartHashMismatch, RemoteRecoveryPolicyVersion } from './remoteSyncRecoveryPolicy';
import { emitCommittedTelemetry, SyncTelemetry } from './remoteSyncTelemetry';
import { captureRemoteTelemetry } from './remoteTelemetry';
import { hasTableCached, prepareCached } from './sqliteStmtCache';

export { type TaskSyncContext, TaskSyncFailureReason, type TaskSyncHealth, TaskSyncPhase, type TaskSyncRecord } from './remoteDisplayHealthTask';

export interface TaskSyncFailure { phase: TaskSyncPhase; scope: string; reason: string; repairable?: boolean; retryAfterMs?: number; deferMs?: number }
export class RemoteTaskDataError extends Error {
  constructor(message: string, readonly repairable = false) { super(message); }
}
/** Repair keys reserved through reserveRepair; the import rebuild key is also granted back by an explicit retry. */
export const TaskRepairReason = { ImportRebuild: 'IMPORT_REBUILD', RunMapping: 'RUN_MAPPING' } as const;
interface RepairLedger { attempts: string[]; times: number[] }
const NEVER = Number.MAX_SAFE_INTEGER;
const DAY = 86400000;
const RECOVERY_PROBE_VERSION = 1;
const INPUT_MODEL_RECOVERY_PROBE_VERSION = 3;
const EMPTY_IMPORT_RECOVERY_PROBE_VERSION = 4;
const DEVICE_OFFLINE_RECOVERY_PROBE_VERSION = 5;
const INPUT_SCHEMA_CAPABILITY_RECOVERY_PROBE_VERSION = 6;
const legacyProbeReasons = new Set<string>([
  TaskSyncFailureReason.RetryHintInvalid,
  'REMOTE_TASK_SYNC_FAILED',
  'REMOTE_IMPORT_CONTEXT_CHANGED',
  'REMOTE_PROJECTION_CONTEXT_CHANGED',
  RemoteInputReason.Version,
  RemoteImportValidation.Reason,
  TaskSyncFailureReason.DeviceOffline,
  TaskSyncFailureReason.Capability,
]);
const identity = (context: TaskSyncContext): string[] => [context.owner.userId, context.owner.scopeKey, context.target, context.deviceId];

/** Scheduling hints never replace source watermarks, immutable operations or admission evidence. */
export class RemoteTaskSyncState {
  private projectionReconcileCursor = { context: '', id: '' };
  constructor(private readonly db: Database.Database, private readonly now: () => number = Date.now, private readonly random: () => number = Math.random, private readonly afterCommit?: (observer: () => void) => void) {
    db.exec(`CREATE TABLE IF NOT EXISTS remote_sync_task_state (
      owner_user_id TEXT NOT NULL,owner_scope_key TEXT NOT NULL,target_key TEXT NOT NULL,device_id TEXT NOT NULL,local_session_id TEXT NOT NULL,
      phase TEXT NOT NULL DEFAULT 'ready',next_retry_at INTEGER NOT NULL DEFAULT 0,failure_count INTEGER NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',scope TEXT NOT NULL DEFAULT 'session',fingerprint TEXT NOT NULL DEFAULT '',
      last_served_at INTEGER NOT NULL DEFAULT 0,last_progress_at INTEGER NOT NULL DEFAULT 0,pending_since INTEGER NOT NULL,
      repair_json TEXT NOT NULL DEFAULT '{"attempts":[],"times":[]}',manual_retry_at INTEGER NOT NULL DEFAULT -1,server_retry_at INTEGER NOT NULL DEFAULT 0,
      recovery_probe_version INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(owner_user_id,owner_scope_key,target_key,device_id,local_session_id));
      CREATE INDEX IF NOT EXISTS idx_remote_sync_task_due ON remote_sync_task_state(owner_user_id,owner_scope_key,target_key,device_id,phase,next_retry_at,last_served_at,local_session_id);`);
    const columns = db.prepare('PRAGMA table_info(remote_sync_task_state)').all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === 'server_retry_at')) db.transaction(() => {
      db.exec('ALTER TABLE remote_sync_task_state ADD COLUMN server_retry_at INTEGER NOT NULL DEFAULT 0');
      // An older scheduler did not distinguish server deadlines. Preserve its existing wait conservatively.
      db.exec(`UPDATE remote_sync_task_state SET server_retry_at=next_retry_at
        WHERE phase IN ('backoff','cooldown','waiting_dependency') AND next_retry_at>0;
        UPDATE remote_sync_task_state SET manual_retry_at=-1 WHERE manual_retry_at=0;`);
    })();
    if (!columns.some(column => column.name === 'recovery_probe_version')) {
      db.exec('ALTER TABLE remote_sync_task_state ADD COLUMN recovery_probe_version INTEGER NOT NULL DEFAULT 0');
    }
    for (const [name, definition] of Object.entries({ auto_probe_version: 'INTEGER NOT NULL DEFAULT 0', auto_probe_next_at: 'INTEGER NOT NULL DEFAULT 0', auto_probe_revision: 'INTEGER NOT NULL DEFAULT 0', auto_probe_json: "TEXT NOT NULL DEFAULT '{}'" })) {
      if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE remote_sync_task_state ADD COLUMN ${name} ${definition}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_remote_sync_task_auto_probe ON remote_sync_task_state(owner_user_id,owner_scope_key,target_key,device_id,phase,auto_probe_next_at,local_session_id);`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_remote_sync_task_recovery
      ON remote_sync_task_state(owner_user_id,owner_scope_key,target_key,device_id,recovery_probe_version,local_session_id);
      CREATE INDEX IF NOT EXISTS idx_remote_sync_task_retry_deadline
      ON remote_sync_task_state(owner_user_id,owner_scope_key,target_key,device_id,MAX(next_retry_at,server_retry_at),local_session_id)
      WHERE phase NOT IN ('isolated','closed');`);
    this.schemaVersionStmt = db.prepare('PRAGMA schema_version');
  }
  private report(context: TaskSyncContext, id: string, stage: string, outcome: string, reason?: string, operationId?: string): void {
    try {
      const value = this.get(context, id);
      if (!value) return;
      const expected = JSON.stringify(value);
      const telemetry = captureRemoteTelemetry({ localSessionId: id, deviceId: context.deviceId, remoteOwnerId: context.owner.userId,
        ownerScopeId: context.owner.scopeKey, operationId, operationKind: SyncTelemetry.Kind.Repair, lane: 'history' });
      emitCommittedTelemetry(this.db, telemetry, SyncTelemetry.Event.Stage, { stage, outcome, phase: value.phase,
        reason, failureScope: value.scope, failureCount: value.failure_count, retryAfterMs: Math.max(0, value.next_retry_at - this.now()) },
        () => JSON.stringify(this.get(context, id)) === expected, this.afterCommit);
    } catch { /* A diagnostic cannot affect scheduling or its transaction. */ }
  }
  private args(context: TaskSyncContext, id: string): string[] { return [...identity(context), id]; }
  get(context: TaskSyncContext, id: string): TaskSyncRecord | null {
    return prepareCached(this.db, 'SELECT * FROM remote_sync_task_state WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?').get(...this.args(context, id)) as TaskSyncRecord || null;
  }
  private ensure(context: TaskSyncContext, id: string): TaskSyncRecord {
    prepareCached(this.db, 'INSERT OR IGNORE INTO remote_sync_task_state(owner_user_id,owner_scope_key,target_key,device_id,local_session_id,pending_since,manual_retry_at,recovery_probe_version) VALUES(?,?,?,?,?,?,-1,?)').run(...this.args(context, id), this.now(), RECOVERY_PROBE_VERSION);
    return this.get(context, id)!;
  }
  eligible(context: TaskSyncContext, id: string): boolean {
    const value = this.get(context, id);
    return !value || ![TaskSyncPhase.Isolated, TaskSyncPhase.Closed].some(phase => phase === value.phase)
      && value.next_retry_at <= this.now() && value.server_retry_at <= this.now();
  }
  /** Network retry deadlines must not prevent local projection of healthy new events. */
  projectionEligible(context: TaskSyncContext, id: string): boolean {
    const value = this.get(context, id);
    if (!value || value.phase !== TaskSyncPhase.Isolated && value.phase !== TaskSyncPhase.Closed) return true;
    if (value.phase !== TaskSyncPhase.Isolated || !['REMOTE_PROJECTION_BUDGET','REMOTE_PROJECTION_PUBLICATION_INVALID'].includes(value.reason)) return false;
    // A grant is bound to the exact failure and target epoch, never inferred from a retry timestamp.
    return projectionProbeEligible(this.db, id, value.reason);
  }
  reconcileProjectionFailures(context: TaskSyncContext, canReconcile: (id: string) => boolean): void {
    if (!hasTableCached(this.db, 'remote_projection_faults')) return;
    const contextKey = JSON.stringify(identity(context));
    const cursor = this.projectionReconcileCursor.context === contextKey ? this.projectionReconcileCursor.id : '';
    const rows = prepareCached(this.db, `SELECT s.local_session_id,s.reason FROM remote_sync_task_state s
      JOIN remote_projection_faults p ON p.session_id=s.local_session_id AND p.probe_epoch=p.epoch
      JOIN remote_session_revisions r ON r.session_id=s.local_session_id AND p.published_revision=r.revision
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND phase='isolated'
        AND s.reason IN ('REMOTE_PROJECTION_BUDGET','REMOTE_PROJECTION_PUBLICATION_INVALID')
        AND NOT EXISTS(SELECT 1 FROM remote_projection_failures f WHERE f.session_id=s.local_session_id)
        AND s.local_session_id>? ORDER BY s.local_session_id LIMIT 16`)
      .all(...identity(context), cursor) as Array<{ local_session_id: string; reason: string }>;
    this.projectionReconcileCursor = { context: contextKey, id: rows.length === 16 ? rows.at(-1)!.local_session_id : '' };
    for (const row of rows) {
      try {
        const fault = projectionFault(this.db, row.local_session_id);
        if (!fault || fault.reason !== row.reason || fault.probe_epoch !== fault.epoch || !canReconcile(row.local_session_id)) continue;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && /^SQLITE_(?:CORRUPT|NOTADB|FULL|IOERR)(?:_|$)/u.test(code)) throw error;
        continue; // A task-local admission failure must not monopolize the first recovery page.
      }
      // Local publication permits remote reconciliation. Only a later cloud ACK marks the revision clean.
      prepareCached(this.db, `UPDATE remote_sync_task_state SET phase='reconciling',next_retry_at=server_retry_at
        WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=? AND phase='isolated'`)
        .run(...this.args(context,row.local_session_id));
    }
  }
  /** One compatibility probe for old, ambiguous isolation. This grants scheduling only:
   * the bridge must reconcile original operations and verify the exact remote stream. */
  reconcileLegacyFailures(context: TaskSyncContext, canReconcile: (row: SyncRow, reason: string) => boolean, limit = 50): {
    promotedIds: string[]; scanned: number; hasMore: boolean;
  } {
    const size = Math.max(1, Math.min(50, Number.isSafeInteger(limit) ? limit : 50));
    const rows = prepareCached(this.db, `SELECT * FROM remote_sync_task_state WHERE owner_user_id=? AND owner_scope_key=?
        AND target_key=? AND device_id=? AND (recovery_probe_version=0 OR recovery_probe_version=1 AND reason='REMOTE_RETRY_HINT_INVALID'
          OR recovery_probe_version>=0 AND recovery_probe_version<? AND reason=?
          OR recovery_probe_version>=0 AND recovery_probe_version<? AND reason=?
          OR recovery_probe_version>=0 AND recovery_probe_version<? AND reason=?
          OR recovery_probe_version>=0 AND recovery_probe_version<? AND reason=?) AND phase<>'ready'
        ORDER BY local_session_id LIMIT ?`).all(
          ...identity(context),
          INPUT_MODEL_RECOVERY_PROBE_VERSION, RemoteInputReason.Version,
          EMPTY_IMPORT_RECOVERY_PROBE_VERSION, RemoteImportValidation.Reason,
          DEVICE_OFFLINE_RECOVERY_PROBE_VERSION, TaskSyncFailureReason.DeviceOffline,
          INPUT_SCHEMA_CAPABILITY_RECOVERY_PROBE_VERSION, TaskSyncFailureReason.Capability,
          size + 1,
        ) as TaskSyncRecord[];
    const findRow = prepareCached(this.db, `SELECT s.* FROM remote_sync s JOIN cowork_sessions c ON c.id=s.local_id
      JOIN cowork_session_ownership o ON o.session_id=s.local_id
      WHERE s.local_id=? AND s.device_id=? AND o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed'`);
    // Admission may read the independent control ledger, which forbids access inside a
    // core transaction. Preflight it first; the transaction rechecks the exact local evidence.
    const admitted = new Map<string, string>();
    for (const value of rows.slice(0, size)) {
      if (value.phase !== TaskSyncPhase.Isolated || value.scope !== 'session' || !legacyProbeReasons.has(value.reason)) continue;
      const row = findRow.get(value.local_session_id, context.deviceId, context.owner.userId, context.owner.scopeKey) as SyncRow | undefined;
      if (!row) continue;
      try { if (canReconcile(row, value.reason)) admitted.set(value.local_session_id, JSON.stringify(row)); }
      catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && /^SQLITE_(?:CORRUPT|NOTADB|FULL|IOERR)(?:_|$)/u.test(code)) throw error;
      }
    }
    return this.db.transaction(() => {
      const promotedIds: string[] = [];
      for (const value of rows.slice(0, size)) {
        const id = value.local_session_id;
        if (JSON.stringify(this.get(context, id)) !== JSON.stringify(value)) continue;
        const row = findRow.get(id, context.deviceId, context.owner.userId, context.owner.scopeKey) as SyncRow | undefined;
        if (admitted.has(id) && (!row || admitted.get(id) !== JSON.stringify(row))) continue;
        // Mark every evaluated legacy row, including permanent/corrupt failures. A later
        // failure or restart cannot silently grant another automatic compatibility attempt.
        const probeVersion = value.reason === TaskSyncFailureReason.Capability ? INPUT_SCHEMA_CAPABILITY_RECOVERY_PROBE_VERSION
          : value.reason === TaskSyncFailureReason.DeviceOffline ? DEVICE_OFFLINE_RECOVERY_PROBE_VERSION
          : value.reason === RemoteImportValidation.Reason ? EMPTY_IMPORT_RECOVERY_PROBE_VERSION
          : value.reason === RemoteInputReason.Version ? INPUT_MODEL_RECOVERY_PROBE_VERSION
          : value.reason === TaskSyncFailureReason.RetryHintInvalid ? 2 : RECOVERY_PROBE_VERSION;
        const marked = this.db.prepare(`UPDATE remote_sync_task_state SET recovery_probe_version=?
          WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?
            AND recovery_probe_version=?`).run(probeVersion, ...this.args(context, id), value.recovery_probe_version);
        if (marked.changes !== 1 || value.phase !== TaskSyncPhase.Isolated || value.scope !== 'session'
          || !legacyProbeReasons.has(value.reason) || this.ledger(value) === null
          || !Number.isSafeInteger(value.server_retry_at) || value.server_retry_at < 0 || value.server_retry_at === NEVER
          || value.fingerprint !== createHash('sha256').update(JSON.stringify([value.scope, value.reason])).digest('hex')) continue;
        if (!row || admitted.get(id) !== JSON.stringify(row)) continue;
        const promoted = this.db.prepare(`UPDATE remote_sync_task_state SET phase='reconciling',next_retry_at=server_retry_at
          WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?
            AND phase='isolated' AND scope='session' AND reason=? AND fingerprint=? AND recovery_probe_version=?`)
          .run(...this.args(context, id), value.reason, value.fingerprint, probeVersion);
        if (promoted.changes === 1) promotedIds.push(id);
      }
      return { promotedIds, scanned: Math.min(size, rows.length), hasMore: rows.length > size };
    })();
  }
  recoveryCandidates(context: TaskSyncContext): TaskSyncRecord[] {
    return this.db.prepare(`SELECT * FROM remote_sync_task_state WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=?
      AND phase='isolated' AND scope='session' AND server_retry_at<=? AND auto_probe_next_at<=?
      ORDER BY auto_probe_next_at,local_session_id LIMIT 50`).all(...identity(context), this.now(), this.now()) as TaskSyncRecord[];
  }
  /** Reopen only the pre-fix, parked history probes for the part encoder. Preserve their request budget. */
  wakePreviousPartEncoding(context: TaskSyncContext): void {
    this.db.prepare(`UPDATE remote_sync_task_state AS t SET auto_probe_next_at=server_retry_at,auto_probe_version=2
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=?
        AND phase='isolated' AND scope='session' AND reason=? AND auto_probe_version=1
        AND EXISTS(SELECT 1 FROM remote_state f WHERE f.key='syncFailure:'||t.local_session_id
          AND CASE WHEN json_valid(f.value) THEN json_extract(f.value,'$.validation')=? AND json_extract(f.value,'$.httpStatus')=409
            AND json_extract(f.value,'$.code')=47006 AND json_extract(f.value,'$.reason')=? ELSE 0 END)
        AND EXISTS(SELECT 1 FROM remote_state i WHERE i.key='import:'||t.local_session_id
          AND CASE WHEN json_valid(i.value) THEN json_type(i.value,'$.partEncodingVersion') IS NULL ELSE 0 END)`)
      .run(...identity(context), TaskSyncFailureReason.Conflict, ImportPartHashMismatch, TaskSyncFailureReason.Conflict);
  }
  scheduleRecovery(context: TaskSyncContext, id: string): void {
    this.db.prepare(`UPDATE remote_sync_task_state SET auto_probe_next_at=MAX(server_retry_at,?),auto_probe_version=MAX(auto_probe_version,?)
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=? AND phase='isolated' AND scope='session'`)
      .run(this.now() + Math.ceil(30000 * (0.8 + this.random() * 0.4)), RemoteRecoveryPolicyVersion, ...this.args(context, id));
    this.report(context, id, SyncTelemetry.Stage.Reconcile, SyncTelemetry.Outcome.Deferred, SyncTelemetry.Reason.RetryDeferred);
  }
  wakeRecovery(context: TaskSyncContext): void {
    this.db.prepare(`UPDATE remote_sync_task_state SET auto_probe_next_at=server_retry_at WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=?
      AND phase='isolated' AND scope='session' AND auto_probe_next_at>?`).run(...identity(context), this.now());
  }
  recoveryLedger(value: TaskSyncRecord): RecoveryLedger | null {
    return this.ledger(value) === null ? null : readRecoveryLedger(value.auto_probe_json ?? '{}');
  }
  /** Caller rechecks captured core evidence in the same transaction; no independent-ledger reads here. */
  saveRecovery(context: TaskSyncContext, expected: TaskSyncRecord, ledger: RecoveryLedger | null, nextAt: number, promote = false): boolean {
    const raw = ledger ? JSON.stringify(ledger) : expected.auto_probe_json ?? '{}';
    if (ledger && !readRecoveryLedger(raw) || !Number.isSafeInteger(nextAt) || nextAt < 0) return false;
    const changed = this.db.prepare(`UPDATE remote_sync_task_state SET auto_probe_json=?,auto_probe_next_at=?,auto_probe_version=MAX(auto_probe_version,?),auto_probe_revision=auto_probe_revision+1,
      phase=CASE WHEN ? THEN 'reconciling' ELSE phase END,next_retry_at=CASE WHEN ? THEN server_retry_at ELSE next_retry_at END
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?
      AND phase=? AND reason=? AND fingerprint=? AND failure_count=? AND auto_probe_revision=? AND auto_probe_json=?`)
      .run(raw, nextAt, RemoteRecoveryPolicyVersion, promote ? 1 : 0, promote ? 1 : 0, ...this.args(context, expected.local_session_id), expected.phase,
        expected.reason, expected.fingerprint, expected.failure_count, expected.auto_probe_revision ?? 0, expected.auto_probe_json ?? '{}').changes === 1;
    if (changed && raw !== expected.auto_probe_json) {
      const round = ledger?.rounds.at(-1);
      this.report(context, expected.local_session_id, SyncTelemetry.Stage.Reconcile, round?.outcome === RecoveryOutcome.Verified ? SyncTelemetry.Outcome.Confirmed
        : round?.outcome === RecoveryOutcome.Blocked ? SyncTelemetry.Outcome.Blocked : round?.inflight ? SyncTelemetry.Outcome.Started : SyncTelemetry.Outcome.Pending,
      round?.outcome === RecoveryOutcome.Blocked ? SyncTelemetry.Reason.Guard : SyncTelemetry.Reason.Pending, round?.attemptId);
    }
    return changed;
  }
  served(context: TaskSyncContext, id: string): void {
    const now = this.now();
    prepareCached(
      this.db,
      `INSERT INTO remote_sync_task_state(owner_user_id,owner_scope_key,target_key,device_id,local_session_id,pending_since,last_served_at,manual_retry_at,recovery_probe_version)
       VALUES(?,?,?,?,?,?,?,-1,?)
       ON CONFLICT(owner_user_id,owner_scope_key,target_key,device_id,local_session_id)
       DO UPDATE SET last_served_at=excluded.last_served_at`,
    ).run(...this.args(context, id), now, now, RECOVERY_PROBE_VERSION);
  }
  defer(context: TaskSyncContext, id: string, delayMs: number): void {
    const now = this.now();
    const retryAt = Math.max(0, now + delayMs);
    prepareCached(
      this.db,
      `INSERT INTO remote_sync_task_state(owner_user_id,owner_scope_key,target_key,device_id,local_session_id,pending_since,next_retry_at,manual_retry_at,recovery_probe_version)
       VALUES(?,?,?,?,?,?,?,-1,?)
       ON CONFLICT(owner_user_id,owner_scope_key,target_key,device_id,local_session_id)
       DO UPDATE SET next_retry_at=CASE WHEN phase NOT IN ('isolated','closed')
         THEN MAX(excluded.next_retry_at,next_retry_at,server_retry_at) ELSE next_retry_at END`,
    ).run(...this.args(context, id), now, retryAt, RECOVERY_PROBE_VERSION);
  }
  /** Quit may expedite healthy local work, never a failed request or server deadline. */
  resumeLocalDeferral(context: TaskSyncContext, id: string): void {
    prepareCached(this.db, `UPDATE remote_sync_task_state SET next_retry_at=server_retry_at
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?
        AND phase='ready' AND failure_count=0`).run(...this.args(context, id));
  }
  /** A successful state query is not a publication ACK and must not reset a failure or repair budget. */
  resumeAfterVerification(context: TaskSyncContext, id: string): void {
    this.ensure(context, id);
    prepareCached(this.db, `UPDATE remote_sync_task_state SET phase=CASE WHEN server_retry_at>? THEN 'backoff' ELSE 'ready' END,
      next_retry_at=server_retry_at WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?
      AND phase='reconciling'`).run(this.now(), ...this.args(context, id));
    this.report(context, id, SyncTelemetry.Stage.Reconcile, SyncTelemetry.Outcome.Completed);
  }
  progress(context: TaskSyncContext, id: string, complete = false): void {
    const value = this.ensure(context, id);
    if (value.phase === TaskSyncPhase.Closed) return;
    const ledger = this.ledger(value);
    // Only confirmed publication clears unresolved repair facts, not a heartbeat or a source edit.
    if (complete && ledger) ledger.attempts = [];
    if (complete) {
      const recovery = readRecoveryLedger(value.auto_probe_json ?? '{}');
      if (recovery) { recovery.rounds = []; this.db.prepare('UPDATE remote_sync_task_state SET auto_probe_json=?,auto_probe_revision=auto_probe_revision+1 WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?').run(JSON.stringify(recovery), ...this.args(context, id)); }
    }
    this.db.prepare(`UPDATE remote_sync_task_state SET failure_count=0,last_progress_at=?,next_retry_at=server_retry_at,
      phase=?,reason=CASE WHEN ? THEN '' ELSE reason END,repair_json=? WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?`)
      .run(this.now(), value.server_retry_at > this.now() ? TaskSyncPhase.Backoff
          : !complete && value.phase === TaskSyncPhase.Repairing ? TaskSyncPhase.Repairing : TaskSyncPhase.Ready, complete ? 1 : 0,
        ledger ? JSON.stringify(ledger) : value.repair_json, ...this.args(context, id));
    const recovered = complete && (value.failure_count > 0 || value.phase !== TaskSyncPhase.Ready || Boolean(value.reason));
    this.report(context, id, SyncTelemetry.Stage.TaskState, recovered ? SyncTelemetry.Outcome.Recovered : SyncTelemetry.Outcome.Completed);
  }
  fail(context: TaskSyncContext, id: string, failure: TaskSyncFailure): TaskSyncRecord {
    const value = this.ensure(context, id), now = this.now();
    if (value.phase === TaskSyncPhase.Closed) return value;
    const fingerprint = createHash('sha256').update(JSON.stringify([failure.scope, failure.reason])).digest('hex');
    const count = value.failure_count + 1;
    let phase = failure.phase;
    if (phase === TaskSyncPhase.Isolated) {
      const recovery = readRecoveryLedger(value.auto_probe_json ?? '{}');
      if (recovery?.rounds.at(-1)?.outcome === RecoveryOutcome.Verified) {
        recovery.rounds.at(-1)!.outcome = RecoveryOutcome.Blocked;
        this.db.prepare('UPDATE remote_sync_task_state SET auto_probe_json=?,auto_probe_revision=auto_probe_revision+1 WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?').run(JSON.stringify(recovery), ...this.args(context, id));
      }
    }
    const validWait = failure.retryAfterMs !== undefined && Number.isSafeInteger(failure.retryAfterMs) && failure.retryAfterMs >= 0;
    const serverRetryAt = Math.max(value.server_retry_at, validWait ? Math.min(NEVER, now + failure.retryAfterMs!) : 0);
    if (phase === 'backoff' && count >= 5) phase = 'cooldown';
    const delay = phase === 'cooldown' || phase === 'waiting_dependency' ? 900000 + Math.floor(this.random() * 180000)
      : [30000, 60000, 120000, 300000][Math.min(3, count - 1)] * (0.8 + this.random() * 0.4);
    const retry = ['isolated', 'closed'].includes(phase) ? NEVER : Math.max(serverRetryAt, Math.min(NEVER, Math.ceil(now + delay)));
    this.db.prepare(`UPDATE remote_sync_task_state SET phase=?,next_retry_at=?,failure_count=?,reason=?,scope=?,fingerprint=?,server_retry_at=?,recovery_probe_version=?
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?`)
      .run(phase, retry, count, failure.reason.slice(0, 160), failure.scope, fingerprint, serverRetryAt,
        Math.max(
          value.recovery_probe_version,
          failure.reason === TaskSyncFailureReason.Capability ? INPUT_SCHEMA_CAPABILITY_RECOVERY_PROBE_VERSION
            : failure.reason === TaskSyncFailureReason.DeviceOffline ? DEVICE_OFFLINE_RECOVERY_PROBE_VERSION
            : failure.reason === RemoteImportValidation.Reason ? EMPTY_IMPORT_RECOVERY_PROBE_VERSION
            : failure.reason === RemoteInputReason.Version ? INPUT_MODEL_RECOVERY_PROBE_VERSION
            : RECOVERY_PROBE_VERSION,
        ), ...this.args(context, id));
    this.report(context, id, SyncTelemetry.Stage.TaskState,
      phase === TaskSyncPhase.Isolated ? SyncTelemetry.Outcome.Blocked : SyncTelemetry.Outcome.Deferred,
      failure.reason);
    return this.get(context, id)!;
  }
  private ledger(value: TaskSyncRecord): RepairLedger | null {
    try {
      if (value.repair_json.length > 4096) return null;
      const parsed = JSON.parse(value.repair_json);
      if (!Array.isArray(parsed.attempts) || parsed.attempts.length > 8 || !parsed.attempts.every((key: unknown) => typeof key === 'string' && /^[a-f0-9]{64}$/u.test(key))
        || !Array.isArray(parsed.times) || parsed.times.length > 2 || !parsed.times.every((time: unknown) => typeof time === 'number' && Number.isSafeInteger(time) && time >= 0)) return null;
      return { attempts: parsed.attempts, times: parsed.times.filter((time: number) => time > this.now() - DAY) };
    } catch { return null; }
  }
  reserveRepair(context: TaskSyncContext, id: string, reason: string): boolean {
    const reserved = this.db.transaction(() => {
      const value = this.ensure(context, id), ledger = this.ledger(value);
      const key = createHash('sha256').update(reason).digest('hex');
      if (!ledger || value.phase === TaskSyncPhase.Closed || value.scope === 'device' || value.server_retry_at > this.now() || ledger.attempts.includes(key) || ledger.attempts.length >= 8 || ledger.times.length >= 2) {
        return false;
      }
      ledger.attempts.push(key); ledger.times.push(this.now());
      this.db.prepare(`UPDATE remote_sync_task_state SET phase='repairing',next_retry_at=0,repair_json=?
        WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?`)
        .run(JSON.stringify(ledger), ...this.args(context, id));
      return true;
    })();
    this.report(context, id, SyncTelemetry.Stage.Repair, reserved ? SyncTelemetry.Outcome.Started : SyncTelemetry.Outcome.Blocked,
      reserved ? reason : SyncTelemetry.Reason.RetryBudget);
    return reserved;
  }
  private canRetry(value: TaskSyncRecord, now: number): boolean {
    return displayTaskCanRetry(value, now);
  }
  manualRetry(context: TaskSyncContext, id: string): boolean {
    const admitted = this.db.transaction(() => {
      const value = this.ensure(context, id), now = this.now();
      const automatic = recoveryDisplay(value.auto_probe_json ?? '{}', now);
      if (!this.canRetry(value, now) || !readRecoveryLedger(value.auto_probe_json ?? '{}') || automatic?.state === RemoteSyncRecoveryState.Checking || automatic?.state === RemoteSyncRecoveryState.Recovering) {
        return false;
      }
      this.db.prepare(`UPDATE remote_sync_task_state SET phase='reconciling',next_retry_at=server_retry_at,manual_retry_at=?
        WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?`).run(now, ...this.args(context, id));
      this.grantImportRebuild(context, id, value);
      return true;
    })();
    this.report(context, id, SyncTelemetry.Stage.ManualRetry, admitted ? SyncTelemetry.Outcome.Started : SyncTelemetry.Outcome.Blocked,
      admitted ? undefined : SyncTelemetry.Reason.Guard);
    return admitted;
  }
  /**
   * A task isolated because its single import rebuild was spent stays blocked until a publication ACK, which an
   * isolated task can never produce. An explicit retry (rate limited by manualRetry) releases exactly that one
   * key. The 24-hour cap on repair reservations and the server-confirmed discard evidence still apply, so this
   * cannot create an unattended rebuild loop.
   */
  private grantImportRebuild(context: TaskSyncContext, id: string, value: TaskSyncRecord): void {
    if (value.phase !== TaskSyncPhase.Isolated || value.reason !== TaskSyncFailureReason.ImportRebuildLimit) return;
    const ledger = this.ledger(value);
    const key = createHash('sha256').update(TaskRepairReason.ImportRebuild).digest('hex');
    if (!ledger || !ledger.attempts.includes(key)) return;
    ledger.attempts = ledger.attempts.filter(attempt => attempt !== key);
    this.db.prepare(`UPDATE remote_sync_task_state SET repair_json=?
      WHERE owner_user_id=? AND owner_scope_key=? AND target_key=? AND device_id=? AND local_session_id=?`).run(JSON.stringify(ledger), ...this.args(context, id));
  }
  candidates(context: TaskSyncContext, limit = 50, preferred: string[] = [], importsFull = false, include?: (sessionId: string) => boolean): SyncRow[] {
    const rows = this.pendingCandidates(context, limit, false, preferred, importsFull, include);
    if (!preferred.length || importsFull) return rows;
    // Keep existing imports on the bounded page, then offer a free slot to a decision first.
    const priority = new Set(preferred);
    return rows.sort((a, b) => Number(priority.has(b.local_id)) - Number(priority.has(a.local_id)));
  }
  /** A future deadline uses the same pending/admission scope without granting early eligibility. */
  nextRetryAt(context: TaskSyncContext, importsFull = false, include?: (sessionId: string) => boolean): number | null {
    return this.pendingCandidates(context, 1, true, [], importsFull, include)[0]?.retry_at ?? null;
  }
  private hasSessionUpdatedAtColumn = false;
  private readonly schemaVersionStmt: Database.Statement;
  private admissionTablesCache: { version: number; ready: boolean } | null = null;
  private hasAdmissionTables(): boolean {
    const version = (this.schemaVersionStmt.get() as { schema_version: number }).schema_version;
    if (this.admissionTablesCache && this.admissionTablesCache.version === version) {
      return this.admissionTablesCache.ready;
    }
    const count = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('remote_sync_session_admissions','remote_sync_admission_evidence','remote_sync_targets')").all().length;
    const ready = count === 3;
    this.admissionTablesCache = { version, ready };
    return ready;
  }
  private hasSessionUpdatedAt(): boolean {
    if (this.hasSessionUpdatedAtColumn) return true;
    const cols = this.db.prepare('PRAGMA table_info(cowork_sessions)').all() as Array<{ name: string }>;
    this.hasSessionUpdatedAtColumn = cols.some(col => col.name === 'updated_at');
    return this.hasSessionUpdatedAtColumn;
  }
  private pendingCandidates(context: TaskSyncContext, limit: number, future: boolean, preferred: string[] = [], importsFull = false, include?: (sessionId: string) => boolean): Array<SyncRow & { retry_at: number }> {
    const needsAdmission = this.hasAdmissionTables() ? `OR EXISTS(SELECT 1 FROM remote_sync_session_admissions a
      JOIN remote_sync_targets target ON target.target_id=a.target_id AND target.owner_user_id=o.owner_user_id AND target.owner_scope_key=o.owner_scope_key
      WHERE a.target_id=? AND a.local_session_id=s.local_id AND a.owner_user_id=o.owner_user_id AND a.owner_scope_key=o.owner_scope_key
        AND (a.admission<>'verified' OR a.device_id<>?))
      OR EXISTS(SELECT 1 FROM remote_sync_admission_evidence e JOIN remote_sync_targets target ON e.archive_id='admission:'||target.target_id
        AND target.owner_user_id=o.owner_user_id AND target.owner_scope_key=o.owner_scope_key
        WHERE e.archive_id=? AND e.table_name='remote_sync' AND e.row_key=s.local_id
        AND NOT EXISTS(SELECT 1 FROM remote_sync_session_admissions a WHERE a.target_id=? AND a.local_session_id=s.local_id
          AND a.owner_user_id=o.owner_user_id AND a.owner_scope_key=o.owner_scope_key AND a.device_id=? AND a.admission='verified'))` : '';
    const admissionArgs = needsAdmission ? [context.target, context.deviceId, `admission:${context.target}`, context.target, context.deviceId] : [];
    const publicationAllowed = remotePublicationPendingSql(this.db, context.owner, context.target, 's.local_id');
    const suppressedSql = cloudSyncUploadSuppressedSessionSql(this.db, 's.local_id');
    const suppressedClause = suppressedSql === '0' ? '' : `AND NOT (${suppressedSql})`;
    const deadline = 'MAX(t.next_retry_at,t.server_retry_at)';
    const useUpdatedAt = !future && this.hasSessionUpdatedAt();
    const source = future ? `remote_sync_task_state t INDEXED BY idx_remote_sync_task_retry_deadline
      JOIN remote_sync s ON s.local_id=t.local_session_id
      JOIN cowork_session_ownership o ON o.session_id=s.local_id AND o.owner_user_id=t.owner_user_id AND o.owner_scope_key=t.owner_scope_key`
      : `remote_sync s JOIN cowork_session_ownership o ON o.session_id=s.local_id
      LEFT JOIN remote_sync_task_state t ON t.owner_user_id=o.owner_user_id AND t.owner_scope_key=o.owner_scope_key
        AND t.target_key=? AND t.device_id=? AND t.local_session_id=s.local_id
      LEFT JOIN remote_session_revisions r ON r.session_id=s.local_id
      ${useUpdatedAt ? 'LEFT JOIN cowork_sessions c ON c.id=s.local_id' : ''}`;
    const scope = future ? 't.target_key=? AND t.device_id=? AND t.owner_user_id=? AND t.owner_scope_key=?'
      : 'o.owner_user_id=? AND o.owner_scope_key=?';
    const eligibility = future ? `t.phase NOT IN ('isolated','closed') AND ${deadline}>? AND ${deadline}<?
      AND NOT EXISTS(SELECT 1 FROM remote_state closed WHERE closed.key='deletionClosed:'||s.local_id)`
      : "t.phase IS NULL OR (t.phase NOT IN ('isolated','closed') AND t.next_retry_at<=? AND t.server_retry_at<=?)";
    const orderClause = future
      ? `${deadline},t.local_session_id`
      : useUpdatedAt
        ? 'CASE WHEN COALESCE(t.last_served_at,0)=0 THEN 0 ELSE 1 END,CASE WHEN COALESCE(t.last_served_at,0)=0 THEN -COALESCE(c.updated_at,0) ELSE t.last_served_at END,COALESCE(r.dirty_at,0),s.local_id'
        : 'COALESCE(t.last_served_at,0),COALESCE(r.dirty_at,0),s.local_id';
    const savedImport = "EXISTS(SELECT 1 FROM remote_state i WHERE i.key='import:'||s.local_id)";
    const priority = preferred.length
      ? `CASE WHEN ${savedImport} THEN 0 WHEN s.local_id IN (SELECT value FROM json_each(?)) THEN 1 ELSE 2 END,` : '';
    const bounded = Math.max(1, Math.min(50, Number.isFinite(limit) ? Math.floor(limit) : 50));
    const fromAndWhere = `FROM ${source}
      WHERE ${scope} AND o.ownership_status='confirmed' AND (${eligibility})
        AND (((s.needs_snapshot=1 OR s.source_seq>s.ack_seq OR EXISTS(SELECT 1 FROM remote_dirty d WHERE d.session_id=s.local_id)
          OR EXISTS(SELECT 1 FROM remote_state x WHERE x.key='import:'||s.local_id OR x.key='syncFailure:'||s.local_id))
          ${importsFull ? `AND (s.needs_snapshot=0 OR ${savedImport})` : ''})
          OR t.phase='reconciling' ${needsAdmission})
        AND ${publicationAllowed.sql}
        ${suppressedClause}
      ORDER BY ${priority}${orderClause}`;
    const args = [context.target, context.deviceId, context.owner.userId, context.owner.scopeKey, this.now(), future ? NEVER : this.now(), ...admissionArgs, ...publicationAllowed.params, ...(preferred.length ? [JSON.stringify(preferred)] : [])];
    if (!include) {
      return prepareCached(this.db, `SELECT s.*,${deadline} AS retry_at ${fromAndWhere} LIMIT ?`).all(...args, bounded) as Array<SyncRow & { retry_at: number }>;
    }
    // Always complete SQLite reads before invoking `include`, which may lazily open the
    // sidecar control ledger and write its core locator table on the same connection.
    const pageSize = Math.max(bounded, 100);
    const firstPage = prepareCached(this.db, `SELECT s.*,${deadline} AS retry_at ${fromAndWhere} LIMIT ?`).all(...args, pageSize) as Array<SyncRow & { retry_at: number }>;
    const results: Array<SyncRow & { retry_at: number }> = [];
    const seen = new Set<string>();
    for (const row of firstPage) {
      seen.add(row.local_id);
      if (!include(row.local_id)) continue;
      results.push(row);
      if (results.length >= bounded) return results;
    }
    if (firstPage.length < pageSize) return results;
    // If every row in the first page was skipped (e.g. adopted by availability),
    // scan ordered IDs once in a single query instead of quadratic OFFSET pagination.
    const remaining = prepareCached(this.db, `SELECT s.local_id,${deadline} AS retry_at ${fromAndWhere}`).all(...args) as Array<{ local_id: string; retry_at: number }>;
    const rowStmt = prepareCached(this.db, 'SELECT * FROM remote_sync WHERE local_id=?');
    for (const item of remaining) {
      if (seen.has(item.local_id)) continue;
      seen.add(item.local_id);
      if (!include(item.local_id)) continue;
      const syncRow = rowStmt.get(item.local_id) as SyncRow | undefined;
      if (!syncRow) continue;
      results.push({ ...syncRow, retry_at: item.retry_at });
      if (results.length >= bounded) break;
    }
    return results;
  }
  health(context: TaskSyncContext, admitted: (sessionId: string) => boolean = () => true,
    visible: (sessionId: string) => boolean = () => true): TaskSyncHealth {
    return readRemoteDisplayTaskHealth(this.db, context, admitted, visible, this.now());
  }
}
