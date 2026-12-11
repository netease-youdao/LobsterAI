import { Worker } from 'worker_threads';

import { remoteLogMessage } from './remoteSyncLog';
import { SyncTelemetry } from './remoteSyncTelemetry';
import { captureRemoteTelemetry } from './remoteTelemetry';

const DEFAULT_HEALTH_TTL_MS = 5 * 60_000;
const DEFAULT_VERIFY_TIMEOUT_MS = 30_000;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;
const TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export const REMOTE_EXECUTION_HEALTH_TABLES = [
  'cowork_sessions',
  'cowork_session_ownership',
  'remote_state',
  'remote_sync',
  'remote_corrupt_state',
  'remote_run_isolation',
  'local_execution_dispatch',
  'local_execution_origin',
  'remote_decision_bindings',
  'remote_question_bindings',
  'remote_ownership_pending',
  'remote_source_owner',
  'remote_write_context',
  'remote_session_revisions',
  'remote_sync_targets',
  'remote_sync_target_active',
  'remote_sync_target_aliases',
  'remote_sync_admission_jobs',
  'remote_sync_session_admissions',
  'remote_sync_admission_control_barriers',
  'remote_control_ledger_locator',
  'remote_history_profile',
  'remote_history_migrations',
  'remote_publication_origins',
  'remote_publication_routes',
  'remote_publication_policy',
  'remote_publication_legacy_targets',
  'remote_session_deletion_sync',
] as const;

const DatabaseHealthMode = {
  Full: 'full',
  Targeted: 'targeted',
} as const;

const DatabaseHealthFailureReason = {
  QuickCheckFailed: 'quick_check_failed',
  SqliteError: 'sqlite_error',
  Timeout: 'timeout',
  WorkerError: 'worker_error',
  WorkerExit: 'worker_exit',
} as const;
type DatabaseHealthFailureReason = typeof DatabaseHealthFailureReason[keyof typeof DatabaseHealthFailureReason];

export interface RemoteDatabaseHealthOptions {
  ttlMs?: number;
  timeoutMs?: number;
  busyTimeoutMs?: number;
  /** Verify sqlite_schema and these existing tables via PRAGMA quick_check(<table>) instead of scanning unrelated payload tables. */
  tables?: readonly string[];
}

interface WorkerHealthResult {
  ok: boolean;
  reason?: DatabaseHealthFailureReason;
  sqliteCode?: string;
  table?: string;
}

/** A short-lived read-only worker retains the real SQLite corruption check off the UI thread. */
export class RemoteDatabaseHealth {
  private verifiedAt = 0;
  private healthy = false;
  private closed = false;
  private pending: Promise<boolean> | null = null;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  private readonly busyTimeoutMs: number;
  private readonly tables: readonly string[];
  constructor(private database: string, options: RemoteDatabaseHealthOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_HEALTH_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS;
    this.busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    const requested = options.tables ?? [];
    for (const table of requested) {
      if (!TABLE_NAME.test(table)) throw new Error(`Invalid database health table name: ${table}`);
    }
    this.tables = [...requested];
  }
  current(): boolean { return !this.closed && this.healthy && Date.now() - this.verifiedAt < this.ttlMs; }
  invalidate(): void { this.healthy = false; this.verifiedAt = 0; }
  async close(): Promise<void> {
    this.closed = true;
    await this.pending;
  }
  verify(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    if (this.current()) return Promise.resolve(true);
    if (this.pending) return this.pending;
    const telemetry = captureRemoteTelemetry({ domain: 'database_health' });
    const previous = this.verifiedAt ? (this.healthy ? 'ready' : 'blocked') : 'unknown';
    const startedAt = Date.now();
    const mode = this.tables.length > 0 ? DatabaseHealthMode.Targeted : DatabaseHealthMode.Full;
    const work = new Promise<boolean>(resolve => {
      const worker = new Worker(`
        const { parentPort, workerData } = require('worker_threads');
        const Database = require(workerData.sqlite);
        let db;
        try {
          db = new Database(workerData.database, { readonly: true, fileMustExist: true, timeout: workerData.busyTimeoutMs });
          const configured = Array.isArray(workerData.tables) ? workerData.tables : [];
          let result;
          if (configured.length > 0) {
            if (db.pragma('quick_check("sqlite_schema")', { simple: true }) !== 'ok') {
              result = { ok: false, reason: 'quick_check_failed', table: 'sqlite_schema' };
            } else {
              const present = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all());
              const targets = configured.filter(name => present.has(name));
              if (targets.length === 0) {
                const ok = db.pragma('quick_check(1)', { simple: true }) === 'ok';
                result = ok ? { ok: true } : { ok: false, reason: 'quick_check_failed' };
              } else {
                result = { ok: true };
                for (const table of targets) {
                  if (db.pragma('quick_check("' + table + '")', { simple: true }) !== 'ok') {
                    result = { ok: false, reason: 'quick_check_failed', table };
                    break;
                  }
                }
              }
            }
          } else {
            const ok = db.pragma('quick_check(1)', { simple: true }) === 'ok';
            result = ok ? { ok: true } : { ok: false, reason: 'quick_check_failed' };
          }
          parentPort.postMessage(result);
        } catch (error) {
          const sqliteCode = error && typeof error.code === 'string' ? error.code : undefined;
          parentPort.postMessage({ ok: false, reason: 'sqlite_error', ...(sqliteCode ? { sqliteCode } : {}) });
        } finally { if (db && db.open) db.close(); }
      `, {
        eval: true,
        workerData: {
          database: this.database,
          sqlite: require.resolve('better-sqlite3'),
          busyTimeoutMs: this.busyTimeoutMs,
          tables: this.tables,
        },
      });
      let finished = false;
      const finish = (healthy: boolean, reason?: DatabaseHealthFailureReason, sqliteCode?: string, table?: string): void => {
        if (finished) return; finished = true;
        clearTimeout(timer);
        const effectiveHealthy = !this.closed && healthy;
        this.healthy = effectiveHealthy; this.verifiedAt = Date.now();
        const state = effectiveHealthy ? 'ready' : 'blocked';
        if (!effectiveHealthy && !this.closed) {
          remoteLogMessage('warn', '[RemoteSync] Execution database health check failed', {
            mode,
            reason: reason ?? DatabaseHealthFailureReason.QuickCheckFailed,
            ...(sqliteCode ? { sqliteCode } : {}),
            ...(table ? { table } : {}),
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
        }
        if (state !== previous) telemetry.emit(SyncTelemetry.Event.Admission,
          { fromState: previous, toState: state, reason: effectiveHealthy ? SyncTelemetry.Reason.None : SyncTelemetry.Reason.DatabaseUnknown });
        void worker.terminate().then(() => resolve(effectiveHealthy), () => resolve(false));
      };
      const timer = setTimeout(() => finish(false, DatabaseHealthFailureReason.Timeout), this.timeoutMs);
      timer.unref?.();
      worker.once('message', (result: WorkerHealthResult | boolean) => {
        if (typeof result === 'boolean') {
          finish(result, result ? undefined : DatabaseHealthFailureReason.QuickCheckFailed);
          return;
        }
        finish(result?.ok === true, result?.reason, result?.sqliteCode, result?.table);
      });
      worker.once('error', () => finish(false, DatabaseHealthFailureReason.WorkerError));
      worker.once('exit', code => { if (code !== 0) finish(false, DatabaseHealthFailureReason.WorkerExit); });
    }).catch(error => {
      telemetry.emit(SyncTelemetry.Event.Admission,
        { fromState: previous, toState: 'blocked', reason: SyncTelemetry.Reason.WorkerFailed });
      throw error;
    }).finally(() => { if (this.pending === work) this.pending = null; });
    this.pending = work; return work;
  }
}
