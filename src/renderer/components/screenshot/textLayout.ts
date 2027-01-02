import type { Point, Rect } from '../../../shared/screenshot/constants';
import { wrapImageText } from '../artifacts/imageEditor/imageText';
import { clamp } from './geometry';

export const textFontFamily = '-apple-system, "Segoe UI", sans-serif';
export const textInset = 3;
export const textLeading = 1.25;

// Work in CSS pixels until commit. The input and bitmap must agree on soft line breaks.
export function textLayout(area: Rect, anchor: Point, text: string, size: number, measure: (s: string) => number) {
  const padding = textInset * 2;
  const available = Math.max(1, Math.floor(area.width) - padding - 1);
  const lines = wrapImageText(text, available, measure);
  const longest = lines.reduce((max, line) => Math.max(max, measure(line)), 0);
  // Anchor the first caret, not the border. Shrink unused space before shifting text left.
  const left = anchor.x - textInset;
  const right = area.x + area.width;
  const preferred = Math.min(120, right - left);
  const width = Math.min(area.width, Math.max(preferred, Math.ceil(longest) + padding + 1));
  const lineHeight = size * textLeading;
  const top = anchor.y - textInset - Math.round(lineHeight / 2);
  const required = Math.ceil(lines.length * lineHeight) + padding;
  const height = Math.min(required, area.height);
  return {
    x: clamp(left, area.x, right - width),
    y: clamp(top, area.y, area.y + area.height - height),
    width, height, text: lines.join('\n'),
    overflow: required > area.height || longest > available,
  };
}
