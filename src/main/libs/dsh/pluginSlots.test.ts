import { describe, expect, test, vi } from 'vitest';

import { DshPluginHealth, DshPluginSurface } from '../../../shared/dshEngine/hostConstants';
import { PluginSlotKind as Kind, sanitizePluginSlots } from '../../../shared/dshEngine/pluginSlots';
import { projectPluginSlots } from './pluginSlots';
import { SessionExtensionRegistry } from './sessionExtensionRegistry';

const owner = { name: '@org/bundle', enabled: true, managed: false, modules: ['@org/ui/client', 'helper'] };
const board = { module: '@org/ui', kind: Kind.Main, id: 'custom:board', sidebar: true, label: 'Board', order: 15 };
const view = { module: 'helper', kind: Kind.ConversationView, id: 'insights', label: '统计', order: 10 };
const report = {
  pluginSlots: [board, view], views: [view], locale: 'zh', tabs: [], hasTabsInfo: true, headerActionCount: 0,
};
const inventory = { runtimeVersion: 'test', plugins: [owner], safeMode: false };

describe('native DSH plugin registration', () => {
  test('associates exact Loader modules across a bundle and keeps separate targets and namespaces', () => {
    const config = { module: 'helper', kind: Kind.SettingsSection, id: board.id };
    const tab = { module: owner.name, kind: Kind.PluginsTab, id: 'market' };
    const early = { ...board, id: 'home', order: -1 };
    const [plugin] = projectPluginSlots([{ ...owner, isThemePlugin: true, surface: DshPluginSurface.WebOnly }], [
      config, tab, board, early, view, { module: 'helper', kind: Kind.HeaderActionGroup, id: 'actions' },
      { module: 'helper', kind: Kind.RightSidebarTab, id: 'right' },
      { module: 'helper', kind: Kind.Workbench, id: 'tools' },
    ], 'zh');
    expect(plugin).toMatchObject({
      panelId: 'home', panelKind: Kind.Main, panelModule: '@org/ui', isThemePlugin: false,
      surface: DshPluginSurface.WebOnly,
      sessionCapabilities: {
        conversationViews: [{ id: 'insights', label: { zh: '统计' }, order: 10 }],
        rightSidebarTabs: [{ id: 'right' }], hasHeaderActions: true, hasWorkbenchFeatures: true,
      },
    });
    expect(plugin.panels?.map(p => [p.panelId, p.panelKind])).toEqual([
      ['home', Kind.Main], [board.id, Kind.Main], ['market', Kind.PluginsTab], [board.id, Kind.SettingsSection],
    ]);
  });

  test('rejects inactive, managed, ambiguous, missing and prefix-only owners', () => {
    for (const plugins of [
      [{ ...owner, modules: undefined, name: board.module }], [{ ...owner, managed: true }], [{ ...owner, enabled: false }], [{ ...owner, health: DshPluginHealth.Failed }],
      [{ ...owner, modules: ['@org/ui-pro'] }], [{ ...owner, modules: ['@org/ui/subpath/client'] }],
      [owner, { ...owner, name: 'duplicate' }],
    ]) {
      expect(projectPluginSlots(plugins, [board])).toEqual(plugins);
    }
    const other = { name: board.module, enabled: true, managed: false, modules: [] };
    const [matched, unmatched] = projectPluginSlots([owner, other], [board]);
    expect(matched.panelId).toBe(board.id);
    expect(unmatched.panelId).toBeUndefined();
  });

  test('keeps text and navigation identity only, bounds IPC and blocks reserved targets', () => {
    expect(sanitizePluginSlots(undefined)).toBeUndefined();
    expect(sanitizePluginSlots([
      null, { ...board, module: '@lobsterai/test' }, { ...board, module: '../ui' }, { ...board, module: '' },
      { ...board, id: 'conversation' }, { ...board, id: 'plugins' }, { ...board, id: 'broken|owner' },
      { ...board, id: 'installed', kind: Kind.PluginsTab }, { ...board, id: 'general', kind: Kind.SettingsSection },
      { ...board, kind: 'unknown' }, { ...board, label: ' B\u202eoard ', url: 'https://example.org', grant: true }, board,
    ])).toEqual([board]);
    expect(sanitizePluginSlots(Array.from({ length: 600 }, (_, i) => ({ ...board, id: String(i) })))).toHaveLength(512);
  });

  test('restores only panel display hints with the same account, modules, locale, version and healthy Host', () => {
    const storage = new Map<string, string>();
    const scope = { account: 'account-a', locale: 'zh' as const };
    const options = {
      kvStorage: {
        get: (key: string) => storage.get(key) ?? null,
        set: (key: string, value: string) => { storage.set(key, value); },
        delete: (key: string) => { storage.delete(key); },
      },
      sidebarScope: () => scope,
    };
    const before = new SessionExtensionRegistry(options);
    before.syncPlugins(inventory);
    before.updateRuntimeCatalog(report);
    const next = new SessionExtensionRegistry(options);
    next.syncPlugins({ ...inventory, provisional: true });
    expect(next.withSidebarSlots([owner])[0].panelId).toBeUndefined();
    next.syncPlugins(inventory);
    expect(next.withSidebarSlots([owner])[0].panelId).toBe(board.id);
    expect(next.withSidebarSlots([owner])[0].sessionCapabilities).toBeUndefined();
    expect(next.withPluginSlots([owner])[0].panelId).toBeUndefined();
    expect(next.needsPluginCatalog).toBe(true);
    scope.account = 'account-b';
    expect(next.withSidebarSlots([owner])[0].panelId).toBeUndefined();
    scope.account = 'account-a';
    next.syncPlugins({ ...inventory, plugins: [{ ...owner, modules: ['other'] }] });
    expect(next.withSidebarSlots([owner])[0].panelId).toBeUndefined();
    next.syncPlugins({ ...inventory, runtimeVersion: 'next' });
    expect(next.withSidebarSlots([owner])[0].panelId).toBeUndefined();
    next.syncPlugins({ ...inventory, safeMode: true });
    expect(next.withSidebarSlots([owner])[0].panelId).toBeUndefined();
    next.syncPlugins(inventory);
    next.updateRuntimeCatalog({ ...report, pluginSlots: [] });
    next.resetPluginSlots();
    expect(next.withSidebarSlots([owner])[0].panelId).toBeUndefined();
  });

  test('handles early discovery, partial session reports, disposal, replacement and recovery mode', () => {
    const onSlotsChanged = vi.fn();
    const registry = new SessionExtensionRegistry({ onSlotsChanged });
    registry.updateRuntimeCatalog(report);
    registry.syncPlugins(inventory);
    expect(registry.needsPluginCatalog).toBe(false);
    expect(registry.withPluginSlots([owner])[0].panelId).toBe(board.id);
    expect(registry.getSnapshot().items.find(item => item.id === view.id)).toMatchObject({
      pluginName: owner.name, verifiedAtRuntime: true,
    });
    registry.updateRuntimeCatalog(report);
    registry.updateRuntimeCatalog({ views: [], hasTabsInfo: false });
    expect(onSlotsChanged).toHaveBeenCalledTimes(1);
    expect(registry.hasKnownConversationView(view.id)).toBe(true);
    expect(registry.withPluginSlots([owner])[0].panelId).toBe(board.id);
    registry.updateRuntimeCatalog({ ...report, pluginSlots: [], views: [] });
    expect(registry.withPluginSlots([owner])[0].panelId).toBeUndefined();
    expect(registry.hasKnownConversationView(view.id)).toBe(false);
    expect(registry.needsPluginCatalog).toBe(false);
    registry.resetPluginSlots();
    expect(registry.needsPluginCatalog).toBe(true);
    registry.updateRuntimeCatalog(report);
    registry.syncPlugins({ ...inventory, safeMode: true });
    expect(registry.updateRuntimeCatalog(report)).toBeNull();
    expect(registry.withPluginSlots([owner])[0].panelId).toBeUndefined();
    expect(registry.needsPluginCatalog).toBe(false);
    registry.syncPlugins(inventory);
    expect(registry.needsPluginCatalog).toBe(true);
  });
});
