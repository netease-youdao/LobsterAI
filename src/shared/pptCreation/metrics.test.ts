import { expect, test } from 'vitest';

import {
  evaluateMetrics, formatMetrics, type MetricCatalog, MetricLanguage, MetricOp, metricTokens,
} from './metrics';

const catalog: MetricCatalog = {
  actual: { label: '当期', unit: '万' }, goal: { label: '目标', unit: '万' },
  gap: { label: '差额', op: MetricOp.Difference, inputs: ['actual', 'goal'], unit: '万' },
  growth: { label: '变化', op: MetricOp.Growth, inputs: ['actual', 'goal'] },
};
const render = (value: number, goal: number, language: MetricLanguage = MetricLanguage.Chinese) =>
  formatMetrics('{{gap|target}} / {{growth|trend}} / {{growth|percent}}', catalog,
    evaluateMetrics(catalog, new Map([['actual', value], ['goal', goal]])), language);

test('change direction, equality, missing denominators and internationalization', () => {
  expect(render(120, 100)).toBe('超过目标 20 万 / 增长 20% / +20%');
  expect(render(100, 100)).toBe('达到目标 / 持平 / 0%');
  expect(render(88, 100)).toBe('低于目标 12 万 / 下降 12% / -12%');
  expect(render(110, 0)).toBe('超过目标 110 万 / 不可比 / 不可比');
  expect(render(100, 100, MetricLanguage.English)).toBe('on target / flat / 0%');
  expect(render(0.001, 1)).toContain('低于目标');
  expect(render(1.001, 1)).not.toContain('达到目标');
});

test('rejects invalid expressions, duplicates of a unit under incompatible measurements and cycles', () => {
  expect(() => metricTokens('{{foo|execute}}')).toThrow();
  expect(() => metricTokens('{{bad')).toThrow();
  expect(() => metricTokens('{{constructor}}')).toThrow();
  expect(() => evaluateMetrics(catalog, new Map())).toThrow();
  expect(() => evaluateMetrics({ ...catalog, goal: { label: '目标', unit: '件' } },
    new Map([['actual', 40], ['goal', 20]]))).toThrow('units');
  expect(() => evaluateMetrics({ a: { label: 'A', op: MetricOp.Sum, inputs: ['a'] } }, new Map())).toThrow('cycle');
  expect(() => evaluateMetrics({ a: { label: 'A', op: MetricOp.Sum, inputs: ['missing'] } }, new Map())).toThrow('inputs');
});

test('compares decimal quotes with the cap before formatting either number', () => {
  const prices: MetricCatalog = {
    base: { label: '基础采购', unit: '元' }, extras: { label: '追加服务', unit: '元' }, limit: { label: '上限', unit: '元' },
    total: { label: '合计', unit: '元', op: MetricOp.Sum, inputs: ['base', 'extras'] },
    gap: { label: '预算差额', unit: '元', op: MetricOp.Difference, inputs: ['total', 'limit'] },
  };
  function budget(value: number) {
    const data = evaluateMetrics(prices, new Map([['base', 1000.1], ['extras', value], ['limit', 1000.3]]));
    return formatMetrics('{{gap|budget}}', prices, data, MetricLanguage.Chinese);
  }
  expect(budget(0.2)).toBe('恰好用完预算');
  expect(budget(0.3)).toBe('超出预算 0.1 元');
  expect(budget(-0.1)).toBe('预算结余 0.3 元');
  expect(budget(1e-7)).toBe('预算结余 0.2 元');
});

test('retains dimension checks through chained formulas and distinguishes shares, growth and target gaps', () => {
  const mix: MetricCatalog = { ...catalog, ratio: { label: '占比', op: MetricOp.Share, inputs: ['actual', 'goal'] } };
  const raw = new Map([['actual', 40], ['goal', 100]]);
  const values = evaluateMetrics(mix, raw);
  const write = (text: string) => formatMetrics(text, mix, values, MetricLanguage.Chinese);
  expect(write('{{ratio|percent}} / {{growth|percent}}')).toEqual('40% / -60%');
  expect(() => write('{{ratio|trend}}')).toThrow('trend');
  expect(() => write('{{actual|target}}')).toThrow('target');
  expect(() => write('{{gap|percent}}')).toThrow('percent');
  expect(() => evaluateMetrics({ ...mix, ratio: { ...mix.ratio, unit: '万' } }, raw)).toThrow('unit');
  expect(() => evaluateMetrics({ ...mix, sum: { label: '合计', op: MetricOp.Sum, inputs: ['actual', 'goal'] },
    error: { label: '差额', op: MetricOp.Difference, inputs: ['sum', 'ratio'] } }, raw)).toThrow('units');
});

test('applies explicit period counts and percentage points before comparing like-for-like quotes', () => {
  const metrics: MetricCatalog = {
    rate: { label: '税率', unit: '%' }, months: { label: '计费月数' }, net: { label: '每月未税金额', unit: '元' },
    annual: { label: '全年未税金额', op: MetricOp.Scale, inputs: ['net', 'months'] },
    tax: { label: '税额', op: MetricOp.Scale, inputs: ['annual', 'rate'] },
    gross: { label: '全年含税金额', unit: '元', op: MetricOp.Sum, inputs: ['annual', 'tax'] },
  };
  const inputs = new Map([['net', 0.1], ['months', 12], ['rate', 6]]);
  const values = evaluateMetrics(metrics, inputs);
  expect(values.get('annual')).toBe(1.2);
  expect(values.get('tax')).toBe(0.072);
  expect(values.get('gross')).toBe(1.272);
  expect(() => evaluateMetrics({ ...metrics, months: { label: '单价', unit: '元' } }, inputs)).toThrow('factor');
  expect(() => evaluateMetrics(metrics, new Map(inputs).set('net', Number.MAX_SAFE_INTEGER))).toThrow('range');
  expect(evaluateMetrics({ ...metrics, net: { ...metrics.net, basis: 'contract' }, months: { label: '试用期', basis: 'trial' } }, inputs).get('gross')).toBeNull();
  expect(evaluateMetrics({ ...metrics, rate: { ...metrics.rate, op: MetricOp.Missing, inputs: [] } }, inputs).get('gross')).toBeNull();
});

test('compares the named operands directly, including a tie, reversal and percentage-point difference', () => {
  const compare = (amount: number, unit: string, language: MetricLanguage = MetricLanguage.Chinese, label = '乙') => {
    const metrics = { a: { label: '甲', unit }, b: { label, unit }, difference: { label: '差价', unit, op: MetricOp.Difference, inputs: ['a', 'b'] } };
    const values = evaluateMetrics(metrics, new Map([['a', amount], ['b', 40]]));
    return formatMetrics('{{difference|comparison}}', metrics, values, language);
  };
  expect(compare(30, '元')).toBe('甲比乙低 10 元');
  expect(compare(60, '元')).toBe('甲比乙高 20 元');
  expect(compare(40, '元')).toBe('甲与乙持平');
  expect(compare(48, '%')).toBe('甲比乙高 8 个百分点');
  expect(compare(48, '%', MetricLanguage.English)).toBe('甲 is 8 percentage points higher than 乙');
  expect(() => compare(20, '元', MetricLanguage.Chinese, '甲')).toThrow('distinct');
});
