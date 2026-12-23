import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PhotoIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useRef, useState } from 'react';

import {
  buildThinkingConfigFromLevelMap,
  buildThinkingLevelMapFromLevels,
  DEFAULT_MANUAL_THINKING_LEVELS,
  findKimiK3ReservedCustomParamKeys,
  GEMINI_MODEL_THINKING_LEVELS,
  getCustomThinkingWireValueCount,
  getSupportedThinkingLevelsFromMap,
  ModelDiscoveryModality,
  ModelRuntimeProfile,
  ModelRuntimeProfileSource,
  ModelThinkingLevel,
  type ModelThinkingLevelMap,
  OpenClawApi,
  ORDERED_MODEL_THINKING_LEVELS,
  resolveModelRuntimeProfile,
  setThinkingLevelWireValue,
} from '../../../shared/providers';
import { isCustomProvider } from '../../config';
import { i18nService } from '../../services/i18n';
import { lookupModelMetadataForProvider } from '../../services/providerModelDiscovery';
import { getModelThinkingLevelLabel } from '../modelSelector/ModelThinkingMenu';
import {
  CONTEXT_WINDOW_PRESETS,
  getEffectiveApiFormat,
  parseContextWindowInput,
  type ProviderConfig,
  type ProviderType,
} from './modelProviderUtils';
import { SETTINGS_META_TEXT } from './settingsTypography';

export interface ModelEditorDialogProps {
  activeProvider: ProviderType;
  isAddingModel: boolean;
  isEditingModel: boolean;
  newModelName: string;
  setNewModelName: (v: string) => void;
  newModelId: string;
  setNewModelId: (v: string) => void;
  newModelSupportsImage: boolean;
  setNewModelSupportsImage: (v: boolean) => void;
  newModelSupportsThinking: boolean;
  setNewModelSupportsThinking: (v: boolean) => void;
  newModelContextWindow: string;
  setNewModelContextWindow: (v: string) => void;
  newModelMaxTokens: string;
  setNewModelMaxTokens: (v: string) => void;
  newModelCustomParams: string;
  setNewModelCustomParams: (v: string) => void;
  newModelThinkingLevelMap?: ModelThinkingLevelMap;
  setNewModelThinkingLevelMap?: (v: ModelThinkingLevelMap | undefined) => void;
  onTouchCapability?: (capability: 'image' | 'thinking') => void;
  activeProviderConfig: ProviderConfig;
  modelFormError: string | null;
  setModelFormError: (v: string | null) => void;
  handleSaveNewModel: () => void;
  handleCancelModelEdit: () => void;
  handleModelDialogKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

function getModelIdPlaceholder(provider: ProviderType): string {
  if (provider === 'ollama') return i18nService.t('ollamaModelNamePlaceholder');
  if (provider === 'lm-studio') return i18nService.t('lmStudioModelNamePlaceholder');
  return 'deepseek-chat';
}

function getManagedKimiK3CustomParamKeys(rawJson: string): string[] {
  const trimmed = rawJson.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [];
    }
    return findKimiK3ReservedCustomParamKeys(parsed as Record<string, unknown>);
  } catch {
    return [];
  }
}

const ModelEditorDialog: React.FC<ModelEditorDialogProps> = ({
  activeProvider,
  isAddingModel,
  isEditingModel,
  newModelName,
  setNewModelName,
  newModelId,
  setNewModelId,
  newModelSupportsImage,
  setNewModelSupportsImage,
  newModelSupportsThinking,
  setNewModelSupportsThinking,
  newModelContextWindow,
  setNewModelContextWindow,
  newModelMaxTokens,
  setNewModelMaxTokens,
  newModelCustomParams,
  setNewModelCustomParams,
  newModelThinkingLevelMap,
  setNewModelThinkingLevelMap,
  onTouchCapability,
  activeProviderConfig,
  modelFormError,
  setModelFormError,
  handleSaveNewModel,
  handleCancelModelEdit,
  handleModelDialogKeyDown,
}) => {
  const isOpen = isAddingModel || isEditingModel;
  const hasCustomParams = newModelCustomParams.trim().length > 0;
  const [advancedOpen, setAdvancedOpen] = useState(hasCustomParams);
  const [wireMappingOpen, setWireMappingOpen] = useState(false);
  const [editingWire, setEditingWire] = useState<{ level: ModelThinkingLevel; value: string } | null>(null);
  const [autoFilledNotice, setAutoFilledNotice] = useState(false);
  const touchedRef = useRef({
    image: false,
    thinking: false,
    thinkingLevels: false,
    contextWindow: false,
    maxTokens: false,
  });
  const wireReferenceMapRef = useRef<ModelThinkingLevelMap | undefined>(newModelThinkingLevelMap);
  const lookupSeqRef = useRef(0);

  // When adding a new model manually, look up known catalog/registry metadata
  // for the typed Model ID and auto-fill any fields the user has not touched.
  useEffect(() => {
    if (!isAddingModel) {
      setAutoFilledNotice(false);
      return;
    }
    const trimmed = newModelId.trim();
    if (!trimmed) {
      setAutoFilledNotice(false);
      return;
    }
    const seq = ++lookupSeqRef.current;
    const timer = window.setTimeout(() => {
      void lookupModelMetadataForProvider({
        provider: activeProvider,
        config: activeProviderConfig,
        modelId: trimmed,
      }).then((metadata) => {
        if (seq !== lookupSeqRef.current) return;
        if (!metadata) {
          setAutoFilledNotice(false);
          return;
        }
        let filledAny = false;
        if (!touchedRef.current.image && metadata.inputModalities !== undefined) {
          setNewModelSupportsImage(metadata.inputModalities.includes(ModelDiscoveryModality.Image));
          filledAny = true;
        }
        if (!touchedRef.current.thinking && metadata.reasoning !== undefined) {
          setNewModelSupportsThinking(metadata.reasoning === true);
          filledAny = true;
        }
        if (!touchedRef.current.contextWindow && metadata.contextWindow !== undefined) {
          setNewModelContextWindow(String(metadata.contextWindow));
          filledAny = true;
        }
        if (!touchedRef.current.maxTokens && metadata.maxTokens !== undefined) {
          setNewModelMaxTokens(String(metadata.maxTokens));
          filledAny = true;
        }
        if (!touchedRef.current.thinkingLevels && setNewModelThinkingLevelMap) {
          wireReferenceMapRef.current = metadata.thinkingLevelMap;
          setNewModelThinkingLevelMap(metadata.thinkingLevelMap);
        }
        setAutoFilledNotice(filledAny);
      });
    }, 200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeProvider,
    activeProviderConfig,
    isAddingModel,
    newModelId,
    setNewModelContextWindow,
    setNewModelMaxTokens,
    setNewModelSupportsImage,
    setNewModelSupportsThinking,
    setNewModelThinkingLevelMap,
  ]);

  if (!isOpen) {
    return null;
  }

  const effectiveApiFormat = getEffectiveApiFormat(activeProvider, activeProviderConfig.apiFormat);
  const usesKimiK3RuntimeProfile = resolveModelRuntimeProfile({
    source: isCustomProvider(activeProvider)
      ? ModelRuntimeProfileSource.Custom
      : ModelRuntimeProfileSource.BuiltIn,
    providerId: activeProvider,
    modelId: newModelId,
    api: effectiveApiFormat === 'openai'
      ? OpenClawApi.OpenAICompletions
      : effectiveApiFormat === 'gemini'
        ? OpenClawApi.GoogleGenerativeAI
        : OpenClawApi.AnthropicMessages,
  }) === ModelRuntimeProfile.MoonshotKimiK3;
  const kimiK3ManagedCustomParamKeys = usesKimiK3RuntimeProfile
    ? getManagedKimiK3CustomParamKeys(newModelCustomParams)
    : [];
  const parsedContextWindow = parseContextWindowInput(newModelContextWindow);
  const allowedThinkingLevels = effectiveApiFormat === 'gemini'
    ? GEMINI_MODEL_THINKING_LEVELS
    : ORDERED_MODEL_THINKING_LEVELS;
  const selectedThinkingLevels = getSupportedThinkingLevelsFromMap(newModelThinkingLevelMap)
    .filter((level) => allowedThinkingLevels.includes(level));
  const selectedThinkingSet = new Set(selectedThinkingLevels);
  const effectiveThinkingLevelMap = buildThinkingLevelMapFromLevels(
    selectedThinkingLevels,
    newModelThinkingLevelMap,
  );
  const hasSelectableThinkingConfig = Boolean(
    buildThinkingConfigFromLevelMap(effectiveThinkingLevelMap),
  );
  const canCustomizeThinkingWireValues = effectiveApiFormat !== 'gemini';
  const customThinkingWireCount = canCustomizeThinkingWireValues
    ? getCustomThinkingWireValueCount(effectiveThinkingLevelMap, selectedThinkingLevels)
    : 0;

  const toggleThinkingLevel = (level: ModelThinkingLevel) => {
    if (!setNewModelThinkingLevelMap) return;
    touchedRef.current.thinkingLevels = true;
    const isRemoving = selectedThinkingSet.has(level);
    if (isRemoving && editingWire?.level === level) {
      setEditingWire(null);
    }
    const nextLevels = isRemoving
      ? selectedThinkingLevels.filter((item) => item !== level)
      : allowedThinkingLevels.filter((item) => item === level || selectedThinkingSet.has(item));
    setNewModelThinkingLevelMap(
      buildThinkingLevelMapFromLevels(nextLevels, wireReferenceMapRef.current ?? newModelThinkingLevelMap),
    );
  };

  const applyStandardThinkingLevels = () => {
    if (!setNewModelThinkingLevelMap) return;
    touchedRef.current.thinkingLevels = true;
    const preset = DEFAULT_MANUAL_THINKING_LEVELS.filter((level) => allowedThinkingLevels.includes(level));
    setNewModelThinkingLevelMap(
      buildThinkingLevelMapFromLevels(preset, wireReferenceMapRef.current ?? newModelThinkingLevelMap),
    );
  };

  const clearThinkingLevels = () => {
    if (!setNewModelThinkingLevelMap) return;
    touchedRef.current.thinkingLevels = true;
    wireReferenceMapRef.current = undefined;
    setEditingWire(null);
    setWireMappingOpen(false);
    setNewModelThinkingLevelMap(undefined);
  };

  const handleThinkingWireValueChange = (level: ModelThinkingLevel, rawValue: string) => {
    if (!setNewModelThinkingLevelMap) return;
    touchedRef.current.thinkingLevels = true;
    setEditingWire({ level, value: rawValue });
    const nextMap = setThinkingLevelWireValue(effectiveThinkingLevelMap, level, rawValue);
    wireReferenceMapRef.current = setThinkingLevelWireValue(
      wireReferenceMapRef.current ?? nextMap,
      level,
      rawValue,
    );
    setNewModelThinkingLevelMap(nextMap);
  };

  const resetThinkingWireValues = () => {
    if (!setNewModelThinkingLevelMap) return;
    touchedRef.current.thinkingLevels = true;
    setEditingWire(null);
    const resetMap = buildThinkingLevelMapFromLevels(selectedThinkingLevels);
    wireReferenceMapRef.current = resetMap;
    setNewModelThinkingLevelMap(resetMap);
  };

  const clearError = () => {
    if (modelFormError) {
      setModelFormError(null);
    }
  };

  return (
    <div
      className="absolute inset-0 z-30 flex items-center justify-center rounded-2xl bg-background/90 px-4 py-4 backdrop-blur-[2px]"
      onClick={handleCancelModelEdit}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEditingModel ? i18nService.t('editModel') : i18nService.t('addNewModel')}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleModelDialogKeyDown}
        className="flex max-h-full min-h-0 w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-modal"
      >
        <div className="flex shrink-0 items-center justify-between px-4 pt-4 pb-3">
          <h4 className="text-sm font-semibold text-foreground">
            {isEditingModel ? i18nService.t('editModel') : i18nService.t('addNewModel')}
          </h4>
          <button
            type="button"
            onClick={handleCancelModelEdit}
            aria-label={i18nService.t('close')}
            className="rounded-md p-1 text-secondary hover:bg-surface-raised hover:text-foreground"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 [scrollbar-gutter:stable]">
          {modelFormError && (
            <p role="alert" className="mb-3 rounded-xl border border-red-500/25 bg-red-500/10 px-2.5 py-2 text-xs text-red-600 dark:text-red-400">
              {modelFormError}
            </p>
          )}

          <div className="space-y-3.5">
            {/* Model ID (primary required field) */}
            <div>
              <label htmlFor={`${activeProvider}-modelId`} className="mb-1 block text-xs font-medium text-foreground">
                {i18nService.t('modelId')}<span className="ml-0.5 text-red-500 dark:text-red-400">*</span>
              </label>
              <input
                id={`${activeProvider}-modelId`}
                autoFocus
                type="text"
                value={newModelId}
                onChange={(e) => {
                  setNewModelId(e.target.value);
                  clearError();
                }}
                className="block w-full rounded-xl border border-border bg-surface-inset px-3 py-2 font-mono text-xs text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30"
                placeholder={getModelIdPlaceholder(activeProvider)}
              />
              <p className={`mt-1 ${SETTINGS_META_TEXT} text-muted`}>
                {i18nService.t('modelIdHint')}
              </p>
              {autoFilledNotice && (
                <p className={`mt-1 ${SETTINGS_META_TEXT} text-primary`}>
                  {i18nService.t('modelMetadataAutoFilled')}
                </p>
              )}
            </div>

            {/* Display Name (optional for all providers) */}
            <div>
              <label htmlFor={`${activeProvider}-modelName`} className="mb-1 block text-xs font-medium text-foreground">
                {i18nService.t('modelDisplayNameOptional')}
              </label>
              <input
                id={`${activeProvider}-modelName`}
                type="text"
                value={newModelName}
                onChange={(e) => {
                  setNewModelName(e.target.value);
                  clearError();
                }}
                className="block w-full rounded-xl border border-border bg-surface-inset px-3 py-2 text-xs text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30"
                placeholder={newModelId.trim() || i18nService.t('modelDisplayNameOptionalPlaceholder')}
              />
              <p className={`mt-1 ${SETTINGS_META_TEXT} text-muted`}>
                {i18nService.t('modelDisplayNameOptionalHint')}
              </p>
            </div>

            {/* Model Capabilities (compact pill toggles) */}
            <div>
              <span className="mb-1.5 block text-xs font-medium text-foreground">
                {i18nService.t('modelCapabilities')}
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={newModelSupportsImage}
                  onClick={() => {
                    touchedRef.current.image = true;
                    onTouchCapability?.('image');
                    setNewModelSupportsImage(!newModelSupportsImage);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                    newModelSupportsImage
                      ? 'border-primary/40 bg-primary-muted text-primary'
                      : 'border-border bg-surface text-secondary hover:bg-surface-raised hover:text-foreground'
                  }`}
                >
                  <PhotoIcon className="h-3.5 w-3.5" />
                  {i18nService.t('modelCapabilityVision')}
                  {newModelSupportsImage && <CheckIcon className="h-3 w-3" />}
                </button>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={newModelSupportsThinking}
                  onClick={() => {
                    touchedRef.current.thinking = true;
                    onTouchCapability?.('thinking');
                    setNewModelSupportsThinking(!newModelSupportsThinking);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                    newModelSupportsThinking
                      ? 'border-primary/40 bg-primary-muted text-primary'
                      : 'border-border bg-surface text-secondary hover:bg-surface-raised hover:text-foreground'
                  }`}
                >
                  <SparklesIcon className="h-3.5 w-3.5" />
                  {i18nService.t('modelCapabilityReasoning')}
                  {newModelSupportsThinking && <CheckIcon className="h-3 w-3" />}
                </button>
              </div>
              <p className={`mt-1 ${SETTINGS_META_TEXT} text-muted`}>
                {i18nService.t('modelCapabilitiesHint')}
              </p>
            </div>

            {/* Selectable Thinking Depth Levels (shown when Reasoning is enabled) */}
            {newModelSupportsThinking && !usesKimiK3RuntimeProfile && setNewModelThinkingLevelMap && (
              <div className="rounded-xl border border-border-subtle bg-surface/60 px-3 py-2.5">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    {i18nService.t('modelThinkingLevelsLabel')}
                  </span>
                  <div className="flex items-center gap-2">
                    {selectedThinkingLevels.length === 0 ? (
                      <button
                        type="button"
                        onClick={applyStandardThinkingLevels}
                        className={`${SETTINGS_META_TEXT} font-medium text-primary hover:underline`}
                      >
                        {i18nService.t('modelThinkingLevelsPresetStandard')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={clearThinkingLevels}
                        className={`${SETTINGS_META_TEXT} text-secondary hover:text-foreground transition-colors`}
                      >
                        {i18nService.t('clear')}
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {allowedThinkingLevels.map((level) => {
                    const active = selectedThinkingSet.has(level);
                    return (
                      <button
                        key={level}
                        type="button"
                        role="checkbox"
                        aria-checked={active}
                        onClick={() => toggleThinkingLevel(level)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 ${SETTINGS_META_TEXT} transition-colors ${
                          active
                            ? 'border-primary/40 bg-primary-muted font-medium text-primary'
                            : 'border-border bg-surface text-secondary hover:bg-surface-raised hover:text-foreground'
                        }`}
                      >
                        {getModelThinkingLevelLabel(level)}
                        {active && <CheckIcon className="h-3 w-3" />}
                      </button>
                    );
                  })}
                </div>
                <p
                  className={`mt-1.5 ${SETTINGS_META_TEXT} ${
                    selectedThinkingLevels.length > 0 && !hasSelectableThinkingConfig
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-muted'
                  }`}
                >
                  {selectedThinkingLevels.length === 0
                    ? i18nService.t('modelThinkingLevelsEmptyHint')
                    : hasSelectableThinkingConfig
                      ? i18nService.t('modelThinkingLevelsActiveHint')
                      : i18nService.t('modelThinkingLevelsNeedMoreHint')}
                </p>

                {selectedThinkingLevels.length > 0 && canCustomizeThinkingWireValues && (
                  <div className="mt-2 border-t border-border-subtle pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        aria-expanded={wireMappingOpen}
                        onClick={() => setWireMappingOpen((prev) => !prev)}
                        className={`inline-flex items-center gap-1 ${SETTINGS_META_TEXT} font-medium text-secondary hover:text-foreground transition-colors`}
                      >
                        {wireMappingOpen
                          ? <ChevronDownIcon className="h-3 w-3" />
                          : <ChevronRightIcon className="h-3 w-3" />}
                        {i18nService.t('modelThinkingWireMappingToggle')}
                        {customThinkingWireCount > 0 && (
                          <span className="ml-1 rounded-md bg-primary-muted px-1.5 py-0.5 text-[10px] tabular-nums text-primary">
                            {customThinkingWireCount}
                          </span>
                        )}
                      </button>
                      {wireMappingOpen && customThinkingWireCount > 0 && (
                        <button
                          type="button"
                          onClick={resetThinkingWireValues}
                          className={`${SETTINGS_META_TEXT} text-secondary hover:text-foreground transition-colors`}
                        >
                          {i18nService.t('modelThinkingWireMappingReset')}
                        </button>
                      )}
                    </div>
                    {wireMappingOpen && (
                      <div className="mt-2 space-y-1.5">
                        <div className={`flex items-center gap-2 ${SETTINGS_META_TEXT} text-muted`}>
                          <span className="w-20 shrink-0">
                            {i18nService.t('modelThinkingWireMappingLevelCol')}
                          </span>
                          <span className="min-w-0 flex-1">
                            {i18nService.t('modelThinkingWireMappingValueCol')}
                          </span>
                        </div>
                        {selectedThinkingLevels.map((level) => {
                          const isOff = level === ModelThinkingLevel.Off;
                          const storedWire = isOff
                            ? (typeof effectiveThinkingLevelMap?.off === 'string' ? effectiveThinkingLevelMap.off : '')
                            : (typeof effectiveThinkingLevelMap?.[level] === 'string' ? effectiveThinkingLevelMap[level]! : level);
                          const isCustomized = isOff ? storedWire.length > 0 : storedWire !== level;
                          const inputValue = editingWire?.level === level ? editingWire.value : storedWire;
                          return (
                            <div key={level} className="flex items-center gap-2">
                              <label
                                htmlFor={`${activeProvider}-thinkingWire-${level}`}
                                className="w-20 shrink-0 truncate text-xs text-secondary"
                              >
                                {getModelThinkingLevelLabel(level)}
                              </label>
                              <input
                                id={`${activeProvider}-thinkingWire-${level}`}
                                type="text"
                                value={inputValue}
                                placeholder={isOff ? i18nService.t('modelThinkingWireOffPlaceholder') : level}
                                onFocus={() => setEditingWire({ level, value: storedWire })}
                                onChange={(e) => handleThinkingWireValueChange(level, e.target.value)}
                                onBlur={() => setEditingWire(null)}
                                className={`min-w-0 flex-1 rounded-lg border border-border bg-surface-inset px-2 py-1 font-mono text-xs placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30 ${
                                  isCustomized || editingWire?.level === level
                                    ? 'text-foreground'
                                    : 'text-secondary'
                                }`}
                              />
                            </div>
                          );
                        })}
                        <p className={`pt-0.5 ${SETTINGS_META_TEXT} text-muted`}>
                          {i18nService.t('modelThinkingWireMappingHint')}
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Context Window & Max Output Tokens side-by-side */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${activeProvider}-contextWindow`} className="mb-1 block text-xs font-medium text-foreground">
                  {i18nService.t('contextWindow')}
                </label>
                <input
                  id={`${activeProvider}-contextWindow`}
                  type="text"
                  value={newModelContextWindow}
                  onChange={(e) => {
                    touchedRef.current.contextWindow = true;
                    setNewModelContextWindow(e.target.value);
                    clearError();
                  }}
                  placeholder={i18nService.t('contextWindowPlaceholder')}
                  className="block w-full rounded-xl border border-border bg-surface-inset px-3 py-2 text-xs tabular-nums text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30"
                />
                <div className="mt-1.5 flex items-center gap-1">
                  {CONTEXT_WINDOW_PRESETS.map((preset) => {
                    const active = parsedContextWindow === preset.value;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          touchedRef.current.contextWindow = true;
                          setNewModelContextWindow(active ? '' : preset.label);
                          clearError();
                        }}
                        className={`rounded-md border px-1.5 py-0.5 ${SETTINGS_META_TEXT} tabular-nums transition-colors ${
                          active
                            ? 'border-primary/40 bg-primary-muted text-primary font-medium'
                            : 'border-border-subtle bg-surface text-secondary hover:border-border hover:text-foreground'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label htmlFor={`${activeProvider}-maxOutputTokens`} className="mb-1 block text-xs font-medium text-foreground">
                  {i18nService.t('maxOutputTokens')}
                </label>
                <input
                  id={`${activeProvider}-maxOutputTokens`}
                  type="text"
                  inputMode="numeric"
                  value={newModelMaxTokens}
                  onChange={(e) => {
                    touchedRef.current.maxTokens = true;
                    setNewModelMaxTokens(e.target.value);
                    clearError();
                  }}
                  placeholder={i18nService.t('maxOutputTokensPlaceholder')}
                  className="block w-full rounded-xl border border-border bg-surface-inset px-3 py-2 text-xs tabular-nums text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30"
                />
                <p className={`mt-1.5 ${SETTINGS_META_TEXT} text-muted`}>
                  {i18nService.t('maxOutputTokensCompactHint')}
                </p>
              </div>
            </div>

            {/* Collapsible Advanced Settings (Custom JSON Params) */}
            <div className="rounded-xl border border-border-subtle bg-surface/60">
              <button
                type="button"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-secondary hover:text-foreground transition-colors"
              >
                <span className="inline-flex items-center gap-1.5">
                  {advancedOpen
                    ? <ChevronDownIcon className="h-3.5 w-3.5" />
                    : <ChevronRightIcon className="h-3.5 w-3.5" />}
                  {i18nService.t('advancedSettings')}
                </span>
                {hasCustomParams && (
                  <span className={`${SETTINGS_META_TEXT} rounded-md bg-primary-muted px-1.5 py-0.5 text-primary`}>
                    JSON
                  </span>
                )}
              </button>
              {advancedOpen && (
                <div className="border-t border-border-subtle px-3 pt-2.5 pb-3">
                  <label htmlFor={`${activeProvider}-customParams`} className="mb-1 block text-xs font-medium text-foreground">
                    {i18nService.t('customParams')}
                  </label>
                  <textarea
                    id={`${activeProvider}-customParams`}
                    value={newModelCustomParams}
                    onChange={(e) => {
                      setNewModelCustomParams(e.target.value);
                      clearError();
                    }}
                    placeholder={usesKimiK3RuntimeProfile ? '{\n}' : '{\n  "temperature": 0.7\n}'}
                    rows={3}
                    className="w-full resize-y rounded-lg border border-border bg-surface-inset px-2.5 py-1.5 font-mono text-xs text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/30"
                  />
                  <p className={`mt-1 ${SETTINGS_META_TEXT} text-muted`}>
                    {i18nService.t('customParamsOptionalHint')}
                  </p>
                  {kimiK3ManagedCustomParamKeys.length > 0 && (
                    <p className={`mt-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 ${SETTINGS_META_TEXT} text-amber-700 dark:text-amber-300`}>
                      {i18nService.t('kimiK3ManagedCustomParamsNotice').replace(
                        '{keys}',
                        kimiK3ManagedCustomParamKeys.join(', '),
                      )}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 justify-end space-x-2 border-t border-border bg-background px-4 py-3">
          <button
            type="button"
            onClick={handleCancelModelEdit}
            className="rounded-xl border border-border px-3 py-1.5 text-xs text-foreground hover:bg-surface-raised transition-colors"
          >
            {i18nService.t('cancel')}
          </button>
          <button
            type="button"
            onClick={handleSaveNewModel}
            className="rounded-xl bg-action px-3 py-1.5 text-xs font-medium text-action-foreground hover:bg-action-hover active:scale-[0.98] transition-colors"
          >
            {i18nService.t('save')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ModelEditorDialog;
