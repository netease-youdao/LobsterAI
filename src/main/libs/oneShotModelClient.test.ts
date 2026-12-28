import { beforeEach, describe, expect, test, vi } from 'vitest';

import { ModelPresetId, modelPresetModelId } from '../../shared/modelPresets/constants';
import { ApiFormat, OpenClawApi, ProviderName } from '../../shared/providers';

const mocks = vi.hoisted(() => ({
  resolveRawApiConfig: vi.fn(),
  buildProviderSelection: vi.fn(),
}));
vi.mock('./claudeSettings', () => ({ resolveRawApiConfig: mocks.resolveRawApiConfig }));
vi.mock('./providerSelection', async (importOriginal) => ({
  ...await importOriginal<typeof import('./providerSelection')>(),
  buildProviderSelection: mocks.buildProviderSelection,
}));

import {
  buildOneShotHttpRequest,
  type OneShotTarget,
  OneShotTargetError,
  readOneShotStreamEvent,
  resolveOneShotPreset,
  resolveOneShotTarget,
  toOneShotTarget,
} from './oneShotModelClient';

const selection = (api: string, apiKey: string | undefined, baseUrl = 'https://api.example.com/v1') => ({
  sessionModelId: 'test-model',
  providerConfig: {
    baseUrl,
    api,
    ...(apiKey !== undefined ? { apiKey } : {}),
    auth: 'api-key',
    models: [{ id: 'test-model', name: 'Test', api, input: ['text'] }],
  },
}) as never;

const request = {
  system: 'Be brief.',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  maxTokens: 2048,
};

const target = (api: OpenClawApi, overrides: Partial<OneShotTarget> = {}): OneShotTarget => ({
  api,
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'test-model',
  providerName: 'custom_0',
  ...overrides,
});

const bodyOf = (init: RequestInit) => JSON.parse(init.body as string);

describe('toOneShotTarget', () => {
  test('uses the provider key for regular providers', () => {
    expect(toOneShotTarget({
      selection: selection(OpenClawApi.OpenAICompletions, '${LOBSTER_APIKEY_CUSTOM_0}', 'https://api.example.com/v1/'),
      providerName: 'custom_0',
      apiKey: 'sk-real',
      proxyToken: 'proxy-token',
    })).toEqual({
      target: {
        api: OpenClawApi.OpenAICompletions,
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-real',
        model: 'test-model',
        providerName: 'custom_0',
      },
    });
  });

  test('uses the loopback proxy token for proxied providers', () => {
    const resolution = toOneShotTarget({
      selection: selection(OpenClawApi.OpenAICompletions, '${LOBSTER_PROXY_TOKEN}', 'http://127.0.0.1:4100/v1/copilot'),
      providerName: ProviderName.Copilot,
      apiKey: 'stale-key',
      proxyToken: 'proxy-token',
    });
    expect(resolution).toMatchObject({ target: { apiKey: 'proxy-token', baseUrl: 'http://127.0.0.1:4100/v1/copilot' } });
  });

  test('rewrites remote baseUrl to loopback proxy for proxy-backed providers and never sends loopback secrets remotely', () => {
    const lobster = toOneShotTarget({
      selection: selection(OpenClawApi.OpenAICompletions, '${LOBSTER_PROXY_TOKEN}', 'https://lobsterai-server.youdao.com/api/proxy/v1'),
      providerName: ProviderName.LobsteraiServer,
      apiKey: 'real-jwt',
      proxyToken: 'loopback-secret',
      proxyBaseUrl: 'http://127.0.0.1:45555',
    });
    expect(lobster).toMatchObject({
      target: {
        apiKey: 'loopback-secret',
        baseUrl: 'http://127.0.0.1:45555/v1/lobsterai-server',
      },
    });

    const copilot = toOneShotTarget({
      selection: selection(OpenClawApi.OpenAICompletions, '${LOBSTER_PROXY_TOKEN}', 'https://api.individual.githubcopilot.com'),
      providerName: ProviderName.Copilot,
      apiKey: 'sk-lobsterai-local',
      proxyToken: 'loopback-secret',
      proxyBaseUrl: 'http://127.0.0.1:45555',
    });
    expect(copilot).toMatchObject({
      target: {
        apiKey: 'loopback-secret',
        baseUrl: 'http://127.0.0.1:45555/v1/github-copilot',
      },
    });

    const codex = toOneShotTarget({
      selection: selection(OpenClawApi.OpenAIResponses, '${LOBSTER_PROXY_TOKEN}', 'https://api.openai.com/v1'),
      providerName: ProviderName.OpenAI,
      authType: 'oauth',
      apiKey: '',
      proxyToken: 'loopback-secret',
      proxyBaseUrl: 'http://127.0.0.1:45555',
    });
    expect(codex).toMatchObject({
      target: {
        api: OpenClawApi.OpenAICodexResponses,
        apiKey: 'loopback-secret',
        baseUrl: 'http://127.0.0.1:45555/v1/openai-codex',
      },
    });

    const xai = toOneShotTarget({
      selection: selection(OpenClawApi.OpenAICompletions, '${LOBSTER_PROXY_TOKEN}', 'https://api.x.ai/v1'),
      providerName: ProviderName.Xai,
      authType: 'oauth',
      apiKey: '',
      proxyToken: 'loopback-secret',
      proxyBaseUrl: 'http://127.0.0.1:45555',
    });
    expect(xai).toMatchObject({
      target: {
        api: OpenClawApi.OpenAICompletions,
        apiKey: 'loopback-secret',
        baseUrl: 'http://127.0.0.1:45555/v1/xai-oauth',
      },
    });

    expect(toOneShotTarget({
      selection: selection(OpenClawApi.OpenAICompletions, '${LOBSTER_PROXY_TOKEN}', 'https://lobsterai-server.youdao.com/api/proxy/v1'),
      providerName: ProviderName.LobsteraiServer,
      apiKey: 'real-jwt',
      proxyToken: 'loopback-secret',
      proxyBaseUrl: null,
    })).toEqual({
      error: OneShotTargetError.UnsupportedModel,
      detail: 'proxy-unavailable',
    });

    expect(toOneShotTarget({
      selection: selection(OpenClawApi.OpenAIResponses, '${LOBSTER_PROXY_TOKEN}', 'https://api.openai.com/v1'),
      providerName: ProviderName.OpenAI,
      authType: 'oauth',
      apiKey: '',
      proxyToken: 'loopback-secret',
      proxyBaseUrl: null,
    })).toEqual({
      error: OneShotTargetError.UnsupportedModel,
      detail: 'proxy-unavailable',
    });
  });

  test('rejects transports and OAuth routes it cannot call', () => {
    expect(toOneShotTarget({
      selection: selection(OpenClawApi.OpenAIChatGPTResponses, undefined),
      providerName: ProviderName.OpenAI,
      apiKey: '',
      proxyToken: null,
    })).toMatchObject({ error: OneShotTargetError.UnsupportedModel });
    expect(toOneShotTarget({
      selection: selection(OpenClawApi.OpenAIResponses, undefined),
      providerName: ProviderName.Xai,
      apiKey: '',
      proxyToken: null,
    })).toMatchObject({ error: OneShotTargetError.UnsupportedModel });
    expect(toOneShotTarget({
      selection: selection(OpenClawApi.OpenAICompletions, '${LOBSTER_APIKEY_OPENCODE}', ''),
      providerName: ProviderName.OpenCode,
      apiKey: 'oc-key',
      proxyToken: null,
    })).toEqual({
      error: OneShotTargetError.UnsupportedModel,
      detail: 'catalog-routed',
    });
  });
});

describe('resolveOneShotTarget', () => {
  beforeEach(() => {
    mocks.resolveRawApiConfig.mockReset();
    mocks.buildProviderSelection.mockReset();
  });

  test('builds the selection from the raw default model', () => {
    mocks.resolveRawApiConfig.mockReturnValue({
      config: { apiKey: 'sk-real', baseURL: 'https://gw.example.com/v1', model: ' gpt-5.5 ', apiType: 'openai' },
      providerMetadata: { providerName: 'custom_0', codingPlanEnabled: false, openaiApiMode: 'responses' },
    });
    mocks.buildProviderSelection.mockReturnValue(selection(OpenClawApi.OpenAIResponses, '${LOBSTER_APIKEY_CUSTOM_0}'));

    const resolution = resolveOneShotTarget({
      getProxyToken: () => 'proxy-token',
      getProxyBaseUrl: () => 'http://127.0.0.1:45555',
    });

    expect(mocks.buildProviderSelection).toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'gpt-5.5',
      apiType: 'openai',
      openaiApiMode: 'responses',
      providerName: 'custom_0',
      proxyBaseUrl: 'http://127.0.0.1:45555',
    }));
    expect(resolution).toMatchObject({ target: { api: OpenClawApi.OpenAIResponses, apiKey: 'sk-real' } });
  });

  test('reports a missing model', () => {
    mocks.resolveRawApiConfig.mockReturnValue({ config: null, error: 'Application config not found.' });
    expect(resolveOneShotTarget({ getProxyToken: () => null })).toEqual({
      error: OneShotTargetError.NoModel,
      detail: 'Application config not found.',
    });
    expect(mocks.buildProviderSelection).not.toHaveBeenCalled();
  });
});

describe('resolveOneShotPreset', () => {
  test.each([
    [ModelPresetId.Balanced, ApiFormat.OpenAI, OpenClawApi.OpenAICompletions],
    [ModelPresetId.Ultimate, ApiFormat.Anthropic, OpenClawApi.AnthropicMessages],
  ])('resolves %s and uses the returned protocol without changing proxy credentials', async (presetId, apiFormat, api) => {
    const initial = target(OpenClawApi.OpenAICompletions, {
      providerName: ProviderName.LobsteraiServer, model: modelPresetModelId(presetId as ModelPresetId),
    });
    const resolve = vi.fn().mockResolvedValue({ modelId: 'resolved-model', apiFormat });
    const signal = new AbortController().signal;
    const resolved = await resolveOneShotPreset(initial, resolve, signal);
    expect(resolve).toHaveBeenCalledWith(presetId, signal);
    expect(resolved).toEqual({ ...initial, model: 'resolved-model', api });
    const requestBody = bodyOf(buildOneShotHttpRequest(resolved, request).init);
    expect(requestBody.model).toBe('resolved-model');
  });

  test('leaves concrete models and similarly named custom models unchanged', async () => {
    const resolve = vi.fn();
    for (const initial of [target(OpenClawApi.OpenAICompletions, { providerName: ProviderName.LobsteraiServer }),
      target(OpenClawApi.OpenAICompletions, { model: modelPresetModelId(ModelPresetId.Balanced) })]) {
      expect(await resolveOneShotPreset(initial, resolve, new AbortController().signal)).toBe(initial);
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  test.each([
    { modelId: modelPresetModelId(ModelPresetId.Ultimate), apiFormat: ApiFormat.OpenAI },
    { modelId: '', apiFormat: ApiFormat.OpenAI },
    { modelId: 'resolved-model', apiFormat: ApiFormat.Gemini },
    { modelId: 'resolved-model', apiFormat: ApiFormat.OpenAI, accessible: false },
  ])('rejects invalid resolutions instead of sending an alias', async model => {
    await expect(resolveOneShotPreset(target(OpenClawApi.OpenAICompletions, {
      providerName: ProviderName.LobsteraiServer, model: modelPresetModelId(ModelPresetId.Balanced),
    }), vi.fn().mockResolvedValue(model), new AbortController().signal)).rejects.toThrow(OneShotTargetError.UnsupportedModel);
  });
});

describe('buildOneShotHttpRequest', () => {
  test('anthropic messages', () => {
    const { url, init } = buildOneShotHttpRequest(target(OpenClawApi.AnthropicMessages, { baseUrl: 'https://api.example.com' }), request);
    expect(url).toBe('https://api.example.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'sk-test', 'anthropic-version': '2023-06-01' });
    expect(bodyOf(init)).toEqual({
      model: 'test-model',
      max_tokens: 2048,
      system: 'Be brief.',
      messages: [{ role: 'user', content: 'Hello' }],
      stream: true,
    });
  });

  test('openai chat completions', () => {
    const { url, init } = buildOneShotHttpRequest(target(OpenClawApi.OpenAICompletions), request);
    expect(url).toBe('https://api.example.com/v1/chat/completions');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-test' });
    expect(bodyOf(init)).toEqual({
      model: 'test-model',
      messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello' }],
      max_tokens: 2048,
      stream: true,
    });
  });

  test('sends the app title to TrustedRouter and to no other provider', () => {
    for (const api of [OpenClawApi.OpenAICompletions, OpenClawApi.OpenAIResponses, OpenClawApi.AnthropicMessages]) {
      const trustedRouter = buildOneShotHttpRequest(target(api, { providerName: ProviderName.TrustedRouter }), request);
      expect(trustedRouter.init.headers).toMatchObject({ 'X-Title': 'LobsterAI' });
      const openRouter = buildOneShotHttpRequest(target(api, { providerName: ProviderName.OpenRouter }), request);
      expect(openRouter.init.headers).not.toHaveProperty('X-Title');
    }
  });

  test('uses max_completion_tokens for OpenAI reasoning models only', () => {
    const openAI = buildOneShotHttpRequest(target(OpenClawApi.OpenAICompletions, { providerName: ProviderName.OpenAI, model: 'gpt-5.5' }), request);
    expect(bodyOf(openAI.init)).toMatchObject({ max_completion_tokens: 2048 });
    expect(bodyOf(openAI.init)).not.toHaveProperty('max_tokens');
    const openAIGpt6 = buildOneShotHttpRequest(target(OpenClawApi.OpenAICompletions, { providerName: ProviderName.OpenAI, model: 'gpt-6-astra' }), request);
    expect(bodyOf(openAIGpt6.init)).toMatchObject({ max_completion_tokens: 2048 });
    const other = buildOneShotHttpRequest(target(OpenClawApi.OpenAICompletions, { model: 'gpt-5.5' }), request);
    expect(bodyOf(other.init)).toMatchObject({ max_tokens: 2048 });
  });

  test('openai chat completions avoids duplicating /chat/completions suffix', () => {
    const { url } = buildOneShotHttpRequest(target(OpenClawApi.OpenAICompletions, {
      baseUrl: 'https://openapi.youdao.com/llmgateway/api/v1/chat/completions/',
      providerName: ProviderName.Youdaozhiyun,
    }), request);
    expect(url).toBe('https://openapi.youdao.com/llmgateway/api/v1/chat/completions');
  });

  test('openai responses', () => {
    const { url, init } = buildOneShotHttpRequest(target(OpenClawApi.OpenAIResponses), request);
    expect(url).toBe('https://api.example.com/v1/responses');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-test' });
    expect(bodyOf(init)).toEqual({
      model: 'test-model',
      input: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hello' }],
      max_output_tokens: 2048,
      stream: true,
    });
  });

  test('openai responses avoids duplicating /responses suffix', () => {
    const { url } = buildOneShotHttpRequest(target(OpenClawApi.OpenAIResponses, {
      baseUrl: 'https://gw.example.com/v1/responses/',
    }), request);
    expect(url).toBe('https://gw.example.com/v1/responses');
  });

  test('openai codex responses sends instructions, store=false, structured input, and omits max_output_tokens', () => {
    const { url, init } = buildOneShotHttpRequest(
      target(OpenClawApi.OpenAICodexResponses, {
        baseUrl: 'http://127.0.0.1:45555/v1/openai-codex',
        apiKey: 'loopback-secret',
        model: 'gpt-6-astra',
        providerName: ProviderName.OpenAI,
      }),
      {
        ...request,
        messages: [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi there' },
          { role: 'user', content: 'Polish this' },
        ],
      },
    );
    expect(url).toBe('http://127.0.0.1:45555/v1/openai-codex/responses');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer loopback-secret',
      Accept: 'text/event-stream',
      'OpenAI-Beta': 'responses=experimental',
      originator: 'pi',
    });
    const body = bodyOf(init);
    expect(body).toEqual({
      model: 'gpt-6-astra',
      store: false,
      stream: true,
      instructions: 'Be brief.',
      input: [
        { role: 'user', content: [{ type: 'input_text', text: 'Hello' }] },
        {
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'Hi there', annotations: [] }],
        },
        { role: 'user', content: [{ type: 'input_text', text: 'Polish this' }] },
      ],
    });
    expect(body).not.toHaveProperty('max_output_tokens');

    const fast = buildOneShotHttpRequest(
      target(OpenClawApi.OpenAICodexResponses, {
        baseUrl: 'http://127.0.0.1:45555/v1/openai-codex',
        apiKey: 'loopback-secret',
        model: 'gpt-6-astra',
        providerName: ProviderName.OpenAI,
      }),
      { ...request, lowLatency: true },
    );
    expect(bodyOf(fast.init)).toMatchObject({
      reasoning: { effort: 'low' },
      text: { verbosity: 'low' },
    });
  });

  test('gemini generateContent', () => {
    const { url, init } = buildOneShotHttpRequest(
      target(OpenClawApi.GoogleGenerativeAI, { baseUrl: 'https://relay.example.com/v1beta', model: 'gemini-3-pro' }),
      { ...request, messages: [...request.messages, { role: 'assistant', content: 'Hi' }] },
    );
    expect(url).toBe('https://relay.example.com/v1beta/models/gemini-3-pro:streamGenerateContent?alt=sse');
    expect(init.headers).toMatchObject({ 'x-goog-api-key': 'sk-test' });
    expect(bodyOf(init)).toEqual({
      systemInstruction: { parts: [{ text: 'Be brief.' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Hello' }] },
        { role: 'model', parts: [{ text: 'Hi' }] },
      ],
      generationConfig: { maxOutputTokens: 2048 },
    });
  });
});

describe('readOneShotStreamEvent', () => {
  test('dispatches to the reader for each transport', () => {
    expect(readOneShotStreamEvent(OpenClawApi.AnthropicMessages, {
      data: '{"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}',
    })).toEqual({ text: 'a' });
    expect(readOneShotStreamEvent(OpenClawApi.OpenAICompletions, { data: '{"choices":[{"delta":{"content":"b"}}]}' }))
      .toEqual({ text: 'b' });
    expect(readOneShotStreamEvent(OpenClawApi.OpenAIResponses, { data: '{"type":"response.output_text.delta","delta":"c"}' }))
      .toEqual({ text: 'c' });
    expect(readOneShotStreamEvent(OpenClawApi.OpenAICodexResponses, { data: '{"type":"response.output_text.delta","delta":"c2"}' }))
      .toEqual({ text: 'c2' });
    expect(readOneShotStreamEvent(OpenClawApi.OpenAICodexResponses, { data: '{"type":"response.done"}' }))
      .toEqual({ done: true });
    expect(readOneShotStreamEvent(OpenClawApi.GoogleGenerativeAI, {
      data: '{"candidates":[{"content":{"parts":[{"text":"d"}]}}]}',
    })).toEqual({ text: 'd' });
  });
});
