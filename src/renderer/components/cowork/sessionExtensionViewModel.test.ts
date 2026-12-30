import { describe, expect, test } from 'vitest';

import {
  BETTER_SIDEBAR_PREFIX,
  BuiltinSessionViewId,
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  EMPTY_SESSION_EXTENSION_CATALOG,
  type SessionExtensionCatalogSnapshot,
  SessionExtensionKind,
  UNATTRIBUTED_HEADER_ACTIONS_ID,
} from '../../../shared/dshEngine/sessionExtensions';
import {
  computeSessionHeaderExtensionLayout,
  homeSidebarTabs,
  resolveEffectiveSessionViewId,
  SessionExtensionLayoutMode,
  togglePinnedSessionView,
} from './sessionExtensionViewModel';

const dict: Record<string, string> = {
  coworkSessionViewChat: '对话',
  coworkSessionViewTrajectory: '轨迹',
  coworkSessionViewStats: '统计',
  coworkSessionExtensionHeaderActionsLabel: '{plugin} · 会话操作',
  coworkSessionExtensionUnattributedHeaderActions: '插件会话操作（在工作台查看）',
};
const t = (key: string) => dict[key] ?? key;

const richCatalog: SessionExtensionCatalogSnapshot = {
  version: 2,
  runtimeVersion: '0.3.0-rc.2',
  pluginsFingerprint: 'fp',
  hasWorkbenchFeatures: false,
  runtimeCalibrated: true,
  items: [
    {
      id: BuiltinSessionViewId.Trajectory,
      kind: SessionExtensionKind.ConversationView,
      label: 'Trajectory',
      builtin: true,
      order: 20,
      verifiedAtRuntime: true,
    },
    {
      id: BuiltinSessionViewId.Stats,
      kind: SessionExtensionKind.ConversationView,
      label: 'Stats',
      builtin: true,
      order: 40,
      verifiedAtRuntime: true,
    },
    {
      id: 'context',
      kind: SessionExtensionKind.ConversationView,
      label: 'Context',
      localizedLabel: { zh: '上下文', en: 'Context' },
      pluginName: 'dsh-context',
      pluginTitle: { zh: '上下文工具', en: 'Context Tool' },
      builtin: false,
      order: 50,
      verifiedAtRuntime: true,
    },
    {
      id: 'fleet',
      kind: SessionExtensionKind.ConversationView,
      label: 'Fleet',
      pluginName: 'dsh-context',
      builtin: false,
      order: 60,
      verifiedAtRuntime: true,
    },
    {
      id: '@zseven-w/dsh-game-studio/shelf',
      kind: SessionExtensionKind.RightSidebarTab,
      label: '游戏墙',
      pluginName: '@zseven-w/dsh-game-studio',
      pluginTitle: { zh: 'Game Studio', en: 'Game Studio' },
      builtin: false,
      order: 100,
      targetKey: 'game-studio-shelf',
      verifiedAtRuntime: true,
    },
    {
      id: UNATTRIBUTED_HEADER_ACTIONS_ID,
      kind: SessionExtensionKind.HeaderActionGroup,
      label: 'Plugin session actions',
      builtin: false,
      order: 200,
      verifiedAtRuntime: true,
    },
  ],
};

describe('sessionExtensionViewModel', () => {
  test('Home shows only runtime sidebar slots in the current language and drops removed tabs', () => {
    const tab = richCatalog.items.find(item => item.kind === SessionExtensionKind.RightSidebarTab)!;
    const catalog = { ...richCatalog, items: [
      ...richCatalog.items, { ...tab, id: 'unconfirmed', verifiedAtRuntime: false },
      { ...tab, id: BETTER_SIDEBAR_PREFIX + 'git' },
      { ...tab, id: 'dsh-context', localizedLabel: { zh: '上下文', en: 'Context' } },
    ] };
    expect(homeSidebarTabs(catalog, 'zh', t)).toEqual([
      { id: tab.id, title: tab.label }, { id: 'dsh-context', title: '上下文' },
    ]);
    expect(homeSidebarTabs(catalog, 'en', t)).toContainEqual({ id: 'dsh-context', title: 'Context' });
    expect(homeSidebarTabs(EMPTY_SESSION_EXTENSION_CATALOG, 'zh', t)).toEqual([]);
  });

  test('renders nothing in default zero-noise state', () => {
    const layout = computeSessionHeaderExtensionLayout({
      catalog: EMPTY_SESSION_EXTENSION_CATALOG,
      settings: DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
      requestedViewId: BuiltinSessionViewId.Chat,
      headerWidthPx: 960,
      hasDshSession: true,
      language: 'zh',
      t,
    });
    expect(layout.shouldRender).toBe(false);
    expect(layout.canOpenStatsView).toBe(false);
  });

  test('hides trailing overflow trigger when only trajectory and stats are enabled in wide mode', () => {
    const layout = computeSessionHeaderExtensionLayout({
      catalog: EMPTY_SESSION_EXTENSION_CATALOG,
      settings: {
        ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
        builtinViews: { trajectory: true, stats: true },
      },
      requestedViewId: BuiltinSessionViewId.Chat,
      headerWidthPx: 800,
      hasDshSession: true,
      language: 'zh',
      t,
    });
    expect(layout.shouldRender).toBe(true);
    expect(layout.visibleViews.map((v) => v.label)).toEqual(['轨迹', '统计']);
    expect(layout.showOverflowTrigger).toBe(false);
    expect(layout.canOpenStatsView).toBe(true);
  });

  test('adapts across wide, medium, and compact breakpoints and temporarily shows an active overflow view', () => {
    const settings = {
      ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
      builtinViews: { trajectory: true, stats: true },
      pinnedViewIds: ['context', BuiltinSessionViewId.Trajectory],
    };

    const wide = computeSessionHeaderExtensionLayout({
      catalog: richCatalog,
      settings,
      requestedViewId: 'fleet',
      headerWidthPx: 720,
      hasDshSession: true,
      language: 'zh',
      t,
    });
    expect(wide.layoutMode).toBe(SessionExtensionLayoutMode.Wide);
    expect(wide.visibleViews.map((v) => ({ id: v.id, temp: v.temporary }))).toEqual([
      { id: 'context', temp: false },
      { id: 'fleet', temp: true },
    ]);
    expect(wide.showOverflowTrigger).toBe(true);

    const medium = computeSessionHeaderExtensionLayout({
      catalog: richCatalog,
      settings,
      requestedViewId: BuiltinSessionViewId.Chat,
      headerWidthPx: 600,
      hasDshSession: true,
      language: 'zh',
      t,
    });
    expect(medium.layoutMode).toBe(SessionExtensionLayoutMode.Medium);
    expect(medium.visibleViews.map((v) => v.id)).toEqual(['context']);
    expect(medium.showOverflowTrigger).toBe(true);

    const compact = computeSessionHeaderExtensionLayout({
      catalog: richCatalog,
      settings,
      requestedViewId: 'context',
      headerWidthPx: 500,
      hasDshSession: true,
      language: 'zh',
      t,
    });
    expect(compact.layoutMode).toBe(SessionExtensionLayoutMode.Compact);
    expect(compact.visibleViews).toEqual([]);
    expect(compact.activeViewLabel).toBe('上下文');
    expect(compact.showOverflowTrigger).toBe(false);
  });

  test('hides when only right-sidebar panels, header actions, or workbench flags exist (no conversation views)', () => {
    const layout = computeSessionHeaderExtensionLayout({
      catalog: {
        ...EMPTY_SESSION_EXTENSION_CATALOG,
        hasWorkbenchFeatures: true,
        items: richCatalog.items.filter((item) => item.kind !== SessionExtensionKind.ConversationView),
      },
      settings: { ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS, alwaysShowWorkbench: true },
      requestedViewId: BuiltinSessionViewId.Chat,
      headerWidthPx: 900,
      hasDshSession: true,
      language: 'zh',
      t,
    });
    expect(layout.shouldRender).toBe(false);
  });

  test('toggles pins with FIFO eviction at max 2 and falls back to chat for removed views', () => {
    let pinned = togglePinnedSessionView([], 'context');
    expect(pinned).toEqual(['context']);
    pinned = togglePinnedSessionView(pinned, 'trajectory');
    expect(pinned).toEqual(['context', 'trajectory']);
    pinned = togglePinnedSessionView(pinned, 'fleet');
    expect(pinned).toEqual(['trajectory', 'fleet']);
    pinned = togglePinnedSessionView(pinned, 'trajectory');
    expect(pinned).toEqual(['fleet']);
    expect(togglePinnedSessionView(pinned, 'chat')).toEqual(['fleet']);

    expect(resolveEffectiveSessionViewId('fleet', ['context', 'trajectory'])).toBe(BuiltinSessionViewId.Chat);
    expect(resolveEffectiveSessionViewId('context', ['context', 'trajectory'])).toBe('context');
  });

  test('suppresses rendering while hydrating so unpinned built-ins do not backfill missing pinned plugin views', () => {
    const layout = computeSessionHeaderExtensionLayout({
      catalog: EMPTY_SESSION_EXTENSION_CATALOG,
      settings: {
        enabled: true,
        builtinViews: { trajectory: true, stats: true },
        pinnedViewIds: [BuiltinSessionViewId.Trajectory, 'context'],
        alwaysShowWorkbench: false,
      },
      requestedViewId: BuiltinSessionViewId.Chat,
      headerWidthPx: 900,
      hasDshSession: true,
      ready: false,
      language: 'zh',
      t,
    });
    expect(layout.shouldRender).toBe(false);
    expect(layout.visibleViews).toEqual([]);
    expect(layout.canOpenStatsView).toBe(false);
  });
});
