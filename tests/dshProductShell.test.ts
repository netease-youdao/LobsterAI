import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { userAttachmentBlock } from '../src/shared/cowork/userAttachmentLines';
import { PreviewAction, PreviewTurnCommandKind, PreviewTurnCreditsState, WorkbenchIpc, WorkbenchOffice } from '../src/shared/dshEngine/workbench';
import { workbenchDocumentLinks } from '../src/shared/dshEngine/workbenchDocuments';
import { HOME_SHOWCASE_PRIMARY_ORDER } from '../src/shared/homeShowcase/constants';

const client = readFileSync('dsh-bundles/lobsterai-host/plugins/product-shell/client.js', 'utf8');
const origin = 'http://127.0.0.1:8011';
const SessionOpenState = { Loading: 'loading', Open: 'open', Error: 'error' } as const;
type SessionOpenState = typeof SessionOpenState[keyof typeof SessionOpenState];

function fixture(preview = true, observeQuestions = false) {
  const state = { allowed: true, ready: false, session: '', composer: true, sessions: { a: { id: 'a' }, b: { id: 'b' } } as Record<string, { id: string }> };
  const history: { openState: SessionOpenState; loadingOlder: boolean; hasMore: boolean } = {
    openState: SessionOpenState.Open, loadingOlder: false, hasMore: false,
  };
  let catalogChanged = () => {};
  let refreshing = false;
  const post = vi.fn();
  const openSession = vi.fn((id: string) => { state.session = id; });
  const startSession = vi.fn();
  const refresh = vi.fn(async () => { state.sessions.c = { id: 'c' }; });
  const register = vi.fn();
  const releaseSlot = vi.fn();
  const inject = vi.fn((name: string, install: () => void) => {
    install();
    return () => releaseSlot(name);
  });
  const command = { click: vi.fn(), getAttribute: () => 'false' };
  const editor = { focus: vi.fn() };
  const bar = { querySelector: (selector: string) => selector.startsWith('button') ? command : editor };
  const styles: { textContent: string; remove: () => void }[] = [];
  interface MockSvgNode {
    tag: string;
    attrs: Record<string, string>;
    children: MockSvgNode[];
    setAttribute: (key: string, value: string) => void;
    removeAttribute: (key: string) => void;
    getAttribute: (key: string) => string | undefined;
    replaceChildren: (...nodes: MockSvgNode[]) => void;
    cloneNode: () => MockSvgNode;
    replaceWith: (node: MockSvgNode) => void;
  }
  const symbols = new Map<string, MockSvgNode>();
  const createSvgNode = (tag: string, attrs: Record<string, string> = {}, children: MockSvgNode[] = []): MockSvgNode => {
    const node: MockSvgNode = {
      tag,
      attrs: { ...attrs },
      children: [...children],
      setAttribute: (key, value) => { node.attrs[key] = value; },
      removeAttribute: (key) => { delete node.attrs[key]; },
      getAttribute: key => node.attrs[key],
      replaceChildren: (...next) => { node.children = next; },
      cloneNode: () => createSvgNode(node.tag, node.attrs, node.children.map(child => child.cloneNode())),
      replaceWith: vi.fn((next: MockSvgNode) => {
        if (node.attrs.id) symbols.set(node.attrs.id, next);
      }),
    };
    return node;
  };
  for (const id of [
    'dsw-icon-flat-list-outline-regular',
    'dsw-icon-copy-outline-regular',
    'dsw-icon-branch-outline-regular',
    'dsw-icon-database-outline-regular',
  ]) {
    symbols.set(id, createSvgNode('symbol', { id, 'stroke-width': '1', stroke: 'currentColor' }, [
      createSvgNode('path', { d: 'M0 0' }),
    ]));
  }
  interface Node {
    type?: unknown;
    props: Record<string, unknown> & { onClick?: (event?: unknown) => void };
    children: (Node | string | boolean | null | undefined)[];
  }
  const hookStates: unknown[] = [];
  let hookCursor = 0;
  const resetHooks = () => { hookCursor = 0; };
  const flushSync = vi.fn((apply: () => void) => apply());
  const react = {
    flushSync,
    MarkdownText: 'MarkdownText',
    FileTypeIcon: 'FileTypeIcon',
    createElement: (type: unknown, props: Node['props'], ...children: Node['children']) => {
      const normalized = { type, props: props ?? {}, children: children.flat() };
      if (typeof type === 'function') return type({ ...(props ?? {}), children: normalized.children });
      return normalized;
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
    useEffect: () => undefined,
    useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(),
    useId: () => 'lob-id-1',
    useSyncExternalStore: (_watch: unknown, read: () => unknown) => read(),
  };
  let receive: (event: unknown) => void;
  let dragenter: typeof receive;
  let modal = false;
  let dispose = () => {};
  let panelChanged = () => {};
  let expanded = false;
  const toggleExpanded = vi.fn(() => { expanded = !expanded; });
  const disconnect = vi.fn();
  class PanelObserver {
    constructor(changed: () => void) { panelChanged = changed; }
    observe() {}
    disconnect = disconnect;
  }
  const textRule = vi.fn();
  const registerFileViewer = vi.fn();
  const pager = vi.fn(() => null);
  const questions = new Map<string, unknown>();
  let syncQuestion = () => {};
  const ctx = {
    inject: (names: string[], apply: (scope: unknown) => void) => {
      // Cordis returns a child Fiber even when the service is still unavailable.
      if (names.includes('configForms')) return { dispose: vi.fn() };
      if (observeQuestions && names.includes('uiSession')) {
        apply({ uiSession: { pendingInteractions: {
          getSnapshot: () => questions,
          subscribe: (listener: () => void) => { syncQuestion = listener; return () => {}; },
        } } });
      }
      if (names.includes('betterSidebar')) {
        apply({ betterSidebar: { registerFileViewer, getFileViewers: () => [{ id: 'code', component: pager }] } });
      }
      if (names.includes('uiConversation')) apply({ uiConversation: { userText: { register: textRule } } });
    },
    on: vi.fn(),
    uiWorkspace: { openSession, startSession },
    slots: {
      inject, register,
      entriesOfSlot: () => [{ options: { id: 'zh-slash' } }],
    },
    sidebarRight: { mounted: { getSnapshot: () => state.session }, isExpanded: () => expanded, toggleExpanded },
    sessions: {
      binding: (id: string) => id === state.session ? { session: { getSnapshot: () => history } } : undefined,
      refresh,
      list: {
        getSnapshot: () => ({
          phase: state.ready ? 'ready' : 'loading', state: refreshing ? 'loading' : 'idle', byId: state.sessions,
        }),
        subscribe: (fn: () => void) => {
          catalogChanged = fn;
          return () => { catalogChanged = () => {}; };
        },
      },
    },
    workspaces: { list: { getSnapshot: () => ({ phase: 'ready', archivedSessionIds: [] }) } },
    effect: (start: () => () => void) => { dispose = start(); },
  };
  const viewport = { clientHeight: 620, scrollHeight: 620 };
  const document = {
    createElement: () => {
      const el = { textContent: '', remove: vi.fn(), setAttribute: vi.fn() };
      styles.push(el);
      return el;
    },
    createElementNS: (_ns: string, tag: string) => createSvgNode(tag),
    head: { append: vi.fn() },
    documentElement: { style: {} }, body: { toggleAttribute: vi.fn() },
    querySelector: (selector: string) => {
      if (selector.includes('data-conversation-scroll')) return viewport;
      if (selector === '[aria-modal="true"]') return modal;
      if (selector.includes('data-sidebar-right-panel')) {
        return expanded && state.session && selector.includes(`"${state.session}"`) ? {} : null;
      }
      const symbolMatch = selector.match(/#(dsw-icon-[a-z-]+)$/);
      if (symbolMatch) return symbols.get(symbolMatch[1]) ?? null;
      return selector.includes('composer.bar') ? (state.composer ? bar : null) : true;
    },
  };
  const window = {
    innerWidth: 1020, innerHeight: 671,
    lobsterWorkbenchPreview: preview ? { canOpen: async () => state.allowed, userAttachmentBlock, documentLinks: workbenchDocumentLinks } : undefined,
    __ModuleLoader__: { load: (spec: { factory(load: () => object): { apply(value: unknown): void } }) =>
      spec.factory(() => react).apply(ctx) },
    addEventListener: (name: string, fn: typeof receive) => {
      if (name === 'message') receive = fn;
      if (name === 'dragenter') dragenter = fn;
    },
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
    removeEventListener: vi.fn((name: string, fn: typeof receive) => {
      if (name === 'message' && receive === fn) receive = () => {};
    }),
    setTimeout, clearTimeout, location: { origin }, postMessage: post,
  };
  runInNewContext(client, { window, document, location: window.location, MutationObserver: PanelObserver });
  const send = (id: string, sessionId = '', source = window, nativeInput = !sessionId, unifiedRightbar = false) => receive({
    source, origin, data: { type: WorkbenchIpc.Navigate, request: {
      id, sessionId, preview: { collapsed: false, mac: true, language: 'zh', dark: false, nativeInput, unifiedRightbar },
    } },
  });
  const render = (name: string, id?: string, props?: Record<string, unknown>) => {
    resetHooks();
    return register.mock.calls.find(
      ([meta]) => meta.name === name && (id === undefined || meta.id === id),
    )?.[1](props) as Node | null;
  };
  const sendTurnMeta = (statePayload: unknown) => receive({
    source: window, origin, data: { type: WorkbenchIpc.PreviewTurnMeta, state: statePayload },
  });
  const collapse = (artifactsOpen = false) => receive({
    source: window, origin, data: { type: WorkbenchIpc.PreviewSidebar, collapsed: true, artifactsOpen },
  });
  return {
    history, window, viewport,
    setQuestion: (item?: unknown) => {
      if (item) questions.set(state.session, item);
      else questions.delete(state.session);
      syncQuestion();
    },
    post, register, releaseSlot, render, collapse, openSession, startSession, refresh, styles, state, send, sendTurnMeta, flushSync, textRule,
    dispose, command, editor, hookStates, registerFileViewer, pager, resetHooks,
    drag: (types: string[], isTrusted = true, transcript = true) =>
      dragenter({ isTrusted, dataTransfer: { types }, target: { closest: () => transcript } }),
    modal: (open: boolean) => { modal = open; },
    unlisten: window.removeEventListener,
    setRefreshing: (value: boolean) => { refreshing = value; catalogChanged(); },
    toggleExpanded, disconnect, showPlugin: () => { expanded = true; panelChanged(); },
    setExpandedSilent: (value: boolean) => { expanded = value; },
    body: document.body, getSymbol: (id: string) => symbols.get(id),
  };
}

describe('DSH product shell client', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test('releases the navigation listener and pending session checks when the shell unloads', async () => {
    const f = fixture();
    f.send('pending', 'a');
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    f.dispose();
    expect(f.unlisten).toHaveBeenCalledWith('message', expect.any(Function));
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.styles[0].remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);

    f.state.ready = true;
    f.send('next', 'b');
    await vi.advanceTimersByTimeAsync(100);
    expect(f.openSession).not.toHaveBeenCalled();
  });

  test('limits the Better Sidebar file viewer to preview and preserves its read-only pager', () => {
    expect(fixture(false).registerFileViewer).not.toHaveBeenCalled();
    const f = fixture();
    expect(f.registerFileViewer).toHaveBeenCalledTimes(1);
    const viewer = f.registerFileViewer.mock.calls[0][0];
    expect(viewer).toMatchObject({ exts: [], fetchStrategy: 'fsRead', priority: 100 });
    const markdown = { path: 'Example.MD', content: '# Title' };
    const view = viewer.component(markdown);
    const body = view.children[1].children[0];
    expect(body).toMatchObject({ type: 'MarkdownText', props: { text: markdown.content, omitHtml: true } });
    view.children[0].children[1].props.onClick();
    f.resetHooks();
    expect(viewer.component(markdown).children[1].children[0]).toMatchObject({ type: 'pre', children: [markdown.content] });
    const html = { path: 'file.html', content: '<b>untrusted</b>' };
    expect(viewer.component(html).children[1].children[0]).toMatchObject({ type: 'pre', children: [html.content] });
    expect(f.pager).not.toHaveBeenCalled();
    const largeFile = { reason: 'line', size: 64000 };
    viewer.component({ ...html, largeFile });
    expect(f.pager).toHaveBeenCalledWith(expect.objectContaining({ viewerId: 'code', largeFile }));
  });

  test('retains the closing reply document card across panel changes without using other turns', () => {
    const f = fixture();
    const render = (text: string) => {
      const blocks = [{ kind: 'reasoning', text: '[hidden](private.docx)' }, { kind: 'text', text }];
      const turn = { data: new Map([['turn-tail', { closing: { blocks } }]]) };
      return f.render('conversation.chat.turnTail', 'lobster-documents', { turn });
    };
    const reply = '[PPT](file:///work/My%20Files/老人与海.pptx)';
    const card = { type: 'button', props: { title: '/work/My Files/老人与海.pptx', 'data-lob-document': WorkbenchOffice.Slides } };
    expect(render(reply)?.children).toMatchObject([card]);
    f.collapse(true);
    expect(render(reply)?.children).toMatchObject([card]);
    expect(render('no documents')).toBeNull();
    const css = f.styles[0]?.textContent ?? '';
    expect(css).toContain('.lob-file-list:not(.lob-documents) button.lob-file:is(:hover,:focus-visible)');
    expect(css).toContain('.lob-documents button.lob-file:hover {');
    expect(css).not.toContain('.lob-file-list button.lob-file:is(:hover,:focus-visible)');
    f.dispose();
  });

  test('shows mixed reply files with native icons and expands the long list on demand', () => {
    const f = fixture();
    const paths = ['dist/index.html', 'film/preview.mp4', 'cover.jpg', 'shots/ui.png', 'shots/mobile/ui.png', 'README.md'];
    const text = paths.map(file => '[查看](file:///work/' + file + ')').join(' ');
    const turn = { data: new Map([['turn-tail', { closing: { blocks: [{ kind: 'text', text }] } }]]) };
    const render = () => f.render('conversation.chat.turnTail', 'lobster-documents', { turn })!.children;
    const collapsed = render();
    expect(collapsed).toHaveLength(5);
    expect(JSON.stringify(collapsed)).toContain('FileTypeIcon');
    const toggle = collapsed[collapsed.length - 1] as { props: { onClick(): void } };
    toggle.props.onClick();
    expect(render().slice(0, -1)).toMatchObject(paths.map(file => ({ props: { title: '/work/' + file } })));
    toggle.props.onClick();
    expect(render()).toHaveLength(5);
    f.dispose();
  });

  test('renders only trailing attachment lines as local cards for the active product user message', async () => {
    const f = fixture();
    f.state.ready = true;
    f.send('product', 'a');
    await vi.advanceTimersByTimeAsync(180);
    const rule = f.textRule.mock.calls.find(([entry]) => entry.id === 'lobster-attachments')?.[0];
    const file = '/tmp/meeting.txt';
    const text = 'Review\n\nInput Files: ' + file;
    const node = rule.match(text, 0);
    expect(node).toMatchObject({ start: 6, end: text.length });
    expect(rule.match(text, text.length)).toBeUndefined();
    expect(rule.match(text + '\nthis is an example', 0)).toBeUndefined();
    const render = () => f.render('conversation.user.text.node', undefined, { node, interactive: true });
    expect(render()?.children[0]).toMatchObject({ type: 'span' });
    f.sendTurnMeta({ files: [{ name: 'meeting.txt', isDirectory: false, label: '文本文件', color: '#94A3B8' }] });
    expect(render()?.children[0]).toMatchObject({ type: 'button', props: { 'data-lob-attachment': file } });
    expect(JSON.stringify(render())).toContain('文本文件');
    f.send('other', 'b');
    expect(render()?.children[0]).toMatchObject({ type: 'span' });
    f.dispose();
  });

  test('repeats only the live blocking card identity and stops on withdrawal or a session switch', async () => {
    const f = fixture(true, true);
    f.state.ready = true;
    f.send('product', 'a');
    await vi.advanceTimersByTimeAsync(180);
    f.collapse();
    f.post.mockClear();
    const announce = () => f.setQuestion({ kind: 'question', questions: [{ id: 'blocking', question: 'private' }] });
    const cards = () => f.post.mock.calls.flatMap(([value]) => value.question ? [value.question] : []);
    announce();
    expect(cards()).toEqual([{ ids: ['blocking'] }]);
    await vi.advanceTimersByTimeAsync(150);
    expect(cards()).toHaveLength(2);
    f.setQuestion();
    await vi.advanceTimersByTimeAsync(1000);
    expect(cards()).toHaveLength(2);
    announce();
    f.state.session = 'b';
    await vi.advanceTimersByTimeAsync(1000);
    expect(cards()).toHaveLength(3);
  });

  test('hands off the right pane only for the visible session and preserves native tabs on return', async () => {
    const f = fixture();
    f.state.ready = true;
    f.send('product', 'a');
    await vi.advanceTimersByTimeAsync(180);
    f.showPlugin();
    f.collapse(true);
    expect(f.toggleExpanded).toHaveBeenCalledOnce();
    f.collapse(true);
    expect(f.toggleExpanded).toHaveBeenCalledOnce();
    expect(f.body.toggleAttribute).toHaveBeenCalledWith('data-lob-artifacts-open', true);
    f.post.mockClear();
    f.state.session = 'b';
    f.showPlugin();
    expect(f.post).not.toHaveBeenCalled();
    f.state.session = 'a';
    f.showPlugin();
    expect(f.post).toHaveBeenCalledExactlyOnceWith({
      type: WorkbenchIpc.PreviewInteraction, sessionId: 'a', pluginPanelOpen: true,
    }, origin);
    f.collapse(false);
    f.showPlugin();
    expect(f.post).toHaveBeenCalledOnce();
    f.dispose();
    expect(f.disconnect).toHaveBeenCalledOnce();
  });

  test('keeps the native editor out of the way on a regular conversation and never triggers its menu', async () => {
    const f = fixture();
    f.state.ready = true;
    f.send('product', 'a');
    await vi.advanceTimersByTimeAsync(180);
    expect(f.body.toggleAttribute).toHaveBeenCalledWith('data-lob-product-input', true);
    f.send('resume', 'a');
    await vi.advanceTimersByTimeAsync(180);
    expect(f.command.click).not.toHaveBeenCalled();
    expect(f.editor.focus).not.toHaveBeenCalled();
    expect(f.openSession).toHaveBeenCalledOnce();
    f.dispose();
  });

  test('omits the duplicate rail and releases the native editor only once when requested', async () => {
    const f = fixture();
    f.state.ready = true;
    const composer = 'conversation.composer.bar';
    for (const name of ['sidebar', composer]) {
      expect(f.register).toHaveBeenCalledWith({ name, priority: -100 }, expect.any(Function));
      expect(f.render(name)).toBeNull();
    }
    f.send('product', 'a');
    await vi.advanceTimersByTimeAsync(100);
    expect(f.releaseSlot).not.toHaveBeenCalled();
    f.send('native', 'a', undefined, true);
    await vi.advanceTimersByTimeAsync(100);
    f.send('product-again', 'b');
    f.send('native-again', 'b', undefined, true);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.releaseSlot).toHaveBeenCalledExactlyOnceWith(composer);
    f.dispose();
  });

  test('mounts the native file intake only for a real file entering a visible conversation', async () => {
    const f = fixture();
    f.drag(['Files']);
    f.state.ready = true;
    f.send('product', 'a');
    await vi.advanceTimersByTimeAsync(100);
    f.drag(['Files'], false);
    f.drag(['Files'], true, false);
    f.drag(['text/plain']);
    f.drag(['Files', 'application/x-dsh-file']);
    f.modal(true);
    f.drag(['Files']);
    f.modal(false);
    expect(f.releaseSlot).not.toHaveBeenCalled();
    f.drag(['Files']);
    expect(f.flushSync).toHaveBeenCalledOnce();
    f.drag(['Files']);
    f.send('native', 'a', undefined, true);
    await vi.advanceTimersByTimeAsync(100);
    expect(f.releaseSlot).toHaveBeenCalledExactlyOnceWith('conversation.composer.bar');
    expect(f.editor.focus).not.toHaveBeenCalled();
    f.dispose();
    expect(f.unlisten).toHaveBeenCalledWith('dragenter', expect.any(Function), true);
  });

  test('leaves ordinary DSH and embedded plugin clients untouched', () => {
    const f = fixture(false);
    expect(f.register).not.toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
  });

  test('uses host navigation and routes the five home cards to the real product galleries', () => {
    const f = fixture();
    f.state.ready = true;
    f.send('home');
    expect(f.register.mock.calls.some(([entry]) => entry.name.startsWith('sidebar.'))).toBe(false);
    const cards = (f.render('conversation.hero.brand.mark')?.children[1] as { children?: { props: { onClick?: () => void } }[] })?.children;
    expect(cards).toHaveLength(HOME_SHOWCASE_PRIMARY_ORDER.length);
    for (const [index, id] of HOME_SHOWCASE_PRIMARY_ORDER.entries()) {
      cards?.[index].props.onClick?.();
      expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.PreviewAction, action: id }, origin);
      expect(Object.values(PreviewAction)).toContain(id);
    }
    expect(f.render('shell.overlay')).toBeNull();
    f.collapse();
    (f.render('shell.overlay')?.children[0] as { props: { onClick?: () => void } })?.props.onClick?.();
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.PreviewAction, action: PreviewAction.ToggleSidebar }, origin);
    expect(f.register.mock.calls.filter(([meta]) => meta.name === 'conversation.session.header.corner')).toHaveLength(1);
    expect(f.register.mock.calls.some(([meta]) => meta.id === 'lobster-artifacts')).toBe(false);
    f.render('conversation.session.header.corner')?.props.onClick?.();
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.PreviewAction, action: PreviewAction.Artifacts }, origin);
    f.collapse(true);
    expect(f.render('conversation.session.header.corner')).toBeNull();
    f.collapse(false);
    expect(f.render('conversation.session.header.corner')?.props['aria-label']).toBe('打开预览面板');
    f.dispose();
  });

  test('adopts an already mounted draft without reopening its panels', async () => {
    const f = fixture();
    f.state.ready = true;
    f.send('home');
    f.state.session = 'a';
    f.send('adopt', 'a');
    await vi.advanceTimersByTimeAsync(100);
    expect(f.openSession).not.toHaveBeenCalled();
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'adopt', matched: true }, origin);
    f.dispose();
  });

  test('waits for the real composer on first mount and preserves open panels on resume', async () => {
    const f = fixture();
    expect(f.post).toHaveBeenCalledWith({ type: WorkbenchIpc.Ready, preview: true }, origin);
    f.state.composer = false;
    f.send('home');
    f.state.ready = true;
    await vi.advanceTimersByTimeAsync(180);
    expect(f.post).toHaveBeenCalledOnce();
    f.state.composer = true;
    await vi.advanceTimersByTimeAsync(60);
    expect(f.post).toHaveBeenCalledWith({ type: WorkbenchIpc.Reply, id: 'home', matched: true }, origin);
    f.state.composer = false;
    f.send('after-settings');
    expect(f.post).toHaveBeenCalledWith({ type: WorkbenchIpc.Reply, id: 'after-settings', matched: true }, origin);
    expect(f.startSession).not.toHaveBeenCalled();
    expect(f.openSession).not.toHaveBeenCalled();
    f.dispose();
  });

  test('only opens the latest validated task and refuses stale bindings', async () => {
    const f = fixture();
    f.state.ready = true;
    f.send('first', 'a');
    f.send('last', 'b');
    await vi.advanceTimersByTimeAsync(180);
    expect(f.openSession.mock.calls).toEqual([['b']]);
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'last', matched: true }, origin);
    f.state.allowed = false;
    f.send('revoked', 'a');
    await vi.advanceTimersByTimeAsync(180);
    expect(f.openSession).toHaveBeenCalledOnce();
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'revoked', matched: false }, origin);
    f.dispose();
  });

  test('hides redundant DSH chrome, marks header controls no-drag, and applies LobsterAI icons', () => {
    const f = fixture();
    expect(f.render('conversation.session.header.actions', 'agent-preset')).toBeNull();
    expect(f.render('conversation.session.header.actions', 'mobile-nav-toggle')).toBeNull();
    expect(f.render('conversation.chat.assistant-actions', 'feedback')).toBeNull();
    const css = f.styles[0]?.textContent ?? '';
    expect(css).toContain('[data-mobile-nav="toggle"]');
    expect(css).toContain('[data-plugin="@deepseek-ai/dsh-client-ui-chat"] > div > div > nav[aria-label] button[data-index]::before');
    expect(css).toContain('transition-property:transform;');
    expect(css).toContain('[data-slot="conversation.header"] :is(button,a,nav,input,[role],[contenteditable]) *');
    expect(css).toContain('-webkit-app-region:no-drag');
    expect(css).toContain('app-region:no-drag');
    // Aligns header action icons with the original Cowork UI:
    // hides redundant sessionHeader ellipsis, renders chevron-down on overflow trigger,
    // and replaces header/message sprite icons with LobsterAI artwork.
    expect(css).toContain('[data-slot="conversation.session.header"] [data-context-menu-trigger] { display:none !important; }');
    expect(css).toContain('[data-slot="conversation.session.header"] > div:has(> [role="tablist"]) button[aria-haspopup="menu"]::before');
    expect(f.getSymbol('dsw-icon-flat-list-outline-regular')?.attrs).toMatchObject({ 'stroke-width': '1.3', 'data-lob-icon': 'session-context' });
    expect(f.getSymbol('dsw-icon-flat-list-outline-regular')?.children.map(node => node.tag)).toEqual(['circle', 'line', 'circle', 'line']);
    expect(f.getSymbol('dsw-icon-copy-outline-regular')?.attrs).toMatchObject({ viewBox: '0 0 34 34', 'data-lob-icon': 'message-copy' });
    expect(f.getSymbol('dsw-icon-copy-outline-regular')?.attrs.stroke).toBeUndefined();
    expect(f.getSymbol('dsw-icon-branch-outline-regular')?.attrs).toMatchObject({ viewBox: '1.5 1.5 21 21', 'data-lob-icon': 'message-fork' });
    expect(f.getSymbol('dsw-icon-database-outline-regular')?.attrs).toMatchObject({ viewBox: '-0.5 -0.5 26 26', 'data-lob-icon': 'turn-credits' });
    f.dispose();
    for (const id of [
      'dsw-icon-flat-list-outline-regular',
      'dsw-icon-copy-outline-regular',
      'dsw-icon-branch-outline-regular',
      'dsw-icon-database-outline-regular',
    ]) {
      expect(f.getSymbol(id)?.attrs['data-lob-icon']).toBeUndefined();
      expect(f.getSymbol(id)?.children.map(node => node.tag)).toEqual(['path']);
    }
  });

  test('waits for a superseded RC.1 list pull before refreshing the selected session', async () => {
    const f = fixture();
    f.state.ready = true;
    f.setRefreshing(true);
    f.send('superseded', 'other');
    f.send('requested', 'c');
    await vi.advanceTimersByTimeAsync(64);
    expect(f.refresh).not.toHaveBeenCalled();
    f.setRefreshing(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.refresh).toHaveBeenCalledOnce();
    expect(f.openSession).toHaveBeenCalledExactlyOnceWith('c');
    await vi.advanceTimersByTimeAsync(32);
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'requested', matched: true }, origin);
    f.dispose();
  });

  test('keeps replay and short-page fill hidden until the target has completed layout', async () => {
    const f = fixture();
    f.state.ready = true;
    f.history.openState = SessionOpenState.Loading;
    f.post.mockClear();
    f.send('first', 'a');
    await vi.advanceTimersByTimeAsync(4_096);
    expect(f.openSession).toHaveBeenCalledExactlyOnceWith('a');
    expect(f.post).not.toHaveBeenCalled();
    f.history.openState = SessionOpenState.Open;
    await vi.advanceTimersByTimeAsync(16);
    f.history.loadingOlder = true;
    await vi.advanceTimersByTimeAsync(64);
    expect(f.post).not.toHaveBeenCalled();
    f.history.loadingOlder = false;
    await vi.advanceTimersByTimeAsync(32);
    expect(f.post).toHaveBeenCalledExactlyOnceWith({ type: WorkbenchIpc.Reply, id: 'first', matched: true }, origin);
    f.dispose();
  });

  test('drops a superseded layout and rejects a failed replay so the desktop can recover', async () => {
    const f = fixture();
    f.state.ready = true;
    f.post.mockClear();
    f.send('first', 'a');
    await vi.advanceTimersByTimeAsync(16);
    f.send('second', 'b');
    f.history.openState = SessionOpenState.Error;
    await vi.advanceTimersByTimeAsync(64);
    expect(f.post).toHaveBeenCalledExactlyOnceWith({ type: WorkbenchIpc.Reply, id: 'second', matched: false }, origin);
    f.dispose();
  });

  test('lets the first viewport measurement start a short-page fill after session open', async () => {
    const f = fixture();
    f.state.ready = true;
    f.history.hasMore = true;
    let measure = () => {};
    const disconnect = vi.fn();
    Object.assign(f.window, {
      ResizeObserver: class {
        constructor(callback: () => void) { measure = callback; }
        observe = vi.fn();
        disconnect = disconnect;
      },
    });
    f.post.mockClear();
    f.send('paged', 'a');
    await vi.advanceTimersByTimeAsync(54);
    expect(f.post).not.toHaveBeenCalled();
    measure();
    f.history.loadingOlder = true;
    await vi.advanceTimersByTimeAsync(48);
    expect(disconnect).toHaveBeenCalled();
    expect(f.post).not.toHaveBeenCalled();
    f.viewport.scrollHeight = 1_200;
    f.history.loadingOlder = false;
    await vi.advanceTimersByTimeAsync(48);
    expect(f.post).toHaveBeenCalledExactlyOnceWith({ type: WorkbenchIpc.Reply, id: 'paged', matched: true }, origin);
    f.viewport.scrollHeight = f.viewport.clientHeight;
    f.send('hidden', 'b');
    await vi.advanceTimersByTimeAsync(150);
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'hidden', matched: true }, origin);
    f.dispose();
  });

  test('waiting again for the same history requires a measured viewport and a completed replay', async () => {
    const f = fixture();
    f.state.ready = true;
    f.send('home');
    f.post.mockClear();
    f.history.openState = SessionOpenState.Loading;
    f.send('first', 'a');
    await vi.advanceTimersByTimeAsync(32);
    f.send('reopen', 'a');
    await vi.advanceTimersByTimeAsync(32);
    f.window.innerHeight = 0;
    f.history.openState = SessionOpenState.Open;
    await vi.advanceTimersByTimeAsync(32);
    expect(f.post).not.toHaveBeenCalled();
    f.window.innerHeight = 671;
    await vi.advanceTimersByTimeAsync(32);
    expect(f.openSession).toHaveBeenCalledOnce();
    expect(f.post).toHaveBeenCalledExactlyOnceWith({ type: WorkbenchIpc.Reply, id: 'reopen', matched: true }, origin);
    f.dispose();
  });

  test('replies after the first layout on warm switches and refreshes unlisted sessions once', async () => {
    const f = fixture();
    f.state.ready = true;
    f.send('warm-a', 'a');
    await vi.advanceTimersByTimeAsync(32);
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'warm-a', matched: true }, origin);
    expect(f.flushSync).not.toHaveBeenCalled();
    f.send('warm-b', 'b');
    await vi.advanceTimersByTimeAsync(32);
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'warm-b', matched: true }, origin);
    expect(f.flushSync).toHaveBeenCalledOnce();
    f.collapse();
    expect(f.post).toHaveBeenLastCalledWith({
      type: WorkbenchIpc.PreviewInteraction, sessionId: 'b', chineseSlash: true,
    }, origin);
    f.send('unlisted-c', 'c');
    expect(f.refresh).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60);
    expect(f.post).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Reply, id: 'unlisted-c', matched: true }, origin);
    f.dispose();
  });

  test('renders LobsterAI turn metadata, credits popover, and shadows DSH read-aloud via Cordis slots', () => {
    const f = fixture();
    const css = f.styles[0]?.textContent ?? '';
    expect(css).toContain('[data-turn-tail] [data-clock="end"] > span:last-child:not([data-slot]) { display:none !important; }');
    expect(css).toContain('container-type:inline-size;');

    const ts = new Date(2026, 3, 18, 21, 2).getTime();
    const timeline = {
      turnOrder: [1],
      turns: new Map([[1, {
        data: new Map([['turn-tail', {
          turn: 1,
          seq: 10,
          time: ts,
          closing: {
            finalNode: { messageId: 'dsh-msg-1', seq: 9 },
            blocks: [{ kind: 'text', text: 'Answer text' }],
            time: ts,
          },
        }]]),
      }]]),
    };
    const useChat = (selector: (snapshot: { timeline: typeof timeline }) => unknown) => selector({ timeline });

    // Before Cowork metadata arrives, date renders cleanly in LobsterAI format and TTS stays hidden.
    const fallbackTree = f.render('conversation.chat.assistant-actions', 'lobster-turn-meta', { messageId: 'dsh-msg-1', useChat });
    expect(fallbackTree?.props.className).toBe('lob-turn-meta');
    expect(f.render('conversation.chat.assistant-actions', 'read-aloud', { messageId: 'dsh-msg-1', useChat })).toBeNull();

    // After Cowork metadata syncs, model, credits chip, and LobsterAI TTS render and post commands.
    f.sendTurnMeta({
      sessionId: 'a',
      speechMessageId: null,
      speechStatus: 'idle',
      isLoggedIn: true,
      turns: [{
        turnIndex: 0,
        userMessageId: 'u-1',
        replyMessageId: 'a-1',
        timestamp: ts,
        fullDate: '2026/04/18 21:02',
        shortDate: '04/18 21:02',
        modelName: 'Kimi-K3.2-Flash',
        isBalanced: true,
        canSpeak: true,
        credits: {
          state: PreviewTurnCreditsState.Ready,
          chipLabel: '12.5 积分',
          viewDetailsLabel: '查看本轮消耗明细',
          title: '本轮消耗',
          totalValue: '12.5',
          unitLabel: '积分',
          copyLabel: '复制诊断信息',
          copiedLabel: '已复制',
          detailsLabel: '查看详情',
          diagnosticsJson: '{}',
          bars: [{ color: '#10b981', ratio: 1 }],
          models: [{ label: '文本模型', credits: '12.5', dotColor: '#10b981', tokens: [] }],
        },
      }],
    });

    const metaTree = f.render('conversation.chat.assistant-actions', 'lobster-turn-meta', { messageId: 'dsh-msg-1', useChat });
    expect(JSON.stringify(metaTree)).toContain('2026/04/18 21:02');
    expect(JSON.stringify(metaTree)).toContain('Kimi-K3.2-Flash');
    expect(JSON.stringify(metaTree)).toContain('12.5 积分');

    const ttsBtn = f.render('conversation.chat.assistant-actions', 'read-aloud', { messageId: 'dsh-msg-1', useChat });
    expect(ttsBtn?.props.className).toBe('lob-tts-btn');
    expect(ttsBtn?.props['aria-label']).toBe('朗读');
    ttsBtn?.props.onClick?.({ stopPropagation: vi.fn() });
    expect(f.post).toHaveBeenLastCalledWith({
      type: WorkbenchIpc.PreviewTurnCommand,
      command: { kind: PreviewTurnCommandKind.ToggleSpeech, messageId: 'a-1', text: 'Answer text' },
    }, origin);

    // Navigating to a different session clears stale turn metadata immediately.
    f.send('switch-b', 'b');
    expect(f.render('conversation.chat.assistant-actions', 'read-aloud', { messageId: 'dsh-msg-1', useChat })).toBeNull();
    f.dispose();
  });

  test('completes transcript readiness without stalling when hidden-view requestAnimationFrame is throttled', async () => {
    const f = fixture();
    // Simulate a hidden macOS WebContentsView where rAF is throttled to ~1 Hz.
    f.window.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 1_000);
    f.state.ready = true;
    f.history.openState = SessionOpenState.Loading;
    f.post.mockClear();
    f.send('throttled-a', 'a');
    await vi.advanceTimersByTimeAsync(16);
    expect(f.post).not.toHaveBeenCalled();
    f.history.openState = SessionOpenState.Open;
    await vi.advanceTimersByTimeAsync(32);
    expect(f.post).toHaveBeenCalledExactlyOnceWith({ type: WorkbenchIpc.Reply, id: 'throttled-a', matched: true }, origin);
    f.dispose();
  });

  test('unifiedRightbar corner toggle drives DSH sidebarRight directly and stays visible after switching to a collapsed session', () => {
    const f = fixture();
    f.state.ready = true;
    f.state.session = 'a';
    f.send('unified-a', 'a', f.window, false, true);
    const corner = f.render('conversation.session.header.corner', undefined, { sessionId: 'a' });
    expect(corner).not.toBeNull();
    corner?.props.onClick?.();
    expect(f.toggleExpanded).toHaveBeenCalledTimes(1);
    f.showPlugin();
    expect(f.render('conversation.session.header.corner', undefined, { sessionId: 'a' })).toBeNull();
    // 1) Even before mounted catches up from 'a' -> 'b', session 'b' sees its own collapsed state.
    expect(f.render('conversation.session.header.corner', undefined, { sessionId: 'b' })).not.toBeNull();
    // 2) After mounted switches to collapsed session 'b' without any panelObserver mutation, button stays visible.
    f.setExpandedSilent(false);
    f.state.session = 'b';
    const cornerB = f.render('conversation.session.header.corner', undefined, { sessionId: 'b' });
    expect(cornerB).not.toBeNull();
    f.dispose();
  });

  test('hides DSH sidebar track and spans main column unconditionally across wide viewports', () => {
    const f = fixture();
    const cssText = f.styles.map(el => el.textContent).join('\n');
    expect(cssText).toContain(':has(> [data-rightbar-col]) > :has(> [data-slot="sidebar"])');
    expect(cssText).toContain(':has(> [data-rightbar-col]) > :has([data-slot="main"])');
    expect(cssText).toContain(':has(> [data-rightbar-col]),');
    expect(cssText).toContain('--dsh-frame-leading-clearance:0px !important;');
    f.dispose();
  });
});
