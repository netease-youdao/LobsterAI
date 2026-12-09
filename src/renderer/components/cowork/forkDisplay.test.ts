import { describe, expect, test } from 'vitest';

import type { CoworkMessage } from '../../types/cowork';
import {
  findForkBoundaryTurnIndex,
  formatForkParentDisplayTitle,
  isForkedSession,
} from './forkDisplay';
import type { ConversationTurn } from './messageDisplayUtils';

const makeMessage = (
  id: string,
  type: CoworkMessage['type'],
  timestamp: number,
): CoworkMessage => ({
  id,
  type,
  content: id,
  timestamp,
});

const makeTurn = (id: string, userTimestamp: number | null, assistantTimestamp?: number): ConversationTurn => ({
  id,
  userMessage: userTimestamp === null ? null : makeMessage(`${id}-u`, 'user', userTimestamp),
  assistantItems: assistantTimestamp === undefined
    ? []
    : [{ type: 'assistant', message: makeMessage(`${id}-a`, 'assistant', assistantTimestamp) }],
});

describe('forkDisplay helpers', () => {
  test('detects forked sessions from parentSessionId', () => {
    expect(isForkedSession('parent-1')).toBe(true);
    expect(isForkedSession('   ')).toBe(false);
    expect(isForkedSession(null)).toBe(false);
    expect(isForkedSession(undefined)).toBe(false);
  });

  test('normalizes parent session display titles cleanly', () => {
    expect(formatForkParentDisplayTitle('  分析网关日志  ')).toBe('分析网关日志');
    expect(formatForkParentDisplayTitle('[定时] 科技早报')).toBe('科技早报');
    expect(formatForkParentDisplayTitle('[Cron] Daily summary')).toBe('Daily summary');
    expect(formatForkParentDisplayTitle('/goal start 重构认证模块')).toBe('重构认证模块');
    expect(formatForkParentDisplayTitle('   ')).toBeNull();
    expect(formatForkParentDisplayTitle(null)).toBeNull();
  });

  test('locates fork boundary between inherited turns and post-fork turns', () => {
    const turns = [
      makeTurn('t0', 1000, 1500),
      makeTurn('t1', 2000, 2500),
      makeTurn('t2', 5000, 5500),
    ];

    expect(findForkBoundaryTurnIndex(turns, {
      parentSessionId: 'parent-1',
      forkedAt: 3000,
    })).toBe(1);
  });

  test('places fork boundary at the end when all loaded turns are inherited and no newer pages exist', () => {
    const turns = [
      makeTurn('t0', 1000, 1500),
      makeTurn('t1', 2000, 2500),
    ];

    expect(findForkBoundaryTurnIndex(turns, {
      parentSessionId: 'parent-1',
      forkedAt: 3000,
      hasNewerMessages: false,
    })).toBe(1);
  });

  test('suppresses fork boundary when window ends mid-inherited history with newer unloaded pages', () => {
    const turns = [
      makeTurn('t0', 1000, 1500),
      makeTurn('t1', 2000, 2500),
    ];

    expect(findForkBoundaryTurnIndex(turns, {
      parentSessionId: 'parent-1',
      forkedAt: 3000,
      hasNewerMessages: true,
    })).toBe(-1);
  });

  test('returns -1 for non-fork sessions or paginated tail windows containing only post-fork turns', () => {
    const postForkTurns = [
      makeTurn('t2', 5000, 5500),
      makeTurn('t3', 6000, 6500),
    ];

    expect(findForkBoundaryTurnIndex(postForkTurns, {
      parentSessionId: 'parent-1',
      forkedAt: 3000,
    })).toBe(-1);

    expect(findForkBoundaryTurnIndex(postForkTurns, {
      parentSessionId: null,
      forkedAt: 9000,
    })).toBe(-1);
  });
});
