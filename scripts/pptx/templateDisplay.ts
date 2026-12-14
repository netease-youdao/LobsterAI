import { z } from 'zod';

import { Mark } from '../../src/shared/pptCreation/designMarks';
import { type Contents, fits } from './layout';
import { type TemplateSlot } from './templateInventory';

export const Display = { Compare: 'compare', Sequence: 'steps', Register: 'register', Cases: 'cases' } as const;
const cell = z.string().trim().min(1).max(100).refine(s => s.isWellFormed() && !/\p{Cc}/u.test(s));
export const templateDisplay = z.strictObject({
  slot: z.string().regex(/^\d+(?:@[1-9]\d*)?$/),
  type: z.enum(Display),
  items: z.array(z.tuple([cell, cell])).min(2).max(8),
});
type DisplaySpec = z.infer<typeof templateDisplay>;
type Text = Contents['text'][number];

/** Partition one reviewed text slot. No palette, coordinates or text from an unrelated deck. */
export function displayInSlot(frame: Contents, display: DisplaySpec, slot: TemplateSlot, scale: number,
  format: (s: string) => string): Contents | string {
  const { type, items } = display;
  const register = type === Display.Register;
  const max = register ? 4 : type === Display.Cases ? 8 : 3;
  if (items.length > max) return type + ' accepts at most ' + max + ' items';
  const style = slot.style!;
  const { left, top, right, bottom } = style.margins;
  const width = slot.width! - left - right, height = slot.height! - top - bottom;
  const x = slot.x! + left, y = slot.y! + top;
  const text = [...frame.text], marks = [...(frame.marks ?? [])];
  const ink = style.color.match(/^#([\da-f]{6})$/i)?.[1];
  if (!ink || width <= 0 || height <= 0) return 'use a larger text slot with a resolved foreground color';
  const cols = register ? 1 : type === Display.Cases && items.length > 4 ? Math.ceil(items.length / 2) : items.length;
  const rows = register ? items.length : Math.ceil(items.length / cols);
  const gap = Math.min(scale * 18, width / cols / 8);
  const w = (width - (cols - 1) * gap) / cols, h = height / rows;
  const parts: (Omit<Text, 'size'> & { target: number })[] = [];
  const box = (name: string, pattern: string, x: number, y: number, w: number, h: number, bold: boolean, target: number) => {
    parts.push({ name: 'display-' + name, pattern, value: format(pattern), font: style.font, x, y, w, h, target,
      bold, right: false, color: ink, align: 'middle', horizontal: 'left' });
  };
  const thickness = scale * 1.4;
  items.forEach(([label, value], i) => {
    const start = x + (i % cols) * (w + gap), row = y + Math.floor(i / cols) * h;
    if (register) {
      box('label-' + i, label, start, row, w * .32, h - thickness, true, style.size);
      box('value-' + i, value, start + w * .35, row, w * .65, h - thickness, false, style.size);
      marks.push({ shape: Mark.Square, x, y: row + h - thickness, w, h: thickness, color: ink });
      return;
    }
    const compare = type === Display.Compare;
    const split = h * (compare ? .38 : .48);
    const inset = type === Display.Sequence ? scale * 12 : 0;
    const large = Math.min(style.size * 1.65, 44 * scale);
    box('label-' + i, label, start + inset, row, w - inset, split - thickness, !compare, style.size);
    box('value-' + i, value, start + inset, row + split, w - inset, h - split, compare, compare ? large : style.size);
    if (inset) {
      marks.push({ shape: Mark.Square, x: start, y: row + h * .1, w: thickness * 2, h: h * .8, color: ink });
    } else {
      marks.push({ shape: Mark.Square, x: start, y: row + split - thickness, w, h: thickness, color: ink });
    }
  });
  // Use the same font size for all labels and the same size for all values.
  const sizes = new Map<boolean, number>();
  for (const bold of [true, false]) {
    const group = parts.filter(p => p.bold === bold);
    if (!group.length) continue;
    const min = Math.max(12, 17 * scale);
    const size = [group[0].target, 32 * scale, 26 * scale, 22 * scale, 19 * scale, min].find(n =>
      n >= min && n <= group[0].target && group.every(p => p.w > 0 && fits(p.value, n, p.w, p.h)));
    if (!size) return 'display exceeds slot ' + slot.id + '. Shorten the labels, use fewer items or choose another slot.';
    sizes.set(bold, size);
  }
  for (const part of parts) text.push({ ...part, size: sizes.get(part.bold)! });
  return { ...frame, text, marks };
}
