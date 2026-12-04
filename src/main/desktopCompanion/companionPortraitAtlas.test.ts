import { describe, expect, test, vi } from 'vitest';

import { PetAction } from '../../shared/desktopCompanion/petAtlas';
import { findPortraitPoses, findPortraitSubject, portraitBodySize, portraitRowScales } from './companionPortraitAtlas';

vi.mock('electron', () => ({ nativeImage: {} }));

function sheet() {
  const width = 160, height = 120, pixels = Buffer.alloc(width * height * 4);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      const offset = r === 1 ? 5 : 0;
      for (let y = r * 40 + 7; y < r * 40 + 34; y++)
        for (let x = c * 40 + 8 + offset; x < c * 40 + 29 + offset; x++) pixels[(y * width + x) * 4 + 3] = 255;
    }
  }
  return { width, height, pixels };
}

describe('generated companion contact sheets', () => {
  test('a thin raised prop does not change the measured body size', () => {
    const width = 16, pixels = Buffer.alloc(width * width * 4);
    for (let y = 8; y < 14; y++) {
      for (let x = 4; x < 10; x++) pixels[(y * width + x) * 4 + 3] = 255;
    }
    expect(portraitBodySize(pixels, width, width)).toBe(6);
    for (let y = 1; y <= 8; y++) pixels[(y * width + 9) * 4 + 3] = 255;
    expect(portraitBodySize(pixels, width, width)).toBe(6);
  });

  test('fits the same body across actions, without cropping wide props or resizing translucent outliers', () => {
    const rows = [
      { action: PetAction.Waving, fitScale: 0.8, standingScale: 0.8, bodyAtFit: 88 },
      { action: PetAction.Idle, fitScale: 1.2, standingScale: 1, bodyAtFit: 120 },
      { action: PetAction.Jumping, fitScale: 0.9, standingScale: 0.8, bodyAtFit: 3 },
    ];
    const scales = portraitRowScales(rows);
    expect(scales[0]).toBe(0.8);
    expect(scales[1]).toBeCloseTo(0.88);
    expect(scales[2]).toBe(0.8);
    expect(portraitRowScales(rows.map(row => ({ ...row, bodyAtFit: 0 })))).toEqual([0.8, 1, 0.8]);
  });

  test('locates all 12 padded poses with slightly irregular gutters', () => {
    const { pixels, width, height } = sheet();
    const rows = findPortraitPoses(pixels, width, height);
    expect(rows.map(row => row.length)).toEqual([4, 4, 4]);
    expect(rows[1][2]).toEqual({ x: 91, y: 45, width: 25, height: 31 });
  });

  test('clears detached translucent tile lines but retains the soft contour and a nearby prop', () => {
    const width = 80, pixels = Buffer.alloc(width * width * 4);
    const mark = (x: number, y: number, alpha: number) => { pixels[4 * (y * width + x) + 3] = alpha; };
    for (let y = 18; y < 62; y++) for (let x = 20; x < 58; x++) mark(x, y, 255);
    for (let y = 30; y < 36; y++) for (let x = 62; x < 67; x++) mark(x, y, 255);
    mark(19, 27, 24);
    for (let x = 0; x < width; x++) mark(x, 77, 24);
    findPortraitSubject(pixels, width, { x: 0, y: 0, width, height: width }, true);
    const alpha = (x: number, y: number) => pixels[4 * (y * width + x) + 3];
    expect(alpha(20, 77)).toBe(0);
    expect(alpha(19, 27)).toBe(24);
    expect(alpha(64, 31)).toBe(255);
  });

  test('rejects a missing pose or an image without clear row gutters', () => {
    const { pixels, width, height } = sheet();
    for (let y = 0; y < 40; y++) pixels.fill(0, (y * width + 40) * 4, (y * width + 80) * 4);
    expect(() => findPortraitPoses(pixels, width, height)).toThrow('missing or too small');
    expect(() => findPortraitPoses(pixels.fill(255), width, height)).toThrow('overlap a cell boundary');
  });
});
