import { type Box, type Contents, fits } from './layout';
import type { TemplateInspection, TemplateSlot } from './templateInventory';

type Canvas = Pick<TemplateInspection['inventory'], 'width' | 'height'>;

export const bounds = (slot: TemplateSlot): Box => ({ x: slot.x!, y: slot.y!, w: slot.width!, h: slot.height! });

/** Only fallback components live in the writer's design space. Donor boxes are already in points. */
export function fitCanvas(frame: Contents, canvas: Canvas): Contents {
  const ratio = Math.min(canvas.width / 960, canvas.height / 540);
  const box = (rect: Box) => ({
    x: (canvas.width - 960 * ratio) / 2 + rect.x * ratio,
    y: (canvas.height - 540 * ratio) / 2 + rect.y * ratio,
    w: rect.w * ratio, h: rect.h * ratio,
  });
  const { photo, companion, chart, table } = frame;
  return {
    ...frame,
    marks: frame.marks?.map(mark => ({ ...mark, ...box(mark) })),
    text: frame.text.map(t => ({ ...t, ...box(t), size: t.size * ratio })),
    photo: photo && { ...photo, box: box(photo.box) },
    companion: companion && { ...companion, box: box(companion.box) },
    chart: chart && { ...chart, box: box(chart.box) },
    table: table && { ...table, box: box(table.box), size: table.size * ratio, weights: table.weights.map(w => w * ratio) },
  };
}

function hex(value: string) {
  if (/^#[a-f0-9]{6}$/i.test(value)) return value.slice(1);
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
  if (rgb) return rgb.slice(1).map(v => Number(v).toString(16).padStart(2, '0')).join('');
}

export function mappedText(item: Contents['text'][number], slot: TemplateSlot, canvas: Canvas) {
  if (!slot.style) return;
  const { margins, font, color, bold, size, align } = slot.style;
  const box = bounds(slot);
  box.x += margins.left;
  box.y += margins.top;
  box.w -= margins.left + margins.right;
  box.h -= margins.top + margins.bottom;
  if (size < Math.min(12, 12 * canvas.height / 540) || box.w <= 0 || box.h <= 0) return;
  // Some authoring tools give a single line its ink height. Keep the font and centre;
  // reserve its line box only for an actual single line. The rendered file is measured again.
  const height = size * 1.36;
  // A short page label may use a paragraph end margin. Reclaim only the space
  // inside its own box, without moving the anchored edge.
  if (!fits(item.value, size, box.w, height) && fits(item.value, size, slot.width!, height)) {
    if (align === 'right') { box.x -= margins.left; box.w += margins.left; }
    else if (align === 'left') box.w += margins.right;
  }
  if (box.h < height && slot.height! >= size && fits(item.value, size, box.w, height)) {
    box.y = Math.max(0, Math.min(canvas.height - height, box.y - (height - box.h) / 2));
    box.h = height;
  }
  if (!fits(item.value, size, box.w, box.h + 0.1) || box.x < -0.1 || box.y < -0.1
    || box.x + box.w > canvas.width + 0.1 || box.y + box.h > canvas.height + 0.1) return;
  return { ...item, ...box, size, bold, font, horizontal: align, color: hex(color) ?? item.color, align: 'middle' as const };
}
