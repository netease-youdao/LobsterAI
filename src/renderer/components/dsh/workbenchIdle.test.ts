import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { HOME_IDLE_MS, watchIdlePreview } from './workbenchIdle';

const setup = () => {
  const events = new EventTarget();
  const api = { releaseIdlePreview: vi.fn(async () => true), warmPreview: vi.fn(async () => true) };
  const set = vi.fn();
  const stop = watchIdlePreview(api, () => true, set);
  vi.stubGlobal('document', events);
  return { api, set, stop, events };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout, clearTimeout });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('leaving Home before the deadline or during release cancels any speculative restart', async () => {
  const first = setup();
  await vi.advanceTimersByTimeAsync(HOME_IDLE_MS - 1);
  first.stop();
  await vi.advanceTimersByTimeAsync(2);
  expect(first.api.releaseIdlePreview).not.toHaveBeenCalled();
  const second = setup();
  let finish!: (released: boolean) => void;
  const reply = new Promise<boolean>(resolve => { finish = resolve; });
  second.api.releaseIdlePreview.mockReturnValueOnce(reply);
  await vi.advanceTimersByTimeAsync(HOME_IDLE_MS);
  second.stop();
  finish(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(second.set).not.toHaveBeenCalled();
});

test('retained pages stay warm, released pages rewarm once on task intent and can idle again', async () => {
  const first = setup();
  first.api.releaseIdlePreview.mockResolvedValueOnce(false);
  await vi.advanceTimersByTimeAsync(HOME_IDLE_MS);
  expect(first.set).not.toHaveBeenCalled();
  first.stop();
  const second = setup();
  vi.stubGlobal('Element', EventTarget);
  const closest = vi.fn(() => false);
  Object.assign(second.events, { closest });
  await vi.advanceTimersByTimeAsync(HOME_IDLE_MS);
  expect(second.set).toHaveBeenLastCalledWith(false);
  second.events.dispatchEvent(new Event('pointerover'));
  expect(second.api.warmPreview).not.toHaveBeenCalled();
  closest.mockReturnValue(true);
  second.events.dispatchEvent(new Event('focusin'));
  second.events.dispatchEvent(new Event('pointerover'));
  await vi.advanceTimersByTimeAsync(0);
  expect(second.api.warmPreview).toHaveBeenCalledOnce();
  expect(second.set).toHaveBeenLastCalledWith(true);
  await vi.advanceTimersByTimeAsync(HOME_IDLE_MS);
  expect(second.api.releaseIdlePreview).toHaveBeenCalledTimes(2);
  second.stop();
  second.events.dispatchEvent(new Event('pointerover'));
  expect(second.api.warmPreview).toHaveBeenCalledOnce();
});
