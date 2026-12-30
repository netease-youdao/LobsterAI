import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { ContextCleanupApplyResult, ContextCleanupScanResult } from '../../../shared/contextCleanup/types';
import { contextCleanupService } from '../../services/contextCleanup';
import { i18nService } from '../../services/i18n';
import type { CoworkContextUsage } from '../../types/cowork';
import { formatTokenCount } from '../../utils/tokenFormat';
import Tooltip, {
  TOOLTIP_DARK_BUBBLE_CLASS_NAME,
  TooltipAlign,
  TooltipPosition,
} from '../ui/Tooltip';
import ContextCleanupModal from './ContextCleanupModal';
import { showContextCleanupUndoToast } from './contextCleanupToast';
import {
  buildContextUsagePopoverViewModel,
  ContextBarSegmentKind,
  ContextBreakdownSegmentKey,
} from './contextUsagePopover';
import {
  ANCHORED_POPOVER_EXIT_DURATION_MS,
  type FixedPopoverPlacement,
  isSameFixedPopoverPlacement,
  PopoverOriginAlign,
  PopoverPresenceState,
  resolveFixedPopoverPlacement,
  resolvePopoverBoundaryBounds,
} from './popoverPlacement';
import {
  buildSessionTelemetryViewModel,
  formatExactTokenCount,
} from './sessionTelemetry';

export const ContextUsageIndicatorVariant = {
  Icon: 'icon',
  Inline: 'inline',
} as const;
export type ContextUsageIndicatorVariant =
  typeof ContextUsageIndicatorVariant[keyof typeof ContextUsageIndicatorVariant];

interface ContextUsageIndicatorProps {
  sessionId?: string;
  usage?: CoworkContextUsage;
  compacting?: boolean;
  showCompactAction?: boolean;
  compactDisabled?: boolean;
  compactBlockedReason?: string;
  onCompact?: () => void;
  onPopoverOpenChange?: (open: boolean) => void;
  variant?: ContextUsageIndicatorVariant;
  className?: string;
  showTooltip?: boolean;
}

const RADIUS = 7;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const POPOVER_DESIRED_WIDTH = 268;
const POPOVER_ESTIMATED_HEIGHT = 224;
const POPOVER_ESTIMATED_HEIGHT_WITH_TELEMETRY = 296;
const POPOVER_GAP_PX = 8;
const TOOLTIP_DELAY_MS = 350;
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const SEGMENT_BAR_CLASS: Record<ContextBarSegmentKind, string> = {
  [ContextBarSegmentKind.System]: 'bg-sky-500 dark:bg-sky-400',
  [ContextBarSegmentKind.Tools]: 'bg-amber-500 dark:bg-amber-400',
  [ContextBarSegmentKind.Messages]: 'bg-violet-500 dark:bg-violet-400',
  [ContextBarSegmentKind.Total]: 'bg-foreground/55',
};

const ROW_SWATCH_CLASS: Record<ContextBreakdownSegmentKey, string> = {
  [ContextBreakdownSegmentKey.System]: 'bg-sky-500 dark:bg-sky-400',
  [ContextBreakdownSegmentKey.Tools]: 'bg-amber-500 dark:bg-amber-400',
  [ContextBreakdownSegmentKey.Messages]: 'bg-violet-500 dark:bg-violet-400',
};

const formatTooltip = (
  usage: CoworkContextUsage | undefined,
  showCompactAction: boolean,
): string => {
  if (!usage || typeof usage.percent !== 'number') {
    return i18nService.t('coworkContextUsageUnknown');
  }
  const lines = [
    i18nService.t('coworkContextUsagePercent').replace('{percent}', String(usage.percent)),
  ];
  if (typeof usage.usedTokens === 'number' && typeof usage.contextTokens === 'number') {
    lines.push(
      i18nService.t('coworkContextUsageTokens')
        .replace('{used}', formatTokenCount(usage.usedTokens))
        .replace('{total}', formatTokenCount(usage.contextTokens)),
    );
  }
  lines.push(
    i18nService.t(showCompactAction ? 'coworkContextUsageDetailsHint' : 'coworkContextUsageReadOnlyHint'),
  );
  return lines.join('\n');
};

const ContextUsageIndicator: React.FC<ContextUsageIndicatorProps> = ({
  sessionId,
  usage,
  compacting = false,
  showCompactAction = false,
  compactDisabled = false,
  compactBlockedReason,
  onCompact,
  onPopoverOpenChange,
  variant = ContextUsageIndicatorVariant.Icon,
  className = '',
  showTooltip = true,
}) => {
  const viewModel = useMemo(() => buildContextUsagePopoverViewModel(usage), [usage]);
  const telemetryViewModel = useMemo(() => buildSessionTelemetryViewModel(usage), [usage]);
  const hasPerformanceMetrics = Boolean(telemetryViewModel.speed || telemetryViewModel.cacheHit);
  const [open, setOpen] = useState(false);
  const [popoverMounted, setPopoverMounted] = useState(false);
  const [placement, setPlacement] = useState<FixedPopoverPlacement | null>(null);
  const [cleanupScan, setCleanupScan] = useState<ContextCleanupScanResult | null>(
    () => contextCleanupService.getCachedScan(),
  );
  const [cleanupModalOpen, setCleanupModalOpen] = useState(false);
  const mountedRef = useRef(true);
  const openRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const computePlacement = useCallback((): FixedPopoverPlacement | null => {
    const anchorEl = rootRef.current;
    if (!anchorEl) return null;
    const anchorRect = anchorEl.getBoundingClientRect();
    const boundary = resolvePopoverBoundaryBounds(anchorEl);
    return resolveFixedPopoverPlacement({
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
    });
  }, [hasPerformanceMetrics]);

  const updatePlacement = useCallback(() => {
    const nextPlacement = computePlacement();
    if (!nextPlacement) return;
    setPlacement((prev) => (isSameFixedPopoverPlacement(prev, nextPlacement) ? prev : nextPlacement));
  }, [computePlacement]);

  const setOpenWithCallback = useCallback((nextOpen: boolean) => {
    if (openRef.current === nextOpen) return;
    openRef.current = nextOpen;
    if (nextOpen) {
      const nextPlacement = computePlacement();
      if (nextPlacement) {
        setPlacement((prev) => (isSameFixedPopoverPlacement(prev, nextPlacement) ? prev : nextPlacement));
      }
      const cachedScan = contextCleanupService.getCachedScan();
      if (cachedScan) {
        setCleanupScan(cachedScan);
      }
      setPopoverMounted(true);
    }
    setOpen(nextOpen);
    onPopoverOpenChange?.(nextOpen);
  }, [computePlacement, onPopoverOpenChange]);

  useEffect(() => {
    openRef.current = false;
    setOpen(false);
    setPopoverMounted(false);
    setPlacement(null);
  }, [sessionId]);

  useEffect(() => {
    if (!viewModel && (openRef.current || popoverMounted)) {
      setOpenWithCallback(false);
      setPopoverMounted(false);
      setPlacement(null);
    }
  }, [popoverMounted, setOpenWithCallback, viewModel]);

  useEffect(() => {
    if (open) {
      setPopoverMounted(true);
      return undefined;
    }
    if (!popoverMounted) return undefined;
    const timer = setTimeout(() => {
      setPopoverMounted(false);
      setPlacement(null);
    }, ANCHORED_POPOVER_EXIT_DURATION_MS);
    return () => clearTimeout(timer);
  }, [open, popoverMounted]);

  useIsomorphicLayoutEffect(() => {
    if (!open || !viewModel) {
      return undefined;
    }
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    window.addEventListener('scroll', updatePlacement, true);
    return () => {
      window.removeEventListener('resize', updatePlacement);
      window.removeEventListener('scroll', updatePlacement, true);
    };
  }, [open, updatePlacement, viewModel]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    void contextCleanupService.scan().then((result) => {
      if (active) setCleanupScan(result);
    });
    return () => { active = false; };
  }, [open]);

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
      setOpenWithCallback(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenWithCallback(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, setOpenWithCallback]);

  const percent = viewModel?.percent;
  if (!compacting && percent === undefined) {
    return null;
  }

  const offset = percent === undefined
    ? CIRCUMFERENCE
    : CIRCUMFERENCE * (1 - Math.min(Math.max(percent, 0), 100) / 100);
  const canOpenPopover = Boolean(viewModel);
  const isActionButtonDisabled = compactDisabled || compacting || !onCompact;
  const tooltip = compacting
    ? i18nService.t('coworkContextCompacting')
    : formatTooltip(usage, showCompactAction && Boolean(onCompact));
  const tooltipLines = tooltip.split('\n');

  const handleTogglePopover = () => {
    if (!canOpenPopover) return;
    setOpenWithCallback(!open);
  };

  const handlePrefetchCleanupScan = () => {
    if (!canOpenPopover) return;
    const cached = contextCleanupService.getCachedScan();
    if (cached) {
      setCleanupScan((prev) => (prev === cached ? prev : cached));
      return;
    }
    void contextCleanupService.scan().then((result) => {
      if (mountedRef.current && result) {
        setCleanupScan(result);
      }
    });
  };

  const handleCompactClick = () => {
    if (isActionButtonDisabled) return;
    setOpenWithCallback(false);
    onCompact?.();
  };

  const handleOpenCleanupModal = () => {
    setOpenWithCallback(false);
    setCleanupModalOpen(true);
  };

  const handleCleanupApplied = (result: ContextCleanupApplyResult) => {
    if (result.closedCount > 0 && result.undoToken) {
      showContextCleanupUndoToast(
        {
          closedCount: result.closedCount,
          savedTokens: result.savedTokens,
          undoToken: result.undoToken,
        },
        {
          onUndone: () => {
            if (mountedRef.current) {
              setCleanupScan(null);
            }
          },
        },
      );
    }
    setCleanupScan(null);
  };

  const recommendedCleanupCount = cleanupScan
    ? cleanupScan.candidates.filter(c => c.defaultSelected).length
    : 0;
  const showCleanupHint = Boolean(cleanupScan?.shouldPromptInPopover && recommendedCleanupCount > 0);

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

  const isInline = variant === ContextUsageIndicatorVariant.Inline;
  const ringStatusClass = usage?.status === 'danger'
    ? 'text-red-500 dark:text-red-400'
    : usage?.status === 'warning'
      ? 'text-amber-500 dark:text-amber-400'
      : 'text-secondary';

  const tooltipContent = (
    <>
      {tooltipLines.map((line, index) => (
        <React.Fragment key={`${line}-${index}`}>
          <span className={index === tooltipLines.length - 1 && canOpenPopover && !compacting ? 'text-white/70' : undefined}>
            {line}
          </span>
          {index < tooltipLines.length - 1 && <br />}
        </React.Fragment>
      ))}
    </>
  );

  return (
    <div ref={rootRef} className={`relative inline-flex flex-shrink-0 ${className}`}>
      <Tooltip
        portal
        multiline
        content={tooltipContent}
        position={TooltipPosition.Top}
        align={isInline ? TooltipAlign.End : TooltipAlign.Center}
        delay={TOOLTIP_DELAY_MS}
        maxWidth="min(260px, calc(100vw - 24px))"
        disabled={open || !showTooltip}
        bubbleClassName={TOOLTIP_DARK_BUBBLE_CLASS_NAME}
        className="inline-flex shrink-0"
      >
        <button
          type="button"
          onClick={handleTogglePopover}
          onMouseEnter={handlePrefetchCleanupScan}
          onFocus={handlePrefetchCleanupScan}
          disabled={!canOpenPopover}
          aria-label={tooltip}
          aria-haspopup={canOpenPopover ? 'dialog' : undefined}
          aria-expanded={canOpenPopover ? open : undefined}
          className={isInline
            ? `relative inline-flex h-7 flex-shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12px] leading-4 whitespace-nowrap transition-colors ${
                !canOpenPopover
                  ? 'cursor-default text-secondary/70'
                  : open
                    ? 'bg-surface-raised text-foreground'
                    : 'text-secondary hover:bg-surface-raised hover:text-foreground'
              }`
            : `relative flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg transition-colors ${
                !canOpenPopover
                  ? 'cursor-default text-secondary/70'
                  : open
                    ? 'bg-surface-raised text-foreground'
                    : 'text-secondary hover:bg-surface-raised hover:text-foreground'
              }`}
        >
          <svg
            viewBox="0 0 20 20"
            className={`${isInline ? 'h-3.5 w-3.5' : 'h-5 w-5'} shrink-0 ${ringStatusClass} ${compacting ? 'animate-spin' : ''}`}
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <circle
              cx="10"
              cy="10"
              r={RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth={isInline ? '2.2' : '2'}
              opacity={isInline ? '0.28' : '0.42'}
            />
            <circle
              cx="10"
              cy="10"
              r={RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth={isInline ? '2.2' : '2'}
              opacity="1"
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={offset}
              transform="rotate(-90 10 10)"
            />
          </svg>
          {isInline && percent !== undefined && (
            <span className="tabular-nums">{`${percent}%`}</span>
          )}
        </button>
      </Tooltip>
      {popoverMounted && viewModel && popoverStyle && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={i18nService.t('coworkContextUsagePercent').replace('{percent}', String(viewModel.percent))}
          aria-hidden={!open || undefined}
          data-state={open ? PopoverPresenceState.Open : PopoverPresenceState.Closed}
          data-placement={placement?.direction}
          data-align={PopoverOriginAlign.Right}
          style={popoverStyle}
          className="anchored-popover z-[70] overflow-y-auto rounded-2xl border border-border bg-surface p-3.5 text-foreground shadow-popover"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] font-medium text-foreground tabular-nums">
              {i18nService.t('coworkContextUsagePercent').replace('{percent}', String(viewModel.percent))}
            </span>
            {typeof viewModel.usedTokens === 'number' && typeof viewModel.contextTokens === 'number' && (
              <span className="text-[11px] text-secondary tabular-nums">
                {`~${formatTokenCount(viewModel.usedTokens)} / ${formatTokenCount(viewModel.contextTokens)}`}
              </span>
            )}
          </div>

          <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-surface-raised">
            {viewModel.barSegments.map((segment) => (
              <div
                key={segment.key}
                className={`h-full transition-[width] duration-200 ${SEGMENT_BAR_CLASS[segment.key]}`}
                style={{ width: `${segment.widthPercent}%` }}
              />
            ))}
          </div>

          {viewModel.rows.length > 0 && (
            <dl className="mt-3 space-y-1.5 text-xs">
              {viewModel.rows.map((row) => (
                <div key={row.key} className="flex items-center justify-between gap-3">
                  <dt className="flex min-w-0 items-center gap-2 text-secondary">
                    <span
                      className={`h-2 w-2 flex-shrink-0 rounded-full ${ROW_SWATCH_CLASS[row.key]}`}
                      aria-hidden="true"
                    />
                    <span className="truncate">{i18nService.t(row.labelKey)}</span>
                  </dt>
                  <dd className="flex-shrink-0 font-medium text-foreground tabular-nums">
                    {`~${formatTokenCount(row.tokens)}`}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {hasPerformanceMetrics && (
            <div className="mt-3 border-t border-border pt-2.5">
              <dl className="space-y-1.5 text-xs">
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
              </dl>
            </div>
          )}

          <div
            className={`grid transition-[grid-template-rows,opacity,margin] duration-150 ease-out motion-reduce:transition-none ${
              showCleanupHint
                ? 'mt-3 grid-rows-[1fr] opacity-100'
                : 'mt-0 grid-rows-[0fr] opacity-0'
            }`}
            aria-hidden={!showCleanupHint}
          >
            <div className="overflow-hidden">
              {showCleanupHint && cleanupScan && (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-surface-raised/80 px-2.5 py-2 text-[11px]">
                  <span className="leading-4 text-secondary">
                    {i18nService.t('contextCleanupPopoverHint')
                      .replace('{count}', String(recommendedCleanupCount))
                      .replace('{tokens}', formatTokenCount(cleanupScan.recommendedSavableTokens))}
                  </span>
                  <button
                    type="button"
                    onClick={handleOpenCleanupModal}
                    className="flex-shrink-0 font-medium text-primary hover:underline"
                  >
                    {i18nService.t('contextCleanupPopoverAction')}
                  </button>
                </div>
              )}
            </div>
          </div>

          {showCompactAction && onCompact && (
            <div className="mt-3 border-t border-border pt-2.5">
              <button
                type="button"
                onClick={handleCompactClick}
                disabled={isActionButtonDisabled}
                className={`flex w-full items-center justify-center rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  isActionButtonDisabled
                    ? 'cursor-not-allowed bg-surface-raised text-secondary'
                    : 'bg-action text-action-foreground hover:bg-action-hover'
                }`}
              >
                {compacting
                  ? i18nService.t('coworkContextCompacting')
                  : i18nService.t('coworkContextCompactAction')}
              </button>
              {compactDisabled && !compacting && compactBlockedReason && (
                <p className="mt-1.5 text-center text-[11px] leading-4 text-secondary">
                  {compactBlockedReason}
                </p>
              )}
            </div>
          )}
        </div>,
        document.body,
      )}
      <ContextCleanupModal
        isOpen={cleanupModalOpen}
        scanResult={cleanupScan}
        onClose={() => setCleanupModalOpen(false)}
        onApplied={handleCleanupApplied}
      />
    </div>
  );
};

export default ContextUsageIndicator;
