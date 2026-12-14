import { isDeepStrictEqual } from 'node:util';

import { applySlidesEdits, readSlides } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { setChartValue } from '../../src/renderer/services/office/slides/slidesChartData';
import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { type MetricChange, previewSlideMetrics } from '../../src/renderer/services/office/slides/slidesMetricBindings';
import type { SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { blocksSlideDelivery, reviewSlides, ReviewStatus } from '../../src/renderer/services/office/slides/slidesReview';
import { findShape, slideTree } from '../../src/renderer/services/office/slides/slidesShapes';
import { SlidesEditType as Edit, SlidesShapeKind } from '../../src/shared/office/slides/slidesAgent';
import { isIllustration } from './layout';
import { openPresentation } from './nativePackage';

export function assertReady(pkg: SlidesPackage, links: number) {
  const report = reviewSlides(pkg);
  if (blocksSlideDelivery(report)) throw new Error('Check failed for ' + JSON.stringify(report.checks) + '. ' + JSON.stringify(report.issues.slice(0, 6)));
  if ((report.metrics?.targets ?? 0) !== links) throw new Error('Missing metric links after writing.');
  return report;
}

/** Exercise the editor on a disposable copy. Verify *all* objects, including objects we did not touch. */
export function testNativeEdits(bytes: Uint8Array, externalDraft = false) {
  const pkg = openPresentation(bytes, true);
  const expected = readSlides(pkg);
  const refs = slideRefs(pkg);
  const counts = { text: 0, table: 0, chart: 0, picture: 0 };
  const { change } = pkg.transaction(() => {
    for (const page of expected.slides) {
      const slide = page.slide;
      const title = page.shapes.find(item => item.name === 'title' && item.text && !item.group)
        ?? (externalDraft ? page.shapes.find(item => (item.kind === SlidesShapeKind.Text || item.kind === SlidesShapeKind.Shape)
          && item.text?.trim() && !item.group) : undefined);
      if (title) {
        title.text += '·';
        applySlidesEdits(pkg, [{ type: Edit.SetText, slide, shape: title.id, text: title.text }]);
        counts.text++;
      }
      for (const item of page.shapes) {
        if (item.kind === SlidesShapeKind.Picture && (isIllustration(item.name) || externalDraft) && !item.group) {
          if (item.x === undefined) throw new Error('Missing picture position.');
          item.x = Math.round(item.x) + (item.x >= 4 ? -3 : 3);
          applySlidesEdits(pkg, [{ type: Edit.SetBounds, slide, shape: item.id, x: item.x }]);
          counts.picture++;
        }
        if (item.table && item.x !== undefined) {
          const row = item.table.length > 1 ? 2 : 1;
          const column = item.table[row - 1]?.length;
          if (!column) throw new Error('Missing table cell.');
          item.table[row - 1][column - 1] += '·';
          item.x += 3;
          applySlidesEdits(pkg, [
            { type: Edit.SetTableCell, slide, shape: item.id, row, column, text: item.table[row - 1][column - 1] },
            { type: Edit.SetBounds, slide, shape: item.id, x: item.x },
          ]);
          counts.table++;
        }
        if (item.chart) {
          const part = refs[slide - 1].part;
          const element = findShape(slideTree(pkg.xml(part)), item.id);
          const series = item.chart[item.chart.length - 1];
          const point = series?.points.at(-1);
          if (point?.value == null) throw new Error('Missing numeric chart point.');
          const trial = point.value > 0 ? point.value - 1 : point.value + 1;
          setChartValue(pkg, part, element, series.series, point.point, trial, point.value);
          point.value = trial;
          counts.chart++;
        }
      }
    }
  });
  const changed = openPresentation(pkg.toBytes(), true);
  if (!isDeepStrictEqual(readSlides(changed), expected)
    || (counts.chart && reviewSlides(changed).checks.charts.status !== ReviewStatus.Passed)) {
    throw new Error('Native edit verification failed. One or more objects changed unexpectedly.');
  }
  pkg.undo(change);
  if (!isDeepStrictEqual(readSlides(pkg), readSlides(openPresentation(bytes)))) throw new Error('Undo verification failed.');
  return counts;
}

/** The original buffer is immutable. File publication is separate and never overwrites an existing file. */
export function reviseMetric(original: Uint8Array, update: MetricChange) {
  const pkg = openPresentation(original, true);
  const before = readSlides(pkg);
  const planned = previewSlideMetrics(pkg, before, update);
  if (!planned?.changes.length) throw new Error('No linked changes to perform.');
  pkg.transaction(() => applySlidesEdits(pkg, [
    { type: Edit.SetMetric, metricKey: update.key, expectedValue: update.expectedValue, value: update.value },
  ], [], true));
  const bytes = pkg.toBytes();
  const saved = openPresentation(bytes, true);
  const report = assertReady(saved, planned.targets);
  if (!isDeepStrictEqual(readSlides(pkg), readSlides(saved)) ||
    report.metrics?.inputs.find(item => item.key === update.key)?.value !== update.value) {
    throw new Error('Updated values did not round-trip.');
  }
  return { bytes, report, changes: planned.changes };
}
