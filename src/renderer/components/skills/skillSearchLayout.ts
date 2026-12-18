import { SkillTab } from './skillTabs';

export const MineEmptyGuideVariant = {
  None: 'none',
  Compact: 'compact',
  Full: 'full',
} as const;
export type MineEmptyGuideVariant =
  typeof MineEmptyGuideVariant[keyof typeof MineEmptyGuideVariant];

export interface DshPluginSkillSearchable {
  name: string;
  description: string;
  provider: string;
}

export interface InstalledSkillsLayoutInput {
  activeTab: SkillTab;
  isSearchActive: boolean;
  readOnly: boolean;
  regularSearchCount: number;
  mySkillsCount: number;
  dshPluginSkillsCount: number;
}

export interface InstalledSkillsLayoutState {
  showSearchEmptyState: boolean;
  showSearchRegularGrid: boolean;
  mineEmptyGuide: MineEmptyGuideVariant;
  showDshPluginSection: boolean;
  dshPluginSectionHasTopSpacing: boolean;
}

export function normalizeSkillSearchQuery(rawQuery: string): string {
  return rawQuery.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function filterDshPluginSkills<T extends DshPluginSkillSearchable>(
  skills: readonly T[],
  searchQuery: string,
): T[] {
  const query = normalizeSkillSearchQuery(searchQuery);
  if (!query) return [...skills];
  return skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(query)
      || skill.description.toLowerCase().includes(query)
      || skill.provider.toLowerCase().includes(query),
  );
}

export function resolveInstalledSkillsLayout(
  input: InstalledSkillsLayoutInput,
): InstalledSkillsLayoutState {
  const isInstalledTab =
    input.activeTab === SkillTab.Mine || input.activeTab === SkillTab.BuiltIn;
  const showDshPluginSection =
    ((input.activeTab === SkillTab.Mine && !input.isSearchActive)
      || (isInstalledTab && input.isSearchActive))
    && input.dshPluginSkillsCount > 0;

  const showSearchRegularGrid =
    isInstalledTab && input.isSearchActive && input.regularSearchCount > 0;
  const showSearchEmptyState =
    isInstalledTab
    && input.isSearchActive
    && input.regularSearchCount === 0
    && input.dshPluginSkillsCount === 0;

  let mineEmptyGuide: MineEmptyGuideVariant = MineEmptyGuideVariant.None;
  if (input.activeTab === SkillTab.Mine && !input.isSearchActive && input.mySkillsCount === 0) {
    if (input.dshPluginSkillsCount > 0) {
      mineEmptyGuide = input.readOnly
        ? MineEmptyGuideVariant.None
        : MineEmptyGuideVariant.Compact;
    } else {
      mineEmptyGuide = MineEmptyGuideVariant.Full;
    }
  }

  const hasContentAboveDshPlugins = input.isSearchActive
    ? showSearchRegularGrid
    : input.mySkillsCount > 0 || mineEmptyGuide !== MineEmptyGuideVariant.None;

  return {
    showSearchEmptyState,
    showSearchRegularGrid,
    mineEmptyGuide,
    showDshPluginSection,
    dshPluginSectionHasTopSpacing: showDshPluginSection && hasContentAboveDshPlugins,
  };
}
