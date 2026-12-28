export const PDF_CITATION_HREF_PREFIX = '#pdf-ref';
export const MAX_RECTS_PER_HIGHLIGHT = 64;

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function roundCoord(value) {
  return Math.round(value * 10_000) / 10_000;
}

export function normalizeDarklineBox(box, pageWidth, pageHeight) {
  if (!Array.isArray(box) || box.length < 4 || !Number.isFinite(pageWidth) || !Number.isFinite(pageHeight) || pageWidth <= 0 || pageHeight <= 0) {
    return null;
  }
  const [rawX0, rawY0, rawX1, rawY1] = box.map(Number);
  if (![rawX0, rawY0, rawX1, rawY1].every(Number.isFinite)) return null;
  const left = clamp01(Math.min(rawX0, rawX1) / pageWidth);
  const top = clamp01(Math.min(rawY0, rawY1) / pageHeight);
  const right = clamp01(Math.max(rawX0, rawX1) / pageWidth);
  const bottom = clamp01(Math.max(rawY0, rawY1) / pageHeight);
  const width = roundCoord(right - left);
  const height = roundCoord(bottom - top);
  if (width <= 0 || height <= 0) return null;
  return { x: roundCoord(left), y: roundCoord(top), width, height };
}

export function formatDarklineQuads(rects, pageWidth, pageHeight) {
  if (!Array.isArray(rects) || !Number.isFinite(pageWidth) || !Number.isFinite(pageHeight) || pageWidth <= 0 || pageHeight <= 0) {
    return '';
  }
  return rects
    .slice(0, MAX_RECTS_PER_HIGHLIGHT)
    .filter(rect => rect && rect.width > 0 && rect.height > 0)
    .map(rect => {
      const x = (clamp01(rect.x) * pageWidth).toFixed(2);
      const y = (clamp01(rect.y) * pageHeight).toFixed(2);
      const w = (clamp01(rect.width) * pageWidth).toFixed(2);
      const h = (clamp01(rect.height) * pageHeight).toFixed(2);
      return `${x},${y},${w},${h}`;
    })
    .join(';');
}

export function sanitizeNormalizedRects(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (out.length >= MAX_RECTS_PER_HIGHLIGHT) break;
    if (!item || typeof item !== 'object') continue;
    const x = Number(item.x);
    const y = Number(item.y);
    const width = Number(item.width);
    const height = Number(item.height);
    if (![x, y, width, height].every(Number.isFinite)) continue;
    const cx = clamp01(x);
    const cy = clamp01(y);
    const cw = clamp01(Math.min(width, 1 - cx));
    const ch = clamp01(Math.min(height, 1 - cy));
    if (cw <= 0 || ch <= 0) continue;
    out.push({ x: roundCoord(cx), y: roundCoord(cy), width: roundCoord(cw), height: roundCoord(ch) });
  }
  return out;
}

export function buildPdfCitationHref({ page, rects, label, filePath, quote }) {
  const params = new URLSearchParams();
  params.set('page', String(Math.max(1, Math.floor(page))));
  if (Array.isArray(rects) && rects.length > 0) {
    const encoded = rects
      .slice(0, 8)
      .map(r => `${roundCoord(r.x)},${roundCoord(r.y)},${roundCoord(r.width)},${roundCoord(r.height)}`)
      .join(';');
    if (encoded) params.set('rects', encoded);
  }
  if (typeof label === 'string' && label.trim()) params.set('label', label.trim().slice(0, 120));
  if (typeof quote === 'string' && quote.trim()) params.set('quote', quote.trim().slice(0, 240));
  if (typeof filePath === 'string' && filePath.trim()) params.set('file', filePath.trim());
  return `${PDF_CITATION_HREF_PREFIX}?${params.toString()}`;
}
