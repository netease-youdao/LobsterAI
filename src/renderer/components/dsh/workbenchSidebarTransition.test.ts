import { afterEach, expect, test, vi } from 'vitest';

import { watchWorkbenchSidebarTransition } from './workbenchSidebarTransition';

afterEach(() => { vi.useRealTimers(); });

function fixture() {
  vi.useFakeTimers();
  const sidebar = new EventTarget();
  let painted!: () => void;
  const paint = new Promise<void>(resolve => { painted = resolve; });
  const change = vi.fn((moving: boolean) => moving ? paint : Promise.resolve());
  const stop = watchWorkbenchSidebarTransition(sidebar as HTMLElement, change);
  const emit = (event: string, propertyName = 'width') =>
    sidebar.dispatchEvent(Object.assign(new Event(event), { propertyName }));
  return { emit, change, painted, stop };
}

test('waits for both the sidebar width animation and the preview still', async () => {
  const { emit, change, painted, stop } = fixture();
  emit('transitionrun', 'opacity');
  expect(change).not.toHaveBeenCalled();
  emit('transitionrun');
  emit('transitionend');
  expect(change.mock.calls).toEqual([[true]]);
  painted();
  await vi.advanceTimersByTimeAsync(0);
  expect(change.mock.calls).toEqual([[true], [false]]);
  expect(vi.getTimerCount()).toBe(0);
  stop();
});

test('a reversal reuses the frame and only the last transition resumes layout', async () => {
  const { emit, change, painted, stop } = fixture();
  emit('transitionrun');
  emit('transitioncancel');
  emit('transitionrun');
  painted();
  await vi.advanceTimersByTimeAsync(300);
  expect(change.mock.calls).toEqual([[true]]);
  emit('transitionend');
  await vi.advanceTimersByTimeAsync(0);
  expect(change.mock.calls).toEqual([[true], [false]]);
  stop();
});

test('a missing capture falls back once and a stale capture cannot resize the next session', async () => {
  const { emit, change, painted, stop } = fixture();
  emit('transitionrun');
  emit('transitionend');
  await vi.advanceTimersByTimeAsync(300);
  expect(change.mock.calls).toEqual([[true], [false]]);
  emit('transitionrun');
  emit('transitionend');
  stop();
  painted();
  await vi.advanceTimersByTimeAsync(300);
  expect(change.mock.calls).toEqual([[true], [false], [true]]);
  expect(vi.getTimerCount()).toBe(0);
});
