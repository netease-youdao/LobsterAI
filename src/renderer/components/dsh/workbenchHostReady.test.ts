import { afterEach, expect, test, vi } from 'vitest';

import { waitForPreviewHost } from './workbenchHostReady';

afterEach(() => {
  vi.useRealTimers();
});

test('a ready notification wakes the pending view immediately and checks the active Host', async () => {
  vi.useFakeTimers();
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((_wake: () => void) => unsubscribe);
  const ready = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const pending = waitForPreviewHost(ready, subscribe, new AbortController().signal, Date.now() + 2500);
  await vi.advanceTimersByTimeAsync(0);
  subscribe.mock.calls[0][0]();
  expect(await pending).toBe(true);
  expect(ready).toHaveBeenCalledTimes(2);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

test('navigating away cancels the wait even while the Host is answering', async () => {
  const owner = new AbortController();
  const unsubscribe = vi.fn();
  const pending = waitForPreviewHost(() => new Promise(() => {}), () => unsubscribe, owner.signal, Date.now() + 5000);
  owner.abort();
  expect(await pending).toBe(false);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

test('existing preload and missed notifications fall back to a bounded poll', async () => {
  vi.useFakeTimers();
  const signal = new AbortController().signal;
  const ready = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const pending = waitForPreviewHost(ready, undefined, signal, Date.now() + 900);
  await vi.advanceTimersByTimeAsync(400);
  expect(await pending).toBe(true);
  const expired = waitForPreviewHost(async () => false, undefined, signal, Date.now() + 300);
  await vi.advanceTimersByTimeAsync(300);
  expect(await expired).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('a stalled status IPC cannot leave the workbench waiting beyond its deadline', async () => {
  vi.useFakeTimers();
  const off = vi.fn();
  const pending = waitForPreviewHost(() => new Promise(() => {}), () => off, new AbortController().signal, Date.now() + 2500);
  await vi.advanceTimersByTimeAsync(2500);
  expect(off).toHaveBeenCalledOnce();
  expect(await pending).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test('a late status reply from the previous Host cannot mount the replacement', async () => {
  vi.useFakeTimers();
  let reply!: (value: boolean) => void;
  const oldStatus = new Promise<boolean>(resolve => { reply = resolve; });
  const subscribe = vi.fn((_wake: () => void) => vi.fn());
  const ready = vi.fn().mockReturnValueOnce(oldStatus).mockResolvedValue(false);
  const pending = waitForPreviewHost(ready, subscribe, new AbortController().signal, Date.now() + 500);
  subscribe.mock.calls[0][0]();
  reply(true);
  await vi.advanceTimersByTimeAsync(500);
  expect(await pending).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
