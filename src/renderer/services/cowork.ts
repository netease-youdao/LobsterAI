import { classifyErrorKey } from '../../common/coworkErrorClassify';
import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
} from '../../common/coworkSystemMessages';
import type { OpenClawSessionPatch } from '../../common/openclawSession';
import { UsageFailureCode } from '../../shared/analytics/usage';
import {
  type CoworkBtwAbortRequest,
  CoworkBtwStatus,
  type CoworkBtwSubmitRequest,
  normalizeCoworkBtwQuestion,
} from '../../shared/cowork/btw';
import {
  COWORK_MESSAGE_PAGE_SIZE,
  COWORK_SESSION_PAGE_SIZE,
  CoworkContextUsageRefreshMode,
  type CoworkContextUsageRefreshMode as CoworkContextUsageRefreshModeType,
  CoworkContextUsageSource,
  type CoworkMemoryStatusFilter,
  CoworkOnboardingMessageKind,
  CoworkSessionErrorCode,
  CoworkSubmissionReceiptState,
  desktopSubmissionMessageId,
  getPersistedCoworkSessionId,
} from '../../shared/cowork/constants';
import { type DesktopStopTarget, DesktopStopTiming } from '../../shared/cowork/desktopStop';
import {
  type CoworkGoalActionRequest,
  CoworkGoalErrorCode,
  CoworkGoalStatus,
  normalizeCoworkGoal,
} from '../../shared/cowork/goal';
import type { CoworkTurnUsage } from '../../shared/cowork/llmTurnUsage';
import type {
  CoworkMessageEditRequest,
  CoworkMessageEditResult,
  CoworkMessageVersionSwitchRequest,
} from '../../shared/cowork/messageEdit';
import type { CoworkMessageRailIndexItem } from '../../shared/cowork/rail';
import type { CoworkSelectedTextSnippet } from '../../shared/cowork/selectedText';
import type { CoworkSessionFilterQuery, DelegatedRunFilter } from '../../shared/cowork/sessionFilter';
import {
  type CoworkSteerRequest,
  CoworkSteerStatus,
} from '../../shared/cowork/steer';
import { isDshApprovalRequestId } from '../../shared/dshEngine/hostConstants';
import { MediaProtocol } from '../../shared/media/constants';
import type { ModelPresetId } from '../../shared/modelPresets/constants';
import {
  OpenClawEnginePhase,
  OpenClawLoopbackRepairOutcome,
} from '../../shared/openclawEngine/constants';
import type { ModelThinkingLevel } from '../../shared/providers/modelThinking';
import type { RemoteSettingsState } from '../../shared/remote/constants';
import { CoworkUiEvent } from '../components/cowork/constants';
import {
  getSessionRestoreWindow,
  sessionViewportStore,
} from '../components/cowork/conversationSessionScrollState';
import { clearHeightCache } from '../components/cowork/LazyRenderTurn';
import { hasPendingConversationSearch } from '../components/cowork/pendingConversationSearch';
import {
  hasTrailingRecoveryRequiredMessage,
  resolveSessionRecoveryPresentation,
  SESSION_RECOVERY_NOTICE_HIGHLIGHT_EVENT,
} from '../components/cowork/sessionRecoveryPresentation';
import {
  APP_SHOW_TOAST_EVENT,
  type ToastEventDetail,
  ToastTone,
} from '../components/Toast';
import { store } from '../store';
import { sameAccountContext } from '../store/accountSessionBoundary';
import { clearSessionArtifacts } from '../store/slices/artifactSlice';
import {
  addMessage,
  addPendingSteer,
  addSession,
  appendBtwEntry,
  appendNewerMessages,
  appendSessions,
  applyRemoteCompletionRead,
  clearCurrentSession,
  clearPendingPermissions,
  deleteSession as deleteSessionAction,
  deleteSessions as deleteSessionsAction,
  dequeuePendingPermission,
  endStopRequest,
  enqueuePendingPermission,
  finishSessionNavigation as finishSessionNavigationAction,
  invalidateEditedHistory,
  markCompactionNotified,
  openBtwThread,
  prependMessages,
  setAgentSessions,
  setConfig,
  setContextCompacting,
  setContextMaintenance,
  setContextUsage,
  setCurrentSession,
  setHasMoreSessions,
  setMessageRailIndex,
  setMessageRailIndexLoading,
  setMessageTurnUsage,
  setMessageWindow,
  setOpenClawRepairing,
  setPermissionSubmissionState,
  setRemoteManaged,
  setSessions,
  setStreaming,
  settleBtwEntry,
  updateCurrentSessionModelOverride,
  updateCurrentSessionRecoveryTokens,
  updateMessageContent,
  updatePendingPermissionState,
  updateSessionGoal,
  updateSessionPinned,
  updateSessionPlanState,
  updateSessionStatus,
  updateSessionTitle,
  updateToolUseMediaStatus,
} from '../store/slices/coworkSlice';
import { FollowUpPhase, markFollowUpUnsent, setFollowUpPhase } from '../store/slices/followUpSlice';
import { clearParentSideChats } from '../store/slices/sideChatSlice';
import { clearActiveSkills, setActiveSkillIds } from '../store/slices/skillSlice';
import type {
  CoworkConfigUpdate,
  CoworkContextUsage,
  CoworkContinueOptions,
  CoworkForkSessionOptions,
  CoworkMemoryStats,
  CoworkPermissionResult,
  CoworkSession,
  CoworkSessionContentSearchResult,
  CoworkSessionListResult,
  CoworkStartOptions,
  CoworkUserMemoryEntry,
  OpenClawEngineStatus,
  OpenClawGatewayRepairResult,
  OpenClawLoopbackRepairResult,
  OpenClawSessionPolicyConfig,
  SubagentSessionSummary,
} from '../types/cowork';
import { CoworkSessionStatusValue } from '../types/cowork';
import { getGoalStatusToast } from '../utils/goalSummary';
import { clearSettledMessageMarkdown } from '../utils/settledMessageMarkdown';
import { accountBoundRequest } from './accountBoundRequest';
import { agentService } from './agent';
import { CoworkQueuedFollowUpCoordinator } from './coworkQueuedFollowUpCoordinator';
import {
  getPreservedMessageWindow,
  shouldReloadCurrentSessionForChange,
} from './coworkSessionRefreshPolicy';
import { displayedStopTarget } from './desktopStop';
import { i18nService } from './i18n';
import { restoreNativeQuestionPermissions } from './nativeQuestionRecovery';
import { reportOnboardingAction } from './onboardingAnalytics';
import { isConfigApplyPendingStatus, resolveEngineNotReadyMessage } from './openclawEngineStatus';
import { resolveOpenClawRepairHistoryWarning } from './openclawRepair';
import { listenForSessionReads, recordSessionCompletion } from './remoteSessionReads';
import { beginTaskSubmission, finishTaskSubmission, resetDraftAnalytics } from './usageAnalytics';

const STREAM_ERROR_DUPLICATE_WINDOW_MS = 10_000;

interface LoadMessageWindowAroundIndexOptions {
  pageSize?: number;
  leadingContext?: number;
  expectedMessageId?: string;
  isRequestCurrent?: () => boolean;
}

const classifyError = (error: string): string => {
  const key = classifyErrorKey(error);
  return key ? i18nService.t(key) : error;
};

const resolveSessionRequestErrorMessage = (
  error: string,
  code: string | undefined,
  engineStatus: OpenClawEngineStatus | undefined,
): string => {
  if (code === 'ENGINE_NOT_READY') return resolveEngineNotReadyMessage(engineStatus);
  // Main already localized this message; classifying it would hide the folder path.
  if (code === CoworkSessionErrorCode.WorkingDirectoryUnavailable) return error;
  return classifyError(error);
};

const normalizeErrorText = (text: string): string => text.trim();

const hasRecentMatchingErrorMessage = (
  session: CoworkSession | null | undefined,
  rawError: string,
  displayError: string,
): boolean => {
  if (!session) return false;

  const expectedTexts = new Set(
    [rawError, displayError]
      .map(normalizeErrorText)
      .filter(Boolean),
  );
  if (expectedTexts.size === 0) return false;

  const duplicateAfter = Date.now() - STREAM_ERROR_DUPLICATE_WINDOW_MS;
  return session.messages.some((message) => {
    if (message.type !== 'system' || message.timestamp < duplicateAfter) {
      return false;
    }

    const messageTexts = [
      message.content,
      typeof message.metadata?.error === 'string' ? message.metadata.error : '',
    ].map(normalizeErrorText);

    return messageTexts.some((text) => expectedTexts.has(text));
  });
};

const SESSION_ENTRY_CONTEXT_USAGE_REFRESH_COOLDOWN_MS = 1_500;
const CONTEXT_USAGE_AUTO_SUPPRESSION_MS = 5 * 60 * 1000;
const CONTEXT_USAGE_REFRESH_BACKOFF_MS = 30_000;
const MANUAL_CONTEXT_COMPACTION_WATCHDOG_MS = 130_000;
const COWORK_INIT_STAGE_TIMEOUT_MS = 12_000;
const NEW_USER_WELCOME_STREAM_INTERVAL_MS = 26;
const NEW_USER_WELCOME_STREAM_CHUNK_SIZE = 2;

const restoreCurrentAgentDefaultSkills = (): void => {
  const state = store.getState();
  const currentAgent = state.agent.agents.find((agent) => agent.id === state.agent.currentAgentId);
  if (currentAgent?.skillIds?.length) {
    store.dispatch(setActiveSkillIds(currentAgent.skillIds));
  } else {
    store.dispatch(clearActiveSkills());
  }
};

class CoworkService {
  private streamListenerCleanups: Array<() => void> = [];
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private openClawStatus: OpenClawEngineStatus | null = null;
  private openClawStatusListeners = new Set<(status: OpenClawEngineStatus) => void>();
  private openClawRepairPromise: Promise<OpenClawGatewayRepairResult> | null = null;
  private openClawEngineListenerAttached = false;
  private latestLoadSessionsRequestId = 0;
  private latestLoadSessionRequestId = 0;
  private readonly promotingRunIds = new Set<string>();
  // Only the current session can request a history window, so one monotonic
  // generation invalidates stale responses without retaining session ids.
  private messageWindowRequestGeneration = 0;
  // Separate from messageWindowRequestGeneration so pagination jumps never
  // discard an in-flight full rail index load.
  private railIndexRequestGeneration = 0;
  private railIndexInFlightBySessionId = new Map<string, Promise<CoworkMessageRailIndexItem[]>>();
  private contextUsageInFlightBySessionId = new Map<string, Promise<CoworkContextUsage | null>>();
  private contextUsageAutoSuppressedUntilBySessionId = new Map<string, number>();
  private contextUsageBackoffUntil = new Map<string, number>();
  private sessionEntryContextUsageRefreshAt = new Map<string, number>();
  private contextCompactionWatchdogs = new Map<string, ReturnType<typeof setTimeout>>();
  private newUserWelcomeAnimationTimer: ReturnType<typeof setInterval> | null = null;
  private pendingStreamMessageUpdates = new Map<string, {
    sessionId: string;
    messageId: string;
    content: string;
    metadata?: Record<string, unknown>;
  }>();
  private streamMessageUpdateFlushHandle: { kind: 'raf' | 'timeout'; id: number } | null = null;
  private readonly btwAbortRunIds = new Set<string>();
  private readonly queuedFollowUpCoordinator = new CoworkQueuedFollowUpCoordinator({
    getState: () => store.getState(),
    dispatch: store.dispatch,
    continueSession: options => this.continueSession(options),
    stopSession: (sessionId, id) => this.stopSessionRuntime(sessionId, undefined, id),
    submitSteer: options => accountBoundRequest(() => {
      const cowork = window.electron?.cowork;
      if (!cowork?.submitSteer) throw new Error(i18nService.t('coworkSteerUnavailable'));
      return cowork.submitSteer(options);
    }),
    log: (level, message, error) => {
      this.logDiagnostic(level, `[CoworkSteer] ${message}`, error);
    },
  });

  private logDiagnostic(
    level: 'info' | 'warn' | 'error' | 'debug',
    message: string,
    error?: unknown,
  ): void {
    const formatted = `[CoworkService] ${message}`;
    if (level === 'warn') {
      console.warn(formatted, ...(error === undefined ? [] : [error]));
    } else if (level === 'error') {
      console.error(formatted, ...(error === undefined ? [] : [error]));
    } else if (level === 'debug') {
      console.debug(formatted);
    } else {
      console.log(formatted);
    }
    const persistedMessage = error === undefined
      ? message
      : `${message} error=${error instanceof Error ? error.message : String(error)}`;
    try {
      window.electron?.log?.fromRenderer?.(
        level,
        'CoworkService',
        persistedMessage.replace(/\s+/g, ' ').trim().slice(0, 500),
      );
    } catch {
      // Diagnostics must never interrupt session or queued-follow-up handling.
    }
  }

  private setCurrentSessionStreaming(sessionId: string, isStreaming: boolean, reason: string): void {
    const state = store.getState().cowork;
    const currentSessionId = state.currentSession?.id ?? state.currentSessionId;
    if (currentSessionId !== sessionId) {
      this.logDiagnostic(
        'debug',
        `ignored streaming=${isStreaming} for non-current session ${sessionId}; current=${currentSessionId ?? 'none'}; reason=${reason}.`,
      );
      return;
    }
    store.dispatch(setStreaming(isStreaming));
  }

  private isLiveStreamingMessageUpdate(metadata?: Record<string, unknown>): boolean {
    return metadata?.isFinal !== true
      && metadata?.isStreaming !== false
      && !Object.prototype.hasOwnProperty.call(metadata ?? {}, 'dshDelivery');
  }

  private applyStreamMessageUpdate(
    update: {
      sessionId: string;
      messageId: string;
      content: string;
      metadata?: Record<string, unknown>;
    },
    options?: { markRunning?: boolean },
  ): void {
    const { sessionId, messageId, content, metadata } = update;
    const session = store.getState().cowork.sessions.find(s => s.id === sessionId);
    if (
      options?.markRunning !== false
      && this.isLiveStreamingMessageUpdate(metadata)
      && session?.status !== 'completed'
    ) {
      store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
      this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
    }
    if (metadata?.isFinal === true && typeof metadata.model === 'string' && metadata.model.trim()) {
      this.logDiagnostic(
        'debug',
        `received final message metadata for session ${sessionId}, message ${messageId}, model ${metadata.model}`,
      );
    }
    store.dispatch(updateMessageContent({ sessionId, messageId, content, metadata }));
  }

  private schedulePendingStreamMessageUpdatesFlush(): void {
    if (this.streamMessageUpdateFlushHandle) return;
    const flush = () => {
      this.streamMessageUpdateFlushHandle = null;
      this.flushPendingStreamMessageUpdates();
    };
    if (
      typeof window !== 'undefined'
      && typeof window.requestAnimationFrame === 'function'
      && (typeof document === 'undefined' || document.visibilityState === 'visible')
    ) {
      this.streamMessageUpdateFlushHandle = {
        kind: 'raf',
        id: window.requestAnimationFrame(flush),
      };
    } else {
      this.streamMessageUpdateFlushHandle = {
        kind: 'timeout',
        id: globalThis.setTimeout(flush, 0) as unknown as number,
      };
    }
  }

  private cancelPendingStreamMessageUpdatesFlush(): void {
    if (!this.streamMessageUpdateFlushHandle) return;
    const handle = this.streamMessageUpdateFlushHandle;
    this.streamMessageUpdateFlushHandle = null;
    if (handle.kind === 'raf' && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(handle.id);
    } else {
      globalThis.clearTimeout(handle.id);
    }
  }

  private flushPendingStreamMessageUpdates(
    sessionId?: string,
    options?: { markRunning?: boolean },
  ): void {
    if (this.pendingStreamMessageUpdates.size === 0) return;
    for (const [key, update] of [...this.pendingStreamMessageUpdates.entries()]) {
      if (sessionId !== undefined && update.sessionId !== sessionId) continue;
      this.pendingStreamMessageUpdates.delete(key);
      this.applyStreamMessageUpdate(update, options);
    }
    if (this.pendingStreamMessageUpdates.size === 0) {
      this.cancelPendingStreamMessageUpdatesFlush();
    }
  }

  private clearPendingStreamMessageUpdates(sessionId?: string): void {
    if (sessionId === undefined) {
      this.pendingStreamMessageUpdates.clear();
      this.cancelPendingStreamMessageUpdatesFlush();
      return;
    }
    for (const [key, update] of [...this.pendingStreamMessageUpdates.entries()]) {
      if (update.sessionId === sessionId) {
        this.pendingStreamMessageUpdates.delete(key);
      }
    }
    if (this.pendingStreamMessageUpdates.size === 0) {
      this.cancelPendingStreamMessageUpdatesFlush();
    }
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      // Attach listeners before reads so a slow initial snapshot cannot miss
      // real-time events. Each snapshot is isolated and bounded: the Cowork view
      // must never remain on a permanent loading screen because one IPC stalls.
      this.setupStreamListeners();
      this.setupOpenClawEngineListeners();

      const runStage = async (label: string, task: () => Promise<unknown>): Promise<void> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            task(),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(
                () => reject(new Error(`${label} timed out after ${COWORK_INIT_STAGE_TIMEOUT_MS}ms`)),
                COWORK_INIT_STAGE_TIMEOUT_MS,
              );
            }),
          ]);
        } catch (error) {
          this.logDiagnostic('warn', `initialization stage ${label} failed: ${String(error)}`);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      await Promise.all([
        runStage('loadConfig', () => this.loadConfig()),
        runStage('loadSessions', () => this.loadSessions()),
        runStage('loadOpenClawEngineStatus', () => this.loadOpenClawEngineStatus()),
      ]);

      this.initialized = true;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  private setupStreamListeners(): void {
    const cowork = window.electron?.cowork;
    if (!cowork) return;

    // Clean up any existing listeners
    this.cleanupListeners();

    this.streamListenerCleanups.push(listenForSessionReads(
      window.electron.remote, () => store.getState().cowork.completedUnreadSessionIds,
      sessionId => store.dispatch(applyRemoteCompletionRead(sessionId)),
    ));

    // Message listener - also check if session exists (for IM-created sessions)
    const messageCleanup = cowork.onStreamMessage(async ({ sessionId, message, beforeMessageId }) => {
      // Debug: log user messages to check if imageAttachments are preserved
      if (message.type === 'user') {
        const meta = message.metadata as Record<string, unknown> | undefined;
        console.log('[CoworkService] onStreamMessage received user message', {
          sessionId,
          messageId: message.id,
          hasMetadata: !!meta,
          metadataKeys: meta ? Object.keys(meta) : [],
          hasImageAttachments: !!(meta?.imageAttachments),
          imageAttachmentsCount: Array.isArray(meta?.imageAttachments) ? (meta.imageAttachments as unknown[]).length : 0,
        });
      }
      // Check if session exists in current list
      const state = store.getState().cowork;
      const sessionExists = state.sessions.some(s => s.id === sessionId);

      console.log('[CoworkService] onStreamMessage: sessionId=', sessionId, 'type=', message.type, 'sessionExists=', sessionExists, 'totalSessions=', state.sessions.length);
      if (!sessionExists) {
        // Session was created by IM or another source, refresh the session list
        console.log('[CoworkService] onStreamMessage: session NOT found in Redux, calling loadSessions...');
        await this.loadSessions();
        const newState = store.getState().cowork;
        const nowExists = newState.sessions.some(s => s.id === sessionId);
        console.log('[CoworkService] onStreamMessage: after loadSessions, sessionExists=', nowExists, 'totalSessions=', newState.sessions.length);
      }

      this.flushPendingStreamMessageUpdates(sessionId);
      // A new user turn means this session is actively running again
      // (especially important for IM-triggered turns that do not call continueSession from renderer).
      if (message.type === 'user' || message.type === 'assistant' || message.type === 'tool_use' || message.type === 'tool_result') {
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId, message.type === 'user' && !message.metadata?.steer);
      }
      if (beforeMessageId) {
        console.log('[ThinkingOrder] renderer received message with beforeMessageId=', beforeMessageId, 'messageId=', message.id, 'isThinking=', !!(message.metadata as any)?.isThinking);
      }
      store.dispatch(addMessage({ sessionId, message, beforeMessageId }));
    });
    this.streamListenerCleanups.push(messageCleanup);

    const acceptedCleanup = cowork.onStreamSubmissionAccepted?.(({ sessionId, requestId }) => {
      const submissionId = desktopSubmissionMessageId(requestId);
      if (submissionId) store.dispatch(setFollowUpPhase({ sessionId, submissionId, phase: FollowUpPhase.Accepted }));
    });
    if (acceptedCleanup) this.streamListenerCleanups.push(acceptedCleanup);
    const recoveredCleanup = cowork.onRecoveredSteersChanged?.((sessionId, ids = []) =>
      this.queuedFollowUpCoordinator.handleRecoveredSteers(sessionId, ids));
    if (recoveredCleanup) this.streamListenerCleanups.push(recoveredCleanup);

    // Message update listener (for streaming content updates)
    const messageUpdateCleanup = cowork.onStreamMessageUpdate(({ sessionId, messageId, content, metadata }) => {
      const updateKey = `${sessionId}:${messageId}`;
      if (this.isLiveStreamingMessageUpdate(metadata)) {
        this.pendingStreamMessageUpdates.set(updateKey, { sessionId, messageId, content, metadata });
        this.schedulePendingStreamMessageUpdatesFlush();
        return;
      }
      this.pendingStreamMessageUpdates.delete(updateKey);
      if (this.pendingStreamMessageUpdates.size === 0) {
        this.cancelPendingStreamMessageUpdatesFlush();
      }
      this.applyStreamMessageUpdate({ sessionId, messageId, content, metadata });
    });
    this.streamListenerCleanups.push(messageUpdateCleanup);

    const mediaStatusPollCleanup = cowork.onMediaStatusPollUpdate?.(({ sessionId, toolCallId, details }) => {
      const session = store.getState().cowork.sessions.find(s => s.id === sessionId);
      if (details.protocolVersion !== MediaProtocol.Durable && session?.status !== 'completed') {
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
      }
      store.dispatch(updateToolUseMediaStatus({ sessionId, toolCallId, details }));
    });
    if (mediaStatusPollCleanup) {
      this.streamListenerCleanups.push(mediaStatusPollCleanup);
    }

    const sessionStatusCleanup = cowork.onStreamSessionStatus?.(({ sessionId, status }) => {
      if (status !== CoworkSessionStatusValue.Running) {
        this.flushPendingStreamMessageUpdates(sessionId, { markRunning: false });
      }
      const coworkState = store.getState().cowork;
      const summary = coworkState.sessions.find(session => session.id === sessionId);
      const active = coworkState.currentSession?.id === sessionId ? coworkState.currentSession : undefined;
      const previousStatus = summary?.status ?? active?.status;
      if (previousStatus !== status) {
        const platform = summary?.imPlatform ?? active?.imPlatform;
        this.logDiagnostic(
          'debug',
          `received session status transition: session=${sessionId}; ${previousStatus ?? 'unknown'} -> ${status}.`
            + (platform ? ` IM platform=${platform} active=${Boolean(active)}` : ''),
        );
      }
      store.dispatch(updateSessionStatus({ sessionId, status }));
      this.setCurrentSessionStreaming(sessionId, status === 'running', `stream_status_${status}`);
      if (status !== CoworkSessionStatusValue.Running && coworkState.currentSession?.id === sessionId
        && coworkState.currentSession.historyRecoveryToken) void this.refreshSessionRecoveryTokens(sessionId);
      if (status === CoworkSessionStatusValue.Running) {
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId, previousStatus !== CoworkSessionStatusValue.Running);
      } else if (status === CoworkSessionStatusValue.Completed) {
        this.queuedFollowUpCoordinator.handleSessionCompleted(sessionId);
      } else if (status === CoworkSessionStatusValue.Error) {
        this.queuedFollowUpCoordinator.handleSessionError(sessionId);
      } else if (status === CoworkSessionStatusValue.Idle) {
        this.queuedFollowUpCoordinator.handleSessionIdle(sessionId);
      }
    });
    if (sessionStatusCleanup) {
      this.streamListenerCleanups.push(sessionStatusCleanup);
    }

    const contextUsageCleanup = cowork.onStreamContextUsage?.(({ usage }) => {
      if (usage) {
        this.handleContextUsageUpdate(usage, true);
      }
    });
    if (contextUsageCleanup) {
      this.streamListenerCleanups.push(contextUsageCleanup);
    }

    const goalCleanup = cowork.onStreamGoal?.(({ sessionId, goal }) => {
      const normalizedGoal = normalizeCoworkGoal(goal);
      console.debug(
        `[CoworkGoal] stream update received for session ${sessionId}: status=${normalizedGoal?.status ?? 'none'}, hasGoal=${normalizedGoal ? 'yes' : 'no'}.`,
      );
      store.dispatch(updateSessionGoal({ sessionId, goal: normalizedGoal }));
    });
    if (goalCleanup) {
      this.streamListenerCleanups.push(goalCleanup);
    }

    const planCleanup = cowork.onStreamPlan?.(({ sessionId, plan }) => {
      store.dispatch(updateSessionPlanState({ sessionId, plan }));
    });
    if (planCleanup) {
      this.streamListenerCleanups.push(planCleanup);
    }

    const turnUsageCleanup = cowork.onStreamTurnUsage?.(({ sessionId, messageId, turnUsage }) => {
      store.dispatch(setMessageTurnUsage({ sessionId, messageId, turnUsage }));
    });
    if (turnUsageCleanup) {
      this.streamListenerCleanups.push(turnUsageCleanup);
    }

    const btwResultCleanup = cowork.onStreamBtwResult?.(({ sessionId, result }) => {
      const existing = store.getState().cowork.btwThreadsBySessionId[sessionId]
        ?.entries.find(entry => entry.runId === result.runId);
      if (
        result.sessionId !== sessionId
        || !existing
        || existing.runId !== result.runId
        || existing.status !== CoworkBtwStatus.Pending
      ) {
        this.logDiagnostic(
          'debug',
          `[CoworkBtw] ignored result ${result.runId} without a matching renderer request `
          + `for session ${sessionId}; resultSession=${result.sessionId}; `
          + `current=${existing?.runId ?? 'none'}; status=${existing?.status ?? 'none'}`,
        );
        return;
      }
      store.dispatch(settleBtwEntry(result));
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] received ${result.status} result for session ${sessionId}; run=${result.runId}`,
      );
    });
    if (btwResultCleanup) {
      this.streamListenerCleanups.push(btwResultCleanup);
    }

    const contextMaintenanceCleanup = cowork.onStreamContextMaintenance?.(event => {
      const { sessionId, active } = event;
      store.dispatch(setContextMaintenance(event));
      const session = store.getState().cowork.currentSession;
      const page = session?.id === sessionId
        ? `loaded=${session.messages.length} total=${session.totalMessages} offset=${session.messagesOffset}`
        : 'background';
      this.logDiagnostic('debug',
        `received context maintenance ${active ? 'start' : 'end'} for session ${sessionId} manual=${Boolean(event.manualRequest)} ${page}`,
      );
    });
    if (contextMaintenanceCleanup) {
      this.streamListenerCleanups.push(contextMaintenanceCleanup);
    }

    // Permission request listener
    const permissionCleanup = cowork.onStreamPermission(({ sessionId, request }) => {
      const approval = request.approval;
      const flags = approval
        ? ` version=${approval.approvalVersion} remoteAllowed=${approval.remoteAllowed} requiresLocalAction=${approval.requiresLocalAction}`
        : '';
      this.logDiagnostic('debug', `permission received requestId=${request.requestId} sessionId=${sessionId}${flags}`);
      store.dispatch(enqueuePendingPermission({
        sessionId,
        toolName: request.toolName,
        toolInput: request.toolInput,
        requestId: request.requestId,
        toolUseId: request.toolUseId ?? null,
        approval: request.approval,
      }));
    });
    this.streamListenerCleanups.push(permissionCleanup);

    const permissionStateCleanup = cowork.onStreamPermissionState?.(({ state: approval }) => {
      this.logDiagnostic('debug', `approval updated requestId=${approval.requestId} version=${approval.approvalVersion}`
        + ` status=${approval.status} phase=${approval.resolution.phase} source=${approval.resolution.source}`
        + ` remoteAllowed=${approval.remoteAllowed} requiresLocalAction=${approval.requiresLocalAction}`);
      store.dispatch(updatePendingPermissionState(approval));
    });
    if (permissionStateCleanup) this.streamListenerCleanups.push(permissionStateCleanup);

    // Restore after renderer reload/account changes. Versioned state rejects a
    // stale list response if a decision finished while this request was in flight.
    let nativeQuestionCleanup = () => {};
    const hydratePermissions = async (): Promise<void> => {
      nativeQuestionCleanup();
      nativeQuestionCleanup = restoreNativeQuestionPermissions({
        getPendingQuestions: cowork.getPendingQuestions
          ? () => accountBoundRequest(() => cowork.getPendingQuestions!())
          : undefined,
        onStreamPermissionDismiss: (listener) => cowork.onStreamPermissionDismiss(listener),
      }, (request) => {
        store.dispatch(enqueuePendingPermission(request));
      });
      if (!cowork.listPendingPermissions) return;
      try {
        const result = await accountBoundRequest(() => cowork.listPendingPermissions!());
        if (result.success) for (const item of result.items) {
          store.dispatch(enqueuePendingPermission({ ...item.request, sessionId: item.sessionId }));
        }
      } catch { /* A switched account or unavailable runtime must not restore old dialogs. */ }
    };
    this.streamListenerCleanups.push(() => nativeQuestionCleanup());
    void hydratePermissions();
    let permissionAccount = store.getState().auth;
    this.streamListenerCleanups.push(store.subscribe(() => {
      const current = store.getState().auth;
      if (sameAccountContext(permissionAccount, current)) return;
      permissionAccount = current;
      void hydratePermissions();
    }));

    // Permission dismiss listener (timeout or server-side resolution)
    const permissionDismissCleanup = cowork.onStreamPermissionDismiss(({ requestId }) => {
      this.logDiagnostic('debug', `permission dismissed requestId=${requestId}`);
      store.dispatch(dequeuePendingPermission({ requestId }));
    });
    this.streamListenerCleanups.push(permissionDismissCleanup);

    // Complete listener
    const completeCleanup = cowork.onStreamComplete(({ sessionId, remoteRunId }) => {
      this.flushPendingStreamMessageUpdates(sessionId, { markRunning: false });
      store.dispatch(updateSessionStatus({ sessionId, status: 'completed' }));
      if (recordSessionCompletion(sessionId, remoteRunId)) store.dispatch(applyRemoteCompletionRead(sessionId));
      this.setCurrentSessionStreaming(sessionId, false, 'stream_complete');
      this.clearAutomaticContextUsageSuppression(sessionId);
      this.contextUsageBackoffUntil.delete(sessionId);
      this.queuedFollowUpCoordinator.handleSessionCompleted(sessionId);
    });
    this.streamListenerCleanups.push(completeCleanup);

    // Error listener
    const errorCleanup = cowork.onStreamError(({ sessionId, error }) => {
      const submitting = store.getState().followUps[sessionId]?.find(item => item.phase === FollowUpPhase.Sending);
      if (submitting) {
        store.dispatch(setFollowUpPhase({ sessionId, submissionId: submitting.submissionId, phase: FollowUpPhase.Checking }));
        void this.checkFollowUpReceipt(sessionId, submitting.submissionId);
      }
      if (this.isStillRunningError(error)) {
        store.dispatch(updateSessionStatus({ sessionId, status: 'running' }));
        this.setCurrentSessionStreaming(sessionId, true, 'stream_error_still_running');
        this.queuedFollowUpCoordinator.handleSessionRunning(sessionId);
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t('coworkSessionStillRunning'),
        }));
        return;
      }
      this.flushPendingStreamMessageUpdates(sessionId, { markRunning: false });
      store.dispatch(updateSessionStatus({ sessionId, status: 'error' }));
      this.setCurrentSessionStreaming(sessionId, false, 'stream_error');
      this.queuedFollowUpCoordinator.handleSessionError(sessionId);
      // Surface the error as a visible message so the user knows what happened.
      if (error) {
        const displayError = classifyError(error);
        const currentSession = store.getState().cowork.currentSession;
        const session = currentSession?.id === sessionId ? currentSession : null;
        if (hasRecentMatchingErrorMessage(session, error, displayError)) {
          return;
        }
        store.dispatch(addMessage({
          sessionId,
          message: {
            id: `error-${Date.now()}`,
            type: 'system',
            content: displayError,
            timestamp: Date.now(),
          },
        }));
      }
    });
    this.streamListenerCleanups.push(errorCleanup);

    const sessionModelOverrideCleanup = cowork.onSessionModelOverrideChanged?.((data) => {
      store.dispatch(updateCurrentSessionModelOverride(data));
    });
    if (sessionModelOverrideCleanup) {
      this.streamListenerCleanups.push(sessionModelOverrideCleanup);
    }

    // Sessions changed listener (new channel sessions discovered by polling,
    // or reconcileWithHistory replaced messages for a channel session)
    const sessionsChangedCleanup = cowork.onSessionsChanged((payload) => {
      const deletedIds = payload?.deletedSessionIds || [];
      if (deletedIds.length) {
        ++this.latestLoadSessionRequestId; ++this.latestLoadSessionsRequestId; ++this.messageWindowRequestGeneration;
        deletedIds.forEach(id => this.queuedFollowUpCoordinator.clearSession(id));
        store.dispatch(deleteSessionsAction(deletedIds));
      }
      const beforeState = store.getState().cowork;
      const changedSessionIds = Array.isArray(payload?.sessionIds) ? payload.sessionIds : [];
      const changeScope = changedSessionIds.length > 0
        ? `${changedSessionIds.slice(0, 5).join(',')}${changedSessionIds.length > 5 ? `,+${changedSessionIds.length - 5}` : ''}`
        : 'unscoped';
      this.logDiagnostic(
        'debug',
        `received sessions change; active=${beforeState.currentSessionId ?? 'none'}; changed=${changeScope}.`,
      );
      void this.loadSessions().then(() => {
        const state = store.getState().cowork;

        // Reload the active conversation only when that session changed.
        // Preserve any older history the user already paged in so a scoped
        // refresh cannot collapse the view back to the default tail window.
        const currentId = state.currentSessionId;
        const shouldReloadCurrent = shouldReloadCurrentSessionForChange(currentId, payload);
        this.logDiagnostic(
          'debug',
          `processed sessions change; active=${currentId ?? 'none'}; changed=${changeScope}; reloadActive=${shouldReloadCurrent}.`,
        );
        if (currentId && shouldReloadCurrent && !this.messageEditSessions.has(currentId)) {
          void this.loadSession(currentId, { preserveLoadedRange: true }).then(session => {
            if (session?.imPlatform && session.id === currentId) {
              this.logDiagnostic('debug', `Refreshed IM session=${currentId} platform=${session.imPlatform} status=${session.status} messages=${session.messages.length}`);
            }
          }).catch((error: unknown) => {
            this.logDiagnostic(
              'error',
              `failed to refresh changed active session ${currentId}.`,
              error,
            );
          });
        }
      }).catch((err) => {
        this.logDiagnostic('error', 'failed to refresh the session list after a sessions change.', err);
      });
    });
    this.streamListenerCleanups.push(sessionsChangedCleanup);
  }

  private isStillRunningError(error: string): boolean {
    return /session .* is still running/i.test(error);
  }

  private handleContextUsageUpdate(usage: CoworkContextUsage, notifyCompaction: boolean): void {
    const state = store.getState().cowork;
    const previous = state.contextUsageBySessionId[usage.sessionId];
    this.clearAutomaticContextUsageSuppression(usage.sessionId);
    this.contextUsageBackoffUntil.delete(usage.sessionId);
    store.dispatch(setContextUsage(usage));

    const nextCount = usage.compactionCount;
    const previousCount = previous?.compactionCount;
    const alreadyNotified = state.notifiedCompactionBySessionId[usage.sessionId] ?? 0;
    if (
      notifyCompaction &&
      typeof nextCount === 'number' &&
      nextCount > 0 &&
      typeof previousCount === 'number' &&
      nextCount > previousCount &&
      nextCount > alreadyNotified
    ) {
      store.dispatch(markCompactionNotified({
        sessionId: usage.sessionId,
        compactionCount: nextCount,
      }));
    }
  }

  private suppressAutomaticContextUsage(sessionId: string): void {
    this.contextUsageAutoSuppressedUntilBySessionId.set(
      sessionId,
      Date.now() + CONTEXT_USAGE_AUTO_SUPPRESSION_MS,
    );
  }

  private clearAutomaticContextUsageSuppression(sessionId: string): void {
    this.contextUsageAutoSuppressedUntilBySessionId.delete(sessionId);
  }

  private enterContextUsageBackoff(sessionId: string): void {
    this.contextUsageBackoffUntil.set(sessionId, Date.now() + CONTEXT_USAGE_REFRESH_BACKOFF_MS);
  }

  async refreshContextUsage(
    sessionId: string,
    options: {
      notifyCompaction?: boolean;
      mode?: CoworkContextUsageRefreshModeType;
    } = {},
  ): Promise<CoworkContextUsage | null> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getContextUsage) return null;
    const mode = options.mode ?? CoworkContextUsageRefreshMode.Manual;
    const notifyCompaction = options.notifyCompaction === true;

    if (mode === CoworkContextUsageRefreshMode.PostRun) {
      this.clearAutomaticContextUsageSuppression(sessionId);
    }

    const backoffUntil = this.contextUsageBackoffUntil.get(sessionId) ?? 0;
    if (mode !== CoworkContextUsageRefreshMode.Manual && backoffUntil > Date.now()) {
      return null;
    }

    if (mode === CoworkContextUsageRefreshMode.Auto) {
      const suppressedUntil = this.contextUsageAutoSuppressedUntilBySessionId.get(sessionId) ?? 0;
      if (Date.now() < suppressedUntil) {
        console.debug(`[CoworkService] automatic context usage refresh skipped for session ${sessionId}.`);
        return null;
      }
    }

    const existing = this.contextUsageInFlightBySessionId.get(sessionId);
    if (existing) {
      const usage = await existing;
      if (usage && options.notifyCompaction === true) {
        this.handleContextUsageUpdate(usage, true);
      }
      return usage;
    }

    let request: Promise<CoworkContextUsage | null>;
    request = (async (): Promise<CoworkContextUsage | null> => {
      try {
        const result = await accountBoundRequest(async () => cowork.getContextUsage(sessionId));
        if (result?.success && result.usage) {
          this.contextUsageBackoffUntil.delete(sessionId);
          this.clearAutomaticContextUsageSuppression(sessionId);
          this.handleContextUsageUpdate(result.usage, notifyCompaction);
          return result.usage;
        }

        if (result?.source === CoworkContextUsageSource.Unavailable) {
          if (mode === CoworkContextUsageRefreshMode.Auto) {
            this.suppressAutomaticContextUsage(sessionId);
          }
          return null;
        }

        if (result && !result.success) {
          this.suppressAutomaticContextUsage(sessionId);
          this.enterContextUsageBackoff(sessionId);
        }
        return null;
      } catch (error) {
        this.suppressAutomaticContextUsage(sessionId);
        console.warn('[CoworkService] context usage refresh failed:', error);
        this.enterContextUsageBackoff(sessionId);
        return null;
      }
    })().finally(() => {
      if (this.contextUsageInFlightBySessionId.get(sessionId) === request) {
        this.contextUsageInFlightBySessionId.delete(sessionId);
      }
    });

    this.contextUsageInFlightBySessionId.set(sessionId, request);
    return request;
  }

  refreshContextUsageForSessionEntry(sessionId: string): void {
    if (!getPersistedCoworkSessionId(sessionId)) return;
    if (this.openClawStatus && this.openClawStatus.phase !== OpenClawEnginePhase.Running) {
      return;
    }

    const now = Date.now();
    const lastRefreshAt = this.sessionEntryContextUsageRefreshAt.get(sessionId) ?? 0;
    if (now - lastRefreshAt < SESSION_ENTRY_CONTEXT_USAGE_REFRESH_COOLDOWN_MS) {
      return;
    }

    this.sessionEntryContextUsageRefreshAt.set(sessionId, now);
    void this.refreshContextUsage(sessionId, {
      notifyCompaction: false,
      mode: CoworkContextUsageRefreshMode.Auto,
    });
  }

  async compactContext(sessionId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.compactContext) {
      console.warn('[CoworkService] manual context compaction is unavailable.');
      return false;
    }

    console.log(`[CoworkService] manual context compaction started for session ${sessionId}.`);
    const startedAt = Date.now();
    store.dispatch(setContextCompacting({ sessionId, compacting: true }));
    this.clearContextCompactionWatchdog(sessionId);
    const watchdog = setTimeout(() => {
      console.warn(`[CoworkService] manual context compaction watchdog cleared stale state for session ${sessionId}.`);
      store.dispatch(setContextCompacting({ sessionId, compacting: false }));
      this.contextCompactionWatchdogs.delete(sessionId);
    }, MANUAL_CONTEXT_COMPACTION_WATCHDOG_MS);
    this.contextCompactionWatchdogs.set(sessionId, watchdog);
    try {
      const result = await accountBoundRequest(async () => cowork.compactContext(sessionId, startedAt));
      if (result.success) {
        console.log(`[CoworkService] manual context compaction completed for session ${sessionId}, compacted=${result.compacted === true}.`);
        if (result.usage) {
          this.handleContextUsageUpdate(result.usage, false);
        } else {
          await this.refreshContextUsage(sessionId);
        }
        // When compaction actually ran, main persists and streams the durable
        // ContextCompaction message via `onStreamMessage`. Only append an
        // ephemeral notice here for no-op attempts so live chats never show
        // duplicate compaction dividers.
        if (!result.compacted) {
          store.dispatch(addMessage({
            sessionId,
            message: {
              id: `context-compaction-manual-${sessionId}-${Date.now()}`,
              type: 'system',
              content: i18nService.t('coworkContextManualCompactNoop'),
              timestamp: Date.now(),
              metadata: {
                kind: CoworkSystemMessageKind.ContextCompaction,
                mode: ContextCompactionMode.Manual,
                status: ContextCompactionStatus.Failed,
                compacted: false,
              },
            },
          }));
        }
        return true;
      }
      console.warn(`[CoworkService] manual context compaction failed for session ${sessionId}: ${result.error ?? 'Unknown error'}`);
      if (result.error) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: result.error,
        }));
      }
      return false;
    } catch (error) {
      console.warn(`[CoworkService] manual context compaction failed for session ${sessionId}:`, error);
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: error instanceof Error ? error.message : 'Failed to compact context',
      }));
      return false;
    } finally {
      // A retry after the timeout owns its own guard and click time.
      if (this.contextCompactionWatchdogs.get(sessionId) === watchdog) {
        this.clearContextCompactionWatchdog(sessionId);
        store.dispatch(setContextCompacting({ sessionId, compacting: false }));
      }
    }
  }

  private clearContextCompactionWatchdog(sessionId: string): void {
    const timer = this.contextCompactionWatchdogs.get(sessionId);
    if (!timer) return;
    clearTimeout(timer);
    this.contextCompactionWatchdogs.delete(sessionId);
  }

  private setupOpenClawEngineListeners(): void {
    if (this.openClawEngineListenerAttached) return;
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.onProgress) return;

    const statusCleanup = engineApi.onProgress((status) => {
      this.notifyOpenClawStatus(status);
    });
    this.streamListenerCleanups.push(statusCleanup);
    this.openClawEngineListenerAttached = true;
  }

  private notifyOpenClawStatus(status: OpenClawEngineStatus): void {
    // Describes one refused request while the gateway keeps running; broadcasting
    // it as "starting" would pin the global startup overlay until a later event.
    if (isConfigApplyPendingStatus(status)) return;
    if (status.phase === OpenClawEnginePhase.Error &&
      (this.openClawStatus?.phase !== status.phase || this.openClawStatus.errorCode !== status.errorCode)) {
      this.logDiagnostic('warn', `[Engine] startup failed code=${status.errorCode ?? 'unknown'}`);
    }
    const wasRunning = this.openClawStatus?.phase === OpenClawEnginePhase.Running;
    this.openClawStatus = status;
    this.openClawStatusListeners.forEach((listener) => {
      listener(status);
    });
    if (!wasRunning && status.phase === OpenClawEnginePhase.Running) {
      this.contextUsageAutoSuppressedUntilBySessionId.clear();
      this.contextUsageBackoffUntil.clear();
      this.sessionEntryContextUsageRefreshAt.clear();
      const activeSessionId = getPersistedCoworkSessionId(store.getState().cowork.currentSession?.id);
      if (activeSessionId) {
        this.refreshContextUsageForSessionEntry(activeSessionId);
      }
    }
  }

  private cleanupListeners(): void {
    clearSettledMessageMarkdown();
    this.clearPendingStreamMessageUpdates();
    this.streamListenerCleanups.forEach(cleanup => cleanup());
    this.streamListenerCleanups = [];
    this.openClawEngineListenerAttached = false;
    this.contextUsageInFlightBySessionId.clear();
    this.contextUsageAutoSuppressedUntilBySessionId.clear();
    this.contextUsageBackoffUntil.clear();
    this.sessionEntryContextUsageRefreshAt.clear();
    this.messageWindowRequestGeneration += 1;
    this.railIndexRequestGeneration += 1;
    this.railIndexInFlightBySessionId.clear();
    this.btwAbortRunIds.clear();
  }

  async loadSessions(agentId?: string): Promise<void> {
    const requestId = ++this.latestLoadSessionsRequestId;
    const result = await accountBoundRequest(async () => window.electron?.cowork?.listSessions({ limit: COWORK_SESSION_PAGE_SIZE, offset: 0, agentId }));
    if (result?.success && result.sessions) {
      // High-frequency IM traffic can trigger overlapping list refreshes.
      // Ignore stale responses so an older snapshot does not hide newer sessions.
      if (requestId !== this.latestLoadSessionsRequestId) {
        return;
      }
      store.dispatch(agentId ? setAgentSessions(result.sessions) : setSessions(result.sessions));
      store.dispatch(setHasMoreSessions(result.hasMore ?? false));
      result.sessions.forEach((session) => {
        if (
          session.status === CoworkSessionStatusValue.Completed
          && (store.getState().cowork.pendingSteers[session.id]?.length ?? 0) > 0
        ) {
          this.queuedFollowUpCoordinator.handleSessionCompleted(session.id);
        }
      });
    }
  }

  private clearNewUserWelcomeAnimation(): void {
    if (this.newUserWelcomeAnimationTimer) {
      clearInterval(this.newUserWelcomeAnimationTimer);
      this.newUserWelcomeAnimationTimer = null;
    }
  }

  private animateNewUserWelcomeMessage(session: CoworkSession, messageId: string, fullContent: string): void {
    this.clearNewUserWelcomeAnimation();
    const characters = Array.from(fullContent);
    let visibleCount = 0;

    this.logDiagnostic(
      'debug',
      `starting new user welcome task stream animation; session=${session.id}; chars=${characters.length}.`,
    );
    reportOnboardingAction('welcome_stream_start', {
      source: 'new_user_welcome_task',
      charCount: characters.length,
    });

    this.newUserWelcomeAnimationTimer = setInterval(() => {
      visibleCount = Math.min(
        characters.length,
        visibleCount + NEW_USER_WELCOME_STREAM_CHUNK_SIZE,
      );
      const isFinal = visibleCount >= characters.length;
      store.dispatch(updateMessageContent({
        sessionId: session.id,
        messageId,
        content: characters.slice(0, visibleCount).join(''),
        metadata: {
          kind: CoworkOnboardingMessageKind.NewUserWelcome,
          isStreaming: !isFinal,
          isFinal,
        },
      }));

      if (isFinal) {
        this.clearNewUserWelcomeAnimation();
        this.logDiagnostic(
          'debug',
          `completed new user welcome task stream animation; session=${session.id}.`,
        );
        reportOnboardingAction('welcome_stream_complete', {
          source: 'new_user_welcome_task',
          charCount: characters.length,
        });
      }
    }, NEW_USER_WELCOME_STREAM_INTERVAL_MS);
  }

  private showSession(session: CoworkSession): void {
    const existsInSessionList = store.getState().cowork.sessions.some(item => item.id === session.id);
    store.dispatch(existsInSessionList ? setCurrentSession(session) : addSession(session));
  }

  async seedNewUserWelcomeTask(): Promise<{ session: CoworkSession | null; created?: boolean; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.seedNewUserWelcomeTask) {
      this.logDiagnostic('warn', 'new user welcome task seed IPC is unavailable.');
      return { session: null, error: 'Cowork seed welcome task API not available' };
    }

    try {
      const result = await accountBoundRequest(async () => cowork.seedNewUserWelcomeTask({
        title: i18nService.t('newUserWelcomeTaskTitle'),
        content: i18nService.t('newUserWelcomeTaskContent'),
      }));

      if (!result.success || !result.session) {
        const error = result.error || 'Failed to seed new user welcome task';
        this.logDiagnostic('warn', `new user welcome task seed failed: ${error}`);
        return { session: null, error };
      }

      const welcomeMessage = result.session.messages.find(message => (
        message.type === 'assistant'
        && message.metadata?.kind === CoworkOnboardingMessageKind.NewUserWelcome
      )) ?? result.session.messages.find(message => message.type === 'assistant');

      if (welcomeMessage) {
        const animatedSession = {
          ...result.session,
          messages: result.session.messages.map(message => (
            message.id === welcomeMessage.id
              ? {
                ...message,
                content: '',
                metadata: {
                  ...message.metadata,
                  isStreaming: true,
                  isFinal: false,
                },
              }
              : message
          )),
        };
        this.showSession(animatedSession);
        this.animateNewUserWelcomeMessage(
          result.session,
          welcomeMessage.id,
          welcomeMessage.content,
        );
      } else {
        this.clearNewUserWelcomeAnimation();
        this.showSession(result.session);
      }

      this.logDiagnostic(
        'info',
        `new user welcome task ready; session=${result.session.id}; `
        + `created=${Boolean(result.created)}; animated=${Boolean(welcomeMessage)}.`,
      );
      return { session: result.session, created: result.created === true };
    } catch (error) {
      this.logDiagnostic(
        'warn',
        `new user welcome task seed threw: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
      return {
        session: null,
        error: error instanceof Error ? error.message : 'Failed to seed new user welcome task',
      };
    }
  }

  async listSessionsForAgentPreview(
    agentId: string,
    limit: number,
    offset: number,
    showScheduled = true,
  ): Promise<CoworkSessionListResult> {
    try {
      const result = await accountBoundRequest(async () => window.electron?.cowork?.listSessions({
        limit,
        offset,
        agentId,
        pinnedFirst: false,
        agentSidebar: !showScheduled,
      }));
      const resolved = result ?? { success: false, error: 'Cowork IPC is unavailable' };
      if (!resolved.success) {
        this.logDiagnostic(
          'warn',
          `agent sidebar session page request failed; agent=${agentId}; offset=${offset}; limit=${limit}; error=${resolved.error ?? 'unknown'}.`,
        );
      }
      return resolved;
    } catch (error) {
      this.logDiagnostic(
        'warn',
        `agent sidebar session page request threw; agent=${agentId}; offset=${offset}; limit=${limit}.`,
        error,
      );
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load agent task sessions',
      };
    }
  }

  async listSessionsForSearch(
    limit: number,
    offset: number,
    searchQuery?: string,
  ): Promise<CoworkSessionListResult> {
    const trimmedQuery = searchQuery?.trim();
    const startedAt = performance.now();
    console.debug('[CoworkSearch] requesting task sessions for the search modal', {
      hasQuery: !!trimmedQuery,
      queryLength: trimmedQuery?.length ?? 0,
      limit,
      offset,
    });

    try {
      const result = await accountBoundRequest(async () => window.electron?.cowork?.listSessions({
        limit,
        offset,
        ...(trimmedQuery ? { searchQuery: trimmedQuery } : {}),
      }));
      const resolved = result ?? { success: false, error: 'Cowork IPC is unavailable' };
      console.debug('[CoworkSearch] task session request finished', {
        success: resolved.success,
        resultCount: resolved.sessions?.length ?? 0,
        hasMore: resolved.hasMore ?? false,
        durationMs: Math.round(performance.now() - startedAt),
      });
      return resolved;
    } catch (error) {
      console.warn('[CoworkSearch] task session request failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to search sessions',
      };
    }
  }

  async listFilteredSessions(query: CoworkSessionFilterQuery): Promise<CoworkSessionListResult> {
    try {
      const result = await accountBoundRequest(async () => window.electron?.cowork?.listFilteredSessions(query));
      return result ?? { success: false, error: 'Cowork IPC is unavailable' };
    } catch (error) {
      console.warn('[CoworkSidebarFilter] filtered session request failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list filtered sessions',
      };
    }
  }

  async listPinnedSessions(): Promise<CoworkSessionListResult> {
    return this.listFilteredSessions({ pinnedOnly: true });
  }

  async reorderPinnedSessions(sessionIds: string[]): Promise<CoworkSessionListResult> {
    try {
      const result = await window.electron?.cowork?.reorderPinnedSessions({ sessionIds });
      return result ?? { success: false, error: 'Cowork IPC is unavailable' };
    } catch (error) {
      console.warn('[Cowork] failed to reorder pinned sessions:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reorder pinned sessions',
      };
    }
  }

  async searchSessionContent(query: string, limit?: number): Promise<CoworkSessionContentSearchResult> {
    const trimmedQuery = query.trim();
    if (!trimmedQuery) return { success: true, results: [] };
    try {
      const result = await accountBoundRequest(async () => window.electron?.cowork?.searchSessionContent({ query: trimmedQuery, limit }));
      return result ?? { success: false, error: 'Cowork IPC is unavailable' };
    } catch (error) {
      console.warn('[CoworkSearch] session content search failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to search session content',
      };
    }
  }

  async loadMoreSessions(): Promise<boolean> {
    const state = store.getState().cowork;
    if (!state.hasMoreSessions) return false;

    const offset = state.sessions.length;
    const result = await accountBoundRequest(async () => window.electron?.cowork?.listSessions({ limit: COWORK_SESSION_PAGE_SIZE, offset }));
    if (result?.success && result.sessions) {
      store.dispatch(appendSessions({ sessions: result.sessions, hasMore: result.hasMore ?? false }));
      return true;
    }
    return false;
  }

  async loadConfig(): Promise<void> {
    const [coworkResult, sessionPolicyResult] = await Promise.all([
      window.electron?.cowork?.getConfig(),
      window.electron?.openclaw?.sessionPolicy?.get?.(),
    ]);

    if (coworkResult?.success && coworkResult.config) {
      const cfg = coworkResult.config as unknown as Record<string, unknown>;
      store.dispatch(setConfig({
        ...coworkResult.config,
        dreamingEnabled: (cfg.dreamingEnabled as boolean) ?? false,
        dreamingFrequency: (cfg.dreamingFrequency as string) ?? '0 3 * * *',
        dreamingModel: (cfg.dreamingModel as string) ?? '',
        dreamingTimezone: (cfg.dreamingTimezone as string) ?? '',
        openClawSessionPolicy: sessionPolicyResult?.success && sessionPolicyResult.config
          ? sessionPolicyResult.config
          : { keepAlive: '30d' },
      }));
    }
  }

  async loadOpenClawEngineStatus(): Promise<OpenClawEngineStatus | null> {
    this.setupOpenClawEngineListeners();
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.getStatus) {
      return null;
    }
    const result = await engineApi.getStatus();
    if (result?.success && result.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async startSession(options: CoworkStartOptions): Promise<{ success: boolean; session: CoworkSession | null; error?: string; code?: string; engineStatus?: OpenClawEngineStatus }> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return { success: false, session: null, error: 'Cowork API not available', code: UsageFailureCode.ApiUnavailable };
    }

    store.dispatch(setStreaming(true));

    const account = store.getState().auth;
    const analytics = beginTaskSubmission(options.agentId);
    let result: Awaited<ReturnType<typeof cowork.startSession>>;
    try {
      result = await accountBoundRequest(() => cowork.startSession({ ...options, analytics, submissionId: crypto.randomUUID() }));
    } catch (error) {
      finishTaskSubmission(analytics, undefined, error);
      if (sameAccountContext(account, store.getState().auth)) store.dispatch(setStreaming(false));
      throw error;
    }
    finishTaskSubmission(analytics, result.success ? result.session?.id : undefined, result.code ?? result.error);
    if (result.success && result.session) {
      store.dispatch(addSession(result.session));
      if (result.session.status !== 'running') {
        store.dispatch(setStreaming(false));
      }
      return { success: true, session: result.session };
    }
    if (result.session) store.dispatch(addSession(result.session));

    if (result.engineStatus) {
      this.notifyOpenClawStatus(result.engineStatus);
    }

    // Show a user-visible error when session start fails
    if (result.error) {
      const errorContent = resolveSessionRequestErrorMessage(result.error, result.code, result.engineStatus);
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: errorContent }));
    }

    store.dispatch(setStreaming(false));
    console.error('Failed to start session:', result.error);
    return { success: false, session: result.session ?? null, error: result.error, code: result.code, engineStatus: result.engineStatus };
  }

  async checkFollowUpReceipt(sessionId: string, submissionId: string): Promise<void> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSubmissionReceipt) return;
    const receipt = await accountBoundRequest(() => cowork.getSubmissionReceipt(sessionId, submissionId)).catch(() => null);
    const item = store.getState().followUps[sessionId]?.find(row => row.submissionId === submissionId);
    if (!receipt || !item || item.phase !== FollowUpPhase.Checking && item.phase !== FollowUpPhase.Sending) return;
    if (receipt.message) {
      const { id, content, metadata } = receipt.message;
      store.dispatch(addMessage({ sessionId, message: receipt.message }));
      if (metadata?.dshDelivery) store.dispatch(updateMessageContent({ sessionId, messageId: id, content, metadata }));
    }
    if (receipt.state === CoworkSubmissionReceiptState.Missing) {
      store.dispatch(markFollowUpUnsent({ sessionId, submissionId }));
    } else if (receipt.state === CoworkSubmissionReceiptState.Accepted) {
      store.dispatch(setFollowUpPhase({ sessionId, submissionId, phase: FollowUpPhase.Accepted }));
    }
  }

  async continueSession(options: CoworkContinueOptions): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) {
      console.error('Cowork API not available');
      return false;
    }

    const state = store.getState().cowork;
    if (state.compactingSessionIds.includes(options.sessionId)) {
      console.debug(`[CoworkService] continue was ignored because manual context compaction is running for session ${options.sessionId}.`);
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkContextCompactingSendBlocked'),
      }));
      return false;
    }

    sessionViewportStore.delete(options.sessionId);
    if (!options.submissionId) {
      this.setCurrentSessionStreaming(options.sessionId, true, 'continue_session_requested');
      store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'running' }));
    }

    const account = store.getState().auth;
    const analytics = beginTaskSubmission(undefined, options.sessionId);
    const result = await accountBoundRequest(() => cowork.continueSession({
      retryMessageId: options.retryMessageId,
      submissionId: options.submissionId ?? crypto.randomUUID(),
      analytics,
      sessionId: options.sessionId,
      prompt: options.prompt,
      systemPrompt: options.systemPrompt,
      collaborationMode: options.collaborationMode,
      activeSkillIds: options.activeSkillIds,
      inheritedSkillIds: options.inheritedSkillIds,
      runtimeSkillIds: options.runtimeSkillIds,
      kitIds: options.kitIds,
      kitReferences: options.kitReferences,
      resolvedKitCapabilities: options.resolvedKitCapabilities,
      imageAttachments: options.imageAttachments,
      localInput: options.localInput,
      stagedAttachments: options.stagedAttachments,
      mediaSelection: options.mediaSelection,
      mediaReferences: options.mediaReferences,
      selectedTextSnippets: options.selectedTextSnippets,
      browserAnnotations: options.browserAnnotations,
    })).catch(async error => {
      finishTaskSubmission(analytics, undefined, error);
      if (sameAccountContext(account, store.getState().auth)) {
        if (options.submissionId) {
          const { sessionId, submissionId } = options;
          store.dispatch(setFollowUpPhase({ sessionId, submissionId, phase: FollowUpPhase.Checking }));
          await this.checkFollowUpReceipt(sessionId, submissionId);
        } else this.setCurrentSessionStreaming(options.sessionId, false, 'continue_session_failed');
      }
      throw error;
    });
    finishTaskSubmission(analytics, result.success ? options.sessionId : undefined, result.code ?? result.error);
    if (result.cancelled) {
      if (options.submissionId) {
        store.dispatch(setFollowUpPhase({ sessionId: options.sessionId, submissionId: options.submissionId, phase: FollowUpPhase.Cancelled }));
      } else {
        // Stop publishes the authoritative outcome. Do not turn it into a send error.
        this.setCurrentSessionStreaming(options.sessionId, false, 'continue_session_cancelled');
      }
      return false;
    }
    if (!result.success) {
      this.setCurrentSessionStreaming(options.sessionId, false, 'continue_session_failed');
      if (result.engineStatus) {
        this.notifyOpenClawStatus(result.engineStatus);
      }
      if (result.code !== 'ENGINE_NOT_READY') {
        store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'error' }));
        if (result.error) {
          if (result.recoveryRequired) {
            const activeSession = store.getState().cowork.currentSession;
            const currentMatches = activeSession?.id === options.sessionId ? activeSession : null;
            const recovery = currentMatches
              ? resolveSessionRecoveryPresentation({
                legacyContinuationToken: currentMatches.legacyContinuationToken,
                historyRecoveryToken: currentMatches.historyRecoveryToken,
              })
              : null;
            if (recovery?.hasAnyRecovery && recovery.primaryNoticeKey) {
              window.dispatchEvent(new CustomEvent(SESSION_RECOVERY_NOTICE_HIGHLIGHT_EVENT, {
                detail: { sessionId: options.sessionId },
              }));
              window.dispatchEvent(new CustomEvent('app:showToast', {
                detail: i18nService.t(recovery.primaryNoticeKey),
              }));
            } else if (!currentMatches || !hasTrailingRecoveryRequiredMessage(currentMatches.messages)) {
              store.dispatch(addMessage({
                sessionId: options.sessionId,
                message: {
                  id: `error-${Date.now()}`,
                  type: 'system',
                  content: i18nService.t('coworkErrorSessionContinueFailed').replace('{error}', result.error),
                  timestamp: Date.now(),
                  metadata: { isError: true, recoveryRequired: true },
                },
              }));
            }
          } else {
            store.dispatch(addMessage({
              sessionId: options.sessionId,
              message: {
                id: `error-${Date.now()}`,
                type: 'system',
                content: i18nService.t('coworkErrorSessionContinueFailed').replace('{error}', result.error),
                timestamp: Date.now(),
              },
            }));
          }
        }
      }
      if (result.recoveryRequired) {
        this.logDiagnostic('debug', `Follow-up blocked pending recovery session=${options.sessionId}`);
        void this.refreshSessionRecoveryTokens(options.sessionId);
      }
      // Show a user-visible error message in the session
      const errorContent = result.error
        ? resolveSessionRequestErrorMessage(result.error, result.code, result.engineStatus)
        : '';
      // An unclassified error already appears verbatim in the "continue failed" message above.
      if (errorContent && (result.code === 'ENGINE_NOT_READY' || errorContent !== result.error)) {
        store.dispatch(addMessage({
          sessionId: options.sessionId,
          message: {
            id: `error-${Date.now()}`,
            type: 'system',
            content: errorContent,
            timestamp: Date.now(),
          },
        }));
      }
      console.error('Failed to continue session:', result.error);
      return false;
    }

    return true;
  }

  async submitSteer(options: CoworkSteerRequest): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.submitSteer) {
      console.error('Cowork steer API not available');
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkSteerUnavailable'),
      }));
      return false;
    }

    const { sessionId, clientSteerId, imageAttachments, stagedAttachments, selectedTextSnippets, browserAnnotations } = options;
    if (store.getState().cowork.pendingSteers[sessionId]?.some(item => item.id === clientSteerId)) {
      return this.submitQueuedFollowUp(sessionId, clientSteerId);
    }
    const text = options.text.trim();
    if (!text && !imageAttachments?.length && !stagedAttachments?.length && !selectedTextSnippets?.length
      && !browserAnnotations?.length) return false;

    const now = Date.now();
    const authStateAtStart = store.getState().auth;
    store.dispatch(addPendingSteer({
      id: clientSteerId,
      sessionId,
      imageAttachments,
      stagedAttachments,
      selectedTextSnippets,
      browserAnnotations,
      ownerAccountKey: authStateAtStart.ownerAccountKey,
      accountGeneration: authStateAtStart.accountGeneration,
      text,
      status: CoworkSteerStatus.Pending,
      createdAt: now,
      updatedAt: now,
    }));

    return this.submitQueuedFollowUp(options.sessionId, options.clientSteerId);
  }

  async submitBtw(
    options: CoworkBtwSubmitRequest & {
      displayQuestion?: string;
      selectedTextSnippets?: CoworkSelectedTextSnippet[];
    },
  ): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.submitBtw || !cowork.onStreamBtwResult) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkBtwUnavailable'),
      }));
      this.logDiagnostic(
        'warn',
        `[CoworkBtw] API unavailable for session ${options.sessionId}`,
      );
      return false;
    }

    const question = normalizeCoworkBtwQuestion(options.question);
    const selectedTextSnippets = (options.selectedTextSnippets ?? []).map(
      snippet => ({ ...snippet }),
    );
    const normalizedDisplayQuestion = normalizeCoworkBtwQuestion(
      options.displayQuestion ?? options.question,
    );
    const displayQuestion = normalizedDisplayQuestion
      || (selectedTextSnippets.length > 0 ? '' : question);
    if (!question) {
      return false;
    }
    const existing = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
      ?.entries.find(entry => entry.status === CoworkBtwStatus.Pending);
    if (existing) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkBtwAlreadyPending'),
      }));
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] ignored duplicate submission for session ${options.sessionId}; pending=${existing.runId}`,
      );
      return false;
    }

    const createdAt = Date.now();
    store.dispatch(openBtwThread({ sessionId: options.sessionId }));
    store.dispatch(appendBtwEntry({
      runId: options.runId,
      sessionId: options.sessionId,
      question: displayQuestion,
      ...(selectedTextSnippets.length > 0 ? { selectedTextSnippets } : {}),
      status: CoworkBtwStatus.Pending,
      createdAt,
    }));
    this.logDiagnostic(
      'debug',
      `[CoworkBtw] submitting run ${options.runId} for session ${options.sessionId}; chars=${question.length}`,
    );

    try {
      const result = await accountBoundRequest(async () => cowork.submitBtw({
        sessionId: options.sessionId,
        runId: options.runId,
        question,
      }));
      if (result.success) {
        return true;
      }
      const current = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
        ?.entries.find(entry => entry.runId === options.runId);
      const error = result.error
        ? classifyError(result.error)
        : i18nService.t('coworkBtwFailed');
      if (current?.runId === options.runId && current.status === CoworkBtwStatus.Pending) {
        store.dispatch(settleBtwEntry({
          ...current,
          status: CoworkBtwStatus.Failed,
          error,
          completedAt: Date.now(),
        }));
      }
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: error }));
      this.logDiagnostic(
        'warn',
        `[CoworkBtw] rejected run ${options.runId} for session ${options.sessionId}; errorChars=${error.length}`,
      );
      return false;
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : i18nService.t('coworkBtwFailed');
      const current = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
        ?.entries.find(entry => entry.runId === options.runId);
      if (current?.runId === options.runId && current.status === CoworkBtwStatus.Pending) {
        store.dispatch(settleBtwEntry({
          ...current,
          status: CoworkBtwStatus.Failed,
          error: message,
          completedAt: Date.now(),
        }));
      }
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
      this.logDiagnostic(
        'error',
        `[CoworkBtw] transport failed for run ${options.runId} in session ${options.sessionId}; `
        + `errorType=${error instanceof Error ? error.name : typeof error}; `
        + `errorChars=${message.length}`,
      );
      return false;
    }
  }

  async abortBtw(options: CoworkBtwAbortRequest): Promise<boolean> {
    const abortKey = JSON.stringify([options.sessionId, options.runId]);
    const current = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
      ?.entries.find(entry => entry.runId === options.runId);
    if (!current || current.status !== CoworkBtwStatus.Pending) {
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] ignored stop without a matching pending renderer request; `
        + `session=${options.sessionId}; run=${options.runId}`,
      );
      return false;
    }
    if (this.btwAbortRunIds.has(abortKey)) {
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] ignored duplicate stop; session=${options.sessionId}; run=${options.runId}`,
      );
      return false;
    }

    const cowork = window.electron?.cowork;
    if (!cowork?.abortBtw) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkBtwUnavailable'),
      }));
      this.logDiagnostic(
        'warn',
        `[CoworkBtw] stop API unavailable for session ${options.sessionId}`,
      );
      return false;
    }

    this.btwAbortRunIds.add(abortKey);
    this.logDiagnostic(
      'debug',
      `[CoworkBtw] stopping run ${options.runId} for session ${options.sessionId}`,
    );
    try {
      const result = await accountBoundRequest(async () => cowork.abortBtw(options));
      if (!result.success) {
        const message = result.error
          ? classifyError(result.error)
          : i18nService.t('coworkBtwStopFailed');
        window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
        this.logDiagnostic(
          'warn',
          `[CoworkBtw] stop rejected for run ${options.runId} in session ${options.sessionId}; `
          + `errorChars=${message.length}`,
        );
        return false;
      }

      const pending = store.getState().cowork.btwThreadsBySessionId[options.sessionId]
        ?.entries.find(entry => entry.runId === options.runId);
      if (result.aborted && pending?.status === CoworkBtwStatus.Pending) {
        store.dispatch(settleBtwEntry({
          ...pending,
          status: CoworkBtwStatus.Stopped,
          completedAt: Date.now(),
        }));
      }
      this.logDiagnostic(
        'debug',
        `[CoworkBtw] stop completed for run ${options.runId} in session ${options.sessionId}; `
        + `aborted=${result.aborted ? 'yes' : 'no'}`,
      );
      return true;
    } catch (error) {
      const message = i18nService.t('coworkBtwStopFailed');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
      this.logDiagnostic(
        'error',
        `[CoworkBtw] stop transport failed for run ${options.runId} in session ${options.sessionId}; `
        + `errorType=${error instanceof Error ? error.name : typeof error}`,
      );
      return false;
    } finally {
      this.btwAbortRunIds.delete(abortKey);
    }
  }

  /** Re-fetches a finished turn's credit usage from the server ledger. */
  async refreshTurnUsage(sessionId: string, messageId: string): Promise<CoworkTurnUsage | null> {
    const cowork = window.electron?.cowork;
    if (!cowork?.refreshTurnUsage) return null;
    const turnUsage = await cowork.refreshTurnUsage({ sessionId, messageId });
    if (turnUsage) {
      store.dispatch(setMessageTurnUsage({ sessionId, messageId, turnUsage }));
    }
    return turnUsage;
  }

  async runGoalCommand(options: { sessionId: string; command: string }): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.runGoalCommand) {
      console.error('Cowork goal command API not available');
      return false;
    }

    const command = options.command.trim();
    const action = command.split(/\s+/, 2)[1] ?? 'status';
    const normalizedAction = action.toLowerCase();
    this.logDiagnostic(
      'debug',
      `running goal command for session ${options.sessionId}, action ${action}`,
    );
    const stateBeforeGoalCommand = store.getState();
    const currentSessionBeforeGoalCommand = stateBeforeGoalCommand.cowork.currentSession?.id === options.sessionId
      ? stateBeforeGoalCommand.cowork.currentSession
      : undefined;
    const listedSessionBeforeGoalCommand = stateBeforeGoalCommand.cowork.sessions.find(
      session => session.id === options.sessionId,
    );
    const previousStatus = currentSessionBeforeGoalCommand?.status ?? listedSessionBeforeGoalCommand?.status;
    const existingGoal = currentSessionBeforeGoalCommand?.goal ?? listedSessionBeforeGoalCommand?.goal ?? null;
    const hasNonCompleteGoal = Boolean(existingGoal && existingGoal.status !== CoworkGoalStatus.Complete);
    const isNonStartingAction =
      normalizedAction === 'status'
      || normalizedAction === 'pause'
      || normalizedAction === 'clear'
      || normalizedAction === 'edit';
    const mayStartRun =
      normalizedAction === 'resume'
      || (!isNonStartingAction && !hasNonCompleteGoal);
    if (mayStartRun) {
      this.setCurrentSessionStreaming(options.sessionId, true, 'goal_command_requested');
      store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: 'running' }));
    }
    const result = await accountBoundRequest(async () => cowork.runGoalCommand({
      sessionId: options.sessionId,
      command,
    }));
    if (!result.success) {
      if (mayStartRun) {
        this.setCurrentSessionStreaming(options.sessionId, false, 'goal_command_failed');
        if (previousStatus && previousStatus !== 'running') {
          store.dispatch(updateSessionStatus({ sessionId: options.sessionId, status: previousStatus }));
        }
      }
      if (result.engineStatus) {
        this.notifyOpenClawStatus(result.engineStatus);
      }
      const errorContent = result.code === 'ENGINE_NOT_READY'
        ? resolveEngineNotReadyMessage(result.engineStatus)
        : result.code === CoworkGoalErrorCode.NotFound
          ? i18nService.t('coworkGoalNotSet')
          : classifyError(result.error || 'Failed to run goal command');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: errorContent }));
      console.error('[CoworkGoal] goal command failed:', result.error);
      return false;
    }

    const goal = normalizeCoworkGoal(result.goal);
    store.dispatch(updateSessionGoal({ sessionId: options.sessionId, goal }));
    if (normalizedAction === 'status' || command.toLowerCase() === '/goal') {
      const detail = goal ? getGoalStatusToast(goal) : i18nService.t('coworkGoalNotSet');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail }));
    }
    if (mayStartRun && result.isRunning === false) {
      const latestCoworkState = store.getState().cowork;
      const latestStatus = latestCoworkState.currentSession?.id === options.sessionId
        ? latestCoworkState.currentSession.status
        : latestCoworkState.sessions.find(session => session.id === options.sessionId)?.status;
      if (latestStatus === 'running') {
        this.setCurrentSessionStreaming(options.sessionId, false, 'goal_command_no_turn');
        store.dispatch(updateSessionStatus({
          sessionId: options.sessionId,
          status: previousStatus && previousStatus !== 'running' ? previousStatus : 'idle',
        }));
      }
    }
    return true;
  }

  hasGoalActionApi(): boolean {
    return typeof window.electron?.cowork?.runGoalAction === 'function';
  }

  async runGoalAction(options: CoworkGoalActionRequest): Promise<{ success: boolean; stale?: boolean; code?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.runGoalAction) {
      return { success: false };
    }
    const result = await accountBoundRequest(async () => cowork.runGoalAction!(options));
    if (result.goal !== undefined) {
      store.dispatch(updateSessionGoal({ sessionId: options.sessionId, goal: normalizeCoworkGoal(result.goal) }));
    }
    if (!result.success) {
      if (result.engineStatus) {
        this.notifyOpenClawStatus(result.engineStatus);
      }
      const detail = result.stale
        ? i18nService.t('coworkGoalStaleConflict')
        : result.code === CoworkGoalErrorCode.InvalidTransition
          ? (result.error || i18nService.t('coworkGoalRoundLimitReached'))
          : result.code === 'ENGINE_NOT_READY'
            ? resolveEngineNotReadyMessage(result.engineStatus)
            : classifyError(result.error || 'Failed to run goal action');
      window.dispatchEvent(new CustomEvent('app:showToast', { detail }));
      return { success: false, stale: result.stale, code: result.code };
    }
    return { success: true };
  }

  async setPlanMode(options: { sessionId: string; active: boolean; silent?: boolean }): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.setPlanMode) return false;
    const result = await accountBoundRequest(async () => cowork.setPlanMode!({
      sessionId: options.sessionId,
      active: options.active,
    }));
    if (!result.success) {
      if (result.engineStatus) {
        this.notifyOpenClawStatus(result.engineStatus);
      }
      const message = result.code === 'ENGINE_NOT_READY'
        ? resolveEngineNotReadyMessage(result.engineStatus)
        : (result.error || 'Failed to update plan mode');
      window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, {
        detail: { message, tone: ToastTone.Error },
      }));
      return false;
    }
    if (result.plan) {
      store.dispatch(updateSessionPlanState({ sessionId: options.sessionId, plan: result.plan }));
    }
    return true;
  }

  async hydrateSessionModes(sessionId: string): Promise<void> {
    const cowork = window.electron?.cowork;
    if (!cowork?.hydrateSessionModes) return;
    try {
      const result = await accountBoundRequest(async () => cowork.hydrateSessionModes!({ sessionId }));
      if (!result?.success) return;
      store.dispatch(updateSessionPlanState({ sessionId, plan: result.plan }));
      const current = store.getState().cowork.currentSession;
      const normalized = normalizeCoworkGoal(result.goal);
      if (current?.id === sessionId || normalized !== null) {
        store.dispatch(updateSessionGoal({ sessionId, goal: normalized }));
      }
    } catch {
      // Non-fatal; projection control stream will refresh once DSH connects.
    }
  }

  restoreStop(sessionId: string, runId?: string): void {
    const state = store.getState().cowork;
    if (state.stopRequests[sessionId] || state.currentSession?.id !== sessionId
      || displayedStopTarget(state.currentSession).runId !== runId) return;
    const id = this.queuedFollowUpCoordinator.handleStopRequested(sessionId, runId);
    if (id !== undefined) this.queuedFollowUpCoordinator.handleStopUnconfirmed(sessionId, id);
  }

  async stopSession(sessionId: string, displayed?: CoworkSession): Promise<boolean> {
    return this.stopSessionRuntime(sessionId, displayed);
  }

  async submitQueuedFollowUp(sessionId: string, steerId: string, interruptTurnId?: string): Promise<boolean> {
    return this.queuedFollowUpCoordinator.submitSelected(sessionId, steerId, interruptTurnId);
  }

  async stopSessionForSwitch(sessionId: string, target: DesktopStopTarget): Promise<boolean> {
    return this.stopSessionRuntime(sessionId, undefined, undefined, target);
  }

  private async stopSessionRuntime(
    sessionId: string, displayed?: CoworkSession, requestId?: number, confirmedTarget?: DesktopStopTarget,
  ): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const state = store.getState().cowork;
    const existing = state.stopRequests[sessionId];
    if (requestId !== undefined ? existing?.id !== requestId : existing && !existing.failed) return false;
    const session = displayed ?? state.currentSession;
    const target = confirmedTarget ?? displayedStopTarget(session?.id === sessionId ? session : undefined);
    const id = requestId ?? this.queuedFollowUpCoordinator.handleStopRequested(sessionId, target.runId);
    if (id === undefined) return false;
    const stopContext = `sessionId=${sessionId} runId=${target.runId ?? 'unknown'} request=${id}`;
    this.logDiagnostic('info', `[DesktopStop] Requested ${stopContext}`);
    const timer = setTimeout(() => this.queuedFollowUpCoordinator.handleStopUnconfirmed(sessionId, id), DesktopStopTiming.Details);
    const result = await accountBoundRequest(() => cowork.stopSession(sessionId, target)).catch(() => ({
      success: false, pending: false, stale: false, ipcFailed: true,
    })).finally(() => clearTimeout(timer));
    if (result.stale) {
      this.logDiagnostic('info', `[DesktopStop] Stale target ${stopContext}`);
      store.dispatch(endStopRequest({ sessionId, id }));
      return false;
    }
    if (!result.success || result.pending) {
      if (result.success) this.logDiagnostic('info', `[DesktopStop] Pending confirmation ${stopContext}`);
      // A direction change also waits for the terminal event, which can precede this reply.
      if (requestId !== undefined && result.success) return true;
      if (!result.success) store.dispatch(endStopRequest({ sessionId, id, failed: true }));
      this.queuedFollowUpCoordinator.handleStopUnconfirmed(sessionId, id);
      if (!result.success) this.logDiagnostic('warn', `[DesktopStop] Request failed ${stopContext} ipcFailed=${'ipcFailed' in result}`);
      return false;
    }
    // Main publishes the observed outcome. A late reply must not discard a successor's stream.
    if (store.getState().cowork.stopRequests[sessionId]?.id === id) this.clearPendingStreamMessageUpdates(sessionId);
    this.logDiagnostic('info', `[DesktopStop] Completed ${stopContext}`);
    return true;
  }

  async deleteSession(sessionId: string): Promise<boolean> {
    return (await this.deleteSessionWithResult(sessionId)).success;
  }

  async deleteSessionWithResult(sessionId: string): Promise<{ success: boolean; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork) return { success: false, error: i18nService.t('deleteTaskFailed') };

    const result = await accountBoundRequest(async () => cowork.deleteSession(sessionId));
    if (result.success) {
      this.queuedFollowUpCoordinator.clearSession(sessionId);
      sessionViewportStore.delete(sessionId);
      clearHeightCache(sessionId);
      store.dispatch(clearParentSideChats(sessionId));
      store.dispatch(deleteSessionAction(sessionId));
      return { success: true };
    }

    console.error('Failed to delete session:', result.error);
    return { success: false, error: result.error || i18nService.t('deleteTaskFailed') };
  }

  async deleteSessions(sessionIds: string[]): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const result = await accountBoundRequest(async () => cowork.deleteSessions(sessionIds));
    if (result.success) {
      sessionIds.forEach(sessionId => {
        this.queuedFollowUpCoordinator.clearSession(sessionId);
        clearHeightCache(sessionId);
        store.dispatch(clearParentSideChats(sessionId));
      });
      sessionViewportStore.deleteMany(sessionIds);
      store.dispatch(deleteSessionsAction(sessionIds));
      return true;
    }

    console.error('Failed to batch delete sessions:', result.error);
    return false;
  }

  async deleteSubagentSession(parentSessionId: string, runId: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.deleteSubagentSession) return false;

    const result = await accountBoundRequest(async () => cowork.deleteSubagentSession({ parentSessionId, runId }));
    if (result.success) {
      return result.deleted ?? true;
    }

    console.error('Failed to delete subagent session:', result.error);
    return false;
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<{ success: boolean; pinOrder: number | null }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.setSessionPinned) return { success: false, pinOrder: null };

    const result = await accountBoundRequest(async () => cowork.setSessionPinned({ sessionId, pinned }));
    if (result.success) {
      const pinOrder = result.pinOrder ?? null;
      store.dispatch(updateSessionPinned({ sessionId, pinned, pinOrder }));
      return { success: true, pinOrder };
    }

    console.error('Failed to update session pin:', result.error);
    return { success: false, pinOrder: null };
  }

  async renameSession(sessionId: string, title: string): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.renameSession) return false;

    const normalizedTitle = title.trim();
    if (!normalizedTitle) return false;

    const result = await accountBoundRequest(async () => cowork.renameSession({ sessionId, title: normalizedTitle }));
    if (result.success) {
      store.dispatch(updateSessionTitle({ sessionId, title: normalizedTitle }));
      return true;
    }

    console.error('Failed to rename session:', result.error);
    return false;
  }

  private readonly messageEditSessions = new Set<string>();

  private async runMessageEdit(
    sessionId: string,
    action: () => Promise<CoworkMessageEditResult>,
    options: { keepLoadedRange?: boolean } = {},
  ): Promise<CoworkMessageEditResult> {
    const account = store.getState().auth;
    const accountIsCurrent = () => sameAccountContext(account, store.getState().auth);
    this.messageEditSessions.add(sessionId);
    // Fence already-running page refreshes before replacing the history projection.
    this.latestLoadSessionRequestId += 1;
    this.messageWindowRequestGeneration += 1;
    this.railIndexRequestGeneration += 1;
    this.railIndexInFlightBySessionId.delete(sessionId);
    try {
      const result = await accountBoundRequest(action);
      if (result.success || result.pending) {
        this.queuedFollowUpCoordinator.clearSession(sessionId);
        let invalidated = false;
        const invalidate = (railIndex?: CoworkMessageRailIndexItem[]) => {
          if (invalidated || !accountIsCurrent()) return;
          invalidated = true;
          this.clearAutomaticContextUsageSuppression(sessionId);
          this.contextUsageBackoffUntil.delete(sessionId);
          this.sessionEntryContextUsageRefreshAt.delete(sessionId);
          store.dispatch(invalidateEditedHistory(sessionId));
          store.dispatch(clearSessionArtifacts(sessionId));
          clearHeightCache(sessionId);
          if (!options.keepLoadedRange) {
            sessionViewportStore.delete(sessionId);
          }
          if (railIndex) store.dispatch(setMessageRailIndex({ sessionId, items: railIndex }));
        };
        const isCurrent = store.getState().cowork.currentSessionId === sessionId;
        if (isCurrent && options.keepLoadedRange) {
          // The view stays on screen while it is replaced: fetch everything first, then swap the
          // derived state and the messages together so no half-updated frame is painted.
          const railIndex = await window.electron.cowork.getSessionMessageRailIndex?.(sessionId)
            .then(rail => rail.success ? rail.items : undefined)
            .catch((): undefined => undefined);
          if (!accountIsCurrent()) throw new Error(i18nService.t('accountSessionChanged'));
          await this.loadSession(sessionId, {
            isCurrent: accountIsCurrent,
            preserveLoadedRange: true, historyReplaced: true, beforeApply: () => invalidate(railIndex),
          });
          invalidate();
        } else {
          invalidate();
          if (isCurrent) await this.loadSession(sessionId);
        }
      }
      return result;
    } finally {
      this.messageEditSessions.delete(sessionId);
    }
  }

  async editMessage(request: CoworkMessageEditRequest): Promise<CoworkMessageEditResult> {
    return this.runMessageEdit(request.sessionId, () => window.electron.cowork.editMessage(request));
  }

  async recoverMessageEdit(sessionId: string, operationId: string): Promise<CoworkMessageEditResult> {
    return this.runMessageEdit(sessionId, () => window.electron.cowork.recoverMessageEdit({ sessionId, operationId }));
  }

  /** Shows another version of an edited message; the conversation after it follows. */
  async switchMessageVersion(request: CoworkMessageVersionSwitchRequest): Promise<CoworkMessageEditResult> {
    let result: CoworkMessageEditResult;
    try {
      // Reload in place: the reader stays at the switched message instead of jumping to the end.
      result = await this.runMessageEdit(request.sessionId,
        () => window.electron.cowork.switchMessageVersion(request), { keepLoadedRange: true });
    } catch (error) {
      console.error('[CoworkEdit] version switch request failed:', error);
      result = { success: false };
    }
    if (!result.success) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: result.error ?? i18nService.t('coworkVersionSwitchFailed'),
      }));
    }
    return result;
  }

  // The reset notification precedes device registration. A session bound to a
  // known data space only becomes eligible once the bridge verifies that space.
  watchReadOnlyRecovery(sessionId: string): () => void {
    const remote = window.electron.remote;
    let active = true;
    let registration: string | undefined;
    const update = (state: RemoteSettingsState) => {
      if (!active || !state.recoveryNewTasksOnly || state.accountTransitionPending) return;
      const next = JSON.stringify([state.accountEpoch, state.deviceId, state.connected]);
      if (next === registration) return;
      const refresh = registration !== undefined || !!state.deviceId;
      registration = next;
      if (refresh) void this.refreshSessionRecoveryTokens(sessionId);
    };
    const unsubscribe = remote.onChanged(update);
    void remote.state(false).then(state => {
      if (registration === undefined) update(state);
    }).catch(() => { /* A later registration notification can still refresh the session. */ });
    return () => { active = false; unsubscribe(); };
  }

  async refreshSessionRecoveryTokens(sessionId: string, awaitRecovery = false): Promise<void> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSession) return;
    const startedAt = awaitRecovery ? Date.now() : 0;
    if (awaitRecovery) this.logDiagnostic('debug', `Recovery recheck requested session=${sessionId}`);
    try {
      const result = await accountBoundRequest(() => awaitRecovery
        ? cowork.getSession(sessionId, { awaitRecovery: true }) : cowork.getSession(sessionId));
      const current = store.getState().cowork.currentSession?.id === sessionId;
      if (awaitRecovery) {
        const loaded = result.success && !!result.session;
        this.logDiagnostic(loaded ? 'debug' : 'warn',
          `Recovery recheck finished session=${sessionId} loaded=${loaded} current=${current} `
          + `historyRecoveryAvailable=${!!result.session?.historyRecoveryToken} elapsedMs=${Date.now() - startedAt}`);
      }
      if (!result.success || !result.session || !current) return;
      store.dispatch(updateCurrentSessionRecoveryTokens({
        sessionId,
        readOnlyHistory: result.session.readOnlyHistory,
        readOnlyRestoreToken: result.session.readOnlyRestoreToken,
        legacyContinuationToken: result.session.legacyContinuationToken,
        historyRecoveryToken: result.session.historyRecoveryToken,
      }));
    } catch {
      this.logDiagnostic('debug', `Recovery refresh failed session=${sessionId} manual=${awaitRecovery}`);
    }
  }

  async continueLegacySession(id: string, token: string): Promise<void> {
    try {
      const result = await accountBoundRequest(() => window.electron.cowork.continueLegacySession(id, token));
      if (!result.success) throw new Error(result.error || i18nService.t('coworkForkFailed'));
      if (store.getState().cowork.currentSession?.id === id) {
        await this.loadSession(id, { historyReplaced: true, isCurrent: () => store.getState().cowork.currentSession?.id === id });
      }
    } catch (error) {
      if (store.getState().cowork.currentSession?.id === id) {
        void this.refreshSessionRecoveryTokens(id);
      }
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: error instanceof Error ? error.message : i18nService.t('coworkForkFailed') }));
    }
  }

  async createFromHistory(id: string, token: string): Promise<void> {
    const startedAt = Date.now();
    this.logDiagnostic('debug', `History recovery requested session=${id}`);
    try {
      const result = await accountBoundRequest(() => window.electron.cowork.createFromHistory(id, token));
      if (!result.success || !result.session) throw new Error(result.error || i18nService.t('coworkForkFailed'));
      store.dispatch(addSession(result.session));
      this.logDiagnostic('debug', `History recovery opened session=${id} target=${result.session.id} elapsedMs=${Date.now() - startedAt}`);
    } catch (error) {
      this.logDiagnostic('warn', `History recovery failed session=${id} elapsedMs=${Date.now() - startedAt}`);
      if (store.getState().cowork.currentSession?.id === id) {
        void this.refreshSessionRecoveryTokens(id);
      }
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: error instanceof Error ? error.message : i18nService.t('coworkForkFailed'),
      }));
    }
  }

  async restoreReadOnlySession(id: string, token: string): Promise<boolean> {
    try {
      const result = await accountBoundRequest(() => window.electron.cowork.restoreReadOnlySession(id, token));
      if (!result.success) throw new Error(result.error || i18nService.t('coworkRestoreReadOnlySessionFailed'));
      if (store.getState().cowork.currentSession?.id === id) {
        await this.loadSession(id, { historyReplaced: true, isCurrent: () => store.getState().cowork.currentSession?.id === id });
      }
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkRestoreReadOnlySessionSuccess'),
      }));
      return true;
    } catch (error) {
      if (store.getState().cowork.currentSession?.id === id) {
        void this.refreshSessionRecoveryTokens(id);
      }
      window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, {
        detail: {
          message: error instanceof Error ? error.message : i18nService.t('coworkRestoreReadOnlySessionFailed'),
          tone: ToastTone.Error,
        },
      }));
      return false;
    }
  }

  async forkSession(options: CoworkForkSessionOptions): Promise<{ session: CoworkSession | null; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.forkSession) {
      console.warn('[CoworkFork] fork API is unavailable in the renderer bridge');
      return { session: null, error: 'Cowork fork API is unavailable' };
    }

    console.log(`[CoworkFork] requesting a local conversation fork for session ${options.sessionId}`);
    try {
      const result = await accountBoundRequest(async () => cowork.forkSession(options));
      if (result.success && result.session) {
        store.dispatch(addSession(result.session));
        this.setCurrentSessionStreaming(result.session.id, false, 'fork_session_created');
        await this.hydrateSessionModes(result.session.id);
        console.log(`[CoworkFork] renderer received forked session ${result.session.id} successfully`);
        return { session: result.session };
      }

      const error = result.error || i18nService.t('coworkForkFailed');
      window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, {
        detail: { message: error, tone: ToastTone.Error },
      }));
      console.warn(`[CoworkFork] renderer fork request for session ${options.sessionId} was rejected`);
      return { session: null, error };
    } catch (error) {
      const message = error instanceof Error ? error.message : i18nService.t('coworkForkFailed');
      window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, {
        detail: { message, tone: ToastTone.Error },
      }));
      console.error('[CoworkFork] renderer fork request failed:', error);
      return { session: null, error: message };
    }
  }

  async listDelegatedRunsForAgent(
    agentId: string,
    limit: number,
    offset = 0,
  ): Promise<{ success: boolean; runs?: SubagentSessionSummary[]; hasMore?: boolean; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.listSubagentSessionsByAgent) {
      return { success: false, error: 'Subagent listing API is unavailable' };
    }
    try {
      const result = await accountBoundRequest(async () => (
        cowork.listSubagentSessionsByAgent({
          agentId,
          limit,
          offset,
          crossAgentOnly: true,
        })
      ));
      return {
        success: Boolean(result?.success),
        runs: (result?.runs as SubagentSessionSummary[] | undefined) ?? [],
        hasMore: Boolean(result?.hasMore),
        error: result?.error,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to list delegated runs',
      };
    }
  }

  async searchDelegatedRuns(
    query: string,
    limit = 30,
    filter?: DelegatedRunFilter,
  ): Promise<{ success: boolean; runs?: SubagentSessionSummary[]; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.searchSubagentSessions) {
      return { success: true, runs: [] };
    }
    try {
      const result = await accountBoundRequest(async () => (
        cowork.searchSubagentSessions!({ query, limit, ...filter })
      ));
      return {
        success: Boolean(result?.success),
        runs: (result?.runs as SubagentSessionSummary[] | undefined) ?? [],
        error: result?.error,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to search delegated runs',
      };
    }
  }

  async promoteDelegatedRun(options: {
    parentSessionId: string;
    runId: string;
    initialPrompt?: string;
  }): Promise<{ session: CoworkSession | null; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.promoteSubagentRun) {
      return { session: null, error: 'Promote delegated run API is unavailable' };
    }
    // The header, sidebar and follow-up composer can all target the same run.
    if (this.promotingRunIds.has(options.runId)) return { session: null };
    this.promotingRunIds.add(options.runId);
    try {
      const result = await accountBoundRequest(async () => (
        cowork.promoteSubagentRun!({
          parentSessionId: options.parentSessionId,
          runId: options.runId,
          initialPrompt: options.initialPrompt,
        })
      ));
      if (result.success && result.session) {
        const { session } = result;
        if (session.agentId && session.agentId !== store.getState().agent.currentAgentId) {
          agentService.switchAgent(session.agentId);
          void this.loadSessions(session.agentId);
        }
        this.showSession(session);
        this.setCurrentSessionStreaming(session.id, false, 'delegated_run_promoted');
        await this.hydrateSessionModes(session.id);
        if (options.initialPrompt === undefined) {
          requestAnimationFrame(() => {
            if (store.getState().cowork.currentSession?.id !== session.id) return;
            window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, { detail: { clear: false } }));
          });
        }
        return { session };
      }
      const error = result.error || i18nService.t('delegatedRunPromoteFailed');
      window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, {
        detail: { message: error, tone: ToastTone.Error },
      }));
      return { session: null, error };
    } catch (error) {
      const message = error instanceof Error ? error.message : i18nService.t('delegatedRunPromoteFailed');
      window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, {
        detail: { message, tone: ToastTone.Error },
      }));
      return { session: null, error: message };
    } finally {
      this.promotingRunIds.delete(options.runId);
    }
  }

  async deleteDelegatedRun(
    parentSessionId: string,
    runId: string,
  ): Promise<{ success: boolean; deleted?: boolean; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.deleteSubagentSession) {
      return { success: false, error: 'Subagent delete API is unavailable' };
    }
    try {
      const result = await accountBoundRequest(async () => (
        cowork.deleteSubagentSession({ parentSessionId, runId })
      ));
      return result ?? { success: false, error: 'Failed to delete delegated run' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete delegated run',
      };
    }
  }

  async exportSessionResultImage(options: {
    rect: { x: number; y: number; width: number; height: number };
    defaultFileName?: string;
  }): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.exportResultImage) {
      return { success: false, error: 'Cowork export API not available' };
    }

    try {
      const result = await accountBoundRequest(async () => cowork.exportResultImage(options));
      return result ?? { success: false, error: 'Failed to export session image' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export session image',
      };
    }
  }

  async captureSessionImageChunk(options: {
    rect: { x: number; y: number; width: number; height: number };
  }): Promise<{ success: boolean; width?: number; height?: number; pngBase64?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.captureImageChunk) {
      return { success: false, error: 'Cowork capture API not available' };
    }

    try {
      const result = await accountBoundRequest(async () => cowork.captureImageChunk(options));
      return result ?? { success: false, error: 'Failed to capture session image chunk' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to capture session image chunk',
      };
    }
  }

  async saveSessionResultImage(options: {
    pngBase64: string;
    defaultFileName?: string;
  }): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.saveResultImage) {
      return { success: false, error: 'Cowork save image API not available' };
    }

    try {
      const result = await accountBoundRequest(async () => cowork.saveResultImage(options));
      return result ?? { success: false, error: 'Failed to save session image' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save session image',
      };
    }
  }

  async exportSessionDiagnostics(options: {
    sessionId: string;
  }): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> {
    const cowork = window.electron?.cowork;
    if (!cowork?.exportSessionDiagnostics) {
      return { success: false, error: 'Cowork diagnostics export API not available' };
    }

    try {
      const result = await accountBoundRequest(async () => cowork.exportSessionDiagnostics(options));
      return result ?? { success: false, error: 'Failed to export session diagnostics' };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export session diagnostics',
      };
    }
  }

  async loadSession(
    sessionId: string,
    options: {
      preserveLoadedRange?: boolean;
      preferLocalHistory?: boolean;
      isCurrent?: () => boolean;
      /** The stored history itself changed, so the in-memory window is never the newer one. */
      historyReplaced?: boolean;
      /** Runs in the same tick as the session update, so both land in one render. */
      beforeApply?: () => void;
    } = {},
  ): Promise<CoworkSession | null> {
    try {
      const cowork = window.electron?.cowork;
      if (!cowork || options.isCurrent?.() === false) return null;
      const requestId = ++this.latestLoadSessionRequestId;
      const previouslyLoadedSession = store.getState().cowork.currentSession;

      const result = await accountBoundRequest(async () => options.preferLocalHistory
        ? cowork.getSession(sessionId, { preferLocalHistory: true })
        : cowork.getSession(sessionId));
      if (options.isCurrent?.() === false) return null;
      if (result.success && result.session) {
        this.logDiagnostic(
          'info',
          `received session ${sessionId}; returned ${result.session.messages.length} of ${result.session.totalMessages} messages from offset ${result.session.messagesOffset}.`,
        );
        // Keep only the latest session load result to avoid stale async overwrites.
        if (requestId !== this.latestLoadSessionRequestId) {
          this.logDiagnostic('debug', `ignored stale session load result for session ${sessionId}.`);
          return result.session;
        }
        let session = result.session;
        if (
          options.preserveLoadedRange
          && previouslyLoadedSession?.id === sessionId
          && cowork.getSessionMessages
        ) {
          const preservedWindow = getPreservedMessageWindow(
            previouslyLoadedSession.messagesOffset,
            session.messagesOffset,
            session.totalMessages,
          );
          if (preservedWindow) {
            let pageResult;
            try {
              pageResult = await accountBoundRequest(async () => cowork.getSessionMessages({
                sessionId,
                ...preservedWindow,
              }));
            } catch (error) {
              this.logDiagnostic(
                'warn',
                `failed to preserve loaded history for session ${sessionId}; keeping the existing view.`,
                error,
              );
              // A replaced history has no existing view worth keeping; fall back to the latest page.
              if (!options.historyReplaced) return previouslyLoadedSession;
            }
            if (options.isCurrent?.() === false) return null;
            if (requestId !== this.latestLoadSessionRequestId) {
              this.logDiagnostic('debug', `ignored stale preserved session load result for session ${sessionId}.`);
              return session;
            }
            if (pageResult?.success && pageResult.messages && pageResult.messages.length > 0) {
              const returnedOffset = pageResult.offset ?? preservedWindow.offset;
              const returnedEnd = returnedOffset + pageResult.messages.length;
              const previouslyLoadedEnd =
                previouslyLoadedSession.messagesOffset + previouslyLoadedSession.messages.length;
              const latestLoadedSession = store.getState().cowork.currentSession;
              const latestLoadedEnd = latestLoadedSession
                ? latestLoadedSession.messagesOffset + latestLoadedSession.messages.length
                : 0;
              if (
                !options.historyReplaced
                && latestLoadedSession?.id === sessionId
                && (
                  latestLoadedSession.messagesOffset < returnedOffset
                  || latestLoadedEnd > returnedEnd
                )
              ) {
                this.logDiagnostic(
                  'debug',
                  `kept a newer in-memory history window for session ${sessionId}; loaded offset=${latestLoadedSession.messagesOffset}, count=${latestLoadedSession.messages.length}; refresh offset=${returnedOffset}, count=${pageResult.messages.length}.`,
                );
                const sessionAdvancedInFlight =
                  latestLoadedSession.messagesOffset !== previouslyLoadedSession.messagesOffset
                  || latestLoadedEnd !== previouslyLoadedEnd
                  || latestLoadedSession.status !== previouslyLoadedSession.status;
                if (!sessionAdvancedInFlight) {
                  if (latestLoadedSession.status !== session.status) {
                    store.dispatch(updateSessionStatus({ sessionId, status: session.status }));
                  }
                  this.setCurrentSessionStreaming(
                    sessionId,
                    session.status === CoworkSessionStatusValue.Running,
                    'load_session_preserved_status_sync',
                  );
                }
                return store.getState().cowork.currentSession ?? latestLoadedSession;
              }
              session = {
                ...session,
                messages: pageResult.messages,
                messagesOffset: returnedOffset,
                totalMessages: pageResult.total ?? session.totalMessages,
                leadingTurnStartTimestamp: pageResult.leadingTurnStartTimestamp ?? null,
                leadingTurnUsage: pageResult.leadingTurnUsage ?? null,
              };
              this.logDiagnostic(
                'debug',
                `preserved loaded history for session ${sessionId}; returned ${session.messages.length} of ${session.totalMessages} messages from offset ${session.messagesOffset}.`,
              );
            } else if (!options.historyReplaced) {
              this.logDiagnostic(
                'warn',
                `failed to preserve loaded history for session ${sessionId}: ${pageResult?.error ?? 'empty result'}; keeping the existing view.`,
              );
              return previouslyLoadedSession;
            }
          }
        } else if (
          !options.historyReplaced
          && previouslyLoadedSession?.id !== sessionId
          && cowork.getSessionMessages
          && !hasPendingConversationSearch(sessionId)
        ) {
          const savedViewport = sessionViewportStore.get(sessionId);
          const defaultMessageIds = new Set(session.messages.map(message => message.id));
          const restoreWindow = getSessionRestoreWindow(
            savedViewport,
            session.messagesOffset,
            session.messages.length,
            session.totalMessages,
            defaultMessageIds,
          );
          if (restoreWindow) {
            try {
              const pageResult = await cowork.getSessionMessages({
                sessionId,
                offset: restoreWindow.offset,
                limit: restoreWindow.limit,
              });
              if (requestId !== this.latestLoadSessionRequestId) {
                this.logDiagnostic('debug', `ignored stale restored window load result for session ${sessionId}.`);
                return session;
              }
              const containsExpected = !restoreWindow.expectedMessageId
                || Boolean(pageResult?.messages?.some(message => message.id === restoreWindow.expectedMessageId));
              if (pageResult?.success && pageResult.messages && pageResult.messages.length > 0 && containsExpected) {
                session = {
                  ...session,
                  messages: pageResult.messages,
                  messagesOffset: pageResult.offset ?? restoreWindow.offset,
                  totalMessages: pageResult.total ?? session.totalMessages,
                  leadingTurnStartTimestamp: pageResult.leadingTurnStartTimestamp ?? null,
                  leadingTurnUsage: pageResult.leadingTurnUsage ?? null,
                };
                this.logDiagnostic(
                  'debug',
                  `restored saved history window for session ${sessionId}; returned ${session.messages.length} of ${session.totalMessages} messages from offset ${session.messagesOffset}.`,
                );
              } else if (pageResult?.success && restoreWindow.expectedMessageId && !containsExpected) {
                this.logDiagnostic(
                  'debug',
                  `saved reading anchor for session ${sessionId} was no longer present in the restored window; falling back to latest page.`,
                );
                sessionViewportStore.delete(sessionId);
              }
            } catch (error) {
              this.logDiagnostic(
                'warn',
                `failed to pre-fetch saved reading window for session ${sessionId}; falling back to latest page.`,
                error,
              );
            }
          }
        }
        const currentSessionBeforeApply = store.getState().cowork.currentSession;
        if (currentSessionBeforeApply?.id && currentSessionBeforeApply.id !== sessionId) {
          sessionViewportStore.captureActiveViewport(currentSessionBeforeApply.id);
        }
        if (options.isCurrent && !options.isCurrent()) return null;
        options.beforeApply?.();
        store.dispatch(setCurrentSession(session));
        this.setCurrentSessionStreaming(sessionId, session.status === 'running', 'load_session_completed');
        this.refreshContextUsageForSessionEntry(sessionId);
        void this.hydrateSessionModes(sessionId);
        void this.loadSessionMessageRailIndex(sessionId);
        void cowork.markSessionViewed?.(sessionId, result.syncHistoryOnView).catch((error: unknown) => {
          console.warn('[CoworkService] failed to mark session viewed:', error);
        });

        const imResult = await accountBoundRequest(async () => cowork.remoteManaged(sessionId));
        if (requestId === this.latestLoadSessionRequestId && options.isCurrent?.() !== false) {
          store.dispatch(setRemoteManaged(imResult?.remoteManaged ?? false));
        }

        return session;
      }

      console.error('Failed to load session:', result.error);
      return null;
    } finally {
      this.finishSessionNavigation(sessionId);
    }
  }

  async loadSessionMessageRailIndex(sessionId: string): Promise<CoworkMessageRailIndexItem[]> {
    if (!getPersistedCoworkSessionId(sessionId)) return [];
    const getSessionMessageRailIndex = window.electron?.cowork?.getSessionMessageRailIndex;
    if (!getSessionMessageRailIndex) return [];

    const existingPromise = this.railIndexInFlightBySessionId.get(sessionId);
    if (existingPromise) {
      return existingPromise;
    }

    const requestGeneration = this.railIndexRequestGeneration;
    store.dispatch(setMessageRailIndexLoading({ sessionId, loading: true }));
    const loadPromise = (async (): Promise<CoworkMessageRailIndexItem[]> => {
      try {
        const result = await accountBoundRequest(() => getSessionMessageRailIndex(sessionId));
        if (requestGeneration !== this.railIndexRequestGeneration) return [];
        if (result.success && result.items) {
          store.dispatch(setMessageRailIndex({ sessionId, items: result.items }));
          this.logDiagnostic(
            'info',
            `loaded message rail index for session ${sessionId}; received ${result.items.length} items.`,
          );
          return result.items;
        }
        this.logDiagnostic('warn', `failed to load message rail index for session ${sessionId}: ${result.error ?? 'unknown error'}`);
      } catch (error) {
        this.logDiagnostic(
          'warn',
          `failed to load message rail index for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return [];
    })().finally(() => {
      if (this.railIndexInFlightBySessionId.get(sessionId) === loadPromise) {
        this.railIndexInFlightBySessionId.delete(sessionId);
      }
      store.dispatch(setMessageRailIndexLoading({ sessionId, loading: false }));
    });

    this.railIndexInFlightBySessionId.set(sessionId, loadPromise);
    return loadPromise;
  }

  async loadMessageWindowAroundIndex(
    sessionId: string,
    absoluteIndex: number,
    optionsOrPageSize: LoadMessageWindowAroundIndexOptions | number = {},
  ): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessages) return false;

    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) return false;
    const options = typeof optionsOrPageSize === 'number'
      ? { pageSize: optionsOrPageSize }
      : optionsOrPageSize;
    const requestGeneration = ++this.messageWindowRequestGeneration;

    const totalMessages = state.currentSession.totalMessages;
    const safeAbsoluteIndex = Number.isFinite(absoluteIndex) ? Math.max(0, Math.floor(absoluteIndex)) : 0;
    const requestedPageSize = options.pageSize ?? 50;
    const safePageSize = Number.isFinite(requestedPageSize) ? Math.floor(requestedPageSize) : 50;
    const boundedPageSize = Math.max(COWORK_MESSAGE_PAGE_SIZE, Math.min(100, safePageSize));
    const defaultLeadingContext = Math.floor(boundedPageSize / 2);
    const resolvedLeadingContext = options.leadingContext !== undefined && Number.isFinite(options.leadingContext)
      ? Math.max(0, Math.min(boundedPageSize - 1, Math.floor(options.leadingContext)))
      : defaultLeadingContext;
    const offset = Math.max(0, Math.min(
      Math.max(0, totalMessages - boundedPageSize),
      safeAbsoluteIndex - resolvedLeadingContext,
    ));

    this.logDiagnostic(
      'info',
      `loading message window for session ${sessionId}; absoluteIndex=${safeAbsoluteIndex}, offset=${offset}, limit=${boundedPageSize}.`,
    );

    const result = await accountBoundRequest(async () => cowork.getSessionMessages({ sessionId, limit: boundedPageSize, offset }));
    if (result.success && result.messages && result.messages.length > 0) {
      if (
        store.getState().cowork.currentSession?.id !== sessionId
        || this.messageWindowRequestGeneration !== requestGeneration
        || (options.isRequestCurrent && !options.isRequestCurrent())
      ) {
        this.logDiagnostic(
          'debug',
          `ignored stale message window for session ${sessionId}; absoluteIndex=${safeAbsoluteIndex}.`,
        );
        return false;
      }
      if (
        options.expectedMessageId
        && !result.messages.some(message => message.id === options.expectedMessageId)
      ) {
        this.logDiagnostic(
          'warn',
          `message window for session ${sessionId} did not include the expected target; absoluteIndex=${safeAbsoluteIndex}.`,
        );
        return false;
      }
      store.dispatch(setMessageWindow({
        sessionId,
        messages: result.messages,
        messagesOffset: result.offset ?? offset,
        totalMessages: result.total ?? totalMessages,
        leadingTurnStartTimestamp: result.leadingTurnStartTimestamp ?? null,
        leadingTurnUsage: result.leadingTurnUsage ?? null,
        preserveCurrentTotal: store.getState().cowork.currentSession!.totalMessages > totalMessages,
      }));
      return true;
    }

    this.logDiagnostic(
      result.success ? 'info' : 'warn',
      `message window load for session ${sessionId} returned no messages at offset ${offset}: ${result.error ?? 'empty result'}.`,
    );
    return false;
  }

  /** Fetch a page without changing the viewport. The consumer samples its anchor immediately before prepend. */
  async prepareOlderMessages(sessionId: string) {
    const account = store.getState().auth;
    const editGeneration = this.messageWindowRequestGeneration;
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessages) return null;

    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) return null;

    const currentOffset = state.currentSession.messagesOffset;
    if (currentOffset <= 0) return null;

    const PAGE_SIZE = 50;
    const newOffset = Math.max(0, currentOffset - PAGE_SIZE);
    const limit = currentOffset - newOffset;
    const currentMessageCount = state.currentSession.messages.length;
    const totalMessages = state.currentSession.totalMessages;
    const expectedFirstMessageId = state.currentSession.messages[0]?.id ?? null;
    const expectedLastMessageId = state.currentSession.messages[currentMessageCount - 1]?.id ?? null;

    this.logDiagnostic(
      'info',
      `loading older messages for session ${sessionId}; current view has ${currentMessageCount} of ${totalMessages} messages from offset ${currentOffset}.`,
    );

    const result = await accountBoundRequest(async () => cowork.getSessionMessages({ sessionId, limit, offset: newOffset }));
    const messages = result.messages;
    if (result.success && messages?.length) {
      const isCurrent = () => {
        const latest = store.getState();
        const session = latest.cowork.currentSession;
        return editGeneration === this.messageWindowRequestGeneration && sameAccountContext(account, latest.auth)
          && session?.id === sessionId && session.messagesOffset === currentOffset
          && session.messages.length >= currentMessageCount
          && (session.messages[0]?.id ?? null) === expectedFirstMessageId
          && (session.messages[currentMessageCount - 1]?.id ?? null) === expectedLastMessageId;
      };
      const prepend = (beforePrepend?: (newOffset: number) => boolean | void) => {
        if (!isCurrent() || beforePrepend?.(newOffset) === false) return false;
        store.dispatch(prependMessages({
          sessionId,
          messages,
          newOffset,
          leadingTurnStartTimestamp: result.leadingTurnStartTimestamp ?? null,
          leadingTurnUsage: result.leadingTurnUsage ?? null,
        }));
        const nextCount = store.getState().cowork.currentSession?.messages.length ?? currentMessageCount;
        this.logDiagnostic(
          'info',
          `prepended older messages for session ${sessionId}; added ${messages.length} messages from offset ${newOffset}, and the view now has ${nextCount} of ${result.total ?? totalMessages} messages.`,
        );
        return true;
      };
      return { messages, isCurrent, prepend };
    }
    if (result.success) {
      this.logDiagnostic('info', `older message page for session ${sessionId} was empty at offset ${newOffset}.`);
    } else {
      this.logDiagnostic('warn', `failed to load older messages for session ${sessionId}: ${result.error ?? 'unknown error'}`);
    }
    return null;
  }

  async loadMoreMessages(sessionId: string, beforePrepend?: (newOffset: number) => boolean | void): Promise<boolean> {
    const page = await this.prepareOlderMessages(sessionId);
    return page?.prepend(beforePrepend) ?? false;
  }

  /** Load the page immediately after the active message window. */
  async loadNewerMessages(sessionId: string): Promise<boolean> {
    const editGeneration = this.messageWindowRequestGeneration;
    const cowork = window.electron?.cowork;
    if (!cowork?.getSessionMessages) return false;

    const state = store.getState().cowork;
    if (state.currentSession?.id !== sessionId) return false;

    const currentOffset = state.currentSession.messagesOffset;
    const currentMessageCount = state.currentSession.messages.length;
    const totalMessages = state.currentSession.totalMessages;
    const nextOffset = currentOffset + currentMessageCount;
    if (nextOffset >= totalMessages) return false;

    const limit = Math.min(50, totalMessages - nextOffset);
    const expectedLastMessageId = state.currentSession.messages[currentMessageCount - 1]?.id ?? null;
    this.logDiagnostic(
      'info',
      `loading newer messages for session ${sessionId}; current view has ${currentMessageCount} of ${totalMessages} messages from offset ${currentOffset}.`,
    );

    const result = await accountBoundRequest(async () => cowork.getSessionMessages({ sessionId, limit, offset: nextOffset }));
    if (editGeneration !== this.messageWindowRequestGeneration) return false;
    if (result.success && result.messages && result.messages.length > 0) {
      const latestSession = store.getState().cowork.currentSession;
      const latestLastMessageId = latestSession
        ? latestSession.messages[latestSession.messages.length - 1]?.id ?? null
        : null;
      if (
        latestSession?.id !== sessionId
        || latestSession.messagesOffset !== currentOffset
        || latestSession.messages.length !== currentMessageCount
        || latestLastMessageId !== expectedLastMessageId
      ) {
        this.logDiagnostic(
          'debug',
          `ignored stale newer message page for session ${sessionId}; requested offset=${nextOffset}.`,
        );
        return false;
      }
      store.dispatch(appendNewerMessages({
        sessionId,
        messages: result.messages,
        totalMessages: result.total ?? totalMessages,
        preserveCurrentTotal: latestSession.totalMessages > totalMessages,
      }));
      const nextCount = store.getState().cowork.currentSession?.messages.length ?? currentMessageCount;
      const appendedCount = Math.max(0, nextCount - currentMessageCount);
      if (appendedCount === 0) {
        this.logDiagnostic(
          'warn',
          `newer message page made no progress for session ${sessionId} at offset ${nextOffset}; ignored ${result.messages.length} duplicate messages.`,
        );
        return false;
      }
      this.logDiagnostic(
        'info',
        `appended newer messages for session ${sessionId}; added ${appendedCount} messages from offset ${nextOffset}, and the view now has ${nextCount} of ${result.total ?? totalMessages} messages.`,
      );
      return true;
    }
    if (result.success) {
      const latestSession = store.getState().cowork.currentSession;
      const latestLastMessageId = latestSession
        ? latestSession.messages[latestSession.messages.length - 1]?.id ?? null
        : null;
      if (
        result.messages
        && latestSession?.id === sessionId
        && latestSession.messagesOffset === currentOffset
        && latestSession.messages.length === currentMessageCount
        && latestLastMessageId === expectedLastMessageId
      ) {
        store.dispatch(appendNewerMessages({
          sessionId,
          messages: [],
          totalMessages: result.total ?? totalMessages,
          preserveCurrentTotal: latestSession.totalMessages > totalMessages,
        }));
      }
      this.logDiagnostic('info', `newer message page for session ${sessionId} was empty at offset ${nextOffset}.`);
    } else {
      this.logDiagnostic('warn', `failed to load newer messages for session ${sessionId}: ${result.error ?? 'unknown error'}`);
    }
    return false;
  }

  /**
   * Load the entire message history of the current session into the active
   * window (both older and newer pages), e.g. before exporting the whole
   * conversation as an image. Returns false when the history could not be
   * fully loaded (session switched away, aborted, or a page kept failing).
   */
  async loadFullSessionHistory(
    sessionId: string,
    options?: {
      onProgress?: (loadedCount: number, totalCount: number) => void;
      shouldAbort?: () => boolean;
    },
  ): Promise<boolean> {
    const readWindow = () => {
      const session = store.getState().cowork.currentSession;
      if (!session || session.id !== sessionId) return null;
      return {
        offset: session.messagesOffset ?? 0,
        loaded: session.messages.length,
        total: Math.max(session.totalMessages ?? 0, session.messages.length),
      };
    };

    const MAX_PAGE_LOADS = 500;
    const MAX_STALLED_ATTEMPTS = 3;
    let pageLoads = 0;

    for (const direction of ['older', 'newer'] as const) {
      let stalledAttempts = 0;
      for (;;) {
        if (options?.shouldAbort?.()) return false;
        const view = readWindow();
        if (!view) return false;
        const hasMore = direction === 'older'
          ? view.offset > 0
          : view.offset + view.loaded < view.total;
        if (!hasMore) break;
        if (++pageLoads > MAX_PAGE_LOADS) {
          this.logDiagnostic('warn', `aborted full history load for session ${sessionId} after ${MAX_PAGE_LOADS} page loads.`);
          return false;
        }
        const progressed = direction === 'older'
          ? await this.loadMoreMessages(sessionId)
          : await this.loadNewerMessages(sessionId);
        const next = readWindow();
        if (!next) return false;
        const madeProgress = progressed
          || next.offset < view.offset
          || next.loaded > view.loaded;
        if (madeProgress) {
          stalledAttempts = 0;
          options?.onProgress?.(next.loaded, next.total);
          continue;
        }
        if (++stalledAttempts >= MAX_STALLED_ATTEMPTS) {
          this.logDiagnostic(
            'warn',
            `full history load stalled for session ${sessionId} while paging ${direction}; offset=${next.offset}, loaded=${next.loaded}, total=${next.total}.`,
          );
          return false;
        }
      }
    }

    const finalView = readWindow();
    return Boolean(finalView && finalView.offset <= 0 && finalView.loaded >= finalView.total);
  }

  async selectSessionModelPreset(sessionId: string, presetId: ModelPresetId, thinkingLevel?: ModelThinkingLevel): Promise<CoworkSession> {
    const result = await window.electron.modelPresets.selectSession(sessionId, presetId, thinkingLevel);
    if (!result.success || !result.data) {
      if (store.getState().cowork.currentSessionId === sessionId) {
        void this.refreshSessionRecoveryTokens(sessionId);
      }
      throw new Error(result.error || i18nService.t('coworkModelSwitchFailed'));
    }
    if (store.getState().cowork.currentSessionId === sessionId) {
      store.dispatch(setCurrentSession(result.data));
    }
    return result.data;
  }

  async patchSession(sessionId: string, patch: OpenClawSessionPatch): Promise<CoworkSession | null> {
    const sessionApi = window.electron?.openclaw?.session;
    if (!sessionApi?.patch) {
      console.error('OpenClaw session patch API not available');
      return null;
    }

    const result = await accountBoundRequest(() => sessionApi.patch({ sessionId, patch }));
    if (result.success && result.session) {
      const currentSessionId = store.getState().cowork.currentSessionId;
      if (currentSessionId === sessionId) {
        store.dispatch(setCurrentSession(result.session));
        this.setCurrentSessionStreaming(sessionId, result.session.status === 'running', 'patch_session_completed');
        void this.refreshContextUsage(sessionId, { notifyCompaction: false });
      }
      return result.session;
    }

    if (store.getState().cowork.currentSessionId === sessionId) {
      void this.refreshSessionRecoveryTokens(sessionId);
    }
    console.error('Failed to patch session:', result.error);
    return null;
  }

  async respondToPermission(requestId: string, result: CoworkPermissionResult): Promise<boolean> {
    const cowork = window.electron?.cowork;
    const permission = store.getState().cowork.pendingPermissions.find(item => item.requestId === requestId);
    if (!cowork || !permission || permission.submissionState) return false;
    const approval = permission.approval;
    const approvalExpired = Boolean(
      approval?.expiresAt
      && !isDshApprovalRequestId(requestId)
      && Date.parse(approval.expiresAt) <= Date.now(),
    );
    if (approval && (approval.status !== 'pending' || approval.resolution.phase !== 'idle'
      || approvalExpired)) return false;
    const account = store.getState().auth;
    const metadata = approval ? { submissionId: crypto.randomUUID(), expectedVersion: approval.approvalVersion,
      operationDigest: approval.operationDigest } : {};
    store.dispatch(setPermissionSubmissionState({ requestId, phase: 'submitting' }));
    const startedAt = Date.now();
    const diagnostic = `permission response requestId=${requestId} sessionId=${permission.sessionId} behavior=${result.behavior}`;
    this.logDiagnostic('debug', `${diagnostic} submitting`);
    try {
      const response = await accountBoundRequest(() => cowork.respondToPermission({ requestId, result, ...metadata }));
      if (response.outcome && 'state' in response.outcome && response.outcome.state && 'approvalVersion' in response.outcome.state) {
        store.dispatch(updatePendingPermissionState(response.outcome.state));
      }
      if (response.success && (!approval || response.outcome?.kind === 'confirmed')) {
        this.logDiagnostic('debug', `${diagnostic} succeeded elapsedMs=${Date.now() - startedAt}`);
        store.dispatch(dequeuePendingPermission({ requestId }));
        return true;
      }
      const reason = response.error || (response.outcome && 'reason' in response.outcome ? response.outcome.reason : undefined);
      const errorCode = typeof reason === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(reason) ? reason : 'UNCLASSIFIED';
      this.logDiagnostic('warn', `${diagnostic} failed code=${errorCode} elapsedMs=${Date.now() - startedAt}`);
      store.dispatch(setPermissionSubmissionState({ requestId,
        phase: !approval || response.outcome?.kind === 'known_not_applied' ? undefined : 'unknown',
        error: i18nService.t(!approval ? 'coworkQuestionSubmitFailed'
          : response.outcome?.kind === 'known_not_applied' ? 'coworkApprovalNotApplied' : 'coworkApprovalUnknown'),
      }));
      return false;
    } catch {
      // IPC cancellation/disconnect is not evidence that the runtime did not apply it.
      if (!sameAccountContext(account, store.getState().auth)) {
        this.logDiagnostic('debug', `${diagnostic} discarded after account change`);
        return false;
      }
      this.logDiagnostic('warn', `${diagnostic} IPC failed elapsedMs=${Date.now() - startedAt}`);
      store.dispatch(setPermissionSubmissionState({ requestId, phase: approval ? 'unknown' : undefined,
        error: i18nService.t(approval ? 'coworkApprovalUnknown' : 'coworkQuestionSubmitFailed') }));
      return false;
    }
  }

  async updateConfig(config: CoworkConfigUpdate): Promise<boolean> {
    const cowork = window.electron?.cowork;
    if (!cowork) return false;

    const currentConfig = store.getState().cowork.config;
    const engineChanged = config.agentEngine !== undefined
      && config.agentEngine !== currentConfig.agentEngine;
    const result = await accountBoundRequest(async () => cowork.setConfig(config));
    if (result.success) {
      store.dispatch(setConfig({ ...currentConfig, ...config }));
      if (engineChanged) {
        store.dispatch(clearPendingPermissions());
        store.dispatch(setStreaming(false));
      }
      return true;
    }

    console.error('Failed to update config:', result.error);
    return false;
  }

  async updateSessionPolicy(config: OpenClawSessionPolicyConfig): Promise<boolean> {
    const sessionPolicyApi = window.electron?.openclaw?.sessionPolicy;
    if (!sessionPolicyApi) return false;

    const currentConfig = store.getState().cowork.config;
    const result = await sessionPolicyApi.set(config);
    if (result.success) {
      store.dispatch(setConfig({
        ...currentConfig,
        openClawSessionPolicy: result.config ?? config,
      }));
      return true;
    }

    console.error('Failed to update OpenClaw session policy:', result.error);
    return false;
  }

  async checkApiConfig(): Promise<{ hasConfig: boolean; error?: string } | null> {
    if (!window.electron?.checkApiConfig) {
      return null;
    }
    return window.electron.checkApiConfig();
  }

  async listMemoryEntries(input: {
    agentId?: string;
    query?: string;
    status?: CoworkMemoryStatusFilter;
    includeDeleted?: boolean;
    limit?: number;
    offset?: number;
  } = {}): Promise<CoworkUserMemoryEntry[]> {
    const api = window.electron?.cowork?.listMemoryEntries;
    if (!api) return [];
    const result = await accountBoundRequest(() => api(input));
    if (!result?.success || !result.entries) {
      throw new Error(result?.error || 'Failed to list memory entries');
    }
    return result.entries;
  }

  async createMemoryEntry(input: {
    agentId?: string;
    text: string;
    section?: string;
  }): Promise<CoworkUserMemoryEntry> {
    const api = window.electron?.cowork?.createMemoryEntry;
    if (!api) {
      throw new Error('Memory API unavailable');
    }
    const result = await accountBoundRequest(() => api(input));
    if (!result?.success || !result.entry) {
      throw new Error(result?.error || 'Failed to create memory entry');
    }
    return result.entry;
  }

  async updateMemoryEntry(input: {
    agentId?: string;
    id: string;
    text: string;
  }): Promise<CoworkUserMemoryEntry> {
    const api = window.electron?.cowork?.updateMemoryEntry;
    if (!api) {
      throw new Error('Memory API unavailable');
    }
    const result = await accountBoundRequest(() => api(input));
    if (!result?.success || !result.entry) {
      throw new Error(result?.error || 'Failed to update memory entry');
    }
    return result.entry;
  }

  async deleteMemoryEntry(input: { agentId?: string; id: string }): Promise<boolean> {
    const api = window.electron?.cowork?.deleteMemoryEntry;
    if (!api) {
      throw new Error('Memory API unavailable');
    }
    const result = await accountBoundRequest(() => api(input));
    if (!result?.success) {
      throw new Error(result?.error || 'Failed to delete memory entry');
    }
    return true;
  }

  async deleteMemoryEntries(input: { agentId?: string; ids: string[] }): Promise<number> {
    const api = window.electron?.cowork?.deleteMemoryEntries;
    if (!api) {
      throw new Error('Memory API unavailable');
    }
    const result = await accountBoundRequest(() => api(input));
    if (!result?.success) {
      throw new Error(result?.error || 'Failed to delete memory entries');
    }
    return result.deletedCount ?? 0;
  }

  async getMemoryStats(options?: { agentId?: string }): Promise<CoworkMemoryStats | null> {
    const api = window.electron?.cowork?.getMemoryStats;
    if (!api) return null;
    const result = await accountBoundRequest(() => api(options));
    if (!result?.success || !result.stats) return null;
    return result.stats;
  }

  async readMemoryFileRaw(options?: { agentId?: string }): Promise<string | null> {
    const api = window.electron?.cowork?.readMemoryFileRaw;
    if (!api) return null;
    const result = await accountBoundRequest(() => api(options));
    if (!result?.success) return null;
    return result.content ?? '';
  }

  async writeMemoryFileRaw(
    content: string,
    options?: { agentId?: string },
  ): Promise<{ success: boolean; error?: string }> {
    const api = window.electron?.cowork?.writeMemoryFileRaw;
    if (!api) return { success: false, error: 'Memory raw API unavailable' };
    const result = await accountBoundRequest(() => api({ content, agentId: options?.agentId }));
    return result ?? { success: false };
  }

  async readBootstrapFile(filename: string, options?: { agentId?: string }): Promise<string> {
    const api = window.electron?.cowork?.readBootstrapFile;
    if (!api) return '';
    const result = await accountBoundRequest(() => api(filename, options));
    if (!result?.success) {
      console.warn(`[CoworkService] readBootstrapFile: failed to read ${filename}`, result?.error);
      return '';
    }
    return result.content || '';
  }

  async writeBootstrapFile(filename: string, content: string, options?: { agentId?: string }): Promise<boolean> {
    const api = window.electron?.cowork?.writeBootstrapFile;
    if (!api) return false;
    const result = await accountBoundRequest(() => api(filename, content, options));
    return Boolean(result?.success);
  }

  onOpenClawEngineStatus(callback: (status: OpenClawEngineStatus) => void): () => void {
    this.setupOpenClawEngineListeners();
    this.openClawStatusListeners.add(callback);
    if (this.openClawStatus) {
      callback(this.openClawStatus);
    }
    return () => {
      this.openClawStatusListeners.delete(callback);
    };
  }

  async getOpenClawEngineStatus(): Promise<OpenClawEngineStatus | null> {
    return this.loadOpenClawEngineStatus();
  }

  /** Last known engine status without an IPC round-trip (may be stale/null). */
  getOpenClawEngineStatusSnapshot(): OpenClawEngineStatus | null {
    return this.openClawStatus;
  }

  async installOpenClawEngine(): Promise<OpenClawEngineStatus | null> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.install) {
      return null;
    }
    const result = await engineApi.install();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async retryOpenClawInstall(): Promise<OpenClawEngineStatus | null> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.retryInstall) {
      return null;
    }
    const result = await engineApi.retryInstall();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  async restartOpenClawGateway(): Promise<OpenClawEngineStatus | null> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.restartGateway) {
      this.logDiagnostic('warn', '[Engine] Restart IPC unavailable');
      return null;
    }
    const started = performance.now();
    this.logDiagnostic('info', `[Engine] Restart requested phase=${this.openClawStatus?.phase ?? 'unknown'}`);
    let result;
    try {
      result = await engineApi.restartGateway();
    } catch (error) {
      this.logDiagnostic('warn', `[Engine] Restart IPC failed elapsedMs=${Math.round(performance.now() - started)}`);
      throw error;
    }
    this.logDiagnostic(result?.success ? 'info' : 'warn',
      `[Engine] Restart completed success=${result?.success === true} phase=${result?.status?.phase ?? 'unknown'} elapsedMs=${Math.round(performance.now() - started)}`);
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
      return result.status;
    }
    return this.openClawStatus;
  }

  // Raises a UAC prompt; on success the main process restarts the gateway.
  async repairOpenClawLoopbackFirewall(): Promise<OpenClawLoopbackRepairResult> {
    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.repairLoopbackFirewall) {
      return { outcome: OpenClawLoopbackRepairOutcome.Unsupported };
    }
    const result = await engineApi.repairLoopbackFirewall();
    if (result?.status) {
      this.notifyOpenClawStatus(result.status);
    }
    return result ?? { outcome: OpenClawLoopbackRepairOutcome.Failed };
  }

  async repairOpenClawGatewayState(): Promise<OpenClawGatewayRepairResult> {
    if (this.openClawRepairPromise) return this.openClawRepairPromise;

    const engineApi = window.electron?.openclaw?.engine;
    if (!engineApi?.repairGatewayState) {
      this.logDiagnostic('warn', '[Engine] Quick Repair IPC unavailable');
      return {
        success: false,
        error: i18nService.t('openClawRepairApiUnavailable'),
      };
    }
    // Own the loading state here so it survives Settings closing and also
    // covers Quick Repair. Gateway phase changes are not repair completion.
    const repairPromise = Promise.resolve().then(async () => {
      const started = performance.now();
      this.logDiagnostic('info', `[Engine] Quick Repair requested phase=${this.openClawStatus?.phase ?? 'unknown'} code=${this.openClawStatus?.errorCode ?? 'none'}`);
      let result;
      try {
        result = await engineApi.repairGatewayState();
      } catch (error) {
        this.logDiagnostic('warn', `[Engine] Quick Repair IPC failed elapsedMs=${Math.round(performance.now() - started)}`);
        throw error;
      }
      this.logDiagnostic(result?.success ? 'info' : 'warn',
        `[Engine] Quick Repair completed success=${result?.success === true} phase=${result?.status?.phase ?? 'unknown'}`
        + ` code=${result?.errorCode ?? result?.status?.errorCode ?? 'none'} elapsedMs=${Math.round(performance.now() - started)}`);
      const historyWarning = result && resolveOpenClawRepairHistoryWarning(result);
      if (historyWarning) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: {
            message: historyWarning,
            actionLabel: result.backupPath ? i18nService.t('openClawRepairViewBackup') : undefined,
            onAction: result.backupPath ? () => {
              void window.electron.shell.showItemInFolder(result.backupPath!).catch(error => {
                console.error('[Cowork] Failed to reveal repair backup:', error);
              });
            } : undefined,
          },
        }));
      }
      if (result?.status) {
        this.notifyOpenClawStatus(result.status);
      }
      return result ?? {
        success: false,
        error: i18nService.t('openClawRepairFailed'),
      };
    });
    this.openClawRepairPromise = repairPromise;
    store.dispatch(setOpenClawRepairing(true));
    try {
      return await repairPromise;
    } finally {
      this.openClawRepairPromise = null;
      store.dispatch(setOpenClawRepairing(false));
    }
  }

  async generateSessionTitle(sessionId: string, text: string, expectedTitle: string): Promise<void> {
    if (!text || !window.electron?.generateSessionTitle) return;
    const accountGeneration = store.getState().auth.accountGeneration;
    try {
      const title = await window.electron.generateSessionTitle({ sessionId, text, expectedTitle });
      const state = store.getState();
      const session = state.cowork.currentSession?.id === sessionId
        ? state.cowork.currentSession
        : state.cowork.sessions.find(item => item.id === sessionId);
      if (title && state.auth.accountGeneration === accountGeneration && session?.title === expectedTitle) {
        store.dispatch(updateSessionTitle({ sessionId, title }));
      }
    } catch {
      // Optional helper: never surface errors or retry a failed title request.
    }
  }

  async getRecentCwds(limit?: number): Promise<string[]> {
    if (!window.electron?.getRecentCwds) {
      return [];
    }
    return window.electron.getRecentCwds(limit);
  }

  clearSession(options: { restoreAgentSkills?: boolean } = {}): void {
    const activeSessionId = store.getState().cowork.currentSession?.id;
    if (activeSessionId) {
      sessionViewportStore.captureActiveViewport(activeSessionId);
    }
    resetDraftAnalytics();
    // Invalidate an in-flight load so an old history/IM session cannot replace
    // the new-task view after the user has explicitly left that session.
    this.latestLoadSessionRequestId += 1;
    store.dispatch(clearCurrentSession());
    if (options.restoreAgentSkills) {
      restoreCurrentAgentDefaultSkills();
    }
  }

  finishSessionNavigation(sessionId: string): void {
    store.dispatch(finishSessionNavigationAction(sessionId));
  }

  accountChanged(): void {
    this.latestLoadSessionsRequestId += 1;
    this.latestLoadSessionRequestId += 1;
    this.clearNewUserWelcomeAnimation();
    this.contextCompactionWatchdogs.forEach(timer => clearTimeout(timer));
    this.contextCompactionWatchdogs.clear();
    this.cleanupListeners();
    if (this.initialized) {
      this.setupStreamListeners();
      this.setupOpenClawEngineListeners();
    }
  }

  destroy(): void {
    this.clearNewUserWelcomeAnimation();
    this.cleanupListeners();
    this.openClawStatus = null;
    this.openClawStatusListeners.clear();
    this.initialized = false;
    this.initPromise = null;
  }
}

export const coworkService = new CoworkService();
