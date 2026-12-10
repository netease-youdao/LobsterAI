import { describe, expect, test, vi } from 'vitest';

import {
  type CoworkSessionStatus,
  CoworkSessionStatusValue,
} from '../../../shared/cowork/constants';
import { CoworkTurnErrorFallbackTracker } from './turnErrorFallback';

function createDeps(overrides: {
  canView?: boolean;
  status?: CoworkSessionStatus;
  active?: boolean;
} = {}) {
  let status: CoworkSessionStatus | undefined = overrides.status;
  const updateSessionStatus = vi.fn((_id: string, next: CoworkSessionStatus) => {
    status = next;
  });
  const sendStreamError = vi.fn();
  return {
    deps: {
      canViewSession: () => overrides.canView ?? true,
      getSessionStatus: () => status,
      updateSessionStatus,
      isSessionActive: () => overrides.active ?? false,
      sendStreamError,
    },
    getStatus: () => status,
    updateSessionStatus,
    sendStreamError,
  };
}

describe('CoworkTurnErrorFallbackTracker', () => {
  test('emits StreamError when a new turn fails before runtime.on("error") even if the previous turn ended in error', () => {
    const tracker = new CoworkTurnErrorFallbackTracker();
    const sessionId = 'session-1';

    // Previous turn ended via runtime.on('error'), leaving persisted status='error'.
    tracker.recordRuntimeError(sessionId);

    const epochBeforeContinue = tracker.captureEpoch(sessionId);
    const { deps, sendStreamError, updateSessionStatus } = createDeps({
      status: CoworkSessionStatusValue.Error,
    });

    const emitted = tracker.emitFallback(
      sessionId,
      epochBeforeContinue,
      new Error('connect EACCES 127.0.0.1:52027 - Local (undefined:undefined)'),
      deps,
    );

    expect(emitted).toBe(true);
    expect(sendStreamError).toHaveBeenCalledExactlyOnceWith(
      sessionId,
      'connect EACCES 127.0.0.1:52027 - Local (undefined:undefined)',
    );
    expect(updateSessionStatus).not.toHaveBeenCalled();
  });

  test('skips duplicate StreamError when runtime.on("error") already fired for the same turn', () => {
    const tracker = new CoworkTurnErrorFallbackTracker();
    const sessionId = 'session-2';

    const epochBeforeContinue = tracker.captureEpoch(sessionId);
    tracker.recordRuntimeError(sessionId);

    const { deps, sendStreamError, updateSessionStatus } = createDeps({
      status: CoworkSessionStatusValue.Error,
    });

    const emitted = tracker.emitFallback(
      sessionId,
      epochBeforeContinue,
      new Error('already emitted by runtime'),
      deps,
    );

    expect(emitted).toBe(false);
    expect(sendStreamError).not.toHaveBeenCalled();
    expect(updateSessionStatus).not.toHaveBeenCalled();
  });

  test('clears an orphaned running status to error when the runtime has no active turn', () => {
    const tracker = new CoworkTurnErrorFallbackTracker();
    const sessionId = 'session-3';
    const epoch = tracker.captureEpoch(sessionId);
    const { deps, getStatus, sendStreamError, updateSessionStatus } = createDeps({
      status: CoworkSessionStatusValue.Running,
      active: false,
    });

    const emitted = tracker.emitFallback(sessionId, epoch, new Error('pre-dispatch failure'), deps);

    expect(emitted).toBe(true);
    expect(updateSessionStatus).toHaveBeenCalledExactlyOnceWith(sessionId, CoworkSessionStatusValue.Error);
    expect(getStatus()).toBe(CoworkSessionStatusValue.Error);
    expect(sendStreamError).toHaveBeenCalledExactlyOnceWith(sessionId, 'pre-dispatch failure');
  });

  test('preserves persisted running status when another turn is still active in the runtime', () => {
    const tracker = new CoworkTurnErrorFallbackTracker();
    const sessionId = 'session-4';
    const epoch = tracker.captureEpoch(sessionId);
    const { deps, getStatus, sendStreamError, updateSessionStatus } = createDeps({
      status: CoworkSessionStatusValue.Running,
      active: true,
    });

    const emitted = tracker.emitFallback(sessionId, epoch, new Error('Session is still running'), deps);

    expect(emitted).toBe(true);
    expect(updateSessionStatus).not.toHaveBeenCalled();
    expect(getStatus()).toBe(CoworkSessionStatusValue.Running);
    expect(sendStreamError).toHaveBeenCalledExactlyOnceWith(sessionId, 'Session is still running');
  });

  test('does not update status or emit when the session is not viewable by the current account', () => {
    const tracker = new CoworkTurnErrorFallbackTracker();
    const sessionId = 'session-5';
    const epoch = tracker.captureEpoch(sessionId);
    const { deps, sendStreamError, updateSessionStatus } = createDeps({
      canView: false,
      status: CoworkSessionStatusValue.Running,
      active: false,
    });

    const emitted = tracker.emitFallback(sessionId, epoch, new Error('account switched'), deps);

    expect(emitted).toBe(false);
    expect(updateSessionStatus).not.toHaveBeenCalled();
    expect(sendStreamError).not.toHaveBeenCalled();
  });
});
