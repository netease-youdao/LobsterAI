import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { RemoteFileReason } from '../../shared/remote/files';
import { captureDocumentPreviewOnly, documentRasterPdf } from './remoteDocumentPreviewOnly';
import { remoteFileCacheDirectory } from './remoteFileSnapshots';

const tempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('electron');
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function stagedPdfSnapshot(owner: { userId: string; scopeKey: string }) {
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-preview-only-'));
  tempDirs.push(cacheRoot);
  const cacheDir = remoteFileCacheDirectory(cacheRoot, owner);
  fs.mkdirSync(cacheDir, { recursive: true });
  const bytes = Buffer.from('%PDF-1.4\n%%EOF\n');
  const filePath = path.join(cacheDir, 'source.pdf');
  fs.writeFileSync(filePath, bytes);
  return {
    cacheRoot,
    snapshot: {
      path: filePath,
      sizeBytes: String(bytes.length),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    },
  };
}

it('writes a readable image-only PDF with independent page dimensions and no interactive document objects', async () => {
  const pixels = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJoASmD/2Q==', 'base64');
  const output = documentRasterPdf([
    { width: 3, height: 2, widthPoints: 300, heightPoints: 200, pixels },
    { width: 3, height: 2, widthPoints: 240, heightPoints: 160, pixels },
  ]);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({ data: new Uint8Array(output), isEvalSupported: false }).promise;
  try {
    expect(document.numPages).toBe(2);
    expect(await document.getAttachments()).toBeNull();
    expect(await document.getJSActions()).toBeNull();
    for (const [index, dimensions] of [[300, 200], [240, 160]].entries()) {
      const page = await document.getPage(index + 1);
      expect(page.view).toEqual([0, 0, ...dimensions]);
      expect(await page.getAnnotations()).toEqual([]);
      expect((await page.getTextContent()).items).toEqual([]);
      expect((await page.getOperatorList()).fnArray).toContain(pdfjs.OPS.paintImageXObject);
    }
  } finally { await document.destroy(); }
});

it('returns undefined on non-context render failures while still rethrowing context revocation', async () => {
  const owner = { userId: 'u1', scopeKey: 'personal' };
  const { cacheRoot, snapshot } = stagedPdfSnapshot(owner);
  let destroyed = 0;
  let scriptError: Error = new Error('PPTX has no slides');
  let active = true;
  let onExecute: (() => void) | undefined;
  const mockElectron = {
    app: { getAppPath: () => cacheRoot },
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
      }),
    },
    BrowserWindow: class {
      private closed = false;
      webContents = {
        setWindowOpenHandler: vi.fn(),
        on: vi.fn(),
        executeJavaScript: vi.fn(async () => {
          onExecute?.();
          throw scriptError;
        }),
      };
      loadFile = vi.fn(async () => undefined);
      isDestroyed = () => this.closed;
      destroy = () => { this.closed = true; destroyed += 1; };
    },
  };
  vi.doMock('electron', () => mockElectron);

  const result = await captureDocumentPreviewOnly('deck.pdf', snapshot, {
    cacheRoot,
    owner,
    assert: () => undefined,
  });
  expect(result).toBeUndefined();
  expect(destroyed).toBe(1);

  scriptError = new Error('render aborted');
  onExecute = () => { active = false; };
  await expect(captureDocumentPreviewOnly('deck.pdf', snapshot, {
    cacheRoot,
    owner,
    assert: () => {
      if (!active) throw new Error(RemoteFileReason.Access);
    },
  })).rejects.toThrow(RemoteFileReason.Access);
  expect(destroyed).toBe(2);
});
