import { readFileSync } from 'node:fs';

import { describe, expect, test } from 'vitest';
import * as XLSX from 'xlsx';

import { makeSheetFixture, SHEET_FIXTURE_PARTS } from '../../../../../tests/fixtures/sheet';
import { excelDisplayText, hasExtensionB, readExcelText } from './excelText';
import { readSheetPreview } from './sheetPreview';
import { previewGrids } from './sheetPreviewGrid';

describe('Excel preview coordinates', () => {
  test('keeps the width and fill of a BIFF8 merged block even when its origin is not mounted', () => {
    // An independent xlwt workbook. SheetJS's BIFF writer drops rich formatting runs.
    const bytes = readFileSync(new URL('../../../../../tests/fixtures/sheet-symbols.xls', import.meta.url));
    const book = readSheetPreview(XLSX, Uint8Array.from(bytes).buffer, 'symbols.xls');
    const grids = previewGrids(book, XLSX.utils);
    expect(grids.map(grid => grid.name)).toEqual(['BIFF8']);
    const { rows, columns } = grids[0];
    expect(columns).toEqual([1, 2, 3]);
    expect(rows.map(row => row.number)).toEqual([2, 3, 4, 5]);
    const fill = rows[0].cells[0]?.bgColor;
    expect(fill).toBeTruthy();
    for (const [index, row] of rows.slice(0, 3).entries()) {
      expect(row.cells[0]).toMatchObject({ v: index ? '' : 'Merge', bgColor: fill, colSpan: 2, continues: index < 2 });
      expect(row.cells[1]).toBeNull();
    }
    expect(rows.map(row => row.cells[2]?.v)).toEqual(['✓✗☑☒', 'Done ✓ ü', '(1,234.50)', 'üûþý']);
    expect(rows[2].cells[2]?.fontColor).toBe('#ff0000');
    expect(book.Sheets.BIFF8.D3.v).toBe('Done ü ü');
  });

  test('projects spans over visible coordinates without exposing covered or hidden values', () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ['left', 'hidden', 'covered', 'secret', 'E1'],
      ['hidden', 'hidden', 'hidden', 'hidden', 'hidden'],
      ['covered', 'hidden', 'covered', 'covered', 'E3'],
      ['A4', 'hidden', 'C4', 'covered', 'E4'],
    ]);
    sheet['!cols'] = [{}, { hidden: true }];
    sheet['!rows'] = [{}, { hidden: true }];
    sheet['!merges'] = ['A1:C3', 'D1:D4'].map(XLSX.utils.decode_range);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'grid');
    const [grid] = previewGrids(book, XLSX.utils);
    expect(grid.columns).toEqual([0, 2, 3, 4]);
    expect(grid.rows.map(row => row.cells.map(cell => cell?.v))).toEqual([
      ['left', undefined, 'secret', 'E1'],
      ['', undefined, '', 'E3'],
      ['A4', 'C4', '', 'E4'],
    ]);
    expect(grid.rows[1].cells[0]?.colSpan).toBe(2);
    sheet['!rows'][0] = { hidden: true };
    expect(JSON.stringify(previewGrids(book, XLSX.utils))).not.toMatch(/secret|covered|hidden|left/);
  });

  test('accepts true as well as 1 for OOXML hidden rows and columns and keeps the actual starting address', async () => {
    const file = await makeSheetFixture({
      // Use the default theme. The codec fixture only supplies a color scheme.
      'xl/theme/theme1.xml': undefined,
      [SHEET_FIXTURE_PARTS.summary]: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + '<dimension ref="D5:F7"/><cols><col min="5" max="5" width="11" hidden="true"/></cols><sheetData>'
        + '<row r="5"><c r="D5" t="inlineStr"><is><r><t>ok </t></r><r><rPr><rFont val="Wingdings 2"/></rPr><t>R</t></r></is></c></row>'
        + '<row r="6" hidden="true"><c r="D6"><v>2</v></c></row><row r="7"><c r="F7"><v>3</v></c></row></sheetData></worksheet>',
    });
    const book = readSheetPreview(XLSX, Uint8Array.from(file).buffer, 'preview.xlsx');
    const grid = previewGrids(book, XLSX.utils)[1];
    expect(grid.columns).toEqual([3, 5]);
    expect(grid.rows.map(row => row.number)).toEqual([5, 7]);
    expect(grid.rows[0].cells[0]?.v).toBe('ok ☑');
    expect(grid.rows[1].cells[1]?.v).toBe('3');
    expect(book.Sheets[grid.name].D5.v).toBe('ok R');
  });
});

describe('Excel symbol fonts', () => {
  test.each([
    ['Wingdings', 'üûþý', '✓✗☑☒'],
    ['Wingdings', '\uf0fc\uf0fb\uf0fe\uf0fd', '✓✗☑☒'],
    ['Wingdings 2', 'PQR', '✓☒☑'],
    ['Wingdings 2', '\uf050\uf051\uf052', '✓☒☑'],
    ['Webdings', 'a\uf061', '✓✓'],
    ['Symbol', 'abgD', 'αβγΔ'],
    ['Arial', 'üûþý PQR abgD ✓', 'üûþý PQR abgD ✓'],
  ])('maps only explicitly styled text in %s (%s)', (font, value, display) => {
    expect(excelDisplayText(value, font)).toBe(display);
  });

  test('uses UTF-16 offsets and ignores phonetic text, including in namespaced shared strings', () => {
    const input = readExcelText('<x:r><x:t>𠀀&amp;R </x:t></x:r><x:r><x:rPr><x:rFont val="Wingdings 2"/></x:rPr>'
      + '<x:t>R</x:t></x:r><x:r><x:t> R</x:t></x:r><x:rPh sb="0" eb="1"><x:t>sound</x:t></x:rPh>');
    expect(typeof input).toBe('object');
    if (typeof input === 'string') throw new Error('Expected formatting runs');
    expect(input.text).toBe('𠀀&R R R');
    expect(hasExtensionB(input.text)).toBe(true);
    expect(hasExtensionB('✅ 中文')).toBe(false);
    expect(excelDisplayText(input.text, undefined, input.runs)).toBe('𠀀&R ☑ R');
  });
});
