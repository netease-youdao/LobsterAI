import type Database from 'better-sqlite3';

import { AvailabilityRecoveryLane } from './remoteAvailabilityAutoRecovery';
import type { AvailabilityContext } from './remoteAvailabilityPublisher';
import type { AvailabilitySession, RemoteAvailabilityStore } from './remoteAvailabilityStore';
import { historyRepairPaused, supportsHistory } from './remoteHistoryCoverage';
import type { CoreRemoteBinding, RemoteStore } from './remoteStore';

const TurnMs = 8;
const TurnItems = 8;
const SweepMs = 10_000;
const TailSweepMs = 60_000;
const MaxCachedSessions = 2048;
const MaxPrioritySessions = 32;
export const historyDiscoveryPaused = (context: AvailabilityContext): boolean =>
  historyRepairPaused(context) && !supportsHistory(context);

/** A tick shares both the synchronous budget and its read-only candidate pages.
 * A page is only a hint. Each lane still checks the current binding before use. */
export class AvailabilityTurn {
  private started = performance.now();
  private items = 0;
  private yielding?: Promise<void>;
  private readonly pages = new Map<number, CoreRemoteBinding[]>();
  readonly first = new Set<AvailabilityRecoveryLane>();
  readonly finished = new Set<AvailabilityRecoveryLane>();
  busy = false;
  paged = false;

  constructor(readonly priority?: string, readonly priorityOnly = false) {}

  charge(): void { this.items++; }

  pause(): Promise<void> | null {
    return this.items >= TurnItems ? this.yieldTurn() : this.afterRead();
  }

  afterRead(): Promise<void> | null {
    return performance.now() - this.started >= TurnMs ? this.yieldTurn() : this.yielding ?? null;
  }

  private yieldTurn(): Promise<void> {
    if (this.yielding) return this.yielding;
    this.yielding = new Promise(resolve => setImmediate(() => {
      this.items = 0;
      this.started = performance.now();
      this.yielding = undefined;
      resolve();
    }));
    return this.yielding;
  }

  page(store: RemoteStore, context: AvailabilityContext, offset: number): CoreRemoteBinding[] {
    let page = this.pages.get(offset);
    if (!page) {
      page = store.controlBindings(context.owner, 32, offset, 'recent');
      if (offset || page.length === 32) this.paged = true;
      this.pages.set(offset, page);
    }
    return page;
  }
}

/** Only IDs survive a wake. Resolve the binding under this turn's owner, then
 * run the same admission and deletion checks as for a paginated candidate. */
export class AvailabilityPriority {
  private readonly pending = new Set<string>();
  private scanAt = 0;

  remember(localId: string): void {
    this.pending.add(localId);
    if (this.pending.size > MaxPrioritySessions) this.pending.delete(this.pending.values().next().value!);
  }

  reset(): void {
    this.pending.clear();
    this.scanAt = 0;
  }

  next(available: boolean): AvailabilityTurn {
    const id = this.pending.values().next().value;
    if (id && available) this.pending.delete(id);
    const now = Date.now();
    const focused = !!id && this.scanAt > now && this.scanAt - now <= 1000;
    if (!focused) this.scanAt = now + 1000;
    return new AvailabilityTurn(id, focused);
  }

  get waiting(): boolean { return this.pending.size > 0; }
}

const counters = new WeakMap<Database.Database, { local: Database.Statement; external: Database.Statement }>();
function stamp(db: Database.Database): string {
  let sql = counters.get(db);
  if (!sql) {
    sql = { local: db.prepare('SELECT total_changes()').pluck(), external: db.prepare('PRAGMA data_version').pluck() };
    counters.set(db, sql);
  }
  return String(sql.local.get()) + '/' + String(sql.external.get());
}

/** Only skip work after a full, unchanged pass. Neither a wake nor a cache hit
 * grants admission. An unobserved write on another connection also breaks idle. */
export class AvailabilityIdle {
  private previous?: { stamp: string; turn: AvailabilityTurn };
  private readonly started = new Set<AvailabilityRecoveryLane>();
  private readonly completed = new Set<AvailabilityRecoveryLane>();
  private until = 0;
  private readonly tails = new Map<string, { revision: string; until: number }>();

  wake(): boolean {
    const sleeping = this.until > 0;
    this.until = 0;
    this.previous = undefined;
    this.started.clear();
    this.completed.clear();
    return sleeping;
  }

  reset(): void {
    this.wake();
    this.tails.clear();
  }

  skip(context: AvailabilityContext, store: RemoteStore, ledger: RemoteAvailabilityStore, turn: AvailabilityTurn): boolean {
    try {
      const key = JSON.stringify([context.scope, context.routeEpoch, context.generation, context.supported,
        context.taskCreditsSupported, context.turnDetailsSupported, context.replyModelLabelSupported, context.historySupported,
        context.controlDeletionSupported, context.publicationResolutionSupported, context.recoveryCapabilities,
        stamp(store.db), stamp(ledger.db)]);
      const previous = this.previous;
      if (!previous || previous.stamp !== key || previous.turn.busy) {
        this.wake();
      } else {
        // A write while we were halfway through pagination invalidates the
        // prefix too. Resume the rotation but do not sleep on just its last page.
        for (const lane of previous.turn.first) this.started.add(lane);
        for (const lane of previous.turn.finished) if (this.started.has(lane)) this.completed.add(lane);
        if (this.completed.size === Object.keys(AvailabilityRecoveryLane).length) {
          const now = Date.now();
          if (!this.until) this.until = now + SweepMs;
          if (now < this.until && this.until - now <= SweepMs) return true;
          this.wake();
        }
      }
      this.previous = { stamp: key, turn };
    } catch {
      // Optional scheduling hints must not replace normal lane-specific storage error handling.
      this.wake();
    }
    return false;
  }

  /** Even when another session keeps the publisher busy, do not repeatedly
   * read 64 acknowledged objects. Pending requests and repairs stay independent. */
  tail(context: AvailabilityContext, store: RemoteStore, state: AvailabilitySession): string | null {
    if (!historyDiscoveryPaused(context)) return null;
    const revision = JSON.stringify([state.scope, state.sessionId, state.writerGeneration, state.controlEpoch,
      context.taskCreditsSupported, context.turnDetailsSupported, context.replyModelLabelSupported, context.publicationResolutionSupported,
      store.projectionRevision(state.localId), state.controlRevision]);
    const known = this.tails.get(state.localId);
    const remaining = known ? known.until - Date.now() : 0;
    if (known?.revision === revision && remaining > 0 && remaining <= TailSweepMs + SweepMs) return '';
    this.tails.delete(state.localId);
    return revision;
  }

  acknowledge(localId: string, revision: string, paged = false): void {
    if (this.tails.size >= MaxCachedSessions) this.tails.delete(this.tails.keys().next().value!);
    // Every visit still checks the source revision. Stagger fallback reads so a
    // large account does not reread the whole 64-message tail on each rotation.
    const lifetime = paged ? TailSweepMs + Math.floor(Math.random() * SweepMs) : SweepMs;
    this.tails.set(localId, { revision, until: Date.now() + lifetime });
  }
}
