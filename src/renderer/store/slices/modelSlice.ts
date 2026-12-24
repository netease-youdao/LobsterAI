import { createSlice, current, type PayloadAction } from '@reduxjs/toolkit';
import { ProviderName } from '@shared/providers/constants';
import type { LobsterAIRequestCapability } from '@shared/providers/lobsterAIRequestOptions';
import type { ModelRuntimeProfile } from '@shared/providers/modelRuntimeProfiles';
import {
  buildThinkingConfigFromLevelMap,
  type ModelThinkingConfig,
  type ModelThinkingLevel,
  type ModelThinkingLevelMap,
  sanitizeModelThinkingLevelMap,
} from '@shared/providers/modelThinking';

import type { ModelPresetId } from '../../../shared/modelPresets/constants';
import {
  defaultConfig,
  extractProviderHost,
  getProviderDisplayName,
  isUnnamedCustomProvider,
} from '../../config';
import { resolveOpenClawModelRef } from '../../utils/openclawModelRef';
import { resetAccountSessionData } from '../accountSessionBoundary';

/** Admin-configured tag shown next to a server model's name. */
export interface ModelCustomTag {
  text: string;
  /** English text; English UIs fall back to the icon (or text) when absent. */
  textEn?: string;
  iconUrl?: string;
  /** #RRGGBB; the selector falls back to its default tag color. */
  color?: string;
}

export interface Model {
  presetId?: ModelPresetId;
  presetThinkingLevel?: ModelThinkingLevel;
  id: string;
  name: string;
  provider?: string; // 模型所属的提供商
  providerKey?: string; // 模型所属的提供商 key（用于唯一标识）
  providerHost?: string; // 供应商 baseUrl 提取的脱敏域名（未命名自定义渠道兜底及详情卡展示）
  isUnnamedCustomProvider?: boolean; // 自定义供应商是否未填自定义名称（回退为 CustomN）
  openClawProviderId?: string; // OpenClaw runtime provider id
  runtimeProfile?: ModelRuntimeProfile; // 受控的运行时兼容档案
  supportsImage?: boolean;
  supportsVideo?: boolean;
  supportsThinking?: boolean;
  thinkingLevelMap?: ModelThinkingLevelMap;
  thinkingConfig?: ModelThinkingConfig;
  requestCapabilities?: LobsterAIRequestCapability[];
  supportsToolCalling?: boolean;
  agenticReady?: boolean;
  contextWindow?: number;
  contextWindowOptions?: number[];
  maxTokens?: number;
  isServerModel?: boolean; // 是否为服务端套餐模型
  isDshPluginModel?: boolean; // 是否为 DSH 第三方插件注册的模型
  dshPluginBadge?: string; // DSH 插件模型附带标签
  serverApiFormat?: string; // 服务端模型的 API 格式 ("openai" | "anthropic")
  explicitContextCache?: boolean; // 是否支持服务端显式上下文缓存
  description?: string; // 模型能力简介
  costMultiplier?: number; // 积分消耗倍率 (1.0=标准)
  limitedFree?: boolean;
  limitedFreeActive?: boolean;
  limitedFreeStartAt?: string | null;
  limitedFreeEndAt?: string | null;
  subscriptionPriority?: boolean;
  customTag?: ModelCustomTag; // 服务端下发的自定义标签（Admin 配置）
  busy?: boolean;
  moreModel?: boolean; // 是否收起到“更多模型”分组
  accessible?: boolean; // false = 模型可见但用户无权使用（置灰）
  restrictionHint?: string; // 限制提示（如 "订阅套餐/购买加油包可用"）
}

function isServerModelIdentity(model: Pick<Model, 'providerKey' | 'isServerModel'>): boolean {
  return model.isServerModel === true || model.providerKey === ProviderName.LobsteraiServer;
}

export function getModelIdentityKey(model: Pick<Model, 'id' | 'providerKey' | 'isServerModel'>): string {
  return `${model.providerKey ?? ''}::${model.id}`;
}

export function isSameModelIdentity(
  modelA: Pick<Model, 'id' | 'providerKey' | 'isServerModel' | 'isDshPluginModel'>,
  modelB: Pick<Model, 'id' | 'providerKey' | 'isServerModel' | 'isDshPluginModel'>
): boolean {
  if (modelA.id !== modelB.id) {
    return false;
  }
  if (isServerModelIdentity(modelA) !== isServerModelIdentity(modelB)) {
    return false;
  }
  if (Boolean(modelA.isDshPluginModel) !== Boolean(modelB.isDshPluginModel)) {
    return false;
  }
  if (modelA.providerKey && modelB.providerKey) {
    return modelA.providerKey === modelB.providerKey;
  }
  // 兼容旧配置：缺失 providerKey 时回退到 id 匹配
  return true;
}

function isModelAccessible(model: Model | undefined): model is Model {
  return !!model && model.accessible !== false && model.busy !== true;
}

function selectPreferredAccessibleModel(
  allAvailableModels: Model[],
  currentModel: Model,
): Model {
  const matchedModel = allAvailableModels.find(m => isSameModelIdentity(m, currentModel));
  // A locked current model was never chosen by the user (setDefaultSelectedModel
  // rejects locked models): it is only the entry displayed while nothing is
  // usable, e.g. the logged-out public catalog. Once the account's own catalog
  // arrives it must not pin the default; the first accessible model wins.
  if (isModelAccessible(matchedModel) && isModelAccessible(currentModel)) {
    return matchedModel;
  }
  return allAvailableModels.find(model => isModelAccessible(model))
    ?? matchedModel
    ?? allAvailableModels[0] ?? currentModel;
}

// 从 providers 配置中构建初始可用模型列表
function buildInitialModels(): Model[] {
  const models: Model[] = [];
  if (defaultConfig.providers) {
    Object.entries(defaultConfig.providers).forEach(([providerName, config]) => {
      if (config.enabled && config.models) {
        const providerHost = extractProviderHost(config.oauthBaseUrl || config.baseUrl);
        const unnamedCustomProvider = isUnnamedCustomProvider(providerName, config);
        config.models.forEach(model => {
          const thinkingLevelMap = model.supportsThinking
            ? sanitizeModelThinkingLevelMap(model.thinkingLevelMap)
            : undefined;
          const thinkingConfig = thinkingLevelMap
            ? buildThinkingConfigFromLevelMap(thinkingLevelMap)
            : undefined;
          models.push({
            id: model.id,
            name: model.name,
            provider: getProviderDisplayName(providerName, config),
            providerKey: providerName,
            ...(providerHost ? { providerHost } : {}),
            ...(unnamedCustomProvider ? { isUnnamedCustomProvider: true } : {}),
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
  return models.length > 0 ? models : defaultConfig.model.availableModels;
}

// 初始可用模型列表（会在运行时更新）
export let availableModels: Model[] = buildInitialModels();
const defaultModelProvider = defaultConfig.model.defaultModelProvider;

export const ServerModelLoadStatus = {
  Idle: 'idle',
  Loading: 'loading',
  Ready: 'ready',
  Error: 'error',
} as const;
export type ServerModelLoadStatus = typeof ServerModelLoadStatus[keyof typeof ServerModelLoadStatus];

interface ModelState {
  defaultSelectedModel: Model;
  selectedModelByAgent: Record<string, Model>;
  availableModels: Model[];
  serverModelLoadStatus: ServerModelLoadStatus;
}

/**
 * Resolve the effective selected model for a given agent.
 *
 * Resolution chain:
 *   1. Per-agent user override from selectedModelByAgent map
 *   2. Agent's configured model string (resolved via resolveOpenClawModelRef)
 *   3. App-level defaultSelectedModel
 */
export function selectAgentSelectedModel(
  modelState: ModelState,
  agentId: string,
  agentModelRef: string,
): Model {
  const override = modelState.selectedModelByAgent[agentId];
  if (override?.presetId && isModelAccessible(override)) return override;
  const trimmed = agentModelRef.trim();
  if (trimmed) {
    const resolved = resolveOpenClawModelRef(trimmed, modelState.availableModels);
    if (resolved && isModelAccessible(resolved)) {
      if (!isModelAccessible(override)) return resolved;
      return isSameModelIdentity(override, resolved) ? override : resolved;
    }
  }
  if (isModelAccessible(override)) return override;
  if (isModelAccessible(modelState.defaultSelectedModel)) {
    return modelState.defaultSelectedModel;
  }
  return modelState.availableModels.find(model => isModelAccessible(model)) ?? modelState.defaultSelectedModel;
}

/**
 * Re-match each per-agent selected model against the current available models.
 * Removes entries that no longer match any available model.
 */
function syncSelectedModelByAgent(
  selectedModelByAgent: Record<string, Model>,
  allAvailableModels: Model[],
): void {
  for (const agentId of Object.keys(selectedModelByAgent)) {
    const agentModel = selectedModelByAgent[agentId];
    const matched = allAvailableModels.find(m => isSameModelIdentity(m, agentModel));
    if (isModelAccessible(matched)) {
      selectedModelByAgent[agentId] = matched;
    } else {
      delete selectedModelByAgent[agentId];
    }
  }
}

const initialState: ModelState = {
  // 使用 config 中的默认模型
  defaultSelectedModel: availableModels.find(
    model => model.id === defaultConfig.model.defaultModel
      && (!defaultModelProvider || model.providerKey === defaultModelProvider)
  ) || availableModels[0],
  selectedModelByAgent: {},
  availableModels: availableModels,
  serverModelLoadStatus: ServerModelLoadStatus.Idle,
};

const modelSlice = createSlice({
  name: 'model',
  initialState,
  extraReducers: builder => {
    builder.addCase(resetAccountSessionData, state => {
      const localModels = current(state).availableModels.filter(model => !isServerModelIdentity(model));
      availableModels = localModels;
      const fallback = { ...initialState.defaultSelectedModel, accessible: false };
      return {
        ...initialState,
        availableModels: localModels,
        defaultSelectedModel: localModels.find(model => isSameModelIdentity(model, state.defaultSelectedModel))
          ?? localModels.find(isModelAccessible) ?? fallback,
        selectedModelByAgent: {},
      };
    });
  },
  reducers: {
    setServerModelLoadStatus: (state, action: PayloadAction<ServerModelLoadStatus>) => {
      state.serverModelLoadStatus = action.payload;
    },
    setSelectedModel: (state, action: PayloadAction<{ agentId: string; model: Model }>) => {
      if (!isModelAccessible(action.payload.model)) return;
      state.selectedModelByAgent[action.payload.agentId] = action.payload.model;
    },
    setDefaultSelectedModel: (state, action: PayloadAction<Model>) => {
      if (!isModelAccessible(action.payload)) return;
      state.defaultSelectedModel = action.payload;
    },
    clearAgentSelectedModel: (state, action: PayloadAction<string>) => {
      delete state.selectedModelByAgent[action.payload];
    },
    setAvailableModels: (state, action: PayloadAction<Model[]>) => {
      // 保留已有的服务端模型和 DSH 插件模型，只更新用户自配模型
      const serverModels = state.availableModels.filter(m => m.isServerModel);
      const pluginModels = state.availableModels.filter(m => m.isDshPluginModel);
      state.availableModels = [...serverModels, ...action.payload, ...pluginModels];
      // 更新导出的 availableModels
      availableModels = state.availableModels;
      // 同步 defaultSelectedModel
      if (state.availableModels.length > 0) {
        state.defaultSelectedModel = selectPreferredAccessibleModel(
          state.availableModels,
          state.defaultSelectedModel,
        );
      }
      // 同步 per-agent 选中模型
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
    setServerModels: (state, action: PayloadAction<Model[]>) => {
      state.serverModelLoadStatus = ServerModelLoadStatus.Ready;
      // 服务端模型放前面，自配模型和 DSH 插件模型保留在后面
      const nonServerModels = state.availableModels.filter(m => !m.isServerModel);
      state.availableModels = [...action.payload, ...nonServerModels];
      availableModels = state.availableModels;
      // 同步 defaultSelectedModel（优先选择 accessible 的模型）
      if (state.availableModels.length > 0) {
        state.defaultSelectedModel = selectPreferredAccessibleModel(
          state.availableModels,
          state.defaultSelectedModel,
        );
      }
      // 同步 per-agent 选中模型
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
    clearServerModels: (state) => {
      state.serverModelLoadStatus = ServerModelLoadStatus.Idle;
      state.availableModels = state.availableModels.filter(m => !m.isServerModel);
      availableModels = state.availableModels;
      // 如果 defaultSelectedModel 是服务端模型，切换到第一个可用模型
      if (state.defaultSelectedModel.isServerModel && state.availableModels.length > 0) {
        state.defaultSelectedModel = state.availableModels.find(isModelAccessible)
          ?? state.defaultSelectedModel;
      }
      // 同步 per-agent 选中模型
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
    setDshPluginModels: (state, action: PayloadAction<Model[]>) => {
      // 保留服务端模型与用户自配模型，只更新 DSH 插件模型
      const nonPluginModels = state.availableModels.filter(m => !m.isDshPluginModel);
      state.availableModels = [...nonPluginModels, ...action.payload];
      availableModels = state.availableModels;
      if (state.availableModels.length > 0) {
        state.defaultSelectedModel = selectPreferredAccessibleModel(
          state.availableModels,
          state.defaultSelectedModel,
        );
      }
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
    clearDshPluginModels: (state) => {
      state.availableModels = state.availableModels.filter(m => !m.isDshPluginModel);
      availableModels = state.availableModels;
      if (state.defaultSelectedModel.isDshPluginModel && state.availableModels.length > 0) {
        state.defaultSelectedModel = state.availableModels.find(isModelAccessible)
          ?? state.defaultSelectedModel;
      }
      syncSelectedModelByAgent(state.selectedModelByAgent, state.availableModels);
    },
  },
});

export const {
  setServerModelLoadStatus,
  setSelectedModel,
  setDefaultSelectedModel,
  clearAgentSelectedModel,
  setAvailableModels,
  setServerModels,
  clearServerModels,
  setDshPluginModels,
  clearDshPluginModels,
} = modelSlice.actions;
export default modelSlice.reducer;
