import fs from 'node:fs/promises';
import path from 'node:path';

import { type BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, screen } from 'electron';

import { DSH_MAX_IMAGE_ATTACHMENT_BYTES } from '../../../shared/attachments/constants';
import { DesktopCompanionSurface } from '../../../shared/desktopCompanion/constants';
import {
  ScreenshotAction, ScreenshotChannel, ScreenshotColorSpace, ScreenshotError, type ScreenshotFrame, type ScreenshotResult,
} from '../../../shared/screenshot/constants';
import { captureDisplayImages } from '../../desktopCompanion/companionScreenshot';
import { type CompanionWindowEnvironment, createCompanionWindow } from '../../desktopCompanion/companionWindow';
import type { DesktopCompanionManager } from '../../desktopCompanion/desktopCompanionManager';
import type { CoworkWorkingDirectoryCheck } from '../../libs/coworkWorkingDirectory';
import { saveWorkspaceScreenshot, screenshotFilename } from '../../libs/screenshotFiles';
import { captureWindowsDisplays, fitWindowsOverlay, windowsMonitorBounds } from '../../libs/windowsScreenCapture';

interface Dependencies {
  getMainWindow(): BrowserWindow | null;
  getCompanion(): DesktopCompanionManager | null;
  getOwner(): string | null;
  checkDirectory(directory: string): CoworkWorkingDirectoryCheck;
}

type Images = Awaited<ReturnType<typeof captureDisplayImages>>;
interface Overlay { win: BrowserWindow; id: number; ready: boolean; physical?: Electron.Rectangle }

// macOS returns display-encoded BGRA without its profile. Chromium describes calibrated
// Apple panels with a piecewise curve close to sRGB instead of the SRGB enum.
function usesDisplayP3(profile: string) {
  const transfer = /^\{primaries:P3, transfer:(.+), matrix:RGB, range:FULL\}$/.exec(profile)?.[1];
  if (!transfer) return false;
  if (transfer === 'SRGB') return true;
  // Accept only the SDR curve with a knee near 0.04 and exponent near 2.4.
  return transfer.startsWith('{') && /if abs\(x\) < 0\.04\d+ else /.test(transfer) && /\*\*2\.[34]\d+/.test(transfer);
}

class ScreenshotSession {
  private overlays = new Map<number, Overlay>();
  private readonly p3Displays = new Set<number>();
  private images?: Promise<Images>;
  private started = performance.now();
  private resolve!: (result: ScreenshotResult) => void;
  private timer?: NodeJS.Timeout;
  private submitting = false;
  private finished = false;
  private owner: string | null;

  constructor(private deps: Dependencies, private directory: string) {
    this.owner = deps.getOwner();
  }

  private finish = (result: ScreenshotResult) => {
    if (this.finished) return;
    this.finished = true;
    this.resolve(result);
  };

  cancel = () => this.finish({});
  private displayChanged = () => {
    console.debug('[Screenshot] Display layout changed, discarding capture');
    this.cancel();
  };
  private navigation = ({ isMainFrame, isSameDocument }: Electron.WebContentsDidStartNavigationEventParams) => {
    if (isMainFrame && !isSameDocument) this.cancel();
  };
  // The macOS Dock and menu bar change workArea while an overlay opens.
  // Only changes to the underlying pixel geometry invalidate the snapshot.
  private metricsChanged = (_event: Electron.Event, _display: Electron.Display, changes: string[]) => {
    if (changes.some(key => key !== 'workArea')) this.displayChanged();
  };
  fail = (reason: string) => {
    if (this.finished) return;
    console.warn('[Screenshot] Capture failed', { reason, ms: Math.round(performance.now() - this.started) });
    this.finish({ error: ScreenshotError.Capture });
  };

  async run(env: CompanionWindowEnvironment, main: BrowserWindow, windows: Array<BrowserWindow | null>) {
    const hidden = windows.filter((win): win is BrowserWindow => !!win && !win.isDestroyed() && win.isVisible());
    const result = new Promise<ScreenshotResult>(resolve => { this.resolve = resolve; });
    screen.on('display-added', this.displayChanged);
    screen.on('display-removed', this.displayChanged);
    screen.on('display-metrics-changed', this.metricsChanged);
    main.once('closed', this.cancel);
    main.webContents.once('render-process-gone', this.cancel);
    main.webContents.on('did-start-navigation', this.navigation);
    this.timer = setTimeout(() => this.fail('startup timeout'), 10000);
    try {
      for (const win of hidden) win.hide();
      const displays = screen.getAllDisplays();
      if (!displays.length || new Set(displays.map(d => d.id)).size !== displays.length) {
        throw new Error('Ambiguous display IDs');
      }
      const physical = new Map<number, Electron.Rectangle>();
      if (process.platform === 'darwin') {
        for (const display of displays) {
          if (usesDisplayP3(display.colorSpace)) this.p3Displays.add(display.id);
        }
      }
      if (process.platform === 'win32') {
        for (const display of displays) {
          const bounds = windowsMonitorBounds(display.bounds);
          if ([...physical.values()].some(other => other.x === bounds.x && other.y === bounds.y)) {
            throw new Error('Ambiguous monitor layout');
          }
          physical.set(display.id, bounds);
        }
      }
      // Load hidden, lightweight overlays in parallel with the compositor settling and the single capture.
      this.images = (async () => {
        if (hidden.length) await new Promise(resolve => setTimeout(resolve, 200));
        if (this.finished) return [];
        const start = performance.now();
        let images = await captureDisplayImages(displays);
        if (this.finished) return [];
        console.debug('[Screenshot] Captured displays', {
          ms: Math.round(performance.now() - start),
          displays: images.map(({ image }) => image.getSize(1)),
        });
        if (!physical.size) return images;
        // Even valid display IDs can carry a scaled thumbnail. Never stretch a reduced preview.
        if (images.some(image => {
          const size = image.image.getSize(1);
          const target = physical.get(image.id)!;
          return size.width !== target.width || size.height !== target.height;
        })) {
          console.warn('[Screenshot] Thumbnail resolution mismatch, using Windows capture');
          images = captureWindowsDisplays(displays);
        }
        return images.map(image => ({ ...image, bounds: physical.get(image.id)! }));
      })();
      void this.images.catch(() => this.fail('display capture'));
      for (const display of displays) {
        const win = createCompanionWindow(env, {
          surface: DesktopCompanionSurface.Screenshot, bounds: display.bounds, focusable: true, screenshotEditor: true,
        });
        const target = physical.get(display.id);
        this.overlays.set(win.webContents.id, { win, id: display.id, ready: false, physical: target });
        if (target) fitWindowsOverlay(win, target);
        win.once('closed', this.cancel);
        win.webContents.once('did-fail-load', () => this.fail('overlay load'));
        win.webContents.once('render-process-gone', () => this.fail('overlay process exited'));
        win.once('unresponsive', () => this.fail('overlay unresponsive'));
      }
      return await result;
    } finally {
      this.finished = true;
      clearTimeout(this.timer);
      this.images = undefined;
      screen.removeListener('display-added', this.displayChanged);
      screen.removeListener('display-removed', this.displayChanged);
      screen.removeListener('display-metrics-changed', this.metricsChanged);
      main.removeListener('closed', this.cancel);
      if (!main.isDestroyed()) {
        main.webContents.removeListener('render-process-gone', this.cancel);
        main.webContents.removeListener('did-start-navigation', this.navigation);
      }
      for (const { win } of this.overlays.values()) if (!win.isDestroyed()) win.destroy();
      this.overlays.clear();
      for (const win of hidden) if (!win.isDestroyed()) win.showInactive();
      if (!main.isDestroyed() && main.isVisible()) main.focus();
    }
  }

  sender(event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>) {
    const overlay = this.overlays.get(event.sender.id);
    return overlay && !this.finished && event.senderFrame === event.sender.mainFrame ? overlay : undefined;
  }

  async frame(overlay: Overlay, id = overlay.id): Promise<ScreenshotFrame> {
    const images = await this.images;
    if (!images || this.finished || this.owner !== this.deps.getOwner()) throw new Error('Inactive capture');
    const image = images.find(item => item.id === id);
    if (!image) throw new Error('Missing screenshot frame');
    const displays = images.map(item => ({ id: item.id, bounds: item.bounds, ...item.image.getSize(1) }));
    // Transfer lossless BGRA once per display. Other frames are requested only on a spanning export.
    const colorSpace = this.p3Displays.has(id) ? ScreenshotColorSpace.DisplayP3 : ScreenshotColorSpace.SRGB;
    return { displays, display: displays[images.indexOf(image)], colorSpace, pixels: image.image.toBitmap({ scaleFactor: 1 }) };
  }

  ready(overlay: Overlay) {
    if (overlay.ready) return;
    overlay.ready = true;
    if ([...this.overlays.values()].some(item => !item.ready)) return;
    try {
      const active = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      for (const { win } of this.overlays.values()) win.showInactive();
      for (const { id, win } of this.overlays.values()) if (id === active.id) win.focus();
      for (const { win, physical } of this.overlays.values()) {
        if (physical && !fitWindowsOverlay(win, physical)) return this.fail('clipped client area');
      }
      // Only spanning exports need to fetch another monitor from the main process.
      if (this.overlays.size === 1) this.images = undefined;
      clearTimeout(this.timer);
      console.log('[Screenshot] Overlays ready', {
        count: this.overlays.size, ms: Math.round(performance.now() - this.started),
      });
    } catch {
      this.fail('overlay presentation');
    }
  }

  sync(sender: Overlay, state: unknown) {
    for (const overlay of this.overlays.values()) {
      if (overlay !== sender && !overlay.win.isDestroyed()) overlay.win.webContents.send(ScreenshotChannel.Sync, state);
    }
  }

  async submit(overlay: Overlay, bytes: Uint8Array, action: ScreenshotAction): Promise<ScreenshotError | null> {
    if (this.submitting || !overlay.ready || this.owner !== this.deps.getOwner()) return ScreenshotError.Capture;
    if (action !== ScreenshotAction.Save && action !== ScreenshotAction.Attach) return ScreenshotError.Write;
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 33 ||
        !Buffer.from(bytes.buffer, bytes.byteOffset, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
      return ScreenshotError.Write;
    }
    if (bytes.byteLength > DSH_MAX_IMAGE_ATTACHMENT_BYTES && action === ScreenshotAction.Attach) return ScreenshotError.Size;
    this.submitting = true;
    try {
      if (action === ScreenshotAction.Save) {
        const saved = await dialog.showSaveDialog(overlay.win, {
          defaultPath: screenshotFilename(), filters: [{ name: 'PNG', extensions: ['png'] }],
        });
        if (saved.canceled || !saved.filePath || this.finished) return null;
        if (this.owner !== this.deps.getOwner()) return ScreenshotError.Capture;
        await fs.writeFile(saved.filePath, bytes, { mode: 0o600 });
        this.cancel();
      } else if (action === ScreenshotAction.Attach) {
        const file = await saveWorkspaceScreenshot(this.directory, bytes);
        this.finish(this.owner === this.deps.getOwner() ? { path: file } : {});
      }
      console.debug('[Screenshot] PNG written', { action, bytes: bytes.length });
      return null;
    } catch (error) {
      console.warn('[Screenshot] PNG write failed', { action, code: (error as NodeJS.ErrnoException)?.code });
      return ScreenshotError.Write;
    } finally {
      this.submitting = false;
    }
  }
}

export function registerScreenshotHandlers(deps: Dependencies): void {
  let session: ScreenshotSession | null = null;
  ipcMain.handle(ScreenshotChannel.Start, async (event, directory: string, hide: boolean): Promise<ScreenshotResult> => {
    const main = deps.getMainWindow();
    const companion = deps.getCompanion();
    if (!main || main.isDestroyed() || event.sender !== main.webContents || event.senderFrame !== event.sender.mainFrame ||
        !companion || session || typeof hide !== 'boolean') return { error: ScreenshotError.Capture };
    try {
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) return { error: ScreenshotError.Folder };
      const check = deps.checkDirectory(directory);
      if (!check.ok) return { error: ScreenshotError.Folder };
      const current = new ScreenshotSession(deps, check.directory);
      session = current;
      return await companion.withComposerScreenshot((env, windows) =>
        current.run(env, main, hide ? [...windows, main] : windows)) ?? {};
    } catch {
      console.warn('[Screenshot] Could not start screen capture');
      return { error: ScreenshotError.Capture };
    } finally {
      session = null;
    }
  });

  function trusted(event: IpcMainInvokeEvent) {
    const overlay = session?.sender(event);
    if (!overlay || !session) throw new Error('Inactive screenshot overlay');
    return { current: session, overlay };
  }

  ipcMain.handle(ScreenshotChannel.Frame, (event, id?: number) => {
    const { current, overlay } = trusted(event);
    return current.frame(overlay, id);
  });
  ipcMain.handle(ScreenshotChannel.Ready, event => {
    const { current, overlay } = trusted(event);
    current.ready(overlay);
  });
  ipcMain.on(ScreenshotChannel.Sync, (event, state) => {
    const overlay = session?.sender(event);
    if (overlay) session?.sync(overlay, state);
  });
  ipcMain.handle(ScreenshotChannel.Cancel, (event, failed?: boolean) => {
    const { current } = trusted(event);
    if (failed) current.fail('renderer decode');
    else current.cancel();
  });
  ipcMain.handle(ScreenshotChannel.Submit, (event, bytes: Uint8Array, action: ScreenshotAction) => {
    const { current, overlay } = trusted(event);
    return current.submit(overlay, bytes, action);
  });
}
