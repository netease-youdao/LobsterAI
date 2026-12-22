import { AgentId, type AgentSource, SubagentCollaborationMode } from '@shared/agent/constants';

import {
  buildMediaMentionSegments,
  type MediaLabel,
  type MediaMentionSegment,
  MediaMentionSegmentKind,
} from './mediaMentionUtils';

export interface CollaboratorMentionAgent {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  icon: string;
  iconCustomized?: boolean;
  source?: AgentSource;
  presetId?: string;
  subagentCollaborationMode?: SubagentCollaborationMode;
  subagentAllowAgentIds?: string[];
}

const escapeXmlText = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function resolveAvailableCollaboratorAgents<T extends CollaboratorMentionAgent>(
  agents: readonly T[],
  currentAgentId: string,
): T[] {
  const normalizedCurrentId = currentAgentId.trim() || AgentId.Main;
  const currentAgent = agents.find(agent => agent.id === normalizedCurrentId);
  const mode = currentAgent?.subagentCollaborationMode ?? SubagentCollaborationMode.All;
  if (mode === SubagentCollaborationMode.Disabled) {
    return [];
  }
  const allowSet = mode === SubagentCollaborationMode.Allowlist
    ? new Set((currentAgent?.subagentAllowAgentIds ?? []).map(id => id.trim()).filter(Boolean))
    : null;

  return agents.filter((agent) => {
    if (!agent.enabled) return false;
    if (agent.id === normalizedCurrentId) return false;
    if (allowSet && !allowSet.has(agent.id)) return false;
    return true;
  });
}

export function filterCollaboratorAgents<T extends CollaboratorMentionAgent>(
  collaborators: readonly T[],
  filter: string,
): T[] {
  const normalized = filter.trim().toLowerCase();
  if (!normalized) return [...collaborators];
  return collaborators.filter((agent) => (
    agent.name.toLowerCase().includes(normalized)
    || agent.id.toLowerCase().includes(normalized)
    || (agent.description || '').toLowerCase().includes(normalized)
  ));
}

export function extractMentionedCollaboratorAgents<T extends CollaboratorMentionAgent>(
  prompt: string,
  collaborators: readonly T[],
): T[] {
  if (!prompt || collaborators.length === 0) return [];
  // Sort longest names first in a single alternation regex so prefix names never
  // match inside a longer specialist name (e.g. "@博客发布" inside "@博客发布 Pro").
  const ordered = [...collaborators]
    .filter(agent => agent.name.trim().length > 0)
    .sort((a, b) => b.name.trim().length - a.name.trim().length);
  if (ordered.length === 0) return [];

  const byName = new Map<string, T>();
  for (const agent of ordered) {
    const key = agent.name.trim();
    if (!byName.has(key)) byName.set(key, agent);
  }

  const pattern = new RegExp(
    `@(${Array.from(byName.keys()).map(escapeRegex).join('|')})(?=$|[\\s,，。！？!?.;:：、)）\\]】])`,
    'g',
  );
  const matched: T[] = [];
  const seenIds = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(prompt)) !== null) {
    const agent = byName.get(match[1]);
    if (agent && !seenIds.has(agent.id)) {
      seenIds.add(agent.id);
      matched.push(agent);
    }
  }
  return matched;
}

export function buildMentionedAgentRoutingPrompt(mentionedAgents: readonly CollaboratorMentionAgent[]): string | undefined {
  if (mentionedAgents.length === 0) return undefined;
  const entries = mentionedAgents.map((agent) => [
    '  <collaborator>',
    `    <agent_id>${escapeXmlText(agent.id)}</agent_id>`,
    `    <name>${escapeXmlText(agent.name)}</name>`,
    ...(agent.description?.trim()
      ? [`    <description>${escapeXmlText(agent.description.trim())}</description>`]
      : []),
    '  </collaborator>',
  ].join('\n'));

  return [
    '## 本轮显式点名协作专家',
    '用户在本轮输入中使用 `@` 显式点名了以下协作专家：',
    '- 请优先通过 `subagent` 工具并传入对应 `<agent_id>` 将相关子任务委派给对应专家执行，保留其独立人设、记忆、技能与工作目录。',
    '- 传递自包含的完整任务说明与必要文件绝对路径。',
    '',
    '<mentioned_collaborators>',
    ...entries,
    '</mentioned_collaborators>',
  ].join('\n');
}

export function buildPromptMentionSegments(
  text: string,
  mediaLabels: MediaLabel[],
  collaborators: readonly CollaboratorMentionAgent[],
): MediaMentionSegment[] {
  const baseSegments = buildMediaMentionSegments(text, mediaLabels);
  const validNames = Array.from(new Set(
    collaborators
      .map(agent => agent.name.trim())
      .filter(Boolean),
  )).sort((a, b) => b.length - a.length);

  if (validNames.length === 0) return baseSegments;

  const pattern = new RegExp(
    `@(${validNames.map(escapeRegex).join('|')})(?=$|[\\s,，。！？!?.;:：、)）\\]】])`,
    'g',
  );

  const result: MediaMentionSegment[] = [];
  for (const segment of baseSegments) {
    if (segment.kind === MediaMentionSegmentKind.Mention) {
      result.push(segment);
      continue;
    }
    let lastIndex = 0;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(segment.text)) !== null) {
      if (match.index > lastIndex) {
        result.push({
          kind: MediaMentionSegmentKind.Text,
          text: segment.text.slice(lastIndex, match.index),
        });
      }
      result.push({
        kind: MediaMentionSegmentKind.Mention,
        text: match[0],
        label: match[1],
      });
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < segment.text.length) {
      result.push({
        kind: MediaMentionSegmentKind.Text,
        text: segment.text.slice(lastIndex),
      });
    }
  }

  return result.length > 0 ? result : [{ kind: MediaMentionSegmentKind.Text, text }];
}
