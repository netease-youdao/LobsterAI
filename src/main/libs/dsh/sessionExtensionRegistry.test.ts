import { describe, expect, test, vi } from 'vitest';

import { DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import {
  BuiltinSessionViewId,
  DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY,
  SessionExtensionKind,
  UNATTRIBUTED_HEADER_ACTIONS_ID,
} from '../../../shared/dshEngine/sessionExtensions';
import {
  type RegistryPluginInput,
  type SessionExtensionKvPort,
  SessionExtensionRegistry,
} from './sessionExtensionRegistry';

function createMemoryKv(): SessionExtensionKvPort {
  const store = new Map<string, string>();
  return {
    get: (key) => store.get(key) ?? null,
    set: (key, value) => { store.set(key, value); },
    delete: (key) => { store.delete(key); },
  };
}

const contextPlugin: RegistryPluginInput = {
  name: 'dsh-context',
  managed: false,
  enabled: true,
  version: '0.87.2',
  title: { en: 'Context', zh: '上下文' },
  health: DshPluginHealth.Running,
  sessionCapabilities: {
    conversationViews: [
      { id: 'context', label: { en: 'Context', zh: 'Context' }, order: 50 },
      { id: 'ghost-view', order: 90 },
    ],
    rightSidebarTabs: [
      { id: 'dsh-context/pane', kind: 'dsh-context', label: { en: 'Context Pane', zh: '上下文面板' } },
    ],
  },
};

describe('SessionExtensionRegistry', () => {
  test('seeds built-in trajectory and stats views and ignores disabled, failed, or managed plugins', () => {
    const onChanged = vi.fn();
    const registry = new SessionExtensionRegistry({ onChanged });
    const snapshot = registry.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      plugins: [
        contextPlugin,
        { ...contextPlugin, name: 'disabled-pkg', enabled: false },
        { ...contextPlugin, name: 'failed-pkg', health: DshPluginHealth.Failed },
        { ...contextPlugin, name: '@lobsterai/dsh-bundle', managed: true },
      ],
    });
    expect(snapshot.runtimeCalibrated).toBe(false);
    expect(snapshot.items.map((item) => item.id)).toEqual([
      BuiltinSessionViewId.Trajectory,
      BuiltinSessionViewId.Stats,
      'context',
      'ghost-view',
      'dsh-context/pane',
    ]);
    expect(registry.hasKnownRightSidebarTab('dsh-context/pane')).toBe(true);
    expect(onChanged).toHaveBeenCalledTimes(1);

    // Repeating with identical input is a no-op.
    registry.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      plugins: [contextPlugin],
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test('calibrates with runtime snapshots, removes static false positives, preserves attribution, and persists display cache', () => {
    const kv = createMemoryKv();
    const registry = new SessionExtensionRegistry({ kvStorage: kv });
    registry.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      plugins: [contextPlugin],
    });

    // Embed-shell reports views (without tabs authority) -> drops ghost-view, adds fleet, keeps static tabs.
    const afterEmbed = registry.updateRuntimeCatalog({
      locale: 'zh',
      views: [
        { id: 'chat', label: '对话', order: 0 },
        { id: 'trajectory', label: '轨迹', order: 20 },
        { id: 'context', label: '上下文视图\u0007', order: 45 },
        { id: 'fleet', label: '舰队', order: 60 },
      ],
      tabs: [],
      headerActionCount: 1,
      hasTabsInfo: false,
    });
    expect(afterEmbed?.runtimeCalibrated).toBe(true);
    expect(afterEmbed?.items.find((item) => item.id === 'ghost-view')).toBeUndefined();
    expect(afterEmbed?.items.find((item) => item.id === 'context')).toMatchObject({
      label: '上下文视图',
      pluginName: 'dsh-context',
      verifiedAtRuntime: true,
    });
    const fleetItem = afterEmbed?.items.find((item) => item.id === 'fleet');
    expect(fleetItem).toMatchObject({
      label: '舰队',
      verifiedAtRuntime: true,
    });
    expect(fleetItem?.pluginName).toBeUndefined();
    expect(afterEmbed?.items.find((item) => item.id === 'dsh-context/pane')?.verifiedAtRuntime).toBe(false);
    expect(afterEmbed?.items.find((item) => item.id === UNATTRIBUTED_HEADER_ACTIONS_ID)?.kind)
      .toBe(SessionExtensionKind.HeaderActionGroup);

    // Workbench reports authoritative tabs + English labels.
    registry.updateRuntimeCatalog({
      locale: 'en',
      views: [
        { id: 'context', label: 'Context View', order: 45 },
        { id: 'fleet', label: 'Fleet', order: 60 },
      ],
      tabs: [
        { id: '@zseven-w/dsh-game-studio/shelf', kind: 'game-studio-shelf', title: 'Game Wall' },
      ],
      headerActionCount: 0,
      hasTabsInfo: true,
    });

    // Fresh registry with the same fingerprint hydrates cached runtime calibration and both locales.
    const restored = new SessionExtensionRegistry({ kvStorage: kv });
    const snap = restored.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      plugins: [contextPlugin],
    });
    expect(snap.runtimeCalibrated).toBe(true);
    expect(snap.items.find((item) => item.id === 'context')?.localizedLabel).toEqual({
      zh: '上下文视图',
      en: 'Context View',
    });
    expect(snap.items.filter((item) => item.kind === SessionExtensionKind.RightSidebarTab).map((item) => item.id))
      .toEqual(['@zseven-w/dsh-game-studio/shelf']);

    // Version bump invalidates cached calibration.
    const invalidated = restored.syncPlugins({
      runtimeVersion: '0.3.1',
      safeMode: false,
      plugins: [contextPlugin],
    });
    expect(invalidated.runtimeCalibrated).toBe(false);
  });

  test('strips all third-party items in safe mode', () => {
    const registry = new SessionExtensionRegistry();
    const snap = registry.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: true,
      plugins: [contextPlugin],
    });
    expect(snap.items.map((item) => item.id)).toEqual([
      BuiltinSessionViewId.Trajectory,
      BuiltinSessionViewId.Stats,
    ]);
    expect(registry.updateRuntimeCatalog({ views: [{ id: 'x', label: 'X', order: 1 }], tabs: [], headerActionCount: 0, hasTabsInfo: true })).toBeNull();
  });

  test('hydrates cached runtime calibration while provisional or starting, and still invalidates on settled mismatch', () => {
    const kv = createMemoryKv();
    const livePlugin: RegistryPluginInput = { ...contextPlugin, activeRowCount: 2, health: DshPluginHealth.Running };
    const writer = new SessionExtensionRegistry({ kvStorage: kv });
    writer.syncPlugins({ runtimeVersion: '0.3.0-rc.2', safeMode: false, plugins: [livePlugin] });
    writer.updateRuntimeCatalog({
      locale: 'zh',
      views: [
        { id: 'context', label: '上下文', order: 10 },
        { id: 'fleet', label: '编队', order: 30 },
      ],
      tabs: [],
      headerActionCount: 0,
      hasTabsInfo: false,
    });

    const onChanged = vi.fn();
    const cold = new SessionExtensionRegistry({ kvStorage: kv, onChanged });

    // Pre-boot fallback omits activeRowCount -> still restores cached calibration via installedFingerprint.
    const provisional = cold.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      provisional: true,
      plugins: [{ ...contextPlugin, activeRowCount: undefined, health: DshPluginHealth.Unverified }],
    });
    expect(provisional.provisional).toBe(true);
    expect(provisional.runtimeCalibrated).toBe(true);
    expect(provisional.items.map((item) => item.id)).toContain('fleet');

    // Starting plugin with activeRowCount: 0 keeps cached calibration and promotes to authoritative.
    const starting = cold.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      plugins: [{ ...contextPlugin, activeRowCount: 0, health: DshPluginHealth.Starting }],
    });
    expect(starting.provisional).toBeUndefined();
    expect(starting.runtimeCalibrated).toBe(true);
    expect(onChanged).toHaveBeenCalledTimes(2);

    // Subsequent provisional fallback during a brief host restart does not downgrade the authoritative snapshot.
    const ignored = cold.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      provisional: true,
      plugins: [],
    });
    expect(ignored.items.map((item) => item.id)).toContain('fleet');
    expect(onChanged).toHaveBeenCalledTimes(2);

    // Settled partial plugin with changed activeRowCount strictly invalidates the cached runtime catalog.
    const partial = cold.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      plugins: [{ ...contextPlugin, activeRowCount: 1, health: DshPluginHealth.Partial }],
    });
    expect(partial.runtimeCalibrated).toBe(false);
    expect(partial.items.map((item) => item.id)).not.toContain('fleet');
  });

  test('backfills installedFingerprint on legacy cache entries and avoids persisting provisional updates', () => {
    const kv = createMemoryKv();
    const livePlugin: RegistryPluginInput = { ...contextPlugin, activeRowCount: 1, health: DshPluginHealth.Running };
    const writer = new SessionExtensionRegistry({ kvStorage: kv });
    const liveSnap = writer.syncPlugins({ runtimeVersion: '0.3.0-rc.2', safeMode: false, plugins: [livePlugin] });

    // Seed a legacy entry without installedFingerprint.
    kv.set(DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY, JSON.stringify({
      runtimeVersion: '0.3.0-rc.2',
      pluginsFingerprint: liveSnap.pluginsFingerprint,
      updatedAt: 1,
      byLocale: {
        zh: { locale: 'zh', views: [{ id: 'context', label: '上下文', order: 10 }], tabs: [], headerActionCount: 0, hasTabsInfo: false },
      },
    }));

    const restarted = new SessionExtensionRegistry({ kvStorage: kv });
    const restored = restarted.syncPlugins({ runtimeVersion: '0.3.0-rc.2', safeMode: false, plugins: [livePlugin] });
    expect(restored.runtimeCalibrated).toBe(true);
    const saved = JSON.parse(kv.get(DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY) ?? '{}') as { installedFingerprint?: string };
    expect(saved.installedFingerprint).toBeTruthy();

    // Provisional registry must not overwrite the persisted live cache entry.
    const rawBefore = kv.get(DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY);
    const provisionalReg = new SessionExtensionRegistry({ kvStorage: kv });
    provisionalReg.syncPlugins({
      runtimeVersion: '0.3.0-rc.2',
      safeMode: false,
      provisional: true,
      plugins: [{ ...contextPlugin, activeRowCount: undefined }],
    });
    provisionalReg.updateRuntimeCatalog({ views: [{ id: 'tmp', label: 'Tmp', order: 1 }], tabs: [], headerActionCount: 0, hasTabsInfo: false });
    expect(kv.get(DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY)).toBe(rawBefore);
  });
});
