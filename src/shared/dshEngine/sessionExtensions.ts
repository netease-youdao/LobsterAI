// Cross-process constants and contracts for DSH session-level plugin extensions
// (conversation views, right-sidebar tabs, and session header actions).

export const SessionExtensionKind = {
  ConversationView: 'conversation-view',
  RightSidebarTab: 'right-sidebar-tab',
  HeaderActionGroup: 'header-action-group',
} as const;
export type SessionExtensionKind =
  typeof SessionExtensionKind[keyof typeof SessionExtensionKind];

export const BuiltinSessionViewId = {
  Chat: 'chat',
  Trajectory: 'trajectory',
} as const;
export type BuiltinSessionViewId =
  typeof BuiltinSessionViewId[keyof typeof BuiltinSessionViewId];

export const DSH_SESSION_VIEW_PANEL_KIND = 'session-view';

// Older desktop profiles can still have the experimental inspector in their pins and catalog.
export const RETIRED_STATS_VIEW_ID = 'stats';
export const DSH_CONTEXT_PLUGIN = 'dsh-context';
export const DshContextViewId = { Context: 'context', Fleet: 'fleet' } as const;

export function isDshContextView(id: string): boolean {
  return id === DshContextViewId.Context || id === DshContextViewId.Fleet;
}

export const SessionExtensionIpc = {
  List: 'dshHost:sessionExtensions:list',
  Changed: 'dshHost:sessionExtensions:changed',
  RuntimeCatalog: 'dshHost:sessionExtensions:runtimeCatalog',
} as const;
export type SessionExtensionIpc =
  typeof SessionExtensionIpc[keyof typeof SessionExtensionIpc];

export const SessionViewReadyState = {
  Loading: 'loading',
  Slow: 'slow',
  Ready: 'ready',
  Missing: 'missing',
  Error: 'error',
} as const;
export type SessionViewReadyState =
  typeof SessionViewReadyState[keyof typeof SessionViewReadyState];

export const SessionExtensionUiEvent = {
  SettingsChanged: 'dsh:sessionExtensionSettingsChanged',
  OpenSettings: 'dsh:openSessionExtensionSettings',
} as const;
export type SessionExtensionUiEvent =
  typeof SessionExtensionUiEvent[keyof typeof SessionExtensionUiEvent];

export const DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY = 'dsh.plugins.sessionExtensionSettings';
export const DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY = 'dsh.plugins.sessionExtensionRuntimeCache';
export const MAX_PINNED_SESSION_VIEWS = 2;
export const UNATTRIBUTED_HEADER_ACTIONS_ID = 'dsh-plugin-header-actions';
export const SESSION_EXTENSION_ID_PATTERN = /^[\w@][\w@./-]{0,159}$/;

export function isValidSessionExtensionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_EXTENSION_ID_PATTERN.test(value);
}

export const SESSION_CONTEXT_TAB = DSH_CONTEXT_PLUGIN;
// Only the read-only explorer is granted access to the current workspace.
export const BETTER_SIDEBAR_PREFIX = 'dsh-better-sidebar:';
export const BETTER_SIDEBAR_FILES = BETTER_SIDEBAR_PREFIX + 'files';

// The product sidebar grants Better Sidebar read-only file access only.
export function isPreviewSidebarTab(id: string): boolean {
  return !id.startsWith(BETTER_SIDEBAR_PREFIX) || id === BETTER_SIDEBAR_FILES;
}

// Scoped packages and DSH plugins can qualify a pane id with their namespace.
// A colon is never accepted in conversation ids or as a generic URL scheme.
const QUALIFIED_PANE_ID = /^(?:@[a-z0-9][\w.-]*\/|dsh-)[a-z0-9][\w.-]*:[a-z0-9][\w-]*$/i;

export function isValidSidebarTabId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 160
    && (SESSION_EXTENSION_ID_PATTERN.test(value) || QUALIFIED_PANE_ID.test(value));
}

export type SessionExtensionLocale = 'zh' | 'en';

export interface LocalizedLabelMap {
  zh?: string;
  en?: string;
}

export interface StaticConversationViewMeta {
  id: string;
  label?: LocalizedLabelMap;
  order?: number;
}

export interface StaticRightSidebarTabMeta {
  id: string;
  kind?: string;
  label?: LocalizedLabelMap;
}

export interface DshPluginSessionCapabilities {
  conversationViews?: StaticConversationViewMeta[];
  rightSidebarTabs?: StaticRightSidebarTabMeta[];
  hasHeaderActions?: boolean;
  hasWorkbenchFeatures?: boolean;
}

export interface RuntimeSessionViewEntry {
  id: string;
  label: string;
  order: number;
}

export interface RuntimeSidebarTabEntry {
  id: string;
  kind: string;
  title: string;
}

export interface RuntimeSessionCatalogPayload {
  locale?: SessionExtensionLocale;
  views: RuntimeSessionViewEntry[];
  tabs: RuntimeSidebarTabEntry[];
  headerActionCount: number;
  /** True when the sender had access to `sidebarRightTabs` (e.g. workbench client). */
  hasTabsInfo: boolean;
}

export interface SessionExtensionItem {
  id: string;
  kind: SessionExtensionKind;
  label: string;
  localizedLabel?: LocalizedLabelMap;
  pluginName?: string;
  pluginTitle?: LocalizedLabelMap;
  builtin: boolean;
  order: number;
  targetKey?: string;
  verifiedAtRuntime: boolean;
}

// Match the default conversation.view contribution in dsh-client-ui-trajectory.
export const DSH_TRAJECTORY_VIEW: SessionExtensionItem = {
  id: BuiltinSessionViewId.Trajectory,
  kind: SessionExtensionKind.ConversationView,
  label: 'Trajectory',
  localizedLabel: { en: 'Trajectory', zh: '轨迹' },
  builtin: true,
  order: 10,
  targetKey: BuiltinSessionViewId.Trajectory,
  verifiedAtRuntime: true,
};

export interface SessionExtensionCatalogSnapshot {
  version: number;
  runtimeVersion: string;
  pluginsFingerprint: string;
  items: SessionExtensionItem[];
  hasWorkbenchFeatures: boolean;
  runtimeCalibrated: boolean;
  /** An enabled conversation plugin needs its first live registration report. */
  needsSessionViewDiscovery?: boolean;
  /** True when built from pre-boot fallback metadata before live DSH host plugins load. */
  provisional?: boolean;
}

export interface DshSessionExtensionSettings {
  enabled: boolean;
  builtinViews: {
    trajectory: boolean;
  };
  pinnedViewIds: string[];
  alwaysShowWorkbench: boolean;
}

export const DEFAULT_DSH_SESSION_EXTENSION_SETTINGS: DshSessionExtensionSettings = {
  enabled: true,
  builtinViews: {
    trajectory: true,
  },
  pinnedViewIds: [],
  alwaysShowWorkbench: false,
};

export const EMPTY_SESSION_EXTENSION_CATALOG: SessionExtensionCatalogSnapshot = {
  version: 0,
  runtimeVersion: '',
  pluginsFingerprint: '',
  items: [],
  hasWorkbenchFeatures: false,
  runtimeCalibrated: false,
};
