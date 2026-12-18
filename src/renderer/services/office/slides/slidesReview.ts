import { SlidesShapeKind } from '../../../../shared/office/slides/slidesAgent';
import { readSlides, type SlidesSummary } from './slidesAgentOperations';
import { chartPart } from './slidesChartData';
import { ChartCheck, checkChartSource } from './slidesChartReview';
import { presentationPart, slideRefs } from './slidesDeck';
import { hasDetachedFlow } from './slidesFlow';
import { type MetricChange, type MetricPreview, previewSlideMetrics } from './slidesMetricBindings';
import { type Box, buildSlideView, type Fill, type ShapeView } from './slidesModel';
import type { SlidesPackage } from './slidesPackage';
import { shapeHandles, storedShapeId } from './slidesShapeIdentity';
import { slideTree } from './slidesShapes';
import { descendants, el, elements } from './slidesXml';

export const ReviewStatus = {
  Passed: 'passed', Failed: 'failed', Review: 'review', Unchecked: 'unchecked', NotApplicable: 'notApplicable',
} as const;
export type ReviewStatus = typeof ReviewStatus[keyof typeof ReviewStatus];
export const ReviewKind = {
  Structure: 'structure', Layout: 'layout', Charts: 'charts', Tables: 'tables', Metrics: 'metrics',
} as const;
export type ReviewKind = typeof ReviewKind[keyof typeof ReviewKind];
export const ReviewCode = {
  MissingPart: 'missingPart', MissingSlide: 'missingSlide', Duplicate: 'duplicate', MissingObject: 'missingObject',
  Outside: 'outside', Overlap: 'overlap', Contrast: 'contrast', LayoutSkipped: 'layoutSkipped',
  StaleChart: 'staleChart', ChartRange: 'chartRange', ChartSkipped: 'chartSkipped', Total: 'total', TableSkipped: 'tableSkipped',
  MetricConflict: 'metricConflict', Limit: 'limit', DetachedFlow: 'detachedFlow', FixedDecision: 'fixedDecision',
} as const;
export type ReviewCode = typeof ReviewCode[keyof typeof ReviewCode];
export interface SlideFinding {
  code: ReviewCode;
  status: ReviewStatus;
  slide?: number;
  shape?: string;
  other?: string;
  column?: number;
}
interface ReviewScope {
  total: number;
  checked: number;
  status: ReviewStatus;
}
export interface SlidesReview {
  slideCount: number;
  checks: Record<ReviewKind, ReviewScope>;
  issues: SlideFinding[];
  issueCount: number;
  metrics?: MetricPreview;
}

const MAX_PAGES = 100;
const MAX_SHAPES = 500;
const MAX_ISSUES = 60;
const { Passed, Failed, Unchecked, Review, NotApplicable } = ReviewStatus;
const priority: ReviewStatus[] = [NotApplicable, Passed, Unchecked, Review, Failed];

export function blocksLinkedUpdate(report: SlidesReview) {
  return report.checks.structure.status !== Passed || report.checks.charts.status === Failed ||
    report.checks.charts.status === Unchecked || report.checks.tables.status === Failed || report.checks.metrics.status !== Passed;
}

/** A warning on an imported file is not a safe identity for a newly published file. */
export function blocksSlideDelivery(report: SlidesReview) {
  return Object.entries(report.checks).some(([kind, check]) => {
    const critical = kind === ReviewKind.Structure || kind === ReviewKind.Charts || kind === ReviewKind.Metrics;
    return check.status === Failed || (critical && check.status !== Passed && check.status !== NotApplicable);
  });
}

function intersect(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return Math.max(0, w) * Math.max(0, h) / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
}

function luminance(color: string): number | undefined {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return undefined;
  const light = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return light[0] * 0.2126 + light[1] * 0.7152 + light[2] * 0.0722;
}

function lowContrast(shape: ShapeView, background: Fill): boolean {
  const fill = shape.fill.kind === 'none' ? background : shape.fill;
  const bg = fill.kind === 'solid' ? luminance(fill.color) : undefined;
  if (bg === undefined) return false;
  return Boolean(shape.text?.paragraphs.some(p => p.runs.some(run => {
    const fg = luminance(run.style.color);
    return run.text.trim() && fg !== undefined && !run.style.highlight
      && (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) < 3;
  })));
}

function layoutFindings(pkg: SlidesPackage, part: string, slide: number): SlideFinding[] {
  const view = buildSlideView(pkg, part);
  const findings: SlideFinding[] = [];
  const visible = view.shapes.filter(s => s.own);
  if (visible.length > MAX_SHAPES || !visible.length) return [{ code: ReviewCode.LayoutSkipped, slide, status: Unchecked }];
  const foreground: ShapeView[] = [];
  for (const item of visible) {
    const box = item.box;
    const text = item.text?.paragraphs.some(p => p.runs.some(run => run.text.trim()));
    const content = text || item.chart || item.table;
    if (!content && !item.image && !item.children) continue;
    const location = { slide, shape: item.id };
    if (box.x < -1 || box.y < -1 || box.x + box.w > view.width + 1 || box.y + box.h > view.height + 1) {
      findings.push({ ...location, code: ReviewCode.Outside, status: content ? Failed : Review });
    }
    if (box.rot || item.children) {
      findings.push({ ...location, code: ReviewCode.LayoutSkipped, status: Unchecked });
      continue;
    }
    if (!content) continue;
    if (text && lowContrast(item, view.background)) findings.push({ ...location, code: ReviewCode.Contrast, status: Review });
    for (const other of foreground) {
      if (intersect(box, other.box) > 0.12) {
        findings.push({ ...location, other: other.id, code: ReviewCode.Overlap, status: Review });
        break;
      }
    }
    foreground.push(item);
  }
  return findings;
}

function numericCell(raw: string): { value: number; uncertainty: number } | undefined {
  const clean = raw.trim().replace('−', '-');
  if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(clean)) return undefined;
  const value = Number(clean.replace(/,/g, ''));
  const decimals = clean.split('.')[1]?.length ?? 0;
  return Number.isFinite(value) ? { value, uncertainty: decimals ? 0.5 * 10 ** -decimals : 0 } : undefined;
}

/** Require at least two complete, explicitly terminated groups. Never sum detail and subtotal together. */
function totalGroups(rows: string[][]) {
  const groups: { entries: string[][]; total: string[] }[] = [];
  let pending: string[][] = [];
  const detail: string[][] = [];
  for (const row of rows.slice(1, -1)) {
    const name = row[0].trim();
    if (/^(?:小计|subtotal)$/i.test(name)) {
      if (!pending.length) return;
      groups.push({ entries: pending, total: row });
      pending = [];
    } else if (!name || /合计|总计|小计|total/i.test(name)) return;
    else { pending.push(row); detail.push(row); }
  }
  if (groups.length && (groups.length === 1 || pending.length)) return;
  return [...groups, { entries: detail, total: rows[rows.length - 1] }];
}

function checkSum(values: string[], target: string) {
  const entries = values.map(numericCell);
  const expected = numericCell(target);
  if (!expected || !entries.every(Boolean)) return;
  const sum = entries.reduce((n, cell) => n + cell!.value, 0);
  const tolerance = entries.reduce((n, cell) => n + cell!.uncertainty, expected.uncertainty);
  return Math.abs(sum - expected.value) <= tolerance + 1e-9;
}

/** Compare a displayed percentage with the full possible ratio interval after cell rounding. */
function attainment(actual: string, target: string, rate: string) {
  const a = numericCell(actual), b = numericCell(target);
  if (!a || !b) return;
  if (b.value === 0) return /^(?:不可比|不适用|N\/A|—)$/i.test(rate.trim());
  if (!/[%％]$/.test(rate.trim())) return;
  const shown = numericCell(rate.trim().slice(0, -1));
  if (!shown || Math.abs(b.value) <= b.uncertainty) return;
  const range = [a.value + a.uncertainty, a.value - a.uncertainty].flatMap(n =>
    [b.value + b.uncertainty, b.value - b.uncertainty].map(d => n / d * 100));
  const error = shown.uncertainty || 0.5;
  return Math.max(...range) >= shown.value - error - 1e-9 && Math.min(...range) <= shown.value + error + 1e-9;
}

function uniqueColumn(header: string[], pattern: RegExp) {
  const pos = header.flatMap((s, index) => pattern.test(s.trim()) ? [index] : []);
  return pos.length === 1 ? pos[0] : -1;
}

/** Only declared relationships participate. A point-in-time column is never a sum. */
export function checkTableTotals(table: string[][]): { columns: number; mismatches: number[]; skipped: number } {
  if (!table.some(row => /^(?:合计|总计|总和|total|grand total)$/i.test(row[0]?.trim()))) {
    return { columns: 0, mismatches: [] as number[], skipped: 0 };
  }
  const result = { columns: 0, mismatches: [] as number[], skipped: Math.max(1, (table[0]?.length ?? 1) - 1) };
  if (table.length < 3 || !table[0].length || table.some(row => row.length !== table[0].length)) return result;
  const total = table[table.length - 1];
  const groups = totalGroups(table);
  if (!groups || !/^(?:合计|总计|总和|total|grand total)$/i.test(total[0].trim())) return result;
  result.skipped *= groups.length;
  const actual = uniqueColumn(table[0], /^(?:实际|actual)$/i);
  const target = uniqueColumn(table[0], /^(?:目标|target)$/i);
  for (let col = 1; col < total.length; col++) {
    const label = table[0][col].trim();
    if (/^(?:时点[·・]|snapshot\b)/i.test(label)) {
      for (const group of groups) {
        if (/^(?:—|-|不汇总|N\/A)$/i.test(group.total[col].trim())) result.skipped--;
      }
      continue;
    }
    if (/^(?:达成率|目标达成率|target attainment)$/i.test(label)) {
      if (actual > 0 && target > 0) {
        result.skipped += table.length - 1 - groups.length;
        let invalid = false;
        for (const row of table.slice(1)) {
          const checked = attainment(row[actual], row[target], row[col]);
          if (checked === undefined) continue;
          result.skipped--;
          result.columns++;
          if (!checked) invalid = true;
        }
        if (invalid) result.mismatches.push(col + 1);
      }
      continue;
    }
    if (/%|％|占比|比率|增长率|完成率|均价|平均|单价|比例|环比|同比|\b(?:rate|ratio|average|percent(?:age)?|share|unit price)\b/i.test(table[0][col])) continue;
    const relationships = groups.map(({ entries, total }) => checkSum(entries.map(row => row[col]), total[col]));
    if (/^(?:差额[（(]实际[-−－]目标[）)]|实际[-−－]目标|actual\s*-\s*target)$/i.test(label)) {
      for (const row of table.slice(1)) {
        result.skipped++;
        // Equivalent form avoids reparsing signed decimals or throwing away their rounding intervals.
        relationships.push(actual > 0 && target > 0 ? checkSum([row[col], row[target]], row[actual]) : undefined);
      }
    }
    for (const match of relationships) if (match !== undefined) { result.columns++; result.skipped--; }
    if (relationships.includes(false)) result.mismatches.push(col + 1);
  }
  return result;
}

export function reviewSlides(pkg: SlidesPackage, update?: MetricChange, snapshot?: SlidesSummary): SlidesReview {
  const refs = slideRefs(pkg);
  const checks = {} as SlidesReview['checks'];
  for (const kind of Object.values(ReviewKind)) checks[kind] = { total: 0, checked: 0, status: NotApplicable };
  const report: SlidesReview = { slideCount: refs.length, checks, issues: [], issueCount: 0 };
  const record = (kind: ReviewKind, findings: SlideFinding[], total = 1, checked = total) => {
    const scope = checks[kind];
    scope.total += total;
    scope.checked += checked;
    if (scope.status === NotApplicable && checked) scope.status = Passed;
    for (const item of findings) {
      report.issueCount++;
      if (report.issues.length < MAX_ISSUES) report.issues.push(item);
      if (priority.indexOf(item.status) > priority.indexOf(scope.status)) scope.status = item.status;
    }
  };
  const presentation = pkg.xml(presentationPart(pkg));
  const count = elements(el(presentation.documentElement, 'p:sldIdLst'), 'p:sldId').length;
  const structural: SlideFinding[] = [];
  if (!count || count !== refs.length || new Set(refs.map(ref => ref.id)).size !== count || new Set(refs.map(ref => ref.part)).size !== count) {
    structural.push({ code: ReviewCode.MissingSlide, status: Failed });
  }
  const missingTypes = descendants(pkg.xml('[Content_Types].xml'), 'ct:Override').some(item => {
    const name = item.getAttribute('PartName')?.replace(/^\//, '');
    return !name || !pkg.has(name);
  });
  if (missingTypes || ['', ...pkg.parts].some(source => pkg.relationships(source).some(rel => !rel.external && !pkg.has(rel.target)))) {
    structural.push({ code: ReviewCode.MissingPart, status: Failed });
  }
  record(ReviewKind.Structure, structural);
  if (refs.length > MAX_PAGES) {
    for (const kind of [ReviewKind.Layout, ReviewKind.Charts, ReviewKind.Tables, ReviewKind.Metrics]) {
      record(kind, [{ code: ReviewCode.Limit, status: Unchecked }], kind === ReviewKind.Layout ? refs.length : 0, 0);
    }
    return report;
  }
  const summary = snapshot ?? readSlides(pkg);
  for (const { index, part } of refs) {
    const slide = index + 1;
    const handles = shapeHandles(slideTree(pkg.xml(part)));
    const nodes = new Map([...handles].map(([node, id]) => [id, node]));
    if ([...handles].some(([node, id]) => !id || storedShapeId(node) !== id)) {
      record(ReviewKind.Structure, [{ code: ReviewCode.Duplicate, slide, status: Review }], 0, 0);
    }
    try {
      const issues = layoutFindings(pkg, part, slide);
      if (hasDetachedFlow(nodes)) record(ReviewKind.Structure, [{ code: ReviewCode.DetachedFlow, status: Review, slide }], 0, 0);
      record(ReviewKind.Layout, issues, 1, issues.some(i => i.status === Unchecked) ? 0 : 1);
    } catch {
      record(ReviewKind.Layout, [{ code: ReviewCode.LayoutSkipped, status: Unchecked, slide }], 1, 0);
    }
    for (const shape of summary.slides[index].shapes) {
      const at = { slide, shape: shape.id };
      if (shape.kind === SlidesShapeKind.Chart) {
        const element = nodes.get(shape.id);
        const chart = element && chartPart(pkg, part, element);
        if (!chart || !pkg.has(chart)) {
          record(ReviewKind.Charts, [{ ...at, code: ReviewCode.MissingObject, status: Failed }]);
        } else {
          const result = checkChartSource(pkg, chart);
          if (result === ChartCheck.Unavailable) record(ReviewKind.Charts, [{ ...at, code: ReviewCode.ChartSkipped, status: Unchecked }], 1, 0);
          else if (result === ChartCheck.InvalidRange) record(ReviewKind.Charts, [{ ...at, code: ReviewCode.ChartRange, status: Failed }]);
          else record(ReviewKind.Charts, result === ChartCheck.Mismatch ? [{ ...at, code: ReviewCode.StaleChart, status: Failed }] : []);
        }
      }
      if (shape.table) {
        const { columns, skipped, mismatches } = checkTableTotals(shape.table);
        const issues: SlideFinding[] = mismatches.map(column => ({ ...at, code: ReviewCode.Total, status: Failed, column }));
        if (skipped) issues.push({ ...at, code: ReviewCode.TableSkipped, status: Unchecked });
        record(ReviewKind.Tables, issues, columns + skipped, columns);
      }
    }
  }
  try {
    report.metrics = previewSlideMetrics(pkg, summary, update);
    if (report.metrics) record(ReviewKind.Metrics, (report.metrics.risks ?? []).map(({ slide, shape }) => ({
      code: ReviewCode.FixedDecision, status: Review, slide, shape,
    })), report.metrics.targets);
  } catch {
    record(ReviewKind.Metrics, [{ code: ReviewCode.MetricConflict, status: Review }], 1, 0);
  }
  return report;
}
