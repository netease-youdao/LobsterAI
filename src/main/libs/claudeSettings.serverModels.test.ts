import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}));

import { ModelPresetId } from '../../shared/modelPresets/constants';
import {
  clearServerModelMetadata,
  evaluateServerModelRunGate,
  getAllServerModelMetadata,
  getServerModelMetadata,
  ServerModelRunGateReason,
  updateServerModelMetadata,
  updateServerModelMetadataFromResponse,
} from './claudeSettings';
import { runStartupCacheWarmup } from './startupCacheWarmup';

beforeEach(() => {
  clearServerModelMetadata();
  vi.restoreAllMocks();
});

describe('server model metadata cache', () => {
  test('detects per-model output changes and clearing without retaining invalid limits', () => {
    const preview = { modelId: 'kimi-1218-preview', contextWindow: 262_144 };
    const other = { modelId: 'other', maxTokens: 4_096 };
    const refresh = (maxTokens?: number) => updateServerModelMetadataFromResponse([
      { ...preview, maxTokens }, other,
    ]);
    expect(refresh()).toBe(true);
    expect(refresh(65_536)).toBe(true);
    expect(getServerModelMetadata(preview.modelId)?.maxTokens).toBe(65_536);
    expect(refresh(65_536)).toBe(false);
    expect(refresh(16_384)).toBe(true);
    expect(refresh()).toBe(true);
    for (const invalid of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(refresh(invalid)).toBe(false);
      expect(getServerModelMetadata(preview.modelId)?.maxTokens).toBeUndefined();
    }
    expect(getServerModelMetadata(other.modelId)?.maxTokens).toBe(4_096);
  });

  test('keeps K3 catalog capacity while syncing a smaller server request budget', () => {
    const k3 = { modelId: 'kimi-k3', runtimeProfile: 'moonshot-kimi-k3' };
    expect(updateServerModelMetadataFromResponse([k3])).toBe(true);
    expect(updateServerModelMetadataFromResponse([{ ...k3, maxTokens: 65_536 }])).toBe(true);
    expect(getAllServerModelMetadata()[0]).toMatchObject({ maxTokens: 1_048_576, requestMaxTokens: 65_536 });
    expect(updateServerModelMetadataFromResponse([{ ...k3, maxTokens: 65_536 }])).toBe(false);
    expect(updateServerModelMetadataFromResponse([k3])).toBe(true);
    expect(getServerModelMetadata(k3.modelId)?.requestMaxTokens).toBeUndefined();
  });

  test('retains access decisions in both getters and detects permission changes', () => {
    const base = { modelId: 'chat', accessible: true };
    expect(updateServerModelMetadata([base])).toBe(true);
    expect(getServerModelMetadata('chat')?.accessible).toBe(true);
    expect(getAllServerModelMetadata()[0].accessible).toBe(true);
    expect(updateServerModelMetadata([base])).toBe(false);
    expect(updateServerModelMetadata([{ ...base, accessible: false }])).toBe(true);
    expect(getServerModelMetadata('chat')?.accessible).toBe(false);
    expect(getAllServerModelMetadata()[0].accessible).toBe(false);
    expect(updateServerModelMetadata([{ ...base, accessible: false }])).toBe(false);
    expect(updateServerModelMetadata([base])).toBe(true);
    expect(updateServerModelMetadata([{ modelId: 'chat' }])).toBe(true);
    expect(getAllServerModelMetadata()[0].accessible).toBeUndefined();
  });

  test('preserves K3 runtime and agentic capability metadata', () => {
    expect(updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      thinkingConfig: undefined,
      supportsToolCalling: true,
      agenticReady: true,
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
    }])).toBe(true);

    expect(getAllServerModelMetadata()).toEqual([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      supportsToolCalling: true,
      agenticReady: true,
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
      explicitContextCache: undefined,
    }]);
  });

  test('overrides untrusted K3 capability values with the client runtime profile', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: false,
      supportsVideo: false,
      supportsThinking: false,
      supportsToolCalling: false,
      agenticReady: false,
      contextWindow: 4_096,
      maxTokens: 1_024,
    }]);

    expect(getAllServerModelMetadata()[0]).toMatchObject({
      runtimeProfile: 'moonshot-kimi-k3',
      supportsImage: true,
      supportsVideo: true,
      supportsThinking: true,
      supportsToolCalling: false,
      agenticReady: false,
      contextWindow: 1_048_576,
      maxTokens: 1_048_576,
    });
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.ToolCallingUnavailable,
    });
  });

  test('selectable managed profiles keep the current server budget as their default', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner', provider: 'moonshot', apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3', contextWindow: 400_000,
      contextWindowOptions: [400_000, 1_000_000],
    }]);
    expect(getAllServerModelMetadata()[0]).toMatchObject({
      contextWindow: 400_000, contextWindowOptions: [400_000, 1_000_000],
    });
  });

  test('treats identical metadata as unchanged', () => {
    const metadata = [{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: false,
    }];

    expect(updateServerModelMetadata(metadata)).toBe(true);
    expect(updateServerModelMetadata(metadata)).toBe(false);
  });

  test('derives every model preset context window from a server response', () => {
    const response = [
      { modelId: 'yd-fast', presetId: ModelPresetId.Balanced, contextWindow: 400_000 },
      { modelId: 'deepseek-flash-YoudaoInner', presetId: null, contextWindow: 1_000_000 },
    ];

    expect(updateServerModelMetadataFromResponse(response)).toBe(true);
    expect(getAllServerModelMetadata().map(model => model.presetContextWindows)).toEqual([
      { [ModelPresetId.Balanced]: 400_000 },
      { [ModelPresetId.Balanced]: 400_000 },
    ]);
    expect(updateServerModelMetadataFromResponse(response)).toBe(false);
  });

  test('keeps a startup-warmed cache unchanged for the same models response', async () => {
    const response = [
      { modelId: 'yd-fast', presetId: ModelPresetId.Balanced, contextWindow: 400_000 },
      { modelId: 'deepseek-flash-YoudaoInner', presetId: null, contextWindow: 1_000_000 },
    ];
    const fetchWithAuth = vi.fn(async (url: string) => new Response(JSON.stringify(
      url.includes('/api/user/quota')
        ? { code: 0, data: { subscriptionStatus: 'free' } }
        : { code: 0, data: response },
    ), { status: 200 }));

    await runStartupCacheWarmup({
      serverBaseUrl: 'https://lobster.test',
      fetchWithAuth,
      appendKeyfromQuery: url => url,
      cachedSubscriptionStatus: 'free',
      clientVersion: '2026.10.19',
      t: key => key,
    });

    // The renderer's first model fetch must not restage the startup config.
    expect(updateServerModelMetadataFromResponse(response)).toBe(false);
  });

  test('preserves valid thinking configuration and detects config changes', () => {
    const base = {
      modelId: 'deepseek-v4-flash',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
          { level: 'max', openclawLevel: 'xhigh' },
        ],
        defaultLevel: 'high',
      },
      requestCapabilities: ['lobsterai-options-v1', 'future-options-v2'],
    };

    expect(updateServerModelMetadata([base])).toBe(true);
    expect(getAllServerModelMetadata()[0].thinkingConfig).toEqual(base.thinkingConfig);
    expect(getAllServerModelMetadata()[0].requestCapabilities).toEqual([
      'lobsterai-options-v1',
    ]);
    expect(updateServerModelMetadata([base])).toBe(false);
    expect(updateServerModelMetadata([{
      ...base,
      thinkingConfig: { ...base.thinkingConfig, defaultLevel: 'max' },
    }])).toBe(true);
  });

  test('ignores invalid thinking configuration', () => {
    updateServerModelMetadata([{
      modelId: 'deepseek-v4-flash',
      supportsThinking: true,
      thinkingConfig: {
        options: [
          { level: 'off', openclawLevel: 'off' },
          { level: 'high', openclawLevel: 'high' },
        ],
        defaultLevel: 'max',
      },
    }]);

    expect(getAllServerModelMetadata()[0].thinkingConfig).toBeUndefined();
  });

  test('rejects an unknown runtime profile without exposing it to config consumers', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(updateServerModelMetadata([{
      modelId: 'future-model',
      runtimeProfile: 'server-controlled-compat-json',
    }])).toBe(true);
    expect(getAllServerModelMetadata()[0].runtimeProfile).toBeUndefined();
    expect(evaluateServerModelRunGate('future-model')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileUnsupported,
    });
    expect(updateServerModelMetadata([{
      modelId: 'future-model',
      runtimeProfile: 'server-controlled-compat-json',
    }])).toBe(false);
  });
});

describe('server model run gate', () => {
  test('fails closed when exact metadata is missing', () => {
    expect(evaluateServerModelRunGate('missing-model')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.MetadataMissing,
    });
  });

  test('allows ordinary server models without K3-specific gates', () => {
    updateServerModelMetadata([{
      modelId: 'qwen3.7-plus-YoudaoInner',
      supportsToolCalling: false,
      agenticReady: false,
    }]);

    expect(evaluateServerModelRunGate('qwen3.7-plus-YoudaoInner')).toMatchObject({
      allowed: true,
      metadata: { modelId: 'qwen3.7-plus-YoudaoInner' },
    });
  });

  test('requires both tool calling and agentic readiness for package K3', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: false,
      agenticReady: true,
    }]);
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.ToolCallingUnavailable,
    });

    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: false,
    }]);
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.AgenticNotReady,
    });

    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: true,
    }]);
    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toMatchObject({
      allowed: true,
      metadata: {
        modelId: 'kimi-k3-YoudaoInner',
        runtimeProfile: 'moonshot-kimi-k3',
      },
    });
  });

  test('fails closed for a precise K3 candidate without a runtime profile', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'openai',
      supportsToolCalling: true,
      agenticReady: true,
    }]);

    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileMissing,
    });
  });

  test('recognizes the controlled K3 package id even when provider metadata is missing', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      apiFormat: 'openai',
      supportsToolCalling: true,
      agenticReady: true,
    }]);

    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.RuntimeProfileMissing,
    });
  });

  test('requires the OpenAI transport for the K3 profile', () => {
    updateServerModelMetadata([{
      modelId: 'kimi-k3-YoudaoInner',
      modelName: 'Kimi K3',
      provider: 'moonshot',
      apiFormat: 'anthropic',
      runtimeProfile: 'moonshot-kimi-k3',
      supportsToolCalling: true,
      agenticReady: true,
    }]);

    expect(evaluateServerModelRunGate('kimi-k3-YoudaoInner')).toEqual({
      allowed: false,
      reason: ServerModelRunGateReason.TransportUnsupported,
    });
  });
});
