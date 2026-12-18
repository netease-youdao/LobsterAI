import { EventEmitter } from 'node:events';

import { afterEach, expect, test, vi } from 'vitest';

import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { ImReplyFeedbackPhase, type ImReplyFeedbackRequest } from '../../shared/im/replyFeedback';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import { beginImReply } from './imReplyProgress';

afterEach(() => vi.useRealTimers());

test('streams only public assistant text for this turn and finalizes the same card', async () => {
  vi.useFakeTimers();
  const runtime = new EventEmitter();
  const state = { messageId: 'card', cardId: 'entity', reactionId: 'reaction' };
  const feedback = vi.fn(async (_request: ImReplyFeedbackRequest) => state);
  const progress = beginImReply(runtime as CoworkRuntime, 'session', {
    platform: RetainedImPlatform.Feishu, chatId: 'chat', instanceId: 'bot', replyContext: { replyToMessageId: 'source' },
  }, feedback);
  runtime.emit('message', 'other', { id: 'elsewhere', type: 'assistant', content: 'other' });
  runtime.emit('message', 'session', { id: 'thinking', type: 'assistant', content: 'private', metadata: { isThinking: true } });
  runtime.emit('messageUpdate', 'session', 'thinking', 'more private');
  runtime.emit('message', 'session', { id: 'answer', type: 'assistant', content: 'hello' });
  runtime.emit('messageUpdate', 'session', 'answer', 'hello world<think>private');
  await vi.advanceTimersByTimeAsync(101);
  expect(feedback).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...state, phase: ImReplyFeedbackPhase.Update, text: 'hello world' }));
  await expect(progress.finish('final')).resolves.toBe(true);
  expect(feedback).toHaveBeenLastCalledWith(expect.objectContaining({ ...state, phase: ImReplyFeedbackPhase.Finish, text: 'final' }));
  expect(runtime.listenerCount('messageUpdate')).toBe(0);
  expect(runtime.listenerCount('message')).toBe(0);
});

test('a static reply cleans up typing after a fast turn and leaves final text delivery to the caller', async () => {
  const runtime = new EventEmitter();
  const feedback = vi.fn(async (_request: ImReplyFeedbackRequest) => ({ reactionId: 'reaction' }));
  const progress = beginImReply(runtime as CoworkRuntime, 'session', {
    platform: RetainedImPlatform.Feishu, chatId: 'chat', instanceId: 'bot', replyContext: { replyToMessageId: 'source' },
  }, feedback);
  await expect(progress.finish('final')).resolves.toBe(false);
  expect(feedback).toHaveBeenCalledTimes(2);
  expect(feedback).toHaveBeenLastCalledWith(expect.objectContaining({ reactionId: 'reaction', phase: ImReplyFeedbackPhase.Finish }));
});

test('collapses queued edits behind a slow platform and resends full content after a lost ack', async () => {
  vi.useFakeTimers();
  const runtime = new EventEmitter();
  let rejectFirst!: (error: Error) => void;
  const state = { messageId: 'card' };
  const feedback = vi.fn(async (request: ImReplyFeedbackRequest) => {
    if (request.phase === ImReplyFeedbackPhase.Update && request.sequence === 1) {
      await new Promise<never>((_, reject) => { rejectFirst = reject; });
    }
    return state;
  });
  const progress = beginImReply(runtime as CoworkRuntime, 'one', {
    platform: RetainedImPlatform.Popo, chatId: 'room', instanceId: 'bot', replyContext: {},
  }, feedback);
  runtime.emit('message', 'one', { id: 'a', type: 'assistant', content: 'first' });
  await vi.advanceTimersByTimeAsync(800);
  for (const text of ['second', 'third', 'latest']) {
    runtime.emit('messageUpdate', 'one', 'a', text);
    await vi.advanceTimersByTimeAsync(800);
  }
  rejectFirst(new Error('ack lost'));
  await progress.finish('final');
  const requests = feedback.mock.calls.map(([request]) => request);
  expect(requests.map(request => request.text).slice(1)).toEqual(['first', 'latest', 'final']);
  expect(requests[2].previousText).toBeUndefined();
  expect(requests[3].previousText).toBe('latest');
});

test('starts QQ with the first public model text and leaves a fast turn to static delivery', async () => {
  vi.useFakeTimers();
  const runtime = new EventEmitter();
  const state = { messageId: 'qq' };
  const route = { platform: RetainedImPlatform.QQ, chatId: 'peer', instanceId: 'bot', replyContext: {} };
  const feedback = vi.fn(async (_request: ImReplyFeedbackRequest) => state);
  const fast = beginImReply(runtime as CoworkRuntime, 'quick', route, feedback);
  await expect(fast.finish('final')).resolves.toBe(false);
  const progress = beginImReply(runtime as CoworkRuntime, 'one', route, feedback);
  expect(feedback).not.toHaveBeenCalled();
  runtime.emit('message', 'one', { id: 'a', type: 'assistant', content: 'first words' });
  await vi.advanceTimersByTimeAsync(800);
  await progress.finish('first words in the final reply');
  expect(feedback.mock.calls.map(([r]) => [r.phase, r.text, r.previousText])).toEqual([
    [ImReplyFeedbackPhase.Start, 'first words', undefined],
    [ImReplyFeedbackPhase.Finish, 'first words in the final reply', 'first words'],
  ]);
});

test.each([RetainedImPlatform.Feishu, RetainedImPlatform.DingTalk, RetainedImPlatform.WeCom])('%s keeps a Windows image path out of the streaming card', async platform => {
  vi.useFakeTimers();
  const runtime = new EventEmitter();
  const feedback = vi.fn(async (_request: ImReplyFeedbackRequest) => ({ messageId: 'card' }));
  const progress = beginImReply(runtime as CoworkRuntime, 'one', { platform, chatId: 'room', instanceId: 'bot', replyContext: {} }, feedback);
  runtime.emit('message', 'one', { type: 'assistant', id: 'image', content: String.raw`截图在这里：![截图](C:\Users\me\Desktop\desktop-shot.png)` });
  await vi.advanceTimersByTimeAsync(2000);
  await progress.finish('图片已发送');
  expect(feedback.mock.calls.map(([r]) => r.phase)).toEqual([ImReplyFeedbackPhase.Start, ImReplyFeedbackPhase.Finish]);
});
