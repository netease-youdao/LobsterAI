import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  createDevelopmentMainWindowLoadRecovery,
  createPackagedMainWindowLoadRecovery,
  MainWindowLoadErrorCode,
} from './mainWindowLoadRecovery';

const RETRY_DELAY_MS = 3_000;
const SLOW_LOAD_WARNING_MS = 30_000;

function createHarness() {
  let targetAvailable = true;
  const isWaitingForResponse = vi.fn(() => false);
  const loadDevelopmentUrl = vi.fn(() => Promise.resolve());
  const loadErrorPage = vi.fn(() => Promise.resolve());
  const logger = {
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  };
  const recovery = createDevelopmentMainWindowLoadRecovery({
    isTargetAvailable: () => targetAvailable,
    isWaitingForResponse,
    loadDevelopmentUrl,
    loadErrorPage,
    logger,
    retryDelayMs: RETRY_DELAY_MS,
    slowLoadWarningMs: SLOW_LOAD_WARNING_MS,
  });

  return {
    isWaitingForResponse,
    loadDevelopmentUrl,
    loadErrorPage,
    logger,
    recovery,
    removeTarget: () => {
      targetAvailable = false;
    },
  };
}

function failMainFrame(
  recovery: ReturnType<typeof createDevelopmentMainWindowLoadRecovery>,
  errorCode = -102,
) {
  recovery.handleDidFailLoad({
    errorCode,
    errorDescription: 'ERR_CONNECTION_REFUSED',
    isMainFrame: true,
    validatedUrl: 'http://localhost:5175/',
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('development main-window load recovery', () => {
  test('warns about a slow active load without reloading it', () => {
    const harness = createHarness();

    harness.recovery.start();
    vi.advanceTimersByTime(SLOW_LOAD_WARNING_MS);

    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(1);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      `[Main] development window is still loading after ${SLOW_LOAD_WARNING_MS}ms; allowing one more interval for a cold start`,
    );
  });

  test('retries an unanswered first request once, then allows the full cold-start interval', () => {
    const harness = createHarness();
    harness.isWaitingForResponse.mockReturnValue(true);
    harness.recovery.start();

    vi.advanceTimersByTime(SLOW_LOAD_WARNING_MS);
    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(2);
    failMainFrame(harness.recovery, MainWindowLoadErrorCode.Aborted);

    vi.advanceTimersByTime(SLOW_LOAD_WARNING_MS);
    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(SLOW_LOAD_WARNING_MS + RETRY_DELAY_MS);
    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(3);

    harness.recovery.handleDidFinishLoad();
    vi.runAllTimers();
    expect(harness.loadErrorPage).not.toHaveBeenCalled();
  });

  test('ignores an aborted main-frame navigation', () => {
    const harness = createHarness();

    harness.recovery.start();
    failMainFrame(harness.recovery, MainWindowLoadErrorCode.Aborted);
    vi.advanceTimersByTime(RETRY_DELAY_MS);

    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(1);
    expect(harness.loadErrorPage).not.toHaveBeenCalled();
    expect(harness.logger.error).not.toHaveBeenCalled();
  });

  test('recovers a stalled navigation even if Chromium aborted the first request', () => {
    const h = createHarness();
    h.recovery.start();
    failMainFrame(h.recovery, MainWindowLoadErrorCode.Aborted);
    vi.advanceTimersByTime(SLOW_LOAD_WARNING_MS * 2 + RETRY_DELAY_MS);
    expect(h.loadDevelopmentUrl).toHaveBeenCalledTimes(2);
    h.recovery.handleDidFinishLoad();
    vi.advanceTimersByTime(SLOW_LOAD_WARNING_MS * 3);
    expect(h.loadErrorPage).not.toHaveBeenCalled();
  });

  test('schedules only one retry for duplicate failure signals', () => {
    const harness = createHarness();

    harness.recovery.start();
    failMainFrame(harness.recovery);
    failMainFrame(harness.recovery);
    vi.advanceTimersByTime(RETRY_DELAY_MS);

    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(2);
  });

  test('deduplicates a rejected load promise and its did-fail-load event', async () => {
    const harness = createHarness();
    const connectionError = Object.assign(new Error('ERR_CONNECTION_REFUSED'), {
      code: 'ERR_CONNECTION_REFUSED',
      errno: -102,
    });
    harness.loadDevelopmentUrl.mockRejectedValueOnce(connectionError);

    harness.recovery.start();
    await Promise.resolve();
    failMainFrame(harness.recovery);
    vi.advanceTimersByTime(RETRY_DELAY_MS);

    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(2);
    expect(harness.logger.error).toHaveBeenCalledTimes(1);
  });

  test('shows the fallback page once after the bounded attempts fail', () => {
    const harness = createHarness();

    harness.recovery.start();
    failMainFrame(harness.recovery);
    vi.advanceTimersByTime(RETRY_DELAY_MS);
    failMainFrame(harness.recovery);
    vi.advanceTimersByTime(RETRY_DELAY_MS);
    failMainFrame(harness.recovery);
    failMainFrame(harness.recovery);

    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(3);
    expect(harness.loadErrorPage).toHaveBeenCalledTimes(1);
  });

  test('cancels pending recovery after a successful load', () => {
    const harness = createHarness();

    harness.recovery.start();
    failMainFrame(harness.recovery);
    harness.recovery.handleDidFinishLoad();
    vi.advanceTimersByTime(RETRY_DELAY_MS + SLOW_LOAD_WARNING_MS);

    expect(harness.loadDevelopmentUrl).toHaveBeenCalledTimes(1);
    expect(harness.logger.warn).toHaveBeenCalledTimes(1);
  });

  test('stops the slow-load diagnostic after the first paint', () => {
    const harness = createHarness();

    harness.recovery.start();
    harness.recovery.handleFirstPaint();
    vi.advanceTimersByTime(SLOW_LOAD_WARNING_MS);

    expect(harness.logger.warn).not.toHaveBeenCalled();
  });

  test('does not run stale timers after disposal or target destruction', () => {
    const disposedHarness = createHarness();
    disposedHarness.recovery.start();
    failMainFrame(disposedHarness.recovery);
    disposedHarness.recovery.dispose();

    const destroyedHarness = createHarness();
    destroyedHarness.recovery.start();
    failMainFrame(destroyedHarness.recovery);
    destroyedHarness.removeTarget();

    vi.advanceTimersByTime(RETRY_DELAY_MS + SLOW_LOAD_WARNING_MS);

    expect(disposedHarness.loadDevelopmentUrl).toHaveBeenCalledTimes(1);
    expect(destroyedHarness.loadDevelopmentUrl).toHaveBeenCalledTimes(1);
  });
});

describe('packaged main window recovery', () => {
  function packaged(reloadDelayMs?: () => number) {
    let pausedMs = 0;
    const reload = vi.fn();
    const logger = { warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const isTargetAvailable = vi.fn(() => true);
    const isLoadingMainFrame = vi.fn(() => true);
    const recovery = createPackagedMainWindowLoadRecovery({
      reload, isLoadingMainFrame, isTargetAvailable, logger, reloadDelayMs,
      now: () => Date.now() + pausedMs,
    });
    recovery.start();
    return { recovery, reload, logger, isTargetAvailable, isLoadingMainFrame, stall: () => { pausedMs += 30_058; } };
  }

  test('excludes a 30s main-loop stall and rechecks the queued finish before reload', () => {
    const f = packaged();
    vi.advanceTimersByTime(29_500);
    f.stall();
    vi.advanceTimersByTime(500);
    expect(f.reload).not.toHaveBeenCalled();
    expect(f.logger.warn).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(500);
    f.recovery.finished();
    vi.advanceTimersByTime(300_000);
    expect(f.reload).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('uses real navigation progress, including during confirmation', () => {
    const f = packaged();
    vi.advanceTimersByTime(30_000);
    f.recovery.progress();
    vi.advanceTimersByTime(30_000);
    f.stall();
    vi.advanceTimersByTime(500);
    expect(f.reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_500);
    expect(f.reload).toHaveBeenCalledOnce();
    f.recovery.dispose();
  });

  test('deduplicates explicit failures and cancels on superseding navigation or disposal', () => {
    const f = packaged();
    f.recovery.failed();
    f.recovery.failed();
    vi.advanceTimersByTime(2_999);
    f.recovery.start();
    vi.advanceTimersByTime(3_000);
    expect(f.reload).not.toHaveBeenCalled();
    f.recovery.failed();
    vi.advanceTimersByTime(3_000);
    expect(f.reload).toHaveBeenCalledOnce();
    f.recovery.failed();
    f.recovery.dispose();
    vi.advanceTimersByTime(100_000);
    expect(f.reload).toHaveBeenCalledOnce();
  });

  test('ignores finish and first paint of a Chromium error page, respecting the shared reload interval', () => {
    let next = 0;
    const f = packaged(() => next - Date.now());
    f.reload.mockImplementation(() => { next = Date.now() + 5000; });
    for (let i = 1; i <= 4; i++) {
      f.recovery.failed();
      f.recovery.progress('dom-ready');
      expect(f.recovery.finished()).toBe(false);
      expect(f.recovery.finished()).toBe(false);
      vi.advanceTimersByTime(i === 1 ? 2999 : 4999);
      expect(f.reload).toHaveBeenCalledTimes(i - 1);
      vi.advanceTimersByTime(1);
      expect(f.reload).toHaveBeenCalledTimes(i);
    }
    f.recovery.failed();
    expect(f.recovery.finished()).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(f.reload).toHaveBeenCalledTimes(4);
    f.recovery.start();
    expect(f.recovery.finished()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('shares four retries across confirmed hangs and real failures', () => {
    const f = packaged();
    f.recovery.failed();
    vi.advanceTimersByTime(3_000);
    expect(f.reload).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(400_000);
    expect(f.reload).toHaveBeenCalledTimes(4);
    expect(f.logger.error).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('does not target a destroyed window or a frame that finished before confirmation', () => {
    const f = packaged();
    vi.advanceTimersByTime(30_000);
    f.isLoadingMainFrame.mockReturnValue(false);
    vi.advanceTimersByTime(500);
    f.recovery.failed();
    f.isTargetAvailable.mockReturnValue(false);
    vi.advanceTimersByTime(3_000);
    expect(f.reload).not.toHaveBeenCalled();
  });
});
