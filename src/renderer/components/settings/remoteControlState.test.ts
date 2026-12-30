import { describe, expect, test, vi } from 'vitest';

import { REMOTE_DEVICE_RETIRED_CODE, RemoteConnectionFailureStage, RemoteConnectionReason, RemoteConnectionStatus, RemoteInitializationFailure, type RemoteSettingsState, RemoteSyncHealthReason, RemoteSyncHealthStatus, RemoteSyncLaneStatus, RemoteSyncStatus, RemoteSyncTaskIssueStatus } from '../../../shared/remote/constants';
import { isNewRemoteState, isRemoteOnline, needsRemoteSignIn, normalizeRemoteDeviceName, remoteAttention, remoteConnectionDescription, remoteConnectionFailure, remoteOwnerKey, remoteSettingsSwitchChecked, remoteSyncDescription, remoteTaskContentSummary, toggleRemoteSettingsSwitch } from './remoteControlState';

const connected: RemoteSettingsState = {
  enabled: true, connected: true, name: 'Computer', owner: { userId: 'user-a', scopeKey: 'personal' },
  workspaces: [], accessRequests: [], stateRevision: 10, connectionStatus: RemoteConnectionStatus.Online,
};

describe('remote settings state boundaries', () => {
  test('requires the current account, enabled preference and live connection to show online', () => {
    expect(isRemoteOnline(connected)).toBe(true);
    expect(isRemoteOnline({ ...connected, owner: null })).toBe(false);
    expect(isRemoteOnline({ ...connected, enabled: false })).toBe(false);
    expect(isRemoteOnline({ ...connected, connected: false })).toBe(false);
    expect(isRemoteOnline({ ...connected, connectionStatus: RemoteConnectionStatus.Offline })).toBe(false);
    expect(isRemoteOnline(null)).toBe(false);
  });

  test('quota waiting and explicit removal override a stale connected flag without generic failures', () => {
    for (const reason of [RemoteConnectionReason.QuotaBlocked, RemoteConnectionReason.Removed]) {
      const paused = { ...connected, connectionReason: reason };
      expect(isRemoteOnline(paused)).toBe(false);
      expect(remoteConnectionFailure(paused)).toBeNull();
      expect(remoteConnectionDescription(paused)).toBe(reason === RemoteConnectionReason.Removed ? 'remoteConnectionRemoved' : 'remoteWaitingForConnection');
    }
  });

  test.each([
    [RemoteConnectionFailureStage.Authentication, 'remoteAuthRetry'], [RemoteConnectionFailureStage.Capabilities, 'remoteCapabilitiesRetry'],
    [RemoteConnectionFailureStage.Registration, 'remoteRegistrationRetry'], [RemoteConnectionFailureStage.Ticket, 'remoteTicketRetry'], [RemoteConnectionFailureStage.Socket, 'remoteSocketRetry'],
  ] as const)('describes a %s failure without hiding higher-priority errors', (stage, message) => {
    const state = { ...connected, connected: false, connectionFailureStage: stage, connectionReason: RemoteConnectionReason.ServerUnavailable };
    expect(remoteConnectionDescription(state)).toBe(message);
    expect(remoteConnectionFailure(state)).toBe('remoteUnavailable');
    expect(remoteConnectionDescription({ ...state, errorCode: 401 })).toBe('remoteLoginExpired');
    expect(remoteConnectionDescription({ ...state, errorCode: 47022 })).toBe('remoteWaitingForConnection');
    expect(remoteConnectionDescription({ ...connected, connectionFailureStage: stage })).toBe('remoteCurrentDevice');
  });

  test('device revalidation is recoverable and does not imply a sign-in failure', () => {
    for (const errorCode of [4403, 47011, 500]) {
      const state = { ...connected, connectionReason: RemoteConnectionReason.VerifyingDevice, errorCode };
      expect(isRemoteOnline(state)).toBe(false);
      expect(needsRemoteSignIn(state)).toBe(false);
      expect(remoteConnectionFailure(state)).toBeNull();
      expect(remoteConnectionDescription(state)).toBe('remoteVerifyingDevice');
    }
    expect(remoteConnectionFailure({ ...connected, connectionReason: RemoteConnectionReason.DeviceDisabled })).toBe('remoteDeviceDisabled');
    expect(remoteConnectionFailure({ ...connected, connectionReason: RemoteConnectionReason.ConnectionReplaced })).toBe('remoteConnectionReplaced');
    expect(remoteConnectionFailure({ ...connected, connectionReason: RemoteConnectionReason.VerifyingDevice, errorCode: 401 })).toBe('remoteLoginExpired');
  });

  test('a delayed initial read cannot restore an old account after a newer sign-out event', () => {
    const signedOut = { ...connected, owner: null, connected: false, stateRevision: 11 };
    expect(isNewRemoteState(signedOut, connected)).toBe(false);
    expect(isNewRemoteState(connected, signedOut)).toBe(true);
    expect(isNewRemoteState(signedOut, { ...connected, stateRevision: 12 })).toBe(true);
    expect(isNewRemoteState(signedOut, { ...connected, stateRevision: undefined })).toBe(false);
  });

  test('rename identity distinguishes users and personal/team scopes', () => {
    expect(remoteOwnerKey(connected)).not.toBe(remoteOwnerKey({ ...connected, owner: { userId: 'user-b', scopeKey: 'personal' } }));
    expect(remoteOwnerKey(connected)).not.toBe(remoteOwnerKey({ ...connected, owner: { userId: 'user-a', scopeKey: 'team:1' } }));
    expect(remoteOwnerKey({ ...connected, owner: null })).toBe('');
  });

  test('connection feedback distinguishes connecting, disabled and quota failures', () => {
    const offline = { ...connected, connected: false, connectionStatus: RemoteConnectionStatus.Offline };
    expect(remoteConnectionDescription({ ...offline, connectionReason: RemoteConnectionReason.Connecting })).toBe('remoteConnecting');
    expect(remoteConnectionDescription({ ...offline, connectionReason: RemoteConnectionReason.ServerUpgradeRequired })).toBe('remoteServerUpgradeRequired');
    expect(remoteConnectionDescription({ ...connected, connectionReason: RemoteConnectionReason.WorkspaceUnavailable })).toBe('remoteWorkspaceUnavailable');
    expect(remoteConnectionDescription({ ...offline, errorCode: 47022 })).toBe('remoteWaitingForConnection');
    expect(remoteConnectionDescription({ ...offline, errorCode: 47021 })).toBe('remoteRegistrationLimit');
    expect(remoteConnectionDescription({ ...offline, enabled: false, errorCode: 47022 })).toBe('remoteDisabled');
    expect(remoteConnectionDescription({ ...offline, owner: null })).toBe('remoteSignedOut');
    expect(remoteConnectionDescription({ ...offline, errorCode: 40100 })).toBe('remoteLoginExpired');
    expect(needsRemoteSignIn({ ...offline, errorCode: 401 })).toBe(true);
    expect(needsRemoteSignIn(connected)).toBe(false);
  });
});

describe('remote switches require a completed login', () => {
  test('loading and signed-out states show both switches off even with stale true values', () => {
    for (const state of [null, { ...connected, owner: null, keepAwakeEnabled: true }]) {
      expect(remoteSettingsSwitchChecked(state, 'enabled')).toBe(false);
      expect(remoteSettingsSwitchChecked(state, 'keepAwakeEnabled')).toBe(false);
    }
  });

  test('authenticated defaults preserve each saved false value', () => {
    expect(remoteSettingsSwitchChecked(connected, 'enabled')).toBe(true);
    expect(remoteSettingsSwitchChecked(connected, 'keepAwakeEnabled')).toBe(true);
    const saved = { ...connected, enabled: false, keepAwakeEnabled: false };
    expect(remoteSettingsSwitchChecked(saved, 'enabled')).toBe(false);
    expect(remoteSettingsSwitchChecked(saved, 'keepAwakeEnabled')).toBe(false);
  });

  test.each(['enabled', 'keepAwakeEnabled'] as const)('%s requests login without writing settings', setting => {
    const onLogin = vi.fn(); const onEdit = vi.fn();
    toggleRemoteSettingsSwitch(null, setting, onLogin, onEdit);
    expect(onLogin).not.toHaveBeenCalled();
    for (const state of [{ ...connected, owner: null }, { ...connected, enabled: false, keepAwakeEnabled: false, errorCode: 401 }]) {
      toggleRemoteSettingsSwitch(state, setting, onLogin, onEdit);
    }
    expect(onLogin).toHaveBeenCalledTimes(2);
    expect(onEdit).not.toHaveBeenCalled();
    // A browser handoff cannot overwrite an explicitly saved false preference.
    const saved = { ...connected, enabled: false, keepAwakeEnabled: false };
    expect(remoteSettingsSwitchChecked(saved, setting)).toBe(false);
    toggleRemoteSettingsSwitch(saved, setting, onLogin, onEdit);
    expect(onEdit).toHaveBeenCalledExactlyOnceWith({ [setting]: true });
  });

  test.each(['enabled', 'keepAwakeEnabled'] as const)('%s permits turning off after login expires but gates enabling', setting => {
    const expired = { ...connected, keepAwakeEnabled: true, errorCode: 40100 };
    const onLogin = vi.fn(); const onEdit = vi.fn();
    expect(remoteSettingsSwitchChecked(expired, setting)).toBe(true);
    toggleRemoteSettingsSwitch(expired, setting, onLogin, onEdit);
    expect(onEdit).toHaveBeenCalledExactlyOnceWith({ [setting]: false });
    const saved = { ...expired, [setting]: false };
    toggleRemoteSettingsSwitch(saved, setting, onLogin, onEdit);
    expect(onLogin).toHaveBeenCalledOnce();
  });
});

describe('device display names', () => {
  test('trims surrounding spaces without changing valid names', () => {
    expect(normalizeRemoteDeviceName('  我的工作电脑  ')).toBe('我的工作电脑');
    expect(normalizeRemoteDeviceName('BIH-L-X5116.local')).toBe('BIH-L-X5116.local');
  });

  test('rejects empty and control-character names, including controls that trim would remove', () => {
    for (const name of ['', '   ', '\nComputer', 'Computer\r', 'Com\tputer', 'Com\u0000puter', 'Com\u007fputer', 'Com\u0085puter']) {
      expect(normalizeRemoteDeviceName(name)).toBeNull();
    }
  });

  test('uses the API UTF-16 length limit without silently truncating', () => {
    expect(normalizeRemoteDeviceName('电'.repeat(100))).toHaveLength(100);
    expect(normalizeRemoteDeviceName('电'.repeat(101))).toBeNull();
    expect(normalizeRemoteDeviceName('🦞'.repeat(50))).toHaveLength(100);
    expect(normalizeRemoteDeviceName('🦞'.repeat(51))).toBeNull();
  });
});


describe('connection failure feedback', () => {
  test.each([
    [RemoteInitializationFailure.SecureStorageUnavailable, 'remoteLocalSecureStorageUnavailable'],
    [RemoteInitializationFailure.IdentityUnreadable, 'remoteLocalIdentityUnreadable'],
    [RemoteInitializationFailure.IdentityInvalid, 'remoteLocalIdentityInvalid'],
    [RemoteInitializationFailure.LocalStorageUnavailable, 'remoteLocalStorageUnavailable'],
    [RemoteInitializationFailure.DependencyUnavailable, 'remoteLocalInitializationFailed'],
  ] as const)('distinguishes local initialization failure %s from server errors and stale online state', (initializationFailure, message) => {
    const failed = { ...connected, initializationFailure, error: 'private local path', errorCode: 47023,
      connectionReason: RemoteConnectionReason.ServerUnavailable, sessionSyncStatus: RemoteSyncStatus.Pending };
    expect(isRemoteOnline(failed)).toBe(false);
    expect(remoteConnectionFailure(failed)).toBe(message);
    expect(remoteConnectionDescription(failed)).toBe(message);
    expect(remoteSyncDescription(failed)).toBeNull();
    expect(remoteAttention({ ...failed, errorCode: 47022 })).toEqual({ key: message, immediate: true });
    expect(remoteConnectionDescription({ ...failed, enabled: false })).toBe(message);
    expect(remoteConnectionDescription({ ...failed, owner: null })).toBe('remoteSignedOut');
    expect(remoteConnectionDescription({ ...failed, errorCode: 40100 })).toBe('remoteLoginExpired');
    expect(remoteConnectionFailure({ ...failed, owner: null })).toBeNull();
    expect(isRemoteOnline({ ...connected, initializationFailure: undefined })).toBe(true);
  });

  test.each([
    ['agentCatalogSyncStatus', 'remoteAgentCatalogSyncFailed'],
    ['sessionSyncStatus', null],
  ] as const)('distinguishes %s failures from an unavailable connection', (field, message) => {
    const failed = { ...connected, [field]: RemoteSyncStatus.Error };
    expect(isRemoteOnline(failed)).toBe(true);
    expect(remoteConnectionFailure(failed)).toBe(message);
    expect(remoteConnectionFailure({ ...failed, [field]: RemoteSyncStatus.Synced })).toBeNull();
    expect(remoteConnectionFailure({ ...failed, enabled: false })).toBeNull();
    expect(remoteConnectionFailure({ ...failed, owner: null })).toBeNull();
  });

  test('connection and authentication failures take precedence over synchronization failures', () => {
    const failed = { ...connected, connected: false, agentCatalogSyncStatus: RemoteSyncStatus.Error,
      sessionSyncStatus: RemoteSyncStatus.Error };
    expect(remoteConnectionFailure({ ...failed, errorCode: 401 })).toBe('remoteLoginExpired');
    expect(remoteConnectionFailure({ ...failed, errorCode: 47013 })).toBe('remoteCredentialInvalid');
    expect(remoteConnectionFailure({ ...failed, error: 'private network details' })).toBe('remoteUnavailable');
    expect(remoteConnectionFailure({ ...failed, connectionReason: RemoteConnectionReason.ServerUnavailable })).toBe('remoteUnavailable');
    expect(remoteConnectionFailure({ ...failed, connectionReason: RemoteConnectionReason.LocalRecovery })).toBe('remoteLocalRecoveryPending');
    expect(remoteConnectionDescription({ ...failed, connectionReason: RemoteConnectionReason.LocalRecovery })).toBe('remoteLocalRecoveryPending');
  });

  test('credential failure wins over a reconnecting label and never exposes raw server data', () => {
    const failed = { ...connected, connected: false, errorCode: 47013, connectionReason: RemoteConnectionReason.Reconnecting, error: 'private device credential' };
    expect(remoteConnectionDescription(failed)).toBe('remoteCredentialInvalid');
    expect(remoteConnectionFailure(failed)).toBe('remoteCredentialInvalid');
    expect(remoteConnectionFailure({ ...failed, errorCode: 47023 })).toBe('remoteDeviceRetired');
  });

  test('network failures remain explicit until recovery while a genuine reconnect can show progress', () => {
    const offline = { ...connected, connected: false, connectionReason: RemoteConnectionReason.Reconnecting };
    expect(remoteConnectionFailure(offline)).toBeNull();
    expect(remoteConnectionDescription(offline)).toBe('remoteReconnecting');
    expect(remoteConnectionDescription({ ...offline, error: 'connect failed' })).toBe('remoteUnavailable');
    expect(remoteConnectionDescription({ ...offline, errorCode: 1006 })).toBe('remoteUnavailable');
    expect(remoteConnectionFailure(connected)).toBeNull();
    expect(remoteConnectionFailure({ ...offline, enabled: false, errorCode: 47013 })).toBeNull();
    expect(remoteConnectionFailure({ ...offline, enabled: false, errorCode: 40100 })).toBeNull();
    expect(remoteConnectionDescription({ ...offline, connectionReason: undefined })).toBe('remoteOffline');
  });
});

describe('connection and content health remain independent', () => {
  const health = { status: RemoteSyncHealthStatus.Degraded, reason: RemoteSyncHealthReason.Files,
    pendingSessions: 1, oldestPendingAt: null, lastSuccessfulSyncAt: null, observedAt: '2026-09-18T00:00:00Z' };
  test('file-only degradation does not turn a live connection or the preference off', () => {
    const state = { ...connected, syncHealth: health };
    expect(isRemoteOnline(state)).toBe(true);
    expect(remoteSettingsSwitchChecked(state, 'enabled')).toBe(true);
    expect(remoteSyncDescription(state)).toBe('remoteFilesPending');
    expect(remoteAttention(state)).toBeNull();
  });
  test('isolated tasks stay visible without turning a healthy device into a paused connection', () => {
    const state = { ...connected, sessionSyncStatus: RemoteSyncStatus.Error,
      syncHealth: { ...health, reason: RemoteSyncHealthReason.Projection, failedSessions: 2, isolatedSessions: 1, retryingSessions: 1 } };
    expect(isRemoteOnline(state)).toBe(true);
    expect(remoteConnectionFailure(state)).toBeNull();
    expect(remoteSyncDescription(state)).toBe('remoteTasksSyncFailed');
    expect(remoteAttention(state)).toBeNull();
    expect(remoteSyncDescription({ ...state, connected: false })).toBe('remoteSyncPaused');
    expect(remoteSyncDescription({ ...state, syncHealth: { ...state.syncHealth, reason: RemoteSyncHealthReason.StorageDependency } })).toBe('remoteSyncPaused');
    expect(remoteSyncDescription({ ...state, syncHealth: { ...state.syncHealth, reason: RemoteSyncHealthReason.StorageDependency, statisticsUnavailable: true } })).toBe('remoteSyncStatisticsUnavailable');
  });

  test('acknowledged desktop-only content is informational, while queued content and unknown health retain priority', () => {
    const state = { ...connected, sessionSyncStatus: RemoteSyncStatus.Synced,
      syncHealth: { ...health, status: RemoteSyncHealthStatus.Idle, reason: undefined, pendingSessions: 0, desktopOnlySessions: 1 } };
    expect(isRemoteOnline(state)).toBe(true);
    expect(remoteSyncDescription(state)).toBe('remoteDesktopOnlyContent');
    expect(remoteConnectionFailure(state)).toBeNull(); expect(remoteAttention(state)).toBeNull();
    expect(remoteSyncDescription({ ...state, syncHealth: { ...state.syncHealth, status: RemoteSyncHealthStatus.Syncing, pendingSessions: 1 } })).toBe('remoteContentSyncing');
    expect(remoteSyncDescription({ ...state, syncHealth: { ...state.syncHealth, status: RemoteSyncHealthStatus.Degraded,
      reason: RemoteSyncHealthReason.StorageDependency, statisticsUnavailable: true, pendingSessions: null } })).toBe('remoteSyncStatisticsUnavailable');
  });
  test('new clients distinguish backlog and cache recovery; old clients do not claim full sync', () => {
    expect(remoteSyncDescription(connected)).toBeNull();
    expect(remoteSyncDescription({ ...connected, syncHealth: { ...health, status: RemoteSyncHealthStatus.Syncing } })).toBe('remoteContentSyncing');
    expect(remoteSyncDescription({ ...connected, syncHealth: { ...health, status: RemoteSyncHealthStatus.Recovering } })).toBe('remoteSyncRecovering');
    expect(remoteSyncDescription({ ...connected, sessionSyncStatus: RemoteSyncStatus.Pending })).toBe('remoteContentSyncing');
  });
  test.each([
    { syncHealth: { ...health, status: RemoteSyncHealthStatus.Syncing, reason: RemoteSyncHealthReason.Connection } },
    { sessionSyncStatus: RemoteSyncStatus.Pending },
    { agentCatalogSyncStatus: RemoteSyncStatus.Pending },
  ])('queued content waits for connectivity instead of claiming active synchronization: %j', pending => {
    const offline = { ...connected, ...pending, connected: false, connectionStatus: RemoteConnectionStatus.Offline,
      connectionReason: RemoteConnectionReason.ServerUnavailable };
    expect(remoteSyncDescription(offline)).toBe('remoteSyncPaused');
    expect(remoteAttention(offline)).toEqual({ key: 'remoteConnectionAttention', immediate: false });
    const recovered = { ...connected, ...pending };
    expect(remoteSyncDescription(recovered)).toBe('remoteContentSyncing');
    expect(remoteAttention(recovered)).toBeNull();
  });
  test('quota, removal, and retirement require immediate action; normal sync does not add an alert', () => {
    expect(remoteAttention({ ...connected, errorCode: REMOTE_DEVICE_RETIRED_CODE })).toEqual({ key: 'remoteRetiredAttention', immediate: true });
    expect(remoteAttention({ ...connected, errorCode: REMOTE_DEVICE_RETIRED_CODE, connectionReason: RemoteConnectionReason.Removed })).toEqual({ key: 'remoteRetiredAttention', immediate: true });
    expect(remoteAttention({ ...connected, errorCode: 47022 })).toEqual({ key: 'remoteQuotaAttention', immediate: true });
    expect(remoteAttention({ ...connected, connectionReason: RemoteConnectionReason.Removed })).toEqual({ key: 'remoteRemovedAttention', immediate: true });
    expect(remoteAttention({ ...connected, sessionSyncStatus: RemoteSyncStatus.Pending })).toBeNull();
    expect(remoteAttention({ ...connected, connected: false })).toEqual({ key: 'remoteConnectionAttention', immediate: false });
  });
  test('disabled and signed-out states hide previous identity health', () => {
    for (const state of [{ ...connected, owner: null, syncHealth: health }, { ...connected, enabled: false, syncHealth: health }]) {
      expect(remoteSyncDescription(state)).toBeNull();
      expect(remoteAttention(state)).toBeNull();
    }
  });
});


describe('bounded task content summaries', () => {
  const health = { status: RemoteSyncHealthStatus.Idle, pendingSessions: 0, oldestPendingAt: null,
    lastSuccessfulSyncAt: null, observedAt: '2026-10-27T00:00:00Z' };
  test('normal pending content does not create an error or occupy a summary', () => {
    const state = { ...connected, sessionSyncStatus: RemoteSyncStatus.Pending,
      syncHealth: { ...health, status: RemoteSyncHealthStatus.Syncing, pendingSessions: 2 } };
    expect(remoteTaskContentSummary(state)).toBeNull(); expect(remoteConnectionFailure(state)).toBeNull();
    expect(remoteTaskContentSummary({ ...state, syncHealth: { ...state.syncHealth, taskIssues: [
      { localSessionId: 'waiting', status: RemoteSyncTaskIssueStatus.WaitingDependency, retryable: false },
    ] } })?.key).toBe('remoteTaskContentWaiting');
  });
  test('missing statistics and truncated scans cannot imply a confirmed zero or fabricate a task', () => {
    for (const incomplete of [{ statisticsUnavailable: true }, { countsTruncated: true }, { taskIssuesTruncated: true }]) {
      const summary = remoteTaskContentSummary({ ...connected, syncHealth: { ...health, ...incomplete } });
      expect(summary?.key).toBe('remoteTaskContentUnknown'); expect(summary?.issues).toEqual([]);
      expect(summary?.detailsUnavailable).toBe(true);
    }
    expect(remoteTaskContentSummary({ ...connected, sessionSyncStatus: RemoteSyncStatus.Error })?.key).toBe('remoteTaskContentUnknown');
    expect(remoteConnectionFailure({ ...connected, sessionSyncStatus: RemoteSyncStatus.Error })).toBeNull();
  });
  test('confirmed faults remain visible when counts or issue lists are truncated', () => {
    const state = { ...connected, syncHealth: { ...health, failedSessions: 1, countsTruncated: true, taskIssuesTruncated: true } };
    expect(remoteTaskContentSummary(state)).toMatchObject({ key: 'remoteTaskContentIncomplete', truncated: true, detailsUnavailable: true });
    expect(remoteTaskContentSummary({ ...state, syncHealth: { ...state.syncHealth, failedSessions: 0,
      taskIssues: [{ localSessionId: 'fault', status: RemoteSyncTaskIssueStatus.Isolated, retryable: true }] } })?.key).toBe('remoteTaskContentIncomplete');
  });
  test('catalog and explicit control failures preserve device recovery, even beside a content fault', () => {
    const state = { ...connected, sessionSyncStatus: RemoteSyncStatus.Error,
      syncHealth: { ...health, failedSessions: 1, lanes: { control: RemoteSyncLaneStatus.Degraded } } };
    expect(remoteConnectionFailure(state)).toBe('remoteControlSyncFailed');
    expect(remoteConnectionFailure({ ...state, agentCatalogSyncStatus: RemoteSyncStatus.Error })).toBe('remoteAgentCatalogSyncFailed');
    expect(remoteTaskContentSummary(state)?.key).toBe('remoteTaskContentIncomplete');
    expect(remoteTaskContentSummary({ ...state, syncHealth: { ...state.syncHealth, failedSessions: 0 } })).toBeNull();
  });
  test('statistics failure and account boundaries suppress stale task details', () => {
    const state = { ...connected, syncHealth: { ...health, statisticsUnavailable: true,
      taskIssues: [{ localSessionId: 'old', status: RemoteSyncTaskIssueStatus.Isolated, retryable: true }] } };
    expect(remoteTaskContentSummary(state)).toMatchObject({ key: 'remoteTaskContentUnknown', issues: [] });
    for (const boundary of [{ owner: null }, { enabled: false }, { errorCode: 401 }, { initializationFailure: RemoteInitializationFailure.IdentityUnreadable }]) {
      expect(remoteTaskContentSummary({ ...state, ...boundary })).toBeNull();
    }
  });
});
