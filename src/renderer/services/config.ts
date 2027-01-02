import {
  ApiFormat,
  applyModelRuntimeProfileDefaults,
  migrateKimiK3LegacyCustomParams,
  ModelRuntimeProfile,
  ModelRuntimeProfileSource,
  normalizeModelIdForComparison as getProviderModelIdentity,
  OpenClawApi,
  type ProviderConfig,
  ProviderName,
  ProviderRegistry,
  resolveModelRuntimeProfile,
  sanitizeModelThinkingLevelMap,
  usesCustomGeminiApiFormat,
} from '@shared/providers';

import { normalizeBrowserWebAccessConfig } from '../../shared/browserWebAccess/constants';
import { resolveTranscriptView } from '../../shared/dshEngine/transcriptView';
import { normalizeNotificationSettings } from '../../shared/notifications/constants';
import { isUrlOnDomain } from '../../shared/url/hostname';
import {
  AppConfig,
  ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION,
  CODE_FONT_SIZE_MIGRATION_VERSION,
  CONFIG_KEYS,
  defaultConfig,
  FontPreferences,
  isCustomProvider,
  normalizeFontPreference,
  REMOVED_PROVIDER_MODELS_MIGRATION_VERSION,
  resolveArtifactAutoPreviewEnabled,
  ShortcutAction,
  type ShortcutConfig,
  SHORTCUTS_MIGRATION_VERSION,
  UI_FONT_SIZE_MIGRATION_VERSION,
} from '../config';
import { getShortcutConflictSignature } from './shortcuts';
import { localStore } from './store';

export const ConfigServiceEvent = {
  Updated: 'config-updated',
} as const;

export type ConfigServiceEvent = typeof ConfigServiceEvent[keyof typeof ConfigServiceEvent];

type ProviderModel = NonNullable<ProviderConfig['models']>[number];

const getCanonicalProviderModelId = (providerKey: string, modelId: string): string => {
  const identity = getProviderModelIdentity(modelId);
  if (!identity) {
    return modelId;
  }

  const canonicalModel = ProviderRegistry.get(providerKey)?.defaultModels.find(
    model => getProviderModelIdentity(model.id) === identity,
  );
  return canonicalModel?.id ?? modelId;
};

const getFixedProviderApiFormat = (providerKey: string): ApiFormat | null => {
  const def = ProviderRegistry.get(providerKey);
  if (def && !def.switchableBaseUrls) {
    return def.defaultApiFormat;
  }
  return null;
};

const normalizeProviderBaseUrl = (providerKey: string, baseUrl: unknown): string => {
  if (typeof baseUrl !== 'string') {
    return '';
  }

  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (providerKey !== 'gemini') {
    return normalized;
  }

  if (!normalized || !isUrlOnDomain(normalized, 'generativelanguage.googleapis.com')) {
    return normalized;
  }

  // Strip the /openai suffix for native Gemini API
  if (normalized.endsWith('/v1beta/openai')) {
    return normalized.slice(0, -'/openai'.length);
  }
  if (normalized.endsWith('/v1/openai')) {
    return normalized.slice(0, -'/openai'.length);
  }
  if (normalized.endsWith('/v1beta')) {
    return normalized;
  }
  if (normalized.endsWith('/v1')) {
    return `${normalized.slice(0, -3)}v1beta`;
  }

  return 'https://generativelanguage.googleapis.com/v1beta';
};

const normalizeProviderApiFormat = (providerKey: string, apiFormat: unknown): 'anthropic' | 'openai' | 'gemini' => {
  const fixed = getFixedProviderApiFormat(providerKey);
  if (fixed) {
    return fixed;
  }
  if (apiFormat === ApiFormat.OpenAI) {
    return ApiFormat.OpenAI;
  }
  if (usesCustomGeminiApiFormat(providerKey, apiFormat)) {
    return ApiFormat.Gemini;
  }
  return ApiFormat.Anthropic;
};

const normalizeProviderModels = (
  providerKey: string,
  models: ProviderConfig['models'],
  providerContext: Pick<ProviderConfig, 'apiFormat'>,
): ProviderConfig['models'] => models?.map(model => {
  const {
    compatibilityMode: _legacyCompatibilityMode,
    customParams: rawCustomParams,
    thinkingLevelMap: rawThinkingLevelMap,
    ...modelWithoutCompatibilityMode
  } = model as typeof model & { compatibilityMode?: unknown };
  const canonicalModelId = getCanonicalProviderModelId(providerKey, model.id);
  const contextWindow = ProviderRegistry.resolveModelContextWindow(
    providerKey,
    canonicalModelId,
    model.contextWindow,
  );
  const supportsThinking = ProviderRegistry.resolveModelSupportsThinking(
    providerKey,
    canonicalModelId,
    model.supportsThinking,
    model.capabilityOverrides?.thinking,
  );
  const supportsVideo = ProviderRegistry.resolveModelSupportsVideo(
    providerKey,
    canonicalModelId,
    model.supportsVideo,
  );
  const maxTokens = ProviderRegistry.resolveModelMaxTokens(
    providerKey,
    canonicalModelId,
    model.maxTokens,
  );
  const runtimeProfile = ProviderRegistry.isCatalogRouted(providerKey)
    ? undefined
    : resolveModelRuntimeProfile({
        source: isCustomProvider(providerKey)
          ? ModelRuntimeProfileSource.Custom
          : ModelRuntimeProfileSource.BuiltIn,
        providerId: providerKey,
        modelId: canonicalModelId,
        api: providerContext.apiFormat === ApiFormat.OpenAI
          ? OpenClawApi.OpenAICompletions
          : OpenClawApi.AnthropicMessages,
      });
  const kimiK3Migration = runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3
    ? migrateKimiK3LegacyCustomParams(rawCustomParams, maxTokens)
    : null;
  const effectiveCustomParams = kimiK3Migration
    ? kimiK3Migration.customParams
    : rawCustomParams;
  const effectiveMaxTokens = kimiK3Migration?.migratedMaxTokens ?? maxTokens;
  const runtimeMetadata = applyModelRuntimeProfileDefaults({
    supportsImage: ProviderRegistry.resolveModelSupportsImage(
      providerKey,
      canonicalModelId,
      model.supportsImage,
      model.capabilityOverrides?.image,
    ),
    supportsVideo,
    supportsThinking,
    contextWindow,
    maxTokens: effectiveMaxTokens,
  }, runtimeProfile, {
    supportsImage: model.capabilityOverrides?.image,
    supportsThinking: model.capabilityOverrides?.thinking,
  });
  const thinkingLevelMap = runtimeMetadata.supportsThinking
    ? sanitizeModelThinkingLevelMap(rawThinkingLevelMap)
    : undefined;
  return {
    ...modelWithoutCompatibilityMode,
    supportsImage: runtimeMetadata.supportsImage ?? false,
    ...(runtimeMetadata.supportsVideo || model.supportsVideo !== undefined
      ? { supportsVideo: runtimeMetadata.supportsVideo }
      : {}),
    ...(runtimeMetadata.supportsThinking
      ? { supportsThinking: runtimeMetadata.supportsThinking }
      : {}),
    ...(thinkingLevelMap
      ? { thinkingLevelMap }
      : {}),
    ...(runtimeMetadata.contextWindow !== undefined
      ? { contextWindow: runtimeMetadata.contextWindow }
      : {}),
    ...(runtimeMetadata.maxTokens !== undefined
      ? { maxTokens: runtimeMetadata.maxTokens }
      : {}),
    ...(effectiveCustomParams && Object.keys(effectiveCustomParams).length > 0
      ? { customParams: effectiveCustomParams }
      : {}),
  };
});

const normalizeProvidersConfig = (providers: AppConfig['providers']): AppConfig['providers'] => {
  if (!providers) {
    return providers;
  }

  return Object.fromEntries(
    Object.entries(providers).map(([providerKey, providerConfig]) => {
      const baseUrl = normalizeProviderBaseUrl(providerKey, providerConfig.baseUrl);
      const apiFormat = normalizeProviderApiFormat(providerKey, providerConfig.apiFormat);
      return [
        providerKey,
        {
        ...providerConfig,
          baseUrl,
          apiFormat,
          models: normalizeProviderModels(providerKey, providerConfig.models, {
            apiFormat,
          }),
        },
      ];
    })
  ) as AppConfig['providers'];
};

const legacyShortcutDefaults: Partial<Record<ShortcutAction, string[]>> = {
  [ShortcutAction.NewChat]: ['Ctrl+N'],
  [ShortcutAction.Search]: ['Ctrl+F'],
  [ShortcutAction.Settings]: ['Ctrl+,'],
  [ShortcutAction.ShowShortcuts]: ['Ctrl+/'],
  [ShortcutAction.FocusPrompt]: ['Ctrl+K'],
  [ShortcutAction.StopCurrentTask]: ['Ctrl+.'],
  [ShortcutAction.ToggleSidebar]: ['Ctrl+B'],
  [ShortcutAction.ToggleArtifacts]: ['Ctrl+Shift+B'],
  [ShortcutAction.PreviousAgent]: ['Ctrl+Alt+Left', 'CommandOrControl+Shift+['],
  [ShortcutAction.NextAgent]: ['Ctrl+Alt+Right', 'CommandOrControl+Shift+]'],
  [ShortcutAction.ShowCurrentAgentTasks]: ['Ctrl+Alt+H', 'CommandOrControl+Shift+H'],
  [ShortcutAction.OpenAgentTask1]: ['Ctrl+Alt+1', 'CommandOrControl+Shift+1'],
  [ShortcutAction.OpenAgentTask2]: ['Ctrl+Alt+2', 'CommandOrControl+Shift+2'],
  [ShortcutAction.OpenAgentTask3]: ['Ctrl+Alt+3', 'CommandOrControl+Shift+3'],
  [ShortcutAction.OpenAgentTask4]: ['Ctrl+Alt+4', 'CommandOrControl+Shift+4'],
  [ShortcutAction.OpenAgentTask5]: ['Ctrl+Alt+5', 'CommandOrControl+Shift+5'],
  [ShortcutAction.OpenAgentTask6]: ['Ctrl+Alt+6', 'CommandOrControl+Shift+6'],
  [ShortcutAction.OpenAgentTask7]: ['Ctrl+Alt+7', 'CommandOrControl+Shift+7'],
  [ShortcutAction.OpenAgentTask8]: ['Ctrl+Alt+8', 'CommandOrControl+Shift+8'],
  [ShortcutAction.OpenAgentTask9]: ['Ctrl+Alt+9', 'CommandOrControl+Shift+9'],
  [ShortcutAction.OpenCowork]: ['Ctrl+1'],
  [ShortcutAction.OpenScheduledTasks]: ['Ctrl+2'],
  [ShortcutAction.OpenKits]: ['Ctrl+3'],
  [ShortcutAction.OpenSkills]: ['Ctrl+4'],
  [ShortcutAction.OpenMcp]: ['Ctrl+5'],
};

// Defaults moved by SHORTCUTS_MIGRATION_VERSION 1, in the order they are applied:
// focus prompt leaves Cmd/Ctrl+K first so task search can take it.
const MOVED_SHORTCUT_DEFAULTS_V1: Array<{ action: ShortcutAction; previous: string }> = [
  { action: ShortcutAction.FocusPrompt, previous: 'CommandOrControl+K' },
  { action: ShortcutAction.Search, previous: 'CommandOrControl+F' },
];

const isShortcutUsedByOtherAction = (
  shortcuts: ShortcutConfig,
  action: ShortcutAction,
  binding: string,
): boolean => {
  // Platform-independent check: a clash on either macOS or Windows/Linux counts.
  const signatures = [true, false].map(isMac => getShortcutConflictSignature(binding, { isMac }));
  return Object.values(ShortcutAction).some((otherAction) => {
    if (otherAction === action) return false;
    return [true, false].some((isMac, index) => {
      const signature = getShortcutConflictSignature(shortcuts[otherAction], { isMac });
      return signature !== null && signature === signatures[index];
    });
  });
};

const migrateMovedShortcutDefaults = (shortcuts: ShortcutConfig): void => {
  MOVED_SHORTCUT_DEFAULTS_V1.forEach(({ action, previous }) => {
    const nextDefault = defaultConfig.shortcuts![action];
    if (shortcuts[action] === previous && !isShortcutUsedByOtherAction(shortcuts, action, nextDefault)) {
      shortcuts[action] = nextDefault;
    }
  });

  // Find in conversation is new: leave it unbound rather than steal a key the user already uses.
  const conversationSearch = shortcuts[ShortcutAction.ConversationSearch];
  if (isShortcutUsedByOtherAction(shortcuts, ShortcutAction.ConversationSearch, conversationSearch)) {
    shortcuts[ShortcutAction.ConversationSearch] = '';
  }
};

const normalizeShortcutsConfig = (
  storedShortcuts?: AppConfig['shortcuts'],
  storedMigrationVersion = 0,
): ShortcutConfig => {
  const shortcuts = {
    ...defaultConfig.shortcuts!,
    ...(storedShortcuts ?? {}),
  } as ShortcutConfig;

  if (!storedShortcuts) {
    return shortcuts;
  }

  Object.values(ShortcutAction).forEach((action) => {
    if (legacyShortcutDefaults[action]?.includes(storedShortcuts[action] ?? '')) {
      shortcuts[action] = defaultConfig.shortcuts![action];
    }
  });

  if (storedMigrationVersion < SHORTCUTS_MIGRATION_VERSION) {
    migrateMovedShortcutDefaults(shortcuts);
  }

  return shortcuts;
};

const LEGACY_PROVIDER_API_FORMAT_DEFAULTS: Record<string, {
  fromBaseUrl: string;
  fromApiFormat: typeof ApiFormat.Anthropic;
  toBaseUrl: string;
  toApiFormat: typeof ApiFormat.OpenAI;
}> = {
  [ProviderName.DeepSeek]: {
    fromBaseUrl: 'https://api.deepseek.com/anthropic',
    fromApiFormat: ApiFormat.Anthropic,
    toBaseUrl: 'https://api.deepseek.com',
    toApiFormat: ApiFormat.OpenAI,
  },
  [ProviderName.Xiaomi]: {
    fromBaseUrl: 'https://api.xiaomimimo.com/anthropic',
    fromApiFormat: ApiFormat.Anthropic,
    toBaseUrl: 'https://api.xiaomimimo.com/v1/chat/completions',
    toApiFormat: ApiFormat.OpenAI,
  },
};

const migrateProviderDefaultApiFormat = (
  providerKey: string,
  providerConfig: Record<string, unknown>,
): Record<string, unknown> => {
  const migration = LEGACY_PROVIDER_API_FORMAT_DEFAULTS[providerKey];
  if (!migration) {
    return providerConfig;
  }

  const normalizedBaseUrl = normalizeProviderBaseUrl(providerKey, providerConfig.baseUrl);
  if (
    normalizedBaseUrl !== migration.fromBaseUrl
    || (
      providerConfig.apiFormat !== undefined
      && providerConfig.apiFormat !== migration.fromApiFormat
    )
  ) {
    return providerConfig;
  }

  return {
    ...providerConfig,
    baseUrl: migration.toBaseUrl,
    apiFormat: migration.toApiFormat,
  };
};

/**
 * Migrate legacy single `custom` provider to `custom_0`.
 */
const migrateCustomProviders = (config: AppConfig): AppConfig => {
  const providers = config.providers;
  if (!providers) return config;

  // Migrate legacy `custom` key (without underscore) to `custom_0`
  if ('custom' in providers && !isCustomProvider('custom')) {
    const legacyCustom = providers['custom'];
    if (legacyCustom) {
      const updatedProviders = { ...providers } as Record<string, unknown>;
      updatedProviders['custom_0'] = { ...legacyCustom };
      delete updatedProviders['custom'];
      return {
        ...config,
        providers: updatedProviders as AppConfig['providers'],
      };
    }
  }

  return config;
};

// Model IDs that have been removed from specific providers.
// These will be filtered out from saved configs during migration.
const REMOVED_PROVIDER_MODELS: Record<string, string[]> = {
  deepseek: ['deepseek-chat'],
  qwen: ['qwen3-coder-plus'],
  youdaozhiyun: ['deepseek-chat', 'deepseek-inhouse-chat'],
  qianfan: ['deepseek-v3.2', 'deepseek-r1', 'ernie-4.5-8k', 'ernie-4.5-turbo-8k'],
  openai: ['gpt-5.2-2025-12-11', 'gpt-5.2', 'gpt-5.3-codex', 'gpt-5.2-codex'],
  gemini: ['gemini-3-pro-preview'],
  anthropic: ['claude-sonnet-4-5-20250929'],
  openrouter: [
    'anthropic/claude-sonnet-4.5',
    'anthropic/claude-opus-4.6',
    'openai/gpt-5.2-codex',
    'google/gemini-3-pro-preview',
  ],
};

// Models to inject into existing saved configs once per migration version.
// After the migration marker is persisted, user edits to these model lists
// must be respected across restarts.
// position: 'start' inserts at the beginning, 'end' appends at the end.
const ADDED_PROVIDER_MODELS_MIGRATION_VERSION = 1;
const ADDED_PROVIDER_MODELS: Record<string, { models: ProviderModel[]; position: 'start' | 'end' }> = {
  deepseek: {
    models: [
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsThinking: true },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsImage: false, supportsThinking: true },
    ],
    position: 'start',
  },
  moonshot: {
    models: [
      { id: 'kimi-k2.6', name: 'Kimi K2.6', supportsImage: true, supportsThinking: true },
    ],
    position: 'start',
  },
  minimax: {
    models: [
      { id: 'MiniMax-M3', name: 'MiniMax M3', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'MiniMax-M2.7', name: 'MiniMax M2.7', supportsImage: false },
    ],
    position: 'start',
  },
  zhipu: {
    models: [
      { id: 'glm-5.1', name: 'GLM 5.1', supportsImage: false, supportsThinking: true },
    ],
    position: 'start',
  },
  qianfan: {
    models: [
      { id: 'kimi-k2.5', name: 'Kimi K2.5', supportsImage: false },
      { id: 'glm-5.1', name: 'GLM 5.1', supportsImage: false, supportsThinking: true },
      { id: 'minimax-m2.5', name: 'MiniMax M2.5', supportsImage: false },
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsThinking: true },
      { id: 'ernie-4.5-turbo-20260402', name: 'ERNIE 4.5 Turbo', supportsImage: false },
    ],
    position: 'start',
  },
  [ProviderName.Xiaomi]: {
    models: [
      { id: 'mimo-v2.5-pro', name: 'MiMo V2.5 Pro', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'mimo-v2.5', name: 'MiMo V2.5', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
    ],
    position: 'start',
  },
  openai: {
    models: [
      { id: 'gpt-5.4', name: 'GPT-5.4', supportsImage: true, supportsThinking: true },
      { id: 'gpt-5.5', name: 'GPT-5.5', supportsImage: true, supportsThinking: true },
    ],
    position: 'start',
  },
  gemini: {
    models: [
      { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', supportsImage: true, supportsThinking: true },
    ],
    position: 'end',
  },
  anthropic: {
    models: [
      { id: 'claude-opus-4-7', name: 'Claude Opus 4.7', supportsImage: true, supportsThinking: true },
    ],
    position: 'start',
  },
  openrouter: {
    models: [
      { id: 'anthropic/claude-sonnet-4.6', name: 'Claude Sonnet 4.6', supportsImage: true, supportsThinking: true },
      { id: 'anthropic/claude-opus-4.7', name: 'Claude Opus 4.7', supportsImage: true, supportsThinking: true },
      { id: 'openai/gpt-5.5', name: 'GPT 5.5', supportsImage: true, supportsThinking: true },
      { id: 'google/gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro', supportsImage: true, supportsThinking: true },
    ],
    position: 'start',
  },
};

// Model batches added after the original v1 migration. Keep these separate so
// upgrading does not re-add older defaults that a user intentionally removed.
const RECENT_PROVIDER_MODEL_MIGRATIONS: Record<string, {
  version: number;
  models: ProviderModel[];
  position: 'start' | 'end';
}> = {
  [ProviderName.Moonshot]: {
    version: 2,
    models: [
      {
        id: 'kimi-k3',
        name: 'Kimi K3',
        supportsImage: true,
        supportsVideo: true,
        supportsThinking: true,
        contextWindow: 1_048_576,
        maxTokens: 1_048_576,
      },
    ],
    position: 'start',
  },
  [ProviderName.OpenAI]: {
    version: 2,
    models: [
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
    ],
    position: 'start',
  },
  [ProviderName.Xai]: {
    version: 1,
    models: [
      { id: 'grok-4.5', name: 'Grok 4.5', supportsImage: true, supportsThinking: true, contextWindow: 500_000 },
    ],
    position: 'start',
  },
};

const markCurrentProviderModelMigrationsApplied = (
  versions: AppConfig['providerModelMigrationVersions'],
): NonNullable<AppConfig['providerModelMigrationVersions']> => {
  const nextVersions = { ...(versions ?? {}) };
  Object.keys(ADDED_PROVIDER_MODELS).forEach((providerKey) => {
    nextVersions[providerKey] = Math.max(
      nextVersions[providerKey] ?? 0,
      ADDED_PROVIDER_MODELS_MIGRATION_VERSION,
    );
  });
  Object.entries(RECENT_PROVIDER_MODEL_MIGRATIONS).forEach(([providerKey, migration]) => {
    nextVersions[providerKey] = Math.max(
      nextVersions[providerKey] ?? 0,
      migration.version,
    );
  });
  return nextVersions;
};

const getNewlyAppliedProviderModelMigrations = (
  previousVersions: AppConfig['providerModelMigrationVersions'],
  nextVersions: AppConfig['providerModelMigrationVersions'],
): string[] => {
  const latestVersions = markCurrentProviderModelMigrationsApplied(undefined);
  return Object.entries(latestVersions)
    .filter(([providerKey, version]) => (previousVersions?.[providerKey] ?? 0) < version
      && (nextVersions?.[providerKey] ?? 0) >= version)
    .map(([providerKey]) => providerKey);
};

const PROVIDER_MODEL_CONTEXT_WINDOW_OVERRIDES: Record<string, Record<string, number>> = {
  [ProviderName.Minimax]: {
    'MiniMax-M3': 1_000_000,
  },
  [ProviderName.Xiaomi]: {
    'mimo-v2.5-pro': 1_000_000,
    'mimo-v2.5': 1_000_000,
  },
};

const applyProviderModelContextWindowOverrides = (
  providerKey: string,
  models: ProviderConfig['models'],
): ProviderConfig['models'] => {
  const overrides = PROVIDER_MODEL_CONTEXT_WINDOW_OVERRIDES[providerKey];
  if (!models || !overrides) {
    return models;
  }

  return models.map(model => {
    const contextWindow = overrides[model.id];
    if (
      contextWindow === undefined
      || (typeof model.contextWindow === 'number' && Number.isFinite(model.contextWindow) && model.contextWindow > 0)
    ) {
      return model;
    }
    return { ...model, contextWindow };
  });
};

const REORDER_PROVIDER_MODELS = new Set([
  'qwen',
  'zhipu',
  'youdaozhiyun',
  'qianfan',
  'openai',
  'gemini',
  'anthropic',
  'openrouter',
]);

const alignProviderModelOrder = (
  providerKey: string,
  models: ProviderConfig['models'],
): ProviderConfig['models'] => {
  if (!models || !REORDER_PROVIDER_MODELS.has(providerKey)) {
    return models;
  }

  const defaultModels = defaultConfig.providers?.[providerKey]?.models;
  if (!defaultModels?.length) {
    return models;
  }

  const defaultOrder = new Map(
    defaultModels.map((model, index) => [getProviderModelIdentity(model.id), index]),
  );
  return [...models].sort((a, b) => {
    const aOrder = defaultOrder.get(getProviderModelIdentity(a.id));
    const bOrder = defaultOrder.get(getProviderModelIdentity(b.id));
    if (aOrder === undefined && bOrder === undefined) return 0;
    if (aOrder === undefined) return 1;
    if (bOrder === undefined) return -1;
    return aOrder - bOrder;
  });
};

const omitLegacyVoiceInputConfig = (config: AppConfig): AppConfig => {
  const { voiceInput: _legacyVoiceInput, ...nextConfig } = config as AppConfig & {
    voiceInput?: unknown;
  };
  return nextConfig;
};

const hydrateStoredConfig = (storedConfig: AppConfig): AppConfig => {
  const storedWithoutLegacyVoiceInput = omitLegacyVoiceInputConfig(storedConfig);
  const hasAppliedRemovedModelsMigration =
    (storedConfig.removedProviderModelsMigrationVersion ?? 0) >= REMOVED_PROVIDER_MODELS_MIGRATION_VERSION;
  const providerModelMigrationVersions = {
    ...(storedConfig.providerModelMigrationVersions ?? {}),
  };
  const mergedProviders = storedConfig.providers
    ? Object.fromEntries(
        Object.entries({
          ...(defaultConfig.providers ?? {}),
          ...storedConfig.providers,
        }).map(([providerKey, providerConfig]) => [
          providerKey,
          (() => {
            const mergedProvider = {
              ...((defaultConfig.providers as Record<string, unknown>)?.[providerKey] as Record<string, unknown> ?? {}),
              ...providerConfig,
            };
            // Filter out retired default models once per migration version so
            // models explicitly added or discovered by the user survive restarts.
            const removedIds = !hasAppliedRemovedModelsMigration
              ? REMOVED_PROVIDER_MODELS[providerKey]
              : undefined;
            if (removedIds && mergedProvider.models) {
              mergedProvider.models = mergedProvider.models.filter(
                (m: { id: string }) => !removedIds.includes(m.id)
              );
            }
            // Inject added models (for existing users who already have saved config)
            const addedConfig = ADDED_PROVIDER_MODELS[providerKey];
            const existingIds = new Set(
              (mergedProvider.models as Array<{ id: string }> | undefined)
                ?.map(model => getProviderModelIdentity(model.id)) ?? []
            );
            const hasAnyAddedModel = addedConfig?.models.some(
              model => existingIds.has(getProviderModelIdentity(model.id)),
            ) ?? false;
            const hasAppliedAddedModelsMigration =
              (providerModelMigrationVersions[providerKey] ?? 0) >= ADDED_PROVIDER_MODELS_MIGRATION_VERSION
              || hasAnyAddedModel;
            if (addedConfig && mergedProvider.models && !hasAppliedAddedModelsMigration) {
              const newModels = addedConfig.models.filter(
                model => !existingIds.has(getProviderModelIdentity(model.id)),
              );
              if (newModels.length > 0) {
                mergedProvider.models = addedConfig.position === 'start'
                  ? [...newModels, ...mergedProvider.models]
                  : [...mergedProvider.models, ...newModels];
              }
            }
            if (addedConfig && mergedProvider.models) {
              providerModelMigrationVersions[providerKey] = Math.max(
                providerModelMigrationVersions[providerKey] ?? 0,
                ADDED_PROVIDER_MODELS_MIGRATION_VERSION,
              );
            }
            const recentMigration = RECENT_PROVIDER_MODEL_MIGRATIONS[providerKey];
            const hasAppliedRecentMigration = recentMigration
              && (providerModelMigrationVersions[providerKey] ?? 0) >= recentMigration.version;
            if (recentMigration && mergedProvider.models && !hasAppliedRecentMigration) {
              const recentExistingIds = new Set(
                (mergedProvider.models as Array<{ id: string }>).map(
                  model => getProviderModelIdentity(model.id),
                ),
              );
              const newModels = recentMigration.models.filter(
                model => !recentExistingIds.has(getProviderModelIdentity(model.id)),
              );
              if (newModels.length > 0) {
                mergedProvider.models = recentMigration.position === 'start'
                  ? [...newModels, ...mergedProvider.models]
                  : [...mergedProvider.models, ...newModels];
              }
              providerModelMigrationVersions[providerKey] = Math.max(
                providerModelMigrationVersions[providerKey] ?? 0,
                recentMigration.version,
              );
            }
            if (mergedProvider.models) {
              mergedProvider.models = applyProviderModelContextWindowOverrides(
                providerKey,
                mergedProvider.models as ProviderConfig['models'],
              );
              mergedProvider.models = alignProviderModelOrder(
                providerKey,
                mergedProvider.models as ProviderConfig['models'],
              );
            }
            const migratedProvider = migrateProviderDefaultApiFormat(providerKey, mergedProvider);
            const baseUrl = normalizeProviderBaseUrl(providerKey, migratedProvider.baseUrl);
            const apiFormat = normalizeProviderApiFormat(providerKey, migratedProvider.apiFormat);
            return {
              ...migratedProvider,
              baseUrl,
              apiFormat,
              models: normalizeProviderModels(
                providerKey,
                migratedProvider.models as ProviderConfig['models'],
                {
                  apiFormat,
                },
              ),
            };
          })(),
        ])
      )
    : defaultConfig.providers;

  // Migrate model.defaultModel if it was retired (once per migration version)
  const migratedModel = { ...defaultConfig.model, ...storedConfig.model };
  if (!hasAppliedRemovedModelsMigration) {
    const allRemovedIds = Object.values(REMOVED_PROVIDER_MODELS).flat();
    if (allRemovedIds.includes(migratedModel.defaultModel)) {
      migratedModel.defaultModel = defaultConfig.model.defaultModel;
    }
    if (migratedModel.availableModels) {
      migratedModel.availableModels = migratedModel.availableModels.filter(
        (m: { id: string }) => !allRemovedIds.includes(m.id)
      );
    }
  }

  return migrateCustomProviders({
    ...defaultConfig,
    ...storedWithoutLegacyVoiceInput,
    api: {
      ...defaultConfig.api,
      ...storedConfig.api,
    },
    model: migratedModel,
    app: {
      ...defaultConfig.app,
      ...storedConfig.app,
    },
    shortcuts: normalizeShortcutsConfig(storedConfig.shortcuts, storedConfig.shortcutsMigrationVersion),
    shortcutsMigrationVersion: Math.max(
      storedConfig.shortcutsMigrationVersion ?? 0,
      SHORTCUTS_MIGRATION_VERSION,
    ),
    providers: mergedProviders as AppConfig['providers'],
    providerModelMigrationVersions,
    removedProviderModelsMigrationVersion: Math.max(
      storedConfig.removedProviderModelsMigrationVersion ?? 0,
      REMOVED_PROVIDER_MODELS_MIGRATION_VERSION,
    ),
    // One-time forced resets to the current defaults (see
    // *_FONT_SIZE_MIGRATION_VERSION); afterwards the stored choice wins.
    uiFontSize: (storedConfig.uiFontSizeMigrationVersion ?? 0) >= UI_FONT_SIZE_MIGRATION_VERSION
      ? normalizeFontPreference(
        storedConfig.uiFontSize,
        FontPreferences.UiFontSizeDefault,
        FontPreferences.UiFontSizeMin,
        FontPreferences.UiFontSizeMax,
      )
      : FontPreferences.UiFontSizeDefault,
    uiFontSizeMigrationVersion: Math.max(
      storedConfig.uiFontSizeMigrationVersion ?? 0,
      UI_FONT_SIZE_MIGRATION_VERSION,
    ),
    codeFontSize: (storedConfig.codeFontSizeMigrationVersion ?? 0) >= CODE_FONT_SIZE_MIGRATION_VERSION
      ? normalizeFontPreference(
        storedConfig.codeFontSize,
        FontPreferences.CodeFontSizeDefault,
        FontPreferences.CodeFontSizeMin,
        FontPreferences.CodeFontSizeMax,
      )
      : FontPreferences.CodeFontSizeDefault,
    codeFontSizeMigrationVersion: Math.max(
      storedConfig.codeFontSizeMigrationVersion ?? 0,
      CODE_FONT_SIZE_MIGRATION_VERSION,
    ),
    transcriptView: resolveTranscriptView(storedConfig.transcriptView),
    // One-time forced reset to the current default (see
    // ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION); afterwards the stored choice wins.
    artifactAutoPreviewEnabled:
      (storedConfig.artifactAutoPreviewMigrationVersion ?? 0) >= ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION
        ? resolveArtifactAutoPreviewEnabled(storedConfig.artifactAutoPreviewEnabled)
        : false,
    artifactAutoPreviewMigrationVersion: Math.max(
      storedConfig.artifactAutoPreviewMigrationVersion ?? 0,
      ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION,
    ),
    browserWebAccess: normalizeBrowserWebAccessConfig(storedConfig.browserWebAccess),
    notificationSettings: normalizeNotificationSettings(storedConfig.notificationSettings),
  });
};

class ConfigService {
  private config: AppConfig = defaultConfig;
  private initGeneration = 0;
  private updateQueue: Promise<void> = Promise.resolve();

  async init({ persist = true }: { persist?: boolean } = {}) {
    const initGeneration = ++this.initGeneration;
    try {
      const storedConfig = await localStore.getItemStrict<AppConfig>(CONFIG_KEYS.APP_CONFIG);
      if (initGeneration !== this.initGeneration) return;
      if (!storedConfig) {
        console.warn('[ConfigService] init: no stored config found, using defaults');
      }
      if (storedConfig) {
        const previousMigrationVersions = storedConfig.providerModelMigrationVersions;
        const hydratedConfig = hydrateStoredConfig(storedConfig);
        if (initGeneration !== this.initGeneration) return;
        this.config = hydratedConfig;
        // Companion windows hydrate the same preferences, but only the desktop persists migrations.
        if (persist && JSON.stringify(hydratedConfig) !== JSON.stringify(storedConfig)) {
          try {
            await localStore.setItem(CONFIG_KEYS.APP_CONFIG, hydratedConfig);
            if (initGeneration !== this.initGeneration) return;
            const appliedProviders = getNewlyAppliedProviderModelMigrations(
              previousMigrationVersions,
              hydratedConfig.providerModelMigrationVersions,
            );
            if (appliedProviders.length > 0) {
              console.log(`[ConfigService] applied provider model migrations for ${appliedProviders.join(', ')}`);
            }
          } catch (persistError) {
            console.warn('[ConfigService] init: failed to persist migrated config:', persistError);
          }
        }
      }
    } catch (error) {
      console.error('[ConfigService] init failed:', error);
      throw error;
    }
  }

  getConfig(): AppConfig {
    return this.config;
  }

  async updateConfig(newConfig: Partial<AppConfig>) {
    // Serialize read-modify-write updates so concurrent immediate-save toggles
    // never overwrite each other's changes with a stale stored snapshot.
    const task = this.updateQueue.then(() => this.performUpdateConfig(newConfig));
    this.updateQueue = task.then(() => undefined, () => undefined);
    return task;
  }

  private async performUpdateConfig(newConfig: Partial<AppConfig>) {
    // An explicit user/service write must win over any startup read that is
    // still in flight after App's timeout-based recovery moved on.
    this.initGeneration += 1;
    const normalizedProviders = normalizeProvidersConfig(newConfig.providers as AppConfig['providers'] | undefined);

    // Read-modify-write: use the latest stored value as the base to avoid
    // overwriting fields (e.g. providers) with stale in-memory defaults when
    // only a subset of config is being updated.
    // Never turn a transient IPC/storage failure into a full write based on
    // in-memory defaults: that could overwrite an existing user's config.
    const stored = await localStore.getItemStrict<AppConfig>(CONFIG_KEYS.APP_CONFIG);
    const base = stored ? hydrateStoredConfig(stored) : this.config;

    const next = omitLegacyVoiceInputConfig({
      ...base,
      ...newConfig,
      ...(normalizedProviders ? { providers: normalizedProviders } : {}),
      ...(normalizedProviders
        ? {
            providerModelMigrationVersions: markCurrentProviderModelMigrationsApplied(base.providerModelMigrationVersions),
            removedProviderModelsMigrationVersion: Math.max(
              newConfig.removedProviderModelsMigrationVersion ?? base.removedProviderModelsMigrationVersion ?? 0,
              REMOVED_PROVIDER_MODELS_MIGRATION_VERSION,
            ),
          }
        : {}),
      uiFontSize: normalizeFontPreference(
        newConfig.uiFontSize ?? base.uiFontSize,
        FontPreferences.UiFontSizeDefault,
        FontPreferences.UiFontSizeMin,
        FontPreferences.UiFontSizeMax,
      ),
      codeFontSize: normalizeFontPreference(
        newConfig.codeFontSize ?? base.codeFontSize,
        FontPreferences.CodeFontSizeDefault,
        FontPreferences.CodeFontSizeMin,
        FontPreferences.CodeFontSizeMax,
      ),
      transcriptView: resolveTranscriptView(newConfig.transcriptView ?? base.transcriptView),
      artifactAutoPreviewEnabled: resolveArtifactAutoPreviewEnabled(
        newConfig.artifactAutoPreviewEnabled ?? base.artifactAutoPreviewEnabled,
      ),
      artifactAutoPreviewMigrationVersion: Math.max(
        newConfig.artifactAutoPreviewMigrationVersion ?? base.artifactAutoPreviewMigrationVersion ?? 0,
        ARTIFACT_AUTO_PREVIEW_MIGRATION_VERSION,
      ),
      browserWebAccess: normalizeBrowserWebAccessConfig(
        newConfig.browserWebAccess ?? base.browserWebAccess,
      ),
      notificationSettings: normalizeNotificationSettings(
        newConfig.notificationSettings ?? base.notificationSettings,
      ),
    } as AppConfig);
    await localStore.setItem(CONFIG_KEYS.APP_CONFIG, next);
    this.config = next;
    window.dispatchEvent(new CustomEvent(ConfigServiceEvent.Updated));
  }

  getApiConfig() {
    return {
      apiKey: this.config.api.key,
      baseUrl: this.config.api.baseUrl,
    };
  }
}

export const configService = new ConfigService(); 
