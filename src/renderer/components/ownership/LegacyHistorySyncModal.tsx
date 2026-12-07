import {
  BuildingOffice2Icon,
  CheckCircleIcon,
  ChevronRightIcon,
  CloudArrowUpIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
} from '@shared/ownership/constants';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { authService } from '../../services/auth';
import { i18nService } from '../../services/i18n';
import {
  LegacyBatchModalMode,
  ownershipBatchService,
} from '../../services/ownershipBatch';
import { remoteSettingsService } from '../../services/remoteSettings';
import Modal from '../common/Modal';
import RemoteControlIcon from '../icons/RemoteControlIcon';
import { RemoteCloudSyncReassuranceBox } from '../remote/RemoteCloudSyncConfirmCard';
import {
  filterLegacyBatchGroups,
  getLegacyGroupSelectionState,
  LEGACY_BATCH_GROUP_PAGE_SIZE,
  resolveLegacyGroupLabel,
  shouldAutoCollapseLegacyGroups,
} from './legacyBatchFilter';

const t = (key: string) => i18nService.t(key);

function EnableSyncProgress() {
  const { state } = useSyncExternalStore(remoteSettingsService.subscribe, remoteSettingsService.getSnapshot);
  return <>{t(state?.accountTransitionPending ? 'remoteAccountTransitionWaiting' : 'cloudSyncBatchCommitting')}</>;
}

const formatCount = (key: string, values: Record<string, string | number>): string => {
  let text = t(key);
  for (const [name, value] of Object.entries(values)) {
    text = text.replace(`{${name}}`, String(value));
  }
  return text;
};

const formatDate = (timestamp: number): string => {
  if (!timestamp) return '';
  try {
    return new Date(timestamp).toLocaleDateString();
  } catch {
    return '';
  }
};

const LegacyHistorySyncModal: React.FC = () => {
  const panel = useSyncExternalStore(
    ownershipBatchService.subscribePanel,
    ownershipBatchService.getPanelSnapshot,
    ownershipBatchService.getPanelSnapshot,
  );
  const dialog = useRef<HTMLDivElement>(null);
  const focusReturn = useRef<HTMLElement | null>(null);
  const open = panel !== null;
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [visibleTaskLimits, setVisibleTaskLimits] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!open) return;
    focusReturn.current = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => dialog.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      if (focusReturn.current?.isConnected) focusReturn.current.focus();
    };
  }, [open]);

  const previewPlanId = panel?.preview?.planId ?? '';
  useEffect(() => {
    setSearchQuery('');
    setExpandedGroups({});
    setVisibleTaskLimits({});
  }, [open, previewPlanId]);

  const previewGroups = panel?.preview?.groups;
  const defaultAgentLabel = t('cloudSyncBatchDefaultAgentLabel');
  const autoCollapseGroups = useMemo(
    () => shouldAutoCollapseLegacyGroups(previewGroups ?? []),
    [previewGroups],
  );
  const filteredGroups = useMemo(
    () => filterLegacyBatchGroups(previewGroups ?? [], searchQuery, defaultAgentLabel),
    [previewGroups, searchQuery, defaultAgentLabel],
  );
  const groupById = useMemo(
    () => new Map((previewGroups ?? []).map(group => [group.agentId, group])),
    [previewGroups],
  );
  const hasSearchQuery = searchQuery.trim().length > 0;

  if (!panel) return null;

  const preview = panel.preview;
  const result = panel.result;
  const progress = panel.progress;
  const reason = panel.error || (preview && !preview.eligible ? preview.reason : undefined);
  const authRequired = reason === OwnershipErrorCode.AuthRequired;

  const handleClose = () => {
    if (panel.committing) return;
    if (panel.mode === LegacyBatchModalMode.AutoPrompt && !panel.result) {
      void ownershipBatchService.dismissOrClose();
      return;
    }
    ownershipBatchService.close();
  };

  const trapFocus = (event: React.KeyboardEvent) => {
    if (event.key !== 'Tab') return;
    const items = Array.from(
      dialog.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), summary, [href], [tabindex="0"]',
      ) ?? [],
    );
    if (!items.length) {
      event.preventDefault();
      return;
    }
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.shiftKey && index <= 0) {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (!event.shiftKey && (index < 0 || index === items.length - 1)) {
      event.preventDefault();
      items[0].focus();
    }
  };

  const isConfirmEnableBoth = panel.mode === LegacyBatchModalMode.ConfirmEnableBoth;
  const titleKey = result
    ? (result.status === OwnershipBatchStatus.Completed && result.deferredAgentIds.length === 0
      ? 'cloudSyncBatchResultTitle'
      : 'cloudSyncBatchResultPartialTitle')
    : isConfirmEnableBoth
      ? 'remoteRequiresCloudSyncTitle'
      : panel.mode === LegacyBatchModalMode.EnableCloudSync
        ? (panel.alsoEnableRemoteControl
          ? 'cloudSyncBatchEnableBothModalTitle'
          : 'cloudSyncBatchEnableModalTitle')
        : 'cloudSyncBatchModalTitle';

  const canSwitchScope = !isConfirmEnableBoth
    && !result
    && !panel.committing
    && (panel.scope === OwnershipBatchScope.AllLegacy || panel.scope === OwnershipBatchScope.Recent30Days);

  const selectedSessionSet = new Set(panel.selectedSessionIds);
  const selectedAgentSet = new Set(panel.selectedAgentIds);
  const selectedCount = panel.customizing
    ? panel.selectedSessionIds.length
    : (preview?.eligibleSessionCount ?? 0);
  const selectedAgentCount = panel.customizing
    ? panel.selectedAgentIds.length
    : (preview?.eligibleAgentCount ?? 0);

  const toggleGroupExpanded = (agentId: string, currentlyExpanded: boolean) => {
    setExpandedGroups(prev => ({
      ...prev,
      [agentId]: !currentlyExpanded,
    }));
  };

  const showMoreTasks = (agentId: string) => {
    setVisibleTaskLimits(prev => ({
      ...prev,
      [agentId]: (prev[agentId] ?? LEGACY_BATCH_GROUP_PAGE_SIZE) + LEGACY_BATCH_GROUP_PAGE_SIZE,
    }));
  };

  const hasCommitTarget = Boolean(
    preview?.eligible
    && !panel.loading
    && !panel.committing
    && (panel.customizing ? (selectedCount > 0 || selectedAgentCount > 0) : true),
  );

  const primaryLabel = panel.mode === LegacyBatchModalMode.EnableCloudSync
    ? (panel.customizing
      ? formatCount('cloudSyncBatchActionSyncSelected', { count: selectedCount })
      : t('cloudSyncBatchActionEnableAndSync'))
    : (panel.customizing || panel.scope === OwnershipBatchScope.Selected
      ? formatCount('cloudSyncBatchActionSyncSelected', { count: selectedCount })
      : t('cloudSyncBatchActionSyncAll'));

  const progressPercent = progress && progress.totalSessions > 0
    ? Math.min(100, Math.round((progress.processedSessions / progress.totalSessions) * 100))
    : 0;

  return (
    <Modal
      onClose={handleClose}
      onEscape={handleClose}
      overlayClassName="fixed inset-0 z-[95] flex items-center justify-center bg-black/40"
      className={`mx-4 flex max-h-[85vh] w-full ${isConfirmEnableBoth ? 'max-w-md' : 'max-w-xl'} flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-xl`}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="legacy-history-sync-title"
        tabIndex={-1}
        onKeyDown={trapFocus}
        className="flex min-h-0 flex-col outline-none"
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-border px-6 py-4">
          {result ? (
            <CheckCircleIcon className="h-5 w-5 shrink-0 text-emerald-500" aria-hidden="true" />
          ) : isConfirmEnableBoth || panel.alsoEnableRemoteControl ? (
            <RemoteControlIcon className="h-5 w-5 shrink-0 text-primary" />
          ) : (
            <CloudArrowUpIcon className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          )}
          <h2 id="legacy-history-sync-title" className="text-base font-medium text-foreground">
            {t(titleKey)}
          </h2>
        </div>

        <div className="min-h-0 space-y-4 overflow-auto px-6 py-5 text-sm text-foreground" aria-live="polite">
          {panel.loading && (
            <p className="text-secondary">{t('loading')}</p>
          )}

          {isConfirmEnableBoth ? (
            !panel.loading && (
              <>
                <p className="leading-6 text-secondary">
                  {t('remoteRequiresCloudSyncDesc')}
                </p>
                <RemoteCloudSyncReassuranceBox summary={panel.summary ?? null} />
                {reason && (
                  <p role="alert" className="rounded-lg bg-destructive/[0.08] p-3 text-sm text-red-700 dark:text-red-300">
                    {t(typeof reason === 'object' ? reason.messageKey : `ownershipError_${reason}`)}
                  </p>
                )}
              </>
            )
          ) : (
            <>
              {panel.committing && (
                <div className="space-y-3 rounded-xl border border-border bg-surface-raised p-4">
                  <p className="font-medium text-foreground">{panel.mode === LegacyBatchModalMode.EnableCloudSync ? <EnableSyncProgress /> : t('cloudSyncBatchCommitting')}</p>
                  {progress && progress.totalSessions > 0 && (
                    <>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-border">
                        <div
                          className="h-full rounded-full bg-primary transition-[width] duration-200"
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                      <p className="text-xs text-secondary">
                        {formatCount('cloudSyncBatchProgressLabel', {
                          processed: progress.processedSessions,
                          total: progress.totalSessions,
                        })}
                      </p>
                    </>
                  )}
                </div>
              )}

              {result && !panel.committing && (
                <div className="space-y-3">
                  <p className="leading-6 text-foreground">
                    {formatCount('cloudSyncBatchResultSummary', {
                      committed: result.committedSessionIds.length,
                    })}
                  </p>
                  {result.skippedBusySessionIds.length > 0 && (
                    <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-300">
                      {formatCount('cloudSyncBatchResultSkippedBusy', {
                        count: result.skippedBusySessionIds.length,
                      })}
                    </p>
                  )}
                  {result.skippedIneligibleCount > 0 && (
                    <p className="rounded-lg bg-surface-raised px-3 py-2 text-xs leading-5 text-secondary">
                      {formatCount('cloudSyncBatchResultSkippedIneligible', {
                        count: result.skippedIneligibleCount,
                      })}
                    </p>
                  )}
                  {result.deferredAgentIds.length > 0 && (
                    <p className="rounded-lg bg-surface-raised px-3 py-2 text-xs leading-5 text-secondary">
                      {formatCount('cloudSyncBatchResultDeferredAgents', {
                        count: result.deferredAgentIds.length,
                      })}
                    </p>
                  )}
                  {result.status === OwnershipBatchStatus.AbortedAccountChanged && (
                    <p role="alert" className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-300">
                      {t('cloudSyncBatchResultAborted')}
                    </p>
                  )}
                </div>
              )}

              {!panel.loading && !panel.committing && !result && (
                <>
                  {panel.mode === LegacyBatchModalMode.EnableCloudSync && panel.alsoEnableRemoteControl && (
                    <p className="text-xs leading-5 text-secondary">
                      {t('cloudSyncBatchEnableBothNotice')}
                    </p>
                  )}

                  {preview?.account && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-secondary">{t('cloudSyncBatchTargetAccount')}</span>
                  <strong className="break-words font-medium">{preview.account.label}</strong>
                  <span className="text-secondary">·</span>
                  <span className="text-secondary">{preview.account.scopeLabel}</span>
                  {preview.isEnterpriseScope && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                      <BuildingOffice2Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      {t('cloudSyncBatchEnterpriseBadge')}
                    </span>
                  )}
                </div>
              )}

              {preview?.isEnterpriseScope && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-5 text-amber-900 dark:text-amber-200">
                  <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{t('cloudSyncBatchEnterpriseWarning')}</span>
                </div>
              )}

              {canSwitchScope && (
                <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('cloudSyncBatchModalTitle')}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!panel.customizing && panel.scope === OwnershipBatchScope.AllLegacy}
                    onClick={() => void ownershipBatchService.switchScope(OwnershipBatchScope.AllLegacy, false)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      !panel.customizing && panel.scope === OwnershipBatchScope.AllLegacy
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-surface text-secondary hover:bg-surface-raised hover:text-foreground'
                    }`}
                  >
                    {t('cloudSyncBatchScopeAll')}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!panel.customizing && panel.scope === OwnershipBatchScope.Recent30Days}
                    onClick={() => void ownershipBatchService.switchScope(OwnershipBatchScope.Recent30Days, false)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      !panel.customizing && panel.scope === OwnershipBatchScope.Recent30Days
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-surface text-secondary hover:bg-surface-raised hover:text-foreground'
                    }`}
                  >
                    {t('cloudSyncBatchScopeRecent30d')}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={panel.customizing}
                    onClick={() => {
                      if (panel.scope !== OwnershipBatchScope.AllLegacy) {
                        void ownershipBatchService.switchScope(OwnershipBatchScope.AllLegacy, true);
                      } else {
                        ownershipBatchService.setCustomizing(true);
                      }
                    }}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      panel.customizing
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-surface text-secondary hover:bg-surface-raised hover:text-foreground'
                    }`}
                  >
                    {t('cloudSyncBatchScopeCustom')}
                  </button>
                </div>
              )}

              {reason && (
                <p
                  role="alert"
                  className={
                    reason === OwnershipErrorCode.NotAssociable && preview && preview.eligibleSessionCount === 0 && preview.eligibleAgentCount === 0
                      ? 'rounded-lg bg-surface-raised p-3 text-sm text-foreground'
                      : 'rounded-lg bg-destructive/[0.08] p-3 text-sm text-red-700 dark:text-red-300'
                  }
                >
                  {reason === OwnershipErrorCode.NotAssociable && preview && preview.eligibleSessionCount === 0 && preview.eligibleAgentCount === 0
                    ? t('cloudSyncBatchNoItems')
                    : t(typeof reason === 'object' ? reason.messageKey : `ownershipError_${reason}`)}
                </p>
              )}

              {preview?.eligible && (
                <>
                  <div className="space-y-1.5 rounded-xl bg-surface-raised p-3.5">
                    <p className="font-medium text-foreground">
                      {panel.customizing
                        ? formatCount('cloudSyncBatchSummarySelectedCount', { count: selectedCount })
                        : preview.eligibleSessionCount > 0
                          ? (
                            <>
                              {formatCount('cloudSyncBatchSummarySessions', {
                                sessions: preview.eligibleSessionCount,
                              })}
                              {preview.eligibleSubtaskCount > 0 && formatCount('cloudSyncBatchSummaryWithSubtasks', {
                                subtasks: preview.eligibleSubtaskCount,
                              })}
                              {preview.eligibleAgentCount > 0 && formatCount('cloudSyncBatchSummaryWithAgents', {
                                agents: preview.eligibleAgentCount,
                              })}
                            </>
                          )
                          : formatCount('cloudSyncBatchSummaryAgentsOnly', {
                            agents: preview.eligibleAgentCount,
                          })}
                    </p>
                    {preview.skippedBusyCount > 0 && (
                      <p className="text-xs leading-5 text-amber-700 dark:text-amber-400">
                        {formatCount('cloudSyncBatchSkippedBusyHint', { count: preview.skippedBusyCount })}
                      </p>
                    )}
                    {preview.skippedIneligibleCount > 0 && (
                      <p className="text-xs leading-5 text-secondary">
                        {formatCount('cloudSyncBatchSkippedIneligibleHint', { count: preview.skippedIneligibleCount })}
                      </p>
                    )}
                    {preview.deferredAgentCount > 0 && (
                      <p className="text-xs leading-5 text-secondary">
                        {formatCount('cloudSyncBatchDeferredAgentsHint', { count: preview.deferredAgentCount })}
                      </p>
                    )}
                  </div>

                  {panel.customizing && preview.groups && preview.groups.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="relative">
                        <MagnifyingGlassIcon
                          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-secondary"
                          aria-hidden="true"
                        />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={event => setSearchQuery(event.target.value)}
                          placeholder={t('cloudSyncBatchSearchPlaceholder')}
                          aria-label={t('cloudSyncBatchSearchPlaceholder')}
                          className="w-full rounded-lg border border-border bg-surface py-1.5 pl-8 pr-8 text-xs text-foreground placeholder:text-secondary/70 outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                        />
                        {hasSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            aria-label={t('cloudSyncBatchSearchClear')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
                          >
                            <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>

                      <div className="max-h-72 space-y-2 overflow-auto rounded-xl border border-border p-2.5">
                        {filteredGroups.length === 0 ? (
                          <p className="py-4 text-center text-xs text-secondary">
                            {t('cloudSyncBatchSearchNoResults')}
                          </p>
                        ) : (
                          filteredGroups.map(group => {
                            const fullGroup = groupById.get(group.agentId) ?? group;
                            const selection = getLegacyGroupSelectionState(
                              fullGroup,
                              selectedSessionSet,
                              selectedAgentSet,
                            );
                            const groupLabel = resolveLegacyGroupLabel(group, defaultAgentLabel);
                            const isExpanded = hasSearchQuery
                              ? true
                              : (expandedGroups[group.agentId] ?? !autoCollapseGroups);
                            const limit = visibleTaskLimits[group.agentId] ?? LEGACY_BATCH_GROUP_PAGE_SIZE;
                            const visibleTasks = group.tasks.slice(0, limit);
                            const remainingTasks = Math.max(0, group.tasks.length - visibleTasks.length);
                            const countText = selection.totalTaskCount > 0
                              ? formatCount('cloudSyncBatchAgentGroupSelectedTasks', {
                                selected: selection.selectedTaskCount,
                                total: selection.totalTaskCount,
                              })
                              : formatCount('cloudSyncBatchAgentGroupTasks', { count: 0 });
                            return (
                              <div key={group.agentId} className="space-y-1">
                                <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-raised/70 px-2.5 py-1.5 text-xs font-medium text-foreground">
                                  <div className="flex min-w-0 flex-1 items-center gap-2">
                                    <input
                                      type="checkbox"
                                      checked={selection.checked}
                                      ref={el => {
                                        if (el) el.indeterminate = selection.indeterminate;
                                      }}
                                      aria-label={groupLabel}
                                      onChange={() => ownershipBatchService.toggleAgentGroupSelection(group.agentId)}
                                      className="h-3.5 w-3.5 shrink-0 cursor-pointer rounded border-border accent-primary"
                                    />
                                    <button
                                      type="button"
                                      disabled={group.tasks.length === 0}
                                      aria-expanded={group.tasks.length > 0 ? isExpanded : undefined}
                                      onClick={() => toggleGroupExpanded(group.agentId, isExpanded)}
                                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-default"
                                    >
                                      {group.tasks.length > 0 && (
                                        <ChevronRightIcon
                                          className={`h-3.5 w-3.5 shrink-0 text-secondary transition-transform ${
                                            isExpanded ? 'rotate-90' : ''
                                          }`}
                                          aria-hidden="true"
                                        />
                                      )}
                                      <span className="truncate">{groupLabel}</span>
                                      {group.willAssociateAgent && (
                                        <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                                          {t('cloudSyncBatchAgentWillLink')}
                                        </span>
                                      )}
                                    </button>
                                  </div>
                                  <span className="shrink-0 text-secondary tabular-nums">
                                    {countText}
                                  </span>
                                </div>
                                {isExpanded && group.tasks.length > 0 && (
                                  <div className="space-y-1 pl-4">
                                    <ul className="space-y-0.5">
                                      {visibleTasks.map(task => (
                                        <li key={task.id}>
                                          <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-xs hover:bg-surface-raised">
                                            <span className="flex min-w-0 items-center gap-2">
                                              <input
                                                type="checkbox"
                                                checked={selectedSessionSet.has(task.id)}
                                                onChange={() => ownershipBatchService.toggleTaskSelection(task.id)}
                                                className="h-3.5 w-3.5 shrink-0 rounded border-border accent-primary"
                                              />
                                              <span className="truncate text-foreground">{task.title}</span>
                                            </span>
                                            <span className="shrink-0 text-[11px] text-secondary">
                                              {formatDate(task.updatedAt)}
                                            </span>
                                          </label>
                                        </li>
                                      ))}
                                    </ul>
                                    {remainingTasks > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => showMoreTasks(group.agentId)}
                                        className="px-1.5 py-1 text-xs font-medium text-primary hover:underline"
                                      >
                                        {formatCount('cloudSyncBatchShowMore', { count: remainingTasks })}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}

                  <p className="text-xs leading-5 text-secondary">
                    {t('cloudSyncBatchPrivacyNotice')}
                  </p>
                </>
              )}
            </>
          )}
            </>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-6 py-4">
          {isConfirmEnableBoth ? (
            <>
              <button
                type="button"
                disabled={panel.committing}
                onClick={handleClose}
                className="rounded-lg border border-border px-4 py-2 text-sm text-foreground disabled:opacity-40"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={panel.loading || panel.committing}
                onClick={() => void ownershipBatchService.confirmEnableBoth()}
                className="rounded-lg bg-primary px-4 py-2 text-sm text-white disabled:opacity-40"
              >
                {t(panel.committing ? 'saving' : 'remoteEnableBoth')}
              </button>
            </>
          ) : result ? (
            <button
              type="button"
              onClick={handleClose}
              className="rounded-lg bg-primary px-4 py-2 text-sm text-white"
            >
              {t('close')}
            </button>
          ) : (
            <>
              {panel.mode !== LegacyBatchModalMode.AutoPrompt && (
                <button
                  type="button"
                  disabled={panel.committing}
                  onClick={handleClose}
                  className="rounded-lg border border-border px-4 py-2 text-sm text-foreground disabled:opacity-40"
                >
                  {t('cancel')}
                </button>
              )}

              {(panel.mode === LegacyBatchModalMode.EnableCloudSync
                || panel.mode === LegacyBatchModalMode.AutoPrompt) && !authRequired && (
                <button
                  type="button"
                  disabled={panel.loading || panel.committing}
                  onClick={() => void ownershipBatchService.enableWithoutHistory()}
                  className="rounded-lg border border-border px-4 py-2 text-sm text-foreground disabled:opacity-40"
                >
                  {t(
                    panel.mode === LegacyBatchModalMode.EnableCloudSync
                      ? 'cloudSyncBatchActionEnableOnlyNew'
                      : 'cloudSyncBatchActionKeepLocal',
                  )}
                </button>
              )}

              {authRequired && (
                <button
                  type="button"
                  onClick={() => {
                    void authService.login();
                  }}
                  className="rounded-lg bg-primary px-4 py-2 text-sm text-white"
                >
                  {t('ownershipLogin')}
                </button>
              )}

              {!authRequired && (
                <button
                  type="button"
                  disabled={!hasCommitTarget}
                  onClick={() => void ownershipBatchService.commit()}
                  className="rounded-lg bg-primary px-4 py-2 text-sm text-white disabled:opacity-40"
                >
                  {primaryLabel}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default LegacyHistorySyncModal;
