import { describe, expect, test } from 'vitest';

import {
  DSH_BASE_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
  DshAdvancedPluginPanel,
  DshHostPhase,
  DshPluginHealth,
  DshPluginPanelKind,
  DshPluginSurface,
  DshPluginUpdateKind,
} from '../../../shared/dshEngine/hostConstants';
import { type DshPluginEntry, sanitizeDshPluginOrder } from '../../services/dshHost';
import {
  applySidebarPanelSuborder,
  buildDshEmbeddedPluginHash,
  buildDshEmbeddedPluginUrl,
  canOpenEmbeddedPluginPanel,
  canOpenInFullDshView,
  currentEmbeddedPanel,
  formatPluginVersion,
  formatRegistryDisplayName,
  getAdvancedPluginPanels,
  getDshPluginPanelKey,
  getSettingsPlugins,
  getSidebarOrderablePlugins,
  getSidebarPluginPanels,
  hasEmbeddablePluginPanel,
  hasPluginIssue,
  isHostPhaseHealthy,
  isWebOnlyOrThemeInspection,
  matchesPluginSearch,
  MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS,
  NPMMIRROR_REGISTRY,
  OFFICIAL_NPM_REGISTRY,
  partitionSidebarPluginPanels,
  pinPluginToSidebarOrder,
  PluginCardStatusTone,
  pluginOwnsPanel,
  RegistryPreset,
  resolveEffectiveRegistryUrl,
  resolveHostPhaseLabelKey,
  resolveInspectProblemMessage,
  resolveMutationErrorMessage,
  resolvePluginCardStatus,
  resolvePluginDisplayDescription,
  resolvePluginDisplayTitle,
  resolvePluginSourceLabelKey,
  resolvePluginSurfaceLabelKey,
  resolveSidebarPluginPlacement,
  SidebarPluginPlacement,
  sortPluginsByDisplayOrder,
} from './pluginViewModel';

const identityT = (key: string) => key;

describe('pluginViewModel', () => {
  test('advanced settings offer only the three built-in configuration pages and match localized searches', () => {
    const labels: Record<string, string> = {
      advancedSettings: '高级设置', subagentPanelTitle: '子智能体', dshAgentLoopTitle: 'Agent 循环', terminalLabel: '终端',
    };
    const panels = (query: string) => getAdvancedPluginPanels(query, key => labels[key]);
    const all = panels('');
    expect(all.map(item => item.panelId)).toEqual([
      DshAdvancedPluginPanel.Subagent, DshAdvancedPluginPanel.AgentLoop, DshAdvancedPluginPanel.Shell,
    ]);
    expect(all.every(item => item.panelKind === DshPluginPanelKind.PluginsItem
      && item.panelModule === `@deepseek-ai/dsh-client-ui-settings-${item.panelId}`)).toBe(true);
    expect(panels('高级')).toEqual(all);
    expect(panels(' 子智能体 ')).toEqual([all[0]]);
    expect(panels('AGENT LOOP')).toEqual([all[1]]);
    expect(panels('终端')).toEqual([all[2]]);
    expect(panels('web-search')).toEqual([]);
    expect(panels('会话标题')).toEqual([]);
  });

  test('settings exclude managed bundles even when pinned and keep disabled user plugins', () => {
    const plugins: DshPluginEntry[] = [
      { name: DSH_BASE_BUNDLE_NAME, specifier: 'bundled', managed: true, enabled: true },
      { name: '@acme/tools', specifier: '^1.0.0', managed: false, enabled: true },
      { name: DSH_HOST_BUNDLE_NAME, specifier: 'file:/app/host', managed: true, enabled: true },
      { name: '@acme/disabled', specifier: '^2.0.0', managed: false, enabled: false },
    ];

    const ordered = getSettingsPlugins(plugins, [DSH_HOST_BUNDLE_NAME, '@acme/disabled']);
    expect(ordered.map(plugin => plugin.name)).toEqual(['@acme/disabled', '@acme/tools']);
    expect(getSettingsPlugins(plugins.filter(plugin => plugin.managed), [])).toEqual([]);
  });

  test('resolves localized titles, descriptions, and core component friendly names', () => {
    const plugin: DshPluginEntry = {
      name: '@acme/demo',
      specifier: '^1.0.0',
      managed: false,
      enabled: true,
      title: { en: 'Demo Tool', zh: '演示工具' },
      description: { en: 'English desc', zh: '中文描述' },
    };

    expect(resolvePluginDisplayTitle(plugin, 'zh', identityT)).toBe('演示工具');
    expect(resolvePluginDisplayTitle(plugin, 'en', identityT)).toBe('Demo Tool');
    expect(resolvePluginDisplayDescription(plugin, 'zh')).toBe('中文描述');
    expect(resolvePluginDisplayDescription(plugin, 'en')).toBe('English desc');

    const coreBundle: DshPluginEntry = {
      name: DSH_HOST_BUNDLE_NAME,
      specifier: 'file:/Users/dev/lobsterai-host',
      managed: true,
      enabled: true,
    };
    expect(resolvePluginDisplayTitle(coreBundle, 'zh', identityT)).toBe('dshPluginsCoreHostBridge');
  });

  test('formats versions and resolves host phase health', () => {
    expect(formatPluginVersion('1.2.3')).toBe('v1.2.3');
    expect(formatPluginVersion('v0.2.2-rc.5')).toBe('v0.2.2-rc.5');
    expect(formatPluginVersion('  ')).toBeNull();

    expect(isHostPhaseHealthy(DshHostPhase.Ready)).toBe(true);
    expect(isHostPhaseHealthy(DshHostPhase.Failed)).toBe(false);
    expect(resolveHostPhaseLabelKey(DshHostPhase.Restarting)).toBe('dshPluginsEngineRestarting');
    expect(resolveHostPhaseLabelKey(DshHostPhase.Failed)).toBe('dshPluginsEngineFailed');
  });

  test('identifies web-only and theme inspection warnings', () => {
    expect(
      isWebOnlyOrThemeInspection({
        ok: true,
        status: 'accepted',
        surface: DshPluginSurface.WebOnly,
        isThemePlugin: false,
      }),
    ).toBe(true);
    expect(
      isWebOnlyOrThemeInspection({
        ok: true,
        status: 'accepted',
        surface: DshPluginSurface.Native,
        isThemePlugin: true,
      }),
    ).toBe(true);
    expect(
      isWebOnlyOrThemeInspection({
        ok: true,
        status: 'accepted',
        surface: DshPluginSurface.Hybrid,
        isThemePlugin: false,
      }),
    ).toBe(false);
    expect(
      isWebOnlyOrThemeInspection({
        ok: true,
        status: 'refused',
        problem: 'not-found',
      }),
    ).toBe(false);
  });

  test('resolves effective registry URL and friendly registry labels', () => {
    expect(
      resolveEffectiveRegistryUrl(RegistryPreset.Auto, '', {
        ok: true,
        fastest: NPMMIRROR_REGISTRY,
      }),
    ).toBe(NPMMIRROR_REGISTRY);
    expect(resolveEffectiveRegistryUrl(RegistryPreset.NpmMirror, '', null)).toBe(NPMMIRROR_REGISTRY);
    expect(resolveEffectiveRegistryUrl(RegistryPreset.Official, '', null)).toBe(OFFICIAL_NPM_REGISTRY);
    expect(resolveEffectiveRegistryUrl(RegistryPreset.Custom, ' https://reg.internal/ ', null)).toBe(
      'https://reg.internal/',
    );

    expect(formatRegistryDisplayName(NPMMIRROR_REGISTRY, identityT)).toBe('dshPluginsRegistryNpmMirror');
    expect(formatRegistryDisplayName(OFFICIAL_NPM_REGISTRY, identityT)).toBe('dshPluginsRegistryOfficial');
    expect(formatRegistryDisplayName('https://npm.corp.example/repo', identityT)).toBe('npm.corp.example');
    expect(formatRegistryDisplayName(null, identityT)).toBe('dshPluginsRegistryDefault');
  });

  test('maps inspect problems and mutation error codes to localized keys', () => {
    expect(
      resolveInspectProblemMessage({ ok: true, status: 'refused', problem: 'already-installed' }, identityT),
    ).toBe('dshPluginsProblemAlreadyInstalled');
    expect(
      resolveInspectProblemMessage({ ok: true, status: 'refused', problem: 'not-a-bundle' }, identityT),
    ).toBe('dshPluginsProblemNotBundle');
    expect(
      resolveMutationErrorMessage({ ok: false, errorCode: 'incompatible-version' }, 'fallback', identityT),
    ).toBe('dshPluginsErrorIncompatible');
    expect(
      resolveMutationErrorMessage({ ok: false, failureKind: 'network' }, 'fallback', identityT),
    ).toBe('dshPluginsProblemNetwork');
    expect(
      resolveMutationErrorMessage({ ok: false, error: 'Custom error text' }, 'fallback', identityT),
    ).toBe('Custom error text');
  });

  test('resolves panelLabel fallback titles and builds sidebar plugin panel entries', () => {
    const plugins: DshPluginEntry[] = [
      {
        name: DSH_HOST_BUNDLE_NAME,
        specifier: 'file:/app/host',
        managed: true,
        enabled: true,
        panelId: 'ignored-managed',
      },
      {
        name: 'dsh-media-desk',
        specifier: '^2.7.2',
        managed: false,
        enabled: true,
        title: { en: 'dsh-media-desk', zh: 'dsh-media-desk' },
        surface: DshPluginSurface.Hybrid,
        isThemePlugin: false,
        panelId: 'media-desk',
        panelLabel: { en: '自媒体工作台', zh: '自媒体工作台' },
      },
      {
        name: 'disabled-panel',
        specifier: '^1.0.0',
        managed: false,
        enabled: false,
        surface: DshPluginSurface.Hybrid,
        isThemePlugin: false,
        panelId: 'disabled-one',
      },
      {
        name: 'web-skin-theme',
        specifier: '^1.0.0',
        managed: false,
        enabled: true,
        surface: DshPluginSurface.WebOnly,
        isThemePlugin: true,
        panelId: 'skin-panel',
      },
      {
        name: 'native-cli-tool',
        specifier: '^1.0.0',
        managed: false,
        enabled: true,
        surface: DshPluginSurface.Native,
        isThemePlugin: false,
      },
    ];

    expect(resolvePluginDisplayTitle(plugins[1], 'zh', identityT)).toBe('自媒体工作台');
    expect(getSidebarPluginPanels(plugins, 'zh', identityT)).toEqual([
      {
        name: 'dsh-media-desk',
        panelId: 'media-desk',
        title: '自媒体工作台',
      },
    ]);
  });

  test('uses runtime labels, order and exact identity including secondary panels', () => {
    const panel = { panelKind: DshPluginPanelKind.Main, panelId: 'first', panelModule: 'ui', sidebar: true };
    const next = { ...panel, panelId: 'next' };
    const a = { name: 'a', specifier: '1', enabled: true, managed: false,
      ...panel, panels: [{ ...panel, label: 'Learn', order: 10 }, { ...next, label: 'Board', order: 11 }] };
    const b = { ...a, name: 'b', panelId: 'early', panels: [{ ...panel, panelId: 'early', order: 1 }] };
    expect(sortPluginsByDisplayOrder([a, b], []).map(p => p.name)).toEqual(['b', 'a']);
    const ordered = sortPluginsByDisplayOrder([b, a], ['a']);
    const items = getSidebarPluginPanels(ordered, 'en', key => key);
    expect(items.map(item => item.title)).toEqual(['Learn', 'Board', 'b']);
    expect(resolveSidebarPluginPlacement(ordered).b).toBe(SidebarPluginPlacement.Overflow);
    const second = items[1];
    expect(pluginOwnsPanel(a, second)).toBe(true);
    expect(pluginOwnsPanel(a, { ...second, panelModule: 'other' })).toBe(false);
    expect(pluginOwnsPanel(a, { ...second, name: 'b' })).toBe(false);
    const url = buildDshEmbeddedPluginUrl('http://127.0.0.1/', { ...second, language: 'zh', theme: 'light' });
    expect(currentEmbeddedPanel(url, url, getDshPluginPanelKey(second))?.get('panelModule')).toBe('ui');
    expect(currentEmbeddedPanel(url, url, getDshPluginPanelKey(panel))).toBeNull();
    const web = { enabled: true, surface: DshPluginSurface.WebOnly };
    expect(canOpenInFullDshView({ ...web, sessionCapabilities: { hasWorkbenchFeatures: true } })).toBe(false);
    expect(canOpenInFullDshView({ ...web, catalogPending: true })).toBe(false);
  });

  test('partitions sidebar plugin panels within the 2-slot budget', () => {
    const panels = [
      { name: 'plugin-a', panelId: 'panel-a', title: 'Plugin A' },
      { name: 'plugin-b', panelId: 'panel-b', title: 'Plugin B' },
      { name: 'plugin-c', panelId: 'panel-c', title: 'Plugin C' },
      { name: 'plugin-d', panelId: 'panel-d', title: 'Plugin D' },
    ];

    expect(MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS).toBe(2);
    expect(partitionSidebarPluginPanels([])).toEqual({
      visiblePanels: [],
      overflowPanels: [],
    });
    expect(partitionSidebarPluginPanels(panels.slice(0, 1))).toEqual({
      visiblePanels: panels.slice(0, 1),
      overflowPanels: [],
    });
    expect(partitionSidebarPluginPanels(panels.slice(0, 2))).toEqual({
      visiblePanels: panels.slice(0, 2),
      overflowPanels: [],
    });
    expect(partitionSidebarPluginPanels(panels.slice(0, 3))).toEqual({
      visiblePanels: panels.slice(0, 1),
      overflowPanels: panels.slice(1, 3),
    });
    expect(partitionSidebarPluginPanels(panels)).toEqual({
      visiblePanels: panels.slice(0, 1),
      overflowPanels: panels.slice(1),
    });
    expect(partitionSidebarPluginPanels(panels.slice(0, 2), 1)).toEqual({
      visiblePanels: [],
      overflowPanels: panels.slice(0, 2),
    });
    expect(partitionSidebarPluginPanels(panels, 0)).toEqual({
      visiblePanels: [],
      overflowPanels: panels,
    });
    expect(partitionSidebarPluginPanels(panels, -3)).toEqual({
      visiblePanels: [],
      overflowPanels: panels,
    });
  });

  test('sanitizes saved plugin order and sorts plugins stably with new entries appended', () => {
    expect(sanitizeDshPluginOrder([' a ', '', 'b', 'a', 123, null, 'c'])).toEqual(['a', 'b', 'c']);
    expect(sanitizeDshPluginOrder('not-an-array')).toEqual([]);

    const plugins: DshPluginEntry[] = [
      { name: 'plugin-a', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'a' },
      { name: 'plugin-b', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'b' },
      { name: 'plugin-c', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'c' },
      { name: 'plugin-d', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'd' },
    ];

    expect(
      sortPluginsByDisplayOrder(plugins, ['plugin-c', 'removed-plugin', 'plugin-a']).map((p) => p.name),
    ).toEqual(['plugin-c', 'plugin-a', 'plugin-b', 'plugin-d']);

    expect(sortPluginsByDisplayOrder(plugins, []).map((p) => p.name)).toEqual([
      'plugin-a',
      'plugin-b',
      'plugin-c',
      'plugin-d',
    ]);
  });

  test('resolves sidebar pinned vs overflow placement ignoring non-panel, theme, disabled, and managed plugins', () => {
    const orderedPlugins: DshPluginEntry[] = [
      { name: 'cli-tool', specifier: '^1.0.0', managed: false, enabled: true },
      { name: 'disabled-panel', specifier: '^1.0.0', managed: false, enabled: false, panelId: 'disabled' },
      { name: 'theme-plugin', specifier: '^1.0.0', managed: false, enabled: true, isThemePlugin: true, panelId: 'theme' },
      { name: 'panel-1', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'p1' },
      { name: 'managed-core', specifier: 'bundled', managed: true, enabled: true, panelId: 'core' },
      { name: 'panel-2', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'p2' },
      { name: 'panel-3', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'p3' },
      { name: 'panel-4', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'p4' },
    ];

    expect(resolveSidebarPluginPlacement(orderedPlugins)).toEqual({
      'panel-1': SidebarPluginPlacement.Pinned,
      'panel-2': SidebarPluginPlacement.Overflow,
      'panel-3': SidebarPluginPlacement.Overflow,
      'panel-4': SidebarPluginPlacement.Overflow,
    });
    expect(resolveSidebarPluginPlacement(orderedPlugins.slice(0, 6))).toEqual({
      'panel-1': SidebarPluginPlacement.Pinned,
      'panel-2': SidebarPluginPlacement.Pinned,
    });
  });

  test('matches ready and draft reports only to the selected embedded panel at this Host', () => {
    const base = 'http://127.0.0.1:4321/';
    const url = base + '#lobster-embed=1&panel=gallery&composer=product';
    const get = (actual?: string, key = 'main:gallery') => currentEmbeddedPanel(actual, base + '?token=example', key);
    expect(get(url)?.get('composer')).toBe('product');
    expect(get(url + '&panelKind=plugins-tab', 'plugins-tab:gallery')).toBeTruthy();
    for (const other of [undefined, 'invalid', base, url + '&full=1', url + '&panelKind=plugins-tab',
      url.replace('4321', '4322'), url.replace('gallery', 'stats'), url.replace('embed=1', 'embed=0')]) {
      expect(get(other)).toBeNull();
    }
  });

  test('builds chromeless embed hashes and URLs preserving auth token query', () => {
    expect(
      buildDshEmbeddedPluginHash({ panelId: 'media-desk', theme: 'dark', language: 'zh' }),
    ).toBe('lobster-embed=1&panel=media-desk&theme=dark&lang=zh');

    expect(
      buildDshEmbeddedPluginHash({
        panelId: 'pocket',
        panelKind: DshPluginPanelKind.SettingsSection,
        theme: 'light',
        language: 'zh',
      }),
    ).toBe('lobster-embed=1&panel=pocket&panelKind=settings-section&theme=light&lang=zh');

    expect(
      buildDshEmbeddedPluginHash({
        panelId: 'dsh-market',
        panelKind: DshPluginPanelKind.PluginsTab,
        theme: 'dark',
        language: 'zh',
      }),
    ).toBe('lobster-embed=1&panel=dsh-market&panelKind=plugins-tab&theme=dark&lang=zh');

    expect(
      buildDshEmbeddedPluginUrl('http://127.0.0.1:4321/?token=abc123', {
        panelId: 'media-desk',
        theme: 'light',
        language: 'en',
      }),
    ).toBe('http://127.0.0.1:4321/?token=abc123#lobster-embed=1&panel=media-desk&theme=light&lang=en');

    expect(
      buildDshEmbeddedPluginUrl('http://127.0.0.1:4321/?token=abc123', {
        panelId: 'pocket',
        panelKind: DshPluginPanelKind.SettingsSection,
        theme: 'dark',
        language: 'zh',
      }),
    ).toBe('http://127.0.0.1:4321/?token=abc123#lobster-embed=1&panel=pocket&panelKind=settings-section&theme=dark&lang=zh');

    expect(
      buildDshEmbeddedPluginUrl('http://127.0.0.1:4321/?token=abc123#old', {
        panelId: 'media-desk',
        theme: 'dark',
        language: 'zh',
        stripQuery: true,
      }),
    ).toBe('http://127.0.0.1:4321/#lobster-embed=1&panel=media-desk&theme=dark&lang=zh');
  });

  test('distinguishes main panels and settings-section panels in sidebar keys and entries', () => {
    const plugins: DshPluginEntry[] = [
      {
        name: 'dsh-pocket',
        specifier: '^2.13.2',
        managed: false,
        enabled: true,
        surface: DshPluginSurface.Hybrid,
        isThemePlugin: false,
        panelId: 'pocket',
        panelKind: DshPluginPanelKind.SettingsSection,
      },
      {
        name: 'dsh-pocket-main',
        specifier: '^1.0.0',
        managed: false,
        enabled: true,
        surface: DshPluginSurface.Hybrid,
        isThemePlugin: false,
        panelId: 'pocket',
        panelKind: DshPluginPanelKind.Main,
      },
    ];

    expect(getDshPluginPanelKey({ panelId: 'pocket' })).toBe('main:pocket');
    expect(
      getDshPluginPanelKey({ panelId: 'pocket', panelKind: DshPluginPanelKind.SettingsSection }),
    ).toBe('settings-section:pocket');
    expect(
      getDshPluginPanelKey({ panelId: 'dsh-market', panelKind: DshPluginPanelKind.PluginsTab }),
    ).toBe('plugins-tab:dsh-market');

    expect(getSidebarPluginPanels(plugins, 'zh', identityT)).toEqual([
      {
        name: 'dsh-pocket',
        panelId: 'pocket',
        panelKind: DshPluginPanelKind.SettingsSection,
        title: 'dsh-pocket',
      },
      {
        name: 'dsh-pocket-main',
        panelId: 'pocket',
        panelKind: DshPluginPanelKind.Main,
        title: 'dsh-pocket-main',
      },
    ]);
    expect(resolveSidebarPluginPlacement(plugins)).toEqual({
      'dsh-pocket': SidebarPluginPlacement.Pinned,
      'dsh-pocket-main': SidebarPluginPlacement.Pinned,
    });
  });

  test('computes embedded panel vs full DSH view actions accurately across plugin surfaces', () => {
    const marketHybrid: DshPluginEntry = {
      name: 'dshmarket',
      specifier: '^1.85.1',
      managed: false,
      enabled: true,
      surface: DshPluginSurface.Hybrid,
      isThemePlugin: false,
      panelId: 'dsh-market',
      panelKind: DshPluginPanelKind.Main,
    };
    const webOnlyPanel: DshPluginEntry = {
      name: 'dsh-catalog-tab',
      specifier: '^1.0.0',
      managed: false,
      enabled: true,
      surface: DshPluginSurface.WebOnly,
      isThemePlugin: false,
      panelId: 'catalog-tab',
      panelKind: DshPluginPanelKind.PluginsTab,
    };
    const whaleOverlay: DshPluginEntry = {
      name: 'dsh-plugin-whale-pet',
      specifier: '^0.2.9',
      managed: false,
      enabled: true,
      surface: DshPluginSurface.WebOnly,
      isThemePlugin: false,
    };
    const webTheme: DshPluginEntry = {
      name: 'dsh-sakura',
      specifier: '^1.0.0',
      managed: false,
      enabled: true,
      surface: DshPluginSurface.WebOnly,
      isThemePlugin: true,
    };
    const disabledOverlay: DshPluginEntry = {
      ...whaleOverlay,
      enabled: false,
    };

    expect(hasEmbeddablePluginPanel(marketHybrid)).toBe(true);
    expect(canOpenEmbeddedPluginPanel(marketHybrid)).toBe(true);
    expect(canOpenInFullDshView(marketHybrid)).toBe(false);

    const sessionPlugin = { ...marketHybrid, name: '@zseven-w/dsh-openpencil', panelId: undefined };
    expect(canOpenEmbeddedPluginPanel(sessionPlugin)).toBe(false);
    expect(canOpenInFullDshView(sessionPlugin)).toBe(true);
    expect(canOpenInFullDshView({ ...sessionPlugin, enabled: false })).toBe(false);
    expect(canOpenInFullDshView({ ...sessionPlugin, surface: DshPluginSurface.Native })).toBe(false);

    expect(hasEmbeddablePluginPanel(webOnlyPanel)).toBe(true);
    expect(canOpenEmbeddedPluginPanel(webOnlyPanel)).toBe(true);
    expect(canOpenInFullDshView(webOnlyPanel)).toBe(false);

    expect(hasEmbeddablePluginPanel(whaleOverlay)).toBe(false);
    expect(canOpenEmbeddedPluginPanel(whaleOverlay)).toBe(false);
    expect(canOpenInFullDshView(whaleOverlay)).toBe(true);

    expect(hasEmbeddablePluginPanel(webTheme)).toBe(false);
    expect(canOpenEmbeddedPluginPanel(webTheme)).toBe(false);
    expect(canOpenInFullDshView(webTheme)).toBe(true);

    expect(canOpenEmbeddedPluginPanel(disabledOverlay)).toBe(false);
    expect(canOpenInFullDshView(disabledOverlay)).toBe(false);
    expect(canOpenEmbeddedPluginPanel({ ...marketHybrid, health: DshPluginHealth.Failed })).toBe(false);
    expect(canOpenEmbeddedPluginPanel({ ...marketHybrid, health: DshPluginHealth.Partial })).toBe(true);
  });

  test('pins a plugin to the front and reorders sidebar-eligible subset without moving other slots', () => {
    expect(pinPluginToSidebarOrder(['cli', 'p1', 'p2', 'p3'], 'p3')).toEqual(['p3', 'cli', 'p1', 'p2']);
    expect(pinPluginToSidebarOrder(['p1', 'p2'], 'p1')).toEqual(['p1', 'p2']);
    expect(pinPluginToSidebarOrder(['p1', 'p2'], 'missing')).toEqual(['p1', 'p2']);

    expect(
      applySidebarPanelSuborder(['cli', 'p1', 'disabled', 'p2', 'p3'], ['p3', 'p1', 'p2']),
    ).toEqual(['cli', 'p3', 'disabled', 'p1', 'p2']);
    expect(applySidebarPanelSuborder(['cli', 'p1'], ['p1'])).toEqual(['cli', 'p1']);
  });

  test('returns sidebar-orderable plugins matching placement rules', () => {
    const ordered: DshPluginEntry[] = [
      { name: 'cli', specifier: '^1.0.0', managed: false, enabled: true },
      { name: 'p1', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'a' },
      { name: 'p1-dup', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'a' },
      { name: 'off', specifier: '^1.0.0', managed: false, enabled: false, panelId: 'b' },
      { name: 'p2', specifier: '^1.0.0', managed: false, enabled: true, panelId: 'c' },
    ];
    expect(getSidebarOrderablePlugins(ordered).map((p) => p.name)).toEqual(['p1', 'p2']);
  });

  test('detects issues, collapses card status badges to one highest-priority signal, and resolves labels', () => {
    const base = {
      pendingRestart: false,
      checkFailed: false,
      hasBlockedNewer: false,
      hasIncompatibleStable: false,
      showWebOnlyBadge: false,
      hasSidebarOverflow: false,
    };

    expect(hasPluginIssue({ health: DshPluginHealth.Running })).toBe(false);
    expect(hasPluginIssue({ health: DshPluginHealth.Failed })).toBe(true);
    expect(hasPluginIssue({ health: DshPluginHealth.Partial })).toBe(true);
    expect(hasPluginIssue({ errorCode: 'ERR_LOAD' })).toBe(true);
    expect(hasPluginIssue({ errorMessage: 'boom' })).toBe(true);

    // Failed + errorCode + pinned collapses into one danger badge.
    expect(resolvePluginCardStatus({
      ...base,
      plugin: { health: DshPluginHealth.Failed, errorCode: 'ERR_LOAD' },
      hasSidebarOverflow: true,
      sidebarPlacement: SidebarPluginPlacement.Pinned,
    })).toEqual({ tone: PluginCardStatusTone.Danger, labelKey: 'dshPluginHealth_failed' });

    // Running plugin in overflow stays silent at rest.
    expect(resolvePluginCardStatus({
      ...base,
      plugin: { health: DshPluginHealth.Running },
      hasSidebarOverflow: true,
      sidebarPlacement: SidebarPluginPlacement.Overflow,
    })).toBeNull();

    // Pinned plugin shows single primary badge when overflowing.
    expect(resolvePluginCardStatus({
      ...base,
      plugin: { health: DshPluginHealth.Running },
      hasSidebarOverflow: true,
      sidebarPlacement: SidebarPluginPlacement.Pinned,
    })).toEqual({
      tone: PluginCardStatusTone.Primary,
      labelKey: 'dshPluginsSidebarPinnedBadge',
      tooltipKey: 'dshPluginsSidebarPinnedTooltip',
    });

    // Pending restart overrides blocked newer / starting.
    expect(resolvePluginCardStatus({
      ...base,
      plugin: { health: DshPluginHealth.Starting },
      pendingRestart: true,
      hasBlockedNewer: true,
    })).toEqual({ tone: PluginCardStatusTone.Warning, labelKey: 'dshPluginsBadgePendingRestart' });

    expect(resolvePluginSourceLabelKey({ official: true, specifier: '^1.0.0' })).toBe('official');
    expect(resolvePluginSourceLabelKey({ update: DshPluginUpdateKind.Registry, specifier: '^1.0.0' })).toBe('dshPluginsSourceNpmShort');
    expect(resolvePluginSourceLabelKey({ update: DshPluginUpdateKind.Git, specifier: 'github:a/b' })).toBe('dshPluginsSourceGitShort');
    expect(resolvePluginSourceLabelKey({ specifier: 'file:/tmp/p' })).toBe('dshPluginsSourceLocalShort');
    expect(resolvePluginSourceLabelKey({ specifier: 'custom-spec' })).toBe('dshPluginsSourceCustomShort');

    expect(resolvePluginSurfaceLabelKey({ isThemePlugin: true })).toBe('dshPluginsBadgeWebTheme');
    expect(resolvePluginSurfaceLabelKey({ panelId: 'main' })).toBe('dshPluginsSurfaceHybrid');
    expect(resolvePluginSurfaceLabelKey({ surface: DshPluginSurface.WebOnly })).toBe('dshPluginsBadgeWebOnly');
    expect(resolvePluginSurfaceLabelKey({ surface: DshPluginSurface.Native })).toBe('dshPluginsSurfaceNative');

    expect(matchesPluginSearch({ name: 'dsh-media-desk' }, '', '自媒体工作台')).toBe(true);
    expect(matchesPluginSearch({ name: 'dsh-media-desk' }, 'MEDIA', '自媒体工作台')).toBe(true);
    expect(matchesPluginSearch({ name: 'dsh-media-desk' }, '口播', '自媒体工作台', '一键生成口播脚本')).toBe(true);
    expect(matchesPluginSearch({ name: 'dsh-media-desk' }, 'pocket', '自媒体工作台', '一键生成口播脚本')).toBe(false);
  });
});
