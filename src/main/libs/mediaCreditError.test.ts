import { afterEach, expect, test } from 'vitest';

import { MediaErrorCode } from '../../shared/media/constants';
import { getLanguage, setLanguage } from '../i18n';
import { mediaCreditErrorMessage } from './mediaCreditError';

const originalLanguage = getLanguage();
const code = MediaErrorCode.InsufficientCredits;

afterEach(() => setLanguage(originalLanguage));

test('shows the estimate, spendable credits and shortfall from the rejected submission', () => {
  setLanguage('zh');
  const message = mediaCreditErrorMessage({
    code,
    data: { requiredCredits: 2993.76, availableCredits: 2880.2, shortfallCredits: 113.56 },
  });
  expect(message).toContain('预计需要 2,993.76 积分，当前剩余 2,880.20 积分，还差 113.56 积分');
  expect(message).toContain('本次生成未扣费');
  expect(message).not.toMatch(/额度|重置/);
});

test('preserves zero balances and small credit shortfalls', () => {
  setLanguage('en');
  const message = mediaCreditErrorMessage({
    code,
    data: { requiredCredits: 0.000001, availableCredits: 0, shortfallCredits: 0.000001 },
  });
  expect(message).toContain('You have 0.00 credits and need 0.000001 more');
});

test('older or incomplete replies never suggest a reset or invent a balance', () => {
  setLanguage('zh');
  for (const data of [null, { requiredCredits: 12 }, { requiredCredits: 12, availableCredits: 12, shortfallCredits: 0 }]) {
    const message = mediaCreditErrorMessage({ code, data });
    expect(message).toContain('积分不足');
    expect(message).not.toMatch(/\d|额度|重置/);
  }
  expect(mediaCreditErrorMessage({ code: 41606 })).toBeUndefined();
});
