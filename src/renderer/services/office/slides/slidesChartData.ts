import { ChartCoordinate } from '../../../../shared/office/slides/slidesAgent';
import { SlidesEditError } from './slidesDeck';
import { RelType, SlidesPackage } from './slidesPackage';
import { descendants, el, elements, relationshipId } from './slidesXml';

function chartPart(pkg: SlidesPackage, slide: string, shape: Element) {
  return pkg.target(slide, relationshipId(el(shape, 'a:graphic', 'a:graphicData', 'c:chart'), 'id'));
}

function points(parent: Element | undefined) {
  return elements(parent, 'c:pt').map(pt => ({
    point: Number(pt.getAttribute('idx')) + 1,
    text: el(pt, 'c:v')?.textContent ?? '',
  }));
}

export function chartSeries(pkg: SlidesPackage, slide: string, shape: Element) {
  const part = chartPart(pkg, slide, shape);
  if (!part || !pkg.has(part)) return undefined;
  return descendants(pkg.xml(part), 'c:ser').map((series, index) => {
    const cat = el(series, 'c:cat');
    const labels = points(el(cat, 'c:strRef', 'c:strCache') ?? el(cat, 'c:multiLvlStrRef', 'c:multiLvlStrCache', 'c:lvl')
      ?? el(cat, 'c:numRef', 'c:numCache') ?? el(cat, 'c:strLit'));
    const categories = new Map(labels.map(item => [item.point, item.text]));
    const values = el(series, 'c:val') ?? el(series, 'c:yVal');
    const numeric = (node: Element | undefined) => new Map(points(el(node, 'c:numRef', 'c:numCache') ?? el(node, 'c:numLit')).map(({ point, text }) =>
      [point, text.trim() && Number.isFinite(Number(text)) ? Number(text) : null] as const));
    const y = numeric(values);
    const x = numeric(el(series, 'c:xVal'));
    const size = numeric(el(series, 'c:bubbleSize'));
    const indices = new Set([...y.keys(), ...x.keys(), ...size.keys()]);
    return {
      series: index + 1,
      sourceRange: el(values, 'c:numRef', 'c:f')?.textContent ?? undefined,
      name: el(series, 'c:tx', 'c:v')?.textContent ?? el(series, 'c:tx', 'c:strRef', 'c:strCache', 'c:pt', 'c:v')?.textContent ?? '',
      points: [...indices].sort((a, b) => a - b).map(point => ({
        point, category: categories.get(point), value: y.get(point) ?? null,
        ...(x.has(point) ? { x: x.get(point) } : {}),
        ...(size.has(point) ? { size: size.get(point) } : {}),
      })),
    };
  });
}

function columnNumber(letters: string) {
  return [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
}

function columnName(n: number): string {
  return n > 26 ? columnName(Math.floor((n - 1) / 26)) + columnName((n - 1) % 26 + 1) : String.fromCharCode(64 + n);
}

/** Resolve one point of a contiguous vertical or horizontal A1 reference. */
function sourceRange(formula: string) {
  const m = /^(?:'((?:[^']|'')+)'|([^'!\[\]]+))!\$?([A-Z]{1,3})\$?([1-9]\d*)(?::\$?([A-Z]{1,3})\$?([1-9]\d*))?$/.exec(formula);
  if (!m) return undefined;
  const col = columnNumber(m[3]), row = Number(m[4]);
  const dx = columnNumber(m[5] ?? m[3]) - col, dy = Number(m[6] ?? m[4]) - row;
  return { sheet: (m[1] ?? m[2]).replace(/''/g, "'"), col, row, dx, dy };
}

function sourceCell(formula: string, point: number) {
  const range = sourceRange(formula);
  if (!range) throw new SlidesEditError('The series needs a local A1 cell range.');
  const { sheet, col, row, dx, dy } = range;
  if (dx < 0 || dy < 0 || (dx && dy) || point > 1 + dx + dy) throw new SlidesEditError('Point is outside a supported series range.');
  return { sheet, column: col + (dx ? point - 1 : 0), row: row + (dy ? point - 1 : 0), address: columnName(col + (dx ? point - 1 : 0)) + (row + (dy ? point - 1 : 0)) };
}

export function setChartValue(pkg: SlidesPackage, slide: string, shape: Element, series: number, point: number, value: number, expectedValue?: number, coordinate: unknown = ChartCoordinate.Y) {
  const part = chartPart(pkg, slide, shape);
  if (!part) throw new SlidesEditError('The shape has no local chart.');
  const chart = pkg.edit(part);
  const selected = descendants(chart, 'c:ser')[series - 1];
  const axes = { [ChartCoordinate.X]: 'c:xVal', [ChartCoordinate.Y]: el(selected, 'c:val') ? 'c:val' : 'c:yVal', [ChartCoordinate.Size]: 'c:bubbleSize' };
  if (typeof coordinate !== 'string' || !Object.prototype.hasOwnProperty.call(axes, coordinate)) throw new SlidesEditError('Unknown chart coordinate.');
  const ref = el(selected, axes[coordinate as ChartCoordinate], 'c:numRef');
  const target = elements(el(ref, 'c:numCache'), 'c:pt').find(pt => pt.getAttribute('idx') === String(point - 1));
  const cache = el(target, 'c:v');
  if (!cache) throw new SlidesEditError('The selected series has no referenced numeric point at that position.');
  const cell = sourceCell(el(ref, 'c:f')?.textContent ?? '', point);
  const embedded = pkg.target(part, relationshipId(el(chart.documentElement, 'c:externalData'), 'id'));
  const bytes = embedded && pkg.bytes(embedded);
  if (!embedded || !bytes || !embedded.toLowerCase().endsWith('.xlsx')) throw new SlidesEditError('The chart needs an embedded .xlsx workbook.');
  // A point edit changes a single cache. Keep shared workbooks intact when another chart owns the same data.
  for (const override of descendants(pkg.xml('[Content_Types].xml'), 'ct:Override')) {
    if (override.getAttribute('ContentType') !== 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml') continue;
    const otherPart = override.getAttribute('PartName')?.replace(/^\//, '');
    if (otherPart && otherPart !== part && pkg.relationships(otherPart).some(rel => !rel.external && rel.target === embedded)) {
      throw new SlidesEditError('This embedded workbook is shared by multiple charts.');
    }
  }
  for (const other of descendants(chart, 'c:numRef')) {
    if (other === ref) continue;
    const range = sourceRange(el(other, 'c:f')?.textContent ?? '');
    if (range && range.sheet.toLowerCase() === cell.sheet.toLowerCase()
      && cell.column >= range.col && cell.column <= range.col + range.dx
      && cell.row >= range.row && cell.row <= range.row + range.dy) {
      throw new SlidesEditError('Another chart range shares this worksheet cell. A single-point change would leave another cache stale.');
    }
  }
  const book = SlidesPackage.open(bytes, pkg.codec, 32 * 1024 * 1024);
  const workbook = book.relationships('').find(rel => rel.type === RelType.OfficeDocument && !rel.external)?.target;
  if (!workbook) throw new SlidesEditError('Missing workbook part.');
  const sheet = descendants(book.xml(workbook), 's:sheet').find(node => node.getAttribute('name') === cell.sheet);
  const sheetPart = book.target(workbook, relationshipId(sheet, 'id'));
  if (!sheetPart) throw new SlidesEditError('The series worksheet is missing.');
  const entry = descendants(book.edit(sheetPart), 's:c').find(node => node.getAttribute('r') === cell.address);
  const number = el(entry, 's:v');
  if (!number || el(entry, 's:f') || (entry?.getAttribute('t') && entry.getAttribute('t') !== 'n')) {
    throw new SlidesEditError('The chart source must be an existing numeric worksheet cell without a formula.');
  }
  if (expectedValue !== undefined && (Number(cache.textContent) !== expectedValue || Number(number.textContent) !== expectedValue)) {
    throw new SlidesEditError('The chart or its worksheet no longer contains the expected numeric value.');
  }
  number.textContent = String(value);
  pkg.put(embedded, book.toBytes());
  cache.textContent = String(value);
}
