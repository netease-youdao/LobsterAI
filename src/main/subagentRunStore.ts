import Database from 'better-sqlite3';

import { AgentId } from '../shared/agent/constants';
import type { SubagentRunStatusValue } from '../shared/cowork/constants';
import { COWORK_SESSION_FILTER_DEFAULT_LIMIT, type DelegatedRunFilter } from '../shared/cowork/sessionFilter';
import { DSH_SESSION_ID_PREFIX } from '../shared/dshEngine/hostConstants';
import type { RemoteOwner } from '../shared/remote/constants';
import { scopedSessionVisibilitySql } from './agentOwnership';

export type SubagentRunStatus = SubagentRunStatusValue;

export interface SubagentRun {
  id: string;
  parentSessionId: string;
  sessionKey: string | null;
  childCoworkSessionId: string | null;
  agentId: string | null;
  task: string | null;
  label: string | null;
  status: SubagentRunStatus;
  createdAt: number;
  endedAt: number | null;
}

export interface SubagentRunWithParent extends SubagentRun {
  parentAgentId: string | null;
  parentTitle: string | null;
  parentUpdatedAt: number | null;
  callerAgentId: string | null;
  rootAgentId: string | null;
  promotedSessionId: string | null;
  updatedAt: number;
}

export interface ListSubagentRunsByAgentOptions {
  crossAgentOnly?: boolean;
}

export interface SearchDelegatedRunsOptions extends DelegatedRunFilter {
  /** Display names resolved against the visible agents by the main process. */
  matchingAgentIds?: string[];
}

interface SubagentRunWithParentRow {
  id: string;
  parent_session_id: string;
  session_key: string | null;
  child_cowork_session_id: string | null;
  agent_id: string | null;
  task: string | null;
  label: string | null;
  status: string;
  created_at: number;
  ended_at: number | null;
  parent_agent_id: string | null;
  parent_title: string | null;
  parent_updated_at: number | null;
  caller_agent_id: string | null;
  promoted_session_id: string | null;
}

const mapSubagentRunWithParentRow = (row: SubagentRunWithParentRow): SubagentRunWithParent => {
  const rootAgentId = row.parent_agent_id?.trim() || (row.parent_agent_id === null ? null : AgentId.Main);
  const callerAgentId = row.caller_agent_id?.trim() || rootAgentId;
  return {
    id: row.id,
    parentSessionId: row.parent_session_id,
    sessionKey: row.session_key,
    childCoworkSessionId: row.child_cowork_session_id,
    agentId: row.agent_id,
    task: row.task,
    label: row.label,
    status: row.status as SubagentRunStatus,
    createdAt: row.created_at,
    endedAt: row.ended_at,
    parentAgentId: row.parent_agent_id,
    parentTitle: row.parent_title,
    parentUpdatedAt: row.parent_updated_at,
    callerAgentId,
    rootAgentId,
    promotedSessionId: row.promoted_session_id ?? null,
    updatedAt: row.ended_at ?? row.created_at,
  };
};

export class SubagentRunStore {
  private db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  insertSubagentRun(
    run: Omit<SubagentRun, 'endedAt' | 'childCoworkSessionId'> & {
      childCoworkSessionId?: string | null;
      endedAt?: number | null;
    },
  ): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO subagent_runs (
          id, parent_session_id, session_key, child_cowork_session_id, agent_id, task, label, status, created_at, ended_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.id,
        run.parentSessionId,
        run.sessionKey ?? null,
        run.childCoworkSessionId ?? null,
        run.agentId ?? null,
        run.task ?? null,
        run.label ?? null,
        run.status,
        run.createdAt,
        run.endedAt ?? null,
      );
  }

  updateSubagentRunStatus(id: string, status: SubagentRunStatus, endedAt?: number | null): void {
    if (endedAt !== undefined) {
      this.db.prepare('UPDATE subagent_runs SET status = ?, ended_at = ? WHERE id = ?')
        .run(status, endedAt, id);
    } else {
      this.db.prepare('UPDATE subagent_runs SET status = ? WHERE id = ?')
        .run(status, id);
    }
  }

  updateSubagentRunSessionKey(id: string, sessionKey: string): void {
    this.db.prepare('UPDATE subagent_runs SET session_key = ? WHERE id = ?')
      .run(sessionKey, id);
  }

  updateSubagentRunChildSession(id: string, childCoworkSessionId: string | null): void {
    this.db.prepare('UPDATE subagent_runs SET child_cowork_session_id = ? WHERE id = ?')
      .run(childCoworkSessionId, id);
  }

  hasChildSession(childCoworkSessionId: string): boolean {
    return this.db.prepare('SELECT 1 FROM subagent_runs WHERE child_cowork_session_id = ? LIMIT 1')
      .get(childCoworkSessionId) !== undefined;
  }

  clearChildSessionReference(childCoworkSessionId: string): void {
    this.db.prepare('UPDATE subagent_runs SET child_cowork_session_id = NULL WHERE child_cowork_session_id = ?')
      .run(childCoworkSessionId);
  }

  listSubagentRuns(parentSessionId: string): SubagentRun[] {
    interface Row {
      id: string;
      parent_session_id: string;
      session_key: string | null;
      child_cowork_session_id: string | null;
      agent_id: string | null;
      task: string | null;
      label: string | null;
      status: string;
      created_at: number;
      ended_at: number | null;
    }

    const rows = this.db
      .prepare(`SELECT * FROM subagent_runs WHERE parent_session_id = ? ORDER BY created_at ASC`)
      .all(parentSessionId) as Row[];

    return rows.map((row) => ({
      id: row.id,
      parentSessionId: row.parent_session_id,
      sessionKey: row.session_key,
      childCoworkSessionId: row.child_cowork_session_id,
      agentId: row.agent_id,
      task: row.task,
      label: row.label,
      status: row.status as SubagentRunStatus,
      createdAt: row.created_at,
      endedAt: row.ended_at,
    }));
  }

  private hasBindingsTable(): boolean {
    return this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dsh_subagent_agent_bindings' LIMIT 1")
      .get() !== undefined;
  }

  private ensureDailyMemoryColumn(): void {
    const cols = this.db.pragma('table_info(subagent_runs)') as Array<{ name: string }>;
    if (!cols.some(col => col.name === 'daily_memory_recorded')) {
      this.db.exec('ALTER TABLE subagent_runs ADD COLUMN daily_memory_recorded INTEGER NOT NULL DEFAULT 0');
    }
  }

  private buildParentJoinSql(hasBindings: boolean): {
    selectExtra: string;
    joins: string;
    callerAgentExpr: string;
    params: string[];
  } {
    const rootAgentExpr = `COALESCE(NULLIF(TRIM(cs.agent_id), ''), '${AgentId.Main}')`;
    if (!hasBindings) {
      return {
        selectExtra: `
          ${rootAgentExpr} AS caller_agent_id,
          promoted.id AS promoted_session_id
        `,
        joins: `
          LEFT JOIN cowork_sessions cs ON cs.id = sr.parent_session_id
          LEFT JOIN cowork_sessions promoted ON promoted.id = sr.child_cowork_session_id
        `,
        callerAgentExpr: rootAgentExpr,
        params: [],
      };
    }
    const callerExpr = `COALESCE(NULLIF(TRIM(pb.target_agent_id), ''), ${rootAgentExpr})`;
    return {
      selectExtra: `
        ${callerExpr} AS caller_agent_id,
        promoted.id AS promoted_session_id
      `,
      joins: `
        LEFT JOIN cowork_sessions cs ON cs.id = sr.parent_session_id
        LEFT JOIN cowork_sessions promoted ON promoted.id = sr.child_cowork_session_id
        LEFT JOIN dsh_subagent_agent_bindings b ON sr.id = (? || b.child_session_id)
        LEFT JOIN dsh_subagent_agent_bindings pb ON pb.child_session_id = b.parent_dsh_session_id
      `,
      callerAgentExpr: callerExpr,
      params: [DSH_SESSION_ID_PREFIX],
    };
  }

  listSubagentRunsByAgent(
    agentId: string,
    limit: number,
    offset: number,
    actor?: RemoteOwner | null,
    options?: ListSubagentRunsByAgentOptions,
  ): SubagentRunWithParent[] {
    const access = scopedSessionVisibilitySql(this.db, actor, 'cs');
    const hasBindings = this.hasBindingsTable();
    const joinParts = this.buildParentJoinSql(hasBindings);
    const crossAgentOnly = options?.crossAgentOnly === true;
    const targetExpr = `COALESCE(NULLIF(TRIM(sr.agent_id), ''), '${AgentId.Main}')`;
    const rootExpr = `COALESCE(NULLIF(TRIM(cs.agent_id), ''), '${AgentId.Main}')`;
    const crossAgentSql = crossAgentOnly
      ? `AND cs.id IS NOT NULL AND promoted.id IS NULL AND ${targetExpr} != ${rootExpr} AND ${targetExpr} != ${joinParts.callerAgentExpr}`
      : '';
    const rows = this.db
      .prepare(`
        SELECT
          sr.*,
          cs.agent_id AS parent_agent_id,
          cs.title AS parent_title,
          cs.updated_at AS parent_updated_at,
          ${joinParts.selectExtra}
        FROM subagent_runs sr
        ${joinParts.joins}
        WHERE ${targetExpr} = ?
          AND ${actor === undefined ? '1=1' : 'cs.id IS NOT NULL'} AND ${access.sql}
          ${crossAgentSql}
        ORDER BY COALESCE(sr.ended_at, sr.created_at) DESC, sr.created_at DESC
        LIMIT ? OFFSET ?
      `)
      .all(...joinParts.params, agentId, ...access.parameters, limit, offset) as SubagentRunWithParentRow[];

    return rows.map(mapSubagentRunWithParentRow);
  }

  countSubagentRunsByAgent(
    agentId: string,
    actor?: RemoteOwner | null,
    options?: ListSubagentRunsByAgentOptions,
  ): number {
    const access = scopedSessionVisibilitySql(this.db, actor, 'cs');
    const hasBindings = this.hasBindingsTable();
    const joinParts = this.buildParentJoinSql(hasBindings);
    const crossAgentOnly = options?.crossAgentOnly === true;
    const targetExpr = `COALESCE(NULLIF(TRIM(sr.agent_id), ''), '${AgentId.Main}')`;
    const rootExpr = `COALESCE(NULLIF(TRIM(cs.agent_id), ''), '${AgentId.Main}')`;
    const crossAgentSql = crossAgentOnly
      ? `AND cs.id IS NOT NULL AND promoted.id IS NULL AND ${targetExpr} != ${rootExpr} AND ${targetExpr} != ${joinParts.callerAgentExpr}`
      : '';
    const row = this.db
      .prepare(`
        SELECT COUNT(*) AS count
        FROM subagent_runs sr
        ${joinParts.joins}
        WHERE ${targetExpr} = ?
          AND ${actor === undefined ? '1=1' : 'cs.id IS NOT NULL'} AND ${access.sql}
          ${crossAgentSql}
      `)
      .get(...joinParts.params, agentId, ...access.parameters) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  searchCrossAgentSubagentRuns(
    query: string,
    limit: number,
    actor?: RemoteOwner | null,
    allowedAgentIds?: string[],
    options: SearchDelegatedRunsOptions = {},
  ): SubagentRunWithParent[] {
    const access = scopedSessionVisibilitySql(this.db, actor, 'cs');
    const hasBindings = this.hasBindingsTable();
    const joinParts = this.buildParentJoinSql(hasBindings);
    const targetExpr = `COALESCE(NULLIF(TRIM(sr.agent_id), ''), '${AgentId.Main}')`;
    const rootExpr = `COALESCE(NULLIF(TRIM(cs.agent_id), ''), '${AgentId.Main}')`;
    const trimmedQuery = query.trim();
    const escapedQuery = trimmedQuery.replace(/[\\%_]/g, '\\$&');
    const likePattern = `%${escapedQuery}%`;
    const conditions: string[] = [];
    const searchParams: (string | number)[] = [];
    if (trimmedQuery) {
      const matches = [
        "COALESCE(sr.label, '') LIKE ? ESCAPE '\\'",
        "COALESCE(sr.task, '') LIKE ? ESCAPE '\\'",
        "COALESCE(cs.title, '') LIKE ? ESCAPE '\\'",
      ];
      searchParams.push(likePattern, likePattern, likePattern);
      if (options.matchingAgentIds?.length) {
        const ids = JSON.stringify(options.matchingAgentIds);
        matches.push(`${targetExpr} IN (SELECT value FROM json_each(?))`,
          `${joinParts.callerAgentExpr} IN (SELECT value FROM json_each(?))`);
        searchParams.push(ids, ids);
      }
      conditions.push(`(${matches.join(' OR ')})`);
    }
    if (options.status !== undefined) {
      conditions.push('sr.status = ?');
      searchParams.push(options.status);
    }
    if (options.updatedSince !== undefined) {
      conditions.push('COALESCE(sr.ended_at, sr.created_at) >= ?');
      searchParams.push(options.updatedSince);
    }
    const normalizedAllowed = Array.isArray(allowedAgentIds)
      ? Array.from(new Set(allowedAgentIds.map(id => id.trim()).filter(Boolean)))
      : null;
    if (normalizedAllowed && normalizedAllowed.length === 0) return [];
    const allowedSql = normalizedAllowed
      ? `AND ${targetExpr} IN (${normalizedAllowed.map(() => '?').join(', ')})`
      : '';
    const allowedParams = normalizedAllowed ?? [];
    const size = Number.isFinite(limit)
      ? Math.max(1, Math.min(COWORK_SESSION_FILTER_DEFAULT_LIMIT, Math.floor(limit)))
      : 30;
    const rows = this.db
      .prepare(`
        SELECT
          sr.*,
          cs.agent_id AS parent_agent_id,
          cs.title AS parent_title,
          cs.updated_at AS parent_updated_at,
          ${joinParts.selectExtra}
        FROM subagent_runs sr
        ${joinParts.joins}
        WHERE cs.id IS NOT NULL
          AND promoted.id IS NULL
          AND ${access.sql}
          AND ${targetExpr} != ${rootExpr}
          AND ${targetExpr} != ${joinParts.callerAgentExpr}
          ${allowedSql}
          ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''}
        ORDER BY COALESCE(sr.ended_at, sr.created_at) DESC, sr.created_at DESC, sr.id DESC
        LIMIT ?
      `)
      .all(
        ...joinParts.params,
        ...access.parameters,
        ...allowedParams,
        ...searchParams,
        size,
      ) as SubagentRunWithParentRow[];

    return rows.map(mapSubagentRunWithParentRow);
  }

  getSubagentRunWithParent(id: string): SubagentRunWithParent | null {
    const hasBindings = this.hasBindingsTable();
    const joinParts = this.buildParentJoinSql(hasBindings);
    const row = this.db
      .prepare(`
        SELECT
          sr.*,
          cs.agent_id AS parent_agent_id,
          cs.title AS parent_title,
          cs.updated_at AS parent_updated_at,
          ${joinParts.selectExtra}
        FROM subagent_runs sr
        ${joinParts.joins}
        WHERE sr.id = ?
      `)
      .get(...joinParts.params, id) as SubagentRunWithParentRow | undefined;
    return row ? mapSubagentRunWithParentRow(row) : null;
  }

  listAgentIdsByParentSession(parentSessionId: string): string[] {
    const rows = this.db
      .prepare(`
        SELECT DISTINCT COALESCE(NULLIF(TRIM(agent_id), ''), '${AgentId.Main}') AS agent_id
        FROM subagent_runs
        WHERE parent_session_id = ?
      `)
      .all(parentSessionId) as Array<{ agent_id: string }>;
    return rows.map(r => r.agent_id);
  }

  markDailyMemoryRecorded(id: string): boolean {
    this.ensureDailyMemoryColumn();
    const result = this.db
      .prepare('UPDATE subagent_runs SET daily_memory_recorded = 1 WHERE id = ? AND COALESCE(daily_memory_recorded, 0) = 0')
      .run(id);
    return result.changes > 0;
  }

  getSubagentRun(id: string): SubagentRun | null {
    interface Row {
      id: string;
      parent_session_id: string;
      session_key: string | null;
      child_cowork_session_id: string | null;
      agent_id: string | null;
      task: string | null;
      label: string | null;
      status: string;
      created_at: number;
      ended_at: number | null;
    }

    const row = this.db
      .prepare('SELECT * FROM subagent_runs WHERE id = ?')
      .get(id) as Row | undefined;

    if (!row) return null;

    return {
      id: row.id,
      parentSessionId: row.parent_session_id,
      sessionKey: row.session_key,
      childCoworkSessionId: row.child_cowork_session_id,
      agentId: row.agent_id,
      task: row.task,
      label: row.label,
      status: row.status as SubagentRunStatus,
      createdAt: row.created_at,
      endedAt: row.ended_at,
    };
  }

  markMessagesPersisted(id: string): void {
    this.db.prepare('UPDATE subagent_runs SET messages_persisted = 1 WHERE id = ?')
      .run(id);
  }

  isMessagesPersisted(id: string): boolean {
    const row = this.db
      .prepare('SELECT messages_persisted FROM subagent_runs WHERE id = ?')
      .get(id) as { messages_persisted: number } | undefined;
    return row?.messages_persisted === 1;
  }

  getRunStatus(id: string): SubagentRunStatus | null {
    const row = this.db
      .prepare('SELECT status FROM subagent_runs WHERE id = ?')
      .get(id) as { status: string } | undefined;
    return (row?.status as SubagentRunStatus) ?? null;
  }

  deleteSubagentRunsByParent(parentSessionId: string): void {
    this.db.prepare('DELETE FROM subagent_runs WHERE parent_session_id = ?')
      .run(parentSessionId);
  }

  deleteSubagentRun(id: string): void {
    this.db.prepare('DELETE FROM subagent_runs WHERE id = ?')
      .run(id);
  }
}
