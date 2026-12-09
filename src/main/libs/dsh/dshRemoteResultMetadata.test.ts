import { expect, test } from 'vitest';

import { UsageFailureCode } from '../../../shared/analytics/usage';
import { dshToolResultMetadata } from './dshRemoteResultMetadata';

test('retains only known native edit codes for analytics and transcript replay', () => {
  const codes = [
    ['FS_EDIT_NOT_FOUND', UsageFailureCode.EditNoMatch],
    ['FS_AMBIGUOUS_EDIT', UsageFailureCode.EditAmbiguousMatch],
    ['FS_STALE_VERSION', UsageFailureCode.FileChanged],
    ['FS_NOT_OBSERVED', UsageFailureCode.FileNotRead],
    ['INVALID_ARGS', UsageFailureCode.ToolArguments],
  ];
  for (const [code, expected] of codes) {
    const result = dshToolResultMetadata({ message: { isError: true }, error: { code, message: 'private file' } });
    expect(result).toEqual({ isFinal: true, isError: true, toolFailureCode: expected });
  }
  expect(dshToolResultMetadata({ isError: true, error: { code: 'untrusted /path' } })).toEqual({ isFinal: true, isError: true });
  expect(dshToolResultMetadata({ message: { isError: false } })).toEqual({ isFinal: true, isError: false });
});
