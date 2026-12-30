import { useMemo, useSyncExternalStore } from 'react';

export interface ArtifactToolPins {
  tools: string[];
  // Until the first plugin edit, keep the two default plugin shortcuts.
  plugins?: string[];
}

export function toolPinsKey(owner: string | null): string {
  return `lobsterai.artifact.toolPins.v1.${JSON.stringify(owner)}`;
}

export function parseToolPins(raw: string | null): ArtifactToolPins {
  const ids = (value: unknown): string[] | undefined => Array.isArray(value)
    && value.every(id => typeof id === 'string' && id.length > 0)
    ? [...new Set<string>(value)] : undefined;
  try {
    const saved = raw && JSON.parse(raw);
    return { tools: ids(saved?.tools) ?? [], plugins: ids(saved?.plugins) };
  } catch {
    return { tools: [] };
  }
}

export function toggleToolPin(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id];
}

// The home page and the two trusted sidebar views share the desktop origin.
// Storage events reach the other views, but not the one that made the edit.
const listeners = new Set<() => void>();
const fallback = new Map<string, string>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  window.addEventListener('storage', notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', notify);
  };
}

function read(key: string) {
  if (fallback.has(key)) return fallback.get(key)!;
  try { return localStorage.getItem(key); } catch { return null; }
}

export function useArtifactToolPins(owner: string | null) {
  const key = toolPinsKey(owner);
  const raw = useSyncExternalStore(subscribe, () => read(key));
  const pins = useMemo(() => parseToolPins(raw), [raw]);
  const update = (patch: Partial<ArtifactToolPins>) => {
    const value = JSON.stringify({ ...parseToolPins(read(key)), ...patch });
    try {
      localStorage.setItem(key, value);
      fallback.delete(key);
    } catch {
      fallback.set(key, value);
    }
    listeners.forEach(notify => notify());
  };
  return { pins, update };
}
