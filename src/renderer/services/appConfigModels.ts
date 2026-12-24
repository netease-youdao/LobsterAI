import {
  buildThinkingConfigFromLevelMap,
  type ModelThinkingConfig,
  type ModelThinkingLevelMap,
  ProviderAuthType,
  ProviderName,
  ProviderRegistry,
  sanitizeModelThinkingLevelMap,
} from '../../shared/providers';
import {
  extractProviderHost,
  getProviderDisplayName,
  isUnnamedCustomProvider,
} from '../config';
import { store } from '../store';
import { setAvailableModels, setDefaultSelectedModel } from '../store/slices/modelSlice';
import type { ApiConfig } from './api';
import { apiService } from './api';
import { configService } from './config';
import { applyTypographyPreferences } from './typography';

export interface ProviderModelOption {
  id: string;
  name: string;
  provider?: string;
  providerKey?: string;
  providerHost?: string;
  isUnnamedCustomProvider?: boolean;
  openClawProviderId?: string;
  supportsImage?: boolean;
  supportsThinking?: boolean;
  thinkingLevelMap?: ModelThinkingLevelMap;
  thinkingConfig?: ModelThinkingConfig;
  contextWindow?: number;
  maxTokens?: number;
}

/**
 * Applies the loaded app config to a renderer: typography, API client config,
 * and the provider models offered by model pickers. Shared by the main window
 * and the desktop companion's composer window.
 */
export function applyAppConfigToStore(log?: (label: string) => void): ProviderModelOption[] {
  const config = configService.getConfig();
  applyTypographyPreferences(config);
  const apiConfig: ApiConfig = {
    apiKey: config.api.key,
    baseUrl: config.api.baseUrl,
  };
  apiService.setConfig(apiConfig);

  const providerModels: ProviderModelOption[] = [];
  if (config.providers) {
    Object.entries(config.providers).forEach(([providerName, providerConfig]) => {
      if (providerConfig.enabled && providerConfig.models) {
        const openClawProviderId = ProviderRegistry.getOpenClawProviderIdForConfig(providerName, providerConfig);
        const providerHost = extractProviderHost(providerConfig.oauthBaseUrl || providerConfig.baseUrl);
        const unnamedCustomProvider = isUnnamedCustomProvider(providerName, providerConfig);
        if (providerName === ProviderName.Minimax && providerConfig.authType === ProviderAuthType.OAuth) {
          log?.('MiniMax OAuth provider resolved to OpenClaw minimax-portal');
        }
        providerConfig.models.forEach((model) => {
          const thinkingLevelMap = model.supportsThinking
            ? sanitizeModelThinkingLevelMap(model.thinkingLevelMap)
            : undefined;
          const thinkingConfig = thinkingLevelMap
            ? buildThinkingConfigFromLevelMap(thinkingLevelMap)
            : undefined;
          providerModels.push({
            id: model.id,
            name: model.name,
            provider: getProviderDisplayName(providerName, providerConfig),
            providerKey: providerName,
            ...(providerHost ? { providerHost } : {}),
            ...(unnamedCustomProvider ? { isUnnamedCustomProvider: true } : {}),
            openClawProviderId,
            supportsImage: model.supportsImage ?? false,
            ...(model.supportsThinking !== undefined ? { supportsThinking: model.supportsThinking } : {}),
            ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
            ...(thinkingConfig ? { thinkingConfig } : {}),
            ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
            ...(model.maxTokens !== undefined ? { maxTokens: model.maxTokens } : {}),
          });
        });
      }
    });
  }
  store.dispatch(setAvailableModels(providerModels));
  if (providerModels.length > 0) {
    const allModels = store.getState().model.availableModels;
    const preferredModel = allModels.find(
      model => model.id === config.model.defaultModel
        && (!config.model.defaultModelProvider || model.providerKey === config.model.defaultModelProvider)
    ) ?? allModels[0];
    store.dispatch(setDefaultSelectedModel(preferredModel));
  }
  return providerModels;
}
