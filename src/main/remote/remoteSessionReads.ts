import { randomUUID } from 'crypto';

import { RemoteRead, type RemoteReadEvent, type RemoteReadRequest, RemoteRunStatus } from '../../shared/remote/constants';
import type { RemoteStore } from './remoteStore';

interface Receipt {
  localId: string;
  sessionId: string;
  runId: string;
}
interface ReadDependencies {
  store: Pick<RemoteStore, 'sync' | 'localSessionId' | 'run' | 'put' | 'get'>;
  allowed(localId: string): boolean;
  online(): boolean;
  send(event: RemoteReadEvent): void;
  post(path: string, body: unknown): Promise<unknown>;
}
const valid = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/u.test(id);
const retryDelays = [1500, 5000, 15000, 60000];

// Only the active account, target and registered desktop can resolve a receipt.
// Keep local reads queued across a transient disconnect, never across identities.
export class RemoteSessionReads {
  private token: string | null = null;
  private key = '';
  private pending = new Map<string, Receipt>();
  private sending = false;
  private retry?: ReturnType<typeof setTimeout>;
  private delays = new Map<string, { attempts: number; until: number }>();
  private blockedUntil = 0;
  private queries = new Set<string>();
  private querying = false;
  private queryRetry?: ReturnType<typeof setTimeout>;
  private deviceId = '';
  private clearedKey = '';

  constructor(private readonly deps: ReadDependencies) {}

  private emit(event: RemoteReadEvent): void {
    try { this.deps.send(event); } catch { /* The next window will request current state. */ }
  }

  reset(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
    this.delays.clear();
    this.blockedUntil = 0;
    clearTimeout(this.queryRetry);
    this.queryRetry = undefined;
    this.queries.clear();
    this.querying = false;
    this.sending = false;
    this.pending.clear();
    this.key = '';
    if (this.token) this.emit({ kind: RemoteRead.Ready, token: null });
    this.token = null;
  }

  connect(scope: string, deviceId: string, authorized: unknown): void {
    const key = 'sessionReads:' + scope;
    // Preserve in-memory receipts if a transient SQLite failure prevented persistence.
    const retained = authorized === true && this.key === key ? new Map(this.pending) : null;
    this.reset();
    if (authorized !== true) {
      if (authorized === false && this.clearedKey !== key) {
        try {
          if (this.deps.store.get<Receipt[]>(key)?.length) this.deps.store.put(key, []);
          this.clearedKey = key;
        } catch { /* Retry cleanup next handshake. */ }
      }
      return;
    }
    this.clearedKey = '';
    this.key = key;
    this.deviceId = deviceId;
    this.token = randomUUID();
    try {
      const saved = this.deps.store.get<Receipt[]>(key);
      if (Array.isArray(saved)) for (const item of saved) {
        if (item && typeof item.localId === 'string' && valid(item.sessionId) && valid(item.runId)) this.pending.set(item.localId, item);
      }
    } catch { console.warn('[RemoteReads] Failed to load read queue'); }
    retained?.forEach((item, id) => this.pending.set(id, item));
    this.emit({ kind: RemoteRead.Ready, token: this.token });
    void this.flush();
  }

  completionRun(localId: string): string | undefined {
    if (!this.token) return;
    try { return this.deps.store.run(localId)?.runId; }
    catch { return; }
  }

  private binding(localId: string): Receipt | null {
    try {
      const row = this.deps.store.sync(localId);
      if (!row || row.device_id !== this.deviceId || !valid(row.session_id) || !this.deps.allowed(localId)) return null;
      const run = this.deps.store.run(localId);
      if (!run || !valid(run.runId) || run.status !== RemoteRunStatus.Succeeded) return null;
      return { localId, sessionId: row.session_id, runId: run.runId };
    } catch { return null; }
  }

  receive(deviceId: unknown, sessionId: unknown, runId: unknown): void {
    if (!this.token || deviceId !== this.deviceId || !valid(sessionId) || !valid(runId)) return;
    try {
      if (!this.deps.online()) return;
      const localId = this.deps.store.localSessionId(sessionId);
      const current = localId && this.binding(localId);
      if (!current || current.sessionId !== sessionId || current.runId !== runId) return;
      this.emit({ kind: RemoteRead.Applied, token: this.token, sessionId: current.localId, runId });
    } catch { /* A stale mapping cannot acknowledge a new completion. */ }
  }

  handle(request: RemoteReadRequest): void {
    if (!request || !this.token) return;
    if (request.kind === RemoteRead.Ready) {
      this.emit({ kind: RemoteRead.Ready, token: this.token });
      return;
    }
    if (request.token !== this.token) return;
    if (request.kind === RemoteRead.Query && Array.isArray(request.sessionIds) && request.sessionIds.length <= 100) {
      for (const id of request.sessionIds) if (typeof id === 'string') this.queries.add(id);
      void this.query(this.token);
    } else if (request.kind === RemoteRead.Displayed && typeof request.sessionId === 'string') {
      if (!valid(request.runId) || this.pending.get(request.sessionId)?.runId === request.runId) return;
      // Completion can be rendered just before the sync worker binds the desktop
      // or publishes the terminal run. Do not send until both are verified.
      let item: Receipt;
      try {
        const row = this.deps.store.sync(request.sessionId);
        if (!row || !valid(row.session_id) || (row.device_id && row.device_id !== this.deviceId)
          || this.deps.store.run(request.sessionId)?.runId !== request.runId) return;
        item = { localId: request.sessionId, sessionId: row.session_id, runId: request.runId };
      } catch { return; }
      this.delays.delete(item.localId);
      this.pending.set(item.localId, item);
      this.save();
      void this.flush();
    }
  }

  private async query(token: string, attempt = 0): Promise<void> {
    if (this.querying || this.queryRetry || !this.queries.size) return;
    this.querying = true;
    try {
      while (this.token === token && this.queries.size && this.deps.online()) {
        const ids: string[] = [];
        for (const id of this.queries) {
          ids.push(id);
          if (ids.length === 100) break;
        }
        const sessionIds = ids.flatMap(id => {
          const item = this.binding(id);
          return item ? [item.sessionId] : [];
        });
        if (sessionIds.length) {
          const result = await this.deps.post(RemoteRead.QueryPath, { sessionIds }) as { items: Receipt[] };
          if (this.token !== token) return;
          if (!Array.isArray(result?.items)) throw new Error('Invalid read page');
          for (const row of result.items) {
            if (row && sessionIds.includes(row.sessionId)) this.receive(this.deviceId, row.sessionId, row.runId);
          }
        }
        ids.forEach(id => this.queries.delete(id));
        attempt = 0;
      }
    } catch (error) {
      if (this.token !== token) return;
      const failure = error as { httpStatus?: number; retryAfterMs?: number } | null;
      if (failure?.httpStatus === 403 || failure?.httpStatus === 404 || attempt >= retryDelays.length) return;
      this.queryRetry = setTimeout(() => {
        this.queryRetry = undefined;
        if (this.token === token) void this.query(token, attempt + 1);
      }, Math.max(retryDelays[attempt], failure?.retryAfterMs ?? 0));
    } finally {
      if (this.token === token) this.querying = false;
    }
  }

  private save(): void {
    try { this.deps.store.put(this.key, Array.from(this.pending.values())); }
    catch { console.warn('[RemoteReads] Failed to persist pending reads'); }
  }

  private defer(id: string): void {
    const attempts = this.delays.get(id)?.attempts ?? 0;
    const delay = retryDelays[attempts] ?? Infinity;
    this.delays.set(id, { attempts: attempts + 1, until: Date.now() + delay });
  }

  private async flush(): Promise<void> {
    const token = this.token;
    if (!token || this.sending || !this.pending.size) return;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.sending = true;
    try {
      while (this.token === token && this.pending.size && this.deps.online()) {
        const now = Date.now();
        let earliest = Infinity;
        let item: Receipt | undefined;
        for (const candidate of this.pending.values()) {
          const when = Math.max(this.blockedUntil, this.delays.get(candidate.localId)?.until ?? 0);
          if (when <= now) { item = candidate; break; }
          earliest = Math.min(earliest, when);
        }
        if (!item) {
          if (Number.isFinite(earliest)) this.retry = setTimeout(() => void this.flush(), earliest - now);
          return;
        }
        const id = item.localId;
        const current = this.binding(id);
        if (!current && this.deps.store.sync(id)?.session_id === item.sessionId
          && this.deps.store.run(id)?.runId === item.runId) {
          this.defer(id);
          continue;
        }
        if (current?.sessionId === item.sessionId && current.runId === item.runId) {
          try {
            const result = await this.deps.post('/sessions/' + item.sessionId + '/read', { runId: item.runId }) as { accepted: boolean; retryable?: boolean };
            if (token !== this.token) return;
            if (this.pending.get(id) !== item) continue;
            if (result?.accepted !== true && result?.retryable !== false) { this.defer(id); continue; }
          } catch (error) {
            if (token !== this.token) return;
            if (this.pending.get(id) !== item) continue;
            const failure = error as { httpStatus?: number; retryAfterMs?: number; code?: number } | null;
            // A missing route indicates a rolling downgrade. A hidden or deleted
            // session is terminal for just this receipt.
            const deniedSession = failure?.code === 47002;
            if (failure?.httpStatus === 404 && !deniedSession) {
              this.blockedUntil = Infinity;
              return;
            }
            if (!deniedSession && failure?.httpStatus !== 410) {
              if (failure?.httpStatus === 429 || failure?.retryAfterMs) {
                this.blockedUntil = Date.now() + Math.max(1500, failure.retryAfterMs ?? 0);
              }
              this.defer(id);
              continue;
            }
          }
        }
        this.delays.delete(id);
        this.pending.delete(id);
        this.save();
      }
    } catch { console.warn('[RemoteReads] Read acknowledgement deferred'); }
    finally { if (this.token === token) this.sending = false; }
  }
}
