import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { type DesktopStopSnapshot, DesktopStopStage, DesktopStopTiming } from '../../../shared/cowork/desktopStop';
import { DshOpsAction, DshRemoteTurnUnknownReason } from '../../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import { sameOwner } from '../../remote/canonical';
import type { RemoteStore } from '../../remote/remoteStore';
import type { CoworkSessionRecoverySnapshot } from '../agentEngine/types';
import { canConfirmDesktopRecovery, canConfirmStoppedChildren, canWithdrawReturnedInput, isIdleChildCandidate } from './dshDesktopChildRecovery';
import type { SteerEvidence } from './dshRecoveredSteers';
import { type DshRemoteTurnEvidence, DshRemoteTurnStatus } from './dshRemoteTurnEvidence';
import { observingDeletionStop, returnedInputTarget, withdrawReturnedInput } from './dshReturnedInput';
import type { DshTypertClient } from './dshTypertClient';

const prefix = 'desktopStop:';
const RecoveryTarget = { Input: 'input', Children: 'children' } as const;
type RecoveryTarget = typeof RecoveryTarget[keyof typeof RecoveryTarget];
const coldStopReminderMs = 10 * 60_000;
const terminal = [DshRemoteTurnStatus.Cancelled, DshRemoteTurnStatus.Succeeded, DshRemoteTurnStatus.Failed, DshRemoteTurnStatus.Interrupted] as const;
type End = typeof terminal[number];
type Intent = { stopId?: string; startedAt?: number; requestId: string; runId: string; nativeId: string; owner: RemoteOwner | null; route: string };
function sameStop(a: Intent | undefined | null, b: Intent): boolean {
  return a?.runId === b.runId && a.requestId === b.requestId && a.nativeId === b.nativeId && a.stopId === b.stopId;
}

// A follow stream can also end on disconnect. Wake one guarded inspection,
// never treat the notification itself as proof that the turn has stopped.
function followWake(streamFinished?: Promise<void>): AbortSignal | undefined {
  if (!streamFinished) return;
  const wake = new AbortController();
  void streamFinished.then(() => wake.abort(), () => wake.abort());
  return wake.signal;
}

function inspectionBackoff(signal: AbortSignal, wake?: AbortSignal) {
  let interval = 250;
  let pending = wake && AbortSignal.any([signal, wake]);
  return async () => {
    try {
      await delay(interval, undefined, { signal: pending ?? signal });
      interval = Math.min(2_000, interval * 2);
    } catch (error) {
      if (signal.aborted || !pending || !wake?.aborted) throw error;
      pending = undefined;
      interval = 250;
    }
  };
}

type Progress = {
  coldReceipt?: { key: string; loggedAt: number };
  requestId: string; runId: string; since: number; failures: number; missedHeartbeats: number; stage: DesktopStopStage; foreground?: number;
  client?: DshTypertClient; cancelledTurn?: number; lastSeq?: number; lastChange: number; wake?: AbortSignal;
};
type Status = SteerEvidence & { stopId?: string; cancelRequested?: boolean; foreground?: number; seq?: number; status?: string; turn?: number | null; hasActiveRun?: boolean; canCancel?: boolean; canFinalizeStop?: boolean;
  accepted?: boolean; canFinalizeChildren?: boolean; idleChildrenConfirmed?: boolean; childDiscardConfirmed?: boolean;
  mayRepairInterruptedTurn?: boolean;
  pendingItem?: string; pendingReturnedInputFlush?: { turn: number | null; itemId: string }; activity?: CoworkSessionRecoverySnapshot['activity'];
  unknownReason?: string; foreignSourceKinds?: string[]; recoveredCompletedCua?: boolean };

function repeatedColdReceipt(progress: Progress, stopId: string, receipt: Status): boolean {
  if (receipt.status !== DshRemoteTurnStatus.Unknown || receipt.unknownReason !== DshRemoteTurnUnknownReason.ColdRunning) {
    progress.coldReceipt = undefined;
    return false;
  }
  const key = JSON.stringify([stopId, receipt.turn, receipt.seq, receipt.hasActiveRun, receipt.canCancel,
    receipt.mayRepairInterruptedTurn, receipt.foreignSourceKinds, receipt.activity]);
  const now = Date.now();
  const previous = progress.coldReceipt;
  if (previous?.key === key && now - previous.loggedAt < coldStopReminderMs) return true;
  progress.coldReceipt = { key, loggedAt: now };
  return false;
}

export class DshDesktopStop {
  private readonly pending = new Map<string, { intent: Intent; work: Promise<boolean> }>();
  private recovering?: Promise<void>;
  private readonly retries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> }>();
  private readonly progress = new Map<string, Progress>();

  constructor(private readonly deps: {
    store(): RemoteStore | undefined;
    runSessionTransaction(operation: () => void): void;
    owner(): RemoteOwner | null;
    route(): string;
    client(): DshTypertClient | null;
    evidence: DshRemoteTurnEvidence;
    activeTurn?: (id: string) => { requestId?: string; dshSessionId: string; streamFinished: Promise<void> } | undefined;
    beforeOfflineSettle?: (sessionId: string, requestId: string, check: () => void) => Promise<void>;
    settle(sessionId: string, requestId: string, status: End): void;
  }) {}

  request(id: string, requestId: string, checkAccess?: () => void): Promise<boolean> {
    const binding = this.deps.evidence.binding(id, requestId);
    if (!binding) return Promise.resolve(false);
    const intent: Intent = { stopId: randomUUID(), startedAt: Date.now(), owner: this.deps.owner(), route: this.deps.route(), runId: binding.remoteRunId, nativeId: binding.sessionKey, requestId };
    const store = this.deps.store();
    if (!store) return Promise.resolve(false);
    checkAccess?.();
    this.check(id, intent, store);
    const previous = store.get<Intent>(prefix + id);
    if (previous?.runId === intent.runId && previous.requestId === requestId) {
      this.check(id, previous, store);
      return this.resume(id, previous, checkAccess);
    }
    if (terminal.includes(store.run(id)?.status as End)) return Promise.resolve(false);
    store.transaction(() => {
      store.put(prefix + id, intent);
      store.updateRun(id, RemoteRunStatus.Cancelling);
    });
    return this.resume(id, intent, checkAccess);
  }

  describe(id: string, wake = false): DesktopStopSnapshot | undefined {
    const store = this.deps.store();
    const intent = store?.get<Intent>(prefix + id);
    if (!intent || !store || !this.isPending(id)) return;
    this.check(id, intent, store);
    if (wake) void this.resume(id, intent);
    const state = this.progress.get(id);
    const snapshot = { runId: intent.runId, pending: true, stage: DesktopStopStage.Sending };
    if (!state || state.runId !== intent.runId || state.requestId !== intent.requestId) return snapshot;
    const disconnected = state.missedHeartbeats >= 2;
    const stuck = state.cancelledTurn !== undefined && Date.now() - state.lastChange >= DesktopStopTiming.Recovery;
    return { ...snapshot, stage: disconnected ? DesktopStopStage.Disconnected : state.stage,
      foreground: state.foreground, canRestart: Date.now() - state.since >= DesktopStopTiming.Recovery && (disconnected || stuck) };
  }

  async stopLiveTurn(turn: { dshSessionId: string; traceId: string; requestId?: string; currentDshTurnNumber: number | null; goalArmed: boolean; streamFinished?: Promise<void> },
    active: () => boolean, check: () => void): Promise<End | null> {
    const client = this.deps.client();
    if (!client) return null;
    const signal = AbortSignal.timeout(DesktopStopTiming.Recovery);
    const guard = () => {
      signal.throwIfAborted();
      check();
      if (!active() || this.deps.client() !== client) throw new Error('Desktop turn changed');
    };
    try {
      const wait = inspectionBackoff(signal, followWake(turn.streamFinished));
      const backoff = async () => {
        await wait();
        guard();
      };
      const params = { sessionId: turn.dshSessionId, requestId: turn.requestId };
      let observed = turn.requestId
        ? await client.callOps<Status>(DshOpsAction.CancelDesktopTurn, params, signal, guard)
        : { status: DshRemoteTurnStatus.Unknown };
      if (observed.status === DshRemoteTurnStatus.Unknown) {
        if (!turn.goalArmed || turn.currentDshTurnNumber === null) return null;
        const target = { sessionId: turn.dshSessionId, traceId: turn.traceId, turn: turn.currentDshTurnNumber };
        const receipt = await client.callOps(DshOpsAction.CancelBoundDesktopTurn, target, signal, guard);
        if (receipt.requested !== true) return null;
        do {
          await backoff();
          observed = await client.callOps<Status>(DshOpsAction.InspectBoundDesktopTurn, target, signal);
        } while (observed.status === DshRemoteTurnStatus.Running);
      } else {
        let attemptedFinalization = false;
        while (observed.status === DshRemoteTurnStatus.Running || observed.status === DshRemoteTurnStatus.Queued) {
          await backoff();
          observed = await client.callOps<Status>(DshOpsAction.InspectDesktopTurn, params, signal);
          if (observed.canFinalizeStop && !attemptedFinalization) {
            attemptedFinalization = true;
            observed = await client.callOps<Status>(DshOpsAction.CancelDesktopTurn, params, signal, guard);
          }
        }
      }
      check();
      if (this.deps.client() !== client || observed.hasActiveRun) return null;
      return terminal.find(status => status === observed.status) ?? null;
    } catch { return null; }
  }

  isPending(id: string): boolean {
    const intent = this.deps.store()?.get<Intent>(prefix + id);
    return !!intent && this.deps.evidence.binding(id, intent.requestId)?.remoteRunId === intent.runId
      && !terminal.includes(this.deps.store()?.run(id)?.status as End);
  }

  resumePending(id: string, requestId: string, checkAccess?: () => void): Promise<boolean> | undefined {
    const intent = this.deps.store()?.get<Intent>(prefix + id);
    if (intent?.requestId === requestId && this.isPending(id)) return this.resume(id, intent, checkAccess);
  }

  // A short-lived history query must not own the stop worker.
  // Join the same independently guarded recovery used on startup and allow a
  // fast receipt to unblock this request without starting a second inspection.
  observePending(id: string, requestId: string, checkAccess: () => void): Promise<void> | undefined {
    checkAccess();
    if (observingDeletionStop(this.deps.store(), id)) return;
    const work = this.resumePending(id, requestId);
    if (!work) return;
    return new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 350);
      void work.then(() => { clearTimeout(timer); resolve(); });
    });
  }

  async waitForPending(timeoutMs: number): Promise<void> {
    const works = [...this.pending.values()].map(entry => entry.work);
    if (!works.length || timeoutMs <= 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(works),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private retryLater(id: string, intent: Intent): void {
    const previous = this.retries.get(id);
    if (previous) clearTimeout(previous.timer);
    const attempt = (previous?.attempt ?? 0) + 1;
    const backoff = [1000, 3000, 10000, 30000][attempt - 1] ?? DesktopStopTiming.MaxBackoff;
    const timer = setTimeout(() => {
      try {
        const saved = this.deps.store()?.get<Intent>(prefix + id);
        if (sameStop(saved, intent) && this.isPending(id)) {
          void this.resume(id, intent);
          return;
        }
      } catch { /* Startup and account reconnect will recheck the saved intent. */ }
      this.forget(id);
    }, backoff);
    timer.unref?.();
    this.retries.set(id, { attempt, timer });
  }

  private forget(id: string): void {
    clearTimeout(this.retries.get(id)?.timer);
    this.retries.delete(id);
    this.progress.delete(id);
  }

  recover(): void {
    const store = this.deps.store();
    if (!store || this.recovering) return;
    this.recovering = (async () => {
      let after: string | undefined;
      const workers = new Set<Promise<void>>();
      do {
        const page = store.scanEntries<Intent>(prefix, { after, limit: 32 });
        for (const row of page.rows) {
          if (row.state === 'valid' && row.value?.requestId) {
            const id = row.key.slice(prefix.length);
            const actor = this.deps.owner();
            if (actor !== null ? !sameOwner(actor, row.value.owner) : row.value.owner !== null) continue;
            if (this.deps.route() === row.value.route && this.isPending(id)) {
              const work = this.resume(id, row.value).then(() => { workers.delete(work); });
              workers.add(work);
              if (workers.size >= 4) await Promise.race(workers);
            }
            else if (this.deps.route() === row.value.route) {
              const history = store.get<{ status: string }>('runHistory:' + id + ':' + row.value.runId);
              if (terminal.includes(history?.status as End)) store.remove(row.key);
            }
          }
        }
        after = page.nextCursor ?? undefined;
        if (after) await new Promise<void>(resolve => setImmediate(resolve));
      } while (after);
      await Promise.all(workers);
    })().catch((): void => undefined).finally(() => { this.recovering = undefined; });
  }

  private check(id: string, intent: Intent, store: RemoteStore, target?: RecoveryTarget): void {
    if (observingDeletionStop(store, id)) throw new Error('Deletion owns the stop');
    const actor = this.deps.owner();
    if (this.deps.route() !== intent.route) throw new Error('Desktop stop route changed');
    if (actor !== null ? !sameOwner(actor, intent.owner) : intent.owner !== null) throw new Error('Desktop stop owner changed');
    try { store.assertActor(id, actor); }
    catch (error) {
      if (target) throw error;
      store.assertQuarantinedStop(id, intent.runId, actor);
    }
    const binding = this.deps.evidence.binding(id, intent.requestId);
    if (binding?.remoteRunId !== intent.runId || binding.sessionKey !== intent.nativeId) throw new Error('Desktop stop binding changed');
    if (target) {
      const authorized = target === RecoveryTarget.Input
        ? canWithdrawReturnedInput(store, id, intent.runId, intent.requestId, intent.route)
        : canConfirmStoppedChildren(store, id, intent.runId, intent.requestId, intent.route);
      if (!authorized || binding.localSteerIds !== undefined && (!Array.isArray(binding.localSteerIds) || binding.localSteerIds.length)) {
        throw new Error('Desktop recovery ownership changed');
      }
    }
  }

  private resume(id: string, intent: Intent, checkAccess?: () => void): Promise<boolean> {
    const current = this.pending.get(id);
    if (current) {
      if (sameStop(current.intent, intent)) return current.work;
      // Let the previous worker release its guards, then re-read the successor.
      return current.work.then(() => sameStop(this.deps.store()?.get<Intent>(prefix + id), intent)
        && this.resume(id, intent, checkAccess));
    }
    const store = this.deps.store();
    if (!store) return Promise.resolve(false);
    const prior = this.progress.get(id);
    if (!prior || prior.requestId !== intent.requestId || prior.runId !== intent.runId) {
      this.forget(id);
      const turn = this.deps.activeTurn?.(id);
      const wake = turn?.requestId === intent.requestId && turn.dshSessionId === intent.nativeId
        ? followWake(turn.streamFinished) : undefined;
      this.progress.set(id, { requestId: intent.requestId, runId: intent.runId,
        since: intent.startedAt ?? Date.now(), lastChange: Date.now(), stage: DesktopStopStage.Sending, failures: 0, missedHeartbeats: 0, wake });
    }
    const work = this.apply(id, intent, checkAccess).catch(() => false).then(settled => {
      try {
        if (!settled && this.deps.store() === store && this.isPending(id)) {
          this.check(id, intent, store);
          if (sameStop(store.get<Intent>(prefix + id), intent)) {
            if (store.run(id)?.status === RemoteRunStatus.Cancelling) store.updateRun(id, RemoteRunStatus.Reconciling);
            this.retryLater(id, intent);
            return false;
          }
        }
      } catch { /* Changed authority. Keep the durable intent for its original owner. */ }
      this.forget(id);
      return settled;
    }).finally(() => {
      if (this.pending.get(id)?.work === work) this.pending.delete(id);
    });
    this.pending.set(id, { intent, work });
    return work;
  }

  private async apply(id: string, intent: Intent, checkAccess?: () => void): Promise<boolean> {
    const client = this.deps.client();
    const store = this.deps.store();
    const progress = this.progress.get(id)!;
    if (!client || !store) { progress.failures++; progress.missedHeartbeats++; return false; }
    if (progress.client !== client) {
      progress.client = client;
      progress.coldReceipt = undefined;
      progress.missedHeartbeats = 0;
      progress.cancelledTurn = undefined;
      progress.foreground = undefined;
      progress.lastSeq = undefined;
      progress.lastChange = Date.now();
      progress.stage = DesktopStopStage.Sending;
    }
    const signal = AbortSignal.timeout(DesktopStopTiming.Recovery);
    let recoveryTarget: RecoveryTarget | undefined;
    const check = () => {
      signal.throwIfAborted();
      checkAccess?.();
      if (this.deps.client() !== client || this.deps.store() !== store) throw new Error('Desktop stop Host or store changed');
      this.check(id, intent, store, recoveryTarget);
      const saved = store.get<Intent>(prefix + id);
      if (!saved || !sameStop(saved, intent)
        || saved.route !== intent.route || (intent.owner ? !sameOwner(saved.owner, intent.owner) : saved.owner !== null)) {
        throw new Error('Desktop stop replaced');
      }
    };
    check();
    const run = store.run(id);
    if (run && terminal.includes(run.status as End)) {
      store.remove(prefix + id);
      return true;
    }
    const binding = this.deps.evidence.binding(id, intent.requestId)!;
    const priorDesktopStop = () => store.run(id)?.status === RemoteRunStatus.Reconciling
      && store.get('runCommand:' + id) === null && store.isPriorDesktopDispatch(id, intent.runId);
    const params = { sessionId: intent.nativeId, requestId: intent.requestId, stopId: intent.stopId ?? intent.requestId,
      ...(store.get('runCommand:' + id) === null ? {
        localSteerIds: binding.localSteerIds,
        ...(priorDesktopStop() ? { recoverCompletedCua: true } : {}),
      } : {}) };
    let observation: Status = {};
    let attemptedRepair = false;
    let inspections = 0;
    let waitMs = 0;
    const report = (timeout: boolean, detail?: string) => console.warn('[DshDesktopStop] Stop unconfirmed', {
      sessionId: id, runId: intent.runId, stopId: params.stopId, elapsedMs: Date.now() - progress.since,
      stage: progress.stage, failures: progress.failures, missedHeartbeats: progress.missedHeartbeats, timeout, status: observation.status, turn: observation.turn, canCancel: observation.canCancel,
      reason: detail ?? observation.unknownReason ?? (observation.foreignSourceKinds?.length ? DshRemoteTurnUnknownReason.ForeignInput : undefined),
      mayRepair: observation.mayRepairInterruptedTurn, repairAttempted: attemptedRepair,
      sources: observation.foreignSourceKinds, activity: observation.activity, recoveryTarget,
    });
    // A lost HTTP reply doesn't undo a Host-side cancellation. Inspect first
    // and only retry the conditional operation for this exact binding.
    let sent = false;
    let repeatedCold = false;
    const probe = async (cancel: boolean): Promise<Status> => {
      const delivery = AbortSignal.any([signal, AbortSignal.timeout(DesktopStopTiming.Delivery)]);
      const started = Date.now();
      try {
        sent = cancel;
        if (!cancel) inspections++;
        const result = await client.callOps<Status>(cancel ? DshOpsAction.CancelDesktopTurn : DshOpsAction.InspectDesktopTurn,
          params, delivery, () => { delivery.throwIfAborted(); check(); });
        check();
        if (result.stopId && result.stopId !== params.stopId) throw new Error('Stop receipt changed');
        progress.failures = 0;
        progress.missedHeartbeats = 0;
        if (result.seq !== progress.lastSeq) {
          progress.lastSeq = result.seq;
          progress.lastChange = Date.now();
        }
        if (result.stopId === params.stopId && result.cancelRequested && typeof result.turn === 'number') {
          progress.cancelledTurn = result.turn;
        }
        progress.foreground = result.foreground;
        progress.stage = result.foreground ? DesktopStopStage.Draining
          : progress.cancelledTurn !== undefined ? DesktopStopStage.Cancelling : DesktopStopStage.Received;
        repeatedCold = repeatedColdReceipt(progress, params.stopId, result);
        if (!repeatedCold && (cancel || terminal.includes(result.status as End))) console.info('[DshDesktopStop] Receipt', {
          sessionId: id, runId: intent.runId, stopId: params.stopId, turn: result.turn, stage: progress.stage,
          elapsedMs: Date.now() - started, totalMs: Date.now() - progress.since, waitMs, inspections,
          status: result.status, foreground: result.foreground,
        });
        return result;
      } catch (error) {
        check();
        progress.coldReceipt = undefined;
        progress.failures++;
        report(delivery.aborted);
        if (cancel) return probe(false);
        // An ownership rejection or an unsupported operation does not imply
        // that the shared service has failed. Probe its independent health RPC.
        const heartbeat = AbortSignal.any([signal, AbortSignal.timeout(DesktopStopTiming.Delivery)]);
        try {
          await client.callOps(DshOpsAction.Health, {}, heartbeat, check);
          progress.missedHeartbeats = 0;
        } catch {
          check();
          progress.missedHeartbeats++;
        }
        throw error;
      }
    };
    signal.onabort = () => report(true);
    try {
      observation = await probe(progress.cancelledTurn === undefined && progress.failures === 0);
      let attemptedTurn = progress.cancelledTurn ?? (sent && observation.canCancel !== false ? observation.turn : undefined);
      if (!sent && progress.cancelledTurn === undefined && (observation.canCancel || observation.status === DshRemoteTurnStatus.Queued)) {
        observation = await probe(true);
        attemptedTurn = observation.turn;
      }
      const backoff = inspectionBackoff(signal, progress.wake);
      let attemptedFinalization = false;
      if ((observation.status === DshRemoteTurnStatus.Unknown && observation.mayRepairInterruptedTurn !== true
        && !returnedInputTarget(observation) && !repeatedCold)
        || (observation.status === DshRemoteTurnStatus.Running && observation.canCancel === false)) report(false);
      for (;;) {
        check();
        if (!attemptedRepair && observation.status === DshRemoteTurnStatus.Unknown && observation.mayRepairInterruptedTurn === true) {
          attemptedRepair = true;
          const repaired = await client.callOps<boolean>(DshOpsAction.RepairInterruptedRemoteTurn, {
            sessionId: intent.nativeId, requestId: intent.requestId,
            ...(params.localSteerIds?.length ? { localSteerIds: params.localSteerIds } : {}),
          }, signal, check).catch((error: unknown) => {
            if (!signal.aborted && !repeatedCold) report(false, 'Repair RPC failed');
            throw error;
          });
          check();
          if (repaired === true) {
            observation = await client.callOps<Status>(DshOpsAction.InspectDesktopTurn, params, signal, check);
            continue;
          }
          if (!repeatedCold) report(false);
        }
        const discard = observation.canFinalizeChildren === true && observation.status === DshRemoteTurnStatus.Running;
        if (discard || observation.status === DshRemoteTurnStatus.Unknown && isIdleChildCandidate(observation)) {
          const turn = observation.turn;
          if (!Number.isSafeInteger(turn)) return false;
          recoveryTarget = RecoveryTarget.Children;
          check();
          const receipt = await client.callOps<Status>(discard ? DshOpsAction.CancelDesktopTurn : DshOpsAction.InspectDesktopTurn,
            { ...params, confirmChildren: { turn } }, signal, check);
          check();
          if (receipt.turn !== turn || receipt.hasActiveRun !== false || (discard
            ? receipt.status !== DshRemoteTurnStatus.Cancelled || !receipt.childDiscardConfirmed
            : receipt.status !== DshRemoteTurnStatus.Interrupted || !receipt.idleChildrenConfirmed)) return false;
          observation = receipt;
        }
        if (observation.childDiscardConfirmed) {
          // A previous attempt may have persisted the discard but lost its reply.
          if (observation.status !== DshRemoteTurnStatus.Cancelled || observation.hasActiveRun !== false
            || !Number.isSafeInteger(observation.turn)) return false;
          recoveryTarget = RecoveryTarget.Children;
          check();
        }
        const target = returnedInputTarget(observation);
        if (target || terminal.includes(observation.status as End)) {
          const turn = target?.turn ?? observation.turn;
          if (target) {
            if (progress.cancelledTurn !== undefined && target.turn !== progress.cancelledTurn) return false;
            recoveryTarget = RecoveryTarget.Input;
            const receipt = await withdrawReturnedInput(client, params, target, signal, check);
            if (!receipt) {
              report(false, 'Returned input could not be verified or withdrawn');
              return false;
            }
            observation = receipt;
          }
          // Finish a previously requested desktop stop after a crash, using
          // the same exclusive terminal proof as normal steer recovery. The
          // stop intent deliberately cancels the pending input.
          if (observation.stranded?.length && params.localSteerIds?.length) {
            const guardStop = () => {
              check();
              if (store.get('runCommand:' + id) !== null || store.get('inputFence:' + id)) throw new Error('Desktop stop ownership changed');
            };
            guardStop();
            if (await client.callOps<boolean>(DshOpsAction.RecoverDesktopSteers,
              { ...params, expected: observation.stranded }, signal, guardStop) !== true) return false;
            guardStop();
            observation = await client.callOps<Status>(DshOpsAction.InspectDesktopTurn, params, signal, guardStop);
            guardStop();
            if (!terminal.includes(observation.status as End) || observation.hasActiveRun !== false) return false;
          }
          // A successor visible in the native session owns its own status and controls.
          if (observation.hasActiveRun !== false) return false;
          if (observation.recoveredCompletedCua) {
            if (!params.recoverCompletedCua || observation.status !== DshRemoteTurnStatus.Succeeded
              || observation.hasActiveRun !== false || !priorDesktopStop()) return false;
          } else if (this.deps.beforeOfflineSettle) {
            await this.deps.beforeOfflineSettle(id, intent.requestId, check);
          }
          // A previous worker may have committed an interruption and lost the RPC reply.
          const interruptedStop = observation.status === DshRemoteTurnStatus.Interrupted
            && (attemptedRepair || store.get('pendingRunStop:' + id) !== null);
          if (recoveryTarget !== undefined || interruptedStop || this.deps.beforeOfflineSettle && !observation.recoveredCompletedCua) {
            // A stop can race a natural completion, failure, or interruption.
            // Replay may have yielded to a successor in any of these cases.
            check();
            const fresh = await client.callOps<Status>(DshOpsAction.InspectDesktopTurn,
              observation.idleChildrenConfirmed ? { ...params, confirmChildren: { turn } } : params, signal, check);
            if (fresh.status !== observation.status || fresh.turn !== turn || fresh.hasActiveRun !== false
              || fresh.stopId !== undefined && fresh.stopId !== params.stopId
              || fresh.accepted === false && observation.accepted !== false
              || observation.idleChildrenConfirmed && !fresh.idleChildrenConfirmed
              || observation.childDiscardConfirmed && !fresh.childDiscardConfirmed) {
              report(false, 'Desktop turn changed during settlement');
              return false;
            }
          }
          let clearedPendingRunStop = false;
          this.deps.runSessionTransaction(() => {
            check();
            clearedPendingRunStop = recoveryTarget !== undefined
              || ((attemptedRepair || interruptedStop) && store.get('pendingRunStop:' + id) !== null
                && canConfirmDesktopRecovery(store, id, intent.runId, intent.route));
            this.deps.settle(id, intent.requestId, observation.status as End);
            store.remove(prefix + id);
            if (clearedPendingRunStop) store.remove('pendingRunStop:' + id);
          });
          if (interruptedStop) console.log('[DshDesktopStop] Interrupted stop settled', {
            sessionId: id, runId: intent.runId, stopId: params.stopId, turn,
            attemptedRepair, clearedPendingRunStop, elapsedMs: Date.now() - progress.since,
          });
          return true;
        }
        if (observation.status !== DshRemoteTurnStatus.Running && observation.status !== DshRemoteTurnStatus.Queued) return false;
        const waiting = performance.now();
        await backoff();
        waitMs += Math.round(performance.now() - waiting);
        check();
        observation = await probe(false);
        if ((observation.canCancel && observation.turn !== attemptedTurn) || (observation.canFinalizeStop && !attemptedFinalization)) {
          attemptedFinalization = observation.canFinalizeStop === true;
          observation = await probe(true);
          attemptedTurn = observation.turn;
        }
      }
    } catch (error) {
      if (recoveryTarget && !signal.aborted && !this.retries.has(id)) report(false, 'Targeted stop could not be confirmed');
      throw error;
    } finally {
      signal.onabort = null;
    }
  }
}
