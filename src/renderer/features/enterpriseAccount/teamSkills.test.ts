import { describe, expect, it } from 'vitest';

import { normalizeSkillPolicy } from '../../../shared/enterpriseAccount/skillPolicy';
import type { EnterpriseAccountContext } from '../../../shared/enterpriseAccount/types';
import { SkillTab, skillTabsForTeam } from '../../components/skills/skillTabs';
import type { MarketplaceSkill, Skill } from '../../types/skill';
import reducer, { changeTeamInstall, setEnterpriseAccountContext } from './enterpriseAccountSlice';
import { allowedMarket, restricted, teamSkillCards } from './teamSkills';

const skill = {
  id: 'a',
  name: 'Report',
  description: 'Monthly',
  version: '1.0',
  department: 'Finance',
};
const policy = normalizeSkillPolicy({
  disabledOfficialIds: ['a'],
  teamSkills: [skill],
})!;
function context(enterpriseId: number, memberId = 1, teamSkills = [skill]) {
  return setEnterpriseAccountContext({
    enterpriseId,
    memberId,
    skillPolicy: { ...policy, teamSkills },
  } as EnterpriseAccountContext);
}

describe('enterprise skill controls', () => {
  it('preserves the personal catalog and keeps built-ins separate from marketplace entries', () => {
    const catalog = [skill, { ...skill, id: 'b' }] as unknown as MarketplaceSkill[];
    expect(allowedMarket(catalog, policy).map(s => s.id)).toEqual(['b']);
    expect(allowedMarket(catalog)).toHaveLength(2);
    expect(restricted({ id: 'a', isOfficial: true } as Skill, policy)).toBe(true);
    expect(restricted({ id: 'a', isBuiltIn: true, isOfficial: true } as Skill, policy)).toBe(false);
    expect(restricted({ id: 'a', isOfficial: false } as Skill, policy)).toBe(false);
  });

  it('normalizes metadata without credentials and hides unavailable entries', () => {
    const data = normalizeSkillPolicy({
      teamSkills: [
        { ...skill, url: 'private' },
        skill,
        { ...skill, id: 'b', visible: false },
        { ...skill, id: 'c', enabled: false },
        {},
        null,
      ],
    });
    expect(data?.teamSkills).toEqual([skill]);
    expect(normalizeSkillPolicy(null)).toBeUndefined();
  });

  it('keeps the team tab independent of filtered search hits', () => {
    expect(skillTabsForTeam(0)).not.toContain(SkillTab.Team);
    expect(skillTabsForTeam(1)[1]).toBe(SkillTab.Team);
    expect(teamSkillCards([skill], [], false, 'missing')).toHaveLength(0);
    expect(teamSkillCards([skill], [], false, 'FINANCE')).toHaveLength(1);
  });

  it('isolates members and teams and retains disabled status on upgrade and revocation', () => {
    let state = reducer(undefined, context(1));
    const install = changeTeamInstall({ id: 'a', upgrade: true });
    state = reducer(state, install);
    expect(reducer(state, context(2)).teamInstalls).toEqual([]);
    expect(reducer(state, context(1, 2)).teamInstalls).toEqual([]);
    state = reducer(state, changeTeamInstall({ id: 'a', enabled: false }));
    state = reducer(state, context(1, 1, [{ ...skill, version: '2.0' }]));
    state = reducer(state, install);
    expect(state.teamInstalls[0]).toMatchObject({ enabled: false, skill: { version: '2.0' } });
    state = reducer(state, context(1, 1, []));
    expect(teamSkillCards([], state.teamInstalls, true, '')[0].unavailable).toBe(true);
    expect(
      reducer(state, changeTeamInstall({ id: 'a', enabled: true })).teamInstalls[0].enabled,
    ).toBe(false);
    expect(reducer(state, changeTeamInstall({ id: 'a' })).teamInstalls).toEqual([]);
  });
});
