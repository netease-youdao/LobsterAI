import { expect, test } from 'vitest';

import { matchesPptImage, pptImageType, PptLocalImages, PptPath, pptPathEnabled, requirePptPath } from './authoring';

test('local illustration picker checks extensions and image signatures independently of catalog assets', () => {
  const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const jpg = Uint8Array.of(255, 216, 255);
  expect(pptImageType('场地.PNG')).toBe(PptLocalImages.png);
  expect(matchesPptImage('场地.PNG', png)).toBe(true);
  expect(matchesPptImage('1.jpg', jpg)).toBe(true);
  expect(matchesPptImage('2.JPeg', jpg)).toBe(true);
  expect(matchesPptImage('3.jpg', png)).toBe(false);
  expect(matchesPptImage('4.png', png.slice(0, 7))).toBe(false);
  for (const name of ['.svg', 'scene.jpg.exe', 'note.pptx', 'X.constructor', 'toString']) {
    expect(pptImageType(name)).toBeUndefined();
    expect(matchesPptImage(name, png)).toBe(false);
  }
});

test('suspends one pilot independently without changing the other two', () => {
  const original = { ...pptPathEnabled };
  try {
    for (const path of Object.values(PptPath)) {
      for (const key of Object.values(PptPath)) pptPathEnabled[key] = key !== path;
      expect(() => requirePptPath(path)).toThrow('suspended');
      for (const key of Object.values(PptPath)) if (key !== path) expect(() => requirePptPath(key)).not.toThrow();
    }
  } finally {
    Object.assign(pptPathEnabled, original);
  }
});
