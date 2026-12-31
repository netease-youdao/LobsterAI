import { ArchiveBoxIcon, ArrowPathIcon, ArrowPathRoundedSquareIcon, ChatBubbleLeftIcon, CheckCircleIcon, CpuChipIcon, CubeIcon, EnvelopeIcon, ExclamationTriangleIcon, GlobeAltIcon, InformationCircleIcon, MagnifyingGlassIcon, QuestionMarkCircleIcon, ShieldCheckIcon, SignalIcon, SunIcon, TrashIcon, WrenchScrewdriverIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { OpenSettingsTab } from '../../shared/app/constants';
import { AppSettingsAutoLaunchErrorCode } from '../../shared/appSettings/constants';
import { type AppUpdateInfo,type AppUpdateRuntimeState,AppUpdateSource,AppUpdateStatus } from '../../shared/appUpdate/constants';
import {
  BrowserDisplayMode,
  type BrowserWebAccessConfig,
  defaultBrowserWebAccessConfig,
  normalizeBrowserCdpUrl,
  normalizeBrowserWebAccessConfig,
} from '../../shared/browserWebAccess/constants';
import { CoworkTempDirKind } from '../../shared/cowork/constants';
import { DEFAULT_DESKTOP_COMPANION_PREFERENCES } from '../../shared/desktopCompanion/constants';
import { ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC } from '../../shared/featureFlags';
import {
  normalizeNotificationSettings,
  TaskCompletionNotificationMode,
} from '../../shared/notifications/constants';
import { OpenClawEnginePhase } from '../../shared/openclawEngine/constants';
import {
  applyModelRuntimeProfileDefaults,
  buildThinkingLevelMapFromLevels,
  GEMINI_MODEL_THINKING_LEVELS,
  getSupportedThinkingLevelsFromMap,
  migrateKimiK3LegacyCustomParams,
  ModelRuntimeProfile,
  ModelRuntimeProfileSource,
  ModelThinkingLevel,
  type ModelThinkingLevelMap,
  OpenClawApi,
  ProviderAuthType,
  ProviderName,
  ProviderRegistry,
  resolveCodingPlanBaseUrl,
  resolveModelRuntimeProfile,
  sanitizeModelThinkingLevelMap,
} from '../../shared/providers';
import { isUrlOnDomain } from '../../shared/url/hostname';
import { defaultConfig, FontPreferences, getVisibleProviders, isCustomProvider, normalizeFontPreference, resolveArtifactAutoPreviewEnabled, ShortcutAction, type ShortcutConfig } from '../config';
import { OPEN_SOURCE_ENTERPRISE_UI_KEY } from '../constants/openSource';
import { useSkin } from '../providers/SkinProvider';
import { apiService } from '../services/api';
import { configService } from '../services/config';
import { coworkService } from '../services/cowork';
import { i18nService, LanguageType } from '../services/i18n';
import { LogReporterAction, reportYdAnalyzer } from '../services/logReporter';
import { resolveOpenClawRepairError, resolveOpenClawRepairHistoryWarning } from '../services/openclawRepair';
import { testCatalogProviderConnection } from '../services/providerModelDiscovery';
import { clearPendingPublishingConversionAttribution } from '../services/publishingConversionAttribution';
import { clearPublishingSubscriptionRecoveryAnalytics } from '../services/publishingSubscriptionRecovery';
import { remoteSettingsService } from '../services/remoteSettings';
import {
  formatShortcutForDisplay,
  formatShortcutFromEvent,
  getShortcutConflictSignature,
  isTextEditingSafeShortcut,
  isWindowZoomShortcut,
  matchesShortcut,
} from '../services/shortcuts';
import {
  type ThemeDefaultChangedDetail,
  themeService,
  ThemeServiceEvent,
} from '../services/theme';
import { applyTypographyPreferences } from '../services/typography';
import type { RootState } from '../store';
import { selectCoworkConfig } from '../store/selectors/coworkSelectors';
import { setAvailableModels } from '../store/slices/modelSlice';
import type {
  CoworkAgentEngine,
  CoworkTempDirPreview,
  OpenClawEngineStatus,
  OpenClawGatewayRepairResult,
} from '../types/cowork';
import Modal from './common/Modal';
import DecisionModelExperimentalSettings from './DecisionModelExperimentalSettings';
import DesktopCompanionSettings from './desktopCompanion/DesktopCompanionSettings';
import { companionShortcutFromKeys } from './desktopCompanion/shortcut';
import { useDesktopCompanionState } from './desktopCompanion/useDesktopCompanionState';
import { DshPluginEcosystemView } from './dsh/DshPluginEcosystemView';
import ErrorMessage from './ErrorMessage';
import FeedbackDialog from './feedback/FeedbackDialog';
import BrainIcon from './icons/BrainIcon';
import EditIcon from './icons/EditIcon';
import MessageCopyIcon from './icons/MessageCopyIcon';
import PlugIcon from './icons/PlugIcon';
import RemoteControlIcon from './icons/RemoteControlIcon';
import IMSettings from './im/IMSettings';
import { RemoteDeviceHelp } from './remote/RemoteDeviceHelp';
import { RemoteDeviceSettings } from './remote/RemoteDeviceSettings';
import {
  AboutEngineAcknowledgement,
  AboutOpenSourceAction,
  AboutOpenSourceRows,
  AboutOpenSourceStarPrompt,
} from './settings/AboutOpenSource';
import BrowserWebAccessSettings from './settings/BrowserWebAccessSettings';
import { hasCloudSyncAttention } from './settings/CloudSyncSettingsCard';
import DataMigrationDialogs from './settings/DataMigrationDialogs';
import DataMigrationRestoreReportCard from './settings/DataMigrationRestoreReportCard';
import DataPrivacySettingsSection from './settings/DataPrivacySettingsSection';
import FontSizeSettingRow from './settings/FontSizeSettingRow';
import GeneralSettingsSection from './settings/GeneralSettingsSection';
import HelpFeedbackSettings from './settings/HelpFeedbackSettings';
import ManualDataMigrationAction from './settings/ManualDataMigrationAction';
import MemorySettings from './settings/MemorySettings';
import ModelDiscoveryDialog from './settings/ModelDiscoveryDialog';
import ModelEditorDialog from './settings/ModelEditorDialog';
import {
  buildGeminiConnectionTestRequest,
  buildOpenAICompatibleChatCompletionsUrl,
  buildOpenAIConnectionTestRequestBody,
  buildOpenAIResponsesUrl,
  CONNECTIVITY_TEST_TOKEN_BUDGET,
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  CUSTOM_PROVIDER_KEYS,
  getDefaultActiveProvider,
  getDefaultProviders,
  getEffectiveApiFormat,
  getProviderDefaultBaseUrl,
  hasEquivalentProviderModelId,
  hasProviderAuthConfigured,
  MAX_OUTPUT_TOKENS_MAX,
  MAX_OUTPUT_TOKENS_MIN,
  parseContextWindowInput,
  parseMaxOutputTokensInput,
  type ProviderConfig,
  providerKeys,
  providerRequiresApiKey,
  type ProvidersConfig,
  type ProviderType,
  resolveBaseUrl,
  resolveModelEditorCapabilityOverrides,
  shouldAutoSwitchProviderBaseUrl,
  shouldUseOpenAIResponsesForProvider,
} from './settings/modelProviderUtils';
import {
  applyImmediateProviderMutation,
  buildAvailableModelsFromProviders,
  discardProviderConnectionDraft,
  isProviderConnectionDirty,
  normalizeProvidersForSettingsSave,
  resolvePrimaryProviderForSettingsSave,
} from './settings/modelSettingsPersistence';
import ModelSettingsSection, { DeleteProviderConfirmDialog } from './settings/ModelSettingsSection';
import ProviderTransferDialog from './settings/ProviderTransferDialog';
import {
  type RegisterSettingsDirtyGuard,
  resolveDirtyGuardAction,
  SETTINGS_FORM_SAVED_RESET_MS,
  SettingsDirtyGuardAction,
  type SettingsDirtyGuardEntry,
  SettingsFormStatus,
} from './settings/settingsDirtyGuard';
import { resolveSettingsEscapeAction, SettingsEscapeAction } from './settings/settingsEscape';
import { SETTINGS_ACTION_BUTTON_CLASS, SETTINGS_PRIMARY_BUTTON_CLASS, SettingsSwitch } from './settings/SettingsLayout';
import {
  filterVisibleSettingsTabs,
  type SettingsTab,
  SettingsTabId,
  settingsTabTarget,
} from './settings/settingsTabs';
import {
  SETTINGS_DESCRIPTION_TEXT,
  SETTINGS_ITEM_TITLE_TEXT,
  SETTINGS_META_TEXT,
  SETTINGS_NAV_TEXT,
  SETTINGS_PAGE_TITLE_TEXT,
  SETTINGS_SECTION_TITLE_TEXT,
} from './settings/settingsTypography';
import UnsavedChangesConfirmDialog from './settings/UnsavedChangesConfirmDialog';
import { useDataMigration } from './settings/useDataMigration';
import { useModelDiscovery } from './settings/useModelDiscovery';
import { useProviderTransfer } from './settings/useProviderTransfer';
import EmailSkillConfig from './skills/EmailSkillConfig';
import SkinPresentationScope from './skin/SkinPresentationScope';
import SkinSettingsSection from './skin/SkinSettingsSection';

type TabType = SettingsTab;

const getAutoLaunchErrorMessage = (errorCode?: string): string => {
  if (errorCode === AppSettingsAutoLaunchErrorCode.RequiresApproval) {
    return i18nService.t('autoLaunchRequiresApproval');
  }
  if (errorCode === AppSettingsAutoLaunchErrorCode.UpdateFailed) {
    return i18nService.t('autoLaunchUpdateFailed');
  }
  return i18nService.t('autoLaunchUpdateFailed');
};

const formatBackupSize = (sizeBytes?: number): string => {
  if (!Number.isFinite(sizeBytes) || !sizeBytes || sizeBytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = sizeBytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
};

// The global shortcut stays in companion preferences so existing bindings are preserved.
const SettingsShortcutAction = { ...ShortcutAction, QuickPanel: 'quickPanel' } as const;
type SettingsShortcutAction = typeof SettingsShortcutAction[keyof typeof SettingsShortcutAction];

type ShortcutCommandDefinition = {
  key: SettingsShortcutAction;
  labelKey: string;
  descriptionKey: string;
  inputType?: 'recorder' | 'send';
  slot?: number;
  tabLabelKey?: string;
};

const SETTINGS_TAB_SHORTCUT_ACTIONS: Partial<Record<SettingsShortcutAction, TabType>> = {
  [ShortcutAction.OpenSettingsGeneral]: SettingsTabId.General,
  [ShortcutAction.OpenSettingsAppearance]: SettingsTabId.Appearance,
  [ShortcutAction.OpenSettingsDesktopCompanion]: OpenSettingsTab.DesktopCompanion,
  [ShortcutAction.OpenSettingsAgentEngine]: SettingsTabId.CoworkAgentEngine,
  [ShortcutAction.OpenSettingsModel]: SettingsTabId.Model,
  [ShortcutAction.OpenSettingsIm]: SettingsTabId.Im,
  [ShortcutAction.OpenSettingsBrowser]: SettingsTabId.BrowserWebAccess,
  [ShortcutAction.OpenSettingsEmail]: SettingsTabId.Email,
  [ShortcutAction.OpenSettingsMemory]: SettingsTabId.CoworkMemory,
  [ShortcutAction.OpenSettingsDreaming]: SettingsTabId.CoworkDreaming,
  [ShortcutAction.OpenSettingsPlugins]: SettingsTabId.Plugins,
  [ShortcutAction.OpenSettingsDataPrivacy]: SettingsTabId.DataPrivacy,
  [ShortcutAction.OpenSettingsShortcuts]: SettingsTabId.Shortcuts,
  [ShortcutAction.OpenSettingsAbout]: SettingsTabId.About,
};

const SettingsAnalyticsSource = {
  AgentEngine: 'settings_agent_engine',
  Appearance: 'settings_appearance',
  Browser: 'settings_browser',
  General: 'settings_general',
  Memory: 'settings_memory',
  Model: 'settings_model',
  Plugins: 'settings_plugins',
  Shortcuts: 'settings_shortcuts',
  About: 'settings_about',
} as const;

type SettingsAnalyticsValue = string | boolean | number;
type ProviderAnalyticsKind = 'builtin' | 'custom' | 'local';

type MemorySettingAnalyticsSummary = {
  changedKeys: string;
  embeddingEnabled: boolean;
  embeddingProvider: string;
  embeddingVectorWeight: number;
  hasEmbeddingApiKey: boolean;
  hasEmbeddingBaseUrl: boolean;
  hasEmbeddingModel: boolean;
  memoryEnabled: boolean;
  memoryLlmJudgeEnabled: boolean;
};

type ShortcutSettingAnalyticsSummary = {
  changedCount: number;
  configuredCount: number;
  disabledCount: number;
  resetToDefault: boolean;
};

type CustomModelSettingsAnalyticsSummary = {
  changedKeys: string;
  changedProviderCount: number;
  customProviderCount: number;
  customProviderModelCount: number;
  enabledCustomProviderCount: number;
  enabledProviderCount: number;
  hasCodingPlanEnabled: boolean;
  hasLocalProviderEnabled: boolean;
  modelCount: number;
};

const isCustomProviderKey = (providerKey: string): boolean => (
  (CUSTOM_PROVIDER_KEYS as readonly string[]).includes(providerKey)
);

const isLocalProviderKey = (providerKey: string): boolean => (
  providerKey === ProviderName.Ollama || providerKey === ProviderName.LmStudio
);

const resolveProviderAnalyticsKind = (providerKey: string): ProviderAnalyticsKind => {
  if (isCustomProviderKey(providerKey)) {
    return 'custom';
  }
  if (isLocalProviderKey(providerKey)) {
    return 'local';
  }
  return 'builtin';
};

const countProviderModels = (providerConfig?: ProviderConfig): number => (
  Array.isArray(providerConfig?.models) ? providerConfig.models.length : 0
);

const sortAnalyticsObject = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortAnalyticsObject);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((sorted, key) => {
        sorted[key] = sortAnalyticsObject((value as Record<string, unknown>)[key]);
        return sorted;
      }, {});
  }
  return value;
};

const serializeProviderModelsForAnalyticsDiff = (providerConfig?: ProviderConfig): string => (
  JSON.stringify((providerConfig?.models ?? []).map(model => ({
    contextWindow: model.contextWindow,
    customParams: sortAnalyticsObject(model.customParams),
    id: model.id,
    maxTokens: model.maxTokens,
    name: model.name,
    supportsImage: model.supportsImage === true,
    supportsThinking: model.supportsThinking === true,
    supportsVideo: model.supportsVideo === true,
  })))
);

const getProviderAuthTypeForAnalytics = (providerConfig?: ProviderConfig): string => (
  providerConfig?.authType || ProviderAuthType.ApiKey
);

const getProviderApiFormatForAnalytics = (providerKey: string, providerConfig?: ProviderConfig): string => (
  getEffectiveApiFormat(providerKey, providerConfig?.apiFormat)
);

const buildCustomModelSettingsAnalyticsSummary = (
  previousProviders: ProvidersConfig,
  nextProviders: ProvidersConfig,
): CustomModelSettingsAnalyticsSummary | null => {
  const changedKeys = new Set<string>();
  const changedProviders = new Set<string>();
  const providerKeysForDiff = new Set([
    ...Object.keys(previousProviders),
    ...Object.keys(nextProviders),
  ]);

  providerKeysForDiff.forEach(providerKey => {
    const previousProvider = previousProviders[providerKey];
    const nextProvider = nextProviders[providerKey];

    if (!previousProvider || !nextProvider) {
      changedKeys.add('provider_count');
      changedProviders.add(providerKey);
      return;
    }

    let providerChanged = false;
    if ((previousProvider.enabled === true) !== (nextProvider.enabled === true)) {
      changedKeys.add('provider_enabled');
      providerChanged = true;
    }
    if (getProviderApiFormatForAnalytics(providerKey, previousProvider) !== getProviderApiFormatForAnalytics(providerKey, nextProvider)) {
      changedKeys.add('api_format');
      providerChanged = true;
    }
    if (((previousProvider as ProviderConfig).codingPlanEnabled === true) !== ((nextProvider as ProviderConfig).codingPlanEnabled === true)) {
      changedKeys.add('coding_plan');
      providerChanged = true;
    }
    if (getProviderAuthTypeForAnalytics(previousProvider) !== getProviderAuthTypeForAnalytics(nextProvider)) {
      changedKeys.add('auth_type');
      providerChanged = true;
    }
    if (countProviderModels(previousProvider) !== countProviderModels(nextProvider)) {
      changedKeys.add('model_count');
      providerChanged = true;
    }
    if (serializeProviderModelsForAnalyticsDiff(previousProvider) !== serializeProviderModelsForAnalyticsDiff(nextProvider)) {
      changedKeys.add('model_config');
      providerChanged = true;
    }

    if (providerChanged) {
      changedProviders.add(providerKey);
    }
  });

  if (changedKeys.size === 0) {
    return null;
  }

  const nextProviderEntries = Object.entries(nextProviders);
  return {
    changedKeys: Array.from(changedKeys).sort().join(','),
    changedProviderCount: changedProviders.size,
    customProviderCount: nextProviderEntries.filter(([providerKey]) => isCustomProviderKey(providerKey)).length,
    customProviderModelCount: nextProviderEntries
      .filter(([providerKey]) => isCustomProviderKey(providerKey))
      .reduce((count, [, providerConfig]) => count + countProviderModels(providerConfig), 0),
    enabledCustomProviderCount: nextProviderEntries
      .filter(([providerKey, providerConfig]) => isCustomProviderKey(providerKey) && providerConfig.enabled === true)
      .length,
    enabledProviderCount: nextProviderEntries.filter(([, providerConfig]) => providerConfig.enabled === true).length,
    hasCodingPlanEnabled: nextProviderEntries.some(([, providerConfig]) => (providerConfig as ProviderConfig).codingPlanEnabled === true),
    hasLocalProviderEnabled: nextProviderEntries.some(([providerKey, providerConfig]) => (
      isLocalProviderKey(providerKey) && providerConfig.enabled === true
    )),
    modelCount: nextProviderEntries.reduce((count, [, providerConfig]) => count + countProviderModels(providerConfig), 0),
  };
};

const buildBrowserSettingAnalyticsParams = (
  previousConfig: BrowserWebAccessConfig,
  nextConfig: BrowserWebAccessConfig,
): {
  blockedHostnameCount: number;
  changedKeys: string;
  displayMode: string;
  previousBlockedHostnameCount?: number;
} | null => {
  const changedKeys = new Set<string>();
  if (previousConfig.displayMode !== nextConfig.displayMode) {
    changedKeys.add('display_mode');
  }
  if (previousConfig.credentialUseMode !== nextConfig.credentialUseMode) {
    changedKeys.add('credential_use_mode');
  }
  if (previousConfig.credentialSaveMode !== nextConfig.credentialSaveMode) {
    changedKeys.add('credential_save_mode');
  }
  if (JSON.stringify(previousConfig.blockedHostnames) !== JSON.stringify(nextConfig.blockedHostnames)) {
    changedKeys.add('blocked_hostnames');
  }
  if (previousConfig.executablePath !== nextConfig.executablePath) {
    changedKeys.add('executable_path');
  }
  if (previousConfig.cdpUrl !== nextConfig.cdpUrl) {
    changedKeys.add('cdp_url');
  }

  if (changedKeys.size === 0) {
    return null;
  }

  return {
    blockedHostnameCount: nextConfig.blockedHostnames.length,
    changedKeys: Array.from(changedKeys).sort().join(','),
    displayMode: nextConfig.displayMode,
    previousBlockedHostnameCount: previousConfig.blockedHostnames.length,
  };
};

const countConfiguredShortcuts = (shortcutConfig: ShortcutConfig): number => (
  Object.values(shortcutConfig).filter(value => String(value || '').trim().length > 0).length
);

const buildShortcutSettingAnalyticsSummary = (
  previousShortcuts: ShortcutConfig,
  nextShortcuts: ShortcutConfig,
): ShortcutSettingAnalyticsSummary | null => {
  const keys = new Set([
    ...Object.keys(previousShortcuts),
    ...Object.keys(nextShortcuts),
    ...Object.keys(defaultConfig.shortcuts || {}),
  ]);
  let changedCount = 0;
  keys.forEach(key => {
    if ((previousShortcuts[key as ShortcutAction] || '') !== (nextShortcuts[key as ShortcutAction] || '')) {
      changedCount += 1;
    }
  });

  if (changedCount === 0) {
    return null;
  }

  const defaultShortcuts: ShortcutConfig = { ...defaultConfig.shortcuts! };
  const resetToDefault = Array.from(keys).every(key => (
    (nextShortcuts[key as ShortcutAction] || '') === (defaultShortcuts[key as ShortcutAction] || '')
  ));

  return {
    changedCount,
    configuredCount: countConfiguredShortcuts(nextShortcuts),
    disabledCount: Array.from(keys).filter(key => !String(nextShortcuts[key as ShortcutAction] || '').trim()).length,
    resetToDefault,
  };
};

const reportGeneralSettingChanged = (
  settingKey: string,
  settingValue: SettingsAnalyticsValue,
  previousValue?: SettingsAnalyticsValue,
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.GeneralSettingChanged,
    settingKey,
    settingValue,
    previousValue,
    source: SettingsAnalyticsSource.General,
  });
};

const reportAppearanceSettingChanged = (
  settingKey: string,
  settingValue: SettingsAnalyticsValue,
  previousValue?: SettingsAnalyticsValue,
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.AppearanceSettingChanged,
    settingKey,
    settingValue,
    previousValue,
    source: SettingsAnalyticsSource.Appearance,
  });
};

const reportBrowserSettingChanged = (
  params: {
    blockedHostnameCount: number;
    changedKeys: string;
    displayMode: string;
    previousBlockedHostnameCount?: number;
  },
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.BrowserSettingChanged,
    source: SettingsAnalyticsSource.Browser,
    ...params,
  });
};

const reportMemorySettingChanged = (
  summary: MemorySettingAnalyticsSummary,
): void => {
  console.debug('[Settings] reporting memory setting analytics');
  void reportYdAnalyzer({
    action: LogReporterAction.MemorySettingChanged,
    source: SettingsAnalyticsSource.Memory,
    ...summary,
  });
};

const reportMemoryEntryChanged = (
  operation: 'created' | 'updated' | 'deleted',
  entryCount?: number,
): void => {
  console.debug('[Settings] reporting memory entry analytics');
  void reportYdAnalyzer({
    action: LogReporterAction.MemoryEntryChanged,
    source: SettingsAnalyticsSource.Memory,
    operation,
    entryCount,
  });
};

const reportShortcutSettingChanged = (
  summary: ShortcutSettingAnalyticsSummary,
): void => {
  console.debug('[Settings] reporting shortcut setting analytics');
  void reportYdAnalyzer({
    action: LogReporterAction.ShortcutSettingChanged,
    source: SettingsAnalyticsSource.Shortcuts,
    ...summary,
  });
};

const reportAboutAction = (
  actionType: string,
  result: string,
  options: { missingEntryCount?: number } = {},
): void => {
  console.debug('[Settings] reporting about action analytics');
  void reportYdAnalyzer({
    action: LogReporterAction.AboutAction,
    source: SettingsAnalyticsSource.About,
    actionType,
    result,
    missingEntryCount: options.missingEntryCount,
  });
};

const reportAboutOpenSourceAction = (action: AboutOpenSourceAction): void => {
  reportAboutAction(action, 'success');
};

const reportAgentEngineSettingChanged = (
  settingKey: string,
  settingValue: SettingsAnalyticsValue,
  previousValue?: SettingsAnalyticsValue,
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.AgentEngineSettingChanged,
    settingKey,
    settingValue,
    previousValue,
    source: SettingsAnalyticsSource.AgentEngine,
  });
};

const reportAgentEngineMaintenanceAction = (
  actionType: string,
  result: string,
  options: { errorCode?: string; sizeBytes?: number } = {},
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.AgentEngineMaintenanceAction,
    actionType,
    result,
    errorCode: options.errorCode,
    sizeBytes: options.sizeBytes,
    source: SettingsAnalyticsSource.AgentEngine,
  });
};

const reportCustomModelSettingsSaved = (
  summary: CustomModelSettingsAnalyticsSummary,
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.CustomModelSettingsSaved,
    source: SettingsAnalyticsSource.Model,
    ...summary,
  });
};

const reportCustomModelConnectionTested = (
  providerKey: ProviderType,
  apiFormat: string,
  result: 'success' | 'failed',
  options: { failureReason?: string; statusCode?: number } = {},
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.CustomModelConnectionTested,
    source: SettingsAnalyticsSource.Model,
    providerKey,
    providerKind: resolveProviderAnalyticsKind(providerKey),
    apiFormat,
    result,
    failureReason: options.failureReason,
    statusCode: options.statusCode,
  });
};

const AGENT_TASK_SLOT_COMMANDS: ShortcutCommandDefinition[] = [
  ShortcutAction.OpenAgentTask1,
  ShortcutAction.OpenAgentTask2,
  ShortcutAction.OpenAgentTask3,
  ShortcutAction.OpenAgentTask4,
  ShortcutAction.OpenAgentTask5,
  ShortcutAction.OpenAgentTask6,
  ShortcutAction.OpenAgentTask7,
  ShortcutAction.OpenAgentTask8,
  ShortcutAction.OpenAgentTask9,
].map((key, index) => ({
  key,
  labelKey: 'shortcutOpenAgentTaskSlot',
  descriptionKey: 'shortcutDescOpenAgentTaskSlot',
  slot: index + 1,
}));

const SETTINGS_TAB_SHORTCUT_COMMANDS: ShortcutCommandDefinition[] = [
  { key: ShortcutAction.OpenSettingsGeneral, tabLabelKey: 'general' },
  { key: ShortcutAction.OpenSettingsAppearance, tabLabelKey: 'appearance' },
  { key: ShortcutAction.OpenSettingsDesktopCompanion, tabLabelKey: 'desktopCompanionTitle' },
  { key: ShortcutAction.OpenSettingsModel, tabLabelKey: 'settingsCustomModel' },
  { key: ShortcutAction.OpenSettingsIm, tabLabelKey: 'imBot' },
  { key: ShortcutAction.OpenSettingsBrowser, tabLabelKey: 'browserWebAccessTab' },
  { key: ShortcutAction.OpenSettingsMemory, tabLabelKey: 'coworkMemoryTitle' },
  { key: ShortcutAction.OpenSettingsEmail, tabLabelKey: 'emailTab' },
  { key: ShortcutAction.OpenSettingsPlugins, tabLabelKey: 'pluginsTab' },
  { key: ShortcutAction.OpenSettingsDataPrivacy, tabLabelKey: 'dataPrivacyTab' },
  { key: ShortcutAction.OpenSettingsAbout, tabLabelKey: 'about' },
].map(command => ({
  ...command,
  labelKey: 'shortcutOpenSettingsTab',
  descriptionKey: 'shortcutDescOpenSettingsTab',
}));

const SHORTCUT_COMMAND_GROUPS: Array<{
  titleKey: string;
  commands: ShortcutCommandDefinition[];
}> = [
  {
    titleKey: 'shortcutGroupCowork',
    commands: [
      { key: ShortcutAction.NewChat, labelKey: 'newChat', descriptionKey: 'shortcutDescNewChat' },
      { key: ShortcutAction.FocusPrompt, labelKey: 'shortcutFocusPrompt', descriptionKey: 'shortcutDescFocusPrompt' },
      { key: ShortcutAction.VoiceInput, labelKey: 'shortcutVoiceInput', descriptionKey: 'shortcutDescVoiceInput' },
      { key: ShortcutAction.StopCurrentTask, labelKey: 'shortcutStopCurrentTask', descriptionKey: 'shortcutDescStopCurrentTask' },
      { key: ShortcutAction.Search, labelKey: 'search', descriptionKey: 'shortcutDescSearch' },
      { key: ShortcutAction.ConversationSearch, labelKey: 'shortcutConversationSearch', descriptionKey: 'shortcutDescConversationSearch' },
      { key: ShortcutAction.ToggleArtifacts, labelKey: 'shortcutToggleArtifacts', descriptionKey: 'shortcutDescToggleArtifacts' },
      {
        key: ShortcutAction.SendMessage,
        labelKey: 'sendMessageShortcut',
        descriptionKey: 'shortcutDescSendMessage',
        inputType: 'send',
      },
    ],
  },
  {
    titleKey: 'shortcutGroupNavigation',
    commands: [
      { key: ShortcutAction.OpenCowork, labelKey: 'shortcutOpenCowork', descriptionKey: 'shortcutDescOpenCowork' },
      { key: ShortcutAction.OpenScheduledTasks, labelKey: 'shortcutOpenScheduledTasks', descriptionKey: 'shortcutDescOpenScheduledTasks' },
      { key: ShortcutAction.OpenKits, labelKey: 'shortcutOpenKits', descriptionKey: 'shortcutDescOpenKits' },
      { key: ShortcutAction.OpenSkills, labelKey: 'shortcutOpenSkills', descriptionKey: 'shortcutDescOpenSkills' },
      { key: ShortcutAction.OpenMcp, labelKey: 'shortcutOpenMcp', descriptionKey: 'shortcutDescOpenMcp' },
      { key: ShortcutAction.ToggleSidebar, labelKey: 'shortcutToggleSidebar', descriptionKey: 'shortcutDescToggleSidebar' },
    ],
  },
  {
    titleKey: 'shortcutGroupApp',
    commands: [
      { key: SettingsShortcutAction.QuickPanel, labelKey: 'shortcutQuickPanel', descriptionKey: 'shortcutDescQuickPanel' },
      { key: ShortcutAction.Settings, labelKey: 'openSettings', descriptionKey: 'shortcutDescSettings' },
      { key: ShortcutAction.ShowShortcuts, labelKey: 'shortcutShowShortcuts', descriptionKey: 'shortcutDescShowShortcuts' },
    ],
  },
  {
    titleKey: 'shortcutGroupAgent',
    commands: [
      { key: ShortcutAction.PreviousAgent, labelKey: 'shortcutPreviousAgent', descriptionKey: 'shortcutDescPreviousAgent' },
      { key: ShortcutAction.NextAgent, labelKey: 'shortcutNextAgent', descriptionKey: 'shortcutDescNextAgent' },
      {
        key: ShortcutAction.ShowCurrentAgentTasks,
        labelKey: 'shortcutShowCurrentAgentTasks',
        descriptionKey: 'shortcutDescShowCurrentAgentTasks',
      },
      {
        key: ShortcutAction.CollapseCurrentAgentTasks,
        labelKey: 'shortcutCollapseCurrentAgentTasks',
        descriptionKey: 'shortcutDescCollapseCurrentAgentTasks',
      },
      ...AGENT_TASK_SLOT_COMMANDS,
    ],
  },
  {
    titleKey: 'shortcutGroupSettingsTabs',
    commands: SETTINGS_TAB_SHORTCUT_COMMANDS,
  },
];

const SHORTCUT_COMMANDS = SHORTCUT_COMMAND_GROUPS.flatMap(group => group.commands);

const getShortcutCommandText = (
  command: ShortcutCommandDefinition,
  field: 'labelKey' | 'descriptionKey',
) => {
  const value = i18nService.t(command[field]);
  return value
    .replace('{slot}', String(command.slot ?? ''))
    .replace('{tab}', command.tabLabelKey ? i18nService.t(command.tabLabelKey) : '');
};

const SettingsSlidersIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <path d="M14 17H5" />
    <path d="M19 7h-9" />
    <circle cx="17" cy="17" r="3" />
    <circle cx="7" cy="7" r="3" />
  </svg>
);

// A desktop screen with the floating orb docked on its corner.
const FloatingOrbTabIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M21 11.25v-4.5A2.25 2.25 0 0 0 18.75 4.5H5.25A2.25 2.25 0 0 0 3 6.75V15a2.25 2.25 0 0 0 2.25 2.25h8.25" />
    <path d="M9.75 20.25h4.5M12 17.25v3" />
    <circle cx="18.75" cy="16.5" r="3" />
    <circle cx="18.75" cy="16.5" r="1" fill="currentColor" stroke="none" />
  </svg>
);

export type SettingsOpenOptions = {
  openComputerUse?: boolean;
  initialTab?: TabType;
  initialMemoryAgentId?: string;
  notice?: string;
  noticeI18nKey?: string;
  noticeExtra?: string;
};

interface SettingsProps extends SettingsOpenOptions {
  onShowLogin: () => void;
  onClose: () => void;
  onStartAiSkin?: (text: string, kitId: string) => void;
  initialTabRequestId?: number;
  onUpdateFound?: (info: AppUpdateInfo) => void;
  enterpriseConfig?: {
    ui?: Record<string, 'hide' | 'disable' | 'readonly'>;
    disableUpdate?: boolean;
  } | null;
}


type ProviderConnectionTestResult = {
  success: boolean;
  message: string;
  provider: ProviderType;
};

const ABOUT_CONTACT_EMAIL = 'lobsterai.project@rd.netease.com';
const ABOUT_USER_MANUAL_URL = 'https://lobsterai.youdao.com/#/docs/lobsterai_user_manual';
const ABOUT_USER_COMMUNITY_URL = 'https://lobsterai.youdao.com/#/about';
const ABOUT_SERVICE_TERMS_URL = 'https://c.youdao.com/dict/hardware/lobsterai/lobsterai_service.html';

// MiniMax Portal OAuth constants
const MINIMAX_OAUTH_CLIENT_ID = '78257093-7e40-4613-99e0-527b14b39113';
const MINIMAX_OAUTH_SCOPE = 'group_id profile model.completion';
const MINIMAX_OAUTH_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:user_code';
const MINIMAX_BASE_URL_CN = 'https://api.minimaxi.com/anthropic';
const MINIMAX_BASE_URL_GLOBAL = 'https://api.minimax.io/anthropic';
const MINIMAX_CODE_ENDPOINT_CN = 'https://api.minimaxi.com/oauth/code';
const MINIMAX_CODE_ENDPOINT_GLOBAL = 'https://api.minimax.io/oauth/code';
const MINIMAX_TOKEN_ENDPOINT_CN = 'https://api.minimaxi.com/oauth/token';
const MINIMAX_TOKEN_ENDPOINT_GLOBAL = 'https://api.minimax.io/oauth/token';

type MiniMaxRegion = 'cn' | 'global';
type MiniMaxOAuthPhase =
  | { kind: 'idle' }
  | { kind: 'requesting_code' }
  | { kind: 'pending'; userCode: string; verificationUri: string }
  | { kind: 'success' }
  | { kind: 'error'; message: string };

async function generateMiniMaxPkce(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifierArray = new Uint8Array(32);
  crypto.getRandomValues(verifierArray);
  const verifier = btoa(String.fromCharCode(...verifierArray))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  const stateArray = new Uint8Array(16);
  crypto.getRandomValues(stateArray);
  const state = btoa(String.fromCharCode(...stateArray))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  return { verifier, challenge, state };
}

const copyTextFallback = (text: string): boolean => {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);
  return copied;
};

const copyTextToClipboard = async (text: string): Promise<boolean> => {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (clipboardError) {
      console.warn('Navigator clipboard write failed, trying fallback:', clipboardError);
    }
  }

  try {
    return copyTextFallback(text);
  } catch (fallbackError) {
    console.error('Fallback clipboard copy failed:', fallbackError);
    return false;
  }
};

const getUpdateCheckStatusFromRuntimeStatus = (
  state: AppUpdateRuntimeState,
): 'idle' | 'checking' | 'upToDate' | 'error' | 'downloading' | 'ready' => {
  if (state.source !== AppUpdateSource.Manual) {
    return 'idle';
  }
  switch (state.status) {
    case AppUpdateStatus.Checking:
      return 'checking';
    case AppUpdateStatus.Downloading:
      return 'downloading';
    case AppUpdateStatus.Ready:
      return 'ready';
    case AppUpdateStatus.Error:
      return 'error';
    default:
      return 'idle';
  }
};

const isShortcutInputActive = () => {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return false;
  return activeElement.dataset.shortcutInput === 'true';
};

const isTextEditingActive = () => {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return false;
  if (activeElement.isContentEditable) return true;
  if (activeElement instanceof HTMLTextAreaElement) return true;
  if (activeElement instanceof HTMLSelectElement) return true;
  return activeElement instanceof HTMLInputElement;
};

const SEND_SHORTCUT_OPTIONS = [
  { value: 'Enter', label: 'Enter', labelMac: 'Enter' },
  { value: 'Shift+Enter', label: 'Shift+Enter', labelMac: 'Shift+Enter' },
  { value: 'Ctrl+Enter', label: 'Ctrl+Enter', labelMac: 'Cmd+Enter' },
  { value: 'Alt+Enter', label: 'Alt+Enter', labelMac: 'Option+Enter' },
] as const;

const isMacPlatform = navigator.platform.includes('Mac');

const ShortcutRecorder: React.FC<{
  value: string;
  label: string;
  global?: boolean;
  disabled?: boolean;
  onChange: (v: string) => void;
}> = ({ value, label, global = false, disabled = false, onChange }) => {
  const [recording, setRecording] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const displayValue = formatShortcutForDisplay(value, { isMac: isMacPlatform });
  const editLabel = i18nService.t('shortcutEditCommand').replace('{command}', label);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!recording || disabled) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { setRecording(false); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { onChange(''); setRecording(false); return; }
    const shortcut = global
      ? companionShortcutFromKeys(e)
      : formatShortcutFromEvent(e.nativeEvent, { isMac: isMacPlatform });
    if (shortcut) { onChange(shortcut); setRecording(false); }
  };

  useEffect(() => {
    if (!recording) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setRecording(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [recording]);

  if (recording) {
    return (
      <div ref={containerRef} className="flex items-center gap-3">
        <button
          autoFocus
          type="button"
          disabled={disabled}
          data-shortcut-input="true"
          onKeyDown={handleKeyDown}
          className="h-8 min-w-[8rem] rounded-xl border border-border bg-surface px-4 text-xs font-medium text-foreground shadow-sm outline-none transition-colors focus:border-primary focus:ring-1 focus:ring-primary/25"
        >
          {i18nService.t('shortcutPressShortcut')}
        </button>
        <button
          type="button"
          data-shortcut-input="true"
          onClick={() => setRecording(false)}
          className="text-xs font-medium text-secondary transition-colors hover:text-foreground"
        >
          {i18nService.t('cancel')}
        </button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <span
        title={displayValue || i18nService.t('shortcutNotSet')}
        className="min-w-[5.5rem] max-w-[9rem] truncate rounded-full bg-surface-raised px-3 py-1 text-center text-xs font-medium text-secondary"
      >
        {displayValue || i18nService.t('shortcutNotSet')}
      </span>
      <button
        type="button"
        onClick={() => setRecording(true)}
        disabled={disabled}
        title={editLabel}
        aria-label={editLabel}
        className="pointer-events-none inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-secondary opacity-0 transition-colors hover:bg-surface-raised hover:text-foreground group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
      >
        <EditIcon className="h-4 w-4" />
      </button>
    </div>
  );
};

const SendShortcutSelect: React.FC<{ value: string; onChange: (v: string) => void }> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const currentLabel = (() => {
    const opt = SEND_SHORTCUT_OPTIONS.find(o => o.value === value);
    if (!value) return i18nService.t('shortcutNotSet');
    if (!opt) return formatShortcutForDisplay(value, { isMac: isMacPlatform });
    return isMacPlatform ? opt.labelMac : opt.label;
  })();

  return (
    <div ref={containerRef} className="flex items-center gap-2">
      <div className="relative">
        <div
          onClick={() => setOpen(!open)}
          className={`w-28 rounded-lg border px-2.5 py-1 text-xs cursor-pointer select-none text-center outline-none transition-colors
            dark:bg-claude-darkSurfaceInset bg-claude-surfaceInset dark:text-claude-darkText text-claude-text
            ${open
              ? 'border-foreground/40 ring-1 ring-foreground/10'
              : 'border-border hover:border-foreground/25'
            }`}
        >
          {currentLabel}
        </div>
        {open && (
          <div className="absolute right-0 mt-1 z-50 min-w-[160px] rounded-xl border border-border bg-surface shadow-elevated py-1">
            {SEND_SHORTCUT_OPTIONS.map((option) => {
              const label = isMacPlatform ? option.labelMac : option.label;
              const isActive = value === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => { onChange(option.value); setOpen(false); }}
                  className={`flex items-center justify-between w-full px-3 py-1.5 text-xs transition-colors
                    ${isActive
                      ? 'bg-surface-raised text-foreground font-medium'
                      : 'text-foreground'
                    } hover:bg-surface-raised`}
                >
                  <span>{label}</span>
                  {isActive && <span className="text-foreground">✓</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <span className="h-6 w-6 shrink-0" aria-hidden="true" />
    </div>
  );
};

const skipCloudSyncSubscription = () => () => undefined;

const Settings: React.FC<SettingsProps> = ({
  onClose,
  onShowLogin,
  onStartAiSkin,
  initialTab,
  openComputerUse,
  initialMemoryAgentId,
  initialTabRequestId,
  notice,
  noticeI18nKey,
  noticeExtra,
  onUpdateFound,
  enterpriseConfig,
}) => {
  const dispatch = useDispatch();
  const showCloudSync = ENABLE_MOBILE_REMOTE_AND_CLOUD_SYNC && enterpriseConfig?.ui?.['settings.cloudSync'] !== 'hide';
  const remoteSyncSnapshot = useSyncExternalStore(
    showCloudSync ? remoteSettingsService.subscribeSummary : skipCloudSyncSubscription,
    remoteSettingsService.getSnapshot,
    remoteSettingsService.getSnapshot,
  );
  const hasDataPrivacySyncAttention = showCloudSync
    && hasCloudSyncAttention(remoteSyncSnapshot.state, remoteSyncSnapshot.error);
  const {
    activeSkin,
    isAppearanceChanging,
    selectThemeById,
    selectThemeMode,
  } = useSkin();
  // 状态
  const [activeTab, setActiveTab] = useState<TabType>(() =>
    settingsTabTarget(initialTab, enterpriseConfig?.ui)
      ?? settingsTabTarget(undefined, enterpriseConfig?.ui)
      ?? SettingsTabId.General);
  const lastTabRequest = useRef({ initialTab, initialTabRequestId });
  const promptedTab = useRef<SettingsTab | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>('system');
  const [themeId, setThemeId] = useState<string>(themeService.getDefaultThemeId());
  const [uiFontSize, setUiFontSize] = useState<number>(FontPreferences.UiFontSizeDefault);
  const [codeFontSize, setCodeFontSize] = useState<number>(FontPreferences.CodeFontSizeDefault);
  const [language, setLanguage] = useState<LanguageType>('zh');
  const [artifactAutoPreviewEnabled, setArtifactAutoPreviewEnabled] = useState(false);
  const [autoLaunch, setAutoLaunchState] = useState(false);
  const [useSystemProxy, setUseSystemProxy] = useState(false);
  const [usageAnalyticsEnabled, setUsageAnalyticsEnabled] = useState(true);
  const [taskCompletionNotificationMode, setTaskCompletionNotificationMode] =
    useState<TaskCompletionNotificationMode>(TaskCompletionNotificationMode.Unfocused);
  const [permissionNotificationsEnabled, setPermissionNotificationsEnabled] = useState(true);
  const [questionNotificationsEnabled, setQuestionNotificationsEnabled] = useState(true);
  const [browserWebAccess, setBrowserWebAccess] = useState<BrowserWebAccessConfig>(() => ({
    ...defaultBrowserWebAccessConfig,
    blockedHostnames: [...defaultBrowserWebAccessConfig.blockedHostnames],
  }));
  const [isUpdatingAutoLaunch, setIsUpdatingAutoLaunch] = useState(false);
  const [preventSleep, setPreventSleepState] = useState(false);
  const [isUpdatingPreventSleep, setIsUpdatingPreventSleep] = useState(false);
  const [quitConfirmation, setQuitConfirmationState] = useState(true);
  const [isUpdatingQuitConfirmation, setIsUpdatingQuitConfirmation] = useState(false);
  const [isUpdatingUseSystemProxy, setIsUpdatingUseSystemProxy] = useState(false);
  const [isUpdatingShortcut, setIsUpdatingShortcut] = useState(false);
  const [showResetShortcutsConfirm, setShowResetShortcutsConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const buildNoticeMessage = useCallback((): string | null => {
    if (noticeI18nKey) {
      const base = i18nService.t(noticeI18nKey);
      return noticeExtra ? `${base} (${noticeExtra})` : base;
    }
    return notice ?? null;
  }, [notice, noticeExtra, noticeI18nKey]);

  const [noticeMessage, setNoticeMessage] = useState<string | null>(() => buildNoticeMessage());
  const [testResult, setTestResult] = useState<ProviderConnectionTestResult | null>(null);
  const [isTestResultModalOpen, setIsTestResultModalOpen] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [pendingDeleteProvider, setPendingDeleteProvider] = useState<ProviderType | null>(null);
  const dirtyGuardRef = useRef<SettingsDirtyGuardEntry | null>(null);
  const [pendingGuardedAction, setPendingGuardedAction] = useState<(() => void) | null>(null);
  const [isSavingPendingGuard, setIsSavingPendingGuard] = useState(false);
  const [pendingGuardError, setPendingGuardError] = useState<string | null>(null);
  const fontSizeSaveTimerRef = useRef<number | null>(null);
  const pendingFontSizesRef = useRef<{ uiFontSize: number; codeFontSize: number } | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const handleDefaultThemeChanged = (event: Event) => {
      const detail = (event as CustomEvent<ThemeDefaultChangedDetail>).detail;
      if (!detail) {
        return;
      }

      setTheme(detail.mode);
      setThemeId(detail.themeId);
    };

    window.addEventListener(ThemeServiceEvent.DefaultChanged, handleDefaultThemeChanged);
    return () => {
      window.removeEventListener(ThemeServiceEvent.DefaultChanged, handleDefaultThemeChanged);
    };
  }, []);

  // Add state for active provider
  const [activeProvider, setActiveProvider] = useState<ProviderType>(getDefaultActiveProvider());
  const [showApiKey, setShowApiKey] = useState(false);

  // MiniMax OAuth state
  const [minimaxOAuthPhase, setMinimaxOAuthPhase] = useState<MiniMaxOAuthPhase>({ kind: 'idle' });
  const [minimaxOAuthRegion, setMinimaxOAuthRegion] = useState<MiniMaxRegion>('cn');
  const minimaxOAuthCancelRef = useRef(false);

  // OpenAI ChatGPT (Codex) OAuth state
  type OpenAIOAuthPhase =
    | { kind: 'idle' }
    | { kind: 'pending' }
    | { kind: 'success'; email?: string }
    | { kind: 'error'; message: string };
  const [openaiOAuthPhase, setOpenaiOAuthPhase] = useState<OpenAIOAuthPhase>({ kind: 'idle' });
  // Mirrors <CODEX_HOME>/auth.json on disk; refreshed on tab focus and after
  // login/logout. `null` = not yet checked.
  const [openaiOAuthStatus, setOpenaiOAuthStatus] = useState<
    { loggedIn: false } | { loggedIn: true; email?: string } | null
  >(null);

  // xAI (Grok) OAuth state
  type XaiOAuthPhase =
    | { kind: 'idle' }
    | { kind: 'pending' }
    | { kind: 'device_code'; userCode: string; verificationUri: string }
    | { kind: 'success'; email?: string }
    | { kind: 'error'; message: string };
  const [xaiOAuthPhase, setXaiOAuthPhase] = useState<XaiOAuthPhase>({ kind: 'idle' });
  // Mirrors the OpenClaw auth-profiles store on disk; refreshed whenever the
  // xAI provider tab becomes active and after login/logout. `null` = not yet checked.
  const [xaiOAuthStatus, setXaiOAuthStatus] = useState<
    { loggedIn: false } | { loggedIn: true; email?: string } | null
  >(null);

  // Add state for providers configuration (displayed state vs persisted baseline)
  const [providers, setProviders] = useState<ProvidersConfig>(() => getDefaultProviders());
  const [savedProviders, setSavedProviders] = useState<ProvidersConfig>(() => getDefaultProviders());
  const providersRef = useRef<ProvidersConfig>(providers);
  providersRef.current = providers;
  const visibleProviderConfigRef = useRef<ProviderConfig | undefined>(undefined);
  visibleProviderConfigRef.current = activeTab === SettingsTabId.Model ? providers[activeProvider] : undefined;
  const savedProvidersRef = useRef<ProvidersConfig>(savedProviders);
  savedProvidersRef.current = savedProviders;
  const [connectionFormStatus, setConnectionFormStatus] = useState<SettingsFormStatus>(SettingsFormStatus.Idle);
  const [connectionSaveError, setConnectionSaveError] = useState<string | null>(null);
  const connectionSavedTimerRef = useRef<number | null>(null);

  const clearConnectionSavedTimer = useCallback(() => {
    if (connectionSavedTimerRef.current !== null) {
      window.clearTimeout(connectionSavedTimerRef.current);
      connectionSavedTimerRef.current = null;
    }
  }, []);

  const persistProvidersSnapshot = useCallback(async (
    nextProvidersToPersist: ProvidersConfig,
    primaryHint: ProviderType,
  ): Promise<ProvidersConfig> => {
    const previousSaved = savedProvidersRef.current;
    const normalizedProviders = normalizeProvidersForSettingsSave(nextProvidersToPersist);
    const primaryProvider = resolvePrimaryProviderForSettingsSave(normalizedProviders, primaryHint);

    await configService.updateConfig({
      api: {
        key: primaryProvider.apiKey,
        baseUrl: primaryProvider.baseUrl,
      },
      providers: normalizedProviders,
    });

    apiService.setConfig({
      apiKey: primaryProvider.apiKey,
      baseUrl: primaryProvider.baseUrl,
    });
    dispatch(setAvailableModels(buildAvailableModelsFromProviders(normalizedProviders)));

    savedProvidersRef.current = normalizedProviders;
    if (mountedRef.current) {
      setSavedProviders(normalizedProviders);
    }

    if (usageAnalyticsEnabled) {
      const summary = buildCustomModelSettingsAnalyticsSummary(
        normalizeProvidersForSettingsSave(previousSaved),
        normalizedProviders,
      );
      if (summary) {
        reportCustomModelSettingsSaved(summary);
      }
    }

    return normalizedProviders;
  }, [dispatch, usageAnalyticsEnabled]);

  const providerTransfer = useProviderTransfer({
    providers,
    onError: setError,
    onImport: (next, legacy) => {
      setProviders(next);
      setIsTestResultModalOpen(false);
      setTestResult(null);
      setNoticeMessage(i18nService.t(legacy ? 'providersLegacyImported' : 'providersImported'));
      void persistProvidersSnapshot(next, activeProvider).catch((saveError) => {
        console.error('[Settings] failed to persist imported providers:', saveError);
        setError(saveError instanceof Error ? saveError.message : i18nService.t('failedToSaveSettings'));
      });
    },
  });
  const isImportingProviders = providerTransfer.reading || providerTransfer.busy;
  const isExportingProviders = providerTransfer.busy;
  const modelDiscovery = useModelDiscovery({
    activeProvider,
    providers,
    setProviders,
    onModelsUpdated: (provider, nextModels) => {
      const { nextSaved, nextCurrent } = applyImmediateProviderMutation(
        savedProvidersRef.current,
        providersRef.current,
        provider,
        (cfg) => ({ ...cfg, models: nextModels }),
      );
      setProviders(nextCurrent);
      if (nextSaved) {
        void persistProvidersSnapshot(nextSaved, provider).catch((saveError) => {
          console.error('[Settings] failed to persist discovered models:', saveError);
          setError(saveError instanceof Error ? saveError.message : i18nService.t('failedToSaveSettings'));
        });
      }
    },
  });

  // authType defaults to undefined on first open, which should behave as OAuth mode
  const minimaxIsOAuthMode = providers.minimax.authType !== 'apikey';
  // OpenAI defaults to API key mode unless the user explicitly opts in to OAuth
  const openaiIsOAuthMode = providers.openai.authType === 'oauth';
  // xAI likewise defaults to API key mode; OAuth is an explicit opt-in
  const xaiIsOAuthMode = providers.xai.authType === 'oauth';
  const isBaseUrlLocked = (activeProvider === 'zhipu' && providers.zhipu.codingPlanEnabled) || (activeProvider === 'qwen' && providers.qwen.codingPlanEnabled) || (activeProvider === 'volcengine' && providers.volcengine.codingPlanEnabled) || (activeProvider === 'moonshot' && providers.moonshot.codingPlanEnabled) || (activeProvider === 'qianfan' && providers.qianfan.codingPlanEnabled) || (activeProvider === 'xiaomi' && providers.xiaomi.codingPlanEnabled) || (activeProvider === 'minimax' && minimaxIsOAuthMode) || (activeProvider === 'openai' && openaiIsOAuthMode) || (activeProvider === 'xai' && xaiIsOAuthMode);

  // 创建引用来确保内容区域的滚动
  const contentRef = useRef<HTMLDivElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const emailCopiedTimerRef = useRef<number | null>(null);
  const openClawGatewayCopiedTimerRef = useRef<number | null>(null);
  const updateCheckTimerRef = useRef<number | null>(null);

  // 快捷键设置
  const [shortcuts, setShortcuts] = useState<ShortcutConfig>(() => ({ ...defaultConfig.shortcuts! }));
  const { state: companionState, error: companionLoadError } = useDesktopCompanionState();
  const shortcutBindings = useMemo(() => ({
    ...shortcuts,
    [SettingsShortcutAction.QuickPanel]: companionState?.preferences.shortcut ?? '',
  }), [shortcuts, companionState?.preferences.shortcut]);
  const [shortcutSearchQuery, setShortcutSearchQuery] = useState('');

  // GitHub Copilot device code auth state
  const [copilotAuthStatus, setCopilotAuthStatus] = useState<'idle' | 'requesting' | 'awaiting_user' | 'polling' | 'authenticated' | 'error'>('idle');
  const [copilotUserCode, setCopilotUserCode] = useState('');
  const [copilotVerificationUri, setCopilotVerificationUri] = useState('');
  const [copilotGithubUser, setCopilotGithubUser] = useState('');
  const [copilotError, setCopilotError] = useState<string | null>(null);

  // State for model editing
  const [isAddingModel, setIsAddingModel] = useState(false);
  const [isEditingModel, setIsEditingModel] = useState(false);
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [newModelName, setNewModelName] = useState('');
  const [newModelId, setNewModelId] = useState('');
  const [newModelSupportsImage, setNewModelSupportsImage] = useState(false);
  const [newModelSupportsThinking, setNewModelSupportsThinking] = useState(false);
  const [newModelThinkingLevelMap, setNewModelThinkingLevelMap] = useState<ModelThinkingLevelMap | undefined>(undefined);
  const [newModelContextWindow, setNewModelContextWindow] = useState<string>('');
  const [newModelMaxTokens, setNewModelMaxTokens] = useState<string>('');
  const [newModelCustomParams, setNewModelCustomParams] = useState<string>('');
  const [modelFormError, setModelFormError] = useState<string | null>(null);
  const modelCapabilityTouchedRef = useRef({ image: false, thinking: false });

  // About tab
  const [appVersion, setAppVersion] = useState('');
  const [emailCopied, setEmailCopied] = useState(false);
  const [isExportingLogs, setIsExportingLogs] = useState(false);
  const [testMode, setTestMode] = useState(false);
  const [logoClickCount, setLogoClickCount] = useState(0);
  const [testModeUnlocked, setTestModeUnlocked] = useState(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<'idle' | 'checking' | 'upToDate' | 'error' | 'downloading' | 'ready'>('idle');
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateRuntimeState | null>(null);
  const showOpenSourceEntries = enterpriseConfig?.ui?.[OPEN_SOURCE_ENTERPRISE_UI_KEY] !== 'hide';

  useEffect(() => {
    window.electron.appInfo.getVersion().then(setAppVersion);
  }, []);

  useEffect(() => {
    setShowApiKey(false);
  }, [activeProvider]);

  useEffect(() => {
    let mounted = true;

    const syncUpdateStatus = async () => {
      try {
        const state = await window.electron.appUpdate.getState();
        if (!mounted) {
          return;
        }
        setAppUpdateState(state);
        setUpdateCheckStatus(getUpdateCheckStatusFromRuntimeStatus(state));
      } catch (error) {
        console.error('Failed to load app update state in settings:', error);
      }
    };

    void syncUpdateStatus();

    const unsubscribe = window.electron.appUpdate.onStateChanged((state) => {
      if (
        updateCheckTimerRef.current != null &&
        state.source === AppUpdateSource.Manual &&
        state.status !== AppUpdateStatus.Idle
      ) {
        window.clearTimeout(updateCheckTimerRef.current);
        updateCheckTimerRef.current = null;
      }
      setAppUpdateState(state);
      setUpdateCheckStatus(getUpdateCheckStatusFromRuntimeStatus(state));
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const handleCopyContactEmail = useCallback(async () => {
    const copied = await copyTextToClipboard(ABOUT_CONTACT_EMAIL);
    reportAboutAction('copy_contact_email', copied ? 'success' : 'failed');
    if (copied) {
      setEmailCopied(true);
      if (emailCopiedTimerRef.current != null) {
        window.clearTimeout(emailCopiedTimerRef.current);
      }
      emailCopiedTimerRef.current = window.setTimeout(() => {
        setEmailCopied(false);
        emailCopiedTimerRef.current = null;
      }, 1200);
    }
  }, []);

  const authUser = useSelector((state: RootState) => state.auth.user);

  const handleCheckUpdate = useCallback(async () => {
    if (updateCheckStatus === 'checking' || !appVersion) return;
    setUpdateCheckStatus('checking');
    try {
      const result = await window.electron.appUpdate.checkNow({ manual: true, userId: authUser?.yid });
      if (!result.success) {
        throw new Error(result.error || 'Update check failed');
      }

      if (!result.updateFound) {
        setUpdateCheckStatus('upToDate');
        reportAboutAction('check_update', 'up_to_date');
        if (updateCheckTimerRef.current != null) {
          window.clearTimeout(updateCheckTimerRef.current);
        }
        updateCheckTimerRef.current = window.setTimeout(() => {
          setUpdateCheckStatus('idle');
          updateCheckTimerRef.current = null;
        }, 3000);
        return;
      }

      if (result.state.status === AppUpdateStatus.Ready) {
        setUpdateCheckStatus('ready');
        reportAboutAction('check_update', 'ready');
      } else if (result.state.status === AppUpdateStatus.Downloading) {
        setUpdateCheckStatus('downloading');
        reportAboutAction('check_update', 'downloading');
      } else {
        setUpdateCheckStatus('idle');
        reportAboutAction('check_update', 'update_found');
      }

      // A download already running in the background reports its progress on
      // this button; opening the update dialog on top of it only adds noise.
      if (result.state.info && result.state.status !== AppUpdateStatus.Downloading) {
        onUpdateFound?.(result.state.info);
      }
    } catch {
      reportAboutAction('check_update', 'failed');
      setUpdateCheckStatus('error');
      if (updateCheckTimerRef.current != null) {
        window.clearTimeout(updateCheckTimerRef.current);
      }
      updateCheckTimerRef.current = window.setTimeout(() => {
        setUpdateCheckStatus('idle');
        updateCheckTimerRef.current = null;
      }, 3000);
    }
  }, [appVersion, authUser, updateCheckStatus, onUpdateFound]);

  const updateButtonLabel = (() => {
    if (
      updateCheckStatus === 'downloading' &&
      appUpdateState?.progress?.percent != null &&
      Number.isFinite(appUpdateState.progress.percent)
    ) {
      return `${i18nService.t('updateDownloadingBackground')} ${Math.round(appUpdateState.progress.percent * 100)}%`;
    }
    if (updateCheckStatus === 'checking') return i18nService.t('updateChecking');
    if (updateCheckStatus === 'downloading') return i18nService.t('updateDownloadingBackground');
    if (updateCheckStatus === 'ready') return i18nService.t('updateReadyTitle');
    if (updateCheckStatus === 'upToDate') return i18nService.t('updateUpToDate');
    if (updateCheckStatus === 'error') return i18nService.t('updateCheckFailed');
    return i18nService.t('checkForUpdate');
  })();

  const handleOpenUserManual = useCallback(() => {
    reportAboutAction('open_user_manual', 'success');
    void window.electron.shell.openExternal(ABOUT_USER_MANUAL_URL);
  }, []);

  const handleOpenUserCommunity = useCallback(() => {
    reportAboutAction('open_user_community', 'success');
    void window.electron.shell.openExternal(ABOUT_USER_COMMUNITY_URL);
  }, []);

  const handleOpenServiceTerms = useCallback(() => {
    reportAboutAction('open_service_terms', 'success');
    void window.electron.shell.openExternal(ABOUT_SERVICE_TERMS_URL);
  }, []);

  const handleExportLogs = useCallback(async () => {
    if (isExportingLogs) {
      return;
    }

    setError(null);
    setNoticeMessage(null);
    setIsExportingLogs(true);
    try {
      const result = await window.electron.log.exportZip();
      if (!result.success) {
        setError(result.error || i18nService.t('aboutExportLogsFailed'));
        reportAboutAction('export_logs', 'failed');
        return;
      }
      if (result.canceled) {
        reportAboutAction('export_logs', 'canceled');
        return;
      }

      if (result.path) {
        await window.electron.shell.showItemInFolder(result.path);
      }

      if ((result.missingEntries?.length ?? 0) > 0) {
        const missingList = result.missingEntries?.join(', ') || '';
        setNoticeMessage(`${i18nService.t('aboutExportLogsPartial')}: ${missingList}`);
      } else {
        setNoticeMessage(i18nService.t('aboutExportLogsSuccess'));
      }
      reportAboutAction('export_logs', 'success', {
        missingEntryCount: result.missingEntries?.length ?? 0,
      });
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : i18nService.t('aboutExportLogsFailed'));
      reportAboutAction('export_logs', 'failed');
    } finally {
      setIsExportingLogs(false);
    }
  }, [isExportingLogs]);

  const coworkConfig = useSelector(selectCoworkConfig);

  const [coworkAgentEngine, setCoworkAgentEngine] = useState<CoworkAgentEngine>(coworkConfig.agentEngine || 'dsh');
  const [coworkMemoryEnabled, setCoworkMemoryEnabled] = useState<boolean>(coworkConfig.memoryEnabled ?? true);
  const [coworkMemoryLlmJudgeEnabled, setCoworkMemoryLlmJudgeEnabled] = useState<boolean>(coworkConfig.memoryLlmJudgeEnabled ?? false);
  const [tempStorageUsageBytes, setTempStorageUsageBytes] = useState<number | null>(null);
  const [tempStorageCleanableBytes, setTempStorageCleanableBytes] = useState<number | null>(null);
  const [isCleaningTempStorage, setIsCleaningTempStorage] = useState<boolean>(false);
  const [tempStorageCleanResult, setTempStorageCleanResult] = useState<string | null>(null);
  const [isLoadingTempCleanPreview, setIsLoadingTempCleanPreview] = useState<boolean>(false);
  const [tempCleanPreviewDirs, setTempCleanPreviewDirs] = useState<CoworkTempDirPreview[]>([]);
  const [tempCleanSelection, setTempCleanSelection] = useState<Record<string, boolean>>({});
  const [showTempCleanConfirm, setShowTempCleanConfirm] = useState<boolean>(false);
  const [openClawHeartbeatEnabled, setOpenClawHeartbeatEnabled] = useState<boolean>(coworkConfig.openClawHeartbeatEnabled ?? false);
  const [openClawSkillReviewEnabled, setOpenClawSkillReviewEnabled] = useState<boolean>(coworkConfig.openClawSkillReviewEnabled ?? false);
  const [openClawMemoryFlushEnabled, setOpenClawMemoryFlushEnabled] = useState<boolean>(coworkConfig.openClawMemoryFlushEnabled ?? false);
  const [embeddingEnabled, setEmbeddingEnabled] = useState<boolean>(coworkConfig.embeddingEnabled ?? false);
  const [embeddingProvider, setEmbeddingProvider] = useState<string>(coworkConfig.embeddingProvider ?? 'openai');
  const [embeddingModel, setEmbeddingModel] = useState<string>(coworkConfig.embeddingModel ?? '');
  const [embeddingVectorWeight, setEmbeddingVectorWeight] = useState<number>(coworkConfig.embeddingVectorWeight ?? 0.7);
  const [embeddingRemoteBaseUrl, setEmbeddingRemoteBaseUrl] = useState<string>(coworkConfig.embeddingRemoteBaseUrl ?? '');
  const [embeddingRemoteApiKey, setEmbeddingRemoteApiKey] = useState<string>(coworkConfig.embeddingRemoteApiKey ?? '');
  const [openClawEngineStatus, setOpenClawEngineStatus] = useState<OpenClawEngineStatus | null>(null);
  const [showOpenClawRepairConfirm, setShowOpenClawRepairConfirm] = useState<boolean>(false);
  const [isRepairingOpenClaw, setIsRepairingOpenClaw] = useState<boolean>(false);
  const [openClawRepairResult, setOpenClawRepairResult] = useState<OpenClawGatewayRepairResult | null>(null);
  const [openClawGatewayCopied, setOpenClawGatewayCopied] = useState<boolean>(false);

  useEffect(() => {
    setCoworkAgentEngine(coworkConfig.agentEngine || 'dsh');
    setCoworkMemoryEnabled(coworkConfig.memoryEnabled ?? true);
    setCoworkMemoryLlmJudgeEnabled(coworkConfig.memoryLlmJudgeEnabled ?? false);
    setOpenClawHeartbeatEnabled(coworkConfig.openClawHeartbeatEnabled ?? false);
    setOpenClawSkillReviewEnabled(coworkConfig.openClawSkillReviewEnabled ?? false);
    setOpenClawMemoryFlushEnabled(coworkConfig.openClawMemoryFlushEnabled ?? false);
    setEmbeddingEnabled(coworkConfig.embeddingEnabled ?? false);
    setEmbeddingProvider(coworkConfig.embeddingProvider ?? 'openai');
    setEmbeddingModel(coworkConfig.embeddingModel ?? '');
    setEmbeddingVectorWeight(coworkConfig.embeddingVectorWeight ?? 0.7);
    setEmbeddingRemoteBaseUrl(coworkConfig.embeddingRemoteBaseUrl ?? '');
    setEmbeddingRemoteApiKey(coworkConfig.embeddingRemoteApiKey ?? '');
  }, [
    coworkConfig.agentEngine,
    coworkConfig.memoryEnabled,
    coworkConfig.memoryLlmJudgeEnabled,
    coworkConfig.openClawHeartbeatEnabled,
    coworkConfig.openClawSkillReviewEnabled,
    coworkConfig.openClawMemoryFlushEnabled,
    coworkConfig.embeddingEnabled,
    coworkConfig.embeddingProvider,
    coworkConfig.embeddingModel,
    coworkConfig.embeddingVectorWeight,
    coworkConfig.embeddingRemoteBaseUrl,
    coworkConfig.embeddingRemoteApiKey,
  ]);

  const refreshTempStorageUsage = useCallback(async () => {
    try {
      const result = await window.electron?.cowork?.getTempStorageUsage();
      if (result?.success) {
        setTempStorageUsageBytes(result.bytes ?? 0);
        setTempStorageCleanableBytes(result.cleanableBytes ?? 0);
      }
    } catch (err) {
      console.debug('Failed to measure cowork temp storage:', err);
    }
  }, []);

  useEffect(() => {
    if (activeTab !== SettingsTabId.DataPrivacy) return;
    void refreshTempStorageUsage();
  }, [activeTab, refreshTempStorageUsage]);

  // Opens the guardian-style confirmation dialog: scan first, show exactly
  // what would be removed per directory, and only delete what the user
  // confirms.
  const handleOpenTempCleanConfirm = useCallback(async () => {
    if (isLoadingTempCleanPreview || isCleaningTempStorage) return;
    setIsLoadingTempCleanPreview(true);
    setTempStorageCleanResult(null);
    try {
      const result = await window.electron?.cowork?.getTempStorageUsage();
      if (!result?.success) {
        setTempStorageCleanResult(i18nService.t('coworkTempCleanFailed'));
        return;
      }
      const dirs = result.dirs ?? [];
      setTempStorageUsageBytes(result.bytes ?? 0);
      setTempStorageCleanableBytes(result.cleanableBytes ?? 0);
      setTempCleanPreviewDirs(dirs);
      const selection: Record<string, boolean> = {};
      for (const dir of dirs) {
        selection[dir.cwd] = !dir.isActive && dir.cleanableFiles > 0;
      }
      setTempCleanSelection(selection);
      setShowTempCleanConfirm(true);
    } catch (err) {
      console.error('Failed to preview cowork temp storage:', err);
      setTempStorageCleanResult(i18nService.t('coworkTempCleanFailed'));
    } finally {
      setIsLoadingTempCleanPreview(false);
    }
  }, [isCleaningTempStorage, isLoadingTempCleanPreview]);

  const tempCleanSelectedDirs = useMemo(
    () => tempCleanPreviewDirs.filter(dir => tempCleanSelection[dir.cwd] && !dir.isActive && dir.cleanableFiles > 0),
    [tempCleanPreviewDirs, tempCleanSelection],
  );
  const tempCleanSelectedBytes = useMemo(
    () => tempCleanSelectedDirs.reduce((sum, dir) => sum + dir.cleanableBytes, 0),
    [tempCleanSelectedDirs],
  );

  const handleConfirmTempClean = useCallback(async () => {
    if (isCleaningTempStorage || tempCleanSelectedDirs.length === 0) return;
    setIsCleaningTempStorage(true);
    setTempStorageCleanResult(null);
    try {
      const result = await window.electron?.cowork?.cleanTempStorage({
        cwds: tempCleanSelectedDirs.map(dir => dir.cwd),
      });
      if (result?.success) {
        setTempStorageCleanResult(
          i18nService.t('coworkTempCleanedResult')
            .replace('{count}', String(result.deletedFiles ?? 0))
            .replace('{size}', formatBackupSize(result.freedBytes ?? 0) || '0 B'),
        );
        setShowTempCleanConfirm(false);
        void refreshTempStorageUsage();
      } else {
        setTempStorageCleanResult(i18nService.t('coworkTempCleanFailed'));
      }
    } catch (err) {
      console.error('Failed to clean cowork temp storage:', err);
      setTempStorageCleanResult(i18nService.t('coworkTempCleanFailed'));
    } finally {
      setIsCleaningTempStorage(false);
    }
  }, [isCleaningTempStorage, refreshTempStorageUsage, tempCleanSelectedDirs]);

  useEffect(() => () => {
    if (emailCopiedTimerRef.current != null) {
      window.clearTimeout(emailCopiedTimerRef.current);
    }
    if (openClawGatewayCopiedTimerRef.current != null) {
      window.clearTimeout(openClawGatewayCopiedTimerRef.current);
    }
    if (updateCheckTimerRef.current != null) {
      window.clearTimeout(updateCheckTimerRef.current);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void coworkService.getOpenClawEngineStatus().then((status) => {
      if (!active || !status) return;
      setOpenClawEngineStatus(status);
    });
    const unsubscribe = coworkService.onOpenClawEngineStatus((status) => {
      if (!active) return;
      setOpenClawEngineStatus(status);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    try {
      const config = configService.getConfig();

      // Set general settings
      const resolvedUiFontSize = normalizeFontPreference(
        config.uiFontSize,
        FontPreferences.UiFontSizeDefault,
        FontPreferences.UiFontSizeMin,
        FontPreferences.UiFontSizeMax,
      );
      const resolvedCodeFontSize = normalizeFontPreference(
        config.codeFontSize,
        FontPreferences.CodeFontSizeDefault,
        FontPreferences.CodeFontSizeMin,
        FontPreferences.CodeFontSizeMax,
      );
      const defaultThemeId = themeService.getDefaultThemeId();
      setTheme(config.theme);
      setThemeId(defaultThemeId);
      setUiFontSize(resolvedUiFontSize);
      setCodeFontSize(resolvedCodeFontSize);
      setLanguage(config.language);
      setArtifactAutoPreviewEnabled(
        resolveArtifactAutoPreviewEnabled(config.artifactAutoPreviewEnabled),
      );
      setUseSystemProxy(config.useSystemProxy ?? false);
      setUsageAnalyticsEnabled(config.usageAnalyticsEnabled !== false);
      {
        const notificationSettings = normalizeNotificationSettings(config.notificationSettings);
        setTaskCompletionNotificationMode(notificationSettings.taskCompletionNotificationMode);
        setPermissionNotificationsEnabled(notificationSettings.permissionNotificationsEnabled);
        setQuestionNotificationsEnabled(notificationSettings.questionNotificationsEnabled);
      }
      setBrowserWebAccess(normalizeBrowserWebAccessConfig(config.browserWebAccess));
      const savedTestMode = config.app?.testMode ?? false;
      setTestMode(savedTestMode);
      if (savedTestMode) setTestModeUnlocked(true);

      // Load auto-launch setting
      window.electron.autoLaunch.get().then(({ enabled }) => {
        console.log(`[Renderer][Settings] loaded auto-launch setting: enabled=${enabled}`);
        setAutoLaunchState(enabled);
      }).catch(err => {
        console.error('Failed to load auto-launch setting:', err);
      });

      // Load quit-confirmation setting
      window.electron.quitConfirmation.get().then(({ enabled }) => {
        setQuitConfirmationState(enabled);
      }).catch(err => {
        console.error('Failed to load quit-confirmation setting:', err);
      });

      // Set up providers based on saved config
      if (config.api && !config.providers) {
        // For backward compatibility with older config
        // Initialize active provider based on baseUrl
        const normalizedApiBaseUrl = config.api.baseUrl.toLowerCase();
        const legacyProviderKey: ProviderType | null = normalizedApiBaseUrl.includes('openai')
          ? 'openai'
          : normalizedApiBaseUrl.includes('deepseek')
            ? 'deepseek'
            : (normalizedApiBaseUrl.includes('moonshot.ai') || normalizedApiBaseUrl.includes('moonshot.cn'))
              ? 'moonshot'
              : normalizedApiBaseUrl.includes('bigmodel.cn')
                ? 'zhipu'
                : normalizedApiBaseUrl.includes('minimax')
                  ? 'minimax'
                  : isUrlOnDomain(normalizedApiBaseUrl, 'openapi.youdao.com')
                    ? 'youdaozhiyun'
                    : normalizedApiBaseUrl.includes('dashscope')
                      ? 'qwen'
                      : normalizedApiBaseUrl.includes('stepfun')
                        ? 'stepfun'
                        : normalizedApiBaseUrl.includes('openrouter.ai')
                          ? 'openrouter'
                          : normalizedApiBaseUrl.includes('googleapis')
                            ? 'gemini'
                            : normalizedApiBaseUrl.includes('anthropic')
                              ? 'anthropic'
                              : (normalizedApiBaseUrl.includes('ollama') || normalizedApiBaseUrl.includes('11434'))
                                ? 'ollama'
                                : (normalizedApiBaseUrl.includes('lm-studio') || normalizedApiBaseUrl.includes(':1234'))
                                  ? 'lm-studio'
                                  : null;
        if (legacyProviderKey) {
          setActiveProvider(legacyProviderKey);
          const legacyHydrated: ProvidersConfig = {
            ...getDefaultProviders(),
            [legacyProviderKey]: {
              ...getDefaultProviders()[legacyProviderKey],
              enabled: true,
              apiKey: config.api.key,
              baseUrl: config.api.baseUrl,
            },
          };
          setProviders(legacyHydrated);
          setSavedProviders(legacyHydrated);
          savedProvidersRef.current = legacyHydrated;
        }
      }

      // Load provider-specific configurations if available
      // 合并已保存的配置和默认配置，确保新添加的 provider 能被显示
      if (config.providers) {
        const merged = {
          ...getDefaultProviders(),  // 保留默认的 providers（包括新添加的 anthropic）
          ...config.providers,  // 覆盖已保存的配置
        };

        // After merging, find the first enabled provider to set as activeProvider
        // This ensures we don't use stale activeProvider from old config.api.baseUrl
        const firstEnabledProvider = providerKeys.find(providerKey => merged[providerKey]?.enabled);
        if (firstEnabledProvider) {
          setActiveProvider(firstEnabledProvider);
        }

        const hydratedProviders = Object.fromEntries(
          Object.entries(merged).map(([providerKey, providerConfig]) => {
            const models = providerConfig.models?.map((model, idx) => {
              let id = model.id;
              // Fix corrupted model IDs from previous OAuth mutation bug
              if (providerKey === 'qwen' && (id === 'vision-model' || id === 'coder-model')) {
                const defaultModel = defaultConfig.providers?.qwen?.models?.[idx];
                id = defaultModel?.id || 'qwen3.5-plus';
              }
              return {
                ...model,
                id,
                supportsImage: ProviderRegistry.resolveModelSupportsImage(
                  providerKey,
                  id,
                  model.supportsImage,
                  model.capabilityOverrides?.image,
                ),
              };
            });
            return [
              providerKey,
              {
                ...providerConfig,
                apiFormat: getEffectiveApiFormat(providerKey, (providerConfig as ProviderConfig).apiFormat),
                ...(providerKey === ProviderName.Copilot && providerConfig.apiKey?.trim()
                  ? { authType: ProviderAuthType.OAuth, apiKey: '' }
                  : {}),
                models,
              },
            ];
          }),
        ) as ProvidersConfig;
        setProviders(hydratedProviders);
        setSavedProviders(hydratedProviders);
        savedProvidersRef.current = hydratedProviders;
      }

      // 加载快捷键设置
      if (config.shortcuts) {
        setShortcuts(prev => ({
          ...prev,
          ...config.shortcuts,
        }));
      }
    } catch {
      setError('Failed to load settings');
    }
  }, []);

  // Flush any debounced font-size write if the settings dialog closes before the timer fires.
  useEffect(() => () => {
    if (connectionSavedTimerRef.current !== null) {
      window.clearTimeout(connectionSavedTimerRef.current);
      connectionSavedTimerRef.current = null;
    }
    if (fontSizeSaveTimerRef.current !== null) {
      window.clearTimeout(fontSizeSaveTimerRef.current);
      fontSizeSaveTimerRef.current = null;
    }
    const pendingFonts = pendingFontSizesRef.current;
    if (pendingFonts) {
      pendingFontSizesRef.current = null;
      void configService.updateConfig({
        uiFontSize: pendingFonts.uiFontSize,
        codeFontSize: pendingFonts.codeFontSize,
      }).catch((err) => {
        console.error('[Settings] failed to flush font preferences on unmount:', err);
      });
    }
  }, []);

  // 监听标签页切换，确保内容区域滚动到顶部
  useEffect(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  useEffect(() => {
    setNoticeMessage(buildNoticeMessage());
  }, [buildNoticeMessage]);

  // Subscribe to language changes
  useEffect(() => {
    const unsubscribe = i18nService.subscribe(() => {
      setLanguage(i18nService.getLanguage());
      // Re-translate notice message on language change
      if (noticeI18nKey) {
        const base = i18nService.t(noticeI18nKey);
        setNoticeMessage(noticeExtra ? `${base} (${noticeExtra})` : base);
      }
    });
    return unsubscribe;
  }, [noticeI18nKey, noticeExtra]);

  // Compute visible providers based on language, including active custom_N entries
  const visibleProviders = useMemo(() => {
    const visibleKeys = getVisibleProviders(language);
    const filtered: Partial<ProvidersConfig> = {};
    for (const key of visibleKeys) {
      if (providers[key as keyof ProvidersConfig]) {
        filtered[key as keyof ProvidersConfig] = providers[key as keyof ProvidersConfig];
      }
    }
    // Append custom_N providers that exist in state, sorted by numeric suffix
    for (const key of CUSTOM_PROVIDER_KEYS) {
      if (providers[key]) {
        filtered[key] = providers[key];
      }
    }
    return filtered as ProvidersConfig;
  }, [language, providers]);

  // Ensure activeProvider is always in visibleProviders when language changes
  useEffect(() => {
    const visibleKeys = Object.keys(visibleProviders) as ProviderType[];
    if (visibleKeys.length > 0 && !visibleKeys.includes(activeProvider)) {
      // If current activeProvider is not visible, switch to first visible provider
      const firstEnabledVisible = visibleKeys.find(key => visibleProviders[key]?.enabled);
      setActiveProvider(firstEnabledVisible ?? visibleKeys[0]);
    }
  }, [visibleProviders, activeProvider]);

  const registerDirtyGuard = useCallback<RegisterSettingsDirtyGuard>((entry) => {
    dirtyGuardRef.current = entry;
  }, []);

  const requestGuardedAction = useCallback((action: () => void) => {
    if (resolveDirtyGuardAction(dirtyGuardRef.current) === SettingsDirtyGuardAction.Prompt) {
      setPendingGuardError(null);
      setPendingGuardedAction(() => action);
      return;
    }
    action();
  }, []);

  const handleCancelPendingGuard = useCallback(() => {
    if (isSavingPendingGuard) return;
    setPendingGuardedAction(null);
    setPendingGuardError(null);
  }, [isSavingPendingGuard]);

  const handleDiscardPendingGuard = useCallback(() => {
    if (isSavingPendingGuard) return;
    const action = pendingGuardedAction;
    dirtyGuardRef.current?.discard();
    dirtyGuardRef.current = null;
    setPendingGuardedAction(null);
    setPendingGuardError(null);
    action?.();
  }, [isSavingPendingGuard, pendingGuardedAction]);

  const handleSavePendingGuard = useCallback(async () => {
    if (isSavingPendingGuard || !pendingGuardedAction) return;
    const guard = dirtyGuardRef.current;
    if (!guard?.save) {
      const action = pendingGuardedAction;
      setPendingGuardedAction(null);
      action();
      return;
    }
    setIsSavingPendingGuard(true);
    setPendingGuardError(null);
    try {
      const saved = await guard.save();
      if (!mountedRef.current) return;
      if (!saved) {
        setPendingGuardError(i18nService.t('failedToSaveSettings'));
        return;
      }
      const action = pendingGuardedAction;
      dirtyGuardRef.current = null;
      setPendingGuardedAction(null);
      action();
    } catch (saveErr) {
      if (mountedRef.current) {
        setPendingGuardError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
      }
    } finally {
      if (mountedRef.current) {
        setIsSavingPendingGuard(false);
      }
    }
  }, [isSavingPendingGuard, pendingGuardedAction]);

  const isActiveProviderConnectionDirty = useMemo(() => (
    isProviderConnectionDirty(savedProviders[activeProvider], providers[activeProvider], activeProvider)
  ), [activeProvider, providers, savedProviders]);

  const resolvedConnectionFormStatus: SettingsFormStatus = connectionFormStatus === SettingsFormStatus.Saving
    ? SettingsFormStatus.Saving
    : connectionFormStatus === SettingsFormStatus.Error
      ? SettingsFormStatus.Error
      : isActiveProviderConnectionDirty
        ? SettingsFormStatus.Dirty
        : connectionFormStatus === SettingsFormStatus.Saved
          ? SettingsFormStatus.Saved
          : SettingsFormStatus.Idle;

  const handleSaveProviderConnection = useCallback(async (): Promise<boolean> => {
    const targetProvider = activeProvider;
    const currentProviderConfig = providersRef.current[targetProvider];
    if (!currentProviderConfig) return true;
    clearConnectionSavedTimer();
    setConnectionFormStatus(SettingsFormStatus.Saving);
    setConnectionSaveError(null);
    setError(null);
    try {
      const nextToSave: ProvidersConfig = {
        ...savedProvidersRef.current,
        [targetProvider]: { ...currentProviderConfig },
      };
      const normalized = await persistProvidersSnapshot(nextToSave, targetProvider);
      if (!mountedRef.current) return true;
      setProviders(prev => ({
        ...prev,
        [targetProvider]: normalized[targetProvider],
      }));
      setConnectionFormStatus(SettingsFormStatus.Saved);
      connectionSavedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setConnectionFormStatus(SettingsFormStatus.Idle);
        }
        connectionSavedTimerRef.current = null;
      }, SETTINGS_FORM_SAVED_RESET_MS);
      return true;
    } catch (saveErr) {
      console.error('[Settings] failed to save provider connection:', saveErr);
      if (mountedRef.current) {
        setConnectionFormStatus(SettingsFormStatus.Error);
        setConnectionSaveError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
      }
      return false;
    }
  }, [activeProvider, clearConnectionSavedTimer, persistProvidersSnapshot]);

  const handleDiscardProviderConnection = useCallback(() => {
    const targetProvider = activeProvider;
    clearConnectionSavedTimer();
    setConnectionSaveError(null);
    setConnectionFormStatus(SettingsFormStatus.Idle);
    const wasUnsavedCustom = !savedProvidersRef.current[targetProvider];
    const reverted = discardProviderConnectionDraft(
      savedProvidersRef.current,
      providersRef.current,
      targetProvider,
    );
    setProviders(reverted);
    if (wasUnsavedCustom) {
      const remainingKeys = Object.keys(reverted) as ProviderType[];
      const firstEnabled = remainingKeys.find(k => reverted[k]?.enabled);
      setActiveProvider(firstEnabled ?? remainingKeys[0] ?? providerKeys[0]);
    }
  }, [activeProvider, clearConnectionSavedTimer]);

  useEffect(() => {
    if (activeTab !== SettingsTabId.Model) return;
    if (isActiveProviderConnectionDirty) {
      registerDirtyGuard({
        isDirty: true,
        canSave: true,
        save: handleSaveProviderConnection,
        discard: handleDiscardProviderConnection,
      });
    } else {
      registerDirtyGuard(null);
    }
    return () => {
      registerDirtyGuard(null);
    };
  }, [
    activeTab,
    handleDiscardProviderConnection,
    handleSaveProviderConnection,
    isActiveProviderConnectionDirty,
    registerDirtyGuard,
  ]);

  // Handle adding a new custom provider
  const handleAddCustomProvider = () => {
    requestGuardedAction(() => {
      // Find the first unused custom slot
      const usedKeys = new Set(Object.keys(providersRef.current));
      const newKey = CUSTOM_PROVIDER_KEYS.find(k => !usedKeys.has(k));
      if (!newKey) return; // All custom provider slots used
      clearConnectionSavedTimer();
      setConnectionSaveError(null);
      setConnectionFormStatus(SettingsFormStatus.Dirty);
      setProviders(prev => ({
        ...prev,
        [newKey]: {
          enabled: false,
          apiKey: '',
          baseUrl: '',
          apiFormat: 'openai' as const,
          models: [],
          displayName: undefined,
        },
      }));
      setActiveProvider(newKey);
      setShowApiKey(false);
      setIsAddingModel(false);
      setIsEditingModel(false);
      setEditingModelId(null);
      setNewModelName('');
      setNewModelId('');
      setNewModelSupportsImage(false);
      setNewModelSupportsThinking(false);
      setNewModelContextWindow('');
      setNewModelMaxTokens('');
      setNewModelCustomParams('');
      setModelFormError(null);
    });
  };

  // Handle deleting a custom provider
  const handleDeleteCustomProvider = (key: ProviderType) => {
    setPendingDeleteProvider(key);
  };

  const confirmDeleteCustomProvider = async () => {
    const key = pendingDeleteProvider;
    if (!key) return;
    setPendingDeleteProvider(null);
    const wasPersisted = Boolean(savedProvidersRef.current[key]);
    setProviders(prev => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    // If the deleted provider was active, switch to first visible BEFORE the
    // await below. Otherwise the intermediate render triggered while awaiting
    // would still have activeProvider pointing at the just-deleted key, and the
    // model settings render accesses providers[activeProvider].* without guards,
    // crashing the whole view (white screen).
    let fallbackProvider = activeProvider;
    if (activeProvider === key) {
      const visibleKeys = Object.keys(visibleProviders).filter(k => k !== key) as ProviderType[];
      const firstEnabled = visibleKeys.find(k => visibleProviders[k]?.enabled);
      fallbackProvider = firstEnabled ?? visibleKeys[0] ?? providerKeys[0];
      setActiveProvider(fallbackProvider);
      setConnectionFormStatus(SettingsFormStatus.Idle);
      setConnectionSaveError(null);
    }
    if (!wasPersisted) return;
    const updatedSavedProviders = { ...savedProvidersRef.current };
    delete updatedSavedProviders[key];
    try {
      await persistProvidersSnapshot(updatedSavedProviders as ProvidersConfig, fallbackProvider);
    } catch (deleteError) {
      console.warn('[Settings] failed to persist custom provider deletion:', deleteError);
      setError(deleteError instanceof Error ? deleteError.message : i18nService.t('failedToSaveSettings'));
    }
  };

  // Handle provider change
  const handleProviderChange = (provider: ProviderType) => {
    if (provider === activeProvider) return;
    requestGuardedAction(() => {
      clearConnectionSavedTimer();
      setConnectionFormStatus(SettingsFormStatus.Idle);
      setConnectionSaveError(null);
      setIsAddingModel(false);
      setIsEditingModel(false);
      setEditingModelId(null);
      setNewModelName('');
      setNewModelId('');
      setNewModelSupportsImage(false);
      setModelFormError(null);
      setActiveProvider(provider);
      // 切换 provider 时清除测试结果
      setIsTestResultModalOpen(false);
      setTestResult(null);
    });
  };

  // Handle provider configuration change
  const handleProviderConfigChange = (provider: ProviderType, field: string, value: string) => {
    clearConnectionSavedTimer();
    setTestResult(null);
    setIsTestResultModalOpen(false);
    setConnectionSaveError(null);
    setConnectionFormStatus((prev) => (
      prev === SettingsFormStatus.Error || prev === SettingsFormStatus.Saved
        ? SettingsFormStatus.Idle
        : prev
    ));
    setProviders(prev => {
      if (field === 'apiFormat') {
        const nextApiFormat = getEffectiveApiFormat(provider, value);
        const nextProviderConfig: ProviderConfig = {
          ...prev[provider],
          apiFormat: nextApiFormat,
        };

        // Only auto-switch URL when current value is still a known default URL.
        if (shouldAutoSwitchProviderBaseUrl(provider, prev[provider].baseUrl)) {
          const defaultBaseUrl = getProviderDefaultBaseUrl(provider, nextApiFormat);
          if (defaultBaseUrl) {
            nextProviderConfig.baseUrl = defaultBaseUrl;
          }
        }

        return {
          ...prev,
          [provider]: nextProviderConfig,
        };
      }

      // Handle codingPlanEnabled toggle for all supported providers
      if (field === 'codingPlanEnabled') {
        const def = ProviderRegistry.get(provider);
        if (def?.codingPlanSupported) {
          const enabled = value === 'true';
          const nextModels = enabled && def.codingPlanModels
            ? def.codingPlanModels.map(m => ({ ...m }))
            : def.defaultModels.map(m => ({ ...m }));
          return {
            ...prev,
            [provider]: {
              ...prev[provider],
              codingPlanEnabled: enabled,
              models: nextModels,
            },
          };
        }
      }

      return {
        ...prev,
        [provider]: {
          ...prev[provider],
          [field]: value,
        },
      };
    });
  };

  const handleMiniMaxDeviceLogin = async (region: MiniMaxRegion) => {
    minimaxOAuthCancelRef.current = false;
    setMinimaxOAuthPhase({ kind: 'requesting_code' });

    const codeEndpoint = region === 'cn' ? MINIMAX_CODE_ENDPOINT_CN : MINIMAX_CODE_ENDPOINT_GLOBAL;
    const tokenEndpoint = region === 'cn' ? MINIMAX_TOKEN_ENDPOINT_CN : MINIMAX_TOKEN_ENDPOINT_GLOBAL;
    const defaultBaseUrl = region === 'cn' ? MINIMAX_BASE_URL_CN : MINIMAX_BASE_URL_GLOBAL;

    try {
      const { verifier, challenge, state } = await generateMiniMaxPkce();

      const codeBody = [
        'response_type=code',
        `client_id=${encodeURIComponent(MINIMAX_OAUTH_CLIENT_ID)}`,
        `scope=${encodeURIComponent(MINIMAX_OAUTH_SCOPE)}`,
        `code_challenge=${encodeURIComponent(challenge)}`,
        'code_challenge_method=S256',
        `state=${encodeURIComponent(state)}`,
      ].join('&');

      const codeRes = await window.electron.api.fetch({
        url: codeEndpoint,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
        },
        body: codeBody,
      });

      if (!codeRes.ok) {
        throw new Error(`MiniMax OAuth authorization failed: ${codeRes.status}`);
      }

      const codePayload = (codeRes.data ?? {}) as {
        user_code?: string;
        verification_uri?: string;
        expired_in?: number;
        interval?: number;
        state?: string;
        error?: string;
      };

      if (!codePayload.user_code || !codePayload.verification_uri) {
        throw new Error(codePayload.error ?? 'MiniMax OAuth returned incomplete authorization payload');
      }

      if (codePayload.state !== state) {
        throw new Error('MiniMax OAuth state mismatch: possible CSRF attack or session corruption');
      }

      try {
        await window.electron.shell.openExternal(codePayload.verification_uri);
      } catch { /* ignore: user can open manually */ }

      setMinimaxOAuthPhase({
        kind: 'pending',
        userCode: codePayload.user_code,
        verificationUri: codePayload.verification_uri,
      });

      let pollIntervalMs = codePayload.interval ?? 2000;
      const expireTimeMs = codePayload.expired_in ?? (Date.now() + 5 * 60 * 1000);

      while (Date.now() < expireTimeMs) {
        if (minimaxOAuthCancelRef.current) {
          setMinimaxOAuthPhase({ kind: 'idle' });
          return;
        }

        await new Promise(r => setTimeout(r, pollIntervalMs));

        if (minimaxOAuthCancelRef.current) {
          setMinimaxOAuthPhase({ kind: 'idle' });
          return;
        }

        const tokenBody = [
          `grant_type=${encodeURIComponent(MINIMAX_OAUTH_GRANT_TYPE)}`,
          `client_id=${encodeURIComponent(MINIMAX_OAUTH_CLIENT_ID)}`,
          `user_code=${encodeURIComponent(codePayload.user_code)}`,
          `code_verifier=${encodeURIComponent(verifier)}`,
        ].join('&');

        const tokenRes = await window.electron.api.fetch({
          url: tokenEndpoint,
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Accept': 'application/json',
          },
          body: tokenBody,
        });

        const tokenPayload = (tokenRes.data ?? {}) as {
          status?: string;
          access_token?: string;
          refresh_token?: string;
          expired_in?: number;
          resource_url?: string;
          notification_message?: string;
          base_resp?: { status_code?: number; status_msg?: string };
        };

        if (tokenPayload.status === 'error') {
          throw new Error(tokenPayload.base_resp?.status_msg ?? 'MiniMax OAuth error');
        }

        if (tokenPayload.status === 'success') {
          if (!tokenPayload.access_token || !tokenPayload.refresh_token) {
            throw new Error('MiniMax OAuth returned incomplete token payload');
          }

          let baseUrl = (tokenPayload.resource_url ?? '').trim();
          if (baseUrl && !baseUrl.startsWith('http')) {
            baseUrl = `https://${baseUrl}`;
          }
          if (!baseUrl) {
            baseUrl = defaultBaseUrl;
          }

          const nextMinimax: ProviderConfig = {
            ...providersRef.current.minimax,
            enabled: true,
            oauthAccessToken: tokenPayload.access_token!,
            oauthBaseUrl: baseUrl,
            apiFormat: 'anthropic',
            authType: 'oauth',
            oauthRefreshToken: tokenPayload.refresh_token,
            oauthTokenExpiresAt: tokenPayload.expired_in,
            models: [...(defaultConfig.providers?.minimax.models ?? [])],
          };
          const nextProviders: ProvidersConfig = {
            ...providersRef.current,
            minimax: nextMinimax,
          };
          const nextSavedProviders: ProvidersConfig = {
            ...savedProvidersRef.current,
            minimax: nextMinimax,
          };
          setProviders(nextProviders);
          persistProviderAuthConfigInBackground(nextSavedProviders, 'minimax');

          setMinimaxOAuthPhase({ kind: 'success' });
          setTimeout(() => setMinimaxOAuthPhase({ kind: 'idle' }), 1500);
          return;
        }

        // Still pending — back off gradually
        pollIntervalMs = Math.min(pollIntervalMs * 1.5, 10000);
      }

      throw new Error('MiniMax OAuth timed out waiting for authorization');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setMinimaxOAuthPhase({ kind: 'error', message });
    }
  };

  const handleCancelMiniMaxLogin = () => {
    minimaxOAuthCancelRef.current = true;
    setMinimaxOAuthPhase({ kind: 'idle' });
  };

  const handleMiniMaxOAuthLogout = () => {
    const nextMinimax: ProviderConfig = {
      ...providersRef.current.minimax,
      enabled: false,
      oauthAccessToken: undefined,
      oauthBaseUrl: undefined,
      oauthRefreshToken: undefined,
      oauthTokenExpiresAt: undefined,
    };
    const nextProviders: ProvidersConfig = {
      ...providersRef.current,
      minimax: nextMinimax,
    };
    const nextSavedProviders: ProvidersConfig = {
      ...savedProvidersRef.current,
      minimax: nextMinimax,
    };
    setProviders(nextProviders);
    persistProviderAuthConfigInBackground(nextSavedProviders, 'minimax');
    setMinimaxOAuthPhase({ kind: 'idle' });
  };

  // Sync the persisted ChatGPT login state into local UI state on mount and
  // whenever the OpenAI provider tab becomes active. Also reconciles stale
  // providers config (e.g. auth.json deleted externally).
  useEffect(() => {
    let cancelled = false;
    if (activeProvider !== 'openai') return;
    void window.electron.openaiCodexOAuth.status().then((status) => {
      if (cancelled) return;
      if (status.loggedIn) {
        setOpenaiOAuthStatus({ loggedIn: true, email: status.email ?? undefined });
      } else {
        setOpenaiOAuthStatus({ loggedIn: false });
        setProviders(prev => {
          if (prev.openai.authType !== 'oauth') return prev;
          return { ...prev, openai: { ...prev.openai, authType: 'apikey' } };
        });
        setSavedProviders(prev => {
          if (prev.openai.authType !== 'oauth') return prev;
          const next = { ...prev, openai: { ...prev.openai, authType: 'apikey' as const } };
          savedProvidersRef.current = next;
          return next;
        });
      }
    }).catch(() => {
      if (!cancelled) setOpenaiOAuthStatus({ loggedIn: false });
    });
    return () => { cancelled = true; };
  }, [activeProvider]);

  const persistProviderAuthConfigInBackground = useCallback((
    nextProviders: ProvidersConfig,
    primaryHint: ProviderType = activeProvider,
  ) => {
    void persistProvidersSnapshot(nextProviders, primaryHint).catch((saveError) => {
      console.error('[Settings] failed to save provider auth state:', saveError);
      setError(i18nService.t('failedToSaveSettings'));
    });
  }, [activeProvider, persistProvidersSnapshot]);

  const handleOpenAIOAuthLogin = async () => {
    setOpenaiOAuthPhase({ kind: 'pending' });
    try {
      const result = await window.electron.openaiCodexOAuth.start();
      if (!result.success) {
        setOpenaiOAuthPhase({ kind: 'error', message: result.error });
        return;
      }
      const nextOpenAI: ProviderConfig = {
        ...providersRef.current.openai,
        enabled: true,
        authType: 'oauth',
      };
      const nextProviders: ProvidersConfig = {
        ...providersRef.current,
        openai: nextOpenAI,
      };
      const nextSavedProviders: ProvidersConfig = {
        ...savedProvidersRef.current,
        openai: nextOpenAI,
      };
      setProviders(nextProviders);
      setOpenaiOAuthStatus({ loggedIn: true, email: result.email ?? undefined });
      setOpenaiOAuthPhase({ kind: 'success', email: result.email ?? undefined });
      persistProviderAuthConfigInBackground(nextSavedProviders, 'openai');
      setTimeout(() => setOpenaiOAuthPhase({ kind: 'idle' }), 1500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setOpenaiOAuthPhase({ kind: 'error', message });
    }
  };

  const handleCancelOpenAIOAuthLogin = async () => {
    try {
      await window.electron.openaiCodexOAuth.cancel();
    } catch {
      /* ignore — we still want to reset the UI */
    }
    setOpenaiOAuthPhase({ kind: 'idle' });
  };

  const handleOpenAIOAuthLogout = async () => {
    const nextOpenAIProvider: ProviderConfig = {
      ...providersRef.current.openai,
      enabled: providersRef.current.openai.apiKey.trim().length > 0,
      authType: 'apikey',
    };
    const nextProviders: ProvidersConfig = {
      ...providersRef.current,
      openai: nextOpenAIProvider,
    };
    const nextSavedProviders: ProvidersConfig = {
      ...savedProvidersRef.current,
      openai: nextOpenAIProvider,
    };
    setProviders(nextProviders);
    setOpenaiOAuthStatus({ loggedIn: false });
    setOpenaiOAuthPhase({ kind: 'idle' });
    persistProviderAuthConfigInBackground(nextSavedProviders, 'openai');
    try {
      await window.electron.openaiCodexOAuth.logout();
    } catch {
      /* ignore — file may already be gone */
    }
  };

  // Sync the persisted xAI login state (OpenClaw auth-profiles store) into
  // local UI state whenever the xAI provider tab becomes active. Also
  // reconciles stale providers config (e.g. credential removed externally).
  useEffect(() => {
    let cancelled = false;
    if (activeProvider !== 'xai') return;
    void window.electron.xaiOAuth.status().then((status) => {
      if (cancelled) return;
      if (status.loggedIn) {
        setXaiOAuthStatus({ loggedIn: true, email: status.email });
      } else {
        setXaiOAuthStatus({ loggedIn: false });
        setProviders(prev => {
          if (prev.xai.authType !== 'oauth') return prev;
          return { ...prev, xai: { ...prev.xai, authType: 'apikey' } };
        });
        setSavedProviders(prev => {
          if (prev.xai.authType !== 'oauth') return prev;
          const next = { ...prev, xai: { ...prev.xai, authType: 'apikey' as const } };
          savedProvidersRef.current = next;
          return next;
        });
      }
    }).catch(() => {
      if (!cancelled) setXaiOAuthStatus({ loggedIn: false });
    });
    return () => { cancelled = true; };
  }, [activeProvider]);

  const handleXaiOAuthLogin = async () => {
    setXaiOAuthPhase({ kind: 'pending' });
    // The main process falls back to the device-code flow when the loopback
    // callback port is taken — surface the user code as soon as it arrives.
    const unsubscribeDeviceCode = window.electron.xaiOAuth.onDeviceCode((info) => {
      setXaiOAuthPhase({
        kind: 'device_code',
        userCode: info.userCode,
        verificationUri: info.verificationUriComplete ?? info.verificationUri,
      });
    });
    try {
      const result = await window.electron.xaiOAuth.start();
      if (!result.success) {
        if (/cancelled/i.test(result.error)) {
          setXaiOAuthPhase({ kind: 'idle' });
        } else {
          setXaiOAuthPhase({ kind: 'error', message: result.error });
        }
        return;
      }
      const nextXai: ProviderConfig = {
        ...providersRef.current.xai,
        enabled: true,
        authType: 'oauth',
      };
      const nextProviders: ProvidersConfig = {
        ...providersRef.current,
        xai: nextXai,
      };
      const nextSavedProviders: ProvidersConfig = {
        ...savedProvidersRef.current,
        xai: nextXai,
      };
      setProviders(nextProviders);
      setXaiOAuthStatus({ loggedIn: true, email: result.email ?? undefined });
      setXaiOAuthPhase({ kind: 'success', email: result.email ?? undefined });
      persistProviderAuthConfigInBackground(nextSavedProviders, 'xai');
      setTimeout(() => setXaiOAuthPhase({ kind: 'idle' }), 1500);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setXaiOAuthPhase({ kind: 'error', message });
    } finally {
      unsubscribeDeviceCode();
    }
  };

  const handleCancelXaiOAuthLogin = async () => {
    try {
      await window.electron.xaiOAuth.cancel();
    } catch {
      /* ignore — we still want to reset the UI */
    }
    setXaiOAuthPhase({ kind: 'idle' });
  };

  const handleXaiOAuthLogout = async () => {
    const nextXai: ProviderConfig = {
      ...providersRef.current.xai,
      enabled: providersRef.current.xai.apiKey.trim().length > 0,
      authType: 'apikey',
    };
    const nextProviders: ProvidersConfig = {
      ...providersRef.current,
      xai: nextXai,
    };
    const nextSavedProviders: ProvidersConfig = {
      ...savedProvidersRef.current,
      xai: nextXai,
    };
    setProviders(nextProviders);
    setXaiOAuthStatus({ loggedIn: false });
    setXaiOAuthPhase({ kind: 'idle' });
    persistProviderAuthConfigInBackground(nextSavedProviders, 'xai');
    try {
      await window.electron.xaiOAuth.logout();
    } catch {
      /* ignore — credential may already be gone */
    }
  };

  const isOpenClawAgentEngine = coworkAgentEngine === 'dsh';

  const openClawProgressPercent = useMemo(() => {
    if (typeof openClawEngineStatus?.progressPercent !== 'number' || !Number.isFinite(openClawEngineStatus.progressPercent)) {
      return null;
    }
    return Math.max(0, Math.min(100, Math.round(openClawEngineStatus.progressPercent)));
  }, [openClawEngineStatus]);

  const openClawStatusTone = useMemo(() => {
    const phase = openClawEngineStatus?.phase;

    if (phase === OpenClawEnginePhase.Error) {
      return {
        Icon: ExclamationTriangleIcon,
        iconClassName: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
        progressClassName: 'bg-red-500',
        spinIcon: false,
        inProgress: false,
        badgeLabelKey: 'openClawStatusBadgeError',
        badgeClassName: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
        badgeDotClassName: 'bg-red-500',
      };
    }

    if (phase === OpenClawEnginePhase.Running || phase === OpenClawEnginePhase.Ready) {
      return {
        Icon: CheckCircleIcon,
        iconClassName: 'bg-surface-raised text-foreground',
        progressClassName: 'bg-primary',
        spinIcon: false,
        inProgress: false,
        badgeLabelKey: phase === OpenClawEnginePhase.Running
          ? 'openClawStatusBadgeRunning'
          : 'openClawStatusBadgeReady',
        badgeClassName: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
        badgeDotClassName: 'bg-emerald-500',
      };
    }

    if (phase === OpenClawEnginePhase.Installing || phase === OpenClawEnginePhase.Starting) {
      return {
        Icon: ArrowPathIcon,
        iconClassName: 'bg-surface-raised text-foreground',
        progressClassName: 'bg-primary',
        spinIcon: true,
        inProgress: true,
        badgeLabelKey: phase === OpenClawEnginePhase.Installing
          ? 'openClawStatusBadgeInstalling'
          : 'openClawStatusBadgeStarting',
        badgeClassName: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
        badgeDotClassName: 'bg-amber-500',
      };
    }

    return {
      Icon: CpuChipIcon,
      iconClassName: 'bg-surface-raised text-secondary',
      progressClassName: 'bg-primary',
      spinIcon: false,
      inProgress: false,
      badgeLabelKey: 'openClawStatusBadgeNotInstalled',
      badgeClassName: 'bg-surface-raised text-secondary',
      badgeDotClassName: 'bg-secondary/60',
    };
  }, [openClawEngineStatus?.phase]);

  const OpenClawStatusIcon = openClawStatusTone.Icon;
  const openClawGatewayHttpUrl = openClawEngineStatus?.gatewayHttpUrl?.trim() || null;

  const handleCopyOpenClawGatewayUrl = useCallback(async () => {
    if (!openClawGatewayHttpUrl) return;
    const copied = await copyTextToClipboard(openClawGatewayHttpUrl);
    if (!copied) return;

    setOpenClawGatewayCopied(true);
    if (openClawGatewayCopiedTimerRef.current != null) {
      window.clearTimeout(openClawGatewayCopiedTimerRef.current);
    }
    openClawGatewayCopiedTimerRef.current = window.setTimeout(() => {
      setOpenClawGatewayCopied(false);
      openClawGatewayCopiedTimerRef.current = null;
    }, 1200);
  }, [openClawGatewayHttpUrl]);

  useEffect(() => {
    setOpenClawGatewayCopied(false);
  }, [openClawGatewayHttpUrl]);

  const resolveOpenClawStatusText = (status: OpenClawEngineStatus | null): string => {
    if (!status) {
      return i18nService.t('coworkOpenClawNotInstalledNotice');
    }
    switch (status.phase) {
      case OpenClawEnginePhase.NotInstalled:
        return i18nService.t('coworkOpenClawNotInstalledNotice');
      case OpenClawEnginePhase.Installing:
        return i18nService.t('coworkOpenClawInstalling');
      case OpenClawEnginePhase.Ready:
        return i18nService.t('coworkOpenClawReadyNotice');
      case OpenClawEnginePhase.Starting:
        return i18nService.t('coworkOpenClawStarting');
      case OpenClawEnginePhase.Error:
        return i18nService.t('coworkOpenClawError');
      case OpenClawEnginePhase.Running:
        return i18nService.t('coworkOpenClawRunning');
      default:
        return status.message?.trim() || i18nService.t('coworkOpenClawRunning');
    }
  };

  const resolveOpenClawStatusDescription = (status: OpenClawEngineStatus | null): string => {
    return status?.gatewayHttpUrl || i18nService.t('coworkOpenClawInstallHint');
  };

  const resolveOpenClawRepairMessage = (result: OpenClawGatewayRepairResult): string => {
    if (result.success) {
      const message = result.backupPath
        ? i18nService.t('openClawRepairSuccess')
        : i18nService.t('openClawRepairSuccessNoBackup');
      return [message, resolveOpenClawRepairHistoryWarning(result)].filter(Boolean).join('\n');
    }
    return resolveOpenClawRepairError(result, false);
  };

  const handleConfirmOpenClawRepair = useCallback(async () => {
    if (isRepairingOpenClaw) return;
    setShowOpenClawRepairConfirm(false);
    setOpenClawRepairResult(null);
    setError(null);
    setIsRepairingOpenClaw(true);
    try {
      const result = await coworkService.repairOpenClawGatewayState();
      setOpenClawRepairResult(result);
      reportAgentEngineMaintenanceAction(
        'repair_gateway_state',
        result.success ? 'success' : 'failed',
        result.success ? {} : { errorCode: result.errorCode ?? 'unknown' },
      );
    } catch (repairError) {
      setOpenClawRepairResult({
        success: false,
        error: repairError instanceof Error ? repairError.message : i18nService.t('openClawRepairFailed'),
      });
      reportAgentEngineMaintenanceAction('repair_gateway_state', 'failed', { errorCode: 'unknown' });
    } finally {
      setIsRepairingOpenClaw(false);
    }
  }, [isRepairingOpenClaw]);

  const handleRevealOpenClawRepairBackup = useCallback(async () => {
    const backupPath = openClawRepairResult?.backupPath;
    if (!backupPath) return;
    try {
      const result = await window.electron.shell.showItemInFolder(backupPath);
      if (!result?.success) {
        setError(result?.error || i18nService.t('showInFolderFailed'));
      }
    } catch (revealError) {
      setError(revealError instanceof Error ? revealError.message : i18nService.t('showInFolderFailed'));
    }
  }, [openClawRepairResult?.backupPath]);

  const dataMigration = useDataMigration({
    onError: setError,
    onNotice: setNoticeMessage,
    onReportAction: reportAgentEngineMaintenanceAction,
  });

  const handleToggleCoworkMemoryEnabled = useCallback(async (nextEnabled: boolean): Promise<boolean> => {
    const previousEnabled = coworkMemoryEnabled;
    setCoworkMemoryEnabled(nextEnabled);
    setError(null);
    try {
      const updated = await coworkService.updateConfig({ memoryEnabled: nextEnabled });
      if (!updated) {
        setCoworkMemoryEnabled(previousEnabled);
        setError(i18nService.t('coworkConfigSaveFailed'));
        return false;
      }
      if (usageAnalyticsEnabled && previousEnabled !== nextEnabled) {
        reportMemorySettingChanged({
          changedKeys: 'memory_enabled',
          embeddingEnabled,
          embeddingProvider,
          embeddingVectorWeight,
          hasEmbeddingApiKey: embeddingRemoteApiKey.trim().length > 0,
          hasEmbeddingBaseUrl: embeddingRemoteBaseUrl.trim().length > 0,
          hasEmbeddingModel: embeddingModel.trim().length > 0,
          memoryEnabled: nextEnabled,
          memoryLlmJudgeEnabled: coworkMemoryLlmJudgeEnabled,
        });
      }
      return true;
    } catch (toggleError) {
      setCoworkMemoryEnabled(previousEnabled);
      setError(
        toggleError instanceof Error && toggleError.message
          ? toggleError.message
          : i18nService.t('coworkConfigSaveFailed'),
      );
      return false;
    }
  }, [
    coworkMemoryEnabled,
    coworkMemoryLlmJudgeEnabled,
    embeddingEnabled,
    embeddingModel,
    embeddingProvider,
    embeddingRemoteApiKey,
    embeddingRemoteBaseUrl,
    embeddingVectorWeight,
    usageAnalyticsEnabled,
  ]);

  const handleToggleOpenClawBackgroundOption = useCallback(async (
    key: 'openClawHeartbeatEnabled' | 'openClawSkillReviewEnabled' | 'openClawMemoryFlushEnabled',
    previousEnabled: boolean,
    setter: React.Dispatch<React.SetStateAction<boolean>>,
  ): Promise<void> => {
    const nextEnabled = !previousEnabled;
    setter(nextEnabled);
    setError(null);
    try {
      const updated = await coworkService.updateConfig({ [key]: nextEnabled });
      if (!updated) {
        setter(previousEnabled);
        setError(i18nService.t('coworkConfigSaveFailed'));
        return;
      }
      if (usageAnalyticsEnabled) {
        reportAgentEngineSettingChanged(key, nextEnabled, previousEnabled);
      }
    } catch (toggleError) {
      setter(previousEnabled);
      setError(
        toggleError instanceof Error && toggleError.message
          ? toggleError.message
          : i18nService.t('coworkConfigSaveFailed'),
      );
    }
  }, [usageAnalyticsEnabled]);

  // Toggle provider enabled status
  const toggleProviderEnabled = (provider: ProviderType) => {
    const providerConfig = providers[provider];
    const isEnabling = !providerConfig.enabled;
    const hasValidAuth = hasProviderAuthConfigured(provider, providerConfig);

    // GitHub Copilot requires device code auth — redirect to sign-in flow
    if (provider === ProviderName.Copilot && isEnabling && !hasValidAuth) {
      handleCopilotSignIn();
      return;
    }

    if (isEnabling && !hasValidAuth) {
      setError(i18nService.t('apiKeyRequired'));
      return;
    }

    // If enabling the active provider while it has unsaved connection edits,
    // save the connection along with enabling it so auth + toggle stay in sync.
    if (provider === activeProvider && isEnabling && isActiveProviderConnectionDirty) {
      const nextProviderConfig: ProviderConfig = {
        ...providerConfig,
        enabled: true,
      };
      setProviders(prev => ({
        ...prev,
        [provider]: nextProviderConfig,
      }));
      clearConnectionSavedTimer();
      setConnectionFormStatus(SettingsFormStatus.Saving);
      setConnectionSaveError(null);
      void persistProvidersSnapshot({
        ...savedProvidersRef.current,
        [provider]: nextProviderConfig,
      }, provider).then((normalized) => {
        if (!mountedRef.current) return;
        setProviders(prev => ({ ...prev, [provider]: normalized[provider] }));
        setConnectionFormStatus(SettingsFormStatus.Saved);
        connectionSavedTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) setConnectionFormStatus(SettingsFormStatus.Idle);
          connectionSavedTimerRef.current = null;
        }, SETTINGS_FORM_SAVED_RESET_MS);
      }).catch((saveErr) => {
        console.error('[Settings] failed to enable and save provider:', saveErr);
        if (mountedRef.current) {
          setConnectionFormStatus(SettingsFormStatus.Error);
          setConnectionSaveError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
        }
      });
      return;
    }

    const { nextSaved, nextCurrent } = applyImmediateProviderMutation(
      savedProvidersRef.current,
      providersRef.current,
      provider,
      (cfg) => ({ ...cfg, enabled: !cfg.enabled }),
    );
    setProviders(nextCurrent);
    if (nextSaved) {
      void persistProvidersSnapshot(nextSaved, provider).catch((saveErr) => {
        console.error('[Settings] failed to toggle provider enabled:', saveErr);
        setProviders(providersRef.current);
        setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
      });
    }
  };

  // GitHub Copilot device code authentication
  const handleCopilotSignIn = async () => {
    try {
      setCopilotAuthStatus('requesting');
      setCopilotError(null);

      // Step 1: Request device code
      const { userCode, verificationUri, deviceCode, interval, expiresIn } =
        await window.electron.githubCopilot.requestDeviceCode();

      setCopilotUserCode(userCode);
      setCopilotVerificationUri(verificationUri);
      setCopilotAuthStatus('awaiting_user');

      // Open verification URL in browser
      await window.electron.shell.openExternal(verificationUri);

      // Step 2: Poll for token
      setCopilotAuthStatus('polling');
      const result = await window.electron.githubCopilot.pollForToken(deviceCode, interval, expiresIn);

      if (result.success && result.token) {
        setCopilotGithubUser(result.githubUser || '');
        setCopilotAuthStatus('authenticated');

        apiService.setProviderRuntimeCredential(ProviderName.Copilot, {
          apiKey: result.token,
          ...(result.baseUrl ? { baseUrl: result.baseUrl } : {}),
        });
        const nextCopilot: ProviderConfig = {
          ...providersRef.current[ProviderName.Copilot],
          enabled: true,
          authType: ProviderAuthType.OAuth,
          apiKey: '',
        };
        setProviders(prev => ({
          ...prev,
          [ProviderName.Copilot]: nextCopilot,
        }));
        persistProviderAuthConfigInBackground({
          ...savedProvidersRef.current,
          [ProviderName.Copilot]: nextCopilot,
        }, ProviderName.Copilot);
      } else {
        setCopilotError(result.error || 'Authentication failed');
        setCopilotAuthStatus('error');
      }
    } catch (error: unknown) {
      setCopilotError(error instanceof Error ? error.message : 'Authentication failed');
      setCopilotAuthStatus('error');
    }
  };

  const handleCopilotSignOut = async () => {
    try {
      await window.electron.githubCopilot.signOut();
      setCopilotAuthStatus('idle');
      setCopilotGithubUser('');
      setCopilotUserCode('');
      setCopilotError(null);
      apiService.setProviderRuntimeCredential(ProviderName.Copilot, null);
      const nextCopilot: ProviderConfig = {
        ...providersRef.current[ProviderName.Copilot],
        enabled: false,
        authType: ProviderAuthType.ApiKey,
        apiKey: '',
      };
      setProviders(prev => ({
        ...prev,
        [ProviderName.Copilot]: nextCopilot,
      }));
      persistProviderAuthConfigInBackground({
        ...savedProvidersRef.current,
        [ProviderName.Copilot]: nextCopilot,
      }, ProviderName.Copilot);
    } catch (error) {
      console.error('[Settings] GitHub Copilot sign-out failed:', error);
    }
  };

  const handleCopilotCancelAuth = async () => {
    try {
      await window.electron.githubCopilot.cancelPolling();
      setCopilotAuthStatus('idle');
      setCopilotUserCode('');
      setCopilotError(null);
    } catch (error) {
      console.error('[Settings] GitHub Copilot cancel polling failed:', error);
    }
  };

  // Immediate persistence handlers for General, DataPrivacy, Browser, and About settings.
  const handleLanguageChange = useCallback(async (nextLanguage: LanguageType) => {
    const previousLanguage = language;
    if (nextLanguage === previousLanguage) return;
    setError(null);
    setLanguage(nextLanguage);
    i18nService.setLanguage(nextLanguage, { persist: false });
    try {
      await configService.updateConfig({ language: nextLanguage });
      if (usageAnalyticsEnabled) {
        reportGeneralSettingChanged('language', nextLanguage, previousLanguage);
      }
    } catch (saveErr) {
      console.error('[Settings] failed to update language:', saveErr);
      setLanguage(previousLanguage);
      i18nService.setLanguage(previousLanguage, { persist: false });
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    }
  }, [language, usageAnalyticsEnabled]);

  const handleToggleArtifactAutoPreview = useCallback(async () => {
    const previous = artifactAutoPreviewEnabled;
    const next = !previous;
    setError(null);
    setArtifactAutoPreviewEnabled(next);
    try {
      await configService.updateConfig({ artifactAutoPreviewEnabled: next });
      console.log(`[Settings] artifact auto-preview preference updated: enabled=${next}`);
      if (usageAnalyticsEnabled) {
        reportGeneralSettingChanged('artifactAutoPreviewEnabled', next, previous);
      }
    } catch (saveErr) {
      console.error('[Settings] failed to update artifact auto-preview:', saveErr);
      setArtifactAutoPreviewEnabled(previous);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    }
  }, [artifactAutoPreviewEnabled, usageAnalyticsEnabled]);

  const handleTaskCompletionNotificationModeChange = useCallback(async (nextMode: TaskCompletionNotificationMode) => {
    const previousMode = taskCompletionNotificationMode;
    if (nextMode === previousMode) return;
    setError(null);
    setTaskCompletionNotificationMode(nextMode);
    try {
      await configService.updateConfig({
        notificationSettings: normalizeNotificationSettings({
          taskCompletionNotificationMode: nextMode,
          permissionNotificationsEnabled,
          questionNotificationsEnabled,
        }),
      });
      if (usageAnalyticsEnabled) {
        reportGeneralSettingChanged('taskCompletionNotificationMode', nextMode, previousMode);
      }
    } catch (saveErr) {
      console.error('[Settings] failed to update task completion notification mode:', saveErr);
      setTaskCompletionNotificationMode(previousMode);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    }
  }, [
    permissionNotificationsEnabled,
    questionNotificationsEnabled,
    taskCompletionNotificationMode,
    usageAnalyticsEnabled,
  ]);

  const handleToggleAttentionNotifications = useCallback(async () => {
    const previousPermission = permissionNotificationsEnabled;
    const previousQuestion = questionNotificationsEnabled;
    const nextEnabled = !(previousPermission || previousQuestion);
    setError(null);
    setPermissionNotificationsEnabled(nextEnabled);
    setQuestionNotificationsEnabled(nextEnabled);
    try {
      await configService.updateConfig({
        notificationSettings: normalizeNotificationSettings({
          taskCompletionNotificationMode,
          permissionNotificationsEnabled: nextEnabled,
          questionNotificationsEnabled: nextEnabled,
        }),
      });
      if (usageAnalyticsEnabled) {
        if (previousPermission !== nextEnabled) {
          reportGeneralSettingChanged('permissionNotificationsEnabled', nextEnabled, previousPermission);
        }
        if (previousQuestion !== nextEnabled) {
          reportGeneralSettingChanged('questionNotificationsEnabled', nextEnabled, previousQuestion);
        }
      }
    } catch (saveErr) {
      console.error('[Settings] failed to update attention notifications:', saveErr);
      setPermissionNotificationsEnabled(previousPermission);
      setQuestionNotificationsEnabled(previousQuestion);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    }
  }, [
    permissionNotificationsEnabled,
    questionNotificationsEnabled,
    taskCompletionNotificationMode,
    usageAnalyticsEnabled,
  ]);

  const handleToggleUseSystemProxy = useCallback(async () => {
    if (isUpdatingUseSystemProxy) return;
    const previous = useSystemProxy;
    const next = !previous;
    setError(null);
    setIsUpdatingUseSystemProxy(true);
    setUseSystemProxy(next);
    try {
      await configService.updateConfig({ useSystemProxy: next });
      if (usageAnalyticsEnabled) {
        reportGeneralSettingChanged('useSystemProxy', next, previous);
      }
    } catch (saveErr) {
      console.error('[Settings] failed to update system proxy setting:', saveErr);
      setUseSystemProxy(previous);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    } finally {
      if (mountedRef.current) {
        setIsUpdatingUseSystemProxy(false);
      }
    }
  }, [isUpdatingUseSystemProxy, usageAnalyticsEnabled, useSystemProxy]);

  const handleToggleUsageAnalytics = useCallback(async () => {
    const previous = usageAnalyticsEnabled;
    const next = !previous;
    setError(null);
    setUsageAnalyticsEnabled(next);
    try {
      await configService.updateConfig({ usageAnalyticsEnabled: next });
      if (!next) {
        clearPendingPublishingConversionAttribution();
        clearPublishingSubscriptionRecoveryAnalytics();
      } else {
        void reportYdAnalyzer({
          action: LogReporterAction.UsageAnalyticsEnabled,
          source: SettingsAnalyticsSource.General,
        });
      }
    } catch (saveErr) {
      console.error('[Settings] failed to update usage analytics setting:', saveErr);
      setUsageAnalyticsEnabled(previous);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    }
  }, [usageAnalyticsEnabled]);

  const handleToggleTestMode = useCallback(async () => {
    const previous = testMode;
    const next = !previous;
    setError(null);
    setTestMode(next);
    try {
      const previousApp = configService.getConfig().app;
      await configService.updateConfig({
        app: {
          ...previousApp,
          testMode: next,
        },
      });
    } catch (saveErr) {
      console.error('[Settings] failed to update test mode setting:', saveErr);
      setTestMode(previous);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    }
  }, [testMode]);

  const handleCommitBrowserWebAccess = useCallback(async (nextConfig: BrowserWebAccessConfig): Promise<boolean> => {
    setError(null);
    if (
      nextConfig.displayMode === BrowserDisplayMode.External
      && nextConfig.cdpUrl?.trim()
      && !normalizeBrowserCdpUrl(nextConfig.cdpUrl)
    ) {
      setError(i18nService.t('browserCdpUrlInvalid'));
      return false;
    }
    const previous = normalizeBrowserWebAccessConfig(browserWebAccess);
    const normalized = normalizeBrowserWebAccessConfig(nextConfig);
    setBrowserWebAccess(normalized);
    try {
      await configService.updateConfig({ browserWebAccess: normalized });
      if (usageAnalyticsEnabled) {
        const params = buildBrowserSettingAnalyticsParams(previous, normalized);
        if (params) {
          reportBrowserSettingChanged(params);
        }
      }
      return true;
    } catch (saveErr) {
      console.error('[Settings] failed to save browser web access settings:', saveErr);
      setBrowserWebAccess(previous);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
      return false;
    }
  }, [browserWebAccess, usageAnalyticsEnabled]);

  // 标签页切换处理
  const doTabChange = useCallback((tab: TabType) => {
    if (tab !== 'model') {
      setIsAddingModel(false);
      setIsEditingModel(false);
      setEditingModelId(null);
      setNewModelName('');
      setNewModelId('');
      setNewModelSupportsImage(false);
      setModelFormError(null);
    }
    setActiveTab(tab);
  }, []);

  const handleTabChange = useCallback((tab: TabType) => {
    if (dataMigration.isBusy || tab === activeTab) return;
    requestGuardedAction(() => {
      doTabChange(tab);
    });
  }, [activeTab, dataMigration.isBusy, doTabChange, requestGuardedAction]);

  // Guarded close: prevent closing while backup/restore is active, and confirm unsaved drafts.
  const guardedClose = useCallback(() => {
    if (dataMigration.isBusy) return;
    requestGuardedAction(() => {
      onClose();
    });
  }, [dataMigration.isBusy, onClose, requestGuardedAction]);

  const shortcutCommandMap = useMemo(
    () => new Map(SHORTCUT_COMMANDS.map(command => [command.key, command])),
    [],
  );

  const filteredShortcutGroups = useMemo(() => {
    const query = shortcutSearchQuery.trim().toLowerCase();
    if (!query) return SHORTCUT_COMMAND_GROUPS;

    return SHORTCUT_COMMAND_GROUPS
      .map(group => ({
        ...group,
        commands: group.commands.filter(command => {
          const haystack = [
            getShortcutCommandText(command, 'labelKey'),
            getShortcutCommandText(command, 'descriptionKey'),
            shortcutBindings[command.key] ?? '',
            formatShortcutForDisplay(shortcutBindings[command.key], { isMac: isMacPlatform }),
          ].join(' ').toLowerCase();
          return haystack.includes(query);
        }),
      }))
      .filter(group => group.commands.length > 0);
  }, [shortcutSearchQuery, shortcutBindings]);

  // 快捷键更新处理（即改即落盘）
  const handleShortcutChange = async (key: SettingsShortcutAction, value: string) => {
    const normalizedValue = value.trim();
    if (key !== SettingsShortcutAction.QuickPanel && isWindowZoomShortcut(normalizedValue, { isMac: isMacPlatform })) {
      setNoticeMessage(i18nService.t('shortcutReservedForZoom'));
      return;
    }
    // Check for conflicts with other shortcuts
    const normalizedSignature = getShortcutConflictSignature(normalizedValue, { isMac: isMacPlatform });
    const conflictKey = normalizedSignature
      ? Object.values(SettingsShortcutAction).find((action) => {
          if (action === key) return false;
          return getShortcutConflictSignature(shortcutBindings[action], { isMac: isMacPlatform }) === normalizedSignature;
        })
      : undefined;
    if (conflictKey) {
      const conflictCommand = shortcutCommandMap.get(conflictKey);
      const conflictLabel = conflictCommand
        ? getShortcutCommandText(conflictCommand, 'labelKey')
        : conflictKey;
      setNoticeMessage(
        i18nService
          .t('shortcutConflict')
          .replace('{0}', formatShortcutForDisplay(normalizedValue, { isMac: isMacPlatform }))
          .replace('{1}', conflictLabel),
      );
      return;
    }

    setError(null);
    if (key === SettingsShortcutAction.QuickPanel) {
      setIsUpdatingShortcut(true);
      try {
        const result = await window.electron.desktopCompanion.setPreferences({ shortcut: normalizedValue });
        if (!result.success) {
          setError(result.error || i18nService.t('desktopCompanionShortcutConflict'));
        }
      } catch (saveErr) {
        console.error('[Settings] failed to update quick panel shortcut:', saveErr);
        setError(saveErr instanceof Error ? saveErr.message : i18nService.t('desktopCompanionShortcutConflict'));
      } finally {
        if (mountedRef.current) {
          setIsUpdatingShortcut(false);
        }
      }
      return;
    }

    const previousShortcuts = shortcuts;
    const nextShortcuts: ShortcutConfig = {
      ...previousShortcuts,
      [key]: normalizedValue,
    };
    setShortcuts(nextShortcuts);
    setIsUpdatingShortcut(true);
    try {
      await configService.updateConfig({ shortcuts: nextShortcuts });
      if (usageAnalyticsEnabled) {
        const summary = buildShortcutSettingAnalyticsSummary(previousShortcuts, nextShortcuts);
        if (summary) {
          reportShortcutSettingChanged(summary);
        }
      }
    } catch (saveErr) {
      console.error('[Settings] failed to save shortcut:', saveErr);
      setShortcuts(previousShortcuts);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    } finally {
      if (mountedRef.current) {
        setIsUpdatingShortcut(false);
      }
    }
  };

  const handleResetShortcuts = () => {
    setShowResetShortcutsConfirm(true);
  };

  const confirmResetShortcuts = async () => {
    setShowResetShortcutsConfirm(false);
    const previousShortcuts = shortcuts;
    const nextShortcuts: ShortcutConfig = { ...defaultConfig.shortcuts! };
    setError(null);
    setShortcuts(nextShortcuts);
    setIsUpdatingShortcut(true);
    try {
      await configService.updateConfig({ shortcuts: nextShortcuts });
      if (companionState) {
        const result = await window.electron.desktopCompanion.setPreferences({
          shortcut: DEFAULT_DESKTOP_COMPANION_PREFERENCES.shortcut,
        });
        if (!result.success) {
          setError(result.error || i18nService.t('desktopCompanionShortcutConflict'));
        }
      }
      if (usageAnalyticsEnabled) {
        const summary = buildShortcutSettingAnalyticsSummary(previousShortcuts, nextShortcuts);
        if (summary) {
          reportShortcutSettingChanged(summary);
        }
      }
    } catch (saveErr) {
      console.error('[Settings] failed to reset shortcuts:', saveErr);
      setShortcuts(previousShortcuts);
      setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
    } finally {
      if (mountedRef.current) {
        setIsUpdatingShortcut(false);
      }
    }
  };

  // 阻止点击设置窗口时事件传播到背景
  const handleSettingsClick = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  // Handlers for model operations
  const handleAddModel = (prefillModelId?: string) => {
    const prefill = typeof prefillModelId === 'string' ? prefillModelId.trim() : '';
    setIsAddingModel(true);
    setIsEditingModel(false);
    setEditingModelId(null);
    setNewModelName(prefill);
    setNewModelId(prefill);
    setNewModelSupportsImage(false);
    setNewModelSupportsThinking(false);
    setNewModelThinkingLevelMap(undefined);
    setNewModelContextWindow('');
    setNewModelMaxTokens('');
    setNewModelCustomParams('');
    setModelFormError(null);
    modelCapabilityTouchedRef.current = { image: false, thinking: false };
  };

  const handleEditModel = (
    modelId: string,
    modelName: string,
    supportsImage?: boolean,
    supportsThinking?: boolean,
    contextWindow?: number,
    customParams?: Record<string, unknown>,
    maxTokens?: number,
  ) => {
    const providerConfig = providers[activeProvider];
    const existingModel = providerConfig?.models?.find(model => model.id === modelId);
    const effectiveApiFormat = getEffectiveApiFormat(
      activeProvider,
      providerConfig?.apiFormat,
    );
    const runtimeProfile = resolveModelRuntimeProfile({
      source: isCustomProvider(activeProvider)
        ? ModelRuntimeProfileSource.Custom
        : ModelRuntimeProfileSource.BuiltIn,
      providerId: activeProvider,
      modelId,
      api: effectiveApiFormat === 'openai'
        ? OpenClawApi.OpenAICompletions
        : effectiveApiFormat === 'gemini'
          ? OpenClawApi.GoogleGenerativeAI
          : OpenClawApi.AnthropicMessages,
    });
    const kimiK3Migration = runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3
      ? migrateKimiK3LegacyCustomParams(customParams, maxTokens)
      : null;
    const effectiveMaxTokens = kimiK3Migration?.migratedMaxTokens ?? maxTokens;
    const effectiveCustomParams = kimiK3Migration ? kimiK3Migration.customParams : customParams;

    setIsAddingModel(false);
    setIsEditingModel(true);
    setEditingModelId(modelId);
    setNewModelName(modelName);
    setNewModelId(modelId);
    setNewModelSupportsImage(!!supportsImage);
    setNewModelSupportsThinking(!!supportsThinking);
    setNewModelThinkingLevelMap(existingModel?.thinkingLevelMap);
    setNewModelContextWindow(contextWindow !== undefined ? String(contextWindow) : '');
    setNewModelMaxTokens(effectiveMaxTokens !== undefined ? String(effectiveMaxTokens) : '');
    setNewModelCustomParams(
      effectiveCustomParams && Object.keys(effectiveCustomParams).length > 0
        ? JSON.stringify(effectiveCustomParams, null, 2)
        : '',
    );
    setModelFormError(null);
    modelCapabilityTouchedRef.current = { image: false, thinking: false };
  };

  const handleDeleteModel = (modelId: string) => {
    if (!providers[activeProvider]?.models) return;

    const updatedModels = providers[activeProvider].models.filter(
      model => model.id !== modelId,
    );

    const { nextSaved, nextCurrent } = applyImmediateProviderMutation(
      savedProvidersRef.current,
      providersRef.current,
      activeProvider,
      (cfg) => ({ ...cfg, models: updatedModels }),
    );
    setProviders(nextCurrent);
    if (nextSaved) {
      void persistProvidersSnapshot(nextSaved, activeProvider).catch((saveErr) => {
        console.error('[Settings] failed to persist model deletion:', saveErr);
        setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
      });
    }
  };

  const handleSaveNewModel = () => {
    const modelId = newModelId.trim();
    if (!modelId) {
      setModelFormError(i18nService.t('modelIdRequired'));
      return;
    }

    // Display name is optional for all providers; leave blank to show modelId.
    const modelName = newModelName.trim() || modelId;

    const currentModels = providers[activeProvider].models ?? [];
    const hasDuplicateModel = hasEquivalentProviderModelId(
      currentModels,
      modelId,
      isEditingModel ? editingModelId : null,
    );
    if (hasDuplicateModel) {
      setModelFormError(i18nService.t('modelIdExists'));
      return;
    }

    // Parse custom params JSON (validate before saving)
    let parsedCustomParams: Record<string, unknown> | undefined;
    const trimmedParams = newModelCustomParams.trim();
    if (trimmedParams) {
      try {
        parsedCustomParams = JSON.parse(trimmedParams);
        if (typeof parsedCustomParams !== 'object' || parsedCustomParams === null || Array.isArray(parsedCustomParams)) {
          setModelFormError(i18nService.t('customParamsInvalidJson'));
          return;
        }
      } catch {
        setModelFormError(i18nService.t('customParamsInvalidJson'));
        return;
      }
    }

    const providerConfig = providers[activeProvider];
    const effectiveApiFormat = getEffectiveApiFormat(
      activeProvider,
      providerConfig.apiFormat,
    );
    const runtimeProfile = resolveModelRuntimeProfile({
      source: isCustomProvider(activeProvider)
        ? ModelRuntimeProfileSource.Custom
        : ModelRuntimeProfileSource.BuiltIn,
      providerId: activeProvider,
      modelId,
      api: effectiveApiFormat === 'openai'
        ? OpenClawApi.OpenAICompletions
        : effectiveApiFormat === 'gemini'
          ? OpenClawApi.GoogleGenerativeAI
          : OpenClawApi.AnthropicMessages,
    });

    const parsedContextWindow = parseContextWindowInput(newModelContextWindow);
    if (parsedContextWindow === null) {
      setModelFormError(
        i18nService.t('contextWindowInvalid')
          .replace('{min}', String(CONTEXT_WINDOW_MIN))
          .replace('{max}', String(CONTEXT_WINDOW_MAX)),
      );
      return;
    }

    const parsedMaxTokens = parseMaxOutputTokensInput(newModelMaxTokens);
    if (parsedMaxTokens === null) {
      setModelFormError(
        i18nService.t('maxOutputTokensInvalid')
          .replace('{min}', String(MAX_OUTPUT_TOKENS_MIN))
          .replace('{max}', String(MAX_OUTPUT_TOKENS_MAX)),
      );
      return;
    }

    const kimiK3Migration = runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3
      ? migrateKimiK3LegacyCustomParams(parsedCustomParams, parsedMaxTokens, {
        promoteOverDefaultMaxTokens: false,
      })
      : null;
    const effectiveCustomParams = kimiK3Migration
      ? kimiK3Migration.customParams
      : parsedCustomParams;
    const effectiveMaxTokens = parsedMaxTokens ?? kimiK3Migration?.migratedMaxTokens;

    const editingModel = currentModels.find(model => model.id === editingModelId);
    const capabilityOverrides = resolveModelEditorCapabilityOverrides({
      provider: activeProvider,
      modelId,
      selected: {
        supportsImage: newModelSupportsImage,
        supportsThinking: newModelSupportsThinking,
      },
      touched: modelCapabilityTouchedRef.current,
      isEditing: isEditingModel,
      existingOverrides: editingModel?.capabilityOverrides,
      runtimeProfile,
    });
    const resolvedProfileMetadata = applyModelRuntimeProfileDefaults({
      supportsImage: ProviderRegistry.resolveModelSupportsImage(
        activeProvider,
        modelId,
        newModelSupportsImage,
        capabilityOverrides?.image,
      ),
      supportsVideo: ProviderRegistry.resolveModelSupportsVideo(
        activeProvider,
        modelId,
        editingModel?.supportsVideo,
      ),
      supportsThinking: ProviderRegistry.resolveModelSupportsThinking(
        activeProvider,
        modelId,
        newModelSupportsThinking,
        capabilityOverrides?.thinking,
      ),
      contextWindow: parsedContextWindow ?? ProviderRegistry.resolveModelContextWindow(
        activeProvider,
        modelId,
      ),
      // An empty field falls back to the registry default instead of the
      // previously saved value, so clearing it restores automatic inference.
      maxTokens: effectiveMaxTokens ?? ProviderRegistry.resolveModelMaxTokens(
        activeProvider,
        modelId,
      ),
    }, runtimeProfile, {
      supportsImage: capabilityOverrides?.image,
      supportsThinking: capabilityOverrides?.thinking,
    });
    const sanitizedThinkingLevelMap = resolvedProfileMetadata.supportsThinking
      ? sanitizeModelThinkingLevelMap(newModelThinkingLevelMap)
      : undefined;
    const protocolFilteredLevels = sanitizedThinkingLevelMap
      ? getSupportedThinkingLevelsFromMap(sanitizedThinkingLevelMap).filter(
          (level) => effectiveApiFormat !== 'gemini' || GEMINI_MODEL_THINKING_LEVELS.includes(level),
        )
      : [];
    const hasNonOffThinkingLevel = protocolFilteredLevels.some(
      (level) => level !== ModelThinkingLevel.Off,
    );
    const resolvedThinkingLevelMap = sanitizedThinkingLevelMap && hasNonOffThinkingLevel
      ? (effectiveApiFormat === 'gemini'
          ? buildThinkingLevelMapFromLevels(protocolFilteredLevels, sanitizedThinkingLevelMap)
          : sanitizedThinkingLevelMap)
      : undefined;
    const nextModel = {
      id: modelId,
      name: modelName,
      supportsImage: resolvedProfileMetadata.supportsImage ?? false,
      ...(resolvedProfileMetadata.supportsThinking ? { supportsThinking: true } : {}),
      ...(resolvedThinkingLevelMap ? { thinkingLevelMap: resolvedThinkingLevelMap } : {}),
      ...(resolvedProfileMetadata.contextWindow !== undefined
        ? { contextWindow: resolvedProfileMetadata.contextWindow }
        : {}),
      ...(resolvedProfileMetadata.supportsVideo ? { supportsVideo: true } : {}),
      ...(resolvedProfileMetadata.maxTokens !== undefined
        ? { maxTokens: resolvedProfileMetadata.maxTokens }
        : {}),
      ...(effectiveCustomParams && Object.keys(effectiveCustomParams).length > 0
        ? { customParams: effectiveCustomParams }
        : {}),
      ...(capabilityOverrides ? { capabilityOverrides } : {}),
    };
    const updatedModels = isEditingModel && editingModelId
      ? currentModels.map(model => (model.id === editingModelId ? nextModel : model))
      : [...currentModels, nextModel];

    const { nextSaved, nextCurrent } = applyImmediateProviderMutation(
      savedProvidersRef.current,
      providersRef.current,
      activeProvider,
      (cfg) => ({ ...cfg, models: updatedModels }),
    );
    setProviders(nextCurrent);
    if (nextSaved) {
      void persistProvidersSnapshot(nextSaved, activeProvider).catch((saveErr) => {
        console.error('[Settings] failed to persist model edit:', saveErr);
        setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
      });
    }

    setIsAddingModel(false);
    setIsEditingModel(false);
    setEditingModelId(null);
    setNewModelName('');
    setNewModelId('');
    setNewModelSupportsImage(false);
    setNewModelSupportsThinking(false);
    setNewModelThinkingLevelMap(undefined);
    setNewModelContextWindow('');
    setNewModelMaxTokens('');
    setNewModelCustomParams('');
    setModelFormError(null);
    modelCapabilityTouchedRef.current = { image: false, thinking: false };
  };

  const handleCancelModelEdit = () => {
    setIsAddingModel(false);
    setIsEditingModel(false);
    setEditingModelId(null);
    setNewModelName('');
    setNewModelId('');
    setNewModelSupportsImage(false);
    setNewModelSupportsThinking(false);
    setNewModelThinkingLevelMap(undefined);
    setNewModelContextWindow('');
    setNewModelMaxTokens('');
    setNewModelCustomParams('');
    setModelFormError(null);
    modelCapabilityTouchedRef.current = { image: false, thinking: false };
  };

  const handleModelDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      handleCancelModelEdit();
      return;
    }
    // Plain Enter must keep its default behavior (e.g. newline in the custom
    // params textarea); only Cmd/Ctrl+Enter saves from the keyboard.
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      handleSaveNewModel();
    }
  };

  // Escape dismisses the innermost stacked layer and closes the panel last.
  // Dialogs rendered through Modal handle Escape themselves.
  const handleEscape = () => {
    const resolution = resolveSettingsEscapeAction({
      isBlocked: dataMigration.isBusy
        || isRepairingOpenClaw
        || isCleaningTempStorage
        || isSavingPendingGuard
        || isShortcutInputActive(),
      layers: [
        { isOpen: pendingGuardedAction !== null, dismiss: handleCancelPendingGuard },
        { isOpen: showResetShortcutsConfirm, dismiss: () => setShowResetShortcutsConfirm(false) },
        { isOpen: pendingDeleteProvider !== null, dismiss: () => setPendingDeleteProvider(null) },
        { isOpen: modelDiscovery.dialog !== null, dismiss: modelDiscovery.closeDialog },
        { isOpen: isAddingModel || isEditingModel, dismiss: handleCancelModelEdit },
        { isOpen: isTestResultModalOpen, dismiss: () => setIsTestResultModalOpen(false) },
        { isOpen: showOpenClawRepairConfirm, dismiss: () => setShowOpenClawRepairConfirm(false) },
        { isOpen: showTempCleanConfirm, dismiss: () => setShowTempCleanConfirm(false) },
        {
          isOpen: dataMigration.hasOpenModal,
          dismiss: () => dataMigration.dismissTopModal(),
        },
      ],
      hasUnsavedChanges: Boolean(dirtyGuardRef.current?.isDirty),
    });

    switch (resolution.action) {
      case SettingsEscapeAction.DismissLayer:
        resolution.dismiss();
        return;
      case SettingsEscapeAction.PromptUnsaved:
        requestGuardedAction(onClose);
        return;
      case SettingsEscapeAction.ClosePanel:
        guardedClose();
        return;
      default:
    }
  };

  const showTestResultModal = (
    result: Omit<ProviderConnectionTestResult, 'provider'>,
    provider: ProviderType
  ) => {
    setTestResult({
      ...result,
      provider,
    });
    setIsTestResultModalOpen(true);
  };

  const handleFetchModels = () => {
    const providerConfig = providers[activeProvider];
    if (!providerConfig) return;
    const copilotSignedIn = copilotAuthStatus === 'authenticated'
      || providers[ProviderName.Copilot]?.authType === ProviderAuthType.OAuth;
    void modelDiscovery.fetchModels(activeProvider, providerConfig, {
      minimaxIsOAuthMode,
      openaiIsOAuthMode,
      xaiIsOAuthMode,
      copilotSignedIn,
    });
  };

  // 测试 API 连接
  const handleTestConnection = async () => {
    const testingProvider = activeProvider;
    const providerConfig = providers[testingProvider];
    // An edit replaces the immutable draft, so an earlier response cannot certify it.
    const isCurrentProbe = () => mountedRef.current && visibleProviderConfigRef.current === providerConfig;
    const testingApiFormat = getEffectiveApiFormat(testingProvider, providerConfig.apiFormat);
    setIsTesting(true);
    setIsTestResultModalOpen(false);
    setTestResult(null);

    const hasValidAuth = providerConfig.apiKey;


    if (providerRequiresApiKey(testingProvider) && !hasValidAuth) {
      reportCustomModelConnectionTested(testingProvider, testingApiFormat, 'failed', {
        failureReason: 'missing_api_key',
      });
      showTestResultModal({ success: false, message: i18nService.t('apiKeyRequired') }, testingProvider);
      setIsTesting(false);
      return;
    }

    // 获取第一个可用模型 - use a shallow copy to avoid mutating state
    const originalModel = providerConfig.models?.[0];
    if (!originalModel) {
      reportCustomModelConnectionTested(testingProvider, testingApiFormat, 'failed', {
        failureReason: 'missing_model',
      });
      showTestResultModal({ success: false, message: i18nService.t('noModelsConfigured') }, testingProvider);
      setIsTesting(false);
      return;
    }

    const firstModel = { ...originalModel };

    try {
      let response: Awaited<ReturnType<typeof window.electron.api.fetch>>;
      // Apply Coding Plan endpoint switch
      let effectiveBaseUrl = resolveBaseUrl(testingProvider, providerConfig.baseUrl, testingApiFormat);
      let effectiveApiFormat = testingApiFormat;

      // Handle Coding Plan endpoint switch for supported providers
      if ((providerConfig as { codingPlanEnabled?: boolean }).codingPlanEnabled && (effectiveApiFormat === 'anthropic' || effectiveApiFormat === 'openai')) {
        const resolved = resolveCodingPlanBaseUrl(testingProvider, true, effectiveApiFormat, effectiveBaseUrl);
        effectiveBaseUrl = resolved.baseUrl;
        effectiveApiFormat = resolved.effectiveFormat;
      }

      let normalizedBaseUrl = effectiveBaseUrl.replace(/\/+$/, '');

      // Determine effective API key
      let effectiveApiKey = providerConfig.apiKey;

      if (testingProvider === ProviderName.Copilot) {
        const result = await window.electron.githubCopilot.refreshToken();
        if (!isCurrentProbe()) return;
        if (!result.success || !result.token) {
          reportCustomModelConnectionTested(testingProvider, effectiveApiFormat, 'failed', {
            failureReason: 'unknown',
          });
          showTestResultModal({
            success: false,
            message: result.error || i18nService.t('apiKeyRequired'),
          }, testingProvider);
          return;
        }
        effectiveApiKey = result.token;
        if (result.baseUrl) {
          effectiveBaseUrl = result.baseUrl;
          normalizedBaseUrl = effectiveBaseUrl.replace(/\/+$/, '');
        }
        apiService.setProviderRuntimeCredential(ProviderName.Copilot, {
          apiKey: result.token,
          ...(result.baseUrl ? { baseUrl: result.baseUrl } : {}),
        });
      }

      if (testingProvider === 'qwen') {
        // Use regular API Key mode
        effectiveApiKey = providerConfig.apiKey;
        // Ensure model ID is not an OAuth-mapped name (vision-model/coder-model)
        // This can happen if a previous OAuth test mutated the model in state and it got persisted
        if (firstModel.id === 'vision-model' || firstModel.id === 'coder-model') {
          // Restore from defaultConfig's first qwen model
          const defaultQwenModel = defaultConfig.providers?.qwen?.models?.[0];
          firstModel.id = defaultQwenModel?.id || 'qwen3.5-plus';
        }
      }

      // Determine format after all overrides (OAuth may switch to openai)
      // - gemini: native /models/{model}:generateContent (built-in & custom Gemini)
      // - anthropic: /v1/messages
      // - openai Responses mode (default for built-in OpenAI API Key & custom Responses): /v1/responses
      // - other openai-compatible providers: /v1/chat/completions
      const useAnthropicFormat = effectiveApiFormat === 'anthropic';
      const useGeminiFormat = effectiveApiFormat === 'gemini';

      if (ProviderRegistry.isCatalogRouted(testingProvider)) {
        const probe = await testCatalogProviderConnection({
          provider: testingProvider,
          modelId: firstModel.id,
          apiKey: effectiveApiKey,
        });
        response = probe.ok
          ? { ok: true, status: 200, statusText: 'OK', headers: {}, data: {} }
          : {
              ok: false,
              status: probe.status ?? 0,
              statusText: '',
              headers: {},
              data: { error: { message: probe.message } },
            };
      } else if (useGeminiFormat) {
        const geminiRequest = buildGeminiConnectionTestRequest(normalizedBaseUrl, firstModel.id);
        response = await window.electron.api.fetch({
          url: geminiRequest.url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': effectiveApiKey,
          },
          body: JSON.stringify(geminiRequest.body),
        });
      } else if (useAnthropicFormat) {
        const anthropicUrl = normalizedBaseUrl.endsWith('/v1')
          ? `${normalizedBaseUrl}/messages`
          : `${normalizedBaseUrl}/v1/messages`;
        response = await window.electron.api.fetch({
          url: anthropicUrl,
          method: 'POST',
          headers: {
            'x-api-key': effectiveApiKey,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: firstModel.id,
            max_tokens: CONNECTIVITY_TEST_TOKEN_BUDGET,
            messages: [{ role: 'user', content: 'Hi' }],
          }),
        });
      } else {
        const useResponsesApi = shouldUseOpenAIResponsesForProvider(testingProvider, {
          ...providerConfig,
          apiFormat: effectiveApiFormat,
        });
        const openaiUrl = useResponsesApi
          ? buildOpenAIResponsesUrl(normalizedBaseUrl)
          : buildOpenAICompatibleChatCompletionsUrl(normalizedBaseUrl, testingProvider);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        if (effectiveApiKey) {
          headers.Authorization = `Bearer ${effectiveApiKey}`;
        }
        if (testingProvider === ProviderName.Copilot) {
          headers['Copilot-Integration-Id'] = 'vscode-chat';
          headers['Editor-Version'] = 'vscode/1.96.2';
          headers['Editor-Plugin-Version'] = 'copilot-chat/0.26.7';
          headers['User-Agent'] = 'GitHubCopilotChat/0.26.7';
          headers['Openai-Intent'] = 'conversation-panel';
        }
        const openAIRequestBody = buildOpenAIConnectionTestRequestBody({
          provider: testingProvider,
          model: firstModel,
          useResponsesApi,
        });
        response = await window.electron.api.fetch({
          url: openaiUrl,
          method: 'POST',
          headers,
          body: JSON.stringify(openAIRequestBody),
        });
      }

      if (!response.ok) {
        const data = response.data || {};
        const errorMessage = data.error?.message || data.message || `${i18nService.t('connectionFailed')}: ${response.status}`;
        if (!(typeof errorMessage === 'string' && errorMessage.toLowerCase().includes('model output limit was reached'))) {
          reportCustomModelConnectionTested(testingProvider, effectiveApiFormat, 'failed', {
            failureReason: 'http_error',
            statusCode: response.status,
          });
          if (isCurrentProbe()) showTestResultModal({ success: false, message: errorMessage }, testingProvider);
          return;
        }
      }
      const autoSave = isCurrentProbe() && (!providerConfig.enabled
        || isProviderConnectionDirty(savedProvidersRef.current[testingProvider], providerConfig, testingProvider));
      const normalized = autoSave
        ? await persistProvidersSnapshot({
          ...savedProvidersRef.current,
          [testingProvider]: { ...providerConfig, enabled: true },
        }, testingProvider)
        : null;
      reportCustomModelConnectionTested(testingProvider, effectiveApiFormat, 'success');
      if (!isCurrentProbe()) return;
      if (normalized) {
        setProviders(prev => prev[testingProvider] === providerConfig
          ? { ...prev, [testingProvider]: normalized[testingProvider] }
          : prev);
        setConnectionSaveError(null);
        setConnectionFormStatus(SettingsFormStatus.Saved);
        clearConnectionSavedTimer();
        connectionSavedTimerRef.current = window.setTimeout(() => {
          if (mountedRef.current) setConnectionFormStatus(SettingsFormStatus.Idle);
          connectionSavedTimerRef.current = null;
        }, SETTINGS_FORM_SAVED_RESET_MS);
      }
      showTestResultModal({
        success: true,
        message: i18nService.t(autoSave ? 'connectionSuccessAndSaved' : 'connectionSuccess'),
      }, testingProvider);
    } catch (err) {
      reportCustomModelConnectionTested(testingProvider, testingApiFormat, 'failed', {
        failureReason: 'network_error',
      });
      if (!isCurrentProbe()) return;
      showTestResultModal({
        success: false,
        message: err instanceof Error ? err.message : i18nService.t('connectionFailed'),
      }, testingProvider);
    } finally {
      setIsTesting(false);
    }
  };

  const handleImportProvidersClick = () => {
    importInputRef.current?.click();
  };

  // 渲染标签页（按组织后的平铺顺序展示，兼容企业配置隐藏指定页签）
  const sidebarTabs = (() => {
    const allTabs: Array<{ key: TabType; label: string; icon: React.ReactNode }> = [
      { key: SettingsTabId.General,          label: i18nService.t('general'),               icon: <SettingsSlidersIcon className="h-5 w-5" /> },
      { key: SettingsTabId.Appearance,       label: i18nService.t('appearance'),            icon: <SunIcon className="h-5 w-5" /> },
      { key: SettingsTabId.DesktopCompanion, label: i18nService.t('desktopCompanionTitle'), icon: <FloatingOrbTabIcon className="h-5 w-5" /> },
      { key: SettingsTabId.Shortcuts,        label: i18nService.t('shortcuts'),             icon: <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-5 w-5"><rect x="2" y="4" width="20" height="14" rx="2" /><line x1="6" y1="8" x2="8" y2="8" /><line x1="10" y1="8" x2="12" y2="8" /><line x1="14" y1="8" x2="16" y2="8" /><line x1="6" y1="12" x2="8" y2="12" /><line x1="10" y1="12" x2="14" y2="12" /><line x1="16" y1="12" x2="18" y2="12" /><line x1="8" y1="15.5" x2="16" y2="15.5" /></svg> },
      { key: SettingsTabId.Model,            label: i18nService.t('settingsCustomModel'),   icon: <CubeIcon className="h-5 w-5" /> },
      { key: SettingsTabId.CoworkMemory,     label: i18nService.t('coworkMemoryTitle'),     icon: <BrainIcon className="h-5 w-5" /> },
      { key: SettingsTabId.BrowserWebAccess, label: i18nService.t('browserWebAccessTab'),   icon: <GlobeAltIcon className="h-5 w-5" /> },
      { key: SettingsTabId.Im,               label: i18nService.t('imBot'),                 icon: <ChatBubbleLeftIcon className="h-5 w-5" /> },
      { key: SettingsTabId.RemoteDevices, label: i18nService.t('remoteDeviceManagement'), icon: <RemoteControlIcon className="h-5 w-5" /> },
      { key: SettingsTabId.Email,            label: i18nService.t('emailTab'),              icon: <EnvelopeIcon className="h-5 w-5" /> },
      { key: SettingsTabId.Plugins,          label: i18nService.t('pluginsTab'),            icon: <PlugIcon className="h-5 w-5" /> },
      { key: SettingsTabId.DataPrivacy,      label: i18nService.t('dataPrivacyTab'),        icon: <ShieldCheckIcon className="h-5 w-5" /> },
      { key: SettingsTabId.Experimental,     label: i18nService.t('experimentalTab'),       icon: <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="h-5 w-5"><path strokeLinecap="round" strokeLinejoin="round" d="M9.75 3v6.4c0 .35-.09.68-.27.98l-4.4 7.34A2 2 0 0 0 6.8 20.75h10.4a2 2 0 0 0 1.72-3.03l-4.4-7.34a1.9 1.9 0 0 1-.27-.98V3M8.25 3h7.5M7.5 14.25h9" /></svg> },
      { key: SettingsTabId.Help,             label: i18nService.t('helpAndFeedback'),       icon: <QuestionMarkCircleIcon className="h-5 w-5" /> },
      { key: SettingsTabId.About,            label: i18nService.t('about'),                 icon: <InformationCircleIcon className="h-5 w-5" /> },
    ];
    const tabsByKey = new Map(allTabs.map((tab) => [tab.key, tab]));
    return filterVisibleSettingsTabs(tabsByKey, enterpriseConfig?.ui);
  })();

  // A policy refresh or a second open request must respect the current form's dirty guard.
  const activeVisible = sidebarTabs.some(tab => tab.key === activeTab);
  const fallbackTab = sidebarTabs[0]?.key;
  useEffect(() => {
    const last = lastTabRequest.current;
    const requested = initialTab !== last.initialTab || initialTabRequestId !== last.initialTabRequestId;
    lastTabRequest.current = { initialTab, initialTabRequestId };
    if (activeVisible) promptedTab.current = null;
    if (dataMigration.isBusy || pendingGuardedAction) return;
    const target = requested && initialTab && settingsTabTarget(initialTab, enterpriseConfig?.ui);
    if (target) {
      handleTabChange(target);
    } else if (!activeVisible && promptedTab.current !== activeTab) {
      // Cancel keeps the draft open. Parent renders must not reopen the same prompt.
      promptedTab.current = activeTab;
      if (fallbackTab) handleTabChange(fallbackTab);
      else guardedClose();
    }
  }, [activeTab, activeVisible, fallbackTab, initialTab, initialTabRequestId, enterpriseConfig?.ui,
    dataMigration.isBusy, pendingGuardedAction, handleTabChange, guardedClose]);

  const activeTabLabel = useMemo(() => {
    return sidebarTabs.find(t => t.key === activeTab)?.label ?? '';
  }, [activeTab, sidebarTabs]);

  useEffect(() => {
    const handleSettingsTabShortcut = (event: KeyboardEvent) => {
      if (event.repeat || isShortcutInputActive()) return;

      const isTextEditing = isTextEditingActive();
      const command = SETTINGS_TAB_SHORTCUT_COMMANDS.find((candidate) => {
        const binding = shortcuts[candidate.key];
        // While typing, only run shortcuts carrying a Cmd/Ctrl modifier so plain keys keep inserting text.
        if (isTextEditing && !isTextEditingSafeShortcut(binding)) return false;
        return matchesShortcut(event, binding);
      });
      if (!command) return;

      const targetTab = SETTINGS_TAB_SHORTCUT_ACTIONS[command.key];
      if (!targetTab || !sidebarTabs.some(tab => tab.key === targetTab)) return;

      event.preventDefault();
      handleTabChange(targetTab);
    };

    document.addEventListener('keydown', handleSettingsTabShortcut);
    return () => document.removeEventListener('keydown', handleSettingsTabShortcut);
  }, [shortcuts, sidebarTabs, handleTabChange]);

  const persistFontSizes = useCallback(async (nextUiFontSize: number, nextCodeFontSize: number) => {
    const previousConfig = configService.getConfig();
    const previousUiFontSize = normalizeFontPreference(
      previousConfig.uiFontSize,
      FontPreferences.UiFontSizeDefault,
      FontPreferences.UiFontSizeMin,
      FontPreferences.UiFontSizeMax,
    );
    const previousCodeFontSize = normalizeFontPreference(
      previousConfig.codeFontSize,
      FontPreferences.CodeFontSizeDefault,
      FontPreferences.CodeFontSizeMin,
      FontPreferences.CodeFontSizeMax,
    );
    if (previousUiFontSize === nextUiFontSize && previousCodeFontSize === nextCodeFontSize) {
      return;
    }
    try {
      await configService.updateConfig({
        uiFontSize: nextUiFontSize,
        codeFontSize: nextCodeFontSize,
      });
      if (usageAnalyticsEnabled) {
        if (previousUiFontSize !== nextUiFontSize) {
          reportAppearanceSettingChanged('uiFontSize', nextUiFontSize, previousUiFontSize);
        }
        if (previousCodeFontSize !== nextCodeFontSize) {
          reportAppearanceSettingChanged('codeFontSize', nextCodeFontSize, previousCodeFontSize);
        }
      }
    } catch (saveErr) {
      console.error('[Settings] failed to save font preferences:', saveErr);
      if (mountedRef.current) {
        setError(saveErr instanceof Error ? saveErr.message : i18nService.t('failedToSaveSettings'));
      }
    }
  }, [usageAnalyticsEnabled]);

  const scheduleFontSizePersist = useCallback((nextUiFontSize: number, nextCodeFontSize: number) => {
    pendingFontSizesRef.current = { uiFontSize: nextUiFontSize, codeFontSize: nextCodeFontSize };
    if (fontSizeSaveTimerRef.current !== null) {
      window.clearTimeout(fontSizeSaveTimerRef.current);
    }
    fontSizeSaveTimerRef.current = window.setTimeout(() => {
      fontSizeSaveTimerRef.current = null;
      const pending = pendingFontSizesRef.current;
      pendingFontSizesRef.current = null;
      if (pending) {
        void persistFontSizes(pending.uiFontSize, pending.codeFontSize);
      }
    }, 300);
  }, [persistFontSizes]);

  const flushPendingFontSizes = useCallback((override?: { uiFontSize?: number; codeFontSize?: number }) => {
    if (fontSizeSaveTimerRef.current !== null) {
      window.clearTimeout(fontSizeSaveTimerRef.current);
      fontSizeSaveTimerRef.current = null;
    }
    const nextUi = override?.uiFontSize ?? pendingFontSizesRef.current?.uiFontSize ?? uiFontSize;
    const nextCode = override?.codeFontSize ?? pendingFontSizesRef.current?.codeFontSize ?? codeFontSize;
    pendingFontSizesRef.current = null;
    void persistFontSizes(nextUi, nextCode);
  }, [codeFontSize, persistFontSizes, uiFontSize]);

  const handleUiFontSizeChange = useCallback((nextValue: number) => {
    setUiFontSize(nextValue);
    applyTypographyPreferences({
      uiFontSize: nextValue,
      codeFontSize,
    });
    scheduleFontSizePersist(nextValue, codeFontSize);
  }, [codeFontSize, scheduleFontSizePersist]);

  const handleCodeFontSizeChange = useCallback((nextValue: number) => {
    setCodeFontSize(nextValue);
    applyTypographyPreferences({
      uiFontSize,
      codeFontSize: nextValue,
    });
    scheduleFontSizePersist(uiFontSize, nextValue);
  }, [scheduleFontSizePersist, uiFontSize]);

  const handleThemeModeSelection = useCallback(async (
    mode: 'light' | 'dark' | 'system',
  ) => {
    const previousTheme = theme;
    const previousThemeId = themeId;
    setError(null);
    try {
      const selection = await selectThemeMode(mode);
      setTheme(selection.mode);
      setThemeId(selection.themeId);
      if (usageAnalyticsEnabled) {
        if (previousTheme !== selection.mode) {
          reportAppearanceSettingChanged('theme', selection.mode, previousTheme);
        }
        if (previousThemeId !== selection.themeId) {
          reportAppearanceSettingChanged('themeId', selection.themeId, previousThemeId);
        }
      }
    } catch (selectionError) {
      console.error('[Settings] Failed to select the default theme mode', selectionError);
      setError(i18nService.t('themeApplyFailed'));
    }
  }, [selectThemeMode, theme, themeId, usageAnalyticsEnabled]);

  const handleThemeIdSelection = useCallback(async (nextThemeId: string) => {
    const previousTheme = theme;
    const previousThemeId = themeId;
    setError(null);
    try {
      const selection = await selectThemeById(nextThemeId);
      setTheme(selection.mode);
      setThemeId(selection.themeId);
      if (usageAnalyticsEnabled) {
        if (previousTheme !== selection.mode) {
          reportAppearanceSettingChanged('theme', selection.mode, previousTheme);
        }
        if (previousThemeId !== selection.themeId) {
          reportAppearanceSettingChanged('themeId', selection.themeId, previousThemeId);
        }
      }
    } catch (selectionError) {
      console.error('[Settings] Failed to select the default color theme', selectionError);
      setError(i18nService.t('themeApplyFailed'));
    }
  }, [selectThemeById, theme, themeId, usageAnalyticsEnabled]);

  const renderAppearanceSettings = () => (
    <div className="space-y-8">
      <div>
        <h4 className="text-sm font-medium mb-3" style={{ color: 'var(--lobster-text-primary)' }}>
          {i18nService.t('appearance')}
        </h4>

        <div className="grid max-w-xl grid-cols-3 gap-3 mb-4">
          {(['light', 'dark', 'system'] as const).map((mode) => {
            const isSelected = !activeSkin && theme === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => void handleThemeModeSelection(mode)}
                disabled={isAppearanceChanging}
                className="flex flex-col items-center rounded-xl border-2 p-3 transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60"
                style={{
                  borderColor: isSelected ? 'var(--lobster-action)' : 'var(--lobster-border)',
                  backgroundColor: isSelected ? 'var(--lobster-surface-raised)' : undefined,
                }}
              >
                <svg viewBox="0 0 120 80" className="w-full h-auto rounded-md mb-2 overflow-hidden" xmlns="http://www.w3.org/2000/svg">
                  {mode === 'light' && (
                    <>
                      <rect width="120" height="80" fill="#F9F9F9" />
                      <rect x="0" y="0" width="30" height="80" fill="#EDEDED" />
                      <rect x="4" y="8" width="22" height="4" rx="2" fill="#CBCBCB" />
                      <rect x="4" y="16" width="18" height="3" rx="1.5" fill="#D8D8D8" />
                      <rect x="4" y="22" width="20" height="3" rx="1.5" fill="#D8D8D8" />
                      <rect x="4" y="28" width="16" height="3" rx="1.5" fill="#D8D8D8" />
                      <rect x="36" y="8" width="78" height="64" rx="4" fill="#FFFFFF" />
                      <rect x="42" y="16" width="50" height="4" rx="2" fill="#D8D8D8" />
                      <rect x="42" y="24" width="66" height="3" rx="1.5" fill="#E5E5E5" />
                      <rect x="42" y="30" width="60" height="3" rx="1.5" fill="#E5E5E5" />
                      <rect x="42" y="36" width="55" height="3" rx="1.5" fill="#E5E5E5" />
                      <rect x="42" y="46" width="40" height="4" rx="2" fill="#D8D8D8" />
                      <rect x="42" y="54" width="66" height="3" rx="1.5" fill="#E5E5E5" />
                      <rect x="42" y="60" width="58" height="3" rx="1.5" fill="#E5E5E5" />
                    </>
                  )}
                  {mode === 'dark' && (
                    <>
                      <rect width="120" height="80" fill="#0F1117" />
                      <rect x="0" y="0" width="30" height="80" fill="#151820" />
                      <rect x="4" y="8" width="22" height="4" rx="2" fill="#3A3F4B" />
                      <rect x="4" y="16" width="18" height="3" rx="1.5" fill="#2A2F3A" />
                      <rect x="4" y="22" width="20" height="3" rx="1.5" fill="#2A2F3A" />
                      <rect x="4" y="28" width="16" height="3" rx="1.5" fill="#2A2F3A" />
                      <rect x="36" y="8" width="78" height="64" rx="4" fill="#1A1D27" />
                      <rect x="42" y="16" width="50" height="4" rx="2" fill="#3A3F4B" />
                      <rect x="42" y="24" width="66" height="3" rx="1.5" fill="#252930" />
                      <rect x="42" y="30" width="60" height="3" rx="1.5" fill="#252930" />
                      <rect x="42" y="36" width="55" height="3" rx="1.5" fill="#252930" />
                      <rect x="42" y="46" width="40" height="4" rx="2" fill="#3A3F4B" />
                      <rect x="42" y="54" width="66" height="3" rx="1.5" fill="#252930" />
                      <rect x="42" y="60" width="58" height="3" rx="1.5" fill="#252930" />
                    </>
                  )}
                  {mode === 'system' && (
                    <>
                      <defs>
                        <clipPath id="left-half">
                          <rect x="0" y="0" width="60" height="80" />
                        </clipPath>
                        <clipPath id="right-half">
                          <rect x="60" y="0" width="60" height="80" />
                        </clipPath>
                      </defs>
                      <g clipPath="url(#left-half)">
                        <rect width="120" height="80" fill="#F9F9F9" />
                        <rect x="0" y="0" width="30" height="80" fill="#EDEDED" />
                        <rect x="4" y="8" width="22" height="4" rx="2" fill="#CBCBCB" />
                        <rect x="4" y="16" width="18" height="3" rx="1.5" fill="#D8D8D8" />
                        <rect x="4" y="22" width="20" height="3" rx="1.5" fill="#D8D8D8" />
                        <rect x="4" y="28" width="16" height="3" rx="1.5" fill="#D8D8D8" />
                        <rect x="36" y="8" width="78" height="64" rx="4" fill="#FFFFFF" />
                        <rect x="42" y="16" width="50" height="4" rx="2" fill="#D8D8D8" />
                        <rect x="42" y="24" width="66" height="3" rx="1.5" fill="#E5E5E5" />
                        <rect x="42" y="30" width="60" height="3" rx="1.5" fill="#E5E5E5" />
                        <rect x="42" y="36" width="55" height="3" rx="1.5" fill="#E5E5E5" />
                        <rect x="42" y="46" width="40" height="4" rx="2" fill="#D8D8D8" />
                        <rect x="42" y="54" width="66" height="3" rx="1.5" fill="#E5E5E5" />
                      </g>
                      <g clipPath="url(#right-half)">
                        <rect width="120" height="80" fill="#0F1117" />
                        <rect x="0" y="0" width="30" height="80" fill="#151820" />
                        <rect x="4" y="8" width="22" height="4" rx="2" fill="#3A3F4B" />
                        <rect x="4" y="16" width="18" height="3" rx="1.5" fill="#2A2F3A" />
                        <rect x="4" y="22" width="20" height="3" rx="1.5" fill="#2A2F3A" />
                        <rect x="4" y="28" width="16" height="3" rx="1.5" fill="#2A2F3A" />
                        <rect x="36" y="8" width="78" height="64" rx="4" fill="#1A1D27" />
                        <rect x="42" y="16" width="50" height="4" rx="2" fill="#3A3F4B" />
                        <rect x="42" y="24" width="66" height="3" rx="1.5" fill="#252930" />
                        <rect x="42" y="30" width="60" height="3" rx="1.5" fill="#252930" />
                        <rect x="42" y="36" width="55" height="3" rx="1.5" fill="#252930" />
                        <rect x="42" y="46" width="40" height="4" rx="2" fill="#3A3F4B" />
                        <rect x="42" y="54" width="66" height="3" rx="1.5" fill="#252930" />
                      </g>
                      <line x1="60" y1="0" x2="60" y2="80" stroke="#888" strokeWidth="0.5" />
                    </>
                  )}
                </svg>
                <span className={`text-xs ${isSelected ? 'font-semibold' : 'font-medium'}`} style={{ color: 'var(--lobster-text-primary)' }}>
                  {i18nService.t(mode)}
                </span>
              </button>
            );
          })}
        </div>

        <h4 className="text-sm font-medium mb-3 mt-5" style={{ color: 'var(--lobster-text-primary)' }}>
          {i18nService.t('themeColor')}
        </h4>
        {(() => {
          const allThemes = themeService.getAllThemes();
          const renderTile = (t: import('../theme').ThemeDefinition) => {
            const isSelected = !activeSkin && themeId === t.meta.id;
            const [bg, c1, c2, c3] = t.meta.preview;
            return (
              <button
                key={t.meta.id}
                type="button"
                onClick={() => void handleThemeIdSelection(t.meta.id)}
                disabled={isAppearanceChanging}
                className="flex flex-col items-center rounded-xl border-2 p-2 transition-colors cursor-pointer disabled:cursor-wait disabled:opacity-60"
                style={{
                  borderColor: isSelected ? 'var(--lobster-action)' : 'var(--lobster-border)',
                  backgroundColor: isSelected ? 'var(--lobster-surface-raised)' : undefined,
                }}
              >
                <svg viewBox="0 0 80 48" className="w-full h-auto rounded-md mb-1.5 overflow-hidden" xmlns="http://www.w3.org/2000/svg">
                  <rect width="80" height="48" fill={bg} />
                  <rect x="4" y="6" width="20" height="36" rx="3" fill={c1} opacity="0.7" />
                  <rect x="28" y="6" width="48" height="36" rx="3" fill={c2} opacity="0.5" />
                  <circle cx="52" cy="24" r="8" fill={c3} opacity="0.8" />
                  <rect x="32" y="34" width="40" height="4" rx="2" fill={c1} opacity="0.6" />
                </svg>
                <span className={`${SETTINGS_META_TEXT} ${isSelected ? 'font-semibold' : 'font-medium'} truncate w-full text-center`} style={{ color: 'var(--lobster-text-primary)' }}>
                  {i18nService.t('theme-name-' + t.meta.id) || t.meta.name}
                </span>
              </button>
            );
          };
          return (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3">
              {allThemes.map(renderTile)}
            </div>
          );
        })()}

        <SkinSettingsSection onStartAiSkin={onStartAiSkin} />

        <div className="mt-5 divide-y divide-border rounded-xl border border-border bg-surface">
          <div className="px-4 py-3">
            <FontSizeSettingRow
              id="ui-font-size"
              title={i18nService.t('uiFontSize')}
              description={i18nService.t('uiFontSizeDescription')}
              value={uiFontSize}
              defaultValue={FontPreferences.UiFontSizeDefault}
              min={FontPreferences.UiFontSizeMin}
              max={FontPreferences.UiFontSizeMax}
              onChange={handleUiFontSizeChange}
              onCommit={(val) => flushPendingFontSizes({ uiFontSize: val })}
            />
          </div>
          <div className="px-4 py-3">
            <FontSizeSettingRow
              id="code-font-size"
              title={i18nService.t('codeFontSize')}
              description={i18nService.t('codeFontSizeDescription')}
              value={codeFontSize}
              defaultValue={FontPreferences.CodeFontSizeDefault}
              min={FontPreferences.CodeFontSizeMin}
              max={FontPreferences.CodeFontSizeMax}
              onChange={handleCodeFontSizeChange}
              onCommit={(val) => flushPendingFontSizes({ codeFontSize: val })}
            />
          </div>
          <div className="px-4 py-2.5">
            <p className={`${SETTINGS_META_TEXT} text-secondary/80`}>
              {i18nService
                .t('fontSizeWindowZoomHint')
                .replace(/\{mod\}/g, window.electron?.platform === 'darwin' ? '⌘' : 'Ctrl')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );

  const handleToggleAutoLaunch = async () => {
    if (isUpdatingAutoLaunch) return;
    const next = !autoLaunch;
    setIsUpdatingAutoLaunch(true);
    try {
      console.log(`[Renderer][Settings] updating auto-launch setting: requested=${next}`);
      const result = await window.electron.autoLaunch.set(next);
      console.log(
        `[Renderer][Settings] auto-launch update result: success=${result.success}, enabled=${result.enabled ?? 'unknown'}, error=${result.error ?? 'none'}`,
      );
      if (result.success) {
        const previous = autoLaunch;
        const actualEnabled = result.enabled ?? next;
        setAutoLaunchState(actualEnabled);
        reportGeneralSettingChanged('autoLaunch', actualEnabled, previous);
      } else {
        if (typeof result.enabled === 'boolean') {
          setAutoLaunchState(result.enabled);
        }
        setError(getAutoLaunchErrorMessage(result.errorCode));
      }
    } catch (err) {
      console.error('Failed to set auto-launch:', err);
      setError(i18nService.t('autoLaunchUpdateFailed'));
    } finally {
      setIsUpdatingAutoLaunch(false);
    }
  };

  useEffect(() => {
    let current = true;
    const unsubscribe = window.electron.remote.onChanged(state => {
      if (typeof state.keepAwakeEnabled === 'boolean') {
        current = false;
        setPreventSleepState(state.keepAwakeEnabled);
      }
    });
    void window.electron.preventSleep.get().then(({ enabled }) => {
      if (current) setPreventSleepState(enabled);
    }).catch(err => console.error('Failed to load prevent-sleep setting:', err));
    return () => { current = false; unsubscribe(); };
  }, []);

  const handleTogglePreventSleep = async () => {
    if (isUpdatingPreventSleep) return;
    const next = !preventSleep;
    setIsUpdatingPreventSleep(true);
    try {
      const result = await window.electron.preventSleep.set(next);
      if (result.success) {
        const previous = preventSleep;
        setPreventSleepState(next);
        reportGeneralSettingChanged('preventSleep', next, previous);
      } else {
        setError(result.error || 'Failed to update prevent-sleep setting');
      }
    } catch (err) {
      console.error('Failed to set prevent-sleep:', err);
      setError('Failed to update prevent-sleep setting');
    } finally {
      setIsUpdatingPreventSleep(false);
    }
  };

  const handleToggleQuitConfirmation = async () => {
    if (isUpdatingQuitConfirmation) return;
    const next = !quitConfirmation;
    setIsUpdatingQuitConfirmation(true);
    try {
      const result = await window.electron.quitConfirmation.set(next);
      if (result.success) {
        const previous = quitConfirmation;
        setQuitConfirmationState(next);
        reportGeneralSettingChanged('quitConfirmation', next, previous);
      } else {
        setError(i18nService.t('quitConfirmationUpdateFailed'));
      }
    } catch (err) {
      console.error('Failed to set quit-confirmation:', err);
      setError(i18nService.t('quitConfirmationUpdateFailed'));
    } finally {
      setIsUpdatingQuitConfirmation(false);
    }
  };

  const renderTabContent = () => {
    switch(activeTab) {
      case SettingsTabId.RemoteDevices:
        return <RemoteDeviceSettings onLogin={onShowLogin} loginAllowed={enterpriseConfig?.ui?.login !== 'hide'} />;
      case SettingsTabId.Experimental:
        return (
          <div className="space-y-8">
            <DecisionModelExperimentalSettings onRegisterDirtyGuard={registerDirtyGuard} />
          </div>
        );
      case SettingsTabId.General:
        return (
          <GeneralSettingsSection
            language={language}
            onLanguageChange={(nextLanguage) => {
              void handleLanguageChange(nextLanguage);
            }}
            artifactAutoPreviewEnabled={artifactAutoPreviewEnabled}
            onToggleArtifactAutoPreview={() => {
              void handleToggleArtifactAutoPreview();
            }}
            taskCompletionNotificationMode={taskCompletionNotificationMode}
            onTaskCompletionNotificationModeChange={(nextMode) => {
              void handleTaskCompletionNotificationModeChange(nextMode);
            }}
            attentionNotificationsEnabled={permissionNotificationsEnabled || questionNotificationsEnabled}
            onToggleAttentionNotifications={() => {
              void handleToggleAttentionNotifications();
            }}
            autoLaunch={autoLaunch}
            isUpdatingAutoLaunch={isUpdatingAutoLaunch}
            onToggleAutoLaunch={handleToggleAutoLaunch}
            preventSleep={preventSleep}
            isUpdatingPreventSleep={isUpdatingPreventSleep}
            onTogglePreventSleep={handleTogglePreventSleep}
            quitConfirmation={quitConfirmation}
            isUpdatingQuitConfirmation={isUpdatingQuitConfirmation}
            onToggleQuitConfirmation={handleToggleQuitConfirmation}
            useSystemProxy={useSystemProxy}
            isUpdatingUseSystemProxy={isUpdatingUseSystemProxy}
            onToggleUseSystemProxy={handleToggleUseSystemProxy}
          />
        );

      case SettingsTabId.DataPrivacy:
        return (
          <DataPrivacySettingsSection
            showCloudSync={showCloudSync}
            onLogin={onShowLogin}
            loginAllowed={enterpriseConfig?.ui?.login !== 'hide'}
            onOpenDeviceManagement={sidebarTabs.some(tab => tab.key === SettingsTabId.RemoteDevices)
              ? () => handleTabChange(SettingsTabId.RemoteDevices) : undefined}
            tempStorageUsageBytes={tempStorageUsageBytes}
            tempStorageCleanableBytes={tempStorageCleanableBytes}
            tempStorageCleanResult={tempStorageCleanResult}
            isLoadingTempCleanPreview={isLoadingTempCleanPreview}
            isCleaningTempStorage={isCleaningTempStorage}
            formatSize={formatBackupSize}
            onOpenTempCleanConfirm={() => {
              void handleOpenTempCleanConfirm();
            }}
            dataBackupResult={dataMigration.backupResult}
            lastRestoreResult={dataMigration.lastRestoreResult}
            pluginInstallOutcomes={dataMigration.pluginInstallOutcomes}
            isBackingUpData={dataMigration.isBackingUp}
            isRestoringData={dataMigration.isRestoring}
            isPreviewingData={dataMigration.isPreviewing}
            isReinstallingPlugins={dataMigration.isReinstallingPlugins}
            onRevealDataBackup={() => {
              void dataMigration.revealBackupResult();
            }}
            onRevealRollback={() => {
              void dataMigration.revealRollbackPath();
            }}
            onReinstallPlugins={() => {
              void dataMigration.reinstallMissingPlugins();
            }}
            onDismissRestoreResult={dataMigration.dismissLastRestoreResult}
            onDataBackup={() => {
              void dataMigration.runBackup();
            }}
            onOpenDataRestoreConfirm={() => {
              void dataMigration.startRestoreFlow();
            }}
            usageAnalyticsEnabled={usageAnalyticsEnabled}
            onToggleUsageAnalytics={() => {
              void handleToggleUsageAnalytics();
            }}
          />
        );

      case 'appearance':
        return renderAppearanceSettings();

      case 'desktopCompanion':
        return <DesktopCompanionSettings />;

      case SettingsTabId.Email:
        return <EmailSkillConfig onRegisterDirtyGuard={registerDirtyGuard} />;

      case 'coworkAgentEngine':
        return (
          <div className="space-y-8 pb-2">
            {isOpenClawAgentEngine && (
              <>
                <section className="space-y-3">
                  <h4 className={`${SETTINGS_SECTION_TITLE_TEXT} font-semibold text-foreground`}>
                    {i18nService.t('openClawRuntimeStatusTitle')}
                  </h4>

                  <div className="rounded-xl border border-border bg-surface p-4">
                    <div className="flex items-start gap-3.5">
                      <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${openClawStatusTone.iconClassName}`}>
                        <OpenClawStatusIcon className={`h-5 w-5 ${openClawStatusTone.spinIcon ? 'animate-spin' : ''}`} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-3">
                          <div className={`min-w-0 ${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {resolveOpenClawStatusText(openClawEngineStatus)}
                          </div>
                          <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${openClawStatusTone.badgeClassName}`}>
                            <span className={`h-1.5 w-1.5 rounded-full ${openClawStatusTone.badgeDotClassName} ${openClawStatusTone.inProgress ? 'animate-pulse' : ''}`} />
                            {i18nService.t(openClawStatusTone.badgeLabelKey)}
                          </span>
                        </div>

                        {openClawGatewayHttpUrl ? (
                          <div className="mt-3 flex max-w-full items-center gap-2 rounded-lg border border-border-subtle bg-surface-raised/60 p-1.5">
                            <span className={`shrink-0 rounded-md bg-background px-2 py-1 ${SETTINGS_META_TEXT} font-medium text-secondary`}>
                              {i18nService.t('openClawGatewayAddress')}
                            </span>
                            <code
                              className="min-w-0 flex-1 select-all truncate px-1 font-mono text-[13px] leading-6 text-foreground"
                              title={openClawGatewayHttpUrl}
                            >
                              {openClawGatewayHttpUrl}
                            </code>
                            <button
                              type="button"
                              onClick={handleCopyOpenClawGatewayUrl}
                              title={openClawGatewayCopied ? i18nService.t('copied') : i18nService.t('copyToClipboard')}
                              aria-label={openClawGatewayCopied ? i18nService.t('copied') : i18nService.t('copyToClipboard')}
                              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-secondary transition-colors hover:bg-background hover:text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
                            >
                              {openClawGatewayCopied
                                ? <CheckCircleIcon className="h-4 w-4 text-foreground" />
                                : <MessageCopyIcon className="h-4 w-4" />}
                            </button>
                          </div>
                        ) : (
                          <p className={`mt-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                            {resolveOpenClawStatusDescription(openClawEngineStatus)}
                          </p>
                        )}

                        {openClawStatusTone.inProgress && openClawProgressPercent !== null && (
                          <div className="mt-3 space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                              <span className="text-secondary">{i18nService.t('openClawStartupProgressLabel')}</span>
                              <span className="font-medium tabular-nums text-foreground">{openClawProgressPercent}%</span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-surface-raised">
                              <div
                                className={`h-full rounded-full transition-all ${openClawStatusTone.progressClassName}`}
                                style={{ width: `${openClawProgressPercent}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="space-y-3">
                  <h4 className={`${SETTINGS_SECTION_TITLE_TEXT} font-semibold text-foreground`}>
                    {i18nService.t('openClawBackgroundRuntimeTitle')}
                  </h4>

                  <div className="rounded-xl border border-border bg-surface p-4">
                    <div className="flex items-start gap-3.5">
                      <span
                        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
                          openClawHeartbeatEnabled
                            ? 'bg-surface-raised text-foreground'
                            : 'bg-surface-raised text-secondary'
                        }`}
                      >
                        <SignalIcon className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-3">
                          <h4 className={`min-w-0 ${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {i18nService.t('openClawHeartbeatEnabled')}
                          </h4>
                          <SettingsSwitch
                            checked={openClawHeartbeatEnabled}
                            label={i18nService.t('openClawHeartbeatEnabled')}
                            onClick={() => {
                              void handleToggleOpenClawBackgroundOption(
                                'openClawHeartbeatEnabled',
                                openClawHeartbeatEnabled,
                                setOpenClawHeartbeatEnabled,
                              );
                            }}
                          />
                        </div>
                        <p className={`mt-1.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                          {i18nService.t('openClawHeartbeatEnabledDescription')}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-surface p-4">
                    <div className="flex items-start gap-3.5">
                      <span
                        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
                          openClawSkillReviewEnabled
                            ? 'bg-surface-raised text-foreground'
                            : 'bg-surface-raised text-secondary'
                        }`}
                      >
                        <ArrowPathRoundedSquareIcon className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-3">
                          <h4 className={`min-w-0 ${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {i18nService.t('openClawSkillReviewEnabled')}
                          </h4>
                          <SettingsSwitch
                            checked={openClawSkillReviewEnabled}
                            label={i18nService.t('openClawSkillReviewEnabled')}
                            onClick={() => {
                              void handleToggleOpenClawBackgroundOption(
                                'openClawSkillReviewEnabled',
                                openClawSkillReviewEnabled,
                                setOpenClawSkillReviewEnabled,
                              );
                            }}
                          />
                        </div>
                        <p className={`mt-1.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                          {i18nService.t('openClawSkillReviewEnabledDescription')}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border bg-surface p-4">
                    <div className="flex items-start gap-3.5">
                      <span
                        className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
                          openClawMemoryFlushEnabled
                            ? 'bg-surface-raised text-foreground'
                            : 'bg-surface-raised text-secondary'
                        }`}
                      >
                        <BrainIcon className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-3">
                          <h4 className={`min-w-0 ${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {i18nService.t('openClawMemoryFlushEnabled')}
                          </h4>
                          <SettingsSwitch
                            checked={openClawMemoryFlushEnabled}
                            label={i18nService.t('openClawMemoryFlushEnabled')}
                            onClick={() => {
                              void handleToggleOpenClawBackgroundOption(
                                'openClawMemoryFlushEnabled',
                                openClawMemoryFlushEnabled,
                                setOpenClawMemoryFlushEnabled,
                              );
                            }}
                          />
                        </div>
                        <p className={`mt-1.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                          {i18nService.t('openClawMemoryFlushEnabledDescription')}
                        </p>
                      </div>
                    </div>
                  </div>
                </section>

                <section className="space-y-3">
                  <h4 className={`${SETTINGS_SECTION_TITLE_TEXT} font-semibold text-foreground`}>
                    {i18nService.t('openClawMaintenanceTitle')}
                  </h4>

                  <div className="overflow-hidden rounded-xl border border-border bg-surface divide-y divide-border">
                    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-foreground">
                          <WrenchScrewdriverIcon className="h-[18px] w-[18px]" />
                        </span>
                        <div className="min-w-0">
                          <div className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {i18nService.t('openClawRepairGatewayStateTitle')}
                          </div>
                          <div className={`mt-0.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                            {i18nService.t('openClawRepairGatewayStateDesc')}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowOpenClawRepairConfirm(true)}
                        disabled={isRepairingOpenClaw}
                        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 self-start rounded-lg border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98] sm:self-auto"
                      >
                        {isRepairingOpenClaw && (
                          <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
                        )}
                        {isRepairingOpenClaw
                          ? i18nService.t('openClawRepairRunning')
                          : i18nService.t('openClawRepairConfirmAction')}
                      </button>
                    </div>

                    {dataMigration.backupResult && (
                      <div className={`flex flex-col gap-3 p-4 ${SETTINGS_ITEM_TITLE_TEXT} sm:flex-row sm:items-center sm:justify-between`}>
                        <div className="min-w-0 space-y-1">
                          <div className="font-medium text-foreground">
                            {i18nService.t('openClawDataBackupSavedTitle')}
                          </div>
                          <div className="break-all font-mono text-xs leading-5 text-secondary">
                            {dataMigration.backupResult.path}
                          </div>
                          {formatBackupSize(dataMigration.backupResult.sizeBytes) && (
                            <div className="text-xs text-secondary">
                              {i18nService.t('openClawDataBackupSize')}: {formatBackupSize(dataMigration.backupResult.sizeBytes)}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => { void dataMigration.revealBackupResult(); }}
                          className="inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised active:scale-[0.98]"
                        >
                          {i18nService.t('showInFolder')}
                        </button>
                      </div>
                    )}

                    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-foreground">
                          <ArchiveBoxIcon className="h-[18px] w-[18px]" />
                        </span>
                        <div className="min-w-0">
                          <div className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {i18nService.t('openClawDataBackupTitle')}
                          </div>
                          <div className={`mt-0.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                            {i18nService.t('openClawDataBackupDesc')}
                          </div>
                        </div>
                      </div>
                      <ManualDataMigrationAction
                        onClick={() => { void dataMigration.runBackup(); }}
                        disabled={dataMigration.isBusy || dataMigration.isPreviewing}
                      >
                        {dataMigration.isBackingUp && (
                          <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
                        )}
                        {dataMigration.isBackingUp
                          ? i18nService.t('openClawDataBackupRunning')
                          : i18nService.t('openClawDataBackupAction')}
                      </ManualDataMigrationAction>
                    </div>

                    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-foreground">
                          <ArrowPathRoundedSquareIcon className="h-[18px] w-[18px]" />
                        </span>
                        <div className="min-w-0">
                          <div className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {i18nService.t('openClawDataMigrationTitle')}
                          </div>
                          <div className={`mt-0.5 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                            {i18nService.t('openClawDataMigrationDesc')}
                          </div>
                        </div>
                      </div>
                      <ManualDataMigrationAction
                        onClick={() => { void dataMigration.startRestoreFlow(); }}
                        disabled={dataMigration.isBusy || dataMigration.isPreviewing}
                      >
                        {dataMigration.isRestoring && (
                          <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" />
                        )}
                        {dataMigration.isRestoring
                          ? i18nService.t('openClawDataMigrationRunning')
                          : i18nService.t('openClawDataMigrationAction')}
                      </ManualDataMigrationAction>
                    </div>
                  </div>
                </section>

                {openClawRepairResult && (
                  <div className={`rounded-lg border px-3 py-3 text-sm ${openClawRepairResult.success
                    ? 'border-green-200 bg-green-50 text-green-700 dark:border-green-900/60 dark:bg-green-950/30 dark:text-green-300'
                    : 'border-red-300 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300'}`}
                  >
                    <div className="font-medium">
                      {resolveOpenClawRepairMessage(openClawRepairResult)}
                    </div>
                    {openClawRepairResult.backupPath && (
                      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0 text-xs opacity-90">
                          <span>{i18nService.t('openClawRepairBackupPath')}: </span>
                          <span className="font-mono break-all">{openClawRepairResult.backupPath}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => { void handleRevealOpenClawRepairBackup(); }}
                          className="inline-flex shrink-0 items-center justify-center rounded-lg border border-current/30 px-2.5 py-1 text-xs font-medium transition-colors hover:bg-current/10"
                        >
                          {i18nService.t('showInFolder')}
                        </button>
                      </div>
                    )}
                    {!openClawRepairResult.success && (
                      <div className="mt-3">
                        <button
                          type="button"
                          onClick={() => { void coworkService.restartOpenClawGateway(); }}
                          className="inline-flex items-center justify-center rounded-lg border border-current/30 px-2.5 py-1 text-xs font-medium transition-colors hover:bg-current/10"
                        >
                          {i18nService.t('coworkOpenClawRestartGateway')}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        );

      case 'coworkMemory':
        return (
          <MemorySettings
            initialAgentId={initialMemoryAgentId}
            initialAgentRequestId={initialTabRequestId}
            memoryEnabled={coworkMemoryEnabled}
            onMemoryEnabledChange={handleToggleCoworkMemoryEnabled}
            onError={setError}
            onEntryChanged={reportMemoryEntryChanged}
          />
        );

      case 'browserWebAccess':
        return (
          <BrowserWebAccessSettings
            value={browserWebAccess}
            onCommit={handleCommitBrowserWebAccess}
            onRegisterDirtyGuard={registerDirtyGuard}
          />
        );

      case 'model':
        return (
          <ModelSettingsSection
            providers={providers}
            activeProvider={activeProvider}
            visibleProviders={visibleProviders}
            showApiKey={showApiKey}
            setShowApiKey={setShowApiKey}
            isImportingProviders={isImportingProviders}
            isExportingProviders={isExportingProviders}
            minimaxIsOAuthMode={minimaxIsOAuthMode}
            openaiIsOAuthMode={openaiIsOAuthMode}
            isBaseUrlLocked={isBaseUrlLocked}
            minimaxOAuthPhase={minimaxOAuthPhase}
            minimaxOAuthRegion={minimaxOAuthRegion}
            setMinimaxOAuthRegion={setMinimaxOAuthRegion}
            setMinimaxOAuthPhase={setMinimaxOAuthPhase}
            openaiOAuthPhase={openaiOAuthPhase}
            setOpenaiOAuthPhase={setOpenaiOAuthPhase}
            openaiOAuthStatus={openaiOAuthStatus}
            xaiIsOAuthMode={xaiIsOAuthMode}
            xaiOAuthPhase={xaiOAuthPhase}
            setXaiOAuthPhase={setXaiOAuthPhase}
            xaiOAuthStatus={xaiOAuthStatus}
            copilotAuthStatus={copilotAuthStatus}
            copilotUserCode={copilotUserCode}
            copilotVerificationUri={copilotVerificationUri}
            copilotGithubUser={copilotGithubUser}
            copilotError={copilotError}
            isTesting={isTesting}
            testResult={testResult}
            isTestResultModalOpen={isTestResultModalOpen}
            setIsTestResultModalOpen={setIsTestResultModalOpen}
            importInputRef={importInputRef}
            handleImportProvidersClick={handleImportProvidersClick}
            handleExportProviders={providerTransfer.openExport}
            handleImportProviders={providerTransfer.readImport}
            handleProviderChange={handleProviderChange}
            toggleProviderEnabled={toggleProviderEnabled}
            handleAddCustomProvider={handleAddCustomProvider}
            handleDeleteCustomProvider={handleDeleteCustomProvider}
            handleProviderConfigChange={handleProviderConfigChange}
            setProviders={setProviders}
            handleMiniMaxDeviceLogin={handleMiniMaxDeviceLogin}
            handleCancelMiniMaxLogin={handleCancelMiniMaxLogin}
            handleMiniMaxOAuthLogout={handleMiniMaxOAuthLogout}
            handleOpenAIOAuthLogin={handleOpenAIOAuthLogin}
            handleCancelOpenAIOAuthLogin={handleCancelOpenAIOAuthLogin}
            handleOpenAIOAuthLogout={handleOpenAIOAuthLogout}
            handleXaiOAuthLogin={handleXaiOAuthLogin}
            handleCancelXaiOAuthLogin={handleCancelXaiOAuthLogin}
            handleXaiOAuthLogout={handleXaiOAuthLogout}
            handleCopilotSignIn={handleCopilotSignIn}
            handleCopilotSignOut={handleCopilotSignOut}
            handleCopilotCancelAuth={handleCopilotCancelAuth}
            handleTestConnection={handleTestConnection}
            isFetchingModels={modelDiscovery.isFetching}
            fetchModelsError={modelDiscovery.error}
            onClearFetchModelsError={modelDiscovery.clearError}
            handleFetchModels={handleFetchModels}
            handleAddModel={() => handleAddModel()}
            handleEditModel={handleEditModel}
            handleDeleteModel={handleDeleteModel}
            connectionFormStatus={resolvedConnectionFormStatus}
            isConnectionDirty={isActiveProviderConnectionDirty}
            connectionSaveError={connectionSaveError}
            onSaveConnection={handleSaveProviderConnection}
            onDiscardConnection={handleDiscardProviderConnection}
          />
        );

      case 'shortcuts':
        return (
          <div className="space-y-4">
            <div className="relative">
              <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-secondary" />
              <input
                value={shortcutSearchQuery}
                onChange={(event) => setShortcutSearchQuery(event.target.value)}
                placeholder={i18nService.t('shortcutSearchPlaceholder')}
                className="h-9 w-full rounded-xl border border-border bg-surface pl-9 pr-3 text-xs text-foreground outline-none transition-colors placeholder:text-secondary/70 focus:border-primary focus:ring-1 focus:ring-primary/25"
              />
            </div>
            <p className="text-xs leading-5 text-secondary">
              {i18nService.t('shortcutScopeHint')}
            </p>
            <div className="overflow-hidden rounded-xl border border-border bg-surface">
              {filteredShortcutGroups.length > 0 ? filteredShortcutGroups.map((group, groupIndex) => (
                <div key={group.titleKey}>
                  <div className={`border-border-subtle bg-surface-raised/60 px-4 py-2 text-xs font-medium uppercase tracking-wide text-secondary ${
                    groupIndex === 0 ? '' : 'border-t'
                  }`}>
                    {i18nService.t(group.titleKey)}
                  </div>
                  {group.commands.map((command, commandIndex) => {
                    const value = shortcutBindings[command.key] ?? '';
                    const isQuickPanel = command.key === SettingsShortcutAction.QuickPanel;
                    const commandLabel = getShortcutCommandText(command, 'labelKey');
                    return (
                      <div
                        key={command.key}
                        className={`group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 ${
                          commandIndex === 0 ? '' : 'border-t border-border-subtle'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className={`truncate ${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                            {commandLabel}
                          </div>
                          <div className={`mt-0.5 line-clamp-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                            {getShortcutCommandText(command, 'descriptionKey')}
                          </div>
                          {!isQuickPanel && isWindowZoomShortcut(value, { isMac: isMacPlatform }) && (
                            <p className="mt-1 text-xs text-red-500">{i18nService.t('shortcutReservedForZoom')}</p>
                          )}
                          {isQuickPanel && (companionLoadError || companionState?.shortcutUnavailable) && (
                            <p role="alert" className="mt-1 text-xs text-red-500">
                              {i18nService.t(companionLoadError ? 'desktopCompanionRequestFailed' : 'desktopCompanionShortcutUnavailable')}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          {command.inputType === 'send' ? (
                            <SendShortcutSelect
                              value={value}
                              onChange={(nextValue) => { void handleShortcutChange(command.key, nextValue); }}
                            />
                          ) : (
                            <ShortcutRecorder
                              value={value}
                              label={commandLabel}
                              global={isQuickPanel}
                              disabled={isUpdatingShortcut || (isQuickPanel && !companionState)}
                              onChange={(nextValue) => { void handleShortcutChange(command.key, nextValue); }}
                            />
                          )}
                          {value ? (
                            <button
                              type="button"
                              onClick={() => { void handleShortcutChange(command.key, ''); }}
                              disabled={isUpdatingShortcut || (isQuickPanel && !companionState)}
                              title={i18nService.t('shortcutClear')}
                              aria-label={i18nService.t('shortcutClear')}
                              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
                            >
                              <TrashIcon className="h-3.5 w-3.5" />
                            </button>
                          ) : (
                            <span className="h-6 w-6 shrink-0" aria-hidden="true" />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )) : (
                <div className={`px-4 py-8 text-center ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                  {i18nService.t('shortcutNoResults')}
                </div>
              )}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleResetShortcuts}
                className="rounded-xl bg-surface-raised px-4 py-2 text-xs font-medium text-foreground transition-colors hover:bg-border/60"
              >
                {i18nService.t('shortcutResetAll')}
              </button>
            </div>
          </div>
        );

      case 'im':
        return (
          <IMSettings
            onRegisterDirtyGuard={registerDirtyGuard}
            requestNavigation={requestGuardedAction}
          />
        );

      case 'plugins':
        return <DshPluginEcosystemView openComputerUse={openComputerUse} />;

      case 'help':
        return (
          <HelpFeedbackSettings
            contactEmail={ABOUT_CONTACT_EMAIL}
            userManualUrl={ABOUT_USER_MANUAL_URL}
            userCommunityUrl={ABOUT_USER_COMMUNITY_URL}
            emailCopied={emailCopied}
            onOpenFeedback={() => setFeedbackOpen(true)}
            onCopyContactEmail={handleCopyContactEmail}
            onOpenUserManual={handleOpenUserManual}
            onOpenUserCommunity={handleOpenUserCommunity}
          />
        );

      case 'about':
        return (
          <div className="flex min-h-full flex-col items-center pt-6 pb-3">
            {/* Logo & App Name */}
            <img
              src="logo.png"
              alt="LobsterAI"
              className="w-16 h-16 mb-3 cursor-pointer select-none"
              onClick={(e) => {
                if (!e.altKey || !e.shiftKey) return;

                const next = logoClickCount + 1;
                setLogoClickCount(next);
                if (next >= 10 && !testModeUnlocked) {
                  setTestModeUnlocked(true);
                }
              }}
            />
            <h3 className="text-lg font-semibold text-foreground">LobsterAI</h3>
            <span className="text-xs text-secondary mt-1">v{appVersion}</span>

            {/* Info Card */}
            <div className="w-full mt-8 divide-y divide-border rounded-xl border border-border overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
                <span className={`shrink-0 ${SETTINGS_ITEM_TITLE_TEXT} text-foreground`}>{i18nService.t('aboutVersion')}</span>
                <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                  <span className={`${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>{appVersion}</span>
                  {!enterpriseConfig?.disableUpdate && (
                  <button
                    type="button"
                    disabled={updateCheckStatus === 'checking' || updateCheckStatus === 'downloading'}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleCheckUpdate();
                    }}
                    className="text-xs px-2 py-0.5 rounded-md border border-border text-secondary hover:text-foreground hover:bg-surface-raised transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {updateButtonLabel}
                  </button>
                  )}
                  {enterpriseConfig?.disableUpdate && (
                  <span className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {i18nService.t('settings.enterprise.managed')}
                  </span>
                  )}
                </div>
              </div>
              {showOpenSourceEntries && <AboutOpenSourceRows onAction={reportAboutOpenSourceAction} />}
              {testModeUnlocked && (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
                  <span className={`shrink-0 ${SETTINGS_ITEM_TITLE_TEXT} text-foreground`}>{i18nService.t('testMode')}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={testMode}
                    onClick={() => { void handleToggleTestMode(); }}
                    className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors ${
                      testMode ? 'bg-primary' : 'bg-gray-300 dark:bg-gray-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        testMode ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              )}
            </div>

            {showOpenSourceEntries && <AboutOpenSourceStarPrompt onAction={reportAboutOpenSourceAction} />}

            {/* Footer */}
            <div className="mt-auto w-full pt-14 pb-2 flex flex-col items-center">
              <div className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleOpenServiceTerms();
                  }}
                  className="bg-transparent border-none appearance-none px-1.5 py-0.5 -mx-1.5 -my-0.5 rounded-md cursor-pointer hover:text-foreground transition-colors"
                >
                  {i18nService.t('aboutServiceTerms')}
                </button>
                <span className="text-xs opacity-40">|</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleExportLogs();
                  }}
                  disabled={isExportingLogs}
                  className="bg-transparent border-none appearance-none px-1.5 py-0.5 -mx-1.5 -my-0.5 rounded-md cursor-pointer hover:text-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isExportingLogs ? i18nService.t('aboutExportingLogs') : i18nService.t('aboutExportLogs')}
                </button>
              </div>

              {showOpenSourceEntries && (
                <AboutEngineAcknowledgement onAction={reportAboutOpenSourceAction} />
              )}

              <p className={`${showOpenSourceEntries ? 'mt-4' : 'mt-5'} text-center text-xs text-secondary`}>
                {i18nService.t('copyrightHolder')}
              </p>
              <p className="mt-1 text-center text-xs text-secondary">
                Copyright &copy; {new Date().getFullYear()} NetEase Youdao. All Rights Reserved.
              </p>
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <Modal
      onClose={guardedClose}
      onEscape={handleEscape}
      overlayClassName="fixed inset-0 z-50 modal-backdrop flex items-center justify-center p-3 sm:p-4"
      className="w-[calc(100vw-1.5rem)] min-w-0 sm:w-[85vw] max-w-[1200px]"
    >
      <SkinPresentationScope
        enabled
        data-skin-settings="true"
        className="relative flex h-[min(90vh,calc(100vh-6rem))] w-full min-w-0 rounded-2xl border-border border shadow-modal overflow-hidden modal-content"
        onClick={handleSettingsClick}
      >
        {/* Left sidebar */}
        <div className="w-[220px] shrink-0 flex flex-col bg-surface-raised border-r border-border rounded-l-2xl overflow-y-auto">
          <div className="px-5 pt-5 pb-3">
            <h2 className={`${SETTINGS_PAGE_TITLE_TEXT} font-semibold text-foreground`}>{i18nService.t('settings')}</h2>
          </div>
          <nav className="flex flex-col gap-0.5 px-3 pb-4">
            {sidebarTabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleTabChange(tab.key)}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg ${SETTINGS_NAV_TEXT} font-medium transition-colors text-left ${
                  activeTab === tab.key
                    ? 'bg-[var(--lobster-sidebar-item-hover)] text-foreground'
                    : 'text-secondary hover:bg-[var(--lobster-sidebar-item-hover)] hover:text-foreground'
                }`}
              >
                <span className="shrink-0">{tab.icon}</span>
                <span className="min-w-0 flex-1 truncate">{tab.label}</span>
                {tab.key === SettingsTabId.DataPrivacy && hasDataPrivacySyncAttention && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                    role="status"
                    aria-label={i18nService.t('cloudSyncTabAttention')}
                    title={i18nService.t('cloudSyncTabAttention')}
                  />
                )}
              </button>
            ))}
          </nav>
        </div>

        {/* Right content */}
        <div className="relative flex-1 flex flex-col min-w-0 overflow-hidden bg-background rounded-r-2xl">
          {/* Content header */}
          <div className="flex justify-between items-center gap-3 px-6 pt-5 pb-3 shrink-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <h3 className={`min-w-0 truncate ${SETTINGS_PAGE_TITLE_TEXT} font-semibold text-foreground`}>{activeTabLabel}</h3>
              {activeTab === SettingsTabId.RemoteDevices && <RemoteDeviceHelp />}
            </div>
            <button
              onClick={guardedClose}
              aria-label={i18nService.t('close')}
              className="text-secondary hover:text-foreground p-1.5 hover:bg-surface-raised rounded-lg transition-colors"
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>

          {noticeMessage && (
            <div className="px-6">
              <ErrorMessage
                message={noticeMessage}
                onClose={() => setNoticeMessage(null)}
              />
            </div>
          )}

          {dataMigration.lastRestoreResult && activeTab !== SettingsTabId.DataPrivacy && (
            <div className="px-6 pt-2">
              <DataMigrationRestoreReportCard
                result={dataMigration.lastRestoreResult}
                isReinstallingPlugins={dataMigration.isReinstallingPlugins}
                pluginInstallOutcomes={dataMigration.pluginInstallOutcomes}
                onRevealRollback={() => {
                  void dataMigration.revealRollbackPath();
                }}
                onReinstallPlugins={() => {
                  void dataMigration.reinstallMissingPlugins();
                }}
                onDismiss={dataMigration.dismissLastRestoreResult}
              />
            </div>
          )}

          {error && (
            <div className="px-6">
              <ErrorMessage
                message={error}
                onClose={() => setError(null)}
              />
            </div>
          )}

          <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
            {/* Tab content */}
            <div
              ref={contentRef}
              className={`px-6 flex-1 min-h-0 ${
                activeTab === SettingsTabId.CoworkMemory
                  ? 'pt-2 pb-5 overflow-hidden'
                  : 'py-4 pb-6 overflow-y-auto'
              }`}
              style={{ scrollbarGutter: 'stable' }}
            >
              {renderTabContent()}
            </div>
          </div>

        </div>

        <UnsavedChangesConfirmDialog
          isOpen={pendingGuardedAction !== null}
          canSave={Boolean(dirtyGuardRef.current?.canSave)}
          isSaving={isSavingPendingGuard}
          errorMessage={pendingGuardError}
          onContinueEditing={handleCancelPendingGuard}
          onDiscard={handleDiscardPendingGuard}
          onSaveAndContinue={dirtyGuardRef.current?.save ? handleSavePendingGuard : undefined}
        />

        {showResetShortcutsConfirm && (
          <Modal
            onClose={() => setShowResetShortcutsConfirm(false)}
            onEscape={() => setShowResetShortcutsConfirm(false)}
            overlayClassName="fixed inset-0 z-[70] flex items-center justify-center bg-black/35 px-4"
            className="w-full max-w-[400px] rounded-2xl border border-border bg-background p-5 shadow-modal"
          >
            <h3 className="text-base font-semibold text-foreground">
              {i18nService.t('shortcutResetConfirmTitle')}
            </h3>
            <p className={`mt-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
              {i18nService.t('shortcutResetConfirmDesc')}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowResetShortcutsConfirm(false)}
                className={SETTINGS_ACTION_BUTTON_CLASS}
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => { void confirmResetShortcuts(); }}
                className={SETTINGS_PRIMARY_BUTTON_CLASS}
              >
                {i18nService.t('shortcutResetAll')}
              </button>
            </div>
          </Modal>
        )}

        {providerTransfer.dialog && (
          <ProviderTransferDialog
            state={providerTransfer.dialog}
            busy={providerTransfer.busy}
            onClose={providerTransfer.close}
            onSubmit={providerTransfer.submit}
          />
        )}

        {modelDiscovery.dialog && (
          <ModelDiscoveryDialog
            key={`${modelDiscovery.dialog.provider}-${modelDiscovery.dialog.openedAt}`}
            candidates={modelDiscovery.dialog.candidates}
            currentModels={providers[modelDiscovery.dialog.provider]?.models ?? []}
            onClose={modelDiscovery.closeDialog}
            onConfirm={modelDiscovery.applySelection}
            onManualAdd={(prefillModelId) => {
              modelDiscovery.closeDialog();
              handleAddModel(prefillModelId);
            }}
          />
        )}

        {(isAddingModel || isEditingModel) && (
          <ModelEditorDialog
            key={`${activeProvider}-${editingModelId ?? 'new'}-${isAddingModel ? 'add' : 'edit'}`}
            activeProvider={activeProvider}
            isAddingModel={isAddingModel}
            isEditingModel={isEditingModel}
            newModelName={newModelName}
            setNewModelName={setNewModelName}
            newModelId={newModelId}
            setNewModelId={setNewModelId}
            newModelSupportsImage={newModelSupportsImage}
            setNewModelSupportsImage={setNewModelSupportsImage}
            newModelSupportsThinking={newModelSupportsThinking}
            setNewModelSupportsThinking={setNewModelSupportsThinking}
            newModelContextWindow={newModelContextWindow}
            setNewModelContextWindow={setNewModelContextWindow}
            newModelMaxTokens={newModelMaxTokens}
            setNewModelMaxTokens={setNewModelMaxTokens}
            newModelCustomParams={newModelCustomParams}
            setNewModelCustomParams={setNewModelCustomParams}
            newModelThinkingLevelMap={newModelThinkingLevelMap}
            setNewModelThinkingLevelMap={setNewModelThinkingLevelMap}
            onTouchCapability={(capability) => {
              modelCapabilityTouchedRef.current[capability] = true;
            }}
            activeProviderConfig={providers[activeProvider]}
            modelFormError={modelFormError}
            setModelFormError={setModelFormError}
            handleSaveNewModel={handleSaveNewModel}
            handleCancelModelEdit={handleCancelModelEdit}
            handleModelDialogKeyDown={handleModelDialogKeyDown}
          />
        )}

        <DeleteProviderConfirmDialog
          pendingDeleteProvider={pendingDeleteProvider}
          providers={providers}
          onCancel={() => setPendingDeleteProvider(null)}
          onConfirm={confirmDeleteCustomProvider}
        />

          {showOpenClawRepairConfirm && (
            <div
              className="absolute inset-0 z-30 flex items-center justify-center bg-black/35 px-4 rounded-2xl"
              onClick={() => {
                if (!isRepairingOpenClaw) setShowOpenClawRepairConfirm(false);
              }}
            >
              <div
                className="bg-surface border-border border rounded-2xl shadow-xl w-full max-w-md"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-5 pt-5 pb-4 border-b border-border">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-foreground">
                      <WrenchScrewdriverIcon className="h-5 w-5" />
                    </span>
                    <h3 className="text-base font-semibold text-foreground">
                      {i18nService.t('openClawRepairConfirmTitle')}
                    </h3>
                  </div>
                </div>

                <div className="space-y-3 px-5 py-4 text-sm text-secondary">
                  <p>{i18nService.t('openClawRepairConfirmDesc')}</p>
                  <p>{i18nService.t('openClawRepairConfirmSafeDesc')}</p>
                </div>

                <div className="flex justify-end space-x-2 px-5 pb-5">
                  <button
                    type="button"
                    onClick={() => setShowOpenClawRepairConfirm(false)}
                    disabled={isRepairingOpenClaw}
                    className="px-3 py-1.5 text-sm text-foreground hover:bg-surface-raised rounded-xl border border-border disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
                  >
                    {i18nService.t('cancel')}
                  </button>
                  <button
                    type="button"
                    onClick={() => { void handleConfirmOpenClawRepair(); }}
                    disabled={isRepairingOpenClaw}
                    className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-sm text-action-foreground bg-action hover:bg-action-hover rounded-xl disabled:opacity-60 disabled:cursor-not-allowed transition-colors active:scale-[0.98]"
                  >
                    <WrenchScrewdriverIcon className="h-4 w-4" />
                    {isRepairingOpenClaw
                      ? i18nService.t('openClawRepairRunning')
                      : i18nService.t('openClawRepairConfirmAction')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {showTempCleanConfirm && (
            <div
              className="absolute inset-0 z-30 flex items-center justify-center bg-black/35 px-4 rounded-2xl"
              onClick={() => {
                if (!isCleaningTempStorage) setShowTempCleanConfirm(false);
              }}
            >
              <div
                className="bg-surface border-border border rounded-2xl shadow-xl w-full max-w-lg"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="px-5 pt-5 pb-4 border-b border-border">
                  <div className="flex items-center gap-3">
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-raised text-foreground">
                      <TrashIcon className="h-5 w-5" />
                    </span>
                    <h3 className="text-base font-semibold text-foreground">
                      {i18nService.t('coworkTempCleanDialogTitle')}
                    </h3>
                  </div>
                </div>

                <div className="space-y-3 px-5 py-4">
                  <p className="text-sm text-secondary">
                    {i18nService.t('coworkTempCleanDialogIntro')}
                  </p>
                  {tempCleanPreviewDirs.length === 0 ? (
                    <p className="rounded-xl border border-border px-3 py-3 text-sm text-secondary">
                      {i18nService.t('coworkTempCleanDialogEmpty')}
                    </p>
                  ) : (
                    <div className="max-h-64 overflow-y-auto rounded-xl border border-border divide-y divide-border">
                      {tempCleanPreviewDirs.map((dir) => {
                        const selectable = !dir.isActive && dir.cleanableFiles > 0;
                        return (
                          <label
                            key={dir.cwd}
                            className={`flex items-start gap-3 px-3 py-2.5 ${selectable ? 'cursor-pointer hover:bg-surface-raised' : 'opacity-60'}`}
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 accent-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600"
                              checked={Boolean(tempCleanSelection[dir.cwd]) && selectable}
                              disabled={!selectable || isCleaningTempStorage}
                              onChange={(e) => {
                                setTempCleanSelection(prev => ({ ...prev, [dir.cwd]: e.target.checked }));
                              }}
                            />
                            <span className="min-w-0 flex-1">
                              {dir.kind === CoworkTempDirKind.LegacySqliteBackup && (
                                <span className="mb-0.5 inline-flex items-center rounded bg-surface-raised px-1.5 py-0.5 text-[11px] font-medium text-secondary">
                                  {i18nService.t('coworkTempCleanDialogLegacyBackupTag')}
                                </span>
                              )}
                              <span className="block truncate text-sm text-foreground" title={dir.tempDir}>
                                {dir.tempDir}
                              </span>
                              <span className="mt-0.5 block text-xs text-secondary">
                                {dir.isActive
                                  ? i18nService.t('coworkTempCleanDialogActiveTag')
                                  : dir.cleanableFiles > 0
                                    ? i18nService.t('coworkTempCleanDialogPerDir')
                                        .replace('{size}', formatBackupSize(dir.cleanableBytes) || '0 B')
                                        .replace('{count}', String(dir.cleanableFiles))
                                    : i18nService.t('coworkTempCleanDialogProtectedOnly')}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                  <p className="text-xs text-secondary">
                    {i18nService.t('coworkTempCleanDialogProtectedNote')}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 px-5 pb-5">
                  <span className="text-sm text-secondary">
                    {i18nService.t('coworkTempCleanDialogTotal').replace(
                      '{size}',
                      formatBackupSize(tempCleanSelectedBytes) || '0 B',
                    )}
                  </span>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() => setShowTempCleanConfirm(false)}
                      disabled={isCleaningTempStorage}
                      className="px-3 py-1.5 text-sm text-foreground hover:bg-surface-raised rounded-xl border border-border disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
                    >
                      {i18nService.t('cancel')}
                    </button>
                    <button
                      type="button"
                      onClick={() => { void handleConfirmTempClean(); }}
                      disabled={isCleaningTempStorage || tempCleanSelectedDirs.length === 0}
                      className="inline-flex items-center justify-center gap-2 px-3 py-1.5 text-sm text-action-foreground bg-action hover:bg-action-hover rounded-xl disabled:opacity-60 disabled:cursor-not-allowed transition-colors active:scale-[0.98]"
                    >
                      {isCleaningTempStorage
                        ? <ArrowPathIcon className="h-4 w-4 animate-spin" />
                        : <TrashIcon className="h-4 w-4" />}
                      {isCleaningTempStorage
                        ? i18nService.t('coworkTempCleaning')
                        : i18nService.t('coworkTempCleanDialogConfirm')}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          <DataMigrationDialogs
            restorePreview={dataMigration.restorePreview}
            onCancelRestorePreview={dataMigration.cancelRestorePreview}
            onConfirmRestore={() => {
              void dataMigration.confirmRestore();
            }}
            isBackingUp={dataMigration.isBackingUp}
            isRestoring={dataMigration.isRestoring}
            progress={dataMigration.progress}
            formatSize={formatBackupSize}
          />

          {feedbackOpen && <FeedbackDialog onClose={() => setFeedbackOpen(false)} />}
      </SkinPresentationScope>
    </Modal>
  );
};

export default Settings;
