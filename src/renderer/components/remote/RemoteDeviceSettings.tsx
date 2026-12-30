import { ComputerDesktopIcon, ExclamationTriangleIcon, InformationCircleIcon } from '@heroicons/react/24/outline';
import type { LegacyOwnershipSummary } from '@shared/ownership/types';
import { QRCodeSVG } from 'qrcode.react';
import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSelector } from 'react-redux';

import { RemoteDeviceAdmissionState, RemoteDeviceConnectionState } from '../../../shared/remote/connections';
import { REMOTE_DEVICE_RETIRED_CODE, RemoteAdmissionStatus, type RemoteConfigureRequest, RemoteConnectionReason, RemoteInitializationFailure, RemoteSyncStatus } from '../../../shared/remote/constants';
import { RemoteTelemetryUiAction, RemoteTelemetryUiStage, RemoteTelemetryUiSurface } from '../../../shared/remote/telemetryUi';
import { coworkService } from '../../services/cowork';
import { getMobileAppEntry, MobileAppEntryKind } from '../../services/endpoints';
import { i18nService } from '../../services/i18n';
import { EnableRemoteCloudSyncOutcome, ownershipBatchService } from '../../services/ownershipBatch';
import { remoteDeviceConnectionsService } from '../../services/remoteDeviceConnections';
import { remoteSettingsService } from '../../services/remoteSettings';
import type { RootState } from '../../store';
import Modal from '../common/Modal';
import ComposeIcon from '../icons/ComposeIcon';
import { isCloudSyncEnabled, isMobileRemoteOnline, isRemoteControlEnabled, needsRemoteSignIn, normalizeRemoteDeviceName, remoteConnectionDescription, remoteConnectionFailure, remoteSettingsSwitchChecked } from '../settings/remoteControlState';
import { SETTINGS_ACTION_BUTTON_CLASS, SETTINGS_PRIMARY_BUTTON_CLASS, SettingsItem, SettingsSwitch } from '../settings/SettingsLayout';
import { SETTINGS_DESCRIPTION_TEXT, SETTINGS_SECTION_TITLE_TEXT } from '../settings/settingsTypography';
import {
  RemoteCloudSyncConfirmCard,
  RemoteConfirmVariant,
} from './RemoteCloudSyncConfirmCard';
import {
  notifyRemoteEnabledWithCloudSync,
  resolveEnableRemoteErrorKey,
} from './remoteCloudSyncFlow';
import { RemoteDeviceConnectionList, RemoteDeviceConnectionSummary } from './RemoteDeviceConnectionList';

interface RemoteDeviceSettingsProps {
  onLogin: () => void;
  loginAllowed: boolean;
}

const t = (key: string) => i18nService.t(key);
const DeviceAction = {
  Reregister: 'reregister',
  ResetIdentity: 'resetIdentity',
  Rename: 'rename',
  Retry: 'retry',
  Enable: 'enable',
  Disable: 'disable',
  KeepAwake: 'keepAwake',
  SaveDisable: 'saveDisable',
} as const;
type DeviceAction = typeof DeviceAction[keyof typeof DeviceAction];
/** Inline text actions under the device card; neutral like the rest of Settings instead of the theme accent. */
const ACTION_CLASS = 'font-medium text-foreground underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-50';
/** Connecting, reconnecting and first-sync hiccups usually clear on their own; surface them only if they persist (same delay as the popover). */
const CONNECTION_SETTLE_MS = 15000;

export function RemoteDeviceSettings({ onLogin, loginAllowed }: RemoteDeviceSettingsProps): React.ReactElement {
  const { state, busy, error } = useSyncExternalStore(
    remoteSettingsService.subscribe, remoteSettingsService.getSnapshot, remoteSettingsService.getSnapshot,
  );
  const telemetryOpened = useRef(false);
  useEffect(() => {
    if (!state?.accountEpoch || telemetryOpened.current) return;
    telemetryOpened.current = true;
    remoteSettingsService.telemetry(RemoteTelemetryUiSurface.Devices, RemoteTelemetryUiAction.Open, RemoteTelemetryUiStage.Open);
  }, [state?.accountEpoch]);
  const management = useSyncExternalStore(remoteDeviceConnectionsService.subscribe, remoteDeviceConnectionsService.getSnapshot, remoteDeviceConnectionsService.getSnapshot);
  const connectionsSection = useRef<HTMLElement>(null);
  const entry = getMobileAppEntry();
  const isDownload = entry.kind === MobileAppEntryKind.AppDownload;
  const accountGeneration = useSelector((root: RootState) => root.auth.accountGeneration);
  const currentSessionId = useSelector((root: RootState) => root.cowork.currentSession?.id);
  const id = useId();
  const renameButton = useRef<HTMLButtonElement>(null);
  const renameDialog = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const unmounted = useRef(false);
  const requestGeneration = useRef(0);
  const previousAccountGeneration = useRef(accountGeneration);
  const [renameOpen, setRenameOpen] = useState(false);
  const [resetIdentityOpen, setResetIdentityOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [nameError, setNameError] = useState('');
  const [activeAction, setActiveAction] = useState<DeviceAction | null>(null);
  const [checkingCloudSync, setCheckingCloudSync] = useState(false);
  const [inlineConfirm, setInlineConfirm] = useState<{ summary: LegacyOwnershipSummary | null } | null>(null);
  const [confirmError, setConfirmError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [actionError, setActionError] = useState('');
  const identity = JSON.stringify([accountGeneration, state?.accountEpoch, state?.owner?.userId, state?.owner?.scopeKey]);
  const cloudSyncOn = isCloudSyncEnabled(state);
  const remoteControlOn = isRemoteControlEnabled(state);
  const online = isMobileRemoteOnline(state);
  const signInRequired = needsRemoteSignIn(state);
  const initializationFailed = Boolean(state?.initializationFailure);
  const retired = !initializationFailed && state?.errorCode === REMOTE_DEVICE_RETIRED_CODE;
  const admissionStatus = !initializationFailed && state?.owner && state.enabled && !signInRequired
    ? (state.syncHealth?.admissionStatus
      ?? (state.syncHealth?.admissionDeferred ? RemoteAdmissionStatus.Paused : RemoteAdmissionStatus.Idle))
    : RemoteAdmissionStatus.Idle;
  const admissionInProgress = admissionStatus === RemoteAdmissionStatus.InProgress;
  const admissionPaused = admissionStatus === RemoteAdmissionStatus.Paused;
  const admissionProgress = admissionInProgress ? state?.syncHealth?.admissionProgress : undefined;
  const admissionProgressMessage = admissionProgress && admissionProgress.total !== null && admissionProgress.total > 0
    ? t('remoteHistoryAdmissionInProgressCount')
      .replace('{processed}', String(admissionProgress.processed))
      .replace('{total}', String(admissionProgress.total))
    : t('remoteHistoryAdmissionInProgress');
  const connectionFailure = remoteConnectionFailure(state, true);
  const displayName = state?.owner ? state.name || state.hostName : state?.hostName;
  const connections = !initializationFailed && !retired && state?.accountEpoch === management.accountEpoch ? management.data : null;
  const showConnections = Boolean(!initializationFailed && !retired && state?.owner && !signInRequired && (state.deviceConnectionManagementSupported || connections?.supported) && management.accountEpoch === state.accountEpoch);
  const currentConnection = connections?.currentDevice;
  const observedSlots = connections?.presenceAvailable && !management.error ? connections.quota.onlineSlotsUsed : null;
  const slotAvailable = observedSlots !== null && observedSlots !== undefined && observedSlots < (connections?.quota.maxOnlineDesktops ?? 0);
  const removed = Boolean(!initializationFailed && !retired && state?.owner && state.enabled && (state.connectionReason === RemoteConnectionReason.Removed
    || state.errorCode === 47121 || currentConnection?.connectionState === RemoteDeviceConnectionState.Removed));
  const quotaBlocked = Boolean(!initializationFailed && !retired && !online && !removed && state?.owner && state.enabled && (state.errorCode === 47022
    || state.connectionReason === RemoteConnectionReason.QuotaBlocked || currentConnection?.admissionState === RemoteDeviceAdmissionState.QuotaBlocked));
  const connectionIssue = Boolean(!initializationFailed && state?.owner && remoteControlOn && !signInRequired && !removed && !quotaBlocked && !retired
    && (!online || connectionFailure || admissionPaused));
  // An issue already present when the page opens is shown right away; one that starts while the page is open
  // (e.g. right after turning phone access on) waits until it has persisted for CONNECTION_SETTLE_MS.
  const [issueVisible, setIssueVisible] = useState(connectionIssue);
  const settling = connectionIssue && !issueVisible;
  const statusKey = state?.owner && signInRequired ? 'remoteLoginExpired' : removed ? 'remoteConnectionRemoved'
    : quotaBlocked ? 'remoteWaitingForConnection'
      : !initializationFailed && !retired && state?.owner && !remoteControlOn ? 'remoteDisabled'
        : online ? 'remoteOnline' : settling ? 'remoteConnecting' : remoteConnectionDescription(state);
  const connectionChecked = remoteSettingsSwitchChecked(state, 'remoteControlEnabled');
  const keepAwakeChecked = remoteSettingsSwitchChecked(state, 'keepAwakeEnabled');
  const showSwitches = Boolean(state?.owner && !initializationFailed && !retired);
  const switchesDisabled = busy || checkingCloudSync || !state?.accountEpoch || signInRequired;
  const [retryCooldown, setRetryCooldown] = useState(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout>>();
  // Queued name/settings uploads resolve on their own once connected; only a local disable that has not reached
  // the cloud yet is worth surfacing, because phones may still see this computer until it syncs.
  // Hide while local credential initialization is broken, since a pending disable cannot sync before recovery.
  const disablePending = Boolean(state && !initializationFailed && activeAction !== DeviceAction.ResetIdentity
    && !state.enabled && !state.localDisableUnsaved
    && (state.settingsSyncStatus === RemoteSyncStatus.Pending || state.settingsSyncStatus === RemoteSyncStatus.Error));
  const canResetIdentity = Boolean(
    state?.owner && !signInRequired && (
      state.initializationFailure === RemoteInitializationFailure.IdentityUnreadable
      || state.initializationFailure === RemoteInitializationFailure.IdentityInvalid
    ),
  );
  const displayedError = error || actionError;
  const canRename = Boolean(!initializationFailed && !retired && state?.owner && state.accountEpoch && !busy && !signInRequired && !displayedError);

  useLayoutEffect(() => {
    requestGeneration.current++;
    setRenameOpen(false); setResetIdentityOpen(false); setNameDraft(''); setNameError('');
    setFeedback(''); setActionError(''); setActiveAction(null);
    setCheckingCloudSync(false); setInlineConfirm(null); setConfirmError('');
    clearTimeout(retryTimer.current); setRetryCooldown(false);
  }, [identity]);

  useEffect(() => {
    unmounted.current = false;
    requestGeneration.current++;
    return () => { unmounted.current = true; clearTimeout(retryTimer.current); };
  }, []);

  useEffect(() => {
    if (!cloudSyncOn && !signInRequired) return;
    setCheckingCloudSync(false);
    setInlineConfirm(null);
    setConfirmError('');
  }, [cloudSyncOn, signInRequired]);

  useEffect(() => {
    if (previousAccountGeneration.current === accountGeneration) return;
    previousAccountGeneration.current = accountGeneration;
    void remoteSettingsService.refresh();
  }, [accountGeneration]);

  useEffect(() => {
    if (!connectionIssue) { setIssueVisible(false); return; }
    if (issueVisible) return;
    const timer = window.setTimeout(() => setIssueVisible(true), CONNECTION_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [connectionIssue, issueVisible]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 2500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    if (!renameOpen) return;
    nameInput.current?.focus();
    nameInput.current?.select();
  }, [renameOpen]);

  const closeRename = () => {
    setRenameOpen(false); setNameDraft(''); setNameError('');
    renameButton.current?.focus();
  };

  const refresh = () => {
    if (busy) return;
    setActionError('');
    void remoteSettingsService.refresh();
  };

  const submit = async (changes: RemoteConfigureRequest, action: DeviceAction): Promise<boolean> => {
    const snapshot = remoteSettingsService.getSnapshot();
    const savingDisable = action === DeviceAction.SaveDisable;
    const resettingIdentity = action === DeviceAction.ResetIdentity;
    if (savingDisable && !snapshot.state?.localDisableUnsaved) return false;
    if ((action === DeviceAction.Retry && retryCooldown) || busy || snapshot.busy || !state?.owner || !state.accountEpoch
      || !snapshot.state?.owner || (signInRequired || needsRemoteSignIn(snapshot.state)) && !savingDisable || state.accountEpoch !== snapshot.state.accountEpoch) return false;
    if (snapshot.state?.initializationFailure && action !== DeviceAction.Retry && !savingDisable && !resettingIdentity) return false;
    if (displayedError && !initializationFailed && !savingDisable) { refresh(); return false; }
    const generation = requestGeneration.current;
    const epoch = state.accountEpoch;
    setActiveAction(action); setFeedback(''); setActionError('');
    if (action === DeviceAction.Retry && quotaBlocked) {
      setRetryCooldown(true);
      retryTimer.current = setTimeout(() => setRetryCooldown(false), Math.max(30000, currentConnection?.retryAfterMs ?? 0));
    }
    try {
      const saved = await remoteSettingsService.submit(changes);
      const current = remoteSettingsService.getSnapshot().state;
      // The session behind Settings may have just become read-only. Recheck its own
      // access rather than applying the device-wide recovery flag to every task.
      if (saved && resettingIdentity && currentSessionId && epoch === current?.accountEpoch) {
        void coworkService.refreshSessionRecoveryTokens(currentSessionId);
      }
      if (unmounted.current || generation !== requestGeneration.current || epoch !== current?.accountEpoch) return false;
      if (saved && action === DeviceAction.Rename) {
        const pending = current?.nameSyncStatus === RemoteSyncStatus.Pending || current?.nameSyncStatus === RemoteSyncStatus.Error;
        setFeedback(pending ? 'remoteNamePending' : 'remoteNameSaved');
      }
      if (saved && action === DeviceAction.Reregister) setFeedback('remoteReregisterRequested');
      if (saved && action === DeviceAction.ResetIdentity) {
        setResetIdentityOpen(false);
        setFeedback(current?.recoveryNewTasksOnly ? 'remoteResetIdentitySuccess' : 'remoteRecoveredIdentitySuccess');
        void ownershipBatchService.refreshSummary({ force: true });
      }
      return saved;
    } catch {
      if (!unmounted.current && generation === requestGeneration.current) setActionError('remoteSaveFailed');
      return false;
    } finally {
      if (!unmounted.current && generation === requestGeneration.current) setActiveAction(null);
    }
  };

  const saveName = async () => {
    if (!canRename) return;
    const name = normalizeRemoteDeviceName(nameDraft);
    if (!name) { setNameError('remoteNameInvalid'); return; }
    if (await submit({ name }, DeviceAction.Rename)) closeRename();
  };

  const resume = async () => {
    if (!currentConnection || !state?.accountEpoch || state.accountEpoch !== remoteSettingsService.getSnapshot().state?.accountEpoch) return;
    const epoch = state.accountEpoch;
    const saved = await remoteDeviceConnectionsService.resume(currentConnection, epoch);
    if (!unmounted.current && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch && saved) setFeedback('remoteResumeRequested');
  };

  const startEnableWithCloudSync = async (): Promise<void> => {
    const snapshot = remoteSettingsService.getSnapshot();
    if (busy || snapshot.busy || checkingCloudSync || !state?.accountEpoch || state.accountEpoch !== snapshot.state?.accountEpoch) return;
    const generation = requestGeneration.current;
    const epoch = state.accountEpoch;
    const isStillValid = () => (
      !unmounted.current
      && generation === requestGeneration.current
      && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch
    );
    setCheckingCloudSync(true);
    setActiveAction(DeviceAction.Enable);
    setActionError('');
    setConfirmError('');
    try {
      const prep = await ownershipBatchService.prepareEnableRemoteWithCloudSync({ isStillValid });
      if (!isStillValid()) return;
      if (prep.outcome === EnableRemoteCloudSyncOutcome.NeedsInlineConfirm) {
        setInlineConfirm({ summary: prep.summary });
      }
    } catch {
      if (isStillValid()) setActionError('remoteSaveFailed');
    } finally {
      if (!unmounted.current && generation === requestGeneration.current) {
        setCheckingCloudSync(false);
        setActiveAction(null);
      }
    }
  };

  const confirmInlineEnable = async (): Promise<void> => {
    const snapshot = remoteSettingsService.getSnapshot();
    if (busy || snapshot.busy || !state?.owner || !state.accountEpoch || state.accountEpoch !== snapshot.state?.accountEpoch) return;
    const generation = requestGeneration.current;
    const epoch = state.accountEpoch;
    setActiveAction(DeviceAction.Enable);
    setConfirmError('');
    try {
      const saved = await remoteSettingsService.submit({
        cloudSyncEnabled: true,
        remoteControlEnabled: true,
      });
      if (unmounted.current || generation !== requestGeneration.current || epoch !== remoteSettingsService.getSnapshot().state?.accountEpoch) {
        return;
      }
      if (!saved) {
        setConfirmError(resolveEnableRemoteErrorKey());
        return;
      }
      setInlineConfirm(null);
      setConfirmError('');
      void ownershipBatchService.refreshSummary();
      notifyRemoteEnabledWithCloudSync();
    } catch {
      if (!unmounted.current && generation === requestGeneration.current) {
        setConfirmError('remoteSaveFailed');
      }
    } finally {
      if (!unmounted.current && generation === requestGeneration.current) {
        setActiveAction(null);
      }
    }
  };

  const toggleConnection = () => {
    if (connectionChecked) { void submit({ remoteControlEnabled: false }, DeviceAction.Disable); return; }
    if (cloudSyncOn) { void submit({ remoteControlEnabled: true }, DeviceAction.Enable); return; }
    if (inlineConfirm) {
      if (!busy && !checkingCloudSync) {
        setInlineConfirm(null);
        setConfirmError('');
      }
      return;
    }
    void startEnableWithCloudSync();
  };

  return <div className="space-y-6">
    <div className="remote-devices-banner flex items-center justify-between gap-5 rounded-xl border border-border px-5 py-4">
      <div className="min-w-0 max-w-[440px] flex-1">
        <p className={`${SETTINGS_SECTION_TITLE_TEXT} font-semibold tracking-[-0.01em] text-foreground`}>
          {t('remoteDevicesBannerTitle')}
        </p>
        <p className={`mt-1.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
          {t(isDownload ? 'remoteDevicesBannerDownloadDescription' : 'remoteDevicesBannerWebsiteDescription')}
        </p>
      </div>
      <div className="shrink-0 rounded-xl bg-white p-1.5 shadow-[0_2px_10px_-2px_rgba(15,23,42,0.09),0_1px_2px_rgba(15,23,42,0.05)] ring-1 ring-black/[0.06] dark:shadow-[0_4px_16px_-4px_rgba(0,0,0,0.55),0_1px_2px_rgba(0,0,0,0.35)] dark:ring-white/10 motion-safe:transition-transform motion-safe:duration-150 motion-safe:hover:scale-[1.03]">
        <QRCodeSVG
          value={entry.url}
          size={72}
          marginSize={1}
          bgColor="#FFFFFF"
          fgColor="#000000"
          title={`${t(isDownload ? 'remoteQrAppDownload' : 'remoteQrOfficialSite')}: ${entry.url}`}
        />
      </div>
    </div>
    <section aria-labelledby={`${id}-computer`}>
      <div className="mb-2.5 flex min-h-6 items-center justify-between gap-3">
        <h3 id={`${id}-computer`} className="text-xs font-medium">{t('remoteThisComputer')}</h3>
        {showConnections && <RemoteDeviceConnectionSummary snapshot={management} />}
      </div>
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
        <div className="flex min-h-16 items-center gap-3 px-4 py-3">
          <span className="relative flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full border border-border">
            <ComputerDesktopIcon className="h-4 w-4 text-secondary" aria-hidden="true" />
            <span aria-hidden="true" className={`absolute -right-px -top-px h-1.5 w-1.5 rounded-full ring-2 ring-surface ${quotaBlocked ? 'bg-amber-500' : retired ? 'bg-red-500' : online && !signInRequired && !removed ? 'bg-emerald-500' : settling ? 'animate-pulse bg-amber-400' : 'bg-gray-400'}`} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium leading-5" title={displayName} data-remote-device-name="true">{displayName || t('remoteThisComputer')}</p>
            <p className="mt-0.5 text-xs leading-4 text-secondary" role="status">
              <span className={quotaBlocked ? 'text-amber-700 dark:text-amber-400' : retired || connectionFailure === statusKey ? 'text-destructive' : undefined}>{t(statusKey)}</span>
              {` · ${t('remoteCurrentDevice')}`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-xs">
            {quotaBlocked && showConnections && <button type="button" className={SETTINGS_ACTION_BUTTON_CLASS} onClick={() => { connectionsSection.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); connectionsSection.current?.focus(); }}>{t('remoteManageConnections')}</button>}
            {state && signInRequired && loginAllowed && <button type="button" disabled={busy} className={SETTINGS_ACTION_BUTTON_CLASS} onClick={() => { if (!busy) onLogin(); }}>{t('login')}</button>}
            {removed && !signInRequired && currentConnection && <button type="button" disabled={state?.deviceConnectionManagementClusterReady === false || currentConnection.canResume === false || Boolean(management.operations[currentConnection.deviceId]?.busy)} className={SETTINGS_ACTION_BUTTON_CLASS} onClick={() => { void resume(); }}>{t('remoteReconnect')}</button>}
            <button ref={renameButton} type="button" title={t('remoteRenameDevice')} aria-label={t('remoteRenameDevice')} disabled={!canRename}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-secondary hover:bg-surface-raised disabled:opacity-40"
              onClick={() => { if (!canRename) return; setNameDraft(displayName || ''); setNameError(''); setRenameOpen(true); }}>
              <ComposeIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
        {retired && state?.owner && !signInRequired && (
          <div
            role="alert"
            className="flex flex-col gap-3 bg-amber-500/[0.06] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <ExclamationTriangleIcon
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-1">
                <p className="text-xs font-medium leading-5 text-foreground">
                  {t('remoteReregisterTitle')}
                </p>
                <p className="text-xs leading-5 text-secondary">
                  {t('remoteReregisterHelp')}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              className={`${SETTINGS_PRIMARY_BUTTON_CLASS} self-start sm:self-center`}
              onClick={() => { void submit({ reregister: true }, DeviceAction.Reregister); }}
            >
              {t(busy && activeAction === DeviceAction.Reregister ? 'remoteReregistering' : 'remoteReregister')}
            </button>
          </div>
        )}
        {showSwitches && (
          <div>
            <SettingsItem
              title={t('remoteAllowConnection')}
              description={t(cloudSyncOn ? 'remoteAllowDescription' : 'remoteAllowCloudSyncHint')}
              control={(
                <SettingsSwitch
                  label={t('remoteAllowConnection')}
                  checked={connectionChecked}
                  disabled={switchesDisabled}
                  onClick={toggleConnection}
                />
              )}
            />
            {inlineConfirm && (
              <div className="px-4 pb-3.5">
                <RemoteCloudSyncConfirmCard
                  variant={RemoteConfirmVariant.Settings}
                  summary={inlineConfirm.summary}
                  submitting={busy && activeAction === DeviceAction.Enable}
                  error={confirmError || undefined}
                  onConfirm={() => { void confirmInlineEnable(); }}
                  onCancel={() => {
                    if (busy) return;
                    setInlineConfirm(null);
                    setConfirmError('');
                  }}
                />
              </div>
            )}
          </div>
        )}
        {showSwitches && <SettingsItem title={t('remoteKeepAwake')} description={t('remoteKeepAwakeDescription')}
          control={<SettingsSwitch label={t('remoteKeepAwake')} checked={keepAwakeChecked} disabled={switchesDisabled}
            onClick={() => { void submit({ keepAwakeEnabled: !keepAwakeChecked }, DeviceAction.KeepAwake); }} />} />}
      </div>
      <div className="mt-2 space-y-1.5 text-xs leading-5 empty:hidden">
        {quotaBlocked && <p className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
          <InformationCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t(slotAvailable ? 'remoteQuotaSlotAvailable' : 'remoteQuotaPausedWithoutCount')} {t('remoteLocalTasksUnaffected')}</span>
        </p>}
        {removed && <p className="text-secondary">{t('remoteRemovedCompactHelp')}</p>}
        {admissionInProgress && <p role="status" className="text-secondary">{admissionProgressMessage}</p>}
        {admissionPaused && !settling && <p role="status" className="text-amber-700 dark:text-amber-400">{t('remoteHistoryAdmissionDeferred')}</p>}
        {!online && !settling && !removed && !quotaBlocked && currentConnection?.slotOccupied && currentConnection.admissionState === RemoteDeviceAdmissionState.Reconnecting && <p className="text-secondary">{t('remoteReconnectSlotRetained')}</p>}
        {!settling && !removed && !quotaBlocked && connectionFailure && connectionFailure !== statusKey && <p role="alert" className="text-red-600 dark:text-red-400">{t(connectionFailure)}</p>}
        {online && state?.connectionReason === RemoteConnectionReason.WorkspaceUnavailable && <p className="text-secondary">{t('remoteWorkspaceUnavailable')}</p>}
        {online && state?.screenLocked && <p className="text-secondary">{t('remoteScreenLocked')}</p>}
        {state?.owner && state.keepAwakeError && <p role="alert" className="text-amber-700 dark:text-amber-400">
          {t(state.keepAwakeEnabled ? 'remoteKeepAwakeFailed' : 'remoteKeepAwakeDisableFailed')}
          {!signInRequired && <>{' '}<button type="button" disabled={busy} className={ACTION_CLASS} onClick={() => { void submit({ keepAwakeEnabled: state.keepAwakeEnabled ?? true }, DeviceAction.KeepAwake); }}>{t('retry')}</button></>}
        </p>}
        {state?.owner && state.localDisableUnsaved && <div className="space-y-1">
          <p role="alert" className="text-destructive">{t('remoteLocalDisableUnsaved')}</p>
          <button type="button" disabled={busy} className={ACTION_CLASS} onClick={() => { void submit({ enabled: false }, DeviceAction.SaveDisable); }}>
            {t('remoteRetrySaveDisable')}
          </button>
        </div>}
        {disablePending && <p className="text-secondary">{t('remoteDisabledPending')}</p>}
        {feedback && <p role="status" className="text-secondary">{t(feedback)}</p>}
        {state && signInRequired && !loginAllowed && <p className="text-secondary">{t('remoteLoginUnavailable')}</p>}
        {removed && management.error && !showConnections && <p role="alert" className="text-amber-700 dark:text-amber-400">{t(management.error)}</p>}
        {state?.owner && !signInRequired && (state.initializationFailure === RemoteInitializationFailure.IdentityUnreadable
          || state.initializationFailure === RemoteInitializationFailure.IdentityInvalid)
          && <p className="text-secondary">{t('remoteLocalIdentityRecoveryHelp')}</p>}
        {initializationFailed && state?.owner && !signInRequired
          && <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <button type="button" disabled={busy} className={ACTION_CLASS} onClick={() => { void submit({ retry: true }, DeviceAction.Retry); }}>
              {t(busy && activeAction === DeviceAction.Retry ? 'remoteLocalRechecking' : 'remoteLocalRecheck')}
            </button>
            {canResetIdentity && (
              <button type="button" disabled={busy} className={ACTION_CLASS} onClick={() => { setActionError(''); setResetIdentityOpen(true); }}>
                {t('remoteResetIdentityAction')}
              </button>
            )}
          </div>}
        {!initializationFailed && state?.owner && remoteControlOn && !signInRequired && !removed && !retired && !settling
          && (online ? Boolean(connectionFailure) || admissionPaused : state.connectionReason !== RemoteConnectionReason.Connecting)
          && <button type="button" disabled={busy || retryCooldown} className={ACTION_CLASS} onClick={() => { void submit({ retry: true }, DeviceAction.Retry); }}>
            {t(busy && activeAction === DeviceAction.Retry ? 'remoteReconnecting' : online && !admissionPaused ? 'retry' : 'remoteReconnect')}
          </button>}
        {displayedError && <div role="alert" className="text-red-600 dark:text-red-400">
          <p>{t(displayedError)}</p>
          <button type="button" disabled={busy} className={ACTION_CLASS} onClick={refresh}>{t('retry')}</button>
        </div>}
      </div>
    </section>
    {showConnections && <RemoteDeviceConnectionList snapshot={management} sectionRef={connectionsSection} />}
    <Modal isOpen={renameOpen} onClose={closeRename} onEscape={closeRename}
      overlayClassName="fixed inset-0 z-[60] modal-backdrop flex items-center justify-center p-4"
      className="w-full max-w-sm rounded-xl border border-border bg-background p-5 shadow-modal">
      <div ref={renameDialog} role="dialog" aria-modal="true" aria-labelledby={`${id}-rename-title`}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.target === nameInput.current && !event.nativeEvent.isComposing) {
            event.preventDefault(); void saveName();
          }
          if (event.key !== 'Tab') return;
          const focusable = renameDialog.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)');
          if (!focusable?.length) { event.preventDefault(); return; }
          const first = focusable[0]; const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }}>
        <h3 id={`${id}-rename-title`} className="text-base font-semibold">{t('remoteRenameDevice')}</h3>
        <label htmlFor={`${id}-device-name`} className="mb-2 mt-5 block text-sm">{t('remoteDeviceName')}</label>
        <input id={`${id}-device-name`} ref={nameInput} value={nameDraft} disabled={busy || !canRename}
          aria-invalid={Boolean(nameError)} aria-describedby={`${id}-${nameError ? 'name-error' : 'name-hint'}`}
          className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          onChange={event => { setNameDraft(event.target.value); setNameError(''); }} />
        <p id={`${id}-name-hint`} className="mt-2 text-xs leading-5 text-secondary">{t('remoteRenameHint')}</p>
        {nameError && <p id={`${id}-name-error`} role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{t(nameError)}</p>}
        {displayedError && <div role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
          <p>{t(displayedError)}</p><button type="button" disabled={busy} onClick={refresh} className={ACTION_CLASS}>{t('retry')}</button>
        </div>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={closeRename} className={SETTINGS_ACTION_BUTTON_CLASS}>{t('cancel')}</button>
          <button type="button" disabled={!canRename} onClick={() => { void saveName(); }} className={SETTINGS_PRIMARY_BUTTON_CLASS}>{t(busy ? 'saving' : 'save')}</button>
        </div>
      </div>
    </Modal>
    <Modal
      isOpen={resetIdentityOpen}
      onClose={() => { if (!busy) setResetIdentityOpen(false); }}
      onEscape={() => { if (!busy) setResetIdentityOpen(false); }}
      overlayClassName="fixed inset-0 z-[60] modal-backdrop flex items-center justify-center p-4"
      className="w-full max-w-md rounded-xl border border-border bg-background p-5 shadow-modal"
    >
      <div role="dialog" aria-modal="true" aria-labelledby={`${id}-reset-identity-title`}>
        <h3 id={`${id}-reset-identity-title`} className="text-base font-semibold text-foreground">
          {t('remoteResetIdentityModalTitle')}
        </h3>
        <p className="mt-2.5 text-xs leading-5 text-secondary">
          {t('remoteResetIdentityModalIntro')}
        </p>
        <ul className="mt-3 list-disc space-y-1.5 pl-4 text-xs leading-5 text-secondary">
          <li>{t('remoteResetIdentityModalPointPreserve')}</li>
          <li>{t('remoteResetIdentityModalPointSync')}</li>
          <li>{t('remoteResetIdentityModalPointOldDevice')}</li>
        </ul>
        {displayedError && (
          <p role="alert" className="mt-3 text-xs leading-5 text-red-600 dark:text-red-400">
            {t(displayedError)}
          </p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => setResetIdentityOpen(false)}
            className={SETTINGS_ACTION_BUTTON_CLASS}
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            disabled={busy || !canResetIdentity}
            onClick={() => { void submit({ resetIdentity: true }, DeviceAction.ResetIdentity); }}
            className={SETTINGS_PRIMARY_BUTTON_CLASS}
          >
            {t(busy && activeAction === DeviceAction.ResetIdentity ? 'remoteResettingIdentity' : 'remoteResetIdentityConfirm')}
          </button>
        </div>
      </div>
    </Modal>
  </div>;
}

export default RemoteDeviceSettings;
