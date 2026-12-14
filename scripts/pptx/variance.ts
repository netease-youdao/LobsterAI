import { z } from 'zod';

import { MetricLanguage, MetricOp } from '../../src/shared/pptCreation/metrics';
import { appearance } from '../../src/shared/pptCreation/style';
import { PageRole } from './narrative';
import { ChartType, ColumnRole, Kind, Mode, Theme } from './plan';

export const VarianceRecipe = 'variance';
const label = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[{}\u0000-\u001f]/.test(s));
const config = z.strictObject({
  recipe: z.literal(VarianceRecipe), title: label(56), audience: label(40), decision: label(76),
  mode: z.enum(Mode).default(Mode.Talk), language: z.literal(MetricLanguage.Chinese).optional(), appearance: appearance.optional(),
  metric: label(20), unit: label(12).refine(s => !/[%％]/.test(s)), periods: z.array(label(12)).min(2).max(6),
  cadence: label(16).default('环比'), decimals: z.int().min(0).max(4).default(1),
  source: z.strictObject({
    key: label(60), sheet: label(64).optional(), filter: z.record(label(120), label(120)).optional(),
    actual: label(60), target: label(60), convertFrom: label(24).optional(),
    snapshot: z.strictObject({ column: label(60), label: label(8), unit: label(8) }).optional(),
  }),
  credit: label(72), limits: label(64), pages: z.int().min(4).max(6).default(6),
  actions: z.array(z.strictObject({ title: label(18), body: label(58) })).min(2).max(4),
  closing: label(86),
});

const token = (id: string) => '{{' + id + '}}';
const series = (keys: string[], name: string) => ({ name, values: keys.map(token) });

/** Only for additive measures, higher-is-better targets, chronologically ordered periods.
 * The ranking, the reasons and the two baselines remain expressions after export. */
export function variancePlan(raw: unknown) {
  const c = config.parse(raw);
  const { periods, unit, metric, decimals, credit, cadence, limits, decision } = c;
  const { actual, target, snapshot, convertFrom, ...locator } = c.source;
  const columns = [actual, target, ...(snapshot ? [snapshot.column] : [])];
  if (new Set(columns).size !== columns.length || new Set(periods).size !== periods.length) {
    throw new Error('Use distinct input columns and unique ordered periods.');
  }
  const metrics: Record<string, unknown> = {};
  const actuals: string[] = [], goals: string[] = [], gaps: string[] = [];
  const rows = [['期间', '目标', '实际', '实际－目标', '达成率', ...(snapshot ? ['时点·' + snapshot.label] : [])]];
  for (const [i, period] of periods.entries()) {
    const a = 'actual' + i, g = 'goal' + i, gap = 'gap' + i, snap = 'snapshot' + i;
    actuals.push(a);
    goals.push(g);
    gaps.push(gap);
    const input = (column: string) => ({ label: period + ' ' + column, unit, decimals: 6,
      source: { table: 'data', row: period, column, convertFrom } });
    metrics[a] = input(actual);
    metrics[g] = input(target);
    metrics[gap] = { op: MetricOp.Difference, inputs: [g, a], unit, label: period, decimals: 6 };
    metrics['delta' + i] = { op: MetricOp.Difference, inputs: [a, g], unit, label: period + '差额', decimals: 6 };
    metrics['rate' + i] = { op: MetricOp.Share, inputs: [a, g], label: period + '达成率', decimals };
    if (snapshot) metrics[snap] = { label: period + snapshot.label, unit: snapshot.unit, decimals: 6,
      source: { table: 'data', row: period, column: snapshot.column } };
    rows.push([period, token(g), token(a), '{{delta' + i + '|signed}}', '{{rate' + i + '|rate}}', ...(snapshot ? [token(snap)] : [])]);
  }
  const end = periods.length - 1, last = periods[end], prev = periods[end - 1];
  const range = periods[0] + '至' + last;
  const measure = (label: string, inputs: string[], op: MetricOp = MetricOp.Sum) => ({ op, label, inputs, unit, decimals: 6 });
  Object.assign(metrics, {
    total: measure('累计实际', actuals), goal: measure('累计目标', goals),
    net: measure('累计差额', ['total', 'goal'], MetricOp.Difference),
    attainment: { label: '累计达成率', op: MetricOp.Share, inputs: ['total', 'goal'], decimals },
    priority: { ...measure('最大单期缺口', gaps, MetricOp.Ranked), position: 1 },
    movement: { label: cadence, op: MetricOp.Growth, inputs: [actuals[end], actuals[end - 1]], decimals },
  });
  rows.push(['合计', '{{goal}}', '{{total}}', '{{net|signed}}', '{{attainment|rate}}', ...(snapshot ? ['—'] : [])]);
  const report = '累计实际 {{total|quantity}}，目标 {{goal|quantity}}';
  const balance = '累计{{net|target}}';
  const priority = '{{priority|priority}}';
  const reason = '{{priority|shortfall}}';
  const lastActual = '{{actual' + end + '|quantity}}';
  const lastDelta = '{{delta' + end + '|target}}';
  const lastRate = '{{rate' + end + '|rate}}';
  const trend = cadence + '{{movement|fixedtrend}}';
  const context = snapshot ? last + snapshot.label + ' {{snapshot' + end + '|quantity}}' : metric + '（' + unit + '）';
  const cover = { id: 'opening', kind: Kind.Cover, title: c.title, kicker: range + '   /   ' + c.audience,
    body: decision, source: credit, notes: report + '。' + decision.replace(/[。？?]$/, '') + '？' };
  const verdict = { id: 'recommendation', kind: Kind.Decision, role: PageRole.Recommendation,
    title: '累计{{net|status}}，' + priority, kicker: metric + '   /   ' + range,
    focus: '{{attainment|rate}}', caption: balance, body: '实际  {{total|quantity}}\n目标  {{goal|quantity}}\n\n' + reason,
    source: credit, notes: report + '，达成率 {{attainment|rate}}。按各期目标与实际的差距，' + priority + '，' + reason + '。' };
  const chart = { id: 'trend', kind: Kind.Chart, title: last + '实际 ' + lastActual + '，' + trend,
    kicker: metric + '（' + unit + '）', focus: lastRate, caption: last + '达成率\n' + lastDelta + (snapshot ? '\n' + context : ''),
    chart: { type: ChartType.Line, unit, labels: periods, series: [series(goals, '目标'), series(actuals, '实际')] },
    source: credit, notes: prev + '实际 {{actual' + (end - 1) + '|quantity}}，' + last + '实际 ' + lastActual + '，' + trend +
      '。对照当期目标 {{goal' + end + '|quantity}}，' + lastDelta + '，达成率 ' + lastRate + '。' };
  const detail = { id: 'detail', kind: Kind.Table, title: range + '，' + balance, kicker: metric + '（' + unit + '）',
    roles: [ColumnRole.Period, ColumnRole.Target, ColumnRole.Actual, ColumnRole.Delta, ColumnRole.Share, ...(snapshot ? [ColumnRole.Note] : [])],
    rows, source: credit, notes: '累计达成率按实际合计除以目标合计计算。' + (snapshot ? context + '，时点数不跨期相加。' : '表中差额按实际减目标计算。') };
  if (c.pages === 6) {
    metrics.earlier = measure('前期实际合计', actuals.slice(0, -1));
    metrics.threshold = measure('累计补平线', ['goal', 'earlier'], MetricOp.Difference);
  }
  const bases = { id: 'baselines', kind: Kind.Compare, role: PageRole.Baselines, title: last + '实际 ' + lastActual + '，分别对照两条线', items: [
    { title: '当期目标', body: '{{goal' + end + '|quantity}}\n实际' + lastDelta },
    { title: '累计补平线', body: '{{threshold|quantity}}\n' + balance },
  ], source: credit, notes: '前期实际合计 {{earlier|quantity}}，用累计目标扣除这部分，' + last +
    '达到 {{threshold|quantity}} 即可补平。只在期内重新分配，累计数不变。' };
  const actions = { id: 'review', kind: Kind.Structure, title: priority, kicker: '下一步', items: c.actions,
    source: limits, notes: c.closing };
  const pages = [...(c.pages >= 5 ? [cover] : []), verdict, chart, detail, ...(c.pages === 6 ? [bases] : []), actions];
  return { title: c.title, mode: c.mode, theme: Theme.Brief, appearance: c.appearance,
    brief: { audience: c.audience, decision }, tables: { data: locator }, metrics, pages,
    pagination: { allowSplit: false, exactPages: c.pages, maxRows: 8 } };
}
