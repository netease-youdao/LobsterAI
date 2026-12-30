import { describe, expect, it } from 'vitest';

import { RemoteFileReason } from '../../shared/remote/files';
import { fileRequestRejection, fileRetryAllowed, nextFileRetry, RemoteFileContextRequired, RemoteFileRequestError, RemoteFileRetryPhase, RemoteFileWriterStale } from './remoteFileRetry';

describe('persistent resource retry policy', () => {
  it('backs off for an explicit missing server context without relaxing other permission failures', () => {
    const state = nextFileRetry(undefined, new RemoteFileRequestError(RemoteFileContextRequired, 403, '60', RemoteFileContextRequired), 1000, '1', () => 0);
    expect(state.phase).toBe(RemoteFileRetryPhase.Backoff);
    expect(state.nextRetryAt).toBe(61000);
    expect(fileRetryAllowed(state, 60999, '1')).toBe(false);
    expect(fileRetryAllowed(state, 61000, '1')).toBe(true);
    for (const error of [new Error(RemoteFileContextRequired), new RemoteFileRequestError(RemoteFileContextRequired, 403),
      new RemoteFileRequestError('denied', 403, null, 'FILE_ACCESS_DENIED')]) {
      expect(nextFileRetry(undefined, error, 0, '1').phase).toBe(RemoteFileRetryPhase.Isolated);
    }
  });
  it('backs off without allowing jitter to shorten cooldown or Retry-After', () => {
    let now = 1_000, state;
    for (let attempt = 1; attempt <= 5; attempt++) {
      state = nextFileRetry(state, new RemoteFileRequestError('offline'), now, '1', () => 0);
      expect(state.failures).toBe(attempt);
      expect(state.nextRetryAt - now).toBe([24_000, 48_000, 96_000, 240_000, 900_000][attempt - 1]);
      now = state.nextRetryAt;
    }
    expect(state!.phase).toBe(RemoteFileRetryPhase.Cooldown);
    const restored = JSON.parse(JSON.stringify(state));
    expect(fileRetryAllowed(restored, now - 1, '2')).toBe(false);
    const throttled = nextFileRetry(undefined, new RemoteFileRequestError('rate limit', 429, '3600'), 0, '1', () => 0);
    expect(throttled.nextRetryAt).toBe(3_600_000);
    expect(nextFileRetry(throttled, new RemoteFileRequestError('offline', 503, 'invalid'), 1, '1').nextRetryAt).toBe(3_600_000);
  });
  it('does not turn invalid content, identity or an unknown local failure into unlimited retries', () => {
    for (const error of [new SyntaxError('broken JSON'), new Error(RemoteFileReason.Source),
      new RemoteFileRequestError('forbidden', 403), new RemoteFileRequestError(RemoteFileReason.Transfer, 403)]) {
      const state = nextFileRetry(undefined, error, 0, '1');
      expect(state.phase).toBe(RemoteFileRetryPhase.Isolated);
      expect(fileRetryAllowed(state, Number.MAX_SAFE_INTEGER, '2')).toBe(false);
    }
  });
  it('waits for dependency changes and preserves an unbounded server delay', () => {
    const waiting = nextFileRetry(undefined, new Error(RemoteFileReason.Type), 0, '1', () => 0);
    expect(waiting.phase).toBe(RemoteFileRetryPhase.Waiting);
    const waitingWithServerDelay = nextFileRetry(undefined,
      new RemoteFileRequestError(RemoteFileReason.Policy, 409, '3600'), 0, '1', () => 0);
    expect(fileRetryAllowed(waitingWithServerDelay, 10, '2')).toBe(false);
    expect(fileRetryAllowed(waiting, 10, '1')).toBe(false);
    expect(fileRetryAllowed(waiting, 10, '2')).toBe(true);
    const delayed = nextFileRetry(undefined, new RemoteFileRequestError('offline', 503, '8640000'), 0, '1', () => 0);
    expect(delayed.nextRetryAt).toBe(8_640_000_000);
    expect(nextFileRetry(undefined, new RemoteFileRequestError('offline', 503, 'invalid'), 0, '1').phase).toBe(RemoteFileRetryPhase.Backoff);
    expect(nextFileRetry(undefined, new Error(RemoteFileReason.Transfer), 0, '1').phase).toBe(RemoteFileRetryPhase.Backoff);
  });
  it('uses short backoff ladders for FILE_CONTEXT_REQUIRED and FILE_WRITER_STALE while keeping Retry-After precedence', () => {
    let now = 1_000, contextState;
    for (let attempt = 1; attempt <= 4; attempt++) {
      contextState = nextFileRetry(contextState, new RemoteFileRequestError(RemoteFileContextRequired, 403, null, RemoteFileContextRequired), now, '1', () => 0);
      expect(contextState.phase).toBe(RemoteFileRetryPhase.Backoff);
      expect(contextState.nextRetryAt - now).toBe([1_200, 2_400, 4_000, 8_000][attempt - 1]);
      now = contextState.nextRetryAt;
    }
    const withRetryAfter = nextFileRetry(undefined, new RemoteFileRequestError(RemoteFileContextRequired, 403, '20', RemoteFileContextRequired), 1_000, '1', () => 0);
    expect(withRetryAfter.nextRetryAt).toBe(21_000);

    let staleNow = 2_000, staleState;
    for (let attempt = 1; attempt <= 4; attempt++) {
      staleState = nextFileRetry(staleState, new RemoteFileRequestError(RemoteFileWriterStale, 403, null, RemoteFileWriterStale), staleNow, '1', () => 0);
      expect(staleState.phase).toBe(RemoteFileRetryPhase.Backoff);
      expect(staleState.nextRetryAt - staleNow).toBe([800, 1_600, 3_200, 6_400][attempt - 1]);
      staleNow = staleState.nextRetryAt;
    }
    expect(nextFileRetry(undefined, new Error(RemoteFileWriterStale), 5_000, '1', () => 0).nextRetryAt).toBe(5_800);
    expect(nextFileRetry(undefined, new RemoteFileRequestError(RemoteFileWriterStale, 404, null, RemoteFileWriterStale), 5_000, '1').phase).toBe(RemoteFileRetryPhase.Isolated);
  });
});

describe('file delivery rejection evidence', () => {
  it('only retries an explicit busy response and takes the latest retry deadline', () => {
    const data = { reason: RemoteFileReason.Transfer, retryAfterMs: 6500, syncDiagnostic: { retryAfterMs: 8000 } };
    const busy = fileRequestRejection(409, '7', data);
    const state = nextFileRetry(undefined, busy, 1000, '1', () => 0);
    expect(state).toMatchObject({ phase: 'backoff', nextRetryAt: 9000, serverRetryAt: 9000 });
    expect(nextFileRetry(state, fileRequestRejection(429, '11', data), 2000, '1').nextRetryAt).toBe(13000);
    for (const denied of [fileRequestRejection(409, null, null), fileRequestRejection(403, null, data),
      fileRequestRejection(503, null, { reason: 'FILE_CONTENT_INVALID' })]) {
      expect(nextFileRetry(undefined, denied, 1000, '1').phase).toBe('isolated');
    }
  });
  it('does not bypass an uncertain write by changing the file policy', () => {
    const error = fileRequestRejection(503, null, { reason: 'PRIVATE_INPUT_STORAGE_UNAVAILABLE',
      reasonDetail: 'WRITE_OUTCOME_UNKNOWN', retryAfterMs: 'invalid' });
    const held = nextFileRetry(undefined, error, 0, '1', () => 0);
    expect(held).toMatchObject({ phase: 'waiting_dependency', nextRetryAt: 900000 });
    expect(fileRetryAllowed(held, 899999, '2')).toBe(false);
    expect(fileRetryAllowed(held, 900000, '2')).toBe(true);
  });
});
