import { z } from 'zod';

import { MetricLanguage, MetricOp } from '../../src/shared/pptCreation/metrics';
import { appearance } from '../../src/shared/pptCreation/style';
import { collectionPlan, CollectionRecipe } from './collection';
import { exclusions, rights, Usage } from './evidence';
import { ChartType, ColumnRole, Kind, Mode, Theme } from './plan';
import { quotePlan, QuoteRecipe } from './quotes';
import { variancePlan, VarianceRecipe } from './variance';

export const Recipe = { Collection: CollectionRecipe, Period: 'period', Event: 'event', Variance: VarianceRecipe, Quote: QuoteRecipe } as const;
const text = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[{}\u0000-\u001f]/.test(s));
const common = {
  appearance: appearance.optional(),
  title: text(64), audience: text(100), decision: text(80), scope: text(160), limits: text(180), credit: text(90),
  mode: z.enum(Mode).default(Mode.Talk), language: z.enum(MetricLanguage).default(MetricLanguage.Chinese),
};
const item = z.strictObject({ title: text(40), body: text(120) });
const review = z.strictObject({
  ...common, recipe: z.literal(Recipe.Period), metric: text(24), unit: text(12), periods: z.array(text(20)).min(2).max(7),
  source: z.strictObject({
    key: text(120), sheet: text(64).optional(), unitColumn: text(120).optional(),
    filter: z.record(text(120), text(120)).optional(), actual: text(100), target: text(100), convertFrom: text(24).optional(),
  }),
  options: z.array(item).min(2).max(3), cadence: text(25), scopeTitle: text(44), scopeValue: text(36), scopeCaption: text(52),
});
const event = z.strictObject({
  ...common, recipe: z.literal(Recipe.Event), when: text(50), venue: text(60), idea: text(150),
  participant: text(12).optional(),
  rights: rights.optional(), distribution: z.enum(Usage).optional(),
  unconfirmed: exclusions.optional(),
  invitation: item, placement: item, route: z.array(item).min(2).max(4),
  benefits: z.array(z.tuple([text(50), text(80), text(80)])).min(2).max(6),
  images: z.strictObject({ cover: text(160), audience: text(160).optional(), placement: text(160).optional() }),
});
const definition = z.discriminatedUnion('recipe', [review, event]);
const pair = (language: MetricLanguage) => (zh: string, en: string) => language === MetricLanguage.Chinese ? zh : en;

/** Planning contracts for two frequent journeys. Every number still comes from the supplied table through the normal resolver. */
function periodPlan(input: z.infer<typeof review>) {
  const { title, source, periods, unit, metric, mode, language, scope, limits, options, decision, credit } = input;
  if (source.actual === source.target || new Set(periods).size !== periods.length) throw new Error('Use separate metrics and unique ordered periods.');
  const t = pair(language);
  const { actual, target, convertFrom, ...locator } = source;
  const metrics: Record<string, unknown> = {};
  const actuals: string[] = [], goals: string[] = [];
  const rows = [[source.key, target, actual, t('差额', 'Gap')]];
  for (const [i, period] of periods.entries()) {
    const a = 'actual' + i, b = 'goal' + i;
    actuals.push(a);
    goals.push(b);
    const origin = (column: string) => ({ label: period + ' ' + column, unit, decimals: 6, source: { table: 'data', row: period, column, convertFrom } });
    metrics[a] = origin(actual);
    metrics[b] = origin(target);
    metrics['gap' + i] = { op: MetricOp.Difference, inputs: [a, b], unit, label: period + t('差额', ' gap') };
    rows.push([period, '{{' + b + '}}', '{{' + a + '}}', '{{gap' + i + '|signed}}']);
  }
  const last = periods.length - 1, now = periods[last];
  const range = periods[0] + t('至 ', ' to ') + now;
  Object.assign(metrics, {
    total: { op: MetricOp.Sum, label: t('累计实际', 'Actual total'), inputs: actuals, unit },
    budget: { op: MetricOp.Sum, label: t('累计目标', 'Target total'), inputs: goals, unit },
    balance: { op: MetricOp.Difference, label: t('累计差额', 'Total gap'), inputs: ['total', 'budget'], unit },
    change: { op: MetricOp.Growth, label: input.cadence, inputs: [actuals[last], actuals[last - 1]] },
  });
  rows.push([t('合计', 'Total'), '{{budget}}', '{{total}}', '{{balance|signed}}']);
  const realized = '{{actual' + last + '|quantity}}', goal = '{{goal' + last + '|quantity}}';
  const status = '{{gap' + last + '|target}}';
  const actualTitle = now + ' ' + actual + ' ' + realized + t('，', ', ') + target + ' ' + goal;
  const cumulative = t('累计目标 ', 'Combined target ') + '{{budget|quantity}}' + t('，实际', ', actual ') + '{{balance|target}}' + t('。', '.');
  const summary = t('累计目标 ', 'Combined target ') + '{{budget|quantity}}\n' + t('实际', 'Actual ') + '{{balance|target}}';
  const caption = metric + ' (' + unit + ')';
  const series = (keys: string[], name: string) => ({ name, values: keys.map(k => '{{' + k + '}}') });
  const fact = { source: credit };
  return {
    title, language, mode, theme: Theme.Brief, appearance: input.appearance, tables: { data: locator }, metrics,
    brief: { audience: input.audience, decision }, pagination: { allowSplit: false, exactPages: 8, maxRows: 8 },
    pages: [
      { id: 'cover', kind: Kind.Cover, title, kicker: range + '   /   ' + input.audience, body: decision, ...fact, notes: scope + ' ' + decision },
      { id: 'status', kind: Kind.Decision, title: now + ' ' + status, focus: '{{total}}', caption: range + t('累计', ' combined ') + caption,
        body: summary, ...fact, notes: actualTitle + t('。', '. ') + status + t('。', '. ') + cumulative },
      { id: 'comparison', kind: Kind.Chart, title: actualTitle, body: caption,
        chart: { type: ChartType.Bar, labels: periods, series: [series(goals, target), series(actuals, actual)] },
        focus: '{{gap' + last + '|signed}}', caption: now + t(' 差额（', ' gap (') + unit + t('）', ')'), ...fact,
        notes: actualTitle + t('。', '. ') + status },
      { id: 'trend', kind: Kind.Chart, title: now + ' ' + metric + ' ' + input.cadence + ' {{change|trend}}', body: caption,
        chart: { type: ChartType.Line, labels: periods, series: [series(actuals, actual)] }, focus: '{{change|percent}}',
        caption: periods[last - 1] + '  {{actual' + (last - 1) + '|quantity}}', ...fact,
        notes: periods[last - 1] + ' {{actual' + (last - 1) + '|quantity}}' + t('，', ', ') + now + ' ' + realized + t('。', '. ') + '{{change|trend}}' + t('。', '. ') + limits },
      { id: 'detail', kind: Kind.Table, title: range + t(' 累计', ' ') + '{{balance|target}}',
        roles: [ColumnRole.Period, ColumnRole.Target, ColumnRole.Actual, ColumnRole.Delta],
        body: t('差额按实际减目标计算，单位为', 'Actual less target, in ') + unit, rows, ...fact,
        notes: t('累计实际 ', 'Combined actual ') + '{{total|quantity}}' + t('。', '. ') + cumulative },
      { id: 'boundary', kind: Kind.Decision, title: input.scopeTitle, focus: input.scopeValue, caption: input.scopeCaption,
        body: scope + ' ' + limits, ...fact, notes: scope + ' ' + limits },
      { id: 'actions', kind: Kind.Compare, title: t('下一步先核对哪些证据？', 'Which evidence should we check first?'),
        items: options, source: t('核查建议，供讨论', 'Proposed checks for discussion'), notes: options.map(o => o.title + ' ' + o.body).join('\n') },
      { id: 'decision', kind: Kind.Closing, title: decision, kicker: t('待决定', 'Decision needed'),
        body: range + '  {{total|quantity}}' + t('，累计', ', ') + '{{balance|target}}' + t('。', '. ') + limits, ...fact,
        notes: decision + ' ' + cumulative },
    ],
  };
}

function eventPlan(input: z.infer<typeof event>) {
  const { title, mode, language, decision, venue, when, idea, invitation, placement, route, benefits, limits, credit, scope, images } = input;
  const t = pair(language), fact = { source: credit };
  const participant = input.participant ?? t('来宾', 'visitors');
  function creditFor(id: string) {
    const byline = input.rights?.[id]?.credit;
    return byline && !credit.includes(byline) ? credit + '  /  ' + byline : credit;
  }
  function feature(id: string, content: z.infer<typeof item>, alt: string | undefined, kicker: string, detail: string) {
    return alt ? { id, kind: id === 'audience' ? Kind.Photo : Kind.Case, ...content, image: { asset: id, alt },
      kicker, source: creditFor(id), notes: content.body + ' ' + detail } : { id, kind: Kind.Section, ...content, kicker, ...fact, notes: detail };
  }
  return { title, mode, language, theme: Theme.Story, rights: input.rights, appearance: input.appearance,
    brief: { audience: input.audience, decision, distribution: input.distribution, unconfirmed: input.unconfirmed },
    pagination: { allowSplit: false, exactPages: 6 },
    pages: [
      { id: 'cover', kind: Kind.Cover, title, kicker: t('活动合作提案', 'Event partnership'), body: idea,
        image: { asset: 'cover', alt: images.cover }, source: creditFor('cover'), notes: [when, venue, idea].join('  ') },
      feature('audience', invitation, images.audience, t('拟邀' + participant, 'Intended audience'), limits),
      { id: 'route', kind: Kind.Process, title: t(participant + '怎样参与活动？', 'How will ' + participant + ' take part?'),
        kicker: venue, items: route, source: when + '  /  ' + credit, notes: route.map(s => s.title + ' ' + s.body).join('\n') },
      feature('placement', placement, images.placement, t('拟议合作位置', 'Proposed placement'), scope),
      { id: 'terms', kind: Kind.Table, title: t('哪些合作内容可以验收？', 'How will we verify delivery?'),
        rows: [[t('合作位置', 'Placement'), t('交付内容', 'Deliverable'), t('验收凭证', 'Proof')], ...benefits],
        weights: [24, 40, 36], ...fact, notes: scope + '\n' + benefits.map(row => row.join(' · ')).join('\n') },
      { id: 'decision', kind: Kind.Closing, title: decision, kicker: when + '  /  ' + venue, body: scope + ' ' + limits,
        ...fact, notes: decision + '\n' + scope + ' ' + limits },
    ] };
}

export function expandRecipe(input: unknown, documents: ReadonlyMap<string, Uint8Array> = new Map()): unknown {
  if (!input || typeof input !== 'object' || !('recipe' in input)) return input;
  if (input.recipe === Recipe.Collection) return collectionPlan(input);
  if (input.recipe === Recipe.Quote) return quotePlan(input, documents);
  if (input.recipe === Recipe.Variance) return variancePlan(input);
  const fields = definition.parse(input);
  return fields.recipe === Recipe.Period ? periodPlan(fields) : eventPlan(fields);
}
