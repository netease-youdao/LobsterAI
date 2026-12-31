import type { OwnershipApi } from '@shared/ownership/types';
import type { PdfIpcBridge } from '@shared/pdf/types';
import type { RemoteSettingsApi } from '@shared/remote/constants';
import type { QuestionDecisionOutcome } from '@shared/remote/questions';

import type { OpenClawSessionPatch } from '../../common/openclawSession';
import type { GenerateSessionTitleRequest } from '../../common/sessionTitle';
import type { AccountMenuMoreBridge } from '../../shared/accountMenuMore/constants';
import type {
  ActivityActionResponse,
  ActivityContextResponse,
  ActivityHostExecuteActionInput,
  ActivityHostGetContextInput,
  ActivityHostGetSlotInput,
  ActivityResult,
  ActivitySlotResponse,
} from '../../shared/activity/constants';
import type { AgentModelSelectionMode, SubagentCollaborationMode } from '../../shared/agent/constants';
import type { AgentDraftStreamChunk, GenerateAgentDraftRequest, GenerateAgentDraftResult } from '../../shared/agent/draft';
import type { AgentModelSelection } from '../../shared/agent/modelSelection';
import type { ExpertCatalog, ExpertUpgradeStatus } from '../../shared/agent/presets';
import type { UsageContext } from '../../shared/analytics/usage';
import type { AppUpdateActiveWorkloads, AppUpdateCheckResult, AppUpdateCompletedUpdate, AppUpdateRuntimeState } from '../../shared/appUpdate/constants';
import type {
  CreateBlankDocumentRequest,
  CreateBlankDocumentResponse,
  ListWorkspaceDirectoryRequest,
  ListWorkspaceDirectoryResponse,
  ProbeGitWorkspaceRequest,
  ProbeGitWorkspaceResponse,
  RenameArtifactFileRequest,
  RenameArtifactFileResponse,
} from '../../shared/artifactPreview/blankDocument';
import type { ArtifactBrowserWindowOpenEvent } from '../../shared/artifactPreview/constants';
import type { MarkdownFileBridge } from '../../shared/artifactPreview/markdownEditing';
import type { ReviewScopeRequest } from '../../shared/artifactPreview/reviewScopes';
import type { ReviewSourceRequest, ReviewSourceResponse } from '../../shared/artifactPreview/reviewSource';
import type { ResolvedArtifactOutput } from '../../shared/artifactPreview/workspace';
import type {
  AsrRealtimeSessionRequest,
  AsrRealtimeSessionResult,
} from '../../shared/asr/constants';
import type {
  AttachmentStageOutcome,
  CoworkStagedAttachmentInput,
  DiscardStagedRequest,
  DshFileAttachmentRef,
  OpenAttachmentPermissionSettingsRequest,
  OpenAttachmentPermissionSettingsResponse,
  PickAccessibleFileRequest,
  PickAccessibleFileResponse,
  ReadDurableImageRequest,
  ReadDurableImageResponse,
  StageFromBytesRequest,
  StageFromClipboardRequest,
  StageFromPathRequest,
} from '../../shared/attachments/types';
import type {
  AuthLifecycleEvent,
  AuthLoginResult,
  AuthRefreshOutcome,
  AuthSessionChangedEvent,
  AuthSessionStatus,
} from '../../shared/auth/constants';
import type {
  BrowserCredentialAvailabilityResponse,
  BrowserCredentialDeleteRequest,
  BrowserCredentialListResponse,
  BrowserCredentialMutationResponse,
  BrowserCredentialSaveRequest,
} from '../../shared/browserCredentials/constants';
import type {
  AgentBrowserCredentialSavePromptRequest,
  AgentBrowserHostMenuRequest,
  AgentBrowserHostMenuResponse,
  AgentBrowserHostNavigateRequest,
  AgentBrowserHostPageRequest,
  AgentBrowserHostRequest,
  AgentBrowserHostResponse,
  AgentBrowserHostSetViewRequest,
  AgentBrowserHostStateEvent,
  AgentBrowserHostZoomRequest,
} from '../../shared/browserWebAccess/constants';
import type { BrowserPasskeyRequest } from '../../shared/browserWebAccess/passkeys';
import type { XLoginRequest, XPageFrame, XPageInput } from '../../shared/browserWebAccess/xLogin';
import type {
  ContextCleanupApplyResult,
  ContextCleanupDismissResult,
  ContextCleanupScanResult,
  ContextCleanupTargetItem,
  ContextCleanupUndoResult,
} from '../../shared/contextCleanup/types';
import type { ApprovalDecisionOutcome, ApprovalState } from '../../shared/cowork/approval';
import type {
  BrowserAnnotationRect,
  BrowserAnnotationScreenshotRef,
  CoworkBrowserAnnotationMessageBatch,
} from '../../shared/cowork/browserAnnotations';
import type {
  CoworkBtwAbortRequest,
  CoworkBtwAbortResponse,
  CoworkBtwEntry,
  CoworkBtwSubmitRequest,
  CoworkBtwSubmitResponse,
} from '../../shared/cowork/btw';
import type {
  CoworkContextUsageFailureReason,
  CoworkContextUsageSource,
  CoworkMemoryStats as SharedCoworkMemoryStats,
  CoworkMemoryStatus as SharedCoworkMemoryStatus,
  CoworkMemoryStatusFilter as SharedCoworkMemoryStatusFilter,
  CoworkSessionsChangedPayload,
  CoworkUserMemoryEntry as SharedCoworkUserMemoryEntry,
} from '../../shared/cowork/constants';
import type { ContextMaintenanceEvent } from '../../shared/cowork/contextMaintenance';
import type { CoworkGoal, CoworkGoalActionRequest } from '../../shared/cowork/goal';
import type { CoworkTurnUsage, CoworkTurnUsageAnchor } from '../../shared/cowork/llmTurnUsage';
import type { MessageSpeechBridge } from '../../shared/cowork/messageSpeech';
import type { CoworkCollaborationMode, CoworkPlanState } from '../../shared/cowork/planMode';
import type { CoworkMessageRailIndexItem } from '../../shared/cowork/rail';
import type {
  CoworkSearchMessage,
  CoworkSearchMessageCursor,
  CoworkSessionContentMatch,
} from '../../shared/cowork/search';
import type { CoworkSessionFilterQuery, CoworkSessionListOptions, DelegatedRunSearchRequest } from '../../shared/cowork/sessionFilter';
import type {
  CoworkSideChatActionResponse,
  CoworkSideChatCreateRequest,
  CoworkSideChatCreateResponse,
  CoworkSideChatDeleteRequest,
  CoworkSideChatGetResponse,
  CoworkSideChatListResponse,
  CoworkSideChatPermissionRequest,
  CoworkSideChatPromoteRequest,
  CoworkSideChatPromoteResponse,
  CoworkSideChatRenameRequest,
  CoworkSideChatRenameResponse,
  CoworkSideChatRespondPermissionRequest,
  CoworkSideChatSendRequest,
  CoworkSideChatStopRequest,
  CoworkSideChatStreamMessageEvent,
  CoworkSideChatStreamMessageUpdateEvent,
  CoworkSideChatStreamMetaChangedEvent,
  CoworkSideChatStreamPermissionResolvedEvent,
  CoworkSideChatStreamStatusEvent,
} from '../../shared/cowork/sideChat';
import type { CoworkSteerRequest, CoworkSteerResponse, RecoveredSteer } from '../../shared/cowork/steer';
import type {
  DataMigrationBackupResult,
  DataMigrationLastRestoreResponse,
  DataMigrationPickArchiveResult,
  DataMigrationPreviewRequest,
  DataMigrationPreviewResult,
  DataMigrationProgressEvent,
  DataMigrationReinstallPluginsRequest,
  DataMigrationReinstallPluginsResult,
  DataMigrationRestoreRequest,
  DataMigrationRestoreScheduleResult,
} from '../../shared/dataMigration/constants';
import type {
  DecisionModelConfigUpdate,
  DecisionModelConfigView,
  DecisionModelTestResult,
} from '../../shared/decisionModel/constants';
import type { DesktopCompanionBridge } from '../../shared/desktopCompanion/constants';
import type { EnterpriseQuotaRequestType } from '../../shared/enterpriseAccount/constants';
import type {
  AccountSwitchRequest,
  AccountSwitchSession,
  AccountSwitchTicket,
  EnterpriseAccountContext,
  EnterpriseAccountContextResult,
  EnterpriseAccountIdentitiesResult,
  EnterpriseQuotaRequestResult,
} from '../../shared/enterpriseAccount/types';
import type { FeedbackBridge } from '../../shared/feedback/constants';
import type {
  HtmlShareAccessMode,
  HtmlShareAnalyticsInput,
  HtmlShareAnalyticsResult,
  HtmlShareConfigurableStatus,
  HtmlShareDisabledSource,
  HtmlShareFailureDetails,
  HtmlShareFailureKind,
  HtmlSharePermanentDeleteResult,
  HtmlShareSourceType,
  HtmlShareStatus,
} from '../../shared/htmlShare/constants';
import type { ImCommandPolicyConfig } from '../../shared/im/commands';
import type { ImageCreationCatalog, ImageExampleReference } from '../../shared/imageCreation/constants';
import type {
  InstalledKitRecord,
  KitReference,
  KitSkillMetadata,
  KitStoreResponse,
  ResolvedKitCapabilities,
} from '../../shared/kit/constants';
import type {
  LibraryAddLocalFilesData,
  LibraryArtifactCandidate,
  LibraryBackfillState,
  LibraryChangedPayload,
  LibraryCloudListData,
  LibraryCloudListOptions,
  LibraryFavoriteInput,
  LibraryGetLocalItemsData,
  LibraryGetLocalItemsInput,
  LibraryIndexStatus,
  LibraryLocalDetailData,
  LibraryLocalListData,
  LibraryLocalListOptions,
  LibraryLocalTaskGroupsData,
  LibraryLocalTaskGroupsOptions,
  LibraryLocalTaskItemsData,
  LibraryLocalTaskItemsOptions,
  LibraryRecordCandidatesData,
  LibraryResult,
} from '../../shared/library/types';
import type {
  ListLocalWebServicesOptions,
  LocalWebService,
} from '../../shared/localWebServices/constants';
import type { McpAuthMode, McpOAuthActionResult, McpOAuthStatusResult } from '../../shared/mcp/auth';
import type { CliConnectProgress, WecomRecoveryState } from '../../shared/mcp/cliConnector';
import type { McpManagedConnection, McpMarketplaceSource, McpToolStatus } from '../../shared/mcp/constants';
import type { McpToolDiscoveryRequest, McpToolDiscoveryResult } from '../../shared/mcp/toolDiscovery';
import type {
  MediaPreference,
  MediaPreferenceResult,
  MediaSelection,
  MediaType,
} from '../../shared/media/defaultPolicy';
import type { AvailableModelPreset, ModelPresetId, ModelPresetPreference } from '../../shared/modelPresets/constants';
import type { NeteaseMailBridge } from '../../shared/neteaseMail/types';
import type { OfficeBridges } from '../../shared/office/editors';
import type { WordPanelBridge, WordPanelGuest } from '../../shared/office/word/constants';
import type {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase as SharedOpenClawEnginePhase,
  OpenClawGatewayRepairErrorCode,
  OpenClawLoopbackRepairOutcome,
} from '../../shared/openclawEngine/constants';
import type { OpenClawRepairStage } from '../../shared/openclawEngine/repair';
import type {
  OpenClawUserConfigActionResult,
  OpenClawUserConfigStatus,
} from '../../shared/openclawUserConfig/constants';
import type { PptAssetRequest, PptCatalog, PptPreparedFile } from '../../shared/pptCreation/constants';
import type { PptCoverExportRequest,PptCoverRequest } from '../../shared/pptCreation/cover';
import type {
  ProviderConnectionTestRequest,
  ProviderConnectionTestResult,
  ProviderModelDiscoveryRequest,
  ProviderModelDiscoveryResult,
  ProviderModelMetadataLookupRequest,
  ProviderModelMetadataLookupResult,
} from '../../shared/providers/modelDiscovery';
import type { ModelThinkingLevel } from '../../shared/providers/modelThinking';
import type {
  PublishingQuota,
  PublishingQuotaErrorData,
  PublishingSubscriptionRecoveryMode,
  PublishingTrialPolicy,
} from '../../shared/publishing/constants';
import type {
  ShareDeploymentAnalyzeProjectInput,
  ShareDeploymentCreateNodeInput,
  ShareDeploymentDetectCandidatesInput,
  ShareDeploymentDetectCandidatesResult,
  ShareDeploymentDownloadPersistenceInput,
  ShareDeploymentDownloadPersistenceResult,
  ShareDeploymentGetByLocalServiceInput,
  ShareDeploymentPersistenceInfoResult,
  ShareDeploymentProjectAnalysis,
  ShareDeploymentResult,
  ShareDeploymentSelectPersistencePathInput,
  ShareDeploymentSelectPersistencePathResult,
} from '../../shared/shareDeployment/constants';
import type {
  ShellGetBrowserAppsInput,
  ShellOpenFailureReason,
} from '../../shared/shell/constants';
import type {
  SiteAnalytics,
  SiteAnalyticsOptions,
  SiteDeploymentQuota,
  SiteDeploymentQuotaOptions,
  SiteDetail,
  SiteListData,
  SiteListOptions,
  SiteQuotaReservation,
  SiteQuotaReservationInput,
  SiteResult,
  SiteUpdateAccessModeInput,
  SiteUpdateAccessStatusInput,
  SiteUpdateTitleInput,
} from '../../shared/site/constants';
import type { SetSkillEnabledRequest } from '../../shared/skills/constants';
import type { SkinBackdropVisibility } from '../../shared/skin/constants';
import type {
  SkinApplyResponse,
  SkinBindThemeResponse,
  SkinDeactivateResponse,
  SkinDeleteResponse,
  SkinGetActiveResponse,
  SkinListResponse,
  SkinSetBackdropVisibilityResponse,
} from '../../shared/skin/types';
import type { SubscriptionTrialBridge } from '../../shared/subscriptionTrial/constants';
import type { CoworkTempDirPreview } from './cowork';
interface ApiResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  data: any;
  error?: string;
}

interface ApiStreamResponse {
  ok: boolean;
  status: number;
  statusText: string;
  error?: string;
}

interface ShellActionResponse {
  success: boolean;
  error?: string;
  reason?: ShellOpenFailureReason;
}

// Cowork types for IPC
interface CoworkSession {
  readOnlyHistory?: boolean;
  readOnlyRestoreToken?: string;
  legacyContinuationToken?: string;
  historyRecoveryToken?: string;
  id: string;
  title: string;
  claudeSessionId: string | null;
  scheduledTaskId: string | null;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  pinOrder?: number | null;
  cwd: string;
  systemPrompt: string;
  modelOverride: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  activeSkillIds: string[];
  agentId: string;
  messages: CoworkMessage[];
  messagesOffset: number;
  totalMessages: number;
  /** Start of the turn the first loaded message belongs to, when it began before messagesOffset. */
  leadingTurnStartTimestamp?: number | null;
  leadingTurnUsage?: CoworkTurnUsageAnchor | null;
  parentSessionId?: string | null;
  forkedFromMessageId?: string | null;
  forkedAt?: number | null;
  forkMode?: 'none' | 'conversation' | 'worktree';
  forkWorkspacePath?: string | null;
  forkGitBranch?: string | null;
  forkGitBaseRef?: string | null;
  createdAt: number;
  updatedAt: number;
}

interface CoworkMessage {
  id: string;
  type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
  content: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

interface CoworkSessionSummary {
  id: string;
  title: string;
  scheduledTaskId: string | null;
  status: 'idle' | 'running' | 'completed' | 'error';
  pinned: boolean;
  pinOrder?: number | null;
  cwd?: string;
  agentId?: string;
  parentSessionId?: string | null;
  forkedAt?: number | null;
  forkMode?: 'none' | 'conversation' | 'worktree';
  forkGitBranch?: string | null;
  readOnlyHistory?: boolean;
  createdAt: number;
  updatedAt: number;
}

type CoworkSessionStatus = 'idle' | 'running' | 'completed' | 'error';

interface CoworkContextUsageBreakdown {
  systemTokens: number;
  toolsTokens: number;
  messageTokens: number;
}

interface CoworkSessionTokenUsage {
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

interface CoworkSessionStats {
  turns: number;
  steps: number;
  llmMs: number;
  toolMs: number;
  ttftMs: number;
  ttftSteps: number;
  decodeMs: number;
  decodeTokens: number;
}

interface CoworkContextUsage {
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

interface CoworkConfig {
  workingDirectory: string;
  systemPrompt: string;
  executionMode: 'auto' | 'local' | 'sandbox';
  agentEngine: 'dsh';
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
  openClawSessionPolicy: OpenClawSessionPolicyConfig;
}

type CoworkConfigUpdate = Partial<
  Pick<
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
  >
>;

interface CoworkTempStorageUsageResult {
  success: boolean;
  dirs?: CoworkTempDirPreview[];
  bytes?: number;
  files?: number;
  cleanableBytes?: number;
  cleanableFiles?: number;
  truncated?: boolean;
  error?: string;
}

interface CoworkTempStorageCleanResult {
  success: boolean;
  sweptDirs?: number;
  deletedFiles?: number;
  freedBytes?: number;
  skippedEntries?: number;
  truncated?: boolean;
  error?: string;
}

type CoworkUserMemoryEntry = SharedCoworkUserMemoryEntry;

type CoworkMemoryStats = SharedCoworkMemoryStats;

interface CoworkPermissionRequest {
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  requestId: string;
  toolUseId?: string | null;
  approval?: ApprovalState;
}

type OpenClawEnginePhase = SharedOpenClawEnginePhase;

interface OpenClawEngineStatus {
  profileRecovery?: import('../../shared/dshEngine/pluginRecovery').DshProfileRecoveryState;
  channelsUnavailable?: boolean;
  phase: OpenClawEnginePhase;
  version: string | null;
  progressPercent?: number;
  message?: string;
  errorCode?: OpenClawEngineErrorCode;
  gatewayPort?: number | null;
  gatewayHttpUrl?: string | null;
  canRetry: boolean;
}

interface OpenClawGatewayRepairResult {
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

interface OpenClawLoopbackRepairResult {
  outcome: OpenClawLoopbackRepairOutcome;
  status?: OpenClawEngineStatus;
  detail?: string;
  manualCommand?: string;
}

interface OpenClawSessionPolicyConfig {
  keepAlive: '1d' | '7d' | '30d' | '365d';
}

interface WindowState {
  isMaximized: boolean;
  isFullscreen: boolean;
  isFocused: boolean;
}

interface Skill {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  isOfficial: boolean;
  isBuiltIn: boolean;
  updatedAt: number;
  prompt: string;
  skillPath: string;
}

type EmailConnectivityCheckCode = 'imap_connection' | 'smtp_connection';
type EmailConnectivityCheckLevel = 'pass' | 'fail';
type EmailConnectivityVerdict = 'pass' | 'fail';

interface EmailConnectivityCheck {
  code: EmailConnectivityCheckCode;
  level: EmailConnectivityCheckLevel;
  message: string;
  durationMs: number;
}

interface EmailConnectivityTestResult {
  testedAt: number;
  verdict: EmailConnectivityVerdict;
  checks: EmailConnectivityCheck[];
}

interface EmailSkillAccountConfig {
  id: string;
  name: string;
  enabled: boolean;
  provider?: string;
  email: string;
  password?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  imapRejectUnauthorized?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpRejectUnauthorized?: boolean;
  smtpFrom?: string;
  mailbox?: string;
  requireSendConfirmation?: boolean;
}

interface EmailSkillAccountsConfig {
  version: 1;
  defaultAccountId: string;
  accounts: EmailSkillAccountConfig[];
}

type CoworkPermissionResult =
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

interface McpServerConfigIPC {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  transportType: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  auth?: McpAuthMode;
  isBuiltIn: boolean;
  githubUrl?: string;
  registryId?: string;
  runtimeConnection?: McpManagedConnection;
  launchResolution?: {
    serverId: string;
    resolverKind: 'npx' | 'uvx' | 'python' | 'raw';
    sourceFingerprint: string;
    status: 'pending' | 'installing' | 'ready' | 'failed' | 'unsupported';
    packageName?: string;
    requestedVersion?: string;
    resolvedVersion?: string;
    installDir?: string;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    error?: string;
    installedAt?: number;
    resolvedAt?: number;
    lastProbeAt?: number;
    lastProbeStatus?: string;
    updatedAt: number;
  };
  createdAt: number;
  updatedAt: number;
}

interface McpMarketplaceCategory {
  id: string;
  name_zh: string;
  name_en: string;
}

interface McpMarketplaceData {
  featuredConnectors?: McpFeaturedConnector[];
  categories: McpMarketplaceCategory[];
  servers: McpMarketplaceServer[];
}

import type { AgentLegacyIdentityCleanupResult } from '@shared/agent';
import type { Platform } from '@shared/platform';

import type { Agent, PresetAgent } from './agent';
import type { McpFeaturedConnector, McpMarketplaceServer } from './mcp';

interface CreditItem {
  type: 'subscription' | 'boost' | 'free' | 'bonus' | 'invitation' | 'campaign';
  label: string;
  labelEn: string;
  creditsRemaining: number;
  expiresAt: string | null;
}

interface CreditsResetCampaignStatusData {
  enabled: boolean;
  active: boolean;
  registeredEligible: boolean;
  participated: boolean;
  participationType: string | null;
  identity: 'subscription' | 'free';
  availableResetCount: number;
  availablePromoSubscriptionCount: number;
  promoPlanId: number;
  promoAmount: number;
  campaignCode: string;
  startAt: string;
  endAt: string;
  registeredBefore: string;
  reason: string;
  resetEntitlements: CreditsResetEntitlementData[];
  availableFreeCreditsRewardCount: number;
  freeCreditsReward: FreeCreditsRewardData | null;
  freeCreditsRewards?: FreeCreditsRewardData[];
}

interface CreditsResetEntitlementData {
  campaignCode: string;
  expiresAt: string;
}

interface FreeCreditsRewardData {
  campaignCode: string;
  credits: number;
  claimDeadline: string;
  validityDays: number;
  presentation?: CampaignPresentationData | null;
}

interface CampaignPresentationData {
  titleZh?: string | null;
  titleEn?: string | null;
  actionTextZh?: string | null;
  actionTextEn?: string | null;
  posterUrl?: string | null;
  iconUrl?: string | null;
}

interface CreditsFinalRewardClaimData {
  campaignCode: string;
  creditsGranted: number;
  claimedAt: string;
  expiresAt: string;
}

interface ProfileSummaryData {
  id: number;
  nickname: string;
  avatarUrl: string | null;
  totalCreditsRemaining: number;
  creditItems: CreditItem[];
  availableResetCount?: number;
  availablePromoSubscriptionCount?: number;
  creditsResetCampaign?: CreditsResetCampaignStatusData;
}

interface ClientBannerData {
  id: number;
  placement: string;
  activityDescription: string;
  weight?: number;
  status?: number;
  minClientVersion?: string | null;
  onlineAt?: string;
  offlineAt?: string;
  linkUrl: string;
  imageUrl: string;
  imageWidth?: number;
  imageHeight?: number;
  contentType?: 'image' | 'html';
  htmlContent?: string | null;
  audiences?: string | null;
  displayFrequency?: 'every_launch' | 'daily' | 'once';
  modalWidth?: number | null;
  updatedAt?: string;
}

interface ClientBannerSnapshotData {
  serverTime: string;
  nextRefreshAt: string | null;
  clientVersion: string;
  banners: ClientBannerData[];
}

interface HtmlShareResult {
  success: boolean;
  shareId?: string;
  url?: string;
  accessMode?: HtmlShareAccessMode;
  shareCode?: string;
  shareCodeUnavailable?: boolean;
  status?: HtmlShareStatus;
  moderationStatus?: string;
  updatedAt?: string;
  contentUpdatedAt?: string;
  accessExpiresAt?: string | null;
  subscriptionRecoveryMode?: PublishingSubscriptionRecoveryMode;
  disabledAt?: string | null;
  disabledReason?: string | null;
  disabledSource?: HtmlShareDisabledSource | null;
  restoredByUpdate?: boolean;
  error?: string;
  code?: number;
  failureKind?: HtmlShareFailureKind;
  details?: HtmlShareFailureDetails;
  quota?: PublishingQuotaErrorData;
  warnings?: string[];
}

interface IElectronAPI {
  ownership: OwnershipApi;
  remote: RemoteSettingsApi;
  messageSpeech: MessageSpeechBridge;
  desktopCompanion: DesktopCompanionBridge;
  platform: string;
  arch: string;
  store: {
    get: (key: string) => Promise<any>;
    set: (key: string, value: any) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };
  skills: {
    team: (request: import('../../shared/enterpriseAccount/skillPolicy').TeamSkillRequest) =>
      Promise<import('../../shared/enterpriseAccount/skillPolicy').TeamSkillResult>;
    list: () => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    setEnabled: (options: SetSkillEnabledRequest) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    delete: (id: string) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    download: (source: string) => Promise<{
      success: boolean;
      skills?: Skill[];
      error?: string;
      auditReport?: any;
      pendingInstallId?: string;
    }>;
    upgrade: (
      skillId: string,
      downloadUrl: string,
    ) => Promise<{
      success: boolean;
      skills?: Skill[];
      error?: string;
      auditReport?: any;
      pendingInstallId?: string;
    }>;
    confirmInstall: (
      pendingId: string,
      action: string,
    ) => Promise<{ success: boolean; skills?: Skill[]; error?: string }>;
    getRoot: () => Promise<{ success: boolean; path?: string; error?: string }>;
    autoRoutingPrompt: () => Promise<{ success: boolean; prompt?: string | null; error?: string }>;
    getConfig: (
      skillId: string,
    ) => Promise<{ success: boolean; config?: Record<string, string>; error?: string }>;
    setConfig: (
      skillId: string,
      config: Record<string, string>,
    ) => Promise<{ success: boolean; error?: string }>;
    getEmailAccountsConfig: (
      skillId: string,
    ) => Promise<{ success: boolean; config?: EmailSkillAccountsConfig; error?: string }>;
    setEmailAccountsConfig: (
      skillId: string,
      config: EmailSkillAccountsConfig,
    ) => Promise<{ success: boolean; error?: string }>;
    testEmailAccountConnectivity: (
      skillId: string,
      account: EmailSkillAccountConfig,
    ) => Promise<{ success: boolean; result?: EmailConnectivityTestResult; error?: string }>;
    testEmailConnectivity: (
      skillId: string,
      config: Record<string, string>,
    ) => Promise<{ success: boolean; result?: EmailConnectivityTestResult; error?: string }>;
    fetchMarketplace: () => Promise<{ success: boolean; data?: string; error?: string }>;
    detectFromOpenClaw: () => Promise<{
      skills: Array<{ name: string; description: string; skillKey: string; baseDir: string }>;
      error?: string;
    }>;
    syncFromOpenClaw: () => Promise<{ synced: string[]; error?: string }>;
    refreshPluginSkillIds: () => Promise<{ success: boolean; pluginSkillIds?: string[]; error?: string }>;
    onChanged: (callback: () => void) => () => void;
  };
  mcp: {
    team: (request: import('../../shared/enterpriseAccount/mcpPolicy').TeamMcpRequest) =>
      Promise<import('../../shared/enterpriseAccount/mcpPolicy').TeamMcpResult>,
    cancelTeam: (id: string) => Promise<void>,
    neteaseMail: NeteaseMailBridge;
    list: () => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    create: (
      data: any,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    update: (
      id: string,
      data: any,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    delete: (
      id: string,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    deleteByRegistryId: (
      registryId: string,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    setEnabled: (options: {
      id: string;
      enabled: boolean;
    }) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    setEnabledByRegistryId: (options: {
      registryId: string;
      enabled: boolean;
    }) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    retryLaunchResolution: (
      id: string,
    ) => Promise<{ success: boolean; servers?: McpServerConfigIPC[]; error?: string }>;
    getToolStatus: (id: string) => Promise<McpToolStatus>;
    toolsReady: (id: string) => Promise<boolean>;
    listTools: (request: McpToolDiscoveryRequest) => Promise<McpToolDiscoveryResult>;
    fetchMarketplace: () => Promise<{
      success: boolean;
      data?: McpMarketplaceData;
      source?: McpMarketplaceSource;
      error?: string;
    }>;
    connectQichacha: () => Promise<{
      success: boolean;
      servers?: McpServerConfigIPC[];
      error?: string;
    }>;
    getWecomRecovery: () => Promise<WecomRecoveryState>;
    onWecomRecoveryChanged: (callback: () => void) => () => void;
    connectCli: (id: string, restartInstall?: boolean) => Promise<void>;
    onCliConnectProgress: (callback: (progress: CliConnectProgress) => void) => () => void;
    cliAccountConnected: (id: string) => Promise<boolean>;
    cancelCli: (id: string) => Promise<void>;
    oauthLogin: (id: string) => Promise<McpOAuthActionResult>;
    manageGitHubRepositories: (id: string) => Promise<void>;
    oauthCancel: (id: string) => Promise<boolean>;
    oauthLogout: (id: string) => Promise<McpOAuthActionResult>;
    oauthStatus: () => Promise<McpOAuthStatusResult>;
    onChanged: (callback: () => void) => () => void;
  };
  kits: {
    fetchStore: () => Promise<KitStoreResponse>;
    install: (params: {
      kitId: string;
      bundleUrl: string;
      version: string;
      skillListIds: string[];
      skillList?: KitSkillMetadata[];
      mcpServers?: unknown[] | null;
      connectors?: unknown[] | null;
    }) => Promise<{ success: boolean; skillIds?: string[]; error?: string }>;
    uninstall: (kitId: string) => Promise<{ success: boolean; error?: string }>;
    listInstalled: () => Promise<{
      success: boolean;
      installed?: Record<string, InstalledKitRecord>;
      error?: string;
    }>;
  };
  pdf: PdfIpcBridge;
  skin: {
    getActive: () => Promise<SkinGetActiveResponse>;
    list: () => Promise<SkinListResponse>;
    apply: (skinId: string, boundThemeId?: string) => Promise<SkinApplyResponse>;
    bindTheme: (skinId: string, themeId: string) => Promise<SkinBindThemeResponse>;
    setBackdropVisibility: (
      skinId: string,
      visibility: SkinBackdropVisibility,
    ) => Promise<SkinSetBackdropVisibilityResponse>;
    deactivate: () => Promise<SkinDeactivateResponse>;
    delete: (skinId: string) => Promise<SkinDeleteResponse>;
    onChanged: (callback: () => void) => () => void;
  };
  agents: {
    list: () => Promise<Agent[]>;
    get: (id: string) => Promise<Agent | null>;
    create: (request: {
      id?: string;
      name: string;
      description?: string;
      systemPrompt?: string;
      identity?: string;
      model?: string;
      thinkingLevel?: Agent['thinkingLevel'];
      workingDirectory?: string;
      icon?: string;
      skillIds?: string[];
      subagentCollaborationMode?: SubagentCollaborationMode;
      subagentAllowAgentIds?: string[];
      source?: string;
      presetId?: string;
    }) => Promise<Agent>;
    update: (
      id: string,
      updates: {
        name?: string;
        description?: string;
        systemPrompt?: string;
        identity?: string;
        model?: string;
        modelSelectionMode?: AgentModelSelectionMode;
        thinkingLevel?: Agent['thinkingLevel'];
        workingDirectory?: string;
        icon?: string;
        skillIds?: string[];
        subagentCollaborationMode?: SubagentCollaborationMode;
        subagentAllowAgentIds?: string[];
        enabled?: boolean;
        pinned?: boolean;
        sortOrder?: number | null;
      },
    ) => Promise<Agent>;
    updateWithResult?: (
      id: string,
      updates: {
        name?: string;
        description?: string;
        systemPrompt?: string;
        identity?: string;
        model?: string;
        modelSelectionMode?: AgentModelSelectionMode;
        thinkingLevel?: Agent['thinkingLevel'];
        workingDirectory?: string;
        icon?: string;
        skillIds?: string[];
        subagentCollaborationMode?: SubagentCollaborationMode;
        subagentAllowAgentIds?: string[];
        enabled?: boolean;
        pinned?: boolean;
        sortOrder?: number | null;
      },
    ) => Promise<{ success: true; agent: Agent } | { success: false; error?: string }>;
    reorder: (agentIds: string[]) => Promise<Agent[] | null>;
    cleanupLegacyIdentityBlock: (id: string) => Promise<AgentLegacyIdentityCleanupResult>;
    delete: (id: string) => Promise<boolean>;
    generateDraft: (request: GenerateAgentDraftRequest) => Promise<GenerateAgentDraftResult>;
    cancelDraft?: (requestId: string) => Promise<boolean>;
    onDraftChunk?: (callback: (chunk: AgentDraftStreamChunk) => void) => () => void;
    presets: () => Promise<PresetAgent[]>;
    presetTemplates: () => Promise<PresetAgent[]>;
    expertCatalog: () => Promise<ExpertCatalog>;
    upgradePreset: (agentId: string, revision: number) => Promise<ExpertUpgradeStatus>;
    dismissPresetUpdate: (agentId: string, revision: number) => Promise<boolean>;
    isExpertBusy: (agentId: string) => Promise<boolean>;
    addPreset: (presetId: string, modelSelection?: AgentModelSelection) => Promise<Agent>;
    /** A model edit also invalidates this agent's cached picker selection. */
    onChanged?: (callback: (modelChangedAgentId?: string) => void) => () => void;
  };
  api: {
    fetch: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
    }) => Promise<ApiResponse>;
    stream: (options: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      requestId: string;
    }) => Promise<ApiStreamResponse>;
    cancelStream: (requestId: string) => Promise<boolean>;
    onStreamData: (requestId: string, callback: (chunk: string) => void) => () => void;
    onStreamDone: (requestId: string, callback: () => void) => () => void;
    onStreamError: (requestId: string, callback: (error: string) => void) => () => void;
    onStreamAbort: (requestId: string, callback: () => void) => () => void;
  };
  checkApiConfig: () => Promise<{ hasConfig: boolean; error?: string }>;
  generateSessionTitle: (request: GenerateSessionTitleRequest) => Promise<string | null>;
  getRecentCwds: (limit?: number) => Promise<string[]>;
  decisionModel: {
    getConfig: () => Promise<DecisionModelConfigView>;
    saveConfig: (update: DecisionModelConfigUpdate) => Promise<DecisionModelConfigView>;
    testConnection: (draft: DecisionModelConfigUpdate) => Promise<DecisionModelTestResult>;
    discoverModels: (draft: DecisionModelConfigUpdate) => Promise<ProviderModelDiscoveryResult>;
  };
  contextCleanup: {
    scan: (options?: { idleDays?: number }) => Promise<{
      success: boolean;
      result?: ContextCleanupScanResult;
      error?: string;
    }>;
    apply: (items: ContextCleanupTargetItem[]) => Promise<ContextCleanupApplyResult>;
    undo: (undoToken: string) => Promise<ContextCleanupUndoResult>;
    dismiss: () => Promise<ContextCleanupDismissResult>;
  };
  providerModels: {
    discover: (request: ProviderModelDiscoveryRequest) => Promise<ProviderModelDiscoveryResult>;
    lookupModelMetadata: (
      request: ProviderModelMetadataLookupRequest,
    ) => Promise<ProviderModelMetadataLookupResult>;
    testConnection: (request: ProviderConnectionTestRequest) => Promise<ProviderConnectionTestResult>;
  };
  openclaw: {
    engine: {
      getStatus: () => Promise<{ success: boolean; status?: OpenClawEngineStatus; error?: string }>;
      install: () => Promise<{ success: boolean; status?: OpenClawEngineStatus; error?: string }>;
      retryInstall: () => Promise<{
        success: boolean;
        status?: OpenClawEngineStatus;
        error?: string;
      }>;
      restartGateway: () => Promise<{
        success: boolean;
        status?: OpenClawEngineStatus;
        error?: string;
      }>;
      repairGatewayState: () => Promise<OpenClawGatewayRepairResult>;
      repairLoopbackFirewall: () => Promise<OpenClawLoopbackRepairResult>;
      onProgress: (callback: (status: OpenClawEngineStatus) => void) => () => void;
    };
    sessionPolicy: {
      get: () => Promise<{
        success: boolean;
        config?: OpenClawSessionPolicyConfig;
        error?: string;
      }>;
      set: (
        config: OpenClawSessionPolicyConfig,
      ) => Promise<{ success: boolean; config?: OpenClawSessionPolicyConfig; error?: string }>;
    };
    userConfig: {
      getStatus: () => Promise<OpenClawUserConfigStatus>;
      setEnabled: (enabled: boolean) => Promise<OpenClawUserConfigActionResult>;
      openFile: () => Promise<OpenClawUserConfigActionResult>;
      revealFile: () => Promise<OpenClawUserConfigActionResult>;
      apply: () => Promise<OpenClawUserConfigActionResult>;
    };
    session: {
      patch: (options: {
        sessionId: string;
        patch: OpenClawSessionPatch;
      }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    };
    browser: {
      getHostState: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      setHostView: (request: AgentBrowserHostSetViewRequest) => Promise<AgentBrowserHostResponse>;
      navigateHost: (request: AgentBrowserHostNavigateRequest) => Promise<AgentBrowserHostResponse>;
      goBackHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      goForwardHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      reloadHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      stopHost: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      createHostPage: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      selectHostPage: (request: AgentBrowserHostPageRequest) => Promise<AgentBrowserHostResponse>;
      closeHostPage: (request: AgentBrowserHostPageRequest) => Promise<AgentBrowserHostResponse>;
      showHostMenu: (request: AgentBrowserHostMenuRequest) => Promise<AgentBrowserHostMenuResponse>;
      captureHostScreenshot: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      setHostZoom: (request: AgentBrowserHostZoomRequest) => Promise<AgentBrowserHostResponse>;
      clearHostCookies: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      clearHostCache: (request?: AgentBrowserHostRequest) => Promise<AgentBrowserHostResponse>;
      dismissCredentialLoginStatus: (
        request?: AgentBrowserHostRequest,
      ) => Promise<AgentBrowserHostResponse>;
      resolveCredentialSavePrompt: (
        request: AgentBrowserCredentialSavePromptRequest,
      ) => Promise<AgentBrowserHostResponse>;
      onHostState: (callback: (event: AgentBrowserHostStateEvent) => void) => () => void;
      xLogin: (request: XLoginRequest) => Promise<boolean>;
      sendXInput: (input: XPageInput) => void;
      onXFrame: (callback: (frame: XPageFrame) => void) => () => void;
      resolvePasskey: (request: BrowserPasskeyRequest) => Promise<AgentBrowserHostResponse>;
      credentials: {
        getAvailability: () => Promise<BrowserCredentialAvailabilityResponse>;
        requestAccess: () => Promise<BrowserCredentialAvailabilityResponse>;
        list: () => Promise<BrowserCredentialListResponse>;
        save: (request: BrowserCredentialSaveRequest) => Promise<BrowserCredentialMutationResponse>;
        delete: (request: BrowserCredentialDeleteRequest) => Promise<BrowserCredentialMutationResponse>;
      };
    };
    dataMigration: {
      backup: () => Promise<DataMigrationBackupResult>;
      pickRestoreArchive: () => Promise<DataMigrationPickArchiveResult>;
      preview: (request: DataMigrationPreviewRequest) => Promise<DataMigrationPreviewResult>;
      restore: (request?: DataMigrationRestoreRequest) => Promise<DataMigrationRestoreScheduleResult>;
      getLastRestoreResult: () => Promise<DataMigrationLastRestoreResponse>;
      reinstallPlugins: (
        request: DataMigrationReinstallPluginsRequest,
      ) => Promise<DataMigrationReinstallPluginsResult>;
      onProgress: (callback: (event: DataMigrationProgressEvent) => void) => () => void;
    };
  };
  ipcRenderer: {
    send: (channel: string, ...args: any[]) => void;
    on: (channel: string, func: (...args: any[]) => void) => () => void;
  };
  window: {
    minimize: () => void;
    toggleMaximize: () => void;
    close: () => void;
    isMaximized: () => Promise<boolean>;
    isFullscreen: () => Promise<boolean>;
    showSystemMenu: (position: { x: number; y: number }) => void;
    onZoomChanged: (callback: (payload: import('../../shared/app/constants').WindowZoomChangedPayload) => void) => () => void;
    onStateChanged: (callback: (state: WindowState) => void) => () => void;
  };
  cowork: {
    startSession: (options: {
      submissionId?: string;
      pptCover?: PptCoverRequest;
      analytics?: UsageContext;
      prompt: string;
      cwd?: string;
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
      selectedTextSnippets?: Array<{ id: string; text: string; sourceMessageId?: string; sourceMessageType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides' | 'artifact_pdf'; sourceId?: string; sourceType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides' | 'artifact_pdf'; sourceTitle?: string; sourcePath?: string; artifactId?: string; createdAt: number; startOffset?: number; endOffset?: number }>;
      browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      agentId?: string;
      modelOverride?: string;
      modelPresetId?: ModelPresetId;
      dshAgentPreset?: string;
      thinkingLevel?: string;
      localInput?: import('../../shared/cowork/inputAttachments').CoworkLocalInput;
      imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string; sizeBytes?: number; localPath?: string; previewMimeType?: string; previewBase64Data?: string }>;
      stagedAttachments?: CoworkStagedAttachmentInput[];
      mediaSelection?: MediaSelection;
      mediaReferences?: Array<{ token: string; mediaType: string; index: number; fileId: string; fileName: string; mimeType: string; localPath?: string; remoteUrl?: string; dataUrl?: string; role?: string }>;
    }) => Promise<{
      success: boolean;
      session?: CoworkSession;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    editMessage: (request: import('../../shared/cowork/messageEdit').CoworkMessageEditRequest) => Promise<import('../../shared/cowork/messageEdit').CoworkMessageEditResult>;
    getMessageEdit: (sessionId: string) => Promise<import('../../shared/cowork/messageEdit').CoworkMessageEditResult>;
    checkMessageEdit: (request: { sessionId: string; messageId: string }) => Promise<{ success: boolean; error?: string }>;
    recoverMessageEdit: (request: { sessionId: string; operationId: string }) => Promise<import('../../shared/cowork/messageEdit').CoworkMessageEditResult>;
    switchMessageVersion: (request: import('../../shared/cowork/messageEdit').CoworkMessageVersionSwitchRequest) => Promise<import('../../shared/cowork/messageEdit').CoworkMessageEditResult>;
    continueSession: (options: {
      retryMessageId?: string;
      submissionId?: string;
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
      selectedTextSnippets?: Array<{ id: string; text: string; sourceMessageId?: string; sourceMessageType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides' | 'artifact_pdf'; sourceId?: string; sourceType?: 'assistant' | 'artifact_markdown' | 'artifact_text' | 'artifact_sheet' | 'artifact_word' | 'artifact_slides' | 'artifact_pdf'; sourceTitle?: string; sourcePath?: string; artifactId?: string; createdAt: number; startOffset?: number; endOffset?: number }>;
      browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      localInput?: import('../../shared/cowork/inputAttachments').CoworkLocalInput;
      imageAttachments?: Array<{ name: string; mimeType: string; base64Data: string; sizeBytes?: number; localPath?: string; previewMimeType?: string; previewBase64Data?: string }>;
      stagedAttachments?: CoworkStagedAttachmentInput[];
      mediaSelection?: MediaSelection;
      mediaReferences?: Array<{ token: string; mediaType: string; index: number; fileId: string; fileName: string; mimeType: string; localPath?: string; remoteUrl?: string; dataUrl?: string; role?: string }>;
    }) => Promise<{
      success: boolean;
      session?: CoworkSession;
      error?: string;
      code?: string;
      cancelled?: boolean;
      recoveryRequired?: boolean;
      engineStatus?: OpenClawEngineStatus;
    }>;
    submitBtw: (options: CoworkBtwSubmitRequest) => Promise<CoworkBtwSubmitResponse>;
    abortBtw: (options: CoworkBtwAbortRequest) => Promise<CoworkBtwAbortResponse>;
    sideChat?: {
      list: (options: { parentSessionId: string }) => Promise<CoworkSideChatListResponse>;
      get: (options: { sideChatId: string }) => Promise<CoworkSideChatGetResponse>;
      create: (options: CoworkSideChatCreateRequest) => Promise<CoworkSideChatCreateResponse>;
      sendMessage: (options: CoworkSideChatSendRequest) => Promise<CoworkSideChatActionResponse>;
      stop: (options: CoworkSideChatStopRequest) => Promise<CoworkSideChatActionResponse>;
      rename: (options: CoworkSideChatRenameRequest) => Promise<CoworkSideChatRenameResponse>;
      delete: (options: CoworkSideChatDeleteRequest) => Promise<CoworkSideChatActionResponse>;
      promote: (options: CoworkSideChatPromoteRequest) => Promise<CoworkSideChatPromoteResponse>;
      respondPermission: (options: CoworkSideChatRespondPermissionRequest) => Promise<CoworkSideChatActionResponse>;
      onStreamMessage: (callback: (data: CoworkSideChatStreamMessageEvent) => void) => () => void;
      onStreamMessageUpdate: (callback: (data: CoworkSideChatStreamMessageUpdateEvent) => void) => () => void;
      onStreamStatus: (callback: (data: CoworkSideChatStreamStatusEvent) => void) => () => void;
      onStreamMetaChanged: (callback: (data: CoworkSideChatStreamMetaChangedEvent) => void) => () => void;
      onStreamPermission: (callback: (data: CoworkSideChatPermissionRequest) => void) => () => void;
      onStreamPermissionResolved: (callback: (data: CoworkSideChatStreamPermissionResolvedEvent) => void) => () => void;
    };
    submitSteer: (options: CoworkSteerRequest) => Promise<CoworkSteerResponse>;
    runGoalCommand: (options: { sessionId: string; command: string }) => Promise<{
      success: boolean;
      goal?: CoworkGoal | null;
      message?: string;
      isRunning?: boolean;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    runGoalAction?: (options: CoworkGoalActionRequest) => Promise<{
      success: boolean;
      stale?: boolean;
      goal?: CoworkGoal | null;
      isRunning?: boolean;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    setPlanMode?: (options: { sessionId: string; active: boolean }) => Promise<{
      success: boolean;
      plan?: CoworkPlanState;
      outcomeText?: string;
      error?: string;
      code?: string;
      engineStatus?: OpenClawEngineStatus;
    }>;
    hydrateSessionModes?: (options: { sessionId: string }) => Promise<{
      success: boolean;
      goal: CoworkGoal | null;
      plan: CoworkPlanState;
      live: boolean;
      error?: string;
    }>;
    refreshTurnUsage?: (options: { sessionId: string; messageId: string }) => Promise<CoworkTurnUsage | null>;
    stopSession: (sessionId: string, target?: import('../../shared/cowork/desktopStop').DesktopStopTarget) =>
      Promise<{ success: boolean; pending?: boolean; stale?: boolean; error?: string }>;
    desktopStopControl: (input: import('../../shared/cowork/desktopStop').DesktopStopControl) =>
      Promise<import('../../shared/cowork/desktopStop').DesktopStopSnapshot>;
    deleteSession: (sessionId: string) => Promise<{ success: boolean; error?: string }>;
    deleteSessions: (sessionIds: string[]) => Promise<{ success: boolean; error?: string }>;
    setSessionPinned: (options: {
      sessionId: string;
      pinned: boolean;
    }) => Promise<{ success: boolean; pinOrder?: number | null; error?: string }>;
    reorderPinnedSessions: (options: {
      sessionIds: string[];
    }) => Promise<{ success: boolean; sessions?: CoworkSessionSummary[]; error?: string }>;
    renameSession: (options: {
      sessionId: string;
      title: string;
    }) => Promise<{ success: boolean; error?: string }>;
    continueLegacySession: (id: string, token: string) => Promise<{ success: boolean; error?: string }>;
    listRecoveredSteers: (sessionId: string) => Promise<RecoveredSteer[]>;
    prepareRecoveredSteer: (sessionId: string, id: string) => Promise<CoworkStagedAttachmentInput[]>;
    deleteRecoveredSteer: (sessionId: string, id: string) => Promise<void>;
    onRecoveredSteersChanged: (callback: (id: string, clientIds: string[]) => void) => () => void;
    createFromHistory: (id: string, token: string) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    restoreReadOnlySession: (id: string, token: string) => Promise<{ success: boolean; error?: string }>;
    forkSession: (options: {
      sessionId: string;
      forkedFromMessageId?: string | null;
      title?: string;
    }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    getSession: (
      sessionId: string,
      options?: { awaitRecovery?: boolean; preferLocalHistory?: boolean },
    ) => Promise<{ success: boolean; session?: CoworkSession; syncHistoryOnView?: boolean; error?: string }>;
    markSessionViewed: (
      sessionId: string,
      syncHistory?: boolean,
    ) => Promise<{ success: boolean; error?: string }>;
    setActiveSession: (
      sessionId: string | null,
    ) => Promise<{ success: boolean; error?: string }>;
    seedNewUserWelcomeTask: (options: { title: string; content: string }) => Promise<{
      success: boolean;
      session?: CoworkSession;
      created?: boolean;
      error?: string;
    }>;
    remoteManaged: (
      sessionId: string,
    ) => Promise<{ success: boolean; remoteManaged: boolean; error?: string }>;
    listSessions: (options?: CoworkSessionListOptions) => Promise<{
      success: boolean;
      sessions?: CoworkSessionSummary[];
      hasMore?: boolean;
      error?: string;
    }>;
    getContextUsage: (
      sessionId: string,
    ) => Promise<{
      success: boolean;
      usage?: CoworkContextUsage | null;
      source?: CoworkContextUsageSource;
      reason?: CoworkContextUsageFailureReason;
      error?: string;
    }>;
    compactContext: (
      sessionId: string,
      startedAt?: number,
    ) => Promise<{
      success: boolean;
      compacted?: boolean;
      reason?: string;
      usage?: CoworkContextUsage | null;
      error?: string;
    }>;
    getSessionMessages: (options: {
      sessionId: string;
      limit?: number;
      offset?: number;
    }) => Promise<{
      success: boolean;
      messages?: CoworkMessage[];
      offset?: number;
      total?: number;
      /** Start of the turn the page's first message belongs to (see CoworkSession). */
      leadingTurnStartTimestamp?: number | null;
      leadingTurnUsage?: CoworkTurnUsageAnchor | null;
      error?: string;
    }>;
    getSessionSearchMessages: (options: {
      sessionId: string;
      limit?: number;
      offset?: number;
      cursor?: CoworkSearchMessageCursor;
      knownTotal?: number;
    }) => Promise<{
      success: boolean;
      messages?: CoworkSearchMessage[];
      offset?: number;
      nextOffset?: number;
      nextCursor?: CoworkSearchMessageCursor;
      total?: number;
      error?: string;
    }>;
    listFilteredSessions: (query: CoworkSessionFilterQuery) => Promise<{
      success: boolean;
      sessions?: CoworkSessionSummary[];
      error?: string;
    }>;
    searchSessionContent: (options: {
      query: string;
      limit?: number;
      agentId?: string;
    }) => Promise<{
      success: boolean;
      results?: Array<{ session: CoworkSessionSummary; match: CoworkSessionContentMatch }>;
      error?: string;
    }>;
    getSessionMessageRailIndex: (
      sessionId: string,
    ) => Promise<{
      success: boolean;
      items?: CoworkMessageRailIndexItem[];
      error?: string;
    }>;
    exportResultImage: (options: {
      rect: { x: number; y: number; width: number; height: number };
      defaultFileName?: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    captureImageChunk: (options: {
      rect: { x: number; y: number; width: number; height: number };
    }) => Promise<{
      success: boolean;
      width?: number;
      height?: number;
      pngBase64?: string;
      error?: string;
    }>;
    saveResultImage: (options: {
      pngBase64: string;
      defaultFileName?: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    exportSessionText: (options: {
      content: string;
      defaultFileName?: string;
      fileExtension?: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    exportSessionDiagnostics: (options: {
      sessionId: string;
    }) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    cancelMediaTask: (taskId: string) => Promise<{ success: boolean; message?: string }>;
    getSubTaskHistory: (options: {
      parentSessionId: string;
      agentId: string;
      sessionKey?: string;
    }) => Promise<{
      success: boolean;
      messages?: Array<{
        id: string;
        type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'system';
        content: string;
        timestamp: number;
        metadata?: {
          toolName?: string;
          toolInput?: Record<string, unknown>;
          toolResult?: string;
          toolUseId?: string | null;
          isError?: boolean;
          [key: string]: unknown;
        };
      }>;
      error?: string;
    }>;
    listSubagentSessions: (parentSessionId: string) => Promise<{
      success: boolean;
      runs?: Array<{
        id: string;
        agentId: string | null;
        task: string | null;
        label: string | null;
        sessionKey: string | null;
        childCoworkSessionId?: string | null;
        status: 'running' | 'done' | 'error';
        createdAt: number;
        endedAt: number | null;
      }>;
      error?: string;
    }>;
    listSubagentSessionsByAgent: (options: {
      agentId: string;
      limit?: number;
      offset?: number;
      crossAgentOnly?: boolean;
    }) => Promise<{
      success: boolean;
      runs?: Array<{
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
        status: 'running' | 'done' | 'error';
        createdAt: number;
        endedAt: number | null;
      }>;
      hasMore?: boolean;
      error?: string;
    }>;
    searchSubagentSessions?: (options?: DelegatedRunSearchRequest) => Promise<{
      success: boolean;
      runs?: Array<{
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
        status: 'running' | 'done' | 'error';
        createdAt: number;
        endedAt: number | null;
      }>;
      error?: string;
    }>;
    promoteSubagentRun?: (options: {
      parentSessionId: string;
      runId: string;
      initialPrompt?: string;
    }) => Promise<{ success: boolean; session?: CoworkSession; error?: string }>;
    deleteSubagentSession: (options: {
      parentSessionId: string;
      runId: string;
    }) => Promise<{ success: boolean; deleted?: boolean; error?: string }>;
    onSubagentsChanged?: (
      callback: (data: {
        parentSessionId: string;
        agentIds: string[];
        runId?: string;
        status?: 'running' | 'done' | 'error';
      }) => void,
    ) => () => void;
    listPendingPermissions?: () => Promise<{ success: boolean; items: Array<{ sessionId: string; request: CoworkPermissionRequest }> }>;
    respondToPermission: (options: {
      requestId: string;
      result: CoworkPermissionResult;
      submissionId?: string;
      expectedVersion?: string;
      operationDigest?: string;
    }) => Promise<{ success: boolean; outcome?: ApprovalDecisionOutcome | QuestionDecisionOutcome | { kind: 'question_resolved' }; error?: string }>;
    getConfig: () => Promise<{ success: boolean; config?: CoworkConfig; error?: string }>;
    setConfig: (config: CoworkConfigUpdate) => Promise<{ success: boolean; error?: string }>;
    getTempStorageUsage: () => Promise<CoworkTempStorageUsageResult>;
    cleanTempStorage: (options?: { cwds?: string[] }) => Promise<CoworkTempStorageCleanResult>;
    notifyOpenSessionFromNotificationReady: () => Promise<{ success: boolean; error?: string }>;
    onOpenSessionFromNotification: (
      callback: (data: { sessionId: string }) => void,
    ) => () => void;
    listMemoryEntries: (input?: {
      agentId?: string;
      query?: string;
      status?: SharedCoworkMemoryStatusFilter;
      includeDeleted?: boolean;
      limit?: number;
      offset?: number;
    }) => Promise<{ success: boolean; entries?: CoworkUserMemoryEntry[]; error?: string }>;
    createMemoryEntry: (input: {
      agentId?: string;
      text: string;
      section?: string;
      confidence?: number;
      isExplicit?: boolean;
    }) => Promise<{ success: boolean; entry?: CoworkUserMemoryEntry; error?: string }>;
    updateMemoryEntry: (input: {
      agentId?: string;
      id: string;
      text: string;
      confidence?: number;
      status?: SharedCoworkMemoryStatus;
      isExplicit?: boolean;
    }) => Promise<{ success: boolean; entry?: CoworkUserMemoryEntry; error?: string }>;
    deleteMemoryEntry: (input: {
      agentId?: string;
      id: string;
    }) => Promise<{ success: boolean; error?: string }>;
    deleteMemoryEntries: (input: {
      agentId?: string;
      ids: string[];
    }) => Promise<{ success: boolean; deletedCount?: number; error?: string }>;
    getMemoryStats: (options?: {
      agentId?: string;
    }) => Promise<{ success: boolean; stats?: CoworkMemoryStats; error?: string }>;
    readMemoryFileRaw: (options?: {
      agentId?: string;
    }) => Promise<{ success: boolean; content?: string; error?: string }>;
    writeMemoryFileRaw: (input: {
      agentId?: string;
      content: string;
    }) => Promise<{ success: boolean; error?: string }>;
    readBootstrapFile: (
      filename: string,
      options?: { agentId?: string },
    ) => Promise<{ success: boolean; content: string; error?: string }>;
    writeBootstrapFile: (
      filename: string,
      content: string,
      options?: { agentId?: string },
    ) => Promise<{ success: boolean; error?: string }>;
    onStreamMessage: (
      callback: (data: { sessionId: string; message: CoworkMessage; beforeMessageId?: string }) => void,
    ) => () => void;
    onStreamMessageUpdate: (
      callback: (data: {
        sessionId: string;
        messageId: string;
        content: string;
        metadata?: Record<string, unknown>;
      }) => void,
    ) => () => void;
    onMediaStatusPollUpdate?: (
      callback: (data: { sessionId: string; toolCallId: string; details: Record<string, unknown> }) => void,
    ) => () => void;
    getSubmissionReceipt: (sessionId: string, submissionId: string) => Promise<{
      state: import('../../shared/cowork/constants').CoworkSubmissionReceiptState; message?: CoworkMessage;
    }>;
    onStreamSubmissionAccepted?: (callback: (data: { sessionId: string; requestId: string }) => void) => () => void;
    onStreamSessionStatus: (
      callback: (data: { sessionId: string; status: CoworkSessionStatus }) => void,
    ) => () => void;
    onStreamContextUsage?: (
      callback: (data: { sessionId: string; usage: CoworkContextUsage }) => void,
    ) => () => void;
    onStreamGoal?: (
      callback: (data: { sessionId: string; goal: CoworkGoal | null }) => void,
    ) => () => void;
    onStreamPlan?: (
      callback: (data: { sessionId: string; plan: CoworkPlanState }) => void,
    ) => () => void;
    onStreamTurnUsage?: (
      callback: (data: { sessionId: string; messageId: string; turnUsage: CoworkTurnUsage | null }) => void,
    ) => () => void;
    onStreamBtwResult?: (
      callback: (data: { sessionId: string; result: CoworkBtwEntry }) => void,
    ) => () => void;
    onStreamContextMaintenance?: (
      callback: (data: ContextMaintenanceEvent) => void,
    ) => () => void;
    onStreamPermission: (
      callback: (data: { sessionId: string; request: CoworkPermissionRequest }) => void,
    ) => () => void;
    onStreamPermissionState?: (callback: (data: { sessionId: string; state: ApprovalState }) => void) => () => void;
    onStreamPermissionDismiss: (callback: (data: { requestId: string }) => void) => () => void;
    getPendingQuestions?: () => Promise<CoworkPermissionRequest[]>;
    mediaConfirmation?: (command: import('../../shared/media/confirmation').MediaConfirmationCommand) => Promise<{ success: boolean }>;
    onStreamComplete: (
      callback: (data: { sessionId: string; claudeSessionId: string | null; remoteRunId?: string }) => void,
    ) => () => void;
    onStreamError: (callback: (data: { sessionId: string; error: string }) => void) => () => void;
    onSessionsChanged: (
      callback: (data?: CoworkSessionsChangedPayload) => void,
    ) => () => void;
    onSessionModelOverrideChanged?: (
      callback: (data: { sessionId: string; modelOverride: string }) => void,
    ) => () => void;
  };
  workspaceReview: {
    read: (input: ReviewScopeRequest) => Promise<ResolvedArtifactOutput | null>;
    source: (input: ReviewSourceRequest) => Promise<ReviewSourceResponse | null>;
  };
  dialog: {
    selectDirectory: () => Promise<{ success: boolean; path: string | null }>;
    selectFile: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => Promise<{ success: boolean; path: string | null }>;
    selectFiles: (options?: {
      title?: string;
      filters?: { name: string; extensions: string[] }[];
    }) => Promise<{ success: boolean; paths: string[] }>;
    getPathForFile?: (file: File) => string;
    saveInlineFile: (options: {
      dataBase64: string;
      fileName?: string;
      mimeType?: string;
      cwd?: string;
    }) => Promise<{ success: boolean; path: string | null; error?: string }>;
    readFileAsDataUrl: (
      filePath: string,
    ) => Promise<{ success: boolean; dataUrl?: string; error?: string }>;
    statFile: (
      filePath: string,
    ) => Promise<{ success: boolean; isFile?: boolean; isDirectory?: boolean; size?: number; mtimeMs?: number; error?: string }>;
    readTextFile: (
      filePath: string,
      validateText?: boolean,
    ) => Promise<{
      success: boolean;
      content?: string;
      size?: number;
      readBytes?: number;
      validUtf8Text?: boolean;
      truncated?: boolean;
      error?: string;
    }>;
    saveFileCopy: (
      filePath: string,
    ) => Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
    generateThumbnail: (
      request: import('../../shared/library/thumbnail').LibraryThumbnailGenerateRequest,
    ) => Promise<import('../../shared/library/thumbnail').LibraryThumbnailGenerateResponse>;
    cancelThumbnail: (
      requestId: string,
    ) => Promise<{ success: boolean; canceled: boolean }>;
    showMessageBox: (options: {
      message: string;
      type?: 'none' | 'info' | 'error' | 'question' | 'warning';
      title?: string;
    }) => Promise<{ response: number }>;
  };
  shell: {
    openPath: (filePath: string) => Promise<ShellActionResponse>;
    showItemInFolder: (filePath: string) => Promise<ShellActionResponse>;
    openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;
    openHtmlInBrowser: (htmlContent: string) => Promise<{ success: boolean; error?: string }>;
    getAppsForFile: (
      filePath: string,
    ) => Promise<{
      success: boolean;
      apps: Array<{ name: string; path: string; isDefault: boolean; icon?: string }>;
      error?: string;
    }>;
    getBrowserApps: (options?: ShellGetBrowserAppsInput) => Promise<{
      success: boolean;
      apps: Array<{ name: string; path: string; isDefault: boolean; icon?: string }>;
      error?: string;
    }>;
    openPathWithApp: (
      filePath: string,
      appPath: string,
    ) => Promise<ShellActionResponse>;
    openUrlWithApp: (
      url: string,
      appPath: string,
    ) => Promise<ShellActionResponse>;
  };
  clipboard: {
    writeText: (text: string) => Promise<{ success: boolean; error?: string }>;
    writeTextAndHtml: (content: { text: string; html: string }) => Promise<{ success: boolean; error?: string }>;
    writeImageFromFile: (filePath: string) => Promise<{ success: boolean; error?: string }>;
    writeImageFromDataUrl: (dataUrl: string) => Promise<{ success: boolean; error?: string }>;
  };
  attachments: {
    stageFromPath: (request: StageFromPathRequest) => Promise<AttachmentStageOutcome>;
    stageFromClipboard: (request?: StageFromClipboardRequest) => Promise<AttachmentStageOutcome>;
    stageFromBytes: (request: StageFromBytesRequest) => Promise<AttachmentStageOutcome>;
    discardStaged: (request: DiscardStagedRequest) => Promise<{ success: boolean }>;
    readDurableImage: (request: ReadDurableImageRequest) => Promise<ReadDurableImageResponse>;
    resolveDurableFilePath: (ref: DshFileAttachmentRef) => Promise<string | null>;
    openPermissionSettings: (
      request: OpenAttachmentPermissionSettingsRequest,
    ) => Promise<OpenAttachmentPermissionSettingsResponse>;
    pickAccessibleFile: (
      request?: PickAccessibleFileRequest,
    ) => Promise<PickAccessibleFileResponse>;
  };
  htmlShare: {
    createFromHtmlFile: (options: {
      sessionId: string;
      artifactId: string;
      filePath: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    updateFromHtmlFile: (options: {
      shareId: string;
      sessionId: string;
      artifactId: string;
      filePath: string;
      title: string;
      currentStatus?: HtmlShareStatus;
      accessMode?: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    getByHtmlFile: (options: {
      filePath: string;
    }) => Promise<{ success: boolean; share?: HtmlShareResult | null; error?: string; code?: number }>;
    createFromArtifactFile: (options: {
      sourceType: HtmlShareSourceType;
      sessionId: string;
      artifactId: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
      fileName?: string;
      filePath?: string;
      content?: string;
      remoteUrl?: string;
    }) => Promise<HtmlShareResult>;
    updateFromArtifactFile: (options: {
      sourceType: HtmlShareSourceType;
      shareId: string;
      sessionId: string;
      artifactId: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
      fileName?: string;
      filePath?: string;
      content?: string;
      remoteUrl?: string;
      currentStatus?: HtmlShareStatus;
    }) => Promise<HtmlShareResult>;
    getByArtifactFile: (options: {
      sourceType: HtmlShareSourceType;
      sessionId?: string;
      artifactId?: string;
      filePath?: string;
    }) => Promise<{ success: boolean; share?: HtmlShareResult | null; error?: string; code?: number }>;
    createFromGeneratedVideo: (options: {
      taskId: string;
      outputIndex: number;
      sessionId: string;
      artifactId: string;
      title: string;
      accessMode?: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    getGeneratedVideoSource: (options: {
      taskId: string;
      outputIndex: number;
    }) => Promise<{
      success: boolean;
      share?: HtmlShareResult | null;
      state?: string;
      assetStatus?: string;
      retryAfterMs?: number;
      failureReason?: string;
      error?: string;
      code?: number;
    }>;
    resolveLegacyGeneratedVideoSource: (options: {
      resultUrl: string;
    }) => Promise<{
      success: boolean;
      taskId?: string;
      outputIndex?: number;
      error?: string;
      code?: number;
    }>;
    getBySource: (options: {
      sourceType: HtmlShareSourceType;
      clientSourceKey: string;
    }) => Promise<{ success: boolean; share?: HtmlShareResult | null; error?: string; code?: number }>;
    updateStatus: (options: {
      shareId: string;
      status: HtmlShareConfigurableStatus;
    }) => Promise<HtmlShareResult>;
    updateAccessMode: (options: {
      shareId: string;
      accessMode: HtmlShareAccessMode;
    }) => Promise<HtmlShareResult>;
    disable: (shareId: string) => Promise<HtmlShareResult>;
    deletePermanently: (shareId: string) => Promise<HtmlSharePermanentDeleteResult>;
    get: (shareId: string) => Promise<{ success: boolean; share?: unknown; error?: string }>;
    getQuota: () => Promise<{
      success: boolean;
      data?: PublishingQuota;
      error?: string;
      code?: number;
    }>;
    getTrialPolicy: () => Promise<{
      success: boolean;
      data?: PublishingTrialPolicy;
      error?: string;
      code?: number;
    }>;
    getAnalytics: (options: HtmlShareAnalyticsInput) => Promise<HtmlShareAnalyticsResult>;
  };
  shareDeployment: {
    detectProjectCandidates: (
      options: ShareDeploymentDetectCandidatesInput,
    ) => Promise<ShareDeploymentDetectCandidatesResult>;
    analyzeProjectDirectory: (
      options: ShareDeploymentAnalyzeProjectInput,
    ) => Promise<ShareDeploymentProjectAnalysis>;
    selectPersistencePath: (
      options: ShareDeploymentSelectPersistencePathInput,
    ) => Promise<ShareDeploymentSelectPersistencePathResult>;
    createNodeDeployment: (
      options: ShareDeploymentCreateNodeInput,
    ) => Promise<ShareDeploymentResult>;
    get: (deploymentId: string) => Promise<ShareDeploymentResult>;
    getByLocalService: (options: ShareDeploymentGetByLocalServiceInput) => Promise<ShareDeploymentResult>;
    getPersistence: (deploymentId: string) => Promise<ShareDeploymentPersistenceInfoResult>;
    downloadPersistenceArchive: (
      options: ShareDeploymentDownloadPersistenceInput,
    ) => Promise<ShareDeploymentDownloadPersistenceResult>;
  };
  sites: {
    list: (options?: SiteListOptions) => Promise<SiteResult<SiteListData>>;
    get: (shareId: string) => Promise<SiteResult<SiteDetail>>;
    updateTitle: (input: SiteUpdateTitleInput) => Promise<SiteResult<SiteDetail>>;
    updateAccessMode: (input: SiteUpdateAccessModeInput) => Promise<SiteResult<SiteDetail>>;
    updateAccessStatus: (input: SiteUpdateAccessStatusInput) => Promise<SiteResult<SiteDetail>>;
    delete: (shareId: string) => Promise<SiteResult<null>>;
    getAnalytics: (
      shareId: string,
      options?: SiteAnalyticsOptions,
    ) => Promise<SiteResult<SiteAnalytics>>;
    getDeploymentQuota: (
      options?: SiteDeploymentQuotaOptions,
    ) => Promise<SiteResult<SiteDeploymentQuota>>;
    createQuotaReservation: (
      input: SiteQuotaReservationInput,
    ) => Promise<SiteResult<SiteQuotaReservation>>;
    releaseQuotaReservation: (reservationId: string) => Promise<SiteResult<null>>;
  };
  library: {
    listLocal: (
      options?: LibraryLocalListOptions,
    ) => Promise<LibraryResult<LibraryLocalListData>>;
    listLocalTaskGroups: (
      options?: LibraryLocalTaskGroupsOptions,
    ) => Promise<LibraryResult<LibraryLocalTaskGroupsData>>;
    listLocalTaskItems: (
      options: LibraryLocalTaskItemsOptions,
    ) => Promise<LibraryResult<LibraryLocalTaskItemsData>>;
    listCloud: (
      options?: LibraryCloudListOptions,
    ) => Promise<LibraryResult<LibraryCloudListData>>;
    getLocalItems: (
      input: LibraryGetLocalItemsInput,
    ) => Promise<LibraryResult<LibraryGetLocalItemsData>>;
    getLocalDetail: (itemId: string) => Promise<LibraryResult<LibraryLocalDetailData>>;
    recordCandidates: (
      candidates: LibraryArtifactCandidate[],
    ) => Promise<LibraryResult<LibraryRecordCandidatesData>>;
    addLocalFiles: (
      filePaths: string[],
    ) => Promise<LibraryResult<LibraryAddLocalFilesData>>;
    setFavorite: (
      input: LibraryFavoriteInput,
    ) => Promise<LibraryResult<{ favorite: boolean }>>;
    openLocal: (itemId: string) => Promise<LibraryResult<null>>;
    revealLocal: (itemId: string) => Promise<LibraryResult<null>>;
    repairIndex: () => Promise<LibraryResult<LibraryIndexStatus>>;
    getIndexStatus: () => Promise<LibraryResult<LibraryIndexStatus>>;
    getBackfillState: () => Promise<LibraryResult<LibraryBackfillState>>;
    setBackfillState: (
      state: LibraryBackfillState,
    ) => Promise<LibraryResult<LibraryBackfillState>>;
    onChanged: (callback: (payload: LibraryChangedPayload) => void) => () => void;
  };
  asr: {
    createRealtimeSession: (options: AsrRealtimeSessionRequest) => Promise<AsrRealtimeSessionResult>;
  };
  artifact: {
    imageEditing: import('../../shared/imageEditing/types').ImageEditingBridge;
    office: OfficeBridges;
    wordPanel: WordPanelBridge;
    markdown: MarkdownFileBridge;
    watchFile: (filePath: string) => Promise<void>;
    unwatchFile: (filePath: string) => Promise<void>;
    onFileChanged: (callback: (data: { filePath: string }) => void) => () => void;
    onBrowserWindowOpen: (callback: (data: ArtifactBrowserWindowOpenEvent) => void) => () => void;
    createPreviewSession: (
      filePath: string,
    ) => Promise<{ success: boolean; sessionId?: string; url?: string; error?: string }>;
    createOfficePreviewSession: (
      filePath: string,
    ) => Promise<{ success: boolean; sessionId?: string; url?: string; error?: string }>;
    destroyPreviewSession: (sessionId: string) => Promise<{ success: boolean }>;
    clearBrowserCookies: () => Promise<{ success: boolean; error?: string }>;
    clearBrowserCache: () => Promise<{ success: boolean; error?: string }>;
    saveBrowserAnnotationAsset: (input: {
      draftKey: string;
      batchId: string;
      annotationId: string;
      imageDataUrl: string;
      viewportWidth: number;
      viewportHeight: number;
      targetRect?: BrowserAnnotationRect;
      markerViewportPoint?: { x: number; y: number };
      compact?: boolean;
    }) => Promise<{ success: boolean; asset?: BrowserAnnotationScreenshotRef; error?: string }>;
    readBrowserAnnotationAsset: (input: {
      draftKey: string;
      batchId: string;
      annotationId: string;
      assetId: string;
    }) => Promise<{ success: boolean; dataUrl?: string; byteSize?: number; error?: string }>;
    deleteBrowserAnnotationAsset: (input: {
      draftKey: string;
      batchId: string;
      annotationId: string;
      assetId: string;
    }) => Promise<{ success: boolean; error?: string }>;
    deleteBrowserAnnotationBatchAssets: (input: {
      draftKey: string;
      batchId: string;
    }) => Promise<{ success: boolean; error?: string }>;
    listLocalWebServices: (options?: ListLocalWebServicesOptions) => Promise<LocalWebService[]>;
    createBlankDocument: (request: CreateBlankDocumentRequest) => Promise<CreateBlankDocumentResponse>;
    probeGitWorkspace: (request?: ProbeGitWorkspaceRequest) => Promise<ProbeGitWorkspaceResponse>;
    renameFile: (request: RenameArtifactFileRequest) => Promise<RenameArtifactFileResponse>;
    listWorkspaceDirectory: (request?: ListWorkspaceDirectoryRequest) => Promise<ListWorkspaceDirectoryResponse>;
  };
  autoLaunch: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{ success: boolean; enabled?: boolean; error?: string; errorCode?: string }>;
  };
  preventSleep: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  };
  quitConfirmation: {
    get: () => Promise<{ enabled: boolean }>;
    set: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;
  };
  appInfo: {
    getVersion: () => Promise<string>;
    getSystemLocale: () => Promise<string>;
    getKeyfromAttribution: () => Promise<{
      firstKeyfrom: string;
      latestKeyfrom: string;
      updatedAt: number;
    }>;
    relaunch: () => Promise<void>;
    openSystemNotificationSettings: () => Promise<{ success: boolean; error?: string }>;
  };
  /** Files and folders macOS asked LobsterAI to open (Finder "Open With", Dock drops). */
  openWith: {
    consumePaths: () => Promise<string[]>;
    onPathsAvailable: (callback: () => void) => () => void;
  };
  appUpdate: {
    getState: () => Promise<AppUpdateRuntimeState>;
    checkNow: (options?: {
      manual?: boolean;
      userId?: string | null;
    }) => Promise<AppUpdateCheckResult>;
    retryDownload: () => Promise<{ success: boolean; state: AppUpdateRuntimeState }>;
    installReady: () => Promise<{ success: boolean; state: AppUpdateRuntimeState; error?: string }>;
    getCompletedUpdate: () => Promise<AppUpdateCompletedUpdate>;
    getActiveWorkloads: () => Promise<AppUpdateActiveWorkloads>;
    onStateChanged: (callback: (data: AppUpdateRuntimeState) => void) => () => void;
  };
  log: {
    getPath: () => Promise<string>;
    openFolder: () => Promise<void>;
    exportZip: () => Promise<{
      success: boolean;
      canceled?: boolean;
      path?: string;
      missingEntries?: string[];
      error?: string;
    }>;
    fromRenderer: (level: string, tag: string, message: string) => void;
  };
  im: {
    getConfig: () => Promise<{ success: boolean; config?: IMGatewayConfig; error?: string }>;
    setConfig: (
      config: Partial<IMGatewayConfig>,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    syncConfig: () => Promise<{ success: boolean; skipped?: boolean; error?: string }>;
    startGateway: (platform: Platform) => Promise<{ success: boolean; error?: string }>;
    stopGateway: (platform: Platform) => Promise<{ success: boolean; error?: string }>;
    testGateway: (
      platform: Platform,
      configOverride?: Partial<IMGatewayConfig>,
    ) => Promise<{ success: boolean; result?: IMConnectivityTestResult; error?: string }>;
    getStatus: () => Promise<{ success: boolean; status?: IMGatewayStatus; error?: string }>;
    getLocalIp: () => Promise<string>;
    getOpenClawConfigSchema: () => Promise<{
      success: boolean;
      result?: {
        schema: Record<string, unknown>;
        uiHints: Record<string, Record<string, unknown>>;
      };
      error?: string;
    }>;
    weixinQrLoginStart: () => Promise<{
      success: boolean;
      qrDataUrl?: string;
      message: string;
      sessionKey?: string;
    }>;
    weixinQrLoginWait: (sessionKey?: string) => Promise<{
      success: boolean;
      connected: boolean;
      message: string;
      accountId?: string;
      alreadyConnected?: boolean;
    }>;

    // POPO QR login
    popoQrLoginStart: () => Promise<{
      success: boolean;
      qrUrl?: string;
      taskToken?: string;
      timeoutMs?: number;
      message?: string;
    }>;
    popoQrLoginPoll: (taskToken: string) => Promise<{
      success: boolean;
      appKey?: string;
      appSecret?: string;
      aesKey?: string;
      message: string;
    }>;

    // POPO Multi-Instance
    addPopoInstance: (
      name: string,
    ) => Promise<{
      success: boolean;
      instance?: import('./im').PopoInstanceConfig;
      error?: string;
    }>;
    deletePopoInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setPopoInstanceConfig: (
      instanceId: string,
      config: Record<string, unknown>,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;

    listPairingRequests: (platform: string) => Promise<{
      success: boolean;
      requests: Array<{
        id: string;
        code: string;
        createdAt: string;
        lastSeenAt: string;
        meta?: Record<string, string>;
      }>;
      allowFrom: string[];
      error?: string;
    }>;
    approvePairingCode: (
      platform: string,
      code: string,
    ) => Promise<{ success: boolean; error?: string }>;
    rejectPairingRequest: (
      platform: string,
      code: string,
    ) => Promise<{ success: boolean; error?: string }>;
    nimQrLoginStart: () => Promise<{
      uuid: string;
      qrValue: string;
      expiresIn: number;
      pollInterval: number;
      credentialKind: 'split';
      rawData: Record<string, unknown> | null;
    }>;
    nimQrLoginPoll: (uuid: string) => Promise<{
      status: 'pending' | 'success' | 'failed';
      credentials?: {
        appKey: string;
        account: string;
        token: string;
      };
      errorCode?: string;
      error?: string;
    }>;
    addNimInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: NimInstanceConfig; error?: string }>;
    deleteNimInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setNimInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addQQInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: QQInstanceConfig; error?: string }>;
    deleteQQInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setQQInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addFeishuInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: FeishuInstanceConfig; error?: string }>;
    deleteFeishuInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setFeishuInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addDingTalkInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: DingTalkInstanceConfig; error?: string }>;
    deleteDingTalkInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setDingTalkInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addEmailInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: EmailInstanceConfig; error?: string }>;
    deleteEmailInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setEmailInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addWecomInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: WecomInstanceConfig; error?: string }>;
    deleteWecomInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setWecomInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addTelegramInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: TelegramInstanceConfig; error?: string }>;
    deleteTelegramInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setTelegramInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    addDiscordInstance: (
      name: string,
    ) => Promise<{ success: boolean; instance?: DiscordInstanceConfig; error?: string }>;
    deleteDiscordInstance: (instanceId: string) => Promise<{ success: boolean; error?: string }>;
    setDiscordInstanceConfig: (
      instanceId: string,
      config: any,
      options?: { syncGateway?: boolean; restartGatewayIfRunning?: boolean; markRestartOnSave?: boolean },
    ) => Promise<{ success: boolean; error?: string }>;
    onStatusChange: (callback: (status: IMGatewayStatus) => void) => () => void;
    onMessageReceived: (callback: (message: IMMessage) => void) => () => void;
  };
  scheduledTasks: {
    list: () => Promise<{
      success: boolean;
      ready?: boolean;
      tasks?: import('../../scheduledTask/types').ScheduledTask[];
      error?: string;
    }>;
    get: (id: string) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      error?: string;
    }>;
    create: (input: import('../../scheduledTask/types').ScheduledTaskInput) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      error?: string;
    }>;
    update: (
      id: string,
      input: Partial<import('../../scheduledTask/types').ScheduledTaskInput>,
    ) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      error?: string;
    }>;
    delete: (
      id: string,
      options?: import('../../scheduledTask/types').DeleteScheduledTaskOptions,
    ) => Promise<{ success: boolean; deletedSessionsCount?: number; error?: string }>;
    toggle: (
      id: string,
      enabled: boolean,
    ) => Promise<{
      success: boolean;
      task?: import('../../scheduledTask/types').ScheduledTask;
      warning?: string;
      error?: string;
    }>;
    runManually: (id: string) => Promise<{ success: boolean; error?: string }>;
    resendWeixinReport: (taskId: string, runId: string) => Promise<{ success: boolean; error?: string }>;
    stop: (id: string) => Promise<{ success: boolean; error?: string }>;
    listRuns: (
      taskId: string,
      limit?: number,
      offset?: number,
      filter?: import('../../scheduledTask/types').RunFilter,
    ) => Promise<{
      success: boolean;
      runs?: import('../../scheduledTask/types').ScheduledTaskRun[];
      error?: string;
    }>;
    countRuns: (taskId: string) => Promise<{ success: boolean; count?: number; error?: string }>;
    runFollowUp: (input: import('../../scheduledTask/types').RunFollowUpRequest) =>
      Promise<import('../../scheduledTask/types').RunFollowUpResult | null>;
    runNotices: (readIds?: string[]) => Promise<import('../../scheduledTask/types').RunNotice[]>;
    getStorageSummary: () => Promise<{
      success: boolean;
      summary?: import('../../scheduledTask/types').ScheduledTaskStorageSummary;
      error?: string;
    }>;
    cleanStorage: () => Promise<{
      success: boolean;
      error?: string;
    } & Partial<import('../../scheduledTask/types').ScheduledTaskStorageCleanResult>>;
    getRetentionPolicy: () => Promise<{
      success: boolean;
      settings?: import('../../scheduledTask/types').ScheduledTaskRetentionSettings;
      error?: string;
    }>;
    setRetentionPolicy: (
      policy: import('../../scheduledTask/constants').ScheduledTaskRetentionPolicy,
    ) => Promise<{
      success: boolean;
      settings?: import('../../scheduledTask/types').ScheduledTaskRetentionSettings;
      error?: string;
    }>;
    listAllRuns: (
      limit?: number,
      offset?: number,
      filter?: import('../../scheduledTask/types').RunFilter,
    ) => Promise<{
      success: boolean;
      ready?: boolean;
      runs?: import('../../scheduledTask/types').ScheduledTaskRunWithName[];
      error?: string;
    }>;
    resolveSession: (
      input: string | import('../../scheduledTask/types').ScheduledRunSessionRequest,
    ) => Promise<{
      success: boolean;
      session?: import('./cowork').CoworkSession | null;
      error?: string;
    }>;
    listChannels: () => Promise<{
      success: boolean;
      channels?: import('../../scheduledTask/types').ScheduledTaskChannelOption[];
      error?: string;
    }>;
    listChannelConversations?: (
      channel: string,
      accountId?: string,
      filterAccountId?: string,
    ) => Promise<{
      success: boolean;
      conversations?: import('../../scheduledTask/types').ScheduledTaskConversationOption[];
      error?: string;
    }>;
    onStatusUpdate: (
      callback: (data: import('../../scheduledTask/types').ScheduledTaskStatusEvent) => void,
    ) => () => void;
    onRunUpdate: (
      callback: (data: import('../../scheduledTask/types').ScheduledTaskRunEvent) => void,
    ) => () => void;
    onRefresh: (callback: () => void) => () => void;
  };
  permissions: {
    checkCalendar: () => Promise<{
      success: boolean;
      status?: string;
      error?: string;
      autoRequested?: boolean;
    }>;
    requestCalendar: () => Promise<{
      success: boolean;
      granted?: boolean;
      status?: string;
      error?: string;
    }>;
  };
  feedback: FeedbackBridge;
  subscriptionTrial: SubscriptionTrialBridge;
  accountMenuMore: AccountMenuMoreBridge;
  activity: {
    getSlot: (
      input: ActivityHostGetSlotInput,
    ) => Promise<ActivityResult<ActivitySlotResponse>>;
    getContext: (
      input: ActivityHostGetContextInput,
    ) => Promise<ActivityResult<ActivityContextResponse>>;
    executeAction: (
      input: ActivityHostExecuteActionInput,
    ) => Promise<ActivityResult<ActivityActionResponse>>;
  };
  modelContextWindows: {
    get: (request: import('../../shared/providers/modelContextWindow').ModelContextWindowRequest) => Promise<{ success: boolean; data?: import('../../shared/providers/modelContextWindow').ModelContextWindowState; error?: string }>;
    set: (request: import('../../shared/providers/modelContextWindow').ModelContextWindowRequest, tokens: number | null) => Promise<{ success: boolean; data?: import('../../shared/providers/modelContextWindow').ModelContextWindowState; error?: string }>;
  };
  modelPresets: {
    available: () => Promise<{ success: boolean; data?: AvailableModelPreset[]; error?: string }>;
    getPreferences: () => Promise<{ success: boolean; data?: Record<string, ModelPresetPreference>; error?: string }>;
    setPreference: (agentId: string, presetId: ModelPresetId | null, thinkingLevel?: ModelThinkingLevel) => Promise<{ success: boolean; error?: string }>;
    selectSession: (sessionId: string, presetId: ModelPresetId, thinkingLevel?: ModelThinkingLevel) => Promise<{ success: boolean; data?: CoworkSession; error?: string }>;
  };
  auth: {
    login: (loginUrl?: string) => Promise<AuthLoginResult>;
    getAccessState: () => Promise<import('../../shared/auth/constants').AuthAccessState>;
    cancelLogin: () => Promise<{ success: boolean }>;
    exchange: (
      code: string,
      switchTarget?: AccountSwitchRequest,
    ) => Promise<{
      success: boolean;
      user?: import('../store/slices/authSlice').UserProfile;
      quota?: import('../store/slices/authSlice').UserQuota;
      purchaseOffer?: import('../store/slices/authSlice').LowCreditPurchaseOffer | null;
      enterpriseContext?: EnterpriseAccountContext | null;
      error?: string;
    }>;
    getUser: () => Promise<{
      success: boolean;
      status?: AuthSessionStatus;
      hasCredentials?: boolean;
      cachedUser?: import('../store/slices/authSlice').UserProfile | null;
      user?: import('../store/slices/authSlice').UserProfile;
      quota?: import('../store/slices/authSlice').UserQuota | null;
      purchaseOffer?: import('../store/slices/authSlice').LowCreditPurchaseOffer | null;
      enterpriseContext?: EnterpriseAccountContext | null;
    }>;
    getCachedSnapshot: () => Promise<{
      success: boolean;
      hasCredentials: boolean;
      cachedUser?: import('../store/slices/authSlice').UserProfile | null;
      cachedQuota?: import('../store/slices/authSlice').UserQuota | null;
      cachedModels?: Array<{
        modelId: string;
        presetId?: unknown;
        modelName: string;
        provider: string;
        apiFormat: string;
        runtimeProfile?: import('../../shared/providers/modelRuntimeProfiles').ModelRuntimeProfile;
        supportsImage?: boolean;
        supportsVideo?: boolean;
        supportsThinking?: boolean;
        thinkingConfig?: import('../../shared/providers/modelThinking').ModelThinkingConfig;
        requestCapabilities?: import('../../shared/providers/lobsterAIRequestOptions').LobsterAIRequestCapability[];
        supportsToolCalling?: boolean;
        agenticReady?: boolean;
        contextWindow?: number;
        contextWindowOptions?: number[];
        maxTokens?: number;
        explicitContextCache?: boolean;
        costMultiplier?: number;
        description?: string;
        limitedFree?: boolean;
        limitedFreeActive?: boolean;
        limitedFreeStartAt?: string | null;
        limitedFreeEndAt?: string | null;
        subscriptionPriority?: boolean;
        customTag?: unknown;
        busy?: boolean;
        moreModel?: boolean;
        accessible?: boolean;
        restrictionHint?: string;
      }> | null;
      cachedEnterpriseContext?: EnterpriseAccountContext | null;
    }>;
    getQuota: () => Promise<{
      success: boolean;
      quota?: import('../store/slices/authSlice').UserQuota;
      purchaseOffer?: import('../store/slices/authSlice').LowCreditPurchaseOffer | null;
      enterpriseContext?: EnterpriseAccountContext | null;
    }>;
    logout: () => Promise<{ success: boolean }>;
    refreshToken: () => Promise<{
      success: boolean;
      accessToken?: string;
      outcome?: AuthRefreshOutcome;
    }>;
    getAccessToken: () => Promise<string | null>;
    getModels: () => Promise<{
      success: boolean;
      models?: Array<{
        modelId: string;
        modelName: string;
        provider: string;
        apiFormat: string;
        runtimeProfile?: import('../../shared/providers/modelRuntimeProfiles').ModelRuntimeProfile;
        supportsImage?: boolean;
        supportsVideo?: boolean;
        supportsThinking?: boolean;
        thinkingConfig?: import('../../shared/providers/modelThinking').ModelThinkingConfig;
        requestCapabilities?: import('../../shared/providers/lobsterAIRequestOptions').LobsterAIRequestCapability[];
        supportsToolCalling?: boolean;
        agenticReady?: boolean;
        contextWindow?: number;
        contextWindowOptions?: number[];
        maxTokens?: number;
        explicitContextCache?: boolean;
        costMultiplier?: number;
        description?: string;
        limitedFree?: boolean;
        limitedFreeActive?: boolean;
        limitedFreeStartAt?: string | null;
        limitedFreeEndAt?: string | null;
        subscriptionPriority?: boolean;
        customTag?: unknown;
        busy?: boolean;
        moreModel?: boolean;
        accessible?: boolean;
        restrictionHint?: string;
      }>;
    }>;
    getPricingCatalog: () => Promise<{
      success: boolean;
      textModels?: Array<{
        modelId: string;
        modelName: string;
        provider?: string;
        providerLabel?: string;
        description?: string;
        supportsImage?: boolean;
        supportsThinking?: boolean;
        thinkingConfig?: import('../../shared/providers/modelThinking').ModelThinkingConfig;
        contextWindow?: number | null;
        costMultiplier?: number;
        moreModel?: boolean;
        busy?: boolean;
      }>;
      imageModels?: Array<{
        modelId: string;
        modelName: string;
        provider?: string;
        providerLabel?: string;
        mediaType?: string;
        description?: string;
        capabilities?: string | null;
        billingUnit?: string;
        unitLabel?: string;
        unitCredits?: number;
        unitPriceYuan?: number;
        pricingDescription?: string | null;
      }>;
      videoModels?: Array<{
        modelId: string;
        modelName: string;
        provider?: string;
        providerLabel?: string;
        mediaType?: string;
        description?: string;
        capabilities?: string | null;
        billingUnit?: string;
        unitLabel?: string;
        unitCredits?: number;
        unitPriceYuan?: number;
        pricingDescription?: string | null;
      }>;
      error?: string;
    }>;
    getProfileSummary: () => Promise<{ success: boolean; data?: ProfileSummaryData }>;
    claimCreditsFinalReward: (campaignCode: string) => Promise<{ success: boolean; data?: CreditsFinalRewardClaimData; error?: string }>;
    getActiveClientBanner: () => Promise<{ success: boolean; data?: ClientBannerData | null }>;
    getActiveClientBanners: () => Promise<{ success: boolean; data?: ClientBannerData[] }>;
    getClientBannerSnapshot: (placement?: string) => Promise<{
      success: boolean;
      data?: ClientBannerSnapshotData;
    }>;
    getPendingCallback: () => Promise<string | null>;
    onCallback: (callback: (data: { code: string }) => void) => () => void;
    onQuotaChanged: (callback: () => void) => () => void;
    onCreditsActivity: (callback: () => void) => () => void;
    onSessionChanged: (callback: (event: AuthSessionChangedEvent) => void) => () => void;
    onLifecycleEvent: (callback: (event: AuthLifecycleEvent) => void) => () => void;
    onAccessStateChanged: (
      callback: (state: import('../../shared/auth/constants').AuthAccessState) => void,
    ) => () => void;
  };
  imageCreation: {
    getCatalog: () => Promise<ImageCreationCatalog>;
    getReference: (exampleId: string) => Promise<ImageExampleReference>;
  };
  pptCreation: {
    library: import('../../shared/pptCreation/library').TemplateBridge;
    getCoverTemplate: (request: PptCoverRequest) => Promise<{ imageBase64: string }>;
    exportCover: (request: PptCoverExportRequest) => Promise<PptPreparedFile>;
    getCatalog: () => Promise<PptCatalog>;
    getAsset: (request: PptAssetRequest) => Promise<PptPreparedFile>;
  };
  media: {
    getPreferences: (owner: string) => Promise<MediaPreferenceResult>;
    setPreference: (owner: string, type: MediaType, preference: MediaPreference) => Promise<MediaPreferenceResult>;
    getModels: (type: 'image' | 'video') => Promise<{ success: boolean; models?: Array<{ modelId: string; displayName: string; provider: string; mediaType: string; generationTimeout: number; pricing: Record<string, unknown> }>; error?: string }>;
    getTaskStatus: (taskId: number, type: 'image' | 'video') => Promise<{ success: boolean; task?: Record<string, unknown>; error?: string }>;
  };
  enterprise: {
    getConfig: () => Promise<{
      success: boolean;
      config: {
        ui?: Record<string, 'hide' | 'disable' | 'readonly'>;
        disableUpdate?: boolean;
        version: string;
        name: string;
      } | null;
      error?: string;
    }>;
  };
  enterpriseAccount: {
    getContext: () => Promise<EnterpriseAccountContextResult>;
    getSwitchSessions: () => Promise<AccountSwitchSession[] | null>;
    prepareSwitch: (enterpriseId: number | null) => Promise<AccountSwitchTicket>;
    getIdentities: () => Promise<EnterpriseAccountIdentitiesResult>;
    requestQuotaIncrease: (
      enterpriseId: number,
      requestType: EnterpriseQuotaRequestType,
    ) => Promise<EnterpriseQuotaRequestResult>;
    onContextInvalidated: (callback: () => void) => () => void;
  };
  networkStatus: {
    send: (status: import('../../shared/network/constants').NetworkStatus) => void;
  };
  qwen: Record<string, never>;
  feishu: {
    install: {
      qrcode: (isLark: boolean) => Promise<{
        url: string;
        deviceCode: string;
        interval: number;
        expireIn: number;
      }>;
      poll: (deviceCode: string) => Promise<{
        done: boolean;
        appId?: string;
        appSecret?: string;
        domain?: string;
        error?: string;
      }>;
      verify: (
        appId: string,
        appSecret: string,
      ) => Promise<{
        success: boolean;
        error?: string;
      }>;
    };
  };
  dingtalk: {
    install: {
      qrcode: () => Promise<{
        url: string;
        deviceCode: string;
        interval: number;
        expireIn: number;
      }>;
      poll: (deviceCode: string) => Promise<{
        done: boolean;
        clientId?: string;
        clientSecret?: string;
        error?: string;
      }>;
      verify: (
        clientId: string,
        clientSecret: string,
      ) => Promise<{
        success: boolean;
        error?: string;
      }>;
    };
  };
  githubCopilot: {
    requestDeviceCode: () => Promise<{
      userCode: string;
      verificationUri: string;
      deviceCode: string;
      interval: number;
      expiresIn: number;
    }>;
    pollForToken: (
      deviceCode: string,
      interval: number,
      expiresIn: number,
    ) => Promise<{
      success: boolean;
      token?: string;
      githubUser?: string;
      baseUrl?: string;
      error?: string;
    }>;
    cancelPolling: () => Promise<void>;
    signOut: () => Promise<void>;
    refreshToken: () => Promise<{
      success: boolean;
      token?: string;
      baseUrl?: string;
      error?: string;
    }>;
    onTokenUpdated: (callback: (data: { token: string; baseUrl: string }) => void) => () => void;
  };
  openaiCodexOAuth: {
    start: () => Promise<
      | { success: true; email: string | null; accountId: string | null; expiresAt: number }
      | { success: false; error: string }
    >;
    cancel: () => Promise<void>;
    logout: () => Promise<void>;
    status: () => Promise<
      | { loggedIn: true; email: string | null; accountId: string | null; expiresAt: number }
      | { loggedIn: false }
    >;
  };
  xaiOAuth: {
    start: () => Promise<
      | { success: true; email: string | null; flow: 'browser' | 'device-code' }
      | { success: false; error: string }
    >;
    cancel: () => Promise<void>;
    logout: () => Promise<void>;
    status: () => Promise<{
      loggedIn: boolean;
      email?: string;
      displayName?: string;
      expiresAt?: number;
    }>;
    onDeviceCode: (
      callback: (info: {
        userCode: string;
        verificationUri: string;
        verificationUriComplete?: string;
        expiresInMs: number;
      }) => void,
    ) => () => void;
  };
  terminal: import('../../shared/terminal/constants').TerminalBridge;
  dshHost: {
    nativeChat: boolean;
    selectDesktopSession: (key: string, localId: string) => void;
    leaveDesktopSession: (key: string) => void;
    cast?: import('../../shared/computerUse/constants').NativeCastApi;
    workbench: import('../../shared/dshEngine/workbench').WorkbenchApi;
    getSessionRecovery: (sessionId: string) => Promise<import('../../shared/dshEngine/hostConstants').DshSessionRecovery | null>;
    onConnectionChanged: (listener: () => void) => () => void;
    getStatus: () => Promise<{
      phase: string;
      origin: string | null;
      authenticatedWebUrl: string | null;
      pid: number | null;
      runtimeVersion: string | null;
      profileDir: string;
      dshHomeDir: string;
      cliShimPath: string | null;
      lastError: string | null;
      startedAt: number | null;
      restartCount: number;
    } | null>;
    restart: () => Promise<{ ok: boolean; error?: string }>;
    getWebUrl: () => Promise<{ ok: boolean; url?: string | null; error?: string }>;
    openEcosystemView: () => Promise<{ ok: boolean; error?: string }>;
    closeEcosystemView: () => Promise<{ ok: boolean }>;
    pluginRecovery: (action: import('../../shared/dshEngine/pluginRecovery').RecoveryAction) =>
      Promise<import('../../shared/dshEngine/pluginRecovery').PluginRecoveryStatus>;
    computerUse: (enabled?: boolean) => Promise<import('../../shared/computerUse/constants').BuiltinComputerUse | null>;
    listDesktopPlugins: () => Promise<import('../../shared/dshEngine/desktopPlugins').DesktopPluginList>;
    listPlugins: (options?: { extensionsOnly?: boolean }) => Promise<{
      ok: boolean;
      profileDir?: string;
      cliShimPath?: string | null;
      hmrAvailable?: boolean;
      plugins: Array<DshHostPluginEntry>;
    }>;
    listPluginModels: (options?: { forceRefresh?: boolean }) => Promise<{
      ok: boolean;
      groups: Array<{
        providerId: string;
        providerName: string;
        models: Array<{
          id: string;
          name: string;
          providerId: string;
          providerName: string;
          description?: string;
          badge?: string;
          reasoningEfforts?: Array<{ id: string; name?: string; description?: string }>;
          defaultReasoningEffort?: string;
        }>;
      }>;
      models: Array<{
        id: string;
        name: string;
        providerId: string;
        providerName: string;
        description?: string;
        badge?: string;
        reasoningEfforts?: Array<{ id: string; name?: string; description?: string }>;
        defaultReasoningEffort?: string;
      }>;
      failures: Array<{ providerId: string; providerName: string; message: string }>;
      fetchedAt: number;
      error?: string;
    }>;
    listAgentPresets: () => Promise<{
      ok: boolean;
      presets: Array<{
        id: string;
        name?: string;
        description?: string;
        order?: number;
        broken?: string;
        isDefault: boolean;
      }>;
      usablePresets: Array<{
        id: string;
        name?: string;
        description?: string;
        order?: number;
        broken?: string;
        isDefault: boolean;
      }>;
      hasThirdPartyPresets: boolean;
      defaultPresetId: string;
      error?: string;
    }>;
    listPluginSkills: (options?: { cwd?: string }) => Promise<{
      ok: boolean;
      skills: Array<{
        name: string;
        description: string;
        provider: string;
        source?: string;
        path?: string;
        modelInvocable: boolean;
        userInvocable: boolean;
      }>;
      error?: string;
    }>;
    inspectPlugin: (
      request: string | { spec: string; registry?: string | null },
    ) => Promise<DshHostPluginInspectResult>;
    installPlugin: (
      request: string | {
        spec: string;
        registry?: string | null;
        approvedBuilds?: string[];
        desktopPluginName?: string;
        enabled?: boolean;
        requestId?: string;
      },
    ) => Promise<DshHostPluginMutationResult>;
    cancelPluginInstall: (requestId: string) => Promise<{
      ok: boolean;
      status?: 'cancelled' | 'too-late' | 'not-running';
      error?: string;
    }>;
    onPluginInstallState: (listener: (progress: DshHostPluginInstallProgress) => void) => () => void;
    onPluginInstallLog: (listener: (chunk: DshHostPluginInstallLogChunk) => void) => () => void;
    removePlugin: (packageName: string) => Promise<DshHostPluginMutationResult>;
    setPluginEnabled: (packageName: string, enabled: boolean) => Promise<DshHostPluginMutationResult>;
    checkPluginVersions: (
      request: string | { name: string; registry?: string | null },
    ) => Promise<DshHostPluginCheckVersionsResult>;
    updatePlugin: (request: {
      name: string;
      version: string;
      registry?: string | null;
      spec?: string;
      requestId?: string;
    }) => Promise<DshHostPluginUpdateOutcome>;
    onPluginUpdateState: (listener: (progress: DshHostPluginUpdateProgress) => void) => () => void;
    onPluginsChanged: (listener: (change: { reason?: string }) => void) => () => void;
    listSessionExtensions: (options?: { discoverSidebarTabs?: boolean }) => Promise<{
      ok: boolean;
      catalog: import('../../shared/dshEngine/sessionExtensions').SessionExtensionCatalogSnapshot;
    }>;
    onSessionExtensionsChanged: (
      listener: (catalog: import('../../shared/dshEngine/sessionExtensions').SessionExtensionCatalogSnapshot) => void,
    ) => () => void;
    getPluginRegistries: () => Promise<{
      ok: boolean;
      registry?: string | null;
      fallbackRegistries?: string[];
      resolved?: string | null;
      fastest?: string | null;
      error?: string;
    }>;
    pickLocalPluginDir: () => Promise<{
      ok: boolean;
      canceled?: boolean;
      path?: string | null;
    }>;
    openProfileDir: () => Promise<{ ok: boolean; profileDir?: string }>;
    copyCliShimCommand: () => Promise<{ ok: boolean; cliShimPath?: string; error?: string }>;
    getPermissionPreset: (sessionId?: string) => Promise<{
      ok: boolean;
      preset: 'read-only' | 'workspace-write' | 'danger-full-access';
      defaultPreset: 'read-only' | 'workspace-write' | 'danger-full-access';
    }>;
    setPermissionPreset: (
      preset: 'read-only' | 'workspace-write' | 'danger-full-access',
      sessionId?: string,
    ) => Promise<{
      ok: boolean;
      preset?: 'read-only' | 'workspace-write' | 'danger-full-access';
      defaultPreset?: 'read-only' | 'workspace-write' | 'danger-full-access';
      error?: string;
    }>;
  };
  migrationV2: {
    getReport: () => Promise<import('../../shared/migration/constants').MigrationV2Report | null>;
    dismissReport: () => Promise<{ ok: boolean }>;
    openBackupDir: () => Promise<{ ok: boolean; backupDir?: string }>;
  };
}

interface DshHostPluginLocalizedText {
  en?: string;
  zh?: string;
}

interface DshHostPluginIncompatibleInfo {
  name: string;
  version: string;
  runtimeVersion: string;
  requirements: Record<string, string>;
}

interface DshHostPluginEntry {
  name: string;
  specifier: string;
  managed: boolean;
  enabled: boolean;
  version?: string;
  title?: DshHostPluginLocalizedText;
  description?: DshHostPluginLocalizedText;
  icon?: string;
  official?: boolean;
  availability?: 'installation' | 'profile' | 'missing';
  update?: 'registry' | 'git';
  source?: string;
  removable?: boolean;
  surface?: 'native' | 'hybrid' | 'web-only';
  isThemePlugin?: boolean;
  panelId?: string;
  panelKind?: 'main' | 'settings-section' | 'plugins-tab';
  panelLabel?: DshHostPluginLocalizedText;
  errorCode?: string;
  errorMessage?: string;
  rowCount?: number;
  activeRowCount?: number;
  health?: import('../../shared/dshEngine/hostConstants').DshPluginHealth;
}

interface DshHostPluginInspectResult {
  ok: boolean;
  status?: 'accepted' | 'refused';
  kind?: 'registry' | 'path' | 'git' | 'tarball';
  name?: string;
  version?: string;
  description?: string;
  bundle?: boolean | null;
  registry?: string | null;
  host?: string;
  problem?: string;
  reason?: string;
  registries?: Array<string | null>;
  surface?: 'native' | 'hybrid' | 'web-only';
  isThemePlugin?: boolean;
  heuristicOnly?: boolean;
  error?: string;
}

interface DshHostPluginMutationResult {
  ok: boolean;
  application?: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled';
  restartRequired?: boolean;
  restartReason?: string;
  stage?: 'install' | 'enable' | 'remove';
  changed?: boolean;
  enabled?: boolean;
  bundle?: string;
  version?: string;
  errorCode?: string;
  failureKind?: string;
  failedAt?: 'registry' | 'spec-host';
  error?: string;
  pendingBuilds?: string[];
  approvedBuilds?: string[];
  registries?: Array<string | null>;
  incompatible?: DshHostPluginIncompatibleInfo[];
  exitCode?: number | null;
  output?: string;
  logPath?: string;
  stdout?: string;
  stderr?: string;
  plugins?: Array<DshHostPluginEntry>;
}

interface DshHostPluginInstallAttempt {
  registry: string | null;
  index: number;
  total: number;
}

interface DshHostPluginInstallProgress {
  requestId: string;
  phase: 'installing' | 'cancelling' | 'applying';
  attempt?: DshHostPluginInstallAttempt;
}

interface DshHostPluginInstallLogChunk {
  requestId?: string;
  jobId: string;
  argv: string[];
  cwd: string;
  stream: 'stdout' | 'stderr';
  text: string;
  exitCode?: number | null;
}

interface DshHostPluginRegistryAttempt {
  registry: string | null;
  problem?: 'not-found' | 'network' | 'unknown';
  reason?: string;
}

interface DshHostPluginVersionInfo {
  version: string;
  publishedAt?: string;
  tags: string[];
  prerelease: boolean;
  deprecated?: string;
  bundle: boolean;
  incompatible?: DshHostPluginIncompatibleInfo;
}

type DshHostPluginVersionList =
  | {
    status: 'listed';
    installed: string;
    registry: string | null;
    attempts: DshHostPluginRegistryAttempt[];
    versions: DshHostPluginVersionInfo[];
    omitted: number;
  }
  | {
    status: 'refused';
    problem: 'not-updatable' | 'not-found' | 'network' | 'unknown';
    reason: string;
    attempts: DshHostPluginRegistryAttempt[];
  };

interface DshHostPluginCheckVersionsResult {
  ok: boolean;
  checkedAt?: number;
  list?: DshHostPluginVersionList;
  error?: string;
}

interface DshHostPluginUpdateProgress {
  requestId: string;
  step: 'checking' | 'removing' | 'installing' | 'restoring';
}

interface DshHostPluginUpdateOutcome {
  ok: boolean;
  outcome:
    | 'applied'
    | 'restart-required'
    | 'check-refused'
    | 'remove-failed'
    | 'install-failed-kept'
    | 'install-failed-restored'
    | 'install-failed-broken'
    | 'transport-lost';
  from: string;
  to: string;
  step?: 'check' | 'remove' | 'install';
  application?: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled';
  restartRequired?: boolean;
  restartReason?: string;
  errorCode?: string;
  failureKind?: string;
  failedAt?: 'registry' | 'spec-host';
  error?: string;
  pendingBuilds?: string[];
  incompatible?: DshHostPluginIncompatibleInfo[];
  output?: string;
  logPath?: string;
  restored?: boolean;
  restoreApplication?: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled';
  restoreError?: string;
  plugins?: Array<DshHostPluginEntry>;
}

// IM Gateway types
interface EmailInstanceConfig {
  instanceId: string;
  instanceName: string;
  enabled: boolean;
  transport: 'imap' | 'ws';
  email: string;
  password?: string;
  apiKey?: string;
  agentId: string;
  imapHost?: string;
  imapPort?: number;
  smtpHost?: string;
  smtpPort?: number;
  allowFrom?: string[];
  replyMode?: 'immediate' | 'accumulated' | 'complete';
  replyTo?: 'sender' | 'all';
  a2aEnabled?: boolean;
  a2aAgentDomains?: string[];
  a2aMaxPingPongTurns?: number;
}

interface EmailMultiInstanceConfig {
  instances: EmailInstanceConfig[];
}

interface EmailInstanceStatus {
  instanceId: string;
  instanceName: string;
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  email: string | null;
  transport: 'imap' | 'ws' | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface EmailMultiInstanceStatus {
  instances: EmailInstanceStatus[];
}

interface IMGatewayConfig {
  dingtalk: DingTalkMultiInstanceConfig;
  feishu: FeishuMultiInstanceConfig;
  telegram: TelegramMultiInstanceConfig;
  qq: QQMultiInstanceConfig;
  discord: DiscordMultiInstanceConfig;
  nim: NimMultiInstanceConfig;
  'netease-bee': NeteaseBeeChanConfig;
  wecom: WecomMultiInstanceConfig;
  popo: PopoMultiInstanceConfig;
  weixin: WeixinOpenClawConfig;
  email: EmailMultiInstanceConfig;
  settings: IMSettings;
}

interface DingTalkOpenClawConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist';
  sessionTimeout: number;
  separateSessionByConversation: boolean;
  groupSessionScope: 'group' | 'group_sender';
  sharedMemoryAcrossConversations: boolean;
  gatewayBaseUrl: string;
  debug: boolean;
}

interface DingTalkInstanceConfig extends DingTalkOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface DingTalkInstanceStatus extends DingTalkGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface DingTalkMultiInstanceConfig {
  instances: DingTalkInstanceConfig[];
}

interface DingTalkMultiInstanceStatus {
  instances: DingTalkInstanceStatus[];
}

interface FeishuOpenClawGroupConfig {
  requireMention?: boolean;
  allowFrom?: string[];
  systemPrompt?: string;
}

interface FeishuOpenClawFooterConfig {
  status?: boolean;
  elapsed?: boolean;
}

interface FeishuOpenClawBlockStreamingCoalesceConfig {
  minChars?: number;
  maxChars?: number;
  idleMs?: number;
}

interface FeishuOpenClawConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  domain: 'feishu' | 'lark' | string;
  dmPolicy: 'pairing' | 'allowlist' | 'open' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'allowlist' | 'open' | 'disabled';
  groupAllowFrom: string[];
  groups: Record<string, FeishuOpenClawGroupConfig>;
  historyLimit: number;
  streaming: boolean;
  replyMode: 'auto' | 'static' | 'streaming';
  blockStreaming: boolean;
  footer: FeishuOpenClawFooterConfig;
  blockStreamingCoalesce?: FeishuOpenClawBlockStreamingCoalesceConfig;
  mediaMaxMb: number;
  debug: boolean;
}

interface FeishuInstanceConfig extends FeishuOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface FeishuInstanceStatus extends FeishuGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface FeishuMultiInstanceConfig {
  instances: FeishuInstanceConfig[];
}

interface FeishuMultiInstanceStatus {
  instances: FeishuInstanceStatus[];
}

interface TelegramOpenClawGroupConfig {
  requireMention?: boolean;
  allowFrom?: string[];
  systemPrompt?: string;
}

interface TelegramOpenClawConfig {
  enabled: boolean;
  botToken: string;
  dmPolicy: 'pairing' | 'allowlist' | 'open' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'allowlist' | 'open' | 'disabled';
  groupAllowFrom: string[];
  groups: Record<string, TelegramOpenClawGroupConfig>;
  historyLimit: number;
  replyToMode: 'off' | 'first' | 'all';
  linkPreview: boolean;
  streaming: 'off' | 'partial' | 'block' | 'progress';
  mediaMaxMb: number;
  proxy: string;
  webhookUrl: string;
  webhookSecret: string;
  debug: boolean;
}

interface TelegramInstanceConfig extends TelegramOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface TelegramInstanceStatus extends TelegramGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface TelegramMultiInstanceConfig {
  instances: TelegramInstanceConfig[];
}

interface TelegramMultiInstanceStatus {
  instances: TelegramInstanceStatus[];
}

interface DiscordOpenClawGuildConfig {
  requireMention?: boolean;
  allowFrom?: string[];
  systemPrompt?: string;
}

interface DiscordOpenClawConfig {
  enabled: boolean;
  botToken: string;
  dmPolicy: 'pairing' | 'allowlist' | 'open' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'allowlist' | 'open' | 'disabled';
  groupAllowFrom: string[];
  guilds: Record<string, DiscordOpenClawGuildConfig>;
  historyLimit: number;
  streaming: 'off' | 'partial' | 'block' | 'progress';
  mediaMaxMb: number;
  proxy: string;
  debug: boolean;
}

interface NimP2pConfig {
  policy: 'open' | 'allowlist' | 'disabled';
  allowFrom?: (string | number)[];
}

interface NimTeamConfig {
  policy: 'open' | 'allowlist' | 'disabled';
  allowFrom?: (string | number)[];
}

interface NimQChatConfig {
  policy: 'open' | 'allowlist' | 'disabled';
  allowFrom?: (string | number)[];
}

interface NimAdvancedConfig {
  mediaMaxMb?: number;
  textChunkLimit?: number;
  debug?: boolean;
  legacyLogin?: boolean;
  weblbsUrl?: string;
  link_web?: string;
  nos_uploader?: string;
  nos_downloader_v2?: string;
  nosSsl?: boolean;
  nos_accelerate?: string;
  nos_accelerate_host?: string;
}

interface NimOpenClawConfig {
  enabled: boolean;
  nimToken?: string;
  appKey: string;
  account: string;
  token: string;
  antispamEnabled?: boolean;
  p2p?: NimP2pConfig;
  team?: NimTeamConfig;
  qchat?: NimQChatConfig;
  advanced?: NimAdvancedConfig;
}

interface NimInstanceConfig extends NimOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface NimMultiInstanceConfig {
  instances: NimInstanceConfig[];
}

interface NeteaseBeeChanConfig {
  enabled: boolean;
  clientId: string;
  secret: string;
  debug?: boolean;
}

interface QQConfig {
  enabled: boolean;
  appId: string;
  appSecret: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  historyLimit: number;
  markdownSupport: boolean;
  imageServerBaseUrl: string;
  debug: boolean;
}

interface QQInstanceConfig extends QQConfig {
  instanceId: string;
  instanceName: string;
}

interface QQMultiInstanceConfig {
  instances: QQInstanceConfig[];
}

interface QQInstanceStatus extends QQGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface QQMultiInstanceStatus {
  instances: QQInstanceStatus[];
}

interface WecomConfig {
  enabled: boolean;
  botId: string;
  secret: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  sendThinkingMessage: boolean;
  debug: boolean;
}

interface WecomInstanceConfig extends WecomConfig {
  instanceId: string;
  instanceName: string;
}

interface WecomMultiInstanceConfig {
  instances: WecomInstanceConfig[];
}

interface WecomInstanceStatus extends WecomGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface WecomMultiInstanceStatus {
  instances: WecomInstanceStatus[];
}

interface PopoOpenClawConfig {
  enabled: boolean;
  connectionMode: 'websocket' | 'webhook';
  appKey: string;
  appSecret: string;
  token: string;
  aesKey: string;
  webhookBaseUrl: string;
  webhookPath: string;
  webhookPort: number;
  dmPolicy: 'open' | 'pairing' | 'allowlist' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  textChunkLimit: number;
  richTextChunkLimit: number;
  debug: boolean;
}

interface PopoInstanceConfig extends PopoOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface PopoInstanceStatus extends PopoGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface PopoMultiInstanceConfig {
  instances: PopoInstanceConfig[];
}

interface PopoMultiInstanceStatus {
  instances: PopoInstanceStatus[];
}

interface WeixinOpenClawConfig {
  enabled: boolean;
  accountId: string;
  botToken?: string;
  baseUrl?: string;
  userId?: string;
  dmPolicy: 'open' | 'pairing' | 'allowlist' | 'disabled';
  allowFrom: string[];
  groupPolicy: 'open' | 'allowlist' | 'disabled';
  groupAllowFrom: string[];
  debug: boolean;
}

interface IMSettings {
  /** Per-platform agent binding. Key = platform name, value = agent ID. Absent or 'main' = default. */
  platformAgentBindings?: Record<string, string>;
  /** Slash command authorization policy for IM chats (defaults to allowing all admitted senders). */
  commandPolicy?: ImCommandPolicyConfig;
}

interface IMGatewayStatus {
  dingtalk: DingTalkMultiInstanceStatus;
  feishu: FeishuMultiInstanceStatus;
  qq: QQMultiInstanceStatus;
  telegram: TelegramMultiInstanceStatus;
  discord: DiscordMultiInstanceStatus;
  nim: NimMultiInstanceStatus;
  'netease-bee': NeteaseBeeChanGatewayStatus;
  wecom: WecomMultiInstanceStatus;
  popo: PopoMultiInstanceStatus;
  weixin: WeixinGatewayStatus;
  email: EmailMultiInstanceStatus;
}

interface NimInstanceStatus extends NimGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface NimMultiInstanceStatus {
  instances: NimInstanceStatus[];
}

type IMConnectivityVerdict = 'pass' | 'warn' | 'fail';

type IMConnectivityCheckLevel = 'pass' | 'info' | 'warn' | 'fail';

type IMConnectivityCheckCode =
  | 'missing_credentials'
  | 'auth_check'
  | 'gateway_running'
  | 'inbound_activity'
  | 'outbound_activity'
  | 'platform_last_error'
  | 'feishu_group_requires_mention'
  | 'feishu_event_subscription_required'
  | 'discord_group_requires_mention'
  | 'telegram_privacy_mode_hint'
  | 'dingtalk_bot_membership_hint'
  | 'nim_p2p_only_hint'
  | 'qq_guild_mention_hint';

interface IMConnectivityCheck {
  code: IMConnectivityCheckCode;
  level: IMConnectivityCheckLevel;
  message: string;
  suggestion?: string;
}

interface IMConnectivityTestResult {
  platform: Platform;
  testedAt: number;
  verdict: IMConnectivityVerdict;
  checks: IMConnectivityCheck[];
}

interface DingTalkGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface FeishuGatewayStatus {
  connected: boolean;
  startedAt: string | null;
  botOpenId: string | null;
  error: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface TelegramGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botUsername: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface DiscordGatewayStatus {
  connected: boolean;
  starting: boolean;
  startedAt: number | null;
  lastError: string | null;
  botUsername: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface DiscordInstanceConfig extends DiscordOpenClawConfig {
  instanceId: string;
  instanceName: string;
}

interface DiscordInstanceStatus extends DiscordGatewayStatus {
  instanceId: string;
  instanceName: string;
}

interface DiscordMultiInstanceConfig {
  instances: DiscordInstanceConfig[];
}

interface DiscordMultiInstanceStatus {
  instances: DiscordInstanceStatus[];
}

interface NimGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botAccount: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface NeteaseBeeChanGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botAccount: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface QQGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface WecomGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  botId: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface PopoGatewayStatus {
  connected: boolean;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface WeixinGatewayStatus {
  connected: boolean;
  accountId: string | null;
  startedAt: number | null;
  lastError: string | null;
  lastInboundAt: number | null;
  lastOutboundAt: number | null;
}

interface IMMessage {
  platform: Platform;
  messageId: string;
  conversationId: string;
  senderId: string;
  senderName?: string;
  content: string;
  chatType: 'direct' | 'group';
  timestamp: number;
}

declare global {
  interface Window {
    wordPanelGuest?: WordPanelGuest;
    artifactSurfaceGuest?: import('../../shared/dshEngine/artifactSurface').ArtifactSurfaceGuestBridge;
  }
  interface Window {
    electron: IElectronAPI;
  }
}

export {};
