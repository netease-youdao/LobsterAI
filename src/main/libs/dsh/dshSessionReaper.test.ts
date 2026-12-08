import { describe, expect, test } from 'vitest';

// Pure ESM helper modules from dsh-bundles/lobsterai-host (zero DSH peer deps).
// @ts-expect-error ESM helper module without .d.ts
import { createFallbackImageRequestPricing, estimateFallbackImageVisualTokens } from '../../../../dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs';
// @ts-expect-error ESM helper module without .d.ts
import { DEFAULT_IDLE_TTL_MS, DEFAULT_MAX_LIVE_AGENTS, DEFAULT_OVERFLOW_MIN_IDLE_MS, DEFAULT_REAP_INTERVAL_MS, DEFAULT_WARM_IDLE_TTL_MS, DEFAULT_WARM_SESSIONS, isAgentSafeToReap, resolveSessionReaperConfig, selectIdleAgentsToReap } from '../../../../dsh-bundles/lobsterai-host/plugins/session-reaper-helpers.mjs';

interface Candidate {
  sessionId: string;
  hasDisposer: boolean;
  status: string;
  lastActivityAt: number;
  hasPendingInbox: boolean;
  hasRunningJobs: boolean;
  hasPendingInteractions: boolean;
  hasActiveTerminalCommand: boolean;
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
