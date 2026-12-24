import { ArrowPathIcon, ArrowTopRightOnSquareIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { TaskStatus } from '../../../scheduledTask/constants';
import type { ScheduledTask, ScheduledTaskRun } from '../../../scheduledTask/types';
import { collectSessionArtifacts, loadDetectedFileArtifact } from '../../services/artifactDetection';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import { type Artifact, isConversationPreview } from '../../types/artifact';
import type { CoworkMessage, CoworkSession } from '../../types/cowork';
import { showShellFailureToast } from '../../utils/localFileActions';
import AssistantTurnBlock from '../cowork/AssistantTurnBlock';
import { buildMediaTaskPresentations } from '../cowork/mediaTaskPresentation';
import {
  buildConversationTurns,
  buildDisplayItems,
  getTurnMessageIds,
} from '../cowork/messageDisplayUtils';
import UserMessageItem from '../cowork/UserMessageItem';
import RunDeliveryNotice from './RunDeliveryNotice';
import { openScheduledConversation, RunFollowUp } from './RunFollowUp';
import { formatDateTime, stripCronMetadataPrefix } from './utils';

interface RunSessionModalProps {
  /** Task name shown as the modal title instead of the raw session key. */
  taskName?: string | null;
  /** ISO start time of the run being viewed, shown under the title. */
  runStartedAt?: string | null;
  sessionId?: string | null;
  sessionKey?: string | null;
  runSummary?: string | null;
  runError?: string | null;
  run?: ScheduledTaskRun;
  task?: ScheduledTask;
  onClose: () => void;
}

/**
 * Display-only cleanup of a cron run transcript: strip the machine-routing
 * "[cron:...]" prefix from user prompts and drop back-to-back duplicates of
 * the same prompt (the wake message can be recorded twice by the gateway).
 */
function cleanRunMessages(messages: CoworkMessage[]): CoworkMessage[] {
  const cleaned: CoworkMessage[] = [];
  let previousUserText: string | null = null;
  for (const message of messages) {
    if (message.type !== 'user') {
      cleaned.push(message);
      previousUserText = null;
      continue;
    }
    const content = stripCronMetadataPrefix(message.content ?? '');
    const normalized = content.trim();
    if (previousUserText !== null && normalized === previousUserText) {
      continue;
    }
    previousUserText = normalized;
    cleaned.push(content === message.content ? message : { ...message, content });
  }
  return cleaned;
}

const MAX_RETRIES = 5;
const RETRY_INTERVAL_MS = 3000;

const RunSessionModal: React.FC<RunSessionModalProps> = ({
  taskName,
  runStartedAt,
  sessionId,
  sessionKey,
  runSummary,
  runError,
  run,
  task,
  onClose,
}) => {
  const running = run?.status === TaskStatus.Running;
  const statusOnly = Boolean(run && !running && !sessionId && !sessionKey && !runSummary && !runError);
  const [openingLiveSession, setOpeningLiveSession] = useState(false);
  const [liveSessionUnavailable, setLiveSessionUnavailable] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    setLiveSessionUnavailable(false);
    setOpeningLiveSession(false);
  }, [run?.id, running, sessionId]);
  useEffect(() => {
    if (run?.id && !running) void scheduledTaskService.refreshNotices([run.id]);
  }, [run?.id, running]);

  const handleOpenLiveSession = useCallback(async () => {
    if (openingLiveSession) return;
    const taskId = run?.taskId ?? task?.id;
    let targetSessionId = sessionId?.trim() || sessionKey?.trim() || null;
    setOpeningLiveSession(true);
    setLiveSessionUnavailable(false);
    try {
      if (!targetSessionId && taskId) {
        const result = await window.electron?.scheduledTasks?.resolveSession({ taskId });
        if (!mountedRef.current) return;
        targetSessionId = result?.success && result.session?.id ? result.session.id : null;
      }
      if (!targetSessionId) {
        if (mountedRef.current) setLiveSessionUnavailable(true);
        return;
      }
      const opened = await openScheduledConversation(targetSessionId, {
        isCurrent: () => mountedRef.current,
        onClose,
      });
      if (!opened && mountedRef.current) {
        setLiveSessionUnavailable(true);
      }
    } catch {
      if (mountedRef.current) setLiveSessionUnavailable(true);
    } finally {
      if (mountedRef.current) setOpeningLiveSession(false);
    }
  }, [onClose, openingLiveSession, run?.taskId, sessionId, sessionKey, task?.id]);
  const [session, setSession] = useState<CoworkSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelledRef = useRef(false);
  const runFallbackContent = useMemo(
    () => runSummary?.trim() || runError?.trim() || '',
    [runError, runSummary],
  );

  const loadSession = useCallback(async (isRetry = false): Promise<boolean> => {
    if (!isRetry) {
      setLoading(true);
      setError(null);
    }

    try {
      let loadedSession: CoworkSession | null = null;

      if (sessionId || sessionKey) {
        const result = await window.electron?.scheduledTasks?.resolveSession({
          sessionId,
          sessionKey,
          runId: run?.id,
        });
        if (result?.success && result.session) {
          const s = result.session;
          loadedSession = {
            ...s,
            messagesOffset: s.messagesOffset ?? 0,
            totalMessages: s.totalMessages ?? s.messages?.length ?? 0,
          };
        }
      }

      if (cancelledRef.current) return false;

      if (loadedSession) {
        setSession(loadedSession);
        setLoading(false);
        setError(null);
        return true;
      }
      if (runFallbackContent) {
        setSession(null);
        setLoading(false);
        setError(null);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, [run?.id, runFallbackContent, sessionId, sessionKey]);

  useEffect(() => {
    if (running || statusOnly) return;
    cancelledRef.current = false;

    const run = async () => {
      const success = await loadSession();
      if (cancelledRef.current) return;

      if (!success) {
        // Start polling retries
        setRetryCount(1);
      }
    };

    run();

    return () => {
      cancelledRef.current = true;
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [loadSession, running, statusOnly]);

  // Polling retry effect
  useEffect(() => {
    if (retryCount === 0 || retryCount > MAX_RETRIES || session) return;

    retryTimerRef.current = setTimeout(async () => {
      if (cancelledRef.current) return;
      const success = await loadSession(true);
      if (cancelledRef.current) return;

      if (!success) {
        if (retryCount >= MAX_RETRIES) {
          setLoading(false);
          setError(i18nService.t('scheduledTasksSessionNotSynced'));
        } else {
          setRetryCount(prev => prev + 1);
        }
      }
    }, RETRY_INTERVAL_MS);

    return () => {
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [retryCount, session, loadSession]);

  const handleManualRetry = async () => {
    setError(null);
    setLoading(true);
    setRetryCount(0);
    const success = await loadSession();
    if (!success) {
      setRetryCount(1);
    }
  };

  const cleanedMessages = useMemo(
    () => cleanRunMessages(session?.messages ?? []),
    [session?.messages],
  );
  const displayItems = useMemo(() => buildDisplayItems(cleanedMessages), [cleanedMessages]);
  const leadingTurnStartTimestamp = session?.leadingTurnStartTimestamp ?? null;
  const turns = useMemo(
    () => buildConversationTurns(displayItems, { leadingTurnStartTimestamp }),
    [displayItems, leadingTurnStartTimestamp],
  );
  const mediaTaskPresentations = useMemo(() => buildMediaTaskPresentations(turns), [turns]);

  // Detect deliverable file artifacts from the run transcript so the modal
  // shows the same end-of-turn file cards as the main session view.
  const [runArtifacts, setRunArtifacts] = useState<Artifact[]>([]);
  const sessionForArtifacts = session?.id ?? null;
  const sessionCwd = session?.cwd;
  useEffect(() => {
    if (!sessionForArtifacts || cleanedMessages.length === 0) {
      setRunArtifacts([]);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const detected = collectSessionArtifacts(cleanedMessages, sessionForArtifacts, sessionCwd);
        const loaded: Artifact[] = [];
        for (const artifact of detected) {
          if (cancelled) return;
          if (!artifact.filePath || !isConversationPreview(artifact)) continue;
          const hydrated = await loadDetectedFileArtifact(artifact, sessionCwd);
          if (hydrated) loaded.push(hydrated);
        }
        if (!cancelled) setRunArtifacts(loaded);
      } catch {
        if (!cancelled) setRunArtifacts([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cleanedMessages, sessionCwd, sessionForArtifacts]);

  // The modal has no artifact preview panel, so open files with the system
  // default application instead.
  const handleOpenArtifactPreview = useCallback((artifact: Artifact) => {
    if (!artifact.filePath) return;
    void (async () => {
      try {
        const result = await window.electron?.shell?.openPath(artifact.filePath!);
        if (!result?.success) {
          showShellFailureToast(result, 'openFileFailed');
        }
      } catch {
        showShellFailureToast(null, 'openFileFailed');
      }
    })();
  }, []);

  const runTimeLabel = useMemo(() => {
    if (!runStartedAt) return null;
    const date = new Date(runStartedAt);
    return Number.isFinite(date.getTime()) ? formatDateTime(date) : null;
  }, [runStartedAt]);

  const modal = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center"
      onClick={onClose}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60" />

      {/* Modal */}
      <div
        className="relative w-full max-w-3xl mx-4 max-h-[80vh] flex flex-col rounded-2xl shadow-2xl bg-background border border-border overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-border-subtle bg-surface/50 shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground truncate">
              {taskName?.trim() || session?.title || i18nService.t('scheduledTasksViewSession')}
            </h3>
            {runTimeLabel && (
              <p className="mt-0.5 text-xs text-secondary">
                {i18nService.t('scheduledTasksRunAtTime').replace('{time}', runTimeLabel)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 p-1 rounded-lg text-secondary hover:bg-surface-raised transition-colors"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto">
          {run && <RunDeliveryNotice key={run.id} run={run} task={task} />}
          {running && (
            <div className="flex flex-col items-center justify-center gap-3 py-16">
              <span
                aria-hidden="true"
                className="h-5 w-5 animate-spin rounded-full border-2 border-accent border-t-transparent"
              />
              <p className="text-sm text-secondary">{i18nService.t('scheduledTasksStatusRunning')}</p>
              {(sessionId || sessionKey || run?.taskId || task?.id) && (
                <button
                  type="button"
                  disabled={openingLiveSession}
                  onClick={() => void handleOpenLiveSession()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:opacity-50"
                >
                  <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
                  {i18nService.t('scheduledTasksOpenInConversation')}
                </button>
              )}
              {liveSessionUnavailable && (
                <p className="text-xs text-secondary">{i18nService.t('scheduledTasksSessionNotReady')}</p>
              )}
            </div>
          )}
          {statusOnly && (
            <p className="py-12 text-center text-sm text-secondary">
              {i18nService.t('scheduledNoBody')}
            </p>
          )}
          {loading && !running && !statusOnly && (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <svg className="w-5 h-5 animate-spin text-secondary" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="opacity-25" />
                <path d="M4 12a8 8 0 018-8" stroke="currentColor" strokeWidth="4" strokeLinecap="round" className="opacity-75" />
              </svg>
              <span className="text-sm text-secondary">
                {retryCount > 0
                  ? `${i18nService.t('scheduledTasksSessionSyncing')} (${retryCount}/${MAX_RETRIES})`
                  : i18nService.t('loading')}
              </span>
            </div>
          )}

          {error && (
            <div className="flex flex-col items-center justify-center py-16 gap-3">
              <span className="text-sm text-secondary">{error}</span>
              <button
                type="button"
                onClick={handleManualRetry}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg text-foreground hover:bg-surface-raised transition-colors"
              >
                <ArrowPathIcon className="w-3.5 h-3.5" />
                {i18nService.t('scheduledTasksSessionRetry')}
              </button>
            </div>
          )}

          {!loading && !error && turns.length === 0 && runFallbackContent && (
            <div className="px-10 py-8">
              <div className="whitespace-pre-wrap break-words text-sm leading-7 text-foreground">
                {runFallbackContent}
              </div>
            </div>
          )}

          {!loading && !error && turns.length === 0 && !runFallbackContent && (
            <div className="flex items-center justify-center py-16">
              <span className="text-sm text-secondary">
                {i18nService.t('scheduledTasksNoRuns')}
              </span>
            </div>
          )}

          {!loading && !error && turns.length > 0 && (
            <div className="py-2">
              {turns.map((turn) => {
                const showAssistantBlock = turn.assistantItems.length > 0;
                const turnMessageIds = getTurnMessageIds(turn);
                const turnArtifacts = runArtifacts.filter(
                  artifact => turnMessageIds.has(artifact.messageId),
                );

                return (
                  <React.Fragment key={turn.id}>
                    {turn.userMessage && (
                      <UserMessageItem message={turn.userMessage} skills={[]} />
                    )}
                    {showAssistantBlock && (
                      <AssistantTurnBlock
                        turn={turn}
                        mediaTaskPresentations={mediaTaskPresentations}
                        artifacts={turnArtifacts}
                        localServiceDirectory={sessionCwd}
                        onOpenArtifactPreview={handleOpenArtifactPreview}
                        showActivityIndicator={false}
                        showCopyButtons={true}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
        {run?.status === TaskStatus.Success && <RunFollowUp key={run.id} runId={run.id} onClose={onClose} />}
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return modal;
  }

  return createPortal(modal, document.body);
};

export default RunSessionModal;
