/**
 * @lobsterai/dsh-bundle — Idle Session/Agent & Persistent Shell Reaper Plugin
 *
 * Captures `AgentHandle.dispose` from `ctx.agents.create` / `ctx.agents.resume`,
 * tracks per-session activity timestamps, and periodically disposes genuinely
 * idle live Agents (releasing their Session event arrays, projections, file
 * locks, and any owner-scoped persistent PTY shells).
 *
 * When a user later sends a follow-up message to an evicted session, DSH's
 * `ApiSessionAgentController.resume` transparently reloads it from disk.
 */

import {
  resolveSessionReaperConfig,
  selectIdleAgentsToReap,
} from './session-reaper-helpers.mjs';
import { getHostState, resolveSessionId } from './shared-state.mjs';

export const name = 'lobster-session-reaper';
export const inject = ['agents'];

function hasRunningBackgroundJobs(ctx, sessionId) {
  try {
    const jobs = ctx.get('jobs');
    if (!jobs || typeof jobs.list !== 'function') return false;
    const list = jobs.list(sessionId);
    return Array.isArray(list) && list.some((job) => job && (job.status === 'running' || job.status === 'stopping'));
  } catch {
    return false;
  }
}

function hasPendingInteractions(ctx, sessionId) {
  try {
    const interactions = ctx.get('interactions');
    if (!interactions) return false;
    if (typeof interactions.list === 'function') {
      const list = interactions.list(sessionId);
      if (Array.isArray(list) && list.length > 0) return true;
    }
    if (typeof interactions.pending === 'function') {
      const pending = interactions.pending(sessionId);
      if (Array.isArray(pending) && pending.length > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function hasActiveTerminalCommand(ctx, agent) {
  try {
    // The sidebar PTYs have a different registry from persistent Agent shells.
    // Disposing the Agent would also kill retained, hidden user terminals.
    if (ctx.get('terminalController')?.list(agent.id).some(info => info.origin === 'user')) return true;
    const terminals = ctx.get('terminals');
    if (!terminals) return false;
    const pending = terminals.pendingSpawns?.get?.(agent);
    if (pending && pending.size > 0) return true;
    if (terminals.sessions instanceof Map) {
      for (const record of terminals.sessions.values()) {
        if (record && record.owner === agent && (record.active !== undefined || record.closing !== undefined)) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

function countLiveTerminals(ctx) {
  try {
    const terminals = ctx.get('terminals');
    if (terminals?.sessions instanceof Map) return terminals.sessions.size;
  } catch {
    // ignore
  }
  return 0;
}

function hasArmedGoal(ctx, agent) {
  try {
    const goals = ctx.get('goals');
    if (!goals || typeof goals.get !== 'function') return false;
    const goal = goals.get(agent);
    return Boolean(goal && goal.phase === 'active' && goal.activation === 'armed');
  } catch {
    return false;
  }
}

function resolveDirectParentSessionId(agent, state) {
  const delegated = state?.delegatedChildAgents?.get?.(agent?.id);
  if (typeof delegated?.parentDshSessionId === 'string' && delegated.parentDshSessionId) {
    return delegated.parentDshSessionId;
  }
  // Only treat header.parentSession as a subagent relationship when origin === 'subagent';
  // ordinary forked user sessions also record header.parentSession.
  const header = agent?.session?.header;
  if (header?.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession) {
    return header.parentSession;
  }
  return null;
}

export function apply(ctx) {
  const state = getHostState(ctx);
  const config = resolveSessionReaperConfig(process.env);
  /** @type {Map<string, () => Promise<void>>} */
  const agentDisposers = new Map();
  /** @type {Map<string, number>} */
  const lastActivityBySession = new Map();
  /** @type {Set<string>} */
  const disposingIds = new Set();
  /** @type {Map<string, Set<string>>} */
  const activeSubagentRuns = new Map();
  let reapedTotal = 0;
  let sweepInFlight = null;

  const touch = (sessionId) => {
    if (typeof sessionId === 'string' && sessionId.length > 0) {
      lastActivityBySession.set(sessionId, Date.now());
    }
  };

  // Wrap ctx.agents.create / ctx.agents.resume so we retain AgentHandle.dispose
  // without altering return values or throwing on teardown.
  const agentsService = ctx.agents;
  const origCreate = typeof agentsService?.create === 'function' ? agentsService.create.bind(agentsService) : null;
  const origResume = typeof agentsService?.resume === 'function' ? agentsService.resume.bind(agentsService) : null;

  const trackHandle = (handle) => {
    const id = handle?.agent?.id;
    if (typeof id === 'string' && id.length > 0) {
      if (typeof handle.dispose === 'function') {
        agentDisposers.set(id, handle.dispose);
      }
      touch(id);
    }
    return handle;
  };

  if (origCreate) {
    agentsService.create = async (...args) => trackHandle(await origCreate(...args));
  }
  if (origResume) {
    agentsService.resume = async (...args) => trackHandle(await origResume(...args));
  }

  ctx.on('agent/created', ({ agent }) => {
    touch(agent?.id);
  });

  ctx.on('agent/disposed', ({ agent }) => {
    const id = agent?.id;
    if (typeof id === 'string') {
      agentDisposers.delete(id);
      lastActivityBySession.delete(id);
      disposingIds.delete(id);
    }
  });

  ctx.on('agent/status', (payload) => {
    const sid = resolveSessionId(payload);
    if (sid) touch(sid);
  });

  ctx.on('agent/pre-step', (payload, next) => {
    const sid = resolveSessionId(payload);
    if (sid) touch(sid);
    return next();
  });

  ctx.on('tools/pre-execute', (exec, next) => {
    const sid = resolveSessionId(exec);
    if (sid) touch(sid);
    return next();
  });

  ctx.on('tools/post-execute', (exec, _result, next) => {
    const sid = resolveSessionId(exec);
    if (sid) touch(sid);
    return next();
  });

  ctx.on('session/event', (session) => {
    if (typeof session?.id === 'string') touch(session.id);
  });

  ctx.on('subagent/start', (info) => {
    if (!info || typeof info.runId !== 'string' || !info.runId) return;
    const protectedIds = new Set();
    const parentId = typeof info.parentSessionId === 'string' && info.parentSessionId ? info.parentSessionId : null;
    if (parentId) {
      protectedIds.add(parentId);
      touch(parentId);
      const visited = new Set([parentId]);
      let cursor = parentId;
      while (cursor) {
        const parentAgent = agentsService?.get?.(cursor);
        const nextParent = parentAgent
          ? resolveDirectParentSessionId(parentAgent, state)
          : (state.delegatedChildAgents.get(cursor)?.parentDshSessionId ?? null);
        if (!nextParent || visited.has(nextParent)) break;
        visited.add(nextParent);
        protectedIds.add(nextParent);
        touch(nextParent);
        cursor = nextParent;
      }
      try {
        const parentAgent = agentsService?.get?.(parentId);
        const root = parentAgent ? ctx.get('subagents')?.rootOf?.(parentAgent) : null;
        if (typeof root?.id === 'string' && root.id) {
          protectedIds.add(root.id);
          touch(root.id);
        }
      } catch {
        // ignore if subagent root lookup is unavailable
      }
    }
    if (typeof info.id === 'string' && info.id) {
      touch(info.id);
    }
    activeSubagentRuns.set(info.runId, protectedIds);
  }, { global: true });

  ctx.on('subagent/end', (info) => {
    if (!info) return;
    const protectedIds = typeof info.runId === 'string' ? activeSubagentRuns.get(info.runId) : null;
    if (typeof info.runId === 'string') {
      activeSubagentRuns.delete(info.runId);
    }
    if (protectedIds) {
      for (const id of protectedIds) touch(id);
    }
    if (typeof info.parentSessionId === 'string' && info.parentSessionId) {
      touch(info.parentSessionId);
    }
  }, { global: true });

  const disposeLiveAgent = async (sessionId, reason = 'idle-reap') => {
    if (typeof sessionId !== 'string' || !sessionId || disposingIds.has(sessionId)) return false;
    const disposer = agentDisposers.get(sessionId);
    if (!disposer) return false;
    disposingIds.add(sessionId);
    try {
      await disposer();
      agentDisposers.delete(sessionId);
      lastActivityBySession.delete(sessionId);
      if (reason === 'idle-reap') {
        reapedTotal += 1;
      }
      ctx.logger.info(`[LobsterAI:SessionReaper] disposed live agent sessionId=${sessionId} reason=${reason}`);
      return true;
    } catch (error) {
      ctx.logger.warn(
        `[LobsterAI:SessionReaper] failed to dispose agent sessionId=${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    } finally {
      disposingIds.delete(sessionId);
    }
  };

  const collectSubagentLinks = (liveAgents) => {
    const liveById = new Map();
    for (const agent of liveAgents) {
      if (agent && typeof agent.id === 'string' && agent.id) {
        liveById.set(agent.id, agent);
      }
    }
    const parentsWithLiveChild = new Set();
    const subagentWithLiveParent = new Set();

    // 1. Active subagent runs observed via subagent/start .. subagent/end
    //    (covers both in-process and external subagents through settlement).
    for (const protectedIds of activeSubagentRuns.values()) {
      for (const ancestorId of protectedIds) {
        parentsWithLiveChild.add(ancestorId);
      }
    }

    // 2. Delegated child bindings in shared state.
    for (const [childId, binding] of state.delegatedChildAgents.entries()) {
      if (!liveById.has(childId)) continue;
      const parentId = binding?.parentDshSessionId;
      if (typeof parentId === 'string' && parentId) {
        parentsWithLiveChild.add(parentId);
        if (liveById.has(parentId)) {
          subagentWithLiveParent.add(childId);
        }
      }
    }

    // 3. Live in-process subagents: walk the full ancestor chain via
    //    header.parentSession (origin === 'subagent') and subagents.rootOf().
    const subagentsService = ctx.get('subagents');
    for (const agent of liveAgents) {
      const id = agent.id;
      const directParent = resolveDirectParentSessionId(agent, state);
      const isSubagent = agent.session?.header?.origin === 'subagent' || state.delegatedChildAgents.has(id);
      if (!isSubagent && !directParent) continue;

      const visited = new Set([id]);
      let cursor = directParent;
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        parentsWithLiveChild.add(cursor);
        if (liveById.has(cursor)) {
          subagentWithLiveParent.add(id);
        }
        const ancestorAgent = liveById.get(cursor);
        cursor = ancestorAgent
          ? resolveDirectParentSessionId(ancestorAgent, state)
          : (state.delegatedChildAgents.get(cursor)?.parentDshSessionId ?? null);
      }
      if (subagentsService && typeof subagentsService.rootOf === 'function') {
        try {
          const root = subagentsService.rootOf(agent);
          if (root && typeof root.id === 'string' && root.id && root.id !== id) {
            parentsWithLiveChild.add(root.id);
            if (liveById.has(root.id)) {
              subagentWithLiveParent.add(id);
            }
          }
        } catch {
          // ignore if agent is not registered in a subagent tree
        }
      }
    }

    return { parentsWithLiveChild, subagentWithLiveParent };
  };

  const buildCandidates = () => {
    const liveAgents = typeof agentsService?.list === 'function' ? agentsService.list() : [];
    const { parentsWithLiveChild, subagentWithLiveParent } = collectSubagentLinks(liveAgents);

    return liveAgents.map((agent) => {
      const id = agent.id;
      return {
        sessionId: id,
        status: agent.status ?? 'unknown',
        hasDisposer: agentDisposers.has(id) && !disposingIds.has(id),
        hasPendingInbox: Boolean(agent.inbox?.hasPending),
        hasRunningJobs: hasRunningBackgroundJobs(ctx, id),
        hasPendingInteractions: hasPendingInteractions(ctx, id),
        hasActiveTerminalCommand: hasActiveTerminalCommand(ctx, agent),
        hasArmedGoal: hasArmedGoal(ctx, agent),
        hasLiveSubagentChild: parentsWithLiveChild.has(id),
        hasLiveParentAgent: subagentWithLiveParent.has(id),
        lastActivityAt: lastActivityBySession.get(id) ?? state.bootedAt,
      };
    });
  };

  const reapIdleSessions = async (overrideOptions = {}) => {
    if (sweepInFlight) return sweepInFlight;
    sweepInFlight = (async () => {
      const now = Date.now();
      const candidates = buildCandidates();
      const toReap = selectIdleAgentsToReap(candidates, {
        now,
        idleTtlMs: overrideOptions.idleTtlMs ?? config.idleTtlMs,
        warmIdleTtlMs: overrideOptions.warmIdleTtlMs ?? config.warmIdleTtlMs,
        warmSessions: overrideOptions.warmSessions ?? config.warmSessions,
        maxLiveAgents: overrideOptions.maxLiveAgents ?? config.maxLiveAgents,
        overflowMinIdleMs: overrideOptions.overflowMinIdleMs ?? config.overflowMinIdleMs,
      });
      const reaped = [];
      for (const sessionId of toReap) {
        // Re-verify agent is still idle and has no active work/subagent links right before disposing.
        const live = agentsService?.get?.(sessionId);
        if (!live || live.status !== 'idle' || live.inbox?.hasPending) continue;
        const liveAgentsNow = typeof agentsService?.list === 'function' ? agentsService.list() : [];
        const linksNow = collectSubagentLinks(liveAgentsNow);
        if (
          hasRunningBackgroundJobs(ctx, sessionId)
          || hasPendingInteractions(ctx, sessionId)
          || hasActiveTerminalCommand(ctx, live)
          || hasArmedGoal(ctx, live)
          || linksNow.parentsWithLiveChild.has(sessionId)
          || linksNow.subagentWithLiveParent.has(sessionId)
        ) {
          continue;
        }
        if (await disposeLiveAgent(sessionId, 'idle-reap')) {
          reaped.push(sessionId);
        }
      }
      return {
        checked: candidates.length,
        reaped,
        reapedTotal,
      };
    })().finally(() => {
      sweepInFlight = null;
    });
    return sweepInFlight;
  };

  const getMemoryStats = () => {
    const mem = process.memoryUsage();
    const liveAgents = typeof agentsService?.list === 'function' ? agentsService.list() : [];
    const activeTurns = liveAgents.filter((a) => a.status && a.status !== 'idle').length;
    const sessionsService = ctx.get('sessions');
    const liveSessions = typeof sessionsService?.list === 'function'
      ? sessionsService.list().length
      : liveAgents.length;
    return {
      pid: process.pid,
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      externalBytes: mem.external,
      liveAgents: liveAgents.length,
      liveSessions,
      liveTerminals: countLiveTerminals(ctx),
      activeTurns,
      reapedTotal,
    };
  };

  state.disposeLiveAgent = disposeLiveAgent;
  state.reapIdleSessions = reapIdleSessions;
  state.getMemoryStats = getMemoryStats;
  state.pluginsReady.sessionReaper = true;

  const timer = setInterval(() => {
    void reapIdleSessions().catch((error) => {
      ctx.logger.warn(`[LobsterAI:SessionReaper] sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, config.intervalMs);
  timer.unref?.();

  ctx.effect(() => () => {
    clearInterval(timer);
    if (origCreate && agentsService) agentsService.create = origCreate;
    if (origResume && agentsService) agentsService.resume = origResume;
    agentDisposers.clear();
    lastActivityBySession.clear();
    disposingIds.clear();
    activeSubagentRuns.clear();
    state.disposeLiveAgent = null;
    state.reapIdleSessions = null;
    state.getMemoryStats = null;
    state.pluginsReady.sessionReaper = false;
  }, 'lobster-session-reaper cleanup');
}
