import { describe, expect, test } from 'vitest';

import {
  CoworkSessionStatusValue,
  SubagentSessionStatus,
  type SubagentSessionSummary,
} from '../../types/cowork';
import { AgentSidebarIndicator, AgentSidebarItemKind } from './constants';
import type { AgentSidebarTaskNode } from './types';
import {
  deriveDelegatedRunDisplayTitle,
  hasRunningDelegatedRuns,
  mergeAgentSidebarTaskNodes,
  toDelegatedSidebarTaskNode,
} from './useAgentDelegatedRuns';

const makeDelegatedRun = (overrides: Partial<SubagentSessionSummary> = {}): SubagentSessionSummary => ({
  id: 'dsh:child-1',
  agentId: 'blog-publisher',
  task: 'Publish the post',
  label: '发布博客',
  sessionKey: 'dsh:child-1',
  parentSessionId: 'cw-parent',
  parentAgentId: 'translator',
  parentTitle: '翻译并发布',
  callerAgentId: 'translator',
  rootAgentId: 'translator',
  promotedSessionId: null,
  status: SubagentSessionStatus.Done,
  createdAt: 1000,
  endedAt: 2000,
  updatedAt: 2000,
  ...overrides,
});

const makeSessionNode = (id: string, updatedAt: number): AgentSidebarTaskNode => ({
  id,
  agentId: 'blog-publisher',
  title: `Session ${id}`,
  isScheduledTask: false,
  status: CoworkSessionStatusValue.Completed,
  pinned: false,
  createdAt: updatedAt - 10,
  updatedAt,
  indicator: AgentSidebarIndicator.None,
  isSelected: false,
});

describe('useAgentDelegatedRuns pure helpers', () => {
  test('maps delegated run into sidebar node without unread dot and without fork flag', () => {
    const doneNode = toDelegatedSidebarTaskNode(makeDelegatedRun(), 'dsh:child-1', 'Fallback');
    expect(doneNode.itemKind).toBe(AgentSidebarItemKind.DelegatedRun);
    expect(doneNode.isForkedTask).toBe(false);
    expect(doneNode.indicator).toBe(AgentSidebarIndicator.None);
    expect(doneNode.isSelected).toBe(true);
    expect(doneNode.callerAgentId).toBe('translator');

    const runningNode = toDelegatedSidebarTaskNode(
      makeDelegatedRun({ status: SubagentSessionStatus.Running, endedAt: null, updatedAt: 1000 }),
      null,
      'Fallback',
    );
    expect(runningNode.indicator).toBe(AgentSidebarIndicator.Running);
    expect(runningNode.status).toBe(CoworkSessionStatusValue.Running);
    expect(runningNode.isSelected).toBe(false);
  });

  test('falls back cleanly when delegated run has no label', () => {
    expect(deriveDelegatedRunDisplayTitle(
      { label: null, task: 'First line\nSecond line', parentTitle: 'Parent' },
      'Fallback',
    )).toBe('First line');
    expect(deriveDelegatedRunDisplayTitle(
      { label: '', task: null, parentTitle: 'Parent' },
      'Fallback',
    )).toBe('Parent');
    expect(deriveDelegatedRunDisplayTitle(
      { label: null, task: null, parentTitle: null },
      'Fallback',
    )).toBe('Fallback');
  });

  test('merges session and delegated nodes sorted by recency and detects running delegated tasks', () => {
    const s1 = makeSessionNode('s1', 3000);
    const s2 = makeSessionNode('s2', 1000);
    const d1 = toDelegatedSidebarTaskNode(makeDelegatedRun({ id: 'dsh:d1', updatedAt: 2000 }), null, 'Fallback');
    const merged = mergeAgentSidebarTaskNodes([s1, s2], [d1]);
    expect(merged.map(n => n.id)).toEqual(['s1', 'dsh:d1', 's2']);

    expect(hasRunningDelegatedRuns([makeDelegatedRun({ status: SubagentSessionStatus.Done })])).toBe(false);
    expect(hasRunningDelegatedRuns([makeDelegatedRun({ status: SubagentSessionStatus.Running })])).toBe(true);
  });
});
