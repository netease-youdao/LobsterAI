import { randomUUID } from 'crypto';

import { AgentId, AgentOwnerKind } from '../../../shared/agent/constants';
import { OwnershipBatchBusyReason, OwnershipTargetKind } from '../../../shared/ownership/constants';
import type { OwnershipResources } from '../../../shared/ownership/types';
import type { RemoteOwner } from '../../../shared/remote/constants';
import type { CoworkStore } from '../../coworkStore';
import {
  type OwnershipAssociationReceipt,
  OwnershipAssociationStore,
  type OwnershipManifest,
} from '../../ownershipAssociationStore';
import {
  assertOwnershipResourcesIdle,
  buildOwnershipEvaluationSnapshot,
  nonAssociatedAgentSessionIds,
  OwnershipAssociationError,
  type OwnershipEvaluationSnapshot,
  resolveOwnershipComponent,
} from '../../ownershipScopeResolver';
import { payloadHash, stableJson } from '../../remote/canonical';

const EMPTY_SESSION_SET: ReadonlySet<string> = new Set();

export const AgentCloudSyncOutcome = {
  Skipped: 'skipped',
  EnabledOwned: 'enabled_owned',
  AssociatedLegacy: 'associated_legacy',
  BlockedFailOpen: 'blocked_fail_open',
} as const;
export type AgentCloudSyncOutcome =
  typeof AgentCloudSyncOutcome[keyof typeof AgentCloudSyncOutcome];

export interface NewSessionAgentCloudSyncResult {
  outcome: AgentCloudSyncOutcome;
  committedAgentIds: string[];
}

export interface EnableLocalOnlyAgentsResult {
  committedAgentIds: string[];
  skippedAgentIds: string[];
}

export interface AgentCloudSyncOptInDeps {
  store: Pick<CoworkStore, 'remote' | 'agentOwnership' | 'runSessionTransaction' | 'remoteCloudSyncEnabled'>;
  gate: {
    tryAcquire(resources: OwnershipResources): (() => void) | null;
  };
  isBusy?: (resources: OwnershipResources) => boolean;
  waitingApprovalSessionIds?: () => ReadonlySet<string>;
  isEnterpriseScope?: () => boolean;
  isOwnershipClaimSupported?: () => boolean;
  now?: () => number;
  onCommitted?: (agentIds: string[]) => void;
}

function createEvaluationSnapshotWithApprovals(
  deps: Pick<AgentCloudSyncOptInDeps, 'store' | 'waitingApprovalSessionIds'>,
): OwnershipEvaluationSnapshot {
  const snapshot = buildOwnershipEvaluationSnapshot(deps.store.remote, deps.store.agentOwnership);
  const waitingApproval = deps.waitingApprovalSessionIds?.();
  if (waitingApproval && waitingApproval.size > 0) {
    for (const sessionId of waitingApproval) {
      snapshot.pendingApprovalSessionIds.add(sessionId);
      const row = snapshot.sessionsById.get(sessionId);
      if (row?.agent_id !== null && row?.agent_id !== undefined) {
        snapshot.busyReasonByRawAgent.set(row.agent_id, OwnershipBatchBusyReason.WaitingApproval);
        snapshot.blockingSessionByRawAgent.set(row.agent_id, {
          sessionId,
          reason: OwnershipBatchBusyReason.WaitingApproval,
        });
      }
    }
  }
  return snapshot;
}

/**
 * Automatically opts an unsynced custom/preset Agent into cloud sync (config only,
 * without pulling legacy sessions) when the user starts a new ordinary desktop
 * conversation with it while cloud sync is enabled.
 *
 * - Personal space: opts in both `local-only owned` and `anonymous` agents.
 * - Enterprise space: opts in only `local-only owned` agents belonging to the
 *   current enterprise space; never silently claims `anonymous` agents.
 * - Busy / conflict states fail open so desktop chat is never blocked.
 */
export function ensureNewSessionAgentCloudSync(
  deps: AgentCloudSyncOptInDeps,
  agentId: string | undefined,
  owner: RemoteOwner | null,
): NewSessionAgentCloudSyncResult {
  const normalizedAgentId = agentId?.trim() || AgentId.Main;
  if (!owner || normalizedAgentId === AgentId.Main || !deps.store.remoteCloudSyncEnabled(owner)) {
    return { outcome: AgentCloudSyncOutcome.Skipped, committedAgentIds: [] };
  }

  const { remote, agentOwnership } = deps.store;
  const record = agentOwnership.get(normalizedAgentId);
  if (!record || record.deletedAt !== null || record.cloudSyncEnabled) {
    return { outcome: AgentCloudSyncOutcome.Skipped, committedAgentIds: [] };
  }

  const isAnonymous = record.ownerKind === AgentOwnerKind.Anonymous;
  if (isAnonymous) {
    if (deps.isEnterpriseScope?.()) {
      return { outcome: AgentCloudSyncOutcome.Skipped, committedAgentIds: [] };
    }
    if (deps.isOwnershipClaimSupported?.() === false) {
      return { outcome: AgentCloudSyncOutcome.Skipped, committedAgentIds: [] };
    }
  } else if (!agentOwnership.isLocalOnlyOwned(normalizedAgentId, owner)) {
    return { outcome: AgentCloudSyncOutcome.Skipped, committedAgentIds: [] };
  }

  const snapshot = createEvaluationSnapshotWithApprovals(deps);
  let resolved;
  try {
    resolved = resolveOwnershipComponent(
      remote,
      agentOwnership,
      snapshot.graph,
      { kind: OwnershipTargetKind.Agent, id: normalizedAgentId },
      owner,
      { snapshot, scopedSessionIds: EMPTY_SESSION_SET, suppressWarn: true },
    );
    assertOwnershipResourcesIdle(
      remote,
      OwnershipTargetKind.Agent,
      normalizedAgentId,
      resolved.resources,
      deps.isBusy,
      snapshot,
      nonAssociatedAgentSessionIds(resolved),
    );
  } catch (error) {
    if (error instanceof OwnershipAssociationError) {
      console.warn(
        `[CloudSync] Skipped auto cloud-sync opt-in for agent ${normalizedAgentId} on new session (${error.blockReason ?? error.code})`,
      );
      return { outcome: AgentCloudSyncOutcome.BlockedFailOpen, committedAgentIds: [] };
    }
    throw error;
  }

  const release = deps.gate.tryAcquire(resolved.resources);
  if (!release) {
    return { outcome: AgentCloudSyncOutcome.BlockedFailOpen, committedAgentIds: [] };
  }

  const now = (deps.now ?? Date.now)();
  let outcome: AgentCloudSyncOutcome = AgentCloudSyncOutcome.Skipped;
  const committedAgentIds: string[] = [];
  const receipts = new OwnershipAssociationStore(remote);

  try {
    deps.store.runSessionTransaction(() => agentOwnership.transaction(() => {
      if (!deps.store.remoteCloudSyncEnabled(owner)) return;
      const current = agentOwnership.get(normalizedAgentId);
      if (!current || current.deletedAt !== null || current.cloudSyncEnabled) return;

      if (current.ownerKind === AgentOwnerKind.Anonymous) {
        if (deps.isEnterpriseScope?.() || deps.isOwnershipClaimSupported?.() === false) return;
        const version = agentOwnership.associateHistorical(normalizedAgentId, owner, now);
        const requestId = `auto-new-session:${randomUUID()}`;
        const manifest: OwnershipManifest = {
          kind: OwnershipTargetKind.Agent,
          targetId: normalizedAgentId,
          agentId: normalizedAgentId,
          agentVersion: version,
          associatedSessionIds: [],
          retainedSessionIds: [],
          affectedAgentIds: resolved.resources.agentIds,
        };
        const receipt: OwnershipAssociationReceipt = {
          operation_id: randomUUID(),
          owner_user_id: owner.userId,
          owner_scope_key: owner.scopeKey,
          request_id: requestId,
          commit_request_hash: payloadHash({ autoNewSessionAgentId: normalizedAgentId }),
          manifest_hash: payloadHash(manifest),
          target_kind: OwnershipTargetKind.Agent,
          target_id: normalizedAgentId,
          manifest_json: stableJson(manifest),
          associated_at: now,
          remote_admissions_json: '{}',
        };
        receipts.save(receipt);
        committedAgentIds.push(normalizedAgentId);
        outcome = AgentCloudSyncOutcome.AssociatedLegacy;
      } else if (agentOwnership.isLocalOnlyOwned(normalizedAgentId, owner)) {
        agentOwnership.enableCloudSyncForOwned(normalizedAgentId, owner, now);
        committedAgentIds.push(normalizedAgentId);
        outcome = AgentCloudSyncOutcome.EnabledOwned;
      }
    }));
  } finally {
    release();
  }

  if (committedAgentIds.length > 0) {
    try {
      deps.onCommitted?.(committedAgentIds);
    } catch (error) {
      console.warn('[CloudSync] Post-opt-in notification failed on new session agent sync', error);
    }
  }

  return { outcome, committedAgentIds };
}

/**
 * Restores cloud sync for all idle `local-only owned` custom/preset Agents belonging
 * to `owner` (created while cloud sync was disabled) without touching any `anonymous`
 * Agents or historical sessions.
 */
export function enableLocalOnlyOwnedAgentsForCloudSync(
  deps: Omit<AgentCloudSyncOptInDeps, 'isEnterpriseScope' | 'isOwnershipClaimSupported'>,
  owner: RemoteOwner | null,
): EnableLocalOnlyAgentsResult {
  if (!owner || !deps.store.remoteCloudSyncEnabled(owner)) {
    return { committedAgentIds: [], skippedAgentIds: [] };
  }

  const { remote, agentOwnership } = deps.store;
  const candidateAgentIds = (remote.db.prepare(
    `SELECT agent_id FROM agent_ownership
     WHERE deleted_at IS NULL AND agent_id!='main'
       AND owner_kind='owned' AND owner_user_id=? AND owner_scope_key=? AND cloud_sync_enabled=0
     ORDER BY updated_at DESC,agent_id ASC`,
  ).all(owner.userId, owner.scopeKey) as Array<{ agent_id: string }>).map(row => row.agent_id);

  if (candidateAgentIds.length === 0) {
    return { committedAgentIds: [], skippedAgentIds: [] };
  }

  const snapshot = createEvaluationSnapshotWithApprovals(deps);
  const now = (deps.now ?? Date.now)();
  const committedAgentIds: string[] = [];
  const skippedAgentIds: string[] = [];

  for (const agentId of candidateAgentIds) {
    let resolved;
    try {
      resolved = resolveOwnershipComponent(
        remote,
        agentOwnership,
        snapshot.graph,
        { kind: OwnershipTargetKind.Agent, id: agentId },
        owner,
        { snapshot, scopedSessionIds: EMPTY_SESSION_SET, suppressWarn: true },
      );
      assertOwnershipResourcesIdle(
        remote,
        OwnershipTargetKind.Agent,
        agentId,
        resolved.resources,
        deps.isBusy,
        snapshot,
        nonAssociatedAgentSessionIds(resolved),
      );
    } catch (error) {
      skippedAgentIds.push(agentId);
      console.warn(
        `[CloudSync] Skipped auto-restoring local-only owned agent ${agentId}`,
        error instanceof OwnershipAssociationError ? (error.blockReason ?? error.code) : error,
      );
      continue;
    }

    const release = deps.gate.tryAcquire(resolved.resources);
    if (!release) {
      skippedAgentIds.push(agentId);
      continue;
    }

    let committed = false;
    try {
      deps.store.runSessionTransaction(() => agentOwnership.transaction(() => {
        if (!deps.store.remoteCloudSyncEnabled(owner)) return;
        if (!agentOwnership.isLocalOnlyOwned(agentId, owner)) return;
        agentOwnership.enableCloudSyncForOwned(agentId, owner, now);
        committed = true;
      }));
    } catch (error) {
      skippedAgentIds.push(agentId);
      console.warn(`[CloudSync] Failed to auto-restore local-only owned agent ${agentId}`, error);
    } finally {
      release();
    }

    if (committed) {
      committedAgentIds.push(agentId);
    }
  }

  if (committedAgentIds.length > 0) {
    try {
      deps.onCommitted?.(committedAgentIds);
    } catch (error) {
      console.warn('[CloudSync] Post-restore notification failed for local-only owned agents', error);
    }
  }

  return { committedAgentIds, skippedAgentIds };
}
