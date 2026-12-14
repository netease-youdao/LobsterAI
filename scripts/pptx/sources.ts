import { createHash } from 'node:crypto';

import { inspectSheetPackage } from '../../src/main/office/sheet/sheetPackage';
import { cellReference, parseCellReference } from '../../src/renderer/services/office/sheet/sheetAddress';
import { RelType, SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { descendants, el, elements, relationshipId } from '../../src/renderer/services/office/slides/slidesXml';
import { SHEET_PACKAGE_LIMITS } from '../../src/shared/office/sheet/sheetFile';
import { validMetricNumber } from '../../src/shared/pptCreation/metrics';
import { nodeXml } from './nativePackage';

const MAX_CELLS = 50_000, MAX_COLUMNS = 256, MAX_ROWS = 10_000;
export const TableFormat = { Csv: 'csv', Workbook: 'xlsx' } as const;
export interface SourceFile {
  format: typeof TableFormat[keyof typeof TableFormat];
  bytes: Uint8Array;
}
export interface TableLocator {
  key: string;
  sheet?: string;
  unitColumn?: string;
  filter?: Record<string, string>;
}
export interface SourceRef {
  table: string;
  row: string;
  column: string;
  convertFrom?: string;
  allowMissing?: boolean;
}
export interface Origin {
  input: string;
  table: string;
  sha256: string;
  sheet?: string;
  cell: string;
  missing?: boolean;
  conversion?: { from: string; to: string; factor: number };
}

/** Only an explicit, verified scale change may cross units. Never infer a currency from a symbol. */
function conversion(from: string, to: string | undefined, observed: string | undefined) {
  const scales = new Map([['元', 0], ['万元', 4], ['亿元', 8], ['单', 0], ['万单', 4], ['人', 0], ['万人', 4]]);
  if (!to || from !== observed || !scales.has(from) || !scales.has(to) || from.slice(-1) !== to.slice(-1)) {
    throw new Error('Unverified or incompatible source unit conversion.');
  }
  const exponent = scales.get(from)! - scales.get(to)!;
  return { exponent, receipt: { from, to, factor: 10 ** exponent } };
}

function readCsv(bytes: Uint8Array): string[][] {
  // Decode strictly. A replacement character in a row key could select the wrong business period.
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
  if (text.includes('\0')) throw new Error('Expected UTF-8 CSV.');
  const rows: string[][] = [];
  let fields: string[] = [], value = '', quoted = false, closed = false, cells = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length && !value && !fields.length && !closed && !quoted) break;
    const ch = i === text.length ? '\n' : text[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',' || ch === '\n') {
      fields.push(value.trim());
      if (++cells > MAX_CELLS || fields.length > MAX_COLUMNS || rows.length >= MAX_ROWS) throw new Error('Source table exceeds limits.');
      value = '';
      closed = false;
      if (ch === '\n') { rows.push(fields); fields = []; }
    } else if (closed || (ch === '"' && value)) throw new Error('Invalid quoting in CSV.');
    else if (ch === '"') quoted = true;
    else value += ch;
    if (value.length > 32768) throw new Error('Source cell exceeds limits.');
  }
  if (quoted) throw new Error('Unclosed CSV string.');
  if (rows.some(row => row.some(Boolean) && row.length !== rows[0].length)) throw new Error('Inconsistent CSV row width.');
  return rows;
}

const hidden = (node: Element) => ['1', 'true'].includes(node.getAttribute('hidden') ?? '');
const stringValue = (node: Element) => descendants(node, 's:t').map(t => t.textContent).join('').trim();

function readSheet(bytes: Uint8Array, name: string): string[][] {
  const info = inspectSheetPackage(bytes);
  if (info.readOnly.length) throw new Error('Use a simple, values-only workbook or CSV for numeric sources.');
  const pkg = SlidesPackage.open(bytes, nodeXml, SHEET_PACKAGE_LIMITS.maxExpandedBytes);
  const root = pkg.relationships('').find(r => !r.external && r.type === RelType.OfficeDocument)?.target;
  if (!root) throw new Error('Missing workbook.');
  const match = descendants(pkg.xml(root), 's:sheet').filter(sheet => sheet.getAttribute('name') === name);
  if (match.length !== 1 || !['', 'visible'].includes(match[0].getAttribute('state') ?? '')) throw new Error('Choose a unique visible worksheet.');
  const part = pkg.target(root, relationshipId(match[0], 'id'));
  if (!part) throw new Error('Missing worksheet.');
  const xml = pkg.xml(part);
  if (descendants(xml, 's:mergeCell').length || descendants(xml, 's:col').some(hidden)) throw new Error('Use an unmerged table without hidden columns.');
  const strings = pkg.relationships(root).find(r => !r.external && r.type.endsWith('/sharedStrings'));
  const shared = strings ? descendants(pkg.xml(strings.target), 's:si').map(stringValue) : [];
  const stylePart = pkg.relationships(root).find(r => !r.external && r.type.endsWith('/styles'));
  const styles = stylePart ? elements(el(pkg.xml(stylePart.target).documentElement, 's:cellXfs'), 's:xf') : [];
  const rows: string[][] = [];
  let count = 0;
  for (const row of descendants(xml, 's:row')) {
    const i = Number(row.getAttribute('r')) - 1;
    if (hidden(row) || !Number.isInteger(i) || i < 0 || i >= MAX_ROWS || rows[i]) throw new Error('Hidden, invalid or repeated worksheet row.');
    const values: string[] = [];
    for (const cell of elements(row, 's:c')) {
      const position = parseCellReference(cell.getAttribute('r') ?? '');
      if (!position || position.row !== i || position.column >= MAX_COLUMNS || ++count > MAX_CELLS || values[position.column] !== undefined) {
        throw new Error('Unsupported worksheet range.');
      }
      if (el(cell, 's:f')) throw new Error('Use confirmed values instead of formula caches.');
      const type = cell.getAttribute('t');
      const raw = el(cell, 's:v')?.textContent?.trim() ?? '';
      let value = raw;
      if (type === 's') {
        if (!/^\d+$/.test(raw) || shared[Number(raw)] === undefined) throw new Error('Missing shared string.');
        value = shared[Number(raw)];
      } else if (type === 'inlineStr') value = stringValue(cell);
      else if (type && type !== 'n' && type !== 'str') throw new Error('Use text and plain numbers in the source table.');
      else if (type !== 'str' && raw) {
        const style = Number(cell.getAttribute('s') ?? 0);
        const format = !styles.length && style === 0 ? 0 : Number(styles[style]?.getAttribute('numFmtId'));
        if (![0, 1, 2, 3, 4].includes(format)) throw new Error('Use a plain number format or export confirmed values to CSV.');
      }
      values[position.column] = value;
    }
    rows[i] = values;
  }
  return rows;
}

export function sourceResolver(tables: Record<string, TableLocator>, files: ReadonlyMap<string, SourceFile>) {
  const origins: Origin[] = [];
  const readers = new Map<string, ReturnType<typeof reader>>();
  function reader(table: string) {
    if (!Object.prototype.hasOwnProperty.call(tables, table)) throw new Error('Unknown source table: ' + table);
    const spec = tables[table], file = files.get(table);
    if (!file) throw new Error('Supply --data ' + table + '=<file>.');
    if ((file.format === TableFormat.Workbook) !== Boolean(spec.sheet)) throw new Error('Set sheet only for workbook sources.');
    const rows = spec.sheet ? readSheet(file.bytes, spec.sheet) : readCsv(file.bytes);
    const header = Array.from(rows[0] ?? []);
    if (!header.length || header.some(s => !s) || new Set(header).size !== header.length) throw new Error('Missing or ambiguous source headers.');
    const index = (label: string) => {
      const i = header.indexOf(label);
      if (i < 0) throw new Error('Missing source column in ' + table + '.');
      return i;
    };
    const key = index(spec.key);
    const filters = Object.entries(spec.filter ?? {}).map(([column, value]) => ({ column: index(column), value }));
    const hash = createHash('sha256').update(file.bytes).digest('hex');
    return (input: string, ref: SourceRef, unit?: string) => {
      const column = index(ref.column);
      const matches = rows.flatMap((row, i) => i > 0 && row[key] === ref.row && filters.every(f => row[f.column] === f.value) ? [i] : []);
      if (matches.length !== 1) throw new Error('Expected exactly one source row for ' + input);
      const i = matches[0];
      const value = rows[i][column];
      const observed = spec.unitColumn ? rows[i][index(spec.unitColumn)] : undefined;
      const scale = ref.convertFrom ? conversion(ref.convertFrom, unit, observed) : undefined;
      if (spec.unitColumn && !scale && (!unit || observed !== unit)) throw new Error('Source unit mismatch for ' + input);
      if ((value === '' || value === undefined) && ref.allowMissing) {
        origins.push({ input, table, sha256: hash, sheet: spec.sheet, cell: cellReference(i, column), missing: true });
        return null;
      }
      if (!value || !/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(value)) throw new Error('Expected a plain numeric value for ' + input);
      const decimal = value.replace(/,/g, '');
      const n = Number(decimal + (scale ? 'e' + scale.exponent : ''));
      if (!validMetricNumber(Number(decimal)) || !validMetricNumber(n) || (!n && /[1-9]/.test(decimal))) throw new Error('Invalid number for ' + input);
      origins.push({ input, table, sha256: hash, sheet: spec.sheet, cell: cellReference(i, column), ...(scale && { conversion: scale.receipt }) });
      return n;
    };
  }
  return {
    origins,
    resolve(input: string, ref: SourceRef, unit?: string) {
      let read = readers.get(ref.table);
      if (!read) { read = reader(ref.table); readers.set(ref.table, read); }
      return read(input, ref, unit);
    },
  };
}
