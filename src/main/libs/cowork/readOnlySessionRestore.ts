import { AgentId } from '../../../shared/agent/constants';
import { CoworkSessionStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import { RemoteHistoryRestore, type RemoteOwner } from '../../../shared/remote/constants';
import type { CoworkSession, CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { payloadHash } from '../../remote/canonical';
import { LocalDshSessionDeletions } from '../dsh/localDshSessionDeletions';
import { resolveReadOnlyOrigins, restoreLegacyOrigins } from './readOnlyRestoreOrigins';

function extractNativeDshSessionId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(DSH_SESSION_ID_PREFIX)) {
    const stripped = trimmed.slice(DSH_SESSION_ID_PREFIX.length).trim();
    return stripped || null;
  }
  return trimmed.startsWith('session-') ? trimmed : null;
}

function readOnlyRestoreIdentity(
  store: CoworkStore,
  session: CoworkSession,
  owner: RemoteOwner | null,
) {
  if (!owner) return null;
  const { remote } = store;
  // Cross-machine backup restores never set NewTasksOnly; startup conflict recovery sets StartupHistoryRecovered.
  if (
    remote.get(RemoteHistoryRestore.NewTasksOnly) !== true
    || remote.get(RemoteHistoryRestore.StartupHistoryRecovered) === true
  ) {
    return null;
  }
  const namespace = remote.get<string>(RemoteHistoryRestore.NamespaceKey);
  if (!namespace) return null;
  if (session.status === CoworkSessionStatusValue.Running) return null;
  const ownership = remote.ownershipRecord(session.id);
  if (
    !ownership
    || ownership.ownership_status !== RemoteHistoryRestore.ReadOnly
    || ownership.owner_user_id !== owner.userId
    || ownership.owner_scope_key !== owner.scopeKey
  ) {
    return null;
  }
  if (!store.agentOwnership.canView(session.agentId || AgentId.Main, owner)) return null;
  remote.assertNoDeletionEffect(session.id);
  const nativeId = extractNativeDshSessionId(session.claudeSessionId);
  if (nativeId && new LocalDshSessionDeletions(remote.db).has(nativeId)) {
    return null;
  }
  const origins = resolveReadOnlyOrigins(remote, session.id, session.agentId || AgentId.Main, owner, namespace, ownership.created_at);
  if (!origins) return null;
  return { digest: payloadHash([owner, session.id, namespace, ownership.created_at, origins]), origins };
}

/**
 * Issues an account-epoch-bound token permitting in-place local restoration of a
 * read-only history session created by a same-machine credential reset.
 */
export function readOnlyRestoreToken(
  store: CoworkStore,
  session: CoworkSession,
  owner: RemoteOwner | null,
  epoch: string,
): string | undefined {
  try {
    const identity = readOnlyRestoreIdentity(store, session, owner);
    return identity ? payloadHash([epoch, identity.digest]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Restores a same-machine credential-reset read-only session back to `confirmed`
 * local-only ownership for its original account so the user can continue chatting
 * in place and opt into cloud sync on the next turn (Plan A1).
 */
export function restoreReadOnlySession(
  store: CoworkStore,
  sessionId: string,
  token: string,
  owner: RemoteOwner | null,
  epoch: string,
): CoworkSession {
  return store.runSessionTransaction(() => {
    const session = store.getSession(sessionId, 0);
    const identity = session && readOnlyRestoreIdentity(store, session, owner);
    if (!session || !owner || !identity || token !== payloadHash([epoch, identity.digest])) {
      throw new Error(t('coworkHistoryRecoveryChanged'));
    }
    restoreLegacyOrigins(store.remote, identity.origins);
    store.remote.restoreReadOnlyOwnership(sessionId, owner);
    const restored = store.getSession(sessionId);
    if (!restored) throw new Error(t('coworkHistoryRecoveryChanged'));
    return restored;
  });
}
