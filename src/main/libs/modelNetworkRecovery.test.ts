import timers from 'node:timers/promises';
import { promisify } from 'node:util';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { ModelNetworkRecovery, ModelNetworkRecoveryTimeout } from './modelNetworkRecovery';

// Vitest's fake clock can leave node:timers/promises on wall time. Drive polls
// with the same clock as Date.now(), keeping native AbortSignal handling for cancellation.
function usePollingClock() {
  vi.useFakeTimers();
  vi.spyOn(timers, 'setTimeout').mockImplementation(promisify(setTimeout));
}

describe('model network recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  test('healthy requests do not wait for a network event', async () => {
    const sleep = vi.spyOn(timers, 'setTimeout');
    const network = new ModelNetworkRecovery(() => true);
    await network.waitUntilReady(new AbortController().signal);
    expect(sleep).not.toHaveBeenCalled();
  });

  test('holds a retry across wake, delayed offline detection and a second resume', async () => {
    usePollingClock();
    let online = true;
    const network = new ModelNetworkRecovery(() => online);
    const send = vi.fn();
    network.suspend();
    const request = network.waitUntilReady(new AbortController().signal).then(send);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    network.resume();
    await vi.advanceTimersByTimeAsync(2_000);
    network.resume();
    await vi.advanceTimersByTimeAsync(2_000);
    online = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(send).not.toHaveBeenCalled();
    online = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    await request;
    expect(send).toHaveBeenCalledOnce();
  });

  test('a suspended socket also defers retries if the OS resume event arrives late', async () => {
    usePollingClock();
    const network = new ModelNetworkRecovery(() => true);
    network.observeError('ERR_NETWORK_IO_SUSPENDED');
    const send = vi.fn();
    const request = network.waitUntilReady(new AbortController().signal).then(send);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    await request;
    expect(send).toHaveBeenCalledOnce();
  });

  test('cancellation aborts the pending native timer', async () => {
    const network = new ModelNetworkRecovery(() => false);
    const stopped = new AbortController();
    const cancelled = expect(network.waitUntilReady(stopped.signal)).rejects.toMatchObject({ name: 'AbortError' });
    stopped.abort();
    await cancelled;
  });

  test('persistent offline state has a deadline', async () => {
    usePollingClock();
    const network = new ModelNetworkRecovery(() => false);
    const offline = expect(network.waitUntilReady(new AbortController().signal)).rejects.toThrow(ModelNetworkRecoveryTimeout);
    await vi.advanceTimersByTimeAsync(15_000);
    await offline;
    expect(vi.getTimerCount()).toBe(0);
  });

  test('does not dispatch a stale request when the timer resumes past its deadline', async () => {
    usePollingClock();
    const network = new ModelNetworkRecovery(() => true);
    network.resume();
    const pending = expect(network.waitUntilReady(new AbortController().signal)).rejects.toThrow(ModelNetworkRecoveryTimeout);
    vi.setSystemTime(Date.now() + 30_000);
    await vi.advanceTimersByTimeAsync(250);
    await pending;
  });
});
