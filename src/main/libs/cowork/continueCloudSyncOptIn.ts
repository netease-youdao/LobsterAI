import { randomUUID } from 'crypto';

import { AgentId, AgentOwnerKind } from '../../../shared/agent/constants';
import {
  OWNERSHIP_AUTO_CONTINUE_SOURCE,
  OwnershipTargetKind,
} from '../../../shared/ownership/constants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import {
  type OwnershipAssociationReceipt,
  OwnershipAssociationStore,
  type OwnershipManifest,
} from '../../ownershipAssociationStore';
import {
  buildSubagentGraph,
  OwnershipAssociationError,
  resolveOwnershipComponent,
} from '../../ownershipScopeResolver';
import { payloadHash, stableJson } from '../../remote/canonical';
import { isCloudSyncExcludedSession } from '../../remote/remoteCloudSyncPolicy';
import { RemotePublicationKind } from '../../remote/remotePublicationOrigins';

export const ContinueCloudSyncOutcome = {
  Skipped: 'skipped',
  EnabledOwned: 'enabled_owned',
  AssociatedLegacy: 'associated_legacy',
  BlockedFailOpen: 'blocked_fail_open',
} as const;
export type ContinueCloudSyncOutcome =
  typeof ContinueCloudSyncOutcome[keyof typeof ContinueCloudSyncOutcome];

export interface ContinueCloudSyncResult {
  outcome: ContinueCloudSyncOutcome;
  committedSessionIds: string[];
  committedAgentIds: string[];
}

export interface ContinueCloudSyncDeps {
  store: Pick<CoworkStore, 'remote' | 'agentOwnership' | 'runSessionTransaction' | 'remoteCloudSyncEnabled'>;
  now?: () => number;
  onCommitted?: (sessionIds: string[], agentIds: string[]) => void;
}

/**
 * Automatically opts an unsynced ordinary desktop session into cloud sync when the user
 * actively continues or edits it while cloud sync is enabled.
 *
 * - IM bot and scheduled task sessions are strictly excluded.
 * - Integrity conflicts (e.g., foreign subagent ownership, unavailable agent) fail open
 *   so desktop chat is never blocked.
 */
export function ensureContinuedSessionCloudSync(
  deps: ContinueCloudSyncDeps,
  sessionId: string,
  owner: RemoteOwner | null,
): ContinueCloudSyncResult {
  const { store } = deps;
  if (!owner || !store.remoteCloudSyncEnabled(owner)) {
    return { outcome: ContinueCloudSyncOutcome.Skipped, committedSessionIds: [], committedAgentIds: [] };
  }
  const { remote, agentOwnership } = store;
  if (isCloudSyncExcludedSession(remote.db, sessionId) || remote.sync(sessionId)) {
    return { outcome: ContinueCloudSyncOutcome.Skipped, committedSessionIds: [], committedAgentIds: [] };
  }

  const wasOwned = Boolean(remote.ownershipRecord(sessionId));
  let resolved;
  try {
    resolved = resolveOwnershipComponent(
      remote,
      agentOwnership,
      buildSubagentGraph(remote),
      { kind: OwnershipTargetKind.Task, id: sessionId },
      owner,
      { suppressWarn: true },
    );
  } catch (error) {
    if (error instanceof OwnershipAssociationError) {
      console.warn(
        `[CloudSync] Skipped auto cloud-sync opt-in on continue for session ${sessionId} (${error.blockReason ?? error.code})`,
      );
      return { outcome: ContinueCloudSyncOutcome.BlockedFailOpen, committedSessionIds: [], committedAgentIds: [] };
    }
    throw error;
  }

  // Check the whole component before enrolling any task or custom agent. The
  // user can switch services after recovering a task but before sending a turn.
  if (resolved.associated.some(({ id }) => remote.isLocalOnlyOwned(id, owner)
      && !remote.publicationOrigins.canContinueOnCurrentTarget(RemotePublicationKind.Session, id, owner))
    || resolved.resources.agentIds.some(id => id !== AgentId.Main && agentOwnership.get(id)?.ownerKind === AgentOwnerKind.Owned
      && !remote.publicationOrigins.canContinueOnCurrentTarget(RemotePublicationKind.Agent, id, owner))) {
    return { outcome: ContinueCloudSyncOutcome.Skipped, committedSessionIds: [], committedAgentIds: [] };
  }
  const now = (deps.now ?? Date.now)();
  const committedSessionIds: string[] = [];
  const committedAgentIds: string[] = [];
  const receipts = new OwnershipAssociationStore(remote);

  store.runSessionTransaction(() => agentOwnership.transaction(() => {
    if (!store.remoteCloudSyncEnabled(owner) || isCloudSyncExcludedSession(remote.db, sessionId) || remote.sync(sessionId)) {
      return;
    }
    const promotedAnonymousAgents: Array<{ agentId: string; version: string }> = [];
    for (const agentId of resolved.resources.agentIds) {
      if (agentId === AgentId.Main) continue;
      const existing = agentOwnership.get(agentId);
      if (existing?.ownerKind === AgentOwnerKind.Anonymous) {
        const version = agentOwnership.associateHistorical(agentId, owner, now);
        promotedAnonymousAgents.push({ agentId, version });
        committedAgentIds.push(agentId);
      } else if (agentOwnership.isLocalOnlyOwned(agentId, owner)) {
        agentOwnership.enableCloudSyncForOwned(agentId, owner, now);
        committedAgentIds.push(agentId);
      }
    }

    for (const session of resolved.associated) {
      if (isCloudSyncExcludedSession(remote.db, session.id) || remote.sync(session.id)) continue;
      if (!remote.ownershipRecord(session.id)) {
        remote.associateHistorical(session.id, owner, now, OWNERSHIP_AUTO_CONTINUE_SOURCE);
        committedSessionIds.push(session.id);
      } else if (remote.isLocalOnlyOwned(session.id, owner)) {
        remote.enableCloudSyncForOwned(session.id, owner);
        committedSessionIds.push(session.id);
      }
    }

    for (const { agentId, version } of promotedAnonymousAgents) {
      const requestId = `auto-continue:${randomUUID()}`;
      const manifest: OwnershipManifest = {
        kind: OwnershipTargetKind.Agent,
        targetId: agentId,
        agentId,
        agentVersion: version,
        associatedSessionIds: committedSessionIds,
        retainedSessionIds: resolved.retained.map(item => item.id),
        affectedAgentIds: resolved.resources.agentIds,
      };
      const receipt: OwnershipAssociationReceipt = {
        operation_id: randomUUID(),
        owner_user_id: owner.userId,
        owner_scope_key: owner.scopeKey,
        request_id: requestId,
        commit_request_hash: payloadHash({ autoContinueSessionId: sessionId, agentId }),
        manifest_hash: payloadHash(manifest),
        target_kind: OwnershipTargetKind.Agent,
        target_id: agentId,
        manifest_json: stableJson(manifest),
        associated_at: now,
        remote_admissions_json: '{}',
      };
      receipts.save(receipt);
    }
  }));

  if (!committedSessionIds.length && !committedAgentIds.length) {
    return { outcome: ContinueCloudSyncOutcome.Skipped, committedSessionIds, committedAgentIds };
  }

  try {
    deps.onCommitted?.(committedSessionIds, committedAgentIds);
  } catch (error) {
    console.warn('[CloudSync] Post-opt-in notification failed on continue', error);
  }

  return {
    outcome: wasOwned ? ContinueCloudSyncOutcome.EnabledOwned : ContinueCloudSyncOutcome.AssociatedLegacy,
    committedSessionIds,
    committedAgentIds,
  };
}
