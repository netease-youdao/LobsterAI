import type { SlidesShapeSummary, SlidesSummary } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { SlidesShapeKind } from '../../src/shared/office/slides/slidesAgent';

// An extra step number or different label width does not change a label/explanation list.
function labelRows(boxes: SlidesShapeSummary[], width: number, height: number) {
  const rows = new Map<number, { label?: boolean; detail?: boolean }>();
  for (const box of boxes) {
    if (box.x === undefined || box.y === undefined || !box.width) continue;
    const key = Math.round(30 * box.y / height), row = rows.get(key) ?? {};
    if (box.x < width * 0.2 && box.width < width * 0.4) row.label = true;
    if (box.x >= width * 0.25 && box.width >= width * 0.42) row.detail = true;
    rows.set(key, row);
  }
  return Array.from(rows.values()).filter(row => row.label && row.detail).length >= 3;
}

// A pair of independently fitting numbers can still run together on another
// machine. Restrict the hint to short numeric labels in the same horizontal band.
function adjoiningFigures(shapes: SlidesShapeSummary[], width: number, height: number) {
  const rows = new Map<number, number>();
  const labels = shapes.filter(s => s.x !== undefined && s.y !== undefined && s.width && s.width <= width * 0.3
    && s.height && s.height >= height * 0.05 && s.text && s.text.length <= 18 && /\d/.test(s.text) && !s.group);
  for (const label of labels.sort((a, b) => a.x! - b.x!)) {
    const row = Math.round(24 * (label.y! + label.height! / 2) / height);
    if ((rows.get(row) ?? -Infinity) > label.x!) return true;
    rows.set(row, label.x! + label.width!);
  }
  return false;
}

// Evaluate saved geometry, ignoring footers and decorations. These signals prompt
// review; a missing marker does not prove a source is absent or a design is wrong.
export function visualReminders(summary: SlidesSummary) {
  const reminders: string[] = [], credits: number[] = [], figures: number[] = [], adjacent: number[] = [];
  let previous = '', consecutive = 0, hasVisuals = false;
  for (const { slide, shapes, notes } of summary.slides) {
    const images = shapes.filter(s => s.kind === SlidesShapeKind.Picture);
    const copy = shapes.flatMap(s => [s.text, ...s.table?.flat() ?? []]).join('\n') + '\n' + (notes ?? '');
    if (images.length || shapes.some(s => s.kind === SlidesShapeKind.Chart || s.kind === SlidesShapeKind.Table)) hasVisuals = true;
    if (adjoiningFigures(shapes, summary.slideWidth, summary.slideHeight)) adjacent.push(slide);
    const reference = /(?:https?:\/\/|doi:|ISBN|用户提供|provided by)/i.test(copy);
    if (images.length && !reference && !/(?:Pexels\s+(?:Photo\s+)?\d+|自摄|自绘|own work|AI\s*生成)/i.test(copy)) credits.push(slide);
    if (!reference && /\d+(?:\.\d+)?\s*(?:%|％|万|亿|million|billion)/i.test(copy)) figures.push(slide);
    const significant = images.length ? images : shapes.filter(s => s.text?.trim() && s.y !== undefined
      && s.y > summary.slideHeight * 0.16 && s.y < summary.slideHeight * 0.86);
    const grid = significant.map(s => [s.x, s.y, s.width, s.height].map((v, i) =>
      Math.round(20 * (v ?? 0) / (i % 2 ? summary.slideHeight : summary.slideWidth))).join(',')).sort();
    const list = !images.length && labelRows(significant, summary.slideWidth, summary.slideHeight);
    const key = list ? 'list' : images.length || grid.length >= 4 ? (images.length ? 'picture' : 'text') + grid.join('/') : '';
    consecutive = key && key === previous ? consecutive + 1 : 1;
    if (consecutive === 3) reminders.push('Slides ' + (slide - 2) + '–' + slide + ' repeat the same composition. Compare the overview and vary the explanation if appropriate.');
    previous = key;
  }
  if (!hasVisuals && summary.slideCount >= 3) reminders.push('No picture objects. Check whether editable diagrams or the requested text-only format cover the subject. Otherwise source relevant visuals.');
  if (credits.length) reminders.push('Check picture credits in notes on slides ' + credits.join(', ') + '. Include the author and source.');
  if (figures.length) reminders.push('Check quantitative sources on slides ' + figures.join(', ') + '. Include date, scope and original reference.');
  if (adjacent.length) reminders.push('Overlapping numeric boxes on slides ' + adjacent.join(', ') + '. Leave space between separate values and units for font changes.');
  return reminders;
}
