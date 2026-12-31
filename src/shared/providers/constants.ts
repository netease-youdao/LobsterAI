/**
 * Provider Constants & Registry — Single Source of Truth
 *
 * All LLM provider identifiers, default configurations, and metadata are
 * defined here as a unified registry. Both main and renderer processes
 * import from this module.
 *
 * When adding a new provider:
 * 1. Add the provider key to ProviderName
 * 2. Add the OpenClaw provider ID to OpenClawProviderId (if different)
 * 3. Add one record to the PROVIDER_DEFINITIONS array
 *    — that's it, types and lookups are derived automatically.
 *
 * Follows the same pattern as PlatformRegistry in src/shared/platform/.
 * String literal constants follow AGENTS.md "String Literal Constants" spec,
 * modeled after src/scheduledTask/constants.ts.
 */

// ═══════════════════════════════════════════════════════
// 1. String Literal Constants
// ═══════════════════════════════════════════════════════

// ─── Provider Name ──────────────────────────────────────────────────────
// providerName identifies the LobsterAI internal provider (config key).
export const ProviderName = {
  OpenAI: 'openai',
  Gemini: 'gemini',
  Xai: 'xai',
  Anthropic: 'anthropic',
  DeepSeek: 'deepseek',
  Moonshot: 'moonshot',
  Zhipu: 'zhipu',
  Minimax: 'minimax',
  Youdaozhiyun: 'youdaozhiyun',
  Qwen: 'qwen',
  Qianfan: 'qianfan',
  Xiaomi: 'xiaomi',
  StepFun: 'stepfun',
  Volcengine: 'volcengine',
  OpenRouter: 'openrouter',
  TrustedRouter: 'trustedrouter',
  Nvidia: 'nvidia',
  OpenCode: 'opencode',
  OpenCodeGo: 'opencode-go',
  Ollama: 'ollama',
  LmStudio: 'lm-studio',
  Custom: 'custom',
  LobsteraiServer: 'lobsterai-server',
  Copilot: 'github-copilot',
} as const;
export type ProviderName = typeof ProviderName[keyof typeof ProviderName];

// ─── OpenClaw Provider ID ───────────────────────────────────────────────
// OpenClaw gateway provider identifiers. May differ from ProviderName.
export const OpenClawProviderId = {
  LobsteraiServer: 'lobsterai-server',
  Moonshot: 'moonshot',
  Google: 'google',
  Xai: 'xai',
  Anthropic: 'anthropic',
  OpenAI: 'openai',
  OpenAICodex: 'openai-codex',
  DeepSeek: 'deepseek',
  Qianfan: 'qianfan',
  Qwen: 'qwen',
  Zai: 'zai', // OpenClaw official provider ID for Zhipu/GLM
  Volcengine: 'volcengine',
  // OpenClaw catalog provider for Volcengine Coding Plan models. Used for
  // catalog lookups only; LobsterAI writes plan models under `volcengine`.
  VolcenginePlan: 'volcengine-plan',
  Minimax: 'minimax',
  MinimaxPortal: 'minimax-portal',
  Youdaozhiyun: 'youdaozhiyun',
  StepFun: 'stepfun',
  Xiaomi: 'xiaomi',
  OpenRouter: 'openrouter',
  TrustedRouter: 'trustedrouter',
  Nvidia: 'nvidia',
  OpenCode: 'opencode',
  OpenCodeGo: 'opencode-go',
  Copilot: 'github-copilot',
  LobsteraiCopilot: 'lobsterai-copilot',
  Ollama: 'ollama',
  LmStudio: 'lm-studio',
  Lobster: 'lobster',
} as const;
export type OpenClawProviderId = typeof OpenClawProviderId[keyof typeof OpenClawProviderId];

// ─── Canonical DSH Provider ID Alias Map ────────────────────────────────
// Maps legacy/OpenClaw gateway provider IDs to the canonical LobsterAI/DSH
// provider IDs registered in `dshProviderSync` (matching `ProviderName`).
const DSH_PROVIDER_ID_ALIASES: Readonly<Record<string, string>> = {
  [OpenClawProviderId.Zai]: ProviderName.Zhipu,
  [OpenClawProviderId.Google]: ProviderName.Gemini,
  [OpenClawProviderId.LobsteraiCopilot]: ProviderName.Copilot,
  [OpenClawProviderId.MinimaxPortal]: ProviderName.Minimax,
  [OpenClawProviderId.OpenAICodex]: ProviderName.OpenAI,
};

/**
 * Canonicalize legacy/OpenClaw provider IDs (`zai`, `google`,
 * `lobsterai-copilot`, `minimax-portal`, `openai-codex`) to their canonical
 * DSH provider IDs (`zhipu`, `gemini`, `github-copilot`, `minimax`, `openai`).
 */
export function canonicalizeDshProviderId(providerId: string): string {
  const trimmed = providerId.trim();
  if (!trimmed) return trimmed;
  return DSH_PROVIDER_ID_ALIASES[trimmed] ?? trimmed;
}

/**
 * Canonicalize the provider prefix of a `provider/model` reference while
 * preserving the model ID (including any nested slashes like OpenRouter IDs).
 */
export function canonicalizeDshModelRef(modelRef: string): string {
  const trimmed = modelRef.trim();
  const slashIndex = trimmed.indexOf('/');
  if (slashIndex <= 0 || slashIndex === trimmed.length - 1) return trimmed;
  const providerId = trimmed.slice(0, slashIndex).trim();
  const modelId = trimmed.slice(slashIndex + 1).trim();
  if (!providerId || !modelId) return trimmed;
  return `${canonicalizeDshProviderId(providerId)}/${modelId}`;
}

// ─── OpenClaw API Protocol ──────────────────────────────────────────────
export const OpenClawApi = {
  AnthropicMessages: 'anthropic-messages',
  OpenAICompletions: 'openai-completions',
  OpenAIResponses: 'openai-responses',
  OpenAICodexResponses: 'openai-codex-responses',
  OpenAIChatGPTResponses: 'openai-chatgpt-responses',
  GoogleGenerativeAI: 'google-generative-ai',
} as const;
export type OpenClawApi = typeof OpenClawApi[keyof typeof OpenClawApi];

// ─── API Format (provider default protocol format) ──────────────────────
export const ApiFormat = {
  OpenAI: 'openai',
  Anthropic: 'anthropic',
  Gemini: 'gemini',
} as const;
export type ApiFormat = typeof ApiFormat[keyof typeof ApiFormat];

// ─── OpenAI API Mode (endpoint family under ApiFormat.OpenAI) ───────────
// Kept separate from ApiFormat so older builds that only know
// 'anthropic' | 'openai' fall back to Chat Completions instead of
// misreading an unknown format.
export const OpenAIApiMode = {
  ChatCompletions: 'chat-completions',
  Responses: 'responses',
} as const;
export type OpenAIApiMode = typeof OpenAIApiMode[keyof typeof OpenAIApiMode];

// ─── Auth Type ──────────────────────────────────────────────────────────
export const AuthType = {
  ApiKey: 'api-key',
  OAuth: 'oauth',
} as const;
export type AuthType = typeof AuthType[keyof typeof AuthType];

export const ProviderAuthType = {
  ApiKey: 'apikey',
  OAuth: 'oauth',
} as const;
export type ProviderAuthType = typeof ProviderAuthType[keyof typeof ProviderAuthType];

// ═══════════════════════════════════════════════════════
// 2. Provider Definition Shape
// ═══════════════════════════════════════════════════════

interface ProviderDefInput {
  /** Provider identifier (e.g. 'openai', 'moonshot') */
  readonly id: string;
  /** Human-readable display name shown in UI, e.g. 'OpenAI', 'GitHub Copilot' */
  readonly label: string;
  /** Provider console / product website URL */
  readonly website?: string;
  /** API key creation page URL. Omit for providers that don't use API keys (e.g. Ollama). */
  readonly apiKeyUrl?: string;
  /** Default base URL */
  readonly defaultBaseUrl: string;
  /** Default API format */
  readonly defaultApiFormat: ApiFormat;
  /** Matching `@earendil-works/pi-ai` built-in catalog provider ID when backed by pi-ai metadata/runtime. */
  readonly catalogProvider?: string;
  /**
   * True when the `pi-ai` catalog provider routes each model across its own
   * wire protocol / endpoint (e.g. OpenCode Zen / Go) with no single base URL.
   */
  readonly catalogRouted?: boolean;
  /**
   * Model listing that needs no API key. While the configured base URL is on the
   * same origin, live discovery reads this URL and never sends the saved key to it.
   */
  readonly publicModelListUrl?: string;
  /** Fixed, non-user-specific headers sent with every model request to this provider. */
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  /** Whether this provider supports codingPlan mode */
  readonly codingPlanSupported: boolean;
  /**
   * Coding Plan dedicated endpoints (only for codingPlanSupported=true providers).
   * openai: OpenAI-compatible format endpoint
   * anthropic: Anthropic-compatible format endpoint
   * Either field may be omitted for providers that only support one protocol.
   */
  readonly codingPlanUrls?: {
    readonly openai?: string;
    readonly anthropic?: string;
  };
  /**
   * When set, resolveCodingPlanBaseUrl will use this format (and its URL) regardless
   * of the caller's current apiFormat. Use for providers whose coding plan endpoint
   * only supports a single protocol (e.g. Zhipu coding plan is openai-only).
   */
  readonly preferredCodingPlanFormat?: 'openai' | 'anthropic';
  /**
   * Default baseUrl when switching apiFormat.
   * Used by Settings UI to auto-switch baseUrl when toggling anthropic/openai format.
   * If omitted, both formats use defaultBaseUrl.
   */
  readonly switchableBaseUrls?: {
    readonly anthropic: string;
    readonly openai: string;
  };
  /** Region grouping for locale display ordering */
  readonly region: 'china' | 'global';
  /** Priority ordering for English locale display (lower = higher priority, 0 = no special priority) */
  readonly enPriority: number;
  /** Default model list */
  readonly defaultModels: readonly {
    readonly id: string;
    readonly name: string;
    readonly supportsImage: boolean;
    readonly supportsVideo?: boolean;
    readonly supportsThinking?: boolean;
    readonly contextWindow?: number;
    readonly maxTokens?: number;
  }[];
  /**
   * Coding Plan dedicated model list (only meaningful when codingPlanSupported=true).
   * When the user toggles codingPlanEnabled in Settings, the model list is replaced
   * with this list. When unset, coding plan mode keeps the same models as defaultModels.
   */
  readonly codingPlanModels?: readonly {
    readonly id: string;
    readonly name: string;
    readonly supportsImage: boolean;
    readonly supportsVideo?: boolean;
    readonly supportsThinking?: boolean;
    readonly contextWindow?: number;
    readonly maxTokens?: number;
  }[];
  /**
   * Models that used to be in defaultModels. They are no longer seeded into new
   * configs, but their capability metadata stays known so saved user configs that
   * still list them keep resolving the same image/thinking/context values.
   */
  readonly legacyModels?: readonly {
    readonly id: string;
    readonly name: string;
    readonly supportsImage: boolean;
    readonly supportsVideo?: boolean;
    readonly supportsThinking?: boolean;
    readonly contextWindow?: number;
    readonly maxTokens?: number;
  }[];
  /**
   * The OpenClaw gateway provider ID used when building model refs (e.g. "provider/modelId").
   * Most providers share the same value as `id`, but some differ
   * (e.g. zhipu → zai, gemini → google).
   * Used by renderer to construct scheduled-task model references without
   * importing main-process-only openclawConfigSync.
   */
  readonly openClawProviderId: OpenClawProviderId;
}

// ═══════════════════════════════════════════════════════
// 3. Provider Definitions — the single source of truth
//    Array order = Chinese UI display order
//    (CHINA first, then GLOBAL, matching existing config.ts order).
// ═══════════════════════════════════════════════════════

const DEEPSEEK_V4_CONTEXT_WINDOW = 1_000_000;

const PROVIDER_DEFINITIONS = [
  // ── China ──
  {
    id: ProviderName.DeepSeek,
    label: 'DeepSeek',
    website: 'https://platform.deepseek.com',
    apiKeyUrl: 'https://platform.deepseek.com/api_keys',
    openClawProviderId: OpenClawProviderId.DeepSeek,
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    switchableBaseUrls: {
      anthropic: 'https://api.deepseek.com/anthropic',
      openai: 'https://api.deepseek.com',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsThinking: true, contextWindow: DEEPSEEK_V4_CONTEXT_WINDOW },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsImage: false, supportsThinking: true, contextWindow: DEEPSEEK_V4_CONTEXT_WINDOW },
    ],
    legacyModels: [
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', supportsImage: false, supportsThinking: true },
    ],
  },
  {
    id: ProviderName.Moonshot,
    label: 'Moonshot',
    website: 'https://platform.moonshot.cn',
    apiKeyUrl: 'https://platform.moonshot.cn/console/api-keys',
    openClawProviderId: OpenClawProviderId.Moonshot,
    // Moonshot's /anthropic endpoint does not fully implement the Anthropic Messages spec
    // (no tool use, incomplete streaming, etc.). API connectivity tests pass, but actual
    // cowork sessions fail to send/receive messages. Force OpenAI-compatible format instead.
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: true,
    codingPlanUrls: {
      openai: 'https://api.kimi.com/coding/v1',
      anthropic: 'https://api.kimi.com/coding',
    },
    preferredCodingPlanFormat: 'anthropic',
    switchableBaseUrls: {
      anthropic: 'https://api.moonshot.cn/anthropic',
      openai: 'https://api.moonshot.cn/v1',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'kimi-k3', name: 'Kimi K3', supportsImage: true, supportsVideo: true, supportsThinking: true, contextWindow: 1_048_576, maxTokens: 1_048_576 },
      { id: 'kimi-k2.7-code', name: 'Kimi K2.7 Code', supportsImage: true, supportsThinking: true, contextWindow: 262_144 },
      { id: 'kimi-k2.6', name: 'Kimi K2.6', supportsImage: true, supportsThinking: true, contextWindow: 262_144 },
    ],
    legacyModels: [
      { id: 'kimi-k2.5', name: 'Kimi K2.5', supportsImage: true, supportsThinking: true, contextWindow: 262_144 },
    ],
    codingPlanModels: [{ id: 'kimi-for-coding', name: 'Kimi K2.5', supportsImage: true, supportsThinking: true, contextWindow: 256_000 }],
  },
  {
    id: ProviderName.Qwen,
    label: 'Qwen',
    website: 'https://dashscope.console.aliyun.com',
    apiKeyUrl: 'https://dashscope.console.aliyun.com/apiKey',
    openClawProviderId: OpenClawProviderId.Qwen,
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic',
    defaultApiFormat: ApiFormat.Anthropic,
    codingPlanSupported: true,
    codingPlanUrls: {
      openai: 'https://coding.dashscope.aliyuncs.com/v1',
      anthropic: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    },
    preferredCodingPlanFormat: 'openai',
    switchableBaseUrls: {
      anthropic: 'https://dashscope.aliyuncs.com/apps/anthropic',
      openai: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'qwen3.8-max', name: 'Qwen3.8 Max', supportsImage: true, contextWindow: 1_000_000 },
      { id: 'qwen3.7-plus', name: 'Qwen3.7 Plus', supportsImage: true, contextWindow: 1_000_000 },
      { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', supportsImage: true, contextWindow: 1_000_000 },
    ],
    legacyModels: [
      { id: 'qwen3.6-plus', name: 'Qwen3.6 Plus', supportsImage: true, contextWindow: 1_000_000 },
      { id: 'qwen3.5-plus', name: 'Qwen3.5 Plus', supportsImage: true, contextWindow: 1_000_000 },
    ],
  },
  {
    id: ProviderName.Zhipu,
    label: 'Zhipu',
    website: 'https://open.bigmodel.cn',
    apiKeyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    openClawProviderId: OpenClawProviderId.Zai,
    defaultBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
    defaultApiFormat: ApiFormat.Anthropic,
    codingPlanSupported: true,
    codingPlanUrls: {
      openai: 'https://open.bigmodel.cn/api/coding/paas/v4',
      anthropic: 'https://open.bigmodel.cn/api/anthropic',
    },
    preferredCodingPlanFormat: 'openai',
    switchableBaseUrls: {
      anthropic: 'https://open.bigmodel.cn/api/anthropic',
      openai: 'https://open.bigmodel.cn/api/paas/v4',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'glm-5.3', name: 'GLM 5.3', supportsImage: false, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'glm-5.1', name: 'GLM 5.1', supportsImage: false, supportsThinking: true, contextWindow: 202_800 },
    ],
    legacyModels: [
      { id: 'glm-5', name: 'GLM 5', supportsImage: false, supportsThinking: true, contextWindow: 202_800 },
      { id: 'glm-4.7', name: 'GLM 4.7', supportsImage: false, supportsThinking: true, contextWindow: 204_800 },
    ],
  },
  {
    id: ProviderName.Minimax,
    label: 'MiniMax',
    website: 'https://platform.minimaxi.com',
    apiKeyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    openClawProviderId: OpenClawProviderId.Minimax,
    defaultBaseUrl: 'https://api.minimaxi.com/anthropic',
    defaultApiFormat: ApiFormat.Anthropic,
    codingPlanSupported: false,
    switchableBaseUrls: {
      anthropic: 'https://api.minimaxi.com/anthropic',
      openai: 'https://api.minimaxi.com/v1',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'MiniMax-M3', name: 'MiniMax M3', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'MiniMax-M2.7', name: 'MiniMax M2.7', supportsImage: false, contextWindow: 204_800 },
      { id: 'MiniMax-M2.7-highspeed', name: 'MiniMax M2.7 Highspeed', supportsImage: false, contextWindow: 204_800 },
    ],
    legacyModels: [
      { id: 'MiniMax-M2.5', name: 'MiniMax M2.5', supportsImage: false, contextWindow: 204_800 },
    ],
  },
  {
    id: ProviderName.Volcengine,
    label: 'Volcengine',
    website: 'https://console.volcengine.com/ark',
    apiKeyUrl: 'https://console.volcengine.com/ark',
    openClawProviderId: OpenClawProviderId.Volcengine,
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/compatible',
    defaultApiFormat: ApiFormat.Anthropic,
    codingPlanSupported: true,
    codingPlanUrls: {
      openai: 'https://ark.cn-beijing.volces.com/api/coding/v3',
      anthropic: 'https://ark.cn-beijing.volces.com/api/coding',
    },
    switchableBaseUrls: {
      anthropic: 'https://ark.cn-beijing.volces.com/api/compatible',
      openai: 'https://ark.cn-beijing.volces.com/api/v3',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'doubao-seed-2-0-pro-260215', name: 'Doubao-Seed-2.0-pro', supportsImage: true, supportsThinking: true },
      { id: 'ark-code-latest', name: 'Auto', supportsImage: true, supportsThinking: true },
      { id: 'doubao-seed-2-0-lite-260215', name: 'Doubao-Seed-2.0-lite', supportsImage: true, supportsThinking: true },
      { id: 'doubao-seed-2-0-mini-260215', name: 'Doubao-Seed-2.0-mini', supportsImage: true, supportsThinking: true },
    ],
  },
  {
    id: ProviderName.Youdaozhiyun,
    label: 'Youdao',
    website: 'https://ai.youdao.com',
    apiKeyUrl: 'https://ai.youdao.com/console',
    openClawProviderId: OpenClawProviderId.Youdaozhiyun,
    defaultBaseUrl: 'https://openapi.youdao.com/llmgateway/api/v1/chat/completions',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', supportsImage: false, supportsThinking: true },
      {
        id: 'deepseek-inhouse-reasoner',
        name: 'DeepSeek Reasoner (\u5b89\u5168)',
        supportsImage: false,
        supportsThinking: true,
      },
    ],
  },
  {
    id: ProviderName.Qianfan,
    label: 'Qianfan',
    apiKeyUrl: 'https://console.bce.baidu.com/qianfan/ais/console/apiKey',
    openClawProviderId: OpenClawProviderId.Qianfan,
    defaultBaseUrl: 'https://qianfan.baidubce.com/v2',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: true,
    codingPlanUrls: {
      openai: 'https://qianfan.baidubce.com/v2/coding/chat/completions',
    },
    preferredCodingPlanFormat: 'openai',
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'kimi-k2.5', name: 'Kimi K2.5', supportsImage: false },
      { id: 'glm-5.1', name: 'GLM 5.1', supportsImage: false, supportsThinking: true },
      { id: 'minimax-m2.5', name: 'MiniMax M2.5', supportsImage: false },
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsThinking: true, contextWindow: DEEPSEEK_V4_CONTEXT_WINDOW },
      { id: 'ernie-4.5-turbo-20260402', name: 'ERNIE 4.5 Turbo', supportsImage: false },
    ],
  },
  {
    id: ProviderName.StepFun,
    label: 'StepFun',
    website: 'https://platform.stepfun.com',
    apiKeyUrl: 'https://platform.stepfun.com/interface-key',
    openClawProviderId: OpenClawProviderId.StepFun,
    defaultBaseUrl: 'https://api.stepfun.com/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    region: 'china',
    enPriority: 0,
    defaultModels: [{ id: 'step-3.5-flash', name: 'Step 3.5 Flash', supportsImage: false }],
  },
  {
    id: ProviderName.Xiaomi,
    label: 'Xiaomi',
    website: 'https://dev.mi.com/platform',
    apiKeyUrl: 'https://dev.mi.com/platform',
    openClawProviderId: OpenClawProviderId.Xiaomi,
    defaultBaseUrl: 'https://api.xiaomimimo.com/v1/chat/completions',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: true,
    codingPlanUrls: {
      openai: 'https://token-plan-cn.xiaomimimo.com/v1',
      anthropic: 'https://token-plan-cn.xiaomimimo.com/anthropic',
    },
    switchableBaseUrls: {
      anthropic: 'https://api.xiaomimimo.com/anthropic',
      openai: 'https://api.xiaomimimo.com/v1/chat/completions',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'mimo-v2.6-pro', name: 'MiMo V2.6 Pro', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'mimo-v2.5', name: 'MiMo V2.5', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
    ],
    legacyModels: [
      { id: 'mimo-v2.5-pro', name: 'MiMo V2.5 Pro', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
    ],
  },
  {
    id: ProviderName.Ollama,
    label: 'Ollama',
    website: 'https://ollama.com',
    openClawProviderId: OpenClawProviderId.Ollama,
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    switchableBaseUrls: {
      anthropic: 'http://localhost:11434',
      openai: 'http://localhost:11434/v1',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [
      { id: 'qwen3-coder-next', name: 'Qwen3-Coder-Next', supportsImage: false },
      { id: 'glm-4.7-flash', name: 'GLM 4.7 Flash', supportsImage: false },
    ],
  },
  {
    id: ProviderName.LmStudio,
    label: 'LM Studio',
    website: 'https://lmstudio.ai',
    openClawProviderId: OpenClawProviderId.LmStudio,
    defaultBaseUrl: 'http://localhost:1234/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    switchableBaseUrls: {
      anthropic: 'http://localhost:1234',
      openai: 'http://localhost:1234/v1',
    },
    region: 'china',
    enPriority: 0,
    defaultModels: [],
  },
  // ── Global ──
  {
    id: ProviderName.Copilot,
    label: 'GitHub Copilot',
    openClawProviderId: OpenClawProviderId.LobsteraiCopilot,
    defaultBaseUrl: 'https://api.individual.githubcopilot.com',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    region: 'global',
    enPriority: 0,
    defaultModels: [
      { id: 'gpt-5-mini', name: 'GPT-5 mini', supportsImage: true },
      { id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5', supportsImage: true },
      { id: 'gpt-4.1', name: 'GPT-4.1', supportsImage: true },
      { id: 'gpt-4o', name: 'GPT-4o', supportsImage: true },
    ],
  },
  {
    id: ProviderName.OpenAI,
    label: 'OpenAI',
    website: 'https://platform.openai.com',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    openClawProviderId: OpenClawProviderId.OpenAI,
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    region: 'global',
    enPriority: 1,
    defaultModels: [
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'gpt-5.5', name: 'GPT-5.5', supportsImage: true, supportsThinking: true },
      { id: 'gpt-5.4', name: 'GPT-5.4', supportsImage: true, supportsThinking: true },
    ],
  },
  {
    id: ProviderName.Gemini,
    label: 'Gemini',
    website: 'https://aistudio.google.com',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
    openClawProviderId: OpenClawProviderId.Google,
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultApiFormat: ApiFormat.Gemini,
    codingPlanSupported: false,
    region: 'global',
    enPriority: 3,
    defaultModels: [
      { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro', supportsImage: true, supportsThinking: true },
      { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash', supportsImage: true, supportsThinking: true },
      { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', supportsImage: true, supportsThinking: true },
    ],
  },
  {
    id: ProviderName.Xai,
    label: 'xAI (Grok)',
    website: 'https://console.x.ai',
    apiKeyUrl: 'https://console.x.ai',
    openClawProviderId: OpenClawProviderId.Xai,
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    codingPlanSupported: false,
    region: 'global',
    enPriority: 4,
    // The pinned OpenClaw xai extension forward-resolves new grok-4.* IDs even
    // before they enter its built-in catalog; retired IDs are still pruned.
    defaultModels: [
      { id: 'grok-4.5', name: 'Grok 4.5', supportsImage: true, supportsThinking: true, contextWindow: 500_000 },
      { id: 'grok-4.3', name: 'Grok 4.3', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'grok-build-0.1', name: 'Grok Build 0.1', supportsImage: true, supportsThinking: true, contextWindow: 256_000 },
    ],
  },
  {
    id: ProviderName.Anthropic,
    label: 'Anthropic',
    website: 'https://console.anthropic.com',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys',
    openClawProviderId: OpenClawProviderId.Anthropic,
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultApiFormat: ApiFormat.Anthropic,
    codingPlanSupported: false,
    region: 'global',
    enPriority: 2,
    defaultModels: [
      { id: 'claude-opus-4-7', name: 'Claude Opus 4.7', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
    ],
  },
  {
    id: ProviderName.OpenRouter,
    label: 'OpenRouter',
    website: 'https://openrouter.ai',
    apiKeyUrl: 'https://openrouter.ai/keys',
    openClawProviderId: OpenClawProviderId.OpenRouter,
    defaultBaseUrl: 'https://openrouter.ai/api',
    defaultApiFormat: ApiFormat.Anthropic,
    codingPlanSupported: false,
    switchableBaseUrls: {
      anthropic: 'https://openrouter.ai/api',
      openai: 'https://openrouter.ai/api/v1',
    },
    region: 'global',
    enPriority: 0,
    defaultModels: [
      { id: 'anthropic/claude-sonnet-4.6', name: 'Claude Sonnet 4.6', supportsImage: true, supportsThinking: true },
      { id: 'anthropic/claude-opus-4.7', name: 'Claude Opus 4.7', supportsImage: true, supportsThinking: true },
      { id: 'openai/gpt-5.5', name: 'GPT 5.5', supportsImage: true, supportsThinking: true },
      { id: 'google/gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro', supportsImage: true, supportsThinking: true },
    ],
  },
  {
    id: ProviderName.TrustedRouter,
    label: 'TrustedRouter',
    website: 'https://trustedrouter.com?utm_source=lobsterai',
    apiKeyUrl: 'https://trustedrouter.com/console/api-keys?utm_source=lobsterai',
    openClawProviderId: OpenClawProviderId.TrustedRouter,
    defaultBaseUrl: 'https://api.trustedrouter.com/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    // The full listing also has image, audio, video and embedding models.
    publicModelListUrl: 'https://api.trustedrouter.com/v1/models?output_modalities=text',
    defaultHeaders: { 'X-Title': 'LobsterAI' },
    codingPlanSupported: false,
    switchableBaseUrls: {
      anthropic: 'https://api.trustedrouter.com',
      openai: 'https://api.trustedrouter.com/v1',
    },
    region: 'global',
    enPriority: 0,
    defaultModels: [
      { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'openai/gpt-6.2-sol', name: 'GPT-6.2 Sol', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'z-ai/glm-5.3-flash', name: 'GLM-5.3-Flash', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
    ],
  },
  {
    id: ProviderName.Nvidia,
    label: 'NVIDIA',
    website: 'https://build.nvidia.com',
    apiKeyUrl: 'https://build.nvidia.com/settings/api-keys',
    openClawProviderId: OpenClawProviderId.Nvidia,
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultApiFormat: ApiFormat.OpenAI,
    catalogProvider: 'nvidia',
    codingPlanSupported: false,
    region: 'global',
    enPriority: 0,
    defaultModels: [
      { id: 'nvidia/nemotron-3-ultra-550b-a55b', name: 'Nemotron 3 Ultra 550B A55B', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b', name: 'Nemotron 3.5 Super VL 120B A12B', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'z-ai/glm-5.3-flash', name: 'GLM-5.3-Flash', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
    ],
  },
  {
    id: ProviderName.OpenCode,
    label: 'OpenCode Zen',
    website: 'https://opencode.ai/zen',
    apiKeyUrl: 'https://opencode.ai/auth',
    openClawProviderId: OpenClawProviderId.OpenCode,
    defaultBaseUrl: '',
    defaultApiFormat: ApiFormat.OpenAI,
    catalogProvider: 'opencode',
    catalogRouted: true,
    codingPlanSupported: false,
    region: 'global',
    enPriority: 0,
    defaultModels: [
      { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'claude-opus-4-7', name: 'Claude Opus 4.7', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'gpt-5.4', name: 'GPT-5.4', supportsImage: true, supportsThinking: true, contextWindow: 272_000 },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
      { id: 'deepseek-v4.1-flash-free', name: 'DeepSeek V4.1 Flash Free', supportsImage: true, supportsThinking: true, contextWindow: 200_000 },
    ],
  },
  {
    id: ProviderName.OpenCodeGo,
    label: 'OpenCode Go',
    website: 'https://opencode.ai/go',
    apiKeyUrl: 'https://opencode.ai/auth',
    openClawProviderId: OpenClawProviderId.OpenCodeGo,
    defaultBaseUrl: '',
    defaultApiFormat: ApiFormat.OpenAI,
    catalogProvider: 'opencode-go',
    catalogRouted: true,
    codingPlanSupported: false,
    region: 'global',
    enPriority: 0,
    defaultModels: [
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1017', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'glm-5.3', name: 'GLM-5.3', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'qwen3.8-max', name: 'Qwen3.8 Max', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', supportsImage: true, supportsThinking: true, contextWindow: 1_048_576 },
    ],
  },
] as const satisfies readonly ProviderDefInput[];

// ═══════════════════════════════════════════════════════
// 4. Provider Definition Interface (public)
// ═══════════════════════════════════════════════════════

export interface ProviderDef {
  /** Provider identifier (e.g. 'openai', 'moonshot') */
  readonly id: string;
  /** Human-readable display name shown in UI */
  readonly label: string;
  /** Provider console / product website URL */
  readonly website?: string;
  /** API key creation page URL */
  readonly apiKeyUrl?: string;
  /** Default base URL */
  readonly defaultBaseUrl: string;
  /** Default API format */
  readonly defaultApiFormat: ApiFormat;
  /** Matching `@earendil-works/pi-ai` built-in catalog provider ID when backed by pi-ai metadata/runtime. */
  readonly catalogProvider?: string;
  /**
   * True when the `pi-ai` catalog provider routes each model across its own
   * wire protocol / endpoint (e.g. OpenCode Zen / Go) with no single base URL.
   */
  readonly catalogRouted?: boolean;
  /**
   * Model listing that needs no API key. While the configured base URL is on the
   * same origin, live discovery reads this URL and never sends the saved key to it.
   */
  readonly publicModelListUrl?: string;
  /** Fixed, non-user-specific headers sent with every model request to this provider. */
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  /** Whether this provider supports codingPlan mode */
  readonly codingPlanSupported: boolean;
  /** Coding Plan dedicated endpoints */
  readonly codingPlanUrls?: {
    readonly openai?: string;
    readonly anthropic?: string;
  };
  /** When set, overrides caller's apiFormat for coding plan URL resolution. */
  readonly preferredCodingPlanFormat?: 'openai' | 'anthropic';
  /** Default baseUrl per apiFormat for UI switching */
  readonly switchableBaseUrls?: {
    readonly anthropic: string;
    readonly openai: string;
  };
  /** Region grouping for locale display ordering */
  readonly region: 'china' | 'global';
  /** Priority ordering for English locale display (lower = higher priority, 0 = no special priority) */
  readonly enPriority: number;
  /** Default model list */
  readonly defaultModels: readonly {
    readonly id: string;
    readonly name: string;
    readonly supportsImage: boolean;
    readonly supportsVideo?: boolean;
    readonly supportsThinking?: boolean;
    readonly contextWindow?: number;
    readonly maxTokens?: number;
  }[];
  readonly codingPlanModels?: readonly {
    readonly id: string;
    readonly name: string;
    readonly supportsImage: boolean;
    readonly supportsVideo?: boolean;
    readonly supportsThinking?: boolean;
    readonly contextWindow?: number;
    readonly maxTokens?: number;
  }[];
  /** Former default models, kept only for capability lookup of saved configs */
  readonly legacyModels?: readonly {
    readonly id: string;
    readonly name: string;
    readonly supportsImage: boolean;
    readonly supportsVideo?: boolean;
    readonly supportsThinking?: boolean;
    readonly contextWindow?: number;
    readonly maxTokens?: number;
  }[];
  readonly openClawProviderId: OpenClawProviderId;
}

const getKnownProviderModels = (def: ProviderDef) => [
  ...def.defaultModels,
  ...(def.codingPlanModels ?? []),
  ...(def.legacyModels ?? []),
];

// ═══════════════════════════════════════════════════════
// 5. Registry Implementation
// ═══════════════════════════════════════════════════════

const isValidContextWindow = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/**
 * Normalize a model ID for fallback registry lookups across proxies and relays
 * that prepend vendor paths (e.g. `anthropic/claude-sonnet-4-6`), vary casing,
 * or swap dots and dashes in minor versions (e.g. `claude-sonnet-4.6`).
 */
const normalizeRegistryModelLookupKey = (modelId: string): string => {
  const trimmed = modelId.trim().toLowerCase();
  const bare = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : trimmed;
  return bare.replace(/(\d)\.(\d)/g, '$1-$2');
};

class ProviderRegistryImpl {
  private readonly defs: readonly ProviderDef[];
  private readonly idIndex: ReadonlyMap<string, ProviderDef>;
  private readonly modelCapabilityIndex: ReadonlyMap<string, boolean>;
  private readonly modelCapabilityNormalizedIndex: ReadonlyMap<string, boolean>;
  private readonly modelThinkingCapabilityIndex: ReadonlyMap<string, boolean>;
  private readonly modelThinkingCapabilityNormalizedIndex: ReadonlyMap<string, boolean>;
  private readonly modelVideoCapabilityIndex: ReadonlyMap<string, boolean>;
  private readonly modelVideoCapabilityNormalizedIndex: ReadonlyMap<string, boolean>;
  private readonly modelContextWindowIndex: ReadonlyMap<string, number>;
  private readonly modelContextWindowNormalizedIndex: ReadonlyMap<string, number>;
  private readonly modelMaxTokensIndex: ReadonlyMap<string, number>;
  private readonly modelMaxTokensNormalizedIndex: ReadonlyMap<string, number>;

  constructor(definitions: readonly ProviderDef[]) {
    this.defs = definitions;
    const idx = new Map<string, ProviderDef>();
    const modelIdx = new Map<string, boolean>();
    const modelNormIdx = new Map<string, boolean>();
    const modelThinkingIdx = new Map<string, boolean>();
    const modelThinkingNormIdx = new Map<string, boolean>();
    const modelVideoIdx = new Map<string, boolean>();
    const modelVideoNormIdx = new Map<string, boolean>();
    const contextWindowIdx = new Map<string, number>();
    const contextWindowNormIdx = new Map<string, number>();
    const maxTokensIdx = new Map<string, number>();
    const maxTokensNormIdx = new Map<string, number>();
    for (const def of definitions) {
      idx.set(def.id, def);
      // Skip multi-provider catalog-routed gateways so their unprefixed model IDs
      // (e.g. `claude-sonnet-4-6`, `deepseek-v4-pro`) never pollute cross-provider fallbacks.
      // The same goes for a router with a public listing: its limits describe its own routes.
      if (def.catalogRouted || def.publicModelListUrl) {
        continue;
      }
      for (const model of getKnownProviderModels(def)) {
        const normKey = normalizeRegistryModelLookupKey(model.id);

        const existing = modelIdx.get(model.id);
        modelIdx.set(model.id, existing === true || model.supportsImage);
        const existingNorm = modelNormIdx.get(normKey);
        modelNormIdx.set(normKey, existingNorm === true || model.supportsImage);

        if (typeof model.supportsThinking === 'boolean') {
          const existingThinking = modelThinkingIdx.get(model.id);
          modelThinkingIdx.set(model.id, existingThinking === true || model.supportsThinking);
          const existingThinkingNorm = modelThinkingNormIdx.get(normKey);
          modelThinkingNormIdx.set(normKey, existingThinkingNorm === true || model.supportsThinking);
        }

        const existingVideo = modelVideoIdx.get(model.id);
        modelVideoIdx.set(model.id, existingVideo === true || model.supportsVideo === true);
        const existingVideoNorm = modelVideoNormIdx.get(normKey);
        modelVideoNormIdx.set(normKey, existingVideoNorm === true || model.supportsVideo === true);

        if (isValidContextWindow(model.contextWindow)) {
          const existingContextWindow = contextWindowIdx.get(model.id);
          if (existingContextWindow === undefined || model.contextWindow > existingContextWindow) {
            contextWindowIdx.set(model.id, model.contextWindow);
          }
          const existingContextWindowNorm = contextWindowNormIdx.get(normKey);
          if (existingContextWindowNorm === undefined || model.contextWindow > existingContextWindowNorm) {
            contextWindowNormIdx.set(normKey, model.contextWindow);
          }
        }
        if (isValidContextWindow(model.maxTokens)) {
          const existingMaxTokens = maxTokensIdx.get(model.id);
          if (existingMaxTokens === undefined || model.maxTokens > existingMaxTokens) {
            maxTokensIdx.set(model.id, model.maxTokens);
          }
          const existingMaxTokensNorm = maxTokensNormIdx.get(normKey);
          if (existingMaxTokensNorm === undefined || model.maxTokens > existingMaxTokensNorm) {
            maxTokensNormIdx.set(normKey, model.maxTokens);
          }
        }
      }
    }
    this.idIndex = idx;
    this.modelCapabilityIndex = modelIdx;
    this.modelCapabilityNormalizedIndex = modelNormIdx;
    this.modelThinkingCapabilityIndex = modelThinkingIdx;
    this.modelThinkingCapabilityNormalizedIndex = modelThinkingNormIdx;
    this.modelVideoCapabilityIndex = modelVideoIdx;
    this.modelVideoCapabilityNormalizedIndex = modelVideoNormIdx;
    this.modelContextWindowIndex = contextWindowIdx;
    this.modelContextWindowNormalizedIndex = contextWindowNormIdx;
    this.modelMaxTokensIndex = maxTokensIdx;
    this.modelMaxTokensNormalizedIndex = maxTokensNormIdx;
  }

  /** All provider IDs in definition order. */
  get providerIds(): readonly string[] {
    return this.defs.map(d => d.id);
  }

  /** Get full definition for a provider. Returns undefined for unknown IDs. */
  get(id: string): ProviderDef | undefined {
    return this.idIndex.get(id);
  }

  /** Whether a provider supports codingPlan. */
  supportsCodingPlan(id: string): boolean {
    return this.idIndex.get(id)?.codingPlanSupported ?? false;
  }

  /** Built-in `pi-ai` catalog provider ID backing this provider, if any. */
  getCatalogProvider(id: string): string | undefined {
    return this.idIndex.get(id)?.catalogProvider;
  }

  /** Whether this provider delegates per-model protocol and endpoint routing to its `pi-ai` catalog. */
  isCatalogRouted(id: string): boolean {
    return this.idIndex.get(id)?.catalogRouted === true;
  }

  /**
   * Keyless model listing for `id`, or undefined when it has none or `baseUrl`
   * points at another origin (e.g. a relay that may need the key).
   */
  getPublicModelListUrl(id: string, baseUrl: string): string | undefined {
    const listUrl = this.idIndex.get(id)?.publicModelListUrl;
    if (!listUrl) return undefined;
    try {
      return new URL(baseUrl.trim()).origin === new URL(listUrl).origin ? listUrl : undefined;
    } catch {
      return undefined;
    }
  }

  /** Fixed request headers for a provider; empty for every provider that declares none. */
  getDefaultHeaders(id: string): Readonly<Record<string, string>> {
    return this.idIndex.get(id)?.defaultHeaders ?? {};
  }

  /** Providers filtered by region, preserving definition order. */
  byRegion(region: 'china' | 'global'): readonly ProviderDef[] {
    return this.defs.filter(d => d.region === region);
  }

  getCodingPlanUrl(id: string, format: 'openai' | 'anthropic'): string | undefined {
    const def = this.idIndex.get(id);
    if (!def?.codingPlanSupported || !def.codingPlanUrls) return undefined;
    return def.codingPlanUrls[format];
  }

  getSwitchableBaseUrl(id: string, format: 'openai' | 'anthropic'): string | undefined {
    return this.idIndex.get(id)?.switchableBaseUrls?.[format];
  }

  getOpenClawProviderId(providerName: string): string {
    return this.idIndex.get(providerName)?.openClawProviderId ?? providerName ?? OpenClawProviderId.Lobster;
  }

  getOpenClawProviderIdForConfig(
    providerName: string,
    providerConfig: { authType?: ProviderAuthType },
  ): string {
    if (providerName === ProviderName.Minimax && providerConfig.authType === ProviderAuthType.OAuth) {
      return OpenClawProviderId.MinimaxPortal;
    }
    return this.getOpenClawProviderId(providerName);
  }

  getProviderModelSupportsImage(providerName: string, modelId: string): boolean | undefined {
    const def = this.idIndex.get(providerName);
    if (!def) return undefined;
    const model = getKnownProviderModels(def).find(candidate => candidate.id === modelId);
    return model?.supportsImage;
  }

  getKnownModelSupportsImage(modelId: string): boolean | undefined {
    return this.modelCapabilityIndex.get(modelId)
      ?? this.modelCapabilityNormalizedIndex.get(normalizeRegistryModelLookupKey(modelId));
  }

  getProviderModelSupportsVideo(providerName: string, modelId: string): boolean | undefined {
    const def = this.idIndex.get(providerName);
    if (!def) return undefined;
    const model = getKnownProviderModels(def).find(candidate => candidate.id === modelId);
    return model?.supportsVideo;
  }

  getKnownModelSupportsVideo(modelId: string): boolean | undefined {
    return this.modelVideoCapabilityIndex.get(modelId)
      ?? this.modelVideoCapabilityNormalizedIndex.get(normalizeRegistryModelLookupKey(modelId));
  }

  getProviderModelSupportsThinking(providerName: string, modelId: string): boolean | undefined {
    const def = this.idIndex.get(providerName);
    if (!def) return undefined;
    const model = getKnownProviderModels(def).find(candidate => candidate.id === modelId);
    return model?.supportsThinking;
  }

  getKnownModelSupportsThinking(modelId: string): boolean | undefined {
    return this.modelThinkingCapabilityIndex.get(modelId)
      ?? this.modelThinkingCapabilityNormalizedIndex.get(normalizeRegistryModelLookupKey(modelId));
  }

  getProviderModelContextWindow(providerName: string, modelId: string): number | undefined {
    const def = this.idIndex.get(providerName);
    if (!def) return undefined;
    const model = getKnownProviderModels(def).find(candidate => candidate.id === modelId);
    return model?.contextWindow;
  }

  getKnownModelContextWindow(modelId: string): number | undefined {
    return this.modelContextWindowIndex.get(modelId)
      ?? this.modelContextWindowNormalizedIndex.get(normalizeRegistryModelLookupKey(modelId));
  }

  getProviderModelMaxTokens(providerName: string, modelId: string): number | undefined {
    const def = this.idIndex.get(providerName);
    if (!def) return undefined;
    const model = getKnownProviderModels(def).find(candidate => candidate.id === modelId);
    return model?.maxTokens;
  }

  getKnownModelMaxTokens(modelId: string): number | undefined {
    return this.modelMaxTokensIndex.get(modelId)
      ?? this.modelMaxTokensNormalizedIndex.get(normalizeRegistryModelLookupKey(modelId));
  }

  /**
   * A user override wins outright. Otherwise the provider preset beats the
   * configured value, which may be a stale snapshot of an older preset.
   */
  resolveModelSupportsImage(
    providerName: string,
    modelId: string,
    configuredSupportsImage?: boolean,
    overrideSupportsImage?: boolean,
  ): boolean {
    if (typeof overrideSupportsImage === 'boolean') {
      return overrideSupportsImage;
    }
    const providerModelSupportsImage = this.getProviderModelSupportsImage(providerName, modelId);
    if (providerModelSupportsImage !== undefined) {
      return providerModelSupportsImage;
    }
    if (configuredSupportsImage === true) {
      return true;
    }
    const knownModelSupportsImage = this.getKnownModelSupportsImage(modelId);
    if (knownModelSupportsImage === true) {
      return true;
    }
    return configuredSupportsImage ?? false;
  }

  resolveModelSupportsThinking(
    providerName: string,
    modelId: string,
    configuredSupportsThinking?: boolean,
    overrideSupportsThinking?: boolean,
  ): boolean {
    if (typeof overrideSupportsThinking === 'boolean') {
      return overrideSupportsThinking;
    }
    const providerModelSupportsThinking = this.getProviderModelSupportsThinking(providerName, modelId);
    if (providerModelSupportsThinking !== undefined) {
      return providerModelSupportsThinking;
    }
    if (configuredSupportsThinking === true) {
      return true;
    }
    const knownModelSupportsThinking = this.getKnownModelSupportsThinking(modelId);
    if (knownModelSupportsThinking === true) {
      return true;
    }
    return configuredSupportsThinking ?? false;
  }

  resolveModelSupportsVideo(
    providerName: string,
    modelId: string,
    configuredSupportsVideo?: boolean,
  ): boolean {
    const providerModelSupportsVideo = this.getProviderModelSupportsVideo(providerName, modelId);
    if (providerModelSupportsVideo !== undefined) {
      return providerModelSupportsVideo;
    }
    if (configuredSupportsVideo === true) {
      return true;
    }
    const knownModelSupportsVideo = this.getKnownModelSupportsVideo(modelId);
    if (knownModelSupportsVideo === true) {
      return true;
    }
    return configuredSupportsVideo ?? false;
  }

  resolveModelContextWindow(
    providerName: string,
    modelId: string,
    configuredContextWindow?: number,
  ): number | undefined {
    if (isValidContextWindow(configuredContextWindow)) {
      return configuredContextWindow;
    }
    return this.getProviderModelContextWindow(providerName, modelId)
      ?? this.getKnownModelContextWindow(modelId);
  }

  resolveModelMaxTokens(
    providerName: string,
    modelId: string,
    configuredMaxTokens?: number,
  ): number | undefined {
    if (isValidContextWindow(configuredMaxTokens)) {
      return configuredMaxTokens;
    }
    return this.getProviderModelMaxTokens(providerName, modelId)
      ?? this.getKnownModelMaxTokens(modelId);
  }

  /** Provider IDs filtered by region. */
  idsByRegion(region: 'china' | 'global'): readonly string[] {
    return this.defs.filter(d => d.region === region).map(d => d.id);
  }

  private enPriorityIds(): readonly string[] {
    return this.defs
      .filter(d => d.enPriority > 0)
      .sort((a, b) => a.enPriority - b.enPriority)
      .map(d => d.id);
  }

  private orderLocalProvidersLast(ids: readonly string[]): readonly string[] {
    const unique = [...new Set(ids)];

    // Move local providers (ollama, lm-studio) to the end
    const ollamaIdx = unique.indexOf(ProviderName.Ollama);
    if (ollamaIdx !== -1) {
      unique.splice(ollamaIdx, 1);
    }
    const lmStudioIdx = unique.indexOf(ProviderName.LmStudio);
    if (lmStudioIdx !== -1) {
      unique.splice(lmStudioIdx, 1);
    }
    unique.push(ProviderName.Ollama);
    unique.push(ProviderName.LmStudio);
    return unique;
  }

  /**
   * Provider IDs for Chinese locale display:
   * CHINA providers first, then GLOBAL providers (priority global providers in
   * enPriority order first, followed by remaining global providers).
   * Local providers (ollama, lm-studio) are always pushed to the end.
   */
  idsForZhLocale(): readonly string[] {
    const china = this.idsByRegion('china');
    const priority = this.enPriorityIds();
    const global = this.idsByRegion('global');
    return this.orderLocalProvidersLast([...china, ...priority, ...global]);
  }

  /**
   * Provider IDs for English locale display:
   * EN_PRIORITY providers first (sorted by enPriority), then CHINA, then remaining GLOBAL.
   * Local providers (ollama, lm-studio) are always pushed to the end.
   */
  idsForEnLocale(): readonly string[] {
    const priority = this.enPriorityIds();
    const china = this.idsByRegion('china');
    const global = this.idsByRegion('global');
    return this.orderLocalProvidersLast([...priority, ...china, ...global]);
  }
}

export const ProviderRegistry = new ProviderRegistryImpl(PROVIDER_DEFINITIONS);
