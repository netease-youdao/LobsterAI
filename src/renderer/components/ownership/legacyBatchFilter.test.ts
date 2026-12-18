import { AgentId } from '@shared/agent';
import type { OwnershipBatchPreviewAgentGroup } from '@shared/ownership/types';
import { describe, expect, test } from 'vitest';

import {
  filterLegacyBatchGroups,
  getLegacyGroupSelectionState,
  LEGACY_BATCH_AUTO_COLLAPSE_THRESHOLD,
  resolveLegacyGroupLabel,
  shouldAutoCollapseLegacyGroups,
} from './legacyBatchFilter';

const makeGroup = (
  agentId: string,
  agentName: string,
  titles: string[],
  overrides: Partial<OwnershipBatchPreviewAgentGroup> = {},
): OwnershipBatchPreviewAgentGroup => ({
  agentId,
  agentName,
  isDefault: agentId === AgentId.Main,
  isAnonymousAgent: agentId !== AgentId.Main,
  willAssociateAgent: agentId !== AgentId.Main,
  deferredByCapability: false,
  taskCount: titles.length,
  tasks: titles.map((title, index) => ({
    id: `${agentId}-task-${index}`,
    title,
    agentId,
    agentName,
    updatedAt: 1_000 - index,
    subtaskCount: 0,
  })),
  ...overrides,
});

describe('legacyBatchFilter', () => {
  test('resolves localized label for default main agent and keeps custom agent name', () => {
    expect(resolveLegacyGroupLabel({ agentId: AgentId.Main, agentName: 'main' }, '默认助手')).toBe('默认助手');
    expect(resolveLegacyGroupLabel({ agentId: 'writer', agentName: '写作助手' }, '默认助手')).toBe('写作助手');
  });

  test('filters by task title or agent label case-insensitively', () => {
    const groups = [
      makeGroup(AgentId.Main, 'main', ['Quarterly Report', 'Weekly Standup']),
      makeGroup('coder', 'Code Helper', ['Fix login bug', 'Refactor store']),
    ];

    expect(filterLegacyBatchGroups(groups, '   ', '默认助手')).toHaveLength(2);

    const byTask = filterLegacyBatchGroups(groups, 'report', '默认助手');
    expect(byTask).toHaveLength(1);
    expect(byTask[0].agentId).toBe(AgentId.Main);
    expect(byTask[0].tasks.map(task => task.title)).toEqual(['Quarterly Report']);

    const byAgent = filterLegacyBatchGroups(groups, 'code helper', '默认助手');
    expect(byAgent).toHaveLength(1);
    expect(byAgent[0].agentId).toBe('coder');
    expect(byAgent[0].tasks).toHaveLength(2);

    const byDefaultAgent = filterLegacyBatchGroups(groups, '默认', '默认助手');
    expect(byDefaultAgent).toHaveLength(1);
    expect(byDefaultAgent[0].tasks).toHaveLength(2);

    expect(filterLegacyBatchGroups(groups, 'nonexistent', '默认助手')).toEqual([]);
  });

  test('computes checked and indeterminate selection states including zero-task custom agents', () => {
    const group = makeGroup('writer', 'Writer', ['Task A', 'Task B']);
    expect(
      getLegacyGroupSelectionState(group, new Set(['writer-task-0', 'writer-task-1']), new Set(['writer'])),
    ).toEqual({
      selectedTaskCount: 2,
      totalTaskCount: 2,
      checked: true,
      indeterminate: false,
    });

    expect(
      getLegacyGroupSelectionState(group, new Set(['writer-task-0']), new Set()),
    ).toEqual({
      selectedTaskCount: 1,
      totalTaskCount: 2,
      checked: false,
      indeterminate: true,
    });

    expect(getLegacyGroupSelectionState(group, new Set(), new Set())).toEqual({
      selectedTaskCount: 0,
      totalTaskCount: 2,
      checked: false,
      indeterminate: false,
    });

    expect(getLegacyGroupSelectionState(group, new Set(), new Set(['writer']))).toEqual({
      selectedTaskCount: 0,
      totalTaskCount: 2,
      checked: false,
      indeterminate: true,
    });

    const emptyAgent = makeGroup('solo', 'Solo Agent', []);
    expect(getLegacyGroupSelectionState(emptyAgent, new Set(), new Set(['solo']))).toEqual({
      selectedTaskCount: 0,
      totalTaskCount: 0,
      checked: true,
      indeterminate: false,
    });
    expect(getLegacyGroupSelectionState(emptyAgent, new Set(), new Set())).toEqual({
      selectedTaskCount: 0,
      totalTaskCount: 0,
      checked: false,
      indeterminate: false,
    });
  });

  test('auto-collapses groups when total tasks exceed threshold or there are more than 3 groups', () => {
    expect(shouldAutoCollapseLegacyGroups([makeGroup(AgentId.Main, 'main', ['a', 'b'])])).toBe(false);

    const largeTitles = Array.from({ length: LEGACY_BATCH_AUTO_COLLAPSE_THRESHOLD + 1 }, (_, i) => `Task ${i}`);
    expect(shouldAutoCollapseLegacyGroups([makeGroup(AgentId.Main, 'main', largeTitles)])).toBe(true);

    const manyGroups = [
      makeGroup('a', 'A', ['1']),
      makeGroup('b', 'B', ['2']),
      makeGroup('c', 'C', ['3']),
      makeGroup('d', 'D', ['4']),
    ];
    expect(shouldAutoCollapseLegacyGroups(manyGroups)).toBe(true);
  });
});
