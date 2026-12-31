import { describe, expect, test } from 'vitest';

import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../../../shared/featureFlags';
import {
  filterVisibleSettingsTabs,
  normalizeSettingsTab,
  RETIRED_SETTINGS_TABS,
  SETTINGS_TAB_ORDER,
  type SettingsTab,
  SettingsTabId,
  settingsTabTarget,
} from './settingsTabs';

describe('settings tab normalization', () => {
  test('keeps the email skill settings tab active while retiring OpenClaw-only tabs', () => {
    expect(RETIRED_SETTINGS_TABS.has(SettingsTabId.Email)).toBe(false);
    expect(RETIRED_SETTINGS_TABS.has(SettingsTabId.CoworkAgentEngine)).toBe(true);
    expect(RETIRED_SETTINGS_TABS.has(SettingsTabId.CoworkDreaming)).toBe(true);
  });

  test('normalizeSettingsTab keeps all active tabs unchanged', () => {
    const activeTabs: SettingsTab[] = [
      SettingsTabId.General,
      SettingsTabId.Appearance,
      SettingsTabId.DesktopCompanion,
      SettingsTabId.Shortcuts,
      SettingsTabId.Model,
      SettingsTabId.CoworkMemory,
      ...(ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? [SettingsTabId.RemoteDevices] : []),
      SettingsTabId.BrowserWebAccess,
      SettingsTabId.Im,
      SettingsTabId.Email,
      SettingsTabId.Plugins,
      SettingsTabId.DataPrivacy,
      SettingsTabId.Experimental,
      SettingsTabId.Help,
      SettingsTabId.About,
    ];
    for (const tab of activeTabs) {
      expect(normalizeSettingsTab(tab)).toBe(tab);
    }
  });

  test('normalizeSettingsTab redirects undefined and retired tabs to general', () => {
    expect(normalizeSettingsTab(SettingsTabId.RemoteDevices)).toBe(
      ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? SettingsTabId.RemoteDevices : SettingsTabId.General,
    );
    expect(normalizeSettingsTab(undefined)).toBe(SettingsTabId.General);
    expect(normalizeSettingsTab(SettingsTabId.CoworkAgentEngine)).toBe(SettingsTabId.General);
    expect(normalizeSettingsTab(SettingsTabId.CoworkDreaming)).toBe(SettingsTabId.General);
  });
});

describe('settings sidebar tab order', () => {
  const tabsByKey = new Map(SETTINGS_TAB_ORDER.map((key) => [key, { key, label: key }]));

  test('orders active tabs uniquely without retired tabs', () => {
    expect(new Set(SETTINGS_TAB_ORDER).size).toBe(SETTINGS_TAB_ORDER.length);
    for (const tabId of SETTINGS_TAB_ORDER) {
      expect(RETIRED_SETTINGS_TABS.has(tabId)).toBe(false);
    }
  });

  test('filters out tabs hidden by enterprise ui config while preserving order', () => {
    const visibleTabs = filterVisibleSettingsTabs(tabsByKey, {
      'settings.im': 'hide',
      'settings.dataPrivacy': 'hide',
    });

    expect(visibleTabs.map((tab) => tab.key)).toEqual([
      SettingsTabId.General,
      SettingsTabId.Appearance,
      SettingsTabId.DesktopCompanion,
      SettingsTabId.Model,
      ...(ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? [SettingsTabId.RemoteDevices] : []),
      SettingsTabId.BrowserWebAccess,
      SettingsTabId.CoworkMemory,
      SettingsTabId.Email,
      SettingsTabId.Plugins,
      SettingsTabId.Experimental,
      SettingsTabId.Shortcuts,
      SettingsTabId.Help,
      SettingsTabId.About,
    ]);
  });

  test('shows remote devices tab unless hidden by enterprise ui', () => {
    const enabledTabs = filterVisibleSettingsTabs(tabsByKey);
    expect(enabledTabs.map((tab) => tab.key)).toContain(SettingsTabId.RemoteDevices);
    expect(enabledTabs.findIndex((tab) => tab.key === SettingsTabId.RemoteDevices))
      .toBe(enabledTabs.findIndex((tab) => tab.key === SettingsTabId.Im) + 1);

    const hiddenByEnterprise = filterVisibleSettingsTabs(
      tabsByKey,
      { 'settings.remoteDevices': 'hide' },
    );
    expect(hiddenByEnterprise.map((tab) => tab.key)).not.toContain(SettingsTabId.RemoteDevices);
  });
});

describe('settings entry visibility', () => {
  test('distinguishes default open, direct hidden links and a fully hidden settings window', () => {
    const ui = { 'settings.general': 'hide', 'settings.appearance': 'readonly' };
    expect(settingsTabTarget()).toBe(SettingsTabId.General);
    expect(settingsTabTarget(undefined, ui)).toBe(SettingsTabId.Appearance);
    expect(settingsTabTarget(SettingsTabId.General, ui)).toBeUndefined();
    expect(settingsTabTarget(SettingsTabId.Help, ui)).toBe(SettingsTabId.Help);
    const hidden = Object.fromEntries(SETTINGS_TAB_ORDER.map(tab => [`settings.${tab}`, 'hide']));
    expect(settingsTabTarget(undefined, hidden)).toBeUndefined();
  });
});
