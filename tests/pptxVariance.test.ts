import { expect, test } from 'vitest';

import { requireDelivery } from '../scripts/pptx/delivery';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { preparePlan } from '../scripts/pptx/plan';
import { expandRecipe, Recipe } from '../scripts/pptx/recipes';
import { TableFormat } from '../scripts/pptx/sources';
import { reviseMetric, testNativeEdits } from '../scripts/pptx/verify';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';

const recipe = {
  recipe: Recipe.Variance, title: '南仓出库复盘', audience: '仓储组', decision: '先核对哪个月的装车单？',
  metric: '出库量', unit: '箱', periods: ['一月', '二月', '三月'], credit: '出库月报 · 南仓', limits: '延迟原因待核实',
  source: { key: '月份', actual: '出库', target: '计划', filter: { 仓库: '南仓' },
    snapshot: { column: '车数', label: '车辆', unit: '辆' } },
  actions: [{ title: '出库员', body: '导出装车单。' }, { title: '库管', body: '对照出库记录逐笔复核。' }],
  closing: '请两位在明早交接时带来核对结果。',
};
const csv = '仓库,月份,出库,计划,车数\n南仓,三月,150,120,19\n北仓,二月,130,170,45\n南仓,一月,80,100,18\n南仓,二月,100,100,19';
const data = new Map([['data', { format: TableFormat.Csv, bytes: Buffer.from(csv) }]]);
const plan = (input: unknown = recipe) => preparePlan(expandRecipe(input), data);
const slides = (bytes: Uint8Array) => readSlides(openPresentation(bytes)).slides;
const title = (slide: ReturnType<typeof slides>[number]) => slide.shapes.find(s => s.name === 'title')!.text;

test('priorities, both baselines, spoken figures, precise rates, chart and native table change together', async () => {
  const { bytes } = await createPresentation(plan());
  const original = slides(bytes);
  expect(title(original[1])).toBe('累计达标，先核查一月');
  expect(title(original[2])).toContain('环比增长 50.0%');
  expect(original[4].notes).toContain('140 箱');
  expect(original[4].shapes.filter(t => t.name.startsWith('value-')).map(t => t.text)).toEqual(['120 箱', '140 箱']);
  const output = reviseMetric(bytes, { key: 'actual2', expectedValue: 150, value: 70 });
  expect(requireDelivery(output.bytes, { pages: '6', notes: '2', expect: ['3:chart', '4:table'], talk: true }).blocked).toBe(false);
  const updated = slides(output.bytes);
  expect(title(updated[1])).toBe('累计未达标，先核查三月');
  expect(updated[1].notes).toContain('78.1%');
  expect(updated[1].notes).toContain('50 箱');
  expect(title(updated[2])).toContain('环比下降 30.0%');
  expect(updated[2].notes).toContain('58.3%');
  expect(updated[2].shapes.find(s => s.chart)!.chart![1].points.map(p => p.value)).toEqual([80, 100, 70]);
  const table = updated[3].shapes.find(s => s.table)!.table!;
  expect(table.at(-2)).toEqual(['三月', '120', '70', '-50', '58.3%', '19']);
  expect(table.at(-1)).toEqual(['合计', '320', '250', '-70', '78.1%', '—']);
  expect(updated[3].notes).toContain('19 辆');
  expect(title(updated[4])).toContain('三月实际 70 箱');
  const readback = requireDelivery(output.bytes, { content: true }).readback.content?.slides;
  expect(readback?.[2].charts[0][1].points.at(-1)).toEqual(['三月', 70]);
  expect(readback?.[3].tables[0].at(-1)).toEqual(table.at(-1));
  expect(readback?.[2].notes).toBe(updated[2].notes);
  expect(updated[4].shapes.map(s => s.text).join(' ')).toContain('累计低于目标 70 箱');
  expect(title(updated[5])).toContain('三月');
  expect(slides(bytes)).toEqual(original);
  expect(testNativeEdits(output.bytes)).toMatchObject({ text: 6, table: 1, chart: 1 });
});

test('never invents an exclusive priority for tied or fully achieved targets', async () => {
  const { bytes } = await createPresentation(plan({ ...recipe, pages: 4 }));
  const tie = reviseMetric(bytes, { key: 'actual2', expectedValue: 150, value: 100 });
  expect(title(slides(tie.bytes)[0])).toContain('一月、三月缺口并列最大');
  const full = reviseMetric(bytes, { key: 'actual0', expectedValue: 80, value: 100 });
  expect(title(slides(full.bytes)[0])).toContain('各期均达标');
  expect(slides(full.bytes)[0].notes).not.toContain('先核查');
  expect(plan({ ...recipe, pages: 5 }).pages).toHaveLength(5);
});

test('rejects non-additive measures, ambiguous periods and disallowed data reuse', () => {
  expect(() => plan({ ...recipe, unit: '%' })).toThrow();
  expect(() => plan({ ...recipe, periods: ['一月', '一月'] })).toThrow('distinct');
  expect(() => plan({ ...recipe, source: { ...recipe.source, target: recipe.source.actual } })).toThrow('distinct');
  expect(() => plan({ ...recipe, source: { ...recipe.source, filter: undefined } })).toThrow('one source row');
});
