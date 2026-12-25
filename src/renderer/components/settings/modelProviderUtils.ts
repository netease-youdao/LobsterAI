/**
 * Shared types, constants, and utility functions for model/provider settings.
 * Used by both Settings.tsx and ModelSettingsSection.tsx.
 */
import {
  ApiFormat,
  buildModelCapabilityOverrides,
  isOpenAIApiModeAvailable,
  type ModelCapabilityOverrides,
  ModelRuntimeProfile,
  ModelRuntimeProfileSource,
  normalizeGeminiApiBaseUrl,
  normalizeModelIdForComparison,
  OpenAIApiMode,
  OpenClawApi,
  ProviderAuthType,
  ProviderName,
  ProviderRegistry,
  resolveModelRuntimeProfile,
  resolveProviderOpenAIApiMode,
  supportsGeminiApiFormatSelection,
  usesCustomGeminiApiFormat,
} from '../../../shared/providers';
import { type AppConfig, defaultConfig, getVisibleProviders, isCustomProvider } from '../../config';
import { i18nService } from '../../services/i18n';

export const CUSTOM_PROVIDER_KEYS = [
  'custom_0', 'custom_1', 'custom_2', 'custom_3', 'custom_4',
  'custom_5', 'custom_6', 'custom_7', 'custom_8', 'custom_9',
  'custom_10', 'custom_11', 'custom_12', 'custom_13', 'custom_14',
  'custom_15', 'custom_16', 'custom_17', 'custom_18', 'custom_19',
  'custom_20', 'custom_21', 'custom_22', 'custom_23', 'custom_24',
  'custom_25', 'custom_26', 'custom_27', 'custom_28', 'custom_29',
] as const;

export const providerKeys = [
  ...Object.values(ProviderName).filter(id => id !== ProviderName.Custom && id !== ProviderName.LobsteraiServer),
  ...CUSTOM_PROVIDER_KEYS,
] as const;

type BuiltinProviderType = ProviderName;
type CustomProviderType = (typeof CUSTOM_PROVIDER_KEYS)[number];
export type ProviderType = BuiltinProviderType | CustomProviderType;
export type ProvidersConfig = NonNullable<AppConfig['providers']>;
export type ProviderConfig = ProvidersConfig[string];
export type Model = NonNullable<ProviderConfig['models']>[number];

export const hasEquivalentProviderModelId = (
  models: Array<Pick<Model, 'id'>>,
  modelId: string,
  excludedModelId?: string | null,
): boolean => {
  const trimmedModelId = modelId.trim();
  const normalizedModelId = normalizeModelIdForComparison(modelId);
  if (!trimmedModelId) {
    return false;
  }
  return models.some(model => (
    model.id !== excludedModelId
    && (
      model.id.trim() === trimmedModelId
      || (
        normalizedModelId === 'kimik3'
        && normalizeModelIdForComparison(model.id) === normalizedModelId
      )
    )
  ));
};

export const CONTEXT_WINDOW_MIN = 4_096;
export const CONTEXT_WINDOW_MAX = 4_000_000;
export const CONTEXT_WINDOW_PRESETS = [
  { label: '128K', value: 128_000 },
  { label: '200K', value: 200_000 },
  { label: '1M', value: 1_000_000 },
] as const;

/**
 * Parses an optional context window input from the model editor. Empty input
 * returns undefined (automatic inference). Accepts whole numbers with common
 * digit separators as well as `K`/`M` shorthand (e.g. `128K`, `1M`).
 */
export const parseContextWindowInput = (input: string): number | null | undefined => {
  const normalized = input.trim().toLowerCase().replace(/[\s,_]/g, '');
  if (!normalized) {
    return undefined;
  }
  const match = normalized.match(/^(\d+(?:\.\d+)?)(k|m)?$/);
  if (!match) {
    return null;
  }
  let num = Number(match[1]);
  if (!Number.isFinite(num)) {
    return null;
  }
  if (match[2] === 'k') {
    num *= 1_000;
  } else if (match[2] === 'm') {
    num *= 1_000_000;
  } else if (!Number.isInteger(num)) {
    return null;
  }
  const result = Math.round(num);
  return result >= CONTEXT_WINDOW_MIN && result <= CONTEXT_WINDOW_MAX ? result : null;
};

/** Formats a token count concisely for model list badges (e.g. `128K`, `1M`). */
export const formatCompactTokenCount = (value: number): string => {
  if (value >= 1_000_000) {
    // 1_048_576 (1 MiB) and 1_000_000 both display cleanly as 1M on badges.
    if (value === 1_048_576 || value === 1_000_000) return '1M';
    const millions = value / 1_000_000;
    return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    return `${Math.round(value / 1_000)}K`;
  }
  return String(value);
};

export const MAX_OUTPUT_TOKENS_MIN = 1024;
export const MAX_OUTPUT_TOKENS_MAX = 2_000_000;

/**
 * Parses the optional per-model output cap from the model editor. Empty input
 * returns undefined so the cap is inferred; anything that is not an integer in
 * the supported range returns null.
 */
export const parseMaxOutputTokensInput = (input: string): number | null | undefined => {
  const normalized = input.trim().replace(/[\s,_]/g, '');
  if (!normalized) {
    return undefined;
  }
  if (!/^\d+$/.test(normalized)) {
    return null;
  }
  const value = Number(normalized);
  return value >= MAX_OUTPUT_TOKENS_MIN && value <= MAX_OUTPUT_TOKENS_MAX ? value : null;
};

export const resolveModelSupportsImageForProvider = (
  providerName: string,
  model: { id: string; supportsImage?: boolean; capabilityOverrides?: ModelCapabilityOverrides },
): boolean => ProviderRegistry.resolveModelSupportsImage(
  providerName,
  model.id,
  model.supportsImage,
  model.capabilityOverrides?.image,
);

/**
 * Compute `capabilityOverrides` when saving the Model Editor form without
 * accidentally locking untouched default `false` toggles over registry defaults.
 */
export const resolveModelEditorCapabilityOverrides = (params: {
  provider: string;
  modelId: string;
  selected: { supportsImage: boolean; supportsThinking: boolean };
  touched: { image: boolean; thinking: boolean };
  isEditing: boolean;
  existingOverrides?: ModelCapabilityOverrides;
  runtimeProfile?: ModelRuntimeProfile;
}): ModelCapabilityOverrides | undefined => {
  const computed = buildModelCapabilityOverrides(
    params.provider,
    params.modelId,
    params.selected,
    params.runtimeProfile,
  );
  const image = params.touched.image
    ? computed?.image
    : params.isEditing
      ? params.existingOverrides?.image
      : (params.selected.supportsImage ? computed?.image : undefined);
  const thinking = params.touched.thinking
    ? computed?.thinking
    : params.isEditing
      ? params.existingOverrides?.thinking
      : (params.selected.supportsThinking ? computed?.thinking : undefined);

  const result: ModelCapabilityOverrides = {};
  if (image !== undefined) result.image = image;
  if (thinking !== undefined) result.thinking = thinking;
  return Object.keys(result).length > 0 ? result : undefined;
};

export const getOpenClawProviderIdForConfig = (
  providerName: string,
  providerConfig: ProviderConfig,
): string => ProviderRegistry.getOpenClawProviderIdForConfig(providerName, providerConfig);

export const providerRequiresApiKey = (provider: ProviderType) => provider !== ProviderName.Ollama
  && provider !== ProviderName.LmStudio
  && provider !== ProviderName.Copilot;

export const hasProviderAuthConfigured = (provider: ProviderType, config: ProviderConfig): boolean => {
  if (provider === ProviderName.Ollama || provider === ProviderName.LmStudio) {
    return true;
  }

  if (provider === ProviderName.Minimax) {
    if (config.authType === ProviderAuthType.ApiKey) {
      return config.apiKey.trim().length > 0;
    }
    return (config.oauthAccessToken?.trim().length ?? 0) > 0;
  }

  if (provider === ProviderName.OpenAI && config.authType === ProviderAuthType.OAuth) {
    return true;
  }

  // xAI OAuth: the credential lives in the OpenClaw auth-profiles store, not
  // in the renderer config. Settings reconciles authType back to apikey when
  // no credential exists (same pattern as OpenAI ChatGPT OAuth).
  if (provider === ProviderName.Xai && config.authType === ProviderAuthType.OAuth) {
    return true;
  }

  if (provider === ProviderName.Copilot) {
    return config.authType === ProviderAuthType.OAuth;
  }

  return config.apiKey.trim().length > 0;
};

const normalizeBaseUrl = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, '').toLowerCase();

export const normalizeApiFormat = (value: unknown): 'anthropic' | 'openai' => (
  value === 'openai' ? 'openai' : 'anthropic'
);

export const getFixedApiFormatForProvider = (provider: string): 'anthropic' | 'openai' | 'gemini' | null => {
  if (provider === 'openai' || provider === 'stepfun') {
    return 'openai';
  }
  if (
    provider === ProviderName.Youdaozhiyun
    || provider === ProviderName.Copilot
    || provider === ProviderName.Qianfan
    || provider === ProviderName.Xai
    || provider === ProviderName.Nvidia
    || ProviderRegistry.isCatalogRouted(provider)
  ) {
    return 'openai';
  }
  if (provider === 'moonshot') {
    return 'openai';
  }
  if (provider === 'anthropic') {
    return 'anthropic';
  }
  if (provider === 'gemini') {
    return 'gemini';
  }
  return null;
};

export const getEffectiveApiFormat = (provider: string, value: unknown): 'anthropic' | 'openai' | 'gemini' => {
  // Older/imported Moonshot configs can still contain the Anthropic route.
  // Respect that persisted transport so Settings and connection tests do not
  // claim K3 OpenAI compatibility while main actually runs Anthropic.
  if (provider === ProviderName.Moonshot && value === 'anthropic') {
    return 'anthropic';
  }
  if (usesCustomGeminiApiFormat(provider, value)) {
    return 'gemini';
  }
  return getFixedApiFormatForProvider(provider) ?? normalizeApiFormat(value);
};

export const shouldShowApiFormatSelector = (
  provider: string,
  value?: unknown,
): boolean => (
  getFixedApiFormatForProvider(provider) === null
  || provider === ProviderName.OpenAI
  || (provider === ProviderName.Moonshot && value === 'anthropic')
);

// UI-only protocol choice; persisted as apiFormat + openaiApiMode.
export const ApiFormatOption = {
  Anthropic: 'anthropic',
  OpenAIChatCompletions: 'openai-chat-completions',
  OpenAIResponses: 'openai-responses',
  Gemini: 'gemini',
} as const;
export type ApiFormatOption = typeof ApiFormatOption[keyof typeof ApiFormatOption];

type OpenAIApiModeConfig = {
  apiFormat?: unknown;
  openaiApiMode?: unknown;
  codingPlanEnabled?: unknown;
  authType?: unknown;
};

export const getApiFormatOptions = (provider: string, config?: OpenAIApiModeConfig): ApiFormatOption[] => {
  if (provider === ProviderName.OpenAI) {
    return [
      ApiFormatOption.OpenAIResponses,
      ApiFormatOption.OpenAIChatCompletions,
    ];
  }
  return [
    ApiFormatOption.OpenAIChatCompletions,
    ApiFormatOption.Anthropic,
    ...(isOpenAIApiModeAvailable(provider, config) ? [ApiFormatOption.OpenAIResponses] : []),
    ...(supportsGeminiApiFormatSelection(provider) ? [ApiFormatOption.Gemini] : []),
  ];
};

export const getApiFormatOption = (provider: string, config: OpenAIApiModeConfig): ApiFormatOption => {
  const apiFormat = getEffectiveApiFormat(provider, config.apiFormat);
  if (apiFormat === 'gemini' && supportsGeminiApiFormatSelection(provider)) {
    return ApiFormatOption.Gemini;
  }
  if (apiFormat !== 'openai') {
    return ApiFormatOption.Anthropic;
  }
  return resolveProviderOpenAIApiMode(provider, { ...config, apiFormat }) === OpenAIApiMode.Responses
    ? ApiFormatOption.OpenAIResponses
    : ApiFormatOption.OpenAIChatCompletions;
};

export const resolveApiFormatOption = (
  option: ApiFormatOption,
): { apiFormat: 'anthropic' | 'openai' | 'gemini'; openaiApiMode: OpenAIApiMode } => {
  switch (option) {
    case ApiFormatOption.Gemini:
      return { apiFormat: 'gemini', openaiApiMode: OpenAIApiMode.ChatCompletions };
    case ApiFormatOption.OpenAIResponses:
      return { apiFormat: 'openai', openaiApiMode: OpenAIApiMode.Responses };
    case ApiFormatOption.OpenAIChatCompletions:
      return { apiFormat: 'openai', openaiApiMode: OpenAIApiMode.ChatCompletions };
    default:
      return { apiFormat: 'anthropic', openaiApiMode: OpenAIApiMode.ChatCompletions };
  }
};

export const getProviderDefaultBaseUrl = (
  provider: ProviderType,
  apiFormat: 'anthropic' | 'openai' | 'gemini'
): string | null => {
  if (apiFormat === 'gemini') return null;
  return ProviderRegistry.getSwitchableBaseUrl(provider, apiFormat) ?? null;
};

export const shouldAutoSwitchProviderBaseUrl = (provider: ProviderType, currentBaseUrl: string): boolean => {
  const anthropicUrl = ProviderRegistry.getSwitchableBaseUrl(provider, 'anthropic');
  const openaiUrl = ProviderRegistry.getSwitchableBaseUrl(provider, 'openai');
  if (!anthropicUrl && !openaiUrl) {
    return false;
  }

  const normalizedCurrent = normalizeBaseUrl(currentBaseUrl);
  return (
    (anthropicUrl ? normalizedCurrent === normalizeBaseUrl(anthropicUrl) : false)
    || (openaiUrl ? normalizedCurrent === normalizeBaseUrl(openaiUrl) : false)
  );
};

export const resolveBaseUrl = (
  provider: ProviderType,
  baseUrl: string,
  apiFormat: 'anthropic' | 'openai' | 'gemini'
): string => {
  if (baseUrl.trim()) {
    if (shouldAutoSwitchProviderBaseUrl(provider, baseUrl) && (apiFormat === 'anthropic' || apiFormat === 'openai')) {
      const switchedUrl = ProviderRegistry.getSwitchableBaseUrl(provider, apiFormat);
      if (switchedUrl) return switchedUrl;
    }
    return baseUrl;
  }
  return getProviderDefaultBaseUrl(provider, apiFormat)
    || defaultConfig.providers?.[provider]?.baseUrl
    || '';
};

export const getDefaultProviders = (): ProvidersConfig => {
  const providers = (defaultConfig.providers ?? {}) as ProvidersConfig;
  const entries = Object.entries(providers) as Array<[string, ProviderConfig]>;
  const secureSuffix = i18nService.t('modelSuffixSecure');
  return Object.fromEntries(
    entries.map(([providerKey, providerConfig]) => [
      providerKey,
      {
        ...providerConfig,
        models: providerConfig.models?.map(model => ({
          ...model,
          name: model.name.replace('(Secure)', secureSuffix),
          supportsImage: resolveModelSupportsImageForProvider(providerKey, model),
        })),
      },
    ])
  ) as ProvidersConfig;
};

export const getDefaultActiveProvider = (language: 'zh' | 'en' = i18nService.getLanguage()): ProviderType => {
  const providers = (defaultConfig.providers ?? {}) as ProvidersConfig;
  const orderedKeys = [...getVisibleProviders(language), ...CUSTOM_PROVIDER_KEYS] as ProviderType[];
  const firstEnabledProvider = orderedKeys.find(providerKey => providers[providerKey]?.enabled);
  return firstEnabledProvider ?? orderedKeys[0] ?? providerKeys[0];
};

export const buildOpenAICompatibleChatCompletionsUrl = (baseUrl: string, provider: string): string => {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (!normalized) {
    return '/v1/chat/completions';
  }
  if (normalized.endsWith('/chat/completions')) {
    return normalized;
  }

  const isGeminiLike = provider === 'gemini' || normalized.includes('generativelanguage.googleapis.com');
  if (isGeminiLike) {
    if (normalized.endsWith('/v1beta/openai') || normalized.endsWith('/v1/openai')) {
      return `${normalized}/chat/completions`;
    }
    if (normalized.endsWith('/v1beta') || normalized.endsWith('/v1')) {
      const betaBase = normalized.endsWith('/v1')
        ? `${normalized.slice(0, -3)}v1beta`
        : normalized;
      return `${betaBase}/openai/chat/completions`;
    }
    return `${normalized}/v1beta/openai/chat/completions`;
  }

  if (provider === ProviderName.Copilot) {
    return `${normalized}/chat/completions`;
  }

  if (/\/v\d+$/.test(normalized)) {
    return `${normalized}/chat/completions`;
  }
  return `${normalized}/v1/chat/completions`;
};

export const buildOpenAIResponsesUrl = (baseUrl: string): string => {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  if (!normalized) {
    return '/v1/responses';
  }
  if (normalized.endsWith('/responses')) {
    return normalized;
  }
  if (normalized.endsWith('/v1')) {
    return `${normalized}/responses`;
  }
  return `${normalized}/v1/responses`;
};

export const shouldUseOpenAIResponsesForProvider = (
  provider: string,
  config?: OpenAIApiModeConfig,
): boolean => {
  if (provider === ProviderName.OpenAI) {
    if (config?.authType === ProviderAuthType.OAuth) {
      return true;
    }
    return resolveProviderOpenAIApiMode(provider, {
      ...config,
      apiFormat: ApiFormat.OpenAI,
    }) === OpenAIApiMode.Responses;
  }
  return resolveProviderOpenAIApiMode(provider, config) === OpenAIApiMode.Responses;
};

export const shouldUseMaxCompletionTokensForOpenAI = (provider: string, modelId?: string): boolean => {
  if (provider !== 'openai') {
    return false;
  }
  const normalizedModel = (modelId ?? '').toLowerCase();
  const resolvedModel = normalizedModel.includes('/')
    ? normalizedModel.slice(normalizedModel.lastIndexOf('/') + 1)
    : normalizedModel;
  return resolvedModel.startsWith('gpt-5')
    || resolvedModel.startsWith('o1')
    || resolvedModel.startsWith('o3')
    || resolvedModel.startsWith('o4');
};

export const CONNECTIVITY_TEST_TOKEN_BUDGET = 64;

/** Native Gemini connectivity probe for custom providers in Gemini format. */
export const buildGeminiConnectionTestRequest = (baseUrl: string, modelId: string): {
  url: string;
  body: Record<string, unknown>;
} => ({
  url: `${normalizeGeminiApiBaseUrl(baseUrl)}/models/${encodeURIComponent(modelId)}:generateContent`,
  body: {
    contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
    generationConfig: { maxOutputTokens: CONNECTIVITY_TEST_TOKEN_BUDGET },
  },
});

export const buildOpenAIConnectionTestRequestBody = (options: {
  provider: ProviderType;
  model: Pick<Model, 'id'>;
  useResponsesApi: boolean;
}): Record<string, unknown> => {
  if (options.useResponsesApi) {
    return {
      model: options.model.id,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
      max_output_tokens: CONNECTIVITY_TEST_TOKEN_BUDGET,
    };
  }

  const runtimeProfile = resolveModelRuntimeProfile({
    source: isCustomProvider(options.provider)
      ? ModelRuntimeProfileSource.Custom
      : ModelRuntimeProfileSource.BuiltIn,
    providerId: options.provider,
    modelId: options.model.id,
    api: OpenClawApi.OpenAICompletions,
  });
  if (runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3) {
    return {
      model: options.model.id,
      messages: [{ role: 'user', content: 'Hi' }],
      max_tokens: CONNECTIVITY_TEST_TOKEN_BUDGET,
      reasoning_effort: 'max',
    };
  }

  const body: Record<string, unknown> = {
    model: options.model.id,
    messages: [{ role: 'user', content: 'Hi' }],
  };
  if (shouldUseMaxCompletionTokensForOpenAI(options.provider, options.model.id)) {
    body.max_completion_tokens = CONNECTIVITY_TEST_TOKEN_BUDGET;
  } else {
    body.max_tokens = CONNECTIVITY_TEST_TOKEN_BUDGET;
  }
  return body;
};
