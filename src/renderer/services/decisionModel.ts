import {
  type DecisionModelApiKeys,
  type DecisionModelConfigUpdate,
  type DecisionModelConfigView,
  type DecisionModelIds,
  DecisionModelProvider,
  DEFAULT_DECISION_MODEL_IDS,
} from '../../shared/decisionModel/constants';

export interface DecisionModelDraft {
  enabled: boolean;
  provider: DecisionModelProvider;
  endpoint: string;
  apiKeys: DecisionModelApiKeys;
  modelIds: DecisionModelIds;
}

export const draftFromView = (view: DecisionModelConfigView): DecisionModelDraft => ({
  enabled: view.enabled,
  provider: view.provider,
  endpoint: view.endpoint,
  apiKeys: { ...view.apiKeys },
  modelIds: { ...view.modelIds },
});

export const draftApiKey = (draft: DecisionModelDraft): string => draft.apiKeys[draft.provider] ?? '';

export const draftModel = (draft: DecisionModelDraft): string => (
  draft.modelIds[draft.provider] ?? DEFAULT_DECISION_MODEL_IDS[draft.provider]
);

export const isConnectionDirty = (draft: DecisionModelDraft, saved: DecisionModelConfigView): boolean => (
  draft.provider !== saved.provider
  || draft.endpoint.trim() !== saved.endpoint
  || Object.values(DecisionModelProvider).some(provider => (
    (draft.apiKeys[provider] ?? '').trim() !== (saved.apiKeys[provider] ?? '')
    || (draft.modelIds[provider] ?? DEFAULT_DECISION_MODEL_IDS[provider]).trim()
      !== (saved.modelIds[provider] ?? DEFAULT_DECISION_MODEL_IDS[provider])
  ))
);

export const isDraftDirty = (draft: DecisionModelDraft, saved: DecisionModelConfigView): boolean => (
  draft.enabled !== saved.enabled || isConnectionDirty(draft, saved)
);

export const hasSameDiscoverySource = (left: DecisionModelDraft, right: DecisionModelDraft): boolean => (
  left.provider === right.provider
  && left.endpoint.trim() === right.endpoint.trim()
  && draftApiKey(left).trim() === draftApiKey(right).trim()
);

export function decisionModelConnectionDraft(draft: DecisionModelDraft): DecisionModelConfigUpdate {
  return {
    provider: draft.provider,
    endpoint: draft.endpoint.trim(),
    apiKey: draftApiKey(draft).trim(),
    model: draftModel(draft).trim(),
  };
}

export const decisionModelService = {
  getConfig: () => window.electron.decisionModel.getConfig(),
  saveConfig: (draft: DecisionModelDraft) => window.electron.decisionModel.saveConfig(draft),
  testConnection: (draft: DecisionModelDraft) => (
    window.electron.decisionModel.testConnection(decisionModelConnectionDraft(draft))
  ),
  discoverModels: (draft: DecisionModelDraft) => (
    window.electron.decisionModel.discoverModels(decisionModelConnectionDraft(draft))
  ),
};
