import { PDF_CITATION_HREF_PREFIX, PDF_LIMITS, PdfNavigateSource } from './constants';
import type { NormalizedPdfRect, PdfAnnotationItem, PdfNavigatePayload } from './types';

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function roundCoord(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Converts a Darkline search/text bounding box `[x0, y0, x1, y1]` (in PDF points from
 * displayed top-left) into a `[0, 1]` normalized rectangle relative to `(pageWidth, pageHeight)`.
 */
export function normalizeDarklineBox(
  box: readonly number[],
  pageWidth: number,
  pageHeight: number,
): NormalizedPdfRect | null {
  if (box.length < 4 || !Number.isFinite(pageWidth) || !Number.isFinite(pageHeight) || pageWidth <= 0 || pageHeight <= 0) {
    return null;
  }
  const [rawX0, rawY0, rawX1, rawY1] = box;
  if (![rawX0, rawY0, rawX1, rawY1].every(Number.isFinite)) return null;
  const left = clamp01(Math.min(rawX0, rawX1) / pageWidth);
  const top = clamp01(Math.min(rawY0, rawY1) / pageHeight);
  const right = clamp01(Math.max(rawX0, rawX1) / pageWidth);
  const bottom = clamp01(Math.max(rawY0, rawY1) / pageHeight);
  const width = roundCoord(right - left);
  const height = roundCoord(bottom - top);
  if (width <= 0 || height <= 0) return null;
  return {
    x: roundCoord(left),
    y: roundCoord(top),
    width,
    height,
  };
}

/**
 * Converts normalized `[0, 1]` rectangles into Darkline's `--quads` argument format
 * (`x,y,w,h;x,y,w,h` in page points from displayed top-left).
 */
export function formatDarklineQuads(
  rects: readonly NormalizedPdfRect[],
  pageWidth: number,
  pageHeight: number,
): string {
  if (!Number.isFinite(pageWidth) || !Number.isFinite(pageHeight) || pageWidth <= 0 || pageHeight <= 0) {
    return '';
  }
  return rects
    .slice(0, PDF_LIMITS.MaxRectsPerHighlight)
    .filter(rect => rect.width > 0 && rect.height > 0)
    .map(rect => {
      const x = (clamp01(rect.x) * pageWidth).toFixed(2);
      const y = (clamp01(rect.y) * pageHeight).toFixed(2);
      const w = (clamp01(rect.width) * pageWidth).toFixed(2);
      const h = (clamp01(rect.height) * pageHeight).toFixed(2);
      return `${x},${y},${w},${h}`;
    })
    .join(';');
}

/**
 * Sanitizes an array of unknown rectangle inputs into valid normalized `[0, 1]` rects.
 */
export function sanitizeNormalizedRects(raw: unknown): NormalizedPdfRect[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedPdfRect[] = [];
  for (const item of raw) {
    if (out.length >= PDF_LIMITS.MaxRectsPerHighlight) break;
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    const x = typeof candidate.x === 'number' ? candidate.x : Number(candidate.x);
    const y = typeof candidate.y === 'number' ? candidate.y : Number(candidate.y);
    const width = typeof candidate.width === 'number' ? candidate.width : Number(candidate.width);
    const height = typeof candidate.height === 'number' ? candidate.height : Number(candidate.height);
    if (![x, y, width, height].every(Number.isFinite)) continue;
    const clampedX = clamp01(x);
    const clampedY = clamp01(y);
    const clampedW = clamp01(Math.min(width, 1 - clampedX));
    const clampedH = clamp01(Math.min(height, 1 - clampedY));
    if (clampedW <= 0 || clampedH <= 0) continue;
    out.push({
      x: roundCoord(clampedX),
      y: roundCoord(clampedY),
      width: roundCoord(clampedW),
      height: roundCoord(clampedH),
    });
  }
  return out;
}

/**
 * Builds a clickable Markdown citation href (`#pdf-ref?page=7&rects=...&label=...`)
 * recognized by MarkdownContent to jump and highlight inside the right-hand PDF reader.
 */
export function buildPdfCitationHref(payload: {
  page: number;
  rects?: readonly NormalizedPdfRect[];
  label?: string;
  filePath?: string;
  quote?: string;
}): string {
  const params = new URLSearchParams();
  params.set('page', String(Math.max(1, Math.floor(payload.page))));
  if (payload.rects?.length) {
    const encoded = payload.rects
      .slice(0, 8)
      .map(r => `${roundCoord(r.x)},${roundCoord(r.y)},${roundCoord(r.width)},${roundCoord(r.height)}`)
      .join(';');
    if (encoded) params.set('rects', encoded);
  }
  if (payload.label?.trim()) {
    params.set('label', payload.label.trim().slice(0, 120));
  }
  if (payload.quote?.trim()) {
    params.set('quote', payload.quote.trim().slice(0, 240));
  }
  if (payload.filePath?.trim()) {
    params.set('file', payload.filePath.trim());
  }
  return `${PDF_CITATION_HREF_PREFIX}?${params.toString()}`;
}

/**
 * Parses a `#pdf-ref?...` Markdown link href into a `PdfNavigatePayload`, or returns null.
 */
export function parsePdfCitationHref(href: string): PdfNavigatePayload | null {
  if (typeof href !== 'string') return null;
  const trimmed = href.trim();
  if (!trimmed.startsWith(`${PDF_CITATION_HREF_PREFIX}?`)) return null;

  const query = trimmed.slice(PDF_CITATION_HREF_PREFIX.length + 1);
  const params = new URLSearchParams(query);
  const pageNum = Number(params.get('page'));
  if (!Number.isInteger(pageNum) || pageNum < 1) return null;

  const rects: NormalizedPdfRect[] = [];
  const rawRects = params.get('rects');
  if (rawRects) {
    for (const part of rawRects.split(';')) {
      const nums = part.split(',').map(Number);
      if (nums.length !== 4 || !nums.every(Number.isFinite)) continue;
      const [x, y, width, height] = nums;
      const cx = clamp01(x);
      const cy = clamp01(y);
      const cw = clamp01(Math.min(width, 1 - cx));
      const ch = clamp01(Math.min(height, 1 - cy));
      if (cw > 0 && ch > 0) {
        rects.push({
          x: roundCoord(cx),
          y: roundCoord(cy),
          width: roundCoord(cw),
          height: roundCoord(ch),
        });
      }
    }
  }

  const label = params.get('label')?.trim() || undefined;
  const quote = params.get('quote')?.trim() || undefined;
  const filePath = params.get('file')?.trim() || undefined;

  return {
    page: pageNum,
    ...(rects.length > 0 ? { rects } : {}),
    ...(label ? { label } : {}),
    ...(quote ? { quote } : {}),
    ...(filePath ? { filePath } : {}),
    source: PdfNavigateSource.Citation,
  };
}

/**
 * Formats user and AI reading annotations into a structured, portable Markdown study note.
 */
export function formatReadingNotesMarkdown(params: {
  title: string;
  fileName: string;
  annotations: readonly PdfAnnotationItem[];
}): string {
  const heading = params.title.trim() || params.fileName;
  const lines: string[] = [
    `# ${heading}`,
    '',
    `- Source: ${params.fileName}`,
    `- Highlights & Notes: ${params.annotations.length}`,
    '',
  ];

  const sorted = [...params.annotations].sort((a, b) => (
    a.page !== b.page ? a.page - b.page : a.createdAt - b.createdAt
  ));

  let currentPage = -1;
  for (const item of sorted) {
    if (item.page !== currentPage) {
      currentPage = item.page;
      lines.push(`## Page ${currentPage}`, '');
    }
    const citationHref = buildPdfCitationHref({
      page: item.page,
      rects: item.rects,
      label: `P.${item.page}`,
      quote: item.quote,
    });
    const authorTag = item.author === 'agent' ? ' · AI' : '';
    lines.push(`### [P.${item.page}](${citationHref})${authorTag}`, '');
    if (item.quote.trim()) {
      for (const quoteLine of item.quote.trim().split(/\r?\n/)) {
        lines.push(`> ${quoteLine}`);
      }
      lines.push('');
    }
    if (item.note?.trim()) {
      lines.push(item.note.trim(), '');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}
