import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  ArrowUturnLeftIcon,
  CheckIcon,
  DocumentDuplicateIcon,
  ExclamationTriangleIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { type DshPluginEntry } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { DshPluginHealth, DshPluginSurface } from '../../../shared/dshEngine/hostConstants';
import type { DshPluginPanel } from '../../../shared/dshEngine/pluginSlots';
import CardToggle from '../common/CardToggle';
import {
  MANAGEMENT_BODY_TEXT,
  MANAGEMENT_META_TEXT,
  MANAGEMENT_TITLE_TEXT,
} from '../common/managementTypography';
import Modal from '../common/Modal';
import { DshPluginVersionDrawer } from './DshPluginVersionDrawer';
import { PluginIconTile } from './PluginIconTile';
import { type PluginVersionCheckState } from './pluginUpdateViewModel';
import {
  getDshPluginPanelKey,
  hasEmbeddablePluginPanel,
  hasSessionExtension,
  resolvePluginSourceLabelKey,
  resolvePluginSurfaceLabelKey,
  SidebarPluginPlacement,
} from './pluginViewModel';

const PRIMARY_PILL_BUTTON_CLASS =
  'inline-flex h-8 flex-shrink-0 items-center gap-1.5 rounded-full bg-action px-5 '
  + `${MANAGEMENT_BODY_TEXT} font-semibold text-action-foreground transition-colors hover:bg-action-hover `
  + 'disabled:cursor-not-allowed disabled:opacity-50';

const CopiedField = {
  Package: 'package',
  Error: 'error',
} as const;
type CopiedField = typeof CopiedField[keyof typeof CopiedField];

export interface DshPluginDetailModalProps {
  plugin: DshPluginEntry | null;
  title: string;
  description?: string;
  versionLabel: string | null;
  hostHealthy: boolean;
  isBusy: boolean;
  pendingRestart: boolean;
  pendingVersionLabel: string | null;
  recommendedVersion: string | null;
  recommendedVersionLabel: string | null;
  checkedRegistry?: string | null;
  isRegistryUpdatable: boolean;
  versionCheck?: PluginVersionCheckState;
  canOpenPanel: boolean;
  canOpenFullDshView: boolean;
  sidebarPlacement?: SidebarPluginPlacement;
  hasSidebarOverflow: boolean;
  canRollback: boolean;
  rollbackVersionLabel: string | null;
  updatesBlocked: boolean;
  recoveryBlocked: boolean;
  toggleDisabled: boolean;
  toggleTitle?: string;
  removeDisabled: boolean;
  removeTitle?: string;
  pinDisabled: boolean;
  onClose: () => void;
  onOpenPanel: (panel?: DshPluginPanel) => void;
  onOpenFullDshView: () => void;
  onPinToSidebar: () => void;
  onRecheckVersions: () => void;
  onSelectUpdate: (version: string, registry?: string | null) => void;
  onRequestRollback: () => void;
  onToggleEnabled: () => void;
  onRequestRemove: () => void;
}

/**
 * App-Store style product detail dialog for an installed DSH plugin, aligned
 * with `SkillsManager` and `McpDetailModal`: identity + primary capsule CTA on
 * top, 4-column facts strip, scrollable details & version manager, and a fixed
 * management footer.
 */
export const DshPluginDetailModal: React.FC<DshPluginDetailModalProps> = ({
  plugin,
  title,
  description,
  versionLabel,
  hostHealthy,
  isBusy,
  pendingRestart,
  pendingVersionLabel,
  recommendedVersion,
  recommendedVersionLabel,
  checkedRegistry,
  isRegistryUpdatable,
  versionCheck,
  canOpenPanel,
  canOpenFullDshView,
  sidebarPlacement,
  hasSidebarOverflow,
  canRollback,
  rollbackVersionLabel,
  updatesBlocked,
  recoveryBlocked,
  toggleDisabled,
  toggleTitle,
  removeDisabled,
  removeTitle,
  pinDisabled,
  onClose,
  onOpenPanel,
  onOpenFullDshView,
  onPinToSidebar,
  onRecheckVersions,
  onSelectUpdate,
  onRequestRollback,
  onToggleEnabled,
  onRequestRemove,
}) => {
  const t = (key: string) => i18nService.t(key);
  const [copiedField, setCopiedField] = useState<CopiedField | null>(null);

  useEffect(() => {
    setCopiedField(null);
  }, [plugin?.name]);

  useEffect(() => {
    if (!copiedField) return undefined;
    const timer = setTimeout(() => setCopiedField(null), 1800);
    return () => clearTimeout(timer);
  }, [copiedField]);

  if (!plugin) return null;

  const isFailed = plugin.health === DshPluginHealth.Failed;
  const isPartial = plugin.health === DshPluginHealth.Partial;
  const hasErrorBanner = isFailed || isPartial || Boolean(plugin.errorCode) || Boolean(plugin.errorMessage?.trim());
  const hasPanel = hasEmbeddablePluginPanel(plugin);
  const isPinned = sidebarPlacement === SidebarPluginPlacement.Pinned;
  const isOverflow = hasSidebarOverflow && sidebarPlacement === SidebarPluginPlacement.Overflow;
  const canShowSidebarSection = hasPanel && plugin.enabled && !isFailed;
  const isHybrid = plugin.surface === DshPluginSurface.Hybrid;
  const showUpdatePrimary = Boolean(recommendedVersion && !pendingRestart);

  const statusStat = (() => {
    if (!plugin.enabled) {
      return { text: t('dshEcosystemDisabledBadge'), className: 'text-secondary' };
    }
    if (pendingRestart) {
      return {
        text: pendingVersionLabel
          ? `→ ${pendingVersionLabel}`
          : t('dshPluginsBadgePendingRestart'),
        className: 'text-amber-600 dark:text-amber-400',
      };
    }
    if (isFailed) {
      return { text: t('dshPluginHealth_failed'), className: 'text-red-600 dark:text-red-400' };
    }
    if (isPartial) {
      return { text: t('dshPluginHealth_partial'), className: 'text-red-600 dark:text-red-400' };
    }
    if (plugin.errorCode) {
      return { text: t('dshPluginsBadgeError'), className: 'text-red-600 dark:text-red-400' };
    }
    if (plugin.health) {
      return { text: t(`dshPluginHealth_${plugin.health}`), className: 'text-foreground' };
    }
    return { text: t('dshPluginHealth_running'), className: 'text-foreground' };
  })();

  const entryText = (() => {
    if (plugin.catalogPending) return t('dshPluginsLoading');
    if (plugin.isThemePlugin) return t('dshPluginsBadgeWebTheme');
    if (!hasPanel && hasSessionExtension(plugin)) return t('dshPluginsSessionExtension');
    if (!hasPanel) {
      return plugin.surface === DshPluginSurface.WebOnly
        ? t('dshPluginsBadgeWebOnly')
        : t('dshPluginsDetailEntryBackground');
    }
    if (!plugin.enabled) return t('dshPluginsDetailEntryHidden');
    if (isFailed) return t('dshPluginsDetailEntryUnavailable');
    if (isOverflow) return t('dshPluginsSidebarOverflowBadge');
    return t('dshPluginsSidebarPinnedBadge');
  })();

  const handleCopy = (field: CopiedField, text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedField(field);
    }).catch(() => {});
  };

  const errorCopyPayload = [plugin.errorCode, plugin.errorMessage].filter(Boolean).join(': ');

  return (
    <Modal
      isOpen
      onClose={onClose}
      onEscape={onClose}
      overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4"
      className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl border border-border bg-surface shadow-modal"
    >
      {/* Header: identity + single primary capsule CTA */}
      <div className="relative flex-shrink-0 px-6 pb-4 pt-6">
        <button
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className="absolute right-4 top-4 rounded-lg p-1.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <XMarkIcon className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-3.5 pr-9">
          <PluginIconTile
            icon={plugin.icon}
            className="h-14 w-14 rounded-2xl"
            iconClassName="h-7 w-7"
          />
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold leading-tight text-foreground">
              {title}
            </div>
            <button
              type="button"
              onClick={() => handleCopy(CopiedField.Package, plugin.name)}
              title={t('dshPluginsDetailCopyPackage')}
              className="mt-1 inline-flex max-w-full items-center gap-1 font-mono text-xs text-secondary transition-colors hover:text-foreground"
            >
              <span className="truncate">{plugin.name}</span>
              {copiedField === CopiedField.Package ? (
                <CheckIcon className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              ) : (
                <DocumentDuplicateIcon className="h-3.5 w-3.5 shrink-0 opacity-70" />
              )}
            </button>
          </div>

          {showUpdatePrimary && recommendedVersion ? (
            <button
              type="button"
              disabled={updatesBlocked}
              title={recommendedVersionLabel ? `→ ${recommendedVersionLabel}` : undefined}
              onClick={() => onSelectUpdate(recommendedVersion, checkedRegistry)}
              className={PRIMARY_PILL_BUTTON_CLASS}
            >
              {t('dshPluginsUpdateBtn')}
            </button>
          ) : canOpenPanel ? (
            <button
              type="button"
              onClick={() => onOpenPanel()}
              className={PRIMARY_PILL_BUTTON_CLASS}
            >
              {t('dshPluginsOpenPluginPanel')}
            </button>
          ) : canOpenFullDshView && hostHealthy ? (
            <button
              type="button"
              onClick={onOpenFullDshView}
              className={PRIMARY_PILL_BUTTON_CLASS}
            >
              <span>{t('dshPluginsOpenFullShort')}</span>
              <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0" />
            </button>
          ) : null}
        </div>
      </div>

      {/* App Store style 4-column facts strip */}
      <div className="grid flex-shrink-0 grid-cols-4 border-y border-border text-center">
        <div className="px-3 py-3">
          <div className={`${MANAGEMENT_META_TEXT} font-medium tracking-wide text-muted`}>
            {t('dshPluginsDetailStatStatus')}
          </div>
          <div className={`mt-1 truncate ${MANAGEMENT_BODY_TEXT} font-semibold ${statusStat.className}`}>
            {statusStat.text}
          </div>
        </div>
        <div className="border-l border-border px-3 py-3">
          <div className={`${MANAGEMENT_META_TEXT} font-medium tracking-wide text-muted`}>
            {t('dshPluginsDetailStatVersion')}
          </div>
          <div className={`mt-1 truncate font-mono ${MANAGEMENT_BODY_TEXT} font-semibold text-foreground`}>
            {versionLabel ?? '—'}
          </div>
        </div>
        <div className="border-l border-border px-3 py-3">
          <div className={`${MANAGEMENT_META_TEXT} font-medium tracking-wide text-muted`}>
            {t('dshPluginsDetailStatSource')}
          </div>
          <div className={`mt-1 truncate ${MANAGEMENT_BODY_TEXT} font-semibold text-foreground`}>
            {t(resolvePluginSourceLabelKey(plugin))}
          </div>
        </div>
        <div className="border-l border-border px-3 py-3">
          <div className={`${MANAGEMENT_META_TEXT} font-medium tracking-wide text-muted`}>
            {t('dshPluginsDetailStatEntry')}
          </div>
          <div className={`mt-1 truncate ${MANAGEMENT_BODY_TEXT} font-semibold text-foreground`}>
            {entryText}
          </div>
        </div>
      </div>

      {/* Scrollable body */}
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {hasErrorBanner && (
          <div className="flex items-start justify-between gap-3 rounded-xl border border-red-300/70 bg-red-50 px-3.5 py-2.5 text-xs leading-relaxed text-red-700 dark:border-red-800/70 dark:bg-red-950/35 dark:text-red-300">
            <div className="flex min-w-0 items-start gap-2">
              <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold">
                  {plugin.errorCode
                    ? `${t('dshPluginsDetailErrorHeading')} · ${plugin.errorCode}`
                    : t(isPartial ? 'dshPluginHealth_partial' : 'dshPluginHealth_failed')}
                </div>
                {plugin.errorMessage && (
                  <p className="mt-0.5 break-words">{plugin.errorMessage}</p>
                )}
              </div>
            </div>
            {errorCopyPayload && (
              <button
                type="button"
                onClick={() => handleCopy(CopiedField.Error, errorCopyPayload)}
                className="shrink-0 rounded-lg border border-current/25 px-2 py-1 text-xs font-medium transition-colors hover:bg-current/10"
              >
                {copiedField === CopiedField.Error ? t('copied') : t('copy')}
              </button>
            )}
          </div>
        )}

        <div>
          <h3 className={`mb-2 ${MANAGEMENT_BODY_TEXT} font-semibold text-foreground`}>
            {t('dshPluginsDetailAbout')}
          </h3>
          <p className={`whitespace-pre-wrap break-words ${MANAGEMENT_TITLE_TEXT} leading-relaxed text-secondary`}>
            {description || t('dshPluginsNoDescription')}
          </p>
        </div>

        {canOpenPanel && plugin.panels && plugin.panels.length > 1 && (
          <div className="flex flex-wrap gap-2">
            {plugin.panels.map(panel => (
              <button
                key={getDshPluginPanelKey(panel)}
                type="button"
                className="rounded-lg border border-border px-2.5 py-1.5 text-xs hover:bg-surface-raised"
                onClick={() => onOpenPanel(panel)}
              >
                {panel.label ?? panel.panelId}
              </button>
            ))}
          </div>
        )}
        {canShowSidebarSection && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised/40 px-3.5 py-3 text-xs">
            <div className="min-w-0">
              <div className="font-medium text-foreground">{t('dshPluginsDetailSidebarTitle')}</div>
              <div className="mt-0.5 text-secondary">
                {isOverflow
                  ? t('dshPluginsDetailSidebarOverflowDesc')
                  : t('dshPluginsDetailSidebarPinnedDesc')}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {showUpdatePrimary && canOpenPanel && (
                <button
                  type="button"
                  onClick={() => onOpenPanel()}
                  className="rounded-lg border border-border bg-surface px-2.5 py-1.5 font-medium text-foreground transition-colors hover:bg-surface-raised"
                >
                  {t('dshPluginsOpenPluginPanel')}
                </button>
              )}
              {isOverflow ? (
                <button
                  type="button"
                  disabled={pinDisabled}
                  onClick={onPinToSidebar}
                  className="rounded-lg bg-primary-muted px-2.5 py-1.5 font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('dshPluginsPinToSidebar')}
                </button>
              ) : isPinned ? (
                <span className="rounded-lg bg-primary-muted px-2.5 py-1.5 font-medium text-primary">
                  {t('dshPluginsPinnedState')}
                </span>
              ) : null}
            </div>
          </div>
        )}

        {isRegistryUpdatable && hostHealthy && (
          <div>
            <div className="flex items-center justify-between gap-2">
              <h3 className={`${MANAGEMENT_BODY_TEXT} font-semibold text-foreground`}>
                {t('dshPluginsDetailVersions')}
              </h3>
              {canRollback && rollbackVersionLabel && (
                <button
                  type="button"
                  disabled={recoveryBlocked}
                  title={t('dshRecoveryRollbackTooltip')}
                  onClick={onRequestRollback}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ArrowUturnLeftIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('dshRecoveryRollbackBtn').replace('{version}', rollbackVersionLabel)}</span>
                </button>
              )}
            </div>
            <DshPluginVersionDrawer
              installedVersion={plugin.version}
              check={versionCheck}
              disabled={updatesBlocked}
              onRecheck={onRecheckVersions}
              onSelectUpdate={onSelectUpdate}
            />
          </div>
        )}

        {!(isRegistryUpdatable && hostHealthy) && canRollback && rollbackVersionLabel && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-raised/40 px-3.5 py-3 text-xs">
            <span className="text-secondary">{t('dshRecoveryRollbackTooltip')}</span>
            <button
              type="button"
              disabled={recoveryBlocked}
              onClick={onRequestRollback}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1.5 font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ArrowUturnLeftIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{t('dshRecoveryRollbackBtn').replace('{version}', rollbackVersionLabel)}</span>
            </button>
          </div>
        )}

        <div>
          <h3 className={`mb-2 ${MANAGEMENT_BODY_TEXT} font-semibold text-foreground`}>
            {t('dshPluginsDetailInfo')}
          </h3>
          <div className="space-y-2 text-xs">
            <div className="flex items-start gap-2">
              <span className="w-20 flex-shrink-0 text-secondary">
                {t('dshPluginsDetailPackageName')}
              </span>
              <span className="min-w-0 break-all font-mono text-foreground">{plugin.name}</span>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-20 flex-shrink-0 text-secondary">
                {t('dshPluginsDetailSpecifier')}
              </span>
              <span className="min-w-0 break-all font-mono text-foreground">{plugin.specifier}</span>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-20 flex-shrink-0 text-secondary">
                {t('dshPluginsDetailSurface')}
              </span>
              <span className="min-w-0 text-foreground">
                {t(resolvePluginSurfaceLabelKey(plugin))}
              </span>
            </div>
          </div>
          {canOpenFullDshView && isHybrid && hostHealthy && (
            <p className={`mt-2.5 ${MANAGEMENT_META_TEXT} text-secondary`}>
              {t('dshWorkbenchHint')}
            </p>
          )}
        </div>
      </div>

      {/* Footer: enable toggle on left, remove action on right */}
      <div className="flex flex-shrink-0 items-center justify-between gap-3 border-t border-border px-6 py-3">
        <div className="flex items-center gap-2.5" title={toggleTitle}>
          <span className={`${MANAGEMENT_BODY_TEXT} text-secondary`}>{t('enable')}</span>
          {isBusy ? (
            <span className="inline-flex h-5 w-9 items-center justify-center">
              <ArrowPathIcon className="h-3.5 w-3.5 animate-spin text-secondary" />
            </span>
          ) : (
            <CardToggle
              isOn={plugin.enabled}
              label={plugin.enabled ? t('dshEcosystemDisableLabel') : t('dshEcosystemEnableLabel')}
              disabled={toggleDisabled}
              onToggle={onToggleEnabled}
            />
          )}
        </div>

        {plugin.removable !== false && (
          <button
            type="button"
            disabled={removeDisabled}
            title={removeTitle}
            onClick={onRequestRemove}
            className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-2 ${MANAGEMENT_BODY_TEXT} text-secondary transition-colors hover:bg-red-500/10 hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-45 dark:hover:text-red-400`}
          >
            <TrashIcon className="h-4 w-4" />
            {t('dshPluginsRemoveConfirmTitle')}
          </button>
        )}
      </div>
    </Modal>
  );
};
