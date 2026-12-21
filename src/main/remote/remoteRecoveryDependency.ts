import type Database from 'better-sqlite3';

import { payloadHash } from './canonical';
import { classifyTaskSyncFailure } from './remoteTaskSyncPolicy';
import type { TaskSyncContext } from './remoteTaskSyncState';

interface DependencyState { version: 1; epoch: number; unavailable: boolean }
const MaxEpoch = 2147483647;
const prefix = 'autoRecoveryDependency:';
export function isRecoveryDependencyFailure(error: unknown): boolean {
  const failure = classifyTaskSyncFailure(error);
  return failure.scope === 'service' && (failure.phase === 'backoff' || failure.phase === 'cooldown');
}
/** Connectivity evidence only; it never grants publication or consumes a task's recovery budget. */
export class RemoteRecoveryDependency {
  private stmts: {
    select: Database.Statement;
    upsert: Database.Statement;
    totalChanges: Database.Statement;
    dataVersion: Database.Statement;
  } | null = null;
  private keyCache: { userId: string; scopeKey: string; target: string; deviceId: string; key: string } | null = null;
  private stateCache: { key: string; totalChanges: number; dataVersion: number; state: DependencyState | null } | null = null;
  constructor(private readonly db: Database.Database) {}
  private statements() {
    if (!this.stmts) {
      this.stmts = {
        select: this.db.prepare('SELECT value FROM remote_state WHERE key=?'),
        upsert: this.db.prepare('INSERT INTO remote_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
        totalChanges: this.db.prepare('SELECT total_changes()').pluck(),
        dataVersion: this.db.prepare('PRAGMA data_version').pluck(),
      };
    }
    return this.stmts;
  }
  private key(context: TaskSyncContext): string {
    const standardShape = Object.keys(context).length === 3 && Object.keys(context.owner).length === 2;
    if (standardShape && this.keyCache
      && this.keyCache.userId === context.owner.userId
      && this.keyCache.scopeKey === context.owner.scopeKey
      && this.keyCache.target === context.target
      && this.keyCache.deviceId === context.deviceId) {
      return this.keyCache.key;
    }
    const key = prefix + payloadHash(context);
    if (standardShape) {
      this.keyCache = {
        userId: context.owner.userId,
        scopeKey: context.owner.scopeKey,
        target: context.target,
        deviceId: context.deviceId,
        key,
      };
    }
    return key;
  }
  private read(context: TaskSyncContext): DependencyState | null {
    const stmts = this.statements();
    const key = this.key(context);
    const inTransaction = this.db.inTransaction;
    const totalChanges = inTransaction ? -1 : stmts.totalChanges.get() as number;
    const dataVersion = inTransaction ? -1 : stmts.dataVersion.get() as number;
    if (!inTransaction && this.stateCache
      && this.stateCache.key === key
      && this.stateCache.totalChanges === totalChanges
      && this.stateCache.dataVersion === dataVersion) {
      return this.stateCache.state;
    }
    const row = stmts.select.get(key) as { value: string } | undefined;
    let state: DependencyState | null;
    if (!row) state = { version: 1, epoch: 0, unavailable: false };
    else if (row.value.length > 256) state = null;
    else {
      try {
        const value = JSON.parse(row.value) as DependencyState;
        state = value?.version === 1 && Number.isSafeInteger(value.epoch) && value.epoch >= 0 && value.epoch <= MaxEpoch
          && typeof value.unavailable === 'boolean' ? value : null;
      } catch { state = null; }
    }
    if (!inTransaction) this.stateCache = { key, totalChanges, dataVersion, state };
    return state;
  }
  epoch(context: TaskSyncContext): number | null { return this.read(context)?.epoch ?? null; }
  observe(context: TaskSyncContext, success: boolean): boolean {
    const stmts = this.statements();
    return this.db.transaction(() => {
      const before = this.read(context);
      if (!before || success && !before.unavailable || !success && before.unavailable || success && before.epoch === MaxEpoch) return false;
      const next: DependencyState = { version: 1, epoch: before.epoch + (success ? 1 : 0), unavailable: !success };
      this.stateCache = null;
      stmts.upsert.run(this.key(context), JSON.stringify(next));
      return success;
    })();
  }
}
