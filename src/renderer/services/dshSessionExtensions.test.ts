import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  BuiltinSessionViewId,
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY,
  SessionExtensionUiEvent,
} from '../../shared/dshEngine/sessionExtensions';
import {
  hasActiveSessionExtensionOverrides,
  loadDshSessionExtensionSettings,
  sanitizeDshSessionExtensionSettings,
  saveDshSessionExtensionSettings,
} from './dshSessionExtensions';

function installMockWindow(initialStore: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initialStore));
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const get = vi.fn(async (key: string) => store.get(key));
  const set = vi.fn(async (key: string, value: unknown) => { store.set(key, value); });
  class MockCustomEvent {
    readonly type: string;
    readonly detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }
  const dispatchEvent = vi.fn((event: { type: string; detail: unknown }) => {
    dispatched.push({ type: event.type, detail: event.detail });
    return true;
  });
  vi.stubGlobal('CustomEvent', MockCustomEvent);
  vi.stubGlobal('window', {
    electron: { store: { get, set } },
    dispatchEvent,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  return { store, get, set, dispatched };
}

describe('dshSessionExtensions', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('sanitizes malformed settings, drops chat/invalid pinned ids, and caps pins at 2', () => {
    expect(sanitizeDshSessionExtensionSettings(null)).toEqual(DEFAULT_DSH_SESSION_EXTENSION_SETTINGS);
    expect(sanitizeDshSessionExtensionSettings({
      enabled: false,
      builtinViews: { trajectory: true, stats: 'yes' },
      pinnedViewIds: ['chat', 'bad id!', 'context', 'context', 'fleet', 'third'],
      alwaysShowWorkbench: true,
    })).toEqual({
      enabled: false,
      builtinViews: { trajectory: true, stats: false },
      pinnedViewIds: ['context', 'fleet'],
      alwaysShowWorkbench: true,
    });
  });

  test('migrates legacy developerModeEnabled once when no new setting is stored', async () => {
    const env = installMockWindow();
    const migrated = await loadDshSessionExtensionSettings({ legacyDeveloperModeEnabled: true });
    expect(migrated).toEqual({
      enabled: true,
      builtinViews: { trajectory: true, stats: true },
      pinnedViewIds: [BuiltinSessionViewId.Trajectory, BuiltinSessionViewId.Stats],
      alwaysShowWorkbench: false,
    });
    expect(env.set).toHaveBeenCalledWith(DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY, migrated);

    // Subsequent saves disabling trajectory/stats are never overwritten by the legacy flag.
    const disabled = await saveDshSessionExtensionSettings({
      ...migrated,
      builtinViews: { trajectory: false, stats: false },
    });
    expect(env.dispatched[env.dispatched.length - 1]).toEqual({
      type: SessionExtensionUiEvent.SettingsChanged,
      detail: disabled,
    });
    expect(await loadDshSessionExtensionSettings({ legacyDeveloperModeEnabled: true })).toEqual(disabled);
  });

  test('returns defaults when legacy developerModeEnabled is false and tracks active overrides', async () => {
    installMockWindow();
    const loaded = await loadDshSessionExtensionSettings({ legacyDeveloperModeEnabled: false });
    expect(loaded).toEqual(DEFAULT_DSH_SESSION_EXTENSION_SETTINGS);
    expect(hasActiveSessionExtensionOverrides(loaded)).toBe(false);
    expect(hasActiveSessionExtensionOverrides({
      ...loaded,
      builtinViews: { ...loaded.builtinViews, trajectory: true },
    })).toBe(true);
  });
});
