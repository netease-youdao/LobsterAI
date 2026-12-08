import { describe, expect, test } from 'vitest';

import { ModelPresetId } from '../../shared/modelPresets/constants';
import {
  buildImModelCatalogEntries,
  formatImModelAmbiguousReply,
  formatImModelListReply,
  ImModelEntryKind,
  ImModelSelectionCache,
  ImModelSourceKind,
  matchImModelQuery,
} from './imModelCatalog';

describe('imModelCatalog', () => {
  const sampleCatalog = () => buildImModelCatalogEntries({
    presets: [
      { presetId: ModelPresetId.Balanced, accessible: true },
      { presetId: ModelPresetId.Ultimate, accessible: true },
    ],
    serverModels: [
      { modelId: 'yd-fast', modelName: 'Duplicate preset', accessible: true },
      { modelId: 'deepseek-v3.2', modelName: 'DeepSeek V3.2', provider: 'deepseek', accessible: true },
      { modelId: 'claude-sonnet-4-6', modelName: 'Claude Sonnet 4.6', provider: 'anthropic', accessible: true },
      { modelId: 'locked-model', modelName: 'Locked', provider: 'openai', accessible: false },
    ],
    customProviders: [
      {
        providerKey: 'deepseek',
        enabled: true,
        apiKey: 'sk-test',
        models: [
          { id: 'deepseek-chat', name: 'DeepSeek Chat' },
          { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
        ],
      },
      {
        providerKey: 'ollama',
        enabled: true,
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: [{ id: 'qwen3:32b', name: 'Qwen 3 32B' }],
      },
      {
        providerKey: 'openai',
        enabled: false,
        apiKey: 'sk-disabled',
        models: [{ id: 'gpt-5', name: 'GPT-5' }],
      },
      {
        providerKey: 'anthropic',
        enabled: true,
        apiKey: '',
        baseUrl: 'https://api.anthropic.com',
        models: [{ id: 'claude-opus', name: 'Claude Opus' }],
      },
    ],
  });

  test('builds grouped catalog filtering inaccessible and unconfigured entries', () => {
    const catalog = sampleCatalog();
    expect(catalog.map(e => [e.kind, e.ref])).toEqual([
      [ImModelEntryKind.Preset, 'lobsterai-server/yd-fast'],
      [ImModelEntryKind.Preset, 'lobsterai-server/yd-ultra'],
      [ImModelEntryKind.Server, 'lobsterai-server/deepseek-v3.2'],
      [ImModelEntryKind.Server, 'lobsterai-server/claude-sonnet-4-6'],
      [ImModelEntryKind.Custom, 'deepseek/deepseek-chat'],
      [ImModelEntryKind.Custom, 'deepseek/deepseek-reasoner'],
      [ImModelEntryKind.Custom, 'ollama/qwen3:32b'],
    ]);
  });

  test('matches reset, numeric cache, exact ref, aliases, fuzzy, ambiguous, and errors', () => {
    const catalog = sampleCatalog();

    expect(matchImModelQuery('default', catalog)).toEqual({ kind: 'reset' });
    expect(matchImModelQuery('默认', catalog)).toEqual({ kind: 'reset' });

    // Numeric selection against cached displayed list.
    const picked = matchImModelQuery('2', catalog, catalog.slice(0, 3));
    expect(picked).toMatchObject({
      kind: 'matched',
      entry: { ref: 'lobsterai-server/yd-ultra', presetId: ModelPresetId.Ultimate },
    });
    expect(matchImModelQuery('5', catalog, catalog.slice(0, 3))).toEqual({
      kind: 'out-of-range',
      index: 5,
      max: 3,
    });

    // Exact provider/model ref.
    expect(matchImModelQuery('deepseek/deepseek-chat', catalog)).toMatchObject({
      kind: 'matched',
      entry: { ref: 'deepseek/deepseek-chat' },
    });

    // Preset Chinese alias.
    expect(matchImModelQuery('旗舰', catalog)).toMatchObject({
      kind: 'matched',
      entry: { presetId: ModelPresetId.Ultimate },
    });

    // Exact bare model id.
    expect(matchImModelQuery('claude-sonnet-4-6', catalog)).toMatchObject({
      kind: 'matched',
      entry: { ref: 'lobsterai-server/claude-sonnet-4-6' },
    });

    // Fuzzy single match.
    expect(matchImModelQuery('qwen3', catalog)).toMatchObject({
      kind: 'matched',
      entry: { ref: 'ollama/qwen3:32b' },
    });

    // Ambiguous fuzzy match across multiple deepseek models.
    const ambiguous = matchImModelQuery('deepseek', catalog);
    expect(ambiguous.kind).toBe('ambiguous');
    if (ambiguous.kind === 'ambiguous') {
      expect(ambiguous.matches.length).toBe(3);
      const formatted = formatImModelAmbiguousReply(ambiguous.matches);
      expect(formatted.displayed).toHaveLength(3);
      expect(formatted.text).toContain('1. ');
      expect(formatted.text).toContain('3. ');
    }

    expect(matchImModelQuery('nonexistent-xyz', catalog)).toEqual({
      kind: 'not-found',
      query: 'nonexistent-xyz',
    });
  });

  test('caches numbered lists with TTL and formats truncated lists', () => {
    const catalog = sampleCatalog();
    const cache = new ImModelSelectionCache(1_000);
    cache.set('q1', catalog, 5_000);
    expect(cache.get('q1', 5_500)).toHaveLength(catalog.length);
    expect(cache.get('q1', 6_000)).toBeUndefined();

    const formatted = formatImModelListReply(
      {
        ref: 'deepseek/deepseek-chat',
        label: 'deepseek/deepseek-chat',
        source: ImModelSourceKind.Session,
        thinkingLevel: 'high',
      },
      catalog,
      3,
    );
    expect(formatted.displayed).toHaveLength(3);
    expect(formatted.text).toContain('deepseek/deepseek-chat');
    expect(formatted.text).toContain('high');
    expect(formatted.text).toContain('1. ');
    expect(formatted.text).toContain('3. ');
  });
});
