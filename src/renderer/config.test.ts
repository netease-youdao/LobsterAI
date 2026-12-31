import { ApiFormat, ProviderName } from '@shared/providers';
import { expect, test } from 'vitest';

import {
  defaultConfig,
  extractProviderHost,
  getCustomProviderDefaultName,
  getProviderDisplayName,
  getVisibleProviders,
  isCustomProvider,
  isUnnamedCustomProvider,
  ShortcutAction,
} from './config';

test('isCustomProvider: custom_0 is custom', () => {
  expect(isCustomProvider('custom_0')).toBe(true);
});

test('isCustomProvider: custom_1 is custom', () => {
  expect(isCustomProvider('custom_1')).toBe(true);
});

test('isCustomProvider: custom_99 is custom', () => {
  expect(isCustomProvider('custom_99')).toBe(true);
});

test('isCustomProvider: openai is not custom', () => {
  expect(isCustomProvider('openai')).toBe(false);
});

test('isCustomProvider: deepseek is not custom', () => {
  expect(isCustomProvider('deepseek')).toBe(false);
});

test('isCustomProvider: empty string is not custom', () => {
  expect(isCustomProvider('')).toBe(false);
});

test('isCustomProvider: "custom" without underscore is not custom', () => {
  expect(isCustomProvider('custom')).toBe(false);
});

test('getCustomProviderDefaultName: custom_0 -> Custom0', () => {
  expect(getCustomProviderDefaultName('custom_0')).toBe('Custom0');
});

test('getCustomProviderDefaultName: custom_1 -> Custom1', () => {
  expect(getCustomProviderDefaultName('custom_1')).toBe('Custom1');
});

test('getCustomProviderDefaultName: custom_42 -> Custom42', () => {
  expect(getCustomProviderDefaultName('custom_42')).toBe('Custom42');
});

test('getProviderDisplayName: built-in provider capitalizes first letter', () => {
  expect(getProviderDisplayName('openai')).toBe('OpenAI');
});

test('getProviderDisplayName: built-in provider with no config', () => {
  expect(getProviderDisplayName('deepseek')).toBe('DeepSeek');
});

test('getProviderDisplayName: custom provider without config uses default name', () => {
  expect(getProviderDisplayName('custom_0')).toBe('Custom0');
});

test('getProviderDisplayName: custom provider with empty displayName uses default', () => {
  expect(getProviderDisplayName('custom_0', { displayName: '' })).toBe('Custom0');
});

test('getProviderDisplayName: custom provider with displayName uses it', () => {
  expect(getProviderDisplayName('custom_0', { displayName: 'My GPT' })).toBe('My GPT');
});

test('getProviderDisplayName: custom provider with undefined displayName uses default', () => {
  expect(getProviderDisplayName('custom_2', { displayName: undefined })).toBe('Custom2');
});

test('getProviderDisplayName: custom provider with whitespace-only displayName uses default', () => {
  expect(getProviderDisplayName('custom_3', { displayName: '   ' })).toBe('Custom3');
});

test('isUnnamedCustomProvider detects unnamed custom slots and ignores built-in providers', () => {
  expect(isUnnamedCustomProvider('custom_0')).toBe(true);
  expect(isUnnamedCustomProvider('custom_0', { displayName: '' })).toBe(true);
  expect(isUnnamedCustomProvider('custom_0', { displayName: '   ' })).toBe(true);
  expect(isUnnamedCustomProvider('custom_0', { displayName: 'My Relay' })).toBe(false);
  expect(isUnnamedCustomProvider('deepseek')).toBe(false);
  expect(isUnnamedCustomProvider('deepseek', { displayName: '' })).toBe(false);
});

test('extractProviderHost strips credentials, path, and default ports while keeping non-default ports', () => {
  expect(extractProviderHost('https://api.siliconflow.cn/v1')).toBe('api.siliconflow.cn');
  expect(extractProviderHost('https://api.openai.com:443/v1')).toBe('api.openai.com');
  expect(extractProviderHost('http://localhost:11434/v1')).toBe('localhost:11434');
  expect(extractProviderHost('https://user:secret@relay.corp.internal/v1?foo=bar')).toBe('relay.corp.internal');
  expect(extractProviderHost('api.example.com/v1')).toBe('api.example.com');
  expect(extractProviderHost('')).toBeUndefined();
  expect(extractProviderHost('   ')).toBeUndefined();
  expect(extractProviderHost('not a valid url')).toBeUndefined();
});

test('defaultConfig uses OpenAI-compatible DeepSeek defaults', () => {
  expect(defaultConfig.api.baseUrl).toBe('https://api.deepseek.com');
  expect(defaultConfig.providers?.[ProviderName.DeepSeek]?.apiFormat).toBe(ApiFormat.OpenAI);
  expect(defaultConfig.providers?.[ProviderName.Xiaomi]?.apiFormat).toBe(ApiFormat.OpenAI);
});

test('defaultConfig enables usage analytics by default', () => {
  expect(defaultConfig.usageAnalyticsEnabled).toBe(true);
});

test('defaultConfig gives DeepSeek V4 models 1M context', () => {
  expect(defaultConfig.providers?.[ProviderName.DeepSeek]?.models?.slice(0, 2)).toEqual([
    { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
    { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsImage: false, supportsThinking: true, contextWindow: 1_000_000 },
  ]);
});

test('defaultConfig puts Kimi K3 first for Moonshot', () => {
  expect(defaultConfig.providers?.[ProviderName.Moonshot]?.models?.[0]).toEqual({
    id: 'kimi-k3',
    name: 'Kimi K3',
    supportsImage: true,
    supportsVideo: true,
    supportsThinking: true,
    contextWindow: 1_048_576,
    maxTokens: 1_048_576,
  });
});

test('defaultConfig puts MiMo V2.6 Pro first for Xiaomi with 1M context', () => {
  expect(defaultConfig.providers?.[ProviderName.Xiaomi]?.models).toEqual([
    { id: 'mimo-v2.6-pro', name: 'MiMo V2.6 Pro', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
    { id: 'mimo-v2.5', name: 'MiMo V2.5', supportsImage: true, supportsThinking: true, contextWindow: 1_000_000 },
  ]);
});

test('defaultConfig defaults to DeepSeek V4 Flash instead of the retired deepseek-reasoner', () => {
  expect(defaultConfig.model.defaultModel).toBe('deepseek-v4-flash');
  expect(defaultConfig.model.defaultModelProvider).toBe(ProviderName.DeepSeek);
  expect(defaultConfig.providers?.[ProviderName.DeepSeek]?.models?.map(model => model.id)).not.toContain('deepseek-reasoner');
});

test('defaultConfig puts MiniMax M3 first with 1M context', () => {
  expect(defaultConfig.providers?.[ProviderName.Minimax]?.models?.[0]).toMatchObject({
    id: 'MiniMax-M3',
    name: 'MiniMax M3',
    contextWindow: 1_000_000,
  });
});

test('defaultConfig leaves agent shortcuts unset', () => {
  expect(defaultConfig.shortcuts?.[ShortcutAction.PreviousAgent]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.NextAgent]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.ShowCurrentAgentTasks]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask1]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask2]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask3]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask4]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask5]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask6]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask7]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask8]).toBe('');
  expect(defaultConfig.shortcuts?.[ShortcutAction.OpenAgentTask9]).toBe('');
});

test('getVisibleProviders exposes the same providers in zh and en, with global providers after xiaomi in zh', () => {
  const zh = getVisibleProviders('zh');
  const en = getVisibleProviders('en');

  expect(new Set(zh)).toEqual(new Set(en));
  expect(zh.length).toBe(en.length);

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

  expect(en.slice(0, 4)).toEqual([
    ProviderName.OpenAI,
    ProviderName.Anthropic,
    ProviderName.Gemini,
    ProviderName.Xai,
  ]);
});
