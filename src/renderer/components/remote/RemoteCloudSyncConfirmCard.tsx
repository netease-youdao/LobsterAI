import {
  BuildingOffice2Icon,
  ChatBubbleLeftRightIcon,
  ComputerDesktopIcon,
  ExclamationTriangleIcon,
  LockClosedIcon,
} from '@heroicons/react/24/outline';
import type { LegacyOwnershipSummary } from '@shared/ownership/types';
import React from 'react';

import { i18nService } from '../../services/i18n';
import RemoteControlIcon from '../icons/RemoteControlIcon';
import {
  SETTINGS_ACTION_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from '../settings/SettingsLayout';

export const RemoteConfirmVariant = {
  Popover: 'popover',
  Settings: 'settings',
} as const;
export type RemoteConfirmVariant = typeof RemoteConfirmVariant[keyof typeof RemoteConfirmVariant];

const t = (key: string) => i18nService.t(key);

interface RemoteCloudSyncReassuranceBoxProps {
  summary: LegacyOwnershipSummary | null;
  compact?: boolean;
}

export const RemoteCloudSyncReassuranceBox: React.FC<RemoteCloudSyncReassuranceBoxProps> = ({
  summary,
  compact = false,
}) => {
  const account = summary?.account;
  const isEnterpriseScope = Boolean(summary?.isEnterpriseScope);

  return (
    <div className="space-y-2.5">
      <div
        className={`rounded-xl border border-border/70 bg-surface-raised/70 ${
          compact ? 'p-3' : 'p-3.5'
        } text-xs leading-5`}
      >
        <ul className="space-y-2 text-secondary">
          <li className="flex items-start gap-2">
            <ChatBubbleLeftRightIcon
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
              aria-hidden="true"
            />
            <span className="min-w-0 text-foreground/90">{t('remoteConfirmSyncContent')}</span>
          </li>
          <li className="flex items-start gap-2">
            <ComputerDesktopIcon
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
            <span className="min-w-0 text-foreground/90">{t('remoteConfirmLocalFilesSafe')}</span>
          </li>
          <li className="flex items-start gap-2">
            <LockClosedIcon
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-secondary"
              aria-hidden="true"
            />
            <span className="min-w-0">{t('remoteConfirmPrivacyControl')}</span>
          </li>
        </ul>

        {account && (
          <div className="mt-2.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border/60 pt-2 text-[11px] leading-4 text-secondary">
            <span>{t('remoteConfirmTargetAccount')}</span>
            <strong className="break-words font-medium text-foreground">
              {account.label}
            </strong>
            <span aria-hidden="true">·</span>
            <span>{account.scopeLabel}</span>
            {isEnterpriseScope && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">
                <BuildingOffice2Icon className="h-3 w-3" aria-hidden="true" />
                {t('cloudSyncBatchEnterpriseBadge')}
              </span>
            )}
          </div>
        )}
      </div>

      {isEnterpriseScope && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.08] px-2.5 py-2 text-[11px] leading-4 text-amber-800 dark:text-amber-300">
          <ExclamationTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0">{t('remoteConfirmEnterpriseHint')}</span>
        </div>
      )}
    </div>
  );
};

interface RemoteCloudSyncConfirmCardProps {
  variant: RemoteConfirmVariant;
  summary: LegacyOwnershipSummary | null;
  submitting: boolean;
  error?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export const RemoteCloudSyncConfirmCard: React.FC<RemoteCloudSyncConfirmCardProps> = ({
  variant,
  summary,
  submitting,
  error,
  onConfirm,
  onCancel,
}) => {
  const isPopover = variant === RemoteConfirmVariant.Popover;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isPopover || event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!submitting) onCancel();
  };

  return (
    <div
      role="region"
      aria-label={t('remoteRequiresCloudSyncTitle')}
      onKeyDown={handleKeyDown}
      className={
        isPopover
          ? 'space-y-3.5 px-5 pb-4 pt-3.5'
          : 'space-y-3 rounded-xl border border-border/80 bg-surface-raised/50 p-3.5'
      }
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className={`flex shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ${
            isPopover ? 'h-8 w-8' : 'h-7 w-7'
          }`}
        >
          <RemoteControlIcon className={isPopover ? 'h-[18px] w-[18px]' : 'h-4 w-4'} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className={`font-semibold text-foreground ${isPopover ? 'text-[14px] leading-5' : 'text-[13px] leading-5'}`}>
            {t('remoteRequiresCloudSyncTitle')}
          </h3>
          <p className="mt-0.5 text-xs leading-5 text-secondary">
            {t('remoteRequiresCloudSyncDesc')}
          </p>
        </div>
      </div>

      <RemoteCloudSyncReassuranceBox summary={summary} compact={isPopover} />

      {error && (
        <p role="alert" className="rounded-lg bg-destructive/[0.08] px-3 py-2 text-xs leading-5 text-red-700 dark:text-red-300">
          {t(error)}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          disabled={submitting}
          onClick={onCancel}
          className={
            isPopover
              ? 'rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50'
              : SETTINGS_ACTION_BUTTON_CLASS
          }
        >
          {t('cancel')}
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={onConfirm}
          className={
            isPopover
              ? 'rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'
              : SETTINGS_PRIMARY_BUTTON_CLASS
          }
        >
          {t(submitting ? 'saving' : 'remoteEnableBoth')}
        </button>
      </div>
    </div>
  );
};
