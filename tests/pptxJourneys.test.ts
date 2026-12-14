import { expect, test } from 'vitest';

import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, Mode, preparePlan } from '../scripts/pptx/plan';
import { TableFormat } from '../scripts/pptx/sources';
import { reviseMetric } from '../scripts/pptx/verify';
import { applySlidesEdits, readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { planReconciliation } from '../src/renderer/services/office/slides/slidesReconcile';
import { reviewSlides, ReviewStatus } from '../src/renderer/services/office/slides/slidesReview';
import { SlidesEditType as Edit } from '../src/shared/office/slides/slidesAgent';
import { MetricOp } from '../src/shared/pptCreation/metrics';
import { lessonPlan, minutes, purchasePlan, quotes } from './fixtures/pptStudio';

const prepare = (required: boolean, mode: Mode = Mode.Talk) => preparePlan(purchasePlan(required, mode),
  new Map([['offers', { format: TableFormat.Csv, bytes: quotes }]]), undefined, new Map([['terms', minutes]]));
const read = (bytes: Uint8Array) => readSlides(openPresentation(bytes)).slides;

test('including the mandatory service reverses the cost comparison and preserves selected manual changes', async () => {
  const before = prepare(false);
  const after = prepare(true);
  expect(before.origins).toHaveLength(6);
  expect(before.origins.every(o => !!o.conversion)).toBe(true);
  expect(after.coverage.occurrences.map(c => c.id)).toEqual(['coverage', 'risk']);
  const a = await createPresentation(before), c = await createPresentation(after);
  const b = openPresentation(a.bytes);
  const original = readSlides(b).slides;
  expect(original).toHaveLength(6);
  expect(original[1].notes).toContain('甲方案 9.5 万元，预算结余 1.3 万元');
  const selected = original[4].shapes.find(shape => shape.name === 'title')!;
  const x = selected.x! + 1;
  b.transaction(() => applySlidesEdits(b, [{ type: Edit.SetBounds, slide: 5, shape: selected.id, x }]));
  const next = planReconciliation(openPresentation(a.bytes), b, openPresentation(c.bytes));
  expect(next.preview.conflicts).toBe(0);
  next.apply();
  const saved = openPresentation(b.toBytes());
  const slides = readSlides(saved).slides;
  expect(slides[1].notes).toContain('甲方案 10.9 万元，超出预算 0.1 万元');
  expect(slides[1].notes).toContain('乙方案 10.6 万元，预算结余 0.2 万元');
  expect(slides[2].shapes.find(s => s.table)?.table).toContainEqual(['年度支出', '10.90', '10.60']);
  expect(slides[4].shapes.find(s => s.id === selected.id)?.x).toBe(x);
  expect(slides[3]).toEqual(original[3]);
  for (const name of ['metrics', 'charts'] as const) expect(reviewSlides(saved).checks[name].status).toBe(ReviewStatus.Passed);
  const final = reviseMetric(saved.toBytes(), { key: 'ax3', expectedValue: 1.4, value: 1.3 });
  expect(read(final.bytes)[1].notes).toContain('恰好用完预算');
});

test('a reading copy retains the quoted scope, line references and unrounded inputs', async () => {
  const talk = prepare(true), reading = prepare(true, Mode.Read);
  expect(reading.raw).toEqual(talk.raw);
  expect(reading.coverage).toEqual(talk.coverage);
  const pages = read((await createPresentation(reading)).bytes);
  expect(pages[0].shapes.find(s => s.name === 'title')?.text).toContain('要列入采购吗');
  expect(pages[2].shapes.find(s => s.name === 'body')?.text).toContain('原值除以一万');
  expect(pages[3].notes).toContain('询价记录 第3行');
  expect(pages[3].shapes.some(s => s.text?.includes('未约定'))).toBe(true);
});

test('an example changes the answer and teaching notes together while preserving the exercise prompt', async () => {
  const original = await createPresentation(preparePlan(lessonPlan()));
  const next = reviseMetric(original.bytes, { key: 'out', expectedValue: 8, value: 12 });
  const slides = read(next.bytes);
  expect(slides[1].notes).toContain('停顿十秒再翻页。期末在借 31 册');
  expect(slides[1].shapes.some(s => s.text?.includes('31'))).toBe(false);
  expect(slides[2].shapes.find(s => s.name === 'focus')?.text).toBe('31');
  expect(slides[2].shapes.find(s => s.name === 'body')?.text).toContain('24 + 12 − 5 = 31');
  expect(slides.slice(3)).toEqual(read(original.bytes).slice(3));
});

test('the same long register breaks at different capacities with no lost rows, sources or notes', async () => {
  const header = ['馆区', '借阅台', '标签'];
  const rows = Array.from({ length: 15 }, (_, i) => ['第' + (i + 1) + '分馆', String(i + 1), 'Desk ' + (i + 1)]);
  const notes = '逐一核对标签。';
  for (const [mode, maxRows, count] of [[Mode.Talk, 5, 3], [Mode.Read, 8, 2]] as const) {
    const input = { title: '借阅台清单', mode, pagination: { allowSplit: true, maxRows },
      pages: [{ kind: Kind.Table, title: '馆区登记', rows: [header, ...rows], source: '模拟登记表', notes }] };
    const slides = read((await createPresentation(preparePlan(input))).bytes);
    expect(slides).toHaveLength(count);
    const actual = slides.flatMap(slide => {
      const table = slide.shapes.find(s => s.table)!.table!;
      expect(table[0]).toEqual(header);
      expect(slide.notes).toBe(notes);
      expect(slide.shapes.find(s => s.name === 'source')?.text).toBe('模拟登记表');
      return table.slice(1);
    });
    expect(actual).toEqual(rows);
  }
});

test('explicit periods and quoted tax rates stay editable across a tie and a reversal', async () => {
  const unit = '元';
  const plan = preparePlan({ title: '年度报价核对', metrics: {
    quarterly: { label: '乙每季', unit, value: 24000 }, count: { label: '期数', value: 4 },
    tax: { label: '报价税率', unit: '%', value: 6 }, extra: { label: '上门服务', unit, value: 6000 },
    before: { label: '乙全年未税', unit, op: MetricOp.Scale, inputs: ['quarterly', 'count'] },
    surcharge: { label: '税额', unit, op: MetricOp.Scale, inputs: ['before', 'tax'] },
    first: { label: '甲', unit, value: 114400 }, second: { label: '乙', unit, op: MetricOp.Sum, inputs: ['before', 'surcharge', 'extra'] },
    delta: { label: '甲减乙', unit, op: MetricOp.Difference, inputs: ['first', 'second'] },
  }, pages: [
    { kind: Kind.Table, title: '{{delta|comparison}}', rows: [['每季（元）', '季数', '税率（%）', '上门（元）'],
      ['{{quarterly}}', '{{count}}', '{{tax}}', '{{extra}}']], notes: '两份模拟报价都已计税，{{delta|comparison}}。' },
    { kind: Kind.Table, title: '年度含税价', rows: [['报价', '合计（元）'], ['甲', '{{first}}'], ['乙', '{{second}}']] },
  ] });
  let { bytes } = await createPresentation(plan);
  const amounts: [number, number, string][] = [[6000, 107760, '甲比乙高 6640 元'], [12640, 114400, '甲与乙持平'], [14000, 115760, '甲比乙低 1360 元']];
  for (const [i, [value, total, comparison]] of amounts.entries()) {
    if (i) bytes = reviseMetric(bytes, { key: 'extra', expectedValue: amounts[i - 1][0], value }).bytes;
    const pages = read(bytes);
    expect(pages[0].shapes.find(s => s.name === 'title')?.text).toBe(comparison);
    expect(pages[0].notes).toContain(comparison);
    expect(pages[1].shapes.find(s => s.table)?.table?.[2][1]).toBe(String(total));
  }
});
