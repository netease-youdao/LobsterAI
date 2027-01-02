import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as vm from 'vm';

import { buildDshSessionViewHash, buildDshSessionViewTargetKey } from '../src/renderer/components/cowork/sessionObservability';
import { buildDshEmbeddedPluginHash, getAdvancedPluginPanels } from '../src/renderer/components/dsh/pluginViewModel';
import { DshPluginPanelKind } from '../src/shared/dshEngine/hostConstants';
import { BuiltinSessionViewId, DshContextViewId } from '../src/shared/dshEngine/sessionExtensions';
import { WorkbenchIpc } from '../src/shared/dshEngine/workbench';

const EMBED_SHELL_CLIENT_PATH = path.resolve(
  __dirname,
  '..',
  'dsh-bundles',
  'lobsterai-host',
  'plugins',
  'embed-shell',
  'client.js',
);

interface MockSettingsState {
  open: boolean;
  activeId: string | undefined;
}

function createMockSettingsStore() {
  let snapshot: MockSettingsState = { open: false, activeId: undefined };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const instance = {
    getSnapshot: () => snapshot,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    actions: {
      open: vi.fn(() => {
        snapshot = { ...snapshot, open: true };
        notify();
      }),
      close: vi.fn(() => {
        snapshot = { open: false, activeId: undefined };
        notify();
      }),
      select: vi.fn((id: string) => {
        snapshot = { ...snapshot, activeId: id };
        notify();
      }),
      openSection: vi.fn((id: string) => {
        snapshot = { open: true, activeId: id };
        notify();
      }),
    },
  };
  return {
    handle: { create: () => instance },
    instance,
  };
}

interface MockPluginsNavState {
  tab: string;
  view: { kind: string; name?: string; returnTab?: string };
}

function createMockPluginsNavigationStore() {
  let snapshot: MockPluginsNavState = { tab: 'installed', view: { kind: 'list' } };
  const instance = {
    getSnapshot: () => snapshot,
    actions: {
      setTab: vi.fn((tab: string) => {
        snapshot = { ...snapshot, tab };
      }),
      setView: vi.fn((view: { kind: string; name?: string; returnTab?: string }) => {
        snapshot = { ...snapshot, view };
      }),
    },
  };
  return {
    handle: { create: () => instance },
    instance,
  };
}

function createEmbedShellHarness(initialHash: string) {
  const storage = new Map<string, string>();
  const hashListeners = new Set<() => void>();
  const slotEntries = new Map<string, Array<Record<string, unknown>>>();
  const slotListeners = new Map<string, Set<() => void>>();
  let activeMainPanelId: string | null = null;
  let effectCleanup: (() => void) | undefined;
  const services: Record<string, unknown> = {};
  const injectionCleanups: Array<() => void> = [];
  const stores = new Map<unknown, { instances: Map<string, unknown> }>();
  const mounted = { sessionId: '', phase: 'active' };

  const styleNodes = new Map<string, { id: string; textContent: string; parentNode: unknown }>();
  const dataset: Record<string, string | undefined> = {};
  const head = {
    appendChild: vi.fn((node: { id: string; textContent: string; parentNode: unknown }) => {
      node.parentNode = head;
      styleNodes.set(node.id, node);
    }),
    removeChild: vi.fn((node: { id: string; parentNode: unknown }) => {
      styleNodes.delete(node.id);
      node.parentNode = null;
    }),
  };

  const mockDocument = {
    querySelector: () => mounted.sessionId ? {
      getAttribute: (key: string) => key === 'data-conversation-session' ? mounted.sessionId : mounted.phase,
    } : null,
    head,
    documentElement: {
      dataset,
      appendChild: head.appendChild,
    },
    getElementById: (id: string) => styleNodes.get(id) ?? null,
    createElement: () => ({ id: '', textContent: '', parentNode: null }),
  };

  const mockWindow = {
    location: { hash: initialHash, origin: 'http://127.0.0.1:8011' },
    postMessage: vi.fn(),
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    },
    addEventListener: (event: string, listener: () => void) => {
      if (event === 'hashchange') hashListeners.add(listener);
    },
    removeEventListener: (event: string, listener: () => void) => {
      if (event === 'hashchange') hashListeners.delete(listener);
    },
    setTimeout,
    clearTimeout,
  };

  let loadedModule: {
    inject: string[];
    apply: (ctx: Record<string, unknown>) => void;
  } | null = null;

  const sandbox = {
    window: {
      ...mockWindow,
      __ModuleLoader__: {
        load: ({ factory }: { id: string; factory: () => typeof loadedModule }) => {
          loadedModule = factory();
        },
      },
    },
    document: mockDocument,
    performance,
    URLSearchParams,
  };
  vm.runInNewContext(fs.readFileSync(EMBED_SHELL_CLIENT_PATH, 'utf8'), sandbox);
  if (!loadedModule) {
    throw new Error('Failed to load embed-shell client module');
  }

  const selectPanel = vi.fn((key: string | null) => {
    activeMainPanelId = key;
  });

  const ctx = {
    inject: (keys: string[], callback: (ctx: Record<string, unknown>) => () => void) => {
      if (keys.every((key) => services[key])) injectionCleanups.push(callback(services));
    },
    slots: {
      _stores: stores,
      inject: vi.fn(),
      entriesOfSlot: (name: string) => slotEntries.get(name) ?? [],
      entries: (name: string) => slotEntries.get(name) ?? [],
      subscribe: (name: string, fn: () => void) => {
        let listeners = slotListeners.get(name);
        if (!listeners) {
          listeners = new Set();
          slotListeners.set(name, listeners);
        }
        listeners.add(fn);
        return () => {
          listeners!.delete(fn);
        };
      },
    },
    layout: {
      panelInfo: {
        getSnapshot: () => ({ activePanelId: activeMainPanelId }),
      },
      selectPanel,
    },
    effect: (fn: () => (() => void) | void) => {
      const cleanup = fn();
      if (typeof cleanup === 'function') {
        effectCleanup = cleanup;
      }
      return () => {
        effectCleanup?.();
      };
    },
  };

  return {
    apply: () => loadedModule!.apply(ctx),
    postMessage: mockWindow.postMessage,
    origin: mockWindow.location.origin,
    services,
    mounted,
    stores,
    setSlotEntries: (slotName: string, entries: Array<Record<string, unknown>>) => {
      slotEntries.set(slotName, entries);
      const listeners = slotListeners.get(slotName);
      if (listeners) {
        for (const listener of [...listeners]) {
          listener();
        }
      }
    },
    setHash: (nextHash: string) => {
      sandbox.window.location.hash = nextHash;
      for (const listener of [...hashListeners]) {
        listener();
      }
    },
    cleanup: () => {
      effectCleanup?.();
      injectionCleanups.forEach((dispose) => dispose());
    },
    dataset,
    expire: () => vi.advanceTimersByTime(4000),
    selectPanel,
    getStyleText: () => styleNodes.get('lobsterai-dsh-embed-shell-style')?.textContent ?? '',
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('lobster-embed-shell client.js', () => {
  test('hands only unscoped template text to the product composer and restores the native method', () => {
    const hash = '#lobster-embed=1&panel=gallery&composer=product';
    const harness = createEmbedShellHarness(hash);
    const startSession = vi.fn((_id: string | undefined, _options: Record<string, string>) => 'native');
    const workspace = { startSession };
    Object.assign(harness.services, { uiWorkspace: workspace, sidebarRight: {} });
    harness.setSlotEntries('main', [{ options: { key: 'gallery' } }]);
    harness.apply();
    const prompt = '/template notes';
    workspace.startSession(undefined, { prompt });
    expect(startSession).not.toHaveBeenCalled();
    expect(harness.postMessage).toHaveBeenCalledWith({
      type: WorkbenchIpc.EmbeddedDraft, panel: 'gallery', draft: prompt,
    }, harness.origin);
    expect(workspace.startSession('existing', { prompt })).toBe('native');
    expect(workspace.startSession(undefined, { prompt, workingDirectory: '/tmp' })).toBe('native');
    harness.setHash(hash + '&full=1');
    expect(workspace.startSession(undefined, { prompt })).toBe('native');
    expect(startSession.mock.contexts.every(receiver => receiver === workspace)).toBe(true);
    expect(harness.postMessage.mock.calls.filter(([msg]) => msg.type === WorkbenchIpc.EmbeddedDraft)).toHaveLength(1);
    harness.cleanup();
    expect(workspace.startSession).toBe(startSession);
  });

  test('honors a target set after startup and installs the draft bridge only once', () => {
    const harness = createEmbedShellHarness('');
    const original = vi.fn((_id: undefined, _options: { prompt: string }) => 'native');
    const workspace = { startSession: original };
    Object.assign(harness.services, { uiWorkspace: workspace, sidebarRight: {} });
    harness.setSlotEntries('main', [{ options: { key: 'gallery' } }, { options: { key: 'stats' } }]);
    harness.apply();
    harness.setHash('#panel=gallery');
    harness.setHash('#lobster-embed=0&panel=gallery');
    expect(harness.getStyleText()).toBe('');
    expect(harness.selectPanel).not.toHaveBeenCalled();
    expect(workspace.startSession).toBe(original);
    harness.setHash('#lobster-embed=1&panel=gallery&composer=product');
    expect(harness.dataset.lobsterEmbedReady).toBe('true');
    expect(harness.dataset.lobsterEmbedTarget).toBe('main:gallery');
    const bridge = workspace.startSession;
    expect(bridge).not.toBe(original);
    harness.setHash('#lobster-embed=1&panel=stats&composer=product');
    expect(harness.dataset.lobsterEmbedTarget).toBe('main:stats');
    expect(workspace.startSession).toBe(bridge);
    workspace.startSession(undefined, { prompt: '/template' });
    expect(harness.postMessage).toHaveBeenCalledWith({
      type: WorkbenchIpc.EmbeddedDraft, panel: 'stats', draft: '/template',
    }, harness.origin);
    expect(original).not.toHaveBeenCalled();
    harness.cleanup();
    expect(workspace.startSession).toBe(original);
  });

  test('stops waiting for a late guest target when the page is disposed', () => {
    const harness = createEmbedShellHarness('');
    harness.setSlotEntries('main', [{ options: { key: 'gallery' } }]);
    harness.apply();
    harness.cleanup();
    harness.setHash('#lobster-embed=1&panel=gallery');
    expect(harness.selectPanel).not.toHaveBeenCalled();
    expect(harness.getStyleText()).toBe('');
  });

  test('reports a missing target and accepts a late registration', () => {
    const harness = createEmbedShellHarness('#lobster-embed=1&panel=late');
    harness.apply();
    harness.expire();
    expect(harness.dataset.lobsterEmbedReady).toBe('missing');
    expect(harness.dataset.lobsterEmbedTarget).toBeUndefined();
    harness.setSlotEntries('main', [{ options: { key: 'late' } }]);
    expect(harness.dataset.lobsterEmbedTarget).toBe('main:late');
    expect(harness.dataset.lobsterEmbedReady).toBe('true');
    harness.cleanup();
  });

  test('expands without reselecting a panel or reloading its draft', () => {
    const hash = '#lobster-embed=1&panel=gallery';
    const harness = createEmbedShellHarness(hash);
    harness.setSlotEntries('main', [{ options: { key: 'gallery' } }]);
    harness.apply();
    harness.setHash(hash + '&full=1');
    expect(harness.dataset.lobsterEmbed).toBeUndefined();
    harness.setSlotEntries('main', [{ options: { key: 'gallery' } }]);
    expect(harness.selectPanel).toHaveBeenCalledTimes(1);
    harness.setHash(hash);
    expect(harness.dataset.lobsterEmbedReady).toBe('true');
    expect(harness.dataset.lobsterEmbed).toBe('true');
    harness.cleanup();
  });

  test('opens a settings.section plugin once sidebar.settings and settings.section register and keeps it open', () => {
    const harness = createEmbedShellHarness(
      '#lobster-embed=1&panel=pocket&panelKind=settings-section&theme=light&lang=zh',
    );
    const settingsShell = createMockSettingsStore();

    harness.apply();
    expect(harness.dataset.lobsterEmbed).toBe('true');
    expect(harness.dataset.lobsterEmbedMode).toBe('settings');
    expect(harness.dataset.lobsterEmbedReady).toBe('false');
    expect(harness.getStyleText()).toContain('[data-shortcut-modal="settings"]');

    // Register sidebar.settings first; section is not yet mounted so it stays waiting.
    harness.setSlotEntries('sidebar.settings', [{ store: settingsShell.handle }]);
    expect(settingsShell.instance.actions.openSection).not.toHaveBeenCalled();
    expect(harness.dataset.lobsterEmbedReady).toBe('false');

    // Register settings.section (`dsh-pocket`); embed shell opens it immediately.
    harness.setSlotEntries('settings.section', [
      { options: { id: 'general' } },
      { options: { id: 'pocket' } },
    ]);
    expect(settingsShell.instance.actions.openSection).toHaveBeenCalledWith('pocket');
    expect(settingsShell.instance.getSnapshot()).toEqual({ open: true, activeId: 'pocket' });
    expect(harness.dataset.lobsterEmbedReady).toBe('true');

    // If Escape or a modal close handler closes SettingsPanel, the guard re-opens `pocket`.
    settingsShell.instance.actions.close();
    expect(settingsShell.instance.getSnapshot()).toEqual({ open: true, activeId: 'pocket' });

    harness.cleanup();
    expect(harness.dataset.lobsterEmbed).toBeUndefined();
    expect(harness.dataset.lobsterEmbedMode).toBeUndefined();
  });

  test('switches cleanly between settings-section and main panels via hashchange in the same webview', () => {
    const harness = createEmbedShellHarness(
      '#lobster-embed=1&panel=pocket&panelKind=settings-section&theme=dark&lang=zh',
    );
    const settingsShell = createMockSettingsStore();
    harness.setSlotEntries('sidebar.settings', [{ store: settingsShell.handle }]);
    harness.setSlotEntries('settings.section', [{ options: { id: 'pocket' } }]);
    harness.setSlotEntries('main', [{ options: { key: 'media-desk' } }]);

    harness.apply();
    expect(harness.dataset.lobsterEmbedMode).toBe('settings');
    expect(settingsShell.instance.getSnapshot()).toEqual({ open: true, activeId: 'pocket' });

    // Switch to a main panel (`media-desk`): closes settings shell and selects main panel.
    harness.setHash('#lobster-embed=1&panel=media-desk&theme=dark&lang=zh');
    expect(harness.dataset.lobsterEmbedMode).toBe('main');
    expect(settingsShell.instance.getSnapshot()).toEqual({ open: false, activeId: undefined });
    expect(harness.selectPanel).toHaveBeenCalledWith('media-desk');
    expect(harness.dataset.lobsterEmbedReady).toBe('true');

    // A similar package name is not the registered settings id.
    harness.setHash('#lobster-embed=1&panel=dsh-pocket&panelKind=settings-section&theme=dark&lang=zh');
    expect(settingsShell.instance.getSnapshot().open).toBe(false);
    harness.setHash('#lobster-embed=1&panel=pocket&panelKind=settings-section&theme=dark&lang=zh');
    expect(harness.dataset.lobsterEmbedMode).toBe('settings');
    expect(settingsShell.instance.getSnapshot()).toEqual({ open: true, activeId: 'pocket' });
    expect(harness.dataset.lobsterEmbedReady).toBe('true');

    harness.cleanup();
  });

  test('navigates only the three official settings forms inside the DSH plugin manager', () => {
    const panels = getAdvancedPluginPanels('', key => key);
    const hash = (panel: typeof panels[number]) =>
      '#' + buildDshEmbeddedPluginHash({ ...panel, theme: 'light', language: 'zh' });
    const harness = createEmbedShellHarness(hash(panels[0]));
    const nav = createMockPluginsNavigationStore();
    const manager = { options: { key: 'plugins' }, store: nav.handle, module: '@deepseek-ai/dsh-client-ui-plugin-manager' };
    const forms = panels.map(panel => ({ options: { id: panel.panelId }, module: panel.panelModule }));
    harness.apply();
    harness.setSlotEntries('main', [{ ...manager, module: 'other' }]);
    harness.setSlotEntries('plugins.item', forms);
    expect(harness.selectPanel).not.toHaveBeenCalled();
    harness.setSlotEntries('plugins.item', [{ ...forms[0], module: 'other' }]);
    harness.setSlotEntries('main', [manager]);
    expect(harness.selectPanel).not.toHaveBeenCalled();
    harness.setSlotEntries('plugins.item', forms);
    for (const panel of panels) {
      harness.setHash(hash(panel));
      expect(harness.dataset.lobsterEmbedMode).toBe(DshPluginPanelKind.PluginsItem);
      expect(harness.dataset.lobsterEmbedReady).toBe('true');
      expect(nav.instance.getSnapshot().view).toEqual({ kind: 'item', id: panel.panelId });
    }
    expect(harness.selectPanel).toHaveBeenCalledTimes(1);
    expect(nav.instance.actions.setView).toHaveBeenCalledTimes(3);
    harness.setSlotEntries('plugins.item', [{ options: { id: 'extra' }, module: '@deepseek-ai/dsh-client-ui-settings-extra' }]);
    harness.setHash('#lobster-embed=1&panel=extra&panelKind=plugins-item&panelModule=@deepseek-ai/dsh-client-ui-settings-extra');
    expect(harness.dataset.lobsterEmbedReady).toBe('false');
    expect(nav.instance.actions.setView).toHaveBeenCalledTimes(3);
    harness.cleanup();
  });

  test('opens a plugins.tab plugin chromelessly and preserves open package details', () => {
    const harness = createEmbedShellHarness(
      '#lobster-embed=1&panel=dsh-market&panelKind=plugins-tab&theme=light&lang=zh',
    );
    const pluginsNav = createMockPluginsNavigationStore();

    harness.apply();
    expect(harness.dataset.lobsterEmbedMode).toBe('plugins-tab');
    expect(harness.dataset.lobsterEmbedReady).toBe('false');
    expect(harness.getStyleText()).toContain('[data-plugin-bar]');

    // Mount built-in `plugins` main panel first; wait until target `plugins.tab` registers.
    harness.setSlotEntries('main', [{ options: { key: 'plugins' }, store: pluginsNav.handle }]);
    expect(harness.selectPanel).not.toHaveBeenCalled();
    expect(harness.dataset.lobsterEmbedReady).toBe('false');

    // Mount `plugins.tab` entry (`dsh-market`).
    harness.setSlotEntries('plugins.tab', [{ options: { id: 'dsh-market' } }]);
    expect(harness.selectPanel).toHaveBeenCalledWith('plugins');
    expect(pluginsNav.instance.actions.setTab).toHaveBeenCalledWith('dsh-market');
    expect(pluginsNav.instance.getSnapshot()).toEqual({ tab: 'dsh-market', view: { kind: 'list' } });
    expect(harness.dataset.lobsterEmbedMode).toBe('plugins-tab');
    expect(harness.dataset.lobsterEmbedReady).toBe('true');

    // If user clicks into a package detail opened from `dsh-market`, unrelated slot updates preserve it.
    pluginsNav.instance.actions.setTab('installed');
    pluginsNav.instance.actions.setView({ kind: 'package', name: 'dsh-context', returnTab: 'dsh-market' });
    pluginsNav.instance.actions.setTab.mockClear();
    pluginsNav.instance.actions.setView.mockClear();

    harness.setSlotEntries('plugins.tab', [
      { options: { id: 'dsh-market' } },
      { options: { id: 'discover' } },
    ]);
    expect(pluginsNav.instance.actions.setTab).not.toHaveBeenCalled();
    expect(pluginsNav.instance.actions.setView).not.toHaveBeenCalled();

    harness.cleanup();
  });

  test('requires an exact entry in the requested slot even when another plugin uses the same id', () => {
    const harness = createEmbedShellHarness('#lobster-embed=1&panel=board&panelModule=example');
    harness.setSlotEntries('main', [{ module: 'example-pro', options: { key: 'board' } }]);
    harness.apply();
    expect(harness.selectPanel).not.toHaveBeenCalledWith('board');
    harness.setSlotEntries('main', [{ module: 'example', options: { key: 'board' } }]);
    expect(harness.selectPanel).toHaveBeenCalledWith('board');
    expect(harness.dataset.lobsterEmbedTarget).toBe('main:board|example');
    harness.cleanup();
  });

  test('only opens a plugins.tab with its registered kind', () => {
    const harness = createEmbedShellHarness(
      '#lobster-embed=1&panel=dsh-market&theme=dark&lang=zh',
    );
    const pluginsNav = createMockPluginsNavigationStore();

    harness.setSlotEntries('main', [{ options: { key: 'plugins' }, store: pluginsNav.handle }]);
    harness.setSlotEntries('plugins.tab', [{ options: { id: 'dsh-market' } }]);

    harness.apply();
    expect(harness.selectPanel).not.toHaveBeenCalledWith('plugins');
    harness.setHash('#lobster-embed=1&panel=dsh-market&panelKind=plugins-tab&theme=dark&lang=zh');
    expect(harness.selectPanel).toHaveBeenCalledWith('plugins');
    expect(pluginsNav.instance.getSnapshot()).toEqual({ tab: 'dsh-market', view: { kind: 'list' } });
    expect(harness.dataset.lobsterEmbedMode).toBe('plugins-tab');
    expect(harness.dataset.lobsterEmbedReady).toBe('true');

    // Switching via hashchange to a dedicated main panel exits plugins-tab mode cleanly.
    harness.setSlotEntries('main', [
      { options: { key: 'plugins' }, store: pluginsNav.handle },
      { options: { key: 'media-desk' } },
    ]);
    // Still steady on dsh-market while hash has not changed.
    expect(harness.dataset.lobsterEmbedMode).toBe('plugins-tab');

    harness.setHash('#lobster-embed=1&panel=media-desk&theme=dark&lang=zh');
    expect(harness.dataset.lobsterEmbedMode).toBe('main');
    expect(harness.selectPanel).toHaveBeenCalledWith('media-desk');
    expect(harness.dataset.lobsterEmbedReady).toBe('true');

    harness.cleanup();
  });
});

const sessionId = 'sess-1';
const { Chat, Trajectory } = BuiltinSessionViewId;
const { Context, Fleet } = DshContextViewId;
const customView = 'CustomView';
const Phase = { Pending: 'pending', Ready: 'ready', Settling: 'settling', Active: 'active' } as const;
const sessionHash = (view: string, id = sessionId) =>
  `#${buildDshSessionViewHash({ sessionId: id, view, theme: 'light', language: 'zh' })}`;

function createSessionHarness(view: string = Trajectory, prewarm = false) {
  const shell = createEmbedShellHarness(sessionHash(view) + (prewarm ? '&prewarm=1' : ''));
  const entry = { id: sessionId, retainedBy: { mainView: 0 } };
  const catalog = { phase: Phase.Ready as string, byId: { [sessionId]: entry } as Record<string, typeof entry> };
  const workspaces = { phase: Phase.Ready as string, archivedSessionIds: [] as string[] };
  const listeners = new Set<() => void>();
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };
  const notify = () => [...listeners].forEach((fn) => fn());
  const refresh = vi.fn(async () => {});
  const openSession = vi.fn((id: string) => { shell.mounted.sessionId = id; });
  const subagentAddress = vi.fn((): unknown => undefined);
  const settings = { enabled: true, status: Phase.Ready as string, writable: true };
  const settingsListeners = new Set<() => void>();
  const notifySettings = () => [...settingsListeners].forEach((fn) => fn());
  const setEnabled = vi.fn(async () => {});
  const ensure = vi.fn(async () => {});
  const store = { view: Chat as string };
  const handle = {};
  shell.stores.set(handle, { instances: new Map([[sessionId, {
    getSnapshot: () => store,
    actions: { setView: (id: string) => { store.view = id; } },
  }]]) });
  shell.setSlotEntries('conversation.session', [{ store: handle }]);
  const registerViews = (...ids: string[]) => shell.setSlotEntries(
    'conversation.view', ids.map((id) => ({ options: { id } })),
  );
  registerViews(Chat, Trajectory, Context, Fleet);
  Object.assign(shell.services, {
    sessions: {
      list: { getSnapshot: () => catalog, subscribe },
      binding: () => undefined,
      subagentAddress,
      refresh,
    },
    workspaces: { list: { getSnapshot: () => workspaces, subscribe } },
    uiWorkspace: { openSession },
    configForms: {
      developerTools: { enabled: { getSnapshot: () => settings.enabled }, setEnabled },
      get: () => ({
        getSnapshot: () => settings,
        subscribe: (fn: () => void) => {
          settingsListeners.add(fn);
          return () => settingsListeners.delete(fn);
        },
      }),
      describe: () => ({ getSnapshot: () => ({ status: 'idle' }), ensure }),
    },
  });
  return {
    ...shell, catalog, entry, workspaces, notify, listeners, refresh, openSession, subagentAddress,
    settings, settingsListeners, notifySettings, setEnabled, ensure, store, registerViews,
  };
}

describe('session view navigation', () => {
  test.each([Trajectory, Context, Fleet])('prepares %s without selecting or changing preferences until activated', view => {
    const h = createSessionHarness(view, true);
    h.settings.enabled = false;
    h.apply();
    h.notify();
    h.notifySettings();
    vi.advanceTimersByTime(6000);
    expect(h.openSession).not.toHaveBeenCalled();
    expect(h.setEnabled).not.toHaveBeenCalled();
    expect(h.store.view).toBe(Chat);
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    h.settings.enabled = true;
    h.setHash(sessionHash(view));
    vi.advanceTimersByTime(200);
    expect(h.openSession).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(h.dataset.lobsterEmbedTarget).toBe(buildDshSessionViewTargetKey(sessionId, view));
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    h.cleanup();
  });

  test('waits for both catalogs without charging the registration timeout during cold startup', () => {
    const h = createSessionHarness();
    h.catalog.phase = Phase.Pending;
    h.workspaces.phase = Phase.Pending;
    h.apply();
    for (let i = 0; i < 60; i++) {
      h.setSlotEntries('sidebar.settings', []);
      h.notify();
    }
    vi.advanceTimersByTime(8000);
    expect(h.openSession).not.toHaveBeenCalled();
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    h.catalog.phase = Phase.Ready;
    h.notify();
    expect(h.openSession).not.toHaveBeenCalled();
    h.workspaces.phase = Phase.Ready;
    h.notify();
    vi.advanceTimersByTime(250);
    expect(h.openSession).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(h.selectPanel).not.toHaveBeenCalled();
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    expect(h.dataset.lobsterEmbedTarget).toBe(buildDshSessionViewTargetKey(sessionId, Trajectory));
    h.cleanup();
    expect(h.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('handles synchronous retain notifications and retries a failed open with no mounted session', () => {
    const h = createSessionHarness();
    h.openSession.mockImplementationOnce(() => {
      h.notify();
      throw new Error('sessions.retain: unknown session');
    });
    h.apply();
    vi.advanceTimersByTime(500);
    expect(h.openSession).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    expect(h.openSession).toHaveBeenCalledTimes(2);
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    h.cleanup();
  });

  test('bounds repeated failures and cancels pending work on target change and disposal', () => {
    const h = createSessionHarness();
    h.openSession.mockImplementation(() => { throw new Error('temporarily unavailable'); });
    h.apply();
    vi.advanceTimersByTime(12000);
    expect(h.openSession).toHaveBeenCalledTimes(3);
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    expect(vi.getTimerCount()).toBe(0);
    h.setHash(sessionHash(Context));
    expect(h.openSession).toHaveBeenCalledTimes(4);
    h.setHash(sessionHash(Trajectory, 'other'));
    vi.advanceTimersByTime(2000);
    expect(h.openSession).toHaveBeenCalledTimes(4);
    h.cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('refreshes a late target only once, skips archived sessions and supports subagent addresses', () => {
    const h = createSessionHarness();
    h.catalog.byId = {};
    h.apply();
    h.notify();
    expect(h.refresh).toHaveBeenCalledTimes(1);
    h.workspaces.archivedSessionIds.push(sessionId);
    h.subagentAddress.mockReturnValue({ childSessionId: sessionId });
    h.notify();
    expect(h.openSession).not.toHaveBeenCalled();
    h.workspaces.archivedSessionIds = [];
    h.notify();
    vi.advanceTimersByTime(200);
    expect(h.openSession).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    h.cleanup();
  });

  test('a retained main view and long history replay do not reopen or report missing', () => {
    const h = createSessionHarness();
    h.entry.retainedBy.mainView = 1;
    h.apply();
    vi.advanceTimersByTime(1200);
    h.mounted.sessionId = sessionId;
    h.mounted.phase = Phase.Settling;
    vi.advanceTimersByTime(6800);
    expect(h.openSession).not.toHaveBeenCalled();
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    h.mounted.phase = Phase.Active;
    vi.advanceTimersByTime(850);
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    h.cleanup();
  });

  test('counts elapsed time only after chat registers, scopes missing to its target and accepts late custom views', () => {
    const h = createSessionHarness(customView);
    h.registerViews();
    h.apply();
    vi.advanceTimersByTime(5000);
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    h.registerViews(Chat);
    for (let i = 0; i < 60; i++) h.notify();
    vi.advanceTimersByTime(3999);
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    vi.advanceTimersByTime(1);
    expect(h.dataset.lobsterEmbedReady).toBe('missing');
    expect(h.dataset.lobsterEmbedMissingTarget).toBe(buildDshSessionViewTargetKey(sessionId, customView));
    expect(h.dataset.lobsterEmbedTarget).toBeUndefined();
    h.registerViews(Chat, customView);
    vi.advanceTimersByTime(200);
    expect(h.store.view).toBe(customView);
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    expect(h.dataset.lobsterEmbedMissingTarget).toBeUndefined();
    expect(h.dataset.lobsterEmbedTarget).toBe(buildDshSessionViewTargetKey(sessionId, customView));
    h.cleanup();
  });

  test('switching away from an unregistered view cancels its timer and stale missing result', () => {
    const h = createSessionHarness(customView);
    h.apply();
    vi.advanceTimersByTime(3500);
    h.setHash(sessionHash(Context));
    vi.advanceTimersByTime(5500);
    expect(h.dataset.lobsterEmbedTarget).toBe(buildDshSessionViewTargetKey(sessionId, Context));
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    h.setHash(sessionHash(customView));
    vi.advanceTimersByTime(4100);
    expect(h.dataset.lobsterEmbedReady).toBe('missing');
    h.setHash(sessionHash(Trajectory));
    expect(h.dataset.lobsterEmbedMissingTarget).toBeUndefined();
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    expect(h.store.view).toBe(Trajectory);
    h.cleanup();
  });

  test('trajectory waits for settings, retries an idle read once and never loops writes', async () => {
    const h = createSessionHarness();
    h.settings.enabled = false;
    h.settings.status = 'loading';
    h.apply();
    await vi.advanceTimersByTimeAsync(6000);
    expect(h.ensure).toHaveBeenCalledTimes(1);
    expect(h.setEnabled).not.toHaveBeenCalled();
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    h.settings.status = 'unavailable';
    h.notifySettings();
    expect(h.setEnabled).not.toHaveBeenCalled();
    h.setEnabled.mockRejectedValue(new Error('refused'));
    h.settings.status = Phase.Ready;
    h.notifySettings();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.setEnabled).toHaveBeenCalledExactlyOnceWith(true);
    h.setHash(sessionHash(Context));
    expect(h.store.view).toBe(Context);
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    h.settings.enabled = true;
    h.setHash(sessionHash(Trajectory));
    expect(h.store.view).toBe(Trajectory);
    expect(h.setEnabled).toHaveBeenCalledTimes(1);
    h.cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('late settings alone can reveal trajectory after a read-only preference becomes enabled', () => {
    const h = createSessionHarness();
    h.settings.enabled = false;
    h.settings.writable = false;
    h.apply();
    vi.advanceTimersByTime(10000);
    expect(h.setEnabled).not.toHaveBeenCalled();
    expect(h.dataset.lobsterEmbedReady).toBe('false');
    expect(vi.getTimerCount()).toBe(0);
    h.settings.enabled = true;
    h.notifySettings();
    expect(h.dataset.lobsterEmbedReady).toBe('true');
    expect(h.store.view).toBe(Trajectory);
    expect(h.openSession).toHaveBeenCalledTimes(1);
    h.cleanup();
    expect(h.settingsListeners.size).toBe(0);
  });
});
