// Clean CoworkRuntime adapter over DeepSeek Harness (DSH) Typert WS/HTTP API.
//
// Zero Electron imports — interacts with persistence through a narrow store
// port and with DSH through `DshHostManager` / `DshTypertClient`, keeping the
// entire runtime loop directly unit-testable under Node Vitest.

import { randomUUID } from 'crypto';
import { EventEmitter } from 'events';

import { ContextOverflowFailureCode } from '../../../common/coworkErrorClassify';
import {
  ContextCompactionMode,
  ContextCompactionStatus,
  CoworkSystemMessageKind,
  ModelReconnectStatus,
} from '../../../common/coworkSystemMessages';
import type { OpenClawSessionPatch } from '../../../common/openclawSession';
import { StagedAttachmentKind } from '../../../shared/attachments/constants';
import type { CoworkStagedAttachmentInput } from '../../../shared/attachments/types';
import {
  CleanupCapabilityKind,
  DECISION_MODEL_JEV_ITEM_ID,
} from '../../../shared/contextCleanup/constants';
import type { ApprovalDecisionOptions, ApprovalReconcileOptions, RemoteInteractionConfiguration } from '../../../shared/cowork/approval';
import {
  BrowserAnnotationScreenshotStatus,
  buildBrowserAnnotationPromptSection,
  type CoworkBrowserAnnotationMessageBatch,
  normalizeBrowserAnnotationBatches,
} from '../../../shared/cowork/browserAnnotations';
import type {
  CoworkBtwAbortResponse,
  CoworkBtwSubmitResponse,
} from '../../../shared/cowork/btw';
import { CoworkBtwStatus } from '../../../shared/cowork/btw';
import {
  ASK_USER_QUESTION_TOOL_NAME,
  CoworkSessionSource,
  CoworkSessionStatusValue,
  desktopSubmissionMessageId,
} from '../../../shared/cowork/constants';
import type {
  CoworkGoal,
  CoworkGoalActionRequest,
  CoworkGoalActionResult,
  CoworkGoalCommandResult,
} from '../../../shared/cowork/goal';
import { CoworkGoalActivation, CoworkGoalStatus } from '../../../shared/cowork/goal';
import {
  GoalCommandKind,
  type TranslatedGoalCommand,
  translateGoalCommandToDsh,
} from '../../../shared/cowork/goalCommand';
import {
  buildCoworkImageAttachmentPreviews,
  CoworkImageAttachmentRole,
  stripDataUrlPrefix,
} from '../../../shared/cowork/imageAttachments';
import type { CoworkMessageEditRequest, CoworkMessageVersionSwitchRequest } from '../../../shared/cowork/messageEdit';
import { getGatewayHttpCode, MODEL_SERVER_ERROR } from '../../../shared/cowork/modelGateway';
import {
  CoworkCollaborationMode,
  type CoworkPlanState,
  type CoworkSessionModesSnapshot,
  type CoworkSetPlanModeResult,
  DEFAULT_COWORK_PLAN_STATE,
  isPlanCommandPrompt,
  parsePlanSlashCommand,
  PlanSlashCommandKind,
} from '../../../shared/cowork/planMode';
import {
  buildSelectedTextPromptSection,
  CoworkSelectedTextSource,
} from '../../../shared/cowork/selectedText';
import { type CoworkSteerResponse, CoworkSteerStatus } from '../../../shared/cowork/steer';
import { isDshSubagentSpawn } from '../../../shared/cowork/subagent';
import { DECISION_EVALUATE_TOOL_NAME } from '../../../shared/decisionModel/constants';
import {
  DEFAULT_DSH_AGENT_PRESET_ID,
  DEFAULT_DSH_PERMISSION_PRESET,
  DSH_APPROVAL_REQUEST_ID_PREFIX,
  DSH_HTML_RENDER_TOOL,
  DSH_QUESTION_REQUEST_ID_PREFIX,
  DSH_SESSION_ID_PREFIX,
  DshApprovalPermissionAction,
  DshDeliveryOutcome,
  DshOpsAction,
  DshPermissionPreset,
  DshProgressiveCapability,
  DshRecoveryPhase,
  DshSessionIdleReason,
  type DshSessionRecovery,
  parseDshPermissionPreset,
} from '../../../shared/dshEngine/hostConstants';
import { imageEditMessageMetadata } from '../../../shared/imageEditing/messageSnapshot';
import {
  modelPresetModelId,
  parseModelPresetId,
} from '../../../shared/modelPresets/constants';
import { buildOfficeAgentPrompt } from '../../../shared/office/core/officeAgentPrompt';
import {
  SHEET_EDITOR,
  SLIDES_EDITOR,
  WORD_EDITOR,
} from '../../../shared/office/editors';
import {
  canonicalizeDshProviderId,
  type ModelThinkingLevel,
  OpenClawProviderId,
  parseModelThinkingLevel,
} from '../../../shared/providers';
import { USER_CONTEXT_WINDOW_SELECTION_PREFIX } from '../../../shared/providers/modelContextWindow';
import { RemoteRunStatus } from '../../../shared/remote/constants';
import { RemoteInputOperationPhase } from '../../../shared/remote/input';
import type { QuestionAnswers, QuestionDecisionOptions, QuestionStatus } from '../../../shared/remote/questions';
import { SkinToolName } from '../../../shared/skin/constants';
import type { CoworkMessage, CoworkSessionStatus } from '../../coworkStore';
import { t } from '../../i18n';
import { payloadHash } from '../../remote/canonical';
import type { QuestionRegistration } from '../../remote/remoteQuestionService';
import type { RemoteStore } from '../../remote/remoteStore';
import { assertAgentSettingsLocalWriteAllowed } from '../agentSettingsConversation/runtime';
import type { CoworkAttachmentStageService } from '../attachments/coworkAttachmentStageService';
import {
  buildInitialStagedImagePreviews,
  submitDshPromptWithStagedAttachments,
} from '../attachments/dshPromptAttachmentHelper';
import { analyzeCommandDanger } from '../commandSafety';
import { retiredDesktopSessionKey } from '../cowork/legacySessionContinuation';
import type { CoworkMessageEditStore } from '../coworkMessageEditStore';
import type { CoworkMessageVersionStore } from '../coworkMessageVersionStore';
import { requestsNoTodoUpdates } from '../coworkSystemPrompt';
import { resolveSelectedSkillIdsForTurn } from '../dsh/dshAgentSync';
import { DshDesktopStop } from '../dsh/dshDesktopStop';
import { isGoalCommandPrompt, runInLocalGoalScope, withLocalGoalCommand } from '../dsh/dshGoalPrompt';
import {
  buildApprovalScopeKey,
  extractShellCommandFromArgs,
} from '../dsh/dshHostBridgeWiring';
import {
  type DshApprovalCallContext,
  type DshHostManager,
  type DshHostSessionContext,
  DshHostStoppingError,
  isDshHostStoppingError,
} from '../dsh/dshHostManager';
import { buildDshMediaTurnInstruction } from '../dsh/dshMediaGenerationTool';
import { pendingModelBinding } from '../dsh/dshPendingModelBinding';
import { isDshPlanDeepSeek } from '../dsh/dshPlanDeepSeek';
import { recoveredSteerMetadata } from '../dsh/dshRecoveredSteers';
import { canRegisterDshInteraction, DshRemoteInteractions } from '../dsh/dshRemoteInteractions';
import { dshCommittedReplyMetadata, dshToolResultMetadata } from '../dsh/dshRemoteResultMetadata';
import { applyDshTranscriptPage } from '../dsh/dshRemoteTranscript';
import { DshRemoteTurnEvidence, DshRemoteTurnStatus } from '../dsh/dshRemoteTurnEvidence';
import { DshSessionPermissionUpdate } from '../dsh/dshSessionPermissionUpdate';
import { dshSessionTitle } from '../dsh/dshSessionTitle';
import { publicDshEventData } from '../dsh/dshSettingsToolPrivacy';
import type { DshSideChatManager } from '../dsh/dshSideChatManager';
import { DshStreamUpdateThrottler } from '../dsh/dshStreamUpdateThrottler';
import { DshChildEvent, isDshTranscriptAppend, record } from '../dsh/dshSubagentHistory';
import type { DshSubagentSessions } from '../dsh/dshSubagentSessions';
import { admitDshPrompt, DshAdmissionUnconfirmedError, followDshTurn, isDshTransportError, untilAborted } from '../dsh/dshTurnRecovery';
import {
  type DshCommandSubmitAttachment,
  type DshPromptPart,
  type DshSessionControlFrame,
  DshSessionControlFrameType,
  type DshSessionUpdateQueueParams,
  type DshTypertClient,
  type DshWaterfallEvent,
  type DshWaterfallOutcome,
} from '../dsh/dshTypertClient';
import { isSessionControllerUnavailableError } from '../dsh/dshWorkspaceIndexRecovery';
import { LocalDshExcludedReason } from '../dsh/localDshSessionBindingStore';
import { isSafeDshSessionDirName } from '../dsh/localDshSessionDeletions';
import { createCoworkLlmTrace } from '../llmTrace';
import { registerLlmUsageContext } from '../llmUsageContext';
import {
  type CoworkContinuityCapsule,
  formatCoworkContinuityCapsuleBridge,
} from './coworkContinuityCapsule';
import type { DshExternalSessionSync } from './dshExternalSessionSync';
import {
  activationForGoalOperation,
  dispatchGoalAction,
  dispatchGoalCommand,
  type DshGoalControllerHost,
  DshGoalOperation,
  extractGoalFromDshPayload,
  extractGoalFromProjections,
  type GoalTurnHandle,
} from './dshGoalController';
import { DshMessageEditCoordinator } from './dshMessageEdit';
import {
  executeDshPlanCommand,
  extractPlanFromProjections,
  parseDshPlanProjection,
  samePlanState,
  syncPlanModeBeforePrompt,
} from './dshPlanMode';
import {
  buildPersistedDshErrorMetadata,
  DSH_CONTEXT_OVERFLOW_MESSAGE_PATTERN,
  formatDshTurnFailure,
  type FormattedDshTurnFailure,
  getDshFailureLogCode,
  logGatewayRetry,
  normalizedGatewayMessage,
  parseDshLlmRetryEvent,
  shouldSettleDshReconnectAsFailed,
  TurnAutoCompactionOutcome,
} from './dshTurnFailure';
import { DshTurnSteers, noActiveSteer } from './dshTurnSteers';
import { toPersistedMediaReferences } from './messageEditMedia';
import {
  applyModelRetryEvent,
  buildModelReconnectMetadata,
  getModelReconnectContent,
  type ModelReconnectState,
} from './modelReconnect';
import type { CoworkSteerDispatch } from './types';
import type {
  CoworkContextUsage,
  CoworkContextUsageBreakdown,
  CoworkContinueOptions,
  CoworkRuntime,
  CoworkRuntimeEvents,
  CoworkSessionIdleProof,
  CoworkSessionPatchResult,
  CoworkSessionRecoverySnapshot,
  CoworkSessionStats,
  CoworkSessionTokenUsage,
  CoworkStartOptions,
  CoworkStoppedTurn,
  PermissionRequest,
  PermissionResult,
} from './types';
import { CoworkRuntimeDiagnosticEvent, CoworkRuntimeLifecycleEvent } from './types';

export interface DshAdapterSessionRecord {
  id: string;
  scheduledTaskId?: string | null;
  userQuestionsDisabled?: boolean;
  cwd: string;
  status?: CoworkSessionStatus;
  title?: string;
  agentId?: string;
  imPlatform?: string | null;
  source?: CoworkSessionSource | null;
  claudeSessionId?: string | null;
  executionMode?: string;
  permissionPreset?: DshPermissionPreset | null;
  dshAgentPreset?: string | null;
  modelOverride?: string | null;
  modelPresetId?: string | null;
  thinkingLevel?: string | null;
  contextWindowOverride?: number | null;
  contextWindowOwnerKey?: string | null;
  systemPrompt?: string;
  goal?: CoworkGoal | null;
  messages?: CoworkMessage[];
}

export interface DshCoworkStorePort {
  runSessionTransaction<T>(operation: () => T): T;
  desktopStopRoute?: () => string;
  remoteCreationOwner?: () => ReturnType<RemoteStore['owner']>;
  remote?: RemoteStore;
  messageEdits?: CoworkMessageEditStore;
  messageVersions?: CoworkMessageVersionStore;
  getSession(sessionId: string, messageLimit?: number): DshAdapterSessionRecord | null | undefined;
  getTranscriptPageRows?(sessionId: string, requestId: string, seqs: number[], linkedSteerCount: number, resultCallIds: string[]): CoworkMessage[];
  getClaudeSessionId?(sessionId: string): string | null;
  getSessionIdByClaudeSessionId?(claudeSessionId: string): string | null;
  getLatestUserMessage?(sessionId: string): CoworkMessage | null;
  getMessage?(sessionId: string, messageId: string): CoworkMessage | null;
  addMessage(
    sessionId: string,
    message: {
      type: CoworkMessage['type'];
      content: string;
      metadata?: Record<string, unknown>;
    },
    timestamp?: number,
    options?: { id?: string },
  ): CoworkMessage;
  updateMessageContent(
    sessionId: string,
    messageId: string,
    content: string,
    metadata?: Record<string, unknown>,
  ): void;
  finalizeStreamingMessages?(sessionId: string): CoworkMessage[];
  deleteMessage?(sessionId: string, messageId: string): boolean;
  updateSession(
    sessionId: string,
    updates: {
      claudeSessionId?: string | null;
      status?: CoworkSessionStatus;
      modelOverride?: string | null;
      permissionPreset?: DshPermissionPreset | null;
      thinkingLevel?: ModelThinkingLevel | '';
      goal?: CoworkGoal | null;
    },
  ): void;
  getContinuityCapsule?(sessionId: string): CoworkContinuityCapsule | null;
  deleteContinuityCapsules?(sessionIds: string[]): void;
}

export interface DshModelSelection {
  provider: string;
  model: string;
  reasoningEffort?: string;
  modelPresetId?: string | null;
  contextWindow?: number;
  supportsImage?: boolean;
  isDshPluginModel?: boolean;
}

export type DshReadBrowserAnnotationAsset = (identity: {
  draftKey: string;
  batchId: string;
  annotationId: string;
  assetId: string;
}) => { dataUrl: string; byteSize?: number } | null | undefined;

export interface DshRuntimeAdapterDeps {
  subagentSessions?: Pick<DshSubagentSessions, 'observeCatalog' | 'observeNotice' | 'getOwningSessionId' | 'setTask'>
    & Partial<Pick<DshSubagentSessions, 'setDelegatedAgent' | 'getRemoteBinding'>>;
  sideChatManager?: Pick<
    DshSideChatManager,
    'resolveSideChatOwner' | 'handleWaterfall' | 'stopAll' | 'deleteSideChatsForParent'
  >;
  hostManager: Pick<
    DshHostManager,
    'start' | 'isReady' | 'getClient' | 'bindSessionContext' | 'deleteSessionFiles'
  > & Partial<Pick<DshHostManager, 'setPermissionPreset' | 'consumeApprovalCallContext' | 'hasLiveHost' | 'isStopping' | 'verifySessionServicesHealth'>>;
  store: DshCoworkStorePort;
  resolveModelSelection?: (
    sessionId: string,
    override?: string | null,
    thinkingLevelOverride?: string | null,
    persistPresetBinding?: boolean | (() => void),
    clearStoredModel?: boolean,
  ) => Promise<DshModelSelection | null> | DshModelSelection | null;
  resolveAllowedSkillIds?: (
    sessionId: string,
    agentId: string,
    optionSkillIds?: string[],
  ) => string[] | null;
  resolveAgentHostCapabilities?: (agentId: string) => DshProgressiveCapability[];
  onCapabilityUsed?: (event: { kind: CleanupCapabilityKind; itemId: string }) => void;
  waitForMcpConnections?: (signal: AbortSignal) => Promise<void>;
  resolveDefaultPermissionPreset?: () => DshPermissionPreset;
  onPermissionPresetChanged?: (
    preset: DshPermissionPreset,
    coworkSessionId?: string,
  ) => Promise<void> | void;
  readBrowserAnnotationAsset?: DshReadBrowserAnnotationAsset;
  attachmentStageService?: CoworkAttachmentStageService;
  hasScheduledTask?: (taskId: string, coworkSessionId: string) => boolean;
}

export {
  GoalCommandKind as DshGoalCommandKind,
  DshGoalOperation,
  type TranslatedGoalCommand as TranslatedDshGoalCommand,
  translateGoalCommandToDsh as translateLobsterGoalCommandToDsh,
};

interface ExtractedTurnEndError {
  message: string;
  code?: string;
}

export { formatDshTurnFailure };

const DSH_SETTLED_ACTIVE_TURN_GRACE_MS = 500;
const DSH_TERMINAL_TURN_STATUSES = new Set<string>([
  DshRemoteTurnStatus.Succeeded,
  DshRemoteTurnStatus.Failed,
  DshRemoteTurnStatus.Cancelled,
  DshRemoteTurnStatus.Interrupted,
]);
type DshTerminalTurnStatus =
  | typeof DshRemoteTurnStatus.Succeeded
  | typeof DshRemoteTurnStatus.Failed
  | typeof DshRemoteTurnStatus.Cancelled
  | typeof DshRemoteTurnStatus.Interrupted;
const isDshTerminalTurnStatus = (status: unknown): status is DshTerminalTurnStatus =>
  typeof status === 'string' && DSH_TERMINAL_TURN_STATUSES.has(status);

interface PendingSettledRelease {
  checks: Array<() => void>;
  removeDesktopStop: boolean;
  emitRunTermination: boolean;
  promise: Promise<boolean>;
}

interface ActiveTurnState {
  checkAccess?: () => void;
  privateSettingsCalls: Set<string>;
  assertDelegate?: (targetAgentId: string, callerAgentId?: string) => void;
  subagentIdsByName: Map<string, string>;
  subagentTasksByCall: Map<string, string>;
  pendingSubagentResults: Set<string>;
  coworkSessionId: string;
  dshSessionId: string;
  requestId?: string;
  userMessageId?: string;
  traceId: string;
  abortController: AbortController;
  confirmationMode: 'modal' | 'text';
  autoApprove: boolean;
  startedAt: number;
  currentThinkingMessageId: string | null;
  currentThinkingText: string;
  attemptThinkingMessageId: string | null;
  reusableThinkingMessageId: string | null;
  lastFinalizedThinkingMessageId: string | null;
  lastFinalizedThinkingText: string;
  currentAssistantMessageId: string | null;
  currentAssistantText: string;
  attemptAssistantMessageId: string | null;
  reusableAssistantMessageId: string | null;
  lastFinalizedAssistantMessageId: string | null;
  lastFinalizedAssistantText: string;
  steers: DshTurnSteers;
  lastCommittedAssistantSeq: number | null;
  lastReplyFromPlanDeepSeek?: boolean;
  followInterrupted?: boolean;
  replyInterrupted?: boolean;
  detachedForHostStop?: boolean;
  admission?: Promise<{ accepted: boolean }>;
  hasSubmissionEvidence?: boolean;
  notDispatched?: () => void;
  toolCallMessageIds: Map<string, string>;
  currentDshTurnNumber: number | null;
  cancelledDshTurnNumber: number | null;
  goalArmed: boolean;
  waitingForNextGoalRound: boolean;
  disarmedBetweenRounds: boolean;
  currentGoal: CoworkGoal | null;
  turnCompleted: boolean;
  turnError: string | null;
  turnErrorCode: string | null;
  provider?: string;
  model?: string;
  modelReconnect?: ModelReconnectState;
  modelRequestStartedAt?: number;
  autoCompactionOutcome: TurnAutoCompactionOutcome;
  skippedToolReplacements: number;
  autoCompactionError: string | null;
  /** Earliest durable seq where this turn's prompt entered DSH (`agent/inbox/spliced`). */
  inboxSplicedSeq: number | null;
  /** Whether this turn's spliced `next-turn` inbox entry has not yet been claimed/removed by DSH. */
  inboxItemPending: boolean;
  /** Current zero-based queue slot of this turn's pending `next-turn` inbox entry, if still pending. */
  inboxItemIndex: number | null;
  /** Durable seq of `turn/start` for this active turn (used to roll back rejected oversized turns). */
  turnStartSeq: number | null;
  /** First durable seq of a user-authored `user/message` appended into DSH during this turn. */
  committedUserMessageSeq: number | null;
  /** Whether this turn produced any committed assistant reply or tool call. */
  producedTurnProgress: boolean;
  turnAborted: boolean;
  /** Ignore a trailing aborted `turn/end` leaked from a just-cancelled previous turn. */
  ignoreStaleAbortedTurnEnd: boolean;
  /** Set while this turn is paused on an approval or user-questions waterfall until resumption clears waiting state. */
  awaitingInteractionResume?: boolean;
  /** Latest in-flight context usage refresh kicked off by assistant/message or compaction/end. */
  pendingContextUsageRefresh: Promise<void> | null;
  streamFinished: Promise<void>;
  resolveStreamFinished: () => void;
  releasingSettlement?: PendingSettledRelease;
}

interface CancelledTurnRecord {
  cancelledAt: number;
  dshSessionId: string;
  lastSeenTurnNumber: number | null;
}

const CANCEL_GRACE_WINDOW_MS = 30_000;
const CONTEXT_USAGE_LOOKUP_TIMEOUT_MS = 2_500;
const PROJECTION_CONTROL_RECONNECT_DELAY_MS = 2_000;
const CONTEXT_USAGE_PROJECTION_KEYS = new Set([
  'contextPressure',
  'contextBreakdown',
  'tokenUsage',
  'sessionStats',
  'tokenMeter',
  'modelSelection',
]);

function isContextUsageTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = 'name' in error ? (error as { name?: unknown }).name : undefined;
  if (name === 'TimeoutError' || name === 'AbortError') return true;
  const code = 'code' in error ? (error as { code?: unknown }).code : undefined;
  return code === 'ABORT_ERR' || code === 'gateway/cancelled';
}

interface PendingInteraction {
  localOnly: boolean;
  requestId: string;
  coworkSessionId: string;
  dshSessionId: string;
  kind: 'approval' | 'user-questions';
  request: PermissionRequest;
  resolve: (outcome: DshWaterfallOutcome) => void;
}

const LEGACY_BRIDGE_MAX_MESSAGES = 8;
const LEGACY_BRIDGE_MAX_CHARS = 6_000;
function cancelledInteraction(kind: PendingInteraction['kind']): DshWaterfallOutcome {
  return kind === 'approval'
    ? { kind: 'result', value: 'cancelled' }
    : { kind: 'rejected', error: { name: 'UserQuestionError', code: 'ASK_ABORTED', message: 'The question was cancelled.' } };
}

function userDismissedQuestion(): DshWaterfallOutcome {
  return {
    kind: 'rejected',
    error: { name: 'UserQuestionError', code: 'ASK_CANCELLED', message: 'User dismissed the question.' },
  };
}
const DSH_SUPPORTED_REASONING_EFFORTS = new Set([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

function parseContextWindowSelectionTokens(selection: string | null | undefined): number | null {
  if (typeof selection !== 'string') return null;
  const trimmed = selection.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(USER_CONTEXT_WINDOW_SELECTION_PREFIX)) {
    const rawTokens = trimmed.slice(trimmed.lastIndexOf(':') + 1);
    const parsed = Number(rawTokens);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function normalizeDshReasoningEffort(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return undefined;
  return DSH_SUPPORTED_REASONING_EFFORTS.has(normalized) ? normalized : undefined;
}

async function selectModelWithReasoningFallback(
  client: Pick<DshTypertClient, 'selectModel'>,
  params: { sessionId: string; provider: string; model: string; reasoningEffort?: string },
  checkAccess?: () => void,
): Promise<void> {
  const provider = canonicalizeDshProviderId(params.provider);
  const effort = normalizeDshReasoningEffort(params.reasoningEffort);
  try {
    checkAccess?.();
    await client.selectModel({
      sessionId: params.sessionId,
      provider,
      model: params.model,
      ...(effort ? { reasoningEffort: effort } : {}),
    });
  } catch (error) {
    if (!effort || isDshTransportError(error) || !/reasoning|effort/i.test(String(error))) throw error;
    // Retry without reasoningEffort when the target model does not declare
    // reasoning support or does not accept the requested effort level.
    console.warn(
      `[DshRuntimeAdapter] selectModel rejected reasoningEffort="${effort}" for ${provider}/${params.model}; retrying without reasoningEffort:`,
      error instanceof Error ? error.message : String(error),
    );
    checkAccess?.();
    await client.selectModel({
      sessionId: params.sessionId,
      provider,
      model: params.model,
    });
  }
}

/**
 * Determine whether a stored `claudeSessionId` already belongs to DSH (as
 * opposed to being empty or a legacy OpenClaw session key/id).
 */
export function isDshBackedSessionId(storedId: string | null | undefined): boolean {
  if (!storedId) return false;
  return storedId.startsWith(DSH_SESSION_ID_PREFIX) || storedId.startsWith('session-');
}

export function stripDshSessionPrefix(storedId: string): string {
  return storedId.startsWith(DSH_SESSION_ID_PREFIX)
    ? storedId.slice(DSH_SESSION_ID_PREFIX.length)
    : storedId;
}

export function formatStoredDshSessionId(dshSessionId: string): string {
  return dshSessionId.startsWith(DSH_SESSION_ID_PREFIX)
    ? dshSessionId
    : `${DSH_SESSION_ID_PREFIX}${dshSessionId}`;
}

function assistantEventPosition(dshSessionId: string, seq?: number): { dshSessionId?: string; seq?: number } {
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0
    ? { dshSessionId: formatStoredDshSessionId(dshSessionId), seq }
    : {};
}

const SKILL_TO_PROGRESSIVE_CAPABILITY: Readonly<Record<string, DshProgressiveCapability>> = {
  docx: DshProgressiveCapability.Word,
  xlsx: DshProgressiveCapability.Excel,
  pptx: DshProgressiveCapability.Ppt,
  'skin-creator': DshProgressiveCapability.SkinManage,
};

const SELECTED_TEXT_SOURCE_TO_CAPABILITY: Readonly<Record<string, DshProgressiveCapability>> = {
  [CoworkSelectedTextSource.ArtifactWord]: DshProgressiveCapability.Word,
  [CoworkSelectedTextSource.ArtifactSheet]: DshProgressiveCapability.Excel,
  [CoworkSelectedTextSource.ArtifactSlides]: DshProgressiveCapability.Ppt,
};

const OFFICE_EXTENSION_CAPABILITY_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  capability: DshProgressiveCapability;
}> = [
  { pattern: /\.docx\b/i, capability: DshProgressiveCapability.Word },
  { pattern: /\.xlsx\b/i, capability: DshProgressiveCapability.Excel },
  { pattern: /\.pptx\b/i, capability: DshProgressiveCapability.Ppt },
];

const OFFICE_CAPABILITY_TO_EDITOR = [
  { capability: DshProgressiveCapability.Word, editor: WORD_EDITOR },
  { capability: DshProgressiveCapability.Excel, editor: SHEET_EDITOR },
  { capability: DshProgressiveCapability.Ppt, editor: SLIDES_EDITOR },
] as const;

function collectOfficeCapabilitiesFromText(
  text: string | undefined,
  target: Set<DshProgressiveCapability>,
): void {
  if (typeof text !== 'string' || text.length === 0) return;
  for (const { pattern, capability } of OFFICE_EXTENSION_CAPABILITY_PATTERNS) {
    if (pattern.test(text)) {
      target.add(capability);
    }
  }
}

/**
 * Determine which built-in progressive MCP capability groups should be
 * pre-unlocked for this turn based on explicit user-selected skills,
 * attached browser annotations, selected text excerpts, or Office file
 * references in the prompt/attachments/legacy bridge.
 */
export function resolveUnlockedCapabilitiesForTurn(params: {
  messageSkillIds?: string[];
  browserAnnotations?: CoworkStartOptions['browserAnnotations'];
  selectedTextSnippets?: CoworkStartOptions['selectedTextSnippets'];
  prompt?: string;
  localMediaAttachments?: CoworkStartOptions['localMediaAttachments'];
  lazyBridgePrefix?: string;
  agentHostCapabilities?: readonly DshProgressiveCapability[];
  mediaInstruction?: string;
  systemPrompt?: string;
}): DshProgressiveCapability[] {
  const unlocked = new Set<DshProgressiveCapability>();
  if (Array.isArray(params.agentHostCapabilities)) {
    for (const cap of params.agentHostCapabilities) {
      unlocked.add(cap);
    }
  }
  if (typeof params.mediaInstruction === 'string' && params.mediaInstruction.includes(SkinToolName.Manage)) {
    unlocked.add(DshProgressiveCapability.SkinManage);
  }
  if (typeof params.systemPrompt === 'string' && params.systemPrompt.includes(DSH_HTML_RENDER_TOOL)) {
    unlocked.add(DshProgressiveCapability.HtmlRender);
  }
  if (Array.isArray(params.messageSkillIds)) {
    for (const rawId of params.messageSkillIds) {
      if (typeof rawId !== 'string') continue;
      const cap = SKILL_TO_PROGRESSIVE_CAPABILITY[rawId.trim().toLowerCase()];
      if (cap) unlocked.add(cap);
    }
  }
  if (Array.isArray(params.browserAnnotations) && params.browserAnnotations.length > 0) {
    unlocked.add(DshProgressiveCapability.Browser);
  }
  if (Array.isArray(params.selectedTextSnippets)) {
    for (const snippet of params.selectedTextSnippets) {
      if (!snippet || typeof snippet !== 'object') continue;
      const sourceType = snippet.sourceType ?? snippet.sourceMessageType;
      if (typeof sourceType === 'string') {
        const cap = SELECTED_TEXT_SOURCE_TO_CAPABILITY[sourceType];
        if (cap) unlocked.add(cap);
      }
      collectOfficeCapabilitiesFromText(snippet.sourcePath, unlocked);
      collectOfficeCapabilitiesFromText(snippet.sourceTitle, unlocked);
    }
  }
  collectOfficeCapabilitiesFromText(params.prompt, unlocked);
  collectOfficeCapabilitiesFromText(params.lazyBridgePrefix, unlocked);
  if (Array.isArray(params.localMediaAttachments)) {
    for (const att of params.localMediaAttachments) {
      if (!att || typeof att !== 'object') continue;
      collectOfficeCapabilitiesFromText(att.localPath, unlocked);
      collectOfficeCapabilitiesFromText(att.name, unlocked);
    }
  }
  return [...unlocked];
}

/**
 * Build concise in-place Office editing guidance from `buildOfficeAgentPrompt`
 * scoped to the Office capability groups unlocked for this session.
 */
export function resolveOfficeAgentPromptForTurn(
  unlockedCapabilities: Iterable<DshProgressiveCapability>,
): string {
  const unlockedSet = new Set(unlockedCapabilities);
  const editors = OFFICE_CAPABILITY_TO_EDITOR
    .filter(({ capability }) => unlockedSet.has(capability))
    .map(({ editor }) => editor);
  if (editors.length === 0) return '';
  return buildOfficeAgentPrompt(editors);
}

function resolveLocalTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz.trim().length > 0 ? tz.trim() : undefined;
  } catch {
    return undefined;
  }
}





function normalizeBridgeToolName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[_-]/g, '') : '';
}

function extractLatestLegacyPlanSummary(messages: CoworkMessage[] | undefined): string {
  if (!messages || messages.length === 0) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.type !== 'tool_use') continue;
    const normalizedName = normalizeBridgeToolName(msg.metadata?.toolName ?? msg.content);
    if (normalizedName !== 'todowrite' && normalizedName !== 'updateplan' && normalizedName !== 'progresscard') {
      continue;
    }
    const input = msg.metadata?.toolInput;
    if (!input || typeof input !== 'object' || Array.isArray(input)) continue;
    const rec = input as Record<string, unknown>;
    const rawItems = normalizedName === 'todowrite'
      ? (Array.isArray(rec.todos) ? rec.todos : [])
      : (Array.isArray(rec.plan) ? rec.plan : []);
    const lines: string[] = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const text = (
        (typeof entry.content === 'string' && entry.content.trim())
        || (typeof entry.step === 'string' && entry.step.trim())
        || (typeof entry.title === 'string' && entry.title.trim())
        || (typeof entry.activeForm === 'string' && entry.activeForm.trim())
        || ''
      );
      if (!text) continue;
      const status = typeof entry.status === 'string' && entry.status.trim()
        ? entry.status.trim()
        : 'pending';
      lines.push(`- [${status}] ${text}`);
    }
    const note = (
      (typeof rec.markdown === 'string' && rec.markdown.trim())
      || (typeof rec.explanation === 'string' && rec.explanation.trim())
      || ''
    );
    if (lines.length === 0 && !note) return '';
    return [
      '[历史任务清单/计划]',
      ...(note ? [note.slice(0, 800)] : []),
      ...lines.slice(0, 20),
    ].join('\n');
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.type !== 'assistant' || msg.metadata?.isThinking === true) continue;
    const match = /<proposed_plan>([\s\S]*?)<\/proposed_plan>/i.exec(msg.content);
    const planText = match?.[1]?.trim();
    if (planText) {
      return `[历史拟定方案]\n${planText.slice(0, 1_200)}`;
    }
  }
  return '';
}

const LEGACY_BRIDGE_OPEN_TAG = '<previous_conversation_context>\n';
const LEGACY_BRIDGE_CLOSE_TAG = '\n</previous_conversation_context>';
const LEGACY_BRIDGE_IMAGES_HEADER = '[历史消息中的图片] 用户询问图片内容时，请使用 read_image 读取对应文件。\n';
const LEGACY_BRIDGE_TURNS_HEADER = '[历史会话近期对话]\n';
const LEGACY_BRIDGE_MAX_GOAL_CHARS_SHARED = 600;
const LEGACY_BRIDGE_MAX_PLAN_CHARS_SHARED = 1_000;
const LEGACY_BRIDGE_MAX_IMAGES_CHARS_SHARED = 1_200;
const LEGACY_BRIDGE_CAPSULE_BUDGET_RATIO = 0.45;

function fitNewestLinesToBudget(
  header: string,
  entries: string[],
  separator: string,
  maxChars: number,
): string {
  if (entries.length === 0 || maxChars <= header.length) return '';
  const bodyBudget = maxChars - header.length;
  const kept: string[] = [];
  let used = 0;

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    const addition = kept.length === 0 ? entry.length : entry.length + separator.length;
    if (used + addition <= bodyBudget) {
      kept.unshift(entry);
      used += addition;
      continue;
    }
    if (kept.length === 0 && bodyBudget > 0) {
      const truncated = entry.slice(0, bodyBudget).trimEnd();
      if (truncated) kept.unshift(truncated);
    }
    break;
  }

  return kept.length > 0 ? `${header}${kept.join(separator)}` : '';
}

function truncateBridgeText(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars).trimEnd();
}

export function sliceMessagesAfterLastReset(
  messages: readonly CoworkMessage[] | undefined,
): { hasResetBoundary: boolean; messages: CoworkMessage[] } {
  if (!messages || messages.length === 0) {
    return { hasResetBoundary: false, messages: [] };
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg.type === 'system' && msg.metadata?.kind === CoworkSystemMessageKind.SessionReset) {
      return { hasResetBoundary: true, messages: messages.slice(i + 1) };
    }
  }
  return { hasResetBoundary: false, messages: [...messages] };
}

/**
 * Build a compact one-time context bridge prefix when resuming a historical
 * OpenClaw session inside DSH for the first time ("Lazy Context Bridge").
 *
 * Reserves budget for legacy goal/plan, history images, continuity capsule,
 * and the most recent turns so oversized history drops older turns or excess
 * capsule tail instead of slicing off the newest messages from the end.
 */
export function buildLazyContextBridgePrefix(
  capsule: CoworkContinuityCapsule | null,
  messages: CoworkMessage[] | undefined,
  goal?: CoworkGoal | null,
): string {
  const maxBodyChars = LEGACY_BRIDGE_MAX_CHARS
    - LEGACY_BRIDGE_OPEN_TAG.length
    - LEGACY_BRIDGE_CLOSE_TAG.length;

  const goalSection = goal && typeof goal.objective === 'string' && goal.objective.trim().length > 0
    ? [
        '[历史会话目标]',
        `状态: ${goal.status}`,
        `目标: ${goal.objective.trim()}`,
        ...(goal.lastStatusNote?.trim() ? [`备注: ${goal.lastStatusNote.trim()}`] : []),
      ].join('\n')
    : '';

  const planSection = extractLatestLegacyPlanSummary(messages);

  const imageLines = (messages ?? [])
    .filter((message) => message.type === 'user')
    .flatMap((message) => message.metadata?.historyImageReferences ?? [])
    .slice(-LEGACY_BRIDGE_MAX_MESSAGES)
    .map((image) => JSON.stringify(image));

  const capsuleText = capsule ? formatCoworkContinuityCapsuleBridge(capsule).trim() : '';

  const turnEntries = (messages ?? [])
    .filter((m) => (
      (m.type === 'user' || m.type === 'assistant')
      && m.metadata?.isThinking !== true
      && m.content.trim().length > 0
    ))
    .slice(-LEGACY_BRIDGE_MAX_MESSAGES)
    .map((m) => `${m.type === 'user' ? '用户' : '助手'}: ${m.content.trim().slice(0, 800)}`);

  const fullImagesSection = imageLines.length > 0
    ? `${LEGACY_BRIDGE_IMAGES_HEADER}${imageLines.join('\n')}`
    : '';
  const fullTurnsSection = turnEntries.length > 0
    ? `${LEGACY_BRIDGE_TURNS_HEADER}${turnEntries.join('\n\n')}`
    : '';

  const rawParts = [
    goalSection,
    planSection,
    fullImagesSection,
    capsuleText,
    fullTurnsSection,
  ].filter(Boolean);
  if (rawParts.length === 0) return '';

  const fullBody = rawParts.join('\n\n');
  if (fullBody.length <= maxBodyChars) {
    return `${LEGACY_BRIDGE_OPEN_TAG}${fullBody}${LEGACY_BRIDGE_CLOSE_TAG}`;
  }

  const hasGoal = goalSection.length > 0;
  const hasPlan = planSection.length > 0;
  const hasImages = imageLines.length > 0;
  const hasCapsule = capsuleText.length > 0;
  const hasTurns = turnEntries.length > 0;
  const sectionCount = Number(hasGoal)
    + Number(hasPlan)
    + Number(hasImages)
    + Number(hasCapsule)
    + Number(hasTurns);
  const separatorChars = Math.max(0, sectionCount - 1) * 2;
  let remaining = Math.max(0, maxBodyChars - separatorChars);

  let fittedGoal = '';
  if (hasGoal) {
    const goalCap = hasPlan || hasImages || hasCapsule || hasTurns
      ? Math.min(goalSection.length, LEGACY_BRIDGE_MAX_GOAL_CHARS_SHARED, remaining)
      : remaining;
    fittedGoal = truncateBridgeText(goalSection, goalCap);
    remaining = Math.max(0, remaining - fittedGoal.length);
  }

  let fittedPlan = '';
  if (hasPlan) {
    const planCap = hasImages || hasCapsule || hasTurns
      ? Math.min(planSection.length, LEGACY_BRIDGE_MAX_PLAN_CHARS_SHARED, remaining)
      : remaining;
    fittedPlan = truncateBridgeText(planSection, planCap);
    remaining = Math.max(0, remaining - fittedPlan.length);
  }

  let imagesSection = '';
  if (hasImages) {
    const imagesCap = hasCapsule || hasTurns
      ? Math.min(fullImagesSection.length, LEGACY_BRIDGE_MAX_IMAGES_CHARS_SHARED, remaining)
      : remaining;
    imagesSection = fitNewestLinesToBudget(LEGACY_BRIDGE_IMAGES_HEADER, imageLines, '\n', imagesCap);
    remaining = Math.max(0, remaining - imagesSection.length);
  }

  let fittedCapsule = '';
  let fittedTurns = '';
  if (hasCapsule && hasTurns) {
    const targetCapsuleBudget = Math.floor(remaining * LEGACY_BRIDGE_CAPSULE_BUDGET_RATIO);
    const targetTurnsBudget = remaining - targetCapsuleBudget;
    let capsuleBudget: number;
    if (capsuleText.length <= targetCapsuleBudget) {
      capsuleBudget = capsuleText.length;
    } else if (fullTurnsSection.length <= targetTurnsBudget) {
      capsuleBudget = remaining - fullTurnsSection.length;
    } else {
      capsuleBudget = targetCapsuleBudget;
    }
    fittedCapsule = truncateBridgeText(capsuleText, capsuleBudget);
    const actualTurnsBudget = remaining - fittedCapsule.length;
    fittedTurns = fitNewestLinesToBudget(LEGACY_BRIDGE_TURNS_HEADER, turnEntries, '\n\n', actualTurnsBudget);
    if (fittedCapsule.length < capsuleText.length) {
      const reclaimedCapsuleBudget = remaining - fittedTurns.length;
      if (reclaimedCapsuleBudget > fittedCapsule.length) {
        fittedCapsule = truncateBridgeText(capsuleText, reclaimedCapsuleBudget);
      }
    }
  } else if (hasCapsule) {
    fittedCapsule = truncateBridgeText(capsuleText, remaining);
  } else if (hasTurns) {
    fittedTurns = fitNewestLinesToBudget(LEGACY_BRIDGE_TURNS_HEADER, turnEntries, '\n\n', remaining);
  }

  const finalParts = [fittedGoal, fittedPlan, imagesSection, fittedCapsule, fittedTurns].filter(Boolean);
  if (finalParts.length === 0) return '';
  return `${LEGACY_BRIDGE_OPEN_TAG}${finalParts.join('\n\n')}${LEGACY_BRIDGE_CLOSE_TAG}`;
}

export class DshRuntimeAdapter extends EventEmitter implements CoworkRuntime {
  private readonly subagentSessions?: DshRuntimeAdapterDeps['subagentSessions'];
  private readonly sideChatManager?: DshRuntimeAdapterDeps['sideChatManager'];
  private readonly hostManager: DshRuntimeAdapterDeps['hostManager'];
  private readonly store: DshCoworkStorePort;
  private readonly resolveModelSelection?: DshRuntimeAdapterDeps['resolveModelSelection'];
  private readonly resolveAllowedSkillIds?: DshRuntimeAdapterDeps['resolveAllowedSkillIds'];
  private readonly resolveAgentHostCapabilities?: DshRuntimeAdapterDeps['resolveAgentHostCapabilities'];
  private readonly onCapabilityUsed?: DshRuntimeAdapterDeps['onCapabilityUsed'];
  private readonly waitForMcpConnections?: DshRuntimeAdapterDeps['waitForMcpConnections'];
  private readonly resolveDefaultPermissionPreset?: DshRuntimeAdapterDeps['resolveDefaultPermissionPreset'];
  private readonly onPermissionPresetChanged?: DshRuntimeAdapterDeps['onPermissionPresetChanged'];
  private readonly readBrowserAnnotationAsset?: DshReadBrowserAnnotationAsset;
  private readonly attachmentStageService?: CoworkAttachmentStageService;
  private readonly hasScheduledTask?: DshRuntimeAdapterDeps['hasScheduledTask'];
  private readonly messageEditing?: DshMessageEditCoordinator;
  private readonly streamUpdateThrottler: DshStreamUpdateThrottler<{
    sessionId: string;
    messageId: string;
    content: string;
    metadata: Record<string, unknown>;
  }>;

  private readonly activeTurns = new Map<string, ActiveTurnState>();
  private readonly settlingTurns = new Map<string, ActiveTurnState>();
  private readonly startingTurns = new Map<string, { controller: AbortController; since: number; messageId?: string; notDispatched?: () => void }>();
  private readonly pendingCancels = new Map<string, Promise<void>>();
  private readonly lastCancelledTurnBySession = new Map<string, CancelledTurnRecord>();
  private readonly dshToCoworkSession = new Map<string, string>();
  private readonly internalDshSessionIds = new Set<string>();
  private readonly pendingInteractions = new Map<string, PendingInteraction>();
  private readonly btwAbortControllers = new Map<string, AbortController>();
  private externalSessionSync: DshExternalSessionSync | null = null;
  private readonly sessionAllowedScopes = new Map<string, Set<string>>();
  private readonly permissionUpdates = new DshSessionPermissionUpdate(() => this.store);
  private readonly boundActiveRunIds = new Map<string, string>();
  private readonly sessionPermissionPresets = new Map<string, DshPermissionPreset>();
  private readonly sessionUnlockedCapabilities = new Map<string, Set<DshProgressiveCapability>>();
  private readonly sessionThinkingLevels = new Map<string, string>();
  private receiptCapable: boolean | undefined;
  private turnEvidenceCapable: boolean | undefined;
  private capabilityProbe?: Promise<boolean>;
  private capabilityRetry?: ReturnType<typeof setTimeout>;
  private decisions?: DshRemoteInteractions;
  private dualConfiguration: RemoteInteractionConfiguration = { enabled: false, projectionSupported: false, questionsEnabled: false };
  private readonly remoteEvidence = new DshRemoteTurnEvidence(
    () => this.store, () => this.hostManager.isReady() || this.hostManager.hasLiveHost?.() ? this.hostManager.getClient() : null,
    (id, nativeId, requestId, events) => {
      if (this.activeTurns.has(id)) throw new Error('DSH session already has a live observer');
      applyDshTranscriptPage(this.store, id, formatStoredDshSessionId(nativeId), requestId, events, (message, replaced) => {
        this.store.remote?.afterCommit(() => {
          if (replaced) {
            const settling = this.settlingTurns.get(id);
            if (settling && settling.currentAssistantMessageId === message.id) {
              settling.currentAssistantMessageId = null;
              settling.currentAssistantText = '';
            }
            this.emit('messageUpdate', id, message.id, message.content, message.metadata);
          } else {
            this.emit('message', id, message);
          }
        });
      });
    },
  );
  private readonly desktopStops = new DshDesktopStop({
    store: () => this.store.remote, owner: () => this.store.remoteCreationOwner?.() ?? null,
    runSessionTransaction: operation => this.store.runSessionTransaction(operation),
    client: () => this.hostManager.isReady() || this.hostManager.hasLiveHost?.() ? this.hostManager.getClient() : null,
    route: () => this.store.desktopStopRoute?.() ?? '',
    evidence: this.remoteEvidence,
    activeTurn: id => this.activeTurns.get(id),
    beforeOfflineSettle: async (id, requestId, check) => {
      if (this.activeTurns.has(id) || this.settlingTurns.has(id)) return;
      if (!this.remoteEvidence.binding(id, requestId)) return;
      let authorityChanged = false;
      const guardedCheck = () => {
        try {
          check();
        } catch (error) {
          authorityChanged = true;
          throw error;
        }
      };
      try {
        await this.remoteEvidence.query(id, requestId, guardedCheck, false);
      } catch (replayError) {
        if (authorityChanged) throw replayError;
        const transient = isDshTransportError(replayError)
          || (replayError instanceof Error && (
            replayError.name === 'AbortError'
            || replayError.name === 'TimeoutError'
            || /^http\/5\d\d$/u.test(String((replayError as { code?: unknown }).code ?? ''))
          ));
        if (transient) throw replayError;
        console.warn(`[DshRuntime] Proceeding with desktop stop settlement after non-transient replay error for session ${id}:`, replayError);
      }
    },
    settle: (id, requestId, status) => {
      const local = status === DshRemoteTurnStatus.Succeeded ? 'completed' : status === DshRemoteTurnStatus.Failed ? 'error' : 'idle';
      const turn = this.activeTurns.get(id);
      if (turn && turn.requestId !== requestId) throw new Error('A successor is active');
      this.store.remote!.updateRun(id, status);
      // A natural completion can beat the stop. The original stream must still
      // commit its remaining content and usage before the UI releases the turn.
      // Schedule a bounded fallback release in case the local follow stream is
      // orphaned (e.g. waiting on a subagent notice that will never arrive).
      if (turn && local !== 'idle') {
        this.store.remote!.afterCommit(() => {
          this.emit('runTermination', id, requestId, status);
          void this.releaseSettledActiveTurn(turn, status, {
            beforeCommit: () => turn.checkAccess?.(),
          }).catch((): void => undefined);
        });
        return;
      }
      const finalizedOrphans = !turn ? (this.store.finalizeStreamingMessages?.(id) ?? []) : [];
      if (turn || this.store.getSession(id, 0)?.status !== local) this.store.updateSession(id, { status: local });
      this.store.remote!.afterCommit(() => {
        if (turn && this.activeTurns.get(id) === turn) {
          this.activeTurns.delete(id);
          turn.disarmedBetweenRounds = false;
          turn.abortController.abort();
          turn.resolveStreamFinished();
          this.finalizeActiveThinkingMessage(turn);
          this.finalizeActiveAssistantMessage(turn);
          this.discardReusableMessages(turn);
          this.streamUpdateThrottler.clearSession(id);
          this.cancelPendingInteractionsForSession(id);
          this.decisions?.closeTurn(id, requestId);
          if (local === 'idle') this.emit('sessionStopped', id, { runIds: [turn.dshSessionId], startedAt: turn.startedAt,
            userMessageId: turn.userMessageId, traceId: turn.traceId });
        } else {
          for (const msg of finalizedOrphans) {
            this.emit('messageUpdate', id, msg.id, msg.content, msg.metadata);
          }
        }
        this.emit('sessionStatus', id, local);
        this.emit('runTermination', id, requestId, status);
      });
    },
  });
  private readonly sessionContextWindows = new Map<string, string | null>();
  private readonly sessionResolvedContextTokens = new Map<string, number>();
  private readonly sessionBoundModels = new Map<string, string>();
  private readonly liveProjectionsByDshSession = new Map<string, Record<string, unknown>>();
  private readonly liveDshSessionIds = new Set<string>();
  private readonly knownPlanStates = new Map<string, CoworkPlanState>();
  private readonly knownGoalStates = new Map<string, CoworkGoal | null>();
  private controlStreamAbort: AbortController | null = null;
  private controlStreamClient: DshTypertClient | null = null;
  private controlStreamRunning = false;
  private controlReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private wiredClient: DshTypertClient | null = null;
  private unwireClientHandlers: Array<() => void> = [];

  constructor(deps: DshRuntimeAdapterDeps) {
    super();
    this.subagentSessions = deps.subagentSessions;
    this.sideChatManager = deps.sideChatManager;
    this.hostManager = deps.hostManager;
    this.store = deps.store;
    this.resolveModelSelection = deps.resolveModelSelection;
    this.resolveAllowedSkillIds = deps.resolveAllowedSkillIds;
    this.resolveAgentHostCapabilities = deps.resolveAgentHostCapabilities;
    this.onCapabilityUsed = deps.onCapabilityUsed;
    this.waitForMcpConnections = deps.waitForMcpConnections;
    this.resolveDefaultPermissionPreset = deps.resolveDefaultPermissionPreset;
    this.onPermissionPresetChanged = deps.onPermissionPresetChanged;
    this.readBrowserAnnotationAsset = deps.readBrowserAnnotationAsset;
    this.attachmentStageService = deps.attachmentStageService;
    this.hasScheduledTask = deps.hasScheduledTask;
    this.streamUpdateThrottler = new DshStreamUpdateThrottler({
      onPersist: ({ sessionId, messageId, content, metadata }) => {
        this.store.updateMessageContent(sessionId, messageId, content, metadata);
      },
      onEmit: ({ sessionId, messageId, content, metadata }) => {
        this.emit('messageUpdate', sessionId, messageId, content, metadata);
      },
    });
    if (deps.store.messageEdits && deps.store.messageVersions) {
      this.messageEditing = new DshMessageEditCoordinator({
        edits: deps.store.messageEdits,
        versions: deps.store.messageVersions,
        getSession: id => this.store.getSession(id, 0),
        latestUser: id => this.store.getLatestUserMessage?.(id) ?? null,
        isRunning: id => this.isSessionActive(id) || this.startingTurns.has(id) || this.pendingCancels.has(id),
        fork: async (id, atSeq) => (await this.forkDshSession(id, atSeq)).storedSessionId,
        send: (id, prompt, options) => this.continueSession(id, prompt, options),
        bindingChanged: id => this.refreshMessageVersionBinding(id),
        beginPendingBinding: sourceDshSessionId => (
          this.externalSessionSync?.beginPendingBinding(sourceDshSessionId) ?? (() => undefined)
        ),
        discardFork: (sessionId, forkedSessionId) => (
          this.discardRetiredForkDshSession(sessionId, forkedSessionId)
        ),
      });
    }
  }

  private getExplicitPermissionPreset(coworkSessionId?: string): DshPermissionPreset | null {
    if (!coworkSessionId) return null;
    const cached = this.sessionPermissionPresets.get(coworkSessionId);
    if (cached) return cached;
    const persisted = parseDshPermissionPreset(this.store.getSession(coworkSessionId, 0)?.permissionPreset);
    if (persisted) {
      this.sessionPermissionPresets.set(coworkSessionId, persisted);
      return persisted;
    }
    return null;
  }

  getEffectivePermissionPreset(coworkSessionId?: string): DshPermissionPreset {
    const explicit = this.getExplicitPermissionPreset(coworkSessionId);
    if (explicit) return explicit;
    return this.resolveDefaultPermissionPreset?.() ?? DEFAULT_DSH_PERMISSION_PRESET;
  }

  async setSessionPermissionPreset(
    preset: DshPermissionPreset,
    coworkSessionId?: string,
    checkAccess?: () => void,
    remoteOnly = false,
  ): Promise<void> {
    if (remoteOnly && (!coworkSessionId || !checkAccess)) throw new Error(t('dshPermissionPending'));
    checkAccess?.();
    if (coworkSessionId) {
      const nativeId = this.resolveExistingDshSessionId(coworkSessionId);
      const commit = () => {
        this.store.updateSession(coworkSessionId, { permissionPreset: preset });
      };
      if (!nativeId) {
        if (remoteOnly) throw new Error(t('dshPermissionPending'));
        commit();
        this.sessionPermissionPresets.set(coworkSessionId, preset);
        return;
      }
      const check = () => {
        checkAccess?.();
        this.store.remote?.assertActor(coworkSessionId, this.store.remoteCreationOwner?.() ?? null);
        if (this.resolveExistingDshSessionId(coworkSessionId) !== nativeId) throw new Error(t('dshPermissionPending'));
      };
      if (remoteOnly) {
        await this.permissionUpdates.applyRemote(coworkSessionId, nativeId, preset, async () =>
          await this.hostManager.setPermissionPreset?.(preset, nativeId, check, true) ?? {}, check, commit);
      } else {
        await this.permissionUpdates.apply(coworkSessionId, nativeId, preset, async () =>
          await this.hostManager.setPermissionPreset?.(preset, nativeId, check) ?? {}, check, commit);
      }
      this.sessionPermissionPresets.set(coworkSessionId, preset);
      return;
    }
    // Global default updates must NOT clear explicit per-session overrides.
    if (this.hostManager.setPermissionPreset) {
      await this.hostManager.setPermissionPreset(preset);
    }
  }

  private async bindTurnContext(coworkId: string, context: DshHostSessionContext, check?: () => void): Promise<void> {
    const desired = this.permissionUpdates.get(coworkId);
    if (desired && desired.nativeId !== context.sessionId) throw new Error(t('dshPermissionPending'));
    if (desired) Object.assign(context, { permissionPreset: desired.preset, permissionPresetExplicit: true });
    const session = this.store.getSession(coworkId, 0);
    context.desktopComputerUse = !!session && !session.imPlatform && !session.scheduledTaskId
      && (session.source ?? CoworkSessionSource.Desktop) === CoworkSessionSource.Desktop;
    if (session?.title && context.desktopComputerUse) {
      context.sessionTitle ??= { desktopTitle: dshSessionTitle(session.title) || t('coworkDefaultSessionTitle') };
    }
    if (context.activeRunId === undefined && this.store.remote) {
      const currentRun = this.store.remote.run(coworkId);
      const isTerminal = !currentRun
        || currentRun.status === 'succeeded'
        || currentRun.status === 'failed'
        || currentRun.status === 'cancelled'
        || currentRun.status === 'interrupted';
      if (!isTerminal && currentRun.runId) {
        context.activeRunId = currentRun.runId;
        this.boundActiveRunIds.set(coworkId, currentRun.runId);
      } else if (this.boundActiveRunIds.has(coworkId)) {
        context.activeRunId = null;
        this.boundActiveRunIds.delete(coworkId);
      }
    }
    const result = await this.hostManager.bindSessionContext(context);
    check?.();
    if (desired) {
      this.permissionUpdates.confirm(coworkId, desired, result, () => {
        this.store.updateSession(coworkId, { permissionPreset: desired.preset });
      });
      this.sessionPermissionPresets.set(coworkId, desired.preset);
    }
  }

  isToolAllowedInSession(params: {
    toolName: string;
    args: unknown;
    sessionId?: string;
    coworkSessionId?: string;
    scopeKey?: string;
  }): boolean {
    const coworkSessionId = params.coworkSessionId
      ?? (params.sessionId ? this.dshToCoworkSession.get(params.sessionId) : undefined);
    if (!coworkSessionId) return false;
    const allowed = this.sessionAllowedScopes.get(coworkSessionId);
    if (!allowed || allowed.size === 0) return false;
    const scopeKey = params.scopeKey ?? buildApprovalScopeKey(params.toolName, params.args);
    return allowed.has(scopeKey) || allowed.has('*');
  }

  override on<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.on(event, listener);
  }

  override off<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this {
    return super.off(event, listener);
  }

  async startSession(
    sessionId: string,
    prompt: string,
    options: CoworkStartOptions = {},
  ): Promise<void> {
    await withLocalGoalCommand(sessionId, prompt, () => this.runTurn(sessionId, prompt, {
      isContinue: false,
      imSessionTitle: options.imSessionTitle,
      imDeliveryInstruction: options.imDeliveryInstruction,
      retryContext: this.retryContext(options),
      remoteTurn: options.remoteTurn,
      beforeImDispatch: options.beforeImDispatch,
      localTurnEvidence: options.localTurnEvidence,
      checkAccount: options.checkAccount,
      requestId: options.requestId,
      skipInitialUserMessage: options.skipInitialUserMessage,
      userMessageContent: options.userMessageContent,
      skillIds: options.skillIds,
      messageSkillIds: options.messageSkillIds,
      selectedTextSnippets: options.selectedTextSnippets,
      browserAnnotations: options.browserAnnotations,
      systemPrompt: options.systemPrompt,
      collaborationMode: options.collaborationMode,
      skipTodoUpdates: options.skipTodoUpdates,
      confirmationMode: options.confirmationMode ?? 'modal',
      autoApprove: options.autoApprove,
      imageAttachments: options.imageAttachments,
      stagedAttachments: options.stagedAttachments,
      mediaInstruction: buildDshMediaTurnInstruction(options.mediaSelection, options.mediaReferences, options.workflowKind),
      bindMediaTurn: options.bindMediaTurn,
      mediaReferences: options.mediaReferences,
      localMediaAttachments: options.localMediaAttachments,
      agentId: options.agentId,
      workspaceRoot: options.workspaceRoot,
    }));
  }

  async continueSession(
    sessionId: string,
    prompt: string,
    options: CoworkContinueOptions = {},
  ): Promise<void> {
    await withLocalGoalCommand(sessionId, prompt, () => this.runTurn(sessionId, prompt, {
      isContinue: true,
      fileBaseline: options.fileBaseline,
      imSessionTitle: options.imSessionTitle,
      imDeliveryInstruction: options.imDeliveryInstruction,
      retryContext: this.retryContext(options),
      remoteTurn: options.remoteTurn,
      beforeImDispatch: options.beforeImDispatch,
      localTurnEvidence: options.localTurnEvidence,
      checkAccount: options.checkAccount,
      requestId: options.requestId,
      onAccepted: options.onAccepted,
      workbenchTurn: options.workbenchTurn,
      skipInitialUserMessage: options.skipInitialUserMessage,
      userMessageContent: options.userMessageContent,
      skillIds: options.skillIds,
      messageSkillIds: options.messageSkillIds,
      selectedTextSnippets: options.selectedTextSnippets,
      browserAnnotations: options.browserAnnotations,
      systemPrompt: options.systemPrompt,
      collaborationMode: options.collaborationMode,
      skipTodoUpdates: options.skipTodoUpdates,
      confirmationMode: 'modal',
      imageAttachments: options.imageAttachments,
      stagedAttachments: options.stagedAttachments,
      mediaInstruction: buildDshMediaTurnInstruction(options.mediaSelection, options.mediaReferences, options.workflowKind),
      bindMediaTurn: options.bindMediaTurn,
      mediaReferences: options.mediaReferences,
      localMediaAttachments: options.localMediaAttachments,
    }));
  }

  async editMessage(request: CoworkMessageEditRequest, options: CoworkContinueOptions): Promise<void> {
    if (!this.messageEditing) throw new Error('Message editing is unavailable.');
    await this.messageEditing.edit(request, options);
  }

  async recoverMessageEdit(sessionId: string, operationId: string): Promise<void> {
    if (!this.messageEditing) throw new Error('Message edit recovery is unavailable.');
    this.messageEditing.recover(sessionId, operationId);
  }

  async switchMessageVersion(request: CoworkMessageVersionSwitchRequest): Promise<string> {
    if (!this.messageEditing) throw new Error('Message versions are unavailable.');
    return this.messageEditing.switchVersion(request);
  }

  hasPendingMessageEdit(sessionId: string): boolean {
    return this.messageEditing?.pending(sessionId) ?? false;
  }

  bindContinuedDesktopSession(id: string, oldNative: string): void {
    this.remoteEvidence.stopObservation(id);
    this.externalSessionSync?.stopPassiveFollow(oldNative);
    this.liveProjectionsByDshSession.delete(oldNative);
    this.refreshMessageVersionBinding(id);
  }

  private refreshMessageVersionBinding(sessionId: string): void {
    for (const [nativeId, ownerId] of this.dshToCoworkSession) {
      if (ownerId === sessionId) this.dshToCoworkSession.delete(nativeId);
    }
    const nativeId = this.resolveExistingDshSessionId(sessionId);
    if (nativeId) {
      this.dshToCoworkSession.set(nativeId, sessionId);
      this.externalSessionSync?.recordLocalBinding(sessionId, nativeId);
    }
    this.sessionResolvedContextTokens.delete(sessionId);
  }

  setExternalSessionSync(sync: DshExternalSessionSync | null): void {
    this.externalSessionSync = sync;
    if (sync && this.wiredClient) {
      sync.attachClient(this.wiredClient);
    }
  }

  isLocallyActiveTurn(coworkSessionId: string): boolean {
    return this.activeTurns.has(coworkSessionId) || this.startingTurns.has(coworkSessionId);
  }

  isInternalDshSession(dshSessionId: string): boolean {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return false;
    return (
      this.internalDshSessionIds.has(sid)
      || Boolean(this.store.remote?.get(retiredDesktopSessionKey(sid)))
      || this.remoteEvidence.isRollbackSource(sid)
      || Boolean(this.sideChatManager?.resolveSideChatOwner(sid))
      || Boolean(this.subagentSessions?.getOwningSessionId(sid))
    );
  }

  registerDshSessionMapping(dshSessionId: string, coworkSessionId: string): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid || !coworkSessionId) return;
    this.dshToCoworkSession.set(sid, coworkSessionId);
  }

  private trackInternalDshSessionId(dshSessionId: string): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return;
    this.internalDshSessionIds.add(sid);
    while (this.internalDshSessionIds.size > 200) {
      const oldest = this.internalDshSessionIds.values().next().value;
      if (typeof oldest === 'string') this.internalDshSessionIds.delete(oldest);
      else break;
    }
  }

  private discardRetiredForkDshSession(coworkSessionId: string, dshSessionId: string): void {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid) return;
    this.trackInternalDshSessionId(sid);
    this.externalSessionSync?.excludeDshSession(
      sid,
      LocalDshExcludedReason.SessionDeleted,
      { coworkSessionId },
    );
    this.dshToCoworkSession.delete(sid);
    this.liveProjectionsByDshSession.delete(sid);
    void this.deleteRetiredDshSessionFiles(sid);
  }

  private async deleteRetiredDshSessionFiles(dshSessionId: string): Promise<void> {
    const sid = stripDshSessionPrefix(dshSessionId).trim();
    if (!sid || !isSafeDshSessionDirName(sid)) return;
    if (this.externalSessionSync?.isDshHistoryStillReferenced?.(sid)) return;
    try {
      const result = await this.hostManager.deleteSessionFiles(sid);
      if (!result || result.skipped !== true) {
        this.externalSessionSync?.markExcludedFileCleanupCompleted(sid);
      }
    } catch {
      // Excluded record remains pending cleanup and will retry on next connect.
    }
  }

  async submitSteer(
    sessionId: string,
    text: string,
    clientSteerId: string,
    dispatch?: CoworkSteerDispatch,
  ): Promise<CoworkSteerResponse> {
    const trimmed = text.trim();
    const content = dispatch?.content;
    if (!trimmed && !content?.imageAttachments?.length && !content?.stagedAttachments?.length
      && !content?.selectedTextSnippets?.length && !content?.browserAnnotations?.length) {
      throw new Error('Steer text cannot be empty');
    }
    const requestId = clientSteerId || randomUUID();
    const stopping = () => this.desktopStops.isPending(sessionId) || this.pendingCancels.has(sessionId);

    const fallbackToContinuation = async (): Promise<CoworkSteerResponse> => {
      if (dispatch?.activeOnly || stopping()) return noActiveSteer(clientSteerId, stopping());
      if (dispatch) {
        dispatch.checkAccess();
        await dispatch.submitContinuation();
        return { success: true, status: CoworkSteerStatus.Accepted, clientSteerId };
      }
      if (!this.store.getSession(sessionId)) {
        throw new Error(`No active DSH session found for ${sessionId}`);
      }
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const resolveOnce = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const rejectOnce = (error: unknown) => {
          if (settled) return;
          settled = true;
          reject(error);
        };
        void this.continueSession(sessionId, trimmed, {
          requestId,
          onAccepted: resolveOnce,
        }).then(resolveOnce, rejectOnce);
      });
      return {
        success: true,
        status: CoworkSteerStatus.Accepted,
        clientSteerId,
      };
    };

    const activeTurn = this.activeTurns.get(sessionId);
    if (!activeTurn) return fallbackToContinuation();
    const client = await this.ensureReadyClient();
    dispatch?.checkAccess();
    const isCurrent = () => this.activeTurns.get(sessionId) === activeTurn && !activeTurn.turnCompleted
      && !activeTurn.turnAborted && !activeTurn.abortController.signal.aborted
      && !stopping();
    const canSubmit = () => isCurrent() && !activeTurn.awaitingInteractionResume
      && !this.hasPendingInteractionForSession(sessionId);
    if (!canSubmit()) return noActiveSteer(clientSteerId, stopping());
    const dshSessionId = activeTurn.dshSessionId;
    const remote = this.store.remote;
    remote?.assertNoDeletionEffect(sessionId);
    if (remote?.activeDecisionRun(sessionId) && remote.get(`runCommand:${sessionId}`) !== null) throw new Error(t('coworkSessionCommandBusy'));
    assertAgentSettingsLocalWriteAllowed(this.store.getSession(sessionId, 0)?.agentId || 'main');

    const prepared = prepareBrowserAnnotationsForPrompt(
      sessionId, content?.browserAnnotations, content?.imageAttachments, this.readBrowserAnnotationAsset,
    );
    const prefix = [buildSelectedTextPromptSection(content?.selectedTextSnippets), prepared.browserAnnotationSection]
      .filter(Boolean).join('\n\n');
    const originalRun = this.store.remote?.run(sessionId)?.runId;
    const localSteerId = this.remoteEvidence.bindDesktopSteer(sessionId, dshSessionId, activeTurn.requestId, requestId);
    const effectiveSteerRequestId = localSteerId ?? requestId;
    this.externalSessionSync?.recordLocalRequestId(dshSessionId, effectiveSteerRequestId);
    // Keep DSH's active session context aligned with this steer requestId so
    // `lobster-model-bridge` never misclassifies a desktop steer as an external turn.
    await this.hostManager.bindSessionContext({
      sessionId: dshSessionId,
      requestId: effectiveSteerRequestId,
    }).catch((): void => undefined);
    return activeTurn.steers.submit({
      client,
      ready: () => this.ensureReadyClient(activeTurn.abortController.signal),
      sessionId: dshSessionId,
      requestId: effectiveSteerRequestId,
      clientSteerId,
      clientTimeZone: resolveLocalTimeZone(),
      content,
      parts: buildPromptContentParts(trimmed, prefix, prepared.imageAttachments),
      stageService: this.attachmentStageService,
      signal: activeTurn.abortController.signal,
      checkAccess: dispatch?.checkAccess,
      canSubmit,
      isCurrent,
      commit: metadata => {
        const live = this.activeTurns.get(sessionId);
        if ((live && live !== activeTurn) || originalRun !== this.store.remote?.run(sessionId)?.runId
          || activeTurn.turnError || activeTurn.turnAborted || activeTurn.abortController.signal.aborted || this.desktopStops.isPending(sessionId)) return '';
        if (live) this.flushTurnBuffersForSteer(live);
        const message = this.store.addMessage(sessionId, {
          type: 'user',
          content: trimmed,
          metadata: { ...metadata, steer: true, clientSteerId,
            ...(localSteerId ? { parentRequestId: activeTurn.requestId, nativeSteerId: localSteerId } : {}) },
        });
        this.emit('message', sessionId, message);
        return message.id;
      },
      followWake: async messageId => {
        if (this.activeTurns.has(sessionId) || this.desktopStops.isPending(sessionId)) return;
        if (!localSteerId || !activeTurn.requestId) {
          this.attachFollowWatcherForWokenTurn(client, sessionId, dshSessionId, messageId, effectiveSteerRequestId);
          return;
        }
        const parentId = activeTurn.requestId;
        const check = () => {
          dispatch?.checkAccess();
          if (this.activeTurns.has(sessionId) || this.remoteEvidence.binding(sessionId, parentId)?.remoteRunId !== originalRun) {
            throw new Error('Original DSH run changed');
          }
        };
        await this.remoteEvidence.reconcileDesktopSteer(sessionId, parentId, localSteerId, check,
          (id, snapshot) => this.restoreSessionObservation(sessionId, id, snapshot, check)).catch(() => {
          this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, sessionId, parentId);
        });
      },
    });
  }

  /**
   * Option B queue mutation: edit, remove, or promote a queued pending message.
   */
  async updateQueuedMessage(
    sessionId: string,
    itemId: string,
    action: DshSessionUpdateQueueParams['action'],
  ): Promise<{ accepted: boolean }> {
    const client = await this.ensureReadyClient();
    const dshSessionId = this.resolveExistingDshSessionId(sessionId);
    if (!dshSessionId) {
      throw new Error(`No DSH session found for ${sessionId}`);
    }
    return client.updateQueue({ sessionId: dshSessionId, itemId, action });
  }

  /**
   * Option B fork: create a new independent DSH session branched from `atSeq`
   * (or the latest completed turn when omitted).
   */
  async forkDshSession(
    sessionId: string,
    atSeq?: number,
    assertCurrent?: () => void,
  ): Promise<{ dshSessionId: string; storedSessionId: string; discard?: () => Promise<void> }> {
    const client = await this.ensureReadyClient();
    assertCurrent?.();
    const sourceDshId = this.resolveExistingDshSessionId(sessionId);
    if (!sourceDshId) {
      throw new Error(`Cannot fork session "${sessionId}" before it has a DSH session`);
    }
    const res = await client.forkSession({
      sessionId: sourceDshId,
      ...(atSeq !== undefined ? { atSeq } : {}),
    });
    if (!res.sessionId || res.sessionId === sourceDshId) throw new Error('DSH returned an invalid fork identity');
    const discard = async () => {
      this.trackInternalDshSessionId(res.sessionId);
      this.externalSessionSync?.excludeDshSession(res.sessionId, LocalDshExcludedReason.SessionDeleted);
      await client.callOps(DshOpsAction.DeleteSessionFiles, { sessionId: res.sessionId }, AbortSignal.timeout(4_000));
      this.externalSessionSync?.markExcludedFileCleanupCompleted(res.sessionId);
    };
    return {
      discard,
      dshSessionId: res.sessionId,
      storedSessionId: formatStoredDshSessionId(res.sessionId),
    };
  }

  async queryModelOperation(...[sessionId, operationId, proof, confirmNotReceived]: Parameters<NonNullable<CoworkRuntime['queryModelOperation']>>): ReturnType<NonNullable<CoworkRuntime['queryModelOperation']>> {
    if (!this.hostManager.isReady()) return false;
    const boundId = () => this.resolveExistingDshSessionId(sessionId)
      ?? pendingModelBinding(this.store.remote, sessionId, this.store.getSession(sessionId, 0)?.claudeSessionId).read();
    const nativeId = boundId();
    if (nativeId !== proof.nativeId) return false;
    const receipt = await this.hostManager.getClient().callOps(DshOpsAction.InspectModelOperation,
      { sessionId: nativeId, operationId, targetHash: proof.targetHash, confirmNotReceived }, AbortSignal.timeout(4_000));
    if (boundId() !== nativeId) return false;
    if (receipt.knownNotApplied === true) return RemoteInputOperationPhase.KnownNotApplied;
    if (receipt.matched === true && receipt.reasoningFallback === true) return { matched: true, reasoningFallback: true };
    return receipt.matched === true;
  }

  async patchRemoteSession(...[sessionId, patch, beforeDispatch, operationId, check, localWhenUnbound]:
    Parameters<NonNullable<CoworkRuntime['patchRemoteSession']>>): Promise<CoworkSessionPatchResult | void> {
    check();
    const session = this.store.getSession(sessionId, 0);
    if (!session) throw new Error('Missing Cowork session');
    const staged = pendingModelBinding(this.store.remote, sessionId, session.claudeSessionId);
    let nativeId = this.resolveExistingDshSessionId(sessionId) ?? staged.read();
    if (!nativeId && localWhenUnbound) {
      // No native session can accept a selection. The caller commits this future-turn default with its local fence.
      return { ...(patch.model !== undefined ? { modelOverride: patch.model?.trim() || '', resolvedModelRef: patch.model?.trim() || '' } : {}),
        ...(patch.thinkingLevel !== undefined ? { thinkingLevel: patch.thinkingLevel?.trim() || '' } : {}) };
    }
    if (!this.hostManager.isReady()) throw new Error('DSH session is unavailable for model selection.');
    const model = typeof patch.model === 'string' ? patch.model.trim() : '';
    const thinking = patch.thinkingLevel === undefined ? session.thinkingLevel : patch.thinkingLevel?.trim() || null;
    let selected: { provider: string; model: string; reasoningEffort?: string } | undefined;
    if (patch.model !== undefined || patch.thinkingLevel !== undefined) {
      const resolved = this.resolveModelSelection
        ? await this.resolveModelSelection(sessionId, patch.model === undefined ? session.modelOverride : model, thinking, false, patch.model !== undefined && !model)
        : parseProviderModelRef(model || session.modelOverride || '');
      if (!resolved) throw new Error('Could not resolve the requested model.');
      const effort = normalizeDshReasoningEffort(resolved.reasoningEffort ?? ((this.resolveModelSelection?.length ?? 0) >= 3 ? undefined : thinking));
      selected = { provider: canonicalizeDshProviderId(resolved.provider), model: resolved.model, ...(effort ? { reasoningEffort: effort } : {}) };
    }
    const client = this.hostManager.getClient();
    const health = await client.callOps(DshOpsAction.Health, undefined, AbortSignal.timeout(3_000));
    if (health.remoteModelReceiptVersion !== 1) throw new Error('Confirmed DSH model selection is unavailable.');
    check();
    if (!nativeId) {
      const save = staged.prepare();
      const created = await client.createSession({ cwd: session.cwd });
      check();
      if (this.store.getSession(sessionId, 0)?.claudeSessionId !== session.claudeSessionId) throw new Error('Original session history changed');
      save(created.sessionId);
      nativeId = created.sessionId;
    }
    const contextWindow = patch.contextWindow === undefined ? undefined : {
      selection: patch.contextWindow?.trim() || null, tokens: parseContextWindowSelectionTokens(patch.contextWindow),
    };
    const target = { ...(selected ? { selection: selected, allowReasoningFallback: patch.thinkingLevel === undefined } : {}), ...(contextWindow ? { contextWindow } : {}), coworkSessionId: sessionId };
    const targetHash = payloadHash({ target, patch });
    beforeDispatch({ nativeId, targetHash });
    const receipt = await client.callOps(DshOpsAction.ApplyModelOperation,
      { sessionId: nativeId, operationId, targetHash, ...target }, AbortSignal.timeout(8_000));
    if (receipt.matched !== true) throw new Error('DSH did not confirm the original model operation.');
    check();
    if (contextWindow) {
      this.sessionContextWindows.set(sessionId, contextWindow.selection);
      if (contextWindow.tokens === null) this.sessionResolvedContextTokens.delete(sessionId);
      else this.sessionResolvedContextTokens.set(sessionId, contextWindow.tokens);
    } else if (patch.model !== undefined) {
      this.sessionResolvedContextTokens.delete(sessionId);
    }
    const effectiveThinking = receipt.reasoningFallback === true ? null : thinking;
    if (effectiveThinking) this.sessionThinkingLevels.set(sessionId, effectiveThinking);
    else this.sessionThinkingLevels.delete(sessionId);
    return { ...(patch.model !== undefined ? { modelOverride: model } : {}), ...(selected ? { resolvedModelRef: `${selected.provider}/${selected.model}` } : {}), thinkingLevel: effectiveThinking ?? '' };
  }

  async patchSession(
    sessionId: string,
    patch: OpenClawSessionPatch,
  ): Promise<CoworkSessionPatchResult | void> {
    const modelStr = typeof patch.model === 'string' ? patch.model.trim() : '';
    const hasThinkingPatch = patch.thinkingLevel !== undefined;
    const thinkingPatchValue = typeof patch.thinkingLevel === 'string'
      ? patch.thinkingLevel.trim()
      : null;
    const thinking = thinkingPatchValue ?? '';
    const hasContextWindowPatch = patch.contextWindow !== undefined;
    const normalizedContextWindow = typeof patch.contextWindow === 'string' && patch.contextWindow.trim().length > 0
      ? patch.contextWindow.trim()
      : null;

    const sessionUpdates: Parameters<DshCoworkStorePort['updateSession']>[1] = {};
    if (modelStr) {
      sessionUpdates.modelOverride = modelStr;
    }
    if (hasThinkingPatch) {
      if (thinking) {
        this.sessionThinkingLevels.set(sessionId, thinking);
        const parsedThinking = parseModelThinkingLevel(thinking.toLowerCase());
        sessionUpdates.thinkingLevel = parsedThinking ?? '';
      } else {
        this.sessionThinkingLevels.delete(sessionId);
        sessionUpdates.thinkingLevel = '';
      }
    }
    if (Object.keys(sessionUpdates).length > 0) {
      this.store.updateSession(sessionId, sessionUpdates);
    }

    if (hasContextWindowPatch) {
      this.sessionContextWindows.set(sessionId, normalizedContextWindow);
      const parsedTokens = parseContextWindowSelectionTokens(normalizedContextWindow);
      if (parsedTokens !== null) {
        this.sessionResolvedContextTokens.set(sessionId, parsedTokens);
      } else {
        this.sessionResolvedContextTokens.delete(sessionId);
      }
    } else if (modelStr) {
      const parsedModel = parseProviderModelRef(modelStr);
      if (parsedModel) {
        const nextModelKey = `${parsedModel.provider}/${parsedModel.model}`;
        const prevModelKey = this.sessionBoundModels.get(sessionId);
        if (
          (prevModelKey && prevModelKey !== nextModelKey)
          || parsedModel.provider !== OpenClawProviderId.LobsteraiServer
        ) {
          this.sessionContextWindows.delete(sessionId);
          this.sessionResolvedContextTokens.delete(sessionId);
        }
        this.sessionBoundModels.set(sessionId, nextModelKey);
      }
    }

    const dshSessionId = this.resolveExistingDshSessionId(sessionId);
    if (!dshSessionId || !this.hostManager.isReady()) {
      return {
        ...(modelStr ? { modelOverride: modelStr, resolvedModelRef: modelStr } : {}),
        ...(thinkingPatchValue ? { thinkingLevel: thinkingPatchValue } : {}),
      };
    }

    if (hasContextWindowPatch) {
      await this.hostManager.bindSessionContext({
        sessionId: dshSessionId,
        coworkSessionId: sessionId,
        contextWindowSelection: normalizedContextWindow,
        contextWindowOverride: parseContextWindowSelectionTokens(normalizedContextWindow),
      });
    }

    if (patch.model !== undefined || hasThinkingPatch) {
      const session = this.store.getSession(sessionId, 0);
      const selection = this.resolveModelSelection
        ? await this.resolveModelSelection(
            sessionId,
            modelStr || undefined,
            hasThinkingPatch ? thinkingPatchValue : undefined,
          )
        : parseProviderModelRef(modelStr || session?.modelOverride || '');
      if (selection) {
        const canonicalProvider = selection.isDshPluginModel
          ? selection.provider
          : canonicalizeDshProviderId(selection.provider);
        const nextModelKey = `${canonicalProvider}/${selection.model}`;
        const prevModelKey = this.sessionBoundModels.get(sessionId);
        const modelChanged = prevModelKey !== undefined && prevModelKey !== nextModelKey;
        this.sessionBoundModels.set(sessionId, nextModelKey);
        if (
          patch.model !== undefined
          && !hasContextWindowPatch
          && (modelChanged || canonicalProvider !== OpenClawProviderId.LobsteraiServer)
        ) {
          this.sessionContextWindows.delete(sessionId);
          this.sessionResolvedContextTokens.delete(sessionId);
          await this.hostManager.bindSessionContext({
            sessionId: dshSessionId,
            coworkSessionId: sessionId,
            contextWindowSelection: null,
            contextWindowOverride: null,
          });
        }
        const resolverHandlesThinking = Boolean(
          this.resolveModelSelection && this.resolveModelSelection.length >= 3,
        );
        const resolvedEffort = hasThinkingPatch
          ? (resolverHandlesThinking
              ? selection.reasoningEffort
              : (selection.reasoningEffort ?? (thinking || undefined)))
          : (resolverHandlesThinking
              ? selection.reasoningEffort
              : (selection.reasoningEffort
                ?? this.sessionThinkingLevels.get(sessionId)
                ?? (typeof session?.thinkingLevel === 'string' && session.thinkingLevel.trim()
                  ? session.thinkingLevel.trim()
                  : undefined)));
        if (
          canonicalProvider === OpenClawProviderId.LobsteraiServer
          && typeof selection.contextWindow === 'number'
          && selection.contextWindow > 0
          && !hasContextWindowPatch
        ) {
          this.sessionResolvedContextTokens.set(sessionId, selection.contextWindow);
        }
        await selectModelWithReasoningFallback(this.hostManager.getClient(), {
          sessionId: dshSessionId,
          provider: canonicalProvider,
          model: selection.model,
          reasoningEffort: resolvedEffort,
        });
      }
    }

    return {
      ...(modelStr ? { modelOverride: modelStr, resolvedModelRef: modelStr } : {}),
      ...(thinkingPatchValue ? { thinkingLevel: thinkingPatchValue } : {}),
    };
  }

  private resolveContextWindowOverride(sessionId: string): number | null {
    const session = this.store.getSession(sessionId, 0);
    const patchedSelection = this.sessionContextWindows.get(sessionId);
    const patchedTokens = patchedSelection !== undefined
      ? parseContextWindowSelectionTokens(patchedSelection)
      : null;
    const boundModel = this.sessionBoundModels.get(sessionId);
    const activeProvider = boundModel && boundModel.includes('/')
      ? boundModel.slice(0, boundModel.indexOf('/'))
      : parseProviderModelRef(session?.modelOverride ?? '')?.provider;
    if (activeProvider && activeProvider !== OpenClawProviderId.LobsteraiServer) {
      return patchedTokens;
    }
    const persistedTokens = typeof session?.contextWindowOverride === 'number' && session.contextWindowOverride > 0
      ? session.contextWindowOverride
      : null;
    const resolvedTokens = this.sessionResolvedContextTokens.get(sessionId);
    return patchedTokens ?? persistedTokens ?? resolvedTokens ?? null;
  }

  private cacheContextUsageProjectionValues(
    dshSessionId: string,
    rawValues: Record<string, unknown> | undefined,
  ): Record<string, unknown> | null {
    if (!rawValues) return null;
    const filtered: Record<string, unknown> = {};
    let hasRelevant = false;
    for (const key of CONTEXT_USAGE_PROJECTION_KEYS) {
      if (Object.prototype.hasOwnProperty.call(rawValues, key)) {
        filtered[key] = rawValues[key];
        hasRelevant = true;
      }
    }
    if (!hasRelevant) return null;
    const merged = {
      ...(this.liveProjectionsByDshSession.get(dshSessionId) ?? {}),
      ...filtered,
    };
    this.liveProjectionsByDshSession.set(dshSessionId, merged);
    return merged;
  }

  async getContextUsage(sessionId: string): Promise<CoworkContextUsage | null> {
    const dshSessionId = this.resolveExistingDshSessionId(sessionId);
    if (!dshSessionId || !this.hostManager.isReady()) return null;

    const client = this.hostManager.getClient();
    if (typeof client.getSessionProjections !== 'function') return null;

    let projections: Record<string, unknown> | null;
    try {
      projections = await client.getSessionProjections(
        dshSessionId,
        AbortSignal.timeout(CONTEXT_USAGE_LOOKUP_TIMEOUT_MS),
      );
    } catch (error) {
      if (isContextUsageTimeoutError(error)) {
        console.warn(`[DshRuntime] context usage lookup timed out for session ${sessionId}.`);
        return null;
      }
      throw error;
    }
    const rawValues = asPlainRecord(projections?.values) ?? asPlainRecord(projections);
    this.cacheContextUsageProjectionValues(dshSessionId, rawValues);
    const contextWindowOverride = this.resolveContextWindowOverride(sessionId);
    return extractContextUsageFromProjections(
      sessionId,
      dshSessionId,
      projections,
      contextWindowOverride,
    );
  }

  async compactContext(
    sessionId: string,
    startedAt = Date.now(),
  ): Promise<{ compacted: boolean; reason?: string; usage?: CoworkContextUsage | null }> {
    const dshSessionId = this.resolveExistingDshSessionId(sessionId);
    if (!dshSessionId) {
      return { compacted: false, reason: 'Session has no active DSH history yet' };
    }
    const client = await this.ensureReadyClient();
    const manualRequest = { requestId: randomUUID(), startedAt };
    this.emit('contextMaintenance', sessionId, true, manualRequest);
    try {
      const execution = await client.executeCommand({
        agentId: dshSessionId,
        line: '/compact',
      });
      if (!execution) {
        const usage = await this.getContextUsage(sessionId).catch((): null => null);
        if (usage) this.emit('contextUsageUpdate', sessionId, usage);
        return {
          compacted: false,
          reason: 'Compaction command is unavailable for this session',
          usage,
        };
      }

      if (execution.result.kind === 'error') {
        throw new Error(execution.result.text || 'Context compaction failed');
      }

      // `@deepseek-ai/dsh-command-compact` attaches `sourceEventSeq` (the
      // `compaction/summary` seq) when compaction committed, and omits it on
      // the no-op `"No compactable history yet."` outcome.
      const summarySeq = execution.result.sourceEventSeq;
      const compacted = typeof summarySeq === 'number' && Number.isFinite(summarySeq);
      const usage = await this.getContextUsage(sessionId).catch((): null => null);
      if (usage) this.emit('contextUsageUpdate', sessionId, usage);

      if (!compacted) {
        return {
          compacted: false,
          reason: execution.result.text?.trim() || 'No compactable history yet.',
          usage,
        };
      }

      const compactionMessage = this.store.addMessage(sessionId, {
        type: 'system',
        content: '',
        metadata: {
          kind: CoworkSystemMessageKind.ContextCompaction,
          mode: ContextCompactionMode.Manual,
          status: ContextCompactionStatus.Completed,
          compacted: true,
          seq: summarySeq,
          ...(execution.result.text ? { summary: execution.result.text } : {}),
        },
      });
      this.emit('message', sessionId, compactionMessage);

      return { compacted: true, usage };
    } finally {
      this.emit('contextMaintenance', sessionId, false, manualRequest);
    }
  }

  private async refreshAndEmitContextUsage(sessionId: string, checkAccess?: () => void): Promise<void> {
    try {
      const usage = await this.getContextUsage(sessionId);
      checkAccess?.();
      if (usage) {
        this.emit('contextUsageUpdate', sessionId, usage);
      }
    } catch {
      // Non-fatal: UI polling or the next step will retry.
    }
  }

  private persistAndEmitGoal(sessionId: string, goal: CoworkGoal | null): void {
    this.knownGoalStates.set(sessionId, goal);
    this.store.updateSession(sessionId, { goal });
    this.emit('goalUpdate', sessionId, goal);
  }

  private updateKnownPlanState(sessionId: string, plan: CoworkPlanState): void {
    const previous = this.knownPlanStates.get(sessionId);
    if (samePlanState(previous, plan)) return;
    this.knownPlanStates.set(sessionId, plan);
    this.emit('planUpdate', sessionId, plan);
  }

  private wrapGoalTurnHandle(turn: ActiveTurnState, streamTask: Promise<void>): GoalTurnHandle {
    return {
      get currentGoal() { return turn.currentGoal; },
      set currentGoal(value) { turn.currentGoal = value; },
      get goalArmed() { return turn.goalArmed; },
      set goalArmed(value) { turn.goalArmed = value; },
      get waitingForNextGoalRound() { return turn.waitingForNextGoalRound; },
      set waitingForNextGoalRound(value) { turn.waitingForNextGoalRound = value; },
      streamTask,
      abort: (reason: unknown) => turn.abortController.abort(reason),
    };
  }

  private createGoalControllerHost(): DshGoalControllerHost {
    return {
      ensureReadyClient: () => this.ensureReadyClient(),
      assertLocalWriteAllowed: (agentId) => assertAgentSettingsLocalWriteAllowed(agentId),
      assertNotPendingStop: (sessionId) => {
        if (this.desktopStops.isPending(sessionId)) throw new Error(t('dshStopAwaitingConfirmation'));
      },
      getStoredGoal: (sessionId) => this.knownGoalStates.get(sessionId) ?? this.store.getSession(sessionId, 0)?.goal ?? null,
      isLiveDshSession: (dshSessionId) => this.liveDshSessionIds.has(dshSessionId),
      safeGetSessionProjections: (client, dshSessionId) => this.safeGetSessionProjections(client, dshSessionId),
      ensureGoalSession: async (sessionId, checkAccess) => {
        const session = this.store.getSession(sessionId);
        if (!session) throw new Error(`Cowork session "${sessionId}" not found`);
        const agentId = session.agentId || 'main';
        assertAgentSettingsLocalWriteAllowed(agentId);

        const pendingCancel = this.pendingCancels.get(sessionId);
        const hadPriorCancel = Boolean(pendingCancel);
        if (pendingCancel) await pendingCancel;

        checkAccess?.();
        const client = await this.ensureReadyClient();
        checkAccess?.();
        const existingDshSessionId = this.resolveExistingDshSessionId(sessionId);
        let dshSessionId = existingDshSessionId;
        let lazyBridgePrefix = '';
        let boundFreshSession = false;

        if (!dshSessionId) {
          const priorMessages = [...(session.messages ?? [])];
          const staged = pendingModelBinding(this.store.remote, sessionId, session.claudeSessionId);
          const requestedAgentPreset = session.dshAgentPreset?.trim();
          const nativeId = staged.read() ?? (await client.createSession({
            cwd: session.cwd,
            ...(requestedAgentPreset && requestedAgentPreset !== DEFAULT_DSH_AGENT_PRESET_ID
              ? { agentPreset: requestedAgentPreset }
              : {}),
          })).sessionId;
          checkAccess?.();
          if (this.store.getSession(sessionId, 0)?.claudeSessionId !== session.claudeSessionId) {
            throw new Error('Original session history changed');
          }
          dshSessionId = nativeId;
          this.store.runSessionTransaction(() => {
            this.store.updateSession(sessionId, { claudeSessionId: formatStoredDshSessionId(nativeId) });
            staged.clear(nativeId);
          });

          const resetSlice = sliceMessagesAfterLastReset(priorMessages);
          const hasLegacyHistory = Boolean(
            resetSlice.messages.length > 0
            || session.goal
            || (!resetSlice.hasResetBoundary && session.claudeSessionId && !isDshBackedSessionId(session.claudeSessionId)),
          );
          if (hasLegacyHistory) {
            const capsule = resetSlice.hasResetBoundary ? null : (this.store.getContinuityCapsule?.(sessionId) ?? null);
            lazyBridgePrefix = buildLazyContextBridgePrefix(capsule, resetSlice.messages, session.goal);
          }
          boundFreshSession = true;
        }

        this.dshToCoworkSession.set(dshSessionId, sessionId);
        return {
          dshSessionId,
          existingDshSessionId,
          boundFreshSession,
          lazyBridgePrefix,
          hadPriorCancel,
          agentId,
          storedGoal: session.goal ?? null,
        };
      },
      prepareGoalContext: async ({ client, sessionId, dshSessionId, agentId, label, lazyBridgePrefix, fullBind, enableTools, checkAccess }) => {
        if (!fullBind) {
          if (enableTools) {
            await this.hostManager.bindSessionContext({
              sessionId: dshSessionId,
              coworkSessionId: sessionId,
              goalToolsEnabled: true,
            });
          }
          return { traceId: '' };
        }
        const session = this.store.getSession(sessionId, 0);
        if (!session) throw new Error(`Cowork session "${sessionId}" not found`);
        const llmTrace = createCoworkLlmTrace();
        const modelSelection = this.resolveModelSelection
          ? await this.resolveModelSelection(sessionId, session.modelOverride, undefined, checkAccess)
          : null;
        checkAccess?.();
        if (!modelSelection?.isDshPluginModel) {
          registerLlmUsageContext(llmTrace.traceId, sessionId, label, {
            title: session.title,
            modelPresetId: session.modelPresetId ?? undefined,
            resolvedModelId: modelSelection?.model,
          });
        }
        const allowedSkillIds = this.resolveAllowedSkillIds
          ? this.resolveAllowedSkillIds(sessionId, agentId)
          : null;
        const effectiveSystemPrompt = [session.systemPrompt ?? '', lazyBridgePrefix]
          .filter((part) => part.trim().length > 0)
          .join('\n\n');
        const contextPayload: DshHostSessionContext = {
          sessionId: dshSessionId,
          agentId,
          coworkSessionId: sessionId,
          traceId: llmTrace.traceId,
          workspaceDir: session.cwd,
          userQuestionsDisabled: session.userQuestionsDisabled,
          goalToolsEnabled: true,
          allowedSkillIds,
          selectedSkillIds: [],
          customSystemPrompt: effectiveSystemPrompt,
          remoteRequestId: null,
          remoteAllowedAgentIds: null,
          ...(session.executionMode ? { executionMode: session.executionMode } : {}),
          permissionPreset: this.getEffectivePermissionPreset(sessionId),
        };
        await this.bindTurnContext(sessionId, contextPayload, checkAccess);
        checkAccess?.();
        if (modelSelection) {
          await selectModelWithReasoningFallback(client, {
            sessionId: dshSessionId,
            provider: modelSelection.provider,
            model: modelSelection.model,
            reasoningEffort: modelSelection.reasoningEffort,
          }, checkAccess);
          checkAccess?.();
        }
        return {
          traceId: llmTrace.traceId,
          provider: modelSelection?.provider,
          model: modelSelection?.model,
        };
      },
      getActiveTurn: (sessionId) => {
        const turn = this.activeTurns.get(sessionId);
        return turn ? this.wrapGoalTurnHandle(turn, Promise.resolve()) : undefined;
      },
      startGoalTurn: ({ client, sessionId, dshSessionId, traceId, hadPriorCancel, currentGoal, provider, model, confirmationMode, autoApprove, requestId, userMessageId, checkAccess }) => {
        const { hadRecentCancel, cancelledTurnNumber } = this.consumeRecentCancelState(
          sessionId,
          dshSessionId,
          hadPriorCancel,
        );
        const abortController = new AbortController();
        const turn = this.createActiveTurnState({
          coworkSessionId: sessionId,
          dshSessionId,
          requestId,
          userMessageId,
          traceId: traceId || createCoworkLlmTrace().traceId,
          abortController,
          confirmationMode,
          autoApprove,
          ignoreStaleAbortedTurnEnd: hadRecentCancel,
          cancelledDshTurnNumber: cancelledTurnNumber,
          goalArmed: true,
          checkAccess,
          currentGoal,
          provider,
          model,
        });
        this.activeTurns.set(sessionId, turn);
        this.store.updateSession(sessionId, { status: 'running' });
        this.emit('sessionStatus', sessionId, 'running');
        const followStream = client.followSession<Record<string, unknown>>(
          {
            address: { kind: 'session', sessionId: dshSessionId },
            assistantStream: true,
            activate: true,
          },
          abortController.signal,
        );
        const streamTask = this.consumeFollowStream(turn, followStream);
        return this.wrapGoalTurnHandle(turn, streamTask);
      },
      failGoalTurn: (sessionId, turnHandle, error, checkAccess) => {
        turnHandle.abort(error);
        const active = this.activeTurns.get(sessionId);
        if (active && active.abortController.signal.aborted) {
          this.activeTurns.delete(sessionId);
        }
        checkAccess?.();
        this.store.updateSession(sessionId, { status: 'idle' });
        this.emit('sessionStatus', sessionId, 'idle');
      },
      persistAndEmitGoal: (sessionId, goal) => this.persistAndEmitGoal(sessionId, goal),
    };
  }

  async runGoalCommand(sessionId: string, command: string, checkAccess?: () => void): Promise<CoworkGoalCommandResult> {
    return runInLocalGoalScope(sessionId, () => dispatchGoalCommand(this.createGoalControllerHost(), {
      sessionId,
      command,
      awaitStream: false,
      allowLegacyBridge: true,
      checkAccess,
    }));
  }

  async runGoalAction(request: CoworkGoalActionRequest, checkAccess?: () => void): Promise<CoworkGoalActionResult> {
    return runInLocalGoalScope(request.sessionId, () => dispatchGoalAction(
      this.createGoalControllerHost(),
      request,
      checkAccess,
    ));
  }

  async setPlanMode(sessionId: string, active: boolean, checkAccess?: () => void): Promise<CoworkSetPlanModeResult> {
    if (this.desktopStops.isPending(sessionId)) throw new Error(t('dshStopAwaitingConfirmation'));
    checkAccess?.();
    const session = this.store.getSession(sessionId, 0);
    if (!session) throw new Error(`Cowork session "${sessionId}" not found`);
    if (session.userQuestionsDisabled) {
      throw new Error('Plan mode is unavailable for sessions without interactive questions.');
    }
    assertAgentSettingsLocalWriteAllowed(session.agentId || 'main');

    const dshSessionId = this.resolveExistingDshSessionId(sessionId);
    if (!dshSessionId) {
      // Do not materialize an empty DSH session before the first prompt is sent;
      // keep the desired mode in memory and sync right before `session/prompt`.
      const plan: CoworkPlanState = { active, pending: false };
      this.updateKnownPlanState(sessionId, plan);
      return { plan };
    }

    const client = await this.ensureReadyClient();
    checkAccess?.();
    this.dshToCoworkSession.set(dshSessionId, sessionId);
    const result = await executeDshPlanCommand({
      client,
      dshSessionId,
      active,
      safeGetSessionProjections: (c, id) => this.safeGetSessionProjections(c, id),
      checkAccess,
    });
    this.liveDshSessionIds.add(dshSessionId);
    this.updateKnownPlanState(sessionId, result.plan);
    return result;
  }

  async hydrateSessionModes(sessionId: string, checkAccess?: () => void): Promise<CoworkSessionModesSnapshot> {
    checkAccess?.();
    const session = this.store.getSession(sessionId, 0);
    const cachedPlan = this.knownPlanStates.get(sessionId) ?? { ...DEFAULT_COWORK_PLAN_STATE };
    const cachedGoal = session?.goal
      ? { ...session.goal, activation: CoworkGoalActivation.Disarmed }
      : null;
    const dshSessionId = this.resolveExistingDshSessionId(sessionId);
    if (!dshSessionId || !this.hostManager.isReady()) {
      return { goal: cachedGoal, plan: cachedPlan, live: false };
    }

    this.dshToCoworkSession.set(dshSessionId, sessionId);
    const client = this.hostManager.getClient();
    const live = this.liveDshSessionIds.has(dshSessionId);

    // Always read projections without activating cold sessions.
    const projections = await this.safeGetSessionProjections(client, dshSessionId);
    checkAccess?.();
    const plan = extractPlanFromProjections(projections);
    this.updateKnownPlanState(sessionId, plan);

    let goal = extractGoalFromProjections(
      projections,
      live ? (this.knownGoalStates.get(sessionId)?.activation ?? CoworkGoalActivation.Disarmed) : CoworkGoalActivation.Disarmed,
    );
    // Preserve legacy SQLite goal if DSH has no goal events yet.
    if (!goal && cachedGoal && projections && (projections.values as Record<string, unknown> | undefined)?.goal === undefined) {
      goal = cachedGoal;
    }

    if (live && goal && goal.status === CoworkGoalStatus.Active && typeof client.getGoal === 'function') {
      try {
        const view = await client.getGoal(dshSessionId);
        checkAccess?.();
        if (view !== undefined && view !== null) {
          goal = extractGoalFromDshPayload(view) ?? goal;
        }
      } catch {
        // Keep projection-backed goal view if `goals/get` fails transiently.
      }
    }

    this.knownGoalStates.set(sessionId, goal);
    if (goal !== null || session?.goal) {
      this.store.updateSession(sessionId, { goal });
      this.emit('goalUpdate', sessionId, goal);
    }
    return { goal, plan, live };
  }

  getKnownPlanState(sessionId: string): CoworkPlanState | null {
    return this.knownPlanStates.get(sessionId) ?? null;
  }

  async submitBtw(
    sessionId: string,
    question: string,
    runId: string,
  ): Promise<CoworkBtwSubmitResponse> {
    const trimmed = question.trim();
    if (!trimmed) {
      throw new Error('BTW question cannot be empty');
    }
    const client = await this.ensureReadyClient();
    const sourceDshId = this.resolveExistingDshSessionId(sessionId);
    if (!sourceDshId) {
      throw new Error(`Cannot run BTW side question before session ${sessionId} starts`);
    }

    const abortController = new AbortController();
    this.btwAbortControllers.set(runId, abortController);
    const createdAt = Date.now();

    void (async () => {
      let btwSessionId: string | null = null;
      let cleanedUpBtwFiles = false;
      try {
        const finishBinding = this.externalSessionSync?.beginPendingBinding(sourceDshId);
        try {
          const forked = await client.forkSession({ sessionId: sourceDshId });
          btwSessionId = forked.sessionId;
          this.trackInternalDshSessionId(btwSessionId);
          this.externalSessionSync?.excludeDshSession(btwSessionId, LocalDshExcludedReason.Btw, {
            coworkSessionId: sessionId,
          });
        } finally {
          finishBinding?.();
        }
        const chunks: string[] = [];
        const followStream = client.followSession<Record<string, unknown>>(
          {
            address: { kind: 'session', sessionId: btwSessionId },
            assistantStream: true,
            activate: true,
          },
          abortController.signal,
        );
        const promptPromise = client.promptSession({
          sessionId: btwSessionId,
          requestId: runId,
          content: [{ type: 'text', text: trimmed }],
          mode: 'queue',
        });
        await promptPromise;

        for await (const frame of followStream) {
          if (frame.type === 'assistant-stream') {
            const inner = frame.frame as Record<string, unknown> | undefined;
            if (inner?.type === 'chunk') {
              const chunk = inner.chunk as Record<string, unknown> | undefined;
              const deltaText = extractStreamChunkDelta(chunk);
              if (chunk?.type === 'text-delta' && deltaText) {
                chunks.push(deltaText);
              }
            } else if (inner?.type === 'end' && isFailedAssistantStreamOutcome(inner.outcome)) {
              chunks.length = 0;
            }
          } else if (frame.type === 'event') {
            const ev = frame.event as Record<string, unknown> | undefined;
            if (ev?.type === 'assistant/message' && chunks.length === 0) {
              const evData = (ev.data as Record<string, unknown> | undefined) ?? {};
              const rawContent = (evData.message as Record<string, unknown> | undefined)?.content ?? evData.content;
              const fallback = extractTextFromContentBlocks(rawContent);
              if (fallback) chunks.push(fallback);
            }
            if (ev?.type === 'turn/end') {
              const evData = (ev.data as Record<string, unknown> | undefined) ?? {};
              const turnError = extractTurnEndError(evData.reason);
              if (turnError) {
                throw new Error(turnError.message);
              }
              break;
            }
          }
        }
        cleanedUpBtwFiles = true;
        await this.deleteRetiredDshSessionFiles(btwSessionId);
        this.emit('btwResult', sessionId, {
          runId,
          sessionId,
          question: trimmed,
          answer: chunks.join(''),
          status: CoworkBtwStatus.Answered,
          createdAt,
          completedAt: Date.now(),
        });
      } catch (error) {
        this.emit('btwResult', sessionId, {
          runId,
          sessionId,
          question: trimmed,
          answer: '',
          error: error instanceof Error ? error.message : String(error),
          status: abortController.signal.aborted
            ? CoworkBtwStatus.Stopped
            : CoworkBtwStatus.Failed,
          createdAt,
          completedAt: Date.now(),
        });
      } finally {
        if (btwSessionId && !cleanedUpBtwFiles) {
          void this.deleteRetiredDshSessionFiles(btwSessionId);
        }
        this.btwAbortControllers.delete(runId);
      }
    })();

    return { success: true, runId };
  }

  async abortBtw(_sessionId: string, runId: string): Promise<CoworkBtwAbortResponse> {
    const controller = this.btwAbortControllers.get(runId);
    if (controller) {
      controller.abort(new Error('BTW aborted by user'));
      this.btwAbortControllers.delete(runId);
      return { success: true, aborted: true, runId };
    }
    return { success: true, aborted: false, runId };
  }

  private remoteDecisions(): DshRemoteInteractions | undefined {
    if (!this.decisions && this.store.remote) {
      this.decisions = new DshRemoteInteractions({
        currentOwner: () => this.store.remoteCreationOwner?.() ?? null,
        remote: this.store.remote, getSession: id => this.store.getSession(id, 0),
        isCurrentTurn: (id, requestId) => {
          const turn = this.activeTurns.get(id);
          return turn?.requestId === requestId && !turn.abortController.signal.aborted;
        },
        evidence: this.remoteEvidence, ready: () => this.supportsDualApproval(),
        client: () => this.hostManager.isReady() ? this.hostManager.getClient() : null,
        emit: (event, ...args) => this.emit(event, ...args),
      });
      this.decisions.configure(this.dualConfiguration);
    }
    return this.decisions;
  }

  assertRemoteDelegation(sessionId: string, requestId: string, targetAgentId: string, parentNativeId?: string): void {
    const turn = this.activeTurns.get(sessionId);
    if (!turn?.assertDelegate || turn.requestId !== requestId || turn.abortController.signal.aborted
      || !this.remoteEvidence.binding(sessionId, requestId)) throw new Error('Remote delegation is no longer authorized');
    const parent = parentNativeId && parentNativeId !== turn.dshSessionId
      ? this.subagentSessions?.getRemoteBinding?.(parentNativeId) : undefined;
    if (parentNativeId && parentNativeId !== turn.dshSessionId && (!parent || parent.remoteRequestId !== requestId
      || parent.rootCoworkSessionId !== sessionId || parent.parentDshSessionId !== turn.dshSessionId)) {
      throw new Error('Original delegating agent is no longer authorized');
    }
    turn.assertDelegate(targetAgentId, parent?.targetAgentId);
  }

  supportsRemoteTurns(): boolean { return this.turnEvidenceCapable === true && this.hostManager.isReady(); }
  supportsLocalTurnEvidence(): boolean { return this.turnEvidenceCapable !== false; }
  async probeRemoteDecisions(): Promise<boolean> {
    if (!this.hostManager.isReady()) return false;
    const client = await this.ensureReadyClient();
    return this.probeClientCapabilities(client);
  }

  private probeClientCapabilities(client: DshTypertClient, attempt = 0): Promise<boolean> {
    if (this.capabilityProbe) return this.capabilityProbe;
    clearTimeout(this.capabilityRetry);
    const operation = Promise.allSettled([
      Promise.resolve().then(() => client.callOps(DshOpsAction.Health, undefined, AbortSignal.timeout(3_000))),
      Promise.resolve().then(() => client.supportsWaterfallReceipts()),
    ]).then(([health, receipt]) => {
      if (this.wiredClient !== client) return false;
      const turns = health.status === 'fulfilled'
        ? health.value?.remoteTurnEvidenceVersion === 1
        : this.turnEvidenceCapable;
      const decisions = receipt.status === 'fulfilled' ? receipt.value : undefined;
      const changed = this.turnEvidenceCapable !== turns || this.receiptCapable !== decisions;
      this.turnEvidenceCapable = turns;
      this.receiptCapable = decisions;
      if (changed) {
        this.decisions?.configure(this.dualConfiguration);
        this.emit(CoworkRuntimeLifecycleEvent.GatewayReady);
      }
      if (turns === true) this.desktopStops.recover();
      if (attempt < 3 && (health.status === 'rejected' || receipt.status === 'rejected')) {
        this.capabilityRetry = setTimeout(() => {
          if (this.wiredClient === client && this.hostManager.isReady()) void this.probeClientCapabilities(client, attempt + 1);
        }, 1000 * 2 ** attempt);
        this.capabilityRetry.unref();
      }
      return this.supportsDualApproval();
    }).finally(() => { if (this.capabilityProbe === operation) this.capabilityProbe = undefined; });
    this.capabilityProbe = operation;
    return operation;
  }
  remoteQuestionCapability(): boolean | undefined { return this.hostManager.isReady() ? this.receiptCapable : undefined; }
  supportsDualApproval(): boolean { return this.remoteQuestionCapability() === true; }
  supportsRemoteQuestions(): boolean { return this.supportsDualApproval(); }
  configureDualApproval(configuration: RemoteInteractionConfiguration): void {
    this.dualConfiguration = configuration;
    this.decisions?.configure(configuration);
  }
  registerQuestion(input: QuestionRegistration) {
    const state = this.remoteDecisions()?.registerQuestion(input) ?? null;
    if (state) {
      const turn = this.activeTurns.get(input.sessionId);
      if (turn) turn.awaitingInteractionResume = true;
    }
    return state;
  }
  settleQuestion(id: string, result: { status: Exclude<QuestionStatus, 'pending'>; answers?: QuestionAnswers }) {
    const decisions = this.remoteDecisions();
    const state = decisions?.questions.getState(id);
    decisions?.settleQuestion(id, result);
    if (state?.sessionId) {
      const turn = this.activeTurns.get(state.sessionId);
      if (turn) this.emitResumedRunningStatus(turn, state.runId);
    }
  }
  getQuestionState(id: string) { return this.remoteDecisions()?.questions.getState(id) ?? null; }
  async reconcileQuestionSubmission(id: string) {
    const decisions = this.remoteDecisions();
    return decisions?.questions.reconcile(id, (requestId, submissionId) => decisions.reconcileReceipt(requestId, submissionId)) ?? null;
  }
  async respondToQuestionConfirmed(id: string, result: PermissionResult, options?: QuestionDecisionOptions) {
    const outcome = await this.remoteDecisions()?.submitQuestion(id, result, options)
      ?? { kind: 'known_not_applied' as const, reason: 'QUESTION_UNAVAILABLE' };
    if (outcome.kind === 'confirmed' && outcome.state?.sessionId) {
      const turn = this.activeTurns.get(outcome.state.sessionId);
      if (turn) this.emitResumedRunningStatus(turn, outcome.state.runId);
    }
    return outcome;
  }
  getPermissionState(id: string) { return this.remoteDecisions()?.approvals.getState(id) ?? null; }
  getApprovalSubmission(id: string) { return this.remoteDecisions()?.approvals.getSubmission(id) ?? null; }
  async reconcileApprovalSubmission(id: string, options?: ApprovalReconcileOptions) { return this.remoteDecisions()?.reconcileApproval(id, options) ?? null; }
  async respondToPermissionConfirmed(id: string, result: PermissionResult, options?: ApprovalDecisionOptions) {
    const pending = this.pendingInteractions.get(id);
    const outcome = await this.remoteDecisions()?.submitApproval(id, result, options);
    if (outcome?.kind === 'confirmed' && outcome.state?.sessionId) {
      const turn = this.activeTurns.get(outcome.state.sessionId);
      if (turn) this.emitResumedRunningStatus(turn, outcome.state.runId);
    }
    if (outcome?.kind === 'confirmed' && options?.source !== 'mobile' && pending && result.behavior === 'allow' && result.updatedPermissions?.length) {
      await options?.beforeDispatch?.();
      await this.applyApprovalPolicy(pending, result, options?.beforeDispatch);
    }
    return outcome ?? { kind: 'known_not_applied' as const, reason: 'APPROVAL_STALE' };
  }
  expirePermissions(now?: number) { this.remoteDecisions()?.expire(now); }
  closeSessionPermissions(id: string, runId: string | null, status?: 'cancelled' | 'expired' | 'superseded') {
    this.remoteDecisions()?.closeSession(id, runId, status);
  }
  isLocalOnlyInteraction(id: string): boolean { return this.pendingInteractions.get(id)?.localOnly === true; }
  listPendingPermissions() { return this.remoteDecisions()?.approvals.listPending() ?? []; }

  restoreSessionObservation(sessionId: string, remoteRunId: string, snapshot: CoworkSessionRecoverySnapshot, beforeApply?: () => void): boolean | Promise<boolean> {
    const active = this.activeTurns.get(sessionId);
    if (active) return !!snapshot.runId && active.requestId === snapshot.runId && active.dshSessionId === snapshot.sessionKey;
    return this.remoteEvidence.observe(sessionId, remoteRunId, snapshot, status => {
      const local = status === DshRemoteTurnStatus.Succeeded ? 'completed' : status === DshRemoteTurnStatus.Failed ? 'error' : 'idle';
      this.store.runSessionTransaction(() => {
        beforeApply?.();
        if (!this.store.remote || this.remoteEvidence.binding(sessionId, snapshot.runId)?.remoteRunId !== remoteRunId) throw new Error('Original DSH run changed');
        this.store.remote.updateRun(sessionId, status);
        if (this.store.remote.run(sessionId)?.status !== status) return;
        const finalizedOrphans = this.store.finalizeStreamingMessages?.(sessionId) ?? [];
        this.store.updateSession(sessionId, { status: local });
        this.store.remote.afterCommit(() => {
          for (const msg of finalizedOrphans) {
            this.emit('messageUpdate', sessionId, msg.id, msg.content, msg.metadata);
          }
          this.emit('sessionStatus', sessionId, local);
          this.emit('runTermination', sessionId, snapshot.runId!, status);
        });
      });
    }, () => this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, sessionId, snapshot.runId!), beforeApply);
  }

  async reconcileTerminalActiveTurn(
    sessionId: string,
    gatewayRunId: string,
    status: DshTerminalTurnStatus,
    beforeApply?: () => void,
  ): Promise<boolean> {
    const turn = this.activeTurns.get(sessionId);
    if (!turn || turn.requestId !== gatewayRunId) return false;
    try {
      return await this.releaseSettledActiveTurn(turn, status, {
        beforeCommit: () => {
          beforeApply?.();
          turn.checkAccess?.();
        },
        removeDesktopStop: true,
        emitRunTermination: true,
      });
    } catch {
      return false;
    }
  }

  private async releaseSettledActiveTurn(
    turn: ActiveTurnState,
    status: DshTerminalTurnStatus,
    options?: {
      beforeCommit?: () => void;
      removeDesktopStop?: boolean;
      emitRunTermination?: boolean;
    },
  ): Promise<boolean> {
    const sessionId = turn.coworkSessionId;
    if (this.activeTurns.get(sessionId) !== turn) return false;
    if (turn.releasingSettlement) {
      if (options?.beforeCommit) turn.releasingSettlement.checks.push(options.beforeCommit);
      if (options?.removeDesktopStop) turn.releasingSettlement.removeDesktopStop = true;
      if (options?.emitRunTermination) turn.releasingSettlement.emitRunTermination = true;
      return turn.releasingSettlement.promise;
    }
    const pending: PendingSettledRelease = {
      checks: options?.beforeCommit ? [options.beforeCommit] : [],
      removeDesktopStop: Boolean(options?.removeDesktopStop),
      emitRunTermination: Boolean(options?.emitRunTermination),
      promise: Promise.resolve(false),
    };
    pending.promise = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          turn.streamFinished,
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, DSH_SETTLED_ACTIVE_TURN_GRACE_MS);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (this.activeTurns.get(sessionId) !== turn) return false;
      const runChecks = () => {
        for (const check of pending.checks) check();
      };
      runChecks();
      if (this.activeTurns.get(sessionId) !== turn) return false;
      // Stop live stream observers before replaying missed journal records so
      // applyDshTranscriptPage can safely upgrade partial bubbles without racing.
      this.activeTurns.delete(sessionId);
      this.settlingTurns.set(sessionId, turn);
      turn.disarmedBetweenRounds = false;
      turn.abortController.abort(new Error('Turn settled from durable host state'));
      turn.resolveStreamFinished();
      this.streamUpdateThrottler.clearSession(sessionId);
      try {
        if (turn.hasSubmissionEvidence && turn.requestId && this.remoteEvidence.binding(sessionId, turn.requestId)) {
          let authorityChanged = false;
          const guardedCheck = () => {
            try {
              runChecks();
            } catch (error) {
              authorityChanged = true;
              throw error;
            }
          };
          try {
            await this.remoteEvidence.query(sessionId, turn.requestId, guardedCheck, false);
          } catch (replayError) {
            if (authorityChanged) {
              this.discardReusableMessages(turn);
              this.cancelPendingInteractionsForSession(sessionId);
              this.decisions?.closeTurn(sessionId, turn.requestId);
              throw replayError;
            }
            const transient = isDshTransportError(replayError)
              || (replayError instanceof Error && (
                replayError.name === 'AbortError'
                || replayError.name === 'TimeoutError'
                || /^http\/5\d\d$/u.test(String((replayError as { code?: unknown }).code ?? ''))
              ));
            if (transient && this.store.remote?.run(sessionId)?.status === RemoteRunStatus.Reconciling) {
              console.warn(`[DshRuntime] Deferred stalled turn settlement until transcript replay succeeds for session ${sessionId}:`, replayError);
              this.discardReusableMessages(turn);
              this.cancelPendingInteractionsForSession(sessionId);
              this.decisions?.closeTurn(sessionId, turn.requestId);
              return false;
            }
            console.warn(`[DshRuntime] Proceeding with stalled turn settlement after non-transient replay error for session ${sessionId}:`, replayError);
          }
        }
        runChecks();
        if (this.settlingTurns.get(sessionId) !== turn) return false;
        this.settleStalledActiveTurn(turn, status, {
          beforeCommit: runChecks,
          removeDesktopStop: pending.removeDesktopStop,
          emitRunTermination: pending.emitRunTermination,
        });
        return true;
      } finally {
        if (this.settlingTurns.get(sessionId) === turn) {
          this.settlingTurns.delete(sessionId);
        }
      }
    })().finally(() => {
      if (turn.releasingSettlement === pending) {
        turn.releasingSettlement = undefined;
      }
    });
    turn.releasingSettlement = pending;
    return pending.promise;
  }

  private settleStalledActiveTurn(
    turn: ActiveTurnState,
    status: DshTerminalTurnStatus,
    options?: {
      beforeCommit?: () => void;
      removeDesktopStop?: boolean;
      emitRunTermination?: boolean;
    },
  ): void {
    const sessionId = turn.coworkSessionId;
    const local: CoworkSessionStatus = status === DshRemoteTurnStatus.Succeeded
      ? 'completed'
      : status === DshRemoteTurnStatus.Failed
        ? 'error'
        : 'idle';
    const finalize = () => {
      const ownedLive = this.activeTurns.get(sessionId) === turn;
      const ownedSettling = this.settlingTurns.get(sessionId) === turn;
      if (ownedLive || ownedSettling) {
        if (ownedLive) this.activeTurns.delete(sessionId);
        if (ownedSettling) this.settlingTurns.delete(sessionId);
        turn.disarmedBetweenRounds = false;
        turn.abortController.abort(new Error('Turn settled from durable host state'));
        turn.resolveStreamFinished();
        this.finalizeActiveThinkingMessage(turn);
        this.finalizeActiveAssistantMessage(turn);
        this.discardReusableMessages(turn);
        this.streamUpdateThrottler.clearSession(sessionId);
        this.cancelPendingInteractionsForSession(sessionId);
        this.decisions?.closeTurn(sessionId, turn.requestId);
        if (status === DshRemoteTurnStatus.Interrupted) {
          this.setDeliveryOutcome(sessionId, turn.userMessageId, DshDeliveryOutcome.Interrupted);
        }
      }
      this.emit('sessionStatus', sessionId, local);
      if (local === 'completed') {
        this.emit('complete', sessionId, formatStoredDshSessionId(turn.dshSessionId));
      } else if (local === 'error') {
        this.emit('error', sessionId, turn.turnError ?? t('remoteExecutionFailed'));
      } else {
        this.emit('sessionStopped', sessionId, {
          runIds: [turn.dshSessionId],
          startedAt: turn.startedAt,
          ...(turn.userMessageId ? { userMessageId: turn.userMessageId } : {}),
          traceId: turn.traceId,
        });
      }
      if (options?.emitRunTermination) {
        this.emit('runTermination', sessionId, turn.hasSubmissionEvidence ? (turn.requestId ?? '') : '', status);
      }
    };
    this.store.runSessionTransaction(() => {
      options?.beforeCommit?.();
      if (this.activeTurns.get(sessionId) !== turn && this.settlingTurns.get(sessionId) !== turn) throw new Error('Active turn already settled');
      if (this.store.remote) {
        this.store.remote.updateRun(sessionId, status);
        if (options?.removeDesktopStop && turn.requestId) {
          const stopIntent = this.store.remote.get<{ requestId?: string }>(`desktopStop:${sessionId}`);
          if (stopIntent?.requestId === turn.requestId) {
            this.store.remote.remove(`desktopStop:${sessionId}`);
          }
        }
      }
      this.store.updateSession(sessionId, { status: local });
      if (this.store.remote) {
        this.store.remote.afterCommit(finalize);
      }
    });
    if (!this.store.remote) {
      finalize();
    }
  }

  async querySessionRecovery(sessionId: string, requestId?: string, _writerPid?: number, beforeApply?: () => void) {
    if (requestId && beforeApply && !this.isSessionActive(sessionId)) {
      const pending = this.desktopStops.observePending(sessionId, requestId, beforeApply);
      if (pending) {
        await pending;
        return null; // The stop worker commits and publishes its own terminal result.
      }
    }
    return this.remoteEvidence.query(sessionId, requestId, this.activeTurns.has(sessionId) ? undefined : beforeApply, true);
  }

  async querySessionIdle(
    sessionId: string,
    options?: { allowOrphanedOpenTurn?: boolean },
    beforeApply?: () => void,
  ): Promise<CoworkSessionIdleProof | null> {
    if (this.isSessionActive(sessionId) || this.startingTurns.has(sessionId) || this.pendingCancels.has(sessionId)) {
      return { idle: false, reason: DshSessionIdleReason.LocalActive, lastTurnEndAt: null };
    }
    const session = this.store.getSession(sessionId, 0);
    if (!session) return null;
    const nativeId = this.resolveExistingDshSessionId(sessionId);
    if (!nativeId) {
      if (!this.hostManager.isReady()) return null;
      if (session.status === CoworkSessionStatusValue.Running && !options?.allowOrphanedOpenTurn) {
        return { idle: false, reason: DshSessionIdleReason.LocalActive, lastTurnEndAt: null };
      }
      beforeApply?.();
      return { idle: true, reason: DshSessionIdleReason.NoNativeSession, lastTurnEndAt: null };
    }
    if (!this.hostManager.isReady() && !this.hostManager.hasLiveHost?.()) return null;
    let client: DshTypertClient;
    try {
      client = this.hostManager.getClient();
    } catch {
      return null;
    }
    const proof = await client.callOps<CoworkSessionIdleProof>(
      DshOpsAction.InspectSessionIdle,
      { sessionId: nativeId, allowOrphanedOpenTurn: options?.allowOrphanedOpenTurn === true },
      AbortSignal.timeout(4_000),
    );
    beforeApply?.();
    if (!proof || typeof proof.idle !== 'boolean') return null;
    if (this.isSessionActive(sessionId) || this.startingTurns.has(sessionId) || this.pendingCancels.has(sessionId)) {
      return { idle: false, reason: DshSessionIdleReason.LocalActive, lastTurnEndAt: proof.lastTurnEndAt ?? null };
    }
    return proof;
  }

  cancelSessionConfirmed(sessionId: string, timeoutMs?: number, checkAccess?: () => void,
    checkReturnedInput?: (requestId: string) => void): Promise<boolean> {
    return this.remoteEvidence.cancel(sessionId, timeoutMs, undefined, checkAccess, checkReturnedInput).catch(() => false);
  }

  describeDesktopStop(sessionId: string, wake = false) {
    return this.desktopStops.describe(sessionId, wake);
  }

  desktopRestartTargets(): string[] {
    return [...new Set([...this.activeTurns.keys(), ...this.startingTurns.keys(), ...this.settlingTurns.keys()])].sort();
  }

  async stopDesktopSession(sessionId: string, checkAccess?: () => void): Promise<boolean> {
    const turn = this.activeTurns.get(sessionId);
    const run = this.store.remote?.run(sessionId);
    const binding = this.remoteEvidence.binding(sessionId, turn?.requestId);
    if (binding && (turn?.hasSubmissionEvidence || run && !isDshTerminalTurnStatus(run.status))) {
      const settled = await this.desktopStops.request(sessionId, binding.runId, checkAccess);
      if (settled && turn && this.activeTurns.get(sessionId) === turn) {
        const terminalStatus = this.store.remote?.run(sessionId)?.status;
        if (isDshTerminalTurnStatus(terminalStatus)) {
          await this.releaseSettledActiveTurn(turn, terminalStatus, {
            beforeCommit: () => { checkAccess?.(); turn.checkAccess?.(); },
          });
        }
      }
      return settled && !this.isSessionActive(sessionId);
    }
    if (turn) {
      const result = await this.desktopStops.stopLiveTurn(turn, () => this.activeTurns.get(sessionId) === turn,
        () => { checkAccess?.(); turn.checkAccess?.(); });
      if ((result === DshRemoteTurnStatus.Cancelled || result === DshRemoteTurnStatus.Interrupted)
        && this.activeTurns.get(sessionId) === turn) {
        // HTTP can confirm cancellation while the follow stream is reconnecting.
        checkAccess?.();
        turn.checkAccess?.();
        this.finishStoppedTurn(turn, result);
      } else if (result && this.activeTurns.get(sessionId) === turn) {
        await this.releaseSettledActiveTurn(turn, result, {
          beforeCommit: () => { checkAccess?.(); turn.checkAccess?.(); },
        });
      }
      return result !== null && !this.isSessionActive(sessionId);
    }
    if (
      run
      && !isDshTerminalTurnStatus(run.status)
      && !this.startingTurns.has(sessionId)
      && this.store.getSession(sessionId, 0)?.status === CoworkSessionStatusValue.Running
    ) {
      return false;
    }
    const hadStarting = this.startingTurns.has(sessionId);
    this.stopSession(sessionId);
    if (!hadStarting && !this.isSessionActive(sessionId)) {
      const persisted = this.store.getSession(sessionId, 0);
      if (persisted) {
        if (persisted.status === CoworkSessionStatusValue.Running) {
          checkAccess?.();
          this.store.updateSession(sessionId, { status: CoworkSessionStatusValue.Idle });
          this.emit('sessionStatus', sessionId, CoworkSessionStatusValue.Idle);
        } else {
          this.emit('sessionStatus', sessionId, persisted.status);
        }
      }
    }
    return !this.isSessionActive(sessionId);
  }

  stopSession(sessionId: string): void {
    const starting = this.startingTurns.get(sessionId);
    if (starting) {
      this.startingTurns.delete(sessionId);
      starting.notDispatched?.();
      starting.controller.abort(new Error('Session stopped by user'));
      this.setDeliveryOutcome(sessionId, starting.messageId, DshDeliveryOutcome.Cancelled);
    }

    const turn = this.activeTurns.get(sessionId);
    if (turn?.hasSubmissionEvidence && turn.requestId && this.remoteEvidence.binding(sessionId, turn.requestId)) {
      void this.desktopStops.request(sessionId, turn.requestId, turn.checkAccess).catch((): void => undefined);
      return;
    }
    if (!turn) {
      this.streamUpdateThrottler.clearSession(sessionId);
      if (starting) {
        this.emit('runTermination', sessionId, '', 'cancelled');
        this.store.updateSession(sessionId, { status: 'idle' });
        this.emit('sessionStatus', sessionId, 'idle');
        this.emit('sessionStopped', sessionId, { runIds: [], startedAt: Date.now() });
      }
      return;
    }
    this.finishStoppedTurn(turn);
  }

  private finishStoppedTurn(turn: ActiveTurnState, confirmed?: typeof DshRemoteTurnStatus.Cancelled | typeof DshRemoteTurnStatus.Interrupted): void {
    const sessionId = turn.coworkSessionId;
    this.activeTurns.delete(sessionId);
    turn.notDispatched?.();
    turn.disarmedBetweenRounds = false;
    turn.abortController.abort(new Error('Session stopped by user'));
    turn.resolveStreamFinished();
    this.finalizeActiveThinkingMessage(turn);
    this.finalizeActiveAssistantMessage(turn);
    this.discardReusableMessages(turn);
    this.streamUpdateThrottler.clearSession(sessionId);
    this.cancelPendingInteractionsForSession(sessionId);
    this.decisions?.closeTurn(sessionId, turn.requestId);

    this.lastCancelledTurnBySession.set(sessionId, {
      cancelledAt: Date.now(),
      dshSessionId: turn.dshSessionId,
      lastSeenTurnNumber: turn.currentDshTurnNumber,
    });

    if (confirmed) {
      if (confirmed === DshRemoteTurnStatus.Interrupted) this.setDeliveryOutcome(sessionId, turn.userMessageId, DshDeliveryOutcome.Interrupted);
      this.emit('runTermination', sessionId, turn.hasSubmissionEvidence ? turn.requestId : '', confirmed);
    } else {
      if (turn.hasSubmissionEvidence && turn.requestId) {
        this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, sessionId, turn.requestId);
      }
      const cancelPromise = this.cancelDshTurn(turn).catch((): void => undefined);
      this.pendingCancels.set(sessionId, cancelPromise);
      void cancelPromise.finally(() => {
        if (this.pendingCancels.get(sessionId) === cancelPromise) this.pendingCancels.delete(sessionId);
      });
    }

    const stopped: CoworkStoppedTurn = {
      runIds: [turn.dshSessionId],
      startedAt: turn.startedAt,
      ...(turn.userMessageId ? { userMessageId: turn.userMessageId } : {}),
      traceId: turn.traceId,
    };
    this.store.updateSession(sessionId, { status: 'idle' });
    this.emit('sessionStatus', sessionId, 'idle');
    this.emit('sessionStopped', sessionId, stopped);
  }

  stopAllSessions(): void {
    this.stopProjectionControlStream();
    this.externalSessionSync?.stopAllPassiveFollows();
    this.sideChatManager?.stopAll();
    const ids = new Set([
      ...this.activeTurns.keys(),
      ...this.startingTurns.keys(),
    ]);
    for (const sessionId of ids) {
      this.stopSession(sessionId);
    }
    this.streamUpdateThrottler.flushAll();
    this.streamUpdateThrottler.clearAll();
  }

  async waitForPendingStops(timeoutMs = 1_500): Promise<void> {
    if (timeoutMs <= 0) return;
    const settlingPromises = [...this.settlingTurns.values()]
      .map(turn => turn.releasingSettlement?.promise)
      .filter((promise): promise is Promise<boolean> => Boolean(promise));
    const pendingWork: Promise<unknown>[] = [
      this.desktopStops.waitForPending(timeoutMs),
      ...this.pendingCancels.values(),
      ...settlingPromises,
    ];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(pendingWork),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async cancelDshTurn(turn: ActiveTurnState): Promise<void> {
    const admission = turn.admission ? await turn.admission.catch((): undefined => undefined) : undefined;
    if (turn.hasSubmissionEvidence && turn.requestId) {
      const { coworkSessionId, requestId } = turn;
      if (admission?.accepted === false) {
        this.emit('runTermination', coworkSessionId, requestId, 'failed');
      } else if (await this.remoteEvidence.cancel(coworkSessionId, undefined, requestId)) {
        this.emit('runTermination', coworkSessionId, requestId, 'cancelled');
      } else {
        this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, coworkSessionId, requestId);
      }
      return;
    }
    // Cancellation uses HTTP and can still reach the owner while its mux is down.
    if (this.hostManager.isReady() || this.hostManager.hasLiveHost?.()) {
      try {
        await this.hostManager.getClient().cancelSession(turn.dshSessionId);
        return;
      } catch (error) {
        if (!isDshTransportError(error)) throw error;
      }
    }
    const client = await this.ensureReadyClient();
    await client.cancelSession(turn.dshSessionId);
  }

  private async applyApprovalPolicy(pending: PendingInteraction, result: PermissionResult, recheck?: () => void | Promise<void>): Promise<void> {
    if (result.behavior === 'allow' && Array.isArray(result.updatedPermissions)) {
      for (const entry of result.updatedPermissions) {
        if (!entry || typeof entry !== 'object') continue;
        const record = entry as Record<string, unknown>;
        if (record.type === DshApprovalPermissionAction.AllowSession) {
          const scope = typeof record.scope === 'string' && record.scope.trim()
            ? record.scope.trim()
            : typeof pending.request.toolInput?.approvalScopeKey === 'string'
              ? pending.request.toolInput.approvalScopeKey
              : '';
          if (scope) {
            let set = this.sessionAllowedScopes.get(pending.coworkSessionId);
            if (!set) {
              set = new Set<string>();
              this.sessionAllowedScopes.set(pending.coworkSessionId, set);
            }
            set.add(scope);
          }
        } else if (record.type === DshApprovalPermissionAction.SetPermissionPreset) {
          const preset = parseDshPermissionPreset(record.preset);
          if (preset) {
            const explicitSessionId = typeof record.sessionId === 'string' && record.sessionId.trim()
              ? record.sessionId.trim()
              : undefined;
            if (explicitSessionId && explicitSessionId !== pending.coworkSessionId) throw new Error('Approval target session changed');
            const targetSessionId = record.global === true
              ? undefined
              : (explicitSessionId ?? pending.coworkSessionId);
            try {
              await this.setSessionPermissionPreset(preset, targetSessionId);
            } catch (error) {
              console.warn('[DshRuntimeAdapter] Failed to apply permission preset from approval response:', error);
              continue;
            }
            try {
              await recheck?.();
              await this.onPermissionPresetChanged?.(preset, targetSessionId);
            } catch (error) {
              console.warn('[DshRuntimeAdapter] Failed to notify permission preset change:', error);
            }
          }
        }
      }
    }
  }

  async respondToPermission(requestId: string, result: PermissionResult): Promise<void> {
    if (!this.isLocalOnlyInteraction(requestId) && this.getQuestionState(requestId)) {
      const outcome = await this.respondToQuestionConfirmed(requestId, result);
      if (outcome.kind !== 'confirmed') throw new Error(outcome.reason ?? 'Question outcome is unconfirmed.');
      return;
    }
    if (!this.isLocalOnlyInteraction(requestId) && this.getPermissionState(requestId)) {
      const outcome = await this.respondToPermissionConfirmed(requestId, result);
      if (outcome.kind !== 'confirmed') throw new Error(outcome.reason ?? 'Approval outcome is unconfirmed.');
      return;
    }
    const pending = this.pendingInteractions.get(requestId);
    if (!pending) return;
    if (!pending.localOnly) throw new Error('Could not verify the original decision record.');
    this.pendingInteractions.delete(requestId);

    if (pending.kind === 'approval') {
      await this.applyApprovalPolicy(pending, result);
      const outcomeValue = result.behavior === 'allow' ? 'allowed-once' : 'rejected';
      pending.resolve({ kind: 'result', value: outcomeValue });
    } else if (result.behavior !== 'allow') {
      pending.resolve(userDismissedQuestion());
    } else if (Array.isArray(result.updatedInput?.answers)) {
      pending.resolve({ kind: 'result', value: { answers: result.updatedInput.answers } });
    } else {
      pending.resolve({ kind: 'rejected', error: { name: 'UserQuestionError', code: 'BAD_ANSWER', message: 'Expected answers keyed by question ID.' } });
    }

    this.emit('permissionResolved', pending.coworkSessionId, requestId);
  }

  getPendingQuestions(): Array<PermissionRequest & { sessionId: string }> {
    return [...this.pendingInteractions.values()].map((item) => ({
      ...item.request,
      sessionId: item.coworkSessionId,
    }));
  }

  isSessionActive(sessionId: string): boolean {
    return this.activeTurns.has(sessionId) || this.settlingTurns.has(sessionId);
  }

  getDiagnosticCounts(): Record<string, number> {
    return {
      activeTurns: this.activeTurns.size,
      settlingTurns: this.settlingTurns.size,
      startingTurns: this.startingTurns.size,
      pendingInteractions: this.pendingInteractions.size,
      liveProjections: this.liveProjectionsByDshSession.size,
    };
  }

  getActiveTurnSignal(sessionId: string): AbortSignal | undefined {
    return this.activeTurns.get(sessionId)?.abortController.signal;
  }

  getTurnRunIds(sessionId: string): string[] {
    const turn = this.activeTurns.get(sessionId);
    return turn ? [turn.dshSessionId] : [];
  }

  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null {
    return this.activeTurns.get(sessionId)?.confirmationMode ?? null;
  }

  async resetSessionContext(
    sessionId: string,
  ): Promise<{ previousDshSessionId: string | null; nextDshSessionId: string | null }> {
    const session = this.store.getSession(sessionId, 0);
    if (!session) {
      return { previousDshSessionId: null, nextDshSessionId: null };
    }

    const previousDshSessionId = this.resolveExistingDshSessionId(sessionId);

    const previousRunId = this.store.remote?.run(sessionId)?.runId;
    const assertIdle = () => {
      const remote = this.store.remote;
      remote?.assertActor(sessionId, this.store.remoteCreationOwner?.() ?? null);
      remote?.assertNoDeletionEffect(sessionId);
      if (this.isSessionActive(sessionId) || this.startingTurns.has(sessionId) || this.pendingCancels.has(sessionId)
        || remote?.run(sessionId)?.runId !== previousRunId || remote?.activeDecisionRun(sessionId) || remote?.get(`desktopStop:${sessionId}`)
        || remote?.get(`pendingRunStop:${sessionId}`) || remote?.get(`inputFence:${sessionId}`)
        || !this.store.getSession(sessionId, 0) || this.resolveExistingDshSessionId(sessionId) !== previousDshSessionId) {
        throw new Error(t('coworkSessionCommandBusy'));
      }
    };
    assertIdle();
    let nextDshSessionId: string | null = null;
    if (this.hostManager.isReady()) {
      try {
        const client = this.hostManager.getClient();
        const requestedAgentPreset = session.dshAgentPreset?.trim();
        const created = await client.createSession({
          cwd: session.cwd,
          ...(requestedAgentPreset && requestedAgentPreset !== DEFAULT_DSH_AGENT_PRESET_ID
            ? { agentPreset: requestedAgentPreset }
            : {}),
        });
        nextDshSessionId = created.sessionId;
      } catch (error) {
        console.warn(
          `[DshRuntime] Failed to create replacement DSH session during reset for ${sessionId}:`,
          error,
        );
      }
    }

    let dividerMessage: CoworkMessage | null = null;
    this.store.runSessionTransaction(() => {
      assertIdle();
      this.store.updateSession(sessionId, {
        claudeSessionId: nextDshSessionId ? formatStoredDshSessionId(nextDshSessionId) : null,
        goal: null,
        ...(session.status === 'running' ? { status: 'idle' } : {}),
      });
      this.store.deleteContinuityCapsules?.([sessionId]);
      dividerMessage = this.store.addMessage(sessionId, {
        type: 'system',
        content: '',
        metadata: {
          kind: CoworkSystemMessageKind.SessionReset,
          ...(previousDshSessionId ? { previousDshSessionId } : {}),
          ...(nextDshSessionId ? { dshSessionId: nextDshSessionId } : {}),
        },
      });
    });

    this.remoteEvidence.stopObservation(sessionId);
    // Clear ephemeral runtime state while preserving model, thinking level,
    // context window preference, and permission preset on the session.
    this.lastCancelledTurnBySession.delete(sessionId);
    this.sessionAllowedScopes.delete(sessionId);
    this.sessionUnlockedCapabilities.delete(sessionId);
    this.sessionResolvedContextTokens.delete(sessionId);
    this.sessionBoundModels.delete(sessionId);
    this.knownPlanStates.delete(sessionId);
    this.knownGoalStates.delete(sessionId);

    if (previousDshSessionId) {
      this.trackInternalDshSessionId(previousDshSessionId);
      this.externalSessionSync?.stopPassiveFollow(previousDshSessionId);
      this.dshToCoworkSession.delete(previousDshSessionId);
      this.liveProjectionsByDshSession.delete(previousDshSessionId);
      this.liveDshSessionIds.delete(previousDshSessionId);
    }

    if (previousDshSessionId) {
      // Persist exclusion and remove retired DSH transcript files on disk so a
      // subsequent restart cannot re-ingest the old DSH session as an external
      // sidebar session. Full history remains preserved in `cowork_messages`.
      this.externalSessionSync?.excludeDshSession(
        previousDshSessionId,
        LocalDshExcludedReason.SessionReset,
        { coworkSessionId: sessionId },
      );
      void this.deleteRetiredDshSessionFiles(previousDshSessionId);
    }

    if (nextDshSessionId) {
      this.dshToCoworkSession.set(nextDshSessionId, sessionId);
      this.externalSessionSync?.stopPassiveFollow(nextDshSessionId);
      this.externalSessionSync?.recordLocalBinding(
        sessionId,
        nextDshSessionId,
        session.scheduledTaskId
          ? CoworkSessionSource.Scheduled
          : session.imPlatform
            ? CoworkSessionSource.Im
            : (session.source ?? CoworkSessionSource.Desktop),
      );
    } else if (!previousDshSessionId) {
      this.externalSessionSync?.handleCoworkSessionDeleted(sessionId);
    }

    if (dividerMessage) {
      this.emit('message', sessionId, dividerMessage);
    }

    this.emit('contextUsageUpdate', sessionId, {
      sessionId,
      usedTokens: 0,
      percent: 0,
      status: 'normal',
      updatedAt: Date.now(),
    });

    console.log(
      `[DshRuntime] Reset context in-place for session=${sessionId} oldDsh=${previousDshSessionId ?? 'none'} newDsh=${nextDshSessionId ?? 'lazy'}`,
    );

    return { previousDshSessionId, nextDshSessionId };
  }

  onSessionDeleted(sessionId: string): void {
    const dshSessionIds = new Set<string>();
    const existingDshId = this.resolveExistingDshSessionId(sessionId);
    if (existingDshId) dshSessionIds.add(existingDshId);
    for (const [dshId, ownerId] of this.dshToCoworkSession.entries()) {
      if (ownerId === sessionId) dshSessionIds.add(dshId);
    }

    this.remoteEvidence.stopObservation(sessionId);
    this.stopSession(sessionId);
    // CoworkStore.deleteSessionRows already committed safe deletion receipts
    // into local_dsh_session_deletions (preserving retained journals and shared
    // or case-alias references); delegate disk cleanup through that single path.
    this.externalSessionSync?.handleCoworkSessionDeleted(sessionId);
    void this.sideChatManager?.deleteSideChatsForParent(sessionId).catch((): void => undefined);
    this.lastCancelledTurnBySession.delete(sessionId);
    this.sessionAllowedScopes.delete(sessionId);
    this.sessionPermissionPresets.delete(sessionId);
    this.sessionUnlockedCapabilities.delete(sessionId);
    this.sessionThinkingLevels.delete(sessionId);
    this.sessionContextWindows.delete(sessionId);
    this.sessionResolvedContextTokens.delete(sessionId);
    this.sessionBoundModels.delete(sessionId);
    this.knownPlanStates.delete(sessionId);
    this.knownGoalStates.delete(sessionId);

    for (const dshSessionId of dshSessionIds) {
      this.dshToCoworkSession.delete(dshSessionId);
      this.liveProjectionsByDshSession.delete(dshSessionId);
      this.liveDshSessionIds.delete(dshSessionId);
    }
    if (!this.externalSessionSync) {
      for (const dshSessionId of dshSessionIds) {
        if (isSafeDshSessionDirName(dshSessionId)) {
          void this.hostManager.deleteSessionFiles(dshSessionId).catch((): void => undefined);
        }
      }
    }
  }

  // ── Internal Turn & Stream Lifecycle ───────────────────────────────────────

  getRecoveryTask(sessionId: string): DshSessionRecovery | null {
    const starting = this.startingTurns.get(sessionId);
    if (starting?.messageId) return { since: starting.since, messageId: starting.messageId, phase: DshRecoveryPhase.Pending };
    const turn = this.activeTurns.get(sessionId);
    if (!turn?.userMessageId) return null;
    return { since: turn.startedAt, messageId: turn.userMessageId,
      phase: turn.admission ? DshRecoveryPhase.Checking : DshRecoveryPhase.Waiting };
  }

  private retryContext(options: CoworkContinueOptions): Record<string, unknown> | undefined {
    if (options.submissionOwner === undefined) return undefined;
    const stagedImageCount = options.stagedAttachments?.filter(
      item => item.kind === StagedAttachmentKind.Image,
    ).length ?? 0;
    const imageAttachmentCount = options.imageAttachments !== undefined || stagedImageCount > 0
      ? (options.imageAttachments?.length ?? 0) + stagedImageCount
      : undefined;
    return {
      skillIds: options.messageSkillIds, kitIds: options.kitIds, kitReferences: options.kitReferences,
      resolvedKitCapabilities: options.resolvedKitCapabilities, submissionOwner: options.submissionOwner,
      editContext: { skillIds: options.skillIds, mediaSelection: options.mediaSelection, workflowKind: options.workflowKind,
        imageAttachmentCount,
        mediaReferences: toPersistedMediaReferences(options.mediaReferences, options.imageAttachments) },
    };
  }

  private setDeliveryOutcome(sessionId: string, messageId: string | undefined, outcome: DshDeliveryOutcome): boolean {
    if (!messageId) return false;
    const message = this.store.getMessage?.(sessionId, messageId) ?? this.store.getLatestUserMessage?.(sessionId);
    if (message?.id !== messageId || message.metadata?.submissionOwner === undefined) return false;
    this.store.updateMessageContent(sessionId, message.id, message.content, { ...message.metadata, dshDelivery: outcome });
    this.emit('messageUpdate', sessionId, message.id, message.content, { dshDelivery: outcome });
    return true;
  }

  ensureReadyClientForSideChat(): Promise<DshTypertClient> {
    return this.ensureReadyClient();
  }

  async resolveAttachmentPreUploadTarget(coworkSessionId: string): Promise<{
    dshSessionId: string;
    uploader: DshTypertClient;
  } | null> {
    const dshSessionId = this.resolveExistingDshSessionId(coworkSessionId);
    if (!dshSessionId || !this.hostManager.isReady()) return null;
    const client = this.hostManager.getClient();
    if (!client || !client.isConnected()) return null;
    return { dshSessionId, uploader: client };
  }

  async readDurableSessionAttachment(
    coworkSessionId: string,
    attachment: Record<string, unknown>,
  ): Promise<{ data?: string; mediaType?: string } | null> {
    const dshSessionId = this.resolveExistingDshSessionId(coworkSessionId);
    if (!dshSessionId) return null;
    const client = await this.ensureReadyClient();
    const res = await client.readSessionAttachment(dshSessionId, attachment);
    if (!res?.data) return null;
    const mediaType = typeof res.attachment?.mediaType === 'string'
      ? res.attachment.mediaType
      : typeof attachment.mediaType === 'string'
        ? attachment.mediaType
        : undefined;
    return { data: res.data, mediaType };
  }

  private async ensureReadyClient(signal?: AbortSignal): Promise<DshTypertClient> {
    signal?.throwIfAborted();
    if (!this.hostManager.isReady()) {
      const starting = this.hostManager.start();
      await (signal ? untilAborted(starting, signal) : starting);
    }
    const client = this.hostManager.getClient();
    this.ensureClientWaterfallHandlers(client);
    return client;
  }

  syncHostConnection(): void {
    if (!this.hostManager.isReady()) return;
    try {
      const client = this.hostManager.getClient();
      this.ensureClientWaterfallHandlers(client);
    } catch {
      // Host may have transitioned out of ready between checks.
    }
  }

  private ensureClientWaterfallHandlers(client: DshTypertClient): void {
    if (this.wiredClient === client) {
      this.startProjectionControlStream(client);
      return;
    }
    for (const unwire of this.unwireClientHandlers) unwire();
    this.unwireClientHandlers = [];
    this.stopProjectionControlStream();
    this.wiredClient = client;
    this.turnEvidenceCapable = undefined;
    this.receiptCapable = undefined;
    this.emit(CoworkRuntimeLifecycleEvent.GatewayReady);
    clearTimeout(this.capabilityRetry);
    this.capabilityProbe = undefined;
    if (typeof client.supportsWaterfallReceipts === 'function') void this.probeClientCapabilities(client);

    if (typeof client.onWaterfall === 'function') {
      this.unwireClientHandlers.push(
        client.onWaterfall('approval/request', (evt) => this.handleHostWaterfall('approval', evt)),
        client.onWaterfall('user-questions/request', (evt) => this.handleHostWaterfall('user-questions', evt)),
      );
    }

    if (typeof client.on === 'function' && typeof client.off === 'function') {
      const onGoalActivationChanged = (payload: unknown) => {
        if (!payload || typeof payload !== 'object') return;
        const rec = payload as {
          sessionId?: unknown;
          goal?: { activation?: unknown };
        };
        if (typeof rec.sessionId !== 'string') return;
        const coworkSessionId = this.resolveCoworkSessionIdForDshSession(rec.sessionId);
        if (!coworkSessionId) return;
        const activation = rec.goal?.activation === CoworkGoalActivation.Armed
          ? CoworkGoalActivation.Armed
          : CoworkGoalActivation.Disarmed;
        const turn = this.activeTurns.get(coworkSessionId);
        if (turn) {
          if (activation === CoworkGoalActivation.Armed) {
            turn.goalArmed = true;
          } else {
            turn.goalArmed = false;
            if (turn.waitingForNextGoalRound) {
              turn.waitingForNextGoalRound = false;
              turn.disarmedBetweenRounds = true;
              turn.abortController.abort(new Error('Goal disarmed between rounds'));
            }
          }
          if (turn.currentGoal && turn.currentGoal.activation !== activation) {
            turn.currentGoal = { ...turn.currentGoal, activation };
          }
        }
        const known = turn?.currentGoal
          ?? this.knownGoalStates.get(coworkSessionId)
          ?? this.store.getSession(coworkSessionId, 0)?.goal
          ?? null;
        if (known && known.activation !== activation) {
          const updated: CoworkGoal = { ...known, activation };
          this.knownGoalStates.set(coworkSessionId, updated);
          this.emit('goalUpdate', coworkSessionId, updated);
        } else if (!rec.goal && known) {
          // Goal cleared; `goal/change` or `goal` projection clears the record.
          const updated: CoworkGoal = { ...known, activation: CoworkGoalActivation.Disarmed };
          this.knownGoalStates.set(coworkSessionId, updated);
          this.emit('goalUpdate', coworkSessionId, updated);
        }
      };
      const onConnected = () => {
        if (this.wiredClient === client) {
          this.startProjectionControlStream(client);
        }
      };
      client.on('remote:goal/activation-changed', onGoalActivationChanged);
      client.on('connected', onConnected);
      this.unwireClientHandlers.push(() => {
        client.off('remote:goal/activation-changed', onGoalActivationChanged);
        client.off('connected', onConnected);
      });
    }

    this.startProjectionControlStream(client);
    this.externalSessionSync?.attachClient(client);
  }

  private resolveCoworkSessionIdForDshSession(dshSessionId: string): string | null {
    const mapped = this.dshToCoworkSession.get(dshSessionId);
    if (mapped) return mapped;
    const stored = this.store.getSessionIdByClaudeSessionId?.(formatStoredDshSessionId(dshSessionId));
    if (stored) {
      this.dshToCoworkSession.set(dshSessionId, stored);
      return stored;
    }
    return null;
  }

  private emitContextUsageFromLiveProjection(dshSessionId: string): void {
    const cached = this.liveProjectionsByDshSession.get(dshSessionId);
    if (!cached) return;
    const coworkSessionId = this.resolveCoworkSessionIdForDshSession(dshSessionId);
    if (!coworkSessionId) return;
    const usage = extractContextUsageFromProjections(
      coworkSessionId,
      dshSessionId,
      { values: cached },
      this.resolveContextWindowOverride(coworkSessionId),
    );
    if (usage) {
      this.emit('contextUsageUpdate', coworkSessionId, usage);
    }
  }

  private refreshLiveGoalActivation(
    client: DshTypertClient | null,
    dshSessionId: string,
    coworkSessionId: string,
  ): void {
    if (!client || typeof client.getGoal !== 'function') return;
    void client.getGoal(dshSessionId).then((view) => {
      if (this.wiredClient !== client) return;
      if (view === undefined || view === null) return;
      const goal = extractGoalFromDshPayload(view);
      if (!goal) return;
      const previous = this.knownGoalStates.get(coworkSessionId);
      if (previous && previous.id === goal.id && previous.revision === goal.revision && previous.activation === goal.activation) {
        return;
      }
      this.knownGoalStates.set(coworkSessionId, goal);
      const turn = this.activeTurns.get(coworkSessionId);
      if (turn) {
        turn.currentGoal = goal;
        turn.goalArmed = goal.activation === CoworkGoalActivation.Armed;
      }
      this.emit('goalUpdate', coworkSessionId, goal);
    }).catch((): void => undefined);
  }

  private applyProjectedGoalValue(
    dshSessionId: string,
    rawGoal: unknown,
    isBaseline: boolean,
  ): void {
    const coworkSessionId = this.resolveCoworkSessionIdForDshSession(dshSessionId);
    if (!coworkSessionId) return;
    if (rawGoal === null) {
      const prev = this.knownGoalStates.get(coworkSessionId);
      if (prev) {
        this.knownGoalStates.set(coworkSessionId, null);
        this.store.updateSession(coworkSessionId, { goal: null });
        this.emit('goalUpdate', coworkSessionId, null);
      } else if (prev === undefined) {
        this.knownGoalStates.set(coworkSessionId, null);
      }
      return;
    }
    const prev = this.knownGoalStates.get(coworkSessionId);
    const turn = this.activeTurns.get(coworkSessionId);
    const preservedActivation = turn?.goalArmed
      ? CoworkGoalActivation.Armed
      : (prev?.activation ?? CoworkGoalActivation.Disarmed);
    const goal = extractGoalFromDshPayload(rawGoal, preservedActivation);
    if (!goal) return;
    const unchanged = prev
      && prev.id === goal.id
      && prev.revision === goal.revision
      && prev.status === goal.status
      && prev.objective === goal.objective
      && prev.continuationTurns === goal.continuationTurns
      && prev.maxGoalRounds === goal.maxGoalRounds
      && prev.lastStatusNote === goal.lastStatusNote
      && prev.activation === goal.activation;
    if (!unchanged) {
      this.persistAndEmitGoal(coworkSessionId, goal);
    }
    if (isBaseline && goal.status === CoworkGoalStatus.Active) {
      this.refreshLiveGoalActivation(this.wiredClient, dshSessionId, coworkSessionId);
    }
  }

  private applyProjectionControlFrame(frame: DshSessionControlFrame): void {
    if (frame.type === DshSessionControlFrameType.Baseline) {
      const projections = asPlainRecord(frame.value?.projections);
      this.liveDshSessionIds.clear();
      if (projections) {
        for (const [dshSessionId, block] of Object.entries(projections)) {
          this.liveDshSessionIds.add(dshSessionId);
          const blockRec = asPlainRecord(block);
          const values = asPlainRecord(blockRec?.values);
          if (typeof values?.title === 'string') {
            this.externalSessionSync?.handleTitleProjection(dshSessionId, values.title, {
              isBaseline: true,
              seq: typeof blockRec?.asOfSeq === 'number' ? blockRec.asOfSeq : undefined,
            });
          }
          if (values && 'goal' in values) {
            this.applyProjectedGoalValue(dshSessionId, values.goal, true);
          }
          if (values && 'plan' in values) {
            const coworkSessionId = this.resolveCoworkSessionIdForDshSession(dshSessionId);
            const plan = parseDshPlanProjection(values.plan);
            if (coworkSessionId && plan) {
              this.updateKnownPlanState(coworkSessionId, plan);
            }
          }
          if (this.cacheContextUsageProjectionValues(dshSessionId, values)) {
            this.emitContextUsageFromLiveProjection(dshSessionId);
          }
        }
      }
      // Any session no longer in the live host set cannot remain armed (e.g. after DSH restart or reaping).
      for (const [coworkSessionId, known] of this.knownGoalStates.entries()) {
        if (!known || known.activation !== CoworkGoalActivation.Armed) continue;
        const nativeId = this.resolveExistingDshSessionId(coworkSessionId);
        if (!nativeId || !this.liveDshSessionIds.has(nativeId)) {
          const disarmed: CoworkGoal = { ...known, activation: CoworkGoalActivation.Disarmed };
          this.knownGoalStates.set(coworkSessionId, disarmed);
          this.emit('goalUpdate', coworkSessionId, disarmed);
        }
      }
      return;
    }

    if (frame.type === DshSessionControlFrameType.Projection) {
      if (typeof frame.sessionId !== 'string' || !Array.isArray(frame.changes)) return;
      this.liveDshSessionIds.add(frame.sessionId);
      const updates: Record<string, unknown> = {};
      let relevantChanged = false;
      for (const entry of frame.changes) {
        if (!entry || typeof entry.key !== 'string') continue;
        if (entry.key === 'title') {
          this.externalSessionSync?.handleTitleProjection(frame.sessionId, entry.val, { isBaseline: false, seq: frame.seq });
        } else if (entry.key === 'goal') {
          this.applyProjectedGoalValue(frame.sessionId, entry.val, false);
        } else if (entry.key === 'plan') {
          const coworkSessionId = this.resolveCoworkSessionIdForDshSession(frame.sessionId);
          const plan = parseDshPlanProjection(entry.val);
          if (coworkSessionId && plan) {
            this.updateKnownPlanState(coworkSessionId, plan);
          }
        }
        if (CONTEXT_USAGE_PROJECTION_KEYS.has(entry.key)) {
          updates[entry.key] = entry.val;
          relevantChanged = true;
        }
      }
      if (!relevantChanged) return;
      this.cacheContextUsageProjectionValues(frame.sessionId, updates);
      this.emitContextUsageFromLiveProjection(frame.sessionId);
    }
  }

  private startProjectionControlStream(client: DshTypertClient): void {
    if (typeof client.observeSessionControl !== 'function') return;
    if (this.controlStreamRunning && this.controlStreamClient === client) return;

    this.stopProjectionControlStream();
    const abortController = new AbortController();
    this.controlStreamAbort = abortController;
    this.controlStreamClient = client;
    this.controlStreamRunning = true;

    void (async () => {
      try {
        for await (const frame of client.observeSessionControl(abortController.signal)) {
          if (abortController.signal.aborted) break;
          this.applyProjectionControlFrame(frame);
        }
      } catch (error) {
        if (!abortController.signal.aborted && !isContextUsageTimeoutError(error)) {
          console.debug('[DshRuntime] session/control projection stream ended:', error);
        }
      } finally {
        if (this.controlStreamAbort === abortController) {
          this.controlStreamAbort = null;
          this.controlStreamClient = null;
          this.controlStreamRunning = false;
          if (
            !abortController.signal.aborted
            && this.wiredClient === client
            && typeof client.isConnected === 'function'
            && client.isConnected()
          ) {
            this.controlReconnectTimer = setTimeout(() => {
              this.controlReconnectTimer = null;
              if (this.wiredClient === client) {
                this.startProjectionControlStream(client);
              }
            }, PROJECTION_CONTROL_RECONNECT_DELAY_MS);
          }
        }
      }
    })();
  }

  private stopProjectionControlStream(): void {
    if (this.controlReconnectTimer) {
      clearTimeout(this.controlReconnectTimer);
      this.controlReconnectTimer = null;
    }
    if (this.controlStreamAbort) {
      this.controlStreamAbort.abort();
      this.controlStreamAbort = null;
    }
    this.controlStreamClient = null;
    this.controlStreamRunning = false;
    this.liveProjectionsByDshSession.clear();
    this.liveDshSessionIds.clear();
  }

  private handleHostWaterfall(
    kind: 'approval' | 'user-questions',
    evt: DshWaterfallEvent,
  ): Promise<DshWaterfallOutcome> {
    if (evt.signal.aborted) return Promise.resolve(cancelledInteraction(kind));
    const sideChatOwner = this.sideChatManager?.resolveSideChatOwner(evt.agentId);
    if (sideChatOwner && this.sideChatManager) {
      return this.sideChatManager.handleWaterfall(
        kind,
        evt,
        sideChatOwner,
        (toolName, rawRequest, callId, parentSessionId) => this.enrichApprovalToolInput(
          toolName,
          rawRequest,
          callId ? this.hostManager.consumeApprovalCallContext?.(callId) : undefined,
          parentSessionId,
        ),
      );
    }

    const coworkSessionId = this.dshToCoworkSession.get(evt.agentId)
      ?? this.subagentSessions?.getOwningSessionId(evt.agentId);
    if (!coworkSessionId) {
      return Promise.resolve({ kind: 'next' });
    }

    // When a turn is driven by an external DSH client (e.g., dsh-pocket),
    // yield approval / question waterfalls so the driving client handles them.
    if (
      !this.activeTurns.has(coworkSessionId)
      && (
        this.externalSessionSync?.hasActivePassiveFollow(evt.agentId)
        || this.externalSessionSync?.hasActivePassiveFollowForCoworkSession(coworkSessionId)
      )
    ) {
      return Promise.resolve({ kind: 'next' });
    }

    const requestId = `${kind === 'approval' ? DSH_APPROVAL_REQUEST_ID_PREFIX : DSH_QUESTION_REQUEST_ID_PREFIX}${evt.eventId}`;
    const toolName = kind === 'approval'
      ? String(evt.request.toolName ?? 'tool')
      : ASK_USER_QUESTION_TOOL_NAME;
    const callId = typeof evt.request.callId === 'string' ? evt.request.callId : null;
    const nativeApproval = kind === 'approval' && callId ? this.hostManager.consumeApprovalCallContext?.(callId) : undefined;
    if (kind === 'approval' && !nativeApproval?.requiresPluginApproval && this.activeTurns.get(coworkSessionId)?.autoApprove) {
      return Promise.resolve({ kind: 'result', value: 'allowed-once' });
    }
    const toolInput = kind === 'approval'
      ? this.enrichApprovalToolInput(
          toolName,
          evt.request,
          nativeApproval,
          coworkSessionId,
        )
      : evt.request;
    const permissionRequest: PermissionRequest = {
      requestId,
      toolName,
      toolInput,
      toolUseId: callId,
    };

    return new Promise<DshWaterfallOutcome>((resolve) => {
      const pending: PendingInteraction = {
        localOnly: false,
        requestId,
        coworkSessionId,
        dshSessionId: evt.agentId,
        kind,
        request: permissionRequest,
        resolve,
      };
      this.pendingInteractions.set(requestId, pending);
      const turn = this.activeTurns.get(coworkSessionId);
      if (turn) {
        turn.awaitingInteractionResume = true;
      }
      const register = (): boolean => this.remoteDecisions()?.register({
        request: permissionRequest, event: evt, sessionId: coworkSessionId, nativeApproval,
        resolve: outcome => {
          if (this.pendingInteractions.get(requestId) !== pending) return;
          this.pendingInteractions.delete(requestId);
          pending.resolve(outcome);
          this.emit('permissionResolved', coworkSessionId, requestId);
        },
      }, kind, turn?.requestId) ?? false;
      const offer = (localReason?: string) => {
        if (evt.signal.aborted || this.pendingInteractions.get(requestId) !== pending) return;
        try { pending.localOnly = Boolean(localReason) || !register(); }
        catch {
          // Registration did not return a live dispatcher. Only the original waterfall can resume it.
          pending.localOnly = true;
          localReason = 'registration_error';
          console.warn('[DSH] Could not register remote interaction', { sessionId: coworkSessionId, requestId });
        }
        if (pending.localOnly) console.debug('[DSH] Keeping interaction on desktop', {
          sessionId: coworkSessionId, requestId, kind, hasCallId: Boolean(callId), reason: localReason ?? 'registration_declined',
        });
        this.emit('permissionRequest', coworkSessionId, permissionRequest);
      };

      const onAbort = () => {
        // A previous Host connection can still abort after this ID has been reused.
        if (this.pendingInteractions.get(requestId) !== pending) return;
        this.decisions?.cancel(requestId);
        this.pendingInteractions.delete(requestId);
        resolve(cancelledInteraction(kind));
        this.emit('permissionResolved', coworkSessionId, requestId);
      };
      evt.signal.addEventListener('abort', onAbort, { once: true });

      if (!canRegisterDshInteraction(this.dualConfiguration, kind)) { offer('capability_disabled'); return; }
      if (!this.supportsDualApproval() || !turn?.requestId) { offer('runtime_or_turn_unavailable'); return; }
      const child = evt.agentId !== turn.dshSessionId ? this.subagentSessions?.getRemoteBinding?.(evt.agentId) : undefined;
      if (evt.agentId !== turn.dshSessionId && (child?.remoteRequestId !== turn.requestId || child.rootCoworkSessionId !== coworkSessionId)) {
        offer('child_binding_mismatch'); return;
      }
      void this.remoteEvidence.ownsInteraction(coworkSessionId, turn.requestId, evt.agentId, kind === 'user-questions' ? 'ask_user_question' : toolName, callId)
        .then(owned => offer(owned && this.activeTurns.get(coworkSessionId) === turn ? undefined : 'unverified_turn'),
          () => offer('ownership_check_failed'));
    });
  }

  private enrichApprovalToolInput(
    toolName: string,
    rawRequest: Record<string, unknown>,
    cached: DshApprovalCallContext | null | undefined,
    coworkSessionId: string,
  ): Record<string, unknown> {
    const rawArgs = cached?.args ?? {};
    const rawReason = typeof rawRequest.reason === 'string' ? rawRequest.reason.trim() : '';

    // Extract shell command from cached args first; fall back to parsing DSH/guard reason string.
    let command = extractShellCommandFromArgs(rawArgs).trim();
    if (!command && rawReason) {
      const reasonCmdMatch = /requires confirmation \([^)]+\):\s*([\s\S]+)$/i.exec(rawReason);
      if (reasonCmdMatch?.[1]) {
        command = reasonCmdMatch[1].trim();
      }
    }

    const description = (
      (typeof rawArgs.justification === 'string' && rawArgs.justification.trim())
      || (typeof rawArgs.description === 'string' && rawArgs.description.trim())
      || ''
    );
    const filePath = (
      (typeof rawArgs.file_path === 'string' && rawArgs.file_path.trim())
      || (typeof rawArgs.path === 'string' && rawArgs.path.trim())
      || (typeof rawArgs.target_path === 'string' && rawArgs.target_path.trim())
      || ''
    );
    const workdir = (
      (typeof rawArgs.workdir === 'string' && rawArgs.workdir.trim())
      || (typeof rawArgs.cwd === 'string' && rawArgs.cwd.trim())
      || ''
    );
    const sandboxPermissions = typeof rawArgs.sandbox_permissions === 'string'
      ? rawArgs.sandbox_permissions.trim()
      : '';

    const danger = command
      ? analyzeCommandDanger(command)
      : {
          level: 'safe' as const,
          reason: '' as const,
          matchedSnippet: '',
          matchedLineNumber: 0,
          isEmbeddedInScript: false,
        };
    let dangerReason: string = danger.reason;
    if (!dangerReason && rawReason) {
      const parsedReason = /requires confirmation \(([^)]+)\)/i.exec(rawReason);
      if (parsedReason?.[1]) {
        dangerReason = parsedReason[1].trim();
      }
    }
    const dangerLevel = danger.level !== 'safe'
      ? danger.level
      : (rawReason.toLowerCase().startsWith('destructive command')
        ? 'destructive'
        : rawReason.toLowerCase().startsWith('potentially dangerous')
          ? 'caution'
          : 'safe');

    const approvalScopeKey = buildApprovalScopeKey(toolName, rawArgs, dangerReason);
    const permissionPreset = cached?.permissionPreset ?? this.getEffectivePermissionPreset(coworkSessionId);

    return {
      ...rawRequest,
      ...rawArgs,
      ...(command ? { command } : {}),
      ...(description ? { description } : {}),
      ...(filePath ? { filePath } : {}),
      ...(workdir ? { workdir } : {}),
      ...(sandboxPermissions ? { sandboxPermissions } : {}),
      ...(rawReason ? { reason: rawReason } : {}),
      dangerLevel,
      ...(dangerReason ? { dangerReason } : {}),
      ...(danger.matchedSnippet ? { dangerSnippet: danger.matchedSnippet } : {}),
      ...(danger.matchedLineNumber > 0 ? { dangerLineNumber: danger.matchedLineNumber } : {}),
      ...(danger.isEmbeddedInScript ? { isEmbeddedInScript: true } : {}),
      approvalScopeKey,
      permissionPreset,
    };
  }

  private cancelPendingInteractionsForSession(coworkSessionId: string): void {
    for (const [requestId, pending] of [...this.pendingInteractions.entries()]) {
      if (pending.coworkSessionId !== coworkSessionId) continue;
      this.decisions?.cancel(requestId);
      this.pendingInteractions.delete(requestId);
      pending.resolve(cancelledInteraction(pending.kind));
      this.emit('permissionResolved', coworkSessionId, requestId);
    }
  }

  private safeGetSessionProjections(
    client: Pick<DshTypertClient, 'getSessionProjections'>,
    dshSessionId: string,
  ): Promise<Record<string, unknown> | null> {
    if (typeof client.getSessionProjections !== 'function') {
      return Promise.resolve(null);
    }
    return client.getSessionProjections(dshSessionId).catch((): null => null);
  }

  resolveExistingDshSessionId(coworkSessionId: string): string | null {
    const active = this.activeTurns.get(coworkSessionId);
    if (active) return active.dshSessionId;
    const storedId = this.store.getClaudeSessionId
      ? this.store.getClaudeSessionId(coworkSessionId)
      : this.store.getSession(coworkSessionId, 0)?.claudeSessionId;
    if (storedId && isDshBackedSessionId(storedId)) {
      const dshSessionId = stripDshSessionPrefix(storedId);
      this.dshToCoworkSession.set(dshSessionId, coworkSessionId);
      return dshSessionId;
    }
    return null;
  }

  private async runTurn(
    sessionId: string,
    prompt: string,
    params: {
      isContinue: boolean;
      fileBaseline?: Promise<void>;
      imSessionTitle?: string;
      imDeliveryInstruction?: string;
      remoteTurn?: CoworkStartOptions['remoteTurn'];
      beforeImDispatch?: CoworkStartOptions['beforeImDispatch'];
      localTurnEvidence?: CoworkStartOptions['localTurnEvidence'];
      retryContext?: Record<string, unknown>;
      requestId?: string;
      onAccepted?: () => void;
      workbenchTurn?: CoworkContinueOptions['workbenchTurn'];
      checkAccount?: () => void;
      skipInitialUserMessage?: boolean;
      userMessageContent?: string;
      skillIds?: string[];
      messageSkillIds?: string[];
      selectedTextSnippets?: CoworkStartOptions['selectedTextSnippets'];
      browserAnnotations?: CoworkStartOptions['browserAnnotations'];
      systemPrompt?: string;
      collaborationMode?: CoworkCollaborationMode;
      skipTodoUpdates?: boolean;
      confirmationMode: 'modal' | 'text';
      autoApprove?: boolean;
      imageAttachments?: CoworkStartOptions['imageAttachments'];
      stagedAttachments?: CoworkStagedAttachmentInput[];
      mediaInstruction?: string;
      bindMediaTurn?: () => void;
      mediaReferences?: CoworkStartOptions['mediaReferences'];
      localMediaAttachments?: CoworkStartOptions['localMediaAttachments'];
      agentId?: string;
      workspaceRoot?: string;
    },
  ): Promise<void> {
    if (params.remoteTurn && (!params.requestId || isGoalCommandPrompt(prompt) || isPlanCommandPrompt(prompt))) {
      throw new Error('This command cannot be admitted as a remote prompt.');
    }
    this.messageEditing?.assertCanSend(sessionId, params.requestId);
    if (this.desktopStops.isPending(sessionId)) throw new Error(t('dshStopAwaitingConfirmation'));
    const requestId = params.requestId || randomUUID();
    const desktopMessageId = params.isContinue ? desktopSubmissionMessageId(requestId) : undefined;
    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Cowork session "${sessionId}" not found`);
    }
    assertAgentSettingsLocalWriteAllowed(session.agentId || 'main');

    const isolatedScheduledRun = !params.isContinue && Boolean(session.scheduledTaskId);
    if (isolatedScheduledRun && (this.startingTurns.has(sessionId) || this.activeTurns.has(sessionId))) {
      throw new Error(t('scheduledConversationBusy'));
    }
    const abortController = new AbortController();
    const previous = this.startingTurns.get(sessionId);
    if (previous) {
      previous.notDispatched?.();
      previous.controller.abort(new Error('Replaced by newer turn'));
      this.setDeliveryOutcome(sessionId, previous.messageId, DshDeliveryOutcome.Cancelled);
    }
    const starting = { controller: abortController, since: Date.now(), notDispatched: params.localTurnEvidence?.notDispatched, messageId: undefined as string | undefined };
    this.startingTurns.set(sessionId, starting);
    let waitingForOwner = false;
    let markedRunningBeforeTurn = false;
    const clearStartingAbort = () => {
      if (this.startingTurns.get(sessionId) === starting) {
        this.startingTurns.delete(sessionId);
      }
    };

    try {
      const pendingCancel = this.pendingCancels.get(sessionId);
      const hadPriorCancel = Boolean(pendingCancel);
      if (pendingCancel) {
        await pendingCancel;
      }
      if (abortController.signal.aborted) return;

      // Capture pre-existing messages BEFORE persisting the new prompt so fresh
      // sessions are never mistaken for migrated OpenClaw sessions. When the caller
      // already saved the current turn's initial user message (`skipInitialUserMessage`),
      // exclude that trailing message from prior history.
      const rawSessionMessages = [...(session.messages ?? [])];
      const priorMessages = params.skipInitialUserMessage && rawSessionMessages.at(-1)?.type === 'user'
        ? rawSessionMessages.slice(0, -1)
        : rawSessionMessages;

      // Create the per-turn W3C trace ID used by OpenClawTokenProxy and
      // CoworkTurnUsageService to correlate every LLM request and settle credits.
      const llmTrace = createCoworkLlmTrace();
      let turnUserMessage: CoworkMessage | null = null;

      const persistedContent = params.userMessageContent !== undefined
        ? params.userMessageContent
        : prompt;
      const localMediaAttachments = params.localMediaAttachments?.length
        ? params.localMediaAttachments
        : undefined;
      const selectedTextSnippets = params.selectedTextSnippets?.length
        ? params.selectedTextSnippets
        : undefined;
      const browserAnnotations = params.browserAnnotations?.length
        ? params.browserAnnotations
        : undefined;
      const stagedImagePreviews = !localMediaAttachments
        ? buildInitialStagedImagePreviews(params.stagedAttachments)
        : undefined;
      const legacyImagePreviews = !localMediaAttachments && params.imageAttachments?.length
        ? buildCoworkImageAttachmentPreviews(params.imageAttachments)
        : undefined;
      const combinedInitialPreviews = [
        ...(legacyImagePreviews ?? []),
        ...(stagedImagePreviews ?? []),
      ];
      const imageAttachmentPreviews = combinedInitialPreviews.length > 0
        ? combinedInitialPreviews
        : undefined;
      const editMetadata = imageEditMessageMetadata(params.mediaReferences);
      const hasPersistableUserMessage = persistedContent.trim().length > 0
        || Boolean(localMediaAttachments?.length)
        || Boolean(imageAttachmentPreviews?.length)
        || Boolean(params.stagedAttachments?.length)
        || Boolean(editMetadata.imageEdits?.length)
        || Boolean(selectedTextSnippets?.length)
        || Boolean(browserAnnotations?.length);

      if (!params.skipInitialUserMessage && hasPersistableUserMessage) {
        const userMetadata: Record<string, unknown> = {
          ...params.retryContext,
          llmTrace,
          requestId,
          ...(params.workbenchTurn ? { workbenchRequestKey: params.workbenchTurn.requestKey } : {}),
          ...editMetadata,
          ...(localMediaAttachments ? { localMediaAttachments } : {}),
          ...(imageAttachmentPreviews ? { imageAttachmentPreviews } : {}),
          ...(params.stagedAttachments?.length ? recoveredSteerMetadata(this.store.remote, sessionId, desktopMessageId, imageAttachmentPreviews) : {}),
          ...(selectedTextSnippets ? { selectedTextSnippets } : {}),
          ...(browserAnnotations ? { browserAnnotations } : {}),
        };
        turnUserMessage = this.store.addMessage(sessionId, {
          type: 'user',
          content: persistedContent,
          metadata: userMetadata,
        }, undefined, desktopMessageId ? { id: desktopMessageId } : undefined);
        this.emit('message', sessionId, turnUserMessage);
      } else {
        turnUserMessage = this.store.getLatestUserMessage?.(sessionId)
          ?? [...rawSessionMessages].reverse().find((m) => m.type === 'user')
          ?? null;
        if (turnUserMessage) {
          const mergedMetadata: Record<string, unknown> = {
            ...(turnUserMessage.metadata ?? {}),
            ...params.retryContext,
            ...(turnUserMessage.metadata?.dshDelivery ? { dshDelivery: null } : {}),
            llmTrace,
            requestId,
          };
          this.store.updateMessageContent(sessionId, turnUserMessage.id, turnUserMessage.content, mergedMetadata);
          if (turnUserMessage.metadata?.dshDelivery) {
            this.emit('messageUpdate', sessionId, turnUserMessage.id, turnUserMessage.content, { dshDelivery: null });
          }
          turnUserMessage = { ...turnUserMessage, metadata: mergedMetadata };
        }
      }

      starting.messageId = turnUserMessage?.id;
      waitingForOwner = !this.hostManager.isReady();
      if (waitingForOwner) {
        this.store.updateSession(sessionId, { status: CoworkSessionStatusValue.Running });
        this.emit('sessionStatus', sessionId, CoworkSessionStatusValue.Running);
        markedRunningBeforeTurn = true;
      }
      const client = await this.ensureReadyClient(abortController.signal).catch((error): null => {
        if (!abortController.signal.aborted) throw error;
        return null;
      });
      if (!client || abortController.signal.aborted) return;
      waitingForOwner = false;
      params.checkAccount?.();

      // Resolve the target model before registering usage context so preset /
      // resolvedModelId headers and DSH selectModel stay completely aligned.
      const modelSelection = this.resolveModelSelection
        ? await this.resolveModelSelection(sessionId, session.modelOverride)
        : (session.modelOverride ? parseProviderModelRef(session.modelOverride) : null);
      if (abortController.signal.aborted) return;

      const latestSessionMeta = this.store.getSession(sessionId, 0);
      const effectiveModelPresetId =
        turnUserMessage?.metadata?.modelPresetId
        ?? modelSelection?.modelPresetId
        ?? latestSessionMeta?.modelPresetId
        ?? session.modelPresetId
        ?? undefined;
      const effectiveResolvedModelId =
        (typeof turnUserMessage?.metadata?.resolvedModelId === 'string'
          && turnUserMessage.metadata.resolvedModelId.trim()
          ? turnUserMessage.metadata.resolvedModelId
          : undefined)
        ?? modelSelection?.model;

      // Keep model attribution in sync across persisted usage and the live turn footer.
      if (
        turnUserMessage
        && (
          (effectiveModelPresetId && !turnUserMessage.metadata?.modelPresetId)
          || (effectiveResolvedModelId && !turnUserMessage.metadata?.resolvedModelId)
        )
      ) {
        const modelMetadata = {
          ...(effectiveModelPresetId ? { modelPresetId: effectiveModelPresetId } : {}),
          ...(effectiveResolvedModelId ? { resolvedModelId: effectiveResolvedModelId } : {}),
        };
        const attributedMetadata: Record<string, unknown> = { ...turnUserMessage.metadata, ...modelMetadata };
        this.store.updateMessageContent(sessionId, turnUserMessage.id, turnUserMessage.content, attributedMetadata);
        turnUserMessage = { ...turnUserMessage, metadata: attributedMetadata };
        this.emit('messageUpdate', sessionId, turnUserMessage.id, turnUserMessage.content, modelMetadata);
      }

      if (!modelSelection?.isDshPluginModel) {
        registerLlmUsageContext(llmTrace.traceId, sessionId, prompt, {
          title: session.title,
          modelPresetId: effectiveModelPresetId,
          resolvedModelId: effectiveResolvedModelId,
        });
      }

      // Create or reuse DSH session, applying Lazy Context Bridge when upgrading
      // a legacy OpenClaw session for the first time.
      // Scheduled runs share a local transcript, but each trigger starts with an empty model context.
      const existingDshSessionId = isolatedScheduledRun ? null : this.resolveExistingDshSessionId(sessionId);
      let dshSessionId = existingDshSessionId;
      let lazyBridgePrefix = '';
      if (!dshSessionId) {
        const previousClaudeSessionId = session.claudeSessionId;
        const staged = pendingModelBinding(this.store.remote, sessionId, previousClaudeSessionId);
        const requestedAgentPreset = session.dshAgentPreset?.trim();
        const nativeId = staged.read() ?? (await this.retryOnTransientSessionServiceUnavailable(() => client.createSession({
          cwd: params.workspaceRoot || session.cwd,
          ...(requestedAgentPreset && requestedAgentPreset !== DEFAULT_DSH_AGENT_PRESET_ID
            ? { agentPreset: requestedAgentPreset }
            : {}),
        }, abortController.signal))).sessionId;
        if (abortController.signal.aborted) return;
        params.checkAccount?.();
        if (this.store.getSession(sessionId, 0)?.claudeSessionId !== previousClaudeSessionId) throw new Error('Original session history changed');
        dshSessionId = nativeId;
        this.store.runSessionTransaction(() => {
          this.store.updateSession(sessionId, { claudeSessionId: formatStoredDshSessionId(nativeId) });
          staged.clear(nativeId);
        });
        if (isolatedScheduledRun) {
          this.sessionUnlockedCapabilities.delete(sessionId);
          if (previousClaudeSessionId && isDshBackedSessionId(previousClaudeSessionId)) {
            const previousId = stripDshSessionPrefix(previousClaudeSessionId);
            this.trackInternalDshSessionId(previousId);
            this.externalSessionSync?.excludeDshSession(
              previousId,
              LocalDshExcludedReason.ScheduledRotation,
              { coworkSessionId: sessionId },
            );
            this.dshToCoworkSession.delete(previousId);
            this.liveProjectionsByDshSession.delete(previousId);
            void this.deleteRetiredDshSessionFiles(previousId);
          }
        }

        const resetSlice = sliceMessagesAfterLastReset(priorMessages);
        const hasLegacyHistory = Boolean(
          resetSlice.messages.length > 0
          || session.goal
          || (!resetSlice.hasResetBoundary && previousClaudeSessionId && !isDshBackedSessionId(previousClaudeSessionId)),
        );
        if (!isolatedScheduledRun && hasLegacyHistory) {
          const capsule = resetSlice.hasResetBoundary ? null : (this.store.getContinuityCapsule?.(sessionId) ?? null);
          lazyBridgePrefix = buildLazyContextBridgePrefix(capsule, resetSlice.messages, session.goal);
        }
      }

      this.dshToCoworkSession.set(dshSessionId, sessionId);
      this.externalSessionSync?.stopPassiveFollow(dshSessionId);
      this.externalSessionSync?.recordLocalBinding(
        sessionId,
        dshSessionId,
        session.scheduledTaskId
          ? CoworkSessionSource.Scheduled
          : session.imPlatform
            ? CoworkSessionSource.Im
            : (session.source ?? CoworkSessionSource.Desktop),
      );
      this.externalSessionSync?.recordLocalRequestId(dshSessionId, requestId);

      const goalPrompt = isGoalCommandPrompt(prompt);
      const baseSystemPrompt = params.systemPrompt ?? session.systemPrompt ?? '';
      const boundCustomSystemPrompt = goalPrompt && lazyBridgePrefix
        ? [baseSystemPrompt, lazyBridgePrefix].filter((part) => part.trim().length > 0).join('\n\n')
        : baseSystemPrompt;

      // Bind LobsterAI session context (agent persona, skills filter, executionMode,
      // per-session contextWindow override, turn traceId). Always pass explicit
      // `customSystemPrompt` (including `''`) so turning off Plan Mode clears the
      // previous turn's `# Plan Mode` system prompt in `ops-rpc.mjs`.
      const agentId = params.agentId || session.agentId || 'main';
      if (this.onCapabilityUsed && Array.isArray(params.messageSkillIds)) {
        for (const skillId of params.messageSkillIds) {
          if (typeof skillId === 'string' && skillId.trim()) {
            this.onCapabilityUsed({ kind: CleanupCapabilityKind.Skill, itemId: skillId.trim() });
          }
        }
      }
      const allowedSkillIds = this.resolveAllowedSkillIds
        ? this.resolveAllowedSkillIds(sessionId, agentId, params.skillIds)
        : params.skillIds ?? null;
      const agentHostCapabilities = this.resolveAgentHostCapabilities
        ? this.resolveAgentHostCapabilities(agentId)
        : undefined;
      const turnUnlockedCapabilities = resolveUnlockedCapabilitiesForTurn({
        messageSkillIds: params.messageSkillIds,
        browserAnnotations: params.browserAnnotations,
        selectedTextSnippets: params.selectedTextSnippets,
        prompt,
        localMediaAttachments: params.localMediaAttachments,
        lazyBridgePrefix,
        agentHostCapabilities,
        mediaInstruction: params.mediaInstruction,
        systemPrompt: boundCustomSystemPrompt,
      });
      if (turnUnlockedCapabilities.length > 0) {
        let sessionSet = this.sessionUnlockedCapabilities.get(sessionId);
        if (!sessionSet) {
          sessionSet = new Set<DshProgressiveCapability>();
          this.sessionUnlockedCapabilities.set(sessionId, sessionSet);
        }
        for (const cap of turnUnlockedCapabilities) {
          sessionSet.add(cap);
        }
      }
      const unlockedCapabilities = [...(this.sessionUnlockedCapabilities.get(sessionId) ?? [])];
      const officeAgentPrompt = resolveOfficeAgentPromptForTurn(unlockedCapabilities);

      const resolvedProvider = modelSelection
        ? (modelSelection.isDshPluginModel
            ? modelSelection.provider
            : canonicalizeDshProviderId(modelSelection.provider))
        : null;
      const resolvedModelKey = modelSelection && resolvedProvider
        ? `${resolvedProvider}/${modelSelection.model}`
        : null;
      const previousModelKey = this.sessionBoundModels.get(sessionId);
      if (resolvedModelKey) {
        if (previousModelKey !== undefined && previousModelKey !== resolvedModelKey) {
          this.sessionContextWindows.delete(sessionId);
          this.sessionResolvedContextTokens.delete(sessionId);
        }
        this.sessionBoundModels.set(sessionId, resolvedModelKey);
      }
      const isNonPlanModel = Boolean(
        resolvedProvider && resolvedProvider !== OpenClawProviderId.LobsteraiServer,
      );

      const patchedContextWindow = this.sessionContextWindows.get(sessionId);
      const effectivePresetId = isNonPlanModel ? null : parseModelPresetId(effectiveModelPresetId);
      const persistedContextWindowOverride = !isNonPlanModel
        && typeof (latestSessionMeta?.contextWindowOverride ?? session.contextWindowOverride) === 'number'
        && (latestSessionMeta?.contextWindowOverride ?? session.contextWindowOverride)! > 0
          ? (latestSessionMeta?.contextWindowOverride ?? session.contextWindowOverride)!
          : null;
      const contextWindowSelection: string | null = patchedContextWindow !== undefined
        ? patchedContextWindow
        : (!persistedContextWindowOverride && effectivePresetId
          ? modelPresetModelId(effectivePresetId)
          : null);
      const contextWindowOverride: number | null = patchedContextWindow !== undefined
        ? parseContextWindowSelectionTokens(patchedContextWindow)
        : (persistedContextWindowOverride
          ?? (!isNonPlanModel && typeof modelSelection?.contextWindow === 'number' && modelSelection.contextWindow > 0
            ? modelSelection.contextWindow
            : null));
      if (typeof contextWindowOverride === 'number' && contextWindowOverride > 0) {
        this.sessionResolvedContextTokens.set(sessionId, contextWindowOverride);
      } else {
        this.sessionResolvedContextTokens.delete(sessionId);
      }

      const explicitPermissionPreset = this.getExplicitPermissionPreset(sessionId);
      const effectivePermissionPreset = params.autoApprove
        ? DshPermissionPreset.FullAccess
        : (explicitPermissionPreset ?? this.getEffectivePermissionPreset(sessionId));

      const goalToolsEnabled = Boolean(session.goal || latestSessionMeta?.goal || goalPrompt);
      const desktopTitle = latestSessionMeta?.title ?? session.title;
      const scheduledTaskId = session.scheduledTaskId?.trim() || null;
      const scheduleFollowUpId = params.isContinue && !params.remoteTurn && !session.imPlatform
        && !params.imDeliveryInstruction && scheduledTaskId
        && (!this.hasScheduledTask || this.hasScheduledTask(scheduledTaskId, sessionId))
        ? scheduledTaskId : null;
      const contextPayload: DshHostSessionContext = {
        sessionId: dshSessionId,
        agentId,
        coworkSessionId: sessionId,
        traceId: llmTrace.traceId,
        requestId,
        ...(params.imSessionTitle && desktopTitle ? { sessionTitle: { channelTitle: params.imSessionTitle, desktopTitle } } : {}),
        workspaceDir: params.workspaceRoot || session.cwd,
        remoteAllowedAgentIds: params.remoteTurn ? params.remoteTurn.allowedAgentIds ?? [] : null,
        remoteRequestId: params.remoteTurn ? requestId : null,
        userQuestionsDisabled: session.userQuestionsDisabled,
        ...(goalToolsEnabled ? { goalToolsEnabled: true } : {}),
        allowedSkillIds,
        selectedSkillIds: resolveSelectedSkillIdsForTurn(persistedContent, params.messageSkillIds),
        customSystemPrompt: boundCustomSystemPrompt,
        skipTodoUpdates: params.skipTodoUpdates === true || requestsNoTodoUpdates(prompt),
        ...(officeAgentPrompt ? { officeAgentPrompt } : {}),
        mediaTurnInstruction: params.mediaInstruction ?? '',
        imDeliveryInstruction: params.imDeliveryInstruction ?? '',
        // Both automatic and manual task executions start a fresh turn via startSession.
        scheduleFollowUpId,
        ...(session.executionMode ? { executionMode: session.executionMode } : {}),
        permissionPreset: effectivePermissionPreset,
        ...(!params.autoApprove && explicitPermissionPreset ? { permissionPresetExplicit: true } : {}),
        ...(unlockedCapabilities.length > 0 ? { unlockedCapabilities } : {}),
        contextWindowSelection,
        contextWindowOverride,
      };
      await this.bindTurnContext(sessionId, contextPayload, params.checkAccount);
      if (abortController.signal.aborted) return;

      // Ensure session uses the resolved LobsterAI model AND preserves the
      // user's thinkingLevel -> reasoningEffort across Turn 1, Turn 2, ...
      if (modelSelection) {
        const persistedThinking = typeof (latestSessionMeta?.thinkingLevel ?? session.thinkingLevel) === 'string'
          ? (latestSessionMeta?.thinkingLevel ?? session.thinkingLevel)!.trim()
          : '';
        const resolverHandlesThinking = Boolean(
          this.resolveModelSelection && this.resolveModelSelection.length >= 3,
        );
        const resolvedEffort = resolverHandlesThinking
          ? modelSelection.reasoningEffort
          : (modelSelection.reasoningEffort
            ?? this.sessionThinkingLevels.get(sessionId)
            ?? (persistedThinking || undefined));
        await this.retryOnTransientSessionServiceUnavailable(() => selectModelWithReasoningFallback(client, {
          sessionId: dshSessionId,
          provider: modelSelection.isDshPluginModel
            ? modelSelection.provider
            : canonicalizeDshProviderId(modelSelection.provider),
          model: modelSelection.model,
          reasoningEffort: resolvedEffort,
        }));
        if (abortController.signal.aborted) return;
      }

      // Cancel any previous turn watcher on this session before starting a fresh one.
      const prevTurn = this.activeTurns.get(sessionId);
      if (prevTurn) {
        prevTurn.abortController.abort(new Error('Replaced by newer turn'));
      }

      const { hadRecentCancel, cancelledTurnNumber } = this.consumeRecentCancelState(
        sessionId,
        dshSessionId,
        hadPriorCancel,
      );

      if (goalPrompt) {
        params.localTurnEvidence?.notDispatched?.();
        const stagedGoalStageIds = (params.stagedAttachments ?? [])
          .map(item => item.stageId)
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        const resolvedGoalStaged = this.attachmentStageService && stagedGoalStageIds.length > 0
          ? await this.attachmentStageService.resolveForDshCommand(stagedGoalStageIds, {
            dshSessionId,
            uploader: client,
            signal: abortController.signal,
          })
          : { attachments: [], consumedStageIds: [] };
        const submittedAttachments = [
          ...buildCommandSubmitAttachments(params.imageAttachments),
          ...resolvedGoalStaged.attachments,
        ];
        try {
          await dispatchGoalCommand(this.createGoalControllerHost(), {
            sessionId,
            command: prompt,
            submittedAttachments,
            client,
            preparedSession: {
              dshSessionId,
              existingDshSessionId,
              boundFreshSession: !existingDshSessionId,
              lazyBridgePrefix,
              hadPriorCancel,
              agentId,
              storedGoal: session.goal ?? null,
            },
            skipContextPrepare: true,
            traceId: llmTrace.traceId,
            provider: modelSelection?.provider,
            model: modelSelection?.model,
            confirmationMode: params.confirmationMode,
            autoApprove: Boolean(params.autoApprove),
            requestId: params.requestId,
            userMessageId: turnUserMessage?.id,
            awaitStream: true,
            allowLegacyBridge: false,
            beforeStartTurn: clearStartingAbort,
            onAccepted: () => {
              if (resolvedGoalStaged.consumedStageIds.length > 0 && this.attachmentStageService) {
                void this.attachmentStageService.discardMany(resolvedGoalStaged.consumedStageIds);
              }
              params.onAccepted?.();
            },
            onNonStartingComplete: () => {
              this.store.updateSession(sessionId, { status: 'completed' });
              this.emit('sessionStatus', sessionId, 'completed');
              this.emit('complete', sessionId, formatStoredDshSessionId(dshSessionId));
            },
            checkAccess: params.checkAccount,
          });
        } catch (error) {
          clearStartingAbort();
          params.checkAccount?.();
          if (isSessionControllerUnavailableError(error)) {
            await this.hostManager.verifySessionServicesHealth?.().catch(() => false);
            const friendly = new Error(t('dshSessionControllerUnavailable'), { cause: error });
            this.store.updateSession(sessionId, { status: 'error' });
            this.emit('sessionStatus', sessionId, 'error');
            this.emit('error', sessionId, friendly.message);
            throw friendly;
          }
          const msg = error instanceof Error ? error.message : String(error);
          this.store.updateSession(sessionId, { status: 'error' });
          this.emit('sessionStatus', sessionId, 'error');
          this.emit('error', sessionId, msg);
          throw error;
        }
        return;
      }

      let effectivePrompt = prompt;
      if (!params.remoteTurn && !session.userQuestionsDisabled) {
        const parsedPlan = parsePlanSlashCommand(prompt);
        if (parsedPlan) {
          if (parsedPlan.kind === PlanSlashCommandKind.Exit || !parsedPlan.message) {
            clearStartingAbort();
            params.localTurnEvidence?.notDispatched?.();
            params.checkAccount?.();
            const hasAttachments = Boolean(
              params.imageAttachments?.length
              || params.stagedAttachments?.length
              || params.localMediaAttachments?.length,
            );
            if (parsedPlan.kind === PlanSlashCommandKind.Exit && hasAttachments) {
              throw new Error('Attachments cannot accompany /plan off.');
            }
            const result = await executeDshPlanCommand({
              client,
              dshSessionId,
              active: parsedPlan.kind === PlanSlashCommandKind.Enter,
              safeGetSessionProjections: (c, id) => this.safeGetSessionProjections(c, id),
              checkAccess: params.checkAccount,
            });
            this.liveDshSessionIds.add(dshSessionId);
            this.updateKnownPlanState(sessionId, result.plan);
            params.onAccepted?.();
            this.store.updateSession(sessionId, { status: 'completed' });
            this.emit('sessionStatus', sessionId, 'completed');
            this.emit('complete', sessionId, formatStoredDshSessionId(dshSessionId));
            return;
          }
          effectivePrompt = parsedPlan.message;
          await syncPlanModeBeforePrompt({
            client,
            dshSessionId,
            desiredActive: true,
            knownPlan: existingDshSessionId ? this.knownPlanStates.get(sessionId) : { ...DEFAULT_COWORK_PLAN_STATE },
            safeGetSessionProjections: (c, id) => this.safeGetSessionProjections(c, id),
            onPlanUpdated: (plan) => this.updateKnownPlanState(sessionId, plan),
            checkAccess: params.checkAccount,
          });
        } else if (params.collaborationMode === CoworkCollaborationMode.Plan) {
          await syncPlanModeBeforePrompt({
            client,
            dshSessionId,
            desiredActive: true,
            knownPlan: existingDshSessionId ? this.knownPlanStates.get(sessionId) : { ...DEFAULT_COWORK_PLAN_STATE },
            safeGetSessionProjections: (c, id) => this.safeGetSessionProjections(c, id),
            onPlanUpdated: (plan) => this.updateKnownPlanState(sessionId, plan),
            checkAccess: params.checkAccount,
          });
        }
      }

      // A managed MCP package may have finished installing while we prepared
      // the session. Let DSH register its tools before the model samples them.
      await Promise.all([this.waitForMcpConnections?.(abortController.signal), params.fileBaseline]);
      if (abortController.signal.aborted) return;

      const turn = this.createActiveTurnState({
        coworkSessionId: sessionId,
        dshSessionId,
        requestId,
        userMessageId: turnUserMessage?.id,
        traceId: llmTrace.traceId,
        abortController,
        confirmationMode: params.confirmationMode,
        autoApprove: Boolean(params.autoApprove),
        ignoreStaleAbortedTurnEnd: hadRecentCancel,
        cancelledDshTurnNumber: cancelledTurnNumber,
        goalArmed: false,
        currentGoal: session.goal ?? null,
        provider: modelSelection?.provider,
        model: modelSelection?.model,
      });
      clearStartingAbort();
      this.activeTurns.set(sessionId, turn);

      this.store.updateSession(sessionId, { status: 'running' });
      this.emit('sessionStatus', sessionId, 'running');

      // Open `session/follow` stream BEFORE calling `session/prompt` so zero
      // live tokens or tool events are ever missed.
      const followStream = client.followSession<Record<string, unknown>>(
        {
          address: { kind: 'session', sessionId: dshSessionId },
          assistantStream: true,
          activate: true,
        },
        abortController.signal,
      );

      const selectedTextSection = buildSelectedTextPromptSection(params.selectedTextSnippets);
      const preparedBrowser = prepareBrowserAnnotationsForPrompt(
        sessionId,
        params.browserAnnotations,
        params.imageAttachments,
        this.readBrowserAnnotationAsset,
      );
      const turnPrefix = [
        lazyBridgePrefix,
        selectedTextSection,
        preparedBrowser.browserAnnotationSection,
      ].filter(Boolean).join('\n\n');
      const baseContentParts = buildPromptContentParts(effectivePrompt, turnPrefix, preparedBrowser.imageAttachments);
      const streamTask = this.consumeFollowStream(turn, followStream);
      turn.checkAccess = params.checkAccount;
      turn.assertDelegate = params.remoteTurn?.assertDelegate;
      const submissionEvidence = params.remoteTurn ?? params.localTurnEvidence;
      turn.hasSubmissionEvidence = Boolean(submissionEvidence);
      turn.notDispatched = params.localTurnEvidence?.notDispatched;

      if (submissionEvidence && this.turnEvidenceCapable === undefined && this.capabilityProbe) {
        let probeTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          this.capabilityProbe.catch(() => false),
          new Promise<void>(resolve => {
            probeTimer = setTimeout(resolve, 1_500);
            probeTimer.unref?.();
          }),
        ]);
        if (probeTimer) clearTimeout(probeTimer);
        if (abortController.signal.aborted) return;
      }

      const clientTimeZone = resolveLocalTimeZone();
      const modelSupportsImage = modelSelection?.supportsImage !== false;
      let accepted = false;
      try {
        const { admission, resolved: resolvedStaged } = await submitDshPromptWithStagedAttachments({
          stageService: this.attachmentStageService,
          stagedAttachments: params.stagedAttachments,
          dshSessionId,
          modelSupportsImage,
          uploader: client,
          baseParts: params.workbenchTurn?.prepare(dshSessionId, requestId, baseContentParts) ?? baseContentParts,
          signal: abortController.signal,
          submit: (parts) => {
            turn.admission = admitDshPrompt(client, {
              sessionId: dshSessionId,
              requestId,
              content: parts,
              mode: 'queue',
              ...(clientTimeZone ? { clientTimeZone } : {}),
            }, () => this.ensureReadyClient(abortController.signal), abortController.signal, params.checkAccount, () => {
              assertAgentSettingsLocalWriteAllowed(agentId);
              params.bindMediaTurn?.();
              params.beforeImDispatch?.(dshSessionId, requestId, turn.userMessageId);
              return submissionEvidence?.beforeDispatch(dshSessionId, requestId);
            }, submissionEvidence && this.supportsRemoteTurns() ? async owner => {
              const proof = await owner.callOps(DshOpsAction.InspectRemoteTurn,
                { sessionId: dshSessionId, requestId }, abortController.signal);
              if (typeof proof.accepted !== 'boolean') throw new DshAdmissionUnconfirmedError('Missing session-local admission proof');
              return proof.accepted;
            } : undefined, params.remoteTurn?.verifyFilesBeforeDispatch);
            return turn.admission;
          },
        });
        if (abortController.signal.aborted) return;
        accepted = admission.accepted === true;
        turn.admission = undefined;
        if (admission.accepted === false) {
          this.setDeliveryOutcome(sessionId, turn.userMessageId, DshDeliveryOutcome.Unsent);
          abortController.abort();
          if (this.activeTurns.get(sessionId) === turn) this.activeTurns.delete(sessionId);
          this.store.updateSession(sessionId, { status: 'idle' });
          this.emit('sessionStatus', sessionId, 'idle');
          if (submissionEvidence) this.emit('runTermination', sessionId, requestId, 'failed');
          this.emit('sessionStopped', sessionId, { runIds: [], startedAt: turn.startedAt });
          return;
        }
        if (accepted) {
          submissionEvidence?.onAccepted(dshSessionId, requestId);
          this.emit(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, sessionId, requestId);
        }
        if (params.onAccepted && admission.accepted !== true) throw new Error('The DSH host did not accept the replacement message.');
        if (resolvedStaged && turnUserMessage) {
          const updatedPreviews = [
            ...(legacyImagePreviews ?? []),
            ...resolvedStaged.imagePreviews,
          ];
          const updatedMetadata: Record<string, unknown> = {
            ...(turnUserMessage.metadata ?? {}),
            ...(resolvedStaged.persistedRefs.length > 0 ? { dshAttachments: resolvedStaged.persistedRefs } : {}),
            ...(updatedPreviews.length > 0 ? { imageAttachmentPreviews: updatedPreviews } : {}),
          };
          this.store.updateMessageContent(sessionId, turnUserMessage.id, turnUserMessage.content, updatedMetadata);
          this.emit('messageUpdate', sessionId, turnUserMessage.id, turnUserMessage.content, {
            ...(resolvedStaged.persistedRefs.length > 0 ? { dshAttachments: resolvedStaged.persistedRefs } : {}),
            ...(updatedPreviews.length > 0 ? { imageAttachmentPreviews: updatedPreviews } : {}),
          });
          turnUserMessage = { ...turnUserMessage, metadata: updatedMetadata };
        }
        if (resolvedStaged?.consumedStageIds.length && this.attachmentStageService) {
          void this.attachmentStageService.discardMany(resolvedStaged.consumedStageIds);
        }
        params.onAccepted?.();
      } catch (error) {
        if (abortController.signal.aborted) return;
        abortController.abort(error);
        this.activeTurns.delete(sessionId);
        turn.notDispatched?.();
        if (submissionEvidence && this.remoteEvidence.binding(sessionId, requestId)) {
          this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, sessionId, requestId);
        }
        const hostStopping = isDshHostStoppingError(error)
          || (this.hostManager.isStopping?.() === true && isDshTransportError(error));
        if (hostStopping) {
          const hasBoundEvidence = Boolean(submissionEvidence && this.remoteEvidence.binding(sessionId, requestId));
          if (desktopMessageId && !accepted) {
            this.setDeliveryOutcome(sessionId, turn.userMessageId, hasBoundEvidence ? DshDeliveryOutcome.Unconfirmed : DshDeliveryOutcome.Unsent);
          }
          console.info(`[DSH] Detached pending turn for session ${sessionId} while DSH host is stopping (bound=${hasBoundEvidence})`);
          this.store.updateSession(sessionId, { status: 'idle' });
          this.emit('sessionStatus', sessionId, 'idle');
          if (!hasBoundEvidence) {
            this.emit('sessionStopped', sessionId, { runIds: [], startedAt: turn.startedAt });
          }
          return;
        }
        if (error instanceof DshAdmissionUnconfirmedError
          && this.setDeliveryOutcome(sessionId, turn.userMessageId, DshDeliveryOutcome.Unconfirmed)) {
          console.warn('[DSH] Prompt admission could not be verified:', error);
          this.store.updateSession(sessionId, { status: 'idle' });
          this.emit('sessionStatus', sessionId, 'idle');
          this.emit('sessionStopped', sessionId, { runIds: [], startedAt: turn.startedAt });
          return;
        }
        if (desktopMessageId && !accepted) {
          this.setDeliveryOutcome(sessionId, turn.userMessageId, turn.admission ? DshDeliveryOutcome.Unconfirmed : DshDeliveryOutcome.Unsent);
        }
        if (isSessionControllerUnavailableError(error)) {
          await this.hostManager.verifySessionServicesHealth?.().catch(() => false);
          if (desktopMessageId && !accepted) {
            this.store.updateSession(sessionId, { status: 'idle' });
            this.emit('sessionStatus', sessionId, 'idle');
            this.emit('sessionStopped', sessionId, { runIds: [], startedAt: turn.startedAt });
            return;
          }
          const friendly = new Error(t('dshSessionControllerUnavailable'), { cause: error });
          this.store.updateSession(sessionId, { status: 'error' });
          this.emit('sessionStatus', sessionId, 'error');
          this.emit('error', sessionId, friendly.message);
          throw friendly;
        }
        const msg = error instanceof Error ? error.message : String(error);
        this.store.updateSession(sessionId, { status: 'error' });
        this.emit('sessionStatus', sessionId, 'error');
        this.emit('error', sessionId, msg);
        throw error;
      }

      await streamTask;
      // The desktop stop worker must confirm the inbox before publishing a terminal receipt.
      if (turn.turnAborted && this.desktopStops.isPending(sessionId)) return;
      if (submissionEvidence && !turn.detachedForHostStop) {
        const evidence = await this.remoteEvidence.query(sessionId, requestId, undefined, false, () => turn.checkAccess?.()).catch((): null => null);
        if (evidence && evidence.hasActiveRun === false && isDshTerminalTurnStatus(evidence.status)) {
          if (evidence.status === DshRemoteTurnStatus.Failed && turn.turnError) {
            this.emit('runTermination', sessionId, requestId, evidence.status, turn.turnError);
          } else {
            this.emit('runTermination', sessionId, requestId, evidence.status);
          }
        } else this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, sessionId, requestId);
      }
    } catch (error) {
      starting.notDispatched?.();
      if (isSessionControllerUnavailableError(error)) {
        await this.hostManager.verifySessionServicesHealth?.().catch(() => false);
        if (this.startingTurns.get(sessionId) === starting
          && this.setDeliveryOutcome(sessionId, starting.messageId, DshDeliveryOutcome.Unsent)) {
          console.warn('[DSH] sessionController unavailable while preparing message; marked unsent for recovery');
          this.store.updateSession(sessionId, { status: 'idle' });
          this.emit('sessionStatus', sessionId, 'idle');
          this.emit('sessionStopped', sessionId, { runIds: [], startedAt: starting.since });
          return;
        }
        const friendly = new Error(t('dshSessionControllerUnavailable'), { cause: error });
        if (this.startingTurns.get(sessionId) === starting && !abortController.signal.aborted) {
          if (desktopMessageId) {
            this.setDeliveryOutcome(sessionId, starting.messageId, DshDeliveryOutcome.Unsent);
          }
          if (markedRunningBeforeTurn) {
            this.store.updateSession(sessionId, { status: CoworkSessionStatusValue.Error });
            this.emit('sessionStatus', sessionId, CoworkSessionStatusValue.Error);
          }
        }
        throw friendly;
      }
      if (this.startingTurns.get(sessionId) === starting && (waitingForOwner || isDshTransportError(error) || isDshHostStoppingError(error))
        && this.setDeliveryOutcome(sessionId, starting.messageId, DshDeliveryOutcome.Unsent)) {
        console.warn('[DSH] Could not prepare the pending message:', error);
        this.store.updateSession(sessionId, { status: 'idle' });
        this.emit('sessionStatus', sessionId, 'idle');
        this.emit('sessionStopped', sessionId, { runIds: [], startedAt: starting.since });
        return;
      }
      if (this.startingTurns.get(sessionId) === starting && !abortController.signal.aborted) {
        if (desktopMessageId) {
          this.setDeliveryOutcome(sessionId, starting.messageId, DshDeliveryOutcome.Unsent);
        }
        if (markedRunningBeforeTurn) {
          this.store.updateSession(sessionId, { status: CoworkSessionStatusValue.Error });
          this.emit('sessionStatus', sessionId, CoworkSessionStatusValue.Error);
        }
      }
      throw error;
    } finally {
      clearStartingAbort();
    }
  }

  private async retryOnTransientSessionServiceUnavailable<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!isSessionControllerUnavailableError(error)) throw error;
      const healthy = await this.hostManager.verifySessionServicesHealth?.().catch(() => false);
      if (!healthy) throw error;
      console.warn('[DshRuntimeAdapter] sessionController recovered after transient unavailability; retrying once');
      return await operation();
    }
  }

  private createActiveTurnState(params: {
    checkAccess?: () => void;
    coworkSessionId: string;
    dshSessionId: string;
    requestId?: string;
    userMessageId?: string;
    traceId: string;
    abortController: AbortController;
    confirmationMode: 'modal' | 'text';
    autoApprove?: boolean;
    ignoreStaleAbortedTurnEnd: boolean;
    cancelledDshTurnNumber: number | null;
    goalArmed: boolean;
    currentGoal: CoworkGoal | null;
    provider?: string;
    model?: string;
  }): ActiveTurnState {
    const streamFinished = Promise.withResolvers<void>();
    return {
      checkAccess: params.checkAccess,
      coworkSessionId: params.coworkSessionId,
      dshSessionId: params.dshSessionId,
      requestId: params.requestId,
      userMessageId: params.userMessageId,
      traceId: params.traceId,
      abortController: params.abortController,
      confirmationMode: params.confirmationMode,
      autoApprove: Boolean(params.autoApprove),
      startedAt: Date.now(),
      currentThinkingMessageId: null,
      currentThinkingText: '',
      attemptThinkingMessageId: null,
      reusableThinkingMessageId: null,
      lastFinalizedThinkingMessageId: null,
      lastFinalizedThinkingText: '',
      currentAssistantMessageId: null,
      currentAssistantText: '',
      attemptAssistantMessageId: null,
      reusableAssistantMessageId: null,
      lastFinalizedAssistantMessageId: null,
      lastFinalizedAssistantText: '',
      steers: new DshTurnSteers(),
      lastCommittedAssistantSeq: null,
      toolCallMessageIds: new Map(),
      subagentIdsByName: new Map(),
      subagentTasksByCall: new Map(),
      privateSettingsCalls: new Set(),
      pendingSubagentResults: new Set(),
      currentDshTurnNumber: null,
      cancelledDshTurnNumber: params.cancelledDshTurnNumber,
      goalArmed: params.goalArmed,
      waitingForNextGoalRound: false,
      disarmedBetweenRounds: false,
      currentGoal: params.currentGoal,
      turnCompleted: false,
      turnError: null,
      turnErrorCode: null,
      provider: params.provider,
      model: params.model,
      autoCompactionOutcome: TurnAutoCompactionOutcome.None,
      skippedToolReplacements: 0,
      autoCompactionError: null,
      inboxSplicedSeq: null,
      inboxItemPending: false,
      inboxItemIndex: null,
      turnStartSeq: null,
      committedUserMessageSeq: null,
      producedTurnProgress: false,
      turnAborted: false,
      ignoreStaleAbortedTurnEnd: params.ignoreStaleAbortedTurnEnd,
      pendingContextUsageRefresh: null,
      streamFinished: streamFinished.promise,
      resolveStreamFinished: streamFinished.resolve,
    };
  }

  private consumeRecentCancelState(
    sessionId: string,
    dshSessionId: string,
    hadPendingCancel: boolean,
  ): { hadRecentCancel: boolean; cancelledTurnNumber: number | null } {
    const lastCancel = this.lastCancelledTurnBySession.get(sessionId);
    this.lastCancelledTurnBySession.delete(sessionId);
    const matchesRecentCancel = Boolean(
      lastCancel
      && lastCancel.dshSessionId === dshSessionId
      && (Date.now() - lastCancel.cancelledAt) < CANCEL_GRACE_WINDOW_MS,
    );
    return {
      hadRecentCancel: hadPendingCancel || matchesRecentCancel,
      cancelledTurnNumber: matchesRecentCancel ? (lastCancel?.lastSeenTurnNumber ?? null) : null,
    };
  }

  private flushTurnBuffersForSteer(turn: ActiveTurnState): void {
    this.finalizeActiveThinkingMessage(turn);
    this.finalizeActiveAssistantMessage(turn);
    this.discardReusableMessages(turn);
    turn.attemptThinkingMessageId = null;
    turn.attemptAssistantMessageId = null;
    turn.lastFinalizedThinkingMessageId = null;
    turn.lastFinalizedThinkingText = '';
    turn.lastFinalizedAssistantMessageId = null;
    turn.lastFinalizedAssistantText = '';
    turn.lastCommittedAssistantSeq = null;
  }

  private attachFollowWatcherForWokenTurn(
    client: DshTypertClient,
    sessionId: string,
    dshSessionId: string,
    userMessageId: string,
    requestId: string,
  ): void {
    const abortController = new AbortController();
    const session = this.store.getSession(sessionId);
    const wokenModel = session?.modelOverride ? parseProviderModelRef(session.modelOverride) : null;
    const turn = this.createActiveTurnState({
      coworkSessionId: sessionId,
      dshSessionId,
      requestId,
      userMessageId,
      traceId: createCoworkLlmTrace().traceId,
      abortController,
      confirmationMode: 'modal',
      ignoreStaleAbortedTurnEnd: false,
      cancelledDshTurnNumber: null,
      goalArmed: false,
      currentGoal: session?.goal ?? null,
      provider: wokenModel?.provider,
      model: wokenModel?.model,
    });
    this.activeTurns.set(sessionId, turn);
    this.store.updateSession(sessionId, { status: 'running' });
    this.emit('sessionStatus', sessionId, 'running');
    const followStream = client.followSession<Record<string, unknown>>(
      {
        address: { kind: 'session', sessionId: dshSessionId },
        assistantStream: true,
        activate: true,
      },
      abortController.signal,
    );
    void this.consumeFollowStream(turn, followStream);
  }

  /**
   * When a turn fails with `CONTEXT_WINDOW_EXCEEDED` after DSH `agent-loop`
   * already appended the user's oversized message to `session.surface.nodes`
   * (and before any assistant message or tool call was produced), roll the
   * underlying DSH session back to just before this turn started via
   * `forkSession`. Cowork's chat log keeps the user's original message and
   * error card intact for retry/window-resize, while subsequent short
   * follow-ups resume from the last valid model context without replaying or
   * paying to summarize the rejected attachment.
   */
  private async rollbackRejectedOversizedTurn(turn: ActiveTurnState): Promise<void> {
    const isContextOverflow =
      turn.turnErrorCode === ContextOverflowFailureCode.ContextWindowExceeded
      || (turn.turnError !== null && DSH_CONTEXT_OVERFLOW_MESSAGE_PATTERN.test(turn.turnError));
    if (
      !isContextOverflow
      || turn.producedTurnProgress
      || (turn.committedUserMessageSeq === null && !turn.inboxItemPending)
    ) {
      return;
    }

    const { coworkSessionId, dshSessionId } = turn;
    const earliestTurnSeq = Math.min(
      turn.inboxSplicedSeq ?? Number.POSITIVE_INFINITY,
      turn.turnStartSeq ?? Number.POSITIVE_INFINITY,
      turn.committedUserMessageSeq ?? Number.POSITIVE_INFINITY,
    );
    if (!Number.isFinite(earliestTurnSeq)) return;
    const boundary = earliestTurnSeq - 1;
    const bindReplacement = (successor: string | null) => this.store.runSessionTransaction(() => {
      if (this.resolveExistingDshSessionId(coworkSessionId) !== dshSessionId) throw new Error('Original session history changed');
      this.remoteEvidence.recordRollback(coworkSessionId, dshSessionId, successor, turn.requestId);
      this.store.updateSession(coworkSessionId, { claudeSessionId: successor ? formatStoredDshSessionId(successor) : null });
      this.refreshMessageVersionBinding(coworkSessionId);
      if (successor && boundary >= 0) this.externalSessionSync?.recordCommittedSeq(successor, boundary);
    });
    try {
      if (!this.hostManager.isReady()) {
        if (boundary < 0) {
          bindReplacement(null);
          this.liveProjectionsByDshSession.delete(dshSessionId);
        }
        return;
      }
      const client = this.hostManager.getClient();

      let replacementDshId: string | null = null;
      let boundReplacement = false;
      const finishBinding = this.externalSessionSync?.beginRollbackBinding(dshSessionId);
      try {
        if (boundary < 0) {
          if (typeof client.createSession === 'function') {
            const session = this.store.getSession(coworkSessionId, 0);
            const requestedAgentPreset = session?.dshAgentPreset?.trim();
            const created = await client.createSession({
              cwd: session?.cwd,
              ...(requestedAgentPreset && requestedAgentPreset !== DEFAULT_DSH_AGENT_PRESET_ID
                ? { agentPreset: requestedAgentPreset }
                : {}),
            });
            replacementDshId = created.sessionId;
          }
        } else {
          if (typeof client.forkSession !== 'function') return;
          const forked = await this.forkDshSession(coworkSessionId, boundary);
          replacementDshId = forked.dshSessionId;
        }
        bindReplacement(replacementDshId);
        boundReplacement = true;
        this.externalSessionSync?.stopPassiveFollow(dshSessionId);
        if (replacementDshId) this.externalSessionSync?.stopPassiveFollow(replacementDshId);
      } finally {
        if (replacementDshId && !boundReplacement) {
          this.discardRetiredForkDshSession(coworkSessionId, replacementDshId);
        }
        finishBinding?.();
      }

      this.liveProjectionsByDshSession.delete(dshSessionId);

      if (replacementDshId) {
        const contextWindowSelection = this.sessionContextWindows.get(coworkSessionId) ?? null;
        const contextWindowOverride = this.resolveContextWindowOverride(coworkSessionId);
        await this.hostManager.bindSessionContext({
          sessionId: replacementDshId,
          coworkSessionId,
          contextWindowSelection,
          contextWindowOverride,
        }).catch((): void => undefined);
      }

      if (!this.controlStreamRunning) {
        await this.refreshAndEmitContextUsage(coworkSessionId).catch((): void => undefined);
      }
    } catch (error) {
      console.warn(
        `[DshRuntime] Failed to roll back rejected oversized turn for session ${coworkSessionId}:`,
        error,
      );
    }
  }

  private async consumeFollowStream(
    turn: ActiveTurnState,
    stream: AsyncGenerator<Record<string, unknown>, void, void>,
  ): Promise<void> {
    const { coworkSessionId, dshSessionId } = turn;
    const authorized = () => {
      try { turn.checkAccess?.(); return true; }
      catch {
        turn.abortController.abort();
        if (this.activeTurns.get(coworkSessionId) === turn) this.activeTurns.delete(coworkSessionId);
        return false;
      }
    };
    try {
      const signal = turn.abortController.signal;
      const frames = followDshTurn(stream, dshSessionId, turn.requestId, async () => {
        turn.checkAccess?.();
        if (this.hostManager.isStopping?.()) {
          throw new DshHostStoppingError();
        }
        const client = await this.ensureReadyClient(signal);
        turn.checkAccess?.();
        return client;
      }, signal, () => { turn.followInterrupted = true; }, this.wiredClient ?? undefined, () => {
          turn.turnAborted = true;
          turn.replyInterrupted = true;
        });
      for await (const frame of frames) {
        if (!authorized()) return;
        if (turn.abortController.signal.aborted) break;
        const done = this.handleFollowFrame(turn, frame);
        if (done) {
          turn.turnCompleted = true;
          break;
        }
      }

      if (!authorized()) return;
      if (turn.abortController.signal.aborted && !turn.disarmedBetweenRounds) {
        this.settleModelReconnect(turn, ModelReconnectStatus.Stopped);
        return;
      }

      this.finalizeActiveThinkingMessage(turn);
      this.finalizeActiveAssistantMessage(turn);
      this.discardReusableMessages(turn);
      this.streamUpdateThrottler.clearSession(coworkSessionId);
      if (this.activeTurns.get(coworkSessionId) === turn) {
        this.activeTurns.delete(coworkSessionId);
      }
      if (turn.turnError) {
        const formatted = this.persistTurnFailure(turn, turn.turnError, turn.turnErrorCode);
        await this.rollbackRejectedOversizedTurn(turn);
        this.store.updateSession(coworkSessionId, { status: 'error' });
        this.emit('sessionStatus', coworkSessionId, 'error');
        this.emit('error', coworkSessionId, formatted.errorText);
        return;
      }
      if (turn.turnAborted) {
        this.settleModelReconnect(turn, ModelReconnectStatus.Stopped);
        if (turn.replyInterrupted) this.setDeliveryOutcome(coworkSessionId, turn.userMessageId, DshDeliveryOutcome.Interrupted);
        if (!turn.hasSubmissionEvidence) {
          this.emit('runTermination', coworkSessionId, '', turn.replyInterrupted ? 'interrupted' : 'cancelled');
        }
        if (!this.desktopStops.isPending(coworkSessionId)) {
          this.store.updateSession(coworkSessionId, { status: 'idle' });
          this.emit('sessionStatus', coworkSessionId, 'idle');
        }
        this.emit('sessionStopped', coworkSessionId, {
          runIds: [dshSessionId],
          startedAt: turn.startedAt,
          ...(turn.userMessageId ? { userMessageId: turn.userMessageId } : {}),
          traceId: turn.traceId,
        });
        return;
      }
      if (turn.turnCompleted) this.settleModelReconnect(turn, ModelReconnectStatus.Recovered);
      if (!this.controlStreamRunning) {
        await (turn.pendingContextUsageRefresh ?? this.refreshAndEmitContextUsage(coworkSessionId, turn.checkAccess));
      } else if (turn.pendingContextUsageRefresh) {
        await turn.pendingContextUsageRefresh;
      }
      if (!authorized()) return;
      this.store.updateSession(coworkSessionId, { status: 'completed' });
      this.emit('sessionStatus', coworkSessionId, 'completed');
      this.emit('complete', coworkSessionId, formatStoredDshSessionId(dshSessionId));
    } catch (error) {
      if (!authorized()) return;
      if (turn.abortController.signal.aborted && !turn.disarmedBetweenRounds) {
        this.settleModelReconnect(turn, ModelReconnectStatus.Stopped);
        return;
      }
      if (turn.disarmedBetweenRounds) {
        this.finalizeActiveThinkingMessage(turn);
        this.finalizeActiveAssistantMessage(turn);
        this.discardReusableMessages(turn);
        if (this.activeTurns.get(coworkSessionId) === turn) {
          this.activeTurns.delete(coworkSessionId);
        }
        this.store.updateSession(coworkSessionId, { status: 'completed' });
        this.emit('sessionStatus', coworkSessionId, 'completed');
        this.emit('complete', coworkSessionId, formatStoredDshSessionId(dshSessionId));
        return;
      }
      const hostStopping = isDshHostStoppingError(error)
        || (this.hostManager.isStopping?.() === true && isDshTransportError(error));
      if (hostStopping) {
        this.detachTurnForHostStop(turn);
        return;
      }
      this.discardReusableMessages(turn);
      this.streamUpdateThrottler.clearSession(coworkSessionId);
      if (this.activeTurns.get(coworkSessionId) === turn) {
        this.activeTurns.delete(coworkSessionId);
      }
      const message = error instanceof Error ? error.message : String(error);
      turn.turnError ??= message;
      const formatted = this.persistTurnFailure(turn, message, turn.turnErrorCode);
      this.store.updateSession(coworkSessionId, { status: 'error' });
      this.emit('sessionStatus', coworkSessionId, 'error');
      this.emit('error', coworkSessionId, formatted.errorText);
    } finally {
      turn.resolveStreamFinished();
    }
  }

  private detachTurnForHostStop(turn: ActiveTurnState): void {
    const { coworkSessionId, dshSessionId } = turn;
    turn.detachedForHostStop = true;
    this.settleModelReconnect(turn, ModelReconnectStatus.Stopped);
    this.streamUpdateThrottler.flushSession(coworkSessionId);
    this.discardReusableMessages(turn);
    this.streamUpdateThrottler.clearSession(coworkSessionId);
    if (this.activeTurns.get(coworkSessionId) === turn) {
      this.activeTurns.delete(coworkSessionId);
    }
    this.cancelPendingInteractionsForSession(coworkSessionId);
    this.decisions?.closeTurn(coworkSessionId, turn.requestId);

    const hasBoundEvidence = Boolean(
      turn.hasSubmissionEvidence
      && turn.requestId
      && this.remoteEvidence.binding(coworkSessionId, turn.requestId),
    );
    if (hasBoundEvidence) {
      // Thinking bubbles are never replayed by applyDshTranscriptPage, so finalize them now.
      this.finalizeActiveThinkingMessage(turn);
      // Persist any un-flushed assistant text while keeping `isStreaming: true` (no seq)
      // so next-boot transcript replay can upgrade the bubble in-place without duplication;
      // if no committed journal message exists, terminal recovery finalizes the orphan.
      if (turn.currentAssistantMessageId) {
        const msgId = turn.currentAssistantMessageId;
        const meta = { isStreaming: true };
        this.store.updateMessageContent(coworkSessionId, msgId, turn.currentAssistantText, meta);
        this.emit('messageUpdate', coworkSessionId, msgId, turn.currentAssistantText, meta);
        turn.currentAssistantMessageId = null;
        turn.currentAssistantText = '';
      }
      console.info(
        `[DSH] Detached active turn for session ${coworkSessionId} while DSH host is stopping `
        + `(requestId=${turn.requestId}; awaiting recovery)`,
      );
      this.emit(CoworkRuntimeDiagnosticEvent.RunReconciliationRequired, coworkSessionId, turn.requestId!);
      this.store.updateSession(coworkSessionId, { status: 'idle' });
      this.emit('sessionStatus', coworkSessionId, 'idle');
      return;
    }

    turn.notDispatched?.();
    this.finalizeActiveThinkingMessage(turn);
    this.finalizeActiveAssistantMessage(turn);
    this.setDeliveryOutcome(coworkSessionId, turn.userMessageId, DshDeliveryOutcome.Interrupted);
    console.info(`[DSH] Interrupted active turn for session ${coworkSessionId} while DSH host is stopping (no durable host binding)`);
    this.emit('runTermination', coworkSessionId, '', DshRemoteTurnStatus.Interrupted);
    this.store.updateSession(coworkSessionId, { status: 'idle' });
    this.emit('sessionStatus', coworkSessionId, 'idle');
    this.emit('sessionStopped', coworkSessionId, {
      runIds: [dshSessionId],
      startedAt: turn.startedAt,
      ...(turn.userMessageId ? { userMessageId: turn.userMessageId } : {}),
      traceId: turn.traceId,
    });
  }

  private handleDshLlmRetry(
    turn: ActiveTurnState,
    data: Record<string, unknown>,
    seq?: number,
  ): void {
    const retryEvent = parseDshLlmRetryEvent(data);
    if (!retryEvent) return;
    const current = turn.modelReconnect;
    if (current?.retryId && current.retryId !== retryEvent.retryId) {
      this.settleModelReconnect(turn, current.retryStarted ? ModelReconnectStatus.Recovered : ModelReconnectStatus.Stopped);
    }
    if (current?.retryId && current.retryId === retryEvent.retryId && retryEvent.attempt <= current.attempt) return;
    const now = Date.now();
    const nextState = applyModelRetryEvent(turn.modelReconnect, retryEvent, now);
    logGatewayRetry(turn, nextState, now, retryEvent.delayMs);
    turn.modelRequestStartedAt = undefined;
    this.persistModelRetry(turn, nextState, now, seq);
  }

  private persistModelRetry(turn: ActiveTurnState, nextState: ModelReconnectState, now: number, seq?: number): void {
    const metadata = {
      ...buildModelReconnectMetadata(nextState, turn.dshSessionId, now),
      ...(seq !== undefined ? { seq } : {}),
    };
    const content = getModelReconnectContent(nextState);
    if (nextState.messageId) {
      this.store.updateMessageContent(turn.coworkSessionId, nextState.messageId, content, metadata);
      this.emit('messageUpdate', turn.coworkSessionId, nextState.messageId, content, metadata);
      turn.modelReconnect = nextState;
      return;
    }
    const msg = this.store.addMessage(turn.coworkSessionId, {
      type: 'system',
      content,
      metadata,
    });
    turn.modelReconnect = { ...nextState, messageId: msg.id };
    this.emit('message', turn.coworkSessionId, msg);
  }

  private settleModelReconnect(
    turn: ActiveTurnState,
    status: Exclude<ModelReconnectStatus, typeof ModelReconnectStatus.Retrying>,
    finalHttpCode?: string,
  ): void {
    const state = turn.modelReconnect;
    if (!state || state.status !== ModelReconnectStatus.Retrying) return;
    const now = Date.now();
    const settled: ModelReconnectState = {
      ...state, status,
      ...(!state.retryId && finalHttpCode ? { httpCode: finalHttpCode, errorCode: MODEL_SERVER_ERROR } : {}),
    };
    logGatewayRetry(turn, settled, now);
    turn.modelReconnect = settled;
    if (!settled.messageId) return;
    const content = getModelReconnectContent(settled);
    const metadata = buildModelReconnectMetadata(settled, turn.dshSessionId, now);
    this.store.updateMessageContent(turn.coworkSessionId, settled.messageId, content, metadata);
    this.emit('messageUpdate', turn.coworkSessionId, settled.messageId, content, metadata);
  }

  private persistTurnFailure(
    turn: ActiveTurnState,
    rawMessage: string,
    errorCode: string | null,
  ): FormattedDshTurnFailure {
    if (turn.modelReconnect?.status === ModelReconnectStatus.Retrying) {
      this.settleModelReconnect(
        turn,
        shouldSettleDshReconnectAsFailed(turn.modelReconnect, errorCode, rawMessage)
          ? ModelReconnectStatus.Failed
          : ModelReconnectStatus.Stopped,
        getGatewayHttpCode(errorCode, undefined, rawMessage),
      );
    }
    const formatted = formatDshTurnFailure({
      message: rawMessage,
      code: errorCode,
      autoCompactionOutcome: turn.autoCompactionOutcome,
      autoCompactionError: turn.autoCompactionError,
      provider: turn.provider,
      model: turn.model,
      reconnectState: turn.modelReconnect,
    });
    console.error(
      `[DSH] Turn failed for session ${turn.coworkSessionId}: code=${getDshFailureLogCode(errorCode)} trace=${turn.traceId}`,
    );
    if (formatted.errorText) {
      const failureCode = getDshFailureLogCode(errorCode);
      const errorMessage = this.store.addMessage(turn.coworkSessionId, {
        type: 'system',
        content: '',
        metadata: {
          ...buildPersistedDshErrorMetadata(formatted),
          dshTurnFailure: true,
          ...(failureCode !== 'other' && failureCode !== 'none' ? { failureCode } : {}),
        },
      });
      this.emit('message', turn.coworkSessionId, errorMessage);
    }
    return formatted;
  }

  private hasPendingInteractionForSession(sessionId: string): boolean {
    for (const pending of this.pendingInteractions.values()) {
      if (pending.coworkSessionId === sessionId) return true;
    }
    return false;
  }

  private isRemoteWaitingStatus(status: string | undefined): boolean {
    return status === 'waiting_local' || status === 'waiting_approval' || status === 'waiting_user';
  }

  private emitResumedRunningStatus(turn: ActiveTurnState, expectedRemoteRunId?: string | null): void {
    const { coworkSessionId } = turn;
    if (
      !turn.awaitingInteractionResume
      || turn.turnCompleted
      || turn.turnAborted
      || turn.abortController.signal.aborted
      || this.activeTurns.get(coworkSessionId) !== turn
      || this.hasPendingInteractionForSession(coworkSessionId)
    ) {
      return;
    }
    const remote = this.store.remote;
    if (!remote) {
      turn.awaitingInteractionResume = false;
      this.emit('sessionStatus', coworkSessionId, 'running');
      return;
    }
    const run = remote.run(coworkSessionId);
    if (!run || (expectedRemoteRunId && run.runId !== expectedRemoteRunId)) {
      return;
    }
    if (!this.isRemoteWaitingStatus(run.status)) {
      if (run.status !== 'reconciling') {
        turn.awaitingInteractionResume = false;
      }
      return;
    }
    this.emit('sessionStatus', coworkSessionId, 'running');
    const updatedStatus = remote.run(coworkSessionId)?.status;
    if (!this.isRemoteWaitingStatus(updatedStatus) && updatedStatus !== 'reconciling') {
      turn.awaitingInteractionResume = false;
    }
  }

  /**
   * Process one frame from `session/follow`. Returns `true` when the turn ends.
   */
  private handleFollowFrame(
    turn: ActiveTurnState,
    frame: Record<string, unknown>,
  ): boolean {
    const { coworkSessionId } = turn;

    if (frame.type === 'assistant-stream') {
      const inner = frame.frame as Record<string, unknown> | undefined;
      if (!inner || typeof inner !== 'object') return false;
      const streamTurnNumber = typeof inner.turn === 'number' ? inner.turn : null;
      if (
        turn.ignoreStaleAbortedTurnEnd
        && streamTurnNumber !== null
        && turn.cancelledDshTurnNumber !== null
        && streamTurnNumber <= turn.cancelledDshTurnNumber
      ) {
        return false;
      }
      if (streamTurnNumber !== null) {
        turn.currentDshTurnNumber = streamTurnNumber;
      }
      turn.ignoreStaleAbortedTurnEnd = false;
      turn.waitingForNextGoalRound = false;

      if (inner.type === 'start') {
        turn.modelRequestStartedAt = Date.now();
        this.emitResumedRunningStatus(turn);
        // Lazily create thinking/assistant rows when actual deltas arrive so
        // tool-only steps and failed retry attempts never leave empty rows.
        return false;
      }

      if (inner.type === 'chunk') {
        this.emitResumedRunningStatus(turn);
        const chunk = inner.chunk as Record<string, unknown> | undefined;
        if (!chunk) return false;
        const deltaText = extractStreamChunkDelta(chunk);
        // Deltas are provisional. A failed assistant/attempt can follow even
        // visible text. Only a committed reply, tool call or successful turn
        // settles a reconnect, so subsequent retries update the same row.
        if (chunk.type === 'text-delta' && deltaText) {
          if (turn.currentThinkingMessageId) {
            this.finalizeActiveThinkingMessage(turn);
          }
          const msgId = this.ensureAssistantMessage(turn);
          turn.currentAssistantText += deltaText;
          const meta = { isStreaming: true };
          this.streamUpdateThrottler.schedule({
            sessionId: coworkSessionId,
            messageId: msgId,
            content: turn.currentAssistantText,
            metadata: meta,
          });
        } else if (
          (chunk.type === 'reasoning-delta' || chunk.type === 'thinking-delta')
          && deltaText
        ) {
          const msgId = this.ensureThinkingMessage(turn);
          turn.currentThinkingText += deltaText;
          const meta = { isThinking: true, isStreaming: true };
          this.streamUpdateThrottler.schedule({
            sessionId: coworkSessionId,
            messageId: msgId,
            content: turn.currentThinkingText,
            metadata: meta,
          });
        }
      }

      if (inner.type === 'end') {
        if (isFailedAssistantStreamOutcome(inner.outcome)) {
          this.resetAttemptMessagesForRetry(turn);
          return false;
        }
        const outcome = inner.outcome as { seq?: unknown } | undefined;
        const seq = typeof outcome?.seq === 'number' ? outcome.seq : undefined;
        this.finalizeActiveThinkingMessage(turn, seq);
        this.finalizeActiveAssistantMessage(turn, seq);
        this.discardReusableMessages(turn);
        turn.attemptThinkingMessageId = null;
        turn.attemptAssistantMessageId = null;
        turn.lastCommittedAssistantSeq = seq ?? null;
      }
      return false;
    }

    if (frame.type === 'event' || (typeof frame.type === 'string' && frame.type.includes('/'))) {
      const ev = (frame.type === 'event' ? frame.event : frame) as Record<string, unknown> | undefined;
      if (!ev || typeof ev !== 'object') return false;
      if (typeof ev.seq === 'number') {
        this.externalSessionSync?.recordCommittedSeq(turn.dshSessionId, ev.seq);
      }
      const evType = typeof ev.type === 'string' ? ev.type : '';
      // Advance the journal cursor above, but keep model-only copies out of turn state.
      if (evType === DshChildEvent.ToolResult && !isDshTranscriptAppend(ev)) {
        turn.skippedToolReplacements += 1;
        return false;
      }
      const data = publicDshEventData(evType, ev.data, turn.privateSettingsCalls);
      const eventTurnNumber = typeof data.turn === 'number' ? data.turn : null;

      if (evType === 'goal/change') {
        const op = typeof data.operation === 'string' ? data.operation : '';
        const updatedGoal = extractGoalFromDshPayload(
          data,
          activationForGoalOperation(op, turn.currentGoal?.activation),
        );
        turn.currentGoal = updatedGoal;
        this.persistAndEmitGoal(coworkSessionId, updatedGoal);

        if (op === DshGoalOperation.Create || op === DshGoalOperation.Resume) {
          turn.goalArmed = true;
        } else if (
          op === DshGoalOperation.Pause
          || op === DshGoalOperation.Complete
          || op === DshGoalOperation.Block
          || op === DshGoalOperation.Clear
        ) {
          turn.goalArmed = false;
          if (turn.waitingForNextGoalRound) {
            turn.waitingForNextGoalRound = false;
            if (op === DshGoalOperation.Pause) {
              turn.turnAborted = true;
            }
            return true;
          }
        }
        return false;
      }

      if (evType === 'plan/mode' && typeof data.active === 'boolean') {
        this.updateKnownPlanState(coworkSessionId, { active: data.active, pending: false });
        return false;
      }

      if (evType === DshChildEvent.Catalog) {
        const id = this.subagentSessions?.observeCatalog(coworkSessionId, data);
        if (id && typeof data.name === 'string') turn.subagentIdsByName.set(data.name, id);
        return false;
      }
      if (evType === DshChildEvent.User) {
        const source = record(data.source);
        if (source.kind === 'user' && isDshTranscriptAppend(ev)) {
          turn.steers.consume(source.rpcId);
        }
        if (source.kind === 'goal') {
          turn.waitingForNextGoalRound = false;
          turn.ignoreStaleAbortedTurnEnd = false;
          if (typeof source.round === 'number' && turn.currentGoal) {
            const updatedGoal: CoworkGoal = {
              ...turn.currentGoal,
              continuationTurns: source.round,
              updatedAt: Date.now(),
            };
            turn.currentGoal = updatedGoal;
            this.persistAndEmitGoal(coworkSessionId, updatedGoal);
          }
        } else if (
          !turn.ignoreStaleAbortedTurnEnd
          || (turn.requestId && source.rpcId === turn.requestId)
          || source.kind === DshChildEvent.Settled
        ) {
          turn.ignoreStaleAbortedTurnEnd = false;
        }
        const isUserAppendedMessage =
          source.kind === 'user'
          && isDshTranscriptAppend(ev)
          && (!turn.requestId || typeof source.rpcId !== 'string' || source.rpcId === turn.requestId);
        if (
          isUserAppendedMessage
          && !turn.ignoreStaleAbortedTurnEnd
          && turn.committedUserMessageSeq === null
          && typeof ev.seq === 'number'
        ) {
          turn.committedUserMessageSeq = ev.seq;
        }
        this.subagentSessions?.observeNotice(coworkSessionId, data, ev.time);
        if (source.kind === DshChildEvent.Settled && typeof source.senderSessionId === 'string') {
          turn.pendingSubagentResults.delete(formatStoredDshSessionId(source.senderSessionId));
        }
        if (source.kind === DshChildEvent.Settled || source.kind === 'goal') {
          this.emitResumedRunningStatus(turn);
        }
        return false;
      }

      if (evType === 'agent/inbox/spliced') {
        const target = typeof data.target === 'string' ? data.target : '';
        const start = typeof data.start === 'number' && Number.isInteger(data.start) ? data.start : 0;
        const removedCount = typeof data.removedCount === 'number' && Number.isInteger(data.removedCount)
          ? Math.max(0, data.removedCount)
          : 0;
        const inserted = Array.isArray(data.inserted) ? data.inserted : [];

        if (target === 'next-turn' && turn.inboxItemPending && turn.inboxItemIndex !== null) {
          if (turn.inboxItemIndex >= start && turn.inboxItemIndex < start + removedCount) {
            turn.inboxItemPending = false;
            turn.inboxItemIndex = null;
          } else if (turn.inboxItemIndex >= start + removedCount) {
            turn.inboxItemIndex += inserted.length - removedCount;
          }
        }

        if (turn.inboxSplicedSeq === null && typeof ev.seq === 'number' && inserted.length > 0) {
          const matchedIndex = inserted.findIndex((entry) => {
            const entrySource = record(record(entry).source);
            if (entrySource.kind !== 'user') return false;
            if (turn.requestId && typeof entrySource.rpcId === 'string') {
              return entrySource.rpcId === turn.requestId;
            }
            return !turn.ignoreStaleAbortedTurnEnd;
          });
          if (matchedIndex >= 0) {
            turn.inboxSplicedSeq = ev.seq;
            if (target === 'next-turn') {
              turn.inboxItemPending = true;
              turn.inboxItemIndex = start + matchedIndex;
            }
          }
        }
        return false;
      }

      if (evType === 'turn/start') {
        if (eventTurnNumber !== null) {
          turn.currentDshTurnNumber = eventTurnNumber;
          if (turn.cancelledDshTurnNumber === null || eventTurnNumber > turn.cancelledDshTurnNumber) {
            turn.ignoreStaleAbortedTurnEnd = false;
          }
        } else {
          turn.ignoreStaleAbortedTurnEnd = false;
        }
        if (!turn.ignoreStaleAbortedTurnEnd && turn.turnStartSeq === null && typeof ev.seq === 'number') {
          turn.turnStartSeq = ev.seq;
        }
        turn.waitingForNextGoalRound = false;
        this.emitResumedRunningStatus(turn);
        turn.lastFinalizedThinkingMessageId = null;
        turn.lastFinalizedThinkingText = '';
        turn.lastFinalizedAssistantMessageId = null;
        turn.lastFinalizedAssistantText = '';
        turn.lastCommittedAssistantSeq = null;
        turn.lastReplyFromPlanDeepSeek = undefined;
        return false;
      }

      if (evType === 'tool/call') {
        if (
          turn.ignoreStaleAbortedTurnEnd
          && eventTurnNumber !== null
          && turn.cancelledDshTurnNumber !== null
          && eventTurnNumber <= turn.cancelledDshTurnNumber
        ) {
          return false;
        }
        turn.ignoreStaleAbortedTurnEnd = false;
        turn.waitingForNextGoalRound = false;
        this.settleModelReconnect(turn, ModelReconnectStatus.Recovered);
        this.emitResumedRunningStatus(turn);
        turn.producedTurnProgress = true;
        this.finalizeActiveThinkingMessage(turn);
        this.finalizeActiveAssistantMessage(turn);
        this.discardReusableMessages(turn);
        turn.attemptThinkingMessageId = null;
        turn.attemptAssistantMessageId = null;
        turn.lastFinalizedThinkingMessageId = null;
        turn.lastFinalizedThinkingText = '';
        turn.lastFinalizedAssistantMessageId = null;
        turn.lastFinalizedAssistantText = '';
        turn.lastCommittedAssistantSeq = null;
        const callId = String(data.callId ?? randomUUID());
        const toolName = String(data.name ?? 'tool');
        const toolInput = parseToolArgs(data.arguments);
        if (this.onCapabilityUsed) {
          if (toolName === 'skill' && typeof toolInput.name === 'string' && toolInput.name.trim()) {
            this.onCapabilityUsed({ kind: CleanupCapabilityKind.Skill, itemId: toolInput.name.trim() });
          } else if (toolName === DECISION_EVALUATE_TOOL_NAME) {
            this.onCapabilityUsed({
              kind: CleanupCapabilityKind.DecisionModel,
              itemId: DECISION_MODEL_JEV_ITEM_ID,
            });
          } else if (toolName.startsWith('mcp__')) {
            const rest = toolName.slice('mcp__'.length);
            const sep = rest.indexOf('__');
            if (sep > 0) {
              this.onCapabilityUsed({ kind: CleanupCapabilityKind.McpServer, itemId: rest.slice(0, sep) });
            }
          }
        }
        if (isDshSubagentSpawn(toolName)) {
          turn.subagentTasksByCall.set(callId, typeof toolInput.prompt === 'string' ? toolInput.prompt : '');
        }
        const msg = this.store.addMessage(coworkSessionId, {
          type: 'tool_use',
          content: toolName,
          metadata: {
            toolUseId: callId,
            toolName,
            toolInput,
            seq: ev.seq,
          },
        });
        turn.toolCallMessageIds.set(callId, msg.id);
        this.emit('message', coworkSessionId, msg);
        return false;
      }

      if (evType === DshChildEvent.ToolResult) {
        if (
          turn.ignoreStaleAbortedTurnEnd
          && eventTurnNumber !== null
          && turn.cancelledDshTurnNumber !== null
          && eventTurnNumber <= turn.cancelledDshTurnNumber
        ) {
          return false;
        }
        this.emitResumedRunningStatus(turn);
        const messageObj = data.message as Record<string, unknown> | undefined;
        const callId = String(messageObj?.callId ?? messageObj?.toolCallId ?? data.callId ?? '');
        const text = extractTextFromContentBlocks(messageObj?.content ?? data.content);
        const resultMeta = record(data.meta);
        const resultMetadata = dshToolResultMetadata(data);
        const { isError } = resultMetadata;
        const subagentRunId = resultMeta.kind === DshChildEvent.Activation
          ? (
              (typeof resultMeta.name === 'string' ? turn.subagentIdsByName.get(resultMeta.name) : undefined)
              ?? (typeof resultMeta.childId === 'string' && resultMeta.childId.trim()
                ? formatStoredDshSessionId(resultMeta.childId.trim())
                : undefined)
            )
          : undefined;
        const task = turn.subagentTasksByCall.get(callId);
        if (subagentRunId && task !== undefined && !isError) turn.pendingSubagentResults.add(subagentRunId);
        if (subagentRunId && task) this.subagentSessions?.setTask(coworkSessionId, subagentRunId, task);
        if (subagentRunId && typeof resultMeta.agentId === 'string' && resultMeta.agentId.trim()) {
          this.subagentSessions?.setDelegatedAgent?.(coworkSessionId, subagentRunId, resultMeta.agentId.trim());
        }
        turn.subagentTasksByCall.delete(callId);
        const msg = this.store.addMessage(coworkSessionId, {
          type: 'tool_result',
          content: text,
          metadata: {
            toolUseId: callId,
            ...resultMetadata,
            ...(subagentRunId ? { subagentRunId } : {}),
            seq: ev.seq,
          },
        });
        this.emit('message', coworkSessionId, msg);
        return false;
      }

      if (evType === 'assistant/message') {
        // A cancelled previous turn can flush an interrupted assistant/message
        // just before its trailing aborted turn/end. Ignore it so we neither
        // duplicate the previous turn's partial bubble nor disarm the stale
        // aborted turn/end filter before turn/end arrives.
        const isStalePreviousTurnAssistant = turn.ignoreStaleAbortedTurnEnd && (
          data.interrupted === true
          || (
            eventTurnNumber !== null
            && turn.cancelledDshTurnNumber !== null
            && eventTurnNumber <= turn.cancelledDshTurnNumber
          )
        );
        if (isStalePreviousTurnAssistant) {
          return false;
        }
        if (eventTurnNumber !== null) {
          turn.currentDshTurnNumber = eventTurnNumber;
        }
        turn.ignoreStaleAbortedTurnEnd = false;
        turn.waitingForNextGoalRound = false;
        if (data.interrupted !== true) this.settleModelReconnect(turn, ModelReconnectStatus.Recovered);
        this.emitResumedRunningStatus(turn);
        turn.producedTurnProgress = true;
        const messageObj = data.message as Record<string, unknown> | undefined;
        // A resumed turn can have a missing or stale initial model selection.
        const source = record(messageObj?.source);
        turn.lastReplyFromPlanDeepSeek = typeof source.provider === 'string' && typeof source.model === 'string'
          ? isDshPlanDeepSeek(source.provider, source.model)
          : undefined;
        const rawContent = messageObj?.content ?? data.content;
        const text = extractTextFromContentBlocks(rawContent);
        const thinking = extractReasoningFromContentBlocks(rawContent);
        const seq = typeof ev.seq === 'number' ? ev.seq : undefined;
        const committed = dshCommittedReplyMetadata(data);
        const alreadyAppliedSeq = seq !== undefined && seq === turn.lastCommittedAssistantSeq;

        if (turn.currentThinkingMessageId) {
          if ((!turn.currentThinkingText || turn.followInterrupted) && thinking) {
            turn.currentThinkingText = thinking;
          }
          this.finalizeActiveThinkingMessage(turn, seq);
        } else if (turn.lastFinalizedThinkingMessageId) {
          const msgId = turn.lastFinalizedThinkingMessageId;
          const finalThinking = (turn.followInterrupted && thinking) || turn.lastFinalizedThinkingText || thinking;
          if (finalThinking !== turn.lastFinalizedThinkingText || (seq !== undefined && !alreadyAppliedSeq)) {
            const meta: Record<string, unknown> = {
              isThinking: true,
              isStreaming: false,
              ...(seq !== undefined ? { seq } : {}),
            };
            this.store.updateMessageContent(coworkSessionId, msgId, finalThinking, meta);
            this.emit('messageUpdate', coworkSessionId, msgId, finalThinking, meta);
          }
        } else if (thinking) {
          if (turn.reusableThinkingMessageId) {
            const msgId = turn.reusableThinkingMessageId;
            turn.reusableThinkingMessageId = null;
            const meta: Record<string, unknown> = {
              isThinking: true,
              isStreaming: false,
              ...(seq !== undefined ? { seq } : {}),
            };
            this.store.updateMessageContent(coworkSessionId, msgId, thinking, meta);
            this.emit('messageUpdate', coworkSessionId, msgId, thinking, meta);
          } else {
            const msg = this.store.addMessage(coworkSessionId, {
              type: 'assistant',
              content: thinking,
              metadata: {
                isThinking: true,
                ...(seq !== undefined ? { seq } : {}),
              },
            });
            this.emit('message', coworkSessionId, msg);
          }
        }

        if (turn.currentAssistantMessageId) {
          if ((!turn.currentAssistantText || turn.followInterrupted) && text) {
            turn.currentAssistantText = text;
          }
          this.finalizeActiveAssistantMessage(turn, seq, committed);
        } else if (turn.lastFinalizedAssistantMessageId) {
          const msgId = turn.lastFinalizedAssistantMessageId;
          const finalText = (turn.followInterrupted && text) || turn.lastFinalizedAssistantText || text;
          if (committed.isFinal || finalText !== turn.lastFinalizedAssistantText || (seq !== undefined && !alreadyAppliedSeq)) {
            const meta: Record<string, unknown> = {
              isStreaming: false,
              ...committed,
              ...assistantEventPosition(turn.dshSessionId, seq),
            };
            this.store.updateMessageContent(coworkSessionId, msgId, finalText, meta);
            this.emit('messageUpdate', coworkSessionId, msgId, finalText, meta);
          }
        } else if (text) {
          if (turn.reusableAssistantMessageId) {
            const msgId = turn.reusableAssistantMessageId;
            turn.reusableAssistantMessageId = null;
            const meta: Record<string, unknown> = {
              isStreaming: false,
              ...committed,
              ...assistantEventPosition(turn.dshSessionId, seq),
            };
            this.store.updateMessageContent(coworkSessionId, msgId, text, meta);
            this.emit('messageUpdate', coworkSessionId, msgId, text, meta);
          } else {
            const msg = this.store.addMessage(coworkSessionId, {
              type: 'assistant',
              content: text,
              metadata: { ...assistantEventPosition(turn.dshSessionId, seq), ...committed },
            });
            this.emit('message', coworkSessionId, msg);
          }
        }

        this.discardReusableMessages(turn);
        turn.attemptThinkingMessageId = null;
        turn.attemptAssistantMessageId = null;
        turn.lastFinalizedThinkingMessageId = null;
        turn.lastFinalizedThinkingText = '';
        turn.lastFinalizedAssistantMessageId = null;
        turn.lastFinalizedAssistantText = '';
        turn.lastCommittedAssistantSeq = null;
        if (!this.controlStreamRunning) {
          turn.pendingContextUsageRefresh = this.refreshAndEmitContextUsage(coworkSessionId, turn.checkAccess);
        }
        return false;
      }

      if (evType === 'llm/retry-started') {
        const state = turn.modelReconnect;
        if (state?.status === ModelReconnectStatus.Retrying && state.retryId && !state.retryStarted
          && state.retryId === data.retryId && state.attempt === data.retry) {
          this.persistModelRetry(turn, { ...state, retryStarted: true }, Date.now());
        }
        return false;
      }

      if (evType === 'llm/retry') {
        this.handleDshLlmRetry(turn, data, typeof ev.seq === 'number' ? ev.seq : undefined);
        return false;
      }

      if (evType === 'compaction/start') {
        this.emit('contextMaintenance', coworkSessionId, true);
        return false;
      }

      if (evType === 'compaction/end') {
        this.emit('contextMaintenance', coworkSessionId, false);
        const isManualCommand = typeof data.sourceCommandId === 'string' && data.sourceCommandId.length > 0;
        if (!isManualCommand) {
          const hasError = data.error !== undefined && data.error !== null;
          turn.autoCompactionOutcome = hasError
            ? TurnAutoCompactionOutcome.Failed
            : TurnAutoCompactionOutcome.Completed;
          turn.autoCompactionError = hasError
            ? (typeof data.error === 'string' ? data.error : String(data.error))
            : null;
          const compactionMessage = this.store.addMessage(coworkSessionId, {
            type: 'system',
            content: '',
            metadata: {
              kind: CoworkSystemMessageKind.ContextCompaction,
              mode: ContextCompactionMode.Auto,
              status: hasError
                ? ContextCompactionStatus.Failed
                : ContextCompactionStatus.Completed,
              compacted: !hasError,
              ...(typeof data.compactionId === 'string' ? { compactionId: data.compactionId } : {}),
              ...(typeof ev.seq === 'number' ? { seq: ev.seq } : {}),
            },
          });
          this.emit('message', coworkSessionId, compactionMessage);
        }
        if (!this.controlStreamRunning) {
          turn.pendingContextUsageRefresh = this.refreshAndEmitContextUsage(coworkSessionId, turn.checkAccess);
        }
        return false;
      }

      if (evType === 'turn/end') {
        if (turn.skippedToolReplacements > 0) {
          console.debug(`[DshRuntime] Skipped tool result replacements session=${coworkSessionId} count=${turn.skippedToolReplacements} endSeq=${ev.seq}`);
          turn.skippedToolReplacements = 0;
        }
        const turnError = extractTurnEndError(data.reason);
        if (turnError) {
          turn.ignoreStaleAbortedTurnEnd = false;
          turn.goalArmed = false;
          turn.turnError = turnError.message;
          turn.turnErrorCode = turnError.code ?? null;
        } else if (isAbortedTurnEndReason(data.reason)) {
          const isStaleCancelledTurn =
            turn.ignoreStaleAbortedTurnEnd
            || (
              eventTurnNumber !== null
              && turn.cancelledDshTurnNumber !== null
              && eventTurnNumber <= turn.cancelledDshTurnNumber
            );
          if (isStaleCancelledTurn) {
            turn.ignoreStaleAbortedTurnEnd = false;
            return false;
          }
          turn.goalArmed = false;
          turn.turnAborted = true;
          turn.replyInterrupted = (data.reason as { kind?: string }).kind === 'interrupted';
        } else if (isMaxTokensTurnEndReason(data.reason)) {
          // DSH goal-round-driver disarms on max-tokens; do not wait for another round.
          turn.ignoreStaleAbortedTurnEnd = false;
          turn.goalArmed = false;
          if (turn.lastReplyFromPlanDeepSeek ?? isDshPlanDeepSeek(turn.provider, turn.model)) {
            const notice = this.store.addMessage(coworkSessionId, {
              type: 'system',
              content: t('coworkOutputLimitReached'),
              metadata: { kind: CoworkSystemMessageKind.OutputLimit, seq: ev.seq },
            });
            this.emit('message', coworkSessionId, notice);
          }
        } else {
          turn.ignoreStaleAbortedTurnEnd = false;
          // A model can yield the native turn after delegating. Each child's settlement
          // schedules another parent turn on this same stream.
          if (turn.pendingSubagentResults.size > 0) return false;
          // While a DSH goal remains active and armed, goal-round-driver immediately
          // schedules the next round after this turn ends; keep following until the
          // goal completes, blocks, pauses, clears, or disarms.
          if (turn.goalArmed) {
            turn.waitingForNextGoalRound = true;
            return false;
          }
        }
        return true;
      }
    }

    return false;
  }

  private ensureThinkingMessage(turn: ActiveTurnState): string {
    if (turn.currentThinkingMessageId) return turn.currentThinkingMessageId;
    if (turn.reusableThinkingMessageId) {
      const msgId = turn.reusableThinkingMessageId;
      turn.reusableThinkingMessageId = null;
      turn.currentThinkingMessageId = msgId;
      turn.attemptThinkingMessageId = msgId;
      turn.currentThinkingText = '';
      turn.lastFinalizedThinkingMessageId = null;
      turn.lastFinalizedThinkingText = '';
      return msgId;
    }
    const msg = this.store.addMessage(turn.coworkSessionId, {
      type: 'assistant',
      content: '',
      metadata: { isThinking: true, isStreaming: true },
    });
    turn.currentThinkingMessageId = msg.id;
    turn.attemptThinkingMessageId = msg.id;
    turn.currentThinkingText = '';
    turn.lastFinalizedThinkingMessageId = null;
    turn.lastFinalizedThinkingText = '';
    this.emit('message', turn.coworkSessionId, msg);
    return msg.id;
  }

  private finalizeActiveThinkingMessage(turn: ActiveTurnState, seq?: number): void {
    if (!turn.currentThinkingMessageId) return;
    const msgId = turn.currentThinkingMessageId;
    this.streamUpdateThrottler.clearMessage(msgId);
    const thinking = turn.currentThinkingText;
    const meta: Record<string, unknown> = {
      isThinking: true,
      isStreaming: false,
      ...(seq !== undefined ? { seq } : {}),
    };
    this.store.updateMessageContent(turn.coworkSessionId, msgId, thinking, meta);
    this.emit('messageUpdate', turn.coworkSessionId, msgId, thinking, meta);
    turn.lastFinalizedThinkingMessageId = msgId;
    turn.lastFinalizedThinkingText = thinking;
    turn.currentThinkingMessageId = null;
    turn.currentThinkingText = '';
  }

  private ensureAssistantMessage(turn: ActiveTurnState): string {
    if (turn.currentAssistantMessageId) return turn.currentAssistantMessageId;
    if (turn.reusableAssistantMessageId) {
      const msgId = turn.reusableAssistantMessageId;
      turn.reusableAssistantMessageId = null;
      turn.currentAssistantMessageId = msgId;
      turn.attemptAssistantMessageId = msgId;
      turn.currentAssistantText = '';
      turn.lastFinalizedAssistantMessageId = null;
      turn.lastFinalizedAssistantText = '';
      return msgId;
    }
    const msg = this.store.addMessage(turn.coworkSessionId, {
      type: 'assistant',
      content: '',
      metadata: { isStreaming: true },
    });
    turn.currentAssistantMessageId = msg.id;
    turn.attemptAssistantMessageId = msg.id;
    turn.currentAssistantText = '';
    turn.lastFinalizedAssistantMessageId = null;
    turn.lastFinalizedAssistantText = '';
    this.emit('message', turn.coworkSessionId, msg);
    return msg.id;
  }

  private finalizeActiveAssistantMessage(turn: ActiveTurnState, seq?: number, committed?: { model?: string; isFinal: boolean }): void {
    if (!turn.currentAssistantMessageId) return;
    const msgId = turn.currentAssistantMessageId;
    this.streamUpdateThrottler.clearMessage(msgId);
    const text = turn.currentAssistantText;
    const meta: Record<string, unknown> = {
      isStreaming: false,
      ...committed,
      ...assistantEventPosition(turn.dshSessionId, seq),
    };
    this.store.updateMessageContent(turn.coworkSessionId, msgId, text, meta);
    this.emit('messageUpdate', turn.coworkSessionId, msgId, text, meta);
    turn.lastFinalizedAssistantMessageId = msgId;
    turn.lastFinalizedAssistantText = text;
    turn.currentAssistantMessageId = null;
    turn.currentAssistantText = '';
  }

  private resetAttemptMessagesForRetry(turn: ActiveTurnState): void {
    const thinkingId = turn.currentThinkingMessageId ?? turn.attemptThinkingMessageId;
    if (thinkingId) {
      this.streamUpdateThrottler.clearMessage(thinkingId);
      const meta = { isThinking: true, isStreaming: true };
      this.store.updateMessageContent(turn.coworkSessionId, thinkingId, '', meta);
      this.emit('messageUpdate', turn.coworkSessionId, thinkingId, '', meta);
      turn.reusableThinkingMessageId = thinkingId;
      if (turn.lastFinalizedThinkingMessageId === thinkingId) {
        turn.lastFinalizedThinkingMessageId = null;
        turn.lastFinalizedThinkingText = '';
      }
    }
    turn.currentThinkingMessageId = null;
    turn.currentThinkingText = '';
    turn.attemptThinkingMessageId = null;

    const assistantId = turn.currentAssistantMessageId ?? turn.attemptAssistantMessageId;
    if (assistantId) {
      this.streamUpdateThrottler.clearMessage(assistantId);
      const meta = { isStreaming: true };
      this.store.updateMessageContent(turn.coworkSessionId, assistantId, '', meta);
      this.emit('messageUpdate', turn.coworkSessionId, assistantId, '', meta);
      turn.reusableAssistantMessageId = assistantId;
      if (turn.lastFinalizedAssistantMessageId === assistantId) {
        turn.lastFinalizedAssistantMessageId = null;
        turn.lastFinalizedAssistantText = '';
      }
    }
    turn.currentAssistantMessageId = null;
    turn.currentAssistantText = '';
    turn.attemptAssistantMessageId = null;
  }

  private discardReusableMessages(turn: ActiveTurnState): void {
    if (turn.reusableThinkingMessageId) {
      this.streamUpdateThrottler.clearMessage(turn.reusableThinkingMessageId);
      this.store.deleteMessage?.(turn.coworkSessionId, turn.reusableThinkingMessageId);
      turn.reusableThinkingMessageId = null;
    }
    if (turn.reusableAssistantMessageId) {
      this.streamUpdateThrottler.clearMessage(turn.reusableAssistantMessageId);
      this.store.deleteMessage?.(turn.coworkSessionId, turn.reusableAssistantMessageId);
      turn.reusableAssistantMessageId = null;
    }
  }
}

const DSH_COMMAND_IMAGE_MEDIA_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

function buildCommandSubmitAttachments(
  imageAttachments?: CoworkStartOptions['imageAttachments'],
): DshCommandSubmitAttachment[] {
  const attachments: DshCommandSubmitAttachment[] = [];
  for (const img of imageAttachments ?? []) {
    if (!img || typeof img.base64Data !== 'string' || !img.base64Data) continue;
    const rawMedia = (img.mimeType || 'image/png').toLowerCase();
    const mediaType = DSH_COMMAND_IMAGE_MEDIA_TYPES.has(rawMedia)
      ? (rawMedia as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif')
      : 'image/png';
    attachments.push({
      type: 'image',
      mediaType,
      data: img.base64Data,
      ...(img.name ? { name: img.name } : {}),
    });
  }
  return attachments;
}

function extractInlineScreenshotImage(
  asset: unknown,
): { mimeType: string; base64Data: string; byteSize?: number } | null {
  if (!asset || typeof asset !== 'object') return null;
  const record = asset as Record<string, unknown>;
  const fallbackMime = typeof record.mimeType === 'string' && record.mimeType.trim()
    ? record.mimeType.trim()
    : 'image/png';
  if (typeof record.dataUrl === 'string' && record.dataUrl.trim()) {
    const match = /^data:([^;]+);base64,(.*)$/s.exec(record.dataUrl.trim());
    const base64Data = stripDataUrlPrefix(record.dataUrl);
    if (base64Data) {
      return { mimeType: match?.[1] || fallbackMime, base64Data };
    }
  }
  if (typeof record.base64Data === 'string' && record.base64Data.trim()) {
    const base64Data = stripDataUrlPrefix(record.base64Data);
    if (base64Data) {
      return { mimeType: fallbackMime, base64Data };
    }
  }
  return null;
}

function readAnnotationAssetData(
  readAsset: DshReadBrowserAnnotationAsset | undefined,
  sessionId: string,
  batchId: string,
  annotationId: string,
  assetId: string,
  fallbackMime: string,
): { mimeType: string; base64Data: string; byteSize?: number } | null {
  if (!readAsset || !batchId || !annotationId || !assetId) return null;
  const candidateDraftKeys = sessionId && sessionId !== 'home' ? [sessionId, 'home'] : ['home'];
  for (const draftKey of candidateDraftKeys) {
    try {
      const loaded = readAsset({ draftKey, batchId, annotationId, assetId });
      if (!loaded || typeof loaded.dataUrl !== 'string' || !loaded.dataUrl.trim()) continue;
      const match = /^data:([^;]+);base64,(.*)$/s.exec(loaded.dataUrl.trim());
      const base64Data = stripDataUrlPrefix(loaded.dataUrl);
      if (!base64Data) continue;
      return {
        mimeType: match?.[1] || fallbackMime,
        base64Data,
        ...(typeof loaded.byteSize === 'number' ? { byteSize: loaded.byteSize } : {}),
      };
    } catch {
      // Try next fallback draftKey or continue without screenshot attachment.
    }
  }
  return null;
}

function prepareBrowserAnnotationsForPrompt(
  sessionId: string,
  browserAnnotations: CoworkStartOptions['browserAnnotations'],
  imageAttachments: CoworkStartOptions['imageAttachments'],
  readBrowserAnnotationAsset?: DshReadBrowserAnnotationAsset,
): {
  browserAnnotationSection: string;
  imageAttachments: NonNullable<CoworkStartOptions['imageAttachments']>;
} {
  const effectiveImages = [...(imageAttachments ?? [])];
  const normalized = normalizeBrowserAnnotationBatches(browserAnnotations);
  if (normalized.length === 0) {
    return { browserAnnotationSection: '', imageAttachments: effectiveImages };
  }

  const preparedBatches: CoworkBrowserAnnotationMessageBatch[] = normalized.map((batch) => ({
    ...batch,
    annotations: batch.annotations.map((annotation) => {
      if (annotation.screenshot.status !== BrowserAnnotationScreenshotStatus.Ready) {
        return annotation;
      }
      const existingIndex = annotation.screenshot.asset.transportImageIndex;
      const alreadyAttached = typeof existingIndex === 'number'
        && Number.isInteger(existingIndex)
        && existingIndex >= 1
        && existingIndex <= effectiveImages.length;
      if (alreadyAttached) {
        return annotation;
      }

      const fallbackMime = annotation.screenshot.asset.mimeType || 'image/png';
      const resolved = extractInlineScreenshotImage(annotation.screenshot.asset)
        ?? readAnnotationAssetData(
          readBrowserAnnotationAsset,
          sessionId,
          batch.id,
          annotation.id,
          annotation.screenshot.asset.assetId,
          fallbackMime,
        );
      if (!resolved) {
        return annotation;
      }

      const nextIndex = effectiveImages.length + 1;
      effectiveImages.push({
        name: `browser-annotation-${nextIndex}.png`,
        mimeType: resolved.mimeType,
        base64Data: resolved.base64Data,
        ...(typeof resolved.byteSize === 'number' && resolved.byteSize > 0 ? { sizeBytes: resolved.byteSize } : {}),
        role: CoworkImageAttachmentRole.BrowserAnnotation,
      });

      return {
        ...annotation,
        screenshot: {
          ...annotation.screenshot,
          asset: {
            ...annotation.screenshot.asset,
            transportImageIndex: nextIndex,
          },
        },
      };
    }),
  }));

  return {
    browserAnnotationSection: buildBrowserAnnotationPromptSection(preparedBatches),
    imageAttachments: effectiveImages,
  };
}

function buildPromptContentParts(
  prompt: string,
  turnPrefix: string,
  imageAttachments?: CoworkStartOptions['imageAttachments'],
): DshPromptPart[] {
  const parts: DshPromptPart[] = [];
  const fullText = turnPrefix
    ? `${turnPrefix}\n\n${prompt}`.trim()
    : prompt;
  if (fullText.length > 0) {
    parts.push({ type: 'text', text: fullText });
  }
  for (const img of imageAttachments ?? []) {
    if (!img || typeof img.base64Data !== 'string') continue;
    const data = stripDataUrlPrefix(img.base64Data);
    if (!data) continue;
    parts.push({
      type: 'image',
      mediaType: img.mimeType || 'image/png',
      data,
    });
  }
  return parts;
}

function parseProviderModelRef(ref: string): DshModelSelection | null {
  const idx = ref.indexOf('/');
  if (idx <= 0 || idx >= ref.length - 1) return null;
  return {
    provider: canonicalizeDshProviderId(ref.slice(0, idx)),
    model: ref.slice(idx + 1),
  };
}

function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

function extractStreamChunkDelta(chunk: Record<string, unknown> | undefined): string {
  if (!chunk) return '';
  if (typeof chunk.text === 'string') return chunk.text;
  if (typeof chunk.delta === 'string') return chunk.delta;
  return '';
}

function isFailedAssistantStreamOutcome(outcome: unknown): boolean {
  if (!outcome || typeof outcome !== 'object') return false;
  const record = outcome as { kind?: unknown; eventType?: unknown };
  if (record.kind === 'abandoned') return true;
  return record.kind === 'committed' && record.eventType === 'assistant/attempt';
}

function extractTurnEndError(reason: unknown): ExtractedTurnEndError | null {
  if (!reason || typeof reason !== 'object') return null;
  const record = reason as {
    kind?: unknown;
    error?: { message?: unknown; code?: unknown; status?: unknown } | string;
  };
  if (record.kind !== 'error') return null;
  if (typeof record.error === 'string' && record.error.trim()) {
    return { message: record.error.trim() };
  }
  if (record.error && typeof record.error === 'object') {
    const code = typeof record.error.code === 'string' && record.error.code.trim()
      ? record.error.code.trim()
      : undefined;
    const gatewayMessage = normalizedGatewayMessage(code, record.error.status, record.error.message);
    if (gatewayMessage) return { message: gatewayMessage, code };
    if (code === 'LOBSTER_EDIT_REPEATED_FAILURE') return { message: t('coworkEditRepeatedFailure'), code };
    if (code === 'LOBSTER_EDIT_NO_PROGRESS') return { message: t('coworkEditNoProgress'), code };
    if (code === 'LOBSTER_OUTPUT_NO_PROGRESS') return { message: t('coworkOutputNoProgress'), code };
    if (typeof record.error.message === 'string' && record.error.message.trim()) {
      return { message: record.error.message.trim(), ...(code ? { code } : {}) };
    }
    if (code) {
      return { message: code, code };
    }
  }
  return { message: 'Agent turn failed' };
}

function isAbortedTurnEndReason(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const { kind } = reason as { kind?: unknown };
  return kind === 'aborted' || kind === 'interrupted';
}

function isMaxTokensTurnEndReason(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  return (reason as { kind?: unknown }).kind === 'max-tokens';
}

function extractTextFromContentBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type?: string; text?: string } => Boolean(block && typeof block === 'object'))
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!)
    .join('');
}

function extractReasoningFromContentBlocks(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type?: string; text?: string; thinking?: string } => Boolean(block && typeof block === 'object'))
    .filter((block) => block.type === 'reasoning' || block.type === 'thinking')
    .map((block) => (typeof block.text === 'string' ? block.text : typeof block.thinking === 'string' ? block.thinking : ''))
    .filter(Boolean)
    .join('');
}

function asNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function asPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function extractContextUsageFromProjections(
  sessionId: string,
  dshSessionId: string,
  projections: Record<string, unknown> | null,
  contextWindowOverride?: number | null,
): CoworkContextUsage | null {
  if (!projections || typeof projections !== 'object') return null;
  const values = asPlainRecord(projections.values) ?? projections;

  const contextPressure = asPlainRecord(values.contextPressure);
  const tokenUsage = asPlainRecord(values.tokenUsage);
  const sessionStats = asPlainRecord(values.sessionStats);
  const contextBreakdown = asPlainRecord(values.contextBreakdown);
  const legacyMeter = asPlainRecord(values.tokenMeter);

  const projectedTokens = asNonNegativeNumber(contextPressure?.projectedTokens);
  const pressureTokens = asNonNegativeNumber(contextPressure?.pressureTokens);
  const pressureContextWindow = asPositiveNumber(contextPressure?.contextWindow);

  const legacyUsed = asNonNegativeNumber(legacyMeter?.usedTokens)
    ?? asNonNegativeNumber(legacyMeter?.inputTokens);
  const legacyContextWindow = asPositiveNumber(legacyMeter?.contextWindow)
    ?? asPositiveNumber(legacyMeter?.contextTokens);

  let breakdownTotal: number | undefined;
  let breakdown: CoworkContextUsageBreakdown | undefined;
  if (contextBreakdown) {
    const sys = asNonNegativeNumber(contextBreakdown.systemTokens);
    const tools = asNonNegativeNumber(contextBreakdown.toolsTokens);
    const msgs = asNonNegativeNumber(contextBreakdown.messageTokens);
    if (sys !== undefined || tools !== undefined || msgs !== undefined) {
      const systemTokens = sys ?? 0;
      const toolsTokens = tools ?? 0;
      const messageTokens = msgs ?? 0;
      const sum = systemTokens + toolsTokens + messageTokens;
      if (sum > 0) {
        breakdownTotal = sum;
        breakdown = { systemTokens, toolsTokens, messageTokens };
      }
    }
  }

  let tokenUsageFallback: number | undefined;
  let parsedTokenUsage: CoworkSessionTokenUsage | undefined;
  if (tokenUsage) {
    const uncached = asNonNegativeNumber(tokenUsage.uncachedInputTokens) ?? 0;
    const cacheRead = asNonNegativeNumber(tokenUsage.cacheReadTokens) ?? 0;
    const cacheWrite = asNonNegativeNumber(tokenUsage.cacheWriteTokens) ?? 0;
    const output = asNonNegativeNumber(tokenUsage.outputTokens) ?? 0;
    const promptSide = uncached + cacheRead + cacheWrite;
    if (promptSide > 0) {
      tokenUsageFallback = promptSide;
    } else if (output > 0) {
      tokenUsageFallback = output;
    }
    if (promptSide + output > 0) {
      parsedTokenUsage = {
        uncachedInputTokens: uncached,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        outputTokens: output,
      };
    }
  }

  let parsedSessionStats: CoworkSessionStats | undefined;
  if (sessionStats) {
    const turns = asNonNegativeNumber(sessionStats.turns) ?? 0;
    const steps = asNonNegativeNumber(sessionStats.steps) ?? 0;
    const llmMs = asNonNegativeNumber(sessionStats.llmMs) ?? 0;
    const toolMs = asNonNegativeNumber(sessionStats.toolMs) ?? 0;
    const ttftMs = asNonNegativeNumber(sessionStats.ttftMs) ?? 0;
    const ttftSteps = asNonNegativeNumber(sessionStats.ttftSteps) ?? 0;
    const decodeMs = asNonNegativeNumber(sessionStats.decodeMs) ?? 0;
    const decodeTokens = asNonNegativeNumber(sessionStats.decodeTokens) ?? 0;
    if (steps > 0 || llmMs > 0 || toolMs > 0 || decodeMs > 0) {
      parsedSessionStats = {
        turns,
        steps,
        llmMs,
        toolMs,
        ttftMs,
        ttftSteps,
        decodeMs,
        decodeTokens,
      };
    }
  }

  const usedTokens = projectedTokens
    ?? pressureTokens
    ?? legacyUsed
    ?? breakdownTotal
    ?? tokenUsageFallback;

  // DSH `contextBreakdown` estimates each bucket with raw `chars / 4`, which stays
  // accurate for English/JSON system prompts & tool definitions but diverges in
  // both directions on conversation messages compared to provider-anchored
  // `usedTokens` (under-estimating CJK, Base64/Hex, and Qwen single-digit tokens;
  // over-estimating highly repetitive ASCII/separator logs). Reconcile in both
  // directions so the breakdown rows always match the displayed total.
  if (breakdown && breakdownTotal !== undefined && usedTokens !== undefined && usedTokens !== breakdownTotal) {
    const fixedPrefix = breakdown.systemTokens + breakdown.toolsTokens;
    if (usedTokens === 0) {
      breakdown = undefined;
    } else if (breakdown.messageTokens > 0 && usedTokens > fixedPrefix) {
      breakdown = {
        systemTokens: breakdown.systemTokens,
        toolsTokens: breakdown.toolsTokens,
        messageTokens: usedTokens - fixedPrefix,
      };
    } else {
      const scaledSystem = Math.round((breakdown.systemTokens / breakdownTotal) * usedTokens);
      const scaledTools = Math.round((breakdown.toolsTokens / breakdownTotal) * usedTokens);
      const scaledMessages = Math.max(0, usedTokens - scaledSystem - scaledTools);
      breakdown = {
        systemTokens: scaledSystem,
        toolsTokens: Math.max(0, usedTokens - scaledSystem - scaledMessages),
        messageTokens: scaledMessages,
      };
    }
  }

  const overrideWindow = asPositiveNumber(contextWindowOverride);
  const resolvedProjectionWindow = pressureContextWindow ?? legacyContextWindow;
  if (usedTokens === undefined && resolvedProjectionWindow === undefined && !parsedSessionStats) {
    return null;
  }

  const contextTokens = overrideWindow ?? resolvedProjectionWindow;
  const percent = usedTokens !== undefined && contextTokens && contextTokens > 0
    ? Math.min(100, Math.max(0, Math.round((usedTokens / contextTokens) * 100)))
    : undefined;
  const status: CoworkContextUsage['status'] = percent === undefined
    ? 'unknown'
    : percent >= 90
      ? 'danger'
      : percent >= 75
        ? 'warning'
        : 'normal';

  const modelSelection = asPlainRecord(values.modelSelection);
  const selectedModel = asPlainRecord(modelSelection?.lastUsed) ?? asPlainRecord(modelSelection?.next);
  const model = typeof selectedModel?.model === 'string' && selectedModel.model.trim()
    ? (typeof selectedModel.provider === 'string' && selectedModel.provider.trim()
        ? `${selectedModel.provider.trim()}/${selectedModel.model.trim()}`
        : selectedModel.model.trim())
    : undefined;

  return {
    sessionId,
    sessionKey: dshSessionId,
    usedTokens,
    contextTokens,
    percent,
    ...(breakdown ? { breakdown } : {}),
    ...(parsedTokenUsage ? { tokenUsage: parsedTokenUsage } : {}),
    ...(parsedSessionStats ? { sessionStats: parsedSessionStats } : {}),
    status,
    ...(model ? { model } : {}),
    updatedAt: Date.now(),
  };
}

export { extractGoalFromDshPayload, extractGoalFromProjections };
export { isGoalCommandPrompt } from '../dsh/dshGoalPrompt';
