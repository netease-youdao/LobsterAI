import type { CellObject, WorkBook, WorkSheet } from 'xlsx';

import { excelDisplayText, type ExcelFontRun, readExcelText } from './excelText';
import { columnLabel } from './sheetAddress';

export interface PreviewCell {
  v: string;
  bgColor?: string;
  fontColor?: string;
  font?: string;
  bold?: boolean;
  colSpan?: number;
  continues?: boolean;
}

export interface PreviewRow {
  number: number;
  cells: (PreviewCell | null)[];
}

export interface PreviewGrid {
  name: string;
  rows: PreviewRow[];
  columns: number[];
}

interface DisplayCell extends CellObject {
  font?: { name?: string; bold?: boolean; color?: { rgb?: string } };
  fontRuns?: ExcelFontRun[];
  formatSection?: string;
}

const FORMAT_COLORS: Record<string, string> = {
  black: '#000000', blue: '#0000ff', cyan: '#00ffff', green: '#00ff00',
  magenta: '#ff00ff', red: '#ff0000', white: '#ffffff', yellow: '#ffff00',
};

function rgb(value?: string): string | undefined {
  return value && /^(?:[a-f\d]{2})?[a-f\d]{6}$/i.test(value) ? '#' + value.slice(-6) : undefined;
}

function previewCell(cell?: DisplayCell): PreviewCell {
  if (!cell) return { v: '' };
  const text = cell.w ?? String(cell.v ?? '');
  const rich = typeof cell.r === 'string' && cell.r.includes('rFont') ? readExcelText(cell.r) : undefined;
  const runs = typeof rich === 'object' && rich.text === text ? rich.runs : cell.fontRuns;
  const font = cell.font?.name;
  const v = excelDisplayText(text, font, runs);
  const color = /^(?:\[[<>=][^\]]*\])?\[([a-z]+)\]/i.exec(cell.formatSection ?? '')?.[1];
  return {
    v,
    font: v === text ? font : undefined,
    bgColor: rgb(cell.s?.fgColor?.rgb),
    fontColor: (color && FORMAT_COLORS[color.toLowerCase()]) || rgb(cell.font?.color?.rgb ?? cell.s?.color?.rgb),
    bold: cell.font?.bold ?? cell.s?.bold,
  };
}

function visibleIndices(start: number, end: number, info?: ({ hidden?: boolean } | undefined)[]): number[] {
  const visible: number[] = [];
  for (let i = start; i <= end; i++) if (!info?.[i]?.hidden) visible.push(i);
  return visible;
}

/** First visible index at or beyond a source coordinate, including the one-past-end position. */
function position(indices: number[], source: number): number {
  let low = 0;
  let high = indices.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (indices[mid] < source) low = mid + 1;
    else high = mid;
  }
  return low;
}

function previewGrid(sheet: WorkSheet, name: string, utils: typeof import('xlsx').utils): PreviewGrid {
  const range = utils.decode_range(sheet['!ref'] || 'A1');
  const columns = visibleIndices(range.s.c, range.e.c, sheet['!cols']);
  const labels = columns.map(columnLabel);
  const indices = visibleIndices(range.s.r, range.e.r, sheet['!rows']);
  const rows: PreviewRow[] = indices.map(index => ({
    number: index + 1,
    cells: labels.map(label => previewCell(sheet[label + (index + 1)])),
  }));

  // Each virtual row owns a full-width segment. It can be mounted without the merge origin.
  // Only the origin contains text, and only the final segment draws a bottom border.
  for (const { s, e } of sheet['!merges'] ?? []) {
    const top = position(indices, s.r);
    const bottom = position(indices, e.r + 1);
    const left = position(columns, s.c);
    const right = position(columns, e.c + 1);
    if (top >= bottom || left >= right) continue;
    const anchor = indices[top] === s.r && columns[left] === s.c ? rows[top].cells[left] : null;
    for (let row = top; row < bottom; row++) {
      const cells = rows[row].cells;
      cells[left] = {
        ...(row === top && anchor ? anchor : { v: '', bgColor: anchor?.bgColor }),
        colSpan: right - left,
        continues: row + 1 < bottom,
      };
      cells.fill(null, left + 1, right);
    }
  }
  return { name, rows, columns };
}

export function previewGrids(workbook: WorkBook, utils: typeof import('xlsx').utils): PreviewGrid[] {
  return workbook.SheetNames
    .filter((_, index) => !workbook.Workbook?.Sheets?.[index]?.Hidden)
    .map(name => previewGrid(workbook.Sheets[name], name, utils));
}
