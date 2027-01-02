import { DshRemoteTurnUnknownReason } from '../../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import { sameOwner } from '../../remote/canonical';
import { LocalDispatchOrigin, LocalDispatchPhase, type RemoteStore } from '../../remote/remoteStore';
import { assertIdleChildObservationAllowed, canRecoverDispatchedTurn } from '../../remote/stopRecovery';
import { DshChildEvent } from './dshSubagentHistory';

const childSources = new Set<string>([DshChildEvent.Relay, DshChildEvent.Settled]);

export function isIdleChildCandidate(evidence: {
  accepted?: boolean; turn?: number | null; hasActiveRun?: boolean; unknownReason?: string; foreignSourceKinds?: string[];
}): boolean {
  return evidence.accepted === true && Number.isSafeInteger(evidence.turn) && evidence.hasActiveRun === false
    && (evidence.unknownReason === DshRemoteTurnUnknownReason.ForeignInput
      || evidence.unknownReason === DshRemoteTurnUnknownReason.AmbiguousChildren)
    && Array.isArray(evidence.foreignSourceKinds) && evidence.foreignSourceKinds.length > 0
    && evidence.foreignSourceKinds.every(kind => childSources.has(kind));
}

export function canConfirmDesktopRecovery(store: RemoteStore, id: string, runId: string, route: string | null, completedStream = false): boolean {
  store.assertNoDeletionEffect(id);
  const run = store.run(id);
  if (run?.runId !== runId) return false;
  if (run.status === RemoteRunStatus.Running) {
    if (!completedStream && store.get<{ runId: string }>('desktopStop:' + id)?.runId !== runId) return false;
  } else if (run.status !== RemoteRunStatus.Reconciling && run.status !== RemoteRunStatus.Cancelling
    && run.status !== RemoteRunStatus.WaitingLocal) return false;
  const dispatch = store.getDispatchSummary(id, runId);
  return dispatch?.phase === LocalDispatchPhase.Dispatching && dispatch.origin === LocalDispatchOrigin.Local
    && store.get('runCommand:' + id) === null && store.get('inputFence:' + id) === null
    && !store.pendingDecisionStatus(id, runId) && matchesPendingStop(store, id, runId, route);
}

// A read-only child proof can settle an idle stream, but cannot remove inbox items.
export function canConfirmIdleChildren(store: RemoteStore, id: string, runId: string, requestId: string,
  route: string | null, completedStream: boolean): boolean {
  assertIdleChildObservationAllowed(store, id, runId);
  return (completedStream || store.run(id)?.status !== RemoteRunStatus.Running)
    && canRecoverDispatchedTurn(store, id, runId, requestId) && matchesPendingStop(store, id, runId, route);
}

// A mutation additionally requires the exact saved stop. Host verifies the child
// journal or returned claim separately under exclusive access.
export function canWithdrawReturnedInput(store: RemoteStore, id: string, runId: string, requestId: string, route: string | null): boolean {
  store.assertNoDeletionEffect(id);
  const desktop = store.get<{ runId: string; requestId: string }>('desktopStop:' + id);
  if (desktop ? desktop.runId !== runId || desktop.requestId !== requestId : !store.get('pendingRunStop:' + id)) return false;
  return canRecoverDispatchedTurn(store, id, runId, requestId) && matchesPendingStop(store, id, runId, route);
}

export const canConfirmStoppedChildren = canWithdrawReturnedInput;

function matchesPendingStop(store: RemoteStore, id: string, runId: string, route: string | null): boolean {
  // A quit can leave a second stop marker alongside the desktop intent.
  const stop = store.get<{ runId: string; owner: RemoteOwner | null; targetId: string | null }>('pendingRunStop:' + id);
  if (stop === null) return true;
  const owner = store.owner(id);
  return stop.runId === runId && stop.targetId === route && (owner ? sameOwner(owner, stop.owner) : stop.owner === null);
}
