import { randomUUID } from 'crypto';

import { AgentId, AgentOwnerKind } from '../shared/agent/constants';
import {
  OWNERSHIP_BATCH_SOURCE,
  OWNERSHIP_PLAN_TTL_MS,
  OwnershipBatchBusyReason,
  OwnershipBatchIneligibleReason,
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
  OwnershipBatchSkippedBusyItem,
  OwnershipBatchSkippedIneligibleItem,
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
  type AssociationBlockReason,
  buildOwnershipEvaluationSnapshot,
  canViewAgentInSnapshot,
  classifyAssociationBlockReason,
  isLocalOnlyOwnedAgentInSnapshot,
  nonAssociatedAgentSessionIds,
  OwnershipAssociationBlockReason,
  OwnershipAssociationError,
  OwnershipBusySource,
  type OwnershipEvaluationSnapshot,
  ownershipRecordMatchesActor,
  type ResolvedComponent,
  resolveOwnershipComponent,
  sortedIds,
} from './ownershipScopeResolver';
import { payloadHash, sameOwner, stableJson } from './remote/canonical';
import { cloudSyncExcludedSessionSql } from './remote/remoteCloudSyncPolicy';
import type { RemoteStore } from './remote/remoteStore';

export const OWNERSHIP_LEGACY_PROMPT_STORE_KEY = 'ownership_legacy_prompt_state';
const RECENT_7_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const RECENT_30_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const BATCH_CHUNK_SESSION_LIMIT = 25;
const MAX_PREVIEW_ITEMS = 50_000;
const MAX_SKIPPED_DETAIL_ITEMS = 100;
const MAX_BATCH_PLANS = 10;
const PREVIEW_YIELD_ITEM_INTERVAL = 200;
const PREVIEW_YIELD_TIME_BUDGET_MS = 12;

const DeferredAgentReason = {
  ExternalRoot: 'external_root',
  PartialSession: 'partial_session',
} as const;
type DeferredAgentReason = typeof DeferredAgentReason[keyof typeof DeferredAgentReason];

const EMPTY_SESSION_SET: ReadonlySet<string> = new Set();

const PARTIAL_SESSION_FALLBACK_REASONS = new Set<AssociationBlockReason>([
  OwnershipAssociationBlockReason.MissingTask,
  OwnershipAssociationBlockReason.OrphanSync,
  OwnershipAssociationBlockReason.AgentUnavailable,
  OwnershipAssociationBlockReason.MultipleParents,
  OwnershipAssociationBlockReason.ParentMismatch,
  OwnershipAssociationBlockReason.RelationshipCycle,
  OwnershipAssociationBlockReason.ExecutionAgentUnavailable,
]);

interface DeferredAgentEntry {
  agentId: string;
  kind: DeferredAgentReason;
  initialError: unknown;
}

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
  /** Optional per-evaluation busy checker factory to snapshot global checks once per batch scan. */
  createBusyChecker?(): (resources: OwnershipResources) => boolean;
  waitingApprovalSessionIds?(): ReadonlySet<string>;
  isCloudSyncEnabled?(): boolean;
  isOwnershipClaimSupported?(): boolean;
  probeOwnershipClaimSupported?(): Promise<boolean>;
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
  externalDepLayer?: number;
  scopedSessionIds?: ReadonlySet<string>;
  originallyLocalOnlyOwned?: boolean;
}

interface BatchPlan {
  identityNamespace: string | null;
  createdAt: number;
  preview: OwnershipBatchPreview;
  owner: RemoteOwner;
  units: BatchUnit[];
  deferredAgentIds: string[];
  initialSkippedBusyIds: string[];
  initialSkippedIneligibleCount: number;
}

interface CandidateSessionRow {
  id: string;
  title: string;
  agent_id: string | null;
  updated_at: number;
}

interface BatchEvaluationOutcome {
  units: BatchUnit[];
  deferredAgentIds: string[];
  skippedBusyIds: Set<string>;
  skippedBusyItems: OwnershipBatchSkippedBusyItem[];
  busyReasonCounts: Record<string, number>;
  busySourceCounts: Record<string, number>;
  skippedIneligibleSessionCount: number;
  skippedIneligibleAgentCount: number;
  ineligibleAgentIds: Set<string>;
  skippedIneligibleItems: OwnershipBatchSkippedIneligibleItem[];
  abortedByAccountChange: boolean;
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

  private createEvaluationSnapshot(): OwnershipEvaluationSnapshot {
    const snapshot = buildOwnershipEvaluationSnapshot(this.remote, this.agents);
    const waitingApproval = this.deps.waitingApprovalSessionIds?.();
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
  ): CandidateSessionRow[] {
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
    const excludedClause = cloudSyncExcludedSessionSql(this.remote.db, 's.id');
    if (excludedClause !== '0') {
      conditions.push(`NOT (${excludedClause})`);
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
      // Unary `+` on updated_at keeps WHERE filters index-eligible while avoiding slow index-ordered random table seeks on full scans.
      `SELECT s.id,s.title,s.agent_id,s.updated_at FROM cowork_sessions s
       WHERE ${conditions.join(' AND ')}
       ORDER BY +s.updated_at DESC,s.id ASC`,
    ).all(...params) as CandidateSessionRow[];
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

  private listLocalOnlyOwnedCustomAgentIds(actor: RemoteOwner): string[] {
    return (this.remote.db.prepare(
      `SELECT agent_id FROM agent_ownership
       WHERE deleted_at IS NULL AND agent_id!='main'
         AND owner_kind='owned' AND owner_user_id=? AND owner_scope_key=? AND cloud_sync_enabled=0
       ORDER BY updated_at DESC,agent_id ASC`,
    ).all(actor.userId, actor.scopeKey) as Array<{ agent_id: string }>).map(row => row.agent_id);
  }

  private computeSyncProgress(owner: RemoteOwner): LegacySyncProgress {
    const injected = this.deps.syncProgress?.();
    if (injected) {
      return { ...injected, batchActive: injected.batchActive || this.activeBatchCount > 0 };
    }
    const excludedClause = cloudSyncExcludedSessionSql(this.remote.db, 'o.session_id');
    const excludedGuard = excludedClause === '0' ? '' : `AND NOT (${excludedClause})`;
    const totalOwned = (this.remote.db.prepare(
      `SELECT COUNT(*) AS total FROM cowork_session_ownership o
       JOIN cowork_sessions s ON s.id=o.session_id
       JOIN remote_sync rs ON rs.local_id=o.session_id
       WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed' ${excludedGuard}`,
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
       WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed' ${excludedGuard}`,
    ).get(owner.userId, owner.scopeKey) as { total: number }).total;
    const pendingCount = (this.remote.db.prepare(
      `SELECT COUNT(*) AS total FROM cowork_session_ownership o
       JOIN remote_sync s ON s.local_id=o.session_id
       WHERE o.owner_user_id=? AND o.owner_scope_key=? AND o.ownership_status='confirmed' ${excludedGuard}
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

  private async evaluateCandidatesAsync(
    owner: RemoteOwner,
    expectedGeneration: string,
    snapshot: OwnershipEvaluationSnapshot,
    candidateAgentIds: string[],
    candidateSessions: CandidateSessionRow[],
    options: {
      allowCrossAgentElevation: boolean;
      claimSupported: boolean;
      collectDetails: boolean;
      scopedSessionIds?: ReadonlySet<string>;
      requirePlannedSessionAgentIds?: ReadonlySet<string>;
    },
  ): Promise<BatchEvaluationOutcome> {
    const units: BatchUnit[] = [];
    const coveredSessionIds = new Set<string>();
    const plannedSessionIds = new Set<string>();
    const deferredAgentIds: string[] = [];
    const skippedBusyIds = new Set<string>();
    const skippedBusyItemMap = new Map<string, OwnershipBatchSkippedBusyItem>();
    const busyReasonCounts: Record<string, number> = {};
    const busySourceCounts: Record<string, number> = {};
    const skippedIneligibleItems: OwnershipBatchSkippedIneligibleItem[] = [];
    const ineligibleAgentIds = new Set<string>();
    let skippedIneligibleSessionCount = 0;
    let skippedIneligibleAgentCount = 0;
    const step3DeferredAgents: DeferredAgentEntry[] = [];
    const busyDeferredAgents: Array<{
      agentId: string;
      reason: OwnershipBatchBusyReason;
      blockingSessionId?: string;
      busySource?: OwnershipBusySource;
      directIds: string[];
    }> = [];
    const isBusy = this.deps.createBusyChecker ? this.deps.createBusyChecker() : this.deps.isBusy;

    let processedSinceYield = 0;
    let sliceStart = Date.now();
    const maybeYield = async (): Promise<boolean> => {
      processedSinceYield += 1;
      if (processedSinceYield < PREVIEW_YIELD_ITEM_INTERVAL && Date.now() - sliceStart < PREVIEW_YIELD_TIME_BUDGET_MS) {
        return true;
      }
      processedSinceYield = 0;
      await yieldEventLoop();
      sliceStart = Date.now();
      const latest = this.deps.actor();
      return latest.generation === expectedGeneration && sameOwner(latest.owner, owner);
    };

    const agentLabel = (agentId: string): string => snapshot.agentNames.get(agentId) || agentId;

    const recordBusyCounts = (reason: OwnershipBatchBusyReason, source?: OwnershipBusySource): void => {
      busyReasonCounts[reason] = (busyReasonCounts[reason] ?? 0) + 1;
      if (source) {
        busySourceCounts[source] = (busySourceCounts[source] ?? 0) + 1;
      }
    };

    const resolveVisibleBlocker = (
      blockingSessionId?: string,
    ): {
      blockingSessionId: string;
      blockingSessionTitle: string;
      blockingAgentId: string;
      blockingAgentName: string;
    } | null => {
      if (!blockingSessionId) return null;
      const blockerRow = snapshot.sessionsById.get(blockingSessionId);
      if (!blockerRow) return null;
      const blockerOwner = snapshot.ownershipBySession.get(blockingSessionId) ?? null;
      if (!ownershipRecordMatchesActor(blockerOwner, owner)) return null;
      const blockerAgentId = blockerRow.agent_id && blockerRow.agent_id.trim().length > 0
        ? blockerRow.agent_id.trim()
        : AgentId.Main;
      if (blockerAgentId !== AgentId.Main && !canViewAgentInSnapshot(snapshot, blockerAgentId, owner)) {
        return null;
      }
      return {
        blockingSessionId,
        blockingSessionTitle: blockerRow.title,
        blockingAgentId: blockerAgentId,
        blockingAgentName: agentLabel(blockerAgentId),
      };
    };

    const recordBusySession = (
      sessionId: string,
      reason: OwnershipBatchBusyReason,
      fallbackRow?: Pick<CandidateSessionRow, 'title' | 'agent_id' | 'updated_at'>,
      blockingSessionId?: string,
      busySource?: OwnershipBusySource,
    ): void => {
      const isNew = !skippedBusyIds.has(sessionId);
      skippedBusyIds.add(sessionId);
      if (isNew) recordBusyCounts(reason, busySource);
      if (!options.collectDetails) return;
      if (skippedBusyItemMap.has(sessionId) || skippedBusyItemMap.size >= MAX_SKIPPED_DETAIL_ITEMS) return;
      const row = snapshot.sessionsById.get(sessionId);
      const agentId = row?.agent_id || fallbackRow?.agent_id || AgentId.Main;
      const blocker = blockingSessionId && blockingSessionId !== sessionId
        ? resolveVisibleBlocker(blockingSessionId)
        : null;
      skippedBusyItemMap.set(sessionId, {
        kind: OwnershipTargetKind.Task,
        id: sessionId,
        title: row?.title ?? fallbackRow?.title ?? '',
        agentId,
        agentName: agentLabel(agentId),
        reason,
        updatedAt: row?.updated_at ?? fallbackRow?.updated_at ?? 0,
        ...(blocker ?? {}),
      });
    };

    const recordBusyAgent = (
      agentId: string,
      reason: OwnershipBatchBusyReason,
      blockingSessionId?: string,
      busySource?: OwnershipBusySource,
    ): void => {
      const busyKey = `agent:${agentId}`;
      const isNew = !skippedBusyIds.has(busyKey);
      skippedBusyIds.add(busyKey);
      if (isNew) recordBusyCounts(reason, busySource);
      if (!options.collectDetails) return;
      if (skippedBusyItemMap.has(busyKey) || skippedBusyItemMap.size >= MAX_SKIPPED_DETAIL_ITEMS) return;
      const record = snapshot.agentRecords.get(agentId);
      const blocker = resolveVisibleBlocker(blockingSessionId);
      skippedBusyItemMap.set(busyKey, {
        kind: OwnershipTargetKind.Agent,
        id: agentId,
        title: agentLabel(agentId),
        agentId,
        agentName: agentLabel(agentId),
        reason,
        updatedAt: record?.updatedAt ?? 0,
        ...(blocker ?? {}),
      });
    };

    const recordIneligibleAgent = (agentId: string, reason: OwnershipBatchIneligibleReason): void => {
      skippedIneligibleAgentCount += 1;
      ineligibleAgentIds.add(agentId);
      if (!options.collectDetails || skippedIneligibleItems.length >= MAX_SKIPPED_DETAIL_ITEMS) return;
      const record = snapshot.agentRecords.get(agentId);
      skippedIneligibleItems.push({
        kind: OwnershipTargetKind.Agent,
        id: agentId,
        title: agentLabel(agentId),
        agentId,
        agentName: agentLabel(agentId),
        reason,
        updatedAt: record?.updatedAt ?? 0,
      });
    };

    const recordIneligibleSession = (
      row: { id: string; title: string; agent_id: string | null; updated_at: number },
      reason: OwnershipBatchIneligibleReason,
    ): void => {
      skippedIneligibleSessionCount += 1;
      if (!options.collectDetails || skippedIneligibleItems.length >= MAX_SKIPPED_DETAIL_ITEMS) return;
      const agentId = row.agent_id || AgentId.Main;
      skippedIneligibleItems.push({
        kind: OwnershipTargetKind.Task,
        id: row.id,
        title: row.title,
        agentId,
        agentName: agentLabel(agentId),
        reason,
        updatedAt: row.updated_at,
      });
    };

    const evaluateAgentUnit = (
      agentId: string,
      assumeOwnedSessionIds?: ReadonlySet<string>,
      scopedSessionIds?: ReadonlySet<string>,
      externalDepLayer?: number,
    ): { ok: true; unit: BatchUnit; error?: undefined } | { ok: false; unit?: undefined; error: unknown } => {
      try {
        const resolved = resolveOwnershipComponent(
          this.remote,
          this.agents,
          snapshot.graph,
          { kind: OwnershipTargetKind.Agent, id: agentId },
          owner,
          { snapshot, assumeOwnedSessionIds, scopedSessionIds, suppressWarn: true },
        );
        const exemptSessionIds = nonAssociatedAgentSessionIds(resolved);
        assertOwnershipResourcesIdle(
          this.remote,
          OwnershipTargetKind.Agent,
          agentId,
          resolved.resources,
          isBusy,
          snapshot,
          exemptSessionIds,
        );
        if (this.deps.gate.isBusy(resolved.resources)) {
          throw new OwnershipAssociationError(
            OwnershipErrorCode.ResourceBusy,
            undefined,
            OwnershipBatchBusyReason.Running,
            undefined,
            OwnershipBusySource.OperationGate,
          );
        }
        const associatedIds = resolved.associated.map(session => session.id);
        const subtaskCount = resolved.associated.filter(session => resolved.children.has(session.id)).length;
        const latestUpdatedAt = resolved.associated.reduce((max, s) => Math.max(max, s.updated_at), 0);
        const originallyLocalOnlyOwned = isLocalOnlyOwnedAgentInSnapshot(snapshot, agentId, owner);
        return {
          ok: true,
          unit: {
            kind: OwnershipTargetKind.Agent,
            targetId: agentId,
            agentId,
            rootId: agentId,
            resources: resolved.resources,
            associatedSessionIds: associatedIds,
            retainedSessionIds: resolved.retained.map(session => session.id),
            subtaskCount,
            rootTitle: agentLabel(agentId),
            rootUpdatedAt: latestUpdatedAt,
            ...(scopedSessionIds ? { scopedSessionIds } : {}),
            ...(externalDepLayer ? { externalDepLayer } : {}),
            ...(originallyLocalOnlyOwned ? { originallyLocalOnlyOwned: true } : {}),
          },
        };
      } catch (error) {
        return { ok: false, error };
      }
    };

    const emptyAbort = (): BatchEvaluationOutcome => ({
      units: [],
      deferredAgentIds: [],
      skippedBusyIds: new Set(),
      skippedBusyItems: [],
      busyReasonCounts: {},
      busySourceCounts: {},
      skippedIneligibleSessionCount: 0,
      skippedIneligibleAgentCount: 0,
      ineligibleAgentIds: new Set(),
      skippedIneligibleItems: [],
      abortedByAccountChange: true,
    });

    // Step 1: evaluate unsynced custom agents
    for (const agentId of candidateAgentIds) {
      if (!(await maybeYield())) return emptyAbort();
      const isAnonymousAgent = snapshot.agentRecords.get(agentId)?.ownerKind === AgentOwnerKind.Anonymous;
      if (isAnonymousAgent && !options.claimSupported) {
        deferredAgentIds.push(agentId);
        continue;
      }
      const attempt = evaluateAgentUnit(agentId, undefined, options.scopedSessionIds);
      if (attempt.ok) {
        units.push(attempt.unit);
        for (const id of attempt.unit.associatedSessionIds) {
          coveredSessionIds.add(id);
          plannedSessionIds.add(id);
        }
      } else {
        const error = attempt.error;
        if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
          const busyReason = error.busyReason ?? OwnershipBatchBusyReason.Running;
          const direct = this.listVisibleUnownedSessionsFromSnapshot(snapshot, owner, { agentId });
          if (!direct.length) {
            recordBusyAgent(agentId, busyReason, error.blockingSessionId, error.busySource);
          } else {
            busyDeferredAgents.push({
              agentId,
              reason: busyReason,
              blockingSessionId: error.blockingSessionId,
              busySource: error.busySource,
              directIds: direct.map(row => row.id),
            });
          }
        } else if (
          options.allowCrossAgentElevation
          && error instanceof OwnershipAssociationError
          && error.blockReason === OwnershipAssociationBlockReason.ExternalAnonymousRoot
        ) {
          step3DeferredAgents.push({ agentId, kind: DeferredAgentReason.ExternalRoot, initialError: error });
        } else if (
          error instanceof OwnershipAssociationError
          && error.blockReason
          && PARTIAL_SESSION_FALLBACK_REASONS.has(error.blockReason)
        ) {
          step3DeferredAgents.push({ agentId, kind: DeferredAgentReason.PartialSession, initialError: error });
        } else {
          const reason = error instanceof OwnershipAssociationError
            ? classifyAssociationBlockReason(error.blockReason)
            : OwnershipBatchIneligibleReason.IncompleteHistory;
          recordIneligibleAgent(agentId, reason);
        }
      }
    }

    // Step 2: evaluate remaining unowned sessions as independent task-tree components
    for (const row of candidateSessions) {
      if (!(await maybeYield())) return emptyAbort();
      if (coveredSessionIds.has(row.id)) continue;
      let resolved: ResolvedComponent;
      try {
        resolved = resolveOwnershipComponent(
          this.remote,
          this.agents,
          snapshot.graph,
          { kind: OwnershipTargetKind.Task, id: row.id },
          owner,
          { snapshot, suppressWarn: true },
        );
      } catch (error) {
        coveredSessionIds.add(row.id);
        if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
          recordBusySession(
            row.id,
            error.busyReason ?? OwnershipBatchBusyReason.Running,
            row,
            error.blockingSessionId,
            error.busySource,
          );
        } else {
          const reason = error instanceof OwnershipAssociationError
            ? classifyAssociationBlockReason(error.blockReason)
            : OwnershipBatchIneligibleReason.IncompleteHistory;
          recordIneligibleSession(row, reason);
        }
        continue;
      }

      const associated = resolved.associated.filter(session => !coveredSessionIds.has(session.id));
      for (const session of resolved.sessions) coveredSessionIds.add(session.id);
      if (!associated.length) continue;

      try {
        assertOwnershipResourcesIdle(
          this.remote,
          OwnershipTargetKind.Task,
          resolved.agentId,
          resolved.resources,
          isBusy,
          snapshot,
        );
        if (this.deps.gate.isBusy(resolved.resources)) {
          throw new OwnershipAssociationError(
            OwnershipErrorCode.ResourceBusy,
            undefined,
            OwnershipBatchBusyReason.Running,
            undefined,
            OwnershipBusySource.OperationGate,
          );
        }
      } catch (error) {
        if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
          const busyReason = error.busyReason ?? OwnershipBatchBusyReason.Running;
          for (const session of associated) {
            recordBusySession(session.id, busyReason, session, error.blockingSessionId, error.busySource);
          }
        } else {
          const reason = error instanceof OwnershipAssociationError
            ? classifyAssociationBlockReason(error.blockReason)
            : OwnershipBatchIneligibleReason.IncompleteHistory;
          for (const session of associated) {
            recordIneligibleSession(session, reason);
          }
        }
        continue;
      }

      // The preview's selectable ID must also resolve in Selected scope, which filters out synced roots.
      const targetSession = associated.find(session => session.id === resolved.rootId) ?? row;
      const subtaskCount = associated.filter(session => resolved.children.has(session.id)).length;
      const associatedIds = associated.map(session => session.id);
      for (const id of associatedIds) plannedSessionIds.add(id);
      units.push({
        kind: OwnershipTargetKind.Task,
        targetId: targetSession.id,
        agentId: targetSession.agent_id || AgentId.Main,
        rootId: resolved.rootId,
        resources: resolved.resources,
        associatedSessionIds: associatedIds,
        retainedSessionIds: resolved.retained.map(session => session.id),
        subtaskCount,
        rootTitle: targetSession.title,
        rootUpdatedAt: associated.reduce((max, s) => Math.max(max, s.updated_at), targetSession.updated_at),
      });
    }

    // Step 3: retry custom agents deferred due to ExternalAnonymousRoot or per-session defects in fixpoint layers
    for (const entry of busyDeferredAgents) {
      if (!entry.directIds.some(id => skippedBusyIds.has(id))) {
        recordBusyAgent(entry.agentId, entry.reason, entry.blockingSessionId, entry.busySource);
      }
    }
    let pendingDeferred = step3DeferredAgents;
    let depLayer = 1;
    while (pendingDeferred.length > 0) {
      const nextDeferred: DeferredAgentEntry[] = [];
      let progressed = false;
      const roundPlannedSessions: string[] = [];
      for (const entry of pendingDeferred) {
        if (!(await maybeYield())) return emptyAbort();
        let attempt = entry.kind === DeferredAgentReason.ExternalRoot
          ? evaluateAgentUnit(entry.agentId, plannedSessionIds, options.scopedSessionIds, depLayer)
          : null;
        if (!attempt || (
          !attempt.ok
          && attempt.error instanceof OwnershipAssociationError
          && attempt.error.blockReason
          && PARTIAL_SESSION_FALLBACK_REASONS.has(attempt.error.blockReason)
        )) {
          const directIds = snapshot.directSessionIdsByAgent.get(entry.agentId) ?? [];
          const hasPlannedDirectSession = directIds.some(id => plannedSessionIds.has(id));
          const requiresPlannedSession = Boolean(options.requirePlannedSessionAgentIds?.has(entry.agentId));
          if (!requiresPlannedSession || hasPlannedDirectSession) {
            attempt = evaluateAgentUnit(entry.agentId, plannedSessionIds, EMPTY_SESSION_SET, depLayer);
          } else if (!attempt) {
            attempt = { ok: false, error: entry.initialError };
          }
        }
        if (attempt.ok) {
          units.push(attempt.unit);
          for (const id of attempt.unit.associatedSessionIds) {
            coveredSessionIds.add(id);
            roundPlannedSessions.push(id);
          }
          progressed = true;
        } else {
          nextDeferred.push({ ...entry, initialError: attempt.error });
        }
      }
      for (const id of roundPlannedSessions) plannedSessionIds.add(id);
      if (!progressed) {
        for (const entry of nextDeferred) {
          const error = entry.initialError;
          if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
            recordBusyAgent(
              entry.agentId,
              error.busyReason ?? OwnershipBatchBusyReason.Running,
              error.blockingSessionId,
              error.busySource,
            );
          } else {
            const reason = error instanceof OwnershipAssociationError
              ? classifyAssociationBlockReason(error.blockReason)
              : OwnershipBatchIneligibleReason.CrossAgentDependency;
            recordIneligibleAgent(entry.agentId, reason);
          }
        }
        break;
      }
      pendingDeferred = nextDeferred;
      depLayer += 1;
    }

    const skippedBusyItems = [...skippedBusyItemMap.values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    );
    skippedIneligibleItems.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));

    return {
      units,
      deferredAgentIds,
      skippedBusyIds,
      skippedBusyItems,
      busyReasonCounts,
      busySourceCounts,
      skippedIneligibleSessionCount,
      skippedIneligibleAgentCount,
      ineligibleAgentIds,
      skippedIneligibleItems,
      abortedByAccountChange: false,
    };
  }

  private listVisibleUnownedSessionsFromSnapshot(
    snapshot: OwnershipEvaluationSnapshot,
    actor: RemoteOwner,
    filter: { agentId?: string },
  ): CandidateSessionRow[] {
    const ids = filter.agentId !== undefined
      ? (snapshot.directSessionIdsByAgent.get(filter.agentId) ?? [])
      : [...snapshot.sessionsById.keys()];
    const rows: CandidateSessionRow[] = [];
    for (const id of ids) {
      const row = snapshot.sessionsById.get(id);
      if (!row) continue;
      const ownership = snapshot.ownershipBySession.get(id) ?? null;
      const isUnowned = !ownership || (
        ownership.ownership_status === 'confirmed'
        && ownership.owner_user_id === actor.userId
        && ownership.owner_scope_key === actor.scopeKey
        && !snapshot.syncedSessionIds.has(id)
      );
      if (!isUnowned) continue;
      const normalizedAgent = row.agent_id && row.agent_id.trim().length > 0 ? row.agent_id.trim() : AgentId.Main;
      if (normalizedAgent !== AgentId.Main && !canViewAgentInSnapshot(snapshot, normalizedAgent, actor)) continue;
      rows.push({
        id: row.id,
        title: row.title,
        agent_id: row.agent_id,
        updated_at: row.updated_at,
      });
    }
    rows.sort((a, b) => b.updated_at - a.updated_at || a.id.localeCompare(b.id));
    return rows;
  }

  async getLegacySummary(): Promise<LegacyOwnershipSummary> {
    const actor = this.deps.actor();
    const account = this.account(actor);
    const isEnterpriseScope = this.isEnterprise(actor);
    const unowned = this.listVisibleUnownedSessions(actor.owner);
    const now = this.now();
    const cutoff7d = now - RECENT_7_DAYS_MS;
    const cutoff30d = now - RECENT_30_DAYS_MS;
    let recent7DaysSessionCount = 0;
    let recent30DaysSessionCount = 0;
    for (const row of unowned) {
      if (row.updated_at >= cutoff7d) recent7DaysSessionCount += 1;
      if (row.updated_at >= cutoff30d) recent30DaysSessionCount += 1;
    }
    const candidateAgentIds = this.listUnsyncedCustomAgentIds(actor.owner);
    const unassociatedAgentCount = candidateAgentIds.length;

    let syncableSessionCount = unowned.length;
    let syncableAgentCount = unassociatedAgentCount;
    let syncableLocalOnlyOwnedAgentCount = 0;
    let syncableAnonymousAgentCount = actor.owner ? 0 : unassociatedAgentCount;
    let ineligibleSessionCount = 0;
    let ineligibleAgentCount = 0;
    let localOnlyOwnedSessionCount = 0;
    let localOnlyOwnedAgentCount = 0;

    if (actor.owner && (unowned.length > 0 || unassociatedAgentCount > 0)) {
      const snapshot = this.createEvaluationSnapshot();
      for (const row of unowned) {
        const record = snapshot.ownershipBySession.get(row.id);
        if (
          record
          && record.ownership_status === 'confirmed'
          && record.owner_user_id === actor.owner.userId
          && record.owner_scope_key === actor.owner.scopeKey
          && !snapshot.syncedSessionIds.has(row.id)
        ) {
          localOnlyOwnedSessionCount += 1;
        }
      }
      for (const agentId of candidateAgentIds) {
        if (isLocalOnlyOwnedAgentInSnapshot(snapshot, agentId, actor.owner)) {
          localOnlyOwnedAgentCount += 1;
        }
      }
      const evaluated = await this.evaluateCandidatesAsync(
        actor.owner,
        actor.generation,
        snapshot,
        candidateAgentIds,
        unowned,
        {
          allowCrossAgentElevation: true,
          claimSupported: this.deps.isOwnershipClaimSupported?.() ?? true,
          collectDetails: false,
        },
      );
      if (evaluated.abortedByAccountChange) {
        fail(OwnershipErrorCode.AccountChanged);
      }
      const latestActor = this.deps.actor();
      if (latestActor.generation !== actor.generation || !sameOwner(latestActor.owner, actor.owner)) {
        fail(OwnershipErrorCode.AccountChanged);
      }
      ineligibleSessionCount = evaluated.skippedIneligibleSessionCount;
      ineligibleAgentCount = evaluated.skippedIneligibleAgentCount;
      syncableSessionCount = Math.max(0, unowned.length - ineligibleSessionCount);
      syncableAgentCount = Math.max(0, unassociatedAgentCount - ineligibleAgentCount);
      for (const agentId of candidateAgentIds) {
        if (evaluated.ineligibleAgentIds.has(agentId)) continue;
        if (isLocalOnlyOwnedAgentInSnapshot(snapshot, agentId, actor.owner)) {
          syncableLocalOnlyOwnedAgentCount += 1;
        } else if (snapshot.agentRecords.get(agentId)?.ownerKind === AgentOwnerKind.Anonymous) {
          syncableAnonymousAgentCount += 1;
        }
      }
    }

    const decision = account ? this.readPromptDecision(account.partition) : null;
    const cloudSyncEnabled = this.deps.isCloudSyncEnabled?.() ?? false;
    const shouldPrompt = Boolean(
      account
      && cloudSyncEnabled
      && decision === null
      && (syncableSessionCount > 0 || syncableAgentCount > 0),
    );
    return {
      account,
      accountGeneration: actor.generation,
      isEnterpriseScope,
      unassociatedSessionCount: unowned.length,
      recent7DaysSessionCount,
      recent30DaysSessionCount,
      unassociatedAgentCount,
      syncableSessionCount,
      syncableAgentCount,
      syncableLocalOnlyOwnedAgentCount,
      syncableAnonymousAgentCount,
      ineligibleSessionCount,
      ineligibleAgentCount,
      localOnlyOwnedSessionCount,
      localOnlyOwnedAgentCount,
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

  async previewBatch(request: OwnershipBatchPreviewRequest): Promise<OwnershipBatchPreview> {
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
      skippedIneligibleSessionCount: 0,
      skippedIneligibleAgentCount: 0,
      skippedBusyItems: [],
      skippedIneligibleItems: [],
    };
    if (!actor.owner) return { ...base, reason: OwnershipErrorCode.AuthRequired };

    const owner = actor.owner;
    const snapshot = this.createEvaluationSnapshot();
    const includeAnonymousAgents = request.includeAnonymousAgents ?? !isEnterpriseScope;

    let candidateAgentIds: string[] = [];
    let candidateSessions: CandidateSessionRow[] = [];
    let scopedSessionIds: ReadonlySet<string> | undefined;
    let requirePlannedSessionAgentIds: ReadonlySet<string> | undefined;

    const deriveUnsyncedCustomAgentIds = (sessions: CandidateSessionRow[]): string[] => {
      const ids = new Set<string>();
      for (const row of sessions) {
        const normalized = row.agent_id && row.agent_id.trim().length > 0 ? row.agent_id.trim() : AgentId.Main;
        if (normalized === AgentId.Main) continue;
        const record = snapshot.agentRecords.get(normalized);
        if (!record || record.deletedAt !== null) continue;
        if (
          (record.ownerKind === AgentOwnerKind.Anonymous
            || isLocalOnlyOwnedAgentInSnapshot(snapshot, normalized, owner))
          && canViewAgentInSnapshot(snapshot, normalized, owner)
        ) {
          ids.add(normalized);
        }
      }
      return [...ids].sort();
    };

    if (request.scope === OwnershipBatchScope.AllLegacy) {
      candidateAgentIds = this.listUnsyncedCustomAgentIds(owner);
      candidateSessions = this.listVisibleUnownedSessions(owner);
    } else if (request.scope === OwnershipBatchScope.AgentsOnly) {
      candidateSessions = [];
      scopedSessionIds = EMPTY_SESSION_SET;
      candidateAgentIds = includeAnonymousAgents
        ? this.listUnsyncedCustomAgentIds(owner)
        : this.listLocalOnlyOwnedCustomAgentIds(owner);
    } else if (
      request.scope === OwnershipBatchScope.Recent7Days
      || request.scope === OwnershipBatchScope.Recent30Days
    ) {
      const windowMs = request.scope === OwnershipBatchScope.Recent7Days ? RECENT_7_DAYS_MS : RECENT_30_DAYS_MS;
      candidateSessions = this.listVisibleUnownedSessions(owner, { minUpdatedAt: this.now() - windowMs });
      scopedSessionIds = new Set(candidateSessions.map(item => item.id));
      if (includeAnonymousAgents) {
        candidateAgentIds = this.listUnsyncedCustomAgentIds(owner);
      } else {
        const localOnlyOwned = this.listLocalOnlyOwnedCustomAgentIds(owner);
        const localOnlyOwnedSet = new Set(localOnlyOwned);
        const windowAgents = deriveUnsyncedCustomAgentIds(candidateSessions);
        candidateAgentIds = [...new Set([...localOnlyOwned, ...windowAgents])].sort();
        const windowOnlyAnonymous = windowAgents.filter(id => !localOnlyOwnedSet.has(id));
        if (windowOnlyAnonymous.length > 0) {
          requirePlannedSessionAgentIds = new Set(windowOnlyAnonymous);
        }
      }
    } else if (request.scope === OwnershipBatchScope.AgentTasks) {
      const targetAgentId = request.agentId?.trim();
      if (!targetAgentId || !canViewAgentInSnapshot(snapshot, targetAgentId, owner)) {
        return { ...base, reason: OwnershipErrorCode.NotAvailable };
      }
      if (
        targetAgentId !== AgentId.Main
        && (snapshot.agentRecords.get(targetAgentId)?.ownerKind === AgentOwnerKind.Anonymous
          || isLocalOnlyOwnedAgentInSnapshot(snapshot, targetAgentId, owner))
      ) {
        candidateAgentIds = [targetAgentId];
      }
      candidateSessions = this.listVisibleUnownedSessions(owner, { agentId: targetAgentId });
    } else {
      const hasExplicitSessionIds = Array.isArray(request.sessionIds);
      const hasExplicitAgentIds = Array.isArray(request.agentIds);
      const requestedSessionIds = hasExplicitSessionIds
        ? [...new Set(request.sessionIds!.filter(id => typeof id === 'string' && id.trim().length > 0))]
        : [];
      const requestedAgentIds = hasExplicitAgentIds
        ? [...new Set(request.agentIds!.filter(id => typeof id === 'string' && id.trim().length > 0 && id !== AgentId.Main))]
        : [];
      candidateSessions = requestedSessionIds.length
        ? this.listVisibleUnownedSessions(owner, { sessionIds: requestedSessionIds })
        : [];
      if (hasExplicitSessionIds) {
        scopedSessionIds = new Set(candidateSessions.map(item => item.id));
        if (hasExplicitAgentIds) {
          candidateAgentIds = requestedAgentIds.filter(id =>
            (snapshot.agentRecords.get(id)?.ownerKind === AgentOwnerKind.Anonymous
              || isLocalOnlyOwnedAgentInSnapshot(snapshot, id, owner))
            && canViewAgentInSnapshot(snapshot, id, owner),
          );
        } else {
          candidateAgentIds = deriveUnsyncedCustomAgentIds(candidateSessions);
          requirePlannedSessionAgentIds = new Set(candidateAgentIds);
        }
      } else {
        candidateAgentIds = requestedAgentIds.filter(id =>
          (snapshot.agentRecords.get(id)?.ownerKind === AgentOwnerKind.Anonymous
            || isLocalOnlyOwnedAgentInSnapshot(snapshot, id, owner))
          && canViewAgentInSnapshot(snapshot, id, owner),
        );
        const seenSessionIds = new Set(candidateSessions.map(item => item.id));
        for (const agentId of candidateAgentIds) {
          const direct = this.listVisibleUnownedSessionsFromSnapshot(snapshot, owner, { agentId });
          for (const row of direct) {
            if (!seenSessionIds.has(row.id)) {
              seenSessionIds.add(row.id);
              candidateSessions.push(row);
            }
          }
        }
      }
    }

    const hasAnonymousCandidateAgent = candidateAgentIds.some(
      agentId => snapshot.agentRecords.get(agentId)?.ownerKind === AgentOwnerKind.Anonymous,
    );
    let claimSupported = this.deps.isOwnershipClaimSupported?.() ?? true;
    if (hasAnonymousCandidateAgent && this.deps.probeOwnershipClaimSupported) {
      try {
        claimSupported = await this.deps.probeOwnershipClaimSupported();
      } catch {
        claimSupported = this.deps.isOwnershipClaimSupported?.() ?? true;
      }
      const latestActor = this.deps.actor();
      if (latestActor.generation !== actor.generation || !sameOwner(latestActor.owner, owner)) {
        return { ...base, reason: OwnershipErrorCode.AccountChanged };
      }
    }

    const evaluated = await this.evaluateCandidatesAsync(
      owner,
      actor.generation,
      snapshot,
      candidateAgentIds,
      candidateSessions,
      {
        allowCrossAgentElevation: request.scope !== OwnershipBatchScope.AgentTasks,
        claimSupported,
        collectDetails: true,
        scopedSessionIds,
        requirePlannedSessionAgentIds,
      },
    );
    if (evaluated.abortedByAccountChange) {
      return { ...base, reason: OwnershipErrorCode.AccountChanged };
    }

    const {
      units,
      deferredAgentIds,
      skippedBusyIds,
      skippedBusyItems,
      skippedIneligibleSessionCount,
      skippedIneligibleAgentCount,
      skippedIneligibleItems,
    } = evaluated;
    const skippedIneligibleCount = skippedIneligibleSessionCount + skippedIneligibleAgentCount;

    // Sort regular units hottest-first; dependent cross-agent units come in strict dependency layers
    units.sort((a, b) => {
      const depA = a.externalDepLayer ?? 0;
      const depB = b.externalDepLayer ?? 0;
      if (depA !== depB) return depA - depB;
      return b.rootUpdatedAt - a.rootUpdatedAt || a.targetId.localeCompare(b.targetId);
    });

    let eligibleSessionCount = 0;
    let eligibleSubtaskCount = 0;
    let eligibleAgentCount = 0;
    for (const unit of units) {
      if (unit.kind === OwnershipTargetKind.Agent) eligibleAgentCount += 1;
      eligibleSessionCount += unit.associatedSessionIds.length;
      eligibleSubtaskCount += unit.subtaskCount;
    }

    const groups = request.includeItems !== false
      ? this.buildPreviewGroups(units, deferredAgentIds, snapshot)
      : undefined;

    const defaultSource = this.remote.publicationOrigins.captureSource(owner);
    const fingerprint = {
      scope: request.scope,
      includeAnonymousAgents,
      owner,
      units: units.map(unit => ({
        kind: unit.kind,
        targetId: unit.targetId,
        sessions: unit.associatedSessionIds,
        sources: unit.associatedSessionIds.map(id =>
          snapshot.sessionPublicationOrigins.get(id) ?? defaultSource,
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
      skippedIneligibleSessionCount,
      skippedIneligibleAgentCount,
      skippedBusyItems,
      skippedIneligibleItems,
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
        createdAt: this.now(),
        preview,
        owner: { ...owner },
        units,
        deferredAgentIds,
        initialSkippedBusyIds: [...skippedBusyIds].sort(),
        initialSkippedIneligibleCount: skippedIneligibleCount,
      });
    }

    if (skippedBusyIds.size > 0) {
      try {
        console.info('[OwnershipBatch] Preview skipped busy items', {
          scope: request.scope,
          eligible: hasEligibleWork,
          skippedBusyCount: skippedBusyIds.size,
          reasons: evaluated.busyReasonCounts,
          sources: evaluated.busySourceCounts,
        });
      } catch {
        /* Optional diagnostics cannot affect preview evaluation. */
      }
    }

    return preview;
  }

  private buildPreviewGroups(
    units: BatchUnit[],
    deferredAgentIds: string[],
    snapshot: OwnershipEvaluationSnapshot,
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
      const record = snapshot.agentRecords.get(agentId);
      const group: OwnershipBatchPreviewAgentGroup = {
        agentId,
        agentName: snapshot.agentNames.get(agentId) || agentId,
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
        const unitSessionSet = new Set(unit.associatedSessionIds);
        const childCountByRoot = new Map<string, number>();
        const rootSessionIds: string[] = [];

        for (const sessionId of unit.associatedSessionIds) {
          const parents = snapshot.graph.parents.get(sessionId);
          const hasParentInUnit = Boolean(parents && [...parents].some(parentId => unitSessionSet.has(parentId)));
          if (hasParentInUnit) {
            let cursor: string | undefined = sessionId;
            const visited = new Set<string>();
            while (cursor && !visited.has(cursor)) {
              visited.add(cursor);
              const nextParent = snapshot.graph.parents.get(cursor)?.values().next().value;
              if (!nextParent || !unitSessionSet.has(nextParent)) break;
              cursor = nextParent;
            }
            if (cursor && cursor !== sessionId) {
              childCountByRoot.set(cursor, (childCountByRoot.get(cursor) ?? 0) + 1);
            }
            continue;
          }
          rootSessionIds.push(sessionId);
        }

        for (const sessionId of rootSessionIds) {
          if (itemCount >= MAX_PREVIEW_ITEMS) continue;
          const row = snapshot.sessionsById.get(sessionId);
          if (!row) continue;
          group.tasks.push({
            id: row.id,
            title: row.title,
            agentId: unit.agentId,
            agentName: group.agentName,
            updatedAt: row.updated_at,
            subtaskCount: childCountByRoot.get(sessionId) ?? 0,
          });
          itemCount += 1;
        }
      } else {
        const group = ensureGroup(unit.agentId, false);
        group.taskCount += unit.associatedSessionIds.length;
        if (itemCount < MAX_PREVIEW_ITEMS) {
          const item: OwnershipBatchPreviewItem = {
            id: unit.targetId,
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
      const latestA = Math.max(
        a.tasks[0]?.updatedAt ?? 0,
        a.willAssociateAgent ? (snapshot.agentRecords.get(a.agentId)?.updatedAt ?? 0) : 0,
      );
      const latestB = Math.max(
        b.tasks[0]?.updatedAt ?? 0,
        b.willAssociateAgent ? (snapshot.agentRecords.get(b.agentId)?.updatedAt ?? 0) : 0,
      );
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
    let currentDepLayer = 0;

    for (const unit of units) {
      const size = Math.max(1, unit.associatedSessionIds.length);
      const depLayer = unit.externalDepLayer ?? 0;
      if (
        current.length > 0
        && (currentSessions + size > BATCH_CHUNK_SESSION_LIMIT || depLayer !== currentDepLayer)
      ) {
        chunks.push(current);
        current = [];
        currentSessions = 0;
      }
      current.push(unit);
      currentSessions += size;
      currentDepLayer = depLayer;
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
    let runtimeSkippedIneligibleCount = 0;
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
      ): { sessionIds: string[]; agentIds: string[] } => {
        const chunkCommittedSessions: string[] = [];
        const chunkCommittedAgents: string[] = [];
        if (unitsToCommit.length === 0) {
          syncReceiptFields(OwnershipBatchStatus.InProgress);
          this.receipts.updateBatch(receipt);
          return { sessionIds: chunkCommittedSessions, agentIds: chunkCommittedAgents };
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
              const agentRecord = this.agents.get(unit.agentId);
              wasAnonymousAgent = agentRecord?.ownerKind === AgentOwnerKind.Anonymous;
              if (wasAnonymousAgent) {
                agentVersion = this.agents.associateHistorical(unit.agentId, owner, now);
              } else if (this.agents.isLocalOnlyOwned(unit.agentId, owner)) {
                agentVersion = this.agents.enableCloudSyncForOwned(unit.agentId, owner, now);
              } else if (
                unit.originallyLocalOnlyOwned
                && agentRecord
                && agentRecord.deletedAt === null
                && agentRecord.ownerKind === AgentOwnerKind.Owned
                && sameOwner(agentRecord.owner, owner)
                && agentRecord.cloudSyncEnabled
                && agentRecord.updatedAt >= plan.createdAt
              ) {
                // Already auto-restored by the enable-cloud-sync transition immediately before commitBatch.
                committedAgentIds.push(unit.agentId);
              }
              if (agentVersion) {
                committedAgentIds.push(unit.agentId);
                chunkCommittedAgents.push(unit.agentId);
              }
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
        return { sessionIds: chunkCommittedSessions, agentIds: chunkCommittedAgents };
      };

      for (let index = 0; index < chunks.length; index++) {
        if (!isStillCurrent()) {
          abortedByAccountChange = true;
          break;
        }
        const chunk = chunks[index];
        const snapshot = this.createEvaluationSnapshot();
        const readyUnits: Array<{ unit: BatchUnit; resolved: ResolvedComponent }> = [];

        const markUnitSkippedBusy = (unit: BatchUnit): void => {
          if (unit.associatedSessionIds.length > 0) {
            for (const id of unit.associatedSessionIds) skippedBusyIds.add(id);
          } else if (unit.kind === OwnershipTargetKind.Agent) {
            skippedBusyIds.add(`agent:${unit.agentId}`);
          }
        };

        for (const unit of chunk) {
          let resolved: ResolvedComponent;
          try {
            resolved = resolveOwnershipComponent(
              this.remote,
              this.agents,
              snapshot.graph,
              { kind: unit.kind, id: unit.targetId },
              owner,
              {
                snapshot,
                allowOwnedTask: unit.kind === OwnershipTargetKind.Task,
                ...(unit.scopedSessionIds ? { scopedSessionIds: unit.scopedSessionIds } : {}),
                ...(unit.originallyLocalOnlyOwned ? { allowSyncedOwnedAgent: true } : {}),
              },
            );
            if (unit.kind === OwnershipTargetKind.Task) {
              // A concurrent same-owner claim can shrink the work, but never expand the confirmed selection.
              const planned = new Set(unit.associatedSessionIds);
              if (resolved.rootId !== unit.rootId
                || resolved.associated.some(session => !planned.has(session.id))
                || unit.associatedSessionIds.some(id => !resolved.references.has(id) || snapshot.cloudSyncExcludedSessionIds.has(id))) {
                fail(OwnershipErrorCode.PlanChanged);
              }
              if (resolved.associated.length === 0) {
                processedSessions += unit.associatedSessionIds.length;
                continue;
              }
            }
          } catch (error) {
            processedSessions += unit.associatedSessionIds.length;
            if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
              markUnitSkippedBusy(unit);
            } else {
              const skippedCount = Math.max(1, unit.associatedSessionIds.length);
              skippedIneligibleCount += skippedCount;
              runtimeSkippedIneligibleCount += skippedCount;
            }
            continue;
          }

          try {
            const exemptSessionIds = unit.kind === OwnershipTargetKind.Agent
              ? nonAssociatedAgentSessionIds(resolved)
              : undefined;
            assertOwnershipResourcesIdle(
              this.remote,
              unit.kind,
              resolved.agentId,
              resolved.resources,
              this.deps.isBusy,
              snapshot,
              exemptSessionIds,
            );
          } catch (error) {
            processedSessions += unit.associatedSessionIds.length;
            if (error instanceof OwnershipAssociationError && error.code === OwnershipErrorCode.ResourceBusy) {
              markUnitSkippedBusy(unit);
            } else {
              const skippedCount = Math.max(1, unit.associatedSessionIds.length);
              skippedIneligibleCount += skippedCount;
              runtimeSkippedIneligibleCount += skippedCount;
            }
            continue;
          }

          readyUnits.push({ unit, resolved });
        }

        const chunkCommittedSessions: string[] = [];
        const chunkCommittedAgents: string[] = [];
        if (readyUnits.length > 0) {
          const combinedResources: OwnershipResources = {
            agentIds: sortedIds(readyUnits.flatMap(item => item.resolved.resources.agentIds)),
            sessionIds: sortedIds(readyUnits.flatMap(item => item.resolved.resources.sessionIds)),
          };
          const chunkRelease = this.deps.gate.tryAcquire(combinedResources);
          if (chunkRelease) {
            try {
              const committed = commitResolvedUnits(readyUnits);
              chunkCommittedSessions.push(...committed.sessionIds);
              chunkCommittedAgents.push(...committed.agentIds);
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
                markUnitSkippedBusy(entry.unit);
                continue;
              }
              try {
                const committed = commitResolvedUnits([entry]);
                chunkCommittedSessions.push(...committed.sessionIds);
                chunkCommittedAgents.push(...committed.agentIds);
              } finally {
                unitRelease();
              }
            }
          }
        } else {
          commitResolvedUnits([]);
        }

        if (chunkCommittedSessions.length > 0 || chunkCommittedAgents.length > 0) {
          this.agents.flushChanges();
        }
        if (chunkCommittedSessions.length > 0) {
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
        : (skippedBusyIds.size > 0 || runtimeSkippedIneligibleCount > 0 || plan.deferredAgentIds.length > 0)
          ? OwnershipBatchStatus.Partial
          : OwnershipBatchStatus.Completed;
      syncReceiptFields(finalStatus);
      this.receipts.updateBatch(receipt);
      this.plans.delete(input.planId);

      if (!abortedByAccountChange) {
        const remainingUnowned = this.listVisibleUnownedSessions(owner).length;
        const remainingAgents = this.listUnsyncedCustomAgentIds(owner).length;
        if (plan.preview.scope === OwnershipBatchScope.AllLegacy
          || plan.preview.scope === OwnershipBatchScope.Recent7Days
          || plan.preview.scope === OwnershipBatchScope.Recent30Days
          || (remainingUnowned === 0 && remainingAgents === 0)) {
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
