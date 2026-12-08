import { DecisionModelProvider } from '../../shared/decisionModel/constants';
import {
  isValidDecisionEndpoint,
  OPENROUTER_DECISIONS_ENDPOINT_PATH,
  resolveDecisionModelDiscoveryBaseUrl,
} from '../../shared/decisionModel/endpoint';
import {
  ModelDiscoveryErrorCode,
  ProviderDiscoveryProtocol,
  type ProviderModelDiscoveryResult,
} from '../../shared/providers/modelDiscovery';
import type { DecisionModelConfig } from './decisionModelConfig';
import { discoverProviderModels, type DiscoverProviderModelsOptions } from './providerModelDiscovery';

/**
 * OpenRouter's `output_modalities=decisions` query also returns extraction-only
 * models (e.g. `endpoints: ["/api/alpha/extractions"]`). Keep only entries
 * that support `/api/alpha/decisions` whenever the catalog declares `endpoints`.
 */
function supportsOpenRouterDecisionsEndpoint(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true;
  const { endpoints } = raw as { endpoints?: unknown };
  if (!Array.isArray(endpoints)) return true;
  return endpoints.some(
    (endpoint) => typeof endpoint === 'string' && endpoint.trim() === OPENROUTER_DECISIONS_ENDPOINT_PATH,
  );
}

/** Reuses bounded, proxy-aware provider discovery without guessing model IDs. */
export async function discoverDecisionModels(
  config: DecisionModelConfig,
  options: DiscoverProviderModelsOptions,
): Promise<ProviderModelDiscoveryResult> {
  if (config.provider === DecisionModelProvider.Compatible && !isValidDecisionEndpoint(config.endpoint)) {
    return {
      ok: false,
      code: ModelDiscoveryErrorCode.InvalidBaseUrl,
      message: 'A valid decision endpoint URL is required to fetch models.',
    };
  }

  const isOpenRouter = config.provider === DecisionModelProvider.OpenRouter;
  const result = await discoverProviderModels({
    baseUrl: resolveDecisionModelDiscoveryBaseUrl(config),
    apiProtocol: ProviderDiscoveryProtocol.OpenAICompletions,
    apiKey: config.apiKey,
  }, {
    ...options,
    ...(isOpenRouter ? { filterEntry: supportsOpenRouterDecisionsEndpoint } : {}),
    fetch: (url, init) => {
      // OpenRouter's catalog explicitly distinguishes decisions from chat models.
      if (isOpenRouter) {
        const listingUrl = new URL(url);
        listingUrl.searchParams.set('output_modalities', 'decisions');
        return options.fetch(listingUrl.toString(), init);
      }
      return options.fetch(url, init);
    },
  });

  if (result.ok === true || !config.apiKey) return result;
  const redact = (text: string): string => text.split(config.apiKey).join('***');
  return {
    ...result,
    message: redact(result.message),
    ...(result.detail ? { detail: redact(result.detail) } : {}),
  };
}
