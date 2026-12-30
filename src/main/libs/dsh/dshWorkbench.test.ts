import { EventEmitter } from 'node:events';

import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { DSH_ECOSYSTEM_PARTITION, DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import { PLUGIN_PANEL_ARGUMENT, PluginPanelSource } from '../../../shared/dshEngine/pluginPanel';
import { isUnifiedRightSidebarEnabled, UNIFIED_RIGHTBAR_ARGUMENT } from '../../../shared/dshEngine/rightSidebarSlots';
import { BETTER_SIDEBAR_FILES, BETTER_SIDEBAR_PREFIX, SessionExtensionIpc } from '../../../shared/dshEngine/sessionExtensions';
import { WebUiSource } from '../../../shared/dshEngine/webUiDiagnostics';
import {
  PREVIEW_ARGUMENT,
  PreviewAction,
  PreviewCoverAction,
  PreviewTurnCommandKind,
  WorkbenchIpc,
  type WorkbenchRequest,
} from '../../../shared/dshEngine/workbench';
import { DshWorkbench, isWorkbenchPreviewContents } from './dshWorkbench';
import { WorkbenchOutcome } from './workbenchDiagnostics';

const { createView, createWindow, openExternal } = vi.hoisted(() => ({
  createView: vi.fn(),
  createWindow: vi.fn(),
  openExternal: vi.fn(async () => undefined),
}));
vi.mock('electron', () => ({
  WebContentsView: class { constructor(options: unknown) { return createView(options); } },
  ImageView: class { setImage = vi.fn(); setBounds = vi.fn(); },
  BaseWindow: class { constructor() { return createWindow(); } },
  session: { fromPartition: (name: string, options: { cache: boolean }) => ({ name, options }) },
  shell: { openExternal },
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
    getZoomFactor: () => 1, setZoomFactor: vi.fn(), setBackgroundThrottling: vi.fn(), capturePage: vi.fn(),
    mainFrame: {}, ipc: Object.assign(new EventEmitter(), { handle: vi.fn() }), getURL: () => url,
    session: Object.assign(new EventEmitter(), {
      setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
      webRequest: { onBeforeRequest: vi.fn(), onBeforeSendHeaders: vi.fn() },
      protocol: { handle: vi.fn(), unhandle: vi.fn() },
    }),
    setWindowOpenHandler: vi.fn(), isDestroyed: () => false, focus: vi.fn(), send: vi.fn(),
    loadURL: vi.fn(async () => undefined), close: vi.fn(),
  });
  const view = Object.assign(new EventEmitter(), {
    webContents: wc, setVisible: vi.fn(), setBounds: vi.fn(), getVisible: vi.fn(() => true),
    getBounds: vi.fn(() => ({ x: 390, y: 0, width: 810, height: 608 })),
  });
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

  test('binds a reannounced blocking card to one live local request, ignoring IDs supplied by the client', async () => {
    const f = fixture();
    const item = {
      requestId: DSH_QUESTION_REQUEST_ID_PREFIX + 'first', sessionId: target.coworkSessionId,
      toolName: ASK_USER_QUESTION_TOOL_NAME, toolInput: { questions: [{ id: 'blocking' }] },
    };
    const questions: typeof item[] = [];
    const canOpen = (id: string) => id === 'selected';
    const opening = f.bench.open(f.owner as unknown as BrowserWindow, url, target, 'selected', () => f.state.valid, {
      preview: { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true },
      canOpen,
      actions: { current: () => true, canOpen, canUseDraft: () => false, questions: () => questions,
        model: vi.fn(), permission: vi.fn(), prompt: vi.fn() },
    });
    f.ready();
    f.reply();
    expect((await opening).ok).toBe(true);
    f.owner.webContents.send.mockClear();
    const announce = () => f.wc.ipc.emit(WorkbenchIpc.PreviewInteraction, f.event, 'selected', {
      question: { ids: ['blocking'], requestId: 'untrusted' },
    });
    announce();
    expect(f.owner.webContents.send).not.toHaveBeenCalled();
    questions.push(item);
    announce();
    expect(f.owner.webContents.send).toHaveBeenCalledExactlyOnceWith(WorkbenchIpc.PreviewInteraction, target.viewId,
      { question: { ids: ['blocking'], requestId: item.requestId } });
    const next = { ...item, requestId: DSH_QUESTION_REQUEST_ID_PREFIX + 'next' };
    questions.push(next);
    announce();
    expect(f.owner.webContents.send).toHaveBeenCalledOnce();
    questions.shift();
    announce();
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewInteraction, target.viewId,
      { question: { ids: ['blocking'], requestId: next.requestId } });
  });

  test('a file drop and successful submission belong to one confirmed desktop composer', async () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    let allowed = true;
    const open = (nativeInput: boolean) => f.bench.open(owner, url, target, 'selected', () => f.state.valid, {
      preview: { nativeInput, language: 'zh', dark: false, collapsed: false, mac: true },
      canOpen: id => allowed && id === 'selected',
    });
    const opening = open(false);
    f.ready();
    const navigation = f.id();
    const files = [{ path: '/tmp/notes.txt', name: 'notes.txt', type: 'text/plain' }];
    const drop = (nonce = navigation, sender = f.event) => f.wc.ipc.emit(WorkbenchIpc.PreviewDrop, sender, nonce, files);
    const follow = () => f.bench.followSubmission(owner, target.viewId);
    drop();
    follow();
    f.reply(navigation);
    expect((await opening).ok).toBe(true);
    f.view.getVisible.mockReturnValueOnce(false);
    drop();
    drop('stale');
    drop(navigation, { ...f.event, senderFrame: {} });
    f.wc.ipc.emit(WorkbenchIpc.PreviewDrop, f.event, navigation, [{ ...files[0], path: '../notes.txt' }]);
    f.bench.followSubmission(f.detached as unknown as BrowserWindow, target.viewId);
    f.bench.followSubmission(owner, 'stale');
    allowed = false;
    drop();
    follow();
    allowed = true;
    f.state.valid = false;
    drop();
    follow();
    f.state.valid = true;
    expect(f.owner.webContents.send).not.toHaveBeenCalledWith(WorkbenchIpc.PreviewInteraction, target.viewId, { droppedFiles: files });
    expect(f.wc.send).not.toHaveBeenCalledWith(WorkbenchIpc.PreviewSubmitted, expect.anything());
    drop();
    follow();
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewInteraction, target.viewId, { droppedFiles: files });
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewSubmitted, navigation);
    const hint = '/tmp/notes.txt';
    const reveal = (nonce: string, file = hint) => f.wc.ipc.emit(WorkbenchIpc.PreviewAttachment, f.event, nonce, file);
    f.owner.webContents.send.mockClear();
    reveal('other');
    reveal(navigation, '../notes.txt');
    allowed = false;
    reveal(navigation);
    expect(f.owner.webContents.send).not.toHaveBeenCalled();
    allowed = true;
    reveal(navigation);
    expect(f.owner.webContents.send).toHaveBeenCalledExactlyOnceWith(
      WorkbenchIpc.PreviewInteraction, target.viewId, { attachmentHint: hint },
    );
    const native = open(true);
    const editor = f.id();
    f.reply(editor);
    expect((await native).ok).toBe(true);
    f.owner.webContents.send.mockClear();
    f.wc.send.mockClear();
    drop();
    drop(editor);
    reveal(editor);
    follow();
    expect(f.owner.webContents.send).not.toHaveBeenCalled();
    expect(f.wc.send).not.toHaveBeenCalled();
  });

  test('sizes a staged history page before attaching it to the window for the first time', async () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: true, mac: true };
    const first = f.bench.open(owner, url, { ...target, top: 0 }, 'a', () => true,
      { staged: true, preview, canOpen: id => id === 'a' });
    f.ready();
    expect(f.view.setBounds).not.toHaveBeenCalled();
    expect(f.owner.contentView.addChildView).not.toHaveBeenCalled();
    f.bench.resize(target.viewId, 0, 260, 128);
    expect(f.view.setBounds).toHaveBeenCalledExactlyOnceWith({ x: 390, y: 0, width: 810, height: 608 });
    expect(f.view.setBounds).toHaveBeenCalledBefore(f.owner.contentView.addChildView);
    f.reply();
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    f.bench.commitPreview(owner, target.viewId);
    expect((await first).ok).toBe(true);
    f.bench.dispose();
  });

  test.each([true, false])('reveals a staged switch after layout and selection (layout first %s)', async layoutFirst => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const opening = f.bench.open(owner, url, target, 'selected', () => f.state.valid,
      { staged: true, preview, canOpen: id => id === 'selected' });
    f.ready();
    f.bench.commitPreview(f.detached as unknown as BrowserWindow, target.viewId);
    f.bench.commitPreview(owner, 'stale');
    if (layoutFirst) f.bench.commitPreview(owner, target.viewId);
    else f.reply();
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    expect(f.bench.commandSession(target.viewId)).toBeNull();
    if (layoutFirst) f.reply();
    else f.bench.commitPreview(owner, target.viewId);
    expect((await opening).ok).toBe(true);
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);
    expect(f.bench.commandSession(target.viewId)).toBe('selected');
    expect(f.wc.focus).not.toHaveBeenCalled();
    f.bench.dispose();
  });

  test('drops stale layout confirmations and rechecks the binding before revealing a prepared view', async () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    let allowed = true;
    const open = (viewId: string) => f.bench.open(owner, url, { ...target, viewId }, viewId,
      () => f.state.valid, { staged: true, preview, canOpen: id => allowed && id === viewId });
    const first = open('first');
    f.ready();
    const nonce = f.id();
    f.reply(nonce);
    const next = open('next');
    expect((await first).ok).toBe(false);
    f.reply(nonce);
    f.reply();
    f.bench.commitPreview(owner, 'first');
    expect(f.bench.commandSession('next')).toBeNull();
    allowed = false;
    f.bench.commitPreview(owner, 'next');
    expect((await next).ok).toBe(false);
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    allowed = true;
    const expired = open('expired');
    f.reply();
    f.reply();
    await vi.advanceTimersByTimeAsync(15_000);
    f.bench.commitPreview(owner, 'expired');
    expect((await expired).ok).toBe(false);
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    f.bench.dispose();
  });

  test('tracks only the current attempt across rapid switches, timeout and a lost child renderer', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const open = (id: string) => f.bench.open(f.owner as unknown as BrowserWindow, url,
      { ...target, viewId: id }, id, () => true, { preview, canOpen: session => session === id });
    expect(isWorkbenchPreviewContents(f.wc as unknown as BrowserWindow['webContents'])).toBe(false);
    const first = open('private-first');
    expect(isWorkbenchPreviewContents(f.wc as unknown as BrowserWindow['webContents'])).toBe(true);
    expect(isWorkbenchPreviewContents(f.owner.webContents as unknown as BrowserWindow['webContents'])).toBe(false);
    f.ready();
    const stale = f.id();
    const second = open('private-second');
    expect(await first).toEqual({ ok: false });
    f.reply(stale);
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    f.reply();
    expect((await second).ok).toBe(true);
    const timedOut = open('private-third');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await timedOut).toEqual({ ok: false });
    const last = open('private-last');
    f.wc.emit('render-process-gone', {}, { reason: 'private-crash' });
    expect(await last).toEqual({ ok: false });
    f.wc.emit('destroyed');
    expect(f.wc.close).toHaveBeenCalledOnce();
    const stats = f.bench.diagnostics.snapshot();
    expect(stats.counts).toEqual({
      [WorkbenchOutcome.Superseded]: 1,
      [WorkbenchOutcome.Mounted]: 1,
      [WorkbenchOutcome.Timeout]: 1,
      [WorkbenchOutcome.RendererGone]: 1,
    });
    expect(stats.stale).toBe(1);
    expect(JSON.stringify(stats)).not.toContain('private');
    expect(vi.getTimerCount()).toBe(0);
  });

  test('distinguishes Better Sidebar files and withholds its unsupported panes in the preview', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const result = f.bench.open(f.owner as unknown as BrowserWindow, url, target, 'a',
      () => f.state.valid, { preview, canOpen: id => id === 'a' });
    const git = BETTER_SIDEBAR_PREFIX + 'git';
    const tabs = [{ id: BETTER_SIDEBAR_FILES, title: 'Files' }, { id: git, title: 'Git' }, tab];
    f.wc.ipc.emit(SessionExtensionIpc.RuntimeCatalog, f.event, { tabs, hasTabsInfo: true });
    f.ready();
    f.reply();
    expect(await result).toMatchObject({ ok: true, tabs: [
      { id: BETTER_SIDEBAR_FILES, title: 'Better Sidebar · Files（只读）' }, tab,
    ] });
    expect(await f.bench.openPreviewTab(target.viewId, git)).toBe(false);
    const opened = f.bench.openPreviewTab(target.viewId, BETTER_SIDEBAR_FILES);
    f.reply();
    expect(await opened).toBe(true);
  });

  test('opens live preview pages without replacing the mounted conversation or trusting stale replies', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    let allowed = true;
    const result = f.bench.open(f.owner as unknown as BrowserWindow, url, target, 'a',
      () => f.state.valid, { preview, canOpen: id => allowed && id === 'a' });
    const catalog = (tabs: unknown[]) => f.wc.ipc.emit(SessionExtensionIpc.RuntimeCatalog, f.event, { tabs, hasTabsInfo: true });
    catalog([{ ...tab, title: ' Ta\u0000b ' }, { ...tab, id: '@deepseek-ai/files' }, { ...tab, id: 'invalid id' }]);
    expect(await f.bench.openPreviewTab(target.viewId, tab.id)).toBe(false);
    f.ready();
    f.reply();
    expect(await result).toMatchObject({ ok: true, tabs: [tab] });
    expect(await f.bench.openPreviewTab('other', tab.id)).toBe(false);
    expect(await f.bench.openPreviewTab(target.viewId, '@deepseek-ai/files')).toBe(false);
    const open = () => f.bench.openPreviewTab(target.viewId, tab.id);
    const first = open();
    const nonce = f.id();
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.OpenPreviewTab,
      { id: nonce, sessionId: 'a', tabId: tab.id });
    expect(f.bench.commandSession(target.viewId)).toBe('a');
    expect(await open()).toBe(false);
    f.reply(nonce, { ...f.event, senderFrame: {} });
    catalog([]);
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewInteraction, target.viewId, { tabs: [] });
    f.reply(nonce);
    expect(await first).toBe(false);
    expect(await open()).toBe(false);
    catalog([tab]);
    const second = open();
    f.reply();
    expect(await second).toBe(true);
    expect(f.owner.contentView.addChildView).toHaveBeenCalledOnce();
    expect(f.wc.loadURL).toHaveBeenCalledOnce();
    const revoked = open();
    allowed = false;
    f.reply();
    expect(await revoked).toBe(false);
    expect(await open()).toBe(false);
    allowed = true;
    const timeout = open();
    await vi.advanceTimersByTimeAsync(3100);
    expect(await timeout).toBe(false);
    const closed = open();
    f.bench.hide(target.viewId);
    expect(await closed).toBe(false);
    expect(await open()).toBe(false);
  });

  test('keeps focus in the product editor and only covers a confirmed view while its menu is open', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const result = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, top: 0 }, 'a',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'a' });
    f.ready();
    expect(await f.bench.cover(target.viewId, true)).toBeNull();
    f.reply();
    expect((await result).ok).toBe(true);
    expect(f.wc.focus).not.toHaveBeenCalled();
    expect(f.bench.commandSession(target.viewId)).toBe('a');
    expect(f.bench.commandSession('wrong')).toBeNull();
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 390, y: 0, width: 810, height: 608 });
    f.bench.resize(target.viewId, 0, 260, 128, 320);
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewSidebar, false, true);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 390, y: 0, width: 330, height: 608 });
    f.bench.resize('old', 0, 260, 128, 0);
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewSidebar, false, true);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 390, y: 0, width: 330, height: 608 });
    f.bench.resize(target.viewId, 0, 260, 128, 0);
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewSidebar, false, false);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 390, y: 0, width: 810, height: 608 });
    expect(await f.bench.cover('old', true)).toBeNull();
    expect(f.wc.capturePage).not.toHaveBeenCalled();
    const order: string[] = [];
    f.wc.capturePage.mockResolvedValue({
      isEmpty: () => false,
      toDataURL: () => {
        order.push('encode');
        return 'frame';
      },
    });
    f.view.setVisible.mockImplementation((visible: boolean) => {
      order.push(`visible:${visible}`);
    });
    expect(await f.bench.cover(target.viewId, true)).toBe('frame');
    expect(order).toEqual(['encode', 'visible:false']);
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    await f.bench.cover(target.viewId, false);
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);

    // Two-step handshake: Capture keeps the native view visible until Hide commits.
    order.length = 0;
    expect(await f.bench.cover(target.viewId, PreviewCoverAction.Capture)).toBe('frame');
    expect(order).toEqual(['encode']);
    await f.bench.cover(target.viewId, PreviewCoverAction.Hide);
    expect(order).toEqual(['encode', 'visible:false']);
    // Duplicate or stale Hide after Show is ignored.
    order.length = 0;
    await f.bench.cover(target.viewId, PreviewCoverAction.Hide);
    expect(order).toEqual([]);
    await f.bench.cover(target.viewId, PreviewCoverAction.Show);
    expect(order).toEqual(['visible:true']);
    await f.bench.cover(target.viewId, PreviewCoverAction.Hide);
    expect(order).toEqual(['visible:true']);

    // Show cancels an in-flight Capture so a subsequent Hide cannot hide the live view.
    order.length = 0;
    const inflightCapture = f.bench.cover(target.viewId, PreviewCoverAction.Capture);
    await f.bench.cover(target.viewId, PreviewCoverAction.Show);
    expect(await inflightCapture).toBeNull();
    await f.bench.cover(target.viewId, PreviewCoverAction.Hide);
    expect(order).toEqual(['visible:true']);

    const slow = f.bench.cover(target.viewId, true);
    await f.bench.cover(target.viewId, false);
    expect(await slow).toBeNull();
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);
    const closing = f.bench.cover(target.viewId, true);
    f.bench.hide(target.viewId);
    expect(await closing).toBeNull();
    expect(f.bench.commandSession(target.viewId)).toBeNull();
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    f.bench.dispose();
  });

  async function startSidebarResize() {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const opening = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, top: 0 }, 'a',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'a' });
    f.ready();
    f.reply();
    expect((await opening).ok).toBe(true);
    f.view.setVisible.mockClear();
    f.view.setBounds.mockClear();
    const cover = (action: PreviewCoverAction) => f.bench.cover(target.viewId, action);
    await cover(PreviewCoverAction.StageResize);
    expect(f.view.setBounds).not.toHaveBeenCalled();
    f.wc.capturePage.mockResolvedValueOnce({ isEmpty: () => false, toDataURL: () => 'still' });
    expect(await cover(PreviewCoverAction.Capture)).toBe('still');
    await cover(PreviewCoverAction.StageResize);
    f.bench.resize(target.viewId, 0, 0, 128);
    return { ...f, cover };
  }

  test('reflows a history view behind its still and restores the latest bounds without reloading', async () => {
    const f = await startSidebarResize();
    expect(f.bench.isPreviewVisible()).toBe(false);
    expect(f.bench.getPreviewBounds()).toBeNull();
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 1199, y: 0, width: 1200, height: 608 });
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewSidebar, true, false);
    const paint = Promise.withResolvers<void>();
    f.wc.capturePage.mockReturnValueOnce(paint.promise);
    const showing = f.cover(PreviewCoverAction.Show);
    expect(f.view.setVisible).not.toHaveBeenCalled();
    f.bench.resize(target.viewId, 0, 0, 160);
    paint.resolve();
    await showing;
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1200, height: 560 });
    expect(f.bench.isPreviewVisible()).toBe(true);
    expect(f.view.setVisible).not.toHaveBeenCalledWith(false);
    expect(f.wc.loadURL).toHaveBeenCalledOnce();
    f.bench.dispose();
  });

  test('a late sidebar repaint cannot reveal a dismissed history view', async () => {
    const f = await startSidebarResize();
    const paint = Promise.withResolvers<void>();
    f.wc.capturePage.mockReturnValueOnce(paint.promise);
    const showing = f.cover(PreviewCoverAction.Show);
    f.bench.hide(target.viewId);
    paint.resolve();
    await showing;
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    expect(f.bench.isPreviewVisible()).toBe(false);
    f.bench.dispose();
  });

  test('a stalled compositor cannot leave the history view offscreen', async () => {
    const f = await startSidebarResize();
    f.wc.capturePage.mockReturnValueOnce(new Promise(() => {}));
    const showing = f.cover(PreviewCoverAction.Show);
    await vi.advanceTimersByTimeAsync(500);
    await showing;
    expect(f.bench.isPreviewVisible()).toBe(true);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1200, height: 608 });
    f.bench.dispose();
  });

  test('keeps a preview hidden if binding access is lost before navigation completes', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    let allowed = true;
    const opening = f.bench.open(f.owner as unknown as BrowserWindow, url, target, 'a',
      () => f.state.valid, { preview, canOpen: () => allowed });
    f.ready();
    allowed = false;
    f.reply();
    expect(await opening).toEqual({ ok: false });
    expect(f.view.setVisible).not.toHaveBeenCalledWith(true);
    expect(f.bench.commandSession(target.viewId)).toBeNull();
    f.bench.dispose();
  });

  test('rejects subframe, wrong task and late Office open requests', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const documentPath = vi.fn(async () => '/workspace/report.docx');
    const canOpen = (id: string) => id === 'a';
    const opening = f.bench.open(f.owner as unknown as BrowserWindow, url, target, 'a',
      () => f.state.valid, { preview, canOpen, actions: {
        current: () => f.state.valid, canOpen, canUseDraft: () => false, documentPath,
        prompt: vi.fn(), model: vi.fn(), permission: vi.fn(),
      } });
    f.ready();
    f.reply();
    expect((await opening).ok).toBe(true);
    f.wc.ipc.emit(WorkbenchIpc.PreviewDocument, { ...f.event, senderFrame: {} }, 'a', 'report.docx');
    f.wc.ipc.emit(WorkbenchIpc.PreviewDocument, f.event, 'other', 'report.docx');
    expect(documentPath).not.toHaveBeenCalled();
    f.wc.ipc.emit(WorkbenchIpc.PreviewDocument, f.event, 'a', 'report.docx');
    expect(documentPath).toHaveBeenCalledOnce();
    f.bench.hide(target.viewId);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.owner.webContents.send).not.toHaveBeenCalledWith(
      WorkbenchIpc.PreviewInteraction, target.viewId, expect.objectContaining({ documentPath: expect.any(String) }),
    );
    f.bench.dispose();
  });

  test('reattaches history below the retained sidebar views after a visit to Home', async () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const open = () => f.bench.open(owner, url, target, 'a', () => true, { preview, canOpen: id => id === 'a' });
    const first = open();
    f.ready();
    f.reply();
    expect((await first).ok).toBe(true);
    f.bench.hide(target.viewId);
    expect(f.owner.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(f.view);

    const restored = open();
    f.reply();
    expect((await restored).ok).toBe(true);
    expect(f.wc.loadURL).toHaveBeenCalledOnce();
    expect(f.owner.contentView.addChildView).toHaveBeenCalledTimes(2);
    expect(f.owner.contentView.addChildView).toHaveBeenLastCalledWith(f.view, 0);
    f.bench.dispose();
  });

  test('switches preview sessions in place on the same window without detaching the child view', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const first = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, viewId: 'view-a', top: 0 }, 'a',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'a' });
    f.ready();
    f.reply();
    expect((await first).ok).toBe(true);
    expect(f.owner.contentView.addChildView).toHaveBeenCalledOnce();
    expect(f.owner.contentView.removeChildView).not.toHaveBeenCalled();

    const second = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, viewId: 'view-b', top: 0 }, 'b',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'b' });
    expect(f.owner.contentView.addChildView).toHaveBeenCalledOnce();
    expect(f.owner.contentView.removeChildView).not.toHaveBeenCalled();
    expect(f.owner.webContents.send).toHaveBeenCalledWith(WorkbenchIpc.Closed, 'view-a');
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    expect(f.bench.commandSession('view-a')).toBeNull();
    expect(f.bench.commandSession('view-b')).toBeNull();
    f.reply();
    expect((await second).ok).toBe(true);
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);
    expect(f.bench.commandSession('view-b')).toBe('b');
    f.bench.dispose();
    expect(f.owner.listenerCount('resize')).toBe(0);
  });

  async function stageHistorySwitch() {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const open = (id: string, staged = false) => f.bench.open(owner, url, { ...target, viewId: id, top: 0 },
      id, () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: session => session === id, staged });
    const first = open('a');
    f.ready();
    f.reply();
    expect((await first).ok).toBe(true);
    const capture = Promise.withResolvers<{ isEmpty: () => boolean }>();
    f.wc.capturePage.mockReturnValue(capture.promise);
    f.wc.send.mockClear();
    const next = open('b', true);
    f.bench.commitPreview(owner, 'b');
    return { ...f, next, capture };
  }

  test('holds only a non-interactive last frame through an authorized history switch', async () => {
    const f = await stageHistorySwitch();
    expect(f.wc.capturePage).toHaveBeenCalledOnce();
    f.ready();
    expect(f.wc.send).not.toHaveBeenCalled();
    expect(f.bench.commandSession('a')).toBeNull();
    expect(f.bench.commandSession('b')).toBeNull();
    const event = { preventDefault: vi.fn() };
    f.wc.emit('before-mouse-event', event, { type: 'mouseDown' });
    expect(event.preventDefault).toHaveBeenCalledOnce();
    const image = { isEmpty: () => false };
    f.capture.resolve(image);
    await vi.advanceTimersByTimeAsync(1);
    const still = f.owner.contentView.addChildView.mock.lastCall?.[0];
    expect(still.setImage).toHaveBeenCalledExactlyOnceWith(image);
    expect(still.setBounds).toHaveBeenCalledExactlyOnceWith(f.view.getBounds());
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    expect(f.wc.send).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500);
    expect(f.owner.contentView.removeChildView).not.toHaveBeenCalled();
    f.reply();
    expect((await f.next).ok).toBe(true);
    expect(f.owner.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(still);
    expect(f.bench.commandSession('b')).toBe('b');
    f.bench.dispose();
  });

  test.each([WorkbenchOutcome.Dismissed, WorkbenchOutcome.Timeout, WorkbenchOutcome.AccessChanged])(
    'ignores an obsolete switch frame after %s', async reason => {
      const f = await stageHistorySwitch();
      if (reason === WorkbenchOutcome.Dismissed) f.bench.hide('b');
      if (reason === WorkbenchOutcome.Timeout) await vi.advanceTimersByTimeAsync(80);
      if (reason === WorkbenchOutcome.AccessChanged) f.state.valid = false;
      f.capture.resolve({ isEmpty: () => false });
      await vi.advanceTimersByTimeAsync(1);
      expect(f.owner.contentView.addChildView).toHaveBeenCalledOnce();
      if (reason === WorkbenchOutcome.Dismissed) expect(f.wc.send).not.toHaveBeenCalled();
      else if (reason === WorkbenchOutcome.Timeout) f.reply();
      expect((await f.next).ok).toBe(reason === WorkbenchOutcome.Timeout);
      f.bench.dispose();
    },
  );

  test.each([true, false])('releases the still on resize or slow history (resize %s)', async resize => {
    const f = await stageHistorySwitch();
    f.capture.resolve({ isEmpty: () => false });
    await vi.advanceTimersByTimeAsync(1);
    if (resize) f.view.emit('bounds-changed');
    else await vi.advanceTimersByTimeAsync(800);
    expect(f.view.listenerCount('bounds-changed')).toBe(0);
    expect(f.owner.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(f.owner.contentView.addChildView.mock.lastCall?.[0]);
    f.reply();
    expect((await f.next).ok).toBe(true);
    expect(f.owner.contentView.removeChildView).toHaveBeenCalledOnce();
    f.bench.dispose();
  });

  test('requests uncompressed startup batches only on the active loopback Host', () => {
    const f = fixture();
    f.bench.warm(f.owner as unknown as BrowserWindow, url, () => true);
    const send = f.wc.session.webRequest.onBeforeSendHeaders.mock.calls[0][0];
    const encoding = (resource: string, method = 'GET') => {
      const requestHeaders = { 'accept-encoding': 'gzip', Origin: url };
      const done = vi.fn();
      send({ requestHeaders, url: resource, method }, done);
      expect(done).toHaveBeenCalledWith({ requestHeaders });
      return requestHeaders['accept-encoding'];
    };
    const batch = '/plugins/??@deepseek-ai/library/client.js&rev=1';
    expect(encoding(new URL(batch, url).href)).toBe('identity');
    expect(encoding(new URL(batch, url).href, 'POST')).toBe('gzip');
    expect(encoding('http://127.0.0.1:4556' + batch)).toBe('gzip');
    expect(encoding(url + 'api/session/list')).toBe('gzip');
    expect(encoding(url + 'plugins/example/upload')).toBe('gzip');
    f.bench.dispose();
  });

  test('isolates the opt-in home and rejects unconfirmed, stale or hidden page actions', async () => {
    const f = fixture();
    const preview = { nativeInput: true, language: 'zh', dark: false, collapsed: false, mac: true };
    const result = f.bench.open(f.owner as unknown as BrowserWindow, url + '?locale=zh#test', { ...target, coworkSessionId: '', top: 0 }, '',
      () => f.state.valid, { preview, left: 260, canOpen: id => id === 'listed' });
    expect(f.wc.loadURL).toHaveBeenCalledWith(url + '?locale=zh&dsh-layout=desktop#test');
    expect(f.wc.setZoomFactor).toHaveBeenCalledWith(1.5);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 390, y: 0, width: 810, height: 800 });
    expect(createView.mock.calls[0][0].webPreferences).toMatchObject({
      session: { name: expect.stringMatching(/^lobster-preview-/), options: { cache: false } },
      additionalArguments: isUnifiedRightSidebarEnabled()
        ? [PREVIEW_ARGUMENT, UNIFIED_RIGHTBAR_ARGUMENT]
        : [PREVIEW_ARGUMENT],
      contextIsolation: true, sandbox: true,
    });
    expect(f.wc.session.webRequest.onBeforeRequest).toHaveBeenCalledOnce();
    const canOpen = f.wc.ipc.handle.mock.calls[0][1];
    expect(canOpen(f.event, 'listed')).toBe(true);
    expect(canOpen(f.event, 'other')).toBe(false);
    expect(canOpen({ ...f.event, senderFrame: {} }, 'listed')).toBe(false);
    const action = (value: string) => f.wc.ipc.emit(WorkbenchIpc.PreviewAction, f.event, value);
    action(PreviewAction.Settings);
    f.ready();
    expect(f.wc.send.mock.lastCall?.[1]).toMatchObject({ preview, sessionId: '' });
    expect(f.wc.focus).not.toHaveBeenCalled();
    f.reply();
    expect((await result).ok).toBe(true);
    expect(f.wc.focus).toHaveBeenCalledOnce();
    expect(f.bench.detach(target.viewId)).toBe(false);
    f.bench.resize(target.viewId, 0, 0);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1200, height: 800 });
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewSidebar, true, false);
    f.bench.resize(target.viewId, 0, 260, 128);
    expect(f.view.setBounds).toHaveBeenLastCalledWith({ x: 390, y: 0, width: 810, height: 608 });
    action('arbitrary');
    expect(f.owner.webContents.send).not.toHaveBeenCalled();
    action(PreviewAction.Settings);
    expect(f.owner.webContents.send).toHaveBeenCalledWith(WorkbenchIpc.PreviewAction, target.viewId, PreviewAction.Settings);
    f.state.valid = false;
    expect(canOpen(f.event, 'listed')).toBe(false);
    action(PreviewAction.Settings);
    f.bench.hide(target.viewId);
    f.state.valid = true;
    action(PreviewAction.Settings);
    expect(f.owner.webContents.send).toHaveBeenCalledOnce();
    f.bench.dispose();
    expect(f.wc.close).toHaveBeenCalledOnce();
  });

  test('only the current request and expected top frame can reveal the view', async () => {
    const f = fixture();
    const first = f.open();
    const prefs = createView.mock.calls[0][0].webPreferences;
    expect(prefs.partition).toBe(DSH_ECOSYSTEM_PARTITION);
    expect(prefs).not.toHaveProperty('session');
    expect(prefs).not.toHaveProperty('focusOnNavigation');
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
    expect(f.wc.loadURL).toHaveBeenCalledWith(url);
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
    expect(f.owner.webContents.listenerCount('did-start-navigation')).toBe(0);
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

  test('restoring webviews or changing a fragment keeps a pending task switch alive', async () => {
    const f = fixture();
    const result = f.open();
    f.ready();
    f.owner.webContents.emit('did-start-loading');
    f.owner.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    f.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    f.reply();
    expect(await result).toMatchObject({ ok: true });
    expect(f.bench.mountedSession(target.viewId)).toBe('original');
    f.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(f.bench.mountedSession(target.viewId)).toBeNull();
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
      if (action === 'reload') f.owner.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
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
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:4888/');
    openExternal.mockClear();
    expect(f.wc.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
    expect(openExternal).not.toHaveBeenCalled();
    expect(f.detached.emit('closed')).toBe(true);
    expect(f.wc.close).toHaveBeenCalledOnce();
  });

  test('opens safe external links in the system browser only while the view is active and confirmed', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const opened = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, top: 0 }, 'a',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'a' });
    const handler = f.wc.setWindowOpenHandler.mock.calls[0][0];

    // Before confirmation, external links are denied without launching the browser.
    expect(handler({ url: 'https://code.claude.com/docs' })).toEqual({ action: 'deny' });
    expect(openExternal).not.toHaveBeenCalled();

    f.ready();
    f.reply();
    expect((await opened).ok).toBe(true);

    // Safe external http(s) links open externally while denying popup windows.
    expect(handler({ url: 'https://code.claude.com/docs/en/claude-projects.md' })).toEqual({ action: 'deny' });
    expect(openExternal).toHaveBeenLastCalledWith('https://code.claude.com/docs/en/claude-projects.md');

    // mailto: links arrive through will-navigate and open externally without navigating the view.
    const mailEvent = { preventDefault: vi.fn(), isMainFrame: true };
    f.wc.emit('will-navigate', mailEvent, 'mailto:hello@example.com');
    expect(mailEvent.preventDefault).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenLastCalledWith('mailto:hello@example.com');

    // Unsafe schemes, same-origin host URLs, and subframe navigations never open externally.
    openExternal.mockClear();
    for (const unsafe of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', url + 'chat']) {
      expect(handler({ url: unsafe })).toEqual({ action: 'deny' });
    }
    const subEvent = { preventDefault: vi.fn(), isMainFrame: false };
    f.wc.emit('will-navigate', subEvent, 'https://example.org/');
    expect(subEvent.preventDefault).toHaveBeenCalledOnce();
    expect(openExternal).not.toHaveBeenCalled();

    // Once stale or hidden, external links are ignored.
    f.state.valid = false;
    expect(handler({ url: 'https://example.org/' })).toEqual({ action: 'deny' });
    f.state.valid = true;
    f.bench.hide(target.viewId);
    expect(handler({ url: 'https://example.org/' })).toEqual({ action: 'deny' });
    expect(openExternal).not.toHaveBeenCalled();
    f.bench.dispose();
  });

  test('only a live, authorized main frame may report the preview plugin catalog', () => {
    const f = fixture();
    const onCatalog = vi.fn();
    const bench = new DshWorkbench('Test', onCatalog);
    const payload = {
      pluginSlots: [], views: [], tabs: [{ id: BETTER_SIDEBAR_PREFIX + 'git', title: 'Git' }], hasTabsInfo: true,
    };
    const send = () => f.wc.ipc.emit(SessionExtensionIpc.RuntimeCatalog, f.event, payload);
    expect(bench.warm(f.owner as unknown as BrowserWindow, url, () => f.state.valid)).toBe(true);
    expect(bench.hasLiveClient).toBe(true);
    f.wc.ipc.emit(SessionExtensionIpc.RuntimeCatalog, { ...f.event, senderFrame: {} }, payload);
    expect(onCatalog).not.toHaveBeenCalled();
    send();
    expect(onCatalog).toHaveBeenCalledWith({ ...payload, tabs: [] });
    f.state.valid = false;
    expect(bench.hasLiveClient).toBe(false);
    send();
    bench.dispose();
    f.state.valid = true;
    send();
    expect(onCatalog).toHaveBeenCalledTimes(1);
  });

  test('allows an authorized initial tabId on cold open and forwards verified runtime catalogs', async () => {
    const onCatalog = vi.fn();
    const owner = fakeWindow();
    const wc = Object.assign(new EventEmitter(), {
      getZoomFactor: () => 1, setZoomFactor: vi.fn(),
      session: { webRequest: { onBeforeRequest: vi.fn() } },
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

  test('the preload may queue a selection but cannot confirm it before the client is ready', async () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const open = (id: string) => f.bench.open(owner, url, { ...target, viewId: id }, id,
      () => f.state.valid, { preview, canOpen: value => value === id });
    const first = open('one');
    expect(f.wc.send).not.toHaveBeenCalledWith(WorkbenchIpc.Navigate, expect.anything());
    f.wc.emit('dom-ready');
    const stale = f.id();
    expect(stale).toBeDefined();
    f.reply(stale);
    expect(f.bench.commandSession('one')).toBeNull();
    const second = open('two');
    expect((await first).ok).toBe(false);
    const latest = f.id();
    expect(latest).not.toBe(stale);
    f.ready();
    f.reply(stale);
    expect(f.bench.commandSession('two')).toBeNull();
    f.reply(latest);
    expect((await second).ok).toBe(true);
    expect(f.bench.commandSession('two')).toBe('two');
  });

  test('catalog discovery loads plugin registrations without mounting a conversation', () => {
    const f = fixture();
    expect(f.bench.warm(f.owner as unknown as BrowserWindow, url, () => true, WebUiSource.Catalog)).toBe(true);
    const args = createView.mock.calls[0][0].webPreferences.additionalArguments;
    expect(args).toContain(PLUGIN_PANEL_ARGUMENT);
    expect(args).not.toContain(UNIFIED_RIGHTBAR_ARGUMENT);
    expect(f.owner.contentView.addChildView).not.toHaveBeenCalled();
    f.bench.dispose();
  });

  test('repeated warm requests reuse a preview but rebuilding after idle release gets a fresh cacheless partition', () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const warm = () => f.bench.warm(owner, url, () => f.state.valid);
    warm();
    f.ready();
    warm();
    expect(createView).toHaveBeenCalledOnce();
    expect(f.bench.releaseIdle(owner)).toBe(true);
    warm();
    const prefs = createView.mock.calls.map(([options]) => options.webPreferences);
    expect(prefs).toHaveLength(2);
    for (const item of prefs) {
      expect(item).not.toHaveProperty('partition');
      expect(item.session).toEqual({ name: expect.stringMatching(/^lobster-preview-/), options: { cache: false } });
    }
    expect(prefs[0].session.name).not.toBe(prefs[1].session.name);
    f.bench.dispose();
  });

  test('partitions share permission and download guards without retaining a per-view closure', () => {
    const guards = () => {
      const f = fixture();
      f.bench.warm(f.owner as unknown as BrowserWindow, url, () => f.state.valid);
      const { session } = f.wc;
      f.bench.dispose();
      f.wc.emit('destroyed');
      const check = session.setPermissionCheckHandler.mock.calls[0][0];
      const request = session.setPermissionRequestHandler.mock.calls[0][0];
      const reply = vi.fn();
      expect(check()).toBe(false);
      request(f.wc, 'media', reply);
      expect(reply).toHaveBeenCalledWith(false);
      const preventDefault = vi.fn();
      session.emit('will-download', { preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
      return { check, request, download: session.listeners('will-download')[0] };
    };
    const first = guards();
    const second = guards();
    expect(second.check).toBe(first.check);
    expect(second.request).toBe(first.request);
    expect(second.download).toBe(first.download);
  });

  test('an explicit plugin exit honors an unsaved editor and cleans up a detached Electron view', async () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    const pending = f.bench.open(owner, url, target, 'session', () => f.state.valid, {
      preview: { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true,
        panel: { source: PluginPanelSource.Design, callId: 'design' } },
      pluginOnly: true, canOpen: () => true,
    });
    f.ready();
    f.reply();
    expect((await pending).ok).toBe(true);
    const args = createView.mock.calls[0][0].webPreferences.additionalArguments;
    expect(args).toContain(PLUGIN_PANEL_ARGUMENT);
    expect(args).not.toContain(UNIFIED_RIGHTBAR_ARGUMENT);
    expect(await f.bench.closePlugin(owner, 'unrelated')).toBe(false);
    expect(f.wc.close).not.toHaveBeenCalled();
    const blocked = f.bench.closePlugin(owner, target.viewId);
    expect(f.wc.close).toHaveBeenCalledWith({ waitForBeforeUnload: true });
    f.wc.emit('will-prevent-unload', {});
    expect(await blocked).toBe(false);
    expect(f.bench.commandSession(target.viewId)).toBe('session');
    const accepted = f.bench.closePlugin(owner, target.viewId);
    Object.assign(f.view, { webContents: undefined });
    f.wc.emit('destroyed');
    expect(await accepted).toBe(true);
    expect(f.bench.hasLiveClient).toBe(false);
    expect(f.bench.getMountedViewId()).toBeNull();
    expect(f.owner.contentView.removeChildView).toHaveBeenCalledWith(f.view);
  });

  test('Home releases only an idle, current preview belonging to this window', () => {
    const f = fixture();
    const owner = f.owner as unknown as BrowserWindow;
    f.bench.warm(owner, url, () => f.state.valid);
    expect(f.bench.releaseIdle(owner)).toBe(false);
    f.ready();
    expect(f.bench.releaseIdle(f.detached as unknown as BrowserWindow)).toBe(false);
    f.state.valid = false;
    expect(f.bench.releaseIdle(owner)).toBe(false);
    f.state.valid = true;
    expect(f.bench.releaseIdle(owner)).toBe(true);
    expect(f.bench.releaseIdle(owner)).toBe(false);
    expect(f.wc.close).toHaveBeenCalledOnce();
  });

  test.each(['reader', 'editor', 'tab', 'click', 'scroll', 'input'])(
    'a late Home release respects pending navigation, visible pages and retained %s state', async mode => {
      const f = fixture();
      const owner = f.owner as unknown as BrowserWindow;
      const preview = { nativeInput: mode === 'editor', language: 'zh', dark: false, collapsed: false, mac: true };
      const opened = f.bench.open(owner, url, { ...target, tabId: mode === 'tab' ? tab.id : undefined }, 'a',
        () => f.state.valid, { preview, allowInitialTab: true, canOpen: id => id === 'a' });
      f.ready();
      expect(f.bench.releaseIdle(owner)).toBe(false);
      f.reply();
      expect((await opened).ok).toBe(true);
      expect(f.bench.releaseIdle(owner)).toBe(false);
      f.wc.emit('before-mouse-event', {}, { type: 'mouseMove' });
      if (mode === 'click') f.wc.emit('before-mouse-event', {}, { type: 'mouseDown' });
      if (mode === 'scroll') f.wc.emit('before-mouse-event', {}, { type: 'mouseWheel' });
      if (mode === 'input') f.wc.emit('before-input-event', {});
      f.bench.hide(target.viewId);
      expect(f.wc.close).not.toHaveBeenCalled();
      expect(f.bench.releaseIdle(owner)).toBe(mode === 'reader');
      expect(f.wc.close).toHaveBeenCalledTimes(mode === 'reader' ? 1 : 0);
    },
  );

  test('pre-warms the hidden preview view, reuses it on open, and gates turn metadata and commands', async () => {
    const f = fixture();
    expect(f.bench.warm(f.owner as unknown as BrowserWindow, url, () => f.state.valid)).toBe(true);
    expect(createView).toHaveBeenCalledOnce();
    expect(createView.mock.calls[0][0].webPreferences).toMatchObject({
      backgroundThrottling: false, focusOnNavigation: false,
    });
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    expect(f.owner.contentView.addChildView).not.toHaveBeenCalled();

    // Idle warmed view pauses background throttling once Ready arrives.
    f.ready();
    expect(f.wc.setBackgroundThrottling).toHaveBeenLastCalledWith(true);

    // Before open/confirm, turn metadata and turn commands are ignored.
    const footerState = {
      sessionId: 'local-a', speechMessageId: null, speechStatus: 'idle', isLoggedIn: true, turns: [],
    };
    f.bench.sendTurnMeta(target.viewId, footerState);
    f.wc.ipc.emit(WorkbenchIpc.PreviewTurnCommand, f.event, {
      kind: PreviewTurnCommandKind.ToggleSpeech, messageId: 'm1', text: 'hello',
    });
    expect(f.wc.send).not.toHaveBeenCalledWith(WorkbenchIpc.PreviewTurnMeta, expect.anything());
    expect(f.owner.webContents.send).not.toHaveBeenCalledWith(WorkbenchIpc.PreviewTurnCommand, expect.anything(), expect.anything());

    // Opening reuses the warmed view and disables background throttling for fast session switch.
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const opened = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, top: 0 }, 'a',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'a' });
    expect(createView).toHaveBeenCalledOnce();
    expect(f.wc.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    f.reply();
    expect((await opened).ok).toBe(true);

    // Confirmed preview view receives turn metadata and forwards validated commands only.
    f.bench.sendTurnMeta(target.viewId, footerState);
    expect(f.wc.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewTurnMeta, footerState);
    f.wc.ipc.emit(WorkbenchIpc.PreviewTurnCommand, f.event, {
      kind: PreviewTurnCommandKind.ToggleSpeech, messageId: 'm1', text: 'hello',
    });
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewTurnCommand, target.viewId, {
      kind: PreviewTurnCommandKind.ToggleSpeech, messageId: 'm1', text: 'hello',
    });
    f.wc.ipc.emit(WorkbenchIpc.PreviewTurnCommand, f.event, {
      kind: PreviewTurnCommandKind.RefreshTurnUsage, userMessageId: 'u1',
    });
    expect(f.owner.webContents.send).toHaveBeenLastCalledWith(WorkbenchIpc.PreviewTurnCommand, target.viewId, {
      kind: PreviewTurnCommandKind.RefreshTurnUsage, userMessageId: 'u1',
    });

    // Invalid payloads and non-main-frame commands are dropped.
    f.owner.webContents.send.mockClear();
    f.wc.ipc.emit(WorkbenchIpc.PreviewTurnCommand, { ...f.event, senderFrame: {} }, {
      kind: PreviewTurnCommandKind.ToggleSpeech, messageId: 'm1', text: 'hello',
    });
    f.wc.ipc.emit(WorkbenchIpc.PreviewTurnCommand, f.event, {
      kind: 'unknown', messageId: 'm1',
    });
    expect(f.owner.webContents.send).not.toHaveBeenCalled();

    // Hiding re-enables background throttling while keeping the warmed view alive.
    f.bench.hide(target.viewId);
    expect(f.wc.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
    f.bench.dispose();
  });

  test('queues turn metadata during a pending switch and flushes it before revealing the view', async () => {
    const f = fixture();
    const preview = { nativeInput: false, language: 'zh', dark: false, collapsed: false, mac: true };
    const opened = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, viewId: 'pending-a', top: 0 }, 'a',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'a' });
    f.ready();
    const order: string[] = [];
    const origSend = f.wc.send.getMockImplementation();
    f.wc.send.mockImplementation((channel: string, payload: unknown) => {
      if (channel === WorkbenchIpc.PreviewTurnMeta) order.push('turnMeta');
      return origSend?.(channel, payload);
    });
    f.view.setVisible.mockImplementation((visible: boolean) => {
      order.push(`visible:${visible}`);
    });
    const footerState = {
      sessionId: 'local-a', speechMessageId: null, speechStatus: 'idle', isLoggedIn: true, turns: [],
    };
    f.bench.sendTurnMeta('pending-a', footerState);
    // Must not deliver turn metadata to an unconfirmed view before Reply.
    expect(order).toEqual([]);
    f.reply();
    expect((await opened).ok).toBe(true);
    expect(order).toEqual(['turnMeta', 'visible:true']);
    expect(f.wc.send).toHaveBeenCalledWith(WorkbenchIpc.PreviewTurnMeta, footerState);

    // Queued metadata on a superseded switch is discarded instead of leaking.
    order.length = 0;
    const superseded = f.bench.open(f.owner as unknown as BrowserWindow, url, { ...target, viewId: 'pending-b', top: 0 }, 'b',
      () => f.state.valid, { preview, left: 260, bottom: 128, canOpen: id => id === 'b' });
    f.bench.sendTurnMeta('pending-b', { ...footerState, sessionId: 'local-b' });
    f.bench.hide('pending-b');
    expect((await superseded).ok).toBe(false);
    expect(order).not.toContain('turnMeta');
    f.bench.dispose();
  });
});
