import { SubagentCollaborationMode } from '@shared/agent/constants';
import { describe, expect, test } from 'vitest';

import {
  buildMentionedAgentRoutingPrompt,
  buildPromptMentionSegments,
  type CollaboratorMentionAgent,
  extractMentionedCollaboratorAgents,
  filterCollaboratorAgents,
  resolveAvailableCollaboratorAgents,
} from './agentMentionUtils';
import { MediaMentionSegmentKind } from './mediaMentionUtils';

const makeAgent = (
  overrides: Partial<CollaboratorMentionAgent> & { id: string; name: string },
): CollaboratorMentionAgent => ({
  description: '',
  icon: '',
  enabled: true,
  ...overrides,
});

describe('agentMentionUtils', () => {
  const agents: CollaboratorMentionAgent[] = [
    makeAgent({ id: 'main', name: '有道龙虾', subagentCollaborationMode: SubagentCollaborationMode.All }),
    makeAgent({ id: 'translator', name: '翻译专家', description: '中英互译' }),
    makeAgent({ id: 'blog-publisher', name: '博客发布', description: '自动部署博客' }),
    makeAgent({ id: 'blog-publisher-pro', name: '博客发布 Pro', description: '高级博客发布' }),
    makeAgent({ id: 'disabled-bot', name: '禁用专家', enabled: false }),
  ];

  test('resolves collaborators respecting collaboration mode and enabled state', () => {
    const all = resolveAvailableCollaboratorAgents(agents, 'main');
    expect(all.map(a => a.id)).toEqual(['translator', 'blog-publisher', 'blog-publisher-pro']);

    const allowlistAgents = agents.map(a => (
      a.id === 'translator'
        ? { ...a, subagentCollaborationMode: SubagentCollaborationMode.Allowlist, subagentAllowAgentIds: ['blog-publisher', 'disabled-bot'] }
        : a
    ));
    expect(resolveAvailableCollaboratorAgents(allowlistAgents, 'translator').map(a => a.id)).toEqual(['blog-publisher']);

    const disabledAgents = agents.map(a => (
      a.id === 'translator'
        ? { ...a, subagentCollaborationMode: SubagentCollaborationMode.Disabled }
        : a
    ));
    expect(resolveAvailableCollaboratorAgents(disabledAgents, 'translator')).toEqual([]);
  });

  test('filters collaborators by name, id, or description', () => {
    const collaborators = resolveAvailableCollaboratorAgents(agents, 'main');
    expect(filterCollaboratorAgents(collaborators, '部署').map(a => a.id)).toEqual(['blog-publisher']);
    expect(filterCollaboratorAgents(collaborators, 'translator').map(a => a.id)).toEqual(['translator']);
  });

  test('extracts @mentioned collaborators longest-name-first and builds routing prompt', () => {
    const collaborators = resolveAvailableCollaboratorAgents(agents, 'main');
    const matched = extractMentionedCollaboratorAgents('请让 @博客发布 Pro 帮我发一下，顺便问下 @翻译专家。', collaborators);
    expect(matched.map(a => a.id)).toEqual(['blog-publisher-pro', 'translator']);

    const prompt = buildMentionedAgentRoutingPrompt(matched);
    expect(prompt).toContain('<agent_id>blog-publisher-pro</agent_id>');
    expect(prompt).toContain('<agent_id>translator</agent_id>');
    expect(buildMentionedAgentRoutingPrompt([])).toBeUndefined();
  });

  test('highlights both collaborator mentions and plain text segments cleanly', () => {
    const collaborators = resolveAvailableCollaboratorAgents(agents, 'main');
    const segments = buildPromptMentionSegments('请 @博客发布 发布这篇文章', [], collaborators);
    expect(segments).toEqual([
      { kind: MediaMentionSegmentKind.Text, text: '请 ' },
      { kind: MediaMentionSegmentKind.Mention, text: '@博客发布', label: '博客发布' },
      { kind: MediaMentionSegmentKind.Text, text: ' 发布这篇文章' },
    ]);
  });
});
