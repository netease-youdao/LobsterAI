import { describe, expect, test, vi } from 'vitest';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import { CoworkGoalActionKind, CoworkGoalErrorCode } from '../../../shared/cowork/goal';
import { type CoworkModeHandlerDeps, registerCoworkModeHandlers } from './modes';

function setup(overrides: Partial<CoworkModeHandlerDeps> = {}) {
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  let epoch = 1;
  const runtime = {
    runGoalCommand: vi.fn(async () => ({ goal: null, message: 'No goal is currently set.' })),
    runGoalAction: vi.fn(async () => ({ goal: null })),
    setPlanMode: vi.fn(async () => ({ plan: { active: true, pending: false }, outcomeText: 'Plan mode on.' })),
    hydrateSessionModes: vi.fn(async () => ({
      goal: null,
      plan: { active: false, pending: false },
      live: false,
    })),
    isSessionActive: vi.fn(() => false),
  };
  const deps: CoworkModeHandlerDeps = {
    ipcMain: {
      handle: (channel, listener) => {
        handlers.set(channel, listener as (event: unknown, payload: unknown) => Promise<unknown>);
      },
    },
    getRemoteAccountEpoch: () => epoch,
    canViewCoworkSession: vi.fn(() => true),
    reconcileLocalMode: vi.fn(),
    assertLocalModeAccess: vi.fn(),
    getStoredGoal: vi.fn(() => null),
    ensureEngineRunning: vi.fn(async () => ({ phase: 'running' })),
    getEngineNotReadyResponse: vi.fn(() => ({ success: false as const, code: 'ENGINE_NOT_READY' })),
    getRuntime: () => runtime,
    ...overrides,
  };
  registerCoworkModeHandlers(deps);
  return {
    handlers,
    runtime,
    deps,
    bumpEpoch: () => { epoch += 1; },
  };
}

describe('registerCoworkModeHandlers', () => {
  test('allows a plan switch and non-starting controls on a local turn only after recovery', async () => {
    const { handlers, deps } = setup();
    const sessionId = 's-1';
    await handlers.get(CoworkIpcChannel.SetPlanMode)!({}, { sessionId, active: false });
    expect(deps.reconcileLocalMode).toHaveBeenCalledWith(sessionId);
    expect(deps.assertLocalModeAccess).toHaveBeenLastCalledWith(sessionId, true);
    for (const command of ['/goal status', '/goal pause', '/goal clear']) {
      await handlers.get(CoworkIpcChannel.GoalCommand)!({}, { sessionId, command });
      expect(deps.assertLocalModeAccess).toHaveBeenLastCalledWith(sessionId, true);
    }
    for (const command of ['/goal resume', '/goal new objective']) {
      await handlers.get(CoworkIpcChannel.GoalCommand)!({}, { sessionId, command });
      expect(deps.assertLocalModeAccess).toHaveBeenLastCalledWith(sessionId, false);
    }
    await handlers.get(CoworkIpcChannel.GoalAction)!({}, { sessionId, action: CoworkGoalActionKind.Create });
    expect(deps.assertLocalModeAccess).toHaveBeenLastCalledWith(sessionId, false);
  });

  test('forwards goal command message and isRunning status', async () => {
    const { handlers } = setup();
    const res = await handlers.get(CoworkIpcChannel.GoalCommand)!({}, { sessionId: 's-1', command: '/goal' });
    expect(res).toEqual({
      success: true,
      goal: null,
      message: 'No goal is currently set.',
      isRunning: false,
    });
  });

  test('returns stale conflict details on GoalAction without throwing', async () => {
    const { handlers, runtime } = setup();
    runtime.runGoalAction.mockResolvedValueOnce({
      goal: null,
      stale: true,
      code: CoworkGoalErrorCode.StaleRevision,
      message: 'stale',
    } as never);
    const res = await handlers.get(CoworkIpcChannel.GoalAction)!({}, {
      sessionId: 's-1',
      action: CoworkGoalActionKind.Pause,
      ref: { id: 'g-1', revision: 1 },
    });
    expect(res).toMatchObject({
      success: false,
      stale: true,
      code: CoworkGoalErrorCode.StaleRevision,
    });
  });

  test('rejects SetPlanMode when account epoch changes or access check throws', async () => {
    const { handlers, runtime, bumpEpoch } = setup({
      ensureEngineRunning: vi.fn(async () => {
        bumpEpoch();
        return { phase: 'running' };
      }),
    });
    const res = await handlers.get(CoworkIpcChannel.SetPlanMode)!({}, { sessionId: 's-1', active: true });
    expect(res).toMatchObject({ success: false });
    expect(runtime.setPlanMode).not.toHaveBeenCalled();
  });

  test('denies HydrateSessionModes when session is not viewable', async () => {
    const { handlers, runtime } = setup({
      canViewCoworkSession: vi.fn(() => false),
    });
    const res = await handlers.get(CoworkIpcChannel.HydrateSessionModes)!({}, { sessionId: 's-hidden' });
    expect(res).toEqual({
      success: false,
      goal: null,
      plan: { active: false, pending: false },
      live: false,
    });
    expect(runtime.hydrateSessionModes).not.toHaveBeenCalled();
  });
});
