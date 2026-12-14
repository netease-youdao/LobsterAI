import { beforeAll, expect, test } from 'vitest';

import { createPresentation } from '../scripts/pptx/nativeDeck';
import { nodeXml, openPresentation } from '../scripts/pptx/nativePackage';
import { preparePlan } from '../scripts/pptx/plan';
import { restoreLinks } from '../scripts/pptx/relink';
import { reviseMetric } from '../scripts/pptx/verify';
import { applySlidesEdits, readSlides, slideSelection } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { buildSlideChartOption } from '../src/renderer/services/office/slides/slidesChartRender';
import { duplicateSlide, presentationPart, slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { buildSlideView } from '../src/renderer/services/office/slides/slidesModel';
import { RelType, SlidesPackage } from '../src/renderer/services/office/slides/slidesPackage';
import {
  blocksLinkedUpdate, checkTableTotals, ReviewCode, reviewSlides, ReviewStatus,
} from '../src/renderer/services/office/slides/slidesReview';
import { descendants, el, elements, ensure, remove } from '../src/renderer/services/office/slides/slidesXml';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';
import { reviewPlan } from './fixtures/pptNativePilot';

let bytes: Uint8Array;
let chart: string;
const update = { key: 'actual3', expectedValue: 128, value: 112 };

beforeAll(async () => {
  bytes = (await createPresentation(preparePlan(reviewPlan()))).bytes;
  const pkg = openPresentation(bytes);
  const charts = pkg.relationships(slideRefs(pkg)[2].part).filter(link => link.type === RelType.Chart);
  expect(charts).toHaveLength(1);
  chart = charts[0].target;
});

test('reports exactly which totals were checked without summing percentages, prices or subtotals', () => {
  expect(checkTableTotals([
    ['月', '数量', '收入', '客单价', '增长率', 'Rate', '含税（％）'],
    ['10', '1,202', '+8', '2', '27', '44', '30%'],
    ['11', '24', '−12', '4', '25', '25', '25%'],
    ['合计', '1226', '+4', '3', '26', '30', '29%'],
  ])).toEqual({ columns: 2, mismatches: [3], skipped: 4 });
  expect(checkTableTotals([['Zone', 'Value'], ['A', '0.3'], ['B', '0.3'], ['Total', '0.7']]).mismatches).toEqual([]);
  expect(checkTableTotals([['Key', 'Value'], ['A', '3'], ['Subtotal', '3'], ['Total', '3']]).skipped).toBe(1);
  expect(checkTableTotals([['Key', 'Value'], ['A', '3']]).columns).toBe(0);
});

test('selection stays bounded even for hostile or malformed overlong ranges', () => {
  expect(slideSelection('0-9999999999999999999999,2', 3)).toEqual([0, 1, 2]);
  expect(slideSelection('9'.repeat(480), 1)).toEqual([]);
});

test('reports shared periods, series, cache values and point counts changed independently of the workbook', () => {
  const controls = openPresentation(bytes);
  expect(blocksLinkedUpdate(reviewSlides(controls))).toBe(false);
  for (const tag of ['c:cat', 'c:tx', 'c:val', 'c:ptCount']) {
    const pkg = openPresentation(bytes);
    const series = descendants(pkg.edit(chart), 'c:ser')[0];
    if (tag === 'c:ptCount') descendants(el(series, 'c:val')!, tag)[0].setAttribute('val', '2');
    else descendants(el(series, tag)!, 'c:v')[0].textContent = '9999';
    const report = reviewSlides(pkg, update);
    expect(report.checks.charts.status).toBe(ReviewStatus.Failed);
    expect(report.issues).toContainEqual(expect.objectContaining({ slide: 3, code: ReviewCode.StaleChart }));
    expect(blocksLinkedUpdate(report)).toBe(true);
    expect(() => reviseMetric(pkg.toBytes(), update)).toThrow();
  }
});

test('missing and unreadable backing data is never certified as checked', () => {
  const pkg = openPresentation(bytes);
  const file = pkg.parts.find(name => name.endsWith('.xlsx'))!;
  pkg.delete(file);
  const report = reviewSlides(pkg);
  expect(report.checks.structure.status).toBe(ReviewStatus.Failed);
  expect(report.checks.charts).toMatchObject({ checked: 1, total: 2, status: ReviewStatus.Unchecked });
  expect(blocksLinkedUpdate(report)).toBe(true);
  const broken = openPresentation(bytes);
  broken.delete(chart);
  expect(reviewSlides(broken).issues).toContainEqual(expect.objectContaining({ code: ReviewCode.MissingObject, slide: 3 }));
  expect(() => openPresentation(bytes.slice(0, 80))).toThrow();
});

test('recognizes overwritten axes and removed extension data even after an external save', () => {
  const pkg = openPresentation(bytes);
  const table = pkg.edit('ppt/slides/slide5.xml');
  descendants(table, 'a:tc').find(c => el(c, 'a:txBody', 'a:p', 'a:r', 'a:t')?.textContent === '11 月')!
    .getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 't')[0].textContent = '12 月';
  const report = reviewSlides(pkg);
  expect(report.checks.metrics.status).toBe(ReviewStatus.Review);
  expect(report.metrics).toBeUndefined();
  expect(blocksLinkedUpdate(report)).toBe(true);
  remove(el(pkg.edit(presentationPart(pkg)).documentElement, 'p:extLst')!);
  expect(reviewSlides(pkg).checks.metrics.status).toBe(ReviewStatus.NotApplicable);
  expect(() => reviseMetric(pkg.toBytes(), update)).toThrow('No linked changes');
});

test('finds missing declarations, overlapping text, out of bounds content and low contrast without modifying the deck', () => {
  const pkg = openPresentation(bytes);
  const types = pkg.edit('[Content_Types].xml');
  const entry = descendants(types, 'ct:Override')[0].cloneNode(true) as Element;
  entry.setAttribute('PartName', '/ppt/slideMasters/missing.xml');
  types.documentElement.appendChild(entry);
  const page = pkg.edit('ppt/slides/slide1.xml');
  const [one, two, three] = descendants(page, 'p:sp');
  const at = (node: Element) => el(node, 'p:spPr', 'a:xfrm', 'a:off')!;
  for (const axis of ['x', 'y']) at(one).setAttribute(axis, at(two).getAttribute(axis)!);
  at(three).setAttribute('x', '-127000');
  descendants(el(two, 'p:txBody')!, 'a:srgbClr')[0].setAttribute('val', '102E37');
  const before = readSlides(pkg);
  const report = reviewSlides(pkg);
  expect(report.issues.map(i => i.code)).toEqual(expect.arrayContaining([
    ReviewCode.MissingPart, ReviewCode.Outside, ReviewCode.Overlap, ReviewCode.Contrast,
  ]));
  expect(readSlides(pkg)).toEqual(before);
});

test('both exported chart workbooks use valid ranges and two declared axes, and a malformed range is reported without repair', () => {
  const pkg = openPresentation(bytes);
  const books = pkg.parts.filter(name => name.endsWith('.xlsx'));
  expect(books).toHaveLength(2);
  for (const name of books) {
    const book = SlidesPackage.open(pkg.bytes(name)!, nodeXml);
    const table = 'xl/tables/table1.xml';
    const range = el(book.xml('xl/worksheets/sheet1.xml').documentElement, 's:dimension')!.getAttribute('ref')!;
    expect(book.xml(table).documentElement.getAttribute('ref')).toBe(range);
    const styles = book.xml('xl/styles.xml').documentElement;
    expect(el(styles, 's:cellXfs', 's:xf')?.getAttribute('xfId')).toBe('0');
    expect(el(styles, 's:cellStyleXfs', 's:xf')?.getAttribute('numFmtId')).toBe('0');
    expect(el(styles, 's:cellStyles', 's:cellStyle')?.getAttribute('builtinId')).toBe('0');
    book.edit(table).documentElement.setAttribute('ref', range + "'");
    pkg.put(name, book.toBytes());
  }
  for (const name of pkg.parts.filter(f => /^ppt\/charts\/chart\d+\.xml$/.test(f))) {
    const [cat, value, a, b] = descendants(pkg.xml(name), 'c:axId').map(node => node.getAttribute('val'));
    expect(descendants(pkg.xml(name), 'c:axId')).toHaveLength(4);
    expect(new Set([cat, value])).toEqual(new Set([a, b]));
  }
  const before = pkg.toBytes();
  const report = reviewSlides(pkg);
  expect(report.issues.filter(i => i.code === ReviewCode.ChartRange).map(i => i.slide)).toEqual([3, 4]);
  expect(report.checks.charts.status).toBe(ReviewStatus.Failed);
  expect(pkg.toBytes()).toEqual(before);
});

function externalCopy() {
  const pkg = openPresentation(bytes);
  remove(el(pkg.edit(presentationPart(pkg)).documentElement, 'p:extLst')!);
  return pkg;
}

test('restores lost links to a new copy after an unlinked cover was inserted and shape IDs changed', () => {
  const alt = externalCopy();
  const nodes = descendants(alt.edit('ppt/slides/slide2.xml'), 'p:cNvPr');
  nodes.forEach((node, i) => node.setAttribute('id', String(86 + i)));
  const table = readSlides(alt).slides[4].shapes.find(s => s.table)!;
  alt.transaction(() => applySlidesEdits(alt, [
    { type: Edit.SetBounds, slide: 5, shape: table.id, x: 72 },
    { type: Edit.SetTableCell, slide: 5, shape: table.id, row: 1, column: 1, text: '外部核对' },
  ]));
  duplicateSlide(alt, 0);
  const before = alt.toBytes();
  const repaired = restoreLinks(bytes, before);
  expect(alt.toBytes()).toEqual(before);
  expect(repaired.report.metrics?.targets).toBe(42);
  expect(repaired.restored.every(item => item.from + 1 === item.to)).toBe(true);
  expect(readSlides(openPresentation(repaired.bytes))).toEqual(readSlides(alt));
  const revision = reviseMetric(repaired.bytes, update);
  expect(revision.changes).toHaveLength(20);
  const final = readSlides(openPresentation(revision.bytes));
  expect(final.slides[2].shapes.find(s => s.name === 'focus')?.text).toBe('388');
  const saved = final.slides[5].shapes.find(s => s.table)!;
  expect(saved.x).toBe(72);
  expect(saved.table?.[0][0]).toBe('外部核对');
  expect(saved.table?.[4][2]).toBe('112');
});

test('does not restore links across changes of period, conflicting edits, ambiguous pages or existing metadata', () => {
  expect(() => restoreLinks(bytes, bytes)).toThrow('unlinked');
  const copy = externalCopy();
  duplicateSlide(copy, 1);
  expect(() => restoreLinks(bytes, copy.toBytes())).toThrow('uniquely');
  for (const text of ['12 月', '112']) {
    const other = externalCopy();
    descendants(other.edit('ppt/slides/slide5.xml'), 'a:t').find(t => t.textContent === (text === '112' ? '128' : '11 月'))!
      .textContent = text;
    expect(() => restoreLinks(bytes, other.toBytes())).toThrow();
  }
  const manual = externalCopy();
  manual.transaction(() => applySlidesEdits(manual, [{ type: Edit.SetNotes, slide: 3, text: '请保留手工修改' }]));
  expect(() => restoreLinks(bytes, manual.toBytes())).toThrow('uniquely');
});

test('matches compressed text boxes only when they retain their original anchor', () => {
  const source = externalCopy();
  const body = readSlides(source).slides[1].shapes.find(s => s.name === 'body')!;
  const resized = { type: Edit.SetBounds, shape: body.id, slide: 2, height: 72, y: body.y! + (body.height! - 72) / 2 };
  source.transaction(() => applySlidesEdits(source, [resized]));
  expect(restoreLinks(bytes, source.toBytes()).report.metrics?.targets).toBe(42);
  source.transaction(() => applySlidesEdits(source, [{ ...resized, y: resized.y + 45 }]));
  expect(() => restoreLinks(bytes, source.toBytes())).toThrow('uniquely');
});

test('respects auto-sized single spacing, explicit line heights and manual bottom legends', () => {
  const pkg = externalCopy();
  const part = 'ppt/slides/slide3.xml';
  const heading = descendants(pkg.edit(part), 'p:sp').find(node => el(node, 'p:nvSpPr', 'p:cNvPr')?.getAttribute('name') === 'title')!;
  const props = el(heading, 'p:txBody', 'a:bodyPr')!;
  for (const child of elements(props)) remove(child);
  ensure(props, 'a:spAutoFit');
  const para = ensure(el(heading, 'p:txBody', 'a:p')!, 'a:pPr');
  const spacing = ensure(para, 'a:lnSpc');
  for (const child of elements(spacing)) remove(child);
  const percent = ensure(spacing, 'a:spcPct');
  percent.setAttribute('val', '100000');
  const legend = descendants(pkg.edit(chart), 'c:legend')[0];
  ensure(legend, 'c:overlay').setAttribute('val', '1');
  ensure(ensure(legend, 'c:layout'), 'c:manualLayout');
  const view = buildSlideView(pkg, part);
  const actual = view.shapes.find(s => s.chart)!.chart!;
  expect(actual.legend).toMatchObject({ manualLayout: true, overlay: true, position: 'b' });
  expect(buildSlideChartOption(actual, 780, 460, String)).toMatchObject({ grid: { bottom: 34 } });
  const height = () => buildSlideView(pkg, part).shapes.find(s => s.name === 'title')?.text?.paragraphs[0].lineHeight;
  expect(height()).toMatchObject({ useFontMetrics: true });
  percent.setAttribute('val', '150000');
  expect(height()).not.toHaveProperty('useFontMetrics');
  remove(percent);
  ensure(spacing, 'a:spcPts').setAttribute('val', '2400');
  expect(height()).toEqual({ px: 32 });
});

test('never copies unknown metadata into a relinked document', () => {
  const original = openPresentation(bytes);
  const links = elements(el(original.edit(presentationPart(original)).documentElement, 'p:extLst', 'p:ext'))[0];
  const saved = links.textContent!;
  const plan = JSON.parse(saved);
  for (const node of [plan, plan.catalog.actual3, plan.targets[0], plan.targets[0].spans[0]]) {
    node.extra = 'unrelated value';
    links.textContent = JSON.stringify(plan);
    expect(() => restoreLinks(original.toBytes(), externalCopy().toBytes())).toThrow('Invalid presentation metric');
    delete node.extra;
  }
});
