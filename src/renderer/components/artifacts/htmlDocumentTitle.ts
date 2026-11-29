import { normalizeShellFilePath } from '@/services/shellAppsCache';

const MAX_CACHE_ENTRIES = 128;
const MAX_TITLE_SCAN_CHARS = 16_384;
const MAX_TITLE_LENGTH = 120;

const GENERIC_HTML_TITLES = new Set([
  'document',
  'untitled',
  'untitled document',
  'new tab',
  'page',
  'index',
  'html',
]);

const htmlTitleCache = new Map<string, string | null>();
const pendingTitleReads = new Map<string, Promise<string | null>>();

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  middot: '·',
  mdash: '—',
  ndash: '–',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
};

function decodeHtmlEntities(raw: string): string {
  return raw.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(nbsp|middot|mdash|ndash|amp|lt|gt|quot|apos));/gi,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex !== undefined) {
        const codePoint = Number.parseInt(hex, 16);
        return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : '';
      }
      if (dec !== undefined) {
        const codePoint = Number.parseInt(dec, 10);
        return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff
          ? String.fromCodePoint(codePoint)
          : '';
      }
      if (named !== undefined) {
        return NAMED_HTML_ENTITIES[named.toLowerCase()] ?? match;
      }
      return match;
    },
  );
}

function stripHtmlTags(raw: string): string {
  let result = '';
  let insideTag = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '<') {
      insideTag = true;
    } else if (ch === '>' && insideTag) {
      insideTag = false;
    } else if (!insideTag) {
      result += ch;
    }
  }
  return result;
}

export function extractHtmlDocumentTitle(html: string, fileName?: string): string | null {
  if (!html) return null;
  const headSlice = html.length > MAX_TITLE_SCAN_CHARS
    ? html.slice(0, MAX_TITLE_SCAN_CHARS)
    : html;
  const match = headSlice.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return null;

  const stripped = stripHtmlTags(match[1]);
  const normalized = decodeHtmlEntities(stripped).replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  const lower = normalized.toLowerCase();
  if (GENERIC_HTML_TITLES.has(lower)) return null;
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return null;
  if (fileName && lower === fileName.trim().toLowerCase()) return null;

  return normalized.length > MAX_TITLE_LENGTH
    ? `${normalized.slice(0, MAX_TITLE_LENGTH - 1)}…`
    : normalized;
}

function buildCacheKey(filePath: string, contentVersion?: number): string {
  return `${normalizeShellFilePath(filePath)}::${contentVersion ?? 0}`;
}

function setCachedTitle(key: string, value: string | null): void {
  htmlTitleCache.delete(key);
  htmlTitleCache.set(key, value);
  while (htmlTitleCache.size > MAX_CACHE_ENTRIES) {
    const oldest = htmlTitleCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    htmlTitleCache.delete(oldest);
  }
}

export function getCachedHtmlDocumentTitle(
  filePath: string,
  contentVersion?: number,
): string | null | undefined {
  const key = buildCacheKey(filePath, contentVersion);
  if (!htmlTitleCache.has(key)) return undefined;
  const value = htmlTitleCache.get(key) ?? null;
  htmlTitleCache.delete(key);
  htmlTitleCache.set(key, value);
  return value;
}

export function prefetchHtmlDocumentTitle(
  filePath: string,
  contentVersion?: number,
  fileName?: string,
): Promise<string | null> {
  const key = buildCacheKey(filePath, contentVersion);
  if (htmlTitleCache.has(key)) {
    return Promise.resolve(htmlTitleCache.get(key) ?? null);
  }
  const existing = pendingTitleReads.get(key);
  if (existing) return existing;

  const readTextFile = window.electron?.dialog?.readTextFile;
  if (!readTextFile) return Promise.resolve(null);

  const normalizedPath = normalizeShellFilePath(filePath);
  const promise = readTextFile(normalizedPath)
    .then(result => {
      const title = result?.success && result.content
        ? extractHtmlDocumentTitle(result.content, fileName)
        : null;
      setCachedTitle(key, title);
      return title;
    })
    .catch(() => {
      setCachedTitle(key, null);
      return null;
    })
    .finally(() => {
      pendingTitleReads.delete(key);
    });

  pendingTitleReads.set(key, promise);
  return promise;
}
