import { ChevronDownIcon, EyeIcon, EyeSlashIcon, ScaleIcon, XCircleIcon as XCircleIconSolid } from '@heroicons/react/20/solid';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import {
  type DecisionModelConfigView,
  DecisionModelErrorCode,
  DecisionModelProvider,
  type DecisionModelTestResult,
} from '../../shared/decisionModel/constants';
import { canSaveDecisionModelEndpoint } from '../../shared/decisionModel/endpoint';
import { ModelDiscoveryErrorCode, type ProviderModelDiscoveryResult } from '../../shared/providers/modelDiscovery';
import {
  type DecisionModelDraft,
  decisionModelService,
  draftApiKey,
  draftFromView,
  draftModel,
  hasSameDiscoverySource,
  isConnectionDirty,
  isDraftDirty,
} from '../services/decisionModel';
import { i18nService } from '../services/i18n';
import { formatModelDiscoveryError } from '../services/providerModelDiscovery';
import {
  type RegisterSettingsDirtyGuard,
  SETTINGS_FORM_SAVED_RESET_MS,
  SettingsFormFooterMode,
  SettingsFormStatus,
} from './settings/settingsDirtyGuard';
import { SettingsFormFooter } from './settings/SettingsFormFooter';
import {
  SETTINGS_ACTION_BUTTON_CLASS,
  SettingsCard,
  SettingsItem,
  SettingsSection,
  SettingsStatusBadge,
  SettingsStatusTone,
} from './settings/SettingsLayout';
import { SETTINGS_DESCRIPTION_TEXT, SETTINGS_ITEM_TITLE_TEXT, SETTINGS_META_TEXT } from './settings/settingsTypography';

const PROVIDER_OPTIONS: Array<{ value: DecisionModelProvider; labelKey: string }> = [
  { value: DecisionModelProvider.TypeSafe, labelKey: 'decisionModelProviderTypeSafe' },
  { value: DecisionModelProvider.OpenRouter, labelKey: 'decisionModelProviderOpenRouter' },
  { value: DecisionModelProvider.Compatible, labelKey: 'decisionModelProviderCompatible' },
];

const API_KEY_URLS: Partial<Record<DecisionModelProvider, string>> = {
  [DecisionModelProvider.TypeSafe]: 'https://console.typesafe.ai/keys',
  [DecisionModelProvider.OpenRouter]: 'https://openrouter.ai/settings/keys',
};

const ERROR_LABEL_KEY: Record<DecisionModelErrorCode, string> = {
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

const EXAMPLE_KEYS = ['decisionModelExample1', 'decisionModelExample2', 'decisionModelExample3'];

// Field styles follow the model provider settings.
const LABEL_CLASS = 'block text-xs font-medium text-foreground';
const FIELD_CLASS =
  'block w-full rounded-xl bg-surface-inset border-border border focus:border-primary focus:ring-1 focus:ring-primary/30 text-foreground px-3 py-2 text-xs';
const ICON_BUTTON_CLASS = 'p-0.5 rounded text-secondary hover:text-foreground transition-colors';

interface DecisionModelExperimentalSettingsProps {
  onRegisterDirtyGuard?: RegisterSettingsDirtyGuard;
}

function describeTestResult(result: DecisionModelTestResult): string {
  if (result.ok) {
    return i18nService
      .t('decisionModelTestOk')
      .replace('{model}', result.model ?? '')
      .replace('{ms}', String(result.elapsedMs ?? 0));
  }
  const labelKey = result.errorCode ? ERROR_LABEL_KEY[result.errorCode] : undefined;
  const reason = labelKey ? i18nService.t(labelKey) : (result.error ?? '');
  return i18nService.t('decisionModelTestFailed').replace('{error}', reason);
}

export const DecisionModelExperimentalSettings: React.FC<DecisionModelExperimentalSettingsProps> = ({
  onRegisterDirtyGuard,
}) => {
  const [saved, setSaved] = useState<DecisionModelConfigView | null>(null);
  const [draft, setDraft] = useState<DecisionModelDraft | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<DecisionModelTestResult | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [discoveryResult, setDiscoveryResult] = useState<ProviderModelDiscoveryResult | null>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [formStatus, setFormStatus] = useState<SettingsFormStatus>(SettingsFormStatus.Idle);
  const [saveError, setSaveError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const savedTimerRef = useRef<number | null>(null);
  const testRequestRef = useRef(0);
  const discoveryRequestRef = useRef(0);

  const clearSavedTimer = useCallback(() => {
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void decisionModelService.getConfig()
      .then((view) => {
        if (!mountedRef.current) return;
        const initialDraft = draftFromView(view);
        setSaved(view);
        setDraft(initialDraft);
        // A working setup stays folded; one that still needs input opens.
        setConfigOpen(!draftApiKey(initialDraft).trim() || !draftModel(initialDraft).trim()
          || !canSaveDecisionModelEndpoint(initialDraft, view.endpoint));
      })
      .catch(() => {
        // Bridge unavailable (old main process) — keep the card hidden.
      });
    return () => {
      mountedRef.current = false;
      clearSavedTimer();
    };
  }, [clearSavedTimer]);

  const persistConfig = useCallback(async (candidate: DecisionModelDraft): Promise<boolean> => {
    if (!saved || !canSaveDecisionModelEndpoint(candidate, saved.endpoint)
      || (candidate.enabled && !draftModel(candidate).trim())) return false;
    clearSavedTimer();
    setFormStatus(SettingsFormStatus.Saving);
    setSaveError(null);
    try {
      const nextView = await decisionModelService.saveConfig(candidate);
      if (!mountedRef.current) return true;
      setSaved(nextView);
      setDraft(draftFromView(nextView));
      setFormStatus(SettingsFormStatus.Saved);
      savedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setFormStatus(SettingsFormStatus.Idle);
        }
        savedTimerRef.current = null;
      }, SETTINGS_FORM_SAVED_RESET_MS);
      return true;
    } catch (error) {
      if (mountedRef.current) {
        setFormStatus(SettingsFormStatus.Error);
        setSaveError(error instanceof Error ? error.message : i18nService.t('failedToSaveSettings'));
      }
      return false;
    }
  }, [clearSavedTimer, saved]);

  const updateDraft = useCallback((patch: Partial<DecisionModelDraft>) => {
    if (!draft) return;
    clearSavedTimer();
    const next = { ...draft, ...patch };
    setDraft(next);
    testRequestRef.current += 1;
    setTestResult(null);
    if (!hasSameDiscoverySource(draft, next)) {
      discoveryRequestRef.current += 1;
      setDiscoveryResult(null);
    }
    setSaveError(null);
    setFormStatus(saved && isDraftDirty(next, saved) ? SettingsFormStatus.Dirty : SettingsFormStatus.Idle);
  }, [clearSavedTimer, draft, saved]);

  // Each provider keeps its own key, so switching providers never overwrites another one.
  const updateApiKey = useCallback((apiKey: string) => {
    if (!draft) return;
    updateDraft({ apiKeys: { ...draft.apiKeys, [draft.provider]: apiKey } });
  }, [draft, updateDraft]);

  const updateModel = useCallback((model: string) => {
    if (!draft) return;
    updateDraft({ modelIds: { ...draft.modelIds, [draft.provider]: model } });
  }, [draft, updateDraft]);

  const handleDiscard = useCallback(() => {
    if (!saved) return;
    clearSavedTimer();
    setDraft(draftFromView(saved));
    testRequestRef.current += 1;
    discoveryRequestRef.current += 1;
    setTestResult(null);
    setDiscoveryResult(null);
    setSaveError(null);
    setFormStatus(SettingsFormStatus.Idle);
  }, [clearSavedTimer, saved]);

  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!draft) return true;
    return persistConfig(draft);
  }, [draft, persistConfig]);

  const handleTest = useCallback(async () => {
    if (!draft || testing) return;
    const requestId = ++testRequestRef.current;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await decisionModelService.testConnection(draft);
      if (mountedRef.current && requestId === testRequestRef.current) setTestResult(result);
    } catch (error) {
      if (mountedRef.current && requestId === testRequestRef.current) {
        setTestResult({ ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      if (mountedRef.current) setTesting(false);
    }
  }, [draft, testing]);

  const handleDiscoverModels = useCallback(async () => {
    if (!draft || fetchingModels) return;
    const requestId = ++discoveryRequestRef.current;
    setFetchingModels(true);
    setDiscoveryResult(null);
    try {
      const result = await decisionModelService.discoverModels(draft);
      if (mountedRef.current && requestId === discoveryRequestRef.current) setDiscoveryResult(result);
    } catch {
      if (mountedRef.current && requestId === discoveryRequestRef.current) {
        setDiscoveryResult({
          ok: false,
          code: ModelDiscoveryErrorCode.NetworkError,
          message: 'Model discovery could not reach the main process.',
        });
      }
    } finally {
      if (mountedRef.current) setFetchingModels(false);
    }
  }, [draft, fetchingModels]);

  const dirty = Boolean(saved && draft && isDraftDirty(draft, saved));
  const invalidEndpoint = Boolean(saved && draft && !canSaveDecisionModelEndpoint(draft, saved.endpoint));
  const invalidModel = Boolean(draft?.enabled && !draftModel(draft).trim());

  useEffect(() => {
    if (!onRegisterDirtyGuard) return;
    if (dirty) {
      onRegisterDirtyGuard({
        isDirty: true,
        canSave: !invalidEndpoint && !invalidModel,
        save: handleSave,
        discard: handleDiscard,
      });
    } else {
      onRegisterDirtyGuard(null);
    }
    return () => {
      onRegisterDirtyGuard(null);
    };
  }, [dirty, handleDiscard, handleSave, invalidEndpoint, invalidModel, onRegisterDirtyGuard]);

  if (!saved || !draft) return null;

  const apiKeyUrl = API_KEY_URLS[draft.provider];
  const apiKey = draftApiKey(draft);
  const model = draftModel(draft);
  const needsSetup = draft.enabled && (!apiKey.trim() || invalidModel || invalidEndpoint);
  const isSaving = formStatus === SettingsFormStatus.Saving;
  const providerLabelKey = PROVIDER_OPTIONS.find(option => option.value === draft.provider)?.labelKey;
  const connectionSummary = [
    providerLabelKey ? i18nService.t(providerLabelKey) : draft.provider,
    model.trim() || i18nService.t('decisionModelErrorMissingModel'),
    i18nService.t(apiKey.trim() ? 'decisionModelApiKeySet' : 'decisionModelErrorMissingApiKey'),
  ].join(' · ');

  const resolvedFormStatus: SettingsFormStatus = isSaving
    ? SettingsFormStatus.Saving
    : formStatus === SettingsFormStatus.Error
      ? SettingsFormStatus.Error
      : dirty
        ? SettingsFormStatus.Dirty
        : formStatus === SettingsFormStatus.Saved
          ? SettingsFormStatus.Saved
          : SettingsFormStatus.Idle;

  const statusBadge = isSaving
    ? (
      <SettingsStatusBadge
        tone={SettingsStatusTone.Progress}
        label={i18nService.t('saving')}
      />
    )
    : formStatus === SettingsFormStatus.Error
      ? (
        <SettingsStatusBadge
          tone={SettingsStatusTone.Danger}
          label={i18nService.t('settingsSaveFailedBadge')}
        />
      )
      : needsSetup
        ? (
          <SettingsStatusBadge
            tone={SettingsStatusTone.Warning}
            label={i18nService.t('decisionModelBadgeNeedsSetup')}
            title={i18nService.t('decisionModelNeedsSetup')}
          />
        )
        : dirty
          ? (
            <SettingsStatusBadge
              tone={SettingsStatusTone.Warning}
              label={i18nService.t('decisionModelBadgeUnsaved')}
              title={i18nService.t('decisionModelUnsavedHint')}
            />
          )
          : formStatus === SettingsFormStatus.Saved
            ? (
              <SettingsStatusBadge
                tone={SettingsStatusTone.Success}
                label={i18nService.t('settingsSavedBadge')}
              />
            )
            : saved.active
              ? (
                <SettingsStatusBadge
                  tone={SettingsStatusTone.Success}
                  label={i18nService.t('decisionModelBadgeActive')}
                  title={i18nService.t('decisionModelActiveNote')}
                />
              )
              : null;

  const handleToggleEnabled = () => {
    if (isSaving) return;
    const enabled = !draft.enabled;
    const nextDraft: DecisionModelDraft = { ...draft, enabled };
    const connectionHasUnsavedChanges = isConnectionDirty(draft, saved);
    const readyToEnable = Boolean(apiKey.trim() && model.trim()) && canSaveDecisionModelEndpoint(nextDraft, saved.endpoint);

    // If disabling, or enabling when an API key is already saved and no connection
    // fields are dirty, save immediately so toggling feels instant.
    if (!connectionHasUnsavedChanges && (!enabled || readyToEnable)) {
      setDraft(nextDraft);
      void persistConfig(nextDraft);
      return;
    }

    updateDraft({ enabled });
    if (enabled && !readyToEnable) setConfigOpen(true);
  };

  const showFooter = dirty || formStatus === SettingsFormStatus.Saving || formStatus === SettingsFormStatus.Error;

  return (
    <SettingsSection
      icon={<ScaleIcon className="h-4 w-4" />}
      title={i18nService.t('decisionModelSettingsTitle')}
      description={i18nService.t('decisionModelSettingsDesc')}
      action={statusBadge}
    >
      <SettingsCard>
        <SettingsItem
          title={i18nService.t('decisionModelEnableLabel')}
          control={(
            <button
              type="button"
              role="switch"
              aria-checked={draft.enabled}
              aria-label={i18nService.t('decisionModelEnableLabel')}
              disabled={isSaving}
              onClick={handleToggleEnabled}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                draft.enabled ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                  draft.enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          )}
        />

        {draft.enabled && (
          <button
            type="button"
            aria-expanded={configOpen}
            aria-controls="decision-model-connection"
            onClick={() => setConfigOpen(open => !open)}
            className="flex w-full items-center justify-between gap-6 px-4 py-3 text-left transition-colors last:rounded-b-xl hover:bg-surface-raised"
          >
            <div className="min-w-0 flex-1">
              <div className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
                {i18nService.t('decisionModelConnectionLabel')}
              </div>
              <div className={`mt-0.5 truncate ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>{connectionSummary}</div>
            </div>
            <ChevronDownIcon
              className={`h-4 w-4 shrink-0 text-secondary transition-transform ${configOpen ? 'rotate-180' : ''}`}
            />
          </button>
        )}

        {draft.enabled && configOpen && (
          <div id="decision-model-connection" className="space-y-4 px-4 py-4">
            <div className="flex items-center justify-between gap-6">
              <label htmlFor="decision-model-provider" className={LABEL_CLASS}>
                {i18nService.t('decisionModelProviderLabel')}
              </label>
              <select
                id="decision-model-provider"
                value={draft.provider}
                disabled={isSaving}
                onChange={(event) => updateDraft({ provider: event.target.value as DecisionModelProvider })}
                className={`${FIELD_CLASS} max-w-56`}
              >
                {PROVIDER_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>{i18nService.t(option.labelKey)}</option>
                ))}
              </select>
            </div>

            {draft.provider === DecisionModelProvider.Compatible && (
              <div>
                <label htmlFor="decision-model-endpoint" className={`${LABEL_CLASS} mb-1`}>
                  {i18nService.t('decisionModelEndpointLabel')}
                </label>
                <input
                  id="decision-model-endpoint"
                  type="text"
                  aria-invalid={invalidEndpoint}
                  disabled={isSaving}
                  value={draft.endpoint}
                  onChange={(event) => updateDraft({ endpoint: event.target.value })}
                  placeholder="https://example.com/v1/systemone"
                  className={FIELD_CLASS}
                />
                <p className={`mt-1 ${SETTINGS_META_TEXT} text-secondary`}>{i18nService.t('decisionModelEndpointHint')}</p>
              </div>
            )}

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label htmlFor="decision-model-api-key" className={LABEL_CLASS}>
                  {i18nService.t('apiKey')}
                </label>
                {apiKeyUrl && (
                  <button
                    type="button"
                    onClick={() => void window.electron.shell.openExternal(apiKeyUrl)}
                    className={`${SETTINGS_META_TEXT} text-secondary hover:text-foreground underline underline-offset-2 transition-colors`}
                  >
                    {i18nService.t('getApiKey')} →
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  id="decision-model-api-key"
                  type={showApiKey ? 'text' : 'password'}
                  autoComplete="off"
                  disabled={isSaving}
                  value={apiKey}
                  onChange={(event) => updateApiKey(event.target.value)}
                  placeholder={i18nService.t('apiKeyPlaceholder')}
                  className={`${FIELD_CLASS} pr-16`}
                />
                <div className="absolute right-2 inset-y-0 flex items-center gap-1">
                  {apiKey && (
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => updateApiKey('')}
                      className={ICON_BUTTON_CLASS}
                      title={i18nService.t('clear') || 'Clear'}
                    >
                      <XCircleIconSolid className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowApiKey(!showApiKey)}
                    className={ICON_BUTTON_CLASS}
                    title={showApiKey ? (i18nService.t('hide') || 'Hide') : (i18nService.t('show') || 'Show')}
                  >
                    {showApiKey ? <EyeIcon className="h-4 w-4" /> : <EyeSlashIcon className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-3">
                <label htmlFor="decision-model-id" className={LABEL_CLASS}>
                  {i18nService.t('decisionModelModelLabel')}
                </label>
                <button
                  type="button"
                  onClick={() => void handleDiscoverModels()}
                  disabled={fetchingModels || isSaving || invalidEndpoint}
                  aria-busy={fetchingModels}
                  className={SETTINGS_ACTION_BUTTON_CLASS}
                >
                  {i18nService.t(fetchingModels ? 'decisionModelFetchingModels' : 'decisionModelFetchModels')}
                </button>
              </div>
              <input
                id="decision-model-id"
                type="text"
                list="decision-model-options"
                autoComplete="off"
                aria-invalid={invalidModel}
                aria-describedby="decision-model-id-hint"
                disabled={isSaving}
                value={model}
                onChange={(event) => updateModel(event.target.value)}
                className={FIELD_CLASS}
              />
              <datalist id="decision-model-options">
                {discoveryResult?.ok && discoveryResult.models.map(candidate => (
                  <option key={candidate.id} value={candidate.id}>{candidate.name ?? candidate.id}</option>
                ))}
              </datalist>
              <p id="decision-model-id-hint" className={`mt-1 ${SETTINGS_META_TEXT} text-secondary`}>
                {i18nService.t('decisionModelModelHint')}
              </p>
              {invalidModel && (
                <p className={`mt-1 ${SETTINGS_META_TEXT} text-red-500`}>
                  {i18nService.t('decisionModelErrorMissingModel')}
                </p>
              )}
              {discoveryResult && (
                <p
                  role="status"
                  className={`mt-1 ${SETTINGS_META_TEXT} ${discoveryResult.ok ? 'text-secondary' : 'text-red-500'}`}
                >
                  {discoveryResult.ok
                    ? i18nService.t(discoveryResult.models.length ? 'decisionModelModelsFetched' : 'decisionModelModelsEmpty')
                      .replace('{count}', String(discoveryResult.models.length))
                    : formatModelDiscoveryError(discoveryResult, key => i18nService.t(key))}
                </p>
              )}
            </div>

            <div className="flex items-center gap-6">
              {testResult && (
                <p
                  role="status"
                  className={`min-w-0 flex-1 ${SETTINGS_META_TEXT} ${testResult.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'}`}
                  title={testResult.ok ? undefined : testResult.error}
                >
                  {describeTestResult(testResult)}
                </p>
              )}
              <button
                type="button"
                onClick={() => void handleTest()}
                disabled={testing || isSaving || invalidEndpoint || !apiKey.trim() || !model.trim()}
                aria-busy={testing}
                className={`ml-auto ${SETTINGS_ACTION_BUTTON_CLASS}`}
              >
                {testing ? i18nService.t('decisionModelTesting') : i18nService.t('decisionModelTest')}
              </button>
            </div>
          </div>
        )}

        {showFooter && (
          <div className="px-4 py-3">
            <SettingsFormFooter
              status={resolvedFormStatus}
              mode={SettingsFormFooterMode.DirtyBar}
              canSave={dirty && !invalidEndpoint && !invalidModel}
              errorMessage={invalidEndpoint ? i18nService.t('decisionModelErrorInvalidEndpoint')
                : invalidModel ? i18nService.t('decisionModelErrorMissingModel') : saveError}
              onSave={handleSave}
              onDiscard={handleDiscard}
            />
          </div>
        )}
      </SettingsCard>

      {draft.enabled && (
        <div className={`space-y-1.5 px-1 ${SETTINGS_META_TEXT} text-secondary`}>
          <p>{i18nService.t('decisionModelExamplesTitle')}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {EXAMPLE_KEYS.map(key => <li key={key}>{i18nService.t(key)}</li>)}
          </ul>
          <p className="pt-1">{i18nService.t('decisionModelDataNote')}</p>
        </div>
      )}
    </SettingsSection>
  );
};

export default DecisionModelExperimentalSettings;
