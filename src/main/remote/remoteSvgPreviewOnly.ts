import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { RemoteOwner } from '../../shared/remote/constants';
import { RemoteFileReason } from '../../shared/remote/files';
import { captureRemoteFileSnapshot, remoteFileCacheDirectory, type RemoteFileSnapshot } from './remoteFileSnapshots';

interface RasterContext { cacheRoot: string; owner: RemoteOwner; maxOutputBytes?: number; assert(): void }
const mimeByExtension: Record<string, string> = { '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.avif': 'image/avif' };
const maxRasterBytes = 30 * 1024 * 1024;

// SVG is decoded as an image. No artifact markup or script is inserted into a document.
export async function captureRasterPreview(name: string, snapshot: RemoteFileSnapshot, context: RasterContext): Promise<RemoteFileSnapshot | undefined> {
  const mime = mimeByExtension[path.extname(name).toLowerCase()];
  if (!mime || !snapshot.sha256 || Number(snapshot.sizeBytes) > maxRasterBytes
    || path.dirname(snapshot.path) !== remoteFileCacheDirectory(context.cacheRoot, context.owner)) return;
  context.assert();
  const handle = await fs.open(snapshot.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || String(stat.size) !== snapshot.sizeBytes) return;
    bytes = await handle.readFile();
    if (createHash('sha256').update(bytes).digest('hex') !== snapshot.sha256) return;
  } finally { await handle.close(); }
  context.assert();
  const { BrowserWindow } = await import('electron');
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'remote-artifact-image-decoder',
    sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, disableDialogs: true, devTools: false } });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  const page = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; base-uri \'none\'">';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let guard: ReturnType<typeof setInterval> | undefined;
  try {
    const render = async () => {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
      context.assert();
      return contents.executeJavaScript(`(async () => {
        const image = new Image();
        image.src = 'data:${mime};base64,${bytes.toString('base64')}';
        await image.decode();
        const w = image.naturalWidth, h = image.naturalHeight;
        if (!w || !h) return null;
        const scale = Math.min(1, 4096 / w, 4096 / h, Math.sqrt(8000000 / (w * h)));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      })()`) as Promise<string | null>;
    };
    let png: string | null;
    try {
      png = await Promise.race([render(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Image decoding timed out')), 15000);
        guard = setInterval(() => { try { context.assert(); } catch (error) { reject(error); } }, 250);
      })]);
    } catch (error) {
      context.assert();
      if (error instanceof Error && error.message === RemoteFileReason.Access) throw error;
      return;
    }
    const limit = Math.min(maxRasterBytes, context.maxOutputBytes ?? maxRasterBytes);
    if (!png?.startsWith('data:image/png;base64,') || png.length > 4 * Math.ceil(limit / 3) + 22) return;
    const pixels = Buffer.from(png.slice(22), 'base64');
    if (pixels.length > limit) return;
    context.assert();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-raster-preview-'));
    try {
      const file = path.join(dir, 'preview.png');
      await fs.writeFile(file, pixels, { flag: 'wx', mode: 0o600 });
      return await captureRemoteFileSnapshot(file, context.cacheRoot, context.owner, limit, context.assert);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  } finally {
    clearTimeout(timer); clearInterval(guard);
    if (!win.isDestroyed()) win.destroy();
  }
}
export const captureSvgPreviewOnly = captureRasterPreview;
