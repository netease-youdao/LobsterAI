import { describe, expect, test } from 'vitest';

import { DshChildEvent, readDshJournalMessage } from './dshSubagentHistory';

describe('readDshJournalMessage', () => {
  test('removes DSH relay attribution from a delegated task prompt', () => {
    const message = readDshJournalMessage('child', {
      type: DshChildEvent.User,
      seq: 1,
      time: 100,
      data: {
        source: { kind: DshChildEvent.Relay, form: 'relay' },
        content: [{ type: 'text', text: 'Agent lead sent a message: ' }, { type: 'text', text: 'Create the deck.' }],
      },
    });

    expect(message).toMatchObject({ type: 'user', content: 'Create the deck.' });
  });

  test('keeps ordinary user text unchanged', () => {
    const message = readDshJournalMessage('child', {
      type: DshChildEvent.User,
      seq: 2,
      time: 100,
      data: {
        source: { kind: 'user' },
        content: 'Agent lead sent a message: this is user text.',
      },
    });

    expect(message?.content).toBe('Agent lead sent a message: this is user text.');
  });
});
