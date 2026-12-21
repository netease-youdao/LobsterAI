import { chartPart, sourceCell } from './slidesChartData';
import { ChartCheck, checkChartSource } from './slidesChartReview';
import { SlidesEditError } from './slidesDeck';
import { RelType, SlidesPackage } from './slidesPackage';
import { descendants, el, elements, relationshipId } from './slidesXml';

export interface ChartLabelEdit { series: number; point: number; before: string; value: string }
const unsupported = (): never => { throw new SlidesEditError('Cannot safely refresh the chart labels and their source cells.'); };

/** A category often feeds every series. Stage by worksheet cell, then verify the entire chart. */
export function setChartLabels(pkg: SlidesPackage, slide: string, shape: Element, edits: ChartLabelEdit[]) {
  const part = chartPart(pkg, slide, shape) ?? unsupported();
  if (checkChartSource(pkg, part) !== ChartCheck.Match) return unsupported();
  const xml = pkg.edit(part);
  const embedded = pkg.target(part, relationshipId(el(xml.documentElement, 'c:externalData'), 'id')) ?? unsupported();
  for (const other of pkg.parts) {
    if (other !== part && other.endsWith('.xml') && pkg.relationships(other).some(r => !r.external && r.target === embedded)) return unsupported();
  }
  const book = SlidesPackage.open(pkg.bytes(embedded)!, pkg.codec, 32 * 1024 * 1024);
  const root = book.relationships('').find(r => r.type === RelType.OfficeDocument && !r.external)?.target ?? unsupported();
  const sheets = descendants(book.xml(root), 's:sheet');
  if (sheets.length !== 1) return unsupported();
  const tab = book.target(root, relationshipId(sheets[0], 'id')) ?? unsupported();
  const cells = descendants(book.xml(tab), 's:c');
  const strings = book.relationships(root).find(r => !r.external && r.type.endsWith('/sharedStrings'))?.target ?? unsupported();
  const texts = descendants(book.edit(strings), 's:si');
  const series = descendants(xml, 'c:ser');
  const updates = new Map<Element, string>();
  for (const item of edits) {
    const title = item.point === 0;
    const field = el(series[item.series - 1], title ? 'c:tx' : 'c:cat');
    const ref = el(field, 'c:strRef') ?? el(field, 'c:multiLvlStrRef');
    const cache = el(ref, 'c:strCache') ?? el(ref, 'c:multiLvlStrCache', 'c:lvl');
    const index = title ? 1 : item.point;
    const point = elements(cache, 'c:pt').find(pt => pt.getAttribute('idx') === String(index - 1));
    const value = el(point, 'c:v');
    const pos = sourceCell(el(ref, 'c:f')?.textContent ?? '', index);
    if (!value || value.textContent !== item.before || pos.sheet !== sheets[0].getAttribute('name')) return unsupported();
    const cell = cells.find(c => c.getAttribute('r') === pos.address);
    const id = el(cell, 's:v')?.textContent;
    if (!id || cell?.getAttribute('t') !== 's' || cells.some(c => c !== cell && c.getAttribute('t') === 's' && el(c, 's:v')?.textContent === id)) {
      return unsupported();
    }
    const text = el(texts[Number(id)], 's:t');
    if (!text || text.textContent !== item.before || (updates.has(text) && updates.get(text) !== item.value)) return unsupported();
    updates.set(text, item.value);
    value.textContent = item.value;
    if (title) {
      const tables = book.parts.filter(name => /^xl\/tables\/[^/]+\.xml$/.test(name));
      if (tables.length > 1 || pos.row !== 1) return unsupported();
      if (tables.length) {
        const column = descendants(book.edit(tables[0]), 's:tableColumn')[pos.column - 1];
        if (column?.getAttribute('name') !== item.before) return unsupported();
        column.setAttribute('name', item.value);
      }
    }
  }
  for (const [node, replacement] of updates) node.textContent = replacement;
  pkg.put(embedded, book.toBytes());
  if (checkChartSource(pkg, part) !== ChartCheck.Match) return unsupported();
}
