import { SlidesAlignment, SlidesEditType, SlidesShapeKind } from '../../../../shared/office/slides/slidesAgent';
import { chartSeries, setChartValue } from './slidesChartData';
import {
  addSlide, deleteSlide, duplicateSlide, layoutAfter, layoutName, layoutOf, layouts, moveSlide, notesText, setNotes, type SlideRef, slideRefs,
  SlidesEditError, slideSize,
} from './slidesDeck';
import { type MetricEdit, previewSlideMetrics } from './slidesMetricBindings';
import { shapeBoxEmu } from './slidesModel';
import { numericReferences, reviewNumericChanges } from './slidesNumericReview';
import type { SlidesPackage } from './slidesPackage';
import { shapeHandles } from './slidesShapeIdentity';
import {
  addTextBox, cellBody, deleteShape, ensureTextBody, findShape, placeholderOf, setShapeBounds, shapeNameOf, shapesIn, shapeText,
  slideTree, tableOf, textBodies,
} from './slidesShapes';
import {
  bodyText, countInBody, findInBody, formatLines, formatRange, linesOf, paragraphsOf, replaceBodyRanges, replaceRange, setAlignment, setBodyText, setLevel, SlidesAlign,
  type TextStyleChange,
} from './slidesText';
import { el, elements, emuFromPt, named, ptFromEmu } from './slidesXml';

/** A shape as ppt_read reports it. */
export interface SlidesShapeSummary {
  id: string;
  shapeId?: string;
  name: string;
  kind: SlidesShapeKind;
  placeholder?: string;
  wrapText?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  table?: string[][];
  chart?: ReturnType<typeof chartSeries>;
  group?: string;
  textShapeIdsToRight?: string[];
}

export interface SlidesSummary {
  slideCount: number;
  slideWidth: number;
  slideHeight: number;
  layouts: string[];
  slides: {
    slide: number;
    layout: string;
    hidden?: boolean;
    notes?: string;
    shapes: SlidesShapeSummary[];
  }[];
}

const PLACEHOLDER_ROLE: Record<string, string> = {
  title: 'title', ctrTitle: 'title', subTitle: 'subtitle', body: 'body', obj: 'body', dt: 'date', ftr: 'footer', sldNum: 'slideNumber',
  pic: 'picture', tbl: 'table', chart: 'chart', dgm: 'diagram', media: 'media', clipArt: 'picture', hdr: 'header', sldImg: 'slideImage',
};

function kindOf(shape: Element): SlidesShapeKind {
  switch (shape.localName) {
    case 'pic': return SlidesShapeKind.Picture;
    case 'grpSp': return SlidesShapeKind.Group;
    case 'graphicFrame': {
      const uri = el(named(shape, 'graphic'), 'a:graphicData')?.getAttribute('uri') ?? '';
      if (uri.endsWith('/table')) return SlidesShapeKind.Table;
      if (uri.endsWith('/chart')) return SlidesShapeKind.Chart;
      return SlidesShapeKind.Other;
    }
    default: {
      const textBox = named(elements(shape)[0], 'cNvSpPr')?.getAttribute('txBox') === '1';
      return placeholderOf(shape) || textBox ? SlidesShapeKind.Text : SlidesShapeKind.Shape;
    }
  }
}

/** Parse "1-3,5" into positions from 0; everything when unset. */
export function slideSelection(spec: unknown, count: number): number[] {
  if (spec === undefined || spec === null || spec === '') return Array.from({ length: count }, (_, index) => index);
  const selected = new Set<number>();
  for (const part of String(spec).split(',')) {
    const range = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
    if (!range) throw new SlidesEditError(`"${String(spec)}" is not a slide list such as "1-3,5".`);
    const from = Number(range[1]);
    const to = Math.min(count, range[2] ? Number(range[2]) : from);
    for (let slide = Math.max(1, from); slide <= to; slide++) selected.add(slide - 1);
  }
  return [...selected].sort((a, b) => a - b);
}

function summarize(pkg: SlidesPackage, ref: SlideRef, shape: Element, group: Element | undefined, handles: Map<Element, string>): SlidesShapeSummary {
  const box = shapeBoxEmu(pkg, ref.part, shape);
  const ph = placeholderOf(shape);
  const table = tableOf(shape);
  const body = named(shape, 'txBody');
  const wrap = el(body, 'a:bodyPr')?.getAttribute('wrap');
  const text = body ? shapeText(shape) : undefined;
  return {
    id: handles.get(shape)!,
    shapeId: handles.get(shape)!,
    name: shapeNameOf(shape),
    kind: kindOf(shape),
    ...(wrap ? { wrapText: wrap !== 'none' } : {}),
    ...(ph ? { placeholder: PLACEHOLDER_ROLE[ph.getAttribute('type') ?? 'obj'] ?? ph.getAttribute('type') ?? 'body' } : {}),
    ...(box ? { x: ptFromEmu(box.x), y: ptFromEmu(box.y), width: ptFromEmu(box.w), height: ptFromEmu(box.h) } : {}),
    ...(text?.trim() ? { text } : {}),
    ...(table ? { table: elements(table, 'a:tr').map(row => elements(row, 'a:tc').map(cell => formatLines(bodyText(el(cell, 'a:txBody'))))) } : {}),
    chart: chartSeries(pkg, ref.part, shape),
    ...(group ? { group: handles.get(group) } : {}),
  };
}

export function readSlides(pkg: SlidesPackage, options: { slides?: unknown } = {}): SlidesSummary {
  const refs = slideRefs(pkg);
  const size = slideSize(pkg);
  return {
    slideCount: refs.length,
    slideWidth: ptFromEmu(size.cx),
    slideHeight: ptFromEmu(size.cy),
    layouts: [...new Set(layouts(pkg).map(layout => layout.name).filter(Boolean))],
    slides: slideSelection(options.slides, refs.length).map(index => {
      const ref = refs[index];
      const layout = layoutOf(pkg, ref.part);
      const notes = notesText(pkg, ref.part);
      const tree = slideTree(pkg.xml(ref.part));
      const handles = shapeHandles(tree);
      const shapes = shapesIn(tree).map(({ shape, group }) => summarize(pkg, ref, shape, group, handles));
      for (const chart of shapes) {
        if (chart.kind !== SlidesShapeKind.Chart || chart.group || chart.x === undefined || chart.y === undefined
          || !chart.width || !chart.height) continue;
        const right = chart.x + chart.width;
        const top = chart.y;
        const bottom = top + chart.height;
        const ids = shapes.filter(item => item.text && !item.group && item.x !== undefined && item.x >= right
          && item.y !== undefined && item.height && item.y < bottom && item.y + item.height > top).map(item => item.id);
        if (ids.length) chart.textShapeIdsToRight = ids;
      }
      return {
        slide: index + 1,
        layout: layout ? layoutName(pkg, layout) : '',
        ...(ref.hidden ? { hidden: true } : {}),
        ...(notes.trim() ? { notes } : {}),
        shapes,
      };
    }),
  };
}

/** The content view keeps data and chart/text relationships without exposing decoration as edit targets. */
export function slidesContent(summary: SlidesSummary) {
  return {
    slideCount: summary.slideCount,
    slides: summary.slides.map(({ shapes, ...slide }) => ({
      ...slide,
      shapes: shapes.filter(shape => shape.text || shape.table || shape.chart).map(shape => ({
        id: shape.id,
        shapeId: shape.id,
        ...(shape.text ? { text: shape.text } : {}),
        ...(shape.table ? { table: shape.table } : {}),
        ...(shape.chart ? { chart: shape.chart.map(series => ({
          ...series,
          points: series.points.map(point => ({
            ...point,
            ...(point.x != null ? { xReviewKey: `${slide.slide}/${shape.id}/series/${series.series}/point/${point.point}/x/${point.x}` } : {}),
            ...(point.size != null ? { sizeReviewKey: `${slide.slide}/${shape.id}/series/${series.series}/point/${point.point}/size/${point.size}` } : {}),
            ...(point.value !== null ? { reviewKey: `${slide.slide}/${shape.id}/series/${series.series}/point/${point.point}/${point.value}` } : {}),
          })),
        })) } : {}),
        ...(shape.textShapeIdsToRight ? { textShapeIdsToRight: shape.textShapeIdsToRight } : {}),
      })),
    })),
  };
}

const CONTENT_EDITS: ReadonlySet<unknown> = new Set([
  SlidesEditType.SetText, SlidesEditType.ReplaceText, SlidesEditType.SetTableCell, SlidesEditType.SetChartValue, SlidesEditType.SetNotes,
]);

/** One edit as the agent sends it; the fields each type uses are checked when it runs. */
export type SlidesAgentEdit = Record<string, unknown> & { type?: unknown };

export interface SlidesEditResult {
  applied: number;
  /** Slides (from 1, after all edits) and shapes the call changed. */
  changed: { slide: number; shape?: string }[];
  /** The slide to show afterwards, and the shape on it to select. */
  focus?: { slide: number; shape?: string };
}

/** Slides and shapes a ppt_edit reply echoes back; enough to check an edit, small enough to stay cheap. */
const MAX_EDIT_REPLY_SLIDES = 5;
const MAX_EDIT_REPLY_SHAPES = 30;

export interface EditedShapes {
  shapes: { slide: number; shape: string; text?: string; table?: string[][]; chart?: ReturnType<typeof chartSeries> }[];
  truncated?: true;
}

/** The changed slides to read back, as a ppt_read slide list; undefined when nothing changed. */
export function editedSlideList(changed: SlidesEditResult['changed']): string | undefined {
  const slides = [...new Set(changed.map(entry => entry.slide))].sort((a, b) => a - b).slice(0, MAX_EDIT_REPLY_SLIDES);
  return slides.length ? slides.join(',') : undefined;
}

/**
 * The text of the shapes an edit changed, as ppt_read reports it, so the agent can check its edit
 * without reading again. A slide changed as a whole (added, duplicated) lists all its text shapes.
 */
export function pickEditedShapes(summary: Partial<SlidesSummary>, changed: SlidesEditResult['changed']): EditedShapes {
  const wanted = new Map<number, Set<string> | 'all'>();
  for (const entry of changed) {
    const current = wanted.get(entry.slide);
    if (!entry.shape || current === 'all') wanted.set(entry.slide, 'all');
    else wanted.set(entry.slide, new Set([...(current ?? []), entry.shape]));
  }
  const shapes: EditedShapes['shapes'] = [];
  for (const slide of summary.slides ?? []) {
    const want = wanted.get(slide.slide);
    for (const shape of slide.shapes) {
      if (want !== 'all' && !want?.has(shape.id)) continue;
      if (!shape.text && !shape.table && !shape.chart) continue;
      if (shapes.length >= MAX_EDIT_REPLY_SHAPES) return { shapes, truncated: true };
      shapes.push({ slide: slide.slide, shape: shape.id, ...(shape.text ? { text: shape.text } : {}), ...(shape.table ? { table: shape.table } : {}), ...(shape.chart ? { chart: shape.chart } : {}) });
    }
  }
  return wanted.size > MAX_EDIT_REPLY_SLIDES ? { shapes, truncated: true } : { shapes };
}

const ALIGN: Record<string, typeof SlidesAlign[keyof typeof SlidesAlign]> = {
  [SlidesAlignment.Left]: SlidesAlign.Left, [SlidesAlignment.Center]: SlidesAlign.Center,
  [SlidesAlignment.Right]: SlidesAlign.Right, [SlidesAlignment.Justify]: SlidesAlign.Justify,
};

/** Typed access to one edit's fields, with the agent-facing messages for wrong ones. */
class EditReader {
  constructor(private readonly edit: SlidesAgentEdit) {}

  private value(name: string, required: boolean): unknown {
    const value = this.edit[name];
    if ((value === undefined || value === null) && required) throw new SlidesEditError(`"${name}" is required.`);
    return value ?? undefined;
  }

  text(name: string, required = true): string | undefined {
    const value = this.value(name, required);
    if (value !== undefined && typeof value !== 'string') throw new SlidesEditError(`"${name}" must be a string.`);
    return value as string | undefined;
  }

  number(name: string, required = true): number | undefined {
    const value = this.value(name, required);
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) throw new SlidesEditError(`"${name}" must be a number.`);
    return value as number | undefined;
  }

  /** A whole number from 1, such as a paragraph, row or occurrence. */
  ordinal(name: string, required = true): number | undefined {
    const value = this.number(name, required);
    if (value !== undefined && (!Number.isInteger(value) || value < 1)) throw new SlidesEditError(`"${name}" must be a whole number from 1.`);
    return value;
  }

  bool(name: string): boolean | undefined {
    const value = this.value(name, false);
    if (value !== undefined && typeof value !== 'boolean') throw new SlidesEditError(`"${name}" must be true or false.`);
    return value as boolean | undefined;
  }

  alignment(): typeof SlidesAlign[keyof typeof SlidesAlign] | undefined {
    const value = this.text('alignment', false);
    if (value !== undefined && !ALIGN[value]) throw new SlidesEditError('"alignment" must be left, center, right or justify.');
    return value === undefined ? undefined : ALIGN[value];
  }

  style(): TextStyleChange {
    const color = this.text('color', false);
    if (color !== undefined && !/^#?[0-9a-f]{6}$/i.test(color)) throw new SlidesEditError('"color" must look like #C00000.');
    const size = this.number('size', false);
    if (size !== undefined && (size < 1 || size > 4000)) throw new SlidesEditError('"size" must be between 1 and 4000 points.');
    const font = this.text('font', false);
    if (font !== undefined && !font.trim()) throw new SlidesEditError('"font" must not be empty.');
    const change: TextStyleChange = {
      bold: this.bool('bold'), italic: this.bool('italic'), underline: this.bool('underline'), strike: this.bool('strike'),
      color: color?.replace(/^#/, ''), size, font: font?.trim(),
    };
    for (const key of Object.keys(change) as (keyof TextStyleChange)[]) if (change[key] === undefined) delete change[key];
    return change;
  }
}

interface Touched {
  slideId: number;
  shape?: string;
}

function slideAt(pkg: SlidesPackage, value: unknown): SlideRef {
  const refs = slideRefs(pkg);
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new SlidesEditError('"slide" must be a slide number from 1.');
  const ref = refs[value - 1];
  if (!ref) throw new SlidesEditError(`There is no slide ${value}; the presentation has ${refs.length}.`);
  return ref;
}

/** The `occurrence`-th match of `find` across bodies, counting on from `seen`. */
function nthMatch(bodies: Element[], find: string, occurrence: number, seen = { count: 0 }) {
  for (const body of bodies) {
    const count = countInBody(body, find);
    if (seen.count + count >= occurrence) {
      const match = findInBody(body, find, occurrence - seen.count)!;
      return { paragraph: paragraphsOf(body)[match.paragraph], start: match.start, end: match.end };
    }
    seen.count += count;
  }
  return undefined;
}

function applyEdit(pkg: SlidesPackage, edit: SlidesAgentEdit, touched: Touched[], metric?: MetricEdit): void {
  const read = new EditReader(edit);
  /** The slide and shape the edit names, the slide opened for changing. */
  const target = (inferSingleChart = false) => {
    const ref = slideAt(pkg, edit.slide);
    const doc = pkg.edit(ref.part);
    const tree = slideTree(doc);
    let id = edit.shape;
    if (inferSingleChart && id === undefined) {
      const charts = [...shapeHandles(tree)].filter(([item]) => kindOf(item) === SlidesShapeKind.Chart).map(([, handle]) => handle);
      if (charts.length !== 1) {
        const ids = charts.join(', ');
        throw new SlidesEditError(ids ? `Specify a chart shape ID on slide ${edit.slide}: ${ids}.` : `No chart on slide ${edit.slide}.`);
      }
      id = charts[0];
    }
    const shape = findShape(tree, id);
    touched.push({ slideId: ref.id, shape: String(id) });
    return { ref, doc, shape };
  };
  switch (edit.type) {
    case SlidesEditType.SetText: {
      const text = read.text('text')!;
      const body = ensureTextBody(target().shape);
      if (metric?.ranges) replaceBodyRanges(body, metric.ranges);
      else setBodyText(body, linesOf(text));
      return;
    }
    case SlidesEditType.ReplaceText: {
      const find = read.text('find')!;
      const replacement = read.text('replace')!;
      if (!find) throw new SlidesEditError('"find" must not be empty.');
      const occurrence = read.ordinal('occurrence', false) ?? 1;
      if (edit.shape !== undefined && edit.slide === undefined) throw new SlidesEditError('"shape" needs "slide".');
      const seen = { count: 0 };
      for (const ref of edit.slide === undefined ? slideRefs(pkg) : [slideAt(pkg, edit.slide)]) {
        const tree = slideTree(pkg.xml(ref.part));
        for (const shape of edit.shape === undefined ? shapesIn(tree).map(item => item.shape) : [findShape(tree, edit.shape)]) {
          const match = nthMatch(textBodies(shape), find, occurrence, seen);
          if (!match) continue;
          pkg.edit(ref.part);
          replaceRange(match.paragraph, match.start, match.end, replacement);
          touched.push({ slideId: ref.id, shape: shapeHandles(tree).get(shape) });
          return;
        }
      }
      throw new SlidesEditError(`"${find}" was not found${occurrence > 1 ? ` ${occurrence} times` : ''}.`);
    }
    case SlidesEditType.FormatText: {
      const style = read.style();
      if (!Object.keys(style).length) throw new SlidesEditError('Give at least one of bold, italic, underline, strike, color, size or font.');
      const find = read.text('find', false);
      const occurrence = read.ordinal('occurrence', false) ?? 1;
      const paragraph = read.ordinal('paragraph', false);
      const bodies = textBodies(target().shape);
      if (!bodies.length) throw new SlidesEditError('That shape has no text.');
      if (find) {
        const match = nthMatch(bodies, find, occurrence);
        if (!match) throw new SlidesEditError(`"${find}" was not found in that shape.`);
        formatRange(match.paragraph, style, match.start, match.end);
      } else if (paragraph !== undefined) {
        const item = bodies.flatMap(paragraphsOf)[paragraph - 1];
        if (!item) throw new SlidesEditError(`That shape has no paragraph ${paragraph}.`);
        formatRange(item, style);
      } else {
        for (const item of bodies.flatMap(paragraphsOf)) formatRange(item, style);
      }
      return;
    }
    case SlidesEditType.FormatParagraph: {
      const alignment = read.alignment();
      const level = read.number('level', false);
      if (alignment === undefined && level === undefined) throw new SlidesEditError('Give alignment or level.');
      if (level !== undefined && (!Number.isInteger(level) || level < 0 || level > 8)) throw new SlidesEditError('"level" must be a whole number from 0 to 8.');
      const number = read.ordinal('paragraph', false);
      const paragraphs = textBodies(target().shape).flatMap(paragraphsOf);
      const items = number === undefined ? paragraphs : [paragraphs[number - 1]].filter(Boolean);
      if (!items.length) throw new SlidesEditError(number === undefined ? 'That shape has no text.' : `That shape has no paragraph ${number}.`);
      for (const item of items) {
        if (alignment !== undefined) setAlignment(item, alignment);
        if (level !== undefined) setLevel(item, level);
      }
      return;
    }
    case SlidesEditType.SetChartValue: {
      const { ref, shape } = target(true);
      setChartValue(pkg, ref.part, shape, read.ordinal('series')!, read.ordinal('point')!, read.number('value')!, read.number('expectedValue', false), edit.coordinate);
      return;
    }
    case SlidesEditType.SetTableCell: {
      const row = read.ordinal('row')!;
      const column = read.ordinal('column')!;
      const text = read.text('text')!;
      const body = cellBody(target().shape, row - 1, column - 1);
      if (metric?.ranges) replaceBodyRanges(body, metric.ranges);
      else setBodyText(body, linesOf(text));
      return;
    }
    case SlidesEditType.SetBounds: {
      const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(name => read.number(name, false));
      const wrapText = read.bool('wrapText');
      const changeBox = [x, y, w, h].some(value => value !== undefined);
      if (!changeBox && wrapText === undefined) throw new SlidesEditError('Give a position, a size or wrapText.');
      const { ref, shape } = target();
      // An existing vertical or horizontal line may round-trip its zero extent when moved.
      const current = w === 0 || h === 0 ? shapeBoxEmu(pkg, ref.part, shape) : undefined;
      if ((w !== undefined && (w < 0 || (w === 0 && current?.w !== 0)))
        || (h !== undefined && (h < 0 || (h === 0 && current?.h !== 0)))) {
        throw new SlidesEditError('"width" and "height" must be positive unless preserving an existing zero extent.');
      }
      if (wrapText !== undefined) {
        const props = el(named(shape, 'txBody'), 'a:bodyPr');
        if (!props) throw new SlidesEditError('wrapText requires a shape with a text body.');
        props.setAttribute('wrap', wrapText ? 'square' : 'none');
      }
      if (changeBox) setShapeBounds(pkg, ref.part, shape, {
        ...(x !== undefined ? { x: emuFromPt(x) } : {}), ...(y !== undefined ? { y: emuFromPt(y) } : {}),
        ...(w !== undefined ? { w: emuFromPt(w) } : {}), ...(h !== undefined ? { h: emuFromPt(h) } : {}),
      });
      return;
    }
    case SlidesEditType.DeleteShape: {
      const { doc, shape } = target();
      deleteShape(doc, shape);
      // The slide changed; the shape is gone.
      delete touched[touched.length - 1].shape;
      return;
    }
    case SlidesEditType.AddTextBox: {
      const text = read.text('text')!;
      const style = read.style();
      const alignment = read.alignment();
      const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(name => read.number(name, false));
      if ((width !== undefined && width <= 0) || (height !== undefined && height <= 0)) throw new SlidesEditError('"width" and "height" must be positive.');
      const ref = slideAt(pkg, edit.slide);
      const size = slideSize(pkg);
      const w = width !== undefined ? emuFromPt(width) : Math.round(size.cx * 0.6);
      const h = emuFromPt(height ?? 40);
      const doc = pkg.edit(ref.part);
      const id = addTextBox(doc, slideTree(doc), {
        x: x !== undefined ? emuFromPt(x) : (size.cx - w) / 2,
        y: y !== undefined ? emuFromPt(y) : (size.cy - h) / 2,
        w, h,
      }, text, style, alignment);
      touched.push({ slideId: ref.id, shape: id });
      return;
    }
    case SlidesEditType.AddSlide: {
      const refs = slideRefs(pkg);
      const after = read.number('after', false) ?? refs.length;
      if (!Number.isInteger(after) || after < 0 || after > refs.length) throw new SlidesEditError(`"after" must be a slide number from 0 to ${refs.length}.`);
      const wanted = read.text('layout', false);
      const all = layouts(pkg);
      const layout = wanted !== undefined
        ? (all.find(item => item.name === wanted) ?? all.find(item => item.name.toLowerCase() === wanted.trim().toLowerCase()))?.part
        : layoutAfter(pkg, refs[Math.max(0, after - 1)]?.part);
      if (!layout) {
        throw new SlidesEditError(wanted !== undefined ? `There is no layout "${wanted}"; the layouts are: ${all.map(item => item.name).join(', ')}.` : 'The presentation has no layouts.');
      }
      const ref = addSlide(pkg, { layout, after: after - 1, title: read.text('title', false), body: read.text('body', false) });
      touched.push({ slideId: ref.id });
      return;
    }
    case SlidesEditType.DuplicateSlide:
      touched.push({ slideId: duplicateSlide(pkg, slideAt(pkg, edit.slide).index).id });
      return;
    case SlidesEditType.DeleteSlide:
      deleteSlide(pkg, slideAt(pkg, edit.slide).index);
      return;
    case SlidesEditType.MoveSlide: {
      const ref = slideAt(pkg, edit.slide);
      const position = read.ordinal('position')!;
      const count = slideRefs(pkg).length;
      if (position > count) throw new SlidesEditError(`"position" must be from 1 to ${count}.`);
      moveSlide(pkg, ref.index, position - 1);
      touched.push({ slideId: ref.id });
      return;
    }
    case SlidesEditType.SetNotes: {
      const ref = slideAt(pkg, edit.slide);
      setNotes(pkg, ref.part, read.text('text')!, metric?.ranges);
      touched.push({ slideId: ref.id });
      return;
    }
    default:
      throw new SlidesEditError(`Unknown edit type "${String(edit.type)}".`);
  }
}

/** Apply agent edits in order. Run it inside a package transaction: a refused edit throws halfway. */
export function applySlidesEdits(pkg: SlidesPackage, edits: unknown, keepReferences?: unknown, preserveLayout = false): SlidesEditResult {
  if (!Array.isArray(edits) || !edits.length) throw new SlidesEditError('"edits" must be a non-empty list.');
  if (edits.length > 200) throw new SlidesEditError('At most 200 edits per call.');
  const linked = edits.some(edit => edit?.type === SlidesEditType.SetMetric);
  let batch = edits;
  let linkedChanges: MetricEdit[] | undefined;
  if (linked) {
    const [request] = edits;
    if (edits.length !== 1 || Object.keys(request).some(key => !['type', 'metricKey', 'expectedValue', 'value'].includes(key))) {
      throw new SlidesEditError('Send a linked update alone, without a shape or slide restriction.');
    }
    const read = new EditReader(request);
    const preview = previewSlideMetrics(pkg, readSlides(pkg), {
      key: read.text('metricKey')!, value: read.number('value')!, expectedValue: read.number('expectedValue')!,
    });
    if (!preview?.changes.length) throw new SlidesEditError('No matching linked metric changed.');
    if (preview.risks?.length) {
      const first = preview.risks[0];
      throw new SlidesEditError('Slide ' + first.slide + ' has a fixed conclusion (' + first.code +
        ') that may no longer hold. Revise the wording and its metric links together on a copy.');
    }
    linkedChanges = preview.changes;
    batch = linkedChanges.map(item => item.edit);
  }
  if (preserveLayout && batch.some(edit => !CONTENT_EDITS.has(edit?.type))) {
    throw new SlidesEditError('Layout-preserving edits can change only text, notes, table cells and chart points. Keep the existing shapes. For a requested structural or formatting change, pass preserveLayout:false.');
  }
  // A linked change has exact, value-checked targets. Unrelated equal literals are not references.
  const reviewNumbers = !linked && batch.some(edit => edit?.type === SlidesEditType.SetChartValue || edit?.type === SlidesEditType.SetText
    || edit?.type === SlidesEditType.ReplaceText || edit?.type === SlidesEditType.SetTableCell);
  const before = reviewNumbers ? numericReferences(pkg) : undefined;
  const touched: Touched[] = [];
  batch.forEach((raw: unknown, index) => {
    if (!raw || typeof raw !== 'object') throw new SlidesEditError(`Edit ${index + 1} is not an object.`);
    let edit = raw as SlidesAgentEdit;
    try {
      if (edit.shapeId !== undefined) {
        if (edit.shape !== undefined && String(edit.shape) !== String(edit.shapeId)) throw new SlidesEditError('Conflicting shape and shapeId.');
        edit = { ...edit, shape: edit.shapeId };
      }
      applyEdit(pkg, edit, touched, linkedChanges?.[index]);
    } catch (error) {
      if (error instanceof SlidesEditError) throw new SlidesEditError(`Edit ${index + 1} (${String(edit.type)}): ${error.message}`, error.code);
      throw error;
    }
  });
  if (before) reviewNumericChanges(before, numericReferences(pkg), keepReferences);
  if (linked) {
    const check = previewSlideMetrics(pkg, readSlides(pkg));
    if (check?.inputs.find(item => item.key === edits[0].metricKey)?.value !== edits[0].value) {
      throw new SlidesEditError('Linked update did not round-trip at the requested precision.');
    }
  }
  const positions = new Map(slideRefs(pkg).map(ref => [ref.id, ref.index + 1]));
  const changed: SlidesEditResult['changed'] = [];
  for (const item of touched) {
    const slide = positions.get(item.slideId);
    if (slide === undefined || changed.some(other => other.slide === slide && other.shape === item.shape)) continue;
    changed.push({ slide, ...(item.shape ? { shape: item.shape } : {}) });
  }
  // Show the last change; on its slide, select the shape changed last.
  const last = changed[changed.length - 1];
  const focus = last && (last.shape ? last : [...changed].reverse().find(item => item.slide === last.slide && item.shape) ?? last);
  return { applied: batch.length, changed, ...(focus ? { focus } : {}) };
}
