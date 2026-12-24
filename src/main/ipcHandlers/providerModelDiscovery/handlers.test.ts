import { ipcMain } from 'electron';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  ModelDiscoveryErrorCode,
  ModelDiscoveryModality,
  ProviderDiscoveryProtocol,
  ProviderModelDiscoveryIpcChannel,
  ProviderName,
} from '../../../shared/providers';
import { registerProviderModelDiscoveryHandlers } from './handlers';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  session: { defaultSession: { fetch: vi.fn() } },
}));

describe('registerProviderModelDiscoveryHandlers', () => {
  const getHandler = (channel: ProviderModelDiscoveryIpcChannel) => {
    const match = vi.mocked(ipcMain.handle).mock.calls.find(([registered]) => registered === channel);
    expect(match).toBeDefined();
    return match![1];
  };

  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockReset();
  });

  test('registers IPC handlers, delegates discover to injected fetch, and enriches with catalog + registry metadata', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ data: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    const resolveCatalogModels = vi.fn(async () => ({
      'deepseek-v4-pro': {
        id: 'deepseek-v4-pro',
        name: 'DeepSeek V4 Pro',
        contextWindow: 1_000_000,
        maxTokens: 384_000,
        inputModalities: [ModelDiscoveryModality.Text],
        reasoning: true,
        thinkingLevelMap: { off: null, high: 'high', max: 'max' },
      },
    }));

    registerProviderModelDiscoveryHandlers({ fetch: fetchMock, resolveCatalogModels });

    expect(ipcMain.handle).toHaveBeenCalledTimes(3);
    const handler = getHandler(ProviderModelDiscoveryIpcChannel.Discover);

    const result = await handler({} as Electron.IpcMainInvokeEvent, {
      provider: 'custom_0',
      baseUrl: 'https://relay.example.com/v1',
      apiProtocol: ProviderDiscoveryProtocol.OpenAICompletions,
      apiKey: 'sk-test',
    });

    expect(resolveCatalogModels).toHaveBeenCalledWith({
      modelIds: ['deepseek-v4-pro'],
      provider: 'custom_0',
      baseUrl: 'https://relay.example.com/v1',
    });
    expect(result).toEqual({
      ok: true,
      models: [{
        id: 'deepseek-v4-pro',
        name: 'DeepSeek V4 Pro',
        contextWindow: 1_000_000,
        maxTokens: 384_000,
        inputModalities: [ModelDiscoveryModality.Text],
        reasoning: true,
        thinkingLevelMap: { off: null, high: 'high', max: 'max' },
      }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('falls back gracefully to registry enrichment when catalog resolver throws', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ data: [{ id: 'deepseek-v4-pro' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));
    const resolveCatalogModels = vi.fn(async () => {
      throw new Error('DSH host starting');
    });

    registerProviderModelDiscoveryHandlers({ fetch: fetchMock, resolveCatalogModels });
    const handler = getHandler(ProviderModelDiscoveryIpcChannel.Discover);

    const result = await handler({} as Electron.IpcMainInvokeEvent, {
      provider: 'custom_0',
      baseUrl: 'https://relay.example.com/v1',
      apiProtocol: ProviderDiscoveryProtocol.OpenAICompletions,
      apiKey: 'sk-test',
    });

    expect(result).toEqual({
      ok: true,
      models: [{
        id: 'deepseek-v4-pro',
        name: 'deepseek-v4-pro',
        contextWindow: 1_000_000,
        reasoning: true,
      }],
    });
  });

  test('rejects malformed requests before issuing network calls', async () => {
    const fetchMock = vi.fn();
    registerProviderModelDiscoveryHandlers({ fetch: fetchMock });
    const handler = getHandler(ProviderModelDiscoveryIpcChannel.Discover);

    const result = await handler({} as Electron.IpcMainInvokeEvent, {
      baseUrl: '',
      apiProtocol: 'invalid-protocol',
    });

    expect(result).toMatchObject({
      ok: false,
      code: ModelDiscoveryErrorCode.InvalidBaseUrl,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('delegates catalog-routed provider discovery to listCatalogModels without baseUrl or apiKey', async () => {
    const fetchMock = vi.fn();
    const listCatalogModels = vi.fn(async () => ({
      ok: true as const,
      models: [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', api: 'anthropic-messages' }],
    }));

    registerProviderModelDiscoveryHandlers({ fetch: fetchMock, listCatalogModels });
    const handler = getHandler(ProviderModelDiscoveryIpcChannel.Discover);

    const result = await handler({} as Electron.IpcMainInvokeEvent, {
      provider: ProviderName.OpenCode,
      baseUrl: '',
      apiProtocol: ProviderDiscoveryProtocol.OpenAICompletions,
    });

    expect(listCatalogModels).toHaveBeenCalledWith('opencode');
    expect(result).toEqual({
      ok: true,
      models: [{
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        api: 'anthropic-messages',
        contextWindow: 1_000_000,
        inputModalities: [ModelDiscoveryModality.Text, ModelDiscoveryModality.Image],
        reasoning: true,
      }],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('handles single-model metadata lookup for manual model entry', async () => {
    const resolveCatalogModels = vi.fn(async () => ({
      'anthropic/claude-sonnet-4-6': {
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        contextWindow: 1_000_000,
        maxTokens: 128_000,
        inputModalities: [ModelDiscoveryModality.Text, ModelDiscoveryModality.Image],
        reasoning: true,
        thinkingLevelMap: { off: null, low: 'low', high: 'high' },
      },
    }));

    registerProviderModelDiscoveryHandlers({ resolveCatalogModels });
    const lookupHandler = getHandler(ProviderModelDiscoveryIpcChannel.LookupModelMetadata);

    const found = await lookupHandler({} as Electron.IpcMainInvokeEvent, {
      provider: 'custom_0',
      baseUrl: 'https://relay.example.com/v1',
      modelId: 'anthropic/claude-sonnet-4-6',
    });
    expect(found).toEqual({
      ok: true,
      metadata: {
        id: 'anthropic/claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        contextWindow: 1_000_000,
        maxTokens: 128_000,
        inputModalities: [ModelDiscoveryModality.Text, ModelDiscoveryModality.Image],
        reasoning: true,
        thinkingLevelMap: { off: null, low: 'low', high: 'high' },
      },
    });

    const missing = await lookupHandler({} as Electron.IpcMainInvokeEvent, {
      provider: 'custom_0',
      modelId: 'my-completely-unknown-private-model',
    });
    expect(missing).toEqual({ ok: true, metadata: null });
  });

  test('validates and delegates catalog-routed connection test requests', async () => {
    const testCatalogConnection = vi.fn(async () => ({ ok: true as const }));
    registerProviderModelDiscoveryHandlers({ testCatalogConnection });
    const handler = getHandler(ProviderModelDiscoveryIpcChannel.TestConnection);

    // Rejects non-catalog-routed provider and missing required fields.
    expect(await handler({} as Electron.IpcMainInvokeEvent, {
      provider: ProviderName.Nvidia,
      modelId: 'nvidia/nemotron-3-ultra-550b-a55b',
      apiKey: 'nvapi-test',
    })).toMatchObject({ ok: false });

    expect(await handler({} as Electron.IpcMainInvokeEvent, {
      provider: ProviderName.OpenCode,
      modelId: 'claude-sonnet-4-6',
      apiKey: '   ',
    })).toMatchObject({ ok: false });

    expect(await handler({} as Electron.IpcMainInvokeEvent, {
      provider: ProviderName.OpenCode,
      modelId: '',
      apiKey: 'oc-key',
    })).toMatchObject({ ok: false });

    expect(testCatalogConnection).not.toHaveBeenCalled();

    const okResult = await handler({} as Electron.IpcMainInvokeEvent, {
      provider: ProviderName.OpenCode,
      modelId: ' claude-sonnet-4-6 ',
      apiKey: ' oc-secret-key ',
    });
    expect(okResult).toEqual({ ok: true });
    expect(testCatalogConnection).toHaveBeenCalledWith({
      provider: ProviderName.OpenCode,
      catalogProvider: 'opencode',
      modelId: 'claude-sonnet-4-6',
      apiKey: 'oc-secret-key',
    });
  });
});
