import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { describe, expect, test, vi } from 'vitest';

import { ArtifactPreviewHost, ArtifactPreviewProtocol } from '../src/shared/artifactPreview/constants';
import {
  RightSidebarGuideAction,
  RightSidebarSlotIpc,
  TrustedRightSidebarKind,
} from '../src/shared/dshEngine/rightSidebarSlots';
import { WorkbenchIpc } from '../src/shared/dshEngine/workbench';

const source = readFileSync('dsh-bundles/lobsterai-host/plugins/right-sidebar/client.js', 'utf8');
const origin = 'http://127.0.0.1:8011';
const VALID_TOKEN = '123e4567-e89b-12d3-a456-426614174000';

function createPluginFixture(options?: { preActivate?: boolean }) {
  const post = vi.fn();
  let receive: (event: unknown) => void = () => {};
  let expanded = false;
  let fullscreen = false;
  let rightbarWidth = 480;
  let mountedSession = 'dsh-1';
  const mountedListeners = new Set<() => void>();
  const registeredTabs: Array<{ id: string; kind: string; title: (address: string) => string }> = [];
  const registeredSlots: Array<{ name: string; key?: string; id?: string; component: unknown }> = [];
  const closeHandlers = new Map<string, (sessionId: string, tab: { id: string; contentId: string }) => void>();
  const openContent = vi.fn();
  const openResource = vi.fn();
  const close = vi.fn();
  const toggleExpanded = vi.fn(() => { expanded = !expanded; });
  const NativeContextIcon = ({ size }: { size?: number }) => ({
    type: 'svg',
    props: { 'data-native-icon': 'context', width: size },
    children: [],
  });
  const guideEntries = [
    {
      providerId: 'dsh-context',
      id: 'context',
      kind: 'dsh-context:panel',
      order: 10,
      title: () => '上下文',
      description: () => 'Token 统计与上下文详情',
      icon: NativeContextIcon,
    },
    {
      providerId: '@deepseek-ai/dsh-client-ui-sidebar-files',
      id: 'files',
      kind: 'files',
      order: 1,
      title: () => 'Files',
    },
  ];

  interface Node {
    type: unknown;
    props: Record<string, unknown>;
    children: unknown[];
  }
  const hookStates: unknown[] = [];
  let hookCursor = 0;
  const effects: Array<() => undefined | (() => void)> = [];
  const resetHooks = () => { hookCursor = 0; effects.length = 0; };
  const react = {
    createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Node => {
      const flat = children.flat();
      if (typeof type === 'function') {
        return type({ ...(props ?? {}), children: flat }) as Node;
      }
      return { type, props: props ?? {}, children: flat };
    },
    useState: (initial: unknown) => {
      const idx = hookCursor++;
      if (!(idx in hookStates)) hookStates[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
      return [hookStates[idx], (next: unknown) => {
        hookStates[idx] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(hookStates[idx]) : next;
      }];
    },
    useRef: (initial: unknown) => {
      const idx = hookCursor++;
      if (!(idx in hookStates)) hookStates[idx] = { current: initial };
      return hookStates[idx];
    },
    useEffect: (effect: () => undefined | (() => void)) => { effects.push(effect); },
    useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(),
    useSyncExternalStore: (_sub: unknown, read: () => unknown) => read(),
  };

  let pluginFactory: ((req: (id: string) => unknown) => { apply: (ctx: unknown) => void }) | null = null;
  const styles: Array<{ textContent: string; remove: () => void }> = [];
  const doc = {
    head: { append: (el: { textContent: string; remove: () => void }) => { styles.push(el); } },
    body: {},
    createElement: () => ({ textContent: '', remove: vi.fn() }),
    querySelector: (selector: string) => {
      if (selector.includes('rightbar') || selector.includes('sidebar-right')) {
        return { isConnected: true, getBoundingClientRect: () => ({ width: rightbarWidth, height: 700, left: 400, top: 0, right: 400 + rightbarWidth, bottom: 700 }) };
      }
      return null;
    },
    querySelectorAll: () => [],
    elementFromPoint: (): object | null => null,
  };

  let mutationCb: (() => void) | null = null;
  class FakeMutationObserver {
    constructor(cb: () => void) { mutationCb = cb; }
    observe() {}
    disconnect() {}
  }
  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }

  const sandbox = {
    window: {
      location: { origin },
      lobsterWorkbenchPreview: {
        canOpen: () => Promise.resolve(true),
        ...(options?.preActivate ? { unifiedRightbar: true } : {}),
      },
      postMessage: post,
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        if (type === 'message') receive = fn;
      },
      removeEventListener: vi.fn(),
      setTimeout: (fn: () => void) => { fn(); return 1; },
      clearTimeout: vi.fn(),
      requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
      cancelAnimationFrame: vi.fn(),
      __ModuleLoader__: {
        load: ({ factory }: { factory: typeof pluginFactory }) => { pluginFactory = factory; },
      },
    },
    document: doc,
    MutationObserver: FakeMutationObserver,
    ResizeObserver: FakeResizeObserver,
  };
  runInNewContext(source, sandbox);
  const plugin = pluginFactory!(id => (id === 'react' ? react : {}));

  const ctx = {
    slots: {
      inject: (_name: string, install: () => () => void) => install(),
      register: (meta: { name: string; key?: string; id?: string }, component: unknown) => {
        const entry = { ...meta, component };
        registeredSlots.push(entry);
        return () => {
          const idx = registeredSlots.indexOf(entry);
          if (idx >= 0) registeredSlots.splice(idx, 1);
        };
      },
    },
    sidebarRight: {
      mounted: {
        getSnapshot: () => mountedSession,
        subscribe: (fn: () => void) => {
          mountedListeners.add(fn);
          return () => { mountedListeners.delete(fn); };
        },
      },
      isExpanded: () => expanded,
      isFullscreen: () => fullscreen,
      toggleExpanded,
      openContent,
      openResource,
      close,
      registerCloseHandler: (kind: string, handler: (sessionId: string, tab: { id: string; contentId: string }) => void) => {
        closeHandlers.set(kind, handler);
        return () => { closeHandlers.delete(kind); };
      },
    },
    sidebarRightTabs: {
      register: (def: { id: string; kind: string; title: (address: string) => string }) => {
        registeredTabs.push(def);
        return () => {
          const idx = registeredTabs.indexOf(def);
          if (idx >= 0) registeredTabs.splice(idx, 1);
        };
      },
      guide: () => guideEntries,
      entries: () => [{ kind: 'files', id: '@deepseek-ai/dsh-client-ui-sidebar-files' }],
      subscribe: () => () => {},
    },
    layout: { panels: { setRightbar: vi.fn() } },
    effect: (fn: () => () => void) => { fn(); },
  };
  plugin.apply(ctx);

  const sendFromHost = (data: unknown) => {
    receive({ source: sandbox.window, origin, data });
  };

  return {
    post,
    effects,
    doc,
    sendFromHost,
    setRightbar: ctx.layout.panels.setRightbar,
    registeredTabs,
    registeredSlots,
    closeHandlers,
    openContent,
    openResource,
    close,
    toggleExpanded,
    resetHooks,
    setExpanded: (value: boolean) => { expanded = value; mutationCb?.(); },
    setFullscreen: (value: boolean) => { fullscreen = value; mutationCb?.(); },
    setRightbarWidth: (value: number) => { rightbarWidth = value; mutationCb?.(); },
    setMountedSession: (value: string) => {
      mountedSession = value;
      mountedListeners.forEach(fn => fn());
    },
  };
}

describe('@lobsterai/dsh-right-sidebar client plugin', () => {
  test('the trusted surface can display local media without granting script or fetch access', () => {
    const html = readFileSync('artifact-surface.html', 'utf8');
    const media = `${ArtifactPreviewProtocol.LocalFile}://${ArtifactPreviewHost.LocalFile}`;
    const directives = html.match(/Content-Security-Policy" content="([^"]+)"/)?.[1].split(';') ?? [];
    expect(directives.filter(row => row.includes(media)).map(row => row.trim().split(' ')[0]))
      .toEqual(['img-src', 'media-src']);
  });

  test('stays dormant when unifiedRightbar is disabled and activates cleanly when enabled', () => {
    const f = createPluginFixture();
    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId: 'dsh-1', preview: { language: 'zh', unifiedRightbar: false } },
    });
    expect(f.registeredTabs).toHaveLength(0);
    expect(f.registeredSlots).toHaveLength(0);

    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId: 'dsh-1', preview: { language: 'zh', unifiedRightbar: true } },
    });
    expect(f.registeredTabs.map(t => t.kind)).toEqual([
      TrustedRightSidebarKind.Word,
      TrustedRightSidebarKind.Office,
      TrustedRightSidebarKind.Artifact,
      TrustedRightSidebarKind.Files,
      TrustedRightSidebarKind.AgentBrowser,
      TrustedRightSidebarKind.Browser,
      TrustedRightSidebarKind.SideChat,
      TrustedRightSidebarKind.Subagents,
      TrustedRightSidebarKind.Attachment,
      TrustedRightSidebarKind.Terminal,
    ]);
    expect(f.registeredSlots.some(s => s.name === 'sidebar.right.tab.guide')).toBe(true);
    expect(f.closeHandlers.has(TrustedRightSidebarKind.Word)).toBe(true);
    expect(f.closeHandlers.has(TrustedRightSidebarKind.Office)).toBe(true);
    expect(f.closeHandlers.has(TrustedRightSidebarKind.Artifact)).toBe(true);
  });

  test('opens Word slot via openContent, blocks dirty close synchronously, and allows forceClose', () => {
    const f = createPluginFixture();
    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId: 'dsh-1', preview: { language: 'zh', unifiedRightbar: true } },
    });

    f.sendFromHost({
      type: RightSidebarSlotIpc.OpenSlot,
      payload: {
        sessionId: 'dsh-1',
        slotToken: VALID_TOKEN,
        kind: TrustedRightSidebarKind.Word,
        title: 'plan.docx',
        replaceTabId: 'guide-tab-1',
      },
    });
    expect(f.openContent).toHaveBeenCalledWith(
      TrustedRightSidebarKind.Word,
      { slotToken: VALID_TOKEN, title: 'plan.docx', iconKind: undefined },
      { key: VALID_TOKEN, destination: 'sidebar' },
    );
    expect(f.close).toHaveBeenCalledWith('guide-tab-1');

    // Mark dirty -> synchronous close handler throws to preserve tab and requests confirm.
    f.sendFromHost({
      type: RightSidebarSlotIpc.UpdateSlotMeta,
      payload: { slotToken: VALID_TOKEN, dirty: true },
    });
    const handler = f.closeHandlers.get(TrustedRightSidebarKind.Word)!;
    const contentId = `sidebar://lobster-word/content/${VALID_TOKEN}`;
    expect(() => handler('dsh-1', { id: 'tab-word', contentId })).toThrow('UNSAVED_CONFIRM_REQUIRED');
    expect(f.post).toHaveBeenCalledWith({
      type: RightSidebarSlotIpc.RequestCloseConfirm,
      payload: { sessionId: 'dsh-1', slotToken: VALID_TOKEN, tabId: 'tab-word' },
    }, origin);

    // Main approves forceClose -> handler lets close through without throwing.
    f.close.mockImplementationOnce((tabId: string) => {
      handler('dsh-1', { id: tabId, contentId });
    });
    f.sendFromHost({
      type: RightSidebarSlotIpc.ForceCloseTab,
      payload: { sessionId: 'dsh-1', tabId: 'tab-word', slotToken: VALID_TOKEN },
    });
    expect(f.close).toHaveBeenLastCalledWith('tab-word');
  });

  test('restores background tabs by opaque resource address without taking focus', () => {
    const f = createPluginFixture({ preActivate: true });
    for (const activate of [false, true]) {
      f.sendFromHost({
        type: RightSidebarSlotIpc.OpenSlot,
        payload: {
          sessionId: 'dsh-1', slotToken: VALID_TOKEN, kind: TrustedRightSidebarKind.Artifact, title: 'a.md', activate,
        },
      });
      expect(f.openResource).toHaveBeenLastCalledWith(`dsh-resource://lobsterai/content/${VALID_TOKEN}`, expect.objectContaining({
        openMode: activate ? 'foreground' : 'background-lazy',
        kind: TrustedRightSidebarKind.Artifact,
      }));
    }
    expect(f.openContent).not.toHaveBeenCalled();
  });

  test('reports layout changes and reserves the guide for trusted desktop content', () => {
    const f = createPluginFixture();
    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId: 'dsh-1', preview: { language: 'zh', unifiedRightbar: true } },
    });

    f.setExpanded(true);
    f.setRightbarWidth(520);
    expect(f.post).toHaveBeenCalledWith({
      type: RightSidebarSlotIpc.ReportLayout,
      payload: { sessionId: 'dsh-1', expanded: true, fullscreen: false, rightbarWidth: 520 },
    }, origin);

    const guideSlot = f.registeredSlots.find(s => s.name === 'sidebar.right.tab.guide')!;
    f.sendFromHost({
      type: RightSidebarSlotIpc.OpenSlot,
      payload: { sessionId: 'dsh-1', slotToken: VALID_TOKEN, kind: TrustedRightSidebarKind.Guide, title: 'Guide', preferredWidth: 536 },
    });
    expect(f.setRightbar).toHaveBeenCalledWith(536);
    f.resetHooks();
    const tree = (guideSlot.component as (props: unknown) => { props: Record<string, unknown> })({
      useTabInfo: () => ({ panel: { isFloating: false }, tab: { id: 'guide-1', visible: true, actions: {} } }),
    });
    expect(tree.props['data-lob-trusted-slot']).toBe(TrustedRightSidebarKind.Guide);
    expect(f.openContent).not.toHaveBeenCalled();
    expect(JSON.stringify(tree)).not.toContain(VALID_TOKEN);
    expect(source).not.toContain('blankKind:');
  });

  test('a history guide can mount before the desktop template and recover a delayed grant', () => {
    const f = createPluginFixture();
    const sessionId = 'dsh-1';
    const tabId = 'restored-guide';
    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId, preview: { language: 'zh', unifiedRightbar: true } },
    });
    const slot = f.registeredSlots.find(s => s.name === 'sidebar.right.tab.guide')!;
    type Element = { props: { ref?: { current: unknown }; role?: string }; children: Element[] };
    const render = () => {
      f.resetHooks();
      return (slot.component as (props: unknown) => Element)({
        useTabInfo: () => ({ panel: { isFloating: false }, tab: { id: tabId, visible: true, actions: {} } }),
      });
    };
    render();
    const cleanup = f.effects.map(effect => effect());
    // The VM runs all timeouts immediately. Retries must stop and offer an action.
    expect(f.post.mock.calls.filter(([message]) => message.type === RightSidebarSlotIpc.GuideInvoke)).toHaveLength(5);
    expect(f.post).toHaveBeenCalledWith({
      type: RightSidebarSlotIpc.GuideInvoke, payload: { sessionId, tabId, action: RightSidebarGuideAction.OpenGuide },
    }, origin);
    expect(render().props.role).toBe('alert');
    cleanup.forEach(stop => stop?.());
    f.sendFromHost({
      type: RightSidebarSlotIpc.OpenSlot,
      payload: { sessionId, guideTabId: tabId, slotToken: VALID_TOKEN, kind: TrustedRightSidebarKind.Guide },
    });
    const viewport = render().children.find(child => child?.props?.ref)!;
    const element = {
      getBoundingClientRect: () => ({ top: 42, bottom: 612, left: 400, right: 900, height: 570 }),
      closest: () => null,
      contains: (node: unknown) => node === element,
    };
    viewport.props.ref!.current = element;
    f.doc.elementFromPoint = () => element;
    const dispose = f.effects.map(effect => effect());
    expect(f.post).toHaveBeenCalledWith(expect.objectContaining({
      type: RightSidebarSlotIpc.ReportSlotBounds,
      payload: expect.objectContaining({ slotToken: VALID_TOKEN, bounds: { x: 400, y: 42, width: 500, height: 570 } }),
    }), origin);
    f.doc.elementFromPoint = () => null;
    f.setRightbarWidth(501);
    expect(f.post).toHaveBeenCalledWith(expect.objectContaining({
      type: RightSidebarSlotIpc.ReportSlotBounds,
      payload: expect.objectContaining({ slotToken: VALID_TOKEN, bounds: null }),
    }), origin);
    dispose.forEach(stop => stop?.());
  });

  test('re-reports fresh right-sidebar layout across session switches and return navigations', () => {
    const f = createPluginFixture();
    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId: 'dsh-1', preview: { language: 'zh', unifiedRightbar: true } },
    });
    f.setExpanded(true);
    f.setRightbarWidth(500);
    expect(f.post).toHaveBeenLastCalledWith({
      type: RightSidebarSlotIpc.ReportLayout,
      payload: { sessionId: 'dsh-1', expanded: true, fullscreen: false, rightbarWidth: 500 },
    }, origin);

    // Switch to session dsh-2 (collapsed) via navigate + mounted update.
    f.post.mockClear();
    f.setExpanded(false);
    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId: 'dsh-2', preview: { language: 'zh', unifiedRightbar: true } },
    });
    f.setMountedSession('dsh-2');
    expect(f.post).toHaveBeenCalledWith({
      type: RightSidebarSlotIpc.ReportLayout,
      payload: { sessionId: 'dsh-2', expanded: false, fullscreen: false, rightbarWidth: 0 },
    }, origin);

    // Navigate back to dsh-1 (still expanded) -> cache must reset so newly mounted view gets exact width.
    f.post.mockClear();
    f.setExpanded(true);
    f.sendFromHost({
      type: WorkbenchIpc.Navigate,
      request: { sessionId: 'dsh-1', preview: { language: 'zh', unifiedRightbar: true } },
    });
    f.setMountedSession('dsh-1');
    expect(f.post).toHaveBeenCalledWith({
      type: RightSidebarSlotIpc.ReportLayout,
      payload: { sessionId: 'dsh-1', expanded: true, fullscreen: false, rightbarWidth: 500 },
    }, origin);
  });

  test('pre-activates immediately during warm boot when preview.unifiedRightbar is true', () => {
    const f = createPluginFixture({ preActivate: true });
    expect(f.registeredTabs.map(t => t.kind)).toEqual([
      TrustedRightSidebarKind.Word,
      TrustedRightSidebarKind.Office,
      TrustedRightSidebarKind.Artifact,
      TrustedRightSidebarKind.Files,
      TrustedRightSidebarKind.AgentBrowser,
      TrustedRightSidebarKind.Browser,
      TrustedRightSidebarKind.SideChat,
      TrustedRightSidebarKind.Subagents,
      TrustedRightSidebarKind.Attachment,
      TrustedRightSidebarKind.Terminal,
    ]);
    expect(f.registeredSlots.some(s => s.name === 'sidebar.right.tab.guide')).toBe(true);
    expect(f.post).toHaveBeenCalledWith({ type: RightSidebarSlotIpc.ClientReady }, origin);
  });
});
