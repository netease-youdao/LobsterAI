// Renderer persistence, one-time legacy `developerModeEnabled` migration, and
// IPC subscription helpers for DSH session-level plugin extensions.

import {
  BuiltinSessionViewId,
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY,
  type DshSessionExtensionSettings,
  EMPTY_SESSION_EXTENSION_CATALOG,
  isDshContextView,
  isValidSessionExtensionId,
  isValidSidebarTabId,
  type LocalizedLabelMap,
  MAX_PINNED_SESSION_VIEWS,
  RETIRED_STATS_VIEW_ID,
  SESSION_CONTEXT_TAB,
  type SessionExtensionCatalogSnapshot,
  type SessionExtensionItem,
  SessionExtensionKind,
  SessionExtensionUiEvent,
} from '../../shared/dshEngine/sessionExtensions';
import { configService } from './config';

// Display-only caches so reopening the app or navigating back into a session
// renders the final header views synchronously without waiting on IPC round-trips.
const SETTINGS_CACHE_STORAGE_KEY = 'dsh.sessionExtensionSettings.cache.v1';
const CATALOG_CACHE_STORAGE_KEY = 'dsh.sessionExtensionCatalog.cache.v1';
const VALID_EXTENSION_KINDS = new Set<string>(Object.values(SessionExtensionKind));

type CatalogListener = (catalog: SessionExtensionCatalogSnapshot) => void;

let cachedSettings: DshSessionExtensionSettings | null = null;
let cachedCatalog: SessionExtensionCatalogSnapshot | null = null;
let settingsRevision = 0;
let inFlightCatalogRequest: Promise<SessionExtensionCatalogSnapshot> | null = null;

const catalogListeners = new Set<CatalogListener>();
let detachIpcCatalogListener: (() => void) | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readLocalStorageJson(key: string): unknown {
  const storage = getLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function writeLocalStorageJson(key: string, value: unknown): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // Best-effort UI cache; storage failures must never break loading or saving.
  }
}

function areSettingsEqual(
  a: DshSessionExtensionSettings,
  b: DshSessionExtensionSettings,
): boolean {
  return (
    a.enabled === b.enabled
    && a.builtinViews.trajectory === b.builtinViews.trajectory
    && a.alwaysShowWorkbench === b.alwaysShowWorkbench
    && a.pinnedViewIds.length === b.pinnedViewIds.length
    && a.pinnedViewIds.every((id, index) => id === b.pinnedViewIds[index])
  );
}

function catalogContentKey(snapshot: SessionExtensionCatalogSnapshot): string {
  return JSON.stringify({
    runtimeVersion: snapshot.runtimeVersion,
    pluginsFingerprint: snapshot.pluginsFingerprint,
    hasWorkbenchFeatures: snapshot.hasWorkbenchFeatures,
    runtimeCalibrated: snapshot.runtimeCalibrated,
    needsSessionViewDiscovery: snapshot.needsSessionViewDiscovery,
    provisional: Boolean(snapshot.provisional),
    items: snapshot.items,
  });
}

function areCatalogSnapshotsEqual(
  a: SessionExtensionCatalogSnapshot,
  b: SessionExtensionCatalogSnapshot,
): boolean {
  return catalogContentKey(a) === catalogContentKey(b);
}

function sanitizeLocalizedLabel(value: unknown): LocalizedLabelMap | undefined {
  if (!isRecord(value)) return undefined;
  const zh = typeof value.zh === 'string' && value.zh.trim() ? value.zh : undefined;
  const en = typeof value.en === 'string' && value.en.trim() ? value.en : undefined;
  if (!zh && !en) return undefined;
  return { ...(zh ? { zh } : {}), ...(en ? { en } : {}) };
}

function sanitizeSessionExtensionItem(value: unknown): SessionExtensionItem | null {
  if (!isRecord(value)) return null;
  const validId = value.kind === SessionExtensionKind.RightSidebarTab ? isValidSidebarTabId : isValidSessionExtensionId;
  if (
    !validId(value.id)
    || typeof value.kind !== 'string'
    || !VALID_EXTENSION_KINDS.has(value.kind)
    || typeof value.label !== 'string'
    || typeof value.builtin !== 'boolean'
    || typeof value.order !== 'number'
    || !Number.isFinite(value.order)
  ) {
    return null;
  }
  const localizedLabel = sanitizeLocalizedLabel(value.localizedLabel);
  const pluginTitle = sanitizeLocalizedLabel(value.pluginTitle);
  return {
    id: value.id,
    kind: value.kind as SessionExtensionKind,
    label: value.label,
    ...(localizedLabel ? { localizedLabel } : {}),
    ...(typeof value.pluginName === 'string' && value.pluginName ? { pluginName: value.pluginName } : {}),
    ...(pluginTitle ? { pluginTitle } : {}),
    builtin: value.builtin,
    order: value.order,
    ...(typeof value.targetKey === 'string' && value.targetKey ? { targetKey: value.targetKey } : {}),
    verifiedAtRuntime: value.verifiedAtRuntime === true,
  };
}

function sanitizeCachedCatalogSnapshot(value: unknown): SessionExtensionCatalogSnapshot | null {
  if (!isRecord(value) || value.provisional === true) return null;
  if (
    typeof value.runtimeVersion !== 'string'
    || typeof value.pluginsFingerprint !== 'string'
    || !value.pluginsFingerprint
    || !Array.isArray(value.items)
  ) {
    return null;
  }
  const items: SessionExtensionItem[] = [];
  for (const entry of value.items) {
    const sanitized = sanitizeSessionExtensionItem(entry);
    if (!sanitized) continue;
    // Renderer storage has no current plugin inventory. Wait for the Host's
    // fingerprint-checked catalog before exposing dsh-context after a restart.
    if (sanitized.kind === SessionExtensionKind.ConversationView
      && (sanitized.id === RETIRED_STATS_VIEW_ID || isDshContextView(sanitized.id))) continue;
    if (sanitized.kind === SessionExtensionKind.RightSidebarTab && sanitized.id === SESSION_CONTEXT_TAB) continue;
    items.push(sanitized);
  }
  return {
    version: typeof value.version === 'number' && Number.isFinite(value.version) ? value.version : 0,
    runtimeVersion: value.runtimeVersion,
    pluginsFingerprint: value.pluginsFingerprint,
    items,
    hasWorkbenchFeatures: value.hasWorkbenchFeatures === true,
    runtimeCalibrated: value.runtimeCalibrated === true,
  };
}

function applySettingsCache(next: DshSessionExtensionSettings, bumpRevision = false): DshSessionExtensionSettings {
  const sanitized = sanitizeDshSessionExtensionSettings(next);
  if (bumpRevision) {
    settingsRevision += 1;
  }
  const previous = getCachedDshSessionExtensionSettings();
  if (previous && areSettingsEqual(previous, sanitized)) {
    return previous;
  }
  cachedSettings = sanitized;
  writeLocalStorageJson(SETTINGS_CACHE_STORAGE_KEY, sanitized);
  return sanitized;
}

function shouldAcceptCatalogUpdate(
  current: SessionExtensionCatalogSnapshot | null,
  next: SessionExtensionCatalogSnapshot,
): boolean {
  if (!next || typeof next.pluginsFingerprint !== 'string' || !next.pluginsFingerprint) {
    return false;
  }
  // Keep the last confirmed live catalog while the host is still booting unless
  // the DSH runtime version itself changed; safe mode is always authoritative.
  if (next.provisional && current && !current.provisional) {
    return Boolean(next.runtimeVersion && current.runtimeVersion && next.runtimeVersion !== current.runtimeVersion);
  }
  return true;
}

function notifyCatalogListeners(snapshot: SessionExtensionCatalogSnapshot): void {
  for (const listener of Array.from(catalogListeners)) {
    listener(snapshot);
  }
}

function applyCatalogUpdate(next: SessionExtensionCatalogSnapshot): SessionExtensionCatalogSnapshot | null {
  const current = getCachedSessionExtensionCatalog();
  if (!shouldAcceptCatalogUpdate(current, next)) {
    return null;
  }
  if (current && areCatalogSnapshotsEqual(current, next)) {
    return current;
  }
  cachedCatalog = next;
  if (!next.provisional) {
    writeLocalStorageJson(CATALOG_CACHE_STORAGE_KEY, next);
  }
  notifyCatalogListeners(next);
  return next;
}

export function getCachedDshSessionExtensionSettings(): DshSessionExtensionSettings | null {
  if (cachedSettings) return cachedSettings;
  const raw = readLocalStorageJson(SETTINGS_CACHE_STORAGE_KEY);
  if (!isRecord(raw)) return null;
  cachedSettings = sanitizeDshSessionExtensionSettings(raw);
  return cachedSettings;
}

export function getCachedSessionExtensionCatalog(): SessionExtensionCatalogSnapshot | null {
  if (cachedCatalog) return cachedCatalog;
  const raw = readLocalStorageJson(CATALOG_CACHE_STORAGE_KEY);
  const sanitized = sanitizeCachedCatalogSnapshot(raw);
  if (!sanitized) return null;
  cachedCatalog = sanitized;
  return cachedCatalog;
}

export function clearSessionExtensionCache(): void {
  cachedSettings = null;
  cachedCatalog = null;
  settingsRevision = 0;
  inFlightCatalogRequest = null;
}

export function sanitizePinnedViewIds(
  value: unknown,
  maxPinned: number = MAX_PINNED_SESSION_VIEWS,
): string[] {
  if (!Array.isArray(value) || maxPinned <= 0) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isValidSessionExtensionId(item) || item === BuiltinSessionViewId.Chat || item === RETIRED_STATS_VIEW_ID || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (result.length >= maxPinned) break;
  }
  return result;
}

export function sanitizeDshSessionExtensionSettings(value: unknown): DshSessionExtensionSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {
      ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
      builtinViews: { ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS.builtinViews },
      pinnedViewIds: [...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS.pinnedViewIds],
    };
  }
  const record = value as Record<string, unknown>;
  const rawBuiltin = record.builtinViews && typeof record.builtinViews === 'object' && !Array.isArray(record.builtinViews)
    ? (record.builtinViews as Record<string, unknown>)
    : null;
  return {
    enabled: record.enabled !== false,
    builtinViews: {
      trajectory: rawBuiltin?.trajectory !== false,
    },
    pinnedViewIds: sanitizePinnedViewIds(record.pinnedViewIds),
    alwaysShowWorkbench: record.alwaysShowWorkbench === true,
  };
}

export function hasActiveSessionExtensionOverrides(settings: DshSessionExtensionSettings): boolean {
  return settings.enabled && settings.builtinViews.trajectory;
}

export function dispatchDshSessionExtensionSettingsChanged(settings: DshSessionExtensionSettings): void {
  const cached = applySettingsCache(settings, true);
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
    return;
  }
  window.dispatchEvent(new CustomEvent(SessionExtensionUiEvent.SettingsChanged, { detail: cached }));
}

export async function loadDshSessionExtensionSettings(options?: {
  legacyDeveloperModeEnabled?: boolean;
}): Promise<DshSessionExtensionSettings> {
  const startRevision = settingsRevision;
  try {
    const raw = await window.electron?.store?.get?.(DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY);
    if (settingsRevision !== startRevision && cachedSettings) {
      return cachedSettings;
    }
    if (raw !== undefined && raw !== null) {
      return applySettingsCache(sanitizeDshSessionExtensionSettings(raw));
    }
    const legacyEnabled = options?.legacyDeveloperModeEnabled !== undefined
      ? options.legacyDeveloperModeEnabled
      : Boolean(configService.getConfig().developerModeEnabled);
    if (legacyEnabled) {
      const migrated: DshSessionExtensionSettings = {
        ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
        pinnedViewIds: [BuiltinSessionViewId.Trajectory],
      };
      await window.electron?.store?.set?.(DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY, migrated);
      dispatchDshSessionExtensionSettingsChanged(migrated);
      return cachedSettings ?? migrated;
    }
    return applySettingsCache(sanitizeDshSessionExtensionSettings(null));
  } catch (error) {
    console.warn('[dshSessionExtensions] failed to load session extension settings:', error);
    return getCachedDshSessionExtensionSettings() ?? sanitizeDshSessionExtensionSettings(null);
  }
}

export async function saveDshSessionExtensionSettings(
  nextOrPatch: DshSessionExtensionSettings,
): Promise<DshSessionExtensionSettings> {
  const sanitized = applySettingsCache(nextOrPatch, true);
  dispatchDshSessionExtensionSettingsChanged(sanitized);
  try {
    await window.electron?.store?.set?.(DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY, sanitized);
  } catch (error) {
    console.warn('[dshSessionExtensions] failed to save session extension settings:', error);
  }
  return sanitized;
}

export function subscribeDshSessionExtensionSettings(
  listener: (settings: DshSessionExtensionSettings) => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<DshSessionExtensionSettings>).detail;
    if (detail) listener(applySettingsCache(detail));
  };
  window.addEventListener(SessionExtensionUiEvent.SettingsChanged, handler);
  return () => {
    window.removeEventListener(SessionExtensionUiEvent.SettingsChanged, handler);
  };
}

export async function fetchSessionExtensionCatalog(): Promise<SessionExtensionCatalogSnapshot> {
  if (inFlightCatalogRequest) return inFlightCatalogRequest;
  inFlightCatalogRequest = (async () => {
    try {
      const res = await window.electron?.dshHost?.listSessionExtensions?.();
      if (res?.catalog) {
        const accepted = applyCatalogUpdate(res.catalog);
        return accepted ?? getCachedSessionExtensionCatalog() ?? res.catalog;
      }
    } catch (error) {
      console.warn('[dshSessionExtensions] failed to list session extensions:', error);
    }
    return getCachedSessionExtensionCatalog() ?? EMPTY_SESSION_EXTENSION_CATALOG;
  })().finally(() => {
    inFlightCatalogRequest = null;
  });
  return inFlightCatalogRequest;
}

export function subscribeSessionExtensionCatalog(
  listener: CatalogListener,
): () => void {
  catalogListeners.add(listener);
  if (!detachIpcCatalogListener) {
    const subscribe = typeof window !== 'undefined'
      ? window.electron?.dshHost?.onSessionExtensionsChanged
      : undefined;
    if (typeof subscribe === 'function') {
      detachIpcCatalogListener = subscribe((snapshot) => {
        applyCatalogUpdate(snapshot);
      });
    }
  }
  return () => {
    catalogListeners.delete(listener);
    if (catalogListeners.size === 0 && detachIpcCatalogListener) {
      detachIpcCatalogListener();
      detachIpcCatalogListener = null;
    }
  };
}

export function warmupSessionExtensions(): () => void {
  const offCatalog = subscribeSessionExtensionCatalog(() => undefined);
  const offSettings = subscribeDshSessionExtensionSettings(() => undefined);
  void loadDshSessionExtensionSettings();
  void fetchSessionExtensionCatalog();
  return () => {
    offCatalog();
    offSettings();
  };
}
