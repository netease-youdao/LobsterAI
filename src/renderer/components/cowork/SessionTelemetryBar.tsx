import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import type { CoworkContextUsage } from '../../types/cowork';
import { formatTokenCount } from '../../utils/tokenFormat';
import PushPinIcon from '../icons/PushPinIcon';
import Tooltip, {
  TOOLTIP_DARK_BUBBLE_CLASS_NAME,
  TooltipAlign,
  TooltipPosition,
} from '../ui/Tooltip';
import ContextUsageIndicator, { ContextUsageIndicatorVariant } from './ContextUsageIndicator';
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
  formatCompactDurationParts,
  formatExactTokenCount,
  hasSessionPerformanceTelemetry,
  resolveCenteredFooterLayout,
  SessionTelemetryDensity,
} from './sessionTelemetry';

export interface SessionTelemetryBarProps {
  sessionId?: string;
  usage?: CoworkContextUsage;
  isStreaming?: boolean;
  visible?: boolean;
  showContextUsage?: boolean;
  compacting?: boolean;
  showCompactAction?: boolean;
  compactDisabled?: boolean;
  compactBlockedReason?: string;
  onCompact?: () => void;
  onToggleVisible?: () => void;
  onOpenStats?: () => void;
  onContextPopoverOpenChange?: (open: boolean) => void;
  density?: SessionTelemetryDensity;
  className?: string;
}

const POPOVER_DESIRED_WIDTH = 264;
const POPOVER_ESTIMATED_HEIGHT = 216;
const POPOVER_GAP_PX = 8;
const TOOLTIP_DELAY_MS = 350;
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const TelemetryMetricKey = {
  Speed: 'speed',
  Cache: 'cache',
} as const;
type TelemetryMetricKey = typeof TelemetryMetricKey[keyof typeof TelemetryMetricKey];

const GaugeIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.35"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2.75 11.75a5.75 5.75 0 1 1 10.5 0" />
    <path d="M8 9.25 10.75 6.5" />
    <circle cx="8" cy="9.75" r="0.85" fill="currentColor" stroke="none" />
  </svg>
);

const DatabaseIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.35"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <ellipse cx="8" cy="3.75" rx="4.75" ry="1.85" />
    <path d="M3.25 3.75v8.5c0 1.02 2.13 1.85 4.75 1.85s4.75-.83 4.75-1.85v-8.5" />
    <path d="M3.25 8c0 1.02 2.13 1.85 4.75 1.85s4.75-.83 4.75-1.85" />
  </svg>
);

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

function formatTokenCountLabel(tokens: number): string {
  return i18nService
    .t('coworkSessionTokenCount')
    .replace('{count}', formatExactTokenCount(tokens));
}

function formatCompactTokenLabel(tokens: number): string {
  return i18nService
    .t('coworkSessionTokenCount')
    .replace('{count}', formatTokenCount(tokens));
}

interface MetricLabelContent {
  node: React.ReactNode;
  text: string;
}

function buildMetricLabel(parts: Array<string | null>): MetricLabelContent | null {
  const present = parts.filter((part): part is string => Boolean(part));
  if (present.length === 0) return null;
  if (present.length === 1) {
    return { node: present[0], text: present[0] };
  }
  return {
    node: (
      <>
        {present.map((part, index) => (
          <React.Fragment key={`${part}-${index}`}>
            {index > 0 && (
              <span
                aria-hidden="true"
                data-telemetry-separator="true"
                className="mx-1 text-secondary/45"
              >
                ·
              </span>
            )}
            <span>{part}</span>
          </React.Fragment>
        ))}
      </>
    ),
    text: present.join(' · '),
  };
}

interface TelemetryDetailPillProps {
  sessionId?: string;
  density: SessionTelemetryDensity;
  metricKey: TelemetryMetricKey;
  icon: React.ReactNode;
  dialogIcon: React.ReactNode;
  label: React.ReactNode;
  labelText: string;
  leadingIndicator?: React.ReactNode;
  tooltipLines: string[];
  dialogTitle: string;
  dialogTitleValue?: string;
  dialogHeaderAction?: React.ReactNode;
  dialogFooter?: React.ReactNode;
  stabilizeWidth?: boolean;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  children: React.ReactNode;
}

const TelemetryDetailPill: React.FC<TelemetryDetailPillProps> = ({
  sessionId,
  density,
  metricKey,
  icon,
  dialogIcon,
  label,
  labelText,
  leadingIndicator,
  tooltipLines,
  dialogTitle,
  dialogTitleValue,
  dialogHeaderAction,
  dialogFooter,
  stabilizeWidth = false,
  open,
  onToggle,
  onClose,
  children,
}) => {
  const [popoverMounted, setPopoverMounted] = useState(false);
  const [placement, setPlacement] = useState<FixedPopoverPlacement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const latchedWidthRef = useRef<number>(0);
  const lastLabelLengthRef = useRef<number>(0);

  useEffect(() => {
    setPopoverMounted(false);
    setPlacement(null);
  }, [sessionId]);

  useIsomorphicLayoutEffect(() => {
    latchedWidthRef.current = 0;
    lastLabelLengthRef.current = 0;
    if (buttonRef.current) {
      buttonRef.current.style.minWidth = '';
    }
  }, [density, sessionId]);

  useIsomorphicLayoutEffect(() => {
    const buttonEl = buttonRef.current;
    if (!buttonEl || !stabilizeWidth) return;
    if (lastLabelLengthRef.current === labelText.length && latchedWidthRef.current > 0) return;
    lastLabelLengthRef.current = labelText.length;
    buttonEl.style.minWidth = '';
    const measuredWidth = Math.ceil(buttonEl.getBoundingClientRect().width);
    if (measuredWidth > latchedWidthRef.current) {
      latchedWidthRef.current = measuredWidth;
    }
    if (latchedWidthRef.current > 0) {
      buttonEl.style.minWidth = `${latchedWidthRef.current}px`;
    }
  }, [labelText, stabilizeWidth]);

  const updatePlacement = useCallback(() => {
    const anchorEl = rootRef.current;
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const boundary = resolvePopoverBoundaryBounds(anchorEl);
    const centeredRight = anchorRect.left + anchorRect.width / 2 + POPOVER_DESIRED_WIDTH / 2;
    const nextPlacement = resolveFixedPopoverPlacement({
      anchor: {
        top: anchorRect.top,
        bottom: anchorRect.bottom,
        left: anchorRect.left,
        right: centeredRight,
      },
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredWidth: POPOVER_DESIRED_WIDTH,
      estimatedHeight: POPOVER_ESTIMATED_HEIGHT,
      gap: POPOVER_GAP_PX,
      boundary,
      preferredAlign: 'right',
    });
    setPlacement((prev) => (isSameFixedPopoverPlacement(prev, nextPlacement) ? prev : nextPlacement));
  }, []);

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
    if (!open) {
      return undefined;
    }
    setPopoverMounted(true);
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
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, open]);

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

  const tooltipContent = (
    <>
      {tooltipLines.map((line, index) => (
        <React.Fragment key={`${line}-${index}`}>
          <span className={index === tooltipLines.length - 1 && tooltipLines.length > 1 ? 'text-white/70' : undefined}>
            {line}
          </span>
          {index < tooltipLines.length - 1 && <br />}
        </React.Fragment>
      ))}
    </>
  );

  return (
    <div
      ref={rootRef}
      data-telemetry-metric={metricKey}
      className="relative inline-flex shrink-0"
    >
      <Tooltip
        portal
        multiline
        content={tooltipContent}
        position={TooltipPosition.Top}
        align={TooltipAlign.Center}
        delay={TOOLTIP_DELAY_MS}
        maxWidth="min(260px, calc(100vw - 24px))"
        disabled={open}
        bubbleClassName={TOOLTIP_DARK_BUBBLE_CLASS_NAME}
        className="inline-flex shrink-0"
      >
        <button
          ref={buttonRef}
          type="button"
          onClick={onToggle}
          aria-label={tooltipLines[0]}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={`inline-flex min-h-[22px] max-w-full items-center gap-1.5 rounded-lg px-2 py-px text-[length:var(--lobster-text-sidebarMeta)] leading-5 whitespace-nowrap transition-colors ${
            open
              ? 'bg-surface-raised text-foreground'
              : 'text-secondary hover:bg-surface-raised hover:text-foreground'
          }`}
        >
          {leadingIndicator}
          {icon}
          <span className="truncate tabular-nums">{label}</span>
        </button>
      </Tooltip>
      {popoverMounted && popoverStyle && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={dialogTitle}
          aria-hidden={!open || undefined}
          data-state={open ? PopoverPresenceState.Open : PopoverPresenceState.Closed}
          data-placement={placement?.direction}
          data-align={PopoverOriginAlign.Center}
          style={popoverStyle}
          className="anchored-popover z-[70] overflow-y-auto rounded-2xl border border-border bg-surface p-3.5 text-foreground shadow-popover"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground">
              {dialogIcon}
              <span className="truncate">{dialogTitle}</span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {dialogTitleValue && (
                <span className="shrink-0 text-[13px] font-medium text-foreground tabular-nums">
                  {dialogTitleValue}
                </span>
              )}
              {dialogHeaderAction}
            </div>
          </div>
          <div className="mt-2.5 border-t border-border pt-2.5">
            {children}
          </div>
          {dialogFooter && (
            <div className="mt-2.5 border-t border-border pt-2">
              {dialogFooter}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
};

const SessionTelemetryBar: React.FC<SessionTelemetryBarProps> = ({
  sessionId,
  usage,
  isStreaming = false,
  visible = true,
  showContextUsage = true,
  compacting = false,
  showCompactAction = false,
  compactDisabled = false,
  compactBlockedReason,
  onCompact,
  onToggleVisible,
  onOpenStats,
  onContextPopoverOpenChange,
  density = SessionTelemetryDensity.Full,
  className = '',
}) => {
  const viewModel = useMemo(() => buildSessionTelemetryViewModel(usage), [usage]);
  const [openMetric, setOpenMetric] = useState<TelemetryMetricKey | null>(null);

  useEffect(() => {
    setOpenMetric(null);
  }, [sessionId]);

  useEffect(() => {
    if (!visible && openMetric !== null) {
      setOpenMetric(null);
    }
  }, [openMetric, visible]);

  const handleCloseMetric = useCallback(() => {
    setOpenMetric(null);
  }, []);

  const handleContextPopoverOpenChange = useCallback((open: boolean) => {
    if (open) {
      setOpenMetric(null);
    }
    onContextPopoverOpenChange?.(open);
  }, [onContextPopoverOpenChange]);

  const hasContextSection = showContextUsage && (compacting || viewModel.hasContextUsage);
  const hasPerformanceSection = visible && hasSessionPerformanceTelemetry(usage);

  if (!hasContextSection && !hasPerformanceSection) {
    return null;
  }

  const isDetailed = density === SessionTelemetryDensity.Detailed;
  const isCompact = density === SessionTelemetryDensity.Compact;
  const speed = viewModel.speed;
  const activity = viewModel.activity;
  const cacheHit = viewModel.cacheHit;

  const countsText = activity && activity.steps > 0
    ? i18nService
        .t('coworkSessionSpeedDialogCounts')
        .replace('{turns}', String(activity.turns))
        .replace('{steps}', String(activity.steps))
    : null;
  const speedFullText = speed
    ? i18nService.t('coworkSessionSpeed').replace('{tps}', speed.formattedValue)
    : null;
  const speedCompactText = speed
    ? i18nService.t('coworkSessionSpeedCompact').replace('{tps}', speed.formattedValue)
    : null;
  const activityLabel = isDetailed
    ? buildMetricLabel([countsText, speedFullText])
    : isCompact
      ? buildMetricLabel([speedCompactText ?? countsText])
      : buildMetricLabel([speedFullText ?? countsText]);
  const hasActivityDetails = Boolean(
    speed || (activity && (activity.llmMs > 0 || activity.toolMs > 0 || activity.avgTtftMs !== null)),
  );
  const cacheHitText = cacheHit
    ? i18nService.t('coworkSessionCacheHit').replace('{percent}', cacheHit.percentText)
    : null;
  const compactTotalTokensText = cacheHit && cacheHit.totalTokens > 0
    ? formatCompactTokenLabel(cacheHit.totalTokens)
    : null;
  const cacheLabel = cacheHit
    ? isDetailed
      ? buildMetricLabel([compactTotalTokensText, cacheHitText])
      : isCompact
        ? buildMetricLabel([`${cacheHit.percentText}%`])
        : buildMetricLabel([cacheHitText])
    : null;

  const pinToggleButton = onToggleVisible ? (
    <button
      type="button"
      onClick={onToggleVisible}
      aria-pressed={visible}
      title={i18nService.t(
        visible
          ? 'coworkSessionContextUnpinPerformance'
          : 'coworkSessionContextPinPerformance',
      )}
      aria-label={i18nService.t(
        visible
          ? 'coworkSessionContextUnpinPerformance'
          : 'coworkSessionContextPinPerformance',
      )}
      className={`inline-flex h-5 w-5 items-center justify-center rounded-md transition-colors hover:bg-surface-raised ${
        visible ? 'text-primary' : 'text-muted hover:text-foreground'
      }`}
    >
      <PushPinIcon filled={visible} className="h-3.5 w-3.5" />
    </button>
  ) : undefined;

  const statsShortcutFooter = onOpenStats ? (
    <button
      type="button"
      onClick={() => {
        setOpenMetric(null);
        onOpenStats();
      }}
      className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised"
    >
      <span>{i18nService.t('coworkSessionViewStatsShortcut')}</span>
      <span aria-hidden="true" className="text-secondary">→</span>
    </button>
  ) : undefined;

  const streamingDot = isStreaming ? (
    <span
      className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary animate-pulse motion-reduce:animate-none"
      aria-hidden="true"
    />
  ) : undefined;

  const activityTooltipHeadline = speed
    ? i18nService.t('coworkSessionSpeedTooltip').replace('{tps}', speed.formattedValue)
    : countsText ?? i18nService.t('coworkSessionSpeedDialogTitle');

  return (
    <div
      data-session-telemetry-bar="true"
      data-telemetry-density={density}
      data-telemetry-live={isStreaming ? 'true' : 'false'}
      className={`inline-flex min-w-0 shrink-0 items-center ${isCompact ? 'gap-0.5' : 'gap-1'} ${className}`}
    >
      {hasPerformanceSection && activityLabel && (
        hasActivityDetails ? (
          <TelemetryDetailPill
            sessionId={sessionId}
            density={density}
            metricKey={TelemetryMetricKey.Speed}
            icon={<GaugeIcon className="h-3.5 w-3.5 shrink-0" />}
            dialogIcon={<GaugeIcon className="h-3.5 w-3.5 shrink-0" />}
            label={activityLabel.node}
            labelText={activityLabel.text}
            leadingIndicator={streamingDot}
            tooltipLines={[
              activityTooltipHeadline,
              i18nService.t('coworkSessionSpeedDetailsHint'),
            ]}
            dialogTitle={i18nService.t('coworkSessionSpeedDialogTitle')}
            dialogTitleValue={countsText ?? undefined}
            dialogHeaderAction={pinToggleButton}
            dialogFooter={statsShortcutFooter}
            stabilizeWidth={isStreaming}
            open={openMetric === TelemetryMetricKey.Speed}
            onToggle={() => setOpenMetric(current => (
              current === TelemetryMetricKey.Speed ? null : TelemetryMetricKey.Speed
            ))}
            onClose={handleCloseMetric}
          >
            <dl className="space-y-1.5 text-xs">
              {activity && activity.llmMs > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-secondary">{i18nService.t('coworkSessionSpeedLlmTime')}</dt>
                  <dd className="font-medium text-foreground tabular-nums">{formatDurationLabel(activity.llmMs)}</dd>
                </div>
              )}
              {activity && activity.toolMs > 0 && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-secondary">{i18nService.t('coworkSessionSpeedToolTime')}</dt>
                  <dd className="font-medium text-foreground tabular-nums">{formatDurationLabel(activity.toolMs)}</dd>
                </div>
              )}
              {activity && activity.avgTtftMs !== null && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-secondary">{i18nService.t('coworkSessionSpeedAvgTtft')}</dt>
                  <dd className="font-medium text-foreground tabular-nums">{formatDurationLabel(activity.avgTtftMs)}</dd>
                </div>
              )}
              {speedFullText && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-secondary">{i18nService.t('coworkSessionSpeedDecodeRate')}</dt>
                  <dd className="font-medium text-foreground tabular-nums">{speedFullText}</dd>
                </div>
              )}
            </dl>
          </TelemetryDetailPill>
        ) : (
          <span
            data-telemetry-metric={TelemetryMetricKey.Speed}
            className="inline-flex min-h-[22px] shrink-0 items-center gap-1.5 px-2 py-px text-[length:var(--lobster-text-sidebarMeta)] leading-5 whitespace-nowrap text-secondary"
          >
            {streamingDot}
            <GaugeIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="tabular-nums">{activityLabel.node}</span>
          </span>
        )
      )}
      {hasPerformanceSection && cacheHit && cacheLabel && (
        <TelemetryDetailPill
          sessionId={sessionId}
          density={density}
          metricKey={TelemetryMetricKey.Cache}
          icon={<DatabaseIcon className="h-3.5 w-3.5 shrink-0" />}
          dialogIcon={<DatabaseIcon className="h-3.5 w-3.5 shrink-0" />}
          label={cacheLabel.node}
          labelText={cacheLabel.text}
          leadingIndicator={!activityLabel ? streamingDot : undefined}
          tooltipLines={[
            i18nService.t('coworkSessionCacheHitTooltip').replace('{percent}', cacheHit.detailPercentText),
            i18nService.t('coworkSessionCacheHitDetailsHint'),
          ]}
          dialogTitle={i18nService.t('coworkSessionCacheDialogTitle')}
          dialogTitleValue={formatTokenCountLabel(cacheHit.totalTokens)}
          dialogHeaderAction={pinToggleButton}
          stabilizeWidth={isStreaming}
          open={openMetric === TelemetryMetricKey.Cache}
          onToggle={() => setOpenMetric(current => (
            current === TelemetryMetricKey.Cache ? null : TelemetryMetricKey.Cache
          ))}
          onClose={handleCloseMetric}
        >
          <dl className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-secondary">{i18nService.t('coworkSessionCacheHitRateLabel')}</dt>
              <dd className="font-medium text-foreground tabular-nums">{`${cacheHit.detailPercentText}%`}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-secondary">{i18nService.t('coworkSessionTokenUncachedInput')}</dt>
              <dd className="font-medium text-foreground tabular-nums">{formatTokenCountLabel(cacheHit.uncachedInputTokens)}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-secondary">{i18nService.t('coworkSessionTokenCacheRead')}</dt>
              <dd className="font-medium text-foreground tabular-nums">{formatTokenCountLabel(cacheHit.cacheReadTokens)}</dd>
            </div>
            {cacheHit.cacheWriteTokens > 0 && (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-secondary">{i18nService.t('coworkSessionTokenCacheWrite')}</dt>
                <dd className="font-medium text-foreground tabular-nums">{formatTokenCountLabel(cacheHit.cacheWriteTokens)}</dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <dt className="text-secondary">{i18nService.t('coworkSessionTokenOutput')}</dt>
              <dd className="font-medium text-foreground tabular-nums">{formatTokenCountLabel(cacheHit.outputTokens)}</dd>
            </div>
          </dl>
        </TelemetryDetailPill>
      )}
      {hasContextSection && (
        <span data-telemetry-metric="context" className="inline-flex shrink-0">
          <ContextUsageIndicator
            sessionId={sessionId}
            usage={usage}
            compacting={compacting}
            showCompactAction={showCompactAction}
            compactDisabled={compactDisabled}
            compactBlockedReason={compactBlockedReason}
            onCompact={onCompact}
            onPopoverOpenChange={handleContextPopoverOpenChange}
            variant={ContextUsageIndicatorVariant.Inline}
          />
        </span>
      )}
    </div>
  );
};

export interface SessionFooterRowProps {
  disclaimer: string;
  sessionId?: string;
  usage?: CoworkContextUsage;
  isStreaming?: boolean;
  showTelemetry?: boolean;
  onToggleTelemetryVisible?: () => void;
  onOpenStats?: () => void;
}

/**
 * Single centered footer row below the active-session composer: keeps the
 * disclaimer and DSH-style telemetry on one balanced visual anchor, stepping
 * telemetry density down cleanly as the pane narrows.
 */
export const SessionFooterRow: React.FC<SessionFooterRowProps> = ({
  disclaimer,
  sessionId,
  usage,
  isStreaming = false,
  showTelemetry = true,
  onToggleTelemetryVisible,
  onOpenStats,
}) => {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [rowWidth, setRowWidth] = useState<number>(0);

  const hasTelemetry = showTelemetry && hasSessionPerformanceTelemetry(usage);

  useEffect(() => {
    const element = rowRef.current;
    if (!element) return undefined;

    const updateWidth = () => {
      const nextWidth = Math.round(element.getBoundingClientRect().width);
      setRowWidth(current => (current === nextWidth ? current : nextWidth));
    };

    updateWidth();
    if (typeof ResizeObserver === 'undefined') return undefined;

    const resizeObserver = new ResizeObserver(updateWidth);
    resizeObserver.observe(element);
    return () => resizeObserver.disconnect();
  }, [hasTelemetry]);

  const layout = resolveCenteredFooterLayout(rowWidth, hasTelemetry);

  return (
    <div
      ref={rowRef}
      data-session-footer-row="true"
      data-footer-layout={layout.mode}
      className="mt-1.5 flex min-h-[22px] items-center justify-center px-2"
    >
      <span className="pointer-events-none min-w-0 select-none truncate text-center text-[length:var(--lobster-text-sidebarMeta)] leading-5 text-secondary/85">
        {disclaimer}
      </span>
      {layout.showTelemetry && (
        <>
          <span
            aria-hidden="true"
            data-session-footer-divider="true"
            className="ml-2.5 mr-0.5 h-3 w-px shrink-0 bg-foreground/15"
          />
          <SessionTelemetryBar
            sessionId={sessionId}
            usage={usage}
            isStreaming={isStreaming}
            visible={showTelemetry}
            showContextUsage={false}
            onToggleVisible={onToggleTelemetryVisible}
            onOpenStats={onOpenStats}
            density={layout.telemetryDensity}
          />
        </>
      )}
    </div>
  );
};

export default SessionTelemetryBar;
