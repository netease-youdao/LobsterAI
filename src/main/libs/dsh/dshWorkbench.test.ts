import { EventEmitter } from 'node:events';

import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { SessionExtensionIpc } from '../../../shared/dshEngine/sessionExtensions';
import { WorkbenchIpc, type WorkbenchRequest } from '../../../shared/dshEngine/workbench';
import { DshWorkbench } from './dshWorkbench';

const { createView, createWindow } = vi.hoisted(() => ({ createView: vi.fn(), createWindow: vi.fn() }));
vi.mock('electron', () => ({
  WebContentsView: class { constructor() { return createView(); } },
  BaseWindow: class { constructor() { return createWindow(); } },
}));

const url = 'http://127.0.0.1:4555/';
const target: WorkbenchRequest = { coworkSessionId: 'chat', viewId: 'view', top: 48 };
const tab = { id: 'tab', title: 'Tab' };

function fakeWindow() {
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isMinimized: () => false,
    webContents: Object.assign(new EventEmitter(), {
      isDestroyed: () => false, send: vi.fn(), getZoomFactor: () => 1.5,
    }),
    focus: vi.fn(), destroy: vi.fn(),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
    getContentBounds: () => ({ width: 1200, height: 800 }),
  });
}

function fixture() {
  const owner = fakeWindow();
  const detached = fakeWindow();
  const wc = Object.assign(new EventEmitter(), {
    mainFrame: {}, ipc: new EventEmitter(), getURL: () => url,
    setWindowOpenHandler: vi.fn(), isDestroyed: () => false, focus: vi.fn(), send: vi.fn(),
    loadURL: vi.fn(async () => undefined), close: vi.fn(),
  });
  const view = { webContents: wc, setVisible: vi.fn(), setBounds: vi.fn() };
  createView.mockReturnValue(view);
  createWindow.mockReturnValue(detached);
  const bench = new DshWorkbench('Test');
  const state = { valid: true };
  const open = (patch: Partial<WorkbenchRequest> = {}, nativeId = 'original') =>
    bench.open(owner as unknown as BrowserWindow, url, { ...target, ...patch }, nativeId, () => state.valid);
  const event = { sender: wc, senderFrame: wc.mainFrame };
  const ready = () => wc.ipc.emit(WorkbenchIpc.Ready, event);
  const id = () => wc.send.mock.lastCall?.[1]?.id;
  const reply = (nonce = id(), sender = event) => wc.ipc.emit(WorkbenchIpc.Reply, sender,
    { id: nonce, matched: true, tabMatched: true, tabs: [tab] });
  return { owner, view, wc, bench, open, ready, id, reply, event, state, detached };
}

describe('DSH view lifecycle', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

  test('only the current request and expected top frame can reveal the view', async () => {
    const f = fixture();
    const first = f.open();
    expect(f.wc.send).not.toHaveBeenCalled();
    f.ready();
    const stale = f.id();
    const second = f.open({ viewId: 'second' }, 'b');
    expect(await first).toEqual({ ok: false });
    f.reply(stale);
    f.reply(f.id(), { ...f.event, senderFrame: {} });
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    f.bench.hide('view');
    f.reply();
    expect(await second).toEqual({ ok: true, tabMissing: false, tabs: [tab] });
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);
    f.bench.dispose();
    expect(f.wc.close).toHaveBeenCalledTimes(1);
    expect(f.owner.listenerCount('resize')).toBe(0);
  });

  test('keeps the same document across resize, hide, detach and reattachment', async () => {
    const f = fixture();
    const first = f.open();
    f.ready();
    expect(f.bench.detach(target.viewId)).toBe(false);
    expect(f.bench.mountedSession(target.viewId)).toBeNull();
    f.reply();
    await first;
    f.bench.resize(target.viewId, 60);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 90, width: 1200, height: 710 });
    const go = f.open({ tabId: tab.id });
    f.reply();
    expect(await go).toMatchObject({ ok: true, tabMissing: false });
    expect(f.bench.mountedSession(target.viewId)).toBe('original');
    expect(f.bench.detach(target.viewId)).toBe(true);
    expect(f.bench.mountedSession(target.viewId)).toBeNull();
    expect(f.detached.contentView.addChildView).toHaveBeenCalledWith(f.view);
    f.bench.hide(target.viewId);
    const back = f.open();
    f.reply();
    await back;
    expect(f.detached.destroy).toHaveBeenCalledOnce();
    expect(f.wc.loadURL).toHaveBeenCalledOnce();
    f.bench.hide(target.viewId);
    expect(f.wc.close).not.toHaveBeenCalled();
    expect(f.owner.webContents.listenerCount('did-start-loading')).toBe(0);
    f.bench.dispose();
  });

  test('rejects unknown tabs and refuses to reuse the same id for a different session', async () => {
    const f = fixture();
    const first = f.open();
    f.ready();
    f.reply();
    await first;
    expect(await f.open({}, 'unexpected')).toEqual({ ok: false });
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    expect(await f.open({ tabId: 'unlisted' })).toEqual({ ok: false });
    expect(f.wc.send).toHaveBeenCalledOnce();
    f.bench.dispose();
  });

  test('cancels on timeout, host shutdown, account change or owner reload', async () => {
    for (const action of ['timeout', 'shutdown', 'account', 'reload']) {
      const f = fixture();
      const result = f.open();
      f.ready();
      if (action === 'timeout') await vi.advanceTimersByTimeAsync(15_000);
      if (action === 'shutdown') f.bench.dispose();
      if (action === 'account') { f.state.valid = false; f.reply(); }
      if (action === 'reload') f.owner.webContents.emit('did-start-loading');
      expect(await result).toEqual({ ok: false });
      expect(f.bench.mountedSession(target.viewId)).toBeNull();
      expect(f.bench.detach(target.viewId)).toBe(false);
      expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
      f.bench.dispose();
    }
  });

  test('denies remote origins, blocks popups and closes the document after the standalone window closes', () => {
    const f = fixture();
    expect(() => f.bench.openWindow('https://example.org/')).toThrow();
    f.bench.openWindow(url);
    const blocked = { preventDefault: vi.fn() };
    f.wc.emit('will-navigate', blocked, 'http://127.0.0.1:4888/');
    f.wc.emit('will-redirect', blocked, 'https://example.org/', false, true);
    expect(blocked.preventDefault).toHaveBeenCalledTimes(2);
    expect(f.wc.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
    expect(f.detached.emit('closed')).toBe(true);
    expect(f.wc.close).toHaveBeenCalledOnce();
  });

  test('allows an authorized initial tabId on cold open and forwards verified runtime catalogs', async () => {
    const onCatalog = vi.fn();
    const owner = fakeWindow();
    const wc = Object.assign(new EventEmitter(), {
      mainFrame: {}, ipc: new EventEmitter(), getURL: () => url,
      setWindowOpenHandler: vi.fn(), isDestroyed: () => false, focus: vi.fn(), send: vi.fn(),
      loadURL: vi.fn(async () => undefined), close: vi.fn(),
    });
    const view = { webContents: wc, setVisible: vi.fn(), setBounds: vi.fn() };
    createView.mockReturnValue(view);
    const bench = new DshWorkbench('Test', onCatalog);

    // Unauthorized cold tab is still rejected.
    expect(await bench.open(
      owner as unknown as BrowserWindow, url, { ...target, tabId: tab.id }, 'orig', () => true,
    )).toEqual({ ok: false });

    // Authorized cold tab proceeds and reports reply.
    const cold = bench.open(
      owner as unknown as BrowserWindow, url, { ...target, tabId: tab.id }, 'orig', () => true,
      { allowInitialTab: true },
    );
    const event = { sender: wc, senderFrame: wc.mainFrame };
    wc.ipc.emit(WorkbenchIpc.Ready, event);
    const req = wc.send.mock.lastCall?.[1];
    expect(req.tabId).toBe(tab.id);
    wc.ipc.emit(WorkbenchIpc.Reply, event, { id: req.id, matched: true, tabMatched: true, tabs: [tab] });
    expect(await cold).toEqual({ ok: true, tabMissing: false, tabs: [tab] });

    // RuntimeCatalog is accepted only from the main frame.
    const payload = { locale: 'en', views: [{ id: 'ctx', label: 'Ctx', order: 50 }], tabs: [], headerActionCount: 0, hasTabsInfo: true };
    wc.ipc.emit(SessionExtensionIpc.RuntimeCatalog, { ...event, senderFrame: {} }, payload);
    expect(onCatalog).not.toHaveBeenCalled();
    wc.ipc.emit(SessionExtensionIpc.RuntimeCatalog, event, payload);
    expect(onCatalog).toHaveBeenCalledWith(payload);
    bench.dispose();
  });
});
