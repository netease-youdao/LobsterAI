import type { UsageContext } from '../../shared/analytics/usage';
import type { ApprovalState } from '../../shared/cowork/approval';
import type { CoworkBrowserAnnotationMessageBatch } from '../../shared/cowork/browserAnnotations';
import type {
  CoworkContextUsageFailureReason,
  CoworkContextUsageSource,
  CoworkForkMode,
  CoworkMemoryStats as SharedCoworkMemoryStats,
  CoworkMemoryStatus as SharedCoworkMemoryStatus,
  CoworkMemoryStatusFilter as SharedCoworkMemoryStatusFilter,
  CoworkSessionSource,
  CoworkSessionStatus,
  CoworkTempDirKind,
  CoworkUserMemoryEntry as SharedCoworkUserMemoryEntry,
  CoworkUserMemorySourceSummary as SharedCoworkUserMemorySourceSummary,
} from '../../shared/cowork/constants';
import type { CoworkErrorDetail } from '../../shared/cowork/errorDetail';
import type { CoworkGoal } from '../../shared/cowork/goal';
import type {
  CoworkImageAttachmentPayload,
  CoworkImageAttachmentPreview,
} from '../../shared/cowork/imageAttachments';
import type { CoworkLocalInput } from '../../shared/cowork/inputAttachments';
import type {
  CoworkLlmTrace,
  CoworkTurnUsage,
  CoworkTurnUsageAnchor,
} from '../../shared/cowork/llmTurnUsage';
import type { CoworkModelChange } from '../../shared/cowork/modelChange';
import {
  CoworkCollaborationMode,
  type CoworkPlanState,
} from '../../shared/cowork/planMode';
import type { CoworkSessionContentMatch } from '../../shared/cowork/search';
import type { CoworkSelectedTextSnippet } from '../../shared/cowork/selectedText';
import type { CoworkTurnOutcome } from '../../shared/cowork/turnOutcome';
import type { DshPermissionPreset } from '../../shared/dshEngine/hostConstants';
import type { DshProfileRecoveryState } from '../../shared/dshEngine/pluginRecovery';
import type {
  KitReference,
  ResolvedKitCapabilities,
} from '../../shared/kit/constants';
import type { MediaSelection } from '../../shared/media/defaultPolicy';
import { type ModelPresetId } from '../../shared/modelPresets/constants';
import type {
  OpenClawConfigApplyPendingReason,
  OpenClawEngineErrorCode,
  OpenClawEnginePhase as SharedOpenClawEnginePhase,
  OpenClawGatewayRepairErrorCode,
  OpenClawLoopbackRepairOutcome,
} from '../../shared/openclawEngine/constants';
import type { OpenClawDreamingRecoverySummary } from '../../shared/openclawEngine/dreamingRecovery';
import type { OpenClawRepairStage } from '../../shared/openclawEngine/repair';
import type { Platform } from '../../shared/platform';
import type { ModelThinkingLevel } from '../../shared/providers/modelThinking';

// Cowork image attachment for vision-capable models
export type CoworkImageAttachment = CoworkImageAttachmentPayload;

export {
  CoworkSessionSource,
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../../shared/cowork/constants';

// Cowork message types
export type CoworkMessageType = 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';

// Cowork execution mode
export type CoworkExecutionMode = 'auto' | 'local' | 'sandbox';
export type CoworkAgentEngine = 'dsh';

export { CoworkCollaborationMode, type CoworkPlanState };

export const OpenClawSessionKeepAlive = {
  OneDay: '1d',
  SevenDays: '7d',
  ThirtyDays: '30d',
  OneYear: '365d',
} as const;

export type OpenClawSessionKeepAlive =
  typeof OpenClawSessionKeepAlive[keyof typeof OpenClawSessionKeepAlive];

export interface OpenClawSessionPolicyConfig {
  keepAlive: OpenClawSessionKeepAlive;
}

// Cowork message metadata
/** Live +N/-M line counts streamed while a file tool call's arguments are generated. */
export interface CoworkLiveEditDiff {
  added: number;
  removed: number;
}

export interface CoworkMessageMetadata {
  dshDelivery?: import('../../shared/dshEngine/hostConstants').DshDeliveryOutcome | null;
  turnOutcome?: CoworkTurnOutcome;
  imageEdits?: import('../../shared/imageEditing/types').ImageEditMessageSnapshot[];
  messageVersion?: import('../../shared/cowork/messageEdit').CoworkMessageVersionInfo;
  modelChange?: CoworkModelChange;
  modelPresetId?: ModelPresetId;
  resolvedModelId?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolResult?: string;
  toolUseId?: string | null;
  error?: string;
  errorDetail?: CoworkErrorDetail;
  isError?: boolean;
  recoveryRequired?: boolean;
  isStreaming?: boolean;
  isFinal?: boolean;
  isThinking?: boolean;
  /** True while the model is still streaming this tool call's arguments. */
  isGenerating?: boolean;
  liveEditDiff?: CoworkLiveEditDiff;
  skillIds?: string[];
  /** null records an explicit selection; older messages may omit the source. */
  exampleConnectorId?: string | null;
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  imageAttachments?: CoworkImageAttachment[];
  imageAttachmentPreviews?: CoworkImageAttachmentPreview[];
  dshAttachments?: import('../../shared/attachments/types').DshPersistedAttachmentRef[];
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  contextPercent?: number;
  model?: string;
  agentName?: string;
  /** User messages: trace carried by every model request of the turn. */
  llmTrace?: CoworkLlmTrace;
  /** User messages: credits and tokens the turn consumed on LobsterAI models. */
  turnUsage?: CoworkTurnUsage;
  /** Server media task IDs created by this turn; prices are read from the server. */
  turnMediaTaskIds?: string[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  goalSetting?: {
    action: 'start' | 'create' | 'set';
    objective: string;
  };
  localMediaAttachments?: Array<{
    localPath: string;
    mimeType?: string;
    name?: string;
  }>;
  [key: string]: unknown;
}

export interface CoworkContextUsageBreakdown {
  systemTokens: number;
  toolsTokens: number;
  messageTokens: number;
}

export interface CoworkSessionTokenUsage {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

export interface CoworkSessionStats {
  turns: number;
  steps: number;
  llmMs: number;
  toolMs: number;
  ttftMs: number;
  ttftSteps: number;
  decodeMs: number;
  decodeTokens: number;
}

export interface CoworkContextUsage {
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
}

export type CoworkContextUsageResult =
  | {
      success: true;
      usage?: CoworkContextUsage | null;
      source?: CoworkContextUsageSource;
    }
  | {
      success: false;
      error?: string;
      reason?: CoworkContextUsageFailureReason;
    };

// Cowork message
export interface CoworkMessage {
  id: string;
  type: CoworkMessageType;
  content: string;
  timestamp: number;
  metadata?: CoworkMessageMetadata;
}

// Cowork session
export interface CoworkSession {
  readOnlyHistory?: boolean;
  readOnlyRestoreToken?: string;
  legacyContinuationToken?: string;
  historyRecoveryToken?: string;
  id: string;
  title: string;
  claudeSessionId: string | null;
  scheduledTaskId: string | null;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  cwd: string;
  systemPrompt: string;
  modelOverride: string;
  modelPresetId?: ModelPresetId | null;
  contextWindowOverride?: number | null;
  thinkingLevel?: ModelThinkingLevel | '';
  executionMode: CoworkExecutionMode;
  permissionPreset?: DshPermissionPreset | null;
  dshAgentPreset?: string | null;
  activeSkillIds: string[];
  activeKitIds?: string[];
  agentId: string;
  imPlatform?: Platform | null;
  source?: CoworkSessionSource | null;
  messages: CoworkMessage[];
  /** Offset of the first loaded message in the full message history. 0 means loaded from the beginning. */
  messagesOffset: number;
  /** Total number of messages stored for this session. */
  totalMessages: number;
  /**
   * Start of the turn the first loaded message belongs to, when that turn
   * began before `messagesOffset`; anchors its elapsed time.
   */
  leadingTurnStartTimestamp?: number | null;
  leadingTurnUsage?: CoworkTurnUsageAnchor | null;
  parentSessionId?: string | null;
  parentSessionTitle?: string | null;
  parentSessionAgentId?: string | null;
  forkedFromMessageId?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkMode;
  forkWorkspacePath?: string | null;
  forkGitBranch?: string | null;
  forkGitBaseRef?: string | null;
  goal?: CoworkGoal | null;
  createdAt: number;
  updatedAt: number;
}

// Cowork configuration
export interface CoworkConfig {
  workingDirectory: string;
  systemPrompt: string;
  executionMode: CoworkExecutionMode;
  agentEngine: CoworkAgentEngine;
  memoryEnabled: boolean;
  memoryImplicitUpdateEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
  memoryGuardLevel: 'strict' | 'standard' | 'relaxed';
  memoryUserMemoriesMaxItems: number;
  skipMissedJobs: boolean;
  openClawHeartbeatEnabled: boolean;
  openClawSkillReviewEnabled: boolean;
  openClawMemoryFlushEnabled: boolean;
  embeddingEnabled: boolean;
  embeddingProvider: string;
  embeddingModel: string;
  embeddingLocalModelPath: string;
  embeddingVectorWeight: number;
  embeddingRemoteBaseUrl: string;
  embeddingRemoteApiKey: string;
  dreamingEnabled: boolean;
  dreamingFrequency: string;
  dreamingModel: string;
  dreamingTimezone: string;
  openClawSessionPolicy: OpenClawSessionPolicyConfig;
}

/** Per-directory `.cowork-temp` preview entry shown in the clean confirmation dialog. */
export interface CoworkTempDirPreview {
  cwd: string;
  tempDir: string;
  kind?: CoworkTempDirKind;
  totalBytes: number;
  totalFiles: number;
  cleanableBytes: number;
  cleanableFiles: number;
  isActive: boolean;
  truncated: boolean;
}

export type CoworkConfigUpdate = Partial<Pick<
  CoworkConfig,
  | 'workingDirectory'
  | 'executionMode'
  | 'agentEngine'
  | 'memoryEnabled'
  | 'memoryImplicitUpdateEnabled'
  | 'memoryLlmJudgeEnabled'
  | 'memoryGuardLevel'
  | 'memoryUserMemoriesMaxItems'
  | 'skipMissedJobs'
  | 'openClawHeartbeatEnabled'
  | 'openClawSkillReviewEnabled'
  | 'openClawMemoryFlushEnabled'
  | 'embeddingEnabled'
  | 'embeddingProvider'
  | 'embeddingModel'
  | 'embeddingLocalModelPath'
  | 'embeddingVectorWeight'
  | 'embeddingRemoteBaseUrl'
  | 'embeddingRemoteApiKey'
  | 'dreamingEnabled'
  | 'dreamingFrequency'
  | 'dreamingModel'
  | 'dreamingTimezone'
>>;

export type OpenClawEnginePhase = SharedOpenClawEnginePhase;

export interface OpenClawEngineStatus {
  profileRecovery?: DshProfileRecoveryState;
  channelsUnavailable?: boolean;
  phase: OpenClawEnginePhase;
  version: string | null;
  progressPercent?: number;
  message?: string;
  errorCode?: OpenClawEngineErrorCode;
  dreamingRecovery?: OpenClawDreamingRecoverySummary;
  gatewayPort?: number | null;
  gatewayHttpUrl?: string | null;
  canRetry: boolean;
  /**
   * Set on a task-admission reply while a config change is still unapplied.
   * The gateway process keeps running, so this is not an engine lifecycle state.
   */
  configApplyPending?: boolean;
  /** Why that admission reply refused the task. */
  configApplyPendingReason?: OpenClawConfigApplyPendingReason;
  /**
   * Set while automatic recovery has given up on applying the latest config.
   * Tasks keep running on the config the gateway already applied; Quick Repair
   * can clear what blocked the change.
   */
  configApplyStalled?: { detail: string };
}

export interface OpenClawLoopbackRepairResult {
  outcome: OpenClawLoopbackRepairOutcome;
  status?: OpenClawEngineStatus;
  detail?: string;
  /** For an administrator to run when the app could not add the rule. */
  manualCommand?: string;
}

export interface OpenClawGatewayRepairResult {
  success: boolean;
  status?: OpenClawEngineStatus;
  originalPath?: string;
  backupPath?: string;
  quarantinedSessionStoreCount?: number;
  error?: string;
  errorCode?: OpenClawGatewayRepairErrorCode;
  recoverable?: boolean;
  failedStage?: OpenClawRepairStage;
  failurePath?: string;
}

export type CoworkMemoryStatus = SharedCoworkMemoryStatus;
export type CoworkMemoryStatusFilter = SharedCoworkMemoryStatusFilter;
export type CoworkUserMemorySourceSummary = SharedCoworkUserMemorySourceSummary;
export type CoworkUserMemoryEntry = SharedCoworkUserMemoryEntry;
export type CoworkMemoryStats = SharedCoworkMemoryStats;

// Cowork pending permission request
export interface CoworkPermissionRequest {
  approval?: ApprovalState;
  submissionState?: 'submitting' | 'unknown';
  submissionError?: string;
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  requestId: string;
  toolUseId?: string | null;
}

export type CoworkPermissionResult =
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

// Cowork permission response
export interface CoworkPermissionResponse {
  requestId: string;
  result: CoworkPermissionResult;
}

// Session summary for list display (without full messages)
export interface CoworkSessionSummary {
  id: string;
  title: string;
  scheduledTaskId: string | null;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  cwd?: string;
  agentId?: string;
  imPlatform?: Platform | null;
  source?: CoworkSessionSource | null;
  parentSessionId?: string | null;
  parentSessionTitle?: string | null;
  forkedAt?: number | null;
  forkMode?: CoworkForkMode;
  forkGitBranch?: string | null;
  goal?: CoworkGoal | null;
  readOnlyHistory?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CoworkForkSessionOptions {
  sessionId: string;
  forkedFromMessageId?: string | null;
  title?: string;
}

// Subagent session summary for sidebar display
export const SubagentSessionStatus = {
  Running: 'running',
  Done: 'done',
  Error: 'error',
} as const;
export type SubagentSessionStatus = typeof SubagentSessionStatus[keyof typeof SubagentSessionStatus];

export interface SubagentSessionSummary {
  id: string;
  agentId: string | null;
  task: string | null;
  label: string | null;
  sessionKey: string | null;
  childCoworkSessionId?: string | null;
  parentSessionId: string;
  parentAgentId?: string | null;
  parentTitle?: string | null;
  parentUpdatedAt?: number | null;
  callerAgentId?: string | null;
  rootAgentId?: string | null;
  promotedSessionId?: string | null;
  updatedAt?: number;
  status: SubagentSessionStatus;
  createdAt: number;
  endedAt: number | null;
}

// Start session options
export interface CoworkStartOptions {
  localInput?: CoworkLocalInput;
  analytics?: UsageContext;
  prompt: string;
  cwd?: string;
  /** Start this new session in a freshly created Git worktree of `cwd`. */
  worktree?: boolean;
  /** Full Git ref to branch the new worktree from; defaults to the current HEAD. */
  worktreeBaseRef?: string;
  systemPrompt?: string;
  collaborationMode?: CoworkCollaborationMode;
  title?: string;
  activeSkillIds?: string[];
  exampleConnectorId?: string;
  inheritedSkillIds?: string[];
  runtimeSkillIds?: string[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  agentId?: string;
  modelOverride?: string;
  modelPresetId?: ModelPresetId;
  dshAgentPreset?: string;
  thinkingLevel?: ModelThinkingLevel;
  imageAttachments?: CoworkImageAttachment[];
  stagedAttachments?: import('../../shared/attachments/types').CoworkStagedAttachmentInput[];
  mediaSelection?: MediaSelection;
  mediaReferences?: import('./mediaGeneration').MediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
}

// Continue session options
export interface CoworkContinueOptions {
  submissionId?: string;
  localInput?: CoworkLocalInput;
  retryMessageId?: string;
  analytics?: UsageContext;
  sessionId: string;
  prompt: string;
  systemPrompt?: string;
  collaborationMode?: CoworkCollaborationMode;
  activeSkillIds?: string[];
  inheritedSkillIds?: string[];
  runtimeSkillIds?: string[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  imageAttachments?: CoworkImageAttachment[];
  stagedAttachments?: import('../../shared/attachments/types').CoworkStagedAttachmentInput[];
  mediaSelection?: MediaSelection;
  mediaReferences?: import('./mediaGeneration').MediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
}

// IPC result types
export interface CoworkSessionResult {
  success: boolean;
  session?: CoworkSession;
  error?: string;
}

export interface CoworkSessionListResult {
  success: boolean;
  sessions?: CoworkSessionSummary[];
  /** Whether more sessions exist beyond the currently loaded set. */
  hasMore?: boolean;
  error?: string;
}

export interface CoworkSessionContentSearchItem {
  session: CoworkSessionSummary;
  match: CoworkSessionContentMatch;
}

export interface CoworkSessionContentSearchResult {
  success: boolean;
  results?: CoworkSessionContentSearchItem[];
  error?: string;
}

export interface CoworkMessageListResult {
  success: boolean;
  messages?: CoworkMessage[];
  /** Offset of the first returned message. */
  offset?: number;
  /** Total message count for the session. */
  total?: number;
  error?: string;
}

export interface CoworkConfigResult {
  success: boolean;
  config?: CoworkConfig;
  error?: string;
}

// Stream event types for IPC communication
export type CoworkStreamEventType =
  | 'message'
  | 'tool_use'
  | 'tool_result'
  | 'permission_request'
  | 'complete'
  | 'error';

export interface CoworkStreamEvent {
  type: CoworkStreamEventType;
  sessionId: string;
  data: {
    message?: CoworkMessage;
    permission?: CoworkPermissionRequest;
    error?: string;
    claudeSessionId?: string;
  };
}
