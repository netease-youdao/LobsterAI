import { describe, expect, test } from 'vitest';

import {
  createDailyCheckInCelebrationPayload,
  DAILY_CHECK_IN_CELEBRATION_EVENT,
  type DailyCheckInCelebrationPayload,
  dispatchDailyCheckInCelebration,
  getRewardValidityDays,
} from './dailyCheckInCelebrationState';

describe('dailyCheckInCelebrationState', () => {
  test('computes validity days cleanly and guards invalid or reversed dates', () => {
    expect(
      getRewardValidityDays('2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z'),
    ).toBe(7);
    expect(
      getRewardValidityDays('2026-12-01T00:00:00Z', '2026-12-01T06:00:00Z'),
    ).toBe(1);
    expect(
      getRewardValidityDays('2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'),
    ).toBeNull();
    expect(
      getRewardValidityDays('2026-12-08T00:00:00Z', '2026-12-01T00:00:00Z'),
    ).toBeNull();
    expect(getRewardValidityDays('invalid', '2026-12-08T00:00:00Z')).toBeNull();
  });

  test('creates unique celebration payloads preserving credits and validity', () => {
    const first = createDailyCheckInCelebrationPayload({
      credits: 100,
      validityDays: 7,
    });
    const second = createDailyCheckInCelebrationPayload({
      credits: 100,
      validityDays: null,
    });

    expect(first.id).toBeTruthy();
    expect(second.id).toBeTruthy();
    expect(first.id).not.toBe(second.id);
    expect(first.credits).toBe(100);
    expect(first.validityDays).toBe(7);
    expect(second.validityDays).toBeNull();
  });

  test('dispatches a typed celebration event to the given target', () => {
    const target = new EventTarget();
    let received: DailyCheckInCelebrationPayload | null = null;
    target.addEventListener(DAILY_CHECK_IN_CELEBRATION_EVENT, (event) => {
      received = (event as CustomEvent<DailyCheckInCelebrationPayload>).detail;
    });

    const dispatched = dispatchDailyCheckInCelebration(
      { credits: 50, validityDays: 30 },
      target,
    );

    expect(received).toEqual(dispatched);
    expect(dispatched.credits).toBe(50);
    expect(dispatched.validityDays).toBe(30);
  });
});
