import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { expect, test, vi } from 'vitest';

import { dsh } from '../package.json';
import { DshDurableEventType } from '../src/main/libs/agentEngine/dshExternalEventTranslator';
import { WorkbenchIpc } from '../src/shared/dshEngine/workbench';

const require = createRequire(import.meta.url);

function patched(patch: string, target: string, source: string, codec?: string): string {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'workbench-patch-'));
  const file = path.join(runtime, 'node_modules/@deepseek-ai', target);
  try {
    const { apply } = require(`../scripts/dsh-patches/${dsh.version}/${patch}.cjs`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'unsupported upstream shape');
    expect(() => apply(runtime)).toThrow(/Unexpected/);
    fs.writeFileSync(file, source);
    const codecFile = path.join(path.dirname(file), 'typert.host.js');
    if (codec) fs.writeFileSync(codecFile, codec);
    apply(runtime);
    if (codec) {
      const schema = fs.readFileSync(codecFile, 'utf8');
      expect(schema.match(/'lobsterSessionId': z.string/g)).toHaveLength(2);
      expect(schema.match(/"lobsterSessionId":/g)).toHaveLength(2);
      expect(schema.match(/'lobsterIncludeSubagents': z.boolean/g)).toHaveLength(2);
      expect(schema.match(/"lobsterIncludeSubagents":/g)).toHaveLength(2);
    }
    expect(apply(runtime)).toBe('already applied');
    return fs.readFileSync(file, 'utf8');
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
}

test('a fractional upward move detaches only in the preview, while layout clamping keeps following', () => {
  const source = patched('33-workbench-scroll', 'dsh-client-ui-chat/lib/client.js', `
    function read(metrics) {
      return{metrics,movedByReader:Math.abs(metrics.top-Math.min(this.observation.top,metrics.floor))>.5}
    }
    function sample(scroll) {
      if (!scroll.movedByReader || scroll.movedByReader&&Math.abs(scroll.metrics.top-scroll.metrics.floor)<1) return true;
      const followingTail=this.follow.sample(scroll.metrics,scroll.movedByReader)
      return followingTail
    }
    sample.call({follow:{sample:() => true}}, read.call({observation:{top:previous}}, {top,floor}))
  `);
  const follows = (top: number, previous = 120, floor = 120, preview = true) => runInNewContext(
    source, { top, previous, floor, window: { lobsterWorkbenchPreview: preview } },
  );
  expect(follows(119.5)).toBe(false);
  expect(follows(119.75)).toBe(false);
  expect(follows(115)).toBe(false);
  expect(follows(119.5, 119)).toBe(true);
  expect(follows(118, 120, 118)).toBe(true);
  expect(follows(119.5, 120, 120, false)).toBe(true);
});

function sessionListSource() {
  return patched('34-workbench-session-list', 'dsh-api-session-controller/lib/index.js', `
    const listState = {
      // The Host helper has no invocation. Only the Remote receiver sees the caller.
      ctx: { ...ctx, remoteAccess: { allows: () => true } }, summaryFor,
      async list(signal) {
\t\tsignal?.throwIfAborted();
\t\tconst records = await this.ctx.sessionQuery.listSessions(signal);
        const rows = [];
        for (const record of records) {
          const live = this.ctx.sessions.get(record.header.id);
          rows.push(this.summaryFor(live ?? record.header));
        }
        return rows;
      }
    };
    async function list(_request, signal) {
      return (await this.listState.list(signal)).filter(item => this.ctx.remoteAccess.allows({ kind: 'session', id: item.sessionId }));
    }
    list.bind({listState, ctx})
  `, [
    'let _deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema$value',
    "  'cursor': z.string().readonly().optional(),",
    "  'cursor': z.string().readonly().optional(),",
    '"cursor":{"type":"string"}',
    '"cursor":{"type":"string"}',
    "    'session/observeEvent':",
  ].join('\n'));
}

test('single-row list skips unrelated projections and still checks remote access', async () => {
  const source = sessionListSource();
  const ids = ['live', 'hidden', 'persisted', 'other'];
  const summaryFor = vi.fn(({ id }) => ({ sessionId: id }));
  const listSessions = vi.fn(async () => ids.map(id => ({ header: { id } })));
  const filterSessions = vi.fn(async ([filter]: [{ kind: string; values: string[] }]) =>
    ids.filter(id => filter.values.includes(id)).map(id => ({ header: { id } })));
  const ctx = {
    sessions: { get: (id: string) => ids.slice(0, 2).includes(id) ? { id } : undefined },
    remoteAccess: { allows: ({ id }: { id: string }) => id !== 'hidden' },
    sessionQuery: { listSessions, filterSessions },
  };
  const list = runInNewContext(source, { ctx, summaryFor });
  expect(await list({ lobsterSessionId: 'live' })).toEqual([{ sessionId: 'live' }]);
  expect(await list({ lobsterSessionId: 'hidden' })).toEqual([]);
  expect(listSessions).not.toHaveBeenCalled();
  expect(filterSessions).not.toHaveBeenCalled();
  summaryFor.mockClear();
  const signal = new AbortController().signal;
  expect(await list({ lobsterSessionId: 'persisted' }, signal)).toEqual([{ sessionId: 'persisted' }]);
  expect(filterSessions).toHaveBeenCalledWith([{ kind: 'id', values: ['persisted'] }], signal);
  expect(await list({ lobsterSessionId: 'missing' })).toEqual([]);
  expect(summaryFor).toHaveBeenCalledOnce();
  expect(listSessions).not.toHaveBeenCalled();
  expect(filterSessions).toHaveBeenCalledTimes(2);
  expect(await list({})).toHaveLength(3);
  expect(listSessions).toHaveBeenCalledOnce();
  await expect(list({ lobsterSessionId: 'live' }, AbortSignal.abort())).rejects.toThrow();
});

test('context walks only permitted parent and subagent links, even for a cold child', async () => {
  const selected = 'selected';
  const root = 'root';
  const hidden = 'hidden';
  const sibling = 'sibling';
  const denied = new Set([hidden]);
  const catalog = [
    { id: selected }, { id: hidden }, { id: sibling }, { id: 'remote', mode: 'external' },
  ];
  const summaryFor = vi.fn(({ id }: { id: string }) => ({
    sessionId: id,
    ...(id === root
      ? { projections: { values: { subagentCatalog: catalog } } }
      : { origin: 'subagent', parentSessionId: root }),
    ...(id === hidden ? { projections: { values: { subagentCatalog: [{ id: 'unreachable' }] } } } : {}),
  }));
  const listSessions = vi.fn();
  const filterSessions = vi.fn(async ([filter]: [{ values: string[] }]) =>
    filter.values.map(id => ({ header: { id } })));
  const ctx = {
    sessions: { get: (id: string) => id === root ? { id } : undefined },
    remoteAccess: { allows: ({ id }: { id: string }) => !denied.has(id) },
    sessionQuery: { listSessions, filterSessions },
  };
  const list = runInNewContext(sessionListSource(), { ctx, summaryFor });
  const family = { lobsterSessionId: selected, lobsterIncludeSubagents: true };
  const rows = await list(family);
  expect(rows.map((row: { sessionId: string }) => row.sessionId)).toEqual([selected, root, sibling]);
  expect(rows[1].projections.values.subagentCatalog).toEqual(catalog.filter(child => child.id !== hidden));
  expect(catalog).toHaveLength(4);
  expect(summaryFor).toHaveBeenCalledTimes(3);
  expect(filterSessions).toHaveBeenCalledTimes(2);
  denied.add(root);
  summaryFor.mockClear();
  expect(await list(family)).toEqual([rows[0]]);
  expect(summaryFor).toHaveBeenCalledOnce();
  expect(await list({ ...family, lobsterSessionId: hidden })).toEqual([]);
  expect(await list({ lobsterIncludeSubagents: true })).toEqual([]);
  expect(summaryFor).toHaveBeenCalledOnce();
  expect(await list({ lobsterSessionId: selected })).toHaveLength(1);
  await expect(list(family, AbortSignal.abort())).rejects.toThrow();
  expect(listSessions).not.toHaveBeenCalled();
});

test('trajectory and context scope refreshes to their binding, other clients keep the regular list', async () => {
  const source = patched('44-trajectory-list', 'dsh-api-session-controller/lib/client.js',
    '(async function refresh() { return await this.remote.session.list({}); })');
  const list = vi.fn();
  const remote = { session: { list } };
  const sessionId = 'session-trajectory';
  for (const window of [undefined, {}, { lobsterWorkbenchPreview: true }, { lobsterTrajectorySessionId: sessionId }]) {
    const refresh = runInNewContext(source, { window });
    await refresh.call({ remote });
    expect(list).toHaveBeenLastCalledWith(window?.lobsterTrajectorySessionId ? { lobsterSessionId: sessionId } : {});
  }
  const refresh = runInNewContext(source, { window: { lobsterContextSessionId: sessionId } });
  list.mockClear();
  await refresh.call({ remote });
  await refresh.call({ remote });
  expect(list.mock.calls).toEqual(Array(2).fill([{ lobsterSessionId: sessionId, lobsterIncludeSubagents: true }]));
});

const clients = [
  { lobsterWorkbenchPreview: true }, { lobsterTrajectorySessionId: 'session-trajectory' },
  { lobsterContextSessionId: 'session-context' }, {},
];

test('defers grammar initialization in a workbench or session view and tokenizes real code on demand', () => {
  const source = patched('35-workbench-highlighting', 'dsh-client-ui-primitives/lib/client.js', [
    'const BOOT_GRAMMAR_WARMUPS = [{code:"sample"}];',
    'let singleton;',
    'function highlighter() {',
    '  if (singleton) return singleton;',
    '  const instance = createHighlighter();',
    '  for(const sample of BOOT_GRAMMAR_WARMUPS)instance.codeToTokens(sample.code,{});',
    '  return singleton = instance;',
    '}',
    'if(typeof requestIdleCallback===`function`)requestIdleCallback(()=>{highlighter()});else setTimeout(()=>{highlighter()},0).unref?.();',
    'code => highlighter().codeToTokens(code, {})',
  ].join('\n'));
  for (const window of clients) {
    const preview = window.lobsterWorkbenchPreview || window.lobsterTrajectorySessionId || window.lobsterContextSessionId;
    const tokenize = vi.fn();
    const createHighlighter = vi.fn(() => ({ codeToTokens: tokenize }));
    const requestIdleCallback = vi.fn((run: () => void) => run());
    const highlight = runInNewContext(source, {
      window, requestIdleCallback, createHighlighter,
    });
    expect(createHighlighter).toHaveBeenCalledTimes(preview ? 0 : 1);
    expect(requestIdleCallback).toHaveBeenCalledTimes(preview ? 0 : 1);
    highlight('const value = 42');
    highlight('let x = value');
    expect(createHighlighter).toHaveBeenCalledOnce();
    expect(tokenize.mock.calls.map(call => call[0])).toEqual([
      ...(preview ? [] : ['sample']), 'const value = 42', 'let x = value',
    ]);
  }
});

test('session views and previews wait for the host selection and still handle archives and explicit navigation', () => {
  const source = patched('36-workbench-navigation', 'dsh-client-ui-workspace/lib/client.js', [
    'const workspace = { clearArchivedCurrent, openSession,',
    '  watchNavigation(){let initial=`waiting`;const reconcile=()=>{',
    '    if(this.clearArchivedCurrent())return;if(initial!==`waiting`)return;',
    '    initial=`connecting`;restoreSelection();',
    '  };return reconcile}',
    '};workspace',
  ].join('\n'));
  for (const window of clients) {
    const preview = window.lobsterWorkbenchPreview || window.lobsterTrajectorySessionId || window.lobsterContextSessionId;
    const clearArchivedCurrent = vi.fn(() => false);
    const restoreSelection = vi.fn();
    const openSession = vi.fn();
    const workspace = runInNewContext(source, {
      window, clearArchivedCurrent, restoreSelection, openSession,
    });
    const reconcile = workspace.watchNavigation();
    reconcile();
    reconcile();
    expect(clearArchivedCurrent).toHaveBeenCalledTimes(2);
    expect(restoreSelection).toHaveBeenCalledTimes(preview ? 0 : 1);
    workspace.openSession('authorized');
    expect(openSession).toHaveBeenCalledWith('authorized');
  }
});

test('only the visible matching chat follows a successful desktop submission and releases the listener', () => {
  const source = patched('37-workbench-submission', 'dsh-client-ui-chat/lib/client.js', `
    const{listRef}=scroll;const focusTranscript=()=>({onClick:scroll.returnToBottom});
  `);
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();
  const window = { lobsterWorkbenchPreview: true, addEventListener, removeEventListener };
  const returnToBottom = vi.fn();
  const listRef = { current: { getClientRects: vi.fn(() => [1]) } };
  const scroll = { returnToBottom, listRef };
  const react = { useLayoutEffect: vi.fn((effect: () => (() => void) | undefined) => effect()) };
  const mount = () => runInNewContext(source, { react, window, scroll, sessionId: 'current' });
  mount();
  const [channel, follow] = addEventListener.mock.calls[0];
  expect(channel).toBe(WorkbenchIpc.PreviewSubmitted);
  follow({ detail: 'earlier' });
  listRef.current.getClientRects.mockReturnValueOnce([]);
  follow({ detail: 'current' });
  expect(returnToBottom).not.toHaveBeenCalled();
  follow({ detail: 'current' });
  expect(returnToBottom).toHaveBeenCalledOnce();
  react.useLayoutEffect.mock.results[0].value?.();
  expect(removeEventListener).toHaveBeenCalledExactlyOnceWith(channel, follow);
  window.lobsterWorkbenchPreview = false;
  mount();
  expect(addEventListener).toHaveBeenCalledOnce();
});

test('preview paging restores consumed history within native limits without retaining transcripts', async () => {
  const source = patched('39-workbench-history', 'dsh-api-session-controller/lib/client.js', `
    const HISTORY_PAGE_OPTIONS={maxMessages:500,turnWindow:{minMessages:50,minTurns:2}};
    const JUMP={...HISTORY_PAGE_OPTIONS,turnWindow:{...HISTORY_PAGE_OPTIONS.turnWindow,minMessages:200}};
    ({
      async open() { await events.open(HISTORY_PAGE_OPTIONS); },
      olderRequest:null,
      async loadOlder(options){const request=this.prepareOlder();await request?.promise},
      prepareOlder(){if(this.olderRequest!==null)return this.olderRequest;
        const request={beforeSeq:70};
        request.promise=(async()=>{await events.prepend({beforeSeq:request.beforeSeq,...HISTORY_PAGE_OPTIONS})})();
        return request;
      },
      older(entries,hasMore) { this.eventSource.prepend(entries,hasMore); },
      pages:[HISTORY_PAGE_OPTIONS,JUMP],
    })
  `);
  const defaults = { maxMessages: 500, turnWindow: { minMessages: 50, minTurns: 2 } };
  const page = (minMessages: number) => ({ ...defaults, turnWindow: { minMessages, minTurns: 2 } });
  for (const preview of [true, false, undefined]) {
    const events = { open: vi.fn(), prepend: vi.fn() };
    const session = runInNewContext(source, {
      events, window: preview === undefined ? undefined : { lobsterWorkbenchPreview: preview },
    });
    let entries = Array(80).fill({ event: { type: 'assistant/message' } });
    entries.push({ event: { type: 'turn/start' } });
    session.eventSource = { prepend: vi.fn(), getSnapshot: () => ({ entries }) };
    session.sessionId = 0;
    await session.open();
    expect(events.open).toHaveBeenLastCalledWith(preview ? page(4) : defaults);
    await session.loadOlder({ deferConsumption: true, lobsterScroll: true });
    expect(events.prepend).toHaveBeenLastCalledWith({ beforeSeq: 70, ...(preview ? page(8) : defaults) });
    await session.loadOlder();
    expect(events.prepend).toHaveBeenCalledWith({ beforeSeq: 70, ...(preview ? page(12) : defaults) });
    session.older(entries, true);
    expect(session.eventSource.prepend).toHaveBeenCalledWith(entries, true);
    await session.open();
    expect(events.open).toHaveBeenLastCalledWith(preview ? page(80) : defaults);
    session.sessionId = 1;
    session.older([], false);
    await session.open();
    expect(events.open).toHaveBeenLastCalledWith(preview ? page(4) : defaults);
    entries = Array(600).fill({ event: { type: 'user/message' } });
    for (let i = 1; i <= 10; i++) {
      session.sessionId = i;
      session.older(entries, false);
    }
    await session.open();
    expect(events.open).toHaveBeenLastCalledWith(preview ? page(500) : defaults);
    session.sessionId = 0;
    await session.open();
    expect(events.open).toHaveBeenLastCalledWith(preview ? page(4) : defaults);
    expect(session.pages).toEqual([defaults, page(200)]);
  }
});

test('a short preview fills once after layout without disturbing native reader paging', () => {
  const code = patched('40-workbench-viewport', 'dsh-client-ui-chat/lib/client.js', `
    function ChatView({useSession,scroll,sessionId,hasMore,running,loadingOlder,historyLoadStatus,turnNavigationItems}) {
      const{listRef}=scroll;
    }
    const actions={loadOlder:()=>{session.loadOlder({deferConsumption:true})}};
    const nav={request(input){this.historyRequested=true;input.loadOlder()}};
    ({render:props=>ChatView({...props,...actions}),manual:actions.loadOlder,
      page:intent=>{nav.historyIntent=intent;nav.request(actions)}})
  `);
  const loadOlder = vi.fn();
  const window = { lobsterWorkbenchPreview: false };
  const viewport = { isConnected: true, clientHeight: 0, scrollHeight: 0, scrollTop: 0 };
  const observed = vi.fn();
  const disconnected = vi.fn();
  let resize = () => {};
  let unmount: (() => void) | undefined;
  const ref = { current: null };
  const { render, manual, page } = runInNewContext(code, {
    window, session: { loadOlder },
    react: {
      useRef: () => ref,
      useLayoutEffect: (action: () => (() => void) | undefined) => {
        unmount?.();
        unmount = action();
      },
    },
    ResizeObserver: class {
      constructor(callback: () => void) { resize = callback; }
      observe = observed;
      disconnect = disconnected;
    },
  });
  const scroll = {
    initialized: true, followingTail: true, historyProcessing: false,
    listRef: { current: { closest: () => viewport } },
  };
  const props = { scroll, sessionId: 'a', hasMore: true, historyLoadStatus: 'idle', turnNavigationItems: [1, 2] };
  render(props);
  window.lobsterWorkbenchPreview = true;
  for (const condition of [{ hasMore: false }, { running: true }, { loadingOlder: true },
    { historyLoadStatus: 'error' }, { turnNavigationItems: [1, 2, 3] },
    { scroll: { ...scroll, followingTail: false } }, { scroll: { ...scroll, historyProcessing: true } }]) {
    render({ ...props, ...condition });
  }
  expect(observed).not.toHaveBeenCalled();
  render(props);
  const stale = resize;
  resize();
  expect(loadOlder).not.toHaveBeenCalled();
  Object.assign(viewport, { clientHeight: 600, scrollHeight: 800 });
  render(props);
  resize();
  expect(disconnected).toHaveBeenCalled();
  viewport.scrollHeight = 600;
  stale();
  resize();
  expect(loadOlder).not.toHaveBeenCalled();
  render(props);
  resize();
  resize();
  render(props);
  resize();
  expect(loadOlder.mock.calls).toEqual([[]]);
  render({ ...props, sessionId: 'b' });
  resize();
  manual();
  expect(loadOlder.mock.calls).toEqual([[], [], [{ deferConsumption: true }]]);
  page('manual');
  expect(loadOlder).toHaveBeenLastCalledWith({ deferConsumption: true });
  page('auto');
  expect(loadOlder).toHaveBeenLastCalledWith({ deferConsumption: true, lobsterScroll: true });
  window.lobsterWorkbenchPreview = false;
  page('auto');
  expect(loadOlder).toHaveBeenLastCalledWith({ deferConsumption: true });
});

test('AppFrame treats the left sidebar as unoccupied only inside the workbench preview', () => {
  const code = patched('42-workbench-sidebar', 'dsh-client-ui-layout/lib/client.js', `
    const sidebarOccupied={getSnapshot:()=>ctx.slots.entries(\`sidebar\`).length>0,subscribe:listener=>ctx.slots.subscribe(\`sidebar\`,listener)};
    sidebarOccupied
  `);
  const subscribe = vi.fn(() => () => {});
  let entries: unknown[] = [{ name: 'sidebar' }];
  const ctx = {
    slots: {
      entries: (key: string) => (key === 'sidebar' ? entries : []),
      subscribe,
    },
  };
  const win: { lobsterWorkbenchPreview?: unknown } = {};
  const occupied = runInNewContext(code, { ctx, window: win }) as {
    getSnapshot: () => boolean;
    subscribe: (listener: () => void) => () => void;
  };
  expect(occupied.getSnapshot()).toBe(true);
  entries = [];
  expect(occupied.getSnapshot()).toBe(false);
  entries = [{ name: 'sidebar' }, { name: 'sidebar', priority: -100 }];
  expect(occupied.getSnapshot()).toBe(true);
  win.lobsterWorkbenchPreview = { canOpen: () => true };
  expect(occupied.getSnapshot()).toBe(false);
  const listener = () => {};
  occupied.subscribe(listener);
  expect(subscribe).toHaveBeenCalledExactlyOnceWith('sidebar', listener);
});

test('todo projections settle live and replayed turns without mutating tool history or carrying reminders forward', async () => {
  const code = patched('43-turn-todos', 'dsh-tool-todo/lib/index.js', `
    async function installTodoReminder(ctx, config) {
      return {
        key: "todoReminder",
\t\tstateVersion: 1,
        apply: (state, event) => {
          if (event.type === "todo/write") { return { unfinishedTodos: event.data.todos, assistantMessagesSinceAnchor: 0 }; }
          return state;
        }
      };
    }
    const dock = ({
      key: "todos",
      apply: (state, event) => {
        if (event.type === "todo/write") return event.data.todos;
        if (event.type === "turn/start") return null;
        return state;
      },
      stateVersion: 2
\t});
    ({dock, installTodoReminder})
  `);
  const { dock, installTodoReminder } = runInNewContext(code);
  const status = { Active: 'in_progress', Pending: 'pending', Completed: 'completed' } as const;
  const items = [status.Completed, status.Active, status.Active, status.Pending].map(
    (value, index) => Object.freeze({ content: String(index), status: value }),
  );
  const written = dock.apply(null, { type: 'todo/write', data: { todos: items } });
  const end = (kind: string) => ({ type: DshDurableEventType.TurnEnd, data: { reason: { kind } } });
  const start = { type: DshDurableEventType.TurnStart };
  const success = end('completed');
  const done = items.slice(0, 1);
  expect(dock.stateVersion).toBe(3);
  expect(written).toBe(items);
  expect(dock.apply(written, success)).toBeNull();
  expect(dock.apply([items[3]], success)).toBeNull();
  expect(dock.apply(done, success)).toBe(done);
  expect(dock.apply(null, success)).toBeNull();
  expect(dock.apply(done, start)).toBeNull();
  const interruptions = ['aborted', 'error', 'interrupted', 'blocked', 'max-tokens', 'forked'].map(end);
  for (const event of interruptions) {
    expect(dock.apply(written, event)).toEqual([
      items[0], { ...items[1], status: status.Pending }, { ...items[2], status: status.Pending }, items[3],
    ]);
  }
  const reminder = await installTodoReminder();
  expect(reminder.stateVersion).toBe(2);
  const stale = { unfinishedTodos: items, assistantMessagesSinceAnchor: 64 };
  for (const boundary of [start, success, ...interruptions]) {
    expect(reminder.apply(stale, boundary)).toEqual({ unfinishedTodos: null, assistantMessagesSinceAnchor: 0 });
  }
});

// The published client owns docking in 0.4.0. Verify the shipped behaviour
// at the upgrade boundary without rewriting the upstream layout effects.
const ui = path.resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai');
test.skipIf(!fs.existsSync(ui))('the bundled client marks the scroll container without searching its descendants', () => {
  const client = (name: string) => fs.readFileSync(path.join(ui, 'dsh-client-ui-' + name, 'lib/client.js'), 'utf8');
  const panel = client('session-panel');
  const chat = client('conversation');
  for (const attr of ['data-session-panel-reserve', 'data-session-panel-moving']) {
    expect(panel).toContain('toggleAttribute(`' + attr + '`');
    expect(panel).toContain('removeAttribute(`' + attr + '`');
    expect(panel + chat).not.toMatch(new RegExp(':has\\([^)]*' + attr));
  }
  expect(chat).toContain('--dsh-composer-height:initial;--dsh-conversation-viewport-height:initial;');
});
