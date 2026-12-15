import PptxGenJS from 'pptxgenjs';
import { beforeAll, describe, expect, test } from 'vitest';

import { finalizeNewPresentation, openPresentation } from '../../../../../scripts/pptx/nativePackage';
import { SlidesEditType as Edit } from '../../../../shared/office/slides/slidesAgent';
import { MetricLanguage, MetricOp } from '../../../../shared/pptCreation/metrics';
import { readSlides } from './slidesAgentOperations';
import { slideRefs } from './slidesDeck';
import {
  dependentMetricKeys,
  extractEditedMetricNumber,
  findLinkedInputAtLocation,
} from './slidesInlineMetricPrompt';
import { bindMetric, writeSlideMetrics } from './slidesMetricBindings';

let bytes: Uint8Array;
let firstSlideId: number;
let secondSlideId: number;
let tableShapeId: string;
let titleShapeId: string;
let unrelatedShapeId: string;

beforeAll(async () => {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  const a = deck.addSlide();
  a.addText('11 月超过目标 8 万单', { x: 1, y: 0.5, w: 11, h: 1 });
  a.addChart(
    deck.ChartType.bar,
    [
      { name: '目标', labels: ['10月', '11月'], values: [100, 120] },
      { name: '实际', labels: ['10月', '11月'], values: [100, 128] },
    ],
    { x: 1, y: 1.5, w: 9, h: 4 },
  );
  a.addNotes('环比增长 28%');

  const b = deck.addSlide();
  b.addText('覆盖 128 家', { x: 1, y: 1, w: 5, h: 1 });
  b.addTable(
    [
      ['10月', '100', '100'],
      ['11月', '120', '128'],
      ['差额', '', '+8'],
    ].map(row => row.map(text => ({ text }))),
    { x: 1, y: 2, w: 10, h: 3, autoPage: false },
  );

  const pkg = finalizeNewPresentation(
    new Uint8Array((await deck.write({ outputType: 'arraybuffer' })) as ArrayBuffer),
  );
  const [first, second] = slideRefs(pkg);
  firstSlideId = first.id;
  secondSlideId = second.id;

  const [report, summary] = readSlides(pkg).slides;
  titleShapeId = report.shapes[0].id;
  unrelatedShapeId = summary.shapes[0].id;
  tableShapeId = summary.shapes[1].id;

  const chart = { type: Edit.SetChartValue, shape: report.shapes[1].id, slideId: first.id } as const;
  const table = { type: Edit.SetTableCell, shape: tableShapeId, slideId: second.id, column: 3 } as const;

  writeSlideMetrics(
    pkg,
    {
      language: MetricLanguage.Chinese,
      catalog: {
        previous: { label: '10 月', unit: '万单' },
        actual: { label: '11 月', unit: '万单' },
        goal: { label: '目标', unit: '万单' },
        gap: { label: '差额', unit: '万单', op: MetricOp.Difference, inputs: ['actual', 'goal'] },
        growth: { label: '环比', op: MetricOp.Growth, inputs: ['actual', 'previous'] },
      },
      targets: [
        bindMetric({ type: Edit.SetText, shape: titleShapeId, slideId: first.id }, '11 月{{gap|target}}'),
        bindMetric({ type: Edit.SetNotes, slideId: first.id }, '环比{{growth|trend}}'),
        bindMetric({ ...chart, series: 2, point: 1 }, '{{previous}}'),
        bindMetric({ ...chart, series: 1, point: 2 }, '{{goal}}'),
        bindMetric({ ...chart, series: 2, point: 2 }, '{{actual}}'),
        bindMetric({ ...table, row: 1 }, '{{previous}}'),
        bindMetric({ ...table, row: 2, column: 2 }, '{{goal}}'),
        bindMetric({ ...table, row: 2 }, '{{actual}}'),
        bindMetric({ ...table, row: 3 }, '{{gap|signed}}'),
      ],
    },
    readSlides(pkg),
  );

  bytes = pkg.toBytes();
});

describe('slidesInlineMetricPrompt', () => {
  test('walks transitive derived metrics in the catalog', () => {
    const affected = dependentMetricKeys(
      {
        a: { label: 'A' },
        b: { label: 'B' },
        sum: { label: 'Sum', op: MetricOp.Sum, inputs: ['a', 'b'] },
        diff: { label: 'Diff', op: MetricOp.Difference, inputs: ['sum', 'b'] },
      },
      'a',
    );
    expect([...affected].sort()).toEqual(['a', 'diff', 'sum']);
  });

  test('detects linked input table cell, ignores derived formula targets and unrelated numbers', () => {
    const pkg = openPresentation(bytes);
    const summary = readSlides(pkg);

    // Table cell (row 1, col 2 in 0-based) holds input metric `actual` (128)
    const found = findLinkedInputAtLocation(pkg, summary, {
      slideId: secondSlideId,
      shapeId: tableShapeId,
      cell: { row: 1, column: 2 },
    });
    expect(found).toMatchObject({
      key: 'actual',
      label: '11 月',
      unit: '万单',
      expectedValue: 128,
      prefix: '',
      suffix: '',
      otherTargetCount: 4, // title + notes + chart point + gap cell
      affectedSlides: 2,
    });

    // Derived formula cell (row 2, col 2 -> `gap`) should NOT trigger direct input prompt
    expect(
      findLinkedInputAtLocation(pkg, summary, {
        slideId: secondSlideId,
        shapeId: tableShapeId,
        cell: { row: 2, column: 2 },
      }),
    ).toBeUndefined();

    // Unrelated shape with identical number ("覆盖 128 家") must never match
    expect(
      findLinkedInputAtLocation(pkg, summary, {
        slideId: secondSlideId,
        shapeId: unrelatedShapeId,
      }),
    ).toBeUndefined();

    // Title containing derived `gap` must not match as an editable input
    expect(
      findLinkedInputAtLocation(pkg, summary, {
        slideId: firstSlideId,
        shapeId: titleShapeId,
      }),
    ).toBeUndefined();
  });

  test('extracts edited finite numeric values while preserving surrounding literals', () => {
    const target = {
      key: 'actual',
      label: '11 月',
      unit: '万单',
      expectedValue: 128,
      prefix: '实际 ',
      suffix: ' 万单',
      otherTargetCount: 4,
      affectedSlides: 2,
    };

    expect(extractEditedMetricNumber(target, '实际 112 万单')).toBe(112);
    expect(extractEditedMetricNumber(target, '实际 1,200.5 万单')).toBe(1200.5);
    expect(extractEditedMetricNumber(target, '实际 128 万单')).toBeUndefined();
    expect(extractEditedMetricNumber(target, '改了前缀 112 万单')).toBeUndefined();
    expect(extractEditedMetricNumber(target, '实际 abc 万单')).toBeUndefined();
  });
});
