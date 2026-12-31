/**
 * @lobsterai/dsh-bundle — Persona & Scoped Skills Plugin
 *
 * 1. Injects LobsterAI's engine-independent workspace persona & memory files
 *    (`<workspacesDir>/<agentId>/{SOUL,IDENTITY,USER,MEMORY,AGENTS}.md`) via
 *    `ctx.systemPrompt.section(..., { interpolate: false })`, preventing any
 *    literal `{{...}}` in user Markdown from failing prompt interpolation.
 * 2. Registers a `ctx.skills` provider exposing LobsterAI's `<skillsDir>`
 *    filtered by global `skills_state` policy and per-agent `allowedSkillIds`.
 */

import { isSkillName } from '@deepseek-ai/dsh-skill';
import { scheduleFollowUpInstruction } from './host-tools-helpers.mjs';
import {
  AGENT_RULES_POLICY_PROMPT,
  assembleWorkspacePersona,
  buildStandingRulesReminder,
  buildWebSearchRoutingGuidance,
  DEFAULT_AGENT_ID,
  discoverLobsterSkills,
  isDefaultLobsterAgentPreset,
  MAX_RECENT_SESSION_RULE_UPDATES,
  MAX_SESSION_UPDATE_CHARS,
  MEMORY_WRITE_POLICY_PROMPT,
  parseSkillFrontmatter,
  readTextCached,
  resolveAssemblyAgentPresetId,
  SIDE_CHAT_RUNTIME_CONTEXT_PROMPT,
} from './persona-helpers.mjs';
import {
  getHostState,
  resolveSessionContext,
  resolveSessionId,
  resolveSessionWorkspaceDir,
} from './shared-state.mjs';

export const name = 'lobster-persona-scope';
export const inject = ['systemPrompt', 'skills'];

export function apply(ctx) {
  const state = getHostState(ctx);
  /** @type {WeakMap<object, string[]>} */
  const sessionRuleUpdates = new WeakMap();
  /** @type {WeakSet<object>} */
  const sessionRulesReplaced = new WeakSet();

  const recordSessionRuleUpdate = (session, summary) => {
    if (!session || typeof summary !== 'string') return;
    const compact = summary.replace(/\s+/g, ' ').trim();
    if (!compact) return;
    const bounded = compact.length > MAX_SESSION_UPDATE_CHARS
      ? `${compact.slice(0, MAX_SESSION_UPDATE_CHARS - 1)}…`
      : compact;
    const list = sessionRuleUpdates.get(session) ?? [];
    const existingIdx = list.indexOf(bounded);
    if (existingIdx >= 0) list.splice(existingIdx, 1);
    list.push(bounded);
    while (list.length > MAX_RECENT_SESSION_RULE_UPDATES) {
      list.shift();
    }
    sessionRuleUpdates.set(session, list);
  };

  const sessionHasCompactionCheckpoint = (session) => {
    const nodes = session?.surface?.nodes;
    if (!Array.isArray(nodes) || typeof session.eventAt !== 'function') return false;
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const ev = session.eventAt(nodes[i]);
      if (
        ev?.type === 'compaction/summary'
        || (ev?.type === 'user/message' && ev?.data?.source?.kind === 'compact-checkpoint')
      ) {
        return true;
      }
    }
    return false;
  };

  // Track successful in-session memory/rule saves so newly recorded rules are
  // immediately anchored via KV-cache-safe runtime context on the next step.
  ctx.on('tools/result', (exec, result) => {
    if (!exec?.agent?.session || result?.isError) return;
    const args = exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : null;
    if (!args) return;
    if (exec.name === 'lobster_memory_save' && typeof args.content === 'string' && args.content.trim()) {
      recordSessionRuleUpdate(exec.agent.session, `[memory] ${args.content.trim()}`);
    } else if (exec.name === 'lobster_agent_rules' && args.action === 'save') {
      const savedRules = typeof args.rules === 'string' ? args.rules.trim() : '';
      if (!savedRules) return;
      if (args.mode === 'append') {
        recordSessionRuleUpdate(exec.agent.session, `[agent rules appended] ${savedRules}`);
      } else {
        sessionRulesReplaced.add(exec.agent.session);
      }
    }
  });

  // A child's persona can replace deployment:persona-prefix. The host identity
  // must still precede that persona and the editable workspace documents.
  // Third-party agent presets (e.g. `pi` / `pi-plus`) own their own identity.
  ctx.systemPrompt.section({
    name: 'lobsterai:host-identity',
    order: -500,
    text: (assemblyCtx) => (
      isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, assemblyCtx))
        ? 'You are LobsterAI, a desktop AI assistant running on the LobsterAI DSH host.'
        : ''
    ),
  });

  // 1. Register workspace persona & long-term memory system prompt section.
  ctx.systemPrompt.section({
    name: 'lobsterai:workspace-persona',
    order: 200,
    interpolate: false,
    text: (assemblyCtx) => {
      const sessionId = resolveSessionId(assemblyCtx?.scope)
        ?? resolveSessionId(assemblyCtx?.agent);
      const bound = resolveSessionContext(ctx, state, sessionId);
      const customSystemPrompt = bound && typeof bound.customSystemPrompt === 'string'
        ? bound.customSystemPrompt
        : '';
      if (!isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, assemblyCtx))) {
        return customSystemPrompt.trim();
      }
      const agentId = bound && typeof bound.agentId === 'string'
        ? bound.agentId
        : DEFAULT_AGENT_ID;
      const workspaceDir = resolveSessionWorkspaceDir(
        ctx,
        state,
        sessionId,
        bound,
        assemblyCtx?.agent,
      );
      const memoryEnabled = typeof bound?.memoryEnabled === 'boolean'
        ? bound.memoryEnabled
        : state.memoryEnabled !== false;
      const persona = assembleWorkspacePersona(
        state.workspacesDir,
        agentId,
        customSystemPrompt,
        { workspaceDir, memoryEnabled },
      );
      const memoryPolicy = memoryEnabled ? MEMORY_WRITE_POLICY_PROMPT : '';
      const allowedSkillIds = bound && Array.isArray(bound.allowedSkillIds)
        ? new Set(bound.allowedSkillIds.filter((s) => typeof s === 'string'))
        : null;
      const roots = [
        ...(state.skillsDir ? [state.skillsDir] : []),
        ...state.skillsPolicy.extraDirs,
      ];
      const webSearchGuidance = buildWebSearchRoutingGuidance(roots, state.skillsPolicy, allowedSkillIds);
      const install = 'For requests to install a local or attached skill into My Skills, use lobster_skill_install. Its inspect action reports this instance’s actual skill root and install performs desktop security review and registration.';
      const officeGuidance = bound && typeof bound.officeAgentPrompt === 'string' && bound.officeAgentPrompt.trim().length > 0
        ? bound.officeAgentPrompt.trim()
        : 'When editing an existing `.docx`, `.xlsx`, or `.pptx` file, prefer LobsterAI\'s live in-place editor tools (`word_read`/`word_edit`, `excel_read`/`excel_edit`, `ppt_read`/`ppt_edit`; enable `word`/`excel`/`ppt` via `lobster_enable_tools` first if not yet visible) instead of rewriting the file with scripts.';
      return [persona, memoryPolicy, AGENT_RULES_POLICY_PROMPT, webSearchGuidance, install, officeGuidance].filter(Boolean).join('\n\n');
    },
  });

  // 1b. Inject per-turn media generation & skin workflow instructions as DSH
  // runtime context (`<system-reminder>`) rather than prepending raw prose into
  // the user's message, preventing models from confusing runtime policies with
  // user-stated memory preferences or polluting turn outlines.
  ctx.systemPrompt.context({
    name: 'lobsterai:media-turn',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY') + 1,
    interpolate: false,
    required: true,
    text: (assemblyCtx) => {
      const sessionId = resolveSessionId(assemblyCtx?.scope)
        ?? resolveSessionId(assemblyCtx?.agent);
      const bound = resolveSessionContext(ctx, state, sessionId);
      const instruction = bound && typeof bound.mediaTurnInstruction === 'string'
        ? bound.mediaTurnInstruction.trim()
        : '';
      return instruction ? `## Media Generation Policy (Current Turn)\n${instruction}` : '';
    },
  });

  ctx.systemPrompt.context({
    name: 'lobsterai:im-delivery',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY') + 1,
    required: true,
    interpolate: false,
    text: assembly => {
      const sessionId = resolveSessionId(assembly?.scope) ?? resolveSessionId(assembly?.agent);
      return state.sessionContexts.get(sessionId)?.imDeliveryInstruction || '';
    },
  });

  // Only a directly bound session may receive its task id. Child agents
  // normally inherit persona settings through resolveSessionContext.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return;
    // A direct DSH client can start another turn without a desktop binding.
    const bound = state.sessionContexts.get(session.id);
    if (bound?.scheduleFollowUpId) delete bound.scheduleFollowUpId;
  });
  ctx.systemPrompt.context({
    name: 'lobsterai:schedule-follow-up',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY') + 1,
    required: true,
    interpolate: false,
    text: assembly => {
      const sessionId = resolveSessionId(assembly?.scope) ?? resolveSessionId(assembly?.agent);
      return scheduleFollowUpInstruction(state.sessionContexts.get(sessionId));
    },
  });

  // 1c. Inject side-conversation soft-read-only guidance via KV-cache-safe
  // dynamic runtime context so the forked parent prefix stays byte-identical.
  ctx.systemPrompt.context({
    name: 'lobsterai:side-chat',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY') + 2,
    interpolate: false,
    required: true,
    text: (assemblyCtx) => {
      const sessionId = resolveSessionId(assemblyCtx?.scope)
        ?? resolveSessionId(assemblyCtx?.agent);
      const bound = resolveSessionContext(ctx, state, sessionId);
      return bound?.sideChat === true ? SIDE_CHAT_RUNTIME_CONTEXT_PROMPT : '';
    },
  });

  // 1d. Anchor newly recorded in-session rules/memories and re-anchor standing
  // rules right after context compaction via KV-cache-safe runtime context.
  ctx.systemPrompt.context({
    name: 'lobsterai:standing-rules-anchor',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY') + 3,
    interpolate: false,
    required: true,
    text: (assemblyCtx) => {
      const agent = assemblyCtx?.agent;
      const session = agent?.session;
      if (!agent || !session) return '';
      if (!isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, assemblyCtx))) {
        return '';
      }
      const sessionId = resolveSessionId(assemblyCtx?.scope) ?? resolveSessionId(agent);
      const bound = resolveSessionContext(ctx, state, sessionId);
      if (bound?.sideChat === true) return '';
      const recentUpdates = sessionRuleUpdates.get(session) ?? [];
      const afterCompaction = sessionHasCompactionCheckpoint(session);
      const rulesReplacedInSession = sessionRulesReplaced.has(session);
      if (recentUpdates.length === 0 && !afterCompaction && !rulesReplacedInSession) return '';
      const agentId = bound && typeof bound.agentId === 'string' ? bound.agentId : DEFAULT_AGENT_ID;
      const workspaceDir = resolveSessionWorkspaceDir(ctx, state, sessionId, bound, agent);
      const memoryEnabled = typeof bound?.memoryEnabled === 'boolean'
        ? bound.memoryEnabled
        : state.memoryEnabled !== false;
      return buildStandingRulesReminder({
        workspacesDir: state.workspacesDir,
        agentId,
        workspaceDir,
        memoryEnabled,
        recentUpdates,
        afterCompaction,
        rulesReplacedInSession,
      });
    },
  });

  // 2. Register LobsterAI scoped skills provider into DSH's skill registry.
  ctx.skills.registerProvider((control) => {
    state.invalidateSkills = () => control.invalidate();
    return {
      name: 'lobsterai-skills',
      async list(options) {
        const sessionId = resolveSessionId(options?.scope);
        const bound = resolveSessionContext(ctx, state, sessionId);
        const allowedSkillIds = bound && Array.isArray(bound.allowedSkillIds)
          ? new Set(bound.allowedSkillIds.filter((s) => typeof s === 'string'))
          : null;
        const selectedSkillIds = bound && Array.isArray(bound.selectedSkillIds)
          ? new Set(bound.selectedSkillIds.filter((s) => typeof s === 'string'))
          : null;
        const roots = [
          ...(state.skillsDir ? [state.skillsDir] : []),
          ...state.skillsPolicy.extraDirs,
        ];
        return discoverLobsterSkills(roots, state.skillsPolicy, allowedSkillIds, {
          cwd: options?.cwd,
          isSkillName,
          selectedSkillIds,
        });
      },
      async get(candidate) {
        const locator = candidate?.locator;
        if (!locator || typeof locator.filePath !== 'string') return undefined;
        const raw = readTextCached(locator.filePath);
        if (!raw) return undefined;
        const { body } = parseSkillFrontmatter(raw);
        return {
          name: locator.skillName,
          description: locator.description,
          provider: 'lobsterai-skills',
          source: locator.filePath,
          path: locator.filePath,
          content: body.trim(),
          invocation: {
            modelInvocable: candidate?.invocation?.modelInvocable !== false,
            userInvocable: candidate?.invocation?.userInvocable !== false,
          },
          resourceBase: {
            kind: 'directory',
            path: locator.dirPath,
          },
        };
      },
    };
  });

  ctx.effect(() => () => {
    state.invalidateSkills = null;
    state.pluginsReady.personaScope = false;
  }, 'lobster-persona-scope cleanup');

  state.pluginsReady.personaScope = true;
}
