import {
  BuildingOffice2Icon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloudArrowUpIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  OwnershipBatchBusyReason,
  OwnershipBatchIneligibleReason,
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
  OwnershipTargetKind,
} from '@shared/ownership/constants';
import type {
  OwnershipBatchPreview,
  OwnershipBatchSkippedBusyItem,
  OwnershipBatchSkippedIneligibleItem,
} from '@shared/ownership/types';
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

interface LegacyHistorySyncModalProps {
  onOpenTask?: (sessionId: string) => Promise<void> | void;
}

const SKIPPED_LIST_INITIAL_LIMIT = 10;
const SKIPPED_LIST_PAGE_STEP = 20;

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

const formatCountNumber = (value: number): string => {
  try {
    return value.toLocaleString();
  } catch {
    return String(value);
  }
};

const formatDate = (timestamp: number): string => {
  if (!timestamp) return '';
  try {
    return new Date(timestamp).toLocaleDateString();
  } catch {
    return '';
  }
};

const busyReasonLabel = (reason: OwnershipBatchBusyReason): string => {
  switch (reason) {
    case OwnershipBatchBusyReason.WaitingApproval:
      return t('cloudSyncBatchBusyReasonWaitingApproval');
    case OwnershipBatchBusyReason.ActiveCommand:
      return t('cloudSyncBatchBusyReasonActiveCommand');
    case OwnershipBatchBusyReason.Running:
    default:
      return t('cloudSyncBatchBusyReasonRunning');
  }
};

const ineligibleReasonLabel = (reason: OwnershipBatchIneligibleReason): string => {
  switch (reason) {
    case OwnershipBatchIneligibleReason.ForeignOwnership:
      return t('cloudSyncBatchIneligibleReasonForeign');
    case OwnershipBatchIneligibleReason.AgentUnavailable:
      return t('cloudSyncBatchIneligibleReasonAgentUnavailable');
    case OwnershipBatchIneligibleReason.CrossAgentDependency:
      return t('cloudSyncBatchIneligibleReasonCrossAgent');
    case OwnershipBatchIneligibleReason.IncompleteHistory:
    default:
      return t('cloudSyncBatchIneligibleReasonIncomplete');
  }
};

const resolveSkippedCounts = (preview: OwnershipBatchPreview) => {
  const skippedBusy = preview.skippedBusyCount;
  const skippedIneligibleSessions = preview.skippedIneligibleSessionCount ?? preview.skippedIneligibleCount;
  const skippedIneligibleAgents = preview.skippedIneligibleAgentCount ?? 0;
  const skippedIneligibleTotal = skippedIneligibleSessions + skippedIneligibleAgents;
  return {
    skippedBusy,
    skippedIneligibleSessions,
    skippedIneligibleAgents,
    skippedIneligibleTotal,
    hasSkipped: skippedBusy > 0 || skippedIneligibleTotal > 0,
  };
};

const buildSkippedSummaryLine = (
  skippedBusy: number,
  skippedIneligibleTotal: number,
): string => {
  if (skippedBusy > 0 && skippedIneligibleTotal > 0) {
    return formatCount('cloudSyncBatchSkippedSummaryBoth', {
      busy: formatCountNumber(skippedBusy),
      ineligible: formatCountNumber(skippedIneligibleTotal),
    });
  }
  if (skippedBusy > 0) {
    return formatCount('cloudSyncBatchSkippedSummaryBusyOnly', {
      busy: formatCountNumber(skippedBusy),
    });
  }
  return formatCount('cloudSyncBatchSkippedSummaryIneligibleOnly', {
    ineligible: formatCountNumber(skippedIneligibleTotal),
  });
};

const buildIneligibleSectionTitle = (sessions: number, agents: number): string => {
  if (sessions > 0 && agents > 0) {
    return formatCount('cloudSyncBatchSkippedIneligibleSectionBoth', {
      sessions: formatCountNumber(sessions),
      agents: formatCountNumber(agents),
    });
  }
  if (sessions > 0) {
    return formatCount('cloudSyncBatchSkippedIneligibleSectionSessions', {
      sessions: formatCountNumber(sessions),
    });
  }
  return formatCount('cloudSyncBatchSkippedIneligibleSectionAgents', {
    agents: formatCountNumber(agents),
  });
};

const buildSummaryHeadline = (preview: OwnershipBatchPreview): string => {
  if (preview.eligibleSessionCount > 0 && preview.eligibleAgentCount > 0) {
    return formatCount('cloudSyncBatchSummaryReadySessionsAndAgents', {
      sessions: formatCountNumber(preview.eligibleSessionCount),
      agents: formatCountNumber(preview.eligibleAgentCount),
    });
  }
  if (preview.eligibleSessionCount > 0) {
    return formatCount('cloudSyncBatchSummaryReadySessions', {
      sessions: formatCountNumber(preview.eligibleSessionCount),
    });
  }
  return formatCount('cloudSyncBatchSummaryReadyAgentsOnly', {
    agents: formatCountNumber(preview.eligibleAgentCount),
  });
};

const LegacyHistorySyncModal: React.FC<LegacyHistorySyncModalProps> = ({ onOpenTask }) => {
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
  const [showSkippedDetails, setShowSkippedDetails] = useState(false);
  const [skippedBusyLimit, setSkippedBusyLimit] = useState(SKIPPED_LIST_INITIAL_LIMIT);
  const [skippedIneligibleLimit, setSkippedIneligibleLimit] = useState(SKIPPED_LIST_INITIAL_LIMIT);
  const [openingTaskId, setOpeningTaskId] = useState<string | null>(null);
  const [openTaskErrorId, setOpenTaskErrorId] = useState<string | null>(null);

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
  const previewEligible = panel?.preview?.eligible ?? true;
  useEffect(() => {
    setSearchQuery('');
    setExpandedGroups({});
    setVisibleTaskLimits({});
    setShowSkippedDetails(!previewEligible);
    setSkippedBusyLimit(SKIPPED_LIST_INITIAL_LIMIT);
    setSkippedIneligibleLimit(SKIPPED_LIST_INITIAL_LIMIT);
    setOpeningTaskId(null);
    setOpenTaskErrorId(null);
  }, [open, previewPlanId, previewEligible]);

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
  const loadingItems = Boolean(panel.loadingItems);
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

  const handleOpenBusyTask = async (item: OwnershipBatchSkippedBusyItem) => {
    if (!onOpenTask || openingTaskId || panel.committing || item.kind !== OwnershipTargetKind.Task) return;
    const reqSeq = ownershipBatchService.getSequence();
    setOpeningTaskId(item.id);
    setOpenTaskErrorId(null);
    try {
      await onOpenTask(item.id);
      if (ownershipBatchService.getSequence() === reqSeq) {
        ownershipBatchService.close();
      }
    } catch {
      if (ownershipBatchService.getSequence() === reqSeq) {
        setOpenTaskErrorId(item.id);
      }
    } finally {
      setOpeningTaskId(current => (current === item.id ? null : current));
    }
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
    && !loadingItems
    && !panel.committing
    && (panel.customizing ? (selectedCount > 0 || selectedAgentCount > 0) : true),
  );

  const selectedPrimaryLabel = selectedCount === 0 && selectedAgentCount > 0
    ? formatCount('cloudSyncBatchActionSyncSelectedAgents', { count: formatCountNumber(selectedAgentCount) })
    : formatCount('cloudSyncBatchActionSyncSelected', { count: formatCountNumber(selectedCount) });

  const primaryLabel = panel.mode === LegacyBatchModalMode.EnableCloudSync
    ? (panel.customizing
      ? selectedPrimaryLabel
      : t('cloudSyncBatchActionEnableAndSync'))
    : (panel.customizing || panel.scope === OwnershipBatchScope.Selected
      ? selectedPrimaryLabel
      : (preview && preview.eligibleSessionCount > 0
        ? formatCount('cloudSyncBatchActionSyncAllCount', { count: formatCountNumber(preview.eligibleSessionCount) })
        : t('cloudSyncBatchActionSyncAll')));

  const progressPercent = progress && progress.totalSessions > 0
    ? Math.min(100, Math.round((progress.processedSessions / progress.totalSessions) * 100))
    : 0;

  const skippedCounts = preview ? resolveSkippedCounts(preview) : null;
  const skippedBusyItems = preview?.skippedBusyItems ?? [];
  const skippedIneligibleItems = preview?.skippedIneligibleItems ?? [];
  const isSkippedExpanded = showSkippedDetails || Boolean(preview && !preview.eligible && skippedCounts?.hasSkipped);

  const renderBusyItem = (item: OwnershipBatchSkippedBusyItem) => {
    const label = item.title.trim() || t('cloudSyncBatchUntitledTask');
    const groupName = resolveLegacyGroupLabel(
      { agentId: item.agentId, agentName: item.agentName },
      defaultAgentLabel,
    );
    const isTask = item.kind === OwnershipTargetKind.Task;
    const isOpening = openingTaskId === item.id;
    return (
      <li
        key={`${item.kind}:${item.id}`}
        className="flex flex-col gap-1 rounded-lg bg-surface px-2.5 py-2 text-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              {!isTask && (
                <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[10px] text-secondary">
                  {t('cloudSyncBatchKindAgentBadge')}
                </span>
              )}
              <span className="truncate font-medium text-foreground">{label}</span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-secondary">
              {isTask && <span>{groupName}</span>}
              {isTask && <span aria-hidden="true">·</span>}
              <span className="font-medium text-amber-700 dark:text-amber-400">
                {busyReasonLabel(item.reason)}
              </span>
            </div>
          </div>
          {isTask && onOpenTask && (
            <button
              type="button"
              disabled={Boolean(openingTaskId)}
              onClick={() => void handleOpenBusyTask(item)}
              className="shrink-0 rounded-md border border-border bg-surface px-2 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-surface-raised disabled:opacity-50"
            >
              {isOpening ? t('cloudSyncBatchOpeningTask') : t('cloudSyncBatchViewTask')}
            </button>
          )}
        </div>
        {openTaskErrorId === item.id && (
          <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">
            {t('cloudSyncBatchOpenTaskFailed')}
          </p>
        )}
      </li>
    );
  };

  const renderIneligibleItem = (item: OwnershipBatchSkippedIneligibleItem) => {
    const label = item.title.trim() || t('cloudSyncBatchUntitledTask');
    const isAgent = item.kind === OwnershipTargetKind.Agent;
    const groupName = resolveLegacyGroupLabel(
      { agentId: item.agentId, agentName: item.agentName },
      defaultAgentLabel,
    );
    return (
      <li
        key={`${item.kind}:${item.id}`}
        className="flex items-center justify-between gap-2 rounded-lg bg-surface px-2.5 py-1.5 text-xs"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {isAgent && (
              <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[10px] text-secondary">
                {t('cloudSyncBatchKindAgentBadge')}
              </span>
            )}
            <span className="truncate text-foreground">{label}</span>
          </div>
          <p className="mt-0.5 text-[11px] text-secondary">
            {!isAgent ? `${groupName} · ${ineligibleReasonLabel(item.reason)}` : ineligibleReasonLabel(item.reason)}
          </p>
        </div>
      </li>
    );
  };

  const renderSkippedDisclosure = () => {
    if (!preview || !skippedCounts?.hasSkipped) return null;
    const visibleBusyItems = skippedBusyItems.slice(0, skippedBusyLimit);
    const remainingBusyItems = Math.max(0, skippedBusyItems.length - visibleBusyItems.length);
    const uncapturedBusyCount = Math.max(0, skippedCounts.skippedBusy - skippedBusyItems.length);
    const visibleIneligibleItems = skippedIneligibleItems.slice(0, skippedIneligibleLimit);
    const remainingIneligibleItems = Math.max(0, skippedIneligibleItems.length - visibleIneligibleItems.length);
    const uncapturedIneligibleCount = Math.max(0, skippedCounts.skippedIneligibleTotal - skippedIneligibleItems.length);

    return (
      <div className="border-t border-border/70 pt-2.5">
        <button
          type="button"
          aria-expanded={isSkippedExpanded}
          onClick={() => setShowSkippedDetails(prev => !prev)}
          className="flex w-full items-center justify-between gap-2 text-left text-xs text-secondary transition-colors hover:text-foreground"
        >
          <span className="leading-5">
            {buildSkippedSummaryLine(skippedCounts.skippedBusy, skippedCounts.skippedIneligibleTotal)}
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary">
            {t(isSkippedExpanded ? 'cloudSyncBatchHideDetails' : 'cloudSyncBatchViewDetails')}
            {isSkippedExpanded
              ? <ChevronDownIcon className="h-3.5 w-3.5" aria-hidden="true" />
              : <ChevronRightIcon className="h-3.5 w-3.5" aria-hidden="true" />}
          </span>
        </button>

        {isSkippedExpanded && (
          <div className="mt-2.5 space-y-3 rounded-lg border border-border/70 bg-surface/60 p-3">
            {skippedCounts.skippedBusy > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                  {formatCount('cloudSyncBatchSkippedBusySectionTitle', {
                    count: formatCountNumber(skippedCounts.skippedBusy),
                  })}
                </p>
                <p className="text-[11px] leading-4 text-secondary">
                  {t('cloudSyncBatchSkippedBusySectionDesc')}
                </p>
                {visibleBusyItems.length > 0 && (
                  <ul className="max-h-40 space-y-1 overflow-auto pt-1">
                    {visibleBusyItems.map(renderBusyItem)}
                  </ul>
                )}
                {remainingBusyItems > 0 && (
                  <button
                    type="button"
                    onClick={() => setSkippedBusyLimit(prev => prev + SKIPPED_LIST_PAGE_STEP)}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    {formatCount('cloudSyncBatchShowMore', { count: formatCountNumber(remainingBusyItems) })}
                  </button>
                )}
                {remainingBusyItems === 0 && uncapturedBusyCount > 0 && (
                  <p className="text-[11px] text-secondary">
                    {formatCount('cloudSyncBatchSkippedMore', { count: formatCountNumber(uncapturedBusyCount) })}
                  </p>
                )}
              </div>
            )}

            {skippedCounts.skippedIneligibleTotal > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-foreground">
                  {buildIneligibleSectionTitle(
                    skippedCounts.skippedIneligibleSessions,
                    skippedCounts.skippedIneligibleAgents,
                  )}
                </p>
                <p className="text-[11px] leading-4 text-secondary">
                  {t('cloudSyncBatchSkippedIneligibleSectionDesc')}
                </p>
                {visibleIneligibleItems.length > 0 && (
                  <ul className="max-h-40 space-y-1 overflow-auto pt-1">
                    {visibleIneligibleItems.map(renderIneligibleItem)}
                  </ul>
                )}
                {remainingIneligibleItems > 0 && (
                  <button
                    type="button"
                    onClick={() => setSkippedIneligibleLimit(prev => prev + SKIPPED_LIST_PAGE_STEP)}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    {formatCount('cloudSyncBatchShowMore', { count: formatCountNumber(remainingIneligibleItems) })}
                  </button>
                )}
                {remainingIneligibleItems === 0 && uncapturedIneligibleCount > 0 && (
                  <p className="text-[11px] text-secondary">
                    {formatCount('cloudSyncBatchSkippedMore', { count: formatCountNumber(uncapturedIneligibleCount) })}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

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
            <div className="flex items-center gap-2.5 py-2 text-secondary">
              <span
                aria-hidden="true"
                className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-border border-t-primary"
              />
              <span>{t('cloudSyncBatchLoadingPreview')}</span>
            </div>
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
                  <p className="font-medium text-foreground">
                    {panel.mode === LegacyBatchModalMode.EnableCloudSync
                      ? <EnableSyncProgress />
                      : t('cloudSyncBatchCommitting')}
                  </p>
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
                          processed: formatCountNumber(progress.processedSessions),
                          total: formatCountNumber(progress.totalSessions),
                        })}
                      </p>
                    </>
                  )}
                </div>
              )}

              {result && !panel.committing && (
                <div className="space-y-3">
                  <p className="leading-6 text-foreground">
                    {result.committedAgentIds.length > 0 && result.committedSessionIds.length > 0
                      ? formatCount('cloudSyncBatchResultSummaryWithAgents', {
                        committed: formatCountNumber(result.committedSessionIds.length),
                        agents: formatCountNumber(result.committedAgentIds.length),
                      })
                      : result.committedAgentIds.length > 0
                        ? formatCount('cloudSyncBatchResultSummaryAgentsOnly', {
                          agents: formatCountNumber(result.committedAgentIds.length),
                        })
                        : formatCount('cloudSyncBatchResultSummary', {
                          committed: formatCountNumber(result.committedSessionIds.length),
                        })}
                  </p>
                  {result.skippedBusySessionIds.length > 0 && (
                    <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-5 text-amber-800 dark:text-amber-300">
                      {formatCount('cloudSyncBatchResultSkippedBusy', {
                        count: formatCountNumber(result.skippedBusySessionIds.length),
                      })}
                    </p>
                  )}
                  {result.skippedIneligibleCount > 0 && (
                    <p className="rounded-lg bg-surface-raised px-3 py-2 text-xs leading-5 text-secondary">
                      {formatCount('cloudSyncBatchResultSkippedIneligible', {
                        count: formatCountNumber(result.skippedIneligibleCount),
                      })}
                    </p>
                  )}
                  {result.deferredAgentIds.length > 0 && (
                    <p className="rounded-lg bg-surface-raised px-3 py-2 text-xs leading-5 text-secondary">
                      {formatCount('cloudSyncBatchResultDeferredAgents', {
                        count: formatCountNumber(result.deferredAgentIds.length),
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

                  {loadingItems ? (
                    <div className="flex items-center gap-2.5 rounded-xl bg-surface-raised p-4 text-xs text-secondary">
                      <span
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-border border-t-primary"
                      />
                      <span>{t(panel.customizing ? 'cloudSyncBatchLoadingItems' : 'cloudSyncBatchLoadingPreview')}</span>
                    </div>
                  ) : (
                    <>
                      {reason && (
                        <div
                          role="alert"
                          className={
                            reason === OwnershipErrorCode.NotAssociable
                            && preview
                            && preview.eligibleSessionCount === 0
                            && preview.eligibleAgentCount === 0
                              ? 'space-y-2.5 rounded-xl bg-surface-raised p-3.5 text-sm text-foreground'
                              : 'space-y-2.5 rounded-xl bg-destructive/[0.08] p-3.5 text-sm text-red-700 dark:text-red-300'
                          }
                        >
                          <p>
                            {reason === OwnershipErrorCode.NotAssociable
                            && preview
                            && preview.eligibleSessionCount === 0
                            && preview.eligibleAgentCount === 0
                              ? t('cloudSyncBatchNoItems')
                              : t(typeof reason === 'object' ? reason.messageKey : `ownershipError_${reason}`)}
                          </p>
                          {preview && !preview.eligible && renderSkippedDisclosure()}
                        </div>
                      )}

                      {preview?.eligible && (
                        <>
                          <div className="space-y-2.5 rounded-xl bg-surface-raised p-3.5">
                            <div className="space-y-1">
                              <p className="font-medium text-foreground">
                                {panel.customizing
                                  ? (selectedCount > 0 && selectedAgentCount > 0
                                    ? formatCount('cloudSyncBatchSummarySelectedSessionsAndAgents', {
                                      sessions: formatCountNumber(selectedCount),
                                      agents: formatCountNumber(selectedAgentCount),
                                    })
                                    : selectedCount === 0 && selectedAgentCount > 0
                                      ? formatCount('cloudSyncBatchSummarySelectedAgentsOnly', {
                                        agents: formatCountNumber(selectedAgentCount),
                                      })
                                      : formatCount('cloudSyncBatchSummarySelectedCount', {
                                        count: formatCountNumber(selectedCount),
                                      }))
                                  : buildSummaryHeadline(preview)}
                              </p>
                              {!panel.customizing && (
                                <p className="text-xs leading-5 text-secondary">
                                  {t('cloudSyncBatchSummaryBackgroundReassurance')}
                                </p>
                              )}
                            </div>

                            {preview.deferredAgentCount > 0 && (
                              <p className="text-xs leading-5 text-secondary">
                                {formatCount('cloudSyncBatchDeferredAgentsHint', {
                                  count: formatCountNumber(preview.deferredAgentCount),
                                })}
                              </p>
                            )}

                            {renderSkippedDisclosure()}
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
                                        selected: formatCountNumber(selection.selectedTaskCount),
                                        total: formatCountNumber(selection.totalTaskCount),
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
                                                {formatCount('cloudSyncBatchShowMore', { count: formatCountNumber(remainingTasks) })}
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
