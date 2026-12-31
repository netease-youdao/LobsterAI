import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { TaskStatus } from '../../../scheduledTask/constants';
import { CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, DshRemoteTurnStatus, DshRemoteTurnUnknownReason, DshStepContextSource } from '../../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import type { RemoteStore } from '../../remote/remoteStore';
import type { CoworkSessionRecoverySnapshot } from '../agentEngine/types';
import { isIdleChildCandidate } from './dshDesktopChildRecovery';
import { recoverDesktopSteers, type SteerEvidence } from './dshRecoveredSteers';
import { observingDeletionStop, returnedInputTarget, withdrawReturnedInput } from './dshReturnedInput';
import type { DshTypertClient } from './dshTypertClient';

/** Discriminator on persisted gatewayRun records. Older OpenClaw records have a boot UUID. */
export const DSH_REMOTE_BINDING_VERSION = 'dsh-v1';

export { DshRemoteTurnStatus };
type Evidence = { status: DshRemoteTurnStatus; accepted?: boolean; turn?: number | null; canCancel?: boolean; hasActiveRun?: boolean;
  activity?: CoworkSessionRecoverySnapshot['activity']; pendingItem?: string; pendingReturnedInputFlush?: { turn: number | null; itemId: string };
  records?: Record<string, unknown>[]; hasMore?: boolean; mayRepairInterruptedTurn?: boolean; overflowRollbackSession?: string; unknownReason?: DshRemoteTurnUnknownReason; foreignSourceKinds?: string[] };
interface Binding {
  gatewayBootId: string;
  sessionKey: string;
  runId: string;
  remoteRunId: string;
  localSteerIds?: string[];
  localSteerClients?: Record<string, string>;
  transportStarted?: boolean;
}

interface OverflowRollback {
  sessionId: string;
  successor: string | null;
  requestId?: string;
  remoteRunId?: string;
}

const rollbackKey = (nativeId: string) => `dshOverflowRollback:${nativeId}`;

export class DshRemoteTurnEvidence {
  private readonly observers = new Map<string, { client: DshTypertClient; binding: Binding; abort: AbortController; ready: Promise<boolean> }>();

  stopObservation(sessionId: string): void {
    this.observers.get(sessionId)?.abort.abort();
    this.observers.delete(sessionId);
  }

  async observe(sessionId: string, runId: string, snapshot: CoworkSessionRecoverySnapshot,
    onTerminal: (status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted') => void, onLost: () => void, beforeApply?: () => void): Promise<boolean> {
    const client = this.getClient();
    const binding = this.binding(sessionId, snapshot.runId);
    if (!client || !binding || snapshot.runId !== binding.runId || snapshot.status !== DshRemoteTurnStatus.Running || binding.remoteRunId !== runId
      || binding.sessionKey !== snapshot.sessionKey || snapshot.gatewayBootId !== DSH_REMOTE_BINDING_VERSION) return false;
    const existing = this.observers.get(sessionId);
    if (existing?.client === client && existing.binding.runId === binding.runId && existing.binding.remoteRunId === runId
      && existing.binding.sessionKey === binding.sessionKey) return existing.ready;
    this.stopObservation(sessionId);
    const abort = new AbortController();
    const ready = Promise.withResolvers<boolean>();
    const timeout = setTimeout(() => {
      if (this.observers.get(sessionId)?.abort === abort) this.stopObservation(sessionId);
    }, 4000);
    timeout.unref();
    abort.signal.addEventListener('abort', () => {
      clearTimeout(timeout);
      ready.resolve(false);
    }, { once: true });
    this.observers.set(sessionId, { client, binding, abort, ready: ready.promise });
    const check = () => {
      abort.signal.throwIfAborted();
      beforeApply?.();
      const current = this.binding(sessionId, binding.runId);
      if (current?.remoteRunId !== runId || current.sessionKey !== binding.sessionKey || this.getClient() !== client) {
        throw new Error('DSH observation binding changed');
      }
    };
    // Observation cannot start an agent, enqueue input, or resend a pending decision.
    void (async () => {
      let opened = false;
      let settled = false;
      try {
        // The wire schema accepts only literal true or omission for assistantStream.
        const stream = client.followSession({ address: { kind: 'session', sessionId: binding.sessionKey },
          activate: false }, abort.signal);
        for await (const frame of stream) {
          check();
          if (!opened && frame.type !== 'snapshot') throw new Error('Missing opening DSH session snapshot');
          const type = (frame.event as { type?: string } | undefined)?.type;
          if (frame.type !== 'snapshot' && type !== 'turn/end' && type !== 'agent/inbox/spliced') continue;
          const evidence = await this.query(sessionId, binding.runId, check);
          check();
          if (evidence?.hasActiveRun === false && (evidence.status === DshRemoteTurnStatus.Cancelled
            || evidence.status === DshRemoteTurnStatus.Failed || evidence.status === DshRemoteTurnStatus.Interrupted || evidence.status === DshRemoteTurnStatus.Succeeded)) {
            onTerminal(evidence.status);
            settled = true;
            return;
          }
          // No more events are guaranteed after a terminal frame. If it is
          // ambiguous or still busy, return control to bounded reconciliation.
          if (evidence?.status !== DshRemoteTurnStatus.Running) return;
          if (!opened) {
            clearTimeout(timeout);
            opened = true;
            ready.resolve(true);
          }
        }
      } catch (error) {
        if (!abort.signal.aborted) console.warn('[DshRemoteTurnEvidence] Session observation failed', {
          sessionId, runId, opened, code: (error as { code?: string })?.code ?? (error instanceof Error ? error.name : undefined),
        });
      } finally {
        if (this.observers.get(sessionId)?.abort === abort) {
          this.stopObservation(sessionId);
          // An opening failure stays in the existing bounded recovery schedule.
          if (opened && !settled) onLost();
        }
      }
    })();
    return await ready.promise && this.observers.get(sessionId)?.abort === abort;
  }

  constructor(
    private readonly getStore: () => { remote?: RemoteStore; runSessionTransaction: CoworkStore['runSessionTransaction'];
      getSession(id: string, limit?: number): { claudeSessionId?: string | null; scheduledTaskId?: string | null; status?: string } | null | undefined },
    private readonly getClient: () => DshTypertClient | null,
    private readonly applyPage?: (id: string, nativeId: string, requestId: string, events: Record<string, unknown>[]) => void,
  ) {}

  private runBinding(sessionId: string, requestId?: string): Binding | null {
    const cowork = this.getStore();
    const store = cowork.remote;
    if (!store) return null;
    const binding = store.get<Binding>(`gatewayRun:${sessionId}`);
    if (binding?.gatewayBootId !== DSH_REMOTE_BINDING_VERSION || !binding.sessionKey || !binding.runId
      || binding.remoteRunId !== store.run(sessionId)?.runId || (requestId && requestId !== binding.runId)) return null;
    return binding;
  }

  binding(sessionId: string, requestId?: string): Binding | null {
    const binding = this.runBinding(sessionId, requestId);
    if (!binding) return null;
    const currentNative = this.getStore().getSession(sessionId, 0)?.claudeSessionId;
    if (currentNative !== DSH_SESSION_ID_PREFIX + binding.sessionKey
      && !(binding.sessionKey.startsWith('session-') && currentNative === binding.sessionKey)) return null;
    return binding;
  }

  isRollbackSource(nativeId: string): boolean {
    return Boolean(this.getStore().remote?.get(rollbackKey(nativeId)));
  }

  recordRollback(sessionId: string, source: string, successor: string | null, requestId?: string): void {
    const binding = requestId && this.binding(sessionId, requestId);
    this.getStore().remote?.put(rollbackKey(source), {
      sessionId, successor, ...(binding && binding.sessionKey === source ? { requestId, remoteRunId: binding.remoteRunId } : {}),
    } satisfies OverflowRollback);
  }

  private async queryRolledBackFailure(sessionId: string, requestId: string | undefined, beforeApply?: () => void): Promise<CoworkSessionRecoverySnapshot | null> {
    const store = this.getStore();
    const client = this.getClient();
    const binding = this.runBinding(sessionId, requestId);
    const current = store.getSession(sessionId, 0)?.claudeSessionId;
    if (!binding || !client || !store.remote || current === undefined) return null;
    const successor = current?.replace(/^dsh:/u, '') ?? null;
    const key = rollbackKey(binding.sessionKey);
    const saved = store.remote.get<OverflowRollback>(key);
    if (saved ? saved.sessionId !== sessionId || saved.successor !== successor || saved.requestId !== binding.runId
      || saved.remoteRunId !== binding.remoteRunId : !successor?.startsWith('session-')) return null;
    const proof = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, {
      sessionId: binding.sessionKey, requestId: binding.runId,
      ...(!saved ? { overflowRollbackSession: successor } : {}),
    }, AbortSignal.timeout(4_000));
    beforeApply?.();
    const now = this.runBinding(sessionId, binding.runId);
    if ((!saved && proof.overflowRollbackSession !== successor) || now?.sessionKey !== binding.sessionKey || now.remoteRunId !== binding.remoteRunId
      || store.getSession(sessionId, 0)?.claudeSessionId !== current || proof.status !== DshRemoteTurnStatus.Failed
      || proof.hasActiveRun !== false) return null;
    if (!saved) store.remote.put(key, { sessionId, successor, requestId: binding.runId, remoteRunId: binding.remoteRunId } satisfies OverflowRollback);
    return { sessionKey: binding.sessionKey, gatewayBootId: DSH_REMOTE_BINDING_VERSION, runId: binding.runId,
      status: DshRemoteTurnStatus.Failed, hasActiveRun: false };
  }

  /** The intent is durable before the native send. Only host-consumed IDs can contribute to terminal evidence. */
  bindDesktopSteer(sessionId: string, nativeId: string, requestId: string | undefined, clientSteerId: string): string | undefined {
    if (!requestId) return;
    const store = this.getStore().remote;
    const binding = this.binding(sessionId, requestId);
    if (!store || binding?.sessionKey !== nativeId || store.get(`runCommand:${sessionId}`) !== null) return;
    const id = 'desktop-steer-' + createHash('sha256')
      .update(JSON.stringify([binding.remoteRunId, requestId, clientSteerId])).digest('hex');
    if (!binding.localSteerIds?.includes(id)) {
      store.put(`gatewayRun:${sessionId}`, { ...binding, localSteerIds: [...binding.localSteerIds ?? [], id],
        localSteerClients: { ...binding.localSteerClients, [id]: clientSteerId } });
    }
    return id;
  }

  /** A late ACK may describe an already finished turn. Observe only the exact admitted steer. */
  async reconcileDesktopSteer(sessionId: string, requestId: string, steerId: string, check: () => void,
    restore: (runId: string, snapshot: CoworkSessionRecoverySnapshot) => boolean | Promise<boolean>): Promise<void> {
    const binding = this.binding(sessionId, requestId);
    const client = this.getClient();
    if (!client || !binding?.localSteerIds?.includes(steerId)) return;
    const proof = await client.callOps(DshOpsAction.InspectRemoteTurn,
      { sessionId: binding.sessionKey, requestId: steerId }, AbortSignal.timeout(4_000));
    check();
    if (proof.accepted !== true || this.binding(sessionId, requestId)?.remoteRunId !== binding.remoteRunId) return;
    const original = await this.query(sessionId, requestId, check);
    if (original?.hasActiveRun && (proof.status === DshRemoteTurnStatus.Running || proof.status === DshRemoteTurnStatus.Queued)) {
      if (await restore(binding.remoteRunId, { ...original, status: DshRemoteTurnStatus.Running }) === false) {
        throw new Error('Could not observe admitted DSH steer');
      }
    }
  }

  // Older scheduled retries could replace the native session before failing dispatch.
  // Only inspect the previous scheduler receipt. Never replay into or control its successor.
  private async previousScheduledOutcome(sessionId: string, requestId: string, check: () => void): Promise<CoworkSessionRecoverySnapshot | null> {
    const cowork = this.getStore();
    const remote = cowork.remote;
    const client = this.getClient();
    const taskId = cowork.getSession(sessionId, 0)?.scheduledTaskId;
    if (!remote || !client || !taskId) return null;
    const original = remote.get<Binding>(`gatewayRun:${sessionId}`);
    const run = remote.run(sessionId);
    if (!original?.sessionKey || original.gatewayBootId !== DSH_REMOTE_BINDING_VERSION || original.runId !== requestId
      || original.remoteRunId !== run?.runId || run.status !== RemoteRunStatus.Reconciling
      || !remote.db.prepare('SELECT 1 FROM lobster_scheduled_task_runs WHERE id=? AND session_id=? AND task_id=? AND status=?')
        .get(requestId, sessionId, taskId, TaskStatus.Success)) return null;
    check();
    const proof = await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId: original.sessionKey, requestId }, AbortSignal.timeout(4_000));
    check();
    if (proof.accepted !== true || proof.status !== DshRemoteTurnStatus.Succeeded || proof.hasActiveRun !== false) return null;
    return { runId: requestId, sessionKey: original.sessionKey, gatewayBootId: original.gatewayBootId,
      status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false };
  }

  async query(sessionId: string, requestId?: string, beforeApply?: () => void, repairInterrupted = false,
    recoveryGuard = repairInterrupted ? beforeApply : undefined): Promise<CoworkSessionRecoverySnapshot | null> {
    const binding = this.binding(sessionId, requestId);
    if (!binding) {
      if (beforeApply && requestId) {
        const scheduled = await this.previousScheduledOutcome(sessionId, requestId, beforeApply);
        if (scheduled) return scheduled;
      }
      return this.queryRolledBackFailure(sessionId, requestId, beforeApply);
    }
    const client = this.getClient();
    if (!client) return null;
    const cowork = this.getStore();
    const store = cowork.remote;
    const cursorKey = `dshReplayCursor:${sessionId}:${binding.runId}`;
    let evidence: Evidence & SteerEvidence;
    let recovered = false;
    for (;;) {
      const afterSeq = beforeApply && store ? store.get<number>(cursorKey) ?? -1 : undefined;
      evidence = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, {
        sessionId: binding.sessionKey, requestId: binding.runId, afterSeq,
        ...(afterSeq === undefined && observingDeletionStop(store, sessionId) ? { flushPendingDiscard: true } : {}),
        ...(binding.localSteerIds?.length && store?.get(`runCommand:${sessionId}`) === null ? { localSteerIds: binding.localSteerIds } : {}),
      }, AbortSignal.timeout(4_000));
      const current = this.binding(sessionId, binding.runId);
      if (current?.sessionKey !== binding.sessionKey || current.remoteRunId !== binding.remoteRunId) return null;
      beforeApply?.();
      if (!recovered && recoveryGuard && store && binding.localSteerIds?.length
        && (evidence.stranded?.length || evidence.discardedSteers?.length)
        && store.get(`desktopStop:${sessionId}`) === null && !store.get(`inputFence:${sessionId}`)) {
        const check = () => {
          recoveryGuard();
          const bound = this.binding(sessionId, binding.runId);
          if (this.getClient() !== client || bound?.sessionKey !== binding.sessionKey || bound.remoteRunId !== binding.remoteRunId
            || JSON.stringify(bound.localSteerIds) !== JSON.stringify(binding.localSteerIds)
            || store.get(`runCommand:${sessionId}`) !== null || store.get(`desktopStop:${sessionId}`) !== null
            || store.get(`inputFence:${sessionId}`)) throw new Error('Desktop steer ownership changed');
          store.assertNoDeletionEffect(sessionId);
        };
        // An older Host may have disposed its inbox after the failure. Only
        // restore those receipts for an unfinished dispatch of this desktop.
        const restoreDisposed = (evidence.status === DshRemoteTurnStatus.Failed || evidence.status === DshRemoteTurnStatus.Interrupted)
          && !!evidence.discardedSteers?.length
          && store.run(sessionId)?.status === RemoteRunStatus.Reconciling && store.isPriorDesktopDispatch(sessionId, binding.remoteRunId);
        recovered = await recoverDesktopSteers(store, client, sessionId, binding, evidence, check, restoreDisposed);
        if (recovered) continue; // Only a fresh terminal snapshot can release the original run.
      }
      if (repairInterrupted && beforeApply && evidence.mayRepairInterruptedTurn === true) {
        repairInterrupted = false;
        if (await client.callOps<boolean>(DshOpsAction.RepairInterruptedRemoteTurn, {
          sessionId: binding.sessionKey, requestId: binding.runId,
          ...(binding.localSteerIds?.length && store?.get(`runCommand:${sessionId}`) === null
            ? { localSteerIds: binding.localSteerIds } : {}),
        }, AbortSignal.timeout(4_000), beforeApply) === true) {
          beforeApply();
          continue; // Re-read the committed native terminal and replay through the normal cursor.
        }
      }
      if (afterSeq === undefined || !this.applyPage || !store) break;
      if (!evidence.records?.length) {
        if (evidence.hasMore || evidence.status !== DshRemoteTurnStatus.Unknown && !Array.isArray(evidence.records)) throw new Error('Incomplete DSH transcript page');
        break;
      }
      const events = evidence.records;
      let lastSeq = afterSeq;
      for (const event of events) {
        if (typeof event.seq !== 'number' || !Number.isSafeInteger(event.seq) || event.seq <= lastSeq) throw new Error('Invalid DSH transcript page');
        lastSeq = event.seq;
      }
      const committed = cowork.runSessionTransaction(() => {
        if ((store.get<number>(cursorKey) ?? -1) !== afterSeq) return false;
        beforeApply?.();
        this.applyPage!(sessionId, binding.sessionKey, binding.runId, events);
        store.put(cursorKey, lastSeq);
        return true;
      });
      if (committed && !evidence.hasMore) break;
    }
    // A pre-receipt CUA cancellation could clear the program environment and
    // leave the already delivered *next* turn unresolved without a stop intent.
    const canRecoverReset = () => store && cowork.getSession(sessionId, 0)?.status === CoworkSessionStatusValue.Completed
      && store.run(sessionId)?.status === RemoteRunStatus.Reconciling && store.isPriorDesktopDispatch(sessionId, binding.remoteRunId)
      && store.get(`runCommand:${sessionId}`) === null && !store.get(`inputFence:${sessionId}`);
    if (beforeApply && evidence.status === DshRemoteTurnStatus.Unknown && evidence.accepted === true
      && evidence.hasActiveRun === false && evidence.unknownReason === DshRemoteTurnUnknownReason.ForeignInput
      && evidence.foreignSourceKinds?.length === 1 && evidence.foreignSourceKinds[0] === DshStepContextSource.PtcMode
      && canRecoverReset()) {
      const proof = await client.callOps<Evidence & { recoveredCompletedCua?: boolean }>(DshOpsAction.InspectDesktopTurn, {
        sessionId: binding.sessionKey, requestId: binding.runId, recoverCompletedCua: true,
      }, AbortSignal.timeout(4_000));
      beforeApply();
      const current = this.binding(sessionId, binding.runId);
      if (current?.sessionKey !== binding.sessionKey || current.remoteRunId !== binding.remoteRunId) return null;
      if (proof.recoveredCompletedCua && proof.turn === evidence.turn && proof.hasActiveRun === false && canRecoverReset()
        && proof.status === DshRemoteTurnStatus.Succeeded) evidence = proof;
    }
    // Keep the ordinary remote outcome unknown. Only the local recovery
    // transaction can consume this additional, read-only proof of inactivity.
    let idleChildrenConfirmed = false;
    const canInspectChildren = () => {
      const status = store?.run(sessionId)?.status;
      // A completed stream needs no transcript replay and may have no replay guard.
      return status === RemoteRunStatus.Running
        ? cowork.getSession(sessionId, 0)?.status === CoworkSessionStatusValue.Completed
        : !!beforeApply && (status === RemoteRunStatus.Reconciling || status === RemoteRunStatus.WaitingLocal);
    };
    if (repairInterrupted && store && !binding.localSteerIds?.length
      && evidence.status === DshRemoteTurnStatus.Unknown && isIdleChildCandidate(evidence) && canInspectChildren()
      && store.get(`desktopStop:${sessionId}`) === null
      && store.get(`inputFence:${sessionId}`) === null) {
      const check = () => {
        beforeApply?.();
        const current = this.binding(sessionId, binding.runId);
        if (this.getClient() !== client || this.getStore().remote !== store || current?.sessionKey !== binding.sessionKey
          || current.remoteRunId !== binding.remoteRunId || current.localSteerIds?.length) throw new Error('Desktop binding changed');
      };
      check();
      const proof = await client.callOps<Evidence & { idleChildrenConfirmed?: boolean }>(DshOpsAction.InspectDesktopTurn, {
        sessionId: binding.sessionKey, requestId: binding.runId, confirmChildren: { turn: evidence.turn },
      }, AbortSignal.timeout(4_000), check);
      check();
      idleChildrenConfirmed = proof.idleChildrenConfirmed === true && proof.status === DshRemoteTurnStatus.Interrupted
        && proof.turn === evidence.turn && proof.hasActiveRun === false;
    }
    const status = evidence.status === DshRemoteTurnStatus.Queued ? DshRemoteTurnStatus.Running : evidence.status;
    // An accepted turn can disappear with a damaged journal tail. Only a previous
    // desktop that explicitly recorded "before POST" can corroborate an absent request.
    let requestNotReceived = false;
    if (beforeApply && evidence.status === DshRemoteTurnStatus.Unknown && evidence.accepted === false
      && evidence.turn === null && evidence.hasActiveRun === false && binding.transportStarted === false && !binding.localSteerIds?.length
      && store?.isPriorDesktopDispatch(sessionId, binding.remoteRunId) && store.run(sessionId)?.status === RemoteRunStatus.Reconciling
      && !store.get(`inputFence:${sessionId}`) && !store.get(`runCommand:${sessionId}`)) {
      const proof = await client.callOps<{ requestNotReceived?: boolean }>(DshOpsAction.InspectRemoteTurn, {
        sessionId: binding.sessionKey, requestId: binding.runId, confirmNotReceived: true,
      }, AbortSignal.timeout(4_000));
      beforeApply();
      requestNotReceived = proof.requestNotReceived === true;
    }
    const finalStatus = requestNotReceived ? DshRemoteTurnStatus.Failed : status;
    const unknownReason = finalStatus === DshRemoteTurnStatus.Unknown && typeof evidence.unknownReason === 'string'
      ? evidence.unknownReason
      : undefined;
    const foreignSourceKinds = finalStatus === DshRemoteTurnStatus.Unknown
      && Array.isArray(evidence.foreignSourceKinds)
      && evidence.foreignSourceKinds.length > 0
      ? evidence.foreignSourceKinds.filter((kind): kind is string => typeof kind === 'string' && kind.length > 0).slice(0, 8)
      : undefined;
    return {
      sessionKey: binding.sessionKey, gatewayBootId: DSH_REMOTE_BINDING_VERSION, runId: binding.runId,
      // A proven admission failure ends only the desktop dispatch. No native turn exists to replay.
      status: finalStatus,
      ...(idleChildrenConfirmed ? { idleChildrenConfirmed } : {}),
      ...(typeof evidence.hasActiveRun === 'boolean' ? { hasActiveRun: evidence.hasActiveRun } : {}),
      ...(evidence.activity ? { activity: evidence.activity } : {}),
      ...(unknownReason ? { unknownReason } : {}),
      ...(foreignSourceKinds?.length ? { foreignSourceKinds } : {}),
    };
  }

  async ownsInteraction(sessionId: string, requestId: string, nativeId: string, toolName: string, callId?: string | null): Promise<boolean> {
    const binding = this.binding(sessionId, requestId);
    const client = this.getClient();
    if (!binding || !client) return false;
    const proof = await client.callOps(DshOpsAction.InspectRemoteTurn, { sessionId: binding.sessionKey, requestId,
      interaction: { toolName, callId, ...(binding.sessionKey !== nativeId ? { childId: nativeId } : {}) } }, AbortSignal.timeout(3_000));
    return proof.interactionOwned === true && this.binding(sessionId, requestId)?.sessionKey === binding.sessionKey;
  }

  async cancel(sessionId: string, timeoutMs = 17_000, originalRequestId?: string, checkAccess?: () => void,
    checkReturnedInput?: (requestId: string) => void): Promise<boolean> {
    const binding = this.binding(sessionId, originalRequestId);
    const client = this.getClient();
    if (!binding || !client) return false;
    const signal = AbortSignal.timeout(Math.max(1, timeoutMs));
    const params = { sessionId: binding.sessionKey, requestId: binding.runId };
    const stillBound = () => {
      const current = this.binding(sessionId, binding.runId);
      return this.getClient() === client && current?.sessionKey === binding.sessionKey && current.remoteRunId === binding.remoteRunId;
    };
    const check = () => {
      signal.throwIfAborted();
      checkAccess?.();
      if (!stillBound()) throw new Error('Original DSH run changed');
    };
    const checkWithdrawal = () => {
      check();
      if (!checkReturnedInput) throw new Error('Stop authority required');
      checkReturnedInput(binding.runId);
    };
    const cancel = () => {
      check();
      // The transport can await a peer cookie and retry one rejected cookie. Fence each actual POST.
      return client.callOps<Evidence>(DshOpsAction.CancelRemoteTurn, params, signal, check);
    };
    // Inspect first, so a late recovery request never cancels a different input.
    let evidence = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, params, signal);
    if (!stillBound()) return false;
    if (evidence.status === DshRemoteTurnStatus.Queued || evidence.status === DshRemoteTurnStatus.Running) {
      evidence = await cancel();
    }
    let attemptedTurn = evidence.turn;
    for (;;) {
      if (checkReturnedInput && evidence.activity?.nextStep && !evidence.activity.nextTurn
        && !evidence.activity.agentRunning && Number.isSafeInteger(evidence.turn)) {
        // Only an authorized stop may discard notices for verified, terminated children.
        type ChildProof = Evidence & { canFinalizeChildren?: boolean; childDiscardConfirmed?: boolean };
        checkWithdrawal();
        const proof = await client.callOps<ChildProof>(DshOpsAction.InspectDesktopTurn, params, signal, checkWithdrawal);
        checkWithdrawal();
        if (proof.canFinalizeChildren && proof.status === DshRemoteTurnStatus.Running && proof.turn === evidence.turn) {
          const discarded = await client.callOps<ChildProof>(DshOpsAction.CancelDesktopTurn,
            { ...params, confirmChildren: { turn: proof.turn } }, signal, checkWithdrawal);
          checkWithdrawal();
          const valid = (receipt: ChildProof) => receipt.status === DshRemoteTurnStatus.Cancelled
            && receipt.turn === proof.turn && receipt.childDiscardConfirmed === true && receipt.hasActiveRun === false;
          if (!valid(discarded)) return false;
          const fresh = await client.callOps<ChildProof>(DshOpsAction.InspectDesktopTurn, params, signal, checkWithdrawal);
          checkWithdrawal();
          return valid(fresh);
        }
      }
      if (evidence.status !== DshRemoteTurnStatus.Queued && evidence.status !== DshRemoteTurnStatus.Running) break;
      if (!stillBound()) return false;
      await delay(200, undefined, { signal });
      evidence = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, params, signal);
      if (evidence.canCancel && evidence.turn !== attemptedTurn && evidence.status === DshRemoteTurnStatus.Running) {
        if (!stillBound()) return false;
        attemptedTurn = evidence.turn;
        evidence = await cancel();
      }
    }
    if (!stillBound()) return false;
    if (evidence.status === DshRemoteTurnStatus.Cancelled && evidence.hasActiveRun === false) return true;
    // An ordinary cancellation (including deletion) has no authority to discard
    // an input. Only an explicit, still-bound stop may target the returned claim.
    const target = returnedInputTarget(evidence);
    if (!target || !checkReturnedInput) return false;
    if (!await withdrawReturnedInput(client, params, target, signal, checkWithdrawal)) return false;
    const fresh = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, params, signal, checkWithdrawal);
    checkWithdrawal();
    return fresh.status === DshRemoteTurnStatus.Cancelled && fresh.turn === target.turn && fresh.hasActiveRun === false;
  }
}
