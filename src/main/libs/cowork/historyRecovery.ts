import { AgentId } from '../../../shared/agent/constants';
import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { type RemoteOwner, RemoteRunStatus } from '../../../shared/remote/constants';
import type { CoworkSession, CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { payloadHash, sameOwner } from '../../remote/canonical';
import { isPublicReplyMessage, redactReplyText } from '../../remote/remoteReplyProjection';
import { pendingModelBinding } from '../dsh/dshPendingModelBinding';
import { DSH_REMOTE_BINDING_VERSION } from '../dsh/dshRemoteTurnEvidence';

const terminal = new Set<string>([RemoteRunStatus.Succeeded, RemoteRunStatus.Failed, RemoteRunStatus.Interrupted, RemoteRunStatus.Cancelled]);
// Recovery builds a user-readable context window on the local machine.
const maxMessages = 40;
const maxMessageChars = 24 * 1024;

function recoveryIdentity(store: CoworkStore, source: CoworkSession, owner: RemoteOwner | null, turnActive = false): string | null {
  if (!sameOwner(owner, store.remote.owner(source.id))) return null;
  const remote = store.remote;
  remote.assertNoDeletionEffect(source.id);
  const run = remote.run(source.id);
  const binding = remote.get<{ gatewayBootId?: string; remoteRunId?: string }>(`gatewayRun:${source.id}`);
  const fence = remote.get<{ gatewayBootId?: string; operationId?: string }>(`inputFence:${source.id}`);
  const activeStop = turnActive && run && remote.get<{ runId: string }>(`desktopStop:${source.id}`)?.runId === run.runId;
  const oldRun = run && !terminal.has(run.status) && (
    (!activeStop && run.status === RemoteRunStatus.Reconciling) || binding?.remoteRunId === run.runId && binding.gatewayBootId !== DSH_REMOTE_BINDING_VERSION
  );
  const staged = remote.get<{ identity?: string; nativeId?: string }>(`dshPendingModelBinding:${source.id}`);
  let staleBinding = false;
  if (staged) {
    try { pendingModelBinding(remote, source.id, source.claudeSessionId).read(); }
    catch { staleBinding = true; }
  }
  if (!oldRun && !(fence?.operationId && fence.gatewayBootId !== DSH_REMOTE_BINDING_VERSION) && !staleBinding) return null;
  return payloadHash([owner, source.id, run?.runId ?? null, fence?.operationId ?? null, staged ?? null]);
}

export function historyRecoveryToken(store: CoworkStore, source: CoworkSession, owner: RemoteOwner | null, epoch: string, turnActive = false): string | undefined {
  try {
    const identity = recoveryIdentity(store, source, owner, turnActive);
    return identity ? payloadHash([epoch, identity]) : undefined;
  } catch { return undefined; }
}

export function createSessionFromHistory(store: CoworkStore, sourceId: string, token: string, owner: RemoteOwner | null,
  epoch: string, getCwd: (agentId: string) => string): CoworkSession {
  return store.runSessionTransaction(() => {
    const source = store.getSession(sourceId, 0);
    const identity = source && recoveryIdentity(store, source, owner);
    if (!source || !identity || token !== payloadHash([epoch, identity])) throw new Error(t('coworkHistoryRecoveryChanged'));
    const agentId = source.agentId.trim() || AgentId.Main;
    store.assertAgentAccess(agentId, owner);
    const key = `historyRecoverySession:${identity}`;
    const previousId = store.remote.get<string>(key);
    if (previousId && sameOwner(owner, store.remote.owner(previousId))) {
      store.remote.assertNoDeletionEffect(previousId);
      const previous = store.getSession(previousId);
      // Older versions always created the copy under the main Agent. Preserve any later edits there.
      if (previous?.agentId === agentId) return previous;
    }
    const target = store.createSession(t('coworkHistoryRecoveryTitle'), getCwd(agentId), '', 'local', [], agentId, '',
      { owner, permissionPreset: DshPermissionPreset.ReadOnly });
    const rows = store.remote.db.prepare(`
      SELECT type, content, created_at FROM cowork_messages
      WHERE session_id = ? AND type IN ('user', 'assistant') AND length(content) BETWEEN 1 AND ?
        AND CASE WHEN json_valid(metadata) THEN json_type(metadata)='object' AND COALESCE(json_extract(metadata, '$.isThinking'), 0) = 0
                 ELSE metadata IS NULL END
      ORDER BY COALESCE(sequence, created_at) DESC, created_at DESC, ROWID DESC LIMIT ?
    `).all(sourceId, maxMessageChars, maxMessages) as Array<{ type: 'user' | 'assistant'; content: string; created_at: number }>;
    for (const row of rows.reverse()) {
      if (!isPublicReplyMessage(row)) continue;
      const content = redactReplyText(row.content.replace(/<think(?:ing)?\b[^>]*>[\s\S]*?(?:<\/think(?:ing)?>|$)/giu, '')
        .replace(/(?:file|lobster-artifact):\/\/[^\s)]+|data:[^\s)]+/giu, '').trim());
      if (content) store.addMessage(target.id, { type: row.type, content }, row.created_at);
    }
    store.remote.put(key, target.id);
    store.remote.put(`historyRecoverySource:${target.id}`, { sourceId, operationIdentity: identity });
    return store.getSession(target.id)!;
  });
}
