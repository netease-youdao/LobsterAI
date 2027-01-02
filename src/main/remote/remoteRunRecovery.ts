import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import type { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { canWithdrawReturnedInput } from '../libs/dsh/dshDesktopChildRecovery';
import { payloadHash, sameOwner } from './canonical';
import {
  classifyPersistedRunBinding,
  LegacyRunClassification,
  type PersistedGatewayRunBinding,
} from './legacyRunEvidence';
import type { RemoteRun } from './remoteStore';
import { remoteLogMessage } from './remoteSyncLog';
import { assertStopTarget, settleConfirmedStop } from './stopRecovery';

const terminal = new Set<string>([RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Cancelled, RemoteRunStatus.Interrupted]);
const RECONCILE_BACKOFF_MS = [0, 1000, 3000, 10000, 30000, 60000] as const;
const RECONCILE_FLAP_RESET_MS = 5 * 60_000;
const sameActor = (a: RemoteOwner | null, b: RemoteOwner | null): boolean => a === null ? b === null : sameOwner(a, b);
const stopKey = (id: string): string => `pendingRunStop:${id}`;
interface StopIntent { runId: string; owner: RemoteOwner | null; targetId: string | null }
interface Options {
  owner(): RemoteOwner | null;
  generation(): unknown;
  targetId(): string | null;
  canRecover(): boolean;
  reconcile(id: string): Promise<boolean>;
  changed?(id: string): void;
}

/** Retry only observation and explicit stop intents, never the original prompt. */
export class RemoteRunRecovery {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private work: Promise<void> | null = null;
  private requested = false;
  private reconcileDelay: number | null = null;
  private readonly reconcileFlaps = new Map<string, { count: number; at: number }>();
  private readonly stops = new Map<string, { runId: string; work: Promise<boolean> }>();

  constructor(private readonly store: CoworkStore, private readonly runtime: CoworkRuntime, private readonly options: Options) {}

  rememberStop(id: string): boolean {
    this.store.remote.assertActor(id, this.options.owner());
    this.store.remote.assertNoDeletionEffect(id);
    const run = this.store.remote.run(id);
    if (!run || terminal.has(run.status)) return false;
    // A retry or shutdown must not rebind an existing intent to the current
    // environment. confirmStop validates its original owner and target.
    if (this.store.remote.get<StopIntent>(stopKey(id))?.runId === run.runId) return true;
    this.store.remote.put(stopKey(id), { runId: run.runId, owner: this.options.owner(), targetId: this.options.targetId() } satisfies StopIntent);
    return true;
  }

  requestStop(id: string, timeoutMs?: number): Promise<boolean> {
    if (!this.rememberStop(id)) return Promise.resolve(true);
    return this.confirmStop(id, timeoutMs).finally(() => this.gatewayReady());
  }

  private intent(id: string): StopIntent | null {
    const intent = this.store.remote.get<StopIntent>(stopKey(id));
    const run = this.store.remote.run(id);
    if (!intent || !run || intent.runId !== run.runId || terminal.has(run.status)) return null;
    // Persisted state can predate this version or be incomplete; never abort a run on invalid evidence.
    if (intent.owner !== null && (!intent.owner || typeof intent.owner.userId !== 'string'
      || typeof intent.owner.scopeKey !== 'string')) return null;
    if (intent.targetId !== null && typeof intent.targetId !== 'string') return null;
    return sameActor(intent.owner, this.options.owner()) && intent.targetId === this.options.targetId() ? intent : null;
  }

  private confirmStop(id: string, timeoutMs?: number): Promise<boolean> {
    const intent = this.intent(id);
    if (!intent) return Promise.resolve(false);
    if (this.store.remote.get<{ runId: string }>(`desktopStop:${id}`)?.runId === intent.runId) return Promise.resolve(false);
    const pending = this.stops.get(id);
    if (pending) return pending.runId === intent.runId ? pending.work : Promise.resolve(false);
    const generation = this.options.generation();
    const deadline = Date.now() + (timeoutMs ?? 17000);
    const binding = payloadHash(this.store.remote.get(`gatewayRun:${id}`));
    const guard = this.store.remote.deletionGuard(id).version;
    const current = (): boolean => generation === this.options.generation()
      && sameActor(intent.owner, this.options.owner()) && intent.targetId === this.options.targetId()
      && this.store.remote.run(id)?.runId === intent.runId
      && this.store.remote.get<{ runId: string }>(`desktopStop:${id}`)?.runId !== intent.runId
      && payloadHash(this.store.remote.get(stopKey(id))) === payloadHash(intent)
      && binding === payloadHash(this.store.remote.get(`gatewayRun:${id}`))
      && guard === this.store.remote.deletionGuard(id).version;
    remoteLogMessage('info', '[RemoteRunRecovery] Stop confirmation started', { sessionId: id, runId: intent.runId, timeoutMs: timeoutMs ?? 17000 });
    const operation = (async () => {
      try {
        const check = () => {
          if (Date.now() > deadline || !current()) throw new Error('Stop authority changed');
          this.store.remote.assertActor(id, intent.owner);
          this.store.remote.assertNoDeletionEffect(id);
        };
        let withdrawalRequestId: string | undefined;
        const checkReturnedInput = (requestId: string) => {
          check();
          assertStopTarget(this.store, this.runtime, id, intent.runId, requestId);
          if (!this.intent(id) || this.store.remote.get(`desktopStop:${id}`) !== null
            || !canWithdrawReturnedInput(this.store.remote, id, intent.runId, requestId, intent.targetId)) {
            throw new Error('Returned input authority changed');
          }
          withdrawalRequestId = requestId;
        };
        check();
        const confirmed = await this.runtime.cancelSessionConfirmed?.(id, timeoutMs, check, checkReturnedInput);
        // A terminal event can win while the RPC is in flight. Never overwrite it.
        const accepted = current();
        // An active stream must finish or be released by reconcileTerminalActiveTurn.
        // Keep its pending intent so a lost stream can still be reconciled.
        const settled = accepted && confirmed === true && Date.now() <= deadline
          && settleConfirmedStop(this.store, this.runtime, id, intent.runId,
            () => withdrawalRequestId ? checkReturnedInput(withdrawalRequestId) : check(),
            () => this.store.remote.remove(stopKey(id)));
        if (settled) this.options.changed?.(id);
        else if (accepted) this.store.remote.updateRun(id, RemoteRunStatus.Reconciling);
        remoteLogMessage('info', '[RemoteRunRecovery] Stop confirmation finished', {
          sessionId: id, runId: intent.runId, confirmed: confirmed === true, accepted,
        });
        return settled;
      } catch {
        remoteLogMessage('warn', '[RemoteRunRecovery] Stop confirmation deferred', { sessionId: id, runId: intent.runId });
        try { if (current()) this.store.remote.updateRun(id, RemoteRunStatus.Reconciling); } catch { /* Preserve durable stop intent. */ }
        return false;
      }
    })().finally(() => { if (this.stops.get(id)?.work === operation) this.stops.delete(id); });
    this.stops.set(id, { runId: intent.runId, work: operation });
    return operation;
  }

  /** Called after ordinary handshake AND account recovery activation. */
  gatewayReady(): void {
    if (this.stopped) return;
    this.reconcileFlaps.clear();
    this.reconcileDelay = null;
    this.requested = true;
    if (this.work) return;
    if (this.timer) clearTimeout(this.timer);
    this.schedule(0, 0);
  }

  /** Bounded reconciliation trigger for runtime observation loss; never resets flap backoff indefinitely. */
  requestReconciliation(id?: string): void {
    if (this.stopped) return;
    const runId = id ? this.store.remote.run(id)?.runId ?? '' : '';
    const key = `${id ?? ''}:${runId}`;
    const now = Date.now();
    const previous = this.reconcileFlaps.get(key);
    const count = previous && now - previous.at < RECONCILE_FLAP_RESET_MS ? previous.count + 1 : 1;
    if (this.reconcileFlaps.size >= 256 && !this.reconcileFlaps.has(key)) {
      this.reconcileFlaps.delete(this.reconcileFlaps.keys().next().value!);
    }
    this.reconcileFlaps.set(key, { count, at: now });
    if (count > RECONCILE_BACKOFF_MS.length) {
      if (count === RECONCILE_BACKOFF_MS.length + 1) {
        remoteLogMessage('warn', '[RemoteRunRecovery] Paused rapid reconciliation loop', {
          sessionId: id ?? null, runId: runId || null, attempts: count,
        });
      }
      return;
    }
    const delay = RECONCILE_BACKOFF_MS[count - 1];
    if (this.work) {
      this.reconcileDelay = this.reconcileDelay === null ? delay : Math.max(this.reconcileDelay, delay);
      return;
    }
    if (this.timer) return;
    this.schedule(delay, 0);
  }

  private schedule(delay: number, attempt: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.options.canRecover()) return;
      this.requested = false;
      this.reconcileDelay = null;
      this.work = this.recover().catch(error => {
        console.warn('[RemoteRunRecovery] Recovery deferred:', error);
        return true;
      }).then(pending => {
        this.work = null;
        if (this.stopped) return;
        if (this.requested) this.schedule(1000, attempt);
        else if (this.reconcileDelay !== null) {
          const nextDelay = this.reconcileDelay;
          this.reconcileDelay = null;
          this.schedule(nextDelay, Math.min(attempt + 1, 3));
        } else if (pending && attempt < 3) this.schedule([1000, 3000, 10000][attempt], attempt + 1);
      });
    }, delay);
    this.timer.unref?.();
  }

  private canRecoverSession(id: string): boolean {
    const currentOwner = this.options.owner();
    const rowOwner = this.store.remote.owner(id);
    if (sameActor(rowOwner, currentOwner)) return true;
    // Signed-in users also view unassociated (anonymous) local sessions; allow recovering
    // them while excluding foreign, unconfirmed, or hidden-agent records.
    if (currentOwner === null || rowOwner !== null || this.store.remote.ownershipRecord(id) !== null) {
      return false;
    }
    try {
      this.store.remote.assertActor(id, currentOwner);
      return true;
    } catch {
      return false;
    }
  }

  private async recover(): Promise<boolean> {
    await this.store.remote.waitRunRecovery();
    const generation = this.options.generation();
    const visited = new Set<string>();
    let after: string | undefined, pending = false;
    do {
      if (this.stopped || !this.options.canRecover() || generation !== this.options.generation()) break;
      const page = this.store.remote.scanEntries<RemoteRun>('run:', { after, limit: 32 });
      after = page.nextCursor || undefined;
      for (const row of page.rows) {
        if (row.state !== 'valid') continue;
        const { key, value: run } = row;
        if (this.stopped || !this.options.canRecover() || generation !== this.options.generation()) return pending;
        const id = key.slice('run:'.length);
        if (!this.canRecoverSession(id)) continue;
        try {
          // A page can be older than a run started while another row was being reconciled.
          const latest = this.store.remote.get<RemoteRun>(key);
          if (!latest || latest.runId !== run.runId) continue;
          if (terminal.has(latest.status)) {
            if (this.store.remote.get<StopIntent>(stopKey(id))?.runId === run.runId) this.store.remote.remove(stopKey(id));
            continue;
          }
          this.store.remote.retirePreviousStops(id, latest.runId);
          const intent = this.intent(id);
          if (latest.status !== RemoteRunStatus.Reconciling && !intent) continue;
          visited.add(id);
          let desktopStopRequested: boolean | null = null;
          try {
            desktopStopRequested = this.store.remote.get<{ runId: string }>(`desktopStop:${id}`)?.runId === run.runId;
          } catch { /* Malformed diagnostic state must not prevent reconciliation. */ }
          remoteLogMessage('debug', '[RemoteRunRecovery] Recovering run after Gateway readiness', {
            sessionId: id, runId: run.runId, stopRequested: !!intent, desktopStopRequested,
          });
          await this.options.reconcile(id);
          if (this.stopped || !this.options.canRecover() || generation !== this.options.generation()) return pending;
          const afterReconcile = this.store.remote.run(id);
          if (afterReconcile && terminal.has(afterReconcile.status)) {
            if (this.store.remote.get<StopIntent>(stopKey(id))?.runId === afterReconcile.runId) this.store.remote.remove(stopKey(id));
          } else if (this.intent(id)) {
            await this.confirmStop(id, 5000);
          }
          const latestRun = this.store.remote.run(id);
          const hasStopIntent = !!this.intent(id);
          const hasInputFence = Boolean(this.store.remote.get(`inputFence:${id}`));
          const stillReconciling = latestRun?.status === RemoteRunStatus.Reconciling;
          const retiredOpenClaw = Boolean(
            stillReconciling
            && latestRun
            && !hasStopIntent
            && !hasInputFence
            && classifyPersistedRunBinding(
              this.store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${id}`),
              latestRun.runId,
            ) === LegacyRunClassification.RetiredOpenClawBinding,
          );
          pending ||= (stillReconciling && !retiredOpenClaw) || hasStopIntent || hasInputFence;
        } catch { pending = true; }
      }
      // Large terminal histories must not monopolize the Electron main thread.
      if (after) await new Promise<void>(resolve => setImmediate(resolve));
    } while (after);
    after = undefined;
    do {
      if (this.stopped || !this.options.canRecover() || generation !== this.options.generation()) break;
      const page = this.store.remote.scanEntries<Record<string, unknown>>('inputFence:', { after, limit: 32 });
      after = page.nextCursor || undefined;
      for (const row of page.rows) {
        if (row.state !== 'valid') continue;
        if (this.stopped || !this.options.canRecover() || generation !== this.options.generation()) return pending;
        const id = row.key.slice('inputFence:'.length);
        if (visited.has(id) || !this.canRecoverSession(id)) continue;
        try {
          remoteLogMessage('debug', '[RemoteRunRecovery] Recovering input fence after Gateway readiness', { sessionId: id });
          await this.options.reconcile(id);
          if (this.stopped || !this.options.canRecover() || generation !== this.options.generation()) return pending;
          pending ||= Boolean(this.store.remote.get(`inputFence:${id}`));
        } catch { pending = true; }
      }
      if (after) await new Promise<void>(resolve => setImmediate(resolve));
    } while (after);
    return pending;
  }

  dispose(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Original stopSession cleanup has already run; the live client now verifies its outcome. */
  async finishShutdown(ids: string[], timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(ids.map(id => this.confirmStop(id, Math.max(1, deadline - Date.now())))),
        new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
      ]);
    } finally { if (timer) clearTimeout(timer); }
  }
}
