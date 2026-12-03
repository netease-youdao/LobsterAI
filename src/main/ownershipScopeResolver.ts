import { AgentId, AgentOwnerKind } from '../shared/agent/constants';
import { OwnershipErrorCode, OwnershipTargetKind } from '../shared/ownership/constants';
import type { OwnershipResources, OwnershipTarget } from '../shared/ownership/types';
import { type RemoteOwner, RemoteRunStatus } from '../shared/remote/constants';
import type { AgentOwnerStore } from './agentOwnership';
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

export class OwnershipAssociationError extends Error {
  constructor(readonly code: OwnershipErrorCode, readonly blockReason?: AssociationBlockReason) {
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
const SubagentTerminalStatus = { Done: 'done', Error: 'error' } as const;
const completeSubagentRuns = new Set<string>(Object.values(SubagentTerminalStatus));
const completeInbox = new Set(['applied', 'rejected']);
const completeCommands = new Set(['applied', 'rejected', 'expired']);

export const sortedIds = (ids: Iterable<string>): string[] => [...new Set(ids)].sort();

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

export function buildSubagentGraph(remote: RemoteStore): SubagentGraph {
  const hasTable = Boolean(
    remote.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='subagent_runs'").get(),
  );
  const runs = hasTable
    ? (remote.db.prepare(
      'SELECT id,parent_session_id,child_cowork_session_id,agent_id,status,session_key FROM subagent_runs ORDER BY id',
    ).all() as OwnershipRunRow[])
    : [];
  const parents = new Map<string, Set<string>>();
  const descendants = new Map<string, Set<string>>();
  for (const run of runs) {
    if (!run.child_cowork_session_id) continue;
    const parentSet = parents.get(run.child_cowork_session_id) ?? new Set<string>();
    parentSet.add(run.parent_session_id);
    parents.set(run.child_cowork_session_id, parentSet);
    const childSet = descendants.get(run.parent_session_id) ?? new Set<string>();
    childSet.add(run.child_cowork_session_id);
    descendants.set(run.parent_session_id, childSet);
  }
  return { runs, parents, descendants };
}

const blocked = (reason: AssociationBlockReason): never => {
  try {
    console.warn('[Ownership] Association blocked', { reason });
  } catch {
    /* Optional diagnostics cannot change an ownership decision. */
  }
  throw new OwnershipAssociationError(OwnershipErrorCode.NotAssociable, reason);
};

export function resolveOwnershipComponent(
  remote: RemoteStore,
  agents: AgentOwnerStore,
  graph: SubagentGraph,
  target: OwnershipTarget,
  actor: RemoteOwner,
  options: { allowOwnedTask?: boolean } = {},
): ResolvedComponent {
  const task = target.kind === OwnershipTargetKind.Task ? readOwnershipSessionRow(remote, target.id) : null;
  if (target.kind === OwnershipTargetKind.Task) {
    if (!task
      || !ownershipRecordMatchesActor(remote.ownershipRecord(task.id), actor)
      || !agents.canView(task.agent_id || AgentId.Main, actor)) {
      throw new OwnershipAssociationError(OwnershipErrorCode.NotAvailable);
    }
    if (!options.allowOwnedTask && remote.ownershipRecord(task.id) && !remote.isLocalOnlyOwned(task.id, actor)) {
      blocked(OwnershipAssociationBlockReason.TaskAlreadyOwned);
    }
  }
  const agentId = task?.agent_id || (task ? AgentId.Main : target.id);
  if (!agents.canView(agentId, actor)) {
    throw new OwnershipAssociationError(OwnershipErrorCode.NotAvailable);
  }
  if (
    target.kind === OwnershipTargetKind.Agent
    && agents.get(agentId)?.ownerKind !== AgentOwnerKind.Anonymous
    && !agents.isLocalOnlyOwned(agentId, actor)
  ) {
    blocked(OwnershipAssociationBlockReason.TargetNotAnonymous);
  }

  const { runs, parents, descendants } = graph;
  const selected = new Map<string, OwnershipSessionRow>();
  const references = new Map<string, OwnershipSessionRow>();
  const agentIds = new Set([agentId]);

  const validate = (id: string): OwnershipSessionRow => {
    const row = readOwnershipSessionRow(remote, id);
    const owner = remote.ownershipRecord(id);
    if (!row) return blocked(OwnershipAssociationBlockReason.MissingTask);
    if (!ownershipRecordMatchesActor(owner, actor)) {
      return blocked(
        owner?.ownership_status === 'confirmed'
          ? OwnershipAssociationBlockReason.ForeignOwnership
          : OwnershipAssociationBlockReason.UnconfirmedOwnership,
      );
    }
    if (!owner && remote.sync(id)) return blocked(OwnershipAssociationBlockReason.OrphanSync);
    const childAgent = row.agent_id || AgentId.Main;
    if (!agents.canView(childAgent, actor)) return blocked(OwnershipAssociationBlockReason.AgentUnavailable);
    references.set(id, row);
    agentIds.add(childAgent);
    const realParents = parents.get(id);
    if (realParents && realParents.size !== 1) return blocked(OwnershipAssociationBlockReason.MultipleParents);
    if (realParents && row.parent_session_id && !realParents.has(row.parent_session_id)) {
      return blocked(OwnershipAssociationBlockReason.ParentMismatch);
    }
    return row;
  };

  const parentChain = (id: string): string[] => {
    const path: string[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined = id;
    while (cursor) {
      if (seen.has(cursor)) return blocked(OwnershipAssociationBlockReason.RelationshipCycle);
      seen.add(cursor);
      validate(cursor);
      path.push(cursor);
      cursor = parents.get(cursor)?.values().next().value;
    }
    return path;
  };

  const includeTree = (id: string, visiting = new Set<string>()): void => {
    if (visiting.has(id)) return blocked(OwnershipAssociationBlockReason.RelationshipCycle);
    if (selected.has(id)) return;
    const row = validate(id);
    visiting.add(id);
    selected.set(id, row);
    for (const child of descendants.get(id) ?? []) includeTree(child, visiting);
    visiting.delete(id);
  };

  let rootId = target.id;
  if (task) {
    const chain = parentChain(task.id);
    rootId = chain[chain.length - 1];
    includeTree(rootId);
  } else {
    const direct = remote.db.prepare(
      "SELECT id FROM cowork_sessions WHERE COALESCE(NULLIF(agent_id,''),'main')=? ORDER BY id",
    ).all(agentId) as { id: string }[];
    const directIds = new Set(direct.map(row => row.id));
    for (const row of direct) {
      const chain = parentChain(row.id);
      for (const parent of chain.slice(1)) {
        if (!directIds.has(parent) && (!remote.ownershipRecord(parent) || remote.isLocalOnlyOwned(parent, actor))) {
          blocked(OwnershipAssociationBlockReason.ExternalAnonymousRoot);
        }
      }
      includeTree(row.id);
    }
  }

  const relevantRuns = runs.filter(run => references.has(run.parent_session_id)
    || Boolean(run.child_cowork_session_id && references.has(run.child_cowork_session_id))
    || (target.kind === OwnershipTargetKind.Agent && run.agent_id === agentId));
  for (const run of relevantRuns) {
    validate(run.parent_session_id);
    if (run.child_cowork_session_id) validate(run.child_cowork_session_id);
    const failedBeforeExecution = run.status === SubagentTerminalStatus.Error
      && run.session_key === null && run.child_cowork_session_id === null;
    if (run.agent_id && !failedBeforeExecution) {
      if (!agents.canView(run.agent_id, actor)) {
        blocked(OwnershipAssociationBlockReason.ExecutionAgentUnavailable);
      }
      agentIds.add(run.agent_id);
    }
    if (!completeSubagentRuns.has(run.status)) {
      throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
    }
  }

  const sessions = [...selected.values()].sort((a, b) => a.id.localeCompare(b.id));
  const resources: OwnershipResources = {
    agentIds: sortedIds(agentIds),
    sessionIds: sortedIds(references.keys()),
  };
  const associated = sessions.filter(session => !remote.ownershipRecord(session.id) || remote.isLocalOnlyOwned(session.id, actor));
  const retained = sessions.filter(session => Boolean(remote.ownershipRecord(session.id) && !remote.isLocalOnlyOwned(session.id, actor)));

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
    children: new Set(parents.keys()),
  };
}

export function assertOwnershipResourcesIdle(
  remote: RemoteStore,
  targetKind: OwnershipTargetKind,
  agentId: string,
  resources: OwnershipResources,
  isBusy?: (resources: OwnershipResources) => boolean,
): void {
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
        throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
      }
      if (!Array.isArray(allowed)) throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
      if (!allowed.includes(agentId)) continue;
      agents.add(source.id);
      const sourceSessions = remote.db.prepare('SELECT id FROM cowork_sessions WHERE agent_id=?').all(source.id) as { id: string }[];
      sourceSessions.forEach(session => sessions.add(session.id));
    }
  }
  if (isBusy?.({ agentIds: sortedIds(agents), sessionIds: sortedIds(sessions) })) {
    throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
  }
  for (const id of sessions) {
    const task = readOwnershipSessionRow(remote, id);
    if (!task || task.status === RemoteRunStatus.Running) {
      throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
    }
    const run = remote.run(id);
    if (run && !terminalRuns.has(run.status)) {
      throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
    }
    const approvals = [
      ...remote.entries<Record<string, unknown>>(`approval:${id}:`),
      ...remote.entries<Record<string, unknown>>(`localApprovalBlocker:${id}:`),
    ];
    if (approvals.some(row => row.value.status === 'pending')) {
      throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
    }
  }
  for (const { value } of remote.entries<any>('inbox:')) {
    const id = value.localSessionId;
    const targetAgentId = value.executionTarget?.agentId ?? value.command?.request?.payload?.agentId;
    if ((sessions.has(id) || agents.has(targetAgentId))
      && (!completeInbox.has(value.state) || !completeCommands.has(value.command?.status))) {
      throw new OwnershipAssociationError(OwnershipErrorCode.ResourceBusy);
    }
  }
}
