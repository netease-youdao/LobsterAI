import {
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  ShieldExclamationIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React from 'react';

import {
  type DshProfileRecoveryState,
  isAutomaticBaseMode,
  RecoveryAction,
  RestoreReason,
} from '../../../shared/dshEngine/pluginRecovery';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';
import { SETTINGS_DESCRIPTION_TEXT } from '../settings/settingsTypography';
import { DshRecoveryDetails } from './DshRecoveryNotice';
import {
  PluginRecoveryBannerKind,
  type PluginRecoveryBannerState,
} from './pluginRecoveryViewModel';
import { formatPluginVersion } from './pluginViewModel';

export type ConfirmableRecoveryAction =
  | typeof RecoveryAction.Safe
  | typeof RecoveryAction.Normal
  | typeof RecoveryAction.Restore
  | typeof RecoveryAction.Discard;

const t = (key: string) => i18nService.t(key);

function fillTemplate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.split(`{${key}}`).join(value),
    template,
  );
}

const AMBER_BANNER =
  'border-amber-400/50 bg-amber-50/80 text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200';
const RED_BANNER =
  'border-red-300/70 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-300';
const NEUTRAL_BANNER =
  'border-border bg-surface text-foreground';
const SUCCESS_BANNER =
  'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';

const SECONDARY_BTN =
  'shrink-0 rounded-lg border border-current/25 px-2.5 py-1 text-xs font-medium transition-colors hover:bg-current/10 disabled:cursor-not-allowed disabled:opacity-50';
const PRIMARY_AMBER_BTN =
  'shrink-0 rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50';

const PROFILE_BASE_BANNER =
  'border-amber-400/50 bg-amber-50/80 text-foreground dark:border-amber-500/40 dark:bg-amber-950/30';
const BACKUP_BTN =
  'shrink-0 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised';

interface PluginProfileRecoveryBannerProps {
  state?: DshProfileRecoveryState;
  hasBackup: boolean;
  blocked: boolean;
  repairing: boolean;
  onRepair: () => void;
  onRevealBackup: () => void;
}

export const PluginProfileRecoveryBanner: React.FC<PluginProfileRecoveryBannerProps> = ({
  state,
  hasBackup,
  blocked,
  repairing,
  onRepair,
  onRevealBackup,
}) => {
  if (!state) return null;

  const automatic = isAutomaticBaseMode(state);
  return (
    <div
      role="status"
      className={`flex flex-wrap items-start justify-between gap-3 rounded-xl border px-3.5 py-3 text-xs ${
        automatic ? PROFILE_BASE_BANNER : NEUTRAL_BANNER
      }`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {automatic ? (
          <ShieldExclamationIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        ) : (
          <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
        )}
        <div className="min-w-0 flex-1">
          <DshRecoveryDetails
            state={state}
            blocked={blocked}
            repairing={repairing}
            error={null}
            onRepair={onRepair}
          />
        </div>
      </div>
      {hasBackup && (
        <button type="button" onClick={onRevealBackup} className={BACKUP_BTN}>
          {t('openClawRepairViewBackup')}
        </button>
      )}
    </div>
  );
};

interface PluginRecoveryBannerProps {
  banner: PluginRecoveryBannerState | null;
  pluginTitle: string;
  isSafeMode: boolean;
  hideSafeModeToggle?: boolean;
  restarting: boolean;
  blocked: boolean;
  onRestart: () => void;
  onRefresh: () => void;
  onRequestAction: (action: ConfirmableRecoveryAction) => void;
  onClearStale: () => void;
  onDismissRestored: (noticeKey: string) => void;
}

export const PluginRecoveryBanner: React.FC<PluginRecoveryBannerProps> = ({
  banner,
  pluginTitle,
  isSafeMode,
  hideSafeModeToggle = false,
  restarting,
  blocked,
  onRestart,
  onRefresh,
  onRequestAction,
  onClearStale,
  onDismissRestored,
}) => {
  if (!banner) return null;

  const formatVersion = (version?: string) => formatPluginVersion(version) ?? version ?? '';

  switch (banner.kind) {
    case PluginRecoveryBannerKind.Error:
      return (
        <div
          role="alert"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${RED_BANNER}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ExclamationTriangleIcon className="h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{t(`dshRecoveryError_${banner.error}`)}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={blocked}
              onClick={onRefresh}
              className={SECONDARY_BTN}
            >
              {t('dshRecoveryRefreshAction')}
            </button>
            {!hideSafeModeToggle && (
              <button
                type="button"
                disabled={blocked}
                onClick={() => onRequestAction(isSafeMode ? RecoveryAction.Normal : RecoveryAction.Safe)}
                className={SECONDARY_BTN}
              >
                {t(isSafeMode ? 'dshRecoveryAction_normal' : 'dshRecoveryAction_safe')}
              </button>
            )}
          </div>
        </div>
      );

    case PluginRecoveryBannerKind.SafeMode:
      return (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${AMBER_BANNER}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ShieldExclamationIcon className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0">{t('dshRecoverySafeActive')}</span>
          </div>
          <button
            type="button"
            disabled={blocked}
            onClick={() => onRequestAction(RecoveryAction.Normal)}
            className={PRIMARY_AMBER_BTN}
          >
            {restarting ? t('dshPluginsRestarting') : t('dshRecoveryExitAndRestart')}
          </button>
        </div>
      );

    case PluginRecoveryBannerKind.Switching:
      return (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs text-secondary ${NEUTRAL_BANNER}`}
        >
          <ArrowPathIcon className="h-4 w-4 shrink-0 animate-spin" />
          <span>
            {fillTemplate(t('dshRecoverySwitchingBanner'), { name: pluginTitle })}
          </span>
        </div>
      );

    case PluginRecoveryBannerKind.HostFailed:
      return (
        <div
          role="alert"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${AMBER_BANNER}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0">{t('dshRecoveryHostFailedBanner')}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={blocked}
              onClick={() => onRequestAction(RecoveryAction.Safe)}
              className={SECONDARY_BTN}
            >
              {t('dshRecoveryAction_safe')}
            </button>
            <button
              type="button"
              disabled={restarting || blocked}
              onClick={onRestart}
              className={PRIMARY_AMBER_BTN}
            >
              {restarting ? t('dshPluginsRestarting') : t('dshEcosystemRestartHost')}
            </button>
          </div>
        </div>
      );

    case PluginRecoveryBannerKind.PendingUpdate:
      return (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${AMBER_BANNER}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0">
              {fillTemplate(t('dshRecoveryPendingBanner'), {
                name: pluginTitle,
                version: formatVersion(banner.to),
              })}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={blocked}
              onClick={() => onRequestAction(RecoveryAction.Discard)}
              className={SECONDARY_BTN}
            >
              {t('dshRecoveryAction_discard')}
            </button>
            <button
              type="button"
              disabled={restarting || blocked}
              onClick={onRestart}
              className={PRIMARY_AMBER_BTN}
            >
              {restarting ? t('dshPluginsRestarting') : t('dshPluginsRestartNow')}
            </button>
          </div>
        </div>
      );

    case PluginRecoveryBannerKind.RestartRequired:
      return (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${AMBER_BANNER}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0">{t('dshPluginsRestartRequiredBanner')}</span>
          </div>
          <button
            type="button"
            disabled={restarting || blocked}
            onClick={onRestart}
            className={PRIMARY_AMBER_BTN}
          >
            {restarting ? t('dshPluginsRestarting') : t('dshPluginsRestartNow')}
          </button>
        </div>
      );

    case PluginRecoveryBannerKind.StaleUpdate:
      return (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${AMBER_BANNER}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0">
              {fillTemplate(t('dshRecoveryStaleBanner'), {
                name: pluginTitle,
                version: formatVersion(banner.to),
              })}
            </span>
          </div>
          <button
            type="button"
            disabled={blocked}
            onClick={onClearStale}
            className={SECONDARY_BTN}
          >
            {t('dshRecoveryClearStaleAction')}
          </button>
        </div>
      );

    case PluginRecoveryBannerKind.Restored: {
      const isAuto = banner.restoreReason === RestoreReason.Auto;
      const messageKey = isAuto ? 'dshRecoveryRestoredAutoBanner' : 'dshRecoveryRestoredBanner';
      return (
        <div
          role="status"
          className={`flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs ${
            isAuto ? AMBER_BANNER : SUCCESS_BANNER
          }`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {isAuto ? (
              <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            ) : (
              <CheckCircleIcon className="h-4 w-4 shrink-0" />
            )}
            <span className="min-w-0">
              {fillTemplate(t(messageKey), {
                name: pluginTitle,
                version: formatVersion(banner.from),
              })}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onDismissRestored(banner.noticeKey)}
            className="shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
            aria-label={t('close')}
          >
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      );
    }
  }
};

interface PluginRecoveryConfirmModalProps {
  action: ConfirmableRecoveryAction | null;
  pluginTitle: string;
  fromVersion?: string;
  toVersion?: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (action: ConfirmableRecoveryAction) => void;
}

export const PluginRecoveryConfirmModal: React.FC<PluginRecoveryConfirmModalProps> = ({
  action,
  pluginTitle,
  fromVersion,
  toVersion,
  busy,
  onCancel,
  onConfirm,
}) => {
  if (!action) return null;

  const fromLabel = formatPluginVersion(fromVersion) ?? fromVersion ?? '';
  const toLabel = formatPluginVersion(toVersion) ?? toVersion ?? '';
  const vars = { name: pluginTitle, from: fromLabel, to: toLabel };

  const title = fillTemplate(t(`dshRecoveryConfirmTitle_${action}`), vars);
  const body = fillTemplate(t(`dshRecoveryConfirmBody_${action}`), vars);
  const confirmLabel = fillTemplate(t(`dshRecoveryConfirmBtn_${action}`), vars);

  const dismiss = () => {
    if (!busy) onCancel();
  };

  return (
    <Modal
      isOpen
      onClose={dismiss}
      onEscape={dismiss}
      overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
      className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
    >
      <h3 className="text-base font-semibold text-foreground">{title}</h3>
      <p className={`mt-2 leading-relaxed ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>{body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={dismiss}
          className="rounded-xl border border-border px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('cancel')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onConfirm(action)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-action px-3.5 py-1.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy && <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />}
          {busy ? t('loading') : confirmLabel}
        </button>
      </div>
    </Modal>
  );
};
