import type { Point, Rect, ScreenshotDisplay } from '../../../shared/screenshot/constants';

export const Handles = {
  nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5],
  se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5],
} as const;
export type Handle = keyof typeof Handles;
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
export const contains = (r: Rect, p: Point) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

export function resize(rect: Rect, handle: Handle, point: Point): Rect {
  const [fx, fy] = Handles[handle];
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const x = fx === 0 ? Math.min(point.x, right - 2) : rect.x;
  const y = fy === 0 ? Math.min(point.y, bottom - 2) : rect.y;
  return {
    x, y,
    width: fx === 1 ? Math.max(point.x - x, 2) : right - x,
    height: fy === 1 ? Math.max(point.y - y, 2) : bottom - y,
  };
}

export function intersection(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function desktopBounds(displays: ScreenshotDisplay[]): Rect {
  const x = Math.min(...displays.map(d => d.bounds.x));
  const y = Math.min(...displays.map(d => d.bounds.y));
  return {
    x, y,
    width: Math.max(...displays.map(d => d.bounds.x + d.bounds.width)) - x,
    height: Math.max(...displays.map(d => d.bounds.y + d.bounds.height)) - y,
  };
}

// One desktop coordinate system, even for negative origins and mixed physical pixel densities.
export function outputPlan(selection: Rect, displays: ScreenshotDisplay[]) {
  const tiles = displays.filter(d => intersection(d.bounds, selection));
  const sx = Math.max(...tiles.map(d => d.width / d.bounds.width));
  const sy = Math.max(...tiles.map(d => d.height / d.bounds.height));
  const single = tiles.length === 1 ? intersection(tiles[0].bounds, selection) : null;
  const area = single ?? selection;
  const origin = single ? tiles[0].bounds : area;
  const left = Math.floor((area.x - origin.x) * sx);
  const top = Math.floor((area.y - origin.y) * sy);
  return {
    tiles, sx, sy, x: origin.x + left / sx, y: origin.y + top / sy,
    width: Math.ceil((area.x + area.width - origin.x) * sx) - left,
    height: Math.ceil((area.y + area.height - origin.y) * sy) - top,
  };
}

// Windows uses physical virtual-screen coordinates so differently scaled monitors
// share an exact boundary. macOS uses desktop points. Never assume devicePixelRatio.
export function viewportTransform(bounds: Rect, width: number, height: number) {
  const sx = bounds.width / width;
  const sy = bounds.height / height;
  return {
    sx, sy,
    point(x: number, y: number): Point {
      return { x: bounds.x + Math.round(x * sx), y: bounds.y + Math.round(y * sy) };
    },
    rectangle(r: Rect): Rect {
      return { x: (r.x - bounds.x) / sx, y: (r.y - bounds.y) / sy, width: r.width / sx, height: r.height / sy };
    },
  };
}

// Mouse coordinates include the first pixel but stop one pixel before the right
// and bottom boundaries. Snap only selection edges, never the magnifier sample.
export function snapToDisplay(point: Point, displays: ScreenshotDisplay[], scale = { sx: 1, sy: 1 }): Point {
  const screen = displays.find(d => contains(d.bounds, point));
  if (!screen) return point;
  const { x, y, width, height } = screen.bounds;
  return {
    x: point.x >= x + width - Math.ceil(scale.sx) ? x + width : point.x,
    y: point.y >= y + height - Math.ceil(scale.sy) ? y + height : point.y,
  };
}
