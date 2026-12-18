export const MainWindowLoadErrorCode = {
  Aborted: -3,
} as const;

const MAIN_WINDOW_LOAD_ABORTED_NAME = 'ERR_ABORTED';
const DEFAULT_MAX_LOAD_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 3_000;
const DEFAULT_SLOW_LOAD_WARNING_MS = 30_000;

interface MainWindowLoadRecoveryLogger {
  debug: (message: string, ...args: unknown[]) => void;
  error: (message: string, ...args: unknown[]) => void;
  warn: (message: string, ...args: unknown[]) => void;
}

interface CreateDevelopmentMainWindowLoadRecoveryOptions {
  isTargetAvailable: () => boolean;
  isWaitingForResponse: () => boolean;
  loadDevelopmentUrl: () => Promise<void>;
  loadErrorPage: () => Promise<void>;
  logger?: MainWindowLoadRecoveryLogger;
  maxLoadAttempts?: number;
  retryDelayMs?: number;
  slowLoadWarningMs?: number;
}

interface MainFrameLoadFailure {
  errorCode: number;
  errorDescription: string;
  isMainFrame: boolean;
  validatedUrl: string;
}

export interface DevelopmentMainWindowLoadRecovery {
  dispose: () => void;
  handleDidFailLoad: (failure: MainFrameLoadFailure) => void;
  handleDidFinishLoad: () => void;
  handleFirstPaint: () => void;
  start: () => void;
}

interface PromiseLoadFailure {
  cause: unknown;
  errorCode?: number;
  errorDescription: string;
}

function normalizePromiseLoadFailure(error: unknown): PromiseLoadFailure {
  const errorRecord = error && typeof error === 'object'
    ? error as Record<string, unknown>
    : null;
  const errorCode = typeof errorRecord?.errno === 'number'
    ? errorRecord.errno
    : undefined;
  const namedCode = typeof errorRecord?.code === 'string' ? errorRecord.code : '';
  const message = error instanceof Error ? error.message : String(error);

  return {
    cause: error,
    errorCode: errorCode ?? (
      namedCode === MAIN_WINDOW_LOAD_ABORTED_NAME || message.includes(MAIN_WINDOW_LOAD_ABORTED_NAME)
        ? MainWindowLoadErrorCode.Aborted
        : undefined
    ),
    errorDescription: namedCode || message || 'unknown error',
  };
}

/**
 * Owns development main-window initial navigation and its bounded recovery.
 *
 * Electron emits both `did-fail-load` and a rejected `loadURL()` promise for
 * one failed navigation. This controller deduplicates those signals per
 * attempt so a single failure can schedule at most one retry.
 */
export function createDevelopmentMainWindowLoadRecovery(
  options: CreateDevelopmentMainWindowLoadRecoveryOptions,
): DevelopmentMainWindowLoadRecovery {
  const logger = options.logger ?? console;
  const maxLoadAttempts = options.maxLoadAttempts ?? DEFAULT_MAX_LOAD_ATTEMPTS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const slowLoadWarningMs = options.slowLoadWarningMs ?? DEFAULT_SLOW_LOAD_WARNING_MS;

  let currentAttempt = 0;
  let disposed = false;
  let fallbackPageStarted = false;
  let finished = false;
  let handledFailureAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let slowLoadTimer: ReturnType<typeof setTimeout> | null = null;

  const clearRetryTimer = () => {
    if (!retryTimer) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  };

  const clearSlowLoadTimer = () => {
    if (!slowLoadTimer) return;
    clearTimeout(slowLoadTimer);
    slowLoadTimer = null;
  };

  const canUseTarget = () => !disposed && options.isTargetAvailable();

  const startFallbackPage = () => {
    if (fallbackPageStarted || !canUseTarget()) return;
    fallbackPageStarted = true;
    clearRetryTimer();
    clearSlowLoadTimer();
    logger.error(
      `[Main] development window failed after ${maxLoadAttempts} attempts; showing fallback page`,
    );
    void options.loadErrorPage().catch(error => {
      if (!disposed) {
        logger.error('[Main] failed to load the development fallback page:', error);
      }
    });
  };

  const scheduleSlowLoadWarning = (attempt: number) => {
    clearSlowLoadTimer();
    slowLoadTimer = setTimeout(() => {
      slowLoadTimer = null;
      if (!canUseTarget() || finished || fallbackPageStarted || attempt !== currentAttempt) {
        return;
      }
      // Retry an unanswered first request once. Once the document has arrived,
      // give Vite the full cold-start interval to transform its modules.
      if (attempt === 1 && attempt < maxLoadAttempts && options.isWaitingForResponse()) {
        logger.warn(`[Main] no development page response after ${slowLoadWarningMs}ms; retrying initial navigation`);
        navigate();
        return;
      }
      logger.warn(
        `[Main] development window is still loading after ${slowLoadWarningMs}ms; allowing one more interval for a cold start`,
      );
      slowLoadTimer = setTimeout(() => {
        slowLoadTimer = null;
        handleAttemptFailure(attempt, { cause: undefined, errorDescription: 'Initial navigation stalled before first paint' });
      }, slowLoadWarningMs);
    }, slowLoadWarningMs);
  };

  const navigate = () => {
    if (!canUseTarget() || finished || fallbackPageStarted) return;

    clearRetryTimer();
    currentAttempt += 1;
    const attempt = currentAttempt;
    handledFailureAttempt = 0;
    scheduleSlowLoadWarning(attempt);

    let loadPromise: Promise<void>;
    try {
      loadPromise = options.loadDevelopmentUrl();
    } catch (error) {
      loadPromise = Promise.reject(error);
    }

    void loadPromise.catch(error => {
      const failure = normalizePromiseLoadFailure(error);
      handleAttemptFailure(attempt, failure);
    });
  };

  const handleAttemptFailure = (
    attempt: number,
    failure: PromiseLoadFailure & { validatedUrl?: string },
  ) => {
    if (
      !canUseTarget()
      || finished
      || fallbackPageStarted
      || attempt !== currentAttempt
      || handledFailureAttempt === attempt
    ) {
      return;
    }

    if (failure.errorCode === MainWindowLoadErrorCode.Aborted) {
      logger.debug('[Main] development window navigation was aborted; waiting for the active navigation');
      return;
    }
    handledFailureAttempt = attempt;
    clearSlowLoadTimer();

    const code = failure.errorCode === undefined ? '' : ` ${failure.errorCode}`;
    const url = failure.validatedUrl ? ` (${failure.validatedUrl})` : '';
    const message =
      `[Main] development window failed to load${code}: ${failure.errorDescription}${url}`;
    if (failure.cause === undefined) {
      logger.error(message);
    } else {
      logger.error(message, failure.cause);
    }

    if (currentAttempt >= maxLoadAttempts) {
      startFallbackPage();
      return;
    }

    const failedAttempt = currentAttempt;
    logger.warn(
      `[Main] retrying development window load in ${retryDelayMs}ms (attempt ${currentAttempt + 1}/${maxLoadAttempts})`,
    );
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (failedAttempt !== currentAttempt) return;
      navigate();
    }, retryDelayMs);
  };

  return {
    dispose: () => {
      disposed = true;
      clearRetryTimer();
      clearSlowLoadTimer();
    },
    handleDidFailLoad: failure => {
      if (!failure.isMainFrame) return;
      handleAttemptFailure(currentAttempt, {
        cause: undefined,
        errorCode: failure.errorCode,
        errorDescription: failure.errorDescription,
        validatedUrl: failure.validatedUrl,
      });
    },
    handleDidFinishLoad: () => {
      if (disposed) return;
      finished = true;
      clearRetryTimer();
      clearSlowLoadTimer();
    },
    handleFirstPaint: () => {
      clearSlowLoadTimer();
    },
    start: () => {
      if (currentAttempt > 0) return;
      navigate();
    },
  };
}

const PACKAGED_RETRY_DELAYS = [30_000, 45_000, 60_000, 90_000];
const SAMPLE_MS = 500;
const RetryReason = { Failed: 'did-fail-load', Watchdog: 'load-watchdog' } as const;
type RetryReason = typeof RetryReason[keyof typeof RetryReason];

/** A blocked main loop cannot observe Chromium progress. Charge only responsive
 * intervals to the navigation and let queued events run before retrying it. */
export function createPackagedMainWindowLoadRecovery(options: {
  isTargetAvailable(): boolean;
  isLoadingMainFrame(): boolean;
  reload(reason: RetryReason): void;
  reloadDelayMs?: () => number;
  logger?: MainWindowLoadRecoveryLogger;
  now?: () => number;
}) {
  const logger = options.logger ?? console;
  const now = options.now ?? (() => performance.now());
  const requestedAt = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false, painted = false, pendingFailure = false;
  let generation = 0, attempts = 0, activeMs = 0, sampledAt = 0;

  function clear(): void {
    generation++;
    clearTimeout(timer);
    timer = undefined;
    pendingFailure = false;
  }

  function schedule(reason: RetryReason): void {
    clear();
    pendingFailure = reason === RetryReason.Failed;
    if (attempts >= PACKAGED_RETRY_DELAYS.length) {
      logger.error(`[Main] window still not loaded after ${attempts} reload attempts, giving up`);
      return;
    }
    const latest = generation;
    const scheduledAt = now();
    const confirm = (): void => {
      if (disposed || generation !== latest || !options.isTargetAvailable()) return;
      if (reason === RetryReason.Watchdog) {
        if (painted || !options.isLoadingMainFrame()) return;
        // A stall even during confirmation must not pre-empt a queued finish.
        if (now() - scheduledAt > 2 * SAMPLE_MS) return progress();
      }
      // An immediate failure can arrive inside Electron's shared reload
      // cooldown. Wait for the actual slot instead of dropping the retry.
      const delay = options.reloadDelayMs?.() ?? 0;
      if (delay > 0) {
        timer = setTimeout(confirm, delay);
        return;
      }
      attempts++;
      logger.warn(`[Main] retrying window load (${reason}, activeMs=${Math.round(activeMs)}, attempt ${attempts}/${PACKAGED_RETRY_DELAYS.length})`);
      start();
      options.reload(reason);
    };
    timer = setTimeout(confirm, pendingFailure ? DEFAULT_RETRY_DELAY_MS : SAMPLE_MS);
  }

  function progress(stage?: string): void {
    if (disposed || painted || pendingFailure) return;
    if (stage) logger.debug(`[Main] initial window stage=${stage} elapsedMs=${Math.round(now() - requestedAt)} retry=${attempts}`);
    clear();
    activeMs = 0;
    sampledAt = now();
    const latest = generation;
    const delay = PACKAGED_RETRY_DELAYS[Math.min(attempts, PACKAGED_RETRY_DELAYS.length - 1)];
    const sample = (): void => {
      if (disposed || generation !== latest || !options.isTargetAvailable()) return;
      const next = now();
      const elapsed = next - sampledAt;
      sampledAt = next;
      if (elapsed <= SAMPLE_MS * 2) activeMs += Math.max(0, elapsed);
      else logger.warn(`[Main] window load watchdog excluded a delayed main-loop sample (${Math.round(elapsed)}ms)`);
      if (activeMs >= delay) {
        if (options.isLoadingMainFrame()) schedule(RetryReason.Watchdog);
        return;
      }
      timer = setTimeout(sample, SAMPLE_MS);
    };
    timer = setTimeout(sample, SAMPLE_MS);
  }

  function start(stage?: string): void {
    clear();
    progress(stage);
  }

  return {
    start, progress,
    failed(): void {
      if (disposed || pendingFailure) return;
      painted = false;
      schedule(RetryReason.Failed);
    },
    finished(): boolean {
      // Chromium also paints and finishes its built-in error document. Only
      // a new navigation may supersede a confirmed main-frame failure.
      if (disposed || pendingFailure) return false;
      if (!painted) logger.debug(`[Main] initial window stage=ready elapsedMs=${Math.round(now() - requestedAt)} retry=${attempts}`);
      clear();
      painted = true;
      attempts = 0;
      return true;
    },
    dispose(): void { disposed = true; clear(); },
  };
}
