/**
 * Pure idle-agent eviction policy helpers for `lobster-session-reaper`.
 * Zero DSH peer imports so Vitest can unit-test every safety guard directly.
 */

export const DEFAULT_IDLE_TTL_MS = 30 * 60_000;
export const DEFAULT_WARM_IDLE_TTL_MS = 60 * 60_000;
export const DEFAULT_WARM_SESSIONS = 2;
export const DEFAULT_MAX_LIVE_AGENTS = 8;
export const DEFAULT_OVERFLOW_MIN_IDLE_MS = 5 * 60_000;
export const DEFAULT_REAP_INTERVAL_MS = 5 * 60_000;
const MIN_REAP_INTERVAL_MS = 500;
const MIN_IDLE_TTL_MS = 1_000;

function parsePositiveInt(raw, fallback, minValue) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < minValue) return fallback;
  return Math.round(parsed);
}

/**
 * Resolve reaper timing/capacity configuration from environment overrides.
 * Defaults are calibrated against production multi-turn gap telemetry
 * (91.3% of continue turns happen within 30m, 94.5% within 60m).
 */
export function resolveSessionReaperConfig(env = process.env) {
  const idleTtlMs = parsePositiveInt(env.LOBSTERAI_DSH_IDLE_TTL_MS, DEFAULT_IDLE_TTL_MS, MIN_IDLE_TTL_MS);
  const warmIdleTtlMs = Math.max(
    idleTtlMs,
    parsePositiveInt(env.LOBSTERAI_DSH_WARM_IDLE_TTL_MS, DEFAULT_WARM_IDLE_TTL_MS, MIN_IDLE_TTL_MS),
  );
  const warmSessions = parsePositiveInt(env.LOBSTERAI_DSH_WARM_SESSIONS, DEFAULT_WARM_SESSIONS, 0);
  const maxLiveAgents = Math.max(
    warmSessions,
    parsePositiveInt(env.LOBSTERAI_DSH_MAX_LIVE_AGENTS, DEFAULT_MAX_LIVE_AGENTS, 1),
  );
  const overflowMinIdleMs = Math.min(
    idleTtlMs,
    parsePositiveInt(env.LOBSTERAI_DSH_OVERFLOW_MIN_IDLE_MS, DEFAULT_OVERFLOW_MIN_IDLE_MS, MIN_IDLE_TTL_MS),
  );
  const intervalMs = parsePositiveInt(env.LOBSTERAI_DSH_REAP_INTERVAL_MS, DEFAULT_REAP_INTERVAL_MS, MIN_REAP_INTERVAL_MS);

  return {
    idleTtlMs,
    warmIdleTtlMs,
    warmSessions,
    maxLiveAgents,
    overflowMinIdleMs,
    intervalMs,
  };
}

/**
 * Determine whether a single live agent candidate is strictly safe to dispose.
 * Never evicts active turns, pending permission/question interactions, queued
 * inbox messages, active background jobs, active foreground PTY sends, or
 * parent/child subagent relationships while either side is still live.
 */
export function isAgentSafeToReap(candidate) {
  if (!candidate || typeof candidate.sessionId !== 'string' || !candidate.sessionId) return false;
  if (!candidate.hasDisposer) return false;
  if (candidate.status !== 'idle') return false;
  if (candidate.hasPendingInbox) return false;
  if (candidate.hasRunningJobs) return false;
  if (candidate.hasPendingInteractions) return false;
  if (candidate.hasActiveTerminalCommand) return false;
  if (candidate.hasArmedGoal) return false;
  if (candidate.hasLiveSubagentChild) return false;
  if (candidate.hasLiveParentAgent) return false;
  return true;
}

/**
 * Select idle live agents eligible for eviction, oldest-idle first.
 *
 * Policy:
 * 1. Top `warmSessions` most recently active sessions stay warm until
 *    `warmIdleTtlMs` (default 60m).
 * 2. Other sessions are evicted once idle >= `idleTtlMs` (default 30m).
 * 3. If total live agents exceed `maxLiveAgents` (default 8), excess oldest
 *    safe-to-reap sessions idle >= `overflowMinIdleMs` (default 5m) are also
 *    evicted.
 */
export function selectIdleAgentsToReap(candidates, options) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  const now = options.now;
  const idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
  const warmIdleTtlMs = options.warmIdleTtlMs ?? DEFAULT_WARM_IDLE_TTL_MS;
  const warmSessions = options.warmSessions ?? DEFAULT_WARM_SESSIONS;
  const maxLiveAgents = options.maxLiveAgents ?? DEFAULT_MAX_LIVE_AGENTS;
  const overflowMinIdleMs = options.overflowMinIdleMs ?? DEFAULT_OVERFLOW_MIN_IDLE_MS;

  // Identify the `warmSessions` most recently active sessions across all live agents.
  const byMostRecent = [...candidates].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  const warmIds = new Set(byMostRecent.slice(0, warmSessions).map((c) => c.sessionId));

  const safeOldestFirst = candidates
    .filter(isAgentSafeToReap)
    .sort((a, b) => a.lastActivityAt - b.lastActivityAt);

  const selected = new Set();
  for (const candidate of safeOldestFirst) {
    const idleMs = Math.max(0, now - candidate.lastActivityAt);
    const threshold = warmIds.has(candidate.sessionId) ? warmIdleTtlMs : idleTtlMs;
    if (idleMs >= threshold) {
      selected.add(candidate.sessionId);
    }
  }

  let remainingLive = candidates.length - selected.size;
  if (remainingLive > maxLiveAgents) {
    for (const candidate of safeOldestFirst) {
      if (remainingLive <= maxLiveAgents) break;
      if (selected.has(candidate.sessionId)) continue;
      if (warmIds.has(candidate.sessionId)) continue;
      const idleMs = Math.max(0, now - candidate.lastActivityAt);
      if (idleMs >= overflowMinIdleMs) {
        selected.add(candidate.sessionId);
        remainingLive -= 1;
      }
    }
  }

  return safeOldestFirst
    .filter((c) => selected.has(c.sessionId))
    .map((c) => c.sessionId);
}
