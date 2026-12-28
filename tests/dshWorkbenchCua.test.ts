import { createRequire } from 'node:module';

import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { countLabOutcome } = require('../scripts/dsh-workbench/cua.cjs');

const denied = { type: 'function_call_output', call_id: 'prior', output: 'APP_ACCESS_DENIED' };
const prompt = { role: 'user', content: 'SESSION_LOCKED' };
const call = { messages: [denied, prompt] };

test('CountLab diagnostics only classify a new result from the attempted turn', () => {
  expect(countLabOutcome([], undefined)).toBe('not-sent');
  expect(countLabOutcome([call], 0)).toBe('awaiting-result');
  expect(countLabOutcome([call, call], 0)).toBe('unmatched-result');
  const reply = { type: 'function_call_output', call_id: 'active', output: 'STALE_SNAPSHOT' };
  const next = { messages: [...call.messages, reply, prompt] };
  expect(countLabOutcome([call, call, next], 1)).toBe('STALE_SNAPSHOT');
});

test('CountLab diagnostics report only known labels, never tool text or identifiers', () => {
  const outcome = (text: string) => countLabOutcome([call, {
    messages: [{ role: 'tool', tool_call_id: 'private-call', content: [{ type: 'text', text }] }],
  }], 0);
  expect(outcome('SESSION_LOCKED private details')).toBe('SESSION_LOCKED');
  expect(outcome('Counter button missing')).toBe('missing-button');
  expect(outcome('Counter dispatch failed')).toBe('dispatch-failed');
  expect(outcome('PRIVATE_MESSAGE: local notes')).toBe('tool-returned');
});
