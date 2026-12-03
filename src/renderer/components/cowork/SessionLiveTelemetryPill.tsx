import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import type { CoworkContextUsage } from '../../types/cowork';
import PushPinIcon from '../icons/PushPinIcon';
import {
  type FixedPopoverPlacement,
  resolveFixedPopoverPlacement,
  resolvePopoverBoundaryBounds,
} from './popoverPlacement';
import { buildLiveTelemetrySummary } from './sessionContextViewModel';
import {
  buildSessionTelemetryViewModel,
  formatCompactDurationParts,
  formatExactTokenCount,
} from './sessionTelemetry';

const POPOVER_DESIRED_WIDTH = 256;
const POPOVER_ESTIMATED_HEIGHT = 216;
const POPOVER_GAP_PX = 8;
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

export interface SessionLiveTelemetryPillProps {
  sessionId?: string;
  usage?: CoworkContextUsage;
  isStreaming: boolean;
  visible: boolean;
  onToggleVisible: () => void;
  onOpenStats?: () => void;
}

const SessionLiveTelemetryPill: React.FC<SessionLiveTelemetryPillProps> = ({
  sessionId,
  usage,
  isStreaming,
  visible,
  onToggleVisible,
  onOpenStats,
}) => {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<FixedPopoverPlacement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const summary = useMemo(() => buildLiveTelemetrySummary(usage), [usage]);
  const telemetry = useMemo(() => buildSessionTelemetryViewModel(usage), [usage]);
  const shouldRender = Boolean(summary) && visible;

  useEffect(() => {
    setOpen(false);
  }, [sessionId]);

  useEffect(() => {
    if (!shouldRender && open) {
      setOpen(false);
    }
  }, [open, shouldRender]);

  const updatePlacement = useCallback(() => {
    const anchorEl = rootRef.current;
    if (!anchorEl) return;
    const anchorRect = anchorEl.getBoundingClientRect();
    const boundary = resolvePopoverBoundaryBounds(anchorEl);
    const centeredRight = anchorRect.left + anchorRect.width / 2 + POPOVER_DESIRED_WIDTH / 2;
    setPlacement(resolveFixedPopoverPlacement({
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
    }));
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (!open || !shouldRender) {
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
  }, [open, shouldRender, updatePlacement]);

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

  if (!shouldRender || !summary) {
    return null;
  }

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
    <div
      ref={rootRef}
      data-session-live-telemetry="true"
      data-telemetry-live={isStreaming ? 'true' : 'false'}
      className="pointer-events-auto relative inline-flex shrink-0"
    >
      <button
        type="button"
        onClick={() => setOpen(current => !current)}
        aria-label={summary.fullText}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={summary.fullText}
        className={`inline-flex h-7 max-w-[min(320px,calc(100vw-48px))] items-center gap-1.5 rounded-full border px-3 text-[11.5px] leading-4 whitespace-nowrap backdrop-blur-md transition-colors animate-fade-in-up motion-reduce:animate-none ${
          open
            ? 'border-border bg-surface text-foreground shadow-[0_3px_12px_rgba(15,23,42,0.12)] dark:shadow-[0_4px_16px_rgba(0,0,0,0.42)]'
            : 'border-border/80 bg-surface/90 text-secondary shadow-[0_2px_10px_rgba(15,23,42,0.08)] hover:bg-surface hover:text-foreground dark:shadow-[0_4px_14px_rgba(0,0,0,0.35)]'
        }`}
      >
        {isStreaming && (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary animate-pulse"
            aria-hidden="true"
          />
        )}
        <span className="truncate tabular-nums">{summary.fullText}</span>
      </button>

      {open && popoverStyle && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={i18nService.t('coworkSessionContextPerformanceSection')}
          style={popoverStyle}
          className="z-[70] overflow-y-auto rounded-2xl border border-border bg-surface p-3.5 text-foreground shadow-popover"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium leading-4 text-foreground">
              {i18nService.t('coworkSessionContextPerformanceSection')}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {telemetry.activity && telemetry.activity.steps > 0 && (
                <span className="text-[11px] leading-4 text-secondary tabular-nums">
                  {i18nService
                    .t('coworkSessionSpeedDialogCounts')
                    .replace('{turns}', String(telemetry.activity.turns))
                    .replace('{steps}', String(telemetry.activity.steps))}
                </span>
              )}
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
            </div>
          </div>

          <dl className="mt-2.5 space-y-1.5 border-t border-border pt-2.5 text-xs">
            {telemetry.speed && (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-secondary">{i18nService.t('coworkSessionSpeedDecodeRate')}</dt>
                <dd className="font-medium text-foreground tabular-nums">
                  {i18nService.t('coworkSessionSpeed').replace('{tps}', telemetry.speed.formattedValue)}
                </dd>
              </div>
            )}
            {telemetry.cacheHit && (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-secondary">{i18nService.t('coworkSessionCacheHitRateLabel')}</dt>
                <dd
                  className="font-medium text-foreground tabular-nums"
                  title={i18nService.t('coworkSessionTokenCount').replace(
                    '{count}',
                    formatExactTokenCount(telemetry.cacheHit.totalTokens),
                  )}
                >
                  {`${telemetry.cacheHit.detailPercentText}%`}
                </dd>
              </div>
            )}
            {telemetry.activity && telemetry.activity.llmMs > 0 && (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-secondary">{i18nService.t('coworkSessionSpeedLlmTime')}</dt>
                <dd className="font-medium text-foreground tabular-nums">
                  {formatDurationLabel(telemetry.activity.llmMs)}
                </dd>
              </div>
            )}
            {telemetry.activity && telemetry.activity.toolMs > 0 && (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-secondary">{i18nService.t('coworkSessionSpeedToolTime')}</dt>
                <dd className="font-medium text-foreground tabular-nums">
                  {formatDurationLabel(telemetry.activity.toolMs)}
                </dd>
              </div>
            )}
            {telemetry.activity && telemetry.activity.avgTtftMs !== null && (
              <div className="flex items-center justify-between gap-3">
                <dt className="text-secondary">{i18nService.t('coworkSessionSpeedAvgTtft')}</dt>
                <dd className="font-medium text-foreground tabular-nums">
                  {formatDurationLabel(telemetry.activity.avgTtftMs)}
                </dd>
              </div>
            )}
            {telemetry.cacheHit && telemetry.cacheHit.totalTokens > 0 && (
              <div className="flex items-center justify-between gap-3 border-t border-border pt-1.5">
                <dt className="text-secondary">{i18nService.t('coworkSessionCacheDialogTitle')}</dt>
                <dd className="font-medium text-foreground tabular-nums">
                  {i18nService.t('coworkSessionTokenCount').replace(
                    '{count}',
                    formatExactTokenCount(telemetry.cacheHit.totalTokens),
                  )}
                </dd>
              </div>
            )}
          </dl>
          {onOpenStats && (
            <div className="mt-2.5 border-t border-border pt-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenStats();
                }}
                className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised"
              >
                <span>{i18nService.t('coworkSessionViewStatsShortcut')}</span>
                <span aria-hidden="true" className="text-secondary">→</span>
              </button>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
};

export default SessionLiveTelemetryPill;
