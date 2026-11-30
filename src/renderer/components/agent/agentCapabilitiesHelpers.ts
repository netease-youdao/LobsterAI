export const AgentCapabilitiesSummaryKind = {
  CustomSelectedCount: 'custom-selected-count',
  MainGlobalStats: 'main-global-stats',
  MainGlobalSkillsOnly: 'main-global-skills-only',
  MainGlobalEmpty: 'main-global-empty',
  GlobalStats: 'global-stats',
  GlobalSkillsOnly: 'global-skills-only',
  GlobalEmpty: 'global-empty',
} as const;

export type AgentCapabilitiesSummaryKind =
  typeof AgentCapabilitiesSummaryKind[keyof typeof AgentCapabilitiesSummaryKind];

export interface AgentCapabilitiesSummary {
  kind: AgentCapabilitiesSummaryKind;
  selectedSkillCount: number;
  enabledSkillCount: number;
  enabledMcpCount: number;
}

export function resolveEffectiveAgentSkillIds(input: {
  isMainAgent: boolean;
  restrictSkills: boolean;
  skillIds: readonly string[];
}): string[] {
  return !input.isMainAgent && input.restrictSkills ? [...input.skillIds] : [];
}

/**
 * The main agent always inherits all globally enabled skills. Normalize any
 * legacy `skill_ids` persisted for `main` (e.g. from an older OpenClaw profile)
 * to `[]` so opening and closing main-agent settings does not trigger a false
 * unsaved-changes confirmation.
 */
export function resolveInitialAgentSkillIds(input: {
  isMainAgent: boolean;
  loadedSkillIds: readonly string[];
}): string[] {
  return input.isMainAgent ? [] : [...input.loadedSkillIds];
}

export function hasAgentSkillIdsChanged(input: {
  isMainAgent: boolean;
  initialSkillIds: readonly string[];
  effectiveSkillIds: readonly string[];
}): boolean {
  if (input.isMainAgent) return false;
  if (input.effectiveSkillIds.length !== input.initialSkillIds.length) {
    return true;
  }
  return input.effectiveSkillIds.some((id, idx) => id !== input.initialSkillIds[idx]);
}

export function resolveAgentCapabilitiesSummary(input: {
  isMainAgent: boolean;
  restrictSkills: boolean;
  selectedSkillCount: number;
  enabledSkillCount: number;
  enabledMcpCount: number;
}): AgentCapabilitiesSummary {
  const {
    isMainAgent,
    restrictSkills,
    selectedSkillCount,
    enabledSkillCount,
    enabledMcpCount,
  } = input;

  if (!isMainAgent && restrictSkills && selectedSkillCount > 0) {
    return {
      kind: AgentCapabilitiesSummaryKind.CustomSelectedCount,
      selectedSkillCount,
      enabledSkillCount,
      enabledMcpCount,
    };
  }

  if (isMainAgent) {
    if (enabledMcpCount > 0) {
      return {
        kind: AgentCapabilitiesSummaryKind.MainGlobalStats,
        selectedSkillCount,
        enabledSkillCount,
        enabledMcpCount,
      };
    }
    if (enabledSkillCount > 0) {
      return {
        kind: AgentCapabilitiesSummaryKind.MainGlobalSkillsOnly,
        selectedSkillCount,
        enabledSkillCount,
        enabledMcpCount,
      };
    }
    return {
      kind: AgentCapabilitiesSummaryKind.MainGlobalEmpty,
      selectedSkillCount,
      enabledSkillCount,
      enabledMcpCount,
    };
  }

  if (enabledMcpCount > 0) {
    return {
      kind: AgentCapabilitiesSummaryKind.GlobalStats,
      selectedSkillCount,
      enabledSkillCount,
      enabledMcpCount,
    };
  }
  if (enabledSkillCount > 0) {
    return {
      kind: AgentCapabilitiesSummaryKind.GlobalSkillsOnly,
      selectedSkillCount,
      enabledSkillCount,
      enabledMcpCount,
    };
  }
  return {
    kind: AgentCapabilitiesSummaryKind.GlobalEmpty,
    selectedSkillCount,
    enabledSkillCount,
    enabledMcpCount,
  };
}
