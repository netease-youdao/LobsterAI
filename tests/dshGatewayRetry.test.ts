import { describe, expect, test } from 'vitest';

import { getGatewayHttpCode, MODEL_SERVER_ERROR } from '../src/shared/cowork/modelGateway';

describe('managed model gateway status', () => {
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
    expect(getGatewayHttpCode(failure.code, 'status' in failure ? failure.status : undefined, failure.message)).toBe(expected);
  });
});
