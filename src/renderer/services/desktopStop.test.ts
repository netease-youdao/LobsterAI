import { expect, test } from 'vitest';

import type { CoworkMessage } from '../types/cowork';
import { displayedStopTarget } from './desktopStop';

const message = (id: string, runId?: string): CoworkMessage => ({
  id, timestamp: 123, content: '', type: 'user', metadata: { remoteRunId: runId },
});

test('the displayed run is bounded by the latest optimistic prompt', () => {
  const old = message('old', 'old-run');
  expect(displayedStopTarget({ messages: [old] })).toEqual({ runId: 'old-run' });
  expect(displayedStopTarget({ messages: [old, message('next')] })).toEqual({ userMessageId: 'next' });
  expect(displayedStopTarget({ messages: [old, message('next', 'new-run')] })).toEqual({ runId: 'new-run' });
  expect(displayedStopTarget({ messages: [] })).toEqual({});
});
