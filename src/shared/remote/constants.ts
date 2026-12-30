import type { RemoteConnectionOperation, RemoteConnectionOperationRequest, RemoteConnectionRemoveRequest, RemoteConnectionResumeRequest, RemoteConnectionsRequest, RemoteConnectionsSnapshot } from './connections';
import type { DesktopDeliveryRequest, DesktopDeliveryResult } from './desktopDelivery';
import type { RemoteSyncRecoveryDisplay } from './recovery';
import type { RemoteTelemetryUiInput } from './telemetryUi';

/** Remote transport values are shared by main, preload and settings. */
export const RemoteIpc = {
  DesktopDelivery: 'remote:desktop-delivery',
  Reads: 'remote:reads', ReadRequest: 'remote:reads:request',
  Changed: 'remote:changed', State: 'remote:state', Configure: 'remote:configure', Decide: 'remote:decide',
  Connections: 'remote:connections', RemoveConnection: 'remote:connection:remove', ResumeConnection: 'remote:connection:resume', ConnectionOperation: 'remote:connection:operation',
} as const;
export const RemoteSettingsError = {
  AccountChanged: 'remoteAccountChanged',
  AccountNotReady: 'remoteAccountNotReady',
  CloudSyncRequired: 'remoteCloudSyncRequired',
  ActiveWorkloads: 'remoteResetIdentityActiveWorkloads',
  IdentityProbeIncomplete: 'remoteResetIdentityProbeIncomplete',
} as const;
export const RemoteSyncErrorCode = {
  ArchiveDamaged: 'REMOTE_SYNC_ARCHIVE_DAMAGED',
} as const;
export const RemoteSyncErrorMessage = {
  ArchiveDamaged: 'Synchronization recovery archive is missing or damaged',
} as const;
export const REMOTE_DEVICE_RETIRED_CODE = 47023;
export const REMOTE_PROTOCOL_VERSION = 1;
export const REMOTE_TEXT_BYTES = 16 * 1024;
export const REMOTE_MESSAGE_BYTES = 512 * 1024;
export const RemoteRunStatus = {
  Starting: 'starting', Running: 'running', WaitingApproval: 'waiting_approval',
  WaitingLocal: 'waiting_local', Cancelling: 'cancelling', Reconciling: 'reconciling',
  Succeeded: 'succeeded', Failed: 'failed', Cancelled: 'cancelled', Interrupted: 'interrupted',
} as const;
export type RemoteRunStatusValue = typeof RemoteRunStatus[keyof typeof RemoteRunStatus];
export const RemoteSecurityJournalFile = { Current: 'security-journal.json', Previous: 'security-journal.previous.json' } as const;
export const RemoteHistoryRestore = { ReadOnly: 'restored_readonly', NamespaceKey: 'restoredHistoryNamespace', OriginsPreserved: 'remoteHistoryOriginsPreserved', NewTasksOnly: 'remoteRecoveryNewTasksOnly', StartupHistoryRecovered: 'remoteStartupHistoryRecovered', PendingDetach: 'remoteIdentityDetachPending' } as const;
export const CloudSyncDefaultPolicy = {
  FreshDefaultOn: 'fresh_default_on',
  LegacyDefaultOff: 'legacy_default_off',
} as const;
export type CloudSyncDefaultPolicy = typeof CloudSyncDefaultPolicy[keyof typeof CloudSyncDefaultPolicy];
export const CloudSyncDefaultPolicyStoreKey = {
  Policy: 'cloud_sync_default_policy',
} as const;
export type CloudSyncDefaultPolicyStoreKey = typeof CloudSyncDefaultPolicyStoreKey[keyof typeof CloudSyncDefaultPolicyStoreKey];
export interface RemoteOwner { userId: string; scopeKey: string }
export interface RemoteWorkspace { workspaceId: string; name: string; available: boolean }
export const RemoteCommandKind = {
  CreateSession: 'create_session',
  SendMessage: 'send_message',
  CancelRun: 'cancel_run',
  ApprovalResponse: 'approval_response',
  QuestionResponse: 'question_response',
  SetPermissionPreset: 'set_permission_preset',
} as const;
export type RemoteCommandKind = typeof RemoteCommandKind[keyof typeof RemoteCommandKind];
export const RemoteCapability = { IsolatedCommandRecovery: 'isolated_command_recovery_v1', DualApproval: 'approval_dual_control_v1', CreateSession: 'session.create', SessionPermissionPreset: 'session.permission_preset', CreatePermissionPreset: 'session.create_permission_preset', PermissionDefault: 'device.permission_default', SameAccountAccess: 'same_account_access', SessionAgent: 'session_agent_v1', AgentCatalog: 'agent_catalog_v1', AgentSelection: 'agent_selection_v1', AgentOwnershipClaim: 'agent_ownership_claim_v1' } as const;
export const RemoteConnectionStatus = { Online: 'online', Offline: 'offline' } as const;
export const RemoteConnectionFailureStage = {
  Authentication: 'authentication', Capabilities: 'capabilities', Registration: 'registration', Ticket: 'ticket', Socket: 'socket',
} as const;
export type RemoteConnectionFailureStage = typeof RemoteConnectionFailureStage[keyof typeof RemoteConnectionFailureStage];
export const RemoteConnectionReason = {
  QuotaBlocked: 'quota_blocked', Removed: 'removed',
  Connecting: 'connecting', Reconnecting: 'reconnecting', Disabled: 'disabled', SignedOut: 'signed_out',
  ServerUpgradeRequired: 'server_upgrade_required', ServerUnavailable: 'server_unavailable',
  DeviceUnavailable: 'device_unavailable', WorkspaceUnavailable: 'workspace_unavailable',
  VerifyingDevice: 'verifying_device', ConnectionReplaced: 'connection_replaced', DeviceDisabled: 'device_disabled',
  LocalRecovery: 'local_recovery',
} as const;
export type RemoteConnectionReasonValue = typeof RemoteConnectionReason[keyof typeof RemoteConnectionReason];
export const RemoteInitializationFailure = {
  SecureStorageUnavailable: 'secure_storage_unavailable', IdentityUnreadable: 'identity_unreadable',
  IdentityInvalid: 'identity_invalid', LocalStorageUnavailable: 'local_storage_unavailable', DependencyUnavailable: 'dependency_unavailable',
} as const;
export type RemoteInitializationFailureValue = typeof RemoteInitializationFailure[keyof typeof RemoteInitializationFailure];
export const RemoteSyncStatus = { Synced: 'synced', Pending: 'pending', Error: 'error' } as const;
export const RemoteSyncHealthStatus = { Idle: 'idle', Syncing: 'syncing', Paused: 'paused', Degraded: 'degraded', Recovering: 'recovering' } as const;
export const RemoteSyncHealthReason = { Connection: 'connection', Quota: 'quota', Removed: 'removed', Projection: 'projection', Files: 'files', LocalRecovery: 'local_recovery', StorageDependency: 'storage_dependency' } as const;
export const RemoteSyncTaskIssueStatus = {
  Retrying: 'retrying', Isolated: 'isolated', WaitingDependency: 'waiting_dependency', Repairing: 'repairing', Closed: 'closed',
} as const;
export const RemoteSyncTaskIssueSource = { Live: 'live' } as const;
export interface RemoteSyncTaskIssue {
  recovery?: RemoteSyncRecoveryDisplay;
  localSessionId: string;
  source?: typeof RemoteSyncTaskIssueSource[keyof typeof RemoteSyncTaskIssueSource];
  title?: string;
  status: typeof RemoteSyncTaskIssueStatus[keyof typeof RemoteSyncTaskIssueStatus];
  nextRetryAt?: number | null;
  retryable: boolean;
}
export const RemoteSyncFileIssueKind = {
  Artifact: 'artifact',
  Input: 'input',
} as const;
export type RemoteSyncFileIssueKind = typeof RemoteSyncFileIssueKind[keyof typeof RemoteSyncFileIssueKind];
export const RemoteSyncFileIssueStatus = {
  Retrying: 'retrying',
  Waiting: 'waiting_dependency',
  Isolated: 'isolated',
} as const;
export type RemoteSyncFileIssueStatus = typeof RemoteSyncFileIssueStatus[keyof typeof RemoteSyncFileIssueStatus];
export const RemoteSyncFileIssueReason = {
  TypeNotAllowed: 'FILE_TYPE_NOT_ALLOWED',
  TooLarge: 'FILE_TOO_LARGE',
  InputTotalTooLarge: 'INPUT_TOTAL_TOO_LARGE',
  ContentInvalid: 'FILE_CONTENT_INVALID',
  SourceChanged: 'FILE_SOURCE_CHANGED',
  FinalSnapshotUnavailable: 'FINAL_SNAPSHOT_UNAVAILABLE',
  Missing: 'FILE_MISSING',
  AccessDenied: 'FILE_ACCESS_DENIED',
  ContextRequired: 'FILE_CONTEXT_REQUIRED',
  PolicyChanged: 'FILE_POLICY_CHANGED',
  TransferBusy: 'FILE_TRANSFER_BUSY',
  QuotaExceeded: 'QUOTA_EXCEEDED',
  StorageUnavailable: 'STORAGE_UNAVAILABLE',
  Unknown: 'UNKNOWN',
} as const;
export type RemoteSyncFileIssueReason = typeof RemoteSyncFileIssueReason[keyof typeof RemoteSyncFileIssueReason];
export interface RemoteSyncFileIssue {
  id: string;
  kind: RemoteSyncFileIssueKind;
  localSessionId: string;
  sessionTitle?: string;
  fileName: string;
  status: RemoteSyncFileIssueStatus;
  reason: RemoteSyncFileIssueReason;
  nextRetryAt?: number | null;
  retryable: boolean;
}
export const RemoteAdmissionStatus = { Idle: 'idle', InProgress: 'in_progress', Paused: 'paused' } as const;
export type RemoteAdmissionStatus = typeof RemoteAdmissionStatus[keyof typeof RemoteAdmissionStatus];
export interface RemoteAdmissionProgress {
  phase: string;
  processed: number;
  total: number | null;
}
export const RemoteSyncLaneStatus = { Idle: 'idle', Pending: 'pending', InFlight: 'in_flight', Backoff: 'backoff', Degraded: 'degraded', Unknown: 'unknown' } as const;
export type RemoteSyncLanes = Partial<Record<'control' | 'live' | 'history' | 'deletion' | 'recovery', typeof RemoteSyncLaneStatus[keyof typeof RemoteSyncLaneStatus]>>;
export interface RemoteSyncHealth {
  /** Last local bulk operation. A confirmed initial control snapshot does not certify file or history coverage. */
  batchProgress?: { batchOperationId: string; total: number; firstConfirmed: number; firstPending: number; failed: number };
  /** Optional display statistics failed, expired or have not completed; never an execution gate. */
  statisticsUnavailable?: boolean;
  lanes?: RemoteSyncLanes;
  admissionDeferred?: boolean;
  admissionStatus?: RemoteAdmissionStatus;
  admissionProgress?: RemoteAdmissionProgress;
  /** Counts are lower bounds when the bounded health scan is incomplete. */
  countsTruncated?: boolean;
  failedSessions?: number;
  retryingSessions?: number;
  isolatedSessions?: number;
  pendingFiles?: number;
  failedFiles?: number;
  /** Deleted local tasks whose current remote binding still needs reconciliation. */
  pendingDeletions?: number;
  /** Current-revision ACKs with content intentionally available only on this desktop. */
  desktopOnlySessions?: number;
  taskIssues?: RemoteSyncTaskIssue[];
  taskIssuesTruncated?: boolean;
  fileIssues?: RemoteSyncFileIssue[];
  fileIssuesTruncated?: boolean;
  status: typeof RemoteSyncHealthStatus[keyof typeof RemoteSyncHealthStatus];
  reason?: typeof RemoteSyncHealthReason[keyof typeof RemoteSyncHealthReason];
  pendingSessions: number | null;
  oldestPendingAt: string | null;
  lastSuccessfulSyncAt: string | null;
  observedAt: string;
}
export const RemoteSyncConflict = { RunMapping: 'Changing the current run must advance controlVersion' } as const;
export interface RemoteSettingsState {
  recoveryNewTasksOnly?: boolean;
  accountTransitionPending?: boolean;
  syncHealth?: RemoteSyncHealth;
  localDisableUnsaved?: boolean;
  deviceConnectionManagementSupported?: boolean; deviceConnectionManagementEnabled?: boolean; deviceConnectionManagementClusterReady?: boolean;
  screenLocked?: boolean; hostName?: string; stateRevision?: number; accountEpoch?: string;
  connectionStatus?: typeof RemoteConnectionStatus[keyof typeof RemoteConnectionStatus];
  connectionReason?: RemoteConnectionReasonValue; errorCode?: number;
  connectionFailureStage?: RemoteConnectionFailureStage;
  initializationFailure?: RemoteInitializationFailureValue;
  settingsSyncStatus?: typeof RemoteSyncStatus[keyof typeof RemoteSyncStatus];
  nameSyncStatus?: typeof RemoteSyncStatus[keyof typeof RemoteSyncStatus];
  agentCatalogSyncStatus?: typeof RemoteSyncStatus[keyof typeof RemoteSyncStatus];
  sessionSyncStatus?: typeof RemoteSyncStatus[keyof typeof RemoteSyncStatus];
  keepAwakeEnabled?: boolean; keepAwakeActive?: boolean; keepAwakeError?: string;
  enabled: boolean;
  cloudSyncEnabled?: boolean;
  remoteControlEnabled?: boolean;
  connected: boolean; deviceId?: string; name: string;
  owner: RemoteOwner | null; workspaces: RemoteWorkspace[]; error?: string;
  accessRequests: Array<{ requestId: string; mobileDevice: { deviceId: string; name: string; platform: string }; permissions: string[]; expiresAt?: string }>;
}
export interface RemoteConfigureRequest {
  expectedAccountEpoch?: string; reregister?: boolean; resetIdentity?: boolean; keepAwakeEnabled?: boolean; retry?: boolean; retryFiles?: boolean; retrySessionId?: string;
  enabled?: boolean; cloudSyncEnabled?: boolean; remoteControlEnabled?: boolean;
  name?: string; addWorkspace?: boolean; removeWorkspaceId?: string;
}
export const RemoteRead = {
  Capability: 'session_reads_v1', Header: 'X-Remote-Session-Reads', Changed: 'session.read.changed', Access: 'session.read.access',
  Ready: 'ready', Displayed: 'displayed', Query: 'query', Applied: 'applied', QueryPath: '/session-reads/query',
} as const;
export type RemoteReadRequest =
  | { kind: 'ready' }
  | { kind: 'displayed'; token: string; sessionId: string; runId: string }
  | { kind: 'query'; token: string; sessionIds: string[] };
export type RemoteReadEvent =
  | { kind: 'ready'; token: string | null }
  | { kind: 'applied'; token: string; sessionId: string; runId: string };

export interface RemoteSettingsApi {
  desktopDelivery?(input: DesktopDeliveryRequest): Promise<DesktopDeliveryResult>;
  readRequest?(request: RemoteReadRequest): void;
  onReadEvent?(listener: (event: RemoteReadEvent) => void): () => void;
  telemetry?(input: RemoteTelemetryUiInput): void;
  onChanged(listener: (state: RemoteSettingsState) => void): () => void;
  state(details?: boolean): Promise<RemoteSettingsState>;
  queryConnections(input: RemoteConnectionsRequest): Promise<RemoteConnectionsSnapshot>;
  removeConnection(input: RemoteConnectionRemoveRequest): Promise<RemoteConnectionOperation>;
  resumeCurrentConnection(input: RemoteConnectionResumeRequest): Promise<RemoteConnectionOperation>;
  queryConnectionOperation(input: RemoteConnectionOperationRequest): Promise<RemoteConnectionOperation>;
  configure(input: RemoteConfigureRequest): Promise<RemoteSettingsState>;
  decide(requestId: string, decision: 'approve' | 'deny', expectedAccountEpoch: string): Promise<RemoteSettingsState>;
}

export const RemoteAgentIcon = { Capability: 'agent_icon_keys_v1' } as const;
export const RemoteAgentState = { Available: 'available', Disabled: 'disabled', Deleted: 'deleted', Unknown: 'unknown' } as const;
export const RemoteAgentReason = { Disabled: 'AGENT_DISABLED', WorkspaceUnavailable: 'WORKSPACE_UNAVAILABLE' } as const;
export const REMOTE_AGENT_CATALOG_ITEMS = 200;
export const REMOTE_AGENT_CATALOG_BYTES = 256 * 1024;
export interface RemoteAgentSummary {
  agentId: string; name: string; icon: string | null; kind: 'default' | 'owned' | 'anonymous';
  version: string; state: typeof RemoteAgentState[keyof typeof RemoteAgentState];
}
export interface RemoteAgentCatalogItem {
  defaultInput?: { modelRef: string | null; modelVersion: string | null; thinkingLevel: string | null };
  agentId: string; name: string; icon: string | null; kind: 'default' | 'owned'; version: string;
  enabled: boolean; defaultWorkspaceId: string | null; workspaceAvailable: boolean;
  unavailableReason: typeof RemoteAgentReason[keyof typeof RemoteAgentReason] | null;
}
