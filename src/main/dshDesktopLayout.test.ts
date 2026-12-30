import { afterEach, expect, test, vi } from 'vitest';

import {
  BuiltinSessionViewId,
  DSH_SESSION_VIEW_PANEL_KIND,
  DshContextViewId,
  SessionExtensionIpc,
} from '../shared/dshEngine/sessionExtensions';
import { PREVIEW_ARGUMENT, WorkbenchIpc } from '../shared/dshEngine/workbench';
import { DshLayout } from './libs/dsh/desktopLayout';

const { sendToHost, send, expose } = vi.hoisted(() => ({ sendToHost: vi.fn(), send: vi.fn(), expose: vi.fn() }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: { on: vi.fn(), sendToHost, send },
}));

const base = 'http://127.0.0.1:5178/';
const panel = '#lobster-embed=1&panel=guizang-design&composer=product&lang=zh';
const state = { selected: 1 };

function setup(href: string, mainFrame = true, preview = false) {
  const replaceState = vi.fn();
  vi.stubGlobal('window', {
    location: new URL(href),
    history: { state, replaceState },
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('process', Object.create(process, {
    isMainFrame: { value: mainFrame },
    argv: { value: preview ? [PREVIEW_ARGUMENT] : [] },
  }));
  return replaceState;
}

afterEach(() => {
  sendToHost.mockClear();
  send.mockClear();
  expose.mockClear();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const sessionView = base + '#lobster-embed=1&panelKind=' + DSH_SESSION_VIEW_PANEL_KIND + '&sessionId=abc&view=';
test.each([
  [BuiltinSessionViewId.Trajectory, 'lobsterTrajectorySessionId'],
  [DshContextViewId.Context + '&contextPlugin=1', 'lobsterContextSessionId'],
  [DshContextViewId.Fleet + '&contextPlugin=1&prewarm=1', 'lobsterContextSessionId'],
  [DshContextViewId.Context, null],
  [DshContextViewId.Context + '&contextPlugin=1&full=1', null],
  ['custom&contextPlugin=1', null],
])('isolates scoped views from full catalog discovery for %s', async (hash, hint) => {
  setup(sessionView + hash);
  await import('./dshEmbedCatalogPreload');
  const message = vi.mocked(window.addEventListener).mock.calls.find(([event]) => event === 'message')?.[1];
  if (typeof message !== 'function') throw new Error('Expected a catalog listener');
  message.call(window, Object.assign(new Event('message'), {
    origin: window.location.origin, source: window, data: { type: SessionExtensionIpc.RuntimeCatalog },
  }));
  if (hint) {
    expect(expose).toHaveBeenCalledExactlyOnceWith(hint, 'abc');
    expect(send).not.toHaveBeenCalled();
  } else {
    expect(expose).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(SessionExtensionIpc.RuntimeCatalog, expect.any(Object));
  }
});

test('plugin panels request desktop layout after auth and preserve the panel and draft target', async () => {
  const replace = setup(base + '?locale=zh' + panel);
  await import('./dshEmbedCatalogPreload');
  expect(replace).toHaveBeenCalledExactlyOnceWith(state, '',
    base + `?locale=zh&${DshLayout.Query}=${DshLayout.Desktop}` + panel);
});

test.each([
  [base + panel, false],
  [base + '?token=example' + panel, true],
  [base + `?${DshLayout.Query}=${DshLayout.Desktop}` + panel, true],
  [base + '#panel=other', true],
  ['about:blank' + panel, true],
])('skip unrelated frames, auth and already restored URLs (%s, main=%s)', async (url, mainFrame) => {
  const replace = setup(url, mainFrame);
  await import('./dshEmbedCatalogPreload');
  expect(replace).not.toHaveBeenCalled();
});

test('reports the actual embedded panel before the load event and ignores duplicate changes', async () => {
  setup(base + panel);
  const root = { dataset: { lobsterEmbedTarget: 'main:gallery', lobsterEmbedReady: 'true' } };
  const disconnect = vi.fn();
  const observe = vi.fn();
  let report!: () => void;
  vi.stubGlobal('document', { documentElement: root });
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { report = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  await import('./dshEmbedCatalogPreload');
  const fire = (name: string) => {
    const listener = vi.mocked(window.addEventListener).mock.calls.find(([event]) => event === name)?.[1];
    if (typeof listener !== 'function') throw new Error('Missing listener for ' + name);
    listener.call(window, new Event(name));
  };
  fire('DOMContentLoaded');
  expect(observe).toHaveBeenCalledWith(root, {
    attributeFilter: ['data-lobster-embed-ready', 'data-lobster-embed-target'],
  });
  expect(sendToHost).toHaveBeenCalledExactlyOnceWith(WorkbenchIpc.EmbeddedReady, 'main:gallery');
  report();
  root.dataset.lobsterEmbedReady = 'missing';
  report();
  root.dataset.lobsterEmbedTarget = 'plugins-tab:stats';
  report();
  expect(sendToHost).toHaveBeenCalledTimes(1);
  root.dataset.lobsterEmbedReady = 'true';
  report();
  expect(sendToHost).toHaveBeenLastCalledWith(WorkbenchIpc.EmbeddedReady, 'plugins-tab:stats');
  expect(sendToHost).toHaveBeenCalledTimes(2);
  fire('pagehide');
  expect(disconnect).toHaveBeenCalledOnce();
});

test('conversation previews also select desktop layout and keep the fragment', async () => {
  const replace = setup(base + `?${DshLayout.Query}=mobile#chat`, true, true);
  await import('./dshWorkbenchPreload');
  expect(replace).toHaveBeenCalledExactlyOnceWith(state, '', base + `?${DshLayout.Query}=${DshLayout.Desktop}#chat`);
});

test('a standalone workbench keeps the upstream layout choice', async () => {
  const replace = setup(base);
  await import('./dshWorkbenchPreload');
  expect(replace).not.toHaveBeenCalled();
});
