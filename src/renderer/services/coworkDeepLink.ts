import type { UnknownAction } from '@reduxjs/toolkit';

import { AgentId } from '../../shared/agent/constants';
import { CoworkUiEvent } from '../components/cowork/constants';
import { store } from '../store';
import { setSidebarRevealAgentId } from '../store/slices/agentSlice';
import {
  clearDraftAttachments,
  clearDraftBrowserAnnotationBatches,
  clearDraftSelectedTextSnippets,
  setDraftCollaborationMode,
  setDraftKitIds,
  setDraftPrompt,
} from '../store/slices/coworkSlice';
import { clearActiveKits } from '../store/slices/kitSlice';
import {
  type Model,
  ServerModelLoadStatus,
  setDefaultSelectedModel,
  setSelectedModel,
} from '../store/slices/modelSlice';
import { clearSelection } from '../store/slices/quickActionSlice';
import { CoworkCollaborationMode } from '../types/cowork';
import { toOpenClawModelRef } from '../utils/openclawModelRef';
import { agentService } from './agent';
import { authService } from './auth';
import { coworkService } from './cowork';
import { i18nService } from './i18n';
import { resolveModelThinkingLevel } from './newTaskModelSelection';

const HOME_DRAFT_KEY = '__home__';
const APP_SHOW_TOAST_EVENT = 'app:showToast';

export const CoworkDeepLinkModelStatus = {
  Skipped: 'skipped',
  Switched: 'switched',
  NotFound: 'not_found',
  Busy: 'busy',
  Inaccessible: 'inaccessible',
  PersistFailed: 'persist_failed',
  Cancelled: 'cancelled',
} as const;

export type CoworkDeepLinkModelStatus =
  typeof CoworkDeepLinkModelStatus[keyof typeof CoworkDeepLinkModelStatus];

export interface CoworkDeepLinkRequest {
  modelId?: string;
  prefillPrompt?: string;
  shouldClearInput: boolean;
  onOpenCowork: () => void;
}

export interface CoworkDeepLinkResult {
  modelStatus: CoworkDeepLinkModelStatus;
  model?: Model;
}

export interface CoworkDeepLinkDeps {
  getState: typeof store.getState;
  dispatch: (action: UnknownAction) => unknown;
  switchAgent: typeof agentService.switchAgent;
  updateAgent: typeof agentService.updateAgent;
  clearSession: typeof coworkService.clearSession;
  loadSessions: typeof coworkService.loadSessions;
  refreshServerModels: typeof authService.refreshServerModels;
  translate: (key: string) => string;
  dispatchWindowEvent: (name: string, detail?: unknown) => void;
  scheduleFocus: (callback: () => void) => void;
  warn: (message: string, detail?: unknown) => void;
}

const defaultDeps: CoworkDeepLinkDeps = {
  getState: () => store.getState(),
  dispatch: (action) => store.dispatch(action),
  switchAgent: (agentId, options) => agentService.switchAgent(agentId, options),
  updateAgent: (agentId, updates) => agentService.updateAgent(agentId, updates),
  clearSession: (options) => coworkService.clearSession(options),
  loadSessions: (agentId) => coworkService.loadSessions(agentId),
  refreshServerModels: () => authService.refreshServerModels(),
  translate: (key) => i18nService.t(key),
  dispatchWindowEvent: (name, detail) => {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  },
  scheduleFocus: (callback) => {
    window.setTimeout(callback, 0);
  },
  warn: (message, detail) => {
    console.warn(message, detail);
  },
};

let coworkDeepLinkRequestSeq = 0;

export const cancelPendingCoworkDeepLink = (): void => {
  coworkDeepLinkRequestSeq += 1;
};

const stripYoudaoInnerSuffix = (modelId: string): string => (
  modelId.replace(/-YoudaoInner$/i, '')
);

/**
 * Matches a server-configured model ID against official server models in `availableModels`.
 * Prefers exact ID match, then case-insensitive ID match, then matching across the
 * `-YoudaoInner` employee/public model ID suffix, then server model preset ID match.
 */
export const findDeepLinkServerModel = (
  availableModels: readonly Model[],
  modelId: string,
): Model | undefined => {
  const normalized = modelId.trim();
  if (!normalized) return undefined;
  const serverModels = availableModels.filter(model => model.isServerModel === true);
  const exact = serverModels.find(model => model.id === normalized);
  if (exact) return exact;
  const lower = normalized.toLowerCase();
  const caseInsensitive = serverModels.find(model => model.id.toLowerCase() === lower);
  if (caseInsensitive) return caseInsensitive;
  const strippedLower = stripYoudaoInnerSuffix(normalized).toLowerCase();
  const suffixMatched = serverModels.find(
    model => stripYoudaoInnerSuffix(model.id).toLowerCase() === strippedLower,
  );
  if (suffixMatched) return suffixMatched;
  return serverModels.find(model => model.presetId === normalized);
};

/**
 * Opens a fresh New Task composer on the main agent, optionally prefilling a prompt and/or
 * switching the main agent's selected model to the target server model.
 */
export const executeCoworkDeepLink = async (
  request: CoworkDeepLinkRequest,
  deps: CoworkDeepLinkDeps = defaultDeps,
): Promise<CoworkDeepLinkResult> => {
  const requestId = ++coworkDeepLinkRequestSeq;
  const initialState = deps.getState();
  const accountGeneration = initialState.auth.accountGeneration;
  const normalizedPrompt = request.prefillPrompt?.trim() || undefined;
  const normalizedModelId = request.modelId?.trim() || undefined;

  if (initialState.agent.currentAgentId !== AgentId.Main) {
    deps.switchAgent(AgentId.Main);
    deps.dispatch(setSidebarRevealAgentId(AgentId.Main));
    void deps.loadSessions(AgentId.Main);
  }
  deps.clearSession({ restoreAgentSkills: true });
  deps.dispatch(clearSelection());
  deps.dispatch(clearActiveKits());
  deps.dispatch(setDraftKitIds({ draftKey: HOME_DRAFT_KEY, kitIds: [] }));
  deps.dispatch(setDraftCollaborationMode({
    draftKey: HOME_DRAFT_KEY,
    mode: CoworkCollaborationMode.Default,
  }));

  if (normalizedPrompt) {
    deps.dispatch(clearDraftAttachments(HOME_DRAFT_KEY));
    deps.dispatch(clearDraftSelectedTextSnippets(HOME_DRAFT_KEY));
    deps.dispatch(clearDraftBrowserAnnotationBatches(HOME_DRAFT_KEY));
    deps.dispatch(setDraftPrompt({ sessionId: HOME_DRAFT_KEY, draft: normalizedPrompt }));
  }

  request.onOpenCowork();
  deps.scheduleFocus(() => {
    deps.dispatchWindowEvent(
      CoworkUiEvent.FocusInput,
      normalizedPrompt
        ? { resetCollaborationMode: true, text: normalizedPrompt }
        : { clear: request.shouldClearInput, resetCollaborationMode: true },
    );
  });

  if (!normalizedModelId) {
    return { modelStatus: CoworkDeepLinkModelStatus.Skipped };
  }

  const isStale = (): boolean => {
    if (requestId !== coworkDeepLinkRequestSeq) return true;
    const latest = deps.getState();
    return latest.auth.accountGeneration !== accountGeneration
      || Boolean(latest.cowork.currentSessionId)
      || latest.agent.currentAgentId !== AgentId.Main;
  };

  let state = deps.getState();
  let targetModel = findDeepLinkServerModel(state.model.availableModels, normalizedModelId);
  if (!targetModel || state.model.serverModelLoadStatus !== ServerModelLoadStatus.Ready) {
    try {
      await deps.refreshServerModels();
    } catch {
      // Fall back to whatever models are currently loaded in the store.
    }
    if (isStale()) {
      return { modelStatus: CoworkDeepLinkModelStatus.Cancelled };
    }
    state = deps.getState();
    targetModel = findDeepLinkServerModel(state.model.availableModels, normalizedModelId);
  }

  if (!targetModel) {
    deps.warn('[CoworkDeepLink] target server model not found:', normalizedModelId);
    return { modelStatus: CoworkDeepLinkModelStatus.NotFound };
  }

  if (targetModel.busy === true) {
    deps.dispatchWindowEvent(
      APP_SHOW_TOAST_EVENT,
      deps.translate('deepLinkModelBusy').replace('{model}', targetModel.name),
    );
    return { modelStatus: CoworkDeepLinkModelStatus.Busy, model: targetModel };
  }

  if (targetModel.accessible === false) {
    const restriction = targetModel.restrictionHint?.trim()
      || (state.auth.isLoggedIn
        ? deps.translate('deepLinkModelUnavailable').replace('{model}', targetModel.name)
        : deps.translate('deepLinkModelLoginRequired').replace('{model}', targetModel.name));
    deps.dispatchWindowEvent(APP_SHOW_TOAST_EVENT, restriction);
    return { modelStatus: CoworkDeepLinkModelStatus.Inaccessible, model: targetModel };
  }

  const thinkingLevel = targetModel.presetId
    ? ''
    : resolveModelThinkingLevel(targetModel, '') ?? '';
  const modelRef = targetModel.presetId ? targetModel.id : toOpenClawModelRef(targetModel);
  const updatedAgent = await deps.updateAgent(AgentId.Main, {
    model: modelRef,
    thinkingLevel,
  });
  if (isStale()) {
    return { modelStatus: CoworkDeepLinkModelStatus.Cancelled, model: targetModel };
  }
  if (!updatedAgent) {
    deps.warn('[CoworkDeepLink] failed to persist main agent model:', modelRef);
    return { modelStatus: CoworkDeepLinkModelStatus.PersistFailed, model: targetModel };
  }

  deps.dispatch(setSelectedModel({ agentId: AgentId.Main, model: targetModel }));
  deps.dispatch(setDefaultSelectedModel(targetModel));
  return { modelStatus: CoworkDeepLinkModelStatus.Switched, model: targetModel };
};
