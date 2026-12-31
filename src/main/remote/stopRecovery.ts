import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { RemoteRunStatus } from '../../shared/remote/constants';
import { type DeletionClaim, type DeletionPermit, RemoteDeletion } from '../../shared/remote/deletions';
import type { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { payloadHash, sameOwner } from './canonical';
import { classifyPersistedRunBinding, LegacyRunClassification, type PersistedGatewayRunBinding } from './legacyRunEvidence';
import { LocalDispatchPhase, type RemoteStore } from './remoteStore';

/** A deletion fence may observe its own stopped children, never grant a new cancellation. */
export function assertIdleChildObservationAllowed(store: RemoteStore, id: string, runId: string): void {
  const fence = store.get<{ operationId: string; deletionVersion: string; localFenceId: string; phase: string }>(
    RemoteDeletion.Fence + id);
  if (fence && (fence.phase === RemoteDeletion.EffectStarted || fence.phase === RemoteDeletion.Reconciling)
    && !store.get(RemoteDeletion.Closed + id) && store.deletionGuard(id).runId === runId) {
    type Evidence = DeletionClaim & { localFenceId: string; phase: string; permit?: DeletionPermit };
    const prefix = `${RemoteDeletion.Inbox}${fence.operationId}:${fence.deletionVersion}:`;
    const sync = store.sync(id);
    const rows = store.scanEntries<Evidence>(prefix, { limit: 100 }).rows;
    if (rows.some(row => {
      if (row.state !== 'valid') return false;
      const entry = row.value;
      return !!sync && entry?.phase === fence.phase && entry.localFenceId === fence.localFenceId && entry.permit?.executionAllowed === true
        && entry.claim?.deletionVersion === fence.deletionVersion && row.key === prefix + entry.claim.claimId
        && entry.operation?.action === RemoteDeletion.StopAndDelete && entry.operation.operationId === fence.operationId
        && entry.operation.deletionVersion === fence.deletionVersion && entry.target?.localSessionId === id
        && entry.target.sessionId === sync.session_id && entry.target.streamEpoch === sync.stream_epoch && entry.target.deviceId === sync.device_id
        && sameOwner(entry.target, store.owner(id)) && payloadHash(entry.operation.approvedGuard) === payloadHash(store.deletionGuard(id));
    })) return;
  }
  store.assertNoDeletionEffect(id);
}

/** The caller must separately verify a live stop intent or an exclusive deletion permit. */
export function canRecoverDispatchedTurn(store: RemoteStore, id: string, runId: string, requestId: string): boolean {
  const run = store.run(id);
  if (!requestId || run?.runId !== runId || (run.status !== RemoteRunStatus.Running
    && run.status !== RemoteRunStatus.Reconciling && run.status !== RemoteRunStatus.Cancelling
    && run.status !== RemoteRunStatus.WaitingLocal)) return false;
  const gateway = store.get<PersistedGatewayRunBinding & { localSteerIds?: unknown }>(`gatewayRun:${id}`);
  if (gateway?.runId !== requestId || gateway.remoteRunId !== runId || (gateway.localSteerIds !== undefined
    && (!Array.isArray(gateway.localSteerIds) || gateway.localSteerIds.length))) return false;
  const dispatch = store.getDispatchSummary(id, runId);
  return dispatch?.phase === LocalDispatchPhase.Dispatching && store.get('inputFence:' + id) === null
    && !store.pendingDecisionStatus(id, runId)
    && store.matchesReturnedInputOrigin(id, runId, requestId, dispatch.origin);
}

export function assertStopTarget(store: CoworkStore, runtime: CoworkRuntime, id: string, runId: string, requestId: string): void {
  const gateway = store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${id}`);
  if (gateway?.runId !== requestId
    || classifyPersistedRunBinding(gateway, runId, store.getSession(id, 0)?.claudeSessionId, true) !== LegacyRunClassification.ActiveDshBinding
    || runtime.getPendingQuestions?.().some(item => item.sessionId === id)
    || runtime.listPendingPermissions?.().some(item => item.sessionId === id)) {
    throw new Error('Stop target changed');
  }
}

/** A second inspection can be the first receipt after a lost response. Settle both records together. */
export function settleConfirmedStop(store: CoworkStore, runtime: CoworkRuntime, id: string, runId: string,
  check: () => void, clearIntent?: () => void): boolean {
  const binding = store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${id}`);
  const dsh = classifyPersistedRunBinding(binding, runId) === LegacyRunClassification.ActiveDshBinding;
  return store.runSessionTransaction(() => {
    check();
    const active = runtime.isSessionActive?.(id);
    if (active || (dsh && (active !== false || classifyPersistedRunBinding(binding, runId,
      store.getSession(id, 0)?.claudeSessionId, true) !== LegacyRunClassification.ActiveDshBinding))
      || store.remote.activeDecisionRun(id)?.runId !== runId) return false;
    store.remote.updateRun(id, RemoteRunStatus.Cancelled);
    if (dsh) {
      store.finalizeStreamingMessages?.(id);
      store.updateSession(id, { status: CoworkSessionStatusValue.Idle }, { touchUpdatedAt: false });
    }
    clearIntent?.();
    return true;
  });
}
