import { REMOTE_DEVICE_RETIRED_CODE, type RemoteConfigureRequest, RemoteConnectionFailureStage, RemoteConnectionReason, RemoteConnectionStatus, RemoteInitializationFailure, type RemoteSettingsState, RemoteSyncHealthReason, RemoteSyncHealthStatus, RemoteSyncLaneStatus, RemoteSyncStatus, type RemoteSyncTaskIssue, RemoteSyncTaskIssueStatus } from '../../../shared/remote/constants';

export function remoteOwnerKey(state: RemoteSettingsState | null): string {
  return state?.owner ? JSON.stringify([state.owner.userId, state.owner.scopeKey]) : '';
}

export function isNewRemoteState(current: RemoteSettingsState | null, incoming: RemoteSettingsState): boolean {
  return !current || (incoming.stateRevision ?? 0) >= (current.stateRevision ?? 0);
}

export function isCloudSyncEnabled(state: RemoteSettingsState | null): boolean {
  return Boolean(state?.owner && (state.cloudSyncEnabled ?? state.enabled));
}

export function isRemoteControlEnabled(state: RemoteSettingsState | null): boolean {
  return Boolean(state?.owner && isCloudSyncEnabled(state) && (state.remoteControlEnabled ?? state.enabled));
}

export function isRemoteOnline(state: RemoteSettingsState | null): boolean {
  return Boolean(state?.owner && isCloudSyncEnabled(state) && state.connected && !state.initializationFailure
    && state.connectionReason !== RemoteConnectionReason.QuotaBlocked && state.connectionReason !== RemoteConnectionReason.Removed
    && state.connectionReason !== RemoteConnectionReason.VerifyingDevice && state.connectionReason !== RemoteConnectionReason.ConnectionReplaced
    && state.connectionReason !== RemoteConnectionReason.DeviceDisabled
    && state.errorCode !== 47022 && state.errorCode !== 47121
    && state.connectionStatus !== RemoteConnectionStatus.Offline);
}

export function isMobileRemoteOnline(state: RemoteSettingsState | null): boolean {
  return isRemoteControlEnabled(state) && isRemoteOnline(state);
}

export function needsRemoteSignIn(state: RemoteSettingsState | null): boolean {
  return !state?.owner || state.errorCode === 401 || state.errorCode === 40100;
}

export function remoteConnectionDescription(state: RemoteSettingsState | null): string {
  if (!state) return 'remoteLoading';
  if (!state.owner) return 'remoteSignedOut';
  if (state.initializationFailure) return remoteConnectionFailure(state)!;
  if (state.errorCode === REMOTE_DEVICE_RETIRED_CODE) return 'remoteDeviceRetired';
  if (!state.enabled) return 'remoteDisabled';
  if (state.connectionReason === RemoteConnectionReason.Removed || state.errorCode === 47121) return 'remoteConnectionRemoved';
  if (state.connectionReason === RemoteConnectionReason.QuotaBlocked || state.errorCode === 47022) return 'remoteWaitingForConnection';
  const failure = remoteConnectionFailure(state, true);
  if (failure) return failure;
  if (state.connectionReason === RemoteConnectionReason.WorkspaceUnavailable) return 'remoteWorkspaceUnavailable';
  if (isRemoteOnline(state)) return 'remoteCurrentDevice';
  if (state.errorCode === 47021) return 'remoteRegistrationLimit';
  if (needsRemoteSignIn(state)) return 'remoteLoginExpired';
  const reasons: Record<string, string> = {
    [RemoteConnectionReason.Connecting]: 'remoteConnecting',
    [RemoteConnectionReason.Reconnecting]: 'remoteReconnecting',
    [RemoteConnectionReason.VerifyingDevice]: 'remoteVerifyingDevice',
    [RemoteConnectionReason.Disabled]: 'remoteDisabled',
    [RemoteConnectionReason.SignedOut]: 'remoteSignedOut',
    [RemoteConnectionReason.ServerUpgradeRequired]: 'remoteServerUpgradeRequired',
    [RemoteConnectionReason.ServerUnavailable]: 'remoteUnavailable',
    [RemoteConnectionReason.DeviceUnavailable]: 'remoteDeviceUnavailable',
    [RemoteConnectionReason.WorkspaceUnavailable]: 'remoteWorkspaceUnavailable',
    [RemoteConnectionReason.LocalRecovery]: 'remoteLocalRecoveryPending',
  };
  return reasons[state.connectionReason ?? ''] ?? 'remoteOffline';
}

export function normalizeRemoteDeviceName(value: string): string | null {
  const name = value.trim();
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return null;
  return name;
}


/** A failure remains visible while the bridge waits or retries; raw server errors stay out of UI. */
export function remoteConnectionFailure(state: RemoteSettingsState | null, includeStage = false): string | null {
  if (!state?.owner || !state.enabled && !state.initializationFailure) return null;
  if (needsRemoteSignIn(state)) return 'remoteLoginExpired';
  if (state.initializationFailure) {
    const messages: Record<typeof state.initializationFailure, string> = {
      [RemoteInitializationFailure.SecureStorageUnavailable]: 'remoteLocalSecureStorageUnavailable',
      [RemoteInitializationFailure.IdentityUnreadable]: 'remoteLocalIdentityUnreadable',
      [RemoteInitializationFailure.IdentityInvalid]: 'remoteLocalIdentityInvalid',
      [RemoteInitializationFailure.LocalStorageUnavailable]: 'remoteLocalStorageUnavailable',
      [RemoteInitializationFailure.DependencyUnavailable]: 'remoteLocalInitializationFailed',
    };
    return messages[state.initializationFailure];
  }
  if (state.errorCode === 47013) return 'remoteCredentialInvalid';
  if (state.errorCode === REMOTE_DEVICE_RETIRED_CODE) return 'remoteDeviceRetired';
  if (state.errorCode === 47022 || state.errorCode === 47121
    || state.connectionReason === RemoteConnectionReason.QuotaBlocked || state.connectionReason === RemoteConnectionReason.Removed) return null;
  if (state.errorCode === 47021) return 'remoteRegistrationLimit';
  if (state.connectionReason === RemoteConnectionReason.VerifyingDevice) return null;
  if (state.connectionReason === RemoteConnectionReason.ConnectionReplaced) return 'remoteConnectionReplaced';
  if (state.connectionReason === RemoteConnectionReason.DeviceDisabled) return 'remoteDeviceDisabled';
  if (state.connectionReason === RemoteConnectionReason.ServerUpgradeRequired) return 'remoteServerUpgradeRequired';
  if (state.connectionReason === RemoteConnectionReason.DeviceUnavailable) return 'remoteDeviceUnavailable';
  if (state.connectionReason === RemoteConnectionReason.LocalRecovery) return 'remoteLocalRecoveryPending';
  if (includeStage && !state.connected && state.connectionFailureStage) {
    const messages: Record<typeof state.connectionFailureStage, string> = {
      [RemoteConnectionFailureStage.Authentication]: 'remoteAuthRetry', [RemoteConnectionFailureStage.Capabilities]: 'remoteCapabilitiesRetry', [RemoteConnectionFailureStage.Registration]: 'remoteRegistrationRetry',
      [RemoteConnectionFailureStage.Ticket]: 'remoteTicketRetry', [RemoteConnectionFailureStage.Socket]: 'remoteSocketRetry',
    };
    if (Object.prototype.hasOwnProperty.call(messages, state.connectionFailureStage)) return messages[state.connectionFailureStage];
  }
  if (state.error || state.errorCode || state.connectionReason === RemoteConnectionReason.ServerUnavailable) return 'remoteUnavailable';
  if (state.agentCatalogSyncStatus === RemoteSyncStatus.Error) return 'remoteAgentCatalogSyncFailed';
  if (state.syncHealth?.lanes?.control === RemoteSyncLaneStatus.Backoff
    || state.syncHealth?.lanes?.control === RemoteSyncLaneStatus.Degraded) return 'remoteControlSyncFailed';
  return null;
}

export type RemoteSettingsChanges = Pick<RemoteConfigureRequest, 'enabled' | 'cloudSyncEnabled' | 'remoteControlEnabled' | 'keepAwakeEnabled' | 'name'>;
export type RemoteSettingsSwitch = keyof Pick<RemoteSettingsChanges, 'enabled' | 'cloudSyncEnabled' | 'remoteControlEnabled' | 'keepAwakeEnabled'>;

export function remoteSettingsSwitchChecked(state: RemoteSettingsState | null, setting: RemoteSettingsSwitch): boolean {
  if (!state?.owner) return false;
  if (setting === 'cloudSyncEnabled') return isCloudSyncEnabled(state);
  if (setting === 'remoteControlEnabled') return isRemoteControlEnabled(state);
  return state[setting] ?? true;
}

/** Opening the login browser is not authentication; only a later state event can enable a switch. */
export function toggleRemoteSettingsSwitch(state: RemoteSettingsState | null, setting: RemoteSettingsSwitch,
  onLogin: () => void, onEdit: (changes: RemoteSettingsChanges) => void): void {
  if (!state) return;
  const checked = remoteSettingsSwitchChecked(state, setting);
  if (needsRemoteSignIn(state) && !checked) { onLogin(); return; }
  onEdit({ [setting]: !checked });
}

/** A live socket does not prove that all content or files have been acknowledged. */
export function remoteSyncDescription(state: RemoteSettingsState | null): string | null {
  if (state?.initializationFailure) return null;
  if (state?.syncHealth?.reason === RemoteSyncHealthReason.StorageDependency) return state.syncHealth.statisticsUnavailable ? 'remoteSyncStatisticsUnavailable' : 'remoteSyncPaused';
  if (!state?.owner || !state.enabled || needsRemoteSignIn(state)) return null;
  const health = state.syncHealth;
  if (health?.admissionDeferred) return 'remoteSyncPaused';
  if (health?.status === RemoteSyncHealthStatus.Recovering) return 'remoteSyncRecovering';
  if (isRemoteOnline(state) && health?.reason !== RemoteSyncHealthReason.LocalRecovery && (health?.failedSessions ?? 0) > 0)
    return 'remoteTasksSyncFailed';
  if (health?.status === RemoteSyncHealthStatus.Degraded || health?.status === RemoteSyncHealthStatus.Paused) {
    if (health.reason === RemoteSyncHealthReason.Files || health.reason === RemoteSyncHealthReason.StorageDependency) return 'remoteFilesPending';
    return 'remoteSyncPaused';
  }
  // Queued content is not actively syncing while the connection is unavailable.
  const pendingDescription = isRemoteOnline(state) ? 'remoteContentSyncing' : 'remoteSyncPaused';
  if (health?.status === RemoteSyncHealthStatus.Syncing || (health?.pendingSessions ?? 0) > 0) return pendingDescription;
  if (state.sessionSyncStatus === RemoteSyncStatus.Error || state.agentCatalogSyncStatus === RemoteSyncStatus.Error) return 'remoteSyncPaused';
  if (state.sessionSyncStatus === RemoteSyncStatus.Pending || state.agentCatalogSyncStatus === RemoteSyncStatus.Pending) return pendingDescription;
  if ((health?.desktopOnlySessions ?? 0) > 0) return 'remoteDesktopOnlyContent';
  return null;
}

export interface RemoteTaskContentSummary {
  key: string;
  issues: RemoteSyncTaskIssue[];
  detailsUnavailable: boolean;
  truncated: boolean;
  desktopOnly: boolean;
}

/** Connection health and a bounded content snapshot are separate facts. Never infer a task from an aggregate. */
export function remoteTaskContentSummary(state: RemoteSettingsState | null): RemoteTaskContentSummary | null {
  if (!state?.owner || !state.enabled || state.initializationFailure || needsRemoteSignIn(state)) return null;
  const health = state.syncHealth;
  const active = (health?.taskIssues ?? []).filter(issue => issue.status !== RemoteSyncTaskIssueStatus.Closed);
  const seen = new Set<string>();
  const located = active.filter(issue => {
    if (!issue.localSessionId?.trim() || seen.has(issue.localSessionId)) return false;
    seen.add(issue.localSessionId); return true;
  });
  const issues = located.slice(0, 20);
  const desktopOnly = (health?.desktopOnlySessions ?? 0) > 0;
  const failed = (health?.failedSessions ?? 0) > 0 || active.some(issue => issue.status === RemoteSyncTaskIssueStatus.Isolated
    || issue.status === RemoteSyncTaskIssueStatus.Retrying);
  const controlFailed = health?.lanes?.control === RemoteSyncLaneStatus.Backoff || health?.lanes?.control === RemoteSyncLaneStatus.Degraded;
  const contentUnconfirmed = health?.lanes?.live === RemoteSyncLaneStatus.Backoff || health?.lanes?.live === RemoteSyncLaneStatus.Degraded
    || health?.lanes?.live === RemoteSyncLaneStatus.Unknown || health?.lanes?.history === RemoteSyncLaneStatus.Backoff
    || health?.lanes?.history === RemoteSyncLaneStatus.Degraded || health?.lanes?.history === RemoteSyncLaneStatus.Unknown;
  const unknown = contentUnconfirmed || health?.statisticsUnavailable || health?.countsTruncated || health?.taskIssuesTruncated
    || !health?.admissionDeferred && !controlFailed && (state.sessionSyncStatus === RemoteSyncStatus.Error
      || health?.status === RemoteSyncHealthStatus.Degraded && health.reason !== RemoteSyncHealthReason.Files);
  const key = health?.statisticsUnavailable ? 'remoteTaskContentUnknown' : failed ? 'remoteTaskContentIncomplete'
    : active.length ? 'remoteTaskContentWaiting' : unknown ? 'remoteTaskContentUnknown' : desktopOnly ? 'remoteDesktopOnlyContent' : null;
  if (!key) return null;
  return { key, issues: health?.statisticsUnavailable ? [] : issues,
    detailsUnavailable: Boolean(health?.statisticsUnavailable || key !== 'remoteDesktopOnlyContent' && !issues.length),
    truncated: Boolean(health?.countsTruncated || health?.taskIssuesTruncated || located.length > 20), desktopOnly };
}

export function remoteAttention(state: RemoteSettingsState | null): { key: string; immediate: boolean } | null {
  if (!state?.owner || !state.enabled) return null;
  if (state.initializationFailure) return { key: remoteConnectionFailure(state)!, immediate: true };
  if (state.errorCode === REMOTE_DEVICE_RETIRED_CODE) return { key: 'remoteRetiredAttention', immediate: true };
  if (state.connectionReason === RemoteConnectionReason.QuotaBlocked || state.errorCode === 47022) return { key: 'remoteQuotaAttention', immediate: true };
  if (state.connectionReason === RemoteConnectionReason.Removed || state.errorCode === 47121) return { key: 'remoteRemovedAttention', immediate: true };
  if (!isRemoteOnline(state)) return { key: 'remoteConnectionAttention', immediate: false };
  if (remoteConnectionFailure(state)) return { key: 'remoteConnectionAttention', immediate: false };
  return null;
}
