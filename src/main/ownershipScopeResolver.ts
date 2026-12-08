import { AgentId, AgentOwnerKind } from '../shared/agent/constants';
import {
  OwnershipBatchBusyReason,
  OwnershipBatchIneligibleReason,
  OwnershipErrorCode,
  OwnershipTargetKind,
} from '../shared/ownership/constants';
import type { OwnershipResources, OwnershipTarget } from '../shared/ownership/types';
import { type RemoteOwner, RemoteRunStatus } from '../shared/remote/constants';
import type { AgentOwnershipRecord, AgentOwnerStore } from './agentOwnership';
import type { RemoteStore, SessionOwnershipRecord } from './remote/remoteStore';

/** Internal diagnostics only. Never attach account, task, Agent or execution identifiers. */
export const OwnershipAssociationBlockReason = {
  TargetNotAnonymous: 'target_not_anonymous',
  TaskAlreadyOwned: 'task_already_owned',
  MissingTask: 'missing_task',
  ForeignOwnership: 'foreign_ownership',
  UnconfirmedOwnership: 'unconfirmed_ownership',
  OrphanSync: 'orphan_sync',
  AgentUnavailable: 'agent_unavailable',
  MultipleParents: 'multiple_parents',
  ParentMismatch: 'parent_mismatch',
  RelationshipCycle: 'relationship_cycle',
  ExternalAnonymousRoot: 'external_anonymous_root',
  ExecutionAgentUnavailable: 'execution_agent_unavailable',
} as const;
export type AssociationBlockReason =
  typeof OwnershipAssociationBlockReason[keyof typeof OwnershipAssociationBlockReason];

export function classifyAssociationBlockReason(
  reason?: AssociationBlockReason,
): OwnershipBatchIneligibleReason {
  if (
    reason === OwnershipAssociationBlockReason.ForeignOwnership
    || reason === OwnershipAssociationBlockReason.UnconfirmedOwnership
  ) {
    return OwnershipBatchIneligibleReason.ForeignOwnership;
  }
  if (
    reason === OwnershipAssociationBlockReason.AgentUnavailable
    || reason === OwnershipAssociationBlockReason.ExecutionAgentUnavailable
  ) {
    return OwnershipBatchIneligibleReason.AgentUnavailable;
  }
  if (reason === OwnershipAssociationBlockReason.ExternalAnonymousRoot) {
    return OwnershipBatchIneligibleReason.CrossAgentDependency;
  }
  return OwnershipBatchIneligibleReason.IncompleteHistory;
}

export class OwnershipAssociationError extends Error {
  constructor(
    readonly code: OwnershipErrorCode,
    readonly blockReason?: AssociationBlockReason,
    readonly busyReason?: OwnershipBatchBusyReason,
  ) {
    super(code);
    this.name = 'OwnershipAssociationError';
  }
}

export interface OwnershipSessionRow {
  id: string;
  title: string;
  agent_id: string | null;
  parent_session_id: string | null;
  status: string;
  created_at: number;
  updated_at: number;
}

export interface OwnershipRunRow {
  id: string;
  parent_session_id: string;
  child_cowork_session_id: string | null;
  agent_id: string | null;
  status: string;
  session_key: string | null;
}

export interface SubagentGraph {
  runs: OwnershipRunRow[];
  parents: Map<string, Set<string>>;
  descendants: Map<string, Set<string>>;
  runsByParent: Map<string, OwnershipRunRow[]>;
  runsByChild: Map<string, OwnershipRunRow[]>;
  runsByAgent: Map<string, OwnershipRunRow[]>;
  children: Set<string>;
}

export interface SessionPublicationOriginRow {
  route: string | null;
  data_space_id: string | null;
  owner_user_id: string | null;
  owner_scope_key: string | null;
}

export interface OwnershipEvaluationSnapshot {
  graph: SubagentGraph;
  sessionsById: Map<string, OwnershipSessionRow>;
  directSessionIdsByAgent: Map<string, string[]>;
  rawSessionIdsByAgent: Map<string, string[]>;
  runningSessionIds: Set<string>;
  ownershipBySession: Map<string, SessionOwnershipRecord>;
  syncedSessionIds: Set<string>;
  agentRecords: Map<string, AgentOwnershipRecord>;
  agentNames: Map<string, string>;
  delegationSourcesByTargetAgent: Map<string, Set<string>>;
  corruptSubagentAllowlist: boolean;
  pendingApprovalSessionIds: Set<string>;
  busyRunReasonBySession: Map<string, OwnershipBatchBusyReason>;
  corruptRunSessionIds: Set<string>;
  busyInboxSessionIds: Set<string>;
  busyInboxAgentIds: Set<string>;
  sessionPublicationOrigins: Map<string, SessionPublicationOriginRow>;
  busyReasonByRawAgent: Map<string, OwnershipBatchBusyReason>;
  corruptRunRawAgents: Set<string>;
}

export interface ResolvedComponent {
  target: OwnershipTarget;
  rootId: string;
  agentId: string;
  resources: OwnershipResources;
  sessions: OwnershipSessionRow[];
  associated: OwnershipSessionRow[];
  retained: OwnershipSessionRow[];
  references: Map<string, OwnershipSessionRow>;
  relevantRuns: OwnershipRunRow[];
  children: Set<string>;
}

const terminalRuns = new Set<string>([
  RemoteRunStatus.Succeeded,
  RemoteRunStatus.Failed,
  RemoteRunStatus.Cancelled,
  RemoteRunStatus.Interrupted,
]);
const validRunStatuses = new Set<string>([
  'starting',
  'running',
  'waiting_approval',
  'waiting_local',
  'cancelling',
  'reconciling',
  ...terminalRuns,
]);
const waitingApprovalRunStatuses = new Set<string>([
  RemoteRunStatus.WaitingApproval,
  RemoteRunStatus.WaitingLocal,
]);
const SubagentTerminalStatus = { Done: 'done', Error: 'error' } as const;
const completeSubagentRuns = new Set<string>(Object.values(SubagentTerminalStatus));
const completeInbox = new Set(['applied', 'rejected']);
const completeCommands = new Set(['applied', 'rejected', 'expired']);

export const sortedIds = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

const sameOwnerValues = (a: RemoteOwner | null, b: RemoteOwner | null): boolean =>
  Boolean(a && b && a.userId === b.userId && a.scopeKey === b.scopeKey);

export function ownershipRecordMatchesActor(
  record: SessionOwnershipRecord | null,
  actor: RemoteOwner | null,
): boolean {
  return record === null || Boolean(
    record.ownership_status === 'confirmed'
    && actor
    && record.owner_user_id === actor.userId
    && record.owner_scope_key === actor.scopeKey,
  );
}

export function readOwnershipSessionRow(remote: RemoteStore, id: string): OwnershipSessionRow | null {
  return remote.db.prepare(
    'SELECT id,title,agent_id,parent_session_id,status,created_at,updated_at FROM cowork_sessions WHERE id=?',
  ).get(id) as OwnershipSessionRow | undefined ?? null;
}

const pushMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
};

export function buildSubagentGraph(remote: RemoteStore): SubagentGraph {
  const hasTable = Boolean(
    remote.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='subagent_runs'").get(),
  );
  const runs = hasTable
    ? (remote.db.prepare(
      // Unary `+` prevents SQLite from walking the TEXT PRIMARY KEY index via random rowid lookups on large DBs.
      'SELECT id,parent_session_id,child_cowork_session_id,agent_id,status,session_key FROM subagent_runs ORDER BY +id',
    ).all() as OwnershipRunRow[])
    : [];
  const parents = new Map<string, Set<string>>();
  const descendants = new Map<string, Set<string>>();
  const runsByParent = new Map<string, OwnershipRunRow[]>();
  const runsByChild = new Map<string, OwnershipRunRow[]>();
  const runsByAgent = new Map<string, OwnershipRunRow[]>();
  for (const run of runs) {
    pushMapList(runsByParent, run.parent_session_id, run);
    if (run.agent_id) pushMapList(runsByAgent, run.agent_id, run);
    if (!run.child_cowork_session_id) continue;
    pushMapList(runsByChild, run.child_cowork_session_id, run);
    const parentSet = parents.get(run.child_cowork_session_id) ?? new Set<string>();
    parentSet.add(run.parent_session_id);
    parents.set(run.child_cowork_session_id, parentSet);
    const childSet = descendants.get(run.parent_session_id) ?? new Set<string>();
    childSet.add(run.child_cowork_session_id);
    descendants.set(run.parent_session_id, childSet);
  }
  return {
    runs,
    parents,
    descendants,
    runsByParent,
    runsByChild,
    runsByAgent,
    children: new Set(parents.keys()),
  };
}

function tableExists(remote: RemoteStore, name: string): boolean {
  return Boolean(
    remote.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
  );
}

function extractSessionIdFromPrefixedKey(key: string): string | null {
  const firstColon = key.indexOf(':');
  if (firstColon < 0) return null;
  const secondColon = key.indexOf(':', firstColon + 1);
  if (secondColon <= firstColon + 1) return null;
  return key.slice(firstColon + 1, secondColon);
}

/**
 * Preloads a read-only in-memory snapshot for batch ownership evaluation so large histories
 * avoid thousands of per-session SQLite queries and full table scans.
 */
export function buildOwnershipEvaluationSnapshot(
  remote: RemoteStore,
  _agents: AgentOwnerStore,
): OwnershipEvaluationSnapshot {
  const db = remote.db;
  const graph = buildSubagentGraph(remote);

  const sessionsById = new Map<string, OwnershipSessionRow>();
  const directSessionIdsByAgent = new Map<string, string[]>();
  const rawSessionIdsByAgent = new Map<string, string[]>();
  const runningSessionIds = new Set<string>();
  const sessionRows = db.prepare(
    // Unary `+` forces a sequential table scan + in-memory sort instead of random UUID index lookups across a large DB.
    'SELECT id,title,agent_id,parent_session_id,status,created_at,updated_at FROM cowork_sessions ORDER BY +id',
  ).all() as OwnershipSessionRow[];
  for (const row of sessionRows) {
    sessionsById.set(row.id, row);
    const normalizedAgent = row.agent_id && row.agent_id.length > 0 ? row.agent_id : AgentId.Main;
    pushMapList(directSessionIdsByAgent, normalizedAgent, row.id);
    if (row.agent_id !== null) {
      pushMapList(rawSessionIdsByAgent, row.agent_id, row.id);
    }
    if (row.status === RemoteRunStatus.Running) {
      runningSessionIds.add(row.id);
    }
  }

  const ownershipBySession = new Map<string, SessionOwnershipRecord>();
  if (tableExists(remote, 'cowork_session_ownership')) {
    const ownershipRows = db.prepare('SELECT * FROM cowork_session_ownership').all() as SessionOwnershipRecord[];
    for (const row of ownershipRows) {
      ownershipBySession.set(row.session_id, row);
    }
  }

  const syncedSessionIds = new Set<string>();
  if (tableExists(remote, 'remote_sync')) {
    const syncRows = db.prepare('SELECT local_id FROM remote_sync').all() as Array<{ local_id: string }>;
    for (const row of syncRows) {
      syncedSessionIds.add(row.local_id);
    }
  }

  const agentRecords = new Map<string, AgentOwnershipRecord>();
  if (tableExists(remote, 'agent_ownership')) {
    const rows = db.prepare('SELECT * FROM agent_ownership').all() as Array<{
      agent_id: string;
      owner_kind: AgentOwnerKind;
      owner_user_id: string | null;
      owner_scope_key: string | null;
      version: number;
      created_at: number;
      updated_at: number;
      deleted_at: number | null;
      cloud_sync_enabled?: number;
    }>;
    for (const row of rows) {
      const owner = row.owner_kind === AgentOwnerKind.Owned && row.owner_user_id && row.owner_scope_key
        ? { userId: row.owner_user_id, scopeKey: row.owner_scope_key }
        : null;
      const cloudSyncEnabled = row.owner_kind === AgentOwnerKind.Default
        ? true
        : row.owner_kind === AgentOwnerKind.Owned && owner !== null && row.cloud_sync_enabled !== 0;
      agentRecords.set(row.agent_id, {
        agentId: row.agent_id,
        ownerKind: row.owner_kind,
        owner,
        cloudSyncEnabled,
        version: String(row.version),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at,
      });
    }
  }

  const agentNames = new Map<string, string>();
  const delegationSourcesByTargetAgent = new Map<string, Set<string>>();
  let corruptSubagentAllowlist = false;
  if (tableExists(remote, 'agents')) {
    const agentColumns = new Set(
      (db.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>).map(col => col.name),
    );
    const hasAllowlist = agentColumns.has('subagent_allow_agent_ids');
    const rows = db.prepare(
      hasAllowlist
        ? 'SELECT id,name,subagent_allow_agent_ids FROM agents'
        : 'SELECT id,name FROM agents',
    ).all() as Array<{ id: string; name: string | null; subagent_allow_agent_ids?: string | null }>;
    for (const row of rows) {
      agentNames.set(row.id, row.name ?? '');
      if (!hasAllowlist) continue;
      let allowed: unknown;
      try {
        allowed = JSON.parse(row.subagent_allow_agent_ids || '[]');
      } catch {
        corruptSubagentAllowlist = true;
        continue;
      }
      if (!Array.isArray(allowed)) {
        corruptSubagentAllowlist = true;
        continue;
      }
      for (const target of allowed) {
        if (typeof target !== 'string') continue;
        const sources = delegationSourcesByTargetAgent.get(target) ?? new Set<string>();
        sources.add(row.id);
        delegationSourcesByTargetAgent.set(target, sources);
      }
    }
  }

  const pendingApprovalSessionIds = new Set<string>();
  const busyRunReasonBySession = new Map<string, OwnershipBatchBusyReason>();
  const corruptRunSessionIds = new Set<string>();
  const busyInboxSessionIds = new Set<string>();
  const busyInboxAgentIds = new Set<string>();

  if (tableExists(remote, 'remote_run_isolation')) {
    const isolatedRows = db.prepare('SELECT session_id FROM remote_run_isolation').all() as Array<{ session_id: string }>;
    for (const row of isolatedRows) {
      corruptRunSessionIds.add(row.session_id);
    }
  }

  if (tableExists(remote, 'remote_state')) {
    // Uses partial index idx_remote_pending_approval when present.
    const approvalRows = db.prepare(
      `SELECT key FROM remote_state
       WHERE (key GLOB 'approval:*' OR key GLOB 'localApprovalBlocker:*')
         AND CASE WHEN json_valid(value) THEN json_extract(value,'$.status') END='pending'`,
    ).all() as Array<{ key: string }>;
    for (const row of approvalRows) {
      const sessionId = extractSessionIdFromPrefixedKey(row.key);
      if (sessionId) pendingApprovalSessionIds.add(sessionId);
    }

    const runRows = db.prepare(
      "SELECT key,value FROM remote_state WHERE key>='run:' AND key<'run:\uffff'",
    ).all() as Array<{ key: string; value: string }>;
    for (const row of runRows) {
      const sessionId = row.key.slice(4);
      if (!sessionId || corruptRunSessionIds.has(sessionId)) continue;
      try {
        const parsed = JSON.parse(row.value) as {
          runId?: unknown;
          status?: unknown;
          statusVersion?: unknown;
        } | null;
        if (parsed === null) continue;
        if (
          !parsed
          || typeof parsed.runId !== 'string'
          || !parsed.runId
          || typeof parsed.status !== 'string'
          || !validRunStatuses.has(parsed.status)
          || typeof parsed.statusVersion !== 'string'
          || !/^[1-9][0-9]*$/u.test(parsed.statusVersion)
        ) {
          corruptRunSessionIds.add(sessionId);
          continue;
        }
        if (!terminalRuns.has(parsed.status)) {
          busyRunReasonBySession.set(
            sessionId,
            waitingApprovalRunStatuses.has(parsed.status)
              ? OwnershipBatchBusyReason.WaitingApproval
              : OwnershipBatchBusyReason.Running,
          );
        }
      } catch {
        corruptRunSessionIds.add(sessionId);
      }
    }

    const inboxRows = db.prepare(
      "SELECT value FROM remote_state WHERE key>='inbox:' AND key<'inbox:\uffff'",
    ).all() as Array<{ value: string }>;
    for (const row of inboxRows) {
      try {
        const value = JSON.parse(row.value) as {
          localSessionId?: string;
          state?: string;
          executionTarget?: { agentId?: string };
          command?: { status?: string; request?: { payload?: { agentId?: string } } };
        } | null;
        if (!value || typeof value !== 'object') continue;
        if (!completeInbox.has(value.state ?? '') || !completeCommands.has(value.command?.status ?? '')) {
          if (typeof value.localSessionId === 'string' && value.localSessionId) {
            busyInboxSessionIds.add(value.localSessionId);
          }
          const targetAgentId = value.executionTarget?.agentId ?? value.command?.request?.payload?.agentId;
          if (typeof targetAgentId === 'string' && targetAgentId) {
            busyInboxAgentIds.add(targetAgentId);
          }
        }
      } catch {
        // Ignore corrupt unrelated inbox entries when scanning batch readiness.
      }
    }
  }

  const sessionPublicationOrigins = new Map<string, SessionPublicationOriginRow>();
  if (tableExists(remote, 'remote_publication_origins')) {
    const originRows = db.prepare(
      "SELECT local_id,route,data_space_id,owner_user_id,owner_scope_key FROM remote_publication_origins WHERE kind='session'",
    ).all() as Array<SessionPublicationOriginRow & { local_id: string }>;
    for (const row of originRows) {
      sessionPublicationOrigins.set(row.local_id, {
        route: row.route,
        data_space_id: row.data_space_id,
        owner_user_id: row.owner_user_id,
        owner_scope_key: row.owner_scope_key,
      });
    }
  }

  // Precompute per-raw-agent busy / corrupt flags so delegation source checks stay O(1).
  const busyReasonByRawAgent = new Map<string, OwnershipBatchBusyReason>();
  const corruptRunRawAgents = new Set<string>();
  const recordRawAgentBusy = (agentId: string, reason: OwnershipBatchBusyReason): void => {
    const existing = busyReasonByRawAgent.get(agentId);
    if (!existing || (existing !== OwnershipBatchBusyReason.WaitingApproval && reason === OwnershipBatchBusyReason.WaitingApproval)) {
      busyReasonByRawAgent.set(agentId, reason);
    }
  };
  for (const [rawAgentId, ids] of rawSessionIdsByAgent) {
    for (const id of ids) {
      if (corruptRunSessionIds.has(id)) corruptRunRawAgents.add(rawAgentId);
      if (pendingApprovalSessionIds.has(id)) {
        recordRawAgentBusy(rawAgentId, OwnershipBatchBusyReason.WaitingApproval);
      } else {
        const runReason = busyRunReasonBySession.get(id);
        if (runReason) recordRawAgentBusy(rawAgentId, runReason);
        else if (runningSessionIds.has(id)) recordRawAgentBusy(rawAgentId, OwnershipBatchBusyReason.Running);
        else if (busyInboxSessionIds.has(id)) recordRawAgentBusy(rawAgentId, OwnershipBatchBusyReason.ActiveCommand);
      }
    }
  }

  return {
    graph,
    sessionsById,
    directSessionIdsByAgent,
    rawSessionIdsByAgent,
    runningSessionIds,
    ownershipBySession,
    syncedSessionIds,
    agentRecords,
    agentNames,
    delegationSourcesByTargetAgent,
    corruptSubagentAllowlist,
    pendingApprovalSessionIds,
    busyRunReasonBySession,
    corruptRunSessionIds,
    busyInboxSessionIds,
    busyInboxAgentIds,
    sessionPublicationOrigins,
    busyReasonByRawAgent,
    corruptRunRawAgents,
  };
}

export function canViewAgentInSnapshot(
  snapshot: OwnershipEvaluationSnapshot,
  agentId: string,
  actor: RemoteOwner | null,
): boolean {
  const record = snapshot.agentRecords.get(agentId);
  return Boolean(
    record
    && record.deletedAt === null
    && (record.ownerKind === AgentOwnerKind.Default
      || record.ownerKind === AgentOwnerKind.Anonymous
      || (record.ownerKind === AgentOwnerKind.Owned && record.owner !== null && sameOwnerValues(record.owner, actor))),
  );
}

export function isLocalOnlyOwnedAgentInSnapshot(
  snapshot: OwnershipEvaluationSnapshot,
  agentId: string,
  actor: RemoteOwner | null,
): boolean {
  if (!actor || agentId === AgentId.Main) return false;
  const record = snapshot.agentRecords.get(agentId);
  return Boolean(
    record
    && record.deletedAt === null
    && record.ownerKind === AgentOwnerKind.Owned
    && sameOwnerValues(record.owner, actor)
    && !record.cloudSyncEnabled,
  );
}

const blocked = (reason: AssociationBlockReason, suppressWarn = false): never => {
  if (!suppressWarn) {
    try {
      console.warn('[Ownership] Association blocked', { reason });
    } catch {
      /* Optional diagnostics cannot change an ownership decision. */
    }
  }
  throw new OwnershipAssociationError(OwnershipErrorCode.NotAssociable, reason);
};

const SubagentSessionKeyKind = {
  Subagent: 'subagent',
  Dashboard: 'dashboard',
} as const;

const SUBAGENT_SESSION_KEY_PATTERN = /^agent:([^:]+):(subagent|dashboard):[^:]+$/u;

export function isNonForeignDeletedOrLegacyAgent(
  record: AgentOwnershipRecord | null,
  actor: RemoteOwner | null,
): boolean {
  if (!record) return true;
  if (record.deletedAt === null) return false;
  return record.ownerKind === AgentOwnerKind.Anonymous
    || (record.ownerKind === AgentOwnerKind.Owned && record.owner !== null && sameOwnerValues(record.owner, actor));
}

/**
 * Resolves the effective viewable agent for a session row, handling legacy completed `dashboard`
 * child sessions whose `agent_id` stored a task slug while `subagent_runs.session_key` preserved
 * `agent:<parentAgentId>:dashboard:<id>`. Never bypasses existing `agent_ownership` rows.
 */
export function resolveLegacyDashboardChildAgentId(
  row: Pick<OwnershipSessionRow, 'id' | 'agent_id'>,
  runsByChild: ReadonlyMap<string, OwnershipRunRow[]>,
  getSessionRow: (id: string) => OwnershipSessionRow | null,
  canViewAgent: (agentId: string) => boolean,
  getAgent: (agentId: string) => AgentOwnershipRecord | null,
): string | null {
  const childAgent = row.agent_id?.trim() || AgentId.Main;
  if (canViewAgent(childAgent)) return childAgent;
  if (getAgent(childAgent) !== null) return null;
  const childRuns = runsByChild.get(row.id);
  if (!childRuns || childRuns.length !== 1) return null;
  const run = childRuns[0];
  if (!completeSubagentRuns.has(run.status) || !run.session_key) return null;
  const match = SUBAGENT_SESSION_KEY_PATTERN.exec(run.session_key.trim());
  if (!match || match[2] !== SubagentSessionKeyKind.Dashboard) return null;
  const parentRow = getSessionRow(run.parent_session_id);
  if (!parentRow) return null;
  const parentAgentId = parentRow.agent_id?.trim() || AgentId.Main;
  if (match[1] !== parentAgentId || !canViewAgent(parentAgentId)) return null;
  return parentAgentId;
}

/**
 * Resolves the effective execution agent for a subagent run.
 * Returns `undefined` when no active execution agent check is required (missing agent_id,
 * failed-before-execution, or a completed childless delegation whose non-foreign agent was deleted),
 * a viewable agent ID string when valid (including legacy inline/dashboard subagents where `agent_id`
 * held a task label and `session_key` preserved `agent:<parentAgentId>:(subagent|dashboard):<id>`),
 * or `null` when unavailable.
 */
export function resolveSubagentExecutionAgentId(
  run: Pick<OwnershipRunRow, 'agent_id' | 'session_key' | 'child_cowork_session_id' | 'status'>,
  parentAgentId: string,
  canViewAgent: (agentId: string) => boolean,
  getAgent?: (agentId: string) => AgentOwnershipRecord | null,
  actor?: RemoteOwner | null,
): string | null | undefined {
  const failedBeforeExecution = run.status === SubagentTerminalStatus.Error
    && run.session_key === null && run.child_cowork_session_id === null;
  if (!run.agent_id || failedBeforeExecution) return undefined;
  if (canViewAgent(run.agent_id)) return run.agent_id;

  const rawSessionKey = typeof run.session_key === 'string' ? run.session_key.trim() : '';
  const match = rawSessionKey ? SUBAGENT_SESSION_KEY_PATTERN.exec(rawSessionKey) : null;
  if (!match) return null;

  const sessionKeyAgentId = match[1];
  const sessionKeyKind = match[2];
  const isTerminal = completeSubagentRuns.has(run.status);
  const record = getAgent ? getAgent(run.agent_id) : undefined;
  const allowNonForeignDeletedOrLegacy = getAgent
    ? isNonForeignDeletedOrLegacyAgent(record ?? null, actor ?? null)
    : true;

  if (
    sessionKeyAgentId === parentAgentId
    && canViewAgent(parentAgentId)
    && allowNonForeignDeletedOrLegacy
    && (
      run.child_cowork_session_id === null
      || (sessionKeyKind === SubagentSessionKeyKind.Dashboard && isTerminal && record === null)
    )
  ) {
    return parentAgentId;
  }

  if (
    isTerminal
    && run.child_cowork_session_id === null
    && sessionKeyAgentId === run.agent_id
    && getAgent !== undefined
    && isNonForeignDeletedOrLegacyAgent(record ?? null, actor ?? null)
  ) {
    return undefined;
  }

  return null;
}

export function resolveOwnershipComponent(
  remote: RemoteStore,
  agents: AgentOwnerStore,
  graph: SubagentGraph,
  target: OwnershipTarget,
  actor: RemoteOwner,
  options: {
    allowOwnedTask?: boolean;
    snapshot?: OwnershipEvaluationSnapshot;
    assumeOwnedSessionIds?: ReadonlySet<string>;
    scopedSessionIds?: ReadonlySet<string>;
    suppressWarn?: boolean;
  } = {},
): ResolvedComponent {
  const snapshot = options.snapshot;
  const suppressWarn = Boolean(options.suppressWarn);

  const getSessionRow = (id: string): OwnershipSessionRow | null =>
    snapshot ? (snapshot.sessionsById.get(id) ?? null) : readOwnershipSessionRow(remote, id);
  const getOwnership = (id: string): SessionOwnershipRecord | null =>
    snapshot ? (snapshot.ownershipBySession.get(id) ?? null) : remote.ownershipRecord(id);
  const hasSync = (id: string): boolean =>
    snapshot ? snapshot.syncedSessionIds.has(id) : Boolean(remote.sync(id));
  const isLocalOnlySession = (id: string): boolean => {
    const record = getOwnership(id);
    return Boolean(
      record
      && record.ownership_status === 'confirmed'
      && record.owner_user_id === actor.userId
      && record.owner_scope_key === actor.scopeKey
      && !hasSync(id),
    );
  };
  const canViewAgent = (id: string): boolean =>
    snapshot ? canViewAgentInSnapshot(snapshot, id, actor) : agents.canView(id, actor);
  const getAgent = (id: string): AgentOwnershipRecord | null =>
    snapshot ? (snapshot.agentRecords.get(id) ?? null) : agents.get(id);
  const isLocalOnlyAgent = (id: string): boolean =>
    snapshot ? isLocalOnlyOwnedAgentInSnapshot(snapshot, id, actor) : agents.isLocalOnlyOwned(id, actor);

  const task = target.kind === OwnershipTargetKind.Task ? getSessionRow(target.id) : null;
  if (target.kind === OwnershipTargetKind.Task) {
    if (!task
      || !ownershipRecordMatchesActor(getOwnership(task.id), actor)
      || !canViewAgent(task.agent_id || AgentId.Main)) {
      throw new OwnershipAssociationError(OwnershipErrorCode.NotAvailable);
    }
    if (!options.allowOwnedTask && getOwnership(task.id) && !isLocalOnlySession(task.id)) {
      blocked(OwnershipAssociationBlockReason.TaskAlreadyOwned, suppressWarn);
    }
  }
  const agentId = task?.agent_id || (task ? AgentId.Main : target.id);
  if (!canViewAgent(agentId)) {
    throw new OwnershipAssociationError(OwnershipErrorCode.NotAvailable);
  }
  if (
    target.kind === OwnershipTargetKind.Agent
    && getAgent(agentId)?.ownerKind !== AgentOwnerKind.Anonymous
    && !isLocalOnlyAgent(agentId)
  ) {
    blocked(OwnershipAssociationBlockReason.TargetNotAnonymous, suppressWarn);
  }

  const { parents, descendants, runsByParent, runsByChild, runsByAgent, children } = graph;
  const selected = new Map<string, OwnershipSessionRow>();
  const references = new Map<string, OwnershipSessionRow>();
  const agentIds = new Set([agentId]);

  const validate = (id: string): OwnershipSessionRow => {
    const existing = references.get(id);
    if (existing) return existing;
    const row = getSessionRow(id);
    const owner = getOwnership(id);
    if (!row) return blocked(OwnershipAssociationBlockReason.MissingTask, suppressWarn);
    if (!ownershipRecordMatchesActor(owner, actor)) {
      return blocked(
        owner?.ownership_status === 'confirmed'
          ? OwnershipAssociationBlockReason.ForeignOwnership
          : OwnershipAssociationBlockReason.UnconfirmedOwnership,
        suppressWarn,
      );
    }
    if (!owner && hasSync(id)) return blocked(OwnershipAssociationBlockReason.OrphanSync, suppressWarn);
    const childAgent = resolveLegacyDashboardChildAgentId(
      row,
      runsByChild,
      getSessionRow,
      canViewAgent,
      getAgent,
    );
    if (!childAgent) return blocked(OwnershipAssociationBlockReason.AgentUnavailable, suppressWarn);
    references.set(id, row);
    agentIds.add(childAgent);
    const realParents = parents.get(id);
    if (realParents && realParents.size !== 1) return blocked(OwnershipAssociationBlockReason.MultipleParents, suppressWarn);
    if (realParents && row.parent_session_id && !realParents.has(row.parent_session_id)) {
      return blocked(OwnershipAssociationBlockReason.ParentMismatch, suppressWarn);
    }
    return row;
  };

  const parentChain = (id: string): string[] => {
    const path: string[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor) {
      if (seen.has(cursor)) return blocked(OwnershipAssociationBlockReason.RelationshipCycle, suppressWarn);
      seen.add(cursor);
      validate(cursor);
      path.push(cursor);
      cursor = parents.get(cursor)?.values().next().value;
    }
    return path;
  };

  const includeTree = (id: string, visiting = new Set<string>()): void => {
    if (visiting.has(id)) return blocked(OwnershipAssociationBlockReason.RelationshipCycle, suppressWarn);
    if (selected.has(id)) return;
    const row = validate(id);
    visiting.add(id);
    selected.set(id, row);
    for (const child of descendants.get(id) ?? []) includeTree(child, visiting);
    visiting.delete(id);
  };

  let rootId = target.id;
  const idleSessionIds = new Set<string>();
  if (task) {
    const chain = parentChain(task.id);
    rootId = chain[chain.length - 1];
    includeTree(rootId);
  } else {
    const directIdsList = snapshot
      ? (snapshot.directSessionIdsByAgent.get(agentId) ?? [])
      : (remote.db.prepare(
        "SELECT id FROM cowork_sessions WHERE COALESCE(NULLIF(agent_id,''),'main')=? ORDER BY id",
      ).all(agentId) as { id: string }[]).map(row => row.id);
    const directIds = new Set(directIdsList);
    // Always enforce ownership isolation across ALL direct sessions first, even in scoped elevation.
    for (const id of directIdsList) {
      idleSessionIds.add(id);
      const sessionOwner = getOwnership(id);
      if (!ownershipRecordMatchesActor(sessionOwner, actor)) {
        blocked(
          sessionOwner?.ownership_status === 'confirmed'
            ? OwnershipAssociationBlockReason.ForeignOwnership
            : OwnershipAssociationBlockReason.UnconfirmedOwnership,
          suppressWarn,
        );
      }
    }
    for (const id of directIdsList) {
      if (options.scopedSessionIds && !options.scopedSessionIds.has(id)) continue;
      const chain = parentChain(id);
      for (const parent of chain.slice(1)) {
        if (
          !directIds.has(parent)
          && !options.assumeOwnedSessionIds?.has(parent)
          && (!getOwnership(parent) || isLocalOnlySession(parent))
        ) {
          blocked(OwnershipAssociationBlockReason.ExternalAnonymousRoot, suppressWarn);
        }
      }
      includeTree(id);
    }
  }

  // O(deg) lookup of relevant subagent runs instead of scanning the full runs table.
  const relevantRunMap = new Map<string, OwnershipRunRow>();
  for (const sessionId of references.keys()) {
    const asParent = runsByParent.get(sessionId);
    if (asParent) {
      for (const run of asParent) relevantRunMap.set(run.id, run);
    }
    const asChild = runsByChild.get(sessionId);
    if (asChild) {
      for (const run of asChild) relevantRunMap.set(run.id, run);
    }
  }
  if (target.kind === OwnershipTargetKind.Agent) {
    const forAgent = runsByAgent.get(agentId);
    if (forAgent) {
      for (const run of forAgent) {
        if (!options.scopedSessionIds) {
          relevantRunMap.set(run.id, run);
        } else {
          if (!completeSubagentRuns.has(run.status)) {
            throw new OwnershipAssociationError(
              OwnershipErrorCode.ResourceBusy,
              undefined,
              OwnershipBatchBusyReason.Running,
            );
          }
          const parentOwner = getOwnership(run.parent_session_id);
          if (!ownershipRecordMatchesActor(parentOwner, actor)) {
            blocked(
              parentOwner?.ownership_status === 'confirmed'
                ? OwnershipAssociationBlockReason.ForeignOwnership
                : OwnershipAssociationBlockReason.UnconfirmedOwnership,
              suppressWarn,
            );
          }
        }
      }
    }
  }
  const relevantRuns = [...relevantRunMap.values()];
  for (const run of relevantRuns) {
    const parentRow = validate(run.parent_session_id);
    if (run.child_cowork_session_id) validate(run.child_cowork_session_id);
    const parentAgentId = resolveLegacyDashboardChildAgentId(
      parentRow,
      runsByChild,
      getSessionRow,
      canViewAgent,
      getAgent,
    ) ?? (parentRow.agent_id?.trim() || AgentId.Main);
    const executionAgentId = resolveSubagentExecutionAgentId(run, parentAgentId, canViewAgent, getAgent, actor);
    if (executionAgentId === null) {
      blocked(OwnershipAssociationBlockReason.ExecutionAgentUnavailable, suppressWarn);
    } else if (executionAgentId !== undefined) {
      agentIds.add(executionAgentId);
    }
    if (!completeSubagentRuns.has(run.status)) {
      throw new OwnershipAssociationError(
        OwnershipErrorCode.ResourceBusy,
        undefined,
        OwnershipBatchBusyReason.Running,
      );
    }
  }

  for (const id of references.keys()) idleSessionIds.add(id);
  const sessions = [...selected.values()].sort((a, b) => a.id.localeCompare(b.id));
  const resources: OwnershipResources = {
    agentIds: sortedIds(agentIds),
    sessionIds: sortedIds(idleSessionIds),
  };
  const alreadyCoveredInBatch = (id: string): boolean => Boolean(options.assumeOwnedSessionIds?.has(id));
  const associated = sessions.filter(
    session => !alreadyCoveredInBatch(session.id) && (!getOwnership(session.id) || isLocalOnlySession(session.id)),
  );
  const retained = sessions.filter(
    session => alreadyCoveredInBatch(session.id) || Boolean(getOwnership(session.id) && !isLocalOnlySession(session.id)),
  );

  return {
    target,
    rootId,
    agentId,
    resources,
    sessions,
    associated,
    retained,
    references,
    relevantRuns,
    children,
  };
}

export function assertOwnershipResourcesIdle(
  remote: RemoteStore,
  targetKind: OwnershipTargetKind,
  agentId: string,
  resources: OwnershipResources,
  isBusy?: (resources: OwnershipResources) => boolean,
  snapshot?: OwnershipEvaluationSnapshot,
): void {
  if (snapshot) {
    assertOwnershipResourcesIdleFromSnapshot(snapshot, targetKind, agentId, resources, isBusy);
    return;
  }
  const sessions = new Set(resources.sessionIds);
  const agents = new Set(resources.agentIds);
  if (targetKind === OwnershipTargetKind.Agent) {
    const sources = remote.db.prepare('SELECT id,subagent_allow_agent_ids FROM agents').all() as
      Array<{ id: string; subagent_allow_agent_ids: string | null }>;
    for (const source of sources) {
      let allowed: unknown;
      try {
        allowed = JSON.parse(source.subagent_allow_agent_ids || '[]');
      } catch {
        throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, OwnershipBatchBusyReason.Running);
      }
      if (!Array.isArray(allowed)) {
        throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, OwnershipBatchBusyReason.Running);
      }
      if (!allowed.includes(agentId)) continue;
      agents.add(source.id);
      const sourceSessions = remote.db.prepare('SELECT id FROM cowork_sessions WHERE agent_id=?').all(source.id) as { id: string }[];
      sourceSessions.forEach(session => sessions.add(session.id));
    }
  }
  // Check specific approval/waiting states before generic runtime isBusy so UI surfaces accurate reasons.
  let detectedBusyReason: OwnershipBatchBusyReason | null = null;
  for (const id of sessions) {
    const task = readOwnershipSessionRow(remote, id);
    if (!task || task.status === RemoteRunStatus.Running) {
      detectedBusyReason ??= OwnershipBatchBusyReason.Running;
    }
    const run = remote.run(id);
    if (run && !terminalRuns.has(run.status)) {
      if (waitingApprovalRunStatuses.has(run.status)) {
        throw new OwnershipAssociationError(
          OwnershipErrorCode.ResourceBusy,
          undefined,
          OwnershipBatchBusyReason.WaitingApproval,
        );
      }
      detectedBusyReason ??= OwnershipBatchBusyReason.Running;
    }
    const approvals = [
      ...remote.entries<Record<string, unknown>>(`approval:${id}:`),
      ...remote.entries<Record<string, unknown>>(`localApprovalBlocker:${id}:`),
    ];
    if (approvals.some(row => row.value.status === 'pending')) {
      throw new OwnershipAssociationError(
        OwnershipErrorCode.ResourceBusy,
        undefined,
        OwnershipBatchBusyReason.WaitingApproval,
      );
    }
  }
  if (detectedBusyReason) {
    throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, detectedBusyReason);
  }
  if (isBusy?.({ agentIds: sortedIds(agents), sessionIds: sortedIds(sessions) })) {
    throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, OwnershipBatchBusyReason.Running);
  }
  for (const { value } of remote.entries<any>('inbox:')) {
    const id = value.localSessionId;
    const targetAgentId = value.executionTarget?.agentId ?? value.command?.request?.payload?.agentId;
    if ((sessions.has(id) || agents.has(targetAgentId))
      && (!completeInbox.has(value.state) || !completeCommands.has(value.command?.status))) {
      throw new OwnershipAssociationError(
        OwnershipErrorCode.ResourceBusy,
        undefined,
        OwnershipBatchBusyReason.ActiveCommand,
      );
    }
  }
}

function assertOwnershipResourcesIdleFromSnapshot(
  snapshot: OwnershipEvaluationSnapshot,
  targetKind: OwnershipTargetKind,
  agentId: string,
  resources: OwnershipResources,
  isBusy?: (resources: OwnershipResources) => boolean,
): void {
  const agents = new Set(resources.agentIds);
  const delegationSources = targetKind === OwnershipTargetKind.Agent
    ? snapshot.delegationSourcesByTargetAgent.get(agentId)
    : undefined;
  if (targetKind === OwnershipTargetKind.Agent && snapshot.corruptSubagentAllowlist) {
    throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, OwnershipBatchBusyReason.Running);
  }
  if (delegationSources) {
    for (const sourceId of delegationSources) {
      agents.add(sourceId);
      if (snapshot.corruptRunRawAgents.has(sourceId)) {
        throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
      }
      const sourceBusy = snapshot.busyReasonByRawAgent.get(sourceId);
      if (sourceBusy) {
        throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, sourceBusy);
      }
    }
  }

  let detectedBusyReason: OwnershipBatchBusyReason | null = null;
  for (const id of resources.sessionIds) {
    if (snapshot.corruptRunSessionIds.has(id)) {
      throw new Error('REMOTE_RUN_EVIDENCE_INVALID');
    }
    if (snapshot.pendingApprovalSessionIds.has(id)) {
      throw new OwnershipAssociationError(
        OwnershipErrorCode.ResourceBusy,
        undefined,
        OwnershipBatchBusyReason.WaitingApproval,
      );
    }
    const runReason = snapshot.busyRunReasonBySession.get(id);
    if (runReason === OwnershipBatchBusyReason.WaitingApproval) {
      throw new OwnershipAssociationError(
        OwnershipErrorCode.ResourceBusy,
        undefined,
        OwnershipBatchBusyReason.WaitingApproval,
      );
    }
    if (runReason) {
      detectedBusyReason ??= runReason;
    }
    if (!snapshot.sessionsById.has(id) || snapshot.runningSessionIds.has(id)) {
      detectedBusyReason ??= OwnershipBatchBusyReason.Running;
    }
    if (snapshot.busyInboxSessionIds.has(id)) {
      detectedBusyReason ??= OwnershipBatchBusyReason.ActiveCommand;
    }
  }
  if (detectedBusyReason) {
    throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, detectedBusyReason);
  }
  for (const id of agents) {
    if (snapshot.busyInboxAgentIds.has(id)) {
      throw new OwnershipAssociationError(
        OwnershipErrorCode.ResourceBusy,
        undefined,
        OwnershipBatchBusyReason.ActiveCommand,
      );
    }
  }
  if (isBusy) {
    const checkSessions = delegationSources && delegationSources.size > 0
      ? (() => {
        const merged = new Set(resources.sessionIds);
        for (const sourceId of delegationSources) {
          for (const sid of snapshot.rawSessionIdsByAgent.get(sourceId) ?? []) merged.add(sid);
        }
        return sortedIds(merged);
      })()
      : resources.sessionIds;
    if (isBusy({ agentIds: sortedIds(agents), sessionIds: checkSessions })) {
      throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy, undefined, OwnershipBatchBusyReason.Running);
    }
  }
}
