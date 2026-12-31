import { DshOpsAction, DshRemoteTurnStatus, DshRemoteTurnUnknownReason } from '../../../shared/dshEngine/hostConstants';
import { RemoteDeletion } from '../../../shared/remote/deletions';
import type { RemoteStore } from '../../remote/remoteStore';
import type { CoworkSessionRecoverySnapshot } from '../agentEngine/types';
import type { DshTypertClient } from './dshTypertClient';

interface ReturnedInputObservation {
  status?: string;
  unknownReason?: string;
  accepted?: boolean;
  stopId?: string;
  turn?: number | null;
  pendingItem?: string;
  pendingReturnedInputFlush?: ReturnedInputTarget;
  hasActiveRun?: boolean;
  activity?: CoworkSessionRecoverySnapshot['activity'];
}

// null is the native turn for an admitted input that never reached turn/start.
interface ReturnedInputTarget { turn: number | null; itemId: string }
interface ReturnedInputReceipt {
  status: typeof DshRemoteTurnStatus.Cancelled;
  turn: number | null;
  hasActiveRun: false;
}

// A deletion lease owns cancellation. While it is pending, ordinary stop
// workers may only read the same request and finish its previous flush.
export function observingDeletionStop(store: RemoteStore | undefined, id: string): boolean {
  const phase = store?.get<{ phase: string }>(RemoteDeletion.Fence + id)?.phase;
  return phase === RemoteDeletion.EffectStarted || phase === RemoteDeletion.Reconciling || phase === RemoteDeletion.Stopped;
}

// This only selects a candidate. The Host still has to prove that the exact
// input never reached a step, and nothing else is live.
export function returnedInputTarget(observation: ReturnedInputObservation): ReturnedInputTarget | undefined {
  const { turn, pendingItem, activity, pendingReturnedInputFlush: retry } = observation;
  if (observation.accepted === false) return;
  if (observation.status === DshRemoteTurnStatus.Unknown && observation.hasActiveRun === true && retry
    && typeof retry.turn === 'number' && Number.isSafeInteger(retry.turn) && typeof retry.itemId === 'string' && retry.itemId
    && (turn === undefined || turn === retry.turn) && (pendingItem === undefined || pendingItem === retry.itemId)) {
    return { turn: retry.turn, itemId: retry.itemId };
  }
  if (observation.hasActiveRun !== true || typeof pendingItem !== 'string' || !pendingItem
    || activity?.nextTurn !== 1 || activity.nextStep !== 0 || activity.children !== 0 || activity.agentRunning) return;
  if ((observation.status === DshRemoteTurnStatus.Cancelled && typeof turn === 'number' && Number.isSafeInteger(turn))
    || (observation.status === DshRemoteTurnStatus.Unknown && observation.unknownReason === DshRemoteTurnUnknownReason.ColdQueued
      && observation.accepted === true && turn === null)) {
    return { turn, itemId: pendingItem };
  }
}

// The caller must also inspect the same turn again before committing settlement.
export async function withdrawReturnedInput(
  client: DshTypertClient,
  params: { sessionId: string; requestId: string; stopId?: string },
  target: ReturnedInputTarget,
  signal: AbortSignal,
  check: () => void,
): Promise<ReturnedInputReceipt | null> {
  check();
  const receipt = await client.callOps<ReturnedInputObservation>(DshOpsAction.CancelDesktopTurn,
    { ...params, confirmReturnedInput: target }, signal, check);
  check();
  if (receipt.accepted === false || receipt.stopId !== undefined && receipt.stopId !== params.stopId) return null;
  const { status, turn, hasActiveRun } = receipt;
  return status === DshRemoteTurnStatus.Cancelled && turn === target.turn && hasActiveRun === false
    ? { status, turn, hasActiveRun } : null;
}
