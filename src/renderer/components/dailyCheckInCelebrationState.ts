export const DAILY_CHECK_IN_CELEBRATION_EVENT = 'lobster:daily-check-in-celebration';

export const CELEBRATION_VISIBLE_DURATION_MS = 2600;
export const CELEBRATION_EXIT_DURATION_MS = 260;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

export interface DailyCheckInCelebrationInput {
  credits: number;
  validityDays: number | null;
}

export interface DailyCheckInCelebrationPayload extends DailyCheckInCelebrationInput {
  id: string;
}

let fallbackCelebrationCounter = 0;

function createCelebrationId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  fallbackCelebrationCounter += 1;
  return `daily-check-in-celebration-${Date.now()}-${fallbackCelebrationCounter}`;
}

export function getRewardValidityDays(
  claimedAt: string,
  expiresAt: string,
): number | null {
  const claimedAtMs = Date.parse(claimedAt);
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(claimedAtMs)
      || !Number.isFinite(expiresAtMs)
      || expiresAtMs <= claimedAtMs) {
    return null;
  }
  return Math.max(1, Math.round(
    (expiresAtMs - claimedAtMs) / MILLISECONDS_PER_DAY,
  ));
}

export function createDailyCheckInCelebrationPayload(
  input: DailyCheckInCelebrationInput,
): DailyCheckInCelebrationPayload {
  return {
    id: createCelebrationId(),
    credits: input.credits,
    validityDays: input.validityDays,
  };
}

export function dispatchDailyCheckInCelebration(
  input: DailyCheckInCelebrationInput,
  target: EventTarget | undefined = typeof window !== 'undefined' ? window : undefined,
): DailyCheckInCelebrationPayload {
  const payload = createDailyCheckInCelebrationPayload(input);
  target?.dispatchEvent(
    new CustomEvent<DailyCheckInCelebrationPayload>(
      DAILY_CHECK_IN_CELEBRATION_EVENT,
      { detail: payload },
    ),
  );
  return payload;
}
