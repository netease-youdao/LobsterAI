import { type NativeImage, nativeImage, type Rectangle } from 'electron';

import {
  DEFAULT_PET_ACTION_SPECS, PET_ATLAS_CELL_HEIGHT, PET_ATLAS_CELL_WIDTH, PET_ATLAS_COLUMNS,
  PET_ATLAS_STANDING_BOTTOM_RATIO, PET_ATLAS_STANDING_TOP_RATIO, PET_ATLAS_V1_ROWS, PetAction,
} from '../../shared/desktopCompanion/petAtlas';
import { PORTRAIT_FRAMES, PORTRAIT_SHEETS, PortraitSheet } from '../../shared/desktopCompanion/portraitAnimation';
import { assertCleanPortraitPose, preparePortraitBitmap } from './companionPortraitMatte';

const cellW = PET_ATLAS_CELL_WIDTH;
const cellH = PET_ATLAS_CELL_HEIGHT;
const baseline = Math.round(cellH * PET_ATLAS_STANDING_BOTTOM_RATIO);
const standingH = baseline - Math.round(cellH * PET_ATLAS_STANDING_TOP_RATIO);

/** Find the quietest gutter near each nominal boundary. Ties prefer the regular grid. */
function divisions(profile: Uint32Array, parts: number, span: number): number[] {
  const pitch = profile.length / parts;
  const edges = [0];
  for (let n = 1; n < parts; n++) {
    const ideal = pitch * n;
    let cut = Math.round(ideal), score = Infinity;
    for (let j = Math.ceil(ideal - pitch * 0.28); j <= Math.floor(ideal + pitch * 0.28); j++) {
      const cost = profile[j - 1] + profile[j] + profile[j + 1] + Math.abs(j - ideal) / pitch;
      if (cost < score) { score = cost; cut = j; }
    }
    if (profile[cut] > span * 0.16) throw new Error('Poses overlap a cell boundary. Leave clear gutters in the 4 by 3 sheet.');
    edges.push(cut);
  }
  return [...edges, profile.length];
}

/** Bounds of the character, including nearby disconnected hair, fins and held items. */
export function findPortraitSubject(bitmap: Buffer, stride: number, cell: Rectangle, isolate = false): Rectangle {
  const { width, height } = cell;
  const occupied = new Uint8Array(width * height);
  const components = isolate ? new Int32Array(width * height) : undefined;
  for (let y = 0; y < height; y++) {
    let p = ((cell.y + y) * stride + cell.x) * 4 + 3;
    for (let x = 0; x < width; x++, p += 4) occupied[y * width + x] = Number(bitmap[p] > 32);
  }
  const queue = new Int32Array(occupied.length);
  const parts: Array<{ x0: number; x1: number; y0: number; y1: number; area: number; component: number }> = [];
  let component = 0;
  const visit = (n: number, tail: number) => {
    if (!occupied[n]) return tail;
    occupied[n] = 0;
    queue[tail] = n;
    return tail + 1;
  };
  for (let i = 0; i < occupied.length; i++) {
    if (!occupied[i]) continue;
    let tail = visit(i, 0);
    component++;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let head = 0; head < tail; head++) {
      const j = queue[head], x = j % width, y = Math.floor(j / width);
      if (components) components[j] = component;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      if (x) tail = visit(j - 1, tail);
      if (x + 1 < width) tail = visit(j + 1, tail);
      if (y) tail = visit(j - width, tail);
      if (y + 1 < height) tail = visit(j + width, tail);
    }
    if (tail > 3) parts.push({ x0, x1, y0, y1, area: tail, component });
  }
  parts.sort((a, b) => b.area - a.area);
  const main = parts[0];
  if (!main || main.area < width * height * 0.035) throw new Error('A pose is missing or too small in its cell.');
  let { x0, y0, x1, y1 } = main;
  const keep = new Set([main.component]);
  for (const part of parts.slice(1)) {
    const dx = Math.max(0, part.x0 - main.x1, main.x0 - part.x1);
    const dy = Math.max(0, part.y0 - main.y1, main.y0 - part.y1);
    if (part.area < main.area * 0.002 || dx > width * 0.12 || dy > height * 0.12) continue;
    if (isolate) {
      const w = part.x1 - part.x0 + 1, h = part.y1 - part.y0 + 1;
      const nearPanelEdge = part.x0 < width * 0.06 || part.x1 > width * 0.94 || part.y0 < height * 0.06 || part.y1 > height * 0.94;
      if (nearPanelEdge && (w < width * 0.025 || h < height * 0.025 || part.area < w * h * 0.08)) continue;
    }
    keep.add(part.component);
    x0 = Math.min(x0, part.x0); x1 = Math.max(x1, part.x1);
    y0 = Math.min(y0, part.y0); y1 = Math.max(y1, part.y1);
  }
  if (components) {
    // Cropping alone keeps disconnected fragments of a painted tile inside the subject rectangle.
    // A two-pixel halo around retained components preserves soft antialiased outlines.
    const support = new Uint8Array(width * height);
    for (let i = 0; i < components.length; i++) {
      if (!keep.has(components[i])) continue;
      const x = i % width, y = Math.floor(i / width);
      for (let r = Math.max(0, y - 2); r <= Math.min(height - 1, y + 2); r++) {
        support.fill(1, r * width + Math.max(0, x - 2), r * width + Math.min(width, x + 3));
      }
    }
    for (let i = 0; i < support.length; i++) {
      if (support[i]) continue;
      const p = 4 * ((cell.y + Math.floor(i / width)) * stride + cell.x + i % width);
      bitmap.fill(0, p, p + 4);
    }
  }
  x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2);
  x1 = Math.min(width - 1, x1 + 2); y1 = Math.min(height - 1, y1 + 2);
  return { x: cell.x + x0, y: cell.y + y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

export function findPortraitPoses(bitmap: Buffer, width: number, height: number): Rectangle[][] {
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) if (bitmap[(y * width + x) * 4 + 3] > 64) rows[y]++;
  }
  const ys = divisions(rows, 3, width);
  return ys.slice(0, -1).map((y, r) => {
    const rowH = ys[r + 1] - y, cols = new Uint32Array(width);
    for (let j = y; j < ys[r + 1]; j++) {
      for (let x = 0; x < width; x++) if (bitmap[(j * width + x) * 4 + 3] > 64) cols[x]++;
    }
    const xs = divisions(cols, PORTRAIT_FRAMES, rowH);
    return xs.slice(0, -1).map((x, c) => findPortraitSubject(bitmap, width, { x, y, width: xs[c + 1] - x, height: rowH }));
  });
}

function cropPose(sheet: NativeImage, bounds: Rectangle): { pose: NativeImage; bounds: Rectangle } {
  const crop = sheet.crop(bounds);
  const pixels = crop.toBitmap();
  const { width, height } = bounds;
  const changed = preparePortraitBitmap(pixels, width, height, true);
  assertCleanPortraitPose(pixels, width, height);
  if (!changed) return { pose: crop, bounds };
  const subject = findPortraitSubject(pixels, width, { x: 0, y: 0, width, height }, true);
  const pose = nativeImage.createFromBitmap(pixels, { width, height }).crop(subject);
  return { pose, bounds: { ...subject, x: bounds.x + subject.x, y: bounds.y + subject.y } };
}

/** Largest solid square in the silhouette. Raising a thin arm or umbrella need not shrink the body. */
export function portraitBodySize(bitmap: Buffer, width: number, height: number): number {
  const sizes = new Uint16Array(width + 1);
  let largest = 0;
  for (let y = 0; y < height; y++) {
    let diagonal = 0;
    for (let x = 1; x <= width; x++) {
      const above = sizes[x];
      const opaque = bitmap[(y * width + x - 1) * 4 + 3] >= 128;
      sizes[x] = opaque ? 1 + Math.min(above, sizes[x - 1], diagonal) : 0;
      largest = Math.max(largest, sizes[x]);
      diagonal = above;
    }
  }
  return largest;
}

interface PortraitRowMeasure {
  action: PetAction;
  fitScale: number;
  standingScale: number;
  bodyAtFit: number;
}

/** One scale per action preserves its squash, stretch and takeoff. The most constrained prop gets room. */
export function portraitRowScales(rows: PortraitRowMeasure[]): number[] {
  const idle = rows.find(row => row.action === PetAction.Idle);
  if (!idle) throw new Error('Missing the companion standing pose.');
  const standingBody = (row: PortraitRowMeasure) => row.bodyAtFit * row.standingScale / row.fitScale;
  const reference = standingBody(idle);
  // Thin, translucent or radically different silhouettes are unreliable size references.
  const comparable = (row: PortraitRowMeasure) => reference >= 12 && standingBody(row) >= reference * 0.65
    && standingBody(row) <= reference * 1.5;
  const target = Math.max(reference * 0.85, Math.min(reference, ...rows.filter(comparable).map(row => row.bodyAtFit)));
  return rows.map(row => comparable(row)
    ? Math.min(row.fitScale, row.standingScale * 1.18, Math.max(row.standingScale * 0.85, target * row.fitScale / row.bodyAtFit))
    : row.standingScale);
}

export class CompanionPortraitAtlas {
  private readonly rows: Array<PortraitRowMeasure & { frames: ReturnType<typeof cropPose>[] }> = [];
  private poster?: Buffer;

  add(sheet: PortraitSheet, image: NativeImage): void {
    const { width, height } = image.getSize();
    const rows = findPortraitPoses(image.toBitmap(), width, height);
    for (const [r, row] of rows.entries()) {
      const frames = row.map(bounds => cropPose(image, bounds));
      const action = PORTRAIT_SHEETS[sheet][r];
      const heights = frames.map(f => f.bounds.height).sort((a, b) => a - b);
      const fitScale = Math.min((cellW - 12) / Math.max(...frames.map(f => f.bounds.width)), (baseline - 5) / heights[3]);
      const standingScale = Math.min(standingH / heights[2], fitScale);
      const distinct = new Set(frames.map(({ pose }) => pose.resize({ width: 16, height: 16 }).toBitmap().toString('base64')));
      if (distinct.size < 2) throw new Error('The ' + action + ' row repeats one identical pose.');
      const bodies = frames.map(({ pose, bounds }) => {
        const w = Math.max(1, Math.round(bounds.width * fitScale)), h = Math.max(1, Math.round(bounds.height * fitScale));
        return portraitBodySize(pose.resize({ width: w, height: h }).toBitmap(), w, h);
      }).sort((a, b) => a - b);
      this.rows.push({ action, frames, fitScale, standingScale, bodyAtFit: (bodies[1] + bodies[2]) / 2 });
      if (action === PetAction.Idle) {
        const { pose, bounds } = frames[0];
        this.poster = pose.resize(bounds.width >= bounds.height ? { width: 256 } : { height: 256 }).toPNG();
      }
    }
  }

  finish(): { png: Buffer; atlas: Buffer } {
    if (!this.poster) throw new Error('Missing the companion standing pose.');
    const width = cellW * PET_ATLAS_COLUMNS, height = cellH * PET_ATLAS_V1_ROWS;
    const pixels = Buffer.alloc(width * height * 4);
    const scales = portraitRowScales(this.rows);
    for (const [index, { action, frames }] of this.rows.entries()) {
      const scale = scales[index];
      const ground = Math.max(...frames.map(f => f.bounds.y + f.bounds.height));
      for (const [col, { pose, bounds }] of frames.entries()) {
        const w = Math.max(1, Math.round(bounds.width * scale)), h = Math.max(1, Math.round(bounds.height * scale));
        const bitmap = pose.resize({ width: w, height: h, quality: 'best' }).toBitmap();
        const x = col * cellW + Math.floor((cellW - w) / 2);
        const lift = Math.min(action === PetAction.Jumping ? 36 : 7, Math.round((ground - bounds.y - bounds.height) * scale));
        const y = DEFAULT_PET_ACTION_SPECS[action].row * cellH + Math.max(1, baseline - h - lift);
        for (let j = 0; j < h; j++) bitmap.copy(pixels, ((y + j) * width + x) * 4, j * w * 4, (j + 1) * w * 4);
      }
    }
    return { png: this.poster, atlas: nativeImage.createFromBitmap(pixels, { width, height }).toPNG() };
  }
}
