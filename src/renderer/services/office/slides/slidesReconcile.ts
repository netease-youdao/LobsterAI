import diff from 'fast-diff';

import {
  compareProperty, decideRevision, type PropertyValue, type RevisionItem, type RevisionPolicy, RevisionStatus,
} from '../../../../shared/pptCreation/revision';
import { readSlides, type SlidesShapeSummary } from './slidesAgentOperations';
import { setChartValue } from './slidesChartData';
import { type ChartLabelEdit, setChartLabels } from './slidesChartLabels';
import { setNotes, type SlideRef, slideRefs, SlidesEditError } from './slidesDeck';
import { previewSlideMetrics, readSlideMetrics, replaceSlideMetrics } from './slidesMetricBindings';
import type { SlidesPackage } from './slidesPackage';
import { cellBody, ensureTextBody, findShape, setShapeBounds, slideTree } from './slidesShapes';
import { bodyText, formatLines, linesOf, replaceBodyRanges, setBodyText, type TextReplacement } from './slidesText';
import { descendants, el, emuFromPt, named } from './slidesXml';

const Field = {
  Text: 'text', Notes: 'notes', Color: 'color', Cell: 'cell', Point: 'value', Series: 'series', Category: 'category',
  X: 'x', Y: 'y', Width: 'width', Height: 'height',
} as const;
const METRICS = 'metrics';
const position = { x: Field.X, y: Field.Y, w: Field.Width, h: Field.Height } as const;
const formatting = new Set<string>([Field.Color, ...Object.values(position)]);
const incompatible = (): never => { throw new SlidesEditError('The revisions do not share an unambiguous page and object structure. Recheck the versions.'); };
const slot = (page: number, shape?: string) => page + '/' + (shape ?? Field.Notes);
type Write = (value: PropertyValue) => void;
type Property = { value: PropertyValue; write: Write; group?: string; slide: number; shape?: string; name?: string; property: string };

/** Keep formatting on unchanged runs, including a manual highlight between two revised amounts. */
function textChanges(before: string, after: string): TextReplacement[] | undefined {
  if (before.length + after.length > 8192) return;
  const a = linesOf(before), b = linesOf(after);
  if (a.length !== b.length || a.some((line, i) => line.level !== b[i].level)) return;
  const ranges: TextReplacement[] = [];
  let offset = 0;
  for (const [i, line] of a.entries()) {
    offset += line.level;
    let range: TextReplacement | undefined;
    for (const [type, value] of diff(line.text, b[i].text)) {
      if (type === diff.EQUAL) {
        range = undefined;
        offset += value.length;
        continue;
      }
      if (!range) {
        range = { start: offset, end: offset, text: '' };
        ranges.push(range);
      }
      if (type === diff.INSERT) range.text += value;
      else range.end = offset += value.length;
    }
    offset++;
  }
  return ranges;
}

function changeText(body: Element, next: string) {
  if (descendants(body, 'a:fld').length) return incompatible();
  const changes = textChanges(formatLines(bodyText(body)), next);
  if (changes) replaceBodyRanges(body, changes);
  else setBodyText(body, linesOf(next));
}

function directColor(shape: Element) {
  const body = named(shape, 'txBody');
  if (!body) return [];
  const runs = descendants(body, 'a:r');
  const nodes = runs.flatMap(run => el(run, 'a:rPr', 'a:solidFill', 'a:srgbClr') ?? []);
  if (runs.length !== nodes.length || nodes.some(node => !/^[0-9a-f]{6}$/i.test(node.getAttribute('val') ?? ''))) return [];
  return new Set(nodes.map(node => node.getAttribute('val'))).size === 1 ? nodes : [];
}

/** No content, media or relationships are imported wholesale. Build a list of writable scalar fields. */
function objectFields(pkg: SlidesPackage, ref: SlideRef, item: SlidesShapeSummary, fields: Map<string, Property>,
  labels: Map<string, { ref: SlideRef; id: string; edits: ChartLabelEdit[] }>, linked: Set<string>) {
  const key = slot(ref.id, item.id);
  const group = linked.has(key) ? METRICS : key;
  const shape = (edit = true) => findShape(slideTree(edit ? pkg.edit(ref.part) : pkg.xml(ref.part)), item.id);
  function add(property: string, value: PropertyValue, write: Write, dependency?: string) {
    fields.set(key + '/' + property, { slide: ref.index + 1, shape: item.id, name: item.name, property, value, write, group: dependency });
  }
  if (!item.group) for (const [axis, prop] of Object.entries(position)) {
    const value = item[prop];
    if (value !== undefined) add(prop, value, next => setShapeBounds(pkg, ref.part, shape(), { [axis]: emuFromPt(Number(next)) }));
  }
  if (named(shape(false), 'txBody')) {
    add(Field.Text, item.text ?? '', next => changeText(ensureTextBody(shape()), String(next)), linked.has(key) ? METRICS : undefined);
    const color = directColor(shape(false))[0]?.getAttribute('val');
    if (color) add(Field.Color, color, next => {
      const nodes = directColor(shape());
      if (!nodes.length) return incompatible();
      nodes.forEach(n => n.setAttribute('val', String(next)));
    });
  }
  item.table?.forEach((row, r) => row.forEach((text, c) => {
    add([Field.Cell, r + 1, c + 1].join('/'), text, next => {
      changeText(cellBody(shape(), r, c), String(next));
    }, group);
  }));
  function label(series: number, point: number, before: string) {
    return (value: PropertyValue) => {
      if (!labels.has(key)) labels.set(key, { ref, id: item.id, edits: [] });
      labels.get(key)!.edits.push({ series, point, before, value: String(value) });
    };
  }
  item.chart?.forEach(({ series, name, points }) => {
    add([Field.Series, series].join('/'), name, label(series, 0, name), group);
    for (const { point, category, value } of points) {
      if (category !== undefined) add([Field.Category, series, point].join('/'), category, label(series, point, category), group);
      if (value !== null) add([Field.Point, series, point].join('/'), value, next => {
        setChartValue(pkg, ref.part, shape(false), series, point, Number(next), value);
      }, group);
    }
  });
}

function snapshot(pkg: SlidesPackage, map: Map<number, number> = new Map()) {
  const refs = slideRefs(pkg);
  const summary = readSlides(pkg);
  const fields = new Map<string, Property>();
  const objects = new Map<string, string>();
  const labels = new Map<string, { ref: SlideRef; id: string; edits: ChartLabelEdit[] }>();
  const original = readSlideMetrics(pkg);
  const links = original && { ...original, targets: original.targets.map(t => ({ ...t, slideId: map.get(t.slideId) ?? t.slideId })) };
  const linked = new Set(links?.targets.map(t => slot(t.slideId, 'shape' in t ? t.shape : undefined)));
  const seen = new Set<number>();
  for (const raw of refs) {
    const ref = { ...raw, id: map.get(raw.id) ?? raw.id };
    if (!ref.id || seen.has(ref.id)) return incompatible();
    seen.add(ref.id);
    const slide = summary.slides[ref.index];
    const name = el(pkg.xml(ref.part).documentElement, 'p:cSld')?.getAttribute('name');
    objects.set(String(ref.id), JSON.stringify([name, slide.layout, slide.hidden]));
    const key = slot(ref.id);
    fields.set(key, { slide: slide.slide, property: Field.Notes, value: slide.notes ?? '', group: linked.has(key) ? METRICS : undefined,
      write: value => setNotes(pkg, ref.part, String(value), textChanges(slide.notes ?? '', String(value))) });
    for (const item of slide.shapes) {
      const id = slot(ref.id, item.id);
      if (!/^\d+$/.test(item.id) || objects.has(id)) return incompatible();
      objects.set(id, JSON.stringify([item.name, item.kind, item.group, item.placeholder, item.chart?.map(s => s.sourceRange)]));
      objectFields(pkg, ref, item, fields, labels, linked);
    }
  }
  const applyLabels = () => {
    for (const { ref, id, edits } of labels.values()) setChartLabels(pkg, ref.part, findShape(slideTree(pkg.xml(ref.part)), id), edits);
  };
  return { summary, objects, fields, links, applyLabels };
}

/** Keyed plans may reorder pages. A later user insertion or move in the current deck does not change its slide ids. */
function pageMapping(base: SlidesPackage, next: SlidesPackage) {
  function ids(pkg: SlidesPackage) {
    return slideRefs(pkg).map(ref => ({ id: ref.id, key: el(pkg.xml(ref.part).documentElement, 'p:cSld')?.getAttribute('name') ?? '' }));
  }
  const before = ids(base), after = ids(next);
  if (before.length !== after.length) return incompatible();
  const result = new Map<number, number>();
  if (![...before, ...after].some(row => row.key.startsWith('page.'))) return result;
  const index = new Map(before.map(row => [row.key, row.id]));
  for (const { key, id } of after) {
    if (!key.startsWith('page.') || !index.has(key)) return incompatible();
    result.set(id, index.get(key)!);
  }
  if (new Set(result.values()).size !== before.length) return incompatible();
  return result;
}

export function planReconciliation(base: SlidesPackage, current: SlidesPackage, next: SlidesPackage, policy: RevisionPolicy = {}) {
  const mapping = pageMapping(base, next);
  const a = snapshot(base), b = snapshot(current), c = snapshot(next, mapping);
  if (a.fields.size !== c.fields.size || a.objects.size !== c.objects.size ||
    [b, c].some(other => other.summary.slideWidth !== a.summary.slideWidth || other.summary.slideHeight !== a.summary.slideHeight)) return incompatible();
  for (const [id, signature] of a.objects) if (b.objects.get(id) !== signature || c.objects.get(id) !== signature) return incompatible();
  if (Boolean(a.links) !== Boolean(c.links) || JSON.stringify(a.links) !== JSON.stringify(b.links)) {
    throw new SlidesEditError('The active bindings changed. Check the current file or restore its original links before refreshing.');
  }
  if (a.links) {
    previewSlideMetrics(base, a.summary);
    previewSlideMetrics(next, c.summary);
  }
  const rows: RevisionItem[] = [];
  for (const [id, original] of a.fields) {
    const now = b.fields.get(id), future = c.fields.get(id);
    if (!future) return incompatible();
    // Preserve a mixed manual run style when the incoming deck has not changed that style.
    if (!now && original.property === Field.Color && future.value === original.value) continue;
    if (!now) return incompatible();
    if (now.value === original.value && future.value === original.value) continue;
    const group = original.group === METRICS || future.group === METRICS ? METRICS : original.group;
    rows.push({ id, slide: now.slide, shape: now.shape, name: now.name, property: now.property, group,
      base: original.value, current: now.value, incoming: future.value,
      status: compareProperty(original.value, now.value, future.value) });
  }
  // A period can appear outside an explicit metric span, e.g. in the cover or a source caption.
  // Never release those new labels on top of an old, locked data set.
  if (rows.some(row => row.group === METRICS && row.base !== row.incoming)) {
    for (const row of rows) if (row.base !== row.incoming && !formatting.has(row.property)) row.group = METRICS;
  }
  const preview = decideRevision(rows, policy, b.summary.slideCount);
  const apply = () => {
    if (!preview.canApply) throw new SlidesEditError('No approved, independent changes. Review the conflicts first.');
    const fresh = snapshot(current);
    if (fresh.fields.size !== b.fields.size || JSON.stringify(fresh.links) !== JSON.stringify(b.links)
      || [...b.objects].some(([id, signature]) => fresh.objects.get(id) !== signature)
      || [...b.fields].some(([id, field]) => fresh.fields.get(id)?.value !== field.value || fresh.fields.get(id)?.slide !== field.slide)) {
      throw new SlidesEditError('The document changed during review. Compare the versions again.');
    }
    const changes = rows.filter(r => r.status === RevisionStatus.Apply);
    const selected = new Map(changes.map(row => [row.id, row.incoming]));
    const { change } = current.transaction(() => {
      for (const item of changes) b.fields.get(item.id)!.write(item.incoming);
      b.applyLabels();
      if (c.links && changes.some(row => row.group === METRICS)) replaceSlideMetrics(current, c.links, readSlides(current));
      const result = snapshot(current);
      if (result.links) previewSlideMetrics(current, result.summary);
      for (const [id, field] of b.fields) {
        if (result.fields.get(id)?.value !== (selected.get(id) ?? field.value)) throw new SlidesEditError('Unexpected change in ' + id);
      }
    });
    return change;
  };
  return { preview, apply };
}
