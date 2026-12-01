import { randomInt } from 'node:crypto';

import { RemoteFileReason } from '../../shared/remote/files';

const defaultRandom = (): number => randomInt(0, 1_000_000) / 1_000_000;

export const RemoteFileContextRequired = 'FILE_CONTEXT_REQUIRED';

export const RemoteFileRetryPhase = {
  Backoff: 'backoff', Cooldown: 'cooldown', Waiting: 'waiting_dependency', Isolated: 'isolated',
} as const;
export interface RemoteFileRetryState {
  phase: typeof RemoteFileRetryPhase[keyof typeof RemoteFileRetryPhase];
  failures: number;
  nextRetryAt: number;
  policyVersion?: string;
  serverRetryAt?: number;
}
/** Preserve transport evidence without storing URLs, tokens, request bodies or raw response data. */
export class RemoteFileRequestError extends Error {
  constructor(message: string, readonly httpStatus?: number, readonly retryAfter?: string | null, readonly serverReason?: string) {
    super(message); this.name = 'RemoteFileRequestError';
  }
}
const waits = [30_000, 60_000, 120_000, 300_000];
const dependencies = new Set<string>([
  RemoteFileReason.Type, RemoteFileReason.Size, RemoteFileReason.Policy, 'INPUT_TOTAL_TOO_LARGE',
  'ACCOUNT_FILE_COUNT_LIMIT', 'UNBOUND_FILE_QUOTA_EXCEEDED', 'ACCOUNT_FILE_QUOTA_EXCEEDED',
  'TASK_FILE_QUOTA_EXCEEDED', 'FILE_QUOTA_INCONSISTENT', 'PRIVATE_INPUT_STORAGE_UNAVAILABLE',
]);
export function fileRetryAllowed(state: RemoteFileRetryState | undefined, now: number, policyVersion: string): boolean {
  if (!state) return true;
  if ((state.serverRetryAt || 0) > now) return false;
  if (state.phase === RemoteFileRetryPhase.Isolated) return false;
  return state.nextRetryAt <= now || state.phase === RemoteFileRetryPhase.Waiting && state.policyVersion !== policyVersion;
}
export function nextFileRetry(previous: RemoteFileRetryState | undefined, error: unknown, now: number,
  policyVersion: string, random = defaultRandom): RemoteFileRetryState {
  const reason = error instanceof RemoteFileRequestError ? error.serverReason || error.message : error instanceof Error ? error.message : '';
  const failures = (previous?.failures || 0) + 1;
  const waiting = dependencies.has(reason);
  const transient = !(error instanceof RemoteFileRequestError) && reason === RemoteFileReason.Transfer || error instanceof RemoteFileRequestError
    && (error.httpStatus === undefined || error.httpStatus === 429 || error.httpStatus >= 500
      // Message and run publication can lag behind file capture on independent sync lanes.
      || error.httpStatus === 403 && error.serverReason === RemoteFileContextRequired);
  if (!waiting && !transient) return { phase: RemoteFileRetryPhase.Isolated, failures, nextRetryAt: 0, policyVersion };
  const phase: RemoteFileRetryState['phase'] = waiting ? RemoteFileRetryPhase.Waiting : failures >= 5 ? RemoteFileRetryPhase.Cooldown : RemoteFileRetryPhase.Backoff;
  let nextRetryAt = now + (phase === RemoteFileRetryPhase.Backoff
    ? waits[Math.min(failures - 1, waits.length - 1)] * (0.8 + random() * 0.4) : 900_000 + random() * 180_000);
  let serverRetryAt = previous?.serverRetryAt;
  if (error instanceof RemoteFileRequestError && error.retryAfter) {
    const text = error.retryAfter.trim();
    const deadline = /^\d+$/u.test(text) ? now + Number(text) * 1000 : Date.parse(text);
    if (Number.isSafeInteger(deadline) && deadline >= 0) serverRetryAt = Math.max(serverRetryAt || 0, deadline);
  }
  nextRetryAt = Math.max(nextRetryAt, serverRetryAt || 0);
  return { phase, failures, nextRetryAt: Math.ceil(nextRetryAt), policyVersion, ...(serverRetryAt !== undefined ? { serverRetryAt } : {}) };
}
