import {
  AgentDraftErrorCode,
  type AgentDraftStreamPreview,
  AgentId,
  type AgentLegacyIdentityCleanupResult,
  AgentLegacyIdentityCleanupStatus,
  AgentModelSelectionMode,
  AgentSource,
  type GenerateAgentDraftRequest,
  type GenerateAgentDraftResult,
  normalizeSubagentCollaborationMode,
  type SubagentCollaborationMode,
} from '@shared/agent';
import { usesInheritedAgentModel } from '@shared/agent/modelSelection';
import { type ExpertCatalog, ExpertUiEvent, ExpertUpgradeStatus } from '@shared/agent/presets';

import { store } from '../store';
import {
  addAgent,
  removeAgent,
  setAgents,
  setCurrentAgentId,
  setExpertRevisions,
  setLoading,
  updateAgent as updateAgentAction,
} from '../store/slices/agentSlice';
import { clearCurrentSession } from '../store/slices/coworkSlice';
import { clearAgentSelectedModel } from '../store/slices/modelSlice';
import { clearActiveSkills, setActiveSkillIds } from '../store/slices/skillSlice';
import type { Agent, PresetAgent } from '../types/agent';
import { accountBoundRequest } from './accountBoundRequest';
import { removeAgentOnboardingMeta } from './agentOnboarding';
import { autoInstallMissingSkillsForAgent } from './expertSkillInstaller';
import { i18nService } from './i18n';
import { captureExpertModelSelection } from './newTaskModelSelection';
import { resetDraftAnalytics } from './usageAnalytics';

const syncActiveSkillsForCurrentAgent = (agentId: string, skillIds: string[]): void => {
  if (store.getState().agent.currentAgentId !== agentId) {
    return;
  }

  if (skillIds.length > 0) {
    store.dispatch(setActiveSkillIds(skillIds));
  } else {
    store.dispatch(clearActiveSkills());
  }
};

interface SwitchAgentOptions {
  targetSessionId?: string;
}

class AgentService {
  private watchingExternalChanges = false;

  async upgradePreset(agentId: string, revision: number) {
    const status = await window.electron.agents.upgradePreset(agentId, revision);
    if (status === ExpertUpgradeStatus.Updated) await this.loadAgents();
    return status;
  }

  isExpertBusy(agentId: string): Promise<boolean> {
    return window.electron.agents.isExpertBusy(agentId);
  }

  async dismissPresetUpdate(agentId: string, revision: number): Promise<boolean> {
    const dismissed = await window.electron.agents.dismissPresetUpdate(agentId, revision);
    if (dismissed) await this.loadAgents();
    return dismissed;
  }

  async loadExpertCatalog(): Promise<ExpertCatalog> {
    const catalog = await window.electron.agents.expertCatalog();
    const revisions: Record<string, number> = {};
    for (const expert of catalog.experts) {
      if (expert.revision !== undefined) revisions[expert.id] = expert.revision;
    }
    store.dispatch(setExpertRevisions(revisions));
    return catalog;
  }

  async loadAgents(modelChangedAgentId?: string): Promise<void> {
    if (!this.watchingExternalChanges) {
      // Agents edited in another window (e.g. the desktop companion's composer) reload here too.
      this.watchingExternalChanges = true;
      window.electron?.agents?.onChanged?.(agentId => { void this.loadAgents(agentId); });
    }
    store.dispatch(setLoading(true));
    try {
      const agents = await accountBoundRequest(async () => window.electron?.agents?.list());
      if (agents) {
        const mappedAgents = agents.map((a) => ({
          id: a.id,
          name: a.name,
          description: a.description,
          systemPrompt: a.systemPrompt ?? '',
          identity: a.identity ?? '',
          icon: a.icon,
          iconCustomized: a.iconCustomized,
          model: a.model ?? '',
          modelSelectionMode: a.modelSelectionMode,
          thinkingLevel: a.thinkingLevel ?? '',
          workingDirectory: a.workingDirectory ?? '',
          enabled: a.enabled,
          pinned: a.pinned ?? false,
          pinOrder: a.pinOrder ?? null,
          sortOrder: a.sortOrder ?? null,
          isDefault: a.isDefault,
          source: a.source,
          presetId: a.presetId,
          presetRevision: a.presetRevision,
          dismissedPresetRevision: a.dismissedPresetRevision,
          skillIds: a.skillIds ?? [],
          subagentCollaborationMode: normalizeSubagentCollaborationMode(a.subagentCollaborationMode),
          subagentAllowAgentIds: a.subagentAllowAgentIds ?? [],
        }));
        store.dispatch(setAgents(mappedAgents));
        if (modelChangedAgentId) store.dispatch(clearAgentSelectedModel(modelChangedAgentId));
      }
    } catch (error) {
      console.error('Failed to load agents:', error);
    } finally {
      store.dispatch(setLoading(false));
    }
  }

  async createAgent(request: {
    name: string;
    description?: string;
    systemPrompt?: string;
    identity?: string;
    model?: string;
    thinkingLevel?: Agent['thinkingLevel'];
    workingDirectory?: string;
    icon?: string;
    skillIds?: string[];
    subagentCollaborationMode?: SubagentCollaborationMode;
    subagentAllowAgentIds?: string[];
  }): Promise<Agent | null> {
    try {
      const agent = await accountBoundRequest(async () => window.electron?.agents?.create(request));
      if (agent) {
        store.dispatch(addAgent({
          id: agent.id,
          name: agent.name,
          description: agent.description,
          systemPrompt: agent.systemPrompt ?? '',
          identity: agent.identity ?? '',
          icon: agent.icon,
          iconCustomized: agent.iconCustomized,
          model: agent.model ?? '',
          modelSelectionMode: agent.modelSelectionMode,
          thinkingLevel: agent.thinkingLevel ?? '',
          workingDirectory: agent.workingDirectory ?? '',
          enabled: agent.enabled,
          pinned: agent.pinned ?? false,
          pinOrder: agent.pinOrder ?? null,
          sortOrder: agent.sortOrder ?? null,
          isDefault: agent.isDefault,
          source: agent.source,
          presetId: agent.presetId,
          presetRevision: agent.presetRevision,
          skillIds: agent.skillIds ?? [],
          subagentCollaborationMode: normalizeSubagentCollaborationMode(agent.subagentCollaborationMode),
          subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [],
        }));
        return agent;
      }
      return null;
    } catch (error) {
      console.error('Failed to create agent:', error);
      return null;
    }
  }

  async updateAgentWithResult(id: string, updates: {
    name?: string;
    description?: string;
    systemPrompt?: string;
    identity?: string;
    model?: string;
    modelSelectionMode?: AgentModelSelectionMode;
    thinkingLevel?: Agent['thinkingLevel'];
    workingDirectory?: string;
    icon?: string;
    skillIds?: string[];
    subagentCollaborationMode?: SubagentCollaborationMode;
    subagentAllowAgentIds?: string[];
    enabled?: boolean;
    pinned?: boolean;
    sortOrder?: number | null;
  }): Promise<{ success: true; agent: Agent } | { success: false; error?: string }> {
    try {
      const effectiveUpdates = updates.modelSelectionMode === AgentModelSelectionMode.Inherit
        ? { ...updates, ...captureExpertModelSelection(store.getState(), id) } : updates;
      let agent: Agent | null = null;
      let failureError: string | undefined;
      if (typeof window.electron?.agents?.updateWithResult === 'function') {
        const res = await accountBoundRequest(async () => window.electron.agents.updateWithResult!(id, effectiveUpdates));
        if (res && res.success) {
          agent = res.agent;
        } else {
          failureError = res?.error;
        }
      } else {
        agent = await accountBoundRequest(async () => window.electron?.agents?.update(id, effectiveUpdates)) ?? null;
      }
      if (agent) {
        if (effectiveUpdates.model !== undefined) {
          store.dispatch(clearAgentSelectedModel(id));
        }
        const skillIds = agent.skillIds ?? [];
        store.dispatch(updateAgentAction({
          id: agent.id,
          updates: {
            name: agent.name,
            description: agent.description,
            systemPrompt: agent.systemPrompt ?? '',
            identity: agent.identity ?? '',
            icon: agent.icon,
            iconCustomized: agent.iconCustomized,
            model: agent.model ?? '',
            modelSelectionMode: agent.modelSelectionMode,
            thinkingLevel: agent.thinkingLevel ?? '',
            workingDirectory: agent.workingDirectory ?? '',
            enabled: agent.enabled,
            pinned: agent.pinned ?? false,
            pinOrder: agent.pinOrder ?? null,
            sortOrder: agent.sortOrder ?? null,
            skillIds,
            subagentCollaborationMode: normalizeSubagentCollaborationMode(agent.subagentCollaborationMode),
            subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [],
          },
        }));
        // Only sync active skills when skillIds were explicitly updated,
        // to avoid clearing user's temporary skill selection on unrelated
        // updates (e.g. model change).
        if ('skillIds' in updates) {
          syncActiveSkillsForCurrentAgent(agent.id, skillIds);
        }
        return { success: true, agent };
      }
      return { success: false, error: failureError };
    } catch (error) {
      console.error('Failed to update agent:', error);
      return {
        success: false,
        error: error instanceof Error && error.message.trim() ? error.message : undefined,
      };
    }
  }

  async updateAgent(id: string, updates: {
    name?: string;
    description?: string;
    systemPrompt?: string;
    identity?: string;
    model?: string;
    modelSelectionMode?: AgentModelSelectionMode;
    thinkingLevel?: Agent['thinkingLevel'];
    workingDirectory?: string;
    icon?: string;
    skillIds?: string[];
    subagentCollaborationMode?: SubagentCollaborationMode;
    subagentAllowAgentIds?: string[];
    enabled?: boolean;
    pinned?: boolean;
    sortOrder?: number | null;
  }): Promise<Agent | null> {
    const result = await this.updateAgentWithResult(id, updates);
    return result.success ? result.agent : null;
  }

  async reorderAgents(agentIds: string[]): Promise<boolean> {
    try {
      const agents = await accountBoundRequest(async () => window.electron?.agents?.reorder(agentIds));
      if (!agents) return false;
      const mappedAgents = agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        description: agent.description,
        systemPrompt: agent.systemPrompt ?? '',
        identity: agent.identity ?? '',
        icon: agent.icon,
        iconCustomized: agent.iconCustomized,
        model: agent.model ?? '',
        modelSelectionMode: agent.modelSelectionMode,
        thinkingLevel: agent.thinkingLevel ?? '',
        workingDirectory: agent.workingDirectory ?? '',
        enabled: agent.enabled,
        pinned: agent.pinned ?? false,
        pinOrder: agent.pinOrder ?? null,
        sortOrder: agent.sortOrder ?? null,
        isDefault: agent.isDefault,
        source: agent.source,
        presetId: agent.presetId,
        presetRevision: agent.presetRevision,
        skillIds: agent.skillIds ?? [],
        subagentCollaborationMode: normalizeSubagentCollaborationMode(agent.subagentCollaborationMode),
        subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [],
      }));
      store.dispatch(setAgents(mappedAgents));
      return true;
    } catch (error) {
      console.error('Failed to reorder agents:', error);
      return false;
    }
  }

  async cleanupLegacyIdentityBlock(id: string): Promise<AgentLegacyIdentityCleanupResult> {
    try {
      const api = window.electron?.agents?.cleanupLegacyIdentityBlock;
      if (!api) {
        return {
          status: AgentLegacyIdentityCleanupStatus.Failed,
          error: 'Agent legacy identity cleanup API is unavailable',
        };
      }
      return await api(id);
    } catch (error) {
      console.warn('Failed to clean legacy agent identity block:', error);
      return {
        status: AgentLegacyIdentityCleanupStatus.Failed,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async generateDraft(
    request: GenerateAgentDraftRequest,
    options: {
      onProgress?: (preview: AgentDraftStreamPreview) => void;
    } = {},
  ): Promise<GenerateAgentDraftResult> {
    let unsubscribe: (() => void) | undefined;
    try {
      const agentsApi = window.electron?.agents;
      const api = agentsApi?.generateDraft;
      if (!api) {
        return {
          success: false,
          errorCode: AgentDraftErrorCode.RequestFailed,
          error: 'Agent draft generation API is unavailable',
        };
      }
      const requestId = request.requestId?.trim() || (
        options.onProgress
          ? `agent-draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
          : undefined
      );
      if (requestId && options.onProgress && agentsApi?.onDraftChunk) {
        const onProgress = options.onProgress;
        unsubscribe = agentsApi.onDraftChunk((chunk) => {
          if (chunk.requestId !== requestId) return;
          onProgress({
            ...(chunk.instructions !== undefined ? { instructions: chunk.instructions } : {}),
            ...(chunk.description !== undefined ? { description: chunk.description } : {}),
          });
        });
      }
      return await api(requestId ? { ...request, requestId } : request);
    } catch (error) {
      console.error('Failed to generate agent draft:', error);
      return {
        success: false,
        errorCode: AgentDraftErrorCode.RequestFailed,
        error: error instanceof Error ? error.message : 'Failed to generate agent draft',
      };
    } finally {
      unsubscribe?.();
    }
  }

  async cancelGenerateDraft(requestId: string): Promise<boolean> {
    const id = requestId.trim();
    if (!id) return false;
    try {
      return Boolean(await window.electron?.agents?.cancelDraft?.(id));
    } catch {
      return false;
    }
  }

  async deleteAgent(id: string): Promise<boolean> {
    try {
      const wasCurrentAgent = store.getState().agent.currentAgentId === id;
      const deleted = await accountBoundRequest(async () => window.electron?.agents?.delete(id));
      if (!deleted) {
        return false;
      }
      store.dispatch(removeAgent(id));
      store.dispatch(clearAgentSelectedModel(id));
      removeAgentOnboardingMeta(id);
      if (wasCurrentAgent) {
        this.switchAgent(AgentId.Main);
        const { coworkService } = await import('./cowork');
        coworkService.loadSessions(AgentId.Main);
      }
      return true;
    } catch (error) {
      console.error('Failed to delete agent:', error);
      return false;
    }
  }

  async getPresets(): Promise<PresetAgent[]> {
    try {
      const presets = await accountBoundRequest(async () => window.electron?.agents?.presets());
      return presets ?? [];
    } catch (error) {
      console.error('Failed to get presets:', error);
      return [];
    }
  }

  async getPresetTemplates(): Promise<PresetAgent[]> {
    try {
      const presets = await accountBoundRequest(async () => window.electron?.agents?.presetTemplates());
      return presets ?? [];
    } catch (error) {
      console.error('Failed to get preset agent templates:', error);
      return [];
    }
  }

  async addPreset(presetId: string): Promise<Agent | null> {
    try {
      window.dispatchEvent?.(new Event(ExpertUiEvent.Preparing));
      const state = store.getState();
      const existing = state.agent.agents.find(agent => agent.source === AgentSource.Preset && agent.presetId === presetId);
      const modelSelection = captureExpertModelSelection(state, existing?.id);
      const agent = await accountBoundRequest(async () => window.electron?.agents?.addPreset(presetId, modelSelection));
      if (agent) {
        if (usesInheritedAgentModel(agent)) {
          const cleared = await window.electron.modelPresets?.setPreference(agent.id, null);
          if (cleared && !cleared.success) throw new Error(cleared.error || i18nService.t('agentSaveFailed'));
          store.dispatch(clearAgentSelectedModel(agent.id));
        }
        store.dispatch(addAgent({
          id: agent.id,
          name: agent.name,
          description: agent.description,
          systemPrompt: agent.systemPrompt ?? '',
          identity: agent.identity ?? '',
          icon: agent.icon,
          iconCustomized: agent.iconCustomized,
          model: agent.model ?? '',
          modelSelectionMode: agent.modelSelectionMode,
          thinkingLevel: agent.thinkingLevel ?? '',
          workingDirectory: agent.workingDirectory ?? '',
          enabled: agent.enabled,
          pinned: agent.pinned ?? false,
          pinOrder: agent.pinOrder ?? null,
          sortOrder: agent.sortOrder ?? null,
          isDefault: agent.isDefault,
          source: agent.source,
          presetId: agent.presetId,
          presetRevision: agent.presetRevision,
          skillIds: agent.skillIds ?? [],
          subagentCollaborationMode: normalizeSubagentCollaborationMode(agent.subagentCollaborationMode),
          subagentAllowAgentIds: agent.subagentAllowAgentIds ?? [],
        }));
        if (agent.skillIds && agent.skillIds.length > 0) {
          void autoInstallMissingSkillsForAgent(agent).catch((error) => {
            console.warn('[AgentService] Background expert skill auto-install failed:', error);
          });
        }
        return agent;
      }
      return null;
    } catch (error) {
      console.error('Failed to add preset agent:', error);
      throw error;
    }
  }

  switchAgent(agentId: string, options: SwitchAgentOptions = {}): void {
    if (agentId !== AgentId.Main && !store.getState().agent.agents.some(agent => agent.id === agentId)) return;
    resetDraftAnalytics();
    store.dispatch(setCurrentAgentId(agentId));
    store.dispatch(clearCurrentSession(options.targetSessionId
      ? { sessionNavigationTargetId: options.targetSessionId }
      : undefined));
    const agent = store.getState().agent.agents.find((a) => a.id === agentId);
    if (agent?.skillIds?.length) {
      store.dispatch(setActiveSkillIds(agent.skillIds));
    } else {
      store.dispatch(clearActiveSkills());
    }
  }
}

export const agentService = new AgentService();
