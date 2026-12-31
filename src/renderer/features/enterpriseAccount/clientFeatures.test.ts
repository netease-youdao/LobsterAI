import { describe, expect, test } from 'vitest';

import { ClientFeature, normalizeClientFeaturePolicy } from '../../../shared/enterpriseAccount/clientFeatures';
import { filterVisibleSettingsTabs, SETTINGS_TAB_ORDER, SettingsTabId } from '../../components/settings/settingsTabs';
import { SKILLS_CONNECTORS_SECTION_ORDER } from '../../components/skillsAndConnectors/sections';
import { MainView } from '../../types/navigation';
import { clientVisibility } from './clientFeatures';

describe('enterprise client visibility', () => {
  test('ignores unknown keys and cannot hide Cowork or dynamic panels', () => {
    const policy = normalizeClientFeaturePolicy({ hiddenKeys: [
      'nav.newTask', 'future.key', ClientFeature.Library, ClientFeature.Library, ClientFeature.Experts,
    ] });
    expect(policy?.hiddenKeys).toEqual([ClientFeature.Library, ClientFeature.Experts]);
    expect(normalizeClientFeaturePolicy({ hiddenKeys: [false] })).toBeUndefined();
    const visibility = clientVisibility(policy);
    expect(visibility.resolve(MainView.Library)).toBe(MainView.Cowork);
    expect(visibility.resolve(MainView.Experts)).toBe(MainView.Cowork);
    expect(visibility.resolve(MainView.PluginPanel)).toBe(MainView.PluginPanel);
    expect(clientVisibility().allows(MainView.Library)).toBe(true);
  });

  test.each([0, 1, 2, 3, 4, 5, 6, 7])('resolves the first visible section for mask %i', mask => {
    const views = [MainView.Kits, MainView.Skills, MainView.Connectors];
    const keys = [ClientFeature.Kits, ClientFeature.Skills, ClientFeature.Connectors];
    const visible = (_: unknown, index: number) => !(mask & (1 << index));
    const state = clientVisibility({ hiddenKeys: keys.filter((key, i) => !visible(key, i)) });
    expect(state.sections).toEqual(SKILLS_CONNECTORS_SECTION_ORDER.filter(visible));
    const fallback = views.filter(visible)[0] ?? MainView.Cowork;
    views.forEach((view, i) => {
      expect(state.allows(view)).toBe(visible(view, i));
      expect(state.resolve(view)).toBe(visible(view, i) ? view : fallback);
    });
  });

  test('preserves manifest restrictions, help and about when all managed settings are hidden', () => {
    const state = clientVisibility({ hiddenKeys: Object.values(ClientFeature) });
    const tabs = new Map(SETTINGS_TAB_ORDER.map(key => [key, { key }]));
    expect(filterVisibleSettingsTabs(tabs, state.settings).map(tab => tab.key))
      .toEqual([SettingsTabId.Help, SettingsTabId.About]);
    const ui = { skills: 'readonly', 'settings.help': 'hide', ...state.settings };
    expect(filterVisibleSettingsTabs(tabs, ui)).toEqual([{ key: SettingsTabId.About }]);
    expect(ui.skills).toBe('readonly');
    expect(state.resolve(MainView.ScheduledTasks)).toBe(MainView.Cowork);
  });
});
