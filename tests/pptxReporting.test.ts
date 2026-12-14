import { expect, test } from 'vitest';

import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { ChartType, Kind, preparePlan } from '../scripts/pptx/plan';
import { TableFormat } from '../scripts/pptx/sources';
import { reviseMetric } from '../scripts/pptx/verify';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { planReconciliation } from '../src/renderer/services/office/slides/slidesReconcile';
import { descendants, el, remove } from '../src/renderer/services/office/slides/slidesXml';
import { MetricOp } from '../src/shared/pptCreation/metrics';

test('ranking uses unrounded values, moves the highlight with first place, and handles ties in table, heading and notes', async () => {
  const labels = ['东部', '北部', '南部', '西部', '东北', '西北', '华中', '西南'];
  const inputs = labels.map((_, i) => 'area' + i);
  const metrics = Object.fromEntries(labels.flatMap((label, i) => [
    [inputs[i], { label, unit: '万元', value: 90 - i }],
    ['rank' + i, { label: '第 ' + (i + 1) + ' 名', op: MetricOp.Ranked, inputs, position: i + 1 }],
  ]));
  const data = preparePlan({ title: '模拟区域复盘', metrics, pages: [
    { kind: Kind.Table, title: '{{rank0|leaders}}', notes: '{{rank0|leaders}}，以未取整的净额排序。',
      rows: [['名次', '区域', '净额（万元）'], ...labels.map((_, i) => ['{{rank' + i + '|place}}', '{{rank' + i + '|name}}', '{{rank' + i + '|fixed}}'])] },
    { kind: Kind.Chart, title: '各区域原始数据', chart: { type: ChartType.Bar, labels,
      series: [{ name: '净额', values: inputs.map(id => '{{' + id + '}}') }] } },
  ] });
  const deck = await createPresentation(data);
  const corrected = reviseMetric(deck.bytes, { key: 'area1', expectedValue: 89, value: 91 });
  const page = readSlides(openPresentation(corrected.bytes)).slides[0];
  expect(page.shapes.find(s => s.name === 'title')!.text).toBe('北部领先');
  expect(page.notes).toContain('北部领先');
  expect(page.shapes.find(s => s.table)!.table!.slice(1, 3)).toEqual([['1', '北部', '91.00'], ['2', '东部', '90.00']]);
  const tied = reviseMetric(corrected.bytes, { key: 'area0', expectedValue: 90, value: 91 });
  const equal = readSlides(openPresentation(tied.bytes)).slides[0];
  expect(equal.notes).toContain('东部、北部并列第一');
  expect(equal.shapes.find(s => s.table)!.table!.slice(1, 4).map(row => row[0])).toEqual(['并列 1', '并列 1', '3']);
});

test('fixed decimals can retain an exact converted input but cannot silently round away a later correction', async () => {
  const files = new Map([['prices', { format: TableFormat.Csv, bytes: Buffer.from('地区,支出,单位\n南,12000,元') }]]);
  const plan = preparePlan({ title: '费用', tables: { prices: { key: '地区', unitColumn: '单位' } },
    metrics: { net: { label: '支出', decimals: 2, unit: '万元', source: { table: 'prices', column: '支出', row: '南', convertFrom: '元' } } },
    pages: [{ kind: Kind.Table, title: '支出 {{net|fixed}} 万元', notes: '按万元展示。', rows: [['地区', '支出（万元）'], ['南', '{{net|fixed}}']] }],
  }, files);
  const { bytes } = await createPresentation(plan);
  const revised = reviseMetric(bytes, { key: 'net', expectedValue: 1.2, value: 1.3 });
  const slide = readSlides(openPresentation(revised.bytes)).slides[0];
  expect(slide.shapes.find(s => s.table)?.table?.[1][1]).toBe('1.30');
  expect(() => reviseMetric(revised.bytes, { key: 'net', expectedValue: 1.3, value: 1.391 })).toThrow();
});

test('blank cells require explicit handling, never become zero, and can be refreshed from a new sheet version', async () => {
  const generate = async (raw: string) => {
    const values = new Map([['data', { format: TableFormat.Csv, bytes: Buffer.from('地区,金额\n东,0\n西,' + raw) }]]);
    const metrics = Object.fromEntries(['东', '西'].map((label, i) => ['n' + i, {
      label, source: { table: 'data', column: '金额', row: label, allowMissing: true },
    }]));
    const plan = preparePlan({ title: '补报进度', tables: { data: { key: '地区' } }, metrics, pages: [
      { kind: Kind.Table, title: '已报区域', rows: [['地区', '金额'], ['东', '{{n0}}'], ['西', '{{n1}}']] },
    ] }, values);
    expect(Boolean(plan.origins[1].missing)).toBe(raw === '');
    return (await createPresentation(plan)).bytes;
  };
  const bytes = await generate(''), working = openPresentation(bytes);
  const read = () => readSlides(working).slides[0].shapes.find(s => s.table)!.table!;
  expect(read().slice(1)).toEqual([['东', '0'], ['西', '待补']]);
  const pending = planReconciliation(openPresentation(bytes), working, openPresentation(await generate('33')));
  expect(pending.preview.applying).toBe(1);
  pending.apply();
  expect(read().slice(1)).toEqual([['东', '0'], ['西', '33']]);
});

test('incompatible scope tags disable growth, and integer channel shares retain refunds and their common denominator', () => {
  const plan = preparePlan({ title: '净额口径', metrics: {
    a: { label: '渠道一', value: 23, basis: 'paid' }, b: { label: '渠道二', value: 11, basis: 'paid' },
    c: { label: '退款', value: -3, basis: 'paid' }, d: { label: '上期含待付', value: 30, basis: 'all' },
    sum: { label: '净额', op: MetricOp.Sum, inputs: ['a', 'b', 'c'] },
    growth: { label: '净额增长', op: MetricOp.Growth, inputs: ['sum', 'd'] },
    share: { label: '退款影响', op: MetricOp.Share, decimals: 0, inputs: ['c', 'sum'] },
  }, pages: [{ kind: Kind.Table, title: '统计范围变更，环比{{growth|trend}}',
    rows: [['项目', '金额'], ['当期一', '{{a}}'], ['当期二', '{{b}}'], ['退款', '{{c}}'], ['上期', '{{d}}']],
    notes: '退款计入分母，按净额 {{sum}} 计算。退款占比 {{share|percent}}，各项独立取整。' }] });
  expect(plan.format('{{sum}} / {{growth|trend}} / {{share|percent}}')).toBe('31 / 不可比 / -10%');
});

test('bar comparisons include zero across sign changes, preserve manual bounds and skip imported axes', async () => {
  const deck = await createPresentation(preparePlan({ title: '两笔收入',
    metrics: { a: { label: '甲', value: 10.6 }, b: { label: '乙', value: 10.8 } },
    pages: [{ kind: Kind.Chart, title: '本期收入', chart: { type: ChartType.Bar, labels: ['甲', '乙'],
      series: [{ name: '收入', values: ['{{a}}', '{{b}}'] }] } }],
  }));
  const view = (bytes: Uint8Array) => {
    const pkg = openPresentation(bytes);
    const chart = pkg.edit(pkg.parts.find(p => /^ppt\/charts\/chart\d+\.xml$/.test(p))!);
    const axis = descendants(chart, 'c:valAx')[0];
    const scaling = el(axis, 'c:scaling');
    return { pkg, axis, min: el(scaling, 'c:min'), max: el(scaling, 'c:max') };
  };
  const custom = view(deck.bytes);
  expect(custom.min?.getAttribute('val')).toBe('0');
  expect(custom.max).toBeUndefined();
  custom.min!.setAttribute('val', '9');
  expect(() => reviseMetric(custom.pkg.toBytes(), { key: 'a', expectedValue: 10.6, value: 8 })).toThrow('axis');
  const outside = view(deck.bytes);
  remove(el(outside.axis, 'c:extLst'));
  remove(outside.min);
  expect(view(reviseMetric(outside.pkg.toBytes(), { key: 'b', expectedValue: 10.8, value: 12 }).bytes).min).toBeUndefined();
  const mixed = reviseMetric(deck.bytes, { key: 'a', expectedValue: 10.6, value: -10.6 });
  expect(view(mixed.bytes)).toMatchObject({ min: undefined, max: undefined });
  const both = reviseMetric(mixed.bytes, { key: 'b', expectedValue: 10.8, value: -10.8 });
  expect(view(both.bytes).max?.getAttribute('val')).toBe('0');
  const one = reviseMetric(both.bytes, { key: 'a', expectedValue: -10.6, value: 0 });
  const zero = view(reviseMetric(one.bytes, { key: 'b', expectedValue: -10.8, value: 0 }).bytes);
  expect(zero.min?.getAttribute('val')).toBe('0');
  expect(zero.max).toBeUndefined();
});
