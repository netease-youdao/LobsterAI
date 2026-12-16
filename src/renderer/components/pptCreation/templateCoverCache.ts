import type { TemplateScope } from '../../../shared/pptCreation/library';
import type { SlideView } from '../../services/office/slides/slidesModel';

export const TemplateCoverStatus = {
  Ready: 'ready',
  Empty: 'empty',
} as const;
export type TemplateCoverStatus = typeof TemplateCoverStatus[keyof typeof TemplateCoverStatus];

export type TemplateCoverEntry =
  | { status: typeof TemplateCoverStatus.Ready; view: SlideView; images: Map<string, Blob>; bytes: number }
  | { status: typeof TemplateCoverStatus.Empty; bytes: 0 };

export const TEMPLATE_COVER_MAX_ENTRIES = 24;
export const TEMPLATE_COVER_MAX_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_ENTRY_BYTES = TEMPLATE_COVER_MAX_BYTES / 2;

interface QueuedTask<T> {
  sessionKey: string;
  key: string;
  run: () => Promise<T>;
  subscribers: number;
  started: boolean;
  settled: boolean;
  resolve: (value: T | null) => void;
  promise: Promise<T | null>;
}

let activeSessionKey = '';
let cachedBytes = 0;
let running = false;
const cache = new Map<string, TemplateCoverEntry>();
const pendingByKey = new Map<string, QueuedTask<unknown>>();
const queue: QueuedTask<unknown>[] = [];
const listeners = new Map<string, Set<() => void>>();

function notifyListeners(key: string): void {
  const bucket = listeners.get(key);
  if (!bucket) return;
  for (const listener of [...bucket]) listener();
}

export function buildTemplateCoverSessionKey(
  owner: string | null | undefined,
  generation: number,
  enterpriseId?: number,
): string {
  if (!owner) return '';
  return `${owner}\0${generation}\0${enterpriseId ?? ''}`;
}

export function buildTemplateCoverKey(
  sessionKey: string,
  scope: TemplateScope,
  id: string,
  digest: string,
): string {
  return `${sessionKey}\0${scope}\0${id}\0${digest}`;
}

function clearQueue(): void {
  const keys = [...pendingByKey.keys()];
  for (const task of pendingByKey.values()) {
    if (!task.settled) {
      task.settled = true;
      task.resolve(null);
    }
  }
  pendingByKey.clear();
  queue.length = 0;
  for (const key of keys) notifyListeners(key);
}

/** True while a cover read/decode for the given key is queued or actively running. */
export function hasPendingTemplateCover(sessionKey: string, key: string): boolean {
  if (!sessionKey || sessionKey !== activeSessionKey) return false;
  const task = pendingByKey.get(key);
  return Boolean(task && !task.settled && task.sessionKey === sessionKey);
}

/** Drop cached covers and pending reads whenever the active account or enterprise changes. */
export function syncTemplateCoverSession(sessionKey: string): void {
  if (sessionKey === activeSessionKey) return;
  activeSessionKey = sessionKey;
  cache.clear();
  cachedBytes = 0;
  clearQueue();
}

export function getCachedTemplateCover(sessionKey: string, key: string): TemplateCoverEntry | undefined {
  syncTemplateCoverSession(sessionKey);
  if (!sessionKey) return undefined;
  const entry = cache.get(key);
  if (!entry) return undefined;
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

export function setCachedTemplateCover(
  sessionKey: string,
  key: string,
  entry: TemplateCoverEntry,
  limits = { maxEntries: TEMPLATE_COVER_MAX_ENTRIES, maxBytes: TEMPLATE_COVER_MAX_BYTES },
): void {
  if (!sessionKey || sessionKey !== activeSessionKey) return;
  const singleCap = Math.min(MAX_SINGLE_ENTRY_BYTES, limits.maxBytes);
  if (entry.bytes > singleCap) return;
  const existing = cache.get(key);
  if (existing) {
    cachedBytes -= existing.bytes;
    cache.delete(key);
  }
  cache.set(key, entry);
  cachedBytes += entry.bytes;
  while (cache.size > limits.maxEntries || cachedBytes > limits.maxBytes) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldest) cachedBytes -= oldest.bytes;
  }
  notifyListeners(key);
}

/** Subscribe to cache writes for a specific template cover key (used by cache-only thumbnails). */
export function subscribeTemplateCover(key: string, listener: () => void): () => void {
  if (!key) return () => {};
  let bucket = listeners.get(key);
  if (!bucket) {
    bucket = new Set();
    listeners.set(key, bucket);
  }
  bucket.add(listener);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(key);
  };
}

function yieldTurn(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

function pumpQueue(): void {
  if (running) return;
  const next = queue.shift();
  if (!next) return;
  if (next.settled || next.sessionKey !== activeSessionKey || next.subscribers <= 0) {
    if (pendingByKey.get(next.key) === next) pendingByKey.delete(next.key);
    pumpQueue();
    return;
  }
  running = true;
  next.started = true;
  const finish = (value: unknown) => {
    if (pendingByKey.get(next.key) === next) pendingByKey.delete(next.key);
    if (!next.settled) {
      next.settled = true;
      next.resolve(value);
      if (!cache.has(next.key)) notifyListeners(next.key);
    }
  };
  void next.run()
    .then(
      value => finish(next.sessionKey === activeSessionKey ? value : null),
      () => finish(null),
    )
    .finally(() => {
      if (pendingByKey.get(next.key) === next) pendingByKey.delete(next.key);
      running = false;
      if (queue.length > 0) {
        void yieldTurn().then(pumpQueue);
      }
    });
}

/**
 * Run template cover reads one at a time, deduplicating concurrent requests for the same revision
 * and cancelling queued reads before they start if every subscriber unmounts.
 */
export function enqueueTemplateCoverTask<T>(
  sessionKey: string,
  key: string,
  run: () => Promise<T>,
): { promise: Promise<T | null>; cancel: () => void } {
  syncTemplateCoverSession(sessionKey);
  if (!sessionKey) {
    return { promise: Promise.resolve(null), cancel: () => {} };
  }
  let task = pendingByKey.get(key) as QueuedTask<T> | undefined;
  if (!task || task.settled || task.sessionKey !== sessionKey) {
    let resolveFn!: (value: T | null) => void;
    const promise = new Promise<T | null>(resolve => {
      resolveFn = resolve;
    });
    task = {
      sessionKey,
      key,
      run,
      subscribers: 0,
      started: false,
      settled: false,
      resolve: resolveFn,
      promise,
    };
    pendingByKey.set(key, task as QueuedTask<unknown>);
    queue.push(task as QueuedTask<unknown>);
  }
  const subscribed = task;
  subscribed.subscribers += 1;
  let cancelled = false;
  pumpQueue();
  return {
    promise: subscribed.promise,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      subscribed.subscribers -= 1;
      if (subscribed.subscribers <= 0 && !subscribed.started && !subscribed.settled) {
        subscribed.settled = true;
        const idx = queue.indexOf(subscribed as QueuedTask<unknown>);
        if (idx >= 0) queue.splice(idx, 1);
        if (pendingByKey.get(subscribed.key) === subscribed) pendingByKey.delete(subscribed.key);
        subscribed.resolve(null);
        if (!cache.has(subscribed.key)) notifyListeners(subscribed.key);
      }
    },
  };
}

export function resetTemplateCoverCacheForTest(): void {
  activeSessionKey = '';
  cachedBytes = 0;
  running = false;
  cache.clear();
  listeners.clear();
  clearQueue();
}
