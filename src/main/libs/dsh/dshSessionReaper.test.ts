import { afterEach, describe, expect, test, vi } from 'vitest';

// Pure ESM helper modules from dsh-bundles/lobsterai-host (zero DSH peer deps).
// @ts-expect-error ESM helper module without .d.ts
import { createFallbackImageRequestPricing, estimateFallbackImageVisualTokens } from '../../../../dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs';
// @ts-expect-error ESM plugin module without .d.ts
import { apply as applySessionReaper } from '../../../../dsh-bundles/lobsterai-host/plugins/session-reaper.mjs';
// @ts-expect-error ESM helper module without .d.ts
import { DEFAULT_IDLE_TTL_MS, DEFAULT_MAX_LIVE_AGENTS, DEFAULT_OVERFLOW_MIN_IDLE_MS, DEFAULT_REAP_INTERVAL_MS, DEFAULT_WARM_IDLE_TTL_MS, DEFAULT_WARM_SESSIONS, isAgentSafeToReap, resolveSessionReaperConfig, selectIdleAgentsToReap } from '../../../../dsh-bundles/lobsterai-host/plugins/session-reaper-helpers.mjs';
// @ts-expect-error ESM state module without .d.ts
import { getHostState } from '../../../../dsh-bundles/lobsterai-host/plugins/shared-state.mjs';

interface Candidate {
  sessionId: string;
  hasDisposer: boolean;
  status: string;
  lastActivityAt: number;
  hasPendingInbox: boolean;
  hasRunningJobs: boolean;
  hasPendingInteractions: boolean;
  hasActiveTerminalCommand: boolean;
  hasArmedGoal?: boolean;
  hasLiveSubagentChild: boolean;
  hasLiveParentAgent: boolean;
}

const makeCandidate = (sessionId: string, overrides: Partial<Candidate> = {}): Candidate => ({
  sessionId,
  hasDisposer: true,
  status: 'idle',
  lastActivityAt: 0,
  hasPendingInbox: false,
  hasRunningJobs: false,
  hasPendingInteractions: false,
  hasActiveTerminalCommand: false,
  hasLiveSubagentChild: false,
  hasLiveParentAgent: false,
  ...overrides,
});

describe('session-reaper-helpers', () => {
  test('resolveSessionReaperConfig returns safe defaults and honors valid env overrides', () => {
    expect(resolveSessionReaperConfig({})).toEqual({
      idleTtlMs: DEFAULT_IDLE_TTL_MS,
      warmIdleTtlMs: DEFAULT_WARM_IDLE_TTL_MS,
      warmSessions: DEFAULT_WARM_SESSIONS,
      maxLiveAgents: DEFAULT_MAX_LIVE_AGENTS,
      overflowMinIdleMs: DEFAULT_OVERFLOW_MIN_IDLE_MS,
      intervalMs: DEFAULT_REAP_INTERVAL_MS,
    });

    expect(resolveSessionReaperConfig({
      LOBSTERAI_DSH_IDLE_TTL_MS: '5000',
      LOBSTERAI_DSH_WARM_IDLE_TTL_MS: '10000',
      LOBSTERAI_DSH_WARM_SESSIONS: '1',
      LOBSTERAI_DSH_MAX_LIVE_AGENTS: '4',
      LOBSTERAI_DSH_OVERFLOW_MIN_IDLE_MS: '2000',
      LOBSTERAI_DSH_REAP_INTERVAL_MS: '1000',
    })).toEqual({
      idleTtlMs: 5_000,
      warmIdleTtlMs: 10_000,
      warmSessions: 1,
      maxLiveAgents: 4,
      overflowMinIdleMs: 2_000,
      intervalMs: 1_000,
    });
  });

  test('isAgentSafeToReap refuses active turns, pending interactions, running jobs, active terminals, and subagent links', () => {
    expect(isAgentSafeToReap(makeCandidate('s1'))).toBe(true);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasDisposer: false }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { status: 'running' }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { status: 'waiting' }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasPendingInbox: true }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasRunningJobs: true }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasPendingInteractions: true }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasActiveTerminalCommand: true }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasArmedGoal: true }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasLiveSubagentChild: true }))).toBe(false);
    expect(isAgentSafeToReap(makeCandidate('s1', { hasLiveParentAgent: true }))).toBe(false);
  });

  test('selectIdleAgentsToReap keeps top warm sessions until warmIdleTtlMs and evicts older idle sessions at idleTtlMs', () => {
    const now = 100 * 60_000;
    const candidates = [
      makeCandidate('oldest', { lastActivityAt: now - 35 * 60_000 }),
      makeCandidate('warm-2', { lastActivityAt: now - 40 * 60_000 }),
      makeCandidate('warm-1', { lastActivityAt: now - 10 * 60_000 }),
      makeCandidate('warm-0', { lastActivityAt: now - 5 * 60_000 }),
    ];

    // warm-0 and warm-1 are the 2 most recently active (under 60m); warm-2 and oldest are beyond 30m.
    expect(selectIdleAgentsToReap(candidates, {
      now,
      idleTtlMs: 30 * 60_000,
      warmIdleTtlMs: 60 * 60_000,
      warmSessions: 2,
      maxLiveAgents: 8,
    })).toEqual(['warm-2', 'oldest']);
  });

  test('selectIdleAgentsToReap enforces maxLiveAgents overflow while preserving warm sessions and active agents', () => {
    const now = 100 * 60_000;
    const candidates = [
      makeCandidate('active-old', { status: 'running', lastActivityAt: now - 50 * 60_000 }),
      makeCandidate('idle-1', { lastActivityAt: now - 12 * 60_000 }),
      makeCandidate('idle-2', { lastActivityAt: now - 10 * 60_000 }),
      makeCandidate('idle-3', { lastActivityAt: now - 8 * 60_000 }),
      makeCandidate('warm-latest', { lastActivityAt: now - 6 * 60_000 }),
    ];

    expect(selectIdleAgentsToReap(candidates, {
      now,
      idleTtlMs: 30 * 60_000,
      warmIdleTtlMs: 60 * 60_000,
      warmSessions: 1,
      maxLiveAgents: 3,
      overflowMinIdleMs: 5 * 60_000,
    })).toEqual(['idle-1', 'idle-2']);
  });
});

interface FakeReaperAgent {
  id: string;
  status: string;
  inbox?: { hasPending: boolean };
  session?: { id: string; header?: { origin?: string; parentSession?: string } };
}

function createFakeReaperHarness() {
  const agentsMap = new Map<string, FakeReaperAgent>();
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const cleanups: Array<() => void> = [];
  const goalsMap = new Map<string, { phase: string; activation: string }>();
  const rootMap = new Map<string, FakeReaperAgent>();

  const startAgent = async (agent: FakeReaperAgent) => {
    agentsMap.set(agent.id, agent);
    const dispose = vi.fn(async () => {
      agentsMap.delete(agent.id);
      for (const cb of listeners.get('agent/disposed') ?? []) cb({ agent });
    });
    return { agent, dispose };
  };
  const agentsService = {
    list: () => [...agentsMap.values()],
    get: (id: string) => agentsMap.get(id),
    create: startAgent,
    createFromData: startAgent,
    resume: startAgent,
  };

  const services: Record<string, unknown> = {
    agents: agentsService,
    goals: { get: (agent: FakeReaperAgent) => goalsMap.get(agent.id) },
    subagents: { rootOf: (agent: FakeReaperAgent) => rootMap.get(agent.id) ?? agent },
  };

  const ctx = {
    agents: agentsService,
    logger: { info: vi.fn(), warn: vi.fn() },
    get: (key: string) => services[key],
    on: (event: string, cb: (...args: unknown[]) => unknown) => {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
      return () => {
        const idx = list.indexOf(cb);
        if (idx >= 0) list.splice(idx, 1);
      };
    },
    effect: (factory: () => (() => void) | void) => {
      const cleanup = factory();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
  };

  applySessionReaper(ctx);
  const state = getHostState(ctx);
  const emit = (event: string, ...args: unknown[]) => {
    for (const cb of listeners.get(event) ?? []) cb(...args);
  };
  return {
    agentsService,
    startAgent,
    services,
    agentsMap,
    goalsMap,
    rootMap,
    state,
    emit,
    dispose: () => { for (const fn of cleanups) fn(); },
  };
}

describe('session-reaper plugin', () => {
  const harnesses: Array<ReturnType<typeof createFakeReaperHarness>> = [];

  afterEach(() => {
    vi.useRealTimers();
    while (harnesses.length > 0) harnesses.pop()?.dispose();
  });

  test('reaps idle forks created from data once and preserves running imports and other wrappers', async () => {
    vi.useFakeTimers();
    const h = createFakeReaperHarness();
    harnesses.push(h);
    const fork = await h.agentsService.createFromData({ id: 'fork', status: 'idle' });
    const active = await h.agentsService.createFromData({ id: 'import', status: 'running' });
    vi.setSystemTime(Date.now() + DEFAULT_WARM_IDLE_TTL_MS + 1);
    await h.state.reapIdleSessions({ maxLiveAgents: 0, warmSessions: 0 });
    await h.state.reapIdleSessions({ maxLiveAgents: 0, warmSessions: 0 });
    expect(fork.dispose).toHaveBeenCalledOnce();
    expect(active.dispose).not.toHaveBeenCalled();
    const laterWrapper = vi.fn(h.agentsService.resume);
    h.agentsService.resume = laterWrapper;
    h.dispose();
    harnesses.pop();
    expect(h.agentsService.createFromData).toBe(h.startAgent);
    expect(h.agentsService.resume).toBe(laterWrapper);
  });

  test('keeps retained user PTYs alive and reaps the idle owner after the last tab closes', async () => {
    vi.useFakeTimers();
    const h = createFakeReaperHarness();
    harnesses.push(h);
    const handle = await h.agentsService.create({ id: 'session-terminal', status: 'idle' });
    const list = vi.fn().mockReturnValue([{ origin: 'user' }]);
    h.services.terminalController = { list };
    vi.setSystemTime(Date.now() + DEFAULT_WARM_IDLE_TTL_MS + 1);
    await h.state.reapIdleSessions({ maxLiveAgents: 0, warmSessions: 0 });
    expect(list).toHaveBeenCalledWith('session-terminal');
    expect(handle.dispose).not.toHaveBeenCalled();
    list.mockReturnValue([]);
    await h.state.reapIdleSessions({ maxLiveAgents: 0, warmSessions: 0 });
    expect(handle.dispose).toHaveBeenCalledOnce();
  });

  test('protects an idle parent with live native header.parentSession subagents even during maxLiveAgents overflow', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T15:20:00Z'));
    const h = createFakeReaperHarness();
    harnesses.push(h);

    const parent = await h.agentsService.create({
      id: 'session-parent',
      status: 'idle',
      session: { id: 'session-parent', header: {} },
    });
    const child = await h.agentsService.create({
      id: 'session-child',
      status: 'running',
      session: { id: 'session-child', header: { origin: 'subagent', parentSession: 'session-parent' } },
    });

    // Later unrelated sessions push the parent out of warmSessions and exceed maxLiveAgents.
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const other = await h.agentsService.create({
      id: 'session-other',
      status: 'idle',
      session: { id: 'session-other', header: {} },
    });
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const warm = await h.agentsService.create({
      id: 'session-warm',
      status: 'idle',
      session: { id: 'session-warm', header: {} },
    });

    const result = await h.state.reapIdleSessions({
      warmSessions: 1,
      maxLiveAgents: 2,
      overflowMinIdleMs: 5 * 60_000,
    });

    expect(result.reaped).toEqual(['session-other']);
    expect(parent.dispose).not.toHaveBeenCalled();
    expect(child.dispose).not.toHaveBeenCalled();
    expect(other.dispose).toHaveBeenCalledTimes(1);
    expect(warm.dispose).not.toHaveBeenCalled();
  });

  test('walks nested depth-2 subagent ancestors and does not block reaping on ordinary forked user sessions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T15:20:00Z'));
    const h = createFakeReaperHarness();
    harnesses.push(h);

    const root = await h.agentsService.create({
      id: 'root',
      status: 'idle',
      session: { id: 'root', header: {} },
    });
    const mid = await h.agentsService.create({
      id: 'mid',
      status: 'idle',
      session: { id: 'mid', header: { origin: 'subagent', parentSession: 'root' } },
    });
    await h.agentsService.create({
      id: 'leaf',
      status: 'running',
      session: { id: 'leaf', header: { origin: 'subagent', parentSession: 'mid' } },
    });

    // Ordinary user fork carries header.parentSession without origin === 'subagent'.
    const forkSource = await h.agentsService.create({
      id: 'fork-source',
      status: 'idle',
      session: { id: 'fork-source', header: {} },
    });
    const forkChild = await h.agentsService.create({
      id: 'fork-child',
      status: 'idle',
      session: { id: 'fork-child', header: { parentSession: 'fork-source' } },
    });

    vi.setSystemTime(Date.now() + 40 * 60_000);
    const result = await h.state.reapIdleSessions({
      warmSessions: 0,
      idleTtlMs: 30 * 60_000,
    });

    expect(result.reaped).toEqual(['fork-source', 'fork-child']);
    expect(root.dispose).not.toHaveBeenCalled();
    expect(mid.dispose).not.toHaveBeenCalled();
    expect(forkSource.dispose).toHaveBeenCalledTimes(1);
    expect(forkChild.dispose).toHaveBeenCalledTimes(1);
  });

  test('protects parent during external subagent/start..subagent/end lifecycle and armed goals', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T15:20:00Z'));
    const h = createFakeReaperHarness();
    harnesses.push(h);

    const parent = await h.agentsService.create({
      id: 'ext-parent',
      status: 'idle',
      session: { id: 'ext-parent', header: {} },
    });
    const goalSession = await h.agentsService.create({
      id: 'goal-session',
      status: 'idle',
      session: { id: 'goal-session', header: {} },
    });
    h.goalsMap.set('goal-session', { phase: 'active', activation: 'armed' });

    h.emit('subagent/start', { runId: 'run-ext-1', id: 'ext-child', parentSessionId: 'ext-parent' });
    vi.setSystemTime(Date.now() + 40 * 60_000);

    const whileActive = await h.state.reapIdleSessions({ warmSessions: 0, idleTtlMs: 30 * 60_000 });
    expect(whileActive.reaped).toEqual([]);
    expect(parent.dispose).not.toHaveBeenCalled();
    expect(goalSession.dispose).not.toHaveBeenCalled();

    // Once external subagent ends (which touches parent) and TTL elapses, parent can be reaped.
    h.emit('subagent/end', { runId: 'run-ext-1', id: 'ext-child', parentSessionId: 'ext-parent' });
    const rightAfterEnd = await h.state.reapIdleSessions({ warmSessions: 0, idleTtlMs: 30 * 60_000 });
    expect(rightAfterEnd.reaped).toEqual([]);

    vi.setSystemTime(Date.now() + 31 * 60_000);
    const afterTtl = await h.state.reapIdleSessions({ warmSessions: 0, idleTtlMs: 30 * 60_000 });
    expect(afterTtl.reaped).toEqual(['ext-parent']);
    expect(parent.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('model-bridge fallback image pricing', () => {
  test('estimates visual tokens from dimensions with safe bounds and fallback defaults', () => {
    expect(estimateFallbackImageVisualTokens(1024, 1024)).toBeGreaterThanOrEqual(765);
    expect(estimateFallbackImageVisualTokens(100, 100)).toBe(256);
    expect(estimateFallbackImageVisualTokens(10_000, 10_000)).toBeLessThanOrEqual(4096);
    expect(estimateFallbackImageVisualTokens(undefined, undefined)).toBeGreaterThanOrEqual(765);
  });

  test('createFallbackImageRequestPricing prices inline and offloaded images for dsh-spill-policy', () => {
    const pricing = createFallbackImageRequestPricing({
      formatOffloadedText: (ref: { path?: string } | undefined) => `[Offloaded: ${ref?.path ?? 'unknown'}]`,
    });
    const results = pricing.priceImages([
      { offloaded: false, attachment: { width: 1280, height: 800 } },
      { offloaded: true, attachment: { path: '/tmp/shot.png', width: 1280, height: 800 } },
    ]);
    expect(results).toHaveLength(2);
    expect(results[0].visualTokens).toBeGreaterThan(256);
    expect(results[0].text).toBe('');
    expect(results[1]).toEqual({
      visualTokens: 0,
      text: '[Offloaded: /tmp/shot.png]',
    });
  });
});
