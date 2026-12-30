import { expect, test } from 'vitest';

import { UsageFailureCode } from '../../../shared/analytics/usage';
import { ToolOutcome } from '../../../shared/cowork/toolOutcome';
import { dshToolResultMetadata } from './dshRemoteResultMetadata';

test('projects a Deep View display hint without retaining any plugin grant or URL', () => {
  const meta = { owner: 'deep-view', launchUrl: 'private', $editor: { token: 'secret' } };
  expect(dshToolResultMetadata({ meta })).toEqual({ isFinal: true, isError: false, viewOwner: 'deep-view' });
  expect(dshToolResultMetadata({ meta: { ...meta, owner: 'other' } })).toEqual({ isFinal: true, isError: false });
});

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

test.each([
  ['TOOL_OUTCOME_UNKNOWN', ToolOutcome.Interrupted],
  ['TOOL_NOT_STARTED', ToolOutcome.NotStarted],
  ['ABORTED', ToolOutcome.Cancelled],
  ['FS_ABORTED', ToolOutcome.Cancelled],
  ['ABORTED_BEFORE_DISPATCH', ToolOutcome.Cancelled],
])('keeps the durable outcome for %s without copying native error text', (code, toolOutcome) => {
  const meta = dshToolResultMetadata({ error: { code, message: 'sensitive' } });
  expect(meta).toMatchObject({ isFinal: true, isError: true, toolOutcome });
  expect(JSON.stringify(meta)).not.toContain('sensitive');
});
