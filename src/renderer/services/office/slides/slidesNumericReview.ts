import { ChartCoordinate } from '../../../../shared/office/slides/slidesAgent';
import { chartSeries } from './slidesChartData';
import { slideRefs, SlidesEditError } from './slidesDeck';
import type { SlidesPackage } from './slidesPackage';
import { shapeHandles } from './slidesShapeIdentity';
import { shapeText, slideTree } from './slidesShapes';

interface NumericReference {
  slide: number;
  id: string;
  text: string;
  description?: string;
}

export function numericReferences(pkg: SlidesPackage) {
  const references = new Map<string, NumericReference>();
  for (const ref of slideRefs(pkg)) {
    for (const [shape, id] of shapeHandles(slideTree(pkg.xml(ref.part)))) {
      const slide = ref.index + 1;
      const text = shapeText(shape);
      references.set(`${ref.id}/${id}`, { slide, id, text });
      for (const series of chartSeries(pkg, ref.part, shape) ?? []) {
        for (const { point, category, value, x, size } of series.points) {
          const pointId = `${id}/series/${series.series}/point/${point}`;
          for (const [axis, number] of [[ChartCoordinate.Y, value], [ChartCoordinate.X, x], [ChartCoordinate.Size, size]] as const) {
            if (number == null) continue;
            const axisId = axis === ChartCoordinate.Y ? pointId : `${pointId}/${axis}`;
            references.set(`${ref.id}/${axisId}`, {
              slide, id: axisId, text: String(number),
              description: [series.name, category, axis, String(number)].filter(Boolean).join(' / '),
            });
          }
        }
      }
    }
  }
  return references;
}

function numbers(text: string) {
  return [...text.matchAll(/[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?/g)]
    .map(match => match[0].replace(/,/g, '').replace('−', '-'));
}

export class SlidesNumericReviewError extends SlidesEditError {}

/** Suggest existing references for review. A numeric coincidence alone never authorizes a write. */
export function reviewNumericChanges(before: ReturnType<typeof numericReferences>, after: ReturnType<typeof numericReferences>, keep: unknown) {
  const removed = new Set<string>();
  for (const [key, old] of before) {
    const current = after.get(key);
    if (!current || current.text === old.text) continue;
    const remaining = new Map<string, number>();
    for (const n of numbers(current.text)) remaining.set(n, (remaining.get(n) ?? 0) + 1);
    for (const n of numbers(old.text)) {
      const count = remaining.get(n) ?? 0;
      if (count) remaining.set(n, count - 1);
      else removed.add(n);
    }
  }
  if (!removed.size) return;
  const accepted = new Set(Array.isArray(keep) ? keep : []);
  const pending: string[] = [];
  for (const [key, current] of after) {
    const old = before.get(key);
    if (!old) continue;
    const existing = new Set(numbers(old.text));
    for (const n of new Set(numbers(current.text))) {
      if (!removed.has(n) || !existing.has(n)) continue;
      const location = `${current.slide}/${current.id}/${n}`;
      if (!accepted.has(location)) pending.push(JSON.stringify({ key: location, context: (current.description ?? current.text).slice(0, 180) }));
    }
  }
  if (pending.length) throw new SlidesNumericReviewError(
    'Review remaining old numbers at the reported text or chart point locations. '
    + 'Update related references. For each unrelated entry, copy its complete key string into keepReferences.\n' + pending.join('\n'),
  );
}
