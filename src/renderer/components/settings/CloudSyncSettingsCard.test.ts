import { OwnershipBatchScope } from '@shared/ownership/constants';
import type { LegacyOwnershipSummary } from '@shared/ownership/types';
import {
  REMOTE_DEVICE_RETIRED_CODE,
  RemoteAdmissionStatus,
  RemoteConnectionReason,
  RemoteConnectionStatus,
  RemoteInitializationFailure,
  type RemoteSettingsState,
  type RemoteSyncFileIssue,
  RemoteSyncFileIssueKind,
  RemoteSyncFileIssueReason,
  RemoteSyncFileIssueStatus,
  RemoteSyncHealthReason,
  RemoteSyncHealthStatus,
  RemoteSyncLaneStatus,
  RemoteSyncStatus,
  RemoteSyncTaskIssueStatus,
} from '@shared/remote/constants';
import { RemoteSyncRecoveryReason, RemoteSyncRecoveryState } from '@shared/remote/recovery';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  remoteSnapshot: {
    state: null as RemoteSettingsState | null,
    busy: false,
    error: null as string | null,
  },
  summarySnapshot: {
    summary: null as LegacyOwnershipSummary | null,
    loading: false,
  },
  submit: vi.fn(async () => true),
  refresh: vi.fn(async () => undefined),
  refreshSummary: vi.fn(async () => null),
  openBatch: vi.fn(async () => undefined),
  requestEnableCloudSync: vi.fn(async () => true),
  buttons: [] as React.ButtonHTMLAttributes<HTMLButtonElement>[],
  states: [] as unknown[],
  stateIndex: 0,
}));

vi.mock('react', async importOriginal => {
  const original = await importOriginal<typeof import('react')>();
  return {
    ...original,
    useState: (initial: unknown) => {
      const index = harness.stateIndex++;
      if (!(index in harness.states)) harness.states[index] = initial;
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

vi.mock('../../services/remoteSettings', () => ({
  remoteSettingsService: {
    subscribe: () => () => undefined,
    getSnapshot: () => harness.remoteSnapshot,
    submit: harness.submit,
    refresh: harness.refresh,
  },
}));

vi.mock('../../services/ownershipBatch', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/ownershipBatch')>();
  return {
    ...actual,
    LegacyBatchModalMode: {
      EnableCloudSync: 'enable_cloud_sync',
      AutoPrompt: 'auto_prompt',
      Manual: 'manual',
    },
    ownershipBatchService: {
      subscribeSummary: () => () => undefined,
      getSummarySnapshot: () => harness.summarySnapshot,
      refreshSummary: harness.refreshSummary,
      openBatch: harness.openBatch,
      requestEnableCloudSync: harness.requestEnableCloudSync,
    },
  };
});

vi.mock('../common/Modal', () => ({
  default: ({ isOpen, children }: { isOpen?: boolean; children: React.ReactNode }) => (isOpen ? children : null),
}));

vi.mock('react/jsx-dev-runtime', async importOriginal => {
  const original = await importOriginal<typeof import('react/jsx-dev-runtime')>();
  const jsxDEV: typeof original.jsxDEV = (...args) => {
    const element = original.jsxDEV(...args);
    if (element.type === 'button') {
      harness.buttons.push(element.props as React.ButtonHTMLAttributes<HTMLButtonElement>);
    }
    return element;
  };
  return { ...original, jsxDEV };
});

import { i18nService } from '../../services/i18n';
import CloudSyncSettingsCard, {
  hasCloudSyncAttention,
  resolveCloudSyncCardStatus,
  stabilizeTransientSyncStatus,
  SyncNoticeAction,
  SyncNoticeTone,
} from './CloudSyncSettingsCard';
import { SettingsStatusTone } from './SettingsLayout';

const baseOwner = { userId: 'u-1', scopeKey: 'personal' };

const connectedState = (overrides: Partial<RemoteSettingsState> = {}): RemoteSettingsState => ({
  accountEpoch: 'epoch-1',
  owner: baseOwner,
  enabled: true,
  cloudSyncEnabled: true,
  remoteControlEnabled: false,
  connected: true,
  connectionStatus: RemoteConnectionStatus.Online,
  name: 'MacBook',
  hostName: 'MacBook',
  workspaces: [],
  accessRequests: [],
  ...overrides,
});

const legacySummary = (overrides: Partial<LegacyOwnershipSummary> = {}): LegacyOwnershipSummary => ({
  account: { label: '185****9128', scopeLabel: '个人空间', partition: 'part-1' },
  accountGeneration: 'gen-1',
  isEnterpriseScope: false,
  unassociatedSessionCount: 2390,
  recent30DaysSessionCount: 120,
  unassociatedAgentCount: 14,
  decision: null,
  shouldPrompt: false,
  ...overrides,
});

const makeFileIssue = (overrides: Partial<RemoteSyncFileIssue> = {}): RemoteSyncFileIssue => ({
  id: 'artifact:s1:a1',
  kind: RemoteSyncFileIssueKind.Artifact,
  localSessionId: 's1',
  sessionTitle: 'Quarterly report',
  fileName: 'archive.bin',
  status: RemoteSyncFileIssueStatus.Isolated,
  reason: RemoteSyncFileIssueReason.TooLarge,
  nextRetryAt: null,
  retryable: false,
  ...overrides,
});

const text = (value: React.ReactNode): string => React.Children.toArray(value)
  .map(item => (typeof item === 'string'
    ? item
    : React.isValidElement<{ children?: React.ReactNode }>(item)
      ? text(item.props.children)
      : ''))
  .join('');

const renderCard = (onLogin = vi.fn(), loginAllowed = true, onOpenDeviceManagement?: () => void) => {
  harness.buttons.length = 0;
  harness.stateIndex = 0;
  return renderToStaticMarkup(React.createElement(CloudSyncSettingsCard, { onLogin, loginAllowed, onOpenDeviceManagement }));
};

const findButton = (label: string) => harness.buttons.find(item => text(item.children) === label);

beforeEach(() => {
  vi.clearAllMocks();
  harness.states = [];
  harness.stateIndex = 0;
  harness.remoteSnapshot = { state: connectedState(), busy: false, error: null };
  harness.summarySnapshot = { summary: legacySummary(), loading: false };
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('resolveCloudSyncCardStatus', () => {
  test('keeps header active and stays silent for background catalog/control retries', () => {
    const catalogRetry = resolveCloudSyncCardStatus(
      connectedState({ agentCatalogSyncStatus: RemoteSyncStatus.Error }),
      null,
    );
    expect(catalogRetry).toEqual({
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: i18nService.t('cloudSyncBadgeOn'),
      syncNotice: null,
    });

    const controlRetry = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Degraded,
          lanes: { control: RemoteSyncLaneStatus.Backoff },
          pendingSessions: 0,
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(controlRetry).toEqual({
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: i18nService.t('cloudSyncBadgeOn'),
      syncNotice: null,
    });
  });

  test('shows clean syncing badge without raw count and puts queued count in bottom notice', () => {
    const status = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Syncing,
          pendingSessions: 1240,
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(status.badgeTone).toBe(SettingsStatusTone.Progress);
    expect(status.badgeLabel).toBe(i18nService.t('remoteContentSyncing'));
    expect(status.badgeLabel).not.toContain('1,240');
    expect(status.syncNotice).toEqual({
      tone: SyncNoticeTone.Progress,
      message: i18nService.t('cloudSyncQueueSyncingCount').replace('{pending}', '1,240'),
    });
  });

  test('suppresses deletion-only pending counts so silent deletion sync does not spin forever', () => {
    const deletionOnly = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Syncing,
          pendingSessions: 2,
          pendingDeletions: 2,
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(deletionOnly).toEqual({
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: i18nService.t('cloudSyncBadgeOn'),
      syncNotice: null,
    });

    const realSessionsAboveDeletions = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Syncing,
          pendingSessions: 5,
          pendingDeletions: 2,
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(realSessionsAboveDeletions.badgeTone).toBe(SettingsStatusTone.Progress);
    expect(realSessionsAboveDeletions.syncNotice).toEqual({
      tone: SyncNoticeTone.Progress,
      message: i18nService.t('cloudSyncQueueSyncingCount').replace('{pending}', '5'),
    });
  });

  test('shows device verification instead of a blocking login notice after an ambiguous disconnect', () => {
    const status = resolveCloudSyncCardStatus(connectedState({
      connected: false, connectionStatus: RemoteConnectionStatus.Offline, errorCode: 4403,
      connectionReason: RemoteConnectionReason.VerifyingDevice,
    }), null, { settling: false });
    expect(status).toEqual({
      badgeTone: SettingsStatusTone.Progress, badgeLabel: i18nService.t('remoteVerifyingDevice'), syncNotice: null,
    });
  });

  test('keeps transient server-unavailable quiet in the badge without a red notice, while still surfacing blocking failures', () => {
    const settling = resolveCloudSyncCardStatus(
      connectedState({
        connected: false,
        connectionStatus: RemoteConnectionStatus.Offline,
        connectionReason: RemoteConnectionReason.ServerUnavailable,
      }),
      null,
      { settling: true },
    );
    expect(settling).toEqual({
      badgeTone: SettingsStatusTone.Progress,
      badgeLabel: i18nService.t('remoteReconnecting'),
      syncNotice: null,
    });

    const settledUnavailable = resolveCloudSyncCardStatus(
      connectedState({
        connected: false,
        connectionStatus: RemoteConnectionStatus.Offline,
        connectionReason: RemoteConnectionReason.ServerUnavailable,
      }),
      null,
      { settling: false },
    );
    expect(settledUnavailable).toEqual({
      badgeTone: SettingsStatusTone.Warning,
      badgeLabel: i18nService.t('remoteSyncPaused'),
      syncNotice: null,
    });

    const credentialInvalid = resolveCloudSyncCardStatus(
      connectedState({
        connected: false,
        connectionStatus: RemoteConnectionStatus.Offline,
        errorCode: 47013,
      }),
      null,
      { settling: true },
    );
    expect(credentialInvalid).toEqual({
      badgeTone: SettingsStatusTone.Warning,
      badgeLabel: i18nService.t('remoteSyncPaused'),
      syncNotice: {
        tone: SyncNoticeTone.Danger,
        message: i18nService.t('remoteCredentialInvalid'),
        action: SyncNoticeAction.Reconnect,
      },
    });
  });

  test('stays silent for per-task sync failures, conflicts, and unconfirmed stats while keeping header active', () => {
    const withTaskFailures = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Degraded,
          failedSessions: 39,
          pendingSessions: 39,
          taskIssues: [
            {
              localSessionId: 'session-1',
              title: 'Quarterly report',
              status: RemoteSyncTaskIssueStatus.Isolated,
              retryable: true,
            },
            {
              localSessionId: 'session-2',
              title: 'Conflicted task',
              status: RemoteSyncTaskIssueStatus.Isolated,
              retryable: false,
              recovery: {
                state: RemoteSyncRecoveryState.Blocked,
                reason: RemoteSyncRecoveryReason.Conflict,
              },
            },
          ],
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(withTaskFailures).toEqual({
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: i18nService.t('cloudSyncBadgeOn'),
      syncNotice: null,
    });

    const unavailable = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Degraded,
          statisticsUnavailable: true,
          pendingSessions: null,
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(unavailable).toEqual({
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: i18nService.t('cloudSyncBadgeOn'),
      syncNotice: null,
    });

    const liveBackoffOnly = resolveCloudSyncCardStatus(
      connectedState({
        sessionSyncStatus: RemoteSyncStatus.Error,
        syncHealth: {
          status: RemoteSyncHealthStatus.Degraded,
          pendingSessions: 0,
          lanes: { live: RemoteSyncLaneStatus.Backoff },
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(liveBackoffOnly.syncNotice).toBeNull();
  });

  test('hides per-file failure details and only surfaces account-level file quota exceeded', () => {
    const syncingFiles = resolveCloudSyncCardStatus(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Syncing,
        pendingSessions: 0,
        pendingFiles: 2,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null);
    expect(syncingFiles.badgeTone).toBe(SettingsStatusTone.Progress);
    expect(syncingFiles.syncNotice).toEqual({
      tone: SyncNoticeTone.Progress,
      message: i18nService.t('cloudSyncQueueSyncingFilesCount').replace('{pending}', '2'),
    });

    const desktopOnlyFiles = resolveCloudSyncCardStatus(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Files,
        pendingSessions: 0,
        pendingFiles: 0,
        failedFiles: 2,
        fileIssues: [
          makeFileIssue({ reason: RemoteSyncFileIssueReason.TooLarge }),
          makeFileIssue({ id: 'input:s2:m1:0', reason: RemoteSyncFileIssueReason.TypeNotAllowed }),
        ],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null);
    expect(desktopOnlyFiles).toEqual({
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: i18nService.t('cloudSyncBadgeOn'),
      syncNotice: null,
    });

    const quotaExceeded = resolveCloudSyncCardStatus(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Files,
        pendingSessions: 0,
        pendingFiles: 0,
        failedFiles: 1,
        fileIssues: [
          makeFileIssue({
            status: RemoteSyncFileIssueStatus.Waiting,
            reason: RemoteSyncFileIssueReason.QuotaExceeded,
          }),
        ],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null);
    expect(quotaExceeded).toEqual({
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: i18nService.t('cloudSyncBadgeOn'),
      syncNotice: {
        tone: SyncNoticeTone.Amber,
        message: i18nService.t('cloudSyncFileReasonQuotaExceeded'),
      },
    });
  });

  test('shows paused notice when device connection was removed', () => {
    const removed = resolveCloudSyncCardStatus(
      connectedState({
        connected: false,
        connectionStatus: RemoteConnectionStatus.Offline,
        connectionReason: RemoteConnectionReason.Removed,
      }),
      null,
    );
    expect(removed).toEqual({
      badgeTone: SettingsStatusTone.Warning,
      badgeLabel: i18nService.t('remoteSyncPaused'),
      syncNotice: {
        tone: SyncNoticeTone.Amber,
        message: i18nService.t('remoteRemovedCompactHelp'),
      },
    });
  });
});

describe('CloudSyncSettingsCard', () => {
  test('includes generated files under a single account sync switch', () => {
    const html = renderCard();
    expect(html.match(/role="switch"/g)).toHaveLength(1);
    expect(html).toContain(i18nService.t('cloudSyncToggleTitle'));
    expect(html).toContain(i18nService.t('cloudSyncToggleDesc'));
  });

  test('shows active badge, account context, and single legacy sync button when cloud sync is on', () => {
    const html = renderCard();
    expect(html).toContain(i18nService.t('cloudSyncBadgeOn'));
    expect(html).toContain('185****9128 · 个人空间');
    expect(html).toContain(i18nService.t('cloudSyncLegacyRowTitle'));
    expect(html).toContain('2,390');
    expect(html).toContain('14');
    expect(html).toContain(i18nService.t('cloudSyncLegacyRowAction'));
    expect(html).not.toContain(i18nService.t('cloudSyncSelectSync'));
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('role="status"');

    const syncBtn = findButton(i18nService.t('cloudSyncLegacyRowAction'));
    expect(syncBtn).toBeDefined();
    syncBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.openBatch).toHaveBeenCalledWith({
      mode: 'manual',
      scope: OwnershipBatchScope.Recent7Days,
      customizing: false,
    });
  });

  test('hides legacy history row when cloud sync is turned off', () => {
    harness.remoteSnapshot.state = connectedState({
      enabled: false,
      cloudSyncEnabled: false,
      connected: false,
    });
    const html = renderCard();
    expect(html).toContain(i18nService.t('cloudSyncBadgeOff'));
    expect(html).not.toContain(i18nService.t('cloudSyncLegacyRowTitle'));
    expect(html).not.toContain(i18nService.t('cloudSyncLegacyRowAction'));
  });

  test('shows sign-in CTA instead of disabled toggle when signed out', () => {
    const onLogin = vi.fn();
    harness.remoteSnapshot.state = connectedState({
      owner: null,
      enabled: false,
      cloudSyncEnabled: false,
      connected: false,
    });
    harness.summarySnapshot.summary = null;
    const html = renderCard(onLogin, true);
    expect(html).toContain(i18nService.t('cloudSyncBadgeSignedOut'));
    expect(html).toContain(i18nService.t('cloudSyncSignedOutDesc'));
    expect(html).not.toContain(i18nService.t('cloudSyncLegacyRowTitle'));

    const signInBtn = findButton(i18nService.t('cloudSyncSignInToEnable'));
    expect(signInBtn).toBeDefined();
    signInBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(onLogin).toHaveBeenCalledOnce();
  });

  test('never renders task failure lists, file failure lists, deletion pending notices, or open-diagnostics buttons', () => {
    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        failedSessions: 39,
        pendingSessions: 39,
        pendingDeletions: 2,
        failedFiles: 2,
        taskIssues: [
          {
            localSessionId: 'session-1',
            title: 'Weekly summary',
            status: RemoteSyncTaskIssueStatus.Isolated,
            retryable: true,
          },
          {
            localSessionId: 'session-2',
            title: 'Conflicted task',
            status: RemoteSyncTaskIssueStatus.Isolated,
            retryable: false,
            recovery: {
              state: RemoteSyncRecoveryState.Blocked,
              reason: RemoteSyncRecoveryReason.Conflict,
            },
          },
        ],
        fileIssues: [makeFileIssue({ fileName: 'archive.bin' })],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });
    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 0,
      unassociatedAgentCount: 0,
    });

    const html = renderCard();
    expect(html).toContain(i18nService.t('cloudSyncBadgeOn'));
    expect(html).not.toContain('Weekly summary');
    expect(html).not.toContain('Conflicted task');
    expect(html).not.toContain('archive.bin');
    expect(html).not.toContain(i18nService.t('cloudSyncQueueUnfinishedCount').replace('{count}', '39'));
    expect(html).not.toContain(i18nService.t('cloudSyncTaskStatusConflict'));
    expect(html).not.toContain(i18nService.t('remoteDeletedTasksSyncPending'));
    expect(html).not.toContain(i18nService.t('remoteOpenDiagnostics'));
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('role="status"');
  });

  test('renders blocking device error with retry button and submits reconnect retry', () => {
    harness.remoteSnapshot.state = connectedState({
      connected: false,
      connectionStatus: RemoteConnectionStatus.Offline,
      errorCode: 47013,
    });
    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 0,
      unassociatedAgentCount: 0,
    });

    const html = renderCard();
    expect(html).toContain(i18nService.t('remoteSyncPaused'));
    expect(html).toContain('role="alert"');
    expect(html).toContain(i18nService.t('remoteCredentialInvalid'));

    const retryBtn = findButton(i18nService.t('retry'));
    expect(retryBtn).toBeDefined();
    retryBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.submit).toHaveBeenCalledWith({ retry: true });
  });

  test('distinguishes first upload from queueing without treating unverified tasks as complete', () => {
    harness.remoteSnapshot.state = connectedState({ syncHealth: {
      status: RemoteSyncHealthStatus.Syncing, pendingSessions: 2, oldestPendingAt: null, lastSuccessfulSyncAt: null,
      observedAt: '2026-12-01T10:00:00.000Z',
      batchProgress: { batchOperationId: 'receipt', total: 60, firstConfirmed: 48, firstPending: 2, failed: 1 },
    } });
    const html = renderCard();
    expect(html).toContain(i18nService.t('cloudSyncBatchSnapshotProgress').replace('{total}', '60')
      .replace('{confirmed}', '48').replace('{pending}', '2').replace('{unknown}', '10'));
    expect(html).toContain(i18nService.t('cloudSyncBatchSnapshotIssues').replace('{count}', '1'));
  });

  test('renders local state error with retry button and triggers refresh', () => {
    harness.remoteSnapshot.error = 'remoteSettingsUnconfirmed';
    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 0,
      unassociatedAgentCount: 0,
    });

    const html = renderCard();
    expect(html).toContain('role="alert"');
    expect(html).toContain(i18nService.t('remoteSettingsUnconfirmed'));

    const retryBtn = findButton(i18nService.t('retry'));
    expect(retryBtn).toBeDefined();
    retryBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.refresh).toHaveBeenCalledOnce();
  });

  test('stabilizeTransientSyncStatus preserves active progress during same-account snapshot refresh only', () => {
    const syncingState = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Syncing,
        pendingSessions: 3,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });
    const initial = stabilizeTransientSyncStatus(null, resolveCloudSyncCardStatus(syncingState, null), syncingState, null);
    expect(initial?.status.syncNotice?.tone).toBe(SyncNoticeTone.Progress);

    const refreshingState = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.StorageDependency,
        statisticsUnavailable: true,
        pendingSessions: null,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:01.000Z',
      },
    });
    const stabilized = stabilizeTransientSyncStatus(initial, resolveCloudSyncCardStatus(refreshingState, null), refreshingState, null);
    expect(stabilized?.status).toEqual(initial?.status);

    // The first online snapshot can still be waiting for statistics after a successful hello.
    for (const connectionReason of [RemoteConnectionReason.VerifyingDevice, RemoteConnectionReason.Reconnecting]) {
      const offline = connectedState({ connected: false, connectionReason });
      const pending = stabilizeTransientSyncStatus(initial, resolveCloudSyncCardStatus(offline, null), offline, null);
      const online = resolveCloudSyncCardStatus(refreshingState, null);
      expect(stabilizeTransientSyncStatus(pending, online, refreshingState, null)?.status).toEqual(online);
    }

    // Settled idle or account epoch change immediately replaces previous progress.
    const idleState = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Idle,
        pendingSessions: 0,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:02.000Z',
      },
    });
    expect(stabilizeTransientSyncStatus(initial, resolveCloudSyncCardStatus(idleState, null), idleState, null)?.status.syncNotice).toBeNull();
    const otherAccount = connectedState({ accountEpoch: 'epoch-2', syncHealth: refreshingState.syncHealth });
    expect(stabilizeTransientSyncStatus(initial, resolveCloudSyncCardStatus(otherAccount, null), otherAccount, null)?.status.syncNotice).toBeNull();
  });

  test('displays syncable counts and hides the legacy sync row cleanly when only ineligible legacy records remain', () => {
    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 2457,
      unassociatedAgentCount: 14,
      syncableSessionCount: 2422,
      syncableAgentCount: 8,
      ineligibleSessionCount: 35,
      ineligibleAgentCount: 6,
    });
    const htmlWithSyncable = renderCard();
    expect(htmlWithSyncable).toContain('2,422');
    expect(htmlWithSyncable).toContain('8');
    expect(htmlWithSyncable).not.toContain('2,457');
    expect(htmlWithSyncable).toContain(i18nService.t('cloudSyncLegacyRowAction'));

    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 35,
      unassociatedAgentCount: 6,
      syncableSessionCount: 0,
      syncableAgentCount: 0,
      ineligibleSessionCount: 35,
      ineligibleAgentCount: 6,
    });
    const htmlIneligibleOnly = renderCard();
    expect(htmlIneligibleOnly).not.toContain(i18nService.t('cloudSyncLegacyRowAction'));
    expect(htmlIneligibleOnly).not.toContain(i18nService.t('cloudSyncLegacyLocalOnlyNote').replace('{count}', '41'));
  });

  test('explains tasks and custom Agents created while Cloud Sync was off in the legacy row hint', () => {
    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 15,
      syncableSessionCount: 15,
      unassociatedAgentCount: 2,
      syncableAgentCount: 2,
      localOnlyOwnedSessionCount: 9,
      localOnlyOwnedAgentCount: 0,
    });
    const htmlSessionsOnly = renderCard();
    expect(htmlSessionsOnly).toContain(
      i18nService.t('cloudSyncLegacyRowHintWithLocalOnlySessions').replace('{sessions}', '9'),
    );

    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 15,
      syncableSessionCount: 15,
      unassociatedAgentCount: 2,
      syncableAgentCount: 2,
      localOnlyOwnedSessionCount: 9,
      localOnlyOwnedAgentCount: 1,
    });
    const htmlBoth = renderCard();
    expect(htmlBoth).toContain(
      i18nService.t('cloudSyncLegacyRowHintWithLocalOnlyBoth')
        .replace('{sessions}', '9')
        .replace('{agents}', '1'),
    );
  });
});

describe('hasCloudSyncAttention', () => {
  test('returns false when signed out, disabled, healthy, or normally syncing in background', () => {
    expect(hasCloudSyncAttention(null, null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({ owner: null, enabled: false, cloudSyncEnabled: false }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({ enabled: false, cloudSyncEnabled: false }), 'remoteSaveFailed')).toBe(false);
    expect(hasCloudSyncAttention(connectedState(), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Syncing,
        pendingSessions: 120,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(false);
  });

  test('returns false for background task/file/deletion issues and transient network or sub-channel retries', () => {
    expect(hasCloudSyncAttention(connectedState({
      connected: false,
      connectionStatus: RemoteConnectionStatus.Offline,
      connectionReason: RemoteConnectionReason.ServerUnavailable,
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      connected: false,
      connectionStatus: RemoteConnectionStatus.Offline,
      connectionReason: RemoteConnectionReason.LocalRecovery,
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      connected: false,
      connectionStatus: RemoteConnectionStatus.Offline,
      connectionReason: RemoteConnectionReason.Reconnecting,
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      connected: false,
      connectionStatus: RemoteConnectionStatus.Offline,
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({ agentCatalogSyncStatus: RemoteSyncStatus.Error }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        lanes: { control: RemoteSyncLaneStatus.Backoff, live: RemoteSyncLaneStatus.Backoff },
        pendingSessions: 0,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        failedSessions: 39,
        pendingSessions: 39,
        taskIssues: [
          {
            localSessionId: 'session-1',
            title: 'Conflicted task',
            status: RemoteSyncTaskIssueStatus.Isolated,
            retryable: false,
          },
        ],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Idle,
        pendingSessions: 0,
        pendingDeletions: 2,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Files,
        pendingSessions: 0,
        failedFiles: 3,
        fileIssues: [makeFileIssue()],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(false);
  });

  test('returns true only for account/device/service-level blockers requiring user action', () => {
    expect(hasCloudSyncAttention(connectedState(), 'remoteSettingsUnconfirmed')).toBe(true);
    expect(hasCloudSyncAttention(connectedState({ errorCode: 401 }), null)).toBe(true);
    expect(hasCloudSyncAttention(connectedState({
      initializationFailure: RemoteInitializationFailure.SecureStorageUnavailable,
    }), null)).toBe(true);
    expect(hasCloudSyncAttention(connectedState({ errorCode: 47013 }), null)).toBe(true);
    expect(hasCloudSyncAttention(connectedState({ errorCode: REMOTE_DEVICE_RETIRED_CODE }), null)).toBe(true);
    expect(hasCloudSyncAttention(connectedState({
      connectionReason: RemoteConnectionReason.ServerUpgradeRequired,
    }), null)).toBe(true);
    expect(hasCloudSyncAttention(connectedState({
      connectionReason: RemoteConnectionReason.Removed,
    }), null)).toBe(true);
  });

  test('renders progress notice during incremental admission and amber paused notice when paused', () => {
    const inProgress = resolveCloudSyncCardStatus(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Idle,
        admissionDeferred: true,
        admissionStatus: RemoteAdmissionStatus.InProgress,
        admissionProgress: { phase: 'validating', processed: 40, total: 200 },
        pendingSessions: 0,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-11T00:00:00.000Z',
      },
    }), null);
    expect(inProgress.syncNotice?.tone).toBe(SyncNoticeTone.Progress);
    expect(inProgress.syncNotice?.message).toContain('40');
    expect(inProgress.syncNotice?.action).toBeUndefined();

    const paused = resolveCloudSyncCardStatus(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Paused,
        admissionDeferred: true,
        admissionStatus: RemoteAdmissionStatus.Paused,
        pendingSessions: 0,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-11T00:00:00.000Z',
      },
    }), null);
    expect(paused.syncNotice?.tone).toBe(SyncNoticeTone.Amber);
    expect(paused.syncNotice?.message).toBe(i18nService.t('remoteHistoryAdmissionDeferred'));
    expect(paused.syncNotice?.action).toBe(SyncNoticeAction.Reconnect);
  });

  test('surfaces initialization failure instead of generic save error when cloud sync is off and routes to Device Management', () => {
    const broken = connectedState({
      enabled: false,
      cloudSyncEnabled: false,
      connected: false,
      initializationFailure: RemoteInitializationFailure.IdentityUnreadable,
    });
    const statusWithNav = resolveCloudSyncCardStatus(broken, 'remoteSaveFailed', { canOpenDeviceManagement: true });
    expect(statusWithNav.syncNotice).toEqual({
      tone: SyncNoticeTone.Danger,
      message: i18nService.t('remoteLocalIdentityUnreadable'),
      action: SyncNoticeAction.ManageDevices,
    });
    const statusWithoutNav = resolveCloudSyncCardStatus(broken, null, { canOpenDeviceManagement: false });
    expect(statusWithoutNav.syncNotice?.action).toBe(SyncNoticeAction.Reconnect);

    harness.remoteSnapshot.state = broken;
    harness.remoteSnapshot.error = 'remoteSaveFailed';
    const onOpenDeviceManagement = vi.fn();
    const html = renderCard(vi.fn(), true, onOpenDeviceManagement);
    expect(html).toContain(i18nService.t('remoteLocalIdentityUnreadable'));
    expect(html).not.toContain(i18nService.t('remoteSaveFailed'));
    const manageBtn = findButton(i18nService.t('cloudSyncGoToDeviceManagement'));
    expect(manageBtn).toBeDefined();
    manageBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(onOpenDeviceManagement).toHaveBeenCalledOnce();
    expect(harness.refresh).not.toHaveBeenCalled();
  });
});
