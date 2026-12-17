import { describe, expect, test, vi } from 'vitest';

import {
  type CoworkGoal,
  CoworkGoalActionKind,
  CoworkGoalActivation,
  CoworkGoalErrorCode,
  CoworkGoalStatus,
} from '../../../shared/cowork/goal';
import { DshRemoteError, type DshTypertClient } from '../dsh/dshTypertClient';
import {
  dispatchGoalAction,
  dispatchGoalCommand,
  type DshGoalControllerHost,
  extractGoalFromProjections,
  type GoalTurnHandle,
  readGoalErrorCode,
} from './dshGoalController';

function makeHost(
  client: Partial<DshTypertClient>,
  overrides: Partial<DshGoalControllerHost> = {},
) {
  const persisted: Array<CoworkGoal | null> = [];
  let activeTurn: GoalTurnHandle | undefined;
  const host: DshGoalControllerHost = {
    ensureReadyClient: vi.fn(async () => client as DshTypertClient),
    assertLocalWriteAllowed: vi.fn(),
    assertNotPendingStop: vi.fn(),
    getStoredGoal: vi.fn(() => null),
    ensureGoalSession: vi.fn(async () => ({
      dshSessionId: 'dsh-1',
      existingDshSessionId: 'dsh-1',
      boundFreshSession: false,
      lazyBridgePrefix: '',
      hadPriorCancel: false,
      agentId: 'main',
      storedGoal: null,
    })),
    isLiveDshSession: vi.fn(() => true),
    safeGetSessionProjections: vi.fn(async () => ({
      values: {
        goal: {
          goal: {
            id: 'goal-1',
            revision: 2,
            objective: 'Ship release',
            phase: 'active',
            maxGoalRounds: 20,
          },
          roundsStarted: 3,
          createdAt: 100,
          updatedAt: 200,
        },
      },
    })),
    prepareGoalContext: vi.fn(async () => ({ traceId: 'trace-1' })),
    getActiveTurn: vi.fn(() => activeTurn),
    startGoalTurn: vi.fn(() => {
      activeTurn = {
        currentGoal: null,
        goalArmed: true,
        waitingForNextGoalRound: false,
        streamTask: Promise.resolve(),
        abort: vi.fn(),
      };
      return activeTurn;
    }),
    failGoalTurn: vi.fn(() => { activeTurn = undefined; }),
    persistAndEmitGoal: vi.fn((_sid, goal) => { persisted.push(goal); }),
    ...overrides,
  };
  return { host, persisted };
}

describe('dshGoalController', () => {
  test.each([CoworkGoalStatus.Paused, CoworkGoalStatus.Blocked, CoworkGoalStatus.Complete])(
    'a %s projection cannot inherit an armed state', phase => {
      const goal = extractGoalFromProjections({
        values: { goal: { goal: { id: 'g', revision: 2, objective: 'Review', phase } } },
      }, CoworkGoalActivation.Armed);
      expect(goal?.activation).toBe(CoworkGoalActivation.Disarmed);
    },
  );

  test('recognizes missing-goal errors from native slash commands', () => {
    expect(readGoalErrorCode(new Error('No goal is currently set; /goal resume requires one. Usage: /goal')))
      .toBe(CoworkGoalErrorCode.NotFound);
    expect(readGoalErrorCode(new Error('Cannot load goal state'))).toBeUndefined();
  });

  test.each([
    new DshRemoteError(CoworkGoalErrorCode.StaleRevision, 'stale goal ref'),
    new DshRemoteError('gateway/internal', 'stale goal ref "goal-1" revision 2; current is "goal-1" revision 4'),
  ])('refreshes the goal on a stale write ($code)', async (conflict) => {
    const latestView = {
      id: 'goal-1',
      revision: 4,
      objective: 'Updated by model',
      phase: 'active' as const,
      maxGoalRounds: 20,
      roundsStarted: 5,
      createdAt: 100,
      updatedAt: 500,
      activation: 'armed' as const,
    };
    const client: Partial<DshTypertClient> = {
      pauseGoal: vi.fn(async () => {
        throw conflict;
      }),
      getGoal: vi.fn(async () => latestView),
    };
    const { host, persisted } = makeHost(client);

    const result = await dispatchGoalAction(host, {
      sessionId: 'cw-1',
      action: CoworkGoalActionKind.Pause,
      ref: { id: 'goal-1', revision: 2 },
    });

    expect(client.pauseGoal).toHaveBeenCalledWith('dsh-1', { id: 'goal-1', revision: 2 });
    expect(result.stale).toBe(true);
    expect(result.code).toBe(CoworkGoalErrorCode.StaleRevision);
    expect(result.goal?.revision).toBe(4);
    expect(result.goal?.activation).toBe(CoworkGoalActivation.Armed);
    expect(persisted.at(-1)?.revision).toBe(4);
  });

  test('a goal cleared during an edit refreshes to null without retrying the write', async () => {
    const client = {
      editGoal: vi.fn().mockRejectedValue(new DshRemoteError('gateway/internal', 'no current goal')),
      getGoal: vi.fn().mockResolvedValue(undefined),
    };
    const { host, persisted } = makeHost(client);
    const result = await dispatchGoalAction(host, {
      sessionId: 'cw-1', action: CoworkGoalActionKind.Edit, objective: 'Update',
      ref: { id: 'goal-1', revision: 2 },
    });
    expect(result).toMatchObject({ goal: null, stale: true, code: CoworkGoalErrorCode.NotFound });
    expect(client.editGoal).toHaveBeenCalledTimes(1);
    expect(persisted).toEqual([null]);
  });

  test('unrelated gateway errors are not classified as conflicts', async () => {
    const error = new DshRemoteError('gateway/internal', 'storage unavailable');
    const { host, persisted } = makeHost({ pauseGoal: vi.fn().mockRejectedValue(error) });
    await expect(dispatchGoalAction(host, {
      sessionId: 'cw-1', action: CoworkGoalActionKind.Pause,
    })).rejects.toBe(error);
    expect(persisted).toEqual([]);
  });

  test('a stale edit cannot replace a goal completed by another writer', async () => {
    const client = { createGoal: vi.fn() };
    const { host } = makeHost(client, {
      safeGetSessionProjections: vi.fn(async () => ({
        values: { goal: { id: 'goal-1', revision: 3, phase: CoworkGoalStatus.Complete, objective: 'Done' } },
      })),
    });
    const result = await dispatchGoalAction(host, {
      sessionId: 'cw-1', action: CoworkGoalActionKind.Edit, objective: 'New',
      ref: { id: 'goal-1', revision: 2 },
    });
    expect(result).toMatchObject({ stale: true, goal: { revision: 3 } });
    expect(host.startGoalTurn).not.toHaveBeenCalled();
    expect(client.createGoal).not.toHaveBeenCalled();
  });

  test('replaces a completed goal via goals/create when edited', async () => {
    const client: Partial<DshTypertClient> = {
      createGoal: vi.fn(async () => ({ ref: { id: 'goal-2', revision: 1 } })),
      getGoal: vi.fn(async () => ({
        id: 'goal-2',
        revision: 1,
        objective: 'Next milestone',
        phase: 'active' as const,
        maxGoalRounds: 50,
        roundsStarted: 0,
        createdAt: 1000,
        updatedAt: 1000,
        activation: 'armed' as const,
      })),
    };
    const { host } = makeHost(client, {
      safeGetSessionProjections: vi.fn(async () => ({
        values: {
          goal: {
            goal: { id: 'goal-1', revision: 3, objective: 'Done', phase: 'complete', maxGoalRounds: 20 },
            roundsStarted: 3,
            createdAt: 100,
            updatedAt: 300,
          },
        },
      })),
    });

    const result = await dispatchGoalAction(host, {
      sessionId: 'cw-1',
      action: CoworkGoalActionKind.Edit,
      ref: { id: 'goal-1', revision: 3 },
      objective: 'Next milestone',
      maxGoalRounds: 50,
    });

    expect(client.createGoal).toHaveBeenCalledWith('dsh-1', { objective: 'Next milestone', maxGoalRounds: 50 });
    expect(host.startGoalTurn).toHaveBeenCalledTimes(1);
    expect(result.goal?.id).toBe('goal-2');
    expect(result.goal?.status).toBe(CoworkGoalStatus.Active);
  });

  test('does not call getGoal on cold session when handling /goal status', async () => {
    const client: Partial<DshTypertClient> = {
      executeCommand: vi.fn(async () => ({
        commandId: 'cmd-1',
        result: { kind: 'success' as const, text: 'Goal\nStatus: active\nActivation: disarmed' },
      })),
      getGoal: vi.fn(),
    };
    const { host } = makeHost(client, {
      isLiveDshSession: vi.fn(() => false),
    });

    const result = await dispatchGoalCommand(host, {
      sessionId: 'cw-1',
      command: '/goal status',
    });

    expect(client.getGoal).not.toHaveBeenCalled();
    expect(result.message).toContain('Status: active');
    expect(result.goal?.activation).toBe(CoworkGoalActivation.Disarmed);
  });

  test('supports complete and clear actions via goals/* RPCs', async () => {
    const client: Partial<DshTypertClient> = {
      completeGoal: vi.fn(async () => ({
        id: 'goal-1',
        revision: 3,
        objective: 'Ship release',
        phase: 'complete' as const,
        maxGoalRounds: 20,
        roundsStarted: 3,
        createdAt: 100,
        updatedAt: 400,
        activation: 'disarmed' as const,
      })),
      clearGoal: vi.fn(async () => ({ id: 'goal-1', revision: 4 })),
    };
    const { host } = makeHost(client);

    const completed = await dispatchGoalAction(host, {
      sessionId: 'cw-1',
      action: CoworkGoalActionKind.Complete,
      ref: { id: 'goal-1', revision: 2 },
    });
    expect(completed.goal?.status).toBe(CoworkGoalStatus.Complete);

    const cleared = await dispatchGoalAction(host, {
      sessionId: 'cw-1',
      action: CoworkGoalActionKind.Clear,
      ref: { id: 'goal-1', revision: 3 },
    });
    expect(cleared.goal).toBeNull();
  });
});
