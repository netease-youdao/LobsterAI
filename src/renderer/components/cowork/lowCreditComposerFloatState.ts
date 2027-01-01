import { RendererPreferencePrefix } from '../../../shared/store/constants';
import { type LowCreditOfferVariant, LowCreditOfferVariant as LowCreditOfferVariantValue } from '../../services/lowCreditPurchaseAnalytics';
import { getPurchaseOfferDiscountRate, isPurchaseOfferActive } from '../../services/lowCreditPurchaseOffer';
import type { LowCreditPurchaseOffer } from '../../store/slices/authSlice';

/** Dismissed windows kept per account; older ones can no longer match a live offer. */
export const LOW_CREDIT_COMPOSER_FLOAT_MAX_DISMISSED_KEYS = 20;

export interface LowCreditComposerFloatCandidate {
  key: string;
  offer: LowCreditPurchaseOffer;
  variant: Exclude<LowCreditOfferVariant, typeof LowCreditOfferVariantValue.NoDiscount>;
  creditsRemaining: number;
  subscriptionRate: number | null;
  boostRate: number | null;
  portalTab: 'subscription' | 'boost';
}

export const getLowCreditComposerFloatStorageKey = (ownerAccountKey: string): string => (
  RendererPreferencePrefix.LowCredit + ownerAccountKey
);

/**
 * One key per offer window, so dismissing the first window never hides the
 * second one the server opens after it expires.
 */
export const getLowCreditComposerFloatWindowKey = (offer: LowCreditPurchaseOffer): string => (
  `offer:${offer.campaignCode ?? ''}:${offer.offerToken ?? ''}:${offer.windowCount ?? 1}`
);

export const normalizeLowCreditComposerFloatDismissedKeys = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const keys = value.filter((key): key is string => typeof key === 'string' && key.length > 0);
  return Array.from(new Set(keys)).slice(-LOW_CREDIT_COMPOSER_FLOAT_MAX_DISMISSED_KEYS);
};

const readBalance = (offer: LowCreditPurchaseOffer): number | null => (
  typeof offer.creditsRemaining === 'number' && Number.isFinite(offer.creditsRemaining)
    ? Math.max(0, offer.creditsRemaining)
    : null
);

/**
 * The float only carries a real discount: an active offer, a balance at or
 * below the server threshold, and at least one discounted product. Low balances
 * without an offer stay the job of the sidebar card and the exhausted banner.
 */
export const getLowCreditComposerFloatCandidate = (
  offer: LowCreditPurchaseOffer | null | undefined,
  dismissedKeys: readonly string[],
  now = Date.now(),
): LowCreditComposerFloatCandidate | null => {
  if (!offer || !isPurchaseOfferActive(offer, now)) return null;
  const creditsRemaining = readBalance(offer);
  if (creditsRemaining === null) return null;
  if (typeof offer.thresholdCredits !== 'number' || creditsRemaining > offer.thresholdCredits) return null;
  const subscriptionRate = getPurchaseOfferDiscountRate(offer, 'subscription');
  const boostRate = getPurchaseOfferDiscountRate(offer, 'boost_pack');
  if (subscriptionRate === null && boostRate === null) return null;
  const key = getLowCreditComposerFloatWindowKey(offer);
  if (dismissedKeys.includes(key)) return null;
  return {
    key,
    offer,
    variant: offer.offerType === 'first_purchase'
      ? LowCreditOfferVariantValue.FirstPurchase
      : LowCreditOfferVariantValue.LimitedDiscount,
    creditsRemaining,
    subscriptionRate,
    boostRate,
    // Subscribing is the primary action whenever it is discounted. Without it
    // the offer is boost-only (the account already subscribes), so the only
    // tab that can honour the discount is the top-up one.
    portalTab: subscriptionRate !== null ? 'subscription' : 'boost',
  };
};

/**
 * `mm:ss` countdown for the float. Seconds are enough here: the pill is a quiet
 * reminder, not the ticking clock the sidebar card shows.
 */
export const formatLowCreditComposerFloatRemaining = (remainingMs: number): string => {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

export const dismissLowCreditComposerFloat = (
  dismissedKeys: readonly string[],
  candidate: LowCreditComposerFloatCandidate,
): string[] => normalizeLowCreditComposerFloatDismissedKeys([...dismissedKeys, candidate.key]);
