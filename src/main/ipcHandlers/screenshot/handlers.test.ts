import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';

import { type BrowserWindow, dialog, screen } from 'electron';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { ScreenshotAction, ScreenshotChannel as Channel, ScreenshotColorSpace, ScreenshotError } from '../../../shared/screenshot/constants';
import { captureDisplayImages } from '../../desktopCompanion/companionScreenshot';
import { createCompanionWindow } from '../../desktopCompanion/companionWindow';
import type { DesktopCompanionManager } from '../../desktopCompanion/desktopCompanionManager';
import { saveWorkspaceScreenshot } from '../../libs/screenshotFiles';
import { captureWindowsDisplays, fitWindowsOverlay, windowsMonitorBounds } from '../../libs/windowsScreenCapture';
import { registerScreenshotHandlers } from './handlers';

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const register = (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler);
  return {
    dialog: { showSaveDialog: vi.fn() },
    ipcMain: { handle: register, on: register },
    screen: Object.assign(new EventEmitter(), {
      getAllDisplays: vi.fn(), getCursorScreenPoint: vi.fn(), getDisplayNearestPoint: vi.fn(),
    }),
  };
});
vi.mock('../../desktopCompanion/companionWindow', () => ({ createCompanionWindow: vi.fn() }));
vi.mock('../../desktopCompanion/companionScreenshot', () => ({ captureDisplayImages: vi.fn() }));
vi.mock('../../libs/windowsScreenCapture', () => ({
  captureWindowsDisplays: vi.fn(), fitWindowsOverlay: vi.fn(), windowsMonitorBounds: vi.fn(),
}));
vi.mock('../../libs/screenshotFiles', () => ({
  saveWorkspaceScreenshot: vi.fn(), screenshotFilename: () => 'test.png',
}));
vi.mock('node:fs/promises', () => ({ default: { writeFile: vi.fn() } }));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const physical = [
  { x: -1920, y: -100, width: 1920, height: 1080 },
  { x: 0, y: 0, width: 3840, height: 2160 },
];
const displays = physical.map((rect, id) => ({
  id, bounds: id ? { ...rect, width: 2560, height: 1440 } : rect,
})) as Electron.Display[];
const frames = displays.map(({ id, bounds }) => ({
  id, bounds, image: { getSize: () => physical[id], toBitmap: () => Buffer.from([id]) } as Electron.NativeImage,
}));

function fakeWindow(id: number) {
  return Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { id, mainFrame: {}, send: vi.fn() }),
    focus: vi.fn(), isVisible: () => true, isDestroyed: () => false, showInactive: vi.fn(), hide: vi.fn(), destroy: vi.fn(),
  }) as unknown as BrowserWindow;
}
const main = fakeWindow(5);
const getOwner = vi.fn();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/BsAAAAASUVORK5CYII=', 'base64');
const overlays = [fakeWindow(6), fakeWindow(7)];
function invoke(channel: string, win: BrowserWindow, ...args: unknown[]) {
  const sender = win.webContents;
  return handlers.get(channel)!({ sender, senderFrame: sender.mainFrame }, ...args);
}
const start = (hide = false) => invoke(Channel.Start, main, process.cwd(), hide);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  getOwner.mockReturnValue('user');
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  vi.mocked(screen.getAllDisplays).mockReturnValue(displays);
  vi.mocked(screen.getDisplayNearestPoint).mockReturnValue(displays[1]);
  vi.mocked(createCompanionWindow).mockReturnValueOnce(overlays[0]).mockReturnValueOnce(overlays[1]);
  vi.mocked(windowsMonitorBounds).mockReturnValueOnce(physical[0]).mockReturnValueOnce(physical[1]);
  vi.mocked(fitWindowsOverlay).mockReturnValue(true);
  vi.mocked(captureDisplayImages).mockResolvedValue(frames);
  registerScreenshotHandlers({
    getMainWindow: () => main,
    getCompanion: () => ({
      withComposerScreenshot: (run: (...args: unknown[]) => unknown) => run({}, []),
    }) as unknown as DesktopCompanionManager,
    getOwner,
    checkDirectory: directory => ({ ok: true, directory }),
  });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  screen.removeAllListeners();
  for (const win of overlays) {
    win.removeAllListeners();
    win.webContents.removeAllListeners();
  }
  vi.useRealTimers();
});

describe('composer capture session', () => {
  const p3 = '{primaries:P3, transfer:SRGB, matrix:RGB, range:FULL}';
  const calibrated = '{primaries:P3, transfer:{0.0777*x + 0.0000 if abs(x) < 0.0450 else '
    + 'sign(x)*((0.9495*abs(x) + 0.0495)**2.3955 + 0.0003)}, matrix:RGB, range:FULL}';
  test.each([p3, calibrated])('uses the source profile for each macOS tile, including foreign frames (%s)', async profile => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    vi.mocked(screen.getAllDisplays).mockReturnValue([
      { ...displays[1], colorSpace: profile },
      { ...displays[0], colorSpace: '{primaries:BT709, transfer:SRGB, matrix:RGB, range:FULL}' },
    ]);
    const result = start();
    expect(await invoke(Channel.Frame, overlays[0])).toMatchObject({
      display: { id: 1 }, colorSpace: ScreenshotColorSpace.DisplayP3,
    });
    expect(await invoke(Channel.Frame, overlays[0], 0)).toMatchObject({
      display: { id: 0 }, colorSpace: ScreenshotColorSpace.SRGB,
    });
    expect(await invoke(Channel.Frame, overlays[1], 1)).toMatchObject({
      display: { id: 1 }, colorSpace: ScreenshotColorSpace.DisplayP3,
    });
    invoke(Channel.Cancel, overlays[0]);
    await result;
  });

  test.each([
    ['win32', p3],
    ['darwin', ''],
    ['darwin', calibrated.replace('2.3955', '1.8000')],
    ['darwin', calibrated.replace('0.0450', '0.1500')],
    ['darwin', '{primaries:P3, transfer:PQ (white:203 nits), matrix:RGB, range:FULL}'],
    ['darwin', '{primaries:P3, transfer:LINEAR, matrix:RGB, range:FULL}'],
    ['darwin', '{primaries:BT2020, transfer:SRGB, matrix:RGB, range:FULL}'],
  ])('keeps the original sRGB path on %s for "%s"', async (system, colorSpace) => {
    Object.defineProperty(process, 'platform', { ...platform, value: system });
    vi.mocked(screen.getAllDisplays).mockReturnValue(displays.map(d => ({ ...d, colorSpace })));
    const result = start();
    expect(await invoke(Channel.Frame, overlays[0])).toMatchObject({ colorSpace: ScreenshotColorSpace.SRGB });
    invoke(Channel.Cancel, overlays[0]);
    await result;
  });

  test('rejects other senders, recaptures reduced thumbnails and verifies all windows before editing', async () => {
    vi.mocked(captureDisplayImages).mockResolvedValue([frames[0], { ...frames[0], id: 1 }]);
    vi.mocked(captureWindowsDisplays).mockReturnValue(frames);
    const result = start();
    expect(await start()).toEqual({ error: ScreenshotError.Capture });
    expect(() => invoke(Channel.Frame, main)).toThrow();
    expect(await invoke(Channel.Frame, overlays[0], 1)).toMatchObject({
      display: { id: 1, bounds: physical[1] }, pixels: Buffer.from([1]),
    });
    expect(captureWindowsDisplays).toHaveBeenCalledOnce();
    invoke(Channel.Ready, overlays[0]);
    expect(overlays[0].showInactive).not.toHaveBeenCalled();
    invoke(Channel.Ready, overlays[1]);
    expect(fitWindowsOverlay).toHaveBeenCalledTimes(4);
    expect(fitWindowsOverlay).toHaveBeenLastCalledWith(overlays[1], physical[1]);
    expect(overlays[1].focus).toHaveBeenCalledOnce();
    screen.emit('display-metrics-changed', {}, displays[0], ['workArea']);
    await vi.advanceTimersByTimeAsync(12000);
    expect(overlays[0].destroy).not.toHaveBeenCalled();
    screen.emit('display-metrics-changed', {}, displays[0], ['scaleFactor']);
    expect(await result).toEqual({});
    expect(overlays[1].destroy).toHaveBeenCalledOnce();
    expect(screen.listenerCount('display-removed')).toBe(0);
  });

  test('rejects a clipped client area after showing the overlays', async () => {
    const result = start();
    vi.mocked(fitWindowsOverlay).mockReturnValue(false);
    for (const win of overlays) invoke(Channel.Ready, win);
    expect(await result).toEqual({ error: ScreenshotError.Capture });
    for (const win of overlays) expect(win.destroy).toHaveBeenCalledOnce();
  });

  test('unplug during hide restores the window without starting the late capture', async () => {
    const result = start(true);
    expect(main.hide).toHaveBeenCalledOnce();
    screen.emit('display-removed', {}, displays[0]);
    expect(await result).toEqual({});
    await vi.advanceTimersByTimeAsync(250);
    expect(captureDisplayImages).not.toHaveBeenCalled();
    expect(main.showInactive).toHaveBeenCalledOnce();
  });

  test('subframes and hash navigation keep the draft alive, actual reload removes listeners', async () => {
    const result = start();
    main.webContents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    main.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(await invoke(Channel.Frame, overlays[0])).toMatchObject({ display: { id: 0 } });
    main.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(await result).toEqual({});
    expect(main.webContents.listenerCount('did-start-navigation')).toBe(0);
    expect(main.listenerCount('closed')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('rejects invalid data and retries a failed write without losing the editor', async () => {
    const result = start();
    for (const win of overlays) invoke(Channel.Ready, win);
    const attach = (bytes: Buffer) => invoke(Channel.Submit, overlays[0], bytes, ScreenshotAction.Attach);
    expect(await attach(Buffer.alloc(100))).toBe(ScreenshotError.Write);
    expect(saveWorkspaceScreenshot).not.toHaveBeenCalled();
    vi.mocked(saveWorkspaceScreenshot).mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }))
      .mockResolvedValueOnce('saved.png');
    expect(await attach(png)).toBe(ScreenshotError.Write);
    expect(overlays[0].destroy).not.toHaveBeenCalled();
    const saving = attach(png);
    expect(await attach(png)).toBe(ScreenshotError.Capture);
    expect(await saving).toBeNull();
    expect(await result).toEqual({ path: 'saved.png' });
    expect(saveWorkspaceScreenshot).toHaveBeenCalledTimes(2);
  });

  test('Save As keeps the editor after cancel or disk errors and never attaches a copy', async () => {
    const result = start();
    for (const win of overlays) invoke(Channel.Ready, win);
    const save = () => invoke(Channel.Submit, overlays[1], png, ScreenshotAction.Save);
    vi.mocked(dialog.showSaveDialog)
      .mockResolvedValueOnce({ canceled: true, filePath: '' })
      .mockResolvedValue({ canceled: false, filePath: 'chosen.png' });
    expect(await save()).toBeNull();
    expect(fs.writeFile).not.toHaveBeenCalled();
    vi.mocked(fs.writeFile).mockRejectedValueOnce(new Error('full'));
    expect(await save()).toBe(ScreenshotError.Write);
    expect(overlays[1].destroy).not.toHaveBeenCalled();
    expect(await save()).toBeNull();
    expect(await result).toEqual({});
    expect(fs.writeFile).toHaveBeenLastCalledWith('chosen.png', png, { mode: 0o600 });
    expect(saveWorkspaceScreenshot).not.toHaveBeenCalled();
  });

  test('account change blocks cross-screen reads and writing to the old workspace', async () => {
    const result = start();
    for (const win of overlays) invoke(Channel.Ready, win);
    getOwner.mockReturnValue('other');
    await expect(invoke(Channel.Frame, overlays[0], 1)).rejects.toThrow();
    expect(await invoke(Channel.Submit, overlays[0], png, ScreenshotAction.Attach)).toBe(ScreenshotError.Capture);
    expect(saveWorkspaceScreenshot).not.toHaveBeenCalled();
    invoke(Channel.Cancel, overlays[0]);
    expect(await result).toEqual({});
  });

  test('renderer crash restores the hidden window and invalidates stale IPC', async () => {
    const result = start(true);
    overlays[1].webContents.emit('render-process-gone');
    expect(await result).toEqual({ error: ScreenshotError.Capture });
    expect(main.showInactive).toHaveBeenCalledOnce();
    expect(() => invoke(Channel.Frame, overlays[1])).toThrow();
  });

  test('a missing renderer cannot leave the main window hidden indefinitely', async () => {
    const result = start(true);
    await vi.advanceTimersByTimeAsync(10001);
    expect(await result).toEqual({ error: ScreenshotError.Capture });
    expect(main.showInactive).toHaveBeenCalledOnce();
  });
});
