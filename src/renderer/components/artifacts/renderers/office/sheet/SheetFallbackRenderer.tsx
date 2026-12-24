import { useVirtualizer } from '@tanstack/react-virtual';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';
import { hasExtensionB } from '@/services/office/sheet/excelText';
import { columnLabel } from '@/services/office/sheet/sheetAddress';
import { EXTENSION_B_FONT, prepareExtensionBFont } from '@/services/office/sheet/sheetFonts';
import { readSheetPreview } from '@/services/office/sheet/sheetPreview';
import { type PreviewGrid, previewGrids, type PreviewRow } from '@/services/office/sheet/sheetPreviewGrid';

import {
  type OfficePreviewZoomControlsConfig,
  useRegisterOfficePreviewZoomControls,
} from '../common/OfficePreviewActionsContext';
import { useOfficePreviewZoom } from '../common/OfficeZoomControls';

const t = (key: string) => i18nService.t(key);

interface SheetData extends PreviewGrid {
  colWidths: number[];
}

interface SheetFallbackRendererProps {
  data: ArrayBuffer | string;
  fileName: string;
}

const ROW_HEIGHT = 28;
const COL_HEADER_HEIGHT = 28;
const ROW_HEADER_WIDTH = 46;
const MIN_COL_WIDTH = 48;
const MAX_COL_WIDTH = 2400;
const AUTO_FIT_PADDING = 24;
const AUTO_FIT_HEADER_CHAR_WIDTH = 8;
const CELL_HORIZONTAL_PADDING = 8;
const CELL_VERTICAL_PADDING = 4;
const CELL_LINE_HEIGHT = 18;

interface XlsxColumnInfo {
  wpx?: number;
  wch?: number;
  width?: number;
}

export const SheetFallbackRenderer: React.FC<SheetFallbackRendererProps> = ({ data, fileName }) => {
  const [sheets, setSheets] = useState<SheetData[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [parsedInput, setParsedInput] = useState<SheetFallbackRendererProps | null>(null);
  const isCurrent = parsedInput?.data === data && parsedInput.fileName === fileName;
  const parentRef = useRef<HTMLDivElement>(null);
  const { zoomFactor, zoomIn, zoomOut, resetZoom, handleWheelZoom } = useOfficePreviewZoom();
  const zoomControls = useMemo<OfficePreviewZoomControlsConfig | null>(() => {
    if (!isCurrent || error || sheets.length === 0) return null;
    return {
      zoomFactor,
      onZoomOut: zoomOut,
      onZoomIn: zoomIn,
      onResetZoom: resetZoom,
    };
  }, [error, isCurrent, resetZoom, sheets.length, zoomFactor, zoomIn, zoomOut]);

  useRegisterOfficePreviewZoomControls(zoomControls);

  const handleColumnResize = useCallback((columnIndex: number, width: number) => {
    setSheets(prevSheets => prevSheets.map((sheet, sheetIndex) => {
      if (sheetIndex !== activeSheet) return sheet;
      const colWidths = sheet.colWidths.map((currentWidth, index) => (
        index === columnIndex ? clampColumnWidth(width) : currentWidth
      ));
      return { ...sheet, colWidths };
    }));
  }, [activeSheet]);

  useEffect(() => {
    let cancelled = false;

    const parse = async () => {
      try {
        const XLSX = await import('xlsx');
        const workbook = readSheetPreview(XLSX, data, fileName);

        const parsed = previewGrids(workbook, XLSX.utils).map(grid => ({
          ...grid,
          colWidths: getColumnWidths(workbook.Sheets[grid.name], grid.columns),
        }));

        if (parsed.some(grid => grid.rows.some(row => row.cells.some(cell => cell && hasExtensionB(cell.v))))) {
          await prepareExtensionBFont();
        }
        if (!cancelled) {
          setError(null);
          setSheets(parsed);
          setActiveSheet(0);
          setParsedInput({ data, fileName });
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
          setParsedInput({ data, fileName });
        }
      }
    };

    parse();
    return () => { cancelled = true; };
  }, [data, fileName]);

  const activeSheetData = isCurrent ? sheets[activeSheet] || sheets[0] || null : null;
  const autoFitColWidths = useMemo(
    () => activeSheetData ? getAutoFitColumnWidths(activeSheetData) : [],
    [activeSheetData],
  );

  if (isCurrent && error) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-sm text-red-500">
        {t('artifactDocumentError')}: {error}
      </div>
    );
  }

  if (!isCurrent || sheets.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted">
        {t(isCurrent ? 'artifactNoPreview' : 'artifactDocumentLoading')}
      </div>
    );
  }

  const currentSheet = activeSheetData || sheets[0];
  const defaultRowHeight = scaleSheetSize(ROW_HEIGHT, zoomFactor);
  const colHeaderHeight = scaleSheetSize(COL_HEADER_HEIGHT, zoomFactor);
  const rowHeaderWidth = scaleSheetSize(ROW_HEADER_WIDTH, zoomFactor);
  const totalWidth = rowHeaderWidth + currentSheet.colWidths.reduce((sum, width) => sum + scaleSheetSize(width, zoomFactor), 0);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white text-[#383a42]">
      <div ref={parentRef} className="flex-1 overflow-auto" onWheel={handleWheelZoom}>
        <div style={{ width: totalWidth, minWidth: '100%' }}>
          <ColumnHeaders
            columns={currentSheet.columns}
            colWidths={currentSheet.colWidths}
            colHeaderHeight={colHeaderHeight}
            rowHeaderWidth={rowHeaderWidth}
            zoomFactor={zoomFactor}
            onColumnResize={handleColumnResize}
            onColumnAutoFit={handleColumnResize}
            autoFitColWidths={autoFitColWidths}
          />
          <VirtualRows
            key={currentSheet.name}
            rows={currentSheet.rows}
            parentRef={parentRef}
            colWidths={currentSheet.colWidths}
            defaultRowHeight={defaultRowHeight}
            rowHeaderWidth={rowHeaderWidth}
            zoomFactor={zoomFactor}
          />
        </div>
      </div>

      {/* Excel-native bottom sheet bar shared with the fallback preview */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-[#e0e0e0] bg-[#f5f6f8] px-2">
        <div className="flex h-full min-w-0 flex-1 items-end gap-0.5 overflow-x-auto" role="tablist" aria-label={t('sheetTabsRegion')}>
          {sheets.map((sheet, i) => {
            const isActive = i === activeSheet;
            return (
              <button
                key={sheet.name}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => {
                  if (activeSheet !== i) parentRef.current?.scrollTo(0, 0);
                  setActiveSheet(i);
                }}
                className={`h-7 shrink-0 whitespace-nowrap rounded-t px-2.5 text-xs transition-colors ${
                  isActive
                    ? 'border-x border-b-2 border-x-[#e0e0e0] border-b-[#217346] bg-white font-semibold text-[#217346]'
                    : 'text-[#666] hover:bg-black/5 hover:text-[#383a42]'
                }`}
              >
                {sheet.name}
              </button>
            );
          })}
        </div>
        <div className="shrink-0 border-l border-[#e0e0e0] pl-2 text-[11px] tabular-nums text-[#777]">
          {currentSheet.rows.length.toLocaleString()} {t('artifactRowCount')}
        </div>
      </div>
    </div>
  );
};

function ColumnHeaders({
  columns,
  colWidths,
  colHeaderHeight,
  rowHeaderWidth,
  zoomFactor,
  onColumnResize,
  onColumnAutoFit,
  autoFitColWidths,
}: {
  columns: number[];
  colWidths: number[];
  colHeaderHeight: number;
  rowHeaderWidth: number;
  zoomFactor: number;
  onColumnResize: (columnIndex: number, width: number) => void;
  onColumnAutoFit: (columnIndex: number, width: number) => void;
  autoFitColWidths: number[];
}) {
  return (
    <div className="sticky top-0 z-10 flex border-b border-[#d8d8d8] bg-[#f3f4f6]" style={{ height: colHeaderHeight }}>
      <div className="shrink-0 border-r border-[#d8d8d8]" style={{ width: rowHeaderWidth }} />
      {colWidths.map((colWidth, i) => (
        <div
          key={i}
          className="relative flex shrink-0 items-center justify-center border-r border-[#d8d8d8] text-[11px] font-medium text-[#666]"
          style={{ width: scaleSheetSize(colWidth, zoomFactor), fontSize: 11 * zoomFactor, lineHeight: `${colHeaderHeight}px` }}
        >
          {columnLabel(columns[i])}
          <div
            role="separator"
            aria-label={`${t('artifactResizeColumn')} ${columnLabel(columns[i])}`}
            aria-orientation="vertical"
            aria-valuemin={MIN_COL_WIDTH}
            aria-valuemax={MAX_COL_WIDTH}
            aria-valuenow={Math.round(colWidth)}
            tabIndex={0}
            title={t('artifactResizeColumn')}
            className="absolute right-[-4px] top-0 z-10 h-full w-2 cursor-col-resize touch-none select-none hover:bg-[#217346]/20 focus:bg-[#217346]/25 focus:outline-none"
            onPointerDown={event => startColumnResize(event, i, colWidth, zoomFactor, onColumnResize)}
            onDoubleClick={event => {
              event.preventDefault();
              event.stopPropagation();
              onColumnAutoFit(i, autoFitColWidths[i] ?? colWidth);
            }}
            onKeyDown={event => handleColumnResizeKeyDown(event, i, colWidth, onColumnResize)}
          />
        </div>
      ))}
    </div>
  );
}

const VirtualRows: React.FC<{
  rows: PreviewRow[];
  parentRef: React.RefObject<HTMLDivElement | null>;
  colWidths: number[];
  defaultRowHeight: number;
  rowHeaderWidth: number;
  zoomFactor: number;
}> = ({ rows, parentRef, colWidths, defaultRowHeight, rowHeaderWidth, zoomFactor }) => {
  const container = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => defaultRowHeight,
    overscan: 20,
  });

  useLayoutEffect(() => {
    // Reset off-screen measurements too. A mounted row whose height stays the same
    // won't trigger ResizeObserver again after its cached measurement is cleared.
    rowVirtualizer.measure();
    container.current?.querySelectorAll<HTMLDivElement>('[data-index]').forEach(row => rowVirtualizer.measureElement?.(row));
  }, [colWidths, zoomFactor, rowVirtualizer]);

  return (
    <div ref={container} style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
      {rowVirtualizer.getVirtualItems().map(virtualRow => {
        const row = rows[virtualRow.index];
        return (
          <div
            key={row.number}
            ref={rowVirtualizer.measureElement}
            data-index={virtualRow.index}
            className="absolute left-0 top-0 flex text-xs"
            style={{
              transform: `translateY(${virtualRow.start}px)`,
              minHeight: defaultRowHeight,
              fontSize: 12 * zoomFactor,
            }}
          >
            <div
              className="sticky left-0 z-[1] flex shrink-0 items-center justify-center border-b border-r border-[#d8d8d8] bg-[#f7f7f7] text-[11px] text-[#777]"
              style={{ width: rowHeaderWidth, fontSize: 11 * zoomFactor, lineHeight: 1 }}
            >
              {row.number}
            </div>
            {row.cells.map((cell, ci) => {
              if (!cell) return null;
              const colSpan = cell.colSpan || 1;
              return (
                <div
                  key={ci}
                  className="min-w-0 shrink-0 whitespace-pre-wrap border-r border-[#e0e0e0]/70"
                  style={{
                    width: getSpanWidth(colWidths, ci, colSpan, zoomFactor),
                    borderBottomWidth: cell.continues ? 0 : 1,
                    fontFamily: cell.font || hasExtensionB(cell.v)
                      ? [JSON.stringify(cell.font ?? 'Arial'), '"PingFang SC"', '"Arial Unicode MS"', EXTENSION_B_FONT, 'sans-serif'].join(', ')
                      : undefined,
                    lineHeight: `${scaleSheetSize(CELL_LINE_HEIGHT, zoomFactor)}px`,
                    paddingLeft: CELL_HORIZONTAL_PADDING * zoomFactor,
                    paddingRight: CELL_HORIZONTAL_PADDING * zoomFactor,
                    paddingTop: CELL_VERTICAL_PADDING * zoomFactor,
                    paddingBottom: CELL_VERTICAL_PADDING * zoomFactor,
                    overflowWrap: 'anywhere',
                    backgroundColor: cell.bgColor || undefined,
                    color: cell.fontColor || (cell.bgColor ? contrastingTextColor(cell.bgColor) : undefined),
                    fontWeight: cell.bold ? 700 : undefined,
                  }}
                  title={cell.v}
                >
                  {cell.v}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

function startColumnResize(
  event: React.PointerEvent<HTMLDivElement>,
  columnIndex: number,
  startWidth: number,
  zoomFactor: number,
  onColumnResize: (columnIndex: number, width: number) => void,
) {
  event.preventDefault();
  event.stopPropagation();

  const startX = event.clientX;
  const ownerDocument = event.currentTarget.ownerDocument;
  const previousCursor = ownerDocument.body.style.cursor;
  const previousUserSelect = ownerDocument.body.style.userSelect;
  ownerDocument.body.style.cursor = 'col-resize';
  ownerDocument.body.style.userSelect = 'none';

  const handlePointerMove = (moveEvent: PointerEvent) => {
    onColumnResize(columnIndex, startWidth + (moveEvent.clientX - startX) / zoomFactor);
  };

  const stopResize = () => {
    ownerDocument.removeEventListener('pointermove', handlePointerMove);
    ownerDocument.removeEventListener('pointerup', stopResize);
    ownerDocument.removeEventListener('pointercancel', stopResize);
    ownerDocument.body.style.cursor = previousCursor;
    ownerDocument.body.style.userSelect = previousUserSelect;
  };

  ownerDocument.addEventListener('pointermove', handlePointerMove);
  ownerDocument.addEventListener('pointerup', stopResize);
  ownerDocument.addEventListener('pointercancel', stopResize);
}

function handleColumnResizeKeyDown(
  event: React.KeyboardEvent<HTMLDivElement>,
  columnIndex: number,
  currentWidth: number,
  onColumnResize: (columnIndex: number, width: number) => void,
) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const direction = event.key === 'ArrowRight' ? 1 : -1;
  const step = event.shiftKey ? 20 : 8;
  onColumnResize(columnIndex, currentWidth + direction * step);
}

function getColumnWidths(sheet: Record<string, unknown>, indices: number[]): number[] {
  const defaultWidth = getDefaultColumnWidth(indices.length);
  const columns = sheet['!cols'] as Array<XlsxColumnInfo | undefined> | undefined;
  return indices.map(index => {
    const column = columns?.[index];
    return column ? getColumnWidth(column, defaultWidth) : defaultWidth;
  });
}

function getColumnWidth(column: XlsxColumnInfo, defaultWidth: number): number {
  if (typeof column.wpx === 'number' && Number.isFinite(column.wpx)) {
    return clampColumnWidth(column.wpx);
  }

  const characterWidth = typeof column.wch === 'number' && Number.isFinite(column.wch)
    ? column.wch
    : column.width;
  if (typeof characterWidth === 'number' && Number.isFinite(characterWidth)) {
    return clampColumnWidth(Math.round(characterWidth * 7 + 12));
  }

  return defaultWidth;
}

function getDefaultColumnWidth(colCount: number): number {
  return Math.max(90, Math.min(180, Math.floor(900 / Math.max(colCount, 1))));
}

function getAutoFitColumnWidths({ rows, columns, colWidths }: SheetData): number[] {
  return colWidths.map((currentWidth, columnIndex) => {
    const headerWidth = estimateTextWidth(columnLabel(columns[columnIndex]), AUTO_FIT_HEADER_CHAR_WIDTH);
    const contentWidth = rows.reduce((maxWidth, row) => {
      const cell = row.cells[columnIndex];
      if (!cell || (cell.colSpan ?? 1) > 1) return maxWidth;
      return Math.max(maxWidth, estimateTextWidth(cell.v));
    }, headerWidth);

    return clampColumnWidth(Math.max(currentWidth, contentWidth + AUTO_FIT_PADDING));
  });
}

function estimateTextWidth(text: string, fallbackCharWidth = 7): number {
  let width = 0;
  for (const char of text) {
    width += getEstimatedCharacterWidth(char, fallbackCharWidth);
  }
  return width;
}

function getEstimatedCharacterWidth(char: string, fallbackCharWidth: number): number {
  if (/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/u.test(char)) return 13;
  if (/[\uff00-\uffef]/u.test(char)) return 12;
  if (/\s/u.test(char)) return 4;
  if (/[A-Z0-9]/u.test(char)) return 8;
  if (/[ilI.,;:|]/u.test(char)) return 4;
  return fallbackCharWidth;
}

function clampColumnWidth(width: number): number {
  return Math.max(MIN_COL_WIDTH, Math.min(MAX_COL_WIDTH, Math.round(width)));
}

function getSpanWidth(colWidths: number[], startColumn: number, colSpan: number, zoomFactor: number): number {
  return colWidths.slice(startColumn, startColumn + colSpan).reduce((sum, width) => sum + scaleSheetSize(width, zoomFactor), 0);
}

function scaleSheetSize(value: number, zoomFactor: number): number {
  return Math.max(1, Math.round(value * zoomFactor));
}

function contrastingTextColor(bgHex: string): string {
  const hex = bgHex.replace('#', '').slice(-6);
  const r = parseInt(hex.substring(0, 2), 16);
  const g = parseInt(hex.substring(2, 4), 16);
  const b = parseInt(hex.substring(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.5 ? '#383a42' : '#ffffff';
}
