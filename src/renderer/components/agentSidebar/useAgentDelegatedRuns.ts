import { AgentId } from '@shared/agent/constants';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import { selectActiveDelegatedRun } from '../../store/selectors/coworkSelectors';
import { updateActiveDelegatedRun } from '../../store/slices/coworkSlice';
import {
  CoworkSessionStatusValue,
  SubagentSessionStatus,
  type SubagentSessionSummary,
} from '../../types/cowork';
import { getAgentDisplayNameById } from '../../utils/agentDisplay';
import { AgentSidebarIndicator, AgentSidebarItemKind, AgentSidebarPageSize } from './constants';
import type { AgentSidebarAgentSummary, AgentSidebarTaskNode } from './types';

const REFRESH_DEBOUNCE_MS = 180;

const normalizeAgentId = (agentId?: string | null): string => agentId?.trim() || AgentId.Main;

export const getDelegatedRunTimestamp = (run: Pick<SubagentSessionSummary, 'updatedAt' | 'endedAt' | 'createdAt'>): number => (
  run.updatedAt ?? run.endedAt ?? run.createdAt
);

export const deriveDelegatedRunDisplayTitle = (
  run: Pick<SubagentSessionSummary, 'label' | 'task' | 'parentTitle'>,
  fallbackTitle: string,
): string => {
  const label = run.label?.trim();
  if (label) return label;
  const firstTaskLine = run.task?.replace(/\r\n?/g, '\n').split('\n')[0]?.trim();
  if (firstTaskLine) return firstTaskLine;
  const parentTitle = run.parentTitle?.trim();
  if (parentTitle) return parentTitle;
  return fallbackTitle;
};

export const toDelegatedSidebarTaskNode = (
  run: SubagentSessionSummary,
  activeDelegatedRunId: string | null,
  fallbackTitle: string,
  names?: { callerAgentName?: string | null; rootAgentName?: string | null },
): AgentSidebarTaskNode => {
  const targetAgentId = normalizeAgentId(run.agentId);
  const status = run.status === SubagentSessionStatus.Running
    ? CoworkSessionStatusValue.Running
    : run.status === SubagentSessionStatus.Error
      ? CoworkSessionStatusValue.Error
      : CoworkSessionStatusValue.Completed;
  const updatedAt = getDelegatedRunTimestamp(run);
  return {
    id: run.id,
    agentId: targetAgentId,
    title: deriveDelegatedRunDisplayTitle(run, fallbackTitle),
    isScheduledTask: false,
    status,
    pinned: false,
    pinOrder: null,
    cwd: '',
    parentSessionId: run.parentSessionId,
    parentSessionTitle: run.parentTitle?.trim() || null,
    isForkedTask: false,
    forkGitBranch: null,
    imPlatform: null,
    isExternalDshSession: false,
    itemKind: AgentSidebarItemKind.DelegatedRun,
    delegatedRun: run,
    callerAgentId: run.callerAgentId ?? run.parentAgentId ?? null,
    callerAgentName: names?.callerAgentName ?? null,
    rootAgentId: run.rootAgentId ?? run.parentAgentId ?? null,
    rootAgentName: names?.rootAgentName ?? null,
    promotedSessionId: run.promotedSessionId ?? null,
    updatedAt,
    createdAt: run.createdAt,
    // Show live running spinner, never light up CompletedUnread dots on delegated targets.
    indicator: run.status === SubagentSessionStatus.Running
      ? AgentSidebarIndicator.Running
      : AgentSidebarIndicator.None,
    isSelected: activeDelegatedRunId === run.id,
  };
};

export const buildDelegatedTaskNode = (
  run: SubagentSessionSummary,
  activeDelegatedRunId: string | null,
  agents: Array<Pick<AgentSidebarAgentSummary, 'id' | 'name'>>,
): AgentSidebarTaskNode => {
  const callerId = run.callerAgentId ?? run.parentAgentId ?? AgentId.Main;
  const rootId = run.rootAgentId ?? run.parentAgentId ?? AgentId.Main;
  const callerName = getAgentDisplayNameById(callerId, agents) ?? callerId;
  return toDelegatedSidebarTaskNode(run, activeDelegatedRunId, buildDelegatedTaskFallbackTitle(callerName), {
    callerAgentName: callerName,
    rootAgentName: getAgentDisplayNameById(rootId, agents) ?? rootId,
  });
};

export const hasRunningDelegatedRuns = (runs: readonly SubagentSessionSummary[]): boolean => (
  runs.some(run => run.status === SubagentSessionStatus.Running)
);

export const mergeAgentSidebarTaskNodes = (
  sessionNodes: readonly AgentSidebarTaskNode[],
  delegatedNodes: readonly AgentSidebarTaskNode[],
): AgentSidebarTaskNode[] => {
  if (delegatedNodes.length === 0) return [...sessionNodes];
  if (sessionNodes.length === 0) return [...delegatedNodes];
  return [...sessionNodes, ...delegatedNodes].sort((a, b) => {
    const aTime = a.updatedAt || a.createdAt;
    const bTime = b.updatedAt || b.createdAt;
    if (bTime !== aTime) return bTime - aTime;
    return b.createdAt - a.createdAt;
  });
};

const mergeDelegatedRunLists = (
  current: readonly SubagentSessionSummary[],
  incoming: readonly SubagentSessionSummary[],
): SubagentSessionSummary[] => {
  const byId = new Map<string, SubagentSessionSummary>();
  current.forEach((run) => byId.set(run.id, run));
  incoming.forEach((run) => byId.set(run.id, run));
  return Array.from(byId.values()).sort((a, b) => {
    const aTime = getDelegatedRunTimestamp(a);
    const bTime = getDelegatedRunTimestamp(b);
    if (bTime !== aTime) return bTime - aTime;
    return b.createdAt - a.createdAt;
  });
};

export interface UseAgentDelegatedRunsResult {
  delegatedRunsByAgentId: Record<string, SubagentSessionSummary[]>;
  hasMoreDelegatedByAgentId: Record<string, boolean>;
  loadMoreDelegatedRuns: (agentId: string, nextVisibleLimit: number) => Promise<void>;
  refreshDelegatedRunsForAgent: (agentId: string) => Promise<void>;
  removeDelegatedRunPreview: (runId: string) => void;
  removeAgentDelegatedRuns: (agentId: string) => void;
}

export const useAgentDelegatedRuns = (
  enabledAgents: readonly AgentSidebarAgentSummary[],
  showDelegated: boolean,
): UseAgentDelegatedRunsResult => {
  const dispatch = useDispatch();
  const activeDelegatedRun = useSelector(selectActiveDelegatedRun);
  const activeDelegatedRunRef = useRef(activeDelegatedRun);
  activeDelegatedRunRef.current = activeDelegatedRun;

  const [delegatedRunsByAgentId, setDelegatedRunsByAgentId] = useState<
    Record<string, SubagentSessionSummary[]>
  >({});
  const [hasMoreDelegatedByAgentId, setHasMoreDelegatedByAgentId] = useState<Record<string, boolean>>({});

  const loadedAgentIdsRef = useRef(new Set<string>());
  const activeAgentIdsRef = useRef(new Set<string>());
  const runsByAgentRef = useRef(delegatedRunsByAgentId);
  runsByAgentRef.current = delegatedRunsByAgentId;
  const scopeVersionRef = useRef(0);

  const loadForAgent = useCallback(async (
    agentId: string,
    options: { limit?: number; offset?: number; replace?: boolean } = {},
  ) => {
    if (!showDelegated) return;
    const scopeVersion = scopeVersionRef.current;
    const limit = options.limit ?? AgentSidebarPageSize.Preview;
    const offset = options.offset ?? 0;
    const replace = options.replace ?? offset === 0;
    const result = await coworkService.listDelegatedRunsForAgent(agentId, limit, offset);
    if (!activeAgentIdsRef.current.has(agentId) || scopeVersion !== scopeVersionRef.current) return;
    if (!result.success) return;

    const incoming = result.runs ?? [];
    loadedAgentIdsRef.current.add(agentId);
    setDelegatedRunsByAgentId((previous) => ({
      ...previous,
      [agentId]: replace ? incoming : mergeDelegatedRunLists(previous[agentId] ?? [], incoming),
    }));
    setHasMoreDelegatedByAgentId((previous) => ({
      ...previous,
      [agentId]: Boolean(result.hasMore),
    }));

    const currentActive = activeDelegatedRunRef.current;
    if (currentActive && normalizeAgentId(currentActive.agentId) === agentId) {
      const updated = incoming.find(run => run.id === currentActive.id);
      // Promoted runs disappear from this projection. Only the parent can confirm deletion.
      if (updated) {
        dispatch(updateActiveDelegatedRun(updated));
      }
    }
  }, [dispatch, showDelegated]);

  useEffect(() => {
    if (!showDelegated) {
      scopeVersionRef.current += 1;
      loadedAgentIdsRef.current.clear();
      setDelegatedRunsByAgentId({});
      setHasMoreDelegatedByAgentId({});
      return;
    }
    scopeVersionRef.current += 1;
    loadedAgentIdsRef.current.clear();
  }, [showDelegated]);

  useEffect(() => {
    const activeIds = new Set(enabledAgents.map(agent => agent.id));
    activeAgentIdsRef.current = activeIds;

    for (const id of Array.from(loadedAgentIdsRef.current)) {
      if (!activeIds.has(id)) {
        loadedAgentIdsRef.current.delete(id);
      }
    }

    setDelegatedRunsByAgentId((previous) => {
      let changed = false;
      const next: Record<string, SubagentSessionSummary[]> = {};
      Object.entries(previous).forEach(([id, runs]) => {
        if (activeIds.has(id)) {
          next[id] = runs;
        } else {
          changed = true;
        }
      });
      return changed ? next : previous;
    });

    if (!showDelegated) return;
    enabledAgents.forEach((agent) => {
      if (loadedAgentIdsRef.current.has(agent.id)) return;
      void loadForAgent(agent.id, { replace: true });
    });
  }, [enabledAgents, loadForAgent, showDelegated]);

  useEffect(() => {
    if (!showDelegated) return undefined;
    const pendingAgents = new Set<string>();
    let refreshAll = false;
    let timer: number | null = null;

    const flush = () => {
      timer = null;
      const targets = refreshAll
        ? Array.from(activeAgentIdsRef.current)
        : Array.from(pendingAgents).filter(id => activeAgentIdsRef.current.has(id));
      pendingAgents.clear();
      refreshAll = false;

      targets.forEach((agentId) => {
        const currentCount = runsByAgentRef.current[agentId]?.length ?? 0;
        const limit = Math.max(AgentSidebarPageSize.Preview, currentCount);
        void loadForAgent(agentId, { limit, offset: 0, replace: true });
      });
    };

    const scheduleFlush = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(flush, REFRESH_DEBOUNCE_MS);
    };

    const unsubscribeSubagents = window.electron?.cowork?.onSubagentsChanged?.((payload) => {
      if (!payload.agentIds || payload.agentIds.length === 0) {
        refreshAll = true;
      } else {
        payload.agentIds.forEach(id => pendingAgents.add(normalizeAgentId(id)));
      }
      scheduleFlush();
    });

    const unsubscribeSessions = window.electron?.cowork?.onSessionsChanged?.((payload) => {
      if (payload?.deletedSessionIds && payload.deletedSessionIds.length > 0) {
        refreshAll = true;
        scheduleFlush();
      }
    });

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      unsubscribeSubagents?.();
      unsubscribeSessions?.();
    };
  }, [loadForAgent, showDelegated]);

  const loadMoreDelegatedRuns = useCallback(async (agentId: string, nextVisibleLimit: number) => {
    if (!showDelegated) return;
    const loadedCount = runsByAgentRef.current[agentId]?.length ?? 0;
    const hasMore = hasMoreDelegatedByAgentId[agentId] ?? false;
    if (loadedCount >= nextVisibleLimit || !hasMore) return;
    const limit = Math.max(AgentSidebarPageSize.ExpandBatch, nextVisibleLimit - loadedCount);
    await loadForAgent(agentId, { limit, offset: loadedCount, replace: false });
  }, [hasMoreDelegatedByAgentId, loadForAgent, showDelegated]);

  const refreshDelegatedRunsForAgent = useCallback(async (agentId: string) => {
    if (!showDelegated) return;
    const currentCount = runsByAgentRef.current[agentId]?.length ?? 0;
    await loadForAgent(agentId, {
      limit: Math.max(AgentSidebarPageSize.Preview, currentCount),
      offset: 0,
      replace: true,
    });
  }, [loadForAgent, showDelegated]);

  const removeDelegatedRunPreview = useCallback((runId: string) => {
    setDelegatedRunsByAgentId((previous) => {
      let changed = false;
      const next: Record<string, SubagentSessionSummary[]> = {};
      Object.entries(previous).forEach(([agentId, runs]) => {
        const filtered = runs.filter(run => run.id !== runId);
        if (filtered.length !== runs.length) {
          changed = true;
        }
        next[agentId] = filtered;
      });
      return changed ? next : previous;
    });
  }, []);

  const removeAgentDelegatedRuns = useCallback((agentId: string) => {
    loadedAgentIdsRef.current.delete(agentId);
    setDelegatedRunsByAgentId((previous) => {
      if (!Object.prototype.hasOwnProperty.call(previous, agentId)) return previous;
      const next = { ...previous };
      delete next[agentId];
      return next;
    });
    setHasMoreDelegatedByAgentId((previous) => {
      if (!Object.prototype.hasOwnProperty.call(previous, agentId)) return previous;
      const next = { ...previous };
      delete next[agentId];
      return next;
    });
  }, []);

  return {
    delegatedRunsByAgentId,
    hasMoreDelegatedByAgentId,
    loadMoreDelegatedRuns,
    refreshDelegatedRunsForAgent,
    removeDelegatedRunPreview,
    removeAgentDelegatedRuns,
  };
};

export const buildDelegatedTaskFallbackTitle = (callerName: string): string => (
  i18nService.t('delegatedRunFallbackTitle').replace('{agent}', callerName)
);

export const selectAgentsForDelegationDisplay = (state: RootState) => state.agent.agents;
