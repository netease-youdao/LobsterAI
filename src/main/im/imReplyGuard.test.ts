import { expect, test } from 'vitest';

import { isDeepSeekInhouse, stripInhouseThinking } from './imReplyGuard';

test.each([
  ['<think>private\n\nmore</think>answer', 'answer'],
  ['<THINKING>private<think>nested</think>more</THINKING>answer', 'answer'],
  ['private</think>answer', 'answer'],
  ['answer<think>private', 'answer'],
  ['<thinking>no public answer', ''],
  ['before<think>one</think> and <thinking>two</thinking>after', 'before and after'],
  ['<thinker>visible</thinker>', '<thinker>visible</thinker>'],
])('filters reasoning in %s', (input, expected) => {
  expect(stripInhouseThinking(input)).toBe(expected);
});

test.each([
  ['deepseek/deepseek-v4.1-flash-inhouse', true],
  ['lobsterai-server/deepseek-v4-flash-inhouse-YoudaoInner', true],
  ['ds-inhouse', true],
  ['deepseek-inhouse-chat', true],
  ['deepseek/deepseek-chat', false],
  ['deepseek/kimi-k2-inhouse', false],
  [undefined, false],
] as const)('recognizes DeepSeek in-house model %s', (model, expected) => {
  expect(isDeepSeekInhouse(model)).toBe(expected);
});
