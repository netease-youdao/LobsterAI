import { describe, expect, test } from 'vitest';

import type { LowCreditPurchaseOffer } from '../../store/slices/authSlice';
import {
  dismissLowCreditComposerFloat,
  formatLowCreditComposerFloatRemaining,
  getLowCreditComposerFloatCandidate,
  getLowCreditComposerFloatStorageKey,
  getLowCreditComposerFloatWindowKey,
  LOW_CREDIT_COMPOSER_FLOAT_MAX_DISMISSED_KEYS,
  normalizeLowCreditComposerFloatDismissedKeys,
} from './lowCreditComposerFloatState';

const NOW = 1_800_000_000_000;

const makeOffer = (overrides: Partial<LowCreditPurchaseOffer> = {}): LowCreditPurchaseOffer => ({
  status: 'active',
  offerToken: 'token-1',
  offerType: 'first_purchase',
  campaignCode: 'low_credit_purchase_2026_09',
  discountRate: 0.5,
  productDiscountRates: { subscription: 0.5, boost_pack: 0.8 },
  hasEverPaidPersonalOrder: false,
  eligibleProducts: ['subscription', 'boost_pack'],
  defaultTab: 'subscription',
  creditsRemaining: 90,
  thresholdCredits: 100,
  triggerStage: 'low_balance',
  windowCount: 1,
  serverTimeEpochMs: NOW,
  startsAtEpochMs: NOW,
  expiresAtEpochMs: null,
  receivedAtEpochMs: NOW,
  ...overrides,
});

describe('getLowCreditComposerFloatCandidate', () => {
  test('shows a first-purchase offer while the balance is at or below the threshold', () => {
    const candidate = getLowCreditComposerFloatCandidate(makeOffer(), [], NOW);

    expect(candidate).toMatchObject({
      key: 'offer:low_credit_purchase_2026_09:token-1:1',
      variant: 'first_purchase',
      creditsRemaining: 90,
      subscriptionRate: 0.5,
      boostRate: 0.8,
      portalTab: 'subscription',
    });
  });

  test('accepts a balance exactly on the threshold and clamps a negative one', () => {
    expect(getLowCreditComposerFloatCandidate(makeOffer({ creditsRemaining: 100 }), [], NOW)).not.toBeNull();
    expect(getLowCreditComposerFloatCandidate(makeOffer({ creditsRemaining: -5 }), [], NOW))
      .toMatchObject({ creditsRemaining: 0 });
  });

  test('stays hidden above the threshold, without a threshold, or without a balance', () => {
    expect(getLowCreditComposerFloatCandidate(makeOffer({ creditsRemaining: 101 }), [], NOW)).toBeNull();
    expect(getLowCreditComposerFloatCandidate(makeOffer({ thresholdCredits: null }), [], NOW)).toBeNull();
    expect(getLowCreditComposerFloatCandidate(makeOffer({ creditsRemaining: null }), [], NOW)).toBeNull();
    expect(getLowCreditComposerFloatCandidate(null, [], NOW)).toBeNull();
  });

  test('stays hidden without an active offer', () => {
    expect(getLowCreditComposerFloatCandidate(makeOffer({ status: 'expired' }), [], NOW)).toBeNull();
    expect(getLowCreditComposerFloatCandidate(makeOffer({ status: 'redeemed' }), [], NOW)).toBeNull();
    expect(getLowCreditComposerFloatCandidate(makeOffer({ offerToken: null }), [], NOW)).toBeNull();
  });

  test('stays hidden once a limited offer has run out', () => {
    const offer = makeOffer({
      offerType: 'returning_purchase',
      discountRate: 0.9,
      productDiscountRates: { subscription: 0.9, boost_pack: 0.9 },
      hasEverPaidPersonalOrder: true,
      thresholdCredits: 500,
      expiresAtEpochMs: NOW + 30 * 60 * 1000,
    });

    expect(getLowCreditComposerFloatCandidate(offer, [], NOW)).toMatchObject({
      variant: 'limited_discount',
      subscriptionRate: 0.9,
    });
    expect(getLowCreditComposerFloatCandidate(offer, [], NOW + 30 * 60 * 1000 + 1)).toBeNull();
  });

  test('stays hidden when nothing is discounted', () => {
    expect(getLowCreditComposerFloatCandidate(makeOffer({ eligibleProducts: [] }), [], NOW)).toBeNull();
    expect(getLowCreditComposerFloatCandidate(
      makeOffer({ productDiscountRates: {}, discountRate: null }),
      [],
      NOW,
    )).toBeNull();
  });

  test('sends a boost-only offer straight to the top-up tab', () => {
    const candidate = getLowCreditComposerFloatCandidate(makeOffer({
      eligibleProducts: ['boost_pack'],
      productDiscountRates: { boost_pack: 0.8 },
      defaultTab: 'boost_pack',
    }), [], NOW);

    expect(candidate).toMatchObject({ subscriptionRate: null, boostRate: 0.8, portalTab: 'boost' });
  });

  test('respects a dismissal for the same window only', () => {
    const offer = makeOffer();
    const key = getLowCreditComposerFloatWindowKey(offer);

    expect(getLowCreditComposerFloatCandidate(offer, [key], NOW)).toBeNull();
    expect(getLowCreditComposerFloatCandidate(makeOffer({ windowCount: 2 }), [key], NOW)).not.toBeNull();
  });
});

describe('dismissed keys', () => {
  test('normalizes anything read from storage into a bounded list of unique keys', () => {
    expect(normalizeLowCreditComposerFloatDismissedKeys(null)).toEqual([]);
    expect(normalizeLowCreditComposerFloatDismissedKeys('offer:a')).toEqual([]);
    expect(normalizeLowCreditComposerFloatDismissedKeys(['a', 1, null, 'a', '', 'b'])).toEqual(['a', 'b']);

    const many = Array.from({ length: 30 }, (_, index) => `offer:${index}`);
    const normalized = normalizeLowCreditComposerFloatDismissedKeys(many);
    expect(normalized).toHaveLength(LOW_CREDIT_COMPOSER_FLOAT_MAX_DISMISSED_KEYS);
    expect(normalized[normalized.length - 1]).toBe('offer:29');
  });

  test('dismissing records the window without dropping earlier ones', () => {
    const candidate = getLowCreditComposerFloatCandidate(makeOffer(), [], NOW)!;

    expect(dismissLowCreditComposerFloat(['offer:old'], candidate))
      .toEqual(['offer:old', 'offer:low_credit_purchase_2026_09:token-1:1']);
    expect(dismissLowCreditComposerFloat([], candidate)).toEqual([candidate.key]);
  });

  test('stores dismissals per account', () => {
    expect(getLowCreditComposerFloatStorageKey('personal:1')).toBe('low_credit_composer_float.v1.personal:1');
    expect(getLowCreditComposerFloatStorageKey('personal:2')).not.toBe(getLowCreditComposerFloatStorageKey('personal:1'));
  });
});

describe('formatLowCreditComposerFloatRemaining', () => {
  test('formats the remaining time as mm:ss', () => {
    expect(formatLowCreditComposerFloatRemaining(0)).toBe('00:00');
    expect(formatLowCreditComposerFloatRemaining(-500)).toBe('00:00');
    expect(formatLowCreditComposerFloatRemaining(1)).toBe('00:01');
    expect(formatLowCreditComposerFloatRemaining(59_400)).toBe('01:00');
    expect(formatLowCreditComposerFloatRemaining(29 * 60 * 1000 + 59_000)).toBe('29:59');
  });
});
