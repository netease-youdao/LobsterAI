import { randomUUID } from 'crypto';

import { AgentId, AgentOwnerKind } from '../shared/agent/constants';
import {
  OWNERSHIP_BATCH_SOURCE,
  OWNERSHIP_PLAN_TTL_MS,
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
  OwnershipLegacyPromptDecision,
  OwnershipResultStatus,
  OwnershipTargetKind,
} from '../shared/ownership/constants';
import type {
  LegacyOwnershipSummary,
  LegacySyncProgress,
  OwnershipAccount,
  OwnershipBatchCommitRequest,
  OwnershipBatchCommitResult,
  OwnershipBatchPreview,
  OwnershipBatchPreviewAgentGroup,
  OwnershipBatchPreviewItem,
  OwnershipBatchPreviewRequest,
  OwnershipBatchProgressEvent,
  OwnershipBatchResult,
  OwnershipResources,
} from '../shared/ownership/types';
import { RemoteHistoryRestore, type RemoteOwner } from '../shared/remote/constants';
import type { AgentOwnerStore } from './agentOwnership';
import { type OwnershipActor } from './ownershipAssociation';
import {
  type OwnershipAssociationReceipt,
  OwnershipAssociationStore,
  type OwnershipBatchReceipt,
  type OwnershipManifest,
} from './ownershipAssociationStore';
import {
  assertOwnershipResourcesIdle,
  buildSubagentGraph,
  OwnershipAssociationBlockReason,
  OwnershipAssociationError,
  type ResolvedComponent,
  resolveOwnershipComponent,
  sortedIds,
} from './ownershipScopeResolver';
import { payloadHash, sameOwner, stableJson } from './remote/canonical';
import { RemotePublicationKind } from './remote/remotePublicationOrigins';
import type { RemoteStore } from './remote/remoteStore';

export const OWNERSHIP_LEGACY_PROMPT_STORE_KEY = 'ownership_legacy_prompt_state';
const RECENT_30_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const BATCH_CHUNK_SESSION_LIMIT = 25;
const MAX_PREVIEW_ITEMS = 500;
const MAX_BATCH_PLANS = 10;

interface PromptDecisionRecord {
  decision: OwnershipLegacyPromptDecision;
  updatedAt: number;
  version: 1;
}

export interface BatchOwnershipActor extends OwnershipActor {
  isEnterpriseScope?: boolean;
}

export interface BatchAssociationKvPort {
  get<T = unknown>(key: string): T | undefined;
  set<T = unknown>(key: string, value: T): void;
}

export interface BatchAssociationDependencies {
  store: {
    remote: RemoteStore;
    agentOwnership: AgentOwnerStore;
    runSessionTransaction<T>(operation: () => T): T;
  };
  kv: BatchAssociationKvPort;
  actor(): BatchOwnershipActor;
  gate: {
    tryAcquire(resources: OwnershipResources): (() => void) | null;
    isBusy(resources: OwnershipResources): boolean;
  };
  isBusy?(resources: OwnershipResources): boolean;
  isCloudSyncEnabled?(): boolean;
  isOwnershipClaimSupported?(): boolean;
  syncProgress?(): LegacySyncProgress | undefined;
  onProgress?(event: OwnershipBatchProgressEvent): void;
  afterChunkCommit?(sessionIds: string[]): void;
  afterBatchCommit?(result: OwnershipBatchCommitResult): void;
  now?(): number;
}

interface BatchUnit {
  kind: OwnershipTargetKind;
  targetId: string;
  agentId: string;
  rootId: string;
  resources: OwnershipResources;
  associatedSessionIds: string[];
  retainedSessionIds: string[];
  subtaskCount: number;
  rootTitle: string;
  rootUpdatedAt: number;
}

interface BatchPlan {
  identityNamespace: string | null;
  preview: OwnershipBatchPreview;
  owner: RemoteOwner;
  units: BatchUnit[];
  deferredAgentIds: string[];
  initialSkippedBusyIds: string[];
  initialSkippedIneligibleCount: number;
}

const fail = (code: OwnershipErrorCode): never => {
  throw new OwnershipAssociationError(code);
};

const yieldEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

export class OwnershipBatchAssociationService {
  readonly receipts: OwnershipAssociationStore;
  private readonly plans = new Map<string, BatchPlan>();
  private readonly remote: RemoteStore;
  private readonly agents: AgentOwnerStore;
  private activeBatchCount = 0;

  constructor(private readonly deps: BatchAssociationDependencies) {
    this.remote = deps.store.remote;
    this.agents = deps.store.agentOwnership;
    this.receipts = new OwnershipAssociationStore(this.remote);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private account(actor: BatchOwnershipActor): OwnershipAccount | null {
    return actor.owner
      ? { label: actor.label, scopeLabel: actor.scopeLabel, partition: payloadHash(actor.owner) }
      : null;
  }

  private isEnterprise(actor: BatchOwnershipActor): boolean {
    if (typeof actor.isEnterpriseScope === 'boolean') return actor.isEnterpriseScope;
    return Boolean(actor.owner?.scopeKey.startsWith('enterprise:'));
  }

  private agentName(id: string): string {
    return (this.remote.db.prepare('SELECT name FROM agents WHERE id=?').get(id) as { name: string } | undefined)?.name ?? '';
  }

  private readPromptMap(): Record<string, PromptDecisionRecord> {
    const raw = this.deps.kv.get<unknown>(OWNERSHIP_LEGACY_PROMPT_STORE_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw as Record<string, PromptDecisionRecord>;
  }

  private readPromptDecision(partition: string): OwnershipLegacyPromptDecision | null {
    const entry = this.readPromptMap()[partition];
    if (!entry) return null;
    if (entry.decision === OwnershipLegacyPromptDecision.Dismissed
      || entry.decision === OwnershipLegacyPromptDecision.Completed) {
      return entry.decision;
    }
    return null;
  }

  private savePromptDecision(partition: string, decision: OwnershipLegacyPromptDecision): void {
    const next = {
      ...this.readPromptMap(),
      [partition]: { decision, updatedAt: this.now(), version: 1 as const },
    };
    this.deps.kv.set(OWNERSHIP_LEGACY_PROMPT_STORE_KEY, next);
  }

  private listVisibleUnownedSessions(
    actor: RemoteOwner | null,
    filter: { minUpdatedAt?: number; agentId?: string; sessionIds?: string[] } = {},
  ): Array<{ id: string; title: string; agent_id: string | null; updated_at: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (actor) {
      conditions.push(`(
        NOT EXISTS (SELECT 1 FROM cowork_session_ownership o WHERE o.session_id=s.id)
        OR (
          EXISTS (
            SELECT 1 FROM cowork_session_ownership o
            WHERE o.session_id=s.id AND o.ownership_status='confirmed'
              AND o.owner_user_id=? AND o.owner_scope_key=?
          )
          AND NOT EXISTS (SELECT 1 FROM remote_sync rs WHERE rs.local_id=s.id)
        )
      )`);
      params.push(actor.userId, actor.scopeKey);
    } else {
      conditions.push('NOT EXISTS (SELECT 1 FROM cowork_session_ownership o WHERE o.session_id=s.id)');
    }

    const hasAgentOwnership = Boolean(
      this.remote.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_ownership'").get(),
    );
    const agentExpr = "COALESCE(NULLIF(TRIM(s.agent_id),''),'main')";
    if (hasAgentOwnership) {
      if (actor) {
        conditions.push(`(${agentExpr}='main' OR EXISTS (SELECT 1 FROM agent_ownership a WHERE a.agent_id=${agentExpr}
          AND a.deleted_at IS NULL AND (a.owner_kind='anonymous' OR (a.owner_kind='owned' AND a.owner_user_id=? AND a.owner_scope_key=?))))`);
        params.push(actor.userId, actor.scopeKey);
      } else {
        conditions.push(`(${agentExpr}='main' OR EXISTS (SELECT 1 FROM agent_ownership a WHERE a.agent_id=${agentExpr}
          AND a.deleted_at IS NULL AND a.owner_kind='anonymous'))`);
      }
    }
    if (filter.agentId !== undefined) {
      conditions.push(`${agentExpr}=?`);
      params.push(filter.agentId);
    }
    if (filter.minUpdatedAt !== undefined) {
      conditions.push('s.updated_at>=?');
      params.push(filter.minUpdatedAt);
    }
    if (filter.sessionIds !== undefined) {
      if (!filter.sessionIds.length) return [];
      conditions.push('s.id IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(filter.sessionIds));
    }

    return this.remote.db.prepare(
      `SELECT s.id,s.title,s.agent_id,s.updated_at FROM cowork_sessions s
       WHERE ${conditions.join(' AND ')}
       ORDER BY s.updated_at DESC,s.id ASC`,
    ).all(...params) as Array<{ id: string; title: string; agent_id: string | null; updated_at: number }>;
  }

  private listUnsyncedCustomAgentIds(actor: RemoteOwner | null): string[] {
    if (!actor) {
      return (this.remote.db.prepare(
        "SELECT agent_id FROM agent_ownership WHERE owner_kind='anonymous' AND deleted_at IS NULL AND agent_id!='main' ORDER BY updated_at DESC,agent_id ASC",
      ).all() as Array<{ agent_id: string }>).map(row => row.agent_id);
    }
    return (this.remote.db.prepare(
      `SELECT agent_id FROM agent_ownership
       WHERE deleted_at IS NULL AND agent_id!='main'
         AND (
           owner_kind='anonymous'
           OR (owner_kind='owned' AND owner_user_id=? AND owner_scope_key=? AND cloud_sync_enabled=0)
         )
       ORDER BY updated_at DESC,agent_id ASC`,
    ).all(actor.userId, actor.scopeKey) as Array<{ agent_id: string }>).map(row => row.agent_id);
  }

  private computeSyncProgress(owner: RemoteOwner): LegacySyncProgress {
    const injected = this.deps.syncProgress?.();
    if (injected) {
      return { ...injected, batchActive: injected.batchActive || this.activeBatchCount > 0 };
    }
    const totalOwned = (this.remote.db.prepare(
      `SELECT COUNT(*) AS total FROM cowork_session_ownership o
       JOIN cowork_sessions s ON s.id=o.session_id
       JOIN remote_sync rs ON rs.local_id=o.session_id
       WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed'`,
    ).get(owner.userId, owner.scopeKey) as { total: number }).total;
    if (totalOwned === 0) {
      return { totalOwned: 0, syncedCount: 0, pendingCount: 0, failedCount: 0, batchActive: this.activeBatchCount > 0 };
    }
    const hasDirty = Boolean(
      this.remote.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='remote_dirty'").get(),
    );
    const dirtyClause = hasDirty ? 'OR EXISTS (SELECT 1 FROM remote_dirty d WHERE d.session_id=s.local_id)' : '';
    const failedCount = (this.remote.db.prepare(
      `SELECT COUNT(*) AS total FROM cowork_session_ownership o
       JOIN remote_sync rs ON rs.local_id=o.session_id
       JOIN remote_state f ON f.key='syncFailure:'||o.session_id
       WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed'`,
    ).get(owner.userId, owner.scopeKey) as { total: number }).total;
    const pendingCount = (this.remote.db.prepare(
      `SELECT COUNT(*) AS total FROM cowork_session_ownership o
       JOIN remote_sync s ON s.local_id=o.session_id
       WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed'
         AND NOT EXISTS (SELECT 1 FROM remote_state f WHERE f.key='syncFailure:'||o.session_id)
         AND (s.needs_snapshot=1 OR s.ack_seq<s.source_seq ${dirtyClause})`,
    ).get(owner.userId, owner.scopeKey) as { total: number }).total;
    const syncedCount = Math.max(0, totalOwned - failedCount - pendingCount);
    return {
      totalOwned,
      syncedCount,
      pendingCount,
      failedCount,
      batchActive: this.activeBatchCount > 0,
    };
  }

  getLegacySummary(): LegacyOwnershipSummary {
    const actor = this.deps.actor();
    const account = this.account(actor);
    const isEnterpriseScope = this.isEnterprise(actor);
    const unowned = this.listVisibleUnownedSessions(actor.owner);
    const cutoff = this.now() - RECENT_30_DAYS_MS;
    let recent30DaysSessionCount = 0;
    for (const row of unowned) {
      if (row.updated_at >= cutoff) recent30DaysSessionCount += 1;
    }
    const unassociatedAgentCount = this.listUnsyncedCustomAgentIds(actor.owner).length;
    const decision = account ? this.readPromptDecision(account.partition) : null;
    const cloudSyncEnabled = this.deps.isCloudSyncEnabled?.() ?? false;
    const shouldPrompt = Boolean(
      account
      && cloudSyncEnabled
      && decision === null
      && (unowned.length > 0 || unassociatedAgentCount > 0),
    );
    return {
      account,
      accountGeneration: actor.generation,
      isEnterpriseScope,
      unassociatedSessionCount: unowned.length,
      recent30DaysSessionCount,
      unassociatedAgentCount,
      decision,
      shouldPrompt,
      ...(actor.owner ? { syncProgress: this.computeSyncProgress(actor.owner) } : {}),
    };
  }

  dismissLegacyPrompt(input: { accountGeneration: string }): { decision: OwnershipLegacyPromptDecision } {
    const actor = this.deps.actor();
    if (!actor.owner) fail(OwnershipErrorCode.AuthRequired);
    if (!input || typeof input.accountGeneration !== 'string' || input.accountGeneration !== actor.generation) {
      fail(OwnershipErrorCode.AccountChanged);
    }
    const account = this.account(actor)!;
    const existing = this.readPromptDecision(account.partition);
    if (existing) return { decision: existing };
    this.savePromptDecision(account.partition, OwnershipLegacyPromptDecision.Dismissed);
    return { decision: OwnershipLegacyPromptDecision.Dismissed };
  }

  previewBatch(request: OwnershipBatchPreviewRequest): OwnershipBatchPreview {
    if (!request || !Object.values(OwnershipBatchScope).includes(request.scope)) {
      fail(OwnershipErrorCode.NotAssociable);
    }
    const actor = this.deps.actor();
    const account = this.account(actor);
    const isEnterpriseScope = this.isEnterprise(actor);
    const base: OwnershipBatchPreview = {
      scope: request.scope,
      planId: '',
      planVersion: '',
      accountGeneration: actor.generation,
      expiresAt: this.now() + OWNERSHIP_PLAN_TTL_MS,
      account,
      isEnterpriseScope,
      eligible: false,
      eligibleSessionCount: 0,
      eligibleSubtaskCount: 0,
      eligibleAgentCount: 0,
      deferredAgentCount: 0,
      skippedBusyCount: 0,
      skippedIneligibleCount: 0,
    };
    if (!actor.owner) return { ...base, reason: OwnershipErrorCode.AuthRequired };

    const owner = actor.owner;
    const claimSupported = this.deps.isOwnershipClaimSupported?.() ?? true;
    const graph = buildSubagentGraph(this.remote);

    let candidateAgentIds: string[] = [];
    let candidateSessions: Array<{ id: string; title: string; agent_id: string | null; updated_at: number }> = [];

    if (request.scope === OwnershipBatchScope.AllLegacy) {
      candidateAgentIds = this.listUnsyncedCustomAgentIds(owner);
      candidateSessions = this.listVisibleUnownedSessions(owner);
    } else if (request.scope === OwnershipBatchScope.Recent30Days) {
      candidateSessions = this.listVisibleUnownedSessions(owner, { minUpdatedAt: this.now() - RECENT_30_DAYS_MS });
    } else if (request.scope === OwnershipBatchScope.AgentTasks) {
      const targetAgentId = request.agentId?.trim();
      if (!targetAgentId || !this.agents.canView(targetAgentId, owner)) {
        return { ...base, reason: OwnershipErrorCode.NotAvailable };
      }
      if (
        targetAgentId !== AgentId.Main
        && (this.agents.get(targetAgentId)?.ownerKind === AgentOwnerKind.Anonymous
          || this.agents.isLocalOnlyOwned(targetAgentId, owner))
      ) {
        candidateAgentIds = [targetAgentId];
      }
      candidateSessions = this.listVisibleUnownedSessions(owner, { agentId: targetAgentId });
    } else {
      const requestedSessionIds = Array.isArray(request.sessionIds)
        ? [...new Set(request.sessionIds.filter(id => typeof id === 'string' && id.trim().length > 0))]
        : [];
      const requestedAgentIds = Array.isArray(request.agentIds)
        ? [...new Set(request.agentIds.filter(id => typeof id === 'string' && id.trim().length > 0 && id !== AgentId.Main))]
        : [];
      candidateAgentIds = requestedAgentIds.filter(id =>
        (this.agents.get(id)?.ownerKind === AgentOwnerKind.Anonymous || this.agents.isLocalOnlyOwned(id, owner))
        && this.agents.canView(id, owner),
      );
      candidateSessions = requestedSessionIds.length
        ? this.listVisibleUnownedSessions(owner, { sessionIds: requestedSessionIds })
        : [];
      for (const agentId of candidateAgentIds) {
        const direct = this.listVisibleUnownedSessions(owner, { agentId });
        for (const row of direct) {
          if (!candidateSessions.some(item => item.id === row.id)) candidateSessions.push(row);
        }
      }
    }

    const units: BatchUnit[] = [];
    const coveredSessionIds = new Set<string>();
    const deferredAgentIds: string[] = [];
    const skippedBusyIds = new Set<string>();
    let skippedIneligibleCount = 0;

    // Step 1: evaluate unsynced custom agents (only anonymous -> owned requires `agent_ownership_claim_v1`)
    for (const agentId of candidateAgentIds) {
      const isAnonymousAgent = this.agents.get(agentId)?.ownerKind === AgentOwnerKind.Anonymous;
      if (isAnonymousAgent && !claimSupported) {
        deferredAgentIds.push(agentId);
        continue;
      }
      try {
        const resolved = resolveOwnershipComponent(
          this.remote, this.agents, graph, { kind: OwnershipTargetKind.Agent, id: agentId }, owner,
        );
        assertOwnershipResourcesIdle(this.remote, OwnershipTargetKind.Agent, agentId, resolved.resources, this.deps.isBusy);
        if (this.deps.gate.isBusy(resolved.resources)) {
          throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
        }
        const associatedIds = resolved.associated.map(session => session.id);
        const subtaskCount = resolved.associated.filter(session => resolved.children.has(session.id)).length;
        const latestUpdatedAt = resolved.associated.reduce((max, s) => Math.max(max, s.updated_at), 0);
        units.push({
          kind: OwnershipTargetKind.Agent,
          targetId: agentId,
          agentId,
          rootId: agentId,
          resources: resolved.resources,
          associatedSessionIds: associatedIds,
          retainedSessionIds: resolved.retained.map(session => session.id),
          subtaskCount,
          rootTitle: this.agentName(agentId),
          rootUpdatedAt: latestUpdatedAt,
        });
        for (const id of associatedIds) coveredSessionIds.add(id);
      } catch (error) {
        if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
          const direct = this.listVisibleUnownedSessions(owner, { agentId });
          for (const row of direct) {
            skippedBusyIds.add(row.id);
            coveredSessionIds.add(row.id);
          }
          if (!direct.length) skippedBusyIds.add(`agent:${agentId}`);
        } else {
          // Agent-level elevation blocked (e.g. mixed foreign tasks); individual anonymous task trees under it can still be checked below.
          skippedIneligibleCount += 1;
        }
      }
    }

    // Step 2: evaluate remaining unowned sessions as independent task-tree components
    for (const row of candidateSessions) {
      if (coveredSessionIds.has(row.id)) continue;
      let resolved: ResolvedComponent;
      try {
        resolved = resolveOwnershipComponent(
          this.remote, this.agents, graph, { kind: OwnershipTargetKind.Task, id: row.id }, owner,
        );
      } catch (error) {
        coveredSessionIds.add(row.id);
        if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
          skippedBusyIds.add(row.id);
        } else {
          skippedIneligibleCount += 1;
        }
        continue;
      }

      const associated = resolved.associated.filter(session => !coveredSessionIds.has(session.id));
      for (const session of resolved.sessions) coveredSessionIds.add(session.id);
      if (!associated.length) continue;

      try {
        assertOwnershipResourcesIdle(this.remote, OwnershipTargetKind.Task, resolved.agentId, resolved.resources, this.deps.isBusy);
        if (this.deps.gate.isBusy(resolved.resources)) {
          throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
        }
      } catch (error) {
        if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
          for (const session of associated) skippedBusyIds.add(session.id);
        } else {
          skippedIneligibleCount += associated.length;
        }
        continue;
      }

      const rootSession = resolved.sessions.find(session => session.id === resolved.rootId) ?? associated[0];
      const subtaskCount = associated.filter(session => resolved.children.has(session.id)).length;
      units.push({
        kind: OwnershipTargetKind.Task,
        targetId: rootSession.id,
        agentId: rootSession.agent_id || AgentId.Main,
        rootId: resolved.rootId,
        resources: resolved.resources,
        associatedSessionIds: associated.map(session => session.id),
        retainedSessionIds: resolved.retained.map(session => session.id),
        subtaskCount,
        rootTitle: rootSession.title,
        rootUpdatedAt: associated.reduce((max, s) => Math.max(max, s.updated_at), rootSession.updated_at),
      });
    }

    // Sort units hottest-first so chunks commit newest sessions first
    units.sort((a, b) => b.rootUpdatedAt - a.rootUpdatedAt || a.targetId.localeCompare(b.targetId));

    let eligibleSessionCount = 0;
    let eligibleSubtaskCount = 0;
    let eligibleAgentCount = 0;
    for (const unit of units) {
      if (unit.kind === OwnershipTargetKind.Agent) eligibleAgentCount += 1;
      eligibleSessionCount += unit.associatedSessionIds.length;
      eligibleSubtaskCount += unit.subtaskCount;
    }

    const groups = request.includeItems !== false
      ? this.buildPreviewGroups(units, deferredAgentIds, owner)
      : undefined;

    const fingerprint = {
      scope: request.scope,
      owner,
      units: units.map(unit => ({
        kind: unit.kind,
        targetId: unit.targetId,
        sessions: unit.associatedSessionIds,
        sources: unit.associatedSessionIds.map(id =>
          this.remote.publicationOrigins.associationSource(RemotePublicationKind.Session, id, owner),
        ),
      })),
      deferredAgentIds,
    };

    const hasEligibleWork = eligibleSessionCount > 0 || eligibleAgentCount > 0;
    const planId = hasEligibleWork ? randomUUID() : '';
    const planVersion = hasEligibleWork ? payloadHash(fingerprint) : '';
    const preview: OwnershipBatchPreview = {
      ...base,
      planId,
      planVersion,
      eligible: hasEligibleWork,
      ...(hasEligibleWork
        ? {}
        : {
          reason: skippedBusyIds.size > 0
            ? OwnershipErrorCode.ResourceBusy
            : OwnershipErrorCode.NotAssociable,
        }),
      eligibleSessionCount,
      eligibleSubtaskCount,
      eligibleAgentCount,
      deferredAgentCount: deferredAgentIds.length,
      skippedBusyCount: skippedBusyIds.size,
      skippedIneligibleCount,
      ...(groups ? { groups } : {}),
    };

    if (hasEligibleWork) {
      for (const [id, plan] of this.plans) {
        if (plan.preview.expiresAt <= this.now()) this.plans.delete(id);
      }
      if (this.plans.size >= MAX_BATCH_PLANS) {
        this.plans.delete(this.plans.keys().next().value!);
      }
      this.plans.set(planId, {
        identityNamespace: this.remote.get<string>(RemoteHistoryRestore.NamespaceKey),
        preview,
        owner: { ...owner },
        units,
        deferredAgentIds,
        initialSkippedBusyIds: [...skippedBusyIds].sort(),
        initialSkippedIneligibleCount: skippedIneligibleCount,
      });
    }

    return preview;
  }

  private buildPreviewGroups(
    units: BatchUnit[],
    deferredAgentIds: string[],
    _owner: RemoteOwner,
  ): OwnershipBatchPreviewAgentGroup[] {
    const groupMap = new Map<string, OwnershipBatchPreviewAgentGroup>();
    const deferredSet = new Set(deferredAgentIds);
    let itemCount = 0;

    const ensureGroup = (agentId: string, willAssociateAgent: boolean): OwnershipBatchPreviewAgentGroup => {
      const existing = groupMap.get(agentId);
      if (existing) {
        if (willAssociateAgent) existing.willAssociateAgent = true;
        return existing;
      }
      const record = this.agents.get(agentId);
      const group: OwnershipBatchPreviewAgentGroup = {
        agentId,
        agentName: this.agentName(agentId) || agentId,
        isDefault: agentId === AgentId.Main || record?.ownerKind === AgentOwnerKind.Default,
        isAnonymousAgent: record?.ownerKind === AgentOwnerKind.Anonymous,
        willAssociateAgent,
        deferredByCapability: deferredSet.has(agentId),
        taskCount: 0,
        tasks: [],
      };
      groupMap.set(agentId, group);
      return group;
    };

    for (const unit of units) {
      if (unit.kind === OwnershipTargetKind.Agent) {
        const group = ensureGroup(unit.agentId, true);
        group.taskCount += unit.associatedSessionIds.length;
        for (const sessionId of unit.associatedSessionIds) {
          if (itemCount >= MAX_PREVIEW_ITEMS) continue;
          const row = this.remote.db.prepare('SELECT id,title,updated_at FROM cowork_sessions WHERE id=?')
            .get(sessionId) as { id: string; title: string; updated_at: number } | undefined;
          if (!row) continue;
          group.tasks.push({
            id: row.id,
            title: row.title,
            agentId: unit.agentId,
            agentName: group.agentName,
            updatedAt: row.updated_at,
            subtaskCount: 0,
          });
          itemCount += 1;
        }
      } else {
        const group = ensureGroup(unit.agentId, false);
        group.taskCount += unit.associatedSessionIds.length;
        if (itemCount < MAX_PREVIEW_ITEMS) {
          const item: OwnershipBatchPreviewItem = {
            id: unit.rootId,
            title: unit.rootTitle,
            agentId: unit.agentId,
            agentName: group.agentName,
            updatedAt: unit.rootUpdatedAt,
            subtaskCount: unit.subtaskCount,
          };
          group.tasks.push(item);
          itemCount += 1;
        }
      }
    }

    for (const group of groupMap.values()) {
      group.tasks.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    }

    return [...groupMap.values()].sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      const latestA = a.tasks[0]?.updatedAt ?? 0;
      const latestB = b.tasks[0]?.updatedAt ?? 0;
      return latestB - latestA || a.agentId.localeCompare(b.agentId);
    });
  }

  private validateCommit(input: OwnershipBatchCommitRequest): void {
    if (!input || (['planId', 'planVersion', 'accountGeneration', 'requestId'] as const).some(key =>
      typeof input[key] !== 'string' || !input[key] || input[key].length > 256,
    )) {
      fail(OwnershipErrorCode.RequestConflict);
    }
  }

  private receiptToResult(receipt: OwnershipBatchReceipt, partition: string): OwnershipBatchCommitResult {
    return {
      status: receipt.status,
      batchOperationId: receipt.batch_operation_id,
      requestId: receipt.request_id,
      accountPartition: partition,
      committedSessionIds: JSON.parse(receipt.committed_session_ids_json) as string[],
      committedAgentIds: JSON.parse(receipt.committed_agent_ids_json) as string[],
      deferredAgentIds: JSON.parse(receipt.deferred_agent_ids_json) as string[],
      skippedBusySessionIds: JSON.parse(receipt.skipped_busy_session_ids_json) as string[],
      skippedIneligibleCount: receipt.skipped_ineligible_count,
    };
  }

  private chunkUnits(units: BatchUnit[]): BatchUnit[][] {
    const chunks: BatchUnit[][] = [];
    let current: BatchUnit[] = [];
    let currentSessions = 0;

    for (const unit of units) {
      const size = Math.max(1, unit.associatedSessionIds.length);
      if (current.length > 0 && currentSessions + size > BATCH_CHUNK_SESSION_LIMIT) {
        chunks.push(current);
        current = [];
        currentSessions = 0;
      }
      current.push(unit);
      currentSessions += size;
    }
    if (current.length > 0) chunks.push(current);
    return chunks;
  }

  async commitBatch(input: OwnershipBatchCommitRequest): Promise<OwnershipBatchCommitResult> {
    this.validateCommit(input);
    const actor = this.deps.actor();
    if (!actor.owner) fail(OwnershipErrorCode.AuthRequired);
    const owner = { ...actor.owner };
    const partition = this.account(actor)!.partition;
    const requestHash = payloadHash(input);

    const existing = this.receipts.findBatch(owner, input.requestId);
    if (existing) {
      if (existing.commit_request_hash !== requestHash) fail(OwnershipErrorCode.RequestConflict);
      return this.receiptToResult(existing, partition);
    }

    if (input.accountGeneration !== actor.generation) fail(OwnershipErrorCode.AccountChanged);
    const plan = this.plans.get(input.planId);
    if (!plan || plan.preview.expiresAt <= this.now()) fail(OwnershipErrorCode.PlanExpired);
    if (!sameOwner(plan.owner, owner)) fail(OwnershipErrorCode.AccountChanged);
    if (plan.identityNamespace !== this.remote.get(RemoteHistoryRestore.NamespaceKey) || plan.preview.planVersion !== input.planVersion) fail(OwnershipErrorCode.PlanChanged);

    const batchOperationId = randomUUID();
    const startedAt = this.now();
    const committedSessionIds: string[] = [];
    const committedAgentIds: string[] = [];
    const skippedBusyIds = new Set<string>(plan.initialSkippedBusyIds);
    let skippedIneligibleCount = plan.initialSkippedIneligibleCount;
    const totalSessions = plan.preview.eligibleSessionCount;
    let processedSessions = 0;

    const receipt: OwnershipBatchReceipt = {
      batch_operation_id: batchOperationId,
      owner_user_id: owner.userId,
      owner_scope_key: owner.scopeKey,
      request_id: input.requestId,
      commit_request_hash: requestHash,
      scope: plan.preview.scope,
      status: OwnershipBatchStatus.InProgress,
      committed_session_ids_json: '[]',
      committed_agent_ids_json: '[]',
      deferred_agent_ids_json: stableJson(plan.deferredAgentIds),
      skipped_busy_session_ids_json: stableJson([...skippedBusyIds]),
      skipped_ineligible_count: skippedIneligibleCount,
      created_at: startedAt,
      updated_at: startedAt,
    };
    this.receipts.saveBatch(receipt);

    const emitProgress = (done: boolean): void => {
      try {
        this.deps.onProgress?.({
          requestId: input.requestId,
          accountPartition: partition,
          processedSessions,
          totalSessions,
          committedSessions: committedSessionIds.length,
          skippedBusy: skippedBusyIds.size,
          skippedIneligible: skippedIneligibleCount,
          done,
        });
      } catch {
        /* Progress observers cannot interrupt commit persistence. */
      }
    };

    const syncReceiptFields = (status: OwnershipBatchStatus): void => {
      receipt.status = status;
      receipt.committed_session_ids_json = stableJson(committedSessionIds);
      receipt.committed_agent_ids_json = stableJson(committedAgentIds);
      receipt.skipped_busy_session_ids_json = stableJson([...skippedBusyIds].sort());
      receipt.skipped_ineligible_count = skippedIneligibleCount;
      receipt.updated_at = this.now();
    };

    const isStillCurrent = (): boolean => {
      const currentActor = this.deps.actor();
      return currentActor.generation === input.accountGeneration && sameOwner(currentActor.owner, owner)
        && plan.identityNamespace === this.remote.get(RemoteHistoryRestore.NamespaceKey);
    };

    const chunks = this.chunkUnits(plan.units);
    let abortedByAccountChange = false;
    this.activeBatchCount += 1;

    try {
      emitProgress(false);

      const commitResolvedUnits = (
        unitsToCommit: Array<{ unit: BatchUnit; resolved: ResolvedComponent }>,
      ): string[] => {
        const chunkCommittedSessions: string[] = [];
        if (unitsToCommit.length === 0) {
          syncReceiptFields(OwnershipBatchStatus.InProgress);
          this.receipts.updateBatch(receipt);
          return chunkCommittedSessions;
        }
        this.deps.store.runSessionTransaction(() => this.agents.transaction(() => {
          if (!isStillCurrent()) {
            abortedByAccountChange = true;
            return;
          }
          const now = this.now();
          for (const { unit, resolved } of unitsToCommit) {
            let agentVersion: string | null = null;
            let wasAnonymousAgent = false;
            if (unit.kind === OwnershipTargetKind.Agent) {
              wasAnonymousAgent = this.agents.get(unit.agentId)?.ownerKind === AgentOwnerKind.Anonymous;
              if (wasAnonymousAgent) {
                agentVersion = this.agents.associateHistorical(unit.agentId, owner, now);
              } else if (this.agents.isLocalOnlyOwned(unit.agentId, owner)) {
                agentVersion = this.agents.enableCloudSyncForOwned(unit.agentId, owner, now);
              }
              if (agentVersion) committedAgentIds.push(unit.agentId);
            }
            const unitSessionIds: string[] = [];
            for (const session of resolved.associated) {
              if (!this.remote.ownershipRecord(session.id)) {
                this.remote.associateHistorical(session.id, owner, now, OWNERSHIP_BATCH_SOURCE);
              } else if (this.remote.isLocalOnlyOwned(session.id, owner)) {
                this.remote.enableCloudSyncForOwned(session.id, owner);
              } else {
                continue;
              }
              committedSessionIds.push(session.id);
              chunkCommittedSessions.push(session.id);
              unitSessionIds.push(session.id);
            }
            if (unit.kind === OwnershipTargetKind.Agent && wasAnonymousAgent && agentVersion) {
              const manifest: OwnershipManifest = {
                kind: OwnershipTargetKind.Agent,
                targetId: unit.agentId,
                agentId: unit.agentId,
                agentVersion,
                associatedSessionIds: unitSessionIds,
                retainedSessionIds: resolved.retained.map(session => session.id),
                affectedAgentIds: resolved.resources.agentIds,
              };
              const agentReceipt: OwnershipAssociationReceipt = {
                operation_id: randomUUID(),
                owner_user_id: owner.userId,
                owner_scope_key: owner.scopeKey,
                request_id: `${input.requestId}:agent:${unit.agentId}`,
                commit_request_hash: payloadHash({ batchRequestId: input.requestId, agentId: unit.agentId }),
                manifest_hash: payloadHash(manifest),
                target_kind: OwnershipTargetKind.Agent,
                target_id: unit.agentId,
                manifest_json: stableJson(manifest),
                associated_at: now,
                remote_admissions_json: '{}',
              };
              this.receipts.save(agentReceipt);
            }
            processedSessions += unit.associatedSessionIds.length;
          }
          syncReceiptFields(abortedByAccountChange ? OwnershipBatchStatus.AbortedAccountChanged : OwnershipBatchStatus.InProgress);
          this.receipts.updateBatch(receipt);
        }));
        return chunkCommittedSessions;
      };

      for (let index = 0; index < chunks.length; index++) {
        if (!isStillCurrent()) {
          abortedByAccountChange = true;
          break;
        }
        const chunk = chunks[index];
        const graph = buildSubagentGraph(this.remote);
        const readyUnits: Array<{ unit: BatchUnit; resolved: ResolvedComponent }> = [];

        for (const unit of chunk) {
          let resolved: ResolvedComponent;
          try {
            resolved = resolveOwnershipComponent(
              this.remote, this.agents, graph, { kind: unit.kind, id: unit.targetId }, owner,
            );
          } catch (error) {
            processedSessions += unit.associatedSessionIds.length;
            if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
              for (const id of unit.associatedSessionIds) skippedBusyIds.add(id);
            } else if (error instanceof OwnershipAssociationError
              && error.blockReason === OwnershipAssociationBlockReason.TaskAlreadyOwned
              && sameOwner(this.remote.owner(unit.targetId), owner)
              && Boolean(this.remote.sync(unit.targetId))) {
              // Already owned and opted into cloud sync by the same actor; treat cleanly as no-op.
            } else {
              skippedIneligibleCount += Math.max(1, unit.associatedSessionIds.length);
            }
            continue;
          }

          try {
            assertOwnershipResourcesIdle(this.remote, unit.kind, resolved.agentId, resolved.resources, this.deps.isBusy);
          } catch (error) {
            processedSessions += unit.associatedSessionIds.length;
            if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
              for (const id of unit.associatedSessionIds) skippedBusyIds.add(id);
            } else {
              skippedIneligibleCount += Math.max(1, unit.associatedSessionIds.length);
            }
            continue;
          }

          readyUnits.push({ unit, resolved });
        }

        const chunkCommittedSessions: string[] = [];
        if (readyUnits.length > 0) {
          const combinedResources: OwnershipResources = {
            agentIds: sortedIds(readyUnits.flatMap(item => item.resolved.resources.agentIds)),
            sessionIds: sortedIds(readyUnits.flatMap(item => item.resolved.resources.sessionIds)),
          };
          const chunkRelease = this.deps.gate.tryAcquire(combinedResources);
          if (chunkRelease) {
            try {
              chunkCommittedSessions.push(...commitResolvedUnits(readyUnits));
            } finally {
              chunkRelease();
            }
          } else {
            // Contended resource in chunk: fall back to per-unit acquire/commit/release so healthy units succeed.
            for (const entry of readyUnits) {
              if (!isStillCurrent()) {
                abortedByAccountChange = true;
                break;
              }
              const unitRelease = this.deps.gate.tryAcquire(entry.resolved.resources);
              if (!unitRelease) {
                processedSessions += entry.unit.associatedSessionIds.length;
                for (const id of entry.unit.associatedSessionIds) skippedBusyIds.add(id);
                continue;
              }
              try {
                chunkCommittedSessions.push(...commitResolvedUnits([entry]));
              } finally {
                unitRelease();
              }
            }
          }
        } else {
          commitResolvedUnits([]);
        }

        if (chunkCommittedSessions.length > 0) {
          this.agents.flushChanges();
          try {
            this.deps.afterChunkCommit?.(chunkCommittedSessions);
          } catch (error) {
            console.error('[OwnershipBatch] Post-chunk notification failed:', error);
          }
        }

        if (abortedByAccountChange) break;
        emitProgress(false);

        if (index + 1 < chunks.length) {
          await yieldEventLoop();
        }
      }

      const finalStatus = abortedByAccountChange
        ? OwnershipBatchStatus.AbortedAccountChanged
        : (skippedBusyIds.size > 0 || skippedIneligibleCount > 0 || plan.deferredAgentIds.length > 0)
          ? OwnershipBatchStatus.Partial
          : OwnershipBatchStatus.Completed;
      syncReceiptFields(finalStatus);
      this.receipts.updateBatch(receipt);
      this.plans.delete(input.planId);

      if (!abortedByAccountChange) {
        const remainingUnowned = this.listVisibleUnownedSessions(owner).length;
        if (plan.preview.scope === OwnershipBatchScope.AllLegacy
          || plan.preview.scope === OwnershipBatchScope.Recent30Days
          || remainingUnowned === 0) {
          this.savePromptDecision(partition, OwnershipLegacyPromptDecision.Completed);
        }
      }

      const result = this.receiptToResult(receipt, partition);
      emitProgress(true);
      try {
        this.deps.afterBatchCommit?.(result);
      } catch (error) {
        console.error('[OwnershipBatch] Post-batch notification failed:', error);
      }
      return result;
    } finally {
      this.activeBatchCount = Math.max(0, this.activeBatchCount - 1);
    }
  }

  getBatchResult(input: { requestId: string }): OwnershipBatchResult {
    const actor = this.deps.actor();
    if (!actor.owner) fail(OwnershipErrorCode.AuthRequired);
    if (!input || typeof input.requestId !== 'string' || !input.requestId || input.requestId.length > 256) {
      fail(OwnershipErrorCode.RequestConflict);
    }
    const receipt = this.receipts.findBatch(actor.owner, input.requestId);
    if (!receipt) return { status: OwnershipResultStatus.NotCommitted };
    return this.receiptToResult(receipt, this.account(actor)!.partition);
  }
}
