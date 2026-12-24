import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import type { RemoteOwner } from '../../shared/remote/constants';
import { RemoteFileReason } from '../../shared/remote/files';
import { captureRemoteFileSnapshot, remoteFileCacheDirectory, type RemoteFileSnapshot } from './remoteFileSnapshots';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

const maxBytes = 30 * 1024 * 1024;
interface Context { cacheRoot: string; owner: RemoteOwner; assert(): void; complexOnly?: boolean; maxOutputBytes?: number }
interface Page { width: number; height: number; widthPoints: number; heightPoints: number; pixels: Buffer }

// Write an image-only PDF from Chromium's JPEG encoder. No input PDF object, Office part,
// hyperlink, annotation, embedded file, script or metadata is copied into the result.
export function documentRasterPdf(pages: Page[]): Buffer {
  const parts: Buffer[] = [];
  const offsets: number[] = [0];
  let length = 0;
  const write = (value: string | Buffer): void => {
    const bytes = typeof value === 'string' ? Buffer.from(value, 'ascii') : value;
    parts.push(bytes); length += bytes.length;
  };
  const object = (number: number, content: Array<string | Buffer>): void => {
    offsets[number] = length;
    write(`${number} 0 obj\n`); for (const part of content) write(part); write('\nendobj\n');
  };
  write('%PDF-1.4\n');
  object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  object(2, [`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, n) => `${3 + n * 3} 0 R`).join(' ')}] >>`]);
  for (const [index, page] of pages.entries()) {
    const id = 3 + index * 3, width = Number(page.widthPoints.toFixed(3)), height = Number(page.heightPoints.toFixed(3));
    const paint = `q ${width} 0 0 ${height} 0 0 cm /PageImage Do Q\n`;
    object(id, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /PageImage ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`]);
    object(id + 1, [`<< /Length ${paint.length} >>\nstream\n${paint}endstream`]);
    object(id + 2, [`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.pixels.length} >>\nstream\n`, page.pixels, '\nendstream']);
  }
  const xref = length;
  write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) write(`${String(offset).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts, length);
}

async function preflightOffice(extension: string, snapshot: RemoteFileSnapshot, { assert, complexOnly }: Context): Promise<boolean> {
  const worker = new Worker(remoteWorkerPath(RemoteWorkerFile.WorkbookPreview), {
    workerData: { preflightDocument: extension, complexOnly, source: snapshot.path, sha256: snapshot.sha256 }, resourceLimits: { maxOldGenerationSizeMb: 256 },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let guard: ReturnType<typeof setInterval> | undefined;
  try {
    return await new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), 15_000);
      guard = setInterval(() => { try { assert(); } catch { resolve(false); } }, 100);
      worker.once('message', ok => resolve(ok === true)); worker.once('error', () => resolve(false)); worker.once('exit', () => resolve(false));
    });
  } finally { clearTimeout(timer); clearInterval(guard); await worker.terminate(); }
}

export async function captureDocumentPreviewOnly(name: string, snapshot: RemoteFileSnapshot, context: Context): Promise<RemoteFileSnapshot | undefined> {
  const extension = path.extname(name).toLowerCase();
  const outputBudget = Math.min(maxBytes, context.maxOutputBytes ?? maxBytes);
  if (!['.docx', '.pptx', '.pdf'].includes(extension) || !snapshot.sha256 || Number(snapshot.sizeBytes) > maxBytes
    || path.dirname(snapshot.path) !== remoteFileCacheDirectory(context.cacheRoot, context.owner)) return;
  context.assert();
  if (extension !== '.pdf' && !await preflightOffice(extension, snapshot, context)) return;
  const handle = await fs.open(snapshot.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || String(stat.size) !== snapshot.sizeBytes || stat.size > maxBytes || stat.size < 1) return;
    bytes = await handle.readFile();
    if (createHash('sha256').update(bytes).digest('hex') !== snapshot.sha256) return;
  } finally { await handle.close(); }
  context.assert();
  const { app, BrowserWindow, session } = await import('electron');
  const dist = path.join(app.getAppPath(), 'dist'), host = path.join(dist, 'remote-document-preview.html');
  const partition = createHash('sha256').update(context.owner.userId).update('\0').update(context.owner.scopeKey).digest('hex');
  const sandbox = session.fromPartition('remote-document-' + partition, { cache: false });
  sandbox.setPermissionRequestHandler((_wc, _permission, decide) => decide(false));
  sandbox.setPermissionCheckHandler(() => false);
  sandbox.webRequest.onBeforeRequest((details, done) => {
    let allowed = false;
    try {
      const url = new URL(details.url), file = fileURLToPath(url);
      allowed = file === host || path.dirname(file) === path.join(dist, 'library-preview-assets') && /\.(?:m?js|css)$/iu.test(file);
    } catch { /* In-memory images and PDF.js worker bootstrap blobs, never an external origin. */ allowed = /^(?:data|blob):/u.test(details.url); }
    done({ cancel: !allowed });
  });
  const win = new BrowserWindow({ show: false, frame: false, width: 1500, height: 1500, useContentSize: true,
    backgroundColor: '#ffffff', paintWhenInitiallyHidden: true, webPreferences: { session: sandbox,
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, plugins: false,
      backgroundThrottling: false, devTools: false, disableDialogs: true, spellcheck: false, navigateOnDragDrop: false } });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  let guard: ReturnType<typeof setInterval> | undefined, timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const render = async (): Promise<Buffer | undefined> => {
      await win.loadFile(host);
      context.assert();
      const count = await contents.executeJavaScript(`window.prepareRemoteDocument('${extension}', '${bytes.toString('base64')}')`) as number;
      if (!Number.isSafeInteger(count) || count < 1 || count > 100) return;
      const pages: Page[] = [];
      let total = 0, pixels = 0;
      for (let i = 0; i < count; i++) {
        context.assert();
        const { width, height, widthPoints, heightPoints } = await contents.executeJavaScript(`window.showRemoteDocumentPage(${i})`) as Omit<Page, 'pixels'>;
        if (![width, height].every(side => Number.isInteger(side) && side > 0 && side <= 1500)
          || ![widthPoints, heightPoints].every(side => Number.isFinite(side) && side > 0 && side <= 14400)) return;
        pixels += width * height;
        if (pixels > 100_000_000) return;
        const image = await contents.capturePage({ x: 0, y: 0, width, height }, { stayHidden: true });
        if (image.isEmpty()) return;
        const encoded = image.resize({ width, height }).toJPEG(87);
        total += encoded.length;
        if (total > outputBudget) return;
        pages.push({ width, height, widthPoints, heightPoints, pixels: encoded });
      }
      return documentRasterPdf(pages);
    };
    let pdf: Buffer | undefined;
    try {
      pdf = await Promise.race([render(), new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Document preview timed out')), 45_000);
        guard = setInterval(() => { try { context.assert(); } catch (error) { reject(error); } }, 100);
      })]);
    } catch (error) {
      context.assert();
      if (error instanceof Error && error.message === RemoteFileReason.Access) throw error;
      return;
    }
    if (!pdf || pdf.length > outputBudget) return;
    context.assert();
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-document-preview-'));
    try {
      const file = path.join(directory, 'preview.pdf');
      await fs.writeFile(file, pdf, { flag: 'wx', mode: 0o600 });
      return await captureRemoteFileSnapshot(file, context.cacheRoot, context.owner, outputBudget, context.assert);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  } finally {
    clearTimeout(timeout); clearInterval(guard);
    if (!win.isDestroyed()) win.destroy();
  }
}
