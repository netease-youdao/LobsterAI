import { EventEmitter } from 'node:events';

import type { BrowserWindow } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';

import { AppWindowStoreKey } from './windowState';
import { createWindowStatePersistManager } from './windowStatePersist';

vi.mock('electron', () => ({ screen: {} }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fixture() {
  vi.useFakeTimers();
  const bounds = { x: 100, y: 50, width: 1080, height: 720 };
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: vi.fn() },
    isMaximized: vi.fn(() => false),
    isFullScreen: () => false,
    isFocused: () => true,
    getBounds: () => bounds,
    getNormalBounds: () => bounds,
  });
  const set = vi.fn();
  const manager = createWindowStatePersistManager({
    getMainWindow: () => window as unknown as BrowserWindow,
    getStore: () => ({ get: (): undefined => undefined, set }),
  });
  manager.bindWindowEvents(bounds, false);
  return { manager, set, window, bounds };
}

test.each(['resize', 'maximize', 'enter-full-screen'])('flushes pending %s before teardown and ignores late close events', event => {
  const { manager, set, window, bounds } = fixture();
  window.isMaximized.mockReturnValue(event === 'maximize');
  window.emit(event);
  manager.flushAndStop();
  expect(set).toHaveBeenCalledWith(AppWindowStoreKey.State, { ...bounds, isMaximized: event === 'maximize' });
  manager.cleanup();
  manager.persist();
  window.emit('move');
  window.emit('unmaximize');
  manager.flushAndStop();
  expect(vi.getTimerCount()).toBe(0);
  vi.runAllTimers();
  expect(set).toHaveBeenCalledOnce();
});

test('ordinary close to tray still allows future window updates', () => {
  const { manager, set, window } = fixture();
  window.emit('move');
  manager.cleanup();
  manager.persist();
  window.emit('resize');
  vi.advanceTimersByTime(500);
  expect(set).toHaveBeenCalledTimes(2);
});

test('a failed final save neither blocks shutdown nor retries against a closed store', () => {
  const { manager, set } = fixture();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  set.mockImplementation(() => { throw new Error('write failed'); });
  manager.flushAndStop();
  manager.persist();
  expect(set).toHaveBeenCalledOnce();
});
