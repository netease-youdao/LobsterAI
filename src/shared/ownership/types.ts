import type { RemoteSyncRecoveryDisplay } from '../remote/recovery';
import type {
  OwnershipAction,
  OwnershipBatchBusyReason,
  OwnershipBatchIneligibleReason,
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipContentSyncReason,
  OwnershipContentSyncState,
  OwnershipErrorCode,
  OwnershipLegacyPromptDecision,
  OwnershipResultStatus,
  OwnershipSyncState,
  OwnershipTargetKind,
} from './constants';

export interface OwnershipTarget { kind: OwnershipTargetKind; id: string }
export interface OwnershipPreviewRequest extends OwnershipTarget { action?: OwnershipAction }
export interface OwnershipResources { agentIds: string[]; sessionIds: string[] }
export interface OwnershipAccount { label: string; scopeLabel: string; partition: string }
export interface OwnershipDisplay {
  kind: 'anonymous' | 'owned' | 'default'; label: string; scopeLabel: string; associatedAt?: number;
}
export interface OwnershipContentSync {
  recovery?: RemoteSyncRecoveryDisplay;
  state: OwnershipContentSyncState; retryable: boolean; reason?: OwnershipContentSyncReason; nextRetryAt?: number;
}
export interface OwnershipTaskSync { syncState: OwnershipSyncState; contentSync: OwnershipContentSync }
export interface OwnershipDetail extends OwnershipTarget {
  title: string; ownership: OwnershipDisplay;
  agent?: { id: string; name: string; ownership: OwnershipDisplay };
  deviceName: string; syncState: OwnershipSyncState; canAssociate: boolean; canConfirmPublication?: boolean; accountPartition: string | null;
  status?: string; updatedAt?: number; contentSync?: OwnershipContentSync;
  description?: string; visibleTaskCount?: number; unassociatedTaskCount?: number; latestTaskTitle?: string;
}
export interface OwnershipPreview {
  action?: OwnershipAction; publicationTarget?: { route: string };
  planId: string; planVersion: string; accountGeneration: string; expiresAt: number;
  account: OwnershipAccount | null; eligible: boolean; reason?: OwnershipErrorCode;
  kind: OwnershipTargetKind; targetId: string; targetTitle: string; agentId: string;
  anonymousTaskCount: number; subtaskCount: number; existingOwnedTaskCount: number;
  tasks: Array<{ id: string; title: string; isSubtask: boolean }>; agentWillAssociate: boolean;
}
export interface OwnershipCommitRequest {
  planId: string; planVersion: string; accountGeneration: string; requestId: string;
}
export interface OwnershipCommitResult {
  action?: OwnershipAction;
  status: typeof OwnershipResultStatus.Associated | typeof OwnershipResultStatus.AlreadyAssociated;
  operationId: string; requestId: string; agentIds: string[]; sessionIds: string[];
  syncState: OwnershipSyncState; accountPartition: string;
}
export type OwnershipResult = OwnershipCommitResult | { status: typeof OwnershipResultStatus.NotCommitted };

export interface LegacySyncProgress {
  totalOwned: number;
  syncedCount: number;
  pendingCount: number;
  failedCount: number;
  batchActive: boolean;
}
export interface LegacyOwnershipSummary {
  account: OwnershipAccount | null;
  accountGeneration: string;
  isEnterpriseScope: boolean;
  unassociatedSessionCount: number;
  recent7DaysSessionCount?: number;
  recent30DaysSessionCount: number;
  unassociatedAgentCount: number;
  syncableSessionCount?: number;
  syncableAgentCount?: number;
  syncableLocalOnlyOwnedAgentCount?: number;
  syncableAnonymousAgentCount?: number;
  ineligibleSessionCount?: number;
  ineligibleAgentCount?: number;
  localOnlyOwnedSessionCount?: number;
  localOnlyOwnedAgentCount?: number;
  decision: OwnershipLegacyPromptDecision | null;
  shouldPrompt: boolean;
  syncProgress?: LegacySyncProgress;
}
export interface OwnershipBatchPreviewRequest {
  scope: OwnershipBatchScope;
  agentId?: string;
  sessionIds?: string[];
  agentIds?: string[];
  includeItems?: boolean;
  includeAnonymousAgents?: boolean;
}
export interface OwnershipBatchPreviewItem {
  id: string;
  title: string;
  agentId: string;
  agentName: string;
  updatedAt: number;
  subtaskCount: number;
}
export interface OwnershipBatchPreviewAgentGroup {
  agentId: string;
  agentName: string;
  isDefault: boolean;
  isAnonymousAgent: boolean;
  willAssociateAgent: boolean;
  deferredByCapability: boolean;
  taskCount: number;
  tasks: OwnershipBatchPreviewItem[];
}
export interface OwnershipBatchSkippedBusyItem {
  kind: OwnershipTargetKind;
  id: string;
  title: string;
  agentId: string;
  agentName: string;
  reason: OwnershipBatchBusyReason;
  updatedAt: number;
  blockingSessionId?: string;
  blockingSessionTitle?: string;
  blockingAgentId?: string;
  blockingAgentName?: string;
}
export interface OwnershipBatchSkippedIneligibleItem {
  kind: OwnershipTargetKind;
  id: string;
  title: string;
  agentId: string;
  agentName: string;
  reason: OwnershipBatchIneligibleReason;
  updatedAt: number;
}
export interface OwnershipBatchPreview {
  scope: OwnershipBatchScope;
  planId: string;
  planVersion: string;
  accountGeneration: string;
  expiresAt: number;
  account: OwnershipAccount | null;
  isEnterpriseScope: boolean;
  eligible: boolean;
  reason?: OwnershipErrorCode;
  eligibleSessionCount: number;
  eligibleSubtaskCount: number;
  eligibleAgentCount: number;
  deferredAgentCount: number;
  skippedBusyCount: number;
  skippedIneligibleCount: number;
  skippedIneligibleSessionCount?: number;
  skippedIneligibleAgentCount?: number;
  skippedBusyItems?: OwnershipBatchSkippedBusyItem[];
  skippedIneligibleItems?: OwnershipBatchSkippedIneligibleItem[];
  groups?: OwnershipBatchPreviewAgentGroup[];
}
export interface OwnershipBatchCommitRequest {
  planId: string;
  planVersion: string;
  accountGeneration: string;
  requestId: string;
}
export interface OwnershipBatchProgressEvent {
  requestId: string;
  accountPartition: string;
  processedSessions: number;
  totalSessions: number;
  committedSessions: number;
  skippedBusy: number;
  skippedIneligible: number;
  done: boolean;
}
export interface OwnershipBatchCommitResult {
  status: OwnershipBatchStatus;
  batchOperationId: string;
  requestId: string;
  accountPartition: string;
  committedSessionIds: string[];
  committedAgentIds: string[];
  deferredAgentIds: string[];
  skippedBusySessionIds: string[];
  skippedIneligibleCount: number;
}
export type OwnershipBatchResult =
  | OwnershipBatchCommitResult
  | { status: typeof OwnershipResultStatus.NotCommitted };

export type OwnershipResponse<T> = { success: true; data: T } | { success: false; error: { code: OwnershipErrorCode } };
export interface OwnershipApi {
  getDetail(target: OwnershipTarget): Promise<OwnershipResponse<OwnershipDetail>>;
  preview(target: OwnershipPreviewRequest): Promise<OwnershipResponse<OwnershipPreview>>;
  commit(input: OwnershipCommitRequest): Promise<OwnershipResponse<OwnershipCommitResult>>;
  getResult(input: { requestId: string }): Promise<OwnershipResponse<OwnershipResult>>;
  onChanged(listener: () => void): () => void;
  getLegacySummary(): Promise<OwnershipResponse<LegacyOwnershipSummary>>;
  previewBatch(request: OwnershipBatchPreviewRequest): Promise<OwnershipResponse<OwnershipBatchPreview>>;
  commitBatch(input: OwnershipBatchCommitRequest): Promise<OwnershipResponse<OwnershipBatchCommitResult>>;
  getBatchResult(input: { requestId: string }): Promise<OwnershipResponse<OwnershipBatchResult>>;
  dismissLegacyPrompt(input: { accountGeneration: string }): Promise<OwnershipResponse<{ decision: OwnershipLegacyPromptDecision }>>;
  onBatchProgress(listener: (event: OwnershipBatchProgressEvent) => void): () => void;
}
