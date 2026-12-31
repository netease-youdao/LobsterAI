import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../../../shared/featureFlags';
export const SettingsTabId = {
  General: 'general',
  Appearance: 'appearance',
  DesktopCompanion: 'desktopCompanion',
  Shortcuts: 'shortcuts',
  CoworkAgentEngine: 'coworkAgentEngine',
  Model: 'model',
  CoworkMemory: 'coworkMemory',
  CoworkDreaming: 'coworkDreaming',
  BrowserWebAccess: 'browserWebAccess',
  Im: 'im',
  RemoteDevices: 'remoteDevices',
  Email: 'email',
  Plugins: 'plugins',
  DataPrivacy: 'dataPrivacy',
  Experimental: 'experimental',
  Help: 'help',
  About: 'about',
} as const;

export type SettingsTab = (typeof SettingsTabId)[keyof typeof SettingsTabId];

/** Curated flat order for the Settings sidebar. */
export const SETTINGS_TAB_ORDER: readonly SettingsTab[] = [
  SettingsTabId.General,
  SettingsTabId.Appearance,
  SettingsTabId.DesktopCompanion,
  SettingsTabId.Model,
  SettingsTabId.Im,
  ...(ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC ? [SettingsTabId.RemoteDevices] : []),
  SettingsTabId.BrowserWebAccess,
  SettingsTabId.CoworkMemory,
  SettingsTabId.Email,
  SettingsTabId.Plugins,
  SettingsTabId.Experimental,
  SettingsTabId.Shortcuts,
  SettingsTabId.DataPrivacy,
  SettingsTabId.Help,
  SettingsTabId.About,
];

// Only legacy OpenClaw-only tabs are retired. Keep `'email'` active because it
// configures the bundled `imap-smtp-email` skill (`EmailSkillConfig`), separate
// from the retired IM Email bot channel (`im_config.email`).
export const RETIRED_SETTINGS_TABS: ReadonlySet<SettingsTab> = new Set<SettingsTab>([
  SettingsTabId.CoworkAgentEngine,
  SettingsTabId.CoworkDreaming,
]);

export const normalizeSettingsTab = (tab?: SettingsTab): SettingsTab => (
  !tab || RETIRED_SETTINGS_TABS.has(tab) || (!ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC && tab === SettingsTabId.RemoteDevices) ? SettingsTabId.General : tab
);

// Opening settings may fall back to the first available tab. A link to a hidden tab is ignored.
export function settingsTabTarget(tab?: SettingsTab, ui?: Record<string, string>): SettingsTab | undefined {
  const target = tab && normalizeSettingsTab(tab);
  return SETTINGS_TAB_ORDER.find(key => (!target || target === key) && ui?.[`settings.${key}`] !== 'hide');
}

export const filterVisibleSettingsTabs = <T extends { key: SettingsTab }>(
  tabsByKey: ReadonlyMap<SettingsTab, T>,
  enterpriseUi?: Record<string, string>,
): T[] => (
  SETTINGS_TAB_ORDER
    .filter((tabId) => enterpriseUi?.[`settings.${tabId}`] !== 'hide')
    .map((tabId) => tabsByKey.get(tabId))
    .filter((tab): tab is T => tab !== undefined)
);
