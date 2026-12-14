import { isDeepStrictEqual } from 'node:util';

import { readSlides, type SlidesShapeSummary, type SlidesSummary } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { presentationPart, slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { readSlideMetrics, type MetricTarget, writeSlideMetrics } from '../../src/renderer/services/office/slides/slidesMetricBindings';
import { SlidesEditType as Edit } from '../../src/shared/office/slides/slidesAgent';
import { NATIVE_SLIDE_LIMIT } from '../../src/shared/pptCreation/authoring';
import { openPresentation } from './nativePackage';
import { assertReady } from './verify';

type Page = SlidesSummary['slides'][number];
type Shape = SlidesShapeSummary;
const MAX_DRIFT_PT = 36;

function uniqueShape(page: Page, name: string) {
  const list = page.shapes.filter(shape => shape.name === name);
  return list.length === 1 && !list[0].group ? list[0] : undefined;
}

function nearby(a: Shape, b: Shape) {
  if (a.x === undefined || a.y === undefined || !a.width || !a.height || b.x === undefined || b.y === undefined || !b.width || !b.height
    || Math.abs(a.x - b.x) > MAX_DRIFT_PT || Math.abs(a.width - b.width) > MAX_DRIFT_PT) return false;
  const dy = b.y - a.y, dh = b.height - a.height;
  if (Math.abs(dy) <= MAX_DRIFT_PT && Math.abs(dh) <= MAX_DRIFT_PT) return true;
  // Some editors tighten a text box to its lines, retaining its top, center or bottom anchor.
  return Boolean(a.text && dh < 0 && Math.min(Math.abs(dy), Math.abs(dy + dh / 2), Math.abs(dy + dh)) <= 12);
}

function sameContent(item: MetricTarget, a: Shape, b: Shape) {
  if (item.type === Edit.SetChartValue) return Boolean(a.chart?.length && isDeepStrictEqual(a.chart, b.chart));
  if (item.type === Edit.SetTableCell) {
    const row = item.row - 1, col = item.column - 1;
    return Boolean(a.table && b.table && a.table.length === b.table.length && a.table[0].length === b.table[0].length
      && a.table[row]?.[col] === b.table[row]?.[col] && a.table[row]?.[0] === b.table[row]?.[0]
      && a.table[0][col] === b.table[0][col]);
  }
  return Boolean(a.text && a.text === b.text);
}

/** Never resolve a tie by ordinal or nearest position. Geometry is an additional check on a unique match. */
function matchPage(page: Page, targets: MetricTarget[], candidate: Page) {
  const title = uniqueShape(page, 'title')?.text;
  const source = uniqueShape(page, 'source')?.text;
  if (!title || title !== uniqueShape(candidate, 'title')?.text || source !== uniqueShape(candidate, 'source')?.text
    || page.hidden !== candidate.hidden || !/[\p{L}]/u.test(title + (source ?? ''))) return;
  const pairs = new Map<Shape, Shape>();
  for (const item of targets) {
    if (item.type === Edit.SetNotes) {
      if (page.notes !== candidate.notes) return;
      continue;
    }
    const a = page.shapes.find(shape => shape.id === item.shape);
    if (!a?.name || uniqueShape(page, a.name) !== a) return;
    const b = uniqueShape(candidate, a.name);
    if (!b || !sameContent(item, a, b)) return;
    pairs.set(a, b);
  }
  return { page: candidate, pairs };
}

/** Only the presentation-level link metadata is written. Never substitute original slide contents. */
export function restoreLinks(reference: Uint8Array, returned: Uint8Array) {
  const source = openPresentation(reference);
  const pkg = openPresentation(returned, true);
  const plan = readSlideMetrics(source);
  if (!plan || readSlideMetrics(pkg)) throw new Error('Supply a linked original and an unlinked returned copy.');
  const refs = slideRefs(source), pages = slideRefs(pkg);
  if (refs.length > NATIVE_SLIDE_LIMIT || pages.length > 100) throw new Error('Too many slides to match safely.');
  const baseline = assertReady(source, plan.targets.length);
  assertReady(pkg, 0);
  const original = readSlides(source), current = readSlides(pkg);
  if (Math.abs(original.slideWidth - current.slideWidth) > 1 || Math.abs(original.slideHeight - current.slideHeight) > 1) {
    throw new Error('The page size changed.');
  }
  const mapped: MetricTarget[] = [];
  const used = new Set<number>();
  const restored: { from: number; to: number; targets: number }[] = [];
  for (const ref of refs) {
    const targets = plan.targets.filter(item => item.slideId === ref.id);
    if (!targets.length) continue;
    const page = original.slides[ref.index];
    const hits = current.slides.map(other => matchPage(page, targets, other)).filter(item => !!item);
    const match = hits[0];
    if (hits.length !== 1 || used.has(match.page.slide) || [...match.pairs].some(([a, b]) => !nearby(a, b))) {
      throw new Error('Cannot uniquely match original slide ' + page.slide + '. Check edits, labels, layout or duplicate pages.');
    }
    const slideId = pages[match.page.slide - 1].id;
    const ids = new Map([...match.pairs].map(([a, b]) => [a.id, b.id]));
    used.add(match.page.slide);
    restored.push({ from: page.slide, to: match.page.slide, targets: targets.length });
    for (const item of targets) {
      mapped.push(item.type === Edit.SetNotes ? { ...item, slideId } : { ...item, slideId, shape: ids.get(item.shape)! });
    }
  }
  const before = new Map(pkg.parts.map(name => [name, pkg.bytes(name)!]));
  writeSlideMetrics(pkg, { ...plan, targets: mapped }, current);
  const bytes = pkg.toBytes();
  const saved = openPresentation(bytes, true);
  const report = assertReady(saved, plan.targets.length);
  const inputs = (values = report.metrics?.inputs ?? []) => [...values].sort((a, b) => a.key.localeCompare(b.key));
  if (!isDeepStrictEqual(inputs(), inputs(baseline.metrics?.inputs)) || !isDeepStrictEqual(readSlides(saved), current)) {
    throw new Error('Restored links did not match the original values or returned content.');
  }
  const main = presentationPart(pkg);
  if (saved.parts.length !== before.size || [...before].some(([path, data]) =>
    path !== main && (!saved.has(path) || !Buffer.from(data).equals(saved.bytes(path)!)))) {
    throw new Error('Unexpected changes to the returned file.');
  }
  return { bytes, report, restored };
}
