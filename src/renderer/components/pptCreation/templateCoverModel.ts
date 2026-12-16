import type { Fill, ShapeView, SlideView } from '../../services/office/slides/slidesModel';

export const TemplateCoverTone = {
  Coral: 'coral',
  Cobalt: 'cobalt',
  Teal: 'teal',
  Amber: 'amber',
  Violet: 'violet',
} as const;
export type TemplateCoverTone = typeof TemplateCoverTone[keyof typeof TemplateCoverTone];

export const TemplateCoverLayout = {
  Editorial: 'editorial',
  Metrics: 'metrics',
  Split: 'split',
} as const;
export type TemplateCoverLayout = typeof TemplateCoverLayout[keyof typeof TemplateCoverLayout];

export const TemplateCoverSize = {
  Card: 'card',
  Compact: 'compact',
  Pill: 'pill',
} as const;
export type TemplateCoverSize = typeof TemplateCoverSize[keyof typeof TemplateCoverSize];

export const TemplateThumbState = {
  Loading: 'loading',
  Ready: 'ready',
  Fallback: 'fallback',
} as const;
export type TemplateThumbState = typeof TemplateThumbState[keyof typeof TemplateThumbState];

export interface TemplateCoverStyle {
  tone: TemplateCoverTone;
  layout: TemplateCoverLayout;
}

export interface CoverFrame {
  scale: number;
  left: number;
  top: number;
}

const TONE_ORDER: readonly TemplateCoverTone[] = [
  TemplateCoverTone.Coral,
  TemplateCoverTone.Cobalt,
  TemplateCoverTone.Teal,
  TemplateCoverTone.Amber,
  TemplateCoverTone.Violet,
];

const LAYOUT_ORDER: readonly TemplateCoverLayout[] = [
  TemplateCoverLayout.Editorial,
  TemplateCoverLayout.Metrics,
  TemplateCoverLayout.Split,
];

const RASTER_IMAGE_PART = /\.(png|jpe?g|gif|webp)$/i;
const RGBA_COLOR = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*([0-9]*\.?[0-9]+))?\s*\)$/i;

const ShapeKind = {
  Shape: 'shape',
  Picture: 'picture',
  Table: 'table',
  Chart: 'chart',
  Group: 'group',
  Graphic: 'graphic',
} as const;

const FillKind = {
  None: 'none',
  Solid: 'solid',
  Gradient: 'gradient',
  Image: 'image',
} as const;

/** Deterministic FNV-1a 32-bit hash with avalanche mixing for short ASCII and CJK names. */
export function hashTemplateSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d) >>> 0;
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b) >>> 0;
  return (hash ^ (hash >>> 16)) >>> 0;
}

/** Pick a stable editorial tone and miniature slide layout for a template cover placeholder. */
export function resolveTemplateCoverStyle(seed?: string): TemplateCoverStyle {
  const normalized = seed?.trim();
  if (!normalized) {
    return { tone: TemplateCoverTone.Coral, layout: TemplateCoverLayout.Editorial };
  }
  const hash = hashTemplateSeed(normalized.normalize('NFC').toLowerCase());
  const tone = TONE_ORDER[hash % TONE_ORDER.length];
  const layout = LAYOUT_ORDER[Math.floor(hash / TONE_ORDER.length) % LAYOUT_ORDER.length];
  return { tone, layout };
}

function isTransparentColor(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (!value || value === 'transparent') return true;
  const match = RGBA_COLOR.exec(value);
  if (match && match[4] !== undefined) {
    return Number(match[4]) <= 0.01;
  }
  return false;
}

function isPlainWhiteColor(raw: string): boolean {
  const value = raw.trim().toLowerCase();
  if (value === '#fff' || value === '#ffffff' || value === 'white') return true;
  const match = RGBA_COLOR.exec(value);
  if (!match) return false;
  return Number(match[1]) >= 254 && Number(match[2]) >= 254 && Number(match[3]) >= 254;
}

function isVisibleFill(fill: Fill, ignoreWhite = false): boolean {
  if (fill.kind === FillKind.None) return false;
  if (fill.kind === FillKind.Gradient || fill.kind === FillKind.Image) return true;
  if (isTransparentColor(fill.color)) return false;
  return !(ignoreWhite && isPlainWhiteColor(fill.color));
}

function hasNonEmptyText(shape: ShapeView): boolean {
  if (shape.prompt || !shape.text) return false;
  return shape.text.paragraphs.some(paragraph =>
    paragraph.runs.some(run => !run.lineBreak && run.text.trim().length > 0),
  );
}

function isVisibleShape(shape: ShapeView): boolean {
  if (shape.kind === ShapeKind.Group) {
    return Boolean(shape.children?.some(isVisibleShape));
  }
  if (shape.box.w <= 0 || shape.box.h <= 0) return false;
  if (shape.kind === ShapeKind.Picture || shape.kind === ShapeKind.Chart || shape.kind === ShapeKind.Table) {
    return true;
  }
  if (shape.kind === ShapeKind.Graphic) {
    return false;
  }
  if (hasNonEmptyText(shape)) return true;
  if (isVisibleFill(shape.fill)) return true;
  if (shape.line && shape.line.width > 0 && !isTransparentColor(shape.line.color)) return true;
  return false;
}

/**
 * Returns false when a slide would render as an empty white sheet (e.g. a blank starter deck with
 * only unpopulated placeholder prompts), so callers keep the illustrated template placeholder.
 */
export function hasVisibleSlideContent(view: SlideView): boolean {
  if (view.width <= 0 || view.height <= 0) return false;
  if (isVisibleFill(view.background, true)) return true;
  return view.shapes.some(isVisibleShape);
}

function addImagePart(parts: Set<string>, part?: string): void {
  if (part && RASTER_IMAGE_PART.test(part)) {
    parts.add(part);
  }
}

function collectShapeImages(shape: ShapeView, parts: Set<string>): void {
  if (shape.kind === ShapeKind.Group) {
    for (const child of shape.children ?? []) collectShapeImages(child, parts);
    return;
  }
  if (shape.fill.kind === FillKind.Image) addImagePart(parts, shape.fill.part);
  if (shape.image?.part) addImagePart(parts, shape.image.part);
  if (shape.table) {
    for (const row of shape.table.rows) {
      for (const cell of row.cells) {
        if (cell.fill.kind === FillKind.Image) addImagePart(parts, cell.fill.part);
      }
    }
  }
}

/** Collect unique safe raster image part names referenced by a single parsed slide. */
export function collectSlideImageParts(view: SlideView): string[] {
  const parts = new Set<string>();
  if (view.background.kind === FillKind.Image) addImagePart(parts, view.background.part);
  for (const shape of view.shapes) collectShapeImages(shape, parts);
  return [...parts];
}

/** Compute centered object-cover scaling so any slide aspect ratio fills a 16:9 card cleanly. */
export function computeCoverFrame(
  containerWidth: number,
  containerHeight: number,
  slideWidth: number,
  slideHeight: number,
): CoverFrame | null {
  if (containerWidth <= 0 || containerHeight <= 0 || slideWidth <= 0 || slideHeight <= 0) {
    return null;
  }
  const scale = Math.max(containerWidth / slideWidth, containerHeight / slideHeight);
  return {
    scale,
    left: (containerWidth - slideWidth * scale) / 2,
    top: (containerHeight - slideHeight * scale) / 2,
  };
}
