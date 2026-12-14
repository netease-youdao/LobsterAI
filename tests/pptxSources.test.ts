import { expect, test } from 'vitest';
import * as XLSX from 'xlsx';

import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan } from '../scripts/pptx/plan';
import { type SourceFile, TableFormat } from '../scripts/pptx/sources';
import { reviseMetric } from '../scripts/pptx/verify';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { presentationPart } from '../src/renderer/services/office/slides/slidesDeck';

const sheet = '内部原始台账';
const source = { table: 'rawData', column: '实际', row: '11 月' };
const unit = '万单';
const data = [
  ['月份', '区域', '单位', '实际', '备注'],
  ['11 月', '北区', unit, 71, '不引用'],
  ['9 月', '东区', unit, 94, '不引用'],
  ['11 月', '东区', unit, 128, '未获准交付的内部标记'],
];
const spec = (name?: string) => ({
  title: '复盘',
  tables: { rawData: { key: '月份', unitColumn: '单位', filter: { 区域: '东区' }, sheet: name } },
  metrics: { value: { label: '11 月经营数据', unit, source } },
  pages: [{ kind: Kind.Decision, title: '11 月订单', focus: '{{value}}', caption: '实际订单（万单）' }],
});

const csv = (rows: unknown[][] = data) => '\uFEFF' + rows.map(r => r.join(',')).join('\r\n') + '\r\n';
const readCsv = (text: string) => preparePlan(spec(), new Map([['rawData', { format: TableFormat.Csv, bytes: Buffer.from(text) }]]));
function book(rows: unknown[][], customize?: (sheet: XLSX.WorkSheet) => void): SourceFile {
  const wb = XLSX.utils.book_new(), tab = XLSX.utils.aoa_to_sheet(rows);
  customize?.(tab);
  XLSX.utils.book_append_sheet(wb, tab, sheet);
  return { format: TableFormat.Workbook, bytes: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', bookSST: true }) };
}
const fromBook = (file: SourceFile) => preparePlan(spec(sheet), new Map([['rawData', file]]));

test('matches a unique business row, not its physical position, and publishes no source file metadata', async () => {
  const first = readCsv(csv());
  const swapped = [data[0], data[3], data[1], data[2]].map(row => [row[3], row[2], row[1], row[0], row[4]]);
  const next = readCsv(csv(swapped));
  const file = book(swapped), bytes = Buffer.from(file.bytes);
  const workbook = fromBook(file);
  for (const plan of [first, next, workbook]) expect(plan.raw.get('value')).toBe(128);
  expect(first.origins[0].cell).toBe('D4');
  expect(next.origins[0].cell).toBe('A2');
  expect(next.origins[0].sha256).not.toBe(first.origins[0].sha256);
  expect(workbook.origins[0]).toMatchObject({ input: 'value', sheet, cell: 'A2' });
  const original = await createPresentation(workbook);
  const updated = reviseMetric(original.bytes, { key: 'value', expectedValue: 128, value: 0 });
  const pkg = openPresentation(updated.bytes);
  expect(readSlides(pkg).slides[0].shapes.find(s => s.name === 'focus')?.text).toBe('0');
  const metadata = new TextDecoder().decode(pkg.bytes(presentationPart(pkg)));
  for (const value of [sheet, '未获准交付的内部标记', 'rawData', workbook.origins[0].sha256]) expect(metadata).not.toContain(value);
  expect(Buffer.from(file.bytes)).toEqual(bytes);
});

test('strict CSV preserves quotations, embedded newlines, thousands separators and zero', () => {
  expect(readCsv(csv().replace('128,未获准交付的内部标记', '"1,280","a ""b""\nc"')).raw.get('value')).toBe(1280);
  expect(readCsv(csv().replace('128', '0')).raw.get('value')).toBe(0);
  expect(() => readCsv(csv().replace('128', ''))).toThrow('plain numeric');
  expect(() => readCsv(csv().replace('128', '=64+64'))).toThrow('plain numeric');
  expect(() => readCsv(csv().replace('128', '"128'))).toThrow('Unclosed');
  expect(() => readCsv(csv().replace('128', '1,28'))).toThrow('width');
  expect(() => readCsv(csv().replace('备注', '实际'))).toThrow('ambiguous');
  expect(() => readCsv(csv().replace('东区,万单,128', '东区,笔,128'))).toThrow('unit mismatch');
  expect(() => readCsv(csv().replace('北区', '东区'))).toThrow('exactly one');
  expect(() => readCsv(csv().replace('东区,万单,128', '南区,万单,128'))).toThrow('exactly one');
});

test('does not rely on formula caches or silently consume hidden rows or date serials', () => {
  expect(() => fromBook(book(data, tab => { tab.D4.f = '100+28'; }))).toThrow('formula');
  expect(() => fromBook(book(data, tab => { tab['!rows'] = [{}, {}, {}, { hidden: true }]; }))).toThrow('Hidden');
  expect(() => fromBook(book(data, tab => { tab.D4.z = 'm/d/yy'; }))).toThrow('number format');
  expect(() => fromBook(book(data, tab => { tab['!merges'] = [XLSX.utils.decode_range('A2:B2')]; }))).toThrow('unmerged');
  expect(() => preparePlan(spec())).toThrow('Supply');
  expect(() => preparePlan(spec(), new Map([['rawData', book(data)]]))).toThrow('sheet');
});

test('explicit currency scales require a matching unit column, preserve decimals and never infer exchange rates', () => {
  const sourceText = '月份,区域,单位,实际,备注\n11 月,东区,元,109500,\n';
  const read = (convertFrom: string, unit: string, input = sourceText) => {
    const plan = { ...spec(), metrics: { value: { source: { ...source, convertFrom }, label: '实际额', unit } } };
    return preparePlan(plan, new Map([['rawData', { format: TableFormat.Csv, bytes: Buffer.from(input) }]]));
  };
  const plan = read('元', '万元');
  expect(plan.format('{{value|fixed}} 万元')).toBe('10.95 万元');
  expect(plan.origins[0].conversion).toEqual({ from: '元', to: '万元', factor: 0.0001 });
  expect(read('元', '万元', sourceText.replace('109500', '100000')).format('{{value|fixed}}')).toBe('10.00');
  expect(() => read('元', '万单')).toThrow('incompatible');
  expect(() => read('亿元', '万元')).toThrow('incompatible');
});
