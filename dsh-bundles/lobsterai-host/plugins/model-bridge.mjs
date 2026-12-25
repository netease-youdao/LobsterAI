/**
 * @lobsterai/dsh-bundle — Model Bridge Plugin
 *
 * Hot-registers LobsterAI-managed LLM providers and models directly in memory
 * via DSH's `ctx.llm.registerAdapter` + `PiAiAdapter`, avoiding any disk write
 * of API keys to the user's `cordis.patch.yml` or `.credentials.yaml`.
 *
 * Also hooks:
 * - `llm-pi-ai/request-headers`: keeps LobsterAI attribution on the desktop plan proxy
 * - `llm/stream`: resolves virtual model aliases & compatibility adjustments
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import {
  isAgentLoopRequest,
  isContextWindowExceededError,
  isQuotaExceededError,
  LlmError,
  offloadedImageText,
  resolveImageAttachmentAccess,
  resolveRetryPolicy,
} from '@deepseek-ai/dsh-llm';
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai';
import { classifyStreamRejection, guardEmptyStopStream } from './empty-stop-guard.mjs';
import { createGatewayRetryPolicy } from './gateway-retry.mjs';
import { isHostIpcUrl } from './host-ipc-client.mjs';
import {
  applyLobsterRequestHeaders,
  buildBuiltinCatalogIndex,
  prepareLobsterRouteHeaders,
  canonicalizeProviderId,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  createFallbackImageRequestPricing,
  dispatchProviderStream,
  evaluatePreflightContextBudget,
  extractCatalogModelExtras,
  fitRequestMaxTokens,
  formatCatalogModelSummary,
  formatProviderProbeError,
  hasExplicitModelThinkingLevels,
  hasVerifiedModelThinkingLevels,
  isProbeSuccessChunk,
  lookupBuiltinCatalogModel,
  normalizeProtocol,
  normalizeProviderBaseUrl,
  reconcileSessionWindowOverflowStream,
  resolveAuthorizedContextCeiling,
  resolveCatalogModelCompat,
  resolveCatalogModelMetadataBatch,
  resolveCatalogProviderCandidates,
  resolveDefaultRequestMaxTokens,
  resolveEffectiveContextWindow,
  resolveModelCompat,
  resolveModelThinkingLevelMap,
  sanitizeExposedModelInfo,
} from './model-bridge-helpers.mjs';
import {
  deriveExternalTurnTraceId,
  extractExternalUserMessageText,
} from './ops-rpc-helpers.mjs';
import { reviewPlanStream, shouldReviewPlan } from './plan-review-stream.mjs';
import { getHostState, resolveSessionContext, resolveSessionId } from './shared-state.mjs';

export const name = 'lobster-model-bridge';
export const inject = ['llm'];

const NO_COST = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const DEFAULT_CONTEXT_WINDOW = 200_000;
const DEFAULT_MAX_TOKENS = 32_768;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;
const CONNECTION_PROBE_TIMEOUT_MS = 30_000;
const CONNECTION_PROBE_MAX_TOKENS = 64;
const retryPolicies = createGatewayRetryPolicy(resolveRetryPolicy);
const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_REQUEST_IMAGES = 50;
const DEFAULT_REQUEST_IMAGE_BUDGET_COUNT = 20;
const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 2048 * 2048;
const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 1024 * 1024;

/**
 * @type {Promise<{
 *   protocols: Record<string, () => unknown>;
 *   getBuiltinModel?: (provider: string, modelId: string) => unknown;
 *   getBuiltinModels?: (provider: string) => unknown[];
 *   catalogProviders: Map<string, { id: string; baseUrl?: string; stream: Function; streamSimple: Function }>;
 * }> | null}
 */
let piAiRuntimePromise = null;
/** @type {((message: { stopReason: string; errorMessage?: string }) => boolean) | undefined} */
let piAiRetryClassifier;

/**
 * Load pi-ai's lazy protocol factories and built-in provider/model catalog
 * through DSH's profile ESM resolver so the exact installed
 * `@earendil-works/pi-ai` package is used.
 */
async function loadPiAiRuntime() {
  if (!piAiRuntimePromise) {
    piAiRuntimePromise = (async () => {
      const [
        { openAICompletionsApi },
        { openAIResponsesApi },
        { anthropicMessagesApi },
        { googleGenerativeAIApi },
        catalogModule,
        retryModule,
      ] = await Promise.all([
        import('@earendil-works/pi-ai/api/openai-completions.lazy'),
        import('@earendil-works/pi-ai/api/openai-responses.lazy'),
        import('@earendil-works/pi-ai/api/anthropic-messages.lazy'),
        import('@earendil-works/pi-ai/api/google-generative-ai.lazy'),
        import('@earendil-works/pi-ai/providers/all').catch(() => null),
        import('@earendil-works/pi-ai/utils/retry').catch(() => null),
      ]);
      piAiRetryClassifier = typeof retryModule?.isRetryableAssistantError === 'function'
        ? retryModule.isRetryableAssistantError
        : undefined;
      const getBuiltinModels = typeof catalogModule?.getBuiltinModels === 'function'
        ? catalogModule.getBuiltinModels
        : undefined;
      const catalogProviders = new Map();
      const builtinProviderIds = [];
      if (typeof catalogModule?.builtinProviders === 'function') {
        for (const provider of catalogModule.builtinProviders()) {
          if (provider && typeof provider.id === 'string') {
            builtinProviderIds.push(provider.id);
            if (typeof provider.streamSimple === 'function') {
              catalogProviders.set(provider.id, provider);
            }
          }
        }
      }
      const catalogIndex = buildBuiltinCatalogIndex(builtinProviderIds, getBuiltinModels);
      return {
        protocols: {
          'openai-completions': openAICompletionsApi,
          'openai-responses': openAIResponsesApi,
          'anthropic-messages': anthropicMessagesApi,
          'google-generative-ai': googleGenerativeAIApi,
        },
        getBuiltinModel: typeof catalogModule?.getBuiltinModel === 'function'
          ? catalogModule.getBuiltinModel
          : undefined,
        getBuiltinModels,
        catalogProviders,
        catalogIndex,
      };
    })();
  }
  return piAiRuntimePromise;
}

const W3C_TRACE_ID_RE = /^[0-9a-f]{32}$/i;

function buildTraceParent(preferredTraceId) {
  const traceId = typeof preferredTraceId === 'string' && W3C_TRACE_ID_RE.test(preferredTraceId)
    ? preferredTraceId.toLowerCase()
    : randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  return `00-${traceId}-${spanId}-01`;
}

function getCurrentInitiatorSessionId(ctx) {
  try {
    const id = ctx.get('agents')?.currentInitiator()?.id;
    return typeof id === 'string' && id.trim().length > 0 ? id.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function* createPreflightOverflowStream(message) {
  yield {
    type: 'finish',
    reason: {
      kind: 'error',
      failure: {
        message,
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
      },
    },
  };
}

function createProviderObject(spec, protocols, modelRuntimeMeta, getRequestContext, ctx, state) {
  /** @type {Map<string, { stream: Function; streamSimple: Function }>} */
  const apiImplCache = new Map();
  const contextWindowsByModel = spec.modelContextWindows ?? new Map();
  const defaultContextWindowsByModel = spec.modelDefaultContextWindows ?? new Map();

  const applySessionContextWindow = (model, options, requestContext) => {
    const contextWindows = model?.id ? contextWindowsByModel.get(model.id) : undefined;
    const baseContextWindow = (model?.id ? defaultContextWindowsByModel.get(model.id) : undefined)
      ?? model.contextWindow;
    const sid = options?.sessionId ?? requestContext?.sessionId;
    const bound = sid ? resolveSessionContext(ctx, state, sid) : undefined;
    const sessionWindow = resolveEffectiveContextWindow(
      { contextWindow: baseContextWindow, contextWindows },
      bound?.contextWindowSelection,
      bound?.contextWindowOverride,
    );
    const wireContextWindow = Math.max(sessionWindow, model.contextWindow);
    const clampedMaxTokens = Math.min(model.maxTokens, sessionWindow);
    const needsModelPatch = wireContextWindow !== model.contextWindow
      || clampedMaxTokens !== model.maxTokens;
    const needsOptionsPatch = typeof options?.maxTokens === 'number'
      && options.maxTokens > sessionWindow;
    if (!needsModelPatch && !needsOptionsPatch) {
      return { effectiveModel: model, effectiveOptions: options };
    }

    const effectiveModel = needsModelPatch
      ? {
          ...model,
          contextWindow: wireContextWindow,
          maxTokens: clampedMaxTokens,
        }
      : model;
    const effectiveOptions = needsOptionsPatch
      ? { ...options, maxTokens: sessionWindow }
      : options;
    return { effectiveModel, effectiveOptions };
  };

  const invokeStream = (method, model, context, options) => {
    const requestContext = getRequestContext();
    const { effectiveModel, effectiveOptions } = applySessionContextWindow(
      model,
      options,
      requestContext,
    );
    const originalOnResponse = typeof effectiveOptions?.onResponse === 'function'
      ? effectiveOptions.onResponse
      : undefined;
    const targetBaseUrl = effectiveModel?.baseUrl ?? spec.baseURL;
    const ipcFetch = state?.hostIpcClient && isHostIpcUrl(targetBaseUrl)
      ? state.hostIpcClient.fetch
      : undefined;
    const baseOptions = ipcFetch
      ? { ...(effectiveOptions ?? {}), fetch: ipcFetch }
      : effectiveOptions;
    const observedOptions = requestContext?.streamTelemetry
      ? {
          ...(baseOptions ?? {}),
          onLobsterStreamError: (code, type) => {
            requestContext.streamTelemetry.rejection = classifyStreamRejection(code, type);
          },
          onResponse: (response, model) => {
            requestContext.streamTelemetry.rejection = undefined;
            if (typeof response?.status === 'number' && Number.isFinite(response.status)) {
              requestContext.streamTelemetry.lastResponseStatus = response.status;
            }
            return originalOnResponse?.(response, model);
          },
        }
      : baseOptions;
    return dispatchProviderStream({
      method,
      spec,
      protocols,
      apiImplCache,
      catalogProvider: spec.catalogProvider,
      model: effectiveModel,
      context,
      options: observedOptions,
      modelRuntimeMeta,
      requestContext,
    });
  };

  const displayBaseUrl = spec.baseURL ?? spec.catalogProvider?.baseUrl;
  return {
    id: spec.provider,
    name: spec.displayName,
    ...(displayBaseUrl ? { baseUrl: displayBaseUrl } : {}),
    auth: {
      apiKey: {
        name: spec.displayName,
        resolve: ({ credential }) => Promise.resolve({
          auth: credential?.key === undefined ? {} : { apiKey: credential.key },
          source: spec.displayName,
        }),
      },
    },
    getModels: () => spec.models,
    stream: (model, context, options) => invokeStream('stream', model, context, options),
    streamSimple: (model, context, options) => invokeStream('streamSimple', model, context, options),
  };
}

/**
 * Normalize one incoming LobsterAI provider definition into the exact
 * resolved profile shape consumed by `PiAiAdapter`.
 */
function buildResolvedProfile(
  entry,
  protocols,
  getBuiltinModel,
  getRequestContext,
  ctx,
  state,
  catalogProviders,
) {
  const provider = canonicalizeProviderId(String(entry.id || ''));
  if (!provider) {
    throw new Error('lobster-model-bridge: provider id must be non-empty');
  }
  const displayName = String(entry.displayName || provider).trim() || provider;
  const catalogProviderId = typeof entry.catalogProvider === 'string' && entry.catalogProvider.trim().length > 0
    ? entry.catalogProvider.trim()
    : '';
  const hasExplicitProviderApi = typeof entry.api === 'string' && entry.api.trim().length > 0;
  const baseCatalogProvider = !hasExplicitProviderApi && catalogProviderId
    ? catalogProviders?.get(catalogProviderId)
    : undefined;
  const reusingCatalogProvider = Boolean(baseCatalogProvider);
  const api = reusingCatalogProvider ? undefined : normalizeProtocol(entry.api);
  const rawBaseURL = typeof entry.baseURL === 'string' && entry.baseURL.trim().length > 0
    ? entry.baseURL.trim()
    : '';
  const baseURL = rawBaseURL
    ? (api ? normalizeProviderBaseUrl(rawBaseURL, api) : rawBaseURL.replace(/\/+$/, ''))
    : undefined;
  if (!reusingCatalogProvider && (!api || !protocols[api])) {
    throw new Error(`lobster-model-bridge: unsupported protocol "${String(api)}" for provider "${provider}"`);
  }

  const defaultContextWindow = Number.isInteger(entry.defaultContextWindow) && entry.defaultContextWindow > 0
    ? entry.defaultContextWindow
    : DEFAULT_CONTEXT_WINDOW;
  const defaultMaxTokens = Number.isInteger(entry.defaultMaxTokens) && entry.defaultMaxTokens > 0
    ? entry.defaultMaxTokens
    : DEFAULT_MAX_TOKENS;

  const catalogProviderCandidates = resolveCatalogProviderCandidates(provider, entry.catalogProvider);
  const configuredMaxTokens = new Map();
  const nativeOutputLimitModels = new Set();
  const modelRuntimeMeta = new Map();
  /** @type {Set<string>} */
  const verifiedThinkingModels = new Set();
  /** @type {Map<string, Array<{ id: string, label?: string, contextWindow: number }>>} */
  const modelContextWindows = new Map();
  /** @type {Map<string, number>} */
  const modelDefaultContextWindows = new Map();
  /** @type {Map<string, number>} */
  const modelAuthorizedCeilings = new Map();
  /** @type {Map<string, number>} */
  const modelMaxTokens = new Map();
  /** @type {Map<string, { thinkingConfig?: Record<string, unknown>; thinkingLevelMap?: Record<string, string | null> }>} */
  const modelThinkingMeta = new Map();
  const rawModels = Array.isArray(entry.models) ? entry.models : [];
  const models = [];
  for (const rawModel of rawModels) {
    if (!rawModel || typeof rawModel !== 'object') continue;
    const modelId = String(rawModel.id || '').trim();
    if (!modelId) continue;
    const hasExplicitModelApi = typeof rawModel.api === 'string' && rawModel.api.trim().length > 0;
    const requestedModelApi = hasExplicitModelApi ? normalizeProtocol(rawModel.api) : api;
    const catalogModel = lookupBuiltinCatalogModel(
      getBuiltinModel,
      catalogProviderCandidates,
      modelId,
      requestedModelApi,
    );
    const catalogModelApi = typeof catalogModel?.api === 'string' && catalogModel.api.trim().length > 0
      ? catalogModel.api.trim()
      : undefined;
    const modelApi = requestedModelApi ?? catalogModelApi;
    if (!modelApi) continue;
    if (!reusingCatalogProvider && !protocols[modelApi]) {
      throw new Error(`lobster-model-bridge: unsupported protocol "${modelApi}" for model "${provider}/${modelId}"`);
    }
    const hasExplicitModelBaseUrl = typeof rawModel.baseURL === 'string' && rawModel.baseURL.trim().length > 0;
    const catalogModelBaseUrl = typeof catalogModel?.baseUrl === 'string' && catalogModel.baseUrl.trim().length > 0
      ? catalogModel.baseUrl.trim()
      : '';
    const modelBaseUrl = hasExplicitModelBaseUrl
      ? normalizeProviderBaseUrl(rawModel.baseURL, modelApi, api, true)
      : rawBaseURL
        ? normalizeProviderBaseUrl(rawBaseURL, modelApi, api, false)
        : catalogModelBaseUrl;
    if (!modelBaseUrl && !(reusingCatalogProvider && catalogModel)) continue;

    const catalogContextWindow = Number.isInteger(catalogModel?.contextWindow) && catalogModel.contextWindow > 0
      ? catalogModel.contextWindow
      : undefined;
    const catalogMaxTokens = Number.isInteger(catalogModel?.maxTokens) && catalogModel.maxTokens > 0
      ? catalogModel.maxTokens
      : undefined;
    const contextWindow = Number.isInteger(rawModel.contextWindow) && rawModel.contextWindow > 0
      ? rawModel.contextWindow
      : (catalogContextWindow ?? defaultContextWindow);
    const rawMaxTokens = Number.isInteger(rawModel.maxTokens) && rawModel.maxTokens > 0
      ? rawModel.maxTokens
      : (catalogMaxTokens ?? defaultMaxTokens);
    const maxTokens = Math.min(rawMaxTokens, contextWindow);
    const explicitMaxTokens = Number.isInteger(rawModel.maxTokens) && rawModel.maxTokens > 0
      ? Math.min(rawModel.maxTokens, contextWindow)
      : undefined;
    const defaultRequestMaxTokens = resolveDefaultRequestMaxTokens(
      rawModel.defaultMaxTokens,
      explicitMaxTokens,
      contextWindow,
    );
    if (defaultRequestMaxTokens !== undefined) {
      configuredMaxTokens.set(modelId, defaultRequestMaxTokens);
      if (entry.planProxyOrigin && rawModel.nativeOutputLimit === true) {
        nativeOutputLimitModels.add(modelId);
      }
    }

    let customParams;
    if (rawModel.customParams && typeof rawModel.customParams === 'object' && !Array.isArray(rawModel.customParams)) {
      const cleanedParams = Object.fromEntries(
        Object.entries(rawModel.customParams).filter(([, v]) => v !== undefined),
      );
      if (Object.keys(cleanedParams).length > 0) {
        customParams = cleanedParams;
      }
    }

    let validWindows;
    if (Array.isArray(rawModel.contextWindows) && rawModel.contextWindows.length > 0) {
      validWindows = rawModel.contextWindows
        .filter((w) => w && typeof w === 'object' && typeof w.id === 'string' && Number.isInteger(w.contextWindow) && w.contextWindow > 0)
        .map((w) => ({
          id: w.id,
          ...(typeof w.label === 'string' ? { label: w.label } : {}),
          contextWindow: w.contextWindow,
        }));
      if (validWindows.length > 0) {
        modelContextWindows.set(modelId, validWindows);
      }
    }
    const authorizedCeiling = resolveAuthorizedContextCeiling(contextWindow, validWindows);
    modelDefaultContextWindows.set(modelId, contextWindow);
    modelAuthorizedCeilings.set(modelId, authorizedCeiling);
    // A plan fallback sizes ordinary turns only. Keep that separate from a
    // declared ceiling, which must also bound explicit compaction requests.
    if (!rawModel.maxTokensIsDefault && (explicitMaxTokens !== undefined || catalogMaxTokens !== undefined)) {
      modelMaxTokens.set(modelId, maxTokens);
    }

    const catalogInput = Array.isArray(catalogModel?.input) && catalogModel.input.length > 0
      ? catalogModel.input.filter((m) => m === 'text' || m === 'image')
      : undefined;
    const input = Array.isArray(rawModel.input) && rawModel.input.length > 0
      ? rawModel.input.filter((m) => m === 'text' || m === 'image')
      : rawModel.supportsImage !== undefined
        ? (rawModel.supportsImage ? ['text', 'image'] : ['text'])
        : (catalogInput ?? ['text']);
    const hasExplicitReasoning = rawModel.reasoning !== undefined || rawModel.supportsThinking !== undefined;
    const reasoning = hasExplicitReasoning
      ? Boolean(rawModel.reasoning || rawModel.supportsThinking)
      : Boolean(catalogModel?.reasoning);

    const catalogCompat = resolveCatalogModelCompat(modelApi, catalogModel);
    const preserveCatalogCompat = Boolean(
      reusingCatalogProvider && catalogModel && !rawBaseURL && !hasExplicitModelBaseUrl,
    );
    const route = { provider, model: modelId };
    const hasExplicitThinkingLevelMap = hasExplicitModelThinkingLevels(rawModel, reasoning);
    const compat = resolveModelCompat(
      modelApi,
      modelBaseUrl,
      entry.compat,
      rawModel.compat,
      api,
      catalogCompat,
      route,
      preserveCatalogCompat,
      hasExplicitThinkingLevelMap,
    );
    const catalogExtras = extractCatalogModelExtras(catalogModel, route);
    const thinkingLevelMap = resolveModelThinkingLevelMap(rawModel, reasoning, catalogModel);
    if (hasVerifiedModelThinkingLevels(rawModel, reasoning, catalogModel)) {
      verifiedThinkingModels.add(modelId);
    }

    const runtimeProfile = typeof rawModel.runtimeProfile === 'string' && rawModel.runtimeProfile.trim().length > 0
      ? rawModel.runtimeProfile.trim()
      : undefined;
    const thinkingConfig = rawModel.thinkingConfig && typeof rawModel.thinkingConfig === 'object'
      ? rawModel.thinkingConfig
      : undefined;
    const requestOptionsVersion = rawModel.requestOptionsVersion === 1 ? 1 : undefined;
    if (runtimeProfile || thinkingConfig || requestOptionsVersion !== undefined || customParams) {
      modelRuntimeMeta.set(modelId, {
        ...(runtimeProfile ? { runtimeProfile } : {}),
        ...(thinkingConfig ? { thinkingConfig } : {}),
        ...(requestOptionsVersion !== undefined ? { requestOptionsVersion } : {}),
        ...(customParams ? { customParams } : {}),
      });
    }

    if (thinkingConfig || thinkingLevelMap) {
      modelThinkingMeta.set(modelId, {
        ...(thinkingConfig ? { thinkingConfig } : {}),
        ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      });
    }

    models.push({
      id: modelId,
      name: String(rawModel.name || modelId),
      api: modelApi,
      provider,
      baseUrl: modelBaseUrl,
      input: input.length > 0 ? input : ['text'],
      cost: NO_COST,
      contextWindow: authorizedCeiling,
      maxTokens,
      reasoning,
      ...(catalogExtras.headers ? { headers: catalogExtras.headers } : {}),
      ...(catalogExtras.inputLimits ? { inputLimits: catalogExtras.inputLimits } : {}),
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      ...(Object.keys(compat).length > 0 ? { compat } : {}),
    });
  }

  const headers = entry.headers && typeof entry.headers === 'object'
    ? Object.fromEntries(
      Object.entries(entry.headers).filter(
        ([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'string',
      ),
    )
    : undefined;

  const piProvider = createProviderObject(
    {
      provider,
      displayName,
      api,
      baseURL,
      models,
      catalogProvider: baseCatalogProvider,
      modelContextWindows,
      modelDefaultContextWindows,
    },
    protocols,
    modelRuntimeMeta,
    getRequestContext,
    ctx,
    state,
  );

  const maxRequestImages = Number.isInteger(entry.maxRequestImages) && entry.maxRequestImages > 0
    ? entry.maxRequestImages
    : DEFAULT_MAX_REQUEST_IMAGES;

  return {
    provider,
    displayName,
    ...(api ? { api } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(headers ? { headers } : {}),
    planProxyOrigin: entry.planProxyOrigin,
    ...(entry.reasoning ? { reasoning: entry.reasoning } : {}),
    ...(entry.thinkingBudgets ? { thinkingBudgets: entry.thinkingBudgets } : {}),
    ...(entry.cacheRetention ? { cacheRetention: entry.cacheRetention } : {}),
    ...(entry.timeoutMs ? { timeoutMs: entry.timeoutMs } : {}),
    streamIdleTimeoutMs: Number.isFinite(entry.streamIdleTimeoutMs) && entry.streamIdleTimeoutMs > 0
      ? entry.streamIdleTimeoutMs
      : DEFAULT_STREAM_IDLE_TIMEOUT_MS,
    maxRequestImageBytes: DEFAULT_MAX_REQUEST_IMAGE_BYTES,
    maxRequestImages,
    imageOffloadCountQuantum: Math.min(10, maxRequestImages),
    requestImagePixelBudget: DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET,
    // This is pi-ai's resolved profile, after requestImageMaxBytes is normalized.
    maxImageBytes: DEFAULT_REQUEST_IMAGE_MAX_BYTES,
    requestImageBudgetCount: DEFAULT_REQUEST_IMAGE_BUDGET_COUNT,
    retryPolicy: entry.retryPolicy == null
      ? retryPolicies.defaultPolicy
      : resolveRetryPolicy(entry.retryPolicy, `lobster-model-bridge: "${provider}"`),
    configuredMaxTokens,
    nativeOutputLimitModels,
    verifiedThinkingModels,
    modelContextWindows,
    modelDefaultContextWindows,
    modelAuthorizedCeilings,
    modelMaxTokens,
    modelThinkingMeta,
    modelErrors: new Map(),
    piProvider,
  };
}

async function* runIterableInRequestContext(requestContextStorage, reqCtx, createIterable) {
  const iterable = requestContextStorage.run(reqCtx, createIterable);
  const iterator = iterable[Symbol.asyncIterator]();
  try {
    while (true) {
      const step = await requestContextStorage.run(reqCtx, () => iterator.next());
      if (step.done) return step.value;
      yield step.value;
    }
  } finally {
    if (typeof iterator.return === 'function') {
      await requestContextStorage.run(reqCtx, () => iterator.return()).catch(() => undefined);
    }
  }
}

export function apply(ctx) {
  const state = getHostState(ctx);
  ctx.on('lobsterai/gateway-retry-policy', retryPolicies.forFailure);
  /** @type {AsyncLocalStorage<{ provider?: string; model?: string; reasoningEffort?: string; purpose?: string; sessionId?: string; outputBudget?: number }>} */
  const requestContextStorage = new AsyncLocalStorage();
  const getRequestContext = () => requestContextStorage.getStore();
  // A queued turn can replace the live binding before a lazy provider stream
  // prepares its headers. Keep attribution tied to the original stream.
  const captureBinding = sid => {
    const bound = sid ? resolveSessionContext(ctx, state, sid) : undefined;
    return bound && {
      coworkSessionId: bound.coworkSessionId, dshSessionId: bound.dshSessionId, traceId: bound.traceId,
      externalTurnActive: bound.externalTurnActive, externalTurnUserText: bound.externalTurnUserText,
      externalTurnTraceId: bound.externalTurnTraceId,
    };
  };
  /** @type {Map<string, ReturnType<typeof buildResolvedProfile>>} */
  let currentProfiles = new Map();
  /** @type {Map<string, string>} */
  const apiKeys = new Map();
  /** @type {Map<string, { provider: string, model: string }>} */
  const virtualAliases = new Map();
  /** @type {((() => void) & { replace: (routes: string[]) => void }) | undefined} */
  let registration;

  const emptyAuth = {
    credentials: {
      read: async () => undefined,
      list: async () => [],
      modify: async () => undefined,
      delete: async () => undefined,
    },
    authContext: {
      env: async () => undefined,
      fileExists: async () => false,
    },
  };

  const adapter = new PiAiAdapter({
    profiles: () => currentProfiles,
    resolveApiKey: async (provider) => {
      const key = apiKeys.get(provider);
      if (key !== undefined && key.length > 0) return key;
      // Allow keyless local/proxy endpoints (e.g. Ollama / local modelAuthProxy)
      // by returning a non-empty placeholder only when the route explicitly set
      // allowEmptyKey, otherwise signal missing credential cleanly.
      const profile = currentProfiles.get(provider);
      if (profile?.baseURL && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(profile.baseURL)) {
        return 'lobsterai-local-proxy';
      }
      throw new LlmError(
        `lobster-model-bridge: no API key synced for provider "${provider}"`,
        'MISSING_CREDENTIAL',
      );
    },
    auth: emptyAuth,
    prepareHeaders: (request, headers) => {
      const prepared = ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers);
      // Only this adapter owns the desktop routing table. Other plugins also fire the waterfall.
      if (prepareLobsterRouteHeaders(currentProfiles.get(request.provider), request, prepared)) {
        const sid = resolveSessionId(request);
        const owner = getRequestContext();
        applyLobsterRequestHeaders({
          request,
          headers: prepared,
          instanceId: state.instanceId,
          sessionId: sid,
          bound: sid && owner?.sessionId === sid ? owner.bound : captureBinding(sid),
          buildTraceParent,
        });
      }
      return prepared;
    },
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) =>
      resolveImageAttachmentAccess(
        attachments,
        (hostPath) => ctx.get('fs')?.processPathFromHostPath(hostPath),
        ref,
      ),
    onReplayDegrade: ({ provider, model, reason }) => {
      ctx.logger.warn(
        `[LobsterAI:ModelBridge] replay state degraded for "${provider}/${model}": ${reason}`,
      );
    },
    onThinkingOmitted: ({ provider, model, count }) => {
      ctx.logger.debug(
        `[LobsterAI:ModelBridge] omitted stale thinking from ${count} message(s) on "${provider}/${model}"`,
      );
    },
  });

  // A prepared call freezes the request config. Only narrow a copy after DSH
  // has validated that config, and only for this stream's resolved route.
  const fitAdapterOptions = (options) => {
    const budget = getRequestContext();
    if (budget?.outputBudget === undefined || budget.provider !== options.provider
      || budget.model !== options.model || budget.sessionId !== options.sessionId) return options;
    return { ...options, maxTokens: Math.min(options.maxTokens ?? budget.outputBudget, budget.outputBudget) };
  };

  // Preserve the raw DSH `GenerateOptions.reasoningEffort` (including `'off'` vs
  // `undefined`) across `PiAiAdapter` into the provider stream wrapper so
  // `lobsterai_options.thinking.level` reflects explicit `'off'` choices accurately.
  const rawAdapterStream = adapter.stream.bind(adapter);
  adapter.stream = (options) => {
    const parentCtx = getRequestContext();
    const reqCtx = {
      provider: options?.provider,
      model: options?.model,
      reasoningEffort: options?.reasoningEffort,
      purpose: options?.purpose,
      sessionId: options?.sessionId,
      bound: captureBinding(options?.sessionId),
      ...(parentCtx?.streamTelemetry ? { streamTelemetry: parentCtx.streamTelemetry } : {}),
    };
    const fitted = fitAdapterOptions(options);
    return runIterableInRequestContext(requestContextStorage, reqCtx, () => rawAdapterStream(fitted));
  };

  // Provide fallback image token pricing so `dsh-spill-policy` can prune and
  // spill oversized screenshots for custom/third-party models instead of
  // failing with "the current model has no image token calculator".
  const rawImageRequestPricing = typeof adapter.imageRequestPricing === 'function'
    ? adapter.imageRequestPricing.bind(adapter)
    : null;
  const fallbackImagePricing = createFallbackImageRequestPricing({
    formatOffloadedText: (ref) => {
      if (!ref) return '[Offloaded image]';
      const attachments = ctx.get('attachments');
      const fsService = ctx.get('fs');
      const access = attachments && fsService
        ? resolveImageAttachmentAccess(attachments, (hostPath) => fsService.processPathFromHostPath(hostPath), ref)
        : undefined;
      return offloadedImageText(ref, access);
    },
  });
  adapter.imageRequestPricing = (provider, model) => {
    const existing = rawImageRequestPricing?.(provider, model);
    return existing ?? fallbackImagePricing;
  };

  const isModelThinkingVerified = (provider, model) => {
    const canonical = canonicalizeProviderId(provider);
    return Boolean(currentProfiles.get(canonical)?.verifiedThinkingModels?.has(model));
  };

  const resolveSessionModelWindow = (providerId, modelId, sessionId) => {
    const canonical = canonicalizeProviderId(String(providerId || ''));
    if (!canonical || typeof modelId !== 'string' || !modelId) return null;
    const profile = currentProfiles.get(canonical);
    if (!profile) return null;
    const baseContextWindow = profile.modelDefaultContextWindows?.get(modelId);
    if (!Number.isInteger(baseContextWindow) || baseContextWindow <= 0) return null;
    const contextWindows = profile.modelContextWindows?.get(modelId);
    const authorizedCeiling = profile.modelAuthorizedCeilings?.get(modelId) ?? baseContextWindow;
    const bound = sessionId ? resolveSessionContext(ctx, state, sessionId) : undefined;
    const sessionWindow = resolveEffectiveContextWindow(
      { contextWindow: baseContextWindow, contextWindows },
      bound?.contextWindowSelection,
      bound?.contextWindowOverride,
    );
    const rawDefaultMaxTokens = profile.configuredMaxTokens?.get(modelId);
    const defaultMaxTokens = rawDefaultMaxTokens !== undefined
      ? (rawDefaultMaxTokens >= sessionWindow
          ? Math.max(1, Math.floor(sessionWindow / 2))
          : rawDefaultMaxTokens)
      : undefined;
    const rawMaxTokens = profile.modelMaxTokens?.get(modelId);
    const maxTokens = rawMaxTokens !== undefined
      ? Math.min(rawMaxTokens, sessionWindow)
      : undefined;
    const thinkingMeta = profile.modelThinkingMeta?.get(modelId);
    return {
      provider: canonical,
      model: modelId,
      sessionWindow,
      baseContextWindow,
      authorizedCeiling,
      ...(defaultMaxTokens !== undefined ? { defaultMaxTokens } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(thinkingMeta?.thinkingConfig ? { thinkingConfig: thinkingMeta.thinkingConfig } : {}),
      ...(thinkingMeta?.thinkingLevelMap ? { thinkingLevelMap: thinkingMeta.thinkingLevelMap } : {}),
    };
  };
  state.resolveSessionModelWindow = resolveSessionModelWindow;

  const applySessionModelInfo = (info, provider, model) => {
    if (!info || typeof info !== 'object') return info;
    const sid = getCurrentInitiatorSessionId(ctx);
    const win = resolveSessionModelWindow(provider, model, sid);
    if (!win) return info;
    return {
      ...info,
      context: { contextWindow: win.sessionWindow },
      ...(win.defaultMaxTokens !== undefined
        ? { defaultMaxTokens: win.defaultMaxTokens }
        : typeof info.defaultMaxTokens === 'number'
          ? {
              defaultMaxTokens: info.defaultMaxTokens >= win.sessionWindow
                ? Math.max(1, Math.floor(win.sessionWindow / 2))
                : info.defaultMaxTokens,
            }
          : {}),
    };
  };

  const rawAdapterResolveModel = adapter.resolveModel.bind(adapter);
  adapter.resolveModel = async (provider, model, signal) => {
    const verified = isModelThinkingVerified(provider, model);
    const info = await rawAdapterResolveModel(provider, model, signal);
    return applySessionModelInfo(sanitizeExposedModelInfo(info, verified), provider, model);
  };

  const rawAdapterPrepareCall = adapter.prepareCall.bind(adapter);
  adapter.prepareCall = async (provider, model, signal) => {
    const verified = isModelThinkingVerified(provider, model);
    const prepared = await rawAdapterPrepareCall(provider, model, signal);
    return {
      ...prepared,
      model: applySessionModelInfo(sanitizeExposedModelInfo(prepared.model, verified), provider, model),
      stream: (options) => {
        const parentCtx = getRequestContext();
        const reqCtx = {
          provider: options?.provider ?? provider,
          model: options?.model ?? model,
          reasoningEffort: options?.reasoningEffort,
          purpose: options?.purpose,
          sessionId: options?.sessionId,
          bound: captureBinding(options?.sessionId),
          ...(parentCtx?.streamTelemetry ? { streamTelemetry: parentCtx.streamTelemetry } : {}),
        };
        const fitted = fitAdapterOptions(options);
        return runIterableInRequestContext(requestContextStorage, reqCtx, () => prepared.stream(fitted));
      },
    };
  };

  // Assign a deterministic per-turn W3C traceId whenever a top-level session
  // receives a user/message from an external DSH client (e.g. dsh-pocket) whose
  // rpcId does not match LobsterAI's active bindSessionContext requestId.
  // Runs synchronously inside Session.append BEFORE the agent loop issues its
  // first LLM request, so OpenClawTokenProxy & lobsterai-server attribute every
  // step (and child subagent call) of that external turn to the exact traceId.
  ctx.on('session/event', (session, event) => {
    if (!session || !event || event.type !== 'user/message') return;
    if (session.header?.origin === 'subagent') return;
    if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') return;
    const data = event.data && typeof event.data === 'object' ? event.data : null;
    if (!data || data.source?.kind !== 'user') return;
    const sid = typeof session.id === 'string' ? session.id.trim() : '';
    if (!sid || !Number.isInteger(event.seq) || event.seq < 0) return;

    const rpcId = typeof data.source?.rpcId === 'string' ? data.source.rpcId.trim() : '';
    const existing = state.sessionContexts.get(sid);
    if (existing && typeof existing.requestId === 'string' && existing.requestId.length > 0 && rpcId && existing.requestId === rpcId) {
      if (existing.externalTurnActive) {
        state.sessionContexts.set(sid, {
          ...existing,
          externalTurnActive: false,
          externalTurnTraceId: undefined,
          externalTurnUserText: undefined,
        });
      }
      return;
    }

    const externalTurnTraceId = deriveExternalTurnTraceId(sid, event.seq);
    if (!externalTurnTraceId) return;
    const externalTurnUserText = extractExternalUserMessageText(data.content ?? data.message?.content);
    state.sessionContexts.set(sid, {
      ...(existing ?? {}),
      dshSessionId: sid,
      externalTurnActive: true,
      externalTurnTraceId,
      externalTurnUserText,
    });
  });

  // Patch 17 asks only on a committed max-tokens step. No opinion leaves
  // automatic continuation in place for every other provider and model.
  ctx.on('lobsterai/native-output-limit', ({ provider, model }) => {
    const target = virtualAliases.get(`${provider}/${model}`) ?? virtualAliases.get(model);
    const profile = currentProfiles.get(canonicalizeProviderId(target?.provider ?? provider));
    if (profile?.nativeOutputLimitModels.has(target?.model ?? model)) return true;
  });

  // Support virtual model alias resolution (e.g. yd-fast / yd-ultra), enforce
  // assembled preflight context-window budgets before upstream dispatch,
  // reconcile explicit session window overrides against static adapter catalog
  // ceilings, and guard against premature reasoning-only / empty-content `stop`
  // completions so DSH's `llm-retry` automatically retries instead of ending blank.
  ctx.on('llm/stream', (options, next) => {
    const aliasKey = `${options.provider}/${options.model}`;
    const target = virtualAliases.get(aliasKey) ?? virtualAliases.get(options.model);
    if (target && (target.provider !== options.provider || target.model !== options.model)) {
      return ctx.llm.stream({
        ...options,
        provider: target.provider,
        model: target.model,
      });
    }

    const streamTelemetry = { lastResponseStatus: undefined, rejection: undefined };
    const guardContext = {
      getLastResponseStatus: () => streamTelemetry.lastResponseStatus,
      getStreamRejection: () => streamTelemetry.rejection,
      isQuotaExceededError,
      isContextWindowExceededError,
      isRetryableAssistantError: piAiRetryClassifier,
    };

    const sid = options?.sessionId ?? getCurrentInitiatorSessionId(ctx);
    const win = resolveSessionModelWindow(options.provider, options.model, sid);
    if (win) {
      const preflight = evaluatePreflightContextBudget({
        options,
        contextWindow: win.sessionWindow,
        defaultMaxTokens: win.defaultMaxTokens,
      });
      if (!preflight.allowed) {
        ctx.logger.warn(
          `[LobsterAI:ModelBridge] preflight blocked "${win.provider}/${win.model}": ${preflight.message}`,
        );
        return createPreflightOverflowStream(preflight.message);
      }
      const nativeLimit = currentProfiles.get(win.provider)?.nativeOutputLimitModels.has(win.model);
      const outputBudget = nativeLimit && options.purpose !== 'compaction'
        ? fitRequestMaxTokens(preflight, win.defaultMaxTokens, options.maxTokens)
        : undefined;
      const streamReqCtx = {
        ...(outputBudget !== undefined && outputBudget !== options.maxTokens
          ? { provider: options.provider, model: options.model, sessionId: options.sessionId, outputBudget }
          : {}),
        streamTelemetry,
      };
      const source = runIterableInRequestContext(requestContextStorage, streamReqCtx, next);
      const reconciled = reconcileSessionWindowOverflowStream(
        source,
        {
          sessionWindow: win.sessionWindow,
          adapterCatalogWindow: win.authorizedCeiling,
          provider: win.provider,
          model: win.model,
        },
        ctx.logger,
      );
      return guardEmptyStopStream(reconciled, options, ctx.logger, guardContext);
    }

    const source = runIterableInRequestContext(requestContextStorage, { streamTelemetry }, next);
    return guardEmptyStopStream(source, options, ctx.logger, guardContext);
  });

  // Wrap the original loop request before virtual model aliases are resolved.
  ctx.on('llm/stream', (options, next) => {
    if (!isAgentLoopRequest(options) || !shouldReviewPlan(ctx, state.sessionContexts.get(options.sessionId), options)) {
      return next();
    }
    return reviewPlanStream(next(), options.signal, options.messages);
  }, { prepend: true });

  state.syncProviders = async (payload) => {
    const body = payload && typeof payload === 'object' ? payload : {};
    const providersList = Array.isArray(body.providers) ? body.providers : [];
    const { protocols, getBuiltinModel, catalogProviders } = await loadPiAiRuntime();

    const nextProfiles = new Map();
    const nextKeys = new Map();
    const existingProviders = new Set(ctx.llm.listProviders().map((p) => p.id));
    const ownedRoutes = new Set(currentProfiles.keys());

    const skippedConflicts = [];
    for (const entry of providersList) {
      if (!entry || typeof entry !== 'object') continue;
      const id = canonicalizeProviderId(String(entry.id || ''));
      if (!id) continue;
      // Never collide with an adapter owned by another plugin (e.g. deepseek-official).
      if (existingProviders.has(id) && !ownedRoutes.has(id)) {
        skippedConflicts.push(id);
        continue;
      }
      const resolved = buildResolvedProfile(
        { ...entry, id },
        protocols,
        getBuiltinModel,
        getRequestContext,
        ctx,
        state,
        catalogProviders,
      );
      nextProfiles.set(id, resolved);
      if (typeof entry.apiKey === 'string' && entry.apiKey.length > 0) {
        nextKeys.set(id, entry.apiKey);
      }
    }

    // Update virtual aliases atomically.
    virtualAliases.clear();
    if (body.virtualAliases && typeof body.virtualAliases === 'object') {
      for (const [alias, target] of Object.entries(body.virtualAliases)) {
        if (
          target
          && typeof target === 'object'
          && typeof target.provider === 'string'
          && typeof target.model === 'string'
        ) {
          const canonicalTargetProvider = canonicalizeProviderId(target.provider);
          if (canonicalTargetProvider) {
            virtualAliases.set(alias, { provider: canonicalTargetProvider, model: target.model });
          }
        }
      }
    }

    // Commit profiles & keys before registering routes so PiAiAdapter.providerInfo() sees them.
    currentProfiles = nextProfiles;
    apiKeys.clear();
    for (const [k, v] of nextKeys) apiKeys.set(k, v);
    state.resetWebSearchCooldown?.();
    ctx.emit('web/providers-changed');

    const routes = [...currentProfiles.keys()];
    if (routes.length === 0) {
      if (registration) {
        registration();
        registration = undefined;
      }
    } else if (!registration) {
      registration = ctx.llm.registerAdapter(routes, adapter);
    } else {
      registration.replace(routes);
    }

    return {
      registeredRoutes: routes,
      skippedConflicts,
      modelCount: [...currentProfiles.values()].reduce(
        (sum, p) => sum + p.piProvider.getModels().length,
        0,
      ),
    };
  };

  // Return a category only. Never expose a provider URL, key or arbitrary
  // plugin text through the workbench's desktop IPC.
  state.workbenchModelSource = (selection) => {
    if (!selection?.provider || !selection.model) return;
    const alias = virtualAliases.get(`${selection.provider}/${selection.model}`) ?? virtualAliases.get(selection.model);
    const { provider, model } = alias ?? selection;
    const route = canonicalizeProviderId(provider);
    const profile = currentProfiles.get(route);
    if (!profile) return ctx.llm.listProviders().some(item => item.id === provider) ? 'independent' : undefined;
    if (!profile.modelDefaultContextWindows.has(model)) return;
    return profile.planProxyOrigin ? 'plan' : 'configured';
  };

  state.getProviderAuth = (providerId) => {
    if (typeof providerId !== 'string' || providerId.trim().length === 0) return null;
    const canonical = canonicalizeProviderId(providerId);
    if (!canonical) return null;
    const profile = currentProfiles.get(canonical);
    const apiKey = apiKeys.get(canonical) ?? '';
    if (!profile && !apiKey) return null;
    return {
      apiKey,
      baseURL: typeof profile?.baseURL === 'string' ? profile.baseURL : '',
      api: typeof profile?.api === 'string' ? profile.api : '',
    };
  };

  state.listCatalogModels = async (payload) => {
    const body = payload && typeof payload === 'object' ? payload : {};
    const providerId = typeof body.providerId === 'string' ? body.providerId.trim() : '';
    if (!providerId) {
      return { models: [] };
    }
    const { getBuiltinModels } = await loadPiAiRuntime();
    if (typeof getBuiltinModels !== 'function') {
      return { models: [] };
    }
    const rawModels = getBuiltinModels(providerId);
    const models = Array.isArray(rawModels)
      ? rawModels.map(formatCatalogModelSummary).filter(Boolean)
      : [];
    return { models };
  };

  state.resolveCatalogModels = async (payload) => {
    const { catalogIndex } = await loadPiAiRuntime();
    return resolveCatalogModelMetadataBatch(catalogIndex, payload);
  };

  state.testProviderConnection = async (payload, callerSignal) => {
    const body = payload && typeof payload === 'object' ? payload : {};
    const providerId = canonicalizeProviderId(String(body.provider || ''));
    const catalogProvider = typeof body.catalogProvider === 'string' && body.catalogProvider.trim().length > 0
      ? body.catalogProvider.trim()
      : undefined;
    const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : '';
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const rawBaseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim().length > 0
      ? body.baseUrl.trim()
      : undefined;
    if (!providerId || !modelId) {
      return { ok: false, message: 'Provider and model ID are required for connection test.' };
    }
    if (!apiKey) {
      return { ok: false, message: 'API key is required for connection test.' };
    }

    const { protocols, getBuiltinModel, catalogProviders } = await loadPiAiRuntime();
    let resolved;
    try {
      resolved = buildResolvedProfile(
        {
          id: providerId,
          displayName: providerId,
          ...(catalogProvider ? { catalogProvider } : {}),
          ...(rawBaseUrl ? { baseURL: rawBaseUrl } : {}),
          models: [{ id: modelId }],
        },
        protocols,
        getBuiltinModel,
        () => undefined,
        ctx,
        state,
        catalogProviders,
      );
    } catch (error) {
      return { ok: false, ...formatProviderProbeError(error, apiKey) };
    }

    if (resolved.piProvider.getModels().length === 0) {
      const label = catalogProvider ?? providerId;
      return {
        ok: false,
        message: `Model "${modelId}" is not in the built-in "${label}" catalog.`,
      };
    }

    const probeProfiles = new Map([[providerId, resolved]]);
    const probeAdapter = new PiAiAdapter({
      profiles: () => probeProfiles,
      resolveApiKey: async () => apiKey,
      auth: emptyAuth,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`Connection test timed out after ${CONNECTION_PROBE_TIMEOUT_MS}ms`));
    }, CONNECTION_PROBE_TIMEOUT_MS);
    const onCallerAbort = () => controller.abort(callerSignal?.reason ?? new Error('Connection test cancelled'));
    if (callerSignal) {
      if (callerSignal.aborted) {
        onCallerAbort();
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    let succeeded = false;
    try {
      const stream = probeAdapter.stream({
        provider: providerId,
        model: modelId,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        maxTokens: CONNECTION_PROBE_MAX_TOKENS,
        sessionId: `probe-${randomBytes(8).toString('hex')}`,
        signal: controller.signal,
      });
      for await (const chunk of stream) {
        if (chunk?.type === 'finish') {
          if (chunk.reason?.kind === 'error') {
            return { ok: false, ...formatProviderProbeError(chunk.reason.failure, apiKey) };
          }
          if (chunk.reason?.kind === 'aborted') {
            if (succeeded) return { ok: true };
            return {
              ok: false,
              ...formatProviderProbeError(
                chunk.reason.failure ?? new Error('Connection test timed out or was cancelled.'),
                apiKey,
              ),
            };
          }
          return { ok: true };
        }
        // Only content-bearing chunks confirm auth, endpoint, and routing succeeded;
        // ignore metadata such as `usage` (also emitted right before error `finish`).
        if (isProbeSuccessChunk(chunk)) {
          succeeded = true;
          controller.abort('probe-succeeded');
          return { ok: true };
        }
      }
      return { ok: false, message: 'Connection test stream ended without a response.' };
    } catch (error) {
      if (succeeded) {
        return { ok: true };
      }
      return { ok: false, ...formatProviderProbeError(error, apiKey) };
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };

  ctx.effect(() => () => {
    if (registration) {
      registration();
      registration = undefined;
    }
    state.syncProviders = null;
    state.listCatalogModels = null;
    state.resolveCatalogModels = null;
    state.testProviderConnection = null;
    state.getProviderAuth = null;
    state.workbenchModelSource = null;
    state.resolveSessionModelWindow = null;
    state.pluginsReady.modelBridge = false;
    state.hostIpcClient?.close();
  }, 'lobster-model-bridge cleanup');

  state.pluginsReady.modelBridge = true;
}
