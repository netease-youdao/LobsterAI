import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  BuiltinSessionViewId,
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY,
  RETIRED_STATS_VIEW_ID,
  type SessionExtensionCatalogSnapshot,
  SessionExtensionKind,
  SessionExtensionUiEvent,
} from '../../shared/dshEngine/sessionExtensions';
import {
  clearSessionExtensionCache,
  fetchSessionExtensionCatalog,
  getCachedDshSessionExtensionSettings,
  getCachedSessionExtensionCatalog,
  hasActiveSessionExtensionOverrides,
  loadDshSessionExtensionSettings,
  sanitizeDshSessionExtensionSettings,
  saveDshSessionExtensionSettings,
  subscribeSessionExtensionCatalog,
} from './dshSessionExtensions';

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { data.set(key, value); }),
    removeItem: vi.fn((key: string) => { data.delete(key); }),
  };
}

function installMockWindow(
  initialStore: Record<string, unknown> = {},
  options: {
    listSessionExtensions?: () => Promise<{ ok: boolean; catalog: SessionExtensionCatalogSnapshot }>;
    localStorage?: ReturnType<typeof createMemoryStorage>;
  } = {},
) {
  const store = new Map<string, unknown>(Object.entries(initialStore));
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const catalogIpcListeners = new Set<(catalog: SessionExtensionCatalogSnapshot) => void>();
  const get = vi.fn(async (key: string) => store.get(key));
  const set = vi.fn(async (key: string, value: unknown) => { store.set(key, value); });
  const listSessionExtensions = vi.fn(options.listSessionExtensions);
  const onSessionExtensionsChanged = vi.fn((listener: (catalog: SessionExtensionCatalogSnapshot) => void) => {
    catalogIpcListeners.add(listener);
    return () => { catalogIpcListeners.delete(listener); };
  });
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
    electron: {
      store: { get, set },
      dshHost: { listSessionExtensions, onSessionExtensionsChanged },
    },
    ...(options.localStorage ? { localStorage: options.localStorage } : {}),
    dispatchEvent,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  return {
    store,
    get,
    set,
    dispatched,
    listSessionExtensions,
    onSessionExtensionsChanged,
    emitCatalog: (catalog: SessionExtensionCatalogSnapshot) => {
      for (const listener of catalogIpcListeners) listener(catalog);
    },
    catalogIpcListenerCount: () => catalogIpcListeners.size,
  };
}

const sampleCatalog: SessionExtensionCatalogSnapshot = {
  version: 2,
  runtimeVersion: '0.3.0-rc.2',
  pluginsFingerprint: '0.3.0-rc.2:abc',
  hasWorkbenchFeatures: false,
  runtimeCalibrated: true,
  items: [
    {
      id: 'context',
      kind: SessionExtensionKind.ConversationView,
      label: '上下文',
      localizedLabel: { zh: '上下文', en: 'Context' },
      pluginName: 'dsh-context',
      builtin: false,
      order: 10,
      targetKey: 'context',
      verifiedAtRuntime: true,
    },
  ],
};

describe('dshSessionExtensions', () => {
  afterEach(() => {
    clearSessionExtensionCache();
    vi.unstubAllGlobals();
  });

  test('sanitizes malformed settings, drops chat/invalid pinned ids, and caps pins at 2', () => {
    expect(sanitizeDshSessionExtensionSettings(null)).toEqual(DEFAULT_DSH_SESSION_EXTENSION_SETTINGS);
    expect(sanitizeDshSessionExtensionSettings({
      enabled: false,
      builtinViews: { trajectory: true, stats: true, context: true },
      pinnedViewIds: ['chat', 'bad id!', RETIRED_STATS_VIEW_ID, 'context', 'context', 'fleet', 'third'],
      alwaysShowWorkbench: true,
    })).toEqual({
      enabled: false,
      builtinViews: { trajectory: true },
      pinnedViewIds: ['context', 'fleet'],
      alwaysShowWorkbench: true,
    });
  });

  test('migrates legacy developerModeEnabled once when no new setting is stored', async () => {
    const env = installMockWindow();
    const migrated = await loadDshSessionExtensionSettings({ legacyDeveloperModeEnabled: true });
    expect(migrated).toEqual({
      enabled: true,
      builtinViews: { trajectory: true },
      pinnedViewIds: [BuiltinSessionViewId.Trajectory],
      alwaysShowWorkbench: false,
    });
    expect(env.set).toHaveBeenCalledWith(DSH_SESSION_EXTENSION_SETTINGS_STORAGE_KEY, migrated);

    // Subsequent saves disabling trajectory are never overwritten by the legacy flag.
    const disabled = await saveDshSessionExtensionSettings({
      ...migrated,
      builtinViews: { trajectory: false },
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
    expect(loaded.builtinViews).toEqual({ trajectory: true });
    expect(hasActiveSessionExtensionOverrides(loaded)).toBe(true);
    expect(hasActiveSessionExtensionOverrides({ ...loaded, enabled: false })).toBe(false);
    expect(hasActiveSessionExtensionOverrides({ ...loaded, builtinViews: { trajectory: false } })).toBe(false);
  });

  test('persists authoritative settings and catalog to localStorage and ignores provisional downgrades', async () => {
    const storage = createMemoryStorage();
    const env = installMockWindow({}, {
      localStorage: storage,
      listSessionExtensions: async () => ({ ok: true, catalog: sampleCatalog }),
    });
    const savedSettings = await saveDshSessionExtensionSettings({
      enabled: true,
      builtinViews: { trajectory: true },
      pinnedViewIds: [BuiltinSessionViewId.Trajectory, 'context'],
      alwaysShowWorkbench: false,
    });
    const fetched = await fetchSessionExtensionCatalog();
    expect(fetched).toEqual(sampleCatalog);

    // Simulate a fresh renderer boot with empty in-memory cache.
    clearSessionExtensionCache();
    expect(getCachedDshSessionExtensionSettings()).toEqual(savedSettings);
    // Only the Host can say if dsh-context is still installed after relaunch.
    expect(getCachedSessionExtensionCatalog()?.items).toEqual([]);
    const hydrated = await fetchSessionExtensionCatalog();
    expect(hydrated).toEqual(sampleCatalog);

    // Same content with a reset monotonic version preserves object identity.
    const sameContent = await fetchSessionExtensionCatalog();
    expect(sameContent).toBe(hydrated);

    // Provisional snapshot for the same runtime version does not replace the confirmed catalog.
    const receivedA = vi.fn();
    const receivedB = vi.fn();
    const offA = subscribeSessionExtensionCatalog(receivedA);
    const offB = subscribeSessionExtensionCatalog(receivedB);
    expect(env.catalogIpcListenerCount()).toBe(1);

    env.emitCatalog({
      ...sampleCatalog,
      version: 3,
      pluginsFingerprint: '0.3.0-rc.2:fallback',
      items: [],
      runtimeCalibrated: false,
      provisional: true,
    });
    expect(receivedA).not.toHaveBeenCalled();
    expect(receivedB).not.toHaveBeenCalled();
    expect(getCachedSessionExtensionCatalog()).toBe(hydrated);

    // Identical content on authoritative push with a different version also skips notifying.
    env.emitCatalog({ ...sampleCatalog, version: 1 });
    expect(receivedA).not.toHaveBeenCalled();

    // Authoritative safe-mode snapshot replaces cache immediately and notifies all subscribers.
    const safeModeCatalog: SessionExtensionCatalogSnapshot = {
      version: 4,
      runtimeVersion: '0.3.0-rc.2',
      pluginsFingerprint: '0.3.0-rc.2:safe',
      hasWorkbenchFeatures: false,
      runtimeCalibrated: false,
      items: [],
    };
    env.emitCatalog(safeModeCatalog);
    expect(receivedA).toHaveBeenCalledWith(safeModeCatalog);
    expect(receivedB).toHaveBeenCalledWith(safeModeCatalog);
    expect(getCachedSessionExtensionCatalog()).toEqual(safeModeCatalog);

    offA();
    expect(env.catalogIpcListenerCount()).toBe(1);
    offB();
    expect(env.catalogIpcListenerCount()).toBe(0);
  });

  test('coalesces concurrent catalog fetches and keeps newer saves over slower reads', async () => {
    let resolveStoreGet: (value: unknown) => void = () => undefined;
    let resolveCatalog: (value: { ok: boolean; catalog: SessionExtensionCatalogSnapshot }) => void = () => undefined;
    const env = installMockWindow({}, {
      listSessionExtensions: () => new Promise((resolve) => { resolveCatalog = resolve; }),
    });
    env.get.mockImplementationOnce(() => new Promise((resolve) => { resolveStoreGet = resolve; }));

    const [p1, p2] = [fetchSessionExtensionCatalog(), fetchSessionExtensionCatalog()];
    expect(env.listSessionExtensions).toHaveBeenCalledTimes(1);
    resolveCatalog({ ok: true, catalog: sampleCatalog });
    expect(await Promise.all([p1, p2])).toEqual([sampleCatalog, sampleCatalog]);

    const slowLoad = loadDshSessionExtensionSettings();
    const newer = await saveDshSessionExtensionSettings({
      ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
      pinnedViewIds: ['context'],
    });
    resolveStoreGet({
      ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
      pinnedViewIds: [RETIRED_STATS_VIEW_ID],
    });
    expect(await slowLoad).toEqual(newer);
    expect(getCachedDshSessionExtensionSettings()).toEqual(newer);
  });
});
