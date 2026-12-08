import {
  type DecisionModelApiKeys,
  type DecisionModelConfigView,
  type DecisionModelIds,
  DecisionModelProvider,
  DEFAULT_DECISION_MODEL_IDS,
  JEV_LATEST_MODEL,
} from '../../shared/decisionModel/constants';
import { isValidDecisionEndpoint } from '../../shared/decisionModel/endpoint';

export { isValidDecisionEndpoint };

export interface DecisionModelConfig {
  enabled: boolean;
  provider: DecisionModelProvider;
  /** Full POST URL; only the compatible provider uses it. */
  endpoint: string;
  /** Model ID of the selected provider. */
  model: string;
  modelIds: DecisionModelIds;
  /**
   * Key of the selected provider, derived from apiKeys. Also stored, so builds
   * from before per-provider keys still find the active key.
   */
  apiKey: string;
  apiKeys: DecisionModelApiKeys;
}

export const DEFAULT_DECISION_MODEL_CONFIG: DecisionModelConfig = {
  enabled: false,
  provider: DecisionModelProvider.TypeSafe,
  endpoint: '',
  model: DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.TypeSafe],
  modelIds: {},
  apiKey: '',
  apiKeys: {},
};

const PROVIDER_LIST = Object.values(DecisionModelProvider);
const PROVIDERS = new Set<string>(PROVIDER_LIST);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isProvider = (value: unknown): value is DecisionModelProvider =>
  typeof value === 'string' && PROVIDERS.has(value);

/** Keeps trimmed, non-empty string keys of known providers. */
function normalizeApiKeys(raw: unknown): DecisionModelApiKeys {
  const value = isRecord(raw) ? raw : {};
  const apiKeys: DecisionModelApiKeys = {};
  for (const provider of PROVIDER_LIST) {
    const key = value[provider];
    if (typeof key === 'string' && key.trim()) apiKeys[provider] = key.trim();
  }
  return apiKeys;
}

function normalizeModelIds(raw: unknown): DecisionModelIds {
  const value = isRecord(raw) ? raw : {};
  const modelIds: DecisionModelIds = {};
  for (const provider of PROVIDER_LIST) {
    // Keep an explicitly cleared model empty instead of silently falling back.
    const model = value[provider];
    if (typeof model === 'string') modelIds[provider] = model.trim();
  }
  return modelIds;
}

export function normalizeDecisionModelConfig(raw: unknown): DecisionModelConfig {
  const value = isRecord(raw) ? raw : {};
  const provider = isProvider(value.provider) ? value.provider : DEFAULT_DECISION_MODEL_CONFIG.provider;
  const endpoint = typeof value.endpoint === 'string' ? value.endpoint.trim() : '';
  // Older builds stored one apiKey, saved together with the provider it was for.
  const apiKeys = isRecord(value.apiKeys)
    ? normalizeApiKeys(value.apiKeys)
    : normalizeApiKeys({ [provider]: value.apiKey });
  const hasModelFields = 'model' in value || 'modelIds' in value;
  const modelIds = isRecord(value.modelIds)
    ? normalizeModelIds(value.modelIds)
    : normalizeModelIds({ [provider]: value.model });

  // Older builds sent jev-latest for compatible relays without storing a model ID.
  // Preserve that for pre-upgrade compatible setups while leaving fresh setups empty.
  if (
    !hasModelFields
    && modelIds[DecisionModelProvider.Compatible] === undefined
    && (Boolean(apiKeys[DecisionModelProvider.Compatible]) || Boolean(endpoint))
  ) {
    modelIds[DecisionModelProvider.Compatible] = JEV_LATEST_MODEL;
  }

  return {
    enabled: value.enabled === true,
    provider,
    endpoint,
    model: modelIds[provider] ?? DEFAULT_DECISION_MODEL_IDS[provider],
    modelIds,
    apiKey: apiKeys[provider] ?? '',
    apiKeys,
  };
}

/** Applies a renderer update; fields that are absent or malformed keep their current value. */
export function applyDecisionModelConfigUpdate(
  current: DecisionModelConfig,
  update: unknown,
): DecisionModelConfig {
  const patch = isRecord(update) ? update : {};
  const provider = isProvider(patch.provider) ? patch.provider : current.provider;
  const apiKeys: Record<string, unknown> = { ...current.apiKeys };
  const modelIds: Record<string, unknown> = { ...current.modelIds };
  if (isRecord(patch.apiKeys)) {
    for (const keyProvider of PROVIDER_LIST) {
      const key = patch.apiKeys[keyProvider];
      if (typeof key === 'string') apiKeys[keyProvider] = key;
    }
  }
  if (typeof patch.apiKey === 'string') apiKeys[provider] = patch.apiKey;
  if (isRecord(patch.modelIds)) {
    for (const modelProvider of PROVIDER_LIST) {
      const model = patch.modelIds[modelProvider];
      if (typeof model === 'string') modelIds[modelProvider] = model;
    }
  }
  if (typeof patch.model === 'string') modelIds[provider] = patch.model;
  return normalizeDecisionModelConfig({
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled,
    provider,
    endpoint: typeof patch.endpoint === 'string' ? patch.endpoint : current.endpoint,
    modelIds,
    apiKeys,
  });
}

/** Has everything a request needs, regardless of the enabled switch. */
export function isDecisionModelConfigured(config: DecisionModelConfig): boolean {
  if (!config.apiKey.trim() || !config.model.trim()) return false;
  return config.provider !== DecisionModelProvider.Compatible || isValidDecisionEndpoint(config.endpoint);
}

export function isDecisionModelActive(config: DecisionModelConfig): boolean {
  return config.enabled && isDecisionModelConfigured(config);
}

export function toDecisionModelConfigView(config: DecisionModelConfig): DecisionModelConfigView {
  return {
    enabled: config.enabled,
    provider: config.provider,
    endpoint: config.endpoint,
    model: config.model,
    modelIds: { ...config.modelIds },
    apiKey: config.apiKey,
    apiKeys: { ...config.apiKeys },
    active: isDecisionModelActive(config),
  };
}
