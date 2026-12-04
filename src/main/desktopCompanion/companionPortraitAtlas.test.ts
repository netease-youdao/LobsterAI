import { describe, expect, test, vi } from 'vitest';

import { findPortraitPoses } from './companionPortraitAtlas';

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
  test('locates all 12 padded poses with slightly irregular gutters', () => {
    const { pixels, width, height } = sheet();
    const rows = findPortraitPoses(pixels, width, height);
    expect(rows.map(row => row.length)).toEqual([4, 4, 4]);
    expect(rows[1][2]).toEqual({ x: 91, y: 45, width: 25, height: 31 });
  });

  test('rejects a missing pose or an image without clear row gutters', () => {
    const { pixels, width, height } = sheet();
    for (let y = 0; y < 40; y++) pixels.fill(0, (y * width + 40) * 4, (y * width + 80) * 4);
    expect(() => findPortraitPoses(pixels, width, height)).toThrow('missing or too small');
    expect(() => findPortraitPoses(pixels.fill(255), width, height)).toThrow('overlap a cell boundary');
  });
});
