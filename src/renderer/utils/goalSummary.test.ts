import { describe, expect, test, vi } from 'vitest';

import { type CoworkGoal,CoworkGoalStatus } from '../../shared/cowork/goal';
import { getGoalStatusToast } from './goalSummary';

vi.mock('../services/i18n', () => ({
  i18nService: { t: (key: string) => key === 'coworkGoalRoundsProgress' ? '{current}/{max}' : '已完成' },
}));

const goal: CoworkGoal = {
  id: 'goal-1', status: CoworkGoalStatus.Complete, objective: '颜色统计',
  tokensUsed: 0, createdAt: 1, updatedAt: 2, continuationTurns: 3, maxGoalRounds: 8,
};

describe('goal status feedback', () => {
  test('shows status and actual round count first', () => {
    expect(getGoalStatusToast(goal)).toBe('已完成 · 3/8 · 颜色统计');
  });
  test('collapses whitespace and truncates the preview without modifying the stored objective', () => {
    const objective = '测试\n   ' + '🦞'.repeat(70);
    const long = { ...goal, objective };
    expect(getGoalStatusToast(long)).toBe('已完成 · 3/8 · 测试 ' + '🦞'.repeat(56) + '…');
    expect(long.objective).toBe(objective);
  });
});
