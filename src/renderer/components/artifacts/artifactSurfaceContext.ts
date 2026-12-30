import { createSelector } from '@reduxjs/toolkit';

import type { RootState, store } from '@/store';

// Keep credentials, authentication responses, transcripts, agent prompts and
// unrelated sessions in the desktop renderer. The embedded controls only need
// display preferences, model options and account capabilities.
export const selectSurfaceContext = createSelector([
  (state: RootState) => state.auth,
  (state: RootState) => state.asrQuota,
  (state: RootState) => state.agent.agents,
  (state: RootState) => state.cowork.currentSession?.agentId ?? state.agent.currentAgentId,
  (state: RootState) => state.model,
], (auth, asrQuota, agents, currentAgentId, model) => ({
  auth: {
    isLoggedIn: auth.isLoggedIn,
    accountGeneration: auth.accountGeneration,
    ownerAccountKey: auth.ownerAccountKey,
    quota: auth.quota && { ...auth.quota, accountMode: auth.quota.accountMode ?? auth.user?.accountMode },
  },
  asrQuota,
  model,
  currentAgentId,
  agents: agents.map(agent => ({
    id: agent.id, name: agent.name, icon: agent.icon, model: agent.model, enabled: agent.enabled,
    modelSelectionMode: agent.modelSelectionMode, thinkingLevel: agent.thinkingLevel,
    isDefault: agent.isDefault, source: agent.source, presetId: agent.presetId,
    description: '', workingDirectory: '', pinned: false, skillIds: [], subagentAllowAgentIds: [],
  })),
}));

export type SurfaceContext = ReturnType<typeof selectSurfaceContext>;

// Overlay the selected desktop values without dispatching login/model actions
// or running their middleware in a second window.
export function withSurfaceContext(local: typeof store, context?: SurfaceContext): typeof store {
  if (!context) return local;
  const project = createSelector([(state: RootState) => state], state => ({
    ...state,
    auth: { ...state.auth, ...context.auth },
    agent: { ...state.agent, currentAgentId: context.currentAgentId, agents: context.agents },
    asrQuota: context.asrQuota,
    model: context.model,
  }));
  return { ...local, getState: () => project(local.getState()) };
}
