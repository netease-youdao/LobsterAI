import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import type { ApprovalState } from '../../../shared/cowork/approval';
import type { CoworkBrowserAnnotationBatch } from '../../../shared/cowork/browserAnnotations';
import {
  COWORK_BTW_EPHEMERAL_THREAD_LIMIT,
  COWORK_BTW_THREAD_CONTENT_MAX_CHARS,
  COWORK_BTW_THREAD_ENTRY_LIMIT,
  type CoworkBtwEntry,
  CoworkBtwStatus,
  type CoworkBtwThread,
} from '../../../shared/cowork/btw';
import { COWORK_TEMP_SESSION_ID_PREFIX } from '../../../shared/cowork/constants';
import type { ContextMaintenanceEvent, ManualCompactionRequest } from '../../../shared/cowork/contextMaintenance';
import type { CoworkGoal } from '../../../shared/cowork/goal';
import type { CoworkTurnUsage, CoworkTurnUsageAnchor } from '../../../shared/cowork/llmTurnUsage';
import {
  COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
  type CoworkMessageRailIndexItem,
  getCoworkRailPreview,
} from '../../../shared/cowork/rail';
import {
  type CoworkSelectedTextSnippet,
  normalizeCoworkSelectedTextSnippets,
} from '../../../shared/cowork/selectedText';
import {
  type CoworkPendingSteer,
  type CoworkSteerDelivery,
  CoworkSteerStatus,
  type CoworkSteerStatus as CoworkSteerStatusType,
  CoworkStopPhase,
} from '../../../shared/cowork/steer';
import { stripNullChars } from '../../../shared/cowork/text';
import { readMediaConfirmationState } from '../../../shared/media/confirmation';
import {
  CoworkCollaborationMode,
  type CoworkCollaborationMode as CoworkCollaborationModeType,
  type CoworkConfig,
  type CoworkContextUsage,
  type CoworkMessage,
  type CoworkPermissionRequest,
  type CoworkPlanState,
  type CoworkSession,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
  type CoworkSessionSummary,
  type SubagentSessionSummary,
} from '../../types/cowork';
import type { MediaGenerationSelection, MediaModel } from '../../types/mediaGeneration';
import { resetAccountSessionData } from '../accountSessionBoundary';
import { setCurrentAgentId } from './agentSlice';
import { removeSessionFromState, removeSessionsFromState } from './coworkDeleteState';

const HOME_DRAFT_KEY = '__home__';

export interface DraftAttachment {
  imageEdit?: import('../../../shared/imageEditing/types').ImageEditRequest;
  path: string;
  name: string;
  isImage?: boolean;
  isDirectory?: boolean;
  dataUrl?: string;
  /** Full text of a large paste shown as a card; path is `pasted:<id>`. */
  pastedText?: string;
  /** Main-process staged attachment ID awaiting/backed by DSH fileUploads. */
  stageId?: string;
  mimeType?: string;
  byteSize?: number;
  /** Original readable local path when staged from disk (display/media-edit metadata only). */
  sourceLocalPath?: string;
}

export const PlanConfirmationState = {
  Awaiting: 'awaiting',
  Handled: 'handled',
} as const;
export type PlanConfirmationState = typeof PlanConfirmationState[keyof typeof PlanConfirmationState];

export interface PlanConfirmationStatus {
  sessionId: string;
  messageId: string;
  planTextHash: string;
  state: PlanConfirmationState;
  updatedAt: number;
}

interface CoworkState {
  sessions: CoworkSessionSummary[];
  /** Whether more sessions exist on the server beyond what is currently loaded. */
  hasMoreSessions: boolean;
  currentSessionId: string | null;
  currentSession: CoworkSession | null;
  /** Currently inspected cross-agent delegated run in full-width read-only/Lazy-Fork mode. */
  activeDelegatedRun: SubagentSessionSummary | null;
  /** Target session selected during cross-agent navigation, used only to stabilize presentation. */
  sessionNavigationTargetId: string | null;
  draftPrompts: Record<string, string>;
  /** One composer handoff, never persisted as an agent preference. */
  homeDraftDirectory?: { agentId: string; cwd: string };
  /** Keyed by draftKey (sessionId or '__home__'), stores pending attachments */
  draftAttachments: Record<string, DraftAttachment[]>;
  /** Keyed by draftKey, stores selected assistant text excerpts for the next user turn. */
  draftSelectedTextSnippets: Record<string, CoworkSelectedTextSnippet[]>;
  /** Keyed by draftKey; screenshots are referenced by assetId and live in main. */
  draftBrowserAnnotationBatches: Record<string, CoworkBrowserAnnotationBatch[]>;
  /** Keyed by draftKey, stores active kit IDs per draft so they survive view switches */
  draftKitIds: Record<string, string[]>;
  /** Keyed by draftKey, stores active skill IDs per draft so they survive view switches */
  draftSkillIds: Record<string, string[]>;
  /** Connector supplied by an example, already implied by the draft text. */
  draftExampleConnectorIds: Record<string, string>;
  /** Expert-provided selections are availability, not a manual override of media defaults. */
  draftInheritedSkillIds: Record<string, string[]>;
  /** Keyed by draftKey, stores the active collaboration mode for the draft/session. */
  draftCollaborationModes: Record<string, CoworkCollaborationModeType>;
  sessionPlanStates: Record<string, CoworkPlanState>;
  /** Keyed by sessionId, stores the latest proposed plan confirmation UI state. */
  planConfirmations: Record<string, PlanConfirmationStatus>;
  /** Keyed by sessionId, stores ephemeral BTW side-chat windows and messages. */
  btwThreadsBySessionId: Record<string, CoworkBtwThread>;
  /** Keyed by sessionId, stores steer drafts separately from normal/Plan/Goal drafts. */
  steerDrafts: Record<string, string>;
  /** Keyed by sessionId, stores follow-up inputs queued while a turn is active. */
  pendingSteers: Record<string, CoworkPendingSteer[]>;
  stopRequests: Record<string, { id: number; phase: CoworkStopPhase; runId?: string; failed?: boolean }>;
  /** Keyed by sessionId, stores steer requests rejected by the runtime. */
  rejectedSteers: Record<string, CoworkPendingSteer[]>;
  /** Sessions with any unread background activity. */
  unreadSessionIds: string[];
  /** Completed sessions whose result has not been opened yet. */
  completedUnreadSessionIds: string[];
  isCoworkActive: boolean;
  isStreaming: boolean;
  contextUsageBySessionId: Record<string, CoworkContextUsage>;
  compactingSessionIds: string[];
  manualMaintenanceBySession?: Partial<Record<string, ManualCompactionRequest[]>>;
  contextMaintenanceSessionIds: string[];
  notifiedCompactionBySessionId: Record<string, number>;
  messageRailIndexBySessionId: Record<string, CoworkMessageRailIndexItem[]>;
  messageRailIndexLoadingBySessionId: Record<string, boolean>;
  /** Live session-tail messages kept outside a detached, contiguous history window. */
  detachedTailMessagesBySessionId: Record<string, CoworkMessage[]>;
  remoteManaged: boolean;
  isRepairingOpenClaw: boolean;
  pendingPermissions: CoworkPermissionRequest[];
  permissionStates: Record<string, ApprovalState>;
  config: CoworkConfig;
  /** Media generation models fetched from server */
  mediaModels: { image: MediaModel[]; video: MediaModel[] };
  /** Account that owns the current media model cache */
  mediaModelsOwnerAccountKey: string | null;
  /** Media generation mode selection per draft key */
  mediaSelection: Record<string, MediaGenerationSelection>;
  pendingMediaStatusUpdates: Record<string, Array<{ toolCallId: string; details: Record<string, unknown> }>>;
}

// State can arrive before its modal request or after a local IPC reply. Keep the
// versioned terminal entry so a delayed pending request cannot reopen a dialog.
function mergePermissionState(state: CoworkState, incoming: ApprovalState): void {
  if (!/^[1-9]\d*$/u.test(incoming.approvalVersion)) return;
  const previous = state.permissionStates[incoming.requestId];
  if (previous && (previous.sessionId !== incoming.sessionId || previous.runId !== incoming.runId
    || BigInt(previous.approvalVersion) >= BigInt(incoming.approvalVersion)
    || previous.status !== 'pending' && previous.status !== incoming.status)) return;
  state.permissionStates[incoming.requestId] = incoming;
  if (incoming.status !== 'pending') {
    state.pendingPermissions = state.pendingPermissions.filter(item => item.requestId !== incoming.requestId);
    return;
  }
  const item = state.pendingPermissions.find(item => item.requestId === incoming.requestId);
  if (item && item.sessionId === incoming.sessionId) {
    item.approval = incoming;
    item.submissionState = undefined;
    item.submissionError = undefined;
  }
}

export function getManualCompactionStartedAt(state: CoworkState, sessionId: string): number | undefined {
  const requests = state.manualMaintenanceBySession?.[sessionId];
  return requests?.length ? Math.max(...requests.map(request => request.startedAt)) : undefined;
}

const initialState: CoworkState = {
  sessions: [],
  hasMoreSessions: false,
  currentSessionId: null,
  currentSession: null,
  activeDelegatedRun: null,
  sessionNavigationTargetId: null,
  draftPrompts: {},
  draftAttachments: {},
  draftSelectedTextSnippets: {},
  draftBrowserAnnotationBatches: {},
  draftKitIds: {},
  draftSkillIds: {},
  draftExampleConnectorIds: {},
  draftInheritedSkillIds: {},
  draftCollaborationModes: {},
  sessionPlanStates: {},
  planConfirmations: {},
  btwThreadsBySessionId: {},
  steerDrafts: {},
  pendingSteers: {},
  stopRequests: {},
  rejectedSteers: {},
  unreadSessionIds: [],
  completedUnreadSessionIds: [],
  isCoworkActive: false,
  isStreaming: false,
  contextUsageBySessionId: {},
  compactingSessionIds: [],
  contextMaintenanceSessionIds: [],
  notifiedCompactionBySessionId: {},
  messageRailIndexBySessionId: {},
  messageRailIndexLoadingBySessionId: {},
  detachedTailMessagesBySessionId: {},
  remoteManaged: false,
  isRepairingOpenClaw: false,
  pendingPermissions: [],
  permissionStates: {},
  config: {
    workingDirectory: '',
    systemPrompt: '',
    executionMode: 'local',
    agentEngine: 'dsh',
    memoryEnabled: true,
    memoryImplicitUpdateEnabled: true,
    memoryLlmJudgeEnabled: false,
    memoryGuardLevel: 'strict',
    memoryUserMemoriesMaxItems: 12,
    skipMissedJobs: true,
    openClawHeartbeatEnabled: false,
    openClawSkillReviewEnabled: false,
    openClawMemoryFlushEnabled: false,
    embeddingEnabled: false,
    embeddingProvider: 'openai',
    embeddingModel: '',
    embeddingLocalModelPath: '',
    embeddingVectorWeight: 0.7,
    embeddingRemoteBaseUrl: '',
    embeddingRemoteApiKey: '',
    dreamingEnabled: false,
    dreamingFrequency: '0 3 * * *',
    dreamingModel: '',
    dreamingTimezone: '',
    openClawSessionPolicy: {
      keepAlive: '30d',
    },
  },
  mediaModels: { image: [], video: [] },
  mediaModelsOwnerAccountKey: null,
  mediaSelection: {},
  pendingMediaStatusUpdates: {},
};

export const COWORK_STEER_QUEUE_LIMIT = 20;
const COWORK_STEER_REJECTED_PREVIEW_LIMIT = 20;
const DETACHED_TAIL_MESSAGE_LIMIT = 100;

const markSessionRead = (state: CoworkState, sessionId: string | null) => {
  if (!sessionId) return;
  state.unreadSessionIds = state.unreadSessionIds.filter((id) => id !== sessionId);
  state.completedUnreadSessionIds = state.completedUnreadSessionIds.filter(
    (id) => id !== sessionId,
  );
};

const markSessionUnread = (state: CoworkState, sessionId: string) => {
  if (state.currentSessionId === sessionId) return;
  if (state.unreadSessionIds.includes(sessionId)) return;
  state.unreadSessionIds.push(sessionId);
};

const markCompletedSessionUnread = (state: CoworkState, sessionId: string) => {
  if (state.currentSessionId === sessionId) return;
  if (state.completedUnreadSessionIds.includes(sessionId)) return;
  state.completedUnreadSessionIds.push(sessionId);
};

const clearCompletedSessionUnread = (state: CoworkState, sessionId: string) => {
  const index = state.completedUnreadSessionIds.indexOf(sessionId);
  if (index !== -1) {
    state.completedUnreadSessionIds.splice(index, 1);
  }
};

const buildRailIndexItemFromMessage = (
  message: CoworkMessage,
  messageOffset: number,
  fallbackLabelIndex: number,
): CoworkMessageRailIndexItem | null => {
  if ((message.type !== 'user' && message.type !== 'assistant') || !message.content.trim()) {
    return null;
  }

  return {
    messageId: message.id,
    type: message.type,
    sequence: null,
    messageOffset,
    timestamp: message.timestamp,
    preview: getCoworkRailPreview(
      message.content,
      message.type === 'user' ? `Turn ${fallbackLabelIndex + 1}` : 'LobsterAI',
      COWORK_RAIL_TOOLTIP_PREVIEW_MAX_LENGTH,
    ),
    contentLen: message.content.length,
  };
};

const resolveRailMessageOffset = (
  state: CoworkState,
  sessionId: string,
  message: CoworkMessage,
  fallbackOffset: number,
): number => {
  if (state.currentSession?.id !== sessionId) {
    return fallbackOffset;
  }
  const messageIndex = state.currentSession.messages.findIndex(item => item.id === message.id);
  return messageIndex >= 0
    ? state.currentSession.messagesOffset + messageIndex
    : fallbackOffset;
};

const upsertRailIndexItem = (
  state: CoworkState,
  sessionId: string,
  message: CoworkMessage,
  fallbackMessageOffset?: number,
): void => {
  const existingItems = state.messageRailIndexBySessionId[sessionId];
  if (!existingItems) return;

  const existingIndex = existingItems.findIndex(item => item.messageId === message.id);
  const existingItem = existingIndex >= 0 ? existingItems[existingIndex] : null;
  const fallbackOffset = existingItem?.messageOffset
    ?? fallbackMessageOffset
    ?? existingItems.length;
  const messageOffset = resolveRailMessageOffset(state, sessionId, message, fallbackOffset);
  const item = buildRailIndexItemFromMessage(
    message,
    messageOffset,
    existingIndex >= 0 ? existingIndex : existingItems.length,
  );
  if (!item) {
    if (existingIndex >= 0) {
      existingItems.splice(existingIndex, 1);
    }
    return;
  }

  if (existingIndex >= 0) {
    existingItems[existingIndex] = {
      ...existingItems[existingIndex],
      ...item,
      sequence: existingItems[existingIndex].sequence,
      messageOffset: existingItems[existingIndex].messageOffset,
    };
    return;
  }

  existingItems.push(item);
};

const mergeMessagesById = (
  existing: CoworkMessage[],
  incoming: CoworkMessage[],
): CoworkMessage[] => {
  if (existing.length === 0) return incoming.slice(-DETACHED_TAIL_MESSAGE_LIMIT);
  if (incoming.length === 0) return existing.slice(-DETACHED_TAIL_MESSAGE_LIMIT);
  const incomingById = new Map(incoming.map(message => [message.id, message]));
  const existingIds = new Set(existing.map(message => message.id));
  return [
    ...existing.map(message => incomingById.get(message.id) ?? message),
    ...incoming.filter(message => !existingIds.has(message.id)),
  ].slice(-DETACHED_TAIL_MESSAGE_LIMIT);
};

const removeLoadedDetachedTailMessages = (
  state: CoworkState,
  sessionId: string,
  loadedMessages: CoworkMessage[],
): void => {
  const detachedMessages = state.detachedTailMessagesBySessionId[sessionId];
  if (!detachedMessages?.length || loadedMessages.length === 0) return;
  const loadedIds = new Set(loadedMessages.map(message => message.id));
  const remaining = detachedMessages.filter(message => !loadedIds.has(message.id));
  if (remaining.length > 0) {
    state.detachedTailMessagesBySessionId[sessionId] = remaining;
  } else {
    delete state.detachedTailMessagesBySessionId[sessionId];
  }
};

const MediaGenerationToolName = {
  Image: 'lobsterai_image_generate',
  Video: 'lobsterai_video_generate',
} as const;

const MediaGenerationActionName = {
  Status: 'status',
} as const;

const readMediaPollCount = (value: unknown): number | undefined => (
  typeof value === 'number' && Number.isFinite(value) && value > 1
    ? Math.floor(value)
    : undefined
);

const mergeMediaDetails = (
  existingDetails: Record<string, unknown> | undefined,
  nextDetails: Record<string, unknown>,
): Record<string, unknown> => {
  const existingPollCount = readMediaPollCount(existingDetails?.pollCount);
  const nextPollCount = readMediaPollCount(nextDetails.pollCount);
  const pollCount = existingPollCount == null
    ? nextPollCount
    : nextPollCount == null
      ? existingPollCount
      : Math.max(existingPollCount, nextPollCount);
  const merged = {
    ...(existingDetails ?? {}),
    ...nextDetails,
  };
  delete merged.pollCount;
  if (pollCount != null) {
    merged.pollCount = pollCount;
  }
  return merged;
};

const getMediaDetailTaskIds = (details: Record<string, unknown>): Set<string> => new Set(
  [details.taskId, details.upstreamTaskId]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(value => value.trim()),
);

const isSameRetainedMediaStatusUpdate = (
  existing: { toolCallId: string; details: Record<string, unknown> },
  toolCallId: string,
  details: Record<string, unknown>,
): boolean => {
  if (existing.toolCallId === toolCallId) return true;

  const existingTaskIds = getMediaDetailTaskIds(existing.details);
  if (existingTaskIds.size === 0) return false;

  for (const taskId of getMediaDetailTaskIds(details)) {
    if (existingTaskIds.has(taskId)) return true;
  }
  return false;
};

const retainMediaStatusUpdate = (
  state: CoworkState,
  sessionId: string,
  toolCallId: string,
  details: Record<string, unknown>,
): Record<string, unknown> => {
  const pending = state.pendingMediaStatusUpdates[sessionId] ?? [];
  const existingIndex = pending.findIndex(update => (
    isSameRetainedMediaStatusUpdate(update, toolCallId, details)
  ));

  if (existingIndex >= 0) {
    const mergedDetails = mergeMediaDetails(pending[existingIndex].details, details);
    pending[existingIndex] = { toolCallId, details: mergedDetails };
    state.pendingMediaStatusUpdates[sessionId] = pending;
    return mergedDetails;
  }

  pending.push({ toolCallId, details: mergeMediaDetails(undefined, details) });
  state.pendingMediaStatusUpdates[sessionId] = pending;
  return pending[pending.length - 1].details;
};

const isMediaStatusToolUseMessage = (
  message: CoworkMessage,
  toolCallId: string,
  details: Record<string, unknown>,
): boolean => {
  if (message.type !== 'tool_use') return false;
  if (message.metadata?.toolUseId === toolCallId) return true;

  const toolName = message.metadata?.toolName;
  if (toolName !== MediaGenerationToolName.Image && toolName !== MediaGenerationToolName.Video) {
    return false;
  }

  const input = message.metadata?.toolInput as Record<string, unknown> | undefined;
  if (input?.action !== MediaGenerationActionName.Status || typeof input.taskId !== 'string') {
    return false;
  }

  const inputTaskId = input.taskId.trim();
  const detailTaskIds = new Set(
    [details.taskId, details.upstreamTaskId]
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      .map(value => value.trim()),
  );
  return detailTaskIds.has(inputTaskId);
};

const mergeMediaStatusDetailsIntoMessage = (
  message: CoworkMessage,
  details: Record<string, unknown>,
): void => {
  const existingDetails = message.metadata?.mediaStatusDetails as Record<string, unknown> | undefined;
  message.metadata = {
    ...message.metadata,
    mediaStatusDetails: mergeMediaDetails(existingDetails, details),
  };
};

const applyPendingMediaStatusUpdates = (
  state: CoworkState,
  sessionId: string,
  message: CoworkMessage,
): boolean => {
  const pending = state.pendingMediaStatusUpdates[sessionId];
  if (!pending || pending.length === 0) return false;

  let applied = false;
  for (const update of pending) {
    if (!isMediaStatusToolUseMessage(message, update.toolCallId, update.details)) {
      continue;
    }
    mergeMediaStatusDetailsIntoMessage(message, update.details);
    applied = true;
  }
  return applied;
};

const toSessionSummary = (session: CoworkSession): CoworkSessionSummary => ({
  id: session.id,
  readOnlyHistory: session.readOnlyHistory,
  title: session.title,
  scheduledTaskId: session.scheduledTaskId,
  status: session.status,
  pinned: session.pinned ?? false,
  pinOrder: session.pinOrder ?? null,
  cwd: session.cwd,
  agentId: session.agentId,
  parentSessionId: session.parentSessionId ?? null,
  parentSessionTitle: session.parentSessionTitle ?? null,
  forkedAt: session.forkedAt ?? null,
  forkMode: session.forkMode,
  forkGitBranch: session.forkGitBranch ?? null,
  goal: session.goal ?? null,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
});

const pruneCoworkBtwThreads = (
  state: Pick<CoworkState, 'btwThreadsBySessionId'>,
  protectedSessionId?: string,
): void => {
  const threads = Object.values(state.btwThreadsBySessionId);
  if (threads.length <= COWORK_BTW_EPHEMERAL_THREAD_LIMIT) return;
  const removableThreads = threads
    .filter(candidate => (
      candidate.sessionId !== protectedSessionId
      && !candidate.entries.some(entry => entry.status === CoworkBtwStatus.Pending)
    ))
    .sort((left, right) => left.updatedAt - right.updatedAt);
  let threadsToRemove = threads.length - COWORK_BTW_EPHEMERAL_THREAD_LIMIT;
  for (const candidate of removableThreads) {
    if (threadsToRemove <= 0) break;
    delete state.btwThreadsBySessionId[candidate.sessionId];
    threadsToRemove -= 1;
  }
};

const coworkSlice = createSlice({
  name: 'cowork',
  initialState,
  reducers: {
    setCoworkActive(state, action: PayloadAction<boolean>) {
      state.isCoworkActive = action.payload;
    },

    setSessions(state, action: PayloadAction<CoworkSessionSummary[]>) {
      state.sessions = action.payload;
      const validSessionIds = new Set(action.payload.map((session) => session.id));
      state.unreadSessionIds = state.unreadSessionIds.filter((id) => validSessionIds.has(id));
      state.completedUnreadSessionIds = state.completedUnreadSessionIds.filter(
        (id) => validSessionIds.has(id),
      );
      markSessionRead(state, state.currentSessionId);
    },

    setAgentSessions(state, action: PayloadAction<CoworkSessionSummary[]>) {
      state.sessions = action.payload;
      // Agent-scoped refreshes are partial snapshots. Preserve unread state
      // from every Agent and clear only the session the user is viewing.
      markSessionRead(state, state.currentSessionId);
    },

    setHasMoreSessions(state, action: PayloadAction<boolean>) {
      state.hasMoreSessions = action.payload;
    },

    appendSessions(state, action: PayloadAction<{ sessions: CoworkSessionSummary[]; hasMore: boolean }>) {
      const { sessions, hasMore } = action.payload;
      const existingIds = new Set(state.sessions.map(s => s.id));
      const newSessions = sessions.filter(s => !existingIds.has(s.id));
      state.sessions = [...state.sessions, ...newSessions];
      state.hasMoreSessions = hasMore;
    },

    applyRemoteCompletionRead(state, action: PayloadAction<string>) {
      // Preserve unrelated background activity if the session has already started another turn.
      if (state.completedUnreadSessionIds.includes(action.payload)) markSessionRead(state, action.payload);
    },

    setCurrentSessionId(state, action: PayloadAction<string | null>) {
      state.currentSessionId = action.payload;
      markSessionRead(state, action.payload);
    },

    setCurrentSession(state, action: PayloadAction<CoworkSession | null>) {
      state.sessionNavigationTargetId = null;
      if (action.payload) {
        state.activeDelegatedRun = null;
      }
      const previousSessionId = state.currentSession?.id;
      const nextSessionId = action.payload?.id;
      if (previousSessionId && previousSessionId !== nextSessionId) {
        delete state.detachedTailMessagesBySessionId[previousSessionId];
      }
      if (action.payload) {
        const session = action.payload;
        // Ensure pagination fields are always present (guard against stale IPC data).
        if (session.status !== CoworkSessionStatusValue.Running) delete state.stopRequests[session.id];
        state.currentSession = {
          ...session,
          messagesOffset: session.messagesOffset ?? 0,
          totalMessages: session.totalMessages ?? session.messages.length,
        };
        for (const message of state.currentSession.messages) {
          applyPendingMediaStatusUpdates(state, session.id, message);
        }
        removeLoadedDetachedTailMessages(state, session.id, state.currentSession.messages);
      } else {
        state.currentSession = null;
      }
      if (action.payload) {
        state.currentSessionId = action.payload.id;
        if (!action.payload.id.startsWith(COWORK_TEMP_SESSION_ID_PREFIX)) {
          const summary = toSessionSummary(action.payload);
          const sessionIndex = state.sessions.findIndex((session) => session.id === summary.id);
          if (sessionIndex !== -1) {
            state.sessions[sessionIndex] = {
              ...state.sessions[sessionIndex],
              ...summary,
            };
          } else {
            state.sessions.unshift(summary);
          }
        }
        markSessionRead(state, action.payload.id);
      }
    },

    setActiveDelegatedRun(state, action: PayloadAction<SubagentSessionSummary | null>) {
      state.activeDelegatedRun = action.payload;
      if (action.payload) {
        state.sessionNavigationTargetId = null;
        state.currentSession = null;
        state.currentSessionId = null;
      }
    },

    dismissDeletedDelegatedRun(state, action: PayloadAction<string>) {
      if (state.activeDelegatedRun?.id === action.payload) {
        state.activeDelegatedRun = null;
      }
    },

    updateActiveDelegatedRun(
      state,
      action: PayloadAction<Partial<SubagentSessionSummary> & { id: string }>,
    ) {
      if (state.activeDelegatedRun?.id === action.payload.id) {
        state.activeDelegatedRun = {
          ...state.activeDelegatedRun,
          ...action.payload,
        };
      }
    },

    finishSessionNavigation(state, action: PayloadAction<string>) {
      if (state.sessionNavigationTargetId === action.payload) {
        state.sessionNavigationTargetId = null;
      }
    },

    setHomeDraftDirectory(state, action: PayloadAction<CoworkState['homeDraftDirectory']>) {
      state.homeDraftDirectory = action.payload;
    },
    adoptHomeDraft(state, { payload: id }: PayloadAction<string>) {
      if (!id || id === HOME_DRAFT_KEY) return;
      for (const drafts of [
        state.draftPrompts, state.draftAttachments, state.draftSelectedTextSnippets, state.draftBrowserAnnotationBatches,
        state.draftKitIds, state.draftSkillIds, state.draftInheritedSkillIds, state.draftExampleConnectorIds,
        state.draftCollaborationModes, state.mediaSelection,
      ]) {
        if (drafts[HOME_DRAFT_KEY] === undefined) continue;
        drafts[id] = drafts[HOME_DRAFT_KEY];
        delete drafts[HOME_DRAFT_KEY];
      }
      delete state.homeDraftDirectory;
    },

    setDraftPrompt(state, action: PayloadAction<{ sessionId: string; draft: string }>) {
      const { sessionId, draft } = action.payload;
      if (draft) {
        state.draftPrompts[sessionId] = draft;
      } else {
        delete state.draftPrompts[sessionId];
        if (sessionId === HOME_DRAFT_KEY && !state.draftAttachments[sessionId]?.length) delete state.homeDraftDirectory;
      }
    },

    setSteerDraft(state, action: PayloadAction<{ sessionId: string; draft: string }>) {
      const { sessionId, draft } = action.payload;
      if (draft) {
        state.steerDrafts[sessionId] = draft;
      } else {
        delete state.steerDrafts[sessionId];
      }
    },

    addPendingSteer(state, action: PayloadAction<CoworkPendingSteer>) {
      const steer = action.payload;
      const pending = state.pendingSteers[steer.sessionId] ?? [];
      const existingIndex = pending.findIndex(item => item.id === steer.id);
      if (existingIndex >= 0) {
        pending[existingIndex] = steer;
      } else {
        if (pending.length >= COWORK_STEER_QUEUE_LIMIT) {
          return;
        }
        pending.push(steer);
      }
      state.pendingSteers[steer.sessionId] = pending;
    },

    setSteerDelivery(state, action: PayloadAction<{
      sessionId: string;
      steerId: string;
      delivery?: CoworkSteerDelivery;
    }>) {
      const { sessionId, steerId, delivery } = action.payload;
      const item = state.pendingSteers[sessionId]?.find(candidate => candidate.id === steerId);
      if (item) item.delivery = delivery;
    },

    updateSteerStatus(
      state,
      action: PayloadAction<{
        sessionId: string;
        steerId: string;
        status: CoworkSteerStatusType;
        error?: string;
        reason?: CoworkPendingSteer['reason'];
      }>,
    ) {
      const { sessionId, steerId, status, error, reason } = action.payload;
      const pending = state.pendingSteers[sessionId] ?? [];
      const pendingIndex = pending.findIndex(item => item.id === steerId);
      const existing = pendingIndex >= 0
        ? pending[pendingIndex]
        : (state.rejectedSteers[sessionId] ?? []).find(item => item.id === steerId);
      if (!existing) return;

      const next: CoworkPendingSteer = {
        ...existing,
        status,
        delivery: undefined,
        updatedAt: Date.now(),
        error,
        reason,
      };

      if (pendingIndex >= 0) {
        pending.splice(pendingIndex, 1);
        if (pending.length > 0) {
          state.pendingSteers[sessionId] = pending;
        } else {
          delete state.pendingSteers[sessionId];
        }
      }

      if (status === CoworkSteerStatus.Rejected) {
        const rejected = state.rejectedSteers[sessionId] ?? [];
        const rejectedIndex = rejected.findIndex(item => item.id === steerId);
        if (rejectedIndex >= 0) {
          rejected[rejectedIndex] = next;
        } else {
          rejected.push(next);
        }
        state.rejectedSteers[sessionId] = rejected.slice(-COWORK_STEER_REJECTED_PREVIEW_LIMIT);
        return;
      }

      if (status === CoworkSteerStatus.Pending) {
        if (pending.length >= COWORK_STEER_QUEUE_LIMIT) return;
        pending.push(next);
        state.pendingSteers[sessionId] = pending;
      }
      const rejected = state.rejectedSteers[sessionId] ?? [];
      state.rejectedSteers[sessionId] = rejected.filter(item => item.id !== steerId);
      if (state.rejectedSteers[sessionId].length === 0) {
        delete state.rejectedSteers[sessionId];
      }
    },

    removePendingSteer(
      state,
      action: PayloadAction<{ sessionId: string; steerId: string }>,
    ) {
      const { sessionId, steerId } = action.payload;
      const pending = state.pendingSteers[sessionId] ?? [];
      const nextPending = pending.filter(item => item.id !== steerId);
      if (nextPending.length > 0) {
        state.pendingSteers[sessionId] = nextPending;
      } else {
        delete state.pendingSteers[sessionId];
      }
    },

    removeRejectedSteer(
      state,
      action: PayloadAction<{ sessionId: string; steerId: string }>,
    ) {
      const { sessionId, steerId } = action.payload;
      const rejected = state.rejectedSteers[sessionId] ?? [];
      const nextRejected = rejected.filter(item => item.id !== steerId);
      if (nextRejected.length > 0) {
        state.rejectedSteers[sessionId] = nextRejected;
      } else {
        delete state.rejectedSteers[sessionId];
      }
    },

    beginStopRequest(state, action: PayloadAction<{ sessionId: string; id: number; runId?: string }>) {
      const { sessionId, id } = action.payload;
      state.stopRequests[sessionId] = { id, phase: CoworkStopPhase.Requesting, runId: action.payload.runId };
    },

    endStopRequest(state, action: PayloadAction<{ sessionId: string; id: number; failed?: boolean }>) {
      const { sessionId, id, failed } = action.payload;
      const current = state.stopRequests[sessionId];
      if (current?.id !== id) return;
      if (failed) {
        current.failed = true;
        current.phase = CoworkStopPhase.Unconfirmed;
      } else delete state.stopRequests[sessionId];
    },

    markStopUnconfirmed(state, action: PayloadAction<{ sessionId: string; id: number }>) {
      const { sessionId, id } = action.payload;
      const current = state.stopRequests[sessionId];
      if (current?.id === id) current.phase = CoworkStopPhase.Unconfirmed;
    },

    clearSteerQueue(state, action: PayloadAction<string>) {
      delete state.pendingSteers[action.payload];
      delete state.rejectedSteers[action.payload];
    },

    addSession(state, action: PayloadAction<CoworkSession>) {
      state.activeDelegatedRun = null;
      const summary = toSessionSummary(action.payload);
      state.sessions.unshift(summary);
      const previousSessionId = state.currentSession?.id;
      if (previousSessionId && previousSessionId !== action.payload.id) {
        delete state.detachedTailMessagesBySessionId[previousSessionId];
      }
      delete state.detachedTailMessagesBySessionId[action.payload.id];
      state.currentSession = {
        ...action.payload,
        messagesOffset: action.payload.messagesOffset ?? 0,
        totalMessages: action.payload.totalMessages ?? action.payload.messages.length,
      };
      state.currentSessionId = action.payload.id;
      markSessionRead(state, action.payload.id);
    },

    updateSessionStatus(state, action: PayloadAction<{ sessionId: string; status: CoworkSessionStatus }>) {
      const { sessionId, status } = action.payload;
      if (status !== CoworkSessionStatusValue.Running) delete state.stopRequests[sessionId];

      // updatedAt drives session list ordering and only moves on a real
      // transition: stream handlers re-dispatch 'running' on every event, and
      // those no-op writes must not make concurrent runs fight over the top.
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      const previousStatus = sessionIndex !== -1
        ? state.sessions[sessionIndex].status
        : state.currentSession?.id === sessionId
          ? state.currentSession.status
          : undefined;
      if (sessionIndex !== -1) {
        if (state.sessions[sessionIndex].status !== status) {
          state.sessions[sessionIndex].updatedAt = Date.now();
        }
        state.sessions[sessionIndex].status = status;
      }

      // Update current session if applicable
      if (state.currentSession?.id === sessionId) {
        if (state.currentSession.status !== status) {
          state.currentSession.updatedAt = Date.now();
        }
        state.currentSession.status = status;
        // Streaming state is tied to the currently opened session only
        state.isStreaming = status === CoworkSessionStatusValue.Running;
      }

      if (status === CoworkSessionStatusValue.Completed) {
        if (previousStatus !== CoworkSessionStatusValue.Completed) {
          markSessionUnread(state, sessionId);
          markCompletedSessionUnread(state, sessionId);
        }
      } else {
        clearCompletedSessionUnread(state, sessionId);
      }
    },

    setMessageTurnUsage(
      state,
      action: PayloadAction<{ sessionId: string; messageId: string; turnUsage: CoworkTurnUsage | null }>,
    ) {
      const { sessionId, messageId, turnUsage } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      const message = state.currentSession.messages.find(item => item.id === messageId)
        ?? state.detachedTailMessagesBySessionId[sessionId]?.find(item => item.id === messageId);
      if (!message) {
        if (state.currentSession.leadingTurnUsage?.userMessageId === messageId) {
          state.currentSession.leadingTurnUsage.turnUsage = turnUsage;
        }
        return;
      }
      if (turnUsage === null) {
        if (!message.metadata) return;
        const { turnUsage: _removed, ...rest } = message.metadata;
        message.metadata = rest;
        return;
      }
      message.metadata = { ...message.metadata, turnUsage };
    },

    updateSessionGoal(state, action: PayloadAction<{ sessionId: string; goal: CoworkGoal | null }>) {
      const { sessionId, goal } = action.payload;
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].goal = goal;
      }
      if (state.currentSession?.id === sessionId) {
        state.currentSession.goal = goal;
      }
    },

    openBtwThread(
      state,
      action: PayloadAction<{
        sessionId: string;
        prefill?: string;
        selectedTextSnippets?: CoworkSelectedTextSnippet[];
      }>,
    ) {
      const { sessionId } = action.payload;
      const sessionExists = state.currentSession?.id === sessionId
        || state.sessions.some(session => session.id === sessionId);
      if (!sessionExists) return;
      const now = Date.now();
      const thread = state.btwThreadsBySessionId[sessionId] ?? {
        sessionId,
        isOpen: true,
        draft: '',
        selectedTextSnippets: [],
        entries: [],
        createdAt: now,
        updatedAt: now,
      };
      thread.isOpen = true;
      thread.selectedTextSnippets ??= [];
      const prefill = stripNullChars(action.payload.prefill ?? '').trim();
      if (prefill) {
        thread.draft = prefill;
      }
      if (action.payload.selectedTextSnippets !== undefined) {
        const normalized = normalizeCoworkSelectedTextSnippets(
          action.payload.selectedTextSnippets,
        );
        if (normalized.success) {
          thread.selectedTextSnippets = normalized.snippets;
        }
      }
      thread.updatedAt = now;
      state.btwThreadsBySessionId[sessionId] = thread;
      pruneCoworkBtwThreads(state, sessionId);
    },

    closeBtwThread(state, action: PayloadAction<string>) {
      const thread = state.btwThreadsBySessionId[action.payload];
      if (!thread) return;
      thread.isOpen = false;
      thread.updatedAt = Date.now();
    },

    setBtwDraft(
      state,
      action: PayloadAction<{ sessionId: string; draft: string }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread) return;
      thread.draft = stripNullChars(action.payload.draft);
      thread.updatedAt = Date.now();
    },

    setBtwSelectedTextSnippets(
      state,
      action: PayloadAction<{
        sessionId: string;
        snippets: CoworkSelectedTextSnippet[];
      }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread) return;
      const normalized = normalizeCoworkSelectedTextSnippets(action.payload.snippets);
      if (!normalized.success) return;
      thread.selectedTextSnippets = normalized.snippets;
      thread.updatedAt = Date.now();
    },

    clearBtwDraftIfUnchanged(
      state,
      action: PayloadAction<{ sessionId: string; expectedDraft: string }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread || thread.draft !== action.payload.expectedDraft) return;
      thread.draft = '';
      thread.updatedAt = Date.now();
    },

    clearBtwComposerIfUnchanged(
      state,
      action: PayloadAction<{
        sessionId: string;
        expectedDraft: string;
        expectedSelectedTextSnippetIds: string[];
      }>,
    ) {
      const thread = state.btwThreadsBySessionId[action.payload.sessionId];
      if (!thread || thread.draft !== action.payload.expectedDraft) return;
      const currentSnippetIds = (thread.selectedTextSnippets ?? []).map(snippet => snippet.id);
      if (
        currentSnippetIds.length !== action.payload.expectedSelectedTextSnippetIds.length
        || currentSnippetIds.some(
          (id, index) => id !== action.payload.expectedSelectedTextSnippetIds[index],
        )
      ) return;
      thread.draft = '';
      thread.selectedTextSnippets = [];
      thread.updatedAt = Date.now();
    },

    clearBtwEntries(state, action: PayloadAction<string>) {
      const thread = state.btwThreadsBySessionId[action.payload];
      if (!thread || thread.entries.length === 0) return;
      thread.entries = [];
      thread.updatedAt = Date.now();
    },

    appendBtwEntry(state, action: PayloadAction<CoworkBtwEntry>) {
      const entry = action.payload;
      const sessionExists = state.currentSession?.id === entry.sessionId
        || state.sessions.some(session => session.id === entry.sessionId);
      if (!sessionExists) return;
      const now = Date.now();
      const thread = state.btwThreadsBySessionId[entry.sessionId] ?? {
        sessionId: entry.sessionId,
        isOpen: true,
        draft: '',
        selectedTextSnippets: [],
        entries: [],
        createdAt: now,
        updatedAt: now,
      };
      if (!thread.entries.some(candidate => candidate.runId === entry.runId)) {
        thread.entries.push(entry);
      }
      thread.isOpen = true;
      thread.updatedAt = now;
      state.btwThreadsBySessionId[entry.sessionId] = thread;
    },

    settleBtwEntry(
      state,
      action: PayloadAction<CoworkBtwEntry>,
    ) {
      const result = action.payload;
      const thread = state.btwThreadsBySessionId[result.sessionId];
      const entry = thread?.entries.find(candidate => candidate.runId === result.runId);
      if (
        !thread
        || !entry
        || entry.status !== CoworkBtwStatus.Pending
        || result.status === CoworkBtwStatus.Pending
      ) return;
      entry.status = result.status;
      entry.answer = result.answer;
      entry.error = result.error;
      entry.completedAt = result.completedAt ?? Date.now();
      thread.updatedAt = entry.completedAt;

      const getEntryChars = (candidate: CoworkBtwEntry): number => (
        candidate.question.length
        + (candidate.selectedTextSnippets ?? []).reduce(
          (total, snippet) => total + snippet.text.length,
          0,
        )
        + (candidate.answer?.length ?? 0)
        + (candidate.error?.length ?? 0)
      );
      let contentChars = thread.entries.reduce(
        (total, candidate) => total + getEntryChars(candidate),
        0,
      );
      while (
        thread.entries.length > COWORK_BTW_THREAD_ENTRY_LIMIT
        || contentChars > COWORK_BTW_THREAD_CONTENT_MAX_CHARS
      ) {
        const removableIndex = thread.entries.findIndex(
          (candidate, index) => (
            index < thread.entries.length - 1
            && candidate.status !== CoworkBtwStatus.Pending
          ),
        );
        if (removableIndex < 0) break;
        const [removed] = thread.entries.splice(removableIndex, 1);
        contentChars -= getEntryChars(removed);
      }
      pruneCoworkBtwThreads(state, result.sessionId);
    },

    deleteSession(state, action: PayloadAction<string>) {
      const deletedId = action.payload;
      removeSessionFromState(state, deletedId);
      state.sessions.forEach((session) => {
        if (session.parentSessionId === deletedId) {
          session.parentSessionTitle = null;
        }
      });
      if (state.currentSession?.parentSessionId === deletedId) {
        state.currentSession.parentSessionTitle = null;
        state.currentSession.parentSessionAgentId = null;
      }
      if (state.activeDelegatedRun?.parentSessionId === deletedId) {
        state.activeDelegatedRun = null;
      }
      if (state.activeDelegatedRun?.promotedSessionId === deletedId) {
        state.activeDelegatedRun = {
          ...state.activeDelegatedRun,
          promotedSessionId: null,
        };
      }
      delete state.btwThreadsBySessionId[deletedId];
      delete state.planConfirmations[deletedId];
      delete state.steerDrafts[deletedId];
      delete state.pendingSteers[deletedId];
      delete state.stopRequests[deletedId];
      delete state.rejectedSteers[deletedId];
      delete state.messageRailIndexBySessionId[deletedId];
      delete state.messageRailIndexLoadingBySessionId[deletedId];
      delete state.detachedTailMessagesBySessionId[deletedId];
    },

    deleteSessions(state, action: PayloadAction<string[]>) {
      const deletedIdSet = new Set(action.payload);
      removeSessionsFromState(state, action.payload);
      state.sessions.forEach((session) => {
        if (session.parentSessionId && deletedIdSet.has(session.parentSessionId)) {
          session.parentSessionTitle = null;
        }
      });
      if (state.currentSession?.parentSessionId && deletedIdSet.has(state.currentSession.parentSessionId)) {
        state.currentSession.parentSessionTitle = null;
        state.currentSession.parentSessionAgentId = null;
      }
      if (state.activeDelegatedRun && deletedIdSet.has(state.activeDelegatedRun.parentSessionId)) {
        state.activeDelegatedRun = null;
      } else if (state.activeDelegatedRun?.promotedSessionId && deletedIdSet.has(state.activeDelegatedRun.promotedSessionId)) {
        state.activeDelegatedRun = {
          ...state.activeDelegatedRun,
          promotedSessionId: null,
        };
      }
      for (const sessionId of action.payload) {
        delete state.btwThreadsBySessionId[sessionId];
        delete state.planConfirmations[sessionId];
        delete state.steerDrafts[sessionId];
        delete state.pendingSteers[sessionId];
        delete state.stopRequests[sessionId];
        delete state.rejectedSteers[sessionId];
        delete state.messageRailIndexBySessionId[sessionId];
        delete state.messageRailIndexLoadingBySessionId[sessionId];
        delete state.detachedTailMessagesBySessionId[sessionId];
      }
    },

    setMessageRailIndexLoading(state, action: PayloadAction<{ sessionId: string; loading: boolean }>) {
      const { sessionId, loading } = action.payload;
      if (loading) {
        state.messageRailIndexLoadingBySessionId[sessionId] = true;
      } else {
        delete state.messageRailIndexLoadingBySessionId[sessionId];
      }
    },

    setMessageRailIndex(state, action: PayloadAction<{ sessionId: string; items: CoworkMessageRailIndexItem[] }>) {
      const { sessionId, items } = action.payload;
      state.messageRailIndexBySessionId[sessionId] = items;
      delete state.messageRailIndexLoadingBySessionId[sessionId];
    },

    setMessageWindow(
      state,
      action: PayloadAction<{
        sessionId: string;
        messages: CoworkMessage[];
        messagesOffset: number;
        totalMessages: number;
        leadingTurnStartTimestamp?: number | null;
        leadingTurnUsage?: CoworkTurnUsageAnchor | null;
        /** Keep a newer live total when this window request started before it changed. */
        preserveCurrentTotal?: boolean;
      }>,
    ) {
      const {
        sessionId,
        messages,
        messagesOffset,
        totalMessages,
        leadingTurnStartTimestamp = null,
        leadingTurnUsage = null,
        preserveCurrentTotal = false,
      } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      const previousSession = state.currentSession;
      const nextTotalMessages = Math.max(
        totalMessages,
        messagesOffset + messages.length,
        preserveCurrentTotal ? previousSession.totalMessages : 0,
      );
      const previousWindowIncludedSessionEnd = previousSession.messagesOffset
        + previousSession.messages.length >= previousSession.totalMessages;
      const nextWindowIncludesSessionEnd = messagesOffset + messages.length >= nextTotalMessages;
      if (previousWindowIncludedSessionEnd && !nextWindowIncludesSessionEnd) {
        state.detachedTailMessagesBySessionId[sessionId] = mergeMessagesById(
          state.detachedTailMessagesBySessionId[sessionId] ?? [],
          previousSession.messages,
        );
      } else if (nextWindowIncludesSessionEnd) {
        delete state.detachedTailMessagesBySessionId[sessionId];
      }
      state.currentSession.messages = messages;
      state.currentSession.messagesOffset = messagesOffset;
      state.currentSession.totalMessages = nextTotalMessages;
      state.currentSession.leadingTurnStartTimestamp = leadingTurnStartTimestamp;
      state.currentSession.leadingTurnUsage = leadingTurnUsage;
      removeLoadedDetachedTailMessages(state, sessionId, messages);
      for (const message of state.currentSession.messages) {
        applyPendingMediaStatusUpdates(state, sessionId, message);
      }
    },

    addMessage(state, action: PayloadAction<{ sessionId: string; message: CoworkMessage; beforeMessageId?: string }>) {
      const { sessionId, message, beforeMessageId } = action.payload;
      const steerId = message.type === 'user' && message.metadata?.steer === true
        ? message.metadata.clientSteerId : undefined;
      if (typeof steerId === 'string' && state.pendingSteers[sessionId]) {
        const pending = state.pendingSteers[sessionId].filter(item => item.id !== steerId);
        if (pending.length) state.pendingSteers[sessionId] = pending;
        else delete state.pendingSteers[sessionId];
      }

      if (state.currentSession?.id === sessionId) {
        const existsInWindow = state.currentSession.messages.some((item) => item.id === message.id);
        const detachedMessages = state.detachedTailMessagesBySessionId[sessionId] ?? [];
        const detachedMessageIndex = detachedMessages.findIndex(item => item.id === message.id);
        if (!existsInWindow && detachedMessageIndex < 0) {
          const hasLoadedSessionEnd = state.currentSession.messagesOffset
            + state.currentSession.messages.length >= state.currentSession.totalMessages;
          // If beforeMessageId is specified, insert before that message to maintain correct order
          // (e.g. thinking block should appear before the assistant text)
          let inserted = false;
          if (beforeMessageId) {
            const targetIndex = state.currentSession.messages.findIndex((item) => item.id === beforeMessageId);
            console.log('[ThinkingOrder] Redux addMessage: beforeMessageId=', beforeMessageId, 'targetIndex=', targetIndex, 'messageId=', message.id, 'totalMessages=', state.currentSession.messages.length);
            if (targetIndex !== -1) {
              state.currentSession.messages.splice(targetIndex, 0, message);
              inserted = true;
            }
          }
          // A message emitted while the user is viewing an older window belongs
          // to the session tail. Keep that window contiguous so its length can
          // continue to serve as the cursor for loading the following page.
          if (!inserted && hasLoadedSessionEnd) {
            state.currentSession.messages.push(message);
            inserted = true;
          }
          if (inserted) {
            applyPendingMediaStatusUpdates(state, sessionId, message);
            removeLoadedDetachedTailMessages(state, sessionId, [message]);
          } else {
            state.detachedTailMessagesBySessionId[sessionId] = mergeMessagesById(
              detachedMessages,
              [message],
            );
            const detachedMessage = state.detachedTailMessagesBySessionId[sessionId]
              .find(item => item.id === message.id);
            if (detachedMessage) {
              applyPendingMediaStatusUpdates(state, sessionId, detachedMessage);
            }
          }
          if (message.type === 'user') {
            state.currentSession.updatedAt = message.timestamp;
          }
          state.currentSession.totalMessages += 1;
        } else if (!existsInWindow && detachedMessageIndex >= 0) {
          detachedMessages[detachedMessageIndex] = message;
          applyPendingMediaStatusUpdates(state, sessionId, detachedMessages[detachedMessageIndex]);
        }
      }
      const fallbackMessageOffset = state.currentSession?.id === sessionId
        ? Math.max(0, state.currentSession.totalMessages - 1)
        : undefined;
      upsertRailIndexItem(state, sessionId, message, fallbackMessageOffset);

      // List ordering follows user activity: streamed assistant/tool messages
      // must not move updatedAt or concurrent runs keep swapping positions.
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1 && message.type === 'user') {
        state.sessions[sessionIndex].updatedAt = message.timestamp;
      }

      markSessionUnread(state, sessionId);
    },

    /** Prepend older messages when user scrolls up to load more history. */
    prependMessages(state, action: PayloadAction<{
      sessionId: string;
      messages: CoworkMessage[];
      newOffset: number;
      leadingTurnStartTimestamp?: number | null;
      leadingTurnUsage?: CoworkTurnUsageAnchor | null;
    }>) {
      const { sessionId, messages, newOffset, leadingTurnStartTimestamp = null, leadingTurnUsage = null } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      if (messages.length === 0) return;
      const existingIds = new Set(state.currentSession.messages.map(m => m.id));
      const toInsert = messages.filter(m => !existingIds.has(m.id));
      state.currentSession.messages = [...toInsert, ...state.currentSession.messages];
      state.currentSession.messagesOffset = newOffset;
      state.currentSession.leadingTurnStartTimestamp = leadingTurnStartTimestamp;
      state.currentSession.leadingTurnUsage = leadingTurnUsage;
      for (const message of toInsert) {
        applyPendingMediaStatusUpdates(state, sessionId, message);
      }
    },

    /** Append newer messages when the active history window does not include the session end. */
    appendNewerMessages(
      state,
      action: PayloadAction<{
        sessionId: string;
        messages: CoworkMessage[];
        totalMessages: number;
        /** Keep a newer live total when this page request started before it changed. */
        preserveCurrentTotal?: boolean;
      }>,
    ) {
      const {
        sessionId,
        messages,
        totalMessages,
        preserveCurrentTotal = false,
      } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      const existingIds = new Set(state.currentSession.messages.map(message => message.id));
      const toInsert = messages.filter(message => {
        if (existingIds.has(message.id)) return false;
        existingIds.add(message.id);
        return true;
      });
      state.currentSession.messages = [...state.currentSession.messages, ...toInsert];
      state.currentSession.totalMessages = Math.max(
        totalMessages,
        state.currentSession.messagesOffset + state.currentSession.messages.length,
        preserveCurrentTotal ? state.currentSession.totalMessages : 0,
      );
      removeLoadedDetachedTailMessages(state, sessionId, toInsert);
      for (const message of toInsert) {
        applyPendingMediaStatusUpdates(state, sessionId, message);
      }
    },

    // Runs on every streaming delta, so it intentionally leaves session
    // updatedAt untouched to keep the list order stable during runs.
    updateMessageContent(state, action: PayloadAction<{ sessionId: string; messageId: string; content: string; metadata?: Record<string, unknown> }>) {
      const { sessionId, messageId, content, metadata } = action.payload;

      if (state.currentSession?.id === sessionId) {
        const message = state.currentSession.messages.find(item => item.id === messageId)
          ?? state.detachedTailMessagesBySessionId[sessionId]?.find(item => item.id === messageId);
        if (message) {
          message.content = content;
          if (metadata) {
            const existingMetadata = message.metadata;
            const existingToolResultDetails = existingMetadata?.toolResultDetails as Record<string, unknown> | undefined;
            const nextToolResultDetails = metadata.toolResultDetails as Record<string, unknown> | undefined;
            message.metadata = {
              ...existingMetadata,
              ...metadata,
              ...(nextToolResultDetails
                ? { toolResultDetails: mergeMediaDetails(existingToolResultDetails, nextToolResultDetails) }
                : {}),
            };
          }
          upsertRailIndexItem(
            state,
            sessionId,
            message,
            Math.max(0, state.currentSession.totalMessages - 1),
          );
        }
      }

      markSessionUnread(state, sessionId);
    },

    // High-frequency media polling updates; must not move session updatedAt.
    updateToolUseMediaStatus(state, action: PayloadAction<{ sessionId: string; toolCallId: string; details: Record<string, unknown> }>) {
      const { sessionId, toolCallId, details } = action.payload;
      const retainedDetails = retainMediaStatusUpdate(state, sessionId, toolCallId, details);

      if (state.currentSession?.id === sessionId) {
        const message = state.currentSession.messages.find(item => (
          isMediaStatusToolUseMessage(item, toolCallId, retainedDetails)
        )) ?? state.detachedTailMessagesBySessionId[sessionId]?.find(item => (
          isMediaStatusToolUseMessage(item, toolCallId, retainedDetails)
        ));
        if (message) {
          mergeMediaStatusDetailsIntoMessage(message, retainedDetails);
        }
      }
    },

    setStreaming(state, action: PayloadAction<boolean>) {
      state.isStreaming = action.payload;
    },

    setContextUsage(state, action: PayloadAction<CoworkContextUsage>) {
      state.contextUsageBySessionId[action.payload.sessionId] = action.payload;
    },

    setContextCompacting(state, action: PayloadAction<{ sessionId: string; compacting: boolean }>) {
      const { sessionId, compacting } = action.payload;
      const existing = state.compactingSessionIds.includes(sessionId);
      if (compacting && !existing) {
        state.compactingSessionIds.push(sessionId);
      } else if (!compacting && existing) {
        state.compactingSessionIds = state.compactingSessionIds.filter(id => id !== sessionId);
      }
    },

    setContextMaintenance(state, action: PayloadAction<ContextMaintenanceEvent>) {
      const { sessionId, active, manualRequest } = action.payload;
      if (manualRequest) {
        const requests = state.manualMaintenanceBySession?.[sessionId] ?? [];
        if (active) {
          if (requests.some(request => request.requestId === manualRequest.requestId)) return;
          state.manualMaintenanceBySession ??= {};
          state.manualMaintenanceBySession[sessionId] = [...requests, manualRequest];
        } else if (state.manualMaintenanceBySession) {
          const remaining = requests.filter(request => request.requestId !== manualRequest.requestId);
          if (remaining.length) state.manualMaintenanceBySession[sessionId] = remaining;
          else delete state.manualMaintenanceBySession[sessionId];
        }
        return;
      }
      const existing = state.contextMaintenanceSessionIds.includes(sessionId);
      if (active && !existing) {
        state.contextMaintenanceSessionIds.push(sessionId);
      } else if (!active && existing) {
        state.contextMaintenanceSessionIds = state.contextMaintenanceSessionIds.filter(id => id !== sessionId);
      }
    },

    markCompactionNotified(state, action: PayloadAction<{ sessionId: string; compactionCount: number }>) {
      state.notifiedCompactionBySessionId[action.payload.sessionId] = action.payload.compactionCount;
    },

    setRemoteManaged(state, action: PayloadAction<boolean>) {
      state.remoteManaged = action.payload;
    },

    setOpenClawRepairing(state, action: PayloadAction<boolean>) {
      state.isRepairingOpenClaw = action.payload;
    },

    updateSessionPinned(state, action: PayloadAction<{ sessionId: string; pinned: boolean; pinOrder?: number | null }>) {
      const { sessionId, pinned, pinOrder } = action.payload;
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].pinned = pinned;
        state.sessions[sessionIndex].pinOrder = pinned ? (pinOrder ?? state.sessions[sessionIndex].pinOrder ?? null) : null;
      }
      if (state.currentSession?.id === sessionId) {
        state.currentSession.pinned = pinned;
        state.currentSession.pinOrder = pinned ? (pinOrder ?? state.currentSession.pinOrder ?? null) : null;
      }
    },

    updateSessionTitle(state, action: PayloadAction<{ sessionId: string; title: string }>) {
      const { sessionId, title } = action.payload;
      const sessionIndex = state.sessions.findIndex(s => s.id === sessionId);
      if (sessionIndex !== -1) {
        state.sessions[sessionIndex].title = title;
      }
      state.sessions.forEach((session) => {
        if (session.parentSessionId === sessionId) {
          session.parentSessionTitle = title;
        }
      });
      if (state.currentSession?.id === sessionId) {
        state.currentSession.title = title;
      }
      if (state.currentSession?.parentSessionId === sessionId) {
        state.currentSession.parentSessionTitle = title;
      }
    },

    updateCurrentSessionModelOverride(state, action: PayloadAction<{
      sessionId: string;
      modelOverride: string;
      thinkingLevel?: CoworkSession['thinkingLevel'];
    }>) {
      const { sessionId, modelOverride, thinkingLevel } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      state.currentSession.modelOverride = modelOverride;
      if (thinkingLevel !== undefined) {
        state.currentSession.thinkingLevel = thinkingLevel;
      }
    },

    updateCurrentSessionRecoveryTokens(state, action: PayloadAction<{
      sessionId: string;
      readOnlyHistory?: boolean;
      readOnlyRestoreToken?: string;
      legacyContinuationToken?: string;
      historyRecoveryToken?: string;
    }>) {
      const { sessionId, readOnlyRestoreToken, legacyContinuationToken, historyRecoveryToken } = action.payload;
      if (state.currentSession?.id !== sessionId) return;
      const hadTokens = Boolean(
        state.currentSession.legacyContinuationToken || state.currentSession.historyRecoveryToken,
      );
      const hasTokens = Boolean(legacyContinuationToken || historyRecoveryToken);
      if (action.payload.readOnlyHistory !== undefined) {
        state.currentSession.readOnlyHistory = action.payload.readOnlyHistory;
        const summary = state.sessions.find(item => item.id === sessionId);
        if (summary) summary.readOnlyHistory = action.payload.readOnlyHistory;
      }
      if ('readOnlyRestoreToken' in action.payload) state.currentSession.readOnlyRestoreToken = readOnlyRestoreToken;
      state.currentSession.legacyContinuationToken = legacyContinuationToken;
      state.currentSession.historyRecoveryToken = historyRecoveryToken;
      // When previously-present recovery tokens clear, drop transient client-only
      // recoveryRequired cards so stale errors do not reappear after recovery.
      if (hadTokens && !hasTokens) {
        state.currentSession.messages = state.currentSession.messages.filter(
          message => !(message.type === 'system' && message.metadata?.recoveryRequired === true),
        );
      }
    },

    enqueuePendingPermission(state, action: PayloadAction<CoworkPermissionRequest>) {
      if (action.payload.approval) mergePermissionState(state, action.payload.approval);
      const latest = state.permissionStates[action.payload.requestId];
      if (latest && (latest.status !== 'pending' || latest.sessionId !== action.payload.sessionId)) return;
      const index = state.pendingPermissions.findIndex(
        permission => permission.requestId === action.payload.requestId
      );
      if (index >= 0) {
        const incoming = readMediaConfirmationState(action.payload.toolInput?.mediaConfirmation);
        const existing = readMediaConfirmationState(state.pendingPermissions[index].toolInput?.mediaConfirmation);
        // A reload snapshot must not replace a newer confirmation state.
        if (incoming && (!existing || incoming.sequence > existing.sequence)) state.pendingPermissions[index] = { ...action.payload, approval: latest ?? action.payload.approval };
        return;
      }
      state.pendingPermissions.push({ ...action.payload, approval: latest ?? action.payload.approval });
    },

    updatePendingPermissionState(state, action: PayloadAction<ApprovalState>) {
      mergePermissionState(state, action.payload);
    },

    setPermissionSubmissionState(state, action: PayloadAction<{
      requestId: string; phase?: 'submitting' | 'unknown'; error?: string;
    }>) {
      const item = state.pendingPermissions.find(item => item.requestId === action.payload.requestId);
      if (item) {
        item.submissionState = action.payload.phase;
        item.submissionError = action.payload.error;
      }
    },

    dequeuePendingPermission(state, action: PayloadAction<{ requestId?: string } | undefined>) {
      const requestId = action.payload?.requestId;
      if (!requestId) {
        state.pendingPermissions.shift();
        return;
      }
      state.pendingPermissions = state.pendingPermissions.filter(
        (permission) => permission.requestId !== requestId
      );
    },

    invalidateEditedHistory(state, action: PayloadAction<string>) {
      const sessionId = action.payload;
      delete state.detachedTailMessagesBySessionId[sessionId];
      delete state.messageRailIndexBySessionId[sessionId];
      delete state.messageRailIndexLoadingBySessionId[sessionId];
      delete state.contextUsageBySessionId[sessionId];
      delete state.notifiedCompactionBySessionId[sessionId];
      delete state.planConfirmations[sessionId];
      delete state.pendingSteers[sessionId];
      delete state.rejectedSteers[sessionId];
      state.pendingPermissions = state.pendingPermissions.filter(permission => permission.sessionId !== sessionId);
    },

    clearPendingPermissions(state) {
      state.pendingPermissions = [];
      state.permissionStates = {};
    },

    setConfig(state, action: PayloadAction<CoworkConfig>) {
      state.config = action.payload;
    },

    updateConfig(state, action: PayloadAction<Partial<CoworkConfig>>) {
      state.config = { ...state.config, ...action.payload };
    },

    clearCurrentSession(
      state,
      action: PayloadAction<{ sessionNavigationTargetId: string } | undefined>,
    ) {
      const previousSessionId = state.currentSession?.id;
      if (previousSessionId) {
        delete state.detachedTailMessagesBySessionId[previousSessionId];
      }
      state.currentSessionId = null;
      state.currentSession = null;
      state.activeDelegatedRun = null;
      state.sessionNavigationTargetId = action.payload?.sessionNavigationTargetId ?? null;
      state.isStreaming = false;
      state.remoteManaged = false;
    },

    setPlanConfirmationAwaiting(
      state,
      action: PayloadAction<{ sessionId: string; messageId: string; planTextHash: string }>,
    ) {
      const { sessionId, messageId, planTextHash } = action.payload;
      const existing = state.planConfirmations[sessionId];
      if (
        existing?.messageId === messageId
        && existing.planTextHash === planTextHash
        && existing.state === PlanConfirmationState.Awaiting
      ) {
        return;
      }
      state.planConfirmations[sessionId] = {
        sessionId,
        messageId,
        planTextHash,
        state: PlanConfirmationState.Awaiting,
        updatedAt: Date.now(),
      };
    },

    setPlanConfirmationHandled(
      state,
      action: PayloadAction<{ sessionId: string; messageId?: string; planTextHash?: string }>,
    ) {
      const { sessionId, messageId, planTextHash } = action.payload;
      const existing = state.planConfirmations[sessionId];
      if (!existing) return;
      if (messageId && existing.messageId !== messageId) return;
      state.planConfirmations[sessionId] = {
        ...existing,
        ...(planTextHash ? { planTextHash } : {}),
        state: PlanConfirmationState.Handled,
        updatedAt: Date.now(),
      };
    },

    clearPlanConfirmation(state, action: PayloadAction<string>) {
      delete state.planConfirmations[action.payload];
    },

    setDraftAttachments(state, action: PayloadAction<{ draftKey: string; attachments: DraftAttachment[] }>) {
      const { draftKey, attachments } = action.payload;
      if (attachments.length === 0) {
        delete state.draftAttachments[draftKey];
      } else {
        state.draftAttachments[draftKey] = attachments;
      }
    },

    addDraftAttachment(state, action: PayloadAction<{ draftKey: string; attachment: DraftAttachment }>) {
      const { draftKey, attachment } = action.payload;
      const existing = state.draftAttachments[draftKey] || [];
      if (existing.some(a => a.path === attachment.path)) return;
      state.draftAttachments[draftKey] = [...existing, attachment];
    },

    clearDraftAttachments(state, action: PayloadAction<string>) {
      delete state.draftAttachments[action.payload];
      if (action.payload === HOME_DRAFT_KEY) delete state.homeDraftDirectory;
    },

    setDraftSelectedTextSnippets(state, action: PayloadAction<{ draftKey: string; snippets: CoworkSelectedTextSnippet[] }>) {
      const { draftKey, snippets } = action.payload;
      if (snippets.length === 0) {
        delete state.draftSelectedTextSnippets[draftKey];
      } else {
        state.draftSelectedTextSnippets[draftKey] = snippets;
      }
    },

    addDraftSelectedTextSnippet(state, action: PayloadAction<{ draftKey: string; snippet: CoworkSelectedTextSnippet }>) {
      const { draftKey, snippet } = action.payload;
      const existing = state.draftSelectedTextSnippets[draftKey] || [];
      state.draftSelectedTextSnippets[draftKey] = [...existing, snippet];
    },

    removeDraftSelectedTextSnippet(state, action: PayloadAction<{ draftKey: string; snippetId: string }>) {
      const { draftKey, snippetId } = action.payload;
      const snippets = (state.draftSelectedTextSnippets[draftKey] || [])
        .filter(snippet => snippet.id !== snippetId);
      if (snippets.length === 0) {
        delete state.draftSelectedTextSnippets[draftKey];
      } else {
        state.draftSelectedTextSnippets[draftKey] = snippets;
      }
    },

    clearDraftSelectedTextSnippets(state, action: PayloadAction<string>) {
      delete state.draftSelectedTextSnippets[action.payload];
    },

    setDraftBrowserAnnotationBatches(
      state,
      action: PayloadAction<{ draftKey: string; batches: CoworkBrowserAnnotationBatch[] }>,
    ) {
      const { draftKey, batches } = action.payload;
      if (batches.length === 0) delete state.draftBrowserAnnotationBatches[draftKey];
      else state.draftBrowserAnnotationBatches[draftKey] = batches;
    },

    upsertDraftBrowserAnnotationBatch(
      state,
      action: PayloadAction<{ draftKey: string; batch: CoworkBrowserAnnotationBatch }>,
    ) {
      const { draftKey, batch } = action.payload;
      const existing = state.draftBrowserAnnotationBatches[draftKey] || [];
      const index = existing.findIndex(item => item.id === batch.id);
      state.draftBrowserAnnotationBatches[draftKey] = index < 0
        ? [...existing, batch]
        : existing.map(item => item.id === batch.id ? batch : item);
    },

    removeDraftBrowserAnnotationBatch(
      state,
      action: PayloadAction<{ draftKey: string; batchId: string }>,
    ) {
      const { draftKey, batchId } = action.payload;
      const batches = (state.draftBrowserAnnotationBatches[draftKey] || [])
        .filter(batch => batch.id !== batchId);
      if (batches.length === 0) delete state.draftBrowserAnnotationBatches[draftKey];
      else state.draftBrowserAnnotationBatches[draftKey] = batches;
    },

    clearDraftBrowserAnnotationBatches(state, action: PayloadAction<string>) {
      delete state.draftBrowserAnnotationBatches[action.payload];
    },

    setDraftKitIds(state, action: PayloadAction<{ draftKey: string; kitIds: string[] }>) {
      const { draftKey, kitIds } = action.payload;
      if (kitIds.length === 0) {
        delete state.draftKitIds[draftKey];
      } else {
        state.draftKitIds[draftKey] = kitIds;
      }
    },

    setDraftSkillIds(state, action: PayloadAction<{
      draftKey: string;
      skillIds: string[];
      inheritedSkillIds?: string[];
      exampleConnectorId?: string;
    }>) {
      const { draftKey, skillIds, inheritedSkillIds, exampleConnectorId } = action.payload;
      if (exampleConnectorId && skillIds.includes(exampleConnectorId)) {
        state.draftExampleConnectorIds[draftKey] = exampleConnectorId;
      } else {
        delete state.draftExampleConnectorIds[draftKey];
      }
      const inherited = (inheritedSkillIds ?? state.draftInheritedSkillIds[draftKey] ?? [])
        .filter(id => skillIds.includes(id));
      if (inherited.length > 0) {
        state.draftInheritedSkillIds[draftKey] = inherited;
      } else {
        delete state.draftInheritedSkillIds[draftKey];
      }
      if (skillIds.length === 0) {
        delete state.draftSkillIds[draftKey];
      } else {
        state.draftSkillIds[draftKey] = skillIds;
      }
    },

    setDraftCollaborationMode(state, action: PayloadAction<{ draftKey: string; mode: CoworkCollaborationModeType }>) {
      const { draftKey, mode } = action.payload;
      if (mode === CoworkCollaborationMode.Default) {
        delete state.draftCollaborationModes[draftKey];
      } else {
        state.draftCollaborationModes[draftKey] = mode;
      }
    },

    updateSessionPlanState(state, action: PayloadAction<{ sessionId: string; plan: CoworkPlanState | null }>) {
      const { sessionId, plan } = action.payload;
      if (!plan) {
        delete state.sessionPlanStates[sessionId];
      } else {
        state.sessionPlanStates[sessionId] = plan;
      }
    },

    setMediaModels(state, action: PayloadAction<{
      image: MediaModel[];
      video: MediaModel[];
      ownerAccountKey: string;
    }>) {
      state.mediaModels = {
        image: action.payload.image,
        video: action.payload.video,
      };
      state.mediaModelsOwnerAccountKey = action.payload.ownerAccountKey;
    },

    setMediaSelection(state, action: PayloadAction<{ draftKey: string; selection: MediaGenerationSelection }>) {
      const { draftKey, selection } = action.payload;
      state.mediaSelection[draftKey] = selection;
    },

    clearMediaAccountState(state) {
      state.mediaModels = { image: [], video: [] };
      state.mediaModelsOwnerAccountKey = null;
      state.mediaSelection = {};
      state.pendingMediaStatusUpdates = {};
      state.pendingSteers = {};
      state.stopRequests = {};
      state.rejectedSteers = {};
    },
  },
  extraReducers: builder => {
    builder.addCase(setCurrentAgentId, (state, action) => {
      if (state.homeDraftDirectory?.agentId !== action.payload) delete state.homeDraftDirectory;
    });
    builder.addCase(resetAccountSessionData, state => ({ ...initialState, config: state.config, isCoworkActive: state.isCoworkActive }));
  },
});

export const {
  invalidateEditedHistory,
  setCoworkActive,
  setSessions,
  setAgentSessions,
  setHasMoreSessions,
  appendSessions,
  setCurrentSessionId,
  setCurrentSession,
  setActiveDelegatedRun,
  dismissDeletedDelegatedRun,
  updateActiveDelegatedRun,
  finishSessionNavigation,
  adoptHomeDraft,
  setDraftPrompt,
  setHomeDraftDirectory,
  setSteerDraft,
  setSteerDelivery,
  beginStopRequest,
  endStopRequest,
  markStopUnconfirmed,
  addPendingSteer,
  updateSteerStatus,
  removePendingSteer,
  removeRejectedSteer,
  clearSteerQueue,
  setDraftAttachments,
  addDraftAttachment,
  clearDraftAttachments,
  setDraftSelectedTextSnippets,
  addDraftSelectedTextSnippet,
  removeDraftSelectedTextSnippet,
  clearDraftSelectedTextSnippets,
  setDraftBrowserAnnotationBatches,
  upsertDraftBrowserAnnotationBatch,
  removeDraftBrowserAnnotationBatch,
  clearDraftBrowserAnnotationBatches,
  addSession,
  applyRemoteCompletionRead,
  updateSessionStatus,
  setMessageTurnUsage,
  updateSessionGoal,
  openBtwThread,
  closeBtwThread,
  setBtwDraft,
  setBtwSelectedTextSnippets,
  clearBtwDraftIfUnchanged,
  clearBtwComposerIfUnchanged,
  clearBtwEntries,
  appendBtwEntry,
  settleBtwEntry,
  deleteSession,
  deleteSessions,
  setMessageRailIndexLoading,
  setMessageRailIndex,
  setMessageWindow,
  addMessage,
  prependMessages,
  appendNewerMessages,
  updateMessageContent,
  updateToolUseMediaStatus,
  setStreaming,
  setContextUsage,
  setContextCompacting,
  setContextMaintenance,
  markCompactionNotified,
  setRemoteManaged,
  setOpenClawRepairing,
  updateSessionPinned,
  updateSessionTitle,
  updateCurrentSessionModelOverride,
  updateCurrentSessionRecoveryTokens,
  enqueuePendingPermission,
  updatePendingPermissionState,
  setPermissionSubmissionState,
  dequeuePendingPermission,
  clearPendingPermissions,
  setConfig,
  updateConfig,
  clearCurrentSession,
  setPlanConfirmationAwaiting,
  setPlanConfirmationHandled,
  clearPlanConfirmation,
  setDraftKitIds,
  setDraftSkillIds,
  setDraftCollaborationMode,
  updateSessionPlanState,
  clearMediaAccountState,
  setMediaModels,
  setMediaSelection,
} = coworkSlice.actions;

export default coworkSlice.reducer;
