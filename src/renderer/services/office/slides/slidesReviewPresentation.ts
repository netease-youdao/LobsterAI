import type { MetricEdit } from './slidesMetricBindings';
import { ReviewCode, type SlideFinding } from './slidesReview';

/** Use the same replacement spans as the writer, including repeated values and adjacent changes. */
export function metricSegments(change: MetricEdit) {
  const { before, after, ranges } = change;
  const whole = [{ before: String(before), after: String(after), changed: true }];
  if (typeof before !== 'string' || !ranges?.length) return whole;
  let cursor = 0;
  const parts: typeof whole = [];
  const keep = (text: string) => { if (text) parts.push({ before: text, after: text, changed: false }); };
  for (const range of ranges) {
    keep(before.slice(cursor, range.start));
    parts.push({ before: before.slice(range.start, range.end), after: range.text, changed: true });
    cursor = range.end;
  }
  keep(before.slice(cursor));
  return parts.map(segment => segment.after).join('') === after ? parts : whole;
}

/** Preserve the raw count, severity and navigation target while folding repeated compatibility notices on the same slide. */
export function presentFindings(items: SlideFinding[]) {
  const result: (SlideFinding & { shapes: string[] })[] = [];
  for (const item of items) {
    const earlier = item.code === ReviewCode.LayoutSkipped && item.slide && item.shape && result.find(group =>
      group.code === item.code && group.slide === item.slide && group.status === item.status && group.column === item.column);
    if (earlier && item.shape) earlier.shapes.push(item.shape);
    else result.push({ ...item, shapes: item.shape ? [item.shape] : [] });
  }
  return result;
}
