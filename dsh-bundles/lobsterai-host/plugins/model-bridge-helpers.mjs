/**
 * Pure compatibility & payload-contract helpers for `lobster-model-bridge`.
 * Zero DSH peer imports so Vitest can test this module directly.
 */

const OPENAI_COMPLETIONS_API = 'openai-completions';
const OPENAI_RESPONSES_API = 'openai-responses';
const OPENAI_CODEX_RESPONSES_API = 'openai-codex-responses';
const AZURE_OPENAI_RESPONSES_API = 'azure-openai-responses';
const ANTHROPIC_MESSAGES_API = 'anthropic-messages';
const GOOGLE_GENERATIVE_AI_API = 'google-generative-ai';

const OPENAI_FAMILY_APIS = new Set([
  OPENAI_COMPLETIONS_API,
  OPENAI_RESPONSES_API,
  OPENAI_CODEX_RESPONSES_API,
  AZURE_OPENAI_RESPONSES_API,
]);

const OPENAI_RESPONSES_FAMILY_APIS = new Set([
  OPENAI_RESPONSES_API,
  OPENAI_CODEX_RESPONSES_API,
  AZURE_OPENAI_RESPONSES_API,
]);

const CATALOG_PROVIDER_CANDIDATES = Object.freeze({
  openai: ['openai'],
  anthropic: ['anthropic'],
  deepseek: ['deepseek'],
  gemini: ['google'],
  zhipu: ['zai', 'zai-coding-cn'],
  moonshot: ['moonshotai', 'moonshotai-cn', 'kimi-coding'],
  minimax: ['minimax', 'minimax-cn'],
  xai: ['xai'],
  openrouter: ['openrouter'],
  'github-copilot': ['github-copilot'],
  xiaomi: ['xiaomi'],
  mimo: ['xiaomi'],
});

const PROVIDER_ID_ALIASES = Object.freeze({
  zai: 'zhipu',
  google: 'gemini',
  'lobsterai-copilot': 'github-copilot',
  'minimax-portal': 'minimax',
  'openai-codex': 'openai',
});

const MOONSHOT_KIMI_K3_PROFILE = 'moonshot-kimi-k3';
const KIMI_K3_REASONING_EFFORT = 'max';
const KIMI_K3_FIXED_SAMPLING_FIELDS = [
  'temperature',
  'top_p',
  'n',
  'presence_penalty',
  'frequency_penalty',
];
const LOBSTERAI_REQUEST_OPTIONS_FIELD = 'lobsterai_options';
const LOBSTERAI_REQUEST_OPTIONS_VERSION = 1;
const MAX_SAFE_DEFAULT_MAX_TOKENS = 131_072;
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const THINKING_LEVEL_SET = new Set(THINKING_LEVELS);
const NON_OFF_THINKING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const USER_CONTEXT_WINDOW_PREFIX = 'user-context:';
export const CONTEXT_WINDOW_EXCEEDED_CODE = 'CONTEXT_WINDOW_EXCEEDED';
export const LOBSTER_PREFLIGHT_OVERFLOW_PREFIX = 'LobsterAI context preflight:';
const PI_AI_SILENT_OVERFLOW_PREFIX = 'pi-ai detected context overflow for model ';
const DEFAULT_PREFLIGHT_OUTPUT_RESERVE = 8_192;
const BLOCK_ESTIMATE_OVERHEAD = 4;
const ROLE_ESTIMATE_OVERHEAD = 4;
const ASCII_LETTER_TOKENS_PER_CHAR = 0.25;
const HIGH_ENTROPY_LETTER_PREFLIGHT_TOKENS_PER_CHAR = 0.7;
const HIGH_ENTROPY_LETTER_CHUNK_TOKENS_PER_CHAR = 0.85;
const ASCII_DIGIT_PREFLIGHT_TOKENS_PER_CHAR = 0.42;
const ASCII_DIGIT_CHUNK_TOKENS_PER_CHAR = 0.65;
const HIGH_ENTROPY_DIGIT_PREFLIGHT_TOKENS_PER_CHAR = 0.72;
const HIGH_ENTROPY_DIGIT_CHUNK_TOKENS_PER_CHAR = 0.85;
const SINGLE_DIGIT_BPE_TOKENS_PER_CHAR = 1.0;
const NEWLINE_PREFLIGHT_TOKENS_PER_CHAR = 0.85;
const NEWLINE_SINGLE_DIGIT_BPE_TOKENS_PER_CHAR = 1.0;
const NEWLINE_CHUNK_TOKENS_PER_CHAR = 1.0;
const ASCII_PUNCT_PREFLIGHT_TOKENS_PER_CHAR = 0.3;
const ASCII_PUNCT_CHUNK_TOKENS_PER_CHAR = 0.5;
const HIGH_ENTROPY_PUNCT_PREFLIGHT_TOKENS_PER_CHAR = 0.75;
const HIGH_ENTROPY_PUNCT_CHUNK_TOKENS_PER_CHAR = 1.0;
const SPACE_LETTER_DOMINANT_TOKENS_PER_CHAR = 0.25;
const SPACE_CJK_DIGIT_TOKENS_PER_CHAR = 0.35;
const SPACE_SINGLE_DIGIT_BPE_TOKENS_PER_CHAR = 1.0;
const CJK_PREFLIGHT_TOKENS_PER_CHAR = 0.6;
const CJK_PRESSURE_TOKENS_PER_CHAR = 0.7;
const CJK_CHUNK_TOKENS_PER_CHAR = 1.0;
const OTHER_NON_ASCII_PREFLIGHT_TOKENS_PER_CHAR = 0.85;
const OTHER_NON_ASCII_CHUNK_TOKENS_PER_CHAR = 1.0;
const SURROGATE_PREFLIGHT_TOKENS_PER_CHAR = 0.75;
const SURROGATE_CHUNK_TOKENS_PER_CHAR = 1.0;
const SINGLE_DIGIT_BPE_MODEL_RE = /qwen|qwq/i;
const PLAN_PROVIDER_ID = 'lobsterai-server';
const ZHIYUN_GATEWAY_HOSTS = new Set([
  'openapi.youdao.com',
  'openapi-idc.youdao.com',
]);
const DEEPSEEK_DISABLED_REASONING_EFFORTS = new Set(['off', 'none']);
// DeepSeek limits each side to 4096 px at 15+ images. Like its native DSH
// adapter, keep one projection per image as the conversation grows.
const PLAN_DEEPSEEK_FLASH_MAX_IMAGE_SIDE = 4096;
const PLAN_DEEPSEEK_FLASH_MODELS = new Set([
  'deepseek-flash',
  'deepseek-flash-youdaoinner',
  'deepseek-flash-tx-youdaoinner',
  'deepseek-v4-flash',
  'deepseek-v4.1-flash',
]);

function isPlanDeepSeekFlash(provider, model) {
  return provider === PLAN_PROVIDER_ID
    && typeof model === 'string'
    && PLAN_DEEPSEEK_FLASH_MODELS.has(model.toLowerCase());
}

function isZhiyunGatewayUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (!ZHIYUN_GATEWAY_HOSTS.has(parsed.hostname.toLowerCase())) return false;
    return parsed.pathname === '/llmgateway' || parsed.pathname.startsWith('/llmgateway/');
  } catch {
    return false;
  }
}

function isDeepSeekOfficialUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false;
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase() === 'api.deepseek.com';
  } catch {
    return false;
  }
}

function isAliyunDashScopeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false;
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase().endsWith('.aliyuncs.com');
  } catch {
    return false;
  }
}

function isOpenRouterUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) return false;
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

function isDeepSeekModelId(rawModel) {
  if (typeof rawModel !== 'string') return false;
  const trimmed = rawModel.trim().toLowerCase();
  if (!trimmed) return false;
  const base = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : trimmed;
  return base.startsWith('deepseek');
}

function isDisabledReasoningEffortValue(value) {
  return typeof value === 'string'
    && DEEPSEEK_DISABLED_REASONING_EFFORTS.has(value.trim().toLowerCase());
}

function isOffReasoningEffortValue(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === 'off';
}
const W3C_TRACE_ID_RE = /^[0-9a-f]{32}$/i;
const INVALID_W3C_TRACE_ID = '0'.repeat(32);
// Auxiliary DSH LLM purposes that are free/unbilled on lobsterai-server must not
// inherit the active Cowork turn's traceId, otherwise OpenClawTokenProxy counts
// them in observedCompletedRequests while /api/usage/llm-traces excludes them
// and leaves the turn permanently stuck in Partial (`≥`).
const TURN_TRACE_EXCLUDED_PURPOSES = new Set([
  'session-title',
]);

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * Canonicalize legacy/OpenClaw provider IDs to their canonical DSH provider IDs.
 * @param {unknown} rawId
 * @returns {string}
 */
export function canonicalizeProviderId(rawId) {
  if (typeof rawId !== 'string') return '';
  const trimmed = rawId.trim();
  if (!trimmed) return '';
  return PROVIDER_ID_ALIASES[trimmed] ?? trimmed;
}

/**
 * Normalize a provider/model API format identifier into a pi-ai protocol key.
 * @param {unknown} rawApi
 * @returns {string}
 */
export function normalizeProtocol(rawApi) {
  const api = typeof rawApi === 'string' ? rawApi.trim().toLowerCase() : '';
  if (api === 'anthropic' || api === ANTHROPIC_MESSAGES_API) return ANTHROPIC_MESSAGES_API;
  if (api === OPENAI_RESPONSES_API || api === 'responses') return OPENAI_RESPONSES_API;
  if (api === 'google' || api === 'gemini' || api === GOOGLE_GENERATIVE_AI_API) {
    return GOOGLE_GENERATIVE_AI_API;
  }
  return OPENAI_COMPLETIONS_API;
}

/**
 * Strip trailing endpoint suffixes (`/chat/completions`, `/responses`) on
 * OpenAI-family URLs and strip inherited `/v1` when an Anthropic model inherits
 * a non-Anthropic provider's base URL (because `@anthropic-ai/sdk` appends `/v1/messages`).
 *
 * @param {unknown} rawBaseUrl
 * @param {string} [modelApi]
 * @param {string} [providerApi]
 * @param {boolean} [hasExplicitModelBaseUrl]
 * @returns {string}
 */
export function normalizeProviderBaseUrl(
  rawBaseUrl,
  modelApi = OPENAI_COMPLETIONS_API,
  providerApi,
  hasExplicitModelBaseUrl = false,
) {
  if (typeof rawBaseUrl !== 'string') return '';
  let normalized = rawBaseUrl.trim().replace(/\/+$/, '');
  if (!normalized) return '';

  const resolvedApi = normalizeProtocol(modelApi);
  if (resolvedApi === OPENAI_COMPLETIONS_API || resolvedApi === OPENAI_RESPONSES_API) {
    normalized = normalized.replace(/\/(chat\/completions|responses)$/i, '').replace(/\/+$/, '');
  } else if (
    resolvedApi === ANTHROPIC_MESSAGES_API
    && !hasExplicitModelBaseUrl
    && providerApi
    && normalizeProtocol(providerApi) !== ANTHROPIC_MESSAGES_API
  ) {
    normalized = normalized.replace(/\/v1$/i, '').replace(/\/+$/, '');
  }

  return normalized;
}

/**
 * Returns true only when `baseUrl` targets OpenAI's official API host.
 * @param {unknown} baseUrl
 * @returns {boolean}
 */
export function isNativeOpenAIEndpoint(baseUrl) {
  if (typeof baseUrl !== 'string' || baseUrl.trim().length === 0) return false;
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.openai.com';
  } catch {
    return false;
  }
}

/**
 * Extract `compat` flags from a matched built-in `pi-ai` catalog entry only
 * when the catalog entry speaks the exact same wire protocol as `modelApi`.
 * Prevents cross-protocol compat leakage (e.g. OpenAI Completions flags onto
 * Anthropic Messages, or Responses flags onto Completions).
 *
 * @param {string} modelApi
 * @param {unknown} catalogModel
 * @returns {Record<string, unknown> | undefined}
 */
export function resolveCatalogModelCompat(modelApi, catalogModel) {
  if (!isRecord(catalogModel) || !isRecord(catalogModel.compat)) {
    return undefined;
  }
  if (
    typeof catalogModel.api !== 'string'
    || normalizeProtocol(catalogModel.api) !== normalizeProtocol(modelApi)
  ) {
    return undefined;
  }
  return catalogModel.compat;
}

/**
 * Merge built-in catalog, provider-level, and model-level pi-ai `compat` flags
 * and apply safe defaults for non-native `openai-completions` endpoints.
 *
 * Priority (lowest to highest):
 * 1. `catalogCompat` (from matching built-in `pi-ai` catalog entry)
 * 2. `providerCompat` (inherited only when the model speaks the same wire
 *    protocol as the provider, so an `anthropic-messages` model inside a mixed
 *    `lobsterai-server` provider never inherits OpenAI-completions flags)
 * 3. `modelCompat` (explicit per-model / runtime-profile overrides)
 *
 * @param {string} modelApi
 * @param {string} modelBaseUrl
 * @param {unknown} providerCompat
 * @param {unknown} modelCompat
 * @param {string} [providerApi]
 * @param {unknown} [catalogCompat]
 * @param {{ provider: string; model: string }} [route]
 * @param {boolean} [preserveCatalogCompat]
 * @param {boolean} [hasExplicitThinkingLevelMap]
 * @returns {Record<string, unknown>}
 */
export function resolveModelCompat(
  modelApi,
  modelBaseUrl,
  providerCompat,
  modelCompat,
  providerApi,
  catalogCompat,
  route,
  preserveCatalogCompat = false,
  hasExplicitThinkingLevelMap = false,
) {
  const inheritProviderCompat = !providerApi
    || normalizeProtocol(providerApi) === normalizeProtocol(modelApi);
  const isZhiyunDeepSeek = modelApi === OPENAI_COMPLETIONS_API
    && isZhiyunGatewayUrl(modelBaseUrl)
    && isDeepSeekModelId(route?.model);
  const compat = {
    ...(isRecord(catalogCompat) ? catalogCompat : {}),
    // Youdao Zhiyun LLM Gateway serves DeepSeek models under DeepSeek's native
    // thinking/max_tokens/reasoning_content contract, but pi-ai auto-detection
    // only matches `api.deepseek.com` and provider `deepseek`.
    ...(isZhiyunDeepSeek
      ? {
          maxTokensField: 'max_tokens',
          requiresReasoningContentOnAssistantMessages: true,
          thinkingFormat: 'deepseek',
        }
      : {}),
    // pi-ai sees the desktop loopback URL and otherwise uses the OpenAI
    // max_completion_tokens field. The Flash plan route honors max_tokens.
    ...(modelApi === OPENAI_COMPLETIONS_API && isPlanDeepSeekFlash(route?.provider, route?.model)
      ? { maxTokensField: 'max_tokens' } : {}),
    ...(inheritProviderCompat && isRecord(providerCompat) ? providerCompat : {}),
    ...(isRecord(modelCompat) ? modelCompat : {}),
  };

  if (
    !preserveCatalogCompat
    && modelApi === OPENAI_COMPLETIONS_API
    && !isNativeOpenAIEndpoint(modelBaseUrl)
  ) {
    if (compat.supportsDeveloperRole === undefined) {
      compat.supportsDeveloperRole = false;
    }
    if (compat.supportsStore === undefined) {
      compat.supportsStore = false;
    }
  }

  // When a model explicitly declares selectable thinking levels on
  // openai-completions and neither the built-in catalog nor explicit compat
  // disabled reasoning_effort, enable supportsReasoningEffort so pi-ai's
  // hostname heuristic (which defaults false for Moonshot/Zai/xAI/NVIDIA/
  // Together/Cloudflare/AntLing) does not silently drop reasoning_effort.
  if (
    hasExplicitThinkingLevelMap
    && modelApi === OPENAI_COMPLETIONS_API
    && compat.supportsReasoningEffort === undefined
  ) {
    compat.supportsReasoningEffort = true;
  }

  return compat;
}

/**
 * Extract optional `pi-ai` per-model transport metadata (`headers` such as
 * NVIDIA's `NVCF-POLL-SECONDS`, and `inputLimits` such as image resize caps)
 * and apply route limits even when there is no built-in catalog match.
 *
 * @param {unknown} catalogModel
 * @param {{ provider: string; model: string }} [route]
 * @returns {{ headers?: Record<string, string>; inputLimits?: Record<string, unknown> }}
 */
export function extractCatalogModelExtras(catalogModel, route) {
  const catalog = isRecord(catalogModel) ? catalogModel : {};
  /** @type {{ headers?: Record<string, string>; inputLimits?: Record<string, unknown> }} */
  const extras = {};
  if (isRecord(catalog.headers)) {
    const entries = Object.entries(catalog.headers).filter(
      ([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'string',
    );
    if (entries.length > 0) {
      extras.headers = Object.fromEntries(entries);
    }
  }
  const limits = isRecord(catalog.inputLimits) ? catalog.inputLimits : undefined;
  if (isPlanDeepSeekFlash(route?.provider, route?.model)) {
    const images = isRecord(limits?.images) ? limits.images : {};
    const resize = isRecord(images.resize) ? images.resize : {};
    const capSide = (side) => Number.isInteger(side) && side > 0
      ? Math.min(side, PLAN_DEEPSEEK_FLASH_MAX_IMAGE_SIDE)
      : PLAN_DEEPSEEK_FLASH_MAX_IMAGE_SIDE;
    extras.inputLimits = {
      ...limits,
      images: {
        ...images,
        resize: { ...resize, maxWidth: capSide(resize.maxWidth), maxHeight: capSide(resize.maxHeight) },
      },
    };
  } else if (limits) {
    extras.inputLimits = limits;
  }
  return extras;
}

/**
 * Project a built-in `pi-ai` chat model entry into the lightweight discovery
 * record returned by `listCatalogModels`.
 *
 * @param {unknown} rawModel
 * @returns {{
 *   id: string;
 *   name: string;
 *   api?: string;
 *   contextWindow?: number;
 *   maxTokens?: number;
 *   inputModalities?: Array<'text' | 'image'>;
 *   reasoning?: boolean;
 * } | null}
 */
export function formatCatalogModelSummary(rawModel) {
  if (!isRecord(rawModel)) return null;
  if (rawModel.type !== undefined && rawModel.type !== 'chat') return null;
  const id = typeof rawModel.id === 'string' ? rawModel.id.trim() : '';
  if (!id) return null;
  const name = typeof rawModel.name === 'string' && rawModel.name.trim().length > 0
    ? rawModel.name.trim()
    : id;
  const api = typeof rawModel.api === 'string' && rawModel.api.trim().length > 0
    ? rawModel.api.trim()
    : undefined;
  const contextWindow = Number.isInteger(rawModel.contextWindow) && rawModel.contextWindow > 0
    ? rawModel.contextWindow
    : undefined;
  const maxTokens = Number.isInteger(rawModel.maxTokens) && rawModel.maxTokens > 0
    ? rawModel.maxTokens
    : undefined;
  const inputModalities = Array.isArray(rawModel.input)
    ? rawModel.input.filter((m) => m === 'text' || m === 'image')
    : undefined;
  const thinkingLevelMap = rawModel.reasoning === true
    ? sanitizeThinkingLevelMap(rawModel.thinkingLevelMap)
    : undefined;
  return {
    id,
    name,
    ...(api ? { api } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(inputModalities && inputModalities.length > 0 ? { inputModalities } : {}),
    ...(rawModel.reasoning === true ? { reasoning: true } : {}),
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
  };
}

/**
 * Default pi-ai thinking level map for built-in catalog models that declare
 * `reasoning: true` without an explicit `thinkingLevelMap` (matching pi-ai's
 * `getSupportedThinkingLevels` defaults: off..high enabled, xhigh/max disabled).
 */
const DEFAULT_CATALOG_REASONING_LEVEL_MAP = Object.freeze({
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: null,
  max: null,
});

// First-party providers take precedence over multi-vendor aggregators when the
// same bare model ID appears across multiple built-in pi-ai catalogs.
const AUTHORITATIVE_CATALOG_PROVIDER_ORDER = Object.freeze([
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'moonshotai-cn',
  'moonshotai',
  'kimi-coding',
  'zai',
  'zai-coding-cn',
  'minimax-cn',
  'minimax',
  'xai',
  'xiaomi',
  'xiaomi-token-plan-cn',
  'qwen-token-plan-cn',
  'qwen-token-plan',
  'nvidia',
  'mistral',
  'meta',
  'ant-ling',
  'openai-codex',
]);

const BASE_URL_HOST_CATALOG_HINTS = Object.freeze({
  'api.openai.com': ['openai'],
  'api.anthropic.com': ['anthropic'],
  'generativelanguage.googleapis.com': ['google'],
  'api.deepseek.com': ['deepseek'],
  'api.moonshot.cn': ['moonshotai-cn', 'moonshotai'],
  'api.moonshot.ai': ['moonshotai', 'moonshotai-cn'],
  'api.kimi.com': ['kimi-coding', 'moonshotai-cn'],
  'open.bigmodel.cn': ['zai', 'zai-coding-cn'],
  'api.z.ai': ['zai', 'zai-coding-cn'],
  'api.minimaxi.com': ['minimax-cn', 'minimax'],
  'api.minimax.io': ['minimax', 'minimax-cn'],
  'api.x.ai': ['xai'],
  'openrouter.ai': ['openrouter'],
  'integrate.api.nvidia.com': ['nvidia'],
  'dashscope.aliyuncs.com': ['qwen-token-plan-cn', 'qwen-token-plan'],
  'coding.dashscope.aliyuncs.com': ['qwen-token-plan-cn', 'qwen-token-plan'],
  'api.xiaomimimo.com': ['xiaomi', 'xiaomi-token-plan-cn'],
  'token-plan-cn.xiaomimimo.com': ['xiaomi-token-plan-cn', 'xiaomi'],
  'api.individual.githubcopilot.com': ['github-copilot'],
  'api.githubcopilot.com': ['github-copilot'],
  'api.mistral.ai': ['mistral'],
  'api.groq.com': ['groq'],
  'api.together.xyz': ['together'],
  'api.fireworks.ai': ['fireworks'],
});

const VENDOR_PREFIX_CATALOG_HINTS = Object.freeze({
  openai: ['openai'],
  anthropic: ['anthropic'],
  google: ['google'],
  deepseek: ['deepseek'],
  'deepseek-ai': ['deepseek'],
  moonshot: ['moonshotai-cn', 'moonshotai'],
  moonshotai: ['moonshotai-cn', 'moonshotai'],
  'z-ai': ['zai', 'zai-coding-cn'],
  zai: ['zai', 'zai-coding-cn'],
  zhipu: ['zai', 'zai-coding-cn'],
  zhipuai: ['zai', 'zai-coding-cn'],
  thudm: ['zai', 'zai-coding-cn'],
  minimax: ['minimax-cn', 'minimax'],
  minimaxai: ['minimax-cn', 'minimax'],
  'x-ai': ['xai'],
  xai: ['xai'],
  qwen: ['qwen-token-plan-cn', 'qwen-token-plan'],
  alibaba: ['qwen-token-plan-cn', 'qwen-token-plan'],
  xiaomi: ['xiaomi', 'xiaomi-token-plan-cn'],
  mimo: ['xiaomi', 'xiaomi-token-plan-cn'],
  nvidia: ['nvidia'],
  mistral: ['mistral'],
  mistralai: ['mistral'],
  meta: ['meta'],
  'meta-llama': ['meta'],
});

const SAFE_ROUTING_TAG_RE = /:(?:free|nitro|floor|extended|exacto|online)$/i;
const DATE_SNAPSHOT_SUFFIX_RE = /-(?:20\d{2}-\d{2}-\d{2}|20\d{6}|latest)$/i;

function extractBareModelId(rawId) {
  const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
  if (!trimmed) return '';
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function normalizeCatalogLookupKey(rawId) {
  const bare = extractBareModelId(rawId).toLowerCase().replace(SAFE_ROUTING_TAG_RE, '');
  if (!bare) return '';
  return bare
    .replace(DATE_SNAPSHOT_SUFFIX_RE, '')
    .replace(/(\d)\.(\d)/g, '$1-$2');
}

function inferCatalogProvidersFromBaseUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || baseUrl.trim().length === 0) return [];
  try {
    const host = new URL(baseUrl.trim()).hostname.toLowerCase();
    return BASE_URL_HOST_CATALOG_HINTS[host] ? [...BASE_URL_HOST_CATALOG_HINTS[host]] : [];
  } catch {
    return [];
  }
}

function inferCatalogProvidersFromModelPrefix(modelId) {
  if (typeof modelId !== 'string' || !modelId.includes('/')) return [];
  const segments = modelId.trim().split('/').filter(Boolean);
  if (segments.length < 2) return [];
  // Check the vendor segment immediately preceding the model name first
  // (e.g. `Pro/deepseek-ai/DeepSeek-V4-Pro` -> `deepseek-ai`), then earlier segments.
  for (let i = segments.length - 2; i >= 0; i -= 1) {
    const hint = VENDOR_PREFIX_CATALOG_HINTS[segments[i].toLowerCase()];
    if (hint) return [...hint];
  }
  return [];
}

function withCatalogReasoningLevelMap(summary) {
  if (!summary) return null;
  if (summary.reasoning !== true || summary.thinkingLevelMap) {
    return summary;
  }
  return {
    ...summary,
    thinkingLevelMap: { ...DEFAULT_CATALOG_REASONING_LEVEL_MAP },
  };
}

/**
 * Build a reusable O(1) lookup index across all built-in `@earendil-works/pi-ai`
 * chat models ordered by provider authority (first-party providers before
 * multi-vendor aggregators).
 *
 * @param {readonly string[]} providerIds
 * @param {((provider: string) => unknown[]) | undefined} getBuiltinModels
 */
export function buildBuiltinCatalogIndex(providerIds, getBuiltinModels) {
  const byProviderAndId = new Map();
  const byProviderAndBare = new Map();
  const byProviderAndNorm = new Map();
  const byExactId = new Map();
  const byBareId = new Map();
  const byNormBareId = new Map();

  if (typeof getBuiltinModels !== 'function' || !Array.isArray(providerIds)) {
    return {
      byProviderAndId,
      byProviderAndBare,
      byProviderAndNorm,
      byExactId,
      byBareId,
      byNormBareId,
    };
  }

  const available = new Set(
    providerIds.filter((id) => typeof id === 'string' && id.trim().length > 0),
  );
  const orderedProviders = [
    ...AUTHORITATIVE_CATALOG_PROVIDER_ORDER.filter((id) => available.has(id)),
    ...[...available].filter((id) => !AUTHORITATIVE_CATALOG_PROVIDER_ORDER.includes(id)),
  ];

  for (const providerId of orderedProviders) {
    let rawModels;
    try {
      rawModels = getBuiltinModels(providerId);
    } catch {
      rawModels = [];
    }
    if (!Array.isArray(rawModels) || rawModels.length === 0) continue;

    const providerExact = new Map();
    const providerBare = new Map();
    const providerNorm = new Map();
    for (const rawModel of rawModels) {
      const summary = withCatalogReasoningLevelMap(formatCatalogModelSummary(rawModel));
      if (!summary) continue;

      const exactKey = summary.id.toLowerCase();
      const bareKey = extractBareModelId(summary.id).toLowerCase();
      const normKey = normalizeCatalogLookupKey(summary.id);

      if (!providerExact.has(exactKey)) providerExact.set(exactKey, summary);
      if (bareKey && !providerBare.has(bareKey)) providerBare.set(bareKey, summary);
      if (normKey && !providerNorm.has(normKey)) providerNorm.set(normKey, summary);

      if (!byExactId.has(exactKey)) byExactId.set(exactKey, summary);
      if (bareKey && !byBareId.has(bareKey)) byBareId.set(bareKey, summary);
      if (normKey && !byNormBareId.has(normKey)) byNormBareId.set(normKey, summary);
    }
    byProviderAndId.set(providerId, providerExact);
    byProviderAndBare.set(providerId, providerBare);
    byProviderAndNorm.set(providerId, providerNorm);
  }

  return {
    byProviderAndId,
    byProviderAndBare,
    byProviderAndNorm,
    byExactId,
    byBareId,
    byNormBareId,
  };
}

/**
 * Resolve rich catalog metadata (contextWindow, maxTokens, inputModalities,
 * reasoning, thinkingLevelMap) for a single model ID across built-in pi-ai
 * catalogs using tiered exact -> vendor-hinted -> bare -> normalized matching.
 *
 * @param {ReturnType<typeof buildBuiltinCatalogIndex>} catalogIndex
 * @param {{ modelId: string; provider?: string; baseUrl?: string }} query
 */
export function lookupCatalogModelMetadata(catalogIndex, query) {
  if (!catalogIndex || !query || typeof query.modelId !== 'string') return null;
  const rawModelId = query.modelId.trim();
  if (!rawModelId) return null;

  const hasExplicitThinkingSuffix = /:thinking$/i.test(rawModelId);
  const probeId = hasExplicitThinkingSuffix ? rawModelId.slice(0, -':thinking'.length) : rawModelId;
  const exactKey = rawModelId.toLowerCase();
  const bareKey = extractBareModelId(rawModelId).toLowerCase().replace(SAFE_ROUTING_TAG_RE, '');
  const normKey = normalizeCatalogLookupKey(probeId);
  const probeExactKey = probeId.toLowerCase();
  const probeBareKey = extractBareModelId(probeId).toLowerCase().replace(SAFE_ROUTING_TAG_RE, '');

  const preferredProviders = [];
  const pushProvider = (id) => {
    if (typeof id === 'string' && id.trim() && !preferredProviders.includes(id)) {
      preferredProviders.push(id);
    }
  };
  if (typeof query.provider === 'string' && query.provider.trim()) {
    const canonical = canonicalizeProviderId(query.provider);
    for (const candidate of resolveCatalogProviderCandidates(canonical)) {
      pushProvider(candidate);
    }
  }
  for (const candidate of inferCatalogProvidersFromBaseUrl(query.baseUrl)) {
    pushProvider(candidate);
  }
  for (const candidate of inferCatalogProvidersFromModelPrefix(rawModelId)) {
    pushProvider(candidate);
  }

  const finalize = (matched) => {
    if (!matched) return null;
    if (!hasExplicitThinkingSuffix || matched.reasoning === true) {
      return matched;
    }
    return {
      ...matched,
      reasoning: true,
      thinkingLevelMap: matched.thinkingLevelMap ?? { ...DEFAULT_CATALOG_REASONING_LEVEL_MAP },
    };
  };

  for (const providerId of preferredProviders) {
    const exactMap = catalogIndex.byProviderAndId.get(providerId);
    if (exactMap?.has(exactKey)) return finalize(exactMap.get(exactKey));
    if (hasExplicitThinkingSuffix && exactMap?.has(probeExactKey)) return finalize(exactMap.get(probeExactKey));

    const bareMap = catalogIndex.byProviderAndBare.get(providerId);
    if (bareKey && bareMap?.has(bareKey)) return finalize(bareMap.get(bareKey));
    if (hasExplicitThinkingSuffix && probeBareKey && bareMap?.has(probeBareKey)) {
      return finalize(bareMap.get(probeBareKey));
    }

    const normMap = catalogIndex.byProviderAndNorm.get(providerId);
    if (normKey && normMap?.has(normKey)) return finalize(normMap.get(normKey));
  }

  if (catalogIndex.byExactId.has(exactKey)) return finalize(catalogIndex.byExactId.get(exactKey));
  if (hasExplicitThinkingSuffix && catalogIndex.byExactId.has(probeExactKey)) {
    return finalize(catalogIndex.byExactId.get(probeExactKey));
  }
  if (bareKey && catalogIndex.byBareId.has(bareKey)) return finalize(catalogIndex.byBareId.get(bareKey));
  if (hasExplicitThinkingSuffix && probeBareKey && catalogIndex.byBareId.has(probeBareKey)) {
    return finalize(catalogIndex.byBareId.get(probeBareKey));
  }
  if (normKey && catalogIndex.byNormBareId.has(normKey)) {
    return finalize(catalogIndex.byNormBareId.get(normKey));
  }

  return null;
}

/**
 * Batch-resolve catalog metadata for a list of discovered model IDs.
 *
 * @param {ReturnType<typeof buildBuiltinCatalogIndex>} catalogIndex
 * @param {{ modelIds?: unknown; provider?: unknown; baseUrl?: unknown }} payload
 */
export function resolveCatalogModelMetadataBatch(catalogIndex, payload) {
  const body = isRecord(payload) ? payload : {};
  const rawIds = Array.isArray(body.modelIds) ? body.modelIds : [];
  const provider = typeof body.provider === 'string' ? body.provider.trim() : undefined;
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : undefined;

  const models = {};
  for (const rawId of rawIds) {
    if (typeof rawId !== 'string') continue;
    const modelId = rawId.trim();
    if (!modelId || Object.prototype.hasOwnProperty.call(models, modelId)) continue;
    const matched = lookupCatalogModelMetadata(catalogIndex, { modelId, provider, baseUrl });
    if (matched) {
      models[modelId] = matched;
    }
  }
  return { models };
}

const PROBE_SUCCESS_CHUNK_TYPES = new Set([
  'block-start',
  'text-delta',
  'reasoning-delta',
  'tool-call-delta',
  'block-end',
]);

/**
 * Whether a `StreamChunk` from `PiAiAdapter.stream` proves the upstream provider
 * accepted the probe request and started emitting response content.
 *
 * `toStreamChunks` emits a `usage` chunk immediately before an error `finish`
 * chunk, so metadata chunks like `usage` must return `false`.
 *
 * @param {unknown} chunk
 * @returns {boolean}
 */
export function isProbeSuccessChunk(chunk) {
  return isRecord(chunk) && typeof chunk.type === 'string' && PROBE_SUCCESS_CHUNK_TYPES.has(chunk.type);
}

/**
 * Format a provider connection-probe error safely without echoing `apiKey`.
 *
 * @param {unknown} error
 * @param {string} [apiKey]
 * @returns {{ status?: number; message: string }}
 */
export function formatProviderProbeError(error, apiKey) {
  const status = isRecord(error) && typeof error.status === 'number' && Number.isInteger(error.status)
    ? error.status
    : undefined;
  let message = isRecord(error) && typeof error.message === 'string' && error.message.trim().length > 0
    ? error.message.trim()
    : (error instanceof Error && error.message.trim().length > 0
        ? error.message.trim()
        : 'Connection test failed');
  const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (trimmedKey.length >= 6 && message.includes(trimmedKey)) {
    message = message.split(trimmedKey).join('[redacted]');
  }
  return {
    ...(status !== undefined ? { status } : {}),
    message,
  };
}

/**
 * Resolve ordered candidate `@earendil-works/pi-ai` built-in catalog provider IDs
 * for a canonical LobsterAI provider route.
 *
 * `lobsterai-server` and `custom_*` routes do not inherit built-in catalog entries
 * unless an explicit `catalogProviderHint` is supplied.
 *
 * @param {string} providerId
 * @param {unknown} [catalogProviderHint]
 * @returns {string[]}
 */
export function resolveCatalogProviderCandidates(providerId, catalogProviderHint) {
  const candidates = [];
  const pushUnique = (id) => {
    if (typeof id !== 'string') return;
    const trimmed = id.trim();
    if (trimmed && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };

  pushUnique(catalogProviderHint);

  const normalized = typeof providerId === 'string' ? providerId.trim() : '';
  if (!normalized || normalized === 'lobsterai-server' || normalized.startsWith('custom_')) {
    return candidates;
  }

  const mapped = CATALOG_PROVIDER_CANDIDATES[normalized];
  if (mapped) {
    for (const candidate of mapped) {
      pushUnique(candidate);
    }
  } else {
    pushUnique(normalized);
  }
  return candidates;
}

/**
 * Determine whether a built-in catalog model's `thinkingLevelMap` is compatible
 * with the wire protocol configured for the model.
 *
 * @param {string} modelApi
 * @param {unknown} catalogApi
 * @returns {boolean}
 */
export function isCatalogThinkingMapCompatible(modelApi, catalogApi) {
  if (typeof catalogApi !== 'string' || catalogApi.trim().length === 0) {
    return true;
  }
  const normalizedCatalogApi = catalogApi.trim().toLowerCase();
  if (modelApi === normalizedCatalogApi) {
    return true;
  }
  return OPENAI_FAMILY_APIS.has(modelApi) && OPENAI_FAMILY_APIS.has(normalizedCatalogApi);
}

/**
 * Look up a matching chat model entry from `@earendil-works/pi-ai`'s built-in
 * catalog across ordered candidate provider IDs.
 *
 * @param {((provider: string, modelId: string) => unknown) | undefined} getBuiltinModel
 * @param {readonly string[]} providerCandidates
 * @param {string} modelId
 * @param {string} modelApi
 * @returns {Record<string, unknown> | undefined}
 */
export function lookupBuiltinCatalogModel(getBuiltinModel, providerCandidates, modelId, modelApi) {
  if (typeof getBuiltinModel !== 'function' || !Array.isArray(providerCandidates) || !modelId) {
    return undefined;
  }
  for (const candidateProvider of providerCandidates) {
    let entry;
    try {
      entry = getBuiltinModel(candidateProvider, modelId);
    } catch {
      entry = undefined;
    }
    if (!isRecord(entry)) continue;
    if (entry.type !== undefined && entry.type !== 'chat') continue;
    if (modelApi !== undefined && !isCatalogThinkingMapCompatible(modelApi, entry.api)) continue;
    return entry;
  }
  return undefined;
}

/**
 * Sanitize a raw `thinkingLevelMap` object, retaining only recognized thinking
 * level keys with either `null` (unsupported) or non-empty wire strings.
 *
 * @param {unknown} rawMap
 * @returns {Record<string, string | null> | undefined}
 */
function sanitizeThinkingLevelMap(rawMap) {
  if (!isRecord(rawMap)) return undefined;
  const sanitized = {};
  for (const [key, value] of Object.entries(rawMap)) {
    if (!THINKING_LEVEL_SET.has(key)) continue;
    if (value === null || (typeof value === 'string' && value.trim().length > 0)) {
      sanitized[key] = value === null ? null : value.trim();
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

/**
 * Derive a pi-ai `thinkingLevelMap` from a server `thinkingConfig` when present.
 *
 * @param {unknown} thinkingConfig
 * @returns {Record<string, string | null> | undefined}
 */
function deriveThinkingLevelMapFromConfig(thinkingConfig) {
  if (!isRecord(thinkingConfig) || !Array.isArray(thinkingConfig.options)) {
    return undefined;
  }
  const allowed = new Set();
  for (const option of thinkingConfig.options) {
    if (isRecord(option) && typeof option.level === 'string' && THINKING_LEVEL_SET.has(option.level)) {
      allowed.add(option.level);
    }
  }
  if (allowed.size === 0) return undefined;
  const map = {};
  if (!allowed.has('off')) {
    map.off = null;
  }
  for (const level of NON_OFF_THINKING_LEVELS) {
    map[level] = allowed.has(level) ? level : null;
  }
  return map;
}

/**
 * Returns true only when the model has an authoritative thinking-level mapping
 * (explicit `thinkingLevelMap`, `thinkingConfig`, or a matching built-in pi-ai
 * catalog entry declaring `thinkingLevelMap`).
 *
 * Mirrors DSH's `dsh-llm-pi-ai` rule: unknown hand-declared models without a
 * verified allowlist must not expose guessed `reasoning.efforts` to DSH callers
 * (such as `session-title-service`), preventing unsupported `off` / `minimal`
 * effort rejections.
 *
 * @param {Record<string, unknown>} rawModel
 * @param {boolean} reasoning
 * @param {Record<string, unknown>} [catalogModel]
 * @returns {boolean}
 */
export function hasVerifiedModelThinkingLevels(rawModel, reasoning, catalogModel) {
  if (!reasoning) return false;
  if (sanitizeThinkingLevelMap(rawModel?.thinkingLevelMap)) return true;
  if (deriveThinkingLevelMapFromConfig(rawModel?.thinkingConfig)) return true;
  if (catalogModel?.reasoning === true && sanitizeThinkingLevelMap(catalogModel.thinkingLevelMap)) {
    return true;
  }
  return false;
}

/**
 * Whether the incoming model spec explicitly declared a `thinkingLevelMap` or
 * `thinkingConfig` with at least one enabled thinking level (beyond `off`).
 *
 * @param {unknown} rawModel
 * @param {boolean} reasoning
 * @returns {boolean}
 */
export function hasExplicitModelThinkingLevels(rawModel, reasoning) {
  if (!reasoning) return false;
  const explicitMap = sanitizeThinkingLevelMap(rawModel?.thinkingLevelMap)
    ?? deriveThinkingLevelMapFromConfig(rawModel?.thinkingConfig);
  if (!explicitMap) return false;
  return ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].some((level) => {
    const mapped = explicitMap[level];
    if (mapped === null) return false;
    if (level === 'xhigh' || level === 'max') {
      return typeof mapped === 'string' && mapped.trim().length > 0;
    }
    return mapped === undefined || (typeof mapped === 'string' && mapped.trim().length > 0);
  });
}

/**
 * Omit DSH `modelInfo.reasoning` when a model lacks verified thinking-level
 * metadata so auxiliary DSH services (e.g. `session-title-service`) omit
 * `reasoningEffort` and defer to the upstream model's native default.
 *
 * @template T
 * @param {T} modelInfo
 * @param {boolean} hasVerifiedThinkingLevels
 * @returns {T}
 */
export function sanitizeExposedModelInfo(modelInfo, hasVerifiedThinkingLevels) {
  if (hasVerifiedThinkingLevels || !isRecord(modelInfo) || !('reasoning' in modelInfo)) {
    return modelInfo;
  }
  const { reasoning: _omitted, ...rest } = modelInfo;
  return /** @type {T} */ (rest);
}

/**
 * Normalize a model's `thinkingLevelMap` for DSH / pi-ai. Preserves explicit
 * `null` entries because pi-ai uses `null` to mark unsupported effort levels.
 *
 * Priority:
 * 1. Explicit `rawModel.thinkingLevelMap`
 * 2. Derived from `rawModel.thinkingConfig`
 * 3. Matching built-in pi-ai `catalogModel.thinkingLevelMap`
 * 4. Fail-safe fallback with `off: null` so pi-ai never synthesizes `effort: "none"`
 *    or `thinking: { type: "disabled" }` for models whose off-support is unknown.
 *
 * @param {Record<string, unknown>} rawModel
 * @param {boolean} reasoning
 * @param {Record<string, unknown>} [catalogModel]
 * @returns {Record<string, string | null> | undefined}
 */
export function resolveModelThinkingLevelMap(rawModel, reasoning, catalogModel) {
  if (!reasoning) return undefined;

  const explicitMap = sanitizeThinkingLevelMap(rawModel?.thinkingLevelMap);
  if (explicitMap) {
    return explicitMap;
  }

  const configMap = deriveThinkingLevelMapFromConfig(rawModel?.thinkingConfig);
  if (configMap) {
    return configMap;
  }

  if (catalogModel?.reasoning === true) {
    const catalogMap = sanitizeThinkingLevelMap(catalogModel.thinkingLevelMap);
    if (catalogMap) {
      return catalogMap;
    }
  }

  return {
    off: null,
    minimal: 'minimal',
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
  };
}

/**
 * Determine the safe per-request `defaultMaxTokens` handed to DSH's `PiAiAdapter`.
 *
 * Models such as Kimi K3 advertise `maxTokens === contextWindow` (1,048,576) as
 * their catalog ceiling. Sending the full ceiling as a default output budget
 * risks context-overflow rejections whenever input estimation undercounts.
 *
 * @param {unknown} rawDefaultMaxTokens
 * @param {unknown} rawMaxTokens
 * @param {number} contextWindow
 * @returns {number | undefined}
 */
export function resolveDefaultRequestMaxTokens(rawDefaultMaxTokens, rawMaxTokens, contextWindow) {
  const hasMaxTokens = Number.isInteger(rawMaxTokens) && rawMaxTokens > 0;
  const hasContextWindow = Number.isInteger(contextWindow) && contextWindow > 0;
  const safeWindowHalf = hasContextWindow
    ? Math.max(1, Math.floor(contextWindow / 2))
    : MAX_SAFE_DEFAULT_MAX_TOKENS;
  if (Number.isInteger(rawDefaultMaxTokens) && rawDefaultMaxTokens > 0) {
    const bounded = hasMaxTokens ? Math.min(rawDefaultMaxTokens, rawMaxTokens) : rawDefaultMaxTokens;
    return hasContextWindow && bounded >= contextWindow
      ? Math.min(bounded, safeWindowHalf)
      : bounded;
  }
  if (!hasMaxTokens) return undefined;
  if (rawMaxTokens <= MAX_SAFE_DEFAULT_MAX_TOKENS && (!hasContextWindow || rawMaxTokens < contextWindow)) {
    return rawMaxTokens;
  }
  return Math.min(rawMaxTokens, MAX_SAFE_DEFAULT_MAX_TOKENS, safeWindowHalf);
}

/**
 * Parse a token budget out of a LobsterAI context window selection string
 * (e.g. `user-context:1000000` or `user-context:yd-fast:400000`).
 *
 * @param {unknown} selectionId
 * @returns {number | undefined}
 */
export function parseContextWindowSelectionTokens(selectionId) {
  if (typeof selectionId !== 'string') return undefined;
  const trimmed = selectionId.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith(USER_CONTEXT_WINDOW_PREFIX)) {
    const suffix = trimmed.slice(trimmed.lastIndexOf(':') + 1);
    const parsed = Number(suffix);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

/**
 * Resolve the effective context window for a model given optional per-session
 * context window selection ID or explicit numeric override.
 *
 * @param {{ contextWindow: number, contextWindows?: Array<{ id: string, contextWindow: number }> }} model
 * @param {unknown} selectionId
 * @param {unknown} overrideTokens
 * @returns {number}
 */
export function resolveEffectiveContextWindow(model, selectionId, overrideTokens) {
  if (typeof overrideTokens === 'number' && Number.isInteger(overrideTokens) && overrideTokens > 0) {
    return overrideTokens;
  }
  if (typeof selectionId === 'string' && selectionId.trim().length > 0) {
    const trimmed = selectionId.trim();
    if (Array.isArray(model?.contextWindows)) {
      const matched = model.contextWindows.find(
        (entry) => entry && entry.id === trimmed && Number.isInteger(entry.contextWindow) && entry.contextWindow > 0,
      );
      if (matched) return matched.contextWindow;
    }
    const parsed = parseContextWindowSelectionTokens(trimmed);
    if (parsed !== undefined) return parsed;
  }
  return model.contextWindow;
}

/**
 * Compute the highest context window explicitly authorized by the provider's
 * own synced model definition (`baseContextWindow` and its server-declared
 * `contextWindows` options). Never consults external/unofficial specs so
 * unknown third-party proxies keep their exact configured limit.
 *
 * @param {number} baseContextWindow
 * @param {Array<{ id?: string; contextWindow?: number }> | undefined} contextWindows
 * @returns {number}
 */
export function resolveAuthorizedContextCeiling(baseContextWindow, contextWindows) {
  let ceiling = Number.isInteger(baseContextWindow) && baseContextWindow > 0
    ? baseContextWindow
    : 200_000;
  if (Array.isArray(contextWindows)) {
    for (const entry of contextWindows) {
      if (entry && Number.isInteger(entry.contextWindow) && entry.contextWindow > ceiling) {
        ceiling = entry.contextWindow;
      }
    }
  }
  return ceiling;
}

/**
 * Pick the lowest thinking level explicitly permitted by a model's declared
 * `thinkingConfig` or `thinkingLevelMap` for `purpose === 'compaction'`.
 *
 * Never fabricates `'off'` when the model does not allow it (e.g. always-thinking
 * models such as Kimi K3 or DeepSeek V4 Pro).
 *
 * @param {unknown} thinkingConfig
 * @param {unknown} [thinkingLevelMap]
 * @returns {string | undefined}
 */
export function resolveCompactionThinkingLevel(thinkingConfig, thinkingLevelMap) {
  if (isRecord(thinkingConfig) && Array.isArray(thinkingConfig.options)) {
    const allowed = new Set();
    for (const opt of thinkingConfig.options) {
      if (isRecord(opt) && typeof opt.level === 'string' && THINKING_LEVEL_SET.has(opt.level)) {
        allowed.add(opt.level);
      }
    }
    if (allowed.size > 0) {
      for (const level of THINKING_LEVELS) {
        if (allowed.has(level)) return level;
      }
    }
  }

  if (isRecord(thinkingLevelMap)) {
    for (const level of THINKING_LEVELS) {
      const mapped = thinkingLevelMap[level];
      if (mapped === null) continue;
      if (level === 'xhigh' || level === 'max') {
        if (typeof mapped === 'string' && mapped.trim().length > 0) return level;
        continue;
      }
      if (level === 'off') {
        // Require explicit non-null map entry (or omission only when map itself
        // didn't explicitly disable off). Note `resolveModelThinkingLevelMap`
        // sets `off: null` for unverified models, so `mapped !== null` is safe
        // only when `off` is explicitly allowed.
        if (mapped === undefined || (typeof mapped === 'string' && mapped.trim().length > 0)) {
          return 'off';
        }
        continue;
      }
      if (typeof mapped === 'string' && mapped.trim().length > 0) {
        return level;
      }
    }
  }

  return undefined;
}

/**
 * Whether a model uses a single-digit-splitting BPE pre-tokenizer (e.g. Qwen / QwQ),
 * where every ASCII digit (`0-9`) consumes one full token instead of merging into
 * multi-digit chunks.
 *
 * @param {unknown} model
 * @returns {boolean}
 */
function isSingleDigitBpeModel(model) {
  return typeof model === 'string' && SINGLE_DIGIT_BPE_MODEL_RE.test(model);
}

function isHexCharCode(code) {
  return (code >= 48 && code <= 57)
    || (code >= 65 && code <= 70)
    || (code >= 97 && code <= 102);
}

function isCjkCharCode(code) {
  return (code >= 0x3000 && code <= 0x30ff)
    || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xf900 && code <= 0xfaff)
    || (code >= 0xff00 && code <= 0xffef);
}

/**
 * Estimate token count for plain text with a single-pass structural run
 * classifier (normal English/code words vs high-entropy Base64/Hex/UUID/JWT/
 * percent-encoded runs, digits with Qwen single-digit BPE awareness, newlines,
 * spaces, punctuation, CJK, non-CJK scripts, and emoji surrogates).
 *
 * - `'preflight'`: calibrated against live DeepSeek & Qwen gateways across
 *   Chinese prose, numbered tables, Base64 SHA-256 manifests, code, and JSON.
 * - `'pressure'`: slightly more conservative CJK weight (`0.70`) for incoming
 *   messages and anchorless pressure fallbacks.
 * - `'chunk'`: conservative upper bound so Map-Reduce summarization chunks
 *   stay safely below window ceilings.
 *
 * @param {unknown} text
 * @param {'preflight' | 'pressure' | 'chunk'} [mode]
 * @param {string} [model]
 * @returns {number}
 */
export function estimateTextTokens(text, mode = 'preflight', model = '') {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const singleDigitBpe = isSingleDigitBpeModel(model);

  let normalLetters = 0;
  let highEntropyLetters = 0;
  let normalDigits = 0;
  let highEntropyDigits = 0;
  let newlines = 0;
  let spaces = 0;
  let punct = 0;
  let highEntropyPunct = 0;
  let cjk = 0;
  let otherNonAscii = 0;
  let surrogates = 0;

  const len = text.length;
  let i = 0;
  let prevRunHighEntropy = false;

  while (i < len) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) {
      prevRunHighEntropy = false;
      if (code >= 0xd800 && code <= 0xdfff) {
        surrogates += 1;
      } else if (isCjkCharCode(code)) {
        cjk += 1;
      } else {
        otherNonAscii += 1;
      }
      i += 1;
      continue;
    }
    if (code === 10 || code === 13) {
      newlines += 1;
      prevRunHighEntropy = false;
      i += 1;
      continue;
    }
    if (code === 32 || code === 9) {
      spaces += 1;
      prevRunHighEntropy = false;
      i += 1;
      continue;
    }

    const isUpper = code >= 65 && code <= 90;
    const isLower = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    if (isUpper || isLower || isDigit) {
      const start = i;
      let upper = 0;
      let lower = 0;
      let digit = 0;
      let hexOnly = true;
      let vowels = 0;
      let letterMask = 0;
      let transitions = 0;
      let prevCls = 0; // 1=upper, 2=lower, 3=digit

      while (i < len) {
        const c = text.charCodeAt(i);
        let cls = 0;
        if (c >= 65 && c <= 90) {
          cls = 1;
          upper += 1;
          letterMask |= 1 << (c - 65);
          if (c > 70) hexOnly = false;
          if (c === 65 || c === 69 || c === 73 || c === 79 || c === 85 || c === 89) vowels += 1;
        } else if (c >= 97 && c <= 122) {
          cls = 2;
          lower += 1;
          letterMask |= 1 << (c - 97);
          if (c > 102) hexOnly = false;
          if (c === 97 || c === 101 || c === 105 || c === 111 || c === 117 || c === 121) vowels += 1;
        } else if (c >= 48 && c <= 57) {
          cls = 3;
          digit += 1;
        } else {
          break;
        }
        if (prevCls !== 0 && cls !== prevCls) {
          // Do not penalize normal TitleCase start (`Session`, `Hello`).
          if (!(i === start + 1 && prevCls === 1 && cls === 2)) {
            transitions += 1;
          }
        }
        prevCls = cls;
        i += 1;
      }

      const runLen = i - start;
      const letters = upper + lower;
      const prevCh = start > 0 ? text.charCodeAt(start - 1) : 0;
      const nextCh = i < len ? text.charCodeAt(i) : 0;
      const isPercentEncoded = prevCh === 37 && runLen === 2 && hexOnly;
      const b64Neighbor =
        prevCh === 43 || nextCh === 43 || nextCh === 61
        || (prevRunHighEntropy && (prevCh === 47 || prevCh === 45 || prevCh === 95));

      const transitionRate = runLen > 1 ? transitions / (runLen - 1) : 0;
      const isMixedHex = hexOnly && letters > 0 && digit > 0 && runLen >= 4 && (transitions >= 2 || runLen >= 8);
      const isMixedCaseAndDigit = upper > 0 && lower > 0 && digit > 0 && runLen >= 5;
      const isHighTransition = runLen >= 5 && transitions >= 3 && transitionRate >= 0.34;
      const isRandomAlnum = letters > 0 && digit > 0 && runLen >= 8 && transitions >= 2;
      let distinctLetters = 0;
      if (letters >= 14 && (vowels / letters) < 0.14) {
        let mask = letterMask;
        while (mask !== 0) {
          mask &= mask - 1;
          distinctLetters += 1;
        }
      }
      const isLowVowelGibberish = distinctLetters >= 6;
      const isB64Continuation =
        b64Neighbor && runLen >= 2 && (transitions >= 1 || (upper > 0 && lower > 0) || digit > 0 || prevRunHighEntropy);

      const isHighEntropy =
        isPercentEncoded
        || isMixedHex
        || isMixedCaseAndDigit
        || isHighTransition
        || isRandomAlnum
        || isLowVowelGibberish
        || isB64Continuation;

      if (isHighEntropy) {
        highEntropyLetters += letters;
        highEntropyDigits += digit;
        prevRunHighEntropy = true;
      } else {
        normalLetters += letters;
        normalDigits += digit;
        prevRunHighEntropy = false;
      }
      continue;
    }

    if (
      (prevRunHighEntropy && (code === 43 || code === 47 || code === 61))
      || (code === 37 && i + 2 < len && isHexCharCode(text.charCodeAt(i + 1)) && isHexCharCode(text.charCodeAt(i + 2)))
    ) {
      highEntropyPunct += 1;
    } else {
      punct += 1;
      prevRunHighEntropy = false;
    }
    i += 1;
  }

  const cjkWeight = mode === 'chunk'
    ? CJK_CHUNK_TOKENS_PER_CHAR
    : mode === 'pressure'
      ? CJK_PRESSURE_TOKENS_PER_CHAR
      : CJK_PREFLIGHT_TOKENS_PER_CHAR;
  const otherNonAsciiWeight = mode === 'chunk'
    ? OTHER_NON_ASCII_CHUNK_TOKENS_PER_CHAR
    : OTHER_NON_ASCII_PREFLIGHT_TOKENS_PER_CHAR;
  const surrogateWeight = mode === 'chunk'
    ? SURROGATE_CHUNK_TOKENS_PER_CHAR
    : SURROGATE_PREFLIGHT_TOKENS_PER_CHAR;
  const normalDigitWeight = singleDigitBpe
    ? SINGLE_DIGIT_BPE_TOKENS_PER_CHAR
    : mode === 'chunk'
      ? ASCII_DIGIT_CHUNK_TOKENS_PER_CHAR
      : ASCII_DIGIT_PREFLIGHT_TOKENS_PER_CHAR;
  const highEntropyDigitWeight = singleDigitBpe
    ? SINGLE_DIGIT_BPE_TOKENS_PER_CHAR
    : mode === 'chunk'
      ? HIGH_ENTROPY_DIGIT_CHUNK_TOKENS_PER_CHAR
      : HIGH_ENTROPY_DIGIT_PREFLIGHT_TOKENS_PER_CHAR;
  const highEntropyLetterWeight = mode === 'chunk'
    ? HIGH_ENTROPY_LETTER_CHUNK_TOKENS_PER_CHAR
    : HIGH_ENTROPY_LETTER_PREFLIGHT_TOKENS_PER_CHAR;
  const newlineWeight = mode === 'chunk'
    ? NEWLINE_CHUNK_TOKENS_PER_CHAR
    : (singleDigitBpe ? NEWLINE_SINGLE_DIGIT_BPE_TOKENS_PER_CHAR : NEWLINE_PREFLIGHT_TOKENS_PER_CHAR);
  const punctWeight = mode === 'chunk'
    ? ASCII_PUNCT_CHUNK_TOKENS_PER_CHAR
    : ASCII_PUNCT_PREFLIGHT_TOKENS_PER_CHAR;
  const highEntropyPunctWeight = mode === 'chunk'
    ? HIGH_ENTROPY_PUNCT_CHUNK_TOKENS_PER_CHAR
    : HIGH_ENTROPY_PUNCT_PREFLIGHT_TOKENS_PER_CHAR;
  const totalDigits = normalDigits + highEntropyDigits;
  // In English-dominant text spaces merge into the following word (~0.25);
  // in CJK/digit/hash-heavy text spaces frequently split into separate tokens.
  const spaceWeight = normalLetters > (cjk + otherNonAscii + totalDigits + highEntropyLetters)
    ? SPACE_LETTER_DOMINANT_TOKENS_PER_CHAR
    : (singleDigitBpe ? SPACE_SINGLE_DIGIT_BPE_TOKENS_PER_CHAR : SPACE_CJK_DIGIT_TOKENS_PER_CHAR);

  return Math.ceil(
    normalLetters * ASCII_LETTER_TOKENS_PER_CHAR
    + highEntropyLetters * highEntropyLetterWeight
    + normalDigits * normalDigitWeight
    + highEntropyDigits * highEntropyDigitWeight
    + newlines * newlineWeight
    + spaces * spaceWeight
    + punct * punctWeight
    + highEntropyPunct * highEntropyPunctWeight
    + cjk * cjkWeight
    + otherNonAscii * otherNonAsciiWeight
    + surrogates * surrogateWeight,
  );
}

/**
 * Estimate token count for one DSH message (`system`, `user`, `assistant`, `tool`, `developer`).
 * @param {unknown} message
 * @param {'preflight' | 'pressure' | 'chunk'} [mode]
 * @param {string} [model]
 * @returns {number}
 */
export function estimateMessageTokens(message, mode = 'preflight', model = '') {
  if (!isRecord(message)) return 0;
  const content = message.content;
  if (typeof content === 'string') {
    return estimateTextTokens(content, mode, model) + ROLE_ESTIMATE_OVERHEAD;
  }
  if (!Array.isArray(content) || content.length === 0) return 0;

  if (message.role === 'system') {
    let tokens = 0;
    for (const block of content) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        tokens += estimateTextTokens(block.text, mode, model);
      } else {
        tokens += estimateTextTokens(JSON.stringify(block), mode, model);
      }
    }
    return tokens + ROLE_ESTIMATE_OVERHEAD;
  }

  let tokens = 0;
  for (const block of content) {
    if (!isRecord(block)) continue;
    switch (block.type) {
      case 'text':
      case 'reasoning':
        tokens += estimateTextTokens(block.text, mode, model) + BLOCK_ESTIMATE_OVERHEAD;
        break;
      case 'tool-call':
        tokens += estimateTextTokens(block.name, mode, model)
          + estimateTextTokens(typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments), mode, model)
          + BLOCK_ESTIMATE_OVERHEAD;
        break;
      case 'image':
        if (block.offloaded === true) {
          tokens += 32;
        } else {
          tokens += mode === 'preflight' ? 256 : 1024;
        }
        break;
      default:
        tokens += estimateTextTokens(JSON.stringify(block), mode, model) + BLOCK_ESTIMATE_OVERHEAD;
        break;
    }
  }
  return tokens + ROLE_ESTIMATE_OVERHEAD;
}

/**
 * Estimate token count for an entire assembled `GenerateOptions` payload
 * (`messages` + `tools`).
 * @param {{ messages?: readonly unknown[]; tools?: readonly unknown[]; model?: string } | undefined} options
 * @param {'preflight' | 'pressure' | 'chunk'} [mode]
 * @returns {number}
 */
export function estimateAssembledRequestTokens(options, mode = 'preflight') {
  if (!isRecord(options)) return 0;
  const model = typeof options.model === 'string' ? options.model : '';
  let total = 0;
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    total += estimateTextTokens(JSON.stringify(options.tools), mode, model) + BLOCK_ESTIMATE_OVERHEAD;
  }
  if (Array.isArray(options.messages)) {
    for (const message of options.messages) {
      total += estimateMessageTokens(message, mode, model);
    }
  }
  return total;
}

/**
 * Compute output reservation tokens for preflight budget enforcement without
 * starving small-context models.
 * @param {{ contextWindow: number; requestedMaxTokens?: number; defaultMaxTokens?: number; purpose?: string }} params
 * @returns {number}
 */
export function resolvePreflightOutputReserve({
  contextWindow,
  requestedMaxTokens,
  defaultMaxTokens,
  purpose,
}) {
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) return 0;
  const maxReserveCap = Math.max(512, Math.floor(contextWindow * 0.2));
  if (purpose === 'compaction') {
    const requested = Number.isInteger(requestedMaxTokens) && requestedMaxTokens > 0
      ? requestedMaxTokens
      : DEFAULT_PREFLIGHT_OUTPUT_RESERVE;
    return Math.min(requested, maxReserveCap);
  }
  // Keep the 8K output reserve cap on <=400K windows so typical prompts are not
  // starved, while scaling up to 2% on larger windows (e.g. 16,384 on 1M when
  // defaultMaxTokens >= 16K -> 983,616 input ceiling) with zero model hardcoding.
  const preflightReserveCap = Math.max(
    DEFAULT_PREFLIGHT_OUTPUT_RESERVE,
    Math.floor(contextWindow * 0.02),
  );
  const desired = Number.isInteger(requestedMaxTokens) && requestedMaxTokens > 0
    ? Math.min(requestedMaxTokens, preflightReserveCap)
    : Number.isInteger(defaultMaxTokens) && defaultMaxTokens > 0
      ? Math.min(defaultMaxTokens, preflightReserveCap)
      : DEFAULT_PREFLIGHT_OUTPUT_RESERVE;
  return Math.min(desired, maxReserveCap);
}

// The model's output ceiling is not an input reservation. Leave one preflight
// reserve for estimation error when possible, but keep the admitted minimum
// usable near the window boundary. A smaller explicit request always wins.
export function fitRequestMaxTokens(preflight, defaultMaxTokens, requestedMaxTokens) {
  const { contextWindow, estimatedInputTokens, reservedOutputTokens } = preflight;
  const remaining = contextWindow - estimatedInputTokens;
  const available = Math.max(reservedOutputTokens, remaining - reservedOutputTokens);
  return Math.min(defaultMaxTokens, requestedMaxTokens ?? defaultMaxTokens, available);
}

/**
 * Evaluate whether an assembled LLM request fits within the session's active
 * context window before dispatching an upstream HTTP request.
 *
 * @param {{
 *   options: { messages?: readonly unknown[]; tools?: readonly unknown[]; maxTokens?: number; provider?: string; model?: string; purpose?: string };
 *   contextWindow: number;
 *   defaultMaxTokens?: number;
 *   mode?: 'preflight' | 'pressure' | 'chunk';
 * }} params
 */
export function evaluatePreflightContextBudget({
  options,
  contextWindow,
  defaultMaxTokens,
  mode = 'preflight',
}) {
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
    return { allowed: true, estimatedInputTokens: 0, reservedOutputTokens: 0, contextWindow };
  }
  const reservedOutputTokens = resolvePreflightOutputReserve({
    contextWindow,
    requestedMaxTokens: options?.maxTokens,
    defaultMaxTokens,
    purpose: options?.purpose,
  });
  const estimatedInputTokens = estimateAssembledRequestTokens(options, mode);
  const totalEstimated = estimatedInputTokens + reservedOutputTokens;
  if (totalEstimated <= contextWindow) {
    return {
      allowed: true,
      estimatedInputTokens,
      reservedOutputTokens,
      contextWindow,
    };
  }
  const model = typeof options?.model === 'string' && options.model.trim() ? options.model.trim() : 'unknown';
  return {
    allowed: false,
    estimatedInputTokens,
    reservedOutputTokens,
    contextWindow,
    message:
      `${LOBSTER_PREFLIGHT_OVERFLOW_PREFIX} estimated request (${estimatedInputTokens} input + `
      + `${reservedOutputTokens} reserved output tokens) exceeds context window `
      + `(${contextWindow}) for model "${model}"`,
  };
}

/**
 * Reconcile a false-positive `pi-ai detected context overflow` finish chunk
 * ONLY when an explicit session window override (`sessionWindow`) is strictly
 * larger than the static catalog window that `PiAiAdapter` passed to
 * `toStreamChunks`, the actual reported prompt tokens fit within
 * `sessionWindow`, and the stream produced actionable content with replayState.
 *
 * Never relaxes overflow detection for unknown third-party proxies or when
 * reported usage exceeds `sessionWindow`.
 *
 * @param {AsyncIterable<Record<string, unknown>>} source
 * @param {{ sessionWindow?: number; adapterCatalogWindow?: number; model?: string; provider?: string }} context
 * @param {{ warn?: (msg: string) => void }} [logger]
 */
export async function* reconcileSessionWindowOverflowStream(source, context, logger) {
  const sessionWindow = context?.sessionWindow;
  const adapterCatalogWindow = context?.adapterCatalogWindow;
  const canAcceptLargerSession = Number.isInteger(sessionWindow)
    && Number.isInteger(adapterCatalogWindow)
    && sessionWindow > adapterCatalogWindow;
  const canDetectSmallerSessionLengthOverflow = Number.isInteger(sessionWindow)
    && Number.isInteger(adapterCatalogWindow)
    && sessionWindow < adapterCatalogWindow;
  if (!canAcceptLargerSession && !canDetectSmallerSessionLengthOverflow) {
    yield* source;
    return;
  }

  let hasActionableOutput = false;
  let observedPromptTokens = null;
  let observedOutputTokens = null;

  for await (const chunk of source) {
    if (chunk && typeof chunk === 'object') {
      if (chunk.type === 'usage' && chunk.usage && typeof chunk.usage === 'object') {
        const input = typeof chunk.usage.inputTokens === 'number' ? chunk.usage.inputTokens : 0;
        const cacheRead = typeof chunk.usage.cacheReadTokens === 'number' ? chunk.usage.cacheReadTokens : 0;
        observedPromptTokens = input + cacheRead;
        observedOutputTokens = typeof chunk.usage.outputTokens === 'number' ? chunk.usage.outputTokens : 0;
      }
      if (!hasActionableOutput) {
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.trim().length > 0) {
          hasActionableOutput = true;
        } else if (chunk.type === 'tool-call-delta') {
          hasActionableOutput = true;
        } else if (
          chunk.type === 'block-end'
          && chunk.block
          && typeof chunk.block === 'object'
          && chunk.block.type !== 'reasoning'
          && (chunk.block.type !== 'text' || (typeof chunk.block.text === 'string' && chunk.block.text.trim().length > 0))
        ) {
          hasActionableOutput = true;
        }
      }

      if (
        canAcceptLargerSession
        && chunk.type === 'finish'
        && chunk.reason?.kind === 'error'
        && chunk.reason?.failure?.code === CONTEXT_WINDOW_EXCEEDED_CODE
        && typeof chunk.reason?.failure?.message === 'string'
        && chunk.reason.failure.message.startsWith(PI_AI_SILENT_OVERFLOW_PREFIX)
        && hasActionableOutput
        && chunk.replayState !== undefined
        && observedPromptTokens !== null
        && observedPromptTokens <= sessionWindow
      ) {
        logger?.warn?.(
          `[LobsterAI:ModelBridge] accepted completed stop response for "${context.provider ?? 'unknown'}/${context.model ?? 'unknown'}": `
          + `usage ${observedPromptTokens} <= session context window ${sessionWindow} (adapter static window was ${adapterCatalogWindow})`,
        );
        yield {
          ...chunk,
          reason: { kind: 'stop' },
        };
        continue;
      }

      if (
        canDetectSmallerSessionLengthOverflow
        && chunk.type === 'finish'
        && chunk.reason?.kind === 'max-tokens'
        && !hasActionableOutput
        && (observedOutputTokens === null || observedOutputTokens === 0)
        && observedPromptTokens !== null
        && observedPromptTokens >= sessionWindow * 0.99
      ) {
        const modelLabel = context.model ?? 'unknown';
        logger?.warn?.(
          `[LobsterAI:ModelBridge] detected zero-output length overflow for "${context.provider ?? 'unknown'}/${modelLabel}": `
          + `usage ${observedPromptTokens} >= 99% of session context window ${sessionWindow}`,
        );
        yield {
          ...chunk,
          reason: {
            kind: 'error',
            failure: {
              message: `${PI_AI_SILENT_OVERFLOW_PREFIX}"${modelLabel}"`,
              code: CONTEXT_WINDOW_EXCEEDED_CODE,
            },
          },
        };
        continue;
      }
    }
    yield chunk;
  }
}

/**
 * Select and cache the pi-ai protocol implementation for a model's `api`
 * (falling back to the provider's `defaultApi`).
 *
 * @param {Record<string, () => unknown>} protocols
 * @param {Map<string, unknown>} implCache
 * @param {unknown} modelApi
 * @param {string} defaultApi
 * @returns {unknown}
 */
export function selectProtocolImpl(protocols, implCache, modelApi, defaultApi) {
  const targetApi = normalizeProtocol(modelApi || defaultApi);
  let impl = implCache.get(targetApi);
  if (!impl) {
    const factory = protocols[targetApi];
    if (typeof factory !== 'function') {
      throw new Error(`lobster-model-bridge: unsupported protocol "${targetApi}"`);
    }
    impl = factory();
    implCache.set(targetApi, impl);
  }
  return impl;
}

/**
 * Apply model-level payload transforms inside pi-ai's `onPayload` hook:
 * 1. Flatten text-only array message contents to plain strings when
 *    `model.compat.requiresStringContent === true` (e.g. Kimi K3).
 * 2. Merge per-model `customParams` (`extra_body`) into the request payload.
 *
 * @param {unknown} params
 * @param {{ compat?: Record<string, unknown> } | undefined} model
 * @param {Record<string, unknown> | undefined} customParams
 * @returns {unknown}
 */
export function applyModelPayloadTransforms(params, model, customParams) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return params;
  }

  let next = /** @type {Record<string, unknown>} */ (params);

  if (model?.compat?.requiresStringContent === true && Array.isArray(next.messages)) {
    let messagesChanged = false;
    const nextMessages = next.messages.map((msg) => {
      if (!msg || typeof msg !== 'object' || !Array.isArray(msg.content)) return msg;
      const isTextOnly = msg.content.every(
        (part) => part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string',
      );
      if (!isTextOnly) return msg;
      messagesChanged = true;
      const text = msg.content.map((part) => part.text).join('\n');
      return { ...msg, content: text };
    });
    if (messagesChanged) {
      next = { ...next, messages: nextMessages };
    }
  }

  if (customParams && typeof customParams === 'object' && !Array.isArray(customParams)) {
    const entries = Object.entries(customParams);
    if (entries.length > 0) {
      next = { ...next, ...customParams };
    }
  }

  return next;
}

/**
 * Kimi K3 rejects replayed assistant tool-call messages that carry no
 * `reasoning_content`, even when the original reasoning was never stored.
 * @param {Record<string, unknown>} payload
 */
export function ensureKimiK3ToolCallReasoningContent(payload) {
  if (!Array.isArray(payload.messages)) return;
  for (const message of payload.messages) {
    if (
      !isRecord(message)
      || message.role !== 'assistant'
      || !Array.isArray(message.tool_calls)
      || message.tool_calls.length === 0
      || 'reasoning_content' in message
    ) {
      continue;
    }
    message.reasoning_content = '';
  }
}

/**
 * Enforce Kimi K3's OpenAI-compatible payload contract (always-thinking
 * `reasoning_effort: "max"`, no fixed sampling overrides, no legacy K2 fields,
 * and assistant tool-call `reasoning_content` backfill).
 * @param {Record<string, unknown>} payload
 */
export function applyKimiK3PayloadContract(payload) {
  delete payload.thinking;
  delete payload.reasoningEffort;
  for (const field of KIMI_K3_FIXED_SAMPLING_FIELDS) {
    delete payload[field];
  }
  payload.reasoning_effort = KIMI_K3_REASONING_EFFORT;
  ensureKimiK3ToolCallReasoningContent(payload);
}

/**
 * Resolve the product thinking level to send inside `lobsterai_options.thinking.level`.
 *
 * Uses `rawReasoningEffort` first (captured before `PiAiAdapter` turns `'off'`
 * into `undefined`), falling back to `fallbackReasoning` and then `defaultLevel`.
 *
 * @param {unknown} thinkingConfig
 * @param {unknown} rawReasoningEffort
 * @param {unknown} fallbackReasoning
 * @returns {string | undefined}
 */
export function resolveRequestOptionsThinkingLevel(
  thinkingConfig,
  rawReasoningEffort,
  fallbackReasoning,
) {
  if (!isRecord(thinkingConfig) || !Array.isArray(thinkingConfig.options)) {
    return undefined;
  }
  const defaultLevel = typeof thinkingConfig.defaultLevel === 'string'
    ? thinkingConfig.defaultLevel.trim()
    : '';
  if (!THINKING_LEVEL_SET.has(defaultLevel)) {
    return undefined;
  }

  const candidate = typeof rawReasoningEffort === 'string' && rawReasoningEffort.trim().length > 0
    ? rawReasoningEffort.trim().toLowerCase()
    : (typeof fallbackReasoning === 'string' && fallbackReasoning.trim().length > 0
        ? fallbackReasoning.trim().toLowerCase()
        : '');

  if (candidate) {
    const exactMatch = thinkingConfig.options.find(
      (opt) => isRecord(opt) && opt.level === candidate,
    );
    if (exactMatch && typeof exactMatch.level === 'string') {
      return exactMatch.level;
    }
    const aliasMatch = thinkingConfig.options.find(
      (opt) => isRecord(opt) && opt.openclawLevel === candidate,
    );
    if (aliasMatch && typeof aliasMatch.level === 'string') {
      return aliasMatch.level;
    }
  }

  return defaultLevel;
}

/**
 * Attach LobsterAI's versioned internal request options envelope for
 * `lobsterai-server` to translate and strip before upstream forwarding.
 * @param {Record<string, unknown>} payload
 * @param {string} thinkingLevel
 */
export function applyLobsterAIRequestOptions(payload, thinkingLevel) {
  payload[LOBSTERAI_REQUEST_OPTIONS_FIELD] = {
    version: LOBSTERAI_REQUEST_OPTIONS_VERSION,
    thinking: {
      level: thinkingLevel,
    },
  };
  if (thinkingLevel === 'off') {
    delete payload.reasoning_effort;
    delete payload.reasoning;
  } else if (isDisabledReasoningEffortValue(payload.reasoning_effort)) {
    delete payload.reasoning_effort;
  }
}

function applyDeepSeekDisabledThinking(payload) {
  payload.thinking = { type: 'disabled' };
  delete payload.reasoning_effort;
  delete payload.reasoning;
  delete payload.reasoning_content;

  if (Array.isArray(payload.messages)) {
    let changed = false;
    const nextMessages = payload.messages.map((message) => {
      if (!isRecord(message) || (!('reasoning' in message) && !('reasoning_content' in message))) {
        return message;
      }
      changed = true;
      const copy = { ...message };
      delete copy.reasoning;
      delete copy.reasoning_content;
      return copy;
    });
    if (changed) {
      payload.messages = nextMessages;
    }
  }
}

/**
 * Normalize invalid disabled `reasoning_effort` values (`"off"` / `"none"`)
 * for DeepSeek-compatible OpenAI Chat Completions endpoints (DeepSeek official,
 * Youdao Zhiyun LLM Gateway, models declaring `compat.thinkingFormat: "deepseek"`,
 * and custom DeepSeek models sending `"off"`).
 *
 * @param {Record<string, unknown>} payload
 * @param {Record<string, unknown> | undefined} model
 * @returns {boolean}
 */
export function normalizeDeepSeekDisabledThinkingPayload(payload, model) {
  if (!isRecord(payload)) return false;
  const api = typeof model?.api === 'string' ? model.api.trim().toLowerCase() : '';
  if (api !== OPENAI_COMPLETIONS_API) return false;

  const baseUrl = typeof model?.baseUrl === 'string' ? model.baseUrl : '';
  const effectiveModel = typeof payload.model === 'string' && payload.model.trim().length > 0
    ? payload.model
    : (typeof model?.id === 'string' ? model.id : '');
  const isDeepSeek = isDeepSeekModelId(effectiveModel);
  const isOfficialOrZhiyunDeepSeek = isDeepSeek
    && (isDeepSeekOfficialUrl(baseUrl) || isZhiyunGatewayUrl(baseUrl));
  const usesDeepSeekFormat = model?.compat?.thinkingFormat === 'deepseek';

  if (isOfficialOrZhiyunDeepSeek || usesDeepSeekFormat) {
    const disabledEffort = isDisabledReasoningEffortValue(payload.reasoning_effort);
    const disabledThinkingWithEffort = isRecord(payload.thinking)
      && payload.thinking.type === 'disabled'
      && 'reasoning_effort' in payload;
    if (!disabledEffort && !disabledThinkingWithEffort) {
      return false;
    }
    applyDeepSeekDisabledThinking(payload);
    return true;
  }

  // Custom/third-party DeepSeek models: `"off"` is never valid OpenAI Chat Completions
  // `reasoning_effort` syntax. Translate to Bailian's `enable_thinking: false` on
  // DashScope, leave OpenRouter untouched, and use DeepSeek's `thinking: { type: "disabled" }`
  // on generic OpenAI-compatible DeepSeek gateways.
  if (isDeepSeek && isOffReasoningEffortValue(payload.reasoning_effort)) {
    if (isOpenRouterUrl(baseUrl)) {
      return false;
    }
    if (isAliyunDashScopeUrl(baseUrl)) {
      delete payload.reasoning_effort;
      if (!('enable_thinking' in payload)) {
        payload.enable_thinking = false;
      }
      return true;
    }
    applyDeepSeekDisabledThinking(payload);
    return true;
  }

  return false;
}

/**
 * Remove synthetic disabled-thinking payload fields that pi-ai injects when a
 * reasoning-capable model is invoked without an explicit `reasoningEffort`.
 *
 * Always-reasoning models (such as `gpt-6-astra`, `gpt-6.2-astra`, Claude 5.5,
 * and Gemini 2.5 Pro) reject synthetic `reasoning.effort = "none"`,
 * `thinking = { type: "disabled" }`, or disabled Gemini `thinkingConfig`; and
 * models that do accept `"none"` (such as `gpt-6-luna`) would otherwise have
 * thinking silently turned off whenever the caller left reasoning at default.
 *
 * @param {Record<string, unknown>} payload
 * @param {unknown} modelApi
 */
export function omitSyntheticDisabledThinking(payload, modelApi) {
  if (!isRecord(payload)) return;
  const api = typeof modelApi === 'string' ? modelApi.trim().toLowerCase() : '';

  if (api === ANTHROPIC_MESSAGES_API) {
    if (isRecord(payload.thinking) && payload.thinking.type === 'disabled') {
      delete payload.thinking;
    }
    return;
  }

  if (OPENAI_RESPONSES_FAMILY_APIS.has(api)) {
    if (isRecord(payload.reasoning) && payload.reasoning.effort === 'none') {
      delete payload.reasoning;
    }
    return;
  }

  if (api === OPENAI_COMPLETIONS_API) {
    if (isDisabledReasoningEffortValue(payload.reasoning_effort)) {
      delete payload.reasoning_effort;
    }
    if (isRecord(payload.reasoning) && isDisabledReasoningEffortValue(payload.reasoning.effort)) {
      delete payload.reasoning;
    }
    return;
  }

  if (api === GOOGLE_GENERATIVE_AI_API) {
    if (
      isRecord(payload.config)
      && isRecord(payload.config.thinkingConfig)
      && payload.config.thinkingConfig.includeThoughts !== true
    ) {
      delete payload.config.thinkingConfig;
    }
  }
}

/**
 * Invoke a pi-ai protocol implementation (`stream` or `streamSimple`) with
 * LobsterAI's per-model payload contracts (Kimi K3, `lobsterai_options` v1,
 * `requiresStringContent` / `customParams`, and cross-protocol omission of
 * pi-ai's synthetic disabled-thinking fields when the caller did not
 * explicitly request `off`).
 *
 * @param {{
 *   method: 'stream' | 'streamSimple';
 *   apiImpl: { stream: Function; streamSimple: Function };
 *   model: Record<string, unknown>;
 *   context: unknown;
 *   options?: Record<string, unknown>;
 *   modelMeta?: {
 *     runtimeProfile?: string;
 *     thinkingConfig?: Record<string, unknown>;
 *     requestOptionsVersion?: number;
 *     customParams?: Record<string, unknown>;
 *   };
 *   requestContext?: {
 *     reasoningEffort?: string;
 *     purpose?: string;
 *     sessionId?: string;
 *   };
 * }} params
 */
export function invokeModelApiStream({
  method,
  apiImpl,
  model,
  context,
  options,
  modelMeta,
  requestContext,
}) {
  const isKimiK3 = modelMeta?.runtimeProfile === MOONSHOT_KIMI_K3_PROFILE;
  if (isKimiK3 && model?.api !== OPENAI_COMPLETIONS_API) {
    throw new Error(
      `Kimi K3 compatibility requires ${OPENAI_COMPLETIONS_API} for ${String(model?.provider ?? 'unknown')}/${String(model?.id ?? 'unknown')}; received ${String(model?.api ?? 'unknown')}`,
    );
  }

  const rawRequestedEffort = typeof requestContext?.reasoningEffort === 'string'
    ? requestContext.reasoningEffort.trim().toLowerCase()
    : '';
  const hasExplicitReasoningOption = Boolean(options?.reasoning || options?.reasoningEffort);
  const isCompactionPurpose = typeof requestContext?.purpose === 'string'
    && requestContext.purpose.trim().toLowerCase() === 'compaction';

  const hasRequestOptionsV1 = modelMeta?.requestOptionsVersion === LOBSTERAI_REQUEST_OPTIONS_VERSION
    && isRecord(modelMeta?.thinkingConfig);
  const compactionFallbackThinkingLevel = (
    hasRequestOptionsV1
    && isCompactionPurpose
    && !rawRequestedEffort
    && !hasExplicitReasoningOption
  )
    ? resolveCompactionThinkingLevel(modelMeta.thinkingConfig)
    : undefined;
  const resolvedThinkingLevel = hasRequestOptionsV1
    ? (compactionFallbackThinkingLevel ?? resolveRequestOptionsThinkingLevel(
        modelMeta.thinkingConfig,
        requestContext?.reasoningEffort,
        options?.reasoning ?? options?.reasoningEffort,
      ))
    : undefined;

  const explicitlyRequestedOff = rawRequestedEffort === 'off';
  // When a model does not declare server `thinkingConfig` and the caller did not
  // explicitly request `off` (nor a concrete reasoning level), strip pi-ai's
  // synthetic disabled-thinking payload (`reasoning: { effort: "none" }`,
  // `thinking: { type: "disabled" }`, etc.) so the upstream applies its native
  // default instead of rejecting with 400 or silently disabling thinking.
  const shouldOmitSyntheticDisabledThinking =
    !hasRequestOptionsV1
    && !isRecord(modelMeta?.thinkingConfig)
    && !explicitlyRequestedOff
    && !hasExplicitReasoningOption
    && (
      model?.api === ANTHROPIC_MESSAGES_API
      || OPENAI_RESPONSES_FAMILY_APIS.has(String(model?.api ?? ''))
      || model?.api === OPENAI_COMPLETIONS_API
      || model?.api === GOOGLE_GENERATIVE_AI_API
    );

  const customParams = isRecord(modelMeta?.customParams) && Object.keys(modelMeta.customParams).length > 0
    ? modelMeta.customParams
    : undefined;
  const needsPayloadTransform = Boolean(
    customParams || model?.compat?.requiresStringContent === true,
  );
  const needsDeepSeekDisabledThinkingGuard =
    model?.api === OPENAI_COMPLETIONS_API
    && (
      model?.compat?.thinkingFormat === 'deepseek'
      || isDeepSeekOfficialUrl(model?.baseUrl)
      || isZhiyunGatewayUrl(model?.baseUrl)
      || isDeepSeekModelId(model?.id)
    );

  if (
    !isKimiK3
    && !resolvedThinkingLevel
    && !shouldOmitSyntheticDisabledThinking
    && !needsPayloadTransform
    && !needsDeepSeekDisabledThinkingGuard
  ) {
    return apiImpl[method](model, context, options);
  }

  const effectiveModel = isKimiK3 ? { ...model, reasoning: true } : model;
  const effectiveOptions = { ...(options ?? {}) };
  if (isKimiK3) {
    if (method === 'streamSimple') {
      effectiveOptions.reasoning = KIMI_K3_REASONING_EFFORT;
    } else {
      effectiveOptions.reasoningEffort = KIMI_K3_REASONING_EFFORT;
    }
  }

  const originalOnPayload = typeof options?.onPayload === 'function' ? options.onPayload : undefined;
  const applyPostHooks = (candidate, payloadModel) => {
    if (!isRecord(candidate)) return;
    // Strip pi-ai's synthetic disabled thinking BEFORE merging `customParams`
    // so explicit user `customParams` (e.g. `{ reasoning: { effort: "high" } }`
    // or `{ reasoning: { effort: "none" } }`) always win.
    if (shouldOmitSyntheticDisabledThinking) {
      omitSyntheticDisabledThinking(candidate, (payloadModel ?? effectiveModel)?.api);
    }
    if (needsPayloadTransform) {
      const transformed = applyModelPayloadTransforms(
        candidate,
        payloadModel ?? effectiveModel,
        customParams,
      );
      if (transformed !== candidate && isRecord(transformed)) {
        Object.assign(candidate, transformed);
      }
    }
    if (isKimiK3) {
      applyKimiK3PayloadContract(candidate);
    }
    if (resolvedThinkingLevel) {
      applyLobsterAIRequestOptions(candidate, resolvedThinkingLevel);
    } else if (needsDeepSeekDisabledThinkingGuard) {
      normalizeDeepSeekDisabledThinkingPayload(candidate, payloadModel ?? effectiveModel);
    }
  };

  effectiveOptions.onPayload = (payload, payloadModel) => {
    if (isKimiK3 && isRecord(payload)) {
      applyKimiK3PayloadContract(payload);
    }
    const next = originalOnPayload?.(payload, payloadModel);
    if (next && typeof next.then === 'function') {
      return Promise.resolve(next).then((resolved) => {
        const target = resolved !== undefined ? resolved : payload;
        applyPostHooks(target, payloadModel);
        return resolved !== undefined ? target : undefined;
      });
    }
    const target = next !== undefined ? next : payload;
    applyPostHooks(target, payloadModel);
    return next !== undefined ? target : undefined;
  };

  return apiImpl[method](effectiveModel, context, effectiveOptions);
}

/**
 * Dispatch a provider stream call using the concrete protocol declared on
 * `model.api` (falling back to the provider's default `spec.api`), allowing
 * mixed-protocol providers such as `lobsterai-server` to serve both OpenAI
 * Chat Completions and Anthropic Messages models side-by-side.
 *
 * @param {{
 *   method: 'stream' | 'streamSimple';
 *   spec: { provider: string; api: string };
 *   protocols: Record<string, () => { stream: Function; streamSimple: Function }>;
 *   apiImplCache: Map<string, { stream: Function; streamSimple: Function }>;
 *   model: Record<string, unknown>;
 *   context: unknown;
 *   options?: Record<string, unknown>;
 *   modelRuntimeMeta?: Map<string, Record<string, unknown>>;
 *   requestContext?: { reasoningEffort?: string; purpose?: string; sessionId?: string };
 * }} params
 */
export function dispatchProviderStream({
  method,
  spec,
  protocols,
  apiImplCache,
  catalogProvider,
  model,
  context,
  options,
  modelRuntimeMeta,
  requestContext,
}) {
  /** @type {{ stream: Function; streamSimple: Function } | undefined} */
  let apiImpl;
  if (catalogProvider && !spec.api && typeof catalogProvider[method] === 'function') {
    // Delegate directly to the built-in pi-ai provider so provider-owned API
    // wrappers (e.g. OpenCode's `x-opencode-session` header) stay intact.
    apiImpl = {
      stream: (m, c, o) => catalogProvider.stream(m, c, o),
      streamSimple: (m, c, o) => catalogProvider.streamSimple(m, c, o),
    };
  } else {
    const rawTargetApi = typeof model?.api === 'string' && model.api.trim().length > 0
      ? model.api.trim()
      : spec.api;
    const targetApi = protocols[rawTargetApi] ? rawTargetApi : normalizeProtocol(rawTargetApi);
    apiImpl = apiImplCache.get(targetApi);
    if (!apiImpl) {
      const factory = protocols[targetApi];
      if (!factory) {
        throw new Error(
          `lobster-model-bridge: unsupported protocol "${targetApi}" for model "${spec.provider}/${String(model?.id ?? 'unknown')}"`,
        );
      }
      apiImpl = factory();
      apiImplCache.set(targetApi, apiImpl);
    }
  }
  const modelMeta = typeof model?.id === 'string' ? modelRuntimeMeta?.get(model.id) : undefined;
  return invokeModelApiStream({
    method,
    apiImpl,
    model,
    context,
    options,
    modelMeta,
    requestContext,
  });
}

/**
 * Remove untrusted correlation metadata before deriving any of our own.
 * Match the resolved model endpoint, including the Anthropic origin-only route.
 */
export function prepareLobsterRouteHeaders(profile, request, headers) {
  for (const name of [...headers.keys()]) {
    if (/^x-lobster(?:ai)?-|^traceparent$|^tracestate$/i.test(name)) headers.delete(name);
  }
  const origin = profile?.planProxyOrigin;
  if (!origin) return false;
  const target = request?.baseURL;
  const isValidProxyOrigin = /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)
    || origin === 'http://lobsterai.ipc/llm';
  if (!isValidProxyOrigin
    || profile.provider !== request.provider
    || !profile.baseURL?.startsWith(origin + '/')
    || !/^\/v1(?:\/[^/?#]+)?$/.test(profile.baseURL.slice(origin.length))
    || (target !== profile.baseURL && target !== origin)
    || new URL(target).origin !== new URL(origin).origin) {
    throw new Error('LobsterAI plan proxy route changed before dispatch');
  }
  return true;
}

/**
 * Resolve the Cowork turn `traceId` to propagate via W3C `traceparent`, or
 * `undefined` when the request is an unbilled auxiliary purpose (such as
 * `session-title`) or no valid turn trace is bound.
 *
 * @param {{ purpose?: unknown } | undefined} request
 * @param {{ traceId?: unknown } | undefined} bound
 * @returns {string | undefined}
 */
export function resolveRequestTurnTraceId(request, bound) {
  const purpose = typeof request?.purpose === 'string' ? request.purpose.trim().toLowerCase() : '';
  if (purpose && TURN_TRACE_EXCLUDED_PURPOSES.has(purpose)) {
    return undefined;
  }
  const candidate = bound?.externalTurnActive === true
    ? bound.externalTurnTraceId
    : bound?.traceId;
  const rawTraceId = typeof candidate === 'string' ? candidate.trim().toLowerCase() : '';
  if (!rawTraceId || rawTraceId === INVALID_W3C_TRACE_ID || !W3C_TRACE_ID_RE.test(rawTraceId)) {
    return undefined;
  }
  return rawTraceId;
}

/**
 * Populate LobsterAI correlation headers (`x-lobsterai-instance`,
 * `x-lobsterai-session`, and per-turn W3C `traceparent`) for an outbound
 * `llm-pi-ai/request-headers` hook call.
 *
 * Unbilled auxiliary requests (such as `session-title`) omit `traceparent` so
 * `OpenClawTokenProxy` assigns an isolated generated trace instead of counting
 * them toward the active turn's `observedCompletedRequests`.
 *
 * @param {{
 *   request?: { purpose?: unknown };
 *   headers: Headers;
 *   instanceId?: unknown;
 *   sessionId?: unknown;
 *   bound?: {
 *     coworkSessionId?: unknown;
 *     dshSessionId?: unknown;
 *     traceId?: unknown;
 *     externalTurnActive?: unknown;
 *     externalTurnTraceId?: unknown;
 *     externalTurnUserText?: unknown;
 *   };
 *   buildTraceParent: (traceId: string) => string;
 * }} params
 */
export function applyLobsterRequestHeaders({
  request,
  headers,
  instanceId,
  sessionId,
  bound,
  buildTraceParent,
}) {
  if (typeof instanceId === 'string' && instanceId.length > 0) {
    headers.set('x-lobsterai-instance', instanceId);
  }
  if (bound && typeof bound.coworkSessionId === 'string' && bound.coworkSessionId.length > 0) {
    headers.set('x-lobsterai-session', bound.coworkSessionId);
  }
  const dshSessionId =
    (typeof bound?.dshSessionId === 'string' && bound.dshSessionId.trim())
    || (typeof sessionId === 'string' && sessionId.trim())
    || '';
  if (bound?.externalTurnActive === true && dshSessionId) {
    headers.set('x-lobsterai-dsh-session', dshSessionId);
    if (typeof bound.externalTurnUserText === 'string' && bound.externalTurnUserText.length > 0) {
      headers.set('x-lobsterai-external-user-message', encodeURIComponent(bound.externalTurnUserText));
    }
  }
  if (!headers.has('traceparent')) {
    const turnTraceId = resolveRequestTurnTraceId(request, bound);
    if (turnTraceId) {
      headers.set('traceparent', buildTraceParent(turnTraceId));
    }
  }
}

const FALLBACK_IMAGE_PATCH_PX = 28;
const FALLBACK_IMAGE_MIN_TOKENS = 256;
const FALLBACK_IMAGE_MAX_TOKENS = 4096;
const FALLBACK_IMAGE_PIXEL_BUDGET = 2048 * 2048;

/**
 * Conservative visual token estimator used by `dsh-spill-policy` when a custom
 * or third-party model route does not declare a vendor-specific image token
 * calculator. Prevents spill-policy from failing and retaining raw inline
 * screenshots in memory indefinitely.
 */
export function estimateFallbackImageVisualTokens(width, height) {
  const safeW = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 1024;
  const safeH = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 1024;
  const pixels = safeW * safeH;
  const scale = pixels > FALLBACK_IMAGE_PIXEL_BUDGET ? Math.sqrt(FALLBACK_IMAGE_PIXEL_BUDGET / pixels) : 1;
  const effW = Math.max(1, Math.round(safeW * scale));
  const effH = Math.max(1, Math.round(safeH * scale));
  const estimated = Math.ceil(effW / FALLBACK_IMAGE_PATCH_PX) * Math.ceil(effH / FALLBACK_IMAGE_PATCH_PX);
  return Math.max(FALLBACK_IMAGE_MIN_TOKENS, Math.min(FALLBACK_IMAGE_MAX_TOKENS, estimated));
}

/**
 * Build a DSH `LlmImageRequestPricing` calculator for custom/PiAiAdapter model
 * routes so `dsh-spill-policy` can price and spill oversized screenshot tool
 * results cleanly.
 */
export function createFallbackImageRequestPricing({ formatOffloadedText } = {}) {
  return {
    priceImages(images) {
      return images.map((entry) => {
        const ref = entry?.attachment;
        if (entry?.offloaded === true) {
          return {
            visualTokens: 0,
            text: typeof formatOffloadedText === 'function' ? formatOffloadedText(ref) : '[Offloaded image]',
          };
        }
        return {
          visualTokens: estimateFallbackImageVisualTokens(ref?.width, ref?.height),
          text: '',
        };
      });
    },
  };
}
