import type { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import { t } from '../i18n';
import type { CoworkRuntime, CoworkRuntimeEvents } from '../libs/agentEngine/types';
import { DshRemoteTurnStatus } from '../libs/dsh/dshRemoteTurnEvidence';
import type { ImTurnEvents } from './imTurnEvents';

const IDLE_CHECK_MS = 10 * 60_000;
const RUNNING_CHECK_MS = 5 * 60_000;
const INITIAL_RETRY_MS = 30_000;

export type ImTurnRuntime = Pick<CoworkRuntime, 'on' | 'off' | 'querySessionRecovery' | 'querySessionIdle'
  | 'reconcileTerminalActiveTurn'> & Partial<Pick<CoworkRuntime, 'isSessionActive'>>;

export const ImTurnResult = { Complete: 'complete', Error: 'error', Stopped: 'stopped' } as const;
export type ImTurnOutcome = { kind: 'complete' } | { kind: 'stopped' } | { kind: 'error'; error: string };

/** Silence triggers a check, never a cancellation. Only one probe can be in flight per turn. */
export function monitorImTurn(
  runtime: ImTurnRuntime,
  sessionId: string,
  requestId: string,
  options: {
    events: ImTurnEvents;
    platform: RetainedImPlatform;
    checkAccess: () => void;
    canCheckIdle: () => boolean;
    finish: (outcome: ImTurnOutcome) => void;
  },
): () => void {
  const context = `platform=${options.platform} session=${sessionId} request=${requestId}`;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delayMs = IDLE_CHECK_MS;
  let progressed = false;
  let retryMs = INITIAL_RETRY_MS;
  let checks = 0;

  function schedule(delay: number) {
    delayMs = delay;
    timer = setTimeout(check, delay);
    timer.unref?.();
  }

  function progress(id: string) {
    if (closed || id !== sessionId) return;
    retryMs = INITIAL_RETRY_MS;
    if (!timer) {
      progressed = true;
      return;
    }
    if (delayMs === IDLE_CHECK_MS) {
      timer.refresh();
      return;
    }
    clearTimeout(timer);
    schedule(IDLE_CHECK_MS);
  }

  // A restored observer can publish only runTermination, without complete/error/sessionStopped.
  const onTermination: CoworkRuntimeEvents['runTermination'] = (id, request, status, failure) => {
    if (closed || id !== sessionId || request !== requestId) return;
    // A stop race can signal termination before the live stream commits its final text.
    if (runtime.isSessionActive?.(sessionId)) return;
    console.debug(`[DshImInbound] Recovered turn ${context} status=${status}`);
    if (status === DshRemoteTurnStatus.Succeeded) {
      options.finish({ kind: ImTurnResult.Complete });
    } else if (status === DshRemoteTurnStatus.Failed) {
      options.finish({ kind: ImTurnResult.Error, error: failure || t('remoteExecutionFailed') });
    } else {
      options.finish({ kind: ImTurnResult.Stopped });
    }
  };

  function guard() {
    if (closed) throw new Error('IM turn already settled');
    try {
      options.checkAccess();
    } catch (error) {
      console.debug(`[DshImInbound] Detached turn after access change ${context}`);
      options.finish({ kind: ImTurnResult.Stopped });
      throw error;
    }
  }

  async function check() {
    timer = undefined;
    progressed = false;
    let running = false;
    try {
      guard();
      if (++checks === 1) console.debug(`[DshImInbound] Checking quiet turn ${context}`);
      const wasActive = runtime.isSessionActive?.(sessionId);
      const snapshot = await runtime.querySessionRecovery?.(sessionId, requestId, undefined, guard);
      guard();
      // A live query skips transcript replay. If the stream detached during the query,
      // retry in recovery mode before reading the answer from the store.
      if (wasActive && !runtime.isSessionActive?.(sessionId)) return;
      if (!snapshot) {
        // Local conversations may have no durable request binding. Require both the end of
        // dispatch and a host idle proof before releasing a queue missing its final event.
        if (runtime.isSessionActive?.(sessionId)) {
          running = true;
        } else if (options.canCheckIdle()) {
          const proof = await runtime.querySessionIdle?.(sessionId, {}, guard);
          guard();
          if (proof?.idle && !progressed && !runtime.isSessionActive?.(sessionId)) {
            console.warn(`[DshImInbound] Host confirmed idle without a terminal event ${context}`);
            options.finish({ kind: ImTurnResult.Error, error: t('remoteExecutionFailed') });
          }
        }
        return;
      }
      if (snapshot.runId !== requestId) return;
      const { status } = snapshot;
      running = status === DshRemoteTurnStatus.Running || snapshot.hasActiveRun === true;
      if (status === DshRemoteTurnStatus.Unknown || status === DshRemoteTurnStatus.Running || snapshot.hasActiveRun !== false) return;
      if (runtime.isSessionActive?.(sessionId)) {
        // The adapter replays missed transcript records before committing a stalled live turn.
        console.debug(`[DshImInbound] Reconciling stalled stream ${context} status=${status}`);
        const released = await runtime.reconcileTerminalActiveTurn?.(sessionId, requestId, status, guard);
        if (!released || closed) return;
        guard();
      }
      onTermination(sessionId, requestId, status);
    } catch (error) {
      if (!closed && retryMs === INITIAL_RETRY_MS) {
        const reason = error instanceof Error ? error.name : typeof error;
        console.warn(`[DshImInbound] Turn check failed ${context} reason=${reason} retryMs=${retryMs}`);
      }
    } finally {
      if (!closed) {
        if (progressed || running) {
          schedule(progressed ? IDLE_CHECK_MS : RUNNING_CHECK_MS);
          retryMs = INITIAL_RETRY_MS;
        } else {
          console.debug(`[DshImInbound] Turn state unresolved ${context} retryMs=${retryMs}`);
          schedule(retryMs);
          retryMs = Math.min(retryMs * 2, RUNNING_CHECK_MS);
        }
      }
    }
  }

  // The caller closes this turn's event scope in finally, including dispatch failures.
  const { events } = options;
  events.on('message', progress);
  events.on('messageUpdate', progress);
  events.on('permissionRequest', progress);
  events.on('permissionResolved', progress);
  events.on('runTermination', onTermination);
  events.on('complete', () => options.finish({ kind: ImTurnResult.Complete }));
  events.on('error', (_id, error) => options.finish({ kind: ImTurnResult.Error, error: error || t('remoteExecutionFailed') }));
  events.on('sessionStopped', () => options.finish({ kind: ImTurnResult.Stopped }));
  schedule(IDLE_CHECK_MS);
  return () => {
    closed = true;
    clearTimeout(timer);
    if (checks) console.debug(`[DshImInbound] Finished monitoring ${context} checks=${checks}`);
  };
}
