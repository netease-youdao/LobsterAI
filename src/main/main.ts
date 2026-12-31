import crypto from 'crypto';
import {
  app,
  BrowserWindow,
  clipboard,
  type ContextMenuParams,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  type WebContents,
} from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

import { CoworkSystemMessageKind } from '../common/coworkSystemMessages';
import { buildGoalSettingMessageMetadata } from '../common/goalCommandDisplay';
import type { OpenClawSessionPatch } from '../common/openclawSession';
import type { GenerateSessionTitleRequest } from '../common/sessionTitle';
import { buildSessionTitleFromInput } from '../common/sessionTitle';
import {
  AgentId,
  AgentIpcChannel,
  AgentModelSelectionMode,
  AgentSource,
} from '../shared/agent/constants';
import { explicitAgentModelSelection } from '../shared/agent/modelSelection';
import {
  LogReporterAction,
  LogReporterStoreKey,
} from '../shared/analytics/constants';
import { UsageAnalytics, type UsageContext, UsageStage } from '../shared/analytics/usage';
import {
  AppIpcChannel,
  type OpenSettingsRequest,
  OpenSettingsTab,
  WindowIpcChannel,
} from '../shared/app/constants';
import { AppSettingsAutoLaunchErrorCode, AppSettingsIpc } from '../shared/appSettings/constants';
import { type AppUpdateActiveWorkloads, AppUpdateIpc } from '../shared/appUpdate/constants';
import { ArtifactBrowserPartition, ArtifactPreviewIpc, ArtifactPreviewProtocol } from '../shared/artifactPreview/constants';
import { ReviewIpc, ReviewScope, type ReviewScopeRequest } from '../shared/artifactPreview/reviewScopes';
import type { ReviewSourceRequest } from '../shared/artifactPreview/reviewSource';
import type { ArtifactFileAccess } from '../shared/artifactPreview/types';
import { buildWorkspaceChangesArtifact } from '../shared/artifactPreview/workspaceChanges';
import type { AsrRealtimeSessionRequest, AsrRealtimeSessionResult } from '../shared/asr/constants';
import {
  ATTACHMENT_DRAFT_DIR_NAME,
  extractStageIdFromPath,
} from '../shared/attachments/constants';
import type { CoworkStagedAttachmentInput } from '../shared/attachments/types';
import {
  AuthAccessPolicy,
  type AuthAccessState,
  AuthGateReason,
  AuthIpcChannel,
  type AuthLifecycleEvent,
  AuthLifecycleEventType,
  AuthLoginFailureReason,
  AuthRefreshFailureKind,
  AuthRefreshOutcome,
  AuthRefreshReason,
  type AuthSessionChangedEvent,
  AuthSessionChangeReason,
  AuthSessionStatus,
} from '../shared/auth/constants';
import {
  type AgentBrowserCredentialSavePromptRequest,
  AgentBrowserHostMenuAction,
  type AgentBrowserHostMenuRequest,
  type AgentBrowserHostMenuResponse,
  type AgentBrowserHostNavigateRequest,
  type AgentBrowserHostPageRequest,
  type AgentBrowserHostRequest,
  type AgentBrowserHostResponse,
  type AgentBrowserHostSetViewRequest,
  type AgentBrowserHostState,
  type AgentBrowserHostZoomRequest,
  AgentBrowserPartition,
  AgentBrowserZoom,
  BrowserDisplayMode,
  BrowserIpc,
  type BrowserWebAccessConfig,
  normalizeBrowserHostnamePolicyList,
  normalizeBrowserWebAccessConfig,
} from '../shared/browserWebAccess/constants';
import type { BrowserPasskeyRequest } from '../shared/browserWebAccess/passkeys';
import { normalizeClientBannerPlacement } from '../shared/clientBanner/constants';
import { ClipboardIpc } from '../shared/clipboard/constants';
import { NATIVE_CHAT_ARGUMENT } from '../shared/computerUse/constants';
import { CleanupCapabilityKind } from '../shared/contextCleanup/constants';
import type { ApprovalState } from '../shared/cowork/approval';
import {
  type CoworkBrowserAnnotationMessageBatch,
  normalizeBrowserAnnotationBatches,
} from '../shared/cowork/browserAnnotations';
import {
  COWORK_BTW_EVENT_QUESTION_MAX_CHARS,
  COWORK_BTW_IDENTIFIER_MAX_CHARS,
  COWORK_BTW_RESULT_MAX_CHARS,
  type CoworkBtwAbortRequest,
  type CoworkBtwAbortResponse,
  type CoworkBtwEntry,
  type CoworkBtwSubmitRequest,
  type CoworkBtwSubmitResponse,
  normalizeCoworkBtwQuestion,
} from '../shared/cowork/btw';
import {
  COWORK_MESSAGE_PAGE_SIZE,
  COWORK_SEARCH_MESSAGE_PAGE_MAX_SIZE,
  COWORK_SEARCH_MESSAGE_PAGE_SIZE,
  COWORK_SESSION_PAGE_SIZE,
  COWORK_TEMP_ATTACHMENTS_DIR_NAME,
  COWORK_TEMP_DIR_NAME,
  CoworkContextUsageFailureReason,
  CoworkContextUsageSource,
  CoworkForkMode,
  CoworkIpcChannel,
  CoworkOnboardingMessageKind,
  CoworkSessionErrorCode,
  desktopRequestId,
  SESSION_AGNOSTIC_PERMISSION_SESSION_ID,
} from '../shared/cowork/constants';
import { isEmbeddingProvider } from '../shared/cowork/embedding';
import {
  buildCoworkImageAttachmentPreviews,
  type CoworkImageAttachmentPreview,
  formatCoworkImageAttachmentLimit,
  validateCoworkImageAttachmentSize,
} from '../shared/cowork/imageAttachments';
import type { CoworkLocalInput } from '../shared/cowork/inputAttachments';
import type { CoworkMessageEditRequest } from '../shared/cowork/messageEdit';
import { OpenClawQuestion } from '../shared/cowork/openclawQuestion';
import {
  containsPlanModePrompt,
  CoworkCollaborationMode,
  effectivePlanModeActive,
  parsePlanSlashCommand,
  PlanSlashCommandKind,
} from '../shared/cowork/planMode';
import type { CoworkSearchMessageCursor } from '../shared/cowork/search';
import {
  type CoworkSelectedTextSnippet,
  normalizeCoworkSelectedTextSnippets,
} from '../shared/cowork/selectedText';
import type { CoworkSessionFilterQuery, CoworkSessionListOptions } from '../shared/cowork/sessionFilter';
import {
  CoworkSteerRejectReason,
  type CoworkSteerRequest,
  CoworkSteerStatus,
} from '../shared/cowork/steer';
import { stripNullChars } from '../shared/cowork/text';
import type { DataMigrationLastRestoreResult } from '../shared/dataMigration/constants';
import { DECISION_MODEL_CONFIG_STORE_KEY } from '../shared/decisionModel/constants';
import { CompanionAnalyticsSource } from '../shared/desktopCompanion/analytics';
import { getCompanionTaskPreview } from '../shared/desktopCompanion/results';
import { DialogIpc } from '../shared/dialog/constants';
import {
  DSH_CHANNELS_READY_EVENT,
  DSH_ECOSYSTEM_PARTITION,
  DSH_POPO_PAIRING_EVENT,
  DSH_PROFILE_DIR_NAME,
  DSH_QUESTION_REQUEST_ID_PREFIX,
  DshHostIpc,
  DshHostIpcRoutePrefix,
  DshHostPhase,
  DshOpsAction,
  isDshApprovalRequestId,
} from '../shared/dshEngine/hostConstants';
import { SessionExtensionIpc } from '../shared/dshEngine/sessionExtensions';
import {
  EnterpriseAccountIpcChannel,
  EnterpriseAccountMode,
  EnterpriseApiErrorCode,
  EnterpriseQuotaMessageMetadataKey,
} from '../shared/enterpriseAccount/constants';
import { resolveEnterpriseQuotaError } from '../shared/enterpriseAccount/quotaError';
import type { AccountSwitchRequest } from '../shared/enterpriseAccount/types';
import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../shared/featureFlags';
import {
  HtmlShareAccessMode,
  type HtmlShareAccessMode as HtmlShareAccessModeValue,
  type HtmlShareAnalyticsInput,
  type HtmlShareConfigurableStatus,
  HtmlShareIpc,
  HtmlShareSourceType,
  type HtmlShareSourceType as HtmlShareSourceTypeValue,
  HtmlShareStatus,
  type HtmlShareStatus as HtmlShareStatusValue,
} from '../shared/htmlShare/constants';
import { DEFAULT_IM_INSTANCE_ID } from '../shared/im/agentBinding';
import { ImIpcChannel } from '../shared/im/constants';
import { legacyWeixinAccountId } from '../shared/im/weixin';
import { imageEditMessageMetadata } from '../shared/imageEditing/messageSnapshot';
import { ImageEditingIpc, ImageEditOperation, type ImageEditRequest } from '../shared/imageEditing/types';
import type {
  InstalledKitRecord,
  KitReference,
  ResolvedKitCapabilities,
} from '../shared/kit/constants';
import { KitStoreKey } from '../shared/kit/constants';
import { LibraryIpc } from '../shared/library/constants';
import {
  getLibraryThumbnailFailureDetails,
  isLibraryThumbnailFailureRetryable,
  LibraryThumbnailError,
  LibraryThumbnailFailureCode,
  type LibraryThumbnailGenerateRequest,
  type LibraryThumbnailGenerateResponse,
} from '../shared/library/thumbnail';
import type { LibraryChangedPayload } from '../shared/library/types';
import {
  type ListLocalWebServicesOptions,
  type LocalWebService,
  LocalWebServicesIpc,
} from '../shared/localWebServices/constants';
import { LogIpc } from '../shared/logExport/constants';
import { McpAuthMode } from '../shared/mcp/auth';
import { McpIpcChannel } from '../shared/mcp/constants';
import { ConfirmationBehavior, MediaConfirmationGrant, MediaConfirmationKind, MediaConfirmationReason } from '../shared/media/confirmation';
import { ImageProcessingOperation, MEDIA_V2_TASKS_PATH, MediaDeliveryStatus, MediaProtocol, MediaTaskPhase, MediaTaskStatus, TERMINAL_MEDIA_TASK_STATUSES } from '../shared/media/constants';
import { type MediaPreference, MediaType } from '../shared/media/defaultPolicy';
import { MediaDefaultsProtocol } from '../shared/media/defaultPolicy';
import { mediaServerFailureFields } from '../shared/media/usage';
import { hasLayerDecompositionWarning } from '../shared/media/warnings';
import { canonicalizeMediaModelId, HAPPYHORSE_1_1_MODEL_ID, mediaModelDisplayName } from '../shared/mediaModelAliases';
import {
  type AvailableModelPreset,
  ModelPresetId,
  modelPresetModelId,
  parseModelPresetId,
  parseModelPresetModelId,
} from '../shared/modelPresets/constants';
import {
  normalizeNotificationSettings,
  type NotificationSettings,
  TaskCompletionNotificationMode,
  WaitingNotificationKind,
} from '../shared/notifications/constants';
import {
  OpenClawEngineIpc,
  OpenClawLoopbackRepairOutcome,
} from '../shared/openclawEngine/constants';
import { OwnershipIpc } from '../shared/ownership/constants';
import type { PptCoverRequest } from '../shared/pptCreation/cover';
import {
  buildThinkingConfigFromLevelMap,
  canonicalizeDshProviderId,
  ModelDiscoveryErrorCode,
  ModelRuntimeProfile,
  OpenClawProviderId,
  parseModelThinkingLevel,
  ProviderName,
  ProviderRegistry,
} from '../shared/providers';
import {
  isManualContextWindowSession,
  selectableContextWindows,
  userContextWindowSelection,
} from '../shared/providers/modelContextWindow';
import { CloudSyncDefaultPolicy, RemoteCommandKind, RemoteHistoryRestore, RemoteInitializationFailure, RemoteIpc, type RemoteOwner, type RemoteSettingsState, RemoteSyncStatus } from '../shared/remote/constants';
import {
  ShareDeploymentCandidateSource,
  type ShareDeploymentCreateNodeInput,
  type ShareDeploymentDetectCandidatesInput,
  type ShareDeploymentDownloadPersistenceInput,
  type ShareDeploymentGetByLocalServiceInput,
  ShareDeploymentIpc,
  ShareDeploymentKind,
  ShareDeploymentPackageManager,
  type ShareDeploymentPersistence,
  ShareDeploymentPersistenceBindingKind,
  ShareDeploymentPersistenceProvider,
  ShareDeploymentPersistenceUpdateMode,
  type ShareDeploymentProjectCandidate,
  type ShareDeploymentSelectPersistencePathInput,
} from '../shared/shareDeployment/constants';
import type { ShellOpenFailureReason as ShellOpenFailureReasonType } from '../shared/shell/constants';
import { type ShellGetBrowserAppsInput, ShellIpc, ShellOpenFailureReason } from '../shared/shell/constants';
import { CoreSkillId } from '../shared/skills/constants';
import { isUrlOnDomain } from '../shared/url/hostname';
import { AccountStoreKey, mediaScopeForIdentity, readAccountIdentity, remoteOwnerForIdentity } from './accountIdentity';
import { AgentManager } from './agentManager';
import { APP_NAME, APP_USER_MODEL_ID, DB_FILENAME } from './appConstants';
import {
  createLocalFileProtocolResponse,
  getLocalFileProtocolPath,
  revalidateLocalFileProtocolStreams,
} from './artifactLocalFileProtocol';
import { authQuotaGateStateFromQuota, AuthSubscriptionStatus, createDefaultAuthQuotaGateState, normalizeAuthQuota } from './authQuota';
import { type AutoLaunchStatus, getAutoLaunchStatus, isAutoLaunched, setAutoLaunchEnabled } from './autoLaunchManager';
import { BrowserCredentialApprovalService } from './browserCredentials/browserCredentialApprovalService';
import { BrowserCredentialService } from './browserCredentials/browserCredentialService';
import { XLoginSession } from './browserXLogin/xLoginSession';
import { retireComputerUseKit } from './computerUse/retireComputerUseKit';
import { CapabilityUsageStore } from './contextCleanup/capabilityUsageStore';
import { ContextCleanupService } from './contextCleanup/contextCleanupService';
import { readEnvironmentSnapshot } from './conversation/environmentSnapshot';
import { MessageSpeechController } from './conversation/messageSpeechController';
import { WorkspaceReviewSourceStore } from './conversation/reviewSource';
import { isScopedReview, ScopedReviewStore } from './conversation/scopedReview';
import { bindCoworkTurnOutcomes } from './conversation/turnOutcomes';
import { type CoworkForkContextMessage, type CoworkMessage, type CoworkSession, CoworkStore } from './coworkStore';
import { DesktopCompanionManager } from './desktopCompanion/desktopCompanionManager';
import { CompanionLanguageClient } from './desktopCompanion/languageToolClient';
import { CompanionQuickAnswerService } from './desktopCompanion/quickAnswerService';
import { matchesSwitchTarget, readSwitchSessions, requestAccountSwitch } from './enterpriseAccount/accountSwitch';
import {
  buildEnterpriseAccountRequestHeaders,
  clearEnterpriseAccountContext,
  fetchEnterpriseAccountContext,
  fetchEnterpriseAccountIdentities,
  getPersistedEnterpriseAccountContext,
  normalizeEnterpriseAccountContext,
  persistEnterpriseAccountContext,
  readAccountMode,
  readAccountResponse,
  requestEnterpriseQuotaIncrease,
} from './enterpriseAccount/context';
import {
  createEnterpriseAuthSessionSnapshot,
  createEnterpriseMembershipRevocationHandler,
  EnterpriseMembershipRevocationSource,
  readEnterpriseApiErrorCode,
  resolveEnterpriseMembershipRevocationSource,
} from './enterpriseAccount/membershipRevocation';
import { registerFeedbackIpc } from './feedback/feedbackIpc';
import { getLanguage, setLanguage, t } from './i18n';
import { IMGatewayConfig, IMGatewayManager } from './im';
import { DshImInboundHandler, type DshImInboundHandlerDeps, parseDshImInboundEvent } from './im/dshImInboundHandler';
import { createFeishuHistoryToolProvider } from './im/feishuHistoryTool';
import type { ImCommandExecutionContext } from './im/imCommandRouter';
import { assertImConnectivityAccess, assertImInstanceAccess, canManageImPlatform, visibleImStatus } from './im/imConfigOwnership';
import { ImInboundRecovery } from './im/imInboundRecovery';
import {
  buildImModelCatalogEntries,
  type ImCustomProviderInput,
  ImModelSourceKind,
  type ImServerModelInput,
} from './im/imModelCatalog';
import {
  approvePairingCode,
  listPairingRequests,
  readAllowFromStore,
  rejectPairingRequest,
  requestPopoPairing,
} from './im/imPairingStore';
import {
  buildBrowserWebAudioDecodeScript,
  transcribeImVoiceAttachment,
} from './im/imVoiceTranscription';
import type {
  DingTalkInstanceConfig,
  DiscordInstanceConfig,
  EmailMultiInstanceConfig,
  FeishuInstanceConfig,
  NimInstanceConfig,
  Platform,
  QQInstanceConfig,
  TelegramInstanceConfig,
  WecomInstanceConfig,
} from './im/types';
import { registerAccountMenuMoreHandlers } from './ipcHandlers/accountMenuMore';
import { registerActivityIpcHandlers } from './ipcHandlers/activity';
import { notifyAgentsChanged } from './ipcHandlers/agents';
import { registerAgentHandlers } from './ipcHandlers/agents';
import { registerArtifactWorkspaceHandlers } from './ipcHandlers/artifactWorkspace';
import {
  createAsrRealtimeWsOriginStripper,
  createRealtimeAsrSession,
  registerAsrIpcHandlers,
} from './ipcHandlers/asr';
import { registerAttachmentHandlers } from './ipcHandlers/attachments';
import { registerAuthGateHandlers } from './ipcHandlers/authGate';
import { registerBrowserCredentialHandlers } from './ipcHandlers/browserCredentials/handlers';
import { registerXLoginHandlers } from './ipcHandlers/browserXLogin/handlers';
import { registerContextCleanupHandlers } from './ipcHandlers/contextCleanup';
import { notifyHistoryAccessChanged, registerCoworkHistoryRecoveryHandler } from './ipcHandlers/cowork/historyRecovery';
import { registerCoworkMemoryHandlers } from './ipcHandlers/cowork/memory';
import { registerCoworkModeHandlers } from './ipcHandlers/cowork/modes';
import { registerCoworkPermissionHandlers } from './ipcHandlers/cowork/permissions';
import { registerRecoveredSteers } from './ipcHandlers/cowork/recoveredSteers';
import { registerSubmissionReceipt } from './ipcHandlers/cowork/submissionReceipt';
import { registerCoworkMessageEditHandlers } from './ipcHandlers/coworkMessageEdit/handlers';
import { registerCoworkPinnedHandlers } from './ipcHandlers/coworkPinned';
import { registerCoworkSideChatHandlers, wireCoworkSideChatEvents } from './ipcHandlers/coworkSideChat';
import { registerCoworkSubagentHandlers } from './ipcHandlers/coworkSubagent';
import {
  createRestoreProgressWindowController,
  registerDataMigrationHandlers,
} from './ipcHandlers/dataMigration';
import { readDecisionModelConfig, registerDecisionModelHandlers } from './ipcHandlers/decisionModel/handlers';
import { registerDesktopStop } from './ipcHandlers/desktopStop';
import {
  isAllowedDshEmbedWebviewUrl,
  registerDshHostHandlers,
} from './ipcHandlers/dshHost/handlers';
import { registerRightSidebarSlotHandlers, type RightSidebarSlotController } from './ipcHandlers/dshHost/rightSidebarSlotHandlers';
import { registerWorkbenchHandlers } from './ipcHandlers/dshHost/workbenchHandlers';
import { registerEnterpriseAccountHandlers } from './ipcHandlers/enterpriseAccount';
import { registerImageCreationHandlers } from './ipcHandlers/imageCreation';
import { registerImageEditingHandlers } from './ipcHandlers/imageEditing';
import { registerKitHandlers } from './ipcHandlers/kits';
import { hasUnsafeMarkdownEdits, registerMarkdownEditingHandlers } from './ipcHandlers/markdownEditing';
import { cancelAllMcpOAuthLogins, registerMcpHandlers, syncPkulawEnvironment, syncTdxEnvironment } from './ipcHandlers/mcp';
import { registerMigrationV2Handlers } from './ipcHandlers/migrationV2/handlers';
import { registerNetworkStatusHandler } from './ipcHandlers/network/handlers';
import { registerOwnershipHandlers } from './ipcHandlers/ownership';
import { type PdfPanelBridge, registerPdfHandlers } from './ipcHandlers/pdf';
import { registerPermissionIpcHandlers } from './ipcHandlers/permissions/handlers';
import { registerPptCreationHandlers } from './ipcHandlers/pptCreation';
import { registerProviderModelDiscoveryHandlers } from './ipcHandlers/providerModelDiscovery';
import { registerRemoteHandlers } from './ipcHandlers/remote/handlers';
import { registerRemoteReadHandlers, sendRemoteReadEvent } from './ipcHandlers/remoteReads/handlers';
import {
  getCronJobService,
  initCronJobServiceManager,
  initScheduledTaskHelpers,
  migrateScheduledTaskAnnounceJobs,
  registerScheduledTaskHandlers,
} from './ipcHandlers/scheduledTask';
import { registerSessionDiagnosticsHandlers } from './ipcHandlers/sessionDiagnostics';
import { registerSiteIpcHandlers } from './ipcHandlers/site';
import { registerSkillHandlers } from './ipcHandlers/skills';
import { registerSubscriptionTrialIpcHandlers } from './ipcHandlers/subscriptionTrial';
import { registerTerminalHandlers } from './ipcHandlers/terminal/handlers';
import { registerWordPanelHandlers } from './ipcHandlers/wordPanel';
import { LibraryFileAccessError, LibraryFileAccessPolicy } from './library/libraryFileAccess';
import { LibraryIndexService } from './library/libraryIndexService';
import { registerLibraryIpcHandlers } from './library/libraryIpc';
import { LibraryLocalStore } from './library/libraryLocalStore';
import { AgentBrowserHost, forwardDshBrowserToolStart } from './libs/agentBrowserHost';
import { showAgentBrowserHostMenu } from './libs/agentBrowserHostMenu';
import { generateAgentDraft } from './libs/agentDraftGenerator';
import {
  type CoworkAgentEngine,
  CoworkEngineRouter,
  CoworkRuntimeLifecycleEvent,
} from './libs/agentEngine';
import { prepareMessageEdit, type PrepareMessageEditDeps } from './libs/agentEngine/prepareMessageEdit';
import { getRetryableUserMessage } from './libs/agentEngine/prepareUnsentRetry';
import { CoworkRuntimeDiagnosticEvent } from './libs/agentEngine/types';
import { pickChangedAgentPersona, seedAgentPersonaFiles, writeAgentPersonaFiles } from './libs/agentPersonaFiles';
import { createDshSettingsWriteLease } from './libs/agentSettingsConversation/runtime';
import { assertAgentSettingsLocalWriteAllowed } from './libs/agentSettingsConversation/runtime';
import {
  APP_QUIT_CONFIRMATION_STORE_KEY,
  appQuitConfirmationGate,
  AppQuitRequestVerdict,
  quitAppWithoutConfirmation,
  showAppQuitConfirmation,
} from './libs/appQuitConfirmation';
import { focusAppQuitDialog } from './libs/appQuitDialog';
import { closeStoreAfterWindows, watchAppCleanup } from './libs/appQuitLifecycle';
import { hideAppWindowsForQuit } from './libs/appQuitWindows';
import { AppUpdateCoordinator, INSTALLATION_UUID_KEY } from './libs/appUpdateCoordinator';
import { AppUpdateGrayClient, type AppUpdateGraySession } from './libs/appUpdateGrayClient';
import { attachArtifactBrowserWindowOpenHandler } from './libs/artifactBrowserWindowOpen';
import { ArtifactFileWatcher } from './libs/artifactFileWatcher';
import { CoworkAttachmentStageService } from './libs/attachments/coworkAttachmentStageService';
import { readDshLocalFileAttachment } from './libs/attachments/dshLocalAttachmentReader';
import { buildInitialStagedImagePreviews } from './libs/attachments/dshPromptAttachmentHelper';
import { createElectronAttachmentImageEncoder } from './libs/attachments/electronImageEncoder';
import {
  createAuthRequiredIpcError,
  evaluateAuthAccessState,
  resolveAndPersistAuthAccessPolicy,
} from './libs/authAccessPolicy';
import { openBrowserLogin } from './libs/authBrowserLogin';
import { AuthCallbackRouter } from './libs/authCallbackRouter';
import { AuthGateLifecycleCoordinator } from './libs/authGateLifecycle';
import { startAuthLocalCallback, stopAuthLocalCallback } from './libs/authLocalCallbackServer';
import { AuthLoginAttempt } from './libs/authLoginAttempt';
import {
  type AuthFetch,
  AuthSessionManager,
  AuthSessionRequestError,
  resolveAuthSessionStatusFromError,
} from './libs/authSessionManager';
import type { BrowserAnnotationAssetIdentity, SaveBrowserAnnotationAssetInput } from './libs/browserAnnotationAssetStore';
import { BrowserAnnotationAssetStore } from './libs/browserAnnotationAssetStore';
import { migrateBrowserDisplayMode } from './libs/browserDisplayModeMigration';
import { getResourceAnalyticsSalt } from './libs/capabilityUsage';
import {
  clearServerModelMetadata,
  evaluateServerModelRunGate,
  getAllServerModelMetadata,
  getServerModelMetadata,
  isKnownPackageKimiK3ModelId,
  listProviderSourceEntries,
  resolveAllEnabledProviderConfigs,
  resolveRawApiConfig,
  type ServerModelMetadataInput,
  ServerModelRunGateReason,
  setAuthTokensGetter,
  setServerBaseUrlGetter,
  setStoreGetter,
  updateServerModelMetadata,
  updateServerModelMetadataFromResponse,
} from './libs/claudeSettings';
import {
  appendClientBannerContentTypes,
  appendClientBannerVersion,
  fetchClientBanner,
} from './libs/clientBannerRequest';
import { resolveAndPersistCloudSyncDefaultPolicy } from './libs/cloudSyncDefaultPolicy';
import {
  clearCopilotTokenState,
  initCopilotTokenManager,
  refreshCopilotTokenNow,
  setCopilotTokenState,
} from './libs/copilotTokenManager';
import {
  enableLocalOnlyOwnedAgentsForCloudSync,
  ensureNewSessionAgentCloudSync,
} from './libs/cowork/agentCloudSyncOptIn';
import { ensureContinuedSessionCloudSync } from './libs/cowork/continueCloudSyncOptIn';
import { reserveCoworkInput } from './libs/cowork/coworkSubmissionService';
import { historyRecoveryToken } from './libs/cowork/historyRecovery';
import { legacyContinuationToken } from './libs/cowork/legacySessionContinuation';
import { readOnlyRestoreToken } from './libs/cowork/readOnlySessionRestore';
import { CoworkTurnErrorFallbackTracker } from './libs/cowork/turnErrorFallback';
import { CoworkImageOriginalStore } from './libs/coworkImageOriginalStore';
import { normalizeCoworkSystemPrompt, requestsNoTodoUpdates } from './libs/coworkSystemPrompt';
import {
  type CoworkTempJanitor,
  createCoworkTempJanitor,
  ensureCoworkTempGitignore,
  findCoworkTempRoot,
  getLegacySqliteBackupDirs,
} from './libs/coworkTempJanitor';
import { CoworkTurnUsageService, type NativeTurnRuns } from './libs/coworkTurnUsage';
import {
  checkCoworkWorkingDirectory,
  type CoworkWorkingDirectoryCheck,
  CoworkWorkingDirectoryIssue,
  type CoworkWorkingDirectoryProblem,
  getDefaultCoworkProjectDirectory,
} from './libs/coworkWorkingDirectory';
import { hasUnrestoredRemoteSidecars } from './libs/dataMigration/archiveWhitelist';
import { performPendingDataMigrationRestoreSync } from './libs/dataMigration/dataMigrationService';
import { isDecisionModelActive } from './libs/decisionModelConfig';
import { DesktopNotificationManager } from './libs/desktopNotificationManager';
import { clearLegacyDevelopmentServerHttpCache } from './libs/developmentHttpCache';
import {
  buildDevelopmentProtocolArgs,
  DevelopmentProtocolSwitch,
  resolveDesktopUserDataDirectory,
  resolveDevelopmentLaunchContext,
} from './libs/developmentProtocolContext';
import { isWebuiChatEnabled } from './libs/dsh/chatSurface';
import { createDshAccountConfigSync } from './libs/dsh/dshAccountConfigSync';
import { createDshAgentRulesProvider } from './libs/dsh/dshAgentRulesTool';
import {
  buildDshHostAgentSpecs,
  resolveAllowedSkillIdsForTurn,
  resolveHostCapabilitiesForAgent,
} from './libs/dsh/dshAgentSync';
import {
  cleanupLegacyOpenClawDisposableCaches,
  createSingleFlightAsyncTracker,
  DshBootstrap,
  type DshCompatEngineStatus,
  runDeferredLegacyExperimentalDshCleanup,
  runPreBootLegacyOpenClawMigration,
} from './libs/dsh/dshBootstrap';
import { createDshBrowserCredentialProvider } from './libs/dsh/dshBrowserCredentialTool';
import { createDshBrowserToolProvider } from './libs/dsh/dshBrowserToolProvider';
import { createDshDecisionToolProvider } from './libs/dsh/dshDecisionTool';
import {
  createDshDeliverFileProvider,
  createDshDeliveryWitnessHandler,
} from './libs/dsh/dshDeliverFileTool';
import { createDshHtmlRenderProvider } from './libs/dsh/dshHtmlRenderTool';
import { buildDshImChannelInstances } from './libs/dsh/dshImConfigTranslator';
import { createDshMediaGenerationProvider } from './libs/dsh/dshMediaGenerationTool';
import { resolveEffectiveDshReasoningEffort } from './libs/dsh/dshModelSelection';
import { createDshOfficeToolProvider } from './libs/dsh/dshOfficeToolProvider';
import {
  findDshPluginModel,
  parseRawProviderModelRef,
} from './libs/dsh/dshPluginModelCatalog';
import { type LobsterMcpServerRecord, type LobsterProviderConfig, usesLobsterPlanAuth } from './libs/dsh/dshProviderSync';
import { createDshRemoteAgentSettingsProvider } from './libs/dsh/dshRemoteAgentSettingsTool';
import { createDshSkillInstallProvider } from './libs/dsh/dshSkillInstallTool';
import { isWorkbenchPreviewContents } from './libs/dsh/dshWorkbench';
import { readWorkbenchHistory } from './libs/dsh/workbenchHistory';
import { workbenchOriginMatches } from './libs/dsh/workbenchPolicy';
import { WorkbenchRollout } from './libs/dsh/workbenchRollout';
import type { WorkbenchSubmission } from './libs/dsh/workbenchSubmission';
import { DshUsageTelemetry } from './libs/dshUsageTelemetry';
import {
  getExpertStoreUrl,
  getHtmlSharePublicBaseUrl,
  getImageCreationExamplesUrl,
  getKitStoreUrl,
  getMcpMarketplaceUrl,
  getPortalTasksUrl,
  getPptCreationExamplesUrl,
  getServerApiBaseUrl,
  getSkillStoreUrl,
  refreshEndpointsTestMode,
} from './libs/endpoints';
import {
  resolveEnterpriseConfigPath,
  syncEnterpriseConfig,
} from './libs/enterpriseConfigSync';
import { ExpertStore } from './libs/expertStore';
import { ExternalBrowserHost } from './libs/externalBrowserHost';
import { refreshFakeIpNetworkState } from './libs/fakeIpNetwork';
import { fitImageBytesForModel } from './libs/fitImageForModel';
import { isFixedWatermarkErase, watermarkEraseSource } from './libs/fixedImageWatermark';
import {
  getActiveHostIpcEndpoint,
  getHostIpcServer,
  stopActiveHostIpcServer,
} from './libs/hostIpcServer';
import { renderHtmlFilesOffscreen } from './libs/htmlOffscreenRenderer';
import {
  createOfficePreviewSession,
  createPreviewSession,
  destroyPreviewSession,
  isPreviewServerUrl,
  revalidatePreviewSessions,
  stopHtmlPreviewServer,
} from './libs/htmlPreviewServer';
import {
  type ArtifactFileShareSourceType,
  packageArtifactFile,
} from './libs/htmlShare/artifactFileSharePackager';
import {
  createGeneratedVideoShare,
  deleteHtmlSharePermanently,
  getGeneratedVideoShareSource,
  getHtmlShareAnalytics,
  getHtmlShareBySource,
  getHtmlShareQuota,
  getPublishingTrialPolicy,
  resolveLegacyGeneratedVideoSource,
  updateHtmlShare,
  updateHtmlShareAccessMode,
  updateHtmlShareStatus,
  uploadHtmlShare,
} from './libs/htmlShare/htmlShareClient';
import {
  sanitizeOptionalHtmlShareContent,
  serializeHtmlShareFailure,
} from './libs/htmlShare/htmlShareError';
import { packageHtmlFile } from './libs/htmlShare/htmlSharePackager';
import {
  buildArtifactFileClientSourceKey,
  buildArtifactIdentityClientSourceKey,
  buildHtmlShareClientSourceKey,
} from './libs/htmlShare/htmlShareSourceKey';
import { ImageCreationStore } from './libs/imageCreationStore';
import { composesImageEditLocally, ImageEditingService, ImageEditResultError } from './libs/imageEditing';
import { getKeyfromAttribution, initializeKeyfromAttribution } from './libs/keyfromAttribution';
import { LibraryThumbnailRenderer } from './libs/libraryThumbnailRenderer';
import { LibraryThumbnailService } from './libs/libraryThumbnailService';
import { shouldRejectNativeLibraryThumbnail } from './libs/libraryThumbnailValidation';
import { configureLlmUsageContextResolver, configureUsageTitleReporter, getMediaUsageContext, registerLlmUsageContext, reportUsageSessionTitle } from './libs/llmUsageContext';
import { createScreenScaleThumbnail, LocalImageThumbnails } from './libs/localImageThumbnails';
import { exportLogsZip } from './libs/logExport';
import { getLogExportEntries } from './libs/logExportEntries';
import { MainLogReporter } from './libs/mainLogReporter';
import {
  createDevelopmentMainWindowLoadRecovery,
  createPackagedMainWindowLoadRecovery,
  type DevelopmentMainWindowLoadRecovery,
  MainWindowLoadErrorCode,
} from './libs/mainWindowLoadRecovery';
import { installMainWindowZoom, MAC_TRAFFIC_LIGHT_POSITION, scaleRendererCoordinates } from './libs/mainWindowZoom';
import { formatPersistedImageLink, inferImageMimeTypeFromDataUrl, type PersistedGeneratedImageAsset, persistGeneratedImageAssets, type PersistGeneratedImageAssetsResult, persistGeneratedVideoAssets, type RemoteGeneratedMediaAsset } from './libs/mediaAssetPersistence';
import { mediaConfirmationQuote } from './libs/mediaConfirmationRequests';
import { mediaCreditErrorMessage } from './libs/mediaCreditError';
import { MediaDownloadCoordinator } from './libs/mediaDownloadCoordinator';
import { formatMediaLayerLines } from './libs/mediaLayers';
import { compactMediaDetails, compactMessageMetadataMedia, mediaSourceKey } from './libs/mediaMetadataCompaction';
import { migrateInlineMediaMetadata } from './libs/mediaMetadataMigration';
import { MediaReferenceError, type MediaReferenceImageCodec } from './libs/mediaReferenceNormalizer';
import {
  buildMediaReferenceFailureGuidance,
  MEDIA_IMAGE_EDIT_ALREADY_FAILED_MESSAGE,
  resolveMediaGenerationParamsReferences,
} from './libs/mediaReferenceResolver';
import {
  MEDIA_INTENT_RETRY_WINDOW_MS,
  MediaTaskStore,
  type MediaTaskTracker as PersistedMediaTaskTracker,
} from './libs/mediaTaskStore';
import { MediaUsageAnalytics } from './libs/mediaUsageAnalytics';
import { MediaUsageStore } from './libs/mediaUsageStore';
import { MobileRemoteAccountFence, waitForCoworkAccount } from './libs/mobileRemoteAccountFence';
import { buildMobileRemoteBridge } from './libs/mobileRemoteControl';
import { resumeMobileRemoteOnWake } from './libs/mobileRemoteStartup';
import {
  configureModelAuthGateway,
  getModelAuthProxyTraceStats,
  getModelAuthProxyUrl,
  handleModelAuthGatewayRequest,
  stopModelAuthProxy,
} from './libs/modelAuthProxy';
import { modelContextWindowOwnerKey, registerModelContextWindowIpc, rememberedContextWindow } from './libs/modelContextWindows';
import { ModelNetworkRecovery } from './libs/modelNetworkRecovery';
import { buildPresetContextWindows } from './libs/modelPresetContext';
import { createModelPresetClient, registerModelPresetIpc, resolveAgentSyncPreset } from './libs/modelPresets';
import { bindNativeRunUsageOwner, claimNativeRunTurnUsage, configureNativeUsageSessionTitleResolver, getNativeRunMediaUsageContext, isNativeUsageSessionId, recordNativeRunMediaTask } from './libs/nativeRunTurnUsage';
import {
  migrateAgentModelRefs,
  parsePrimaryModelRef,
  resolveQualifiedAgentModelRef,
  resolveServerModelRefForRun,
  ServerModelRefResolutionStatus,
  shouldSyncServerModelConfig,
  syncServerModelConfigIfNeeded,
} from './libs/openclawAgentModels';
import {
  getCoworkParentSessionId,
  resolveCoworkSessionIdByOpenClawSessionKey,
  resolveSubagentRequesterCoworkSessionId,
} from './libs/openclawLocalSessionResolver';
import {
  ensureDefaultIdentity,
  readBootstrapFile,
  writeBootstrapFile,
} from './libs/openclawMemoryFile';
import { collectOpenWithArgv, findBundledPathArg, OpenWithPathQueue } from './libs/openWithPathQueue';
import { applyCoverMediaPolicy } from './libs/pptCoverPolicy';
import { PptCreationStore } from './libs/pptCreationStore';
import {
  createProcessMemoryMonitor,
  MemoryTelemetryTrigger,
  type ProcessMemoryMonitor,
} from './libs/processMemoryTelemetry';
import { readProcessTreeMemory } from './libs/processTreeMemory';
import { buildProviderSelection } from './libs/providerSelection';
import { ensurePythonRuntimeReady } from './libs/pythonRuntime';
import { isAnalyticsEndpointUrl, sanitizeUrlForLog, serializeForLog } from './libs/sanitizeForLog';
import { ServerRouteContextTracker } from './libs/serverRouteContext';
import { recordSessionModelChange } from './libs/sessionModelChange';
import { SessionTitleGenerator } from './libs/sessionTitleGenerator';
import { packageNodeServiceDeployment } from './libs/shareDeployment/nodeServiceDeploymentPackager';
import {
  analyzeNodeServiceProjectDirectory,
  detectNodeServiceProjectCandidates,
} from './libs/shareDeployment/nodeServiceProjectAnalyzer';
import {
  buildNodeDeploymentClientSourceKey,
  buildStaticDeploymentClientSourceKey,
  downloadDeploymentPersistenceArchive,
  getDeploymentPersistence,
  getNodeDeployment,
  getNodeDeploymentByLocalService,
  uploadNodeDeployment,
  uploadStaticDeployment,
} from './libs/shareDeployment/shareDeploymentClient';
import {
  reconcileShareDeploymentAccess,
  type ShareDeploymentAccessSyncFailure,
  ShareDeploymentAccessSyncOperation,
  ShareDeploymentOperationCoordinator,
} from './libs/shareDeployment/shareDeploymentOperationCoordinator';
import {
  clearStartupAuthCache,
  extractAuthCacheUserId,
  readStartupAuthCache,
  saveStartupAuthCachePatch,
} from './libs/startupAuthCache';
import {
  buildServerModelCapabilityHeaders,
  runStartupCacheWarmup,
} from './libs/startupCacheWarmup';
import {
  applySystemProxyEnv,
  resolveSystemProxyUrlForTargets,
  restoreOriginalProxyEnv,
  setSessionProxyModeWithTimeout,
  setSystemProxyEnabled,
} from './libs/systemProxy';
import { startUninstallAnalytics } from './libs/uninstallAnalytics';
import { TaskUsageAnalytics } from './libs/usageAnalytics';
import { type UsageTitleOutbox, UsageTitleSync } from './libs/usageTitleSync';
import { WebSearchHost } from './libs/webSearchHost';
import { type LoopbackFirewallRepairResult, repairWindowsLoopbackFirewall } from './libs/windowsLoopbackFirewall';
import { getLogFilePath, initLogger } from './logger';
import { McpRuntime } from './mcp/mcpRuntime';
import { createNeteaseMailDesktop } from './mcp/neteaseMail/desktop';
import { createTeamMcpPublisher, TeamMcpStore } from './mcp/teamMcpStore';
import { WecomRecoveryStore } from './mcp/wecomRecovery';
import {
  type AccountBoundValue,
  type AuthExchangeIntentSnapshot,
  type AuthStateSnapshot,
  bindAccountValue,
  canAccessTrackedMediaTask,
  clearMediaTaskOwnerAliasesForOwner,
  createAccountScopedFetch,
  isAuthExchangeIntentCurrent,
  isAuthStateSnapshotCurrent,
  isMediaAccountScopeCurrent,
  isMediaAccountScopeSnapshotCurrent,
  type MediaAccountScope,
  rebindMediaAccountScope,
  rememberMediaTaskOwnerAliases,
  resolveAccountBoundValue,
  shouldRemoveMediaTaskAfterPoll,
} from './mediaAccountIsolation';
import { applyMediaDefaultParameters, MediaDefaultImageBudget } from './mediaDefaultExecution';
import { MediaDefaultPolicyManager } from './mediaDefaultPolicyManager';
import { imageConfirmationFailure, imageConfirmationQuestions, isMediaGenerationConfirmed } from './mediaGenerationConfirmation';
import {
  MediaGenerationAction,
  MediaGenerationGateReason,
  MediaGenerationTool,
  MediaSelectionMode,
  type MediaSelectionState,
  resolveMediaGenerationGate,
} from './mediaGenerationPolicy';
import {
  applyMediaReferencesToGenerationParams,
  type MediaAttachmentRefMain,
  MediaGenerationRequestType,
  summarizeMediaGenerationParamsForLog,
} from './mediaGenerationReferences';
import { MediaRunAccountScopes, MediaRunLifecycle } from './mediaRunAccountScopes';
import { MAIN_OFFICE_FORMATS } from './office/formats';
import { OfficeEditing } from './office/officeEditing';
import { OpenClawSessionIpc } from './openclawSession/constants';
import { OpenClawSessionPolicyIpc } from './openclawSessionPolicy/constants';
import {
  loadOpenClawSessionPolicyConfig,
  saveOpenClawSessionPolicyConfig,
} from './openclawSessionPolicy/store';
import { OwnershipAssociationService } from './ownershipAssociation';
import { OwnershipBatchAssociationService } from './ownershipBatchAssociation';
import { ownershipOperationGate } from './ownershipOperationGate';
import { DshPdfPluginClient } from './pdf/dshPdfPluginClient';
import { registerRendererPermissionHandler } from './permissions/rendererPermission';
import {
  assertImCommandSessionActor,
  canUseAutomationSource,
  imAutomationSourceId,
} from './remote/automationOwnership';
import { payloadHash, sameOwner } from './remote/canonical';
import { captureDesktopInput, desktopInputCaptureEnabled, resolveStagedDesktopImages } from './remote/desktopInputMetadata';
import { RemoteIdentityErrorReason } from './remote/installationIdentity';
import { RemoteAccountTransition } from './remote/remoteAccountTransition';
import { RemoteBridge } from './remote/remoteBridge';
import { disableRemoteBeforeInitialization, readRemoteDisableIntent } from './remote/remoteDisableIntent';
import { RemoteIdentityRecoveryCoordinator } from './remote/remoteIdentityRecoveryCoordinator';
import { RemoteInitializationError, RemoteInitializationRecovery } from './remote/remoteInitialization';
import { RemoteLocalGc } from './remote/remoteLocalGc';
import { remoteNetworkBinaryDownload } from './remote/remoteNetworkProtocol';
import { remoteNetworkTransport } from './remote/remoteNetworkTransport';
import { RemoteOwnershipClaimProbe } from './remote/remoteOwnershipClaimProbe';
import { remotePerformance, RemotePerformanceStage } from './remote/remotePerformanceLog';
import { probeRemoteProfile } from './remote/remoteProfileProbe';
import { normalizePublicationRoute } from './remote/remotePublicationOrigins';
import { PREVENT_SLEEP_STORE_KEY, RemoteSettingsController } from './remote/remoteSettingsController';
import { logSettingsOpenFromRenderer } from './remote/remoteSettingsOpenLog';
import { deferStartupHistory, releaseStartupHistory } from './remote/remoteStartup';
import { recoverStartupHistory } from './remote/remoteStartupHistoryRecovery';
import { readCloudSyncStartupPreference } from './remote/remoteStartupPreference';
import { remoteLogMessage } from './remote/remoteSyncLog';
import { initializeRemoteTelemetry } from './remote/remoteTelemetryRuntime';
import { assertRemoteExecutionPermit,currentRemoteExecution, SessionCommandService } from './remote/sessionCommandService';
import { SessionDeletionService } from './remote/sessionDeletionService';
import {
  cleanupScheduledTaskStorageAsync,
  loadScheduledTaskRetentionSettings,
  measureScheduledTaskStorage,
  resolveAndPersistScheduledTaskRetentionPolicy,
  runPendingSqliteVacuum,
  saveScheduledTaskRetentionSettings,
  ScheduledTaskCleanupMode,
} from './scheduledTask/scheduledTaskStorage';
import { SkillManager } from './skills/skillManager';
import { TeamSkillStore } from './skills/teamSkillStore';
import {
  notifySkinChanged,
  registerSkinElectronIntegration,
  SKIN_PRIVILEGED_SCHEME,
  SkinRuntimeController,
} from './skins';
import { SqliteStore } from './sqliteStore';
import { StartupProfiler } from './startupProfiler';
import { createTray, destroyTray, updateTrayMenu, updateTrayReminder } from './trayManager';
import {
  createVideoReferenceImagePreview,
  videoConfirmationFailure,
  videoConfirmationQuestions,
  videoConfirmationReferences,
} from './videoGenerationConfirmation';
import {
  AppWindowStoreKey,
  MIN_APP_WINDOW_HEIGHT,
  MIN_APP_WINDOW_WIDTH,
  resolveInitialAppWindowState,
} from './windowState';
import { createWindowStatePersistManager } from './windowStatePersist';

protocol.registerSchemesAsPrivileged([
  {
    // localfile:// serves media from anywhere on disk. Pages can show those files but not read
    // their bytes only because the scheme is not CORS-enabled and does not bypass CSP: never add
    // `corsEnabled` or `bypassCSP` here.
    scheme: ArtifactPreviewProtocol.LocalFile,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
  SKIN_PRIVILEGED_SCHEME,
]);

const gwDiagTs = (): string => {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const tz = d.getTimezoneOffset();
  const sign = tz <= 0 ? '+' : '-';
  const abs = Math.abs(tz);
  return `[GW-RESTART-DIAG] ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
};

// Configure the app identity before any OS-level surfaces are created.
app.name = APP_NAME;
app.setName(APP_NAME);
if (process.platform === 'win32') {
  // Electron creates a Start Menu shortcut for notifications, so dev must not share the installed app's identity.
  app.setAppUserModelId(app.isPackaged ? APP_USER_MODEL_ID : `${APP_USER_MODEL_ID}.dev`);
}

const INVALID_FILE_NAME_PATTERN = /[<>:"/\\|?*\u0000-\u001F]/g;
const MIN_MEMORY_USER_MEMORIES_MAX_ITEMS = 1;
const MAX_MEMORY_USER_MEMORIES_MAX_ITEMS = 60;
const IPC_MESSAGE_CONTENT_MAX_CHARS = 120_000;
const IPC_UPDATE_CONTENT_MAX_CHARS = 120_000;
const IPC_STRING_MAX_CHARS = 4_000;
const IPC_MAX_DEPTH = 5;
const IPC_MAX_KEYS = 80;
const IPC_MAX_ITEMS = 40;
const MAX_INLINE_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_ARTIFACT_SHARE_CONTENT_CHARS = 30 * 1024 * 1024;
const SHARE_DEPLOYMENT_PROJECT_CANDIDATE_MAX_ITEMS = 24;
const SHARE_DEPLOYMENT_CANDIDATE_SOURCES = new Set<string>(
  Object.values(ShareDeploymentCandidateSource),
);
const shareDeploymentOperationCoordinator = new ShareDeploymentOperationCoordinator();
const ENGINE_NOT_READY_CODE = 'ENGINE_NOT_READY';
const LOCAL_WEB_SERVICE_PROBE_TIMEOUT_MS = 700;
// The logged-out model selector waits on this catalog; the renderer retries
// with backoff, so a stalled connection must fail instead of hanging.
const PRICING_CATALOG_REQUEST_TIMEOUT_MS = 10_000;
const LOCAL_WEB_SERVICE_TITLE_MAX_LENGTH = 80;
const LOCAL_WEB_SERVICE_PORTS = Array.from(
  new Set([
    3000, 3001, 3002, 3003, 3004, 3005, 3006, 3007, 3008, 3009, 3010, 3333, 4000, 4173, 5000, 5173,
    5174, 5175, 5176, 5177, 5178, 5179, 5180, 8000, 8080, 8081, 8888,
  ]),
).sort((a, b) => a - b);
const PowerSaveBlockerType = {
  PreventAppSuspension: 'prevent-app-suspension',
} as const;
const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

interface HtmlShareCreateFromHtmlFileInput {
  sessionId: string;
  artifactId: string;
  filePath: string;
  title: string;
  accessMode?: HtmlShareAccessModeValue;
}

interface HtmlShareUpdateFromHtmlFileInput extends HtmlShareCreateFromHtmlFileInput {
  shareId: string;
  currentStatus?: HtmlShareStatusValue;
}

interface HtmlShareGetByHtmlFileInput {
  filePath: string;
}

interface HtmlShareCreateFromArtifactFileInput {
  sourceType: ArtifactFileShareSourceType;
  sessionId: string;
  artifactId: string;
  title: string;
  accessMode?: HtmlShareAccessModeValue;
  fileName?: string;
  filePath?: string;
  content?: string;
  remoteUrl?: string;
}

interface HtmlShareUpdateFromArtifactFileInput extends HtmlShareCreateFromArtifactFileInput {
  shareId: string;
  currentStatus?: HtmlShareStatusValue;
}

interface HtmlShareGetByArtifactFileInput {
  sourceType: ArtifactFileShareSourceType;
  sessionId?: string;
  artifactId?: string;
  filePath?: string;
}

interface HtmlShareCreateFromGeneratedVideoInput {
  taskId: string;
  outputIndex: number;
  sessionId: string;
  artifactId: string;
  title: string;
  accessMode?: HtmlShareAccessModeValue;
}

interface HtmlShareGetGeneratedVideoSourceInput {
  taskId: string;
  outputIndex: number;
}

interface HtmlShareResolveLegacyGeneratedVideoSourceInput {
  resultUrl: string;
}

interface HtmlShareGetBySourceInput {
  sourceType: HtmlShareSourceTypeValue;
  clientSourceKey: string;
}

interface HtmlShareUpdateStatusInput {
  shareId: string;
  status: HtmlShareConfigurableStatus;
}

interface HtmlShareUpdateAccessModeInput {
  shareId: string;
  accessMode: HtmlShareAccessModeValue;
}

function sanitizeHtmlShareAnalyticsInput(input: unknown): HtmlShareAnalyticsInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share analytics request.');
  }
  const source = input as Record<string, unknown>;
  const from = sanitizeOptionalHtmlShareString(source.from, 'from', 10);
  const to = sanitizeOptionalHtmlShareString(source.to, 'to', 10);
  if (Boolean(from) !== Boolean(to)) {
    throw new Error('from and to must be provided together.');
  }
  for (const [fieldName, value] of [['from', from], ['to', to]] as const) {
    if (!value) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new Error(`${fieldName} must use YYYY-MM-DD format.`);
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw new Error(`${fieldName} must be a valid date.`);
    }
  }
  return {
    shareId: sanitizeHtmlShareString(source.shareId, 'shareId', 64),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  };
}

interface ShareDeploymentAnalyzeProjectDirectoryInput {
  projectDirectory: string;
  localServiceUrl?: string;
}

function sanitizeHtmlShareString(
  value: unknown,
  fieldName: string,
  maxLength = IPC_STRING_MAX_CHARS,
): string {
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} is required.`);
  }
  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} is too long.`);
  }
  return trimmed;
}

function sanitizeOptionalHtmlShareString(
  value: unknown,
  fieldName: string,
  maxLength = IPC_STRING_MAX_CHARS,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  return sanitizeHtmlShareString(value, fieldName, maxLength);
}

function sanitizeOptionalShareDeploymentCommand(
  value: unknown,
  fieldName: string,
  maxLength = 512,
): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new Error(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} is too long.`);
  }
  return trimmed;
}

function sanitizeHtmlShareTitle(value: unknown): string {
  return sanitizeHtmlShareString(value, 'title', 255);
}

function sanitizeArtifactFileShareSourceType(value: unknown): ArtifactFileShareSourceType {
  const sourceType = sanitizeHtmlShareString(value, 'sourceType', 32);
  if (
    sourceType !== HtmlShareSourceType.ImageFile &&
    sourceType !== HtmlShareSourceType.SvgFile &&
    sourceType !== HtmlShareSourceType.DocumentFile &&
    sourceType !== HtmlShareSourceType.MarkdownFile &&
    sourceType !== HtmlShareSourceType.MermaidFile
  ) {
    throw new Error('sourceType must be image_file, svg_file, document_file, markdown_file, or mermaid_file.');
  }
  return sourceType;
}

function sanitizeHtmlShareAccessMode(
  value: unknown,
  defaultValue?: HtmlShareAccessModeValue,
): HtmlShareAccessModeValue | undefined {
  if (value === undefined) return defaultValue;
  const accessMode = sanitizeHtmlShareString(value, 'accessMode', 32);
  if (accessMode !== HtmlShareAccessMode.Code && accessMode !== HtmlShareAccessMode.Public) {
    throw new Error('accessMode must be code or public.');
  }
  return accessMode;
}

function sanitizeHtmlShareConfigurableStatus(
  value: unknown,
): HtmlShareConfigurableStatus | undefined {
  if (value === undefined) return undefined;
  const status = sanitizeHtmlShareString(value, 'status', 32);
  if (status !== HtmlShareStatus.Live && status !== HtmlShareStatus.Disabled) {
    throw new Error('status must be live or disabled.');
  }
  return status;
}

function sanitizeHtmlShareStatus(value: unknown): HtmlShareStatusValue | undefined {
  if (value === undefined) return undefined;
  const status = sanitizeHtmlShareString(value, 'currentStatus', 32);
  if (
    status !== HtmlShareStatus.Live &&
    status !== HtmlShareStatus.Disabled &&
    status !== HtmlShareStatus.Failed
  ) {
    throw new Error('currentStatus must be live, disabled, or failed.');
  }
  return status;
}

function sanitizeCreateFromHtmlFileInput(input: unknown): HtmlShareCreateFromHtmlFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share request.');
  }
  const source = input as Record<string, unknown>;
  return {
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    filePath: sanitizeHtmlShareString(source.filePath, 'filePath', 4096),
    title: sanitizeHtmlShareTitle(source.title),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
  };
}

function sanitizeUpdateFromHtmlFileInput(input: unknown): HtmlShareUpdateFromHtmlFileInput {
  const source = sanitizeCreateFromHtmlFileInput(input);
  const record = input as Record<string, unknown>;
  return {
    ...source,
    shareId: sanitizeHtmlShareString(record.shareId, 'shareId', 64),
    currentStatus: sanitizeHtmlShareStatus(record.currentStatus),
    accessMode: sanitizeHtmlShareAccessMode(record.accessMode),
  };
}

function sanitizeGetByHtmlFileInput(input: unknown): HtmlShareGetByHtmlFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    filePath: sanitizeHtmlShareString(source.filePath, 'filePath', 4096),
  };
}

function sanitizeCreateFromArtifactFileInput(input: unknown): HtmlShareCreateFromArtifactFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid artifact share request.');
  }
  const source = input as Record<string, unknown>;
  const options: HtmlShareCreateFromArtifactFileInput = {
    sourceType: sanitizeArtifactFileShareSourceType(source.sourceType),
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    title: sanitizeHtmlShareTitle(source.title),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
    fileName: sanitizeOptionalHtmlShareString(source.fileName, 'fileName', 255),
    filePath: sanitizeOptionalHtmlShareString(source.filePath, 'filePath', 4096),
    content: sanitizeOptionalHtmlShareContent(
      source.content,
      MAX_ARTIFACT_SHARE_CONTENT_CHARS,
    ),
    remoteUrl: sanitizeOptionalHtmlShareString(source.remoteUrl, 'remoteUrl', 4096),
  };
  if (!options.filePath && !options.content && !options.remoteUrl) {
    throw new Error('Artifact share source is required.');
  }
  return options;
}

function sanitizeUpdateFromArtifactFileInput(
  input: unknown,
): HtmlShareUpdateFromArtifactFileInput {
  const source = sanitizeCreateFromArtifactFileInput(input);
  const record = input as Record<string, unknown>;
  return {
    ...source,
    shareId: sanitizeHtmlShareString(record.shareId, 'shareId', 64),
    currentStatus: sanitizeHtmlShareStatus(record.currentStatus),
    accessMode: sanitizeHtmlShareAccessMode(record.accessMode),
  };
}

function sanitizeGetByArtifactFileInput(input: unknown): HtmlShareGetByArtifactFileInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid artifact share lookup request.');
  }
  const source = input as Record<string, unknown>;
  const options: HtmlShareGetByArtifactFileInput = {
    sourceType: sanitizeArtifactFileShareSourceType(source.sourceType),
    sessionId: sanitizeOptionalHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeOptionalHtmlShareString(source.artifactId, 'artifactId', 128),
    filePath: sanitizeOptionalHtmlShareString(source.filePath, 'filePath', 4096),
  };
  if (!options.filePath && (!options.sessionId || !options.artifactId)) {
    throw new Error('Artifact share lookup source is required.');
  }
  return options;
}

function sanitizeGeneratedVideoTaskId(value: unknown): string {
  const taskId = sanitizeHtmlShareString(value, 'taskId', 19);
  if (!/^[1-9]\d*$/.test(taskId)) {
    throw new Error('taskId must be a positive decimal identifier.');
  }
  return taskId;
}

function sanitizeGeneratedVideoOutputIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 9999) {
    throw new Error('outputIndex must be a non-negative integer.');
  }
  return value;
}

function sanitizeCreateFromGeneratedVideoInput(
  input: unknown,
): HtmlShareCreateFromGeneratedVideoInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid generated video share request.');
  }
  const source = input as Record<string, unknown>;
  return {
    taskId: sanitizeGeneratedVideoTaskId(source.taskId),
    outputIndex: sanitizeGeneratedVideoOutputIndex(source.outputIndex),
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    title: sanitizeHtmlShareTitle(source.title),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
  };
}

function sanitizeGetGeneratedVideoSourceInput(
  input: unknown,
): HtmlShareGetGeneratedVideoSourceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid generated video share lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    taskId: sanitizeGeneratedVideoTaskId(source.taskId),
    outputIndex: sanitizeGeneratedVideoOutputIndex(source.outputIndex),
  };
}

function sanitizeResolveLegacyGeneratedVideoSourceInput(
  input: unknown,
): HtmlShareResolveLegacyGeneratedVideoSourceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid generated video source resolution request.');
  }
  const source = input as Record<string, unknown>;
  const resultUrl = sanitizeHtmlShareString(source.resultUrl, 'resultUrl', 4096);
  let parsed: URL;
  try {
    parsed = new URL(resultUrl);
  } catch {
    throw new Error('resultUrl must be a valid HTTPS URL.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('resultUrl must be a valid HTTPS URL.');
  }
  return { resultUrl };
}

function sanitizeGetHtmlShareBySourceInput(input: unknown): HtmlShareGetBySourceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share source lookup request.');
  }
  const source = input as Record<string, unknown>;
  const sourceType = sanitizeHtmlShareString(source.sourceType, 'sourceType', 32);
  if (!Object.values(HtmlShareSourceType).includes(sourceType as HtmlShareSourceTypeValue)) {
    throw new Error('Invalid HTML share source type.');
  }
  return {
    sourceType: sourceType as HtmlShareSourceTypeValue,
    clientSourceKey: sanitizeHtmlShareString(
      source.clientSourceKey,
      'clientSourceKey',
      128,
    ),
  };
}

function sanitizeUpdateHtmlShareStatusInput(input: unknown): HtmlShareUpdateStatusInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share status request.');
  }
  const source = input as Record<string, unknown>;
  const status = sanitizeHtmlShareConfigurableStatus(source.status);
  if (!status) {
    throw new Error('status is required.');
  }
  return {
    shareId: sanitizeHtmlShareString(source.shareId, 'shareId', 64),
    status,
  };
}

function sanitizeUpdateHtmlShareAccessModeInput(input: unknown): HtmlShareUpdateAccessModeInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid HTML share access mode request.');
  }
  const source = input as Record<string, unknown>;
  const accessMode = sanitizeHtmlShareAccessMode(source.accessMode);
  if (!accessMode) {
    throw new Error('accessMode is required.');
  }
  return {
    shareId: sanitizeHtmlShareString(source.shareId, 'shareId', 64),
    accessMode,
  };
}

function sanitizeOptionalShareDeploymentCandidateText(
  value: unknown,
  fieldName: string,
  maxLength = 1024,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) {
    throw new Error(`${fieldName} is too long.`);
  }
  return trimmed;
}

function sanitizeShareDeploymentCandidateSource(
  value: unknown,
): ShareDeploymentProjectCandidate['source'] | null {
  if (typeof value !== 'string') return null;
  return SHARE_DEPLOYMENT_CANDIDATE_SOURCES.has(value)
    ? value as ShareDeploymentProjectCandidate['source']
    : null;
}

function sanitizeShareDeploymentCandidateConfidence(value: unknown): number {
  const confidence = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(confidence)) return 0;
  return Math.max(0, Math.min(100, Math.round(confidence)));
}

function sanitizeOptionalShareDeploymentCandidateInteger(
  value: unknown,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  const numberValue = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(numberValue) && numberValue >= 0 ? numberValue : undefined;
}

function sanitizeShareDeploymentProjectCandidate(
  value: unknown,
  index: number,
): ShareDeploymentProjectCandidate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const directory = sanitizeOptionalShareDeploymentCandidateText(
    source.directory,
    `projectCandidates[${index}].directory`,
    4096,
  );
  if (!directory) return null;
  const candidateSource = sanitizeShareDeploymentCandidateSource(source.source);
  if (!candidateSource) return null;
  const reason = sanitizeOptionalShareDeploymentCandidateText(
    source.reason,
    `projectCandidates[${index}].reason`,
  );
  const evidence = sanitizeOptionalShareDeploymentCandidateText(
    source.evidence,
    `projectCandidates[${index}].evidence`,
    2048,
  );
  const messageId = sanitizeOptionalShareDeploymentCandidateText(
    source.messageId,
    `projectCandidates[${index}].messageId`,
    128,
  );
  const artifactId = sanitizeOptionalShareDeploymentCandidateText(
    source.artifactId,
    `projectCandidates[${index}].artifactId`,
    128,
  );
  const pid = sanitizeOptionalShareDeploymentCandidateInteger(source.pid);
  const detectedAt = sanitizeOptionalShareDeploymentCandidateInteger(source.detectedAt);
  return {
    directory,
    source: candidateSource,
    confidence: sanitizeShareDeploymentCandidateConfidence(source.confidence),
    ...(reason ? { reason } : {}),
    ...(evidence ? { evidence } : {}),
    ...(messageId ? { messageId } : {}),
    ...(artifactId ? { artifactId } : {}),
    ...(pid !== undefined ? { pid } : {}),
    ...(detectedAt !== undefined ? { detectedAt } : {}),
  };
}

function sanitizeShareDeploymentProjectCandidates(value: unknown): ShareDeploymentProjectCandidate[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error('projectCandidates must be an array.');
  }
  return value
    .slice(0, SHARE_DEPLOYMENT_PROJECT_CANDIDATE_MAX_ITEMS)
    .map((candidate, index) => sanitizeShareDeploymentProjectCandidate(candidate, index))
    .filter((candidate): candidate is ShareDeploymentProjectCandidate => Boolean(candidate));
}

function sanitizeShareDeploymentDetectProjectCandidatesInput(
  input: unknown,
): ShareDeploymentDetectCandidatesInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid deployment project detection request.');
  }
  const source = input as Record<string, unknown>;
  return {
    localServiceUrl: sanitizeHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
    workingDirectory: sanitizeOptionalHtmlShareString(source.workingDirectory, 'workingDirectory', 4096),
    projectCandidates: sanitizeShareDeploymentProjectCandidates(source.projectCandidates),
    cachedProjectDirectory: sanitizeOptionalHtmlShareString(
      source.cachedProjectDirectory,
      'cachedProjectDirectory',
      4096,
    ),
  };
}

function sanitizeShareDeploymentAnalyzeProjectDirectoryInput(
  input: unknown,
): ShareDeploymentAnalyzeProjectDirectoryInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid deployment project analysis request.');
  }
  const source = input as Record<string, unknown>;
  return {
    projectDirectory: sanitizeHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    localServiceUrl: sanitizeOptionalHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
  };
}

function sanitizeShareDeploymentPersistenceBinding(value: unknown): ShareDeploymentPersistence['bindings'][number] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const appPath = sanitizeOptionalHtmlShareString(source.appPath, 'appPath', 256);
  const dataPath = sanitizeOptionalHtmlShareString(source.dataPath, 'dataPath', 256);
  if (!appPath || !dataPath) return null;
  const kind = source.kind === ShareDeploymentPersistenceBindingKind.Directory
    ? ShareDeploymentPersistenceBindingKind.Directory
    : ShareDeploymentPersistenceBindingKind.File;
  const sizeBytes = typeof source.sizeBytes === 'number'
    ? Math.max(0, Math.round(source.sizeBytes))
    : undefined;
  return {
    appPath,
    dataPath,
    kind,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

function sanitizeShareDeploymentPersistence(value: unknown): ShareDeploymentPersistence | undefined {
  if (value === undefined || value === null) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid service data settings.');
  }
  const source = value as Record<string, unknown>;
  const bindings = Array.isArray(source.bindings)
    ? source.bindings
        .slice(0, 8)
        .map(sanitizeShareDeploymentPersistenceBinding)
        .filter((binding): binding is ShareDeploymentPersistence['bindings'][number] => Boolean(binding))
    : [];
  return {
    enabled: Boolean(source.enabled) && bindings.length > 0,
    provider: ShareDeploymentPersistenceProvider.Filesystem,
    mountPath: sanitizeOptionalHtmlShareString(source.mountPath, 'mountPath', 256),
    quotaBytes: typeof source.quotaBytes === 'number' && source.quotaBytes > 0
      ? Math.round(source.quotaBytes)
      : undefined,
    bindings,
  };
}

function sanitizeShareDeploymentPort(value: unknown): number {
  const port = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('port must be a valid TCP port.');
  }
  return port;
}

function sanitizeShareDeploymentPersistenceUpdateMode(
  value: unknown,
): ShareDeploymentPersistenceUpdateMode {
  if (value === undefined || value === ShareDeploymentPersistenceUpdateMode.Preserve) {
    return ShareDeploymentPersistenceUpdateMode.Preserve;
  }
  if (value === ShareDeploymentPersistenceUpdateMode.Replace) {
    return ShareDeploymentPersistenceUpdateMode.Replace;
  }
  throw new Error('persistenceUpdateMode must be preserve or replace.');
}

function formatShareDeploymentAccessSyncError(
  failures: ShareDeploymentAccessSyncFailure[],
): string | undefined {
  if (failures.length === 0) return undefined;
  const message = failures
    .map(failure => failure.error || (
      failure.operation === ShareDeploymentAccessSyncOperation.AccessMode
        ? t('htmlShareAccessModeUpdateFailed')
        : t('htmlShareStatusUpdateFailed')
    ))
    .join('; ');
  return t('nodeDeploymentAccessStatusApplyFailed', { message });
}

function sanitizeShareDeploymentCreateNodeInput(input: unknown): ShareDeploymentCreateNodeInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid node deployment request.');
  }
  const source = input as Record<string, unknown>;
  return {
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    artifactId: sanitizeHtmlShareString(source.artifactId, 'artifactId', 128),
    title: sanitizeHtmlShareTitle(source.title),
    localServiceUrl: sanitizeHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
    projectDirectory: sanitizeHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    accessMode: sanitizeHtmlShareAccessMode(source.accessMode, HtmlShareAccessMode.Code),
    previousAccessMode: sanitizeHtmlShareAccessMode(source.previousAccessMode),
    nodeVersion: sanitizeHtmlShareString(source.nodeVersion, 'nodeVersion', 32),
    installCommand: sanitizeOptionalShareDeploymentCommand(source.installCommand, 'installCommand'),
    buildCommand: sanitizeOptionalShareDeploymentCommand(source.buildCommand, 'buildCommand'),
    startCommand: sanitizeOptionalShareDeploymentCommand(source.startCommand, 'startCommand'),
    port: sanitizeShareDeploymentPort(source.port),
    persistence: sanitizeShareDeploymentPersistence(source.persistence),
    persistenceUpdateMode: sanitizeShareDeploymentPersistenceUpdateMode(
      source.persistenceUpdateMode,
    ),
    targetShareStatus:
      sanitizeHtmlShareConfigurableStatus(source.targetShareStatus) ?? HtmlShareStatus.Live,
    quotaReservationId: sanitizeOptionalHtmlShareString(
      source.quotaReservationId,
      'quotaReservationId',
      64,
    ),
  };
}

function sanitizeShareDeploymentGetByLocalServiceInput(
  input: unknown,
): ShareDeploymentGetByLocalServiceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid deployment lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    sessionId: sanitizeHtmlShareString(source.sessionId, 'sessionId', 128),
    localServiceUrl: sanitizeHtmlShareString(source.localServiceUrl, 'localServiceUrl', 2048),
    projectDirectory: sanitizeOptionalHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
  };
}

function sanitizeShareDeploymentSelectPersistencePathInput(
  input: unknown,
): ShareDeploymentSelectPersistencePathInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid service data path selection request.');
  }
  const source = input as Record<string, unknown>;
  if (
    source.kind !== ShareDeploymentPersistenceBindingKind.Directory &&
    source.kind !== ShareDeploymentPersistenceBindingKind.File
  ) {
    throw new Error('Invalid service data path kind.');
  }
  return {
    projectDirectory: sanitizeHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    kind: source.kind,
  };
}

function sanitizeShareDeploymentPersistenceDeploymentIdInput(value: unknown): string {
  return sanitizeHtmlShareString(value, 'deploymentId', 128);
}

function sanitizeShareDeploymentDownloadPersistenceInput(
  input: unknown,
): ShareDeploymentDownloadPersistenceInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid service data download request.');
  }
  const source = input as Record<string, unknown>;
  return {
    deploymentId: sanitizeShareDeploymentPersistenceDeploymentIdInput(source.deploymentId),
    projectDirectory: sanitizeOptionalHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
    shareId: sanitizeOptionalHtmlShareString(source.shareId, 'shareId', 128),
  };
}

const SHARE_DEPLOYMENT_PERSISTENCE_EXCLUDED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.output',
]);

function isSensitiveShareDeploymentPersistenceFileName(fileName: string): boolean {
  const normalized = fileName.trim().toLowerCase();
  return normalized === '.env' ||
    normalized.startsWith('.env.') ||
    /(?:^|[-_.])(secret|credential|credentials|token|private[-_.]?key)(?:[-_.]|$)/i.test(fileName);
}

async function estimateShareDeploymentPersistencePathBytes(filePath: string): Promise<number | undefined> {
  const maxVisited = 2000;
  let visited = 0;
  let total = 0;
  async function visit(currentPath: string): Promise<void> {
    if (visited >= maxVisited) return;
    visited += 1;
    const stats = await fs.promises.lstat(currentPath);
    if (stats.isSymbolicLink()) return;
    if (stats.isFile()) {
      total += stats.size;
      return;
    }
    if (!stats.isDirectory()) return;
    const entries = await fs.promises.readdir(currentPath);
    await Promise.all(entries.map(entry => visit(path.join(currentPath, entry))));
  }
  try {
    await visit(filePath);
    return total;
  } catch {
    return undefined;
  }
}

async function buildShareDeploymentPersistenceBindingFromPath(
  projectDirectory: string,
  selectedPath: string,
): Promise<ShareDeploymentPersistence['bindings'][number]> {
  const projectRoot = await fs.promises.realpath(projectDirectory);
  const targetPath = await fs.promises.realpath(selectedPath);
  const relativePath = path.relative(projectRoot, targetPath).replace(/\\/g, '/');
  if (
    !relativePath ||
    relativePath === '.' ||
    relativePath.startsWith('../') ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error('Selected service data must be inside the project directory.');
  }
  const segments = relativePath.split('/').filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some(segment => SHARE_DEPLOYMENT_PERSISTENCE_EXCLUDED_SEGMENTS.has(segment)) ||
    segments.some(segment => segment === '..' || segment.startsWith('.env'))
  ) {
    throw new Error('Selected service data path is not supported.');
  }
  const stats = await fs.promises.lstat(targetPath);
  if (stats.isSymbolicLink()) {
    throw new Error('Symbolic links cannot be used as service data.');
  }
  const kind = stats.isDirectory()
    ? ShareDeploymentPersistenceBindingKind.Directory
    : stats.isFile()
      ? ShareDeploymentPersistenceBindingKind.File
      : null;
  if (!kind) {
    throw new Error('Selected service data must be a file or directory.');
  }
  if (
    kind === ShareDeploymentPersistenceBindingKind.File &&
    isSensitiveShareDeploymentPersistenceFileName(path.basename(targetPath))
  ) {
    throw new Error('Selected service data path is not supported.');
  }
  const sizeBytes = await estimateShareDeploymentPersistencePathBytes(targetPath);
  return {
    appPath: relativePath,
    dataPath: relativePath,
    kind,
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
  };
}

function sanitizeShellGetBrowserAppsInput(input: unknown): ShellGetBrowserAppsInput {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid browser app lookup request.');
  }
  const source = input as Record<string, unknown>;
  return {
    projectDirectory: sanitizeOptionalHtmlShareString(source.projectDirectory, 'projectDirectory', 4096),
  };
}

function buildArtifactShareClientSourceKey(options: HtmlShareGetByArtifactFileInput): string {
  if (options.filePath) {
    return buildArtifactFileClientSourceKey(options.sourceType, options.filePath);
  }
  if (!options.sessionId || !options.artifactId) {
    throw new Error('Artifact share source key is missing.');
  }
  return buildArtifactIdentityClientSourceKey(
    options.sourceType,
    options.sessionId,
    options.artifactId,
  );
}

const cleanHtmlTitle = (value: string): string =>
  value.replace(/\s+/g, ' ').trim().slice(0, LOCAL_WEB_SERVICE_TITLE_MAX_LENGTH);

const extractHtmlTitle = (html: string): string => {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return '';
  return cleanHtmlTitle(
    // Decode &amp; last so "&amp;lt;" becomes "&lt;" rather than "<".
    match[1]
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&'),
  );
};

const probeLocalWebService = async (port: number): Promise<LocalWebService | null> => {
  const url = `http://localhost:${port}/`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LOCAL_WEB_SERVICE_PROBE_TIMEOUT_MS);

  try {
    const response = await session.defaultSession.fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('text/html')) {
      return null;
    }

    const html = await response.text();
    const title = extractHtmlTitle(html) || `localhost:${port}`;
    return {
      id: `localhost:${port}`,
      title,
      url,
      host: 'localhost',
      port,
      online: true,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
};

const sanitizeLocalWebServicePorts = (ports: unknown): number[] => {
  if (!Array.isArray(ports)) return [];
  return Array.from(
    new Set(
      ports
        .filter((port): port is number => Number.isInteger(port) && port > 0 && port <= 65535)
        .slice(0, IPC_MAX_ITEMS),
    ),
  );
};

function sanitizeOptionalPatchValue(
  value: unknown,
  maxChars = IPC_STRING_MAX_CHARS,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error('Session patch value must be a string or null.');
  }
  const trimmed = value.trim();
  if (trimmed.length > maxChars) {
    throw new Error('Session patch value is too long.');
  }
  return trimmed;
}

function sanitizeOpenClawSessionPatch(input: unknown): OpenClawSessionPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid session patch payload.');
  }

  const source = input as Record<string, unknown>;
  const patch: OpenClawSessionPatch = {};

  const model = sanitizeOptionalPatchValue(source.model);
  if (model !== undefined) patch.model = model;

  const thinkingLevel = sanitizeOptionalPatchValue(source.thinkingLevel);
  if (thinkingLevel !== undefined) {
    if (thinkingLevel !== null && thinkingLevel !== '' && !parseModelThinkingLevel(thinkingLevel)) {
      throw new Error('Unsupported session thinking level.');
    }
    patch.thinkingLevel = thinkingLevel;
  }

  const reasoningLevel = sanitizeOptionalPatchValue(source.reasoningLevel);
  if (reasoningLevel !== undefined) patch.reasoningLevel = reasoningLevel;

  const elevatedLevel = sanitizeOptionalPatchValue(source.elevatedLevel);
  if (elevatedLevel !== undefined) patch.elevatedLevel = elevatedLevel;

  const responseUsage = sanitizeOptionalPatchValue(source.responseUsage);
  if (responseUsage !== undefined)
    patch.responseUsage = responseUsage as OpenClawSessionPatch['responseUsage'];

  const sendPolicy = sanitizeOptionalPatchValue(source.sendPolicy);
  if (sendPolicy !== undefined) patch.sendPolicy = sendPolicy as OpenClawSessionPatch['sendPolicy'];

  if (Object.keys(patch).length === 0) {
    throw new Error('Session patch is empty.');
  }

  return patch;
}

const sanitizeExportFileName = (value: string): string => {
  const sanitized = value.replace(INVALID_FILE_NAME_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  return sanitized || 'cowork-session';
};

const resolveDefaultAgentModelRef = (): string => {
  const apiResolution = resolveRawApiConfig();
  const config = apiResolution.config;
  if (!config?.model?.trim()) {
    return '';
  }

  return buildProviderSelection({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    modelId: config.model.trim(),
    apiType: config.apiType,
    providerName: apiResolution.providerMetadata?.providerName,
    authType: apiResolution.providerMetadata?.authType,
    codingPlanEnabled: apiResolution.providerMetadata?.codingPlanEnabled,
    supportsImage: apiResolution.providerMetadata?.supportsImage,
    modelName: apiResolution.providerMetadata?.modelName,
  }).primaryModel;
};

const buildAvailableOpenClawProviders = (): Record<string, { models: Array<{ id: string }> }> => {
  const providerMap: Record<string, { models: Array<{ id: string }> }> = {};

  for (const provider of resolveAllEnabledProviderConfigs()) {
    for (const model of provider.models) {
      const selection = buildProviderSelection({
        apiKey: provider.apiKey,
        baseURL: provider.baseURL,
        modelId: model.id,
        apiType: provider.apiType,
        providerName: provider.providerName,
        authType: provider.authType,
        codingPlanEnabled: provider.codingPlanEnabled,
        supportsImage: model.supportsImage,
        modelName: model.name,
      });

      if (!providerMap[selection.providerId]) {
        providerMap[selection.providerId] = { models: [] };
      }
      if (
        !providerMap[selection.providerId].models.some(
          entry => entry.id === selection.sessionModelId,
        )
      ) {
        providerMap[selection.providerId].models.push({ id: selection.sessionModelId });
      }
    }
  }

  const serverModelIds = getAllServerModelMetadata()
    .map(model => model.modelId.trim())
    .filter(Boolean);
  if (serverModelIds.length > 0) {
    const serverProvider = providerMap[OpenClawProviderId.LobsteraiServer]
      ?? { models: [] };
    for (const modelId of serverModelIds) {
      if (!serverProvider.models.some(model => model.id === modelId)) {
        serverProvider.models.push({ id: modelId });
      }
    }
    providerMap[OpenClawProviderId.LobsteraiServer] = serverProvider;
  }

  return providerMap;
};

const openClawConfigHasServerModels = (modelIds: string[]): boolean => {
  const normalizedModelIds = modelIds.map(modelId => modelId.trim()).filter(Boolean);
  if (normalizedModelIds.length === 0) return true;
  const available = buildAvailableOpenClawProviders()[OpenClawProviderId.LobsteraiServer]?.models ?? [];
  const configuredModelIds = new Set(available.map(m => m.id.trim()).filter(Boolean));
  return normalizedModelIds.every(modelId => configuredModelIds.has(modelId));
};

const normalizeOpenClawModelRef = (modelRef: string): string => {
  const normalized = modelRef.trim();
  if (!normalized) return normalized;

  const qualification = resolveQualifiedAgentModelRef({
    agentModel: normalized,
    availableProviders: buildAvailableOpenClawProviders(),
  });

  return qualification.status === 'qualified' ? qualification.primaryModel : normalized;
};

const sanitizeAttachmentFileName = (value?: string): string => {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return 'attachment';
  const fileName = path.basename(raw);
  const sanitized = fileName.replace(INVALID_FILE_NAME_PATTERN, ' ').replace(/\s+/g, ' ').trim();
  return sanitized || 'attachment';
};

const inferAttachmentExtension = (fileName: string, mimeType?: string): string => {
  const fromName = path.extname(fileName).toLowerCase();
  if (fromName) {
    return fromName;
  }
  if (typeof mimeType === 'string') {
    const normalized = mimeType.toLowerCase().split(';')[0].trim();
    return MIME_EXTENSION_MAP[normalized] ?? '';
  }
  return '';
};

const resolveInlineAttachmentDir = (cwd?: string): string => {
  const trimmed = typeof cwd === 'string' ? cwd.trim() : '';
  if (trimmed) {
    const resolved = path.resolve(trimmed);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return path.join(resolved, COWORK_TEMP_DIR_NAME, COWORK_TEMP_ATTACHMENTS_DIR_NAME, 'manual');
    }
  }
  return path.join(app.getPath('temp'), 'lobsterai', 'attachments');
};

const ensurePngFileName = (value: string): string => {
  return value.toLowerCase().endsWith('.png') ? value : `${value}.png`;
};

const ensureZipFileName = (value: string): string => {
  return value.toLowerCase().endsWith('.zip') ? value : `${value}.zip`;
};

const padTwoDigits = (value: number): string => value.toString().padStart(2, '0');

const buildLogExportFileName = (): string => {
  const now = new Date();
  const datePart = `${now.getFullYear()}${padTwoDigits(now.getMonth() + 1)}${padTwoDigits(now.getDate())}`;
  const timePart = `${padTwoDigits(now.getHours())}${padTwoDigits(now.getMinutes())}${padTwoDigits(now.getSeconds())}`;
  return `lobsterai-logs-${datePart}-${timePart}.zip`;
};

const truncateIpcString = (value: string, maxChars: number): string => {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n...[truncated in main IPC forwarding]`;
};

const sanitizeIpcPayload = (value: unknown, depth = 0, seen?: WeakSet<object>): unknown => {
  const localSeen = seen ?? new WeakSet<object>();
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'undefined'
  ) {
    return value;
  }
  if (typeof value === 'string') {
    return truncateIpcString(value, IPC_STRING_MAX_CHARS);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'function') {
    return '[function]';
  }
  if (depth >= IPC_MAX_DEPTH) {
    return '[truncated-depth]';
  }
  if (Array.isArray(value)) {
    const result = value
      .slice(0, IPC_MAX_ITEMS)
      .map(entry => sanitizeIpcPayload(entry, depth + 1, localSeen));
    if (value.length > IPC_MAX_ITEMS) {
      result.push(`[truncated-items:${value.length - IPC_MAX_ITEMS}]`);
    }
    return result;
  }
  if (typeof value === 'object') {
    if (localSeen.has(value as object)) {
      return '[circular]';
    }
    localSeen.add(value as object);
    const entries = Object.entries(value as Record<string, unknown>);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of entries.slice(0, IPC_MAX_KEYS)) {
      result[key] = sanitizeIpcPayload(entry, depth + 1, localSeen);
    }
    if (entries.length > IPC_MAX_KEYS) {
      result.__truncated_keys__ = entries.length - IPC_MAX_KEYS;
    }
    return result;
  }
  return String(value);
};

const sanitizeCoworkMessageForIpc = (message: unknown): unknown => {
  if (!message || typeof message !== 'object') {
    return message;
  }
  const messageRecord = message as { metadata?: unknown; content?: unknown };

  // Preserve image metadata as-is; previews are already size-bounded, while
  // legacy imageAttachments may contain historical base64 payloads.
  // Browser annotations nest deeper than IPC_MAX_DEPTH (screenshot/anchor sit
  // at depth 5), so re-normalize them instead of generic depth truncation;
  // normalizeBrowserAnnotationBatches enforces its own count/length bounds.
  let sanitizedMetadata: unknown;
  if (messageRecord.metadata && typeof messageRecord.metadata === 'object') {
    const {
      imageAttachments,
      imageAttachmentPreviews,
      browserAnnotations,
      ...rest
    } = messageRecord.metadata as Record<string, unknown>;
    const sanitizedRest = sanitizeIpcPayload(rest) as Record<string, unknown> | undefined;
    const sanitizedBrowserAnnotations = Array.isArray(browserAnnotations) && browserAnnotations.length > 0
      ? normalizeBrowserAnnotationBatches(browserAnnotations)
      : [];
    sanitizedMetadata = {
      ...(sanitizedRest && typeof sanitizedRest === 'object' ? sanitizedRest : {}),
      ...(Array.isArray(imageAttachments) && imageAttachments.length > 0
        ? { imageAttachments }
        : {}),
      ...(Array.isArray(imageAttachmentPreviews) && imageAttachmentPreviews.length > 0
        ? { imageAttachmentPreviews }
        : {}),
      ...(sanitizedBrowserAnnotations.length > 0
        ? { browserAnnotations: sanitizedBrowserAnnotations }
        : {}),
    };
  } else {
    sanitizedMetadata = undefined;
  }

  return {
    ...message,
    content:
      typeof messageRecord.content === 'string'
        ? truncateIpcString(messageRecord.content, IPC_MESSAGE_CONTENT_MAX_CHARS)
        : '',
    metadata: sanitizedMetadata,
  };
};

const sanitizePermissionRequestForIpc = (request: unknown): unknown => {
  if (!request || typeof request !== 'object') {
    return request;
  }
  const requestRecord = request as { toolInput?: unknown };
  return {
    ...request,
    toolInput: sanitizeIpcPayload(requestRecord.toolInput ?? {}),
  };
};

type CaptureRect = { x: number; y: number; width: number; height: number };

const normalizeCaptureRect = (rect?: Partial<CaptureRect> | null): CaptureRect | null => {
  if (!rect) return null;
  const normalized = {
    x: Math.max(0, Math.round(typeof rect.x === 'number' ? rect.x : 0)),
    y: Math.max(0, Math.round(typeof rect.y === 'number' ? rect.y : 0)),
    width: Math.max(0, Math.round(typeof rect.width === 'number' ? rect.width : 0)),
    height: Math.max(0, Math.round(typeof rect.height === 'number' ? rect.height : 0)),
  };
  return normalized.width > 0 && normalized.height > 0 ? normalized : null;
};

const checkTaskWorkingDirectory = (workingDirectory: string): CoworkWorkingDirectoryCheck =>
  checkCoworkWorkingDirectory(workingDirectory, {
    recreatableDirectories: [getDefaultCoworkProjectDirectory()],
  });

const getWorkingDirectoryUnavailableResponse = ({ issue, directory }: CoworkWorkingDirectoryProblem) => {
  console.warn(`[Cowork] working directory check failed (${issue}): ${directory}`);
  const error = issue === CoworkWorkingDirectoryIssue.DriveRoot
    ? t('coworkWorkingDirectoryDriveRoot', { path: directory, example: path.win32.join(directory, 'Projects') })
    : issue === CoworkWorkingDirectoryIssue.NotDirectory
      ? t('coworkWorkingDirectoryNotFolder', { path: directory })
      : t('coworkWorkingDirectoryMissing', { path: directory });
  return { success: false, code: CoworkSessionErrorCode.WorkingDirectoryUnavailable, error };
};

const getDefaultExportImageName = (defaultFileName?: string): string => {
  const normalized =
    typeof defaultFileName === 'string' && defaultFileName.trim()
      ? defaultFileName.trim()
      : `cowork-session-${Date.now()}`;
  return ensurePngFileName(sanitizeExportFileName(normalized));
};

const savePngWithDialog = async (
  webContents: WebContents,
  pngData: Buffer,
  defaultFileName?: string,
): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> => {
  const defaultName = getDefaultExportImageName(defaultFileName);
  // Automation hook: end-to-end tests cannot drive the native save dialog, so
  // an explicit directory override saves the PNG directly.
  const autosaveDir = process.env.LOBSTERAI_EXPORT_IMAGE_AUTOSAVE_DIR;
  if (autosaveDir) {
    const outputPath = ensurePngFileName(path.join(autosaveDir, defaultName));
    await fs.promises.mkdir(autosaveDir, { recursive: true });
    await fs.promises.writeFile(outputPath, pngData);
    return { success: true, canceled: false, path: outputPath };
  }
  const ownerWindow = BrowserWindow.fromWebContents(webContents);
  const saveOptions = {
    title: 'Export Session Image',
    defaultPath: path.join(app.getPath('downloads'), defaultName),
    filters: [{ name: 'PNG Image', extensions: ['png'] }],
  };
  const saveResult = ownerWindow
    ? await dialog.showSaveDialog(ownerWindow, saveOptions)
    : await dialog.showSaveDialog(saveOptions);

  if (saveResult.canceled || !saveResult.filePath) {
    return { success: true, canceled: true };
  }

  const outputPath = ensurePngFileName(saveResult.filePath);
  await fs.promises.writeFile(outputPath, pngData);
  return { success: true, canceled: false, path: outputPath };
};

const developmentLaunchContext = resolveDevelopmentLaunchContext({
  isPackaged: app.isPackaged,
  environment: process.env,
  userDataDirArgument: app.commandLine.getSwitchValue(DevelopmentProtocolSwitch.UserDataDir),
  startUrlArgument: app.commandLine.getSwitchValue(DevelopmentProtocolSwitch.StartUrl),
});

const configureUserDataPath = (): void => {
  const appDataPath = app.getPath('appData');
  const preferredUserDataPath = resolveDesktopUserDataDirectory(
    appDataPath, APP_NAME, process.execPath, developmentLaunchContext.userDataDir,
  );
  const currentUserDataPath = app.getPath('userData');

  if (currentUserDataPath !== preferredUserDataPath) {
    app.setPath('userData', preferredUserDataPath);
    console.log(`[Main] userData path updated: ${currentUserDataPath} -> ${preferredUserDataPath}`);
  }
};

configureUserDataPath();
let startupDataMigrationRestoreResult: DataMigrationLastRestoreResult | null = null;
try {
  startupDataMigrationRestoreResult = performPendingDataMigrationRestoreSync({
    appDataPath: app.getPath('appData'), safeStorage,
    userDataPath: app.getPath('userData'),
    rollbackRootPath: path.join(app.getPath('appData'), `${APP_NAME}-migration-rollbacks`),
    defaultWorkingDirectory: getDefaultCoworkProjectDirectory(),
  });
} catch (error) {
  console.error('[DataMigration] pending restore failed before logger initialization:', error);
}
initLogger();
if (startupDataMigrationRestoreResult) {
  const status = startupDataMigrationRestoreResult.status;
  console.log(`[DataMigration] pending restore finished with status ${status}`);
}

const isDev = developmentLaunchContext.isDev;
const isLinux = process.platform === 'linux';
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const DEV_SERVER_URL = developmentLaunchContext.serverUrl;
const shouldOpenDevTools =
  isDev && (
    process.env.ELECTRON_OPEN_DEVTOOLS === '1'
    || process.env.ELECTRON_OPEN_DEVTOOLS === 'true'
  );
const enableVerboseLogging =
  process.env.ELECTRON_ENABLE_LOGGING === '1' || process.env.ELECTRON_ENABLE_LOGGING === 'true';
const disableGpu =
  process.env.LOBSTERAI_DISABLE_GPU === '1' ||
  process.env.LOBSTERAI_DISABLE_GPU === 'true' ||
  process.env.ELECTRON_DISABLE_GPU === '1' ||
  process.env.ELECTRON_DISABLE_GPU === 'true';
const reloadOnChildProcessGone =
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === '1' ||
  process.env.ELECTRON_RELOAD_ON_CHILD_PROCESS_GONE === 'true';
const TITLEBAR_HEIGHT = 48;
const TITLEBAR_COLORS = {
  dark: { color: '#0F1117', symbolColor: '#E4E5E9' },
  // Align light title bar with app light surface-muted tone to reduce visual contrast.
  light: { color: '#F5F5F5', symbolColor: '#1A1A1A' },
} as const;

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const normalizeWindowsShellPath = (inputPath: string): string => {
  const trimmed = inputPath.trim();
  if (!trimmed) return inputPath;

  let normalized = trimmed;
  if (/^(?:file|localfile):\/\//i.test(normalized)) {
    normalized = safeDecodeURIComponent(normalized.replace(/^(?:file|localfile):\/\//i, ''));
  }

  if (!isWindows) {
    return normalized;
  }

  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }

  const unixDriveMatch = normalized.match(/^[/\\]([A-Za-z])[/\\](.+)$/);
  if (unixDriveMatch) {
    const drive = unixDriveMatch[1].toUpperCase();
    const rest = unixDriveMatch[2].replace(/[/\\]+/g, '\\');
    return `${drive}:\\${rest}`;
  }

  if (/^[A-Za-z]:[/\\]/.test(normalized)) {
    const drive = normalized[0].toUpperCase();
    const rest = normalized.slice(1).replace(/\//g, '\\');
    return `${drive}${rest}`;
  }

  return normalized;
};

// 配置应用
// Linux/Windows 禁用 Chromium 沙箱：桌面应用渲染自有代码，风险可控；
// Windows 下以管理员运行时沙箱无法降权会导致 GPU 进程启动失败 (error_code=18)
if (isLinux || isWindows) {
  app.commandLine.appendSwitch('no-sandbox');
}
if (isLinux) {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}
if (disableGpu) {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  // 禁用硬件加速
  app.disableHardwareAcceleration();
}
if (enableVerboseLogging) {
  app.commandLine.appendSwitch('enable-logging');
  app.commandLine.appendSwitch('v', '1');
}

// 配置网络服务
app.on('ready', () => {
  // 配置网络服务重启策略
  app.configureHostResolver({
    enableBuiltInResolver: true,
    secureDnsMode: 'off',
  });
});

// 添加错误处理
app.on('render-process-gone', (_event, webContents, details) => {
  if (isWorkbenchPreviewContents(webContents)) return;
  console.error('Render process gone:', details);
  const shouldReload =
    details.reason === 'crashed' ||
    details.reason === 'killed' ||
    details.reason === 'oom' ||
    details.reason === 'launch-failed' ||
    details.reason === 'integrity-failure';
  if (shouldReload) {
    scheduleReload(`render-process-gone (${details.reason})`, webContents);
  }
});

app.on('child-process-gone', (_event, details) => {
  console.error('Child process gone:', details);
  if (reloadOnChildProcessGone && (details.type === 'GPU' || details.type === 'Utility')) {
    scheduleReload(`child-process-gone (${details.type}/${details.reason})`);
  }
});

// 处理未捕获的异常
process.on('uncaughtException', error => {
  console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', error => {
  console.error('Unhandled Rejection:', error);
});

process.on('exit', code => {
  console.log(`[Main] Process exiting with code: ${code}`);
});

let store: SqliteStore | null = null;
let coworkStore: CoworkStore | null = null;
let resolveVirtualModelPresetForSession:
  | ((sessionId: string, presetId: ModelPresetId, persistBinding?: boolean | (() => void)) => Promise<string | null>)
  | null = null;
let resolveVirtualModelPresetForSync:
  | ((presetId: ModelPresetId, models: ServerModelMetadataInput[]) => Promise<string | null>)
  | null = null;
let createRealtimeAsrSessionForIm:
  | ((options?: AsrRealtimeSessionRequest) => Promise<AsrRealtimeSessionResult>)
  | null = null;
let imCommandModelBridge: {
  hasAuth: () => boolean;
  listPresets: () => Promise<AvailableModelPreset[]>;
  loadServerModels: () => Promise<ImServerModelInput[]>;
  choosePreset: (
    sessionId: string,
    presetId: ModelPresetId,
    context: ImCommandExecutionContext,
  ) => Promise<CoworkSession | null>;
  patchSessionModel: (
    sessionId: string,
    rawModel: string,
    context: ImCommandExecutionContext,
  ) => Promise<CoworkSession>;
} | null = null;

let dshBootstrap: DshBootstrap | null = null;
let rightSidebarSlots: RightSidebarSlotController | null = null;
let processMemoryMonitor: ProcessMemoryMonitor | null = null;
let coworkEngineRouter: CoworkEngineRouter | null = null;
let agentBrowserHost: AgentBrowserHost | null = null;
let externalBrowserHost: ExternalBrowserHost | null = null;
let webSearchHost: WebSearchHost | null = null;
let browserCredentialService: BrowserCredentialService | null = null;
let browserCredentialApprovalService: BrowserCredentialApprovalService | null = null;
let skillManager: SkillManager | null = null;
let unsubscribeSkillConfigSync: (() => void) | undefined;
let mcpRuntime: McpRuntime | null = null;
let teamMcp: TeamMcpStore | undefined;
const officeEditing = new OfficeEditing(MAIN_OFFICE_FORMATS);
let pdfPanelBridge: PdfPanelBridge | null = null;
let dshPdfPluginClient: DshPdfPluginClient | null = null;
const getDshPdfPluginClient = (): DshPdfPluginClient => {
  if (!dshPdfPluginClient) {
    dshPdfPluginClient = new DshPdfPluginClient({
      getTransport: () => dshBootstrap?.hostManager ?? null,
    });
  }
  return dshPdfPluginClient;
};
let skinRuntimeController: SkinRuntimeController | null = null;
let imGatewayManager: IMGatewayManager | null = null;
let imInboundHandler: DshImInboundHandler | undefined;
let prepareImMediaTurn: DshImInboundHandlerDeps['prepareMediaTurn'];
let storeInitPromise: Promise<SqliteStore> | null = null;
let cachedSubscriptionStatus: string = AuthSubscriptionStatus.Free;
let cachedMediaGenerationEntitled = false;
let coworkRuntimeForwarderBound = false;
const coworkTurnErrorFallback = new CoworkTurnErrorFallbackTracker();
let preventSleepBlockerId: number | null = null;
let remoteSessionCommands: SessionCommandService | null = null;
let remoteSettingsController: RemoteSettingsController | null = null;
let appUpdateCoordinator: AppUpdateCoordinator | null = null;
let resolveAppUpdateGraySession: () => AppUpdateGraySession | null = () => null;
let mainLogReporter: MainLogReporter | null = null;
let libraryIndexService: LibraryIndexService | null = null;
let prepareRemoteFileRun: ((sessionId: string, cwd: string) => Promise<void>) | null = null;
let captureRemoteDeliveryFileAccess: ((filePath: string) => { assertAllowed(): void }) | null = null;
let unsubscribeLibrarySessionChanges: (() => void) | null = null;
let resolvedAuthAccessPolicy: AuthAccessPolicy = AuthAccessPolicy.LoginRequired;
let resolvedCloudSyncDefaultPolicy: CloudSyncDefaultPolicy = CloudSyncDefaultPolicy.LegacyDefaultOff;
let lastAuthGateSessionChangeReason: AuthSessionChangeReason | null = null;
let authGateLifecycle: AuthGateLifecycleCoordinator | null = null;

const getAuthAccessState = (): AuthAccessState => {
  if (!store) {
    const loginRequired = resolvedAuthAccessPolicy === AuthAccessPolicy.LoginRequired;
    return {
      policy: resolvedAuthAccessPolicy,
      loginRequired,
      blocked: loginRequired,
      reason: loginRequired ? AuthGateReason.FirstRun : null,
    };
  }
  const enterpriseConfig = store.get<{ ui?: Record<string, string> }>('enterprise_config');
  return evaluateAuthAccessState({
    policy: resolvedAuthAccessPolicy,
    enterpriseLoginHidden: enterpriseConfig?.ui?.login === 'hide',
    hasCredentials: Boolean(store.get(AccountStoreKey.Tokens)),
    lastSessionChangeReason: lastAuthGateSessionChangeReason,
    privacyAgreed: store.get<boolean>('privacy_agreed') === true,
  });
};

const isAuthGateBlocked = (): boolean => getAuthAccessState().blocked;

const emitAuthAccessStateChanged = (): void => {
  const nextState = getAuthAccessState();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send(AuthIpcChannel.AccessStateChanged, nextState);
    }
  }
};

function setPreventSleepBlockerEnabled(enabled: boolean): void {
  if (enabled) {
    if (preventSleepBlockerId === null || !powerSaveBlocker.isStarted(preventSleepBlockerId)) {
      preventSleepBlockerId = powerSaveBlocker.start(PowerSaveBlockerType.PreventAppSuspension);
    }
    return;
  }

  if (preventSleepBlockerId !== null && powerSaveBlocker.isStarted(preventSleepBlockerId)) {
    powerSaveBlocker.stop(preventSleepBlockerId);
  }
  preventSleepBlockerId = null;
}

const initStore = async (): Promise<SqliteStore> => {
  if (!storeInitPromise) {
    if (!app.isReady()) {
      throw new Error('Store accessed before app is ready.');
    }
    // better-sqlite3 opens the database synchronously, so Promise.resolve() resolves
    // immediately. The timeout acts as a safety net for unexpected OS-level
    // blocking during store initialization and recovery.
    storeInitPromise = Promise.race([
      SqliteStore.create(app.getPath('userData')),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Store initialization timed out after 15s')), 15_000),
      ),
    ]);
  }
  return storeInitPromise;
};

const getStore = (): SqliteStore => {
  if (!store) {
    throw new Error('Store not initialized. Call initStore() first.');
  }
  return store;
};

// Defaults to enabled, including when the store is not ready yet (a quit
// during startup), so the safer behavior wins whenever the setting is unknown.
const isAppQuitConfirmationEnabled = (): boolean => {
  try {
    return getStore().get<boolean>(APP_QUIT_CONFIRMATION_STORE_KEY) !== false;
  } catch (error) {
    console.warn('[AppQuit] failed to read quit confirmation setting, keeping it enabled:', error);
    return true;
  }
};

const neteaseMailDesktop = createNeteaseMailDesktop({
  getRuntime: () => getMcpRuntime(), getStore: () => getCoworkStore(),
  getManager: () => dshBootstrap?.mcpOAuthManager ?? null,
  getAdapter: () => dshBootstrap?.runtimeAdapter,
  sync: options => syncOpenClawConfig(options),
});

const getDshBootstrap = (): DshBootstrap => {
  if (!dshBootstrap) {
    const userDataDir = app.getPath('userData');
    const storeInstance = getCoworkStore();
    dshBootstrap = new DshBootstrap({
      onMcpOAuthNeedsReauth: ids => teamMcp?.needsReauth(ids),
      cuaAccount: () => getBrowserAccountScope(),
      resolvePopoScheduleGroup: (sessionId, group) => imInboundHandler?.resolvePopoScheduleGroup(sessionId, group),
      resolveActiveImScheduleDelivery: (sessionId) => imInboundHandler?.resolveActiveImScheduleDelivery(sessionId),
      toolProviders: [
        createFeishuHistoryToolProvider(
          sessionId => imInboundHandler?.getFeishuHistory(sessionId),
          () => getDshBootstrap().channelsBridge,
        ),
        createDshRemoteAgentSettingsProvider(),
        createDshBrowserCredentialProvider({
          session: id => canViewCoworkSession(id) ? getCoworkStore().getSession(id, 0) : null,
          turnSignal: id => dshBootstrap?.runtimeAdapter.getActiveTurnSignal(id),
          execute: (request, sessionId) => getAgentBrowserHost().handleToolRequest(request, sessionId),
        }),
        createDshBrowserToolProvider({
          execute: request => {
            const browser = getBrowserWebAccessConfig().displayMode === BrowserDisplayMode.External
              ? getExternalBrowserHost()
              : getAgentBrowserHost();
            return browser.handleToolRequest(request);
          },
        }),
        createDshOfficeToolProvider(officeEditing),
        neteaseMailDesktop.host,
        createDshMediaGenerationProvider(
          request => getMcpRuntime().executeMediaGeneration(request),
          sessionId => dshBootstrap?.runtimeAdapter.getActiveTurnSignal(sessionId),
        ),
        createDshSkillInstallProvider({
          manager: () => getSkillManager(),
          session: id => {
            const session = storeInstance.getSession(id, 0);
            return session ? { cwd: session.cwd, userMessage: storeInstance.getLatestUserMessage(id)?.content } : null;
          },
          ask: getMcpRuntime().askUserInternal.bind(getMcpRuntime()),
        }),
        createDshAgentRulesProvider({
          getAgent: agentId => getAgentManager().getAgent(agentId),
          updateAgent: (agentId, updates) => getAgentManager().updateAgent(agentId, updates),
          resolveWorkspaceDir: agentId => getDshBootstrap().memoryService.getAgentWorkspaceDir(agentId),
          onAgentUpdated: () => {
            syncOpenClawConfig({ reason: 'agent-rules-updated' }).catch(err => {
              console.error('[DshBootstrap] config sync after agent-rules-updated failed:', err);
            });
            for (const win of BrowserWindow.getAllWindows()) {
              if (!win.isDestroyed()) {
                win.webContents.send(AgentIpcChannel.Changed);
              }
            }
          },
        }),
        createDshDecisionToolProvider({
          getConfig: () => readDecisionModelConfig(getStore()),
          fetch: (url, init) => session.defaultSession.fetch(url, init),
        }),
        createDshHtmlRenderProvider({
          resolveAllowedRoots: ({ coworkSessionId, agentId }) => {
            const roots: string[] = [];
            const coworkSession = coworkSessionId ? storeInstance.getSession(coworkSessionId, 0) : null;
            if (coworkSession?.cwd) roots.push(coworkSession.cwd);
            roots.push(path.join(userDataDir, 'workspaces', agentId || 'main'));
            return roots;
          },
          render: (jobs, signal) => renderHtmlFilesOffscreen(jobs, signal),
        }),
        createDshDeliverFileProvider({
          remote: storeInstance.remote,
          getSessionCwd: id => storeInstance.getSession(id, 0)?.cwd ?? null,
          getDesktopDir: () => { try { return app.getPath('desktop'); } catch { return null; } },
          getPermissionPreset: id => dshBootstrap?.runtimeAdapter.getEffectivePermissionPreset(id),
          isCloudSyncEnabled: () => remoteBridge?.canCaptureRemoteFiles() === true,
          userDataDir,
          access: filePath => {
            if (!captureRemoteDeliveryFileAccess) throw new Error(t('libraryFileUnavailable'));
            return captureRemoteDeliveryFileAccess(filePath);
          },
        }),
      ],
      deliveryWitnessHandler: createDshDeliveryWitnessHandler({
        remote: storeInstance.remote,
        getSessionCwd: id => storeInstance.getSession(id, 0)?.cwd ?? null,
        getDesktopDir: () => { try { return app.getPath('desktop'); } catch { return null; } },
        isCloudSyncEnabled: () => remoteBridge?.canCaptureRemoteFiles() === true,
        access: filePath => {
          if (!captureRemoteDeliveryFileAccess) throw new Error(t('libraryFileUnavailable'));
          return captureRemoteDeliveryFileAccess(filePath);
        },
      }),
      webSearchHandler: ({ query, maxResults, signal }) => (
        getWebSearchHost().search({ query, maxResults }, signal)
      ),
      hostIpcServer: getHostIpcServer(),
      userDataDir,
      db: getStore().getDatabase(),
      skillsDir: path.join(userDataDir, 'SKILLs'),
      emailConfigDir: getSkillManager().getEmailConfigDir(),
      reconcileSession: async id => await remoteSessionCommands?.reconcileSession(id) ?? false,
      coworkStore: {
        runSessionTransaction: operation => storeInstance.runSessionTransaction(operation),
        remote: storeInstance.remote,
        remoteCreationOwner: () => storeInstance.remoteCreationOwner(),
        desktopStopRoute: getServerApiBaseUrl,
        agentOwnership: storeInstance.agentOwnership,
        messageEdits: storeInstance.messageEdits,
        messageVersions: storeInstance.messageVersions,
        getSession: (sessionId, messageLimit) => storeInstance.getSession(sessionId, messageLimit),
        getClaudeSessionId: sessionId => storeInstance.getClaudeSessionId(sessionId),
        getSessionIdByClaudeSessionId: claudeSessionId => storeInstance.getSessionIdByClaudeSessionId(claudeSessionId),
        getLatestUserMessage: sessionId => storeInstance.getLatestUserMessage(sessionId),
        getTranscriptPageRows: storeInstance.getTranscriptPageRows.bind(storeInstance),
        getMessage: (sessionId, messageId) => storeInstance.getMessage(sessionId, messageId),
        hasStoredMessage: (messageId) => storeInstance.hasStoredMessage(messageId),
        suppressLegacyDshReimport: (dshSessionId, messageIds, sessionId) => (
          storeInstance.suppressLegacyDshReimport(dshSessionId, messageIds, sessionId)
        ),
        getMaxMessageTimestamp: sessionId => storeInstance.getMaxMessageTimestamp(sessionId),
        listAgents: () => storeInstance.listVisibleAgents(storeInstance.remoteCreationOwner()),
        createSession: (
          title,
          cwd,
          systemPrompt,
          executionMode,
          activeSkillIds,
          agentId,
          modelOverride,
          options,
        ) => storeInstance.createSession(
          title,
          cwd,
          systemPrompt,
          executionMode,
          activeSkillIds,
          agentId,
          modelOverride,
          options,
        ),
        addMessage: (...args) => storeInstance.addMessage(...args),
        addExternalMessage: (sessionId, message, timestamp, options) => (
          storeInstance.addMessage(sessionId, message, timestamp, options)
        ),
        updateMessageContent: (sessionId, messageId, content, metadata) => {
          storeInstance.updateMessage(sessionId, messageId, { content, ...(metadata ? { metadata } : {}) });
        },
        finalizeStreamingMessages: storeInstance.finalizeStreamingMessages.bind(storeInstance),
        deleteMessage: (sessionId, messageId) => storeInstance.deleteMessage(sessionId, messageId),
        updateSession: (sessionId, updates) => {
          storeInstance.updateSession(sessionId, updates);
        },
        updateExternalSession: (sessionId, updates, options) => {
          storeInstance.updateSession(sessionId, updates, options);
        },
        getContinuityCapsule: sessionId => storeInstance.getContinuityCapsule(sessionId),
        forkSession: options => storeInstance.forkSession(options),
        prepareScheduledTaskSession: options => storeInstance.prepareScheduledTaskSession(options),
        getScheduledRunSummary: (sessionId, runId) => storeInstance.getScheduledRunSummary(sessionId, runId),
        evictLocalSessions: ids => storeInstance.evictLocalSessions(ids),
      },
      getDefaultCwd: (agentId?: string) => resolveAgentDefaultWorkingDirectory(agentId) || os.homedir(),
      getMemoryEnabled: () => storeInstance.getConfig().memoryEnabled !== false,
      attachmentStageService: getAttachmentStageService(),
      resolveModelSelection: async (sessionId, override, thinkingLevelOverride, persistPresetBinding, clearStoredModel) => {
        const session = storeInstance.getSession(sessionId, 0);
        const agent = session?.agentId ? storeInstance.getAgent(session.agentId) : undefined;
        const sessionModel = clearStoredModel ? undefined : session?.modelOverride;
        const explicit = explicitAgentModelSelection(agent);
        const agentModel = explicit?.model;
        const ref = override?.trim() || sessionModel?.trim() || agentModel?.trim() || resolveDefaultAgentModelRef();
        const normalizedAgentRef = agentModel?.trim() ? normalizeOpenClawModelRef(agentModel.trim()) : '';
        const normalized = normalizeOpenClawModelRef(ref);
        const inheritAgentThinkingLevel = !override?.trim()
          && (!sessionModel?.trim() || !normalizedAgentRef || normalized === normalizedAgentRef);
        const effectiveAgentThinkingLevel = agent && agent.modelSelectionMode !== AgentModelSelectionMode.Inherit
          ? agent.thinkingLevel
          : storeInstance.getAgent(AgentId.Main)?.thinkingLevel;

        // Pass through third-party DSH plugin models (e.g. `our-free-model/...`)
        // verbatim without rewriting provider IDs or falling back to paid plan models.
        const rawParsed = parseRawProviderModelRef(ref);
        if (rawParsed && rawParsed.providerId !== OpenClawProviderId.LobsteraiServer) {
          const hostManager = getDshBootstrap().hostManager;
          const syncedIds = hostManager.getSyncedProviderIds();
          const canonicalRawProvider = canonicalizeDshProviderId(rawParsed.providerId);
          const isLobsterSyncedProvider = syncedIds.has(rawParsed.providerId) || syncedIds.has(canonicalRawProvider);
          if (hostManager.isReady() && !isLobsterSyncedProvider) {
            let pluginSnapshot = await hostManager.listPluginModels();
            let matchedPluginModel = findDshPluginModel(
              pluginSnapshot,
              rawParsed.providerId,
              rawParsed.modelId,
            );
            if (!matchedPluginModel) {
              pluginSnapshot = await hostManager.listPluginModels({ forceRefresh: true });
              matchedPluginModel = findDshPluginModel(
                pluginSnapshot,
                rawParsed.providerId,
                rawParsed.modelId,
              );
            }
            if (matchedPluginModel) {
              const reasoningEffort = resolveEffectiveDshReasoningEffort({
                providerId: matchedPluginModel.providerId,
                overrideThinkingLevel: thinkingLevelOverride,
                sessionThinkingLevel: session?.thinkingLevel,
                agentThinkingLevel: effectiveAgentThinkingLevel,
                inheritAgentThinkingLevel,
              });
              return {
                provider: matchedPluginModel.providerId,
                model: matchedPluginModel.id,
                ...(reasoningEffort ? { reasoningEffort } : {}),
                isDshPluginModel: true,
              };
            }
            if (
              hostManager.isKnownPluginModelProvider(rawParsed.providerId)
              || hostManager.hasSyncedProviders()
            ) {
              throw new Error(
                t('dshPluginModelUnavailable', {
                  model: `${rawParsed.providerId}/${rawParsed.modelId}`,
                }),
              );
            }
          }
        }

        const parsed = parsePrimaryModelRef(normalized);
        let selection: { provider: string; model: string } | null = null;
        if (parsed) {
          selection = {
            provider: canonicalizeDshProviderId(parsed.providerId),
            model: parsed.modelId,
          };
        } else {
          const raw = resolveRawApiConfig();
          if (raw.config?.model && raw.providerMetadata?.providerName) {
            selection = {
              provider: canonicalizeDshProviderId(raw.providerMetadata.providerName),
              model: raw.config.model,
            };
          }
        }
        if (!selection) return null;

        let effectivePresetId: ModelPresetId | undefined = clearStoredModel ? undefined : session?.modelPresetId ?? undefined;
        let presetServerMeta: ReturnType<typeof getServerModelMetadata> | undefined;
        if (selection.provider === OpenClawProviderId.LobsteraiServer && effectivePresetId) {
          presetServerMeta = getServerModelMetadata(modelPresetModelId(effectivePresetId)) ?? undefined;
        }

        // Resolve virtual LobsterAI Plan presets (yd-fast / yd-ultra) to their
        // concrete backing model via `/api/models/<id>/resolve`, matching
        // desktop chat preset selection so IM and scheduled-task turns never
        // send raw virtual model IDs to `/api/proxy/v1/chat/completions`.
        if (selection.provider === OpenClawProviderId.LobsteraiServer) {
          const presetId = parseModelPresetModelId(selection.model);
          if (presetId) {
            effectivePresetId = presetId;
            presetServerMeta = getServerModelMetadata(selection.model) ?? undefined;
            if (resolveVirtualModelPresetForSession) {
              try {
                const resolvedModelId = await resolveVirtualModelPresetForSession(
                  sessionId,
                  presetId,
                  persistPresetBinding ?? !override?.trim(),
                );
                if (resolvedModelId) {
                  selection = { provider: OpenClawProviderId.LobsteraiServer, model: resolvedModelId };
                }
              } catch (error) {
                console.warn(`[DSH] Failed to resolve virtual model preset "${selection.model}" for session ${sessionId}:`, error);
              }
            }
          }
        }

        const serverMeta = selection.provider === OpenClawProviderId.LobsteraiServer
          ? getServerModelMetadata(selection.model)
          : undefined;
        const contextWindowMeta = serverMeta ?? presetServerMeta;
        const configuredProviderModel = serverMeta
          ? undefined
          : (() => {
            for (const providerCfg of resolveAllEnabledProviderConfigs()) {
              if (canonicalizeDshProviderId(providerCfg.providerName) !== selection.provider) continue;
              const matched = providerCfg.models.find(m => m.id === selection.model);
              if (matched) return matched;
            }
            return undefined;
          })();
        const customThinkingConfig = configuredProviderModel?.supportsThinking
          ? buildThinkingConfigFromLevelMap(configuredProviderModel.thinkingLevelMap)
          : undefined;
        const reasoningEffort = resolveEffectiveDshReasoningEffort({
          providerId: selection.provider,
          modelMetadata: serverMeta ?? (configuredProviderModel
            ? {
                supportsThinking: configuredProviderModel.supportsThinking,
                ...(customThinkingConfig ? { thinkingConfig: customThinkingConfig } : {}),
              }
            : undefined),
          overrideThinkingLevel: thinkingLevelOverride,
          sessionThinkingLevel: session?.thinkingLevel,
          agentThinkingLevel: effectiveAgentThinkingLevel,
          inheritAgentThinkingLevel,
        });
        const isPlanProvider = selection.provider === OpenClawProviderId.LobsteraiServer;
        const effectiveContextWindow = isPlanProvider
          ? (
            (typeof session?.contextWindowOverride === 'number' && session.contextWindowOverride > 0
              ? session.contextWindowOverride
              : undefined)
            ?? (effectivePresetId && typeof contextWindowMeta?.presetContextWindows?.[effectivePresetId] === 'number'
              ? contextWindowMeta.presetContextWindows[effectivePresetId]!
              : undefined)
          )
          : undefined;

        const configuredSupportsImage = typeof serverMeta?.supportsImage === 'boolean'
          ? serverMeta.supportsImage
          : typeof configuredProviderModel?.supportsImage === 'boolean'
            ? configuredProviderModel.supportsImage
            : undefined;

        return {
          provider: selection.provider,
          model: selection.model,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          ...(effectivePresetId ? { modelPresetId: effectivePresetId } : {}),
          ...(effectiveContextWindow ? { contextWindow: effectiveContextWindow } : {}),
          ...(typeof configuredSupportsImage === 'boolean' ? { supportsImage: configuredSupportsImage } : {}),
        };
      },
      resolveAllowedSkillIds: (_sessionId, agentId, optionSkillIds) => {
        const agent = agentId && agentId !== AgentId.Main
          ? getAgentManager().getAgent(agentId)
          : undefined;
        return resolveAllowedSkillIdsForTurn({
          agentId,
          agentSkillIds: agent?.skillIds,
          optionSkillIds,
        });
      },
      resolveAgentHostCapabilities: (agentId) => {
        if (!agentId || agentId === AgentId.Main) return [];
        const agent = getAgentManager().getAgent(agentId);
        return resolveHostCapabilitiesForAgent(agent);
      },
      onCapabilityUsed: ({ kind, itemId }) => {
        try {
          let resolvedId = itemId;
          if (kind === CleanupCapabilityKind.McpServer) {
            const normalized = itemId.trim().toLowerCase();
            const match = getMcpRuntime().getStore().listServers().find((srv) => {
              const nameNorm = srv.name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-');
              return srv.id.toLowerCase() === normalized
                || srv.name.trim().toLowerCase() === normalized
                || nameNorm === normalized;
            });
            if (!match) return;
            resolvedId = match.id;
          }
          getCapabilityUsageStore().recordUsage(kind, resolvedId);
        } catch {
          // Non-fatal diagnostic tracking.
        }
      },
      waitForMcpConnections: signal => getMcpRuntime().waitForPendingLaunchConnections(signal),
      instanceId: getStore().get<string>('installation_uuid') ?? undefined,
      ecosystemWindowTitle: t('dshEcosystemTitle'),
      mcpOAuthFetcher: (url, init) => session.defaultSession.fetch(url, init),
      onStatusChange: (compatStatus) => {
        forwardOpenClawStatus(compatStatus);
      },
      onSideChatTurnFinished: (event) => {
        settleSideChatTurnUsage(event);
      },
      onRegisterExternalTurnUsage: ({ traceId, coworkSessionId, userMessage, title }) => {
        registerLlmUsageContext(traceId, coworkSessionId, userMessage, {
          ...(title ? { title } : {}),
        });
      },
      onSettleExternalTurnUsage: (coworkSessionId) => {
        settleCoworkTurnUsage(coworkSessionId);
      },
    });
    syncPkulawEnvironment(getMcpRuntime(), dshBootstrap.mcpOAuthManager);
    syncTdxEnvironment(getMcpRuntime(), dshBootstrap.mcpOAuthManager);
    // A legacy OAuth App token has broader repository access than a GitHub App installation.
    for (const server of getMcpRuntime().getStore().listServers()) {
      if (server.registryId !== 'connector-github') continue;
      const token = dshBootstrap.mcpOAuthManager.getToken(server.id);
      if (token && !token.githubAppSlug) dshBootstrap.mcpOAuthManager.deleteToken(server.id);
    }
    dshBootstrap.hostManager.on('connectionChange', () => {
      if (dshBootstrap?.hostManager.getDisconnectedAt() !== null) {
        void processMemoryMonitor?.captureSnapshot(MemoryTelemetryTrigger.DshMuxDisconnect);
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(DshHostIpc.ConnectionChanged);
      }
    });
    dshBootstrap.hostManager.on('pluginInstallState', (progress: unknown) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(DshHostIpc.PluginInstallState, progress);
      }
    });
    dshBootstrap.hostManager.on('pluginInstallLog', (chunk: unknown) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(DshHostIpc.PluginInstallLog, chunk);
      }
    });
    dshBootstrap.hostManager.on('pluginUpdateState', (progress: unknown) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(DshHostIpc.PluginUpdateState, progress);
      }
    });
    dshBootstrap.hostManager.on('pluginsChanged', (change: unknown) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(DshHostIpc.PluginsChanged, change);
      }
    });
    wireCoworkSideChatEvents(dshBootstrap.sideChatManager, canViewCoworkSession);
    rightSidebarSlots?.attachBootstrap(dshBootstrap);
  }
  return dshBootstrap;
};

const getBrowserAccountScope = (): string => payloadHash([normalizePublicationRoute(getServerApiBaseUrl()), getCoworkStore().remoteCreationOwner()]);

const getBrowserCredentialService = (): BrowserCredentialService => {
  if (!browserCredentialService) {
    browserCredentialService = new BrowserCredentialService(
      getStore().getDatabase(),
      safeStorage,
      process.platform,
      getStore(),
      getBrowserAccountScope(),
    );
  }
  return browserCredentialService;
};

const getBrowserCredentialApprovalService = (): BrowserCredentialApprovalService => {
  if (!browserCredentialApprovalService) {
    browserCredentialApprovalService = new BrowserCredentialApprovalService({
      askUser: (questions, timeoutMs, options) => getMcpRuntime().askUserInternal(
        questions,
        timeoutMs,
        options,
      ),
      translate: t,
    });
  }
  return browserCredentialApprovalService;
};

const getAgentBrowserHost = (): AgentBrowserHost => {
  if (!agentBrowserHost) {
    agentBrowserHost = new AgentBrowserHost({
      partition: `${AgentBrowserPartition.Default}-${getBrowserAccountScope()}`,
      createXLogin: process.platform === 'darwin'
        ? deps => new XLoginSession(path.join(app.getPath('userData'), 'browser-x', getBrowserAccountScope()), deps)
        : undefined,
      getMainWindow: () => mainWindow,
      getBrowserConfig: () => getStore().get<AppConfigSettings>('app_config')?.browserWebAccess,
      useSystemProxy: () => getUseSystemProxyFromConfig(getStore().get<AppConfigSettings>('app_config')),
      emitState: event => {
        rightSidebarSlots?.publishAgentBrowserState(event.state);
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send(BrowserIpc.HostState, event);
          }
        }
      },
      credentialService: getBrowserCredentialService(),
      credentialApprovalService: getBrowserCredentialApprovalService(),
      resolveSessionKey: sessionId => {
        const normalizedSessionId = sessionId?.trim();
        if (!normalizedSessionId) return undefined;
        return getCoworkStore().getSession(normalizedSessionId, 0)?.claudeSessionId ?? undefined;
      },
      getLanguage,
    });
  }
  return agentBrowserHost;
};

const getBrowserWebAccessConfig = () => normalizeBrowserWebAccessConfig(
  getStore().get<AppConfigSettings>('app_config')?.browserWebAccess,
);

const getExternalBrowserHost = (): ExternalBrowserHost => {
  externalBrowserHost ??= new ExternalBrowserHost({
    profilePath: path.join(app.getPath('userData'), 'external-browser'),
    getConfig: getBrowserWebAccessConfig,
    useSystemProxy: () => getUseSystemProxyFromConfig(getStore().get<AppConfigSettings>('app_config')),
  });
  return externalBrowserHost;
};

const isWebSearchSkillEnabled = (): boolean => {
  try {
    return getSkillManager().isSkillEnabled('web-search');
  } catch {
    return true;
  }
};

const getWebSearchHost = (): WebSearchHost => {
  if (!webSearchHost) {
    webSearchHost = new WebSearchHost({
      getPageContext: () => getAgentBrowserHost().getBackgroundPageContext(),
      isSkillEnabled: isWebSearchSkillEnabled,
    });
  }
  return webSearchHost;
};

const formatAutoLaunchStatusForLog = (status: AutoLaunchStatus): string => {
  const launchItems = status.launchItems
    ?.map(item => `${item.name}:${item.enabled ? 'enabled' : 'disabled'}:${item.args.join(' ') || '(no-args)'}`)
    .join(',');

  return [
    `status=${status.status ?? 'unknown'}`,
    `openAtLogin=${status.openAtLogin}`,
    `executableWillLaunchAtLogin=${status.executableWillLaunchAtLogin ?? 'unknown'}`,
    launchItems ? `launchItems=${launchItems}` : null,
  ].filter(Boolean).join(', ');
};

const getAppUpdateCoordinator = (): AppUpdateCoordinator => {
  if (!appUpdateCoordinator) {
    appUpdateCoordinator = new AppUpdateCoordinator(getStore(), new AppUpdateGrayClient({
      getSession: () => resolveAppUpdateGraySession(),
      getServerBaseUrl: getServerApiBaseUrl,
      fetch: (url, options) => session.defaultSession.fetch(url, options),
      platform: process.platform,
      arch: process.arch,
    }));
  }
  return appUpdateCoordinator;
};

const getMainLogReporter = (): MainLogReporter => {
  if (!mainLogReporter) {
    mainLogReporter = new MainLogReporter({
      appVersion: app.getVersion(),
      environment: app.isPackaged ? 'production' : 'development',
      fetch: async (url, signal) => {
        const response = await session.defaultSession.fetch(url, { method: 'GET', signal });
        const result = { ok: response.ok, status: response.status };
        await response.body?.cancel();
        return result;
      },
      store: getStore(),
    });
  }
  return mainLogReporter;
};

const dshUsageTelemetry = new DshUsageTelemetry({
  getReporter: getMainLogReporter,
  getProxyBaseUrl: () => {
    const baseUrl = getModelAuthProxyUrl();
    return baseUrl ? `${baseUrl}/v1` : null;
  },
});

const forwardOpenClawStatus = (status: DshCompatEngineStatus): void => {
  desktopCompanionManager?.setEnginePhase(status.phase);
  const windows = BrowserWindow.getAllWindows();
  windows.forEach(win => {
    if (win.isDestroyed()) return;
    try {
      win.webContents.send(OpenClawEngineIpc.OnProgress, status);
    } catch (error) {
      console.error("Failed to forward engine status:", error);
    }
  });
};

const bindOpenClawStatusForwarder = (): void => {
  forwardOpenClawStatus(getDshBootstrap().getEngineStatus());
};

const getEngineNotReadyResponse = (status: DshCompatEngineStatus) => {
  const fallbackMessage = "AI engine is initializing. Please try again in a moment.";
  return {
    success: false,
    code: ENGINE_NOT_READY_CODE,
    error: status.message || fallbackMessage,
    engineStatus: status,
  };
};

const bootstrapEngineFlight = createSingleFlightAsyncTracker<DshCompatEngineStatus>();
let proxyPreferenceReady = Promise.resolve();

const bootstrapOpenClawEngine = async (
  options: { forceReinstall?: boolean; reason: string; deferExternalSync?: boolean },
): Promise<DshCompatEngineStatus> => bootstrapEngineFlight.run(
  async (): Promise<DshCompatEngineStatus> => {
    if (!remoteCredentialsAllowed) throw new Error('Account transition in progress');
    const bootstrap = getDshBootstrap();
    try {
      ensureDefaultIdentity(bootstrap.memoryService.getAgentWorkspaceDir(AgentId.Main));
    } catch (err) {
      console.warn("[DSH] ensureDefaultIdentity failed (non-fatal):", err);
    }
    await startAskUserServer().catch((err: unknown) => {
      console.error("[DSH] AskUser server startup failed (non-fatal):", err);
    });
    const syncInitialConfig = () => syncOpenClawConfig({
      reason: `bootstrap:${options.reason}`,
      deferExternalSync: options.deferExternalSync,
      skipHostToolsSync: true,
    });
    return options.forceReinstall
      ? await bootstrap.restart({ syncInitialConfig })
      : await bootstrap.start({ syncInitialConfig });
  },
  { force: Boolean(options.forceReinstall) },
);

let waitForPendingTokenRefresh: () => Promise<void> = async () => {};
let coworkTurnUsageService: CoworkTurnUsageService | null = null;
let sideChatTurnUsageService: CoworkTurnUsageService | null = null;

const settleCoworkTurnUsage = (sessionId: string, nativeRuns?: NativeTurnRuns): void => {
  if (!canViewCoworkSession(sessionId)) return;
  void coworkTurnUsageService?.settleLatestTurn(sessionId, nativeRuns).catch((error) => {
    console.warn(`[TurnUsage] settlement failed for session ${sessionId}.`, error);
  });
};

const settleSideChatTurnUsage = (event: {
  sideChatId: string;
  userMessageId: string;
  traceId: string;
  stopped: boolean;
}): void => {
  if (!sideChatTurnUsageService) return;
  const settlement = event.stopped
    ? sideChatTurnUsageService.settleStoppedTurn(event.sideChatId, {
        userMessageId: event.userMessageId,
        traceId: event.traceId,
        runIds: [],
      })
    : sideChatTurnUsageService.settleLatestTurn(event.sideChatId);
  void settlement.catch((error) => {
    console.warn(`[TurnUsage] side-chat settlement failed for ${event.sideChatId}.`, error);
  });
};

type CoworkEngineAdmission = {
  queueDuringReconnect?: boolean;
  taskModelRef?: string;
  joinsActiveTurn?: boolean;
};

const ensureOpenClawRunningForCowork = async (
  admission: CoworkEngineAdmission = {},
): Promise<DshCompatEngineStatus> => {
  // Auto-reconnecting IM also enters here. Join the startup flight instead of
  // launching a second path that waits on external MCP and IM handshakes.
  await proxyPreferenceReady;
  await waitForCoworkAccount(remoteAccountTransition, () => {
    const model = admission.taskModelRef?.trim() || resolveDefaultAgentModelRef();
    const provider = parsePrimaryModelRef(model)?.providerId;
    if (!provider) return isLobsteraiServerModelRef(model);
    const entry = listProviderSourceEntries().find(item => canonicalizeDshProviderId(item.providerName) === canonicalizeDshProviderId(provider));
    return usesLobsterPlanAuth(provider, entry?.authType);
  }, waitForPendingTokenRefresh);
  const bootstrap = getDshBootstrap();
  if (admission.queueDuringReconnect && bootstrap.canQueueTurnDuringReconnect()) {
    return bootstrap.getEngineStatus();
  }
  const inFlightBootstrap = bootstrapEngineFlight.getInFlight();
  if (inFlightBootstrap) {
    return inFlightBootstrap;
  }
  if (bootstrap.isReadyForTurns()) {
    return bootstrap.getEngineStatus();
  }
  // An IM reconnect or a first send can win the race with automatic startup.
  return bootstrapOpenClawEngine({
    reason: 'ensure-running-for-cowork',
    deferExternalSync: !bootstrap.isInitialConfigSynced(),
  });
};
const getCoworkStore = () => {
  if (!coworkStore) {
    const sqliteStore = getStore();
    coworkStore = new CoworkStore(sqliteStore.getDatabase(), { deferRemoteSynchronization: true });
    coworkStore.remote.publicationOrigins.setRouteProvider(getServerApiBaseUrl);
    coworkStore.agentOwnership.publicationOrigins.setRouteProvider(getServerApiBaseUrl);
    const cleaned = coworkStore.autoDeleteNonPersonalMemories();
    if (cleaned > 0) {
      console.info(`[cowork-memory] Auto-deleted ${cleaned} non-personal/procedural memories`);
    }
    const reconciledUsage = coworkStore.reconcileStaleTurnUsages();
    if (reconciledUsage.settled > 0 || reconciledUsage.cleared > 0) {
      console.log(
        `[TurnUsage] Reconciled stale persisted usage snapshots: settled=${reconciledUsage.settled}, cleared=${reconciledUsage.cleared}.`,
      );
    }
  }
  return coworkStore;
};

let remoteBridge: RemoteBridge | null = null;
let expertStore: ExpertStore | null = null;
const getExpertStore = (): ExpertStore => {
  if (!expertStore) {
    expertStore = new ExpertStore({
      getEndpoint: getExpertStoreUrl,
      cacheDirectory: path.join(app.getPath('userData'), 'expert-store'),
      onRemoteAvatarKeysChanged: () => remoteBridge?.agentCatalogChanged(),
      onLoad: fields => { void getMainLogReporter().report({ action: LogReporterAction.ExpertJourney,
        schemaVersion: UsageAnalytics.SchemaVersion, stage: UsageStage.CatalogRefresh, ...fields }); },
    });
  }
  return expertStore;
};

let agentManager: AgentManager | null = null;
const getAgentManager = () => {
  if (!agentManager) {
    agentManager = new AgentManager(getCoworkStore(), () => getExpertStore().getCatalog(), () => getCoworkStore().remoteCreationOwner());
  }
  return agentManager;
};

const resolveAgentDefaultWorkingDirectory = (agentId?: string): string => {
  const resolvedAgentId = agentId?.trim() || 'main';
  const agentWorkingDirectory = getAgentManager()
    .getAgent(resolvedAgentId)
    ?.workingDirectory?.trim();
  if (agentWorkingDirectory) return agentWorkingDirectory;
  return getCoworkStore().getConfig().workingDirectory.trim();
};

const resolveSessionWorkingDirectory = (options: { cwd?: string; agentId?: string }): string => {
  const explicitWorkingDirectory = options.cwd?.trim();
  if (explicitWorkingDirectory) return explicitWorkingDirectory;
  return resolveAgentDefaultWorkingDirectory(options.agentId);
};

const NEW_USER_WELCOME_SESSION_ID_STORE_KEY = 'new_user_welcome_session_id';
const NEW_USER_WELCOME_CONTENT_MAX_LENGTH = 4000;

const isLobsteraiServerModelRef = (modelRef: string): boolean => {
  const normalized = modelRef.trim();
  if (!normalized) return false;

  const parsed = parsePrimaryModelRef(normalized);
  if (parsed) {
    return parsed.providerId === ProviderName.LobsteraiServer;
  }

  return getAllServerModelMetadata().some(model => model.modelId === normalized);
};

const broadcastAuthCreditsActivity = (): void => {
  BrowserWindow.getAllWindows().forEach(win => {
    if (!win.isDestroyed()) {
      win.webContents.send(AuthIpcChannel.CreditsActivity);
    }
  });
};

const shouldRefreshServerQuotaForSession = (sessionId: string): boolean => {
  const session = getCoworkStore().getSession(sessionId);
  const sessionModelRef = session?.modelOverride?.trim();
  if (sessionModelRef) {
    return isLobsteraiServerModelRef(sessionModelRef);
  }

  const agentModelRef = session?.agentId
    ? getAgentManager().getAgent(session.agentId)?.model?.trim()
    : '';
  if (agentModelRef) {
    return isLobsteraiServerModelRef(agentModelRef);
  }

  const apiConfig = resolveRawApiConfig();
  return apiConfig.providerMetadata?.providerName === ProviderName.LobsteraiServer;
};

const resolveCoworkAgentEngine = (): CoworkAgentEngine => {
  return "dsh";
};

const remoteAccountTransition = new RemoteAccountTransition();
function readConfiguredDshImInstances() {
  const imConfig = getIMGatewayManager().getConfig() as unknown as Record<string, unknown>;
  return buildDshImChannelInstances({
    imConfig,
    userDataDir: app.getPath('userData'),
    getDefaultCwd: agentId => resolveAgentDefaultWorkingDirectory(agentId) || os.homedir(),
  }).filter(instance => canUseAutomationSource(getCoworkStore(), imAutomationSourceId(instance.platform, instance.instanceId)));
}

let remoteCredentialsAllowed = true;
const imInboundRecovery = new ImInboundRecovery(
  () => remoteCredentialsAllowed && !isQuitting && !isDataMigrationRestoreInProgress && !isAuthGateBlocked()
    && dshBootstrap?.isReadyForTurns() === true,
  readConfiguredDshImInstances, () => bindCoworkRuntimeForwarder(), () => imInboundHandler,
);
const hasActiveGatewayWorkloads = (): boolean => {
  if (dshBootstrap?.runtimeAdapter.isSessionActive && coworkEngineRouter) {
    if (coworkEngineRouter.getActiveSessionIds().length > 0) return true;
  }
  if (dshBootstrap?.scheduler.hasRunningTasks()) {
    return true;
  }
  return false;
};

const syncOpenClawConfig = async (options: {
  reason: string;
  restartGatewayIfRunning?: boolean;
  expectedImpact?: string;
  imConfigRestartFingerprint?: string;
  skillChangeBatch?: unknown;
  deferExternalSync?: boolean;
  skipHostToolsSync?: boolean;
  waitForMcpServerId?: string;
}): Promise<{
  success: boolean;
  changed: boolean;
  needsReauthMcpIds?: string[];
  mcpServerConnected?: boolean;
  superseded?: boolean;
  status?: DshCompatEngineStatus;
  error?: string;
}> => {
  try {
    const stopped = { success: false, changed: false, error: 'Application is shutting down' };
    if (isQuitting) return stopped;
    if (!remoteCredentialsAllowed) throw new Error('Account transition in progress');
    const currentAccount = remoteAccountTransition.capture();
    const bootstrap = getDshBootstrap();
    const providers: Record<string, LobsterProviderConfig> = {};

    for (const provider of resolveAllEnabledProviderConfigs()) {
      const apiFormat = provider.geminiNative
        ? "gemini"
        : provider.apiType === "anthropic"
          ? "anthropic"
          : provider.openaiApiMode === "responses"
            ? "openai-responses"
            : "openai";

      for (const model of provider.models) {
        const selection = buildProviderSelection({
          apiKey: provider.apiKey,
          baseURL: provider.baseURL,
          modelId: model.id,
          apiType: provider.apiType,
          providerName: provider.providerName,
          authType: provider.authType,
          codingPlanEnabled: provider.codingPlanEnabled,
          supportsImage: model.supportsImage,
          modelName: model.name,
        });
        const providerId = selection.providerId;
        if (!providers[providerId]) {
          providers[providerId] = {
            enabled: true,
            apiKey: provider.apiKey,
            baseUrl: provider.baseURL,
            apiFormat,
            authType: provider.authType,
            models: [],
          };
        }
        const modelList = providers[providerId].models!;
        if (!modelList.some(existing => existing.id === selection.sessionModelId)) {
          const isExplicitImage = model.capabilityOverrides?.image !== undefined
            || model.supportsImage === true
            || ProviderRegistry.getProviderModelSupportsImage(provider.providerName, model.id) !== undefined;
          const isExplicitThinking = model.capabilityOverrides?.thinking !== undefined
            || model.supportsThinking === true
            || ProviderRegistry.getProviderModelSupportsThinking(provider.providerName, model.id) !== undefined;
          modelList.push({
            id: selection.sessionModelId,
            name: model.name || selection.sessionModelId,
            ...(isExplicitImage ? { supportsImage: model.supportsImage } : {}),
            ...(isExplicitThinking
              ? {
                  supportsThinking: model.supportsThinking,
                  reasoning: Boolean(model.supportsThinking),
                }
              : {}),
            ...(model.supportsThinking && model.thinkingLevelMap && Object.keys(model.thinkingLevelMap).length > 0
              ? { thinkingLevelMap: model.thinkingLevelMap }
              : {}),
            contextWindow: model.contextWindow,
            maxTokens: model.maxTokens,
            ...(model.customParams && Object.keys(model.customParams).length > 0
              ? { customParams: model.customParams }
              : {}),
          });
        }
      }
    }

    const proxyUrl = getModelAuthProxyUrl();
    const proxySecret = getActiveHostIpcEndpoint()?.secret ?? '';

    // Attach LobsterAI Plan server models under lobsterai-server if signed in.
    const serverModels = getAllServerModelMetadata();
    if (serverModels.length > 0 && proxyUrl) {
      providers[ProviderName.LobsteraiServer] = {
        enabled: true,
        authType: "lobster_plan",
        apiFormat: "openai",
        models: serverModels.map(m => ({
          id: m.modelId,
          name: m.modelName,
          provider: m.provider,
          apiFormat: m.apiFormat,
          supportsImage: m.supportsImage,
          supportsThinking: m.supportsThinking,
          reasoning: Boolean(m.supportsThinking),
          contextWindow: m.contextWindow,
          maxTokens: m.requestMaxTokens ?? m.maxTokens,
          runtimeProfile: m.runtimeProfile,
          thinkingConfig: m.thinkingConfig,
          requestCapabilities: m.requestCapabilities,
          ...buildPresetContextWindows({
            contextWindow: m.contextWindow,
            presetContextWindows: m.presetContextWindows,
            contextWindowOptions: m.contextWindowOptions,
            presetContextWindowOptions: m.presetContextWindowOptions,
          }),
        })),
      };
    }

    // Collect user, marketplace, Office, and In-App Browser MCP servers.
    const mcpServers: LobsterMcpServerRecord[] = [];
    try {
      const bridgeSecret = getMcpRuntime().getBridgeSecret();
      const resolvedUserServers = await getMcpRuntime().refreshResolvedServersCache();
      for (const srv of resolvedUserServers) {
        const resolvedEnv: Record<string, string> = { ...(srv.env ?? {}) };
        if (srv.gatewayEnvRefs) {
          for (const [envKey, refName] of Object.entries(srv.gatewayEnvRefs)) {
            const val = refName === "LOBSTER_MCP_BRIDGE_SECRET"
              ? bridgeSecret
              : process.env[refName];
            if (typeof val === "string" && val.length > 0) {
              resolvedEnv[envKey] = val;
            }
          }
        }
        mcpServers.push({
          id: srv.id || srv.name,
          name: srv.name,
          enabled: true,
          transportType: srv.transportType,
          command: srv.command,
          args: srv.args,
          env: resolvedEnv,
          cwd: srv.cwd,
          url: srv.url,
          headers: srv.headers,
          oauthEnabled: srv.auth === McpAuthMode.OAuth,
          ...(srv.toolFilter ? { toolFilter: srv.toolFilter } : {}),
          ...(srv.requestTimeoutMs ? { requestTimeoutMs: srv.requestTimeoutMs } : {}),
          ...(srv.connectionTimeoutMs ? { connectionTimeoutMs: srv.connectionTimeoutMs } : {}),
        });
      }
      // Managed browser (`createDshBrowserToolProvider`) and Office editors
      // (`createDshOfficeToolProvider`) are exposed via native DSH HostToolProvider
      // over Host IPC instead of separate stdio child processes.
    } catch (mcpErr) {
      console.warn("[DSH] Failed to collect MCP servers during config sync:", mcpErr);
    }

    // MCP discovery may finish after will-quit has closed the application store.
    if (isQuitting) return stopped;
    const skills = getSkillManager().listSkills();
    const enabledIds = skills.filter(s => s.enabled).map(s => s.id);
    const disabledIds = skills.filter(s => !s.enabled).map(s => s.id);

    const rawAgents = getAgentManager().listAgents();
    const virtualAliases: Record<string, { provider: string; model: string }> = {};
    const resolvedPresetModels = new Map<ModelPresetId, string>();
    const agentPresetIds = new Set<ModelPresetId>();
    for (const agent of rawAgents) {
      if (agent.modelSelectionMode === AgentModelSelectionMode.Inherit) continue;
      const trimmed = agent.model.trim();
      if (!trimmed) continue;
      const normalized = normalizeOpenClawModelRef(trimmed);
      const parsed = parsePrimaryModelRef(normalized);
      const candidateModelId = parsed ? parsed.modelId : normalized;
      const providerId = parsed ? canonicalizeDshProviderId(parsed.providerId) : ProviderName.LobsteraiServer;
      if (providerId === ProviderName.LobsteraiServer) {
        const presetId = parseModelPresetModelId(candidateModelId);
        if (presetId) agentPresetIds.add(presetId);
      }
    }
    if (agentPresetIds.size > 0 && resolveVirtualModelPresetForSync) {
      for (const presetId of agentPresetIds) {
        try {
          const resolvedModelId = await resolveVirtualModelPresetForSync(presetId, serverModels);
          if (resolvedModelId) {
            resolvedPresetModels.set(presetId, resolvedModelId);
            const virtualModelId = modelPresetModelId(presetId);
            virtualAliases[virtualModelId] = {
              provider: ProviderName.LobsteraiServer,
              model: resolvedModelId,
            };
            virtualAliases[`${ProviderName.LobsteraiServer}/${virtualModelId}`] = {
              provider: ProviderName.LobsteraiServer,
              model: resolvedModelId,
            };
          }
        } catch (error) {
          if (!currentAccount() || !remoteCredentialsAllowed || isQuitting) return stopped;
          console.warn(`[DSH] Failed to resolve virtual model preset "${presetId}" during agent sync:`, error);
        }
        if (isQuitting) return stopped;
      }
    }

    const agents = buildDshHostAgentSpecs({
      agents: rawAgents,
      skills,
      resolveExplicitModel: (agent) => {
        const normalized = normalizeOpenClawModelRef(agent.model.trim());
        const parsed = parsePrimaryModelRef(normalized);
        let providerId: string;
        let modelId: string;
        if (parsed) {
          providerId = canonicalizeDshProviderId(parsed.providerId);
          modelId = parsed.modelId;
        } else {
          const barePresetId = parseModelPresetModelId(normalized);
          if (!barePresetId) return null;
          providerId = ProviderName.LobsteraiServer;
          modelId = normalized;
        }
        if (providerId === ProviderName.LobsteraiServer) {
          const presetId = parseModelPresetModelId(modelId);
          if (presetId) {
            const concreteModelId = resolvedPresetModels.get(presetId);
            if (!concreteModelId) return null;
            modelId = concreteModelId;
          }
        }

        const reasoningEffort = resolveEffectiveDshReasoningEffort({
          providerId,
          modelMetadata: providerId === OpenClawProviderId.LobsteraiServer
            ? getServerModelMetadata(modelId)
            : undefined,
          agentThinkingLevel: agent.thinkingLevel,
        });

        return {
          provider: providerId,
          model: modelId,
          ...(reasoningEffort ? { reasoningEffort } : {}),
        };
      },
    });

    let imInstances: ReturnType<typeof buildDshImChannelInstances> | undefined;
    try {
      imInstances = readConfiguredDshImInstances();
    } catch {
      // IM manager not initialized yet; skipped until ready.
    }

    const rawBrowserWebAccess = getStore().get<AppConfigSettings>('app_config')?.browserWebAccess;
    const normalizedBrowserWebAccess = normalizeBrowserWebAccessConfig(rawBrowserWebAccess);
    const blockedHostnames = Array.from(new Set([
      ...normalizeBrowserHostnamePolicyList(rawBrowserWebAccess?.blockedHostnames),
      ...normalizeBrowserHostnamePolicyList(normalizedBrowserWebAccess.blockedHostnames),
    ]));

    if (!currentAccount() || !remoteCredentialsAllowed) {
      return { success: false, changed: false, error: t('authAccountChanged') };
    }
    const teamRevision = teamMcp?.revision;
    const result = await bootstrap.syncAllConfig({
      providers,
      modelAuthProxyUrl: proxyUrl,
      modelAuthProxySecret: proxySecret,
      ...(Object.keys(virtualAliases).length > 0 ? { virtualAliases } : {}),
      mcpServers: [...mcpServers, ...(teamMcp?.servers ?? [])],
      skillsPolicy: {
        enabledIds,
        disabledIds,
        skillsDir: getSkillManager().getSkillsRoot(),
        extraDirs: getSkillManager().team?.active.map(item => item.root),
        bundledDir: getSkillManager().getBundledSkillsRoot(),
        bundledIds: [...getSkillManager().listBuiltInSkillIds()],
        modelHiddenIds: getSkillManager().hasEnabledEmailAccount() ? [] : [CoreSkillId.Email],
      },
      memoryEnabled: getCoworkStore().getConfig().memoryEnabled !== false,
      webAccessPolicy: {
        webFetchEnabled: true,
        browserSearchEnabled: true,
        blockedHostnames,
        remoteBrowserInApp: getBrowserWebAccessConfig().displayMode !== BrowserDisplayMode.External,
      },
      agents,
      imInstances,
    }, {
      reason: options.reason,
      isCurrent: () => currentAccount() && remoteCredentialsAllowed && !isQuitting && teamRevision === teamMcp?.revision,
      deferExternalSync: options.deferExternalSync,
      skipHostToolsSync: options.skipHostToolsSync,
      waitForMcpServerId: options.waitForMcpServerId,
    });

    if (isQuitting) return stopped;
    if (result.needsReauthMcpIds.length > 0) {
      console.warn(
        `[DSH] syncConfig (${options.reason}) skipped ${result.needsReauthMcpIds.length} MCP OAuth server(s) requiring re-authorization: ${result.needsReauthMcpIds.join(', ')}`,
      );
    }

    if (options.restartGatewayIfRunning && currentAccount() && bootstrap.hostManager.isReady()) {
      await bootstrap.restart();
      if (isQuitting) return stopped;
    }

    return {
      success: result.success,
      changed: result.changed,
      needsReauthMcpIds: result.needsReauthMcpIds,
      mcpServerConnected: result.mcpServerConnected,
      superseded: result.superseded,
      status: bootstrap.getEngineStatus(),
      error: result.error,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[DSH] syncConfig failed (reason=${options.reason}):`, message);
    return { success: false, changed: false, error: message };
  }
};

const syncAccountConfig = createDshAccountConfigSync(remoteAccountTransition, reason =>
  syncOpenClawConfig({ reason, restartGatewayIfRunning: false }));

const coworkPermissionSessions = new Map<string, string>();
const coworkRuntimePermissionIds = new Set<string>();
let captureCoworkPermissionAccount: () => () => boolean = () => () => false;

const canViewCoworkSession = (sessionId: string): boolean => {
  try {
    const store = getCoworkStore();
    store.remote.assertActor(sessionId, store.remoteCreationOwner());
    return store.sessionExists(sessionId);
  } catch {
    return false;
  }
};

const wecomRecovery = new WecomRecoveryStore(getStore, () => payloadHash([
  normalizePublicationRoute(getServerApiBaseUrl()), getCoworkStore().remoteCreationOwner(),
]), () => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(McpIpcChannel.WecomRecoveryChanged);
  }
});

const bindCoworkRuntimeForwarder = (): void => {
  if (coworkRuntimeForwarderBound) return;
  const runtime = getCoworkEngineRouter();

  bindCoworkTurnOutcomes(runtime, getCoworkStore());

  runtime.on('message', (sessionId: string, message: CoworkMessage, beforeMessageId?: string) => {
    if (!canViewCoworkSession(sessionId)) return;
    try {
      wecomRecovery.observe(sessionId, message);
    } catch (error) {
      console.error('[WecomRecovery] Failed to record task authorization state', error);
    }
    if (message.type === 'tool_use') {
      forwardDshBrowserToolStart(sessionId, message.metadata, getBrowserWebAccessConfig, getAgentBrowserHost);
    }
    const safeMessage = sanitizeCoworkMessageForIpc(message);
    const windows = BrowserWindow.getAllWindows();
    const messageType = typeof message === 'object' && message && 'type' in message
      ? (message as { type?: unknown }).type
      : undefined;
    if (beforeMessageId) {
      console.log('[ThinkingOrder] IPC forwarding with beforeMessageId=', beforeMessageId, 'type=', messageType);
    }
    const { toolName, toolUseId, seq, remoteRunId } = message.metadata ?? {};
    console.log('[CoworkForwarder] forwarding message: sessionId=', sessionId, 'type=', messageType, 'windowCount=', windows.length,
      ...(toolUseId ? [{ seq, runId: remoteRunId, callId: toolUseId, tool: toolName }] : []));
    windows.forEach((win) => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamMessage, { sessionId, message: safeMessage, beforeMessageId });
      } catch (error) {
        console.error('Failed to forward cowork message:', error);
      }
    });
  });

  runtime.on(
    'messageUpdate',
    (sessionId: string, messageId: string, content: string, metadata?: Record<string, unknown>) => {
      if (!canViewCoworkSession(sessionId)) return;
      const safeContent = truncateIpcString(content, IPC_UPDATE_CONTENT_MAX_CHARS);
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (win.isDestroyed()) return;
        try {
          win.webContents.send(CoworkIpcChannel.StreamMessageUpdate, {
            sessionId,
            messageId,
            content: safeContent,
            metadata,
          });
        } catch (error) {
          console.error('Failed to forward cowork message update:', error);
        }
      });
    },
  );

  runtime.on('sessionStatus', (sessionId: string, status: string) => {
    if (!canViewCoworkSession(sessionId)) return;
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamSessionStatus, { sessionId, status });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward session status:', error);
      }
    });
  });

  runtime.on(CoworkRuntimeDiagnosticEvent.ExecutionAccepted, (sessionId, requestId) => {
    if (!canViewCoworkSession(sessionId)) return;
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try { win.webContents.send(CoworkIpcChannel.StreamSubmissionAccepted, { sessionId, requestId }); }
      catch (error) { console.warn('[Cowork] Could not forward the submission receipt', error); }
    }
  });

  runtime.on('btwResult', (sessionId: string, result: CoworkBtwEntry) => {
    if (!canViewCoworkSession(sessionId)) return;
    const safeResult: CoworkBtwEntry = {
      ...result,
      sessionId,
      question: truncateIpcString(result.question, COWORK_BTW_EVENT_QUESTION_MAX_CHARS),
      ...(result.answer !== undefined
        ? { answer: truncateIpcString(result.answer, COWORK_BTW_RESULT_MAX_CHARS) }
        : {}),
      ...(result.error !== undefined
        ? { error: truncateIpcString(result.error, IPC_STRING_MAX_CHARS) }
        : {}),
    };
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamBtwResult, {
          sessionId,
          result: safeResult,
        });
      } catch (error) {
        console.error('[CoworkBtw] failed to forward side-question result:', error);
      }
    });
  });

  runtime.on('contextUsageUpdate', (sessionId: string, usage) => {
    if (!canViewCoworkSession(sessionId)) return;
    coworkTurnUsageService?.observeSessionStats(sessionId, usage.sessionStats);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamContextUsage, { sessionId, usage });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward context usage:', error);
      }
    });
  });

  runtime.on('goalUpdate', (sessionId: string, goal: unknown) => {
    if (!canViewCoworkSession(sessionId)) return;
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamGoal, { sessionId, goal });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward goal update:', error);
      }
    });
  });

  runtime.on('planUpdate', (sessionId, plan) => {
    if (!canViewCoworkSession(sessionId)) return;
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamPlan, { sessionId, plan });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward plan update:', error);
      }
    });
  });

  runtime.on('contextMaintenance', (sessionId, active, manualRequest) => {
    if (!canViewCoworkSession(sessionId)) return;
    const windows = BrowserWindow.getAllWindows();
    console.log(
      `[CoworkRuntime] forwarding context maintenance ${active ? 'start' : 'end'} for session ${sessionId} to ${windows.length} windows.`,
    );
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamContextMaintenance, { sessionId, active, manualRequest });
      } catch (error) {
        console.error('[CoworkRuntime] failed to forward context maintenance status:', error);
      }
    });
  });

  runtime.on('permissionRequest', (sessionId: string, request: unknown) => {
    const incomingId = (request as { requestId?: unknown } | null)?.requestId;
    if (typeof incomingId === 'string') {
      coworkPermissionSessions.set(incomingId, sessionId);
      coworkRuntimePermissionIds.add(incomingId);
    }
    if (!canViewCoworkSession(sessionId)) return;
    if (runtime.getSessionConfirmationMode(sessionId) === 'text') {
      return;
    }
    const safeRequest = sanitizePermissionRequestForIpc(request);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      try {
        win.webContents.send(CoworkIpcChannel.StreamPermission, { sessionId, request: safeRequest });
      } catch (error) {
        console.error('Failed to forward cowork permission request:', error);
      }
    });
    const { requestId, toolName } = (request ?? {}) as { requestId?: unknown; toolName?: unknown };
    if (typeof requestId === 'string' && requestId) {
      getDesktopNotificationManager().handlePermissionRequest(sessionId, {
        requestId,
        toolName: typeof toolName === 'string' ? toolName : '',
      });
    }
  });

  runtime.on('permissionState', (sessionId: string, state: ApprovalState) => {
    if (state.status === 'pending') {
      coworkPermissionSessions.set(state.requestId, sessionId);
      coworkRuntimePermissionIds.add(state.requestId);
    }
    if (!canViewCoworkSession(sessionId)) return;
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    try {
      mainWindow.webContents.send(CoworkIpcChannel.StreamPermissionState, { sessionId, state });
    } catch (error) {
      console.warn('[CoworkApproval] Failed to forward approval state:', error);
    }
  });

  runtime.on('permissionResolved', (sessionId: string, requestId: string) => {
    coworkPermissionSessions.delete(requestId);
    coworkRuntimePermissionIds.delete(requestId);
    getDesktopNotificationManager().handlePermissionResolved(requestId);
    if (
      requestId.startsWith(OpenClawQuestion.RequestIdPrefix)
      || isDshApprovalRequestId(requestId)
      || requestId.startsWith(DSH_QUESTION_REQUEST_ID_PREFIX)
    ) {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(CoworkIpcChannel.StreamPermissionDismiss, { requestId });
        }
      }
    }
  });

  runtime.on('sessionStopped', (sessionId, turn) => {
    for (const [requestId, ownerSessionId] of coworkPermissionSessions) {
      if (ownerSessionId === sessionId) {
        coworkPermissionSessions.delete(requestId);
        coworkRuntimePermissionIds.delete(requestId);
      }
    }
    if (!canViewCoworkSession(sessionId)) return;
    getDesktopNotificationManager().handleSessionStopped(sessionId);
    void coworkTurnUsageService?.settleStoppedTurn(sessionId, turn).catch((error) => {
      console.warn(`[TurnUsage] settlement failed for stopped session ${sessionId}.`, error);
    });
    try {
      if (shouldRefreshServerQuotaForSession(sessionId)) {
        broadcastAuthCreditsActivity();
      }
    } catch {
      // Credits refresh is best-effort after stopping a session.
    }
  });

  runtime.on('complete', (sessionId: string, claudeSessionId: string | null) => {
    mediaSelectionBySession.delete(sessionId);
    mediaTurnAccountScopeBySession.delete(sessionId);
    skinRuntimeController?.handleRuntimeComplete(sessionId);
    clearSessionMediaReferences(sessionId);
    if (!canViewCoworkSession(sessionId)) return;
    getDesktopNotificationManager().handleComplete(sessionId);
    settleCoworkTurnUsage(sessionId, { runIds: runtime.getTurnRunIds(sessionId) });
    const remoteRunId = remoteBridge?.sessionReads.completionRun(sessionId);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      win.webContents.send(CoworkIpcChannel.StreamComplete, { sessionId, claudeSessionId, remoteRunId });
    });
    // If this session used a server model, notify renderer to refresh quota.
    try {
      if (shouldRefreshServerQuotaForSession(sessionId)) {
        const windows = BrowserWindow.getAllWindows();
        windows.forEach(win => {
          if (win.isDestroyed()) return;
          win.webContents.send(AuthIpcChannel.QuotaChanged);
        });
      }
    } catch {
      // ignore
    }
  });

  runtime.on('error', (sessionId: string, error: string) => {
    coworkTurnErrorFallback.recordRuntimeError(sessionId);
    mediaSelectionBySession.delete(sessionId);
    mediaTurnAccountScopeBySession.delete(sessionId);
    skinRuntimeController?.handleRuntimeError(sessionId);
    clearSessionMediaReferences(sessionId);
    // A failed turn may still have consumed credits before it stopped.
    settleCoworkTurnUsage(sessionId, { runIds: runtime.getTurnRunIds(sessionId) });
    // Persist the error status so reloads and recovery reflect the failed turn.
    try {
      getCoworkStore().updateSession(sessionId, { status: 'error' });
    } catch {
      /* ignore */
    }
    if (!canViewCoworkSession(sessionId)) return;
    const windows = BrowserWindow.getAllWindows();
    windows.forEach(win => {
      if (win.isDestroyed()) return;
      win.webContents.send(CoworkIpcChannel.StreamError, { sessionId, error });
    });
    try {
      if (shouldRefreshServerQuotaForSession(sessionId)) {
        windows.forEach(win => {
          if (!win.isDestroyed()) {
            win.webContents.send(AuthIpcChannel.QuotaChanged);
          }
        });
      }
    } catch {
      // Quota refresh is best-effort after a runtime error.
    }
  });

  coworkRuntimeForwarderBound = true;
};

let taskUsageAnalytics: TaskUsageAnalytics | undefined;
const getTaskUsageAnalytics = (): TaskUsageAnalytics => {
  taskUsageAnalytics ??= new TaskUsageAnalytics({
    report: event => { void getMainLogReporter().report(event); },
    getOwner: () => {
      if (getStore().get<{ usageAnalyticsEnabled?: boolean }>('app_config')?.usageAnalyticsEnabled === false) return null;
      const user = getStore().get<{ yid?: string; userId?: string }>('auth_user');
      return user?.yid?.trim() || user?.userId?.trim() || '';
    },
    getSession: id => getCoworkStore().getSession(id),
    getSkills: () => getSkillManager().listSkills(),
    getMcpServerNames: () => dshBootstrap?.getMcpServerNames() ?? [],
    getResourceSalt: () => getResourceAnalyticsSalt(getStore()),
    getAgent: id => getAgentManager().getAgent(id),
    updateMessage: (sessionId, id, metadata) => { getCoworkStore().updateMessage(sessionId, id, { metadata }); },
  });
  return taskUsageAnalytics;
};

const getCoworkEngineRouter = () => {
  if (!coworkEngineRouter) {
    coworkEngineRouter = new CoworkEngineRouter({
      getCurrentEngine: resolveCoworkAgentEngine,
      dshRuntime: getDshBootstrap().runtimeAdapter,
      analytics: getTaskUsageAnalytics(),
    });
  }
  return coworkEngineRouter;
};

let coworkTempJanitor: CoworkTempJanitor | null = null;

const getCoworkTempJanitor = (): CoworkTempJanitor => {
  if (!coworkTempJanitor) {
    coworkTempJanitor = createCoworkTempJanitor({
      listAllCwds: () => getCoworkStore().listRecentSessionCwds(0),
      listActiveCwds: () => {
        try {
          const activeSessionIds = getCoworkEngineRouter().getActiveSessionIds();
          return getCoworkStore().listSessionCwds(activeSessionIds);
        } catch (error) {
          console.warn('[CoworkTempJanitor] failed to resolve active session cwds:', error);
          return [];
        }
      },
      listLegacyDirs: () => getLegacySqliteBackupDirs(app.getPath('userData')),
    });
  }
  return coworkTempJanitor;
};

const getDesktopNotificationManager = (): DesktopNotificationManager => {
  if (!desktopNotificationManager) {
    desktopNotificationManager = new DesktopNotificationManager({
      getWindow: () => mainWindow,
      getNotificationIconPath,
      getNotificationSettings: () =>
        getStore().get<AppConfigSettings>('app_config')?.notificationSettings,
      getSessionTitle: (sessionId: string) => {
        if (!canViewCoworkSession(sessionId)) return null;
        try {
          return getCoworkStore().getSession(sessionId, 0)?.title ?? null;
        } catch {
          return null;
        }
      },
      focusMainWindow: focusMainWindowForReason,
      openSession: (sessionId: string) => {
        const targetWindow = mainWindow && !mainWindow.isDestroyed()
          ? mainWindow
          : ensureMainWindowForReason?.('desktop notification') ?? null;
        if (!targetWindow || targetWindow.isDestroyed()) {
          console.warn(`[DesktopNotification] could not open session ${sessionId} because no main window was available`);
          return;
        }

        pendingOpenSessionFromNotificationId = sessionId;
        if (targetWindow.webContents.isLoadingMainFrame()) {
          targetWindow.webContents.once('did-finish-load', flushOpenSessionFromNotification);
          return;
        }

        flushOpenSessionFromNotification();
      },
      updateTrayReminder: (count: number, onClick?: () => void) => {
        updateTrayReminder(() => isQuitting ? null : mainWindow, { count, onClick });
      },
    });
  }
  return desktopNotificationManager;
};

let capabilityUsageStore: CapabilityUsageStore | null = null;
const getCapabilityUsageStore = (): CapabilityUsageStore => {
  if (!capabilityUsageStore) {
    capabilityUsageStore = new CapabilityUsageStore(getStore().getDatabase());
  }
  return capabilityUsageStore;
};

let contextCleanupService: ContextCleanupService | null = null;
const getContextCleanupService = (): ContextCleanupService => {
  if (!contextCleanupService) {
    const dshHomeDir = path.join(app.getPath('userData'), DSH_PROFILE_DIR_NAME);
    contextCleanupService = new ContextCleanupService({
      usageStore: getCapabilityUsageStore(),
      kvStore: getStore(),
      dshHomeDir,
      listSkills: () => getSkillManager().listSkills().map(skill => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        enabled: skill.enabled,
        isBuiltIn: skill.isBuiltIn,
        canDisable: skill.canDisable,
        updatedAt: skill.updatedAt,
        skillDirPath: skill.skillPath ? path.dirname(skill.skillPath) : undefined,
      })),
      setSkillsEnabledBatch: (ids, enabled) => {
        getSkillManager().setSkillsEnabledBatch(ids, enabled);
      },
      listMcpServers: () => getMcpRuntime().getStore().listServers().map(srv => ({
        id: srv.id,
        name: srv.name,
        description: srv.description,
        enabled: srv.enabled,
        createdAt: srv.createdAt,
      })),
      setMcpServerEnabled: (id, enabled) => getMcpRuntime().getStore().setEnabled(id, enabled),
      listAgents: () => getAgentManager().listAgents().map(agent => ({
        id: agent.id,
        name: agent.name,
        skillIds: agent.skillIds,
        enabled: agent.enabled,
      })),
      isDecisionModelActive: () => isDecisionModelActive(readDecisionModelConfig(getStore())),
      getDecisionModelUpdatedAt: () => {
        try {
          const row = getStore().getDatabase()
            .prepare('SELECT updated_at FROM kv WHERE key = ?')
            .get(DECISION_MODEL_CONFIG_STORE_KEY) as { updated_at?: number } | undefined;
          return typeof row?.updated_at === 'number' ? row.updated_at : null;
        } catch {
          return null;
        }
      },
      setDecisionModelEnabled: (enabled) => {
        const prev = readDecisionModelConfig(getStore());
        getStore().set(DECISION_MODEL_CONFIG_STORE_KEY, { ...prev, enabled });
      },
      listScheduledTasks: () => (dshBootstrap?.scheduler.listTasks() ?? []).map(task => ({
        id: task.id,
        name: task.name,
        enabled: task.enabled,
        prompt: task.payload?.kind === 'agentTurn' ? task.payload.message : undefined,
      })),
      syncRuntimeConfig: async (reason) => {
        await syncOpenClawConfig({ reason, restartGatewayIfRunning: false });
      },
    });
  }
  return contextCleanupService;
};

const getSkillManager = () => {
  if (!skillManager) {
    skillManager = new SkillManager(getStore);
  }
  return skillManager;
};

const getMcpRuntime = (): McpRuntime => {
  if (!mcpRuntime) {
    mcpRuntime = new McpRuntime({
      permissionSessions: coworkPermissionSessions,
      captureAccountSnapshot: () => captureCoworkPermissionAccount(),
      registerQuestion: (...args) => getCoworkEngineRouter().registerQuestion(...args),
      settleQuestion: (...args) => getCoworkEngineRouter().settleQuestion(...args),
      getMailToken: id => dshBootstrap?.mcpOAuthManager.getToken(id) ?? null,
      getStore,
      syncOpenClawConfig,
      hostIpcServer: getHostIpcServer(),
      onAskUserRequested: (sessionId, request) => {
        getDesktopNotificationManager().handlePermissionRequest(sessionId, request);
      },
      onAskUserDismissed: (requestId) => {
        getDesktopNotificationManager().handlePermissionResolved(requestId);
      },
    });
  }
  return mcpRuntime;
};

const startAskUserServer = async (): Promise<void> => {
  const runtime = getMcpRuntime();
  await runtime.startAskUserServer();
  // Clean up any stale legacy web-search bridge file left behind by older installs.
  try {
    fs.rmSync(path.join(app.getPath('userData'), 'web-search-bridge.json'), { force: true });
  } catch {
    // Best-effort cleanup only.
  }
};

const getIMGatewayManager = () => {
  if (!imGatewayManager) {
    const sqliteStore = getStore();

    // Get Cowork dependencies for IM Cowork mode
    const runtime = getCoworkEngineRouter();
    const store = getCoworkStore();

    imGatewayManager = new IMGatewayManager(sqliteStore.getDatabase(), {
      coworkRuntime: runtime,
      coworkStore: store,
      ensureCoworkReady: async () => {
        const status = await ensureOpenClawRunningForCowork();
        if (status.phase !== 'running') {
          throw new Error(
            status.message || 'AI engine is initializing. Please try again in a moment.',
          );
        }
      },
      syncOpenClawConfig: async (
        reason?: string,
        options?: { restartGatewayIfRunning?: boolean; requireSuccess?: boolean },
      ) => {
        if (
          reason?.startsWith('im-gateway-start-batch:')
          && dshBootstrap
          && (dshBootstrap.isBootstrapInProgress() || !dshBootstrap.isInitialConfigSynced())
        ) {
          console.log('[IMGatewayManager] Skipping redundant pre-boot IM sync; initial DSH bootstrap will sync IM channels');
          return;
        }
        const result = await syncOpenClawConfig({
          reason: reason || 'im-gateway-sync',
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
        });
        if (options?.requireSuccess && !result.success) throw new Error(result.error || t('openClawConfigSyncFailed'));
      },
      ensureOpenClawGatewayConnected: async () => {
        await ensureOpenClawRunningForCowork();
      },
      getOpenClawGatewayClient: () => null,
      ensureOpenClawGatewayReady: async () => {
        await ensureOpenClawRunningForCowork();
      },
      getOpenClawSessionKeysForCoworkSession: () => [],
      getDshChannelsBridge: () => getDshBootstrap().channelsBridge,
    });

    // Forward IM events to renderer
    imGatewayManager.on('statusChange', status => {
      const visibleStatus = visibleImStatus(status, imGatewayManager!.canUseInstance);
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send(ImIpcChannel.StatusChange, visibleStatus);
        }
      });
    });

    const dshImInboundHandler = new DshImInboundHandler({
      isInboundConfigured: (platform, instance, agent) => imInboundRecovery.isConfigured(platform, instance, agent),
      canResumeInbound: (platform, instance, agent) => imInboundRecovery.canResume(platform, instance, agent),
      coworkStore: store,
      imStore: imGatewayManager.getIMStore(),
      runtime,
      sendReply: (params) => getDshBootstrap().channelsBridge.sendProactiveMessage(params),
      replyFeedback: (request) => getDshBootstrap().channelsBridge.replyFeedback(request),
      prepareMediaTurn: sessionId => prepareImMediaTurn?.(sessionId),
      getDefaultCwd: (agentId?: string) => resolveAgentDefaultWorkingDirectory(agentId) || os.homedir(),
      getWeixinOwnerUserId: (instanceId) => {
        const weixin = imGatewayManager?.getConfig().weixin;
        return instanceId === DEFAULT_IM_INSTANCE_ID ? weixin?.userId
          : weixin?.accounts?.find(account => legacyWeixinAccountId(account.accountId) === instanceId)?.userId;
      },
      notifySessionsChanged: (sessionId: string) => {
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) {
            win.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [sessionId] });
          }
        });
      },
      transcribeVoice: async (attachment) => {
        if (!createRealtimeAsrSessionForIm) {
          throw new Error('ASR service is not initialized');
        }
        return transcribeImVoiceAttachment(attachment, {
          createRealtimeSession: createRealtimeAsrSessionForIm,
          webAudioDecode: async (audioBuf: Uint8Array) => {
            const win = mainWindow && !mainWindow.isDestroyed()
              ? mainWindow
              : BrowserWindow.getAllWindows().find(w => !w.isDestroyed());
            if (!win) return null;
            const b64 = Buffer.from(audioBuf.buffer, audioBuf.byteOffset, audioBuf.byteLength).toString('base64');
            const pcmBase64 = await win.webContents.executeJavaScript(
              buildBrowserWebAudioDecodeScript(b64),
              true,
            );
            return typeof pcmBase64 === 'string' && pcmBase64
              ? Buffer.from(pcmBase64, 'base64')
              : null;
          },
        });
      },
      persistInboundImage: (sessionId, attachment) =>
        getCoworkImageOriginals().persistInboundImage(sessionId, attachment),
      receiptStore: imGatewayManager.getIMStore().getCommandReceiptStore(),
      getAgentName: (agentId) => store.getAgent(agentId)?.name,
      listAvailableModels: async () => {
        const hasAuth = Boolean(imCommandModelBridge?.hasAuth());
        const [presets, serverModels] = hasAuth && imCommandModelBridge
          ? await Promise.all([
              imCommandModelBridge.listPresets().catch(() => [] as AvailableModelPreset[]),
              imCommandModelBridge.loadServerModels().catch(() => getAllServerModelMetadata()),
            ])
          : [[] as AvailableModelPreset[], getAllServerModelMetadata()];

        const customMap = new Map<string, ImCustomProviderInput>();
        for (const provider of resolveAllEnabledProviderConfigs()) {
          for (const model of provider.models) {
            const selection = buildProviderSelection({
              apiKey: provider.apiKey,
              baseURL: provider.baseURL,
              modelId: model.id,
              apiType: provider.apiType,
              providerName: provider.providerName,
              authType: provider.authType,
              codingPlanEnabled: provider.codingPlanEnabled,
              supportsImage: model.supportsImage,
              modelName: model.name,
            });
            let bucket = customMap.get(selection.providerId);
            if (!bucket) {
              bucket = {
                providerKey: selection.providerId,
                enabled: true,
                apiKey: provider.apiKey || 'configured',
                baseUrl: provider.baseURL,
                authType: provider.authType,
                models: [],
              };
              customMap.set(selection.providerId, bucket);
            }
            bucket.models!.push({ id: selection.sessionModelId, name: model.name });
          }
        }

        return buildImModelCatalogEntries({
          presets,
          serverModels,
          customProviders: Array.from(customMap.values()),
        });
      },
      resolveEffectiveModel: (session, agentId) => {
        if (session?.modelPresetId) {
          const virtualId = modelPresetModelId(session.modelPresetId);
          const presetLabel = session.modelPresetId === ModelPresetId.Balanced
            ? t('imCommandModelPresetBalanced')
            : t('imCommandModelPresetUltimate');
          const override = session.modelOverride?.trim() || '';
          const actualSuffix = override && !override.endsWith(`/${virtualId}`) ? ` → ${override}` : '';
          return {
            ref: override || `${OpenClawProviderId.LobsteraiServer}/${virtualId}`,
            label: `${presetLabel} (${virtualId})${actualSuffix}`,
            source: ImModelSourceKind.Session,
            ...(session.thinkingLevel ? { thinkingLevel: session.thinkingLevel } : {}),
          };
        }
        if (session?.modelOverride?.trim()) {
          const ref = normalizeOpenClawModelRef(session.modelOverride.trim());
          return {
            ref,
            label: ref,
            source: ImModelSourceKind.Session,
            ...(session.thinkingLevel ? { thinkingLevel: session.thinkingLevel } : {}),
          };
        }
        const agent = store.getAgent(agentId);
        const agentModel = agent && agent.modelSelectionMode !== AgentModelSelectionMode.Inherit
          ? agent.model?.trim()
          : '';
        if (agentModel) {
          const ref = normalizeOpenClawModelRef(agentModel);
          return { ref, label: ref, source: ImModelSourceKind.Agent };
        }
        const defaultRef = resolveDefaultAgentModelRef();
        if (defaultRef) {
          const ref = normalizeOpenClawModelRef(defaultRef);
          return { ref, label: ref, source: ImModelSourceKind.Default };
        }
        return null;
      },
      applyModelSelection: async (sessionId, entry, context) => {
        if (!imCommandModelBridge) {
          throw new Error('Model switching service is not initialized');
        }
        if (entry.presetId) {
          await imCommandModelBridge.choosePreset(sessionId, entry.presetId, context);
        } else {
          await imCommandModelBridge.patchSessionModel(sessionId, entry.ref, context);
        }
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) {
            win.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [sessionId] });
          }
        });
        return { displayLabel: entry.label };
      },
      resetModelToDefault: async (sessionId, context) => {
        if (!imCommandModelBridge) {
          throw new Error('Model switching service is not initialized');
        }
        await imCommandModelBridge.patchSessionModel(sessionId, '', context);
        BrowserWindow.getAllWindows().forEach(win => {
          if (!win.isDestroyed()) {
            win.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [sessionId] });
          }
        });
      },
      getPermissionPreset: (sessionId) => getDshBootstrap().getPermissionPreset(sessionId).preset,
      setPermissionPreset: async (preset, sessionId, context) => {
        await getDshBootstrap().setPermissionPreset(preset, sessionId, () => {
          assertImCommandSessionActor(store, sessionId, context);
        });
      },
    });
    imInboundHandler = dshImInboundHandler;

    let channelStatusBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
    getDshBootstrap().hostManager.setChannelEventHandler(async (payload) => {
      if (isAuthGateBlocked()) {
        return { ok: false, blocked: true };
      }
      if (payload?.type === DSH_CHANNELS_READY_EVENT && remoteCredentialsAllowed) {
        imInboundRecovery.reset();
        return { instances: readConfiguredDshImInstances() };
      }
      if (payload?.type === DSH_POPO_PAIRING_EVENT) {
        const { instanceId, senderId } = payload;
        if (typeof instanceId !== 'string' || typeof senderId !== 'string' || !senderId
          || !imGatewayManager?.getConfig().popo.instances.some(i => i.instanceId === instanceId && i.enabled && i.dmPolicy === 'pairing')) {
          return { approved: false };
        }
        const result = requestPopoPairing(instanceId, senderId, path.join(app.getPath('userData'), DSH_PROFILE_DIR_NAME));
        return { approved: result.approved, message: result.code ? t('imPopoPairingPrompt', { code: result.code }) : undefined };
      }
      if (payload?.type === 'inbound') {
        const event = parseDshImInboundEvent(payload);
        if (!event || !remoteCredentialsAllowed || isQuitting || isDataMigrationRestoreInProgress
          || dshImInboundHandler !== imInboundHandler) return { ok: false, handled: false };
        bindCoworkRuntimeForwarder();
        try {
          void dshImInboundHandler.enqueue(event).catch((error) => {
            console.error(`[DshImInbound] Failed to handle inbound event platform=${event.platform}:`, error);
          });
          return { ok: true, handled: true };
        } catch (error) {
          console.error('[DshImInbound] Failed to persist inbound event', error);
          return { ok: false, handled: false };
        }
      }
      if (payload?.type === 'status' && imGatewayManager) {
        imInboundRecovery.status(payload.platform, payload.instanceId, payload.status);
        if (channelStatusBroadcastTimer) clearTimeout(channelStatusBroadcastTimer);
        channelStatusBroadcastTimer = setTimeout(() => {
          channelStatusBroadcastTimer = null;
          const manager = imGatewayManager;
          if (!manager) return;
          void manager.getStatusWithOpenClawRuntime()
            .then(status => manager.emit('statusChange', status))
            .catch(() => {});
        }, 150);
        channelStatusBroadcastTimer.unref?.();
      }
      return { ok: true };
    });

    imGatewayManager.on('message', message => {
      if (!canManageImPlatform(imGatewayManager!.getIMStore().getConfig(), message.platform, imGatewayManager!.canUseInstance)) return;
      const windows = BrowserWindow.getAllWindows();
      windows.forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send(ImIpcChannel.MessageReceived, message);
        }
      });
    });

    imGatewayManager.on('error', ({ platform, error }) => {
      console.error(`[IM Gateway] ${platform} error:`, error);
    });
  }
  return imGatewayManager;
};

const refreshImSessionWorkingDirectoriesForAgent = (agentId: string): number => {
  const normalizedAgentId = agentId.trim() || AgentId.Main;
  const resolvedCwd = resolveAgentDefaultWorkingDirectory(normalizedAgentId);
  if (!resolvedCwd) {
    return 0;
  }

  try {
    const imStore = getIMGatewayManager().getIMStore();
    const coworkStore = getCoworkStore();
    let updatedCount = 0;

    for (const mapping of imStore.listSessionMappings()) {
      if ((mapping.agentId || AgentId.Main) !== normalizedAgentId) {
        continue;
      }

      const session = coworkStore.getSession(mapping.coworkSessionId);
      if (!session || session.cwd === resolvedCwd) {
        continue;
      }

      coworkStore.updateSession(session.id, { cwd: resolvedCwd }, { touchUpdatedAt: false });
      updatedCount += 1;
    }

    if (updatedCount > 0) {
      console.debug(
        `[ChannelSessionSync] refreshed ${updatedCount} IM session working directories for agent ${normalizedAgentId} to ${resolvedCwd}`,
      );
    }

    return updatedCount;
  } catch (error) {
    console.warn('[ChannelSessionSync] failed to refresh IM session working directories:', error);
    return 0;
  }
};

function mergeCoworkSystemPrompt(
  systemPrompt?: string,
  defaultSystemPrompt?: string,
): string | undefined {
  return normalizeCoworkSystemPrompt(systemPrompt, defaultSystemPrompt);
}

type CoworkImageAttachmentMain = {
  name: string;
  mimeType: string;
  base64Data: string;
  sizeBytes?: number;
  localPath?: string;
  previewMimeType?: string;
  previewBase64Data?: string;
};

function validateCoworkImageAttachmentsForRuntime(
  imageAttachments?: CoworkImageAttachmentMain[],
): { ok: true } | { ok: false; error: string } {
  for (const attachment of imageAttachments ?? []) {
    const validation = validateCoworkImageAttachmentSize(attachment);
    if (!validation.ok) {
      return {
        ok: false,
        error: `Image attachment ${attachment.name} exceeds the ${formatCoworkImageAttachmentLimit(validation.maxBytes)} limit.`,
      };
    }
  }
  return { ok: true };
}

function buildCoworkUserSelectionMetadata(options: {
  prompt?: string;
  skillIds?: string[];
  kitIds?: string[];
  kitReferences?: KitReference[];
  resolvedKitCapabilities?: ResolvedKitCapabilities;
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
  imageAttachmentPreviews?: CoworkImageAttachmentPreview[];
}): Record<string, unknown> | undefined {
  const metadata: Record<string, unknown> = {
    ...(options.prompt ? buildGoalSettingMessageMetadata(options.prompt) : undefined),
  };

  if (options.skillIds?.length) {
    metadata.skillIds = options.skillIds;
  }
  if (options.kitIds?.length) {
    metadata.kitIds = options.kitIds;
    if (options.kitReferences?.length) {
      metadata.kitReferences = options.kitReferences;
    }
    if (options.resolvedKitCapabilities) {
      metadata.resolvedKitCapabilities = options.resolvedKitCapabilities;
    }
  }
  if (options.imageAttachmentPreviews?.length) {
    metadata.imageAttachmentPreviews = options.imageAttachmentPreviews;
  }
  if (options.selectedTextSnippets?.length) {
    metadata.selectedTextSnippets = options.selectedTextSnippets;
  }
  if (options.browserAnnotations?.length) {
    metadata.browserAnnotations = options.browserAnnotations;
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function normalizeSelectedTextSnippetsForIpc(value: unknown): CoworkSelectedTextSnippet[] {
  const result = normalizeCoworkSelectedTextSnippets(value);
  if (result.success === false) {
    throw new Error(`Invalid selected text snippets: ${result.error}`);
  }
  return result.snippets;
}

// 获取正确的预加载脚本路径
const PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'preload.js')
  : path.join(__dirname, '../dist-electron/preload.js');

const BROWSER_ANNOTATION_PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'browserAnnotationPreload.js')
  : path.join(__dirname, '../dist-electron/browserAnnotationPreload.js');

const DSH_EMBED_CATALOG_PRELOAD_PATH = app.isPackaged
  ? path.join(__dirname, 'dshEmbedCatalogPreload.js')
  : path.join(__dirname, '../dist-electron/dshEmbedCatalogPreload.js');

// 获取应用图标路径（Windows 使用 .ico，其他平台使用 .png）
const getAppIconPath = (): string | undefined => {
  if (process.platform !== 'win32' && process.platform !== 'linux') return undefined;
  const basePath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.join(__dirname, '..', 'resources', 'tray');
  return process.platform === 'win32'
    ? path.join(basePath, 'tray-icon.ico')
    : path.join(basePath, 'tray-icon.png');
};

const getNotificationIconPath = (): string | null => {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, 'app-icon/512x512.png'),
        path.join(process.resourcesPath, 'icon.icns'),
      ]
    : [
        path.join(__dirname, 'build/icons/png/512x512.png'),
        path.join(__dirname, '../build/icons/png/512x512.png'),
      ];
  return candidates.find(candidate => fs.existsSync(candidate)) ?? null;
};

// 保存对主窗口的引用
let mainWindow: BrowserWindow | null = null;
const dataMigrationRestoreProgressWindow = createRestoreProgressWindowController();
let desktopNotificationManager: DesktopNotificationManager | null = null;
let desktopCompanionManager: DesktopCompanionManager | null = null;
let messageSpeechController: MessageSpeechController | null = null;
let ensureMainWindowForReason: ((reason: string) => BrowserWindow | null) | null = null;
let isOpenSessionFromNotificationReady = false;
let pendingOpenSessionFromNotificationId: string | null = null;

const flushOpenSessionFromNotification = (): void => {
  if (!pendingOpenSessionFromNotificationId || !isOpenSessionFromNotificationReady) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isLoadingMainFrame()) return;

  const sessionId = pendingOpenSessionFromNotificationId;
  pendingOpenSessionFromNotificationId = null;
  console.log(`[DesktopNotification] opening session ${sessionId} from notification`);
  if (!canViewCoworkSession(sessionId)) return;
  mainWindow.webContents.send(CoworkIpcChannel.OpenSessionFromNotification, { sessionId });
};

const focusMainWindowForReason = (reason: string): void => {
  if (isQuitting) return;
  const targetWindow = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow
    : ensureMainWindowForReason?.(reason) ?? null;
  if (!targetWindow || targetWindow.isDestroyed()) {
    console.warn(`[Main] no main window was available after ${reason}`);
    return;
  }
  try {
    if (targetWindow.isMinimized()) targetWindow.restore();
    if (!targetWindow.isVisible()) targetWindow.show();
    if (!targetWindow.isFocused()) targetWindow.focus();
    if (process.platform === 'darwin') {
      app.focus({ steal: true });
    }
    console.log(`[Main] focused main window after ${reason}`);
  } catch (error) {
    console.warn(`[Main] failed to focus main window after ${reason}:`, error);
  }
};

let isQuitting = false;
let isDataMigrationRestoreInProgress = false;
let isHidingMainWindowAfterFullScreen = false;

const hideMainWindowForClose = (win: BrowserWindow): void => {
  if (win.isDestroyed()) return;

  if (!isMac || !win.isFullScreen()) {
    console.log(`[Main] hiding main window for close, platform=${process.platform}, fullscreen=${win.isFullScreen()}, maximized=${win.isMaximized()}, visible=${win.isVisible()}`);
    win.hide();
    return;
  }

  if (isHidingMainWindowAfterFullScreen) {
    console.log('[Main] hide after full-screen close is already pending');
    return;
  }

  console.log('[Main] main window close requested while macOS full-screen; leaving full-screen before hiding');
  isHidingMainWindowAfterFullScreen = true;
  let settled = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const finish = (source: 'leave-full-screen' | 'timeout') => {
    if (settled) return;
    settled = true;
    isHidingMainWindowAfterFullScreen = false;
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (!win.isDestroyed()) {
      console.log(`[Main] hiding main window after macOS full-screen exit, source=${source}, fullscreen=${win.isFullScreen()}, visible=${win.isVisible()}`);
      win.hide();
    }
  };

  win.once('leave-full-screen', () => {
    setTimeout(() => finish('leave-full-screen'), 100);
  });
  fallbackTimer = setTimeout(() => finish('timeout'), 1_500);
  try {
    win.setFullScreen(false);
  } catch (error) {
    console.warn('[Main] failed to leave macOS full-screen before hiding main window:', error);
    finish('timeout');
  }
};

// 存储活跃的流式请求控制器
const activeStreamControllers = new Map<string, AbortController>();

// Media generation selection and authenticated owner per session turn.
const mediaSelectionBySession = new Map<string, AccountBoundValue<MediaSelectionState>>();
const mediaTurnAccountScopeBySession = new Map<string, MediaAccountScope>();
function bindSessionMediaTurn(sessionId: string, scope: MediaAccountScope | null, selection?: MediaSelectionState): void {
  if (scope) mediaTurnAccountScopeBySession.set(sessionId, scope);
  else mediaTurnAccountScopeBySession.delete(sessionId);
  if (scope && selection) mediaSelectionBySession.set(sessionId, bindAccountValue(selection, scope));
  else mediaSelectionBySession.delete(sessionId);
}
const mediaRunAccountScopes = new MediaRunAccountScopes();
let resolveCurrentMediaAccountScope = (): MediaAccountScope | null => null;

// Media attachment references per session (for @ mentions, FR-9)
const mediaReferencesBySession = new Map<string, MediaAttachmentRefMain[]>();
const failedImageEditIdsBySession = new Map<string, Set<string>>();
const electronMediaReferenceImageCodec: MediaReferenceImageCodec = {
  decode: bytes => nativeImage.createFromBuffer(bytes),
};
const markImageEditFailedForSession = (targetSessionId: string | undefined, editId: string | undefined): void => {
  if (!targetSessionId || !editId) return;
  let failed = failedImageEditIdsBySession.get(targetSessionId);
  if (!failed) {
    failed = new Set<string>();
    failedImageEditIdsBySession.set(targetSessionId, failed);
  }
  failed.add(editId);
};
const setSessionMediaReferences = (targetSessionId: string, refs: MediaAttachmentRefMain[]): void => {
  mediaReferencesBySession.set(targetSessionId, refs);
  failedImageEditIdsBySession.delete(targetSessionId);
};
const clearSessionMediaReferences = (targetSessionId: string): void => {
  mediaReferencesBySession.delete(targetSessionId);
  failedImageEditIdsBySession.delete(targetSessionId);
};
const clearAllSessionMediaReferences = (): void => {
  mediaReferencesBySession.clear();
  failedImageEditIdsBySession.clear();
};

let coworkImageOriginals: CoworkImageOriginalStore | null = null;
const getCoworkImageOriginals = (): CoworkImageOriginalStore => {
  coworkImageOriginals ??= new CoworkImageOriginalStore(path.join(app.getPath('userData'), 'cowork-image-originals'));
  return coworkImageOriginals;
};
let coworkAttachmentStageService: CoworkAttachmentStageService | null = null;
const getAttachmentStageService = (): CoworkAttachmentStageService => {
  if (!coworkAttachmentStageService) {
    coworkAttachmentStageService = new CoworkAttachmentStageService(
      path.join(app.getPath('userData'), ATTACHMENT_DRAFT_DIR_NAME),
      createElectronAttachmentImageEncoder(),
    );
    void coworkAttachmentStageService.cleanupExpired().catch((): void => {});
  }
  return coworkAttachmentStageService;
};
const hydrateStagedMediaReferences = async (
  refs: MediaAttachmentRefMain[] | undefined,
): Promise<MediaAttachmentRefMain[] | undefined> => {
  if (!refs?.length) return refs;
  const stageService = getAttachmentStageService();
  return Promise.all(refs.map(async (ref) => {
    const stageId = extractStageIdFromPath(ref.fileId) ?? extractStageIdFromPath(ref.localPath);
    if (!stageId) return ref;
    const loaded = await stageService.readStaged(stageId);
    if (!loaded) return ref;
    const mimeType = loaded.meta.mimeType || ref.mimeType || 'image/png';
    return {
      ...ref,
      mimeType,
      ...(loaded.meta.sourceLocalPath ? { localPath: loaded.meta.sourceLocalPath } : { localPath: undefined }),
      dataUrl: `data:${mimeType};base64,${loaded.bytes.toString('base64')}`,
    };
  }));
};
const buildMessageEditAttachmentDeps = (): Pick<
  PrepareMessageEditDeps,
  'readDurableImage' | 'readDurableFile' | 'stageRestoredBytes'
> => ({
  readDurableImage: (sessionId, ref) => (
    getDshBootstrap().runtimeAdapter.readDurableSessionAttachment(
      sessionId,
      ref as unknown as Record<string, unknown>,
    )
  ),
  readDurableFile: (ref) => (
    readDshLocalFileAttachment(path.join(app.getPath('userData'), DSH_PROFILE_DIR_NAME), ref)
  ),
  stageRestoredBytes: async (input) => {
    const staged = await getAttachmentStageService().stageBytes(input);
    if (!staged.ok) return null;
    return {
      stageId: staged.staged.stageId,
      name: staged.staged.name,
      kind: staged.staged.kind,
      mimeType: staged.staged.mimeType,
      byteSize: staged.staged.byteSize,
      ...(staged.staged.sourceLocalPath ? { sourceLocalPath: staged.staged.sourceLocalPath } : {}),
      ...(staged.staged.previewDataUrl ? { previewDataUrl: staged.staged.previewDataUrl } : {}),
    };
  },
});
const persistedGeneratedImageAssetsByUrl = new Map<string, PersistedGeneratedImageAsset>();
const persistedGeneratedVideoAssetsByUrl = new Map<string, PersistedGeneratedImageAsset>();

const resolveGeneratedMediaAssetMimeType = (mediaType: 'image' | 'video', url: string): string => {
  if (mediaType === 'image') {
    return inferImageMimeTypeFromDataUrl(url) || 'image/png';
  }
  return 'video/mp4';
};

// Async video task polling (FR-8)
interface MediaTaskTracker extends PersistedMediaTaskTracker {
  userMessageId?: string;
}
const pendingMediaTasks = new Map<string, MediaTaskTracker>();
const mediaTaskOwnerById = new Map<string, string>();
const mediaStatusPollCounts = new Map<string, number>();
const mediaTasksHandledByStatusPolling = new Set<string>();
let mediaTaskPollTimer: ReturnType<typeof setInterval> | null = null;
let mediaTaskPollInFlight = false;
const MEDIA_POLL_FAST_MS = 10_000;
const MEDIA_POLL_SLOW_MS = 30_000;
const MEDIA_POLL_MEDIUM_MS = 120_000;
const MEDIA_POLL_IDLE_MS = 600_000;
const MEDIA_POLL_FAST_COUNT = 6;
const MEDIA_POLL_SLOW_COUNT = 18;
const MEDIA_POLL_MEDIUM_COUNT = 10;
const MEDIA_TASK_DEFAULT_TIMEOUT_MS = 172_800_000;
const getMediaTaskStore = () => new MediaTaskStore(getStore());
const getOwnedDurableMediaTask = (taskId: string): MediaTaskTracker | undefined => {
  const scope = resolveCurrentMediaAccountScope();
  return scope ? getMediaTaskStore().findOwnedTask(taskId, scope.ownerAccountKey, getServerApiBaseUrl()) : undefined;
};
const isDurableMediaTask = (taskId: string): boolean => pendingMediaTasks.get(taskId)?.protocolVersion === MediaProtocol.Durable
  || getOwnedDurableMediaTask(taskId)?.protocolVersion === MediaProtocol.Durable;

const rememberMediaTaskOwnership = (
  ownerAccountKey: string,
  ...taskIds: unknown[]
): void => {
  rememberMediaTaskOwnerAliases(mediaTaskOwnerById, ownerAccountKey, taskIds);
};

const resolveMediaTaskOwner = (taskId: unknown): string | undefined => {
  const normalizedTaskId = String(taskId ?? '').trim();
  if (!normalizedTaskId) return undefined;
  return pendingMediaTasks.get(normalizedTaskId)?.ownerAccountKey
    ?? mediaTaskOwnerById.get(normalizedTaskId)
    ?? getOwnedDurableMediaTask(normalizedTaskId)?.ownerAccountKey;
};

const normalizeOptionalMediaModelId = (modelId: string | undefined): string | undefined => {
  const canonicalModelId = canonicalizeMediaModelId(modelId);
  return canonicalModelId || undefined;
};

const normalizeMediaSelectionState = (selection?: MediaSelectionState): MediaSelectionState | undefined => {
  if (!selection) return undefined;
  const normalized: MediaSelectionState = {
    ...selection,
    modelId: normalizeOptionalMediaModelId(selection.modelId),
    imageModelId: normalizeOptionalMediaModelId(selection.imageModelId),
    videoModelId: normalizeOptionalMediaModelId(selection.videoModelId),
  };
  const displayModelId = normalized.modelId || normalized.imageModelId || normalized.videoModelId;
  if (displayModelId) {
    normalized.modelName = mediaModelDisplayName(displayModelId, selection.modelName);
  }
  return normalized;
};

const resolveMediaSelectionForSession = (sessionId: string | null): MediaSelectionState | undefined => {
  let current = sessionId?.trim() || null;
  const seen = new Set<string>();

  for (let depth = 0; current && depth < 16; depth++) {
    if (seen.has(current)) return undefined;
    seen.add(current);

    const selection = normalizeMediaSelectionState(resolveAccountBoundValue(
      mediaSelectionBySession.get(current),
      resolveCurrentMediaAccountScope(),
    ));
    if (selection) {
      return selection;
    }

    try {
      current = getCoworkParentSessionId(getStore().getDatabase(), current);
    } catch (error) {
      console.warn('[MediaGeneration] failed to resolve parent media selection:', error);
      return undefined;
    }
  }

  return undefined;
};

const resolveMediaTurnAccountScopeForSession = (
  sessionId: string | null,
): MediaAccountScope | null => {
  let current = sessionId?.trim() || null;
  const seen = new Set<string>();

  for (let depth = 0; current && depth < 16; depth++) {
    if (seen.has(current)) return null;
    seen.add(current);

    const scope = mediaTurnAccountScopeBySession.get(current);
    if (scope) return scope;

    try {
      current = getCoworkParentSessionId(getStore().getDatabase(), current);
    } catch (error) {
      console.warn('[MediaGeneration] failed to resolve parent turn account scope:', error);
      return null;
    }
  }

  return null;
};

const getSkinRuntimeController = (): SkinRuntimeController => {
  if (!skinRuntimeController) {
    skinRuntimeController = new SkinRuntimeController({
      rootDir: path.join(app.getPath('userData'), 'skins'),
      getInstalledKits: () => (
        getStore().get<Record<string, InstalledKitRecord>>(KitStoreKey.Installed) ?? {}
      ),
      getParentSessionId: sessionId => (
        getCoworkParentSessionId(getStore().getDatabase(), sessionId)
      ),
      resolveSessionId: sessionKey => (
        resolveCoworkSessionIdByOpenClawSessionKey(getStore().getDatabase(), sessionKey)
      ),
      resolveMediaSelection: resolveMediaSelectionForSession,
      resolveMediaReferences: sessionId => (
        sessionId ? mediaReferencesBySession.get(sessionId) : undefined
      ),
      onChanged: notifySkinChanged,
    });
  }
  return skinRuntimeController;
};

const mediaModelIdForOutput = (model: unknown, fallback?: string): string => {
  const rawModel = typeof model === 'string' && model.trim() ? model : fallback;
  return mediaModelDisplayName(rawModel, rawModel) || 'default';
};

type HappyHorse11Selection = {
  type: 't2v' | 'i2v' | 'r2v';
  upstreamModel: string;
  reason: string;
  imageCount: number;
};

const isHappyHorse11Model = (modelId: string): boolean =>
  canonicalizeMediaModelId(modelId) === HAPPYHORSE_1_1_MODEL_ID;

const addImageInputValue = (values: Set<string>, value: unknown): void => {
  if (value == null) return;
  if (Array.isArray(value)) {
    value.forEach(item => addImageInputValue(values, item));
    return;
  }
  const text = String(value).trim();
  if (text) values.add(text);
};

const nestedMediaUrl = (value: unknown): unknown => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return (value as Record<string, unknown>).url;
  }
  return value;
};

const addImageMediaItems = (values: Set<string>, media: unknown): void => {
  if (!Array.isArray(media)) return;
  for (const item of media) {
    if (typeof item === 'string') {
      addImageInputValue(values, item);
      continue;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const mediaType = typeof record.type === 'string' ? record.type.toLowerCase() : '';
    if (mediaType.includes('video') || mediaType.includes('audio')) continue;
    addImageInputValue(values, record.url ?? nestedMediaUrl(record.image_url));
  }
};

const countVideoImageInputs = (params: Record<string, unknown>): number => {
  const images = new Set<string>();
  addImageInputValue(images, params.images);
  addImageInputValue(images, params.imageUrls);
  addImageInputValue(images, params.referenceImages);
  addImageInputValue(images, params.firstFrame);
  addImageInputValue(images, params.first_frame);
  addImageInputValue(images, params.firstFrameImage);
  addImageInputValue(images, params.first_frame_image);
  addImageInputValue(images, params.image);
  addImageInputValue(images, params.imageUrl);
  addImageInputValue(images, params.image_url);
  addImageInputValue(images, params.referenceImage);
  addImageInputValue(images, params.lastFrame);
  addImageInputValue(images, params.last_frame);
  addImageInputValue(images, params.lastFrameImage);
  addImageInputValue(images, params.last_frame_image);
  addImageMediaItems(images, params.media);

  const providerOptions = params.providerOptions;
  if (providerOptions && typeof providerOptions === 'object' && !Array.isArray(providerOptions)) {
    addImageMediaItems(images, (providerOptions as Record<string, unknown>).media);
  }
  const input = params.input;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    addImageMediaItems(images, (input as Record<string, unknown>).media);
  }

  return images.size;
};

const resolveHappyHorse11Selection = (
  modelId: string,
  params: Record<string, unknown>,
): HappyHorse11Selection | null => {
  if (!isHappyHorse11Model(modelId)) return null;
  const imageCount = countVideoImageInputs(params);
  if (imageCount === 0) {
    return {
      type: 't2v',
      upstreamModel: 'happyhorse-1.1-t2v',
      reason: '未检测到输入图片，使用文生视频子模型 happyhorse-1.1-t2v',
      imageCount,
    };
  }
  if (imageCount === 1) {
    return {
      type: 'i2v',
      upstreamModel: 'happyhorse-1.1-i2v',
      reason: '检测到 1 张输入图片，使用图生视频子模型 happyhorse-1.1-i2v',
      imageCount,
    };
  }
  return {
    type: 'r2v',
    upstreamModel: 'happyhorse-1.1-r2v',
    reason: `检测到 ${imageCount} 张输入图片，使用参考生视频子模型 happyhorse-1.1-r2v`,
    imageCount,
  };
};

type MediaStatusPollUpdate = {
  sessionId: string;
  toolCallId: string;
  details: Record<string, unknown>;
};
let lastReloadAt = Number.NEGATIVE_INFINITY;
const MIN_RELOAD_INTERVAL_MS = 5000;
const windowReloadDelayMs = () => MIN_RELOAD_INTERVAL_MS - (performance.now() - lastReloadAt);
type AppConfigSettings = {
  api?: unknown;
  app?: Record<string, unknown>;
  model?: unknown;
  providers?: Record<string, unknown>;
  shortcuts?: Record<string, unknown>;
  theme?: string;
  language?: string;
  useSystemProxy?: boolean;
  usageAnalyticsEnabled?: boolean;
  notificationSettings?: Partial<NotificationSettings>;
  browserWebAccess?: Partial<BrowserWebAccessConfig>;
};

const getUseSystemProxyFromConfig = (config?: { useSystemProxy?: boolean }): boolean => {
  return config?.useSystemProxy === true;
};

const hasBrowserHostConfigChanged = (
  previousConfig?: AppConfigSettings,
  nextConfig?: AppConfigSettings,
): boolean => JSON.stringify(normalizeBrowserWebAccessConfig(previousConfig?.browserWebAccess)) !==
  JSON.stringify(normalizeBrowserWebAccessConfig(nextConfig?.browserWebAccess));

const resolveThemeFromConfig = (config?: AppConfigSettings): 'light' | 'dark' => {
  if (config?.theme === 'dark') {
    return 'dark';
  }
  if (config?.theme === 'light') {
    return 'light';
  }
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
};

const getInitialTheme = (): 'light' | 'dark' => {
  const config = getStore().get<AppConfigSettings>('app_config');
  return resolveThemeFromConfig(config);
};

const MEDIA_STATUS_POLL_KEY_SEPARATOR = '\u0000';

const getMediaStatusPollKey = (
  sessionId: string | null,
  ownerAccountKey: string,
  taskId: string,
): string => (
  [sessionId ?? 'unknown', ownerAccountKey, taskId].join(MEDIA_STATUS_POLL_KEY_SEPARATOR)
);

const incrementMediaStatusPollCount = (
  sessionId: string | null,
  ownerAccountKey: string,
  taskId: string,
): number => {
  const key = getMediaStatusPollKey(sessionId, ownerAccountKey, taskId);
  const nextCount = (mediaStatusPollCounts.get(key) ?? 0) + 1;
  mediaStatusPollCounts.set(key, nextCount);
  return nextCount;
};

const markMediaTaskHandledByStatusPolling = (
  sessionId: string,
  ownerAccountKey: string,
  taskId: string,
): void => {
  if (isDurableMediaTask(taskId)) return;
  mediaTasksHandledByStatusPolling.add(getMediaStatusPollKey(sessionId, ownerAccountKey, taskId));
  const tracker = pendingMediaTasks.get(taskId);
  if (tracker?.ownerAccountKey === ownerAccountKey) {
    refreshMediaTaskTurnUsage(tracker);
    pendingMediaTasks.delete(taskId);
  }
};

const refreshMediaTaskTurnUsage = (tracker: MediaTaskTracker): void => {
  if (!tracker.userMessageId) return;
  void coworkTurnUsageService?.refresh(tracker.sessionId, tracker.userMessageId).catch((error) => {
    console.warn('[TurnUsage] failed to refresh completed media task usage.', error);
  });
};

const isMediaTaskHandledByStatusPolling = (
  sessionId: string,
  ownerAccountKey: string,
  taskId: string,
): boolean => (
  mediaTasksHandledByStatusPolling.has(getMediaStatusPollKey(sessionId, ownerAccountKey, taskId))
);

const clearMediaStatusPollCountsForSession = (sessionId: string): void => {
  const prefix = `${sessionId}${MEDIA_STATUS_POLL_KEY_SEPARATOR}`;
  for (const key of mediaStatusPollCounts.keys()) {
    if (key.startsWith(prefix)) {
      mediaStatusPollCounts.delete(key);
    }
  }
};

const clearHandledMediaTasksForSession = (sessionId: string): void => {
  const prefix = `${sessionId}${MEDIA_STATUS_POLL_KEY_SEPARATOR}`;
  for (const key of mediaTasksHandledByStatusPolling) {
    if (key.startsWith(prefix)) {
      mediaTasksHandledByStatusPolling.delete(key);
    }
  }
};

const clearMediaPollingStateForOwner = (ownerAccountKey: string): void => {
  const ownerSegment = `${MEDIA_STATUS_POLL_KEY_SEPARATOR}${ownerAccountKey}${MEDIA_STATUS_POLL_KEY_SEPARATOR}`;
  for (const [taskId, tracker] of pendingMediaTasks) {
    if (tracker.ownerAccountKey === ownerAccountKey) {
      pendingMediaTasks.delete(taskId);
    }
  }
  for (const key of mediaStatusPollCounts.keys()) {
    if (key.includes(ownerSegment)) {
      mediaStatusPollCounts.delete(key);
    }
  }
  for (const key of mediaTasksHandledByStatusPolling) {
    if (key.includes(ownerSegment)) {
      mediaTasksHandledByStatusPolling.delete(key);
    }
  }
  clearMediaTaskOwnerAliasesForOwner(mediaTaskOwnerById, ownerAccountKey);
};

const emitMediaStatusPollUpdate = (update: MediaStatusPollUpdate): void => {
  const payload = { ...update, details: compactMediaDetails(update.details) };
  BrowserWindow.getAllWindows().forEach(win => {
    if (win.isDestroyed()) return;
    win.webContents.send(CoworkIpcChannel.MediaStatusPollUpdate, payload);
  });
};

const getTitleBarOverlayOptions = () => {
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  return {
    color: TITLEBAR_COLORS[theme].color,
    symbolColor: TITLEBAR_COLORS[theme].symbolColor,
    height: TITLEBAR_HEIGHT,
  };
};

const updateTitleBarOverlay = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isMac && !isWindows) {
    mainWindow.setTitleBarOverlay(getTitleBarOverlayOptions());
  }
  // Also update the window background color to match the theme
  const config = getStore().get<AppConfigSettings>('app_config');
  const theme = resolveThemeFromConfig(config);
  mainWindow.setBackgroundColor(theme === 'dark' ? '#0F1117' : '#FFFFFF');
};

const applyProxyPreference = async (useSystemProxy: boolean): Promise<void> => {
  setSystemProxyEnabled(useSystemProxy);
  // TUN-mode proxies capture traffic whatever this preference says. Run DNS
  // fake-IP probing and session proxy mode application concurrently with
  // bounded timeouts so a wedged NetworkService or slow WPAD never hangs boot.
  await Promise.all([
    refreshFakeIpNetworkState().catch(error => {
      console.warn('[Main] Failed to refresh fake-IP network state:', error);
    }),
    setSessionProxyModeWithTimeout(useSystemProxy ? 'system' : 'direct'),
  ]);

  if (!useSystemProxy) {
    restoreOriginalProxyEnv();
    console.log('[Main] System proxy disabled (direct mode).');
    return;
  }

  const { proxyUrl, targetUrl } = await resolveSystemProxyUrlForTargets();
  applySystemProxyEnv(proxyUrl);

  if (proxyUrl) {
    console.log(`[Main] System proxy enabled for process env via ${targetUrl}:`, proxyUrl);
  } else {
    console.warn('[Main] System proxy mode enabled, but no proxy endpoint was resolved (DIRECT).');
  }
};

const windowStatePersist = createWindowStatePersistManager({
  getMainWindow: () => mainWindow,
  getStore,
});

const showSystemMenu = (position?: { x?: number; y?: number }) => {
  if (!isWindows) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const isMaximized = mainWindow.isMaximized();
  const menu = Menu.buildFromTemplate([
    { label: 'Restore', enabled: isMaximized, click: () => mainWindow.restore() },
    { role: 'minimize' },
    { label: 'Maximize', enabled: !isMaximized, click: () => mainWindow.maximize() },
    { type: 'separator' },
    { role: 'close' },
  ]);

  menu.popup({
    window: mainWindow,
    x: Math.max(0, Math.round(position?.x ?? 0)),
    y: Math.max(0, Math.round(position?.y ?? 0)),
  });
};

const EDIT_CONTEXT_FORM_CONTROLS = new Set<ContextMenuParams['formControlType']>([
  'input-email',
  'input-number',
  'input-password',
  'input-search',
  'input-telephone',
  'input-text',
  'input-url',
  'text-area',
]);

const shouldShowEditContextMenu = (params: ContextMenuParams): boolean =>
  params.isEditable && EDIT_CONTEXT_FORM_CONTROLS.has(params.formControlType);

const hasReadOnlySelection = (params: ContextMenuParams): boolean =>
  !params.isEditable && params.selectionText.length > 0;

const shouldShowTextContextMenu = (params: ContextMenuParams): boolean =>
  shouldShowEditContextMenu(params) || hasReadOnlySelection(params);

const installEditContextMenu = (webContents: WebContents) => {
  webContents.on('context-menu', (_event, params) => {
    if (!shouldShowTextContextMenu(params)) return;

    const isEditContext = shouldShowEditContextMenu(params);

    const template: MenuItemConstructorOptions[] = [];

    template.push(
      { label: t('contextMenuCut'), role: 'cut', enabled: isEditContext && params.editFlags.canCut },
      { label: t('contextMenuCopy'), role: 'copy', enabled: isEditContext ? params.editFlags.canCopy : true },
      { label: t('contextMenuPaste'), role: 'paste', enabled: isEditContext && params.editFlags.canPaste },
      { type: 'separator' },
      { label: t('contextMenuSelectAll'), role: 'selectAll', enabled: isEditContext && params.editFlags.canSelectAll },
    );

    const targetWindow = BrowserWindow.fromWebContents(webContents);
    if (!targetWindow || targetWindow.isDestroyed()) return;

    try {
      Menu.buildFromTemplate(template).popup({
        window: targetWindow,
        x: params.x,
        y: params.y,
      });
    } catch (error) {
      console.warn('[Main] failed to show edit context menu:', error);
    }
  });
  console.log('[Main] edit context menu installed for main window.');
};

const scheduleReload = (reason: string, webContents?: WebContents) => {
  const target = webContents ?? mainWindow?.webContents;
  if (!target || target.isDestroyed()) {
    return;
  }
  if (windowReloadDelayMs() > 0) {
    console.warn(`Skipping reload (${reason}); last reload was ${Math.round(performance.now() - lastReloadAt)}ms ago.`);
    return;
  }
  lastReloadAt = performance.now();
  console.warn(`Reloading window due to ${reason}`);
  target.reloadIgnoringCache();
};

// 确保应用程序只有一个实例
const gotTheLock = app.requestSingleInstanceLock();
if (process.platform === 'win32') console.log('[Main] single-instance lock', { pid: process.pid, acquired: gotTheLock });

if (!gotTheLock) {
  if (isDev) {
    console.warn('[Main] Development startup skipped: another LobsterAI instance is already running. Quit that instance and restart electron:dev to load the current source.');
  }
  app.quit();
} else {
  // Register custom protocol for OAuth callback
  if (!app.isPackaged) {
    // The OS does not inherit our shell environment. Replay the profile before
    // acquiring the single-instance lock, and the renderer URL for cold launches.
    app.setAsDefaultProtocolClient('lobsterai', process.execPath, buildDevelopmentProtocolArgs({
      entryPoint: path.resolve(process.argv[1]),
      userDataDir: app.getPath('userData'),
      isDev,
      serverUrl: DEV_SERVER_URL,
    }));
  } else {
    app.setAsDefaultProtocolClient('lobsterai');
  }

  const authLoginAttempt = new AuthLoginAttempt();
  const authCallbackRouter = new AuthCallbackRouter({
    acceptsCallback: () => authLoginAttempt.acceptsCallback(),
    getTarget: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      return mainWindow.webContents;
    },
    onParseError: error => {
      console.error('[Main] Failed to parse deep link:', error);
    },
  });

  /**
   * Parse a lobsterai:// deep link and send (or buffer) the auth code.
   */
  const handleDeepLink = (url: string) => {
    authCallbackRouter.handleDeepLink(url);
  };

  // First-frame gate for window activation. Showing a window whose renderer
  // has never painted produces a stuck plain-white window (field case: slow
  // first load after install while security software scans the fresh files,
  // user clicks the desktop icon, second-instance force-showed the blank
  // window). Activation requests arriving before the first frame are queued
  // and honored from ready-to-show / did-finish-load.
  let hasRenderedFirstFrame = false;
  let pendingShowOnFirstFrame = false;

  const focusMainWindow = (reason: string) => {
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) {
      console.log(`[Main] skipped focus after ${reason}`, { isQuitting, hasWindow: !!mainWindow, destroyed: mainWindow?.isDestroyed() });
      return;
    }
    try {
      if (!mainWindow.isVisible() && !hasRenderedFirstFrame) {
        pendingShowOnFirstFrame = true;
        console.log(`[Main] deferred showing main window after ${reason}: renderer has not painted yet`);
        return;
      }
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.moveTop();
      if (!mainWindow.isFocused()) mainWindow.focus();
      if (process.platform === 'darwin') {
        app.focus({ steal: true });
      }
      if (process.platform === 'win32') {
        const wasAlwaysOnTop = mainWindow.isAlwaysOnTop();
        mainWindow.setAlwaysOnTop(true, 'normal');
        mainWindow.show();
        mainWindow.focus();
        mainWindow.setAlwaysOnTop(wasAlwaysOnTop, 'normal');
        mainWindow.flashFrame(false);
      }
      console.log(`[Main] focused main window after ${reason}`, { visible: mainWindow.isVisible(), focused: mainWindow.isFocused() });
    } catch (error) {
      console.warn(`[Main] failed to focus main window after ${reason}:`, error);
    }
  };

  ipcMain.on('log:fromRenderer', (_event, level: string, tag: string, message: string) => {
    if (logSettingsOpenFromRenderer(tag, message)) return;
    const fn = level === 'error' ? console.error
      : level === 'warn' ? console.warn
        : level === 'debug' ? console.debug
          : console.log;
    // Keep renderer diagnostics useful without allowing an accidental large
    // payload or malformed tag to inflate the main-process log indefinitely.
    const safeTag = (typeof tag === 'string' ? tag : 'Unknown')
      .replace(/[^a-zA-Z0-9_.-]/g, '_')
      .slice(0, 64) || 'Unknown';
    const safeMessage = (typeof message === 'string' ? message : String(message ?? ''))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2_000);
    fn(`[Renderer][${safeTag}] ${safeMessage}`);
  });

  // Allow renderer to retrieve a buffered auth code on init
  ipcMain.handle(AuthIpcChannel.GetPendingCallback, () =>
    authCallbackRouter.markListenerReadyAndConsumePending());

  // macOS: handle open-url event for deep links
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  // macOS: Finder "Open With" and drops on the Dock icon. electron-builder.json
  // declares public.content/public.archive/public.folder for the Open With
  // menu, which ignores the public.data wildcard (that one only widens Dock
  // drops). Cold starts deliver this before `ready`, so paths wait in the
  // queue until the renderer takes them.
  const openWithPathQueue = new OpenWithPathQueue({
    getTarget: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (isDataMigrationRestoreInProgress) {
      console.log('[OpenWith] ignored open-file while data restore is in progress.');
      return;
    }
    console.debug('[OpenWith] queued a path from macOS open-file');
    // A multi-selection arrives as one event per item; focus the window once.
    if (!openWithPathQueue.enqueue(filePath)) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      focusMainWindow('open with');
    } else if (hasRenderedFirstFrame) {
      // The window was closed after startup; recreate it as a Dock click would.
      focusMainWindowForReason('open with');
    }
  });

  // Windows: Explorer "Open with" (registered by scripts/nsis-installer.nsh)
  // starts LobsterAI.exe "<path>"; a running instance gets that command line
  // in second-instance below.
  const collectWindowsOpenWithArgv = (argv: string[], cwd: string) => (
    process.platform === 'win32'
      ? collectOpenWithArgv(argv, {
        cwd,
        appPath: process.defaultApp ? app.getAppPath() : undefined,
        isExistingPath: fs.existsSync,
      })
      : []
  );

  const launchOpenWithArgs = new Set<string>();
  for (const entry of collectWindowsOpenWithArgv(process.argv, process.cwd())) {
    launchOpenWithArgs.add(entry.arg);
    openWithPathQueue.enqueue(entry.path);
  }
  if (launchOpenWithArgs.size > 0) {
    console.log(`[OpenWith] launched with ${launchOpenWithArgs.size} path(s) from Explorer`);
  }

  // app.relaunch() reuses the launch command line; leave out the paths
  // Explorer passed so a relaunch does not open them again.
  const relaunchApp = (): void => {
    if (launchOpenWithArgs.size === 0) {
      app.relaunch();
      return;
    }
    app.relaunch({ args: process.argv.slice(1).filter(arg => !launchOpenWithArgs.has(arg)) });
  };

  ipcMain.handle(AppIpcChannel.ConsumeOpenWithPaths, event => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender.id !== mainWindow.webContents.id) {
      return [];
    }
    const paths = openWithPathQueue.consume();
    if (paths.length > 0) {
      console.log(`[OpenWith] renderer took ${paths.length} queued path(s)`);
    }
    return paths;
  });

  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    console.debug('[Main] second-instance event', { commandLine, workingDirectory });
    // An OpenClaw child that runs a bundled script through the app binary
    // without ELECTRON_RUN_AS_NODE lands here; it must not attach the script
    // to the prompt or pull the window to the front.
    const bundledPathArg = findBundledPathArg(commandLine, {
      cwd: workingDirectory,
      bundledRoots: [process.resourcesPath, dshBootstrap?.runtimeDir]
        .filter((root): root is string => Boolean(root)),
    });
    if (bundledPathArg) {
      console.warn(`[Main] ignored a second instance started with a bundled file: ${bundledPathArg}`);
      return;
    }
    if (isDataMigrationRestoreInProgress) {
      console.log('[DataMigration] ignored second-instance activation while restore is in progress.');
      return;
    }

    // Check for deep link in command line args (Windows/Linux)
    const deepLink = commandLine.find(arg => arg.startsWith('lobsterai://'));
    if (deepLink) {
      handleDeepLink(deepLink);
    }

    for (const entry of collectWindowsOpenWithArgv(commandLine, workingDirectory)) {
      console.debug('[OpenWith] queued a path from a second instance');
      openWithPathQueue.enqueue(entry.path);
    }

    focusMainWindow('second instance activation');
  });

  // IPC 处理程序
  // One-shot arrival log: renderer startup has stalled on this invoke in the
  // field, and this line tells whether the request reached the main process.
  let firstStoreGetLogged = false;
  ipcMain.handle('store:get', (_event, key) => {
    if (!firstStoreGetLogged) {
      firstStoreGetLogged = true;
      console.log(`[Main] first store:get IPC received from renderer, key=${String(key)}`);
    }
    return getStore().get(key);
  });

  ipcMain.handle('store:set', async (_event, key, value) => {
    const previousAppConfig = key === 'app_config'
      ? getStore().get<AppConfigSettings>('app_config')
      : undefined;
    getStore().set(key, value);
    if (key === 'app_config') {
      const nextAppConfig = value as AppConfigSettings | undefined;
      const previousNotificationSettings = normalizeNotificationSettings(
        previousAppConfig?.notificationSettings,
      );
      const nextNotificationSettings = normalizeNotificationSettings(
        nextAppConfig?.notificationSettings,
      );
      if (
        previousNotificationSettings.taskCompletionNotificationMode !== TaskCompletionNotificationMode.Off &&
        nextNotificationSettings.taskCompletionNotificationMode === TaskCompletionNotificationMode.Off
      ) {
        getDesktopNotificationManager().clearAllCompletions('task completion notifications disabled');
      }
      if (
        previousNotificationSettings.permissionNotificationsEnabled &&
        !nextNotificationSettings.permissionNotificationsEnabled
      ) {
        getDesktopNotificationManager().closeWaitingNotifications(
          WaitingNotificationKind.Permission,
          'permission notifications disabled',
        );
      }
      if (
        previousNotificationSettings.questionNotificationsEnabled &&
        !nextNotificationSettings.questionNotificationsEnabled
      ) {
        getDesktopNotificationManager().closeWaitingNotifications(
          WaitingNotificationKind.Question,
          'question notifications disabled',
        );
      }
      const browserHostConfigChanged = hasBrowserHostConfigChanged(previousAppConfig, nextAppConfig);
      if (browserHostConfigChanged || previousAppConfig?.useSystemProxy !== nextAppConfig?.useSystemProxy) {
        agentBrowserHost?.refreshConfig();
        if (browserHostConfigChanged && dshBootstrap?.hostManager.isReady()) {
          void dshBootstrap.syncMcpServersOnly('browser-display-mode-changed');
        }
        if (externalBrowserHost && getBrowserWebAccessConfig().displayMode !== BrowserDisplayMode.External) {
          await externalBrowserHost.dispose().catch(error => {
            console.warn('[ExternalBrowserHost] Could not close after changing browser mode:', error);
          });
        }
      }
      refreshEndpointsTestMode(getStore());
      if (previousAppConfig?.app?.testMode !== nextAppConfig?.app?.testMode) teamMcp?.reset();
      if (dshBootstrap && previousAppConfig?.app?.testMode !== nextAppConfig?.app?.testMode) {
        syncPkulawEnvironment(getMcpRuntime(), dshBootstrap.mcpOAuthManager, true);
        syncTdxEnvironment(getMcpRuntime(), dshBootstrap.mcpOAuthManager, true);
      }
      if (isAuthGateBlocked()) {
        return;
      }
      const proxyChanged = previousAppConfig?.useSystemProxy !== nextAppConfig?.useSystemProxy;
      if (proxyChanged && getDshBootstrap().getEngineStatus().phase === 'running') {
        console.log('[DSH] Deferred app_config sync to the system proxy watcher.');
        return;
      }
      await syncAccountConfig('app-config-change').catch(error => {
        console.error('[DSH] Failed to sync config after app_config update:', error);
      });
    }
  });

  ipcMain.handle('store:remove', (_event, key) => {
    getStore().delete(key);
  });

  ipcMain.handle('enterprise:getConfig', () => {
    try {
      return {
        success: true as const,
        config: getStore().get('enterprise_config') ?? null,
      };
    } catch (error) {
      console.error('[Enterprise] failed to read enterprise UI config:', error);
      throw error;
    }
  });

  registerNetworkStatusHandler({
    sender: () => mainWindow?.webContents,
    blocked: () => isQuitting || isAuthGateBlocked(),
    reconnectRemote: () => remoteBridge?.networkRestored(),
    reconnectIm: () => imGatewayManager?.reconnectAllDisconnected(),
  });

  // Log IPC handlers
  ipcMain.handle('log:getPath', () => {
    return getLogFilePath();
  });

  ipcMain.handle('log:openFolder', () => {
    const logPath = getLogFilePath();
    if (logPath) {
      shell.showItemInFolder(logPath);
    }
  });

  ipcMain.handle(LogIpc.ExportZip, async event => {
    try {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      if (!ownerWindow || ownerWindow.isDestroyed()) {
        return { success: false, error: 'Window is not available' };
      }

      const saveOptions = {
        title: 'Export Logs',
        defaultPath: path.join(app.getPath('downloads'), buildLogExportFileName()),
        filters: [{ name: 'Zip Archive', extensions: ['zip'] }],
      };

      const saveResult = await dialog.showSaveDialog(ownerWindow, saveOptions);

      if (saveResult.canceled || !saveResult.filePath) {
        return { success: true, canceled: true };
      }

      const outputPath = ensureZipFileName(saveResult.filePath);
      await processMemoryMonitor?.captureSnapshot(MemoryTelemetryTrigger.LogExport);
      const archiveResult = await exportLogsZip({
        outputPath,
        entries: getLogExportEntries(),
      });

      return {
        success: true,
        canceled: false,
        path: outputPath,
        missingEntries: archiveResult.missingEntries,
      };
    } catch (error) {
      console.error('[LogExport] export failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to export logs',
      };
    }
  });

  // Auto-launch IPC handlers
  ipcMain.handle(AppSettingsIpc.GetAutoLaunch, () => {
    const stored = getStore().get<boolean>('auto_launch_enabled');
    try {
      const status = getAutoLaunchStatus();
      if (stored !== undefined && stored !== status.enabled) {
        console.warn(
          `[AutoLaunch] stored state (${stored}) differs from OS state (${status.enabled}); ${formatAutoLaunchStatusForLog(status)}`,
        );
        getStore().set('auto_launch_enabled', status.enabled);
      }
      return { enabled: status.enabled };
    } catch (error) {
      console.error('[AutoLaunch] failed to read OS state; falling back to stored state:', error);
      return { enabled: stored ?? false };
    }
  });

  ipcMain.handle(AppSettingsIpc.SetAutoLaunch, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'Invalid parameter: enabled must be boolean' };
    }
    try {
      setAutoLaunchEnabled(enabled);
      const status = getAutoLaunchStatus();
      console.log(
        `[AutoLaunch] set requested=${enabled}, actual=${status.enabled}; ${formatAutoLaunchStatusForLog(status)}`,
      );
      if (status.enabled !== enabled) {
        return {
          success: false,
          enabled: status.enabled,
          errorCode: status.status === 'requires-approval'
            ? AppSettingsAutoLaunchErrorCode.RequiresApproval
            : AppSettingsAutoLaunchErrorCode.UpdateFailed,
        };
      }
      getStore().set('auto_launch_enabled', status.enabled);
      return { success: true, enabled: status.enabled };
    } catch (error) {
      console.error('[AutoLaunch] failed to update auto-launch setting:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set auto-launch',
      };
    }
  });

  ipcMain.handle(AppSettingsIpc.GetPreventSleep, () => {
    const enabled = remoteSettingsController?.state().keepAwakeEnabled ?? getStore().get<boolean>(PREVENT_SLEEP_STORE_KEY) ?? false;
    return { enabled };
  });

  ipcMain.handle(AppSettingsIpc.SetPreventSleep, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'Invalid parameter: enabled must be boolean' };
    }
    try {
      if (!remoteSettingsController) {
        getStore().set(PREVENT_SLEEP_STORE_KEY, enabled);
        setPreventSleepBlockerEnabled(enabled);
        return { success: true };
      }
      const state = remoteSettingsController.setKeepAwake(enabled);
      return { success: !state.keepAwakeError, error: state.keepAwakeError };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set prevent-sleep',
      };
    }
  });

  ipcMain.handle(AppSettingsIpc.GetQuitConfirmation, () => {
    return { enabled: isAppQuitConfirmationEnabled() };
  });

  ipcMain.handle(AppSettingsIpc.SetQuitConfirmation, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return { success: false, error: 'Invalid parameter: enabled must be boolean' };
    }
    try {
      getStore().set(APP_QUIT_CONFIRMATION_STORE_KEY, enabled);
      console.log(`[AppQuit] quit confirmation setting changed: enabled=${enabled}`);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set quit confirmation',
      };
    }
  });

  ipcMain.handle('app:relaunch', () => {
    console.log('[Main] app:relaunch requested, scheduling restart...');
    relaunchApp();
    quitAppWithoutConfirmation('app:relaunch');
  });

  // Window control IPC handlers
  ipcMain.on('window-minimize', () => {
    mainWindow?.minimize();
  });

  ipcMain.on('window-maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });

  ipcMain.on('window-close', (event) => {
    console.log(`[Main] window-close IPC received from renderer, url=${event.sender.getURL()}`);
    mainWindow?.close();
  });

  ipcMain.handle('window:isMaximized', () => {
    return mainWindow?.isMaximized() ?? false;
  });

  ipcMain.handle(WindowIpcChannel.IsFullscreen, () => {
    return mainWindow?.isFullScreen() ?? false;
  });

  ipcMain.on(
    'window:showSystemMenu',
    (event, position: { x?: number; y?: number } | undefined) => {
      showSystemMenu(scaleRendererCoordinates(position, event.sender.getZoomFactor()));
    },
  );

  ipcMain.handle('app:getVersion', () => app.getVersion());
  ipcMain.handle('app:getSystemLocale', () => app.getLocale());
  ipcMain.handle(AppIpcChannel.GetKeyfromAttribution, () => getKeyfromAttribution(getStore()));

  ipcMain.handle(AppIpcChannel.OpenSystemNotificationSettings, async () => {
    try {
      let url: string | null = null;
      if (process.platform === 'darwin') {
        // Deep link into this app's notification permission pane. Unpackaged
        // dev builds have no notification registration to open.
        if (!app.isPackaged) return { success: false, error: 'Unavailable in development builds' };
        url = `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${encodeURIComponent(APP_USER_MODEL_ID)}`;
      } else if (process.platform === 'win32') {
        url = 'ms-settings:notifications';
      }
      if (!url) return { success: false, error: 'Unsupported platform' };
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      console.warn('[DesktopNotification] failed to open system notification settings:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to open system notification settings',
      };
    }
  });

  // ── Auth IPC handlers ──

  let remoteTelemetryRuntime: ReturnType<typeof initializeRemoteTelemetry> | null = null;
  prepareRemoteFileRun = async (sessionId, cwd) => {
    await remoteBridge?.prepareFileRun(sessionId, [cwd, app.getPath('desktop')]);
  };
  let remoteLocalGc: RemoteLocalGc | null = null;
  let ownershipAssociations: OwnershipAssociationService | null = null;
  let ownershipBatchAssociations: OwnershipBatchAssociationService | null = null;
  let isOwnershipClaimSupportedSync: () => boolean = () => true;
  const notifyAgentCloudSyncCommitted = (): void => {
    remoteBridge?.notifyAssociationChanged([]);
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(OwnershipIpc.Changed);
      }
    }
  };
  const buildAgentCloudSyncOptInDeps = () => ({
    store: getCoworkStore(),
    gate: ownershipOperationGate,
    isBusy: (resources: { sessionIds: string[] }) =>
      resources.sessionIds.some(id => getCoworkEngineRouter().isSessionActive(id))
      || getCoworkEngineRouter().listPendingPermissions().some(item => item.sessionId === SESSION_AGNOSTIC_PERMISSION_SESSION_ID),
    waitingApprovalSessionIds: () => new Set(
      getCoworkEngineRouter()
        .listPendingPermissions()
        .map(item => item.sessionId)
        .filter(id => id !== SESSION_AGNOSTIC_PERMISSION_SESSION_ID),
    ),
    isEnterpriseScope: () => Boolean(getPersistedEnterpriseAccountContext(getStore())),
    isOwnershipClaimSupported: () => isOwnershipClaimSupportedSync(),
    onCommitted: () => notifyAgentCloudSyncCommitted(),
  });
  const ownershipBootId = crypto.randomUUID();
  let ownershipAccountEpoch = 0;
  let authAccountGeneration = 0;
  let libraryFileAccess: LibraryFileAccessPolicy | null = null;
  const captureLibraryFileAccess = (filePath: string, access?: ArtifactFileAccess) => {
    if (!libraryFileAccess) throw new Error(t('libraryFileUnavailable'));
    return libraryFileAccess.capture(filePath, access);
  };
  captureRemoteDeliveryFileAccess = filePath => captureLibraryFileAccess(filePath);
  const revalidateArtifactPreviews = (): void => {
    revalidatePreviewSessions();
    revalidateLocalFileProtocolStreams();
  };
  let authExchangeIntentSequence = 0;
  let activeAuthExchangeIntent: AuthExchangeIntentSnapshot | null = null;

  /**
   * Helper: Persist auth tokens into the kv store.
   */
  const saveAuthTokens = (accessToken: string, refreshToken: string) => {
    getStore().set(AccountStoreKey.Tokens, { accessToken, refreshToken });
  };

  // Pending profile responses can recheck the session and cached user after teardown.
  const isAuthStoreClosed = () => isQuitting && !store?.getDatabase().open;
  const getAuthTokens = (): { accessToken: string; refreshToken: string } | null => {
    if (isAuthStoreClosed()) return null;
    return getStore().get<{ accessToken: string; refreshToken: string }>(AccountStoreKey.Tokens) || null;
  };

  const captureAuthStateSnapshot = (): AuthStateSnapshot | null => {
    const tokens = getAuthTokens();
    return tokens
      ? {
        accountGeneration: authAccountGeneration,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      }
      : null;
  };

  const isCurrentAuthStateSnapshot = (snapshot: AuthStateSnapshot | null): boolean => (
    snapshot !== null
    && isAuthStateSnapshotCurrent(snapshot, authAccountGeneration, getAuthTokens())
  );

  const clearAuthTokens = () => {
    getStore().delete(AccountStoreKey.Tokens);
  };

  const getEnterpriseAccountHeaders = (): Record<string, string> => (
    buildEnterpriseAccountRequestHeaders(
      getPersistedEnterpriseAccountContext(getStore()),
    )
  );

  const getAuthUser = (): Record<string, unknown> | null => {
    if (isAuthStoreClosed()) return null;
    try {
      return getStore().get<Record<string, unknown>>(LogReporterStoreKey.AuthUser) || null;
    } catch (error) {
      console.warn('[Auth] failed to read cached auth user:', error);
      return null;
    }
  };

  const saveAuthUser = (user: Record<string, unknown>) => {
    try {
      getStore().set(LogReporterStoreKey.AuthUser, user);
    } catch (error) {
      console.warn('[Auth] failed to save auth user for attribution:', error);
    }
  };

  const currentIdentity = () => isAuthStoreClosed() ? null : readAccountIdentity(getStore().getDatabase());
  const getCurrentMediaAccountScope = (): MediaAccountScope | null => mediaScopeForIdentity(
    currentIdentity(), authAccountGeneration, cachedSubscriptionStatus === AuthSubscriptionStatus.Enterprise,
  );
  resolveCurrentMediaAccountScope = getCurrentMediaAccountScope;
  const remoteScopePendingKey = AccountStoreKey.RemotePending;
  const getCurrentRemoteOwner = (): RemoteOwner | null => remoteOwnerForIdentity(currentIdentity());

  const captureEnterpriseAuthSessionSnapshot = (
    accountScope = getCurrentMediaAccountScope(),
  ) => createEnterpriseAuthSessionSnapshot(
    accountScope,
    getPersistedEnterpriseAccountContext(getStore())?.enterpriseId,
  );

  const handleEnterpriseMembershipRevocation = createEnterpriseMembershipRevocationHandler({
    getCurrentSession: captureEnterpriseAuthSessionSnapshot,
    invalidateCurrentSession: (event) => {
      console.warn(
        '[EnterpriseAccount] invalidating revoked enterprise auth session '
        + `source=${event.source} code=${event.code} `
        + `generation=${event.requestSession?.accountGeneration ?? 'unknown'}`,
      );
      clearLocalAuthSession({
        reason: AuthSessionChangeReason.EnterpriseMembershipRevoked,
        notifyRenderer: true,
      });
    },
  });

  const notifyAuthQuotaChanged = (): void => {
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) win.webContents.send(AuthIpcChannel.QuotaChanged);
    });
  };

  const handleEnterpriseAccountContextMismatch = (
    code: number,
    requestAccountScope: MediaAccountScope | null,
  ): boolean => {
    if (code === EnterpriseApiErrorCode.NotMember) {
      return handleEnterpriseMembershipRevocation({
        code,
        source: EnterpriseMembershipRevocationSource.JsonApi,
        requestSession: captureEnterpriseAuthSessionSnapshot(requestAccountScope),
      });
    }

    const currentAccountScope = getCurrentMediaAccountScope();
    if (
      code !== EnterpriseApiErrorCode.AccountModeMismatch
      || !getAuthTokens()
      || !isMediaAccountScopeSnapshotCurrent(requestAccountScope, currentAccountScope)
    ) {
      return false;
    }

    authExchangeIntentSequence += 1;
    activeAuthExchangeIntent = null;
    authAccountGeneration += 1;
    skillManager?.team?.reset();
    teamMcp?.reset();
    const quotaGateChanged = (
      cachedSubscriptionStatus !== AuthSubscriptionStatus.Free
      || cachedMediaGenerationEntitled
    );
    cachedSubscriptionStatus = AuthSubscriptionStatus.Free;
    cachedMediaGenerationEntitled = false;
    clearAuthTokens();
    clearAuthUser();
    clearStartupAuthCache(getStore());
    clearEnterpriseAccountContext(getStore());
    clearServerModelMetadata();
    lastAuthGateSessionChangeReason = AuthSessionChangeReason.EnterpriseMembershipRevoked;
    mediaSelectionBySession.clear();
    mediaTurnAccountScopeBySession.clear();
    clearAllSessionMediaReferences();
    if (requestAccountScope) {
      clearMediaPollingStateForOwner(requestAccountScope.ownerAccountKey);
    }
    if (pendingMediaTasks.size === 0) {
      stopMediaPollTimer();
    }
    if (isAuthGateBlocked()) {
      emitAuthAccessStateChanged();
      void authGateLifecycle?.syncState('enterprise-account-context-invalidated');
    } else {
      syncOpenClawConfig({
        reason: 'enterprise-account-context-invalidated',
        restartGatewayIfRunning: quotaGateChanged,
      }).catch(error => {
        console.warn('[EnterpriseAccount] failed to sync OpenClaw after context invalidation:', error);
      });
    }

    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send(EnterpriseAccountIpcChannel.ContextInvalidated);
      }
    });

    const dialogOptions = {
      type: 'warning' as const,
      title: t('enterpriseAccountContextMismatchTitle'),
      message: t('enterpriseAccountContextMismatchMessage'),
      buttons: [t('enterpriseAccountContextMismatchConfirm')],
    };
    const ownerWindow = BrowserWindow.getFocusedWindow()
      ?? (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
    const prompt = ownerWindow
      ? dialog.showMessageBox(ownerWindow, dialogOptions)
      : dialog.showMessageBox(dialogOptions);
    void prompt.catch(error => {
      console.warn('[EnterpriseAccount] failed to show account context mismatch prompt:', error);
    });
    console.warn(
      `[EnterpriseAccount] invalidated account context and media polling after server code ${code}`,
    );
    return true;
  };

  const getAuthUserId = (): string | null => {
    try {
      const user = getAuthUser();
      const yid = user?.yid;
      if (typeof yid === 'string' && yid.trim()) return yid;
      const userId = user?.userId;
      if (typeof userId === 'string' && userId.trim()) return userId;
    } catch (error) {
      console.warn('[Auth] failed to read auth user for attribution:', error);
    }
    return null;
  };

  const clearAuthUser = () => {
    try {
      getStore().delete(LogReporterStoreKey.AuthUser);
    } catch (error) {
      console.warn('[Auth] failed to clear auth user for attribution:', error);
    }
  };

  const getOrCreateInstallationId = (): string | null => {
    try {
      const existing = getStore().get<string>(INSTALLATION_UUID_KEY);
      if (typeof existing === 'string' && existing.trim()) {
        return existing;
      }
      const nextId = crypto.randomUUID();
      getStore().set(INSTALLATION_UUID_KEY, nextId);
      return nextId;
    } catch (error) {
      console.warn('[Auth] failed to get installation uuid:', error);
      return null;
    }
  };

  const buildKeyfromPayload = (): {
    firstKeyfrom: string;
    latestKeyfrom: string;
    uuid?: string;
    userId?: string;
    version: string;
  } => {
    const { firstKeyfrom, latestKeyfrom } = getKeyfromAttribution(getStore());
    const uuid = getOrCreateInstallationId();
    const userId = getAuthUserId();
    return {
      firstKeyfrom,
      latestKeyfrom,
      ...(uuid ? { uuid } : {}),
      ...(userId ? { userId } : {}),
      version: app.getVersion(),
    };
  };

  const withKeyfromBody = <T extends Record<string, unknown>>(body: T) => ({
    ...body,
    ...buildKeyfromPayload(),
  });

  const appendKeyfromQuery = (url: string): string => {
    const parsed = new URL(url);
    const payload = buildKeyfromPayload();
    for (const [key, value] of Object.entries(payload)) {
      if (value) {
        parsed.searchParams.set(key, String(value));
      }
    }
    return parsed.toString();
  };

  const emitAuthLifecycleEvent = (event: AuthLifecycleEvent): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(AuthIpcChannel.LifecycleEvent, event);
    }
  };

  const emitAuthSessionChanged = (event: AuthSessionChangedEvent, excludedWebContentsId?: number): void => {
    messageSpeechController?.stop();
    desktopCompanionManager?.resetLanguageTools();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && window.webContents.id !== excludedWebContentsId) {
        window.webContents.send(AuthIpcChannel.SessionChanged, event);
      }
    }
  };

  const serverRouteContexts = new ServerRouteContextTracker();
  const captureRemoteRouteContext = (scope = getCurrentMediaAccountScope()) => {
    return serverRouteContexts.capture(getServerApiBaseUrl(),
      `${scope?.ownerAccountKey ?? 'unresolved'}:${authAccountGeneration}:${ownershipAccountEpoch}`);
  };
  const getRemoteRouteEpoch = (): number => serverRouteContexts.peekEpoch();
  const getAuthSessionKey = (): string | null => {
    const identity = currentIdentity();
    const context = captureRemoteRouteContext(mediaScopeForIdentity(
      identity, authAccountGeneration, cachedSubscriptionStatus === AuthSubscriptionStatus.Enterprise,
    ));
    return identity ? `${context.authSessionKey}:${context.routeEpoch}` : null;
  };

  resolveAppUpdateGraySession = () => {
    const tokens = getAuthTokens();
    if (!tokens || !getCurrentMediaAccountScope()) return null;
    const sessionKey = getAuthSessionKey();
    return sessionKey ? { sessionKey, accessToken: tokens.accessToken, headers: getEnterpriseAccountHeaders() } : null;
  };

  const authSessionManager = new AuthSessionManager({
    getTokens: getAuthTokens,
    getSessionKey: getAuthSessionKey,
    saveTokens: tokens => saveAuthTokens(tokens.accessToken, tokens.refreshToken),
    fetch: (url, options) => {
      const headers = new Headers(options?.headers);
      for (const [name, value] of Object.entries(getEnterpriseAccountHeaders())) {
        headers.set(name, value);
      }
      return net.fetch(url, {
        ...options,
        headers,
      });
    },
    getRefreshUrl: () => `${getServerApiBaseUrl()}/api/auth/refresh`,
    buildRefreshRequestBody: refreshToken => JSON.stringify(withKeyfromBody({ refreshToken })),
    onTerminalFailure: (result) => {
      if (result.errorCode === EnterpriseApiErrorCode.NotMember) {
        handleEnterpriseMembershipRevocation({
          code: result.errorCode,
          source: EnterpriseMembershipRevocationSource.Refresh,
          requestSession: captureEnterpriseAuthSessionSnapshot(),
        });
        return;
      }
      clearLocalAuthSession({
        reason: AuthSessionChangeReason.RefreshRejected,
        notifyRenderer: true,
      });
    },
    onRefreshSuccess: result => {
      syncAccountConfig(`token-refresh:${result.reason}`).catch((error) => {
        console.warn('[Auth] post-refresh OpenClaw config sync failed:', error);
      });
    },
    onLifecycleEvent: emitAuthLifecycleEvent,
    log: {
      info: message => console.log(message),
      warn: (message, error) => {
        if (error === undefined) {
          console.warn(message);
        } else {
          console.warn(message, error);
        }
      },
    },
  });
  waitForPendingTokenRefresh = () => authSessionManager.waitForPendingRefresh();

  const fetchWithAuth = async (url: string, options?: RequestInit, transport?: AuthFetch): Promise<Response> => {
    const requestAuthSessionKey = getAuthSessionKey();
    const requestEnterpriseSession = captureEnterpriseAuthSessionSnapshot();
    const response = await authSessionManager.fetchWithAuth(url, options, transport);
    if (
      requestEnterpriseSession
      // A successful asset can itself be a JSON file; never clone/parse its byte stream as an API envelope.
      && !(response.status === 200 && remoteNetworkBinaryDownload(url, options?.method))
      && response.headers.get('content-type')?.includes('application/json')
    ) {
      try {
        const code = readEnterpriseApiErrorCode(await response.clone().json());
        if (getAuthSessionKey() === requestAuthSessionKey && code === EnterpriseApiErrorCode.NotMember) {
          handleEnterpriseMembershipRevocation({
            code,
            source: resolveEnterpriseMembershipRevocationSource(url),
            requestSession: requestEnterpriseSession,
          });
        }
      } catch {
        // The original response remains available to the endpoint-specific parser.
      }
    }
    if (getAuthSessionKey() !== requestAuthSessionKey) {
      try { void response.body?.cancel().catch((): void => undefined); } catch { /* Preserve context cancellation. */ }
      throw new AuthSessionRequestError(AuthSessionStatus.TemporarilyUnavailable, 'Auth response context changed',
        { failureKind: AuthRefreshFailureKind.ContextChanged });
    }
    return response;
  };

  let sessionDeletionService: SessionDeletionService | null = null;
  const getSessionDeletionService = (): SessionDeletionService => {
    sessionDeletionService ??= new SessionDeletionService(getCoworkStore(), getCoworkEngineRouter(), sessionId => {
      let cleanupFailed = false;
      try {
        releaseTerminals(sessionId);
        dshBootstrap?.externalSessionSync?.handleCoworkSessionDeleted(sessionId);
        mediaSelectionBySession.delete(sessionId);
        mediaTurnAccountScopeBySession.delete(sessionId);
        skinRuntimeController?.handleSessionDeleted(sessionId);
        getCoworkImageOriginals().deleteSession(sessionId);
        clearSessionMediaReferences(sessionId);
        getDesktopNotificationManager().handleSessionDeleted(sessionId);
        // Remove any pending media tasks for this session
        for (const [taskId, tracker] of pendingMediaTasks) {
          if (tracker.sessionId === sessionId) pendingMediaTasks.delete(taskId);
        }
        clearHandledMediaTasksForSession(sessionId);
        clearMediaStatusPollCountsForSession(sessionId);
        // Clean up IM session mapping so that new channel messages
        // create a fresh session instead of referencing a deleted one.
        try {
          getIMGatewayManager()?.getIMStore()?.deleteSessionMappingByCoworkSessionId(sessionId);
        } catch {
          cleanupFailed = true;
        }
        // Notify runtime to purge in-memory caches for this session
        // so that channel messages can create a fresh session.
        try {
          getCoworkEngineRouter().onSessionDeleted(sessionId);
        } catch {
          cleanupFailed = true;
        }
      } finally {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            window.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [sessionId], deletedSessionIds: [sessionId] });
            window.webContents.send(CoworkIpcChannel.SubagentsChanged, { parentSessionId: sessionId, agentIds: [] });
          }
        }
      }
      if (cleanupFailed) throw new Error('Session runtime cleanup is pending');
    }, getCurrentRemoteOwner, () => getRemoteAccountEpoch(),
      id => remoteSessionCommands?.reconcileSession(id) ?? Promise.resolve(false),
      id => remoteSessionCommands?.recovery.requestStop(id) ?? Promise.resolve(false));
    return sessionDeletionService;
  };

  // Remote transport must wait for startup recovery, provider setup and config synchronization.
  let remoteStartupReady = false;
  // Read persisted initialization intent only while initializing, never from a settings/diagnostic read.
  let unsavedRemoteDisableKey: string | null = null;
  let remoteInitializationIntent: { key: string; enabled: boolean; remoteControlEnabled: boolean; revoke: boolean } | null = null;
  let remoteDisplayOwner: RemoteOwner | null = null;
  let remoteDisplayKeepAwake: boolean | undefined;
  const remoteIntentKey = (): string => JSON.stringify([remoteDisplayOwner, getServerApiBaseUrl()]);
  const remoteSettingsRuntime = createDshSettingsWriteLease({
    ready: () => remoteCredentialsAllowed && getDshBootstrap().isReadyForTurns(),
    owner: getCurrentRemoteOwner, epoch: () => getRemoteAccountEpoch(),
    busy: id => getCoworkEngineRouter().getActiveSessionIds().some(key => getCoworkStore().getSession(key, 0)?.agentId === id),
  });
  const supportsMobileCommand = (type: string): boolean => {
    const runtime = getCoworkEngineRouter();
    switch (type) {
      case RemoteCommandKind.CreateSession:
      case RemoteCommandKind.SendMessage:
      case RemoteCommandKind.SetPermissionPreset:
      case RemoteCommandKind.CancelRun: return runtime.supportsRemoteTurns();
      case RemoteCommandKind.ApprovalResponse: return runtime.supportsDualApproval();
      case RemoteCommandKind.QuestionResponse: return runtime.supportsRemoteQuestions();
      default: return false;
    }
  };
  let accountRuntimeReady = true;
  const mobileAccountFence = new MobileRemoteAccountFence(remoteAccountTransition);
  let disposeRemoteSecurity: (() => void) | undefined;
  const isCloudSyncEnabledForOwner = (owner: RemoteOwner | null): boolean => {
    if (!ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC || !owner) return false;
    try {
      if (remoteBridge) {
        const bridgeState = remoteBridge.state();
        if (sameOwner(owner, bridgeState.owner)) {
          return Boolean(bridgeState.cloudSyncEnabled ?? bridgeState.enabled);
        }
      }
    } catch { /* Fall back to persisted startup preference. */ }
    const route = getServerApiBaseUrl();
    if (unsavedRemoteDisableKey === JSON.stringify([owner, route])) return false;
    try {
      if (readRemoteDisableIntent(getCoworkStore().remote, owner, route)) return false;
      return readCloudSyncStartupPreference(getCoworkStore().remote, owner, route, {
        authAccessPolicy: resolvedAuthAccessPolicy,
        cloudSyncDefaultPolicy: resolvedCloudSyncDefaultPolicy,
        defaultRemoteControlEnabled: false,
      }).cloudSyncEnabled;
    } catch {
      return false;
    }
  };
  let recoveryNewTasksOnly = false;
  const refreshRemoteIntent = (): boolean => {
    const owner = getCurrentRemoteOwner();
    remoteInitializationIntent = { key: remoteIntentKey(), enabled: false, remoteControlEnabled: false, revoke: false };
    if (!ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC || unsavedRemoteDisableKey === remoteIntentKey()) return false;
    try {
      recoveryNewTasksOnly = getCoworkStore().remote.get(RemoteHistoryRestore.NewTasksOnly) === true;
      remoteInitializationIntent.revoke = !!readRemoteDisableIntent(getCoworkStore().remote, owner, getServerApiBaseUrl());
      if (!remoteInitializationIntent.revoke) {
        const pref = readCloudSyncStartupPreference(getCoworkStore().remote, owner, getServerApiBaseUrl(), {
          authAccessPolicy: resolvedAuthAccessPolicy,
          cloudSyncDefaultPolicy: resolvedCloudSyncDefaultPolicy,
          defaultRemoteControlEnabled: false,
        });
        remoteInitializationIntent.enabled = pref.cloudSyncEnabled;
        remoteInitializationIntent.remoteControlEnabled = pref.remoteControlEnabled;
      }
    } catch { /* An unreadable preference does not authorize automatic startup. */ }
    return remoteInitializationIntent.enabled || remoteInitializationIntent.revoke;
  };
  let remoteIdentityRecoveryCoordinator: RemoteIdentityRecoveryCoordinator | null = null;
  const initializeRemoteBridgeOnce = (): RemoteBridge => {
    if (unsavedRemoteDisableKey === remoteIntentKey()) throw new RemoteInitializationError(RemoteInitializationFailure.LocalStorageUnavailable);
    if (getCoworkStore().remote.get(RemoteHistoryRestore.PendingDetach)) {
      throw new RemoteInitializationError(RemoteInitializationFailure.IdentityUnreadable, RemoteIdentityErrorReason.PendingDetachPresent);
    }
    if (hasUnrestoredRemoteSidecars(app.getPath('userData'))) throw new RemoteInitializationError(RemoteInitializationFailure.LocalStorageUnavailable);
    refreshRemoteIntent();
    if (!accountRuntimeReady || !getCurrentRemoteOwner()) throw new RemoteInitializationError(RemoteInitializationFailure.DependencyUnavailable);
    return remotePerformance.sync(RemotePerformanceStage.RemoteInitialize, () => remoteBridge = buildMobileRemoteBridge({
      onReadEvent: event => sendRemoteReadEvent(mainWindow, event),
      store: getCoworkStore, commands: () => remoteSessionCommands!, runtime: getCoworkEngineRouter, deletion: getSessionDeletionService,
      owner: () => accountRuntimeReady ? getCurrentRemoteOwner() : null, displayOwner: () => remoteDisplayOwner, endpoint: getServerApiBaseUrl, token: () => getAuthTokens()?.accessToken ?? null,
      routeEpoch: getRemoteRouteEpoch, headers: getEnterpriseAccountHeaders, fetchWithAuth, defaultModel: resolveDefaultAgentModelRef,
      agents: getAgentManager, agentWorkspace: id => getDshBootstrap().memoryService.getAgentWorkspaceDir(id),
      defaultCwd: resolveAgentDefaultWorkingDirectory, settingsRuntime: remoteSettingsRuntime, notifyAgents: notifyAgentsChanged,
      assertSettingsTurn: (sessionId, requestId, agentId) => getDshBootstrap().runtimeAdapter.assertRemoteDelegation(sessionId, requestId, agentId),
      syncSettings: async () => { const result = await syncOpenClawConfig({ reason: 'remote-agent-settings' }); if (!result.success || !getDshBootstrap().isReadyForTurns()) throw new Error('SETTINGS_OPERATION_PENDING'); },
      expertEndpoint: getExpertStoreUrl, expertAvatar: url => getExpertStore().getRemoteAvatarKeys()?.get(url) ?? null,
      library: () => libraryIndexService, captureFile: captureLibraryFileAccess, hasLock: gotTheLock,
      disposeSecurity: close => { disposeRemoteSecurity = close; },
      supportsQuestions: () => {
        if (!accountRuntimeReady || !remoteCredentialsAllowed) return false;
        const bootstrap = getDshBootstrap();
        return bootstrap.isReadyForTurns() ? bootstrap.runtimeAdapter.remoteQuestionCapability() : undefined;
      },
      supportsCommand: type => accountRuntimeReady && remoteCredentialsAllowed && getDshBootstrap().isReadyForTurns() && supportsMobileCommand(type),
      getAuthAccessPolicy: () => resolvedAuthAccessPolicy,
      getCloudSyncDefaultPolicy: () => resolvedCloudSyncDefaultPolicy,
      changed: () => remoteSettingsController?.notify(),
    }));
  };
  const remoteInitialization = new RemoteInitializationRecovery({
    initialize: initializeRemoteBridgeOnce,
    canRetry: () => Boolean(getCurrentRemoteOwner()) && (readRemoteState().enabled
      || (remoteInitializationIntent?.key === remoteIntentKey() && remoteInitializationIntent.revoke)),
    changed: () => remoteSettingsController?.notify(),
    report: (failure, attempt, diagnostic) => {
      const localStateDiagnostic = (failure === RemoteInitializationFailure.IdentityUnreadable
        || failure === RemoteInitializationFailure.IdentityInvalid)
        ? remoteIdentityRecoveryCoordinator?.diagnosticFields()
        : undefined;
      const fields = {
        event: 'desktop.remote_initialization',
        result: failure ? 'failed' : 'success',
        failure: failure ?? undefined,
        retryAttempt: attempt,
        ...(diagnostic?.stage ? { stage: diagnostic.stage } : {}),
        ...(diagnostic?.errorType ? { errorType: diagnostic.errorType } : {}),
        ...(diagnostic?.errorCode ? { errorCode: diagnostic.errorCode } : {}),
        ...(diagnostic?.reason ? { reason: diagnostic.reason } : {}),
        ...(localStateDiagnostic ?? {}),
      };
      remoteLogMessage(failure ? 'warn' : 'info', '[RemoteInitialization]', fields);
      if (failure) console.warn('[RemoteInitialization] Local initialization failed', fields);
      else console.info('[RemoteInitialization] Original credentials readable; bridge initialized', fields);
    },
  });
  const initializeRemoteBridge = (manual = false): RemoteBridge => {
    // Early IPC must not start transport or consume the local recovery retry budget.
    if (!ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC || !remoteStartupReady || !accountRuntimeReady || !getCurrentRemoteOwner()) throw new RemoteInitializationError(RemoteInitializationFailure.DependencyUnavailable);
    remoteInitialization.ensure(manual);
    return remoteBridge!;
  };
  const startRemoteForCurrentAccount = (): void => {
    if (isQuitting || !remoteStartupReady || !accountRuntimeReady || !refreshRemoteIntent()) return;
    try { initializeRemoteBridge(); }
    catch { remoteIdentityRecoveryCoordinator?.maybeScheduleAutoLosslessRecovery(); }
  };
  const getRemoteAccountEpoch = (): string => `${ownershipBootId}:${ownershipAccountEpoch}:${authAccountGeneration}`;
  const releaseTerminals = registerTerminalHandlers({
    isArtifactSurface: contents => rightSidebarSlots?.getTrustedSurfaceContents().includes(contents) ?? false,
    getWindow: () => mainWindow,
    getBootstrap: getDshBootstrap,
    epoch: getRemoteAccountEpoch,
    canUse: id => accountRuntimeReady && remoteCredentialsAllowed && !isAuthGateBlocked() && canViewCoworkSession(id)
      && !getIMGatewayManager()?.getIMStore()?.getSessionMappingByCoworkSessionId(id),
  });
  // Windows remain alive while quit drains the runtime. Reject UI work before
  // resolving the owner (which itself reads SQLite), including after awaits.
  const canAccessCoworkIpcStore = () => !isQuitting && store?.getDatabase().open === true;
  captureCoworkPermissionAccount = () => {
    if (!canAccessCoworkIpcStore()) return () => false;
    const epoch = getRemoteAccountEpoch();
    const owner = JSON.stringify(getCurrentRemoteOwner());
    return () => canAccessCoworkIpcStore() && epoch === getRemoteAccountEpoch() && owner === JSON.stringify(getCurrentRemoteOwner());
  };
  const readRemoteState = (): RemoteSettingsState => {
    const owner = remoteDisplayOwner;
    try {
      if (remoteBridge && owner) {
        const state = remoteBridge.state();
        if (sameOwner(owner, state.owner)) return { ...state, accountEpoch: getRemoteAccountEpoch(),
          recoveryNewTasksOnly, accountTransitionPending: !accountRuntimeReady };
      }
    } catch { /* A failed optional bridge must still expose a stable settings response. */ }
    const unsaved = unsavedRemoteDisableKey === remoteIntentKey();
    const enabled = !unsaved && Boolean(owner) && remoteInitializationIntent?.key === remoteIntentKey() && remoteInitializationIntent.enabled;
    const remoteControlEnabled = enabled && Boolean(remoteInitializationIntent?.remoteControlEnabled);
    const failure = owner ? remoteInitialization.failure : undefined;
    const failureMessages = {
      [RemoteInitializationFailure.SecureStorageUnavailable]: 'remoteSecureStorageUnavailable',
      [RemoteInitializationFailure.IdentityUnreadable]: 'remoteIdentityUnreadable',
      [RemoteInitializationFailure.IdentityInvalid]: 'remoteIdentityInvalid',
      [RemoteInitializationFailure.LocalStorageUnavailable]: 'remoteLocalStorageUnavailable',
      [RemoteInitializationFailure.DependencyUnavailable]: 'remoteInitializationUnavailable',
    };
    return { accountEpoch: getRemoteAccountEpoch(), recoveryNewTasksOnly, accountTransitionPending: !accountRuntimeReady, enabled, cloudSyncEnabled: enabled, remoteControlEnabled, connected: false, name: os.hostname(), hostName: os.hostname(),
      owner, workspaces: [], accessRequests: [], initializationFailure: failure, ...(unsaved ? { localDisableUnsaved: true } : {}),
      ...(remoteInitializationIntent?.key === remoteIntentKey() && remoteInitializationIntent.revoke ? { settingsSyncStatus: RemoteSyncStatus.Pending } : {}),
      ...(failure ? { deviceConnectionManagementSupported: false, error: t(failureMessages[failure]) } : {}) };
  };
  let remoteRecoveryGeneration = 0;
  remoteIdentityRecoveryCoordinator = new RemoteIdentityRecoveryCoordinator({
    onHistoryReset: notifyHistoryAccessChanged,
    appData: () => app.getPath('appData'),
    userData: () => app.getPath('userData'),
    store: () => getCoworkStore().remote,
    owner: getCurrentRemoteOwner,
    route: getServerApiBaseUrl,
    cipher: safeStorage,
    probe: probeRemoteProfile,
    getEpoch: getRemoteAccountEpoch,
    getRouteEpoch: getRemoteRouteEpoch,
    getRecoveryGeneration: () => remoteRecoveryGeneration,
    canRun: () => Boolean(
      remoteCredentialsAllowed && gotTheLock && !isQuitting && remoteStartupReady && accountRuntimeReady
      && getCurrentRemoteOwner() && !remoteBridge,
    ),
    hasActiveWorkloads: () => hasActiveGatewayWorkloads(),
    currentFailure: () => remoteInitialization.failure,
    retryRecovered: () => {
      remoteInitialization.retryRecovered();
      return remoteBridge!;
    },
    notifyChanged: () => {
      refreshRemoteIntent();
      remoteSettingsController?.notify();
    },
    log: (level, fields) => {
      remoteLogMessage(level, '[RemoteInitialization]', fields);
    },
  });
  registerRemoteHandlers({ sender: () => mainWindow?.webContents, owner: getCurrentRemoteOwner, epoch: getRemoteAccountEpoch,
    state: readRemoteState, sampleDisplay: () => remoteBridge?.requestDisplaySnapshot(),
    recoverForEnable: () => remoteIdentityRecoveryCoordinator!.recoverForEnable(),
    recoverLossless: () => remoteIdentityRecoveryCoordinator!.recoverLossless(),
    resetIdentity: () => remoteIdentityRecoveryCoordinator!.resetIdentity(),
    disable: async () => {
      remoteRecoveryGeneration++;
      if (remoteBridge && accountRuntimeReady) {
        await remoteBridge.configure({ enabled: false });
        return;
      }
      const owner = getCurrentRemoteOwner();
      if (!owner) throw new Error('Account changed');
      unsavedRemoteDisableKey = remoteIntentKey();
      disableRemoteBeforeInitialization(getCoworkStore().remote, owner, getServerApiBaseUrl());
      unsavedRemoteDisableKey = null;
      if (refreshRemoteIntent()) startRemoteForCurrentAccount();
    },
    controller: () => remoteSettingsController,
    bridge: initializeRemoteBridge,
    hasBridge: () => Boolean(remoteBridge),
    retryAccount: () => mobileAccountFence.retry(),
    onCloudSyncEnabled: owner => {
      enableLocalOnlyOwnedAgentsForCloudSync(buildAgentCloudSyncOptInDeps(), owner);
    },
  });
  const initializeSessionExecutionCore = (): void => {
    // Store-backed services and listeners must wait for initApp's database initialization.
    getCoworkStore().remoteCreationOwner = getCurrentRemoteOwner;
    getCoworkStore().remoteCloudSyncEnabled = isCloudSyncEnabledForOwner;
    getSessionDeletionService();
    const notifySessionConfigurationChanged = (sessionId: string): void => {
      if (!getCoworkStore().canReadSession(sessionId, getCurrentRemoteOwner())) return;
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds: [sessionId] });
      }
    };
    remoteSessionCommands = new SessionCommandService(getCoworkStore(), getCoworkEngineRouter(), getCurrentRemoteOwner,
      { getGeneration: () => `${ownershipAccountEpoch}:${authAccountGeneration}`,
        onRecovered: notifySessionConfigurationChanged,
        onInputConfigurationChanged: notifySessionConfigurationChanged,
        recoveryTarget: getServerApiBaseUrl,
        canRecover: () => !isQuitting && !isDataMigrationRestoreInProgress && remoteCredentialsAllowed && getDshBootstrap().isReadyForTurns() });
    remoteSessionCommands.configure(submitStart, submitContinue);
    getCoworkEngineRouter().on(CoworkRuntimeLifecycleEvent.GatewayReady, () => remoteBridge?.runtimeCapabilitiesChanged());
    getDshBootstrap().hostManager.on('connectionChange', () => {
      remoteBridge?.runtimeCapabilitiesChanged();
      if (getDshBootstrap().hostManager.isReady()) {
        void getCoworkEngineRouter().probeRemoteDecisions().then(() => {
          remoteBridge?.runtimeCapabilitiesChanged();
          if (getDshBootstrap().isReadyForTurns()) {
            remoteStartupReady = true;
            startRemoteForCurrentAccount();
            remoteSessionCommands?.recovery.gatewayReady();
            imInboundRecovery.resume();
          }
        }).catch(error => console.warn('[RemoteControl] Host capability query failed', error));
      }
    });
    ownershipAssociations = new OwnershipAssociationService({
      store: getCoworkStore(), gate: ownershipOperationGate,
      actor: () => {
        const user = getAuthUser();
        const enterprise = getPersistedEnterpriseAccountContext(getStore());
        const label = user?.nickname ?? user?.displayName ?? user?.name;
        return { owner: getCurrentRemoteOwner(), generation: `${ownershipBootId}:${ownershipAccountEpoch}:${authAccountGeneration}`,
          label: typeof label === 'string' && label.trim() ? label : t('ownershipCurrentAccount'),
          scopeLabel: enterprise?.enterpriseName || t(enterprise ? 'ownershipEnterpriseScope' : 'ownershipPersonalScope') };
      },
      deviceName: () => readRemoteState().name || os.hostname(),
      isBusy: resources => resources.sessionIds.some(id => getCoworkEngineRouter().isSessionActive(id))
        || getCoworkEngineRouter().listPendingPermissions().some(item => item.sessionId === SESSION_AGNOSTIC_PERMISSION_SESSION_ID),
      syncState: target => remoteBridge?.associationSyncState(target),
      taskSync: target => remoteBridge?.associationTaskSync(target),
      publicationTarget: () => remoteBridge?.associationPublicationTarget() ?? null,
      confirmPublication: (ids, target) => {
        if (!remoteBridge) throw new Error('Remote publication is unavailable');
        remoteBridge.resumeAssociationPublication(ids, target);
      },
      afterCommit: result => {
        remoteBridge?.notifyAssociationChanged(result.sessionIds);
        revalidateArtifactPreviews();
        libraryIndexService?.notifySessionProjectionChanges({ changedSessionIds: result.sessionIds, deletedSessionIds: [], affectedArtifactIds: [] });
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            window.webContents.send(OwnershipIpc.Changed);
          }
        }
        syncOpenClawConfig({ reason: 'ownership-associated' }).catch(error => {
          console.error('[Ownership] Failed to refresh execution permissions', error);
        });
      },
    });
    const ownershipClaimProbe = new RemoteOwnershipClaimProbe({
      getOwner: () => (accountRuntimeReady ? getCurrentRemoteOwner() : null),
      getApiBaseUrl: getServerApiBaseUrl,
      getRouteEpoch: getRemoteRouteEpoch,
      getBridgeCapability: ttlMs => remoteBridge?.getOwnershipClaimCapabilitySnapshot(ttlMs) ?? null,
      request: async (owner, pathname, init) => {
        if (!accountRuntimeReady || !sameOwner(owner, getCurrentRemoteOwner())) {
          throw new Error('Account changed');
        }
        return fetchWithAuth(
          `${getServerApiBaseUrl()}${pathname}`,
          { ...init, headers: { ...getEnterpriseAccountHeaders(), ...init.headers } },
          remoteNetworkTransport.queuedFetch,
        );
      },
    });
    isOwnershipClaimSupportedSync = () => ownershipClaimProbe.isSupportedSync();
    ownershipBatchAssociations = new OwnershipBatchAssociationService({
      store: getCoworkStore(),
      kv: getStore(),
      gate: ownershipOperationGate,
      actor: () => {
        const user = getAuthUser();
        const enterprise = getPersistedEnterpriseAccountContext(getStore());
        const label = user?.nickname ?? user?.displayName ?? user?.name;
        return {
          owner: getCurrentRemoteOwner(),
          generation: `${ownershipBootId}:${ownershipAccountEpoch}:${authAccountGeneration}`,
          label: typeof label === 'string' && label.trim() ? label : t('ownershipCurrentAccount'),
          scopeLabel: enterprise?.enterpriseName || t(enterprise ? 'ownershipEnterpriseScope' : 'ownershipPersonalScope'),
          isEnterpriseScope: Boolean(enterprise),
        };
      },
      isBusy: resources => resources.sessionIds.some(id => getCoworkEngineRouter().isSessionActive(id))
        || getCoworkEngineRouter().listPendingPermissions().some(item => item.sessionId === SESSION_AGNOSTIC_PERMISSION_SESSION_ID),
      createBusyChecker: () => {
        const router = getCoworkEngineRouter();
        const hasSessionAgnosticPending = router
          .listPendingPermissions()
          .some(item => item.sessionId === SESSION_AGNOSTIC_PERMISSION_SESSION_ID);
        return resources => hasSessionAgnosticPending || resources.sessionIds.some(id => router.isSessionActive(id));
      },
      waitingApprovalSessionIds: () => new Set(
        getCoworkEngineRouter()
          .listPendingPermissions()
          .map(item => item.sessionId)
          .filter(id => id !== SESSION_AGNOSTIC_PERMISSION_SESSION_ID),
      ),
      isCloudSyncEnabled: () => {
        const state = readRemoteState();
        return Boolean(state.cloudSyncEnabled ?? state.enabled);
      },
      isOwnershipClaimSupported: () => ownershipClaimProbe.isSupportedSync(),
      probeOwnershipClaimSupported: () => ownershipClaimProbe.probeSupported(),
      onProgress: event => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
          mainWindow.webContents.send(OwnershipIpc.BatchProgress, event);
        }
      },
      afterChunkCommit: sessionIds => {
        remoteBridge?.notifyAssociationChanged(sessionIds);
      },
      afterBatchCommit: result => {
        if (result.committedSessionIds.length > 0 || result.committedAgentIds.length > 0) {
          remoteBridge?.notifyAssociationChanged(result.committedSessionIds);
          revalidateArtifactPreviews();
          libraryIndexService?.notifySessionProjectionChanges({
            changedSessionIds: result.committedSessionIds,
            deletedSessionIds: [],
            affectedArtifactIds: [],
          });
          syncOpenClawConfig({ reason: 'ownership-associated' }).catch(error => {
            console.error('[OwnershipBatch] Failed to refresh execution permissions', error);
          });
        }
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
            window.webContents.send(OwnershipIpc.Changed);
          }
        }
      },
    });
    let actor = getCurrentRemoteOwner();
    let route = getServerApiBaseUrl();
    remoteDisplayOwner = actor;
    const key = 'remote_account_execution_fence';
    let resumeHost = false;
    let resumeScheduler = false;
    const fence = (preserveCompanionLogin = false) => {
      ownershipClaimProbe.reset();
      desktopCompanionManager?.resetForAccountChange(preserveCompanionLogin);
      browserCredentialApprovalService?.clearAllGrants();
      browserCredentialService = null;
      if (agentBrowserHost) {
        const previous = agentBrowserHost;
        agentBrowserHost = null;
        void previous.dispose().catch(error => console.warn('[AgentBrowserHost] Failed to flush previous account', error));
        const state: AgentBrowserHostState = { tabs: [], visible: false, updatedAt: Date.now() };
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send(BrowserIpc.HostState, { state });
        }
      }
      imInboundRecovery.reset();
      remoteCredentialsAllowed = false;
      accountRuntimeReady = false;
      dshBootstrap?.closeEcosystemWindow();
      releaseTerminals();
      dshBootstrap?.sideChatManager.stopAll();
      const identity = payloadHash([actor, route]);
      resumeHost ||= Boolean(dshBootstrap?.hostManager.hasLiveHost() || bootstrapEngineFlight.getInFlight() || dshBootstrap?.isReadyForTurns());
      resumeScheduler ||= dshBootstrap?.scheduler.isRunning() === true;
      // The transition is queued synchronously by the critical SQLite listener.
      mobileAccountFence.change(async current => {
        getStore().set(key, { phase: 'pending', identity });
        const bootstrap = dshBootstrap;
        if (bootstrap) {
          bootstrap.scheduler.stop();
          bootstrap.runtimeAdapter.stopAllSessions();
          await bootstrap.runtimeAdapter.waitForPendingStops(1_500).catch((): void => undefined);
          await bootstrapEngineFlight.getInFlight()?.catch((): void => undefined);
          await bootstrap.hostManager.stop();
          bootstrap.hostManager.clearAccountReplayState();
        }
        if (!current() || isQuitting) return;
        remoteCredentialsAllowed = true;
        try {
          if (bootstrap && resumeHost && !isAuthGateBlocked() && !isDataMigrationRestoreInProgress) {
            await bootstrapOpenClawEngine({ reason: 'remote-account-change' });
            if (!current()) return;
            const result = await bootstrap.runInitialConfigSync(
              () => syncOpenClawConfig({ reason: 'remote-account-change' }), { force: true });
            if (!current()) return;
            if (!result) throw new Error('Account configuration unavailable');
            if (resumeScheduler) bootstrap.scheduler.start();
            else bootstrap.scheduler.stop();
          }
          getStore().set(key, { phase: 'ready', identity });
          accountRuntimeReady = true;
          imInboundRecovery.resume();
          resumeHost = false;
          resumeScheduler = false;
          try {
            remoteBridge?.accountChanged();
            startRemoteForCurrentAccount();
            remoteSettingsController?.notify();
          } catch (error) { console.warn('[RemoteAccount] Remote control startup deferred', error); }
        } catch (error) {
          if (current()) remoteCredentialsAllowed = false;
          throw error;
        }
      });
    };
    const previous = getStore().get<{ phase: string; identity: string }>(key);
    if (previous && (previous.phase !== 'ready' || previous.identity !== payloadHash([actor, route]))) fence();
    else getStore().set(key, { phase: 'ready', identity: payloadHash([actor, route]) });
    for (const setting of [AccountStoreKey.Tokens, LogReporterStoreKey.AuthUser, AccountStoreKey.Enterprise, 'app_config', remoteScopePendingKey]) {
      getStore().onCriticalChange(setting, () => {
        if (setting === 'app_config') refreshEndpointsTestMode(getStore());
        const next = getCurrentRemoteOwner();
        const nextRoute = getServerApiBaseUrl();
        if ((actor === null && next === null || sameOwner(actor, next)) && nextRoute === route) return;
        const before = actor;
        const preserveCompanionLogin = !before && !!next && nextRoute === route;
        actor = next;
        route = nextRoute;
        remoteDisplayOwner = next;
        ownershipAccountEpoch++;
        fence(preserveCompanionLogin);
        captureRemoteRouteContext();
        authSessionManager.invalidateContext();
        const refresh = [
          revalidateArtifactPreviews,
          () => {
            for (const window of BrowserWindow.getAllWindows()) artifactFileWatcher.releaseOwner(window.webContents);
            officeEditing.accountChanged();
            wordPanel.accountChanged();
            rightSidebarSlots?.accountChanged();
          },
          () => remoteSessionCommands?.accountChanged(before, next),
          () => remoteBridge?.accountChanged(),
          () => remoteSettingsController?.restoreKeepAwake(),
          () => {
            for (const window of BrowserWindow.getAllWindows()) {
              if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(OwnershipIpc.Changed);
            }
          },
        ];
        for (const update of refresh) {
          try { update(); } catch (error) { console.warn('[RemoteAccount] Account view refresh failed', error); }
        }
      });
    }
  };

  const initializeRemoteBackgroundServices = (): void => {
    remotePerformance.start();
    try {
      remoteTelemetryRuntime = initializeRemoteTelemetry({
        store: getStore(), reporter: getMainLogReporter(), appVersion: app.getVersion(),
        directory: path.join(app.getPath('userData'), 'remote-telemetry'),
        getOwner: getCurrentRemoteOwner, getRoute: getServerApiBaseUrl,
        getTarget: () => remoteBridge?.telemetryIdentity() ?? {},
        fetch: async (url, signal) => {
          const response = await session.defaultSession.fetch(url, { method: 'GET', signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
          const result = { ok: response.ok, status: response.status, retryAfter: response.headers.get('Retry-After') };
          await response.body?.cancel();
          return result;
        },
      });
    } catch { /* Diagnostics cannot prevent desktop or remote initialization. */ }
    try {
      remoteLocalGc ??= new RemoteLocalGc({ store: getCoworkStore().remote,
        cacheRoot: path.join(app.getPath('userData'), 'remote-file-uploads'), inputCacheRoot: path.join(app.getPath('userData'), 'remote-inputs'), owner: getCurrentRemoteOwner,
        enabled: () => remoteStartupReady && Boolean(remoteBridge) && !getCoworkStore().remote.needsSecurityRecovery() });
      remoteLocalGc.start();
    } catch { console.warn('[RemoteGc] Background cache maintenance unavailable'); }
  };

  const initializeRemoteControl = (): void => {
    if (ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC) initializeRemoteBackgroundServices();
    try {
      remoteDisplayKeepAwake = getStore().get<boolean>(PREVENT_SLEEP_STORE_KEY);
      getStore().onDidChange<boolean>(PREVENT_SLEEP_STORE_KEY, value => { remoteDisplayKeepAwake = value; });
      remoteSettingsController = new RemoteSettingsController({
        getRemoteState: readRemoteState,
        getOwner: getCurrentRemoteOwner,
        getAccountEpoch: getRemoteAccountEpoch,
        getKeepAwakePreference: () => remoteDisplayKeepAwake,
        saveKeepAwakePreference: enabled => getStore().set(PREVENT_SLEEP_STORE_KEY, enabled),
        applyKeepAwake: setPreventSleepBlockerEnabled,
        isKeepAwakeActive: () => preventSleepBlockerId !== null && powerSaveBlocker.isStarted(preventSleepBlockerId),
        publish: state => {
          remoteTelemetryRuntime?.refresh(state);
          if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send(RemoteIpc.Changed, state);
          }
        },
      });
      remoteSettingsController.restoreKeepAwake();
    } catch (error) { console.warn('[RemoteSettings] Optional settings initialization failed', error); }
  };

  registerOwnershipHandlers(() => ownershipAssociations, () => mainWindow?.webContents, () => ownershipBatchAssociations);

  configureLlmUsageContextResolver((traceId, registration) => {
    const currentOwner = getAuthSessionKey();
    const context = registration ? { ...registration, owner: registration.owner ?? currentOwner } : null;
    const target = getCoworkStore().findUserMessageByTrace(traceId, registration?.sessionId);
    if (!target) return context;
    if (!canViewCoworkSession(target.sessionId)) {
      // Retain the trace binding so native reports cannot reassign an inaccessible turn.
      return { sessionId: target.sessionId, userMessage: '', owner: null };
    }
    const trace = target.message.metadata?.llmTrace;
    if (!trace) return context;
    const scope = getCurrentMediaAccountScope();
    let persisted = trace.usageContext;
    if (!persisted) {
      // Only live registration proves ownership of legacy metadata. Recovery
      // never assigns an old trace to whoever happens to be signed in now.
      if (!context || !scope || context.owner !== currentOwner) {
        return { ...context, sessionId: target.sessionId, userMessage: target.message.content, owner: null };
      }
      const admittedScope = mediaTurnAccountScopeBySession.get(target.sessionId);
      if (admittedScope && !isMediaAccountScopeSnapshotCurrent(admittedScope, scope)) {
        return { ...context, owner: null };
      }
      persisted = { sessionId: target.sessionId, ownerAccountKey: scope.ownerAccountKey, serverBaseUrl: getServerApiBaseUrl() };
      getCoworkStore().updateMessage(target.sessionId, target.message.id, {
        metadata: { ...target.message.metadata, llmTrace: { ...trace, usageContext: persisted } },
      });
    }
    const sameOwner = persisted.ownerAccountKey === scope?.ownerAccountKey
      && persisted.serverBaseUrl === getServerApiBaseUrl();
    return {
      ...context,
      sessionId: target.sessionId,
      userMessage: target.message.content,
      modelPresetId: target.message.metadata?.modelPresetId ?? context?.modelPresetId,
      resolvedModelId: target.message.metadata?.resolvedModelId ?? context?.resolvedModelId,
      owner: sameOwner ? currentOwner : null,
    };
  });

  const isTraceOwnedByCurrentAccount = (message: CoworkMessage): boolean => {
    const persisted = message.metadata?.llmTrace?.usageContext;
    if (!persisted) return false;
    const scope = getCurrentMediaAccountScope();
    return Boolean(scope)
      && persisted.ownerAccountKey === scope.ownerAccountKey
      && persisted.serverBaseUrl === getServerApiBaseUrl();
  };

  coworkTurnUsageService = new CoworkTurnUsageService({
    getStore: () => getCoworkStore(),
    captureSessionAccess: sessionId => {
      const accountEpoch = getRemoteAccountEpoch();
      return () => accountEpoch === getRemoteAccountEpoch() && canViewCoworkSession(sessionId);
    },
    fetchWithAuth,
    hasAuthTokens: () => Boolean(getAuthTokens()?.accessToken),
    getSessionKey: getAuthSessionKey,
    getEnterpriseId: () => getPersistedEnterpriseAccountContext(getStore())?.enterpriseId,
    isTurnActive: (sessionId, messageId) => Boolean(coworkEngineRouter?.isSessionActive(sessionId))
      && getCoworkStore().getLatestUserMessage(sessionId)?.id === messageId,
    isTraceOwnedByCurrentAccount,
    buildServerUrl: pathWithQuery => appendKeyfromQuery(`${getServerApiBaseUrl()}${pathWithQuery}`),
    getTraceStats: getModelAuthProxyTraceStats,
    claimNativeRunTurnUsage,
    emitTurnUsage: (event) => {
      if (!canViewCoworkSession(event.sessionId)) return;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(CoworkIpcChannel.StreamTurnUsage, event);
        }
      }
    },
  });

  sideChatTurnUsageService = new CoworkTurnUsageService({
    captureSessionAccess: sideChatId => {
      const accountEpoch = getRemoteAccountEpoch();
      const parentId = dshBootstrap?.sideChatStore.getSideChatSummary(sideChatId)?.parentSessionId;
      return () => Boolean(parentId && accountEpoch === getRemoteAccountEpoch() && canViewCoworkSession(parentId));
    },
    getStore: () => {
      const scStore = getDshBootstrap().sideChatStore;
      return {
        getMessage: (sideChatId, messageId) => scStore.getMessage(sideChatId, messageId) as CoworkMessage | null,
        getLatestUserMessage: (sideChatId) => scStore.getLatestUserMessage(sideChatId) as CoworkMessage | null,
        findUserMessageByTrace: (traceId, sideChatId) => {
          const found = scStore.findUserMessageByTrace(traceId, sideChatId);
          return found ? { sessionId: found.sideChatId, message: found.message as CoworkMessage } : null;
        },
        getRecentConversationMessages: (sideChatId, limit) => (
          scStore.getRecentConversationMessages(sideChatId, limit) as CoworkMessage[]
        ),
        updateMessage: (sideChatId, messageId, updates) => {
          if (updates.metadata) {
            scStore.updateMessageMetadata(sideChatId, messageId, updates.metadata as Record<string, unknown>);
          }
        },
      };
    },
    fetchWithAuth,
    hasAuthTokens: () => Boolean(getAuthTokens()?.accessToken),
    getSessionKey: getAuthSessionKey,
    getEnterpriseId: () => getPersistedEnterpriseAccountContext(getStore())?.enterpriseId,
    isTurnActive: (sideChatId, messageId) => Boolean(dshBootstrap?.sideChatManager.isSideChatActive(sideChatId))
      && dshBootstrap?.sideChatStore.getLatestUserMessage(sideChatId)?.id === messageId,
    isTraceOwnedByCurrentAccount,
    buildServerUrl: pathWithQuery => appendKeyfromQuery(`${getServerApiBaseUrl()}${pathWithQuery}`),
    getTraceStats: getModelAuthProxyTraceStats,
    emitTurnUsage: (event) => {
      dshBootstrap?.sideChatManager.emitTurnUsageUpdate(event.sessionId, event.messageId, event.turnUsage);
    },
  });

  const modelPresetClient = createModelPresetClient({
    fetchWithAuth,
    serverBaseUrl: getServerApiBaseUrl,
    headers: () => buildServerModelCapabilityHeaders(app.getVersion()),
    isAccountCurrent: () => {
      const generation = authAccountGeneration;
      const scope = getCurrentMediaAccountScope();
      return () => generation === authAccountGeneration
        && isMediaAccountScopeSnapshotCurrent(scope, getCurrentMediaAccountScope());
    },
  });

  resolveVirtualModelPresetForSession = async (sessionId, presetId, persistBinding = true) => {
    const resolved = await modelPresetClient.resolve(
      persistBinding ? sessionId : `${sessionId}:override`,
      presetId,
      false,
    );
    const modelId = resolved.modelId?.trim();
    if (!modelId || parseModelPresetModelId(modelId)) {
      return null;
    }
    if (!persistBinding) return modelId;
    if (typeof persistBinding === 'function') persistBinding();
    const modelRef = `${OpenClawProviderId.LobsteraiServer}/${modelId}`;
    try {
      getCoworkStore().updateSession(
        sessionId,
        { modelPresetId: presetId, modelOverride: modelRef },
        { touchUpdatedAt: false },
      );
    } catch {
      // Non-fatal when session is not persisted in cowork_sessions.
    }
    return modelId;
  };

  resolveVirtualModelPresetForSync = (presetId, models) =>
    resolveAgentSyncPreset(modelPresetClient, presetId, getAuthTokens()?.accessToken ? models : null,
      readAccountMode(getAuthUser()) === EnterpriseAccountMode.Enterprise);

  type AvailableServerModel = ServerModelMetadataInput & {
    modelId: string;
    presetId?: ModelPresetId;
    modelName: string;
    provider: string;
    apiFormat: string;
    costMultiplier?: number;
    description?: string;
    moreModel?: boolean;
    accessible?: boolean;
    restrictionHint?: string;
  };

  const loadAvailableServerModels = async (options: {
    reason: string;
    awaitConfigSync?: boolean;
    forceConfigSync?: boolean;
  }): Promise<AvailableServerModel[]> => {
    const requestAccountGeneration = authAccountGeneration;
    const requestAccountScope = getCurrentMediaAccountScope();
    const serverBaseUrl = getServerApiBaseUrl();
    const url = appendKeyfromQuery(`${serverBaseUrl}/api/models/available`);
    console.log(`[Auth:getModels] requesting available models at ${url}`);
    const resp = await fetchWithAuth(url, {
      headers: buildServerModelCapabilityHeaders(app.getVersion()),
    });
    console.log('[Auth:getModels] Response status:', resp.status);
    if (!resp.ok) {
      throw new Error(`Server model request failed with HTTP ${resp.status}.`);
    }

    const responseAuthState = captureAuthStateSnapshot();
    const data = (await resp.json()) as {
      code: number;
      message?: string;
      data?: AvailableServerModel[];
    };
    if (
      authAccountGeneration !== requestAccountGeneration
      || !isCurrentAuthStateSnapshot(responseAuthState)
      || !isMediaAccountScopeSnapshotCurrent(
        requestAccountScope,
        getCurrentMediaAccountScope(),
      )
    ) {
      throw new Error('Account changed while loading server models');
    }
    if (handleEnterpriseAccountContextMismatch(data.code ?? -1, requestAccountScope)) {
      throw new Error('Enterprise account context changed while loading server models');
    }
    console.log('[Auth:getModels] Response data:', JSON.stringify(data).slice(0, 500));
    if (data.code !== 0 || !Array.isArray(data.data)) {
      throw new Error(data.message || 'Server model response is invalid.');
    }

    const serverModelsChanged = updateServerModelMetadataFromResponse(data.data);
    saveStartupAuthCachePatch(getStore(), extractAuthCacheUserId(getAuthUser()), {
      serverModels: data.data,
    });
    const serverModelIds = data.data.map(model => model.modelId);
    const serverModelsMissingFromConfig = !openClawConfigHasServerModels(serverModelIds);
    const configSyncOptions = {
      metadataChanged: serverModelsChanged,
      modelsMissingFromConfig: serverModelsMissingFromConfig,
      forceConfigSync: options.forceConfigSync,
    };
    if (shouldSyncServerModelConfig(configSyncOptions)) {
      console.log(
        `[Auth:getModels] syncing OpenClaw config for ${serverModelIds.length} server model(s); `
        + `metadataChanged=${serverModelsChanged} missingFromConfig=${serverModelsMissingFromConfig} `
        + `forced=${options.forceConfigSync === true}`,
      );
      const syncPromise = syncServerModelConfigIfNeeded({
        ...configSyncOptions,
        sync: () => syncAccountConfig(options.reason),
      });
      if (options.awaitConfigSync) {
        await syncPromise;
        if (authAccountGeneration !== requestAccountGeneration
          || !isMediaAccountScopeSnapshotCurrent(requestAccountScope, getCurrentMediaAccountScope())) {
          throw new Error(t('authAccountChanged'));
        }
      } else {
        syncPromise.catch((error) => {
          console.warn('[Auth:getModels] failed to sync OpenClaw config after loading server models:', error);
        });
      }
    } else {
      console.debug('[Auth:getModels] server model metadata unchanged, skipping config sync');
    }

    return data.data.map((model) => {
      const metadata = getServerModelMetadata(model.modelId);
      return {
        ...model,
        runtimeProfile: metadata?.runtimeProfile,
        supportsImage: metadata?.supportsImage,
        supportsVideo: metadata?.supportsVideo,
        supportsThinking: metadata?.supportsThinking,
        thinkingConfig: metadata?.thinkingConfig,
        requestCapabilities: metadata?.requestCapabilities,
        supportsToolCalling: metadata?.supportsToolCalling,
        agenticReady: metadata?.agenticReady,
        contextWindow: metadata?.contextWindow,
        maxTokens: metadata?.maxTokens,
        explicitContextCache: metadata?.explicitContextCache,
      };
    });
  };

  let pendingServerModelPreflightRefresh: Promise<AvailableServerModel[]> | null = null;

  const refreshServerModelsForRunPreflight = (): Promise<AvailableServerModel[]> => {
    if (pendingServerModelPreflightRefresh) {
      return pendingServerModelPreflightRefresh;
    }
    pendingServerModelPreflightRefresh = loadAvailableServerModels({
      reason: 'server-model-run-preflight',
      awaitConfigSync: true,
      forceConfigSync: true,
    }).finally(() => {
      pendingServerModelPreflightRefresh = null;
    });
    return pendingServerModelPreflightRefresh;
  };

  const resolveCoworkRunModelRef = (options: {
    sessionId?: string;
    modelOverride?: string;
    agentId?: string;
  }): string => {
    const session = options.sessionId
      ? getCoworkStore().getSession(options.sessionId)
      : null;
    const agentId = options.agentId?.trim() || session?.agentId || 'main';
    const rawModelRef = options.modelOverride?.trim()
      || session?.modelOverride?.trim()
      || getAgentManager().getAgent(agentId)?.model?.trim()
      || resolveDefaultAgentModelRef();
    return rawModelRef?.trim() || '';
  };

  // Mirrors the runtime's per-turn pin: the session's own model, else the agent
  // model. With neither, the gateway falls back to defaults this cannot inspect.
  const resolveCoworkTurnModelRef = (options: {
    sessionId?: string;
    modelOverride?: string;
    agentId?: string;
  }): string => {
    const session = options.sessionId
      ? getCoworkStore().getSession(options.sessionId, 0)
      : null;
    const modelOverride = options.modelOverride?.trim() || session?.modelOverride?.trim();
    if (modelOverride) return modelOverride;
    const agentId = options.agentId?.trim() || session?.agentId || 'main';
    const agentModel = getAgentManager().getAgent(agentId)?.model?.trim();
    return agentModel ? normalizeOpenClawModelRef(agentModel) : '';
  };

  const getServerModelRunGateError = (reason: ServerModelRunGateReason): string => {
    switch (reason) {
      case ServerModelRunGateReason.MetadataMissing:
        return t('serverModelMetadataUnavailable');
      case ServerModelRunGateReason.RuntimeProfileMissing:
      case ServerModelRunGateReason.RuntimeProfileUnsupported:
      case ServerModelRunGateReason.TransportUnsupported:
        return t('serverModelRuntimeProfileUnsupported');
      case ServerModelRunGateReason.ToolCallingUnavailable:
        return t('serverModelToolCallingUnavailable');
      case ServerModelRunGateReason.AgenticNotReady:
        return t('serverModelAgenticNotReady');
    }
  };

  const ensureServerModelReadyForRun = async (
    modelRef: string,
  ): Promise<{ allowed: true } | { allowed: false; error: string }> => {
    const resolveRunModelRef = () => resolveServerModelRefForRun({
      modelRef,
      availableProviders: buildAvailableOpenClawProviders(),
      isKnownServerModelCandidate: isKnownPackageKimiK3ModelId,
    });
    const blockForUnavailableIdentity = (
      status: string,
      modelId: string,
      providerIds?: string[],
    ): { allowed: false; error: string } => {
      console.warn(
        `[Cowork] blocked server model run for "${modelId}"; `
        + `providerResolution=${status}`
        + (providerIds?.length ? ` providers=${providerIds.join(',')}` : ''),
      );
      return {
        allowed: false,
        error: t('serverModelMetadataUnavailable'),
      };
    };

    let resolution = resolveRunModelRef();
    let refreshed = false;
    if (resolution.status === ServerModelRefResolutionStatus.RefreshRequired) {
      try {
        await refreshServerModelsForRunPreflight();
        refreshed = true;
      } catch (error) {
        console.warn(
          `[Cowork] failed to refresh server model metadata before resolving "${resolution.modelId}":`,
          error,
        );
        return {
          allowed: false,
          error: t('serverModelMetadataUnavailable'),
        };
      }
      resolution = resolveRunModelRef();
    }

    if (resolution.status === ServerModelRefResolutionStatus.Ambiguous) {
      return blockForUnavailableIdentity(
        resolution.status,
        resolution.modelId,
        resolution.providerIds,
      );
    }
    if (resolution.status === ServerModelRefResolutionStatus.RefreshRequired) {
      return blockForUnavailableIdentity(resolution.status, resolution.modelId);
    }
    if (
      resolution.status === ServerModelRefResolutionStatus.NonServer
      || resolution.status === ServerModelRefResolutionStatus.Unresolved
    ) {
      return { allowed: true };
    }

    let gate = evaluateServerModelRunGate(resolution.modelId);
    const requiresFreshK3Metadata = gate.allowed === true
      && gate.metadata.runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3;
    if (!refreshed && (gate.allowed === false || requiresFreshK3Metadata)) {
      try {
        await refreshServerModelsForRunPreflight();
        refreshed = true;
      } catch (error) {
        console.warn(
          `[Cowork] failed to refresh server model metadata before run for "${resolution.modelId}":`,
          error,
        );
        return {
          allowed: false,
          error: t('serverModelMetadataUnavailable'),
        };
      }
      const refreshedResolution = resolveRunModelRef();
      if (
        refreshedResolution.status !== ServerModelRefResolutionStatus.Server
        || refreshedResolution.modelId !== resolution.modelId
      ) {
        return blockForUnavailableIdentity(
          refreshedResolution.status,
          refreshedResolution.modelId,
          'providerIds' in refreshedResolution
            ? refreshedResolution.providerIds
            : undefined,
        );
      }
      resolution = refreshedResolution;
      gate = evaluateServerModelRunGate(resolution.modelId);
    }
    if (gate.allowed === true) {
      return { allowed: true };
    }

    console.warn(
      `[Cowork] blocked server model run for "${resolution.modelId}"; reason=${gate.reason}.`,
    );
    return {
      allowed: false,
      error: getServerModelRunGateError(gate.reason),
    };
  };

  const capturePublishingRequest = (): {
    accountScope: MediaAccountScope;
    scopedFetch: typeof fetchWithAuth;
  } => {
    const accountScope = getCurrentMediaAccountScope();
    if (accountScope === null) {
      throw new Error(t('authLoginRequired'));
    }
    return {
      accountScope,
      scopedFetch: createAccountScopedFetch(
        accountScope,
        getCurrentMediaAccountScope,
        fetchWithAuth,
      ),
    };
  };

  let pendingEnterpriseAccountContextRefresh: {
    generation: number;
    promise: ReturnType<typeof fetchEnterpriseAccountContext>;
  } | null = null;

  const teamConnectors = new TeamMcpStore({
    userData: () => app.getPath('userData'),
    origin: getServerApiBaseUrl,
    current: () => getAuthTokens() ? getPersistedEnterpriseAccountContext(getStore(), getServerApiBaseUrl()) : null,
    encrypt: key => {
      if (!safeStorage.isEncryptionAvailable()
        || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
        throw new Error('Secure credential storage unavailable');
      }
      return safeStorage.encryptString(key).toString('base64');
    },
    decrypt: sealed => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
    waitForTools: ids => getDshBootstrap().waitForRestoredMcp(ids),
    forgetToken: id => getDshBootstrap().mcpOAuthManager.deleteToken(id),
    publish: createTeamMcpPublisher(syncAccountConfig, syncOpenClawConfig),
  });
  teamMcp = teamConnectors;
  const teamSkills = new TeamSkillStore({
    userData: () => app.getPath('userData'),
    origin: getServerApiBaseUrl,
    current: () => getAuthTokens() ? getPersistedEnterpriseAccountContext(getStore()) : null,
    fetchWithAuth,
    changed: () => getSkillManager().teamChanged(),
  });
  getSkillManager().team = teamSkills;
  app.once('will-quit', () => teamSkills.dispose());

  const refreshEnterpriseAccountContext = (): ReturnType<typeof fetchEnterpriseAccountContext> => {
    if (isQuitting) return Promise.resolve({ success: false, context: null });
    const generation = authAccountGeneration;
    const current = () => !isQuitting && generation === authAccountGeneration;
    const requestAccountScope = getCurrentMediaAccountScope();
    const requestEnterpriseSession = captureEnterpriseAuthSessionSnapshot(requestAccountScope);
    if (pendingEnterpriseAccountContextRefresh?.generation === generation) {
      return pendingEnterpriseAccountContextRefresh.promise;
    }

    const promise = fetchEnterpriseAccountContext({
      getServerBaseUrl: getServerApiBaseUrl,
      fetchWithAuth,
      store: getStore(),
      isRequestCurrent: () => current() && getAuthTokens() !== null,
      onAccountModeMismatch: () => {
        handleEnterpriseAccountContextMismatch(
          EnterpriseApiErrorCode.AccountModeMismatch,
          requestAccountScope,
        );
      },
      onMembershipRevoked: () => {
        handleEnterpriseMembershipRevocation({
          code: EnterpriseApiErrorCode.NotMember,
          source: EnterpriseMembershipRevocationSource.EnterpriseContext,
          requestSession: requestEnterpriseSession,
        });
      },
    }).then(result => current()
      ? teamConnectors.sync(result).then(updated => current()
        ? teamSkills.sync(updated) : { success: false, context: null as typeof result.context })
      : { success: false, context: null as typeof result.context }).finally(() => {
      if (pendingEnterpriseAccountContextRefresh?.promise === promise) {
        pendingEnterpriseAccountContextRefresh = null;
      }
    });
    pendingEnterpriseAccountContextRefresh = { generation, promise };
    return promise;
  };

  const syncEnterpriseAccountContextFromPayload = async (
    payload: unknown,
  ) => {
    const context = normalizeEnterpriseAccountContext(payload);
    if (context) {
      const effectiveContext = persistEnterpriseAccountContext(getStore(), context, getServerApiBaseUrl());
      console.debug(`[EnterpriseAccount] applied context from auth payload for enterprise ${context.enterpriseId} with role ${context.role}`);
      return effectiveContext;
    }

    if (readAccountMode(payload) === EnterpriseAccountMode.Personal) {
      clearEnterpriseAccountContext(getStore());
      console.debug('[EnterpriseAccount] cleared context from personal auth payload');
      return null;
    }

    const result = await refreshEnterpriseAccountContext();
    return result.context;
  };

  registerEnterpriseAccountHandlers({
    getContext: refreshEnterpriseAccountContext,
    getSwitchSessions: () => {
      if (!canAccessCoworkIpcStore()) return null;
      const ids = dshBootstrap?.runtimeAdapter.desktopRestartTargets() ?? coworkEngineRouter?.getActiveSessionIds() ?? [];
      if (!ids.length) return dshBootstrap?.scheduler.hasRunningTasks() ? null : [];
      return readSwitchSessions(ids, getCoworkStore(), getCurrentRemoteOwner());
    },
    prepareSwitch: async enterpriseId => {
      const sessionKey = getAuthSessionKey();
      if (!sessionKey) return { success: false };
      return requestAccountSwitch(enterpriseId, {
        getServerBaseUrl: getServerApiBaseUrl,
        // NotMember here refers to the destination, not the signed-in team.
        fetchWithAuth: (url, options) => authSessionManager.fetchWithAuth(url, options),
        isRequestCurrent: () => getAuthSessionKey() === sessionKey && getAuthTokens() !== null,
      });
    },
    getIdentities: () => {
      const generation = authAccountGeneration;
      return fetchEnterpriseAccountIdentities({
        getServerBaseUrl: getServerApiBaseUrl,
        fetchWithAuth,
        isRequestCurrent: () => authAccountGeneration === generation && getAuthTokens() !== null,
      });
    },
    requestQuotaIncrease: (enterpriseId, requestType) => {
      const currentContext = getPersistedEnterpriseAccountContext(getStore(), getServerApiBaseUrl());
      if (!currentContext || currentContext.enterpriseId !== enterpriseId) {
        console.warn('[EnterpriseAccount] rejected quota request outside the current enterprise context');
        return Promise.resolve({
          success: false,
          error: 'Enterprise account context changed before the quota request',
        });
      }
      const generation = authAccountGeneration;
      return requestEnterpriseQuotaIncrease({
        getServerBaseUrl: getServerApiBaseUrl,
        fetchWithAuth,
        isRequestCurrent: () => authAccountGeneration === generation && getAuthTokens() !== null,
      }, enterpriseId, requestType);
    },
  });

  const extractSessionIdFromKey = (sessionKey: string): string | null =>
    resolveCoworkSessionIdByOpenClawSessionKey(getStore().getDatabase(), sessionKey);
  // Authorization, model selection and file saving; UI events keep the child's own session.
  const resolveMediaOwnerSessionId = (sessionKey: string, sessionId: string | null): string | null =>
    sessionId ?? resolveSubagentRequesterCoworkSessionId(getStore().getDatabase(), sessionKey);

  /**
   * Shared account policy for desktop media generation.
   */
  const mediaDefaults = new MediaDefaultPolicyManager({
    get: key => getStore().get(key),
    set: (key, value) => getStore().set(key, value),
    remove: key => getStore().delete(key),
    scope: getCurrentMediaAccountScope,
    entitled: () => cachedMediaGenerationEntitled,
    server: getServerApiBaseUrl,
    fetch: fetchWithAuth,
  });
  const defaultImageBudget = new MediaDefaultImageBudget();
  prepareImMediaTurn = sessionId => mediaDefaults.prepareImTurn((scope, selection) => bindSessionMediaTurn(sessionId, scope, selection));

  const mediaUsage = new MediaUsageAnalytics({
    store: new MediaUsageStore({ get: key => getStore().get(key), set: (key, value) => getStore().set(key, value) }),
    getScope: () => JSON.stringify([getCurrentMediaAccountScope()?.ownerAccountKey, getServerApiBaseUrl()]),
    getOwner: () => {
      if (getStore().get<{ usageAnalyticsEnabled?: boolean }>('app_config')?.usageAnalyticsEnabled === false) return null;
      const scope = getCurrentMediaAccountScope();
      return scope ? String(scope.ownerAccountKey) + ':' + scope.accountGeneration : '';
    },
    context: sessionId => getTaskUsageAnalytics().context(sessionId),
    report: event => { void getMainLogReporter().report(event); },
  });

  const handleMediaGenerationCallback = async (request: {
    signal?: AbortSignal;
    tool: string;
    args: Record<string, unknown>;
    context: { sessionKey: string; toolCallId: string; runId?: string };
  }): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean; details?: Record<string, unknown> }> => {
    const { tool, args } = request;
    if (tool === MediaRunLifecycle.Tool) {
      if (args.action === MediaRunLifecycle.End) {
        mediaRunAccountScopes.end(request.context);
        return { content: [] };
      }
      if (args.action !== MediaRunLifecycle.Begin || !request.context.runId) {
        return { content: [], isError: true };
      }
      mediaRunAccountScopes.begin(request.context, getCurrentMediaAccountScope());
      bindNativeRunUsageOwner(request.context.runId, getAuthSessionKey());
      const scope = mediaRunAccountScopes.resolve(request.context, getCurrentMediaAccountScope());
      return { content: [], isError: scope === null };
    }
    const skinRuntime = getSkinRuntimeController();
    if (skinRuntime.handlesTool(tool)) {
      return skinRuntime.handleToolRequest(request);
    }
    const action = (args.action as string) || 'generate';
    const serverBaseUrl = getServerApiBaseUrl();
    const sessionId = extractSessionIdFromKey(request.context.sessionKey);
    const ownerSessionId = resolveMediaOwnerSessionId(request.context.sessionKey, sessionId);
    // Native runs must not inherit the latest desktop user's usage/selection.
    const nativeRun = Boolean(request.context.runId);
    const turnUserMessage = !nativeRun && sessionId && action === 'generate'
      ? getCoworkStore().getLatestUserMessage(sessionId) : undefined;
    const turnUserMessageId = turnUserMessage?.id;
    const usageContext = nativeRun
      ? getNativeRunMediaUsageContext(request.context.runId, getAuthSessionKey())
      : getMediaUsageContext(sessionId, turnUserMessage);
    const requestAccountScope = nativeRun
      ? mediaRunAccountScopes.resolve(request.context, getCurrentMediaAccountScope())
      : resolveMediaTurnAccountScopeForSession(ownerSessionId);
    const isRequestAccountCurrent = (): boolean => (
      requestAccountScope !== null
      && isMediaAccountScopeCurrent(requestAccountScope, getCurrentMediaAccountScope())
    );
    const staleAccountResult = () => ({
      content: [{
        type: 'text',
        text: t('authAccountChanged'),
      }],
      isError: true,
      details: { status: 'cancelled', warnings: ['MEDIA_ACCOUNT_CHANGED'] },
    });
    if (
      requestAccountScope === null
      || !isMediaAccountScopeCurrent(requestAccountScope, getCurrentMediaAccountScope())
    ) {
      return staleAccountResult();
    }
    if (isFixedWatermarkErase(tool, args)) {
      try {
        const refs = !nativeRun && sessionId ? mediaReferencesBySession.get(sessionId) : undefined;
        const cwd = ownerSessionId ? getCoworkStore().getSession(ownerSessionId)?.cwd : undefined;
        const source = await watermarkEraseSource(args, refs, cwd, url => {
          const cached = persistedGeneratedImageAssetsByUrl.get(`${ownerSessionId}:${mediaSourceKey(url)}`);
          return cached && fs.existsSync(cached.filePath) ? cached.filePath : undefined;
        });
        if (!isRequestAccountCurrent()) return staleAccountResult();
        const response = await fetchWithAuth(serverBaseUrl + '/api/media/images/watermark/erase', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source }),
          signal: request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(150_000)]) : AbortSignal.timeout(150_000),
        });
        if (!isRequestAccountCurrent()) return staleAccountResult();
        if (!response.ok) throw new Error(t('mediaWatermarkEraseUnavailable'));
        const body = await response.json() as {
          code: number; message?: string; data?: { url?: string; error?: { reason?: string } };
        };
        if (!isRequestAccountCurrent() || serverBaseUrl !== getServerApiBaseUrl()) return staleAccountResult();
        if (body.code === 4000 && body.data?.error?.reason === 'WATERMARK_TEMPLATE_MISMATCH') {
          request.signal?.throwIfAborted();
          if (sessionId && turnUserMessageId && getCoworkStore().getLatestUserMessage(sessionId)?.id !== turnUserMessageId) {
            return imageConfirmationFailure({ behavior: ConfirmationBehavior.Deny, reason: MediaConfirmationReason.Interrupted }, t);
          }
          // Reuse the same tool call for model selection, credit approval, accounting and task recovery.
          // The model edit has a distinct operation, so it cannot re-enter the template check.
          const result = await getMcpRuntime().executeMediaGeneration({
            ...request,
            args: {
              action: MediaGenerationAction.Generate, imageOperation: ImageProcessingOperation.EraseWatermark,
              image: source, prompt: args.prompt, model: args.model, filename: args.filename,
            },
          });
          return { ...result, content: [{ type: 'text', text: t('mediaWatermarkTemplateMismatch') }, ...result.content] };
        }
        if (body.code !== 0 || !body.data?.url?.startsWith('https://')) {
          throw new Error(body.message || t('mediaWatermarkEraseUnavailable'));
        }
        const asset = { type: MediaType.Image, url: body.data.url, filename: typeof args.filename === 'string' ? args.filename : undefined };
        if (!isRequestAccountCurrent()) return staleAccountResult();
        const result = ownerSessionId ? await persistGeneratedImages(ownerSessionId, [asset]) : null;
        if (!isRequestAccountCurrent()) return staleAccountResult();
        const saved = result?.saved[0];
        return { content: [{ type: 'text', text: saved ? formatPersistedImageLink(saved, t('mediaImageSavedToRecovery')) : asset.url }],
          details: { status: MediaTaskStatus.Succeeded, assets: [saved ?? asset] } };
      } catch (error) {
        return { content: [{ type: 'text', text: error instanceof Error ? error.message : t('mediaWatermarkEraseUnavailable') }], isError: true };
      }
    }
    const selection: MediaSelectionState | undefined = nativeRun
      ? { mode: MediaSelectionMode.Auto }
      : resolveMediaSelectionForSession(ownerSessionId);
    const prompt = typeof args.prompt === 'string' ? args.prompt : '';
    const explicitModel = canonicalizeMediaModelId(typeof args.model === 'string' ? args.model : '');
    const resolvedModelFromSelection = tool === MediaGenerationTool.Image
      ? canonicalizeMediaModelId(selection?.imageModelId || selection?.modelId || '')
      : canonicalizeMediaModelId(selection?.videoModelId || selection?.modelId || '');
    let selectedModel = explicitModel || resolvedModelFromSelection;
    let selectedModelSource = explicitModel ? 'tool' : resolvedModelFromSelection ? 'selection' : 'none';

    if (action === 'generate' && tool === MediaGenerationTool.Image) {
      const skinPreflight = await skinRuntime.preflightLobsterImageGeneration(
        sessionId,
        selection,
      );
      if (!isRequestAccountCurrent()) return staleAccountResult();
      if (skinPreflight) return skinPreflight;
    }

    if (action === 'generate' && resolvedModelFromSelection && explicitModel && explicitModel !== resolvedModelFromSelection) {
      console.warn(`[MediaGeneration] overriding LLM model choice "${explicitModel}" with effective selection "${resolvedModelFromSelection}"`);
      selectedModel = resolvedModelFromSelection;
      selectedModelSource = 'selection-override';
    }
    console.log('[MediaGeneration] received tool request:', serializeForLog({
      tool,
      action,
      sessionId: sessionId ?? '',
      toolCallId: request.context.toolCallId,
      selectionMode: selection?.mode ?? 'none',
      selectedModel,
      selectedModelSource,
      promptLength: prompt.length,
      promptPreview: prompt.slice(0, 120),
    }));

    // Tool gating: for generate action, check if media selection allows this tool
    if (action === 'generate') {
      const gate = resolveMediaGenerationGate({ action, tool, selection });
      if (gate.allowed === false) {
        if (gate.reason === MediaGenerationGateReason.MediaNotEnabled) {
          console.warn('[MediaGeneration] blocked generate request because no media model was selected for this turn.');
        } else {
          console.warn('[MediaGeneration] blocked generate request because the selected turn model has a different media type.');
        }
        return {
          content: [{ type: 'text', text: gate.message }],
          isError: true,
          details: { status: 'failed', warnings: [gate.reason] },
        };
      }
    }

    let activeImageEdit: ImageEditRequest | undefined;
    try {
      if (action === 'list') {
        const mediaType = tool === MediaGenerationTool.Image ? 'image' : 'video';
        const endpoint = mediaType === 'image' ? '/api/media/images/models' : '/api/media/videos/models';
        console.log(`[MediaGeneration] listing ${mediaType} models from server.`);
        const resp = await fetchWithAuth(`${serverBaseUrl}${endpoint}`);
        console.log(`[MediaGeneration] server returned HTTP ${resp.status} for ${mediaType} model list.`);
        const body = await resp.json() as { code: number; data?: unknown[]; message?: string };
        if (!isRequestAccountCurrent()) return staleAccountResult();
        if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
          return {
            content: [{ type: 'text', text: t('enterpriseAccountContextMismatchMessage') }],
            isError: true,
          };
        }
        if (body.code !== 0) {
          console.warn('[MediaGeneration] server rejected model list request:', serializeForLog({ mediaType, code: body.code, message: body.message }));
          return { content: [{ type: 'text', text: body.message || 'Failed to list models.' }], isError: true };
        }
        const models = (body.data || []).map(model => {
          const mediaModel = model as { modelId?: string; displayName?: string };
          const modelId = canonicalizeMediaModelId(mediaModel.modelId);
          return {
            ...(model as Record<string, unknown>),
            modelId,
            displayName: mediaModelDisplayName(modelId, mediaModel.displayName),
          };
        });
        console.log(`[MediaGeneration] server returned ${models.length} ${mediaType} models.`);
        let text = models.length > 0
          ? `Available ${mediaType} models:\n\n${(models as Array<{ modelId: string; displayName: string; capabilities?: string; supportedImageOperations?: string[]; parameterSpec?: Record<string, unknown> }>).map(m => {
              let line = `### ${m.displayName} (model: "${m.modelId}")`;
              if (m.capabilities) line += `\n${m.capabilities}`;
              if (m.supportedImageOperations?.length) line += `\nImage operations: ${m.supportedImageOperations.join(', ')}`;
              if (m.parameterSpec) line += `\nSupported parameters:\n${JSON.stringify(m.parameterSpec, null, 2)}`;
              return line;
            }).join('\n\n')}`
          : `No ${mediaType} models available.`;
        if (resolvedModelFromSelection) {
          text += `\n\n---\n**Note:** The effective model for this session is "${resolvedModelFromSelection}". You MUST use this model for the generate action. Do NOT choose a different model.`;
        }
        return { content: [{ type: 'text', text }], details: { status: 'succeeded', models } };
      }

      if (action === 'status') {
        const taskId = args.taskId as string;
        if (!taskId) {
          console.warn('[MediaGeneration] blocked status request because taskId was missing.');
          return { content: [{ type: 'text', text: 'taskId is required for status action.' }], isError: true };
        }
        if (requestAccountScope === null) return staleAccountResult();
        const taskOwnerAccountKey = resolveMediaTaskOwner(taskId);
        if (!canAccessTrackedMediaTask(taskOwnerAccountKey, requestAccountScope)) {
          return staleAccountResult();
        }
        const pollCount = incrementMediaStatusPollCount(
          sessionId,
          requestAccountScope.ownerAccountKey,
          taskId,
        );
        const mediaType = tool === MediaGenerationTool.Image ? 'images' : 'videos';
        const statusMediaType = tool === MediaGenerationTool.Image ? 'image' : 'video';
        console.log(`[MediaGeneration] checking ${mediaType} task status for task ${taskId}.`);
        const taskPath = isDurableMediaTask(taskId) ? `${MEDIA_V2_TASKS_PATH}/${encodeURIComponent(taskId)}`
          : `/api/media/${mediaType}/tasks/${encodeURIComponent(taskId)}`;
        const resp = await fetchWithAuth(`${serverBaseUrl}${taskPath}`, { signal: AbortSignal.timeout(30_000) });
        console.log(`[MediaGeneration] server returned HTTP ${resp.status} for ${mediaType} task status.`);
        const body = await resp.json() as { code: number; data?: Record<string, unknown>; message?: string };
        if (!isRequestAccountCurrent()) return staleAccountResult();
        if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
          return {
            content: [{ type: 'text', text: t('enterpriseAccountContextMismatchMessage') }],
            isError: true,
            details: {
              status: 'failed',
              warnings: ['ENTERPRISE_ACCOUNT_CONTEXT_MISMATCH'],
            },
          };
        }
        if (body.code !== 0) {
          console.warn('[MediaGeneration] server rejected task status request:', serializeForLog({ mediaType, taskId, code: body.code, message: body.message }));
          return { content: [{ type: 'text', text: body.message || 'Failed to get task status.' }], isError: true };
        }
        const task = body.data!;
        rememberMediaTaskOwnership(
          requestAccountScope.ownerAccountKey,
          task.taskId,
          task.upstreamTaskId,
        );
        let status = task.status as string;
        const statusTracker = getOwnedDurableMediaTask(taskId) ?? pendingMediaTasks.get(taskId);
        const statusImageEdit = statusTracker?.imageEdit;
        const resultUrls = (task.resultUrls as string[]) || [];
        mediaUsage.observe(taskId, status, resultUrls.length);
        const outputModel = mediaModelIdForOutput(task.model);
        const upstreamModel = typeof task.upstreamModel === 'string' && task.upstreamModel.trim()
          ? task.upstreamModel.trim()
          : undefined;
        const modelSelectionReason = typeof task.modelSelectionReason === 'string' && task.modelSelectionReason.trim()
          ? task.modelSelectionReason.trim()
          : undefined;
        if (sessionId && TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
          markMediaTaskHandledByStatusPolling(
            sessionId,
            requestAccountScope.ownerAccountKey,
            taskId,
          );
        }
        if (TERMINAL_MEDIA_TASK_STATUSES.has(status) && status !== MediaTaskStatus.Succeeded) {
          console.warn('[MediaGeneration] media task ended without success:', serializeForLog({
            taskId,
            mediaType: statusMediaType,
            model: outputModel,
            status,
            error: task.error,
            errorMessage: task.errorMessage,
            elapsedMs: statusTracker ? Date.now() - statusTracker.startedAt : undefined,
          }));
          markImageEditFailedForSession(sessionId, statusImageEdit?.id);
        }
        const assets = resultUrls.map((url, outputIndex) => ({
          type: statusMediaType,
          url,
          outputIndex,
          mimeType: resolveGeneratedMediaAssetMimeType(statusMediaType, url),
        }));

        let resultLines: string[];
        let detailsAssets: unknown[] = composesImageEditLocally(statusImageEdit?.operation) ? [] : assets;
        let savedCount = 0;
        let savedImageAssets: PersistedGeneratedImageAsset[] = [];
        if (status === 'succeeded' && statusMediaType === 'image' && ownerSessionId) {
          const persistResult = await persistGeneratedImages(ownerSessionId, assets, statusImageEdit, String(task.taskId));
          if (!isRequestAccountCurrent()) return staleAccountResult();
          mediaUsage.save(String(args.taskId), persistResult?.saved.length ?? 0, assets.length);
          if (persistResult && persistResult.saved.length > 0) {
            savedCount = persistResult.saved.length;
            detailsAssets = persistResult.saved;
            savedImageAssets = persistResult.saved;
            resultLines = persistResult.saved.map(asset =>
              `  - ${formatPersistedImageLink(asset, t('mediaImageSavedToRecovery'))}`
            );
          } else {
            resultLines = composesImageEditLocally(statusImageEdit?.operation) ? []
              : resultUrls.map((url, index) => `  - ![Generated image ${index + 1}](${url})`);
          }
        } else if (status === 'succeeded' && statusMediaType === 'video' && ownerSessionId) {
          const persistResult = await persistGeneratedVideos(ownerSessionId, assets);
          if (!isRequestAccountCurrent()) return staleAccountResult();
          mediaUsage.save(String(args.taskId), persistResult?.saved.length ?? 0, assets.length);
          if (persistResult && persistResult.saved.length > 0) {
            savedCount = persistResult.saved.length;
            detailsAssets = persistResult.saved;
            resultLines = persistResult.saved.map(asset =>
              `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
            );
          } else {
            resultLines = resultUrls.map(url => `  - ${url}`);
          }
        } else {
          resultLines = statusMediaType === 'image'
            ? resultUrls.map((_url, index) => `  - Generated image ${index + 1}`)
            : resultUrls.map(url => `  - ${url}`);
        }

        const deliveryPending = task.protocolVersion === MediaProtocol.Durable && status === MediaTaskStatus.Succeeded
          && (assets.length === 0 || savedCount !== assets.length);
        if (deliveryPending) status = MediaTaskStatus.Processing;
        const lines = [
          `Task ID: ${task.protocolVersion === MediaProtocol.Durable ? task.taskId : task.upstreamTaskId || task.taskId}`,
          `Model: ${outputModel}`,
          ...(upstreamModel ? [`Selected model: ${upstreamModel}`] : []),
          ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
          `Status: ${status}`,
          ...(task.protocolVersion === MediaProtocol.Durable && !TERMINAL_MEDIA_TASK_STATUSES.has(status) ? ['This task continues in the background. Do not regenerate. Dependent steps must wait for a saved result.'] : []),
          ...(task.progress ? [`Progress: ${task.progress}%`] : []),
          ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
          ...formatMediaLayerLines(task.layers, savedImageAssets),
          ...(hasLayerDecompositionWarning(task.warnings) ? [t('mediaLayerDecompositionWarning')] : []),
          ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
          ...((TERMINAL_MEDIA_TASK_STATUSES.has(status) && status !== MediaTaskStatus.Succeeded)
            ? (() => {
                const guidance = buildMediaReferenceFailureGuidance({
                  errorMessage: typeof task.errorMessage === 'string' ? task.errorMessage : undefined,
                  isImageEdit: Boolean(statusImageEdit),
                });
                return guidance ? [guidance] : [];
              })()
            : []),
        ];
        const details = compactMediaDetails({
          taskId: String(task.taskId),
          ...(statusTracker ? { clientStartedAt: statusTracker.startedAt } : {}),
          protocolVersion: task.protocolVersion,
          createdAt: task.createdAt,
          deadlineAt: task.deadlineAt,
          phase: task.phase,
          slow: task.slow,
          canCancel: task.canCancel,
          error: task.error,
          ...(task.upstreamTaskId ? { upstreamTaskId: String(task.upstreamTaskId) } : {}),
          status,
          generationStatus: task.status,
          billingStatus: task.billingStatus,
          warnings: task.warnings,
          errorMessage: task.errorMessage,
          ...(deliveryPending ? { phase: MediaTaskPhase.Fetching, deliveryStatus: MediaDeliveryStatus.Retrying } : {}),
          ...(task.protocolVersion === MediaProtocol.Durable && status === MediaTaskStatus.Succeeded
            ? { deliveryStatus: MediaDeliveryStatus.Saved } : {}),
          ...(pollCount > 1 ? { pollCount } : {}),
          model: outputModel,
          ...(upstreamModel ? { upstreamModel } : {}),
          ...(modelSelectionReason ? { modelSelectionReason } : {}),
          mediaType: statusMediaType,
          ...(detailsAssets.length > 0 ? { assets: detailsAssets } : {}),
          ...(task.quotaRemaining != null ? { billing: { quotaRemaining: task.quotaRemaining } } : {}),
        });
        if (task.protocolVersion === MediaProtocol.Durable && sessionId) {
          const tracker = getMediaTaskStore().tasks().find(candidate => candidate.taskId === String(task.taskId)
            && candidate.sessionId === sessionId && candidate.ownerAccountKey === requestAccountScope.ownerAccountKey
            && candidate.serverBaseUrl === serverBaseUrl);
          if (tracker) persistMediaTaskCard(tracker, details);
        }
        if (sessionId) {
          emitMediaStatusPollUpdate({
            sessionId,
            toolCallId: request.context.toolCallId,
            details,
          });
        }

        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details,
        };
      }

      if (action === MediaGenerationAction.Cancel && tool === MediaGenerationTool.Video) {
        const taskId = args.taskId as string;
        if (!taskId) {
          console.warn('[MediaGeneration] blocked cancel request because taskId was missing.');
          return { content: [{ type: 'text', text: 'taskId is required for cancel action.' }], isError: true };
        }
        if (requestAccountScope === null) return staleAccountResult();
        const taskOwnerAccountKey = resolveMediaTaskOwner(taskId);
        if (!canAccessTrackedMediaTask(taskOwnerAccountKey, requestAccountScope)) {
          return staleAccountResult();
        }
        console.log(`[MediaGeneration] cancelling video task ${taskId}.`);
        const cancelPath = isDurableMediaTask(taskId) ? `${MEDIA_V2_TASKS_PATH}/${encodeURIComponent(taskId)}/cancel`
          : `/api/media/videos/tasks/${encodeURIComponent(taskId)}/cancel`;
        const resp = await fetchWithAuth(`${serverBaseUrl}${cancelPath}`, { method: 'POST', signal: AbortSignal.timeout(30_000) });
        console.log(`[MediaGeneration] server returned HTTP ${resp.status} for video task cancel.`);
        const body = await resp.json() as { code: number; message?: string };
        if (!isRequestAccountCurrent()) return staleAccountResult();
        if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
          return {
            content: [{ type: 'text', text: t('enterpriseAccountContextMismatchMessage') }],
            isError: true,
          };
        }
        if (body.code !== 0) {
          console.warn('[MediaGeneration] server rejected task cancel request:', serializeForLog({ taskId, code: body.code, message: body.message }));
          return { content: [{ type: 'text', text: body.message || 'Failed to cancel task.' }], isError: true };
        }
        return {
          content: [{ type: 'text', text: `Task ${taskId} cancelled successfully.` }],
          details: { taskId, status: 'cancelled' },
        };
      }

      // action === 'generate'
      const mediaType = tool === MediaGenerationTool.Image ? 'image' : 'video';
      const modelResponse = await fetchWithAuth(`${serverBaseUrl}/api/media/${mediaType === 'image' ? 'images' : 'videos'}/models`, { signal: AbortSignal.timeout(15_000) });
      const modelBody = await modelResponse.json() as { code: number; data?: Array<{ modelId: string; protocolVersions?: number[]; supportsWatermarkRemoval?: boolean; supportedImageOperations?: string[]; pricingDescription?: string; capabilities?: string; parameterSpec?: Record<string, unknown>; pricing?: Record<string, unknown> }> };
      if (modelBody.code !== 0 || !isRequestAccountCurrent()) return staleAccountResult();
      const modelCapability = modelBody.data?.find(model => canonicalizeMediaModelId(model.modelId) === canonicalizeMediaModelId(selectedModel));
      if (!modelCapability) {
        return { content: [{ type: 'text', text: t('mediaSelectedModelUnavailable') }], isError: true,
          details: { status: 'failed', warnings: [MediaGenerationGateReason.ModelUnavailable] } };
      }
      const imageOperation = mediaType === 'image' && typeof args.imageOperation === 'string' ? args.imageOperation : undefined;
      if (imageOperation) {
        const supported = modelCapability.supportedImageOperations?.includes(imageOperation);
        if (!supported) return { content: [{ type: 'text', text: t('mediaImageProcessingUnavailable') }], isError: true };
        if (imageOperation === ImageProcessingOperation.Erase && !prompt.trim()) {
          return { content: [{ type: 'text', text: t('mediaImageEraseTargetRequired') }], isError: true };
        }
      }
      const useDurableTasks = modelCapability.protocolVersions?.includes(MediaProtocol.Durable) === true;
      const endpoint = useDurableTasks ? MEDIA_V2_TASKS_PATH
        : mediaType === 'image' ? '/api/media/images/generate' : '/api/media/videos/generate';

      let params: Record<string, unknown> = {};
      if (args.image) {
        const existing = (args.images as string[]) || [];
        params.images = [args.image as string, ...existing];
      } else if (args.images) {
        params.images = args.images;
      }
      if (args.imageRoles) params.imageRoles = args.imageRoles;
      if (args.firstFrame) params.firstFrame = args.firstFrame;
      if (args.lastFrame) params.lastFrame = args.lastFrame;
      if (args.referenceImages) params.referenceImages = args.referenceImages;
      if (args.media) params.media = args.media;
      if (args.video) {
        const existing = (args.videos as string[]) || [];
        params.videos = [args.video as string, ...existing];
      } else if (args.videos) {
        params.videos = args.videos;
      }
      if (args.videoRoles) params.videoRoles = args.videoRoles;
      if (args.aspectRatio) params.aspectRatio = args.aspectRatio;
      if (args.resolution) params.resolution = args.resolution;
      if (args.size) params.size = args.size;
      if (mediaType === 'image') {
        if (args.n != null) params.n = args.n;
        if (args.quality) params.quality = args.quality;
        if (args.outputFormat) params.outputFormat = args.outputFormat;
        if (args.output_format) params.output_format = args.output_format;
        if (args.temperature != null) params.temperature = args.temperature;
        if (args.imageSize) params.imageSize = args.imageSize;
        if (args.layerDecomposition != null) params.layer_decomposition = args.layerDecomposition;
        if (args.layerDecompositionOptions) params.layer_decomposition_options = args.layerDecompositionOptions;
        if (args.background) params.background = args.background;
      }
      if (args.count) params.count = args.count;
      if (args.durationSeconds != null) params.durationSeconds = args.durationSeconds;
      if (args.audio != null) params.audio = args.audio;
      if (mediaType === 'video' && args.watermark != null) params.watermark = args.watermark;
      if (args.seed != null) params.seed = args.seed;
      if (args.returnLastFrame != null) params.returnLastFrame = args.returnLastFrame;
      if (args.cameraFixed != null) params.cameraFixed = args.cameraFixed;
      if (args.filename) params.filename = args.filename;
      if (args.providerOptions) {
        params.providerOptions = args.providerOptions;
        const providerOptions = args.providerOptions;
        if (providerOptions && typeof providerOptions === 'object' && !Array.isArray(providerOptions)) {
          const rawMedia = (providerOptions as Record<string, unknown>).media;
          if (!params.media && Array.isArray(rawMedia)) {
            params.media = rawMedia;
          }
        }
      }

      const automaticDefault = mediaType === MediaType.Image ? selection?.imageDefault : selection?.videoDefault;
      params = applyMediaDefaultParameters(params, automaticDefault, mediaType);
      const refs = !nativeRun && sessionId ? mediaReferencesBySession.get(sessionId) : undefined;
      const imageEditId = mediaType === MediaType.Image && !imageOperation ? refs?.find(ref => ref.imageEdit)?.imageEdit?.id : undefined;
      const imageEdit = imageEditId && sessionId ? imageEditing.resolve(sessionId, imageEditId) : undefined;
      activeImageEdit = imageEdit;
      if (imageEdit && sessionId && failedImageEditIdsBySession.get(sessionId)?.has(imageEdit.id)) {
        console.warn('[MediaGeneration] blocked repeated in-turn retry for failed imageEdit:', serializeForLog({
          sessionId,
          imageEditId: imageEdit.id,
          operation: imageEdit.operation,
        }));
        return {
          content: [{ type: 'text', text: MEDIA_IMAGE_EDIT_ALREADY_FAILED_MESSAGE }],
          isError: true,
          details: { status: MediaTaskStatus.Failed },
        };
      }
      const editGeneration = imageEdit ? imageEditing.generation(imageEdit, modelCapability ?? {}, prompt) : undefined;
      params = applyMediaReferencesToGenerationParams({
        mediaType: mediaType === MediaGenerationRequestType.Video
          ? MediaGenerationRequestType.Video
          : MediaGenerationRequestType.Image,
        params,
        refs,
        preferExplicitImageInputs: Boolean(imageOperation) || (Boolean(refs?.length) && skinRuntime.isSkinWorkflow(sessionId)),
      });
      if (editGeneration) params = editGeneration.params;
      if (imageOperation) {
        if (!Array.isArray(params.images) || params.images.length !== 1) {
          return { content: [{ type: 'text', text: t('mediaImageProcessingSource') }], isError: true };
        }
        params.n = 1;
        delete params.count;
      }

      const sessionCwd = sessionId ? getCoworkStore().getSession(sessionId)?.cwd?.trim() : undefined;
      const maskPaths = imageEdit?.operation === ImageEditOperation.Erase
        ? [imageEdit.eraseCrop?.maskPath, imageEdit.guidePath].filter((value): value is string => typeof value === 'string' && value.length > 0)
        : undefined;
      const resolvedReferences = await resolveMediaGenerationParamsReferences({
        params,
        selectedModel,
        modelCapability,
        imageOperation,
        sessionCwd,
        maskPaths,
        codec: electronMediaReferenceImageCodec,
        resolveLocalFileProtocolPath: getLocalFileProtocolPath,
        messages: {
          inputTooLarge: t('mediaTaskInputTooLarge'),
          imageTooSmall: size => t('mediaTaskImageTooSmall', { size }),
          invalidSource: t('mediaImageProcessingSource'),
          videoUrlRequired: t('mediaTaskVideoUrlRequired'),
        },
      });
      params = resolvedReferences.params;
      const resolvedLocalFileBySource = resolvedReferences.resolvedLocalFileBySource;
      const referenceSummary = resolvedReferences.summary;

      const inferVideoGenerationType = (): string => {
        const normalizedModel = selectedModel.toLowerCase();
        if (normalizedModel.includes('happyhorse-1.1-r2v')) return 'r2v';
        if (normalizedModel.includes('happyhorse-1.1-t2v')) return 't2v';
        if (normalizedModel.includes('happyhorse-1.1-i2v')) return 'i2v';
        if (normalizedModel.includes('happyhorse-1.0-r2v')) return 'r2v';
        if (normalizedModel.includes('happyhorse-1.0-t2v')) return 't2v';
        if (normalizedModel.includes('happyhorse-1.0-i2v')) return 'i2v';

        const imageRoles = Array.isArray(params.imageRoles)
          ? (params.imageRoles as unknown[]).map(role => String(role).toLowerCase())
          : [];
        const mediaItems = Array.isArray(params.media) ? params.media as unknown[] : [];
        const mediaTypes = mediaItems
          .filter(item => item && typeof item === 'object' && !Array.isArray(item))
          .map(item => String((item as Record<string, unknown>).type || '').toLowerCase());
        const hasReferenceImage = (Array.isArray(params.referenceImages) && (params.referenceImages as unknown[]).length > 0)
          || imageRoles.some(role => role === 'reference_image' || role === 'reference')
          || mediaTypes.some(type => type === 'reference_image');
        if (hasReferenceImage) return 'r2v';

        const hasFirstFrame = typeof params.firstFrame === 'string'
          || imageRoles.some(role => role === 'first_frame' || role === 'firstframe')
          || mediaTypes.some(type => type === 'first_frame')
          || (Array.isArray(params.images) && (params.images as unknown[]).length > 0);
        return hasFirstFrame ? 'i2v' : 't2v';
      };

      const happyHorse11Selection = mediaType === 'video'
        ? resolveHappyHorse11Selection(selectedModel, params)
        : null;
      const agentId = mediaType === 'image' && ownerSessionId && !nativeRun
        ? getCoworkStore().getSession(ownerSessionId, 0)?.agentId : undefined;
      const agent = agentId ? getCoworkStore().getAgent(agentId) : undefined;
      const generateReq = {
        ...(agent?.source === AgentSource.Preset && agent.presetId ? { expertPresetId: agent.presetId } : {}),
        ...(imageOperation ? { imageOperation } : {}),
        usageContext,
        model: selectedModel,
        type: mediaType === 'video'
          ? (happyHorse11Selection?.type ?? inferVideoGenerationType())
          : mediaType,
        prompt: editGeneration?.prompt ?? prompt,
        params,
      };

      // A turn approval covers later images of this turn at the same model and quote; a new price asks again.
      const imageTurnApproved = mediaType === MediaType.Image && defaultImageBudget.isTurnApproved(
        selection?.imageDefault, selectedModel, mediaConfirmationQuote(imageConfirmationQuestions(modelCapability, t)));
      if (mediaType === MediaType.Image
        && defaultImageBudget.needsConfirmation(selection?.imageDefault, request.context.toolCallId)
        && (!imageTurnApproved || defaultImageBudget.wasDeclined(selection?.imageDefault))) {
        const declined = { behavior: ConfirmationBehavior.Deny, reason: MediaConfirmationReason.UserCancelled };
        if (defaultImageBudget.wasDeclined(selection?.imageDefault)) return imageConfirmationFailure(declined, t);
        const question = t('mediaExtraImageConfirmDescription');
        const response = await getMcpRuntime().askUserInternal(imageConfirmationQuestions(modelCapability, t), undefined, {
          sessionKey: request.context.sessionKey,
          recoverableMedia: {
            kind: MediaConfirmationKind.Image,
            turnGroup: defaultImageBudget.turnGroup(selection?.imageDefault, selectedModel),
            isCurrent: () => isRequestAccountCurrent() && serverBaseUrl === getServerApiBaseUrl(),
            signal: request.signal,
            onEvent: event => mediaUsage.confirmationEvent(request.context.toolCallId, event, selectedModel),
            refresh: async () => {
              const response = await fetchWithAuth(serverBaseUrl + '/api/media/images/models', { signal: AbortSignal.timeout(15_000) });
              const body = await response.json() as typeof modelBody;
              const model = body.code === 0 && body.data?.find(item => canonicalizeMediaModelId(item.modelId) === selectedModel);
              if (!response.ok || !model || !isRequestAccountCurrent()) throw new Error('Image confirmation refresh failed');
              return imageConfirmationQuestions(model, t);
            },
          },
        });
        if (!isRequestAccountCurrent()) return staleAccountResult();
        if (response.reason === MediaConfirmationReason.UserCancelled) defaultImageBudget.decline(selection?.imageDefault);
        if (defaultImageBudget.wasDeclined(selection?.imageDefault)
          || !isMediaGenerationConfirmed(response, question, t('mediaVideoConfirmAccept'))) {
          return imageConfirmationFailure(defaultImageBudget.wasDeclined(selection?.imageDefault) ? declined : response, t);
        }
        if (response.grant === MediaConfirmationGrant.Turn && response.quote
          && !defaultImageBudget.isTurnApproved(selection?.imageDefault, selectedModel, response.quote)) {
          defaultImageBudget.approveTurn(selection?.imageDefault, selectedModel, response.quote);
          console.log(`[MediaGeneration] user approved the remaining images of this turn for model ${selectedModel}`);
        }
      }

      if (mediaType === 'video') {
        const references = videoConfirmationReferences(params, source => createVideoReferenceImagePreview(source, {
          localPath: resolvedLocalFileBySource.get(source),
          decodeDataUrl: dataUrl => nativeImage.createFromDataURL(dataUrl),
        }));
        const confirmationInput = { model: selectedModel, params, prompt, portalUrl: getPortalTasksUrl(), references };
        const confirmResponse = await getMcpRuntime().askUserInternal(
          videoConfirmationQuestions(confirmationInput, modelCapability, t), undefined, {
            sessionKey: request.context.sessionKey,
            recoverableMedia: {
              isCurrent: () => isRequestAccountCurrent() && serverBaseUrl === getServerApiBaseUrl(),
              signal: request.signal,
              onEvent: event => mediaUsage.confirmationEvent(request.context.toolCallId, event, selectedModel),
              refresh: async () => {
                const response = await fetchWithAuth(serverBaseUrl + '/api/media/videos/models', { signal: AbortSignal.timeout(15_000) });
                const body = await response.json() as typeof modelBody;
                const model = body.code === 0 && body.data?.find(item => canonicalizeMediaModelId(item.modelId) === selectedModel);
                if (!response.ok || !model || !isRequestAccountCurrent()) throw new Error('Video confirmation refresh failed');
                return videoConfirmationQuestions(confirmationInput, model, t);
              },
            },
          },
        );
        if (!isRequestAccountCurrent()) return staleAccountResult();
        if (confirmResponse?.behavior !== ConfirmationBehavior.Allow) return videoConfirmationFailure(confirmResponse, t);
      }

      if (referenceSummary.length > 0) {
        console.log('[MediaGeneration] normalized reference summary:', JSON.stringify(referenceSummary));
      }
      console.log('[MediaGeneration] sending generate request to server:', serializeForLog({
        endpoint,
        mediaType,
        selectedModel,
        selectedModelSource,
        ...(happyHorse11Selection ? {
          upstreamModel: happyHorse11Selection.upstreamModel,
          modelSelectionReason: happyHorse11Selection.reason,
          inputImageCount: happyHorse11Selection.imageCount,
        } : {}),
        // Log what is actually sent: image edits replace or extend the tool prompt.
        promptLength: generateReq.prompt.length,
        promptPreview: generateReq.prompt.slice(0, 120),
        ...(imageEdit ? {
          imageEdit: {
            operation: imageEdit.operation,
            toolPromptLength: prompt.length,
            ...(imageEdit.eraseCrop ? { crop: [imageEdit.eraseCrop.x, imageEdit.eraseCrop.y, imageEdit.eraseCrop.width, imageEdit.eraseCrop.height] } : {}),
          },
        } : {}),
        params: summarizeMediaGenerationParamsForLog(params),
      }));
      if (!isRequestAccountCurrent()) return staleAccountResult();
      if (mediaType === MediaType.Image && request.signal?.aborted) {
        return imageConfirmationFailure({ behavior: ConfirmationBehavior.Deny, reason: MediaConfirmationReason.Interrupted }, t);
      }
      if (mediaType === 'video' && request.signal?.aborted) {
        return videoConfirmationFailure({ behavior: ConfirmationBehavior.Deny, reason: MediaConfirmationReason.Interrupted }, t);
      }
      const requestBody = JSON.stringify({ ...generateReq, ...(useDurableTasks ? { mediaType } : {}) });
      const intent = useDurableTasks && sessionId ? getMediaTaskStore().beginIntent({
        callKey: `${sessionId}:${request.context.toolCallId}`,
        ownerAccountKey: requestAccountScope.ownerAccountKey,
        serverBaseUrl, sessionId, mediaType, model: selectedModel, toolCallId: request.context.toolCallId,
        imageEdit,
        requestBody,
      }) : undefined;
      const clientStartedAt = intent?.createdAt ?? Date.now();
      mediaUsage.submitting(request.context.toolCallId, useDurableTasks ? MediaProtocol.Durable : MediaProtocol.Legacy, selectedModel);
      const idempotencyKey = intent?.key ?? crypto.randomUUID();
      if (intent) getMediaTaskStore().saveIntent({ ...intent, lastAttemptAt: Date.now() });
      const resp = await fetchWithAuth(`${serverBaseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: requestBody,
        signal: AbortSignal.timeout(useDurableTasks ? 30_000 : 150_000),
      });
      console.log(`[MediaGeneration] server returned HTTP ${resp.status} for ${mediaType} generate request.`);
      const body = await resp.json() as { code: number; data?: Record<string, unknown>; message?: string };
      if (intent && body.code !== 0 && resp.status < 500) getMediaTaskStore().saveIntent({ ...intent, rejected: true });
      if (intent && body.code === 0 && body.data?.taskId != null) getMediaTaskStore().saveIntent({ ...intent, taskId: String(body.data.taskId) });
      if (!isRequestAccountCurrent()) return staleAccountResult();
      if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
        return {
          content: [{ type: 'text', text: t('enterpriseAccountContextMismatchMessage') }],
          isError: true,
          details: {
            status: 'failed',
            warnings: ['ENTERPRISE_ACCOUNT_CONTEXT_MISMATCH'],
          },
        };
      }

      const enterpriseQuotaError = resolveEnterpriseQuotaError(body.code, body.message);
      if (body.code !== 0 && !(intent && resp.status >= 500)) {
        mediaUsage.reject(request.context.toolCallId, body.code,
          mediaServerFailureFields(body.code, Boolean(enterpriseQuotaError)));
      }
      if (enterpriseQuotaError) {
        console.warn('[MediaGeneration] server rejected generate request because enterprise quota is unavailable:', serializeForLog({
          mediaType,
          selectedModel,
          code: enterpriseQuotaError.code,
          reason: enterpriseQuotaError.reason,
          message: body.message,
        }));
        notifyAuthQuotaChanged();
        const message = body.message?.trim() || t('enterpriseMediaQuotaUnavailable');
        return {
          content: [{
            type: 'text',
            text: `${message} (error ${enterpriseQuotaError.code})`,
          }],
          isError: true,
          details: {
            status: 'failed',
            [EnterpriseQuotaMessageMetadataKey.ErrorCode]: enterpriseQuotaError.code,
            [EnterpriseQuotaMessageMetadataKey.Reason]: enterpriseQuotaError.reason,
            warnings: [enterpriseQuotaError.reason],
          },
        };
      }
      if (body.code === 40203) {
        console.warn('[MediaGeneration] server rejected generate request because subscription is required.');
        return {
          content: [{ type: 'text', text: 'Media generation requires an active subscription. Please subscribe to use this feature.' }],
          isError: true,
          details: { status: 'failed', warnings: ['MEDIA_SUBSCRIPTION_REQUIRED'] },
        };
      }
      const creditError = mediaCreditErrorMessage(body);
      if (creditError) {
        console.warn('[MediaGeneration] Server rejected generation due to insufficient credits.');
        return {
          content: [{ type: 'text', text: creditError }],
          isError: true,
          details: { status: MediaTaskStatus.Failed, warnings: ['MEDIA_QUOTA_EXHAUSTED'] },
        };
      }
      if (body.code !== 0) {
        console.warn('[MediaGeneration] server rejected generate request:', serializeForLog({ mediaType, selectedModel, code: body.code, message: body.message }));
        markImageEditFailedForSession(sessionId, activeImageEdit?.id);
        const failureText = body.message || 'Media generation request failed.';
        const guidance = buildMediaReferenceFailureGuidance({
          errorMessage: failureText,
          isImageEdit: Boolean(activeImageEdit),
        });
        return {
          content: [{ type: 'text', text: guidance ? `${failureText}\n${guidance}` : failureText }],
          isError: true,
          details: { status: MediaTaskStatus.Failed, error: body.data?.error, warnings: [body.message || 'Unknown error'],
            submissionUnknown: Boolean(intent && resp.status >= 500) },
        };
      }

      const task = body.data!;
      rememberMediaTaskOwnership(
        requestAccountScope.ownerAccountKey,
        task.taskId,
        task.upstreamTaskId,
      );
      const status = task.status as string;
      const resultUrls = (task.resultUrls as string[]) || [];
      mediaUsage.accept(request.context.toolCallId, task);
      const outputModel = mediaModelIdForOutput(task.model, selectedModel);
      const upstreamModel = typeof task.upstreamModel === 'string' && task.upstreamModel.trim()
        ? task.upstreamModel.trim()
        : happyHorse11Selection?.upstreamModel;
      const modelSelectionReason = typeof task.modelSelectionReason === 'string' && task.modelSelectionReason.trim()
        ? task.modelSelectionReason.trim()
        : happyHorse11Selection?.reason;
      if (sessionId && turnUserMessageId && isRequestAccountCurrent()) {
        coworkTurnUsageService?.recordMediaTask(sessionId, turnUserMessageId, task.taskId);
      } else if (nativeRun && isRequestAccountCurrent()) {
        recordNativeRunMediaTask(request.context.runId, task.taskId);
      }
      console.log('[MediaGeneration] server accepted generate request:', serializeForLog({
        mediaType,
        taskId: task.taskId,
        status,
        model: outputModel,
        upstreamModel,
        modelSelectionReason,
        resultCount: resultUrls.length,
        quotaRemaining: task.quotaRemaining,
      }));
      const assets = resultUrls.map((url, outputIndex) => ({
        type: mediaType,
        url,
        outputIndex,
        mimeType: resolveGeneratedMediaAssetMimeType(mediaType, url),
        ...(args.filename ? { filename: args.filename as string } : {}),
      }));
      let detailsAssets: unknown[] = composesImageEditLocally(imageEdit?.operation) ? [] : assets;

      const billing: Record<string, unknown> = {};
      if (task.quotaRemaining != null) billing.quotaRemaining = task.quotaRemaining;
      if (mediaType === 'image') {
        if (args.count) billing.frozenImages = args.count;
        else if (args.n) billing.frozenImages = args.n;
      } else {
        if (args.durationSeconds) billing.frozenVideoSeconds = args.durationSeconds;
      }

      const lines = [
        `${mediaType === 'image' ? 'Image' : 'Video'} generation task created.`,
        `Task ID: ${useDurableTasks ? task.taskId : task.upstreamTaskId || task.taskId}`,
        `Model: ${outputModel}`,
        ...(upstreamModel ? [`Selected model: ${upstreamModel}`] : []),
        ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
        `Status: ${status}`,
        ...(task.quotaRemaining != null ? [`Quota remaining: ${task.quotaRemaining}`] : []),
        ...(hasLayerDecompositionWarning(task.warnings) ? [t('mediaLayerDecompositionWarning')] : []),
      ];

      if (status === 'succeeded' && mediaType === 'image' && ownerSessionId) {
        const persistResult = await persistGeneratedImages(ownerSessionId, assets, imageEdit, String(task.taskId));
        if (!isRequestAccountCurrent()) return staleAccountResult();
          mediaUsage.save(request.context.toolCallId, persistResult?.saved.length ?? 0, assets.length);
        if (persistResult && persistResult.saved.length > 0) {
          detailsAssets = persistResult.saved;
          const fileLines = persistResult.saved.map(asset =>
            `  - ${formatPersistedImageLink(asset, t('mediaImageSavedToRecovery'))}`
          );
          lines.push(`Results:\n${fileLines.join('\n')}`, ...formatMediaLayerLines(task.layers, persistResult.saved));
        } else if (assets.length > 0 && !composesImageEditLocally(imageEdit?.operation)) {
          const resultLines = resultUrls.map((url, index) => `  - ![Generated image ${index + 1}](${url})`);
          lines.push(`Results:\n${resultLines.join('\n')}`);
        }
      } else if (status === 'succeeded' && mediaType === 'video' && ownerSessionId) {
        const persistResult = await persistGeneratedVideos(ownerSessionId, assets);
        if (!isRequestAccountCurrent()) return staleAccountResult();
          mediaUsage.save(request.context.toolCallId, persistResult?.saved.length ?? 0, assets.length);
        if (persistResult && persistResult.saved.length > 0) {
          detailsAssets = persistResult.saved;
          const fileLines = persistResult.saved.map(asset =>
            `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`
          );
          lines.push(`Results:\n${fileLines.join('\n')}`);
        } else if (assets.length > 0) {
          const resultLines = resultUrls.map(url => `  - ${url}`);
          lines.push(`Results:\n${resultLines.join('\n')}`);
        }
      } else if (status === 'succeeded' && assets.length > 0) {
        const resultLines = resultUrls.map(url => `  - ${url}`);
        lines.push(`Results:\n${resultLines.join('\n')}`);
      }

      // Register async media tasks for background polling if not already completed.
      if (!TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
        if (sessionId && requestAccountScope && isRequestAccountCurrent()) {
          const metadata = task.metadata as Record<string, unknown> | undefined;
          const expiresAfterSec = metadata?.execution_expires_after ?? task.execution_expires_after;
          const timeoutMs = typeof expiresAfterSec === 'number' && expiresAfterSec > 0
            ? expiresAfterSec * 1000
            : MEDIA_TASK_DEFAULT_TIMEOUT_MS;
          registerMediaTaskForPolling({
            taskId: String(task.taskId),
            imageEdit,
            protocolVersion: useDurableTasks ? MediaProtocol.Durable : MediaProtocol.Legacy,
            serverBaseUrl, toolCallId: request.context.toolCallId,
            sessionId,
            userMessageId: turnUserMessageId,
            mediaType,
            model: upstreamModel || outputModel,
            ownerAccountKey: requestAccountScope.ownerAccountKey,
            accountGeneration: requestAccountScope.accountGeneration,
            startedAt: clientStartedAt,
            pollCount: 0,
            timeoutMs,
          });
        }
      }

      if (!isRequestAccountCurrent()) return staleAccountResult();
      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        details: {
          taskId: String(task.taskId),
          clientStartedAt,
          protocolVersion: task.protocolVersion,
          warnings: task.warnings,
          createdAt: task.createdAt,
          deadlineAt: task.deadlineAt,
          phase: task.phase,
          slow: task.slow,
          canCancel: task.canCancel,
          error: task.error,
          ...(task.upstreamTaskId ? { upstreamTaskId: String(task.upstreamTaskId) } : {}),
          status,
          model: outputModel,
          ...(upstreamModel ? { upstreamModel } : {}),
          ...(modelSelectionReason ? { modelSelectionReason } : {}),
          mediaType,
          ...(detailsAssets.length > 0 ? { assets: detailsAssets } : {}),
          ...(Object.keys(billing).length > 0 ? { billing } : {}),
        },
      };
    } catch (error) {
      if (!isRequestAccountCurrent()) return staleAccountResult();
      const msg = error instanceof Error ? error.message : String(error);
      if (msg === 'No auth tokens') {
        console.warn('[MediaGeneration] blocked media generation because the user is not logged in.');
        return { content: [{ type: 'text', text: t('authLoginRequired') }], isError: true };
      }
      const unacknowledgedIntent = action === 'generate' && sessionId
        ? getMediaTaskStore().findUnacknowledgedIntent(`${sessionId}:${request.context.toolCallId}`, requestAccountScope.ownerAccountKey, serverBaseUrl)
        : undefined;
      if (unacknowledgedIntent) {
        console.warn('[MediaGeneration] Submission acknowledgement is unconfirmed; recovering the original intent:', error);
        return {
          content: [{ type: 'text', text: t('mediaGenerationSubmissionUnconfirmed') }],
          details: { status: MediaTaskStatus.Pending, phase: MediaTaskPhase.Verifying,
            submissionUnknown: true,
            protocolVersion: MediaProtocol.Durable, model: unacknowledgedIntent.model,
            mediaType: unacknowledgedIntent.mediaType, canCancel: false },
        };
      }
      console.error('[MediaGeneration] media generation request failed:', error);
      markImageEditFailedForSession(sessionId, activeImageEdit?.id);
      const guidance = buildMediaReferenceFailureGuidance({
        errorMessage: msg,
        isImageEdit: Boolean(activeImageEdit),
        isReferenceError: error instanceof MediaReferenceError,
      });
      const errorText = guidance ? `Media generation error: ${msg}\n${guidance}` : `Media generation error: ${msg}`;
      return { content: [{ type: 'text', text: errorText }], isError: true };
    }
  };

  getMcpRuntime().setMediaGenerationHandler(request => {
    if ((request.tool !== MediaGenerationTool.Image && request.tool !== MediaGenerationTool.Video)
      || isFixedWatermarkErase(request.tool, request.args)) {
      return handleMediaGenerationCallback(request);
    }
    const sessionId = extractSessionIdFromKey(request.context.sessionKey);
    const selection = request.context.runId
      ? undefined
      : resolveMediaSelectionForSession(resolveMediaOwnerSessionId(request.context.sessionKey, sessionId));
    return mediaUsage.run({ sessionId: request.context.runId ? null : sessionId,
      selectionSource: request.tool === MediaGenerationTool.Image ? selection?.imageSource : selection?.videoSource,
      policyVersion: selection?.policyVersion,
      mediaType: request.tool === MediaGenerationTool.Image ? 'image' : 'video',
      action: typeof request.args.action === 'string' ? request.args.action : 'generate',
      taskId: request.args.taskId, callId: request.context.toolCallId,
    }, () => handleMediaGenerationCallback(request));
  });

  const registerMediaTaskForPolling = (tracker: MediaTaskTracker) => {
    rememberMediaTaskOwnership(tracker.ownerAccountKey, tracker.taskId);
    pendingMediaTasks.set(tracker.taskId, tracker);
    getMediaTaskStore().save(tracker);
    ensureMediaPollTimerRunning();
  };

  const ensureMediaPollTimerRunning = () => {
    if (mediaTaskPollTimer) return;
    mediaTaskPollTimer = setInterval(() => {
      if (mediaTaskPollInFlight) return;
      mediaTaskPollInFlight = true;
      void pollPendingMediaTasks().catch(error => {
        console.warn('[MediaGeneration] pending task polling cycle failed:', error);
      }).finally(() => {
        mediaTaskPollInFlight = false;
      });
    }, MEDIA_POLL_FAST_MS);
  };

  const stopMediaPollTimer = () => {
    if (mediaTaskPollTimer) {
      clearInterval(mediaTaskPollTimer);
      mediaTaskPollTimer = null;
    }
  };

  const pollPendingMediaTasks = async () => {
    if (pendingMediaTasks.size === 0) {
      stopMediaPollTimer();
      return;
    }

    const serverBaseUrl = getServerApiBaseUrl();
    const now = Date.now();
    const tasksToRemove = new Map<string, MediaTaskTracker>();

    for (const [taskId, tracker] of pendingMediaTasks) {
      const reboundAccountScope = rebindMediaAccountScope(
        tracker.ownerAccountKey,
        getCurrentMediaAccountScope(),
      );
      if (reboundAccountScope === null) {
        // Keep the task paused in memory. If the user switches back to the
        // owning account, polling resumes with that account's new generation.
        continue;
      }
      if (tracker.accountGeneration !== reboundAccountScope.accountGeneration) {
        tracker.accountGeneration = reboundAccountScope.accountGeneration;
      }
      const trackerAccountScope: MediaAccountScope = {
        ownerAccountKey: tracker.ownerAccountKey,
        accountGeneration: tracker.accountGeneration,
      };

      if (getMediaTaskStore().delivered(tracker)) {
        tasksToRemove.set(taskId, tracker);
        continue;
      }
      if (tracker.deliveryRetryAt && now < tracker.deliveryRetryAt) continue;
      if (isMediaTaskHandledByStatusPolling(
        tracker.sessionId,
        tracker.ownerAccountKey,
        taskId,
      )) {
        tasksToRemove.set(taskId, tracker);
        continue;
      }

      if (tracker.protocolVersion !== MediaProtocol.Durable && now - tracker.startedAt > tracker.timeoutMs) {
        mediaUsage.observe(taskId, 'timeout', 0);
        tasksToRemove.set(taskId, tracker);
        emitMediaTaskMessage(tracker.sessionId, `${tracker.mediaType === 'video' ? 'Video' : 'Image'} generation timed out.\nTask ID: ${taskId}\nStatus: timeout`);
        continue;
      }

      if (tracker.protocolVersion !== MediaProtocol.Durable && tracker.pollCount >= MEDIA_POLL_FAST_COUNT) {
        const lastPollTime = tracker.lastPollAt ?? tracker.startedAt;
        const sinceLast = now - lastPollTime;
        const totalSlowAndMedium = MEDIA_POLL_FAST_COUNT + MEDIA_POLL_SLOW_COUNT;
        const totalBeforeIdle = totalSlowAndMedium + MEDIA_POLL_MEDIUM_COUNT;
        if (tracker.pollCount >= totalBeforeIdle) {
          if (sinceLast < MEDIA_POLL_IDLE_MS) continue;
        } else if (tracker.pollCount >= totalSlowAndMedium) {
          if (sinceLast < MEDIA_POLL_MEDIUM_MS) continue;
        } else {
          if (sinceLast < MEDIA_POLL_SLOW_MS) continue;
        }
      }

      tracker.pollCount++;
      tracker.lastPollAt = now;

      try {
        const endpoint = tracker.mediaType === 'video' ? 'videos' : 'images';
        if (tracker.serverBaseUrl && tracker.serverBaseUrl !== serverBaseUrl) continue;
        const taskPath = tracker.protocolVersion === MediaProtocol.Durable ? `${MEDIA_V2_TASKS_PATH}/${encodeURIComponent(taskId)}`
          : `/api/media/${endpoint}/tasks/${encodeURIComponent(taskId)}`;
        const resp = await fetchWithAuth(`${serverBaseUrl}${taskPath}`, { signal: AbortSignal.timeout(30_000) });
        const body = await resp.json() as { code: number; data?: Record<string, unknown>; message?: string };

        if (!isMediaAccountScopeCurrent(trackerAccountScope, getCurrentMediaAccountScope())) {
          continue;
        }
        if (handleEnterpriseAccountContextMismatch(body.code, trackerAccountScope)) continue;
        if (body.code !== 0) continue;
        const task = body.data!;
        if (tracker.protocolVersion === MediaProtocol.Durable && tracker.toolCallId) {
          // The server task carries results as inline data URLs; never store or send them as-is.
          const details = compactMediaDetails({ ...task, clientStartedAt: tracker.startedAt, ...(task.status === MediaTaskStatus.Succeeded ? { deliveryStatus: MediaDeliveryStatus.Pending } : {}), isMediaStatusPolling: true, taskId, mediaType: tracker.mediaType, pollCount: tracker.pollCount });
          emitMediaStatusPollUpdate({ sessionId: tracker.sessionId, toolCallId: tracker.toolCallId, details });
          persistMediaTaskCard(tracker, details);
        }
        rememberMediaTaskOwnership(
          tracker.ownerAccountKey,
          task.taskId,
          task.upstreamTaskId,
        );
        const status = task.status as string;
        if (isMediaTaskHandledByStatusPolling(
          tracker.sessionId,
          tracker.ownerAccountKey,
          taskId,
        )) {
          tasksToRemove.set(taskId, tracker);
          continue;
        }

        if (TERMINAL_MEDIA_TASK_STATUSES.has(status)) {
          if (status !== MediaTaskStatus.Succeeded) {
            console.warn('[MediaGeneration] background media task ended without success:', serializeForLog({
              taskId,
              mediaType: tracker.mediaType,
              model: mediaModelIdForOutput(task.model, tracker.model),
              status,
              error: task.error,
              errorMessage: task.errorMessage,
              elapsedMs: Date.now() - tracker.startedAt,
            }));
            markImageEditFailedForSession(tracker.sessionId, tracker.imageEdit?.id);
          }
          const resultUrls = (task.resultUrls as string[]) || [];
          mediaUsage.observe(taskId, status, resultUrls.length);
          const outputModel = mediaModelIdForOutput(task.model, tracker.model);
          const upstreamModel = typeof task.upstreamModel === 'string' && task.upstreamModel.trim()
            ? task.upstreamModel.trim()
            : undefined;
          const modelSelectionReason = typeof task.modelSelectionReason === 'string' && task.modelSelectionReason.trim()
            ? task.modelSelectionReason.trim()
            : undefined;
          const displayModel = upstreamModel || outputModel;
          const assets = resultUrls.map((url, outputIndex) => ({
            type: tracker.mediaType,
            url,
            outputIndex,
            mimeType: resolveGeneratedMediaAssetMimeType(tracker.mediaType, url),
          }));
          if (tracker.protocolVersion === MediaProtocol.Durable) {
            const saved = status === MediaTaskStatus.Succeeded
              ? await (tracker.mediaType === 'image'
                ? persistGeneratedImages(tracker.sessionId, assets, tracker.imageEdit, taskId)
                : persistGeneratedVideos(tracker.sessionId, assets))
              : null;
            if (!isMediaAccountScopeCurrent(trackerAccountScope, getCurrentMediaAccountScope())) continue;
            tracker.savedAssets = saved?.saved ?? tracker.savedAssets;
            const ready = status !== MediaTaskStatus.Succeeded || (assets.length > 0 && saved?.saved.length === assets.length);
            const details = compactMediaDetails({ ...task, clientStartedAt: tracker.startedAt, taskId, mediaType: tracker.mediaType,
              ...(composesImageEditLocally(tracker.imageEdit?.operation) ? { resultUrls: saved?.saved.map(asset => asset.url) ?? [] } : {}),
              ...(status === MediaTaskStatus.Succeeded ? {
                deliveryStatus: ready ? MediaDeliveryStatus.Saved : MediaDeliveryStatus.Retrying,
                assets: tracker.savedAssets ?? [],
              } : {}),
            });
            persistMediaTaskCard(tracker, details);
            if (tracker.toolCallId) emitMediaStatusPollUpdate({ sessionId: tracker.sessionId, toolCallId: tracker.toolCallId, details });
            if (status === MediaTaskStatus.Succeeded) mediaUsage.save(taskId, saved?.saved.length ?? 0, assets.length);
            if (!ready) {
              tracker.deliveryRetryAt = Date.now() + 60_000;
              getMediaTaskStore().save(tracker);
              continue;
            }
            const content = status === MediaTaskStatus.Succeeded
              ? [...(saved?.saved ?? []).map(asset => formatPersistedImageLink(asset, t('mediaImageSavedToRecovery'))),
                ...formatMediaLayerLines(task.layers, saved?.saved),
                ...(hasLayerDecompositionWarning(task.warnings) ? [t('mediaLayerDecompositionWarning')] : [])].join('\n')
              : String(task.errorMessage || t(status === MediaTaskStatus.Timeout ? 'mediaTaskTimedOut'
                : status === MediaTaskStatus.Cancelled ? 'mediaTaskCancelled' : 'mediaTaskFailed'));
            emitMediaTaskMessage(tracker.sessionId, content, { toolResultDetails: details }, tracker);
            tasksToRemove.set(taskId, tracker);
            refreshMediaTaskTurnUsage(tracker);
            notifyAuthQuotaChanged();
            continue;
          }
          if (status === 'succeeded' && tracker.mediaType === 'image') {
            const persistResult = await persistGeneratedImages(tracker.sessionId, assets, tracker.imageEdit, taskId);
            if (!isMediaAccountScopeCurrent(trackerAccountScope, getCurrentMediaAccountScope())) {
              continue;
            }
            mediaUsage.save(taskId, persistResult?.saved.length ?? 0, assets.length);
            if (persistResult && persistResult.saved.length > 0) {
              const fileLines = persistResult.saved.map(asset => `  - ${formatPersistedImageLink(asset, t('mediaImageSavedToRecovery'))}`);
              emitMediaTaskMessage(
                tracker.sessionId,
                [`Saved generated ${persistResult.saved.length === 1 ? 'image' : 'images'}:\n${fileLines.join('\n')}`,
                  ...(hasLayerDecompositionWarning(task.warnings) ? [t('mediaLayerDecompositionWarning')] : [])].join('\n'),
                {
                  toolResultDetails: {
                    taskId,
                    status: 'succeeded',
                    mediaType: 'image',
                    assets: persistResult.saved,
                    warnings: task.warnings,
                  },
                },
              );
            } else {
              const resultLines = resultUrls.map((_url, index) => `  - Generated image ${index + 1}`);
              emitMediaTaskMessage(tracker.sessionId, [
                'Image generation succeeded.',
                ...(hasLayerDecompositionWarning(task.warnings) ? [t('mediaLayerDecompositionWarning')] : []),
                `Task ID: ${taskId}`,
                `Model: ${displayModel}`,
                ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
                ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
                ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
              ].join('\n'));
            }
          } else if (status === 'succeeded' && tracker.mediaType === 'video') {
            const persistResult = await persistGeneratedVideos(tracker.sessionId, assets);
            if (!isMediaAccountScopeCurrent(trackerAccountScope, getCurrentMediaAccountScope())) {
              continue;
            }
            mediaUsage.save(taskId, persistResult?.saved.length ?? 0, assets.length);
            if (persistResult && persistResult.saved.length > 0) {
              const fileLines = persistResult.saved.map(asset => `  - [${asset.filename}](${pathToFileURL(asset.filePath).toString()})`);
              emitMediaTaskMessage(
                tracker.sessionId,
                [
                  `Saved generated ${persistResult.saved.length === 1 ? 'video' : 'videos'}:`,
                  `Model: ${displayModel}`,
                  ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
                  fileLines.join('\n'),
                ].join('\n'),
                {
                  toolResultDetails: {
                    taskId,
                    status: 'succeeded',
                    mediaType: 'video',
                    model: outputModel,
                    ...(upstreamModel ? { upstreamModel } : {}),
                    ...(modelSelectionReason ? { modelSelectionReason } : {}),
                    assets: persistResult.saved,
                  },
                },
              );
            } else {
              const resultLines = resultUrls.map(url => `  - ${url}`);
              emitMediaTaskMessage(
                tracker.sessionId,
                [
                  'Video generation succeeded.',
                  `Task ID: ${taskId}`,
                  `Model: ${displayModel}`,
                  ...(modelSelectionReason ? [`Selection reason: ${modelSelectionReason}`] : []),
                  ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
                  ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
                ].join('\n'),
                {
                  toolResultDetails: {
                    taskId,
                    status: 'succeeded',
                    mediaType: 'video',
                    assets,
                  },
                },
              );
            }
          } else {
            const resultLines = tracker.mediaType === 'image'
              ? resultUrls.map((_url, index) => `  - Generated image ${index + 1}`)
              : resultUrls.map(url => `  - ${url}`);
            const lines = [
              `${tracker.mediaType === 'video' ? 'Video' : 'Image'} generation ${status}.`,
              `Task ID: ${taskId}`,
              `Model: ${tracker.model}`,
              ...(resultUrls.length > 0 ? [`Results:\n${resultLines.join('\n')}`] : []),
              ...(task.errorMessage ? [`Error: ${task.errorMessage}`] : []),
            ];
            emitMediaTaskMessage(tracker.sessionId, lines.join('\n'));
          }
          if (!shouldRemoveMediaTaskAfterPoll(
            trackerAccountScope,
            getCurrentMediaAccountScope(),
            true,
          )) {
            continue;
          }
          tracker.delivered = true;
          getMediaTaskStore().save(tracker);
          tasksToRemove.set(taskId, tracker);
          refreshMediaTaskTurnUsage(tracker);
          notifyAuthQuotaChanged();
        }
      } catch (error) {
        // Keep retries quiet during transient failures while retaining enough
        // sampled context to diagnose a task that remains stuck for hours.
        if (error instanceof ImageEditResultError) {
          const details: Record<string, unknown> = { taskId, mediaType: tracker.mediaType, model: tracker.model,
            status: MediaTaskStatus.Succeeded, deliveryStatus: MediaDeliveryStatus.Failed, errorMessage: error.message, assets: [] };
          persistMediaTaskCard(tracker, details);
          if (tracker.toolCallId) emitMediaStatusPollUpdate({ sessionId: tracker.sessionId, toolCallId: tracker.toolCallId, details });
          emitMediaTaskMessage(tracker.sessionId, error.message, { toolResultDetails: details }, tracker);
          tasksToRemove.set(taskId, tracker);
          continue;
        }
        if (tracker.pollCount === 1 || tracker.pollCount % 10 === 0) {
          console.warn(
            `[MediaGeneration] pending ${tracker.mediaType} task ${taskId} poll failed; retrying`,
            error,
          );
        }
      }
    }

    for (const [taskId, tracker] of tasksToRemove) {
      if (pendingMediaTasks.get(taskId) === tracker) {
        pendingMediaTasks.delete(taskId);
      }
    }

    if (pendingMediaTasks.size === 0) {
      stopMediaPollTimer();
    }
  };

  const persistMediaTaskCard = (tracker: MediaTaskTracker, rawDetails: Record<string, unknown>) => {
    if (!tracker.toolCallId) return;
    const details = compactMediaDetails(rawDetails);
    const rows = getCoworkStore().findMediaTaskMessages(tracker.sessionId, tracker.toolCallId, tracker.taskId);
    for (const { id, metadata } of rows) {
      getCoworkStore().updateMessage(tracker.sessionId, id, { metadata: { ...metadata, mediaStatusDetails: details,
        toolResultDetails: { ...(metadata.toolResultDetails as Record<string, unknown> ?? {}), ...details } } });
      if (typeof metadata.toolUseId === 'string' && metadata.toolUseId !== tracker.toolCallId) {
        emitMediaStatusPollUpdate({ sessionId: tracker.sessionId, toolCallId: metadata.toolUseId, details });
      }
    }
  };

  const recoverMediaTasks = async () => {
    const scope = getCurrentMediaAccountScope();
    if (!scope) return;
    const serverBaseUrl = getServerApiBaseUrl();
    const { tasks, intents, trackedTaskIds } = getMediaTaskStore().recoverySnapshot(scope.ownerAccountKey, serverBaseUrl);
    for (const tracker of tasks) {
      for (const asset of tracker.savedAssets ?? []) {
        // Check file existence on use, not for every historical file on every tick.
        const cache = tracker.mediaType === 'image' ? persistedGeneratedImageAssetsByUrl : persistedGeneratedVideoAssetsByUrl;
        const key = `${tracker.sessionId}:${mediaSourceKey(asset.originalUrl || asset.url)}`;
        if (!cache.has(key)) cache.set(key, asset);
      }
      if (!tracker.delivered && !pendingMediaTasks.has(tracker.taskId) && getCoworkStore().sessionExists(tracker.sessionId)) {
        registerMediaTaskForPolling({ ...tracker, accountGeneration: scope.accountGeneration });
      }
    }
    // Task records are never removed, so ids seen here stay tracked; misses re-read the store.
    for (const intent of intents) {
      if (!getCoworkStore().sessionExists(intent.sessionId)) continue;
      if (intent.taskId) {
        mediaUsage.accept(intent.toolCallId, { taskId: intent.taskId, protocolVersion: MediaProtocol.Durable });
        const tracked = trackedTaskIds.has(intent.taskId)
          || getMediaTaskStore().tasks().some(task => task.taskId === intent.taskId && task.serverBaseUrl === serverBaseUrl);
        if (!tracked) registerMediaTaskForPolling({
          taskId: intent.taskId, sessionId: intent.sessionId, mediaType: intent.mediaType, model: intent.model,
          imageEdit: intent.imageEdit,
          ownerAccountKey: intent.ownerAccountKey, accountGeneration: scope.accountGeneration,
          startedAt: intent.createdAt, pollCount: 0, timeoutMs: MEDIA_TASK_DEFAULT_TIMEOUT_MS,
          protocolVersion: MediaProtocol.Durable, serverBaseUrl, toolCallId: intent.toolCallId,
        });
        continue;
      }
      if (Date.now() - (intent.lastAttemptAt ?? intent.createdAt) < 30_000
        || Date.now() - intent.createdAt > MEDIA_INTENT_RETRY_WINDOW_MS) continue;
      const requestBody = getMediaTaskStore().intentRequestBody(intent);
      if (requestBody === undefined) {
        // Without the original payload the submission cannot be replayed under the same idempotency key.
        console.warn(`[MediaGeneration] Intent ${intent.key} has no stored request body; it will not be resubmitted.`);
        getMediaTaskStore().saveIntent({ ...intent, rejected: true });
        continue;
      }
      getMediaTaskStore().saveIntent({ ...intent, lastAttemptAt: Date.now() });
      try {
        const response = await fetchWithAuth(`${serverBaseUrl}${MEDIA_V2_TASKS_PATH}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': intent.key },
          body: requestBody, signal: AbortSignal.timeout(30_000),
        });
        const body = await response.json() as { code: number; data?: { taskId?: string | number }; message?: string };
        if (!isMediaAccountScopeCurrent(scope, getCurrentMediaAccountScope())) return;
        if (body.code === 0 && body.data?.taskId != null) {
          getMediaTaskStore().saveIntent({ ...intent, taskId: String(body.data.taskId) });
          mediaUsage.accept(intent.toolCallId, { ...body.data, model: intent.model, protocolVersion: MediaProtocol.Durable });
        }
        else if (response.status < 500) {
          getMediaTaskStore().saveIntent({ ...intent, rejected: true });
          mediaUsage.reject(intent.toolCallId, body.code,
            mediaServerFailureFields(body.code, Boolean(resolveEnterpriseQuotaError(body.code, body.message))));
          emitMediaTaskMessage(intent.sessionId, mediaCreditErrorMessage(body) || body.message || t('mediaGenerationRecoveryFailed'));
        }
      } catch (error) { console.debug('[MediaGeneration] Intent recovery deferred:', error); }
    }
  };
  const emitMediaTaskMessage = (sessionId: string, content: string, rawMetadata?: Record<string, unknown>, tracker?: MediaTaskTracker) => {
    const metadata = compactMessageMetadataMedia(rawMetadata);
    let message: CoworkMessage = {
      id: `media-task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: 'system' as const,
      content,
      timestamp: Date.now(),
      ...(metadata ? { metadata } : {}),
    };
    if (tracker) {
      if (getMediaTaskStore().delivered(tracker)) return;
      message = getCoworkStore().runSessionTransaction(() => {
        const persisted = getCoworkStore().addMessage(sessionId, { type: 'system', content, metadata });
        getMediaTaskStore().save({ ...tracker, delivered: true });
        return persisted;
      });
      tracker.delivered = true;
    }
    try {
      if (!tracker) message = getCoworkStore().addMessage(sessionId, {
        type: 'system',
        content,
        ...(metadata ? { metadata } : {}),
      });
    } catch {
      // Session may have been deleted
    }
    const mediaAttribution = mediaUsage.attribution((metadata?.toolResultDetails as Record<string, unknown> | undefined)?.taskId);
    if (mediaAttribution) getTaskUsageAnalytics().attachDelivery(sessionId, message, mediaAttribution.context, mediaAttribution.mediaJobId);
    BrowserWindow.getAllWindows().forEach(win => {
      if (!win.isDestroyed()) {
        win.webContents.send('cowork:stream:message', { sessionId, message });
      }
    });
  };

  const mediaDownloads = new MediaDownloadCoordinator<PersistGeneratedImageAssetsResult | null>();
  const imageEditing = new ImageEditingService({
    directory: path.join(app.getPath('userData'), 'image-editing'),
    captureFile: captureLibraryFileAccess,
    captureSession: sessionId => {
      const current = captureCoworkPermissionAccount();
      const check = () => {
        if (!current() || !canViewCoworkSession(sessionId)) throw new Error(t('authAccountChanged'));
      };
      check();
      return check;
    },
    getMessage: (sessionId, messageId) => getCoworkStore().getMessage(sessionId, messageId),
    saveMessageMetadata: (sessionId, messageId, metadata) => {
      getCoworkStore().updateMessage(sessionId, messageId, { metadata });
    },
    getCwd: sessionId => canViewCoworkSession(sessionId) ? getCoworkStore().getSession(sessionId, 0)?.cwd : undefined,
    get: key => getStore().get(key), set: (key, value) => getStore().set(key, value),
    changed: version => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ImageEditingIpc.Changed, version);
      for (const editor of rightSidebarSlots?.getImageEditors(version.sessionId) ?? []) {
        editor.send(ImageEditingIpc.Changed, version);
      }
    },
    publish: version => emitMediaTaskMessage(version.sessionId, `[${version.title}](${pathToFileURL(version.filePath)})`, {
      toolResultDetails: { assets: [{ type: 'image', filePath: version.filePath, localPath: version.filePath, filename: version.title }] },
    }),
  });
  registerImageEditingHandlers(() => mainWindow, imageEditing, sessionId => rightSidebarSlots?.getImageEditors(sessionId) ?? []);
  const persistGeneratedImages = (sessionId: string, assets: RemoteGeneratedMediaAsset[], edit?: ImageEditRequest, taskId = '') => mediaDownloads.run(
    `${sessionId}:image:${edit?.id ?? ''}:${taskId}:${JSON.stringify(assets.map(asset => mediaSourceKey(asset.url)))}`, async () => {
      const result = await persistGeneratedImagesImpl(sessionId, assets, edit);
      if (result && edit) result.saved = await imageEditing.finalize(edit, taskId, result.saved);
      return result;
    },
  );
  const persistGeneratedVideos = (sessionId: string, assets: RemoteGeneratedMediaAsset[]) => mediaDownloads.run(
    `${sessionId}:video:${JSON.stringify(assets.map(asset => mediaSourceKey(asset.url)))}`, () => persistGeneratedVideosImpl(sessionId, assets),
  );
  const persistGeneratedImagesImpl = async (
    sessionId: string,
    assets: RemoteGeneratedMediaAsset[],
    edit?: ImageEditRequest,
  ): Promise<PersistGeneratedImageAssetsResult | null> => {
    const imageAssets = assets.filter(asset => asset.type === 'image' && asset.url.trim());
    if (imageAssets.length === 0) return null;

    const sessionForAssets = getCoworkStore().getSession(sessionId);
    const cwd = sessionForAssets?.cwd?.trim();
    if (!cwd) {
      console.warn('[MediaGeneration] skipped image persistence because the session working directory was missing.');
      return null;
    }

    const cachedAssets: PersistedGeneratedImageAsset[] = [];
    const pendingAssets = imageAssets.filter(asset => {
      const key = `${sessionId}:${mediaSourceKey(asset.url)}`;
      const cached = persistedGeneratedImageAssetsByUrl.get(key);
      if (cached && fs.existsSync(cached.filePath)) {
        cachedAssets.push(cached);
        return false;
      }
      return true;
    });
    if (pendingAssets.length === 0) {
      return cachedAssets.length > 0 ? { saved: cachedAssets, failed: [] } : null;
    }

    try {
      const result = await persistGeneratedImageAssets({
        cwd: edit && composesImageEditLocally(edit.operation) ? await imageEditing.downloadDirectory(edit) : cwd,
        recoveryDirectory: edit ? undefined : path.join(app.getPath('userData'), 'generated-images', sessionId),
        assets: pendingAssets,
        fetchAsset: url => session.defaultSession.fetch(url, { signal: AbortSignal.timeout(120_000) }),
      });
      for (const saved of result.saved) {
        persistedGeneratedImageAssetsByUrl.set(`${sessionId}:${mediaSourceKey(saved.originalUrl || saved.url)}`, saved);
        if (saved.savedToRecoveryDirectory) {
          console.warn('[MediaGeneration] saved image to recovery directory:', serializeForLog({ sessionId, reason: saved.recoveryReason, filePath: saved.filePath }));
        }
      }
      for (const failed of result.failed) {
        console.warn('[MediaGeneration] failed to persist generated image:', serializeForLog({ sessionId, error: failed.error }));
      }
      return {
        saved: [...cachedAssets, ...result.saved],
        failed: result.failed,
      };
    } catch (error) {
      console.warn('[MediaGeneration] failed to persist generated image assets:', error);
      return cachedAssets.length > 0 ? { saved: cachedAssets, failed: [] } : null;
    }
  };

  const persistGeneratedVideosImpl = async (
    sessionId: string,
    assets: RemoteGeneratedMediaAsset[],
  ): Promise<PersistGeneratedImageAssetsResult | null> => {
    const videoAssets = assets.filter(asset => asset.type === 'video' && asset.url.trim());
    if (videoAssets.length === 0) return null;

    const sessionForAssets = getCoworkStore().getSession(sessionId);
    const cwd = sessionForAssets?.cwd?.trim();
    if (!cwd) {
      console.warn('[MediaGeneration] skipped video persistence because the session working directory was missing.');
      return null;
    }

    const cachedAssets: PersistedGeneratedImageAsset[] = [];
    const pendingAssets = videoAssets.filter(asset => {
      const key = `${sessionId}:${mediaSourceKey(asset.url)}`;
      const cached = persistedGeneratedVideoAssetsByUrl.get(key);
      if (cached && fs.existsSync(cached.filePath)) {
        cachedAssets.push(cached);
        return false;
      }
      return true;
    });
    if (pendingAssets.length === 0) {
      return cachedAssets.length > 0 ? { saved: cachedAssets, failed: [] } : null;
    }

    try {
      const result = await persistGeneratedVideoAssets({
        cwd,
        assets: pendingAssets,
        fetchAsset: url => session.defaultSession.fetch(url, { signal: AbortSignal.timeout(120_000) }),
      });
      for (const saved of result.saved) {
        persistedGeneratedVideoAssetsByUrl.set(`${sessionId}:${mediaSourceKey(saved.originalUrl || saved.url)}`, saved);
      }
      for (const failed of result.failed) {
        console.warn('[MediaGeneration] failed to persist generated video:', serializeForLog({ sessionId, error: failed.error }));
      }
      return {
        saved: [...cachedAssets, ...result.saved],
        failed: result.failed,
      };
    } catch (error) {
      console.warn('[MediaGeneration] failed to persist generated video assets:', error);
      return cachedAssets.length > 0 ? { saved: cachedAssets, failed: [] } : null;
    }
  };

  const MEDIA_ENTITLEMENT_SYNC_REASON = 'media-entitlement-changed';

  const getAuthQuotaGateState = () => ({
    subscriptionStatus: cachedSubscriptionStatus,
    mediaGenerationEntitled: cachedMediaGenerationEntitled,
  });

  const hasAuthQuotaGateStateChanged = (previous: ReturnType<typeof getAuthQuotaGateState>) => (
    cachedSubscriptionStatus !== previous.subscriptionStatus
    || cachedMediaGenerationEntitled !== previous.mediaGenerationEntitled
  );

  const syncOpenClawConfigIfAuthQuotaGateChanged = (previous: ReturnType<typeof getAuthQuotaGateState>) => {
    if (hasAuthQuotaGateStateChanged(previous)) {
      // The auth quota gate is enforced in the main process. Let config sync
      // decide whether its rendered changes require a restart instead of
      // forcing one before the post-login server-model metadata sync.
      syncAccountConfig(MEDIA_ENTITLEMENT_SYNC_REASON).catch((error) => {
        console.warn('[Auth] failed to sync OpenClaw config after quota gate changed:', error);
      });
      return true;
    }
    return false;
  };

  const resetAuthQuotaGateState = () => {
    const defaultGateState = createDefaultAuthQuotaGateState();
    cachedSubscriptionStatus = defaultGateState.subscriptionStatus;
    cachedMediaGenerationEntitled = defaultGateState.mediaGenerationEntitled;
  };

  const clearLocalAuthSession = (options: {
    reason: AuthSessionChangeReason;
    notifyRenderer: boolean;
  }): void => {
    const previousAccountScope = getCurrentMediaAccountScope();
    const previousQuotaGateState = getAuthQuotaGateState();
    authExchangeIntentSequence += 1;
    activeAuthExchangeIntent = null;
    authAccountGeneration += 1;
    skillManager?.team?.reset();
    teamMcp?.reset();
    mediaSelectionBySession.clear();
    mediaTurnAccountScopeBySession.clear();
    clearAllSessionMediaReferences();
    if (previousAccountScope) {
      clearMediaPollingStateForOwner(previousAccountScope.ownerAccountKey);
    }
    if (pendingMediaTasks.size === 0) {
      stopMediaPollTimer();
    }
    clearAuthTokens();
    clearAuthUser();
    clearStartupAuthCache(getStore());
    clearEnterpriseAccountContext(getStore());
    clearServerModelMetadata();
    resetAuthQuotaGateState();
    lastAuthGateSessionChangeReason = options.reason;

    const blockedAfterClear = isAuthGateBlocked();
    if (blockedAfterClear) {
      emitAuthAccessStateChanged();
      void authGateLifecycle?.syncState(options.reason);
    } else {
      const quotaGateSyncScheduled = syncOpenClawConfigIfAuthQuotaGateChanged(previousQuotaGateState);
      if (!quotaGateSyncScheduled) {
        const syncReason = options.reason === AuthSessionChangeReason.EnterpriseMembershipRevoked
          ? 'enterprise-membership-revoked-server-models-cleared'
          : options.reason === AuthSessionChangeReason.RefreshRejected
            ? 'auth-session-expired-server-models-cleared'
            : 'auth-logout-server-models-cleared';
        syncAccountConfig(syncReason).catch(error => {
          console.warn('[Auth] failed to sync OpenClaw config after auth cleanup:', error);
        });
      }
    }

    if (options.notifyRenderer) {
      const isUserLogout = options.reason === AuthSessionChangeReason.UserLogout;
      emitAuthSessionChanged({
        status: isUserLogout ? AuthSessionStatus.Unauthenticated : AuthSessionStatus.Expired,
        reason: options.reason,
      });
      if (!isUserLogout) {
        emitAuthLifecycleEvent({
          eventType: AuthLifecycleEventType.TerminalExpired,
          outcome: AuthSessionStatus.Expired,
          reason: options.reason,
        });
      }
    }
  };

  /**
   * Normalize quota data from various server response formats into a unified shape.
   */
  const normalizeQuota = (raw: Record<string, unknown>) => {
    const quota = normalizeAuthQuota(raw, {
      freePlanName: t('authPlanFree'),
      standardPlanName: t('authPlanStandard'),
      fallbackSubscriptionStatus: cachedSubscriptionStatus,
    });
    const quotaGateState = authQuotaGateStateFromQuota(quota);
    cachedSubscriptionStatus = quotaGateState.subscriptionStatus;
    cachedMediaGenerationEntitled = quotaGateState.mediaGenerationEntitled;
    return quota;
  };

  ipcMain.handle(AuthIpcChannel.Login, async (_event, { loginUrl }: { loginUrl?: string } = {}) => {
    const generation = authLoginAttempt.begin();
    authCallbackRouter.clearPending();
    await Promise.all([stopAuthLocalCallback(), authLoginAttempt.waitForExchange()]);
    const isCurrent = () => authLoginAttempt.isCurrent(generation);
    if (!isCurrent()) return { success: false, reason: AuthLoginFailureReason.Cancelled };
    return openBrowserLogin({
      baseUrl: loginUrl || `${getServerApiBaseUrl()}/login`,
      openExternal: url => shell.openExternal(url),
      isCurrent,
      startLocalCallback: () => startAuthLocalCallback({
        onCode: code => {
          if (!isCurrent()) return;
          authCallbackRouter.handleAuthCode(code);
          focusMainWindow('local auth callback');
        },
      }),
    });
  });

  ipcMain.handle(AuthIpcChannel.CancelLogin, async () => {
    authLoginAttempt.cancel();
    authCallbackRouter.clearPending();
    await Promise.all([stopAuthLocalCallback(), authLoginAttempt.waitForExchange()]);
    return { success: true };
  });

  registerFeedbackIpc({
    ipcMain,
    getMainWindow: () => mainWindow,
    hasAuthTokens: () => getAuthTokens() !== null,
    getServerBaseUrl: getServerApiBaseUrl,
    getClientVersion: () => app.getVersion(),
    fetchWithAuth,
    getLogEntries: () => getLogExportEntries(),
  });

  registerActivityIpcHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    getServerBaseUrl: getServerApiBaseUrl,
    getClientVersion: () => app.getVersion(),
    platform: process.platform,
    hasAuthTokens: () => getAuthTokens() !== null,
    fetchPublic: (url, options) => net.fetch(url, options),
    fetchWithAuth,
  });

  registerAccountMenuMoreHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    getServerBaseUrl: getServerApiBaseUrl,
    fetchPublic: (url, options) => net.fetch(url, options),
  });

  registerAuthGateHandlers({
    ipcMain,
    getAuthAccessState,
  });

  registerSubscriptionTrialIpcHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    getServerBaseUrl: getServerApiBaseUrl,
    getClientVersion: () => app.getVersion(),
    platform: process.platform,
    hasAuthTokens: () => getAuthTokens() !== null,
    fetchPublic: (url, options) => net.fetch(url, options),
    fetchWithAuth,
  });

  const activateLowCreditPurchaseOffer = async (signal?: AbortSignal): Promise<Record<string, unknown> | null> => {
    if (cachedSubscriptionStatus === AuthSubscriptionStatus.Enterprise
      || readAccountMode(getAuthUser()) === EnterpriseAccountMode.Enterprise) return null;
    try {
      const response = await fetchWithAuth(`${getServerApiBaseUrl()}/api/purchase-offers/low-credit/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
      });
      if (!response.ok) return null;
      const body = (await response.json()) as {
        code: number;
        data?: Record<string, unknown>;
      };
      if (body.code !== 0 || !body.data) return null;
      return { ...body.data, receivedAtEpochMs: Date.now() };
    } catch (error) {
      if (signal?.aborted || (error instanceof AuthSessionRequestError
        && error.failureKind === AuthRefreshFailureKind.ContextChanged)) return null;
      console.warn('[Auth] low-credit purchase offer activation failed:', error);
      return null;
    }
  };

  ipcMain.handle(AuthIpcChannel.Exchange, (_event, { code, switchTarget }: { code: string; switchTarget?: AccountSwitchRequest }) => authLoginAttempt.runExchange(async (loginAttempt) => {
    const startingTokens = getAuthTokens();
    const startingScopePending = getStore().get<boolean>(remoteScopePendingKey) === true;
    const startingUser = getAuthUser();
    const startingEnterpriseContext = getPersistedEnterpriseAccountContext(getStore(), getServerApiBaseUrl());
    const startingQuotaGateState = getAuthQuotaGateState();
    const startingServerModels = getAllServerModelMetadata();
    const exchangeIntent: AuthExchangeIntentSnapshot = {
      intentId: ++authExchangeIntentSequence,
      accountGeneration: authAccountGeneration,
      accessToken: startingTokens?.accessToken ?? null,
      refreshToken: startingTokens?.refreshToken ?? null,
    };
    activeAuthExchangeIntent = exchangeIntent;
    const isExchangeIntentCurrent = (): boolean => isAuthExchangeIntentCurrent(
      exchangeIntent,
      activeAuthExchangeIntent?.intentId ?? null,
      authAccountGeneration,
      getAuthTokens(),
    );
    let committedExchangeGeneration: number | null = null;

    try {
      const serverBaseUrl = getServerApiBaseUrl();
      const exchangeUrl = `${serverBaseUrl}/api/auth/exchange`;
      console.log(`[Auth] requesting auth exchange at ${exchangeUrl}`);
      const resp = await net.fetch(exchangeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(withKeyfromBody({ authCode: code })),
        signal: AbortSignal.any([loginAttempt.signal, AbortSignal.timeout(30_000)]),
      });
      if (!resp.ok) {
        return { success: false, error: `Exchange failed: ${resp.status}` };
      }
      const body = (await readAccountResponse(resp)) as {
        code: number;
        message?: string;
        data: {
          accessToken: string;
          refreshToken: string;
          user: Record<string, unknown>;
          quota: Record<string, unknown>;
        };
      } | null;
      if (body?.code !== 0 || !body.data) {
        return { success: false, error: body?.message || 'Exchange failed' };
      }
      if (!isExchangeIntentCurrent() || !loginAttempt.isCurrent()) {
        return { success: false, error: t('authAccountChanged') };
      }

      if (switchTarget && (hasActiveGatewayWorkloads() || dshBootstrap?.runtimeAdapter.desktopRestartTargets().length
        || !matchesSwitchTarget(switchTarget, startingUser, body.data))) {
        console.warn('[EnterpriseAccount] Switch refused before replacing the active session');
        return { success: false, error: t('authAccountChanged') };
      }
      const previousAccountScope = getCurrentMediaAccountScope();
      activeAuthExchangeIntent = null;
      authAccountGeneration += 1;
      skillManager?.team?.reset();
      teamMcp?.reset();
      messageSpeechController?.stop();
      desktopCompanionManager?.resetLanguageTools();
      const exchangeAccountGeneration = authAccountGeneration;
      clearServerModelMetadata();
      // A login exchange can switch accounts without an explicit logout.
      // Reset entitlement fallbacks before normalizing the new account so a
      // partial quota payload cannot inherit the previous account's plan.
      resetAuthQuotaGateState();
      const exchanged = body.data;
      getStore().transactionWithChanges(() => {
        getStore().set(remoteScopePendingKey, true);
        clearEnterpriseAccountContext(getStore());
        // Personal and team identities share a user ID. Never merge their quotas or model lists.
        if (switchTarget) clearStartupAuthCache(getStore());
        saveAuthTokens(exchanged.accessToken, exchanged.refreshToken);
        getStore().set(LogReporterStoreKey.AuthUser, exchanged.user);
      });
      committedExchangeGeneration = exchangeAccountGeneration;
      const enterpriseContext = await syncEnterpriseAccountContextFromPayload(body.data);
      if (!loginAttempt.isCurrent()) throw new Error('Login was cancelled or replaced');
      const requiresEnterpriseContext = (
        readAccountMode(body.data) === EnterpriseAccountMode.Enterprise
        || body.data.quota.subscriptionStatus === AuthSubscriptionStatus.Enterprise
      );
      if (requiresEnterpriseContext && !enterpriseContext) {
        throw new Error('Enterprise account context was unavailable after token exchange');
      }
      if (
        authAccountGeneration !== exchangeAccountGeneration
        || authExchangeIntentSequence !== exchangeIntent.intentId
      ) {
        return { success: false, error: t('authAccountChanged') };
      }
      mediaSelectionBySession.clear();
      mediaTurnAccountScopeBySession.clear();
      clearAllSessionMediaReferences();
      getStore().delete(remoteScopePendingKey);
      if (previousAccountScope) {
        clearMediaPollingStateForOwner(previousAccountScope.ownerAccountKey);
      }
      if (pendingMediaTasks.size === 0) {
        stopMediaPollTimer();
      }
      console.log(
        `[Auth] exchange completed; enterpriseContext=${enterpriseContext ? 'present' : 'absent'}`,
      );
      const quota = normalizeQuota(body.data.quota);
      const purchaseOffer = await activateLowCreditPurchaseOffer(loginAttempt.signal);
      if (!loginAttempt.isCurrent()) throw new Error('Login was cancelled or replaced');
      if (
        authAccountGeneration !== exchangeAccountGeneration
        || authExchangeIntentSequence !== exchangeIntent.intentId
      ) {
        return { success: false, error: t('authAccountChanged') };
      }
      if (switchTarget) {
        saveStartupAuthCachePatch(getStore(), extractAuthCacheUserId(exchanged.user), {
          ...getAuthQuotaGateState(),
          quota: quota as unknown as Record<string, unknown>,
        });
      }
      // No quota-gate config sync here even when the entitlement changed: the
      // server model metadata was just cleared, so a sync now renders a config
      // without the plan catalog or the model-compat plugin and restarts the
      // gateway, and the renderer's post-login model load then restarts it
      // again to restore them. That load syncs once and reads the new gate.
      // The initiating renderer applies the exchange result; other windows
      // must refresh their own auth stores without consuming the OAuth code.
      lastAuthGateSessionChangeReason = null;
      emitAuthAccessStateChanged();
      void authGateLifecycle?.syncState('user-login');
      emitAuthSessionChanged({
        status: AuthSessionStatus.Authenticated,
        reason: AuthSessionChangeReason.UserLogin,
      }, _event.sender.id);
      desktopCompanionManager?.handleLoginSucceeded();
      return {
        success: true,
        user: body.data.user,
        quota,
        purchaseOffer,
        enterpriseContext,
      };
    } catch (error) {
      if (
        committedExchangeGeneration !== null
        && authAccountGeneration === committedExchangeGeneration
        && authExchangeIntentSequence === exchangeIntent.intentId
      ) {
        authAccountGeneration += 1;
        skillManager?.team?.reset();
        teamMcp?.reset();
        getStore().transactionWithChanges(() => {
          if (switchTarget) clearStartupAuthCache(getStore());
          if (startingTokens) {
            saveAuthTokens(startingTokens.accessToken, startingTokens.refreshToken);
          } else {
            clearAuthTokens();
          }
          if (startingUser) {
            getStore().set(LogReporterStoreKey.AuthUser, startingUser);
          } else {
            getStore().delete(LogReporterStoreKey.AuthUser);
          }
          if (startingEnterpriseContext) {
            persistEnterpriseAccountContext(getStore(), startingEnterpriseContext, getServerApiBaseUrl());
          } else {
            clearEnterpriseAccountContext(getStore());
          }
          if (startingScopePending) getStore().set(remoteScopePendingKey, true);
          else getStore().delete(remoteScopePendingKey);
        });
        updateServerModelMetadata(startingServerModels);
        cachedSubscriptionStatus = startingQuotaGateState.subscriptionStatus;
        cachedMediaGenerationEntitled = startingQuotaGateState.mediaGenerationEntitled;
        syncAccountConfig('auth-exchange-rollback').catch(syncError => {
          console.warn('[Auth] failed to sync OpenClaw config after exchange rollback:', syncError);
        });
        console.warn('[Auth] rolled back local credentials after an incomplete exchange');
      }
      if (loginAttempt.isCurrent()) console.error('[Auth] exchange failed:', error);
      else console.debug('[Auth] cancelled or replaced login exchange settled');
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Exchange failed',
      };
    } finally {
      if (activeAuthExchangeIntent?.intentId === exchangeIntent.intentId) {
        activeAuthExchangeIntent = null;
      }
    }
  }, { directSwitch: switchTarget?.browser === false }));

  ipcMain.handle(AuthIpcChannel.GetCachedSnapshot, () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) {
        return {
          success: true,
          hasCredentials: false,
        };
      }
      const cachedUser = getAuthUser();
      const userId = extractAuthCacheUserId(cachedUser);
      const persisted = readStartupAuthCache(getStore(), userId);
      const cachedEnterpriseContext = getPersistedEnterpriseAccountContext(getStore(), getServerApiBaseUrl());
      return {
        success: true,
        hasCredentials: true,
        cachedUser,
        cachedQuota: persisted?.quota ?? null,
        cachedModels: persisted?.serverModels ?? null,
        cachedEnterpriseContext,
      };
    } catch (error) {
      console.warn('[Auth] failed to read cached startup snapshot:', error);
      return {
        success: false,
        hasCredentials: Boolean(getAuthTokens()),
      };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetUser, async () => {
    const createUnavailableResponse = () => {
      const hasCredentials = Boolean(getAuthTokens());
      return {
        success: false,
        status: hasCredentials
          ? AuthSessionStatus.TemporarilyUnavailable
          : AuthSessionStatus.Unauthenticated,
        hasCredentials,
        cachedUser: hasCredentials ? getAuthUser() : null,
      };
    };

    try {
      const tokens = getAuthTokens();
      if (!tokens) {
        return {
          success: false,
          status: AuthSessionStatus.Unauthenticated,
          hasCredentials: false,
        };
      }
      const requestAccountGeneration = authAccountGeneration;
      const requestAccountScope = getCurrentMediaAccountScope();
      const serverBaseUrl = getServerApiBaseUrl();
      // Fetch profile and quota in parallel to halve auth refresh latency.
      const [profileResp, quotaResp] = await Promise.all([
        fetchWithAuth(`${serverBaseUrl}/api/user/profile`),
        fetchWithAuth(`${serverBaseUrl}/api/user/quota`).catch((): Response | null => null),
      ]);
      if (isQuitting || authAccountGeneration !== requestAccountGeneration) {
        return createUnavailableResponse();
      }
      if (!profileResp.ok) {
        return {
          success: false,
          status: AuthSessionStatus.TemporarilyUnavailable,
          hasCredentials: true,
          cachedUser: getAuthUser(),
        };
      }
      const profileResponseAuthState = captureAuthStateSnapshot();
      const profileBody = (await profileResp.json()) as {
        code: number;
        data: Record<string, unknown>;
      };
      if (!isCurrentAuthStateSnapshot(profileResponseAuthState)) {
        return createUnavailableResponse();
      }
      if (handleEnterpriseAccountContextMismatch(profileBody.code, requestAccountScope)) {
        return createUnavailableResponse();
      }
      if (profileBody.code !== 0 || !profileBody.data) {
        return {
          success: false,
          status: AuthSessionStatus.TemporarilyUnavailable,
          hasCredentials: true,
          cachedUser: getAuthUser(),
        };
      }
      saveAuthUser(profileBody.data);
      let quota = null;
      if (quotaResp?.ok) {
        const quotaResponseAuthState = captureAuthStateSnapshot();
        const quotaBody = (await quotaResp.json()) as {
          code: number;
          data: Record<string, unknown>;
        };
        if (!isCurrentAuthStateSnapshot(quotaResponseAuthState)) {
          return createUnavailableResponse();
        }
        if (handleEnterpriseAccountContextMismatch(quotaBody.code, requestAccountScope)) {
          return createUnavailableResponse();
        }
        if (quotaBody.code === 0 && quotaBody.data) {
          const previousQuotaGateState = getAuthQuotaGateState();
          quota = normalizeQuota(quotaBody.data);
          const nextQuotaGateState = getAuthQuotaGateState();
          saveStartupAuthCachePatch(getStore(), extractAuthCacheUserId(profileBody.data), {
            quota: quota as unknown as Record<string, unknown>,
            subscriptionStatus: nextQuotaGateState.subscriptionStatus,
            mediaGenerationEntitled: nextQuotaGateState.mediaGenerationEntitled,
          });
          syncOpenClawConfigIfAuthQuotaGateChanged(previousQuotaGateState);
        }
      }
      if (authAccountGeneration !== requestAccountGeneration) {
        return createUnavailableResponse();
      }
      const enterpriseContext = await syncEnterpriseAccountContextFromPayload(profileBody.data);
      if (authAccountGeneration !== requestAccountGeneration) {
        return createUnavailableResponse();
      }
      const requiresEnterpriseContext = (
        readAccountMode(profileBody.data) === EnterpriseAccountMode.Enterprise
        || quota?.subscriptionStatus === AuthSubscriptionStatus.Enterprise
      );
      if (requiresEnterpriseContext && !enterpriseContext) {
        console.warn('[Auth] enterprise account context was unavailable during profile refresh');
        return createUnavailableResponse();
      }
      console.log(
        `[Auth] profile refresh completed; quota=${quota ? 'present' : 'absent'}; `
        + `enterpriseContext=${enterpriseContext ? 'present' : 'absent'}`,
      );
      const purchaseOffer = await activateLowCreditPurchaseOffer();
      if (isQuitting) return createUnavailableResponse();
      if (getStore().get<boolean>(remoteScopePendingKey)
        && (enterpriseContext || readAccountMode(profileBody.data) !== EnterpriseAccountMode.Enterprise)) getStore().delete(remoteScopePendingKey);
      return {
        success: true,
        status: AuthSessionStatus.Authenticated,
        user: profileBody.data,
        quota,
        purchaseOffer,
        enterpriseContext,
      };
    } catch (error) {
      if (isQuitting) return createUnavailableResponse();
      const status = resolveAuthSessionStatusFromError(error);
      if (status === AuthSessionStatus.TemporarilyUnavailable) {
        console.warn('[Auth] getUser temporarily unavailable:', error);
      }
      return {
        success: false,
        status,
        hasCredentials: status !== AuthSessionStatus.Unauthenticated && Boolean(getAuthTokens()),
        cachedUser: status === AuthSessionStatus.TemporarilyUnavailable
          ? getAuthUser()
          : null,
      };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetQuota, async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) return { success: false };
      const requestAccountGeneration = authAccountGeneration;
      const requestAccountScope = getCurrentMediaAccountScope();
      const serverBaseUrl = getServerApiBaseUrl();
      const resp = await fetchWithAuth(`${serverBaseUrl}/api/user/quota`);
      if (authAccountGeneration !== requestAccountGeneration) return { success: false };
      if (!resp.ok) return { success: false };
      const responseAuthState = captureAuthStateSnapshot();
      const body = (await resp.json()) as { code: number; data: Record<string, unknown> };
      if (!isCurrentAuthStateSnapshot(responseAuthState)) return { success: false };
      if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
        return { success: false };
      }
      if (body.code !== 0 || !body.data) return { success: false };
      const previousQuotaGateState = getAuthQuotaGateState();
      const quota = normalizeQuota(body.data);
      syncOpenClawConfigIfAuthQuotaGateChanged(previousQuotaGateState);
      const enterpriseContextResult = await refreshEnterpriseAccountContext();
      if (authAccountGeneration !== requestAccountGeneration) return { success: false };
      const purchaseOffer = await activateLowCreditPurchaseOffer();
      if (authAccountGeneration !== requestAccountGeneration) return { success: false };
      return {
        success: true,
        quota,
        purchaseOffer,
        enterpriseContext: enterpriseContextResult.context,
      };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetProfileSummary, async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) return { success: false };
      const requestAccountGeneration = authAccountGeneration;
      const requestAccountScope = getCurrentMediaAccountScope();
      if (requestAccountScope === null) return { success: false };
      const serverBaseUrl = getServerApiBaseUrl();
      const profileSummaryUrl = appendKeyfromQuery(`${serverBaseUrl}/api/user/profile-summary`);
      console.log(`[Auth] requesting profile summary at ${profileSummaryUrl}`);
      const resp = await fetchWithAuth(profileSummaryUrl);
      if (
        authAccountGeneration !== requestAccountGeneration
        || !isMediaAccountScopeCurrent(requestAccountScope, getCurrentMediaAccountScope())
      ) {
        return { success: false };
      }
      if (!resp.ok) return { success: false };
      const responseAuthState = captureAuthStateSnapshot();
      const body = (await resp.json()) as { code: number; data: Record<string, unknown> };
      if (
        !isCurrentAuthStateSnapshot(responseAuthState)
        || !isMediaAccountScopeCurrent(requestAccountScope, getCurrentMediaAccountScope())
      ) {
        return { success: false };
      }
      if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
        return { success: false };
      }
      if (body.code !== 0 || !body.data) return { success: false };
      return { success: true, data: body.data };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle(AuthIpcChannel.ClaimCreditsFinalReward, async (_event, payload: { campaignCode?: string }) => {
    try {
      const campaignCode = payload?.campaignCode?.trim();
      if (!campaignCode) return { success: false, error: 'Missing campaign code' };
      const serverBaseUrl = getServerApiBaseUrl();
      const url = appendKeyfromQuery(`${serverBaseUrl}/api/credits-reset-campaign/free-credits/claim`);
      const resp = await fetchWithAuth(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ campaignCode }),
      });
      const body = (await resp.json()) as {
        code: number;
        message?: string;
        data?: Record<string, unknown>;
      };
      if (!resp.ok || body.code !== 0 || !body.data) {
        return { success: false, error: body.message || `Claim failed (${resp.status})` };
      }
      return { success: true, data: body.data };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Claim failed',
      };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetActiveClientBanner, async () => {
    try {
      const serverBaseUrl = getServerApiBaseUrl();
      const url = appendKeyfromQuery(appendClientBannerVersion(
        `${serverBaseUrl}/api/client-banners/active?placement=desktop_sidebar`,
        app.getVersion(),
      ));
      const resp = await net.fetch(url, { cache: 'no-store' });
      if (!resp.ok) return { success: false };
      const body = (await resp.json()) as { code: number; data: Record<string, unknown> | null };
      if (body.code !== 0) return { success: false };
      return { success: true, data: body.data ?? null };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetActiveClientBanners, async () => {
    try {
      const serverBaseUrl = getServerApiBaseUrl();
      const url = appendKeyfromQuery(appendClientBannerVersion(
        `${serverBaseUrl}/api/client-banners/active-list?placement=desktop_sidebar`,
        app.getVersion(),
      ));
      const resp = await net.fetch(url, { cache: 'no-store' });
      if (!resp.ok) return { success: false };
      const body = (await resp.json()) as { code: number; data: Record<string, unknown>[] | null };
      if (body.code !== 0) return { success: false };
      return { success: true, data: Array.isArray(body.data) ? body.data : [] };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetClientBannerSnapshot, async (_event, placementArg?: unknown) => {
    if (isQuitting) return { success: false };
    const serverBaseUrl = getServerApiBaseUrl();
    const placement = encodeURIComponent(normalizeClientBannerPlacement(placementArg));
    const bannerFetchDeps = {
      hasAuthTokens: () => getAuthTokens() !== null,
      fetchWithAuth,
      fetchPublic: (url: string, init?: RequestInit) => net.fetch(url, init),
    };
    try {
      const snapshotUrl = appendKeyfromQuery(
        appendClientBannerContentTypes(appendClientBannerVersion(
          `${serverBaseUrl}/api/client-banners/snapshot?placement=${placement}`,
          app.getVersion(),
        )),
      );
      const snapshotResponse = await fetchClientBanner(snapshotUrl, { cache: 'no-store' }, bannerFetchDeps);
      if (snapshotResponse.ok) {
        const snapshotBody = (await snapshotResponse.json()) as {
          code: number;
          data?: {
            serverTime?: string;
            nextRefreshAt?: string | null;
            banners?: Record<string, unknown>[];
          };
        };
        if (snapshotBody.code === 0
            && snapshotBody.data
            && typeof snapshotBody.data.serverTime === 'string'
            && Array.isArray(snapshotBody.data.banners)) {
          return {
            success: true,
            data: {
              serverTime: snapshotBody.data.serverTime,
              nextRefreshAt: snapshotBody.data.nextRefreshAt ?? null,
              clientVersion: app.getVersion(),
              banners: snapshotBody.data.banners,
            },
          };
        }
      }
    } catch {
      // Fall through to the legacy list endpoint during mixed-version rollout.
    }

    // Shutdown can cancel the snapshot request. Do not reopen the request
    // path and read attribution or account data after store teardown.
    if (isQuitting) return { success: false };
    try {
      const legacyUrl = appendKeyfromQuery(
        appendClientBannerContentTypes(appendClientBannerVersion(
          `${serverBaseUrl}/api/client-banners/active-list?placement=${placement}`,
          app.getVersion(),
        )),
      );
      const legacyResponse = await fetchClientBanner(legacyUrl, { cache: 'no-store' }, bannerFetchDeps);
      if (!legacyResponse.ok) return { success: false };
      const legacyBody = (await legacyResponse.json()) as {
        code: number;
        data: Record<string, unknown>[] | null;
      };
      if (legacyBody.code !== 0) return { success: false };
      return {
        success: true,
        data: {
          serverTime: new Date().toISOString(),
          nextRefreshAt: null,
          clientVersion: app.getVersion(),
          banners: Array.isArray(legacyBody.data) ? legacyBody.data : [],
        },
      };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle(AuthIpcChannel.Logout, async () => {
    const tokens = getAuthTokens();
    const enterpriseHeaders = getEnterpriseAccountHeaders();
    const logoutBody = JSON.stringify(withKeyfromBody({}));
    clearLocalAuthSession({
      reason: AuthSessionChangeReason.UserLogout,
      notifyRenderer: true,
    });
    console.log('[Auth] cleared local login state and scheduled server model config refresh');

    if (tokens) {
      try {
        const serverBaseUrl = getServerApiBaseUrl();
        const logoutUrl = `${serverBaseUrl}/api/auth/logout`;
        console.log(`[Auth] requesting logout at ${logoutUrl}`);
        await net.fetch(logoutUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokens.accessToken}`,
            'Content-Type': 'application/json',
            ...enterpriseHeaders,
          },
          body: logoutBody,
        });
      } catch (error) {
        console.warn('[Auth] remote logout failed after local credentials were cleared:', error);
      }
    }
    return { success: true };
  });

  ipcMain.handle(AuthIpcChannel.RefreshToken, async () => {
    try {
      const result = await authSessionManager.refresh(AuthRefreshReason.Manual);
      return result.outcome === AuthRefreshOutcome.Success
        ? { success: true, accessToken: result.accessToken, outcome: result.outcome }
        : { success: false, outcome: result.outcome };
    } catch {
      return { success: false };
    }
  });

  ipcMain.handle(AuthIpcChannel.GetAccessToken, async () => {
    const tokens = getAuthTokens();
    return tokens?.accessToken || null;
  });

  ipcMain.handle(AuthIpcChannel.GetPricingCatalog, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PRICING_CATALOG_REQUEST_TIMEOUT_MS);
    try {
      const serverBaseUrl = getServerApiBaseUrl();
      const url = `${serverBaseUrl}/api/models/pricing-catalog`;
      console.log(`[Auth:getPricingCatalog] requesting public pricing catalog at ${url}`);
      const resp = await net.fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      console.log(`[Auth:getPricingCatalog] server returned HTTP ${resp.status}.`);
      if (!resp.ok) {
        return { success: false, error: `HTTP ${resp.status}` };
      }
      const body = await resp.json() as {
        code: number;
        message?: string;
        data?: {
          textModels?: unknown[];
          imageModels?: unknown[];
          videoModels?: unknown[];
        };
      };
      if (body.code !== 0) {
        console.warn('[Auth:getPricingCatalog] server rejected pricing catalog request:', serializeForLog({
          code: body.code,
          message: body.message,
        }));
        return { success: false, error: body.message || 'Failed to load pricing catalog.' };
      }
      const textModels = Array.isArray(body.data?.textModels) ? body.data.textModels : [];
      const imageModels = Array.isArray(body.data?.imageModels) ? body.data.imageModels : [];
      const videoModels = Array.isArray(body.data?.videoModels) ? body.data.videoModels : [];
      console.log(
        '[Auth:getPricingCatalog] loaded public pricing catalog: '
        + `${textModels.length} text, ${imageModels.length} image, ${videoModels.length} video models.`,
      );
      return { success: true, textModels, imageModels, videoModels };
    } catch (error) {
      console.error('[Auth:getPricingCatalog] pricing catalog request failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    } finally {
      clearTimeout(timeout);
    }
  });

  const getContextWindowOwnerKey = () => {
    const owner = getCurrentMediaAccountScope()?.ownerAccountKey;
    return owner ? modelContextWindowOwnerKey(owner, getServerApiBaseUrl()) : null;
  };
  const modelContextWindows = registerModelContextWindowIpc({
    ipcMain, getStore, getSessions: getCoworkStore, getRuntime: getCoworkEngineRouter,
    assertSessionAccess: sessionId => getCoworkStore().remote.assertActor(sessionId, currentRemoteExecution()?.owner ?? getCurrentRemoteOwner()),
    patchSession: (sessionId, patch, projection) => remoteSessionCommands!.patchConfiguration(sessionId, patch, projection),
    isAccountCurrent: () => {
      const epoch = getRemoteAccountEpoch();
      return () => epoch === getRemoteAccountEpoch();
    },
    ownerKey: getContextWindowOwnerKey,
    resolveSessionModel: session => {
      const agent = getCoworkStore().getAgent(session.agentId);
      const agentModel = agent && agent.modelSelectionMode !== AgentModelSelectionMode.Inherit
        ? agent.model
        : '';
      return normalizeOpenClawModelRef(session.modelOverride || agentModel || resolveDefaultAgentModelRef());
    },
    ensureModelsReady: () => loadAvailableServerModels({ reason: 'context-window-selection', awaitConfigSync: true }),
    t,
  });
  const modelPresetSelection = registerModelPresetIpc({
    ipcMain, client: modelPresetClient, getStore, getSessions: getCoworkStore,
    contextWindowOwnerKey: getContextWindowOwnerKey,
    getRuntime: getCoworkEngineRouter,
    assertSessionAccess: sessionId => getCoworkStore().remote.assertActor(sessionId, currentRemoteExecution()?.owner ?? getCurrentRemoteOwner()),
    patchSession: (sessionId, patch, projection) => remoteSessionCommands!.patchConfiguration(sessionId, patch, projection),
    ownerAccountKey: () => getCurrentMediaAccountScope()?.ownerAccountKey ?? null,
    ensureModelsReady: () => loadAvailableServerModels({ reason: 'chat-model-preset', awaitConfigSync: true }),
    onSelectionCommitted: sessionId => { remoteSessionCommands!.recordCurrentInputModel(sessionId); },
    isAccountCurrent: () => {
      const generation = authAccountGeneration;
      const scope = getCurrentMediaAccountScope();
      return () => generation === authAccountGeneration
        && isMediaAccountScopeSnapshotCurrent(scope, getCurrentMediaAccountScope());
    },
    t,
  });

  imCommandModelBridge = {
    hasAuth: () => Boolean(getAuthTokens()),
    listPresets: () => modelPresetClient.available(),
    loadServerModels: () => loadAvailableServerModels({ reason: 'im-model-command', awaitConfigSync: false }),
    choosePreset: async (sessionId, presetId, context) => {
      const cowork = getCoworkStore();
      assertImCommandSessionActor(cowork, sessionId, context);
      const result = await modelPresetSelection.choose(sessionId, presetId, false, false);
      assertImCommandSessionActor(cowork, sessionId, context);
      return result;
    },
    patchSessionModel: async (sessionId, rawModel, context) => {
      const cowork = getCoworkStore();
      assertImCommandSessionActor(cowork, sessionId, context);
      const previousSession = cowork.getSession(sessionId);
      const normalizedModel = rawModel.trim() ? normalizeOpenClawModelRef(rawModel.trim()) : '';
      const contextOwner = getContextWindowOwnerKey();
      const targetProvider = normalizedModel && normalizedModel.includes('/')
        ? canonicalizeDshProviderId(normalizedModel.slice(0, normalizedModel.indexOf('/')))
        : '';
      const isPlanTargetModel = targetProvider === OpenClawProviderId.LobsteraiServer;
      const targetModelId = normalizedModel.includes('/')
        ? normalizedModel.slice(normalizedModel.indexOf('/') + 1)
        : '';
      const contextOverride = normalizedModel
        && isPlanTargetModel
        && isManualContextWindowSession(previousSession ?? {})
        ? rememberedContextWindow(
            getStore(),
            contextOwner,
            targetModelId,
            undefined,
            selectableContextWindows(getServerModelMetadata(targetModelId)),
          )
        : null;
      await remoteSessionCommands!.patchConfiguration(
        sessionId,
        {
          model: normalizedModel,
          contextWindow: contextOverride ? userContextWindowSelection(contextOverride) : null,
        },
        {
          modelPresetId: null,
          contextWindowOverride: contextOverride,
          contextWindowOwnerKey: contextOverride ? contextOwner : null,
        },
      );
      assertImCommandSessionActor(cowork, sessionId, context);
      const updated = cowork.getSession(sessionId);
      if (!updated) {
        throw new Error(`Session ${sessionId} not found`);
      }
      return recordSessionModelChange(cowork, previousSession, updated);
    },
  };

  ipcMain.handle(AuthIpcChannel.GetModels, async () => {
    try {
      const tokens = getAuthTokens();
      if (!tokens) {
        console.log('[Auth:getModels] No auth tokens available');
        return { success: false };
      }
      const models = await loadAvailableServerModels({
        reason: 'server-models-updated',
      });
      return { success: true, models };
    } catch (e) {
      console.error('[Auth:getModels] Error:', e);
      return { success: false };
    }
  });

  ipcMain.handle(HtmlShareIpc.CreateFromHtmlFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeCreateFromHtmlFileInput(input);
      const fileLease = captureLibraryFileAccess(options.filePath);
      console.debug(
        `[HtmlShare] received HTML file share request for session ${options.sessionId} and artifact ${options.artifactId}`,
      );
      console.debug(
        `[HtmlShare] HTML file share uses access mode ${options.accessMode ?? 'server-default'} and source file ${options.filePath}`,
      );
      const clientSourceKey = buildHtmlShareClientSourceKey(options.filePath);
      const packaged = await packageHtmlFile(options.filePath, fileLease.assertAllowed);
      archivePath = packaged.archivePath;
      fileLease.assertAllowed();
      console.debug(
        `[HtmlShare] packaged HTML file share with ${packaged.totalFiles} files, ${packaged.totalBytes} bytes, entry ${packaged.entryFile}, and ${packaged.warnings.length} warnings`,
      );
      const result = await uploadHtmlShare(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        {
          archivePath: packaged.archivePath,
          sourceType: HtmlShareSourceType.HtmlFile,
          clientSourceKey,
          sessionId: options.sessionId,
          artifactId: options.artifactId,
          title: options.title,
          entryFile: packaged.entryFile,
          accessMode: options.accessMode,
          sourceSha256: packaged.sourceSha256,
        },
      );
      console.debug(
        `[HtmlShare] HTML file share finished with success ${result.success} and code ${result.code ?? 'none'}`,
      );
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to create share from HTML file:', error);
      return serializeHtmlShareFailure(error, 'Failed to create share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.GetByHtmlFile, async (_event, input: unknown) => {
    try {
      const options = sanitizeGetByHtmlFileInput(input);
      captureLibraryFileAccess(options.filePath);
      const { scopedFetch } = capturePublishingRequest();
      const clientSourceKey = buildHtmlShareClientSourceKey(options.filePath);
      return await getHtmlShareBySource(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        HtmlShareSourceType.HtmlFile,
        clientSourceKey,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to look up share from HTML file:', error);
      return serializeHtmlShareFailure(error, 'Failed to load share');
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateFromHtmlFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeUpdateFromHtmlFileInput(input);
      const fileLease = captureLibraryFileAccess(options.filePath);
      const clientSourceKey = buildHtmlShareClientSourceKey(options.filePath);
      const packaged = await packageHtmlFile(options.filePath, fileLease.assertAllowed);
      archivePath = packaged.archivePath;
      fileLease.assertAllowed();
      const result = await updateHtmlShare(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options.shareId,
        {
          archivePath: packaged.archivePath,
          sourceType: HtmlShareSourceType.HtmlFile,
          clientSourceKey,
          sessionId: options.sessionId,
          artifactId: options.artifactId,
          title: options.title,
          entryFile: packaged.entryFile,
          accessMode: options.accessMode,
          sourceSha256: packaged.sourceSha256,
        },
      );
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to update share from HTML file:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.CreateFromArtifactFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeCreateFromArtifactFileInput(input);
      const fileLease = options.filePath ? captureLibraryFileAccess(options.filePath) : undefined;
      console.debug(
        `[HtmlShare] received ${options.sourceType} share request for session ${options.sessionId} and artifact ${options.artifactId}`,
      );
      const clientSourceKey = buildArtifactShareClientSourceKey(options);
      const packaged = await packageArtifactFile({
        sourceType: options.sourceType,
        fileName: options.fileName,
        filePath: options.filePath,
        content: options.content,
        remoteUrl: options.remoteUrl,
      }, fileLease?.assertAllowed);
      archivePath = packaged.archivePath;
      fileLease?.assertAllowed();
      console.debug(
        `[HtmlShare] packaged ${options.sourceType} share with ${packaged.totalBytes} bytes and entry ${packaged.entryFile}`,
      );
      const result = await uploadHtmlShare(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        {
          archivePath: packaged.archivePath,
          sourceType: options.sourceType,
          clientSourceKey,
          sessionId: options.sessionId,
          artifactId: options.artifactId,
          title: options.title,
          entryFile: packaged.entryFile,
          accessMode: options.accessMode,
          sourceSha256: packaged.sourceSha256,
        },
      );
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to create share from artifact file:', error);
      return serializeHtmlShareFailure(error, 'Failed to create share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.GetByArtifactFile, async (_event, input: unknown) => {
    try {
      const options = sanitizeGetByArtifactFileInput(input);
      if (options.filePath) captureLibraryFileAccess(options.filePath);
      if (options.sessionId && !canViewCoworkSession(options.sessionId)) throw new Error(t('authAccountChanged'));
      const clientSourceKey = buildArtifactShareClientSourceKey(options);
      const { scopedFetch } = capturePublishingRequest();
      return await getHtmlShareBySource(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options.sourceType,
        clientSourceKey,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to look up share from artifact file:', error);
      return serializeHtmlShareFailure(error, 'Failed to load share');
    }
  });

  ipcMain.handle(HtmlShareIpc.CreateFromGeneratedVideo, async (_event, input: unknown) => {
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeCreateFromGeneratedVideoInput(input);
      return await createGeneratedVideoShare(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to create share from generated video:', error);
      return serializeHtmlShareFailure(error, 'Failed to create generated video share');
    }
  });

  ipcMain.handle(HtmlShareIpc.GetGeneratedVideoSource, async (_event, input: unknown) => {
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeGetGeneratedVideoSourceInput(input);
      return await getGeneratedVideoShareSource(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options.taskId,
        options.outputIndex,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to look up generated video share:', error);
      return serializeHtmlShareFailure(error, 'Failed to load generated video share');
    }
  });

  ipcMain.handle(HtmlShareIpc.ResolveLegacyGeneratedVideoSource, async (_event, input: unknown) => {
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeResolveLegacyGeneratedVideoSourceInput(input);
      const resultUrlSha256 = crypto
        .createHash('sha256')
        .update(options.resultUrl, 'utf8')
        .digest('hex');
      return await resolveLegacyGeneratedVideoSource(
        getServerApiBaseUrl(),
        scopedFetch,
        resultUrlSha256,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to resolve legacy generated video source:', error);
      return serializeHtmlShareFailure(error, 'Failed to verify generated video source');
    }
  });

  ipcMain.handle(HtmlShareIpc.GetBySource, async (_event, input: unknown) => {
    try {
      const options = sanitizeGetHtmlShareBySourceInput(input);
      const { scopedFetch } = capturePublishingRequest();
      return await getHtmlShareBySource(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options.sourceType,
        options.clientSourceKey,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to look up share from source:', error);
      return serializeHtmlShareFailure(error, 'Failed to load share');
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateFromArtifactFile, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const { scopedFetch } = capturePublishingRequest();
      const options = sanitizeUpdateFromArtifactFileInput(input);
      const fileLease = options.filePath ? captureLibraryFileAccess(options.filePath) : undefined;
      const clientSourceKey = buildArtifactShareClientSourceKey(options);
      const packaged = await packageArtifactFile({
        sourceType: options.sourceType,
        fileName: options.fileName,
        filePath: options.filePath,
        content: options.content,
        remoteUrl: options.remoteUrl,
      }, fileLease?.assertAllowed);
      archivePath = packaged.archivePath;
      fileLease?.assertAllowed();
      const result = await updateHtmlShare(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options.shareId,
        {
          archivePath: packaged.archivePath,
          sourceType: options.sourceType,
          clientSourceKey,
          sessionId: options.sessionId,
          artifactId: options.artifactId,
          title: options.title,
          entryFile: packaged.entryFile,
          accessMode: options.accessMode,
          sourceSha256: packaged.sourceSha256,
        },
      );
      return { ...result, warnings: packaged.warnings };
    } catch (error) {
      console.error('[HtmlShare] failed to update share from artifact file:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share');
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[HtmlShare] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[HtmlShare] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateStatus, async (_event, input: unknown) => {
    try {
      const options = sanitizeUpdateHtmlShareStatusInput(input);
      return await updateHtmlShareStatus(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        options.shareId,
        options.status,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to update share status:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share status');
    }
  });

  ipcMain.handle(HtmlShareIpc.UpdateAccessMode, async (_event, input: unknown) => {
    try {
      const options = sanitizeUpdateHtmlShareAccessModeInput(input);
      return await updateHtmlShareAccessMode(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        options.shareId,
        options.accessMode,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to update share access mode:', error);
      return serializeHtmlShareFailure(error, 'Failed to update share access mode');
    }
  });

  ipcMain.handle(HtmlShareIpc.Get, async (_event, shareId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(shareId, 'shareId', 64);
      const resp = await fetchWithAuth(
        `${getServerApiBaseUrl()}/api/html-shares/${encodeURIComponent(id)}`,
      );
      const body = (await resp.json().catch((): null => null)) as {
        code?: number;
        message?: string;
        data?: unknown;
      } | null;
      if (!resp.ok || body?.code !== 0) {
        return { success: false, error: body?.message || `Share lookup failed: ${resp.status}` };
      }
      return { success: true, share: body.data };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load share',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.GetQuota, async () => {
    try {
      return await getHtmlShareQuota(getServerApiBaseUrl(), fetchWithAuth);
    } catch (error) {
      console.error('[HtmlShare] failed to load publishing quota:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load share quota',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.GetTrialPolicy, async () => {
    try {
      return await getPublishingTrialPolicy(
        getServerApiBaseUrl(),
        (url, options) => fetch(url, options),
      );
    } catch (error) {
      console.error('[HtmlShare] failed to load publishing trial policy:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load publishing trial policy',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.GetAnalytics, async (_event, input: unknown) => {
    try {
      const options = sanitizeHtmlShareAnalyticsInput(input);
      return await getHtmlShareAnalytics(
        getServerApiBaseUrl(),
        fetchWithAuth,
        options.shareId,
        options,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to load owner analytics:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load share analytics',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.Disable, async (_event, shareId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(shareId, 'shareId', 64);
      return await updateHtmlShareStatus(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        id,
        HtmlShareStatus.Disabled,
      );
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to disable share',
      };
    }
  });

  ipcMain.handle(HtmlShareIpc.DeletePermanently, async (_event, shareId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(shareId, 'shareId', 64);
      return await deleteHtmlSharePermanently(
        getServerApiBaseUrl(),
        fetchWithAuth,
        id,
      );
    } catch (error) {
      console.error('[HtmlShare] failed to permanently delete shared file:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete shared file',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.DetectProjectCandidates, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentDetectProjectCandidatesInput(input);
      const candidates = await detectNodeServiceProjectCandidates(options);
      return {
        success: true,
        candidates,
      };
    } catch (error) {
      console.error('[ShareDeployment] failed to detect project candidates:', error);
      return {
        success: false,
        candidates: [],
        error: error instanceof Error ? error.message : 'Failed to detect project candidates',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.AnalyzeProjectDirectory, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentAnalyzeProjectDirectoryInput(input);
      return await analyzeNodeServiceProjectDirectory(options);
    } catch (error) {
      console.error('[ShareDeployment] failed to analyze project directory:', error);
      return {
        success: false,
        projectDirectory: '',
        packageManager: ShareDeploymentPackageManager.Unknown,
        nodeVersion: '20',
        installCommand: 'npm install',
        buildCommand: '',
        startCommand: '',
        totalFiles: 0,
        totalBytes: 0,
        excludedCount: 0,
        warnings: [],
        blockers: [error instanceof Error ? error.message : 'Failed to analyze project directory'],
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.SelectPersistencePath, async (event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentSelectPersistencePathInput(input);
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      let defaultPath: string | undefined;
      try {
        const stats = await fs.promises.stat(options.projectDirectory);
        if (stats.isDirectory()) {
          defaultPath = options.projectDirectory;
        }
      } catch {
        defaultPath = undefined;
      }
      const dialogOptions = {
        properties: options.kind === ShareDeploymentPersistenceBindingKind.File
          ? ['openFile'] as 'openFile'[]
          : ['openDirectory'] as 'openDirectory'[],
        defaultPath,
      };
      const result = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return {
          success: true,
        };
      }
      const binding = await buildShareDeploymentPersistenceBindingFromPath(
        options.projectDirectory,
        result.filePaths[0],
      );
      return {
        success: true,
        binding,
      };
    } catch (error) {
      console.error('[ShareDeployment] failed to select service data path:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to select service data path',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.CreateNodeDeployment, async (_event, input: unknown) => {
    let archivePath: string | undefined;
    try {
      const { accountScope, scopedFetch } = capturePublishingRequest();
      const options = sanitizeShareDeploymentCreateNodeInput(input);
      if (!canViewCoworkSession(options.sessionId)) throw new Error(t('authAccountChanged'));
      const projectAccess = captureLibraryFileAccess(options.projectDirectory);
      const operationSourceKey = buildNodeDeploymentClientSourceKey({
        sessionId: options.sessionId,
        localServiceUrl: options.localServiceUrl,
        projectDirectory: options.projectDirectory,
      });
      console.debug(
        `[ShareDeployment] received node deployment request for session ${options.sessionId} and artifact ${options.artifactId}`,
      );
      const accountOperationKey = `${accountScope.ownerAccountKey}:${operationSourceKey}`;
      return await shareDeploymentOperationCoordinator.run(accountOperationKey, async () => {
        const packaged = await packageNodeServiceDeployment({
          assertFileAccess: projectAccess.assertAllowed,
          projectDirectory: options.projectDirectory,
          localServiceUrl: options.localServiceUrl,
          installCommand: options.installCommand,
          buildCommand: options.buildCommand,
          startCommand: options.startCommand,
          port: options.port,
          persistence: options.persistence,
        });
        archivePath = packaged.archivePath;
        const analysis = options.persistence
          ? {
              ...packaged.analysis,
              persistence: options.persistence,
            }
          : packaged.analysis;
        const isStaticDeployment = packaged.deploymentKind === ShareDeploymentKind.StaticSite;
        const clientSourceKey = isStaticDeployment
          ? buildStaticDeploymentClientSourceKey({
              sessionId: options.sessionId,
              localServiceUrl: options.localServiceUrl,
              projectDirectory: options.projectDirectory,
            })
          : operationSourceKey;
        const serverBaseUrl = getServerApiBaseUrl();
        const publicBaseUrl = getHtmlSharePublicBaseUrl();
        const result = isStaticDeployment
          ? await uploadStaticDeployment(
              serverBaseUrl,
              publicBaseUrl,
              scopedFetch,
              {
                ...options,
                archivePath: packaged.archivePath,
                sourceSha256: packaged.sourceSha256,
                analysis,
                archiveBytes: packaged.archiveBytes,
                clientSourceKey,
                deploymentKind: ShareDeploymentKind.StaticSite,
                entryFile: packaged.entryFile ?? 'index.html',
                spaFallback: packaged.spaFallback ?? true,
              },
            )
          : await uploadNodeDeployment(
              serverBaseUrl,
              publicBaseUrl,
              scopedFetch,
              {
                ...options,
                archivePath: packaged.archivePath,
                sourceSha256: packaged.sourceSha256,
                analysis,
                archiveBytes: packaged.archiveBytes,
                clientSourceKey,
                deploymentKind: ShareDeploymentKind.NodeService,
              },
            );
        let finalResult = result;
        if (result.success && result.deployment) {
          const accessSync = await reconcileShareDeploymentAccess(
            result.deployment,
            {
              accessMode: options.accessMode ?? HtmlShareAccessMode.Code,
              previousAccessMode: options.previousAccessMode,
              targetShareStatus: options.targetShareStatus ?? HtmlShareStatus.Live,
            },
            {
              updateAccessMode: (shareId, accessMode) => updateHtmlShareAccessMode(
                serverBaseUrl,
                publicBaseUrl,
                scopedFetch,
                shareId,
                accessMode,
              ),
              updateStatus: (shareId, status) => updateHtmlShareStatus(
                serverBaseUrl,
                publicBaseUrl,
                scopedFetch,
                shareId,
                status,
              ),
            },
          );
          finalResult = {
            ...result,
            deployment: accessSync.deployment,
            accessSyncError: formatShareDeploymentAccessSyncError(accessSync.failures),
          };
        }
        console.debug(
          `[ShareDeployment] local service deployment request finished with kind ${packaged.deploymentKind} success ${finalResult.success} and code ${finalResult.code ?? 'none'}`,
        );
        return finalResult;
      });
    } catch (error) {
      console.error('[ShareDeployment] failed to create node deployment:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to create node deployment',
      };
    } finally {
      if (archivePath) {
        const archiveDir = path.dirname(archivePath);
        fs.promises
          .rm(archiveDir, { recursive: true, force: true })
          .then(() => {
            console.debug(`[ShareDeployment] cleaned temporary archive directory ${archiveDir}`);
          })
          .catch((cleanupError): undefined => {
            console.warn('[ShareDeployment] temporary archive cleanup failed:', cleanupError);
            return undefined;
          });
      }
    }
  });

  ipcMain.handle(ShareDeploymentIpc.Get, async (_event, deploymentId: unknown) => {
    try {
      const id = sanitizeHtmlShareString(deploymentId, 'deploymentId', 128);
      return await getNodeDeployment(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        fetchWithAuth,
        id,
      );
    } catch (error) {
      console.error('[ShareDeployment] failed to load deployment:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load deployment',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.GetPersistence, async (_event, deploymentId: unknown) => {
    try {
      const id = sanitizeShareDeploymentPersistenceDeploymentIdInput(deploymentId);
      return await getDeploymentPersistence(getServerApiBaseUrl(), fetchWithAuth, id);
    } catch (error) {
      console.error('[ShareDeployment] failed to load service data:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load service data',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.DownloadPersistenceArchive, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentDownloadPersistenceInput(input);
      return await downloadDeploymentPersistenceArchive(
        getServerApiBaseUrl(),
        fetchWithAuth,
        options,
      );
    } catch (error) {
      console.error('[ShareDeployment] failed to download service data:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to download service data',
      };
    }
  });

  ipcMain.handle(ShareDeploymentIpc.GetByLocalService, async (_event, input: unknown) => {
    try {
      const options = sanitizeShareDeploymentGetByLocalServiceInput(input);
      if (!canViewCoworkSession(options.sessionId)) throw new Error(t('authAccountChanged'));
      const { scopedFetch } = capturePublishingRequest();
      return await getNodeDeploymentByLocalService(
        getServerApiBaseUrl(),
        getHtmlSharePublicBaseUrl(),
        scopedFetch,
        options,
      );
    } catch (error) {
      console.error('[ShareDeployment] failed to load deployment by local service:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load deployment',
      };
    }
  });

  // Media generation IPC handlers
  ipcMain.handle(CoworkIpcChannel.GetMediaPreferences, async (_event, owner: string) => {
    try {
      return { success: true, state: await mediaDefaults.state(owner) };
    } catch (error) {
      console.warn('[MediaDefaults] Cannot resolve preferences.', error);
      return { success: false, error: t('mediaPreferencesUnavailable') };
    }
  });
  ipcMain.handle(CoworkIpcChannel.SetMediaPreference, async (
    _event, owner: string, type: MediaType, preference: MediaPreference,
  ) => {
    try {
      return { success: true, state: await mediaDefaults.update(owner, type, preference) };
    } catch (error) {
      console.warn('[MediaDefaults] Cannot update preference.', error);
      return { success: false, error: t('mediaPreferencesUnavailable') };
    }
  });
  ipcMain.handle(CoworkIpcChannel.GetMediaModels, async (_event, type: 'image' | 'video') => {
    try {
      if (type !== 'image' && type !== 'video') {
        console.warn('[Media:getModels] rejected invalid media type');
        return { success: false, error: 'Invalid media type' };
      }
      const tokens = getAuthTokens();
      const requestAccountScope = getCurrentMediaAccountScope();
      if (!tokens || requestAccountScope === null) {
        console.warn('[Media:getModels] No auth tokens, skipping');
        return { success: false, error: t('authLoginRequired') };
      }
      const serverBaseUrl = getServerApiBaseUrl();
      const endpoint = type === 'image' ? '/api/media/images/models' : '/api/media/videos/models';
      const resp = await fetchWithAuth(`${serverBaseUrl}${endpoint}`);
      const body = await resp.json() as { code: number; data?: unknown[]; message?: string };
      if (!isMediaAccountScopeCurrent(requestAccountScope, getCurrentMediaAccountScope())) {
        return { success: false, error: t('authAccountChanged') };
      }
      if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
        return { success: false, error: t('enterpriseAccountContextMismatchMessage') };
      }
      if (!resp.ok) return { success: false, error: body.message || `HTTP ${resp.status}` };
      if (body.code !== 0) return { success: false, error: body.message };
      const models = (body.data || []).map(model => {
        const mediaModel = model as { modelId?: string; displayName?: string };
        const modelId = canonicalizeMediaModelId(mediaModel.modelId);
        return {
          ...(model as Record<string, unknown>),
          modelId,
          displayName: mediaModelDisplayName(modelId, mediaModel.displayName),
        };
      });
      return { success: true, models };
    } catch (e) {
      console.error('[Media:getModels] Error:', e);
      return { success: false, error: e instanceof Error ? e.message : 'Unknown error' };
    }
  });

  ipcMain.handle('media:getTaskStatus', async (_event, taskId: number, type: 'image' | 'video') => {
    try {
      if (type !== 'image' && type !== 'video') {
        console.warn('[Media:getTaskStatus] rejected invalid media type');
        return { success: false, error: 'Invalid media type' };
      }
      const tokens = getAuthTokens();
      const requestAccountScope = getCurrentMediaAccountScope();
      if (!tokens || requestAccountScope === null) {
        return { success: false, error: t('authLoginRequired') };
      }
      const taskOwnerAccountKey = resolveMediaTaskOwner(taskId);
      if (!canAccessTrackedMediaTask(taskOwnerAccountKey, requestAccountScope)) {
        return { success: false, error: t('mediaTaskAccountMismatch') };
      }
      const serverBaseUrl = getServerApiBaseUrl();
      const mediaPath = type === 'image' ? 'images' : 'videos';
      const taskUrl = `${serverBaseUrl}/api/media/${mediaPath}/tasks/${taskId}`;
      console.debug(`[Media:getTaskStatus] requesting ${type} task ${taskId}`);
      const resp = await fetchWithAuth(taskUrl);
      const body = await resp.json() as { code: number; data?: unknown; message?: string };
      const responseTask = body.data && typeof body.data === 'object'
        ? body.data as Record<string, unknown>
        : null;
      console.debug(
        `[Media:getTaskStatus] response HTTP ${resp.status}; code=${body.code}; status=${String(responseTask?.status ?? 'unknown')}`,
      );
      if (!isMediaAccountScopeCurrent(requestAccountScope, getCurrentMediaAccountScope())) {
        return { success: false, error: t('authAccountChanged') };
      }
      if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
        return { success: false, error: t('enterpriseAccountContextMismatchMessage') };
      }
      if (!resp.ok) return { success: false, error: body.message || `HTTP ${resp.status}` };
      if (body.code !== 0) return { success: false, error: body.message };
      const task = body.data as Record<string, unknown> | undefined;
      rememberMediaTaskOwnership(
        requestAccountScope.ownerAccountKey,
        task?.taskId,
        task?.upstreamTaskId,
      );
      return { success: true, task: body.data };
    } catch (e) {
      console.error('[Media:getTaskStatus] Error:', e);
      return { success: false, error: e instanceof Error ? e.message : 'Unknown error' };
    }
  });

  // Skills IPC handlers
  registerSkillHandlers({
    getSkillManager,
    changeTeamSkill: async request => {
      const result = await refreshEnterpriseAccountContext();
      if (!result.success || !result.context) return { success: false };
      return teamSkills.change(request);
    },
    getSkillStoreUrl,
    isAuthGateBlocked,
    onSkillsPolicyChanged: async () => {
      if (!isWebSearchSkillEnabled()) {
        webSearchHost?.dispose();
      }
      if (!isAuthGateBlocked()) {
        await syncOpenClawConfig({ reason: 'skills-enabled-changed' });
      }
    },
  });

  // Kits IPC handlers
  registerKitHandlers({
    getStore,
    getKitStoreUrl,
    getSkillManager,
    syncOpenClawConfig,
  });

  // DSH-aligned attachment intake & staging IPC handlers
  registerAttachmentHandlers(ipcMain, {
    stageService: getAttachmentStageService(),
    dshHomeDir: path.join(app.getPath('userData'), DSH_PROFILE_DIR_NAME),
    clipboard,
    resolvePreUploadTarget: (sessionId) => (
      getDshBootstrap().runtimeAdapter.resolveAttachmentPreUploadTarget(sessionId)
    ),
    readDurableImage: (sessionId, attachment) => (
      getDshBootstrap().runtimeAdapter.readDurableSessionAttachment(sessionId, attachment)
    ),
    openExternal: (url) => shell.openExternal(url),
    showOpenDialog: async (event, options) => {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const dialogOptions = {
        properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
        ...(options.defaultPath ? { defaultPath: options.defaultPath } : {}),
        ...(options.title ? { title: options.title } : {}),
      };
      return ownerWindow
        ? dialog.showOpenDialog(ownerWindow, dialogOptions)
        : dialog.showOpenDialog(dialogOptions);
    },
  });

  ipcMain.handle(OpenClawEngineIpc.GetStatus, async () => {
    try {
      return {
        success: true,
        status: getDshBootstrap().getEngineStatus(),
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get engine status',
      };
    }
  });

  ipcMain.handle(OpenClawEngineIpc.Install, async () => {
    if (isAuthGateBlocked()) return createAuthRequiredIpcError();
    try {
      const status = await bootstrapOpenClawEngine({
        forceReinstall: false,
        reason: 'manual-install',
      });
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      return {
        success: false,
        status: getDshBootstrap().getEngineStatus(),
        error: error instanceof Error ? error.message : 'Failed to start DSH engine',
      };
    }
  });

  ipcMain.handle(OpenClawEngineIpc.RetryInstall, async () => {
    if (isAuthGateBlocked()) return createAuthRequiredIpcError();
    try {
      const status = await bootstrapOpenClawEngine({
        forceReinstall: true,
        reason: 'manual-retry',
      });
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      return {
        success: false,
        status: getDshBootstrap().getEngineStatus(),
        error: error instanceof Error ? error.message : 'Failed to restart DSH engine',
      };
    }
  });

  let restartGatewayPromise: Promise<DshCompatEngineStatus> | null = null;
  ipcMain.handle(OpenClawEngineIpc.RestartGateway, async () => {
    if (isAuthGateBlocked()) return createAuthRequiredIpcError();
    if (restartGatewayPromise) {
      const status = await restartGatewayPromise;
      return { success: status.phase === 'running' || status.phase === 'ready', status };
    }
    try {
      restartGatewayPromise = getDshBootstrap().restart();
      const status = await restartGatewayPromise;
      return {
        success: status.phase === 'running' || status.phase === 'ready',
        status,
      };
    } catch (error) {
      return {
        success: false,
        status: getDshBootstrap().getEngineStatus(),
        error: error instanceof Error ? error.message : 'Failed to restart DSH host',
      };
    } finally {
      restartGatewayPromise = null;
    }
  });

  ipcMain.handle(OpenClawEngineIpc.RepairGatewayState, async () => {
    if (isAuthGateBlocked()) return createAuthRequiredIpcError();
    try {
      return await getDshBootstrap().repair(hasActiveGatewayWorkloads);
    } catch (error) {
      return {
        success: false,
        status: getDshBootstrap().getEngineStatus(),
        error: error instanceof Error ? error.message : 'Failed to restart DSH host',
      };
    }
  });

  let repairLoopbackFirewallPromise: Promise<LoopbackFirewallRepairResult & { status: DshCompatEngineStatus }> | null = null;
  ipcMain.handle(OpenClawEngineIpc.RepairLoopbackFirewall, () => {
    repairLoopbackFirewallPromise ??= (async () => {
      try {
        const repair = await repairWindowsLoopbackFirewall({ programPath: process.execPath });
        if (repair.outcome !== OpenClawLoopbackRepairOutcome.Repaired) {
          return { ...repair, status: getDshBootstrap().getEngineStatus() };
        }
        const status = await bootstrapOpenClawEngine({
          forceReinstall: true,
          reason: 'repair-loopback-firewall',
        });
        return { ...repair, status };
      } catch (error) {
        console.error('[DSH] loopback firewall repair failed:', error);
        return {
          outcome: OpenClawLoopbackRepairOutcome.Failed,
          detail: error instanceof Error ? error.message : String(error),
          status: getDshBootstrap().getEngineStatus(),
        };
      }
    })().finally(() => {
      repairLoopbackFirewallPromise = null;
    });
    return repairLoopbackFirewallPromise;
  });

  registerDataMigrationHandlers({
    getDatabase: () => getStore().getDatabase(),
    hasActiveWorkloads: () => hasActiveGatewayWorkloads(),
    getDefaultWorkingDirectory: () => getDefaultCoworkProjectDirectory(),
    restoreProgressWindow: dataMigrationRestoreProgressWindow,
    setRestoreLifecycleFlags: (state) => {
      if (state.restoreInProgress !== undefined) isDataMigrationRestoreInProgress = state.restoreInProgress;
      if (state.cleanupInProgress !== undefined) isCleanupInProgress = state.cleanupInProgress;
      if (state.cleanupFinished !== undefined) isCleanupFinished = state.cleanupFinished;
      if (state.quitting !== undefined) isQuitting = state.quitting;
    },
    runAppCleanup: (reason, options) => runAppCleanup(reason, options),
    closeMemoryService: () => {
      dshBootstrap?.memoryService.close();
    },
    relaunchApp: () => relaunchApp(),
    exitApp: (code) => app.exit(code),
    getDshHostManager: () => (dshBootstrap ? dshBootstrap.hostManager : null),
    getDshRuntimeDir: () => getDshBootstrap().runtimeDir,
    getDshExecutablePath: () => getDshBootstrap().executablePath,
    getDshNodeToolchain: () => getDshBootstrap().resolveNodeToolchain(),
  });

  registerXLoginHandlers({ ipcMain, getMainWindow: () => mainWindow, getHost: getAgentBrowserHost });
  registerBrowserCredentialHandlers({
    ipcMain,
    getService: getBrowserCredentialService,
  });

  const runBrowserHostAction = async (
    action: () => Promise<ReturnType<AgentBrowserHost['getState']>> | ReturnType<AgentBrowserHost['getState']>,
  ): Promise<AgentBrowserHostResponse> => {
    const current = captureCoworkPermissionAccount();
    try {
      const state = await action();
      if (!current()) throw new Error(t('authAccountChanged'));
      return { success: true, state };
    } catch (error) {
      console.error('[AgentBrowserHost] In-app browser action failed:', error);
      const message = !current() ? t('authAccountChanged') : error instanceof Error ? error.message : 'LobsterAI in-app browser action failed.';
      return {
        success: false,
        state: {
          ...getAgentBrowserHost().getState(),
          error: message,
        },
        error: message,
      };
    }
  };

  ipcMain.handle(
    BrowserIpc.GetHostState,
    (_event, _request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().getState()),
  );

  ipcMain.handle(
    BrowserIpc.SetHostView,
    (event, request?: AgentBrowserHostSetViewRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().setView({
        sessionId: request?.sessionId,
        visible: request?.visible === true,
        bounds: scaleRendererCoordinates(request?.bounds, event.sender.getZoomFactor()),
      })),
  );

  ipcMain.handle(
    BrowserIpc.NavigateHost,
    (_event, request?: AgentBrowserHostNavigateRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().navigate(
        request?.url ?? '',
        request?.sessionId,
      )),
  );

  ipcMain.handle(
    BrowserIpc.GoBackHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().goBack()),
  );

  ipcMain.handle(
    BrowserIpc.GoForwardHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().goForward()),
  );

  ipcMain.handle(
    BrowserIpc.ReloadHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().reload()),
  );

  ipcMain.handle(
    BrowserIpc.StopHost,
    (): Promise<AgentBrowserHostResponse> => runBrowserHostAction(() => getAgentBrowserHost().stop()),
  );

  ipcMain.handle(
    BrowserIpc.CreateHostPage,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().newPage(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.SelectHostPage,
    (_event, request?: AgentBrowserHostPageRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().selectPage(
        request?.pageId ?? 0,
        request?.sessionId,
      )),
  );

  ipcMain.handle(
    BrowserIpc.CloseHostPage,
    (_event, request?: AgentBrowserHostPageRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().closePage(request?.pageId ?? 0)),
  );

  ipcMain.handle(
    BrowserIpc.ShowHostMenu,
    (event, request?: AgentBrowserHostMenuRequest): Promise<AgentBrowserHostMenuResponse> => {
      const targetWindow = BrowserWindow.fromWebContents(event.sender);
      if (!targetWindow || targetWindow.isDestroyed()) {
        return Promise.resolve({
          success: false,
          error: t('agentBrowserMenuUnavailable'),
        });
      }

      const hostState = getAgentBrowserHost().getState();
      const selectedTab = hostState.tabs.find(tab => tab.pageId === hostState.selectedPageId);
      return showAgentBrowserHostMenu({
        targetWindow,
        position: scaleRendererCoordinates(request, event.sender.getZoomFactor()),
        hasPage: Boolean(selectedTab),
        zoomFactor: selectedTab?.zoomFactor,
        darkMode: request?.darkMode,
        onZoomAction: async action => {
          const host = getAgentBrowserHost();
          const currentState = host.getState();
          const currentTab = currentState.tabs.find(tab => tab.pageId === currentState.selectedPageId);
          if (!currentTab) throw new Error('No LobsterAI browser page is open.');
          const nextFactor = action === AgentBrowserHostMenuAction.ZoomOut
            ? currentTab.zoomFactor - AgentBrowserZoom.Step
            : action === AgentBrowserHostMenuAction.ZoomIn
              ? currentTab.zoomFactor + AgentBrowserZoom.Step
              : AgentBrowserZoom.Default;
          const nextState = host.setZoomFactor(nextFactor, request?.sessionId);
          return nextState.tabs.find(tab => tab.pageId === nextState.selectedPageId)?.zoomFactor
            ?? AgentBrowserZoom.Default;
        },
      });
    },
  );

  ipcMain.handle(
    BrowserIpc.CaptureHostScreenshot,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(async () => {
        const host = getAgentBrowserHost();
        console.debug('[AgentBrowserHost] Capturing the selected page for the clipboard.');
        const image = await host.captureScreenshot(request?.sessionId);
        clipboard.writeImage(image);
        console.debug('[AgentBrowserHost] Browser screenshot copied to the clipboard.');
        return host.getState();
      }),
  );

  ipcMain.handle(
    BrowserIpc.SetHostZoom,
    (_event, request?: AgentBrowserHostZoomRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().setZoomFactor(
        request?.factor ?? Number.NaN,
        request?.sessionId,
      )),
  );

  ipcMain.handle(
    BrowserIpc.ClearHostCookies,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().clearCookies(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.ClearHostCache,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().clearCache(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.DismissCredentialLoginStatus,
    (_event, request?: AgentBrowserHostRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => getAgentBrowserHost().dismissCredentialLoginStatus(request?.sessionId)),
  );

  ipcMain.handle(
    BrowserIpc.ResolvePasskey,
    (_event, request?: BrowserPasskeyRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => request
        ? getAgentBrowserHost().resolvePasskey(request)
        : getAgentBrowserHost().getState()),
  );

  ipcMain.handle(
    BrowserIpc.ResolveCredentialSavePrompt,
    (_event, request?: AgentBrowserCredentialSavePromptRequest): Promise<AgentBrowserHostResponse> =>
      runBrowserHostAction(() => {
        if (!request) {
          throw new Error('A browser credential save decision is required.');
        }
        return getAgentBrowserHost().resolveCredentialSavePrompt(
          request.requestId,
          request.decision,
        );
      }),
  );

  registerMcpHandlers({
    teamConnectors,
    refreshTeam: refreshEnterpriseAccountContext,
    wecomRecovery,
    canViewSession: canViewCoworkSession,
    getToolStatus: id => getDshBootstrap().getMcpToolStatus(id),
    getAuthTokens,
    getAuthSessionKey,
    getMainWindow: () => mainWindow,
    mail: neteaseMailDesktop.connection,
    getMcpRuntime,
    getMcpMarketplaceUrl,
    syncDshConfig: syncOpenClawConfig,
    getMcpOAuthManager: () => getDshBootstrap().mcpOAuthManager,
    isAuthGateBlocked,
  });

  registerDecisionModelHandlers({
    getStore: () => getStore(),
    syncOpenClawConfig,
  });

  registerContextCleanupHandlers({
    getService: getContextCleanupService,
  });

  registerProviderModelDiscoveryHandlers({
    listCatalogModels: async (catalogProviderId) => {
      const manager = getDshBootstrap().hostManager;
      if (!manager.isReady()) {
        return {
          ok: false,
          code: ModelDiscoveryErrorCode.NetworkError,
          message: 'Agent runtime is not ready yet',
        };
      }
      try {
        const { models } = await manager.listCatalogModels(catalogProviderId);
        return { ok: true, models };
      } catch (error) {
        return {
          ok: false,
          code: ModelDiscoveryErrorCode.NetworkError,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    resolveCatalogModels: async (params) => {
      const manager = getDshBootstrap().hostManager;
      if (!manager.isReady()) {
        return {};
      }
      return manager.resolveCatalogModels(params);
    },
    testCatalogConnection: async (request) => {
      const manager = getDshBootstrap().hostManager;
      if (!manager.isReady()) {
        return { ok: false, message: 'Agent runtime is not ready yet' };
      }
      try {
        return await manager.testProviderConnection(request);
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
  });

  const { warmDefaultWorkbench, ensurePluginCatalog } = registerWorkbenchHandlers({
    commandStages: getAttachmentStageService,
    defaultCwd: () => resolveAgentDefaultWorkingDirectory() || os.homedir(),
    submit: (input, turn) => submitContinue(input, undefined, turn),
    getWindow: () => mainWindow,
    getBootstrap: () => dshBootstrap,
    previewStore: () => accountRuntimeReady && remoteCredentialsAllowed && !isAuthGateBlocked()
      ? getCoworkStore() : null,
    rollout: new WorkbenchRollout({
      environment: () => ({
        packaged: app.isPackaged, platform: process.platform, version: app.getVersion(),
        builtinCua: !!dshBootstrap?.hostManager.cuaSettings,
        runtime: dshBootstrap?.hostManager.getStatus().runtimeVersion ?? null,
        account: getBrowserAccountScope(), device: getOrCreateInstallationId() ?? '',
        disabled: process.env.LOBSTERAI_WORKBENCH_DISABLE === '1',
      }),
      read: key => getStore().get(key),
      write: (key, state) => getStore().set(key, state),
    }),
    captureAccount: () => captureCoworkPermissionAccount(),
    waitForAccount: () => remoteAccountTransition.wait(),
    canView: id => accountRuntimeReady && remoteCredentialsAllowed && !isAuthGateBlocked() && canViewCoworkSession(id),
  });

  registerDshHostHandlers({
    ensurePluginCatalog,
    getMainWindow: () => mainWindow,
    getHostManager: () => getDshBootstrap().hostManager,
    getSessionExtensionRegistry: () => getDshBootstrap().sessionExtensionRegistry,
    getRecoveryTask: id => canAccessCoworkIpcStore() && accountRuntimeReady && remoteCredentialsAllowed && canViewCoworkSession(id)
      ? getDshBootstrap().runtimeAdapter.getRecoveryTask(id) : null,
    getRuntimeDir: () => getDshBootstrap().runtimeDir,
    getExecutablePath: () => getDshBootstrap().executablePath,
    getNodeToolchain: () => getDshBootstrap().resolveNodeToolchain(),
    isAuthGateBlocked,
    openEcosystemWindow: authenticatedUrl => {
      getDshBootstrap().openEcosystemWindow(authenticatedUrl);
    },
    syncAgentWorkspaces: async () => {
      const workspaceDirectories = [...new Set(
        getAgentManager().listAgents().map(
          agent => agent.workingDirectory?.trim() || resolveAgentDefaultWorkingDirectory(agent.id) || os.homedir(),
        ),
      )];
      const result = await getDshBootstrap().refreshAgentWorkspacesWithSessions(workspaceDirectories);
      if (result && typeof result === 'object' && result.skipped === true) {
        await syncOpenClawConfig({ reason: 'dsh-ecosystem-open' });
      }
    },
    closeEcosystemWindow: () => {
      dshBootstrap?.closeEcosystemWindow();
    },
    getPermissionPreset: sessionId => {
      if (sessionId && (!accountRuntimeReady || !remoteCredentialsAllowed || !canViewCoworkSession(sessionId))) throw new Error(t('authAccountChanged'));
      return getDshBootstrap().getPermissionPreset(sessionId);
    },
    setPermissionPreset: async (preset, sessionId) => {
      if (sessionId && (!accountRuntimeReady || !remoteCredentialsAllowed || !canViewCoworkSession(sessionId))) throw new Error(t('authAccountChanged'));
      const current = captureCoworkPermissionAccount();
      const result = await getDshBootstrap().setPermissionPreset(preset, sessionId, () => {
        if (sessionId && (!current() || !canViewCoworkSession(sessionId))) throw new Error(t('authAccountChanged'));
      });
      if (sessionId && (!current() || !canViewCoworkSession(sessionId))) throw new Error(t('authAccountChanged'));
      return result;
    },
  });

  registerMigrationV2Handlers({
    getDb: () => (store ? store.getDatabase() : null),
  });

  // Cowork IPC handlers
  const checkSubmissionAccount = (scope: MediaAccountScope | null) => {
    if (!remoteCredentialsAllowed) throw new Error(t('authAccountChanged'));
    if (!isMediaAccountScopeSnapshotCurrent(scope, getCurrentMediaAccountScope())) throw new Error(t('authAccountChanged'));
  };
  const submissionOwner = (scope: MediaAccountScope | null) => JSON.stringify([getServerApiBaseUrl(), scope?.ownerAccountKey ?? null]);
  const sessionTitleGenerator = new SessionTitleGenerator({
    getAuth: () => {
      const tokens = getAuthTokens();
      const sessionKey = getAuthSessionKey();
      return tokens && sessionKey
        ? { sessionKey, accessToken: tokens.accessToken, headers: getEnterpriseAccountHeaders() }
        : null;
    },
    getBaseUrl: getServerApiBaseUrl,
    fetch: (url, options) => net.fetch(url, options),
    getSession: sessionId => canViewCoworkSession(sessionId) ? getCoworkStore().getSession(sessionId) : null,
    setTitle: (sessionId, title) => {
      getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      getCoworkStore().updateSession(sessionId, { title }, { touchUpdatedAt: false });
      reportUsageSessionTitle(sessionId);
      dshBootstrap?.syncSessionTitleToDsh(sessionId, title);
    },
  });

  const recordDesktopInput = async (sessionId: string, options: { prompt: string; localInput?: CoworkLocalInput; imageAttachments?: CoworkImageAttachmentMain[]; stagedAttachments?: CoworkStagedAttachmentInput[] }, selectedFileCaptureDeadline: number): Promise<void> => {
    if (currentRemoteExecution()?.commandId) return;
    const owner = getCurrentRemoteOwner();
    const runId = getCoworkStore().remote.run(sessionId)?.runId;
    const epoch = `${ownershipAccountEpoch}:${authAccountGeneration}`;
    if (!owner || !runId || !sameOwner(getCoworkStore().remote.owner(sessionId), owner) || !getCoworkStore().remote.sync(sessionId)) return;
    const current = (): boolean => {
      try {
        getCoworkStore().remote.assertNoDeletionEffect(sessionId);
        return epoch === `${ownershipAccountEpoch}:${authAccountGeneration}` && sameOwner(owner, getCurrentRemoteOwner())
          && !!getCoworkStore().getSession(sessionId, 0) && sameOwner(getCoworkStore().remote.owner(sessionId), owner)
          && getCoworkStore().remote.run(sessionId)?.runId === runId;
      } catch { return false; }
    };
    const effectiveImages = await resolveStagedDesktopImages(
      options.stagedAttachments,
      options.localInput,
      options.imageAttachments,
      stageId => getAttachmentStageService().readStaged(stageId),
      current,
    );
    const captured = await captureDesktopInput(options.localInput, effectiveImages, {
      owner, fallbackText: options.prompt, cacheRoot: path.join(app.getPath('userData'), 'remote-file-uploads'), current,
      captureSnapshot: desktopInputCaptureEnabled(() => remoteBridge?.canCaptureRemoteFiles() === true), selectedFileCaptureDeadline,
      access: filePath => captureLibraryFileAccess(filePath),
    });
    if (current()) {
      const inputModel = remoteSessionCommands?.recordCurrentInputModel(sessionId) || null;
      if (captured) getCoworkStore().remote.put(`desktopInputRun:${runId}`, { ...captured, localSessionId: sessionId, inputModel });
      else if (inputModel) getCoworkStore().remote.put(`desktopInputRun:${runId}`, { owner, localSessionId: sessionId, text: options.prompt, attachments: [], inputModel });
      if (captured || inputModel) getCoworkStore().remote.markFilesDirty(sessionId);
    } else if (captured) {
      for (const source of captured.attachments) if (source.snapshot) await fs.promises.rm(source.snapshot.path, { force: true }).catch((): void => undefined);
    }
  };

  const startCoworkSession = async (
      options: {
        submissionId?: string;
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
        imageAttachments?: CoworkImageAttachmentMain[];
        localInput?: CoworkLocalInput;
        stagedAttachments?: CoworkStagedAttachmentInput[];
        agentId?: string;
        modelOverride?: string;
        modelPresetId?: ModelPresetId;
        dshAgentPreset?: string;
        thinkingLevel?: string;
        mediaSelection?: MediaSelectionState;
        pptCover?: PptCoverRequest;
        mediaReferences?: MediaAttachmentRefMain[];
        selectedTextSnippets?: CoworkSelectedTextSnippet[];
        browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      },
      senderId?: number,
    ) => {
      let launched = false;
      let localReservation: { sessionId: string; runId: string } | undefined;
      try {
        if (isAuthGateBlocked()) {
          return createAuthRequiredIpcError();
        }
        assertRemoteExecutionPermit();
        const ipcStartedAtMs = Date.now();
        const captureCompanionTask = senderId === undefined ? undefined : desktopCompanionManager?.captureTaskAnalytics(senderId);
        const requestAccountScope = getCurrentMediaAccountScope();
        console.log(
          '[CoworkFirstResponseTiming] start IPC received.',
          `Prompt length ${options.prompt.length}.`,
          `Image attachments ${options.imageAttachments?.length ?? 0}.`,
          `Agent ${options.agentId || 'main'}.`,
        );
        if (options.modelPresetId !== undefined && !parseModelPresetId(options.modelPresetId)) {
          return { success: false, error: t('modelPresetInvalidSession') };
        }
        const [mcpReady, skillsReady] = await Promise.all([
          teamConnectors.readyForTurn(refreshEnterpriseAccountContext),
          teamSkills.canRunSelection(options.runtimeSkillIds ?? options.activeSkillIds, refreshEnterpriseAccountContext),
        ]);
        if (!mcpReady) return { success: false, error: t('teamMcpSyncFailed') };
        if (!skillsReady) {
          return { success: false, error: t('teamSkillNoLongerAvailable') };
        }
        const selectedTaskDirectory = resolveSessionWorkingDirectory({
          cwd: options.cwd,
          agentId: options.agentId,
        });
        if (!selectedTaskDirectory) {
          return {
            success: false,
            error: 'Please select a task folder before submitting.',
          };
        }
        // Check before warming the engine so an unplugged drive fails fast.
        const workingDirectoryCheck = checkTaskWorkingDirectory(selectedTaskDirectory);
        if (workingDirectoryCheck.ok === false) {
          return getWorkingDirectoryUnavailableResponse(workingDirectoryCheck);
        }
        const taskWorkingDirectory = workingDirectoryCheck.directory;
        if (!options.modelPresetId) {
          const modelRunGate = await ensureServerModelReadyForRun(
            resolveCoworkRunModelRef({
              modelOverride: options.modelOverride,
              agentId: options.agentId,
            }),
          );
          if (modelRunGate.allowed === false) {
            return { success: false, error: modelRunGate.error };
          }
          const engineStatus = await ensureOpenClawRunningForCowork({
            queueDuringReconnect: true,
            taskModelRef: resolveCoworkTurnModelRef({
              modelOverride: options.modelOverride,
              agentId: options.agentId,
            }),
          });
          if (engineStatus.phase !== 'running') {
            return getEngineNotReadyResponse(engineStatus);
          }
        }
        if (!isMediaAccountScopeSnapshotCurrent(
          requestAccountScope,
          getCurrentMediaAccountScope(),
        )) {
          return {
            success: false,
            error: t('authAccountChanged'),
          };
        }

        const coworkStoreInstance = getCoworkStore();
        const config = coworkStoreInstance.getConfig();
        const systemPrompt = mergeCoworkSystemPrompt(options.systemPrompt ?? config.systemPrompt, config.systemPrompt);
        const persistedSystemPrompt = containsPlanModePrompt(systemPrompt)
          ? mergeCoworkSystemPrompt(config.systemPrompt, config.systemPrompt)
          : systemPrompt;
        const imageAttachmentValidation = validateCoworkImageAttachmentsForRuntime(options.imageAttachments);
        if (imageAttachmentValidation.ok === false) {
          return {
            success: false,
            error: imageAttachmentValidation.error,
          };
        }

        // Strip NUL before this handler persists the message itself; the
        // runtime adapter sanitizes again at the outbound boundary.
        const prompt = stripNullChars(options.prompt);
        const fallbackTitle = buildSessionTitleFromInput(
          prompt,
          t('coworkDefaultSessionTitle'),
        );
        const title = options.title?.trim() || fallbackTitle;
        const runtimeSkillIds = options.runtimeSkillIds ?? options.activeSkillIds;
        const selectedTextSnippets = normalizeSelectedTextSnippetsForIpc(options.selectedTextSnippets);
        const browserAnnotations = normalizeBrowserAnnotationBatches(options.browserAnnotations);
        const thinkingLevel = options.thinkingLevel === undefined
          ? ''
          : parseModelThinkingLevel(options.thinkingLevel);
        if (options.thinkingLevel !== undefined && !thinkingLevel) {
          return { success: false, error: 'Unsupported session thinking level.' };
        }
        if (selectedTextSnippets.length > 0) {
          console.log(
            `[CoworkSelectedText] accepted ${selectedTextSnippets.length} excerpts with `
            + `${selectedTextSnippets.reduce((total, snippet) => total + snippet.text.length, 0)} characters for a new session`,
          );
        }

        const parsedStartPlan = parsePlanSlashCommand(prompt);
        const turnIsPlan = options.collaborationMode === CoworkCollaborationMode.Plan
          || parsedStartPlan?.kind === PlanSlashCommandKind.Enter
          || containsPlanModePrompt(systemPrompt);
        let turnMediaSelection = await mediaDefaults.turn({
          selection: normalizeMediaSelectionState(options.mediaSelection),
          isPlan: turnIsPlan,
          explicitSkillIds: options.activeSkillIds,
          inheritedSkillIds: options.inheritedSkillIds,
        });
        if (options.pptCover) turnMediaSelection = applyCoverMediaPolicy(await pptCreationStore.getCatalog(), options.pptCover, turnMediaSelection);
        if (!isMediaAccountScopeSnapshotCurrent(requestAccountScope, getCurrentMediaAccountScope())) {
          return { success: false, error: t('authAccountChanged') };
        }
        const execution = currentRemoteExecution();
        assertRemoteExecutionPermit();
        if (execution?.owner && !sameOwner(execution.owner, getCurrentRemoteOwner())) throw new Error('Account changed');
        const preparedSession = execution?.preparedSessionId ? coworkStoreInstance.getSession(execution.preparedSessionId, 0) : null;
        if (execution?.preparedSessionId && !preparedSession) throw new Error('Remote session unavailable');
        let session = preparedSession || coworkStoreInstance.createSession(
          title,
          taskWorkingDirectory,
          persistedSystemPrompt,
          config.executionMode || 'local',
          runtimeSkillIds || [],
          options.agentId || 'main',
          options.modelPresetId ? '' : options.modelOverride || '',
          {
            thinkingLevel: thinkingLevel || '',
            owner: execution?.owner ?? null,
            ...(typeof options.dshAgentPreset === 'string' && options.dshAgentPreset.trim()
              ? { dshAgentPreset: options.dshAgentPreset.trim() }
              : {}),
          },
        );

        if (options.modelPresetId !== undefined) {
          const presetId = parseModelPresetId(options.modelPresetId);
          if (!presetId) throw new Error(t('modelPresetInvalidSession'));
          try {
            session = await modelPresetSelection.choose(
              session.id,
              presetId,
              Boolean(options.imageAttachments?.length),
              true,
              thinkingLevel || undefined,
            );
            const modelRunGate = await ensureServerModelReadyForRun(session.modelOverride);
            if (modelRunGate.allowed === false) throw new Error(modelRunGate.error);
            // Admission must inspect the resolved model, not the agent's default.
            const engineStatus = await ensureOpenClawRunningForCowork({ taskModelRef: session.modelOverride, queueDuringReconnect: true });
            if (engineStatus.phase !== 'running') {
              coworkStoreInstance.updateSession(session.id, { status: 'error' });
              return getEngineNotReadyResponse(engineStatus);
            }
            if (!isMediaAccountScopeSnapshotCurrent(requestAccountScope, getCurrentMediaAccountScope())) {
              throw new Error(t('authAccountChanged'));
            }
          } catch (error) {
            coworkStoreInstance.updateSession(session.id, { status: 'error' });
            throw error;
          }
        }

        modelContextWindows.restoreForSession(session.id);
        session = coworkStoreInstance.getSession(session.id)!;
        if (options.modelOverride) {
          console.log(
            '[Cowork:StartSession] session created with modelOverride:',
            session.id,
            options.modelOverride,
          );
        }

        assertRemoteExecutionPermit();
        const skinTurn = turnIsPlan ? { mediaSelection: turnMediaSelection } : getSkinRuntimeController().prepareTurn({
          sessionId: session.id,
          kitIds: options.kitIds,
          mediaSelection: turnMediaSelection,
          mediaGenerationEntitled: cachedMediaGenerationEntitled,
        });
        const { workflowKind, mediaSelection: normalizedMediaSelection } = skinTurn;
        bindSessionMediaTurn(session.id, requestAccountScope, normalizedMediaSelection);

        const hydratedMediaReferences = await hydrateStagedMediaReferences(options.mediaReferences);
        if (hydratedMediaReferences?.length) {
          setSessionMediaReferences(session.id, hydratedMediaReferences);
        } else {
          clearSessionMediaReferences(session.id);
        }

        if (options.imageAttachments?.length) {
          console.log('[Cowork:StartSession] imageAttachments received via IPC:', {
            count: options.imageAttachments.length,
            details: options.imageAttachments.map(img => ({
              name: img.name,
              mimeType: img.mimeType,
              base64Length: img.base64Data?.length ?? 0,
            })),
          });
        }
        const reservation = reserveCoworkInput(coworkStoreInstance, session.id, prompt);
        localReservation = reservation.localReservation;
        const captureEpoch = getRemoteAccountEpoch();
        const assertDispatchCurrent = await reservation.captureInput(
          deadline => recordDesktopInput(session.id, options, deadline),
          () => remoteBridge?.canCaptureRemoteFiles() === true,
          () => {
            if (captureEpoch !== getRemoteAccountEpoch() || !canViewCoworkSession(session.id)) throw new Error(t('authAccountChanged'));
            checkSubmissionAccount(requestAccountScope);
          },
        );
        if (reservation.tracksPrompt && remoteBridge?.canCaptureRemoteFiles()) await prepareRemoteFileRun?.(session.id, taskWorkingDirectory);
        assertDispatchCurrent();
        const imageAttachments = getCoworkImageOriginals().retain(session.id, options.imageAttachments);
        const legacyStartPreviews = buildCoworkImageAttachmentPreviews(imageAttachments) ?? [];
        const stagedStartPreviews = buildInitialStagedImagePreviews(options.stagedAttachments) ?? [];
        const combinedStartPreviews = [...legacyStartPreviews, ...stagedStartPreviews];
        const imageAttachmentPreviews = combinedStartPreviews.length > 0
          ? combinedStartPreviews
          : undefined;
        const messageMetadata = buildCoworkUserSelectionMetadata({
          prompt,
          skillIds: options.activeSkillIds,
          kitIds: options.kitIds,
          kitReferences: options.kitReferences,
          resolvedKitCapabilities: options.resolvedKitCapabilities,
          selectedTextSnippets,
          browserAnnotations,
          imageAttachmentPreviews,
        }) ?? {};
        // Date the prompt by when it was submitted, not by when the engine
        // became ready: the renderer times the optimistic turn from the click,
        // and the turn timer must not restart when this session replaces it.
        coworkStoreInstance.addMessage(session.id, {
          type: 'user',
          content: prompt,
          metadata: {
            ...messageMetadata,
            ...(options.activeSkillIds?.length ? {
              exampleConnectorId: options.exampleConnectorId && options.activeSkillIds.includes(options.exampleConnectorId)
                ? options.exampleConnectorId : null,
            } : {}),
            ...imageEditMessageMetadata(hydratedMediaReferences),
            remoteRunId: reservation.localReservation?.runId ?? execution?.runId,
            remoteCommandId: execution?.commandId,
          },
        }, ipcStartedAtMs);

        coworkStoreInstance.updateSession(session.id, { status: 'running' });

        const runtime = getCoworkEngineRouter();
        console.log(
          '[CoworkFirstResponseTiming] start IPC dispatched to runtime.',
          `Session ${session.id}.`,
          `Elapsed ${Date.now() - ipcStartedAtMs}ms.`,
        );
        assertRemoteExecutionPermit();
        const submission = reservation.prepare(getCurrentRemoteOwner, options.submissionId ? desktopRequestId(options.submissionId) : undefined, runtime.supportsLocalTurnEvidence());
        const errorEpochBeforeStart = coworkTurnErrorFallback.captureEpoch(session.id);
        const completion = runtime
          .startSession(session.id, prompt, {
            submissionOwner: submissionOwner(requestAccountScope),
            checkAccount: reservation.tracksPrompt ? () => checkSubmissionAccount(requestAccountScope) : assertDispatchCurrent,
            ...submission.options,
            analytics: options.analytics,
            skipInitialUserMessage: true,
            systemPrompt,
            ...(options.collaborationMode === CoworkCollaborationMode.Plan || options.collaborationMode === CoworkCollaborationMode.Default
              ? { collaborationMode: options.collaborationMode }
              : {}),
            skipTodoUpdates: requestsNoTodoUpdates(options.systemPrompt),
            skillIds: runtimeSkillIds,
            messageSkillIds: options.activeSkillIds,
            kitIds: options.kitIds,
            kitReferences: options.kitReferences,
            resolvedKitCapabilities: options.resolvedKitCapabilities,
            workspaceRoot: taskWorkingDirectory,
            confirmationMode: 'modal',
            imageAttachments,
            stagedAttachments: options.stagedAttachments,
            agentId: options.agentId,
            mediaSelection: normalizedMediaSelection,
            workflowKind,
            mediaReferences: hydratedMediaReferences,
            selectedTextSnippets,
            browserAnnotations,
          });
        launched = true;
        void completion.catch(error => {
            console.error('[Cowork] session error:', error);
            try {
              coworkTurnErrorFallback.emitFallback(session.id, errorEpochBeforeStart, error, {
                canViewSession: canViewCoworkSession,
                getSessionStatus: id => coworkStoreInstance.getSession(id, 0)?.status,
                updateSessionStatus: (id, status) => { coworkStoreInstance.updateSession(id, { status }); },
                isSessionActive: id => runtime.isSessionActive(id),
                sendStreamError: (id, errorMessage) => {
                  const windows = BrowserWindow.getAllWindows();
                  windows.forEach(win => {
                    if (win.isDestroyed()) return;
                    win.webContents.send(CoworkIpcChannel.StreamError, {
                      sessionId: id,
                      error: errorMessage,
                    });
                  });
                },
              });
            } catch (handlerError) {
              console.error(
                '[Cowork] failed to send error notification to renderer:',
                handlerError,
              );
            }
          });

        await submission.awaitAdmission(completion);
        captureCompanionTask?.(getTaskUsageAnalytics().context(session.id));
        const sessionWithMessages = coworkStoreInstance.getSession(session.id) || {
          ...session,
          status: 'running' as const,
        };
        return { success: true, session: sessionWithMessages };
      } catch (error) {
        if (currentRemoteExecution()?.commandId) throw error;
        console.error('[Cowork] failed to start session:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to start session',
        };
      } finally {
        if (localReservation && !launched) {
          try { getCoworkStore().remote.settleUndispatchedRun(localReservation.sessionId, localReservation.runId); }
          catch (error) { console.warn('[Cowork] Run requires recovery', error); }
        }
      }
    };

  const preparingContinuations = new Map<string, AbortController>();
  registerSubmissionReceipt(ipcMain, {
    canRead: canViewCoworkSession, epoch: getRemoteAccountEpoch,
    getMessage: (id, messageId) => getCoworkStore().getMessage(id, messageId),
    preparing: id => !!remoteSessionCommands?.isSubmitting(id) || preparingContinuations.has(id) || !!dshBootstrap?.runtimeAdapter.isLocallyActiveTurn(id),
    nativeAccepted: async (id, requestId) => {
      const nativeSessionId = dshBootstrap?.runtimeAdapter.resolveExistingDshSessionId(id);
      if (!nativeSessionId || !dshBootstrap?.hostManager.isReady()) return undefined;
      const receipt = await dshBootstrap.hostManager.getClient().callOps(DshOpsAction.InspectRemoteTurn,
        { sessionId: nativeSessionId, requestId }, AbortSignal.timeout(4_000));
      return receipt.accepted === true;
    },
    sanitize: sanitizeCoworkMessageForIpc,
  });
  const continueCoworkSession = async (
      options: {
        submissionId?: string;
        editRequest?: CoworkMessageEditRequest;
        retryMessageId?: string;
        localMediaAttachments?: CoworkMessage['metadata']['localMediaAttachments'];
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
        imageAttachments?: CoworkImageAttachmentMain[];
        localInput?: CoworkLocalInput;
        stagedAttachments?: CoworkStagedAttachmentInput[];
        mediaSelection?: MediaSelectionState;
        mediaReferences?: MediaAttachmentRefMain[];
        selectedTextSnippets?: CoworkSelectedTextSnippet[];
        browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
      },
      senderId?: number,
      workbenchTurn?: WorkbenchSubmission,
    ) => {
      let launched = false;
      let localReservation: { sessionId: string; runId: string } | undefined;
      const preparation = new AbortController();
      if (isAuthGateBlocked()) {
        return createAuthRequiredIpcError();
      }
      if (dshBootstrap?.localDshBindingStore.pendingAgentIds(options.sessionId)) {
        return { success: false, error: t('workbenchChooseAgent') };
      }
      if (options.retryMessageId && preparingContinuations.has(options.sessionId)) {
        return { success: false, error: t('coworkUnsentRetryUnavailable') };
      }
      if (!options.editRequest) preparingContinuations.set(options.sessionId, preparation);
      try {
        const ipcStartedAtMs = Date.now();
        const captureCompanionTask = senderId === undefined ? undefined : desktopCompanionManager?.captureTaskAnalytics(senderId);
        const requestAccountScope = getCurrentMediaAccountScope();
        let retryRequestId: string | undefined;
        if (options.retryMessageId) {
          const { sessionId, retryMessageId, analytics } = options;
          if (getIMGatewayManager()?.getIMStore()?.getSessionMappingByCoworkSessionId(sessionId)) {
            return { success: false, error: t('coworkUnsentRetryUnavailable') };
          }
          const { message, requestId } = getRetryableUserMessage(getCoworkStore(), sessionId, retryMessageId, submissionOwner(requestAccountScope));
          const prepared = await prepareMessageEdit(message, { sessionId, messageId: message.id, prompt: message.content }, {
            fitImage: fitImageBytesForModel,
            resolveImageEdit: (id, ref) => imageEditing.resolve(id, ref),
            ...buildMessageEditAttachmentDeps(),
          });
          options = { ...prepared, sessionId, analytics, retryMessageId, prompt: message.content,
            activeSkillIds: prepared.messageSkillIds, runtimeSkillIds: prepared.skillIds };
          retryRequestId = requestId;
        }
        console.log(
          '[CoworkFirstResponseTiming] continue IPC received.',
          `Session ${options.sessionId}.`,
          `Prompt length ${options.prompt.length}.`,
          `Image attachments ${options.imageAttachments?.length ?? 0}.`,
        );
        const [mcpReady, skillsReady] = await Promise.all([
          teamConnectors.readyForTurn(refreshEnterpriseAccountContext),
          teamSkills.canRunSelection(options.runtimeSkillIds ?? options.activeSkillIds, refreshEnterpriseAccountContext),
        ]);
        if (!mcpReady) return { success: false, error: t('teamMcpSyncFailed') };
        if (!skillsReady) {
          return { success: false, error: t('teamSkillNoLongerAvailable') };
        }
        const continueSession = getCoworkStore().getSession(options.sessionId);
        const continueWorkingDirectory = continueSession?.cwd?.trim();
        if (continueWorkingDirectory) {
          const workingDirectoryCheck = checkTaskWorkingDirectory(continueWorkingDirectory);
          if (workingDirectoryCheck.ok === false) {
            return getWorkingDirectoryUnavailableResponse(workingDirectoryCheck);
          }
        }
        const preset = modelPresetSelection.prepareFirstTurn(continueSession, Boolean(options.imageAttachments?.length));
        if (preset) await preset;
        const modelRunGate = await ensureServerModelReadyForRun(
          resolveCoworkRunModelRef({ sessionId: options.sessionId }),
        );
        if (modelRunGate.allowed === false) {
          return { success: false, error: modelRunGate.error };
        }
        const engineStatus = await ensureOpenClawRunningForCowork({
          queueDuringReconnect: !options.editRequest,
          taskModelRef: resolveCoworkTurnModelRef({ sessionId: options.sessionId }),
        });
        if (engineStatus.phase !== 'running') {
          return getEngineNotReadyResponse(engineStatus);
        }
        if (!isMediaAccountScopeSnapshotCurrent(
          requestAccountScope,
          getCurrentMediaAccountScope(),
        )) {
          return {
            success: false,
            error: t('authAccountChanged'),
          };
        }

        const runtime = getCoworkEngineRouter();
        if (runtime.hasPendingMessageEdit(options.sessionId)) {
          return { success: false, error: t('coworkEditRecoveryNeeded') };
        }
        // A version switch interrupted by a restart must land before the next message does.
        await runtime.reconcileMessageVersionSwitch(options.sessionId);
        const coworkStoreInstance = getCoworkStore();
        const existingSession = coworkStoreInstance.getSession(options.sessionId);
        const execution = currentRemoteExecution();
        assertRemoteExecutionPermit();
        coworkStoreInstance.remote.assertActor(options.sessionId, execution?.owner ?? null);
        if (execution?.owner && !sameOwner(execution.owner, getCurrentRemoteOwner())) throw new Error('Account changed');
        if (!execution?.commandId) {
          ensureContinuedSessionCloudSync(
            {
              store: coworkStoreInstance,
              onCommitted: (committedSessionIds, committedAgentIds) => {
                if (committedAgentIds.length > 0) {
                  execution?.refreshAgentVersions?.(committedAgentIds);
                }
                if (committedSessionIds.length > 0 || committedAgentIds.length > 0) {
                  remoteBridge?.notifyAssociationChanged(committedSessionIds);
                  if (committedSessionIds.length > 0) {
                    libraryIndexService?.notifySessionProjectionChanges({
                      changedSessionIds: committedSessionIds,
                      deletedSessionIds: [],
                      affectedArtifactIds: [],
                    });
                  }
                }
                for (const window of BrowserWindow.getAllWindows()) {
                  if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
                    window.webContents.send(OwnershipIpc.Changed);
                  }
                }
              },
            },
            options.sessionId,
            getCurrentRemoteOwner(),
          );
        }
        workbenchTurn?.assertCurrent();
        const reservation = reserveCoworkInput(coworkStoreInstance, options.sessionId, options.prompt);
        localReservation = reservation.localReservation;
        const captureEpoch = getRemoteAccountEpoch();
        const assertDispatchCurrent = await reservation.captureInput(
          deadline => recordDesktopInput(options.sessionId, options, deadline),
          () => remoteBridge?.canCaptureRemoteFiles() === true,
          () => {
            if (captureEpoch !== getRemoteAccountEpoch() || !canViewCoworkSession(options.sessionId)) throw new Error(t('authAccountChanged'));
            checkSubmissionAccount(requestAccountScope);
          },
        );
        const config = coworkStoreInstance.getConfig();
        const hasLegacyPersistedPlanMode = containsPlanModePrompt(existingSession?.systemPrompt);
        const continuationSystemPrompt = mergeCoworkSystemPrompt(
          options.systemPrompt
            ?? (hasLegacyPersistedPlanMode ? config.systemPrompt : existingSession?.systemPrompt),
          config.systemPrompt,
        );
        if (hasLegacyPersistedPlanMode) {
          coworkStoreInstance.updateSession(options.sessionId, {
            systemPrompt: mergeCoworkSystemPrompt(config.systemPrompt, config.systemPrompt) ?? '',
          });
          console.log(
            `[Cowork] removed a legacy persisted plan mode prompt from session ${options.sessionId}.`,
          );
        }
        const selectedTextSnippets = normalizeSelectedTextSnippetsForIpc(options.selectedTextSnippets);
        const browserAnnotations = normalizeBrowserAnnotationBatches(options.browserAnnotations);
        if (selectedTextSnippets.length > 0) {
          console.log(
            `[CoworkSelectedText] accepted ${selectedTextSnippets.length} excerpts with `
            + `${selectedTextSnippets.reduce((total, snippet) => total + snippet.text.length, 0)} characters for session ${options.sessionId}`,
          );
        }
        const imageAttachmentValidation = validateCoworkImageAttachmentsForRuntime(options.imageAttachments);
        if (imageAttachmentValidation.ok === false) {
          return {
            success: false,
            error: imageAttachmentValidation.error,
          };
        }
        const parsedContinuePlan = parsePlanSlashCommand(options.prompt);
        const knownContinuePlan = getCoworkEngineRouter().getKnownPlanState(options.sessionId);
        const turnIsPlan = parsedContinuePlan?.kind === PlanSlashCommandKind.Exit
          ? false
          : (
            options.collaborationMode === CoworkCollaborationMode.Plan
            || parsedContinuePlan?.kind === PlanSlashCommandKind.Enter
            || effectivePlanModeActive(knownContinuePlan)
            || containsPlanModePrompt(continuationSystemPrompt)
          );
        const fileBaseline = reservation.tracksPrompt && existingSession?.cwd && remoteBridge?.canCaptureRemoteFiles()
          ? prepareRemoteFileRun?.(options.sessionId, existingSession.cwd) : undefined;
        const deferBaseline = !options.editRequest && !execution?.commandId;
        // DSH awaits the original promise before activation. A cancelled preparation may never reach DSH.
        if (deferBaseline) void fileBaseline?.catch(() => {});
        const [turnMediaSelection, hydratedContinueMediaReferences] = await Promise.all([
          mediaDefaults.turn({
            selection: normalizeMediaSelectionState(options.mediaSelection),
            isPlan: turnIsPlan,
            explicitSkillIds: options.activeSkillIds,
            inheritedSkillIds: options.inheritedSkillIds,
          }),
          hydrateStagedMediaReferences(options.mediaReferences),
          deferBaseline ? undefined : fileBaseline,
        ]);
        assertDispatchCurrent();
        const imageAttachments = getCoworkImageOriginals().retain(options.sessionId, options.imageAttachments);
        if (!isMediaAccountScopeSnapshotCurrent(requestAccountScope, getCurrentMediaAccountScope())) {
          return { success: false, error: t('authAccountChanged') };
        }
        const skinTurn = turnIsPlan ? { mediaSelection: turnMediaSelection } : getSkinRuntimeController().prepareTurn({
          sessionId: options.sessionId,
          kitIds: options.kitIds,
          mediaSelection: turnMediaSelection,
          mediaGenerationEntitled: cachedMediaGenerationEntitled,
        });
        const { workflowKind, mediaSelection: normalizedMediaSelection } = skinTurn;
        bindSessionMediaTurn(options.sessionId, requestAccountScope, normalizedMediaSelection);

        if (hydratedContinueMediaReferences?.length) {
          setSessionMediaReferences(options.sessionId, hydratedContinueMediaReferences);
        } else {
          clearSessionMediaReferences(options.sessionId);
        }

        if (options.imageAttachments?.length) {
          console.log('[Cowork:ContinueSession] imageAttachments received via IPC:', {
            sessionId: options.sessionId,
            count: options.imageAttachments.length,
            details: options.imageAttachments.map(img => ({
              name: img.name,
              mimeType: img.mimeType,
              base64Length: img.base64Data?.length ?? 0,
            })),
          });
        }

        console.log(
          '[CoworkFirstResponseTiming] continue IPC dispatched to runtime.',
          `Session ${options.sessionId}.`,
          `Elapsed ${Date.now() - ipcStartedAtMs}ms.`,
        );
        if (options.editRequest) {
          if ([...pendingMediaTasks.values()].some(task => task.sessionId === options.sessionId)) {
            throw new Error(t('coworkEditBusy'));
          }
          const submission = reservation.prepare(getCurrentRemoteOwner, undefined, runtime.supportsLocalTurnEvidence());
          await runtime.editMessage(options.editRequest, {
            ...submission.options,
            submissionOwner: submissionOwner(requestAccountScope),
            checkAccount: () => {
              checkSubmissionAccount(requestAccountScope);
              if (captureEpoch !== getRemoteAccountEpoch() || !canViewCoworkSession(options.sessionId)) throw new Error(t('authAccountChanged'));
            },
            systemPrompt: continuationSystemPrompt,
            skipTodoUpdates: requestsNoTodoUpdates(options.systemPrompt),
            skillIds: options.runtimeSkillIds ?? options.activeSkillIds,
            messageSkillIds: options.activeSkillIds,
            kitIds: options.kitIds,
            kitReferences: options.kitReferences,
            resolvedKitCapabilities: options.resolvedKitCapabilities,
            imageAttachments,
            stagedAttachments: options.stagedAttachments,
            localMediaAttachments: options.localMediaAttachments,
            mediaSelection: normalizedMediaSelection,
            workflowKind,
            mediaReferences: hydratedContinueMediaReferences,
            selectedTextSnippets,
            browserAnnotations,
          });
          launched = true;
          return { success: true };
        }
        const previousUsage = getTaskUsageAnalytics().context(options.sessionId);
        if (preparation.signal.aborted) return { success: !execution?.commandId, cancelled: true };
        if (options.retryMessageId) {
          if (preparingContinuations.get(options.sessionId) !== preparation) return { success: false, error: t('coworkUnsentRetryUnavailable') };
          getRetryableUserMessage(coworkStoreInstance, options.sessionId, options.retryMessageId, submissionOwner(requestAccountScope));
        }
        assertRemoteExecutionPermit();
        const submission = reservation.prepare(getCurrentRemoteOwner, workbenchTurn?.requestId ?? retryRequestId ?? (options.submissionId ? desktopRequestId(options.submissionId) : undefined), runtime.supportsLocalTurnEvidence());
        const errorEpochBeforeContinue = coworkTurnErrorFallback.captureEpoch(options.sessionId);
        const completion = runtime
          .continueSession(options.sessionId, options.prompt, {
            submissionOwner: submissionOwner(requestAccountScope),
            checkAccount: reservation.tracksPrompt ? () => checkSubmissionAccount(requestAccountScope) : assertDispatchCurrent,
            ...submission.options,
            ...(workbenchTurn && { workbenchTurn, onAccepted: workbenchTurn.onAccepted }),
            fileBaseline: deferBaseline ? fileBaseline : undefined,
            skipInitialUserMessage: Boolean(retryRequestId),
            localMediaAttachments: options.localMediaAttachments,
            analytics: options.analytics,
            systemPrompt: continuationSystemPrompt,
            ...(options.collaborationMode === CoworkCollaborationMode.Plan || options.collaborationMode === CoworkCollaborationMode.Default
              ? { collaborationMode: options.collaborationMode }
              : {}),
            skipTodoUpdates: requestsNoTodoUpdates(options.systemPrompt),
            skillIds: options.runtimeSkillIds ?? options.activeSkillIds,
            messageSkillIds: options.activeSkillIds,
            kitIds: options.kitIds,
            kitReferences: options.kitReferences,
            resolvedKitCapabilities: options.resolvedKitCapabilities,
            imageAttachments,
            stagedAttachments: options.stagedAttachments,
            mediaSelection: normalizedMediaSelection,
            workflowKind,
            mediaReferences: hydratedContinueMediaReferences,
            selectedTextSnippets,
            browserAnnotations,
          });
        launched = true;
        void completion.catch(error => {
            console.error('[Cowork] continue error:', error);
            try {
              coworkTurnErrorFallback.emitFallback(options.sessionId, errorEpochBeforeContinue, error, {
                canViewSession: canViewCoworkSession,
                getSessionStatus: id => getCoworkStore().getSession(id, 0)?.status,
                updateSessionStatus: (id, status) => { getCoworkStore().updateSession(id, { status }); },
                isSessionActive: id => runtime.isSessionActive(id),
                sendStreamError: (id, errorMessage) => {
                  const windows = BrowserWindow.getAllWindows();
                  windows.forEach(win => {
                    if (win.isDestroyed()) return;
                    win.webContents.send(CoworkIpcChannel.StreamError, {
                      sessionId: id,
                      error: errorMessage,
                    });
                  });
                },
              });
            } catch (handlerError) {
              console.error(
                '[Cowork] failed to send error notification to renderer:',
                handlerError,
              );
            }
          });

        await submission.awaitAdmission(completion);
        await workbenchTurn?.wait(completion);
        const currentUsage = getTaskUsageAnalytics().context(options.sessionId);
        captureCompanionTask?.(currentUsage?.turnId !== previousUsage?.turnId ? currentUsage : undefined);
        const session = getCoworkStore().getSession(options.sessionId);
        return { success: true, session };
      } catch (error) {
        if (currentRemoteExecution()?.commandId) throw error;
        console.error('[Cowork] failed to continue session:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to continue session',
        };
      } finally {
        if (localReservation && !launched) {
          try { getCoworkStore().remote.settleUndispatchedRun(localReservation.sessionId, localReservation.runId); }
          catch (error) { console.warn('[Cowork] Run requires recovery', error); }
        }
        if (preparingContinuations.get(options.sessionId) === preparation) preparingContinuations.delete(options.sessionId);
      }
    };

  const submitStart = (options: Parameters<typeof startCoworkSession>[0], senderId?: number) => {
    if (!currentRemoteExecution()?.commandId && !isAuthGateBlocked()) {
      ensureNewSessionAgentCloudSync(
        buildAgentCloudSyncOptInDeps(),
        options.agentId,
        getCurrentRemoteOwner(),
      );
    }
    return remoteSessionCommands!.submit(options, true, input => startCoworkSession(input, senderId));
  };
  const submitContinue = (options: Parameters<typeof continueCoworkSession>[0], senderId?: number, turn?: WorkbenchSubmission) =>
    remoteSessionCommands!.submit(options, false, input => continueCoworkSession(input, senderId, turn));
  ipcMain.handle(CoworkIpcChannel.SessionStart, (event, options) => submitStart(options, event.sender.id));
  ipcMain.handle(CoworkIpcChannel.SessionContinue, (event, options) => submitContinue({ ...options, editRequest: undefined }, event.sender.id));


  registerCoworkMessageEditHandlers(ipcMain, {
    captureAccount: () => captureCoworkPermissionAccount(),
    canRead: canViewCoworkSession,
    getStore: getCoworkStore,
    getRuntime: getCoworkEngineRouter,
    isRemoteManaged: sessionId => Boolean(getIMGatewayManager()?.getIMStore()?.getSessionMappingByCoworkSessionId(sessionId)),
    hasPendingMedia: sessionId => [...pendingMediaTasks.values()].some(task => task.sessionId === sessionId),
    resolveImageEdit: (sessionId, requestId) => {
      try {
        return imageEditing.resolve(sessionId, requestId);
      } catch {
        return undefined;
      }
    },
    fitImage: fitImageBytesForModel,
    ...buildMessageEditAttachmentDeps(),
    resend: (event, request, prepared) => submitContinue({
      ...prepared,
      sessionId: request.sessionId,
      prompt: request.prompt,
      activeSkillIds: prepared.messageSkillIds,
      runtimeSkillIds: prepared.skillIds,
      editRequest: request,
    }, event.sender.id),
  });

  ipcMain.handle(CoworkIpcChannel.SubmitBtw, async (
    _event,
    options: CoworkBtwSubmitRequest,
  ): Promise<CoworkBtwSubmitResponse> => {
    const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
    const question = typeof options?.question === 'string'
      ? normalizeCoworkBtwQuestion(options.question)
      : '';
    const runId = typeof options?.runId === 'string' ? options.runId.trim() : '';
    if (!sessionId || !question || !runId) {
      return {
        success: false,
        runId,
        error: t('coworkBtwRequestRequired'),
      };
    }
    if (
      sessionId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || runId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
    ) {
      return {
        success: false,
        runId: runId.slice(0, COWORK_BTW_IDENTIFIER_MAX_CHARS),
        error: t('coworkBtwInvalidIdentifier'),
      };
    }
    if (/[\r\n]/.test(question)) {
      return {
        success: false,
        runId,
        error: t('coworkBtwSingleLine'),
      };
    }
    try {
      const checkAccess = () => getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      checkAccess();
      console.debug(
        '[CoworkBtw] side-question IPC received.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        `Question chars ${question.length}.`,
      );
      // A side question runs on the session's model like a turn of its own.
      const engineStatus = await ensureOpenClawRunningForCowork({
        taskModelRef: resolveCoworkTurnModelRef({ sessionId }),
      });
      if (engineStatus.phase !== 'running') {
        return {
          ...getEngineNotReadyResponse(engineStatus),
          runId,
        };
      }
      const runtime = getCoworkEngineRouter();
      if (!runtime.submitBtw) {
        return {
          success: false,
          runId,
          error: t('coworkBtwUnavailable'),
        };
      }
      checkAccess();
      const result = await runtime.submitBtw(sessionId, question, runId);
      console.debug(
        '[CoworkBtw] side-question IPC completed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        `Success ${result.success ? 'yes' : 'no'}.`,
      );
      return result;
    } catch (error) {
      console.error(
        '[CoworkBtw] side-question IPC failed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        error,
      );
      return {
        success: false,
        runId,
        error: error instanceof Error ? error.message : t('coworkBtwSubmitFailed'),
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.AbortBtw, async (
    _event,
    options: CoworkBtwAbortRequest,
  ): Promise<CoworkBtwAbortResponse> => {
    const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
    const runId = typeof options?.runId === 'string' ? options.runId.trim() : '';
    if (
      !sessionId
      || !runId
      || sessionId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
      || runId.length > COWORK_BTW_IDENTIFIER_MAX_CHARS
    ) {
      return {
        success: false,
        aborted: false,
        runId: runId.slice(0, COWORK_BTW_IDENTIFIER_MAX_CHARS),
        error: t('coworkBtwInvalidIdentifier'),
      };
    }

    try {
      const checkAccess = () => getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      checkAccess();
      console.debug(
        '[CoworkBtw] side-question stop IPC received.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
      );
      const runtime = getCoworkEngineRouter();
      if (!runtime.abortBtw) {
        return {
          success: false,
          aborted: false,
          runId,
          error: t('coworkBtwUnavailable'),
        };
      }
      checkAccess();
      const result = await runtime.abortBtw(sessionId, runId);
      console.debug(
        '[CoworkBtw] side-question stop IPC completed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        `Aborted ${result.aborted ? 'yes' : 'no'}.`,
      );
      return result;
    } catch (error) {
      console.error(
        '[CoworkBtw] side-question stop IPC failed.',
        `Session ${sessionId}.`,
        `Run ${runId}.`,
        error,
      );
      return {
        success: false,
        aborted: false,
        runId,
        error: t('coworkBtwStopFailed'),
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.SubmitSteer, async (
    _event,
    options: CoworkSteerRequest,
  ) => {
    const clientSteerId = typeof options?.clientSteerId === 'string' && options.clientSteerId.trim()
      ? options.clientSteerId.trim()
      : `steer-${Date.now()}`;
    try {
      const requestAccountScope = getCurrentMediaAccountScope();
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const text = typeof options?.text === 'string' ? options.text.trim() : '';
      const selectedTextSnippets = normalizeSelectedTextSnippetsForIpc(options?.selectedTextSnippets);
      const browserAnnotations = normalizeBrowserAnnotationBatches(options?.browserAnnotations);
      const images = validateCoworkImageAttachmentsForRuntime(options?.imageAttachments);
      if (images.ok === false) throw new Error(images.error);
      if (!sessionId || !(text || options.imageAttachments?.length || options.stagedAttachments?.length
        || selectedTextSnippets.length || browserAnnotations.length)) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.EmptyInput,
          error: 'Session id and steer input are required.',
        };
      }
      const epoch = getRemoteAccountEpoch();
      const checkAccess = () => {
        if (epoch !== getRemoteAccountEpoch()) throw new Error(t('authAccountChanged'));
        getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      };
      checkAccess();
      const requestTurnAccountScope = resolveMediaTurnAccountScopeForSession(sessionId);
      if (!isMediaAccountScopeSnapshotCurrent(
        requestAccountScope,
        requestTurnAccountScope,
      )) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeRejected,
          error: t('mediaTaskAccountMismatch'),
        };
      }
      console.debug(
        '[CoworkSteer] steer IPC received.',
        `Session ${sessionId}.`,
        `Client steer ${clientSteerId}.`,
        `Chars ${text.length}.`,
      );

      const engineStatus = await ensureOpenClawRunningForCowork({ joinsActiveTurn: true });
      if (engineStatus.phase !== 'running') {
        return {
          ...getEngineNotReadyResponse(engineStatus),
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeRejected,
        };
      }
      if (
        !isMediaAccountScopeSnapshotCurrent(
          requestAccountScope,
          getCurrentMediaAccountScope(),
        )
        || !isMediaAccountScopeSnapshotCurrent(
          requestTurnAccountScope,
          resolveMediaTurnAccountScopeForSession(sessionId),
        )
      ) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeRejected,
          error: t('authAccountChanged'),
        };
      }

      const runtime = getCoworkEngineRouter();
      if (!runtime.submitSteer) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeUnsupported,
          error: 'Steer is not supported by the current runtime.',
        };
      }

      checkAccess();
      const content = {
        imageAttachments: getCoworkImageOriginals().retain(sessionId, options.imageAttachments),
        stagedAttachments: options.stagedAttachments,
        selectedTextSnippets,
        browserAnnotations,
      };
      const result = await runtime.submitSteer(sessionId, text, clientSteerId, {
        content,
        activeOnly: options.activeOnly,
        checkAccess,
        submitContinuation: async () => {
          const submission = await submitContinue({ ...content, sessionId, prompt: text, submissionId: clientSteerId }, _event.sender.id);
          if (!submission.success) throw new Error(submission.error || t('remoteExecutionFailed'));
        },
      });
      checkAccess();
      if (!isMediaAccountScopeSnapshotCurrent(
        requestAccountScope,
        getCurrentMediaAccountScope(),
      )) {
        return {
          success: false,
          status: CoworkSteerStatus.Rejected,
          clientSteerId,
          reason: CoworkSteerRejectReason.RuntimeRejected,
          error: t('authAccountChanged'),
        };
      }
      console.debug(
        '[CoworkSteer] steer IPC completed.',
        `Session ${sessionId}.`,
        `Client steer ${clientSteerId}.`,
        `Status ${result.status}.`,
        `Reason ${result.reason ?? 'none'}.`,
      );
      return result;
    } catch (error) {
      console.error('[CoworkSteer] steer IPC failed:', error);
      return {
        success: false,
        status: CoworkSteerStatus.Rejected,
        clientSteerId,
        reason: CoworkSteerRejectReason.Unknown,
        error: error instanceof Error ? error.message : 'Failed to submit steer input',
      };
    }
  });

  registerCoworkModeHandlers({
    ipcMain,
    getRemoteAccountEpoch,
    canViewCoworkSession,
    reconcileLocalMode: sessionId => remoteSessionCommands?.reconcileLocalMode(sessionId),
    assertLocalModeAccess: (sessionId, allowRunning) => {
      const store = getCoworkStore().remote;
      store.assertActor(sessionId, getCurrentRemoteOwner());
      if (remoteSessionCommands) {
        remoteSessionCommands.assertLocalGoalAvailable(sessionId, allowRunning);
      } else {
        store.assertNoDeletionEffect(sessionId);
        if (store.activeDecisionRun(sessionId) || store.get(`inputFence:${sessionId}`)) {
          throw new Error(t('coworkSessionCommandBusy'));
        }
      }
    },
    getStoredGoal: (sessionId: string) => getCoworkStore().getSession(sessionId, 0)?.goal ?? null,
    ensureEngineRunning: (sessionId: string) => ensureOpenClawRunningForCowork({
      taskModelRef: resolveCoworkTurnModelRef({ sessionId }),
    }),
    getEngineNotReadyResponse: (status) => getEngineNotReadyResponse(status as Parameters<typeof getEngineNotReadyResponse>[0]),
    getRuntime: () => getCoworkEngineRouter(),
  });

  const reviewSources = new WorkspaceReviewSourceStore(sessionId => canViewCoworkSession(sessionId)
    ? getCoworkStore().getSession(sessionId, 0)?.cwd : undefined);
  const scopedReviews = new ScopedReviewStore(sessionId => canViewCoworkSession(sessionId)
    ? getCoworkStore().getSession(sessionId, 0)?.cwd : undefined);
  ipcMain.handle(ReviewIpc.Read, async (_event, input: ReviewScopeRequest) => {
    if (!input || typeof input.sessionId !== 'string' || !Object.values(ReviewScope).includes(input.scope)) return null;
    if (!canViewCoworkSession(input.sessionId)) return null;
    const accountScope = getCurrentMediaAccountScope();
    const session = getCoworkStore().getSession(input.sessionId, 0);
    if (!session) return null;
    const result = input.scope === ReviewScope.Repository
      ? buildWorkspaceChangesArtifact(input.sessionId, t('coworkWorkspaceChangesTitle'), await readEnvironmentSnapshot(session.cwd))
      : await scopedReviews.create(input);
    return isMediaAccountScopeSnapshotCurrent(accountScope, getCurrentMediaAccountScope())
      && canViewCoworkSession(input.sessionId) ? result : null;
  });
  ipcMain.handle(ReviewIpc.Source, async (_event, input: ReviewSourceRequest) => {
    if (typeof input?.artifactId !== 'string' || typeof input.sessionId !== 'string' || !canViewCoworkSession(input.sessionId)) return null;
    const accountScope = getCurrentMediaAccountScope();
    const result = isScopedReview(input.artifactId)
      ? await scopedReviews.readSource(input)
      : await reviewSources.read(input);
    return isMediaAccountScopeSnapshotCurrent(accountScope, getCurrentMediaAccountScope())
      && canViewCoworkSession(input.sessionId) ? result : null;
  });

  ipcMain.handle(
    CoworkIpcChannel.RefreshTurnUsage,
    async (_event, options: { sessionId?: unknown; messageId?: unknown } | undefined) => {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const messageId = typeof options?.messageId === 'string' ? options.messageId.trim() : '';
      if (!sessionId || !messageId || !canViewCoworkSession(sessionId)) return null;
      const accountEpoch = getRemoteAccountEpoch();
      const hasAccess = () => accountEpoch === getRemoteAccountEpoch() && canViewCoworkSession(sessionId);
      const mainResult = await coworkTurnUsageService?.refresh(sessionId, messageId);
      if (!hasAccess()) return null;
      if (mainResult) return mainResult;
      const sideChatStore = dshBootstrap?.sideChatStore;
      const message = sideChatStore?.findMessageById(messageId);
      if (!message || sideChatStore?.getSideChatSummary(message.sideChatId)?.parentSessionId !== sessionId) return null;
      const result = await sideChatTurnUsageService?.refresh(message.sideChatId, messageId);
      return hasAccess() ? result ?? null : null;
    },
  );

  registerDesktopStop({
    canAccessStore: canAccessCoworkIpcStore,
    store: getCoworkStore, runtime: getCoworkEngineRouter, bootstrap: () => dshBootstrap,
    owner: getCurrentRemoteOwner, epoch: getRemoteAccountEpoch, sender: () => mainWindow?.webContents,
    pause: sessionId => {
      preparingContinuations.get(sessionId)?.abort();
      remoteSessionCommands?.cancelPendingFollowUp(sessionId);
    },
  });

  ipcMain.handle(CoworkIpcChannel.MarkSessionViewed, async (event, sessionId: string, syncHistory?: boolean) => {
    try {
      getCoworkStore().remote.assertHistoryReader(sessionId, getCurrentRemoteOwner());
      if (syncHistory === true && event.sender === mainWindow?.webContents) {
        const bootstrap = dshBootstrap;
        void bootstrap?.externalSessionSync?.reconcileByCoworkSessionId(sessionId,
          id => bootstrap.previewWorkbench.takeOpeningSequence(id))
          .catch(error => console.debug('[CoworkIPC] Viewed DSH session catch-up skipped:', error));
      }
      getDesktopNotificationManager().markSessionViewed(sessionId);
      if (event.sender.id === mainWindow?.webContents.id) desktopCompanionManager?.markSessionViewed(sessionId);
      return { success: true };
    } catch (error) {
      console.warn(`[DesktopNotification] failed to mark session ${sessionId} viewed:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to mark session viewed',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.SetActiveSession, async (event, sessionId: string | null) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender.id !== mainWindow.webContents.id) {
      return { success: false, error: 'Unknown renderer' };
    }
    try {
      if (sessionId) getCoworkStore().remote.assertHistoryReader(sessionId, getCurrentRemoteOwner());
      getDesktopNotificationManager().setActiveSession(
        typeof sessionId === 'string' && sessionId ? sessionId : null,
      );
      return { success: true };
    } catch (error) {
      console.warn('[DesktopNotification] failed to update active session:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update active session',
      };
    }
  });

  ipcMain.handle(
    CoworkIpcChannel.SeedNewUserWelcomeTask,
    async (_event, options: { title?: string; content?: string }) => {
      try {
        const title = options.title?.trim();
        const content = options.content?.trim();
        if (!title || !content) {
          return { success: false, error: 'Missing new user welcome task content' };
        }
        if (content.length > NEW_USER_WELCOME_CONTENT_MAX_LENGTH) {
          return { success: false, error: 'New user welcome task content is too long' };
        }

        const existingSessionId = getStore().get<string>(NEW_USER_WELCOME_SESSION_ID_STORE_KEY);
        if (existingSessionId) {
          const coworkStoreInstance = getCoworkStore();
          const existingSession = coworkStoreInstance.getSession(existingSessionId);
          if (existingSession && canViewCoworkSession(existingSessionId)) {
            coworkStoreInstance.remote.assertActor(existingSessionId, getCurrentRemoteOwner());
            if (existingSession.title !== title) {
              coworkStoreInstance.updateSession(existingSessionId, { title }, { touchUpdatedAt: false });
            }
            const normalizedExistingSession = existingSession.title === title
              ? existingSession
              : { ...existingSession, title };
            console.debug(`[Onboarding] reused seeded new user welcome task session=${existingSessionId}`);
            return { success: true, session: normalizedExistingSession, created: false };
          }
          console.warn(
            `[Onboarding] stored new user welcome task session was missing; session=${existingSessionId}`,
          );
        }

        const coworkStoreInstance = getCoworkStore();
        const config = coworkStoreInstance.getConfig();
        const cwd = resolveSessionWorkingDirectory({ agentId: 'main' });
        const session = coworkStoreInstance.createSession(
          title,
          cwd,
          config.systemPrompt,
          config.executionMode || 'local',
          [],
          'main',
          '',
          { owner: getCurrentRemoteOwner() },
        );
        coworkStoreInstance.addMessage(session.id, {
          type: 'assistant',
          content,
          metadata: {
            kind: CoworkOnboardingMessageKind.NewUserWelcome,
          },
        });
        coworkStoreInstance.updateSession(session.id, { status: 'completed' });
        getStore().set(NEW_USER_WELCOME_SESSION_ID_STORE_KEY, session.id);

        const sessionWithMessages = coworkStoreInstance.getSession(session.id) || session;
        console.log(`[Onboarding] seeded new user welcome task session=${session.id}`);
        return { success: true, session: sessionWithMessages, created: true };
      } catch (error) {
        console.warn('[Onboarding] failed to seed new user welcome task:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to seed new user welcome task',
        };
      }
    },
  );

  ipcMain.handle(CoworkIpcChannel.OpenSessionFromNotificationReady, async event => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender.id !== mainWindow.webContents.id) {
      console.warn('[DesktopNotification] ignored notification open readiness from an unknown renderer');
      return { success: false, error: 'Unknown renderer' };
    }

    isOpenSessionFromNotificationReady = true;
    console.log('[DesktopNotification] renderer is ready to open sessions from notifications');
    flushOpenSessionFromNotification();
    return { success: true };
  });

  ipcMain.handle(CoworkIpcChannel.DeleteSession, async (_event, sessionId: string) => {
    let release: (() => void) | null = null;
    try {
      getCoworkStore().remote.assertHistoryReader(sessionId, getCurrentRemoteOwner());
      release = ownershipOperationGate.tryAcquire({
        agentIds: [], sessionIds: [sessionId],
      });
      if (!release) throw new Error(t('ownershipOperationBusy'));
      await getSessionDeletionService().deleteLocal(sessionId);
      return { success: true };
    } catch (error) {
      console.warn('[SessionDeletion] Local task deletion failed', { sessionId }, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete session',
      };
    } finally { release?.(); }
  });

  ipcMain.handle(CoworkIpcChannel.DeleteSessions, async (_event, sessionIds: string[]) => {
    let release: (() => void) | null = null;
    try {
      sessionIds.forEach(sessionId => getCoworkStore().remote.assertHistoryReader(sessionId, getCurrentRemoteOwner()));
      release = ownershipOperationGate.tryAcquire({
        agentIds: [], sessionIds,
      });
      if (!release) throw new Error(t('ownershipOperationBusy'));
      await getSessionDeletionService().deleteLocalBatch(sessionIds);
      return { success: true };
    } catch (error) {
      console.warn('[SessionDeletion] Local batch deletion failed', { count: sessionIds.length }, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to batch delete sessions',
      };
    } finally { release?.(); }
  });

  ipcMain.handle(
    CoworkIpcChannel.PinSession,
    async (_event, options: { sessionId: string; pinned: boolean }) => {
      try {
        const coworkStoreInstance = getCoworkStore();
        const actor = getCurrentRemoteOwner();
        if (options.pinned) {
          coworkStoreInstance.remote.assertActor(options.sessionId, actor);
        } else {
          coworkStoreInstance.remote.assertHistoryReader(options.sessionId, actor);
        }
        const pinOrder = coworkStoreInstance.setSessionPinned(options.sessionId, options.pinned);
        return { success: true, pinOrder };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update session pin',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.RenameSession,
    async (_event, options: { sessionId: string; title: string }) => {
      try {
        const title = options.title.trim();
        if (!title) {
          return { success: false, error: 'Title is required' };
        }
        const coworkStoreInstance = getCoworkStore();
        coworkStoreInstance.remote.assertActor(options.sessionId, getCurrentRemoteOwner());
        sessionTitleGenerator.cancel(options.sessionId);
        coworkStoreInstance.updateSession(options.sessionId, { title }, { touchUpdatedAt: false });
        reportUsageSessionTitle(options.sessionId);
        dshBootstrap?.syncSessionTitleToDsh(options.sessionId, title);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to rename session',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.ForkSession,
    async (
      _event,
      options?: {
        sessionId: string;
        forkedFromMessageId?: string | null;
        title?: string;
      },
    ) => {
      let release: (() => void) | null = null;
      let discardUnboundFork: (() => Promise<void>) | undefined;
      try {
        const sessionId = options?.sessionId?.trim();
        if (!sessionId) {
          return { success: false, error: 'Session id is required' };
        }

        const runtime = getCoworkEngineRouter();
        const coworkStoreInstance = getCoworkStore();
        coworkStoreInstance.remote.assertActor(sessionId, getCurrentRemoteOwner());
        const sourceSession = coworkStoreInstance.getSession(sessionId);
        if (!sourceSession) {
          console.warn('[CoworkFork] fork request referenced a missing session');
          return { success: false, error: 'Session not found' };
        }
        const generation = `${ownershipAccountEpoch}:${authAccountGeneration}`;
        const assertCurrent = () => {
          if (generation !== `${ownershipAccountEpoch}:${authAccountGeneration}`) throw new Error(t('authAccountChanged'));
          coworkStoreInstance.remote.assertActor(sessionId, getCurrentRemoteOwner());
        };
        release = ownershipOperationGate.beginOperation({ agentIds: [sourceSession.agentId || AgentId.Main], sessionIds: [sessionId] });
        if (!release) throw new Error(t('ownershipOperationBusy'));
        if (sourceSession.status === 'running' || runtime.isSessionActive(sessionId)) {
          console.warn('[CoworkFork] fork request was rejected because the session is still running');
          return { success: false, error: 'Please stop the current task before forking it.' };
        }

        const forkedFromMessageId = options?.forkedFromMessageId?.trim() || null;
        const forkedFromTimestamp = forkedFromMessageId
          ? coworkStoreInstance.getMessageTimestamp(sessionId, forkedFromMessageId)
          : null;
        const forkContextMessages: CoworkForkContextMessage[] = [];
        const compactionSummary = await runtime.getForkCompactionSummary(
          sessionId,
          forkedFromTimestamp ?? undefined,
        );
        assertCurrent();
        if (compactionSummary) {
          forkContextMessages.push({
            content: compactionSummary.summary,
            metadata: {
              kind: CoworkSystemMessageKind.ForkCompactionSummary,
              sourceSessionId: sessionId,
              sourceSessionKey: compactionSummary.sessionKey,
              checkpointId: compactionSummary.checkpointId ?? null,
              checkpointReason: compactionSummary.reason ?? null,
              checkpointCreatedAt: compactionSummary.createdAt ?? null,
              tokensBefore: compactionSummary.tokensBefore ?? null,
              tokensAfter: compactionSummary.tokensAfter ?? null,
              truncated: compactionSummary.truncated === true,
            },
          });
          console.log(`[CoworkFork] attached a compaction summary bridge from source session ${sessionId}`);
        }

        const selected = forkedFromMessageId
          ? coworkStoreInstance.getMessage(sessionId, forkedFromMessageId)?.metadata : undefined;
        const atSeq = selected?.dshSessionId && selected.dshSessionId === sourceSession.claudeSessionId
          ? selected.seq : undefined;
        // An omitted native boundary means the parent's latest turn. Old and inherited
        // messages without a position in this log must use the copied local prefix.
        const finishForkBinding = (!forkedFromMessageId || atSeq !== undefined)
          ? dshBootstrap?.externalSessionSync?.beginPendingBinding(sourceSession.claudeSessionId ?? '')
          : undefined;
        let session: ReturnType<typeof coworkStoreInstance.forkSession>;
        try {
          const forkedDsh = (!forkedFromMessageId || atSeq !== undefined)
            ? await runtime.forkDshSession(sessionId, atSeq, assertCurrent).catch((error: unknown): null => {
              console.warn('[CoworkFork] Could not fork the native session at the selected boundary', error);
              return null;
            }) : null;
          discardUnboundFork = forkedDsh?.discard;
          assertCurrent();
          session = coworkStoreInstance.runSessionTransaction(() => {
            const fork = coworkStoreInstance.forkSession({
              sourceSessionId: sessionId,
              forkMode: CoworkForkMode.Conversation,
              forkedFromMessageId,
              title: options?.title,
              contextMessages: forkContextMessages,
            });
            if (forkedDsh?.storedSessionId) {
              coworkStoreInstance.updateSession(fork.id, { claudeSessionId: forkedDsh.storedSessionId }, { touchUpdatedAt: false });
              fork.claudeSessionId = forkedDsh.storedSessionId;
            }
            return fork;
          });
          if (forkedDsh?.dshSessionId) {
            dshBootstrap?.externalSessionSync?.recordLocalBinding(session.id, forkedDsh.dshSessionId);
          }
          discardUnboundFork = undefined;
        } finally {
          if (discardUnboundFork) {
            const discard = discardUnboundFork;
            discardUnboundFork = undefined;
            void discard().catch(error => console.warn('[CoworkFork] Could not discard unbound native fork', error));
          }
          finishForkBinding?.();
        }
        console.log(`[CoworkFork] created local conversation fork ${session.id} successfully`);
        return { success: true, session };
      } catch (error) {
        console.error('[CoworkFork] failed to fork session:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to fork session',
        };
      } finally {
        release?.();
        void discardUnboundFork?.().catch(error => console.warn('[CoworkFork] Could not discard unbound native fork', error));
      }
    },
  );

  registerCoworkHistoryRecoveryHandler(
    getCoworkStore,
    getCurrentRemoteOwner,
    getRemoteAccountEpoch,
    resolveAgentDefaultWorkingDirectory,
    () => mainWindow?.webContents,
    () => dshBootstrap,
    {
      tryAcquireSession: sessionId => ownershipOperationGate.tryAcquire({ agentIds: [], sessionIds: [sessionId] }),
      onSessionRestored: notifyHistoryAccessChanged,
    },
  );
  registerRecoveredSteers(getCoworkStore, getCurrentRemoteOwner, getRemoteAccountEpoch, () => mainWindow?.webContents,
    {
      ...buildMessageEditAttachmentDeps(),
      discard: ids => getAttachmentStageService().discardMany(ids),
      canAccessStore: canAccessCoworkIpcStore,
    });

  ipcMain.handle(CoworkIpcChannel.GetSession, async (event, sessionId: string, options?: { awaitRecovery?: boolean; preferLocalHistory?: boolean }) => {
    try {
      const sync = dshBootstrap?.externalSessionSync;
      const local = options?.preferLocalHistory === true && !options.awaitRecovery && event.sender === mainWindow?.webContents
        ? readWorkbenchHistory(getCoworkStore(), sessionId, sync, getCurrentRemoteOwner(), getRemoteAccountEpoch()) : undefined;
      try {
        if (!local) await sync?.reconcileByCoworkSessionId(sessionId);
      } catch (reconcileError) {
        console.debug('[CoworkIPC] External DSH session catch-up skipped:', reconcileError);
      }
      const store = getCoworkStore();
      const readOnly = store.remote.assertHistoryReader(sessionId, getCurrentRemoteOwner());
      // Opening history must not wait for remote transport or even a degraded local Gateway.
      if (!readOnly && !isQuitting && !isDataMigrationRestoreInProgress) {
        const recovery = remoteSessionCommands?.reconcileSession(sessionId).catch(() => false);
        if (options?.awaitRecovery === true) {
          await recovery;
          store.remote.assertActor(sessionId, getCurrentRemoteOwner());
        }
      }
      const session = local ?? store.getSession(sessionId);
      if (session) {
        console.log(
          `[CoworkIPC] loaded session ${sessionId}; returned ${session.messages.length} of ${session.totalMessages} messages from offset ${session.messagesOffset}.`,
        );
      } else {
        console.warn(`[CoworkIPC] session ${sessionId} was not found during load.`);
      }
      const owner = getCurrentRemoteOwner();
      const epoch = getRemoteAccountEpoch();
      return {
        success: true,
        ...(local && { syncHistoryOnView: true }),
        session: session && {
          ...session,
          readOnlyHistory: readOnly,
          readOnlyRestoreToken: readOnly ? readOnlyRestoreToken(store, session, owner, epoch) : undefined,
          legacyContinuationToken: readOnly ? undefined : legacyContinuationToken(store, session.id, owner, epoch),
          historyRecoveryToken: readOnly ? undefined : historyRecoveryToken(store, session, owner, epoch, coworkEngineRouter?.isSessionActive(sessionId)),
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get session',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.IsSessionRemoteManaged, async (_event, sessionId: string) => {
    try {
      getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      const mapping = getIMGatewayManager()
        ?.getIMStore()
        ?.getSessionMappingByCoworkSessionId(sessionId);
      return { success: true, remoteManaged: !!mapping };
    } catch (error) {
      return {
        success: false,
        remoteManaged: false,
        error: error instanceof Error ? error.message : 'Failed to check remote managed session',
      };
    }
  });

  ipcMain.handle(
    CoworkIpcChannel.ListSessions,
    async (
      _event,
      options?: CoworkSessionListOptions,
    ) => {
      try {
        const limit = options?.limit ?? COWORK_SESSION_PAGE_SIZE;
        const offset = options?.offset ?? 0;
        const agentId = options?.agentId;
        const searchQuery = options?.searchQuery?.trim() ?? '';
        const pinnedFirst = options?.pinnedFirst;
        const store = getCoworkStore();
        const startedAt = searchQuery ? Date.now() : 0;
        const { sessions, total } = store.listVisibleSessionPage(
          { query: searchQuery, limit, offset, agentId, agentSidebar: options?.agentSidebar === true },
          getCurrentRemoteOwner(), searchQuery ? true : pinnedFirst,
        );
        if (searchQuery) {
          console.debug(
            `[CoworkIPC] searched sessions; query length ${searchQuery.length}, returned ${sessions.length} of ${total} from offset ${offset} in ${Date.now() - startedAt}ms.`,
          );
        }
        return { success: true, sessions, hasMore: offset + sessions.length < total };
      } catch (error) {
        console.error('[CoworkIPC] failed to list sessions:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list sessions',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.GetSessionMessages,
    async (_event, options: {
      sessionId: string;
      limit?: number;
      offset?: number;
    }) => {
      try {
        getCoworkStore().remote.assertHistoryReader(options.sessionId, getCurrentRemoteOwner());
        const { sessionId, limit = COWORK_MESSAGE_PAGE_SIZE, offset = 0 } = options;
        const store = getCoworkStore();
        const total = store.countSessionMessages(sessionId);
        const messages = store.getPagedSessionMessages(sessionId, limit, offset);
        console.log(
          `[CoworkIPC] loaded message page for session ${sessionId}; returned ${messages.length} of ${total} messages from offset ${offset} with limit ${limit}.`,
        );
        const leadingTurn = offset > 0 && messages.length > 0
          ? store.getTurnContextAt(sessionId, offset)
          : null;
        return {
          success: true,
          messages,
          offset,
          total,
          leadingTurnStartTimestamp: leadingTurn?.startTimestamp ?? null,
          leadingTurnUsage: leadingTurn?.usageAnchor ?? null,
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to get session messages',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.ListFilteredSessions,
    async (_event, query: CoworkSessionFilterQuery) => {
      try {
        const startedAt = Date.now();
        const sessions = getCoworkStore().listFilteredSessions({
          statuses: Array.isArray(query?.statuses) ? query.statuses : undefined,
          sessionIds: Array.isArray(query?.sessionIds) ? query.sessionIds : undefined,
          updatedSince: typeof query?.updatedSince === 'number' ? query.updatedSince : undefined,
          showScheduled: query?.showScheduled !== false,
          pinnedOnly: query?.pinnedOnly === true ? true : undefined,
          limit: typeof query?.limit === 'number' ? query.limit : undefined,
        }, getCurrentRemoteOwner());
        console.debug(
          `[CoworkIPC] listed filtered sessions; statuses=${query?.statuses?.length ?? 0}, `
          + `ids=${query?.sessionIds?.length ?? 0}, since=${query?.updatedSince ?? 'none'}, `
          + `returned ${sessions.length} in ${Date.now() - startedAt}ms.`,
        );
        return { success: true, sessions };
      } catch (error) {
        console.error('[CoworkIPC] failed to list filtered sessions:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list filtered sessions',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.SearchSessionContent,
    async (_event, options: { query: string; limit?: number; agentId?: string }) => {
      try {
        const query = typeof options?.query === 'string' ? options.query.trim() : '';
        const requestedLimit = options?.limit ?? 50;
        const limit = Number.isFinite(requestedLimit)
          ? Math.max(1, Math.min(100, Math.floor(requestedLimit)))
          : 50;
        const startedAt = Date.now();
        const results = getCoworkStore().searchSessionContent({
          query,
          limit,
          agentId: options?.agentId,
        }, getCurrentRemoteOwner());
        console.debug(
          `[CoworkIPC] searched session content; query length ${query.length}, `
          + `returned ${results.length} sessions in ${Date.now() - startedAt}ms.`,
        );
        return { success: true, results };
      } catch (error) {
        console.error('[CoworkIPC] failed to search session content:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to search session content',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.GetSessionSearchMessages,
    async (_event, options: {
      sessionId: string;
      limit?: number;
      offset?: number;
      cursor?: CoworkSearchMessageCursor;
      knownTotal?: number;
    }) => {
      try {
        getCoworkStore().remote.assertHistoryReader(options.sessionId, getCurrentRemoteOwner());
        const requestedLimit = options?.limit ?? COWORK_SEARCH_MESSAGE_PAGE_SIZE;
        const limit = Number.isFinite(requestedLimit)
          ? Math.max(1, Math.min(COWORK_SEARCH_MESSAGE_PAGE_MAX_SIZE, Math.floor(requestedLimit)))
          : COWORK_SEARCH_MESSAGE_PAGE_SIZE;
        const requestedOffset = options?.offset ?? 0;
        const offset = Number.isFinite(requestedOffset)
          ? Math.max(0, Math.floor(requestedOffset))
          : 0;
        const page = getCoworkStore().getSessionSearchMessagePage(
          options.sessionId,
          limit,
          offset,
          options.cursor,
          options.knownTotal,
        );
        console.debug(
          `[CoworkIPC] loaded lightweight search page for session ${options.sessionId}; `
          + `returned ${page.messages.length} searchable messages while advancing `
          + `from offset ${page.offset} to ${page.nextOffset} of ${page.total}.`,
        );
        return { success: true, ...page };
      } catch (error) {
        console.error('[CoworkIPC] failed to load lightweight conversation search page:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to get conversation search messages',
        };
      }
    },
  );

  ipcMain.handle(CoworkIpcChannel.GetSessionMessageRailIndex, async (_event, sessionId: string) => {
    try {
      getCoworkStore().remote.assertHistoryReader(sessionId, getCurrentRemoteOwner());
      const store = getCoworkStore();
      const items = store.getSessionMessageRailIndex(sessionId);
      console.log(
        `[CoworkIPC] loaded message rail index for session ${sessionId}; returned ${items.length} items.`,
      );
      return { success: true, items };
    } catch (error) {
      console.error('[CoworkIPC] failed to load message rail index:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get session message rail index',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.GetSessionContextUsage, async (_event, sessionId: string) => {
    try {
      getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      const actor = getCurrentRemoteOwner();
      const usage = await getCoworkEngineRouter().getContextUsage(sessionId);
      if (actor !== null && !sameOwner(actor, getCurrentRemoteOwner())) throw new Error('Account changed');
      getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      return {
        success: true,
        usage,
        source: usage ? CoworkContextUsageSource.Live : CoworkContextUsageSource.Unavailable,
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get context usage',
        reason: CoworkContextUsageFailureReason.GatewayError,
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.CompactSessionContext, async (_event, sessionId: string, startedAt?: number) => {
    try {
      getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      const result = await getCoworkEngineRouter().compactContext(sessionId, Number.isFinite(startedAt) ? startedAt : undefined);
      return { success: true, ...result };
    } catch (error) {
      console.warn(`[CoworkIPC] manual context compaction failed for session ${sessionId}:`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to compact context',
      };
    }
  });

  const resolveAgentWorkspacePath = (agentId: string): string => {
    return getDshBootstrap().memoryService.getAgentWorkspaceDir(agentId || AgentId.Main);
  };

  const resolveExistingAgentWorkspacePath = (agentId?: string): string => {
    const normalizedAgentId = agentId?.trim() || AgentId.Main;
    if (normalizedAgentId !== AgentId.Main && getAgentManager().getAgent(normalizedAgentId) === null) {
      throw new Error(`Agent ${normalizedAgentId} not found`);
    }
    return resolveAgentWorkspacePath(normalizedAgentId);
  };

  registerImageCreationHandlers(new ImageCreationStore({
    getEndpoint: getImageCreationExamplesUrl,
    cacheDirectory: path.join(app.getPath('userData'), 'image-creation'),
  }));
  const pptCreationStore = new PptCreationStore({
    getEndpoint: getPptCreationExamplesUrl,
    cacheDirectory: path.join(app.getPath('userData'), 'ppt-creation'),
  });
  registerPptCreationHandlers(pptCreationStore, {
    directory: path.join(app.getPath('userData'), 'ppt-templates'), teamRoot: process.env.LOBSTERAI_PPT_TEAM_ROOT,
    account: getCurrentMediaAccountScope, enterprise: () => getPersistedEnterpriseAccountContext(getStore()), realm: getServerApiBaseUrl,
  });
  registerRemoteReadHandlers(() => mainWindow, () => remoteBridge);
  registerCoworkPinnedHandlers({ getCoworkStore });
  registerAgentHandlers({
    clearLegacyModelPreference: modelPresetSelection.clearLegacyPreference,
    captureAccount: () => captureCoworkPermissionAccount(),
    reportPresetPreparation: fields => { void getMainLogReporter().report({ action: LogReporterAction.ExpertJourney,
      schemaVersion: UsageAnalytics.SchemaVersion, stage: UsageStage.Prepare, ...fields }); },
    getAgentManager,
    getCoworkStore,
    getCoworkEngineRouter,
    hasPendingMediaTask: sessionId => [...pendingMediaTasks.values()].some(task => task.sessionId === sessionId),
    getIMGatewayManager,
    refreshImSessionWorkingDirectoriesForAgent,
    resolveAgentWorkspacePath,
    resolveDefaultAgentModelRef,
    deleteAgentWithRuntime: async (agentId, commitLocalDeletion) => {
      const committed = commitLocalDeletion();
      if (committed && agentId && agentId !== AgentId.Main) {
        const wsDir = resolveAgentWorkspacePath(agentId);
        fs.rmSync(wsDir, { recursive: true, force: true });
        getDshBootstrap().memoryService.deleteAgentIndex(agentId);
      }
      return committed;
    },
    syncOpenClawConfig,
    generateAgentDraft: (request, options) => generateAgentDraft(request, {
      getProxyToken: () => getActiveHostIpcEndpoint()?.secret ?? null,
      getProxyBaseUrl: getModelAuthProxyUrl,
      resolvePreset: (presetId, signal) => modelPresetClient.resolve(crypto.randomUUID(), presetId, false, signal),
      signal: options?.signal,
      onProgress: options?.onProgress,
    }),
  });

  ipcMain.handle(
    'cowork:session:exportResultImage',
    async (
      event,
      options: {
        rect: { x: number; y: number; width: number; height: number };
        defaultFileName?: string;
      },
    ) => {
      try {
        const { rect, defaultFileName } = options || {};
        const captureRect = normalizeCaptureRect(scaleRendererCoordinates(rect, event.sender.getZoomFactor()));
        if (!captureRect) {
          return { success: false, error: 'Capture rect is required' };
        }

        const image = await event.sender.capturePage(captureRect);
        return savePngWithDialog(event.sender, image.toPNG(), defaultFileName);
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to export session image',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:captureImageChunk',
    async (
      event,
      options: {
        rect: { x: number; y: number; width: number; height: number };
      },
    ) => {
      try {
        const captureRect = normalizeCaptureRect(scaleRendererCoordinates(options?.rect, event.sender.getZoomFactor()));
        if (!captureRect) {
          return { success: false, error: 'Capture rect is required' };
        }

        const image = await event.sender.capturePage(captureRect);
        const pngBuffer = image.toPNG();

        return {
          success: true,
          width: captureRect.width,
          height: captureRect.height,
          pngBase64: pngBuffer.toString('base64'),
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to capture session image chunk',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:saveResultImage',
    async (
      event,
      options: {
        pngBase64: string;
        defaultFileName?: string;
      },
    ) => {
      try {
        const base64 = typeof options?.pngBase64 === 'string' ? options.pngBase64.trim() : '';
        if (!base64) {
          return { success: false, error: 'Image data is required' };
        }

        const pngBuffer = Buffer.from(base64, 'base64');
        if (pngBuffer.length <= 0) {
          return { success: false, error: 'Invalid image data' };
        }

        return savePngWithDialog(event.sender, pngBuffer, options?.defaultFileName);
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to save session image',
        };
      }
    },
  );

  ipcMain.handle(
    'cowork:session:exportText',
    async (
      event,
      options: {
        content: string;
        defaultFileName?: string;
        fileExtension?: string;
      },
    ) => {
      try {
        const content = typeof options?.content === 'string' ? options.content : '';
        if (!content) {
          return { success: false, error: 'Export content is empty' };
        }

        const ext = options?.fileExtension || 'md';
        const filterName = ext === 'json' ? 'JSON' : 'Markdown';
        const defaultName = options?.defaultFileName || `session-export.${ext}`;
        const ownerWindow = BrowserWindow.fromWebContents(event.sender);
        const saveOptions = {
          title: 'Export Session',
          defaultPath: path.join(app.getPath('downloads'), defaultName),
          filters: [{ name: filterName, extensions: [ext] }],
        };
        const saveResult = ownerWindow
          ? await dialog.showSaveDialog(ownerWindow, saveOptions)
          : await dialog.showSaveDialog(saveOptions);

        if (saveResult.canceled || !saveResult.filePath) {
          return { success: true, canceled: true };
        }

        await fs.promises.writeFile(saveResult.filePath, content, 'utf-8');
        return { success: true, canceled: false, path: saveResult.filePath };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to export session',
        };
      }
    },
  );

  // ── Session diagnostics IPC ────────────────────────────────────────────

  registerSessionDiagnosticsHandlers({
    assertSessionAccess: id => getCoworkStore().remote.assertActor(id, getCurrentRemoteOwner()),
    getDatabase: () => getStore().getDatabase(),
    getAppVersion: () => app.getVersion(),
    getDownloadsPath: () => app.getPath('downloads'),
  });

  // ── Subagent tracking IPC ──────────────────────────────────────────────

  registerCoworkSubagentHandlers({
    captureAccount: () => captureCoworkPermissionAccount(),
    owner: getCurrentRemoteOwner,
    canRead: canViewCoworkSession,
    canViewAgent: id => getCoworkStore().agentOwnership.canView(id, getCurrentRemoteOwner()),
    listVisibleAgents: () => getCoworkStore().listAgents().filter(agent => agent.enabled),
    getSubagentSessions: () => getDshBootstrap().subagentSessions,
    promoteSubagentRun: (parentSessionId, runId, checkAccess) => (
      getDshBootstrap().delegatedRunPromoter.promoteRun(parentSessionId, runId, checkAccess)
    ),
  });

  // ── Side Chat IPC ──────────────────────────────────────────────────────

  registerCoworkSideChatHandlers({
    captureAccount: () => captureCoworkPermissionAccount(),
    canRead: canViewCoworkSession,
    getSideChatManager: () => getDshBootstrap().sideChatManager,
    ensureEngineReady: async (parentSessionId: string) => {
      if (isAuthGateBlocked()) return { ready: false, error: createAuthRequiredIpcError().error };
      const engineStatus = await ensureOpenClawRunningForCowork({
        taskModelRef: resolveCoworkTurnModelRef({ sessionId: parentSessionId }),
      });
      if (engineStatus.phase !== 'running') {
        return {
          ready: false,
          error: getEngineNotReadyResponse(engineStatus).error,
        };
      }
      return { ready: true };
    },
    onSessionsChanged: (sessionIds: string[]) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(CoworkIpcChannel.SessionsChanged, { sessionIds });
        }
      }
    },
  });

  ipcMain.handle(CoworkIpcChannel.CancelMediaTask, async (_event, taskId: string) => {
    try {
      const requestAccountScope = getCurrentMediaAccountScope();
      if (requestAccountScope === null) {
        return { success: false, message: t('authLoginRequired') };
      }
      const taskOwnerAccountKey = resolveMediaTaskOwner(taskId);
      if (!canAccessTrackedMediaTask(taskOwnerAccountKey, requestAccountScope)) {
        return { success: false, message: t('mediaTaskAccountMismatch') };
      }
      const serverBaseUrl = getServerApiBaseUrl();
      const cancelPath = isDurableMediaTask(taskId) ? `${MEDIA_V2_TASKS_PATH}/${encodeURIComponent(taskId)}/cancel`
        : `/api/media/videos/tasks/${encodeURIComponent(taskId)}/cancel`;
      const resp = await fetchWithAuth(`${serverBaseUrl}${cancelPath}`, { method: 'POST', signal: AbortSignal.timeout(30_000) });
      const body = await resp.json() as { code: number; message?: string };
      if (!isMediaAccountScopeCurrent(requestAccountScope, getCurrentMediaAccountScope())) {
        return { success: false, message: t('authAccountChanged') };
      }
      if (handleEnterpriseAccountContextMismatch(body.code, requestAccountScope)) {
        return { success: false, message: t('enterpriseAccountContextMismatchMessage') };
      }
      if (body.code === 0) {
        return { success: true };
      }
      const msg = body.message || '';
      if (msg.includes('409') || msg.includes('running') || msg.includes('Conflict')) {
        return { success: false, message: 'Task is already running and cannot be cancelled.' };
      }
      return { success: false, message: msg || 'Cancel failed' };
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : 'Cancel failed' };
    }
  });

  registerCoworkPermissionHandlers({
    ipcMain, sender: () => mainWindow?.webContents, runtime: getCoworkEngineRouter, mcp: getMcpRuntime,
    sessionForRequest: id => coworkPermissionSessions.get(id),
    isRuntimeRequest: id => coworkRuntimePermissionIds.has(id),
    accountKey: () => JSON.stringify([getRemoteAccountEpoch(), getCurrentRemoteOwner()]),
    canViewSession: canViewCoworkSession, sanitize: sanitizePermissionRequestForIpc,
  });

  ipcMain.handle('cowork:config:get', async () => {
    try {
      const config = getCoworkStore().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get config',
      };
    }
  });

  ipcMain.handle(CoworkIpcChannel.TempStorageUsage, async () => {
    try {
      const preview = await remotePerformance.async(RemotePerformanceStage.SettingsTempPreview, () => getCoworkTempJanitor().preview());
      return { success: true, ...preview };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to measure temp storage',
      };
    }
  });

  ipcMain.handle(
    CoworkIpcChannel.TempStorageClean,
    async (_event, options?: { cwds?: string[] }) => {
      try {
        const selectedCwds = Array.isArray(options?.cwds)
          ? options.cwds.filter((cwd): cwd is string => typeof cwd === 'string' && cwd.trim() !== '')
          : undefined;
        const summary = await getCoworkTempJanitor().clean(selectedCwds);
        return { success: true, ...summary };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to clean temp storage',
        };
      }
    },
  );

  ipcMain.handle(OpenClawSessionPolicyIpc.Get, async () => {
    try {
      const config = loadOpenClawSessionPolicyConfig(getStore());
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw session policy',
      };
    }
  });

  ipcMain.handle(OpenClawSessionPolicyIpc.Set, async (_event, config: unknown) => {
    try {
      const saved = saveOpenClawSessionPolicyConfig(getStore(), config);
      // Persist first and let the caller decide when to perform a unified sync/restart.
      await syncOpenClawConfig({
        reason: 'session-policy-updated',
        restartGatewayIfRunning: false,
      });
      return { success: true, config: saved };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to save OpenClaw session policy',
      };
    }
  });

  ipcMain.handle(OpenClawSessionIpc.Patch, async (_event, input: unknown) => {
    try {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Invalid OpenClaw session patch input.');
      }

      const request = input as { sessionId?: unknown; patch?: unknown };
      const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : '';
      if (!sessionId) {
        throw new Error('Session ID is required.');
      }

      getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());
      const patch = sanitizeOpenClawSessionPatch(request.patch);
      if (patch.model) {
        patch.model = normalizeOpenClawModelRef(patch.model);
      }
      const previousSession = getCoworkStore().getSession(sessionId);
      const contextOwner = getContextWindowOwnerKey();
      const targetProvider = patch.model && patch.model.includes('/')
        ? canonicalizeDshProviderId(patch.model.slice(0, patch.model.indexOf('/')))
        : '';
      const isPlanTargetModel = targetProvider === OpenClawProviderId.LobsteraiServer;
      const targetModelId = patch.model?.slice(patch.model.indexOf('/') + 1) ?? '';
      const contextOverride = patch.model !== undefined
        && isPlanTargetModel
        && isManualContextWindowSession(previousSession ?? {})
        ? rememberedContextWindow(getStore(), contextOwner, targetModelId, undefined,
          selectableContextWindows(getServerModelMetadata(targetModelId))) : null;
      if (patch.model !== undefined) {
        patch.contextWindow = contextOverride ? userContextWindowSelection(contextOverride) : null;
      }
      await remoteSessionCommands!.patchConfiguration(sessionId, patch, patch.model !== undefined
        ? { modelPresetId: null, contextWindowOverride: contextOverride, contextWindowOwnerKey: contextOverride ? contextOwner : null } : undefined);
      getCoworkStore().remote.assertActor(sessionId, getCurrentRemoteOwner());

      const session = getCoworkStore().getSession(sessionId);
      if (!session) {
        throw new Error(`Session ${sessionId} not found`);
      }

      return {
        success: true,
        session: patch.model !== undefined
          ? recordSessionModelChange(getCoworkStore(), previousSession, session)
          : session,
      };
    } catch (error) {
      console.warn('[OpenClawSessionIpc.Patch] failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to patch session',
      };
    }
  });

  registerCoworkMemoryHandlers({
    getService: () => getDshBootstrap().memoryService,
    getOwner: getCurrentRemoteOwner,
    getDatabase: () => store?.getDatabase() ?? null,
    assertAccess: agentId => getAgentManager().assertAgentAccess(agentId),
    assertWriteAllowed: assertAgentSettingsLocalWriteAllowed,
  });

  ipcMain.handle(CoworkIpcChannel.BootstrapRead, async (
    _event,
    filename: string,
    options?: { agentId?: string },
  ) => {
    try {
      const workspace = resolveExistingAgentWorkspacePath(options?.agentId);
      const agentId = options?.agentId?.trim() || AgentId.Main;
      const agent = agentId === AgentId.Main ? null : getAgentManager().getAgent(agentId);
      if (agent) {
        // Settings can open before config sync has seeded a new or disabled agent's workspace.
        seedAgentPersonaFiles(workspace, agent);
      }
      const content = readBootstrapFile(workspace, filename);
      return { success: true, content };
    } catch (error) {
      return {
        success: false,
        content: '',
        error: error instanceof Error ? error.message : 'Failed to read bootstrap file',
      };
    }
  });
  ipcMain.handle(CoworkIpcChannel.BootstrapWrite, async (
    _event,
    filename: string,
    content: string,
    options?: { agentId?: string },
  ) => {
    try {
      assertAgentSettingsLocalWriteAllowed(options?.agentId?.trim() || AgentId.Main);
      const workspace = resolveExistingAgentWorkspacePath(options?.agentId);
      writeBootstrapFile(workspace, filename, content);
      syncOpenClawConfig({ reason: 'bootstrap-updated' }).catch(err => {
        console.error('[OpenClaw] config sync after bootstrap-updated failed:', err);
      });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to write bootstrap file',
      };
    }
  });

  function normalizeEmbeddingConfig(config: {
    embeddingEnabled?: boolean;
    embeddingProvider?: string;
    embeddingModel?: string;
    embeddingLocalModelPath?: string;
    embeddingVectorWeight?: number;
    embeddingRemoteBaseUrl?: string;
    embeddingRemoteApiKey?: string;
  }) {
    return {
      embeddingEnabled:
        typeof config.embeddingEnabled === 'boolean' ? config.embeddingEnabled : undefined,
      embeddingProvider: isEmbeddingProvider(config.embeddingProvider) ? config.embeddingProvider : undefined,
      embeddingModel:
        typeof config.embeddingModel === 'string' ? config.embeddingModel.trim() : undefined,
      embeddingLocalModelPath:
        typeof config.embeddingLocalModelPath === 'string'
          ? config.embeddingLocalModelPath.trim()
          : undefined,
      embeddingVectorWeight:
        typeof config.embeddingVectorWeight === 'number' &&
        Number.isFinite(config.embeddingVectorWeight)
          ? Math.max(0, Math.min(1, config.embeddingVectorWeight))
          : undefined,
      embeddingRemoteBaseUrl:
        typeof config.embeddingRemoteBaseUrl === 'string'
          ? config.embeddingRemoteBaseUrl.trim()
          : undefined,
      embeddingRemoteApiKey:
        typeof config.embeddingRemoteApiKey === 'string'
          ? config.embeddingRemoteApiKey.trim()
          : undefined,
    };
  }

  ipcMain.handle(CoworkIpcChannel.ConfigSet, async (_event, config: {
    workingDirectory?: string;
    executionMode?: 'auto' | 'local' | 'sandbox';
    agentEngine?: CoworkAgentEngine;
    memoryEnabled?: boolean;
    memoryImplicitUpdateEnabled?: boolean;
    memoryLlmJudgeEnabled?: boolean;
    memoryGuardLevel?: 'strict' | 'standard' | 'relaxed';
    memoryUserMemoriesMaxItems?: number;
    skipMissedJobs?: boolean;
    openClawHeartbeatEnabled?: boolean;
    openClawSkillReviewEnabled?: boolean;
    openClawMemoryFlushEnabled?: boolean;
    embeddingEnabled?: boolean;
    embeddingProvider?: string;
    embeddingModel?: string;
    embeddingLocalModelPath?: string;
    embeddingVectorWeight?: number;
    embeddingRemoteBaseUrl?: string;
    embeddingRemoteApiKey?: string;
  }) => {
    try {
      const normalizedExecutionMode =
        config.executionMode && String(config.executionMode) === 'container'
          ? 'local'
          : config.executionMode;
      const normalizedAgentEngine = config.agentEngine === 'dsh'
        ? 'dsh'
        : undefined;
      const normalizedMemoryEnabled = typeof config.memoryEnabled === 'boolean'
        ? config.memoryEnabled
        : undefined;
      const normalizedMemoryImplicitUpdateEnabled = typeof config.memoryImplicitUpdateEnabled === 'boolean'
        ? config.memoryImplicitUpdateEnabled
        : undefined;
      const normalizedMemoryLlmJudgeEnabled = typeof config.memoryLlmJudgeEnabled === 'boolean'
        ? config.memoryLlmJudgeEnabled
        : undefined;
      const normalizedMemoryGuardLevel = config.memoryGuardLevel === 'strict'
        || config.memoryGuardLevel === 'standard'
        || config.memoryGuardLevel === 'relaxed'
        ? config.memoryGuardLevel
        : undefined;
      const normalizedMemoryUserMemoriesMaxItems =
        typeof config.memoryUserMemoriesMaxItems === 'number' && Number.isFinite(config.memoryUserMemoriesMaxItems)
          ? Math.max(
            MIN_MEMORY_USER_MEMORIES_MAX_ITEMS,
            Math.min(MAX_MEMORY_USER_MEMORIES_MAX_ITEMS, Math.floor(config.memoryUserMemoriesMaxItems)),
          )
          : undefined;
      const normalizedSkipMissedJobs = typeof config.skipMissedJobs === 'boolean'
        ? config.skipMissedJobs
        : undefined;
      const normalizedOpenClawHeartbeatEnabled = typeof config.openClawHeartbeatEnabled === 'boolean'
        ? config.openClawHeartbeatEnabled
        : undefined;
      const normalizedOpenClawSkillReviewEnabled = typeof config.openClawSkillReviewEnabled === 'boolean'
        ? config.openClawSkillReviewEnabled
        : undefined;
      const normalizedOpenClawMemoryFlushEnabled = typeof config.openClawMemoryFlushEnabled === 'boolean'
        ? config.openClawMemoryFlushEnabled
        : undefined;
      const normalizedEmbedding = normalizeEmbeddingConfig(config);
      const normalizedConfig: Parameters<CoworkStore['setConfig']>[0] = {
        ...config,
        executionMode: normalizedExecutionMode,
        agentEngine: normalizedAgentEngine,
        memoryEnabled: normalizedMemoryEnabled,
        memoryImplicitUpdateEnabled: normalizedMemoryImplicitUpdateEnabled,
        memoryLlmJudgeEnabled: normalizedMemoryLlmJudgeEnabled,
        memoryGuardLevel: normalizedMemoryGuardLevel,
        memoryUserMemoriesMaxItems: normalizedMemoryUserMemoriesMaxItems,
        skipMissedJobs: normalizedSkipMissedJobs,
        openClawHeartbeatEnabled: normalizedOpenClawHeartbeatEnabled,
        openClawSkillReviewEnabled: normalizedOpenClawSkillReviewEnabled,
        openClawMemoryFlushEnabled: normalizedOpenClawMemoryFlushEnabled,
        ...normalizedEmbedding,
      };
      const previousConfig = getCoworkStore().getConfig();
      const previousWorkingDir = previousConfig.workingDirectory;
      getCoworkStore().setConfig(normalizedConfig);
      if (normalizedConfig.workingDirectory !== undefined && normalizedConfig.workingDirectory !== previousWorkingDir) {
        getSkillManager().handleWorkingDirectoryChange();
        // Main agent workspace is decoupled from workingDirectory — no MEMORY.md
        // or IDENTITY.md sync needed here. The workspace is always at
        // {STATE_DIR}/workspace-main/ regardless of the user's working directory.
      }

      // The host can be ready while startup is still registering tools. Build
      // the settings snapshot after its initial sync so it cannot cancel this save.
      const pendingBootstrap = bootstrapEngineFlight.getInFlight();
      if (pendingBootstrap) {
        const currentAccount = remoteAccountTransition.capture();
        console.info('[DSH] Waiting for startup before applying Cowork settings');
        await pendingBootstrap;
        if (isQuitting) return { success: false };
        if (!currentAccount() || !remoteCredentialsAllowed) return { success: false, error: t('authAccountChanged') };
      }
      const syncResult = await syncOpenClawConfig({
        reason: 'cowork-config-change',
      });
      if (!syncResult.success) {
        return {
          success: false,
          code: ENGINE_NOT_READY_CODE,
          error: syncResult.error || 'DSH config sync failed.',
          engineStatus: syncResult.status || getDshBootstrap().getEngineStatus(),
        };
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set config',
      };
    }
  });

  // ==================== Scheduled Task IPC Handlers (SQLite + DSH) ====================

  initCronJobServiceManager({
    getScheduler: () => getDshBootstrap().scheduler,
  });
  initScheduledTaskHelpers({
    getIMGatewayManager: () => ({
      getConfig: () => getIMGatewayManager().getConfig() as unknown as Record<string, unknown>,
    }),
  });
  const scheduledTaskHandlerDeps = {
    followUp: { sender: () => mainWindow?.webContents, store: getCoworkStore, history: () => remoteBridge?.automationHistory,
      owner: getCurrentRemoteOwner, epoch: getRemoteAccountEpoch, canView: canViewCoworkSession,
      cwd: (agentId: string) => resolveSessionWorkingDirectory({ agentId }) },
    canViewSession: canViewCoworkSession,
    findScheduledTaskSessionId: (taskId: string) => {
      const task = getDshBootstrap().scheduler?.getTask(taskId);
      if (!task) return null;
      return getCoworkStore().getSessionIdByScheduledTaskId(taskId, task.agentId, getCurrentRemoteOwner());
    },
    findDeletableScheduledTaskSessionIds: (taskId: string) =>
      getCoworkStore().listDeletableScheduledTaskSessionIds(taskId, getCurrentRemoteOwner()),
    deleteScheduledTaskSessions: async (sessionIds: string[]) => {
      const unique = [...new Set(sessionIds.filter(Boolean))];
      if (!unique.length) return 0;
      const owner = getCurrentRemoteOwner();
      const storeInstance = getCoworkStore();
      const owned = unique.filter((sessionId) => {
        try {
          storeInstance.remote.assertHistoryReader(sessionId, owner);
          return storeInstance.sessionExists(sessionId);
        } catch {
          return false;
        }
      });
      if (!owned.length) return 0;
      const release = ownershipOperationGate.tryAcquire({ agentIds: [], sessionIds: owned });
      if (!release) return 0;
      try {
        await getSessionDeletionService().deleteLocalBatch(owned);
        return owned.length;
      } finally {
        release();
      }
    },
    storage: {
      getSummary: () => {
        const storeInstance = getCoworkStore();
        return measureScheduledTaskStorage(storeInstance.remote.db, {
          actor: getCurrentRemoteOwner(),
          ownership: storeInstance,
          canViewSession: canViewCoworkSession,
        });
      },
      clean: () => {
        const storeInstance = getCoworkStore();
        return cleanupScheduledTaskStorageAsync(storeInstance.remote.db, {
          mode: ScheduledTaskCleanupMode.Manual,
          actor: getCurrentRemoteOwner(),
          ownership: storeInstance,
          canViewSession: canViewCoworkSession,
          evictSessions: ids => storeInstance.evictLocalSessions(ids),
          hasRunningTasks: () => getDshBootstrap().scheduler?.hasRunningTasks() ?? false,
        });
      },
      getRetentionPolicy: () => loadScheduledTaskRetentionSettings(getCoworkStore().remote.db),
      setRetentionPolicy: (policy: Parameters<typeof saveScheduledTaskRetentionSettings>[1]) =>
        saveScheduledTaskRetentionSettings(getCoworkStore().remote.db, policy),
    },
    canUseImInstance: (platform: string, instanceId?: string) => canUseAutomationSource(getCoworkStore(), imAutomationSourceId(platform, instanceId)),
    getCronJobService,
    getIMGatewayManager: () => ({
      getIMStore: () => ({
        getSessionMapping: (conversationId: string, platform: string) =>
          getIMGatewayManager()
            .getIMStore()
            .getSessionMapping(conversationId, platform as Platform),
        getIMSettings: () => getIMGatewayManager().getConfig().settings,
        getConversationReplyRoute: (platform: Platform, conversationId: string) =>
          getIMGatewayManager().getIMStore().getConversationReplyRoute(platform, conversationId),
        listSessionMappings: (platform: string, accountId?: string) =>
          getIMGatewayManager()
            .getIMStore()
            .listSessionMappings(platform as Platform, accountId)
            .map(mapping => ({
              ...mapping,
              lastActiveAt: String(mapping.lastActiveAt),
            })),
      }),
      primeConversationReplyRoute: (
        platform: string,
        conversationId: string,
        coworkSessionId: string,
      ) =>
        getIMGatewayManager().primeConversationReplyRoute(
          platform as Platform,
          conversationId,
          coworkSessionId,
        ),
    }),
    getCoworkSessionTitle: (sessionId: string) =>
      getCoworkStore().getSession(sessionId, 0)?.title ?? null,
    getCoworkSession: (sessionId: string, runId?: string) =>
      runId ? getCoworkStore().getScheduledRunSession(sessionId, runId) : getCoworkStore().getSession(sessionId),
    sendProactiveImMessage: (params: {
      platform: string;
      instanceId?: string;
      chatId: string;
      text: string;
    }) => getDshBootstrap().channelsBridge.sendProactiveMessage(params),
    isAuthGateBlocked,
  };
  registerScheduledTaskHandlers(scheduledTaskHandlerDeps);

  registerPermissionIpcHandlers({ ipcMain, isDev });

  // ==================== IM Gateway IPC Handlers ====================

  const prepareImSourceBinding = () => {
    const epoch = getRemoteAccountEpoch();
    const bind = getCoworkStore().remote.prepareSourceBinding(getCurrentRemoteOwner());
    return (sourceId: string): void => {
      if (getRemoteAccountEpoch() !== epoch) throw new Error('IM account changed');
      bind(sourceId);
    };
  };

  const assertImPlatformAccess = (platform: string) => {
    const manager = getIMGatewayManager();
    if (!canManageImPlatform(manager.getIMStore().getConfig(), platform, manager.canUseInstance)) throw new Error('IM channel is unavailable');
  };

  ipcMain.handle(ImIpcChannel.ConfigGet, async () => {
    try {
      const config = getIMGatewayManager().getConfig();
      return { success: true, config };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM config',
      };
    }
  });

  // Debounce + serialization for IM config sync requests.
  // A single Settings Save can include many IM edits; they are coalesced into
  // one OpenClaw config sync and at most one gateway restart.
  // The running/pending flags prevent concurrent sync operations from racing:
  // if a sync is in progress when new changes arrive, they are queued and
  // a follow-up sync runs after the current one completes.
  let imConfigSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let imConfigSyncRunning = false;
  let imConfigSyncPending = false;
  // Explicit restart demands (including out-of-config login state) cannot be deduplicated.
  let imConfigSyncForceRestart = false;
  let lastSyncedImOpenClawConfigFingerprint: string | null = null;
  const IM_CONFIG_SYNC_DEBOUNCE_MS = 600;
  type IMConfigSyncOptions = {
    restartGatewayIfRunning?: boolean;
  };
  type IMConfigSetOptions = IMConfigSyncOptions & {
    syncGateway?: boolean;
    markRestartOnSave?: boolean;
  };
  type IMConfigSyncResult = {
    success: boolean;
    error?: string;
    pending?: boolean;
  };
  let imConfigRestartOnNextSettingsSave = false;

  const getCurrentImOpenClawConfigFingerprint = () => {
    return JSON.stringify(getIMGatewayManager().getConfig());
  };

  const ensureLastSyncedImOpenClawConfigFingerprint = (fallbackFingerprint?: string) => {
    if (lastSyncedImOpenClawConfigFingerprint === null) {
      lastSyncedImOpenClawConfigFingerprint = fallbackFingerprint ?? getCurrentImOpenClawConfigFingerprint();
    }
    return lastSyncedImOpenClawConfigFingerprint;
  };

  const doImConfigSync = async (): Promise<IMConfigSyncResult> => {
    imConfigSyncRunning = true;
    imConfigSyncForceRestart = false;
    try {
      const syncResult = await syncOpenClawConfig({
        reason: 'im-config-change',
        restartGatewayIfRunning: false,
      });
      if (!syncResult.success) {
        throw new Error(syncResult.error || 'DSH IM channels sync failed.');
      }
      lastSyncedImOpenClawConfigFingerprint = getCurrentImOpenClawConfigFingerprint();
      imConfigRestartOnNextSettingsSave = false;
      void getIMGatewayManager()
        .getStatusWithOpenClawRuntime()
        .then(status => getIMGatewayManager().emit('statusChange', status))
        .catch(() => {});
      return { success: true };
    } catch (error) {
      console.error('[IM] Config sync failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'DSH IM channels sync failed.',
      };
    } finally {
      imConfigSyncRunning = false;
      if (imConfigSyncPending) {
        const restartPendingGatewayIfRunning = imConfigSyncForceRestart;
        imConfigSyncPending = false;
        scheduleImConfigSync({
          restartGatewayIfRunning: restartPendingGatewayIfRunning,
        });
      }
    }
  };

  const scheduleImConfigSync = (options: IMConfigSyncOptions = {}) => {
    if (options.restartGatewayIfRunning) {
      imConfigSyncForceRestart = true;
    }
    if (imConfigSyncRunning) {
      // A sync is already in progress; mark pending so it re-runs after completion.
      imConfigSyncPending = true;
      return;
    }
    if (imConfigSyncTimer) clearTimeout(imConfigSyncTimer);
    imConfigSyncTimer = setTimeout(() => {
      imConfigSyncTimer = null;
      void doImConfigSync();
    }, IM_CONFIG_SYNC_DEBOUNCE_MS);
  };

  const runImConfigSyncNow = async (options: IMConfigSyncOptions = {}): Promise<IMConfigSyncResult> => {
    if (options.restartGatewayIfRunning) {
      imConfigSyncForceRestart = true;
    }
    if (imConfigSyncTimer) {
      clearTimeout(imConfigSyncTimer);
      imConfigSyncTimer = null;
    }
    if (imConfigSyncRunning) {
      imConfigSyncPending = true;
      return { success: true, pending: true };
    }
    return await doImConfigSync();
  };

  const recordImOpenClawConfigMutation = (
    previousFingerprint: string,
    nextFingerprint: string,
    options: IMConfigSetOptions = {},
  ) => {
    ensureLastSyncedImOpenClawConfigFingerprint(previousFingerprint);
    if (options.markRestartOnSave) {
      imConfigRestartOnNextSettingsSave = true;
    }
    if (previousFingerprint === nextFingerprint && !options.restartGatewayIfRunning) {
      return;
    }

    if (options.syncGateway) {
      scheduleImConfigSync({
        restartGatewayIfRunning: options.restartGatewayIfRunning === true,
      });
    }
  };

  const mutateImOpenClawConfig = (
    mutate: () => void,
    options: IMConfigSetOptions = {},
  ) => {
    const previousFingerprint = getCurrentImOpenClawConfigFingerprint();
    mutate();
    const nextFingerprint = getCurrentImOpenClawConfigFingerprint();
    recordImOpenClawConfigMutation(previousFingerprint, nextFingerprint, options);
  };

  ipcMain.handle(ImIpcChannel.ConfigSet, async (_event, config: Partial<IMGatewayConfig>, options?: IMConfigSetOptions) => {
    if (isAuthGateBlocked()) return createAuthRequiredIpcError();
    try {
      mutateImOpenClawConfig(() => {
        getIMGatewayManager().setConfig(config, {
          syncGateway: false,
          restartGatewayIfRunning: false,
        });
      }, {
        syncGateway: options?.syncGateway,
        restartGatewayIfRunning: options?.restartGatewayIfRunning,
        markRestartOnSave: options?.markRestartOnSave,
      });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set IM config',
      };
    }
  });

  // Explicitly apply IM settings to OpenClaw.
  // Called from the global Settings Save button after IM fields have been
  // persisted locally without gateway sync.
  ipcMain.handle('im:config:sync', async () => {
    if (isAuthGateBlocked()) return createAuthRequiredIpcError();
    try {
      const nextFingerprint = getCurrentImOpenClawConfigFingerprint();
      const previousFingerprint = ensureLastSyncedImOpenClawConfigFingerprint(nextFingerprint);
      if (previousFingerprint === nextFingerprint && !imConfigRestartOnNextSettingsSave) {
        lastSyncedImOpenClawConfigFingerprint = nextFingerprint;
        return { success: true, skipped: true };
      }
      const syncResult = await runImConfigSyncNow({
        restartGatewayIfRunning: false,
      });
      if (!syncResult.success) {
        return { success: false, error: syncResult.error };
      }
      return { success: true, skipped: false };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to sync IM config',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.GatewayStart, async (_event, platform: Platform) => {
    try {
      assertImPlatformAccess(platform);
      // Persist enabled state
      const manager = getIMGatewayManager();
      if (!('instances' in manager.getConfig()[platform])) manager.setConfig({ [platform]: { enabled: true } });
      await manager.startGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to start gateway',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.GatewayStop, async (_event, platform: Platform) => {
    try {
      assertImPlatformAccess(platform);
      // Persist disabled state
      const manager = getIMGatewayManager();
      if (!('instances' in manager.getConfig()[platform])) manager.setConfig({ [platform]: { enabled: false } });
      await manager.stopGateway(platform);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to stop gateway',
      };
    }
  });

  ipcMain.handle(
    ImIpcChannel.GatewayTest,
    async (_event, platform: Platform, configOverride?: Partial<IMGatewayConfig>) => {
      try {
        const current = captureCoworkPermissionAccount();
        const manager = getIMGatewayManager();
        const selected = { [platform]: configOverride?.[platform] ?? manager.getConfig()[platform] };
        assertImConnectivityAccess(platform, selected, manager.canUseInstance);
        const result = await manager.testGateway(platform, selected);
        if (!current()) throw new Error(t('authAccountChanged'));
        assertImConnectivityAccess(platform, selected, manager.canUseInstance);
        return { success: true, result };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to test gateway connectivity',
        };
      }
    },
  );

  // Weixin QR login
  ipcMain.handle(ImIpcChannel.WeixinQrLoginStart, async () => {
    try {
      const result = await getIMGatewayManager().weixinQrLoginStart();
      return { success: true, ...result };
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'Failed to start Weixin QR login',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.WeixinQrLoginWait, async (_event, sessionKey?: string) => {
    try {
      const previousFingerprint = getCurrentImOpenClawConfigFingerprint();
      const result = await getIMGatewayManager().weixinQrLoginWait(sessionKey);
      const nextFingerprint = getCurrentImOpenClawConfigFingerprint();
      recordImOpenClawConfigMutation(previousFingerprint, nextFingerprint, {
        syncGateway: false,
        restartGatewayIfRunning: false,
        markRestartOnSave: result.connected === true || result.alreadyConnected === true,
      });
      return { success: true, ...result };
    } catch (error) {
      return {
        success: false,
        connected: false,
        message: error instanceof Error ? error.message : 'Weixin QR login failed',
      };
    }
  });

  // Poll tokens return bot credentials, so their owner must still be the account that opened the QR code.
  const popoLoginAttempts = new Map<string, { epoch: string; expiresAt: number }>();
  ipcMain.handle(ImIpcChannel.PopoQrLoginStart, async () => {
    try {
      const epoch = getRemoteAccountEpoch();
      const now = Date.now();
      for (const [token, attempt] of popoLoginAttempts) {
        if (attempt.epoch !== epoch || attempt.expiresAt <= now) popoLoginAttempts.delete(token);
      }
      const result = getIMGatewayManager().popoQrLoginStart();
      popoLoginAttempts.set(result.taskToken, { epoch, expiresAt: now + result.timeoutMs });
      return { success: true, ...result };
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'Failed to start POPO QR login',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.PopoQrLoginPoll, async (_event, taskToken: string) => {
    try {
      const attempt = popoLoginAttempts.get(taskToken);
      if (!attempt || attempt.epoch !== getRemoteAccountEpoch() || attempt.expiresAt <= Date.now()) throw new Error('IM login expired');
      const result = await getIMGatewayManager().popoQrLoginPoll(taskToken);
      if (attempt.epoch !== getRemoteAccountEpoch()) throw new Error('IM account changed');
      if (result.success) popoLoginAttempts.delete(taskToken);
      return result;
    } catch (error) {
      return {
        success: false,
        message: error instanceof Error ? error.message : 'POPO QR login poll failed',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.PopoInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_POPO_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'POPO Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setPopoInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:popo:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add POPO instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.PopoInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'popo', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deletePopoInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete POPO instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.PopoInstanceConfigSet, async (_event, instanceId: string, config: Record<string, unknown>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('popo', instanceId, config, () => manager.getIMStore().setPopoInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set POPO instance config',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.StatusGet, async () => {
    try {
      const status = await getIMGatewayManager().getStatusWithOpenClawRuntime();
      return { success: true, status: visibleImStatus(status, getIMGatewayManager().canUseInstance) };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get IM status',
      };
    }
  });

  ipcMain.handle('im:getLocalIp', () => {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === 'IPv4' && !net.internal) {
          return net.address;
        }
      }
    }
    return '127.0.0.1';
  });
  ipcMain.handle('im:openclaw:config-schema', async () => {
    try {
      const result = await getIMGatewayManager().getOpenClawConfigSchema();
      return { success: true, result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to get OpenClaw config schema',
      };
    }
  });

  // Email: Test connection
  ipcMain.handle(ImIpcChannel.EmailTestConnection, async (event, { instanceId }: { instanceId: string }) => {
    try {
      const imManager = getIMGatewayManager();
      assertImInstanceAccess(imManager.canUseInstance, 'email', instanceId);
      const emailConfig = imManager.getConfig().email;
      const instance = emailConfig.instances.find(i => i.instanceId === instanceId);

      if (!instance) {
        throw new Error('Instance not found');
      }

      if (instance.transport === 'imap') {
        // Test IMAP connection using node-imap

        let Imap: new (config: Record<string, unknown>) => any;
        try {
          Imap = require('imap');
        } catch {
          throw new Error('IMAP module not installed. Please install the imap package.');
        }
        const deriveImapHost = (email: string) => {
          const domain = email.split('@')[1];
          return `imap.${domain}`;
        };

        const connection = new Imap({
          user: instance.email,
          password: instance.password,
          host: instance.imapHost || deriveImapHost(instance.email),
          port: instance.imapPort || 993,
          tls: true,
        });

        await new Promise<void>((resolve, reject) => {
          connection.once('ready', () => {
            connection.end();
            resolve();
          });
          connection.once('error', reject);
          connection.connect();
        });
      } else if (instance.transport === 'ws') {
        // Test WebSocket connection by fetching token
        let fetchIMToken: (
          apiKey: string,
          email: string,
          logger: typeof console,
        ) => Promise<unknown>;
        try {
          ({ fetchIMToken } = require('@clawemail/node-sdk'));
        } catch {
          throw new Error(
            'Email SDK not installed. Please install the @clawemail/node-sdk package.',
          );
        }
        await fetchIMToken(instance.apiKey!, instance.email, console);
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  // ---- Pairing IPC handlers ----

  ipcMain.handle(ImIpcChannel.PairingList, async (_event, platform: string) => {
    try {
      assertImPlatformAccess(platform);
      const stateDir = path.join(app.getPath('userData'), 'dsh-profile');
      const requests = listPairingRequests(platform, stateDir);
      const allowFrom = readAllowFromStore(platform, stateDir);
      return { success: true, requests, allowFrom };
    } catch (error) {
      return {
        success: false,
        requests: [],
        allowFrom: [],
        error: error instanceof Error ? error.message : 'Failed to list pairing requests',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.PairingApprove, async (_event, platform: string, code: string) => {
    try {
      assertImPlatformAccess(platform);
      const stateDir = path.join(app.getPath('userData'), 'dsh-profile');
      const approved = approvePairingCode(platform, code, stateDir);
      if (!approved) {
        return { success: false, error: 'Pairing code not found or expired' };
      }
      await syncOpenClawConfig({
        reason: `im-pairing-approval:${platform}`,
      });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to approve pairing code',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.PairingReject, async (_event, platform: string, code: string) => {
    try {
      assertImPlatformAccess(platform);
      const stateDir = path.join(app.getPath('userData'), 'dsh-profile');
      const rejected = rejectPairingRequest(platform, code, stateDir);
      if (!rejected) {
        return { success: false, error: 'Pairing code not found or expired' };
      }
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to reject pairing request',
      };
    }
  });

  // DingTalk Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.DingTalkInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_DINGTALK_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'DingTalk Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setDingTalkInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:dingtalk:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add DingTalk instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.DingTalkInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'dingtalk', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteDingTalkInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete DingTalk instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.DingTalkInstanceConfigSet, async (_event, instanceId: string, config: Partial<DingTalkInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('dingtalk', instanceId, config, () => manager.getIMStore().setDingTalkInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set DingTalk instance config',
      };
    }
  });

  // NIM Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.NimInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_NIM_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'NIM Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setNimInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:nim:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add NIM instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.NimInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'nim', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteNimInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete NIM instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.NimInstanceConfigSet, async (_event, instanceId: string, config: Partial<NimInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('nim', instanceId, config, () => manager.getIMStore().setNimInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set NIM instance config',
      };
    }
  });

  // QQ Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.QQInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_QQ_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'QQ Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setQQInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:qq:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add QQ instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.QQInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'qq', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteQQInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete QQ instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.QQInstanceConfigSet, async (_event, instanceId: string, config: Partial<QQInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('qq', instanceId, config, () => manager.getIMStore().setQQInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set QQ instance config',
      };
    }
  });

  // Feishu Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.FeishuInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_FEISHU_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Feishu Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setFeishuInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:feishu:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add Feishu instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.FeishuInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'feishu', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteFeishuInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete Feishu instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.FeishuInstanceConfigSet, async (_event, instanceId: string, config: Partial<FeishuInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('feishu', instanceId, config, () => manager.getIMStore().setFeishuInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set Feishu instance config',
      };
    }
  });

  // Email Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.EmailInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_EMAIL_INSTANCE_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Email',
        email: '',
        agentId: 'main',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setEmailInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:email:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add email instance',
      };
    }
  });

  // WeCom Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.WecomInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_WECOM_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'WeCom Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setWecomInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:wecom:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add WeCom instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.EmailInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'email', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteEmailInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete email instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.WecomInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'wecom', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteWecomInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete WeCom instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.EmailInstanceConfigSet, async (_event, instanceId: string, config: Partial<EmailMultiInstanceConfig['instances'][number]>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('email', instanceId, config, () => manager.getIMStore().setEmailInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set email instance config',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.WecomInstanceConfigSet, async (_event, instanceId: string, config: Partial<WecomInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('wecom', instanceId, config, () => manager.getIMStore().setWecomInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set WeCom instance config',
      };
    }
  });

  // Telegram Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.TelegramInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_TELEGRAM_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Telegram Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setTelegramInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:telegram:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add Telegram instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.TelegramInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'telegram', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteTelegramInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete Telegram instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.TelegramInstanceConfigSet, async (_event, instanceId: string, config: Partial<TelegramInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('telegram', instanceId, config, () => manager.getIMStore().setTelegramInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set Telegram instance config',
      };
    }
  });

  // Discord Multi-Instance handlers
  ipcMain.handle(ImIpcChannel.DiscordInstanceAdd, async (_event, name: string) => {
    const bindRemoteSource = prepareImSourceBinding();
    try {
      const instanceId = crypto.randomUUID();
      const { DEFAULT_DISCORD_OPENCLAW_CONFIG: defaults } = await import('./im/types');
      const instance = {
        ...defaults,
        instanceId,
        instanceName: name || 'Discord Bot',
      };
      getStore().getDatabase().transaction(() => {
        getIMGatewayManager().getIMStore().setDiscordInstanceConfig(instanceId, instance);
        bindRemoteSource(`im:discord:${instanceId}`);
      })();
      return { success: true, instance };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to add Discord instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.DiscordInstanceDelete, async (_event, instanceId: string, options?: IMConfigSetOptions) => {
    try {
      assertImInstanceAccess(getIMGatewayManager().canUseInstance, 'discord', instanceId);
      mutateImOpenClawConfig(
        () => getIMGatewayManager().getIMStore().deleteDiscordInstance(instanceId),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to delete Discord instance',
      };
    }
  });

  ipcMain.handle(ImIpcChannel.DiscordInstanceConfigSet, async (_event, instanceId: string, config: Partial<DiscordInstanceConfig>, options?: IMConfigSetOptions) => {
    try {
      const manager = getIMGatewayManager();
      mutateImOpenClawConfig(
        () => manager.saveInstanceConfig('discord', instanceId, config, () => manager.getIMStore().setDiscordInstanceConfig(instanceId, config)),
        {
          syncGateway: options?.syncGateway,
          restartGatewayIfRunning: options?.restartGatewayIfRunning,
          markRestartOnSave: options?.markRestartOnSave,
        },
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to set Discord instance config',
      };
    }
  });

  // Feishu bot install helpers
  ipcMain.handle('feishu:install:qrcode', async (_event, { isLark }: { isLark: boolean }) => {
    try {
      return await getIMGatewayManager().startFeishuInstallQrcode(isLark);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '获取二维码失败');
    }
  });

  ipcMain.handle('feishu:install:poll', async (_event, { deviceCode }: { deviceCode: string }) => {
    try {
      return await getIMGatewayManager().pollFeishuInstall(deviceCode);
    } catch (error) {
      return { done: false, error: error instanceof Error ? error.message : '轮询失败' };
    }
  });

  ipcMain.handle(
    'feishu:install:verify',
    async (_event, { appId, appSecret }: { appId: string; appSecret: string }) => {
      try {
        return await getIMGatewayManager().verifyFeishuCredentials(appId, appSecret);
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : '验证失败' };
      }
    },
  );

  // DingTalk bot install helpers
  ipcMain.handle('dingtalk:install:qrcode', async () => {
    try {
      return await getIMGatewayManager().startDingTalkInstallQrcode();
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : '获取二维码失败');
    }
  });

  ipcMain.handle(
    'dingtalk:install:poll',
    async (_event, { deviceCode }: { deviceCode: string }) => {
      try {
        return await getIMGatewayManager().pollDingTalkInstall(deviceCode);
      } catch (error) {
        return { done: false, error: error instanceof Error ? error.message : '轮询失败' };
      }
    },
  );

  ipcMain.handle(
    'dingtalk:install:verify',
    async (_event, { clientId, clientSecret }: { clientId: string; clientSecret: string }) => {
      try {
        return await getIMGatewayManager().verifyDingTalkCredentials(clientId, clientSecret);
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : '验证失败' };
      }
    },
  );

  // GitHub Copilot device code authentication handlers
  ipcMain.handle('github-copilot:request-device-code', async () => {
    const { requestDeviceCode } = await import('./libs/githubCopilotAuth');
    try {
      const result = await requestDeviceCode();
      return {
        userCode: result.user_code,
        verificationUri: result.verification_uri,
        deviceCode: result.device_code,
        interval: result.interval,
        expiresIn: result.expires_in,
      };
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : 'Failed to request device code');
    }
  });

  ipcMain.handle(
    'github-copilot:poll-for-token',
    async (
      _event,
      {
        deviceCode,
        interval,
        expiresIn,
      }: { deviceCode: string; interval: number; expiresIn: number },
    ) => {
      const { pollForAccessToken, getCopilotToken, getGitHubUser } =
        await import('./libs/githubCopilotAuth');
      try {
        const githubAccessToken = await pollForAccessToken(deviceCode, interval, expiresIn);
        const githubUser = await getGitHubUser(githubAccessToken);
        const {
          token: copilotToken,
          expiresAt,
          baseUrl,
        } = await getCopilotToken(githubAccessToken);
        // Store the GitHub access token for later token refresh
        getStore().set('github_copilot_github_token', githubAccessToken);
        // Register with the token manager for automatic refresh
        setCopilotTokenState({ copilotToken, baseUrl, expiresAt, githubToken: githubAccessToken });
        return { success: true, token: copilotToken, githubUser, baseUrl };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Authentication failed',
        };
      }
    },
  );

  ipcMain.handle('github-copilot:cancel-polling', async () => {
    const { cancelPolling } = await import('./libs/githubCopilotAuth');
    cancelPolling();
  });

  ipcMain.handle('github-copilot:sign-out', async () => {
    getStore().delete('github_copilot_github_token');
    clearCopilotTokenState();
  });

  ipcMain.handle('github-copilot:refresh-token', async () => {
    try {
      const state = await refreshCopilotTokenNow();
      return { success: true, token: state.copilotToken, baseUrl: state.baseUrl };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Token refresh failed',
      };
    }
  });

  // OpenAI ChatGPT (Codex) OAuth handlers — see src/main/libs/openaiCodexAuth.ts.
  // The login flow opens a browser to https://auth.openai.com/oauth/authorize
  // and listens on http://127.0.0.1:1455/auth/callback for the redirect, then
  // writes <CODEX_HOME>/auth.json so the OpenClaw runtime can pick it up.
  ipcMain.handle('openai-codex-oauth:start', async () => {
    const { startOpenAICodexLogin } = await import('./libs/openaiCodexAuth');
    try {
      const tokens = await startOpenAICodexLogin();
      return {
        success: true as const,
        email: tokens.email ?? null,
        accountId: tokens.accountId ?? null,
        expiresAt: tokens.expiresAt,
      };
    } catch (error) {
      return {
        success: false as const,
        error: error instanceof Error ? error.message : 'ChatGPT login failed',
      };
    }
  });

  ipcMain.handle('openai-codex-oauth:cancel', async () => {
    const { cancelOpenAICodexLogin } = await import('./libs/openaiCodexAuth');
    cancelOpenAICodexLogin();
  });

  ipcMain.handle('openai-codex-oauth:logout', async () => {
    const { logoutOpenAICodex } = await import('./libs/openaiCodexAuth');
    logoutOpenAICodex();
  });

  ipcMain.handle('openai-codex-oauth:status', async () => {
    const { readOpenAICodexAuthFile } = await import('./libs/openaiCodexAuth');
    const tokens = readOpenAICodexAuthFile();
    if (!tokens) return { loggedIn: false as const };
    return {
      loggedIn: true as const,
      email: tokens.email ?? null,
      accountId: tokens.accountId ?? null,
      expiresAt: tokens.expiresAt,
    };
  });

  // xAI (Grok) OAuth handlers — see src/main/libs/xaiAuth.ts.
  // Browser PKCE against https://auth.x.ai with a loopback callback on
  // http://127.0.0.1:56121/callback; when that fixed port is taken (e.g. an
  // OpenClaw CLI login), falls back to the device-code flow and streams the
  // user code to the renderer via 'xai-oauth:device-code'. The credential is
  // written into the OpenClaw auth-profiles store, where the runtime's xai
  // plugin injects and auto-refreshes the Bearer token.
  ipcMain.handle('xai-oauth:start', async (event) => {
    const xaiAuth = await import('./libs/xaiAuth');
    try {
      let result;
      try {
        result = await xaiAuth.startXaiOAuthLogin();
      } catch (err) {
        if (!(err instanceof xaiAuth.XaiCallbackPortBusyError)) throw err;
        result = await xaiAuth.startXaiDeviceCodeLogin((info) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send('xai-oauth:device-code', info);
          }
        });
      }
      // The xai provider entry is only emitted into openclaw.json once a
      // credential exists — sync now so the change takes effect immediately.
      void syncOpenClawConfig({ reason: 'xai-oauth-login' });
      return {
        success: true as const,
        email: result.email ?? null,
        flow: result.flow,
      };
    } catch (error) {
      return {
        success: false as const,
        error: error instanceof Error ? error.message : 'xAI login failed',
      };
    }
  });

  ipcMain.handle('xai-oauth:cancel', async () => {
    const { cancelXaiLogin } = await import('./libs/xaiAuth');
    cancelXaiLogin();
  });

  ipcMain.handle('xai-oauth:logout', async () => {
    const { logoutXai } = await import('./libs/xaiAuth');
    await logoutXai();
    void syncOpenClawConfig({ reason: 'xai-oauth-logout' });
  });

  ipcMain.handle('xai-oauth:status', async () => {
    const { getXaiOAuthStatus } = await import('./libs/xaiAuth');
    return getXaiOAuthStatus();
  });

  ipcMain.handle(CoworkIpcChannel.GenerateSessionTitle, async (event, request: GenerateSessionTitleRequest) => {
    if (event.sender !== mainWindow?.webContents) return null;
    return sessionTitleGenerator.generate(request);
  });

  ipcMain.handle('get-recent-cwds', async (_event, limit?: number) => {
    const boundedLimit = limit ? Math.min(Math.max(limit, 1), 20) : 8;
    return getCoworkStore().listRecentCwds(boundedLimit, getCurrentRemoteOwner());
  });

  // Only reports whether a model is usable: the raw config carries API keys.
  ipcMain.handle('check-api-config', async () => {
    const { config, error } = resolveRawApiConfig();
    return { hasConfig: config !== null, error };
  });

  // Dialog handlers
  ipcMain.handle('dialog:selectDirectory', async event => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const dialogOptions = {
      properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
    };
    const result = ownerWindow
      ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return { success: true, path: null };
    }
    return { success: true, path: result.filePaths[0] };
  });

  ipcMain.handle(
    'dialog:selectFile',
    async (
      event,
      options?: { title?: string; filters?: { name: string; extensions: string[] }[] },
    ) => {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const dialogOptions = {
        properties: ['openFile'] as 'openFile'[],
        title: options?.title,
        filters: options?.filters,
      };
      const result = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, path: null };
      }
      return { success: true, path: result.filePaths[0] };
    },
  );

  ipcMain.handle(
    'dialog:selectFiles',
    async (
      event,
      options?: { title?: string; filters?: { name: string; extensions: string[] }[] },
    ) => {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const dialogOptions = {
        properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
        title: options?.title,
        filters: options?.filters,
      };
      const result = ownerWindow
        ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) {
        return { success: true, paths: [] };
      }
      return { success: true, paths: result.filePaths };
    },
  );

  ipcMain.handle(
    'dialog:showMessageBox',
    async (
      event,
      options: {
        message: string;
        type?: 'none' | 'info' | 'error' | 'question' | 'warning';
        title?: string;
      },
    ) => {
      const ownerWindow = BrowserWindow.fromWebContents(event.sender);
      const { dialog } = await import('electron');
      return dialog.showMessageBox(ownerWindow!, {
        type: options.type || 'warning',
        title: options.title || '',
        message: options.message,
        buttons: ['OK'],
      });
    },
  );

  ipcMain.handle(
    'dialog:saveInlineFile',
    async (
      _event,
      options?: { dataBase64?: string; fileName?: string; mimeType?: string; cwd?: string },
    ) => {
      try {
        const dataBase64 = typeof options?.dataBase64 === 'string' ? options.dataBase64.trim() : '';
        if (!dataBase64) {
          return { success: false, path: null, error: 'Missing file data' };
        }

        const buffer = Buffer.from(dataBase64, 'base64');
        if (!buffer.length) {
          return { success: false, path: null, error: 'Invalid file data' };
        }
        if (buffer.length > MAX_INLINE_ATTACHMENT_BYTES) {
          return {
            success: false,
            path: null,
            error: `File too large (max ${Math.floor(MAX_INLINE_ATTACHMENT_BYTES / (1024 * 1024))}MB)`,
          };
        }

        const dir = resolveInlineAttachmentDir(options?.cwd);
        await fs.promises.mkdir(dir, { recursive: true });
        const coworkTempRoot = findCoworkTempRoot(dir);
        if (coworkTempRoot) {
          ensureCoworkTempGitignore(coworkTempRoot);
        }

        const safeFileName = sanitizeAttachmentFileName(options?.fileName);
        const extension = inferAttachmentExtension(safeFileName, options?.mimeType);
        const baseName = extension ? safeFileName.slice(0, -extension.length) : safeFileName;
        const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const finalName = `${baseName || 'attachment'}-${uniqueSuffix}${extension}`;
        const outputPath = path.join(dir, finalName);

        await fs.promises.writeFile(outputPath, buffer);
        return { success: true, path: outputPath };
      } catch (error) {
        return {
          success: false,
          path: null,
          error: error instanceof Error ? error.message : 'Failed to save inline file',
        };
      }
    },
  );

  // Read a local file as a data URL (data:<mime>;base64,...)
  const MAX_READ_AS_DATA_URL_BYTES = 100 * 1024 * 1024;
  const MIME_BY_EXT: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.tiff': 'image/tiff',
    '.tif': 'image/tiff',
    '.ico': 'image/x-icon',
    '.avif': 'image/avif',
  };
  ipcMain.handle(
    DialogIpc.ReadFileAsDataUrl,
    async (
      _event,
      filePath?: string,
      access?: ArtifactFileAccess,
    ): Promise<{ success: boolean; dataUrl?: string; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const lease = captureLibraryFileAccess(resolvedPath, access);
        const stat = await fs.promises.stat(resolvedPath);
        lease.assertAllowed();
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }
        if (stat.size > MAX_READ_AS_DATA_URL_BYTES) {
          return {
            success: false,
            error: `File too large (max ${Math.floor(MAX_READ_AS_DATA_URL_BYTES / (1024 * 1024))}MB)`,
          };
        }
        lease.assertAllowed();
        const buffer = await fs.promises.readFile(resolvedPath);
        lease.assertAllowed();
        const ext = path.extname(resolvedPath).toLowerCase();
        const mimeType = MIME_BY_EXT[ext] || 'application/octet-stream';
        const base64 = buffer.toString('base64');
        return { success: true, dataUrl: `data:${mimeType};base64,${base64}` };
      } catch (error) {
        console.warn('[Dialog] failed to read file as data URL:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read file',
        };
      }
    },
  );

  ipcMain.handle(
    DialogIpc.StatFile,
    async (_event, filePath?: string, access?: ArtifactFileAccess): Promise<{ success: boolean; isFile?: boolean; isDirectory?: boolean; size?: number; mtimeMs?: number; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const lease = captureLibraryFileAccess(resolvedPath, access);
        const stat = await fs.promises.stat(resolvedPath);
        lease.assertAllowed();
        return {
          success: true,
          isFile: stat.isFile(),
          isDirectory: stat.isDirectory(),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to stat file',
        };
      }
    }
  );

  const MAX_READ_TEXT_FILE_BYTES = 2 * 1024 * 1024;
  ipcMain.handle(
    DialogIpc.ReadTextFile,
    async (_event, filePath?: string, access?: ArtifactFileAccess, validateText?: boolean): Promise<{ success: boolean; content?: string; size?: number; readBytes?: number; validUtf8Text?: boolean; truncated?: boolean; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const lease = captureLibraryFileAccess(resolvedPath, access);
        const stat = await fs.promises.stat(resolvedPath);
        lease.assertAllowed();
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }

        const truncated = stat.size > MAX_READ_TEXT_FILE_BYTES;
        lease.assertAllowed();
        const handle = await fs.promises.open(resolvedPath, 'r');
        try {
          const bytesToRead = Math.min(stat.size, MAX_READ_TEXT_FILE_BYTES);
          const buffer = Buffer.alloc(bytesToRead);
          const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
          lease.assertAllowed();
          const bytes = buffer.subarray(0, bytesRead);
          let validUtf8Text: boolean | undefined;
          if (validateText === true) {
            validUtf8Text = false;
            if (stat.size <= 200 * 1024 * 1024) {
              const decoder = new TextDecoder('utf-8', { fatal: true });
              const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
              try {
                let valid = !controls.test(decoder.decode(bytes, { stream: true }));
                let offset = bytesRead;
                const chunk = Buffer.alloc(Math.min(64 * 1024, stat.size - offset));
                while (valid && offset < stat.size) {
                  lease.assertAllowed();
                  const read = await handle.read(chunk, 0, Math.min(stat.size - offset, chunk.length), offset);
                  if (!read.bytesRead) break;
                  valid = !controls.test(decoder.decode(chunk.subarray(0, read.bytesRead), { stream: true }));
                  offset += read.bytesRead;
                }
                const after = await handle.stat();
                validUtf8Text = valid && offset === stat.size && !controls.test(decoder.decode())
                  && after.dev === stat.dev && after.ino === stat.ino && after.ctimeMs === stat.ctimeMs;
              } catch { validUtf8Text = false; }
            }
          }
          return {
            success: true,
            content: bytes.toString('utf8'),
            ...(validUtf8Text !== undefined ? { validUtf8Text } : {}),
            size: stat.size,
            readBytes: bytesRead,
            truncated,
          };
        } finally {
          await handle.close();
          lease.assertAllowed();
        }
      } catch (error) {
        console.warn('[Dialog] failed to read text file:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read file',
        };
      }
    }
  );

  ipcMain.handle(
    DialogIpc.SaveFileCopy,
    async (
      event,
      filePath?: string,
      access?: ArtifactFileAccess,
    ): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }> => {
      try {
        if (typeof filePath !== 'string' || !filePath.trim()) {
          return { success: false, error: 'Missing file path' };
        }
        const resolvedPath = path.resolve(filePath.trim());
        const lease = captureLibraryFileAccess(resolvedPath, access);
        const stat = await fs.promises.stat(resolvedPath);
        lease.assertAllowed();
        if (!stat.isFile()) {
          return { success: false, error: 'Not a file' };
        }
        const ownerWindow = BrowserWindow.fromWebContents(event.sender);
        const saveOptions = {
          defaultPath: path.join(app.getPath('downloads'), path.basename(resolvedPath)),
        };
        const saveResult = ownerWindow
          ? await dialog.showSaveDialog(ownerWindow, saveOptions)
          : await dialog.showSaveDialog(saveOptions);
        if (saveResult.canceled || !saveResult.filePath) {
          return { success: true, canceled: true };
        }
        lease.assertAllowed();
        await fs.promises.copyFile(resolvedPath, saveResult.filePath);
        lease.assertAllowed();
        return { success: true, canceled: false, path: saveResult.filePath };
      } catch (error) {
        console.warn('[Dialog] failed to save file copy:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to save file copy',
        };
      }
    },
  );

  const libraryThumbnailRenderer = new LibraryThumbnailRenderer({
    developmentServerUrl: isDev ? DEV_SERVER_URL : undefined,
    productionHtmlPath: path.join(__dirname, '../dist/library-thumbnail.html'),
  });
  const libraryThumbnailService = new LibraryThumbnailService({
    createThumbnail: async (filePath, size) => {
      try {
        return await libraryThumbnailRenderer.render(filePath, size);
      } catch (rendererError) {
        const extension = path.extname(filePath).toLowerCase();
        const rendererFailure = getLibraryThumbnailFailureDetails(
          rendererError,
          LibraryThumbnailFailureCode.RendererFailed,
        );
        console.warn('[LibraryThumbnail] Renderer failed; using native fallback', {
          extension,
          failureCode: rendererFailure.code,
          failureStage: rendererFailure.stage,
          sourceSizeBytes: rendererFailure.metrics?.sourceSizeBytes,
          slideCount: rendererFailure.metrics?.slideCount,
          imageCount: rendererFailure.metrics?.imageCount,
          renderDurationMs: rendererFailure.metrics?.renderDurationMs,
        });
        try {
          const image = await nativeImage.createThumbnailFromPath(filePath, size);
          if (image.isEmpty()) {
            throw new LibraryThumbnailError(
              LibraryThumbnailFailureCode.NativeThumbnailEmpty,
              'Thumbnail is empty',
            );
          }
          const rendererConfirmedIntentionalBlank = (
            rendererFailure.metrics?.sourceHasVisualContent === false
            && rendererFailure.metrics?.domHasVisualContent === false
          );
          if (shouldRejectNativeLibraryThumbnail({
            extension,
            platform: process.platform,
            rendererConfirmedIntentionalBlank,
            getBitmap: () => image.toBitmap(),
          })) {
            throw new LibraryThumbnailError(
              LibraryThumbnailFailureCode.NativeThumbnailBlank,
              'Native thumbnail is visually blank',
            );
          }
          return image.toPNG();
        } catch (nativeError) {
          const nativeFailure = getLibraryThumbnailFailureDetails(
            nativeError,
            LibraryThumbnailFailureCode.NativeThumbnailFailed,
          );
          console.error('[LibraryThumbnail] Renderer and native fallback failed', {
            extension,
            rendererFailureCode: rendererFailure.code,
            rendererFailureStage: rendererFailure.stage,
            nativeFailureCode: nativeFailure.code,
            nativeFailureStage: nativeFailure.stage,
            sourceSizeBytes: rendererFailure.metrics?.sourceSizeBytes,
            slideCount: rendererFailure.metrics?.slideCount,
          });
          const finalFailure = isLibraryThumbnailFailureRetryable(rendererFailure.code)
            ? nativeFailure
            : rendererFailure;
          throw new LibraryThumbnailError(
            finalFailure.code,
            `Failed to generate thumbnail (renderer: ${rendererFailure.message}; native: ${nativeFailure.message})`,
            rendererFailure.metrics,
          );
        }
      }
    },
    getCacheDirectory: () => path.join(app.getPath('userData'), 'library', 'thumbnails'),
    maxConcurrency: 1,
  });

  ipcMain.handle(
    DialogIpc.GenerateThumbnail,
    async (
      _event,
      request?: LibraryThumbnailGenerateRequest,
    ): Promise<LibraryThumbnailGenerateResponse> => {
      try {
        if (
          !request
          || typeof request.filePath !== 'string'
          || !request.filePath.trim()
          || typeof request.requestId !== 'string'
          || !request.requestId.trim()
        ) {
          return {
            success: false,
            error: 'Invalid thumbnail request',
            failureCode: LibraryThumbnailFailureCode.Unknown,
            retryable: false,
          };
        }
        const lease = captureLibraryFileAccess(request.filePath, request.access);
        const dataUrl = await libraryThumbnailService.generate(request.filePath, {
          requestId: request.requestId,
          priority: request.priority,
        });
        lease.assertAllowed();
        return { success: true, dataUrl };
      } catch (error) {
        const failure = getLibraryThumbnailFailureDetails(error);
        return {
          success: false,
          error: failure.message,
          failureCode: failure.code,
          failureStage: failure.stage,
          retryable: isLibraryThumbnailFailureRetryable(failure.code),
        };
      }
    },
  );

  ipcMain.handle(
    DialogIpc.CancelThumbnail,
    (_event, requestId?: string): { success: boolean; canceled: boolean } => ({
      success: true,
      canceled: typeof requestId === 'string' && requestId.trim().length > 0
        ? libraryThumbnailService.cancel(requestId)
        : false,
    }),
  );

  const getFileAccessFailureReason = (error: unknown): ShellOpenFailureReasonType => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return ShellOpenFailureReason.NotFound;
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return ShellOpenFailureReason.PermissionDenied;
    }
    return ShellOpenFailureReason.Unknown;
  };

  const getFailedShellPathStatus = async (
    operation: string,
    normalizedPath: string,
    fallbackError: string,
  ): Promise<{ success: false; error: string; reason: ShellOpenFailureReasonType }> => {
    try {
      await fs.promises.stat(normalizedPath);
      const status = {
        success: false,
        error: fallbackError,
        reason: ShellOpenFailureReason.OpenFailed,
      } as const;
      console.warn(`[Shell] failed to ${operation} because the system could not open the existing path:`, normalizedPath);
      return status;
    } catch (error) {
      const status = {
        success: false,
        error: fallbackError,
        reason: getFileAccessFailureReason(error),
      } as const;
      console.warn(`[Shell] failed to ${operation} because the path is not accessible:`, normalizedPath, error);
      return status;
    }
  };

  // Shell handlers - 打开文件/文件夹
  ipcMain.handle(ShellIpc.OpenPath, async (_event, filePath: string) => {
    try {
      const normalizedPath = normalizeWindowsShellPath(filePath);
      captureLibraryFileAccess(normalizedPath);
      const result = await shell.openPath(normalizedPath);
      if (result) {
        return await getFailedShellPathStatus('open local path', normalizedPath, result);
      }
      return { success: true };
    } catch (error) {
      if (error instanceof LibraryFileAccessError) {
        return { success: false, error: error.message, reason: ShellOpenFailureReason.Unknown };
      }
      const normalizedPath = normalizeWindowsShellPath(filePath);
      return await getFailedShellPathStatus(
        'open local path',
        normalizedPath,
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  });

  ipcMain.handle(ShellIpc.ShowItemInFolder, async (_event, filePath: string) => {
    try {
      const normalizedPath = normalizeWindowsShellPath(filePath);
      const lease = captureLibraryFileAccess(normalizedPath);
      try {
        await fs.promises.stat(normalizedPath);
      } catch (error) {
        console.warn('[Shell] failed to reveal local path because the path is not accessible:', normalizedPath, error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          reason: getFileAccessFailureReason(error),
        };
      }
      lease.assertAllowed();
      shell.showItemInFolder(normalizedPath);
      return { success: true };
    } catch (error) {
      console.warn('[Shell] failed to reveal local path because the system request failed:', filePath, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        reason: ShellOpenFailureReason.Unknown,
      };
    }
  });

  ipcMain.handle(ShellIpc.OpenExternal, async (_event, url: string) => {
    try {
      await shell.openExternal(url);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ShellIpc.OpenHtmlInBrowser, async (_event, htmlContent: string) => {
    try {
      const tmpDir = path.join(os.tmpdir(), 'lobsterai-preview');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFile = path.join(tmpDir, `preview-${Date.now()}.html`);
      fs.writeFileSync(tmpFile, htmlContent, 'utf-8');
      await shell.openPath(tmpFile);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ShellIpc.GetAppsForFile, async (_event, filePath: string) => {
    try {
      const { getAppsForFile } = await import('./shellApps');
      const apps = await getAppsForFile(filePath);
      return { success: true, apps };
    } catch (error) {
      return {
        success: false,
        apps: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  ipcMain.handle(ShellIpc.GetBrowserApps, async (_event, input: unknown) => {
    try {
      const options = sanitizeShellGetBrowserAppsInput(input);
      const { getBrowserApps } = await import('./shellApps');
      const apps = await getBrowserApps(options);
      return { success: true, apps };
    } catch (error) {
      return {
        success: false,
        apps: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  ipcMain.handle(ShellIpc.OpenPathWithApp, async (_event, filePath: string, appPath: string) => {
    const normalizedPath = normalizeWindowsShellPath(filePath);
    try {
      const lease = captureLibraryFileAccess(normalizedPath);
      const { openFileWithApp } = await import('./shellApps');
      lease.assertAllowed();
      await openFileWithApp(normalizedPath, appPath);
      return { success: true };
    } catch (error) {
      if (error instanceof LibraryFileAccessError) {
        return { success: false, error: error.message, reason: ShellOpenFailureReason.Unknown };
      }
      return await getFailedShellPathStatus(
        'open local path with selected app',
        normalizedPath,
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  });

  ipcMain.handle(ShellIpc.OpenUrlWithApp, async (_event, url: string, appPath: string) => {
    try {
      const { openUrlWithApp } = await import('./shellApps');
      await openUrlWithApp(url, appPath);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.warn('[Shell] failed to open URL with selected app:', url, appPath, error);
      return {
        success: false,
        error: message,
        reason: ShellOpenFailureReason.OpenFailed,
      };
    }
  });

  ipcMain.handle(ClipboardIpc.WriteText, async (_event, text: string) => {
    try {
      clipboard.writeText(text);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ClipboardIpc.WriteTextAndHtml, async (_event, content: { text?: unknown; html?: unknown }) => {
    try {
      if (typeof content?.text !== 'string' || typeof content?.html !== 'string') {
        return { success: false, error: 'Invalid clipboard content' };
      }
      clipboard.write({ text: content.text, html: content.html });
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ClipboardIpc.WriteImageFromFile, async (_event, filePath: string) => {
    try {
      captureLibraryFileAccess(filePath);
      const image = nativeImage.createFromPath(filePath);
      if (image.isEmpty()) {
        return { success: false, error: 'Failed to read image file' };
      }
      clipboard.writeImage(image);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ClipboardIpc.WriteImageFromDataUrl, async (_event, dataUrl: string) => {
    try {
      const image = nativeImage.createFromDataURL(dataUrl);
      if (image.isEmpty()) {
        return { success: false, error: 'Failed to read image data' };
      }
      clipboard.writeImage(image);
      return { success: true };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  const asrRealtimeWsOriginStripper = createAsrRealtimeWsOriginStripper();
  const asrDeps = {
    getAuthTokens,
    fetchWithAuth,
    getServerApiBaseUrl,
    onRealtimeSessionCreated: (wsUrl: string, webContentsId: number, expiresInSeconds?: number) => {
      asrRealtimeWsOriginStripper.allow(wsUrl, webContentsId, expiresInSeconds);
    },
  };
  createRealtimeAsrSessionForIm = (options?: AsrRealtimeSessionRequest) =>
    createRealtimeAsrSession(asrDeps, options);
  registerAsrIpcHandlers(asrDeps);

  const desktopLanguageClient = new CompanionLanguageClient({
    reportAnalytics: event => getMainLogReporter().report(event),
    fetchWithAuth, fetchAnonymous: (url, options) => net.fetch(url, options),
    getInstallationId: getOrCreateInstallationId, getServerApiBaseUrl, getSessionKey: getAuthSessionKey,
  });
  messageSpeechController = new MessageSpeechController({
    getMainWindow: () => mainWindow,
    beforeStart: () => desktopCompanionManager?.stopSpeech(),
    client: new CompanionLanguageClient({
      reportAnalytics: event => getMainLogReporter().report(event),
      analyticsSource: CompanionAnalyticsSource.MainChat,
      fetchWithAuth, fetchAnonymous: (url, options) => net.fetch(url, options),
      getInstallationId: getOrCreateInstallationId, getServerApiBaseUrl, getSessionKey: getAuthSessionKey,
    }),
  });

  registerSiteIpcHandlers({
    fetchWithAuth: (url, options) => {
      const { scopedFetch } = capturePublishingRequest();
      return scopedFetch(url, options);
    },
    getServerApiBaseUrl,
  });

  registerMarkdownEditingHandlers(
    () => mainWindow,
    captureLibraryFileAccess,
    () => rightSidebarSlots?.getTrustedSurfaceContents() ?? [],
  );
  registerArtifactWorkspaceHandlers({
    getSessionCwd: sessionId => canViewCoworkSession(sessionId) ? getCoworkStore().getSession(sessionId, 0)?.cwd : undefined,
    capture: captureLibraryFileAccess,
    getDefaultCwd: () => getCoworkStore().getConfig().workingDirectory.trim() || undefined,
  });
  const wordPanel = registerWordPanelHandlers({
    getWindow: () => mainWindow, capture: captureLibraryFileAccess, preload: path.join(__dirname, 'wordPanelPreload.js'),
    pageUrl: isDev ? new URL('word-panel.html', DEV_SERVER_URL).href : pathToFileURL(path.join(__dirname, '../dist/word-panel.html')).href,
  });
  officeEditing.register(() => mainWindow, wordPanel, captureLibraryFileAccess);
  rightSidebarSlots = registerRightSidebarSlotHandlers({
    getWindow: () => mainWindow,
    getBootstrap: () => dshBootstrap,
    getCoworkStore: () => (accountRuntimeReady && remoteCredentialsAllowed && !isAuthGateBlocked() ? getCoworkStore() : null),
    getWordPanel: () => wordPanel,
    getOfficeEditing: () => officeEditing,
    getAgentBrowser: () => getAgentBrowserHost(),
    captureFileAccess: captureLibraryFileAccess,
    canView: id => accountRuntimeReady && remoteCredentialsAllowed && !isAuthGateBlocked() && canViewCoworkSession(id),
    getAppearance: () => {
      const theme = getInitialTheme();
      const lang = getLanguage();
      return { language: lang === 'en' ? 'en' : 'zh', theme, dark: theme === 'dark' };
    },
    browserPreload: BROWSER_ANNOTATION_PRELOAD_PATH,
    artifactSurfacePreload: path.join(__dirname, 'preload.js'),
    artifactSurfacePageUrl: isDev
      ? new URL('artifact-surface.html', DEV_SERVER_URL).href
      : pathToFileURL(path.join(__dirname, '../dist/artifact-surface.html')).href,
  });
  if (dshBootstrap) rightSidebarSlots.attachBootstrap(dshBootstrap);
  const pdfClient = getDshPdfPluginClient();
  pdfPanelBridge = registerPdfHandlers({
    getWindow: () => mainWindow,
    pluginClient: pdfClient,
    capture: captureLibraryFileAccess,
  });
  pdfClient.startEventLoop({
    onNavigate: payload => pdfPanelBridge?.notifyNavigate(payload),
    onDocumentUpdated: payload => pdfPanelBridge?.notifyDocumentUpdated(payload),
  });

  // ---- artifact file watching ----
  const artifactFileWatcher = new ArtifactFileWatcher<WebContents>({
    onChange: (filePath, owners) => {
      for (const owner of owners) {
        try { captureLibraryFileAccess(filePath); } catch { continue; }
        if (!owner.isDestroyed()) owner.send(ArtifactPreviewIpc.FileChanged, { filePath });
      }
    },
  });
  const artifactFileWatchOwners = new WeakSet<WebContents>();

  ipcMain.handle(ArtifactPreviewIpc.WatchFile, (event, filePath: unknown) => {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) return;
    try { captureLibraryFileAccess(filePath); } catch { return; }
    const owner = event.sender;
    if (!artifactFileWatchOwners.has(owner)) {
      artifactFileWatchOwners.add(owner);
      // A reloaded or crashed renderer never unsubscribes.
      const release = () => artifactFileWatcher.releaseOwner(owner);
      owner.once('destroyed', release);
      owner.on('render-process-gone', release);
      owner.on('did-navigate', release);
    }
    artifactFileWatcher.watch(filePath, owner);
  });

  ipcMain.handle(ArtifactPreviewIpc.UnwatchFile, (event, filePath: unknown) => {
    if (typeof filePath === 'string') artifactFileWatcher.unwatch(filePath, event.sender);
  });

  ipcMain.handle(ArtifactPreviewIpc.CreateSession, async (_event, filePath: string, access?: ArtifactFileAccess) => {
    try {
      const lease = captureLibraryFileAccess(filePath, access);
      const result = await createPreviewSession(filePath, lease.assertAllowed);
      return { success: true, ...result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ArtifactPreviewIpc.CreateOfficeSession, async (_event, filePath: string, access?: ArtifactFileAccess) => {
    try {
      const lease = captureLibraryFileAccess(filePath, access);
      const result = await createOfficePreviewSession(filePath, lease.assertAllowed);
      return { success: true, ...result };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ArtifactPreviewIpc.DestroySession, async (_event, sessionId: string) => {
    destroyPreviewSession(sessionId);
    return { success: true };
  });

  ipcMain.handle(ArtifactPreviewIpc.ClearBrowserCookies, async () => {
    try {
      await session.fromPartition(ArtifactBrowserPartition.Default).clearStorageData({
        storages: ['cookies'],
      });
      return { success: true };
    } catch (error) {
      console.error('[ArtifactBrowser] failed to clear browser cookies:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.handle(ArtifactPreviewIpc.ClearBrowserCache, async () => {
    try {
      await session.fromPartition(ArtifactBrowserPartition.Default).clearCache();
      return { success: true };
    } catch (error) {
      console.error('[ArtifactBrowser] failed to clear browser cache:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  const browserAnnotationAssetStore = new BrowserAnnotationAssetStore(
    path.join(app.getPath('userData'), 'browser-annotation-assets'),
  );
  ipcMain.handle(
    ArtifactPreviewIpc.SaveBrowserAnnotationAsset,
    (_event, input: SaveBrowserAnnotationAssetInput) => {
      try {
        return { success: true, asset: browserAnnotationAssetStore.save(input) };
      } catch (error) {
        console.error('[BrowserAnnotation] failed to save screenshot asset:', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );
  ipcMain.handle(
    ArtifactPreviewIpc.ReadBrowserAnnotationAsset,
    (_event, input: BrowserAnnotationAssetIdentity) => {
      try {
        return { success: true, ...browserAnnotationAssetStore.read(input) };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );
  ipcMain.handle(
    ArtifactPreviewIpc.DeleteBrowserAnnotationAsset,
    (_event, input: BrowserAnnotationAssetIdentity) => {
      try {
        browserAnnotationAssetStore.delete(input);
        return { success: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );
  ipcMain.handle(
    ArtifactPreviewIpc.DeleteBrowserAnnotationBatchAssets,
    (_event, input: Pick<BrowserAnnotationAssetIdentity, 'draftKey' | 'batchId'>) => {
      try {
        browserAnnotationAssetStore.deleteBatch(input);
        return { success: true };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    },
  );

  ipcMain.handle(
    LocalWebServicesIpc.List,
    async (_event, options?: ListLocalWebServicesOptions) => {
      let ownDevServerPort: number | null = null;
      if (isDev) {
        try {
          const parsed = new URL(DEV_SERVER_URL);
          if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]') {
            const parsedPort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
            if (Number.isInteger(parsedPort) && parsedPort > 0) ownDevServerPort = parsedPort;
          }
        } catch {
          ownDevServerPort = null;
        }
      }
      const preferredPorts = sanitizeLocalWebServicePorts(options?.preferredPorts);
      const ports = Array.from(new Set([...preferredPorts, ...LOCAL_WEB_SERVICE_PORTS]))
        .filter(port => port !== ownDevServerPort)
        .sort((a, b) => a - b);
      const results = await Promise.all(ports.map(port => probeLocalWebService(port)));
      return results.filter((service): service is LocalWebService => service !== null);
    },
  );

  ipcMain.handle(AppUpdateIpc.GetState, async () => {
    return getAppUpdateCoordinator().getState();
  });

  ipcMain.handle(AppUpdateIpc.CheckNow, async (_event, options?: { manual?: boolean }) => {
    return getAppUpdateCoordinator().checkNow(options);
  });

  ipcMain.handle(AppUpdateIpc.RetryDownload, async () => {
    const state = await getAppUpdateCoordinator().retryDownload();
    return { success: true, state };
  });

  ipcMain.handle(AppUpdateIpc.InstallReady, async () => {
    return getAppUpdateCoordinator().installReadyUpdate();
  });

  ipcMain.handle(AppUpdateIpc.GetCompletedUpdate, async () => {
    return getAppUpdateCoordinator().consumeCompletedUpdate();
  });

  // Installing quits the app, so the renderer asks before interrupting a
  // running agent turn or scheduled task.
  ipcMain.handle(AppUpdateIpc.GetActiveWorkloads, async (): Promise<AppUpdateActiveWorkloads> => {
    return { hasActiveWorkloads: hasActiveGatewayWorkloads() };
  });

  // Helper: detect if a URL belongs to GitHub Copilot and apply token refresh on 401.
  const isCopilotUrl = (url: string) => isUrlOnDomain(url, 'githubcopilot.com');
  const retryCopilotWithRefreshedToken = async (opts: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
  }): Promise<{ headers: Record<string, string>; retried: boolean }> => {
    try {
      const state = await refreshCopilotTokenNow();
      const refreshedHeaders = { ...opts.headers, Authorization: `Bearer ${state.copilotToken}` };
      console.log('[CopilotRetry] token refreshed, retrying request');
      return { headers: refreshedHeaders, retried: true };
    } catch (err) {
      console.warn('[CopilotRetry] token refresh failed, not retrying:', err);
      return { headers: opts.headers, retried: false };
    }
  };

  // API 代理处理程序 - 解决 CORS 问题
  ipcMain.handle(
    'api:fetch',
    async (
      _event,
      options: {
        url: string;
        method: string;
        headers: Record<string, string>;
        body?: string;
      },
    ) => {
      const sanitizedUrl = sanitizeUrlForLog(options.url);
      // Analytics beacons are traced by the reporter itself ([LogReporter]
      // lines); logging them here again would only add noise.
      const logTraffic = !isAnalyticsEndpointUrl(options.url);
      if (logTraffic) {
        console.log(
          `[api:fetch] ${options.method} ${sanitizedUrl}, headers: ${serializeForLog(options.headers)}, body: ${options.body}`,
        );
      }

      const doFetch = async (headers: Record<string, string>) => {
        const response = await session.defaultSession.fetch(options.url, {
          method: options.method,
          headers,
          body: options.body,
        });

        const contentType = response.headers.get('content-type') || '';
        let data: string | object;

        if (contentType.includes('text/event-stream')) {
          data = await response.text();
        } else if (contentType.includes('application/json')) {
          data = await response.json();
        } else {
          data = await response.text();
        }

        return {
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          data,
        };
      };

      try {
        let result = await doFetch(options.headers);
        if (logTraffic) {
          console.log(
            `[api:fetch] ${options.method} ${sanitizedUrl} -> ${result.status} ${result.statusText}`,
            typeof result.data === 'object' ? JSON.stringify(result.data) : result.data,
          );
        }

        // Auto-retry once for Copilot 401/403
        if (
          !result.ok &&
          (result.status === 401 || result.status === 403) &&
          isCopilotUrl(options.url)
        ) {
          console.log('[api:fetch] Copilot auth error, attempting token refresh and retry');
          const { headers: refreshedHeaders, retried } =
            await retryCopilotWithRefreshedToken(options);
          if (retried) {
            result = await doFetch(refreshedHeaders);
            console.log(`[api:fetch] retry -> ${result.status} ${result.statusText}`);
          }
        }

        return result;
      } catch (error) {
        console.error(
          `[api:fetch] ${options.method} ${sanitizedUrl} -> ERROR:`,
          error instanceof Error ? error.message : error,
        );
        return {
          ok: false,
          status: 0,
          statusText: error instanceof Error ? error.message : 'Network error',
          headers: {},
          data: null,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    },
  );

  // SSE 流式 API 代理
  ipcMain.handle(
    'api:stream',
    async (
      event,
      options: {
        url: string;
        method: string;
        headers: Record<string, string>;
        body?: string;
        requestId: string;
      },
    ) => {
      const controller = new AbortController();

      // 存储 controller 以便后续取消
      activeStreamControllers.set(options.requestId, controller);

      try {
        let response = await session.defaultSession.fetch(options.url, {
          method: options.method,
          headers: options.headers,
          body: options.body,
          signal: controller.signal,
        });

        // Auto-retry once for Copilot 401/403
        if (
          !response.ok &&
          (response.status === 401 || response.status === 403) &&
          isCopilotUrl(options.url)
        ) {
          console.log('[api:stream] Copilot auth error, attempting token refresh and retry');
          const { headers: refreshedHeaders, retried } =
            await retryCopilotWithRefreshedToken(options);
          if (retried) {
            response = await session.defaultSession.fetch(options.url, {
              method: options.method,
              headers: refreshedHeaders,
              body: options.body,
              signal: controller.signal,
            });
            console.log(`[api:stream] retry -> ${response.status} ${response.statusText}`);
          }
        }

        if (!response.ok) {
          const errorData = await response.text();
          activeStreamControllers.delete(options.requestId);
          return {
            ok: false,
            status: response.status,
            statusText: response.statusText,
            error: errorData,
          };
        }

        if (!response.body) {
          activeStreamControllers.delete(options.requestId);
          return {
            ok: false,
            status: response.status,
            statusText: 'No response body',
          };
        }

        // 读取流式响应并通过 IPC 发送
        const reader = response.body.getReader();
        const decoder = new TextDecoder();

        const readStream = async () => {
          try {
            while (true) {
              const { value, done } = await reader.read();
              if (done) {
                event.sender.send(`api:stream:${options.requestId}:done`);
                break;
              }
              const chunk = decoder.decode(value);
              event.sender.send(`api:stream:${options.requestId}:data`, chunk);
            }
          } catch (error) {
            if (error instanceof Error && error.name === 'AbortError') {
              event.sender.send(`api:stream:${options.requestId}:abort`);
            } else {
              event.sender.send(
                `api:stream:${options.requestId}:error`,
                error instanceof Error ? error.message : 'Stream error',
              );
            }
          } finally {
            activeStreamControllers.delete(options.requestId);
          }
        };

        // 异步读取流，立即返回成功状态
        readStream();

        return {
          ok: true,
          status: response.status,
          statusText: response.statusText,
        };
      } catch (error) {
        activeStreamControllers.delete(options.requestId);
        return {
          ok: false,
          status: 0,
          statusText: error instanceof Error ? error.message : 'Network error',
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    },
  );

  // 取消流式请求
  ipcMain.handle('api:stream:cancel', (_event, requestId: string) => {
    const controller = activeStreamControllers.get(requestId);
    if (controller) {
      controller.abort();
      activeStreamControllers.delete(requestId);
      return true;
    }
    return false;
  });

  // ─── end OAuth ───

  // 企微 SDK 授权弹窗白名单域名
  const WECOM_AUTH_HOSTNAMES = new Set([
    'work.weixin.qq.com',
    'open.work.weixin.qq.com',
    'wwcdn.weixin.qq.com',
  ]);

  const isWecomAuthUrl = (url: string): boolean => {
    try {
      const hostname = new URL(url).hostname;
      return WECOM_AUTH_HOSTNAMES.has(hostname);
    } catch {
      return false;
    }
  };

  const isArtifactSandboxUrl = (url: string): boolean => {
    try {
      const pathname = new URL(url).pathname;
      return (
        pathname.endsWith('/artifact-react-sandbox.html') ||
        pathname.includes('/vendor/react.production.min.js') ||
        pathname.includes('/vendor/react-dom.production.min.js') ||
        pathname.includes('/vendor/babel.min.js')
      );
    } catch {
      return false;
    }
  };

  // 设置 Content Security Policy
  const sanitizeResponseHeaders = (
    headers: Record<string, string[]> | undefined
  ): Record<string, string[]> => {
    if (!headers) return {};
    const result: Record<string, string[]> = {};
    for (const [key, values] of Object.entries(headers)) {
      const safe = values.filter(v => {
        for (let i = 0; i < v.length; i++) {
          if (v.charCodeAt(i) > 255) return false;
        }
        return true;
      });
      if (safe.length > 0) {
        result[key] = safe;
      }
    }
    return result;
  };

  const setContentSecurityPolicy = () => {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      // 跳过企微授权页面，让其使用自身的 CSP（否则外部脚本被阻止导致空白页）
      if (isWecomAuthUrl(details.url)) {
        callback({ responseHeaders: sanitizeResponseHeaders(details.responseHeaders) });
        return;
      }

      // 跳过 artifact 沙箱及其 vendor 脚本的 CSP（iframe sandbox="allow-scripts" 隔离）
      if (isArtifactSandboxUrl(details.url)) {
        callback({ responseHeaders: sanitizeResponseHeaders(details.responseHeaders) });
        return;
      }

      // 跳过 HTML 预览服务器的 CSP（本地 HTTP Server 提供文件类 HTML 预览）
      if (isPreviewServerUrl(details.url)) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }

      // 跳过 Chromium 内置 PDF 查看器及其 chrome:// 资源，避免应用级 CSP 拦截 NativePdfSubRenderer
      if (
        details.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')
        || details.url.startsWith('chrome://')
      ) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }

      const devPort = process.env.ELECTRON_START_URL?.match(/:(\d+)/)?.[1] || '5175';
      // Local Word shaping needs WASM compilation, without enabling JavaScript eval.
      const wordWasmSource = wordPanel.isDocument(details.url, details.webContentsId)
        ? " 'wasm-unsafe-eval'" : '';
      const cspDirectives = [
        "default-src 'self'",
        isDev
          ? `script-src 'self'${wordWasmSource} 'unsafe-inline' http://localhost:${devPort} ws://localhost:${devPort}`
          : `script-src 'self'${wordWasmSource}`,
        "style-src 'self' 'unsafe-inline' https:",
        `img-src 'self' data: blob: https: http: ${ArtifactPreviewProtocol.LocalFile}: ${SKIN_PRIVILEGED_SCHEME.scheme}:`,
        // 允许连接到所有域名，不做限制
        'connect-src *',
        "font-src 'self' data: blob: https:",
        `media-src 'self' data: blob: file: https: http: ${ArtifactPreviewProtocol.LocalFile}:`,
        "worker-src 'self' blob:",
        "frame-src 'self' file: http://127.0.0.1:*",
      ];

      callback({
        responseHeaders: {
          ...sanitizeResponseHeaders(details.responseHeaders),
          'Content-Security-Policy': cspDirectives.join('; '),
        },
      });
    });
  };

  // 创建主窗口
  const createWindow = () => {
    if (isQuitting) return;
    // 如果窗口已经存在，就不再创建新窗口
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      if (!mainWindow.isFocused()) mainWindow.focus();
      return;
    }
    mainWindow = null;
    isOpenSessionFromNotificationReady = false;
    hasRenderedFirstFrame = false;
    pendingShowOnFirstFrame = false;

    const initialWindowState = resolveInitialAppWindowState(
      getStore().get(AppWindowStoreKey.State),
      windowStatePersist.getDisplayWorkAreas(),
    );
    const { isMaximized: shouldRestoreMaximized, ...initialWindowBounds } = initialWindowState;

    mainWindow = new BrowserWindow({
      ...initialWindowBounds,
      minWidth: MIN_APP_WINDOW_WIDTH,
      minHeight: MIN_APP_WINDOW_HEIGHT,
      title: APP_NAME,
      icon: getAppIconPath(),
      ...(isMac
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION,
          }
        : isWindows
          ? {
              frame: false,
              titleBarStyle: 'hidden' as const,
            }
          : {
              titleBarStyle: 'hidden' as const,
              titleBarOverlay: getTitleBarOverlayOptions(),
            }),
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        preload: PRELOAD_PATH,
        additionalArguments: isWebuiChatEnabled() ? [] : [NATIVE_CHAT_ARGUMENT],
        backgroundThrottling: false,
        devTools: isDev,
        spellcheck: false,
        webviewTag: true,
        enableWebSQL: false,
        autoplayPolicy: 'document-user-activation-required',
        disableDialogs: true,
        navigateOnDragDrop: false,
      },
      backgroundColor: getInitialTheme() === 'dark' ? '#0F1117' : '#FFFFFF',
      show: false,
      autoHideMenuBar: true,
      enableLargerThanScreen: false,
    });
    const createdMainWindow = mainWindow;

    // 设置 macOS Dock 图标（开发模式下 Electron 默认图标不是应用 Logo）
    if (isMac && isDev) {
      const iconPath = getNotificationIconPath();
      if (iconPath) {
        app.dock.setIcon(nativeImage.createFromPath(iconPath));
      }
    }

    // 禁用窗口菜单
    mainWindow.setMenu(null);
    installEditContextMenu(mainWindow.webContents);
    installMainWindowZoom(mainWindow, { isMac });

    // 处理 window.open 请求（企微 SDK 授权弹窗等）
    mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
      if (isWecomAuthUrl(url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            ...(frameName === 'WecomAIBotAuthWindow' && {
              parent: createdMainWindow,
              modal: true,
              show: true,
            }),
            width: 950,
            height: 640,
            title: '企业微信授权',
            autoHideMenuBar: true,
            webPreferences: {
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
            },
          },
        };
      }
      shell.openExternal(url);
      return { action: 'deny' };
    });

    mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
      const rawSrc = (params.src ?? '').trim();
      const dshOrigin = dshBootstrap?.hostManager?.getStatus().origin ?? null;
      const isDshEmbedWebview =
        params.partition === DSH_ECOSYSTEM_PARTITION
        && isAllowedDshEmbedWebviewUrl(rawSrc, dshOrigin);

      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.plugins = false;
      webPreferences.devTools = isDev;
      delete webPreferences.preload;

      if (isDshEmbedWebview) {
        webPreferences.partition = DSH_ECOSYSTEM_PARTITION;
        webPreferences.preload = DSH_EMBED_CATALOG_PRELOAD_PATH;
        params.partition = DSH_ECOSYSTEM_PARTITION;
        params.allowpopups = 'true';
      } else {
        webPreferences.partition = ArtifactBrowserPartition.Default;
        webPreferences.preload = BROWSER_ANNOTATION_PRELOAD_PATH;
        params.partition = ArtifactBrowserPartition.Default;
        // Keep allowpopups enabled so target="_blank" and window.open() reach
        // guestWebContents.setWindowOpenHandler below, which always denies native
        // windows and forwards valid http(s) URLs to open as a new browser tab.
        params.allowpopups = 'true';
      }

      const src = rawSrc.toLowerCase();
      if (src.startsWith('javascript:') || src.startsWith('data:') || src.startsWith('vbscript:')) {
        event.preventDefault();
      }
    });

    mainWindow.webContents.on('did-attach-webview', (_event, guestWebContents) => {
      if (guestWebContents.session === session.fromPartition(DSH_ECOSYSTEM_PARTITION)) {
        guestWebContents.ipc.on(SessionExtensionIpc.RuntimeCatalog, (ipcEvent, payload) => {
          const dshOrigin = dshBootstrap?.hostManager?.getStatus().origin ?? null;
          if (
            !dshOrigin
            || ipcEvent.sender !== guestWebContents
            || ipcEvent.senderFrame !== guestWebContents.mainFrame
            || !workbenchOriginMatches(guestWebContents.getURL(), dshOrigin)
          ) {
            return;
          }
          dshBootstrap?.sessionExtensionRegistry.updateRuntimeCatalog(payload);
        });
        guestWebContents.setWindowOpenHandler(({ url }) => {
          if (/^https?:\/\//i.test(url)) {
            void shell.openExternal(url);
          }
          return { action: 'deny' };
        });
        guestWebContents.on('will-navigate', (navEvent, navUrl) => {
          const dshOrigin = dshBootstrap?.hostManager?.getStatus().origin ?? null;
          if (!isAllowedDshEmbedWebviewUrl(navUrl, dshOrigin)) {
            navEvent.preventDefault();
            if (/^https?:\/\//i.test(navUrl)) {
              void shell.openExternal(navUrl);
            }
          }
        });
        return;
      }
      attachArtifactBrowserWindowOpenHandler(mainWindow.webContents, guestWebContents);
    });

    // 监听子窗口创建事件（企微授权弹窗安全限制）
    mainWindow.webContents.on('did-create-window', childWindow => {
      // 限制子窗口只能导航到企微域名，防止被劫持到其他站点
      childWindow.webContents.on('will-navigate', (event, navUrl) => {
        if (!isWecomAuthUrl(navUrl)) {
          event.preventDefault();
        }
      });
    });

    // 设置窗口的最小尺寸
    mainWindow.setMinimumSize(MIN_APP_WINDOW_WIDTH, MIN_APP_WINDOW_HEIGHT);
    if (shouldRestoreMaximized) {
      mainWindow.maximize();
    }

    const markFirstFrameRendered = (source: string) => {
      hasRenderedFirstFrame = true;
      releaseStartupHistory();
      if (pendingShowOnFirstFrame && mainWindow && !mainWindow.isDestroyed()) {
        pendingShowOnFirstFrame = false;
        focusMainWindow(`deferred activation (${source})`);
      }
    };

    const packagedLoadRecovery = isDev ? null : createPackagedMainWindowLoadRecovery({
      isTargetAvailable: () => !isQuitting && createdMainWindow === mainWindow && !createdMainWindow.isDestroyed(),
      isLoadingMainFrame: () => createdMainWindow.webContents.isLoadingMainFrame(),
      reloadDelayMs: windowReloadDelayMs,
      reload: reason => scheduleReload(reason, createdMainWindow.webContents),
    });

    // 兜底显示:首帧迟迟不来时,宁可让用户看到纯背景色的窗口,也不能看起来
    // "应用没打开"。开机自启保持仅托盘,不弹窗。
    const SHOW_FALLBACK_DELAY_MS = 10_000;
    const READY_TO_SHOW_FALLBACK_DELAY_MS = 1_500;
    const MainWindowReadySource = {
      ReadyToShow: 'ready-to-show',
      DidFinishLoadFallback: 'did-finish-load-fallback',
    } as const;
    type MainWindowReadySource = (typeof MainWindowReadySource)[keyof typeof MainWindowReadySource];
    let hasCompletedInitialReady = false;
    let readyFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const clearReadyFallback = () => {
      if (readyFallbackTimer) {
        clearTimeout(readyFallbackTimer);
        readyFallbackTimer = null;
      }
    };
    const showFallbackTimer = setTimeout(() => {
      if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
      // Development navigation has bounded recovery and a local error page.
      if (isDev || mainWindow.isVisible() || hasCompletedInitialReady) return;
      if (isAutoLaunched()) return;
      console.warn(
        `[Main] window not ready after ${SHOW_FALLBACK_DELAY_MS}ms, showing it before first paint`,
      );
      pendingShowOnFirstFrame = false;
      mainWindow.show();
    }, SHOW_FALLBACK_DELAY_MS);

    const completeInitialReady = (source: MainWindowReadySource) => {
      if (hasCompletedInitialReady) return;
      hasCompletedInitialReady = true;
      clearTimeout(showFallbackTimer);
      clearReadyFallback();
      if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;
      if (source !== MainWindowReadySource.ReadyToShow) {
        console.warn(`[Main] ready-to-show did not fire after did-finish-load, completing startup via ${source}`);
      }
      // 开机自启时不显示窗口，仅显示托盘图标
      if (!isAutoLaunched() && !mainWindow.isVisible()) {
        mainWindow.show();
      }
      markFirstFrameRendered(source);
      console.log('[Main] initial window ready', { pid: process.pid, source, visible: mainWindow.isVisible(), focused: mainWindow.isFocused() });
      // Initialize main-process i18n from stored language before creating UI elements.
      const initLang = getStore().get<{ language?: string }>('app_config')?.language;
      setLanguage(initLang === 'en' ? 'en' : 'zh');
      // 窗口就绪后创建系统托盘
      createTray(() => isQuitting ? null : mainWindow, {
        isEnabled: () => desktopCompanionManager?.getState().preferences.enabled ?? false,
        toggleEnabled: () => desktopCompanionManager?.setPreferences({
          enabled: !desktopCompanionManager.getState().preferences.enabled,
        }, CompanionAnalyticsSource.Tray),
        openPanel: () => desktopCompanionManager?.togglePanel(),
        isAuthGateBlocked,
      });

      // Start scheduler polling after the window is ready.
      if (!isAuthGateBlocked()) {
        try {
          getCronJobService().startPolling();
        } catch (err) {
          console.warn('[Main] LobsterScheduler not available yet:', err);
        }
      }
    };

    let hasOpenedDevelopmentTools = false;
    const developmentLoadRecovery: DevelopmentMainWindowLoadRecovery | null = isDev
      ? createDevelopmentMainWindowLoadRecovery({
          isTargetAvailable: () => !isQuitting && !createdMainWindow.isDestroyed(),
          isWaitingForResponse: () => createdMainWindow.webContents.isWaitingForResponse(),
          loadDevelopmentUrl: () => createdMainWindow.loadURL(DEV_SERVER_URL),
          loadErrorPage: () => createdMainWindow.loadFile(
            path.join(__dirname, '../resources/error.html'),
          ),
        })
      : null;

    mainWindow.webContents.on('did-finish-load', () => {
      developmentLoadRecovery?.handleDidFinishLoad();
      if (packagedLoadRecovery?.finished() === false) return;
      markFirstFrameRendered('did-finish-load');
      if (!hasCompletedInitialReady && !readyFallbackTimer) {
        readyFallbackTimer = setTimeout(() => {
          readyFallbackTimer = null;
          completeInitialReady(MainWindowReadySource.DidFinishLoadFallback);
        }, READY_TO_SHOW_FALLBACK_DELAY_MS);
      }
      if (
        shouldOpenDevTools
        && !hasOpenedDevelopmentTools
        && !createdMainWindow.isDestroyed()
      ) {
        hasOpenedDevelopmentTools = true;
        createdMainWindow.webContents.openDevTools({ mode: 'detach', activate: false });
      }
      windowStatePersist.emitState();
      if (dshBootstrap && !mainWindow?.isDestroyed()) {
        mainWindow.webContents.send(
          OpenClawEngineIpc.OnProgress,
          dshBootstrap.getEngineStatus(),
        );
      }
    });

    // 处理窗口关闭
    mainWindow.on('close', (e) => {
      windowStatePersist.cleanup();
      windowStatePersist.persist();
      console.log(`[Main] main window close event, isQuitting=${isQuitting}, isDev=${isDev}, platform=${process.platform}, fullscreen=${mainWindow?.isFullScreen() ?? false}, visible=${mainWindow?.isVisible() ?? false}`);

      // In development, close should actually quit so `npm run electron:dev`
      // restarts from a clean process. In production we keep tray behavior.
      if (mainWindow && !isQuitting && !isDev) {
        e.preventDefault();
        hideMainWindowForClose(mainWindow);
      }
    });

    mainWindow.on('focus', () => {
      getDesktopNotificationManager().handleWindowFocused();
    });
    mainWindow.on('show', () => agentBrowserHost?.setWindowVisible(true));
    mainWindow.on('restore', () => agentBrowserHost?.setWindowVisible(true));
    mainWindow.on('hide', () => agentBrowserHost?.setWindowVisible(false));
    mainWindow.on('minimize', () => agentBrowserHost?.setWindowVisible(false));

    // 处理渲染进程崩溃或退出
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      authCallbackRouter.markRendererUnavailable();
      console.error('Window render process gone:', details);
      scheduleReload('webContents-crashed');
    });

    // Register failure handling before the first navigation. In development,
    // the controller deduplicates the event and loadURL promise rejection.
    mainWindow.webContents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame) return;
        if (errorCode === MainWindowLoadErrorCode.Aborted) {
          developmentLoadRecovery?.handleDidFailLoad({
            errorCode,
            errorDescription,
            isMainFrame,
            validatedUrl: validatedURL,
          });
          return;
        }
        if (isDev) {
          developmentLoadRecovery?.handleDidFailLoad({
            errorCode,
            errorDescription,
            isMainFrame,
            validatedUrl: validatedURL,
          });
        } else {
          console.error('Page failed to load:', errorCode, errorDescription);
          packagedLoadRecovery?.failed();
        }
      },
    );
    mainWindow.webContents.on('did-navigate', () => packagedLoadRecovery?.progress('did-navigate'));
    mainWindow.webContents.on('dom-ready', () => packagedLoadRecovery?.progress('dom-ready'));
    mainWindow.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        packagedLoadRecovery?.start('did-start-navigation');
        isOpenSessionFromNotificationReady = false;
      }
      authCallbackRouter.handleNavigationStarted({ isMainFrame, isInPlace });
    });

    if (isDev) {
      developmentLoadRecovery?.start();
    } else {
      packagedLoadRecovery?.start('load-file');
      void createdMainWindow.loadFile(path.join(__dirname, '../dist/index.html')).catch(error => {
        console.error('[Main] failed to start loading the packaged renderer:', error);
      });
    }

    // 当窗口关闭时，清除引用
    mainWindow.on('closed', () => {
      developmentLoadRecovery?.dispose();
      packagedLoadRecovery?.dispose();
      clearTimeout(showFallbackTimer);
      clearReadyFallback();
      windowStatePersist.cleanup();
      authCallbackRouter.markRendererUnavailable();
      isOpenSessionFromNotificationReady = false;
      agentBrowserHost?.setWindowVisible(false);
      mainWindow = null;
    });

    windowStatePersist.bindWindowEvents(initialWindowBounds, shouldRestoreMaximized);

    // 等待内容加载完成后再显示窗口
    mainWindow.once('ready-to-show', () => {
      developmentLoadRecovery?.handleFirstPaint();
      if (packagedLoadRecovery?.finished() !== false) completeInitialReady(MainWindowReadySource.ReadyToShow);
    });
  };

  ensureMainWindowForReason = (reason: string): BrowserWindow | null => {
    if (isQuitting) return null;
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    console.log(`[Main] recreating main window after ${reason}`);
    createWindow();
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  };

  let isCleanupFinished = false;
  let isCleanupInProgress = false;

  // Read by the quit watchdog to report which cleanup step was in flight when
  // it had to force-exit.
  let currentAppCleanupStep = 'not-started';

  const runAppCleanup = async (
    reason = 'quit',
    options: { requireGatewayStopped?: boolean } = {},
  ): Promise<void> => {
    const cleanupStartedAt = Date.now();
    console.log(`[Main] App cleanup started for ${reason}`);
    remoteBridge?.beginShutdown();
    mobileAccountFence.dispose();
    remoteStartupReady = false;
    remoteInitialization.dispose();
    remoteSettingsController?.dispose();
    const quittingSessions = coworkEngineRouter?.getActiveSessionIds() ?? [];
    const confirmStops = reason === 'quit' && !options.requireGatewayStopped;
    if (confirmStops) {
      for (const id of quittingSessions) {
        try { remoteSessionCommands?.recovery.rememberStop(id); }
        catch (error) { console.warn('[RemoteControl] Could not persist shutdown stop intent', error); }
      }
      remoteBridge?.prioritizeRunUpdates(quittingSessions);
    }
    const gcStopped = remoteLocalGc?.stop().catch(error => console.warn('[RemoteGc] Interrupted cleanup', error));
    const finishRemoteShutdown = async () => {
      try {
        coworkEngineRouter?.stopAllSessions();
        if (confirmStops && quittingSessions.length) await remoteSessionCommands?.recovery.finishShutdown(quittingSessions, 1500);
      } finally {
        remoteSessionCommands?.recovery.dispose();
        const stopped = remoteBridge?.dispose();
        disposeRemoteSecurity?.();
        remoteNetworkTransport.dispose();
        await stopped;
        remotePerformance.stop();
      }
    };
    void remoteTelemetryRuntime?.dispose();
    currentAppCleanupStep = 'sync-teardown';
    // Tear down companion windows, shortcut and monitors before the first await
    // so nothing re-shows a window that hideAppWindowsForQuit() just hid.
    desktopCompanionManager?.dispose();
    desktopCompanionManager = null;
    messageSpeechController?.dispose();
    messageSpeechController = null;
    unsubscribeSkillConfigSync?.();
    unsubscribeSkillConfigSync = undefined;
    skillManager?.stopWatching();
    cancelAllMcpOAuthLogins();
    void neteaseMailDesktop.connection.cancelAuthorization();
    neteaseMailDesktop.host.invalidate();
    stopMediaPollTimer();
    pendingMediaTasks.clear();
    mediaTaskOwnerById.clear();
    mediaSelectionBySession.clear();
    mediaTurnAccountScopeBySession.clear();
    mediaTasksHandledByStatusPolling.clear();
    mediaStatusPollCounts.clear();
    const browserHost = agentBrowserHost;
    agentBrowserHost = null;
    await finishRemoteShutdown().catch(error => console.warn('[RemoteControl] Shutdown reconciliation deferred', error));
    dshPdfPluginClient?.stopEventLoop();
    // Stop the primary DSH host child process in parallel with local cleanup.
    const dshStopped = dshBootstrap?.stop().then((): null => null, error => {
      console.error('[DSH] Failed to stop DSH host:', error);
      return { error };
    });

    if (browserHost) {
      currentAppCleanupStep = 'agent-browser-storage';
      await browserHost.dispose().catch(error => {
        console.error('[AgentBrowserHost] Failed to flush persistent browser storage on quit:', error);
      });
    }
    if (externalBrowserHost) {
      currentAppCleanupStep = 'external-browser';
      await externalBrowserHost.dispose().catch(error => {
        console.warn('[ExternalBrowserHost] Could not close on quit:', error);
      });
      externalBrowserHost = null;
    }

    // Dispose hidden in-app web search page.
    currentAppCleanupStep = 'web-search-host';
    webSearchHost?.dispose();

    // Stop all IM gateways gracefully.
    imInboundHandler?.dispose();
    imInboundHandler = undefined;
    if (imGatewayManager) {
      currentAppCleanupStep = 'im-gateways';
      await imGatewayManager.stopAll().catch(err => {
        console.error('[IM Gateway] Error stopping gateways on quit:', err);
      });
    }

    currentAppCleanupStep = 'dsh-runtime';
    const stopFailure = await dshStopped;
    // Restore can bypass will-quit. Release runtime files after DSH stops
    // using them and before the profile can be replaced.
    skillManager?.team?.dispose();
    if (stopFailure && options.requireGatewayStopped) throw stopFailure.error;

    currentAppCleanupStep = 'html-preview-server';
    await stopHtmlPreviewServer().catch(error => {
      console.error('[HtmlPreviewServer] Failed to stop:', error);
    });

    await mcpRuntime?.stopAskUserServer().catch(error => {
      console.error('[AskUser] Failed to stop:', error);
    });
    stopModelAuthProxy();
    await stopActiveHostIpcServer().catch(error => {
      console.error('[HostIpcServer] Failed to stop:', error);
    });

    // Stop the cron job polling
    currentAppCleanupStep = 'cron-and-store';
    try {
      getCronJobService().stopPolling();
    } catch {
      // CronJobService may not have been initialized — safe to ignore.
    }

    unsubscribeLibrarySessionChanges?.();
    unsubscribeLibrarySessionChanges = null;
    libraryIndexService?.stop();
    libraryThumbnailRenderer.dispose();

    // A restored core must never share an open projection or history sidecar from the displaced profile.
    await gcStopped;
    await coworkStore?.remote.closeSynchronization();
    windowStatePersist.flushAndStop();
    if (reason === 'quit' && coworkStore) runPendingSqliteVacuum(coworkStore.remote.db);
    closeStoreAfterWindows(reason === 'quit', close => app.once('will-quit', close), closeAppStore);

    // Ensure workspaces/memory-fts.sqlite WAL handle is also closed before exit or restore.
    try {
      dshBootstrap?.memoryService.close();
    } catch {
      // Memory service may not have been initialized or already closed — safe to ignore.
    }

    // Destroyed last so the tray icon keeps reflecting that the process is
    // still alive while cleanup runs; destroying it first made a hung cleanup
    // look like a finished exit while the process lived on invisibly.
    destroyTray();
    currentAppCleanupStep = 'done';
    console.log(`[Main] App cleanup finished for ${reason} in ${Date.now() - cleanupStartedAt}ms`);
  };

  const closeAppStore = () => {
    try {
      if (store?.getDatabase().open) store.close();
    } catch (error) {
      console.error('[Main] Failed to close the application store:', error);
    }
  };
  const APP_GRACEFUL_QUIT_FALLBACK_MS = 3_000;

  // While the quit confirmation is open on macOS, the parentless alert runs a
  // nested native loop: app.exit() only stops that modal session and the main
  // loop never quits, leaving a process that ignores every later exit call
  // (process.exit is mapped to app.exit in Electron's main process, so it is
  // no escape either). Cleanup has already run by the time this is called, so
  // killing the process outright is safe; electron-log writes synchronously.
  const exitAppProcess = (code: number) => {
    // Forced exit bypasses will-quit.
    if (isCleanupFinished) closeAppStore();
    if (isMac && appQuitConfirmationGate.isPromptOpen()) {
      console.warn(`[Main] quit confirmation prompt still open, killing process instead of app.exit(${code})`);
      process.kill(process.pid, 'SIGKILL');
      return;
    }
    app.exit(code);
  };

  // Prefer app.quit() after normal cleanup so Chromium flushes Local State / Preferences
  // cleanly on Windows; keep a short fallback timer so a stuck native loop cannot linger.
  const finishGracefulAppQuit = (trigger: string) => {
    if (isMac && appQuitConfirmationGate.isPromptOpen()) {
      exitAppProcess(0);
      return;
    }
    const fallback = setTimeout(() => {
      console.warn(`[Main] Graceful app.quit() did not exit within ${APP_GRACEFUL_QUIT_FALLBACK_MS}ms (trigger=${trigger}), forcing exit`);
      exitAppProcess(0);
    }, APP_GRACEFUL_QUIT_FALLBACK_MS);
    fallback.unref?.();
    app.quit();
  };

  const runAppCleanupAndExit = (trigger: string) => {
    isCleanupInProgress = true;
    isQuitting = true;
    hideAppWindowsForQuit();

    const cancelWatchdog = watchAppCleanup({
      windows: isWindows,
      pendingChildExitMs: () => currentAppCleanupStep === 'dsh-runtime' ? dshBootstrap?.hostManager.getPendingExitMs() ?? 0 : 0,
      forceExit: timeoutMs => {
        console.error(`[Main] App cleanup did not finish within ${timeoutMs}ms (trigger=${trigger}, stuck at step: ${currentAppCleanupStep}), forcing exit`);
        exitAppProcess(1);
      },
    });

    void runAppCleanup()
      .catch(error => {
        console.error(`[Main] Cleanup error (trigger=${trigger}):`, error);
      })
      .finally(() => {
        cancelWatchdog();
        isCleanupFinished = true;
        isCleanupInProgress = false;
        finishGracefulAppQuit(trigger);
      });
  };

  const hasUnsafeDocumentEdits = () => hasUnsafeMarkdownEdits() || officeEditing.hasUnsafeEdits();

  app.on('before-quit', e => {
    if (isCleanupFinished) return;

    e.preventDefault();
    if (isCleanupInProgress) {
      return;
    }

    // With the prompt turned off in Settings, still ask while document edits
    // would be lost: the prompt is the only warning the user gets.
    const verdict = appQuitConfirmationGate.resolveQuitRequest(
      isAppQuitConfirmationEnabled() || hasUnsafeDocumentEdits(),
    );
    if (verdict === AppQuitRequestVerdict.Ignore) {
      if (!appQuitConfirmationGate.isBypassArmed()) focusAppQuitDialog();
      return;
    }
    if (verdict === AppQuitRequestVerdict.Bypass) {
      runAppCleanupAndExit('before-quit');
      return;
    }

    // User-initiated quit (Cmd+Q, app menu, Dock, tray): scheduled tasks and
    // IM replies stop with the app, so ask first.
    void showAppQuitConfirmation(hasUnsafeDocumentEdits, mainWindow)
      .then(
        confirmed => confirmed,
        error => {
          if (hasUnsafeDocumentEdits()) {
            console.error('[Main] quit confirmation prompt failed, retaining unsaved document edits:', error);
            return false;
          }
          // Honor the quit rather than trap the user in a process that cannot
          // exit because its confirmation prompt is broken.
          console.error('[Main] quit confirmation prompt failed, quitting without it:', error);
          return true;
        },
      )
      .then(confirmed => {
        if (appQuitConfirmationGate.finishPrompt(confirmed)) {
          runAppCleanupAndExit('before-quit');
        } else {
          console.log('[Main] quit cancelled at the confirmation prompt');
        }
      });
  });

  const handleTerminationSignal = (signal: NodeJS.Signals) => {
    if (isCleanupFinished || isCleanupInProgress) {
      return;
    }
    console.log(`[Main] Received ${signal}, running cleanup before exit...`);
    runAppCleanupAndExit(signal);
  };

  process.once('SIGINT', () => handleTerminationSignal('SIGINT'));
  process.once('SIGTERM', () => handleTerminationSignal('SIGTERM'));

  // 初始化应用
  const initApp = async () => {
    const profiler = new StartupProfiler();

    profiler.mark('app.whenReady');
    console.log('[Main] initApp: waiting for app.whenReady()');
    await app.whenReady();
    profiler.measure('app.whenReady');
    console.log('[Main] initApp: app is ready');

    // Immutable Vite deps cached before vite.config.ts switched them to no-cache
    // can stop the dev renderer from mounting. One-time; awaited before any window.
    const developmentHttpCacheCleared = isDev
      ? clearLegacyDevelopmentServerHttpCache({
        session: session.defaultSession,
        serverUrl: DEV_SERVER_URL,
        userDataPath: app.getPath('userData'),
      })
      : null;

    // Note: Calendar permission is checked on-demand when calendar operations are requested
    // We don't trigger permission dialogs at startup to avoid annoying users

    // Ensure default working directory exists
    const defaultProjectDir = getDefaultCoworkProjectDirectory();
    if (!fs.existsSync(defaultProjectDir)) {
      fs.mkdirSync(defaultProjectDir, { recursive: true });
      console.log('Created default project directory:', defaultProjectDir);
    }
    console.log('[Main] initApp: default project dir ensured');

    // 注册 localfile:// 自定义协议，用于安全加载本地媒体文件。
    // The conversation asks for downscaled copies of large images; only macOS and Windows can
    // build them without decoding on the main thread, elsewhere the original is served.
    const localImageThumbnails = new LocalImageThumbnails({
      cacheDirectory: path.join(app.getPath('userData'), 'image-thumbnails'),
      createThumbnail: isMac
        ? (filePath, size) => createScreenScaleThumbnail(filePath, size, {
          scaleFactor: screen.getPrimaryDisplay().scaleFactor,
          createThumbnailFromPath: (file, points) => nativeImage.createThumbnailFromPath(file, points),
          createFromBitmap: (bitmap, pixels) => nativeImage.createFromBitmap(bitmap, pixels),
        })
        : isWindows
          ? (filePath, size) => nativeImage.createThumbnailFromPath(filePath, size)
          : undefined,
    });
    protocol.handle(ArtifactPreviewProtocol.LocalFile, request => createLocalFileProtocolResponse(request, {
      captureAccess: captureLibraryFileAccess,
      resolveThumbnail: (filePath, stat, edge, fit) => localImageThumbnails.resolve(filePath, stat, edge, fit),
    }));
    setTimeout(() => {
      void localImageThumbnails.prune()
        .then(removed => { if (removed > 0) console.log(`[LocalImageThumbnails] removed ${removed} expired thumbnails.`); })
        .catch(error => console.warn('[LocalImageThumbnails] pruning failed:', error));
    }, 60_000);
    registerSkinElectronIntegration(getSkinRuntimeController().store);

    profiler.mark('legacyOpenClawMigrationV2');
    runPreBootLegacyOpenClawMigration({
      userDataDir: app.getPath('userData'),
      sqlitePath: path.join(app.getPath('userData'), DB_FILENAME),
    });
    profiler.measure('legacyOpenClawMigrationV2');

    profiler.mark('initStore');
    console.log('[Main] initApp: starting initStore()');
    store = await initStore();
    refreshEndpointsTestMode(store);
    profiler.measure('initStore');
    console.log('[Main] initApp: store initialized');
    // Resolve and persist the durable installation auth access policy BEFORE
    // startup writes keyfrom_attribution, enterprise_config, or auto-launch
    // keys, so fresh installs are accurately classified as login_required.
    const authAccessPolicyResult = resolveAndPersistAuthAccessPolicy(
      store.getDatabase(),
      store,
      { userDataDir: app.getPath('userData') },
    );
    resolvedAuthAccessPolicy = authAccessPolicyResult.policy;
    const cloudSyncDefaultPolicyResult = resolveAndPersistCloudSyncDefaultPolicy(
      store.getDatabase(),
      store,
      { userDataDir: app.getPath('userData'), authAccessPolicyResult },
    );
    resolvedCloudSyncDefaultPolicy = cloudSyncDefaultPolicyResult.policy;
    // Overlap proxy detection with local startup, before the first window or IM can request a turn.
    const appConfig = getStore().get<AppConfigSettings>('app_config');
    proxyPreferenceReady = applyProxyPreference(getUseSystemProxyFromConfig(appConfig)).catch(error => {
      console.warn('[Main] Startup proxy preference resolution failed (falling back to DIRECT):', error);
    });
    resolveAndPersistScheduledTaskRetentionPolicy(store.getDatabase(), {
      userDataDir: app.getPath('userData'),
      authAccessPolicyResult,
      cloudSyncDefaultPolicyResult,
    });
    if (ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC) {
      await recoverStartupHistory(store.getDatabase(), {
        appData: app.getPath('appData'), userData: app.getPath('userData'), cipher: safeStorage,
        owner: getCurrentRemoteOwner, route: getServerApiBaseUrl,
        authAccessPolicy: resolvedAuthAccessPolicy, cloudSyncDefaultPolicy: resolvedCloudSyncDefaultPolicy,
      }).catch(error => console.warn('[RemoteSecurity] Startup history recovery deferred', error));
    }
    retireComputerUseKit(store, app.getPath('userData'));
    initializeSessionExecutionCore();
    initializeRemoteControl();
    const libraryLocalStore = new LibraryLocalStore(store.getDatabase());
    libraryFileAccess = new LibraryFileAccessPolicy(libraryLocalStore, getCurrentRemoteOwner,
      () => `${ownershipBootId}:${ownershipAccountEpoch}:${authAccountGeneration}`);
    const emitLibraryChanged = (payload: LibraryChangedPayload): void => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(LibraryIpc.Changed, payload);
      }
    };
    const excludedLibraryDirs: string[] = [];
    try { excludedLibraryDirs.push(app.getPath('logs')); } catch { /* Optional logs directory. */ }
    try { excludedLibraryDirs.push(path.dirname(getLogFilePath())); } catch { /* Optional logger path. */ }
    libraryIndexService = new LibraryIndexService({
      store: libraryLocalStore,
      userDataPath: app.getPath('userData'),
      excludedDirs: excludedLibraryDirs,
      onChanged: emitLibraryChanged,
      getMetadata: key => store?.get(key),
      setMetadata: (key, value) => store?.set(key, value),
    });
    unsubscribeLibrarySessionChanges?.();
    unsubscribeLibrarySessionChanges = getCoworkStore().onSessionProjectionChanges(changes => {
      libraryIndexService?.notifySessionProjectionChanges(changes);
    });
    registerLibraryIpcHandlers({
      localStore: libraryLocalStore,
      fileAccess: libraryFileAccess,
      getFavoriteOwnerKey: () => getCurrentMediaAccountScope()?.ownerAccountKey ?? null,
      getOwner: getCurrentRemoteOwner,
      indexService: libraryIndexService,
      getServerApiBaseUrl,
      fetchWithAuth: (url, options) => {
        const { scopedFetch } = capturePublishingRequest();
        return scopedFetch(url, options);
      },
    });

    initializeKeyfromAttribution(store);

    // Background persistence services require the initialized store and restored endpoints.
    const usageTitleSync = new UsageTitleSync({
      load: () => getStore().get<UsageTitleOutbox>('usage_title_outbox_v1'),
      save: state => getStore().set('usage_title_outbox_v1', state),
      getOwner: () => {
        const owner = getCurrentMediaAccountScope()?.ownerAccountKey;
        return owner ? JSON.stringify([getServerApiBaseUrl(), owner]) : null;
      },
      send: ({ sessionId, title, revision }) => fetchWithAuth(`${getServerApiBaseUrl()}/api/usage/session-metadata`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, title, revision }),
        signal: AbortSignal.timeout(10_000),
      }),
    });
    processMemoryMonitor = createProcessMemoryMonitor({
      getAppMetrics: () => app.getAppMetrics(),
      getDshMemoryStats: () => dshBootstrap?.hostManager.getRuntimeMemoryStats() ?? Promise.resolve(null),
      getDshTreeMemory: readProcessTreeMemory,
      getMainDiagnostics: () => {
        const adapterCounts = dshBootstrap?.runtimeAdapter.getDiagnosticCounts() ?? {};
        let dshStreams = 0;
        let dshQueuedFrames = 0;
        try {
          if (dshBootstrap?.hostManager.isReady()) {
            const clientCounts = dshBootstrap.hostManager.getClient().getDiagnosticCounts();
            dshStreams = clientCounts.activeStreams;
            dshQueuedFrames = clientCounts.queuedFrames;
          }
        } catch {
          // Host client may have closed concurrently.
        }
        return {
          ...adapterCounts,
          dshStreams,
          dshQueuedFrames,
          pendingMediaTasks: pendingMediaTasks.size,
          windows: BrowserWindow.getAllWindows().length,
        };
      },
      onHighWatermark: () => {
        dshBootstrap?.hostManager.invalidatePluginModelsCache();
      },
      getSampleKey: () => getStore().get<string>(LogReporterStoreKey.InstallationUuid) ?? null,
      report: event => getMainLogReporter().report(event),
    });
    processMemoryMonitor.start();
    app.once('before-quit', () => {
      processMemoryMonitor?.stop();
      usageTitleSync.stop();
      capabilityUsageStore?.flush();
    });
    configureNativeUsageSessionTitleResolver((sessionKey, jobId) => {
      const agentMatch = /^agent:([^:]+):/.exec(sessionKey);
      const sessionId = getCoworkStore().getSessionIdByScheduledTaskId(
        jobId, agentMatch?.[1] ?? AgentId.Main, getCurrentRemoteOwner(),
      );
      return sessionId && canViewCoworkSession(sessionId) ? getCoworkStore().getSession(sessionId)?.title : undefined;
    });
    configureUsageTitleReporter((sessionId, reportedTitle) => {
      if (!isNativeUsageSessionId(sessionId) && !canViewCoworkSession(sessionId)) return;
      const title = reportedTitle ?? getCoworkStore().getSession(sessionId)?.title;
      if (!title) return;
      try { usageTitleSync.enqueue(sessionId, title); }
      catch { console.warn('[UsageTitle] could not persist pending title.'); }
    });

    // Restore legacy media preferences synchronously (fast SQLite read).
    const database = getStore().getDatabase();
    const legacyKeys = database.prepare('SELECT key FROM kv WHERE key GLOB ?')
      .all(MediaDefaultsProtocol.LegacyKey + ':*') as Array<{ key: string }>;
    mediaDefaults.migrateLegacyPreferences(legacyKeys.map(row => row.key));

    // Defensive recovery: app may be force-closed during execution and leave
    // stale running flags in DB. Normalize them on startup.
    const resetCount = getCoworkStore().resetRunningSessions();
    console.log('[Main] initApp: resetRunningSessions done, count:', resetCount);
    if (resetCount > 0) {
      console.log(`[Main] Reset ${resetCount} stuck cowork session(s) from running -> idle`);
    }
    // Inject store getter into claudeSettings
    setStoreGetter(() => store);
    // Inject auth getters for lobsterai-server provider routing
    // The getter proactively triggers a background token refresh when the
    // accessToken is within 5 minutes of expiry, so that the SDK always
    // gets a fresh token without blocking.

    setAuthTokensGetter(() => {
      if (!remoteCredentialsAllowed) return null;
      const tokens = getAuthTokens();
      if (!tokens) return null;
      // Check if accessToken is close to expiry and trigger background refresh
      try {
        const payload = JSON.parse(
          Buffer.from(tokens.accessToken.split('.')[1], 'base64').toString(),
        );
        const expiresAt = payload.exp * 1000;
        if (expiresAt - Date.now() < 5 * 60 * 1000) {
          void authSessionManager.refresh(AuthRefreshReason.Proactive); // fire-and-forget
        }
      } catch {
        /* unable to parse JWT, return token as-is */
      }
      return tokens;
    });
    setServerBaseUrlGetter(() => getServerApiBaseUrl());

    // Hydrate cached server models & quota gate synchronously from SQLite (<2ms)
    // so window creation and DSH boot never wait on remote HTTPS round trips.
    if (getAuthTokens()) {
      const cachedAuthUser = getAuthUser();
      const persistedStartupAuth = readStartupAuthCache(
        getStore(),
        extractAuthCacheUserId(cachedAuthUser),
      );
      if (persistedStartupAuth) {
        if (persistedStartupAuth.subscriptionStatus) {
          cachedSubscriptionStatus = persistedStartupAuth.subscriptionStatus;
        }
        if (typeof persistedStartupAuth.mediaGenerationEntitled === 'boolean') {
          cachedMediaGenerationEntitled = persistedStartupAuth.mediaGenerationEntitled;
        }
        if (Array.isArray(persistedStartupAuth.serverModels) && persistedStartupAuth.serverModels.length > 0) {
          updateServerModelMetadataFromResponse(persistedStartupAuth.serverModels);
          console.log(
            `[Main] startup cache hydrated ${persistedStartupAuth.serverModels.length} server model(s) from SQLite`,
          );
        }
      }
    }

    // Initialize Copilot token manager and restore token state if available
    initCopilotTokenManager(getStore);
    const storedGithubToken = getStore().get('github_copilot_github_token') as string | undefined;
    if (storedGithubToken) {
      import('./libs/githubCopilotAuth')
        .then(({ getCopilotToken }) =>
          getCopilotToken(storedGithubToken).then(({ token, expiresAt, baseUrl }) => {
            setCopilotTokenState({
              copilotToken: token,
              baseUrl,
              expiresAt,
              githubToken: storedGithubToken,
            });
            console.log('[Main] restored Copilot token state from stored GitHub token');
          }),
        )
        .catch(err => {
          console.warn('[Main] failed to restore Copilot token on startup:', err);
        });
    }

    // Start the unified main-process IPC server (Named Pipe / Unix Domain Socket)
    // and mount the model auth gateway at `/llm/*` (zero TCP ports).
    profiler.mark('modelAuthProxy');
    const modelNetworkRecovery = new ModelNetworkRecovery(() => net.isOnline());
    try {
      const hostIpc = getHostIpcServer();
      hostIpc.registerRoute(DshHostIpcRoutePrefix.Llm, handleModelAuthGatewayRequest);
      const ipcEndpoint = await hostIpc.start();
      configureModelAuthGateway({
        networkRecovery: modelNetworkRecovery,
        getAuthTokens: () => remoteCredentialsAllowed ? getAuthTokens() : null,
        refreshToken: reason => authSessionManager.refresh(reason),
        getServerBaseUrl: getServerApiBaseUrl,
        getAccountContextHeaders: getEnterpriseAccountHeaders,
        getSessionKey: getAuthSessionKey,
        observeRequest: request => dshUsageTelemetry.observeRequest(request),
        onRequestFinished: origin => {
          void coworkTurnUsageService?.refreshExactTrace(origin).catch(error => {
            console.warn('[TurnUsage] failed to refresh completed background request usage.', error);
          });
          void sideChatTurnUsageService?.refreshExactTrace(origin).catch(error => {
            console.warn('[TurnUsage] failed to refresh completed side-chat request usage.', error);
          });
        },
        onServerRequestFinished: () => {
          broadcastAuthCreditsActivity();
        },
        getClientVersion: () => app.getVersion(),
        getEnterpriseAuthSessionSnapshot: captureEnterpriseAuthSessionSnapshot,
        onEnterpriseMembershipRevoked: event => {
          handleEnterpriseMembershipRevocation({
            ...event,
            source: EnterpriseMembershipRevocationSource.LlmSse,
          });
        },
        getInboundAuthToken: () => ipcEndpoint.secret,
      });
      console.log('[Main] Model auth gateway mounted on Host IPC');
    } catch (err) {
      console.warn('[Main] Model auth gateway failed to start (non-fatal):', err);
    }
    profiler.measure('modelAuthProxy');

    // Enterprise config sync — must run before openclawConfigSync
    profiler.mark('enterpriseConfigSync');
    // so enterprise data is in SQLite when the config is generated.
    const enterpriseConfigPath = resolveEnterpriseConfigPath();
    if (enterpriseConfigPath) {
      try {
        const imStoreInstance = getIMGatewayManager().getIMStore();
        const mcpStoreInstance = getMcpRuntime().getStore();
        syncEnterpriseConfig(
          enterpriseConfigPath,
          store,
          imStoreInstance,
          server => {
            const existing = mcpStoreInstance.listServers().find(s => s.name === server.name);
            if (existing) {
              mcpStoreInstance.updateServer(existing.id, {
                name: server.name,
                description: server.description,
                transportType: server.transportType as 'stdio' | 'sse' | 'http',
                command: server.command,
                args: server.args,
                env: server.env,
              });
            } else {
              mcpStoreInstance.createServer({
                name: server.name,
                description: server.description,
                transportType: server.transportType as 'stdio' | 'sse' | 'http',
                command: server.command,
                args: server.args,
                env: server.env,
              });
            }
          },
          () => {
            // Clear all MCP servers (for overwrite mode)
            for (const s of mcpStoreInstance.listServers()) {
              mcpStoreInstance.deleteServer(s.id);
            }
          },
          config => {
            const cs = getCoworkStore();
            cs.setConfig(config);
          },
          () => {
            const cs = getCoworkStore();
            return cs.getConfig().workingDirectory;
          },
          agent => {
            const cs = getCoworkStore();
            const existing = cs.getAgent(agent.id);
            const updates = {
              name: agent.name,
              description: agent.description,
              systemPrompt: agent.systemPrompt,
              identity: agent.identity,
              model: agent.model,
              icon: agent.icon,
              skillIds: agent.skillIds,
              enabled: agent.enabled,
            };
            if (existing) {
              cs.updateAgent(agent.id, updates);
            } else {
              cs.createAgent({
                id: agent.id,
                name: agent.name,
                description: agent.description,
                systemPrompt: agent.systemPrompt,
                identity: agent.identity,
                model: agent.model,
                icon: agent.icon,
                skillIds: agent.skillIds,
                source: 'custom',
              });
              cs.updateAgent(agent.id, { enabled: agent.enabled });
            }
            // Config sync never overwrites persona files, so a changed package value is written here.
            // Unchanged values leave the agent's own edits to SOUL.md / IDENTITY.md in place.
            if (agent.id !== AgentId.Main) {
              try {
                writeAgentPersonaFiles(
                  resolveAgentWorkspacePath(agent.id),
                  pickChangedAgentPersona(existing, agent),
                );
              } catch (error) {
                console.warn(`[Enterprise] failed to write persona files for agent ${agent.id}:`, error);
              }
            }
          },
        );
      } catch (error) {
        console.error('[Enterprise] config sync failed:', error);
      }
    } else {
      // No enterprise config package found — clear any previously stored config
      // so the app exits enterprise mode after the package is removed.
      const hadEnterprise = store.get('enterprise_config');
      if (hadEnterprise) {
        store.delete('enterprise_config');
        // Reset executionMode to default so sandbox mode reverts to "off".
        const cs = getCoworkStore();
        cs.setConfig({ executionMode: 'local' });
        console.log(
          '[Enterprise] config package removed, cleared enterprise mode and reset executionMode',
        );
      }
    }
    profiler.measure('enterpriseConfigSync');

    bindCoworkRuntimeForwarder();
    bindOpenClawStatusForwarder();

    const runAgentModelMigration = () => {
      const defaultAgentModelRef = resolveDefaultAgentModelRef();
      const backfilledAgentModels = getCoworkStore().backfillEmptyAgentModels(defaultAgentModelRef);
      const qualifiedAgentModels = migrateAgentModelRefs({
        defaultModelRef: defaultAgentModelRef,
        availableProviders: buildAvailableOpenClawProviders(),
        agents: getAgentManager().listAgents(),
        updateAgent: (id, patch) => getCoworkStore().updateAgent(id, patch),
      });
      if (backfilledAgentModels > 0 || qualifiedAgentModels > 0) {
        console.log(
          `[Main] migrated agent model bindings: backfilled=${backfilledAgentModels}, qualified=${qualifiedAgentModels}`,
        );
      }
    };

    // Agent model migration — runs against hydrated SQLite server model cache (fast, ~3ms).
    profiler.mark('agentModelMigration');
    runAgentModelMigration();
    profiler.measure('agentModelMigration');

    // Preserve existing installs' browser mode and connection configuration.
    profiler.mark('browserDisplayModeMigration');
    try {
      if (migrateBrowserDisplayMode(getStore())) {
        console.log('[Browser] updated the persisted browser display settings.');
      }
    } catch (err) {
      console.warn('[Browser] browser display mode migration failed (non-fatal):', err);
    }
    profiler.measure('browserDisplayModeMigration');

    profiler.mark('startAskUserServer');
    await startAskUserServer().catch((err: unknown) => {
      console.error('[DSH] startup: AskUser server startup failed (non-fatal):', err);
    });
    profiler.measure('startAskUserServer');

    const startDshAndScheduler = async (reason: string): Promise<void> => {
      await proxyPreferenceReady;
      await remoteAccountTransition.wait();
      if (isAuthGateBlocked()) return;
      remoteStartupReady = true;
      startRemoteForCurrentAccount();
      await bootstrapOpenClawEngine({ reason, deferExternalSync: true });
      await getCoworkEngineRouter().probeRemoteDecisions();
      if (isAuthGateBlocked()) return;
      remoteBridge?.runtimeCapabilitiesChanged();
      remoteSessionCommands?.recovery.gatewayReady();
      imInboundRecovery.resume();
      try {
        getCronJobService().startPolling();
      } catch (err) {
        console.warn('[Main] LobsterScheduler start failed after DSH boot:', err);
      }
      void migrateScheduledTaskAnnounceJobs(scheduledTaskHandlerDeps).catch(err => {
        console.warn('[Main] Scheduled task IM announce job normalization failed:', err);
      });
    };

    authGateLifecycle = new AuthGateLifecycleCoordinator({
      isBlocked: isAuthGateBlocked,
      startDshAndScheduler: () => startDshAndScheduler('post-login'),
      startImGateways: () => getIMGatewayManager().startAllEnabled(),
      stopCoworkSessions: () => {
        coworkEngineRouter?.stopAllSessions();
      },
      stopSchedulerPolling: () => {
        try {
          getCronJobService().stopPolling();
        } catch {
          // Scheduler may not be initialized yet.
        }
      },
      stopImGateways: async () => {
        await imGatewayManager?.stopAll();
      },
      suspendDsh: async () => {
        if (dshBootstrap) {
          await dshBootstrap.suspend();
        }
      },
      setCompanionAuthBlocked: (blocked) => {
        desktopCompanionManager?.setAuthGateBlocked(blocked);
      },
      refreshTrayMenu: () => {
        updateTrayMenu(() => isQuitting ? null : mainWindow);
      },
      log: {
        info: message => console.log(message),
        warn: (message, error) => {
          if (error === undefined) {
            console.warn(message);
          } else {
            console.warn(message, error);
          }
        },
      },
    });

    // ── Step 1: Show window ASAP (zero remote network gating) ─────────
    setContentSecurityPolicy();
    asrRealtimeWsOriginStripper.attachToSession(session.defaultSession);
    registerRendererPermissionHandler({
      session: session.defaultSession,
      getMainWindow: () => mainWindow,
      isAdditionalVoiceInputWebContents: webContents => desktopCompanionManager?.isComposerWebContents(webContents) ?? false,
      isDev,
      startUrl: process.env.ELECTRON_START_URL,
    });

    // Boot in parallel with renderer cache maintenance. Neither waits on the other.
    getDshBootstrap().hostManager.on('phaseChange', phase => {
      if (phase === DshHostPhase.Ready && isWebuiChatEnabled()) warmDefaultWorkbench();
    });
    if (isWindows && !isAutoLaunched() && !hasRenderedFirstFrame) deferStartupHistory();
    if (!isAuthGateBlocked()) {
      authGateLifecycle.markServicesActive(true);
      void startDshAndScheduler('startup').catch(error => {
        authGateLifecycle?.markServicesActive(false);
        console.error('[DSH] Failed to auto-start DSH host on app startup:', error);
      });
    } else {
      console.log('[AuthGate] Deferring DSH host, scheduler, and IM startup until authentication completes');
    }

    if (developmentHttpCacheCleared) {
      profiler.mark('developmentHttpCache');
      await developmentHttpCacheCleared;
      profiler.measure('developmentHttpCache');
    }

    profiler.mark('createWindow');
    console.log('[Main] initApp: creating window');
    createWindow();
    profiler.measure('createWindow');
    if (isWebuiChatEnabled() && getDshBootstrap().hostManager.isReady()) warmDefaultWorkbench();
    desktopCompanionManager = new DesktopCompanionManager({
      enginePhase: getDshBootstrap().getEngineStatus().phase,
      authGateBlocked: isAuthGateBlocked(),
      reportAnalytics: event => getMainLogReporter().report(event),
      getAnalyticsOwner: () => getStore().get<AppConfigSettings>('app_config')?.usageAnalyticsEnabled === false ? null : getAuthSessionKey() ?? '',
      getTaskInfo: sessionId => {
        if (!canViewCoworkSession(sessionId)) return null;
        const task = getCoworkStore().getSession(sessionId, 1);
        return task ? { ...task, preview: getCompanionTaskPreview(task.messages.at(-1)) } : null;
      },
      services: {
        languageClient: desktopLanguageClient,
        beforeSpeech: () => messageSpeechController?.stop(),
        quickAnswer: new CompanionQuickAnswerService({ getSessionKey: getAuthSessionKey,
          getProxyToken: () => getActiveHostIpcEndpoint()?.secret ?? null,
          getProxyBaseUrl: getModelAuthProxyUrl,
          resolvePreset: (presetId, signal) => modelPresetClient.resolve(crypto.randomUUID(), presetId, false, signal),
          reportAnalytics: event => getMainLogReporter().report(event) }),
      },
      store: getStore(),
      preloadPath: PRELOAD_PATH,
      rendererDirectory: path.join(__dirname, '../dist'),
      devServerUrl: isDev ? DEV_SERVER_URL : undefined,
      getMainWindow: () => mainWindow,
      onPreferencesChanged: () => updateTrayMenu(() => isQuitting ? null : mainWindow),
      openMain: sessionId => {
        if (sessionId && !canViewCoworkSession(sessionId)) return;
        if (sessionId) pendingOpenSessionFromNotificationId = sessionId;
        focusMainWindowForReason('desktop companion');
        flushOpenSessionFromNotification();
      },
      relaunch: () => {
        console.log('[Main] Desktop companion requested a relaunch to apply a permission');
        relaunchApp();
        quitAppWithoutConfirmation('desktop-companion:permission');
      },
      openSettings: () => {
        focusMainWindowForReason('desktop companion settings');
        const request: OpenSettingsRequest = { tab: OpenSettingsTab.DesktopCompanion };
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(AppIpcChannel.OpenSettings, request);
      },
    });
    console.log('[Main] initApp: window created');

    // Run legacy experimental DSH model cleanup (stripping obsolete `lobsterai-*`
    // routes from `~/.dsh` and `<userData>/dsh` while keeping those directories
    // intact) before removing pure disposable caches, asynchronously after
    // window creation so neither task ever blocks startup.
    const deferredUserDataDir = app.getPath('userData');
    void (async () => {
      try {
        await runDeferredLegacyExperimentalDshCleanup({
          userDataDir: deferredUserDataDir,
          db: getStore().getDatabase(),
        });
      } catch (error) {
        console.warn('[MigrationV2] deferred experimental DSH cleanup failed (non-fatal):', error);
      }
      try {
        const { dirsRemoved } = await cleanupLegacyOpenClawDisposableCaches(deferredUserDataDir);
        if (dirsRemoved > 0) {
          console.log(`[MigrationV2] deferred disposable cache cleanup removed ${dirsRemoved} dir(s)`);
        }
      } catch (error) {
        console.warn('[MigrationV2] deferred disposable cache cleanup failed (non-fatal):', error);
      }
    })();

    // Refresh quota & model caches in background (SWR) without delaying window or DSH spawn.
    if (getAuthTokens()) {
      const warmupGeneration = authAccountGeneration;
      void runStartupCacheWarmup({
        serverBaseUrl: getServerApiBaseUrl(),
        fetchWithAuth,
        appendKeyfromQuery,
        cachedSubscriptionStatus,
        clientVersion: app.getVersion(),
        t,
      }).then((warmupResult) => {
        if (authAccountGeneration !== warmupGeneration || !getAuthTokens()) return;
        const previousGateState = getAuthQuotaGateState();
        cachedSubscriptionStatus = warmupResult.subscriptionStatus;
        cachedMediaGenerationEntitled = warmupResult.mediaGenerationEntitled;
        saveStartupAuthCachePatch(getStore(), extractAuthCacheUserId(getAuthUser()), {
          subscriptionStatus: warmupResult.subscriptionStatus,
          mediaGenerationEntitled: warmupResult.mediaGenerationEntitled,
          ...(warmupResult.quota !== undefined ? { quota: warmupResult.quota } : {}),
          ...(warmupResult.serverModels !== undefined ? { serverModels: warmupResult.serverModels } : {}),
        });
        if (warmupResult.modelsChanged) {
          runAgentModelMigration();
        }
        const gateChanged = (
          previousGateState.subscriptionStatus !== cachedSubscriptionStatus
          || previousGateState.mediaGenerationEntitled !== cachedMediaGenerationEntitled
        );
        if ((warmupResult.modelsChanged || gateChanged) && dshBootstrap?.isReadyForTurns()) {
          void syncOpenClawConfig({
            reason: 'startup-cache-warmup-refresh',
            restartGatewayIfRunning: false,
          }).catch(error => {
            console.warn('[Main] Failed to sync DSH config after background warmup refresh:', error);
          });
        }
      }).catch(error => {
        console.debug('[Main] background startup cache warmup failed (non-fatal):', error);
      });
    }

    // ── Step 2: Skill bootstrap (deduplicated single sync) ───────────
    console.log('[Main] initApp: starting skill bootstrap');
    profiler.mark('skillManager');
    const manager = getSkillManager();
    console.log('[Main] initApp: getSkillManager done');

    // When skills change (install/enable/disable/delete), re-sync DSH skills policy.
    unsubscribeSkillConfigSync = manager.onSkillsChanged(skillChangeBatch => {
      if (isQuitting || isAuthGateBlocked()) return;
      syncOpenClawConfig({ reason: 'skills-changed', skillChangeBatch }).catch(error => {
        console.warn('[Main] Failed to sync OpenClaw config after skills change:', error);
      });
    });

    await Promise.all([
      (async () => {
        profiler.mark('syncBundledSkills');
        try {
          manager.syncBundledSkillsToUserData();
          console.log('[Main] initApp: syncBundledSkillsToUserData done');
        } catch (error) {
          console.error('[Main] initApp: syncBundledSkillsToUserData failed:', error);
        }
        profiler.measure('syncBundledSkills');

        try {
          manager.recoverInterruptedUpgrades();
          console.log('[Main] initApp: recoverInterruptedUpgrades done');
        } catch (error) {
          console.error('[Main] initApp: recoverInterruptedUpgrades failed:', error);
        }
      })(),

      (async () => {
        profiler.mark('pythonRuntime');
        try {
          const runtimeResult = await ensurePythonRuntimeReady();
          if (!runtimeResult.success) {
            console.error('[Main] initApp: ensurePythonRuntimeReady failed:', runtimeResult.error);
          } else {
            console.log('[Main] initApp: ensurePythonRuntimeReady done');
          }
        } catch (error) {
          console.error('[Main] initApp: ensurePythonRuntimeReady threw:', error);
        }
        profiler.measure('pythonRuntime');
      })(),
    ]);

    profiler.measure('skillManager');

    console.log(profiler.summary());

    // Windows/Linux cold start: parse deep link from process.argv.
    // The router buffers it because the renderer is not ready yet after createWindow().
    const coldStartDeepLink = process.argv.find(arg => arg.startsWith('lobsterai://'));
    if (coldStartDeepLink) {
      handleDeepLink(coldStartDeepLink);
    }

    // Auto-reconnect IM bots (skipped if initial DSH bootstrap is already syncing IM in Phase 2).
    if (!isAuthGateBlocked()) {
      getIMGatewayManager()
        .startAllEnabled()
        .catch(error => {
          console.error('[IM] Failed to auto-start enabled gateways:', error);
        });
    }

    // ── Step 3: Stagger non-urgent background maintenance ────────────
    // Avoid disk/CPU contention while Chromium first-paints and DSH cold-boots.
    const deferredStartupTimer = setTimeout(() => {
      if (isQuitting) return;
      try {
        manager.startWatching();
        console.log('[Main] initApp: deferred skill watcher started');
      } catch (error) {
        console.error('[Main] initApp: startWatching failed:', error);
      }

      libraryIndexService?.start();
      usageTitleSync.start();

      startUninstallAnalytics({
        isPackaged: app.isPackaged,
        platform: process.platform,
        executablePath: app.getPath('exe'),
        userDataPath: app.getPath('userData'),
        store: getStore(),
        captureContext: () => getMainLogReporter().captureContext(),
      });

      try { getMediaTaskStore().intents(); }
      catch (error) { console.warn('[MediaGeneration] Media intent index compaction failed:', error); }
      try { getMediaTaskStore().tasks(); }
      catch (error) { console.warn('[MediaGeneration] Media task index compaction failed:', error); }

      void migrateInlineMediaMetadata({
        db: database,
        kv: getStore(),
        recoveryDirectory: (sessionId, type) => path.join(
          app.getPath('userData'), type === MediaType.Video ? 'generated-videos' : 'generated-images', sessionId,
        ),
        pause: () => new Promise(resolve => setImmediate(resolve)),
      }).catch(error => {
        console.warn('[MediaGeneration] Deferred inline media migration failed:', error);
      });

      let mediaRecoveryInFlight = false;
      const mediaRecoveryTimer = setInterval(() => {
        if (mediaRecoveryInFlight) return;
        mediaRecoveryInFlight = true;
        void recoverMediaTasks().catch(error => console.warn('[MediaGeneration] Recovery failed:', error))
          .finally(() => { mediaRecoveryInFlight = false; });
      }, 15_000);
      app.once('before-quit', () => clearInterval(mediaRecoveryTimer));
    }, 2_500);
    deferredStartupTimer.unref();
    app.once('before-quit', () => clearTimeout(deferredStartupTimer));

    powerMonitor.on('suspend', () => {
      modelNetworkRecovery.suspend();
      remoteBridge?.stop();
    });
    powerMonitor.on('lock-screen', () => remoteSettingsController?.setScreenLocked(true));
    powerMonitor.on('unlock-screen', () => remoteSettingsController?.setScreenLocked(false));
    powerMonitor.on('resume', () => {
      modelNetworkRecovery.resume();
      if (isQuitting || isAuthGateBlocked()) return;
      remoteSettingsController?.restoreKeepAwake();
      resumeMobileRemoteOnWake(remoteStartupReady && accountRuntimeReady, remoteBridge, startRemoteForCurrentAccount);
      dshBootstrap?.scheduler.reconcileMissedJobs();
    });

    // macOS posts this for logout, restart, and shutdown right before it asks
    // the app to terminate. The OS already decided the quit, so do not hold
    // the logout at the confirmation prompt. Windows session end never reaches
    // `before-quit`, and on Linux a listener would add a logind inhibitor.
    if (isMac) {
      powerMonitor.on('shutdown', () => {
        console.log('[Main] OS logout/shutdown announced, skipping quit confirmation');
        appQuitConfirmationGate.armBypass();
      });
    }

    // 首次启动时默认开启开机自启动，并以系统登录项的实际状态回写本地标记。
    if (!getStore().get('auto_launch_initialized')) {
      getStore().set('auto_launch_initialized', true);
      try {
        setAutoLaunchEnabled(true);
        const status = getAutoLaunchStatus();
        getStore().set('auto_launch_enabled', status.enabled);
        if (!status.enabled) {
          console.warn(
            `[AutoLaunch] default enable did not take effect; ${formatAutoLaunchStatusForLog(status)}`,
          );
        }
      } catch (error) {
        getStore().set('auto_launch_enabled', false);
        console.error('[AutoLaunch] default enable failed:', error);
      }
    }

    // Restore prevent-sleep setting
    const preventSleepEnabled = getStore().get<boolean>('prevent_sleep_enabled');
    if (preventSleepEnabled) {
      try {
        setPreventSleepBlockerEnabled(true);
      } catch (err) {
        console.error('[Main] Failed to start prevent-sleep blocker:', err);
      }
    }

    let lastLanguage = getStore().get<AppConfigSettings>('app_config')?.language;
    let lastUseSystemProxy = getUseSystemProxyFromConfig(
      getStore().get<AppConfigSettings>('app_config'),
    );
    getStore().onDidChange<AppConfigSettings>('app_config', (newConfig, oldConfig) => {
      if (newConfig?.usageAnalyticsEnabled === false) {
        mediaUsage.clear();
        desktopCompanionManager?.clearTaskAnalytics();
      }
      updateTitleBarOverlay();
      // 仅在语言变更时刷新托盘菜单文本
      const currentLanguage = newConfig?.language;
      if (currentLanguage !== lastLanguage) {
        lastLanguage = currentLanguage;
        setLanguage(currentLanguage === 'en' ? 'en' : 'zh');
        updateTrayMenu(() => isQuitting ? null : mainWindow);
      }

      const previousUseSystemProxy = oldConfig
        ? getUseSystemProxyFromConfig(oldConfig)
        : lastUseSystemProxy;
      const currentUseSystemProxy = getUseSystemProxyFromConfig(newConfig);
      if (currentUseSystemProxy !== previousUseSystemProxy) {
        console.log(
          `${gwDiagTs()} proxy setting changed: ${previousUseSystemProxy} -> ${currentUseSystemProxy}, will restart gateway if running`,
        );
        void applyProxyPreference(currentUseSystemProxy).then(() => {
          if (getDshBootstrap().getEngineStatus().phase === 'running') {
            void syncOpenClawConfig({
              reason: 'system-proxy-changed',
              restartGatewayIfRunning: true,
            }).then((result) => {
              if (!result.success) {
                console.error('[DSH] Failed to sync config after system proxy change:', result.error);
              }
            });
          }
        });
      }
      lastUseSystemProxy = currentUseSystemProxy;
    });

    // 在 macOS 上，当点击 dock 图标时显示已有窗口或重新创建
    app.on('activate', () => {
      if (isQuitting || isDataMigrationRestoreInProgress) {
        return;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        // show() on a minimized window draws it at full size for a frame before
        // the Dock animation; restore() animates it straight out of the Dock.
        if (mainWindow.isMinimized()) mainWindow.restore();
        else if (!mainWindow.isVisible()) mainWindow.show();
        if (!mainWindow.isFocused()) mainWindow.focus();
        return;
      }
      // Companion windows can remain alive after the main window closes.
      createWindow();
    });
  };

  // 启动应用
  initApp().catch((error) => {
    console.error('[Main] initApp failed:', error);
    if (!mainWindow || mainWindow.isDestroyed()) {
      console.error('[Main] Fatal startup error before main window was created; exiting to release single-instance lock.');
      app.exit(1);
    }
  });

  // 当所有窗口关闭时退出应用
  app.on('window-all-closed', () => {
    if (isDataMigrationRestoreInProgress || isCleanupFinished || isCleanupInProgress) {
      return;
    }
    if (process.platform !== 'darwin') {
      // Only reachable in development (production closes hide to the tray),
      // and the window is already gone, so there is nothing to cancel back to.
      quitAppWithoutConfirmation('window-all-closed');
    }
  });
}
