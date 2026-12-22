import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { type RemoteConnectionsSnapshot, RemoteDeviceAdmissionState, RemoteDeviceConnectionState } from '../../../shared/remote/connections';
import { REMOTE_DEVICE_RETIRED_CODE, RemoteAdmissionStatus, RemoteConnectionReason, RemoteConnectionStatus, RemoteInitializationFailure, type RemoteSettingsState, RemoteSyncHealthReason, RemoteSyncHealthStatus, RemoteSyncLaneStatus, RemoteSyncStatus, RemoteSyncTaskIssueStatus } from '../../../shared/remote/constants';
import { i18nService } from '../../services/i18n';
import ComposeIcon from '../icons/ComposeIcon';
import RemoteDeviceSettings from './RemoteDeviceSettings';

const harness = vi.hoisted(() => ({
  snapshot: { state: null as RemoteSettingsState | null, busy: false, error: null as string | null },
  submit: vi.fn(async () => true),
  prepareEnableRemoteWithCloudSync: vi.fn(async (_options?: {
    isStillValid?: () => boolean;
  }) => ({ outcome: 'needs_inline_confirm', summary: null })),
  refreshSummary: vi.fn(async () => null),
  refreshSessionRecoveryTokens: vi.fn(async () => undefined),
  refresh: vi.fn(async () => undefined),
  management: { accountEpoch: null as string | null, data: null as RemoteConnectionsSnapshot | null, loading: false, error: null as string | null, operations: {} },
  resume: vi.fn(async () => true),
  buttons: [] as React.ButtonHTMLAttributes<HTMLButtonElement>[],
  states: [] as unknown[],
  stateIndex: 0,
}));
vi.mock('react', async (importOriginal) => {
  const original = await importOriginal<typeof import('react')>();
  return {
    ...original,
    useState: (initial: unknown) => {
      const index = harness.stateIndex++;
      if (!(index in harness.states)) {
        harness.states[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      }
      return [
        harness.states[index],
        (value: unknown) => {
          harness.states[index] = typeof value === 'function'
            ? (value as (prev: unknown) => unknown)(harness.states[index])
            : value;
        },
      ];
    },
  };
});
vi.mock('../common/Modal', () => ({
  default: ({ isOpen, children }: { isOpen?: boolean; children: React.ReactNode }) => (isOpen ? children : null),
}));
vi.mock('../../services/remoteSettings', () => ({ remoteSettingsService: {
  getSnapshot: () => harness.snapshot,
  subscribe: () => () => undefined,
  submit: harness.submit,
  refresh: harness.refresh,
} }));
vi.mock('../../services/cowork', () => ({ coworkService: { refreshSessionRecoveryTokens: harness.refreshSessionRecoveryTokens } }));
vi.mock('../../services/remoteDeviceConnections', () => ({ remoteDeviceConnectionsService: {
  getSnapshot: () => harness.management, subscribe: () => () => undefined, refresh: harness.refresh, resume: harness.resume,
} }));
vi.mock('../../services/ownershipBatch', () => ({
  EnableRemoteCloudSyncOutcome: {
    LegacyModalOpened: 'legacy_modal_opened',
    NeedsInlineConfirm: 'needs_inline_confirm',
    Aborted: 'aborted',
  },
  ownershipBatchService: {
    prepareEnableRemoteWithCloudSync: harness.prepareEnableRemoteWithCloudSync,
    refreshSummary: harness.refreshSummary,
  },
}));
vi.mock('react-redux', () => ({
  useSelector: (select: (state: unknown) => unknown) => select({
    auth: { accountGeneration: 1 }, cowork: { currentSession: { id: 'open-session' } },
  }),
}));
vi.mock('react/jsx-dev-runtime', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  const jsxDEV: typeof runtime.jsxDEV = (...args) => {
    const element = runtime.jsxDEV(...args);
    if (element.type === 'button') harness.buttons.push(element.props as React.ButtonHTMLAttributes<HTMLButtonElement>);
    return element;
  };
  return { ...runtime, jsxDEV };
});

const connected: RemoteSettingsState = {
  accountEpoch: 'epoch-a', stateRevision: 1, enabled: true, connected: true,
  keepAwakeEnabled: true, keepAwakeActive: true, name: 'Private alias', hostName: 'Local host',
  owner: { userId: 'user-a', scopeKey: 'personal' }, workspaces: [], accessRequests: [],
  connectionStatus: RemoteConnectionStatus.Online, settingsSyncStatus: RemoteSyncStatus.Synced,
};
const renderWithState = (loginAllowed = true, preserveState = false) => {
  const onLogin = vi.fn();
  harness.buttons.length = 0;
  if (!preserveState) harness.states = [];
  harness.stateIndex = 0;
  const html = renderToStaticMarkup(React.createElement(RemoteDeviceSettings, { onLogin, loginAllowed }));
  const button = (key: string) => harness.buttons.find(props => props['aria-label'] === i18nService.t(key) || props.children === i18nService.t(key));
  return { html, onLogin, button };
};
const render = (loginAllowed = true) => renderWithState(loginAllowed, false);
const rerender = (loginAllowed = true) => renderWithState(loginAllowed, true);
const click = (button: React.ButtonHTMLAttributes<HTMLButtonElement> | undefined) => {
  expect(button).toBeDefined();
  button?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
};

beforeEach(() => {
  harness.snapshot = { state: connected, busy: false, error: null };
  harness.submit.mockClear(); harness.refresh.mockClear(); harness.resume.mockClear();
  harness.prepareEnableRemoteWithCloudSync.mockReset().mockResolvedValue({
    outcome: 'needs_inline_confirm',
    summary: null,
  });
  harness.refreshSummary.mockClear();
  harness.refreshSessionRecoveryTokens.mockClear();
  harness.management = { accountEpoch: null, data: null, loading: false, error: null, operations: {} };
  const logError = console.error;
  vi.spyOn(console, 'error').mockImplementation((message: unknown, ...args: unknown[]) => {
    if (typeof message === 'string' && message.includes('useLayoutEffect does nothing on the server')) return;
    logError(message, ...args);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('current remote device settings', () => {
  test('shows the online device with a phone-access switch, and offers to save only a pending local disable', () => {
    const online = render();
    expect(online.html).toContain(i18nService.t('remoteOnline'));
    expect(online.button('remoteAllowConnection')?.['aria-checked']).toBe(true);
    expect(online.button('remoteRetrySaveDisable')).toBeUndefined();

    harness.snapshot.state = { ...connected, enabled: false, connected: false };
    expect(render().button('remoteAllowConnection')?.['aria-checked']).toBe(false);
    expect(render().button('remoteRetrySaveDisable')).toBeUndefined();

    harness.snapshot.state = { ...harness.snapshot.state, localDisableUnsaved: true };
    const pending = render();
    expect(pending.html).toContain(i18nService.t('remoteLocalDisableUnsaved'));
    const save = pending.button('remoteRetrySaveDisable');
    click(save);
    expect(harness.submit.mock.calls).toEqual([[{ enabled: false }]]);

    harness.snapshot.state = connected;
    click(save);
    expect(harness.submit).toHaveBeenCalledTimes(1);
  });

  test('does not duplicate data sync controls, redirect hints, or issue lists', () => {
    harness.snapshot.state = {
      ...connected,
      sessionSyncStatus: RemoteSyncStatus.Error,
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Projection,
        pendingSessions: 4,
        failedSessions: 2,
        pendingDeletions: 1,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-10-27T00:00:00Z',
        taskIssues: [{ localSessionId: 'task-1', title: 'Affected task', status: RemoteSyncTaskIssueStatus.Retrying, retryable: true }],
      },
    };
    const { html } = render();
    expect(html).toContain(i18nService.t('remoteOnline'));
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Affected task');
    expect(html).not.toContain(i18nService.t('remoteTaskContentIncomplete'));
    expect(html).not.toContain(i18nService.t('remoteDeletedTasksSyncPending'));
    expect(html).not.toContain(i18nService.t('cloudSyncOneClickSync'));
    expect(html).not.toContain(i18nService.t('dataPrivacyTab'));
  });

  test('shows the current device, public QR banner, identity and its phone-access switches', () => {
    const { html, button } = render();
    expect(html).toContain('Private alias');
    expect(html).toContain(i18nService.t('remoteCurrentDevice'));
    expect(html).toContain(i18nService.t('remoteOnline'));
    expect(html).toContain(i18nService.t('remoteDevicesBannerTitle'));
    expect(html).toContain(i18nService.t('remoteDevicesBannerDownloadDescription'));
    expect(html).toContain(i18nService.t('remoteQrAppDownload'));
    expect(html).toContain('https://c.youdao.com/dict/hardware/lobsterai/m-download.html');
    expect(html).not.toContain(i18nService.t('remoteDevicesBannerBenefits'));
    expect(html).not.toContain(i18nService.t('remoteQrAppDownloadHint'));
    expect(html).toContain(i18nService.t('remoteAllowConnection'));
    expect(html).toContain(i18nService.t('remoteKeepAwake'));
    expect(html).not.toContain('<h2');
    const renameButton = button('remoteRenameDevice');
    expect(renameButton?.disabled).toBe(false);
    expect(renderToStaticMarkup(renameButton?.children as React.ReactElement)).toBe(
      renderToStaticMarkup(React.createElement(ComposeIcon, { className: 'h-4 w-4' })),
    );
  });

  test.each([
    [RemoteInitializationFailure.SecureStorageUnavailable, 'remoteLocalSecureStorageUnavailable'],
    [RemoteInitializationFailure.IdentityUnreadable, 'remoteLocalIdentityUnreadable'],
    [RemoteInitializationFailure.IdentityInvalid, 'remoteLocalIdentityInvalid'],
    [RemoteInitializationFailure.LocalStorageUnavailable, 'remoteLocalStorageUnavailable'],
    [RemoteInitializationFailure.DependencyUnavailable, 'remoteLocalInitializationFailed'],
  ] as const)('keeps the current device visible for %s and only rechecks the existing identity', (initializationFailure, message) => {
    harness.snapshot.state = { ...connected, initializationFailure, error: 'private credential details', errorCode: 47023 };
    const { html, button } = render();
    expect(html).toContain('Private alias');
    expect(html).toContain(i18nService.t('remoteCurrentDevice'));
    expect(html).toContain(i18nService.t(message));
    expect(html).not.toContain(i18nService.t('remoteOnline'));
    expect(html).not.toContain(i18nService.t('remoteUnavailable'));
    expect(html).not.toContain('private credential details');
    expect(html.includes(i18nService.t('remoteLocalIdentityRecoveryHelp'))).toBe(
      initializationFailure === RemoteInitializationFailure.IdentityUnreadable || initializationFailure === RemoteInitializationFailure.IdentityInvalid,
    );
    expect(Boolean(button('remoteResetIdentityAction'))).toBe(
      initializationFailure === RemoteInitializationFailure.IdentityUnreadable || initializationFailure === RemoteInitializationFailure.IdentityInvalid,
    );
    expect(button('remoteRenameDevice')?.disabled).toBe(true);
    expect(button('remoteReconnect')).toBeUndefined();
    expect(button('remoteReregister')).toBeUndefined();
    click(button('remoteLocalRecheck'));
    expect(harness.submit.mock.calls).toEqual([[{ retry: true }]]);
    expect(html).not.toContain(i18nService.t('remoteResumeRequested'));
    harness.snapshot.state = { ...connected };
    const recovered = render();
    expect(recovered.html).toContain(i18nService.t('remoteOnline'));
    expect(recovered.button('remoteLocalRecheck')).toBeUndefined();
    expect(recovered.html).not.toContain(i18nService.t('remoteLocalIdentityRecoveryHelp'));
  });

  test('local failure hides stale connection management and does not use its quota or remove state', () => {
    harness.snapshot.state = { ...connected, initializationFailure: RemoteInitializationFailure.IdentityUnreadable,
      deviceConnectionManagementSupported: true, connectionReason: RemoteConnectionReason.QuotaBlocked };
    harness.management = { ...harness.management, accountEpoch: connected.accountEpoch!, data: {
      supported: true, presenceAvailable: true, observedAt: '2026-10-26T00:00:00Z',
      quota: { maxOnlineDesktops: 5, onlineSlotsUsed: 5, scope: 'account_scope' },
      currentDevice: { deviceId: 'current', name: 'Current', connectionVersion: '1', connectionState: RemoteDeviceConnectionState.Removed,
        admissionState: RemoteDeviceAdmissionState.QuotaBlocked, slotOccupied: false }, connections: [],
    } };
    const { html, button } = render();
    expect(html).toContain(i18nService.t('remoteLocalIdentityUnreadable'));
    expect(html).not.toContain(i18nService.t('remoteWaitingForConnection'));
    expect(html).not.toContain(i18nService.t('remoteConnectionRemoved'));
    expect(button('remoteManageConnections')).toBeUndefined();
    expect(button('remoteReconnect')).toBeUndefined();
  });

  test('local recheck keeps a disabled preference and respects busy, logout and account boundaries', () => {
    harness.snapshot.state = { ...connected, enabled: false, initializationFailure: RemoteInitializationFailure.IdentityUnreadable };
    const recheck = render().button('remoteLocalRecheck');
    click(recheck);
    expect(harness.submit.mock.calls).toEqual([[{ retry: true }]]);
    harness.submit.mockClear();
    harness.snapshot.busy = true;
    const busy = render().button('remoteLocalRecheck');
    expect(busy?.disabled).toBe(true);
    click(busy);
    expect(harness.submit).not.toHaveBeenCalled();
    harness.snapshot = { state: { ...connected, owner: null, initializationFailure: RemoteInitializationFailure.IdentityUnreadable }, busy: false, error: null };
    const signedOut = render();
    expect(signedOut.button('remoteLocalRecheck')).toBeUndefined();
    expect(signedOut.html).not.toContain(i18nService.t('remoteLocalIdentityRecoveryHelp'));
    expect(signedOut.html).not.toContain(i18nService.t('remoteLocalIdentityUnreadable'));
    expect(signedOut.html).not.toContain('Private alias');
    click(recheck);
    expect(harness.submit).not.toHaveBeenCalled();
    harness.snapshot.state = { ...connected, accountEpoch: 'epoch-b', owner: { userId: 'user-b', scopeKey: 'personal' } };
    click(recheck);
    expect(harness.submit).not.toHaveBeenCalled();
  });

  test('shows in-progress admission status without a reconnect button while incremental admission is running', () => {
    harness.snapshot.state = {
      ...connected,
      syncHealth: {
        status: RemoteSyncHealthStatus.Idle,
        admissionDeferred: true,
        admissionStatus: RemoteAdmissionStatus.InProgress,
        admissionProgress: { phase: 'validating', processed: 120, total: 500 },
        pendingSessions: 0,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-11T00:00:00Z',
      },
    };
    const { html, button } = render();
    expect(html).toContain(i18nService.t('remoteOnline'));
    expect(html).toContain('120 / 500');
    expect(html).not.toContain(i18nService.t('remoteHistoryAdmissionDeferred'));
    expect(button('remoteReconnect')).toBeUndefined();
    expect(button('retry')).toBeUndefined();
  });

  test('explains deferred history admission while preserving online status and a reconnect action', () => {
    harness.snapshot.state = { ...connected, sessionSyncStatus: RemoteSyncStatus.Error,
      syncHealth: { status: RemoteSyncHealthStatus.Paused, admissionDeferred: true, failedSessions: 2,
        pendingSessions: 2, oldestPendingAt: null, lastSuccessfulSyncAt: null, observedAt: '2026-09-23T00:00:00Z' } };
    const { html, button } = render();
    expect(html).toContain(i18nService.t('remoteOnline'));
    expect(html).not.toContain(i18nService.t('remoteSyncPaused'));
    expect(html).toContain(i18nService.t('remoteHistoryAdmissionDeferred'));
    expect(html).not.toContain(i18nService.t('remoteUnavailable'));
    expect(html).not.toContain(i18nService.t('remoteSessionSyncFailed'));
    click(button('remoteReconnect'));
    expect(harness.submit.mock.calls).toEqual([[{ retry: true }]]);
    harness.snapshot.state = { ...connected };
    const recovered = render();
    expect(recovered.html).not.toContain(i18nService.t('remoteHistoryAdmissionDeferred'));
    expect(recovered.button('remoteReconnect')).toBeUndefined();
  });

  test('signed-out state hides the old alias and offers login without configuring the device', () => {
    harness.snapshot.state = { ...connected, owner: null };
    const { html, button, onLogin } = render();
    expect(html).toContain('Local host');
    expect(html).not.toContain('Private alias');
    expect(html).not.toContain(i18nService.t('remotePersonalAccount'));
    expect(button('remoteRenameDevice')?.disabled).toBe(true);
    click(button('login'));
    expect(onLogin).toHaveBeenCalledOnce();
    expect(harness.submit).not.toHaveBeenCalled();
  });

  test('respects login policy for signed-out accounts', () => {
    harness.snapshot.state = { ...connected, owner: null };
    const { html, button } = render(false);
    expect(html).toContain(i18nService.t('remoteLoginUnavailable'));
    expect(button('login')).toBeUndefined();
  });

  test('allows local rename while offline and reconnects without changing preferences', () => {
    harness.snapshot.state = { ...connected, connected: false, connectionStatus: RemoteConnectionStatus.Offline,
      error: 'network stack details', connectionReason: RemoteConnectionReason.Reconnecting };
    const { html, button } = render();
    expect(button('remoteRenameDevice')?.disabled).toBe(false);
    expect(html).not.toContain('network stack details');
    click(button('remoteReconnect'));
    expect(harness.submit.mock.calls).toEqual([[{ retry: true }]]);
  });

  test('an unavailable server pauses queued content without displaying active synchronization', () => {
    harness.snapshot.state = { ...connected, connected: false, connectionStatus: RemoteConnectionStatus.Offline,
      connectionReason: RemoteConnectionReason.ServerUnavailable, sessionSyncStatus: RemoteSyncStatus.Pending,
      syncHealth: { status: RemoteSyncHealthStatus.Syncing, reason: RemoteSyncHealthReason.Connection,
        pendingSessions: 1, oldestPendingAt: null, lastSuccessfulSyncAt: null, observedAt: '2026-09-23T03:03:23Z' } };
    const { html, button } = render();
    expect(html).toContain(i18nService.t('remoteUnavailable'));
    expect(html).not.toContain(i18nService.t('remoteSyncPaused'));
    expect(html).not.toContain(i18nService.t('remoteContentSyncing'));
    expect(button('remoteReconnect')).toBeDefined();
    harness.snapshot.state = { ...harness.snapshot.state, connected: true, connectionStatus: RemoteConnectionStatus.Online,
      connectionReason: undefined };
    const recovered = render();
    expect(recovered.html).not.toContain(i18nService.t('remoteContentSyncing'));
    expect(recovered.html).not.toContain('<details');
    expect(recovered.html).not.toContain(i18nService.t('remoteSyncPaused'));
  });

  test.each([
    [{ agentCatalogSyncStatus: RemoteSyncStatus.Error }, 'remoteAgentCatalogSyncFailed'],
    [{ syncHealth: { status: RemoteSyncHealthStatus.Degraded, lanes: { control: RemoteSyncLaneStatus.Backoff }, pendingSessions: 1,
      oldestPendingAt: null, lastSuccessfulSyncAt: null, observedAt: '2026-10-27T00:00:00Z' } }, 'remoteControlSyncFailed'],
  ] as const)('keeps the device online and preserves catalog/control recovery: %j', (failure, message) => {
    harness.snapshot.state = { ...connected, ...failure, connectionReason: RemoteConnectionReason.Connecting };
    const { html, button } = render();
    expect(html).toContain(i18nService.t('remoteOnline'));
    expect(html).toContain(i18nService.t(message));
    expect(html).not.toContain(i18nService.t('remoteUnavailable'));
    expect(button('remoteReconnect')).toBeUndefined();
    click(button('retry'));
    expect(harness.submit.mock.calls).toEqual([[{ retry: true }]]);
  });

  test('disables online synchronization retry while busy and removes it after recovery', () => {
    harness.snapshot = { state: { ...connected, agentCatalogSyncStatus: RemoteSyncStatus.Error }, busy: true, error: null };
    const { button } = render();
    expect(button('retry')?.disabled).toBe(true);
    click(button('retry'));
    expect(harness.submit).not.toHaveBeenCalled();
    harness.snapshot = { state: { ...connected, agentCatalogSyncStatus: RemoteSyncStatus.Synced }, busy: false, error: null };
    const recovered = render();
    expect(recovered.html).not.toContain(i18nService.t('remoteAgentCatalogSyncFailed'));
    expect(recovered.button('retry')).toBeUndefined();
  });

  test('does not offer reconnect when remote access is disabled or currently connecting', () => {
    harness.snapshot.state = { ...connected, connected: false, enabled: false };
    expect(render().button('remoteReconnect')).toBeUndefined();
    harness.snapshot.state = { ...connected, connected: false, connectionStatus: RemoteConnectionStatus.Offline,
      connectionReason: RemoteConnectionReason.Connecting };
    expect(render().button('remoteReconnect')).toBeUndefined();
  });

  test('busy state prevents repeated writes', () => {
    harness.snapshot = { state: { ...connected, connected: false, connectionStatus: RemoteConnectionStatus.Offline }, busy: true, error: null };
    const { button } = render();
    expect(button('remoteRenameDevice')?.disabled).toBe(true);
    expect(button('remoteReconnect')?.disabled).toBe(true);
    click(button('remoteReconnect'));
    expect(harness.submit).not.toHaveBeenCalled();
  });

  test('a button from an old account snapshot cannot submit changes for the new account', () => {
    harness.snapshot.state = { ...connected, connected: false, connectionStatus: RemoteConnectionStatus.Offline };
    const reconnect = render().button('remoteReconnect');
    harness.snapshot.state = { ...connected, accountEpoch: 'epoch-b', owner: { userId: 'user-b', scopeKey: 'personal' } };
    click(reconnect);
    expect(harness.submit).not.toHaveBeenCalled();
  });

  test('expired identity disables rename and requests login instead of reconnect', () => {
    harness.snapshot.state = { ...connected, connected: false, errorCode: 401 };
    const { html, button, onLogin } = render();
    expect(html).toContain(i18nService.t('remoteLoginExpired'));
    expect(button('remoteRenameDevice')?.disabled).toBe(true);
    expect(button('remoteReconnect')).toBeUndefined();
    click(button('login'));
    expect(onLogin).toHaveBeenCalledOnce();
    expect(harness.submit).not.toHaveBeenCalled();
  });

  test('unconfirmed settings refresh before any reconnect attempt', () => {
    harness.snapshot = { state: { ...connected, connected: false, connectionStatus: RemoteConnectionStatus.Offline }, busy: false, error: 'remoteSettingsUnconfirmed' };
    const { html, button } = render();
    expect(html).toContain(i18nService.t('remoteSettingsUnconfirmed'));
    expect(button('remoteRenameDevice')?.disabled).toBe(true);
    click(button('remoteReconnect'));
    expect(harness.refresh).toHaveBeenCalledOnce();
    expect(harness.submit).not.toHaveBeenCalled();
  });

  test('hides self-resolving sync hints but keeps online workspace or lock explanations', () => {
    harness.snapshot.state = { ...connected, nameSyncStatus: RemoteSyncStatus.Pending, settingsSyncStatus: RemoteSyncStatus.Error,
      connectionReason: RemoteConnectionReason.WorkspaceUnavailable, screenLocked: true };
    const { html } = render();
    for (const key of ['remoteWorkspaceUnavailable', 'remoteScreenLocked']) {
      expect(html).toContain(i18nService.t(key));
    }
    for (const key of ['remoteNamePending', 'remoteSavedPending', 'remoteDisabledPending']) {
      expect(html).not.toContain(i18nService.t(key));
    }
  });

  test('still explains a local disable that has not reached the cloud, except when local initialization failed', () => {
    harness.snapshot.state = { ...connected, enabled: false, connected: false, settingsSyncStatus: RemoteSyncStatus.Pending };
    expect(render().html).toContain(i18nService.t('remoteDisabledPending'));

    harness.snapshot.state = {
      ...connected,
      enabled: false,
      connected: false,
      settingsSyncStatus: RemoteSyncStatus.Pending,
      initializationFailure: RemoteInitializationFailure.IdentityUnreadable,
    };
    const broken = render();
    expect(broken.html).toContain(i18nService.t('remoteLocalIdentityUnreadable'));
    expect(broken.html).not.toContain(i18nService.t('remoteDisabledPending'));
  });

  test('a pending reset does not announce the temporary disabled state as a local user choice', async () => {
    harness.snapshot.state = { ...connected, enabled: false, initializationFailure: RemoteInitializationFailure.IdentityUnreadable };
    click(render().button('remoteResetIdentityAction'));
    let finish!: (saved: boolean) => void;
    const pending = new Promise<boolean>(resolve => { finish = resolve; });
    harness.submit.mockReturnValueOnce(pending);
    click(rerender().button('remoteResetIdentityConfirm'));
    harness.snapshot.state = { ...connected, enabled: false, connected: false, settingsSyncStatus: RemoteSyncStatus.Pending };
    expect(rerender().html).not.toContain(i18nService.t('remoteDisabledPending'));
    finish(false);
    await pending;
    expect(harness.refreshSessionRecoveryTokens).not.toHaveBeenCalled();
    expect(rerender().html).toContain(i18nService.t('remoteDisabledPending'));
  });

  test('requires explicit modal confirmation before submitting resetIdentity and refreshes ownership summary on success', async () => {
    harness.snapshot.state = {
      ...connected,
      enabled: false,
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
      connected: false,
      initializationFailure: RemoteInitializationFailure.IdentityUnreadable,
    };
    const initial = render();
    click(initial.button('remoteResetIdentityAction'));
    expect(harness.submit).not.toHaveBeenCalled();

    const modalView = rerender();
    expect(modalView.html).toContain(i18nService.t('remoteResetIdentityModalTitle'));
    expect(modalView.html).toContain(i18nService.t('remoteResetIdentityModalPointPreserve'));
    expect(modalView.html).toContain(i18nService.t('remoteResetIdentityModalPointSync'));
    expect(modalView.html).toContain(i18nService.t('remoteResetIdentityModalPointOldDevice'));

    harness.submit.mockImplementationOnce(async () => {
      harness.snapshot.state = {
        ...connected,
        enabled: true,
        cloudSyncEnabled: true,
        remoteControlEnabled: false,
        initializationFailure: undefined,
        recoveryNewTasksOnly: true,
      };
      return true;
    });
    click(modalView.button('remoteResetIdentityConfirm'));
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.submit).toHaveBeenCalledWith({ resetIdentity: true });
    expect(harness.refreshSummary).toHaveBeenCalledWith({ force: true });
    expect(harness.refreshSessionRecoveryTokens).toHaveBeenCalledWith('open-session');
    const afterReset = rerender();
    expect(afterReset.html).not.toContain(i18nService.t('remoteResetIdentityModalTitle'));
    expect(afterReset.html).toContain(i18nService.t('remoteResetIdentitySuccess'));
  });

  test('does not show a stale retained-slot hint once this computer is online', () => {
    const currentDevice = { deviceId: 'this', name: 'Private alias', connectionVersion: '1', connectionState: RemoteDeviceConnectionState.Allowed,
      admissionState: RemoteDeviceAdmissionState.Reconnecting, slotOccupied: true };
    harness.snapshot.state = { ...connected, remoteControlEnabled: true, deviceConnectionManagementSupported: true };
    harness.management = { accountEpoch: 'epoch-a', data: { supported: true, observedAt: '', presenceAvailable: true,
      quota: { maxOnlineDesktops: 5, onlineSlotsUsed: 1, scope: 'account_scope' }, currentDevice, connections: [] }, loading: false, error: null, operations: {} };
    const online = render().html;
    expect(online).toContain(i18nService.t('remoteOnline'));
    expect(online).not.toContain(i18nService.t('remoteReconnectSlotRetained'));

    harness.snapshot.state = { ...harness.snapshot.state, connected: false, connectionStatus: RemoteConnectionStatus.Offline,
      connectionReason: RemoteConnectionReason.Reconnecting };
    expect(render().html).toContain(i18nService.t('remoteReconnectSlotRetained'));
  });

  test('requires a trusted epoch for rename without repeating help in the page body', () => {
    harness.snapshot.state = { ...connected, accountEpoch: undefined };
    const { html, button } = render();
    expect(button('remoteRenameDevice')?.disabled).toBe(true);
    expect(html).not.toContain(i18nService.t('remoteHowItWorks'));
    expect(html).not.toContain(i18nService.t('remoteSameIdentityHelp'));
  });
  test('quota blocked remains visible with paused-sync explanation and no failure alert', () => {
    harness.snapshot.state = { ...connected, connected: false, deviceConnectionManagementSupported: true,
      connectionReason: RemoteConnectionReason.QuotaBlocked, errorCode: 47022 };
    const { html, button } = render();
    expect(html).toContain('Private alias');
    expect(html).toContain(i18nService.t('remoteWaitingForConnection'));
    expect(html).toContain(i18nService.t('remoteLocalTasksUnaffected'));
    expect(html).not.toContain(i18nService.t('remoteConnectionFailed'));
    click(button('remoteReconnect'));
    expect(harness.submit).toHaveBeenCalledWith({ retry: true });
  });

  test('removed device resumes explicitly rather than retrying the old connection', () => {
    harness.snapshot.state = { ...connected, connected: false, deviceConnectionManagementSupported: true, connectionReason: RemoteConnectionReason.Removed };
    const current = { deviceId: 'this', name: 'Private alias', connectionVersion: '2', connectionState: RemoteDeviceConnectionState.Removed, admissionState: RemoteDeviceAdmissionState.Removed, slotOccupied: false };
    harness.management = { accountEpoch: 'epoch-a', data: { supported: true, observedAt: '', presenceAvailable: true,
      quota: { maxOnlineDesktops: 5, onlineSlotsUsed: 0, scope: 'account_scope' }, currentDevice: current, connections: [] }, loading: false, error: null, operations: {} };
    const { html, button } = render();
    expect(html).toContain(i18nService.t('remoteConnectionRemoved'));
    click(button('remoteReconnect'));
    expect(harness.resume).toHaveBeenCalledWith(current, 'epoch-a');
    expect(harness.submit).not.toHaveBeenCalled();
  });

  test('enabling remote access from device settings shows upfront cloud-sync hint and prepares inline confirmation when cloud sync is off, and submits directly when cloud sync is on', () => {
    harness.snapshot.state = {
      ...connected,
      enabled: false,
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
      connected: false,
    };
    const offView = render();
    expect(offView.html).not.toContain(i18nService.t('remoteRequiresCloudSyncTitle'));
    expect(offView.html).toContain(i18nService.t('remoteAllowCloudSyncHint'));
    expect(offView.html).not.toContain(i18nService.t('dataPrivacyTab'));
    expect(offView.button('remoteAllowConnection')?.['aria-checked']).toBe(false);
    click(offView.button('remoteAllowConnection'));
    expect(harness.prepareEnableRemoteWithCloudSync).toHaveBeenCalledOnce();
    expect(harness.prepareEnableRemoteWithCloudSync.mock.calls[0]?.[0]?.isStillValid?.()).toBe(true);
    expect(harness.submit).not.toHaveBeenCalled();

    harness.prepareEnableRemoteWithCloudSync.mockClear();
    harness.snapshot.state = {
      ...connected,
      enabled: true,
      cloudSyncEnabled: true,
      remoteControlEnabled: false,
      connected: true,
    };
    const cloudOnly = render();
    expect(cloudOnly.html).toContain(i18nService.t('remoteDisabled'));
    expect(cloudOnly.html).toContain(i18nService.t('remoteAllowDescription'));
    click(cloudOnly.button('remoteAllowConnection'));
    expect(harness.submit).toHaveBeenCalledWith({ remoteControlEnabled: true });
    expect(harness.prepareEnableRemoteWithCloudSync).not.toHaveBeenCalled();
  });

  test('phone access and keep awake can be switched off from device settings without showing a cloud-sync toast', async () => {
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    harness.snapshot.state = { ...connected, cloudSyncEnabled: true, remoteControlEnabled: true };
    harness.submit.mockImplementationOnce(async () => {
      harness.snapshot.state = { ...connected, cloudSyncEnabled: true, remoteControlEnabled: false };
      return true;
    });
    const view = render();
    expect(view.button('remoteAllowConnection')?.['aria-checked']).toBe(true);
    click(view.button('remoteAllowConnection'));
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.submit).toHaveBeenLastCalledWith({ remoteControlEnabled: false });
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(view.button('remoteKeepAwake')?.['aria-checked']).toBe(true);
    click(view.button('remoteKeepAwake'));
    expect(harness.submit).toHaveBeenLastCalledWith({ keepAwakeEnabled: false });
  });

  test('switches stay disabled while sign-in is required', () => {
    harness.snapshot.state = { ...connected, connected: false, errorCode: 401 };
    const { button } = render();
    expect(button('remoteAllowConnection')?.disabled).toBe(true);
    expect(button('remoteKeepAwake')?.disabled).toBe(true);
  });

});


test.each([true, false])('offers prominent registration recovery for retired devices (enabled=%s), hides stale connection management, and never resumes', enabled => {
  harness.snapshot.state = { ...connected, enabled, connected: false, deviceConnectionManagementSupported: true, errorCode: REMOTE_DEVICE_RETIRED_CODE, connectionReason: RemoteConnectionReason.Removed };
  harness.management = {
    accountEpoch: connected.accountEpoch!,
    data: null,
    loading: false,
    error: 'remoteConnectionsUnavailable',
    operations: {},
  };
  const { html, button } = render();
  expect(html).toContain(i18nService.t('remoteDeviceRetired'));
  expect(html).toContain(i18nService.t('remoteReregisterTitle'));
  expect(html).toContain(i18nService.t('remoteReregisterHelp'));
  expect(html).not.toContain(i18nService.t('remoteConnectionsUnavailable'));
  expect(button('remoteRefreshConnections')).toBeUndefined();
  expect(button('remoteReconnect')).toBeUndefined();
  expect(button('remoteRenameDevice')?.disabled).toBe(true);
  const reregister = button('remoteReregister');
  expect(reregister?.className).toContain('bg-action');
  click(reregister);
  expect(harness.submit.mock.calls).toEqual([[{ reregister: true }]]);
  expect(harness.resume).not.toHaveBeenCalled();
});

test('disables registration recovery while a settings operation is pending', () => {
  harness.snapshot.state = { ...connected, connected: false, errorCode: REMOTE_DEVICE_RETIRED_CODE };
  harness.snapshot.busy = true;
  expect(render().button('remoteReregister')?.disabled).toBe(true);
});
