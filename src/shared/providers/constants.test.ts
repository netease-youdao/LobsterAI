import { describe,expect, test } from 'vitest';

import {
  ApiFormat,
  OpenClawProviderId,
  ProviderName,
  ProviderRegistry,
} from './constants';

describe('ProviderName constants', () => {
  test('contains expected provider keys', () => {
    expect(ProviderName.OpenAI).toBe('openai');
    expect(ProviderName.DeepSeek).toBe('deepseek');
    expect(ProviderName.Custom).toBe('custom');
    expect(ProviderName.LobsteraiServer).toBe('lobsterai-server');
  });
});

describe('ProviderRegistry', () => {
  test('providerIds returns 22 providers (no custom)', () => {
    const ids = ProviderRegistry.providerIds;
    expect(ids.length).toBe(22);
    expect(ids).not.toContain(ProviderName.Custom);
    expect(ids).not.toContain(ProviderName.LobsteraiServer);
  });

  test('get returns definition for known provider', () => {
    const def = ProviderRegistry.get(ProviderName.OpenAI);
    expect(def).toBeDefined();
    expect(def!.id).toBe(ProviderName.OpenAI);
    expect(def!.defaultApiFormat).toBe(ApiFormat.OpenAI);
    expect(def!.region).toBe('global');
  });

  test('deepseek and xiaomi default to OpenAI-compatible endpoints', () => {
    const deepseek = ProviderRegistry.get(ProviderName.DeepSeek);
    expect(deepseek?.defaultApiFormat).toBe(ApiFormat.OpenAI);
    expect(deepseek?.defaultBaseUrl).toBe('https://api.deepseek.com');

    const xiaomi = ProviderRegistry.get(ProviderName.Xiaomi);
    expect(xiaomi?.defaultApiFormat).toBe(ApiFormat.OpenAI);
    expect(xiaomi?.defaultBaseUrl).toBe('https://api.xiaomimimo.com/v1/chat/completions');
  });

  test('moonshot defaults to Kimi K3 with the controlled model capabilities', () => {
    expect(ProviderRegistry.get(ProviderName.Moonshot)?.defaultModels[0]).toEqual({
      id: 'kimi-k3',
      name: 'Kimi K3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
    });
  });

  test('xiaomi defaults to MiMo V2.6 Pro with 1M context', () => {
    const xiaomi = ProviderRegistry.get(ProviderName.Xiaomi);
    expect(xiaomi?.defaultModels).toEqual([
      { id: 'mimo-v2.6-pro', name: 'MiMo V2.6 Pro', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'mimo-v2.5', name: 'MiMo V2.5', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
    ]);
  });

  test('builtin providers list their latest model first', () => {
    const firstModelIds = [
      ProviderName.DeepSeek,
      ProviderName.Moonshot,
      ProviderName.Qwen,
      ProviderName.Zhipu,
      ProviderName.Minimax,
      ProviderName.Xiaomi,
    ].map(providerName => ProviderRegistry.get(providerName)?.defaultModels[0]?.id);
    expect(firstModelIds).toEqual([
      'deepseek-v4-flash',
      'kimi-k3',
      'qwen3.8-max',
      'glm-5.3',
      'MiniMax-M3',
      'mimo-v2.6-pro',
    ]);
  });

  test('legacy models are not seeded as defaults but keep their capability metadata', () => {
    const legacyModels: Array<[string, string]> = [
      [ProviderName.DeepSeek, 'deepseek-reasoner'],
      [ProviderName.Moonshot, 'kimi-k2.5'],
      [ProviderName.Qwen, 'qwen3.6-plus'],
      [ProviderName.Qwen, 'qwen3.5-plus'],
      [ProviderName.Zhipu, 'glm-5'],
      [ProviderName.Zhipu, 'glm-4.7'],
      [ProviderName.Minimax, 'MiniMax-M2.5'],
      [ProviderName.Xiaomi, 'mimo-v2.5-pro'],
    ];

    for (const [providerName, modelId] of legacyModels) {
      const def = ProviderRegistry.get(providerName);
      expect(def?.defaultModels.map(model => model.id)).not.toContain(modelId);
      expect(def?.legacyModels?.map(model => model.id)).toContain(modelId);
    }
    expect(ProviderRegistry.getProviderModelContextWindow(ProviderName.Qwen, 'qwen3.6-plus')).toBe(1_000_000);
    expect(ProviderRegistry.getProviderModelContextWindow(ProviderName.Zhipu, 'glm-4.7')).toBe(204_800);
    expect(ProviderRegistry.getProviderModelSupportsThinking(ProviderName.Zhipu, 'glm-5')).toBe(true);
    expect(ProviderRegistry.getProviderModelSupportsImage(ProviderName.Moonshot, 'kimi-k2.5')).toBe(true);
    expect(ProviderRegistry.getKnownModelContextWindow('MiniMax-M2.5')).toBe(204_800);
  });

  test('minimax defaults to MiniMax M3 with 1M context first', () => {
    const minimax = ProviderRegistry.get(ProviderName.Minimax);
    expect(minimax?.defaultModels[0]).toMatchObject({
      id: 'MiniMax-M3',
      name: 'MiniMax M3',
      contextWindow: 1_000_000,
    });
  });

  test('deepseek v4 default models use 1M context', () => {
    const deepseek = ProviderRegistry.get(ProviderName.DeepSeek);
    expect(deepseek?.defaultModels.slice(0, 2)).toEqual([
      { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
    ]);
  });

  test('OpenAI defaults include the GPT-5.6 family with official context windows', () => {
    const openai = ProviderRegistry.get(ProviderName.OpenAI);
    expect(openai?.defaultModels.slice(0, 3)).toEqual([
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
      { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', supportsImage: true, supportsThinking: true, contextWindow: 1_050_000 },
    ]);
  });

  test('xAI defaults include Grok 4.5 with its official context window', () => {
    expect(ProviderRegistry.get(ProviderName.Xai)?.defaultModels[0]).toEqual({
      id: 'grok-4.5',
      name: 'Grok 4.5',
      supportsImage: true,
      supportsThinking: true,
      contextWindow: 500_000,
    });
  });

  test('get returns undefined for unknown provider', () => {
    expect(ProviderRegistry.get('nonexistent')).toBeUndefined();
    expect(ProviderRegistry.get(ProviderName.Custom)).toBeUndefined();
  });

  test('resolveModelSupportsImage repairs known provider model metadata', () => {
    expect(ProviderRegistry.resolveModelSupportsImage(ProviderName.Qwen, 'qwen3.6-plus', false)).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsImage(ProviderName.Zhipu, 'glm-5.1', true)).toBe(false);
  });

  test('resolveModelSupportsImage upgrades custom providers for globally known vision models', () => {
    expect(ProviderRegistry.resolveModelSupportsImage('custom_0', 'qwen3.6-plus', false)).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsImage('custom_0', 'unknown-model', false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsImage('custom_0', 'unknown-model', true)).toBe(true);
  });

  test('explicit capability overrides beat provider presets and known models', () => {
    expect(ProviderRegistry.resolveModelSupportsImage(ProviderName.Zhipu, 'glm-5.1', true, true)).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsImage(ProviderName.Qwen, 'qwen3.6-plus', true, false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsImage('custom_0', 'qwen3.6-plus', true, false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsThinking(ProviderName.Xiaomi, 'mimo-v2.6-pro', true, false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsThinking(ProviderName.Xiaomi, 'mimo-v2.6-pro', false)).toBe(true);
  });

  test('qwen maps to the API-key provider instead of the OAuth alias', () => {
    expect(ProviderRegistry.getOpenClawProviderId(ProviderName.Qwen)).toBe(OpenClawProviderId.Qwen);
    expect(OpenClawProviderId.Qwen).toBe('qwen');
  });

  test('minimax exposes a distinct OpenClaw portal provider id for OAuth mode', () => {
    expect(ProviderRegistry.getOpenClawProviderId(ProviderName.Minimax)).toBe(OpenClawProviderId.Minimax);
    expect(OpenClawProviderId.Minimax).toBe('minimax');
    expect(OpenClawProviderId.MinimaxPortal).toBe('minimax-portal');
  });

  test('resolveModelSupportsThinking preserves known reasoning model metadata', () => {
    const knownReasoningModels: Array<[string, string]> = [
      [ProviderName.DeepSeek, 'deepseek-v4-pro'],
      [ProviderName.DeepSeek, 'deepseek-v4-flash'],
      [ProviderName.DeepSeek, 'deepseek-reasoner'],
      [ProviderName.Moonshot, 'kimi-k2.6'],
      [ProviderName.Moonshot, 'kimi-k2.5'],
      [ProviderName.Moonshot, 'kimi-k3'],
      [ProviderName.Moonshot, 'kimi-for-coding'],
      [ProviderName.Zhipu, 'glm-5.1'],
      [ProviderName.Zhipu, 'glm-5'],
      [ProviderName.Zhipu, 'glm-4.7'],
      [ProviderName.Minimax, 'MiniMax-M3'],
      [ProviderName.Volcengine, 'doubao-seed-2-0-pro-260215'],
      [ProviderName.Volcengine, 'ark-code-latest'],
      [ProviderName.Volcengine, 'doubao-seed-2-0-lite-260215'],
      [ProviderName.Volcengine, 'doubao-seed-2-0-mini-260215'],
      [ProviderName.Youdaozhiyun, 'deepseek-reasoner'],
      [ProviderName.Qianfan, 'glm-5.1'],
      [ProviderName.Qianfan, 'deepseek-v4-flash'],
      [ProviderName.Xiaomi, 'mimo-v2.5-pro'],
      [ProviderName.Xiaomi, 'mimo-v2.5'],
      [ProviderName.OpenAI, 'gpt-5.4'],
      [ProviderName.OpenAI, 'gpt-5.5'],
      [ProviderName.OpenAI, 'gpt-5.6-sol'],
      [ProviderName.OpenAI, 'gpt-5.6-terra'],
      [ProviderName.OpenAI, 'gpt-5.6-luna'],
      [ProviderName.Xai, 'grok-4.5'],
      [ProviderName.Gemini, 'gemini-3.1-pro-preview'],
      [ProviderName.Anthropic, 'claude-opus-4-7'],
      [ProviderName.OpenRouter, 'openai/gpt-5.5'],
    ];
    for (const [providerName, modelId] of knownReasoningModels) {
      expect(ProviderRegistry.resolveModelSupportsThinking(providerName, modelId, false)).toBe(true);
    }

    expect(ProviderRegistry.resolveModelSupportsThinking(ProviderName.Qwen, 'qwen3.6-plus', false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsThinking(ProviderName.Qwen, 'qwen3.5-plus', false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsThinking(ProviderName.Minimax, 'MiniMax-M2.7', false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsThinking(ProviderName.Minimax, 'MiniMax-M2.5', false)).toBe(false);
    // Custom providers upgrade globally known reasoning models unless explicitly overridden.
    expect(ProviderRegistry.resolveModelSupportsThinking('custom_0', 'glm-5.1', false)).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsThinking('custom_0', 'glm-5.1', false, false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsThinking('custom_0', 'anthropic/claude-sonnet-4.6', false)).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsImage('custom_0', 'anthropic/claude-sonnet-4.6', false)).toBe(true);
    expect(ProviderRegistry.resolveModelContextWindow('custom_0', 'Pro/deepseek-ai/DeepSeek-V4-Pro')).toBe(1_000_000);
    expect(ProviderRegistry.resolveModelSupportsThinking('custom_0', 'Pro/deepseek-ai/DeepSeek-V4-Pro', false)).toBe(true);
    expect(ProviderRegistry.resolveModelMaxTokens('custom_0', 'moonshotai/kimi-k3')).toBe(1_048_576);
    expect(ProviderRegistry.resolveModelSupportsThinking('lobsterai-server', 'glm-5.1-YoudaoInner', false)).toBe(false);
    expect(ProviderRegistry.resolveModelSupportsThinking('lobsterai-server', 'glm-5.1-YoudaoInner', true)).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsThinking('custom_0', 'unknown-model', true)).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsThinking('custom_0', 'unknown-model', false)).toBe(false);
  });

  test('resolveModelContextWindow fills known defaults without overriding user values', () => {
    expect(ProviderRegistry.resolveModelContextWindow(ProviderName.DeepSeek, 'deepseek-v4-flash')).toBe(1_000_000);
    expect(ProviderRegistry.resolveModelContextWindow('custom_0', 'deepseek-v4-pro')).toBe(1_000_000);
    expect(ProviderRegistry.resolveModelContextWindow(ProviderName.DeepSeek, 'deepseek-v4-pro', 200_000)).toBe(200_000);
    expect(ProviderRegistry.resolveModelContextWindow(ProviderName.OpenAI, 'gpt-5.6-sol')).toBe(1_050_000);
    expect(ProviderRegistry.resolveModelContextWindow(ProviderName.Xai, 'grok-4.5')).toBe(500_000);
  });

  test('resolves Kimi K3 video and output token metadata', () => {
    expect(ProviderRegistry.resolveModelSupportsVideo(ProviderName.Moonshot, 'kimi-k3')).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsVideo('custom_0', 'kimi-k3')).toBe(true);
    expect(ProviderRegistry.resolveModelSupportsVideo('custom_0', 'unknown-model')).toBe(false);
    expect(ProviderRegistry.resolveModelMaxTokens(ProviderName.Moonshot, 'kimi-k3')).toBe(1_048_576);
    expect(ProviderRegistry.resolveModelMaxTokens(ProviderName.Moonshot, 'kimi-k3', 4_096)).toBe(4_096);
  });

  test('supportsCodingPlan is true for moonshot, qwen, zhipu, volcengine, qianfan, xiaomi', () => {
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.Moonshot)).toBe(true);
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.Qwen)).toBe(true);
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.Zhipu)).toBe(true);
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.Volcengine)).toBe(true);
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.Qianfan)).toBe(true);
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.Xiaomi)).toBe(true);
  });

  test('supportsCodingPlan is false for others', () => {
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.OpenAI)).toBe(false);
    expect(ProviderRegistry.supportsCodingPlan(ProviderName.DeepSeek)).toBe(false);
    expect(ProviderRegistry.supportsCodingPlan('unknown')).toBe(false);
  });

  test('idsByRegion china returns 12 providers', () => {
    const china = ProviderRegistry.idsByRegion('china');
    expect(china.length).toBe(12);
    expect(china).toContain(ProviderName.DeepSeek);
    expect(china).toContain(ProviderName.Qianfan);
    expect(china).toContain(ProviderName.Ollama);
    expect(china).not.toContain(ProviderName.OpenAI);
  });

  test('idsByRegion global returns 10 providers', () => {
    const global = ProviderRegistry.idsByRegion('global');
    expect(global.length).toBe(10);
    expect(global).toContain(ProviderName.OpenAI);
    expect(global).toContain(ProviderName.Gemini);
    expect(global).toContain(ProviderName.Xai);
    expect(global).toContain(ProviderName.Anthropic);
    expect(global).toContain(ProviderName.OpenRouter);
    expect(global).toContain(ProviderName.TrustedRouter);
    expect(global).toContain(ProviderName.Nvidia);
    expect(global).toContain(ProviderName.OpenCode);
    expect(global).toContain(ProviderName.OpenCodeGo);
    expect(global).toContain(ProviderName.Copilot);
  });

  test('xai is visible in both zh and en locales and ordered right after gemini', () => {
    expect(ProviderRegistry.idsByRegion('china')).not.toContain(ProviderName.Xai);
    const zh = ProviderRegistry.idsForZhLocale();
    const en = ProviderRegistry.idsForEnLocale();
    expect(zh[zh.indexOf(ProviderName.Gemini) + 1]).toBe(ProviderName.Xai);
    expect(en[en.indexOf(ProviderName.Gemini) + 1]).toBe(ProviderName.Xai);
  });

  test('idsForZhLocale shows the same provider set as idsForEnLocale with global providers after xiaomi', () => {
    const zh = ProviderRegistry.idsForZhLocale();
    const en = ProviderRegistry.idsForEnLocale();
    expect(new Set(zh)).toEqual(new Set(en));
    expect(new Set(zh).size).toBe(zh.length);
    expect(zh[0]).toBe(ProviderName.DeepSeek);

    const xiaomiIdx = zh.indexOf(ProviderName.Xiaomi);
    expect(zh.slice(xiaomiIdx + 1)).toEqual([
      ProviderName.OpenAI,
      ProviderName.Anthropic,
      ProviderName.Gemini,
      ProviderName.Xai,
      ProviderName.Copilot,
      ProviderName.OpenRouter,
      ProviderName.TrustedRouter,
      ProviderName.Nvidia,
      ProviderName.OpenCode,
      ProviderName.OpenCodeGo,
      ProviderName.Ollama,
      ProviderName.LmStudio,
    ]);
    expect(zh).not.toContain(ProviderName.Custom);
  });

  test('idsForEnLocale starts with EN_PRIORITY providers in order', () => {
    const en = ProviderRegistry.idsForEnLocale();
    expect(en[0]).toBe(ProviderName.OpenAI);
    expect(en[1]).toBe(ProviderName.Anthropic);
    expect(en[2]).toBe(ProviderName.Gemini);
  });

  test('idsForEnLocale puts lm-studio at end', () => {
    const en = ProviderRegistry.idsForEnLocale();
    expect(en[en.length - 1]).toBe(ProviderName.LmStudio);
    expect(en).not.toContain(ProviderName.Custom);
  });

  test('idsForEnLocale has no duplicates', () => {
    const en = ProviderRegistry.idsForEnLocale();
    expect(new Set(en).size).toBe(en.length);
  });

  test('every non-catalog-routed definition has non-empty defaultBaseUrl and catalog-routed definitions declare catalogProvider', () => {
    for (const id of ProviderRegistry.providerIds) {
      const def = ProviderRegistry.get(id)!;
      if (def.catalogRouted) {
        expect(def.catalogProvider?.length ?? 0).toBeGreaterThan(0);
      } else {
        expect(def.defaultBaseUrl.length).toBeGreaterThan(0);
      }
    }
  });

  test('trustedrouter keeps its own engine provider id, endpoints, and keyless model listing', () => {
    // Sharing another gateway's id would merge both providers' models under one base URL and key.
    const ids = ProviderRegistry.providerIds.map(id => ProviderRegistry.getOpenClawProviderId(id));
    expect(ids.filter(id => id === 'trustedrouter')).toHaveLength(1);
    expect(ProviderRegistry.getOpenClawProviderId(ProviderName.TrustedRouter)).toBe('trustedrouter');

    expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.TrustedRouter, 'openai')).toBe('https://api.trustedrouter.com/v1');
    expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.TrustedRouter, 'anthropic')).toBe('https://api.trustedrouter.com');

    const listUrl = 'https://api.trustedrouter.com/v1/models?output_modalities=text';
    expect(ProviderRegistry.getPublicModelListUrl(ProviderName.TrustedRouter, 'https://api.trustedrouter.com/v1')).toBe(listUrl);
    expect(ProviderRegistry.getPublicModelListUrl(ProviderName.TrustedRouter, 'https://relay.example.com/v1')).toBeUndefined();
    expect(ProviderRegistry.getPublicModelListUrl(ProviderName.TrustedRouter, '')).toBeUndefined();
    expect(ProviderRegistry.getPublicModelListUrl(ProviderName.OpenRouter, 'https://api.trustedrouter.com/v1')).toBeUndefined();

    expect(ProviderRegistry.getDefaultHeaders(ProviderName.TrustedRouter)).toEqual({ 'X-Title': 'LobsterAI' });
    expect(ProviderRegistry.getDefaultHeaders(ProviderName.OpenRouter)).toEqual({});
    expect(ProviderRegistry.getDefaultHeaders('custom_0')).toEqual({});

    // Its limits apply to its own models only, never to another provider's fallback lookup.
    expect(ProviderRegistry.resolveModelContextWindow(ProviderName.TrustedRouter, 'google/gemini-4-neon')).toBe(1_048_576);
    expect(ProviderRegistry.resolveModelContextWindow('custom_0', 'google/gemini-4-neon')).toBeUndefined();
  });

  test('exposes catalogProvider/catalogRouted metadata without polluting cross-provider fallback indexes', () => {
    expect(ProviderRegistry.getCatalogProvider(ProviderName.Nvidia)).toBe('nvidia');
    expect(ProviderRegistry.isCatalogRouted(ProviderName.Nvidia)).toBe(false);
    expect(ProviderRegistry.getCatalogProvider(ProviderName.OpenCode)).toBe('opencode');
    expect(ProviderRegistry.isCatalogRouted(ProviderName.OpenCode)).toBe(true);
    expect(ProviderRegistry.getCatalogProvider(ProviderName.OpenCodeGo)).toBe('opencode-go');
    expect(ProviderRegistry.isCatalogRouted(ProviderName.OpenCodeGo)).toBe(true);
    expect(ProviderRegistry.isCatalogRouted(ProviderName.OpenAI)).toBe(false);

    // OpenCode / OpenCode Go models must not leak into cross-provider fallback maps.
    expect(ProviderRegistry.resolveModelContextWindow('custom_0', 'deepseek-v4.1-flash-free')).toBeUndefined();
    expect(ProviderRegistry.resolveModelContextWindow('custom_0', 'gemini-4-neon')).toBeUndefined();
    expect(ProviderRegistry.resolveModelSupportsImage('custom_0', 'deepseek-v4.1-flash-free')).toBe(false);
    expect(ProviderRegistry.resolveModelMaxTokens(ProviderName.DeepSeek, 'deepseek-v4-pro')).toBeUndefined();
    // Provider-scoped lookups for catalog-routed defaults still work.
    expect(ProviderRegistry.resolveModelContextWindow(ProviderName.OpenCode, 'deepseek-v4.1-flash-free')).toBe(200_000);
    expect(ProviderRegistry.resolveModelSupportsImage(ProviderName.OpenCode, 'deepseek-v4.1-flash-free')).toBe(true);
  });

  test('every definition has valid ApiFormat', () => {
    const validFormats = new Set([ApiFormat.OpenAI, ApiFormat.Anthropic, ApiFormat.Gemini]);
    for (const id of ProviderRegistry.providerIds) {
      const def = ProviderRegistry.get(id)!;
      expect(validFormats.has(def.defaultApiFormat)).toBe(true);
    }
  });

  describe('getCodingPlanUrl', () => {
    test('returns anthropic endpoint for coding-plan-supported providers', () => {
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Moonshot, 'anthropic')).toBe('https://api.kimi.com/coding');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Qwen, 'anthropic')).toBe('https://coding.dashscope.aliyuncs.com/apps/anthropic');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Zhipu, 'anthropic')).toBe('https://open.bigmodel.cn/api/anthropic');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Volcengine, 'anthropic')).toBe('https://ark.cn-beijing.volces.com/api/coding');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Xiaomi, 'anthropic')).toBe('https://token-plan-cn.xiaomimimo.com/anthropic');
    });

    test('returns openai endpoint for coding-plan-supported providers', () => {
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Moonshot, 'openai')).toBe('https://api.kimi.com/coding/v1');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Qwen, 'openai')).toBe('https://coding.dashscope.aliyuncs.com/v1');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Zhipu, 'openai')).toBe('https://open.bigmodel.cn/api/coding/paas/v4');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Volcengine, 'openai')).toBe('https://ark.cn-beijing.volces.com/api/coding/v3');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Qianfan, 'openai')).toBe('https://qianfan.baidubce.com/v2/coding/chat/completions');
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.Xiaomi, 'openai')).toBe('https://token-plan-cn.xiaomimimo.com/v1');
    });

    test('returns undefined for providers that do not support codingPlan', () => {
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.OpenAI, 'openai')).toBeUndefined();
      expect(ProviderRegistry.getCodingPlanUrl(ProviderName.DeepSeek, 'anthropic')).toBeUndefined();
      expect(ProviderRegistry.getCodingPlanUrl('unknown', 'anthropic')).toBeUndefined();
    });
  });

  describe('getSwitchableBaseUrl', () => {
    test('returns anthropic url for providers with switchableBaseUrls', () => {
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.DeepSeek, 'anthropic')).toBe('https://api.deepseek.com/anthropic');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Moonshot, 'anthropic')).toBe('https://api.moonshot.cn/anthropic');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Zhipu, 'anthropic')).toBe('https://open.bigmodel.cn/api/anthropic');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Minimax, 'anthropic')).toBe('https://api.minimaxi.com/anthropic');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Qwen, 'anthropic')).toBe('https://dashscope.aliyuncs.com/apps/anthropic');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Ollama, 'anthropic')).toBe('http://localhost:11434');
    });

    test('returns openai url for providers with switchableBaseUrls', () => {
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.DeepSeek, 'openai')).toBe('https://api.deepseek.com');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Moonshot, 'openai')).toBe('https://api.moonshot.cn/v1');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Zhipu, 'openai')).toBe('https://open.bigmodel.cn/api/paas/v4');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Minimax, 'openai')).toBe('https://api.minimaxi.com/v1');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Qwen, 'openai')).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Ollama, 'openai')).toBe('http://localhost:11434/v1');
    });

    test('returns undefined for providers without switchableBaseUrls', () => {
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.OpenAI, 'openai')).toBeUndefined();
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Anthropic, 'anthropic')).toBeUndefined();
      expect(ProviderRegistry.getSwitchableBaseUrl(ProviderName.Gemini, 'openai')).toBeUndefined();
      expect(ProviderRegistry.getSwitchableBaseUrl('unknown', 'anthropic')).toBeUndefined();
    });
  });
});
