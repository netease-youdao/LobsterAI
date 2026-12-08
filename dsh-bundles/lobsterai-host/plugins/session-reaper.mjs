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

export function apply(ctx) {
  const state = getHostState(ctx);
  const config = resolveSessionReaperConfig(process.env);
  /** @type {Map<string, () => Promise<void>>} */
  const agentDisposers = new Map();
  /** @type {Map<string, number>} */
  const lastActivityBySession = new Map();
  /** @type {Set<string>} */
  const disposingIds = new Set();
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

  const buildCandidates = () => {
    const liveAgents = typeof agentsService?.list === 'function' ? agentsService.list() : [];
    const liveIds = new Set(liveAgents.map((a) => a.id));

    // Identify parents that have a live subagent child currently loaded.
    const parentsWithLiveChild = new Set();
    for (const [childId, binding] of state.delegatedChildAgents.entries()) {
      if (liveIds.has(childId) && binding?.parentDshSessionId) {
        parentsWithLiveChild.add(binding.parentDshSessionId);
      }
    }
    for (const agent of liveAgents) {
      const parentId = agent.session?.header?.parentSessionId;
      if (typeof parentId === 'string' && parentId) {
        parentsWithLiveChild.add(parentId);
      }
    }

    return liveAgents.map((agent) => {
      const id = agent.id;
      const delegated = state.delegatedChildAgents.get(id);
      const parentId = delegated?.parentDshSessionId ?? agent.session?.header?.parentSessionId;
      const isSubagent = agent.session?.header?.origin === 'subagent' || Boolean(delegated);
      return {
        sessionId: id,
        status: agent.status ?? 'unknown',
        hasDisposer: agentDisposers.has(id) && !disposingIds.has(id),
        hasPendingInbox: Boolean(agent.inbox?.hasPending),
        hasRunningJobs: hasRunningBackgroundJobs(ctx, id),
        hasPendingInteractions: hasPendingInteractions(ctx, id),
        hasActiveTerminalCommand: hasActiveTerminalCommand(ctx, agent),
        hasLiveSubagentChild: parentsWithLiveChild.has(id),
        hasLiveParentAgent: Boolean(isSubagent && typeof parentId === 'string' && liveIds.has(parentId)),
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
        // Re-verify agent is still idle right before disposing.
        const live = agentsService?.get?.(sessionId);
        if (!live || live.status !== 'idle' || live.inbox?.hasPending) continue;
        if (hasRunningBackgroundJobs(ctx, sessionId) || hasPendingInteractions(ctx, sessionId) || hasActiveTerminalCommand(ctx, live)) {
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
    state.disposeLiveAgent = null;
    state.reapIdleSessions = null;
    state.getMemoryStats = null;
    state.pluginsReady.sessionReaper = false;
  }, 'lobster-session-reaper cleanup');
}
