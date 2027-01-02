import { type ProviderConfig, ProviderRegistry } from '@shared/providers';

import { LogReporterStoreKey } from '../shared/analytics/constants';
import {
  BROWSER_DISPLAY_MODE_MIGRATION_VERSION,
  type BrowserWebAccessConfig,
  defaultBrowserWebAccessConfig,
} from '../shared/browserWebAccess/constants';
import { TranscriptView } from '../shared/dshEngine/transcriptView';
import {
  defaultNotificationSettings,
  type NotificationSettings,
} from '../shared/notifications/constants';
import { RendererPreferenceKey } from '../shared/store/constants';

export const ShortcutAction = {
  NewChat: 'newChat',
  Search: 'search',
  ConversationSearch: 'conversationSearch',
  Settings: 'settings',
  SendMessage: 'sendMessage',
  ShowShortcuts: 'showShortcuts',
  FocusPrompt: 'focusPrompt',
  VoiceInput: 'voiceInput',
  StopCurrentTask: 'stopCurrentTask',
  ToggleSidebar: 'toggleSidebar',
  ToggleArtifacts: 'toggleArtifacts',
  PreviousAgent: 'previousAgent',
  NextAgent: 'nextAgent',
  ShowCurrentAgentTasks: 'showCurrentAgentTasks',
  CollapseCurrentAgentTasks: 'collapseCurrentAgentTasks',
  OpenAgentTask1: 'openAgentTask1',
  OpenAgentTask2: 'openAgentTask2',
  OpenAgentTask3: 'openAgentTask3',
  OpenAgentTask4: 'openAgentTask4',
  OpenAgentTask5: 'openAgentTask5',
  OpenAgentTask6: 'openAgentTask6',
  OpenAgentTask7: 'openAgentTask7',
  OpenAgentTask8: 'openAgentTask8',
  OpenAgentTask9: 'openAgentTask9',
  OpenCowork: 'openCowork',
  OpenScheduledTasks: 'openScheduledTasks',
  OpenKits: 'openKits',
  OpenSkills: 'openSkills',
  OpenMcp: 'openMcp',
  OpenSettingsGeneral: 'openSettingsGeneral',
  OpenSettingsAppearance: 'openSettingsAppearance',
  OpenSettingsDesktopCompanion: 'openSettingsDesktopCompanion',
  OpenSettingsAgentEngine: 'openSettingsAgentEngine',
  OpenSettingsModel: 'openSettingsModel',
  OpenSettingsIm: 'openSettingsIm',
  OpenSettingsBrowser: 'openSettingsBrowser',
  OpenSettingsEmail: 'openSettingsEmail',
  OpenSettingsMemory: 'openSettingsMemory',
  OpenSettingsDreaming: 'openSettingsDreaming',
  OpenSettingsPlugins: 'openSettingsPlugins',
  OpenSettingsDataPrivacy: 'openSettingsDataPrivacy',
  OpenSettingsShortcuts: 'openSettingsShortcuts',
  OpenSettingsAbout: 'openSettingsAbout',
} as const;

export type ShortcutAction = typeof ShortcutAction[keyof typeof ShortcutAction];

export type ShortcutConfig = Record<ShortcutAction, string> & {
  [key: string]: string | undefined;
};

export const FontPreferences = {
  UiFontSizeDefault: 15,
  UiFontSizeMin: 12,
  UiFontSizeMax: 20,
  CodeFontSizeDefault: 14,
  CodeFontSizeMin: 10,
  CodeFontSizeMax: 24,
} as const;

// Bump to force-reset every stored uiFontSize / codeFontSize to the current
// default one more time. hydrateStoredConfig persists the applied versions, so
// each version resets at most once and later user choices survive upgrades.
export const UI_FONT_SIZE_MIGRATION_VERSION = 1;
export const CODE_FONT_SIZE_MIGRATION_VERSION = 1;

// Bump when a default shortcut moves so stored configs still carrying the old
// default follow it once. v1: task search Cmd/Ctrl+F -> K, focus prompt K -> L,
// find in conversation gets its own Cmd/Ctrl+F action.
export const SHORTCUTS_MIGRATION_VERSION = 1;

// Bump to force-reset stored artifactAutoPreviewEnabled to the current default
// one more time. hydrateStoredConfig persists the applied version, so each
// version resets at most once and later user choices survive upgrades.
export const ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION = 1;

// Bump when adding newly retired default model IDs to REMOVED_PROVIDER_MODELS.
// hydrateStoredConfig persists the applied version so each cleanup runs once
// and models explicitly re-added or discovered by the user survive restarts.
export const REMOVED_PROVIDER_MODELS_MIGRATION_VERSION = 1;

export const normalizeFontPreference = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number => {
  const numericValue = typeof value === 'number'
    ? value
    : typeof value === 'string'
      ? Number.parseFloat(value)
      : Number.NaN;
  if (!Number.isFinite(numericValue)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(numericValue)));
};

export const resolveArtifactAutoPreviewEnabled = (value: unknown): boolean => value === true;

// 配置类型定义
export interface AppConfig {
  // API 配置
  api: {
    key: string;
    baseUrl: string;
  };
  // 模型配置
  model: {
    availableModels: Array<{
      id: string;
      name: string;
      supportsImage?: boolean;
      supportsVideo?: boolean;
      supportsThinking?: boolean;
      contextWindow?: number;
      maxTokens?: number;
    }>;
    defaultModel: string;
    defaultModelProvider?: string;
  };
  providers?: Record<string, ProviderConfig>;
  providerModelMigrationVersions?: Record<string, number>;
  // 已应用的下线默认模型清理版本(见 REMOVED_PROVIDER_MODELS_MIGRATION_VERSION)
  removedProviderModelsMigrationVersion?: number;
  // 主题配置
  theme: 'light' | 'dark' | 'system';
  // Optional for configs created before exact default theme persistence was introduced.
  themeId?: string;
  // UI 字号配置
  uiFontSize?: number;
  // 已应用的 UI 字号强制重置版本(见 UI_FONT_SIZE_MIGRATION_VERSION)
  uiFontSizeMigrationVersion?: number;
  // 代码字体大小配置
  codeFontSize?: number;
  // 已应用的代码字号强制重置版本(见 CODE_FONT_SIZE_MIGRATION_VERSION)
  codeFontSizeMigrationVersion?: number;
  // 已应用的快捷键默认值迁移版本(见 SHORTCUTS_MIGRATION_VERSION)
  shortcutsMigrationVersion?: number;
  // 语言配置
  language: 'zh' | 'en';
  // 是否使用系统代理
  useSystemProxy: boolean;
  // 是否在生成可预览内容后自动打开 Artifact 预览面板
  artifactAutoPreviewEnabled?: boolean;
  transcriptView?: TranscriptView;
  // 已应用的自动打开文件预览默认值迁移版本(见 ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION)
  artifactAutoPreviewMigrationVersion?: number;
  // @deprecated 已迁移至 dsh.plugins.sessionExtensionSettings，仅保留只读兼容以完成一次性迁移
  developerModeEnabled?: boolean;
  // 是否允许发送基础产品使用统计
  usageAnalyticsEnabled?: boolean;
  // 通知配置
  notificationSettings?: NotificationSettings;
  // 浏览器与网页访问配置
  browserWebAccess: BrowserWebAccessConfig;
  // 已应用的内置浏览器默认切换版本(见 BROWSER_DISPLAY_MODE_MIGRATION_VERSION，由主进程执行)
  browserDisplayModeMigrationVersion?: number;
  // 语言初始化标记 (用于判断是否是首次启动)
  language_initialized?: boolean;
  // 应用配置
  app: {
    port: number;
    isDevelopment: boolean;
    testMode?: boolean;
  };
  // 快捷键配置
  shortcuts?: ShortcutConfig;
}

const buildDefaultProviders = (): AppConfig['providers'] => {
  const providers: Record<string, ProviderConfig> = {};

  for (const id of ProviderRegistry.providerIds) {
    const def = ProviderRegistry.get(id)!;
    providers[id] = {
      enabled: false,
      apiKey: '',
      baseUrl: def.defaultBaseUrl,
      apiFormat: def.defaultApiFormat,
      ...(def.codingPlanSupported ? { codingPlanEnabled: false } : {}),
      models: def.defaultModels.map(m => ({ ...m })),
    };
  }

  return providers;
};

// 默认配置
export const defaultConfig: AppConfig = {
  api: {
    key: '',
    baseUrl: 'https://api.deepseek.com',
  },
  model: {
    availableModels: [
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false },
    ],
    defaultModel: 'deepseek-v4-flash',
    defaultModelProvider: 'deepseek',
  },
  providers: buildDefaultProviders(),
  removedProviderModelsMigrationVersion: REMOVED_PROVIDER_MODELS_MIGRATION_VERSION,
  theme: 'system',
  uiFontSize: FontPreferences.UiFontSizeDefault,
  uiFontSizeMigrationVersion: UI_FONT_SIZE_MIGRATION_VERSION,
  codeFontSize: FontPreferences.CodeFontSizeDefault,
  codeFontSizeMigrationVersion: CODE_FONT_SIZE_MIGRATION_VERSION,
  language: 'zh',
  useSystemProxy: false,
  artifactAutoPreviewEnabled: false,
  transcriptView: TranscriptView.Standard,
  artifactAutoPreviewMigrationVersion: ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION,
  developerModeEnabled: false,
  usageAnalyticsEnabled: true,
  notificationSettings: defaultNotificationSettings,
  browserWebAccess: defaultBrowserWebAccessConfig,
  browserDisplayModeMigrationVersion: BROWSER_DISPLAY_MODE_MIGRATION_VERSION,
  app: {
    port: 3000,
    isDevelopment: process.env.NODE_ENV === 'development',
    // Default to production (official) services. Source-launched dev builds run
    // with NODE_ENV=development, but must not auto-target the internal-only test
    // endpoints (*.inner.youdao.com) — external/open-source users can't reach
    // them. Flip test mode via the hidden switch in Settings → About when the
    // internal endpoints are actually needed.
    testMode: false,
  },
  shortcuts: {
    [ShortcutAction.NewChat]: 'CommandOrControl+N',
    [ShortcutAction.Search]: 'CommandOrControl+K',
    [ShortcutAction.ConversationSearch]: 'CommandOrControl+F',
    [ShortcutAction.Settings]: 'CommandOrControl+,',
    [ShortcutAction.SendMessage]: 'Enter',
    [ShortcutAction.ShowShortcuts]: 'CommandOrControl+/',
    [ShortcutAction.FocusPrompt]: 'CommandOrControl+L',
    [ShortcutAction.VoiceInput]: '',
    [ShortcutAction.StopCurrentTask]: 'CommandOrControl+.',
    [ShortcutAction.ToggleSidebar]: 'CommandOrControl+B',
    [ShortcutAction.ToggleArtifacts]: 'CommandOrControl+Shift+B',
    [ShortcutAction.PreviousAgent]: '',
    [ShortcutAction.NextAgent]: '',
    [ShortcutAction.ShowCurrentAgentTasks]: '',
    [ShortcutAction.CollapseCurrentAgentTasks]: '',
    [ShortcutAction.OpenAgentTask1]: '',
    [ShortcutAction.OpenAgentTask2]: '',
    [ShortcutAction.OpenAgentTask3]: '',
    [ShortcutAction.OpenAgentTask4]: '',
    [ShortcutAction.OpenAgentTask5]: '',
    [ShortcutAction.OpenAgentTask6]: '',
    [ShortcutAction.OpenAgentTask7]: '',
    [ShortcutAction.OpenAgentTask8]: '',
    [ShortcutAction.OpenAgentTask9]: '',
    [ShortcutAction.OpenCowork]: 'CommandOrControl+1',
    [ShortcutAction.OpenScheduledTasks]: 'CommandOrControl+2',
    [ShortcutAction.OpenKits]: 'CommandOrControl+3',
    [ShortcutAction.OpenSkills]: 'CommandOrControl+4',
    [ShortcutAction.OpenMcp]: 'CommandOrControl+5',
    [ShortcutAction.OpenSettingsGeneral]: '',
    [ShortcutAction.OpenSettingsAppearance]: '',
    [ShortcutAction.OpenSettingsDesktopCompanion]: '',
    [ShortcutAction.OpenSettingsAgentEngine]: '',
    [ShortcutAction.OpenSettingsModel]: '',
    [ShortcutAction.OpenSettingsIm]: '',
    [ShortcutAction.OpenSettingsBrowser]: '',
    [ShortcutAction.OpenSettingsEmail]: '',
    [ShortcutAction.OpenSettingsMemory]: '',
    [ShortcutAction.OpenSettingsDreaming]: '',
    [ShortcutAction.OpenSettingsPlugins]: '',
    [ShortcutAction.OpenSettingsDataPrivacy]: '',
    [ShortcutAction.OpenSettingsShortcuts]: '',
    [ShortcutAction.OpenSettingsAbout]: '',
  }
};

// 配置存储键
export const CONFIG_KEYS = {
  APP_CONFIG: LogReporterStoreKey.AppConfig,
  AUTH: 'auth_state',
  CONVERSATIONS: 'conversations',
  PROVIDERS_EXPORT_KEY: RendererPreferenceKey.ProvidersExportKey,
  SKILLS: 'skills',
};

// 模型提供商分类
export const EN_PRIORITY_PROVIDERS = ['openai', 'anthropic', 'gemini'] as const;
// Provider lists derived from ProviderRegistry — single source of truth
export const CHINA_PROVIDERS = [...ProviderRegistry.idsByRegion('china')] as const;
export const GLOBAL_PROVIDERS = ProviderRegistry.idsByRegion('global');

export const getVisibleProviders = (language: 'zh' | 'en'): readonly string[] => {
  if (language === 'zh') {
    return ProviderRegistry.idsForZhLocale();
  }
  return ProviderRegistry.idsForEnLocale();
};

/**
 * 判断 provider key 是否为自定义提供商（custom_0, custom_1, ...）
 */
export const isCustomProvider = (key: string): boolean => key.startsWith('custom_');

/**
 * 从 custom_N key 中提取默认显示名称（如 custom_0 → "Custom0"）
 */
export const getCustomProviderDefaultName = (key: string): string => {
  const suffix = key.replace('custom_', '');
  return `Custom${suffix}`;
};

/**
 * 判断自定义提供商是否未填写显示名称（为空或仅空白，将回退到 CustomN）。
 */
export const isUnnamedCustomProvider = (
  providerKey: string,
  providerConfig?: { displayName?: string },
): boolean => {
  if (!isCustomProvider(providerKey)) return false;
  return !(typeof providerConfig?.displayName === 'string' && providerConfig.displayName.trim().length > 0);
};

/**
 * 从提供商 baseUrl 中提取脱敏 host（保留非默认端口，移除凭据、路径和查询参数）。
 */
export const extractProviderHost = (baseUrl?: string): string | undefined => {
  const trimmed = (baseUrl ?? '').trim();
  if (!trimmed) return undefined;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    const host = parsed.host.trim().toLowerCase();
    return host || undefined;
  } catch {
    return undefined;
  }
};

/**
 * 获取 provider 的显示名称，自定义 provider 优先使用 displayName，
 * 内置 provider 使用首字母大写的 key。
 */
export const getProviderDisplayName = (
  providerKey: string,
  providerConfig?: { displayName?: string },
): string => {
  if (isCustomProvider(providerKey)) {
    const name = providerConfig && typeof providerConfig.displayName === 'string'
      ? providerConfig.displayName.trim()
      : '';
    return name || getCustomProviderDefaultName(providerKey);
  }
  const def = ProviderRegistry.get(providerKey);
  if (def) return def.label;
  return providerKey.charAt(0).toUpperCase() + providerKey.slice(1);
};
