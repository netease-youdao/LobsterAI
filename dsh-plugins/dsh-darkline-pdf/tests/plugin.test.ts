import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('@deepseek-ai/dsh-tools', () => ({
  defineTool: <T>(spec: T): T => spec,
}));

// Self-contained tests for the standalone `dsh-darkline-pdf` plugin (zero host imports).
import { AnnotationsStore } from '../plugins/annotations-store.mjs';
import { buildPdfCitationHref, sanitizeNormalizedRects } from '../plugins/citation.mjs';
import {
  DARKLINE_PINNED_VERSION,
  DARKLINE_TARGETS,
  installDarklineBinary,
  resolveDarklineBinary,
  resolveDarklineDownloadUrl,
  resolveDarklineDownloadUrls,
} from '../plugins/darkline-binary.mjs';
import { DarklineCli, extractDarklineErrorMessage } from '../plugins/darkline-cli.mjs';
import {
  apply as applyDarklinePdfPlugin,
  DSH_PDF_PAGE_ROUTE,
  DSH_PDF_RPC_ROUTE,
  DSH_PDF_THUMBNAIL_ROUTE,
} from '../plugins/pdf-service.mjs';
import { RecentsStore } from '../plugins/recents-store.mjs';

const PdfToolName = {
  Inspect: 'pdf_inspect',
  Read: 'pdf_read',
  Search: 'pdf_search',
  Export: 'pdf_export',
  Edit: 'pdf_edit',
  Show: 'pdf_show',
} as const;

const PdfEditAction = {
  ExtractPages: 'extract_pages',
  Underline: 'underline',
  Ink: 'ink',
  Square: 'square',
  Arrow: 'arrow',
  EditText: 'edit_text',
  AddText: 'add_text',
  Sign: 'sign',
  Stamp: 'stamp',
  Redact: 'redact',
} as const;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-darkline-pdf-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('dsh-darkline-pdf standalone plugin modules', () => {
  test('citation helpers clamp rects and build #pdf-ref links', () => {
    const rects = sanitizeNormalizedRects([
      { x: -0.2, y: 0.1, width: 1.5, height: 0.2 },
      { x: 0.2, y: 0.2, width: 0, height: 0.1 },
    ]);
    expect(rects).toEqual([{ x: 0, y: 0.1, width: 1, height: 0.2 }]);
    const href = buildPdfCitationHref({
      page: 7,
      rects,
      label: 'Table 2',
      filePath: '/tmp/paper.pdf',
    });
    expect(href).toContain('#pdf-ref?');
    expect(href).toContain('page=7');
  });

  test('AnnotationsStore persists, deduplicates, and clamps annotations per file', () => {
    const dir = makeTempDir();
    const pdfPath = path.join(dir, 'paper.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.7\n');

    const store = new AnnotationsStore(path.join(dir, 'ann-store'));
    expect(store.load(pdfPath).annotations).toEqual([]);

    const saved = store.save(pdfPath, [
      {
        id: 'h1',
        page: 3,
        color: 'yellow',
        quote: 'Scaled Dot-Product Attention',
        note: 'Core formula',
        rects: [{ x: -0.1, y: 0.5, width: 0.4, height: 0.05 }],
        author: 'user',
        createdAt: 100,
        updatedAt: 100,
      },
      {
        id: '',
        page: 0,
      },
    ]);
    expect(saved.annotations).toHaveLength(1);
    expect(saved.annotations[0].rects[0].x).toBe(0);

    const reloaded = store.load(pdfPath);
    expect(reloaded.annotations).toHaveLength(1);
    expect(reloaded.annotations[0].quote).toBe('Scaled Dot-Product Attention');
  });

  test('DarklineCli constructs verified Darkline v1.7.7 argument lists and normalizes search rects', async () => {
    const dir = makeTempDir();
    const fakeBin = path.join(dir, process.platform === 'win32' ? 'darkline.exe' : 'darkline');
    fs.writeFileSync(fakeBin, '#!/bin/sh\n');
    if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);
    const pdfPath = path.join(dir, 'paper.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.7\n');

    const calls: string[][] = [];
    const cli = new DarklineCli({
      dataDir: path.join(dir, 'data'),
      env: { DARKLINE_BIN: fakeBin },
      runCommand: async (_bin: string, args: string[]) => {
        calls.push(args);
        if (args[0] === 'info') {
          return {
            stdout: JSON.stringify({
              file: pdfPath,
              page_count: 2,
              pages: [
                { page: 1, width: 500, height: 1000, rotation: 0, kind: 'text', has_text: true, chars: 120 },
                { page: 2, width: 500, height: 1000, rotation: 0, kind: 'scanned', has_text: false, chars: 0 },
              ],
            }),
            stderr: '',
          };
        }
        if (args[0] === 'search') {
          return {
            stdout: JSON.stringify({
              file: pdfPath,
              query: 'BLEU',
              hits: [{ page: 1, text: 'BLEU', before: '28.4 ', after: ' score', rects: [[50, 100, 150, 140]] }],
            }),
            stderr: '',
          };
        }
        if (args[0] === 'export') {
          return { stdout: '# Title\n\nBody', stderr: '' };
        }
        return { stdout: '{}', stderr: '' };
      },
    });

    const search = await cli.search({
      filePath: pdfPath,
      query: 'BLEU',
      wholeWord: true,
      ignoreDiacritics: true,
    });
    // Verify Darkline v1.7.7 argument ordering: `<FILE>` before `<QUERY>` and new search flags.
    const searchCall = calls.find(c => c[0] === 'search');
    expect(searchCall).toBeDefined();
    expect(searchCall!.indexOf(pdfPath)).toBeLessThan(searchCall!.indexOf('BLEU'));
    expect(searchCall).toEqual(expect.arrayContaining(['--whole-word', '--ignore-diacritics']));
    expect(search.hits[0].rects).toEqual([{ x: 0.1, y: 0.1, width: 0.2, height: 0.04 }]);

    const exported = await cli.exportDocument({
      filePath: pdfPath,
      format: 'md',
      pages: '1',
      tables: 'lattice',
    });
    const exportCall = calls.find(c => c[0] === 'export');
    expect(exportCall).toEqual(expect.arrayContaining(['--to', 'md', '--tables', 'lattice']));
    expect(exported.content).toContain('# Title');

    expect(extractDarklineErrorMessage(JSON.stringify({ error: { message: 'Encrypted PDF' } }))).toBe('Encrypted PDF');
  });

  test('DarklineCli supports listTextRuns, all interactive edit actions, and 20-step undoEdit restoration', async () => {
    const dir = makeTempDir();
    const fakeBin = path.join(dir, process.platform === 'win32' ? 'darkline.exe' : 'darkline');
    fs.writeFileSync(fakeBin, '#!/bin/sh\n');
    if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);
    const pdfPath = path.join(dir, 'editable.pdf');
    const originalBytes = Buffer.from('%PDF-1.7\n%ORIGINAL\n');
    fs.writeFileSync(pdfPath, originalBytes);

    const calls: string[][] = [];
    const cli = new DarklineCli({
      dataDir: path.join(dir, 'data'),
      env: { DARKLINE_BIN: fakeBin },
      runCommand: async (_bin: string, args: string[]) => {
        calls.push(args);
        if (args[0] === 'info') {
          return {
            stdout: JSON.stringify({
              file: pdfPath,
              page_count: 1,
              pages: [
                { page: 1, width: 600, height: 800, rotation: 0, kind: 'text', has_text: true, chars: 42 },
              ],
            }),
            stderr: '',
          };
        }
        if (args[0] === 'runs') {
          return {
            stdout: JSON.stringify({
              schema: 'reader.runs/1',
              pages: [{
                page: 1,
                runs: [{ index: 1, text: 'Hello World', rect: [60, 80, 180, 100], font: 'Helvetica', size: 12 }],
              }],
            }),
            stderr: '',
          };
        }
        // Simulate mutating the file in place for edit commands.
        if (args.includes('--in-place')) {
          fs.writeFileSync(pdfPath, Buffer.from(`%PDF-1.7\n%MUTATED:${args[0]}\n`));
        }
        return { stdout: JSON.stringify({ ok: true }), stderr: '' };
      },
    });

    // 1. listTextRuns normalizes [x0, y0, x1, y1] against page dimensions 600x800.
    const runsResult = await cli.listTextRuns({ filePath: pdfPath, page: 1 });
    expect(runsResult.page).toBe(1);
    expect(runsResult.runs).toHaveLength(1);
    expect(runsResult.runs[0]).toMatchObject({
      index: 1,
      text: 'Hello World',
      rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.025 },
      font: 'Helvetica',
      size: 12,
    });

    // 2. Test new interactive editing actions & verify CLI flags.
    const underlineRes = await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.Underline,
      page: 1,
      rects: [{ x: 0.1, y: 0.1, width: 0.2, height: 0.025 }],
      colorHex: '#218467',
      inPlace: true,
    });
    expect(underlineRes.undoAvailable).toBe(1);
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['annotate', 'add', '--type', 'underline', '--in-place']));

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.Ink,
      page: 1,
      points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }],
      colorHex: '#dc2626',
      strokeWidth: 2.5,
      inPlace: true,
    });
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['annotate', 'add', '--type', 'ink', '--points']));

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.Square,
      page: 1,
      rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 },
      colorHex: '#2563eb',
      strokeWidth: 2,
      inPlace: true,
    });
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['annotate', 'add', '--type', 'square', '--box']));

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.Arrow,
      page: 1,
      from: { x: 0.1, y: 0.1 },
      to: { x: 0.5, y: 0.5 },
      colorHex: '#2563eb',
      inPlace: true,
    });
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['annotate', 'add', '--type', 'arrow', '--from', '--to']));

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.EditText,
      page: 1,
      runIndex: 1,
      text: 'Updated Title',
      font: 'Helvetica-Bold',
      fontSize: 16,
      colorHex: '#1d4ed8',
      inPlace: true,
    });
    const editTextCall = calls.at(-1)!;
    expect(editTextCall).toEqual(expect.arrayContaining([
      'edit-text', '-r', '1', '--text', 'Updated Title', '--font', 'Helvetica-Bold', '--size', '16', '--color', '#1d4ed8',
    ]));
    // v1.7.7 rejects `--fit` with `-r` because `--fit` requires `--block`.
    expect(editTextCall).not.toContain('--fit');

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.ExtractPages,
      pages: '1',
      outputPath: path.join(dir, 'extracted.pdf'),
    });
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['pages', '--json', '-p', '1']));
    expect(calls.at(-1)).not.toContain('--select');

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.AddText,
      page: 1,
      rect: { x: 0.2, y: 0.2, width: 0.3, height: 0.05 },
      text: 'Added Note',
      fontSize: 14,
      inPlace: true,
    });
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['add-text', '--at', '--text', 'Added Note', '--size', '14']));

    const tinyPngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.Sign,
      page: 1,
      rect: { x: 0.5, y: 0.7, width: 0.2, height: 0.08 },
      imageDataUrl: tinyPngDataUrl,
      inPlace: true,
    });
    const signCall = calls.at(-1)!;
    expect(signCall).toEqual(expect.arrayContaining(['add-image', '--image', '--box']));
    // Verify temp signature PNG was cleaned up after add-image completed.
    const tmpImgPath = signCall[signCall.indexOf('--image') + 1];
    expect(fs.existsSync(tmpImgPath)).toBe(false);

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.Stamp,
      page: 1,
      point: { x: 0.4, y: 0.4 },
      stampKind: 'approved',
      inPlace: true,
    });
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['stamp', '--annotation', '--standard', 'approved']));

    await cli.edit({
      filePath: pdfPath,
      action: PdfEditAction.Redact,
      page: 1,
      rect: { x: 0.1, y: 0.5, width: 0.4, height: 0.05 },
      inPlace: true,
    });
    expect(calls.at(-1)).toEqual(expect.arrayContaining(['redact', '--area', '--fill', 'black', '--allow-incomplete']));

    // 3. Undo stack restores back all the way to original bytes.
    let undoRes = await cli.undoEdit(pdfPath);
    expect(undoRes.remainingUndos).toBe(8);
    while (undoRes.remainingUndos > 0) {
      undoRes = await cli.undoEdit(pdfPath);
    }
    expect(fs.readFileSync(pdfPath)).toEqual(originalBytes);
    await expect(cli.undoEdit(pdfPath)).rejects.toThrow(/No earlier edit snapshot/);
  });

  test('apply(ctx) registers 6 pdf_* tools, HTTP RPC route, skill provider, and real-time pollEvents wakeup', async () => {
    const dir = makeTempDir();
    const pdfPath = path.join(dir, 'paper.pdf');
    fs.writeFileSync(pdfPath, '%PDF-1.7\n');

    const registeredTools = new Map<string, { name: string; execute: (args: Record<string, unknown>, exec?: unknown) => Promise<unknown> }>();
    const registeredRoutes = new Map<string, { path: string; fetch: (req: Request) => Promise<Response> }>();
    let registeredSkillProvider: (() => { name: string; list: () => Promise<{ candidates: Array<{ name: string }> }> }) | null = null;
    const cleanups: Array<() => void> = [];

    const mockCtx = {
      tools: {
        register: (tool: { name: string; execute: (args: Record<string, unknown>, exec?: unknown) => Promise<unknown> }) => {
          registeredTools.set(tool.name, tool);
          return () => registeredTools.delete(tool.name);
        },
      },
      connection: {
        fetch: {
          register: (route: { path: string; fetch: (req: Request) => Promise<Response> }) => {
            registeredRoutes.set(route.path, route);
            return () => { registeredRoutes.delete(route.path); };
          },
        },
      },
      get: (key: string) => {
        if (key === 'skills') {
          return {
            registerProvider: (factory: () => { name: string; list: () => Promise<{ candidates: Array<{ name: string }> }> }) => {
              registeredSkillProvider = factory;
              return () => { registeredSkillProvider = null; };
            },
          };
        }
        return undefined;
      },
      emit: vi.fn(),
      effect: (fn: () => () => void) => {
        cleanups.push(fn());
      },
    };

    applyDarklinePdfPlugin(mockCtx, { dataDir: path.join(dir, 'plugin-data') });

    expect([...registeredTools.keys()]).toEqual([
      PdfToolName.Inspect,
      PdfToolName.Read,
      PdfToolName.Search,
      PdfToolName.Export,
      PdfToolName.Edit,
      PdfToolName.Show,
    ]);
    expect(registeredRoutes.has(DSH_PDF_RPC_ROUTE)).toBe(true);
    expect(registeredRoutes.has(DSH_PDF_THUMBNAIL_ROUTE)).toBe(true);
    expect(registeredRoutes.has(DSH_PDF_PAGE_ROUTE)).toBe(true);
    expect(registeredSkillProvider).not.toBeNull();
    const skillList = await registeredSkillProvider!().list();
    expect(skillList.candidates.map(c => c.name)).toContain('pdf-paper-reading');

    const postRpc = async (action: string, payload?: unknown) => {
      const req = new Request(`http://127.0.0.1${DSH_PDF_RPC_ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, payload }),
      });
      const res = await registeredRoutes.get(DSH_PDF_RPC_ROUTE)!.fetch(req);
      return { status: res.status, body: await res.json() as { ok: boolean; result?: unknown; error?: string } };
    };

    const health = await postRpc('health');
    expect(health.status).toBe(200);
    expect((health.body.result as { plugin: string }).plugin).toBe('dsh-darkline-pdf');

    // Start a long-poll BEFORE calling pdf_show to verify immediate wakeup!
    const pollPromise = postRpc('pollEvents', { afterSeq: 0, timeoutMs: 5_000 });
    const showTool = registeredTools.get(PdfToolName.Show)!;
    const showResult = await showTool.execute({
      path: pdfPath,
      page: 6,
      rects: [{ x: 0.1, y: 0.2, width: 0.5, height: 0.04 }],
      label: 'Table 3',
      quote: '28.4 BLEU',
      saveHighlight: true,
      color: 'green',
      note: 'WMT14 EN-DE result',
    }, { cwd: dir }) as { ok: boolean; citationMarkdown: string };

    expect(showResult.ok).toBe(true);
    expect(showResult.citationMarkdown).toContain('[Table 3](#pdf-ref?');

    const polled = await pollPromise;
    expect(polled.status).toBe(200);
    const events = (polled.body.result as { events: Array<{ type: string; payload: { page: number } }> }).events;
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe('navigate');
    expect(events[0].payload.page).toBe(6);

    // Annotations saved by pdf_show are visible via listAnnotations RPC.
    const listed = await postRpc('listAnnotations', { filePath: pdfPath });
    expect(listed.status).toBe(200);
    expect((listed.body.result as { annotations: Array<{ author: string }> }).annotations[0].author).toBe('agent');

    // listRecents starts empty and returns clean array.
    const recents = await postRpc('listRecents');
    expect(recents.status).toBe(200);
    expect(Array.isArray((recents.body.result as { items: unknown[] }).items)).toBe(true);

    // undoEdit RPC returns a clear error when no earlier snapshot exists.
    const undoNone = await postRpc('undoEdit', { filePath: pdfPath });
    expect(undoNone.status).toBe(500);
    expect(undoNone.body.ok).toBe(false);
    expect(undoNone.body.error).toMatch(/No earlier edit snapshot/);

    for (const dispose of cleanups) dispose();
    expect(registeredTools.size).toBe(0);
    expect(registeredRoutes.size).toBe(0);
  });

  test('RecentsStore tracks, deduplicates, and removes recent PDFs', () => {
    const dir = makeTempDir();
    const pdfA = path.join(dir, 'a.pdf');
    const pdfB = path.join(dir, 'b.pdf');
    fs.writeFileSync(pdfA, '%PDF-1.7\n');
    fs.writeFileSync(pdfB, '%PDF-1.7\n');

    const store = new RecentsStore(path.join(dir, 'data'));
    store.touch(pdfA, { pageCount: 15 });
    store.touch(pdfB, { pageCount: 4 });
    const list = store.list();
    expect(list.map(i => i.fileName)).toEqual(['b.pdf', 'a.pdf']);
    expect(list[1].pageCount).toBe(15);

    const afterRemove = store.remove(pdfB);
    expect(afterRemove.map(i => i.fileName)).toEqual(['a.pdf']);
  });

  test('resolves Darkline binary and download URLs via generic DARKLINE_* env vars and legacy LOBSTERAI_* aliases', () => {
    const dir = makeTempDir();
    const binName = process.platform === 'win32' ? 'darkline.exe' : 'darkline';
    const fakeBin = path.join(dir, binName);
    fs.writeFileSync(fakeBin, '#!/bin/sh\n');
    if (process.platform !== 'win32') fs.chmodSync(fakeBin, 0o755);

    const viaGeneric = resolveDarklineBinary({
      env: { DARKLINE_SEARCH_DIRS: dir },
      dataDir: makeTempDir(),
    });
    expect(viaGeneric?.binaryPath).toBe(fakeBin);

    const viaLegacy = resolveDarklineBinary({
      env: { LOBSTERAI_DARKLINE_SEARCH_DIRS: dir },
      dataDir: makeTempDir(),
    });
    expect(viaLegacy?.binaryPath).toBe(fakeBin);

    const missing = resolveDarklineBinary({
      env: { PATH: '' },
      pluginRoot: makeTempDir(),
      dataDir: makeTempDir(),
    });
    expect(missing).toBeNull();

    const spec = DARKLINE_TARGETS['mac-arm64'];
    expect(resolveDarklineDownloadUrl(spec, { DARKLINE_CLI_URL: 'https://mirror.example/custom.tgz' }))
      .toBe('https://mirror.example/custom.tgz');
    expect(resolveDarklineDownloadUrl(spec, { DARKLINE_BASE_URL: 'https://mirror.example/darkline/' }))
      .toBe(`https://mirror.example/darkline/darkline-${DARKLINE_PINNED_VERSION}-darwin-arm64.tar.gz`);
    expect(resolveDarklineDownloadUrl(spec, { LOBSTERAI_DARKLINE_BASE_URL: 'https://legacy.example/darkline' }))
      .toBe(`https://legacy.example/darkline/darkline-${DARKLINE_PINNED_VERSION}-darwin-arm64.tar.gz`);

    // Per-target mirror map (e.g. NOS URLs with random prefixes) comes before baseUrl and GitHub fallback.
    const urls = resolveDarklineDownloadUrls(DARKLINE_TARGETS['win-x64'], {
      binaryUrls: { 'windows-x64': 'https://ydschool-video.nosdn.127.net/12345darkline-win-x64.exe' },
      env: {
        DARKLINE_MIRROR_URLS_JSON: JSON.stringify({
          'win32-x64': 'https://backup.nosdn.127.net/999darkline-win-x64.exe',
        }),
        DARKLINE_BASE_URL: 'https://cdn.example.com/darkline/',
      },
    });
    expect(urls).toEqual([
      'https://ydschool-video.nosdn.127.net/12345darkline-win-x64.exe',
      'https://backup.nosdn.127.net/999darkline-win-x64.exe',
      `https://cdn.example.com/darkline/darkline-${DARKLINE_PINNED_VERSION}-windows-x64.exe`,
      `https://github.com/anomalyco/darkline/releases/download/v${DARKLINE_PINNED_VERSION}/darkline-${DARKLINE_PINNED_VERSION}-windows-x64.exe`,
    ]);
  });

  test('installDarklineBinary falls back across mirrors on network or SHA-256 mismatch and verifies checksum', async () => {
    const dataDir = makeTempDir();
    const validBytes = Buffer.from('MZ-fake-darkline-binary-payload');
    const validSha = createHash('sha256').update(validBytes).digest('hex');

    const attempted: string[] = [];
    const result = await installDarklineBinary({
      platform: 'win32',
      arch: 'x64',
      dataDir,
      expectedSha256: validSha,
      binaryUrls: { 'win-x64': 'https://nos-primary.example/111darkline.exe' },
      env: {
        DARKLINE_MIRROR_URLS_JSON: JSON.stringify({ 'win-x64': 'https://nos-corrupt.example/222darkline.exe' }),
      },
      downloadFile: async (url: string, destPath: string) => {
        attempted.push(url);
        if (url.includes('nos-primary')) {
          throw new Error('HTTP 503');
        }
        if (url.includes('nos-corrupt')) {
          fs.writeFileSync(destPath, Buffer.from('corrupted-bytes'));
          return;
        }
        fs.writeFileSync(destPath, validBytes);
      },
    });

    expect(attempted).toHaveLength(3);
    expect(attempted[0]).toBe('https://nos-primary.example/111darkline.exe');
    expect(attempted[1]).toBe('https://nos-corrupt.example/222darkline.exe');
    expect(attempted[2]).toContain('github.com/anomalyco/darkline/releases/download/');
    expect(result.downloadedFrom).toBe(attempted[2]);
    expect(fs.readFileSync(result.binaryPath)).toEqual(validBytes);
    // Ensure temporary `.part` files were cleaned up after failures.
    const installDir = path.dirname(result.binaryPath);
    expect(fs.readdirSync(installDir).filter((f) => f.endsWith('.part'))).toEqual([]);
  });
});
