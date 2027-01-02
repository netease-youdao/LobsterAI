import { describe, expect, test } from 'vitest';

import {
  BETTER_SIDEBAR_PREFIX,
  BuiltinSessionViewId,
  DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
  DSH_TRAJECTORY_VIEW,
  DshContextViewId,
  EMPTY_SESSION_EXTENSION_CATALOG,
  RETIRED_STATS_VIEW_ID,
  SESSION_CONTEXT_TAB,
  type SessionExtensionCatalogSnapshot,
  SessionExtensionKind,
  UNATTRIBUTED_HEADER_ACTIONS_ID,
} from '../../../shared/dshEngine/sessionExtensions';
import {
  computeSessionHeaderExtensionLayout,
  resolveEffectiveSessionViewId,
  SessionExtensionLayoutMode,
  sessionSidebarTabs,
  togglePinnedSessionView,
} from './sessionExtensionViewModel';

const dict: Record<string, string> = {
  coworkSessionViewChat: '对话',
  coworkSessionViewTrajectory: '轨迹',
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
    DSH_TRAJECTORY_VIEW,
    {
      id: DshContextViewId.Context,
      kind: SessionExtensionKind.ConversationView,
      label: 'Context',
      localizedLabel: { zh: '上下文', en: 'Context' },
      pluginName: 'dsh-context',
      pluginTitle: { zh: '上下文工具', en: 'Context Tool' },
      builtin: false,
      order: 20,
      verifiedAtRuntime: true,
    },
    {
      id: DshContextViewId.Fleet,
      kind: SessionExtensionKind.ConversationView,
      label: 'Fleet',
      pluginName: 'dsh-context',
      builtin: false,
      order: 30,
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
  test('sidebar registration is independent of the plugin’s conversation view', () => {
    const tab = richCatalog.items.find(item => item.kind === SessionExtensionKind.RightSidebarTab)!;
    const catalog = { ...richCatalog, items: [
      ...richCatalog.items, { ...tab, id: 'unconfirmed', verifiedAtRuntime: false },
      { ...tab, id: BETTER_SIDEBAR_PREFIX + 'git' },
      { ...tab, id: SESSION_CONTEXT_TAB, localizedLabel: { zh: '上下文', en: 'Context' } },
    ] };
    expect(sessionSidebarTabs(catalog, 'zh', t)).toEqual([
      { id: tab.id, title: tab.label }, { id: SESSION_CONTEXT_TAB, title: '上下文' },
    ]);
    expect(sessionSidebarTabs(catalog, 'en', t)).toContainEqual({ id: SESSION_CONTEXT_TAB, title: 'Context' });
    expect(sessionSidebarTabs(EMPTY_SESSION_EXTENSION_CATALOG, 'zh', t)).toEqual([]);
    expect(sessionSidebarTabs({ ...catalog, provisional: true }, 'zh', t)).toEqual([]);
    const onlySidebar = { ...catalog, items: catalog.items.filter(item => item.id === SESSION_CONTEXT_TAB) };
    expect(computeSessionHeaderExtensionLayout({
      catalog: onlySidebar, settings: DEFAULT_DSH_SESSION_EXTENSION_SETTINGS, hasDshSession: true,
      requestedViewId: DshContextViewId.Context, headerWidthPx: 960, language: 'zh', t,
    }).effectiveViewId).toBe(BuiltinSessionViewId.Chat);
  });

  test('only DSH trajectory appears by default, even with old pins or unverified and stale entries', () => {
    const layout = (catalog: SessionExtensionCatalogSnapshot) => computeSessionHeaderExtensionLayout({
      catalog, hasDshSession: true, requestedViewId: DshContextViewId.Context, headerWidthPx: 900, language: 'zh', t,
      settings: { ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS, pinnedViewIds: [DshContextViewId.Context, RETIRED_STATS_VIEW_ID] },
    });
    for (const catalog of [
      EMPTY_SESSION_EXTENSION_CATALOG,
      { ...richCatalog, provisional: true },
      { ...richCatalog, items: [
        { ...DSH_TRAJECTORY_VIEW, id: RETIRED_STATS_VIEW_ID },
        { ...DSH_TRAJECTORY_VIEW, id: DshContextViewId.Context },
        { ...DSH_TRAJECTORY_VIEW, id: DshContextViewId.Fleet, builtin: false, verifiedAtRuntime: false },
      ] },
    ]) {
      expect(layout(catalog)).toMatchObject({
        shouldRender: true, chatLabel: '对话', effectiveViewId: BuiltinSessionViewId.Chat, showOverflowTrigger: false,
        visibleViews: [{ id: BuiltinSessionViewId.Trajectory, label: '轨迹', builtin: true }],
      });
    }
    const registered = layout(richCatalog);
    expect(registered.effectiveViewId).toBe(DshContextViewId.Context);
    expect(registered.allViews.map(v => [v.id, v.builtin])).toEqual([
      [BuiltinSessionViewId.Trajectory, true], [DshContextViewId.Context, false], [DshContextViewId.Fleet, false],
    ]);
    expect(registered.visibleViews[0]).toMatchObject({ label: '上下文', subtitle: '上下文工具', pinned: true });
  });

  test('respects the master switch, a disabled trajectory and sessions without a DSH binding', () => {
    const layout = (enabled: boolean, trajectory: boolean, hasDshSession: boolean) => computeSessionHeaderExtensionLayout({
      catalog: EMPTY_SESSION_EXTENSION_CATALOG, hasDshSession, requestedViewId: BuiltinSessionViewId.Trajectory,
      headerWidthPx: 900, language: 'zh', t,
      settings: { ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS, enabled, builtinViews: { trajectory } },
    });
    expect(layout(false, true, true).shouldRender).toBe(false);
    expect(layout(true, false, true).shouldRender).toBe(false);
    expect(layout(true, true, false).shouldRender).toBe(false);
  });

  test('adapts across wide, medium, and compact breakpoints and temporarily shows an active overflow view', () => {
    const settings = {
      ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS,
      builtinViews: { trajectory: true },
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
      settings: { ...DEFAULT_DSH_SESSION_EXTENSION_SETTINGS, builtinViews: { trajectory: false }, alwaysShowWorkbench: true },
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
        builtinViews: { trajectory: true },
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
  });
});
