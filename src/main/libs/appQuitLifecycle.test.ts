import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { closeStoreAfterWindows, watchAppCleanup } from './appQuitLifecycle';

afterEach(() => { vi.useRealTimers(); });

describe('app cleanup deadlines', () => {
  test('allows Windows to confirm a slow DSH exit and cancels the extended timer', () => {
    vi.useFakeTimers();
    const forceExit = vi.fn();
    const cancel = watchAppCleanup({ windows: true, pendingChildExitMs: () => 2_020, forceExit });
    vi.advanceTimersByTime(12_451);
    expect(forceExit).not.toHaveBeenCalled();
    cancel();
    vi.runAllTimers();
    expect(forceExit).not.toHaveBeenCalled();
  });

  test.each([
    [false, 2_000, 10_000],
    [true, 0, 10_000],
    [true, 2_000, 14_000],
    [true, 30_000, 17_000],
  ] as const)('limits cleanup on Windows=%s with %i ms pending to %i ms', (windows, pending, limit) => {
    vi.useFakeTimers();
    const forceExit = vi.fn();
    watchAppCleanup({ windows, pendingChildExitMs: () => pending, forceExit });
    vi.advanceTimersByTime(limit - 1);
    expect(forceExit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(forceExit).toHaveBeenCalledExactlyOnceWith(limit);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('application store lifetime', () => {
  test('late renderer IPC can finish reading and writing before the last window closes', () => {
    const db = new Database(':memory:');
    const onWillQuit = vi.fn<(close: () => void) => void>();
    closeStoreAfterWindows(true, onWillQuit, () => db.close());
    db.exec('CREATE TABLE kv (value INTEGER); INSERT INTO kv VALUES (7)');
    expect(db.prepare('SELECT value FROM kv').pluck().get()).toBe(7);
    expect(onWillQuit).toHaveBeenCalledOnce();
    onWillQuit.mock.calls[0][0]();
    expect(db.open).toBe(false);
  });

  test('a data restore can replace the database immediately after cleanup', () => {
    const db = new Database(':memory:');
    const onWillQuit = vi.fn();
    closeStoreAfterWindows(false, onWillQuit, () => db.close());
    expect(db.open).toBe(false);
    expect(onWillQuit).not.toHaveBeenCalled();
  });
});
