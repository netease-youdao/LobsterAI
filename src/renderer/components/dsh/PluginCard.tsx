import { ArrowPathIcon } from '@heroicons/react/24/outline';
import React from 'react';

import { type DshPluginEntry } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import CardOverflowMenu, { type CardOverflowMenuItem } from '../common/CardOverflowMenu';
import CardToggle from '../common/CardToggle';
import { MANAGEMENT_META_TEXT, MANAGEMENT_TITLE_TEXT } from '../common/managementTypography';
import { PluginIconTile } from './PluginIconTile';
import {
  type PluginCardStatusBadge,
  PluginCardStatusTone,
} from './pluginViewModel';

/** Match the skill and MCP cards: reveal the overflow trigger on hover, focus, or while open. */
const CARD_ACTION_REVEAL_CLASS =
  'invisible group-hover:visible group-focus-within:visible aria-expanded:visible';

const STATUS_BADGE_CLASS: Record<PluginCardStatusTone, string> = {
  [PluginCardStatusTone.Danger]: 'bg-red-500/10 text-red-600 dark:text-red-400',
  [PluginCardStatusTone.Warning]: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  [PluginCardStatusTone.Primary]: 'bg-primary-muted text-primary',
  [PluginCardStatusTone.Neutral]: 'bg-surface-raised text-secondary',
};

export interface PluginCardProps {
  plugin: DshPluginEntry;
  title: string;
  description?: string;
  versionLabel: string | null;
  statusBadge: PluginCardStatusBadge | null;
  hasIssue: boolean;
  canOpenPanel: boolean;
  recommendedVersionLabel: string | null;
  updateDisabled: boolean;
  isBusy: boolean;
  toggleDisabled: boolean;
  toggleTitle?: string;
  highlighted: boolean;
  menuItems: CardOverflowMenuItem[];
  onOpenDetail: () => void;
  onOpenPanel: () => void;
  onUpdate: () => void;
  onToggleEnabled: () => void;
}

/**
 * App-Store style card for an installed DSH plugin, aligned with the installed
 * skill card layout in `SkillsManager`.
 */
export const PluginCard: React.FC<PluginCardProps> = ({
  plugin,
  title,
  description,
  versionLabel,
  statusBadge,
  hasIssue,
  canOpenPanel,
  recommendedVersionLabel,
  updateDisabled,
  isBusy,
  toggleDisabled,
  toggleTitle,
  highlighted,
  menuItems,
  onOpenDetail,
  onOpenPanel,
  onUpdate,
  onToggleEnabled,
}) => {
  const t = (key: string) => i18nService.t(key);
  const errorPreview = hasIssue ? plugin.errorMessage?.trim() : undefined;
  const showUpdateButton = Boolean(recommendedVersionLabel);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpenDetail}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpenDetail();
        }
      }}
      className={`group flex min-w-0 cursor-pointer flex-col rounded-2xl border border-border bg-surface p-4 transition-colors hover:bg-surface-raised/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
        highlighted ? 'bg-primary/5 ring-2 ring-primary/45' : ''
      }`}
    >
      {/* Top row: uniform icon, single-line title, hover overflow, and resting toggle. */}
      <div className="mb-3 flex items-center gap-2.5">
        <div className={plugin.enabled ? 'transition-opacity' : 'opacity-50 transition-opacity'}>
          <PluginIconTile icon={plugin.icon} />
        </div>
        <div
          className={`min-w-0 flex-1 truncate ${MANAGEMENT_TITLE_TEXT} font-semibold leading-snug ${
            plugin.enabled ? 'text-foreground' : 'text-secondary'
          }`}
        >
          {title}
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          {menuItems.length > 0 && (
            <CardOverflowMenu
              className={CARD_ACTION_REVEAL_CLASS}
              items={menuItems}
              menuWidthPx={176}
            />
          )}
          {isBusy ? (
            <span className="inline-flex h-5 w-9 flex-shrink-0 items-center justify-center">
              <ArrowPathIcon className="h-3.5 w-3.5 animate-spin text-secondary" />
            </span>
          ) : (
            <span title={toggleTitle}>
              <CardToggle
                isOn={plugin.enabled}
                label={plugin.enabled ? t('dshEcosystemDisableLabel') : t('dshEcosystemEnableLabel')}
                disabled={toggleDisabled}
                onToggle={onToggleEnabled}
              />
            </span>
          )}
        </div>
      </div>

      {/* Middle row: fixed 2-line slot so every card shares the same height. */}
      {errorPreview ? (
        <p
          title={errorPreview}
          className="mb-3 line-clamp-2 min-h-[2.6em] text-xs leading-relaxed text-red-600 dark:text-red-400"
        >
          {errorPreview}
        </p>
      ) : description ? (
        <p
          title={description}
          className={`mb-3 line-clamp-2 min-h-[2.6em] text-xs leading-relaxed text-secondary ${
            plugin.enabled ? '' : 'opacity-70'
          }`}
        >
          {description}
        </p>
      ) : (
        <p className="mb-3 line-clamp-2 min-h-[2.6em] text-xs leading-relaxed text-secondary/60">
          {t('dshPluginsNoDescription')}
        </p>
      )}

      {/* Bottom row: at most one status pill + version on left, one pill CTA on right. */}
      <div className={`mt-auto flex min-h-7 items-center justify-between gap-2 ${MANAGEMENT_META_TEXT} text-muted`}>
        <div className="flex min-w-0 items-center gap-1.5">
          {statusBadge && (
            <span
              title={statusBadge.tooltipKey ? t(statusBadge.tooltipKey) : undefined}
              className={`flex-shrink-0 rounded px-1.5 py-0.5 font-medium ${STATUS_BADGE_CLASS[statusBadge.tone]}`}
            >
              {t(statusBadge.labelKey)}
            </span>
          )}
          {versionLabel && (
            <span className="truncate font-mono text-secondary/80">{versionLabel}</span>
          )}
        </div>

        {showUpdateButton ? (
          <button
            type="button"
            disabled={updateDisabled}
            title={recommendedVersionLabel ? `→ ${recommendedVersionLabel}` : undefined}
            onClick={(event) => {
              event.stopPropagation();
              onUpdate();
            }}
            className={`inline-flex h-7 flex-shrink-0 items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 ${MANAGEMENT_META_TEXT} font-medium text-emerald-600 transition-colors hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-50 dark:text-emerald-400`}
          >
            {t('dshPluginsUpdateBtn')}
          </button>
        ) : canOpenPanel ? (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenPanel();
            }}
            className={`inline-flex h-7 flex-shrink-0 items-center rounded-full bg-surface-raised px-3 ${MANAGEMENT_META_TEXT} font-medium text-foreground transition-colors hover:bg-border`}
          >
            {t('dshPluginsOpenBtn')}
          </button>
        ) : null}
      </div>
    </div>
  );
};
