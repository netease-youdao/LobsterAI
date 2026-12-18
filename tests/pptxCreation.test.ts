import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { publishNew } from '../scripts/pptx/files';
import { layoutPage } from '../scripts/pptx/layout';
import { createPresentation, verifyContents } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { ChartType, Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { prioritySlides } from '../scripts/pptx/preview';
import { reviseImage } from '../scripts/pptx/reviseImage';
import { reviseMetric, testNativeEdits } from '../scripts/pptx/verify';
import { applySlidesEdits, readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { buildSlideChartOption } from '../src/renderer/services/office/slides/slidesChartRender';
import { formatChartNumber } from '../src/renderer/services/office/slides/slidesCharts';
import { slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { buildSlideView } from '../src/renderer/services/office/slides/slidesModel';
import { ReviewStatus } from '../src/renderer/services/office/slides/slidesReview';
import { descendants, el, remove } from '../src/renderer/services/office/slides/slidesXml';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';
import { MetricLanguage, MetricOp } from '../src/shared/pptCreation/metrics';
import { proposalFixtures, proposalPlan, reviewFixtures, reviewPlan } from './fixtures/pptNativePilot';

const image = (data: string) => ({ width: 8, height: 6, png: Buffer.from(data, 'base64') });
const a = image('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGPod5bCihgGUgIADgksQTLKuc0AAAAASUVORK5CYII=');
const b = image('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGNgClbDihgGUgIAu+AXETVUuHgAAAAASUVORK5CYII=');
const add = (numbers: number[]) => numbers.reduce((sum, n) => sum + n, 0);

for (const [i, fixture] of reviewFixtures.entries()) {
  test('new deck and corrected figures retain editable, sourced content for ' + fixture.area, async () => {
    const plan = preparePlan(reviewPlan(i));
    const first = await createPresentation(plan);
    expect(first.report).toMatchObject({ slideCount: 8, issueCount: 0, checks: {
      tables: { checked: 3 }, charts: { checked: 2 }, metrics: { checked: 42 },
    } });
    expect(prioritySlides(readSlides(openPresentation(first.bytes)))).toEqual([1, 3, 5]);
    expect(testNativeEdits(first.bytes)).toEqual({ text: 8, chart: 2, table: 1, picture: 0 });
    const updated = reviseMetric(first.bytes, { key: 'actual3', expectedValue: fixture.actual[3], value: fixture.corrected });
    expect(updated.changes).toHaveLength(20);
    const saved = openPresentation(updated.bytes);
    const { slides } = readSlides(saved);
    const total = add(fixture.actual.slice(0, 3)) + fixture.corrected;
    expect(slides[1].shapes.find(s => s.name === 'focus')?.text).toBe(String(total));
    expect(slides[2].shapes.find(s => s.chart)?.chart?.[1].points[3]).toMatchObject({ value: fixture.corrected });
    expect(slides[3].shapes.find(s => s.chart)?.chart?.[0].points[3]).toMatchObject({ value: fixture.corrected });
    expect(slides[4].shapes.find(s => s.table)?.table?.[5].slice(1, 3)).toEqual([String(add(fixture.goals)), String(total)]);
    expect(slides[5].shapes.find(s => s.name === 'focus')?.text).toBe(String(fixture.stores));
    expect(slides[7].notes).toContain('累计');
    expect(updated.report.checks.charts.status).toBe(ReviewStatus.Passed);
    if (!i) {
      expect(slides[1].shapes[0].text).toContain('低于目标 8 万单');
      expect(slides[3].notes).toContain('增长 12%');
      expect(slides[4].shapes[0].text).toContain('低于目标 22 万单');
      expect(slides[4].shapes.find(s => s.table)?.table?.[2][3]).toBe('-6');
      const view = buildSlideView(saved, slideRefs(saved)[3].part);
      const chart = view.shapes.find(s => s.chart)!.chart!;
      const option = buildSlideChartOption(chart, 808, 432, String);
      expect(option?.xAxis).toMatchObject({ boundaryGap: true });
      expect((option?.grid as { top: number }).top).toBeGreaterThan(30);
    }
  }, 15000);
}

for (const [i, fixture] of proposalFixtures.entries()) {
  test('replaces one picture and leaves other pages byte-identical for ' + fixture.title, async () => {
    const plan = preparePlan(proposalPlan(i));
    const first = await createPresentation(plan, new Map([...plan.assets].map(key => [key, a])));
    expect(first.report).toMatchObject({ slideCount: 6, issueCount: 0, checks: { tables: { status: ReviewStatus.NotApplicable } } });
    expect(prioritySlides(readSlides(openPresentation(first.bytes)))).toEqual([1, 2, 5]);
    expect(testNativeEdits(first.bytes)).toEqual({ text: 6, chart: 0, table: 1, picture: 3 });
    const updated = reviseImage(first.bytes, 4, b, '桌面立牌');
    const src = openPresentation(first.bytes), saved = openPresentation(updated.bytes);
    const changed = src.parts.filter(name => !Buffer.from(src.bytes(name)!).equals(saved.bytes(name)!));
    expect(changed).toHaveLength(2);
    expect(changed).toContain('ppt/slides/slide4.xml');
    expect(changed.filter(name => name.startsWith('ppt/media/'))).toHaveLength(1);
    expect(readSlides(saved)).toEqual(readSlides(src));
    expect(() => reviseImage(first.bytes, 3, b, '缺图')).toThrow('exactly one');
  }, 10000);
}

test('repeated swaps keep the original frame, centering uncut portraits without accepting a user crop', async () => {
  const plan = preparePlan(proposalPlan(0));
  const first = await createPresentation(plan, new Map([...plan.assets].map(key => [key, a])));
  const portrait = { width: 6, height: 8, png: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAYAAAAICAIAAABVpBlvAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVR4nGNgcFJBR4NBCACnoxMhLZe6GQAAAABJRU5ErkJggg==', 'base64') };
  const vertical = reviseImage(first.bytes, 4, portrait, '竖版');
  const source = openPresentation(first.bytes), changed = openPresentation(vertical.bytes);
  const part = slideRefs(changed)[3].part;
  const picture = buildSlideView(changed, part).shapes.find(s => s.image)!;
  expect(picture.image?.crop).toMatchObject({ l: -0.38889, r: -0.38889, t: 0, b: 0 });
  expect(readSlides(changed)).toEqual(readSlides(source));
  const restored = openPresentation(reviseImage(vertical.bytes, 4, b, '横版').bytes);
  expect(buildSlideView(restored, part).shapes.find(s => s.image)?.image?.crop).toBeUndefined();
  expect(readSlides(restored)).toEqual(readSlides(source));
  descendants(changed.edit(part), 'a:srcRect')[0].setAttribute('l', '1000');
  expect(() => reviseImage(changed.toBytes(), 4, b, '横版')).toThrow('Unsupported');
});

test('reopens, preserves styles outside changed values, and respects both equality thresholds', async () => {
  const { bytes } = await createPresentation(preparePlan(reviewPlan()));
  const pkg = openPresentation(bytes);
  const title = readSlides(pkg).slides[1].shapes[0];
  pkg.transaction(() => applySlidesEdits(pkg, [
    { type: Edit.SetBounds, slide: 2, shape: title.id, x: 52 },
    { type: Edit.FormatText, slide: 2, shape: title.id, find: '11 月', color: '#B00020' },
  ]));
  let working = pkg.toBytes(), expectedValue = 128;
  for (const value of [112, 119, 120, 121, 133, 134, 135, 100, 80, 0, 150]) {
    const next = reviseMetric(working, { key: 'actual3', expectedValue, value });
    const saved = openPresentation(next.bytes);
    const slides = readSlides(saved).slides;
    const phrase = (threshold: number) => value === threshold ? '达到目标' : value > threshold ? '超过目标' : '低于目标';
    expect(slides[1].shapes[0].text).toContain(phrase(120));
    expect(slides[1].shapes[0].x).toBe(52);
    expect(slides[4].shapes[0].text).toContain(phrase(134));
    expect(slides[3].notes).toContain(value === 100 ? '持平' : value > 100 ? '增长' : '下降');
    const xml = saved.xml(slideRefs(saved)[1].part);
    const runs = descendants(xml, 'a:r');
    const month = runs.find(r => el(r, 'a:t')?.textContent === '11 月');
    expect(el(month, 'a:rPr', 'a:solidFill', 'a:srgbClr')?.getAttribute('val')).toBe('B00020');
    expect(runs.filter(r => el(r, 'a:rPr', 'a:solidFill', 'a:srgbClr')?.getAttribute('val') === 'B00020')).toHaveLength(1);
    working = next.bytes;
    expectedValue = value;
  }
}, 25000);

test('keeps one unit per chart, label precision and distinct ticks without rounding workbook values', async () => {
  const costs = { label: '支出', unit: '万元', decimals: 4, value: 1.21 };
  const chart = { type: ChartType.Bar, unit: '万元', decimals: 2, labels: ['上期', '本期'],
    series: [{ name: '支出', values: ['{{prior}}', '{{total}}'] }] };
  const plan = { title: '支出', metrics: { prior: costs, now: { ...costs, value: 1.365 },
    total: { label: '合计', op: MetricOp.Sum, inputs: ['now'] } },
    pages: [{ kind: Kind.Chart, title: '两个期间', chart, focus: '{{now}}' }] };
  const { bytes } = await createPresentation(preparePlan(plan));
  const edited = reviseMetric(bytes, { key: 'now', expectedValue: 1.365, value: 1.2345 });
  const saved = openPresentation(edited.bytes);
  const result = buildSlideView(saved, slideRefs(saved)[0].part).shapes.find(s => s.chart)!.chart!;
  expect(result.valueAxis?.title?.text).toBe(chart.unit);
  const option = buildSlideChartOption(result, 1120, 432, String);
  expect((option?.grid as { left: number }).left).toBeGreaterThan(50);
  expect(formatChartNumber(1.2, result.valueAxis?.formatCode)).toBe('1.20');
  expect(formatChartNumber(0.005, result.valueAxis?.formatCode)).toBe('0.005');
  expect(result.plots[0].series[0].labels?.formatCode).toBe('0.00');
  expect(readSlides(saved).slides[0].shapes.find(s => s.chart)?.chart?.[0].points[1].value).toBe(1.2345);
  expect(edited.report.checks.charts.status).toBe(ReviewStatus.Passed);
  const badUnit = { ...costs, unit: '元' };
  expect(() => preparePlan({ ...plan, metrics: { ...plan.metrics, now: badUnit } })).toThrow('chart units');
  expect(() => preparePlan({ ...plan, metrics: { ...plan.metrics, now: badUnit, prior: badUnit } })).toThrow('chart units');
});

test('checks expected native objects and rejects unsafe plans and excess copy', async () => {
  const plan = preparePlan(reviewPlan());
  const { bytes } = await createPresentation(plan);
  const pkg = openPresentation(bytes);
  const frames = plan.pages.map((_, i) => layoutPage(plan, i, new Map()));
  remove(descendants(pkg.edit(slideRefs(pkg)[2].part), 'p:graphicFrame')[0]);
  expect(() => verifyContents(pkg, plan, frames)).toThrow('slide 3');
  expect(() => preparePlan({ ...reviewPlan(), url: 'file:///not-a-deck' })).toThrow('Invalid plan');
  expect(() => preparePlan({ ...proposalPlan(), pages: [{ kind: Kind.Photo, title: 'X', image: { asset: '../outside', alt: 'X' } }] })).toThrow();
  expect(() => preparePlan({ ...reviewPlan(), metrics: {} })).toThrow('Unknown metric');
  expect(() => preparePlan({ title: 'X', pages: [{ kind: Kind.Cover, title: 'X' }], metrics: { a: { value: 2, label: 'a' } } })).toThrow('exact');
  expect(() => preparePlan({ title: 'X', pages: [{ kind: Kind.Chart, title: 'X',
    chart: { type: ChartType.Bar, labels: ['A', 'B'], series: [{ name: 'S', values: [1, 2, 3] }] } }] })).toThrow();
  expect(() => preparePlan({ title: 'X', pages: [{ kind: Kind.Table, title: 'X', rows: [['A', 'B'], ['1', '2', '3']] }] })).toThrow();
  await expect(createPresentation(preparePlan(proposalPlan()))).rejects.toThrow('authorized');
  await expect(createPresentation(preparePlan({ title: 'X', pages: [{ kind: Kind.Section, title: '拥挤'.repeat(100) }] }))).rejects.toThrow('Slide 1');
  await expect(createPresentation(preparePlan({ title: 'X', pages: [
    { kind: Kind.Table, title: 'X', rows: [['Item', 'N'], ['A', '2'], ['Total', '900']] },
  ] }))).rejects.toThrow('tables');
});

test('the bundled skill example executes, supports lesson layouts and publishes without overwriting', async () => {
  const example = await readFile('SKILLs/pptx/native.md', 'utf8');
  const plan = preparePlan(JSON.parse(/```json\n([\s\S]+?)\n```/.exec(example)![1]));
  expect((await createPresentation(plan)).report.issueCount).toBe(0);
  const items = [{ title: 'Design', body: 'Choose a question.' }, { title: 'Check', body: 'Verify the answer.' }];
  const lesson = preparePlan({ title: 'A lesson', theme: Theme.Lesson, language: MetricLanguage.English,
    pages: [{ kind: Kind.Section, title: 'Getting started' }, ...[Kind.Timeline, Kind.Structure].map(kind => ({ kind, items, title: 'Questions' }))] });
  const { bytes } = await createPresentation(lesson);
  const dir = await mkdtemp(join(tmpdir(), 'ppt-publish-'));
  try {
    const output = join(dir, 'draft.pptx');
    const results = await Promise.allSettled([publishNew(output, bytes), publishNew(output, bytes)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    await expect(publishNew(output, Uint8Array.of(1, 2))).rejects.toThrow();
    expect(await readFile(output)).toEqual(Buffer.from(bytes));
    expect(await readdir(dir)).toEqual(['draft.pptx']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a title edit on slide four and a table move on slide seven leave every other property intact', async () => {
  const input = reviewPlan();
  input.pages[3].title = '核对四个月订单的变化幅度，再决定下一轮经营复盘需要补充的资料';
  input.pages.splice(6, 0, ...input.pages.splice(4, 1));
  const { bytes } = await createPresentation(preparePlan(input));
  const pkg = openPresentation(bytes);
  const expected = readSlides(pkg);
  const title = expected.slides[3].shapes.find(item => item.name === 'title')!;
  const table = expected.slides[6].shapes.find(item => item.table)!;
  title.text = '先核对订单变化';
  table.x = 80;
  const edits = [
    { type: Edit.SetText, shape: title.id, slide: 4, text: title.text },
    { type: Edit.SetBounds, shape: table.id, slide: 7, x: table.x },
  ];
  expect(() => pkg.transaction(() => applySlidesEdits(pkg, edits, [], true))).toThrow('Layout');
  const { change } = pkg.transaction(() => applySlidesEdits(pkg, edits));
  expect(readSlides(openPresentation(pkg.toBytes()))).toEqual(expected);
  const updated = reviseMetric(pkg.toBytes(), { key: 'actual3', expectedValue: 128, value: 112 });
  const reread = readSlides(openPresentation(updated.bytes));
  expect(reread.slides[6].shapes.find(item => item.table)).toMatchObject({ x: 80 });
  expect(reread.slides[3].shapes.find(item => item.name === 'title')?.text).toBe(title.text);
  pkg.undo(change);
  expect(readSlides(pkg)).toEqual(readSlides(openPresentation(bytes)));
});
