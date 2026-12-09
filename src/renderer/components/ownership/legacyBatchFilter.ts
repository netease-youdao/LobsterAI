import { AgentId } from '@shared/agent';
import type { OwnershipBatchPreviewAgentGroup } from '@shared/ownership/types';

export const LEGACY_BATCH_GROUP_PAGE_SIZE = 50;
export const LEGACY_BATCH_AUTO_COLLAPSE_THRESHOLD = 20;

export interface LegacyGroupSelectionState {
  selectedTaskCount: number;
  totalTaskCount: number;
  checked: boolean;
  indeterminate: boolean;
}

export function resolveLegacyGroupLabel(
  group: Pick<OwnershipBatchPreviewAgentGroup, 'agentId' | 'agentName'>,
  defaultAgentLabel: string,
): string {
  return group.agentId === AgentId.Main ? defaultAgentLabel : group.agentName;
}

export function filterLegacyBatchGroups(
  groups: readonly OwnershipBatchPreviewAgentGroup[],
  query: string,
  defaultAgentLabel: string,
): OwnershipBatchPreviewAgentGroup[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...groups];

  const filtered: OwnershipBatchPreviewAgentGroup[] = [];
  for (const group of groups) {
    const label = resolveLegacyGroupLabel(group, defaultAgentLabel).toLowerCase();
    if (label.includes(normalized)) {
      filtered.push(group);
      continue;
    }
    const matchingTasks = group.tasks.filter(task => task.title.toLowerCase().includes(normalized));
    if (matchingTasks.length > 0) {
      filtered.push({
        ...group,
        tasks: matchingTasks,
      });
    }
  }
  return filtered;
}

export function getLegacyGroupSelectionState(
  group: OwnershipBatchPreviewAgentGroup,
  selectedSessionSet: ReadonlySet<string>,
  selectedAgentSet: ReadonlySet<string>,
): LegacyGroupSelectionState {
  const totalTaskCount = group.tasks.length;
  if (totalTaskCount === 0) {
    const checked = selectedAgentSet.has(group.agentId);
    return {
      selectedTaskCount: 0,
      totalTaskCount: 0,
      checked,
      indeterminate: false,
    };
  }

  let selectedTaskCount = 0;
  for (const task of group.tasks) {
    if (selectedSessionSet.has(task.id)) selectedTaskCount += 1;
  }
  const agentOnlySelected = selectedTaskCount === 0
    && group.willAssociateAgent
    && selectedAgentSet.has(group.agentId);
  return {
    selectedTaskCount,
    totalTaskCount,
    checked: selectedTaskCount === totalTaskCount,
    indeterminate: (selectedTaskCount > 0 && selectedTaskCount < totalTaskCount) || agentOnlySelected,
  };
}

export function shouldAutoCollapseLegacyGroups(
  groups: readonly OwnershipBatchPreviewAgentGroup[],
): boolean {
  let totalTasks = 0;
  for (const group of groups) {
    totalTasks += group.tasks.length;
    if (totalTasks > LEGACY_BATCH_AUTO_COLLAPSE_THRESHOLD) return true;
  }
  return groups.length > 3;
}
