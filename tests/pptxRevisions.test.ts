import { beforeAll, expect, test } from 'vitest';

import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { preparePlan } from '../scripts/pptx/plan';
import { planRepair } from '../scripts/pptx/revisions';
import { TableFormat } from '../scripts/pptx/sources';
import { reviseMetric } from '../scripts/pptx/verify';
import { applySlidesEdits, readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { chartPart, setChartValue } from '../src/renderer/services/office/slides/slidesChartData';
import { moveSlide, slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { planReconciliation } from '../src/renderer/services/office/slides/slidesReconcile';
import { checkTableTotals, reviewSlides, ReviewStatus } from '../src/renderer/services/office/slides/slidesReview';
import { ensureTextBody, findShape, slideTree } from '../src/renderer/services/office/slides/slidesShapes';
import { linesOf, setBodyText } from '../src/renderer/services/office/slides/slidesText';
import { descendants, el } from '../src/renderer/services/office/slides/slidesXml';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';
import { RevisionChoice, RevisionStatus } from '../src/shared/pptCreation/revision';
import { reviewPlan } from './fixtures/pptNativePilot';

let previous: Uint8Array, incoming: Uint8Array;
const base = () => openPresentation(previous, true);
const next = () => openPresentation(incoming);
beforeAll(async () => {
  previous = (await createPresentation(preparePlan(reviewPlan()))).bytes;
  incoming = (await createPresentation(preparePlan(reviewPlan(1)))).bytes;
});

test('refreshes table cells, axes, chart workbooks and speakers notes while retaining a moved chart', () => {
  const working = base();
  const original = readSlides(working);
  const chart = original.slides[2].shapes.find(s => s.chart)!;
  const x = chart.x! + 2;
  working.transaction(() => applySlidesEdits(working, [{ type: Edit.SetBounds, slide: 3, shape: chart.id, x }]));
  const plan = planReconciliation(base(), working, next());
  expect(plan.preview.rows).toContainEqual(expect.objectContaining({ property: 'x', status: RevisionStatus.Preserve, current: x }));
  const change = plan.apply();
  const saved = openPresentation(working.toBytes());
  const expected = readSlides(next());
  expected.slides[2].shapes.find(s => s.chart)!.x = x;
  expect(readSlides(saved)).toEqual(expected);
  const report = reviewSlides(saved);
  expect(report.checks.charts.status).toBe(ReviewStatus.Passed);
  expect(report.metrics?.targets).toBe(42);
  const updated = reviseMetric(working.toBytes(), { key: 'actual3', expectedValue: 70, value: 80 });
  expect(updated.changes.length).toBeGreaterThan(10);
  working.undo(change);
  original.slides[2].shapes.find(s => s.chart)!.x = x;
  expect(readSlides(working)).toEqual(original);
});

test('explicit resolution is needed when both versions change the same conclusion, even after a page move', () => {
  const working = base();
  const title = readSlides(working).slides[1].shapes.find(s => s.name === 'title')!;
  working.transaction(() => {
    const node = findShape(slideTree(working.edit(slideRefs(working)[1].part)), title.id);
    setBodyText(ensureTextBody(node), linesOf('需复核这期的订单'));
    moveSlide(working, 1, 4);
  });
  const before = readSlides(working);
  const pending = planReconciliation(base(), working, next());
  const conflict = pending.preview.rows.find(r => r.status === RevisionStatus.Conflict)!;
  expect(conflict.current).toBe('需复核这期的订单');
  expect(conflict.slide).not.toBe(2);
  expect(pending.preview.held).toBeGreaterThan(10);
  expect(() => pending.apply()).toThrow('Review');
  expect(readSlides(working)).toEqual(before);
  const accepted = planReconciliation(base(), working, next(), { choices: { [conflict.id]: RevisionChoice.Incoming } });
  accepted.apply();
  expect(reviewSlides(working).checks.metrics.status).toBe(ReviewStatus.Passed);
  expect(readSlides(working).slides[conflict.slide - 1].shapes.find(s => s.id === title.id)?.text).toBe(conflict.incoming);
});

test('current-only independent changes can be split explicitly, locks keep all dependent values together', () => {
  const working = base();
  const later = next();
  const heading = readSlides(later).slides[6].shapes.find(s => s.name === 'title')!;
  const x = heading.x! + 2;
  later.transaction(() => applySlidesEdits(later, [{ type: Edit.SetBounds, slide: 7, shape: heading.id, x }]));
  const manual = '我已核实，等负责人反馈。';
  working.transaction(() => applySlidesEdits(working, [{ type: Edit.SetNotes, slide: 6, text: manual }]));
  const plan = planReconciliation(base(), working, later, { locks: [3], partial: true });
  expect(plan.preview.conflicts).toBe(1);
  expect(plan.preview.held).toBeGreaterThan(10);
  expect(plan.preview.rows.some(r => r.status === RevisionStatus.Locked)).toBe(true);
  plan.apply();
  const saved = readSlides(working);
  expect(saved.slides[5].notes).toBe(manual);
  expect(saved.slides[0].shapes.map(s => s.text)).toEqual(readSlides(base()).slides[0].shapes.map(s => s.text));
  expect(saved.slides[6].shapes.find(s => s.id === heading.id)?.x).toBe(x);
  expect(saved.slides[2]).toEqual(readSlides(base()).slides[2]);
  expect(reviewSlides(working).metrics?.inputs.find(item => item.key === 'actual3')?.value).toBe(128);
});

test('preserves a manual highlight between two changed numbers', () => {
  const working = base();
  const title = readSlides(working).slides[2].shapes.find(s => s.name === 'title')!;
  working.transaction(() => applySlidesEdits(working, [
    { type: Edit.FormatText, slide: 3, shape: title.id, find: '目标', color: '#440011' },
  ]));
  planReconciliation(base(), working, next()).apply();
  const saved = openPresentation(working.toBytes());
  const runs = descendants(saved.xml(slideRefs(saved)[2].part), 'a:r');
  const colored = runs.filter(node => el(node, 'a:rPr', 'a:solidFill', 'a:srgbClr')?.getAttribute('val') === '440011');
  expect(colored.map(node => el(node, 'a:t')?.textContent)).toEqual(['目标']);
});

test('rejects stale or ambiguous choices before touching the document', () => {
  const working = base();
  expect(() => planReconciliation(base(), working, next(), { choices: { stale: RevisionChoice.Current } })).toThrow('stale');
  const pending = planReconciliation(base(), working, next());
  working.transaction(() => applySlidesEdits(working, [{ type: Edit.SetNotes, slide: 1, text: '后来补充' }]));
  expect(() => pending.apply()).toThrow('changed');
  expect(readSlides(working).slides[0].notes).toBe('后来补充');
  const part = slideRefs(working)[0].part;
  const ids = descendants(working.edit(part), 'p:cNvPr');
  ids[2].setAttribute('id', ids[1].getAttribute('id')!);
  expect(() => planReconciliation(base(), working, next())).toThrow('unambiguous');
});

test('repairs a single stale cache only after checking the named category, series and both prior values', () => {
  const pkg = base(), part = slideRefs(pkg)[2].part;
  const id = readSlides(pkg).slides[2].shapes.find(s => s.chart)!.id;
  const shape = findShape(slideTree(pkg.xml(part)), id);
  const chart = chartPart(pkg, part, shape)!;
  const series = descendants(pkg.edit(chart), 'c:ser')[1];
  const cell = el(descendants(el(series, 'c:val')!, 'c:pt')[3], 'c:v')!;
  cell.textContent = '999';
  expect(reviewSlides(pkg).checks.charts.status).toBe(ReviewStatus.Failed);
  expect(() => setChartValue(pkg, part, shape, 2, 4, 128, 999)).toThrow('disagree');
  const request = { slide: 3, shape: id, series: 2, point: 4, name: '实际', category: '11 月', unit: '万单',
    table: 'orders', key: '月份', row: '11 月', column: '实际', unitColumn: '单位' };
  const source = { format: TableFormat.Csv, bytes: Buffer.from('月份,实际,单位\n11 月,128,万单\n') };
  expect(() => planRepair(pkg, { ...request, category: '12 月' }, source)).toThrow('axis');
  const pending = planRepair(pkg, request, source);
  expect(pending.preview.previous).toMatchObject({ cache: 999, worksheet: 128 });
  cell.textContent = '991';
  expect(() => pending.apply()).toThrow('expected');
  const fresh = planRepair(pkg, request, source);
  fresh.apply();
  expect(readSlides(openPresentation(pkg.toBytes()))).toEqual(readSlides(base()));
});

test('checks each completed subtotal, each grand total and each explicit row difference exactly once', () => {
  const rows = [['分组', '实际', '目标', '差额（实际-目标）'], ['A', '5', '2', '3'], ['小计', '5', '2', '3'],
    ['B', '1', '3', '-2'], ['C', '2', '2', '0'], ['小计', '3', '5', '-2'], ['总计', '8', '7', '1']];
  expect(checkTableTotals(rows)).toEqual({ columns: 15, skipped: 0, mismatches: [] });
  rows[1][1] = '6';
  expect(checkTableTotals(rows).mismatches).toEqual([2, 4]);
});
