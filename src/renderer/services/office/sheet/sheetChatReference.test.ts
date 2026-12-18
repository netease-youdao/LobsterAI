import { describe, expect, onTestFinished, test } from 'vitest';

import { cellsText, selectionReference } from './sheetChatReference';
import { createHeadlessSheetUniver } from './sheetUniverEngine';
import { FILTERS_RESOURCE } from './xlsxFilters';

const labels = { empty: '(empty cells)', moreRows: '… ({count} more rows)' };

describe('cellsText', () => {
  test('writes the cells as tab-separated rows', () => {
    expect(cellsText([['项目', '金额'], ['苹果', '15']], labels)).toBe('项目\t金额\n苹果\t15');
  });

  test('drops empty rows and columns after the content but keeps the ones before it', () => {
    expect(cellsText([['', 'x', ''], ['', '', ''], ['y', '', ''], ['', '', '']], labels)).toBe('\tx\n\ny');
  });

  test('says so when the cells show nothing', () => {
    expect(cellsText([['', ''], ['', '']], labels)).toBe('(empty cells)');
    expect(cellsText([], labels)).toBe('(empty cells)');
  });

  test('keeps each cell on its line', () => {
    expect(cellsText([['a\tb', 'line 1\nline 2']], labels)).toBe('a b\tline 1 line 2');
    expect(cellsText([['x'.repeat(300)]], labels)).toBe(`${'x'.repeat(199)}…`);
  });

  test('stops at a whole row and says how many rows were left out', () => {
    const rows = Array.from({ length: 10 }, (_, index) => [`row ${index}`]);
    expect(cellsText(rows, labels, 10, 20)).toBe('row 0\nrow 1\nrow 2\n… (7 more rows)');
    // Rows past the ones read count too.
    expect(cellsText(rows.slice(0, 2), labels, 50)).toBe('row 0\nrow 1\n… (48 more rows)');
  });
});

describe('selectionReference', () => {
  function open(quantities: number[], filtered: number[], hidden?: number) {
    const { univer, api } = createHeadlessSheetUniver('en');
    onTestFinished(() => univer.dispose());
    const cellData = Object.fromEntries(quantities.map((v, i) => [i + 1, { 0: { v }, 1: { v: 'item' } }]));
    const filter = {
      ref: { startRow: 0, endRow: quantities.length, startColumn: 0, endColumn: 1 },
      cachedFilteredOut: filtered,
    };
    const workbook = api.createWorkbook({
      id: 'orders', sheetOrder: ['data'],
      sheets: { data: {
        id: 'data', name: 'Orders', rowCount: quantities.length + 1, columnCount: 3,
        rowData: hidden === undefined ? {} : { [hidden]: { hd: 1 } },
        cellData: { 0: { 0: { v: 'Qty' }, 1: { v: 'Product' } }, ...cellData },
      } },
      resources: [{ name: FILTERS_RESOURCE, data: JSON.stringify({ data: filter }) }],
    });
    const sheet = workbook.getActiveSheet();
    return (address: string) => {
      workbook.setActiveRange(sheet.getRange(address));
      return selectionReference(workbook, labels);
    };
  }

  test('uses the same rows for the address and the values, including multi-column runs', () => {
    const select = open([2, 3, 1, 2, 4], [2, 4]);
    expect(select('A2:A6')).toEqual({ address: 'Orders!A2,A4,A6', text: '2\n1\n4' });
    expect(select('A1:B6')).toEqual({
      address: 'Orders!A1:B2,A4:B4,A6:B6',
      text: 'Qty\tProduct\n2\titem\n1\titem\n4\titem',
    });
    expect(select('A3:A5')).toEqual({ address: 'Orders!A4', text: '1' });
    expect(select('A3')).toBeUndefined();
  });

  test('keeps manually hidden rows and blank cells unchanged', () => {
    const select = open([2, 3, 1, 2, 4], [], 2);
    expect(select('A2:A6')).toEqual({ address: 'Orders!A2:A6', text: '2\n3\n1\n2\n4' });
    expect(select('C2:C6')).toEqual({ address: 'Orders!C2:C6', text: labels.empty });
  });

  test('limits a fragmented title without dropping values from the excerpt', () => {
    const select = open(Array(49).fill(1), Array.from({ length: 24 }, (_, i) => 2 * i + 2));
    const excerpt = select('A2:A50');
    expect(excerpt?.address).toMatch(/^Orders!A2,A4,.*,…$/);
    expect(excerpt?.text.split('\n')).toHaveLength(25);
  });

  test('counts only unfiltered rows against the read limit and in the omission note', () => {
    const select = open(Array(1002).fill(7), Array.from({ length: 500 }, (_, i) => i + 1));
    expect(select('A2:A1003')?.text).toBe('7\n'.repeat(500) + '… (2 more rows)');
  });
});
