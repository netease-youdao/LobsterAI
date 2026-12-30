import { createRequire } from 'node:module';

import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { Lane, Outcome, reconcile } = require('../scripts/dsh-workbench/ledger.cjs');

const plan = {
  lane: Lane.Plan, account: 'A', model: 'plan-model', trace: 'first', session: 'task',
  options: 'high', user: 'question', outcome: Outcome.Completed,
};
const custom = { lane: Lane.Custom, model: 'custom-model', effort: 'low', outcome: Outcome.Completed };
const expected = [
  plan, plan, { ...plan, trace: 'retry', outcome: Outcome.Rejected },
  { ...plan, trace: 'stop', outcome: Outcome.Cancelled }, custom,
];
const entries = expected.map((row, index) => ({
  ...row, validAuth: true, request: String(index), span: 'span-' + index,
  turn: 'trace' in row ? row.trace : undefined, credits: index < 2 ? 2 : 0,
}));

test('a multi-call plan turn shares its trace while keeping independent spans and receipts', () => {
  expect(reconcile(expected, entries, 4)).toEqual({ requests: 5, charged: 2, credits: 4 });
  expect(() => reconcile(expected, entries.slice(1), 4)).toThrow();
  expect(() => reconcile(expected, [...entries, entries[1]], 6)).toThrow();
  expect(() => reconcile(expected, entries, 6)).toThrow();
  expect(() => reconcile([], [], 0)).toThrow();
});

test.each([
  [0, { validAuth: false }],
  [0, { session: 'other' }],
  [0, { user: 'other' }],
  [0, { model: 'other' }],
  [0, { account: 'B' }],
  [0, { turn: 'other' }],
  [0, { trace: 'other' }],
  [0, { options: 'off' }],
  [1, { request: entries[0].request }],
  [1, { span: entries[0].span }],
  [2, { credits: 2 }],
  [3, { credits: 2 }],
  [4, { credits: 2 }],
  [4, { session: 'task' }],
  [4, { effort: 'high' }],
  [4, { lane: Lane.Plan }],
] as const)('detects inconsistent ledger entry %i %o', (index, patch) => {
  const changed = entries.map((row, i) => i === index ? { ...row, ...patch } : row);
  expect(() => reconcile(expected, changed, 4)).toThrow();
});
