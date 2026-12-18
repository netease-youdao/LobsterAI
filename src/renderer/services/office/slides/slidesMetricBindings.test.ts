import PptxGenJS from 'pptxgenjs';
import { beforeAll, expect, test } from 'vitest';

import { finalizeNewPresentation, openPresentation } from '../../../../../scripts/pptx/nativePackage';
import { SlidesEditType as Edit } from '../../../../shared/office/slides/slidesAgent';
import { MetricLanguage, MetricOp } from '../../../../shared/pptCreation/metrics';
import { applySlidesEdits, readSlides } from './slidesAgentOperations';
import { presentationPart, slideRefs } from './slidesDeck';
import { bindMetric, previewSlideMetrics, writeSlideMetrics } from './slidesMetricBindings';
import { descendants } from './slidesXml';

let bytes: Uint8Array;
const input = 'actual';
const request = (value: number, expectedValue = 128) => ({ type: Edit.SetMetric, metricKey: input, expectedValue, value });
beforeAll(async () => {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  const a = deck.addSlide();
  a.addText('11 月超过目标 8 万单', { x: 1, y: 0.5, w: 11, h: 1 });
  a.addChart(deck.ChartType.bar, [
    { name: '目标', labels: ['10月', '11月'], values: [100, 120] },
    { name: '实际', labels: ['10月', '11月'], values: [100, 128] },
  ], { x: 1, y: 1.5, w: 9, h: 4 });
  a.addNotes('环比增长 28%');
  const b = deck.addSlide();
  b.addText('覆盖 128 家', { x: 1, y: 1, w: 5, h: 1 });
  b.addTable([['10月', '100', '100'], ['11月', '120', '128'], ['差额', '', '+8']].map(row => row.map(text => ({ text }))),
    { x: 1, y: 2, w: 10, h: 3, autoPage: false });
  const pkg = finalizeNewPresentation(new Uint8Array(await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer));
  const [first, second] = slideRefs(pkg);
  const [report, summary] = readSlides(pkg).slides;
  const chart = { type: Edit.SetChartValue, shape: report.shapes[1].id, slideId: first.id } as const;
  const table = { type: Edit.SetTableCell, shape: summary.shapes[1].id, slideId: second.id, column: 3 } as const;
  writeSlideMetrics(pkg, {
    language: MetricLanguage.Chinese,
    catalog: {
      previous: { label: '10 月', unit: '万单' }, actual: { label: '11 月', unit: '万单' }, goal: { label: '目标', unit: '万单' },
      gap: { label: '差额', unit: '万单', op: MetricOp.Difference, inputs: [input, 'goal'] },
      growth: { label: '环比', op: MetricOp.Growth, inputs: [input, 'previous'] },
    },
    targets: [
      bindMetric({ type: Edit.SetText, shape: report.shapes[0].id, slideId: first.id }, '11 月{{gap|target}}'),
      bindMetric({ type: Edit.SetNotes, slideId: first.id }, '环比{{growth|trend}}'),
      bindMetric({ ...chart, series: 2, point: 1 }, '{{previous}}'),
      bindMetric({ ...chart, series: 1, point: 2 }, '{{goal}}'),
      bindMetric({ ...chart, series: 2, point: 2 }, '{{actual}}'),
      bindMetric({ ...table, row: 1 }, '{{previous}}'),
      bindMetric({ ...table, row: 2, column: 2 }, '{{goal}}'),
      bindMetric({ ...table, row: 2 }, '{{actual}}'),
      bindMetric({ ...table, row: 3 }, '{{gap|signed}}'),
    ],
  }, readSlides(pkg));
  bytes = pkg.toBytes();
});

test('reads from visible chart points, stores no second copy of business text, applies as one undo step', () => {
  const pkg = openPresentation(bytes);
  const baseline = readSlides(pkg);
  const manifest = new TextDecoder().decode(pkg.bytes(presentationPart(pkg)));
  expect(manifest).not.toContain('11 月超过目标');
  const preview = previewSlideMetrics(pkg, baseline, { key: input, expectedValue: 128, value: 112 });
  expect(preview?.changes).toHaveLength(5);
  expect(readSlides(pkg)).toEqual(baseline);
  const { change, result } = pkg.transaction(() => applySlidesEdits(pkg, [request(112)], [], true));
  expect(result.applied).toBe(5);
  const [first, second] = readSlides(openPresentation(pkg.toBytes())).slides;
  expect(first.shapes[0].text).toBe('11 月低于目标 8 万单');
  expect(first.notes).toBe('环比增长 12%');
  expect(first.shapes[1].chart![1].points[1].value).toBe(112);
  expect(second.shapes[1].table).toEqual([['10月', '100', '100'], ['11月', '120', '112'], ['差额', '', '-8']]);
  expect(second.shapes[0].text).toBe('覆盖 128 家');
  pkg.undo(change);
  expect(readSlides(pkg)).toEqual(baseline);
  pkg.redo(change);
  expect(readSlides(pkg).slides).toEqual([first, second]);
  expect(() => pkg.transaction(() => applySlidesEdits(pkg, [request(120)]))).toThrow('changed');
  pkg.transaction(() => applySlidesEdits(pkg, [request(120, 112)]));
  expect(readSlides(pkg).slides[0].shapes[0].text).toBe('11 月达到目标');
});

test('follows slide reorder and preserves user positions, refuses manual text conflicts and malformed links', () => {
  const pkg = openPresentation(bytes);
  const titleId = readSlides(pkg).slides[0].shapes[0].id;
  pkg.transaction(() => applySlidesEdits(pkg, [
    { type: Edit.SetBounds, slide: 1, shape: titleId, x: 96 }, { type: Edit.MoveSlide, slide: 1, position: 2 },
  ]));
  pkg.transaction(() => applySlidesEdits(pkg, [request(100)]));
  expect(readSlides(pkg).slides[1].shapes[0]).toMatchObject({ x: 96, text: '11 月低于目标 20 万单' });
  pkg.transaction(() => applySlidesEdits(pkg, [{ type: Edit.SetNotes, slide: 2, text: '手工备注' }]));
  const baseline = pkg.toBytes();
  expect(() => pkg.transaction(() => applySlidesEdits(pkg, [request(88, 100)]))).toThrow('changed');
  expect(pkg.toBytes()).toEqual(baseline);
  expect(() => pkg.transaction(() => applySlidesEdits(pkg, [request(88, 100), request(112, 88)]))).toThrow('alone');
  const node = descendants(pkg.edit(presentationPart(pkg)), 'p:ext')[0];
  node.textContent = '{}';
  expect(() => previewSlideMetrics(pkg, readSlides(pkg))).toThrow('Invalid');
});
