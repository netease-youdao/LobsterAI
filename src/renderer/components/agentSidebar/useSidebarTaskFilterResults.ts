import { COWORK_SESSION_FILTER_DEFAULT_LIMIT } from '@shared/cowork/sessionFilter';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { coworkService } from '../../services/cowork';
import {
  selectCompletedUnreadSessionIds,
  selectCoworkSessions,
  selectPendingPermissionSessionIds,
} from '../../store/selectors/coworkSelectors';
import type { CoworkSessionSummary, SubagentSessionSummary } from '../../types/cowork';
import {
  buildDelegatedRunFilter,
  buildSidebarTaskFilterQuery,
  isSidebarTaskFilterActive,
  reconcileSidebarTaskFilterResults,
  type SidebarTaskFilter,
  type SidebarTaskRuntimeState,
} from './taskFilter';
import { getDelegatedRunTimestamp } from './useAgentDelegatedRuns';

/** Coalesces bursts of session updates (a streaming turn) into one query. */
const REFRESH_DEBOUNCE_MS = 250;

export interface SidebarTaskFilterResults {
  sessions: CoworkSessionSummary[];
  delegatedRuns: SubagentSessionSummary[];
  isLoading: boolean;
  hasError: boolean;
}

const EMPTY_RESULTS: SidebarTaskFilterResults = { sessions: [], delegatedRuns: [], isLoading: false, hasError: false };

/**
 * Sessions matching the sidebar filter across all agents. Queries the main
 * process, then keeps the list in step with live session state.
 */
export const useSidebarTaskFilterResults = (filter: SidebarTaskFilter): SidebarTaskFilterResults => {
  const isActive = isSidebarTaskFilterActive(filter);
  const liveSessions = useSelector(selectCoworkSessions);
  const completedUnreadSessionIds = useSelector(selectCompletedUnreadSessionIds);
  const pendingPermissionSessionIds = useSelector(selectPendingPermissionSessionIds);
  const runtime = useMemo<SidebarTaskRuntimeState>(() => ({
    completedUnreadSessionIds: new Set(completedUnreadSessionIds),
    pendingPermissionSessionIds: new Set(pendingPermissionSessionIds),
  }), [completedUnreadSessionIds, pendingPermissionSessionIds]);
  // Refetch when any loaded session changes status or recency, not on every
  // unrelated Redux update.
  const liveSignature = useMemo(
    () => liveSessions.map(session => `${session.id}:${session.status}:${session.updatedAt}`).join('|'),
    [liveSessions],
  );
  const [queried, setQueried] = useState<CoworkSessionSummary[]>([]);
  const [runs, setRuns] = useState<SubagentSessionSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const requestIdRef = useRef(0);
  const lastQueriedFilterRef = useRef<SidebarTaskFilter | null>(null);

  useEffect(() => {
    if (!isActive) return undefined;
    const refresh = () => setRefreshKey(key => key + 1);
    const unsubscribeSessions = window.electron?.cowork?.onSessionsChanged?.(refresh);
    const unsubscribeRuns = filter.showDelegated === false ? undefined : window.electron?.cowork?.onSubagentsChanged?.(refresh);
    return () => {
      unsubscribeSessions?.();
      unsubscribeRuns?.();
    };
  }, [filter.showDelegated, isActive]);

  useEffect(() => {
    const requestId = ++requestIdRef.current;
    const now = Date.now();
    const query = isActive ? buildSidebarTaskFilterQuery(filter, runtime, now) : null;
    if (!query) {
      lastQueriedFilterRef.current = null;
      setQueried([]);
      setRuns([]);
      setIsLoading(false);
      setHasError(false);
      return undefined;
    }
    const isFilterChange = (
      lastQueriedFilterRef.current?.status !== filter.status
      || (lastQueriedFilterRef.current?.showScheduled !== false) !== (filter.showScheduled !== false)
      || (lastQueriedFilterRef.current?.showDelegated !== false) !== (filter.showDelegated !== false)
      || lastQueriedFilterRef.current?.time !== filter.time
    );
    setIsLoading(true);
    const runQuery = () => {
      lastQueriedFilterRef.current = filter;
      const runFilter = buildDelegatedRunFilter(filter, now);
      void Promise.all([
        coworkService.listFilteredSessions(query),
        runFilter ? coworkService.searchDelegatedRuns('', COWORK_SESSION_FILTER_DEFAULT_LIMIT, runFilter) : null,
      ]).then(([result, delegated]) => {
        if (requestId !== requestIdRef.current) return;
        const failed = !result.success || delegated?.success === false;
        if (failed) {
          console.warn('[CoworkSidebarFilter] failed to load filtered tasks:', result.error ?? delegated?.error);
        }
        setQueried(result.success ? result.sessions ?? [] : []);
        setRuns(delegated?.success ? delegated.runs ?? [] : []);
        setHasError(failed);
        setIsLoading(false);
      });
    };
    if (isFilterChange) {
      runQuery();
      return undefined;
    }
    const timer = window.setTimeout(runQuery, REFRESH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [filter, isActive, liveSignature, refreshKey, runtime]);

  return useMemo(() => {
    if (!isActive) return EMPTY_RESULTS;
    const runFilter = buildDelegatedRunFilter(filter);
    return {
      sessions: reconcileSidebarTaskFilterResults(queried, liveSessions, filter, runtime),
      delegatedRuns: runFilter ? runs.filter(run => (
        (!runFilter.status || run.status === runFilter.status)
        && (runFilter.updatedSince === undefined || getDelegatedRunTimestamp(run) >= runFilter.updatedSince)
      )) : [],
      isLoading,
      hasError,
    };
  }, [filter, hasError, isActive, isLoading, liveSessions, queried, runs, runtime]);
};
