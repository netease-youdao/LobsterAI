import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, screen } from 'electron';

import type { DarklineWebViewerRequest, DarklineWebViewerResponse } from '../../../shared/darkline/constants';

const VIEWER_WORLD = 1001;
let viewer: BrowserWindow | null = null;
let pending = Promise.resolve();

// Runs in an isolated world in the bundled reader. Keep this function self-contained.
// Darkline's Rune bridge accepts a File via the same drop target as a manual drag.
async function deliverPdf(indexUrl: string, fileUrl: string, name: string): Promise<void> {
  if (location.href !== indexUrl) throw new Error('Unexpected Darkline viewer URL');
  const deadline = Date.now() + 15000;
  const wait = () => new Promise(resolve => setTimeout(resolve, 50));
  while (document.getElementById('boot') || !document.querySelector('[data-rune-a11y]')) {
    if (Date.now() >= deadline) throw new Error('Darkline startup timed out');
    await wait();
  }
  const target = document.querySelector('[data-rune-a11y]');
  if (!target) throw new Error('Darkline drop target unavailable');
  const response = await fetch(fileUrl, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error('Unable to read local PDF');
  const file = new File([await response.blob()], name, { type: 'application/pdf' });
  const dataTransfer = new DataTransfer();
  dataTransfer.items.add(file);
  const options = {
    dataTransfer, bubbles: true, cancelable: true,
    clientX: Math.floor(innerWidth / 2), clientY: Math.floor(innerHeight / 2),
  };
  target.dispatchEvent(new DragEvent('dragover', options));
  if (target.dispatchEvent(new DragEvent('drop', options))) throw new Error('Darkline rejected file drop');
  const openedBy = Date.now() + 15000;
  while (!document.title.includes(name)) {
    if (Date.now() >= openedBy) throw new Error('Darkline did not open the PDF');
    await wait();
  }
}

async function withViewerTimeout(win: BrowserWindow, task: Promise<unknown>, timeout: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onClosed: () => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    onClosed = () => reject(new Error('Darkline viewer closed'));
    win.once('closed', onClosed);
    timer = setTimeout(() => {
      console.warn('[Darkline] Viewer request timed out');
      reject(new Error('Darkline viewer timed out'));
      if (!win.isDestroyed()) win.destroy();
    }, timeout);
  });
  try {
    await Promise.race([task, interrupted]);
  } finally {
    clearTimeout(timer);
    win.removeListener('closed', onClosed!);
  }
}

async function showViewer({ filePath }: DarklineWebViewerRequest): Promise<void> {
  if (filePath && !(await stat(filePath)).isFile()) throw new Error('Invalid PDF file');
  const roots = app.isPackaged ? [process.resourcesPath] : [
    path.join(app.getAppPath(), 'resources'), path.join(process.cwd(), 'resources'),
  ];
  const index = roots
    .map(root => path.join(root, 'darkline-web', 'index.html')).find(candidate => existsSync(candidate));
  if (!index) throw new Error('Darkline Web viewer assets are unavailable.');
  if (!viewer || viewer.isDestroyed()) {
    const { width, height } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workAreaSize;
    const win = new BrowserWindow({
      width: Math.min(width, 1280), height: Math.min(height, 860),
      minWidth: Math.min(width, 800), minHeight: Math.min(height, 560),
      title: 'Darkline PDF',
      webPreferences: { partition: 'darkline-reader', contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    viewer = win;
    // The bundled WASM app runs with its own session and local assets only.
    win.webContents.session.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_details, callback) => callback({ cancel: true }),
    );
    win.webContents.once('render-process-gone', (_event, details) => {
      console.warn(`[Darkline] Viewer process gone reason=${details.reason}`);
      if (!win.isDestroyed()) win.destroy();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.once('closed', () => {
      if (viewer === win) viewer = null;
    });
    try {
      await withViewerTimeout(win, win.loadFile(index), 20000);
    } catch (error) {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  }
  const win = viewer;
  if (!win || win.isDestroyed()) throw new Error('Darkline viewer was closed');
  win.show();
  win.focus();
  if (!filePath) return;
  const args = [pathToFileURL(index).href, pathToFileURL(filePath).href, path.basename(filePath)];
  await withViewerTimeout(win, win.webContents.executeJavaScriptInIsolatedWorld(VIEWER_WORLD, [
    { code: `(${deliverPdf.toString()})(...${JSON.stringify(args)})` },
  ]), 65000);
}

// Serialize launches so a second click cannot interrupt WASM startup or a pending drop.
export async function openDarklineViewer(request: DarklineWebViewerRequest): Promise<DarklineWebViewerResponse> {
  const task = pending.then(() => showViewer(request));
  pending = task.catch((): void => {});
  await task;
  return { success: true };
}
