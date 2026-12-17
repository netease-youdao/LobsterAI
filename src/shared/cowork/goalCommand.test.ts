import { describe, expect, test } from 'vitest';

import { CoworkGoalStatus } from './goal';
import {
  GoalCommandKind,
  isGoalCommandPrompt,
  parseGoalControlCommand,
  translateGoalCommandToDsh,
} from './goalCommand';

describe('goalCommand', () => {
  test('only standalone controls bypass the follow-up queue', () => {
    expect(parseGoalControlCommand('/GOAL')?.kind).toBe(GoalCommandKind.Show);
    expect(parseGoalControlCommand('/goal STATUS')?.kind).toBe(GoalCommandKind.Show);
    expect(parseGoalControlCommand(' /Goal pause ')?.kind).toBe(GoalCommandKind.Pause);
    expect(parseGoalControlCommand('/goal resume')?.kind).toBe(GoalCommandKind.Resume);
    expect(parseGoalControlCommand('/goal clear')?.kind).toBe(GoalCommandKind.Clear);
    for (const prompt of ['/goals', '/goal clear backlog', '/goal edit draft', 'pause', '/plan']) {
      expect(parseGoalControlCommand(prompt)).toBeNull();
    }
  });

  test('matches /goal command prefix only on word boundary', () => {
    expect(isGoalCommandPrompt('/goal')).toBe(true);
    expect(isGoalCommandPrompt('  /GOAL status')).toBe(true);
    expect(isGoalCommandPrompt('/goals')).toBe(false);
    expect(isGoalCommandPrompt('not a goal')).toBe(false);
  });

  test('translates canonical DSH grammar and legacy aliases', () => {
    expect(translateGoalCommandToDsh('/goal')).toEqual({ kind: GoalCommandKind.Show, line: '/goal' });
    expect(translateGoalCommandToDsh('/goal status')).toEqual({ kind: GoalCommandKind.Show, line: '/goal' });
    expect(translateGoalCommandToDsh('/goal pause')).toEqual({ kind: GoalCommandKind.Pause, line: '/goal pause' });
    expect(translateGoalCommandToDsh('/goal resume')).toEqual({ kind: GoalCommandKind.Resume, line: '/goal resume' });
    expect(translateGoalCommandToDsh('/goal clear')).toEqual({ kind: GoalCommandKind.Clear, line: '/goal clear' });
    expect(translateGoalCommandToDsh('/goal start Ship v1', null)).toEqual({
      kind: GoalCommandKind.Create,
      line: '/goal Ship v1',
      objective: 'Ship v1',
    });
    expect(translateGoalCommandToDsh('/goal create Ship v1', { status: CoworkGoalStatus.Complete })).toEqual({
      kind: GoalCommandKind.Create,
      line: '/goal Ship v1',
      objective: 'Ship v1',
    });
    expect(translateGoalCommandToDsh('/goal set Ship v2', { status: CoworkGoalStatus.Active })).toEqual({
      kind: GoalCommandKind.Edit,
      line: '/goal edit Ship v2',
      objective: 'Ship v2',
    });
  });

  test('rejects empty objective for start/create/set and leaves non-DSH words as objective', () => {
    expect(() => translateGoalCommandToDsh('/goal start')).toThrow('Goal objective cannot be empty');
    expect(() => translateGoalCommandToDsh('/goal set   ')).toThrow('Goal objective cannot be empty');
    expect(translateGoalCommandToDsh('/goal edit')).toEqual({ kind: GoalCommandKind.Edit, line: '/goal edit' });
    expect(translateGoalCommandToDsh('/goal complete', null)).toEqual({
      kind: GoalCommandKind.Create,
      line: '/goal complete',
      objective: 'complete',
    });
  });
});
