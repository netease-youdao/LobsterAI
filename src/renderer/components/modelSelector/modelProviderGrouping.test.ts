import { describe, expect, test } from 'vitest';

import type { Model } from '../../store/slices/modelSlice';
import {
  estimateGroupedModelListHeight,
  formatModelProviderLabel,
  getCustomProviderAccentClassName,
  groupModelsByProvider,
  resolveCustomModelProviderLabel,
} from './modelProviderGrouping';

describe('formatModelProviderLabel', () => {
  test('returns provider name as-is for built-in and named custom providers', () => {
    expect(formatModelProviderLabel({
      provider: 'DeepSeek',
      providerHost: 'api.deepseek.com',
      isUnnamedCustomProvider: false,
    })).toBe('DeepSeek');

    expect(formatModelProviderLabel({
      provider: '公司内网中转',
      providerHost: 'llm.corp.internal',
      isUnnamedCustomProvider: false,
    })).toBe('公司内网中转');
  });

  test('appends sanitized host to unnamed custom provider default name', () => {
    expect(formatModelProviderLabel({
      provider: 'Custom0',
      providerHost: 'api.siliconflow.cn',
      isUnnamedCustomProvider: true,
    })).toBe('Custom0 · api.siliconflow.cn');
  });

  test('falls back to CustomN when unnamed custom provider has no host', () => {
    expect(formatModelProviderLabel({
      provider: 'Custom0',
      isUnnamedCustomProvider: true,
    })).toBe('Custom0');
  });

  test('returns empty string for missing provider', () => {
    expect(formatModelProviderLabel(null)).toBe('');
    expect(formatModelProviderLabel({})).toBe('');
  });
});

describe('resolveCustomModelProviderLabel', () => {
  test('prefers live catalog metadata so renamed custom providers drop the host suffix immediately', () => {
    const persisted = {
      provider: 'Custom0',
      providerHost: 'api.siliconflow.cn',
      isUnnamedCustomProvider: true,
    };
    const renamedLive = {
      provider: '硅基流动',
      providerHost: 'api.siliconflow.cn',
      isUnnamedCustomProvider: false,
    };
    expect(resolveCustomModelProviderLabel(persisted, renamedLive)).toBe('硅基流动');
  });

  test('preserves Custom0 · host when live metadata is still unnamed', () => {
    const persisted = { provider: 'Custom0' };
    const unnamedLive = {
      provider: 'Custom0',
      providerHost: 'api.siliconflow.cn',
      isUnnamedCustomProvider: true,
    };
    expect(resolveCustomModelProviderLabel(persisted, unnamedLive)).toBe('Custom0 · api.siliconflow.cn');
  });
});

describe('groupModelsByProvider', () => {
  test('groups models by providerKey in first-seen order even when non-adjacent', () => {
    const models: Model[] = [
      {
        id: 'deepseek-v4',
        name: 'DeepSeek-V4.1-Flash-1017',
        provider: 'DeepSeek',
        providerKey: 'deepseek',
        providerHost: 'api.deepseek.com',
      },
      {
        id: 'deepseek-v4',
        name: 'DeepSeek-V4.1-Flash-1017',
        provider: 'Custom0',
        providerKey: 'custom_0',
        providerHost: 'api.siliconflow.cn',
        isUnnamedCustomProvider: true,
      },
      {
        id: 'deepseek-chat',
        name: 'DeepSeek Chat',
        provider: 'DeepSeek',
        providerKey: 'deepseek',
      },
      {
        id: 'kimi-k3',
        name: 'Kimi K3.1 Pro',
        provider: 'Custom0',
        providerKey: 'custom_0',
        providerHost: 'api.siliconflow.cn',
        isUnnamedCustomProvider: true,
      },
    ];

    const sections = groupModelsByProvider(models);
    expect(sections).toHaveLength(2);
    expect(sections[0]).toMatchObject({
      providerKey: 'deepseek',
      providerLabel: 'DeepSeek',
      providerHost: 'api.deepseek.com',
      isUnnamedCustomProvider: false,
      isCustomProviderSlot: false,
    });
    expect(sections[0].items.map(m => m.id)).toEqual(['deepseek-v4', 'deepseek-chat']);

    expect(sections[1]).toMatchObject({
      providerKey: 'custom_0',
      providerLabel: 'Custom0',
      providerHost: 'api.siliconflow.cn',
      isUnnamedCustomProvider: true,
      isCustomProviderSlot: true,
    });
    expect(sections[1].items.map(m => m.id)).toEqual(['deepseek-v4', 'kimi-k3']);
  });
});

describe('getCustomProviderAccentClassName', () => {
  test('assigns distinct deterministic classes across consecutive custom slots', () => {
    const classes = ['custom_0', 'custom_1', 'custom_2', 'custom_3', 'custom_4', 'custom_5']
      .map(getCustomProviderAccentClassName);
    expect(new Set(classes).size).toBe(6);
    expect(getCustomProviderAccentClassName('custom_0')).toBe(getCustomProviderAccentClassName('custom_6'));
  });
});

describe('estimateGroupedModelListHeight', () => {
  test('includes provider section headers and caps at maxHeight', () => {
    const models: Model[] = [
      { id: 'm1', name: 'M1', provider: 'A', providerKey: 'a' },
      { id: 'm2', name: 'M2', provider: 'B', providerKey: 'b' },
    ];
    expect(estimateGroupedModelListHeight({
      models,
      rowHeight: 36,
      headerHeight: 28,
      verticalPadding: 8,
      maxHeight: 288,
    })).toBe(2 * 36 + 2 * 28 + 8);

    expect(estimateGroupedModelListHeight({
      models,
      rowHeight: 36,
      headerHeight: 28,
      verticalPadding: 8,
      maxHeight: 100,
    })).toBe(100);
  });
});
