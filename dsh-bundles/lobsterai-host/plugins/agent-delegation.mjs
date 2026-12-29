/**
 * @lobsterai/dsh-bundle — Unified Subagent & Specialist Delegation Plugin
 *
 * Replaces stock `dsh-tool-subagent` in `preset-lobsterai` with a single
 * unified `subagent` tool (mirroring Claude Code's `Agent(subagent_type)` and
 * Codex's `spawn_agent(agent_type)`):
 * 1. When `agent_id` is passed (and !== `"self"`), routes to that configured
 *    LobsterAI specialist agent (with its own persona, long-term memory,
 *    skills, working directory, and model), binds `delegatedChildAgents` +
 *    persists via Electron Main's bridge for cold resume, and enforces remote
 *    allowlist authorization.
 * 2. When `agent_id` is omitted (or `"self"`), runs a same-agent parallel
 *    subtask while guarding against accidental specialist impersonation when
 *    `name`/`description`/`prompt` targets a configured specialist.
 * 3. Always pre-reserves `childId` and emits it in `presentationMeta`, giving
 *    `remote-turn.mjs` deterministic child tracking for every subagent run.
 * 4. Keeps `delegate_agent` visible ONLY on resumed legacy sessions whose
 *    `requestHeader().tools` already admitted it (zero KV-cache regression).
 * 5. Registers the authoritative `tool:subagent` system prompt section,
 *    scopes the root `subagent:identity` provider so `list_agents`
 *    is never mistaken for the specialist roster, and injects the required
 *    `lobsterai:collaborators` runtime context right after `subagent:identity`.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { delegationDepthOf, ROOT_AGENT_NAME } from '@deepseek-ai/dsh-subagent';
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  buildUnifiedSubagentSectionPrompt,
  DELEGATE_AGENT_TOOL_NAME,
  DELEGATE_MAX_DEPTH,
  deriveDelegationChildName,
  detectUnintendedSpecialistTarget,
  formatCollaboratorRosterPrompt,
  formatRootSubagentIdentity,
  isExplicitSelfAgentId,
  LIST_COLLABORATORS_TOOL_NAME,
  MAX_INLINE_COLLABORATORS,
  resolveCollaboratorDescription,
  resolveCollaborators,
  resolveTargetAgentInput,
  selfSubagentDepthLimit,
  selfSubagentModelOptions,
  SELF_AGENT_ID,
  SEND_MESSAGE_TOOL_NAME,
  SUBAGENT_TOOL_NAME,
  subagentModelChoices,
} from './agent-delegation-helpers.mjs';
import { isDefaultLobsterAgentPreset, resolveAssemblyAgentPresetId } from './persona-helpers.mjs';
import { callLobsterBridge, getHostState, resolveSessionContext, resolveSessionId } from './shared-state.mjs';

export const name = 'lobster-agent-delegation';
export const inject = ['tools', 'subagents', 'systemPrompt', 'agents'];

const MODEL_SELECTION_SERVICE = 'subagentModelSelection';
const SUBAGENT_BINDING_BRIDGE_PATH = '/dsh-bridge/subagent-binding';
const DEFAULT_AGENT_ID = 'main';

function isExistingDirectory(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return false;
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Collect LobsterAI agent IDs across the calling session and all its ancestors
 * to block self-delegation and A -> B -> A cycles.
 */
function collectAncestorAgentIds(ctx, state, agent) {
  const ancestorIds = new Set();
  const visitedSessions = new Set();
  let currentSessionId = resolveSessionId(agent);
  while (currentSessionId && !visitedSessions.has(currentSessionId)) {
    visitedSessions.add(currentSessionId);
    const bound = resolveSessionContext(ctx, state, currentSessionId);
    if (bound && typeof bound.agentId === 'string' && bound.agentId.trim().length > 0) {
      ancestorIds.add(bound.agentId.trim());
    }
    const header = ctx.get('agents')?.get(currentSessionId)?.session?.header;
    if (header?.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession.length > 0) {
      currentSessionId = header.parentSession;
      continue;
    }
    const binding = state.delegatedChildAgents.get(currentSessionId);
    if (binding && typeof binding.parentDshSessionId === 'string' && binding.parentDshSessionId.length > 0) {
      currentSessionId = binding.parentDshSessionId;
      continue;
    }
    break;
  }
  return ancestorIds;
}

function collectTakenChildNames(parent) {
  const taken = new Set();
  const events = typeof parent?.session?.ownEvents === 'function'
    ? parent.session.ownEvents()
    : parent?.session?.events;
  if (Array.isArray(events)) {
    for (const ev of events) {
      if (ev?.type === 'subagent/catalog' && typeof ev?.data?.name === 'string') {
        taken.add(ev.data.name);
      }
    }
  }
  return taken;
}

function hasToolInRequestHeader(agent, toolName) {
  const headerTools = agent?.session?.requestHeader?.()?.tools;
  return Array.isArray(headerTools) && headerTools.some((t) => t?.name === toolName);
}

/**
 * Preflight a specialist agent's explicit LLM model route via DSH `ctx.llm`.
 * Retries without `reasoningEffort` if the model rejects the configured effort,
 * and falls back cleanly to `undefined` (inherit parent model) if the provider
 * or model is no longer available.
 */
async function resolveTargetAgentModelOptions(ctx, targetAgent, signal) {
  const sel = targetAgent?.modelSelection;
  if (!sel || typeof sel.provider !== 'string' || typeof sel.model !== 'string') {
    return undefined;
  }
  const provider = sel.provider.trim();
  const model = sel.model.trim();
  if (!provider || !model) return undefined;
  const effort = typeof sel.reasoningEffort === 'string' && sel.reasoningEffort.trim().length > 0
    ? sel.reasoningEffort.trim()
    : undefined;

  const llm = ctx.get('llm');
  if (!llm || typeof llm.resolveCallConfig !== 'function') {
    return {
      provider,
      model,
      ...(effort ? { reasoningEffort: effort } : {}),
    };
  }

  try {
    await llm.resolveCallConfig(
      { provider, model, ...(effort ? { reasoningEffort: effort } : {}) },
      signal,
    );
    return {
      provider,
      model,
      ...(effort ? { reasoningEffort: effort } : {}),
    };
  } catch (error) {
    if (effort) {
      try {
        await llm.resolveCallConfig({ provider, model }, signal);
        ctx.logger.warn(
          `[LobsterAI:AgentDelegation] target agent "${targetAgent.id}" reasoningEffort "${effort}" rejected for ${provider}/${model}; retrying without reasoningEffort`,
        );
        return { provider, model };
      } catch (fallbackErr) {
        ctx.logger.warn(
          `[LobsterAI:AgentDelegation] target agent "${targetAgent.id}" model ${provider}/${model} unavailable; falling back to parent model: ${fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)}`,
        );
        return undefined;
      }
    }
    ctx.logger.warn(
      `[LobsterAI:AgentDelegation] target agent "${targetAgent.id}" model ${provider}/${model} unavailable; falling back to parent model: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

export function apply(ctx) {
  const state = getHostState(ctx);

  function checkDepth(parent, limit) {
    const depth = delegationDepthOf(parent);
    if (depth >= limit) {
      throw new Error(
        `Delegation depth ${depth + 1} exceeds maximum allowed delegation depth (${limit}). Complete the task directly or report back to your parent agent.`,
      );
    }
  }

  function canStartSelf(agent) {
    const bound = resolveSessionContext(ctx, state, resolveSessionId(agent));
    return !bound?.sideChat && !Array.isArray(bound?.remoteAllowedAgentIds)
      && delegationDepthOf(agent) < selfSubagentDepthLimit(ctx.subagents);
  }

  const getAvailableCollaboratorsForAgent = (agent) => {
    if (!agent || delegationDepthOf(agent) >= DELEGATE_MAX_DEPTH) return [];
    const bound = resolveSessionContext(ctx, state, resolveSessionId(agent));
    if (bound?.sideChat) return [];
    const currentAgentId = bound?.agentId || DEFAULT_AGENT_ID;
    const ancestors = collectAncestorAgentIds(ctx, state, agent);
    const collaborators = resolveCollaborators(state.agents, state.agentOrder, currentAgentId, ancestors);
    const allowed = bound?.remoteAllowedAgentIds;
    return Array.isArray(allowed) ? collaborators.filter((target) => allowed.includes(target.id)) : collaborators;
  };

  async function executeSpecialistDelegation(args, exec, rawAgentId) {
    const parent = exec.agent;
    if (!parent) {
      throw new Error('subagent requires a calling agent (exec.agent was undefined)');
    }

    checkDepth(parent, DELEGATE_MAX_DEPTH);

    const collaborators = getAvailableCollaboratorsForAgent(parent);
    const targetResolution = resolveTargetAgentInput(collaborators, rawAgentId);
    if (!targetResolution.ok) {
      throw new Error(targetResolution.error);
    }
    const targetAgent = targetResolution.agent;

    const takenNames = collectTakenChildNames(parent);
    const nameResolution = deriveDelegationChildName(targetAgent, takenNames, args.name);

    const explicitCwd = typeof args.cwd === 'string' && args.cwd.trim().length > 0
      ? args.cwd.trim()
      : undefined;
    let resolvedCwd = explicitCwd;
    if (!resolvedCwd && typeof targetAgent.workingDirectory === 'string' && targetAgent.workingDirectory.trim().length > 0) {
      if (isExistingDirectory(targetAgent.workingDirectory.trim())) {
        resolvedCwd = targetAgent.workingDirectory.trim();
      } else {
        ctx.logger.warn(
          `[LobsterAI:AgentDelegation] target agent "${targetAgent.id}" workingDirectory does not exist: "${targetAgent.workingDirectory}"; inheriting parent cwd`,
        );
      }
    }

    const remoteScope = resolveSessionContext(ctx, state, resolveSessionId(parent));
    if (Array.isArray(remoteScope?.remoteAllowedAgentIds) && explicitCwd) {
      throw new Error('Remote delegation requires an authorized agent workspace.');
    }
    const targetModelOptions = await resolveTargetAgentModelOptions(ctx, targetAgent, exec.signal);
    exec.signal.throwIfAborted();

    const parentSessionId = resolveSessionId(parent);
    const parentBound = resolveSessionContext(ctx, state, parentSessionId);
    if (!getAvailableCollaboratorsForAgent(parent).some((target) => target.id === targetAgent.id)) {
      throw new Error('The delegated agent is no longer available.');
    }
    const childId = randomUUID();

    state.delegatedChildAgents.set(childId, {
      targetAgentId: targetAgent.id,
      ...(parentBound?.remoteRequestId ? { remoteRequestId: parentBound.remoteRequestId } : {}),
      ...(parentSessionId ? { parentDshSessionId: parentSessionId } : {}),
      ...(parentBound?.coworkSessionId ? { rootCoworkSessionId: parentBound.coworkSessionId } : {}),
      ...(resolvedCwd ? { workspaceDir: resolvedCwd } : {}),
    });

    const persistBinding = async (action) => {
      const requireGuard = action === 'set' && Array.isArray(parentBound?.remoteAllowedAgentIds);
      if (requireGuard && (!state.bridgeUrl || !parentSessionId || !parentBound?.coworkSessionId || !parentBound?.remoteRequestId)) {
        throw new Error('Remote delegation guard unavailable.');
      }
      if (!state.bridgeUrl || !parentSessionId || !parentBound?.coworkSessionId) return;
      try {
        const reply = await callLobsterBridge(
          state,
          SUBAGENT_BINDING_BRIDGE_PATH,
          action === 'delete'
            ? { action: 'delete', childSessionId: childId }
            : {
                action: 'set',
                ...(requireGuard ? { remoteRequestId: parentBound.remoteRequestId } : {}),
                childSessionId: childId,
                parentDshSessionId: parentSessionId,
                rootCoworkSessionId: parentBound.coworkSessionId,
                targetAgentId: targetAgent.id,
              },
          action === 'delete' ? undefined : exec.signal,
        );
        if (reply.error === 'SETTINGS_OPERATION_PENDING') throw new Error(reply.error);
        if (requireGuard && (!reply.ok || reply.data?.ok !== true)) throw new Error('Remote delegation authorization failed.');
      } catch (error) {
        if (requireGuard || error?.message === 'SETTINGS_OPERATION_PENDING') throw error;
        ctx.logger.warn(
          `[LobsterAI:AgentDelegation] failed to ${action} durable subagent binding for "${childId}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };

    const startWithName = (candidateName) => ctx.subagents.startActivation({
      provider: 'spawn',
      childId,
      parent,
      label: args.description,
      ...(candidateName !== undefined ? { name: candidateName } : {}),
      ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
      prompt: [{ type: 'text', text: args.prompt }],
      ...(targetModelOptions !== undefined ? { agentOptions: targetModelOptions } : {}),
      maxDepth: DELEGATE_MAX_DEPTH,
      signal: exec.signal,
      delivery: 'parent',
    });

    try {
      await persistBinding('set');
      exec.signal.throwIfAborted();
      if (!getAvailableCollaboratorsForAgent(parent).some((target) => target.id === targetAgent.id)) {
        throw new Error('The delegated agent is no longer available.');
      }
      let started;
      try {
        started = await startWithName(nameResolution.name);
      } catch (error) {
        const isDuplicateAutoName = !nameResolution.explicit
          && nameResolution.name !== undefined
          && error && typeof error === 'object'
          && error.code === 'DUPLICATE_AGENT_NAME';
        if (!isDuplicateAutoName) throw error;
        started = await startWithName(undefined);
      }

      return {
        kind: 'activation',
        name: started.name,
        childId: started.childId,
        agentId: targetAgent.id,
        agentName: targetAgent.name,
      };
    } catch (error) {
      state.delegatedChildAgents.delete(childId);
      await persistBinding('delete');
      throw error;
    }
  }

  async function executeSelfSubagent(args, exec, { explicitSelf }) {
    const parent = exec.agent;
    if (!parent) {
      throw new Error('subagent requires a calling agent (exec.agent was undefined)');
    }

    const limit = selfSubagentDepthLimit(ctx.subagents);
    checkDepth(parent, limit);

    const parentSessionId = resolveSessionId(parent);
    const remoteScope = resolveSessionContext(ctx, state, parentSessionId);
    if (remoteScope?.sideChat) throw new Error('Delegation is disabled in side conversations.');
    if (Array.isArray(remoteScope?.remoteAllowedAgentIds)) {
      throw new Error('Remote delegation requires specifying an authorized specialist `agent_id`.');
    }

    if (!explicitSelf) {
      const collaborators = getAvailableCollaboratorsForAgent(parent);
      const unintended = detectUnintendedSpecialistTarget(collaborators, {
        name: args.name,
        description: args.description,
        prompt: args.prompt,
      });
      if (unintended) {
        throw new Error(
          `Target "${unintended.name}" (agent_id: "${unintended.id}") is a configured specialist agent. `
          + `Re-call \`${SUBAGENT_TOOL_NAME}\` with \`agent_id: "${unintended.id}"\` so the task runs with "${unintended.name}"'s own persona, memory, skills, working directory, and model. `
          + `Only pass \`agent_id: "${SELF_AGENT_ID}"\` if you intentionally want a generic subtask under your own identity.`,
        );
      }
    }

    const agentOptions = selfSubagentModelOptions(ctx.get(MODEL_SELECTION_SERVICE), args);
    const takenNames = collectTakenChildNames(parent);
    const nameResolution = deriveDelegationChildName(null, takenNames, args.name);
    const explicitCwd = typeof args.cwd === 'string' && args.cwd.trim().length > 0
      ? args.cwd.trim()
      : undefined;
    const childId = randomUUID();

    const startWithName = (candidateName) => ctx.subagents.startActivation({
      provider: 'spawn',
      childId,
      parent,
      label: args.description,
      ...(candidateName !== undefined ? { name: candidateName } : {}),
      ...(explicitCwd !== undefined ? { cwd: explicitCwd } : {}),
      prompt: [{ type: 'text', text: args.prompt }],
      ...(agentOptions ? { agentOptions } : {}),
      maxDepth: limit,
      signal: exec.signal,
      delivery: 'parent',
    });

    let started;
    try {
      started = await startWithName(nameResolution.name);
    } catch (error) {
      const isDuplicateAutoName = !nameResolution.explicit
        && nameResolution.name !== undefined
        && error && typeof error === 'object'
        && error.code === 'DUPLICATE_AGENT_NAME';
      if (!isDuplicateAutoName) throw error;
      started = await startWithName(undefined);
    }

    return {
      kind: 'activation',
      name: started.name,
      childId: started.childId,
    };
  }

  const unifiedSubagentTool = defineTool({
    name: SUBAGENT_TOOL_NAME,
    description:
      'Delegate a self-contained task to a configured specialist agent (pass `agent_id` from "Available Specialist Agents" so it runs with its own persona, memory, skills, cwd, and model) or a generic same-agent subagent (omit `agent_id` or pass `"self"`). '
      + 'Returns immediately with its name; its completion notice is delivered automatically when done. Use `send_message` for follow-ups.',
    parameters: {
      agent_id: {
        type: 'string',
        description: 'Target specialist `agent_id` (or display name) from "Available Specialist Agents". Always set for specialists; omit or `"self"` only for generic same-agent subtasks.',
      },
      description: {
        type: 'string',
        required: true,
        description: 'Short (3-8 word) task summary in the user\'s language.',
      },
      prompt: {
        type: 'string',
        required: true,
        description: 'Complete, self-contained task prompt with absolute file paths and required context.',
      },
      cwd: {
        type: 'string',
        description: 'Optional working directory override (defaults to the specialist\'s configured cwd or yours).',
      },
      name: {
        type: 'string',
        description: 'Optional short name for this run (auto-normalized if non-ASCII/invalid; `lead` is reserved).',
      },
      provider: { type: 'string', description: 'Authorized provider ID for a generic subtask only. Requires model.' },
      model: { type: 'string', description: 'Authorized model ID. Omit both fields for the user default.' },
      reasoning_effort: { type: 'string', description: 'Optional effort for the explicitly selected provider and model.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', required: true, const: 'activation' },
          name: { type: 'string', required: true },
          childId: { type: 'string', required: true },
          agentId: { type: 'string' },
          agentName: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.agentId
          ? `delegated task to specialist agent "${value.agentName || value.agentId}" (${value.agentId}) as subagent ${value.name}`
          : `started subagent ${value.name}`,
      }],
      presentationMeta: (_args, value) => ({
        kind: value.kind,
        name: value.name,
        childId: value.childId,
        ...(value.agentId ? { agentId: value.agentId } : {}),
      }),
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const rawAgentId = typeof args.agent_id === 'string' ? args.agent_id.trim() : '';
      if (!rawAgentId || isExplicitSelfAgentId(rawAgentId)) {
        return executeSelfSubagent(args, exec, { explicitSelf: isExplicitSelfAgentId(rawAgentId) });
      }
      // A named expert owns its model route. Generic model hints must neither
      // override it nor prevent an otherwise authorized delegation.
      return executeSpecialistDelegation(args, exec, rawAgentId);
    },
  });

  // Backward-compatible thin alias kept ONLY for historical sessions whose
  // logged `requestHeader().tools` already admitted `delegate_agent`.
  const legacyDelegateTool = defineTool({
    name: DELEGATE_AGENT_TOOL_NAME,
    description:
      'Delegate a self-contained task to another configured LobsterAI specialist agent '
      + '(legacy alias for `subagent` with `agent_id`).',
    parameters: {
      agent_id: {
        type: 'string',
        required: true,
        description: 'The `agent_id` of the target specialist agent from the Available Specialist Agents list.',
      },
      description: {
        type: 'string',
        required: true,
        description: 'A short (3-8 word) description of the delegated task for display, in the user\'s language.',
      },
      prompt: {
        type: 'string',
        required: true,
        description:
          'The complete, self-contained task for the target specialist agent. '
          + 'It does not see this conversation, so include absolute file paths and all required context.',
      },
      cwd: {
        type: 'string',
        description:
          'Optional initial working directory override. Omit to use the target agent\'s configured working directory (or inherit yours if unset).',
      },
      name: {
        type: 'string',
        description:
          'Optional unique name for this delegated run within your children.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', required: true, const: 'activation' },
          name: { type: 'string', required: true },
          childId: { type: 'string', required: true },
          agentId: { type: 'string', required: true },
          agentName: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `delegated task to specialist agent "${value.agentName}" (${value.agentId}) as subagent ${value.name}`,
      }],
      presentationMeta: (_args, value) => ({
        kind: value.kind,
        name: value.name,
        childId: value.childId,
        agentId: value.agentId,
      }),
    },
    isConcurrencySafe: () => true,
    execute(args, exec) {
      return executeSpecialistDelegation(args, exec, args.agent_id);
    },
  });

  const listCollaboratorsTool = defineTool({
    name: LIST_COLLABORATORS_TOOL_NAME,
    description:
      `List all configured LobsterAI specialist agents that this agent is allowed to delegate tasks to via \`${SUBAGENT_TOOL_NAME}\` (with \`agent_id\`).`,
    parameters: {},
    isConcurrencySafe: () => true,
    output: {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            agent_id: { type: 'string', required: true },
            name: { type: 'string', required: true },
            description: { type: 'string' },
            skills: { type: 'array', items: { type: 'string' } },
            working_directory: { type: 'string' },
          },
        },
      },
      render: (_args, entries) => [{
        type: 'text',
        text: entries.length === 0
          ? 'No collaborator specialist agents are available.'
          : entries.map((e) => (
              `${e.agent_id} (${e.name})${e.description ? `: ${e.description}` : ''}${e.skills?.length ? ` [skills: ${e.skills.join(', ')}]` : ''}${e.working_directory ? ` [cwd: ${e.working_directory}]` : ''}`
            )).join('\n'),
      }],
    },
    async execute(_args, exec) {
      const collaborators = getAvailableCollaboratorsForAgent(exec.agent);
      return collaborators.map((agent) => {
        const desc = resolveCollaboratorDescription(agent);
        return {
          agent_id: agent.id,
          name: agent.name,
          ...(desc ? { description: desc } : {}),
          ...(Array.isArray(agent.skillSummaries) && agent.skillSummaries.length > 0
            ? { skills: agent.skillSummaries.map((s) => s.name || s.id) }
            : {}),
          ...(typeof agent.workingDirectory === 'string' && agent.workingDirectory.trim()
            ? { working_directory: agent.workingDirectory.trim() }
            : {}),
        };
      });
    },
  });

  // DSH 0.3 reads an inclusion for the viewing scope on each lookup.
  // Keep the unscoped catalog complete for tool ordering and restrictions.
  // Re-evaluate bindings and roster changes without mutating a registry in a read.
  const delegationTools = [unifiedSubagentTool, legacyDelegateTool, listCollaboratorsTool];
  function visibleTo(tool, agent) {
    if (agent === undefined) return true;
    if (!agent?.session) return false;
    if (hasToolInRequestHeader(agent, tool.name)) return true;
    if (tool === legacyDelegateTool) return false;
    if (!isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, { agent }))) return false;
    if (!ctx.subagents.getProvider('spawn')) return false;
    if (tool === listCollaboratorsTool) {
      return getAvailableCollaboratorsForAgent(agent).length > MAX_INLINE_COLLABORATORS;
    }
    return canStartSelf(agent) || getAvailableCollaboratorsForAgent(agent).length > 0;
  }
  const disposeDelegationTools = ctx.tools.include({
    get: (name, scope) => delegationTools.find((tool) => tool.name === name && visibleTo(tool, scope)),
    getAll: (scope) => delegationTools.filter((tool) => visibleTo(tool, scope)),
  });

  const disposeSubagentSection = ctx.systemPrompt.section({
    name: `tool:${SUBAGENT_TOOL_NAME}`,
    order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT'),
    text: (assemblyCtx) => {
      const agent = assemblyCtx?.agent;
      if (!agent) return '';
      if (ctx.tools.get(SUBAGENT_TOOL_NAME, assemblyCtx.scope) !== unifiedSubagentTool) {
        return '';
      }
      const collaborators = getAvailableCollaboratorsForAgent(agent);
      const specialistsOnly = !canStartSelf(agent);
      if (specialistsOnly && !collaborators.length) return '';
      return buildUnifiedSubagentSectionPrompt({
        hasCollaborators: collaborators.length > 0,
        specialistsOnly,
      });
    },
  });

  const disposeCollaboratorsContext = ctx.systemPrompt.context({
    name: 'lobsterai:collaborators',
    order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION') + 1,
    required: true,
    interpolate: false,
    text: (assemblyCtx) => {
      const agent = assemblyCtx?.agent;
      if (!agent) return '';
      if (!isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, assemblyCtx))) return '';
      if (!ctx.subagents.getProvider('spawn')) return '';
      const collaborators = getAvailableCollaboratorsForAgent(agent);
      const roster = formatCollaboratorRosterPrompt(collaborators, { maxInline: MAX_INLINE_COLLABORATORS });
      if (!canStartSelf(agent)) {
        if (roster) {
          return `${roster}\nOnly listed specialists may be delegated to. Supply their \`agent_id\`. Generic subtasks and model overrides are unavailable.`;
        }
        if (
          hasToolInRequestHeader(agent, SUBAGENT_TOOL_NAME)
          || hasToolInRequestHeader(agent, DELEGATE_AGENT_TOOL_NAME)
        ) {
          return 'No new delegations are available. Complete the task directly or message an existing collaborator.';
        }
        return '';
      }
      return [roster, subagentModelChoices(ctx.get(MODEL_SELECTION_SERVICE))]
        .filter(Boolean).join('\n');
    },
  });

  // DSH refreshContext() re-reads registered providers after system-prompt/assemble.
  // Scope the override to the root so children keep DSH's parent routing instructions.
  ctx.on('agent/created', ({ agent }) => {
    if (!agent.session?.header || agent.session.header.origin) return;
    if (resolveSessionContext(ctx, state, resolveSessionId(agent))?.sideChat) return;
    agent.ctx.systemPrompt.context({
      name: 'subagent:identity',
      order: ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
      required: true,
      interpolate: false,
      text: ({ scope }) => {
        const hasCollaborators = getAvailableCollaboratorsForAgent(agent).length > 0;
        return formatRootSubagentIdentity(ROOT_AGENT_NAME, {
          canDelegate: (hasCollaborators || canStartSelf(agent))
            && ctx.tools.get(SUBAGENT_TOOL_NAME, scope) === unifiedSubagentTool,
          canMessage: Boolean(ctx.tools.get(SEND_MESSAGE_TOOL_NAME, scope)),
          hasCollaborators,
        });
      },
    });
  });

  ctx.effect(() => () => {
    disposeDelegationTools();
    disposeSubagentSection();
    disposeCollaboratorsContext();
    state.pluginsReady.agentDelegation = false;
  }, 'lobster-agent-delegation cleanup');

  state.pluginsReady.agentDelegation = true;
}
