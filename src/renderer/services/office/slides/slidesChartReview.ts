import { parseRangeReference } from '../sheet/sheetAddress';
import { sourceCell, sourceRange } from './slidesChartData';
import { RelType, SlidesPackage } from './slidesPackage';
import { descendants, el, elements, relationshipId } from './slidesXml';

export const ChartCheck = { Match: 'match', Mismatch: 'mismatch', InvalidRange: 'invalidRange', Unavailable: 'unavailable' } as const;
export type ChartCheck = typeof ChartCheck[keyof typeof ChartCheck];

function rangeCheck(series: Element, tag: string, cells: Map<string, Element>, strings: string[]): ChartCheck {
  const group = el(series, tag);
  const numbers = el(group, 'c:numRef');
  const stringsRef = el(group, 'c:strRef');
  const levels = el(group, 'c:multiLvlStrRef');
  const ref = numbers ?? stringsRef ?? levels;
  const formula = el(ref, 'c:f')?.textContent?.trim() ?? '';
  const range = sourceRange(formula);
  if (!range || range.dx < 0 || range.dy < 0 || (range.dx && range.dy)) return ChartCheck.Unavailable;
  const levelsCache = el(levels, 'c:multiLvlStrCache');
  if (levels && elements(levelsCache, 'c:lvl').length !== 1) return ChartCheck.Unavailable;
  const cache = el(numbers, 'c:numCache') ?? el(stringsRef, 'c:strCache') ?? el(levelsCache, 'c:lvl');
  const points = elements(cache, 'c:pt');
  if (!points.length || points.length > 5000) return ChartCheck.Unavailable;
  const count = el(levelsCache ?? cache, 'c:ptCount')?.getAttribute('val');
  if (count !== undefined && count !== null && Number(count) !== range.dx + range.dy + 1) return ChartCheck.Mismatch;
  const indices = new Set<number>();
  let missing = points.length !== range.dx + range.dy + 1;
  for (const point of points) {
    const index = Number(point.getAttribute('idx') ?? NaN);
    if (!Number.isInteger(index) || index < 0 || index > range.dx + range.dy || indices.has(index)) return ChartCheck.Mismatch;
    indices.add(index);
    const pos = sourceCell(formula, index + 1);
    const entry = cells.get(pos.sheet + '/' + pos.address);
    const cached = el(point, 'c:v')?.textContent;
    const value = el(entry, 's:v')?.textContent;
    if (!entry || el(entry, 's:f') || cached == null || value == null) {
      missing = true;
      continue;
    }
    const type = entry.getAttribute('t');
    if (numbers) {
      if ((type && type !== 'n') || !value.trim() || !cached.trim()
        || !Number.isFinite(Number(value)) || !Number.isFinite(Number(cached))) missing = true;
      else if (Number(value) !== Number(cached)) return ChartCheck.Mismatch;
    } else {
      const text = type === 's' ? strings[Number(value)] : type === 'str' ? value : undefined;
      if (text === undefined) missing = true;
      else if (text !== cached) return ChartCheck.Mismatch;
    }
  }
  return missing ? ChartCheck.Unavailable : ChartCheck.Match;
}

/** Only claim a match if each series' cache, categories and backing cells were all checked. */
export function checkChartSource(pkg: SlidesPackage, part: string): ChartCheck {
  try {
    const chart = pkg.xml(part);
    const link = el(chart.documentElement, 'c:externalData');
    const target = pkg.target(part, relationshipId(link, 'id'));
    const bytes = target && pkg.bytes(target);
    if (!target || !bytes || !target.toLowerCase().endsWith('.xlsx')) return ChartCheck.Unavailable;
    const book = SlidesPackage.open(bytes, pkg.codec, 32 * 1024 * 1024);
    for (const name of book.parts) {
      if (/^xl\/tables\/[^/]+\.xml$/i.test(name) && !parseRangeReference(book.xml(name).documentElement.getAttribute('ref') ?? '')) {
        return ChartCheck.InvalidRange;
      }
    }
    const workbook = book.relationships('').find(rel => rel.type === RelType.OfficeDocument && !rel.external)?.target;
    if (!workbook) return ChartCheck.Unavailable;
    const shared = book.relationships(workbook).find(rel => !rel.external && rel.type.endsWith('/sharedStrings'));
    const strings = shared ? descendants(book.xml(shared.target), 's:si')
      .map(entry => descendants(entry, 's:t').map(t => t.textContent).join('')) : [];
    const cells = new Map<string, Element>();
    for (const sheet of descendants(book.xml(workbook), 's:sheet')) {
      const tab = book.target(workbook, relationshipId(sheet, 'id'));
      if (!tab) return ChartCheck.Unavailable;
      for (const cell of descendants(book.xml(tab), 's:c')) {
        const name = sheet.getAttribute('name') + '/' + cell.getAttribute('r');
        if (cells.has(name) || cells.size >= 50000) return ChartCheck.Unavailable;
        cells.set(name, cell);
      }
    }
    const series = descendants(chart, 'c:ser');
    if (!series.length || series.length > 100) return ChartCheck.Unavailable;
    let incomplete = false;
    for (const item of series) {
      const tags = el(item, 'c:val') ? ['c:cat', 'c:val'] : ['c:xVal', 'c:yVal'];
      if (el(item, 'c:bubbleSize')) tags.push('c:bubbleSize');
      if (el(item, 'c:tx', 'c:strRef')) tags.push('c:tx');
      for (const tag of tags) {
        const result = rangeCheck(item, tag, cells, strings);
        if (result === ChartCheck.Mismatch) return result;
        if (result === ChartCheck.Unavailable) incomplete = true;
      }
    }
    return incomplete ? ChartCheck.Unavailable : ChartCheck.Match;
  } catch {
    return ChartCheck.Unavailable;
  }
}
