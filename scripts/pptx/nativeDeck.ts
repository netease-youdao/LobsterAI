import PptxGenJS from 'pptxgenjs';

import { readSlides, type SlidesShapeSummary } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { connectFlow } from '../../src/renderer/services/office/slides/slidesFlow';
import {
  bindMetric, type MetricLocation, type MetricTarget, writeSlideMetrics,
} from '../../src/renderer/services/office/slides/slidesMetricBindings';
import type { SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { shapeNameOf, shapesIn, slideTree } from '../../src/renderer/services/office/slides/slidesShapes';
import { el } from '../../src/renderer/services/office/slides/slidesXml';
import { SlidesEditType as Edit, SlidesShapeKind } from '../../src/shared/office/slides/slidesAgent';
import { MetricLanguage, metricTokens } from '../../src/shared/pptCreation/metrics';
import { backdrop } from './files';
import { type Contents, type Illustration, layoutPage, PictureName, resolvePalette } from './layout';
import { layoutSequence } from './layoutSequence';
import { finalizeNewPresentation, openPresentation } from './nativePackage';
import { ChartType, type PreparedPlan } from './plan';
import { assertReady } from './verify';

const Point = 72;
const ChartName = 'chart-data';
const TableName = 'data-table';
const inches = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) =>
  ({ x: x / Point, y: y / Point, w: w / Point, h: h / Point });
export interface FrameTransform {
  (frame: Contents, index: number, plan: PreparedPlan): Contents;
  canvas?: { width: number; height: number };
}

function render(deck: PptxGenJS, plan: PreparedPlan, contents: Contents, index: number, font: string, colors: ReturnType<typeof resolvePalette>) {
  const slide = deck.addSlide();
  slide.background = { color: contents.background };
  const { table, chart } = contents;
  contents.marks?.forEach((m, i) => {
    slide.addShape(deck.ShapeType[m.shape], {
      objectName: 'ornament-' + i, ...inches(m), fill: { color: m.color }, line: { transparency: 100 },
    });
  });
  for (const [objectName, photo] of [[PictureName.Main, contents.photo], [PictureName.Companion, contents.companion]] as const) {
    if (!photo) continue;
    slide.addImage({ data: 'data:image/png;base64,' + photo.image.png.toString('base64'), ...inches(photo.box),
      objectName, altText: photo.alt });
  }
  for (const item of contents.text) {
    slide.addText(item.value, {
      ...inches(item), objectName: item.name, color: item.color, fontFace: item.font ?? font, fontSize: item.size, bold: item.bold,
      // Text margins in the pinned writer use left, right, bottom, top (different from table cells).
      margin: [0, 0, item.align === 'bottom' ? item.size * 0.18 : 0, item.align === 'top' ? item.size * 0.18 : 0],
      paraSpaceAfter: 0, paraSpaceBefore: 0, wrap: true, valign: item.align,
      align: item.horizontal ?? (item.name.startsWith('node-') || item.name.startsWith('condition-') ? 'center' : item.right ? 'right' : 'left'),
      ...(item.name.startsWith('node-') && { fill: { color: item.fill ?? colors.tint } }),
    });
  }
  if (table) {
    const rows = table.rows.map((row, r) => row.map((pattern, c) => {
      const value = plan.format(pattern);
      const total = (r === table.rows.length - 1 && /^(?:总计|合计|grand total|total)$/i.test(row[0]))
        || (r === 1 && row.some(cell => metricTokens(cell).some(t => plan.catalog[t.key]?.position === 1)));
      const number = c > 0 && table.rows.slice(1).every(other => /^(?:[+−-]?\d[\d,.]*%?|—)$/.test(plan.format(other[c])));
      const options: PptxGenJS.TableCellProps = {
        align: number ? 'right' : 'left', bold: !r || total, color: !r ? 'FFFFFF' : total ? colors.accent : colors.ink,
        fill: { color: !r ? colors.ink : total ? colors.tint : r % 2 === 0 ? colors.paper : 'FFFFFF' },
      };
      return { text: value, options };
    }));
    slide.addTable(rows, {
      ...inches(table.box), objectName: TableName, colW: table.weights.map(w => w / Point), rowH: table.box.h / rows.length / Point,
      fontFace: font, fontSize: table.size, autoPage: false, valign: 'middle', margin: [0.04, 0.15, 0.04, 0.15],
      border: { type: 'solid', color: 'D3DCDB', pt: 0.55 },
    });
  }
  if (chart) {
    const { data } = chart;
    const series = data.series.map(s => ({ name: s.name, labels: [...data.labels], values: s.values.map(plan.point) }));
    const bar = data.type === ChartType.Bar;
    // Numeric caches and source cells keep their precision. Percentages already use percentage points.
    const format = data.decimals === undefined ? 'General' : data.decimals ? '0.' + '0'.repeat(data.decimals) : '0';
    // Keep small automatic ticks distinct, including after someone edits the workbook.
    const ticks = data.decimals ? format + '#'.repeat(10 - data.decimals) : 'General';
    slide.addChart(bar ? deck.ChartType.bar : deck.ChartType.line, series, {
      ...inches(chart.box), objectName: ChartName, chartColors: series.length === 1 ? [colors.accent] : [...colors.series],
      barDir: 'col', barGrouping: 'clustered', lineSize: 3, lineDataSymbol: 'circle', lineDataSymbolSize: 8,
      showLegend: true, legendPos: 'b', legendFontFace: font, legendFontSize: 16, legendColor: colors.ink,
      showTitle: false, showValue: bar || series.length === 1, dataLabelPosition: bar ? 'outEnd' : 't',
      dataLabelFormatCode: format, valAxisLabelFormatCode: ticks,
      ...(data.unit && { showValAxisTitle: true, valAxisTitle: data.unit, valAxisTitleFontFace: font,
        valAxisTitleColor: colors.ink, valAxisTitleFontSize: 14, valAxisTitleRotate: 270 }),
      dataLabelColor: colors.ink, dataLabelFontBold: true, dataLabelFontSize: 16, dataLabelFontFace: font,
      valAxisLabelFontSize: 14, valAxisLabelColor: colors.muted, catAxisLabelFontSize: 16, catAxisLabelFontFace: font,
      catAxisLabelColor: colors.ink, catAxisLineShow: false, valAxisLineShow: false, valGridLine: { color: 'D8E0E2', size: 0.7 },
      catAxisMajorTickMark: 'none', valAxisMajorTickMark: 'none',
    });
  }
  const notes = plan.pages[index].notes;
  if (notes) slide.addNotes(plan.format(notes));
}

/** Check the actual document independently of writer return codes. Build links only after ids are final. */
export function verifyContents(pkg: SlidesPackage, plan: PreparedPlan, frames: Contents[]): MetricTarget[] {
  const summary = readSlides(pkg);
  const refs = slideRefs(pkg);
  if (summary.slideCount !== frames.length || frames.length !== plan.pages.length) throw new Error('Slide count changed during export.');
  const targets: MetricTarget[] = [];
  function add(where: MetricLocation, pattern: string) {
    if (metricTokens(pattern).length) targets.push(bindMetric(where, pattern));
  }
  for (const [index, frame] of frames.entries()) {
    const slideId = refs[index].id;
    const page = summary.slides[index];
    const mismatch = (object: string): never => { throw new Error('Missing or changed ' + object + ' on slide ' + page.slide); };
    const shapes = new Map(page.shapes.map(s => [s.name, s]));
    const objects = [frame.chart, frame.table, frame.photo, frame.companion].filter(Boolean).length;
    if (shapes.size !== page.shapes.length ||
      shapes.size !== frame.text.length + (frame.marks?.length ?? 0) + (frame.connections?.length ?? 0) + objects) mismatch('object count');
    const shape = (name: string): SlidesShapeSummary => shapes.get(name) ?? mismatch(name);
    for (const item of frame.text) {
      const element = shape(item.name);
      if (element.text !== item.value) mismatch(item.name);
      add({ slideId, type: Edit.SetText, shape: element.id }, item.pattern);
    }
    const notes = plan.pages[index].notes;
    if (notes) {
      if (page.notes !== plan.format(notes)) mismatch('notes');
      add({ slideId, type: Edit.SetNotes }, notes);
    }
    if (frame.photo && shape(PictureName.Main).kind !== SlidesShapeKind.Picture) mismatch(PictureName.Main);
    if (frame.companion && shape(PictureName.Companion).kind !== SlidesShapeKind.Picture) mismatch(PictureName.Companion);
    if (frame.table) {
      const item = shape(TableName);
      if (item.table?.length !== frame.table.rows.length) mismatch(TableName);
      frame.table.rows.forEach((row, r) => {
        if (item.table?.[r]?.length !== row.length) mismatch(TableName);
        row.forEach((pattern, c) => {
          if (item.table?.[r][c] !== plan.format(pattern)) mismatch('cell ' + [r + 1, c + 1].join(','));
          add({ slideId, type: Edit.SetTableCell, shape: item.id, row: r + 1, column: c + 1 }, pattern);
        });
      });
    }
    if (frame.chart) {
      const item = shape(ChartName);
      const { series, labels } = frame.chart.data;
      if (item.chart?.length !== series.length) mismatch(ChartName);
      series.forEach((expected, s) => {
        const actual = item.chart?.[s];
        if (actual?.name !== expected.name || actual.points.length !== labels.length) mismatch('chart series');
        expected.values.forEach((pattern, p) => {
          const point = actual?.points[p];
          if (point?.value !== plan.point(pattern) || point.category !== labels[p] || point.point !== p + 1) mismatch('chart point');
          if (typeof pattern === 'string') add({ slideId, type: Edit.SetChartValue, shape: item.id, series: s + 1, point: p + 1 }, pattern);
        });
      });
    }
  }
  return targets;
}

export async function createPresentation(plan: PreparedPlan, assets: ReadonlyMap<string, Illustration> = new Map(), transform?: FrameTransform) {
  const deck = new PptxGenJS();
  const canvas = transform?.canvas;
  if (canvas) {
    const layout = 'TEMPLATE';
    deck.defineLayout({ name: layout, width: canvas.width / Point, height: canvas.height / Point });
    deck.layout = layout;
  } else deck.layout = 'LAYOUT_WIDE';
  deck.title = plan.title;
  deck.author = 'LobsterAI';
  deck.company = '';
  const font = plan.language === MetricLanguage.Chinese ? (process.platform === 'win32' ? 'Microsoft YaHei' : 'PingFang SC') : 'Arial';
  deck.theme = { headFontFace: font, bodyFontFace: font };
  const frames: Contents[] = transform ? [] : layoutSequence(plan, assets);
  // A reviewed template controls its own slots and cannot be optimised across slides.
  if (transform) for (const i of plan.pages.keys()) frames.push(transform(layoutPage(plan, i, assets, frames, true), i, plan));
  const colors = resolvePalette(plan, assets);
  for (const [i, frame] of frames.entries()) {
    if (frame.photo?.bleed) frame.photo.image = await backdrop(frame.photo.image);
    render(deck, plan, frame, i, font, colors);
  }
  const pkg = finalizeNewPresentation(new Uint8Array(await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer));
  for (const { part, index } of slideRefs(pkg)) {
    const key = plan.pages[index].id;
    if (key) el(pkg.edit(part).documentElement, 'p:cSld')!.setAttribute('name', 'page.' + key);
    const connections = frames[index].connections;
    if (connections) {
      const tree = slideTree(pkg.edit(part));
      const nodes = new Map(shapesIn(tree).map(({ shape }) => [shapeNameOf(shape), shape]));
      for (const { from, to, returning } of connections) {
        connectFlow(tree, nodes.get('node-' + from)!, nodes.get('node-' + to)!, returning ? colors.series[2] : colors.accent, returning);
      }
    }
  }
  const targets = verifyContents(pkg, plan, frames);
  if (targets.length) writeSlideMetrics(pkg, { language: plan.language, catalog: plan.catalog, targets }, readSlides(pkg));
  const bytes = pkg.toBytes();
  const saved = openPresentation(bytes, true);
  verifyContents(saved, plan, frames);
  const report = assertReady(saved, targets.length);
  const inputs = report.metrics?.inputs ?? [];
  if (inputs.length !== plan.raw.size || inputs.some(item => plan.raw.get(item.key) !== item.value)) {
    throw new Error('Input precision was lost. Add a precise numeric anchor or increase decimals.');
  }
  const layouts = frames.map((frame, i) => ({ slide: i + 1, attempts: frame.attempts, arrangement: frame.arrangement }));
  const alternatives = frames.map(frame => transform ? [] : frame.alternatives ?? []);
  return { bytes, report, layouts, alternatives };
}
