// Cache read-only replay windows, never authorization, cancellation, or interaction decisions.
export const PAGE_SIZE = 32;
export const WINDOW_SIZE = PAGE_SIZE * 16;
const maxBytes = 4 * 1024 * 1024;
const maxWindows = 16;
const totalBudget = 16 * 1024 * 1024;
const expireMs = 30_000;
const caches = new WeakMap();
const retained = new Set();
let retainedBytes = 0;

function evict(window) {
  if (!window || !retained.delete(window)) return;
  retainedBytes -= window.bytes;
  clearTimeout(window.timer);
  window.cache.delete(window.key);
}

export function replayPage(source, key, revision, afterSeq, evidence) {
  if (revision === undefined || revision === null) return;
  let cache = caches.get(source);
  if (!cache) { cache = new Map(); caches.set(source, cache); }
  let window = cache.get(key);
  if (evidence) {
    if (!Array.isArray(evidence.records)) return evidence;
    let bytes = 0;
    const records = [];
    for (const row of evidence.records) {
      const size = Buffer.byteLength(JSON.stringify(row));
      if (bytes + size > maxBytes) break;
      bytes += size;
      records.push(row);
    }
    const more = evidence.hasMore || records.length < evidence.records.length;
    // A single very large event may exceed the cache budget. Serve it uncached.
    if (records.length < Math.min(PAGE_SIZE, evidence.records.length)) {
      return { ...evidence, records: evidence.records.slice(0, PAGE_SIZE), hasMore: evidence.hasMore || evidence.records.length > PAGE_SIZE };
    }
    evict(window);
    while (retained.size >= maxWindows || retainedBytes + bytes > totalBudget) {
      evict(retained.values().next().value);
    }
    window = { evidence: { ...evidence, records, hasMore: more }, revision, afterSeq, key, cache, bytes };
    window.timer = setTimeout(() => evict(window), expireMs);
    window.timer.unref?.();
    retained.add(window);
    retainedBytes += bytes;
    cache.set(key, window);
  }
  if (!window || window.revision !== revision || afterSeq < window.afterSeq) return;
  const rows = window.evidence.records;
  const index = rows.findIndex(row => row.seq > afterSeq);
  if (index < 0 && window.evidence.hasMore) return;
  const records = index < 0 ? [] : rows.slice(index, index + PAGE_SIZE);
  return { ...window.evidence, records, hasMore: window.evidence.hasMore || (index >= 0 && index + PAGE_SIZE < rows.length) };
}
