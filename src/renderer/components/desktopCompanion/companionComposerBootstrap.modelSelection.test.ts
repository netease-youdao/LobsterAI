import { AgentId, AgentSource } from '@shared/agent';
import { ModelPresetId, modelPresetModelId } from '@shared/modelPresets/constants';
import { OpenClawProviderId, ProviderName } from '@shared/providers/constants';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { setEnterpriseAccountContext } from '../../features/enterpriseAccount/enterpriseAccountSlice';
import { agentService } from '../../services/agent';
import { authService } from '../../services/auth';
import { store } from '../../store';
import { setAgents, setCurrentAgentId } from '../../store/slices/agentSlice';
import { setLoggedOut } from '../../store/slices/authSlice';
import { clearServerModels, selectAgentSelectedModel } from '../../store/slices/modelSlice';
import { bootstrapCompanionComposer } from './companionComposerBootstrap';

const FAST_MODEL_ID = modelPresetModelId(ModelPresetId.Balanced);
const FAST_MODEL_REF = `${OpenClawProviderId.LobsteraiServer}/${FAST_MODEL_ID}`;

const mocks = vi.hoisted(() => ({
  defaultModel: 'kimi-k3',
  defaultModelProvider: 'moonshot',
}));

vi.mock('../../services/config', () => ({
  configService: {
    init: vi.fn(async () => {}),
    getConfig: () => ({
      language: 'zh',
      api: { key: '', baseUrl: '' },
      model: {
        availableModels: [],
        defaultModel: mocks.defaultModel,
        defaultModelProvider: mocks.defaultModelProvider,
      },
      providers: {
        [ProviderName.Moonshot]: {
          enabled: true,
          models: [{ id: 'kimi-k3', name: 'Kimi K3', supportsImage: false }],
        },
      },
    }),
  },
}));
vi.mock('../../services/cowork', () => ({ coworkService: { loadConfig: vi.fn(async () => {}) } }));
vi.mock('../../services/i18n', () => ({ i18nService: { initialize: vi.fn(async () => {}), setLanguage: vi.fn() } }));
vi.mock('../../services/typography', () => ({ applyTypographyPreferences: vi.fn() }));
vi.mock('./companionTheme', () => ({ synchronizeCompanionTheme: vi.fn() }));

const cachedUser = {
  yid: 'user@example.com',
  userId: '10805',
  nickname: 'Tester',
  avatarUrl: null,
};

const fastServerModel = {
  modelId: FAST_MODEL_ID,
  presetId: ModelPresetId.Balanced,
  modelName: '快速',
  provider: 'LobsterAI',
  apiFormat: 'openai',
  accessible: true,
};

const makeMainAgent = (model: string) => ({
  id: AgentId.Main,
  name: 'Main Agent',
  description: '',
  systemPrompt: '',
  identity: '',
  model,
  thinkingLevel: '',
  workingDirectory: '',
  icon: '',
  skillIds: [],
  subagentAllowAgentIds: [],
  enabled: true,
  pinned: false,
  pinOrder: null,
  isDefault: true,
  source: AgentSource.Custom,
  presetId: '',
  createdAt: 1,
  updatedAt: 1,
});

const stubElectron = ({
  cachedSnapshot,
  getUser,
  getModels,
  mainModel,
}: {
  cachedSnapshot: unknown;
  getUser: ReturnType<typeof vi.fn>;
  getModels: ReturnType<typeof vi.fn>;
  mainModel: string;
}) => {
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    electron: {
      auth: {
        getCachedSnapshot: vi.fn().mockResolvedValue(cachedSnapshot),
        getUser,
        getModels,
        getPricingCatalog: vi.fn().mockResolvedValue({ success: true, textModels: [] }),
        getProfileSummary: vi.fn().mockResolvedValue({ success: false }),
        onSessionChanged: vi.fn(() => () => undefined),
      },
      agents: {
        list: vi.fn().mockResolvedValue([makeMainAgent(mainModel)]),
        onChanged: vi.fn(() => () => undefined),
      },
      enterpriseAccount: {
        getContext: vi.fn().mockResolvedValue({ success: true, context: null }),
      },
      modelPresets: {
        getPreferences: vi.fn().mockResolvedValue({ success: true, data: {} }),
      },
      log: { fromRenderer: vi.fn() },
    },
  });
};

beforeEach(() => {
  mocks.defaultModel = 'kimi-k3';
  mocks.defaultModelProvider = ProviderName.Moonshot;
  authService.destroy();
  store.dispatch(setLoggedOut());
  store.dispatch(clearServerModels());
  store.dispatch(setEnterpriseAccountContext(null));
  store.dispatch(setAgents([]));
  store.dispatch(setCurrentAgentId(AgentId.Main));
  vi.clearAllMocks();
});

afterEach(() => {
  authService.destroy();
  store.dispatch(setLoggedOut());
  store.dispatch(clearServerModels());
  store.dispatch(setEnterpriseAccountContext(null));
  store.dispatch(setAgents([]));
  vi.unstubAllGlobals();
});

describe('companion composer cold-open model selection', () => {
  test('keeps main agent fast preset instead of falling back to custom Kimi on first open', async () => {
    let resolveLiveUser!: (value: unknown) => void;
    const getUser = vi.fn(() => new Promise(resolve => { resolveLiveUser = resolve; }));
    const getModels = vi.fn().mockResolvedValue({ success: true, models: [fastServerModel] });
    stubElectron({
      cachedSnapshot: {
        success: true,
        hasCredentials: true,
        cachedUser,
        cachedQuota: null,
        cachedModels: [fastServerModel],
        cachedEnterpriseContext: null,
      },
      getUser,
      getModels,
      mainModel: FAST_MODEL_REF,
    });

    const loadedGeneration = await bootstrapCompanionComposer();
    const state = store.getState();
    const mainAgent = state.agent.agents.find(agent => agent.id === AgentId.Main);

    expect(loadedGeneration).toBe(state.auth.accountGeneration);
    expect(mainAgent?.model).toBe(FAST_MODEL_REF);
    expect(selectAgentSelectedModel(state.model, AgentId.Main, mainAgent?.model ?? '').id).toBe(FAST_MODEL_ID);

    // Completing the background live refresh for the same account must not clear agents.
    resolveLiveUser({ success: true, user: cachedUser, quota: null, enterpriseContext: null });
    await vi.waitFor(() => { expect(getModels).toHaveBeenCalledOnce(); });
    await vi.waitFor(() => {
      const next = store.getState();
      const refreshedMain = next.agent.agents.find(agent => agent.id === AgentId.Main);
      expect(refreshedMain?.model).toBe(FAST_MODEL_REF);
      expect(selectAgentSelectedModel(next.model, AgentId.Main, refreshedMain?.model ?? '').id).toBe(FAST_MODEL_ID);
    });
  });

  test('preserves a plan defaultModel when cached server models hydrate before applyAppConfigToStore', async () => {
    mocks.defaultModel = FAST_MODEL_ID;
    mocks.defaultModelProvider = ProviderName.LobsteraiServer;
    stubElectron({
      cachedSnapshot: {
        success: true,
        hasCredentials: true,
        cachedUser,
        cachedQuota: null,
        cachedModels: [fastServerModel],
        cachedEnterpriseContext: null,
      },
      getUser: vi.fn().mockResolvedValue({ success: true, user: cachedUser, quota: null, enterpriseContext: null }),
      getModels: vi.fn().mockResolvedValue({ success: true, models: [fastServerModel] }),
      mainModel: '',
    });

    await bootstrapCompanionComposer();

    const { model } = store.getState();
    expect(model.defaultSelectedModel.id).toBe(FAST_MODEL_ID);
    expect(model.defaultSelectedModel.providerKey).toBe(ProviderName.LobsteraiServer);
  });

  test('advances accountGeneration past the returned generation when auth restores without a cached snapshot', async () => {
    let resolveLiveUser!: (value: unknown) => void;
    const getUser = vi.fn(() => new Promise(resolve => { resolveLiveUser = resolve; }));
    const getModels = vi.fn().mockResolvedValue({ success: true, models: [fastServerModel] });
    stubElectron({
      cachedSnapshot: {
        success: true,
        hasCredentials: true,
        cachedUser: null,
        cachedQuota: null,
        cachedModels: null,
        cachedEnterpriseContext: null,
      },
      getUser,
      getModels,
      mainModel: FAST_MODEL_REF,
    });

    const loadedGeneration = await bootstrapCompanionComposer();
    expect(store.getState().auth.accountGeneration).toBe(loadedGeneration);

    resolveLiveUser({ success: true, user: cachedUser, quota: null, enterpriseContext: null });
    await vi.waitFor(() => { expect(getModels).toHaveBeenCalledOnce(); });
    await vi.waitFor(() => {
      expect(store.getState().auth.accountGeneration).toBeGreaterThan(loadedGeneration);
    });
    // `accountSessionBoundary` clears agents on the account transition; reloading restores the fast preset.
    expect(store.getState().agent.agents).toEqual([]);
    await agentService.loadAgents();
    const recovered = store.getState();
    const mainAgent = recovered.agent.agents.find(agent => agent.id === AgentId.Main);
    expect(selectAgentSelectedModel(recovered.model, AgentId.Main, mainAgent?.model ?? '').id).toBe(FAST_MODEL_ID);
  });
});
