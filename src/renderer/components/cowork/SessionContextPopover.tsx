import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { copyTextToClipboard } from '../../services/clipboard';
import { i18nService } from '../../services/i18n';
import type { CoworkContextUsage } from '../../types/cowork';
import { shouldUseDefaultAgentIcon, usesManagedPresetAvatar } from '../../utils/agentDisplay';
import AgentAvatarIcon from '../agent/AgentAvatarIcon';
import CopyIcon from '../icons/CopyIcon';
import DefaultAgentIcon from '../icons/DefaultAgentIcon';
import FolderOpenIcon from '../icons/FolderOpenIcon';
import ForkBranchIcon from '../icons/ForkBranchIcon';
import MessageCopiedIcon from '../icons/MessageCopiedIcon';
import PushPinIcon from '../icons/PushPinIcon';
import SessionContextIcon from '../icons/SessionContextIcon';
import WorkingDirectoryIcon from '../icons/WorkingDirectoryIcon';
import Tooltip, {
  TOOLTIP_DARK_BUBBLE_CLASS_NAME,
  TooltipAlign,
  TooltipPosition,
} from '../ui/Tooltip';
import {
  type FixedPopoverPlacement,
  resolveFixedPopoverPlacement,
} from './popoverPlacement';
import {
  buildSessionContextViewModel,
  type SessionContextAgent,
} from './sessionContextViewModel';
import {
  buildSessionTelemetryViewModel,
  formatCompactDurationParts,
  formatExactTokenCount,
} from './sessionTelemetry';

const POPOVER_DESIRED_WIDTH = 296;
const POPOVER_ESTIMATED_HEIGHT = 212;
const POPOVER_ESTIMATED_HEIGHT_WITH_TELEMETRY = 332;
const POPOVER_GAP_PX = 6;
const COPY_FEEDBACK_DURATION_MS = 1800;
const SESSION_HEADER_LEFT_SELECTOR = '[data-session-header-left="true"]';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function formatDurationLabel(ms: number): string {
  const parts = formatCompactDurationParts(ms);
  if (parts.kind === 'seconds') {
    return i18nService
      .t('coworkSessionDurationSeconds')
      .replace('{seconds}', String(parts.seconds));
  }
  return i18nService
    .t('coworkSessionDurationMinutes')
    .replace('{minutes}', String(parts.minutes))
    .replace('{seconds}', String(parts.seconds));
}

export interface SessionContextPopoverProps {
  sessionId?: string;
  agent: SessionContextAgent;
  cwd?: string | null;
  isForkedTask?: boolean;
  parentSessionTitle?: string | null;
  forkGitBranch?: string | null;
  isScheduledTask?: boolean;
  imPlatformLabel?: string | null;
  isExternalDshSession?: boolean;
  usage?: CoworkContextUsage;
  isPerformancePinned?: boolean;
  onTogglePerformancePin?: () => void;
  onOpenParentSession?: () => void;
  onOpenWorkingDirectory?: () => void;
  onOpenWorkspaceFiles?: () => void;
  className?: string;
}

const SessionContextAgentAvatar: React.FC<{
  agent: SessionContextAgent;
  className?: string;
}> = ({ agent, className = 'h-4 w-4' }) => {
  if (shouldUseDefaultAgentIcon(agent)) {
    return <DefaultAgentIcon className={className} />;
  }
  return (
    <AgentAvatarIcon
      value={agent.icon}
      expertFallback={usesManagedPresetAvatar(agent)}
      inheritColor
      className={className}
      iconClassName={className}
    />
  );
};

const SessionContextPopover: React.FC<SessionContextPopoverProps> = ({
  sessionId,
  agent,
  cwd,
  isForkedTask = false,
  parentSessionTitle,
  forkGitBranch,
  isScheduledTask = false,
  imPlatformLabel,
  isExternalDshSession = false,
  usage,
  isPerformancePinned = false,
  onTogglePerformancePin,
  onOpenParentSession,
  onOpenWorkingDirectory,
  onOpenWorkspaceFiles,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [placement, setPlacement] = useState<FixedPopoverPlacement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const viewModel = useMemo(() => buildSessionContextViewModel({
    agent,
    cwd,
    isForkedTask,
    parentSessionTitle,
    forkGitBranch,
    isScheduledTask,
    imPlatformLabel,
    isExternalDshSession,
  }), [agent, cwd, forkGitBranch, imPlatformLabel, isExternalDshSession, isForkedTask, isScheduledTask, parentSessionTitle]);

  const telemetryViewModel = useMemo(() => buildSessionTelemetryViewModel(usage), [usage]);
  const hasPerformanceMetrics = Boolean(telemetryViewModel.speed || telemetryViewModel.cacheHit);

  useEffect(() => {
    setOpen(false);
    setCopiedPath(false);
  }, [sessionId]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  const updatePlacement = useCallback(() => {
    const anchorEl = rootRef.current;
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const headerLeftEl = anchorEl.closest<HTMLElement>(SESSION_HEADER_LEFT_SELECTOR);
    const headerLeftRect = headerLeftEl?.getBoundingClientRect();
    const boundary = {
      top: 0,
      bottom: window.innerHeight,
      left: headerLeftRect ? Math.max(0, headerLeftRect.left) : 0,
      right: headerLeftRect ? Math.min(window.innerWidth, headerLeftRect.right) : window.innerWidth,
    };
    setPlacement(resolveFixedPopoverPlacement({
      anchor: {
        top: anchorRect.top,
        bottom: anchorRect.bottom,
        left: anchorRect.left,
        right: anchorRect.right,
      },
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredWidth: POPOVER_DESIRED_WIDTH,
      estimatedHeight: hasPerformanceMetrics
        ? POPOVER_ESTIMATED_HEIGHT_WITH_TELEMETRY
        : POPOVER_ESTIMATED_HEIGHT,
      gap: POPOVER_GAP_PX,
      boundary,
      preferredAlign: 'right',
    }));
  }, [hasPerformanceMetrics]);

  useIsomorphicLayoutEffect(() => {
    if (!open) {
      setPlacement(null);
      return undefined;
    }
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    return () => {
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
    };
  }, [open, updatePlacement]);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node
        && (rootRef.current?.contains(target) || popoverRef.current?.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleCopyPath = useCallback(async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const fullPath = viewModel.workspace?.fullPath;
    if (!fullPath) return;
    const ok = await copyTextToClipboard(fullPath);
    if (!ok) return;
    setCopiedPath(true);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      setCopiedPath(false);
      copyTimerRef.current = null;
    }, COPY_FEEDBACK_DURATION_MS);
  }, [viewModel.workspace?.fullPath]);

  const handleOpenFolder = useCallback((event?: React.MouseEvent<HTMLButtonElement>) => {
    event?.stopPropagation();
    if (!onOpenWorkingDirectory) return;
    onOpenWorkingDirectory();
    setOpen(false);
  }, [onOpenWorkingDirectory]);

  const handleOpenFiles = useCallback(() => {
    if (!onOpenWorkspaceFiles) return;
    onOpenWorkspaceFiles();
    setOpen(false);
  }, [onOpenWorkspaceFiles]);

  const handleOpenParent = useCallback(() => {
    if (!onOpenParentSession) return;
    onOpenParentSession();
    setOpen(false);
  }, [onOpenParentSession]);

  const popoverStyle: React.CSSProperties | undefined = placement
    ? {
        position: 'fixed',
        left: `${placement.left}px`,
        width: `${placement.width}px`,
        ...(placement.bottom !== undefined
          ? { bottom: `${placement.bottom}px` }
          : { top: `${placement.top ?? 0}px` }),
        maxHeight: `${Math.max(120, placement.maxHeight)}px`,
      }
    : undefined;

  const contextTitle = i18nService.t('coworkSessionContextTitle');

  return (
    <div
      ref={rootRef}
      data-session-context-trigger="true"
      className={`non-draggable relative inline-flex shrink-0 items-center ${className}`}
    >
      <Tooltip
        portal
        content={viewModel.tooltipSummary}
        position={TooltipPosition.Bottom}
        align={TooltipAlign.End}
        delay={300}
        disabled={open}
        bubbleClassName={TOOLTIP_DARK_BUBBLE_CLASS_NAME}
        className="non-draggable shrink-0"
      >
        <button
          type="button"
          onClick={() => setOpen(current => !current)}
          aria-label={contextTitle}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`non-draggable relative inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
            open
              ? 'bg-surface-raised text-foreground'
              : 'text-secondary hover:bg-surface-raised hover:text-foreground'
          }`}
        >
          <SessionContextIcon className="h-4 w-4" />
        </button>
      </Tooltip>

      {open && popoverStyle && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={contextTitle}
          data-session-context-popover="true"
          style={popoverStyle}
          className="z-[70] overflow-y-auto rounded-2xl border border-border bg-surface p-3.5 text-foreground shadow-popover"
        >
          <div>
            <div className="text-[11px] font-medium leading-4 text-muted">
              {i18nService.t('coworkSessionContextAgentSection')}
            </div>
            <div className="mt-1.5 flex min-w-0 items-center gap-2">
              <span className="flex h-4 w-4 shrink-0 items-center justify-center text-secondary" aria-hidden="true">
                <SessionContextAgentAvatar agent={agent} className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-4 text-foreground">
                {viewModel.agentName}
              </span>
              {viewModel.sourceLabel && (
                <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[10.5px] leading-3 text-secondary">
                  {viewModel.sourceLabel}
                </span>
              )}
              {viewModel.isForkedTask && (
                <span className="shrink-0 rounded bg-surface-raised px-1.5 py-0.5 text-[10.5px] leading-3 text-secondary">
                  {i18nService.t('coworkForkBadge')}
                </span>
              )}
            </div>
          </div>

          {viewModel.isForkedTask && (
            <div className="mt-3 border-t border-border pt-3">
              <div className="text-[11px] font-medium leading-4 text-muted">
                {i18nService.t('coworkForkSourceSection')}
              </div>
              {viewModel.parentSessionTitle ? (
                onOpenParentSession ? (
                  <button
                    type="button"
                    onClick={handleOpenParent}
                    title={i18nService.t('coworkForkOpenSourceTooltip').replace('{title}', viewModel.parentSessionTitle)}
                    className="-mx-1.5 mt-1 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-[12.5px] leading-4 text-foreground transition-colors hover:bg-surface-raised/80"
                  >
                    <ForkBranchIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1 truncate">{viewModel.parentSessionTitle}</span>
                    <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                  </button>
                ) : (
                  <div className="mt-1.5 flex min-w-0 items-center gap-2 text-[12.5px] leading-4 text-foreground">
                    <ForkBranchIcon className="h-3.5 w-3.5 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1 truncate">{viewModel.parentSessionTitle}</span>
                  </div>
                )
              ) : (
                <div className="mt-1.5 text-[12px] leading-4 text-muted">
                  {i18nService.t('coworkForkSourceDeleted')}
                </div>
              )}
            </div>
          )}

          <div className="mt-3 border-t border-border pt-3">
            <div className="text-[11px] font-medium leading-4 text-muted">
              {i18nService.t('coworkWorkingDirectory')}
            </div>
            {viewModel.workspace ? (
              <>
                <div className="-mx-1.5 mt-1 flex items-start gap-1.5 rounded-xl px-1.5 py-1.5 transition-colors hover:bg-surface-raised/80">
                  <button
                    type="button"
                    onClick={() => handleOpenFolder()}
                    disabled={!onOpenWorkingDirectory}
                    title={viewModel.workspace.fullPath}
                    className={`flex min-w-0 flex-1 items-start gap-2 text-left ${
                      onOpenWorkingDirectory ? 'cursor-pointer' : 'cursor-default'
                    }`}
                  >
                    <WorkingDirectoryIcon className="mt-0.5 h-4 w-4 shrink-0 text-secondary" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium leading-4 text-foreground">
                        {viewModel.workspace.folderName}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] leading-4 text-secondary">
                        {viewModel.workspace.displayPath}
                      </span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                    <button
                      type="button"
                      onClick={(event) => { void handleCopyPath(event); }}
                      title={i18nService.t(copiedPath ? 'copied' : 'coworkSessionContextCopyPath')}
                      aria-label={i18nService.t(copiedPath ? 'copied' : 'coworkSessionContextCopyPath')}
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-background/80 ${
                        copiedPath ? 'text-primary' : 'text-secondary hover:text-foreground'
                      }`}
                    >
                      {copiedPath ? (
                        <MessageCopiedIcon className="h-3.5 w-3.5" />
                      ) : (
                        <CopyIcon className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {onOpenWorkingDirectory && (
                      <button
                        type="button"
                        onClick={handleOpenFolder}
                        title={i18nService.t('coworkOpenFolder')}
                        aria-label={i18nService.t('coworkOpenFolder')}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-secondary transition-colors hover:bg-background/80 hover:text-foreground"
                      >
                        <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {viewModel.forkGitBranch && (
                  <div className="mt-1.5 flex min-w-0 items-center gap-2 px-0.5 text-secondary">
                    <ForkBranchIcon className="h-3.5 w-3.5 shrink-0 text-secondary/85" />
                    <span
                      className="min-w-0 truncate font-mono text-[11.5px] leading-4"
                      title={viewModel.forkGitBranch}
                    >
                      {viewModel.forkGitBranch}
                    </span>
                  </div>
                )}

                {onOpenWorkspaceFiles && (
                  <div className="mt-2.5 border-t border-border pt-2">
                    <button
                      type="button"
                      onClick={handleOpenFiles}
                      className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-[12px] leading-4 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
                    >
                      <FolderOpenIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="min-w-0 truncate">
                        {i18nService.t('coworkSessionContextOpenFiles')}
                      </span>
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-1.5 text-[12px] leading-4 text-muted">
                {i18nService.t('noFolderSelected')}
              </div>
            )}
          </div>

          {hasPerformanceMetrics && (
            <div className="mt-3 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium leading-4 text-muted">
                  {i18nService.t('coworkSessionContextPerformanceSection')}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {telemetryViewModel.activity && telemetryViewModel.activity.steps > 0 && (
                    <span className="text-[11px] leading-4 text-secondary tabular-nums">
                      {i18nService
                        .t('coworkSessionSpeedDialogCounts')
                        .replace('{turns}', String(telemetryViewModel.activity.turns))
                        .replace('{steps}', String(telemetryViewModel.activity.steps))}
                    </span>
                  )}
                  {onTogglePerformancePin && (
                    <button
                      type="button"
                      onClick={onTogglePerformancePin}
                      aria-pressed={isPerformancePinned}
                      title={i18nService.t(
                        isPerformancePinned
                          ? 'coworkSessionContextUnpinPerformance'
                          : 'coworkSessionContextPinPerformance',
                      )}
                      aria-label={i18nService.t(
                        isPerformancePinned
                          ? 'coworkSessionContextUnpinPerformance'
                          : 'coworkSessionContextPinPerformance',
                      )}
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-md transition-colors hover:bg-surface-raised ${
                        isPerformancePinned ? 'text-primary' : 'text-muted hover:text-foreground'
                      }`}
                    >
                      <PushPinIcon filled={isPerformancePinned} className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <dl className="mt-2 space-y-1.5 text-xs">
                {telemetryViewModel.speed && (
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-secondary">{i18nService.t('coworkSessionSpeedDecodeRate')}</dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {i18nService.t('coworkSessionSpeed').replace('{tps}', telemetryViewModel.speed.formattedValue)}
                    </dd>
                  </div>
                )}
                {telemetryViewModel.cacheHit && (
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-secondary">{i18nService.t('coworkSessionCacheHitRateLabel')}</dt>
                    <dd
                      className="font-medium text-foreground tabular-nums"
                      title={i18nService.t('coworkSessionTokenCount').replace(
                        '{count}',
                        formatExactTokenCount(telemetryViewModel.cacheHit.totalTokens),
                      )}
                    >
                      {`${telemetryViewModel.cacheHit.detailPercentText}%`}
                    </dd>
                  </div>
                )}
                {telemetryViewModel.activity && telemetryViewModel.activity.llmMs > 0 && (
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-secondary">{i18nService.t('coworkSessionSpeedLlmTime')}</dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {formatDurationLabel(telemetryViewModel.activity.llmMs)}
                    </dd>
                  </div>
                )}
                {telemetryViewModel.activity && telemetryViewModel.activity.toolMs > 0 && (
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-secondary">{i18nService.t('coworkSessionSpeedToolTime')}</dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {formatDurationLabel(telemetryViewModel.activity.toolMs)}
                    </dd>
                  </div>
                )}
                {telemetryViewModel.activity && telemetryViewModel.activity.avgTtftMs !== null && (
                  <div className="flex items-center justify-between gap-3">
                    <dt className="text-secondary">{i18nService.t('coworkSessionSpeedAvgTtft')}</dt>
                    <dd className="font-medium text-foreground tabular-nums">
                      {formatDurationLabel(telemetryViewModel.activity.avgTtftMs)}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
};

export default SessionContextPopover;
