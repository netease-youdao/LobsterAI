import { DshRemoteTurnUnknownReason } from '../../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import { sameOwner } from '../../remote/canonical';
import { LocalDispatchOrigin, LocalDispatchPhase, type RemoteStore } from '../../remote/remoteStore';
import type { CoworkSessionRecoverySnapshot } from '../agentEngine/types';
import { DshChildEvent } from './dshSubagentHistory';

const childSources = new Set<string>([DshChildEvent.Relay, DshChildEvent.Settled]);

export function isIdleChildCandidate(evidence: {
  accepted?: boolean; turn?: number | null; hasActiveRun?: boolean; unknownReason?: string; foreignSourceKinds?: string[];
  activity?: CoworkSessionRecoverySnapshot['activity'];
}): boolean {
  // A single stale child count can only request a full, read-only host
  // inspection. It is never sufficient to stop or release a turn.
  const { activity } = evidence;
  const late = evidence.hasActiveRun === true && evidence.unknownReason === DshRemoteTurnUnknownReason.AmbiguousChildren
    && evidence.foreignSourceKinds?.length === 1 && evidence.foreignSourceKinds[0] === DshChildEvent.Settled
    && activity?.children === 1 && activity.nextTurn === 0 && activity.nextStep === 0 && activity.linkedSteps === 0
    && !activity.agentRunning;
  return evidence.accepted === true && Number.isSafeInteger(evidence.turn) && (evidence.hasActiveRun === false || late)
    && (evidence.unknownReason === DshRemoteTurnUnknownReason.ForeignInput
      || evidence.unknownReason === DshRemoteTurnUnknownReason.AmbiguousChildren)
    && Array.isArray(evidence.foreignSourceKinds) && evidence.foreignSourceKinds.length > 0
    && evidence.foreignSourceKinds.every(kind => childSources.has(kind));
}

// A quit can leave a second stop marker alongside the desktop intent.
// Only the same owner, route and run can consume that marker on settlement.
export function canConfirmDesktopRecovery(store: RemoteStore, id: string, runId: string, route: string | null, completedStream = false): boolean {
  store.assertNoDeletionEffect(id);
  const run = store.run(id);
  if (run?.runId !== runId) return false;
  if (run.status === RemoteRunStatus.Running) {
    if (!completedStream && store.get<{ runId: string }>('desktopStop:' + id)?.runId !== runId) return false;
  } else if (run.status !== RemoteRunStatus.Reconciling && run.status !== RemoteRunStatus.Cancelling
    && run.status !== RemoteRunStatus.WaitingLocal) return false;
  const dispatch = store.getDispatchSummary(id, runId);
  if (dispatch?.origin !== LocalDispatchOrigin.Local || dispatch.phase !== LocalDispatchPhase.Dispatching
    || store.get('runCommand:' + id) !== null || store.get('inputFence:' + id) !== null
    || store.pendingDecisionStatus(id, runId)) return false;
  const stop = store.get<{ runId: string; owner: RemoteOwner | null; targetId: string | null }>('pendingRunStop:' + id);
  if (stop === null) return true;
  const owner = store.owner(id);
  return stop.runId === runId && stop.targetId === route && (owner ? sameOwner(owner, stop.owner) : stop.owner === null);
}
