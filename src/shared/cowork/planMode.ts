export const CoworkCollaborationMode = {
  Default: 'default',
  Plan: 'plan',
} as const;

export type CoworkCollaborationMode =
  typeof CoworkCollaborationMode[keyof typeof CoworkCollaborationMode];

/** Wire shape of DSH `@deepseek-ai/dsh-plan-mode`'s `plan` session projection. */
export interface CoworkPlanState {
  active: boolean;
  /** True when a mode switch is queued for the next accepted `agent/pre-step`. */
  pending: boolean;
}

export const DEFAULT_COWORK_PLAN_STATE: Readonly<CoworkPlanState> = Object.freeze({
  active: false,
  pending: false,
});

/** Target plan mode accounting for any queued in-turn toggle (`wanted !== active`). */
export const effectivePlanModeActive = (state: CoworkPlanState | null | undefined): boolean => {
  if (!state) return false;
  return state.pending ? !state.active : state.active;
};

export const PlanSlashCommandKind = {
  Enter: 'enter',
  Exit: 'exit',
} as const;

export type PlanSlashCommandKind = typeof PlanSlashCommandKind[keyof typeof PlanSlashCommandKind];

export type ParsedPlanSlashCommand =
  | { kind: typeof PlanSlashCommandKind.Enter; message: string }
  | { kind: typeof PlanSlashCommandKind.Exit };

const PLAN_COMMAND_PREFIX_RE = /^\/plan(?=$|\s)([\s\S]*)$/i;

export const isPlanCommandPrompt = (prompt: string): boolean =>
  PLAN_COMMAND_PREFIX_RE.test(prompt.trim());

/**
 * Match DSH `@deepseek-ai/dsh-plan-mode`'s `/plan [off|message]` grammar:
 * only bare `off` leaves plan mode; `/plan offline mode` enters plan mode with that message.
 */
export const parsePlanSlashCommand = (input: string): ParsedPlanSlashCommand | null => {
  const match = PLAN_COMMAND_PREFIX_RE.exec(input.trim());
  if (!match) return null;
  const rest = (match[1] ?? '').trim();
  if (rest.toLowerCase() === 'off') {
    return { kind: PlanSlashCommandKind.Exit };
  }
  return { kind: PlanSlashCommandKind.Enter, message: rest };
};

export interface CoworkSetPlanModeResult {
  plan: CoworkPlanState;
  outcomeText?: string;
}

export interface CoworkSessionModesSnapshot {
  goal: import('./goal').CoworkGoal | null;
  plan: CoworkPlanState;
  live: boolean;
}

export const PLAN_MODE_PROMPT_MARKER = '# Plan Mode';
export const PLAN_MODE_EXECUTION_OVERRIDE_MARKER = '# Plan Mode Execution Override';

export const containsPlanModePrompt = (systemPrompt?: string): boolean =>
  Boolean(systemPrompt && /(?:^|\n)# Plan Mode(?:\r?\n|$)/.test(systemPrompt));

export const isPlanImplementationApproval = (prompt: string): boolean => {
  const normalized = prompt.trim().replace(/\s+/g, ' ');
  if (!normalized) return false;

  const chinesePatterns = [
    /(?:按照|按|依照|根据)(?:这个|该|上述|上面|前面|之前|刚才|刚才的|已有|已定)?计划(?:来)?(?:实现|执行|开发|编码|落地|开始|做)/,
    /(?:开始|直接|立即|继续)(?:按计划)?(?:实现|执行|开发|编码|落地)/,
    /(?:实现|执行|落实|落地)(?:这个|该|上述|上面|前面|之前|已有|已定)?计划/,
    /计划(?:没问题|可以|通过|确认|批准).*(?:实现|执行|开始|开发|编码|落地|做)/,
  ];
  const englishPatterns = [
    /\b(?:implement|execute|build|apply)\s+(?:the\s+|this\s+|that\s+|approved\s+|above\s+)?plan\b/i,
    /^\s*(?:please\s+)?(?:implement|execute|build)\s+it\b/i,
    /\b(?:start|begin|proceed with|go ahead with)\s+(?:the\s+)?implementation\b/i,
    /\bgo ahead(?:\s+and)?\s+(?:implement|build|execute)\b/i,
  ];
  return [...chinesePatterns, ...englishPatterns].some((pattern) => pattern.test(normalized));
};
