import {
  AgentLegacyIdentityCleanupSkipReason,
  AgentLegacyIdentityCleanupStatus,
} from '@shared/agent';
import { ModelPresetId, modelPresetModelId } from '@shared/modelPresets/constants';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setAgents, setCurrentAgentId } from '../store/slices/agentSlice';
import { clearCurrentSession } from '../store/slices/coworkSlice';
import { clearAgentSelectedModel, setSelectedModel } from '../store/slices/modelSlice';
import { clearActiveSkills, setActiveSkillIds } from '../store/slices/skillSlice';
import type { Agent } from '../types/agent';
import { agentService } from './agent';

const makeAgent = (overrides: Partial<Agent> = {}): Agent => ({
  id: 'agent-1',
  name: 'Agent 1',
  description: '',
  systemPrompt: '',
  identity: '',
  model: '',
  thinkingLevel: '',
  workingDirectory: '',
  icon: '',
  skillIds: [],
  subagentAllowAgentIds: [],
  enabled: true,
  pinned: false,
  pinOrder: null,
  isDefault: false,
  source: 'custom',
  presetId: '',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

beforeEach(() => {
  store.dispatch(setAgents([]));
  store.dispatch(setCurrentAgentId('main'));
  store.dispatch(clearCurrentSession());
  store.dispatch(clearActiveSkills());
  vi.restoreAllMocks();
  delete (globalThis as { window?: unknown }).window;
});

describe('agentService.addPreset', () => {
  test('propagates preparation errors without changing the agent list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('Expert catalog integrity check failed');
    (globalThis as { window?: unknown }).window = {
      electron: { agents: { addPreset: vi.fn().mockRejectedValue(error) } },
    };
    const before = store.getState().agent;

    await expect(agentService.addPreset('image-creation-partner')).rejects.toBe(error);
    expect(store.getState().agent).toBe(before);
  });
});

test('a model saved in another window clears the cached preset for the changed agent', async () => {
  const first = makeAgent({ model: 'custom_0/shared-chat' });
  const second = makeAgent({ id: 'agent-2' });
  const preset = { id: modelPresetModelId(ModelPresetId.Balanced), name: 'Fast', presetId: ModelPresetId.Balanced };
  vi.stubGlobal('window', { electron: { agents: { list: async () => [first, second] } } });
  try {
    for (const agent of [first, second]) store.dispatch(setSelectedModel({ agentId: agent.id, model: preset }));
    await agentService.loadAgents(first.id);
    expect(store.getState().agent.agents.find(agent => agent.id === first.id)?.model).toBe(first.model);
    expect(store.getState().model.selectedModelByAgent[first.id]).toBeUndefined();
    expect(store.getState().model.selectedModelByAgent[second.id]).toEqual(preset);
  } finally {
    for (const agent of [first, second]) store.dispatch(clearAgentSelectedModel(agent.id));
    vi.unstubAllGlobals();
  }
});

describe('agentService.updateAgent', () => {
  test('refreshes active skills when the current agent is saved', async () => {
    store.dispatch(setAgents([{
      id: 'agent-1',
      name: 'Agent 1',
      description: '',
      icon: '',
      model: '',
      thinkingLevel: '',
      workingDirectory: '',
      enabled: true,
      pinned: false,
      pinOrder: null,
      isDefault: false,
      source: 'custom',
      skillIds: [],
      subagentAllowAgentIds: [],
    }]));
    store.dispatch(setCurrentAgentId('agent-1'));

    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          update: vi.fn().mockResolvedValue(makeAgent({ skillIds: ['docx', 'web-search'] })),
        },
      },
    };

    await agentService.updateAgent('agent-1', { skillIds: ['docx', 'web-search'] });

    expect(store.getState().agent.agents[0].skillIds).toEqual(['docx', 'web-search']);
    expect(store.getState().skill.activeSkillIds).toEqual(['docx', 'web-search']);
  });

  test('persists model and thinking level together without clearing active skills', async () => {
    store.dispatch(setAgents([{
      id: 'agent-1',
      name: 'Agent 1',
      description: '',
      icon: '',
      model: '',
      thinkingLevel: '',
      workingDirectory: '',
      enabled: true,
      pinned: false,
      pinOrder: null,
      isDefault: false,
      source: 'custom',
      skillIds: [],
      subagentAllowAgentIds: [],
    }]));
    store.dispatch(setCurrentAgentId('agent-1'));
    store.dispatch(setActiveSkillIds(['user-selected-skill']));

    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          update: vi.fn().mockResolvedValue(makeAgent({
            model: 'new-model',
            thinkingLevel: 'max',
            skillIds: [],
          })),
        },
      },
    };

    await agentService.updateAgent('agent-1', {
      model: 'new-model',
      thinkingLevel: 'max',
    });

    // Active skills should remain untouched since skillIds was not in the update
    expect(store.getState().agent.agents[0].thinkingLevel).toBe('max');
    expect(store.getState().skill.activeSkillIds).toEqual(['user-selected-skill']);
  });

  test('does not replace active skills when another agent is saved', async () => {
    store.dispatch(setAgents([{
      id: 'agent-1',
      name: 'Agent 1',
      description: '',
      icon: '',
      model: '',
      thinkingLevel: '',
      workingDirectory: '',
      enabled: true,
      pinned: false,
      pinOrder: null,
      isDefault: false,
      source: 'custom',
      skillIds: ['docx'],
      subagentAllowAgentIds: [],
    }]));
    store.dispatch(setCurrentAgentId('agent-2'));
    store.dispatch(setActiveSkillIds(['xlsx']));

    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          update: vi.fn().mockResolvedValue(makeAgent({ skillIds: ['docx', 'web-search'] })),
        },
      },
    };

    await agentService.updateAgent('agent-1', { skillIds: ['docx', 'web-search'] });

    expect(store.getState().skill.activeSkillIds).toEqual(['xlsx']);
  });

  test('preserves systemPrompt and identity in Redux store on loadAgents and updateAgent', async () => {
    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          list: vi.fn().mockResolvedValue([
            makeAgent({
              id: 'agent-1',
              systemPrompt: '- 先给结论',
              identity: '专属助手',
            }),
          ]),
          update: vi.fn().mockResolvedValue(
            makeAgent({
              id: 'agent-1',
              systemPrompt: '- 更新后的规则',
              identity: '',
            }),
          ),
        },
      },
    };

    await agentService.loadAgents();
    expect(store.getState().agent.agents[0].systemPrompt).toBe('- 先给结论');
    expect(store.getState().agent.agents[0].identity).toBe('专属助手');

    await agentService.updateAgent('agent-1', { systemPrompt: '- 更新后的规则', identity: '' });
    expect(store.getState().agent.agents[0].systemPrompt).toBe('- 更新后的规则');
    expect(store.getState().agent.agents[0].identity).toBe('');
  });

  test('updateAgentWithResult propagates backend error messages without mutating store', async () => {
    store.dispatch(setAgents([makeAgent({ id: 'agent-1', name: 'Original' })]));
    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          updateWithResult: vi.fn().mockResolvedValue({
            success: false,
            error: '当前账号无权修改该智能体',
          }),
        },
      },
    };

    const result = await agentService.updateAgentWithResult('agent-1', { name: 'Changed' });
    expect(result).toEqual({ success: false, error: '当前账号无权修改该智能体' });
    expect(store.getState().agent.agents[0].name).toBe('Original');
  });
});

describe('agentService.switchAgent', () => {
  test('preserves the target conversation presentation during a cross-agent session switch', () => {
    store.dispatch(setAgents([makeAgent({ id: 'agent-2' })]));

    agentService.switchAgent('agent-2', { targetSessionId: 'session-2' });

    expect(store.getState().agent.currentAgentId).toBe('agent-2');
    expect(store.getState().cowork.currentSession).toBeNull();
    expect(store.getState().cowork.sessionNavigationTargetId).toBe('session-2');
  });

  test('clears a stale navigation target for a plain agent switch', () => {
    store.dispatch(clearCurrentSession({ sessionNavigationTargetId: 'session-2' }));

    agentService.switchAgent('main');

    expect(store.getState().cowork.sessionNavigationTargetId).toBeNull();
  });
});

describe('agentService.cleanupLegacyIdentityBlock', () => {
  test('delegates cleanup to the preload agents API', async () => {
    const cleanupLegacyIdentityBlock = vi.fn().mockResolvedValue({
      status: AgentLegacyIdentityCleanupStatus.Skipped,
      reason: AgentLegacyIdentityCleanupSkipReason.NoLegacyBlock,
    });
    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {
          cleanupLegacyIdentityBlock,
        },
      },
    };

    const result = await agentService.cleanupLegacyIdentityBlock('agent-1');

    expect(cleanupLegacyIdentityBlock).toHaveBeenCalledWith('agent-1');
    expect(result).toEqual({
      status: AgentLegacyIdentityCleanupStatus.Skipped,
      reason: AgentLegacyIdentityCleanupSkipReason.NoLegacyBlock,
    });
  });

  test('returns failed when cleanup API is unavailable', async () => {
    (globalThis as { window?: unknown }).window = {
      electron: {
        agents: {},
      },
    };

    const result = await agentService.cleanupLegacyIdentityBlock('agent-1');

    expect(result.status).toBe(AgentLegacyIdentityCleanupStatus.Failed);
  });
});
