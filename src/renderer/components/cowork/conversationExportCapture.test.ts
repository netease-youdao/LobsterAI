import { expect, test } from 'vitest';

import { exportFrameShades, exportSegmentHeight, planExportSegment } from './conversationExportCapture';

test.each([
  [624, 6157, 12, 6117], // long, last slice clamps to the bottom
  [337, 337, 0, 337], // no anchor, both edges visible
  [411, 2500, 5, 1221],
  [512, 1300, 40, 41], // one row
  [613, 1600, 987, 1600], // start at the end of the scroll range
])('covers each source row exactly once with viewport %i and height %i', (viewport, total, start, end) => {
  const max = total - viewport;
  let offset = start;
  let count = 0;
  while (offset < end) {
    const part = planExportSegment(viewport, max, offset, end);
    expect(part.top).toBeGreaterThanOrEqual(0);
    expect(part.top).toBeLessThanOrEqual(max);
    expect(part.top + part.sourceYOffset).toBe(offset);
    const last = part.sourceYOffset + part.drawableHeight;
    expect(last).toBeLessThanOrEqual(viewport);
    expect(part.markerY + 3 <= part.sourceYOffset || part.markerY - 3 >= last).toBe(true);
    expect(part.drawableHeight).toBeGreaterThan(0);
    offset += part.drawableHeight;
    count += 1;
  }
  expect(offset).toBe(end);
  expect(count).toBeLessThanOrEqual(Math.ceil((end - start) / exportSegmentHeight(viewport)) + 1);
});

test('frame IDs are distinct throughout the maximum export and do not match blank pixels', () => {
  const frames = Array.from({ length: 400 }, (_, i) => exportFrameShades(i + 1));
  expect(new Set(frames.map(shades => shades.join(','))).size).toBe(400);
  expect(Math.min(...frames.flat())).toBeGreaterThan(10);
  expect(Math.max(...frames.flat())).toBeLessThan(245);
});

test('an unusable capture area cannot spin without advancing', () => {
  expect(() => planExportSegment(8, 0, 0, 8)).toThrow('Invalid export segment');
});
