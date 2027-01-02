import type { OpenClawSessionPatch } from '../../../common/openclawSession';
import type { UsageContext } from '../../../shared/analytics/usage';
import type { CoworkStagedAttachmentInput } from '../../../shared/attachments/types';
import type { ApprovalDecisionOptions, ApprovalDecisionOutcome, ApprovalReconcileOptions, ApprovalState, RemoteInteractionConfiguration } from '../../../shared/cowork/approval';
import type { CoworkBrowserAnnotationMessageBatch } from '../../../shared/cowork/browserAnnotations';
import type {
  CoworkBtwAbortResponse,
  CoworkBtwEntry,
  CoworkBtwSubmitResponse,
} from '../../../shared/cowork/btw';
import type { ManualCompactionRequest } from '../../../shared/cowork/contextMaintenance';
import type {
  CoworkGoal,
  CoworkGoalActionRequest,
  CoworkGoalActionResult,
  CoworkGoalCommandResult,
} from '../../../shared/cowork/goal';
import type { CoworkImageAttachmentPayload } from '../../../shared/cowork/imageAttachments';
import type { CoworkMessageEditRequest, CoworkMessageVersionSwitchRequest } from '../../../shared/cowork/messageEdit';
import type {
  CoworkCollaborationMode,
  CoworkPlanState,
  CoworkSessionModesSnapshot,
  CoworkSetPlanModeResult,
} from '../../../shared/cowork/planMode';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import type { CoworkSteerContent, CoworkSteerResponse } from '../../../shared/cowork/steer';
import type { DshPermissionPreset, DshRemoteTurnUnknownReason, DshSessionIdleReason, RetainedImPlatform } from '../../../shared/dshEngine/hostConstants';
import type {
  KitReference,
  ResolvedKitCapabilities,
} from '../../../shared/kit/constants';
import type { MediaSelection } from '../../../shared/media/defaultPolicy';
import type { LocalQuestionState, QuestionAnswers, QuestionDecisionOptions, QuestionDecisionOutcome, QuestionStatus } from '../../../shared/remote/questions';
import type { SkinWorkflowKind } from '../../../shared/skin/constants';
import type { CoworkMessage, CoworkSessionStatus } from '../../coworkStore';
import type { QuestionRegistration } from '../../remote/remoteQuestionService';

export type CoworkAgentEngine = 'dsh';

export type PermissionResult =
  | {
      behavior: 'allow';
      updatedInput?: Record<string, unknown>;
      updatedPermissions?: Record<string, unknown>[];
      toolUseID?: string;
    }
  | {
      behavior: 'deny';
      message: string;
      interrupt?: boolean;
      toolUseID?: string;
    };

export const ENGINE_SWITCHED_CODE = 'ENGINE_SWITCHED';

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId?: string | null;
  approval?: ApprovalState;
}

export const CoworkRuntimeDiagnosticEvent = { ExecutionAccepted: 'executionAccepted', RunReconciliationRequired: 'runReconciliationRequired' } as const;

export const CoworkRuntimeLifecycleEvent = { GatewayReady: 'gatewayReady' } as const;

/** Captured before stop clears the active turn and its gateway run ids. */
export type CoworkStoppedTurn = {
  userMessageId?: string;
  traceId?: string;
  runIds: string[];
  startedAt?: number;
};

export interface CoworkSessionIdleProof {
  idle: boolean;
  reason?: DshSessionIdleReason;
  lastTurnEndAt?: number | null;
}

export interface CoworkRuntimeEvents {
  [CoworkRuntimeLifecycleEvent.GatewayReady]: () => void;
  [CoworkRuntimeDiagnosticEvent.RunReconciliationRequired]: (sessionId: string, nativeRequestId: string) => void;
  [CoworkRuntimeDiagnosticEvent.ExecutionAccepted]: (sessionId: string, gatewayRunId: string) => void;
  message: (sessionId: string, message: CoworkMessage, beforeMessageId?: string) => void;
  messageUpdate: (sessionId: string, messageId: string, content: string, metadata?: Record<string, unknown>) => void;
  sessionStatus: (sessionId: string, status: CoworkSessionStatus) => void;
  btwResult: (sessionId: string, result: CoworkBtwEntry) => void;
  goalUpdate: (sessionId: string, goal: CoworkGoal | null) => void;
  planUpdate: (sessionId: string, plan: CoworkPlanState) => void;
  contextUsageUpdate: (sessionId: string, usage: CoworkContextUsage) => void;
  contextMaintenance: (sessionId: string, active: boolean, manualRequest?: ManualCompactionRequest) => void;
  permissionRequest: (sessionId: string, request: PermissionRequest) => void;
  permissionResolved: (sessionId: string, requestId: string) => void;
  permissionState: (sessionId: string, state: ApprovalState) => void;
  runTermination: (sessionId: string, requestId: string, status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted', failure?: string) => void;
  complete: (sessionId: string, claudeSessionId: string | null, options?: { externalUsage: true }) => void;
  error: (sessionId: string, error: string, options?: { externalUsage: true }) => void;
  sessionStopped: (sessionId: string, turn?: CoworkStoppedTurn) => void;
}

export type CoworkContextUsageBreakdown = {
  systemTokens: number;
  toolsTokens: number;
  messageTokens: number;
};

export type CoworkSessionTokenUsage = {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
};

export type CoworkSessionStats = {
  turns: number;
  steps: number;
  llmMs: number;
  toolMs: number;
  ttftMs: number;
  ttftSteps: number;
  decodeMs: number;
  decodeTokens: number;
};

export type CoworkContextUsage = {
  sessionId: string;
  sessionKey?: string;
  usedTokens?: number;
  contextTokens?: number;
  percent?: number;
  breakdown?: CoworkContextUsageBreakdown;
  tokenUsage?: CoworkSessionTokenUsage;
  sessionStats?: CoworkSessionStats;
  compactionCount?: number;
  status: 'unknown' | 'normal' | 'warning' | 'danger' | 'compacting';
  latestCompactionCheckpointId?: string;
  latestCompactionReason?: string;
  latestCompactionCreatedAt?: number;
  model?: string;
  updatedAt: number;
};

export type CoworkForkCompactionSummary = {
  summary: string;
  sessionKey: string;
  checkpointId?: string;
  reason?: string;
  createdAt?: number;
  tokensBefore?: number;
  tokensAfter?: number;
  truncated?: boolean;
};

export type CoworkImageAttachment = CoworkImageAttachmentPayload;

export type CoworkLocalMediaAttachment = {
  localPath: string;
  mimeType?: string;
  name?: string;
  weixinFileKeys?: string[];
};

export type CoworkMediaAttachmentRef = {
  imageEdit?: import('../../../shared/imageEditing/types').ImageEditRequest;
  token: string;
  mediaType: 'image' | 'video' | 'audio';
  index: number;
  fileId: string;
  fileName: string;
  mimeType: string;
  localPath?: string;
  remoteUrl?: string;
  dataUrl?: string;
  role?: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video' | 'reference_audio';
};

export type CoworkMediaSelection = MediaSelection;

export interface CoworkSteerDispatch {
  content?: CoworkSteerContent;
  activeOnly?: boolean;
  checkAccess(): void;
  submitContinuation(): Promise<void>;
}

/** Internal DSH dispatch hooks installed only by the desktop command service. */
export interface CoworkRemoteTurnOptions {
  readonly verifyFilesBeforeDispatch?: () => Promise<void>;
  /** A returned guard runs immediately before each transport POST, including cookie retries. */
  readonly beforeDispatch: (nativeSessionId: string, requestId: string) => void | (() => void);
  readonly onAccepted: (nativeSessionId: string, requestId: string) => void;
  readonly assertDelegate: (targetAgentId: string, callerAgentId?: string) => void;
  readonly allowedAgentIds: readonly string[];
}

export type CoworkStartOptions = {
  imPlatform?: RetainedImPlatform;
  imSessionTitle?: string;
  imDeliveryInstruction?: string;
  remoteTurn?: CoworkRemoteTurnOptions;
  beforeImDispatch?: (nativeId: string, requestId: string, userMessageId?: string) => void;
  localTurnEvidence?: Pick<CoworkRemoteTurnOptions, 'beforeDispatch' | 'onAccepted'> & { notDispatched?: () => void };
  submissionOwner?: string;
  requestId?: string;
  checkAccount?: () => void;
  analytics?: UsageContext;
  skipInitialUserMessage?: boolean;
  /** Optional user-facing message text to persist when it differs from the model prompt. */
  userMessageContent?: string;
  skillIds?: string[];
  messageSkillIds?: string[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  systemPrompt?: string;
  collaborationMode?: CoworkCollaborationMode;
  skipTodoUpdates?: boolean;
  autoApprove?: boolean;
  workspaceRoot?: string;
  confirmationMode?: 'modal' | 'text';
  imageAttachments?: CoworkImageAttachment[];
  stagedAttachments?: CoworkStagedAttachmentInput[];
  localMediaAttachments?: CoworkLocalMediaAttachment[];
  agentId?: string;
  mediaSelection?: CoworkMediaSelection;
  bindMediaTurn?: () => void;
  workflowKind?: SkinWorkflowKind;
  mediaReferences?: CoworkMediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
};

export type CoworkContinueOptions = {
  workbenchTurn?: import('../dsh/workbenchSubmission').WorkbenchSubmission;
  /** Desktop file discovery must finish before the native turn can write to the workspace. */
  fileBaseline?: Promise<void>;
  imPlatform?: RetainedImPlatform;
  imSessionTitle?: string;
  imDeliveryInstruction?: string;
  remoteTurn?: CoworkRemoteTurnOptions;
  beforeImDispatch?: (nativeId: string, requestId: string, userMessageId?: string) => void;
  localTurnEvidence?: Pick<CoworkRemoteTurnOptions, 'beforeDispatch' | 'onAccepted'> & { notDispatched?: () => void };
  submissionOwner?: string;
  checkAccount?: () => void;
  /** The edit operation and acceptance callback belong to the main process. */
  messageEditOperationId?: string;
  requestId?: string;
  onAccepted?: () => void;
  analytics?: UsageContext;
  skipInitialUserMessage?: boolean;
  /** Optional user-facing message text to persist when it differs from the model prompt. */
  userMessageContent?: string;
  systemPrompt?: string;
  collaborationMode?: CoworkCollaborationMode;
  skipTodoUpdates?: boolean;
  skillIds?: string[];
  messageSkillIds?: string[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  imageAttachments?: CoworkImageAttachment[];
  stagedAttachments?: CoworkStagedAttachmentInput[];
  localMediaAttachments?: CoworkLocalMediaAttachment[];
  mediaSelection?: CoworkMediaSelection;
  bindMediaTurn?: () => void;
  workflowKind?: SkinWorkflowKind;
  mediaReferences?: CoworkMediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
};

export interface CoworkSessionPatchResult {
  modelOverride?: string;
  resolvedModelRef?: string;
  thinkingLevel?: string;
}

export interface CoworkSessionRecoverySnapshot {
  gatewayBootId: string;
  gatewayProcessPid?: number;
  previousWriterStopped?: boolean;
  sessionKey: string;
  runId?: string;
  hasActiveRun?: boolean;
  idleChildrenConfirmed?: boolean;
  activity?: { nextStep?: number; nextTurn?: number; linkedSteps?: number; children?: number; agentRunning?: boolean };
  status: 'unknown' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  unknownReason?: DshRemoteTurnUnknownReason;
  foreignSourceKinds?: string[];
  configuration?: { modelOverride: string; thinkingLevel: string };
}

export type CoworkModelProjection = Partial<Pick<import('../../coworkStore').CoworkSession,
  'modelPresetId' | 'contextWindowOverride' | 'contextWindowOwnerKey'>>;
export type CoworkModelConfigurationWriter = (sessionId: string, patch: OpenClawSessionPatch,
  projection: CoworkModelProjection) => Promise<CoworkSessionPatchResult | void>;
export interface CoworkModelOperationProof { nativeId: string; targetHash: string }

export interface CoworkRuntime {
  on<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this;
  off<U extends keyof CoworkRuntimeEvents>(
    event: U,
    listener: CoworkRuntimeEvents[U],
  ): this;
  startSession(sessionId: string, prompt: string, options?: CoworkStartOptions): Promise<void>;
  continueSession(sessionId: string, prompt: string, options?: CoworkContinueOptions): Promise<void>;
  forkDshSession?(sessionId: string, atSeq?: number, assertCurrent?: () => void): Promise<{ dshSessionId: string; storedSessionId: string; discard?: () => Promise<void> }>;
  updateQueuedMessage?(
    sessionId: string,
    itemId: string,
    action: { kind: 'edit'; content: Array<{ type: 'text'; text: string }> } | { kind: 'remove' } | { kind: 'steer' },
  ): Promise<{ accepted: boolean }>;
  editMessage?(request: CoworkMessageEditRequest, options: CoworkContinueOptions): Promise<void>;
  recoverMessageEdit?(sessionId: string, operationId: string): Promise<void>;
  hasPendingMessageEdit?(sessionId: string): boolean;
  switchMessageVersion?(request: CoworkMessageVersionSwitchRequest): Promise<string | undefined>;
  reconcileMessageVersionSwitch?(sessionId: string): Promise<void>;
  submitBtw?(sessionId: string, question: string, runId: string): Promise<CoworkBtwSubmitResponse>;
  abortBtw?(sessionId: string, runId: string): Promise<CoworkBtwAbortResponse>;
  submitSteer?(sessionId: string, text: string, clientSteerId: string, dispatch?: CoworkSteerDispatch): Promise<CoworkSteerResponse>;
  runGoalCommand?(sessionId: string, command: string, checkAccess?: () => void): Promise<CoworkGoalCommandResult>;
  runGoalAction?(request: CoworkGoalActionRequest, checkAccess?: () => void): Promise<CoworkGoalActionResult>;
  setPlanMode?(sessionId: string, active: boolean, checkAccess?: () => void): Promise<CoworkSetPlanModeResult>;
  hydrateSessionModes?(sessionId: string, checkAccess?: () => void): Promise<CoworkSessionModesSnapshot>;
  getKnownPlanState?(sessionId: string): CoworkPlanState | null;
  patchRemoteSession?(sessionId: string, patch: OpenClawSessionPatch, beforeDispatch: (proof?: CoworkModelOperationProof) => void, operationId: string, check: () => void, localWhenUnbound?: boolean): Promise<CoworkSessionPatchResult | void>;
  queryModelOperation?(sessionId: string, operationId: string, proof: CoworkModelOperationProof, confirmNotReceived?: boolean): Promise<boolean | { matched: true; reasoningFallback: true } | typeof import('../../../shared/remote/input').RemoteInputOperationPhase.KnownNotApplied>;
  patchSession?(sessionId: string, patch: OpenClawSessionPatch): Promise<CoworkSessionPatchResult | void>;
  setSessionPermissionPreset?(preset: DshPermissionPreset, sessionId: string, checkAccess?: () => void, remoteOnly?: boolean): Promise<void>;
  getRecoveryGatewayBootId?(): string;
  getRecoveryGatewayProcessPid?(): number | undefined;
  querySessionRecovery?(sessionId: string, gatewayRunId?: string, writerPid?: number, beforeApply?: () => void): Promise<CoworkSessionRecoverySnapshot | null>;
  querySessionIdle?(sessionId: string, options?: { allowOrphanedOpenTurn?: boolean }, beforeApply?: () => void): Promise<CoworkSessionIdleProof | null>;
  restoreSessionObservation?(sessionId: string, remoteRunId: string, snapshot: CoworkSessionRecoverySnapshot, beforeApply?: () => void): boolean | Promise<boolean>;
  reconcileTerminalActiveTurn?(
    sessionId: string,
    gatewayRunId: string,
    status: 'succeeded' | 'failed' | 'cancelled' | 'interrupted',
    beforeApply?: () => void,
  ): Promise<boolean>;
  getContextUsage?(sessionId: string): Promise<CoworkContextUsage | null>;
  compactContext?(sessionId: string, startedAt?: number): Promise<{ compacted: boolean; reason?: string; usage?: CoworkContextUsage | null }>;
  /**
   * Rotate the underlying engine context for an existing CoworkSession in place
   * (used by IM `/new`, `/clear`, `/reset`) while keeping the same sidebar
   * session, mapping, history transcript, model selection, and permission mode.
   */
  resetSessionContext?(sessionId: string): Promise<{ previousDshSessionId: string | null; nextDshSessionId: string | null }>;
  getForkCompactionSummary?(sessionId: string, beforeCreatedAt?: number): Promise<CoworkForkCompactionSummary | null>;
  stopSession(sessionId: string): void;
  stopDesktopSession?(sessionId: string, checkAccess?: () => void): Promise<boolean>;
  cancelSessionConfirmed?(sessionId: string, timeoutMs?: number, checkAccess?: () => void,
    checkReturnedInput?: (requestId: string) => void): Promise<boolean>;
  respondToPermissionConfirmed?(requestId: string, result: PermissionResult, options?: ApprovalDecisionOptions): Promise<ApprovalDecisionOutcome>;
  getPermissionState?(requestId: string): ApprovalState | null;
  isLocalOnlyInteraction?(id: string): boolean;
  listPendingPermissions?(): Array<{ sessionId: string; request: PermissionRequest }>;
  getApprovalSubmission?(submissionId: string): ApprovalDecisionOutcome | null;
  reconcileApprovalSubmission?(submissionId: string, options?: ApprovalReconcileOptions): Promise<ApprovalDecisionOutcome | null>;
  configureDualApproval?(configuration: RemoteInteractionConfiguration): void;
  supportsDualApproval?(): boolean;
  supportsRemoteTurns?(): boolean;
  supportsLocalTurnEvidence?(): boolean;
  supportsRemoteQuestions?(): boolean;
  probeRemoteDecisions?(): Promise<boolean>;
  expirePermissions?(now?: number): void;
  closeSessionPermissions?(sessionId: string, runId: string | null, status?: 'cancelled' | 'expired' | 'superseded'): void;
  stopAllSessions(): void;
  respondToPermission(requestId: string, result: PermissionResult): void | Promise<void>;
  registerQuestion?(input: QuestionRegistration): LocalQuestionState | null;
  settleQuestion?(requestId: string, result: { status: Exclude<QuestionStatus, 'pending'>; answers?: QuestionAnswers }): void;
  getQuestionState?(requestId: string): LocalQuestionState | null;
  respondToQuestionConfirmed?(requestId: string, result: PermissionResult, options?: QuestionDecisionOptions): Promise<QuestionDecisionOutcome>;
  reconcileQuestionSubmission?(submissionId: string): Promise<QuestionDecisionOutcome | null>;
  getPendingQuestions?(): Array<PermissionRequest & { sessionId: string }>;
  isSessionActive(sessionId: string): boolean;
  /** OpenClaw run ids of the session's current turn; empty when no turn is active. */
  getTurnRunIds?(sessionId: string): string[];
  getSessionConfirmationMode(sessionId: string): 'modal' | 'text' | null;
  deleteSubagentSession?(parentSessionId: string, runId: string): Promise<boolean>;
  onSessionDeleted?(sessionId: string): void;
}
