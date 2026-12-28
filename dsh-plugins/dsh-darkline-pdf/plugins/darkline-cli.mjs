import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { formatDarklineQuads, normalizeDarklineBox } from './citation.mjs';
import {
  installDarklineBinary,
  resolveDarklineBinary,
  resolveHostDarklineTarget,
} from './darkline-binary.mjs';

const HIGHLIGHT_HEX = {
  yellow: '#facc15',
  green: '#4ade80',
  blue: '#60a5fa',
  red: '#f87171',
  purple: '#c084fc',
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_UNDO_SNAPSHOTS = 20;

function resolveColorHex(color, colorHex, fallback = '#facc15') {
  if (typeof colorHex === 'string' && HEX_COLOR_RE.test(colorHex.trim())) {
    return colorHex.trim();
  }
  if (typeof color === 'string' && HIGHLIGHT_HEX[color]) {
    return HIGHLIGHT_HEX[color];
  }
  return fallback;
}

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

const LIMITS = {
  maxTextChars: 60_000,
  maxSearchHits: 200,
  defaultTimeoutMs: 30_000,
  ocrTimeoutMs: 120_000,
  exportTimeoutMs: 90_000,
  maxStdoutBytes: 16 * 1024 * 1024,
};

const PAGE_SPEC_RE = /^[0-9,\-\s]+$|^(?:all|odd|even|last)$/i;
const TARGET_SIZE_RE = /^\d+(?:\.\d+)?\s*(?:[KMG]B?|[kmg]b?)?$/;
const LANG_RE = /^[a-zA-Z0-9,\-_]+$/;

export function extractDarklineErrorMessage(stdout, stderr) {
  for (const raw of [stdout, stderr]) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed?.error?.message) {
        return parsed.error.hint
          ? `${parsed.error.message} (${parsed.error.hint})`
          : parsed.error.message;
      }
    } catch {
      // Plain text fallback
    }
  }
  const errLine = String(stderr || '').trim().split(/\r?\n/).find(line => line.trim().length > 0);
  return errLine ?? null;
}

function defaultRunCommand(binaryPath, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      binaryPath,
      args,
      {
        encoding: 'utf8',
        maxBuffer: LIMITS.maxStdoutBytes,
        timeout: options.timeoutMs ?? LIMITS.defaultTimeoutMs,
        windowsHide: true,
        signal: options.signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(extractDarklineErrorMessage(stdout, stderr) || error.message));
          return;
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
    child.stdin?.end();
  });
}

function validatePageSpec(pages) {
  const trimmed = String(pages || '').trim();
  if (!trimmed) return 'all';
  if (trimmed.length > 128 || !PAGE_SPEC_RE.test(trimmed)) {
    throw new Error(`Invalid PDF page range specification: "${pages}"`);
  }
  return trimmed;
}

function validateLang(lang) {
  const trimmed = String(lang || '').trim();
  if (!trimmed || trimmed.length > 64 || !LANG_RE.test(trimmed)) {
    throw new Error(`Invalid OCR language hint: "${lang}"`);
  }
  return trimmed;
}

function parseJsonLines(stdout) {
  const records = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parsed = JSON.parse(line);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) records.push(parsed);
  }
  return records;
}

function normalizeOutlineEntries(raw, level = 0) {
  if (!Array.isArray(raw)) return [];
  const entries = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    if (!title) continue;
    const page = typeof item.page === 'number' && Number.isInteger(item.page) && item.page >= 1 ? item.page : null;
    const nextLevel = typeof item.level === 'number' && Number.isInteger(item.level) && item.level >= 0 ? item.level : level;
    entries.push({ title, page, level: nextLevel, children: normalizeOutlineEntries(item.children, nextLevel + 1) });
  }
  return entries;
}

function fileFingerprint(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return '';
  }
}

function ensureBackupBeforeOverwrite(filePath) {
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath) || '.pdf';
  const stem = path.basename(filePath, ext);
  const backupPath = path.join(dir, `.${stem}.before-edit${ext}`);
  if (!fs.existsSync(backupPath)) fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

function buildSiblingOutputPath(filePath, suffix, extOverride) {
  const dir = path.dirname(filePath);
  const currentExt = path.extname(filePath) || '.pdf';
  const ext = extOverride ?? currentExt;
  const stem = path.basename(filePath, currentExt);
  let candidate = path.join(dir, `${stem}.${suffix}${ext}`);
  let counter = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}.${suffix}-${counter}${ext}`);
    counter += 1;
  }
  return candidate;
}

export class DarklineCli {
  constructor(options = {}) {
    this.options = options;
    this.runCommand = options.runCommand ?? defaultRunCommand;
    this.pageDimsCache = new Map();
    this.cachedVersion = null;
    this.installInFlight = null;
  }

  resolveBinaryOrThrow() {
    const resolved = resolveDarklineBinary(this.options);
    if (!resolved) {
      throw new Error('Darkline PDF engine is not installed. Call installEngine or run npm run setup:darkline.');
    }
    return resolved.binaryPath;
  }

  async getStatus() {
    const platformSupported = resolveHostDarklineTarget(this.options.platform, this.options.arch) !== null;
    const resolved = resolveDarklineBinary(this.options);
    if (!resolved) {
      return { available: false, platformSupported, source: 'missing' };
    }
    if (this.cachedVersion?.binaryPath === resolved.binaryPath) {
      return {
        available: true,
        version: this.cachedVersion.version,
        binaryPath: resolved.binaryPath,
        platformSupported,
        source: resolved.source,
      };
    }
    try {
      const { stdout } = await this.runCommand(resolved.binaryPath, ['--version'], { timeoutMs: 5_000 });
      const version = stdout.trim().replace(/^darkline\s+/i, '') || 'unknown';
      this.cachedVersion = { binaryPath: resolved.binaryPath, version };
      return { available: true, version, binaryPath: resolved.binaryPath, platformSupported, source: resolved.source };
    } catch (error) {
      return {
        available: false,
        binaryPath: resolved.binaryPath,
        platformSupported,
        source: resolved.source,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async installEngine(override = {}) {
    if (this.installInFlight) return this.installInFlight;
    const installOptions = override && typeof override === 'object'
      ? { ...this.options, ...override }
      : this.options;
    this.installInFlight = (async () => {
      await installDarklineBinary(installOptions);
      this.cachedVersion = null;
      return this.getStatus();
    })().finally(() => {
      this.installInFlight = null;
    });
    return this.installInFlight;
  }

  async getPageDims(filePath, signal) {
    const fp = fileFingerprint(filePath);
    const cached = this.pageDimsCache.get(filePath);
    if (cached && fp && cached.fingerprint === fp) return cached.dims;
    const info = await this.inspect(filePath, signal);
    const dims = new Map();
    for (const page of info.pages) dims.set(page.page, { width: page.width, height: page.height });
    if (fp) this.pageDimsCache.set(filePath, { fingerprint: fp, dims });
    return dims;
  }

  async inspect(filePath, signal) {
    const binary = this.resolveBinaryOrThrow();
    const { stdout } = await this.runCommand(binary, ['info', '--json', '--', filePath], {
      timeoutMs: LIMITS.defaultTimeoutMs,
      signal,
    });
    const raw = JSON.parse(stdout.trim());
    const structure = raw.structure && typeof raw.structure === 'object' ? raw.structure : {};
    const rawPages = Array.isArray(raw.pages) ? raw.pages : [];
    const pages = [];
    const scannedPages = [];

    for (const p of rawPages) {
      if (!p || typeof p !== 'object') continue;
      const page = Number(p.page);
      if (!Number.isInteger(page) || page < 1) continue;
      const hasText = Boolean(p.has_text);
      const imageCoverage = Number(p.image_coverage) || 0;
      const kind = typeof p.kind === 'string' ? p.kind : 'unknown';
      pages.push({
        page,
        width: Number(p.width) || 612,
        height: Number(p.height) || 792,
        rotation: Number(p.rotation) || 0,
        annotations: Number(p.annotations) || 0,
        kind,
        hasText,
        chars: Number(p.chars) || 0,
        images: Number(p.images) || 0,
        imageCoverage,
      });
      if (!hasText && (kind === 'image' || kind === 'scanned' || imageCoverage >= 0.25)) {
        scannedPages.push(page);
      }
    }

    const fp = fileFingerprint(filePath);
    if (fp && pages.length > 0) {
      const dims = new Map();
      for (const page of pages) dims.set(page.page, { width: page.width, height: page.height });
      this.pageDimsCache.set(filePath, { fingerprint: fp, dims });
    }

    return {
      file: filePath,
      pageCount: Number(raw.page_count) || pages.length,
      title: typeof raw.title === 'string' ? raw.title : null,
      author: typeof raw.author === 'string' ? raw.author : null,
      subject: typeof raw.subject === 'string' ? raw.subject : null,
      keywords: typeof raw.keywords === 'string' ? raw.keywords : null,
      pdfVersion: typeof raw.pdf_version === 'string' ? raw.pdf_version : null,
      encrypted: Boolean(raw.encrypted),
      repaired: Boolean(raw.repaired),
      fileSize: Number(structure.file_size) || 0,
      scannedPages,
      pages,
    };
  }

  async outline(filePath, generateIfEmpty = true, signal) {
    const binary = this.resolveBinaryOrThrow();
    const { stdout } = await this.runCommand(binary, ['outline', '--json', '--', filePath], {
      timeoutMs: LIMITS.defaultTimeoutMs,
      signal,
    });
    const raw = JSON.parse(stdout.trim());
    const embedded = normalizeOutlineEntries(raw.entries);
    if (embedded.length > 0 || !generateIfEmpty) {
      return { file: filePath, source: 'embedded', entries: embedded };
    }
    try {
      const gen = await this.runCommand(binary, ['outline', 'generate', '--json', '--', filePath], {
        timeoutMs: LIMITS.defaultTimeoutMs,
        signal,
      });
      const genRaw = JSON.parse(gen.stdout.trim());
      return { file: filePath, source: 'generated', entries: normalizeOutlineEntries(genRaw.entries) };
    } catch {
      return { file: filePath, source: 'embedded', entries: [] };
    }
  }

  async readText(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const args = ['text', '--json'];
    if (request.pages) args.push('-p', validatePageSpec(request.pages));
    if (request.ocr && request.ocr !== 'off') args.push('--ocr', request.ocr, '--no-cache');
    if (request.lang) args.push('--lang', validateLang(request.lang));
    if (request.layout) args.push('--layout');
    args.push('--', request.filePath);

    const timeoutMs = request.ocr && request.ocr !== 'off' ? LIMITS.ocrTimeoutMs : LIMITS.defaultTimeoutMs;
    const { stdout } = await this.runCommand(binary, args, { timeoutMs, signal });
    const records = parseJsonLines(stdout);
    const pages = [];
    let totalChars = 0;
    let truncated = false;

    for (const record of records) {
      const page = Number(record.page);
      if (!Number.isInteger(page) || page < 1) continue;
      let text = typeof record.text === 'string' ? record.text : '';
      if (totalChars + text.length > LIMITS.maxTextChars) {
        text = text.slice(0, Math.max(0, LIMITS.maxTextChars - totalChars));
        truncated = true;
      }
      totalChars += text.length;
      pages.push({
        page,
        width: Number(record.width) || 612,
        height: Number(record.height) || 792,
        source: typeof record.source === 'string' ? record.source : 'pdf',
        text,
      });
      if (truncated) break;
    }
    return { file: request.filePath, pages, truncated };
  }

  async search(request, signal) {
    const query = String(request.query || '').trim();
    if (!query) return { file: request.filePath, query: '', hitCount: 0, hits: [] };

    const binary = this.resolveBinaryOrThrow();
    const maxHits = Math.max(1, Math.min(LIMITS.maxSearchHits, Number(request.maxHits) || 50));
    const args = ['search', '--json', '--max-hits', String(maxHits)];
    if (request.pages) args.push('-p', validatePageSpec(request.pages));
    if (request.regex) args.push('--regex');
    if (request.caseSensitive) args.push('--case-sensitive');
    if (request.wholeWord) args.push('--whole-word');
    if (request.ignoreDiacritics) args.push('--ignore-diacritics');
    if (request.ocr && request.ocr !== 'off') args.push('--ocr', request.ocr, '--no-cache');
    if (request.lang) args.push('--lang', validateLang(request.lang));
    args.push('--', request.filePath, query);

    const [cmdResult, dims] = await Promise.all([
      this.runCommand(binary, args, {
        timeoutMs: request.ocr && request.ocr !== 'off' ? LIMITS.ocrTimeoutMs : LIMITS.defaultTimeoutMs,
        signal,
      }),
      this.getPageDims(request.filePath, signal).catch(() => new Map()),
    ]);

    const raw = JSON.parse(cmdResult.stdout.trim());
    const hits = [];
    for (const h of Array.isArray(raw.hits) ? raw.hits : []) {
      if (!h || typeof h !== 'object') continue;
      const page = Number(h.page);
      if (!Number.isInteger(page) || page < 1) continue;
      const pageDim = dims.get(page) ?? { width: 612, height: 792 };
      const rects = [];
      for (const box of Array.isArray(h.rects) ? h.rects : []) {
        const normalized = normalizeDarklineBox(box, pageDim.width, pageDim.height);
        if (normalized) rects.push(normalized);
      }
      hits.push({
        page,
        text: typeof h.text === 'string' ? h.text : query,
        before: typeof h.before === 'string' ? h.before : '',
        after: typeof h.after === 'string' ? h.after : '',
        rects,
      });
    }

    return {
      file: request.filePath,
      query,
      hitCount: Number(raw.hit_count) || hits.length,
      hits,
    };
  }

  async ocr(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const args = ['ocr', '--json', '--no-cache', '-p', validatePageSpec(request.pages)];
    if (request.lang) args.push('--lang', validateLang(request.lang));
    if (request.force) args.push('--force');
    if (request.fast) args.push('--fast');
    args.push('--', request.filePath);

    const { stdout } = await this.runCommand(binary, args, { timeoutMs: LIMITS.ocrTimeoutMs, signal });
    const pages = parseJsonLines(stdout)
      .filter(r => Number.isInteger(Number(r.page)) && Number(r.page) >= 1)
      .map(r => ({
        page: Number(r.page),
        width: Number(r.width) || 612,
        height: Number(r.height) || 792,
        engine: typeof r.engine === 'string' ? r.engine : 'unknown',
        text: typeof r.text === 'string' ? r.text : '',
        wordCount: Number(r.word_count) || 0,
      }));
    return { file: request.filePath, pages };
  }

  async exportDocument(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const format = String(request.format || 'md').trim().toLowerCase();
    const binaryFormat = format === 'docx' || format === 'xlsx';
    const outputPath = request.outputPath?.trim()
      || (binaryFormat ? buildSiblingOutputPath(request.filePath, 'exported', `.${format}`) : undefined);

    const args = ['export', '--to', format];
    if (request.pages) args.push('-p', validatePageSpec(request.pages));
    if (typeof request.tables === 'string') {
      const tableMode = request.tables.trim().toLowerCase();
      if (['auto', 'lattice', 'stream', 'none'].includes(tableMode)) {
        args.push('--tables', tableMode);
      }
    }
    if (request.ocr && request.ocr !== 'off') args.push('--ocr', request.ocr, '--no-cache');
    if (request.lang) args.push('--lang', validateLang(request.lang));
    if (outputPath) {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      args.push('-o', outputPath);
    }
    args.push('--', request.filePath);

    const { stdout } = await this.runCommand(binary, args, { timeoutMs: LIMITS.exportTimeoutMs, signal });
    if (outputPath) return { file: request.filePath, format, outputPath };
    const truncated = stdout.length > LIMITS.maxTextChars;
    return {
      file: request.filePath,
      format,
      content: truncated ? stdout.slice(0, LIMITS.maxTextChars) : stdout,
      truncated,
    };
  }

  async renderRegion(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const dpi = Math.max(72, Math.min(300, Math.round(Number(request.dpi) || 180)));
    const outputPath = request.outputPath?.trim() || buildSiblingOutputPath(request.filePath, `page-${page}`, '.png');
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });

    const args = ['render', '-p', String(page), '--dpi', String(dpi), '-o', outputPath];
    if (request.rect && request.rect.width > 0 && request.rect.height > 0) {
      const dims = await this.getPageDims(request.filePath, signal);
      const pageDim = dims.get(page) ?? { width: 612, height: 792 };
      args.push(
        '--region',
        `${(request.rect.x * pageDim.width).toFixed(2)},${(request.rect.y * pageDim.height).toFixed(2)},${(request.rect.width * pageDim.width).toFixed(2)},${(request.rect.height * pageDim.height).toFixed(2)}`,
      );
    }
    args.push('--', request.filePath);
    await this.runCommand(binary, args, { timeoutMs: LIMITS.defaultTimeoutMs, signal });
    return { file: request.filePath, page, outputPath };
  }

  resolveUndoDir(filePath) {
    const base = this.options.dataDir || path.dirname(filePath);
    const hash = crypto.createHash('sha256').update(path.resolve(filePath)).digest('hex').slice(0, 24);
    return path.join(base, 'undo', hash);
  }

  listUndoFiles(filePath) {
    const dir = this.resolveUndoDir(filePath);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter(name => name.endsWith('.pdf'))
      .sort()
      .map(name => path.join(dir, name));
  }

  pushUndoSnapshot(filePath) {
    try {
      const dir = this.resolveUndoDir(filePath);
      fs.mkdirSync(dir, { recursive: true });
      this.undoSeq = (this.undoSeq ?? 0) + 1;
      const snapName = `${String(Date.now()).padStart(15, '0')}-${String(this.undoSeq).padStart(6, '0')}.pdf`;
      const snapPath = path.join(dir, snapName);
      fs.copyFileSync(filePath, snapPath);
      const files = this.listUndoFiles(filePath);
      while (files.length > MAX_UNDO_SNAPSHOTS) {
        const oldest = files.shift();
        if (oldest) fs.rmSync(oldest, { force: true });
      }
      return { count: files.length, snapPath };
    } catch {
      return { count: 0, snapPath: null };
    }
  }

  async undoEdit(filePath) {
    const files = this.listUndoFiles(filePath);
    if (files.length === 0) {
      throw new Error('No earlier edit snapshot available to undo.');
    }
    const latest = files.pop();
    fs.copyFileSync(latest, filePath);
    fs.rmSync(latest, { force: true });
    this.pageDimsCache.delete(filePath);
    return {
      filePath,
      remainingUndos: files.length,
    };
  }

  async listTextRuns(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const dims = await this.getPageDims(request.filePath, signal);
    const pageDim = dims.get(page) ?? { width: 612, height: 792 };
    const { stdout } = await this.runCommand(
      binary,
      ['runs', '--json', '-p', String(page), '--', request.filePath],
      { timeoutMs: LIMITS.defaultTimeoutMs, signal },
    );
    const parsed = JSON.parse(stdout || '{}');
    const pageEntry = Array.isArray(parsed.pages)
      ? parsed.pages.find(p => Number(p.page) === page) ?? parsed.pages[0]
      : null;
    const rawRuns = Array.isArray(pageEntry?.runs) ? pageEntry.runs : [];
    const runs = [];
    for (const item of rawRuns) {
      const index = Number(item?.index);
      const text = typeof item?.text === 'string' ? item.text : '';
      const normRect = Array.isArray(item?.rect)
        ? normalizeDarklineBox(item.rect, pageDim.width, pageDim.height)
        : null;
      if (!Number.isInteger(index) || index < 1 || !normRect || !text.trim()) continue;
      runs.push({
        index,
        text,
        rect: normRect,
        ...(typeof item.font === 'string' ? { font: item.font } : {}),
        ...(typeof item.size === 'number' ? { size: item.size } : {}),
      });
    }
    return { file: request.filePath, page, runs };
  }

  async edit(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const action = String(request.action || '');
    const inPlace = Boolean(request.inPlace) && !request.outputPath?.trim();
    const backupPath = inPlace ? ensureBackupBeforeOverwrite(request.filePath) : undefined;
    const undoSnap = inPlace ? this.pushUndoSnapshot(request.filePath) : null;
    const undoAvailable = undoSnap ? undoSnap.count : undefined;
    const outputPath = inPlace
      ? request.filePath
      : (request.outputPath?.trim() || buildSiblingOutputPath(request.filePath, action.replace(/_/g, '-'), '.pdf'));

    if (!inPlace) fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const writeFlags = inPlace ? ['--in-place'] : ['-o', outputPath];
    let args;
    let summary;
    const tempFilesToClean = [];
    let editSucceeded = false;

    try {
      switch (action) {
        case 'rotate': {
          const degrees = Number(request.degrees ?? 90);
          if (!Number.isInteger(degrees) || degrees % 90 !== 0) {
            throw new Error('Rotate degrees must be a multiple of 90.');
          }
          args = ['rotate', '--json', '-d', String(degrees)];
          if (request.pages) args.push('-p', validatePageSpec(request.pages));
          args.push(...writeFlags, '--', request.filePath);
          summary = `Rotated pages (${request.pages || 'all'}) by ${degrees}°`;
          break;
        }
        case 'delete_pages': {
          if (!request.pages?.trim()) throw new Error('pages is required to delete PDF pages.');
          const validated = validatePageSpec(request.pages);
          args = ['pages', '--json', '--delete', validated, ...writeFlags, '--', request.filePath];
          summary = `Deleted pages ${validated}`;
          break;
        }
        case 'extract_pages': {
          if (!request.pages?.trim()) throw new Error('pages is required to extract PDF pages.');
          const validated = validatePageSpec(request.pages);
          args = ['pages', '--json', '-p', validated, ...writeFlags, '--', request.filePath];
          summary = `Extracted pages ${validated}`;
          break;
        }
        case 'compress': {
          args = ['compress', '--json'];
          if (request.targetSize?.trim()) {
            const target = request.targetSize.trim();
            if (!TARGET_SIZE_RE.test(target)) {
              throw new Error(`Invalid targetSize "${target}". Expected values like "2M" or "500K".`);
            }
            args.push('--target', target);
            summary = `Compressed PDF targeting <= ${target}`;
          } else {
            args.push('--images');
            summary = 'Compressed PDF streams and images';
          }
          args.push(...writeFlags, '--', request.filePath);
          break;
        }
        case 'highlight':
        case 'underline':
        case 'strike':
        case 'squiggly': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          if (!Array.isArray(request.rects) || request.rects.length === 0) {
            throw new Error(`rects is required to add a PDF ${action}.`);
          }
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const quads = formatDarklineQuads(request.rects, pageDim.width, pageDim.height);
          if (!quads) throw new Error('Markup rectangles were empty or out of bounds.');
          args = [
            'annotate', 'add', '--json',
            '-p', String(page),
            '--type', action,
            '--quads', quads,
            '--color', resolveColorHex(request.color, request.colorHex, '#facc15'),
          ];
          if (request.noteText?.trim()) args.push('--text', request.noteText.trim());
          if (request.author?.trim()) args.push('--author', request.author.trim());
          args.push(...writeFlags, '--', request.filePath);
          summary = `Added ${action} on page ${page}`;
          break;
        }
        case 'add_note': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const noteText = (request.noteText ?? request.text ?? '').trim();
          if (!noteText) throw new Error('noteText is required to add a PDF sticky note.');
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const anchor = request.point ?? request.rects?.[0] ?? { x: 0.88, y: 0.12 };
          args = [
            'annotate', 'add', '--json',
            '-p', String(page),
            '--type', 'note',
            '--at', `${(clamp01(anchor.x) * pageDim.width).toFixed(2)},${(clamp01(anchor.y) * pageDim.height).toFixed(2)}`,
            '--text', noteText,
            '--color', resolveColorHex(request.color, request.colorHex, '#facc15'),
          ];
          if (request.author?.trim()) args.push('--author', request.author.trim());
          args.push(...writeFlags, '--', request.filePath);
          summary = `Added sticky note on page ${page}`;
          break;
        }
        case 'ink': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const pts = Array.isArray(request.points) ? request.points : [];
          if (pts.length < 2) throw new Error('At least two points are required for ink drawing.');
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const serialized = pts
            .slice(0, 600)
            .map(pt => `${(clamp01(pt.x) * pageDim.width).toFixed(2)},${(clamp01(pt.y) * pageDim.height).toFixed(2)}`)
            .join(';');
          const strokeWidth = Math.max(0.5, Math.min(24, Number(request.strokeWidth) || 2.2));
          args = [
            'annotate', 'add', '--json',
            '-p', String(page),
            '--type', 'ink',
            '--points', serialized,
            '--color', resolveColorHex(request.color, request.colorHex, '#e11d48'),
            '--width', String(strokeWidth),
          ];
          args.push(...writeFlags, '--', request.filePath);
          summary = `Added ink drawing on page ${page}`;
          break;
        }
        case 'square':
        case 'circle': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const box = request.rect ?? request.rects?.[0];
          if (!box || box.width <= 0 || box.height <= 0) {
            throw new Error(`A valid rect is required for ${action}.`);
          }
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const strokeWidth = Math.max(0.5, Math.min(24, Number(request.strokeWidth) || 2));
          args = [
            'annotate', 'add', '--json',
            '-p', String(page),
            '--type', action,
            '--box', `${(clamp01(box.x) * pageDim.width).toFixed(2)},${(clamp01(box.y) * pageDim.height).toFixed(2)},${(clamp01(box.width) * pageDim.width).toFixed(2)},${(clamp01(box.height) * pageDim.height).toFixed(2)}`,
            '--color', resolveColorHex(request.color, request.colorHex, '#0a7659'),
            '--width', String(strokeWidth),
          ];
          args.push(...writeFlags, '--', request.filePath);
          summary = `Added ${action} shape on page ${page}`;
          break;
        }
        case 'line':
        case 'arrow': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          if (!request.from || !request.to) {
            throw new Error(`from and to points are required for ${action}.`);
          }
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const strokeWidth = Math.max(0.5, Math.min(24, Number(request.strokeWidth) || 2));
          args = [
            'annotate', 'add', '--json',
            '-p', String(page),
            '--type', action,
            '--from', `${(clamp01(request.from.x) * pageDim.width).toFixed(2)},${(clamp01(request.from.y) * pageDim.height).toFixed(2)}`,
            '--to', `${(clamp01(request.to.x) * pageDim.width).toFixed(2)},${(clamp01(request.to.y) * pageDim.height).toFixed(2)}`,
            '--color', resolveColorHex(request.color, request.colorHex, '#0a7659'),
            '--width', String(strokeWidth),
          ];
          args.push(...writeFlags, '--', request.filePath);
          summary = `Added ${action} on page ${page}`;
          break;
        }
        case 'edit_text': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const runIndex = Number(request.runIndex);
          if (!Number.isInteger(runIndex) || runIndex < 1) {
            throw new Error('runIndex (1-based) is required to edit PDF text.');
          }
          args = [
            'edit-text', '--json',
            '-p', String(page),
            '-r', String(runIndex),
          ];
          if (request.delete === true) {
            args.push('--delete');
            summary = `Deleted text run #${runIndex} on page ${page}`;
          } else {
            const newText = typeof request.text === 'string' ? request.text : '';
            args.push('--text', newText);
            if (typeof request.font === 'string' && request.font.trim()) {
              args.push('--font', request.font.trim());
            }
            if (typeof request.fontSize === 'number' && Number.isFinite(request.fontSize) && request.fontSize > 0) {
              args.push('--size', String(Math.max(4, Math.min(144, request.fontSize))));
            }
            if (request.colorHex || request.color) {
              args.push('--color', resolveColorHex(request.color, request.colorHex, '#111827'));
            }
            summary = `Edited text run #${runIndex} on page ${page}`;
          }
          args.push(...writeFlags, '--', request.filePath);
          break;
        }
        case 'add_text': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const text = typeof request.text === 'string' ? request.text.trim() : '';
          if (!text) throw new Error('text is required for add_text.');
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const fontSize = Math.max(6, Math.min(72, Number(request.fontSize) || 13));
          let atSpec;
          if (request.rect && request.rect.width > 0 && request.rect.height > 0) {
            atSpec = `${(clamp01(request.rect.x) * pageDim.width).toFixed(2)},${(clamp01(request.rect.y) * pageDim.height).toFixed(2)},${(clamp01(request.rect.width) * pageDim.width).toFixed(2)},${(clamp01(request.rect.height) * pageDim.height).toFixed(2)}`;
          } else {
            const pt = request.point ?? { x: 0.15, y: 0.15 };
            atSpec = `${(clamp01(pt.x) * pageDim.width).toFixed(2)},${(clamp01(pt.y) * pageDim.height).toFixed(2)}`;
          }
          args = [
            'add-text', '--json',
            '-p', String(page),
            '--at', atSpec,
            '--text', text,
            '--size', String(fontSize),
            '--color', resolveColorHex(request.color, request.colorHex, '#111827'),
            ...writeFlags, '--', request.filePath,
          ];
          summary = `Added text on page ${page}`;
          break;
        }
        case 'sign': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const dataUrl = typeof request.imageDataUrl === 'string' ? request.imageDataUrl.trim() : '';
          const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
          if (!match) throw new Error('A valid PNG/JPEG signature imageDataUrl is required.');
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const box = request.rect ?? {
            x: Math.max(0.05, (request.point?.x ?? 0.5) - 0.14),
            y: Math.max(0.05, (request.point?.y ?? 0.5) - 0.045),
            width: 0.28,
            height: 0.09,
          };
          const tmpDir = path.join(this.options.dataDir || path.dirname(request.filePath), 'tmp-sign');
          fs.mkdirSync(tmpDir, { recursive: true });
          const ext = match[1].toLowerCase() === 'png' ? '.png' : '.jpg';
          const tmpImg = path.join(tmpDir, `sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}${ext}`);
          fs.writeFileSync(tmpImg, Buffer.from(match[2], 'base64'));
          tempFilesToClean.push(tmpImg);
          args = [
            'add-image', '--json',
            '-p', String(page),
            '--image', tmpImg,
            '--box', `${(clamp01(box.x) * pageDim.width).toFixed(2)},${(clamp01(box.y) * pageDim.height).toFixed(2)},${(clamp01(box.width) * pageDim.width).toFixed(2)},${(clamp01(box.height) * pageDim.height).toFixed(2)}`,
            ...writeFlags, '--', request.filePath,
          ];
          summary = `Placed signature on page ${page}`;
          break;
        }
        case 'stamp': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const pt = request.point ?? { x: 0.5, y: 0.2 };
          const widthPt = Math.max(60, Math.min(360, Math.round(Number(request.stampWidth) || 140)));
          const preset = String(request.stampKind || 'approved').trim().toLowerCase();
          const standardPresets = new Set([
            'approved', 'rejected', 'draft', 'final', 'confidential', 'received', 'reviewed', 'for-comment',
          ]);
          args = [
            'stamp', '--json',
            '--annotation',
            '-p', String(page),
            '--at', `${(clamp01(pt.x) * pageDim.width).toFixed(2)},${(clamp01(pt.y) * pageDim.height).toFixed(2)}`,
            '--width', String(widthPt),
            '--border', 'double',
          ];
          if (standardPresets.has(preset)) {
            args.push('--standard', preset);
            if (request.stampWord?.trim()) args.push('--word', request.stampWord.trim());
          } else {
            const word = (request.stampWord ?? request.text ?? 'APPROVED').trim();
            args.push('-t', word || 'APPROVED');
          }
          if (request.colorHex || request.color) {
            args.push('--color', resolveColorHex(request.color, request.colorHex, '#dc2626'));
          }
          args.push(...writeFlags, '--', request.filePath);
          summary = `Placed stamp (${request.stampWord || preset}) on page ${page}`;
          break;
        }
        case 'redact': {
          const page = Math.max(1, Math.floor(Number(request.page) || 1));
          const box = request.rect ?? request.rects?.[0];
          if (!box || box.width <= 0 || box.height <= 0) {
            throw new Error('A valid rect is required to redact an area.');
          }
          const dims = await this.getPageDims(request.filePath, signal);
          const pageDim = dims.get(page) ?? { width: 612, height: 792 };
          const area = `${page}:${(clamp01(box.x) * pageDim.width).toFixed(2)},${(clamp01(box.y) * pageDim.height).toFixed(2)},${(clamp01(box.width) * pageDim.width).toFixed(2)},${(clamp01(box.height) * pageDim.height).toFixed(2)}`;
          args = [
            'redact', '--json',
            '--area', area,
            '--fill', 'black',
            '--allow-incomplete',
            ...writeFlags, '--', request.filePath,
          ];
          summary = `Redacted area on page ${page}`;
          break;
        }
        case 'repair': {
          args = ['repair', '--json', ...writeFlags, '--', request.filePath];
          summary = 'Repaired PDF structure';
          break;
        }
        default:
          throw new Error(`Unsupported PDF edit action: ${action}`);
      }

      await this.runCommand(binary, args, { timeoutMs: LIMITS.exportTimeoutMs, signal });
      editSucceeded = true;
    } finally {
      if (!editSucceeded && undoSnap?.snapPath) {
        try { fs.rmSync(undoSnap.snapPath, { force: true }); } catch { /* ignore */ }
      }
      for (const tmp of tempFilesToClean) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      }
    }

    this.pageDimsCache.delete(outputPath);
    return {
      file: request.filePath,
      action,
      outputPath,
      ...(backupPath ? { backupPath } : {}),
      ...(undoAvailable !== undefined ? { undoAvailable } : {}),
      summary,
    };
  }

  async renderThumbnail(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const size = Math.max(120, Math.min(640, Math.round(Number(request.size) || 360)));
    const cacheDir = request.cacheDir || path.join(this.options.dataDir || path.dirname(request.filePath), 'thumbs');
    fs.mkdirSync(cacheDir, { recursive: true });
    const fp = fileFingerprint(request.filePath);
    const key = crypto.createHash('sha256').update(`${request.filePath}|${fp}|thumb|${size}`).digest('hex').slice(0, 24);
    const outputPath = path.join(cacheDir, `${key}.png`);
    if (!fs.existsSync(outputPath)) {
      await this.runCommand(
        binary,
        ['render', '-p', '1', '--thumbnail', String(size), '--format', 'png', '-o', outputPath, '--', request.filePath],
        { timeoutMs: LIMITS.defaultTimeoutMs, signal },
      );
    }
    return { file: request.filePath, imagePath: outputPath };
  }

  async renderPageImage(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const page = Math.max(1, Math.floor(Number(request.page) || 1));
    const width = Math.max(240, Math.min(2400, Math.round(Number(request.width) || 1200)));
    const darkPages = Boolean(request.darkPages);
    const cacheDir = request.cacheDir || path.join(this.options.dataDir || path.dirname(request.filePath), 'page-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const fp = fileFingerprint(request.filePath);
    const key = crypto.createHash('sha256')
      .update(`${request.filePath}|${fp}|p${page}|w${width}|d${darkPages ? 1 : 0}`)
      .digest('hex')
      .slice(0, 24);
    const outputPath = path.join(cacheDir, `${key}.png`);
    if (!fs.existsSync(outputPath)) {
      const args = ['render', '-p', String(page), '--width', String(width), '--format', 'png'];
      if (darkPages) args.push('--dark-pages');
      args.push('-o', outputPath, '--', request.filePath);
      await this.runCommand(binary, args, { timeoutMs: LIMITS.defaultTimeoutMs, signal });
    }
    return { file: request.filePath, page, width, darkPages, imagePath: outputPath };
  }

  async createBlank(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const pages = Math.max(1, Math.min(200, Math.floor(Number(request.pages) || 1)));
    const sizeRaw = typeof request.size === 'string' ? request.size.trim().toLowerCase() : 'a4';
    const size = ['a4', 'letter', 'legal', 'a3', 'a5'].includes(sizeRaw) ? sizeRaw : 'a4';
    const outputPath = request.outputPath;
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    await this.runCommand(
      binary,
      ['create', '--json', '--size', size, '--pages', String(pages), '-o', outputPath],
      { timeoutMs: LIMITS.defaultTimeoutMs, signal },
    );
    return { outputPath, pages, size };
  }

  async mergePdfs(request, signal) {
    const binary = this.resolveBinaryOrThrow();
    const inputs = Array.isArray(request.inputPaths) ? request.inputPaths.filter(Boolean) : [];
    if (inputs.length < 2) {
      throw new Error('At least two PDF files are required to merge.');
    }
    const outputPath = request.outputPath?.trim()
      || buildSiblingOutputPath(inputs[0], 'merged', '.pdf');
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    await this.runCommand(
      binary,
      ['merge', '--json', '--outline', 'files', '-o', outputPath, '--', ...inputs],
      { timeoutMs: LIMITS.exportTimeoutMs, signal },
    );
    return { outputPath, inputCount: inputs.length };
  }
}
