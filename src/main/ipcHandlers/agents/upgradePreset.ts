import { isDeepStrictEqual } from 'node:util';

import { AgentAccessErrorCode, AgentId, AgentSource } from '../../../shared/agent/constants';
import { ExpertUpgradeStatus, hasExpertUpdate } from '../../../shared/agent/presets';
import { AgentAccessError } from '../../agentOwnership';
import { replaceAgentPersonaForUpgrade } from '../../libs/agentPersonaFiles';
import { acquirePresetUpgradeLease } from '../../libs/agentSettingsConversation/runtime';
import { ownershipOperationGate } from '../../ownershipOperationGate';
import { presetToCreateRequest } from '../../presetAgents';
import type { AgentHandlerDeps } from './handlers';

type UpgradeDeps = Pick<AgentHandlerDeps, 'getAgentManager' | 'getCoworkStore'
  | 'resolveAgentWorkspacePath' | 'syncOpenClawConfig' | 'hasPendingMediaTask' | 'captureAccount'> & {
    getCoworkEngineRouter: () => Pick<ReturnType<AgentHandlerDeps['getCoworkEngineRouter']>, 'isSessionActive'>;
  };

export function captureExpertAccess(agentId: string, deps: Pick<UpgradeDeps, 'getAgentManager' | 'captureAccount'>) {
  const manager = deps.getAgentManager();
  const owner = manager.captureOwner();
  const current = deps.captureAccount?.();
  const check = () => {
    if (current && !current()) throw new AgentAccessError(AgentAccessErrorCode.AccountChanged);
    manager.assertCurrentOwner(owner);
    manager.assertAgentAccess(agentId);
  };
  check();
  return { owner, check };
}

export function isExpertBusy(agentId: string, deps: Pick<UpgradeDeps, 'getCoworkStore' | 'getCoworkEngineRouter' | 'getAgentManager' | 'hasPendingMediaTask'>): boolean {
  const { owner } = captureExpertAccess(agentId, deps);
  const store = deps.getCoworkStore();
  if (store.hasRunningExpertTask(agentId, owner)) return true;
  const router = deps.getCoworkEngineRouter();
  return store.listSessionIdsByAgent(agentId, owner).some(id => router.isSessionActive(id) || deps.hasPendingMediaTask?.(id));
}

/** A revision is selected on the card. Never silently substitute a newer offer or another instance. */
export async function upgradePreset(agentId: string, revision: number, deps: UpgradeDeps,
  access = captureExpertAccess(agentId, deps)): Promise<ExpertUpgradeStatus> {
  const manager = deps.getAgentManager();
  const catalog = await manager.getExpertCatalog();
  access.check();
  const agent = manager.getAgent(agentId);
  if (!agent || agent.id === AgentId.Main || agent.source !== AgentSource.Preset) return ExpertUpgradeStatus.Unavailable;
  const preset = catalog.experts.find(expert => expert.id === agent.presetId);
  if (!preset?.revision || preset.revision !== revision) return ExpertUpgradeStatus.Unavailable;
  if (agent.presetRevision === revision) return ExpertUpgradeStatus.Updated;
  if (!hasExpertUpdate(agent.presetRevision, revision)) return ExpertUpgradeStatus.Unavailable;

  if (isExpertBusy(agentId, deps)) return ExpertUpgradeStatus.Busy;
  const store = deps.getCoworkStore();

  const defaults = presetToCreateRequest(preset);
  const target = { ...defaults, id: agentId, iconCustomized: false, presetRevision: agent.presetRevision };
  const release = ownershipOperationGate.beginOperation({ agentIds: [agentId], sessionIds: [] });
  if (!release) return ExpertUpgradeStatus.Busy;
  let restorePersona: (() => void) | undefined;
  let saved = false;
  let releaseWrite: (() => void) | undefined;
  try {
    releaseWrite = acquirePresetUpgradeLease(agentId);
    restorePersona = replaceAgentPersonaForUpgrade(deps.resolveAgentWorkspacePath(agentId), defaults);
    // Keep the installed revision pending until the gateway configuration has also been written.
    store.saveExpertDefaults(target);
    saved = true;
    const result = await deps.syncOpenClawConfig({ reason: 'expert-upgraded' });
    access.check();
    if (!result.success) throw new Error(result.error || 'Failed to apply expert configuration');
    return store.setExpertRevision(agentId, revision) ? ExpertUpgradeStatus.Updated : ExpertUpgradeStatus.Unavailable;
  } catch (error) {
    const current = saved && store.getVisibleAgent(agentId, access.owner);
    restorePersona?.();
    if (current) {
      // A settings edit made while the gateway was applying the config still belongs to the user.
      const restore = <K extends 'name' | 'description' | 'identity' | 'systemPrompt' | 'skillIds'>(key: K) =>
        isDeepStrictEqual(current[key], target[key]) ? agent[key] : current[key];
      store.saveExpertDefaults({
        ...current, name: restore('name'), description: restore('description'), identity: restore('identity'),
        systemPrompt: restore('systemPrompt'), skillIds: restore('skillIds'),
        ...(current.icon === target.icon && !current.iconCustomized ? { icon: agent.icon, iconCustomized: agent.iconCustomized } : {}),
      });
      access.check();
      await deps.syncOpenClawConfig({ reason: 'expert-upgrade-rollback' });
    }
    throw error;
  } finally {
    releaseWrite?.();
    release();
  }
}
