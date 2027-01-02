import { describe, expect, test } from 'vitest';

import { viewportTransform } from './geometry';
import { textInset, textLayout, textLeading } from './textLayout';

const area = { x: 180, y: 180, width: 530, height: 290 };
const anchor = { x: 655, y: 442 };
const measure = (s: string) => Array.from(s).length * 20;

describe('screenshot text placement', () => {
  test.each([18, 20, 24])('centers the first caret on the click at %i px', size => {
    const click = { x: 315, y: 299 };
    const empty = textLayout(area, click, '', size, measure);
    expect(empty.x + textInset).toBe(click.x);
    expect(Math.abs(empty.y + textInset + size * textLeading / 2 - click.y)).toBeLessThanOrEqual(0.5);
    for (const text of ['字', '中文 A', '第一行\n第二行']) {
      expect(textLayout(area, click, text, size, measure)).toMatchObject({ x: empty.x, y: empty.y });
    }
  });

  test('shrinks the empty field near the right edge without displacing the caret', () => {
    const empty = textLayout(area, anchor, '', 20, measure);
    expect(empty.x + textInset).toBe(anchor.x);
    expect(empty.x + empty.width).toBe(area.x + area.width);
    expect(textLayout(area, anchor, '测试', 20, measure)).toMatchObject({ x: empty.x, y: empty.y });
  });

  test('clamps the top and left edges when the caret cannot be centered', () => {
    const box = textLayout(area, { x: 181, y: 181 }, '', 20, measure);
    expect(box).toMatchObject({ x: area.x, y: area.y });
  });

  test('keeps all glyphs inside the selection when starting near its bottom-right corner', () => {
    const box = textLayout(area, { x: 705, y: 465 }, '测试文字 Hello', 20, measure);
    expect(box.overflow).toBe(false);
    expect(box.x + box.width).toBe(710);
    expect(box.y + box.height).toBe(470);
    expect(box.text).toBe('测试文字 Hello');
  });

  test('preserves manual and automatic breaks when committing the annotation', () => {
    const box = textLayout({ ...area, width: 108 }, anchor, '一二三四五六七\n\nABC', 20, measure);
    expect(box.text).toBe('一二三四五\n六七\n\nABC');
    expect(box.overflow).toBe(false);
    expect(box.y + box.height).toBeLessThanOrEqual(470);
  });

  test('signals overflow instead of silently clipping text on export', () => {
    expect(textLayout({ ...area, height: 35 }, anchor, '上\n下', 20, measure).overflow).toBe(true);
    expect(textLayout({ ...area, width: 12 }, anchor, '中', 20, measure).overflow).toBe(true);
  });

  test('maps the adjusted input origin back into a scaled display with a negative origin', () => {
    const view = viewportTransform({ x: -1920, y: -1080, width: 1920, height: 1080 }, 1280, 720);
    const box = textLayout(area, anchor, '测试', 20, measure);
    expect(view.point(box.x, box.y)).toEqual({ x: -942, y: -441 });
  });
});
