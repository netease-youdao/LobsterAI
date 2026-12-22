import { ProviderName } from '@shared/providers/constants';
import { LobsterAIRequestCapability } from '@shared/providers/lobsterAIRequestOptions';
import { ModelThinkingLevel, OpenClawThinkingLevel } from '@shared/providers/modelThinking';
import { describe, expect, test, vi } from 'vitest';

import { AgentId } from '../../shared/agent/constants';
import { ModelPresetId } from '../../shared/modelPresets/constants';
import { CoworkUiEvent } from '../components/cowork/constants';
import {
  type Model,
  ServerModelLoadStatus,
  setDefaultSelectedModel,
  setSelectedModel,
} from '../store/slices/modelSlice';
import {
  cancelPendingCoworkDeepLink,
  type CoworkDeepLinkDeps,
  CoworkDeepLinkModelStatus,
  executeCoworkDeepLink,
  findDeepLinkServerModel,
} from './coworkDeepLink';

const serverModel = (overrides: Partial<Model> = {}): Model => ({
  id: 'kimi-k3.2-flash',
  name: 'Kimi-K3.2-Flash',
  provider: 'LobsterAI',
  providerKey: ProviderName.LobsteraiServer,
  isServerModel: true,
  accessible: true,
  busy: false,
  ...overrides,
});

const customModel = (overrides: Partial<Model> = {}): Model => ({
  id: 'kimi-k3.2-flash',
  name: 'Custom Kimi',
  provider: 'OpenAI',
  providerKey: ProviderName.OpenAI,
  isServerModel: false,
  ...overrides,
});

interface MockStoreState {
  auth: { isLoggedIn: boolean; accountGeneration: number };
  agent: { currentAgentId: string };
  cowork: { currentSessionId: string | null };
  model: { availableModels: Model[]; serverModelLoadStatus: ServerModelLoadStatus };
}

const createHarness = (initial: Partial<MockStoreState> = {}) => {
  const state: MockStoreState = {
    auth: { isLoggedIn: true, accountGeneration: 1, ...initial.auth },
    agent: { currentAgentId: AgentId.Main, ...initial.agent },
    cowork: { currentSessionId: null, ...initial.cowork },
    model: {
      availableModels: [serverModel()],
      serverModelLoadStatus: ServerModelLoadStatus.Ready,
      ...initial.model,
    },
  };
  const dispatched: unknown[] = [];
  const windowEvents: Array<{ name: string; detail: unknown }> = [];
  const switchAgent = vi.fn((agentId: string) => {
    state.agent.currentAgentId = agentId;
    state.cowork.currentSessionId = null;
  });
  const updateAgent = vi.fn(async () => ({ id: AgentId.Main } as never));
  const clearSession = vi.fn(() => {
    state.cowork.currentSessionId = null;
  });
  const loadSessions = vi.fn(async () => undefined);
  const refreshServerModels = vi.fn(async () => true);
  const onOpenCowork = vi.fn();
  const warn = vi.fn();
  const translations: Record<string, string> = {
    deepLinkModelBusy: 'Busy:{model}',
    deepLinkModelLoginRequired: 'Login:{model}',
    deepLinkModelUnavailable: 'Unavailable:{model}',
  };

  const deps: CoworkDeepLinkDeps = {
    getState: () => state as never,
    dispatch: (action) => {
      dispatched.push(action);
      return action;
    },
    switchAgent,
    updateAgent,
    clearSession,
    loadSessions,
    refreshServerModels,
    translate: (key) => translations[key] ?? key,
    dispatchWindowEvent: (name, detail) => {
      windowEvents.push({ name, detail });
    },
    scheduleFocus: (callback) => callback(),
    warn,
  };

  return {
    state,
    deps,
    dispatched,
    windowEvents,
    switchAgent,
    updateAgent,
    clearSession,
    loadSessions,
    refreshServerModels,
    onOpenCowork,
    warn,
  };
};

describe('findDeepLinkServerModel', () => {
  test('prefers official server model over same-id custom model and matches case-insensitively or by presetId', () => {
    const official = serverModel();
    const custom = customModel();
    const preset = serverModel({
      id: 'preset:balanced',
      name: 'Balanced',
      presetId: ModelPresetId.Balanced,
    });

    expect(findDeepLinkServerModel([custom, official], 'kimi-k3.2-flash')).toEqual(official);
    expect(findDeepLinkServerModel([custom, official], 'Kimi-K3.2-Flash')).toEqual(official);
    expect(findDeepLinkServerModel([custom, preset], ModelPresetId.Balanced)).toEqual(preset);
    expect(findDeepLinkServerModel([custom], 'kimi-k3.2-flash')).toBeUndefined();
  });

  test('matches across -YoudaoInner suffix so one banner works for both public and employee accounts', () => {
    const inner = serverModel({
      id: 'kimi-k3.2-flash-YoudaoInner',
      name: 'Kimi-K3.2-Flash',
    });
    const publicModel = serverModel({
      id: 'kimi-k3.2-flash',
      name: 'Kimi-K3.2-Flash',
    });

    expect(findDeepLinkServerModel([inner], 'kimi-k3.2-flash')).toEqual(inner);
    expect(findDeepLinkServerModel([publicModel], 'kimi-k3.2-flash-YoudaoInner')).toEqual(publicModel);
    expect(findDeepLinkServerModel([inner, publicModel], 'kimi-k3.2-flash')).toEqual(publicModel);
  });
});

describe('executeCoworkDeepLink', () => {
  test('switches back to main agent, prefills prompt, and focuses input without switching model', async () => {
    const h = createHarness({
      agent: { currentAgentId: 'expert-writer' },
      cowork: { currentSessionId: 'session-old' },
    });

    const result = await executeCoworkDeepLink({
      prefillPrompt: '  2026年快要结束了，请给我写一封信吧。  ',
      shouldClearInput: false,
      onOpenCowork: h.onOpenCowork,
    }, h.deps);

    expect(result).toEqual({ modelStatus: CoworkDeepLinkModelStatus.Skipped });
    expect(h.switchAgent).toHaveBeenCalledWith(AgentId.Main);
    expect(h.loadSessions).toHaveBeenCalledWith(AgentId.Main);
    expect(h.clearSession).toHaveBeenCalledWith({ restoreAgentSkills: true });
    expect(h.onOpenCowork).toHaveBeenCalledTimes(1);
    expect(h.dispatched).toContainEqual(expect.objectContaining({
      type: 'cowork/setDraftPrompt',
      payload: { sessionId: '__home__', draft: '2026年快要结束了，请给我写一封信吧。' },
    }));
    expect(h.windowEvents).toContainEqual({
      name: CoworkUiEvent.FocusInput,
      detail: { resetCollaborationMode: true, text: '2026年快要结束了，请给我写一封信吧。' },
    });
    expect(h.refreshServerModels).not.toHaveBeenCalled();
    expect(h.updateAgent).not.toHaveBeenCalled();
  });

  test('switches main agent model and combines with prefill prompt when target server model is ready', async () => {
    const newModel = serverModel({
      id: 'kimi-k3.2-flash',
      name: 'Kimi-K3.2-Flash',
      supportsThinking: true,
      requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
      thinkingConfig: {
        options: [
          { level: ModelThinkingLevel.Low, openclawLevel: OpenClawThinkingLevel.Low },
          { level: ModelThinkingLevel.High, openclawLevel: OpenClawThinkingLevel.High },
        ],
        defaultLevel: ModelThinkingLevel.High,
      },
    });
    const h = createHarness({
      agent: { currentAgentId: 'expert-data' },
      model: { availableModels: [newModel], serverModelLoadStatus: ServerModelLoadStatus.Ready },
    });

    const result = await executeCoworkDeepLink({
      modelId: 'kimi-k3.2-flash',
      prefillPrompt: '帮我写一封 2026 年终回顾信',
      shouldClearInput: true,
      onOpenCowork: h.onOpenCowork,
    }, h.deps);

    expect(result).toEqual({ modelStatus: CoworkDeepLinkModelStatus.Switched, model: newModel });
    expect(h.refreshServerModels).not.toHaveBeenCalled();
    expect(h.updateAgent).toHaveBeenCalledWith(AgentId.Main, {
      model: 'lobsterai-server/kimi-k3.2-flash',
      thinkingLevel: ModelThinkingLevel.High,
    });
    expect(h.dispatched).toContainEqual(setSelectedModel({ agentId: AgentId.Main, model: newModel }));
    expect(h.dispatched).toContainEqual(setDefaultSelectedModel(newModel));
    expect(h.windowEvents).toContainEqual({
      name: CoworkUiEvent.FocusInput,
      detail: { resetCollaborationMode: true, text: '帮我写一封 2026 年终回顾信' },
    });
  });

  test('refreshes server models when newly launched model is not yet in store and then switches', async () => {
    const freshModel = serverModel({ id: 'deepseek-v5', name: 'DeepSeek-V5' });
    const h = createHarness({
      model: { availableModels: [], serverModelLoadStatus: ServerModelLoadStatus.Loading },
    });
    h.refreshServerModels.mockImplementation(async () => {
      h.state.model.availableModels = [freshModel];
      h.state.model.serverModelLoadStatus = ServerModelLoadStatus.Ready;
      return true;
    });

    const result = await executeCoworkDeepLink({
      modelId: 'deepseek-v5',
      shouldClearInput: true,
      onOpenCowork: h.onOpenCowork,
    }, h.deps);

    expect(h.refreshServerModels).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ modelStatus: CoworkDeepLinkModelStatus.Switched, model: freshModel });
    expect(h.updateAgent).toHaveBeenCalledWith(AgentId.Main, {
      model: 'lobsterai-server/deepseek-v5',
      thinkingLevel: '',
    });
    expect(h.windowEvents).toContainEqual({
      name: CoworkUiEvent.FocusInput,
      detail: { clear: true, resetCollaborationMode: true },
    });
  });

  test('shows restrictionHint toast and refuses to switch when model is inaccessible or busy', async () => {
    const locked = serverModel({
      id: 'pro-model',
      name: 'Pro Model',
      accessible: false,
      restrictionHint: '订阅套餐可用',
    });
    const hLocked = createHarness({
      model: { availableModels: [locked], serverModelLoadStatus: ServerModelLoadStatus.Ready },
    });

    const lockedResult = await executeCoworkDeepLink({
      modelId: 'pro-model',
      shouldClearInput: false,
      onOpenCowork: hLocked.onOpenCowork,
    }, hLocked.deps);

    expect(lockedResult).toEqual({ modelStatus: CoworkDeepLinkModelStatus.Inaccessible, model: locked });
    expect(hLocked.updateAgent).not.toHaveBeenCalled();
    expect(hLocked.windowEvents).toContainEqual({ name: 'app:showToast', detail: '订阅套餐可用' });

    const loggedOutLocked = serverModel({ id: 'pro-model', name: 'Pro Model', accessible: false });
    const hGuest = createHarness({
      auth: { isLoggedIn: false, accountGeneration: 1 },
      model: { availableModels: [loggedOutLocked], serverModelLoadStatus: ServerModelLoadStatus.Ready },
    });
    await executeCoworkDeepLink({
      modelId: 'pro-model',
      shouldClearInput: false,
      onOpenCowork: hGuest.onOpenCowork,
    }, hGuest.deps);
    expect(hGuest.windowEvents).toContainEqual({ name: 'app:showToast', detail: 'Login:Pro Model' });

    const busy = serverModel({ id: 'busy-model', name: 'Busy Model', busy: true });
    const hBusy = createHarness({
      model: { availableModels: [busy], serverModelLoadStatus: ServerModelLoadStatus.Ready },
    });
    const busyResult = await executeCoworkDeepLink({
      modelId: 'busy-model',
      shouldClearInput: false,
      onOpenCowork: hBusy.onOpenCowork,
    }, hBusy.deps);
    expect(busyResult).toEqual({ modelStatus: CoworkDeepLinkModelStatus.Busy, model: busy });
    expect(hBusy.updateAgent).not.toHaveBeenCalled();
    expect(hBusy.windowEvents).toContainEqual({ name: 'app:showToast', detail: 'Busy:Busy Model' });
  });

  test('falls back silently when target model is missing even after refresh', async () => {
    const h = createHarness({
      model: { availableModels: [], serverModelLoadStatus: ServerModelLoadStatus.Ready },
    });

    const result = await executeCoworkDeepLink({
      modelId: 'retired-model',
      prefillPrompt: '保留预填文案',
      shouldClearInput: false,
      onOpenCowork: h.onOpenCowork,
    }, h.deps);

    expect(h.refreshServerModels).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ modelStatus: CoworkDeepLinkModelStatus.NotFound });
    expect(h.warn).toHaveBeenCalled();
    expect(h.updateAgent).not.toHaveBeenCalled();
    expect(h.windowEvents).not.toContainEqual(expect.objectContaining({ name: 'app:showToast' }));
  });

  test('cancels in-flight model switch when cancelled or account/session changes during refresh', async () => {
    const freshModel = serverModel({ id: 'deepseek-v5', name: 'DeepSeek-V5' });
    const h = createHarness({
      model: { availableModels: [], serverModelLoadStatus: ServerModelLoadStatus.Loading },
    });
    h.refreshServerModels.mockImplementation(async () => {
      h.state.model.availableModels = [freshModel];
      cancelPendingCoworkDeepLink();
      return true;
    });

    const result = await executeCoworkDeepLink({
      modelId: 'deepseek-v5',
      shouldClearInput: false,
      onOpenCowork: h.onOpenCowork,
    }, h.deps);

    expect(result).toEqual({ modelStatus: CoworkDeepLinkModelStatus.Cancelled });
    expect(h.updateAgent).not.toHaveBeenCalled();
  });
});
