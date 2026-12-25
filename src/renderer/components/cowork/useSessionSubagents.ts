import { useCallback, useEffect, useRef, useState } from 'react';

import { COWORK_TEMP_SESSION_ID_PREFIX } from '../../../shared/cowork/constants';
import { SubagentSessionStatus, type SubagentSessionSummary } from '../../types/cowork';

const POLL_INTERVAL_MS = 5_000;
type SubagentApi = Pick<Window['electron']['cowork'], 'listSubagentSessions' | 'onSubagentsChanged'>;

export function watchSessionSubagents(
  sessionId: string,
  api: SubagentApi,
  publish: (runs: SubagentSessionSummary[]) => void,
  visibility: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>,
) {
  let disposed = false;
  let loading = false;
  let dirty = false;

  // Events can arrive during a catalog sync (including from that sync itself).
  // Keep one trailing read for changes, but never queue timer ticks.
  const refresh = async () => {
    if (disposed) return;
    if (loading || visibility.hidden) {
      dirty = true;
      return;
    }
    dirty = false;
    loading = true;
    try {
      const result = await api.listSubagentSessions(sessionId);
      if (!disposed) publish(result.success && result.runs
        ? result.runs.map(run => ({ ...run, parentSessionId: sessionId }))
        : []);
    } catch {
      if (!disposed) publish([]);
    } finally {
      loading = false;
      if (dirty && !disposed) void refresh();
    }
  };

  const unsubscribe = api.onSubagentsChanged?.(event => {
    if (event.parentSessionId === sessionId) void refresh();
  });
  const onVisibility = () => {
    if (!visibility.hidden && dirty && !loading) void refresh();
  };
  visibility.addEventListener('visibilitychange', onVisibility);
  void refresh();
  return {
    sessionId,
    refresh,
    poll: () => { if (!loading) void refresh(); },
    dispose: () => {
      disposed = true;
      unsubscribe?.();
      visibility.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

export function useSessionSubagents(sessionId: string | undefined, panelOpen: boolean, parentRunning: boolean) {
  const [subagents, setSubagents] = useState<SubagentSessionSummary[]>([]);
  const [subagentsLoading, setLoading] = useState(false);
  const watcher = useRef<ReturnType<typeof watchSessionSubagents> | null>(null);

  useEffect(() => {
    setSubagents([]);
    const api = window.electron?.cowork;
    if (!sessionId || sessionId.startsWith(COWORK_TEMP_SESSION_ID_PREFIX) || !api) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const current = watchSessionSubagents(sessionId, api, runs => {
      setSubagents(previous => previous.length || runs.length ? runs : previous);
      setLoading(false);
    }, document);
    watcher.current = current;
    return () => {
      watcher.current = null;
      current.dispose();
    };
  }, [sessionId]);

  const shouldPoll = subagents.some(run => run.status === SubagentSessionStatus.Running)
    || (parentRunning && (panelOpen || !window.electron?.cowork?.onSubagentsChanged));
  useEffect(() => {
    if (!shouldPoll || !watcher.current) return;
    const timer = window.setInterval(watcher.current.poll, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [sessionId, shouldPoll]);

  const fetchSubagents = useCallback((target: string, options: { showLoading?: boolean } = {}) => {
    const current = watcher.current;
    if (!current || current.sessionId !== target) return;
    if (options.showLoading) setLoading(true);
    void current.refresh();
  }, []);
  return { subagents, subagentsLoading, fetchSubagents };
}
