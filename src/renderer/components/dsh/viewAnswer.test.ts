import { expect, test } from 'vitest';

import { viewAnswer } from './viewAnswer';

const data = {
  kind: 'answer_to_pending_view', tool: 'show_view',
  views: [{ id: 'view-a', title: 'Review', view: { children: [{ id: 'choice', confirmLabel: 'Ship' }] } }],
  answers: [{ id: 'view-a', action: 'choice', values: { confirmed: true } }],
};
const text = JSON.stringify(data);
const t = (key: string) => key;

test('renders a plain text summary for the exact submitted card and action only', () => {
  expect(viewAnswer(text, 'view.view-a', t)).toBe('Review · Ship');
  expect(viewAnswer(text, 'desktop-id', t)).toBeUndefined();
  expect(viewAnswer(text, 'view.other', t)).toBeUndefined();
  expect(viewAnswer(text.replace('"action":"choice"', '"action":"unexpected"'), 'view.view-a', t)).toBeUndefined();
  expect(viewAnswer('{', 'view.view-a', t)).toBeUndefined();
});
