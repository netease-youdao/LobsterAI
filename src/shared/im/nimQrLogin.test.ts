import { expect, test } from 'vitest';

import { NimQrLoginErrorCode, normalizeBindResult } from './nimQrLogin';

test('accepts string and numeric credential fields', () => {
  expect(normalizeBindResult({
    code: 200,
    data: { appkey: ' app-key ', accid: 12345, token: ' token-value ' },
  })).toEqual({ appKey: 'app-key', account: '12345', token: 'token-value' });
});

test('rejects object, array, boolean and blank credential fields', () => {
  for (const data of [
    { appkey: 'k', accid: 'a', token: { value: 't' } },
    { appkey: 'k', accid: ['a'], token: 't' },
    { appkey: true, accid: 'a', token: 't' },
    { appkey: 'k', accid: 'a', token: '   ' },
  ]) {
    expect(() => normalizeBindResult({ code: 200, data }))
      .toThrow(NimQrLoginErrorCode.InvalidPayload);
  }
});
