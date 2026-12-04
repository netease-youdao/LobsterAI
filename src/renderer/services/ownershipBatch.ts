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
import type { ToastEventDetail } from '../components/Toast';
import { store } from '../store';
import { i18nService } from './i18n';
import { remoteSettingsService } from './remoteSettings';

export const LegacyBatchModalMode = {
  /** Triggered when turning ON cloud sync (and optionally remote control) while legacy unassociated history exists. */
  EnableCloudSync: 'enable_cloud_sync',
  /** Triggered automatically once when cloud sync is already ON and legacy unassociated history has no decision yet. */
  AutoPrompt: 'auto_prompt',
  /** Triggered manually by user from Settings, Agent menu (`main`), or Sidebar batch selection. */
  Manual: 'manual',
} as const;
export type LegacyBatchModalMode = typeof LegacyBatchModalMode[keyof typeof LegacyBatchModalMode];

export interface BatchOwnershipPanelState {
  mode: LegacyBatchModalMode;
  scope: OwnershipBatchScope;
  agentId?: string;
  initialSessionIds?: string[];
  openedAfterIdentityRecovery?: boolean;
  alsoEnableRemoteControl?: boolean;
  /** Whether the user expanded custom selection inside the modal. */
  customizing: boolean;
  selectedSessionIds: string[];
  selectedAgentIds: string[];
  loading: boolean;
  committing: boolean;
  preview?: OwnershipBatchPreview;
  progress?: OwnershipBatchProgressEvent;
  result?: OwnershipBatchCommitResult;
  error?: string | { messageKey: string };
}

export interface LegacySummarySnapshot {
  summary: LegacyOwnershipSummary | null;
  loading: boolean;
}

let panel: BatchOwnershipPanelState | null = null;
let summarySnapshot: LegacySummarySnapshot = { summary: null, loading: false };
let sequence = 0;
let summarySequence = 0;
const panelListeners = new Set<() => void>();
const summaryListeners = new Set<() => void>();

const notifyPanel = (): void => {
  panelListeners.forEach(listener => listener());
};
const notifySummary = (): void => {
  summaryListeners.forEach(listener => listener());
};
const currentGeneration = (): number => store.getState().auth.accountGeneration;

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

function enableError(): BatchOwnershipPanelState['error'] {
  const { state, error } = remoteSettingsService.getSnapshot();
  if (error === RemoteSettingsError.AccountNotReady) return { messageKey: error };
  const remoteErrorKey = state?.initializationFailure ? remoteConnectionFailure(state) : null;
  return remoteErrorKey ? { messageKey: remoteErrorKey } : OwnershipErrorCode.LocalCommitFailed;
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

function showToast(message: string): void {
  window.dispatchEvent(new CustomEvent<ToastEventDetail>('app:showToast', { detail: { message } }));
}

export const ownershipBatchService = {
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

  async refreshSummary(): Promise<LegacyOwnershipSummary | null> {
    if (!window.electron?.ownership?.getLegacySummary) return null;
    const reqSeq = ++summarySequence;
    const gen = currentGeneration();
    summarySnapshot = { ...summarySnapshot, loading: true };
    notifySummary();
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
  },

  async openBatch(options: {
    mode: LegacyBatchModalMode;
    scope?: OwnershipBatchScope;
    agentId?: string;
    sessionIds?: string[];
    customizing?: boolean;
    alsoEnableRemoteControl?: boolean;
  }): Promise<void> {
    const scope = options.scope ?? OwnershipBatchScope.AllLegacy;
    const reqSeq = ++sequence;
    const gen = currentGeneration();
    panel = {
      mode: options.mode,
      scope,
      agentId: options.agentId,
      initialSessionIds: options.sessionIds,
      openedAfterIdentityRecovery: remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly,
      alsoEnableRemoteControl: options.alsoEnableRemoteControl,
      customizing: Boolean(options.customizing),
      selectedSessionIds: options.sessionIds ? [...options.sessionIds] : [],
      selectedAgentIds: [],
      loading: true,
      committing: false,
    };
    notifyPanel();

    try {
      const request: OwnershipBatchPreviewRequest = {
        scope,
        ...(options.agentId ? { agentId: options.agentId } : {}),
        ...(options.sessionIds ? { sessionIds: options.sessionIds } : {}),
        includeItems: true,
      };
      const preview = unwrap(await window.electron.ownership.previewBatch(request));
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      const defaults = defaultSelectionFromPreview(preview);
      panel = {
        ...panel,
        loading: false,
        preview,
        selectedSessionIds: defaults.sessionIds,
        selectedAgentIds: defaults.agentIds,
        error: preview.eligible ? undefined : preview.reason,
      };
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration() || !panel) return;
      panel = { ...panel, loading: false, error: toErrorCode(error) };
    }
    notifyPanel();
  },

  /**
   * Entry point when user toggles ON Cloud Sync (or toggles ON Mobile Remote Control while Cloud Sync is OFF).
   * If unassociated legacy history exists and has no prior decision in this account/space, opens the one-time
   * consent modal before committing the switch; otherwise enables immediately.
   */
  async requestEnableCloudSync(options: { alsoEnableRemoteControl?: boolean } = {}): Promise<boolean> {
    const summary = await this.refreshSummary();
    const hasLegacy = Boolean(
      summary?.account
      && summary.decision === null
      && (summary.unassociatedSessionCount > 0 || summary.unassociatedAgentCount > 0),
    );
    if (hasLegacy) {
      await this.openBatch({
        mode: LegacyBatchModalMode.EnableCloudSync,
        scope: OwnershipBatchScope.AllLegacy,
        alsoEnableRemoteControl: options.alsoEnableRemoteControl,
      });
      return false;
    }
    const previouslyRecovered = remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly;
    const saved = await remoteSettingsService.submit({
      cloudSyncEnabled: true,
      ...(options.alsoEnableRemoteControl ? { remoteControlEnabled: true } : {}),
    });
    if (saved) {
      if (!previouslyRecovered && remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly) {
        showToast(i18nService.t('cloudSyncRecoveryNewTasksOnly'));
      }
      void this.refreshSummary();
    }
    return saved;
  },

  async switchScope(scope: OwnershipBatchScope, customizing = false): Promise<void> {
    if (!panel || panel.committing) return;
    await this.openBatch({
      mode: panel.mode,
      scope,
      agentId: panel.agentId,
      sessionIds: scope === OwnershipBatchScope.Selected ? panel.initialSessionIds : undefined,
      customizing,
      alsoEnableRemoteControl: panel.alsoEnableRemoteControl,
    });
  },

  setCustomizing(customizing: boolean): void {
    if (!panel || panel.committing) return;
    panel = { ...panel, customizing };
    notifyPanel();
  },

  toggleTaskSelection(sessionId: string): void {
    if (!panel || panel.committing) return;
    const set = new Set(panel.selectedSessionIds);
    if (set.has(sessionId)) set.delete(sessionId);
    else set.add(sessionId);
    panel = { ...panel, selectedSessionIds: [...set] };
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

  async enableWithoutHistory(): Promise<void> {
    const current = panel;
    if (!current || current.committing || current.loading) return;
    const gen = currentGeneration();
    const reqSeq = sequence;
    const accountGeneration = current.preview?.accountGeneration ?? summarySnapshot.summary?.accountGeneration;

    panel = { ...current, committing: true, error: undefined };
    notifyPanel();

    try {
      if (current.mode === LegacyBatchModalMode.EnableCloudSync) {
        const saved = await remoteSettingsService.submit({
          cloudSyncEnabled: true,
          ...(current.alsoEnableRemoteControl ? { remoteControlEnabled: true } : {}),
        });
        if (reqSeq !== sequence || gen !== currentGeneration()) return;
        if (!saved) {
          panel = { ...current, committing: false, error: enableError() };
          notifyPanel();
          return;
        }
      }
      if (accountGeneration) {
        await window.electron.ownership.dismissLegacyPrompt({ accountGeneration });
      }
      if (reqSeq !== sequence || gen !== currentGeneration()) return;
      panel = null;
      notifyPanel();
      showToast(i18nService.t(current.mode === LegacyBatchModalMode.EnableCloudSync && !current.openedAfterIdentityRecovery
        && remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly ? 'cloudSyncRecoveryNewTasksOnly' : 'cloudSyncLegacyDismissedToast'));
      void this.refreshSummary();
    } catch (error) {
      if (reqSeq !== sequence || gen !== currentGeneration()) return;
      panel = { ...current, committing: false, error: toErrorCode(error) };
      notifyPanel();
    }
  },

  async commit(): Promise<OwnershipBatchCommitResult | null> {
    const current = panel;
    if (!current || current.committing || current.loading) return null;
    const gen = currentGeneration();
    const reqSeq = sequence;

    panel = { ...current, committing: true, error: undefined };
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
        const saved = await remoteSettingsService.submit({
          cloudSyncEnabled: true,
          ...(current.alsoEnableRemoteControl ? { remoteControlEnabled: true } : {}),
        });
        if (reqSeq !== sequence || gen !== currentGeneration()) return null;
        if (!saved) {
          panel = { ...current, committing: false, error: enableError() };
          notifyPanel();
          return null;
        }
      }

      if (current.mode === LegacyBatchModalMode.EnableCloudSync && !current.openedAfterIdentityRecovery && remoteSettingsService.getSnapshot().state?.recoveryNewTasksOnly) {
        await window.electron.ownership.dismissLegacyPrompt({ accountGeneration: targetPreview.accountGeneration });
        if (reqSeq !== sequence || gen !== currentGeneration()) return null;
        panel = null;
        notifyPanel();
        showToast(i18nService.t('cloudSyncRecoveryNewTasksOnly'));
        void this.refreshSummary();
        return null;
      }

      const requestId = crypto.randomUUID();
      const result = unwrap(await window.electron.ownership.commitBatch({
        planId: targetPreview.planId,
        planVersion: targetPreview.planVersion,
        accountGeneration: targetPreview.accountGeneration,
        requestId,
      }));
      if (reqSeq !== sequence || gen !== currentGeneration()) return null;

      void this.refreshSummary();

      if (result.status === OwnershipBatchStatus.Completed && result.deferredAgentIds.length === 0) {
        panel = null;
        notifyPanel();
        showToast(
          i18nService.t('cloudSyncBatchCompletedToast')
            .replace('{count}', String(result.committedSessionIds.length)),
        );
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
    if (!current || current.committing) return;
    if (current.mode === LegacyBatchModalMode.AutoPrompt && !current.result) {
      await this.enableWithoutHistory();
      return;
    }
    sequence += 1;
    panel = null;
    notifyPanel();
  },

  close(): void {
    if (panel?.committing) return;
    sequence += 1;
    panel = null;
    notifyPanel();
  },

  start(): () => void {
    let gen = currentGeneration();
    const unsubscribeStore = store.subscribe(() => {
      if (currentGeneration() === gen) return;
      gen = currentGeneration();
      sequence += 1;
      panel = null;
      summarySnapshot = { summary: null, loading: false };
      notifyPanel();
      notifySummary();
      if (store.getState().auth.isLoggedIn) {
        void this.refreshSummary();
      }
    });
    const unsubscribeChanged = window.electron?.ownership?.onChanged?.(() => {
      if (store.getState().auth.isLoggedIn) {
        void this.refreshSummary();
      }
    });
    const unsubscribeProgress = window.electron?.ownership?.onBatchProgress?.(event => {
      if (!panel || !panel.committing) return;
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
