/**
 * Pure helpers for `@lobsterai/dsh-bundle` unified subagent & cross-agent
 * specialist delegation.
 * Zero DSH peer imports so Vitest can test all policy, anti-cycle, naming,
 * anti-impersonation, and prompt-formatting rules directly in Node.
 */

export const SUBAGENT_TOOL_NAME = 'subagent';
export const SEND_MESSAGE_TOOL_NAME = 'send_message';
export const SELF_AGENT_ID = 'self';
export const DELEGATE_AGENT_TOOL_NAME = 'delegate_agent';
export const LIST_COLLABORATORS_TOOL_NAME = 'list_collaborator_agents';
export const DELEGATE_MAX_DEPTH = 4;
export const MAX_INLINE_COLLABORATORS = 20;

// DSH's setting controls same-agent spawning. Named experts have their own
// collaboration policy. Both use the absolute depth of the same desktop tree.
export function selfSubagentDepthLimit(subagents) {
  return Math.min(DELEGATE_MAX_DEPTH, subagents.resolveMaxDepth() ?? DELEGATE_MAX_DEPTH);
}

// An invalid allowlist must not break prompt assembly for unrelated requests.
// Explicit choices are still checked against the live policy at execution.
export function subagentModelChoices(settings) {
  try {
    const routes = settings?.allowedRoutes();
    return routes?.length
      ? `Authorized generic subagent model choices (provider, model): ${JSON.stringify(routes)}`
      : '';
  } catch (error) {
    if (error?.code !== 'INVALID_MODEL_SELECTION_SETTINGS') throw error;
    return '';
  }
}

// Use the same live policy as DSH's spawn tool. The user-selected default
// replaces inheritance independently of permission for model-selected routes.
export function selfSubagentModelOptions(settings, args) {
  const { provider, model, reasoning_effort: reasoningEffort } = args;
  if (!provider && !model && !reasoningEffort) {
    const route = settings?.defaultRoute();
    return route && { provider: route.provider, model: route.model, reasoningEffort: undefined };
  }
  if (!provider || !model || !settings?.allowedRoutes()?.some(route => route.provider === provider && route.model === model)) {
    throw new Error('Select an authorized subagent provider and model together, or omit the model options.');
  }
  return { provider, model, reasoningEffort: reasoningEffort || undefined };
}

const DSH_AGENT_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
const UUID_PREFIX_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOT_RESERVED_NAME = 'lead';
const MAX_DESC_CHARS = 200;
const MAX_SKILLS_PER_LINE = 6;
const MIN_PRIMARY_LINE_CHARS = 24;
const MIN_SENTENCE_BOUNDARY_CHARS = 40;
const GENERIC_HEADING_RE = /^(?:角色|角色定位|角色与规则|角色设定|人设|定位|职责|规则|工作原则|输出风格|输出规范|行为准则|工作指南|指南|说明|系统提示词?|role|role\s*(?:&|and)\s*rules|identity|persona|purpose|responsibilities|instructions|guidelines|rules|system\s*prompt|overview)\s*[:：]?$/i;
const LEADING_ROLE_LABEL_RE = /^(?:角色定位|角色设定|角色|定位|职责|目标|核心职责|主要职责|简介|描述|role|identity|persona|purpose|summary|description)\s*[:：]\s*/i;
const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const GENERIC_AGENT_LABELS = new Set(['main', 'default', 'assistant', '主 agent', '主agent', '默认助手', '默认']);

export function isValidDshAgentName(value) {
  return typeof value === 'string' && DSH_AGENT_NAME_RE.test(value) && value !== ROOT_RESERVED_NAME;
}

export function isExplicitSelfAgentId(rawAgentId) {
  return typeof rawAgentId === 'string' && rawAgentId.trim().toLowerCase() === SELF_AGENT_ID;
}

/**
 * Resolve the ordered list of enabled LobsterAI agents that `currentAgentId`
 * is permitted to delegate to, excluding itself and any ancestor agent in the
 * current delegation chain (preventing direct and indirect cycles).
 */
export function resolveCollaborators(agentsMap, agentOrder, currentAgentId, ancestorAgentIds = new Set()) {
  if (!agentsMap || typeof agentsMap.get !== 'function' || agentsMap.size === 0) return [];
  const normalizedCurrent = typeof currentAgentId === 'string' && currentAgentId.trim().length > 0
    ? currentAgentId.trim()
    : 'main';
  const currentSpec = agentsMap.get(normalizedCurrent);
  const mode = currentSpec?.collaborationMode === 'allowlist' || currentSpec?.collaborationMode === 'disabled'
    ? currentSpec.collaborationMode
    : 'all';

  if (mode === 'disabled') return [];

  const allowSet = mode === 'allowlist'
    ? new Set(Array.isArray(currentSpec?.allowAgentIds) ? currentSpec.allowAgentIds : [])
    : null;
  if (allowSet && allowSet.size === 0) return [];

  const blocked = new Set(ancestorAgentIds);
  blocked.add(normalizedCurrent);

  const orderedIds = Array.isArray(agentOrder) && agentOrder.length > 0
    ? agentOrder
    : [...agentsMap.keys()];

  const result = [];
  const seen = new Set();
  for (const id of orderedIds) {
    if (seen.has(id) || blocked.has(id)) continue;
    const spec = agentsMap.get(id);
    if (!spec || spec.enabled === false) continue;
    if (allowSet && !allowSet.has(spec.id)) continue;
    seen.add(id);
    result.push(spec);
  }
  return result;
}

/**
 * Resolve model-supplied `agent_id` against the allowed collaborator roster.
 * Exact ID matches first; if a model passes an agent's display name (e.g.
 * "开发" or "博客自动发布") and it uniquely matches one allowed collaborator,
 * resolve it cleanly.
 */
export function resolveTargetAgentInput(collaborators, rawAgentId) {
  const rawQuery = typeof rawAgentId === 'string' ? rawAgentId.trim() : '';
  const query = rawQuery.replace(/^@+/, '').trim() || rawQuery;
  if (!query) {
    return { ok: false, error: 'agent_id must be a non-empty string.' };
  }

  const exactId = collaborators.find((agent) => agent.id === rawQuery || agent.id === query);
  if (exactId) return { ok: true, agent: exactId };

  const lowered = query.toLowerCase();
  const ciIdMatches = collaborators.filter((agent) => agent.id.toLowerCase() === lowered);
  if (ciIdMatches.length === 1) return { ok: true, agent: ciIdMatches[0] };

  const exactNameMatches = collaborators.filter((agent) => agent.name === rawQuery || agent.name === query);
  if (exactNameMatches.length === 1) return { ok: true, agent: exactNameMatches[0] };
  if (exactNameMatches.length > 1) {
    return {
      ok: false,
      error: `Multiple collaborator agents share the name "${query}". Pass an exact agent_id: ${exactNameMatches.map((a) => a.id).join(', ')}`,
    };
  }

  const ciNameMatches = collaborators.filter((agent) => agent.name.toLowerCase() === lowered);
  if (ciNameMatches.length === 1) return { ok: true, agent: ciNameMatches[0] };
  if (ciNameMatches.length > 1) {
    return {
      ok: false,
      error: `Multiple collaborator agents match "${query}". Pass an exact agent_id: ${ciNameMatches.map((a) => a.id).join(', ')}`,
    };
  }

  const available = collaborators.map((agent) => `${agent.id} (${agent.name})`).join(', ');
  return {
    ok: false,
    error: available
      ? `Agent "${query}" is not available for delegation from this agent (either not found, disabled, not allowed, or already in the current delegation ancestry). Available agents: ${available}`
      : `Agent "${query}" cannot be delegated: no collaborator agents are currently available from this agent.`,
  };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesAsciiIdentifier(text, candidate) {
  const escaped = escapeRegExp(candidate);
  return new RegExp(`(?<![a-z0-9_.-])${escaped}(?![a-z0-9_.-])`, 'i').test(text);
}

function matchesExplicitAtMention(text, candidate, isAscii) {
  const escaped = escapeRegExp(candidate);
  const boundary = isAscii ? '(?![a-z0-9_.-])' : '';
  return new RegExp(`(?:^|[\\s(（【「])@${escaped}${boundary}`, 'i').test(text);
}

function matchesLeadingSpecialistAddress(text, candidate, isAscii) {
  const escaped = escapeRegExp(candidate);
  const asciiBoundary = isAscii ? '(?![a-z0-9_.-])' : '';
  const explicitPrefix = '^[\\s【\\[「（(]*(?:@|找|让|请|叫|联系|内联|委派给?|交给?|转交给?|通知|派给|协作|由|你是|ask\\s+|delegate\\s+to\\s+|route\\s+to\\s+|assign\\s+to\\s+|hand\\s+off\\s+to\\s+)\\s*';
  if (new RegExp(`${explicitPrefix}${escaped}${asciiBoundary}`, 'i').test(text)) {
    return true;
  }
  const bareLead = '^[\\s【\\[「（(]*';
  const strictTail = isAscii
    ? '(?![a-z0-9_.-])(?:[\\s:：\\-—/、,，。】\\]」）)]|协助|处理|执行|完成|排查|修复|部署|接力|负责|来|$)'
    : '(?:[\\s:：\\-—/、,，。】\\]」）)]|协助|处理|执行|完成|排查|修复|部署|接力|负责|来|帮|$)';
  return new RegExp(`${bareLead}${escaped}${strictTail}`, 'i').test(text);
}

/**
 * Detect when a model calls `subagent` WITHOUT `agent_id` while clearly
 * addressing one of the configured specialist collaborator agents (e.g.
 * `name: "开发"`, `description: "内联云服务排查"`, or `prompt: "@sqt-dev ..."`).
 *
 * Returns the uniquely matched specialist agent, or `null` if no unique match
 * is found (allowing legitimate same-agent parallel subtasks to run unimpeded).
 */
export function detectUnintendedSpecialistTarget(collaborators, input = {}) {
  if (!Array.isArray(collaborators) || collaborators.length === 0) return null;

  const rawName = typeof input.name === 'string' ? input.name.trim() : '';
  if (rawName) {
    const byName = resolveTargetAgentInput(collaborators, rawName);
    if (byName.ok) return byName.agent;
  }

  const rawDescription = typeof input.description === 'string' ? input.description.trim() : '';
  const rawPromptHead = typeof input.prompt === 'string'
    ? input.prompt.trim().slice(0, 160)
    : '';

  const matched = [];
  for (const agent of collaborators) {
    const candidates = [];
    if (typeof agent.id === 'string' && agent.id.trim() && !UUID_PREFIX_RE.test(agent.id.trim())) {
      candidates.push(agent.id.trim());
    }
    if (typeof agent.name === 'string' && agent.name.trim()) {
      candidates.push(agent.name.trim());
    }

    let hit = false;
    for (const candidate of candidates) {
      const lowered = candidate.toLowerCase();
      if (candidate.length < 2 || GENERIC_AGENT_LABELS.has(lowered)) continue;
      const isAscii = /^[a-z0-9_-]+$/i.test(candidate);

      if (rawDescription) {
        if (rawDescription.toLowerCase() === lowered) {
          hit = true;
          break;
        }
        if (matchesLeadingSpecialistAddress(rawDescription, candidate, isAscii)) {
          hit = true;
          break;
        }
        if (matchesExplicitAtMention(rawDescription, candidate, isAscii)) {
          hit = true;
          break;
        }
        // Unanchored substring match only for structured multi-segment ASCII IDs (e.g. `sqt-dev`, `blog-publisher`),
        // avoiding false positives on common single words or filenames such as `SKILL.md`.
        if (isAscii && /[-_]/.test(candidate) && candidate.length >= 3 && matchesAsciiIdentifier(rawDescription, candidate)) {
          hit = true;
          break;
        }
      }

      if (
        rawPromptHead
        && (
          matchesLeadingSpecialistAddress(rawPromptHead, candidate, isAscii)
          || matchesExplicitAtMention(rawPromptHead, candidate, isAscii)
        )
      ) {
        hit = true;
        break;
      }
    }

    if (hit) matched.push(agent);
  }

  return matched.length === 1 ? matched[0] : null;
}

function toAsciiSlugCandidate(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || UUID_PREFIX_RE.test(trimmed)) return '';
  const normalized = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
  if (!normalized || normalized === ROOT_RESERVED_NAME || !/^[a-z]/.test(normalized)) return '';
  const bounded = normalized.slice(0, 28).replace(/-+$/g, '');
  return bounded.length >= 2 && bounded !== ROOT_RESERVED_NAME ? bounded : '';
}

function pickUniqueSlug(base, takenNames) {
  if (!base) return undefined;
  if (!takenNames.has(base)) return base;
  for (let suffix = 2; suffix <= 99; suffix += 1) {
    const candidate = `${base.slice(0, 31 - String(suffix).length)}-${suffix}`;
    if (isValidDshAgentName(candidate) && !takenNames.has(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Derive a DSH-compliant subagent tree name (`^[a-z][a-z0-9-]{0,31}$`, != `lead`).
 *
 * Unlike strict rejection, non-ASCII / uppercase / underscore / reserved
 * requested names (e.g. "开发", "SKILL", "sqt_dev", "lead") are gracefully
 * sanitized into an ASCII slug or fall back to the target specialist's slug /
 * `undefined` (DSH auto `agent-N`) so cross-agent delegation never crashes on
 * Chinese or mixed-case agent names.
 */
export function deriveDelegationChildName(targetAgent, takenNames = new Set(), requestedName) {
  if (requestedName !== undefined) {
    const trimmed = typeof requestedName === 'string' ? requestedName.trim() : '';
    if (isValidDshAgentName(trimmed)) {
      if (!takenNames.has(trimmed)) {
        return { ok: true, name: trimmed, explicit: true };
      }
      return { ok: true, name: pickUniqueSlug(trimmed, takenNames), explicit: false };
    }
    const sanitized = toAsciiSlugCandidate(trimmed);
    if (sanitized) {
      return { ok: true, name: pickUniqueSlug(sanitized, takenNames), explicit: false };
    }
  }

  const base = toAsciiSlugCandidate(targetAgent?.presetId)
    || toAsciiSlugCandidate(targetAgent?.id)
    || toAsciiSlugCandidate(targetAgent?.name);
  return { ok: true, name: pickUniqueSlug(base, takenNames), explicit: false };
}

function truncateLine(text, maxChars) {
  if (typeof text !== 'string') return '';
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, maxChars - 1).trimEnd()}…`;
}

function clampAtSentenceOrLimit(text, maxChars) {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  if (compact.length <= maxChars) return compact;
  const windowText = compact.slice(0, maxChars);
  const bestBoundary = Math.max(
    windowText.lastIndexOf('。'),
    windowText.lastIndexOf('！'),
    windowText.lastIndexOf('？'),
    windowText.lastIndexOf('. '),
    windowText.lastIndexOf('! '),
    windowText.lastIndexOf('? '),
  );
  if (bestBoundary >= MIN_SENTENCE_BOUNDARY_CHARS) {
    return windowText.slice(0, bestBoundary + 1).trim();
  }
  return `${compact.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function extractFallbackExcerpt(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  let text = raw.replace(/\r\n?/g, '\n');
  if (text.startsWith('---\n')) {
    const endIdx = text.indexOf('\n---', 4);
    if (endIdx !== -1) text = text.slice(endIdx + 4);
  }
  text = text.replace(/```[\s\S]*?```/g, '\n');

  const meaningful = [];
  for (const rawLine of text.split('\n')) {
    let line = rawLine.trim();
    if (!line || /^[-*_=\s]{3,}$/.test(line)) continue;
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^(?:[-*+•]\s+|\d+[.)]\s+)/, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line || GENERIC_HEADING_RE.test(line)) continue;
    line = line.replace(LEADING_ROLE_LABEL_RE, '').trim();
    if (!line) continue;
    meaningful.push(line);
    if (meaningful.length >= 3) break;
  }

  if (meaningful.length === 0) return '';
  if (meaningful.length === 1 || meaningful[0].length >= MIN_PRIMARY_LINE_CHARS) {
    return clampAtSentenceOrLimit(meaningful[0], MAX_DESC_CHARS);
  }
  const sep = CJK_CHAR_RE.test(meaningful[0]) ? '；' : '; ';
  return clampAtSentenceOrLimit(meaningful.join(sep), MAX_DESC_CHARS);
}

/**
 * Resolve a collaborator summary for the roster and discovery tool.
 * Falls back cleanly to a stripped excerpt of `systemPrompt` or the bound
 * working folder basename when `description` is blank.
 */
export function resolveCollaboratorDescription(agent) {
  if (!agent || typeof agent !== 'object') return '';
  const explicit = truncateLine(agent.description || '', MAX_DESC_CHARS);
  if (explicit) return explicit;
  const fromPrompt = extractFallbackExcerpt(agent.systemPrompt);
  if (fromPrompt) return fromPrompt;
  if (typeof agent.workingDirectory === 'string' && agent.workingDirectory.trim()) {
    const folder = agent.workingDirectory.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1);
    if (folder) return truncateLine(`workspace: ${folder}`, MAX_DESC_CHARS);
  }
  return '';
}

function formatAgentRow(agent) {
  const parts = [`- \`${agent.id}\` (${agent.name})`];
  const desc = resolveCollaboratorDescription(agent);
  if (desc) parts.push(`: ${desc}`);
  const skills = Array.isArray(agent.skillSummaries) ? agent.skillSummaries : [];
  if (skills.length > 0) {
    const names = skills.slice(0, MAX_SKILLS_PER_LINE).map((s) => s.name || s.id);
    const more = skills.length > MAX_SKILLS_PER_LINE ? ` +${skills.length - MAX_SKILLS_PER_LINE}` : '';
    parts.push(` [skills: ${names.join(', ')}${more}]`);
  }
  if (typeof agent.workingDirectory === 'string' && agent.workingDirectory.trim()) {
    const folder = agent.workingDirectory.trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).at(-1);
    if (folder && !desc.includes(folder)) {
      parts.push(` [cwd: ${folder}]`);
    }
  }
  return parts.join('');
}

/**
 * Build the top-level `tool:subagent` system prompt section matching DSH's
 * parallel delegation discipline while establishing specialist-first routing.
 */
export function buildUnifiedSubagentSectionPrompt({ hasCollaborators = false, specialistsOnly = false } = {}) {
  const paragraphs = [
    'Start independent delegations with `subagent` together in one assistant message and continue useful work while they run. When only waiting for their results remains, end your turn instead of sleeping or polling; the next result starts a new turn. Collect the subagent results required to complete the task before giving the user a final answer.',
  ];

  if (hasCollaborators) {
    paragraphs.push(
      'Specialist-first collaboration: when a task (or any part of a task) matches the role, skills, or domain of a configured specialist agent listed under "Available Specialist Agents" in runtime context — or when the user asks to coordinate/involve another AI — proactively delegate it by calling `subagent` WITH `agent_id` set to that specialist\'s `agent_id` (so it runs with its own persona, long-term memory, skills, working directory, and model). Omit model options for specialists.'
      + (specialistsOnly
        ? ' Only authorized specialist agents may be invoked. An explicit specialist `agent_id` is required.'
        : ' Omit `agent_id` (or pass `agent_id: "self"`) only for generic parallel subtasks under your own identity.'),
    );
  }

  paragraphs.push(
    'Bash, formatters, code generators, and scripts can overwrite concurrent edits without conflict detection; coordinate their changes explicitly. The agent integrating the work must review the final diff and run relevant tests.',
  );

  return paragraphs.join('\n\n');
}

/** Describe tools available to the root at request time, including after a spawn. */
export function formatRootSubagentIdentity(name, { canDelegate, canMessage, hasCollaborators }) {
  const lines = [`You are the root agent. Your name is ${JSON.stringify(name)}.`];
  if (canDelegate) {
    lines.push(hasCollaborators
      ? 'Start a new delegation with `subagent({ agent_id, description, prompt })` using an ID from "Available Specialist Agents".'
      : 'Start a new subtask with `subagent({ description, prompt })`.');
  }
  if (canMessage) {
    lines.push('Use `send_message` only for an existing member of this tree, addressed by its tree name. A specialist ID or display name does not start a delegation.');
    lines.push('Use list_agents({}) to inspect already-started subagents in this tree. It does NOT list configured specialist agents.');
  }
  return lines.join('\n');
}

/**
 * Format required runtime context advertising available LobsterAI specialist
 * collaborator agents for the unified `subagent` tool.
 */
export function formatCollaboratorRosterPrompt(collaborators, options = {}) {
  if (!Array.isArray(collaborators) || collaborators.length === 0) return '';
  const maxInline = typeof options.maxInline === 'number' && options.maxInline > 0
    ? options.maxInline
    : MAX_INLINE_COLLABORATORS;

  const shown = collaborators.slice(0, maxInline);
  const lines = [
    '## Available Specialist Agents',
    `Proactively delegate matching tasks by calling \`${SUBAGENT_TOOL_NAME}\` with \`agent_id\` set to one of the specialists below (runs with that specialist's own persona, memory, skills, working directory, and model). Pass a self-contained \`prompt\` with absolute paths, then end your turn when only waiting. For follow-ups use the tree name returned at creation.`,
    '',
    ...shown.map(formatAgentRow),
  ];

  if (collaborators.length > maxInline) {
    lines.push(
      '',
      `(${collaborators.length - maxInline} more specialist agents omitted; call \`${LIST_COLLABORATORS_TOOL_NAME}\` to inspect the full list.)`,
    );
  }
  return lines.join('\n');
}
