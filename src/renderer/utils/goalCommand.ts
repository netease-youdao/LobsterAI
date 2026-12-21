import {
  type CoworkGoal,
  CoworkGoalActivation,
  CoworkGoalStatus,
} from '../../shared/cowork/goal';
import {
  GoalCommandKind,
  translateGoalCommandToDsh,
} from '../../shared/cowork/goalCommand';

const readGoalObjective = (text: string): string => {
  return text.replace(/\r\n/g, '\n').split('\n')[0]?.trim() ?? '';
};

/**
 * Compute a short-lived optimistic `CoworkGoal` update matching DSH's canonical
 * `/goal` grammar (via `translateGoalCommandToDsh`). Commands DSH does not
 * expose via `/goal` (e.g. `complete`/`done`/`block`/`blocked`) are treated by
 * DSH as objective text rather than fake status transitions.
 */
export function applyOptimisticGoalCommand(
  command: string,
  currentGoal: CoworkGoal | null | undefined,
  sessionId: string,
  now = Date.now(),
): CoworkGoal | null | undefined {
  const trimmed = command.trim();
  if (!/^\/goal(?=$|\s)/i.test(trimmed)) return undefined;

  let translated;
  try {
    translated = translateGoalCommandToDsh(trimmed, currentGoal);
  } catch {
    return undefined;
  }

  switch (translated.kind) {
    case GoalCommandKind.Show:
      return undefined;
    case GoalCommandKind.Clear:
      return null;
    case GoalCommandKind.Pause:
      if (!currentGoal) return undefined;
      return {
        ...currentGoal,
        status: CoworkGoalStatus.Paused,
        activation: CoworkGoalActivation.Disarmed,
        updatedAt: now,
        pausedAt: now,
      };
    case GoalCommandKind.Resume:
      if (!currentGoal) return undefined;
      return {
        ...currentGoal,
        status: CoworkGoalStatus.Active,
        activation: CoworkGoalActivation.Armed,
        updatedAt: now,
      };
    case GoalCommandKind.Edit: {
      const objective = readGoalObjective(translated.objective ?? '');
      if (!objective || !currentGoal) return undefined;
      return {
        ...currentGoal,
        objective,
        updatedAt: now,
      };
    }
    case GoalCommandKind.Create: {
      const objective = readGoalObjective(translated.objective ?? '');
      if (!objective) return undefined;
      return {
        id: `optimistic-goal-${sessionId}-${now}`,
        objective,
        status: CoworkGoalStatus.Active,
        activation: CoworkGoalActivation.Armed,
        createdAt: now,
        updatedAt: now,
        tokensUsed: 0,
      };
    }
  }
}
