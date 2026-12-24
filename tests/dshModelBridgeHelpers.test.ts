import { createHash } from 'crypto';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { describe, expect, test, vi } from 'vitest';

const HELPERS_URL = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs'),
).href;

type ModelBridgeHelpers = {
  prepareLobsterRouteHeaders: (profile: unknown, request: unknown, headers: Headers) => boolean;
  canonicalizeProviderId: (rawId: unknown) => string;
  normalizeProtocol: (rawApi: unknown) => string;
  normalizeProviderBaseUrl: (
    rawBaseUrl: unknown,
    modelApi?: string,
    providerApi?: string,
    hasExplicitModelBaseUrl?: boolean,
  ) => string;
  isNativeOpenAIEndpoint: (baseUrl: unknown) => boolean;
  resolveCatalogModelCompat: (
    modelApi: string,
    catalogModel?: unknown,
  ) => Record<string, unknown> | undefined;
  resolveModelCompat: (
    modelApi: string,
    modelBaseUrl: string,
    providerCompat?: unknown,
    modelCompat?: unknown,
    providerApi?: string,
    catalogCompat?: unknown,
    route?: { provider: string; model: string },
    preserveCatalogCompat?: boolean,
    hasExplicitThinkingLevelMap?: boolean,
  ) => Record<string, unknown>;
  extractCatalogModelExtras: (
    catalogModel: unknown,
    route?: { provider: string; model: string },
  ) => { headers?: Record<string, string>; inputLimits?: Record<string, unknown> };
  formatCatalogModelSummary: (rawModel: unknown) => Record<string, unknown> | null;
  buildBuiltinCatalogIndex: (
    providerIds: readonly string[],
    getBuiltinModels: (provider: string) => unknown[],
  ) => unknown;
  lookupCatalogModelMetadata: (
    catalogIndex: unknown,
    query: { modelId: string; provider?: string; baseUrl?: string },
  ) => Record<string, unknown> | null;
  resolveCatalogModelMetadataBatch: (
    catalogIndex: unknown,
    payload: { modelIds?: unknown; provider?: unknown; baseUrl?: unknown },
  ) => { models: Record<string, Record<string, unknown>> };
  isProbeSuccessChunk: (chunk: unknown) => boolean;
  formatProviderProbeError: (error: unknown, apiKey?: string) => { status?: number; message: string };
  resolveCatalogProviderCandidates: (
    providerId: string,
    catalogProviderHint?: unknown,
  ) => string[];
  isCatalogThinkingMapCompatible: (modelApi: string, catalogApi: unknown) => boolean;
  lookupBuiltinCatalogModel: (
    getBuiltinModel: ((provider: string, modelId: string) => unknown) | undefined,
    providerCandidates: readonly string[],
    modelId: string,
    modelApi: string | undefined,
  ) => Record<string, unknown> | undefined;
  hasExplicitModelThinkingLevels: (
    rawModel: Record<string, unknown>,
    reasoning: boolean,
  ) => boolean;
  hasVerifiedModelThinkingLevels: (
    rawModel: Record<string, unknown>,
    reasoning: boolean,
    catalogModel?: Record<string, unknown>,
  ) => boolean;
  sanitizeExposedModelInfo: <T>(modelInfo: T, hasVerifiedThinkingLevels: boolean) => T;
  resolveModelThinkingLevelMap: (
    rawModel: Record<string, unknown>,
    reasoning: boolean,
    catalogModel?: Record<string, unknown>,
  ) => Record<string, string | null> | undefined;
  omitSyntheticDisabledThinking: (payload: Record<string, unknown>, modelApi: unknown) => void;
  normalizeDeepSeekDisabledThinkingPayload: (
    payload: Record<string, unknown>,
    model?: Record<string, unknown>,
  ) => boolean;
  resolveDefaultRequestMaxTokens: (
    rawDefaultMaxTokens: unknown,
    rawMaxTokens: unknown,
    contextWindow: number,
  ) => number | undefined;
  fitRequestMaxTokens: (
    preflight: { contextWindow: number; estimatedInputTokens: number; reservedOutputTokens: number },
    defaultMaxTokens: number,
    requestedMaxTokens?: number,
  ) => number;
  resolveEffectiveContextWindow: (
    model: { contextWindow: number; contextWindows?: Array<{ id: string; contextWindow: number }> },
    selectionId?: unknown,
    overrideTokens?: unknown,
  ) => number;
  selectProtocolImpl: (
    protocols: Record<string, () => unknown>,
    implCache: Map<string, unknown>,
    modelApi: unknown,
    defaultApi: string,
  ) => unknown;
  applyModelPayloadTransforms: (
    params: unknown,
    model?: { compat?: Record<string, unknown> },
    customParams?: Record<string, unknown>,
  ) => Record<string, unknown>;
  applyKimiK3PayloadContract: (payload: Record<string, unknown>) => void;
  resolveRequestOptionsThinkingLevel: (
    thinkingConfig: unknown,
    rawReasoningEffort: unknown,
    fallbackReasoning: unknown,
  ) => string | undefined;
  invokeModelApiStream: (params: Record<string, unknown>) => unknown;
  dispatchProviderStream: (params: Record<string, unknown>) => unknown;
  resolveRequestTurnTraceId: (
    request?: { purpose?: unknown },
    bound?: { traceId?: unknown },
  ) => string | undefined;
  applyLobsterRequestHeaders: (params: {
    request?: { purpose?: unknown };
    headers: Headers;
    instanceId?: unknown;
    bound?: { coworkSessionId?: unknown; traceId?: unknown };
    buildTraceParent: (traceId: string) => string;
  }) => void;
};

let cached: ModelBridgeHelpers | null = null;
async function loadHelpers(): Promise<ModelBridgeHelpers> {
  if (!cached) {
    cached = (await import(HELPERS_URL)) as ModelBridgeHelpers;
  }
  return cached;
}

describe('model-bridge-helpers', () => {
  test('identifies native OpenAI endpoints by exact hostname only', async () => {
    const { isNativeOpenAIEndpoint } = await loadHelpers();

    expect(isNativeOpenAIEndpoint('https://api.openai.com/v1')).toBe(true);
    expect(isNativeOpenAIEndpoint('https://API.OPENAI.COM/v1/')).toBe(true);
    expect(isNativeOpenAIEndpoint('http://127.0.0.1:49277/v1/lobsterai-server')).toBe(false);
    expect(isNativeOpenAIEndpoint('https://dashscope.aliyuncs.com/compatible-mode/v1')).toBe(false);
    expect(isNativeOpenAIEndpoint('https://api.openai.com.evil.com/v1')).toBe(false);
    expect(isNativeOpenAIEndpoint('')).toBe(false);
    expect(isNativeOpenAIEndpoint('not-a-url')).toBe(false);
  });

  test('defaults supportsDeveloperRole and supportsStore to false on non-native openai-completions endpoints', async () => {
    const { resolveModelCompat } = await loadHelpers();

    expect(
      resolveModelCompat(
        'openai-completions',
        'http://127.0.0.1:49277/v1/lobsterai-server',
        undefined,
        undefined,
      ),
    ).toEqual({
      supportsDeveloperRole: false,
      supportsStore: false,
    });

    expect(
      resolveModelCompat(
        'openai-completions',
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
        { requiresReasoningContentOnAssistantMessages: true },
        undefined,
      ),
    ).toEqual({
      requiresReasoningContentOnAssistantMessages: true,
      supportsDeveloperRole: false,
      supportsStore: false,
    });
  });

  test('leaves native OpenAI, explicit overrides, and non-completions protocols untouched and avoids leaking OpenAI providerCompat into Anthropic models', async () => {
    const { resolveModelCompat } = await loadHelpers();

    expect(
      resolveModelCompat('openai-completions', 'https://api.openai.com/v1', undefined, undefined),
    ).toEqual({});

    expect(
      resolveModelCompat(
        'openai-completions',
        'https://proxy.example.com/v1',
        { supportsDeveloperRole: false },
        { supportsDeveloperRole: true, supportsStore: true },
      ),
    ).toEqual({
      supportsDeveloperRole: true,
      supportsStore: true,
    });

    expect(
      resolveModelCompat(
        'anthropic-messages',
        'https://dashscope.aliyuncs.com/apps/anthropic',
        { supportsDeveloperRole: false, supportsStore: false },
        undefined,
        'openai-completions',
      ),
    ).toEqual({});

    expect(
      resolveModelCompat(
        'openai-responses',
        'https://proxy.example.com/v1',
        undefined,
        undefined,
      ),
    ).toEqual({});
  });

  test('does not inherit OpenAI provider compat onto Anthropic models inside a mixed provider', async () => {
    const { resolveModelCompat } = await loadHelpers();

    expect(
      resolveModelCompat(
        'anthropic-messages',
        'http://127.0.0.1:49277/v1/lobsterai-server',
        { supportsDeveloperRole: false, supportsStore: false },
        undefined,
        'openai-completions',
      ),
    ).toEqual({});

    expect(
      resolveModelCompat(
        'openai-completions',
        'http://127.0.0.1:49277/v1/lobsterai-server',
        { supportsDeveloperRole: false, supportsStore: false },
        { maxTokensField: 'max_tokens', supportsUsageInStreaming: false },
        'openai-completions',
      ),
    ).toEqual({
      supportsDeveloperRole: false,
      supportsStore: false,
      maxTokensField: 'max_tokens',
      supportsUsageInStreaming: false,
    });
  });

  test('inherits same-protocol pi-ai catalog compat as lowest-priority base without cross-protocol leakage', async () => {
    const { resolveCatalogModelCompat, resolveModelCompat } = await loadHelpers();

    const deepseekCatalog = {
      api: 'openai-completions',
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        maxTokensField: 'max_tokens',
        requiresReasoningContentOnAssistantMessages: true,
        thinkingFormat: 'deepseek',
        supportsStrictMode: true,
      },
    };
    const openaiResponsesCatalog = {
      api: 'openai-responses',
      compat: { supportsStore: true },
    };

    expect(resolveCatalogModelCompat('openai-completions', deepseekCatalog)).toEqual(deepseekCatalog.compat);
    expect(resolveCatalogModelCompat('anthropic-messages', deepseekCatalog)).toBeUndefined();
    expect(resolveCatalogModelCompat('openai-completions', openaiResponsesCatalog)).toBeUndefined();

    // Catalog compat supplies provider-native thinkingFormat and reasoning_content replay,
    // while explicit provider/model compat overrides win cleanly.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://api.deepseek.com/v1',
        undefined,
        { supportsUsageInStreaming: false, supportsStrictMode: false },
        'openai-completions',
        resolveCatalogModelCompat('openai-completions', deepseekCatalog),
      ),
    ).toEqual({
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'deepseek',
      supportsStrictMode: false,
      supportsUsageInStreaming: false,
    });
  });

  test('strips /chat/completions and /responses suffixes and normalizes inherited Anthropic /v1 URLs', async () => {
    const { normalizeProviderBaseUrl } = await loadHelpers();

    expect(
      normalizeProviderBaseUrl('https://openapi.youdao.com/llmgateway/api/v1/chat/completions/', 'openai-completions'),
    ).toBe('https://openapi.youdao.com/llmgateway/api/v1');
    expect(
      normalizeProviderBaseUrl('https://api.xiaomimimo.com/v1/chat/completions', 'openai-completions'),
    ).toBe('https://api.xiaomimimo.com/v1');
    expect(
      normalizeProviderBaseUrl('https://gateway.example.com/v1/responses/', 'openai-responses'),
    ).toBe('https://gateway.example.com/v1');
    expect(
      normalizeProviderBaseUrl('http://127.0.0.1:8080/v1', 'anthropic-messages', 'openai-completions', false),
    ).toBe('http://127.0.0.1:8080');
    expect(
      normalizeProviderBaseUrl('https://custom.example.com/v1', 'anthropic-messages', 'openai-completions', true),
    ).toBe('https://custom.example.com/v1');
  });

  test('canonicalizes all 5 legacy OpenClaw provider IDs', async () => {
    const { canonicalizeProviderId } = await loadHelpers();

    expect(canonicalizeProviderId('zai')).toBe('zhipu');
    expect(canonicalizeProviderId('google')).toBe('gemini');
    expect(canonicalizeProviderId('lobsterai-copilot')).toBe('github-copilot');
    expect(canonicalizeProviderId('minimax-portal')).toBe('minimax');
    expect(canonicalizeProviderId('openai-codex')).toBe('openai');
    expect(canonicalizeProviderId('lobsterai-server')).toBe('lobsterai-server');
  });

  test('selects and caches protocol implementations per model api', async () => {
    const { selectProtocolImpl } = await loadHelpers();

    const openaiImpl = { kind: 'openai' };
    const anthropicImpl = { kind: 'anthropic' };
    const openaiFactory = vi.fn(() => openaiImpl);
    const anthropicFactory = vi.fn(() => anthropicImpl);
    const cache = new Map<string, unknown>();
    const protocols = {
      'openai-completions': openaiFactory,
      'anthropic-messages': anthropicFactory,
    };

    expect(selectProtocolImpl(protocols, cache, undefined, 'openai-completions')).toBe(openaiImpl);
    expect(selectProtocolImpl(protocols, cache, 'anthropic', 'openai-completions')).toBe(anthropicImpl);
    expect(selectProtocolImpl(protocols, cache, 'anthropic-messages', 'openai-completions')).toBe(anthropicImpl);
    expect(openaiFactory).toHaveBeenCalledTimes(1);
    expect(anthropicFactory).toHaveBeenCalledTimes(1);
  });

  test('preserves explicit thinkingLevelMap nulls, inherits catalog maps, disables off in fallback, and derives maps from thinkingConfig', async () => {
    const {
      hasVerifiedModelThinkingLevels,
      resolveModelThinkingLevelMap,
      sanitizeExposedModelInfo,
    } = await loadHelpers();

    expect(resolveModelThinkingLevelMap({ thinkingLevelMap: { high: 'max' } }, false)).toBeUndefined();
    expect(resolveModelThinkingLevelMap({}, true)).toEqual({
      off: null,
      minimal: 'minimal',
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: 'xhigh',
      max: 'max',
    });

    // Unknown hand-declared model with only `supportsThinking` is unverified so
    // DSH modelInfo hides guessed `reasoning.efforts` from auxiliary callers.
    expect(hasVerifiedModelThinkingLevels({}, true)).toBe(false);
    expect(
      sanitizeExposedModelInfo(
        { id: 'gpt-6.2-astra', provider: 'openai', reasoning: { efforts: [{ id: 'minimal', name: 'Minimal' }] } },
        false,
      ),
    ).toEqual({ id: 'gpt-6.2-astra', provider: 'openai' });

    // Built-in pi-ai catalog model (e.g. gpt-6-astra) supplies authoritative thinkingLevelMap.
    const catalogGpt6Astra = {
      id: 'gpt-6-astra',
      api: 'openai-codex-responses',
      reasoning: true,
      thinkingLevelMap: {
        off: null,
        minimal: 'low',
        low: 'low',
        medium: 'medium',
        high: 'high',
        xhigh: 'xhigh',
        max: 'max',
      },
    };
    expect(resolveModelThinkingLevelMap({}, true, catalogGpt6Astra)).toEqual(
      catalogGpt6Astra.thinkingLevelMap,
    );
    expect(hasVerifiedModelThinkingLevels({}, true, catalogGpt6Astra)).toBe(true);
    expect(
      sanitizeExposedModelInfo(
        { id: 'gpt-6-astra', provider: 'openai', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } },
        true,
      ),
    ).toEqual({
      id: 'gpt-6-astra',
      provider: 'openai',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }] },
    });

    expect(
      resolveModelThinkingLevelMap(
        {
          thinkingLevelMap: {
            off: null,
            minimal: 'max',
            low: 'max',
            medium: 'max',
            high: 'max',
            xhigh: 'max',
            max: 'max',
            ignoredKey: 'nope',
          },
        },
        true,
        catalogGpt6Astra,
      ),
    ).toEqual({
      off: null,
      minimal: 'max',
      low: 'max',
      medium: 'max',
      high: 'max',
      xhigh: 'max',
      max: 'max',
    });

    expect(
      resolveModelThinkingLevelMap(
        {
          thinkingConfig: {
            options: [
              { level: 'off', openclawLevel: 'off' },
              { level: 'high', openclawLevel: 'high' },
              { level: 'max', openclawLevel: 'xhigh' },
            ],
            defaultLevel: 'high',
          },
        },
        true,
      ),
    ).toEqual({
      minimal: null,
      low: null,
      medium: null,
      high: 'high',
      xhigh: null,
      max: 'max',
    });

    expect(resolveModelThinkingLevelMap({}, false)).toBeUndefined();
    expect(hasVerifiedModelThinkingLevels({}, false, catalogGpt6Astra)).toBe(false);
  });

  test('resolves pi-ai built-in catalog candidates and matches compatible protocols only', async () => {
    const { lookupBuiltinCatalogModel, resolveCatalogProviderCandidates } = await loadHelpers();

    expect(resolveCatalogProviderCandidates('openai', 'openai-codex')).toEqual(['openai-codex', 'openai']);
    expect(resolveCatalogProviderCandidates('openai')).toEqual(['openai']);
    expect(resolveCatalogProviderCandidates('gemini')).toEqual(['google']);
    expect(resolveCatalogProviderCandidates('zhipu')).toEqual(['zai', 'zai-coding-cn']);
    expect(resolveCatalogProviderCandidates('lobsterai-server')).toEqual([]);
    expect(resolveCatalogProviderCandidates('custom_0')).toEqual([]);

    const catalog: Record<string, Record<string, Record<string, unknown>>> = {
      'openai-codex': {
        'gpt-6-astra': {
          id: 'gpt-6-astra',
          type: 'chat',
          api: 'openai-codex-responses',
          reasoning: true,
          thinkingLevelMap: { off: null, minimal: 'low', low: 'low' },
        },
      },
      openai: {
        'gpt-6-astra': {
          id: 'gpt-6-astra',
          type: 'chat',
          api: 'openai-responses',
          reasoning: true,
          thinkingLevelMap: { off: null, minimal: null, low: 'low' },
        },
        'gpt-5.4': {
          id: 'gpt-5.4',
          type: 'chat',
          api: 'openai-responses',
          reasoning: true,
          thinkingLevelMap: { off: 'none', low: 'low' },
        },
      },
      anthropic: {
        'claude-opus-4-7': {
          id: 'claude-opus-4-7',
          type: 'chat',
          api: 'anthropic-messages',
          reasoning: true,
          thinkingLevelMap: { off: null, high: 'high' },
        },
      },
    };
    const getBuiltinModel = (provider: string, modelId: string) => catalog[provider]?.[modelId];

    // Codex OAuth prefers `openai-codex` over `openai` and falls back to `openai`.
    expect(
      lookupBuiltinCatalogModel(getBuiltinModel, ['openai-codex', 'openai'], 'gpt-6-astra', 'openai-responses'),
    ).toEqual(catalog['openai-codex']['gpt-6-astra']);
    expect(
      lookupBuiltinCatalogModel(getBuiltinModel, ['openai-codex', 'openai'], 'gpt-5.4', 'openai-responses'),
    ).toEqual(catalog.openai['gpt-5.4']);
    // Unknown newer model returns undefined rather than guessing.
    expect(
      lookupBuiltinCatalogModel(getBuiltinModel, ['openai-codex', 'openai'], 'gpt-6.2-astra', 'openai-responses'),
    ).toBeUndefined();
    // Incompatible wire protocol (Anthropic model routed via OpenAI completions) is skipped.
    expect(
      lookupBuiltinCatalogModel(getBuiltinModel, ['anthropic'], 'claude-opus-4-7', 'openai-completions'),
    ).toBeUndefined();
    expect(
      lookupBuiltinCatalogModel(getBuiltinModel, ['anthropic'], 'claude-opus-4-7', 'anthropic-messages'),
    ).toEqual(catalog.anthropic['claude-opus-4-7']);
  });

  test('caps huge catalog maxTokens to safe per-request defaults while honoring explicit caps', async () => {
    const { resolveDefaultRequestMaxTokens } = await loadHelpers();

    expect(resolveDefaultRequestMaxTokens(undefined, 1_048_576, 1_048_576)).toBe(131_072);
    expect(resolveDefaultRequestMaxTokens(131_072, 1_048_576, 1_048_576)).toBe(131_072);
    expect(resolveDefaultRequestMaxTokens(undefined, 32_768, 1_000_000)).toBe(32_768);
    expect(resolveDefaultRequestMaxTokens(undefined, 64_000, 64_000)).toBe(32_000);
    expect(resolveDefaultRequestMaxTokens(undefined, 8_192, 8_192)).toBe(4_096);
    expect(resolveDefaultRequestMaxTokens(undefined, undefined, 1_000_000)).toBeUndefined();
  });

  test('fits a native output budget to admitted input without increasing smaller requests', async () => {
    const { fitRequestMaxTokens, resolveDefaultRequestMaxTokens } = await loadHelpers();
    expect(resolveDefaultRequestMaxTokens(256_000, 256_000, 400_000)).toBe(256_000);
    const fit = (estimatedInputTokens: number, requested?: number) => fitRequestMaxTokens(
      { contextWindow: 400_000, estimatedInputTokens, reservedOutputTokens: 8_192 }, 256_000, requested,
    );
    expect(fit(10_000)).toBe(256_000);
    expect(fit(10_000, 390_000)).toBe(256_000);
    expect(fit(300_000)).toBe(91_808);
    expect(fit(300_000, 4_096)).toBe(4_096);
    expect(fit(391_808)).toBe(8_192);
  });

  test('dispatches mixed-protocol models under one provider by model.api', async () => {
    const { dispatchProviderStream } = await loadHelpers();

    const openaiStreamSimple = vi.fn(() => 'openai-stream');
    const anthropicStreamSimple = vi.fn(() => 'anthropic-stream');
    const protocols = {
      'openai-completions': vi.fn(() => ({ stream: vi.fn(), streamSimple: openaiStreamSimple })),
      'anthropic-messages': vi.fn(() => ({ stream: vi.fn(), streamSimple: anthropicStreamSimple })),
    };
    const apiImplCache = new Map();

    const spec = { provider: 'lobsterai-server', api: 'openai-completions' };
    const r1 = dispatchProviderStream({
      method: 'streamSimple',
      spec,
      protocols,
      apiImplCache,
      model: { id: 'glm-5.3-flash-YoudaoInner', provider: 'lobsterai-server', api: 'openai-completions' },
      context: {},
      options: {},
    });
    const r2 = dispatchProviderStream({
      method: 'streamSimple',
      spec,
      protocols,
      apiImplCache,
      model: { id: 'claude-sonnet-5-5-hc-YoudaoInner', provider: 'lobsterai-server', api: 'anthropic-messages' },
      context: {},
      options: {},
    });

    expect(r1).toBe('openai-stream');
    expect(r2).toBe('anthropic-stream');
    expect(openaiStreamSimple).toHaveBeenCalledTimes(1);
    expect(anthropicStreamSimple).toHaveBeenCalledTimes(1);
    expect(protocols['openai-completions']).toHaveBeenCalledTimes(1);
    expect(protocols['anthropic-messages']).toHaveBeenCalledTimes(1);
  });

  test('injects lobsterai_options v1 preserving explicit off, max, and default fallback', async () => {
    const { invokeModelApiStream } = await loadHelpers();

    const thinkingConfig = {
      options: [
        { level: 'off', openclawLevel: 'off' },
        { level: 'high', openclawLevel: 'high' },
        { level: 'max', openclawLevel: 'xhigh' },
      ],
      defaultLevel: 'high',
    };

    const runWithEffort = async (rawEffort: string | undefined, piReasoning?: string) => {
      let capturedOptions: Record<string, unknown> | undefined;
      const apiImpl = {
        stream: vi.fn(),
        streamSimple: vi.fn((_m: unknown, _c: unknown, opts: Record<string, unknown>) => {
          capturedOptions = opts;
          return 'ok';
        }),
      };

      invokeModelApiStream({
        method: 'streamSimple',
        apiImpl,
        model: { id: 'glm-5.3-flash-YoudaoInner', provider: 'lobsterai-server', api: 'openai-completions' },
        context: {},
        options: piReasoning ? { reasoning: piReasoning } : {},
        modelMeta: { thinkingConfig, requestOptionsVersion: 1 },
        requestContext: rawEffort !== undefined ? { reasoningEffort: rawEffort } : {},
      });

      const payload: Record<string, unknown> = { model: 'glm-5.3-flash-YoudaoInner', messages: [] };
      const onPayload = capturedOptions?.onPayload as (p: Record<string, unknown>, m: unknown) => unknown;
      await onPayload(payload, {});
      return payload;
    };

    // Explicit 'off': PiAiAdapter strips options.reasoning to undefined, but requestContext preserves 'off'.
    expect((await runWithEffort('off', undefined)).lobsterai_options).toEqual({
      version: 1,
      thinking: { level: 'off' },
    });

    // Explicit 'max'.
    expect((await runWithEffort('max', 'max')).lobsterai_options).toEqual({
      version: 1,
      thinking: { level: 'max' },
    });

    // Unset or invalid level falls back to defaultLevel ('high').
    expect((await runWithEffort(undefined, undefined)).lobsterai_options).toEqual({
      version: 1,
      thinking: { level: 'high' },
    });
    expect((await runWithEffort('low', undefined)).lobsterai_options).toEqual({
      version: 1,
      thinking: { level: 'high' },
    });
  });

  test('enforces Kimi K3 payload contract and rejects non-openai-completions transport', async () => {
    const { invokeModelApiStream } = await loadHelpers();

    let capturedModel: Record<string, unknown> | undefined;
    let capturedOptions: Record<string, unknown> | undefined;
    const apiImpl = {
      stream: vi.fn(),
      streamSimple: vi.fn((m: Record<string, unknown>, _c: unknown, opts: Record<string, unknown>) => {
        capturedModel = m;
        capturedOptions = opts;
        return 'ok';
      }),
    };

    invokeModelApiStream({
      method: 'streamSimple',
      apiImpl,
      model: { id: 'kimi-k3-YoudaoInner', provider: 'lobsterai-server', api: 'openai-completions', reasoning: false },
      context: {},
      options: {},
      modelMeta: { runtimeProfile: 'moonshot-kimi-k3' },
    });

    expect(capturedModel?.reasoning).toBe(true);
    expect(capturedOptions?.reasoning).toBe('max');

    const payload: Record<string, unknown> = {
      model: 'kimi-k3-YoudaoInner',
      temperature: 0.7,
      top_p: 0.9,
      n: 1,
      presence_penalty: 0.2,
      frequency_penalty: 0.1,
      thinking: { type: 'enabled' },
      reasoningEffort: 'low',
      messages: [
        { role: 'user', content: 'read file' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: 'ok' },
      ],
    };
    const onPayload = capturedOptions?.onPayload as (p: Record<string, unknown>, m: unknown) => unknown;
    await onPayload(payload, capturedModel);

    expect(payload.reasoning_effort).toBe('max');
    expect(payload.temperature).toBeUndefined();
    expect(payload.top_p).toBeUndefined();
    expect(payload.n).toBeUndefined();
    expect(payload.presence_penalty).toBeUndefined();
    expect(payload.frequency_penalty).toBeUndefined();
    expect(payload.thinking).toBeUndefined();
    expect(payload.reasoningEffort).toBeUndefined();
    expect((payload.messages as Array<Record<string, unknown>>)[1].reasoning_content).toBe('');

    expect(() =>
      invokeModelApiStream({
        method: 'streamSimple',
        apiImpl,
        model: { id: 'kimi-k3-YoudaoInner', provider: 'lobsterai-server', api: 'anthropic-messages' },
        context: {},
        options: {},
        modelMeta: { runtimeProfile: 'moonshot-kimi-k3' },
      }),
    ).toThrow(/requires openai-completions/);
  });

  test('omits synthetic disabled thinking across protocols unless explicitly requested as off or overridden via customParams', async () => {
    const { invokeModelApiStream } = await loadHelpers();

    const runPayload = async (
      model: Record<string, unknown>,
      payload: Record<string, unknown>,
      extra: {
        options?: Record<string, unknown>;
        modelMeta?: Record<string, unknown>;
        requestContext?: Record<string, unknown>;
      } = {},
    ) => {
      let capturedOptions: Record<string, unknown> | undefined;
      const apiImpl = {
        stream: vi.fn(),
        streamSimple: vi.fn((_m: unknown, _c: unknown, opts: Record<string, unknown>) => {
          capturedOptions = opts;
          return 'ok';
        }),
      };
      invokeModelApiStream({
        method: 'streamSimple',
        apiImpl,
        model,
        context: {},
        options: extra.options ?? {},
        modelMeta: extra.modelMeta,
        requestContext: extra.requestContext,
      });
      const onPayload = capturedOptions?.onPayload as ((p: Record<string, unknown>, m: unknown) => unknown) | undefined;
      if (onPayload) {
        await onPayload(payload, model);
      }
      return payload;
    };

    // Anthropic: omits synthetic disabled thinking on default turns, preserves adaptive thinking.
    const anthropicModel = { id: 'claude-sonnet-5-5-hc-YoudaoInner', provider: 'lobsterai-server', api: 'anthropic-messages' };
    expect(
      (await runPayload(anthropicModel, { model: anthropicModel.id, thinking: { type: 'disabled' }, messages: [] })).thinking,
    ).toBeUndefined();
    expect(
      (await runPayload(anthropicModel, { model: anthropicModel.id, thinking: { type: 'adaptive', display: 'summarized' }, messages: [] })).thinking,
    ).toEqual({ type: 'adaptive', display: 'summarized' });

    // OpenAI Responses (e.g. Codex OAuth gpt-6.2-astra / gpt-6-luna):
    // 1. Default turn (no reasoningEffort) strips pi-ai's synthetic `{ effort: 'none' }`.
    const responsesModel = { id: 'gpt-6.2-astra', provider: 'openai', api: 'openai-responses' };
    expect(
      (await runPayload(responsesModel, { model: responsesModel.id, reasoning: { effort: 'none' }, input: [] })).reasoning,
    ).toBeUndefined();
    // 2. Non-'none' reasoning effort is preserved.
    expect(
      (await runPayload(responsesModel, { model: responsesModel.id, reasoning: { effort: 'medium', summary: 'auto' }, input: [] })).reasoning,
    ).toEqual({ effort: 'medium', summary: 'auto' });
    // 3. Explicit `requestContext.reasoningEffort: 'off'` (e.g. title generation on gpt-6-luna) keeps `{ effort: 'none' }`.
    expect(
      (await runPayload(
        { id: 'gpt-6-luna', provider: 'openai', api: 'openai-responses' },
        { model: 'gpt-6-luna', reasoning: { effort: 'none' }, input: [] },
        { requestContext: { reasoningEffort: 'off' } },
      )).reasoning,
    ).toEqual({ effort: 'none' });
    // 4. User customParams wins over synthetic-off stripping (both `{ effort: 'high' }` and explicit `{ effort: 'none' }`).
    expect(
      (await runPayload(
        responsesModel,
        { model: responsesModel.id, reasoning: { effort: 'none' }, input: [] },
        { modelMeta: { customParams: { reasoning: { effort: 'high' } } } },
      )).reasoning,
    ).toEqual({ effort: 'high' });
    expect(
      (await runPayload(
        responsesModel,
        { model: responsesModel.id, reasoning: { effort: 'none' }, input: [] },
        { modelMeta: { customParams: { reasoning: { effort: 'none' } } } },
      )).reasoning,
    ).toEqual({ effort: 'none' });

    // Google Gemini: omits synthetic disabled thinkingConfig (without includeThoughts), preserves enabled thinkingConfig.
    const geminiModel = { id: 'gemini-2.5-pro', provider: 'gemini', api: 'google-generative-ai' };
    expect(
      (await runPayload(geminiModel, { model: geminiModel.id, config: { thinkingConfig: { thinkingBudget: 0 } } })).config,
    ).toEqual({});
    expect(
      (await runPayload(geminiModel, { model: geminiModel.id, config: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } } })).config,
    ).toEqual({ thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } });

    // OpenAI Completions: omits synthetic `reasoning_effort: 'none'` / `'off'` and `reasoning: { effort: 'none' | 'off' }`.
    const completionsModel = { id: 'custom-reasoner', provider: 'custom_0', api: 'openai-completions' };
    const completionsResult = await runPayload(completionsModel, {
      model: completionsModel.id,
      reasoning_effort: 'none',
      reasoning: { effort: 'none' },
      messages: [],
    });
    expect(completionsResult.reasoning_effort).toBeUndefined();
    expect(completionsResult.reasoning).toBeUndefined();

    const completionsOffResult = await runPayload(completionsModel, {
      model: completionsModel.id,
      reasoning_effort: 'off',
      reasoning: { effort: 'off' },
      messages: [],
    });
    expect(completionsOffResult.reasoning_effort).toBeUndefined();
    expect(completionsOffResult.reasoning).toBeUndefined();
  });

  test('normalizes DeepSeek disabled reasoning_effort across plan, BYOK official/Zhiyun, and custom models without affecting non-DeepSeek routes', async () => {
    const { invokeModelApiStream, resolveModelCompat } = await loadHelpers();

    // 1. Youdao Zhiyun BYOK / custom DeepSeek models automatically inherit DeepSeek compat defaults.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://openapi.youdao.com/llmgateway/api/v1',
        undefined,
        undefined,
        'openai-completions',
        undefined,
        { provider: 'youdaozhiyun', model: 'deepseek-flash' },
      ),
    ).toEqual({
      maxTokensField: 'max_tokens',
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'deepseek',
      supportsDeveloperRole: false,
      supportsStore: false,
    });

    // Non-DeepSeek models on Zhiyun do not receive DeepSeek thinkingFormat.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://openapi.youdao.com/llmgateway/api/v1',
        undefined,
        undefined,
        'openai-completions',
        undefined,
        { provider: 'youdaozhiyun', model: 'gpt-6.1-sol-hc' },
      ),
    ).toEqual({
      supportsDeveloperRole: false,
      supportsStore: false,
    });

    // Explicit modelCompat overrides Zhiyun DeepSeek defaults cleanly.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://openapi-idc.youdao.com/llmgateway/api/v1',
        undefined,
        { maxTokensField: 'max_completion_tokens', thinkingFormat: 'openai' },
        'openai-completions',
        undefined,
        { provider: 'custom_0', model: 'deepseek-v4-flash' },
      ),
    ).toEqual({
      maxTokensField: 'max_completion_tokens',
      requiresReasoningContentOnAssistantMessages: true,
      thinkingFormat: 'openai',
      supportsDeveloperRole: false,
      supportsStore: false,
    });

    const runPostHooks = async (
      model: Record<string, unknown>,
      payload: Record<string, unknown>,
      extra: {
        options?: Record<string, unknown>;
        modelMeta?: Record<string, unknown>;
        requestContext?: Record<string, unknown>;
      } = {},
    ) => {
      let capturedOptions: Record<string, unknown> | undefined;
      const apiImpl = {
        stream: vi.fn(),
        streamSimple: vi.fn((_m: unknown, _c: unknown, opts: Record<string, unknown>) => {
          capturedOptions = opts;
          return 'ok';
        }),
      };
      invokeModelApiStream({
        method: 'streamSimple',
        apiImpl,
        model,
        context: {},
        options: extra.options ?? {},
        modelMeta: extra.modelMeta,
        requestContext: extra.requestContext,
      });
      const onPayload = capturedOptions?.onPayload as ((p: Record<string, unknown>, m: unknown) => unknown) | undefined;
      if (onPayload) {
        await onPayload(payload, model);
      }
      return payload;
    };

    // 2. Plan model with lobsterai_options v1 strips stale/custom reasoning_effort when thinking is off.
    const planThinkingConfig = {
      options: [
        { level: 'off', openclawLevel: 'off' },
        { level: 'high', openclawLevel: 'high' },
      ],
      defaultLevel: 'high',
    };
    const planOff = await runPostHooks(
      { id: 'deepseek-flash', provider: 'lobsterai-server', api: 'openai-completions', baseUrl: 'http://127.0.0.1:43019/v1/lobsterai-server' },
      { model: 'deepseek-flash', messages: [] },
      {
        modelMeta: {
          requestOptionsVersion: 1,
          thinkingConfig: planThinkingConfig,
          customParams: { reasoning_effort: 'off' },
        },
        requestContext: { reasoningEffort: 'off' },
      },
    );
    expect(planOff.lobsterai_options).toEqual({ version: 1, thinking: { level: 'off' } });
    expect(planOff.reasoning_effort).toBeUndefined();

    // 3. BYOK Zhiyun & Official DeepSeek convert customParams reasoning_effort: 'off' | 'none' -> thinking: { type: 'disabled' }.
    for (const baseUrl of ['https://openapi.youdao.com/llmgateway/api/v1', 'https://api.deepseek.com/v1']) {
      for (const effort of ['off', 'none', 'OFF']) {
        const result = await runPostHooks(
          { id: 'deepseek-flash', provider: 'youdaozhiyun', api: 'openai-completions', baseUrl },
          {
            model: 'deepseek-flash',
            messages: [
              { role: 'assistant', content: 'prev', reasoning_content: 'stale thought' },
              { role: 'user', content: 'Reply exactly: OK' },
            ],
          },
          {
            modelMeta: { customParams: { reasoning_effort: effort } },
            requestContext: { reasoningEffort: 'off' },
          },
        );
        expect(result.thinking).toEqual({ type: 'disabled' });
        expect(result.reasoning_effort).toBeUndefined();
        expect((result.messages as Array<Record<string, unknown>>)[0].reasoning_content).toBeUndefined();
      }
    }

    // 4. Custom third-party DeepSeek model converts 'off' to DeepSeek disabled thinking,
    //    and DashScope custom DeepSeek converts 'off' to enable_thinking: false.
    const customDeepSeek = await runPostHooks(
      { id: 'deepseek/deepseek-v4-flash', provider: 'custom_0', api: 'openai-completions', baseUrl: 'https://my-gateway.example.com/v1' },
      { model: 'deepseek/deepseek-v4-flash', messages: [] },
      { modelMeta: { customParams: { reasoning_effort: 'off' } } },
    );
    expect(customDeepSeek.thinking).toEqual({ type: 'disabled' });
    expect(customDeepSeek.reasoning_effort).toBeUndefined();

    const bailianDeepSeek = await runPostHooks(
      { id: 'deepseek-v4.1-flash', provider: 'custom_0', api: 'openai-completions', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
      { model: 'deepseek-v4.1-flash', messages: [] },
      { modelMeta: { customParams: { reasoning_effort: 'off' } } },
    );
    expect(bailianDeepSeek.enable_thinking).toBe(false);
    expect(bailianDeepSeek.reasoning_effort).toBeUndefined();
    expect(bailianDeepSeek.thinking).toBeUndefined();

    // 5. Non-DeepSeek model on Zhiyun preserves explicit customParams reasoning_effort: 'none'.
    const zhiyunGpt = await runPostHooks(
      { id: 'gpt-6.1-sol-hc', provider: 'youdaozhiyun', api: 'openai-completions', baseUrl: 'https://openapi.youdao.com/llmgateway/api/v1' },
      { model: 'gpt-6.1-sol-hc', messages: [] },
      { modelMeta: { customParams: { reasoning_effort: 'none' } } },
    );
    expect(zhiyunGpt.reasoning_effort).toBe('none');
    expect(zhiyunGpt.thinking).toBeUndefined();
  });

  test('injects customParams and flattens text-only content arrays when requiresStringContent is enabled', async () => {
    const { applyModelPayloadTransforms, invokeModelApiStream } = await loadHelpers();

    const payload = {
      model: 'kimi-k3',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Hello' }, { type: 'text', text: 'World' }] },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Inspect image' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } },
          ],
        },
      ],
    };

    const result = applyModelPayloadTransforms(
      payload,
      { compat: { requiresStringContent: true } },
      { top_k: 40, repetition_penalty: 1.05 },
    );

    expect(result.top_k).toBe(40);
    expect(result.repetition_penalty).toBe(1.05);
    expect((result.messages as Array<{ content: unknown }>)[0].content).toBe('Hello\nWorld');
    // Multimodal messages remain array-formatted.
    expect(Array.isArray((result.messages as Array<{ content: unknown }>)[1].content)).toBe(true);

    // Also verify invokeModelApiStream applies customParams and requiresStringContent on stream payload.
    let capturedOptions: Record<string, unknown> | undefined;
    const apiImpl = {
      stream: vi.fn(),
      streamSimple: vi.fn((_m: unknown, _c: unknown, opts: Record<string, unknown>) => {
        capturedOptions = opts;
        return 'ok';
      }),
    };
    const streamModel = {
      id: 'deepseek-reasoner',
      provider: 'youdaozhiyun',
      api: 'openai-completions',
      compat: { requiresStringContent: true },
    };
    invokeModelApiStream({
      method: 'streamSimple',
      apiImpl,
      model: streamModel,
      context: {},
      options: {},
      modelMeta: { customParams: { top_k: 40 } },
    });
    const streamPayload: Record<string, unknown> = {
      model: 'deepseek-reasoner',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    };
    const onPayload = capturedOptions?.onPayload as (p: Record<string, unknown>, m: unknown) => unknown;
    await onPayload(streamPayload, streamModel);
    expect(streamPayload.top_k).toBe(40);
    expect((streamPayload.messages as Array<{ content: unknown }>)[0].content).toBe('Hi');
  });

  test('resolves effective per-session context windows from explicit override, named preset, or user-context string', async () => {
    const { resolveEffectiveContextWindow } = await loadHelpers();

    const model = {
      contextWindow: 200_000,
      contextWindows: [
        { id: 'model-default', contextWindow: 200_000 },
        { id: 'yd-fast', contextWindow: 400_000 },
        { id: 'user-context:1000000', contextWindow: 1_000_000 },
      ],
    };

    expect(resolveEffectiveContextWindow(model, 'yd-fast', undefined)).toBe(400_000);
    expect(resolveEffectiveContextWindow(model, 'user-context:1000000', undefined)).toBe(1_000_000);
    expect(resolveEffectiveContextWindow(model, 'user-context:yd-fast:800000', undefined)).toBe(800_000);
    expect(resolveEffectiveContextWindow(model, 'yd-fast', 600_000)).toBe(600_000);
    expect(resolveEffectiveContextWindow(model, null, null)).toBe(200_000);
  });

  test('only the configured desktop plan endpoint may receive attribution', async () => {
    const { prepareLobsterRouteHeaders } = await loadHelpers();
    const origin = 'http://127.0.0.1:43019';
    const request = { provider: 'test', baseURL: origin + '/v1/test' };
    const headers = new Headers({
      'X-LobsterAI-External-User-Message': 'sensitive',
      'x-lobster-session-id': 'sensitive',
      'x-lobsterai-instance': 'sensitive',
      traceparent: 'override',
      'X-Api-Version': 'keep',
    });
    expect(prepareLobsterRouteHeaders(request, request, headers)).toBe(false);
    expect([...headers.keys()]).toEqual(['x-api-version']);
    const profile = { ...request, planProxyOrigin: origin };
    expect(prepareLobsterRouteHeaders(profile, request, headers)).toBe(true);
    expect(prepareLobsterRouteHeaders(profile, { ...request, baseURL: origin }, headers)).toBe(true);
    for (const baseURL of [origin + '/v10', origin + '/v1/test?next=other', origin + '/v1/test/other']) {
      expect(() => prepareLobsterRouteHeaders({ ...profile, baseURL }, { ...request, baseURL }, headers))
        .toThrow(/route changed/);
    }
    for (const baseURL of ['https://external.invalid/', origin + '/other', 'http://127.0.0.1:43018/v1/test']) {
      expect(() => prepareLobsterRouteHeaders(profile, { ...request, baseURL }, headers)).toThrow(/route changed/);
    }
  });

  test('isolates unbilled session-title requests from inheriting the active turn traceparent', async () => {
    const { resolveRequestTurnTraceId, applyLobsterRequestHeaders } = await loadHelpers();
    const traceId = 'F9493440959139A3AA44E351FAEBC40E';
    const normalizedTraceId = traceId.toLowerCase();
    const buildTraceParent = vi.fn((id: string) => `00-${id}-1111222233334444-01`);

    expect(resolveRequestTurnTraceId({}, { traceId })).toBe(normalizedTraceId);
    expect(resolveRequestTurnTraceId({ purpose: 'compaction' }, { traceId })).toBe(normalizedTraceId);
    expect(resolveRequestTurnTraceId({ purpose: 'session-title' }, { traceId })).toBeUndefined();
    expect(resolveRequestTurnTraceId({ purpose: ' Session-Title ' }, { traceId })).toBeUndefined();
    expect(resolveRequestTurnTraceId({}, { traceId: '0'.repeat(32) })).toBeUndefined();
    expect(resolveRequestTurnTraceId({}, { traceId: 'not-a-trace-id' })).toBeUndefined();
    expect(resolveRequestTurnTraceId({}, undefined)).toBeUndefined();

    // Main conversation call attaches instance, session, and turn traceparent.
    const mainHeaders = new Headers();
    applyLobsterRequestHeaders({
      request: {},
      headers: mainHeaders,
      instanceId: 'inst-1',
      bound: { coworkSessionId: 'cw-1', traceId },
      buildTraceParent,
    });
    expect(mainHeaders.get('x-lobsterai-instance')).toBe('inst-1');
    expect(mainHeaders.get('x-lobsterai-session')).toBe('cw-1');
    expect(mainHeaders.get('traceparent')).toBe(`00-${normalizedTraceId}-1111222233334444-01`);

    // Unbilled session-title call keeps correlation headers but omits turn traceparent.
    const titleHeaders = new Headers();
    applyLobsterRequestHeaders({
      request: { purpose: 'session-title' },
      headers: titleHeaders,
      instanceId: 'inst-1',
      bound: { coworkSessionId: 'cw-1', traceId },
      buildTraceParent,
    });
    expect(titleHeaders.get('x-lobsterai-instance')).toBe('inst-1');
    expect(titleHeaders.get('x-lobsterai-session')).toBe('cw-1');
    expect(titleHeaders.has('traceparent')).toBe(false);

    // Compaction call still bills to the active turn trace.
    const compactionHeaders = new Headers();
    applyLobsterRequestHeaders({
      request: { purpose: 'compaction' },
      headers: compactionHeaders,
      instanceId: 'inst-1',
      bound: { coworkSessionId: 'cw-1', traceId },
      buildTraceParent,
    });
    expect(compactionHeaders.get('traceparent')).toBe(`00-${normalizedTraceId}-1111222233334444-01`);

    // Pre-existing explicit traceparent is never overwritten.
    const existingHeaders = new Headers({
      traceparent: '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01',
    });
    applyLobsterRequestHeaders({
      request: {},
      headers: existingHeaders,
      instanceId: 'inst-1',
      bound: { coworkSessionId: 'cw-1', traceId },
      buildTraceParent,
    });
    expect(existingHeaders.get('traceparent')).toBe(
      '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01',
    );
  });

  test('resolves authorized context ceiling strictly from catalog default and server contextWindows', async () => {
    const { resolveAuthorizedContextCeiling } = await loadHelpers();

    expect(resolveAuthorizedContextCeiling(400_000, [
      { id: '400k', contextWindow: 400_000 },
      { id: '600k', contextWindow: 600_000 },
      { id: '1m', contextWindow: 1_000_000 },
    ])).toBe(1_000_000);

    // Unknown proxy without contextWindows stays strictly at its catalog default.
    expect(resolveAuthorizedContextCeiling(200_000, undefined)).toBe(200_000);
    expect(resolveAuthorizedContextCeiling(200_000, [])).toBe(200_000);
    expect(resolveAuthorizedContextCeiling(400_000, [{ id: 'small', contextWindow: 128_000 }])).toBe(400_000);
  });

  test('downgrades compaction thinking level to lowest supported effort without fabricating off on always-thinking models', async () => {
    const { resolveCompactionThinkingLevel, invokeModelApiStream } = await loadHelpers();

    const flexibleThinkingConfig = {
      defaultLevel: 'high',
      options: [
        { level: 'off', openclawLevel: 'off' },
        { level: 'low', openclawLevel: 'low' },
        { level: 'high', openclawLevel: 'high' },
      ],
    };
    expect(resolveCompactionThinkingLevel(flexibleThinkingConfig)).toBe('off');

    const alwaysThinkingConfig = {
      defaultLevel: 'high',
      options: [
        { level: 'low', openclawLevel: 'low' },
        { level: 'high', openclawLevel: 'high' },
      ],
    };
    expect(resolveCompactionThinkingLevel(alwaysThinkingConfig)).toBe('low');

    // Verify invokeModelApiStream downgrades compaction requests lacking explicit reasoningEffort.
    let capturedPayload: Record<string, unknown> = {};
    const apiImpl = {
      stream: vi.fn(),
      streamSimple: vi.fn((_m: unknown, _c: unknown, opts: Record<string, unknown>) => {
        const payload: Record<string, unknown> = { model: 'deepseek-flash', messages: [] };
        (opts.onPayload as (p: Record<string, unknown>, m: unknown) => void)(payload, _m);
        capturedPayload = payload;
        return 'ok';
      }),
    };
    const model = { id: 'deepseek-flash', provider: 'lobsterai-server', api: 'openai-completions' };

    // Compaction without explicit reasoningEffort -> downgraded from default 'high' to 'off'.
    invokeModelApiStream({
      method: 'streamSimple',
      apiImpl,
      model,
      context: {},
      options: {},
      modelMeta: { requestOptionsVersion: 1, thinkingConfig: flexibleThinkingConfig },
      requestContext: { purpose: 'compaction' },
    });
    expect(capturedPayload.lobsterai_options).toEqual({
      version: 1,
      thinking: { level: 'off' },
    });

    // Normal conversation turn without explicit reasoningEffort still uses defaultLevel 'high'.
    invokeModelApiStream({
      method: 'streamSimple',
      apiImpl,
      model,
      context: {},
      options: {},
      modelMeta: { requestOptionsVersion: 1, thinkingConfig: flexibleThinkingConfig },
      requestContext: {},
    });
    expect(capturedPayload.lobsterai_options).toEqual({
      version: 1,
      thinking: { level: 'high' },
    });
  });

  test('estimates ASCII and CJK request tokens and blocks provably oversized requests in preflight', async () => {
    const {
      estimateTextTokens,
      estimateAssembledRequestTokens,
      evaluatePreflightContextBudget,
      LOBSTER_PREFLIGHT_OVERFLOW_PREFIX,
    } = await loadHelpers();

    // CJK text weighs significantly more per character than ASCII across preflight, pressure, and chunk modes.
    const asciiTokens = estimateTextTokens('a'.repeat(1000), 'preflight');
    const cjkPreflightTokens = estimateTextTokens('中'.repeat(1000), 'preflight');
    const cjkPressureTokens = estimateTextTokens('中'.repeat(1000), 'pressure');
    const cjkChunkTokens = estimateTextTokens('中'.repeat(1000), 'chunk');
    expect(asciiTokens).toBe(250);
    expect(cjkPreflightTokens).toBe(600);
    expect(cjkPressureTokens).toBe(700);
    expect(cjkChunkTokens).toBe(1000);

    // 426K ASCII-equivalent prompt (~1.72M chars) blocked on 400K window, allowed on 1M window.
    const hugePrompt = {
      model: 'deepseek-flash',
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'System instructions' }] },
        { role: 'user', content: [{ type: 'text', text: 'x'.repeat(1_704_000) }] },
      ],
      tools: [{ name: 'read_file', description: 'Read file', parameters: { type: 'object', properties: {} } }],
    };
    expect(estimateAssembledRequestTokens(hugePrompt, 'preflight')).toBeGreaterThan(420_000);

    const blocked = evaluatePreflightContextBudget({
      options: hugePrompt,
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.message).toContain(LOBSTER_PREFLIGHT_OVERFLOW_PREFIX);

    const allowedOn1M = evaluatePreflightContextBudget({
      options: hugePrompt,
      contextWindow: 1_000_000,
      defaultMaxTokens: 16_384,
    });
    expect(allowedOn1M.allowed).toBe(true);
  });

  test('uses the Flash gateway output cap and preserves explicit model overrides', async () => {
    const { resolveModelCompat } = await loadHelpers();
    const api = 'openai-completions';
    const url = 'http://127.0.0.1:1234/v1';
    const route = { provider: 'lobsterai-server', model: 'deepseek-flash-tx-YoudaoInner' };
    expect(resolveModelCompat(api, url, undefined, undefined, api, undefined, route).maxTokensField).toBe('max_tokens');
    expect(resolveModelCompat(api, url, undefined, { maxTokensField: 'max_completion_tokens' }, api, undefined, route).maxTokensField)
      .toBe('max_completion_tokens');
    expect(resolveModelCompat(api, url, undefined, undefined, api, undefined, { ...route, provider: 'custom' }).maxTokensField)
      .toBeUndefined();
  });

  test('applies uniform lightweight preflight budgeting across plan and custom models with digit-aware Qwen BPE calibration', async () => {
    const { estimateTextTokens, evaluatePreflightContextBudget } = await loadHelpers();
    const content = '中文长文本内容测试。'.repeat(7_000); // 70,000 CJK chars (42,000 preflight tokens + 4 overhead)
    const messages = [{ role: 'user', content }];
    for (const [provider, model] of [
      ['lobsterai-server', 'deepseek-flash'],
      ['lobsterai-server', 'qwen4-max'],
      ['custom-proxy', 'my-custom-model'],
    ]) {
      const options = { provider, model, messages };
      const blocked = evaluatePreflightContextBudget({ options, contextWindow: 40_000, defaultMaxTokens: 512 });
      expect(blocked.allowed).toBe(false);
      expect(blocked.estimatedInputTokens).toBe(42_004);
      expect(evaluatePreflightContextBudget({ options, contextWindow: 100_000, defaultMaxTokens: 512 }).allowed)
        .toBe(true);
    }

    // Calibrated numbered-Chinese records (e.g. `编号 000001 状态为正常。`) match live DeepSeek & Qwen gateways:
    // - 47,400 lines blocked on both DeepSeek 400K and Qwen 400K (0 upstream HTTP calls)
    // - 41,900 lines allowed on DeepSeek 400K (~385K actual) and 26,500 lines allowed on Qwen 400K (~379K actual)
    // - 76,000 lines blocked on Qwen 1M (~1.07M actual), while 47,400 lines allowed on Qwen 1M (~673K actual)
    const makeNumbered = (lines: number) =>
      Array.from({ length: lines }, (_, i) => `编号 ${String(i + 1).padStart(6, '0')} 状态为正常。`).join('\n');

    expect(evaluatePreflightContextBudget({
      options: { provider: 'lobsterai-server', model: 'deepseek-flash', messages: [{ role: 'user', content: makeNumbered(47_400) }] },
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
    }).allowed).toBe(false);
    expect(evaluatePreflightContextBudget({
      options: { provider: 'lobsterai-server', model: 'deepseek-flash', messages: [{ role: 'user', content: makeNumbered(41_900) }] },
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
    }).allowed).toBe(true);

    for (const [provider, model] of [
      ['lobsterai-server', 'qwen4-max'],
      ['custom-proxy', 'qwen/qwen3-coder'],
    ]) {
      expect(evaluatePreflightContextBudget({
        options: { provider, model, messages: [{ role: 'user', content: makeNumbered(47_400) }] },
        contextWindow: 400_000,
        defaultMaxTokens: 16_384,
      }).allowed).toBe(false);
      expect(evaluatePreflightContextBudget({
        options: { provider, model, messages: [{ role: 'user', content: makeNumbered(26_500) }] },
        contextWindow: 400_000,
        defaultMaxTokens: 16_384,
      }).allowed).toBe(true);
      expect(evaluatePreflightContextBudget({
        options: { provider, model, messages: [{ role: 'user', content: makeNumbered(47_400) }] },
        contextWindow: 1_000_000,
        defaultMaxTokens: 16_384,
      }).allowed).toBe(true);
      expect(evaluatePreflightContextBudget({
        options: { provider, model, messages: [{ role: 'user', content: makeNumbered(76_000) }] },
        contextWindow: 1_000_000,
        defaultMaxTokens: 16_384,
      }).allowed).toBe(false);
    }

    // High-entropy Base64 SHA-256 manifest (14,800 lines, live actual: 504K Flash / 571K Qwen4-Max)
    // must be blocked locally at 400K on both DeepSeek Flash and Qwen4-Max, while Hex SHA-256 / JWT
    // also get realistic high-entropy token pricing without inflating ordinary TypeScript/JSON.
    const sha256B64Manifest = Array.from(
      { length: 14_800 },
      (_, i) => `sha256 ${createHash('sha256').update(`E2E-checksum-manifest-v1-${i}`).digest('base64')}`,
    ).join('\n');
    const flashB64 = evaluatePreflightContextBudget({
      options: { provider: 'lobsterai-server', model: 'deepseek-flash', messages: [{ role: 'user', content: sha256B64Manifest }] },
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
    });
    expect(flashB64.allowed).toBe(false);
    expect(flashB64.estimatedInputTokens).toBeGreaterThan(480_000);
    expect(flashB64.estimatedInputTokens).toBeLessThan(530_000);

    const qwenB64 = evaluatePreflightContextBudget({
      options: { provider: 'lobsterai-server', model: 'qwen4-max', messages: [{ role: 'user', content: sha256B64Manifest }] },
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
    });
    expect(qwenB64.allowed).toBe(false);
    expect(qwenB64.estimatedInputTokens).toBeGreaterThan(540_000);
    expect(qwenB64.estimatedInputTokens).toBeLessThan(600_000);

    // Tight numbered-Chinese boundaries with realistic ~8.6K system+tools overhead:
    // - Flash 43,700 lines (402K actual) and Qwen 28,800 lines (412K actual) block at 400K
    // - Qwen 71,500 lines (996K+ actual) blocks at 1M
    const systemOverhead = { role: 'system', content: 'System prompt rules. '.repeat(1_600) }; // ~8.6K tokens
    expect(evaluatePreflightContextBudget({
      options: { provider: 'lobsterai-server', model: 'deepseek-flash', messages: [systemOverhead, { role: 'user', content: makeNumbered(43_700) }] },
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
    }).allowed).toBe(false);
    expect(evaluatePreflightContextBudget({
      options: { provider: 'lobsterai-server', model: 'qwen4-max', messages: [systemOverhead, { role: 'user', content: makeNumbered(28_800) }] },
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
    }).allowed).toBe(false);
    expect(evaluatePreflightContextBudget({
      options: { provider: 'lobsterai-server', model: 'qwen4-max', messages: [systemOverhead, { role: 'user', content: makeNumbered(71_500) }] },
      contextWindow: 1_000_000,
      defaultMaxTokens: 16_384,
    }).allowed).toBe(false);

    // Hex SHA-256 & JWTs get high-entropy density, while ordinary TS/JSON stays near ~0.27 tok/char.
    const hexLine = `sha256 ${createHash('sha256').update('hex-sample').digest('hex')}`;
    expect(estimateTextTokens(hexLine, 'preflight', 'deepseek-flash')).toBeGreaterThan(42);
    expect(estimateTextTokens(hexLine, 'preflight', 'qwen4-max')).toBeGreaterThan(55);
    const tsSample = 'export function evaluatePreflightContextBudget(contextWindow: number) { return contextWindow > 0; }';
    expect(estimateTextTokens(tsSample, 'preflight', 'deepseek-flash')).toBeLessThan(32);
  });

  test('reconciles silent pi-ai overflow ONLY when explicit sessionWindow exceeds static catalog window and usage fits', async () => {
    const { reconcileSessionWindowOverflowStream, CONTEXT_WINDOW_EXCEEDED_CODE } = await loadHelpers();

    async function collect(chunks: Array<Record<string, unknown>>, context: Record<string, unknown>) {
      async function* source() {
        for (const c of chunks) yield c;
      }
      const out: Array<Record<string, unknown>> = [];
      for await (const c of reconcileSessionWindowOverflowStream(source(), context)) {
        out.push(c);
      }
      return out;
    }

    const silentOverflowChunks = [
      { type: 'text-delta', text: 'Complete answer.' },
      { type: 'usage', usage: { inputTokens: 410_000, outputTokens: 120, cacheReadTokens: 0 } },
      {
        type: 'finish',
        replayState: { ok: true },
        reason: {
          kind: 'error',
          failure: {
            code: CONTEXT_WINDOW_EXCEEDED_CODE,
            message: 'pi-ai detected context overflow for model "deepseek-flash"',
          },
        },
      },
    ];

    // Reconciled when explicit sessionWindow (1M) > static catalog window (400K) and usage (410K) <= 1M.
    const reconciled = await collect(silentOverflowChunks, {
      sessionWindow: 1_000_000,
      adapterCatalogWindow: 400_000,
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
    });
    expect((reconciled[2].reason as { kind: string }).kind).toBe('stop');

    // NOT reconciled when sessionWindow == adapterCatalogWindow (e.g. unknown 3rd-party proxy).
    const strictProxy = await collect(silentOverflowChunks, {
      sessionWindow: 400_000,
      adapterCatalogWindow: 400_000,
      provider: 'custom-proxy',
      model: 'deepseek-flash',
    });
    expect((strictProxy[2].reason as { kind: string }).kind).toBe('error');

    // NOT reconciled when observed prompt tokens exceed sessionWindow.
    const overSessionWindow = await collect(
      [
        { type: 'text-delta', text: 'Truncated?' },
        { type: 'usage', usage: { inputTokens: 1_050_000, outputTokens: 20, cacheReadTokens: 0 } },
        silentOverflowChunks[2],
      ],
      {
        sessionWindow: 1_000_000,
        adapterCatalogWindow: 400_000,
        provider: 'lobsterai-server',
        model: 'deepseek-flash',
      },
    );
    expect((overSessionWindow[2].reason as { kind: string }).kind).toBe('error');

    // NOT reconciled when stream has no actionable text/tool-call output or lacks replayState.
    const emptyOutput = await collect(
      [
        { type: 'usage', usage: { inputTokens: 410_000, outputTokens: 0, cacheReadTokens: 0 } },
        silentOverflowChunks[2],
      ],
      {
        sessionWindow: 1_000_000,
        adapterCatalogWindow: 400_000,
        provider: 'lobsterai-server',
        model: 'deepseek-flash',
      },
    );
    expect((emptyOutput[1].reason as { kind: string }).kind).toBe('error');

    // Detects zero-output max-tokens at >= 99% of sessionWindow when sessionWindow < authorizedCeiling (400K on 1M).
    const lengthZeroOutputOverflow = await collect(
      [
        { type: 'usage', usage: { inputTokens: 396_000, outputTokens: 0, cacheReadTokens: 0 } },
        { type: 'finish', reason: { kind: 'max-tokens' } },
      ],
      {
        sessionWindow: 400_000,
        adapterCatalogWindow: 1_000_000,
        provider: 'lobsterai-server',
        model: 'deepseek-flash',
      },
    );
    expect(lengthZeroOutputOverflow[1].reason).toMatchObject({
      kind: 'error',
      failure: {
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
        message: 'pi-ai detected context overflow for model "deepseek-flash"',
      },
    });

    // Does NOT mark max-tokens with real output tokens as context overflow.
    const lengthWithOutput = await collect(
      [
        { type: 'text-delta', text: 'Partial output' },
        { type: 'usage', usage: { inputTokens: 396_000, outputTokens: 10, cacheReadTokens: 0 } },
        { type: 'finish', reason: { kind: 'max-tokens' } },
      ],
      {
        sessionWindow: 400_000,
        adapterCatalogWindow: 1_000_000,
        provider: 'lobsterai-server',
        model: 'deepseek-flash',
      },
    );
    expect(lengthWithOutput[2].reason).toEqual({ kind: 'max-tokens' });
  });

  test('caps both image axes for plan Flash even without a pi-ai catalog match', async () => {
    const { extractCatalogModelExtras } = await loadHelpers();
    for (const model of ['deepseek-flash', 'deepseek-flash-YoudaoInner', 'deepseek-v4-flash']) {
      expect(extractCatalogModelExtras(undefined, { provider: 'lobsterai-server', model })).toEqual({
        inputLimits: { images: { resize: { maxWidth: 4096, maxHeight: 4096 } } },
      });
    }
    expect(extractCatalogModelExtras(undefined, { provider: 'custom_0', model: 'deepseek-flash' })).toEqual({});
    expect(extractCatalogModelExtras(undefined, { provider: 'lobsterai-server', model: 'glm-5.3-flash' })).toEqual({});
  });

  test('keeps stricter catalog limits and leaves shared image metadata untouched', async () => {
    const { extractCatalogModelExtras } = await loadHelpers();
    const resize = Object.freeze({ maxWidth: 8192, maxHeight: 2048, maxBytes: 1024 });
    const catalog = {
      headers: { 'X-Test': 'ok' },
      inputLimits: { images: { resize, maxCount: 20 } },
    };
    expect(extractCatalogModelExtras(catalog, { provider: 'lobsterai-server', model: 'deepseek-flash' })).toEqual({
      headers: catalog.headers,
      inputLimits: { images: { resize: { maxWidth: 4096, maxHeight: 2048, maxBytes: 1024 }, maxCount: 20 } },
    });
    expect(catalog.inputLimits.images.resize).toBe(resize);
    expect(extractCatalogModelExtras(catalog, { provider: 'custom_0', model: 'deepseek-flash' })).toEqual(catalog);
  });

  test('supports catalog-provider lookup, compat preservation, extras, summaries, and probe error redaction', async () => {
    const {
      extractCatalogModelExtras,
      formatCatalogModelSummary,
      formatProviderProbeError,
      isProbeSuccessChunk,
      lookupBuiltinCatalogModel,
      resolveModelCompat,
    } = await loadHelpers();

    const claudeEntry = { id: 'claude-sonnet-4-6', type: 'chat', api: 'anthropic-messages' };
    const classifierEntry = { id: 'safety-guard', type: 'classifier', api: 'openai-completions' };
    const getBuiltinModel = (provider: string, id: string) => {
      if (provider !== 'opencode') return undefined;
      if (id === 'claude-sonnet-4-6') return claudeEntry;
      if (id === 'safety-guard') return classifierEntry;
      return undefined;
    };

    // Undefined modelApi skips wire-protocol compatibility filtering so multi-protocol catalogs resolve.
    expect(lookupBuiltinCatalogModel(getBuiltinModel, ['opencode'], 'claude-sonnet-4-6', undefined)).toEqual(claudeEntry);
    expect(lookupBuiltinCatalogModel(getBuiltinModel, ['opencode'], 'safety-guard', undefined)).toBeUndefined();

    // preserveCatalogCompat skips injecting supportsDeveloperRole/supportsStore=false on non-native openai-completions.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://opencode.ai/zen/v1',
        undefined,
        undefined,
        undefined,
        { supportsReasoningEffort: true },
        undefined,
        true,
      ),
    ).toEqual({ supportsReasoningEffort: true });

    // extractCatalogModelExtras keeps string headers and inputLimits only.
    expect(extractCatalogModelExtras({
      headers: { 'NVCF-POLL-SECONDS': '3600', ignored: 123, '': 'empty' },
      inputLimits: { maxImageBytes: 1024 },
    })).toEqual({
      headers: { 'NVCF-POLL-SECONDS': '3600' },
      inputLimits: { maxImageBytes: 1024 },
    });
    expect(extractCatalogModelExtras(null)).toEqual({});

    // formatCatalogModelSummary projects chat models and skips non-chat/empty entries.
    expect(formatCatalogModelSummary({
      id: 'gpt-5.4',
      name: 'GPT-5.4',
      api: 'openai-responses',
      contextWindow: 272_000,
      maxTokens: 128_000,
      input: ['text', 'image', 'audio'],
      reasoning: true,
    })).toEqual({
      id: 'gpt-5.4',
      name: 'GPT-5.4',
      api: 'openai-responses',
      contextWindow: 272_000,
      maxTokens: 128_000,
      inputModalities: ['text', 'image'],
      reasoning: true,
    });
    expect(formatCatalogModelSummary(classifierEntry)).toBeNull();
    expect(formatCatalogModelSummary({ id: '   ' })).toBeNull();

    // formatProviderProbeError extracts HTTP status and redacts API keys of length >= 6.
    expect(
      formatProviderProbeError({ status: 401, message: 'Invalid key sk-secret-123456 for request' }, 'sk-secret-123456'),
    ).toEqual({
      status: 401,
      message: 'Invalid key [redacted] for request',
    });
    expect(formatProviderProbeError(new Error('short key abc failed'), 'abc')).toEqual({
      message: 'short key abc failed',
    });
    expect(formatProviderProbeError(null)).toEqual({ message: 'Connection test failed' });

    // isProbeSuccessChunk ignores `usage` (emitted right before error `finish`) and `finish`.
    expect(isProbeSuccessChunk({ type: 'usage', usage: {} })).toBe(false);
    expect(isProbeSuccessChunk({ type: 'finish', reason: { kind: 'error' } })).toBe(false);
    expect(isProbeSuccessChunk({ type: 'block-start', blockType: 'text' })).toBe(true);
    expect(isProbeSuccessChunk({ type: 'text-delta', text: 'Hi' })).toBe(true);
    expect(isProbeSuccessChunk({ type: 'reasoning-delta', text: '...' })).toBe(true);
    expect(isProbeSuccessChunk(null)).toBe(false);
  });

  test('delegates dispatchProviderStream directly to catalogProvider when spec.api is omitted', async () => {
    const { dispatchProviderStream } = await loadHelpers();
    const seen: Array<{ receiver: unknown; model: unknown; sessionId?: unknown }> = [];
    const catalogProvider = {
      tag: 'opencode-builtin',
      stream: vi.fn(),
      streamSimple(this: unknown, model: unknown, _context: unknown, options: { sessionId?: unknown }) {
        seen.push({ receiver: this, model, sessionId: options?.sessionId });
        return 'catalog-stream';
      },
    };
    const protocols = {
      'anthropic-messages': vi.fn(() => ({ stream: vi.fn(), streamSimple: vi.fn() })),
    };

    const result = dispatchProviderStream({
      method: 'streamSimple',
      spec: { provider: 'opencode' },
      protocols,
      apiImplCache: new Map(),
      catalogProvider,
      model: { id: 'claude-sonnet-4-6', provider: 'opencode', api: 'anthropic-messages' },
      context: {},
      options: { sessionId: 'sess-42' },
    });

    expect(result).toBe('catalog-stream');
    expect(protocols['anthropic-messages']).not.toHaveBeenCalled();
    expect(seen).toHaveLength(1);
    expect(seen[0].receiver).toBe(catalogProvider);
    expect(seen[0].sessionId).toBe('sess-42');
  });

  test('resolves built-in catalog metadata across vendor prefixes, dot/dash versions, date snapshots, and authority order', async () => {
    const {
      buildBuiltinCatalogIndex,
      lookupCatalogModelMetadata,
      resolveCatalogModelMetadataBatch,
    } = await loadHelpers();

    const catalogByProvider: Record<string, unknown[]> = {
      openrouter: [
        {
          id: 'anthropic/claude-sonnet-4-6',
          name: 'OpenRouter Sonnet 4.6',
          contextWindow: 200_000,
          maxTokens: 64_000,
          input: ['text', 'image'],
          reasoning: true,
        },
      ],
      anthropic: [
        {
          id: 'claude-sonnet-4-6',
          name: 'Claude Sonnet 4.6',
          contextWindow: 1_000_000,
          maxTokens: 128_000,
          input: ['text', 'image'],
          reasoning: true,
          thinkingLevelMap: { off: null, low: 'low', high: 'high', max: 'max' },
        },
        {
          id: 'claude-haiku-4-5',
          name: 'Claude Haiku 4.5',
          contextWindow: 200_000,
          maxTokens: 64_000,
          input: ['text', 'image'],
          reasoning: true,
        },
      ],
      deepseek: [
        {
          id: 'deepseek-v4-pro',
          name: 'DeepSeek V4 Pro',
          contextWindow: 1_000_000,
          maxTokens: 384_000,
          input: ['text'],
          reasoning: true,
          thinkingLevelMap: { minimal: null, low: null, medium: null, high: 'high', max: 'max' },
        },
      ],
    };

    const index = buildBuiltinCatalogIndex(
      ['openrouter', 'anthropic', 'deepseek'],
      (provider) => catalogByProvider[provider] ?? [],
    );

    // First-party Anthropic wins over OpenRouter for bare/prefixed IDs when vendor prefix hints anthropic.
    expect(lookupCatalogModelMetadata(index, {
      modelId: 'anthropic/claude-sonnet-4.6',
      provider: 'custom_0',
      baseUrl: 'https://relay.example.com/v1',
    })).toMatchObject({
      name: 'Claude Sonnet 4.6',
      contextWindow: 1_000_000,
      maxTokens: 128_000,
      inputModalities: ['text', 'image'],
      reasoning: true,
      thinkingLevelMap: { off: null, low: 'low', high: 'high', max: 'max' },
    });

    // Multi-segment relay prefix + uppercase + date snapshot matches DeepSeek V4 Pro.
    expect(lookupCatalogModelMetadata(index, {
      modelId: 'Pro/deepseek-ai/DeepSeek-V4-Pro-20260401',
      provider: 'custom_0',
    })).toMatchObject({
      name: 'DeepSeek V4 Pro',
      contextWindow: 1_000_000,
      maxTokens: 384_000,
      reasoning: true,
    });

    // Reasoning model without explicit thinkingLevelMap receives pi-ai's default off..high map.
    expect(lookupCatalogModelMetadata(index, {
      modelId: 'claude-haiku-4-5',
      provider: 'custom_0',
    })).toMatchObject({
      reasoning: true,
      thinkingLevelMap: {
        minimal: 'minimal',
        low: 'low',
        medium: 'medium',
        high: 'high',
        xhigh: null,
        max: null,
      },
    });

    // Batch helper returns only matched models keyed by original requested ID.
    const batch = resolveCatalogModelMetadataBatch(index, {
      provider: 'custom_0',
      modelIds: ['claude-sonnet-4-6:free', 'unknown-private-model'],
    });
    expect(Object.keys(batch.models)).toEqual(['claude-sonnet-4-6:free']);
    expect(batch.models['claude-sonnet-4-6:free'].maxTokens).toBe(128_000);
  });

  test('enables supportsReasoningEffort for openai-completions models with explicit thinkingLevelMap without overriding catalog/explicit false', async () => {
    const { hasExplicitModelThinkingLevels, resolveModelCompat } = await loadHelpers();

    // hasExplicitModelThinkingLevels requires reasoning=true and at least one enabled non-off level.
    expect(hasExplicitModelThinkingLevels({
      thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null },
    }, true)).toBe(true);
    expect(hasExplicitModelThinkingLevels({
      thinkingLevelMap: { off: 'none', minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null },
    }, true)).toBe(true);
    expect(hasExplicitModelThinkingLevels({
      thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
    }, true)).toBe(false);
    expect(hasExplicitModelThinkingLevels({
      thinkingLevelMap: { low: 'low', high: 'high' },
    }, false)).toBe(false);
    expect(hasExplicitModelThinkingLevels({}, true)).toBe(false);

    // Unlisted Moonshot/custom openai-completions model with explicit thinkingLevelMap enables supportsReasoningEffort.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://api.moonshot.cn/v1',
        undefined,
        undefined,
        'openai-completions',
        undefined,
        { provider: 'custom_0', model: 'kimi-k3.2-flash' },
        false,
        true,
      ),
    ).toMatchObject({
      supportsDeveloperRole: false,
      supportsStore: false,
      supportsReasoningEffort: true,
    });

    // Catalog models that explicitly set supportsReasoningEffort: false (e.g. Together / AntLing) are preserved.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://api.together.xyz/v1',
        undefined,
        undefined,
        'openai-completions',
        { thinkingFormat: 'together', supportsReasoningEffort: false },
        { provider: 'together', model: 'deepseek-ai/DeepSeek-V4.1-Flash' },
        false,
        true,
      ),
    ).toMatchObject({
      thinkingFormat: 'together',
      supportsReasoningEffort: false,
    });

    // Explicit modelCompat.supportsReasoningEffort: false is also preserved.
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://relay.example.com/v1',
        undefined,
        { supportsReasoningEffort: false },
        'openai-completions',
        undefined,
        { provider: 'custom_0', model: 'custom-reasoner' },
        false,
        true,
      ).supportsReasoningEffort,
    ).toBe(false);

    // Non-openai-completions protocols and models without explicit thinkingLevelMap are untouched.
    expect(
      resolveModelCompat(
        'anthropic-messages',
        'https://api.anthropic.com',
        undefined,
        undefined,
        'anthropic-messages',
        undefined,
        { provider: 'anthropic', model: 'claude-sonnet-4-6' },
        false,
        true,
      ).supportsReasoningEffort,
    ).toBeUndefined();
    expect(
      resolveModelCompat(
        'openai-completions',
        'https://api.moonshot.cn/v1',
        undefined,
        undefined,
        'openai-completions',
        undefined,
        { provider: 'moonshot', model: 'kimi-k3.2-flash' },
        false,
        false,
      ).supportsReasoningEffort,
    ).toBeUndefined();
  });
});
