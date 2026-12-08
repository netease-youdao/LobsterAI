import { expect, test } from 'vitest';

import { reviewNumericChanges } from './slidesNumericReview';

const snapshot = (texts: string[]) => new Map(texts.map((text, index) => [String(index), { slide: index + 1, id: '1', text }]));

test('reports old numbers across slides, keeps signs and units, and accepts individual reviewed locations', () => {
  const before = snapshot(['累计 7,500；环比 +20%', '环比 +20%', '7,500', '另一业务 7500', '渠道占比 20%']);
  const edited = snapshot(['累计 7,300；环比 +7%', '环比 +20%', '7,500', '另一业务 7500', '渠道占比 20%']);
  expect(() => reviewNumericChanges(before, edited, [])).toThrow(/2\/1\/\+20%.*\n.*3\/1\/7500.*\n.*4\/1\/7500/);
  const completed = snapshot(['累计 7,300；环比 +7%', '环比 +7%', '7,300', '另一业务 7500', '渠道占比 20%']);
  expect(() => reviewNumericChanges(before, completed, [])).toThrow('4/1/7500');
  expect(() => reviewNumericChanges(before, completed, ['4/1/7500'])).not.toThrow();
});

test('detects a replaced number even when unrelated text in the same shape retains its old value', () => {
  const before = snapshot(['华东120单，预算120万元', '华东120单']);
  const after = snapshot(['华东135单，预算120万元', '华东120单']);
  expect(() => reviewNumericChanges(before, after, ['1/1/120'])).toThrow('"key":"2/1/120"');
});
