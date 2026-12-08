// Experimental System One decision models (e.g. Jev and Clef) return typed
// answers with probabilities instead of text, so they reach the agent as a
// tool rather than as a chat model. Shared by main, preload, and renderer.

export const DecisionModelProvider = {
  TypeSafe: 'typesafe',
  OpenRouter: 'openrouter',
  // Any endpoint that speaks the System One wire format, e.g. Radeon Cloud's
  // /radeon/api/v1/systemone or a relay's /typesafe/v1/systemone route.
  Compatible: 'compatible',
} as const;
export type DecisionModelProvider = typeof DecisionModelProvider[keyof typeof DecisionModelProvider];

export const DecisionModelIpcChannel = {
  GetConfig: 'decisionModel:getConfig',
  SaveConfig: 'decisionModel:saveConfig',
  TestConnection: 'decisionModel:testConnection',
  DiscoverModels: 'decisionModel:discoverModels',
} as const;
export type DecisionModelIpcChannel = typeof DecisionModelIpcChannel[keyof typeof DecisionModelIpcChannel];

// Travels to the renderer so failures can be localized.
export const DecisionModelErrorCode = {
  MissingApiKey: 'missing_api_key',
  MissingModel: 'missing_model',
  InvalidEndpoint: 'invalid_endpoint',
  InvalidInput: 'invalid_input',
  Unauthorized: 'unauthorized',
  InsufficientCredits: 'insufficient_credits',
  RateLimited: 'rate_limited',
  Timeout: 'timeout',
  Cancelled: 'cancelled',
  Network: 'network',
  UpstreamError: 'upstream_error',
  InvalidResponse: 'invalid_response',
} as const;
export type DecisionModelErrorCode = typeof DecisionModelErrorCode[keyof typeof DecisionModelErrorCode];

// kv store key holding the experimental decision model settings.
export const DECISION_MODEL_CONFIG_STORE_KEY = 'decision_model_config';

// Local OpenClaw extension (openclaw-extensions/lobster-decision) that
// registers the decision_evaluate tool.
export const DECISION_MODEL_PLUGIN_ID = 'lobster-decision';

// Tool name exposed to the agent runtime when the decision model is active.
export const DECISION_EVALUATE_TOOL_NAME = 'decision_evaluate';

/** One saved key per provider, so switching providers keeps the others. */
export type DecisionModelApiKeys = Partial<Record<DecisionModelProvider, string>>;

/** One selected model per provider. Missing entries fall back to DEFAULT_DECISION_MODEL_IDS. */
export type DecisionModelIds = Partial<Record<DecisionModelProvider, string>>;

export const JEV_LATEST_MODEL = 'jev-latest';
export const OPENROUTER_JEV_MODEL = 'typesafe/jev-1.13';

export const DEFAULT_DECISION_MODEL_IDS: Readonly<Record<DecisionModelProvider, string>> = {
  [DecisionModelProvider.TypeSafe]: JEV_LATEST_MODEL,
  [DecisionModelProvider.OpenRouter]: OPENROUTER_JEV_MODEL,
  // New custom compatible setups require an explicit model ID (e.g. Clef);
  // pre-upgrade records are migrated in normalizeDecisionModelConfig.
  [DecisionModelProvider.Compatible]: '',
};

/** Settings as the settings card shows them, keys included like provider keys. */
export interface DecisionModelConfigView {
  enabled: boolean;
  provider: DecisionModelProvider;
  endpoint: string;
  /** Model ID of the selected provider, passed through to the decision endpoint. */
  model: string;
  modelIds: DecisionModelIds;
  /** Key of the selected provider. */
  apiKey: string;
  apiKeys: DecisionModelApiKeys;
  /** Enabled and fully configured, so the agent has the tool. */
  active: boolean;
}

export interface DecisionModelConfigUpdate {
  enabled?: boolean;
  provider?: DecisionModelProvider;
  endpoint?: string;
  /** Model of the provider the update leaves selected. An empty string needs setup. */
  model?: string;
  /** Omitted entries keep each provider's saved model. */
  modelIds?: DecisionModelIds;
  /** Key of the provider the update leaves selected. Omitted keeps the saved key; an empty string clears it. */
  apiKey?: string;
  /** Per provider: omitted keeps the saved key; an empty string clears it. */
  apiKeys?: DecisionModelApiKeys;
}

export interface DecisionModelTestResult {
  ok: boolean;
  model?: string;
  elapsedMs?: number;
  errorCode?: DecisionModelErrorCode;
  error?: string;
  /** Concise, redacted upstream error reason suitable for inline display. */
  detail?: string;
}
