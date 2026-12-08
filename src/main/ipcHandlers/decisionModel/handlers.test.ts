import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { registeredHandlers, sessionFetchMock } = vi.hoisted(() => ({
  registeredHandlers: new Map<string, (...args: unknown[]) => unknown>(),
  sessionFetchMock: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      registeredHandlers.set(channel, handler);
    }),
  },
  session: {
    defaultSession: {
      fetch: sessionFetchMock,
    },
  },
}));

import {
  DECISION_MODEL_CONFIG_STORE_KEY,
  DecisionModelIpcChannel,
  DecisionModelProvider,
} from '../../../shared/decisionModel/constants';
import {
  type DecisionModelStoreLike,
  registerDecisionModelHandlers,
} from './handlers';

function createMemoryStore(initial: Record<string, unknown> = {}): DecisionModelStoreLike {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    get: <T>(key: string) => data.get(key) as T | undefined,
    set: (key: string, value: unknown) => {
      data.set(key, value);
    },
  };
}

describe('registerDecisionModelHandlers', () => {
  beforeEach(() => {
    registeredHandlers.clear();
    sessionFetchMock.mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('rejects an invalid replacement before storing credentials or disabling an active tool', async () => {
    const store = createMemoryStore();
    const syncOpenClawConfig = vi.fn();
    registerDecisionModelHandlers({ getStore: () => store, setDecisionToolHandler: vi.fn(), syncOpenClawConfig });
    const save = registeredHandlers.get(DecisionModelIpcChannel.SaveConfig)!;
    await save({}, {
      enabled: true,
      provider: DecisionModelProvider.Compatible,
      endpoint: 'https://jev.example/v1/systemone',
      model: 'jev-latest',
      apiKey: 'working-key',
    });
    const before = store.get(DECISION_MODEL_CONFIG_STORE_KEY);
    syncOpenClawConfig.mockClear();

    for (const endpoint of ['invalid', '', 'ftp://jev.example', 'https://user:pass@jev.example']) {
      await expect(save({}, { endpoint, apiKey: 'replacement-key' })).rejects.toThrow();
      expect(store.get(DECISION_MODEL_CONFIG_STORE_KEY)).toEqual(before);
    }
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  test('allows turning off a legacy invalid endpoint and requires a valid address to enable it again', async () => {
    const store = createMemoryStore({
      [DECISION_MODEL_CONFIG_STORE_KEY]: {
        enabled: true, provider: DecisionModelProvider.Compatible, endpoint: 'legacy-invalid', apiKey: 'saved-key',
      },
    });
    registerDecisionModelHandlers({ getStore: () => store, setDecisionToolHandler: vi.fn(), syncOpenClawConfig: vi.fn() });
    const save = registeredHandlers.get(DecisionModelIpcChannel.SaveConfig)!;

    await expect(save({}, { enabled: false })).resolves.toMatchObject({ enabled: false, active: false });
    await expect(save({}, { enabled: true })).rejects.toThrow();
    await expect(save({}, { enabled: true, endpoint: 'http://127.0.0.1:9191/v1/systemone' }))
      .resolves.toMatchObject({ enabled: true, active: true });
  });

  test('hot-syncs dynamic host tools without restarting DSH when active state flips', async () => {
    const store = createMemoryStore();
    const syncOpenClawConfig = vi.fn(async () => ({ success: true }));
    const setDecisionToolHandler = vi.fn();

    registerDecisionModelHandlers({
      getStore: () => store,
      setDecisionToolHandler,
      syncOpenClawConfig,
    });

    const saveConfig = registeredHandlers.get(DecisionModelIpcChannel.SaveConfig);
    expect(saveConfig).toBeDefined();

    // Turning on with an API key and model transitions inactive -> active and hot-syncs without restart.
    const enabledView = await saveConfig!({}, {
      enabled: true,
      provider: DecisionModelProvider.Compatible,
      endpoint: 'http://127.0.0.1:41999/v1/systemone',
      model: 'jev-latest',
      apiKey: 'secret-1',
    });
    expect(enabledView).toMatchObject({ enabled: true, active: true, model: 'jev-latest' });
    expect(syncOpenClawConfig).toHaveBeenCalledTimes(1);
    expect(syncOpenClawConfig).toHaveBeenCalledWith({
      reason: 'decision-model-toggle',
      restartGatewayIfRunning: false,
    });

    // Updating the API key or model while still active does not re-sync tool descriptors.
    const updatedView = await saveConfig!({}, { apiKey: 'secret-2' });
    expect(updatedView).toMatchObject({ enabled: true, active: true, apiKey: 'secret-2' });
    expect(syncOpenClawConfig).toHaveBeenCalledTimes(1);

    const clefView = await saveConfig!({}, { model: 'Clef' });
    expect(clefView).toMatchObject({ active: true, model: 'Clef' });
    expect(syncOpenClawConfig).toHaveBeenCalledTimes(1);

    // Turning off transitions active -> inactive and hot-syncs without restart.
    const disabledView = await saveConfig!({}, { enabled: false });
    expect(disabledView).toMatchObject({ enabled: false, active: false });
    expect(syncOpenClawConfig).toHaveBeenCalledTimes(2);
    expect(syncOpenClawConfig).toHaveBeenLastCalledWith({
      reason: 'decision-model-toggle',
      restartGatewayIfRunning: false,
    });

    expect(store.get(DECISION_MODEL_CONFIG_STORE_KEY)).toMatchObject({
      enabled: false,
      apiKey: 'secret-2',
      model: 'Clef',
    });
  });

  test('rejects a cleared model before storing it and allows disabling a cleared model', async () => {
    const store = createMemoryStore();
    const syncOpenClawConfig = vi.fn();
    registerDecisionModelHandlers({ getStore: () => store, setDecisionToolHandler: vi.fn(), syncOpenClawConfig });
    const save = registeredHandlers.get(DecisionModelIpcChannel.SaveConfig)!;
    await save({}, { enabled: true, apiKey: 'saved-key', model: 'custom-decider' });
    const before = store.get(DECISION_MODEL_CONFIG_STORE_KEY);
    syncOpenClawConfig.mockClear();
    await expect(save({}, { model: '  ' })).rejects.toThrow();
    expect(store.get(DECISION_MODEL_CONFIG_STORE_KEY)).toEqual(before);
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
    await expect(save({}, { enabled: false, model: '' })).resolves.toMatchObject({ active: false, model: '' });
  });

  test('tests the draft model through Electron session fetch without persisting or syncing it', async () => {
    const store = createMemoryStore({
      [DECISION_MODEL_CONFIG_STORE_KEY]: { enabled: true, provider: DecisionModelProvider.TypeSafe, apiKey: 'saved-key' },
    });
    const before = store.get(DECISION_MODEL_CONFIG_STORE_KEY);
    const syncOpenClawConfig = vi.fn();
    registerDecisionModelHandlers({ getStore: () => store, setDecisionToolHandler: vi.fn(), syncOpenClawConfig });
    sessionFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      model: 'Clef', answers: { connection_check: { type: 'noul', noul: 0.99 } },
    })));
    const testConnection = registeredHandlers.get(DecisionModelIpcChannel.TestConnection)!;
    expect(await testConnection({}, {
      provider: DecisionModelProvider.Compatible,
      endpoint: 'https://developer.amd.com.cn/radeon/api/v1/systemone',
      model: 'Clef',
      apiKey: 'draft-key',
    })).toMatchObject({ ok: true, model: 'Clef' });
    const [url, init] = sessionFetchMock.mock.calls[0] as [string, { body: string; headers: Record<string, string> }];
    expect(url).toBe('https://developer.amd.com.cn/radeon/api/v1/systemone');
    expect(init.headers.Authorization).toBe('Bearer draft-key');
    expect(JSON.parse(init.body).model).toBe('Clef');
    expect(store.get(DECISION_MODEL_CONFIG_STORE_KEY)).toEqual(before);
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });

  test('discovers models with the draft provider and saved key through the proxy-aware session', async () => {
    const store = createMemoryStore({
      [DECISION_MODEL_CONFIG_STORE_KEY]: {
        provider: DecisionModelProvider.Compatible,
        endpoint: 'https://developer.amd.com.cn/radeon/api/v1/systemone',
        apiKey: 'saved-key',
        model: 'Clef',
      },
    });
    const before = store.get(DECISION_MODEL_CONFIG_STORE_KEY);
    const syncOpenClawConfig = vi.fn();
    registerDecisionModelHandlers({ getStore: () => store, setDecisionToolHandler: vi.fn(), syncOpenClawConfig });
    sessionFetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'Clef' }] })));
    const discover = registeredHandlers.get(DecisionModelIpcChannel.DiscoverModels)!;
    expect(await discover({}, {})).toMatchObject({ ok: true, models: [{ id: 'Clef' }] });
    expect(sessionFetchMock).toHaveBeenCalledWith('https://developer.amd.com.cn/radeon/api/v1/models', expect.objectContaining({
      method: 'GET', headers: { Accept: 'application/json', Authorization: 'Bearer saved-key' },
    }));
    expect(store.get(DECISION_MODEL_CONFIG_STORE_KEY)).toEqual(before);
    expect(syncOpenClawConfig).not.toHaveBeenCalled();
  });
});
