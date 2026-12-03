import { describe, expect, test } from 'vitest';

import {
  type DecisionModelConfigView,
  DecisionModelProvider,
  DEFAULT_DECISION_MODEL_IDS,
} from '../../shared/decisionModel/constants';
import {
  decisionModelConnectionDraft,
  draftApiKey,
  draftFromView,
  draftModel,
  hasSameDiscoverySource,
  isConnectionDirty,
  isDraftDirty,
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

  test('switching providers selects each saved model and key with the correct legacy defaults', () => {
    const draft = draftFromView(saved);
    const openRouter = { ...draft, provider: DecisionModelProvider.OpenRouter };
    expect(draftModel(openRouter)).toBe('cloudflare/clef-flash');
    expect(draftApiKey(openRouter)).toBe('or-key');
    const typeSafe = { ...draft, provider: DecisionModelProvider.TypeSafe };
    expect(draftModel(typeSafe)).toBe(DEFAULT_DECISION_MODEL_IDS[DecisionModelProvider.TypeSafe]);
    expect(draftApiKey(typeSafe)).toBe('');
    expect(draftModel({ ...typeSafe, modelIds: { [DecisionModelProvider.TypeSafe]: '' } })).toBe('');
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
});
