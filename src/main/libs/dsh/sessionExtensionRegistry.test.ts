import { describe, expect, test, vi } from 'vitest';

import { DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import {
  BuiltinSessionViewId,
  DSH_CONTEXT_PLUGIN,
  DSH_SESSION_EXTENSION_RUNTIME_CACHE_KV_KEY,
  DshContextViewId,
  RETIRED_STATS_VIEW_ID,
  SESSION_CONTEXT_TAB,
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
  name: DSH_CONTEXT_PLUGIN,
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
  test('seeds only built-in trajectory and ignores disabled, failed, or managed plugins', () => {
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

  test('ignores old stats and late context registrations after disabling, failure or uninstall', () => {
    const registry = new SessionExtensionRegistry();
    const installed = { ...contextPlugin, activeRowCount: 1, modules: [DSH_CONTEXT_PLUGIN] };
    const sync = (...plugins: RegistryPluginInput[]) =>
      registry.syncPlugins({ runtimeVersion: '0.4.0-rc.2', safeMode: false, plugins });
    const report = {
      views: [
        { id: RETIRED_STATS_VIEW_ID, label: 'Stats', order: 40 },
        { id: DshContextViewId.Context, label: 'Context', order: 20 },
        { id: DshContextViewId.Fleet, label: 'Fleet', order: 30 },
      ],
      tabs: [{ id: SESSION_CONTEXT_TAB, title: 'Context', kind: SESSION_CONTEXT_TAB }],
      hasTabsInfo: true,
    };
    const ids = () => registry.getSnapshot().items.map(item => item.id);
    expect(sync().needsSessionViewDiscovery).toBeUndefined();
    expect(sync(installed).needsSessionViewDiscovery).toBe(true);
    registry.updateRuntimeCatalog(report);
    expect(registry.getSnapshot().needsSessionViewDiscovery).toBeUndefined();
    expect(ids()).toEqual([BuiltinSessionViewId.Trajectory, DshContextViewId.Context, DshContextViewId.Fleet, SESSION_CONTEXT_TAB]);
    registry.updateRuntimeCatalog({ ...report, views: report.views.slice(-1), tabs: [] });
    expect(ids()).toEqual([BuiltinSessionViewId.Trajectory, DshContextViewId.Fleet]);
    registry.updateRuntimeCatalog({ ...report, views: [] });
    expect(ids()).toEqual([BuiltinSessionViewId.Trajectory, SESSION_CONTEXT_TAB]);
    for (const plugins of [
      [{ ...installed, enabled: false }],
      [{ ...installed, health: DshPluginHealth.Failed }],
      [{ ...installed, activeRowCount: 0, health: DshPluginHealth.Starting }],
      [],
    ]) {
      expect(sync(...plugins).needsSessionViewDiscovery).toBeUndefined();
      registry.updateRuntimeCatalog(report);
      expect(ids()).toEqual([BuiltinSessionViewId.Trajectory]);
      expect(registry.hasKnownRightSidebarTab(SESSION_CONTEXT_TAB)).toBe(false);
    }
  });

  test('restores the owner of cached Context views only while their plugin is active', () => {
    const kvStorage = createMemoryKv();
    const registry = new SessionExtensionRegistry({ kvStorage });
    const plugin = { ...contextPlugin, sessionCapabilities: undefined, modules: [DSH_CONTEXT_PLUGIN], activeRowCount: 1 };
    const options = { runtimeVersion: '0.4.0-rc.2', safeMode: false, plugins: [plugin] };
    registry.syncPlugins(options);
    registry.updateRuntimeCatalog({
      views: Object.values(DshContextViewId).map(id => ({ id, label: id, order: 20 })),
      hasTabsInfo: true, tabs: [],
    });
    const cold = new SessionExtensionRegistry({ kvStorage });
    const restored = cold.syncPlugins(options).items.filter(item => !item.builtin);
    expect(restored.map(item => item.pluginName)).toEqual([DSH_CONTEXT_PLUGIN, DSH_CONTEXT_PLUGIN]);
    expect(cold.syncPlugins({ ...options, plugins: [] }).items.filter(item => !item.builtin)).toEqual([]);
  });

  test('requires dsh-context ownership when the client reports slot modules', () => {
    const registry = new SessionExtensionRegistry();
    const other = 'other-plugin';
    registry.syncPlugins({
      runtimeVersion: '0.4.0-rc.2', safeMode: false,
      plugins: [DSH_CONTEXT_PLUGIN, other].map(name => ({
        name, modules: [name], enabled: true, managed: false, activeRowCount: 1,
      })),
    });
    const report = (module: string) => registry.updateRuntimeCatalog({
      views: [{ id: DshContextViewId.Context, label: 'Context', order: 20 }],
      tabs: [{ id: SESSION_CONTEXT_TAB, kind: SESSION_CONTEXT_TAB, title: 'Context' }],
      hasTabsInfo: true,
      pluginSlots: [
        { module, kind: SessionExtensionKind.ConversationView, id: DshContextViewId.Context },
        { module, kind: SessionExtensionKind.RightSidebarTab, id: SESSION_CONTEXT_TAB },
      ],
    })?.items.filter(item => !item.builtin);
    expect(report(other)).toEqual([]);
    expect(report(DSH_CONTEXT_PLUGIN)?.map(item => [item.id, item.pluginName])).toEqual([
      [DshContextViewId.Context, DSH_CONTEXT_PLUGIN], [SESSION_CONTEXT_TAB, DSH_CONTEXT_PLUGIN],
    ]);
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
    expect(provisional.items.map((item) => item.id)).not.toContain(DshContextViewId.Fleet);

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
    expect(ignored.items.map((item) => item.id)).not.toContain(DshContextViewId.Fleet);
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

  test('requests runtime slot discovery for any active third-party client plugin until calibrated', () => {
    const registry = new SessionExtensionRegistry();
    const sidebarPlugin = {
      name: 'third-party-sidebar-plugin',
      managed: false,
      enabled: true,
      version: '1.0.0',
      modules: ['third-party-sidebar-plugin'],
      activeRowCount: 1,
      health: DshPluginHealth.Ready,
    };

    const uncalibrated = registry.syncPlugins({
      runtimeVersion: '0.4.0-rc.2',
      safeMode: false,
      plugins: [sidebarPlugin],
    });
    expect(uncalibrated.needsSessionViewDiscovery).toBe(true);

    registry.updateRuntimeCatalog({
      views: [],
      tabs: [{ id: 'third-party-sidebar-plugin', title: 'Sidebar Tool', kind: 'sidebar-tool' }],
      hasTabsInfo: true,
      pluginSlots: [],
      headerActionCount: 0,
    });
    const calibrated = registry.getSnapshot();
    expect(calibrated.needsSessionViewDiscovery).toBeUndefined();
    expect(calibrated.items.some(item => item.id === 'third-party-sidebar-plugin')).toBe(true);
  });
});
