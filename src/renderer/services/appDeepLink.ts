import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../../shared/featureFlags';
import { normalizeSettingsTab, type SettingsTab, SettingsTabId } from '../components/settings/settingsTabs';
import { MainView } from '../types/navigation';

/**
 * In-app links that ads (and other server-configured entries) can use instead of a web URL:
 *   lobsterai://settings/<tab>            opens Settings on that tab
 *   lobsterai://view/<view>               switches the main view
 *   lobsterai://view/cowork?model=<id>    starts a new task and switches to that server model
 * Banners targeting view/cowork may also carry a separate `prefillPrompt` field so long prompts
 * are not constrained by link_url length limits.
 * They are handled in the renderer; the OS-level lobsterai:// protocol still only serves auth callbacks.
 */
export const RemoteControlDeepLink = 'remoteControl' as const;

export const AppDeepLinkEvent = {
  Navigate: 'app:deepLinkNavigate',
} as const;

export const AppDeepLinkCoworkQueryParam = {
  Model: 'model',
} as const;

export const APP_DEEP_LINK_MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

const SETTINGS_TABS: readonly SettingsTab[] = Object.values(SettingsTabId);

const MAIN_VIEWS: readonly MainView[] = Object.values(MainView).filter(
  (view) => view !== MainView.PluginPanel,
);

export interface AppDeepLinkOptions {
  prefillPrompt?: string | null;
}

export type AppDeepLinkTarget =
  | { kind: typeof RemoteControlDeepLink }
  | { kind: 'settings'; tab: SettingsTab }
  | { kind: 'view'; view: MainView; modelId?: string; prefillPrompt?: string };

/** i18n keys of the names users know these destinations by (settings tab titles, sidebar entries). */
const SETTINGS_LABEL_KEY = 'settings';
const SETTINGS_TAB_LABEL_KEYS: Record<SettingsTab, string> = {
  [SettingsTabId.General]: 'general',
  [SettingsTabId.Appearance]: 'appearance',
  [SettingsTabId.DesktopCompanion]: 'desktopCompanionTitle',
  [SettingsTabId.CoworkAgentEngine]: 'coworkAgentEngine',
  [SettingsTabId.Model]: 'settingsCustomModel',
  [SettingsTabId.Im]: 'imBot',
  [SettingsTabId.RemoteDevices]: 'remoteDeviceManagement',
  [SettingsTabId.BrowserWebAccess]: 'browserWebAccessTab',
  [SettingsTabId.Email]: 'emailTab',
  [SettingsTabId.CoworkMemory]: 'coworkMemoryTitle',
  [SettingsTabId.CoworkDreaming]: 'coworkMemoryTabDreaming',
  [SettingsTabId.Plugins]: 'pluginsTab',
  [SettingsTabId.DataPrivacy]: 'dataPrivacyTab',
  [SettingsTabId.Experimental]: 'experimentalTab',
  [SettingsTabId.Shortcuts]: 'shortcuts',
  [SettingsTabId.Help]: 'helpAndFeedback',
  [SettingsTabId.About]: 'about',
};
const MAIN_VIEW_LABEL_KEYS: Record<MainView, string> = {
  [MainView.Cowork]: 'newChat',
  [MainView.Experts]: 'expertPlaza',
  [MainView.Kits]: 'kits',
  [MainView.Skills]: 'skills',
  [MainView.Connectors]: 'connectors',
  [MainView.ScheduledTasks]: 'scheduledTasks',
  [MainView.Library]: 'librarySidebarTitle',
  [MainView.PluginPanel]: 'pluginsTab',
};

/**
 * Human-readable name of a link's destination, e.g. "Expert Plaza" or "Settings · Floating Orb".
 * Shown while the destination cannot be seen yet (the engine startup screen covers the app).
 */
export const describeAppDeepLinkTarget = (
  target: AppDeepLinkTarget,
  translate: (key: string) => string,
): string => {
  if (target.kind === RemoteControlDeepLink) return translate('remoteTitle');
  if (target.kind === 'settings') {
    return `${translate(SETTINGS_LABEL_KEY)} · ${translate(SETTINGS_TAB_LABEL_KEYS[target.tab])}`;
  }
  return translate(MAIN_VIEW_LABEL_KEYS[target.view]);
};

const DEEP_LINK_PATTERN = /^lobsterai:\/\/([a-z]+)\/([A-Za-z]+)\/?$/;
const COWORK_BASE_PATTERN = /^lobsterai:\/\/view\/cowork\/?$/;

const parseCoworkQuery = (query: string): { modelId: string } | null => {
  if (!query) return null;
  const pairs = query.split('&');
  let modelId: string | undefined;
  for (const pair of pairs) {
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) return null;
    const key = pair.slice(0, eqIndex);
    const rawValue = pair.slice(eqIndex + 1);
    if (key !== AppDeepLinkCoworkQueryParam.Model || modelId !== undefined || !rawValue || rawValue.includes('+')) {
      return null;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawValue);
    } catch {
      return null;
    }
    if (!APP_DEEP_LINK_MODEL_ID_PATTERN.test(decoded)) {
      return null;
    }
    modelId = decoded;
  }
  return modelId ? { modelId } : null;
};

export const isDisabledRemoteLink = (url: string): boolean => {
  if (ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC) return false;
  const match = DEEP_LINK_PATTERN.exec(url.trim());
  return match?.[1] === 'settings' && (match[2] === RemoteControlDeepLink || match[2] === SettingsTabId.RemoteDevices);
};

export const isAppDeepLink = (url: string): boolean => /^lobsterai:\/\//i.test(url.trim());

/** Returns null for web URLs and for in-app links this client version does not know. */
export const parseAppDeepLink = (
  url: string,
  options?: AppDeepLinkOptions,
): AppDeepLinkTarget | null => {
  const trimmed = url.trim();
  if (!trimmed || trimmed.includes('#') || isDisabledRemoteLink(trimmed)) return null;

  const normalizedPrompt = typeof options?.prefillPrompt === 'string' && options.prefillPrompt.trim().length > 0
    ? options.prefillPrompt.trim()
    : undefined;

  const queryIndex = trimmed.indexOf('?');
  if (queryIndex >= 0) {
    const base = trimmed.slice(0, queryIndex);
    const query = trimmed.slice(queryIndex + 1);
    if (!COWORK_BASE_PATTERN.test(base)) return null;
    const parsedQuery = parseCoworkQuery(query);
    if (!parsedQuery) return null;
    return {
      kind: 'view',
      view: MainView.Cowork,
      modelId: parsedQuery.modelId,
      ...(normalizedPrompt ? { prefillPrompt: normalizedPrompt } : {}),
    };
  }

  const match = DEEP_LINK_PATTERN.exec(trimmed);
  if (!match) return null;
  const [, kind, target] = match;
  if (kind === 'settings') {
    if (target === RemoteControlDeepLink) return { kind: RemoteControlDeepLink };
    const tab = SETTINGS_TABS.find(item => item === target);
    return tab ? { kind: 'settings', tab: normalizeSettingsTab(tab) } : null;
  }
  if (kind === 'view') {
    const view = MAIN_VIEWS.find(item => item === target);
    if (!view) return null;
    if (view === MainView.Cowork && normalizedPrompt) {
      return { kind: 'view', view, prefillPrompt: normalizedPrompt };
    }
    return { kind: 'view', view };
  }
  return null;
};

/**
 * Navigates inside the app when `url` is a known in-app link.
 * Returns false for anything else so callers can fall back to opening a web URL.
 */
export const openAppDeepLink = (url: string, options?: AppDeepLinkOptions): boolean => {
  const target = parseAppDeepLink(url, options);
  if (!target) return false;
  window.dispatchEvent(new CustomEvent<AppDeepLinkTarget>(AppDeepLinkEvent.Navigate, { detail: target }));
  return true;
};
