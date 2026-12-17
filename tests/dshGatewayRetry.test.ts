import { describe, expect, test } from 'vitest';

import { DEFAULT_LOBSTER_RETRY_POLICY } from '../dsh-bundles/lobsterai-host/plugins/empty-stop-guard.mjs';
import { createGatewayRetryPolicy } from '../dsh-bundles/lobsterai-host/plugins/gateway-retry.mjs';
import { getGatewayHttpCode, MODEL_SERVER_ERROR } from '../src/shared/cowork/modelGateway';

describe('managed model gateway retry policy', () => {
  const { defaultPolicy, forFailure } = createGatewayRetryPolicy((config: object) => ({ ...config }));

  test.each([
    [{ code: MODEL_SERVER_ERROR, status: 502, message: 'Bad gateway' }, '502'],
    [{ code: MODEL_SERVER_ERROR, status: '503', message: '502 from another hop' }, '503'],
    [{ code: MODEL_SERVER_ERROR, message: ' HTTP 504 Gateway Timeout' }, '504'],
    [{ code: MODEL_SERVER_ERROR, message: '502 <html>nginx</html>' }, '502'],
    [{ code: MODEL_SERVER_ERROR, status: 500, message: '502 nested' }, undefined],
    [{ code: MODEL_SERVER_ERROR, message: 'upstream reported 502' }, undefined],
    [{ code: MODEL_SERVER_ERROR, message: '5021 tokens' }, undefined],
    [{ code: MODEL_SERVER_ERROR, status: 429, message: 'retry later' }, undefined],
    [{ code: 'AUTH', status: 502, message: '502' }, undefined],
    [{ code: 'QUOTA_EXCEEDED', status: 503, message: 'quota' }, undefined],
    [{ code: 'INVALID_REQUEST', status: 504, message: 'bad request' }, undefined],
  ] as const)('matches desktop classification for %o', (failure, expected) => {
    const selected = forFailure(defaultPolicy, failure);
    expect(getGatewayHttpCode(failure.code, 'status' in failure ? failure.status : undefined, failure.message)).toBe(expected);
    if (expected) {
      expect(selected).toEqual({
        ...DEFAULT_LOBSTER_RETRY_POLICY,
        maxRetries: 5,
        backoff: { initialDelayMs: 1000, maxDelayMs: 16000, jitterRatio: 0.1 },
      });
    } else {
      expect(selected).toBeUndefined();
    }
  });

  test('does not change the default or override an explicit provider policy', () => {
    expect(defaultPolicy.maxRetries).toBe(3);
    const failure = { code: MODEL_SERVER_ERROR, status: 502 };
    expect(forFailure({ ...defaultPolicy }, failure)).toBeUndefined();
    expect(forFailure({ ...defaultPolicy, maxRetries: 1 }, failure)).toBeUndefined();
  });
});
