import { OwnershipBatchScope, OwnershipTargetKind } from '@shared/ownership/constants';
import type { LegacyOwnershipSummary } from '@shared/ownership/types';
import {
  RemoteConnectionReason,
  RemoteConnectionStatus,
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
  retryTasks: vi.fn(async (_ids: string[]) => ({ scheduled: 0, failed: 0 })),
  refresh: vi.fn(async () => undefined),
  refreshSummary: vi.fn(async () => null),
  openBatch: vi.fn(async () => undefined),
  openOwnership: vi.fn(async () => undefined),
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
    retryTasks: harness.retryTasks,
    refresh: harness.refresh,
  },
}));

vi.mock('../../services/ownership', () => ({
  ownershipService: {
    open: harness.openOwnership,
  },
}));

vi.mock('../../services/ownershipBatch', () => ({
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
}));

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
  resolveFailedTaskSubtitle,
  resolveFileIssueSubtitle,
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

const text = (value: React.ReactNode): string => React.Children.toArray(value)
  .map(item => (typeof item === 'string'
    ? item
    : React.isValidElement<{ children?: React.ReactNode }>(item)
      ? text(item.props.children)
      : ''))
  .join('');

const renderCard = (onLogin = vi.fn(), loginAllowed = true) => {
  harness.buttons.length = 0;
  harness.stateIndex = 0;
  return renderToStaticMarkup(React.createElement(CloudSyncSettingsCard, { onLogin, loginAllowed }));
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
  test('keeps header badge active and downgrades agent catalog retry to an amber notice', () => {
    const status = resolveCloudSyncCardStatus(
      connectedState({ agentCatalogSyncStatus: RemoteSyncStatus.Error }),
      null,
    );
    expect(status.badgeTone).toBe(SettingsStatusTone.Success);
    expect(status.badgeLabel).toBe(i18nService.t('cloudSyncBadgeOn'));
    expect(status.syncNotice).toEqual({
      tone: SyncNoticeTone.Amber,
      message: i18nService.t('remoteAgentCatalogSyncFailed'),
      action: SyncNoticeAction.Reconnect,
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

  test('uses paused warning badge and danger notice for blocking failures instead of red header', () => {
    const status = resolveCloudSyncCardStatus(
      connectedState({
        connected: false,
        connectionStatus: RemoteConnectionStatus.Offline,
        connectionReason: RemoteConnectionReason.ServerUnavailable,
      }),
      null,
    );
    expect(status.badgeTone).toBe(SettingsStatusTone.Warning);
    expect(status.badgeLabel).toBe(i18nService.t('remoteSyncPaused'));
    expect(status.syncNotice).toEqual({
      tone: SyncNoticeTone.Danger,
      message: i18nService.t('remoteUnavailable'),
      action: SyncNoticeAction.Reconnect,
    });
  });

  test('renders calm reconnecting badge while a transient server-unavailable blip is settling, but never suppresses fatal errors', () => {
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

    const credentialInvalid = resolveCloudSyncCardStatus(
      connectedState({
        connected: false,
        connectionStatus: RemoteConnectionStatus.Offline,
        errorCode: 47013,
      }),
      null,
      { settling: true },
    );
    expect(credentialInvalid.syncNotice).toEqual({
      tone: SyncNoticeTone.Danger,
      message: i18nService.t('remoteCredentialInvalid'),
      action: SyncNoticeAction.Reconnect,
    });
  });

  test('describes unfinished auto-sync tasks calmly with count and detail toggle while keeping header active', () => {
    const status = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Degraded,
          failedSessions: 9,
          pendingSessions: 9,
          taskIssues: [
            {
              localSessionId: 'session-1',
              title: 'Quarterly report',
              status: RemoteSyncTaskIssueStatus.Isolated,
              retryable: true,
            },
          ],
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(status.badgeTone).toBe(SettingsStatusTone.Success);
    expect(status.badgeLabel).toBe(i18nService.t('cloudSyncBadgeOn'));
    expect(status.syncNotice).toEqual({
      tone: SyncNoticeTone.Amber,
      message: i18nService.t('cloudSyncQueueUnfinishedCount').replace('{count}', '9'),
      showTaskDetails: true,
    });
  });

  test('hides unconfirmed sync status and transient backoff when no failed task is identified', () => {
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
    expect(unavailable.badgeTone).toBe(SettingsStatusTone.Success);
    expect(unavailable.syncNotice).toBeNull();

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

  test('offers reconnect retry instead of an empty details toggle when failedSessions has no issue list', () => {
    const status = resolveCloudSyncCardStatus(
      connectedState({
        syncHealth: {
          status: RemoteSyncHealthStatus.Degraded,
          failedSessions: 2,
          pendingSessions: 2,
          taskIssues: [],
          oldestPendingAt: null,
          lastSuccessfulSyncAt: null,
          observedAt: '2026-12-01T10:00:00.000Z',
        },
      }),
      null,
    );
    expect(status.syncNotice).toEqual({
      tone: SyncNoticeTone.Amber,
      message: i18nService.t('cloudSyncQueueUnfinishedCount').replace('{count}', '2'),
      action: SyncNoticeAction.Reconnect,
    });
  });
});

describe('resolveFailedTaskSubtitle', () => {
  const baseIssue = {
    localSessionId: 'session-1',
    title: 'Task',
    status: RemoteSyncTaskIssueStatus.Isolated,
    retryable: false,
  };

  test('maps blocked recovery reasons and waiting states to plain user-facing copy', () => {
    expect(resolveFailedTaskSubtitle({
      ...baseIssue,
      recovery: { state: RemoteSyncRecoveryState.Blocked, reason: RemoteSyncRecoveryReason.Conflict },
    })).toBe(i18nService.t('cloudSyncTaskStatusConflict'));
    expect(resolveFailedTaskSubtitle({
      ...baseIssue,
      recovery: { state: RemoteSyncRecoveryState.Blocked, reason: RemoteSyncRecoveryReason.Protocol },
    })).toBe(i18nService.t('cloudSyncTaskStatusUpgradeRequired'));
    expect(resolveFailedTaskSubtitle({
      ...baseIssue,
      recovery: { state: RemoteSyncRecoveryState.Blocked, reason: RemoteSyncRecoveryReason.Request },
    })).toBe(i18nService.t('cloudSyncTaskStatusUnsupported'));
    expect(resolveFailedTaskSubtitle({
      ...baseIssue,
      recovery: { state: RemoteSyncRecoveryState.Checking },
    })).toBe(i18nService.t('cloudSyncTaskStatusAutoRetrying'));
    expect(resolveFailedTaskSubtitle({
      ...baseIssue,
      recovery: { state: RemoteSyncRecoveryState.Waiting, nextProbeAt: 50 },
    }, 100)).toBe(i18nService.t('cloudSyncTaskStatusAutoRetryLater'));
    expect(resolveFailedTaskSubtitle({
      ...baseIssue,
      status: RemoteSyncTaskIssueStatus.Retrying,
    })).toBe(i18nService.t('cloudSyncTaskStatusAutoRetryLater'));
    expect(resolveFailedTaskSubtitle(baseIssue)).toBe(i18nService.t('cloudSyncTaskStatusFailed'));
  });
});

describe('CloudSyncSettingsCard', () => {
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
      scope: OwnershipBatchScope.AllLegacy,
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

  test('offers one retry-all action for retryable unfinished tasks without opening any detail', async () => {
    const issue = (id: string, retryable: boolean) => ({ localSessionId: id, title: id, status: RemoteSyncTaskIssueStatus.Isolated, retryable });
    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        failedSessions: 3,
        pendingSessions: 3,
        taskIssues: [issue('a', true), issue('b', false), issue('c', true)],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });
    harness.retryTasks.mockResolvedValueOnce({ scheduled: 2, failed: 0 });
    renderCard();
    const retryAll = findButton(i18nService.t('cloudSyncRetryAll'));
    expect(retryAll).toBeDefined();
    await (retryAll?.onClick as unknown as () => Promise<void>)();
    expect(harness.retryTasks).toHaveBeenCalledExactlyOnceWith(['a', 'c']);
    expect(harness.openOwnership).not.toHaveBeenCalled();
    expect(renderCard()).toContain(i18nService.t('cloudSyncRetryAllScheduled').replace('{scheduled}', '2'));
  });

  test('hides retry-all when no unfinished task can be retried', () => {
    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        failedSessions: 1,
        pendingSessions: 1,
        taskIssues: [{ localSessionId: 'a', title: 'a', status: RemoteSyncTaskIssueStatus.Isolated, retryable: false }],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });
    renderCard();
    expect(findButton(i18nService.t('cloudSyncRetryAll'))).toBeUndefined();
  });

  test('shows failed tasks directly with inline retry and opens task detail on title click', async () => {
    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        failedSessions: 1,
        pendingSessions: 1,
        taskIssues: [
          {
            localSessionId: 'session-abc',
            title: 'Weekly summary',
            status: RemoteSyncTaskIssueStatus.Isolated,
            retryable: true,
          },
        ],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });
    harness.retryTasks.mockResolvedValueOnce({ scheduled: 1, failed: 0 });

    const html = renderCard();
    expect(html).toContain(i18nService.t('cloudSyncBadgeOn'));
    expect(html).toContain(i18nService.t('cloudSyncQueueUnfinishedCount').replace('{count}', '1'));
    expect(html).toContain('Weekly summary');
    expect(html).not.toContain(i18nService.t('remoteTaskContentViewDetails'));
    // Single inline retryable task avoids showing a duplicate retry-all header button
    expect(findButton(i18nService.t('cloudSyncRetryAll'))).toBeUndefined();

    const retrySingle = findButton(i18nService.t('cloudSyncRetryTask'));
    expect(retrySingle).toBeDefined();
    await (retrySingle?.onClick as unknown as () => Promise<void>)();
    expect(harness.retryTasks).toHaveBeenCalledExactlyOnceWith(['session-abc']);
    expect(harness.openOwnership).not.toHaveBeenCalled();

    const taskBtn = harness.buttons.find(item => text(item.children).includes('Weekly summary'));
    expect(taskBtn).toBeDefined();
    taskBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.openOwnership).toHaveBeenCalledWith({
      kind: OwnershipTargetKind.Task,
      id: 'session-abc',
    });
  });

  test('previews first 3 failed tasks and toggles remaining items on demand', () => {
    const issues = Array.from({ length: 5 }, (_, index) => ({
      localSessionId: `session-${index + 1}`,
      title: `Task ${index + 1}`,
      status: RemoteSyncTaskIssueStatus.Isolated,
      retryable: false,
    }));
    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        failedSessions: 5,
        pendingSessions: 5,
        taskIssues: issues,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });

    const preview = renderCard();
    expect(preview).toContain('Task 1');
    expect(preview).toContain('Task 3');
    expect(preview).not.toContain('Task 4');
    const showMoreLabel = i18nService.t('cloudSyncFailedShowMore').replace('{count}', '2');
    const showMoreBtn = findButton(showMoreLabel);
    expect(showMoreBtn).toBeDefined();
    showMoreBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);

    const expanded = renderCard();
    expect(expanded).toContain('Task 4');
    expect(expanded).toContain('Task 5');
    expect(expanded).toContain(i18nService.t('cloudSyncQueueHideDetails'));
  });

  test('places partial retry notice in a separate bottom row and retries via submit', () => {
    harness.remoteSnapshot.state = connectedState({
      agentCatalogSyncStatus: RemoteSyncStatus.Error,
    });
    harness.summarySnapshot.summary = legacySummary({
      unassociatedSessionCount: 0,
      unassociatedAgentCount: 0,
    });
    const html = renderCard();
    expect(html).toContain(i18nService.t('cloudSyncBadgeOn'));
    expect(html).not.toContain(i18nService.t('cloudSyncLegacyRowTitle'));
    expect(html).toContain('role="status"');
    expect(html).toContain(i18nService.t('remoteAgentCatalogSyncFailed'));

    const retryBtn = findButton(i18nService.t('retry'));
    expect(retryBtn).toBeDefined();
    retryBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.submit).toHaveBeenCalledWith({ retry: true });
  });

  test('shows file syncing progress when only files are uploading and retries files directly when degraded', () => {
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

    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Files,
        pendingSessions: 0,
        pendingFiles: 1,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });
    const html = renderCard();
    expect(html).toContain(i18nService.t('remoteFilesPending'));
    const retryBtn = findButton(i18nService.t('retry'));
    expect(retryBtn).toBeDefined();
    retryBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.submit).toHaveBeenCalledWith({ retryFiles: true });
  });

  test('lists unsynced file details with task links and hides retry when no file issue is retryable', () => {
    const fileIssue = (overrides: Partial<RemoteSyncFileIssue>): RemoteSyncFileIssue => ({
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

    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Files,
        pendingSessions: 0,
        pendingFiles: 0,
        failedFiles: 2,
        fileIssues: [
          fileIssue({ id: 'artifact:s1:a1', fileName: 'archive.bin', reason: RemoteSyncFileIssueReason.TooLarge }),
          fileIssue({
            id: 'input:s2:m1:0',
            kind: RemoteSyncFileIssueKind.Input,
            localSessionId: 's2',
            sessionTitle: 'Design brief',
            fileName: 'sample.exe',
            status: RemoteSyncFileIssueStatus.Waiting,
            reason: RemoteSyncFileIssueReason.TypeNotAllowed,
          }),
        ],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });

    const html = renderCard();
    expect(html).toContain(i18nService.t('cloudSyncFilesPendingCount').replace('{count}', '2'));
    expect(html).toContain('archive.bin');
    expect(html).toContain('Quarterly report');
    expect(html).toContain(i18nService.t('cloudSyncFileReasonTooLarge'));
    expect(html).toContain('sample.exe');
    expect(html).toContain(i18nService.t('cloudSyncFileReasonTypeNotAllowed'));
    expect(findButton(i18nService.t('retry'))).toBeUndefined();

    const taskBtn = harness.buttons.find(item => text(item.children).includes('archive.bin'));
    expect(taskBtn).toBeDefined();
    taskBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.openOwnership).toHaveBeenCalledWith({
      kind: OwnershipTargetKind.Task,
      id: 's1',
    });
  });

  test('shows retry button and feedback when file issues include retryable items, and expands long file lists', async () => {
    const futureRetryAt = Date.now() + 90_000;
    const makeIssue = (index: number, retryable: boolean): RemoteSyncFileIssue => ({
      id: `artifact:s${index}:a${index}`,
      kind: RemoteSyncFileIssueKind.Artifact,
      localSessionId: `s${index}`,
      sessionTitle: `Task ${index}`,
      fileName: `file-${index}.png`,
      status: retryable ? RemoteSyncFileIssueStatus.Retrying : RemoteSyncFileIssueStatus.Isolated,
      reason: retryable ? RemoteSyncFileIssueReason.TransferBusy : RemoteSyncFileIssueReason.SourceChanged,
      nextRetryAt: retryable ? futureRetryAt : null,
      retryable,
    });

    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        reason: RemoteSyncHealthReason.Files,
        pendingSessions: 0,
        pendingFiles: 1,
        failedFiles: 4,
        fileIssuesTruncated: true,
        fileIssues: [makeIssue(1, true), makeIssue(2, false), makeIssue(3, false), makeIssue(4, false)],
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });

    const preview = renderCard();
    expect(preview).toContain('file-1.png');
    expect(preview).toContain('file-3.png');
    expect(preview).not.toContain('file-4.png');
    expect(preview).toContain(i18nService.t('cloudSyncFileIssuesTruncated'));

    const retryBtn = findButton(i18nService.t('retry'));
    expect(retryBtn).toBeDefined();
    await retryBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(harness.submit).toHaveBeenCalledWith({ retryFiles: true });

    const afterRetry = renderCard();
    expect(afterRetry).toContain(i18nService.t('cloudSyncFileRetryScheduled'));

    const showMoreBtn = findButton(i18nService.t('cloudSyncFailedShowMore').replace('{count}', '1'));
    expect(showMoreBtn).toBeDefined();
    showMoreBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    const expanded = renderCard();
    expect(expanded).toContain('file-4.png');
    expect(expanded).toContain(i18nService.t('cloudSyncQueueHideDetails'));
  });

  test('resolveFileIssueSubtitle maps retrying, waiting, and desktop-only reasons cleanly', () => {
    const now = 1_700_000_000_000;
    const base: RemoteSyncFileIssue = {
      id: 'artifact:s:a',
      kind: RemoteSyncFileIssueKind.Artifact,
      localSessionId: 's',
      fileName: 'doc.pdf',
      status: RemoteSyncFileIssueStatus.Retrying,
      reason: RemoteSyncFileIssueReason.TransferBusy,
      nextRetryAt: now + 60_000,
      retryable: true,
    };
    expect(resolveFileIssueSubtitle(base, now)).toBe(
      i18nService.t('cloudSyncFileStatusAutoRetryAt').replace('{time}', new Date(now + 60_000).toLocaleTimeString()),
    );
    expect(resolveFileIssueSubtitle({ ...base, nextRetryAt: null }, now)).toBe(
      i18nService.t('cloudSyncFileStatusAutoRetryLater'),
    );
    expect(resolveFileIssueSubtitle({ ...base, reason: RemoteSyncFileIssueReason.ContextRequired }, now)).toBe(
      i18nService.t('cloudSyncFileReasonContextRequired'),
    );
    expect(resolveFileIssueSubtitle({
      ...base,
      status: RemoteSyncFileIssueStatus.Waiting,
      reason: RemoteSyncFileIssueReason.QuotaExceeded,
      retryable: false,
    }, now)).toBe(i18nService.t('cloudSyncFileReasonQuotaExceeded'));
    expect(resolveFileIssueSubtitle({
      ...base,
      status: RemoteSyncFileIssueStatus.Isolated,
      reason: RemoteSyncFileIssueReason.Missing,
      retryable: false,
    }, now)).toBe(i18nService.t('cloudSyncFileReasonMissing'));
    expect(resolveFileIssueSubtitle({
      ...base,
      status: RemoteSyncFileIssueStatus.Isolated,
      reason: RemoteSyncFileIssueReason.Unknown,
      retryable: false,
    }, now)).toBe(i18nService.t('cloudSyncFileStatusDesktopOnly'));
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

  test('shows pending deletion diagnostics inside Data & Privacy and ignores clicks after epoch change', () => {
    const openFolder = vi.fn(async () => undefined);
    vi.stubGlobal('window', { electron: { log: { openFolder } } });
    harness.remoteSnapshot.state = connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Idle,
        pendingSessions: 0,
        pendingDeletions: 2,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    });
    const html = renderCard();
    expect(html).toContain(i18nService.t('remoteDeletedTasksSyncPending'));
    const diagBtn = findButton(i18nService.t('remoteOpenDiagnostics'));
    expect(diagBtn).toBeDefined();
    diagBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(openFolder).toHaveBeenCalledOnce();

    // Switching account epoch invalidates captured diagnostics button
    harness.remoteSnapshot.state = connectedState({ accountEpoch: 'epoch-2', owner: { userId: 'u-2', scopeKey: 'personal' } });
    diagBtn?.onClick?.({} as React.MouseEvent<HTMLButtonElement>);
    expect(openFolder).toHaveBeenCalledOnce();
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

  test('returns false for unconfirmed statistics or transient backoff without failed tasks', () => {
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        statisticsUnavailable: true,
        pendingSessions: null,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(false);
    expect(hasCloudSyncAttention(connectedState({
      sessionSyncStatus: RemoteSyncStatus.Error,
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        pendingSessions: 0,
        lanes: { live: RemoteSyncLaneStatus.Backoff },
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(false);
  });

  test('returns true for actionable sync errors, confirmed task failures, or pending deletions', () => {
    expect(hasCloudSyncAttention(connectedState(), 'remoteSettingsUnconfirmed')).toBe(true);
    expect(hasCloudSyncAttention(connectedState({ agentCatalogSyncStatus: RemoteSyncStatus.Error }), null)).toBe(true);
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Degraded,
        failedSessions: 1,
        pendingSessions: 1,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(true);
    expect(hasCloudSyncAttention(connectedState({
      syncHealth: {
        status: RemoteSyncHealthStatus.Idle,
        pendingSessions: 0,
        pendingDeletions: 1,
        oldestPendingAt: null,
        lastSuccessfulSyncAt: null,
        observedAt: '2026-12-01T10:00:00.000Z',
      },
    }), null)).toBe(true);
  });
});
