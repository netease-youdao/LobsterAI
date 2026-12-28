import { CoworkSessionSource, CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import type { DshExternalSessionSync } from '../agentEngine/dshExternalSessionSync';
import { historyRecoveryToken } from '../cowork/historyRecovery';
import { legacyContinuationToken } from '../cowork/legacySessionContinuation';

// Only the explicit sidebar selection can use a local first paint. Report the
// need to catch up to the caller, which acknowledges the view after Redux has
// accepted the task. An import can then notify the active transcript safely.
export function readWorkbenchHistory(
  store: CoworkStore, id: string, sync: Pick<DshExternalSessionSync, 'hasLocalHistory'> | null | undefined,
  owner: RemoteOwner | null, epoch: string,
) {
  if (!sync || store.remote.assertHistoryReader(id, owner)) return;
  const run = store.remote.run(id);
  if (run && run.status !== RemoteRunStatus.Succeeded) return;
  const session = store.getSession(id);
  if (!session || session.status !== CoworkSessionStatusValue.Completed || !session.messages.length
    || (session.source ?? CoworkSessionSource.Desktop) !== CoworkSessionSource.Desktop
    || session.imPlatform || session.scheduledTaskId
    || !sync.hasLocalHistory(id, session.claudeSessionId)
    || legacyContinuationToken(store, id, owner, epoch)
    || historyRecoveryToken(store, session, owner, epoch)) return;
  return session;
}
