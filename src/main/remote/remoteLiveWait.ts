import type Database from 'better-sqlite3';

import type { AvailabilityRequest, AvailabilitySession, RemoteAvailabilityStore } from './remoteAvailabilityStore';
import { remoteDiagnosticLog } from './remoteSyncLog';

export const LiveConflict = {
  Run: 'LIVE_RUN_FACT_REQUIRED',
  Deletion: 'DELETE_PENDING',
  Paused: 'REMOTE_HISTORY_REPAIR_PAUSED',
} as const;
type Conflict = typeof LiveConflict[keyof typeof LiveConflict];
const Delays = [30_000, 120_000, 300_000];
const MaxDelay = 600_000;

export function liveConflict(error: unknown): Conflict | undefined {
  if (error instanceof Error && error.message === LiveConflict.Paused) return LiveConflict.Paused;
  const failure = error as { httpStatus?: number; code?: number; data?: { reasonDetail?: unknown } } | null;
  if (failure?.httpStatus !== 409) return;
  if (failure.code === 47130 && failure.data?.reasonDetail === LiveConflict.Deletion) return LiveConflict.Deletion;
  if (failure.code === 47003 && failure.data?.reasonDetail === LiveConflict.Run) return LiveConflict.Run;
}

function prepare(db: Database.Database) {
  return {
    lookup: db.prepare(`SELECT wait_count,wait_until,wait_not_before FROM availability_requests
      WHERE scope=? AND local_id=? AND wait_key=? AND resolution_receipt IS NULL
      ORDER BY wait_until DESC LIMIT 1`),
    count: db.prepare(`SELECT COUNT(*) AS count FROM availability_requests
      WHERE scope=? AND local_id=? AND wait_key=? AND resolution_receipt IS NULL`),
    postpone: db.prepare(`UPDATE availability_requests SET wait_key=?, wait_until=?, wait_count=?, wait_not_before=?
      WHERE key=? AND scope=? AND local_id=? AND lane='live' AND resolution_receipt IS NULL`),
    share: db.prepare(`UPDATE availability_requests SET wait_key=?, wait_until=?, wait_count=?, wait_not_before=?
      WHERE key=? AND scope=? AND local_id=? AND lane='live' AND resolution_receipt IS NULL AND wait_key IS NULL`),
    extend: db.prepare(`UPDATE availability_requests SET wait_until=?, wait_count=?, wait_not_before=?
      WHERE scope=? AND local_id=? AND wait_key=? AND resolution_receipt IS NULL`),
    resume: db.prepare(`UPDATE availability_requests SET wait_key=NULL, wait_until=NULL, wait_count=NULL, wait_not_before=NULL
      WHERE scope=? AND local_id=? AND wait_key=? AND resolution_receipt IS NULL`),
  };
}

function dependency(state: AvailabilitySession, reason: Conflict, id = ''): string {
  return JSON.stringify([state.sessionId, state.writerGeneration, state.controlEpoch, reason, id]);
}

/** A delay can suppress work, never authorize a write. The associated request
 * owns the wait, so normal receipt, resolution and deletion cleanup retire it. */
export class RemoteLiveWait {
  private cached?: ReturnType<typeof prepare>;
  constructor(private readonly ledger: RemoteAvailabilityStore) {}

  private get sql() {
    const db = this.ledger.db;
    if (this.cached?.lookup.database !== db) this.cached = prepare(db);
    return this.cached;
  }

  private read(state: AvailabilitySession, key: string) {
    return this.sql.lookup.get(state.scope, state.localId, key) as { wait_count: number; wait_until: number; wait_not_before: number | null } | undefined;
  }

  blockedOperations(state: AvailabilitySession, runId: string): number {
    const key = dependency(state, LiveConflict.Run, runId);
    return (this.sql.count.get(state.scope, state.localId, key) as { count: number }).count;
  }

  private hasRunReceipt(state: AvailabilitySession, id: string): boolean {
    const key = `run.updated:${id}`;
    return Object.hasOwn(this.ledger.controlHashes(state, [key]), key);
  }

  private waiting(state: AvailabilitySession, reason: Conflict, id?: string): boolean {
    const row = this.read(state, dependency(state, reason, id));
    if (!row) return false;
    // A fresh run ACK can release local backoff, but cannot waive an explicit service deadline.
    if (row.wait_not_before !== null && Number.isSafeInteger(row.wait_not_before)
      && row.wait_not_before <= row.wait_until && row.wait_not_before > Date.now()) return true;
    // The first missing-run response invalidates this hash. A new committed
    // ACK releases the wait immediately. Repeated contradictions must cool down.
    if (reason === LiveConflict.Run && row.wait_count === 1 && id && this.hasRunReceipt(state, id)) return false;
    const remaining = row.wait_until - Date.now();
    return remaining > 0 && remaining <= MaxDelay;
  }

  deleting(state: AvailabilitySession): boolean {
    return this.waiting(state, LiveConflict.Deletion);
  }

  cancelled(state: AvailabilitySession): boolean {
    return this.sql.resume.run(state.scope, state.localId, dependency(state, LiveConflict.Deletion)).changes > 0;
  }

  blocked(state: AvailabilitySession, request: AvailabilityRequest, paused: boolean): boolean {
    if (paused && (request.historyRepair || request.body.historyRepair)) {
      if (!request.attempted || this.waiting(state, LiveConflict.Paused, request.key)) return true;
    }
    const run = request.body.payload?.runId;
    return typeof run === 'string' && !!run && this.waiting(state, LiveConflict.Run, run);
  }

  /** Keep the same deadline if a sibling publication is resolved, superseded or removed first. */
  shareRunWait(state: AvailabilitySession, request: AvailabilityRequest): void {
    const run = request.body.payload?.runId;
    if (!run || request.body.sessionId !== state.sessionId || request.body.writerGeneration !== state.writerGeneration) return;
    const key = dependency(state, LiveConflict.Run, run);
    const row = this.read(state, key);
    if (row && this.sql.share.run(key, row.wait_until, row.wait_count, row.wait_not_before, request.key, state.scope, state.localId).changes) {
      const count = this.blockedOperations(state, run);
      if ((count & (count - 1)) === 0) remoteDiagnosticLog('remote.sync.task_deferred', {
        localSessionId: state.localId, runId: run, lane: request.historyRepair ? 'history' : 'live',
        count, nextRetryAt: row.wait_until, retryAttempt: row.wait_count,
      }, 'warn');
    }
  }

  defer(state: AvailabilitySession, request: AvailabilityRequest, reason: Conflict, retryAfterMs = 0): void {
    const id = reason === LiveConflict.Run ? request.body.payload.runId : reason === LiveConflict.Paused ? request.key : '';
    const key = dependency(state, reason, id);
    const previous = this.read(state, key);
    // Without a visible local run we cannot invalidate an old ACK. It is not new evidence.
    const cached = reason === LiveConflict.Run && this.hasRunReceipt(state, id);
    const count = Math.min(Delays.length, Math.max(cached ? 2 : 1, (previous?.wait_count ?? 0) + 1));
    const now = Date.now();
    const hinted = Number.isSafeInteger(retryAfterMs) && retryAfterMs > 0 && retryAfterMs <= Number.MAX_SAFE_INTEGER - now;
    const floor = Math.max(previous?.wait_not_before ?? 0, hinted ? now + retryAfterMs : 0);
    const delay = Math.max(floor - now, reason === LiveConflict.Paused ? Delays.at(-1)! : Delays[count - 1]);
    const until = now + delay;
    const saved = this.ledger.db.transaction(() => {
      const result = this.sql.postpone.run(key, until, count, floor || null, request.key, state.scope, state.localId);
      if (result.changes && previous && reason === LiveConflict.Run)
        this.sql.extend.run(until, count, floor || null, state.scope, state.localId, key);
      return result.changes;
    })();
    if (saved && !previous) remoteDiagnosticLog('remote.sync.task_deferred', {
      operationId: request.key, localSessionId: state.localId, lane: request.historyRepair ? 'history' : 'live',
      reason, retryAfterMs: delay, retryAttempt: count,
      ...(reason === LiveConflict.Run ? { runId: id, count: this.blockedOperations(state, id) } : {}),
    }, 'warn');
  }
}
