import {
  ArrowTopRightOnSquareIcon,
  ArrowUpRightIcon,
  ChatBubbleLeftRightIcon,
} from '@heroicons/react/24/outline';
import { AgentId } from '@shared/agent/constants';
import type { CoworkBrowserAnnotationMessageBatch } from '@shared/cowork/browserAnnotations';
import type { CoworkLocalInput } from '@shared/cowork/inputAttachments';
import type { CoworkSelectedTextSnippet } from '@shared/cowork/selectedText';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import type { CoworkStagedAttachmentInput } from '../../../shared/attachments/types';
import { agentService } from '../../services/agent';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import type { RootState } from '../../store';
import { dismissDeletedDelegatedRun, updateActiveDelegatedRun } from '../../store/slices/coworkSlice';
import {
  CoworkCollaborationMode,
  type CoworkCollaborationMode as CoworkCollaborationModeType,
  type CoworkImageAttachment,
  type CoworkMessage,
  SubagentSessionStatus,
  type SubagentSessionSummary,
} from '../../types/cowork';
import type { MediaAttachmentRef } from '../../types/mediaGeneration';
import { getAgentDisplayNameById } from '../../utils/agentDisplay';
import { getSubagentDisplayName } from '../../utils/subagentDisplay';
import ComposeIcon from '../icons/ComposeIcon';
import LoadingIcon from '../icons/LoadingIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import { MAC_TRAFFIC_LIGHT_INSET_CLASS } from '../window/windowZoom';
import ConversationTurnsView from './ConversationTurnsView';
import CoworkPromptInput from './CoworkPromptInput';
import {
  COWORK_DETAIL_CONTENT_CLASS,
  COWORK_DETAIL_GUTTER_CLASS,
} from './messageDisplayUtils';
import { requestSubagentSelection } from './pendingSubagentSelection';

const HISTORY_POLL_INTERVAL_MS = 5_000;

export interface DelegatedRunDetailViewProps {
  run: SubagentSessionSummary;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  onManageSkills?: () => void;
  onManageKits?: () => void;
  updateBadge?: React.ReactNode;
}

const DelegatedRunDetailView: React.FC<DelegatedRunDetailViewProps> = ({
  run,
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  onManageSkills,
  onManageKits,
  updateBadge,
}) => {
  const dispatch = useDispatch();
  const agents = useSelector((state: RootState) => state.agent.agents);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const defaultWorkingDirectory = useSelector((state: RootState) => state.cowork.config.workingDirectory);
  const [messages, setMessages] = useState<CoworkMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [isPromoting, setIsPromoting] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const previousMessageCountRef = useRef(0);

  const isMac = window.electron?.platform === 'darwin';
  const isWindows = window.electron?.platform === 'win32';

  const targetAgentId = run.agentId?.trim() || AgentId.Main;
  const targetAgent = useMemo(
    () => agents.find(agent => agent.id === targetAgentId) ?? null,
    [agents, targetAgentId],
  );
  const effectiveWorkingDirectory = targetAgent?.workingDirectory?.trim() || defaultWorkingDirectory || '';
  const callerAgentId = run.callerAgentId?.trim() || run.parentAgentId?.trim() || AgentId.Main;
  const rootAgentId = run.rootAgentId?.trim() || run.parentAgentId?.trim() || AgentId.Main;
  const callerAgentName = getAgentDisplayNameById(callerAgentId, agents) ?? callerAgentId;
  const rootAgentName = getAgentDisplayNameById(rootAgentId, agents) ?? rootAgentId;
  const displayTitle = getSubagentDisplayName(run, agents);
  const parentTitle = run.parentTitle?.trim() || i18nService.t('delegatedRunSourceFallback');
  const isChainedDelegation = callerAgentId !== rootAgentId;
  const isRunning = run.status === SubagentSessionStatus.Running;
  const isError = run.status === SubagentSessionStatus.Error;

  const fetchHistory = useCallback(async (showLoading = false) => {
    if (!run.parentSessionId) return;
    if (showLoading) {
      setLoading(true);
    }
    try {
      const result = await window.electron?.cowork?.getSubTaskHistory({
        parentSessionId: run.parentSessionId,
        agentId: run.id,
        sessionKey: run.sessionKey ?? undefined,
      });
      if (result?.success && result.messages) {
        setMessages(result.messages as CoworkMessage[]);
      }
    } finally {
      setLoading(false);
    }
  }, [run.id, run.parentSessionId, run.sessionKey]);

  const fetchStatus = useCallback(async () => {
    if (!run.parentSessionId) return;
    try {
      const result = await window.electron?.cowork?.listSubagentSessions(run.parentSessionId);
      if (!result?.success || !result.runs) return;
      const matched = result.runs.find(item => item.id === run.id);
      if (!matched) {
        dispatch(dismissDeletedDelegatedRun(run.id));
        return;
      }
      dispatch(updateActiveDelegatedRun({
        id: run.id,
        status: matched.status,
        endedAt: matched.endedAt,
        promotedSessionId: matched.childCoworkSessionId ?? null,
      }));
    } catch {
      // Keep the last known status; history may still be readable.
    }
  }, [dispatch, run.id, run.parentSessionId]);

  useEffect(() => {
    setMessages([]);
    previousMessageCountRef.current = 0;
    void fetchHistory(true);
    void fetchStatus();
  }, [fetchHistory, fetchStatus, run.id, run.status]);

  useEffect(() => {
    if (!isRunning) return undefined;
    const timer = window.setInterval(() => {
      void fetchHistory();
      void fetchStatus();
    }, HISTORY_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [fetchHistory, fetchStatus, isRunning]);

  useEffect(() => {
    const unsubscribe = window.electron?.cowork?.onSubagentsChanged?.((payload) => {
      if (payload.parentSessionId !== run.parentSessionId && payload.runId !== run.id) return;
      void fetchHistory();
      void fetchStatus();
    });
    return () => {
      unsubscribe?.();
    };
  }, [fetchHistory, fetchStatus, run.id, run.parentSessionId]);

  useEffect(() => {
    if (messages.length <= previousMessageCountRef.current || !scrollContainerRef.current) {
      previousMessageCountRef.current = messages.length;
      return;
    }
    scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
    previousMessageCountRef.current = messages.length;
  }, [messages]);

  const effectiveMessages = useMemo(() => {
    if (messages.length > 0 || !run.task?.trim()) return messages;
    return [{
      id: 'synthetic-delegated-task',
      type: 'user' as const,
      content: run.task,
      timestamp: run.createdAt,
    }] as CoworkMessage[];
  }, [messages, run.createdAt, run.task]);

  const handleOpenSourceSession = useCallback(async () => {
    if (!run.parentSessionId) return;
    try {
      if (rootAgentId !== currentAgentId) {
        agentService.switchAgent(rootAgentId, { targetSessionId: run.parentSessionId });
        await coworkService.loadSessions(rootAgentId);
      }
      await coworkService.loadSession(run.parentSessionId, {
        beforeApply: () => requestSubagentSelection(run),
      });
    } finally {
      coworkService.finishSessionNavigation(run.parentSessionId);
    }
  }, [currentAgentId, rootAgentId, run]);

  const handleIndependentConversation = async () => {
    if (isRunning || isPromoting) return;
    setIsPromoting(true);
    try {
      if (run.promotedSessionId) {
        await coworkService.loadSession(run.promotedSessionId);
        return;
      }
      await coworkService.promoteDelegatedRun({ parentSessionId: run.parentSessionId, runId: run.id });
    } finally {
      setIsPromoting(false);
    }
  };

  const handlePromptSubmit = useCallback(async (
    prompt: string,
    skillPrompt?: string,
    imageAttachments?: CoworkImageAttachment[],
    mediaReferences?: MediaAttachmentRef[],
    selectedTextSnippets?: CoworkSelectedTextSnippet[],
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[],
    collaborationMode: CoworkCollaborationModeType = CoworkCollaborationMode.Default,
    localInput?: CoworkLocalInput,
    _titleInput?: string,
    stagedAttachments?: CoworkStagedAttachmentInput[],
    submissionId?: string,
  ): Promise<boolean> => {
    const trimmed = prompt.trim();
    const hasAttachments = (imageAttachments?.length ?? 0) > 0 || (stagedAttachments?.length ?? 0) > 0;
    if ((!trimmed && !hasAttachments) || isRunning || isPromoting) return false;
    setIsPromoting(true);
    try {
      const { session } = await coworkService.promoteDelegatedRun({
        parentSessionId: run.parentSessionId,
        runId: run.id,
        initialPrompt: trimmed,
      });
      if (!session) return false;

      await coworkService.continueSession({
        sessionId: session.id,
        prompt: trimmed,
        systemPrompt: skillPrompt,
        collaborationMode,
        imageAttachments,
        stagedAttachments,
        mediaReferences,
        selectedTextSnippets,
        browserAnnotations,
        localInput,
        submissionId,
      });
      return true;
    } finally {
      setIsPromoting(false);
    }
  }, [isPromoting, isRunning, run.id, run.parentSessionId]);

  const sourceLinkLabel = isChainedDelegation
    ? i18nService.t('delegatedRunHeaderChainFrom')
      .replace('{caller}', callerAgentName)
      .replace('{rootAgent}', rootAgentName)
      .replace('{parentTitle}', parentTitle)
    : i18nService.t('delegatedRunHeaderFrom')
      .replace('{caller}', callerAgentName)
      .replace('{parentTitle}', parentTitle);

  return (
    <div className="relative z-10 flex h-full flex-1 flex-col overflow-hidden bg-transparent">
      {/* Single-row calm titlebar matching CoworkSessionDetail */}
      <div
        data-skin-session-titlebar="true"
        className="draggable relative z-30 flex h-12 shrink-0 items-center justify-between bg-background px-4"
      >
        <div className="relative flex h-full min-w-0 flex-1 items-center gap-2">
          {isSidebarCollapsed && !isWindows && (
            <div className={`non-draggable flex shrink-0 items-center gap-1 ${isMac ? MAC_TRAFFIC_LIGHT_INSET_CLASS : ''}`}>
              <button
                type="button"
                onClick={onToggleSidebar}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
                aria-label={i18nService.t('expand')}
              >
                <SidebarToggleIcon className="h-4 w-4" isCollapsed />
              </button>
              <button
                type="button"
                onClick={onNewChat}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
                aria-label={i18nService.t('myAgentSidebarNewTask')}
              >
                <ComposeIcon className="h-4 w-4" />
              </button>
              {updateBadge}
            </div>
          )}

          <div className="flex min-w-0 max-w-[360px] items-center">
            <h1 className="truncate text-sm font-medium leading-5 text-foreground">
              {displayTitle}
            </h1>
          </div>

          <div className="non-draggable ml-auto flex min-w-0 shrink items-center gap-1.5 pl-4">
            {isRunning && (
              <span className="inline-flex shrink-0 items-center gap-1.5 px-1.5 text-xs text-secondary">
                <LoadingIcon className="h-3 w-3 animate-spin" aria-hidden="true" />
                {i18nService.t('subagentPanelRunning')}
              </span>
            )}
            {isError && (
              <span className="shrink-0 px-1.5 text-xs text-red-500">
                {i18nService.t('subagentError')}
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleOpenSourceSession()}
              title={i18nService.t('delegatedRunOpenSource')}
              className="inline-flex min-w-0 max-w-[340px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
            >
              <span className="truncate">{sourceLinkLabel}</span>
              <ArrowUpRightIcon className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => void handleIndependentConversation()}
              disabled={isRunning || isPromoting}
              title={isRunning ? i18nService.t('delegatedRunPromoteWaitRunning') : undefined}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors enabled:hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isPromoting
                ? <LoadingIcon className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                : <ChatBubbleLeftRightIcon className="h-3.5 w-3.5" aria-hidden="true" />}
              {i18nService.t(run.promotedSessionId ? 'delegatedRunViewPromoted' : 'delegatedRunPromoteAction')}
            </button>
          </div>
        </div>
      </div>

      {/* Full-width transcript */}
      <div
        ref={scrollContainerRef}
        className={`min-h-0 flex-1 overflow-y-auto ${COWORK_DETAIL_GUTTER_CLASS}`}
      >
        <div className={COWORK_DETAIL_CONTENT_CLASS}>
          {loading ? (
            <div className="flex h-48 items-center justify-center gap-2 text-sm text-secondary">
              <LoadingIcon className="h-4 w-4 animate-spin" aria-hidden="true" />
              {i18nService.t('loading')}
            </div>
          ) : (
            <ConversationTurnsView
              scrollContainerRef={scrollContainerRef}
              messages={effectiveMessages}
              isStreaming={isRunning}
              readOnly
              className="py-4"
            />
          )}
        </div>
      </div>

      {/* Bottom native CoworkPromptInput (or calm running status strip) */}
      <div className={`shrink-0 pb-4 pt-2 ${COWORK_DETAIL_GUTTER_CLASS}`}>
        <div className={COWORK_DETAIL_CONTENT_CLASS}>
          {isRunning ? (
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-xs text-secondary shadow-subtle">
              <div className="flex min-w-0 items-center gap-2">
                <LoadingIcon className="h-3.5 w-3.5 shrink-0 animate-spin text-secondary" aria-hidden="true" />
                <span className="truncate">
                  {i18nService.t('delegatedRunRunningNotice').replace('{caller}', callerAgentName)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleOpenSourceSession()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-medium text-foreground transition-colors hover:bg-surface-raised"
              >
                {i18nService.t('delegatedRunOpenSource')}
                <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 text-secondary" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <CoworkPromptInput
              onSubmit={handlePromptSubmit}
              isStreaming={isPromoting}
              disabled={isPromoting}
              placeholder={i18nService.t('delegatedRunLazyForkPlaceholder')}
              size="large"
              showModelSelector
              showReadOnlyContext
              enablePageFileDrop
              readOnlyContextTrailingText={i18nService.t('aiGeneratedDisclaimer')}
              workingDirectory={effectiveWorkingDirectory}
              draftKeyOverride={`delegated:${run.id}`}
              onManageSkills={onManageSkills}
              onManageKits={onManageKits}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default DelegatedRunDetailView;
