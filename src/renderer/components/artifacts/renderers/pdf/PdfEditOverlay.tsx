import {
  PdfDrawKind,
  PdfEditAction,
  PdfInteractiveTool,
  PdfStampPreset,
} from '@shared/pdf/constants';
import type {
  NormalizedPdfPoint,
  NormalizedPdfRect,
  PdfEditRequest,
  PdfTextRun,
} from '@shared/pdf/types';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { i18nService } from '@/services/i18n';

const t = (key: string) => i18nService.t(key);

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export interface PdfEditOverlayProps {
  filePath: string;
  pageNumber: number;
  width: number;
  height: number;
  activeTool: PdfInteractiveTool;
  drawKind: PdfDrawKind;
  strokeColorHex: string;
  strokeWidth: number;
  textRuns: readonly PdfTextRun[];
  signatureDataUrl: string | null;
  stampKind: PdfStampPreset;
  stampWord: string;
  stampColorHex: string;
  onCommitEdit: (request: PdfEditRequest) => Promise<void>;
}

export const PdfEditOverlay: React.FC<PdfEditOverlayProps> = ({
  filePath,
  pageNumber,
  width,
  height,
  activeTool,
  drawKind,
  strokeColorHex,
  strokeWidth,
  textRuns,
  signatureDataUrl,
  stampKind,
  stampWord,
  stampColorHex,
  onCommitEdit,
}) => {
  const layerRef = useRef<HTMLDivElement>(null);

  // Live drawing / shape / redaction drag state
  const [dragPoints, setDragPoints] = useState<NormalizedPdfPoint[]>([]);
  const [dragStart, setDragStart] = useState<NormalizedPdfPoint | null>(null);
  const [dragCurrent, setDragCurrent] = useState<NormalizedPdfPoint | null>(null);
  const [hoverPoint, setHoverPoint] = useState<NormalizedPdfPoint | null>(null);

  // Inline popovers for Note / AddText / EditText
  const [noteAnchor, setNoteAnchor] = useState<NormalizedPdfPoint | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [addTextAnchor, setAddTextAnchor] = useState<NormalizedPdfPoint | null>(null);
  const [addTextDraft, setAddTextDraft] = useState('');
  const [addTextSize, setAddTextSize] = useState(13);
  const [editingRun, setEditingRun] = useState<PdfTextRun | null>(null);
  const [editRunDraft, setEditRunDraft] = useState('');

  // Clear local editors when tool changes
  useEffect(() => {
    setDragPoints([]);
    setDragStart(null);
    setDragCurrent(null);
    setNoteAnchor(null);
    setAddTextAnchor(null);
    setEditingRun(null);
  }, [activeTool, pageNumber]);

  const toNormPoint = useCallback((clientX: number, clientY: number): NormalizedPdfPoint | null => {
    const el = layerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clamp01((clientX - rect.left) / rect.width),
      y: clamp01((clientY - rect.top) / rect.height),
    };
  }, []);

  // Select and Highlight modes let native TextLayer selection handle pointer events.
  if (activeTool === PdfInteractiveTool.Select || activeTool === PdfInteractiveTool.Highlight) {
    return null;
  }

  const isDragTool = activeTool === PdfInteractiveTool.Draw || activeTool === PdfInteractiveTool.Redact;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-pdf-inline-editor]')) return;
    const pt = toNormPoint(e.clientX, e.clientY);
    if (!pt) return;

    if (activeTool === PdfInteractiveTool.Note) {
      e.preventDefault();
      setNoteAnchor(pt);
      setNoteDraft('');
      return;
    }

    if (activeTool === PdfInteractiveTool.AddText) {
      e.preventDefault();
      setAddTextAnchor(pt);
      setAddTextDraft('');
      return;
    }

    if (activeTool === PdfInteractiveTool.Sign) {
      e.preventDefault();
      if (!signatureDataUrl) return;
      void onCommitEdit({
        filePath,
        action: PdfEditAction.Sign,
        inPlace: true,
        page: pageNumber,
        point: pt,
        imageDataUrl: signatureDataUrl,
      });
      return;
    }

    if (activeTool === PdfInteractiveTool.Stamp) {
      e.preventDefault();
      void onCommitEdit({
        filePath,
        action: PdfEditAction.Stamp,
        inPlace: true,
        page: pageNumber,
        point: pt,
        stampKind,
        stampWord,
        colorHex: stampColorHex,
      });
      return;
    }

    if (isDragTool) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragStart(pt);
      setDragCurrent(pt);
      if (activeTool === PdfInteractiveTool.Draw && drawKind === PdfDrawKind.Ink) {
        setDragPoints([pt]);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = toNormPoint(e.clientX, e.clientY);
    if (!pt) return;

    if (activeTool === PdfInteractiveTool.Sign || activeTool === PdfInteractiveTool.Stamp) {
      setHoverPoint(pt);
    }

    if (!dragStart) return;
    setDragCurrent(pt);
    if (activeTool === PdfInteractiveTool.Draw && drawKind === PdfDrawKind.Ink) {
      setDragPoints(prev => {
        const last = prev[prev.length - 1];
        if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.004) return prev;
        return [...prev, pt];
      });
    }
  };

  const handlePointerUp = () => {
    if (!dragStart || !dragCurrent) return;
    const start = dragStart;
    const end = dragCurrent;
    const inkPts = dragPoints;
    setDragStart(null);
    setDragCurrent(null);
    setDragPoints([]);

    const minX = Math.min(start.x, end.x);
    const minY = Math.min(start.y, end.y);
    const rect: NormalizedPdfRect = {
      x: minX,
      y: minY,
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };

    if (activeTool === PdfInteractiveTool.Redact) {
      if (rect.width < 0.008 || rect.height < 0.006) return;
      void onCommitEdit({
        filePath,
        action: PdfEditAction.Redact,
        inPlace: true,
        page: pageNumber,
        rect,
      });
      return;
    }

    if (activeTool === PdfInteractiveTool.Draw) {
      if (drawKind === PdfDrawKind.Ink) {
        if (inkPts.length < 2) return;
        void onCommitEdit({
          filePath,
          action: PdfEditAction.Ink,
          inPlace: true,
          page: pageNumber,
          points: inkPts,
          colorHex: strokeColorHex,
          strokeWidth,
        });
      } else if (drawKind === PdfDrawKind.Square || drawKind === PdfDrawKind.Circle) {
        if (rect.width < 0.008 || rect.height < 0.008) return;
        void onCommitEdit({
          filePath,
          action: drawKind === PdfDrawKind.Square ? PdfEditAction.Square : PdfEditAction.Circle,
          inPlace: true,
          page: pageNumber,
          rect,
          colorHex: strokeColorHex,
          strokeWidth,
        });
      } else {
        if (Math.hypot(end.x - start.x, end.y - start.y) < 0.01) return;
        void onCommitEdit({
          filePath,
          action: drawKind === PdfDrawKind.Arrow ? PdfEditAction.Arrow : PdfEditAction.Line,
          inPlace: true,
          page: pageNumber,
          from: start,
          to: end,
          colorHex: strokeColorHex,
          strokeWidth,
        });
      }
    }
  };

  const dragBox = dragStart && dragCurrent
    ? {
        x: Math.min(dragStart.x, dragCurrent.x) * width,
        y: Math.min(dragStart.y, dragCurrent.y) * height,
        w: Math.abs(dragCurrent.x - dragStart.x) * width,
        h: Math.abs(dragCurrent.y - dragStart.y) * height,
      }
    : null;

  return (
    <div
      ref={layerRef}
      className="absolute inset-0 z-20 select-none"
      style={{
        cursor: activeTool === PdfInteractiveTool.EditText
          ? 'default'
          : activeTool === PdfInteractiveTool.AddText
            ? 'text'
            : 'crosshair',
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={() => setHoverPoint(null)}
    >
      {/* 1. Edit Existing PDF Text (`T_I`) clickable run outlines */}
      {activeTool === PdfInteractiveTool.EditText && textRuns.map(run => (
        <button
          key={run.index}
          type="button"
          onClick={e => {
            e.stopPropagation();
            setEditingRun(run);
            setEditRunDraft(run.text);
          }}
          title={run.text}
          className="absolute rounded-[2px] border border-dashed border-transparent transition-colors hover:border-[var(--dl-accent)] hover:bg-[var(--dl-accent-soft)]"
          style={{
            left: `${run.rect.x * 100}%`,
            top: `${run.rect.y * 100}%`,
            width: `${Math.max(1.2, run.rect.width * 100)}%`,
            height: `${Math.max(1.2, run.rect.height * 100)}%`,
          }}
        />
      ))}

      {/* Inline Edit Text Run Popover */}
      {editingRun && (
        <div
          data-pdf-inline-editor
          className="absolute z-30 flex items-center gap-1.5 rounded-xl border border-border bg-surface p-1.5 text-xs text-foreground shadow-popover"
          style={{
            left: `${Math.min(58, Math.max(2, editingRun.rect.x * 100))}%`,
            top: `${Math.min(86, Math.max(2, (editingRun.rect.y + editingRun.rect.height) * 100 + 1))}%`,
            minWidth: '220px',
            maxWidth: '90%',
          }}
        >
          <input
            type="text"
            autoFocus
            value={editRunDraft}
            onChange={e => setEditRunDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const target = editingRun;
                setEditingRun(null);
                void onCommitEdit({
                  filePath,
                  action: PdfEditAction.EditText,
                  inPlace: true,
                  page: pageNumber,
                  runIndex: target.index,
                  text: editRunDraft,
                });
              } else if (e.key === 'Escape') {
                setEditingRun(null);
              }
            }}
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground focus:border-[var(--dl-accent)] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => {
              const target = editingRun;
              setEditingRun(null);
              void onCommitEdit({
                filePath,
                action: PdfEditAction.EditText,
                inPlace: true,
                page: pageNumber,
                runIndex: target.index,
                text: editRunDraft,
              });
            }}
            className="dl-btn-primary shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium"
          >
            {t('pdfEditTextSave')}
          </button>
          <button
            type="button"
            onClick={() => setEditingRun(null)}
            className="shrink-0 rounded-full px-1.5 py-0.5 text-muted hover:bg-surface-raised"
          >
            ×
          </button>
        </div>
      )}

      {/* 2. Sticky Note inline creator */}
      {noteAnchor && (
        <div
          data-pdf-inline-editor
          className="absolute z-30 w-56 rounded-xl border border-amber-400/60 bg-surface p-2 text-xs text-foreground shadow-popover"
          style={{
            left: `${Math.min(55, Math.max(2, noteAnchor.x * 100))}%`,
            top: `${Math.min(75, Math.max(2, noteAnchor.y * 100))}%`,
          }}
        >
          <textarea
            autoFocus
            rows={3}
            value={noteDraft}
            onChange={e => setNoteDraft(e.target.value)}
            placeholder={t('pdfNoteInputPlaceholder')}
            className="w-full resize-none rounded-lg border border-border bg-background p-1.5 text-xs text-foreground focus:border-[var(--dl-accent)] focus:outline-none"
          />
          <div className="mt-1.5 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setNoteAnchor(null)}
              className="rounded-full px-2.5 py-0.5 text-[11px] text-muted hover:bg-surface-raised"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              disabled={!noteDraft.trim()}
              onClick={() => {
                const pt = noteAnchor;
                const text = noteDraft.trim();
                setNoteAnchor(null);
                if (!text) return;
                void onCommitEdit({
                  filePath,
                  action: PdfEditAction.AddNote,
                  inPlace: true,
                  page: pageNumber,
                  point: pt,
                  noteText: text,
                  colorHex: strokeColorHex,
                });
              }}
              className="dl-btn-primary rounded-full px-2.5 py-0.5 text-[11px] font-medium disabled:opacity-40"
            >
              {t('save')}
            </button>
          </div>
        </div>
      )}

      {/* 3. Add Text Box inline creator */}
      {addTextAnchor && (
        <div
          data-pdf-inline-editor
          className="absolute z-30 w-60 rounded-xl border border-border bg-surface p-2 text-xs text-foreground shadow-popover"
          style={{
            left: `${Math.min(54, Math.max(2, addTextAnchor.x * 100))}%`,
            top: `${Math.min(76, Math.max(2, addTextAnchor.y * 100))}%`,
          }}
        >
          <input
            type="text"
            autoFocus
            value={addTextDraft}
            onChange={e => setAddTextDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && addTextDraft.trim()) {
                e.preventDefault();
                const pt = addTextAnchor;
                const txt = addTextDraft.trim();
                setAddTextAnchor(null);
                void onCommitEdit({
                  filePath,
                  action: PdfEditAction.AddText,
                  inPlace: true,
                  page: pageNumber,
                  point: pt,
                  text: txt,
                  fontSize: addTextSize,
                  colorHex: strokeColorHex,
                });
              } else if (e.key === 'Escape') {
                setAddTextAnchor(null);
              }
            }}
            placeholder={t('pdfAddTextPlaceholder')}
            className="w-full rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground focus:border-[var(--dl-accent)] focus:outline-none"
          />
          <div className="mt-1.5 flex items-center justify-between gap-1">
            <select
              value={addTextSize}
              onChange={e => setAddTextSize(Number(e.target.value))}
              className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
            >
              {[10, 12, 14, 18, 24].map(sz => (
                <option key={sz} value={sz}>{sz}pt</option>
              ))}
            </select>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setAddTextAnchor(null)}
                className="rounded-full px-2 py-0.5 text-[11px] text-muted hover:bg-surface-raised"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={!addTextDraft.trim()}
                onClick={() => {
                  const pt = addTextAnchor;
                  const txt = addTextDraft.trim();
                  setAddTextAnchor(null);
                  if (!txt) return;
                  void onCommitEdit({
                    filePath,
                    action: PdfEditAction.AddText,
                    inPlace: true,
                    page: pageNumber,
                    point: pt,
                    text: txt,
                    fontSize: addTextSize,
                    colorHex: strokeColorHex,
                  });
                }}
                className="dl-btn-primary rounded-full px-2.5 py-0.5 text-[11px] font-medium disabled:opacity-40"
              >
                {t('save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Live SVG Draw / Shape / Redact preview */}
      {(dragPoints.length > 1 || dragBox) && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${width} ${height}`}>
          {activeTool === PdfInteractiveTool.Draw && drawKind === PdfDrawKind.Ink && dragPoints.length > 1 && (
            <polyline
              fill="none"
              stroke={strokeColorHex}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
              points={dragPoints.map(p => `${p.x * width},${p.y * height}`).join(' ')}
            />
          )}
          {activeTool === PdfInteractiveTool.Draw && drawKind === PdfDrawKind.Square && dragBox && (
            <rect
              x={dragBox.x}
              y={dragBox.y}
              width={dragBox.w}
              height={dragBox.h}
              fill="none"
              stroke={strokeColorHex}
              strokeWidth={strokeWidth}
            />
          )}
          {activeTool === PdfInteractiveTool.Draw && drawKind === PdfDrawKind.Circle && dragBox && (
            <ellipse
              cx={dragBox.x + dragBox.w / 2}
              cy={dragBox.y + dragBox.h / 2}
              rx={dragBox.w / 2}
              ry={dragBox.h / 2}
              fill="none"
              stroke={strokeColorHex}
              strokeWidth={strokeWidth}
            />
          )}
          {activeTool === PdfInteractiveTool.Draw && (drawKind === PdfDrawKind.Line || drawKind === PdfDrawKind.Arrow) && dragStart && dragCurrent && (
            <line
              x1={dragStart.x * width}
              y1={dragStart.y * height}
              x2={dragCurrent.x * width}
              y2={dragCurrent.y * height}
              stroke={strokeColorHex}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
            />
          )}
          {activeTool === PdfInteractiveTool.Redact && dragBox && (
            <rect
              x={dragBox.x}
              y={dragBox.y}
              width={dragBox.w}
              height={dragBox.h}
              fill="rgba(0, 0, 0, 0.85)"
              stroke="#ef4444"
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
          )}
        </svg>
      )}

      {/* 5. Ghost placement preview for Signature & Stamp */}
      {activeTool === PdfInteractiveTool.Sign && signatureDataUrl && hoverPoint && (
        <img
          src={signatureDataUrl}
          alt=""
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 opacity-70"
          style={{
            left: `${hoverPoint.x * 100}%`,
            top: `${hoverPoint.y * 100}%`,
            width: '28%',
          }}
        />
      )}

      {activeTool === PdfInteractiveTool.Stamp && hoverPoint && (
        <div
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded border-2 border-double px-3 py-1 text-xs font-bold tracking-wider opacity-75"
          style={{
            left: `${hoverPoint.x * 100}%`,
            top: `${hoverPoint.y * 100}%`,
            borderColor: stampColorHex,
            color: stampColorHex,
          }}
        >
          {stampWord || stampKind.toUpperCase()}
        </div>
      )}
    </div>
  );
};
