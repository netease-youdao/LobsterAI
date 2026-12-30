import { createSelector } from '@reduxjs/toolkit';

import type { SkillPolicy, TeamInstall, TeamSkill } from '../../../shared/enterpriseAccount/skillPolicy';
import type { RootState } from '../../store';
import type { MarketplaceSkill, Skill } from '../../types/skill';

export interface TeamCard {
  skill: TeamSkill;
  installed?: TeamInstall;
  unavailable: boolean;
}

export function teamSkillCards(
  visible: TeamSkill[],
  installed: TeamInstall[],
  mine: boolean,
  query: string,
): TeamCard[] {
  const current = new Map(visible.map(s => [s.id, s]));
  const local = new Map(installed.map(s => [s.skill.id, s]));
  const search = query.trim().toLowerCase();
  return (mine ? installed.map(s => s.skill) : visible)
    .map(item => ({
      skill: current.get(item.id) ?? item,
      installed: local.get(item.id),
      unavailable: !current.has(item.id),
    }))
    .filter(({ skill }) =>
      [skill.id, skill.name, skill.description, skill.department].some(text =>
        text.toLowerCase().includes(search),
      ),
    );
}

export function allowedMarket(items: MarketplaceSkill[], policy?: SkillPolicy) {
  if (!policy?.disabledOfficialIds.length) return items;
  const disabled = new Set(policy.disabledOfficialIds);
  return items.filter(item => !disabled.has(item.id));
}

export function restricted(skill: Skill, policy?: SkillPolicy) {
  return !skill.isBuiltIn && skill.isOfficial && !!policy?.disabledOfficialIds.includes(skill.id);
}

export const selectAvailableSkills = createSelector(
  [
    (state: RootState) => state.skill.skills,
    (state: RootState) => state.enterpriseAccount.context,
  ],
  (items, context) => {
    const active = new Set(context?.teamInstalls?.map(item => item.runtimeId));
    return items.filter(item => item.isTeam ? active.has(item.id) : !restricted(item, context?.skillPolicy));
  },
);
