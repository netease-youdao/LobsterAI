import { ClockIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import type { PromptAnalyticsSurface } from '../../../shared/analytics/constants';
import { getPortalPricingUrl } from '../../services/endpoints';
import { i18nService } from '../../services/i18n';
import { type LogEventAction, LogReporterAction } from '../../services/logReporter';
import { reportLowCreditPurchaseEvent } from '../../services/lowCreditPurchaseAnalytics';
import { formatPurchaseOfferDiscount, getPurchaseOfferRemainingMs } from '../../services/lowCreditPurchaseOffer';
import { useLowCreditOfferExposure } from '../useLowCreditOfferExposure';
import {
  formatLowCreditComposerFloatRemaining,
  type LowCreditComposerFloatCandidate,
} from './lowCreditComposerFloatState';

interface LowCreditComposerFloatPillProps {
  candidate: LowCreditComposerFloatCandidate;
  surface: PromptAnalyticsSurface;
  onDismiss: () => void;
}

const formatCredits = (value: number): string => (
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)
);

/**
 * The single line the user actually sees: what is left, what the discount is,
 * one button that uses it, and a way out. Everything else (when to show, where
 * to anchor) belongs to `LowCreditComposerFloat`.
 */
const LowCreditComposerFloatPill: React.FC<LowCreditComposerFloatPillProps> = ({
  candidate,
  surface,
  onDismiss,
}) => {
  const { offer } = candidate;
  const expiresAtEpochMs = offer.expiresAtEpochMs ?? null;
  const [now, setNow] = useState(() => Date.now());

  // Only a limited offer needs a clock; it ticks once a second, not every 100ms.
  useEffect(() => {
    setNow(Date.now());
    if (!expiresAtEpochMs) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [candidate.key, expiresAtEpochMs]);

  const report = (action: LogEventAction, offerTokenAttached?: boolean): void => {
    reportLowCreditPurchaseEvent(action, {
      offer,
      variant: candidate.variant,
      creditsRemaining: candidate.creditsRemaining,
      boostDiscountRate: candidate.boostRate,
      subscriptionDiscountRate: candidate.subscriptionRate,
      offerTokenAttached,
      portalTab: candidate.portalTab,
      subscriptionButtonVisible: candidate.subscriptionRate !== null,
      surface,
    });
  };

  const { elementRef, ensureExposure } = useLowCreditOfferExposure(candidate.key, () => {
    report(LogReporterAction.LowCreditComposerFloatExposure);
  });

  const isFirstPurchase = candidate.variant === 'first_purchase';
  const remaining = expiresAtEpochMs === null ? null : getPurchaseOfferRemainingMs(offer, now);
  const countdown = remaining === null ? null : formatLowCreditComposerFloatRemaining(remaining);
  const actionLabel = !isFirstPurchase
    ? i18nService.t('lowCreditFloatBuy')
    : candidate.subscriptionRate !== null
      ? i18nService.t('lowCreditFloatUpgrade')
        .replace('{discount}', formatPurchaseOfferDiscount(candidate.subscriptionRate))
      : i18nService.t('lowCreditOfferDiscountRecharge')
        .replace('{discount}', formatPurchaseOfferDiscount(candidate.boostRate ?? 1));

  const handlePurchase = async () => {
    ensureExposure();
    report(LogReporterAction.LowCreditComposerFloatPurchaseClick, true);
    try {
      const result = await window.electron?.shell?.openExternal(getPortalPricingUrl(undefined, {
        offerToken: offer.offerToken ?? undefined,
        tab: candidate.portalTab,
      }));
      if (!result?.success) console.warn('[LowCreditComposerFloat] Unable to open pricing page');
    } catch {
      console.warn('[LowCreditComposerFloat] Unable to open pricing page');
    }
  };

  return (
    <div
      ref={elementRef}
      className="pointer-events-auto flex h-8 max-w-full animate-fade-in items-center gap-2 rounded-full border border-border bg-background/95 pl-1.5 pr-1 text-xs shadow-[0_2px_10px_rgba(15,23,42,0.12)] backdrop-blur-sm dark:shadow-[0_2px_14px_rgba(0,0,0,0.36)]"
    >
      <span className="shrink-0 rounded-full bg-gradient-to-r from-[#ff782c] to-[#ff2e79] px-2 py-0.5 text-[11px] font-medium leading-4 text-white">
        {isFirstPurchase
          ? i18nService.t('lowCreditOfferFirstBadge')
          : i18nService.t('lowCreditOfferLimitedDiscount').replace(
            '{discount}',
            formatPurchaseOfferDiscount(candidate.boostRate ?? candidate.subscriptionRate ?? 1),
          )}
      </span>
      <span className="min-w-0 truncate tabular-nums text-secondary">
        {i18nService.t('lowCreditOfferBalance').replace('{credits}', formatCredits(candidate.creditsRemaining))}
      </span>
      {countdown !== null && (
        <span
          className="inline-flex shrink-0 items-center gap-1 font-medium tabular-nums text-[#ff563f]"
          role="timer"
          aria-live="off"
          aria-label={i18nService.t('lowCreditOfferCountdown').replace('{time}', countdown)}
        >
          <ClockIcon className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          {countdown}
        </span>
      )}
      <button
        type="button"
        onClick={() => void handlePurchase()}
        className="h-6 shrink-0 rounded-full bg-action px-3 font-medium text-action-foreground transition-colors hover:bg-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {actionLabel}
      </button>
      <button
        type="button"
        onClick={() => {
          ensureExposure();
          report(LogReporterAction.LowCreditComposerFloatCloseClick);
          onDismiss();
        }}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        aria-label={i18nService.t('lowCreditOfferClose')}
      >
        <XMarkIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

export default LowCreditComposerFloatPill;
