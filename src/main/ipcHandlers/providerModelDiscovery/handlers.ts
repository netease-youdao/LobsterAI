import { ipcMain, session } from 'electron';

import {
  type DiscoveredModel,
  ModelDiscoveryErrorCode,
  type ProviderConnectionTestRequest,
  type ProviderConnectionTestResult,
  ProviderDiscoveryProtocol,
  ProviderModelDiscoveryIpcChannel,
  type ProviderModelDiscoveryRequest,
  type ProviderModelDiscoveryResult,
  type ProviderModelMetadataLookupRequest,
  type ProviderModelMetadataLookupResult,
  ProviderRegistry,
} from '../../../shared/providers';
import {
  discoverProviderModels,
  type DiscoveryFetch,
  enrichDiscoveredModelsWithCatalog,
  mergeDiscoveredModelWithCatalog,
} from '../../libs/providerModelDiscovery';

export interface ProviderModelDiscoveryHandlerDeps {
  fetch?: DiscoveryFetch;
  listCatalogModels?: (catalogProviderId: string) => Promise<ProviderModelDiscoveryResult>;
  resolveCatalogModels?: (params: {
    modelIds: string[];
    provider?: string;
    baseUrl?: string;
  }) => Promise<Record<string, DiscoveredModel>>;
  testCatalogConnection?: (
    request: ProviderConnectionTestRequest & { catalogProvider: string },
  ) => Promise<ProviderConnectionTestResult>;
}

const VALID_PROTOCOLS = new Set<string>(Object.values(ProviderDiscoveryProtocol));

function readRawProviderId(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return '';
  }
  const provider = (raw as { provider?: unknown }).provider;
  return typeof provider === 'string' ? provider.trim() : '';
}

function parseConnectionTestRequest(
  raw: unknown,
): (ProviderConnectionTestRequest & { catalogProvider: string }) | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const provider = typeof record.provider === 'string' ? record.provider.trim() : '';
  const modelId = typeof record.modelId === 'string' ? record.modelId.trim() : '';
  const apiKey = typeof record.apiKey === 'string' ? record.apiKey.trim() : '';
  if (!provider || !modelId || !apiKey || !ProviderRegistry.isCatalogRouted(provider)) {
    return null;
  }
  const catalogProvider = ProviderRegistry.getCatalogProvider(provider);
  if (!catalogProvider) {
    return null;
  }
  const baseUrl = typeof record.baseUrl === 'string' && record.baseUrl.trim().length > 0
    ? record.baseUrl.trim()
    : undefined;
  return {
    provider,
    catalogProvider,
    modelId,
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
  };
}

function parseDiscoveryRequest(raw: unknown): ProviderModelDiscoveryRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
  const apiProtocol = typeof record.apiProtocol === 'string' ? record.apiProtocol.trim() : '';
  if (!baseUrl || !VALID_PROTOCOLS.has(apiProtocol)) {
    return null;
  }
  const provider = typeof record.provider === 'string' && record.provider.trim().length > 0
    ? record.provider.trim()
    : undefined;
  const apiKey = typeof record.apiKey === 'string' ? record.apiKey : undefined;
  let headers: Record<string, string> | undefined;
  if (record.headers && typeof record.headers === 'object' && !Array.isArray(record.headers)) {
    const entries = Object.entries(record.headers as Record<string, unknown>)
      .filter((entry): entry is [string, string] => typeof entry[0] === 'string' && typeof entry[1] === 'string');
    if (entries.length > 0) {
      headers = Object.fromEntries(entries);
    }
  }

  return {
    ...(provider ? { provider } : {}),
    baseUrl,
    apiProtocol: apiProtocol as ProviderDiscoveryProtocol,
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(headers ? { headers } : {}),
  };
}

function parseMetadataLookupRequest(raw: unknown): ProviderModelMetadataLookupRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const modelId = typeof record.modelId === 'string' ? record.modelId.trim() : '';
  if (!modelId) {
    return null;
  }
  const provider = typeof record.provider === 'string' && record.provider.trim().length > 0
    ? record.provider.trim()
    : undefined;
  const baseUrl = typeof record.baseUrl === 'string' && record.baseUrl.trim().length > 0
    ? record.baseUrl.trim()
    : undefined;
  const apiProtocol = typeof record.apiProtocol === 'string' && VALID_PROTOCOLS.has(record.apiProtocol.trim())
    ? record.apiProtocol.trim() as ProviderDiscoveryProtocol
    : undefined;
  return {
    modelId,
    ...(provider ? { provider } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(apiProtocol ? { apiProtocol } : {}),
  };
}

function hasResolvedModelMetadata(model: DiscoveredModel): boolean {
  return model.contextWindow !== undefined
    || model.maxTokens !== undefined
    || (model.inputModalities !== undefined && model.inputModalities.length > 0)
    || model.reasoning !== undefined
    || model.thinkingLevelMap !== undefined
    || (model.name !== undefined && model.name !== model.id);
}

function sanitizeBaseUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return '<invalid-url>';
  }
}

export function registerProviderModelDiscoveryHandlers(
  deps: ProviderModelDiscoveryHandlerDeps = {},
): void {
  // Always default to Electron's session fetch so the "Use System Proxy" toggle
  // (system/PAC/SOCKS vs strict direct) is honored identically to api:fetch.
  const discoveryFetch: DiscoveryFetch = deps.fetch
    ?? ((url, init) => session.defaultSession.fetch(url, init));

  const safeResolveCatalogModels = async (params: {
    modelIds: string[];
    provider?: string;
    baseUrl?: string;
  }): Promise<Record<string, DiscoveredModel>> => {
    if (!deps.resolveCatalogModels || params.modelIds.length === 0) {
      return {};
    }
    try {
      const resolved = await deps.resolveCatalogModels(params);
      return resolved && typeof resolved === 'object' ? resolved : {};
    } catch (error) {
      console.warn('[ProviderModelDiscovery] catalog metadata enrichment unavailable:', error);
      return {};
    }
  };

  ipcMain.handle(
    ProviderModelDiscoveryIpcChannel.Discover,
    async (_event, rawRequest: unknown): Promise<ProviderModelDiscoveryResult> => {
      const rawProvider = readRawProviderId(rawRequest);
      if (rawProvider && ProviderRegistry.isCatalogRouted(rawProvider)) {
        const catalogProvider = ProviderRegistry.getCatalogProvider(rawProvider);
        if (!catalogProvider || !deps.listCatalogModels) {
          return {
            ok: false,
            code: ModelDiscoveryErrorCode.UnsupportedProtocol,
            message: `Catalog model listing is unavailable for provider "${rawProvider}"`,
          };
        }
        const catalogResult = await deps.listCatalogModels(catalogProvider);
        if (!catalogResult.ok || catalogResult.models.length === 0) {
          return catalogResult;
        }
        const catalogMap = await safeResolveCatalogModels({
          modelIds: catalogResult.models.map((m) => m.id),
          provider: catalogProvider,
        });
        return {
          ok: true,
          models: enrichDiscoveredModelsWithCatalog(catalogResult.models, catalogMap, rawProvider),
        };
      }

      const request = parseDiscoveryRequest(rawRequest);
      if (!request) {
        return {
          ok: false,
          code: ModelDiscoveryErrorCode.InvalidBaseUrl,
          message: 'Invalid model discovery request parameters',
        };
      }

      const safeUrl = sanitizeBaseUrlForLog(request.baseUrl);
      const result = await discoverProviderModels(request, { fetch: discoveryFetch });
      if (result.ok === true) {
        console.log(
          `[ProviderModelDiscovery] fetched ${result.models.length} model(s) from ${safeUrl} (${request.apiProtocol})`,
        );
        const catalogMap = await safeResolveCatalogModels({
          modelIds: result.models.map((m) => m.id),
          provider: request.provider,
          baseUrl: request.baseUrl,
        });
        return {
          ok: true,
          models: enrichDiscoveredModelsWithCatalog(result.models, catalogMap, request.provider),
        };
      } else if ('code' in result) {
        const detailSuffix = result.detail ? ` — ${result.detail}` : '';
        console.warn(
          `[ProviderModelDiscovery] failed for ${safeUrl} (${request.apiProtocol}): [${result.code}] ${result.message}${detailSuffix}`,
        );
      }
      return result;
    },
  );

  ipcMain.handle(
    ProviderModelDiscoveryIpcChannel.LookupModelMetadata,
    async (_event, rawRequest: unknown): Promise<ProviderModelMetadataLookupResult> => {
      const request = parseMetadataLookupRequest(rawRequest);
      if (!request) {
        return { ok: true, metadata: null };
      }
      const catalogMap = await safeResolveCatalogModels({
        modelIds: [request.modelId],
        provider: request.provider,
        baseUrl: request.baseUrl,
      });
      const enriched = mergeDiscoveredModelWithCatalog(
        { id: request.modelId },
        catalogMap[request.modelId],
        request.provider,
      );
      return {
        ok: true,
        metadata: hasResolvedModelMetadata(enriched) ? enriched : null,
      };
    },
  );

  ipcMain.handle(
    ProviderModelDiscoveryIpcChannel.TestConnection,
    async (_event, rawRequest: unknown): Promise<ProviderConnectionTestResult> => {
      const request = parseConnectionTestRequest(rawRequest);
      if (!request) {
        return {
          ok: false,
          message: 'Invalid provider connection test parameters',
        };
      }
      if (!deps.testCatalogConnection) {
        return {
          ok: false,
          message: 'Agent runtime is unavailable for connection testing',
        };
      }
      return deps.testCatalogConnection(request);
    },
  );
}
