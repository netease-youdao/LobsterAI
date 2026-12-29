import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { PromptAnalyticsSurface } from '../../../shared/analytics/constants';
import { i18nService } from '../../services/i18n';
import type { LowCreditPurchaseOffer } from '../../store/slices/authSlice';
import LowCreditComposerFloatPill from './LowCreditComposerFloatPill';
import { getLowCreditComposerFloatCandidate } from './lowCreditComposerFloatState';

// The exposure hook measures the pill with a layout effect, which React skips on the server.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useLayoutEffect: react.useEffect,
    default: { ...react, useLayoutEffect: react.useEffect },
  };
});

const NOW = Date.now();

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

const returningOffer = (): LowCreditPurchaseOffer => makeOffer({
  offerType: 'returning_purchase',
  hasEverPaidPersonalOrder: true,
  discountRate: 0.9,
  productDiscountRates: { subscription: 0.9, boost_pack: 0.9 },
  thresholdCredits: 500,
  creditsRemaining: 320,
  expiresAtEpochMs: NOW + 29 * 60 * 1000 + 41_000,
});

const renderPill = (offer: LowCreditPurchaseOffer, language: 'zh' | 'en'): string => {
  i18nService.setLanguage(language, { persist: false });
  const candidate = getLowCreditComposerFloatCandidate(offer, [], NOW);
  expect(candidate).not.toBeNull();
  return renderToStaticMarkup(React.createElement(LowCreditComposerFloatPill, {
    candidate: candidate!,
    surface: PromptAnalyticsSurface.Conversation,
    onDismiss: vi.fn(),
  }));
};

describe('LowCreditComposerFloatPill', () => {
  test('names the first-purchase discount and offers the upgrade in one line', () => {
    const html = renderPill(makeOffer(), 'zh');

    expect(html).toContain('首充福利');
    expect(html).toContain('剩余额度 90 积分');
    expect(html).toContain('5折升级套餐');
    expect(html).toContain('aria-label="关闭付费引导"');
    // A first-purchase offer never expires, so it must not show a countdown.
    expect(html).not.toContain('role="timer"');
  });

  test('reads the same in English', () => {
    const html = renderPill(makeOffer(), 'en');

    expect(html).toContain('First purchase');
    expect(html).toContain('90 credits remaining');
    expect(html).toContain('Upgrade at 50% price');
  });

  test('counts a limited offer down and sends it to the purchase action', () => {
    const html = renderPill(returningOffer(), 'zh');

    expect(html).toContain('限时9折');
    expect(html).toContain('剩余额度 320 积分');
    expect(html).toContain('立即购买');
    expect(html).toContain('role="timer"');
    expect(html).toContain('29:41');
    expect(html).toContain('aria-label="限时福利 29:41"');
  });

  test('offers the top-up when only boost credits are discounted', () => {
    const html = renderPill(makeOffer({
      eligibleProducts: ['boost_pack'],
      productDiscountRates: { boost_pack: 0.8 },
      defaultTab: 'boost_pack',
    }), 'zh');

    expect(html).toContain('8折充值积分');
    expect(html).not.toContain('升级套餐');
  });

  test('resolves every label from the dictionary in both languages', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const offer of [makeOffer(), returningOffer()]) {
        renderPill(offer, 'zh');
        renderPill(offer, 'en');
      }
      expect(warn.mock.calls.filter(([message]) => String(message).includes('Translation missing'))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
