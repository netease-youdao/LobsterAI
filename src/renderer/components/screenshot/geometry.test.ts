import { describe, expect, test } from 'vitest';

import { desktopBounds, intersection, outputPlan, resize, snapToDisplay, viewportTransform } from './geometry';

const retina = { id: 1, bounds: { x: -1440, y: 0, width: 1440, height: 900 }, width: 2880, height: 1800 };
const external = { id: 2, bounds: { x: 0, y: -100, width: 1280, height: 720 }, width: 1920, height: 1080 };
const screens = [external, retina];

describe('screenshot geometry', () => {
  test('preserves negative display origins and excludes displays touched only at the edge', () => {
    expect(desktopBounds(screens)).toEqual({ x: -1440, y: -100, width: 2720, height: 1000 });
    expect(intersection(retina.bounds, external.bounds)).toBeNull();
    expect(outputPlan(retina.bounds, screens)).toMatchObject({ width: 2880, height: 1800, tiles: [retina] });
  });

  test('uses the maximum intersecting density once across mixed scales', () => {
    const plan = outputPlan({ x: -100, y: 40, width: 300, height: 80 }, screens);
    expect(plan).toMatchObject({ x: -100, y: 40, width: 600, height: 160, tiles: screens });
  });

  test('rounds fractional pixel bounds outwards on one screen', () => {
    const plan = outputPlan({ x: 1, y: -99, width: 2, height: 3 }, screens);
    expect(plan).toMatchObject({ width: 4, height: 5, tiles: [external] });
  });

  test('resizing respects the opposite edges and minimum size', () => {
    const initial = { x: 0, y: 2, width: 120, height: 80 };
    expect(resize(initial, 'nw', { x: -2, y: -4 })).toEqual({ x: -2, y: -4, width: 122, height: 86 });
    expect(resize(initial, 'e', { x: -19, y: -22 })).toEqual({ ...initial, width: 2 });
  });
});

describe('Windows physical desktop', () => {
  test.each([1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3])('maps every edge at %sx without sacrificing taskbar pixels', scale => {
    const bounds = { x: -1366, y: -768, width: 1366, height: 768 };
    const monitor = { id: 7, bounds, width: 1366, height: 768 };
    const width = Math.round(1366 / scale);
    const height = Math.round(768 / scale);
    const view = viewportTransform(bounds, width, height);
    expect(view.point(0, 0)).toEqual({ x: -1366, y: -768 });
    expect(snapToDisplay(view.point(width - 1, height - 1), [monitor], view)).toEqual({ x: 0, y: 0 });
    for (const rect of [
      { ...bounds, height: 42 }, { ...bounds, y: -48, height: 48 },
      { ...bounds, width: 60 }, { ...bounds, x: -56, width: 56 },
    ]) {
      const css = view.rectangle(rect);
      expect(view.point(css.x, css.y)).toEqual({ x: rect.x, y: rect.y });
      expect(view.point(css.x + css.width, css.y + css.height)).toEqual({ x: rect.x + rect.width, y: rect.y + rect.height });
      expect(outputPlan(rect, [monitor])).toMatchObject(rect);
    }
  });

  test('combines a portrait monitor left of a 4K screen at 150% without a seam or stretched output', () => {
    const left = { id: 2, bounds: { x: -1080, y: -400, width: 1080, height: 1920 }, width: 1080, height: 1920 };
    const right = { id: 3, bounds: { x: 0, y: 0, width: 3840, height: 2160 }, width: 3840, height: 2160 };
    const a = viewportTransform(left.bounds, 1080, 1920);
    const b = viewportTransform(right.bounds, 2560, 1440);
    expect(a.point(1080, 700)).toEqual(b.point(0, 200));
    const rect = { x: -500, y: 300, width: 800, height: 60 };
    expect(outputPlan(rect, [left, right])).toMatchObject({ ...rect, sx: 1, sy: 1 });
  });
});
