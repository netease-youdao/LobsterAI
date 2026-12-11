import {
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../../../shared/cowork/constants';

export interface CoworkTurnErrorFallbackDeps {
  canViewSession: (sessionId: string) => boolean;
  getSessionStatus: (sessionId: string) => CoworkSessionStatus | undefined;
  updateSessionStatus: (sessionId: string, status: CoworkSessionStatus) => void;
  isSessionActive: (sessionId: string) => boolean;
  sendStreamError: (sessionId: string, error: string) => void;
}

/**
 * Tracks per-session runtime `error` emissions so a `startSession` /
 * `continueSession` `.catch()` fallback sends `StreamError` if and only if
 * `runtime.on('error')` has not already broadcast for that turn. Checking the
 * persisted session status (`existing?.status === 'error'`) cannot distinguish
 * a current-turn emission from a previous turn that already ended in `error`.
 */
export class CoworkTurnErrorFallbackTracker {
  private readonly errorEpochs = new Map<string, number>();

  recordRuntimeError(sessionId: string): void {
    this.errorEpochs.set(sessionId, (this.errorEpochs.get(sessionId) ?? 0) + 1);
  }

  captureEpoch(sessionId: string): number {
    return this.errorEpochs.get(sessionId) ?? 0;
  }

  shouldEmitFallback(sessionId: string, capturedEpoch: number): boolean {
    return (this.errorEpochs.get(sessionId) ?? 0) === capturedEpoch;
  }

  clearSession(sessionId: string): void {
    this.errorEpochs.delete(sessionId);
  }

  emitFallback(
    sessionId: string,
    capturedEpoch: number,
    error: unknown,
    deps: CoworkTurnErrorFallbackDeps,
  ): boolean {
    if (!this.shouldEmitFallback(sessionId, capturedEpoch)) return false;
    if (!deps.canViewSession(sessionId)) return false;
    if (
      deps.getSessionStatus(sessionId) === CoworkSessionStatusValue.Running
      && !deps.isSessionActive(sessionId)
    ) {
      deps.updateSessionStatus(sessionId, CoworkSessionStatusValue.Error);
    }
    const errorMessage = error instanceof Error ? error.message : String(error);
    deps.sendStreamError(sessionId, errorMessage);
    return true;
  }
}
