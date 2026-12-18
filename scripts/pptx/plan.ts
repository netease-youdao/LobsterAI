import { z } from 'zod';

import { NATIVE_SLIDE_LIMIT, PptDelivery } from '../../src/shared/pptCreation/authoring';
import {
  directMetric, evaluateMetricSet, formatMetrics, type MetricCatalog, MetricLanguage, MetricOp, metricTokens, validMetricKey, validMetricNumber,
} from '../../src/shared/pptCreation/metrics';
import { findDesign } from '../../src/shared/pptCreation/scenarios';
import { appearance, Arrangement, ChartType, ColumnRole, Kind, Theme } from '../../src/shared/pptCreation/style';
import { brief, checklist, claims, evidence, rights, verifyCoverage } from './evidence';
import { PageRole, reviewNarrative, validateFlow, validateOrder } from './narrative';
import { rehearse } from './rehearsal';
import { expandScenes, grouping } from './scenes';
import { type SourceFile, sourceResolver } from './sources';
import { templateDisplay } from './templateDisplay';

export { Arrangement, ChartType, ColumnRole, Kind, Theme };
export const Mode = { Talk: PptDelivery.Talk, Read: PptDelivery.Read } as const;
const key = z.string().refine(validMetricKey);
const num = z.number().refine(validMetricNumber);
const text = (length: number) => z.string().trim().min(1).max(length)
  .refine(s => !Array.from(s).some(ch => ch !== '\n' && ch.charCodeAt(0) < 32) && s.isWellFormed(), 'Invalid text.');
const label = (length: number) => text(length).refine(s => !s.includes('\n') && !s.includes('{{') && !s.includes('}}'));
const locator = z.strictObject({
  key: label(120), sheet: label(64).optional(), unitColumn: label(120).optional(), filter: z.record(label(120), label(120)).optional(),
});
const source = z.strictObject({ table: key, row: label(160), column: label(120), convertFrom: label(24).optional(), allowMissing: z.boolean().optional() });
const metric = z.strictObject({
  source: source.optional(), position: z.int().positive().optional(), basis: key.optional(),
  label: label(96), unit: label(24).optional(), decimals: z.int().min(0).max(6).optional(), value: num.optional(),
  op: z.enum(MetricOp).optional(), inputs: z.array(key).optional(),
}).refine(m => m.op ? m.value === undefined && m.source === undefined && m.inputs !== undefined
  : (m.value !== undefined) !== (m.source !== undefined) && m.inputs === undefined,
'Supply exactly one of value, source or an operation with inputs.');
const chart = z.strictObject({
  type: z.enum(ChartType),
  unit: label(12).optional(),
  decimals: z.int().min(0).max(6).optional(),
  labels: z.array(label(36)).min(2).max(12),
  series: z.array(z.strictObject({
    name: label(48), values: z.array(z.union([num, text(54).refine(s => !!directMetric(s), 'Expected {{metric}}.')])).min(2).max(12),
  })).min(1).max(3),
}).refine(c => c.series.every(s => s.values.length === c.labels.length)
  && new Set(c.labels).size === c.labels.length && new Set(c.series.map(s => s.name)).size === c.series.length,
'Use unique category and series names with one value per category.');

const shared = {
  display: templateDisplay.optional(),
  templatePage: z.int().min(1).max(100).optional(),
  fields: z.record(z.string().regex(/^\d+(?:@[1-9]\d*)?$/), text(640)).optional(),
  role: z.enum(PageRole).optional(), agenda: z.boolean().optional(), claims: claims.optional(), id: key.optional(), arrangement: z.enum(Arrangement).optional(),
  title: text(240), kicker: text(96).optional(), source: text(240).optional(), notes: text(4000).optional(),
};
const body = text(640).optional();
const image = z.strictObject({ asset: key, alt: label(180) });
const page = z.discriminatedUnion('kind', [
  z.strictObject({ ...shared, kind: z.enum([Kind.Cover, Kind.Section, Kind.Closing]), body,
    image: image.extend({ bleed: z.boolean().optional(), frame: z.string().regex(/^\d+(?:@[1-9]\d*)?$/).optional() }).optional() }),
  z.strictObject({ ...shared, kind: z.enum([Kind.Photo, Kind.Case]), body, image, caption: text(120).optional(),
    alongside: image.extend({ caption: text(120).optional() }).optional() }),
  z.strictObject({ ...shared, kind: z.literal(Kind.Decision), body, focus: text(96), caption: text(160) }),
  z.strictObject({ ...shared, kind: z.enum([Kind.Structure, Kind.Timeline, Kind.Process, Kind.Compare]),
    image: image.optional(),
    connections: z.array(z.strictObject({ from: z.int().min(1).max(4), to: z.int().min(1).max(4), when: label(28).optional() })).min(1).max(4).optional(),
    items: z.array(z.strictObject({ title: text(120), body: text(320).optional(), grouping: grouping.optional() })).min(2).max(4) }),
  z.strictObject({ ...shared, kind: z.literal(Kind.Flow),
    nodes: z.array(z.strictObject({
      row: z.int().min(1).max(4), col: z.int().min(1).max(3), title: text(70), emphasis: z.boolean().optional(),
    })).min(2).max(12),
    connections: z.array(z.strictObject({ from: z.int().min(1).max(12), to: z.int().min(1).max(12), when: label(16).optional() })).min(1).max(17),
  }),
  z.strictObject({ ...shared, kind: z.literal(Kind.Chart), body, chart, focus: text(80).optional(), caption: text(160).optional() }),
  z.strictObject({ ...shared, kind: z.literal(Kind.Table), body, rows: z.array(z.array(text(240)).min(2).max(7)).min(2).max(201),
    roles: z.array(z.enum(ColumnRole)).min(2).max(7).optional(),
    weights: z.array(z.number().positive().max(100)).min(2).max(7).optional() }),
]);

export const planSchema = z.strictObject({
  title: label(140), language: z.enum(MetricLanguage).default(MetricLanguage.Chinese),
  theme: z.enum(Theme).default(Theme.Brief), mode: z.enum(Mode).default(Mode.Talk),
  design: z.string().max(48).optional(), appearance: appearance.optional(),
  brief: brief.optional(), checklist: checklist.optional(), evidence: evidence.optional(), rights: rights.optional(),
  pagination: z.strictObject({ allowSplit: z.boolean(), maxRows: z.int().min(1).max(12).optional(),
    exactPages: z.int().positive().max(NATIVE_SLIDE_LIMIT).optional() }).optional(),
  tables: z.record(key, locator).optional(), metrics: z.record(key, metric).optional(), pages: z.preprocess(expandScenes, z.array(page).min(1).max(NATIVE_SLIDE_LIMIT)),
});
export type Page = z.infer<typeof page>;
export type Plan = z.infer<typeof planSchema>;
export type PreparedPlan = ReturnType<typeof preparePlan>;

export type TablePage = Extract<Page, { kind: typeof Kind.Table }>;
export type TableCapacity = (page: TablePage) => number | undefined;

function paginate(plan: Plan, capacity?: TableCapacity) {
  const limit = plan.pagination?.exactPages;
  const pages: Page[] = [];
  const splits: { page: number; rows: number; capacity: number; parts: number }[] = [];
  plan.pages.forEach((page, i) => {
    if (page.kind !== Kind.Table) { pages.push(page); return; }
    const max = Math.min(plan.pagination?.maxRows ?? 12, capacity?.(page) ?? plan.pagination?.maxRows ?? 8);
    const [header, ...rows] = page.rows;
    if (rows.length <= max) { pages.push(page); return; }
    const count = Math.ceil(rows.length / max);
    if (max < 1 || page.claims?.length || !plan.pagination?.allowSplit || (limit && plan.pages.length + count - 1 > limit)
      || rows.some(r => /^(?:小计|总计|合计|总和|subtotal|grand total|total)$/i.test(r[0]))) {
      throw new Error('Slide ' + (i + 1) + ' exceeds the table by ' + (rows.length - max) +
        ' rows (capacity ' + max + '). Choose a larger layout, separate totals or allow more pages.');
    }
    splits.push({ page: i + 1, rows: rows.length, capacity: max, parts: count });
    // Keep the order. Balance a one-row tail and repeat the column headings, source and speaker guidance.
    for (let part = 0, start = 0; part < count; part++) {
      const end = start + Math.ceil((rows.length - start) / (count - part));
      pages.push({ ...page, id: page.id && (page.id + '_' + (part + 1)), title: page.title + '  (' + (part + 1) + '/' + count + ')',
        rows: [header, ...rows.slice(start, end)] });
      start = end;
    }
  });
  if (pages.length > NATIVE_SLIDE_LIMIT || (limit && pages.length !== limit)) {
    throw new Error('Page budget mismatch. Required ' + pages.length + ' pages, limit ' + (limit ?? NATIVE_SLIDE_LIMIT) + '.');
  }
  return { pages, splits };
}

export function resolveDesign(plan: Plan, template = false): Plan {
  if (plan.design === undefined) return plan;
  const design = findDesign(plan.design);
  if (!design || template || plan.appearance) throw new Error('Choose one valid design, appearance or template.');
  return { ...plan, theme: design.theme, appearance: appearance.parse(design.appearance) };
}

export function preparePlan(input: unknown, files: ReadonlyMap<string, SourceFile> = new Map(), capacity?: TableCapacity,
  docs: ReadonlyMap<string, Uint8Array> = new Map()) {
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) {
    const errors = parsed.error.issues.slice(0, 6).map(error => error.path.join('.') + ' ' + error.message.slice(0, 220));
    throw new Error('Invalid plan (zero-based indices). ' + errors.join(' / '));
  }
  const { metrics, tables = {}, ...settings } = resolveDesign(parsed.data, !!capacity);
  if (Object.keys(tables).length > 5 || [...files.keys()].some(id => !Object.prototype.hasOwnProperty.call(tables, id))) {
    throw new Error('Supply at most five explicitly named source tables.');
  }
  const paged = paginate(parsed.data, capacity);
  settings.pages = paged.pages;
  validateOrder(settings.pages);
  const pageIds = settings.pages.map(p => p.id).filter(Boolean);
  if (pageIds.length && (new Set(pageIds).size !== settings.pages.length || pageIds.length !== settings.pages.length)) {
    throw new Error('Use a distinct id on every page for recurring presentations.');
  }
  const { origins, resolve } = sourceResolver(tables, files);
  const catalog: MetricCatalog = Object.create(null);
  const raw = new Map<string, number>();
  for (const [id, { value, source, ...definition }] of Object.entries(metrics ?? {})) {
    catalog[id] = definition;
    if (value !== undefined) raw.set(id, value);
    if (source) {
      const value = resolve(id, source, definition.unit);
      if (value === null) catalog[id] = { ...definition, op: MetricOp.Missing, inputs: [] };
      else raw.set(id, value);
    }
  }
  if (Object.keys(tables).some(key => !origins.some(o => o.table === key))) throw new Error('Unused source table.');
  const { values, units } = evaluateMetricSet(catalog, raw);
  const format = (pattern: string) => formatMetrics(pattern, catalog, values, settings.language);
  const coverage = verifyCoverage(settings, docs, origins, format);
  const point = (value: number | string): number => {
    if (typeof value === 'number') return value;
    const n = values.get(directMetric(value)!);
    if (n == null) throw new Error('Chart points must be defined. Check ' + value);
    return n;
  };
  const assets = new Set<string>();
  const anchors = new Set<string>();
  const seen = new Set<string>();
  function visit(value: unknown) {
    if (typeof value === 'string') {
      for (const token of metricTokens(value)) seen.add(token.key);
      format(value);
    } else if (value && typeof value === 'object') Object.values(value).forEach(visit);
  }
  function anchor(value: string | number) {
    const id = typeof value === 'string' && directMetric(value, true);
    if (id) anchors.add(id);
  }
  settings.pages.forEach((p, index) => {
    if ('image' in p && p.image && 'frame' in p.image && p.image.frame && (!capacity || !p.templatePage || p.kind !== Kind.Section)) {
      throw new Error('Select a picture frame only on a reviewed template section.');
    }
    if ('image' in p && p.image && 'bleed' in p.image && p.image.bleed
      && (capacity || settings.appearance || settings.theme !== Theme.Story || p.role)) {
      throw new Error('Reserve full-bleed pictures for unstyled story openers without template or role constraints.');
    }
    if ('items' in p && p.image && (p.connections || p.role || p.display)) {
      throw new Error('Use a separate illustration page for connected flows, role pairs and template displays.');
    }
    if (p.kind === Kind.Flow) {
      validateFlow(p);
      p.nodes.forEach(node => anchor(node.title));
    } else if ('connections' in p && p.connections) {
      const connected = new Set([1]), pairs = new Set<string>();
      if (p.kind !== Kind.Process || p.items.some(item => item.body)) throw new Error('Use concise step titles and branch conditions for connected flows.');
      for (const { from, to } of p.connections) {
        const pair = [from, to].sort().join('/');
        if (from === to || Math.max(from, to) > p.items.length || Math.abs(from - to) === 2 || pairs.has(pair)) {
          throw new Error('Unsupported diagonal, repeated or missing flow endpoints. Reorder the steps clockwise.');
        }
        pairs.add(pair);
      }
      for (let pass = 0; pass < p.items.length; pass++) for (const link of p.connections) if (connected.has(link.from)) connected.add(link.to);
      if (connected.size !== p.items.length) throw new Error('A step cannot be reached from the start.');
    }
    if (p.fields || p.templatePage || p.display) {
      if (!capacity || !p.templatePage) throw new Error('Specify a reviewed template and templatePage for text fields.');
      Object.values(p.fields ?? {}).forEach(anchor);
      if (p.display) {
        if (p.kind !== Kind.Section || p.body || p.image || p.fields?.[p.display.slot]) {
          throw new Error('Use display on a template section with an unused text slot, without body or image.');
        }
        p.display.items.flat().forEach(anchor);
      }
    }
    visit(p);
    if ('image' in p && p.image) assets.add(p.image.asset);
    if ('alongside' in p && p.alongside) {
      if (p.alongside.asset === p.image.asset) throw new Error('Use two distinct images for the comparison on slide ' + (index + 1));
      assets.add(p.alongside.asset);
      if (p.alongside.caption) anchor(p.alongside.caption);
    }
    if (p.kind === Kind.Chart) {
      const axisUnits = new Set<string>();
      if (p.chart.unit) axisUnits.add(p.chart.unit);
      for (const v of p.chart.series.flatMap(s => s.values)) {
        point(v);
        anchor(v);
        if (typeof v === 'string') axisUnits.add(units.get(directMetric(v)!)!);
      }
      if (axisUnits.size > 1) throw new Error('Incompatible chart units on slide ' + (index + 1) + '. Convert the values or use separate charts.');
    }
    if (p.kind === Kind.Table) {
      const count = p.rows[0].length;
      if (p.rows.some(row => row.length !== count) || (p.weights && p.weights.length !== count) || (p.roles && p.roles.length !== count)) {
        throw new Error('Inconsistent table columns on slide ' + (index + 1));
      }
      p.rows.forEach(row => row.forEach(anchor));
    }
    for (const [key, value] of Object.entries(p)) if (key !== 'notes' && typeof value === 'string') anchor(value);
    if ('items' in p) p.items.forEach(item => { anchor(item.title); if (item.body) anchor(item.body); });
  });
  for (const id of raw.keys()) if (!anchors.has(id)) throw new Error('Add an exact {{' + id + '}} to a visible cell, point or text box.');
  const referenced = new Set(Object.values(catalog).flatMap(item => item.inputs ?? []));
  for (const id of Object.keys(catalog)) if (!seen.has(id) && !referenced.has(id)) throw new Error('Unused metric: ' + id);
  const reminders = reviewNarrative(settings.pages, settings.theme, format);
  reminders.push(...rehearse(settings, docs, format));
  return { ...settings, coverage, reminders, splits: paged.splits, catalog, raw, assets, format, point, origins };
}
