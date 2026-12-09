import { OwnershipBatchScope, OwnershipTargetKind } from '@shared/ownership/constants';
import {
  type RemoteSettingsState,
  type RemoteSyncFileIssue,
  RemoteSyncFileIssueReason,
  RemoteSyncFileIssueStatus,
  RemoteSyncHealthStatus,
  type RemoteSyncTaskIssue,
  RemoteSyncTaskIssueStatus,
} from '@shared/remote/constants';
import {
  RemoteSyncRecoveryReason,
  RemoteSyncRecoveryState,
} from '@shared/remote/recovery';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { i18nService } from '../../services/i18n';
import { ownershipService } from '../../services/ownership';
import {
  LegacyBatchModalMode,
  ownershipBatchService,
} from '../../services/ownershipBatch';
import { remoteSettingsService, type RemoteTaskRetryResult } from '../../services/remoteSettings';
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
  remoteTaskContentSummary,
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
  RetryFiles: 'retry_files',
} as const;
export type SyncNoticeAction = typeof SyncNoticeAction[keyof typeof SyncNoticeAction];

export interface CloudSyncNotice {
  tone: SyncNoticeTone;
  message: string;
  action?: SyncNoticeAction;
  showTaskDetails?: boolean;
  showFileDetails?: boolean;
}

export interface CloudSyncCardStatus {
  badgeTone: SettingsStatusTone;
  badgeLabel: string;
  syncNotice: CloudSyncNotice | null;
}

const FAILED_TASK_PREVIEW_LIMIT = 3;
const CONNECTION_SETTLE_MS = 15000;

const PARTIAL_RETRY_FAILURES = new Set<string>([
  'remoteAgentCatalogSyncFailed',
  'remoteControlSyncFailed',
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

function resolveChannelBadge(
  state: RemoteSettingsState | null,
  online: boolean,
  syncDescKey: string | null,
): Pick<CloudSyncCardStatus, 'badgeTone' | 'badgeLabel'> {
  if (syncDescKey === 'remoteSyncRecovering') {
    return {
      badgeTone: SettingsStatusTone.Progress,
      badgeLabel: t('remoteSyncRecovering'),
    };
  }

  if (online && (state?.syncHealth?.status === RemoteSyncHealthStatus.Syncing || syncDescKey === 'remoteContentSyncing')) {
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
  options?: { settling?: boolean },
): CloudSyncCardStatus {
  const signInRequired = needsRemoteSignIn(state);
  const cloudSyncOn = isCloudSyncEnabled(state);
  const online = isRemoteOnline(state);
  const failureKey = remoteConnectionFailure(state);
  const syncDescKey = remoteSyncDescription(state);
  const pendingSessions = state?.syncHealth?.pendingSessions ?? 0;
  const pendingFiles = state?.syncHealth?.pendingFiles ?? 0;
  const failedSessions = state?.syncHealth?.failedSessions ?? 0;

  if (signInRequired) {
    const expiredSession = Boolean(state?.owner && failureKey === 'remoteLoginExpired');
    return {
      badgeTone: SettingsStatusTone.Neutral,
      badgeLabel: t('cloudSyncBadgeSignedOut'),
      syncNotice: error
        ? { tone: SyncNoticeTone.Danger, message: t(error), action: SyncNoticeAction.Refresh }
        : expiredSession
          ? { tone: SyncNoticeTone.Danger, message: t('remoteLoginExpired') }
          : null,
    };
  }

  if (!cloudSyncOn) {
    return {
      badgeTone: SettingsStatusTone.Neutral,
      badgeLabel: t('cloudSyncBadgeOff'),
      syncNotice: error
        ? { tone: SyncNoticeTone.Danger, message: t(error), action: SyncNoticeAction.Refresh }
        : null,
    };
  }

  const channelBadge = resolveChannelBadge(state, online, syncDescKey);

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
    if (options?.settling && failureKey === 'remoteUnavailable') {
      return {
        badgeTone: SettingsStatusTone.Progress,
        badgeLabel: t('remoteReconnecting'),
        syncNotice: null,
      };
    }
    if (PARTIAL_RETRY_FAILURES.has(failureKey)) {
      return {
        ...channelBadge,
        syncNotice: {
          tone: SyncNoticeTone.Amber,
          message: t(failureKey),
          action: SyncNoticeAction.Reconnect,
        },
      };
    }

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

  const contentSummary = remoteTaskContentSummary(state);
  const taskIssues = contentSummary?.issues ?? [];
  if (syncDescKey === 'remoteTasksSyncFailed' || failedSessions > 0 || taskIssues.length > 0) {
    const unfinishedCount = Math.max(failedSessions, taskIssues.length);
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Amber,
        message: unfinishedCount > 0
          ? formatCount('cloudSyncQueueUnfinishedCount', {
            count: formatCountNumber(unfinishedCount),
          })
          : t('cloudSyncQueueUnfinishedSome'),
        ...(taskIssues.length > 0
          ? { showTaskDetails: true }
          : { action: SyncNoticeAction.Reconnect }),
      },
    };
  }

  if (online && state?.syncHealth?.status === RemoteSyncHealthStatus.Syncing && (pendingSessions > 0 || pendingFiles > 0)) {
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Progress,
        message: pendingSessions > 0
          ? formatCount('cloudSyncQueueSyncingCount', {
            pending: formatCountNumber(pendingSessions),
          })
          : formatCount('cloudSyncQueueSyncingFilesCount', {
            pending: formatCountNumber(pendingFiles),
          }),
      },
    };
  }

  if (syncDescKey === 'remoteFilesPending') {
    const fileIssues = state?.syncHealth?.fileIssues ?? [];
    const failedFiles = state?.syncHealth?.failedFiles ?? 0;
    const fileIssueCount = Math.max(failedFiles, fileIssues.length);
    const hasRetryableFiles = fileIssues.length === 0
      || Boolean(state?.syncHealth?.fileIssuesTruncated)
      || fileIssues.some(issue => issue.retryable);
    return {
      ...channelBadge,
      syncNotice: {
        tone: SyncNoticeTone.Amber,
        message: fileIssueCount > 0
          ? formatCount('cloudSyncFilesPendingCount', {
            count: formatCountNumber(fileIssueCount),
          })
          : t(syncDescKey),
        ...(hasRetryableFiles ? { action: SyncNoticeAction.RetryFiles } : {}),
        ...(fileIssues.length > 0 ? { showFileDetails: true } : {}),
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
  if (!identity || !state || error || !isCloudSyncEnabled(state) || !isRemoteOnline(state) || remoteConnectionFailure(state)) {
    return identity ? { identity, status: next } : null;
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

/** Returns true when cloud sync is enabled and has an actionable error or confirmed failed task. */
export function hasCloudSyncAttention(
  state: RemoteSettingsState | null,
  error: string | null,
): boolean {
  if (!state || needsRemoteSignIn(state) || !isCloudSyncEnabled(state)) return false;
  if (error) return true;
  if (remoteConnectionFailure(state)) return true;
  const health = state.syncHealth;
  if (!state.initializationFailure && !health?.statisticsUnavailable && (health?.pendingDeletions ?? 0) > 0) {
    return true;
  }
  const failedSessions = health?.failedSessions ?? 0;
  const contentSummary = remoteTaskContentSummary(state);
  return failedSessions > 0 || Boolean(contentSummary && contentSummary.issues.length > 0);
}

export function resolveFailedTaskSubtitle(issue: RemoteSyncTaskIssue, now = Date.now()): string {
  const recovery = issue.recovery;
  if (recovery) {
    if (
      recovery.state === RemoteSyncRecoveryState.Checking
      || recovery.state === RemoteSyncRecoveryState.Recovering
    ) {
      return t('cloudSyncTaskStatusAutoRetrying');
    }
    if (recovery.state === RemoteSyncRecoveryState.Waiting) {
      const at = recovery.nextProbeAt;
      if (Number.isSafeInteger(at) && at! > now && at! <= 8_640_000_000_000_000) {
        return formatCount('cloudSyncTaskStatusAutoRetryAt', {
          time: new Date(at!).toLocaleTimeString(),
        });
      }
      return t('cloudSyncTaskStatusAutoRetryLater');
    }
    if (recovery.state === RemoteSyncRecoveryState.Blocked) {
      if (recovery.reason === RemoteSyncRecoveryReason.Conflict) return t('cloudSyncTaskStatusConflict');
      if (recovery.reason === RemoteSyncRecoveryReason.Protocol) return t('cloudSyncTaskStatusUpgradeRequired');
      if (recovery.reason === RemoteSyncRecoveryReason.Request) return t('cloudSyncTaskStatusUnsupported');
      return t('cloudSyncTaskStatusBlocked');
    }
  }
  if (issue.status === RemoteSyncTaskIssueStatus.Repairing) return t('cloudSyncTaskStatusAutoRetrying');
  if (issue.status === RemoteSyncTaskIssueStatus.Retrying) return t('cloudSyncTaskStatusAutoRetryLater');
  if (issue.status === RemoteSyncTaskIssueStatus.WaitingDependency) return t('remoteTaskSyncWaiting');
  if (issue.status === RemoteSyncTaskIssueStatus.Closed) return t('remoteTaskSyncClosed');
  return t('cloudSyncTaskStatusFailed');
}

export function resolveFileIssueSubtitle(issue: RemoteSyncFileIssue, now = Date.now()): string {
  if (issue.status === RemoteSyncFileIssueStatus.Retrying) {
    if (issue.reason === RemoteSyncFileIssueReason.ContextRequired) {
      return t('cloudSyncFileReasonContextRequired');
    }
    if (issue.reason === RemoteSyncFileIssueReason.StorageUnavailable) {
      return t('cloudSyncFileReasonStorageUnavailable');
    }
    const at = issue.nextRetryAt;
    if (Number.isSafeInteger(at) && at! > now && at! <= 8_640_000_000_000_000) {
      return formatCount('cloudSyncFileStatusAutoRetryAt', {
        time: new Date(at!).toLocaleTimeString(),
      });
    }
    return t('cloudSyncFileStatusAutoRetryLater');
  }
  switch (issue.reason) {
    case RemoteSyncFileIssueReason.TooLarge:
    case RemoteSyncFileIssueReason.InputTotalTooLarge:
      return t('cloudSyncFileReasonTooLarge');
    case RemoteSyncFileIssueReason.TypeNotAllowed:
      return t('cloudSyncFileReasonTypeNotAllowed');
    case RemoteSyncFileIssueReason.ContentInvalid:
      return t('cloudSyncFileReasonContentInvalid');
    case RemoteSyncFileIssueReason.SourceChanged:
    case RemoteSyncFileIssueReason.FinalSnapshotUnavailable:
      return t('cloudSyncFileReasonSourceChanged');
    case RemoteSyncFileIssueReason.Missing:
      return t('cloudSyncFileReasonMissing');
    case RemoteSyncFileIssueReason.AccessDenied:
      return t('cloudSyncFileReasonAccessDenied');
    case RemoteSyncFileIssueReason.ContextRequired:
      return t('cloudSyncFileReasonContextRequired');
    case RemoteSyncFileIssueReason.PolicyChanged:
      return t('cloudSyncFileReasonPolicyChanged');
    case RemoteSyncFileIssueReason.QuotaExceeded:
      return t('cloudSyncFileReasonQuotaExceeded');
    case RemoteSyncFileIssueReason.StorageUnavailable:
      return t('cloudSyncFileReasonStorageUnavailable');
    default:
      return issue.status === RemoteSyncFileIssueStatus.Waiting
        ? t('cloudSyncFileStatusWaiting')
        : t('cloudSyncFileStatusDesktopOnly');
  }
}

const CloudSyncSettingsCard: React.FC<CloudSyncSettingsCardProps> = ({
  onLogin,
  loginAllowed,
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
  const [showAllFailedTasks, setShowAllFailedTasks] = useState(false);
  const [showAllFileIssues, setShowAllFileIssues] = useState(false);
  const [retryResult, setRetryResult] = useState<RemoteTaskRetryResult | null>(null);
  const [fileRetryScheduled, setFileRetryScheduled] = useState(false);
  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);
  const [logsOpening, setLogsOpening] = useState(false);
  const [logsError, setLogsError] = useState(false);
  const mountedRef = useRef(true);
  const requestGenerationRef = useRef(0);
  const lastStableStatusRef = useRef<{ identity: string; status: CloudSyncCardStatus } | null>(null);

  const cloudSyncOn = isCloudSyncEnabled(state);
  const remoteControlOn = isRemoteControlEnabled(state);
  const signInRequired = needsRemoteSignIn(state);
  const transientUnavailable = Boolean(
    !signInRequired
    && cloudSyncOn
    && !error
    && !state?.initializationFailure
    && remoteConnectionFailure(state) === 'remoteUnavailable',
  );
  // Show a service-unavailable notice immediately if already present on open,
  // but absorb brief in-session reconnect blips for CONNECTION_SETTLE_MS (matching RemoteDeviceSettings).
  const [transientFailureVisible, setTransientFailureVisible] = useState(transientUnavailable);
  const settlingUnavailable = transientUnavailable && !transientFailureVisible;
  const pendingDeletions = Boolean(
    !state?.initializationFailure
    && cloudSyncOn
    && state?.accountEpoch
    && !signInRequired
    && !state.syncHealth?.statisticsUnavailable
    && (state.syncHealth?.pendingDeletions ?? 0) > 0,
  );

  useEffect(() => {
    mountedRef.current = true;
    requestGenerationRef.current += 1;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!signInRequired) {
      void ownershipBatchService.refreshSummary();
    }
  }, [signInRequired, state?.accountEpoch]);

  useEffect(() => {
    requestGenerationRef.current += 1;
    setShowAllFailedTasks(false);
    setShowAllFileIssues(false);
    setRetryResult(null);
    setFileRetryScheduled(false);
    setRetryingTaskId(null);
    setLogsOpening(false);
    setLogsError(false);
  }, [state?.accountEpoch]);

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

  const handleNoticeAction = async (action: SyncNoticeAction) => {
    if (busy) return;
    if (action === SyncNoticeAction.Refresh) {
      void remoteSettingsService.refresh();
      return;
    }
    if (action === SyncNoticeAction.RetryFiles) {
      const generation = requestGenerationRef.current;
      const epoch = state?.accountEpoch;
      const ok = await remoteSettingsService.submit({ retryFiles: true });
      if (
        ok
        && mountedRef.current
        && generation === requestGenerationRef.current
        && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch
      ) {
        setFileRetryScheduled(true);
      }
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
    void ownershipBatchService.openBatch({
      mode: LegacyBatchModalMode.Manual,
      scope: OwnershipBatchScope.AllLegacy,
      customizing: false,
    });
  };

  const resolvedStatus = resolveCloudSyncCardStatus(state, error, { settling: settlingUnavailable });
  const stabilizedStatus = stabilizeTransientSyncStatus(lastStableStatusRef.current, resolvedStatus, state, error);
  lastStableStatusRef.current = stabilizedStatus;
  const status = stabilizedStatus?.status ?? resolvedStatus;
  const contentSummary = status.syncNotice?.showTaskDetails ? remoteTaskContentSummary(state) : null;
  const fileIssues = status.syncNotice?.showFileDetails ? (state?.syncHealth?.fileIssues ?? []) : [];
  const fileIssuesTruncated = Boolean(status.syncNotice?.showFileDetails && state?.syncHealth?.fileIssuesTruncated);
  const showingFileNotice = Boolean(status.syncNotice?.showFileDetails || status.syncNotice?.action === SyncNoticeAction.RetryFiles);

  useEffect(() => {
    if (!showingFileNotice && fileRetryScheduled) {
      setFileRetryScheduled(false);
    }
  }, [showingFileNotice, fileRetryScheduled]);

  const openTaskOwnershipDetail = (sessionId: string) => {
    const current = remoteSettingsService.getSnapshot().state;
    if (
      !state?.accountEpoch
      || state.accountEpoch !== current?.accountEpoch
      || remoteOwnerKey(state) !== remoteOwnerKey(current)
      || !current?.enabled
      || current.initializationFailure
      || needsRemoteSignIn(current)
    ) {
      return;
    }
    void ownershipService.open({ kind: OwnershipTargetKind.Task, id: sessionId });
  };

  const failedIssues = contentSummary?.issues ?? [];
  const visibleIssues = showAllFailedTasks
    ? failedIssues
    : failedIssues.slice(0, FAILED_TASK_PREVIEW_LIMIT);
  const hiddenIssueCount = Math.max(0, failedIssues.length - visibleIssues.length);

  const visibleFileIssues = showAllFileIssues
    ? fileIssues
    : fileIssues.slice(0, FAILED_TASK_PREVIEW_LIMIT);
  const hiddenFileIssueCount = Math.max(0, fileIssues.length - visibleFileIssues.length);

  const retryableTaskIds = failedIssues
    .filter(issue => issue.retryable)
    .map(issue => issue.localSessionId);

  const showRetryAll = retryableTaskIds.length > 1
    || (retryableTaskIds.length === 1 && !visibleIssues.some(issue => issue.retryable));

  const handleRetryAllTasks = async () => {
    if (busy || retryingTaskId !== null || retryableTaskIds.length === 0) return;
    const generation = requestGenerationRef.current;
    const epoch = state?.accountEpoch;
    const result = await remoteSettingsService.retryTasks(retryableTaskIds);
    if (
      result
      && mountedRef.current
      && generation === requestGenerationRef.current
      && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch
    ) {
      setRetryResult(result);
    }
  };

  const handleRetrySingleTask = async (sessionId: string) => {
    if (busy || retryingTaskId !== null) return;
    const generation = requestGenerationRef.current;
    const epoch = state?.accountEpoch;
    const stillCurrent = () => mountedRef.current
      && generation === requestGenerationRef.current
      && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch;
    setRetryingTaskId(sessionId);
    try {
      const result = await remoteSettingsService.retryTasks([sessionId]);
      if (result && stillCurrent()) setRetryResult(result);
    } finally {
      if (stillCurrent()) setRetryingTaskId(null);
    }
  };

  const handleOpenDiagnostics = async () => {
    const current = remoteSettingsService.getSnapshot().state;
    if (
      logsOpening
      || !pendingDeletions
      || !state?.accountEpoch
      || state.accountEpoch !== current?.accountEpoch
      || remoteOwnerKey(state) !== remoteOwnerKey(current)
      || !isCloudSyncEnabled(current)
      || needsRemoteSignIn(current)
    ) {
      return;
    }
    const generation = requestGenerationRef.current;
    const epoch = state.accountEpoch;
    const stillCurrent = () => mountedRef.current
      && generation === requestGenerationRef.current
      && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch;
    setLogsOpening(true);
    setLogsError(false);
    try {
      await window.electron.log.openFolder();
    } catch {
      if (stillCurrent()) setLogsError(true);
    } finally {
      if (stillCurrent()) setLogsOpening(false);
    }
  };

  const retryResultMessage = retryResult
    ? retryResult.scheduled === 0
      ? t('cloudSyncRetryAllNone')
      : retryResult.failed > 0
        ? formatCount('cloudSyncRetryAllPartial', { scheduled: retryResult.scheduled, failed: retryResult.failed })
        : formatCount('cloudSyncRetryAllScheduled', { scheduled: retryResult.scheduled })
    : null;

  const renderSyncNotice = (notice: CloudSyncNotice) => {
    const isDanger = notice.tone === SyncNoticeTone.Danger;
    const isProgress = notice.tone === SyncNoticeTone.Progress;
    const hasFailedList = Boolean(notice.showTaskDetails && failedIssues.length > 0);
    const hasFileList = Boolean(notice.showFileDetails && fileIssues.length > 0);
    const showFileRetryFeedback = Boolean(fileRetryScheduled && (notice.showFileDetails || notice.action === SyncNoticeAction.RetryFiles));
    const dotClass = isDanger
      ? 'bg-red-500'
      : isProgress
        ? 'bg-primary animate-pulse'
        : 'bg-amber-500';

    return (
      <div className="space-y-2.5">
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
          <div className="flex shrink-0 items-center gap-3">
            {showRetryAll && (
              <button
                type="button"
                disabled={busy || retryingTaskId !== null}
                onClick={() => void handleRetryAllTasks()}
                className="font-medium text-primary transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('cloudSyncRetryAll')}
              </button>
            )}
            {notice.action && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleNoticeAction(notice.action!)}
                className="font-medium text-primary transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('retry')}
              </button>
            )}
          </div>
        </div>

        {retryResultMessage && (
          <p role="status" className="text-xs leading-5 text-secondary">{retryResultMessage}</p>
        )}

        {showFileRetryFeedback && (
          <p role="status" className="text-xs leading-5 text-secondary">{t('cloudSyncFileRetryScheduled')}</p>
        )}

        {hasFailedList && (
          <div className="rounded-lg bg-surface-raised/60 p-2 text-xs text-secondary">
            <ul className="max-h-56 divide-y divide-border/70 overflow-auto">
              {visibleIssues.map(issue => (
                <li
                  key={issue.localSessionId}
                  className="flex items-center justify-between gap-2 px-2 py-1.5"
                >
                  <button
                    type="button"
                    disabled={!state?.accountEpoch}
                    onClick={() => openTaskOwnershipDetail(issue.localSessionId)}
                    className="min-w-0 flex-1 rounded text-left transition-colors hover:text-foreground disabled:opacity-50"
                  >
                    <span className="block truncate font-medium text-foreground" title={issue.title}>
                      {issue.title || t('remoteUnnamedTask')}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-secondary">
                      {resolveFailedTaskSubtitle(issue)}
                    </span>
                  </button>
                  {issue.retryable && (
                    <button
                      type="button"
                      disabled={busy || retryingTaskId !== null}
                      onClick={() => void handleRetrySingleTask(issue.localSessionId)}
                      className="shrink-0 rounded px-2 py-1 text-xs font-medium text-primary transition-opacity hover:bg-surface hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {t('cloudSyncRetryTask')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {(hiddenIssueCount > 0 || (showAllFailedTasks && failedIssues.length > FAILED_TASK_PREVIEW_LIMIT)) && (
              <div className="border-t border-border/70 px-2 pt-1.5">
                <button
                  type="button"
                  aria-expanded={showAllFailedTasks}
                  onClick={() => setShowAllFailedTasks(prev => !prev)}
                  className="font-medium text-primary transition-opacity hover:opacity-80"
                >
                  {showAllFailedTasks
                    ? t('cloudSyncQueueHideDetails')
                    : formatCount('cloudSyncFailedShowMore', { count: formatCountNumber(hiddenIssueCount) })}
                </button>
              </div>
            )}
            {contentSummary?.truncated && (
              <p className="px-2 pt-1.5 text-[11px] text-secondary">{t('cloudSyncTaskIssuesTruncated')}</p>
            )}
          </div>
        )}

        {hasFileList && (
          <div className="rounded-lg bg-surface-raised/60 p-2 text-xs text-secondary">
            <ul className="max-h-56 divide-y divide-border/70 overflow-auto">
              {visibleFileIssues.map(issue => (
                <li
                  key={issue.id}
                  className="flex items-center justify-between gap-2 px-2 py-1.5"
                >
                  <button
                    type="button"
                    disabled={!state?.accountEpoch}
                    onClick={() => openTaskOwnershipDetail(issue.localSessionId)}
                    className="min-w-0 flex-1 rounded text-left transition-colors hover:text-foreground disabled:opacity-50"
                  >
                    <span className="block truncate font-medium text-foreground" title={issue.fileName}>
                      {issue.fileName || t('cloudSyncFileUnnamed')}
                    </span>
                    {issue.sessionTitle && (
                      <span className="mt-0.5 block truncate text-[11px] text-secondary" title={issue.sessionTitle}>
                        {formatCount('cloudSyncFileTaskLabel', { task: issue.sessionTitle })}
                      </span>
                    )}
                    <span className="mt-0.5 block text-[11px] text-secondary">
                      {resolveFileIssueSubtitle(issue)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {(hiddenFileIssueCount > 0 || (showAllFileIssues && fileIssues.length > FAILED_TASK_PREVIEW_LIMIT)) && (
              <div className="border-t border-border/70 px-2 pt-1.5">
                <button
                  type="button"
                  aria-expanded={showAllFileIssues}
                  onClick={() => setShowAllFileIssues(prev => !prev)}
                  className="font-medium text-primary transition-opacity hover:opacity-80"
                >
                  {showAllFileIssues
                    ? t('cloudSyncQueueHideDetails')
                    : formatCount('cloudSyncFailedShowMore', { count: formatCountNumber(hiddenFileIssueCount) })}
                </button>
              </div>
            )}
            {fileIssuesTruncated && (
              <p className="px-2 pt-1.5 text-[11px] text-secondary">{t('cloudSyncFileIssuesTruncated')}</p>
            )}
          </div>
        )}
      </div>
    );
  };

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

        {pendingDeletions && (
          <div className="px-4 py-2.5 text-xs leading-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                <span role="status" className="min-w-0 break-words text-secondary">
                  {t('remoteDeletedTasksSyncPending')}
                </span>
              </div>
              <button
                type="button"
                disabled={logsOpening}
                aria-busy={logsOpening}
                onClick={() => {
                  void handleOpenDiagnostics();
                }}
                className="shrink-0 font-medium text-primary transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('remoteOpenDiagnostics')}
              </button>
            </div>
            {logsError && (
              <p role="alert" className="mt-1 text-red-600 dark:text-red-400">
                {t('remoteDiagnosticsOpenFailed')}
              </p>
            )}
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
