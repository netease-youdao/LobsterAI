import { describe, expect, test } from 'vitest';

import {
  DecisionModelProvider,
  DEFAULT_DECISION_MODEL_IDS,
  JEV_LATEST_MODEL,
} from '../../shared/decisionModel/constants';
import {
  applyDecisionModelConfigUpdate,
  DEFAULT_DECISION_MODEL_CONFIG,
  isDecisionModelActive,
  isValidDecisionEndpoint,
  normalizeDecisionModelConfig,
  toDecisionModelConfigView,
} from './decisionModelConfig';

const RELAY_ENDPOINT = 'https://relay.example.com/typesafe/v1/systemone';

describe('decision model config', () => {
  test('falls back to disabled defaults for missing or malformed stored values', () => {
    expect(normalizeDecisionModelConfig(undefined)).toEqual(DEFAULT_DECISION_MODEL_CONFIG);
    expect(normalizeDecisionModelConfig({
      enabled: 'yes',
      provider: 'unknown',
      endpoint: 3,
      apiKey: null,
    })).toEqual(DEFAULT_DECISION_MODEL_CONFIG);
  });

  test('keeps the saved key when an update omits it and clears it on an empty string', () => {
    const current = normalizeDecisionModelConfig({ enabled: true, apiKey: 'sk-or-saved-1234' });

    expect(applyDecisionModelConfigUpdate(current, { provider: DecisionModelProvider.TypeSafe }).apiKey)
      .toBe('sk-or-saved-1234');
    expect(applyDecisionModelConfigUpdate(current, { apiKey: '' }).apiKey).toBe('');
    expect(applyDecisionModelConfigUpdate(current, { apiKey: '  sk-new  ' }).apiKey).toBe('sk-new');
  });

  test('moves a key saved by older builds to the provider it was saved with', () => {
    expect(normalizeDecisionModelConfig({
      enabled: true,
      provider: DecisionModelProvider.OpenRouter,
      endpoint: '',
      apiKey: '  sk-or-legacy  ',
    })).toEqual({
      enabled: true,
      provider: DecisionModelProvider.OpenRouter,
      endpoint: '',
      model: DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.OpenRouter],
      modelIds: {},
      apiKey: 'sk-or-legacy',
      apiKeys: { [DecisionModelProvider.OpenRouter]: 'sk-or-legacy' },
    });
  });

  test('keeps each provider key when switching providers', () => {
    const legacy = normalizeDecisionModelConfig({
      enabled: true,
      provider: DecisionModelProvider.OpenRouter,
      apiKey: 'sk-or-1',
    });

    const typeSafe = applyDecisionModelConfigUpdate(legacy, {
      provider: DecisionModelProvider.TypeSafe,
      apiKey: 'ts-1',
    });
    expect(typeSafe.apiKey).toBe('ts-1');
    expect(typeSafe.apiKeys).toEqual({
      [DecisionModelProvider.OpenRouter]: 'sk-or-1',
      [DecisionModelProvider.TypeSafe]: 'ts-1',
    });

    // A saved config round-trips through the store, then switches back.
    const reloaded = normalizeDecisionModelConfig(JSON.parse(JSON.stringify(typeSafe)));
    expect(applyDecisionModelConfigUpdate(reloaded, { provider: DecisionModelProvider.OpenRouter }).apiKey)
      .toBe('sk-or-1');
    expect(applyDecisionModelConfigUpdate(reloaded, { provider: DecisionModelProvider.Compatible }).apiKey)
      .toBe('');
  });

  test('sets and clears per-provider keys, ignoring unknown or malformed entries', () => {
    const current = normalizeDecisionModelConfig({
      provider: DecisionModelProvider.TypeSafe,
      apiKeys: {
        [DecisionModelProvider.TypeSafe]: 'ts-1',
        [DecisionModelProvider.OpenRouter]: 'sk-or-1',
      },
    });

    const next = applyDecisionModelConfigUpdate(current, {
      apiKeys: {
        [DecisionModelProvider.TypeSafe]: '  ts-2  ',
        [DecisionModelProvider.OpenRouter]: '',
        [DecisionModelProvider.Compatible]: 42,
        bogus: 'x',
      },
    });
    expect(next.apiKeys).toEqual({ [DecisionModelProvider.TypeSafe]: 'ts-2' });
    expect(next.apiKey).toBe('ts-2');
  });

  test('prefers stored per-provider keys over the mirrored single key', () => {
    const config = normalizeDecisionModelConfig({
      provider: DecisionModelProvider.TypeSafe,
      apiKey: 'stale',
      apiKeys: { [DecisionModelProvider.OpenRouter]: 'sk-or-1' },
    });

    expect(config.apiKey).toBe('');
    expect(config.apiKeys).toEqual({ [DecisionModelProvider.OpenRouter]: 'sk-or-1' });
  });

  test('ignores malformed update fields instead of resetting them', () => {
    const current = {
      ...DEFAULT_DECISION_MODEL_CONFIG,
      enabled: true,
      provider: DecisionModelProvider.TypeSafe,
    };

    expect(applyDecisionModelConfigUpdate(current, { provider: 'bogus', enabled: 'no' })).toEqual(current);
    expect(applyDecisionModelConfigUpdate(current, null)).toEqual(current);
  });

  test('is active only when enabled with a key, plus a valid endpoint for compatible providers', () => {
    const enabledWithKey = { ...DEFAULT_DECISION_MODEL_CONFIG, enabled: true, apiKey: 'key' };

    expect(isDecisionModelActive({ ...DEFAULT_DECISION_MODEL_CONFIG, enabled: true })).toBe(false);
    expect(isDecisionModelActive({ ...enabledWithKey, enabled: false })).toBe(false);
    expect(isDecisionModelActive(enabledWithKey)).toBe(true);
    expect(isDecisionModelActive({ ...enabledWithKey, model: '  ' })).toBe(false);
    expect(isDecisionModelActive({
      ...enabledWithKey,
      provider: DecisionModelProvider.Compatible,
      endpoint: 'not a url',
    })).toBe(false);
    expect(isDecisionModelActive({
      ...enabledWithKey,
      provider: DecisionModelProvider.Compatible,
      endpoint: RELAY_ENDPOINT,
    })).toBe(true);
  });

  test('accepts only credential-free http(s) endpoints', () => {
    expect(isValidDecisionEndpoint(RELAY_ENDPOINT)).toBe(true);
    expect(isValidDecisionEndpoint('http://127.0.0.1:3000/v1/systemone')).toBe(true);
    expect(isValidDecisionEndpoint('ftp://relay.example.com/v1/systemone')).toBe(false);
    expect(isValidDecisionEndpoint('https://user:pass@relay.example.com/v1/systemone')).toBe(false);
    expect(isValidDecisionEndpoint('')).toBe(false);
  });

  test('defaults to the official TypeSafe provider', () => {
    expect(DEFAULT_DECISION_MODEL_CONFIG.provider).toBe(DecisionModelProvider.TypeSafe);
  });

  test('returns the saved keys for the settings field, like provider settings', () => {
    expect(toDecisionModelConfigView(normalizeDecisionModelConfig({
      enabled: true,
      apiKeys: {
        [DecisionModelProvider.TypeSafe]: 'ts-abcdef123456',
        [DecisionModelProvider.OpenRouter]: 'sk-or-abcdef',
      },
    }))).toEqual({
      enabled: true,
      provider: DecisionModelProvider.TypeSafe,
      endpoint: '',
      model: DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.TypeSafe],
      modelIds: {},
      apiKey: 'ts-abcdef123456',
      apiKeys: {
        [DecisionModelProvider.TypeSafe]: 'ts-abcdef123456',
        [DecisionModelProvider.OpenRouter]: 'sk-or-abcdef',
      },
      active: true,
    });
  });

  test('preserves legacy Jev defaults for pre-upgrade configs while keeping fresh compatible setups empty', () => {
    const legacyTypeSafe = normalizeDecisionModelConfig({
      enabled: true, provider: DecisionModelProvider.TypeSafe, apiKey: 'ts-key',
    });
    expect(legacyTypeSafe.model).toBe(DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.TypeSafe]);
    expect(legacyTypeSafe.modelIds).toEqual({});
    expect(isDecisionModelActive(legacyTypeSafe)).toBe(true);

    const legacyOpenRouter = normalizeDecisionModelConfig({
      enabled: true, provider: DecisionModelProvider.OpenRouter, apiKey: 'or-key',
    });
    expect(legacyOpenRouter.model).toBe(DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.OpenRouter]);
    expect(isDecisionModelActive(legacyOpenRouter)).toBe(true);

    const legacyCompatible = normalizeDecisionModelConfig({
      enabled: true, provider: DecisionModelProvider.Compatible, apiKey: 'relay-key', endpoint: RELAY_ENDPOINT,
    });
    expect(legacyCompatible.model).toBe(JEV_LATEST_MODEL);
    expect(legacyCompatible.modelIds).toEqual({ [DecisionModelProvider.Compatible]: JEV_LATEST_MODEL });
    expect(isDecisionModelActive(legacyCompatible)).toBe(true);

    // Switching a fresh user to Compatible does not pre-fill jev-latest.
    const freshCompatible = applyDecisionModelConfigUpdate(DEFAULT_DECISION_MODEL_CONFIG, {
      provider: DecisionModelProvider.Compatible,
      endpoint: RELAY_ENDPOINT,
      apiKey: 'radeon-key',
    });
    expect(freshCompatible.model).toBe('');
    expect(isDecisionModelActive({ ...freshCompatible, enabled: true })).toBe(false);
  });

  test('keeps custom model IDs and their case across provider changes and reloads', () => {
    const clef = normalizeDecisionModelConfig({
      enabled: true,
      provider: DecisionModelProvider.Compatible,
      endpoint: RELAY_ENDPOINT,
      apiKey: 'radeon-key',
      model: '  Clef  ',
    });
    expect(clef.model).toBe('Clef');
    expect(clef.modelIds).toEqual({ [DecisionModelProvider.Compatible]: 'Clef' });

    const openRouter = applyDecisionModelConfigUpdate(clef, {
      provider: DecisionModelProvider.OpenRouter,
      apiKey: 'openrouter-key',
      model: 'cloudflare/clef-flash',
    });
    expect(openRouter.model).toBe('cloudflare/clef-flash');
    const reloaded = normalizeDecisionModelConfig(JSON.parse(JSON.stringify(openRouter)));
    expect(applyDecisionModelConfigUpdate(reloaded, { provider: DecisionModelProvider.Compatible }))
      .toMatchObject({ model: 'Clef', apiKey: 'radeon-key' });
    expect(applyDecisionModelConfigUpdate(reloaded, { provider: DecisionModelProvider.TypeSafe }).model)
      .toBe(DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.TypeSafe]);
    expect(applyDecisionModelConfigUpdate(reloaded, { apiKey: 'replacement-key' }).model)
      .toBe('cloudflare/clef-flash');
  });

  test('ignores malformed model updates and keeps a cleared model inactive', () => {
    const current = normalizeDecisionModelConfig({ enabled: true, apiKey: 'key', model: 'custom-decider' });
    expect(applyDecisionModelConfigUpdate(current, { model: 42, modelIds: { unknown: 'x' } })).toEqual(current);
    const cleared = applyDecisionModelConfigUpdate(current, { model: '  ' });
    expect(cleared.model).toBe('');
    expect(isDecisionModelActive(cleared)).toBe(false);
    expect(normalizeDecisionModelConfig(JSON.parse(JSON.stringify(cleared))).model).toBe('');
  });
});
