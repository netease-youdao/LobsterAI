import {
  type DecisionModelApiKeys,
  type DecisionModelConfigUpdate,
  type DecisionModelConfigView,
  DecisionModelErrorCode,
  type DecisionModelIds,
  DecisionModelProvider,
  type DecisionModelTestResult,
  DEFAULT_DECISION_MODEL_IDS,
} from '../../shared/decisionModel/constants';
import {
  canSaveDecisionModelEndpoint,
  isValidDecisionEndpoint,
} from '../../shared/decisionModel/endpoint';
import type { DiscoveredModel } from '../../shared/providers/modelDiscovery';

export interface DecisionModelDraft {
  enabled: boolean;
  provider: DecisionModelProvider;
  endpoint: string;
  apiKeys: DecisionModelApiKeys;
  modelIds: DecisionModelIds;
}

export type DecisionModelDiscoveryAvailability =
  | { available: true }
  | { available: false; reasonKey: string };

const TEST_ERROR_LABEL_KEY: Record<DecisionModelErrorCode, string> = {
  [DecisionModelErrorCode.MissingApiKey]: 'decisionModelErrorMissingApiKey',
  [DecisionModelErrorCode.MissingModel]: 'decisionModelErrorMissingModel',
  [DecisionModelErrorCode.InvalidEndpoint]: 'decisionModelErrorInvalidEndpoint',
  [DecisionModelErrorCode.InvalidInput]: 'decisionModelErrorInvalidInput',
  [DecisionModelErrorCode.Unauthorized]: 'decisionModelErrorUnauthorized',
  [DecisionModelErrorCode.InsufficientCredits]: 'decisionModelErrorInsufficientCredits',
  [DecisionModelErrorCode.RateLimited]: 'decisionModelErrorRateLimited',
  [DecisionModelErrorCode.Timeout]: 'decisionModelErrorTimeout',
  [DecisionModelErrorCode.Cancelled]: 'decisionModelErrorTimeout',
  [DecisionModelErrorCode.Network]: 'decisionModelErrorNetwork',
  [DecisionModelErrorCode.UpstreamError]: 'decisionModelErrorUpstream',
  [DecisionModelErrorCode.InvalidResponse]: 'decisionModelErrorInvalidResponse',
};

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

/**
 * Switching away from Compatible while an unsaved invalid endpoint is typed
 * restores the last saved endpoint so the hidden field never blocks saving
 * or testing TypeSafe / OpenRouter.
 */
export function buildProviderChangePatch(
  draft: DecisionModelDraft,
  nextProvider: DecisionModelProvider,
  saved: DecisionModelConfigView | null,
): Partial<DecisionModelDraft> {
  const patch: Partial<DecisionModelDraft> = { provider: nextProvider };
  if (
    nextProvider !== DecisionModelProvider.Compatible
    && saved
    && !canSaveDecisionModelEndpoint({ ...draft, provider: nextProvider }, saved.endpoint)
  ) {
    patch.endpoint = saved.endpoint;
  }
  return patch;
}

export function resolveDecisionModelDiscoveryAvailability(
  draft: DecisionModelDraft,
): DecisionModelDiscoveryAvailability {
  if (draft.provider === DecisionModelProvider.Compatible && !isValidDecisionEndpoint(draft.endpoint.trim())) {
    return { available: false, reasonKey: 'decisionModelErrorInvalidEndpoint' };
  }
  if (draft.provider === DecisionModelProvider.TypeSafe && !draftApiKey(draft).trim()) {
    return { available: false, reasonKey: 'fetchModelsRequiresApiKey' };
  }
  return { available: true };
}

/**
 * Returns all discovered candidates when the user opens the picker without
 * actively typing, preventing a pre-filled default model ID from hiding other
 * models (unlike native `<datalist>`).
 */
export function filterDecisionModelCandidates(
  candidates: readonly DiscoveredModel[],
  query: string,
  isFiltering: boolean,
): readonly DiscoveredModel[] {
  if (!isFiltering) return candidates;
  const normalized = query.trim().toLowerCase();
  if (!normalized) return candidates;
  return candidates.filter((candidate) => (
    candidate.id.toLowerCase().includes(normalized)
    || (candidate.name?.toLowerCase().includes(normalized) ?? false)
  ));
}

export function formatDecisionModelTestResult(
  result: DecisionModelTestResult,
  t: (key: string) => string,
): string {
  if (result.ok) {
    return t('decisionModelTestOk')
      .replace('{model}', result.model ?? '')
      .replace('{ms}', String(result.elapsedMs ?? 0));
  }
  const labelKey = result.errorCode ? TEST_ERROR_LABEL_KEY[result.errorCode] : undefined;
  const baseReason = labelKey ? t(labelKey) : (result.error ?? '');
  const detail = result.detail?.trim();
  const reason = detail && detail !== baseReason ? `${baseReason} (${detail})` : baseReason;
  return t('decisionModelTestFailed').replace('{error}', reason);
}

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
