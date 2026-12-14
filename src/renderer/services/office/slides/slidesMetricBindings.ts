import { SlidesEditType as Edit } from '../../../../shared/office/slides/slidesAgent';
import { PptPath, requirePptPath } from '../../../../shared/pptCreation/authoring';
import { type DecisionRisk, fixedDecision } from '../../../../shared/pptCreation/decision';
import {
  displayMetric, evaluateMetrics, type MetricCatalog, MetricDisplay, MetricLanguage, type MetricToken, metricTokens, type MetricValues,
  validateMetricCatalog, validMetricKey, validMetricNumber,
} from '../../../../shared/pptCreation/metrics';
import type { SlidesAgentEdit, SlidesSummary } from './slidesAgentOperations';
import { chartPart } from './slidesChartData';
import { ChartCheck, checkChartSource } from './slidesChartReview';
import { presentationPart, slideRefs, SlidesEditError } from './slidesDeck';
import type { SlidesPackage } from './slidesPackage';
import { findShape, slideTree } from './slidesShapes';
import type { TextReplacement } from './slidesText';
import { create, el, elements, ensure, remove } from './slidesXml';

const EXTENSION = '{7B2FC58C-F4D3-49E7-A5EA-B2F2AA0EAF28}';
const NAMESPACE = 'urn:lobsterai:presentation:metrics:1';
const MAX_JSON = 256 * 1024;
const MAX_TARGETS = 1200;
const MAX_EDITS = 200;
const MAX_TOKENS = 40;

type Cell = { type: typeof Edit.SetTableCell; shape: string; row: number; column: number };
type Point = { type: typeof Edit.SetChartValue; shape: string; series: number; point: number };
export type MetricLocation = { slideId: number } & (Cell | Point | { type: typeof Edit.SetText; shape: string } | { type: typeof Edit.SetNotes });
export type MetricTarget = MetricLocation & {
  spans: (MetricToken & { gap: number })[];
  context: string;
  axis?: string;
};
export interface SlideMetrics {
  language: MetricLanguage;
  catalog: MetricCatalog;
  targets: MetricTarget[];
}

export interface MetricChange {
  key: string;
  expectedValue: number;
  value: number;
}
const MetricField = { Title: 'title', Focus: 'focus', Caption: 'caption', Kicker: 'kicker', Source: 'source' } as const;
type MetricField = typeof MetricField[keyof typeof MetricField];

export interface MetricEdit {
  field?: MetricField;
  slide: number;
  type: MetricLocation['type'];
  shape?: string;
  before: number | string;
  after: number | string;
  edit: SlidesAgentEdit;
  ranges?: TextReplacement[];
}

const invalid = (): never => { throw new SlidesEditError('Invalid presentation metric links. No linked values were changed.'); };
const conflict = (): never => { throw new SlidesEditError('Linked content has changed. Review the current slides and data before updating.'); };
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;

// Detect edits outside a numeric span without hiding a second copy of the user's prose in the file.
function contextTag(fragments: string[]): string {
  const text = JSON.stringify(fragments);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16);
}

export function bindMetric(location: MetricLocation, pattern: string): MetricTarget {
  const literals = pattern.split(/\{\{[^{}]+\}\}/g);
  const spans = metricTokens(pattern).map((token, index) => ({ ...token, gap: literals[index].length }));
  if (!spans.length || spans.length > MAX_TOKENS) invalid();
  return { ...location, spans, context: contextTag(literals) };
}

function anchor(target: MetricTarget): string | undefined {
  const [span] = target.spans;
  const numeric = span.mode === MetricDisplay.Plain || (target.type !== Edit.SetChartValue && span.mode === MetricDisplay.Fixed);
  return target.spans.length === 1 && numeric && target.context === contextTag(['', '']) && !span.gap
    ? span.key : undefined;
}

// External copies are untrusted. Only these fields can travel into a restored document.
const TARGET_FIELDS = {
  [Edit.SetText]: ['shape'],
  [Edit.SetNotes]: [],
  [Edit.SetTableCell]: ['shape', 'row', 'column', 'axis'],
  [Edit.SetChartValue]: ['shape', 'series', 'point', 'axis'],
} as const;
const onlyKeys = (value: object, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key));
function validate(plan: SlideMetrics): void {
  if (!plan || !onlyKeys(plan, ['language', 'catalog', 'targets']) || !Object.values(MetricLanguage).includes(plan.language)
    || !Array.isArray(plan.targets) || !plan.targets.length || plan.targets.length > MAX_TARGETS) invalid();
  validateMetricCatalog(plan.catalog);
  const seen = new Set<string>();
  for (const item of plan.targets) {
    if (!item || !positive(item.slideId) || !Array.isArray(item.spans) || !item.spans.length || item.spans.length > MAX_TOKENS
      || typeof item.context !== 'string' || !/^[0-9a-f]{1,8}$/.test(item.context)) invalid();
    if (!Object.prototype.hasOwnProperty.call(TARGET_FIELDS, item.type)
      || !onlyKeys(item, ['slideId', 'type', 'spans', 'context', ...TARGET_FIELDS[item.type]])) invalid();
    if (item.axis !== undefined && (typeof item.axis !== 'string' || !/^[0-9a-f]{1,8}$/.test(item.axis))) invalid();
    for (const span of item.spans) {
      if (!span || !onlyKeys(span, ['gap', 'key', 'mode']) || !Number.isSafeInteger(span.gap) || span.gap < 0 || span.gap > 32768
        || typeof span.key !== 'string' || !validMetricKey(span.key) || !Object.prototype.hasOwnProperty.call(plan.catalog, span.key)
        || !Object.values(MetricDisplay).includes(span.mode)) invalid();
    }
    let slot = item.slideId + '/' + item.type;
    if (item.type !== Edit.SetNotes) {
      if (typeof item.shape !== 'string' || !/^[0-9]{1,10}$/.test(item.shape)) invalid();
      slot += '/' + item.shape;
    }
    switch (item.type) {
      case Edit.SetChartValue:
        if (!positive(item.series) || !positive(item.point) || !anchor(item)) invalid();
        slot += '/' + item.series + '/' + item.point;
        break;
      case Edit.SetTableCell:
        if (!positive(item.row) || !positive(item.column)) invalid();
        slot += '/' + item.row + '/' + item.column;
        break;
      case Edit.SetText: case Edit.SetNotes: break;
      default: invalid();
    }
    if (seen.has(slot)) invalid();
    seen.add(slot);
  }
}

function axisTag(slide: Slide, target: MetricTarget, linkedCells: Set<string>): string | undefined {
  if (target.type !== Edit.SetChartValue && target.type !== Edit.SetTableCell) return;
  const shape = slide.shapes.find(s => s.id === target.shape);
  if (target.type === Edit.SetChartValue) {
    const series = shape?.chart?.[target.series - 1];
    const point = series?.points.find(p => p.point === target.point);
    if (!series || !point) return conflict();
    return contextTag([series.name, point.category ?? '', series.sourceRange ?? '']);
  }
  const label = (r: number, c: number) => linkedCells.has([target.slideId, target.shape, r, c].join('/'))
    ? '' : shape?.table?.[r - 1]?.[c - 1] ?? '';
  return contextTag([label(target.row, 1), label(1, target.column)]);
}

function cellSet(plan: SlideMetrics) {
  return new Set(plan.targets.flatMap(t => t.type === Edit.SetTableCell ? [[t.slideId, t.shape, t.row, t.column].join('/')] : []));
}

export function writeSlideMetrics(pkg: SlidesPackage, plan: SlideMetrics, summary: SlidesSummary): void {
  validate(plan);
  const byId = new Map(slideRefs(pkg).map(ref => [ref.id, summary.slides[ref.index]]));
  const linkedCells = cellSet(plan);
  const targets = plan.targets.map(target => ({
    ...target, axis: axisTag(byId.get(target.slideId) ?? invalid(), target, linkedCells),
  }));
  const json = JSON.stringify({ ...plan, targets });
  if (json.length > MAX_JSON) invalid();
  const doc = pkg.edit(presentationPart(pkg));
  const list = ensure(doc.documentElement, 'p:extLst');
  if (elements(list, 'p:ext').some(e => e.getAttribute('uri') === EXTENSION)) invalid();
  const ext = create(doc, 'p:ext', { uri: EXTENSION });
  const data = doc.createElementNS(NAMESPACE, 'lb:metrics');
  data.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:lb', NAMESPACE);
  data.textContent = json;
  ext.appendChild(data);
  list.appendChild(ext);
}

/** Transfer only the verified bindings. Leave unrelated extensions and their order untouched. */
export function replaceSlideMetrics(pkg: SlidesPackage, plan: SlideMetrics, summary: SlidesSummary) {
  readSlideMetrics(pkg);
  const list = el(pkg.edit(presentationPart(pkg)).documentElement, 'p:extLst');
  remove(elements(list, 'p:ext').find(e => e.getAttribute('uri') === EXTENSION));
  writeSlideMetrics(pkg, plan, summary);
}

export function readSlideMetrics(pkg: SlidesPackage): SlideMetrics | undefined {
  const list = el(pkg.xml(presentationPart(pkg)).documentElement, 'p:extLst');
  const entries = elements(list, 'p:ext').filter(e => e.getAttribute('uri') === EXTENSION);
  if (!entries.length) return undefined;
  const data = elements(entries[0])[0];
  const json = data?.textContent;
  if (entries.length !== 1 || data?.namespaceURI !== NAMESPACE || data.localName !== 'metrics' || !json || json.length > MAX_JSON) return invalid();
  try {
    const plan = JSON.parse(json);
    validate(plan);
    return plan;
  } catch { return invalid(); }
}

type Slide = SlidesSummary['slides'][number];
function currentValue(slide: Slide, item: MetricTarget): number | string {
  if (item.type === Edit.SetNotes) return slide.notes ?? conflict();
  const shape = slide.shapes.find(s => s.id === item.shape);
  if (!shape) return conflict();
  switch (item.type) {
    case Edit.SetText: return shape.text ?? conflict();
    case Edit.SetTableCell: return shape.table?.[item.row - 1]?.[item.column - 1] ?? conflict();
    case Edit.SetChartValue: return shape.chart?.[item.series - 1]?.points.find(p => p.point === item.point)?.value ?? conflict();
  }
}

function recompute(item: MetricTarget, text: string, plan: SlideMetrics, before: MetricValues, after: MetricValues, ranges: TextReplacement[]) {
  const fragments: string[] = [];
  let pos = 0, next = '';
  for (const span of item.spans) {
    const literal = text.slice(pos, pos + span.gap);
    fragments.push(literal);
    pos += span.gap;
    const display = (values: MetricValues) => displayMetric(values.get(span.key)!, plan.catalog[span.key], span.mode, plan.language, { catalog: plan.catalog, values });
    const old = display(before);
    if (!text.startsWith(old, pos)) return conflict();
    const replacement = display(after);
    if (old !== replacement) ranges.push({ start: pos, end: pos + old.length, text: replacement });
    next += literal + replacement;
    pos += old.length;
  }
  fragments.push(text.slice(pos));
  if (contextTag(fragments) !== item.context) return conflict();
  return { value: next + text.slice(pos), risk: fixedDecision(item.spans, fragments, plan.catalog, before, after) };
}

function changeAt(item: MetricTarget, page: Slide, before: number | string, after: number | string): MetricEdit {
  const name = item.type === Edit.SetText ? page.shapes.find(s => s.id === item.shape)?.name : undefined;
  const field = Object.values(MetricField).find(key => key === name);
  const base = { type: item.type, slide: page.slide, ...(item.type !== Edit.SetNotes ? { shape: item.shape } : {}) };
  const edit = item.type === Edit.SetChartValue
    ? { ...base, expectedValue: before, value: after, series: item.series, point: item.point }
    : { ...base, text: after, ...(item.type === Edit.SetTableCell ? { row: item.row, column: item.column } : {}) };
  return { ...base, before, after, edit, ...(field && { field }) };
}

export interface MetricPreview {
  inputs: { key: string; label: string; value: number; unit?: string }[];
  targets: number;
  changes: MetricEdit[];
  risks?: { slide: number; shape?: string; code: DecisionRisk }[];
}

/** Resolve by stable slide id. The current deck, never a hidden copy of the source, supplies the values. */
export function previewSlideMetrics(pkg: SlidesPackage, summary: SlidesSummary, update?: MetricChange): MetricPreview | undefined {
  if (update) requirePptPath(PptPath.Revision);
  try {
    return evaluateLinks(pkg, summary, update);
  } catch (error) {
    if (error instanceof SlidesEditError) throw error;
    return conflict();
  }
}

function evaluateLinks(pkg: SlidesPackage, summary: SlidesSummary, update?: MetricChange): MetricPreview | undefined {
  const plan = readSlideMetrics(pkg);
  if (!plan) return undefined;
  const refs = slideRefs(pkg);
  const byId = new Map(refs.map(ref => [ref.id, summary.slides[ref.index]]));
  if (byId.size !== refs.length || summary.slides.length !== refs.length) return conflict();
  const raw = new Map<string, number>();
  const sources = new Set<string>();
  const linkedCells = cellSet(plan);
  const checked = new Set<string>();
  const targets = plan.targets.map(item => {
    const slide = byId.get(item.slideId);
    if (!slide || item.axis !== axisTag(slide, item, linkedCells)) return conflict();
    if (item.type === Edit.SetChartValue) {
      const id = item.slideId + '/' + item.shape;
      if (!checked.has(id)) {
        const part = refs[slide.slide - 1].part;
        const shape = findShape(slideTree(pkg.xml(part)), item.shape);
        const chart = chartPart(pkg, part, shape);
        if (!chart || checkChartSource(pkg, chart) !== ChartCheck.Match) return conflict();
        checked.add(id);
      }
    }
    const value = currentValue(slide, item);
    const key = anchor(item);
    if (key && !plan.catalog[key].op && !sources.has(key) && item.type !== Edit.SetNotes) {
      const number = typeof value === 'number' ? value : Number(value);
      if (!validMetricNumber(number) || (typeof value === 'string'
        && value !== displayMetric(number, plan.catalog[key], item.spans[0].mode, plan.language))) return conflict();
      if (item.type === Edit.SetChartValue) sources.add(key);
      raw.set(key, number);
    }
    return { item, slide, value };
  });
  const before = evaluateMetrics(plan.catalog, raw);
  const inputs = [...raw].map(([key, value]) => ({ key, value, label: plan.catalog[key].label, unit: plan.catalog[key].unit }));
  if (update) {
    if (!raw.has(update.key) || raw.get(update.key) !== update.expectedValue || !validMetricNumber(update.value)) return conflict();
    if (!sources.has(update.key) && Number(displayMetric(update.value, plan.catalog[update.key], MetricDisplay.Plain, plan.language)) !== update.value) {
      throw new SlidesEditError('The current visible precision cannot store this value without rounding. Increase precision before editing.');
    }
    raw.set(update.key, update.value);
  }
  const after = update ? evaluateMetrics(plan.catalog, raw) : before;
  const changes: MetricEdit[] = [];
  const risks: NonNullable<MetricPreview['risks']> = [];
  for (const { item, slide, value } of targets) {
    const ranges: TextReplacement[] = [];
    let result: string | number;
    if (typeof value === 'number') {
      const key = anchor(item)!;
      if (before.get(key) !== value) return conflict();
      result = after.get(key) ?? conflict();
    } else {
      const candidate = recompute(item, value, plan, before, after, ranges);
      result = candidate.value;
      if (candidate.risk) risks.push({ slide: slide.slide, shape: item.type === Edit.SetNotes ? undefined : item.shape, code: candidate.risk });
    }
    if (result !== value) changes.push({ ...changeAt(item, slide, value, result), ...(ranges.length ? { ranges } : {}) });
  }
  if (changes.length > MAX_EDITS) throw new SlidesEditError('This linked update is too large for one undoable batch.');
  return { inputs, targets: targets.length, changes, ...(risks.length && { risks }) };
}
