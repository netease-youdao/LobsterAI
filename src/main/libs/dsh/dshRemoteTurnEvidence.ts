import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { TaskStatus } from '../../../scheduledTask/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction, type DshRemoteTurnUnknownReason } from '../../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import type { RemoteStore } from '../../remote/remoteStore';
import type { CoworkSessionRecoverySnapshot } from '../agentEngine/types';
import type { DshTypertClient } from './dshTypertClient';

/** Discriminator on persisted gatewayRun records. Older OpenClaw records have a boot UUID. */
export const DSH_REMOTE_BINDING_VERSION = 'dsh-v1';

export const DshRemoteTurnStatus = {
  Unknown: 'unknown', Queued: 'queued', Running: 'running',
  Succeeded: 'succeeded', Failed: 'failed', Cancelled: 'cancelled', Interrupted: 'interrupted',
} as const;
type DshRemoteTurnStatus = typeof DshRemoteTurnStatus[keyof typeof DshRemoteTurnStatus];
type Evidence = { status: DshRemoteTurnStatus; accepted?: boolean; turn?: number | null; canCancel?: boolean; hasActiveRun?: boolean; records?: Record<string, unknown>[]; hasMore?: boolean; mayRepairInterruptedTurn?: boolean; overflowRollbackSession?: string; unknownReason?: DshRemoteTurnUnknownReason; foreignSourceKinds?: string[] };
interface Binding {
  gatewayBootId: string;
  sessionKey: string;
  runId: string;
  remoteRunId: string;
  localSteerIds?: string[];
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
  private readonly observers = new Map<string, { requestId: string; abort: AbortController }>();

  stopObservation(sessionId: string): void {
    this.observers.get(sessionId)?.abort.abort();
    this.observers.delete(sessionId);
  }

  observe(sessionId: string, runId: string, snapshot: CoworkSessionRecoverySnapshot,
    onTerminal: (status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted') => void, onLost: () => void, beforeApply?: () => void): boolean {
    const client = this.getClient();
    const binding = this.binding(sessionId, snapshot.runId);
    if (!client || !binding || snapshot.status !== DshRemoteTurnStatus.Running || binding.remoteRunId !== runId
      || binding.sessionKey !== snapshot.sessionKey || snapshot.gatewayBootId !== DSH_REMOTE_BINDING_VERSION) return false;
    if (this.observers.get(sessionId)?.requestId === binding.runId) return true;
    this.stopObservation(sessionId);
    const abort = new AbortController();
    this.observers.set(sessionId, { requestId: binding.runId, abort });
    // Observation cannot start an agent, enqueue input, or resend a pending decision.
    void (async () => {
      let settled = false;
      try {
        const stream = client.followSession({ address: { kind: 'session', sessionId: binding.sessionKey },
          assistantStream: false, activate: false }, abort.signal);
        for await (const frame of stream) {
          if (abort.signal.aborted || this.binding(sessionId, binding.runId)?.remoteRunId !== runId) return;
          const type = (frame.event as { type?: string } | undefined)?.type;
          if (frame.type !== 'snapshot' && type !== 'turn/end' && type !== 'agent/inbox/spliced') continue;
          const evidence = await this.query(sessionId, binding.runId, beforeApply);
          beforeApply?.();
          if (!abort.signal.aborted && evidence?.hasActiveRun === false && (evidence.status === DshRemoteTurnStatus.Cancelled
            || evidence.status === DshRemoteTurnStatus.Failed || evidence.status === DshRemoteTurnStatus.Interrupted || evidence.status === DshRemoteTurnStatus.Succeeded)) {
            onTerminal(evidence.status);
            settled = true;
            return;
          }
        }
      } catch { /* A later recovery probe can acquire a fresh read-only stream. */ }
      finally {
        if (this.observers.get(sessionId)?.abort === abort) {
          this.stopObservation(sessionId);
          if (!settled) onLost();
        }
      }
    })();
    return true;
  }

  constructor(
    private readonly getStore: () => { remote?: RemoteStore; runSessionTransaction: CoworkStore['runSessionTransaction'];
      getSession(id: string, limit?: number): { claudeSessionId?: string | null; scheduledTaskId?: string | null } | null | undefined },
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
      store.put(`gatewayRun:${sessionId}`, { ...binding, localSteerIds: [...binding.localSteerIds ?? [], id] });
    }
    return id;
  }

  /** A late ACK may describe an already finished turn. Observe only the exact admitted steer. */
  async reconcileDesktopSteer(sessionId: string, requestId: string, steerId: string, check: () => void,
    restore: (runId: string, snapshot: CoworkSessionRecoverySnapshot) => void): Promise<void> {
    const binding = this.binding(sessionId, requestId);
    const client = this.getClient();
    if (!client || !binding?.localSteerIds?.includes(steerId)) return;
    const proof = await client.callOps(DshOpsAction.InspectRemoteTurn,
      { sessionId: binding.sessionKey, requestId: steerId }, AbortSignal.timeout(4_000));
    check();
    if (proof.accepted !== true || this.binding(sessionId, requestId)?.remoteRunId !== binding.remoteRunId) return;
    const original = await this.query(sessionId, requestId, check);
    if (original?.hasActiveRun && (proof.status === DshRemoteTurnStatus.Running || proof.status === DshRemoteTurnStatus.Queued)) {
      restore(binding.remoteRunId, { ...original, status: DshRemoteTurnStatus.Running });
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

  async query(sessionId: string, requestId?: string, beforeApply?: () => void, repairInterrupted = false): Promise<CoworkSessionRecoverySnapshot | null> {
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
    let evidence: Evidence;
    for (;;) {
      const afterSeq = beforeApply && store ? store.get<number>(cursorKey) ?? -1 : undefined;
      evidence = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, {
        sessionId: binding.sessionKey, requestId: binding.runId, afterSeq,
        ...(binding.localSteerIds?.length && store?.get(`runCommand:${sessionId}`) === null ? { localSteerIds: binding.localSteerIds } : {}),
      }, AbortSignal.timeout(4_000));
      const current = this.binding(sessionId, binding.runId);
      if (current?.sessionKey !== binding.sessionKey || current.remoteRunId !== binding.remoteRunId) return null;
      beforeApply?.();
      if (repairInterrupted && beforeApply && evidence.mayRepairInterruptedTurn === true) {
        repairInterrupted = false;
        if (await client.callOps<boolean>(DshOpsAction.RepairInterruptedRemoteTurn, {
          sessionId: binding.sessionKey, requestId: binding.runId,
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
      ...(typeof evidence.hasActiveRun === 'boolean' ? { hasActiveRun: evidence.hasActiveRun } : {}),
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

  async cancel(sessionId: string, timeoutMs = 17_000, originalRequestId?: string, checkAccess?: () => void): Promise<boolean> {
    const binding = this.binding(sessionId, originalRequestId);
    const client = this.getClient();
    if (!binding || !client) return false;
    const signal = AbortSignal.timeout(Math.max(1, timeoutMs));
    const params = { sessionId: binding.sessionKey, requestId: binding.runId };
    const stillBound = () => {
      const current = this.binding(sessionId, binding.runId);
      return current?.sessionKey === binding.sessionKey && current.remoteRunId === binding.remoteRunId;
    };
    const check = () => {
      signal.throwIfAborted();
      checkAccess?.();
      if (!stillBound()) throw new Error('Original DSH run changed');
    };
    const cancel = () => {
      check();
      // The transport can await a peer cookie and retry one rejected cookie. Fence each actual POST.
      return client.callOps<Evidence>(DshOpsAction.CancelRemoteTurn, params, signal, check);
    };
    // Inspect first, so a late recovery request never cancels a different input.
    const initial = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, params, signal);
    if (!stillBound()) return false;
    if (initial.status === DshRemoteTurnStatus.Cancelled) return true;
    if (initial.status !== DshRemoteTurnStatus.Queued && initial.status !== DshRemoteTurnStatus.Running) return false;
    let evidence = await cancel();
    let attemptedTurn = evidence.turn;
    while (evidence.status === DshRemoteTurnStatus.Queued || evidence.status === DshRemoteTurnStatus.Running) {
      if (!stillBound()) return false;
      await delay(200, undefined, { signal });
      evidence = await client.callOps<Evidence>(DshOpsAction.InspectRemoteTurn, params, signal);
      if (evidence.canCancel && evidence.turn !== attemptedTurn && evidence.status === DshRemoteTurnStatus.Running) {
        if (!stillBound()) return false;
        attemptedTurn = evidence.turn;
        evidence = await cancel();
      }
    }
    return stillBound() && evidence.status === DshRemoteTurnStatus.Cancelled;
  }
}
