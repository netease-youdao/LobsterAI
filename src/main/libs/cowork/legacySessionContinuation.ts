import { AgentId } from '../../../shared/agent/constants';
import { CoworkSessionSource, CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX, DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { payloadHash } from '../../remote/canonical';
import { DSH_REMOTE_BINDING_VERSION } from '../dsh/dshRemoteTurnEvidence';
import type { DshTypertClient } from '../dsh/dshTypertClient';

type Binding = { sessionKey: string; runId: string; remoteRunId: string; gatewayBootId: string; transportStarted?: boolean; localSteerIds?: string[] };
export const retiredDesktopSessionKey = (nativeId: string) => `retiredDesktopSession:${nativeId}`;

function candidate(store: CoworkStore, id: string, owner: RemoteOwner | null, epoch: string) {
  const { remote } = store;
  const run = remote.run(id);
  if (run?.status !== RemoteRunStatus.Reconciling || remote.isRunIsolated(id)) return;
  const session = store.getSession(id, 0);
  if (!session || session.scheduledTaskId
    || session.source && session.source !== CoworkSessionSource.Desktop) return;
  remote.assertActor(id, owner);
  remote.assertNoDeletionEffect(id);
  store.assertAgentAccess(session.agentId || AgentId.Main, owner);
  const binding = remote.get<Binding>(`gatewayRun:${id}`);
  if (!binding?.sessionKey || !binding.runId || binding.remoteRunId !== run.runId || binding.gatewayBootId !== DSH_REMOTE_BINDING_VERSION
    || session.claudeSessionId !== DSH_SESSION_ID_PREFIX + binding.sessionKey || binding.transportStarted !== undefined
    || binding.localSteerIds?.length || !remote.isPriorDesktopDispatch(id, run.runId)
    || [`inputFence:${id}`, `runCommand:${id}`, `pendingRunStop:${id}`, `desktopStop:${id}`, `dshPendingModelBinding:${id}`].some(key => remote.get(key) !== null)) return;
  return { binding, token: payloadHash([epoch, id, owner, run, binding, remote.controlVersion(id)]) };
}

export function legacyContinuationToken(store: CoworkStore, id: string, owner: RemoteOwner | null, epoch: string) {
  try { return candidate(store, id, owner, epoch)?.token; } catch { return undefined; }
}

export async function continueLegacySession(store: CoworkStore, id: string, token: string, deps: {
  owner(): RemoteOwner | null; epoch(): string; busy(): boolean; client: DshTypertClient;
  fork(seq: number, check: () => void): Promise<{ storedSessionId: string; discard?: () => Promise<void> }>;
  beginBinding(oldNative: string): (() => void) | undefined;
  persistBinding(native: string, seq: number): void;
  rebound(oldNative: string): void;
}) {
  const check = () => {
    const state = candidate(store, id, deps.owner(), deps.epoch());
    if (!state || token !== state.token || deps.busy()) throw new Error(t('coworkHistoryRecoveryChanged'));
    return state.binding;
  };
  const original = check();
  const inspect = async () => {
    const proof = await deps.client.callOps<{ continuationBoundary?: number; journalRevision?: string }>(
      DshOpsAction.InspectRemoteTurn, { sessionId: original.sessionKey, requestId: original.runId, confirmContinuation: true }, AbortSignal.timeout(4000));
    check();
    if (typeof proof.continuationBoundary !== 'number' || !Number.isSafeInteger(proof.continuationBoundary) || proof.continuationBoundary < 0 || !proof.journalRevision) throw new Error(t('coworkLegacyContinuationUnavailable'));
    return { seq: proof.continuationBoundary, revision: proof.journalRevision };
  };
  const before = await inspect();
  const finish = deps.beginBinding(original.sessionKey);
  let fork: Awaited<ReturnType<typeof deps.fork>> | undefined;
  try {
    const successor = await deps.fork(before.seq, check);
    fork = successor;
    const after = await inspect();
    if (before.seq !== after.seq || before.revision !== after.revision) throw new Error(t('coworkHistoryRecoveryChanged'));
    store.runSessionTransaction(() => {
      check();
      // Keep the unresolved run in runHistory. Only detach the current execution pointer.
      store.remote.put(retiredDesktopSessionKey(original.sessionKey), { sessionId: id, original, successor: successor.storedSessionId });
      store.remote.detachPriorDesktopRun(id, original.remoteRunId);
      deps.persistBinding(successor.storedSessionId.slice(DSH_SESSION_ID_PREFIX.length), before.seq);
      store.updateSession(id, { claudeSessionId: successor.storedSessionId, status: CoworkSessionStatusValue.Idle });
      store.addMessage(id, { type: 'system', content: t('coworkLegacyContinuationNote') });
    });
  } catch (error) {
    await fork?.discard?.().catch((): void => undefined);
    throw error;
  } finally { finish?.(); }
  deps.rebound(original.sessionKey);
}
