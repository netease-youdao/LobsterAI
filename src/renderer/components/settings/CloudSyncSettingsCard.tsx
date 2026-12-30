import {
  RemoteAdmissionStatus,
  RemoteConnectionReason,
  type RemoteSettingsState,
  RemoteSyncFileIssueReason,
  RemoteSyncHealthStatus,
} from '@shared/remote/constants';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { i18nService } from '../../services/i18n';
import {
  LegacyBatchModalMode,
  ownershipBatchService,
  resolveDefaultBatchScope,
} from '../../services/ownershipBatch';
import { remoteSettingsService } from '../../services/remoteSettings';
import Modal from '../common/Modal';
import {
  isCloudSyncEnabled,
  isRemoteControlEnabled,
  isRemoteOnline,
  needsRemoteSignIn,
  remoteConnectionDescription,
  remoteConnectionFailure,
  remoteOwnerKey,
  remoteSyncDescription,
} from './remoteControlState';
import {
  SETTINGS_ACTION_BUTTON_CLASS,
  SettingsGroup,
  SettingsRow,
  SettingsStatusBadge,
  SettingsStatusTone,
  SettingsSwitch,
  SettingsToggleRow,
} from './SettingsLayout';
import { SETTINGS_DESCRIPTION_TEXT, SETTINGS_ITEM_TITLE_TEXT } from './settingsTypography';

interface CloudSyncSettingsCardProps {
  onLogin: () => void;
  loginAllowed: boolean;
  onOpenDeviceManagement?: () => void;
}

export const SyncNoticeTone = {
  Progress: 'progress',
  Amber: 'amber',
  Danger: 'danger',
} as const;
export type SyncNoticeTone = typeof SyncNoticeTone[keyof typeof SyncNoticeTone];

export const SyncNoticeAction = {
  Refresh: 'refresh',
  Reconnect: 'reconnect',
  ManageDevices: 'manage_devices',
} as const;
export type SyncNoticeAction = typeof SyncNoticeAction[keyof typeof SyncNoticeAction];

export interface CloudSyncNotice {
  tone: SyncNoticeTone;
  message: string;
  action?: SyncNoticeAction;
}

export interface CloudSyncCardStatus {
  badgeTone: SettingsStatusTone;
  badgeLabel: string;
  syncNotice: CloudSyncNotice | null;
}

const CONNECTION_SETTLE_MS = 15000;

const CloudSyncFailureKey = {
  Unavailable: 'remoteUnavailable',
  LocalRecovery: 'remoteLocalRecoveryPending',
  AgentCatalogSyncFailed: 'remoteAgentCatalogSyncFailed',
  ControlSyncFailed: 'remoteControlSyncFailed',
  LoginExpired: 'remoteLoginExpired',
} as const;

const SILENT_BACKGROUND_FAILURES = new Set<string>([
  CloudSyncFailureKey.Unavailable,
  CloudSyncFailureKey.LocalRecovery,
  CloudSyncFailureKey.AgentCatalogSyncFailed,
  CloudSyncFailureKey.ControlSyncFailed,
]);

const t = (key: string) => i18nService.t(key);

const formatCount = (key: string, values: Record<string, string | number>): string => {
  let text = t(key);
  for (const [name, value] of Object.entries(values)) {
    text = text.replace(`{${name}}`, String(value));
  }
  return text;
};

const formatCountNumber = (value: number): string => {
  try {
    return value.toLocaleString();
  } catch {
    return String(value);
  }
};

function isBlockingCloudSyncFailure(failureKey: string | null): boolean {
  return Boolean(failureKey && !SILENT_BACKGROUND_FAILURES.has(failureKey));
}

function isDeviceRemoved(state: RemoteSettingsState | null): boolean {
  return Boolean(
    state
    && (state.connectionReason === RemoteConnectionReason.Removed || state.errorCode === 47121),
  );
}

function resolveVisiblePendingSessions(state: RemoteSettingsState | null): number {
  const pendingSessions = state?.syncHealth?.pendingSessions ?? 0;
  const pendingDeletions = state?.syncHealth?.pendingDeletions ?? 0;
  // RemoteBridge folds pendingDeletions into pendingSessions via Math.max(...);
  // suppress deletion-only counts so silent background deletion reconciliation never spins forever.
  return pendingSessions > pendingDeletions ? pendingSessions : 0;
}

function resolveChannelBadge(
  state: RemoteSettingsState | null,
  online: boolean,
  syncDescKey: string | null,
  visiblePendingSessions: number,
  pendingFiles: number,
): Pick<CloudSyncCardStatus, 'badgeTone' | 'badgeLabel'> {
  if (state?.connectionReason === RemoteConnectionReason.VerifyingDevice) {
    return { badgeTone: SettingsStatusTone.Progress, badgeLabel: t('remoteVerifyingDevice') };
  }
  if (syncDescKey === 'remoteSyncRecovering') {
    return {
      badgeTone: SettingsStatusTone.Progress,
      badgeLabel: t('remoteSyncRecovering'),
    };
  }

  const hasVisibleSyncingWork = state?.syncHealth?.status === RemoteSyncHealthStatus.Syncing
    && (visiblePendingSessions > 0 || pendingFiles > 0);
  const hasActiveSyncDescription = syncDescKey === 'remoteContentSyncing'
    && (visiblePendingSessions > 0 || pendingFiles > 0 || (state?.syncHealth?.pendingDeletions ?? 0) === 0);

  if (online && (hasVisibleSyncingWork || hasActiveSyncDescription)) {
    return {
      badgeTone: SettingsStatusTone.Progress,
      badgeLabel: t('remoteContentSyncing'),
    };
  }

  if (online) {
    return {
      badgeTone: SettingsStatusTone.Success,
      badgeLabel: t('cloudSyncBadgeOn'),
    };
  }

  const connDesc = remoteConnectionDescription(state);
  if (connDesc === 'remoteConnecting' || connDesc === 'remoteReconnecting') {
    return {
      badgeTone: SettingsStatusTone.Progress,
      badgeLabel: t(connDesc),
    };
  }
  if (connDesc === 'remoteOffline' || connDesc === 'remoteWaitingForConnection') {
    return {
      badgeTone: SettingsStatusTone.Warning,
      badgeLabel: t(connDesc),
    };
  }

  return {
    badgeTone: SettingsStatusTone.Warning,
    badgeLabel: t('remoteSyncPaused'),
  };
}

export function resolveCloudSyncCardStatus(
  state: RemoteSettingsState | null,
  error: string | null,
  options?: { settling?: boolean; canOpenDeviceManagement?: boolean },
): CloudSyncCardStatus {
  const signInRequired = needsRemoteSignIn(state);
  const cloudSyncOn = isCloudSyncEnabled(state);
  const online = isRemoteOnline(state);
  const failureKey = remoteConnectionFailure(state);
  const syncDescKey = remoteSyncDescription(state);
  const visiblePendingSessions = resolveVisiblePendingSessions(state);
  const pendingFiles = state?.syncHealth?.pendingFiles ?? 0;

  if (signInRequired) {
    const expiredSession = Boolean(state?.owner && failureKey === CloudSyncFailureKey.LoginExpired);
    return {
      badgeTone: SettingsStatusTone.Neutral,
      badgeLabel: t('cloudSyncBadgeSignedOut'),
      syncNotice: error
        ? { tone: SyncNoticeTone.Danger, message: t(error), action: SyncNoticeAction.Refresh }
        : expiredSession
          ? { tone: SyncNoticeTone.Danger, message: t(CloudSyncFailureKey.LoginExpired) }
          : null,
    };
  }

  if (!cloudSyncOn) {
    if (state?.initializationFailure && isBlockingCloudSyncFailure(failureKey)) {
      return {
        badgeTone: SettingsStatusTone.Warning,
        badgeLabel: t('cloudSyncBadgeOff'),
        syncNotice: {
          tone: SyncNoticeTone.Danger,
          message: t(failureKey!),
          action: options?.canOpenDeviceManagement ? SyncNoticeAction.ManageDevices : SyncNoticeAction.Reconnect,
        },
      };
    }
    return {
      badgeTone: SettingsStatusTone.Neutral,
      badgeLabel: t('cloudSyncBadgeOff'),
      syncNotice: error
        ? { tone: SyncNoticeTone.Danger, message: t(error), action: SyncNoticeAction.Refresh }
        : null,
    };
  }

  const channelBadge = resolveChannelBadge(state, online, syncDescKey, visiblePendingSessions, pendingFiles);

  if (error) {
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Danger,
        message: t(error),
        action: SyncNoticeAction.Refresh,
      },
    };
  }

  if (failureKey) {
    if (failureKey === CloudSyncFailureKey.Unavailable) {
      return !online && options?.settling
        ? {
          badgeTone: SettingsStatusTone.Progress,
          badgeLabel: t('remoteReconnecting'),
          syncNotice: null,
        }
        : {
          ...channelBadge,
          syncNotice: null,
        };
    }

    if (isBlockingCloudSyncFailure(failureKey)) {
      return {
        badgeTone: SettingsStatusTone.Warning,
        badgeLabel: t('remoteSyncPaused'),
        syncNotice: {
          tone: SyncNoticeTone.Danger,
          message: t(failureKey),
          action: SyncNoticeAction.Reconnect,
        },
      };
    }
  }

  const admissionStatus = state?.syncHealth?.admissionStatus
    ?? (state?.syncHealth?.admissionDeferred ? RemoteAdmissionStatus.Paused : RemoteAdmissionStatus.Idle);
  if (admissionStatus === RemoteAdmissionStatus.InProgress) {
    const progress = state?.syncHealth?.admissionProgress;
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Progress,
        message: progress && progress.total !== null && progress.total > 0
          ? formatCount('remoteHistoryAdmissionInProgressCount', {
            processed: formatCountNumber(progress.processed),
            total: formatCountNumber(progress.total),
          })
          : t('remoteHistoryAdmissionInProgress'),
      },
    };
  }
  if (admissionStatus === RemoteAdmissionStatus.Paused) {
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Amber,
        message: t('remoteHistoryAdmissionDeferred'),
        action: SyncNoticeAction.Reconnect,
      },
    };
  }

  if (online && state?.syncHealth?.status === RemoteSyncHealthStatus.Syncing && (visiblePendingSessions > 0 || pendingFiles > 0)) {
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Progress,
        message: visiblePendingSessions > 0
          ? formatCount('cloudSyncQueueSyncingCount', {
            pending: formatCountNumber(visiblePendingSessions),
          })
          : formatCount('cloudSyncQueueSyncingFilesCount', {
            pending: formatCountNumber(pendingFiles),
          }),
      },
    };
  }

  const hasQuotaExceeded = Boolean(
    state?.syncHealth?.fileIssues?.some(issue => issue.reason === RemoteSyncFileIssueReason.QuotaExceeded),
  );
  if (hasQuotaExceeded) {
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Amber,
        message: t('cloudSyncFileReasonQuotaExceeded'),
      },
    };
  }

  if (!online) {
    const connDesc = remoteConnectionDescription(state);
    if (connDesc === 'remoteWorkspaceUnavailable') {
      return {
        ...channelBadge,
        syncNotice: {
          tone: SyncNoticeTone.Amber,
          message: t(connDesc),
        },
      };
    }
    if (connDesc === 'remoteConnectionRemoved') {
      return {
        ...channelBadge,
        syncNotice: {
          tone: SyncNoticeTone.Amber,
          message: t('remoteRemovedCompactHelp'),
        },
      };
    }
  }

  return {
    ...channelBadge,
    syncNotice: null,
  };
}

/** Keeps an active progress status steady across transient same-account display snapshot refreshes. */
export function stabilizeTransientSyncStatus(
  previous: { identity: string; status: CloudSyncCardStatus } | null,
  next: CloudSyncCardStatus,
  state: RemoteSettingsState | null,
  error: string | null,
): { identity: string; status: CloudSyncCardStatus } | null {
  const identity = state?.accountEpoch ? `${state.accountEpoch}:${remoteOwnerKey(state)}` : '';
  if (!identity || !state || error || !isCloudSyncEnabled(state) || !isRemoteOnline(state) || isBlockingCloudSyncFailure(remoteConnectionFailure(state))) {
    // Only cache progress from an online connection. A fresh hello supersedes any offline check.
    return null;
  }
  const transientRefresh = Boolean(state.syncHealth?.statisticsUnavailable) && next.syncNotice === null;
  if (
    transientRefresh
    && previous
    && previous.identity === identity
    && (previous.status.syncNotice?.tone === SyncNoticeTone.Progress || previous.status.badgeTone === SettingsStatusTone.Progress)
  ) {
    return previous;
  }
  return { identity, status: next };
}

/** Returns true only when cloud sync is enabled and hit an account/device/service-level blocker requiring user action. */
export function hasCloudSyncAttention(
  state: RemoteSettingsState | null,
  error: string | null,
): boolean {
  if (!state || !isCloudSyncEnabled(state)) return false;
  if (needsRemoteSignIn(state)) return true;
  if (error) return true;
  if (isBlockingCloudSyncFailure(remoteConnectionFailure(state))) return true;
  return isDeviceRemoved(state);
}

const CloudSyncSettingsCard: React.FC<CloudSyncSettingsCardProps> = ({
  onLogin,
  loginAllowed,
  onOpenDeviceManagement,
}) => {
  const { state, busy, error } = useSyncExternalStore(
    remoteSettingsService.subscribe,
    remoteSettingsService.getSnapshot,
    remoteSettingsService.getSnapshot,
  );
  const { summary } = useSyncExternalStore(
    ownershipBatchService.subscribeSummary,
    ownershipBatchService.getSummarySnapshot,
    ownershipBatchService.getSummarySnapshot,
  );
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);
  const lastStableStatusRef = useRef<{ identity: string; status: CloudSyncCardStatus } | null>(null);

  const cloudSyncOn = isCloudSyncEnabled(state);
  const remoteControlOn = isRemoteControlEnabled(state);
  const signInRequired = needsRemoteSignIn(state);
  const transientUnavailable = Boolean(
    !signInRequired
    && cloudSyncOn
    && !error
    && !state?.initializationFailure
    && remoteConnectionFailure(state) === CloudSyncFailureKey.Unavailable,
  );
  // Show paused badge immediately if already unavailable on open,
  // but absorb brief in-session reconnect blips as "Reconnecting..." for CONNECTION_SETTLE_MS.
  const [transientFailureVisible, setTransientFailureVisible] = useState(transientUnavailable);
  const settlingUnavailable = transientUnavailable && !transientFailureVisible;

  useEffect(() => {
    if (!signInRequired) {
      void ownershipBatchService.refreshSummary();
    }
  }, [signInRequired, state?.accountEpoch]);

  useEffect(() => {
    if (!transientUnavailable) {
      setTransientFailureVisible(false);
      return;
    }
    if (transientFailureVisible) return;
    const timer = window.setTimeout(() => setTransientFailureVisible(true), CONNECTION_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [transientUnavailable, transientFailureVisible]);

  const handleToggleCloudSync = () => {
    if (busy || !state) return;
    if (signInRequired && !cloudSyncOn) {
      if (loginAllowed) onLogin();
      return;
    }
    if (!cloudSyncOn) {
      void ownershipBatchService.requestEnableCloudSync();
      return;
    }
    if (remoteControlOn) {
      setConfirmDisableOpen(true);
      return;
    }
    void remoteSettingsService.submit({ cloudSyncEnabled: false });
  };

  const handleConfirmDisableBoth = async () => {
    setConfirmDisableOpen(false);
    await remoteSettingsService.submit({
      cloudSyncEnabled: false,
      remoteControlEnabled: false,
    });
  };

  const handleNoticeAction = (action: SyncNoticeAction) => {
    if (busy) return;
    if (action === SyncNoticeAction.ManageDevices && onOpenDeviceManagement) {
      onOpenDeviceManagement();
      return;
    }
    if (action === SyncNoticeAction.Refresh) {
      void remoteSettingsService.refresh();
      return;
    }
    void remoteSettingsService.submit({ retry: true });
  };

  const legacySessions = summary?.syncableSessionCount ?? summary?.unassociatedSessionCount ?? 0;
  const legacyAgents = summary?.syncableAgentCount ?? summary?.unassociatedAgentCount ?? 0;
  const localOnlyOwnedSessions = summary?.localOnlyOwnedSessionCount ?? 0;
  const localOnlyOwnedAgents = summary?.localOnlyOwnedAgentCount ?? 0;
  const showLegacyRow = !signInRequired && cloudSyncOn && (legacySessions > 0 || legacyAgents > 0);

  const legacyRowHint = localOnlyOwnedSessions > 0 && localOnlyOwnedAgents > 0
    ? formatCount('cloudSyncLegacyRowHintWithLocalOnlyBoth', {
      sessions: formatCountNumber(localOnlyOwnedSessions),
      agents: formatCountNumber(localOnlyOwnedAgents),
    })
    : localOnlyOwnedSessions > 0
      ? formatCount('cloudSyncLegacyRowHintWithLocalOnlySessions', {
        sessions: formatCountNumber(localOnlyOwnedSessions),
      })
      : localOnlyOwnedAgents > 0
        ? formatCount('cloudSyncLegacyRowHintWithLocalOnlyAgents', {
          agents: formatCountNumber(localOnlyOwnedAgents),
        })
        : t('cloudSyncLegacyRowHint');

  const legacyCountText = legacySessions > 0 && legacyAgents > 0
    ? formatCount('cloudSyncLegacyCountSessionsWithAgents', {
      sessions: formatCountNumber(legacySessions),
      agents: formatCountNumber(legacyAgents),
    })
    : legacySessions > 0
      ? formatCount('cloudSyncLegacyCountSessions', {
        sessions: formatCountNumber(legacySessions),
      })
      : formatCount('cloudSyncLegacyCountAgentsOnly', {
        agents: formatCountNumber(legacyAgents),
      });

  const openLegacySync = () => {
    const initial = resolveDefaultBatchScope(summary);
    void ownershipBatchService.openBatch({
      mode: LegacyBatchModalMode.Manual,
      scope: initial.scope,
      customizing: initial.customizing,
    });
  };

  const resolvedStatus = resolveCloudSyncCardStatus(state, error, {
    settling: settlingUnavailable,
    canOpenDeviceManagement: Boolean(onOpenDeviceManagement),
  });
  const stabilizedStatus = stabilizeTransientSyncStatus(lastStableStatusRef.current, resolvedStatus, state, error);
  lastStableStatusRef.current = stabilizedStatus;
  const status = stabilizedStatus?.status ?? resolvedStatus;

  const renderSyncNotice = (notice: CloudSyncNotice) => {
    const isDanger = notice.tone === SyncNoticeTone.Danger;
    const isProgress = notice.tone === SyncNoticeTone.Progress;
    const dotClass = isDanger
      ? 'bg-red-500'
      : isProgress
        ? 'bg-primary animate-pulse'
        : 'bg-amber-500';

    return (
      <div
        role={isDanger ? 'alert' : 'status'}
        className="flex items-center justify-between gap-3 text-xs leading-5"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
          />
          <span
            className={`min-w-0 break-words ${
              isDanger
                ? 'text-red-600 dark:text-red-400'
                : 'text-secondary'
            }`}
          >
            {notice.message}
          </span>
        </div>
        {notice.action && (
          <button
            type="button"
            disabled={busy}
            onClick={() => handleNoticeAction(notice.action!)}
            className="shrink-0 font-medium text-primary transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t(notice.action === SyncNoticeAction.ManageDevices ? 'cloudSyncGoToDeviceManagement' : 'retry')}
          </button>
        )}
      </div>
    );
  };

  const batch = cloudSyncOn && !state?.accountTransitionPending && !state?.syncHealth?.statisticsUnavailable
    ? state?.syncHealth?.batchProgress : undefined;
  return (
    <>
      <SettingsGroup
        title={t('settingsGroupCloudSync')}
        headerRight={
          <SettingsStatusBadge tone={status.badgeTone} label={status.badgeLabel} />
        }
      >
        <SettingsRow>
          {signInRequired ? (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <h4 className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                  {t('cloudSyncToggleTitle')}
                </h4>
                <p className={`mt-1 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                  {t('cloudSyncSignedOutDesc')}
                </p>
              </div>
              {loginAllowed ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onLogin}
                  className={SETTINGS_ACTION_BUTTON_CLASS}
                >
                  {t('cloudSyncSignInToEnable')}
                </button>
              ) : (
                <SettingsSwitch
                  checked={false}
                  label={t('cloudSyncToggleTitle')}
                  disabled
                  onClick={handleToggleCloudSync}
                />
              )}
            </div>
          ) : (
            <>
              <SettingsToggleRow
                title={t('cloudSyncToggleTitle')}
                description={t('cloudSyncToggleDesc')}
                checked={cloudSyncOn}
                disabled={busy || !state}
                onToggle={handleToggleCloudSync}
              />
              {batch && (
                <p className={`mt-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                  {formatCount('cloudSyncBatchSnapshotProgress', {
                    total: formatCountNumber(batch.total),
                    confirmed: formatCountNumber(batch.firstConfirmed),
                    pending: formatCountNumber(batch.firstPending),
                    unknown: formatCountNumber(Math.max(0, batch.total - batch.firstConfirmed - batch.firstPending)),
                  })}
                  {batch.failed > 0 && <span className="ml-1 text-amber-700 dark:text-amber-300">
                    {formatCount('cloudSyncBatchSnapshotIssues', { count: formatCountNumber(batch.failed) })}
                  </span>}
                </p>
              )}
              {summary?.account && (
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-secondary">
                  <span className="truncate">
                    {formatCount('cloudSyncAccountSummary', {
                      label: summary.account.label,
                      scope: summary.account.scopeLabel,
                    })}
                  </span>
                  {summary.isEnterpriseScope && (
                    <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      {t('cloudSyncBatchEnterpriseBadge')}
                    </span>
                  )}
                  {cloudSyncOn && remoteControlOn && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{t('cloudSyncRemoteActiveNote')}</span>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </SettingsRow>

        {showLegacyRow && (
          <SettingsRow>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <h4 className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                  {t('cloudSyncLegacyRowTitle')}
                </h4>
                <p className={`mt-1 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                  {legacyCountText}
                </p>
                <p className={`mt-1 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                  {legacyRowHint}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={openLegacySync}
                className={SETTINGS_ACTION_BUTTON_CLASS}
              >
                {t('cloudSyncLegacyRowAction')}
              </button>
            </div>
          </SettingsRow>
        )}

        {status.syncNotice && (
          <div className="px-4 py-2.5">
            {renderSyncNotice(status.syncNotice)}
          </div>
        )}
      </SettingsGroup>

      <Modal
        isOpen={confirmDisableOpen}
        onClose={() => setConfirmDisableOpen(false)}
        onEscape={() => setConfirmDisableOpen(false)}
        overlayClassName="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4"
        className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-xl"
      >
        <div role="dialog" aria-modal="true" aria-labelledby="cloud-sync-disable-confirm-title">
          <h3 id="cloud-sync-disable-confirm-title" className="text-base font-medium text-foreground">
            {t('cloudSyncDisableWithRemoteTitle')}
          </h3>
          <p className="mt-2 text-sm leading-6 text-secondary">
            {t('cloudSyncDisableWithRemoteDesc')}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmDisableOpen(false)}
              className="rounded-lg border border-border px-4 py-2 text-sm text-foreground hover:bg-surface-raised"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmDisableBoth()}
              className="rounded-lg bg-red-500 px-4 py-2 text-sm text-white hover:bg-red-600 disabled:opacity-50"
            >
              {t('cloudSyncDisableConfirm')}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
};

export default CloudSyncSettingsCard;
