import { XMarkIcon } from '@heroicons/react/24/outline';
import type { LegacyOwnershipSummary } from '@shared/ownership/types';
import { QRCodeSVG } from 'qrcode.react';
import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { REMOTE_DEVICE_RETIRED_CODE, type RemoteConfigureRequest, RemoteConnectionReason } from '../../../shared/remote/constants';
import { RemoteTelemetryUiAction, RemoteTelemetryUiStage, RemoteTelemetryUiSurface } from '../../../shared/remote/telemetryUi';
import { getMobileAppEntry, MobileAppEntryKind } from '../../services/endpoints';
import { i18nService } from '../../services/i18n';
import { EnableRemoteCloudSyncOutcome, ownershipBatchService } from '../../services/ownershipBatch';
import { remoteSettingsService } from '../../services/remoteSettings';
import { showToast } from '../../utils/localFileActions';
import {
  isCloudSyncEnabled,
  isMobileRemoteOnline,
  needsRemoteSignIn,
  remoteAttention,
  remoteOwnerKey,
  remoteSettingsSwitchChecked,
} from '../settings/remoteControlState';
import SettingsSwitch from '../settings/SettingsSwitch';
import {
  RemoteCloudSyncConfirmCard,
  RemoteConfirmVariant,
} from './RemoteCloudSyncConfirmCard';
import {
  notifyRemoteEnabledWithCloudSync,
  resolveEnableRemoteErrorKey,
} from './remoteCloudSyncFlow';
import { ScheduleAccessList } from './ScheduleAccessList';

interface RemoteControlPopoverProps {
  anchorRef: React.RefObject<HTMLButtonElement>;
  onClose: () => void;
  onLogin: () => void;
  loginAllowed: boolean;
  onOpenDeviceManagement?: () => void;
  onShowScheduledTasks?: () => void;
}

const t = (key: string) => i18nService.t(key);
const RemoteSetting = { Connection: 'remoteControlEnabled', KeepAwake: 'keepAwakeEnabled' } as const;
type Setting = typeof RemoteSetting[keyof typeof RemoteSetting];
const ACTION_CLASS = 'text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50';
const StatusTone = { Online: 'online', Pending: 'pending', Warning: 'warning', Idle: 'idle' } as const;
type StatusTone = typeof StatusTone[keyof typeof StatusTone];
const STATUS_DOT_CLASS: Record<StatusTone, string> = {
  [StatusTone.Online]: 'bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.16)]',
  [StatusTone.Pending]: 'activity-indicator-dot bg-primary',
  [StatusTone.Warning]: 'bg-amber-500',
  [StatusTone.Idle]: 'bg-foreground/25',
};

export const getRemotePopoverPosition = (
  anchor: Pick<DOMRect, 'left' | 'top'>,
  height: number,
  viewport: { width: number; height: number },
): { left: number; top: number; width: number; maxHeight: number } => {
  const margin = 12;
  const width = Math.max(0, Math.min(320, viewport.width - margin * 2));
  const maxHeight = Math.max(0, viewport.height - margin * 2);
  return {
    left: Math.max(margin, Math.min(anchor.left, viewport.width - width - margin)),
    top: Math.max(margin, Math.min(anchor.top - 8 - height, viewport.height - Math.min(height, maxHeight) - margin)),
    width,
    maxHeight,
  };
};

class MobileEntryQrBoundary extends React.Component<{ children: React.ReactNode; fallback: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }
  render(): React.ReactNode {
    return this.state.failed
      ? this.props.fallback
      : this.props.children;
  }
}

export function RemoteControlPopover({ anchorRef, onClose, onLogin, loginAllowed, onOpenDeviceManagement, onShowScheduledTasks }: RemoteControlPopoverProps): React.ReactElement {
  const { state, busy, error } = useSyncExternalStore(
    remoteSettingsService.subscribe, remoteSettingsService.getSnapshot, remoteSettingsService.getSnapshot,
  );
  const telemetryOpened = useRef(false);
  useEffect(() => {
    if (!state?.accountEpoch || telemetryOpened.current) return;
    telemetryOpened.current = true;
    remoteSettingsService.telemetry(RemoteTelemetryUiSurface.Popover, RemoteTelemetryUiAction.Open, RemoteTelemetryUiStage.Open);
  }, [state?.accountEpoch]);
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const unmounted = useRef(false);
  const displayedEpoch = useRef<string>();
  const restoreFocus = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const confirmCheckSequence = useRef(0);
  const [activeSetting, setActiveSetting] = useState<Setting | null>(null);
  const [checkingCloudSync, setCheckingCloudSync] = useState(false);
  const [inlineConfirm, setInlineConfirm] = useState<{ summary: LegacyOwnershipSummary | null } | null>(null);
  const [confirmError, setConfirmError] = useState('');
  const [actionError, setActionError] = useState('');
  const [position, setPosition] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const inlineConfirmRef = useRef(false);
  inlineConfirmRef.current = Boolean(inlineConfirm);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const entry = getMobileAppEntry();
  const isDownload = entry.kind === MobileAppEntryKind.AppDownload;
  const signInRequired = needsRemoteSignIn(state);
  const retired = Boolean(!state?.initializationFailure && state?.errorCode === REMOTE_DEVICE_RETIRED_CODE);
  const cloudSyncOn = isCloudSyncEnabled(state);
  const online = isMobileRemoteOnline(state);
  const enabled = remoteSettingsSwitchChecked(state, RemoteSetting.Connection);
  const keepAwake = remoteSettingsSwitchChecked(state, RemoteSetting.KeepAwake);
  const connecting = Boolean(
    enabled && !online && !signInRequired && state?.connectionReason === RemoteConnectionReason.Connecting,
  );
  const displayedError = error || actionError;
  const attention = remoteAttention(state);
  const attentionIdentity = attention ? `${state?.accountEpoch ?? remoteOwnerKey(state)}:${attention.key}` : '';
  const [visibleAttention, setVisibleAttention] = useState('');
  useEffect(() => {
    if (!attentionIdentity) { setVisibleAttention(''); return; }
    if (attention?.immediate) { setVisibleAttention(attentionIdentity); return; }
    setVisibleAttention('');
    const timer = setTimeout(() => setVisibleAttention(attentionIdentity), 15000);
    return () => clearTimeout(timer);
  }, [attentionIdentity, attention?.immediate]);

  useLayoutEffect(() => {
    if (displayedEpoch.current && displayedEpoch.current !== state?.accountEpoch) {
      confirmCheckSequence.current += 1;
      onCloseRef.current();
      return;
    }
    displayedEpoch.current = state?.accountEpoch;
  }, [state?.accountEpoch]);

  useEffect(() => {
    if (!cloudSyncOn && !signInRequired) return;
    confirmCheckSequence.current += 1;
    setCheckingCloudSync(false);
    setInlineConfirm(null);
    setConfirmError('');
  }, [cloudSyncOn, signInRequired]);

  useLayoutEffect(() => {
    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor?.isConnected || !anchor.getClientRects().length) { onCloseRef.current(); return; }
      const rect = anchor.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) { onCloseRef.current(); return; }
      setPosition(getRemotePopoverPosition(rect, panelRef.current?.getBoundingClientRect().height ?? 0, {
        width: window.innerWidth, height: window.innerHeight,
      }));
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    if (anchorRef.current) observer?.observe(anchorRef.current);
    if (anchorRef.current?.parentElement) observer?.observe(anchorRef.current.parentElement);
    const sidebar = anchorRef.current?.closest('aside');
    if (sidebar) observer?.observe(sidebar);
    if (panelRef.current) observer?.observe(panelRef.current);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [anchorRef]);

  useEffect(() => {
    unmounted.current = false;
    closeButton.current?.focus();
    const anchor = anchorRef.current;
    const outside = (target: EventTarget | null) => target instanceof Node
      && !panelRef.current?.contains(target) && !anchorRef.current?.contains(target);
    const onPointerDown = (event: PointerEvent) => {
      if (outside(event.target)) onCloseRef.current();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!outside(event.target)) return;
      restoreFocus.current = false;
      onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      if (inlineConfirmRef.current) {
        if (!busyRef.current) {
          setInlineConfirm(null);
          setConfirmError('');
        }
        return;
      }
      onCloseRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      unmounted.current = true;
      confirmCheckSequence.current += 1;
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onKeyDown);
      if (restoreFocus.current && anchor?.isConnected && anchor.getClientRects().length) anchor.focus();
    };
  }, [anchorRef]);

  const startLogin = () => {
    if (!loginAllowed || busy) return;
    restoreFocus.current = false;
    onClose();
    onLogin();
  };

  const submit = async (changes: Pick<RemoteConfigureRequest, Setting>, setting: Setting): Promise<void> => {
    const snapshot = remoteSettingsService.getSnapshot();
    if (!state?.accountEpoch || state.accountEpoch !== snapshot.state?.accountEpoch) {
      onCloseRef.current();
      return;
    }
    if (busy || snapshot.busy) return;
    const epoch = state.accountEpoch;
    setActiveSetting(setting); setActionError('');
    try {
      await remoteSettingsService.submit(changes);
    } catch {
      if (!unmounted.current && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch) setActionError('remoteSaveFailed');
    } finally {
      if (!unmounted.current && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch) setActiveSetting(null);
    }
  };

  const startEnableWithCloudSync = async (): Promise<void> => {
    const snapshot = remoteSettingsService.getSnapshot();
    if (!state?.accountEpoch || state.accountEpoch !== snapshot.state?.accountEpoch) {
      onCloseRef.current();
      return;
    }
    if (busy || snapshot.busy || checkingCloudSync) return;
    const epoch = state.accountEpoch;
    const checkSeq = ++confirmCheckSequence.current;
    const isStillValid = () => (
      !unmounted.current
      && checkSeq === confirmCheckSequence.current
      && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch
    );
    setCheckingCloudSync(true);
    setActiveSetting(RemoteSetting.Connection);
    setActionError('');
    setConfirmError('');
    try {
      const prep = await ownershipBatchService.prepareEnableRemoteWithCloudSync({
        isStillValid,
        onBeforeOpenModal: () => {
          restoreFocus.current = false;
          onCloseRef.current();
        },
      });
      if (!isStillValid()) return;
      if (prep.outcome === EnableRemoteCloudSyncOutcome.NeedsInlineConfirm) {
        setInlineConfirm({ summary: prep.summary });
      }
    } catch {
      if (isStillValid()) setActionError('remoteSaveFailed');
    } finally {
      if (!unmounted.current && checkSeq === confirmCheckSequence.current) {
        setCheckingCloudSync(false);
        setActiveSetting(null);
      }
    }
  };

  const confirmInlineEnable = async (): Promise<void> => {
    const snapshot = remoteSettingsService.getSnapshot();
    if (!state?.accountEpoch || state.accountEpoch !== snapshot.state?.accountEpoch) {
      onCloseRef.current();
      return;
    }
    if (busy || snapshot.busy) return;
    const epoch = state.accountEpoch;
    setActiveSetting(RemoteSetting.Connection);
    setConfirmError('');
    try {
      const saved = await remoteSettingsService.submit({
        cloudSyncEnabled: true,
        remoteControlEnabled: true,
      });
      if (unmounted.current || epoch !== remoteSettingsService.getSnapshot().state?.accountEpoch) return;
      if (!saved) {
        setConfirmError(resolveEnableRemoteErrorKey());
        return;
      }
      setInlineConfirm(null);
      setConfirmError('');
      void ownershipBatchService.refreshSummary();
      notifyRemoteEnabledWithCloudSync();
    } catch {
      if (!unmounted.current && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch) {
        setConfirmError('remoteSaveFailed');
      }
    } finally {
      if (!unmounted.current && epoch === remoteSettingsService.getSnapshot().state?.accountEpoch) {
        setActiveSetting(null);
      }
    }
  };

  const toggle = (setting: Setting) => {
    const checked = remoteSettingsSwitchChecked(state, setting);
    if (signInRequired && !checked) { startLogin(); return; }
    if (setting === RemoteSetting.Connection && !checked && !cloudSyncOn) {
      void startEnableWithCloudSync();
      return;
    }
    void submit({ [setting]: !checked }, setting);
  };

  const openEntry = async () => {
    try {
      const result = await window.electron.shell.openExternal(entry.url);
      if (!result.success) showToast(t('remoteOpenLinkFailed'));
    } catch { showToast(t('remoteOpenLinkFailed')); }
  };
  const status: { key: string; tone: StatusTone } | null = !state
    ? (displayedError ? null : { key: 'remoteLoading', tone: StatusTone.Pending })
    : !state.owner ? { key: 'remoteSignedOut', tone: StatusTone.Idle }
      : signInRequired ? { key: 'remoteLoginExpired', tone: StatusTone.Warning }
        : retired ? { key: 'remoteDeviceRetired', tone: StatusTone.Warning }
          : online ? { key: 'remoteOnline', tone: StatusTone.Online }
            : connecting ? { key: 'remoteConnecting', tone: StatusTone.Pending }
              : !enabled ? { key: 'remoteDisabled', tone: StatusTone.Idle }
                : { key: 'remoteOffline', tone: StatusTone.Warning };

  const renderSwitch = (setting: Setting, checked: boolean, label: string) => {
    const switchPending = (busy || checkingCloudSync) && activeSetting === setting;
    return (
      <div className="flex min-h-[46px] items-center justify-between gap-3 py-2" aria-busy={switchPending}>
        <span className="min-w-0 flex-1 text-[13px] leading-5 text-foreground">{t(label)}</span>
        {switchPending && (
          <span role="status" className="shrink-0 text-[11px] text-secondary">{t('saving')}</span>
        )}
        <SettingsSwitch
          compact
          label={t(label)}
          checked={checked}
          disabled={busy || checkingCloudSync || !state || (signInRequired && !checked && !loginAllowed)}
          onClick={() => toggle(setting)}
        />
      </div>
    );
  };

  const renderHeader = () => (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id={`${id}-title`} className="truncate text-[15px] font-semibold leading-6 text-foreground">
          {t('remoteTitle')}
        </h2>
        {status && (
          <p role="status" className="mt-0.5 flex items-center gap-1.5 text-xs leading-4 text-secondary">
            <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_CLASS[status.tone]}`} />
            <span className="truncate">{t(status.key)}</span>
          </p>
        )}
      </div>
      <button
        ref={closeButton}
        type="button"
        aria-label={t('close')}
        onClick={onClose}
        className="-mr-1.5 -mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        <XMarkIcon className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );

  const showAttention = Boolean(attention && (attention.immediate || visibleAttention === attentionIdentity) && onOpenDeviceManagement);
  const hasNotices = showAttention || Boolean(state && signInRequired && !loginAllowed)
    || Boolean(displayedError) || Boolean(state?.keepAwakeError);

  const content = (
    <div
      ref={panelRef}
      id="remote-control-popover"
      role="dialog"
      aria-labelledby={`${id}-title`}
      style={position}
      className="remote-control-popover non-draggable fixed z-[110] w-80 max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] overflow-y-auto overscroll-contain rounded-[18px] border border-border bg-surface text-foreground"
      onClick={event => event.stopPropagation()}
    >
      {inlineConfirm ? (
        <>
          <div className="border-b border-border px-5 py-3.5">
            {renderHeader()}
          </div>
          <RemoteCloudSyncConfirmCard
            variant={RemoteConfirmVariant.Popover}
            summary={inlineConfirm.summary}
            submitting={busy && activeSetting === RemoteSetting.Connection}
            error={confirmError || undefined}
            onConfirm={() => { void confirmInlineEnable(); }}
            onCancel={() => {
              if (busy) return;
              setInlineConfirm(null);
              setConfirmError('');
            }}
          />
        </>
      ) : (
        <>
          <div className="remote-control-popover-hero px-5 pb-5 pt-4">
            {renderHeader()}

            <div className="mt-4 flex flex-col items-center text-center">
              <div className="rounded-2xl bg-white p-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.06),0_10px_24px_-8px_rgba(15,23,42,0.16)] ring-1 ring-black/[0.05] dark:ring-white/10">
                <MobileEntryQrBoundary fallback={
                  <div className="flex h-40 w-40 max-w-full flex-col items-center justify-center gap-2 px-4 text-center text-xs text-gray-600">
                    <p role="status">{t('remoteQrUnavailable')}</p>
                    <a
                      href={entry.url}
                      className={`${ACTION_CLASS} break-all`}
                      aria-label={`${t(isDownload ? 'remoteEntryDownloadLink' : 'remoteEntryLink')}: ${entry.url}`}
                      onClick={event => { event.preventDefault(); void openEntry(); }}
                    >
                      {entry.url}
                    </a>
                  </div>
                }>
                  <QRCodeSVG
                    value={entry.url}
                    size={160}
                    marginSize={4}
                    bgColor="#FFFFFF"
                    fgColor="#000000"
                    title={`${t(isDownload ? 'remoteQrAppDownload' : 'remoteQrOfficialSite')}: ${entry.url}`}
                  />
                </MobileEntryQrBoundary>
              </div>
              <p className="mt-3.5 text-[13px] font-medium leading-5 text-foreground">
                {t('remoteQrAppDownload')}
              </p>
              <p className="mt-0.5 text-xs leading-4 text-secondary">
                {t(isDownload ? 'remoteQrAppDownloadHint' : 'remoteDevicesBannerBenefits')}
              </p>
            </div>
          </div>

          <div className="divide-y divide-border border-t border-border px-5 py-1">
            {renderSwitch(RemoteSetting.Connection, enabled, 'remoteAllowConnection')}
            {renderSwitch(RemoteSetting.KeepAwake, keepAwake, 'remoteKeepAwake')}
          </div>

          {enabled && !signInRequired && (
            <ScheduleAccessList key={state?.accountEpoch} online={online}
              onOpenTasks={onShowScheduledTasks && (() => { restoreFocus.current = false; onClose(); onShowScheduledTasks(); })} />
          )}
          {hasNotices && (
            <div className="space-y-2 px-4 pb-4 pt-1 text-xs leading-5">
              {showAttention && attention && onOpenDeviceManagement && (
                <div role="status" className="flex items-start justify-between gap-3 rounded-xl bg-amber-500/[0.08] px-3 py-2 text-amber-800 dark:text-amber-300">
                  <span className="min-w-0">{t(attention.key)}</span>
                  <button
                    type="button"
                    className={`${ACTION_CLASS} shrink-0 font-medium`}
                    onClick={() => { restoreFocus.current = false; onClose(); onOpenDeviceManagement(); }}
                  >
                    {t('remoteDeviceManagement')}
                  </button>
                </div>
              )}
              {state && signInRequired && !loginAllowed && (
                <p className="px-1 text-secondary">{t('remoteLoginUnavailable')}</p>
              )}
              {displayedError && (
                <div role="alert" className="flex items-start justify-between gap-3 rounded-xl bg-destructive/[0.07] px-3 py-2 text-red-700 dark:text-red-300">
                  <p className="min-w-0">{t(displayedError)}</p>
                  <button
                    type="button"
                    disabled={busy}
                    className={`${ACTION_CLASS} shrink-0 font-medium`}
                    onClick={() => {
                      setActionError('');
                      remoteSettingsService.telemetry(RemoteTelemetryUiSurface.Popover, RemoteTelemetryUiAction.Refresh, RemoteTelemetryUiStage.Click);
                      void remoteSettingsService.refresh();
                    }}
                  >
                    {t('retry')}
                  </button>
                </div>
              )}
              {state?.keepAwakeError && (
                <div role="alert" className="flex items-start justify-between gap-3 rounded-xl bg-amber-500/[0.08] px-3 py-2 text-amber-800 dark:text-amber-300">
                  <p className="min-w-0">{t(state.keepAwakeEnabled ? 'remoteKeepAwakeFailed' : 'remoteKeepAwakeDisableFailed')}</p>
                  {!signInRequired && (
                    <button
                      type="button"
                      disabled={busy}
                      className={`${ACTION_CLASS} shrink-0 font-medium`}
                      onClick={() => { void submit({ keepAwakeEnabled: state.keepAwakeEnabled ?? true }, RemoteSetting.KeepAwake); }}
                    >
                      {t('retry')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
