import { describe, expect, test } from 'vitest';

import {
  AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS,
  AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS,
  AGENT_BROWSER_MAX_PAGES,
  AGENT_BROWSER_RECLAIM_MIN_IDLE_MS,
  type AgentBrowserPageUsage,
  resolveAgentBrowserHibernateTiming,
  selectAgentBrowserPagesToHibernate,
  selectAgentBrowserPagesToReclaim,
} from './agentBrowserPageRetention';

const NOW = 10 * AGENT_BROWSER_RECLAIM_MIN_IDLE_MS;
const IDLE = NOW - AGENT_BROWSER_RECLAIM_MIN_IDLE_MS;

const page = (pageId: number, overrides: Partial<AgentBrowserPageUsage> = {}): AgentBrowserPageUsage => ({
  pageId,
  lastUsedAt: IDLE,
  retained: false,
  ...overrides,
});

describe('selectAgentBrowserPagesToReclaim', () => {
  test('keeps every page while the page count is within the limit', () => {
    const pages = Array.from({ length: AGENT_BROWSER_MAX_PAGES }, (_, index) => page(index + 1));

    expect(selectAgentBrowserPagesToReclaim(pages, { now: NOW, keepPageIds: new Set() })).toEqual([]);
  });

  test('closes the least recently used idle pages above the limit', () => {
    const pages = [
      page(1, { lastUsedAt: IDLE - 2 }),
      page(2, { lastUsedAt: IDLE - 3 }),
      page(3, { lastUsedAt: IDLE - 1 }),
      page(4),
    ];

    expect(selectAgentBrowserPagesToReclaim(pages, {
      now: NOW,
      keepPageIds: new Set(),
      maxPages: 2,
    })).toEqual([2, 1]);
  });

  test('never closes retained, kept or recently used pages, even above the limit', () => {
    const pages = [
      page(1, { retained: true, lastUsedAt: 0 }),
      page(2, { lastUsedAt: 0 }),
      page(3, { lastUsedAt: IDLE + 1 }),
      page(4),
    ];

    expect(selectAgentBrowserPagesToReclaim(pages, {
      now: NOW,
      keepPageIds: new Set([2]),
      maxPages: 1,
    })).toEqual([4]);
  });
});

describe('selectAgentBrowserPagesToHibernate', () => {
  test('hibernates idle detached pages including retained pages, ordered oldest first', () => {
    const pages = [
      page(1, { retained: true, lastUsedAt: IDLE - 10 }),
      page(2, { retained: false, lastUsedAt: IDLE - 30 }),
      page(3, { retained: true, lastUsedAt: NOW - 1_000 }),
    ];

    expect(selectAgentBrowserPagesToHibernate(pages, {
      now: NOW,
      protectedPageIds: new Set(),
      minIdleMs: AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS,
    })).toEqual([2, 1]);
  });

  test('skips protected, loading, or already hibernated pages', () => {
    const pages = [
      page(1, { lastUsedAt: 0 }),
      page(2, { lastUsedAt: 0, loading: true }),
      page(3, { lastUsedAt: 0, hibernated: true }),
      page(4, { lastUsedAt: 0 }),
    ];

    expect(selectAgentBrowserPagesToHibernate(pages, {
      now: NOW,
      protectedPageIds: new Set([1]),
      minIdleMs: AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS,
    })).toEqual([4]);
  });

  test('resolves hibernate timing overrides and rejects invalid env values', () => {
    expect(resolveAgentBrowserHibernateTiming({})).toEqual({
      minIdleMs: AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS,
      sweepIntervalMs: AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS,
    });
    expect(resolveAgentBrowserHibernateTiming({
      LOBSTERAI_BROWSER_HIBERNATE_IDLE_MS: '5000',
      LOBSTERAI_BROWSER_HIBERNATE_INTERVAL_MS: '1000',
    })).toEqual({
      minIdleMs: 5_000,
      sweepIntervalMs: 1_000,
    });
    expect(resolveAgentBrowserHibernateTiming({
      LOBSTERAI_BROWSER_HIBERNATE_IDLE_MS: '10',
      LOBSTERAI_BROWSER_HIBERNATE_INTERVAL_MS: 'abc',
    })).toEqual({
      minIdleMs: AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS,
      sweepIntervalMs: AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS,
    });
  });
});
