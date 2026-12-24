import type { ModelPresetId } from '../../shared/modelPresets/constants';
import {
  type ApiFormat,
  type ModelCapabilityOverrides,
  normalizeGeminiApiBaseUrl,
  OpenAIApiMode,
  type ProviderConfig,
  ProviderName,
  ProviderRegistry,
  resolveCodingPlanBaseUrl,
  resolveProviderOpenAIApiMode,
  usesCustomGeminiApiFormat,
} from '../../shared/providers';
import {
  type LobsterAIRequestCapability,
  parseLobsterAIRequestCapabilities,
} from '../../shared/providers/lobsterAIRequestOptions';
import { parseContextWindowOptions } from '../../shared/providers/modelContextWindow';
import {
  applyModelRuntimeProfileMetadata,
  ModelRuntimeProfile,
  type ModelRuntimeProfile as ModelRuntimeProfileType,
  normalizeModelIdForComparison,
  parseModelRuntimeProfile,
} from '../../shared/providers/modelRuntimeProfiles';
import {
  type ModelThinkingConfig,
  type ModelThinkingLevelMap,
  parseModelThinkingConfig,
  sanitizeModelThinkingLevelMap,
} from '../../shared/providers/modelThinking';
import type { SqliteStore } from '../sqliteStore';
import { readOpenAICodexAuthFile } from './openaiCodexAuth';
import { getOpenClawTokenProxyPort, isModelGatewayConfigured } from './openclawTokenProxy';
import { hasXaiOAuthCredential } from './xaiAuth';

type AnthropicApiFormat = 'anthropic' | 'openai';

function normalizeProviderApiFormat(format: unknown): AnthropicApiFormat {
  return format === 'openai' ? 'openai' : 'anthropic';
}

export type CoworkApiConfig = {
  apiKey: string;
  baseURL: string;
  model: string;
  apiType?: 'anthropic' | 'openai';
};

type LocalProviderConfig = Omit<ProviderConfig, 'apiFormat'> & { apiFormat?: ApiFormat | 'native' };

const gwDiagTs = (): string => {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const tz = d.getTimezoneOffset();
  const sign = tz <= 0 ? '+' : '-';
  const abs = Math.abs(tz);
  return `[GW-RESTART-DIAG] ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
};

type AppConfig = {
  model?: {
    defaultModel?: string;
    defaultModelProvider?: string;
  };
  providers?: Record<string, LocalProviderConfig>;
};

type ProviderModelConfig = {
  id: string;
  name: string;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingLevelMap?: ModelThinkingLevelMap;
  contextWindow?: number;
  maxTokens?: number;
  customParams?: Record<string, unknown>;
  capabilityOverrides?: ModelCapabilityOverrides;
};

type ProviderModelInputConfig = {
  id: string;
  name?: string;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingLevelMap?: ModelThinkingLevelMap;
  contextWindow?: number;
  maxTokens?: number;
  customParams?: Record<string, unknown>;
  capabilityOverrides?: ModelCapabilityOverrides;
};

export type ServerModelMetadata = {
  contextWindowOptions?: number[];
  presetContextWindowOptions?: Partial<Record<ModelPresetId, number[]>>;
  modelId: string;
  modelName?: string;
  provider?: string;
  apiFormat?: string;
  runtimeProfile?: ModelRuntimeProfileType;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingConfig?: ModelThinkingConfig;
  requestCapabilities?: LobsterAIRequestCapability[];
  supportsToolCalling?: boolean;
  agenticReady?: boolean;
  contextWindow?: number;
  presetContextWindows?: Partial<Record<ModelPresetId, number | null>>;
  maxTokens?: number;
  /** A server budget below a managed profile's fixed catalog capacity. */
  requestMaxTokens?: number;
  explicitContextCache?: boolean;
  accessible?: boolean;
};

type CachedServerModelMetadata = Omit<ServerModelMetadata, 'modelId'> & {
  invalidRuntimeProfile?: boolean;
};

export type ServerModelMetadataInput =
  Omit<ServerModelMetadata, 'runtimeProfile' | 'thinkingConfig' | 'requestCapabilities' | 'requestMaxTokens'>
  & { runtimeProfile?: unknown; thinkingConfig?: unknown; requestCapabilities?: unknown };

export const ServerModelRunGateReason = {
  MetadataMissing: 'metadata_missing',
  RuntimeProfileMissing: 'runtime_profile_missing',
  RuntimeProfileUnsupported: 'runtime_profile_unsupported',
  TransportUnsupported: 'transport_unsupported',
  ToolCallingUnavailable: 'tool_calling_unavailable',
  AgenticNotReady: 'agentic_not_ready',
} as const;

export type ServerModelRunGateReason =
  typeof ServerModelRunGateReason[keyof typeof ServerModelRunGateReason];

export type ServerModelRunGateResult =
  | { allowed: true; metadata: ServerModelMetadata }
  | { allowed: false; reason: ServerModelRunGateReason };

const KIMI_K3_SERVER_MODEL_IDS = new Set([
  'kimik3',
  'kimik3youdaoinner',
]);

export const isKnownPackageKimiK3ModelId = (modelId: string): boolean =>
  modelId.trim().toLowerCase() === 'kimi-k3-youdaoinner';

const isServerKimiK3Candidate = (
  metadata: Pick<ServerModelMetadataInput, 'modelId' | 'modelName' | 'provider'>,
): boolean => {
  const normalizedProvider = metadata.provider?.trim().toLowerCase();
  const normalizedName = metadata.modelName
    ? normalizeModelIdForComparison(metadata.modelName)
    : '';
  return KIMI_K3_SERVER_MODEL_IDS.has(normalizeModelIdForComparison(metadata.modelId))
    || (normalizedProvider === 'moonshot' && normalizedName === 'kimik3');
};

export type ApiConfigResolution = {
  config: CoworkApiConfig | null;
  error?: string;
  providerMetadata?: {
    providerName: string;
    authType?: ProviderConfig['authType'];
    codingPlanEnabled: boolean;
    runtimeProfile?: ModelRuntimeProfileType;
    supportsImage?: boolean;
    supportsVideo?: boolean;
    supportsThinking?: boolean;
    capabilityOverrides?: ModelCapabilityOverrides;
    thinkingConfig?: ModelThinkingConfig;
    requestCapabilities?: LobsterAIRequestCapability[];
    modelName?: string;
    contextWindow?: number;
    maxTokens?: number;
    openaiApiMode?: OpenAIApiMode;
    /** Custom provider speaking native Gemini generateContent. */
    geminiNative?: boolean;
  };
};

/** Whether the resolved provider should be called with the native Gemini protocol. */
export function usesGeminiNativeApi(resolution: ApiConfigResolution): boolean {
  return resolution.providerMetadata?.providerName === ProviderName.Gemini
    || resolution.providerMetadata?.geminiNative === true;
}

// Store getter function injected from main.ts
let storeGetter: (() => SqliteStore | null) | null = null;

export function setStoreGetter(getter: () => SqliteStore | null): void {
  storeGetter = getter;
}

// Auth token getter injected from main.ts for server model provider
let authTokensGetter: (() => { accessToken: string; refreshToken: string } | null) | null = null;

export function setAuthTokensGetter(getter: () => { accessToken: string; refreshToken: string } | null): void {
  authTokensGetter = getter;
}

// Server base URL getter injected from main.ts
let serverBaseUrlGetter: (() => string) | null = null;

export function setServerBaseUrlGetter(getter: () => string): void {
  serverBaseUrlGetter = getter;
}

// Cached server model metadata (populated when auth:getModels is called).
// Keyed by modelId -> server-provided metadata used for OpenClaw config sync.
let serverModelMetadataCache: Map<string, CachedServerModelMetadata> = new Map();

type ComparableServerModelMetadata =
  Omit<ServerModelMetadata, 'runtimeProfile'>
  & { runtimeProfile?: string };

const serializeServerModelMetadata = (
  models: ComparableServerModelMetadata[],
): string => JSON.stringify(
  models
    .map((model) => ({
      modelId: model.modelId,
      modelName: model.modelName,
      provider: model.provider,
      apiFormat: model.apiFormat,
      runtimeProfile: model.runtimeProfile,
      supportsImage: model.supportsImage,
      supportsVideo: model.supportsVideo,
      supportsThinking: model.supportsThinking,
      thinkingConfig: model.thinkingConfig,
      requestCapabilities: model.requestCapabilities,
      supportsToolCalling: model.supportsToolCalling,
      agenticReady: model.agenticReady,
      contextWindow: model.contextWindow,
      presetContextWindows: model.presetContextWindows,
      contextWindowOptions: parseContextWindowOptions(model.contextWindowOptions),
      presetContextWindowOptions: model.presetContextWindowOptions,
      maxTokens: model.maxTokens,
      requestMaxTokens: model.requestMaxTokens,
      explicitContextCache: model.explicitContextCache,
      accessible: model.accessible,
    }))
    .sort((a, b) => a.modelId.localeCompare(b.modelId)),
);

const getComparableServerModelMetadata = (
  cache: Map<string, CachedServerModelMetadata>,
): ComparableServerModelMetadata[] => Array.from(cache.entries()).map(([modelId, meta]) => ({
  modelId,
  modelName: meta.modelName,
  provider: meta.provider,
  apiFormat: meta.apiFormat,
  runtimeProfile: meta.invalidRuntimeProfile ? '__invalid__' : meta.runtimeProfile,
  supportsImage: meta.supportsImage,
  supportsVideo: meta.supportsVideo,
  supportsThinking: meta.supportsThinking,
  thinkingConfig: meta.thinkingConfig,
  requestCapabilities: meta.requestCapabilities,
  supportsToolCalling: meta.supportsToolCalling,
  agenticReady: meta.agenticReady,
  contextWindow: meta.contextWindow,
  presetContextWindows: meta.presetContextWindows,
  contextWindowOptions: parseContextWindowOptions(meta.contextWindowOptions),
  presetContextWindowOptions: meta.presetContextWindowOptions,
  maxTokens: meta.maxTokens,
  requestMaxTokens: meta.requestMaxTokens,
  explicitContextCache: meta.explicitContextCache,
  accessible: meta.accessible,
}));

export function updateServerModelMetadata(models: ServerModelMetadataInput[]): boolean {
  const previous = serializeServerModelMetadata(
    getComparableServerModelMetadata(serverModelMetadataCache),
  );
  const nextCache = new Map<string, CachedServerModelMetadata>();
  for (const model of models) {
    const modelId = model.modelId?.trim();
    if (!modelId) continue;

    const runtimeProfile = parseModelRuntimeProfile(model.runtimeProfile);
    const hasRuntimeProfileValue = model.runtimeProfile !== undefined
      && model.runtimeProfile !== null
      && model.runtimeProfile !== '';
    const invalidRuntimeProfile = hasRuntimeProfileValue && !runtimeProfile;
    if (invalidRuntimeProfile) {
      console.warn(
        `[ClaudeSettings] ignored unsupported runtime profile for server model "${modelId}".`,
      );
    }
    const maxTokens = typeof model.maxTokens === 'number' && Number.isSafeInteger(model.maxTokens)
      && model.maxTokens > 0 ? model.maxTokens : undefined;
    const runtimeMetadata = applyModelRuntimeProfileMetadata({
      supportsImage: model.supportsImage,
      supportsVideo: model.supportsVideo,
      supportsThinking: model.supportsThinking,
      contextWindow: model.contextWindow,
      maxTokens,
    }, runtimeProfile);
    const thinkingConfig = runtimeMetadata.supportsThinking === true
      ? parseModelThinkingConfig(model.thinkingConfig)
      : undefined;
    const requestCapabilities = parseLobsterAIRequestCapabilities(model.requestCapabilities);
    const contextWindowOptions = parseContextWindowOptions(model.contextWindowOptions);

    nextCache.set(modelId, {
      modelName: model.modelName,
      provider: model.provider,
      apiFormat: model.apiFormat,
      runtimeProfile,
      ...(invalidRuntimeProfile
        ? { invalidRuntimeProfile: true }
        : {}),
      supportsImage: runtimeMetadata.supportsImage,
      supportsVideo: runtimeMetadata.supportsVideo,
      supportsThinking: runtimeMetadata.supportsThinking,
      thinkingConfig,
      requestCapabilities,
      supportsToolCalling: model.supportsToolCalling,
      agenticReady: model.agenticReady,
      contextWindow: contextWindowOptions && model.contextWindow ? model.contextWindow : runtimeMetadata.contextWindow,
      presetContextWindows: model.presetContextWindows,
      contextWindowOptions,
      presetContextWindowOptions: model.presetContextWindowOptions,
      maxTokens: runtimeMetadata.maxTokens,
      requestMaxTokens: maxTokens && runtimeMetadata.maxTokens && maxTokens < runtimeMetadata.maxTokens
        ? maxTokens : undefined,
      explicitContextCache: model.explicitContextCache,
      accessible: model.accessible,
    });
  }
  const next = serializeServerModelMetadata(getComparableServerModelMetadata(nextCache));
  serverModelMetadataCache = nextCache;
  return previous !== next;
}

/** One `/api/models/available` row; a preset row carries the context window of that preset. */
export type ServerModelResponseEntry = ServerModelMetadataInput & { presetId?: ModelPresetId | null };

/**
 * Cache a `/api/models/available` response. Every reader of that endpoint must
 * come through here: a cache built without the derived preset windows renders a
 * different OpenClaw config, so the next identical response looks changed and
 * restages the gateway config during startup.
 */
export function updateServerModelMetadataFromResponse(models: ServerModelResponseEntry[]): boolean {
  const presetContextWindows = Object.fromEntries(models
    .filter(model => model.presetId)
    .map(model => [model.presetId!, model.contextWindow]));
  const presetContextWindowOptions = Object.fromEntries(models
    .filter(model => model.presetId)
    .map(model => [model.presetId!, parseContextWindowOptions(model.contextWindowOptions)]));
  return updateServerModelMetadata(models.map(model => ({ ...model, presetContextWindows, presetContextWindowOptions })));
}

export function clearServerModelMetadata(): void {
  serverModelMetadataCache.clear();
}

export function getAllServerModelMetadata(): ServerModelMetadata[] {
  return Array.from(serverModelMetadataCache.entries()).map(([modelId, meta]) => ({
    modelId,
    modelName: meta.modelName,
    provider: meta.provider,
    apiFormat: meta.apiFormat,
    runtimeProfile: meta.runtimeProfile,
    supportsImage: meta.supportsImage,
    supportsVideo: meta.supportsVideo,
    supportsThinking: meta.supportsThinking,
    thinkingConfig: meta.thinkingConfig,
    requestCapabilities: meta.requestCapabilities,
    supportsToolCalling: meta.supportsToolCalling,
    agenticReady: meta.agenticReady,
    contextWindow: meta.contextWindow,
    presetContextWindows: meta.presetContextWindows,
    contextWindowOptions: parseContextWindowOptions(meta.contextWindowOptions),
    presetContextWindowOptions: meta.presetContextWindowOptions,
    maxTokens: meta.maxTokens,
    requestMaxTokens: meta.requestMaxTokens,
    explicitContextCache: meta.explicitContextCache,
    accessible: meta.accessible,
  }));
}

export function getServerModelMetadata(modelId: string): ServerModelMetadata | null {
  const normalizedModelId = modelId.trim();
  if (!normalizedModelId) return null;
  const metadata = serverModelMetadataCache.get(normalizedModelId);
  if (!metadata) return null;
  return {
    modelId: normalizedModelId,
    modelName: metadata.modelName,
    provider: metadata.provider,
    apiFormat: metadata.apiFormat,
    runtimeProfile: metadata.runtimeProfile,
    supportsImage: metadata.supportsImage,
    supportsVideo: metadata.supportsVideo,
    supportsThinking: metadata.supportsThinking,
    thinkingConfig: metadata.thinkingConfig,
    requestCapabilities: metadata.requestCapabilities,
    supportsToolCalling: metadata.supportsToolCalling,
    agenticReady: metadata.agenticReady,
    contextWindow: metadata.contextWindow,
    presetContextWindows: metadata.presetContextWindows,
    contextWindowOptions: parseContextWindowOptions(metadata.contextWindowOptions),
    presetContextWindowOptions: metadata.presetContextWindowOptions,
    maxTokens: metadata.maxTokens,
    requestMaxTokens: metadata.requestMaxTokens,
    explicitContextCache: metadata.explicitContextCache,
    accessible: metadata.accessible,
  };
}

export function evaluateServerModelRunGate(modelId: string): ServerModelRunGateResult {
  const normalizedModelId = modelId.trim();
  const cachedMetadata = normalizedModelId
    ? serverModelMetadataCache.get(normalizedModelId)
    : undefined;
  if (!cachedMetadata) {
    return { allowed: false, reason: ServerModelRunGateReason.MetadataMissing };
  }
  if (cachedMetadata.invalidRuntimeProfile) {
    return {
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileUnsupported,
    };
  }

  const metadata = getServerModelMetadata(normalizedModelId);
  if (!metadata) {
    return { allowed: false, reason: ServerModelRunGateReason.MetadataMissing };
  }
  if (!metadata.runtimeProfile) {
    if (isServerKimiK3Candidate(metadata)) {
      return {
        allowed: false,
        reason: ServerModelRunGateReason.RuntimeProfileMissing,
      };
    }
    return { allowed: true, metadata };
  }
  if (metadata.runtimeProfile !== ModelRuntimeProfile.MoonshotKimiK3) {
    return {
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileUnsupported,
    };
  }
  if (metadata.apiFormat?.trim().toLowerCase() !== 'openai') {
    return { allowed: false, reason: ServerModelRunGateReason.TransportUnsupported };
  }
  if (metadata.supportsToolCalling !== true) {
    return { allowed: false, reason: ServerModelRunGateReason.ToolCallingUnavailable };
  }
  if (metadata.agenticReady !== true) {
    return { allowed: false, reason: ServerModelRunGateReason.AgenticNotReady };
  }
  return { allowed: true, metadata };
}

function buildServerFallbackModels(effectiveModelId: string): NonNullable<LocalProviderConfig['models']> {
  const models = getAllServerModelMetadata().map((model) => ({
    id: model.modelId,
    name: model.modelName || model.modelId,
    supportsImage: model.supportsImage,
    supportsVideo: model.supportsVideo,
    supportsThinking: model.supportsThinking,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
  }));

  if (!models.some(model => model.id === effectiveModelId)) {
    const cachedMeta = serverModelMetadataCache.get(effectiveModelId);
    models.unshift({
      id: effectiveModelId,
      name: cachedMeta?.modelName || effectiveModelId,
      supportsImage: cachedMeta?.supportsImage,
      supportsVideo: cachedMeta?.supportsVideo,
      supportsThinking: cachedMeta?.supportsThinking,
      contextWindow: cachedMeta?.contextWindow,
      maxTokens: cachedMeta?.maxTokens,
    });
  }

  return models;
}

function normalizeProviderModels(providerName: string, models?: ProviderModelInputConfig[]): ProviderModelConfig[] {
  return (models ?? [])
    .filter(model => model.id?.trim())
    .map(model => {
      const contextWindow = ProviderRegistry.resolveModelContextWindow(
        providerName,
        model.id,
        model.contextWindow,
      );
      const supportsThinking = ProviderRegistry.resolveModelSupportsThinking(
        providerName,
        model.id,
        model.supportsThinking,
        model.capabilityOverrides?.thinking,
      );
      const supportsVideo = ProviderRegistry.resolveModelSupportsVideo(
        providerName,
        model.id,
        model.supportsVideo,
      );
      const maxTokens = ProviderRegistry.resolveModelMaxTokens(
        providerName,
        model.id,
        model.maxTokens,
      );
      const { thinkingLevelMap: rawThinkingLevelMap, ...restModel } = model;
      const thinkingLevelMap = supportsThinking
        ? sanitizeModelThinkingLevelMap(rawThinkingLevelMap)
        : undefined;
      return {
        ...restModel,
        name: model.name || model.id,
        supportsImage: ProviderRegistry.resolveModelSupportsImage(
          providerName,
          model.id,
          model.supportsImage,
          model.capabilityOverrides?.image,
        ),
        ...(supportsVideo ? { supportsVideo } : {}),
        ...(supportsThinking ? { supportsThinking } : {}),
        ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
      };
    });
}

const getStore = (): SqliteStore | null => {
  if (!storeGetter) {
    return null;
  }
  return storeGetter();
};

type MatchedProvider = {
  providerName: string;
  providerConfig: LocalProviderConfig;
  modelId: string;
  apiFormat: AnthropicApiFormat;
  baseURL: string;
  runtimeProfile?: ModelRuntimeProfileType;
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  capabilityOverrides?: ModelCapabilityOverrides;
  thinkingConfig?: ModelThinkingConfig;
  requestCapabilities?: LobsterAIRequestCapability[];
  modelName?: string;
  contextWindow?: number;
  maxTokens?: number;
  geminiNative?: boolean;
};

function getEffectiveProviderApiFormat(providerName: string, apiFormat: unknown): AnthropicApiFormat {
  if (
    providerName === ProviderName.OpenAI
    || providerName === ProviderName.Gemini
    || providerName === ProviderName.Xai
    || providerName === ProviderName.StepFun
    || providerName === ProviderName.Youdaozhiyun
    || providerName === ProviderName.Copilot
    || providerName === ProviderName.Nvidia
    || ProviderRegistry.isCatalogRouted(providerName)
  ) {
    return 'openai';
  }
  // Like the built-in Gemini provider: not Anthropic; native routing is
  // carried separately as geminiNative.
  if (usesCustomGeminiApiFormat(providerName, apiFormat)) {
    return 'openai';
  }
  if (providerName === ProviderName.Anthropic) {
    return 'anthropic';
  }
  return normalizeProviderApiFormat(apiFormat);
}

function providerRequiresApiKey(providerName: string): boolean {
  return providerName !== ProviderName.Ollama
    && providerName !== ProviderName.LmStudio
    && providerName !== ProviderName.Copilot;
}

function shouldUseOpenAICodexOAuth(providerName: string, providerConfig: LocalProviderConfig): boolean {
  if (providerName !== ProviderName.OpenAI) {
    return false;
  }
  if (providerConfig.authType === 'oauth') {
    return true;
  }
  if (providerConfig.apiKey?.trim()) {
    return false;
  }
  return readOpenAICodexAuthFile() !== null;
}

/**
 * xAI OAuth mode: the credential lives in the OpenClaw auth-profiles store
 * (written by xaiAuth.ts) and the runtime's bundled xai plugin injects and
 * refreshes the Bearer token, so no local API key exists in oauth mode.
 */
function shouldUseXaiOAuth(providerName: string, providerConfig: LocalProviderConfig): boolean {
  return providerName === ProviderName.Xai && providerConfig.authType === 'oauth';
}

function tryLobsteraiServerFallback(modelId?: string): MatchedProvider | null {
  const tokens = authTokensGetter?.();
  const serverBaseUrl = serverBaseUrlGetter?.();
  if (!tokens?.accessToken || !serverBaseUrl) return null;
  const effectiveModelId = modelId?.trim() || '';
  if (!effectiveModelId) return null;
  const baseURL = `${serverBaseUrl}/api/proxy/v1`;
  const cachedMeta = serverModelMetadataCache.get(effectiveModelId);
  const effectiveApiFormat = cachedMeta?.apiFormat
    ? normalizeProviderApiFormat(cachedMeta.apiFormat)
    : 'openai';
  console.debug('[ClaudeSettings] lobsterai-server provider resolved:', {
    baseURL,
    modelId: effectiveModelId,
    apiFormat: effectiveApiFormat,
    supportsImage: cachedMeta?.supportsImage,
    supportsThinking: cachedMeta?.supportsThinking,
    thinkingConfig: cachedMeta?.thinkingConfig,
  });
  return {
    providerName: ProviderName.LobsteraiServer,
    providerConfig: { enabled: true, apiKey: tokens.accessToken, baseUrl: baseURL, apiFormat: effectiveApiFormat, models: buildServerFallbackModels(effectiveModelId) },
    modelId: effectiveModelId,
    apiFormat: effectiveApiFormat,
    baseURL,
    runtimeProfile: cachedMeta?.runtimeProfile,
    supportsImage: cachedMeta?.supportsImage,
    supportsVideo: cachedMeta?.supportsVideo,
    supportsThinking: cachedMeta?.supportsThinking,
    thinkingConfig: cachedMeta?.thinkingConfig,
    requestCapabilities: cachedMeta?.requestCapabilities,
    modelName: cachedMeta?.modelName,
    contextWindow: cachedMeta?.contextWindow,
    maxTokens: cachedMeta?.maxTokens,
  };
}

function resolveMatchedProvider(appConfig: AppConfig): { matched: MatchedProvider | null; error?: string } {
  const providers = appConfig.providers ?? {};

  const resolveFallbackModel = (): {
    providerName: string;
    providerConfig: LocalProviderConfig;
    modelId: string;
  } | null => {
    for (const [providerName, providerConfig] of Object.entries(providers)) {
      if (!providerConfig?.enabled || !providerConfig.models || providerConfig.models.length === 0) {
        continue;
      }
      const fallbackModel = providerConfig.models.find((model) => model.id?.trim());
      if (!fallbackModel) {
        continue;
      }
      return {
        providerName,
        providerConfig,
        modelId: fallbackModel.id.trim(),
      };
    }
    return null;
  };

  const configuredModelId = appConfig.model?.defaultModel?.trim();
  let modelId = configuredModelId || '';
  if (!modelId) {
    const fallback = resolveFallbackModel();
    if (!fallback) {
      const serverFallback = tryLobsteraiServerFallback(configuredModelId);
      if (serverFallback) return { matched: serverFallback };
      return { matched: null, error: 'No available model configured in enabled providers.' };
    }
    modelId = fallback.modelId;
  }

  let providerEntry: [string, LocalProviderConfig] | undefined;
  const preferredProviderName = appConfig.model?.defaultModelProvider?.trim();

  // Handle lobsterai-server provider: dynamically construct from auth tokens
  if (preferredProviderName === ProviderName.LobsteraiServer) {
    const serverMatch = tryLobsteraiServerFallback(modelId);
    if (serverMatch) {
      return { matched: serverMatch };
    }
  }

  if (preferredProviderName) {
    const preferredProvider = providers[preferredProviderName];
    if (
      preferredProvider?.enabled
      && preferredProvider.models?.some((model) => model.id === modelId)
    ) {
      providerEntry = [preferredProviderName, preferredProvider];
    }
  }

  if (!providerEntry) {
    providerEntry = Object.entries(providers).find(([, provider]) => {
      if (!provider?.enabled || !provider.models) {
        return false;
      }
      return provider.models.some((model) => model.id === modelId);
    });
  }

  if (!providerEntry) {
    const fallback = resolveFallbackModel();
    if (fallback) {
      modelId = fallback.modelId;
      providerEntry = [fallback.providerName, fallback.providerConfig];
    } else {
      const serverFallback = tryLobsteraiServerFallback(modelId);
      if (serverFallback) return { matched: serverFallback };
      return { matched: null, error: `No enabled provider found for model: ${modelId}` };
    }
  }

  const [providerName, storedProviderConfig] = providerEntry;
  const providerConfig = shouldUseOpenAICodexOAuth(providerName, storedProviderConfig)
    ? { ...storedProviderConfig, authType: 'oauth' as const }
    : storedProviderConfig;
  const normalizedProviderModels = normalizeProviderModels(providerName, providerConfig.models);

  // MiniMax OAuth mode guard: if OAuth is selected but login has not been completed
  // (no access token), do not use the stale API key as an OAuth token.
  if (providerName === ProviderName.Minimax && (providerConfig as any).authType === 'oauth' && !(providerConfig as any).oauthAccessToken) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: 'MiniMax OAuth mode selected but login not completed.' };
  }

  // xAI OAuth mode guard: without a credential in the OpenClaw auth-profiles
  // store the provider cannot serve requests yet.
  if (shouldUseXaiOAuth(providerName, providerConfig) && !hasXaiOAuthCredential()) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: 'xAI OAuth mode selected but login not completed.' };
  }

  let apiFormat = getEffectiveProviderApiFormat(providerName, providerConfig.apiFormat);
  const geminiNative = usesCustomGeminiApiFormat(providerName, providerConfig.apiFormat);
  let baseURL = geminiNative
    ? normalizeGeminiApiBaseUrl(providerConfig.baseUrl ?? '')
    : providerConfig.baseUrl?.trim();

  if (providerConfig.codingPlanEnabled) {
    const resolved = resolveCodingPlanBaseUrl(providerName, true, apiFormat, baseURL ?? '');
    baseURL = resolved.baseUrl;
    apiFormat = resolved.effectiveFormat;
  }

  const isCatalogRouted = ProviderRegistry.isCatalogRouted(providerName);
  if (!baseURL && !isCatalogRouted) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: `Provider ${providerName} is missing base URL.` };
  }
  const resolvedBaseURL = baseURL ?? '';

   // Check for API key or OAuth credentials
  const hasApiKey = providerConfig.apiKey?.trim();
  const hasOAuthCreds =
    (providerName === ProviderName.Minimax && (providerConfig as any).authType === 'oauth' && !!(providerConfig as any).oauthAccessToken?.trim())
    || shouldUseOpenAICodexOAuth(providerName, providerConfig)
    || (shouldUseXaiOAuth(providerName, providerConfig) && hasXaiOAuthCredential());
  if (apiFormat === 'anthropic' && providerRequiresApiKey(providerName) && !providerConfig.apiKey?.trim() && !hasApiKey && !hasOAuthCreds) {
    const serverFallback = tryLobsteraiServerFallback(modelId);
    if (serverFallback) return { matched: serverFallback };
    return { matched: null, error: `Provider ${providerName} requires API key for Anthropic-compatible mode.` };
  }

  const matchedModel = normalizedProviderModels.find((m) => m.id === modelId);

  return {
    matched: {
      providerName,
      providerConfig: {
        ...providerConfig,
        models: normalizedProviderModels,
      },
      modelId,
      apiFormat,
      baseURL: resolvedBaseURL,
      supportsImage: matchedModel?.supportsImage,
      supportsVideo: matchedModel?.supportsVideo,
      supportsThinking: matchedModel?.supportsThinking,
      ...(matchedModel?.capabilityOverrides
        ? { capabilityOverrides: matchedModel.capabilityOverrides }
        : {}),
      modelName: matchedModel?.name,
      contextWindow: matchedModel?.contextWindow,
      maxTokens: matchedModel?.maxTokens,
      ...(geminiNative ? { geminiNative } : {}),
    },
  };
}

/**
 * Resolve the raw API config directly from the app config,
 * without requiring the OpenAI compatibility proxy.
 * Used by OpenClaw config sync which has its own model routing.
 */
export function resolveRawApiConfig(): ApiConfigResolution {
  const sqliteStore = getStore();
  if (!sqliteStore) {
    console.debug('[ClaudeSettings] resolveRawApiConfig: store is null, storeGetter not set yet');
    return { config: null, error: 'Store is not initialized.' };
  }
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig) {
    console.debug('[ClaudeSettings] resolveRawApiConfig: app_config not found in store');
    return { config: null, error: 'Application config not found.' };
  }
  const { matched, error } = resolveMatchedProvider(appConfig);
  if (!matched) {
    const providerKeys = Object.keys(appConfig.providers ?? {});
    const defaultModel = appConfig.model?.defaultModel;
    const defaultProvider = appConfig.model?.defaultModelProvider;
    console.debug(`[ClaudeSettings] resolveRawApiConfig: no matched provider, error=${error}, providers=[${providerKeys.join(',')}], defaultModel=${defaultModel}, defaultProvider=${defaultProvider}`);
    return { config: null, error };
  }
  let apiKey = matched.providerConfig.apiKey?.trim() || '';
  let effectiveBaseURL = matched.baseURL;
  let effectiveApiFormat = matched.apiFormat;

  // Handle MiniMax OAuth: use oauthAccessToken and oauthBaseUrl (independent of apiKey)
  if (matched.providerName === ProviderName.Minimax && (matched.providerConfig as any).authType === 'oauth') {
    const oauthToken = (matched.providerConfig as any).oauthAccessToken?.trim();
    const oauthBaseUrl = (matched.providerConfig as any).oauthBaseUrl?.trim();
    if (oauthToken) {
      apiKey = oauthToken;
      if (oauthBaseUrl) effectiveBaseURL = oauthBaseUrl;
      effectiveApiFormat = 'anthropic';
    }
  }

  console.log('[ClaudeSettings] resolved raw API config:', JSON.stringify({
    providerName: matched.providerName,
    modelId: matched.modelId,
    apiFormat: effectiveApiFormat,
    runtimeProfile: matched.runtimeProfile,
    supportsImage: matched.supportsImage,
    supportsVideo: matched.supportsVideo,
    supportsThinking: matched.supportsThinking,
    contextWindow: matched.contextWindow,
    maxTokens: matched.maxTokens,
    codingPlanEnabled: !!matched.providerConfig.codingPlanEnabled,
    authType: matched.providerConfig.authType,
  }));
  // OpenClaw's gateway requires a non-empty apiKey for every provider — even
  // local servers (Ollama, vLLM, etc.) that don't enforce auth.  When the user
  // leaves the key blank we supply a placeholder so the gateway doesn't reject
  // the request with "No API key found for provider".
  const effectiveApiKey = apiKey
    || (!providerRequiresApiKey(matched.providerName) ? 'sk-lobsterai-local' : '');
  const openaiApiMode = resolveProviderOpenAIApiMode(matched.providerName, {
    ...matched.providerConfig,
    apiFormat: effectiveApiFormat,
  });
  return {
    config: {
      apiKey: effectiveApiKey,
      baseURL: effectiveBaseURL,
      model: matched.modelId,
      apiType: effectiveApiFormat === 'anthropic' ? 'anthropic' : 'openai',
    },
    providerMetadata: {
      providerName: matched.providerName,
      authType: matched.providerConfig.authType,
      codingPlanEnabled: !!matched.providerConfig.codingPlanEnabled,
      runtimeProfile: matched.runtimeProfile,
      supportsImage: matched.supportsImage,
      supportsVideo: matched.supportsVideo,
      supportsThinking: matched.supportsThinking,
      ...(matched.capabilityOverrides ? { capabilityOverrides: matched.capabilityOverrides } : {}),
      thinkingConfig: matched.thinkingConfig,
      requestCapabilities: matched.requestCapabilities,
      modelName: matched.modelName,
      contextWindow: matched.contextWindow,
      maxTokens: matched.maxTokens,
      ...(openaiApiMode ? { openaiApiMode } : {}),
      ...(matched.geminiNative ? { geminiNative: true } : {}),
    },
  };
}

/**
 * Collect apiKeys for ALL configured providers (not just the currently selected one).
 * Used by OpenClaw config sync to pre-register all apiKeys as env vars at gateway
 * startup, so switching between providers doesn't require a process restart.
 *
 * Returns a map of env-var-safe provider name → apiKey.
 */
export function resolveAllProviderApiKeys(): Record<string, string> {
  const result: Record<string, string> = {};

  // lobsterai-server token is now managed by the token proxy
  // (openclawTokenProxy.ts) — no longer injected as an env var.
  const shouldInjectServerToken = !getOpenClawTokenProxyPort() && !isModelGatewayConfigured();
  if (shouldInjectServerToken) {
    const tokens = authTokensGetter?.();
    const serverBaseUrl = serverBaseUrlGetter?.();
    if (tokens?.accessToken && serverBaseUrl) {
      result.SERVER = tokens.accessToken;
    }
  }

  // All configured custom providers
  const sqliteStore = getStore();
  if (!sqliteStore) return result;
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig?.providers) return result;

  for (const [providerName, providerConfig] of Object.entries(appConfig.providers)) {
    if (!providerConfig?.enabled) continue;
    if (shouldUseOpenAICodexOAuth(providerName, providerConfig)) {
      continue;
    }
    // xAI OAuth: the Bearer comes from the OpenClaw auth-profiles store, no env key.
    if (shouldUseXaiOAuth(providerName, providerConfig)) {
      continue;
    }
    // For MiniMax OAuth, inject oauthAccessToken instead of apiKey
    let apiKey = providerConfig.apiKey?.trim();
    if (providerName === ProviderName.Minimax && (providerConfig as any).authType === 'oauth') {
      const oauthToken = (providerConfig as any).oauthAccessToken?.trim();
      if (!oauthToken) continue; // OAuth not completed, skip
      apiKey = oauthToken;
    } else if (!apiKey && providerRequiresApiKey(providerName)) {
      continue;
    }
    const envName = providerName.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    result[envName] = apiKey || 'sk-lobsterai-local';
  }

  const D = gwDiagTs;
  console.log(`${D()} resolveAllProviderApiKeys: hasServer=${!!result.SERVER} providers=[${Object.keys(result).filter(k => k !== 'SERVER').join(',')}]`);

  return result;
}


export type ProviderRawConfig = {
  providerName: string;
  baseURL: string;
  apiKey: string;
  apiType: 'anthropic' | 'openai';
  openaiApiMode?: OpenAIApiMode;
  geminiNative?: boolean;
  authType?: ProviderConfig['authType'];
  codingPlanEnabled: boolean;
  models: ProviderModelConfig[];
};

export type ProviderSourceEntry = {
  providerName: string;
  codingPlanEnabled: boolean;
  authType?: ProviderConfig['authType'];
  displayName?: string;
};

/**
 * Lightweight view of every configured provider (enabled or not) for
 * classifying which Settings entry a runtime error's provider id belongs to.
 */
export function listProviderSourceEntries(): ProviderSourceEntry[] {
  const sqliteStore = getStore();
  const appConfig = sqliteStore?.get<AppConfig>('app_config');
  if (!appConfig?.providers) return [];

  const entries: ProviderSourceEntry[] = [];
  for (const [providerName, providerConfig] of Object.entries(appConfig.providers)) {
    if (!providerConfig) continue;
    entries.push({
      providerName,
      codingPlanEnabled: !!providerConfig.codingPlanEnabled,
      authType: providerConfig.authType,
      displayName: providerConfig.displayName?.trim() || undefined,
    });
  }
  return entries;
}

export function resolveAllEnabledProviderConfigs(): ProviderRawConfig[] {
  const sqliteStore = getStore();
  if (!sqliteStore) return [];
  const appConfig = sqliteStore.get<AppConfig>('app_config');
  if (!appConfig?.providers) return [];

  const result: ProviderRawConfig[] = [];

  for (const [providerName, providerConfig] of Object.entries(appConfig.providers)) {
    if (!providerConfig?.enabled) continue;
    if (providerName === ProviderName.LobsteraiServer) continue;

    // When minimax is in OAuth mode, use oauthAccessToken and oauthBaseUrl
    // (independent from the user's manually entered apiKey/baseUrl).
    // This must come before the apiKey emptiness check below.
    if (providerName === ProviderName.Minimax && (providerConfig as any).authType === 'oauth') {
      const oauthToken = (providerConfig as any).oauthAccessToken?.trim();
      if (!oauthToken) continue; // OAuth not completed, skip
      const oauthBaseUrl = ((providerConfig as any).oauthBaseUrl?.trim()) || providerConfig.baseUrl?.trim() || '';
      if (!oauthBaseUrl) continue;
      const models = normalizeProviderModels(providerName, providerConfig.models);
      if (models.length === 0) continue;
      result.push({
        providerName,
        baseURL: oauthBaseUrl,
        apiKey: oauthToken,
        apiType: 'anthropic',
        authType: providerConfig.authType,
        codingPlanEnabled: false,
        models,
      });
      continue;
    }

    if (shouldUseOpenAICodexOAuth(providerName, providerConfig)) {
      const baseURL = providerConfig.baseUrl?.trim() || 'https://api.openai.com/v1';
      const models = normalizeProviderModels(providerName, providerConfig.models);
      if (models.length === 0) continue;
      result.push({
        providerName,
        baseURL,
        apiKey: '',
        apiType: 'openai',
        openaiApiMode: OpenAIApiMode.Responses,
        authType: 'oauth',
        codingPlanEnabled: false,
        models,
      });
      continue;
    }

    // xAI OAuth: declare the provider only once login has completed, so the
    // gateway never sees an xai provider it cannot authenticate.
    if (shouldUseXaiOAuth(providerName, providerConfig)) {
      if (!hasXaiOAuthCredential()) continue;
      const baseURL = providerConfig.baseUrl?.trim() || 'https://api.x.ai/v1';
      const models = normalizeProviderModels(providerName, providerConfig.models);
      if (models.length === 0) continue;
      result.push({
        providerName,
        baseURL,
        apiKey: '',
        apiType: 'openai',
        authType: 'oauth',
        codingPlanEnabled: false,
        models,
      });
      continue;
    }

    const apiKey = providerConfig.apiKey?.trim() || '';
    if (!apiKey && providerRequiresApiKey(providerName)) continue;

    const geminiNative = usesCustomGeminiApiFormat(providerName, providerConfig.apiFormat);
    const baseURL = geminiNative
      ? normalizeGeminiApiBaseUrl(providerConfig.baseUrl ?? '')
      : providerConfig.baseUrl?.trim() || '';

    let effectiveBaseURL = baseURL;
    let effectiveApiFormat = getEffectiveProviderApiFormat(providerName, providerConfig.apiFormat);

    if (providerConfig.codingPlanEnabled) {
      const resolved = resolveCodingPlanBaseUrl(providerName, true, effectiveApiFormat, effectiveBaseURL);
      effectiveBaseURL = resolved.baseUrl;
      effectiveApiFormat = resolved.effectiveFormat;
    }

    if (!effectiveBaseURL && !ProviderRegistry.isCatalogRouted(providerName)) continue;

    const models = normalizeProviderModels(providerName, providerConfig.models);
    if (models.length === 0) continue;

    const openaiApiMode = resolveProviderOpenAIApiMode(providerName, {
      ...providerConfig,
      apiFormat: effectiveApiFormat,
    });
    result.push({
      providerName,
      baseURL: effectiveBaseURL,
      apiKey: apiKey || 'sk-lobsterai-local',
      apiType: effectiveApiFormat === 'anthropic' ? 'anthropic' : 'openai',
      ...(openaiApiMode ? { openaiApiMode } : {}),
      ...(geminiNative ? { geminiNative } : {}),
      authType: providerConfig.authType,
      codingPlanEnabled: !!providerConfig.codingPlanEnabled,
      models,
    });
  }

  return result;
}

/**
 * Returns the long-lived GitHub OAuth token used by OpenClaw's built-in
 * github-copilot provider to exchange for short-lived Copilot API tokens.
 * OpenClaw reads this from the COPILOT_GITHUB_TOKEN env var.
 */
export function getCopilotGithubToken(): string | null {
  const sqliteStore = getStore();
  if (!sqliteStore) return null;
  const token = sqliteStore.get<string>('github_copilot_github_token');
  return token?.trim() || null;
}
