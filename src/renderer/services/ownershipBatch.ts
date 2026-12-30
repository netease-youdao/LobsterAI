import {
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
} from '@shared/ownership/constants';
import type {
  LegacyOwnershipSummary,
  OwnershipBatchCommitResult,
  OwnershipBatchPreview,
  OwnershipBatchPreviewRequest,
  OwnershipBatchProgressEvent,
  OwnershipResponse,
} from '@shared/ownership/types';
import { RemoteSettingsError } from '@shared/remote/constants';

import { remoteConnectionFailure } from '../components/settings/remoteControlState';
import {
  APP_SHOW_TOAST_EVENT,
  type ToastEventDetail,
  ToastTone,
} from '../components/Toast';
import { store } from '../store';
import { i18nService } from './i18n';
import { remoteSettingsService } from './remoteSettings';

export const LegacyBatchModalMode = {
  /** Triggered when turning ON cloud sync (and optionally remote control) while legacy unassociated history exists. */
  EnableCloudSync: 'enable_cloud_sync',
  /** Triggered when turning ON mobile remote access while cloud sync is OFF and no undecided legacy history exists. */
  ConfirmEnableBoth: 'confirm_enable_both',
  /** Triggered automatically once when cloud sync is already ON and legacy unassociated history has no decision yet. */
  AutoPrompt: 'auto_prompt',
  /** Triggered manually by user from Settings, Agent menu (`main`), or Sidebar batch selection. */
  Manual: 'manual',
} as const;
export type LegacyBatchModalMode = typeof LegacyBatchModalMode[keyof typeof LegacyBatchModalMode];

export const EnableRemoteCloudSyncOutcome = {
  /** Undecided legacy history exists; the one-time legacy batch consent modal has been opened. */
  LegacyModalOpened: 'legacy_modal_opened',
  /** No undecided legacy history; caller should show in-place confirmation using the returned summary. */
  NeedsInlineConfirm: 'needs_inline_confirm',
  /** Superseded by an account switch, dismissal, or active commit; caller should ignore. */
  Aborted: 'aborted',
} as const;
export type EnableRemoteCloudSyncOutcome = typeof EnableRemoteCloudSyncOutcome[keyof typeof EnableRemoteCloudSyncOutcome];

export interface PrepareEnableRemoteResult {
  outcome: EnableRemoteCloudSyncOutcome;
  summary: LegacyOwnershipSummary | null;
}

export interface BatchOwnershipPanelState {
  mode: LegacyBatchModalMode;
  scope: OwnershipBatchScope;
  agentId?: string;
  initialSessionIds?: string[];
  openedAfterIdentityRecovery?: boolean;
  alsoEnableRemoteControl?: boolean;
  summary?: LegacyOwnershipSummary | null;
  /** Whether enterprise/personal modal opt-in includes unowned anonymous custom Agents. */
  includeAnonymousAgents?: boolean;
  /** Whether the user expanded custom selection inside the modal. */
  customizing: boolean;
  selectedSessionIds: string[];
  selectedAgentIds: string[];
  loading: boolean;
  /** True while switching scope or loading custom selection items inline without blanking the dialog. */
  loadingItems?: boolean;
  committing: boolean;
  /** True when the last enable/recheck attempt failed due to local remote module initialization. */
  remoteInitializationFailed?: boolean;
  /** True while manually rechecking local remote module initialization. */
  recheckingRemote?: boolean;
  preview?: OwnershipBatchPreview;
  progressRequestId?: string;
  progress?: OwnershipBatchProgressEvent;
  result?: OwnershipBatchCommitResult;
  error?: string | { messageKey: string };
}

export interface LegacySummarySnapshot {
  summary: LegacyOwnershipSummary | null;
  loading: boolean;
}

const PREVIEW_CACHE_MIN_TTL_MS = 10_000;

let panel: BatchOwnershipPanelState | null = null;
let summarySnapshot: LegacySummarySnapshot = { summary: null, loading: false };
let sequence = 0;
let summarySequence = 0;
let inFlightSummary: { gen: number; promise: Promise<LegacyOwnershipSummary | null> } | null = null;
const previewCache = new Map<string, OwnershipBatchPreview>();
const panelListeners = new Set<() => void>();
const summaryListeners = new Set<() => void>();

const notifyPanel = (): void => {
  panelListeners.forEach(listener => listener());
};
const notifySummary = (): void => {
  summaryListeners.forEach(listener => listener());
};
const currentGeneration = (): number => store.getState().auth.accountGeneration;

const clearPreviewCache = (): void => {
  previewCache.clear();
};

const cacheKey = (
  scope: OwnershipBatchScope,
  withItems: boolean,
  includeAnonymousAgents?: boolean,
): string => `${scope}:${withItems ? 'items' : 'summary'}:${includeAnonymousAgents === undefined ? 'default' : includeAnonymousAgents ? 'anon1' : 'anon0'}`;

const isCacheableScope = (scope: OwnershipBatchScope): boolean =>
  scope === OwnershipBatchScope.AllLegacy
  || scope === OwnershipBatchScope.Recent7Days
  || scope === OwnershipBatchScope.Recent30Days;

export function resolveDefaultSyncAgentCount(
  summary: LegacyOwnershipSummary | null | undefined,
  includeAnonymousAgents?: boolean,
): number {
  if (!summary) return 0;
  const includeAnon = includeAnonymousAgents ?? !summary.isEnterpriseScope;
  if (includeAnon) {
    return summary.syncableAgentCount ?? summary.unassociatedAgentCount ?? 0;
  }
  if (summary.syncableLocalOnlyOwnedAgentCount !== undefined) {
    return summary.syncableLocalOnlyOwnedAgentCount;
  }
  return summary.localOnlyOwnedAgentCount ?? 0;
}

export function resolveDefaultBatchScope(summary: LegacyOwnershipSummary | null | undefined): {
  scope: OwnershipBatchScope;
  customizing: boolean;
} {
  if (!summary) return { scope: OwnershipBatchScope.Recent7Days, customizing: false };
  const recent7d = summary.recent7DaysSessionCount;
  if (recent7d === undefined || recent7d > 0) {
    return { scope: OwnershipBatchScope.Recent7Days, customizing: false };
  }
  if (summary.recent30DaysSessionCount > 0) {
    return { scope: OwnershipBatchScope.Recent30Days, customizing: false };
  }
  if (resolveDefaultSyncAgentCount(summary) > 0) {
    return { scope: OwnershipBatchScope.Recent7Days, customizing: false };
  }
  return { scope: OwnershipBatchScope.AllLegacy, customizing: true };
}

const resolveAnonymousOverride = (
  scope: OwnershipBatchScope,
  summary: LegacyOwnershipSummary | null | undefined,
  includeAnonymousAgents: boolean | undefined,
): boolean | undefined => {
  if (scope !== OwnershipBatchScope.Recent7Days && scope !== OwnershipBatchScope.Recent30Days) {
    return undefined;
  }
  const defaultValue = !(summary?.isEnterpriseScope ?? false);
  if (includeAnonymousAgents === undefined || includeAnonymousAgents === defaultValue) {
    return undefined;
  }
  return includeAnonymousAgents;
};

const storePreviewInCache = (preview: OwnershipBatchPreview, includeAnonymousAgents?: boolean): void => {
  if (!isCacheableScope(preview.scope)) {
    return;
  }
  const hasItems = Array.isArray(preview.groups);
  previewCache.set(cacheKey(preview.scope, hasItems, includeAnonymousAgents), preview);
  if (hasItems) {
    previewCache.set(cacheKey(preview.scope, false, includeAnonymousAgents), preview);
  }
};

const readPreviewFromCache = (
  scope: OwnershipBatchScope,
  requireItems: boolean,
  includeAnonymousAgents?: boolean,
): OwnershipBatchPreview | null => {
  if (!isCacheableScope(scope)) {
    return null;
  }
  const minExpiry = Date.now() + PREVIEW_CACHE_MIN_TTL_MS;
  const candidate = requireItems
    ? previewCache.get(cacheKey(scope, true, includeAnonymousAgents))
    : (previewCache.get(cacheKey(scope, true, includeAnonymousAgents))
      ?? previewCache.get(cacheKey(scope, false, includeAnonymousAgents)));
  if (!candidate || candidate.expiresAt <= minExpiry) return null;
  if (requireItems && !Array.isArray(candidate.groups)) return null;
  return candidate;
};

function unwrap<T>(response: OwnershipResponse<T>): T {
  if (!response.success) throw new Error(response.error.code);
  return response.data;
}

function toErrorCode(error: unknown): string {
  if (error instanceof Error && Object.values(OwnershipErrorCode).some(code => code === error.message)) {
    return error.message;
  }
  return OwnershipErrorCode.NotAvailable;
}

function isRemoteInitializationFailed(): boolean {
  const { state, error } = remoteSettingsService.getSnapshot();
  return error !== RemoteSettingsError.AccountNotReady && Boolean(state?.initializationFailure);
}

function enableError(): BatchOwnershipPanelState['error'] {
  const { state, error } = remoteSettingsService.getSnapshot();
  if (error === RemoteSettingsError.AccountNotReady) return { messageKey: error };
  const remoteErrorKey = state?.initializationFailure ? remoteConnectionFailure(state) : null;
  if (remoteErrorKey) return { messageKey: remoteErrorKey };
  if (error) return { messageKey: error };
  return OwnershipErrorCode.LocalCommitFailed;
}

async function submitEnableSettings(accountGeneration: number, alsoEnableRemoteControl?: boolean): Promise<boolean> {
  const snapshot = remoteSettingsService.getSnapshot();
  if (!snapshot.state?.accountEpoch || !snapshot.state.owner) {
    await remoteSettingsService.refresh?.();
  }
  if (accountGeneration !== currentGeneration()) return false;
  return remoteSettingsService.submit({
    cloudSyncEnabled: true,
    ...(alsoEnableRemoteControl ? { remoteControlEnabled: true } : {}),
  });
}

function defaultSelectionFromPreview(preview: OwnershipBatchPreview): {
  sessionIds: string[];
  agentIds: string[];
} {
  const sessionIds: string[] = [];
  const agentIds: string[] = [];
  for (const group of preview.groups ?? []) {
    if (group.willAssociateAgent) agentIds.push(group.agentId);
    for (const task of group.tasks) sessionIds.push(task.id);
  }
  return { sessionIds, agentIds };
}

function hasUndecidedLegacyHistory(summary: LegacyOwnershipSummary | null): boolean {
  const actionableSessions = summary?.syncableSessionCount ?? summary?.unassociatedSessionCount ?? 0;
  const actionableAgents = summary?.syncableAgentCount ?? summary?.unassociatedAgentCount ?? 0;
  return Boolean(
    summary?.account
    && summary.decision === null
    && (actionableSessions > 0 || actionableAgents > 0),
  );
}

function showToast(message: string, tone?: ToastTone): void {
  const detail: ToastEventDetail = tone ? { message, tone } : { message };
  window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, { detail }));
}

export const ownershipBatchService = {
  getSequence: (): number => sequence,

  subscribePanel(listener: () => void): () => void {
    panelListeners.add(listener);
    return () => {
      panelListeners.delete(listener);
    };
  },
  getPanelSnapshot: (): BatchOwnershipPanelState | null => panel,

  subscribeSummary(listener: () => void): () => void {
    summaryListeners.add(listener);
    return () => {
      summaryListeners.delete(listener);
    };
  },
  getSummarySnapshot: (): LegacySummarySnapshot => summarySnapshot,

  async refreshSummary(options: { force?: boolean } = {}): Promise<LegacyOwnershipSummary | null> {
    if (!window.electron?.ownership?.getLegacySummary) return null;
    const gen = currentGeneration();
    if (!options.force && inFlightSummary && inFlightSummary.gen === gen) {
      return inFlightSummary.promise;
    }
    const reqSeq = ++summarySequence;
    summarySnapshot = { ...summarySnapshot, loading: true };
    notifySummary();
    const request = (async (): Promise<LegacyOwnershipSummary | null> => {
      try {
        const summary = unwrap(await window.electron.ownership.getLegacySummary());
        if (reqSeq !== summarySequence || gen !== currentGeneration()) return null;
        summarySnapshot = { summary, loading: false };
        notifySummary();
        return summary;
      } catch {
        if (reqSeq !== summarySequence || gen !== currentGeneration()) return null;
        summarySnapshot = { ...summarySnapshot, loading: false };
        notifySummary();
        return null;
      }
    })();
    inFlightSummary = { gen, promise: request };
    try {
      return await request;
    } finally {
      if (inFlightSummary?.promise === request) {
        inFlightSummary = null;
      }
    }
  },

  async openBatch(options: {
    mode: LegacyBatchModalMode;
    scope?: OwnershipBatchScope;
    agentId?: string;
    sessionIds?: string[];
    customizing?: boolean;
    alsoEnableRemoteControl?: boolean;
  }): Promise<void> {
    const summary = summarySnapshot.summary;
    const resolvedDefault = options.scope === undefined
      ? resolveDefaultBatchScope(summary)
      : { scope: options.scope, customizing: Boolean(options.customizing) };
    const scope = resolvedDefault.scope;
    const customizing = options.customizing !== undefined ? Boolean(options.customizing) : resolvedDefault.customizing;
    const includeAnonymousAgents = !(summary?.isEnterpriseScope ?? false);
    const reqSeq = ++sequence;
    const gen = currentGeneration();
    clearPreviewCache();
    panel = {
      mode: options.mode,
      scope,
      agentId: options.agentId,
      initialSessionIds: options.sessionIds,
      openedAfterIdentityRecovery: remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly,
      alsoEnableRemoteControl: options.alsoEnableRemoteControl,
      summary,
      includeAnonymousAgents,
      customizing,
      selectedSessionIds: options.sessionIds ? [...options.sessionIds] : [],
      selectedAgentIds: [],
      loading: true,
      loadingItems: false,
      committing: false,
    };
    notifyPanel();

    try {
      const anonymousOverride = resolveAnonymousOverride(scope, summary, includeAnonymousAgents);
      const request: OwnershipBatchPreviewRequest = {
        scope,
        ...(options.agentId ? { agentId: options.agentId } : {}),
        ...(options.sessionIds ? { sessionIds: options.sessionIds } : {}),
        ...(anonymousOverride !== undefined ? { includeAnonymousAgents: anonymousOverride } : {}),
        includeItems: customizing,
      };
      const preview = unwrap(await window.electron.ownership.previewBatch(request));
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      storePreviewInCache(preview, anonymousOverride);
      const defaults = scope === OwnershipBatchScope.Selected
        && Boolean(options.sessionIds?.length)
        && Array.isArray(preview.groups)
        ? defaultSelectionFromPreview(preview)
        : { sessionIds: panel.selectedSessionIds, agentIds: panel.selectedAgentIds };
      panel = {
        ...panel,
        includeAnonymousAgents: summary ? panel.includeAnonymousAgents : !preview.isEnterpriseScope,
        loading: false,
        loadingItems: false,
        preview,
        selectedSessionIds: defaults.sessionIds,
        selectedAgentIds: defaults.agentIds,
        error: preview.eligible ? undefined : preview.reason,
      };
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      panel = { ...panel, loading: false, loadingItems: false, error: toErrorCode(error) };
    }
    notifyPanel();
  },

  /**
   * Checks whether undecided legacy history exists before enabling phone remote access while cloud sync is off.
   * Avoids opening or flashing any modal while loading: if legacy history needs a decision, preloads the preview
   * and opens the legacy consent modal directly; otherwise returns the summary for in-place confirmation.
   */
  async prepareEnableRemoteWithCloudSync(options: {
    isStillValid?: () => boolean;
    onBeforeOpenModal?: () => void;
  } = {}): Promise<PrepareEnableRemoteResult> {
    if (panel?.committing) {
      return { outcome: EnableRemoteCloudSyncOutcome.Aborted, summary: null };
    }
    const reqSeq = ++sequence;
    const gen = currentGeneration();
    const stillValid = () => (
      reqSeq === sequence
      && gen === currentGeneration()
      && options.isStillValid?.() !== false
    );

    const summary = await this.refreshSummary({ force: true });
    if (!stillValid()) {
      return { outcome: EnableRemoteCloudSyncOutcome.Aborted, summary: null };
    }

    if (!hasUndecidedLegacyHistory(summary)) {
      return { outcome: EnableRemoteCloudSyncOutcome.NeedsInlineConfirm, summary };
    }

    clearPreviewCache();
    const initialSelection = resolveDefaultBatchScope(summary);
    let preview: OwnershipBatchPreview | undefined;
    let error: string | undefined;
    try {
      preview = unwrap(await window.electron.ownership.previewBatch({
        scope: initialSelection.scope,
        includeItems: initialSelection.customizing,
      }));
      storePreviewInCache(preview);
      if (!preview.eligible) error = preview.reason;
    } catch (err) {
      error = toErrorCode(err);
    }

    if (!stillValid()) {
      return { outcome: EnableRemoteCloudSyncOutcome.Aborted, summary: null };
    }

    options.onBeforeOpenModal?.();
    panel = {
      mode: LegacyBatchModalMode.EnableCloudSync,
      scope: initialSelection.scope,
      alsoEnableRemoteControl: true,
      openedAfterIdentityRecovery: remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly,
      summary,
      includeAnonymousAgents: !(summary?.isEnterpriseScope ?? false),
      customizing: initialSelection.customizing,
      selectedSessionIds: [],
      selectedAgentIds: [],
      loading: false,
      loadingItems: false,
      committing: false,
      preview,
      error,
    };
    notifyPanel();
    return { outcome: EnableRemoteCloudSyncOutcome.LegacyModalOpened, summary };
  },

  /**
   * Entry point when user toggles ON Cloud Sync (or toggles ON Mobile Remote Control while Cloud Sync is OFF).
   * If unassociated legacy history exists and has no prior decision in this account/space, opens the one-time
   * consent modal before committing the switch. When `requireConfirmation` is set and no legacy history needs
   * a decision, opens the centered confirmation modal only after checking legacy summary (preventing a modal flicker).
   */
  async requestEnableCloudSync(options: {
    alsoEnableRemoteControl?: boolean;
    requireConfirmation?: boolean;
  } = {}): Promise<boolean> {
    const gen = currentGeneration();
    if (options.requireConfirmation) {
      if (panel?.committing) return false;
      const reqSeq = ++sequence;
      const summary = await this.refreshSummary({ force: true });
      if (reqSeq !== sequence || gen !== currentGeneration()) return false;
      if (hasUndecidedLegacyHistory(summary)) {
        const initialSelection = resolveDefaultBatchScope(summary);
        await this.openBatch({
          mode: LegacyBatchModalMode.EnableCloudSync,
          scope: initialSelection.scope,
          customizing: initialSelection.customizing,
          alsoEnableRemoteControl: options.alsoEnableRemoteControl,
        });
        return false;
      }
      panel = {
        mode: LegacyBatchModalMode.ConfirmEnableBoth,
        scope: OwnershipBatchScope.Recent7Days,
        alsoEnableRemoteControl: Boolean(options.alsoEnableRemoteControl),
        summary,
        customizing: false,
        selectedSessionIds: [],
        selectedAgentIds: [],
        loading: false,
        loadingItems: false,
        committing: false,
      };
      notifyPanel();
      return false;
    }

    const summary = await this.refreshSummary({ force: true });
    if (gen !== currentGeneration()) return false;
    if (hasUndecidedLegacyHistory(summary)) {
      const initialSelection = resolveDefaultBatchScope(summary);
      await this.openBatch({
        mode: LegacyBatchModalMode.EnableCloudSync,
        scope: initialSelection.scope,
        customizing: initialSelection.customizing,
        alsoEnableRemoteControl: options.alsoEnableRemoteControl,
      });
      return false;
    }
    const previouslyRecovered = remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly;
    const saved = await submitEnableSettings(gen, options.alsoEnableRemoteControl);
    if (saved) {
      if (!previouslyRecovered && remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly) {
        showToast(i18nService.t('cloudSyncRecoveryNewTasksOnly'));
      }
      void this.refreshSummary({ force: true });
    }
    return saved;
  },

  async confirmEnableBoth(): Promise<boolean> {
    const current = panel;
    if (
      !current
      || current.mode !== LegacyBatchModalMode.ConfirmEnableBoth
      || current.committing
      || current.loading
      || current.recheckingRemote
    ) {
      return false;
    }
    const gen = currentGeneration();
    const reqSeq = sequence;

    panel = { ...current, committing: true, error: undefined, remoteInitializationFailed: false };
    notifyPanel();

    try {
      const saved = await submitEnableSettings(gen, current.alsoEnableRemoteControl);
      if (reqSeq !== sequence || gen !== currentGeneration()) return false;
      if (!saved) {
        panel = {
          ...current,
          committing: false,
          error: enableError(),
          remoteInitializationFailed: isRemoteInitializationFailed(),
        };
        notifyPanel();
        return false;
      }
      clearPreviewCache();
      panel = null;
      notifyPanel();
      void this.refreshSummary({ force: true });
      showToast(
        i18nService.t(current.alsoEnableRemoteControl ? 'remoteEnabledBothToast' : 'cloudSyncEnabledToast'),
        ToastTone.Success,
      );
      return true;
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration()) return false;
      panel = { ...current, committing: false, error: toErrorCode(error) };
      notifyPanel();
      return false;
    }
  },

  async switchScope(scope: OwnershipBatchScope, customizing = false): Promise<void> {
    const current = panel;
    if (!current || current.committing || current.recheckingRemote) return;
    const needsItems = customizing;
    const summary = current.summary ?? summarySnapshot.summary;
    const anonymousOverride = resolveAnonymousOverride(scope, summary, current.includeAnonymousAgents);
    if (
      !current.loading
      && !current.loadingItems
      && current.scope === scope
      && current.customizing === customizing
      && (!needsItems || Array.isArray(current.preview?.groups))
    ) {
      return;
    }

    const cached = readPreviewFromCache(scope, needsItems, anonymousOverride);
    if (cached) {
      panel = {
        ...current,
        scope,
        customizing,
        loading: false,
        loadingItems: false,
        remoteInitializationFailed: false,
        preview: cached,
        error: cached.eligible ? undefined : cached.reason,
      };
      notifyPanel();
      return;
    }

    const reqSeq = ++sequence;
    const gen = currentGeneration();
    const keepVisible = Boolean(current.preview);
    panel = {
      ...current,
      scope,
      customizing,
      loading: !keepVisible,
      loadingItems: keepVisible,
      remoteInitializationFailed: false,
      error: undefined,
    };
    notifyPanel();

    try {
      const request: OwnershipBatchPreviewRequest = {
        scope,
        ...(current.agentId ? { agentId: current.agentId } : {}),
        ...(scope === OwnershipBatchScope.Selected && current.initialSessionIds
          ? { sessionIds: current.initialSessionIds }
          : {}),
        ...(anonymousOverride !== undefined ? { includeAnonymousAgents: anonymousOverride } : {}),
        includeItems: needsItems,
      };
      const preview = unwrap(await window.electron.ownership.previewBatch(request));
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      storePreviewInCache(preview, anonymousOverride);
      panel = {
        ...panel,
        loading: false,
        loadingItems: false,
        preview,
        error: preview.eligible ? undefined : preview.reason,
      };
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      panel = { ...panel, loading: false, loadingItems: false, error: toErrorCode(error) };
    }
    notifyPanel();
  },

  async setIncludeAnonymousAgents(includeAnonymousAgents: boolean): Promise<void> {
    const current = panel;
    if (!current || current.committing || current.recheckingRemote || current.mode === LegacyBatchModalMode.ConfirmEnableBoth) {
      return;
    }
    if (Boolean(current.includeAnonymousAgents) === includeAnonymousAgents) return;

    const summary = current.summary ?? summarySnapshot.summary;
    const scope = current.scope;
    const needsRefresh = !current.customizing
      && (scope === OwnershipBatchScope.Recent7Days || scope === OwnershipBatchScope.Recent30Days);
    if (!needsRefresh) {
      panel = { ...current, includeAnonymousAgents };
      notifyPanel();
      return;
    }

    const anonymousOverride = resolveAnonymousOverride(scope, summary, includeAnonymousAgents);
    const cached = readPreviewFromCache(scope, false, anonymousOverride);
    if (cached) {
      panel = {
        ...current,
        includeAnonymousAgents,
        loading: false,
        loadingItems: false,
        remoteInitializationFailed: false,
        preview: cached,
        error: cached.eligible ? undefined : cached.reason,
      };
      notifyPanel();
      return;
    }

    const reqSeq = ++sequence;
    const gen = currentGeneration();
    const keepVisible = Boolean(current.preview);
    panel = {
      ...current,
      includeAnonymousAgents,
      loading: !keepVisible,
      loadingItems: keepVisible,
      remoteInitializationFailed: false,
      error: undefined,
    };
    notifyPanel();

    try {
      const preview = unwrap(await window.electron.ownership.previewBatch({
        scope,
        ...(anonymousOverride !== undefined ? { includeAnonymousAgents: anonymousOverride } : {}),
        includeItems: false,
      }));
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      storePreviewInCache(preview, anonymousOverride);
      panel = {
        ...panel,
        loading: false,
        loadingItems: false,
        preview,
        error: preview.eligible ? undefined : preview.reason,
      };
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      panel = { ...panel, loading: false, loadingItems: false, error: toErrorCode(error) };
    }
    notifyPanel();
  },

  async recheckPreview(): Promise<void> {
    const current = panel;
    if (!current || current.committing || current.loading || current.loadingItems || current.recheckingRemote) return;
    if (current.mode === LegacyBatchModalMode.ConfirmEnableBoth) return;
    const reqSeq = ++sequence;
    const gen = currentGeneration();
    const summary = current.summary ?? summarySnapshot.summary;
    const anonymousOverride = resolveAnonymousOverride(current.scope, summary, current.includeAnonymousAgents);
    clearPreviewCache();
    const keepVisible = Boolean(current.preview);
    panel = {
      ...current,
      loading: !keepVisible,
      loadingItems: keepVisible,
      remoteInitializationFailed: false,
      error: undefined,
    };
    notifyPanel();

    try {
      const request: OwnershipBatchPreviewRequest = {
        scope: current.scope,
        ...(current.agentId ? { agentId: current.agentId } : {}),
        ...(current.scope === OwnershipBatchScope.Selected && current.initialSessionIds
          ? { sessionIds: current.initialSessionIds }
          : {}),
        ...(anonymousOverride !== undefined ? { includeAnonymousAgents: anonymousOverride } : {}),
        includeItems: current.customizing,
      };
      const preview = unwrap(await window.electron.ownership.previewBatch(request));
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      storePreviewInCache(preview, anonymousOverride);
      panel = {
        ...panel,
        loading: false,
        loadingItems: false,
        preview,
        error: preview.eligible ? undefined : preview.reason,
      };
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      panel = { ...panel, loading: false, loadingItems: false, error: toErrorCode(error) };
    }
    notifyPanel();
  },

  async recheckRemoteInitialization(): Promise<boolean> {
    const current = panel;
    if (!current || current.committing || current.loading || current.loadingItems || current.recheckingRemote) {
      return false;
    }
    const gen = currentGeneration();
    const reqSeq = sequence;
    panel = { ...current, recheckingRemote: true };
    notifyPanel();

    try {
      const snapshot = remoteSettingsService.getSnapshot();
      if (!snapshot.state?.accountEpoch || !snapshot.state.owner) {
        await remoteSettingsService.refresh?.();
      }
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return false;
      const submitted = await remoteSettingsService.submit({ retry: true });
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return false;
      const stillFailed = isRemoteInitializationFailed();
      if (submitted && !stillFailed) {
        panel = {
          ...panel,
          recheckingRemote: false,
          remoteInitializationFailed: false,
          error: undefined,
        };
        notifyPanel();
        return true;
      }
      panel = {
        ...panel,
        recheckingRemote: false,
        remoteInitializationFailed: stillFailed,
        error: enableError(),
      };
      notifyPanel();
      return false;
    } catch {
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return false;
      panel = {
        ...panel,
        recheckingRemote: false,
        remoteInitializationFailed: isRemoteInitializationFailed(),
        error: enableError(),
      };
      notifyPanel();
      return false;
    }
  },

  setCustomizing(customizing: boolean): void {
    if (!panel || panel.committing) return;
    if (customizing) {
      void this.switchScope(OwnershipBatchScope.AllLegacy, true);
      return;
    }
    if (!panel.customizing) return;
    panel = { ...panel, customizing: false, loadingItems: false };
    notifyPanel();
  },

  toggleTaskSelection(sessionId: string): void {
    if (!panel || panel.committing) return;
    const selectedSet = new Set(panel.selectedSessionIds);
    if (selectedSet.has(sessionId)) selectedSet.delete(sessionId);
    else selectedSet.add(sessionId);

    const agentSet = new Set(panel.selectedAgentIds);
    const owningGroup = panel.preview?.groups?.find(group => group.tasks.some(task => task.id === sessionId));
    if (owningGroup && owningGroup.willAssociateAgent && owningGroup.tasks.length > 0) {
      const anyGroupTaskSelected = owningGroup.tasks.some(task => selectedSet.has(task.id));
      if (anyGroupTaskSelected) agentSet.add(owningGroup.agentId);
      else agentSet.delete(owningGroup.agentId);
    }

    panel = {
      ...panel,
      selectedSessionIds: [...selectedSet],
      selectedAgentIds: [...agentSet],
    };
    notifyPanel();
  },

  toggleAgentGroupSelection(agentId: string): void {
    if (!panel || panel.committing || !panel.preview?.groups) return;
    const group = panel.preview.groups.find(item => item.agentId === agentId);
    if (!group) return;
    const taskIds = group.tasks.map(task => task.id);
    const selectedSet = new Set(panel.selectedSessionIds);
    const agentSet = new Set(panel.selectedAgentIds);
    const allSelected = taskIds.length > 0
      ? taskIds.every(id => selectedSet.has(id))
      : agentSet.has(agentId);
    for (const id of taskIds) {
      if (allSelected) selectedSet.delete(id);
      else selectedSet.add(id);
    }
    if (group.willAssociateAgent) {
      if (allSelected) agentSet.delete(agentId);
      else agentSet.add(agentId);
    }
    panel = { ...panel, selectedSessionIds: [...selectedSet], selectedAgentIds: [...agentSet] };
    notifyPanel();
  },

  toggleAgentOnlySelection(agentId: string): void {
    if (!panel || panel.committing || !panel.preview?.groups) return;
    const group = panel.preview.groups.find(item => item.agentId === agentId);
    if (!group || !group.willAssociateAgent) return;
    const taskIds = group.tasks.map(task => task.id);
    const selectedSet = new Set(panel.selectedSessionIds);
    const agentSet = new Set(panel.selectedAgentIds);
    const hasSelectedTaskInGroup = taskIds.some(id => selectedSet.has(id));
    const isAgentOnlySelected = agentSet.has(agentId) && !hasSelectedTaskInGroup;
    for (const id of taskIds) {
      selectedSet.delete(id);
    }
    if (isAgentOnlySelected) {
      agentSet.delete(agentId);
    } else {
      agentSet.add(agentId);
    }
    panel = { ...panel, selectedSessionIds: [...selectedSet], selectedAgentIds: [...agentSet] };
    notifyPanel();
  },

  async enableWithoutHistory(): Promise<void> {
    const current = panel;
    if (!current || current.committing || current.loading || current.recheckingRemote) return;
    const gen = currentGeneration();
    const reqSeq = sequence;
    const summary = current.summary ?? summarySnapshot.summary;
    const accountGeneration = current.preview?.accountGeneration ?? summary?.accountGeneration;
    const includeAnonymousAgents = current.includeAnonymousAgents ?? !(current.preview?.isEnterpriseScope ?? summary?.isEnterpriseScope ?? false);
    const shouldSyncAgents = resolveDefaultSyncAgentCount(summary, includeAnonymousAgents) > 0;

    panel = { ...current, committing: true, error: undefined, remoteInitializationFailed: false };
    notifyPanel();

    try {
      if (current.mode === LegacyBatchModalMode.EnableCloudSync) {
        const saved = await submitEnableSettings(gen, current.alsoEnableRemoteControl);
        if (reqSeq !== sequence || gen !== currentGeneration()) return;
        if (!saved) {
          panel = {
            ...current,
            committing: false,
            error: enableError(),
            remoteInitializationFailed: isRemoteInitializationFailed(),
          };
          notifyPanel();
          return;
        }
      }

      const recovered = current.mode === LegacyBatchModalMode.EnableCloudSync
        && !current.openedAfterIdentityRecovery
        && Boolean(remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly);

      let syncedAgents = false;
      let hadSkippedOrDeferredAgents = false;
      if (!recovered && shouldSyncAgents) {
        try {
          const agentsPreview = unwrap(await window.electron.ownership.previewBatch({
            scope: OwnershipBatchScope.AgentsOnly,
            includeAnonymousAgents,
            includeItems: false,
          }));
          if (reqSeq !== sequence || gen !== currentGeneration()) return;
          if (agentsPreview.eligible && agentsPreview.planId) {
            const commitResult = unwrap(await window.electron.ownership.commitBatch({
              planId: agentsPreview.planId,
              planVersion: agentsPreview.planVersion,
              accountGeneration: agentsPreview.accountGeneration,
              requestId: crypto.randomUUID(),
            }));
            if (reqSeq !== sequence || gen !== currentGeneration()) return;
            syncedAgents = commitResult.committedAgentIds.length > 0;
            hadSkippedOrDeferredAgents = commitResult.skippedBusySessionIds.length > 0
              || commitResult.deferredAgentIds.length > 0
              || commitResult.skippedIneligibleCount > 0;
          } else if (agentsPreview.skippedBusyCount > 0 || agentsPreview.deferredAgentCount > 0) {
            hadSkippedOrDeferredAgents = true;
          } else {
            const localOnlyCount = summary?.syncableLocalOnlyOwnedAgentCount ?? summary?.localOnlyOwnedAgentCount ?? 0;
            if (current.mode === LegacyBatchModalMode.EnableCloudSync && localOnlyCount > 0) {
              syncedAgents = true;
            }
          }
        } catch {
          // Cloud sync is already enabled; agent-only sync failure must not block dismissing legacy tasks.
          hadSkippedOrDeferredAgents = true;
        }
      }

      if (accountGeneration) {
        await window.electron.ownership.dismissLegacyPrompt({ accountGeneration });
      }
      if (reqSeq !== sequence || gen !== currentGeneration()) return;
      clearPreviewCache();
      panel = null;
      notifyPanel();
      if (recovered) {
        showToast(i18nService.t('cloudSyncRecoveryNewTasksOnly'), ToastTone.Info);
      } else if (hadSkippedOrDeferredAgents && !syncedAgents) {
        showToast(i18nService.t('cloudSyncLegacyDismissedAgentsPartialToast'), ToastTone.Warning);
      }
      void this.refreshSummary({ force: true });
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration()) return;
      panel = { ...current, committing: false, error: toErrorCode(error) };
      notifyPanel();
    }
  },

  async commit(): Promise<OwnershipBatchCommitResult | null> {
    const current = panel;
    if (!current || current.committing || current.loading || current.loadingItems || current.recheckingRemote) return null;
    const gen = currentGeneration();
    const reqSeq = sequence;

    panel = { ...current, committing: true, error: undefined, remoteInitializationFailed: false };
    notifyPanel();

    try {
      let targetPreview = current.preview;
      if (current.customizing) {
        if (current.selectedSessionIds.length === 0 && current.selectedAgentIds.length === 0) {
          panel = { ...current, committing: false, error: OwnershipErrorCode.NotAssociable };
          notifyPanel();
          return null;
        }
        targetPreview = unwrap(await window.electron.ownership.previewBatch({
          scope: OwnershipBatchScope.Selected,
          sessionIds: current.selectedSessionIds,
          agentIds: current.selectedAgentIds,
          includeItems: false,
        }));
      }

      if (reqSeq !== sequence || gen !== currentGeneration()) return null;
      if (!targetPreview?.eligible) {
        panel = { ...current, committing: false, error: targetPreview?.reason ?? OwnershipErrorCode.NotAssociable };
        notifyPanel();
        return null;
      }

      if (current.mode === LegacyBatchModalMode.EnableCloudSync) {
        const saved = await submitEnableSettings(gen, current.alsoEnableRemoteControl);
        if (reqSeq !== sequence || gen !== currentGeneration()) return null;
        if (!saved) {
          panel = {
            ...current,
            committing: false,
            error: enableError(),
            remoteInitializationFailed: isRemoteInitializationFailed(),
          };
          notifyPanel();
          return null;
        }
      }

      if (current.mode === LegacyBatchModalMode.EnableCloudSync && !current.openedAfterIdentityRecovery && remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly) {
        await window.electron.ownership.dismissLegacyPrompt({ accountGeneration: targetPreview.accountGeneration });
        if (reqSeq !== sequence || gen !== currentGeneration()) return null;
        clearPreviewCache();
        panel = null;
        notifyPanel();
        showToast(i18nService.t('cloudSyncRecoveryNewTasksOnly'));
        void this.refreshSummary({ force: true });
        return null;
      }

      const requestId = crypto.randomUUID();
      if (!panel || reqSeq !== sequence || gen !== currentGeneration()) return null;
      panel = { ...panel, progressRequestId: requestId, progress: undefined };
      const result = unwrap(await window.electron.ownership.commitBatch({
        planId: targetPreview.planId,
        planVersion: targetPreview.planVersion,
        accountGeneration: targetPreview.accountGeneration,
        requestId,
      }));
      if (reqSeq !== sequence || gen !== currentGeneration()) return null;

      clearPreviewCache();
      void this.refreshSummary({ force: true });

      if (result.status === OwnershipBatchStatus.Completed && result.deferredAgentIds.length === 0) {
        panel = null;
        notifyPanel();
        const committedSessions = result.committedSessionIds.length;
        const committedAgents = result.committedAgentIds.length;
        const toastMessage = committedSessions > 0 && committedAgents > 0
          ? i18nService.t('cloudSyncBatchCompletedToastWithAgents')
            .replace('{count}', String(committedSessions))
            .replace('{agents}', String(committedAgents))
          : committedSessions === 0 && committedAgents > 0
            ? i18nService.t('cloudSyncBatchCompletedToastAgentsOnly')
              .replace('{agents}', String(committedAgents))
            : i18nService.t('cloudSyncBatchCompletedToast')
              .replace('{count}', String(committedSessions));
        showToast(toastMessage, ToastTone.Success);
      } else {
        panel = {
          ...current,
          committing: false,
          result,
        };
        notifyPanel();
      }
      return result;
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration()) return null;
      panel = { ...current, committing: false, error: toErrorCode(error) };
      notifyPanel();
      return null;
    }
  },

  async dismissOrClose(): Promise<void> {
    const current = panel;
    if (!current || current.committing || current.recheckingRemote) return;
    if (current.mode === LegacyBatchModalMode.AutoPrompt && !current.result) {
      const gen = currentGeneration();
      const reqSeq = sequence;
      const accountGeneration = current.preview?.accountGeneration
        ?? (current.summary ?? summarySnapshot.summary)?.accountGeneration;
      panel = { ...current, committing: true, error: undefined };
      notifyPanel();
      try {
        if (accountGeneration) {
          await window.electron.ownership.dismissLegacyPrompt({ accountGeneration });
        }
        if (reqSeq !== sequence || gen !== currentGeneration()) return;
        clearPreviewCache();
        panel = null;
        notifyPanel();
        void this.refreshSummary({ force: true });
      } catch (error) {
        if (reqSeq !== sequence || gen !== currentGeneration()) return;
        panel = { ...current, committing: false, error: toErrorCode(error) };
        notifyPanel();
      }
      return;
    }
    sequence += 1;
    clearPreviewCache();
    panel = null;
    notifyPanel();
  },

  close(): void {
    if (panel?.committing) return;
    sequence += 1;
    clearPreviewCache();
    panel = null;
    notifyPanel();
  },

  start(): () => void {
    let gen = currentGeneration();
    const unsubscribeStore = store.subscribe(() => {
      if (currentGeneration() === gen) return;
      gen = currentGeneration();
      sequence += 1;
      inFlightSummary = null;
      clearPreviewCache();
      panel = null;
      summarySnapshot = { summary: null, loading: false };
      notifyPanel();
      notifySummary();
      if (store.getState().auth.isLoggedIn) {
        void this.refreshSummary({ force: true });
      }
    });
    const unsubscribeChanged = window.electron?.ownership?.onChanged?.(() => {
      if (store.getState().auth.isLoggedIn) {
        void this.refreshSummary({ force: true });
      }
    });
    const unsubscribeProgress = window.electron?.ownership?.onBatchProgress?.(event => {
      if (!panel || !panel.committing || event.requestId !== panel.progressRequestId) return;
      if (panel.progress && (panel.progress.done || event.processedSessions < panel.progress.processedSessions)) return;
      if (panel.preview?.account?.partition && event.accountPartition !== panel.preview.account.partition) return;
      panel = { ...panel, progress: event };
      notifyPanel();
    });
    if (store.getState().auth.isLoggedIn) {
      void this.refreshSummary();
    }
    return () => {
      unsubscribeStore();
      unsubscribeChanged?.();
      unsubscribeProgress?.();
    };
  },
};
