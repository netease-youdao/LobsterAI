import { ipcMain } from 'electron';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
  ModelDiscoveryErrorCode,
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

  test('registers IPC handlers and delegates discover to injected fetch', async () => {
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ data: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ));

    registerProviderModelDiscoveryHandlers({ fetch: fetchMock });

    expect(ipcMain.handle).toHaveBeenCalledTimes(2);
    const handler = getHandler(ProviderModelDiscoveryIpcChannel.Discover);

    const result = await handler({} as Electron.IpcMainInvokeEvent, {
      baseUrl: 'https://api.deepseek.com',
      apiProtocol: ProviderDiscoveryProtocol.OpenAICompletions,
      apiKey: 'sk-test',
    });

    expect(result).toEqual({
      ok: true,
      models: [{ id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
      models: [{ id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', api: 'anthropic-messages' }],
    });
    expect(fetchMock).not.toHaveBeenCalled();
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
