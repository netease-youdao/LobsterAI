// Renderer persistence, one-time legacy `developerModeEnabled` migration, and
// IPC subscription helpers for DSH session-level plugin extensions.

import {
  BuiltinSessionViewId,
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY,
  type DshSessionExtensionSettings,
  EMPTY_SESSION_EXTENSION_CATALOG,
  isValidSessionExtensionId,
  MAX_PINNED_SESSION_VIEWS,
  type SessionExtensionCatalogSnapshot,
  SessionExtensionUiEvent,
} from '../../shared/dshEngine/sessionExtensions';
import { configService } from './config';

export function sanitizePinnedViewIds(
  value: unknown,
  maxPinned: number = MAX_PINNED_SESSION_VIEWS,
): string[] {
  if (!Array.isArray(value) || maxPinned <= 0) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isValidSessionExtensionId(item) || item === BuiltinSessionViewId.Chat || seen.has(item)) continue;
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
      trajectory: rawBuiltin?.trajectory === true,
      stats: rawBuiltin?.stats === true,
    },
    pinnedViewIds: sanitizePinnedViewIds(record.pinnedViewIds),
    alwaysShowWorkbench: record.alwaysShowWorkbench === true,
  };
}

export function hasActiveSessionExtensionOverrides(settings: DshSessionExtensionSettings): boolean {
  return settings.builtinViews.trajectory || settings.builtinViews.stats;
}

export function dispatchDshSessionExtensionSettingsChanged(settings: DshSessionExtensionSettings): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') {
    return;
  }
  const sanitized = sanitizeDshSessionExtensionSettings(settings);
  window.dispatchEvent(new CustomEvent(SessionExtensionUiEvent.SettingsChanged, { detail: sanitized }));
}

export async function loadDshSessionExtensionSettings(options?: {
  legacyDeveloperModeEnabled?: boolean;
}): Promise<DshSessionExtensionSettings> {
  try {
    const raw = await window.electron?.store?.get?.(DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY);
    if (raw !== undefined && raw !== null) {
      return sanitizeDshSessionExtensionSettings(raw);
    }
    const legacyEnabled = options?.legacyDeveloperModeEnabled !== undefined
      ? options.legacyDeveloperModeEnabled
      : Boolean(configService.getConfig().developerModeEnabled);
    if (legacyEnabled) {
      const migrated: DshSessionExtensionSettings = {
        enabled: true,
        builtinViews: {
          trajectory: true,
          stats: true,
        },
        pinnedViewIds: [BuiltinSessionViewId.Trajectory, BuiltinSessionViewId.Stats],
        alwaysShowWorkbench: false,
      };
      await window.electron?.store?.set?.(DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY, migrated);
      dispatchDshSessionExtensionSettingsChanged(migrated);
      return migrated;
    }
    return sanitizeDshSessionExtensionSettings(null);
  } catch (error) {
    console.warn('[dshSessionExtensions] failed to load session extension settings:', error);
    return sanitizeDshSessionExtensionSettings(null);
  }
}

export async function saveDshSessionExtensionSettings(
  nextOrPatch: DshSessionExtensionSettings,
): Promise<DshSessionExtensionSettings> {
  const sanitized = sanitizeDshSessionExtensionSettings(nextOrPatch);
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
    if (detail) listener(sanitizeDshSessionExtensionSettings(detail));
  };
  window.addEventListener(SessionExtensionUiEvent.SettingsChanged, handler);
  return () => {
    window.removeEventListener(SessionExtensionUiEvent.SettingsChanged, handler);
  };
}

export async function fetchSessionExtensionCatalog(): Promise<SessionExtensionCatalogSnapshot> {
  try {
    const res = await window.electron?.dshHost?.listSessionExtensions?.();
    if (res?.catalog) return res.catalog;
  } catch (error) {
    console.warn('[dshSessionExtensions] failed to list session extensions:', error);
  }
  return EMPTY_SESSION_EXTENSION_CATALOG;
}

export function subscribeSessionExtensionCatalog(
  listener: (catalog: SessionExtensionCatalogSnapshot) => void,
): () => void {
  const subscribe = window.electron?.dshHost?.onSessionExtensionsChanged;
  if (typeof subscribe !== 'function') return () => undefined;
  return subscribe(listener);
}
