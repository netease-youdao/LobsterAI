import { describe, expect, test } from 'vitest';

import {
  AgentCapabilitiesSummaryKind,
  hasAgentSkillIdsChanged,
  resolveAgentCapabilitiesSummary,
  resolveEffectiveAgentSkillIds,
  resolveInitialAgentSkillIds,
} from './agentCapabilitiesHelpers';

describe('agentCapabilitiesHelpers', () => {
  test('ignores legacy main-agent skillIds so opening settings is never dirty', () => {
    const initialSkillIds = resolveInitialAgentSkillIds({
      isMainAgent: true,
      loadedSkillIds: ['docx', 'xlsx'],
    });
    const effectiveSkillIds = resolveEffectiveAgentSkillIds({
      isMainAgent: true,
      restrictSkills: true,
      skillIds: ['docx', 'xlsx'],
    });

    expect(initialSkillIds).toEqual([]);
    expect(effectiveSkillIds).toEqual([]);
    expect(
      hasAgentSkillIdsChanged({
        isMainAgent: true,
        initialSkillIds: ['docx'],
        effectiveSkillIds: [],
      }),
    ).toBe(false);
  });

  test('tracks custom-agent skill allowlist and dirty state accurately', () => {
    const initialSkillIds = resolveInitialAgentSkillIds({
      isMainAgent: false,
      loadedSkillIds: ['docx'],
    });
    expect(initialSkillIds).toEqual(['docx']);

    expect(
      resolveEffectiveAgentSkillIds({
        isMainAgent: false,
        restrictSkills: false,
        skillIds: ['docx'],
      }),
    ).toEqual([]);

    expect(
      resolveEffectiveAgentSkillIds({
        isMainAgent: false,
        restrictSkills: true,
        skillIds: ['docx', 'pptx'],
      }),
    ).toEqual(['docx', 'pptx']);

    expect(
      hasAgentSkillIdsChanged({
        isMainAgent: false,
        initialSkillIds: ['docx'],
        effectiveSkillIds: ['docx'],
      }),
    ).toBe(false);

    expect(
      hasAgentSkillIdsChanged({
        isMainAgent: false,
        initialSkillIds: ['docx'],
        effectiveSkillIds: [],
      }),
    ).toBe(true);

    expect(
      hasAgentSkillIdsChanged({
        isMainAgent: false,
        initialSkillIds: ['docx'],
        effectiveSkillIds: ['xlsx'],
      }),
    ).toBe(true);
  });

  test('resolves explicit main-agent capability summaries for skills, MCPs, and empty state', () => {
    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: true,
        restrictSkills: true,
        selectedSkillCount: 2,
        enabledSkillCount: 9,
        enabledMcpCount: 0,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.MainGlobalSkillsOnly);

    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: true,
        restrictSkills: false,
        selectedSkillCount: 0,
        enabledSkillCount: 9,
        enabledMcpCount: 2,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.MainGlobalStats);

    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: true,
        restrictSkills: false,
        selectedSkillCount: 0,
        enabledSkillCount: 0,
        enabledMcpCount: 1,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.MainGlobalStats);

    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: true,
        restrictSkills: false,
        selectedSkillCount: 0,
        enabledSkillCount: 0,
        enabledMcpCount: 0,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.MainGlobalEmpty);
  });

  test('resolves custom-agent capability summaries across custom and global scopes', () => {
    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: false,
        restrictSkills: true,
        selectedSkillCount: 3,
        enabledSkillCount: 9,
        enabledMcpCount: 2,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.CustomSelectedCount);

    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: false,
        restrictSkills: true,
        selectedSkillCount: 0,
        enabledSkillCount: 9,
        enabledMcpCount: 0,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.GlobalSkillsOnly);

    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: false,
        restrictSkills: false,
        selectedSkillCount: 0,
        enabledSkillCount: 9,
        enabledMcpCount: 2,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.GlobalStats);

    expect(
      resolveAgentCapabilitiesSummary({
        isMainAgent: false,
        restrictSkills: false,
        selectedSkillCount: 0,
        enabledSkillCount: 0,
        enabledMcpCount: 0,
      }).kind,
    ).toBe(AgentCapabilitiesSummaryKind.GlobalEmpty);
  });
});
