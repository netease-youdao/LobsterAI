import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import type { CoworkContextUsage } from '../../types/cowork';
import ContextUsageIndicator, { ContextUsageIndicatorVariant } from './ContextUsageIndicator';
import {
  type FixedPopoverPlacement,
  resolveFixedPopoverPlacement,
  resolvePopoverBoundaryBounds,
} from './popoverPlacement';
import {
  buildSessionTelemetryViewModel,
  formatCompactDurationParts,
  formatExactTokenCount,
  SessionTelemetryDensity,
} from './sessionTelemetry';

interface SessionTelemetryBarProps {
  sessionId?: string;
  usage?: CoworkContextUsage;
  compacting?: boolean;
  showCompactAction?: boolean;
  compactDisabled?: boolean;
  compactBlockedReason?: string;
  onCompact?: () => void;
  onContextPopoverOpenChange?: (open: boolean) => void;
  density?: SessionTelemetryDensity;
  className?: string;
}

const POPOVER_DESIRED_WIDTH = 244;
const POPOVER_ESTIMATED_HEIGHT = 196;
const POPOVER_GAP_PX = 8;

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

interface TelemetryDetailPillProps {
  metricKey: TelemetryMetricKey;
  icon: React.ReactNode;
  label: string;
  tooltipLines: string[];
  dialogTitle: string;
  dialogTitleValue?: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  children: React.ReactNode;
}

const TelemetryDetailPill: React.FC<TelemetryDetailPillProps> = ({
  metricKey,
  icon,
  label,
  tooltipLines,
  dialogTitle,
  dialogTitleValue,
  open,
  onToggle,
  onClose,
  children,
}) => {
  const [placement, setPlacement] = useState<FixedPopoverPlacement | null>(null);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const updatePlacement = useCallback(() => {
    const anchorEl = rootRef.current;
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const boundary = resolvePopoverBoundaryBounds(anchorEl);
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
      estimatedHeight: POPOVER_ESTIMATED_HEIGHT,
      gap: POPOVER_GAP_PX,
      boundary,
      preferredAlign: 'right',
    }));
  }, []);

  useLayoutEffect(() => {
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

  return (
    <span
      ref={rootRef}
      data-telemetry-metric={metricKey}
      className="group relative inline-flex shrink-0"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-label={tooltipLines[0]}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] leading-4 whitespace-nowrap transition-colors ${
          open
            ? 'bg-background/80 text-foreground'
            : 'text-secondary hover:bg-background/80 hover:text-foreground'
        }`}
      >
        {icon}
        <span className="tabular-nums">{label}</span>
      </button>
      {!open && (
        <span className="pointer-events-none absolute bottom-full right-0 z-50 mb-2 hidden min-w-max max-w-[min(260px,calc(100vw-24px))] whitespace-nowrap rounded-xl border border-border bg-surface px-3 py-2 text-left text-[12px] leading-5 text-foreground shadow-popover group-hover:block">
          {tooltipLines.map((line, index) => (
            <React.Fragment key={`${line}-${index}`}>
              <span className={index === tooltipLines.length - 1 && tooltipLines.length > 1 ? 'text-secondary' : undefined}>
                {line}
              </span>
              {index < tooltipLines.length - 1 && <br />}
            </React.Fragment>
          ))}
        </span>
      )}
      {open && popoverStyle && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={dialogTitle}
          style={popoverStyle}
          className="z-[70] overflow-y-auto rounded-2xl border border-border bg-surface p-3.5 text-foreground shadow-popover"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground">
              {icon}
              <span className="truncate">{dialogTitle}</span>
            </span>
            {dialogTitleValue && (
              <span className="shrink-0 text-[11px] text-secondary tabular-nums">
                {dialogTitleValue}
              </span>
            )}
          </div>
          <div className="mt-2.5 border-t border-border pt-2.5">
            {children}
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
};

const SessionTelemetryBar: React.FC<SessionTelemetryBarProps> = ({
  sessionId,
  usage,
  compacting = false,
  showCompactAction = false,
  compactDisabled = false,
  compactBlockedReason,
  onCompact,
  onContextPopoverOpenChange,
  density = SessionTelemetryDensity.Full,
  className = '',
}) => {
  const viewModel = useMemo(() => buildSessionTelemetryViewModel(usage), [usage]);
  const [openMetric, setOpenMetric] = useState<TelemetryMetricKey | null>(null);

  useEffect(() => {
    setOpenMetric(null);
  }, [sessionId]);

  const handleCloseMetric = useCallback(() => {
    setOpenMetric(null);
  }, []);

  const handleContextPopoverOpenChange = useCallback((open: boolean) => {
    if (open) {
      setOpenMetric(null);
    }
    onContextPopoverOpenChange?.(open);
  }, [onContextPopoverOpenChange]);

  if (!compacting && !viewModel.hasAnyMetric) {
    return null;
  }

  const isCompact = density === SessionTelemetryDensity.Compact;
  const speed = viewModel.speed;
  const activity = viewModel.activity;
  const cacheHit = viewModel.cacheHit;

  const speedLabel = speed
    ? i18nService
        .t(isCompact ? 'coworkSessionSpeedCompact' : 'coworkSessionSpeed')
        .replace('{tps}', speed.formattedValue)
    : null;
  const speedFullText = speed
    ? i18nService.t('coworkSessionSpeed').replace('{tps}', speed.formattedValue)
    : null;
  const cacheLabel = cacheHit
    ? isCompact
      ? `${cacheHit.percentText}%`
      : i18nService.t('coworkSessionCacheHit').replace('{percent}', cacheHit.percentText)
    : null;

  return (
    <div
      data-session-telemetry-bar="true"
      data-telemetry-density={density}
      className={`flex shrink-0 items-center justify-end ${isCompact ? 'gap-1' : 'gap-1.5'} ${className}`}
    >
      {speed && speedLabel && speedFullText && (
        <TelemetryDetailPill
          metricKey={TelemetryMetricKey.Speed}
          icon={<GaugeIcon className="h-3.5 w-3.5 shrink-0" />}
          label={speedLabel}
          tooltipLines={[
            i18nService.t('coworkSessionSpeedTooltip').replace('{tps}', speed.formattedValue),
            i18nService.t('coworkSessionSpeedDetailsHint'),
          ]}
          dialogTitle={i18nService.t('coworkSessionSpeedDialogTitle')}
          dialogTitleValue={activity && activity.steps > 0
            ? i18nService
                .t('coworkSessionSpeedDialogCounts')
                .replace('{turns}', String(activity.turns))
                .replace('{steps}', String(activity.steps))
            : undefined}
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
            <div className="flex items-center justify-between gap-3">
              <dt className="text-secondary">{i18nService.t('coworkSessionSpeedDecodeRate')}</dt>
              <dd className="font-medium text-foreground tabular-nums">{speedFullText}</dd>
            </div>
          </dl>
        </TelemetryDetailPill>
      )}
      {cacheHit && cacheLabel && (
        <TelemetryDetailPill
          metricKey={TelemetryMetricKey.Cache}
          icon={<DatabaseIcon className="h-3.5 w-3.5 shrink-0" />}
          label={cacheLabel}
          tooltipLines={[
            i18nService.t('coworkSessionCacheHitTooltip').replace('{percent}', cacheHit.detailPercentText),
            i18nService.t('coworkSessionCacheHitDetailsHint'),
          ]}
          dialogTitle={i18nService.t('coworkSessionCacheDialogTitle')}
          dialogTitleValue={formatTokenCountLabel(cacheHit.totalTokens)}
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
      {(compacting || viewModel.hasContextUsage) && (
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

export default SessionTelemetryBar;
