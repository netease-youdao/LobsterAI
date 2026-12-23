import { setTimeout as delay } from 'node:timers/promises';

import { DshOpsAction, DshRemoteTurnUnknownReason } from '../../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import { sameOwner } from '../../remote/canonical';
import type { RemoteStore } from '../../remote/remoteStore';
import type { CoworkSessionRecoverySnapshot } from '../agentEngine/types';
import { canConfirmDesktopRecovery, isIdleChildCandidate } from './dshDesktopChildRecovery';
import type { SteerEvidence } from './dshRecoveredSteers';
import { type DshRemoteTurnEvidence, DshRemoteTurnStatus } from './dshRemoteTurnEvidence';
import type { DshTypertClient } from './dshTypertClient';

const prefix = 'desktopStop:';
const terminal = [DshRemoteTurnStatus.Cancelled, DshRemoteTurnStatus.Succeeded, DshRemoteTurnStatus.Failed, DshRemoteTurnStatus.Interrupted] as const;
type End = typeof terminal[number];
type Intent = { requestId: string; runId: string; nativeId: string; owner: RemoteOwner | null; route: string };
type Status = SteerEvidence & { status?: string; turn?: number; hasActiveRun?: boolean; canCancel?: boolean; canFinalizeStop?: boolean;
  accepted?: boolean; canFinalizeChildren?: boolean; idleChildrenConfirmed?: boolean; childDiscardConfirmed?: boolean;
  mayRepairInterruptedTurn?: boolean;
  pendingItem?: string; activity?: CoworkSessionRecoverySnapshot['activity'];
  unknownReason?: string; foreignSourceKinds?: string[]; recoveredCompletedCua?: boolean };

export class DshDesktopStop {
  private readonly pending = new Map<string, { requestId: string; work: Promise<boolean> }>();
  private recovering?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: {
    store(): RemoteStore | undefined;
    runSessionTransaction(operation: () => void): void;
    owner(): RemoteOwner | null;
    route(): string;
    client(): DshTypertClient | null;
    evidence: DshRemoteTurnEvidence;
    beforeOfflineSettle?: (sessionId: string, requestId: string, check: () => void) => Promise<void>;
    settle(sessionId: string, requestId: string, status: End): void;
  }) {}

  request(id: string, requestId: string, checkAccess?: () => void): Promise<boolean> {
    const binding = this.deps.evidence.binding(id, requestId);
    if (!binding) return Promise.resolve(false);
    const intent: Intent = { owner: this.deps.owner(), route: this.deps.route(), runId: binding.remoteRunId, nativeId: binding.sessionKey, requestId };
    const store = this.deps.store();
    if (!store) return Promise.resolve(false);
    checkAccess?.();
    this.check(id, intent, store);
    store.transaction(() => {
      store.put(prefix + id, intent);
      store.updateRun(id, RemoteRunStatus.Cancelling);
    });
    return this.resume(id, intent, checkAccess).then(settled => {
      if (!settled) {
        // Recheck the original authority before recording an unconfirmed stop.
        try {
          checkAccess?.();
          this.check(id, intent, store);
          if (store.run(id)?.status === RemoteRunStatus.Cancelling && store.get<Intent>(prefix + id)?.requestId === requestId) {
            store.updateRun(id, RemoteRunStatus.Reconciling);
          }
        } catch { /* A successor or another owner may already control the session. */ }
        this.scheduleRecovery(0);
      }
      return settled;
    });
  }

  async stopLiveTurn(turn: { dshSessionId: string; traceId: string; requestId?: string; currentDshTurnNumber: number | null; goalArmed: boolean },
    active: () => boolean, check: () => void): Promise<End | null> {
    const client = this.deps.client();
    if (!client) return null;
    const signal = AbortSignal.timeout(5000);
    const guard = () => {
      signal.throwIfAborted();
      check();
      if (!active() || this.deps.client() !== client) throw new Error('Desktop turn changed');
    };
    try {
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
          await delay(100, undefined, { signal });
          check();
          observed = await client.callOps<Status>(DshOpsAction.InspectBoundDesktopTurn, target, signal);
        } while (observed.status === DshRemoteTurnStatus.Running);
      } else {
        let attemptedFinalization = false;
        while (observed.status === DshRemoteTurnStatus.Running || observed.status === DshRemoteTurnStatus.Queued) {
          await delay(100, undefined, { signal });
          check();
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

  // A short-lived history query must not own the five-second stop worker.
  // Join the same independently guarded recovery used on startup and allow a
  // fast receipt to unblock this request without starting a second inspection.
  observePending(id: string, requestId: string, checkAccess: () => void): Promise<void> | undefined {
    checkAccess();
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

  private scheduleRecovery(attempt: number): void {
    if (this.retry || attempt > 2) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      this.recover(attempt + 1);
    }, [1000, 3000, 10000][attempt]);
    this.retry.unref();
  }

  recover(attempt = 0): void {
    const store = this.deps.store();
    if (!store || this.recovering) return;
    this.recovering = (async () => {
      let after: string | undefined;
      let unresolved = false;
      do {
        const page = store.scanEntries<Intent>(prefix, { after, limit: 32 });
        for (const row of page.rows) {
          if (row.state === 'valid' && row.value?.requestId) {
            const id = row.key.slice(prefix.length);
            const actor = this.deps.owner();
            if (actor !== null ? !sameOwner(actor, row.value.owner) : row.value.owner !== null) continue;
            if (this.deps.route() === row.value.route && this.isPending(id)) {
              if (!(await this.resume(id, row.value))) unresolved = true;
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
      if (unresolved) this.scheduleRecovery(attempt);
    })().catch((): void => undefined).finally(() => { this.recovering = undefined; });
  }

  private check(id: string, intent: Intent, store: RemoteStore, targeted = false): void {
    const actor = this.deps.owner();
    if (this.deps.route() !== intent.route) throw new Error('Desktop stop route changed');
    if (actor !== null ? !sameOwner(actor, intent.owner) : intent.owner !== null) throw new Error('Desktop stop owner changed');
    try { store.assertActor(id, actor); }
    catch (error) {
      if (targeted) throw error;
      store.assertQuarantinedStop(id, intent.runId, actor);
    }
    const binding = this.deps.evidence.binding(id, intent.requestId);
    if (binding?.remoteRunId !== intent.runId || binding.sessionKey !== intent.nativeId) throw new Error('Desktop stop binding changed');
    if (targeted && (!canConfirmDesktopRecovery(store, id, intent.runId, intent.route) || binding.localSteerIds?.length)) {
      throw new Error('Desktop recovery ownership changed');
    }
  }

  private resume(id: string, intent: Intent, checkAccess?: () => void): Promise<boolean> {
    const current = this.pending.get(id);
    if (current) return current.requestId === intent.requestId ? current.work : Promise.resolve(false);
    const work = this.apply(id, intent, checkAccess).catch(() => false).finally(() => {
      if (this.pending.get(id)?.work === work) this.pending.delete(id);
    });
    this.pending.set(id, { requestId: intent.requestId, work });
    return work;
  }

  private async apply(id: string, intent: Intent, checkAccess?: () => void): Promise<boolean> {
    const client = this.deps.client();
    const store = this.deps.store();
    if (!client || !store) return false;
    const signal = AbortSignal.timeout(5000);
    let confirmingInput = false;
    let confirmingChildren = false;
    const check = () => {
      signal.throwIfAborted();
      checkAccess?.();
      if (this.deps.client() !== client || this.deps.store() !== store) throw new Error('Desktop stop Host or store changed');
      this.check(id, intent, store, confirmingInput || confirmingChildren);
      const saved = store.get<Intent>(prefix + id);
      if (saved?.requestId !== intent.requestId || saved.runId !== intent.runId || saved.nativeId !== intent.nativeId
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
    const params = { sessionId: intent.nativeId, requestId: intent.requestId,
      ...(store.get('runCommand:' + id) === null ? {
        localSteerIds: binding.localSteerIds,
        ...(priorDesktopStop() ? { recoverCompletedCua: true } : {}),
      } : {}) };
    let observation: Status = {};
    const report = (timeout: boolean, detail?: string) => console.warn('[DshDesktopStop] Stop unconfirmed', {
      timeout, status: observation.status, turn: observation.turn, canCancel: observation.canCancel,
      reason: observation.unknownReason ?? (observation.foreignSourceKinds?.length ? DshRemoteTurnUnknownReason.ForeignInput : detail),
      sources: observation.foreignSourceKinds, activity: observation.activity, confirmingInput,
    });
    signal.onabort = () => report(true);
    try {
      observation = await client.callOps<Status>(DshOpsAction.CancelDesktopTurn, params, signal, check);
      let attemptedTurn = observation.canCancel === false ? undefined : observation.turn;
      let attemptedFinalization = false;
      let attemptedRepair = false;
      if ((observation.status === DshRemoteTurnStatus.Unknown && observation.mayRepairInterruptedTurn !== true)
        || (observation.status === DshRemoteTurnStatus.Running && observation.canCancel === false)) report(false);
      for (;;) {
        check();
        if (!attemptedRepair && observation.status === DshRemoteTurnStatus.Unknown && observation.mayRepairInterruptedTurn === true) {
          attemptedRepair = true;
          const repaired = await client.callOps<boolean>(DshOpsAction.RepairInterruptedRemoteTurn, {
            sessionId: intent.nativeId, requestId: intent.requestId,
            ...(params.localSteerIds?.length ? { localSteerIds: params.localSteerIds } : {}),
          }, signal, check);
          check();
          if (repaired === true) {
            observation = await client.callOps<Status>(DshOpsAction.InspectDesktopTurn, params, signal, check);
            continue;
          }
          report(false);
        }
        const discard = observation.canFinalizeChildren === true && observation.status === DshRemoteTurnStatus.Running;
        if (discard || observation.status === DshRemoteTurnStatus.Unknown && isIdleChildCandidate(observation)) {
          const turn = observation.turn;
          if (!Number.isSafeInteger(turn)) return false;
          confirmingChildren = true;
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
          confirmingChildren = true;
          check();
        }
        if (terminal.includes(observation.status as End)) {
          // DSH returns an unopened step's claim to next-turn before reporting
          // the user abort. Only an explicit local stop may withdraw that item.
          const { turn, pendingItem, activity } = observation;
          if (observation.status === DshRemoteTurnStatus.Cancelled && observation.hasActiveRun === true
            && Number.isSafeInteger(turn) && typeof pendingItem === 'string' && pendingItem
            && activity?.nextTurn === 1 && activity.nextStep === 0 && activity.children === 0 && !activity.agentRunning) {
            confirmingInput = true;
            check();
            const receipt = await client.callOps<Status>(DshOpsAction.CancelDesktopTurn,
              { ...params, confirmReturnedInput: { turn, itemId: pendingItem } }, signal, check);
            check();
            if (receipt.status !== DshRemoteTurnStatus.Cancelled || receipt.turn !== turn || receipt.hasActiveRun !== false) {
              report(false, 'Returned desktop input could not be verified or withdrawn');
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
          if (confirmingInput || confirmingChildren) {
            // Replay may have yielded to a successor. Read once more before committing.
            check();
            const fresh = await client.callOps<Status>(DshOpsAction.InspectDesktopTurn,
              observation.idleChildrenConfirmed ? { ...params, confirmChildren: { turn } } : params, signal, check);
            if (fresh.status !== observation.status || fresh.turn !== turn || fresh.hasActiveRun !== false
              || observation.idleChildrenConfirmed && !fresh.idleChildrenConfirmed
              || observation.childDiscardConfirmed && !fresh.childDiscardConfirmed) {
              report(false, 'Desktop turn changed after withdrawal');
              return false;
            }
          }
          this.deps.runSessionTransaction(() => {
            check();
            const clearPendingRunStop = confirmingInput || confirmingChildren
              || (attemptedRepair && canConfirmDesktopRecovery(store, id, intent.runId, intent.route));
            this.deps.settle(id, intent.requestId, observation.status as End);
            store.remove(prefix + id);
            if (clearPendingRunStop) store.remove('pendingRunStop:' + id);
          });
          return true;
        }
        if (observation.status !== DshRemoteTurnStatus.Running && observation.status !== DshRemoteTurnStatus.Queued) return false;
        await delay(200, undefined, { signal });
        observation = await client.callOps<Status>(DshOpsAction.InspectDesktopTurn, params, signal, check);
        if ((observation.canCancel && observation.turn !== attemptedTurn) || (observation.canFinalizeStop && !attemptedFinalization)) {
          attemptedFinalization = observation.canFinalizeStop === true;
          attemptedTurn = observation.turn;
          observation = await client.callOps<Status>(DshOpsAction.CancelDesktopTurn, params, signal, check);
        }
      }
    } finally {
      signal.onabort = null;
    }
  }
}
