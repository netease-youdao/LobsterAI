import { type CoworkGoal, CoworkGoalStatus } from './goal';

export const GoalCommandKind = {
  Create: 'create',
  Edit: 'edit',
  Pause: 'pause',
  Resume: 'resume',
  Clear: 'clear',
  Show: 'show',
} as const;

export type GoalCommandKind = typeof GoalCommandKind[keyof typeof GoalCommandKind];

export interface TranslatedGoalCommand {
  kind: GoalCommandKind;
  line: string;
  objective?: string;
}

export function isGoalCommandPrompt(prompt: string): boolean {
  return /^\/goal(?=$|\s)/i.test(prompt.trim());
}

// Control commands do not carry an objective or start a normal chat turn.
export function parseGoalControlCommand(command: string): TranslatedGoalCommand | null {
  if (!isGoalCommandPrompt(command)) return null;
  const rest = command.trim().replace(/^\/goal\b/i, '').trim();
  if (!rest) {
    return { kind: GoalCommandKind.Show, line: '/goal' };
  }
  const lower = rest.toLowerCase();
  if (lower === 'status') {
    return { kind: GoalCommandKind.Show, line: '/goal' };
  }
  if (lower === 'pause') {
    return { kind: GoalCommandKind.Pause, line: '/goal pause' };
  }
  if (lower === 'resume') {
    return { kind: GoalCommandKind.Resume, line: '/goal resume' };
  }
  if (lower === 'clear') {
    return { kind: GoalCommandKind.Clear, line: '/goal clear' };
  }
  return null;
}

/**
 * Translate LobsterAI `/goal` syntax (DSH canonical grammar plus legacy
 * `start`/`create`/`set`/`status` aliases) into DSH `dsh-command-goal`'s exact
 * grammar: `/goal [<objective>|clear|edit <objective>|pause|resume]`.
 */
export function translateGoalCommandToDsh(
  command: string,
  currentGoal?: Pick<CoworkGoal, 'status'> | null,
): TranslatedGoalCommand {
  const trimmed = command.trim();
  const normalized = /^\/goal(?=$|\s)/i.test(trimmed)
    ? trimmed
    : trimmed.length > 0
      ? `/goal ${trimmed}`
      : '/goal';
  const control = parseGoalControlCommand(normalized);
  if (control) return control;
  const rest = normalized.replace(/^\/goal\b/i, '').trim();
  const subMatch = /^(start|create|set|edit)(?=$|\s)/i.exec(rest);
  const sub = subMatch?.[1]?.toLowerCase();
  const objective = sub ? rest.slice(sub.length).trim() : rest;
  if (!objective) {
    if (sub === 'edit') {
      return { kind: GoalCommandKind.Edit, line: '/goal edit' };
    }
    throw new Error('Goal objective cannot be empty');
  }

  const hasNonCompleteGoal = Boolean(currentGoal && currentGoal.status !== CoworkGoalStatus.Complete);
  if (hasNonCompleteGoal) {
    return {
      kind: GoalCommandKind.Edit,
      line: `/goal edit ${objective}`,
      objective,
    };
  }
  return {
    kind: GoalCommandKind.Create,
    line: `/goal ${objective}`,
    objective,
  };
}
