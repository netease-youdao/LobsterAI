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
    lookup: db.prepare(`SELECT wait_count,wait_until FROM availability_requests
      WHERE scope=? AND local_id=? AND wait_key=? AND resolution_receipt IS NULL
      ORDER BY wait_until DESC LIMIT 1`),
    postpone: db.prepare(`UPDATE availability_requests SET wait_key=?, wait_until=?, wait_count=?
      WHERE key=? AND scope=? AND local_id=? AND lane='live' AND resolution_receipt IS NULL`),
    resume: db.prepare(`UPDATE availability_requests SET wait_key=NULL, wait_until=NULL, wait_count=NULL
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
    return this.sql.lookup.get(state.scope, state.localId, key) as { wait_count: number; wait_until: number } | undefined;
  }

  private waiting(state: AvailabilitySession, reason: Conflict, id?: string): boolean {
    const row = this.read(state, dependency(state, reason, id));
    if (!row) return false;
    // The first missing-run response invalidates this hash. A new committed
    // ACK releases the wait immediately. Repeated contradictions must cool down.
    if (reason === LiveConflict.Run && row.wait_count === 1 && Object.hasOwn(state.records, `run.updated:${id}`)) return false;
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
      return !request.attempted || this.waiting(state, LiveConflict.Paused, request.key);
    }
    const run = request.body.payload?.runId;
    return typeof run === 'string' && !!run && this.waiting(state, LiveConflict.Run, run);
  }

  defer(state: AvailabilitySession, request: AvailabilityRequest, reason: Conflict, retryAfterMs = 0): void {
    const id = reason === LiveConflict.Run ? request.body.payload.runId : reason === LiveConflict.Paused ? request.key : '';
    const key = dependency(state, reason, id);
    const count = Math.min(Delays.length, (this.read(state, key)?.wait_count ?? 0) + 1);
    const delay = Math.min(MaxDelay, Math.max(retryAfterMs, reason === LiveConflict.Paused ? Delays.at(-1)! : Delays[count - 1]));
    const saved = this.sql.postpone.run(key, Date.now() + delay, count, request.key, state.scope, state.localId);
    if (saved.changes && count === 1) remoteDiagnosticLog('remote.sync.task_deferred', {
      operationId: request.key, localSessionId: state.localId, lane: request.historyRepair ? 'history' : 'live',
      reason, retryAfterMs: delay,
    }, 'warn');
  }
}
