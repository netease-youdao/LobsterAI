import type { RootState } from '../index';

export function selectHomeDirectory({ agent, cowork }: RootState): string {
  const draft = cowork.homeDraftDirectory;
  if (draft?.agentId === agent.currentAgentId && draft.cwd) return draft.cwd;
  const current = agent.agents.find(item => item.id === agent.currentAgentId);
  return current?.workingDirectory?.trim() || cowork.config.workingDirectory || '';
}
