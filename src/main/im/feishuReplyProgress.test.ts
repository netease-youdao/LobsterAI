import { EventEmitter } from 'node:events';

import { afterEach, expect, test, vi } from 'vitest';

import { FeishuFeedbackPhase, type FeishuFeedbackRequest } from '../../shared/im/feishuReplyFeedback';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { beginFeishuReply } from './feishuReplyProgress';

afterEach(() => vi.useRealTimers());

test('streams only public assistant text for this turn and finalizes the same card', async () => {
  vi.useFakeTimers();
  const runtime = new EventEmitter();
  const state = { cardMessageId: 'card', reactionId: 'reaction' };
  const feedback = vi.fn(async (_request: FeishuFeedbackRequest) => state);
  const progress = beginFeishuReply(runtime as CoworkRuntime, 'session', {
    chatId: 'chat', instanceId: 'bot', replyContext: { replyToMessageId: 'source' },
  }, feedback);
  runtime.emit('message', 'other', { id: 'elsewhere', type: 'assistant', content: 'other' });
  runtime.emit('message', 'session', { id: 'thinking', type: 'assistant', content: 'private', metadata: { isThinking: true } });
  runtime.emit('messageUpdate', 'session', 'thinking', 'more private');
  runtime.emit('message', 'session', { id: 'answer', type: 'assistant', content: 'hello' });
  runtime.emit('messageUpdate', 'session', 'answer', 'hello world<think>private');
  await vi.advanceTimersByTimeAsync(1000);
  expect(feedback).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...state, phase: FeishuFeedbackPhase.Update, text: 'hello world' }));
  await expect(progress.finish('final')).resolves.toBe(true);
  expect(feedback).toHaveBeenLastCalledWith(expect.objectContaining({ ...state, phase: FeishuFeedbackPhase.Finish, text: 'final' }));
  expect(runtime.listenerCount('messageUpdate')).toBe(0);
  expect(runtime.listenerCount('message')).toBe(0);
});

test('a static reply cleans up typing after a fast turn and leaves final text delivery to the caller', async () => {
  const runtime = new EventEmitter();
  const feedback = vi.fn(async (_request: FeishuFeedbackRequest) => ({ reactionId: 'reaction' }));
  const progress = beginFeishuReply(runtime as CoworkRuntime, 'session', {
    chatId: 'chat', instanceId: 'bot', replyContext: { replyToMessageId: 'source' },
  }, feedback);
  await expect(progress.finish('final')).resolves.toBe(false);
  expect(feedback).toHaveBeenCalledTimes(2);
  expect(feedback).toHaveBeenLastCalledWith(expect.objectContaining({ reactionId: 'reaction', phase: FeishuFeedbackPhase.Finish }));
});
