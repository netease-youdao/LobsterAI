import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { BETTER_SIDEBAR_FILES, SessionExtensionIpc } from '../src/shared/dshEngine/sessionExtensions';
import { WorkbenchIpc } from '../src/shared/dshEngine/workbench';

const client = readFileSync('dsh-bundles/lobsterai-host/plugins/workbench/client.js', 'utf8');
const origin = 'http://127.0.0.1:8011';
const shelf = { id: '@some/plugin/shelf', kind: 'wall', title: 'Gallery' };
const request = { id: 'request-a', sessionId: 'a' };

function fixture(preview = false) {
  let receive: (event: unknown) => void;
  let dispose: () => void;
  const catalog = { phase: 'ready', byId: { a: { id: 'a' }, b: { id: 'b' } } };
  const workspaces = { phase: 'ready', archivedSessionIds: [] as string[] };
  const state = { session: '', active: '', commit: true };
  let checkPanel: (() => void) | undefined;
  const disconnect = vi.fn();
  class PanelObserver {
    constructor(check: () => void) { checkPanel = check; }
    observe() {}
    disconnect = disconnect;
  }
  const openSession = vi.fn((id: string) => { if (state.commit) state.session = id; });
  const openTab = vi.fn((kind: string) => { state.active = kind; });
  const pages = [
    shelf, { id: 'file', kind: 'doc', patterns: ['*'] }, { id: 'extra', kind: 'extra', multiple: true },
    { id: '@deepseek-ai/default', kind: 'native' }, { id: 'shadowed', kind: 'other' },
    { id: 'not-listed', kind: 'hidden' }, { id: 'broken', kind: 'broken' },
  ];
  const guides = pages.filter(p => p.id !== 'not-listed').map(p => ({
    providerId: p.id, kind: p.kind,
    title: () => { if (p.id === 'broken') throw new Error('unavailable'); return shelf.title; },
  }));
  const services = {
    uiWorkspace: { openSession },
    sidebarRight: {
      mounted: { getSnapshot: () => state.session }, openTab,
      isExpanded: () => !!state.active, active: () => ({ kind: state.active, id: state.active }),
      isShowingIn: (sessionId: string, id: string) => state.session === sessionId && state.active === id,
    },
    slots: {
      entriesOfSlot: (name: string) => name === 'sidebar.right.pane.tab'
        ? pages.filter(p => p.id !== 'shadowed').map(p => ({ options: { key: p.id } })) : [],
    },
    sidebarRightTabs: { entries: () => pages, guide: () => guides },
    sessions: { list: { getSnapshot: () => catalog } },
    workspaces: { list: { getSnapshot: () => workspaces } },
    effect: (start: () => () => void) => { dispose = start(); },
  };
  const post = vi.fn();
  const canOpen = vi.fn(async () => true);
  const window = {
    lobsterWorkbenchPreview: preview ? { canOpen } : undefined,
    __ModuleLoader__: { load: (spec: { factory(): { apply(ctx: unknown): void } }) => spec.factory().apply(services) },
    addEventListener: (_: string, fn: typeof receive) => { receive = fn; },
    removeEventListener: vi.fn(),
    setTimeout, location: { origin }, postMessage: post,
  };
  runInNewContext(client, { window, MutationObserver: PanelObserver, document: { body: {} } });
  expect(post).toHaveBeenCalledWith({ type: WorkbenchIpc.Ready }, origin);
  post.mockClear();
  const send = (target: unknown, overrides = {}) => receive({
    origin, source: window, data: { type: WorkbenchIpc.Navigate, request: target }, ...overrides,
  });
  const openPreviewTab = (tabId = shelf.id) => send(null, {
    data: { type: WorkbenchIpc.OpenPreviewTab, request: { ...request, tabId } },
  });
  return { state, openTab, openSession, pages, disconnect, checkPanel: () => checkPanel?.(), services, catalog, workspaces, guides, post, send, canOpen, openPreviewTab, stop: () => dispose() };
}

describe('DSH workbench client', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test('revokes Better Sidebar when its retained file tab is no longer displayed', async () => {
    const f = fixture(true);
    f.state.session = request.sessionId;
    const tab = { id: BETTER_SIDEBAR_FILES, kind: 'files' };
    f.pages.push(tab);
    f.guides.push({ providerId: tab.id, kind: tab.kind, title: () => 'Files' });
    f.openPreviewTab(tab.id);
    await vi.runAllTimersAsync();
    expect(f.openTab).toHaveBeenCalledWith(tab.kind);
    f.post.mockClear();
    f.checkPanel();
    expect(f.post).not.toHaveBeenCalled();
    f.state.active = '';
    f.checkPanel();
    f.checkPanel();
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.post).toHaveBeenCalledExactlyOnceWith({
      type: WorkbenchIpc.PreviewInteraction, sessionId: 'a', pluginPanelOpen: false,
    }, origin);
    f.stop();
  });

  test('a preview can open an active plugin page only on its authorized, already mounted session', async () => {
    const f = fixture(true);
    f.state.session = 'b';
    f.openPreviewTab();
    f.send({ ...request, tabId: shelf.id });
    await vi.runAllTimersAsync();
    expect(f.canOpen).not.toHaveBeenCalled();
    expect(f.openSession).not.toHaveBeenCalled();
    f.state.session = request.sessionId;
    f.canOpen.mockResolvedValueOnce(false);
    f.openPreviewTab();
    await vi.runAllTimersAsync();
    for (const id of ['file', 'extra', 'shadowed', 'not-listed', 'broken', '@deepseek-ai/default']) {
      f.openPreviewTab(id);
      await vi.runAllTimersAsync();
    }
    expect(f.openTab).not.toHaveBeenCalled();
    f.openPreviewTab();
    await vi.runAllTimersAsync();
    expect(f.openTab).toHaveBeenCalledExactlyOnceWith(shelf.kind);
    expect(f.post).toHaveBeenLastCalledWith(expect.objectContaining({ matched: true, tabMatched: true }), origin);
    expect(f.openSession).not.toHaveBeenCalled();
  });

  test('rechecks preview ownership and live plugin registration after an asynchronous grant', async () => {
    const f = fixture(true);
    f.state.session = request.sessionId;
    f.openPreviewTab();
    f.state.session = 'b';
    await vi.runAllTimersAsync();
    f.state.session = request.sessionId;
    f.openPreviewTab();
    f.send({ ...request, sessionId: 'b', preview: {} });
    await vi.runAllTimersAsync();
    f.openPreviewTab();
    f.guides.splice(0);
    await vi.runAllTimersAsync();
    expect(f.openTab).not.toHaveBeenCalled();
    expect(f.openSession).not.toHaveBeenCalled();
  });

  test('waits for workspace restoration and only advertises active guided single-page tabs', async () => {
    const f = fixture();
    f.catalog.phase = f.workspaces.phase = 'loading';
    f.send(request);
    await vi.advanceTimersByTimeAsync(100);
    f.catalog.phase = 'ready';
    await vi.advanceTimersByTimeAsync(100);
    expect(f.openSession).not.toHaveBeenCalled();
    f.workspaces.phase = 'ready';
    await vi.runAllTimersAsync();
    expect(f.openSession).toHaveBeenCalledWith('a');
    expect(f.post).toHaveBeenCalledWith({
      type: WorkbenchIpc.Reply, id: request.id, matched: true, tabMatched: false,
      tabs: [{ id: shelf.id, title: shelf.title }],
    }, origin);
  });

  test('ignores frames and other origins, cancels superseded and closed navigations', async () => {
    const f = fixture();
    f.send(request, { source: {} });
    f.send(request, { origin: 'https://example.org' });
    expect(f.openSession).not.toHaveBeenCalled();
    f.send({ ...request, tabId: shelf.id });
    f.send({ id: 'next', sessionId: 'b' });
    await vi.runAllTimersAsync();
    expect(f.openTab).not.toHaveBeenCalled();
    expect(f.post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'next', matched: true }), origin);
    f.send({ ...request, tabId: shelf.id });
    f.send(null);
    await vi.runAllTimersAsync();
    f.send({ ...request, tabId: shelf.id });
    f.stop();
    await vi.runAllTimersAsync();
    expect(f.post).toHaveBeenCalledTimes(1);
    expect(f.openTab).not.toHaveBeenCalled();
  });

  test('fails closed on archived, unknown, unmounted or unavailable sessions', async () => {
    const f = fixture();
    f.workspaces.archivedSessionIds.push('a');
    for (const sessionId of ['a', 'gone']) {
      f.send({ ...request, sessionId });
      await vi.runAllTimersAsync();
    }
    expect(f.openSession).not.toHaveBeenCalled();
    f.state.commit = false;
    f.send({ ...request, sessionId: 'b' });
    await vi.runAllTimersAsync();
    f.services.sessions.list.getSnapshot = () => { throw new Error('stopped'); };
    f.send(request);
    await vi.runAllTimersAsync();
    expect(f.post).toHaveBeenCalledTimes(4);
    for (const [reply] of f.post.mock.calls) expect(reply.matched).toBe(false);
  });

  test('uses the active provider id and retries only the unmounted pre-commit state', async () => {
    const f = fixture();
    f.openTab.mockImplementationOnce(() => { throw new Error('sidebarRight: no session surface is mounted'); });
    f.send({ ...request, tabId: shelf.id });
    await vi.runAllTimersAsync();
    expect(f.openTab).toHaveBeenCalledTimes(2);
    expect(f.openTab).toHaveBeenCalledWith(shelf.kind);
    expect(f.post).toHaveBeenCalledWith(expect.objectContaining({ matched: true, tabMatched: true }), origin);
    f.send({ ...request, tabId: shelf.id });
    await vi.runAllTimersAsync();
    expect(f.openTab).toHaveBeenCalledTimes(2);
    f.state.active = '';
    f.openTab.mockImplementationOnce(() => { throw new Error('plugin crashed'); });
    f.send({ ...request, tabId: shelf.id });
    await vi.runAllTimersAsync();
    expect(f.openTab).toHaveBeenCalledTimes(3);
    expect(f.post).toHaveBeenLastCalledWith(expect.objectContaining({ matched: true, tabMatched: false }), origin);
  });

  test('never opens a file, a withdrawn tab or a tab on a different session', async () => {
    const f = fixture();
    f.send({ ...request, tabId: 'file' });
    await vi.runAllTimersAsync();
    f.send({ ...request, tabId: shelf.id });
    f.state.session = 'b';
    await vi.runAllTimersAsync();
    expect(f.post).toHaveBeenLastCalledWith(expect.objectContaining({ matched: false, tabMatched: false }), origin);
    f.post.mockClear();
    f.send({ ...request, tabId: shelf.id });
    f.guides.splice(0);
    await vi.runAllTimersAsync();
    expect(f.post).toHaveBeenCalledWith(expect.objectContaining({
      type: WorkbenchIpc.Reply, matched: true, tabMatched: false,
    }), origin);
    expect(f.post).toHaveBeenCalledWith(expect.objectContaining({
      type: SessionExtensionIpc.RuntimeCatalog, tabs: [],
    }), origin);
    expect(f.openTab).not.toHaveBeenCalled();
  });

  test('publishes winning runtime registrations, including dynamic panels and their removal', () => {
    const post = vi.fn();
    let dispose: (() => void) | undefined;
    const slotListeners = new Map<string, () => void>();
    const panel = { module: 'provider', options: { key: ['dynamic', 'page'].join(':') } };
    const main = [panel];
    const views = [
      { options: { id: 'chat', label: 'Chat', order: 0 } },
      { module: 'insights', options: { id: 'context', label: () => '上下文', order: 50 } },
    ];
    const headerActions = [
      { options: { id: 'agent-preset' } },
      { options: { id: 'third-party-review' } },
    ];
    const services = {
      uiWorkspace: { openSession: vi.fn() },
      sidebarRight: { mounted: { getSnapshot: () => '' }, openTab: vi.fn(), isExpanded: () => false, active: () => null },
      slots: {
        entries: () => [{ module: 'shadowed', options: { key: panel.options.key } }],
        entriesOfSlot: (name: string) => {
          if (name === 'main') return main;
          if (name === 'sidebar.panellist') return [{ options: { id: panel.options.key, label: () => 'Page', order: 7 } }];
          if (name === 'conversation.view') return views;
          if (name === 'sidebar.right.pane.tab') return [{ options: { key: shelf.id } }];
          if (name === 'conversation.session.header.actions') return headerActions;
          return [];
        },
        subscribe: (name: string, fn: () => void) => {
          slotListeners.set(name, fn);
          return () => { slotListeners.delete(name); };
        },
      },
      sidebarRightTabs: {
        entries: () => [shelf],
        guide: () => [{ providerId: shelf.id, kind: shelf.kind, title: () => shelf.title }],
      },
      sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: {} }) } },
      workspaces: { list: { getSnapshot: () => ({ phase: 'ready', archivedSessionIds: [] }) } },
      effect: (start: () => () => void) => { dispose = start(); },
    };
    const mockWin = {
      __ModuleLoader__: { load: (spec: { factory(): { apply(ctx: unknown): void } }) => spec.factory().apply(services) },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setTimeout,
      clearTimeout,
      location: { origin },
      postMessage: post,
    };
    runInNewContext(client, { window: mockWin });
    expect(post).toHaveBeenCalledWith({
      type: SessionExtensionIpc.RuntimeCatalog,
      locale: undefined,
      views: [{ id: 'context', label: '上下文', order: 50 }],
      tabs: [{ id: shelf.id, kind: shelf.kind, title: shelf.title }],
      headerActionCount: 1,
      hasTabsInfo: true,
      pluginSlots: [
        { module: 'provider', kind: 'main', id: panel.options.key, label: 'Page', sidebar: true, order: 7 },
        { module: 'insights', kind: 'conversation-view', id: 'context', label: '上下文', order: 50 },
      ],
    }, origin);
    post.mockClear();
    slotListeners.get('main')!();
    vi.advanceTimersByTime(60);
    expect(post).not.toHaveBeenCalled();
    main.pop();
    slotListeners.get('main')!();
    slotListeners.get('sidebar.panellist')!();
    vi.advanceTimersByTime(60);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0].pluginSlots.map((slot: { module: string }) => slot.module)).toEqual(['insights']);
    dispose?.();
    expect(slotListeners.size).toBe(0);
  });
});
