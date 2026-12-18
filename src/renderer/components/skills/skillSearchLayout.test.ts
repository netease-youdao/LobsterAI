import { describe, expect, test } from 'vitest';

import {
  filterDshPluginSkills,
  MineEmptyGuideVariant,
  normalizeSkillSearchQuery,
  resolveInstalledSkillsLayout,
} from './skillSearchLayout';
import { SkillTab } from './skillTabs';

describe('skillSearchLayout', () => {
  const samplePluginSkills = [
    {
      name: 'guizang-ppt-skill',
      description: '生成横向翻页网页 PPT',
      provider: 'guizang design',
    },
    {
      name: 'diagnose-windows-sandbox-acl',
      description: 'Inspect Windows ACL denials',
      provider: 'dsh-windows-acl',
    },
  ];

  test('normalizeSkillSearchQuery trims, collapses whitespace, and lowercases', () => {
    expect(normalizeSkillSearchQuery('  Guizang   Design \t ')).toBe('guizang design');
    expect(normalizeSkillSearchQuery('   ')).toBe('');
  });

  test('filterDshPluginSkills matches name, description, and provider with collapsed whitespace', () => {
    expect(filterDshPluginSkills(samplePluginSkills, '')).toHaveLength(2);
    expect(filterDshPluginSkills(samplePluginSkills, 'guizang-ppt-skill').map((s) => s.name)).toEqual([
      'guizang-ppt-skill',
    ]);
    expect(filterDshPluginSkills(samplePluginSkills, '  GUIZANG   DESIGN ')).toHaveLength(1);
    expect(filterDshPluginSkills(samplePluginSkills, '横向翻页')).toHaveLength(1);
    expect(filterDshPluginSkills(samplePluginSkills, 'nonexistent')).toEqual([]);
  });

  test('hides empty state and top margin when search matches only DSH plugin skills', () => {
    for (const activeTab of [SkillTab.Mine, SkillTab.BuiltIn]) {
      expect(
        resolveInstalledSkillsLayout({
          activeTab,
          isSearchActive: true,
          readOnly: false,
          regularSearchCount: 0,
          mySkillsCount: 0,
          dshPluginSkillsCount: 1,
        }),
      ).toEqual({
        showSearchEmptyState: false,
        showSearchRegularGrid: false,
        mineEmptyGuide: MineEmptyGuideVariant.None,
        showDshPluginSection: true,
        dshPluginSectionHasTopSpacing: false,
      });
    }
  });

  test('shows both grids with spacing when search matches regular and DSH plugin skills', () => {
    expect(
      resolveInstalledSkillsLayout({
        activeTab: SkillTab.Mine,
        isSearchActive: true,
        readOnly: false,
        regularSearchCount: 2,
        mySkillsCount: 1,
        dshPluginSkillsCount: 1,
      }),
    ).toEqual({
      showSearchEmptyState: false,
      showSearchRegularGrid: true,
      mineEmptyGuide: MineEmptyGuideVariant.None,
      showDshPluginSection: true,
      dshPluginSectionHasTopSpacing: true,
    });
  });

  test('shows empty state when search matches neither regular nor DSH plugin skills', () => {
    expect(
      resolveInstalledSkillsLayout({
        activeTab: SkillTab.Mine,
        isSearchActive: true,
        readOnly: false,
        regularSearchCount: 0,
        mySkillsCount: 0,
        dshPluginSkillsCount: 0,
      }),
    ).toEqual({
      showSearchEmptyState: true,
      showSearchRegularGrid: false,
      mineEmptyGuide: MineEmptyGuideVariant.None,
      showDshPluginSection: false,
      dshPluginSectionHasTopSpacing: false,
    });
  });

  test('uses compact Mine empty guide when DSH plugin skills exist and omits it in read-only mode', () => {
    expect(
      resolveInstalledSkillsLayout({
        activeTab: SkillTab.Mine,
        isSearchActive: false,
        readOnly: false,
        regularSearchCount: 0,
        mySkillsCount: 0,
        dshPluginSkillsCount: 5,
      }),
    ).toEqual({
      showSearchEmptyState: false,
      showSearchRegularGrid: false,
      mineEmptyGuide: MineEmptyGuideVariant.Compact,
      showDshPluginSection: true,
      dshPluginSectionHasTopSpacing: true,
    });

    expect(
      resolveInstalledSkillsLayout({
        activeTab: SkillTab.Mine,
        isSearchActive: false,
        readOnly: true,
        regularSearchCount: 0,
        mySkillsCount: 0,
        dshPluginSkillsCount: 5,
      }),
    ).toEqual({
      showSearchEmptyState: false,
      showSearchRegularGrid: false,
      mineEmptyGuide: MineEmptyGuideVariant.None,
      showDshPluginSection: true,
      dshPluginSectionHasTopSpacing: false,
    });
  });

  test('keeps full Mine empty guide when no regular and no DSH plugin skills exist', () => {
    expect(
      resolveInstalledSkillsLayout({
        activeTab: SkillTab.Mine,
        isSearchActive: false,
        readOnly: false,
        regularSearchCount: 0,
        mySkillsCount: 0,
        dshPluginSkillsCount: 0,
      }),
    ).toEqual({
      showSearchEmptyState: false,
      showSearchRegularGrid: false,
      mineEmptyGuide: MineEmptyGuideVariant.Full,
      showDshPluginSection: false,
      dshPluginSectionHasTopSpacing: false,
    });
  });
});
