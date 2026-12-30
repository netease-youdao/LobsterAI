import { connectionRetryAfterMs } from './remoteConnectionRecovery';
import { remoteDiagnosticLog } from './remoteSyncLog';

export const RemoteSyncRepairProtocol = {
  Capability: 'sync_repair_candidates_v1', Header: 'X-Remote-Sync-Repair',
  Path: '/sync-repair-candidates', Limit: 20, SparseLimit: 50,
} as const;
export const RemoteSyncRepairKind = { Starts: 'starts', Initial: 'initial' } as const;
export const RemoteSyncRepairReason = {
  Missing: 'RUN_EVIDENCE_MISSING', Pending: 'RUN_TERMINAL_PENDING',
  Snapshot: 'FIRST_SNAPSHOT_PENDING', Expired: 'IMPORT_EXPIRED',
} as const;
type Kind = typeof RemoteSyncRepairKind[keyof typeof RemoteSyncRepairKind];
export interface RemoteSyncRepairCandidate {
  kind: Kind;
  sessionId: string;
  commandId: string | null;
  runId: string | null;
  statusVersion: string | null;
  reason: typeof RemoteSyncRepairReason[keyof typeof RemoteSyncRepairReason];
}

interface Dependencies {
  context(): { scope: string; deviceId: string } | null;
  request(path: string): Promise<unknown>;
  publish(candidate: RemoteSyncRepairCandidate): void;
}
interface Query { kind: Kind; cursor: string | null; emptyPages?: number; smallOnly?: boolean; rechecking?: boolean }
const interval = 15 * 60_000;
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value);

function candidate(kind: Kind, raw: unknown): RemoteSyncRepairCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const { kind: actual, sessionId, commandId, runId, statusVersion, reason } = raw as Partial<RemoteSyncRepairCandidate>;
  if (kind !== actual || !id(sessionId) || !reason || !Object.values(RemoteSyncRepairReason).includes(reason)) return null;
  if (kind === RemoteSyncRepairKind.Initial) {
    if (reason !== RemoteSyncRepairReason.Snapshot && reason !== RemoteSyncRepairReason.Expired) return null;
    if (commandId == null && runId == null && statusVersion == null) {
      return { kind, sessionId, commandId: null, runId: null, statusVersion: null, reason };
    }
  } else if (reason === RemoteSyncRepairReason.Expired) return null;
  if (!id(commandId) || !id(runId) || typeof statusVersion !== 'string' || !/^[1-9]\d{0,18}$/u.test(statusVersion)
    || BigInt(statusVersion) > 9223372036854775807n) return null;
  return { kind, sessionId, commandId, runId, statusVersion, reason };
}

function page(raw: unknown, previous: string | null, limit: number): { items: unknown[]; cursor: string | null } {
  const { items, nextCursor, scanComplete } = (raw ?? {}) as Record<string, unknown>;
  const cursor = nextCursor ?? null;
  if (!Array.isArray(items) || items.length > limit || scanComplete !== (cursor === null)
    || cursor !== null && (typeof cursor !== 'string' || !cursor || cursor.length > 8192 || cursor === previous)) {
    throw new Error('REMOTE_SYNC_REPAIR_PAGE_INVALID');
  }
  return { items, cursor: typeof cursor === 'string' ? cursor : null };
}

/** Independent of command polling. A page can only suggest checking existing local evidence. */
export class RemoteSyncRepair {
  private scope = '';
  private readonly seen = new Set<string>();
  private pending: Query[] = [];
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private nextAt = 0;
  private failures = 0;
  private deadline = 0;

  constructor(private readonly deps: Dependencies) {}

  reset(keepDelay = false): void {
    clearTimeout(this.timer);
    this.scope = '';
    this.pending = [];
    this.seen.clear();
    this.failures = 0;
    if (!keepDelay) this.nextAt = 0;
  }

  async tick(): Promise<void> {
    if (this.running || Date.now() < this.nextAt) return;
    this.running = true;
    try {
      const context = this.deps.context();
      if (!context) return;
      if (context.scope !== this.scope || !this.pending.length || Date.now() >= this.deadline) {
        this.reset();
        this.scope = context.scope;
        this.pending = [RemoteSyncRepairKind.Starts, RemoteSyncRepairKind.Initial].map((kind): Query => ({ kind, cursor: null }));
        // Bound memory and work even for a broken peer emitting endless distinct cursors.
        this.deadline = Date.now() + 2 * interval;
      }
      await this.read(context.deviceId);
    } catch (error) {
      this.nextAt = Date.now() + 60_000;
      remoteDiagnosticLog('remote.sync.task_deferred', { lane: 'history', reason: 'REPAIR_SCAN_UNAVAILABLE', error }, 'warn');
    } finally {
      this.running = false;
    }
  }

  private async read(deviceId: string): Promise<void> {
    const query = this.pending[0];
    const current = () => this.pending[0] === query && this.deps.context()?.scope === this.scope;
    // Sparse scans spend the same request budget but cover more rows before the fixed cursor expiry.
    const expanded = !query.smallOnly && (query.emptyPages ?? 0) >= 2;
    const limit = expanded ? RemoteSyncRepairProtocol.SparseLimit : RemoteSyncRepairProtocol.Limit;
    const params = new URLSearchParams({ kind: query.kind, limit: String(limit) });
    if (query.cursor) params.set('cursor', query.cursor);
    let delay = 1000;
    try {
      const path = `/devices/${encodeURIComponent(deviceId)}${RemoteSyncRepairProtocol.Path}?${params}`;
      const response = await this.deps.request(path);
      if (!current()) return;
      const { items, cursor } = page(response, query.cursor, limit);
      let recheck = false;
      let checks = 0;
      for (const item of items) {
        const hint = candidate(query.kind, item);
        if (!hint) {
          remoteDiagnosticLog('remote.record.quarantined', { lane: 'history', reason: 'REPAIR_CANDIDATE_INVALID' }, 'warn');
          continue;
        }
        const key = JSON.stringify([hint.sessionId, hint.commandId, hint.runId]);
        if (this.seen.has(key)) continue;
        // Each evidence check can read multiple local tables. Yield between small groups on the main thread.
        if (checks > 0 && checks % 4 === 0) {
          await new Promise<void>(resolve => setImmediate(resolve));
          if (!current()) return;
        }
        checks++;
        try {
          this.deps.publish(hint);
          this.seen.add(key);
        } catch (error) {
          // Re-read one authorized page on a transient SQLite lock. Never replay a saved command or a successful sibling.
          const code = (error as { code?: string })?.code;
          if (!query.rechecking && typeof code === 'string' && /^SQLITE_(BUSY|LOCKED)(_|$)/u.test(code)) recheck = true;
          remoteDiagnosticLog('remote.record.quarantined', { lane: 'history', reason: 'REPAIR_EVIDENCE_UNAVAILABLE', error }, 'warn');
        }
      }
      this.failures = 0;
      this.pending.shift();
      if (recheck) this.pending.push({ ...query, rechecking: true });
      else if (cursor) this.pending.push({ kind: query.kind, cursor, smallOnly: query.smallOnly,
        emptyPages: items.length ? 0 : (query.emptyPages ?? 0) + 1 });
    } catch (error) {
      if (!current()) return;
      const failure = (error ?? {}) as { code?: number; httpStatus?: number; retryAfterMs?: number };
      // Older readers may return 47019 for an unsupported page size. Retry once at the original size.
      const retrySmaller = expanded && failure.httpStatus === 400;
      // An absent reader, lost permission or unsupported service is not an empty page. Stop both queries.
      if ([401, 403, 404].includes(failure.httpStatus ?? 0)
        || [401, 403, 404, 40100, 47000, 47002, 47009, 47012, 47013, 47017, 47023].includes(failure.code ?? 0)
        || failure.code === 47019 && !retrySmaller) this.pending = [];
      else {
        // Rotate after failures too, so a broken enumeration cannot starve the other.
        if (failure.code === 47008) { query.cursor = null; query.emptyPages = 0; }
        else if (retrySmaller) query.smallOnly = true;
        this.pending.shift();
        this.pending.push(query);
        this.failures = Math.min(6, this.failures + 1);
        delay = 5000 * 2 ** (this.failures - 1);
      }
      delay = Math.max(delay, connectionRetryAfterMs(failure));
      remoteDiagnosticLog('remote.sync.task_deferred', { lane: 'history', reason: 'REPAIR_SCAN_DEFERRED', error }, 'warn');
    }
    if (!this.pending.length) {
      this.seen.clear();
      delay = Math.max(interval, delay);
    }
    this.nextAt = Date.now() + delay;
    // Only drain an unfinished scan. The normal low-frequency bridge wake handles the next round.
    clearTimeout(this.timer);
    if (delay < 30_000) this.timer = setTimeout(() => void this.tick(), delay).unref();
  }
}
