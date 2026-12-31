import {
  AuthLoginFailureReason,
  AuthSessionChangeReason,
  AuthSessionStatus,
} from '@shared/auth/constants';
import { LobsterAIRequestCapability, ProviderName } from '@shared/providers';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  EnterpriseMemberRole,
  EnterpriseQuotaReason,
} from '../../shared/enterpriseAccount/constants';
import type { EnterpriseAccountContext } from '../../shared/enterpriseAccount/types';
import { ModelPresetId, modelPresetModelId } from '../../shared/modelPresets/constants';
import { setEnterpriseAccountContext } from '../features/enterpriseAccount/enterpriseAccountSlice';
import { store } from '../store';
import { setLoggedIn, setLoggedOut } from '../store/slices/authSlice';
import { clearServerModels, ServerModelLoadStatus, setAvailableModels, setSelectedModel, setServerModels } from '../store/slices/modelSlice';
import {
  authService,
  isAuthAccountRequestCurrent,
  mapAvailableServerModelsToModels,
  mapPricingCatalogTextModelsToServerModels,
  mapPricingCatalogToPublicServerModels,
} from './auth';
import { browserLoginSession, BrowserLoginStatus } from './browserLoginSession';
import { getPortalLoginUrl } from './endpoints';
import { i18nService } from './i18n';

afterEach(() => {
  authService.destroy();
  browserLoginSession.clear();
  store.dispatch(setLoggedOut());
  store.dispatch(clearServerModels());
  store.dispatch(setEnterpriseAccountContext(null));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  i18nService.setLanguage('zh', { persist: false });
});

describe('pricing catalog model mapping', () => {
  test('maps public text models to locked server models', () => {
    const [model] = mapPricingCatalogTextModelsToServerModels([
      {
        modelId: 'qwen3.7-plus',
        modelName: 'Qwen3.7-Plus',
        provider: 'LobsterAI',
        providerLabel: 'LobsterAI Plan',
        description: 'Strong multimodal model',
        supportsImage: true,
        supportsThinking: true,
        thinkingConfig: {
          options: [
            { level: 'off', openclawLevel: 'off' },
            { level: 'high', openclawLevel: 'high' },
            { level: 'max', openclawLevel: 'xhigh' },
          ],
          defaultLevel: 'high',
        },
        contextWindow: 1_000_000,
        costMultiplier: 1.6,
        moreModel: true,
      },
    ]);

    expect(model).toMatchObject({
      id: 'qwen3.7-plus',
      name: 'Qwen3.7-Plus',
      provider: 'LobsterAI Plan',
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      accessible: false,
      description: 'Strong multimodal model',
      supportsImage: true,
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
      contextWindow: 1_000_000,
      costMultiplier: 1.6,
      moreModel: true,
    });
  });

  test('maps only textModels from the pricing catalog', () => {
    const models = mapPricingCatalogToPublicServerModels({
      textModels: [
        {
          modelId: 'MiniMax-M3',
          modelName: 'MiniMax M3',
        },
      ],
      imageModels: [
        {
          modelId: 'image-01',
          modelName: 'MiniMax-Image-01',
        },
      ],
      videoModels: [
        {
          modelId: 'happyhorse-1.0-i2v',
          modelName: 'HappyHorse',
        },
      ],
    });

    expect(models.map(model => model.id)).toEqual(['MiniMax-M3']);
    expect(models[0].accessible).toBe(false);
  });
});

describe('authenticated server model mapping', () => {
  test('preserves K3 runtime, modality, token, and agentic metadata', () => {
    const [model] = mapAvailableServerModelsToModels([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
      requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
      supportsToolCalling: true,
      agenticReady: false,
      contextWindow: 1_048_576,
      maxTokens: 8_192,
      moreModel: true,
      accessible: true,
    }]);

    expect(model).toMatchObject({
      id: 'kimi-k3-YoudaoInner',
      providerKey: ProviderName.LobsteraiServer,
      isServerModel: true,
      serverApiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
      requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
      supportsToolCalling: true,
      agenticReady: false,
      contextWindow: 1_048_576,
      maxTokens: 8_192,
      moreModel: true,
      accessible: true,
    });
  });

  test('ignores malformed thinking configuration without hiding the model', () => {
    const [model] = mapAvailableServerModelsToModels([{
      modelId: 'deepseek-v4-flash',
      modelName: 'DeepSeek V4 Flash',
      provider: 'LobsterAI',
      apiFormat: 'openai',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
        ],
        defaultLevel: 'max',
      },
    }]);

    expect(model.id).toBe('deepseek-v4-flash');
    expect(model.supportsThinking).toBe(true);
    expect(model.thinkingConfig).toBeUndefined();
  });

  test('filters unknown request capabilities from the server response', () => {
    const [model] = mapAvailableServerModelsToModels([{
      modelId: 'capability-test',
      modelName: 'Capability Test',
      provider: 'LobsterAI',
      apiFormat: 'openai',
      requestCapabilities: [
        LobsterAIRequestCapability.OptionsV1,
        'future-unknown-capability',
      ],
    }]);

    expect(model.requestCapabilities).toEqual([LobsterAIRequestCapability.OptionsV1]);
  });

  test('maps the server custom tag and drops malformed parts', () => {
    const [tagged, malformed, untagged] = mapAvailableServerModelsToModels([
      {
        modelId: 'tagged', modelName: 'Tagged', provider: 'LobsterAI', apiFormat: 'openai',
        customTag: { text: ' 限时5折 ', textEn: ' 50% off ', iconUrl: 'https://cdn.example/tag.png', color: '#EF4444' },
      },
      {
        modelId: 'malformed', modelName: 'Malformed', provider: 'LobsterAI', apiFormat: 'openai',
        customTag: { text: '新品', iconUrl: 'javascript:alert(1)', color: 'red' },
      },
      {
        modelId: 'untagged', modelName: 'Untagged', provider: 'LobsterAI', apiFormat: 'openai',
        customTag: { text: '  ' },
      },
    ]);

    expect(tagged.customTag).toEqual({ text: '限时5折', textEn: '50% off', iconUrl: 'https://cdn.example/tag.png', color: '#EF4444' });
    expect(malformed.customTag).toEqual({ text: '新品', textEn: undefined, iconUrl: undefined, color: undefined });
    expect(untagged.customTag).toBeUndefined();
  });
});

describe('auth-scoped renderer requests', () => {
  test('rejects late model, profile, and public-catalog responses after auth changes', () => {
    const personalA = {
      isLoggedIn: true,
      ownerAccountKey: 'personal:6',
      accountGeneration: 3,
    };

    expect(isAuthAccountRequestCurrent(personalA, { ...personalA })).toBe(true);
    expect(isAuthAccountRequestCurrent(personalA, {
      isLoggedIn: true,
      ownerAccountKey: 'enterprise:6:1001',
      accountGeneration: 4,
    })).toBe(false);
    expect(isAuthAccountRequestCurrent({
      isLoggedIn: false,
      ownerAccountKey: null,
      accountGeneration: 4,
    }, personalA)).toBe(false);
  });

  test('clears the previous renderer account when a committed exchange lacks a stable owner', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        auth: {
          exchange: vi.fn().mockResolvedValue({
            success: true,
            user: {
              yid: 'enterprise-user',
              accountMode: 'enterprise',
              nickname: 'Enterprise User',
              avatarUrl: null,
            },
            quota: null,
            enterpriseContext: null,
          }),
        },
        log: { fromRenderer: vi.fn() },
      },
    });
    store.dispatch(setLoggedIn({
      user: {
        yid: 'previous-user',
        nickname: 'Previous User',
        avatarUrl: null,
      },
      quota: null,
      ownerAccountKey: 'personal:previous-user',
    }));

    await expect(authService.handleCallback('auth-code')).resolves.toBe(false);
    expect(store.getState().auth).toMatchObject({
      isLoggedIn: false,
      ownerAccountKey: null,
      user: null,
      quota: null,
    });
  });
});

describe('browser login cancellation and callback ordering', () => {
  const setup = () => {
    const apiFetch = vi.fn().mockResolvedValue({
      ok: true, data: { data: { value: 'https://lobsterai.youdao.com/portal#/login' } },
    });
    const login = vi.fn().mockResolvedValue({ success: true, redirectUrl: 'https://example.com/login' });
    const exchange = vi.fn().mockResolvedValue({ success: false });
    const cancelLogin = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('window', {
      electron: { api: { fetch: apiFetch }, auth: { login, exchange, cancelLogin }, log: { fromRenderer: vi.fn() } },
    });
    return { apiFetch, login, exchange, cancelLogin };
  };

  test('switch login keeps the signed-in account intact when cancelled', async () => {
    const mocks = setup();
    store.dispatch(setLoggedIn({
      user: { yid: '7', nickname: 'A', avatarUrl: null }, ownerAccountKey: 'personal:7', quota: null,
    }));
    const before = store.getState().auth;
    await authService.login({ switchAccount: true });
    expect(mocks.login).toHaveBeenCalledWith('https://lobsterai.youdao.com/portal#/login?loginIntent=enterprise');
    expect(browserLoginSession.getSnapshot()?.status).toBe(BrowserLoginStatus.Waiting);
    await authService.cancelLogin();
    await expect(authService.handleCallback('late-switch')).resolves.toBe(false);
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(store.getState().auth).toBe(before);
  });

  test('rejected switches leave the previous renderer session untouched', async () => {
    const { exchange } = setup();
    store.dispatch(setLoggedIn({
      user: { yid: '7', nickname: 'A', avatarUrl: null }, ownerAccountKey: 'personal:7', quota: null,
    }));
    const before = store.getState().auth;
    await expect(authService.exchangeSwitchTicket('direct-code', 8)).resolves.toBe(false);
    expect(exchange).toHaveBeenCalledWith('direct-code', { browser: false, enterpriseId: 8 });
    expect(browserLoginSession.getSnapshot()).toBeNull();
    await authService.login({ switchAccount: true });
    await expect(authService.handleCallback('web-code')).resolves.toBe(false);
    expect(exchange).toHaveBeenCalledWith('web-code', { browser: true });
    expect(browserLoginSession.getSnapshot()?.status).toBe(BrowserLoginStatus.Failed);
    await authService.cancelLogin();
    expect(store.getState().auth).toBe(before);
  });

  test('cancel while resolving the URL prevents a delayed browser launch', async () => {
    const mocks = setup();
    let resolveLookup: (value: unknown) => void = () => {};
    mocks.apiFetch.mockImplementationOnce(() => new Promise(resolve => { resolveLookup = resolve; }));
    const pending = authService.login();
    await vi.waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    await authService.cancelLogin();
    resolveLookup({ ok: true, data: { data: { value: 'https://example.com/login' } } });
    await expect(pending).resolves.toMatchObject({ reason: AuthLoginFailureReason.Cancelled });
    expect(mocks.login).not.toHaveBeenCalled();
    expect(browserLoginSession.getSnapshot()).toBeNull();
  });

  test('cancelled browser handoff and callback cannot reopen the wait or exchange credentials', async () => {
    const mocks = setup();
    let resolveOpen: (value: unknown) => void = () => {};
    mocks.login.mockImplementationOnce(() => new Promise(resolve => { resolveOpen = resolve; }));
    const pending = authService.login();
    await vi.waitFor(() => expect(mocks.login).toHaveBeenCalled());
    await authService.cancelLogin();
    resolveOpen({ success: true, redirectUrl: 'https://example.com/login' });
    await pending;
    await expect(authService.handleCallback('cancelled-code')).resolves.toBe(false);
    expect(mocks.exchange).not.toHaveBeenCalled();
    expect(browserLoginSession.getSnapshot()).toBeNull();
  });

  test('cancel during exchange ignores a late successful reply', async () => {
    const mocks = setup();
    await authService.login();
    let resolveExchange: (value: unknown) => void = () => {};
    mocks.exchange.mockImplementationOnce(() => new Promise(resolve => { resolveExchange = resolve; }));
    const pending = authService.handleCallback('pending-code');
    expect(browserLoginSession.getSnapshot()?.status).toBe(BrowserLoginStatus.Verifying);
    await authService.cancelLogin();
    resolveExchange({ success: true, user: { yid: 'late-user', nickname: 'Late User', avatarUrl: null } });
    await expect(pending).resolves.toBe(false);
    expect(store.getState().auth.isLoggedIn).toBe(false);
    expect(browserLoginSession.getSnapshot()).toBeNull();
  });

  test('a callback failure is not overwritten by a late browser launch reply', async () => {
    const mocks = setup();
    let resolveOpen: (value: unknown) => void = () => {};
    mocks.login.mockImplementationOnce(() => new Promise(resolve => { resolveOpen = resolve; }));
    const pending = authService.login();
    await vi.waitFor(() => expect(mocks.login).toHaveBeenCalled());
    await authService.handleCallback('rejected-code');
    resolveOpen({ success: true, redirectUrl: 'https://example.com/login' });
    await pending;
    expect(browserLoginSession.getSnapshot()?.status).toBe(BrowserLoginStatus.Failed);
  });
});

describe('login diagnostics', () => {
  test('persists renderer lifecycle logs without including the login URL', async () => {
    const fromRenderer = vi.fn();
    const loginResult = {
      success: true,
      redirectUrl: 'https://lobsterai.youdao.com/portal#/login?source=electron',
    };
    const login = vi.fn().mockResolvedValue(loginResult);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        api: {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            data: { data: { value: 'https://lobsterai.youdao.com/portal#/login' } },
          }),
        },
        auth: { login, cancelLogin: vi.fn().mockResolvedValue({ success: true }) },
        log: { fromRenderer },
      },
    });

    await expect(authService.login()).resolves.toEqual(loginResult);

    expect(login).toHaveBeenCalledWith('https://lobsterai.youdao.com/portal#/login');
    expect(fromRenderer).toHaveBeenCalledWith(
      'info',
      'AuthService',
      expect.stringMatching(/^login attempt \d+ started$/),
    );
    expect(fromRenderer).toHaveBeenCalledWith(
      'info',
      'AuthService',
      expect.stringMatching(/^login attempt \d+ handed off to the system browser$/),
    );
    expect(fromRenderer.mock.calls.flat().join(' ')).not.toContain('lobsterai.youdao.com');
  });

  test('returns the IPC failure result without throwing and records a warning', async () => {
    const fromRenderer = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        api: {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            data: { data: { value: 'https://lobsterai.youdao.com/portal#/login' } },
          }),
        },
        auth: { login: vi.fn().mockResolvedValue({ success: false, error: 'open failed' }) },
        log: { fromRenderer },
      },
    });

    await expect(authService.login()).resolves.toEqual({
      success: false,
      error: 'open failed',
    });

    expect(fromRenderer).toHaveBeenCalledWith(
      'warn',
      'AuthService',
      expect.stringMatching(/^login attempt \d+ could not open the system browser reason=unknown$/),
    );
    // Keep an actionable error instead of silently dismissing the login gate.
    expect(browserLoginSession.getSnapshot()).toEqual({ status: BrowserLoginStatus.OpenFailed, url: null });
  });

  test('offers the login link when the browser could not be opened', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const manualUrl = 'https://lobsterai.youdao.com/portal#/login?source=electron&state=s';
    vi.stubGlobal('window', {
      electron: {
        api: {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            data: { data: { value: 'https://lobsterai.youdao.com/portal#/login' } },
          }),
        },
        auth: {
          login: vi.fn().mockResolvedValue({
            success: false,
            reason: AuthLoginFailureReason.OpenTimedOut,
            redirectUrl: manualUrl,
          }),
        },
        log: { fromRenderer: vi.fn() },
      },
    });

    await authService.login();

    expect(browserLoginSession.getSnapshot()).toEqual({
      status: BrowserLoginStatus.OpenFailed,
      url: manualUrl,
    });
  });

  test('keeps the login wait visible until the account signs in', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const loginUrl = 'https://lobsterai.youdao.com/portal#/login?source=electron&state=s';
    let resolveLogin: (value: { success: boolean; redirectUrl: string }) => void = () => {};
    vi.stubGlobal('window', {
      electron: {
        api: {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            data: { data: { value: 'https://lobsterai.youdao.com/portal#/login' } },
          }),
        },
        auth: { login: vi.fn(() => new Promise(resolve => { resolveLogin = resolve; })) },
        log: { fromRenderer: vi.fn() },
      },
    });

    const pending = authService.login();
    expect(browserLoginSession.getSnapshot()?.status).toBe(BrowserLoginStatus.Opening);
    await vi.waitFor(() => expect(window.electron.auth.login).toHaveBeenCalled());
    resolveLogin({ success: true, redirectUrl: loginUrl });
    await pending;
    expect(browserLoginSession.getSnapshot()).toEqual({ status: BrowserLoginStatus.Waiting, url: loginUrl });

    store.dispatch(setLoggedIn({
      user: { yid: 'signed-in-user', nickname: 'Signed In User', avatarUrl: null },
      quota: null,
      ownerAccountKey: 'personal:signed-in-user',
    }));
    expect(browserLoginSession.getSnapshot()).toBeNull();
  });

  test('uses the portal login URL when the overmind lookup stalls', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const login = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('window', {
      electron: {
        api: { fetch: vi.fn(() => new Promise(() => {})) },
        auth: { login, cancelLogin: vi.fn().mockResolvedValue({ success: true }) },
        log: { fromRenderer: vi.fn() },
      },
    });

    const pending = authService.login();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(login).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(login).toHaveBeenCalledWith(getPortalLoginUrl());
  });

  test('reuses the last resolved login URL when a later lookup stalls', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const resolvedUrl = 'https://lobsterai.youdao.com/portal#/login?from=overmind';
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { data: { value: resolvedUrl } } })
      .mockImplementation(() => new Promise(() => {}));
    const login = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('window', {
      electron: {
        api: { fetch },
        auth: { login, cancelLogin: vi.fn().mockResolvedValue({ success: true }) },
        log: { fromRenderer: vi.fn() },
      },
    });

    await authService.login();
    const pending = authService.login();
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;

    expect(login).toHaveBeenNthCalledWith(1, resolvedUrl);
    expect(login).toHaveBeenNthCalledWith(2, resolvedUrl);
  });
});

describe('quota checks', () => {
  test('returns a failure without issuing IPC requests when logged out', async () => {
    const getQuota = vi.fn();
    vi.stubGlobal('window', {
      electron: {
        auth: { getQuota },
        log: { fromRenderer: vi.fn() },
      },
    });

    await expect(authService.checkQuota()).resolves.toEqual({
      success: false,
      enterpriseQuotaAvailable: false,
    });
    expect(getQuota).not.toHaveBeenCalled();
  });

  test('refreshes quota, profile summary, and server model accessibility together', async () => {
    const getQuota = vi.fn().mockResolvedValue({
      success: true,
      quota: {
        planName: 'Enterprise',
        subscriptionStatus: 'active',
        creditsLimit: 100,
        creditsUsed: 10,
        creditsRemaining: 90,
      },
      enterpriseContext: null,
    });
    const getProfileSummary = vi.fn().mockResolvedValue({
      success: true,
      data: {
        id: 1,
        nickname: 'Tester',
        avatarUrl: null,
        totalCreditsRemaining: 90,
        creditItems: [],
      },
    });
    const getModels = vi.fn().mockResolvedValue({
      success: true,
      models: [{
        modelId: 'qwen3.7-plus',
        modelName: 'Qwen3.7 Plus',
        provider: 'LobsterAI',
        apiFormat: 'openai',
        accessible: true,
      }],
    });
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getQuota,
          getProfileSummary,
          getModels,
        },
      },
    });
    store.dispatch(setLoggedIn({
      user: {
        yid: 'tester',
        nickname: 'Tester',
        avatarUrl: null,
      },
      quota: null,
      ownerAccountKey: 'personal:tester',
    }));

    await expect(authService.checkQuota()).resolves.toEqual({
      success: true,
      enterpriseQuotaAvailable: true,
    });

    expect(getQuota).toHaveBeenCalledOnce();
    expect(getProfileSummary).toHaveBeenCalledOnce();
    expect(getModels).toHaveBeenCalledOnce();
    expect(store.getState().auth.quota?.creditsRemaining).toBe(90);
    expect(store.getState().model.availableModels).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'qwen3.7-plus',
        providerKey: ProviderName.LobsteraiServer,
        accessible: true,
      }),
    ]));
  });

  test('shares concurrent quota checks to avoid duplicate IPC requests', async () => {
    let resolveQuota: ((value: {
      success: boolean;
      quota: null;
      enterpriseContext: null;
    }) => void) | undefined;
    const quotaResponse = new Promise<{
      success: boolean;
      quota: null;
      enterpriseContext: null;
    }>((resolve) => {
      resolveQuota = resolve;
    });
    const getQuota = vi.fn().mockReturnValue(quotaResponse);
    const getProfileSummary = vi.fn().mockResolvedValue({ success: true, data: null });
    const getModels = vi.fn().mockResolvedValue({ success: true, models: [] });
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getQuota,
          getProfileSummary,
          getModels,
        },
        log: { fromRenderer: vi.fn() },
      },
    });
    store.dispatch(setLoggedIn({
      user: {
        yid: 'tester',
        nickname: 'Tester',
        avatarUrl: null,
      },
      quota: null,
      ownerAccountKey: 'personal:tester',
    }));

    const firstCheck = authService.checkQuota();
    const secondCheck = authService.checkQuota();
    resolveQuota?.({
      success: true,
      quota: null,
      enterpriseContext: null,
    });

    await expect(Promise.all([firstCheck, secondCheck])).resolves.toEqual([
      { success: true, enterpriseQuotaAvailable: true },
      { success: true, enterpriseQuotaAvailable: true },
    ]);
    expect(getQuota).toHaveBeenCalledOnce();
    expect(getProfileSummary).toHaveBeenCalledOnce();
    expect(getModels).toHaveBeenCalledOnce();
  });

  test('does not join a quota check started by a previous account', async () => {
    let resolveFirstQuota!: (value: {
      success: boolean;
      quota: null;
      enterpriseContext: null;
    }) => void;
    const firstQuotaResponse = new Promise<{
      success: boolean;
      quota: null;
      enterpriseContext: null;
    }>(resolve => {
      resolveFirstQuota = resolve;
    });
    const getQuota = vi.fn()
      .mockReturnValueOnce(firstQuotaResponse)
      .mockResolvedValueOnce({
        success: true,
        quota: null,
        enterpriseContext: null,
      });
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getQuota,
          getProfileSummary: vi.fn().mockResolvedValue({ success: true, data: null }),
          getModels: vi.fn().mockResolvedValue({ success: true, models: [] }),
        },
        log: { fromRenderer: vi.fn() },
      },
    });
    store.dispatch(setLoggedIn({
      user: { yid: 'first', nickname: 'First', avatarUrl: null },
      quota: null,
      ownerAccountKey: 'personal:first',
    }));

    const firstCheck = authService.checkQuota();
    store.dispatch(setLoggedIn({
      user: { yid: 'second', nickname: 'Second', avatarUrl: null },
      quota: null,
      ownerAccountKey: 'personal:second',
    }));
    const secondCheck = authService.checkQuota();

    await expect(secondCheck).resolves.toEqual({
      success: true,
      enterpriseQuotaAvailable: true,
    });
    expect(getQuota).toHaveBeenCalledTimes(2);

    resolveFirstQuota({ success: true, quota: null, enterpriseContext: null });
    await expect(firstCheck).resolves.toEqual({
      success: false,
      enterpriseQuotaAvailable: false,
    });
  });

  test('reports the refreshed enterprise quota as unavailable', async () => {
    const getQuota = vi.fn().mockResolvedValue({
      success: true,
      quota: null,
      enterpriseContext: {
        accountMode: 'enterprise',
        enterpriseId: 1001,
        memberId: 2001,
        enterpriseName: 'Example enterprise',
        role: EnterpriseMemberRole.Member,
        permissions: {
          manageEnterprise: false,
          adjustMemberQuota: false,
          rechargeEnterprise: false,
        },
        memberQuota: { limit: 100, used: 100, remaining: 0 },
        enterprisePool: { total: 1000, used: 400, remaining: 600 },
        quotaStatus: {
          available: false,
          reason: EnterpriseQuotaReason.MemberMonthlyQuotaExhausted,
          errorCode: 41606,
        },
      },
    });
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getQuota,
          getProfileSummary: vi.fn(),
          getModels: vi.fn().mockResolvedValue({ success: true, models: [] }),
        },
        log: { fromRenderer: vi.fn() },
      },
    });
    store.dispatch(setLoggedIn({
      user: {
        yid: 'tester',
        nickname: 'Tester',
        avatarUrl: null,
      },
      quota: null,
      ownerAccountKey: 'enterprise:tester:1001',
    }));

    await expect(authService.checkQuota()).resolves.toEqual({
      success: true,
      enterpriseQuotaAvailable: false,
    });
    expect(store.getState().enterpriseAccount.context?.quotaStatus.reason)
      .toBe(EnterpriseQuotaReason.MemberMonthlyQuotaExhausted);
  });
});

describe('server model loading', () => {
  const serverModel = {
    modelId: 'qwen3.7-plus',
    modelName: 'Qwen3.7 Plus',
    provider: 'LobsterAI',
    apiFormat: 'openai',
    accessible: true,
  };

  const signIn = (ownerAccountKey = 'personal:tester') => {
    store.dispatch(setLoggedIn({
      user: { yid: 'tester', nickname: 'Tester', avatarUrl: null },
      quota: null,
      ownerAccountKey,
    }));
  };

  const planModelIds = (): string[] => store.getState().model.availableModels
    .filter(model => model.isServerModel)
    .map(model => model.id);

  test.each(['catalog', 'preferences'] as const)('preserves a custom pick made while waiting for the %s response', async delayed => {
    signIn();
    const preset = { ...serverModel, modelId: modelPresetModelId(ModelPresetId.Balanced), presetId: ModelPresetId.Balanced };
    const custom = { id: serverModel.modelId, name: 'Own API', providerKey: ProviderName.OpenAI };
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    const preferences: Record<string, string> = { main: ModelPresetId.Balanced, expert: ModelPresetId.Balanced };
    const getPreferences = vi.fn(async () => {
      const data = { ...preferences };
      if (delayed === 'preferences') await pending;
      return { success: true, data };
    });
    vi.stubGlobal('window', { electron: {
      auth: { getModels: async () => {
        if (delayed === 'catalog') await pending;
        return { success: true, models: [preset] };
      } },
      modelPresets: { getPreferences },
    } });
    const originalModels = store.getState().model.availableModels.filter(model => !model.isServerModel && !model.isDshPluginModel);
    try {
      store.dispatch(setAvailableModels([custom]));
      const refresh = authService.refreshServerModels();
      if (delayed === 'preferences') await vi.waitFor(() => expect(getPreferences).toHaveBeenCalledOnce());
      delete preferences.main;
      store.dispatch(setSelectedModel({ agentId: 'main', model: custom }));
      resume();
      await expect(refresh).resolves.toBe(true);
      expect(store.getState().model.selectedModelByAgent.main).toMatchObject(custom);
      expect(store.getState().model.selectedModelByAgent.expert?.presetId).toBe(ModelPresetId.Balanced);
    } finally {
      store.dispatch(setAvailableModels(originalModels));
    }
  });

  test('retries in the background after a transient failure', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const getModels = vi.fn()
      .mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED'))
      .mockResolvedValueOnce({ success: true, models: [serverModel] });
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels },
        log: { fromRenderer: vi.fn() },
      },
    });
    signIn();

    // The first attempt settles immediately so startup never waits on backoff.
    await expect(authService.refreshServerModels()).resolves.toBe(false);
    expect(planModelIds()).toEqual([]);
    expect(store.getState().model.serverModelLoadStatus).toBe(ServerModelLoadStatus.Error);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(getModels).toHaveBeenCalledTimes(2);
    expect(planModelIds()).toEqual(['qwen3.7-plus']);
    expect(store.getState().model.serverModelLoadStatus).toBe(ServerModelLoadStatus.Ready);
  });

  test('reports loading while a request is pending and ready for a confirmed empty response', async () => {
    let resolveModels!: (value: { success: boolean; models: never[] }) => void;
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels: vi.fn(() => new Promise(resolve => { resolveModels = resolve; })) },
      },
    });
    signIn();
    const request = authService.refreshServerModels();
    expect(store.getState().model.serverModelLoadStatus).toBe(ServerModelLoadStatus.Loading);
    resolveModels({ success: true, models: [] });
    await expect(request).resolves.toBe(true);
    expect(store.getState().model.serverModelLoadStatus).toBe(ServerModelLoadStatus.Ready);
    expect(planModelIds()).toEqual([]);
  });

  test('a late rejected request cannot replace the next account model status with an error', async () => {
    let rejectModels!: (reason: Error) => void;
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels: vi.fn(() => new Promise((_resolve, reject) => { rejectModels = reject; })) },
      },
    });
    signIn('personal:first');
    const request = authService.refreshServerModels();
    signIn('personal:second');
    store.dispatch(setServerModels([]));
    rejectModels(new Error('offline'));
    await expect(request).resolves.toBe(false);
    expect(store.getState().model.serverModelLoadStatus).toBe(ServerModelLoadStatus.Ready);
  });

  test('gives up after the configured attempts and warns once', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fromRenderer = vi.fn();
    const getModels = vi.fn().mockResolvedValue({ success: false });
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels },
        log: { fromRenderer },
      },
    });
    signIn();

    await expect(authService.refreshServerModels()).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(12_000);

    expect(getModels).toHaveBeenCalledTimes(4);
    expect(fromRenderer).toHaveBeenCalledWith(
      'warn',
      'AuthService',
      expect.stringContaining('server model load failed after 4 attempts'),
    );
  });

  test('stops retrying once the account changes', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const getModels = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels },
        log: { fromRenderer: vi.fn() },
      },
    });
    signIn('personal:first');

    await expect(authService.refreshServerModels()).resolves.toBe(false);
    signIn('personal:second');
    await vi.advanceTimersByTimeAsync(12_000);

    expect(getModels).toHaveBeenCalledOnce();
  });

  test('joins a running load instead of starting a second chain', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const getModels = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels },
        log: { fromRenderer: vi.fn() },
      },
    });
    signIn();

    const [first, second] = await Promise.all([
      authService.refreshServerModels(),
      authService.refreshServerModels(),
    ]);

    expect(first).toBe(false);
    expect(second).toBe(false);
    expect(getModels).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(12_000);
  });

  test('keeps the loaded plan models when a same-account reload fails', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const getModels = vi.fn()
      .mockResolvedValueOnce({ success: true, models: [serverModel] })
      .mockRejectedValue(new Error('offline'));
    const getUser = vi.fn().mockResolvedValue({
      success: true,
      user: { yid: 'tester', nickname: 'Tester', avatarUrl: null },
      quota: null,
      enterpriseContext: null,
    });
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels, getUser, getProfileSummary: vi.fn().mockResolvedValue({ success: false }) },
        log: { fromRenderer: vi.fn() },
      },
    });
    signIn();

    await expect(authService.refreshServerModels()).resolves.toBe(true);
    expect(planModelIds()).toEqual(['qwen3.7-plus']);

    await authService.refreshAuthState();

    // The reload failed, but the previously loaded list must survive rather
    // than collapsing the plan model group to empty.
    expect(planModelIds()).toEqual(['qwen3.7-plus']);

    await vi.advanceTimersByTimeAsync(12_000);
  });

  test('retries the logged-out public catalog in the background after a transient failure', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const getPricingCatalog = vi.fn()
      .mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED'))
      .mockResolvedValueOnce({
        success: true,
        textModels: [{ modelId: 'deepseek-v4-pro', modelName: 'DeepSeek-V4-Pro' }],
      });
    vi.stubGlobal('window', {
      electron: {
        auth: { getPricingCatalog },
        log: { fromRenderer: vi.fn() },
      },
    });

    // Logged out, the network-recovery refresh reloads the public catalog.
    await expect(authService.refreshServerModels()).resolves.toBe(false);
    expect(planModelIds()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(getPricingCatalog).toHaveBeenCalledTimes(2);
    expect(planModelIds()).toEqual(['deepseek-v4-pro']);
    expect(store.getState().model.availableModels.find(model => model.isServerModel)?.accessible)
      .toBe(false);
  });

  test('stops retrying the public catalog once the user logs in', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const getPricingCatalog = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('window', {
      electron: {
        auth: { getPricingCatalog },
        log: { fromRenderer: vi.fn() },
      },
    });

    await expect(authService.refreshServerModels()).resolves.toBe(false);
    signIn();
    await vi.advanceTimersByTimeAsync(12_000);

    expect(getPricingCatalog).toHaveBeenCalledOnce();
  });

  test('falls back to the public catalog when an inconsistent login is cleared', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', {
      electron: {
        auth: {
          exchange: vi.fn().mockResolvedValue({
            success: true,
            user: {
              yid: 'enterprise-user',
              accountMode: 'enterprise',
              nickname: 'Enterprise User',
              avatarUrl: null,
            },
            quota: null,
            enterpriseContext: null,
          }),
          getPricingCatalog: vi.fn().mockResolvedValue({
            success: true,
            textModels: [{ modelId: 'deepseek-v4-pro', modelName: 'DeepSeek-V4-Pro' }],
          }),
        },
        log: { fromRenderer: vi.fn() },
      },
    });
    signIn();

    await expect(authService.handleCallback('auth-code')).resolves.toBe(false);

    expect(store.getState().auth.isLoggedIn).toBe(false);
    await vi.waitFor(() => expect(planModelIds()).toEqual(['deepseek-v4-pro']));
  });

  test('still loads plan models when the quota refresh fails', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const getModels = vi.fn().mockResolvedValue({ success: true, models: [serverModel] });
    const getQuota = vi.fn().mockResolvedValue({ success: false });
    vi.stubGlobal('window', {
      electron: {
        auth: { getModels, getQuota, getProfileSummary: vi.fn() },
        log: { fromRenderer: vi.fn() },
      },
    });
    signIn();

    await expect(authService.checkQuota()).resolves.toEqual({
      success: false,
      enterpriseQuotaAvailable: false,
    });

    expect(getModels).toHaveBeenCalledOnce();
    expect(planModelIds()).toEqual(['qwen3.7-plus']);
  });
});

describe('enterprise quota period boundary refresh', () => {
  const context = (endExclusive: string): EnterpriseAccountContext => ({
    accountMode: 'enterprise',
    enterpriseId: 1001,
    memberId: 2001,
    enterpriseName: 'Example enterprise',
    role: EnterpriseMemberRole.Member,
    permissions: {
      manageEnterprise: false,
      adjustMemberQuota: false,
      rechargeEnterprise: false,
    },
    memberQuota: {
      limit: 100,
      used: 100,
      remaining: 0,
      refreshCycle: 'natural_week',
      periodStart: '2026-08-10T00:00:00+08:00',
      periodEndExclusive: endExclusive,
    },
    enterprisePool: { total: 1000, used: 400, remaining: 600 },
    quotaStatus: {
      available: false,
      reason: EnterpriseQuotaReason.MemberMonthlyQuotaExhausted,
      errorCode: 41606,
    },
  });

  test('checks quota once after the current period boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T23:59:58+08:00'));
    store.dispatch(setLoggedIn({
      user: { yid: 'tester', nickname: 'Tester', avatarUrl: null },
      quota: null,
      ownerAccountKey: 'enterprise:tester:1001',
    }));
    const enterpriseContext = context('2026-08-17T00:00:00+08:00');
    store.dispatch(setEnterpriseAccountContext(enterpriseContext));
    const quotaSpy = vi.spyOn(authService, 'checkQuota').mockResolvedValue({
      success: true,
      enterpriseQuotaAvailable: true,
    });
    const boundaryService = authService as unknown as {
      scheduleEnterpriseQuotaBoundary: (
        value: EnterpriseAccountContext | null,
      ) => void;
    };

    boundaryService.scheduleEnterpriseQuotaBoundary(enterpriseContext);
    await vi.advanceTimersByTimeAsync(3_001);

    expect(quotaSpy).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quotaSpy).toHaveBeenCalledOnce();
  });

  test('clears the old boundary timer when enterprise context is removed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-16T23:59:58+08:00'));
    store.dispatch(setLoggedIn({
      user: { yid: 'tester', nickname: 'Tester', avatarUrl: null },
      quota: null,
      ownerAccountKey: 'enterprise:tester:1001',
    }));
    const enterpriseContext = context('2026-08-17T00:00:00+08:00');
    store.dispatch(setEnterpriseAccountContext(enterpriseContext));
    const quotaSpy = vi.spyOn(authService, 'checkQuota').mockResolvedValue({
      success: true,
      enterpriseQuotaAvailable: true,
    });
    const boundaryService = authService as unknown as {
      scheduleEnterpriseQuotaBoundary: (
        value: EnterpriseAccountContext | null,
      ) => void;
    };

    boundaryService.scheduleEnterpriseQuotaBoundary(enterpriseContext);
    boundaryService.scheduleEnterpriseQuotaBoundary(null);
    store.dispatch(setEnterpriseAccountContext(null));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(quotaSpy).not.toHaveBeenCalled();
  });
});

describe('auth state restoration', () => {
  const user = {
    yid: 'user@example.com',
    nickname: 'Lobster User',
    avatarUrl: null,
  };
  const quota = {
    planName: '专业',
    subscriptionStatus: 'active',
    creditsLimit: 1_000,
    creditsUsed: 100,
    creditsRemaining: 900,
  };

  test('an offline cold start recovers the account and models on retry without another login', async () => {
    vi.useFakeTimers();
    store.dispatch(setLoggedOut());
    store.dispatch(clearServerModels());
    const getModels = vi.fn().mockResolvedValue({
      success: true,
      models: [{ modelId: 'recovered-model', modelName: 'Recovered Model', accessible: true }],
    });
    const getUser = vi.fn()
      .mockResolvedValueOnce({
        success: false,
        status: AuthSessionStatus.TemporarilyUnavailable,
        hasCredentials: true,
        cachedUser: user,
      })
      .mockResolvedValueOnce({ success: true, user, quota, enterpriseContext: null });
    vi.spyOn(authService, 'fetchProfileSummary').mockResolvedValue(undefined);
    vi.stubGlobal('window', { electron: { auth: { getUser, getModels } } });

    await authService.refreshAuthState({ clearOnFailure: true });
    expect(store.getState().auth).toMatchObject({
      isLoading: false,
      isLoggedIn: true,
      sessionStatus: AuthSessionStatus.TemporarilyUnavailable,
      ownerAccountKey: null,
      user,
    });
    expect(getModels).not.toHaveBeenCalled();

    await authService.recoverAccount();
    expect(getUser).toHaveBeenCalledTimes(2);
    expect(store.getState().auth.sessionStatus).toBe(AuthSessionStatus.Authenticated);
    expect(store.getState().auth.ownerAccountKey).toBe('personal:user@example.com');
    expect(store.getState().model.serverModelLoadStatus).toBe(ServerModelLoadStatus.Ready);
    expect(store.getState().model.availableModels.some(model => model.id === 'recovered-model')).toBe(true);
  });

  test('restores a secondary window after another window signs in without exchanging the code again', async () => {
    const exchange = vi.fn();
    const getModels = vi.fn().mockResolvedValue({
      success: true,
      models: [{ modelId: 'signed-in-model', modelName: 'Signed-in Model', accessible: true }],
    });
    vi.spyOn(authService, 'fetchProfileSummary').mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electron: {
        auth: {
          exchange,
          getModels,
          getUser: vi.fn().mockResolvedValue({ success: true, user, quota, enterpriseContext: null }),
        },
      },
    });
    store.dispatch(setLoggedOut());

    await authService.handleSessionChanged({
      status: AuthSessionStatus.Authenticated,
      reason: AuthSessionChangeReason.UserLogin,
    });

    expect(store.getState().auth).toMatchObject({
      isLoggedIn: true,
      sessionStatus: AuthSessionStatus.Authenticated,
      user,
      quota,
    });
    expect(getModels).toHaveBeenCalledOnce();
    expect(store.getState().model.availableModels).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'signed-in-model', accessible: true }),
    ]));
    expect(exchange).not.toHaveBeenCalled();
  });

  test.each([false, true])('logout clears the window and rejects a pending restore (initially signed in: %s)', async initiallySignedIn => {
    const response = { success: true, user, quota, enterpriseContext: null };
    let resolveUser!: (value: typeof response) => void;
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: {
        auth: {
          getUser: vi.fn(() => new Promise<typeof response>(resolve => { resolveUser = resolve; })),
          getPricingCatalog: vi.fn().mockResolvedValue({ success: true, textModels: [] }),
        },
      },
    });
    store.dispatch(setLoggedOut());
    if (initiallySignedIn) {
      store.dispatch(setLoggedIn({ user, quota, ownerAccountKey: 'personal:user@example.com' }));
    }

    const refresh = authService.refreshAuthState({ clearOnFailure: true });
    const logout = authService.handleSessionChanged({
      status: AuthSessionStatus.Unauthenticated,
      reason: AuthSessionChangeReason.UserLogout,
    });
    expect(store.getState().auth.isLoggedIn).toBe(false);
    resolveUser(response);
    await Promise.all([refresh, logout]);

    expect(store.getState().auth).toMatchObject({
      isLoggedIn: false,
      sessionStatus: AuthSessionStatus.Unauthenticated,
      user: null,
      quota: null,
    });
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  test('a newer login event supersedes a pending restore in a signed-out window', async () => {
    const oldResponse = { success: true, user, quota, enterpriseContext: null };
    let resolveUser!: (value: typeof oldResponse) => void;
    const nextUser = { ...user, yid: 'next@example.com' };
    vi.spyOn(authService, 'fetchProfileSummary').mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getModels: vi.fn().mockResolvedValue({ success: true, models: [] }),
          getUser: vi.fn()
            .mockImplementationOnce(() => new Promise<typeof oldResponse>(resolve => { resolveUser = resolve; }))
            .mockResolvedValue({ ...oldResponse, user: nextUser }),
        },
      },
    });
    store.dispatch(setLoggedOut());

    const refresh = authService.refreshAuthState({ clearOnFailure: true });
    const login = authService.handleSessionChanged({
      status: AuthSessionStatus.Authenticated,
      reason: AuthSessionChangeReason.UserLogin,
    });
    resolveUser(oldResponse);
    await Promise.all([refresh, login]);

    expect(store.getState().auth.user).toEqual(nextUser);
  });

  test('preserves the current login snapshot for a temporary verification failure', async () => {
    store.dispatch(setLoggedIn({
      user,
      quota,
      ownerAccountKey: 'personal:user@example.com',
    }));
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            success: false,
            status: AuthSessionStatus.TemporarilyUnavailable,
            hasCredentials: true,
            cachedUser: user,
          }),
        },
      },
    });

    const result = await authService.refreshAuthState({ clearOnFailure: true });

    expect(result.isLoggedIn).toBe(true);
    expect(store.getState().auth).toMatchObject({
      isLoggedIn: true,
      sessionStatus: AuthSessionStatus.TemporarilyUnavailable,
      user,
      quota,
    });
  });

  test('clears the current login snapshot for terminal expiration', async () => {
    store.dispatch(setLoggedIn({
      user,
      quota,
      ownerAccountKey: 'personal:user@example.com',
    }));
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            success: false,
            status: AuthSessionStatus.Expired,
            hasCredentials: false,
          }),
          getPricingCatalog: vi.fn().mockResolvedValue({
            success: true,
            textModels: [],
          }),
        },
      },
    });

    const result = await authService.refreshAuthState({ clearOnFailure: true });

    expect(result.isLoggedIn).toBe(false);
    expect(store.getState().auth).toMatchObject({
      isLoggedIn: false,
      sessionStatus: AuthSessionStatus.Expired,
      user: null,
      quota: null,
    });
  });

  test('shows a re-login toast when the main process reports terminal expiration', async () => {
    const dispatchEvent = vi.fn();
    store.dispatch(setLoggedIn({
      user,
      quota,
      ownerAccountKey: 'personal:user@example.com',
    }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: {
        auth: {
          getPricingCatalog: vi.fn().mockResolvedValue({
            success: true,
            textModels: [],
          }),
        },
      },
    });

    await authService.handleSessionChanged({
      status: AuthSessionStatus.Expired,
      reason: AuthSessionChangeReason.RefreshRejected,
    });

    expect(store.getState().auth.sessionStatus).toBe(AuthSessionStatus.Expired);
    expect(dispatchEvent).toHaveBeenCalledOnce();
    const toastEvent = dispatchEvent.mock.calls[0][0] as CustomEvent<string>;
    expect(toastEvent.type).toBe('app:showToast');
    expect(toastEvent.detail).toContain('登录状态已过期');
  });

  test('shows the dedicated signed-out toast when enterprise membership is revoked', async () => {
    const dispatchEvent = vi.fn();
    store.dispatch(setLoggedIn({
      user,
      quota,
      ownerAccountKey: 'enterprise:user@example.com:1001',
    }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: {
        auth: {
          getPricingCatalog: vi.fn().mockResolvedValue({
            success: true,
            textModels: [],
          }),
        },
      },
    });

    await authService.handleSessionChanged({
      status: AuthSessionStatus.Expired,
      reason: AuthSessionChangeReason.EnterpriseMembershipRevoked,
    });

    expect(store.getState().auth.sessionStatus).toBe(AuthSessionStatus.Expired);
    expect(dispatchEvent).toHaveBeenCalledOnce();
    const toastEvent = dispatchEvent.mock.calls[0][0] as CustomEvent<string>;
    expect(toastEvent.type).toBe('app:showToast');
    expect(toastEvent.detail).toBe('你已被移出当前团队，已退出登录。请重新登录并选择可用身份。');
  });

  test('provides the enterprise membership revocation message in English', () => {
    i18nService.setLanguage('en', { persist: false });

    expect(i18nService.t('coworkErrorEnterpriseMembershipRevoked')).toBe(
      'You have been removed from the current team and signed out. '
      + 'Sign in again to choose an available identity.',
    );
  });

  test('discards a stale restore response after the renderer account changes', async () => {
    let resolveUser!: (value: {
      success: true;
      user: typeof user;
      quota: typeof quota;
      enterpriseContext: null;
    }) => void;
    const getUser = vi.fn(() => new Promise<{
      success: true;
      user: typeof user;
      quota: typeof quota;
      enterpriseContext: null;
    }>(resolve => {
      resolveUser = resolve;
    }));
    vi.stubGlobal('window', {
      electron: {
        auth: { getUser },
        log: { fromRenderer: vi.fn() },
      },
    });
    store.dispatch(setLoggedIn({
      user,
      quota,
      ownerAccountKey: 'personal:user@example.com',
    }));

    const refresh = authService.refreshAuthState({ clearOnFailure: true });
    const nextUser = {
      ...user,
      yid: 'next@example.com',
      nickname: 'Next User',
    };
    store.dispatch(setLoggedIn({
      user: nextUser,
      quota: null,
      ownerAccountKey: 'personal:next@example.com',
    }));
    resolveUser({
      success: true,
      user,
      quota,
      enterpriseContext: null,
    });

    await expect(refresh).resolves.toMatchObject({
      isLoggedIn: true,
      user: nextUser,
      quota: null,
    });
    expect(store.getState().auth.ownerAccountKey).toBe('personal:next@example.com');
  });

  test('does not apply a stale enterprise context after the renderer account changes', async () => {
    let resolveContext!: (value: {
      success: true;
      context: {
        enterpriseId: number;
        enterpriseName: string;
        role: EnterpriseMemberRole;
        quotaStatus: {
          available: true;
          reason: null;
        };
      };
    }) => void;
    const getContext = vi.fn(() => new Promise<{
      success: true;
      context: {
        enterpriseId: number;
        enterpriseName: string;
        role: EnterpriseMemberRole;
        quotaStatus: {
          available: true;
          reason: null;
        };
      };
    }>(resolve => {
      resolveContext = resolve;
    }));
    vi.stubGlobal('window', {
      electron: {
        auth: {
          getUser: vi.fn().mockResolvedValue({
            success: true,
            user,
            quota,
          }),
        },
        enterpriseAccount: { getContext },
        log: { fromRenderer: vi.fn() },
      },
    });
    store.dispatch(setLoggedIn({
      user,
      quota,
      ownerAccountKey: 'personal:user@example.com',
    }));

    const refresh = authService.refreshAuthState({ clearOnFailure: true });
    await vi.waitFor(() => expect(getContext).toHaveBeenCalledOnce());
    const nextUser = {
      ...user,
      yid: 'next@example.com',
      nickname: 'Next User',
    };
    store.dispatch(setLoggedIn({
      user: nextUser,
      quota: null,
      ownerAccountKey: 'personal:next@example.com',
    }));
    resolveContext({
      success: true,
      context: {
        enterpriseId: 1001,
        enterpriseName: 'Stale Enterprise',
        role: EnterpriseMemberRole.Member,
        quotaStatus: {
          available: true,
          reason: null,
        },
      },
    });

    await expect(refresh).resolves.toMatchObject({
      isLoggedIn: true,
      user: nextUser,
      quota: null,
      enterpriseContext: null,
    });
    expect(store.getState().enterpriseAccount.context).toBeNull();
    expect(store.getState().auth.ownerAccountKey).toBe('personal:next@example.com');
  });

  test('init hydrates personal account and cached models via SWR without blocking on live getUser', async () => {
    const cachedUser = {
      id: 1,
      yid: 'cached@example.com',
      nickname: 'Cached User',
    };
    const cachedQuota = {
      subscriptionStatus: 'pro',
      remainingCredits: 320,
    };
    const cachedModels = [
      {
        modelId: 'deepseek-v4',
        modelName: 'DeepSeek V4',
        provider: 'LobsterAI',
        apiFormat: 'openai',
        accessible: true,
      },
    ];
    let resolveLiveGetUser!: (value: unknown) => void;
    const getUser = vi.fn(() => new Promise((resolve) => {
      resolveLiveGetUser = resolve;
    }));
    const getCachedSnapshot = vi.fn().mockResolvedValue({
      success: true,
      hasCredentials: true,
      cachedUser,
      cachedQuota,
      cachedModels,
      cachedEnterpriseContext: null,
    });
    const getModels = vi.fn().mockResolvedValue({ success: true, models: cachedModels });
    const getPricingCatalog = vi.fn().mockResolvedValue({ success: true, textModels: [] });

    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electron: {
        auth: {
          getPendingCallback: vi.fn().mockResolvedValue(null),
          getCachedSnapshot,
          getUser,
          getModels,
          getPricingCatalog,
          onCallback: vi.fn(() => () => undefined),
          onLifecycleEvent: vi.fn(() => () => undefined),
          onQuotaChanged: vi.fn(() => () => undefined),
          onSessionChanged: vi.fn(() => () => undefined),
        },
        enterpriseAccount: {
          onContextInvalidated: vi.fn(() => () => undefined),
        },
        modelPresets: {
          getPreferences: vi.fn().mockResolvedValue({ success: true, data: {} }),
        },
        window: {
          onStateChanged: vi.fn(() => () => undefined),
        },
        log: { fromRenderer: vi.fn() },
      },
    });

    // Must settle immediately even while getUser() is still pending.
    await authService.init();

    expect(getCachedSnapshot).toHaveBeenCalledOnce();
    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.isLoggedIn).toBe(true);
    expect(store.getState().auth.user?.yid).toBe('cached@example.com');
    expect(store.getState().model.availableModels.filter(m => m.isServerModel).map(m => m.id))
      .toEqual(['deepseek-v4']);
    expect(getUser).toHaveBeenCalledOnce();

    resolveLiveGetUser({
      success: true,
      user: { ...cachedUser, nickname: 'Fresh User' },
      quota: cachedQuota,
    });
    await vi.waitFor(() => {
      expect(store.getState().auth.user?.nickname).toBe('Fresh User');
    });
  });

  test('init marks unauthenticated immediately when cached snapshot reports no credentials', async () => {
    const getUser = vi.fn();
    const getCachedSnapshot = vi.fn().mockResolvedValue({
      success: true,
      hasCredentials: false,
      cachedUser: null,
      cachedQuota: null,
      cachedModels: null,
      cachedEnterpriseContext: null,
    });
    const getPricingCatalog = vi.fn().mockResolvedValue({ success: true, textModels: [] });

    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electron: {
        auth: {
          getPendingCallback: vi.fn().mockResolvedValue(null),
          getCachedSnapshot,
          getUser,
          getPricingCatalog,
          onCallback: vi.fn(() => () => undefined),
          onLifecycleEvent: vi.fn(() => () => undefined),
          onQuotaChanged: vi.fn(() => () => undefined),
          onSessionChanged: vi.fn(() => () => undefined),
        },
        enterpriseAccount: {
          onContextInvalidated: vi.fn(() => () => undefined),
        },
        window: {
          onStateChanged: vi.fn(() => () => undefined),
        },
        log: { fromRenderer: vi.fn() },
      },
    });

    await authService.init();

    expect(getCachedSnapshot).toHaveBeenCalledOnce();
    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.isLoggedIn).toBe(false);
    expect(getUser).not.toHaveBeenCalled();
  });

  test('hydrateCachedSnapshot restores cached auth and models without remote calls and skips once signed in', async () => {
    const getCachedSnapshot = vi.fn().mockResolvedValue({
      success: true,
      hasCredentials: true,
      cachedUser: { yid: 'cached@example.com', userId: '6', nickname: 'Cached', avatarUrl: null },
      cachedQuota: null,
      cachedModels: [{
        modelId: modelPresetModelId(ModelPresetId.Balanced),
        presetId: ModelPresetId.Balanced,
        modelName: '快速',
        provider: 'LobsterAI',
        apiFormat: 'openai',
        accessible: true,
      }],
      cachedEnterpriseContext: null,
    });
    const getUser = vi.fn();
    const getPricingCatalog = vi.fn();

    vi.stubGlobal('window', {
      electron: {
        auth: { getCachedSnapshot, getUser, getPricingCatalog },
        modelPresets: { getPreferences: vi.fn().mockResolvedValue({ success: true, data: {} }) },
        log: { fromRenderer: vi.fn() },
      },
    });

    await authService.hydrateCachedSnapshot();

    expect(getCachedSnapshot).toHaveBeenCalledOnce();
    expect(store.getState().auth.isLoggedIn).toBe(true);
    expect(store.getState().auth.ownerAccountKey).toBe('personal:6');
    expect(store.getState().model.availableModels.some(m => m.id === modelPresetModelId(ModelPresetId.Balanced))).toBe(true);
    expect(getUser).not.toHaveBeenCalled();
    expect(getPricingCatalog).not.toHaveBeenCalled();

    // Calling again once already hydrated must not overwrite live state with cache.
    await authService.hydrateCachedSnapshot();
    expect(getCachedSnapshot).toHaveBeenCalledOnce();
  });

  test('hydrateCachedSnapshot leaves unauthenticated state alone and discards stale snapshots', async () => {
    let resolveSnapshot!: (value: unknown) => void;
    const getCachedSnapshot = vi.fn()
      .mockResolvedValueOnce({ success: true, hasCredentials: false })
      .mockImplementationOnce(() => new Promise(resolve => { resolveSnapshot = resolve; }));
    const getPricingCatalog = vi.fn();

    vi.stubGlobal('window', {
      electron: {
        auth: { getCachedSnapshot, getPricingCatalog },
        modelPresets: { getPreferences: vi.fn().mockResolvedValue({ success: true, data: {} }) },
        log: { fromRenderer: vi.fn() },
      },
    });

    await authService.hydrateCachedSnapshot();
    expect(store.getState().auth.isLoggedIn).toBe(false);
    expect(getPricingCatalog).not.toHaveBeenCalled();

    const pending = authService.hydrateCachedSnapshot();
    store.dispatch(setLoggedIn({
      user: { yid: 'newer@example.com', userId: '99', nickname: 'Newer', avatarUrl: null },
      quota: null,
      ownerAccountKey: 'personal:99',
    }));
    resolveSnapshot({
      success: true,
      hasCredentials: true,
      cachedUser: { yid: 'stale@example.com', userId: '6', nickname: 'Stale', avatarUrl: null },
      cachedQuota: null,
      cachedModels: [],
      cachedEnterpriseContext: null,
    });
    await pending;

    expect(store.getState().auth.ownerAccountKey).toBe('personal:99');
  });
});

describe('lightweight credits activity refresh', () => {
  test('refreshes only profile summary on credits activity when a display surface is active', async () => {
    vi.useFakeTimers();
    const activityListeners: Array<() => void> = [];
    const getProfileSummary = vi.fn().mockResolvedValue({
      success: true,
      data: {
        id: 6,
        nickname: 'User',
        avatarUrl: null,
        totalCreditsRemaining: 420,
        creditItems: [],
      },
    });
    const getQuota = vi.fn();
    const getModels = vi.fn().mockResolvedValue({ success: true, models: [] });

    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      electron: {
        auth: {
          getPendingCallback: vi.fn().mockResolvedValue(null),
          getCachedSnapshot: vi.fn().mockResolvedValue({
            success: true,
            hasCredentials: true,
            cachedUser: { yid: 'user@example.com', userId: '6', nickname: 'User', avatarUrl: null },
            cachedQuota: null,
            cachedModels: [],
            cachedEnterpriseContext: null,
          }),
          getUser: vi.fn().mockResolvedValue({
            success: true,
            user: { yid: 'user@example.com', userId: '6', nickname: 'User', avatarUrl: null },
            quota: null,
          }),
          getQuota,
          getModels,
          getPricingCatalog: vi.fn().mockResolvedValue({ success: true, textModels: [] }),
          getProfileSummary,
          onCallback: vi.fn(() => () => undefined),
          onLifecycleEvent: vi.fn(() => () => undefined),
          onQuotaChanged: vi.fn(() => () => undefined),
          onCreditsActivity: vi.fn((cb: () => void) => {
            activityListeners.push(cb);
            return () => {
              const idx = activityListeners.indexOf(cb);
              if (idx >= 0) activityListeners.splice(idx, 1);
            };
          }),
          onSessionChanged: vi.fn(() => () => undefined),
        },
        enterpriseAccount: {
          getContext: vi.fn().mockResolvedValue({ success: true, context: null }),
          onContextInvalidated: vi.fn(() => () => undefined),
        },
        modelPresets: {
          getPreferences: vi.fn().mockResolvedValue({ success: true, data: {} }),
        },
        window: {
          onStateChanged: vi.fn(() => () => undefined),
        },
        log: { fromRenderer: vi.fn() },
      },
    });

    await authService.init();
    await vi.runAllTimersAsync();
    getProfileSummary.mockClear();
    getQuota.mockClear();
    getModels.mockClear();

    const releaseSurface = authService.acquireCreditsDisplaySurface();
    activityListeners.forEach(listener => listener());
    await vi.advanceTimersByTimeAsync(4_000);

    expect(getProfileSummary).toHaveBeenCalledTimes(1);
    expect(getQuota).not.toHaveBeenCalled();
    expect(getModels).not.toHaveBeenCalled();
    expect(store.getState().auth.profileSummary?.totalCreditsRemaining).toBe(420);

    releaseSurface();
  });
});
