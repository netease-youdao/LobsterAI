import { setTimeout as delay } from 'node:timers/promises';

import { CoworkSessionStatusValue } from '../../shared/cowork/constants';
import { RemoteRunStatus } from '../../shared/remote/constants';
import type { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { classifyPersistedRunBinding, LegacyRunClassification, type PersistedGatewayRunBinding } from './legacyRunEvidence';

// The desktop can display completion before the Host reports the final result.
// Wait only for that exact, local turn. This helper never dispatches input.
export function closingDesktopTurn(store: CoworkStore, runtime: CoworkRuntime, id: string) {
  const run = store.remote.run(id);
  if (run?.status !== RemoteRunStatus.Running && run?.status !== RemoteRunStatus.Reconciling) return;
  const binding = store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${id}`);
  if (!binding || store.remote.isPassiveRun(id, run.runId)) return;
  const current = () => {
    const session = store.getSession(id, 0);
    const now = store.remote.get<PersistedGatewayRunBinding>(`gatewayRun:${id}`);
    return session?.status === CoworkSessionStatusValue.Completed && store.remote.run(id)?.runId === run.runId
      && now?.runId === binding.runId && now?.sessionKey === binding.sessionKey
      && classifyPersistedRunBinding(now, run.runId, session.claudeSessionId, true) === LegacyRunClassification.ActiveDshBinding
      && store.remote.get(`runCommand:${id}`) === null && store.remote.get(`inputFence:${id}`) === null
      && store.remote.get(`desktopStop:${id}`) === null && store.remote.get(`pendingRunStop:${id}`) === null
      && !store.remote.pendingDecisionStatus(id, run.runId)
      && !runtime.getPendingQuestions?.().some(item => item.sessionId === id)
      && !runtime.listPendingPermissions?.().some(item => item.sessionId === id);
  };
  if (!current()) return;
  return {
    current,
    async wait(signal: AbortSignal, reconcile: () => Promise<boolean>, checkAccess: () => void) {
      const deadline = Date.now() + 1200;
      let queries = 0;
      for (const ms of [0, 80, 240, 600]) {
        if (ms) await delay(ms, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
        if (signal.aborted) return;
        checkAccess();
        if (!current() || Date.now() > deadline) return;
        if (runtime.isSessionActive?.(id)) continue;
        // Recheck at most once when the first snapshot straddles turn/end.
        if (await reconcile() || ++queries === 2 || store.remote.run(id)?.status !== RemoteRunStatus.Running) return;
      }
    },
  };
}
