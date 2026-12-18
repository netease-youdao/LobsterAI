import { describe, expect, test } from 'vitest';

import {
  type CoworkGoal,
  CoworkGoalStatus,
} from '../../shared/cowork/goal';
import { applyOptimisticGoalCommand } from './goalCommand';

describe('applyOptimisticGoalCommand', () => {
  test('creates an optimistic active goal from start command', () => {
    const goal = applyOptimisticGoalCommand('/goal start Ship the page', null, 'session-1', 1000);
    expect(goal).toMatchObject({
      id: 'optimistic-goal-session-1-1000',
      objective: 'Ship the page',
      status: CoworkGoalStatus.Active,
      createdAt: 1000,
      updatedAt: 1000,
      tokensUsed: 0,
    });
  });

  test('uses only first command line as optimistic objective', () => {
    const goal = applyOptimisticGoalCommand('/goal set Ship the page\n\n文件: /tmp/a.md', null, 'session-1', 1000);
    expect(goal?.objective).toBe('Ship the page');
  });

  test('updates status for pause and resume', () => {
    const currentGoal: CoworkGoal = {
      id: 'goal-1',
      objective: 'Ship',
      status: CoworkGoalStatus.Active,
      createdAt: 1000,
      updatedAt: 1000,
      tokensUsed: 42,
    };
    expect(applyOptimisticGoalCommand('/goal pause', currentGoal, 'session-1', 2000)).toMatchObject({
      status: CoworkGoalStatus.Paused,
      pausedAt: 2000,
      tokensUsed: 42,
    });
    expect(applyOptimisticGoalCommand('/goal resume', currentGoal, 'session-1', 3000)).toMatchObject({
      status: CoworkGoalStatus.Active,
      updatedAt: 3000,
    });
  });

  test('clears goal for clear command', () => {
    expect(applyOptimisticGoalCommand('/goal clear', null, 'session-1', 1000)).toBeNull();
  });

  test('treats non-DSH done/complete/block tokens as objective text and ignores status', () => {
    const currentGoal: CoworkGoal = {
      id: 'goal-1',
      objective: 'Ship',
      status: CoworkGoalStatus.Active,
      createdAt: 1000,
      updatedAt: 1000,
      tokensUsed: 42,
    };
    expect(applyOptimisticGoalCommand('/goal done', currentGoal, 'session-1', 2000)).toMatchObject({
      status: CoworkGoalStatus.Active,
      objective: 'done',
    });
    expect(applyOptimisticGoalCommand('/goal complete', null, 'session-1', 2000)).toMatchObject({
      status: CoworkGoalStatus.Active,
      objective: 'complete',
    });
    expect(applyOptimisticGoalCommand('/goal blocked', currentGoal, 'session-1', 2000)).toMatchObject({
      status: CoworkGoalStatus.Active,
      objective: 'blocked',
    });
    expect(applyOptimisticGoalCommand('/goal status', currentGoal, 'session-1', 3000)).toBeUndefined();
    expect(applyOptimisticGoalCommand('/goal', currentGoal, 'session-1', 3000)).toBeUndefined();
  });

  test('ignores non-goal commands', () => {
    expect(applyOptimisticGoalCommand('hello', null, 'session-1', 1000)).toBeUndefined();
  });

  test('supports bare /goal <objective> without dropping the first word', () => {
    const goal = applyOptimisticGoalCommand('/goal Build a release checklist', null, 'session-1', 1000);
    expect(goal).toMatchObject({
      objective: 'Build a release checklist',
      status: CoworkGoalStatus.Active,
    });
  });

  test('supports /goal edit preserving non-complete status and resetting complete to active', () => {
    const pausedGoal: CoworkGoal = {
      id: 'goal-1',
      objective: 'Old objective',
      status: CoworkGoalStatus.Paused,
      createdAt: 1000,
      updatedAt: 1500,
      pausedAt: 1500,
      tokensUsed: 12,
    };
    expect(applyOptimisticGoalCommand('/goal edit Updated objective', pausedGoal, 'session-1', 2000)).toMatchObject({
      id: 'goal-1',
      objective: 'Updated objective',
      status: CoworkGoalStatus.Paused,
      updatedAt: 2000,
    });

    const completedGoal: CoworkGoal = {
      ...pausedGoal,
      status: CoworkGoalStatus.Complete,
      completedAt: 1800,
    };
    expect(applyOptimisticGoalCommand('/goal edit Next milestone', completedGoal, 'session-1', 3000)).toMatchObject({
      objective: 'Next milestone',
      status: CoworkGoalStatus.Active,
      updatedAt: 3000,
    });
  });
});
