import { randomInt } from 'node:crypto';

import { RemoteFileReason } from '../../shared/remote/files';

const defaultRandom = (): number => randomInt(0, 1_000_000) / 1_000_000;

export const RemoteFileContextRequired = 'FILE_CONTEXT_REQUIRED';
export const RemoteFileWriterStale = 'FILE_WRITER_STALE';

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
  constructor(message: string, readonly httpStatus?: number, readonly retryAfter?: string | null, readonly serverReason?: string,
    readonly retryAfterMs?: number, readonly outcomeUnknown = false) {
    super(message); this.name = 'RemoteFileRequestError';
  }
}
export function fileRequestRejection(status: number, header: string | null, data: Record<string, unknown> | null, message?: string): RemoteFileRequestError {
  const reason = typeof data?.reason === 'string' && data.reason ? data.reason : undefined;
  const diagnostic = data?.syncDiagnostic as { retryAfterMs?: unknown } | undefined;
  const delays = [data?.retryAfterMs, diagnostic?.retryAfterMs]
    .filter((value): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER - Date.now());
  return new RemoteFileRequestError(message || reason || RemoteFileReason.Transfer, status, header, reason,
    delays.length ? Math.max(...delays) : undefined, data?.reasonDetail === 'WRITE_OUTCOME_UNKNOWN');
}
const waits = [30_000, 60_000, 120_000, 300_000];
const contextWaits = [1_500, 3_000, 5_000, 10_000];
const writerStaleWaits = [1_000, 2_000, 4_000, 8_000];
const dependencies = new Set<string>([
  RemoteFileReason.Type, RemoteFileReason.Size, RemoteFileReason.Policy, 'INPUT_TOTAL_TOO_LARGE',
  'ACCOUNT_FILE_COUNT_LIMIT', 'UNBOUND_FILE_QUOTA_EXCEEDED', 'ACCOUNT_FILE_QUOTA_EXCEEDED',
  'TASK_FILE_QUOTA_EXCEEDED', 'UPLOAD_DAILY_QUOTA_EXCEEDED', 'ARTIFACT_COUNT_LIMIT', 'FILE_QUOTA_INCONSISTENT', 'PRIVATE_INPUT_STORAGE_UNAVAILABLE',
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
  const response = error instanceof RemoteFileRequestError ? error : undefined;
  const outcomeUnknown = response?.outcomeUnknown === true;
  const waiting = dependencies.has(reason) || outcomeUnknown;
  const busy = response?.serverReason === RemoteFileReason.Transfer
    && [200, 409, 429, 503].includes(response.httpStatus ?? 0);
  const contextRequired = error instanceof RemoteFileRequestError
    && error.httpStatus === 403 && error.serverReason === RemoteFileContextRequired;
  const writerStale = reason === RemoteFileWriterStale
    && (!(error instanceof RemoteFileRequestError)
      || error.httpStatus === undefined
      || error.httpStatus === 403 && error.serverReason === RemoteFileWriterStale);
  const transient = busy || !(error instanceof RemoteFileRequestError) && reason === RemoteFileReason.Transfer
    || writerStale
    || contextRequired
    || error instanceof RemoteFileRequestError
      && (error.httpStatus === undefined || error.httpStatus === 429 || error.httpStatus >= 500);
  if (reason === 'FILE_CONTENT_INVALID' || response?.httpStatus === 401
    || response?.httpStatus === 403 && !contextRequired && !writerStale || !waiting && !transient) {
    return { phase: RemoteFileRetryPhase.Isolated, failures, nextRetryAt: 0, policyVersion };
  }
  const phase: RemoteFileRetryState['phase'] = waiting ? RemoteFileRetryPhase.Waiting : failures >= 5 ? RemoteFileRetryPhase.Cooldown : RemoteFileRetryPhase.Backoff;
  const schedule = contextRequired || busy ? contextWaits : writerStale ? writerStaleWaits : waits;
  let nextRetryAt = now + (phase === RemoteFileRetryPhase.Backoff
    ? schedule[Math.min(failures - 1, schedule.length - 1)] * (0.8 + random() * 0.4) : 900_000 + random() * 180_000);
  let serverRetryAt = previous?.serverRetryAt;
  if (error instanceof RemoteFileRequestError && error.retryAfter) {
    const text = error.retryAfter.trim();
    const deadline = /^\d+$/u.test(text) ? now + Number(text) * 1000 : Date.parse(text);
    if (Number.isSafeInteger(deadline) && deadline >= 0) serverRetryAt = Math.max(serverRetryAt || 0, deadline);
  }
  if (response?.retryAfterMs && response.retryAfterMs > 0 && Number.isSafeInteger(now + response.retryAfterMs)) {
    serverRetryAt = Math.max(serverRetryAt || 0, now + response.retryAfterMs);
  }
  // Changing a policy cannot settle an in-flight storage write. Probe the same upload after the full hold.
  if (outcomeUnknown) serverRetryAt = Math.max(serverRetryAt || 0, Math.ceil(nextRetryAt));
  nextRetryAt = Math.max(nextRetryAt, serverRetryAt || 0);
  return { phase, failures, nextRetryAt: Math.ceil(nextRetryAt), policyVersion, ...(serverRetryAt !== undefined ? { serverRetryAt } : {}) };
}
