export const OwnershipAction = { Associate: 'associate', ConfirmPublication: 'confirm_publication' } as const;
export type OwnershipAction = typeof OwnershipAction[keyof typeof OwnershipAction];

export const OwnershipIpc = {
  GetDetail: 'ownership:getDetail', Preview: 'ownership:preview', Commit: 'ownership:commit',
  GetResult: 'ownership:getResult', Changed: 'ownership:changed',
  GetLegacySummary: 'ownership:getLegacySummary',
  PreviewBatch: 'ownership:previewBatch',
  CommitBatch: 'ownership:commitBatch',
  GetBatchResult: 'ownership:getBatchResult',
  DismissLegacyPrompt: 'ownership:dismissLegacyPrompt',
  BatchProgress: 'ownership:batchProgress',
} as const;

export const OwnershipTargetKind = { Task: 'task', Agent: 'agent' } as const;
export type OwnershipTargetKind = typeof OwnershipTargetKind[keyof typeof OwnershipTargetKind];

export const OwnershipErrorCode = {
  AuthRequired: 'AUTH_REQUIRED', AccountChanged: 'ACCOUNT_CHANGED', PlanExpired: 'PLAN_EXPIRED',
  PlanChanged: 'PLAN_CHANGED', ResourceBusy: 'RESOURCE_BUSY', NotAssociable: 'NOT_ASSOCIABLE',
  NotAvailable: 'NOT_AVAILABLE', RequestConflict: 'REQUEST_CONFLICT', LocalCommitFailed: 'LOCAL_COMMIT_FAILED',
} as const;
export type OwnershipErrorCode = typeof OwnershipErrorCode[keyof typeof OwnershipErrorCode];

export const OwnershipSyncState = {
  Local: 'local', Pending: 'pending', Synced: 'synced', WaitingService: 'waiting_service',
  Failed: 'failed', Partial: 'partial',
} as const;
export type OwnershipSyncState = typeof OwnershipSyncState[keyof typeof OwnershipSyncState];

export const OwnershipContentSyncState = {
  Unknown: 'unknown', Failed: 'failed', Partial: 'partial', Pending: 'pending', Synced: 'synced', Local: 'local', Waiting: 'waiting',
} as const;
export type OwnershipContentSyncState = typeof OwnershipContentSyncState[keyof typeof OwnershipContentSyncState];
export const OwnershipContentSyncReason = { Source: 'source', Content: 'content', History: 'history', Connection: 'connection', Unavailable: 'unavailable' } as const;
export type OwnershipContentSyncReason = typeof OwnershipContentSyncReason[keyof typeof OwnershipContentSyncReason];

export const OwnershipResultStatus = {
  Associated: 'associated', AlreadyAssociated: 'already_associated', NotCommitted: 'not_committed',
} as const;

export const OwnershipBatchScope = {
  AllLegacy: 'all_legacy',
  Recent7Days: 'recent_7d',
  Recent30Days: 'recent_30d',
  AgentsOnly: 'agents_only',
  AgentTasks: 'agent_tasks',
  Selected: 'selected',
} as const;
export type OwnershipBatchScope = typeof OwnershipBatchScope[keyof typeof OwnershipBatchScope];

export const OwnershipLegacyPromptDecision = {
  Dismissed: 'dismissed',
  Completed: 'completed',
} as const;
export type OwnershipLegacyPromptDecision =
  typeof OwnershipLegacyPromptDecision[keyof typeof OwnershipLegacyPromptDecision];

export const OwnershipBatchStatus = {
  InProgress: 'in_progress',
  Completed: 'completed',
  Partial: 'partial',
  AbortedAccountChanged: 'aborted_account_changed',
} as const;
export type OwnershipBatchStatus = typeof OwnershipBatchStatus[keyof typeof OwnershipBatchStatus];

export const OwnershipBatchBusyReason = {
  Running: 'running',
  WaitingApproval: 'waiting_approval',
  ActiveCommand: 'active_command',
  PendingRecovery: 'pending_recovery',
} as const;
export type OwnershipBatchBusyReason = typeof OwnershipBatchBusyReason[keyof typeof OwnershipBatchBusyReason];

export const OwnershipBatchIneligibleReason = {
  ForeignOwnership: 'foreign_ownership',
  AgentUnavailable: 'agent_unavailable',
  CrossAgentDependency: 'cross_agent_dependency',
  IncompleteHistory: 'incomplete_history',
} as const;
export type OwnershipBatchIneligibleReason =
  typeof OwnershipBatchIneligibleReason[keyof typeof OwnershipBatchIneligibleReason];

export const OWNERSHIP_MANUAL_SOURCE = 'manual_claim';
export const OWNERSHIP_BATCH_SOURCE = 'legacy_batch_claim';
export const OWNERSHIP_AUTO_CONTINUE_SOURCE = 'auto_continue_claim';
export const OWNERSHIP_PLAN_TTL_MS = 5 * 60 * 1000;

export const isClaimedOwnershipSource = (source: string | null | undefined): boolean =>
  source === OWNERSHIP_MANUAL_SOURCE
  || source === OWNERSHIP_BATCH_SOURCE
  || source === OWNERSHIP_AUTO_CONTINUE_SOURCE;
