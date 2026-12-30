import { afterEach, expect, test, vi } from 'vitest';

import { RightSidebarSlotIpc } from '../shared/dshEngine/rightSidebarSlots';
import { PREVIEW_ARGUMENT, WorkbenchIpc } from '../shared/dshEngine/workbench';

const ipc = vi.hoisted(() => ({ on: vi.fn(), send: vi.fn(), getPathForFile: vi.fn(() => '/tmp/notes.txt') }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: ipc,
  webUtils: { getPathForFile: ipc.getPathForFile },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});

test('only trusted clicks on local links, file cards and Office buttons in the active session reach main', async () => {
  class Target {
    constructor(readonly title: string, readonly disabled = false, readonly href?: string, readonly card = false) {}
    hasAttribute(name: string) { return name === 'data-lob-document' && this.card; }
    closest(selector: string) {
      if (this.href) return selector === '[data-chat-flow] a[href^="file:" i]' && /^file:/i.test(this.href) ? this : null;
      return selector === '[data-chat-flow] button[title]' ? this : null;
    }
    getAttribute(name: string) { return name === 'href' ? this.href : null; }
  }
  const listen = vi.fn();
  vi.stubGlobal('Element', Target);
  vi.stubGlobal('window', {
    location: new URL('about:blank'),
    addEventListener: listen,
    postMessage: vi.fn(),
  });
  vi.stubGlobal('process', Object.create(process, {
    isMainFrame: { value: true },
    argv: { value: [PREVIEW_ARGUMENT] },
  }));
  await import('./dshWorkbenchPreload');
  const click = listen.mock.calls.find(([type, , capturing]) => type === 'click' && capturing)?.[1];
  const navigate = ipc.on.mock.calls.find(([channel]) => channel === WorkbenchIpc.Navigate)?.[1];
  function activate(target: Target, isTrusted: boolean, consumed = true) {
    const event = { target, isTrusted, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    click(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(Number(consumed));
    expect(event.stopImmediatePropagation).toHaveBeenCalledTimes(Number(consumed));
  }
  const slide = new Target('report.pptx');
  const anchor = new Target('wrong.pptx', false, new URL('file:///work/My%20Files/老人与海.pptx').href);
  activate(slide, true);
  activate(anchor, true);
  navigate({}, { sessionId: 'active' });
  activate(slide, false);
  activate(anchor, false);
  activate(new Target('', false, 'https://example.org/web.pptx'), true, false);
  activate(new Target('', false, 'file://server/share/deck.pptx'), true, false);
  const video = new Target('', false, 'file:///work/My%20Files/film.mp4');
  const card = new Target('shots/ui.png', false, undefined, true);
  activate(video, false);
  activate(card, false);
  activate(new Target('', false, 'file:///work/run.sh'), true, false);
  activate(new Target('notes.docx', true), true);
  activate(new Target('notes.md'), true, false);
  expect(ipc.send).not.toHaveBeenCalled();
  activate(video, true);
  activate(card, true);
  activate(slide, true);
  activate(anchor, true);
  navigate({}, null);
  activate(slide, true);
  activate(anchor, true);
  expect(ipc.send.mock.calls).toEqual([
    [WorkbenchIpc.PreviewDocument, 'active', '/work/My Files/film.mp4'],
    [WorkbenchIpc.PreviewDocument, 'active', 'shots/ui.png'],
    [WorkbenchIpc.PreviewDocument, 'active', slide.title],
    [WorkbenchIpc.PreviewDocument, 'active', '/work/My Files/老人与海.pptx'],
  ]);
});


test('only a trusted transcript drop under a live product navigation reaches the file intake', async () => {
  class Target {
    constructor(private readonly chat = true) {}
    closest() { return this.chat ? this : null; }
  }
  const listen = vi.fn();
  const dispatchEvent = vi.fn();
  vi.stubGlobal('Element', Target);
  vi.stubGlobal('document', { querySelector: vi.fn(() => null) });
  vi.stubGlobal('window', {
    location: new URL('about:blank'), addEventListener: listen, postMessage: vi.fn(), dispatchEvent,
  });
  vi.stubGlobal('process', Object.create(process, {
    isMainFrame: { value: true },
    argv: { value: [PREVIEW_ARGUMENT] },
  }));
  await import('./dshWorkbenchPreload');
  const drop = listen.mock.calls.find(([type, , capture]) => type === 'drop' && capture)?.[1];
  const navigate = ipc.on.mock.calls.find(([channel]) => channel === WorkbenchIpc.Navigate)?.[1];
  const follow = ipc.on.mock.calls.find(([channel]) => channel === WorkbenchIpc.PreviewSubmitted)?.[1];
  const active = { sessionId: 'selected', id: 'navigation', preview: { nativeInput: false } };
  const event = {
    isTrusted: true, target: new Target(), preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(),
    dataTransfer: { types: ['Files'], files: [new File(['test'], 'notes.txt', { type: 'text/plain' })] },
  };
  drop(event);
  navigate({}, { ...active, preview: { nativeInput: true } });
  drop(event);
  follow({}, active.id);
  navigate({}, active);
  follow({}, 'old');
  expect(dispatchEvent).not.toHaveBeenCalled();
  follow({}, active.id);
  expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({ type: WorkbenchIpc.PreviewSubmitted, detail: 'selected' }));
  drop({ ...event, target: new Target(false) });
  drop({ ...event, isTrusted: false });
  drop({ ...event, dataTransfer: { ...event.dataTransfer, types: ['Files', 'application/x-dsh-file'] } });
  expect(ipc.getPathForFile).not.toHaveBeenCalled();
  drop(event);
  navigate({}, { ...active, id: 'next' });
  await new Promise(resolve => setImmediate(resolve));
  expect(ipc.send).not.toHaveBeenCalled();
  drop(event);
  await new Promise(resolve => setImmediate(resolve));
  expect(ipc.send).toHaveBeenCalledExactlyOnceWith(WorkbenchIpc.PreviewDrop, 'next',
    [{ name: 'notes.txt', path: '/tmp/notes.txt', type: 'text/plain' }]);
});

test('the preview queues only the latest selection until the authentic main page connects', async () => {
  const listen = vi.fn();
  const postMessage = vi.fn();
  const origin = 'http://127.0.0.1:4555';
  const context = { location: new URL(origin), addEventListener: listen, postMessage };
  vi.stubGlobal('window', context);
  vi.stubGlobal('process', Object.create(process, {
    isMainFrame: { value: true },
    argv: { value: [PREVIEW_ARGUMENT] },
  }));
  await import('./dshWorkbenchPreload');
  const receive = listen.mock.calls.find(([type]) => type === 'message')?.[1];
  const send = ipc.on.mock.calls.find(([channel]) => channel === WorkbenchIpc.Navigate)?.[1];
  const ready = { source: context, origin, data: { type: WorkbenchIpc.Ready, preview: true } };
  send({}, { sessionId: 'first' });
  send({}, null);
  send({}, { sessionId: 'last' });
  receive({ ...ready, source: {} });
  receive({ ...ready, origin: 'http://localhost:4555' });
  expect(postMessage).not.toHaveBeenCalled();
  receive(ready);
  receive(ready);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({
    type: WorkbenchIpc.Navigate, request: { sessionId: 'last' },
  }, origin);
  send({}, null);
  expect(postMessage).toHaveBeenLastCalledWith({ type: WorkbenchIpc.Navigate, request: null }, origin);
});

test('the preview preload validates and forwards narrow right-sidebar slot channels', async () => {
  const listen = vi.fn();
  const postMessage = vi.fn();
  const origin = 'http://127.0.0.1:4555';
  const context = { location: new URL(origin), addEventListener: listen, postMessage };
  vi.stubGlobal('window', context);
  vi.stubGlobal('process', Object.create(process, {
    isMainFrame: { value: true },
    argv: { value: [PREVIEW_ARGUMENT] },
  }));
  await import('./dshWorkbenchPreload');
  const receive = listen.mock.calls.find(([type]) => type === 'message')?.[1];
  const openSlot = ipc.on.mock.calls.find(([channel]) => channel === RightSidebarSlotIpc.OpenSlot)?.[1];
  openSlot({}, { sessionId: 's1', slotToken: '123e4567-e89b-12d3-a456-426614174000' });
  expect(postMessage).toHaveBeenCalledWith({
    type: RightSidebarSlotIpc.OpenSlot,
    payload: { sessionId: 's1', slotToken: '123e4567-e89b-12d3-a456-426614174000' },
  }, origin);

  // Forged / invalid payloads are dropped at the preload boundary.
  receive({
    source: context,
    origin,
    data: {
      type: RightSidebarSlotIpc.ReportSlotBounds,
      payload: {
        sessionId: 's1', slotToken: 'not-a-uuid', tabId: 't1', occurrenceId: 'o1',
        bounds: { x: 0, y: 0, width: 100, height: 100 }, visible: true, isFloating: false,
      },
    },
  });
  receive({
    source: context,
    origin,
    data: {
      type: RightSidebarSlotIpc.ReportLayout,
      payload: { sessionId: 's1', expanded: true, fullscreen: false, rightbarWidth: -5 },
    },
  });
  expect(ipc.send).not.toHaveBeenCalled();

  // Valid payloads reach main cleanly.
  receive({
    source: context,
    origin,
    data: {
      type: RightSidebarSlotIpc.ReportLayout,
      payload: { sessionId: 's1', expanded: true, fullscreen: false, rightbarWidth: 460 },
    },
  });
  expect(ipc.send).toHaveBeenCalledExactlyOnceWith(RightSidebarSlotIpc.ReportLayout, 's1', {
    expanded: true, fullscreen: false, rightbarWidth: 460,
  });
});
