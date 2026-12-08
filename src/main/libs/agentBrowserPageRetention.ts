/**
 * Bounds the in-app browser's background pages. OpenClaw's own tab cleanup is
 * off for the in-app profile because it closed tabs users had signed in to, so
 * the host closes only pages the user never saw, and only after they idle.
 */

export const AGENT_BROWSER_MAX_PAGES = 12;
export const AGENT_BROWSER_RECLAIM_MIN_IDLE_MS = 30 * 60_000;
export const AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS = 30 * 60_000;
export const AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS = 5 * 60_000;
const MIN_HIBERNATE_IDLE_MS = 1_000;
const MIN_HIBERNATE_INTERVAL_MS = 500;

export type AgentBrowserPageUsage = {
  pageId: number;
  lastUsedAt: number;
  /** Shown in the visible panel or signed in with a saved credential. */
  retained: boolean;
  /** True when the tab's WebContentsView is already closed/hibernated. */
  hibernated?: boolean;
  /** True while navigation is actively loading. */
  loading?: boolean;
};

export function resolveAgentBrowserHibernateTiming(env: NodeJS.ProcessEnv = process.env): {
  minIdleMs: number;
  sweepIntervalMs: number;
} {
  const parse = (raw: string | undefined, fallback: number, min: number): number => {
    const trimmed = raw?.trim();
    if (!trimmed) return fallback;
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= min ? Math.round(n) : fallback;
  };
  return {
    minIdleMs: parse(env.LOBSTERAI_BROWSER_HIBERNATE_IDLE_MS, AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS, MIN_HIBERNATE_IDLE_MS),
    sweepIntervalMs: parse(env.LOBSTERAI_BROWSER_HIBERNATE_INTERVAL_MS, AGENT_BROWSER_HIBERNATE_SWEEP_INTERVAL_MS, MIN_HIBERNATE_INTERVAL_MS),
  };
}

/**
 * Returns detached, idle live pages (including `retained` pages) whose
 * WebContentsView can be safely closed while keeping their tab metadata
 * intact for transparent reload on next user or agent access.
 */
export function selectAgentBrowserPagesToHibernate(
  pages: readonly AgentBrowserPageUsage[],
  options: {
    now: number;
    protectedPageIds: ReadonlySet<number>;
    minIdleMs?: number;
  },
): number[] {
  const minIdleMs = options.minIdleMs ?? AGENT_BROWSER_HIBERNATE_MIN_IDLE_MS;
  return pages
    .filter(page => (
      !page.hibernated
      && !page.loading
      && !options.protectedPageIds.has(page.pageId)
      && options.now - page.lastUsedAt >= minIdleMs
    ))
    .sort((left, right) => left.lastUsedAt - right.lastUsedAt)
    .map(page => page.pageId);
}

/** Returns the least recently used reclaimable pages above the page limit. */
export function selectAgentBrowserPagesToReclaim(
  pages: readonly AgentBrowserPageUsage[],
  options: {
    now: number;
    keepPageIds: ReadonlySet<number>;
    maxPages?: number;
    minIdleMs?: number;
  },
): number[] {
  const maxPages = options.maxPages ?? AGENT_BROWSER_MAX_PAGES;
  const minIdleMs = options.minIdleMs ?? AGENT_BROWSER_RECLAIM_MIN_IDLE_MS;
  const excess = pages.length - maxPages;
  if (excess <= 0) return [];
  return pages
    .filter(page => (
      !page.retained
      && !options.keepPageIds.has(page.pageId)
      && options.now - page.lastUsedAt >= minIdleMs
    ))
    .sort((left, right) => left.lastUsedAt - right.lastUsedAt)
    .slice(0, excess)
    .map(page => page.pageId);
}
