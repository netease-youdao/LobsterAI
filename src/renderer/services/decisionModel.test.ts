import { describe, expect, test } from 'vitest';

import {
  type DecisionModelConfigView,
  DecisionModelErrorCode,
  DecisionModelProvider,
  DEFAULT_DECISION_MODEL_IDS,
} from '../../shared/decisionModel/constants';
import {
  buildProviderChangePatch,
  decisionModelConnectionDraft,
  draftApiKey,
  draftFromView,
  draftModel,
  filterDecisionModelCandidates,
  formatDecisionModelTestResult,
  hasSameDiscoverySource,
  isConnectionDirty,
  isDraftDirty,
  resolveDecisionModelDiscoveryAvailability,
} from './decisionModel';

const saved: DecisionModelConfigView = {
  enabled: true,
  active: true,
  provider: DecisionModelProvider.Compatible,
  endpoint: 'https://developer.amd.com.cn/radeon/api/v1/systemone',
  apiKey: 'radeon-key',
  apiKeys: { [DecisionModelProvider.Compatible]: 'radeon-key', [DecisionModelProvider.OpenRouter]: 'or-key' },
  model: 'Clef',
  modelIds: { [DecisionModelProvider.Compatible]: 'Clef', [DecisionModelProvider.OpenRouter]: 'cloudflare/clef-flash' },
};

describe('decision model settings draft', () => {
  test('model edits participate in save/discard and whitespace alone stays clean', () => {
    const draft = draftFromView(saved);
    expect(isDraftDirty(draft, saved)).toBe(false);
    const edited = { ...draft, modelIds: { ...draft.modelIds, [draft.provider]: 'Clef-Flash' } };
    expect(isConnectionDirty(edited, saved)).toBe(true);
    expect(isDraftDirty(edited, saved)).toBe(true);
    expect(saved.modelIds[DecisionModelProvider.Compatible]).toBe('Clef');
    expect(isDraftDirty(draftFromView(saved), saved)).toBe(false);
    expect(isDraftDirty({ ...draft, modelIds: { ...draft.modelIds, [draft.provider]: ' Clef ' } }, saved)).toBe(false);
  });

  test('switching providers selects each saved model and key with accurate defaults', () => {
    const draft = draftFromView(saved);
    const openRouter = { ...draft, provider: DecisionModelProvider.OpenRouter };
    expect(draftModel(openRouter)).toBe('cloudflare/clef-flash');
    expect(draftApiKey(openRouter)).toBe('or-key');
    const typeSafe = { ...draft, provider: DecisionModelProvider.TypeSafe };
    expect(draftModel(typeSafe)).toBe(DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.TypeSafe]);
    expect(draftApiKey(typeSafe)).toBe('');
    expect(draftModel({ ...typeSafe, modelIds: { [DecisionModelProvider.TypeSafe]: '' } })).toBe('');
    expect(draftModel({ ...typeSafe, provider: DecisionModelProvider.Compatible, modelIds: {} })).toBe('');
  });

  test('connection test and discovery use the selected unsaved model and credentials', () => {
    const draft = {
      ...draftFromView(saved),
      provider: DecisionModelProvider.OpenRouter,
      modelIds: { [DecisionModelProvider.OpenRouter]: ' cloudflare/clef-omni ' },
      apiKeys: { [DecisionModelProvider.OpenRouter]: ' draft-or-key ' },
    };
    expect(decisionModelConnectionDraft(draft)).toEqual({
      provider: DecisionModelProvider.OpenRouter,
      endpoint: saved.endpoint,
      apiKey: 'draft-or-key',
      model: 'cloudflare/clef-omni',
    });
    expect(saved.model).toBe('Clef');
    expect(saved.apiKey).toBe('radeon-key');
  });

  test('model edits keep candidate lists usable but changed endpoints, keys, and providers invalidate them', () => {
    const draft = draftFromView(saved);
    expect(hasSameDiscoverySource(draft, { ...draft, modelIds: { [draft.provider]: 'Clef-Flash' } })).toBe(true);
    expect(hasSameDiscoverySource(draft, { ...draft, endpoint: 'https://relay.example/v1/systemone' })).toBe(false);
    expect(hasSameDiscoverySource(draft, { ...draft, provider: DecisionModelProvider.TypeSafe })).toBe(false);
    expect(hasSameDiscoverySource(draft, { ...draft, apiKeys: { [draft.provider]: 'new-key' } })).toBe(false);
  });

  test('reverts an unsaved invalid compatible endpoint when switching away to TypeSafe or OpenRouter', () => {
    const freshSaved: DecisionModelConfigView = {
      enabled: true,
      active: false,
      provider: DecisionModelProvider.TypeSafe,
      endpoint: '',
      model: DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.TypeSafe],
      modelIds: {},
      apiKey: 'ts-key',
      apiKeys: { [DecisionModelProvider.TypeSafe]: 'ts-key' },
    };
    const invalidCompatibleDraft = {
      ...draftFromView(freshSaved),
      provider: DecisionModelProvider.Compatible,
      endpoint: 'not-a-url',
    };
    expect(buildProviderChangePatch(invalidCompatibleDraft, DecisionModelProvider.TypeSafe, freshSaved)).toEqual({
      provider: DecisionModelProvider.TypeSafe,
      endpoint: '',
    });

    const validCompatibleDraft = {
      ...invalidCompatibleDraft,
      endpoint: 'https://developer.amd.com.cn/radeon/api/v1/systemone',
    };
    expect(buildProviderChangePatch(validCompatibleDraft, DecisionModelProvider.OpenRouter, freshSaved)).toEqual({
      provider: DecisionModelProvider.OpenRouter,
    });
  });

  test('checks discovery availability per provider without blocking OpenRouter or valid compatible URLs', () => {
    const base = draftFromView(saved);
    expect(resolveDecisionModelDiscoveryAvailability({
      ...base, provider: DecisionModelProvider.OpenRouter, apiKeys: {},
    })).toEqual({ available: true });
    expect(resolveDecisionModelDiscoveryAvailability({
      ...base, provider: DecisionModelProvider.TypeSafe, apiKeys: {},
    })).toEqual({ available: false, reasonKey: 'fetchModelsRequiresApiKey' });
    expect(resolveDecisionModelDiscoveryAvailability({
      ...base, provider: DecisionModelProvider.TypeSafe, apiKeys: { [DecisionModelProvider.TypeSafe]: 'ts-key' },
    })).toEqual({ available: true });
    expect(resolveDecisionModelDiscoveryAvailability({
      ...base, provider: DecisionModelProvider.Compatible, endpoint: 'bad-url',
    })).toEqual({ available: false, reasonKey: 'decisionModelErrorInvalidEndpoint' });
    expect(resolveDecisionModelDiscoveryAvailability({
      ...base, provider: DecisionModelProvider.Compatible, apiKeys: {},
    })).toEqual({ available: true });
  });

  test('combobox filtering shows all candidates on open and filters only while typing', () => {
    const candidates = [
      { id: 'typesafe/jev-1.13', name: 'TypeSafe: Jev 1.13' },
      { id: 'cloudflare/clef', name: 'Cloudflare: Clef' },
      { id: 'liquid/d1.3-ultra', name: 'LiquidAI: d1.3-ultra' },
    ];
    // Opening with a pre-filled value must not hide other models.
    expect(filterDecisionModelCandidates(candidates, 'typesafe/jev-1.13', false)).toEqual(candidates);
    expect(filterDecisionModelCandidates(candidates, 'clef', true)).toEqual([candidates[1]]);
    expect(filterDecisionModelCandidates(candidates, 'LiquidAI', true)).toEqual([candidates[2]]);
    expect(filterDecisionModelCandidates(candidates, '  ', true)).toEqual(candidates);
  });

  test('formats test connection results with concise inline upstream details', () => {
    const t = (key: string): string => ({
      decisionModelTestOk: 'Connected · {model} · {ms} ms',
      decisionModelTestFailed: 'Connection failed: {error}',
      decisionModelErrorInvalidEndpoint: 'Invalid endpoint',
      decisionModelErrorInvalidInput: 'Invalid input',
    }[key] ?? key);

    expect(formatDecisionModelTestResult({ ok: true, model: 'Clef', elapsedMs: 120 }, t))
      .toBe('Connected · Clef · 120 ms');
    expect(formatDecisionModelTestResult({
      ok: false,
      errorCode: DecisionModelErrorCode.InvalidEndpoint,
      detail: 'Model "clef" not found',
    }, t)).toBe('Connection failed: Invalid endpoint (Model "clef" not found)');
    expect(formatDecisionModelTestResult({
      ok: false,
      errorCode: DecisionModelErrorCode.InvalidInput,
    }, t)).toBe('Connection failed: Invalid input');
  });
});
