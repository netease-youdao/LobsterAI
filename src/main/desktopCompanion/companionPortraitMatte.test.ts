import { describe, expect, test } from 'vitest';

import { preparePortraitBitmap } from './companionPortraitMatte';

describe('companion portrait background', () => {
  const width = 16;
  const pixel = (x: number, y: number) => 4 * (y * width + x);
  const paint = (image: Buffer, x: number, y: number, color: number[]) => image.set(color, pixel(x, y));

  test('removes the outside matte and preserves matching details enclosed by the character', () => {
    const image = Buffer.alloc(width * width * 4, Buffer.from([248, 245, 245, 255]));
    for (let x = 3; x <= 12; x++) {
      for (let y = 3; y <= 12; y++) paint(image, x, y, [30, 80, 190, 255]);
    }
    paint(image, 7, 7, [248, 245, 245, 255]);
    preparePortraitBitmap(image, width, width);
    expect(image[pixel(0, 15) + 3]).toBe(0);
    expect(image[pixel(3, 3) + 3]).toBe(255);
    expect(image[pixel(7, 7) + 3]).toBe(255);
  });

  test('keeps a clay figure whose edge approaches the color of the muted background', () => {
    const image = Buffer.alloc(width * width * 4, Buffer.from([110, 68, 162, 255]));
    for (let x = 3; x <= 12; x++) {
      for (let y = 3; y <= 12; y++) paint(image, x, y, [73, 70, 167, 255]);
    }
    paint(image, 0, 0, [115, 74, 168, 255]);
    preparePortraitBitmap(image, width, width);
    expect(image[pixel(0, 0) + 3]).toBe(0);
    expect(image[pixel(3, 7) + 3]).toBe(255);
  });

  test('keeps an existing alpha channel, including partially transparent edges', () => {
    const image = Buffer.alloc(width * width * 4);
    for (let x = 4; x < 12; x++) {
      for (let y = 4; y < 12; y++) paint(image, x, y, [70, 30, 65, x === 4 ? 100 : 255]);
    }
    const before = Buffer.from(image);
    preparePortraitBitmap(image, width, width);
    expect(image).toEqual(before);
  });

  test('rejects a textured background before adding a portrait', () => {
    const image = Buffer.alloc(width * width * 4);
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < width; y++) paint(image, x, y, [x * 16, y * 16, 255, 255]);
    }
    expect(() => preparePortraitBitmap(image, width, width)).toThrow('not reliably removable');
  });

  test('removes enclosed chroma key and recovers partially covered pixels without a pink fringe', () => {
    const image = Buffer.alloc(width * width * 4, Buffer.from([255, 0, 255, 255]));
    for (let x = 4; x < 12; x++) for (let y = 4; y < 12; y++) paint(image, x, y, [15, 100, 15, 255]);
    paint(image, 7, 7, [255, 0, 255, 255]);
    paint(image, 4, 6, [135, 50, 135, 255]);
    preparePortraitBitmap(image, width, width);
    expect(image[pixel(7, 7) + 3]).toBe(0);
    expect([...image.subarray(pixel(4, 6), pixel(4, 6) + 4)]).toEqual([8, 50, 8, 128]);
  });

  test('clears a model-shifted pink floor shadow and retains the red parts of a character', () => {
    const image = Buffer.alloc(width * width * 4, Buffer.from([158, 51, 237, 255]));
    for (let x = 3; x < 12; x++) for (let y = 3; y < 12; y++) paint(image, x, y, [8, 38, 195, 255]);
    paint(image, 8, 12, [98, 20, 185, 255]);
    preparePortraitBitmap(image, width, width);
    expect(image[pixel(8, 12) + 3]).toBe(0);
    expect(image[pixel(8, 8) + 3]).toBe(255);
  });

  test('rejects an empty or single-color image', () => {
    for (const value of [0, 255]) {
      expect(() => preparePortraitBitmap(Buffer.alloc(width * width * 4, value), width, width)).toThrow('no visible character');
    }
  });
});
