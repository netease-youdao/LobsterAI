import {
  PDF_HIGHLIGHT_HEX,
  PdfDrawKind,
  PdfEditAction,
  PdfExportFormat,
  PdfHighlightColor,
  PdfInteractiveTool,
  PdfMarkupKind,
  PdfPageLayoutMode,
  PdfReadingTheme,
  PdfStampPreset,
} from '@shared/pdf/constants';
import type { PdfEngineStatus } from '@shared/pdf/types';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';

const t = (key: string) => i18nService.t(key);

const DRAW_COLORS = ['#0a7659', '#ef4444', '#2563eb', '#f59e0b', '#111827'] as const;
const MARKUP_COLORS: readonly PdfHighlightColor[] = [
  PdfHighlightColor.Yellow,
  PdfHighlightColor.Green,
  PdfHighlightColor.Blue,
  PdfHighlightColor.Red,
  PdfHighlightColor.Purple,
];

const STAMP_PRESETS: readonly { preset: PdfStampPreset; i18nKey: string; colorHex: string }[] = [
  { preset: PdfStampPreset.Approved, i18nKey: 'pdfStampApproved', colorHex: '#15803d' },
  { preset: PdfStampPreset.Draft, i18nKey: 'pdfStampDraft', colorHex: '#6b7280' },
  { preset: PdfStampPreset.Confidential, i18nKey: 'pdfStampConfidential', colorHex: '#dc2626' },
  { preset: PdfStampPreset.Reviewed, i18nKey: 'pdfStampReviewed', colorHex: '#2563eb' },
  { preset: PdfStampPreset.Final, i18nKey: 'pdfStampFinal', colorHex: '#0a7659' },
  { preset: PdfStampPreset.Rejected, i18nKey: 'pdfStampRejected', colorHex: '#b91c1c' },
];

/* ── Darkline-faithful 15px crisp vector icons matching screenshot ──────── */

const IconSidebar = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <line x1="9" y1="4" x2="9" y2="20" />
  </svg>
);

const IconReadingMode = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <rect x="5" y="3" width="14" height="18" rx="2" />
    <line x1="8.5" y1="8" x2="15.5" y2="8" />
    <line x1="8.5" y1="12" x2="15.5" y2="12" />
    <line x1="8.5" y1="16" x2="12.5" y2="16" />
  </svg>
);

const IconHighlighter = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 11l6-6 4 4-6 6H9v-4z" />
    <line x1="4" y1="20" x2="20" y2="20" />
  </svg>
);

const IconStickyNote = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v10a1.5 1.5 0 0 1-1.5 1.5H13l-4 3v-3H5.5A1.5 1.5 0 0 1 4 15.5v-10z" />
  </svg>
);

const IconDraw = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
  </svg>
);

const IconEditText = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 6h10M9 6v12M6.5 18h5" />
    <path d="M17 10v9M15 10h4M15 19h4" />
  </svg>
);

const IconAddText = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 6h14M12 6v13M9 19h6" />
  </svg>
);

const IconSignature = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 16c2.5-5 4.5-8 5.5-8s.5 6 2 6 2.5-4 4-4 1.5 4 3 4c1 0 2-.8 3.5-2" />
    <line x1="3" y1="20" x2="21" y2="20" />
  </svg>
);

const IconStamp = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="6" width="18" height="12" rx="2.5" transform="rotate(-8 12 12)" />
    <line x1="7.5" y1="12" x2="16.5" y2="12" transform="rotate(-8 12 12)" />
  </svg>
);

const IconLayout = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <rect x="6" y="3.5" width="12" height="17" rx="2" />
  </svg>
);

const IconLayoutDouble = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="7.5" height="16" rx="1.5" />
    <rect x="13.5" y="4" width="7.5" height="16" rx="1.5" />
  </svg>
);

const IconCaret = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const IconSearch = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="11" cy="11" r="7" />
    <line x1="20" y1="20" x2="16.2" y2="16.2" />
  </svg>
);

const IconSparkle = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.5l-1.9-5.4L5 10.2l5.1-1.9L12 3z" />
  </svg>
);

const IconMore = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="5" cy="12" r="1.4" />
    <circle cx="12" cy="12" r="1.4" />
    <circle cx="19" cy="12" r="1.4" />
  </svg>
);

const IconChevronLeft = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="15 18 9 12 15 6" />
  </svg>
);

const IconChevronRight = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const IconMinus = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const IconPlus = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const IconUndo = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 10h11a5 5 0 0 1 0 10h-3" />
    <polyline points="7 6 3 10 7 14" />
  </svg>
);

const IconTheme: React.FC<{ theme: PdfReadingTheme }> = ({ theme }) => {
  if (theme === PdfReadingTheme.Dark) {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" />
      </svg>
    );
  }
  if (theme === PdfReadingTheme.Sepia) {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H12v18H4.5A2.5 2.5 0 0 1 2 18.5v-13z" />
        <path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H12v18h7.5a2.5 2.5 0 0 0 2.5-2.5v-13z" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="4" />
      <line x1="12" y1="2.5" x2="12" y2="5" />
      <line x1="12" y1="19" x2="12" y2="21.5" />
      <line x1="2.5" y1="12" x2="5" y2="12" />
      <line x1="19" y1="12" x2="21.5" y2="12" />
    </svg>
  );
};

const IconSplit = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <line x1="3" y1="12" x2="21" y2="12" />
  </svg>
);

type OpenPopover = 'markup' | 'draw' | 'sign' | 'stamp' | 'more' | null;

export interface PdfToolbarProps {
  currentPage: number;
  pageCount: number;
  zoomFactor: number;
  sidebarOpen: boolean;
  notesOpen: boolean;
  notesCount: number;
  findOpen: boolean;
  readingMode: boolean;
  pageLayout: PdfPageLayoutMode;
  activeTool: PdfInteractiveTool;
  markupKind: PdfMarkupKind;
  markupColor: PdfHighlightColor;
  drawKind: PdfDrawKind;
  strokeColorHex: string;
  strokeWidth: number;
  savedSignatures: readonly string[];
  activeSignature: string | null;
  stampKind: PdfStampPreset;
  stampWord: string;
  undoCount: number;
  engineStatus: PdfEngineStatus | null;
  installingEngine: boolean;
  busyAction: string | null;
  scannedPageCount: number;
  canAskAi: boolean;
  onToggleSidebar: () => void;
  onToggleReadingMode: () => void;
  onJumpToPage: (page: number) => void;
  onSelectTool: (tool: PdfInteractiveTool) => void;
  onChangeMarkup: (kind: PdfMarkupKind, color: PdfHighlightColor) => void;
  onChangeDraw: (kind: PdfDrawKind, colorHex: string, width: number) => void;
  onSelectSignature: (dataUrl: string) => void;
  onOpenSignatureModal: () => void;
  onChangeStamp: (preset: PdfStampPreset, word: string, colorHex: string) => void;
  onUndoEdit: () => void;
  onTogglePageLayout: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onToggleFind: () => void;
  onToggleNotes: () => void;
  onPaperGuide: () => void;
  onAutoAnnotate: () => void;
  onOcrCurrentPage: () => void;
  onExportFormat: (format: PdfExportFormat) => void;
  onQuickEdit: (action: PdfEditAction) => void;
  onInstallEngine: () => void;
  onSwitchNativePreview: () => void;
}

export const PdfToolbar: React.FC<PdfToolbarProps> = ({
  currentPage,
  pageCount,
  zoomFactor,
  sidebarOpen,
  notesOpen,
  notesCount,
  findOpen,
  readingMode,
  pageLayout,
  activeTool,
  markupKind,
  markupColor,
  drawKind,
  strokeColorHex,
  strokeWidth,
  savedSignatures,
  activeSignature,
  stampKind,
  stampWord,
  undoCount,
  engineStatus,
  installingEngine,
  busyAction,
  scannedPageCount,
  canAskAi,
  onToggleSidebar,
  onToggleReadingMode,
  onJumpToPage,
  onSelectTool,
  onChangeMarkup,
  onChangeDraw,
  onSelectSignature,
  onOpenSignatureModal,
  onChangeStamp,
  onUndoEdit,
  onTogglePageLayout,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onToggleFind,
  onToggleNotes,
  onPaperGuide,
  onAutoAnnotate,
  onOcrCurrentPage,
  onExportFormat,
  onQuickEdit,
  onInstallEngine,
  onSwitchNativePreview,
}) => {
  const [toolbarWidth, setToolbarWidth] = useState(800);
  const [editingPage, setEditingPage] = useState(false);
  const [pageDraft, setPageDraft] = useState(String(currentPage));
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [popoverPos, setPopoverPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const [customStampDraft, setCustomStampDraft] = useState(stampWord);

  const toolbarRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const anchorRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    setPageDraft(String(currentPage));
  }, [currentPage]);

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const sync = () => setToolbarWidth(el.clientWidth);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const updatePopoverPos = useCallback(() => {
    if (!openPopover) return;
    const anchor = anchorRefs.current[openPopover];
    if (!anchor) return;
    const widthMap: Record<Exclude<OpenPopover, null>, number> = {
      markup: 212,
      draw: 224,
      sign: 220,
      stamp: 236,
      more: 236,
    };
    const POPOVER_W = widthMap[openPopover];
    const PAD = 8;
    const btnRect = anchor.getBoundingClientRect();
    const barRect = toolbarRef.current?.getBoundingClientRect();
    const minLeft = Math.max(PAD, (barRect?.left ?? 0) + PAD);
    const maxRight = Math.min(window.innerWidth, barRect?.right ?? window.innerWidth) - PAD;
    const maxLeft = Math.max(minLeft, maxRight - POPOVER_W);
    const preferred = openPopover === 'more'
      ? btnRect.right - POPOVER_W
      : btnRect.left;
    const left = Math.max(minLeft, Math.min(preferred, maxLeft));
    const top = Math.min(window.innerHeight - 160, btnRect.bottom + 6);
    const maxHeight = Math.max(180, window.innerHeight - top - 12);
    setPopoverPos({ left, top, maxHeight });
  }, [openPopover]);

  useLayoutEffect(() => {
    if (!openPopover) {
      setPopoverPos(null);
      return undefined;
    }
    updatePopoverPos();
    window.addEventListener('resize', updatePopoverPos);
    window.addEventListener('scroll', updatePopoverPos, true);
    return () => {
      window.removeEventListener('resize', updatePopoverPos);
      window.removeEventListener('scroll', updatePopoverPos, true);
    };
  }, [openPopover, updatePopoverPos]);

  useEffect(() => {
    if (!openPopover) return undefined;
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popoverRef.current?.contains(target)) return;
      if (Object.values(anchorRefs.current).some(el => el?.contains(target))) return;
      setOpenPopover(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPopover(null);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [openPopover]);

  const engineAvailable = Boolean(engineStatus?.available);
  const pluginDisabled = engineStatus?.pluginActive === false;
  // Responsive folding matching Darkline tools.rs: drop inline zoom first, then fold center edit tools into `⋯`
  const showInlineZoom = toolbarWidth >= 760;
  const showFullTools = toolbarWidth >= 600;
  const showCoreTools = toolbarWidth >= 430;

  const toggleTool = (tool: PdfInteractiveTool) => {
    onSelectTool(activeTool === tool ? PdfInteractiveTool.Select : tool);
  };

  const togglePopover = (key: Exclude<OpenPopover, null>) => {
    setOpenPopover(prev => (prev === key ? null : key));
  };

  const toolBtnClass = (active: boolean) => (
    `flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
      active
        ? 'dl-accent-soft-bg'
        : 'text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-35'
    }`
  );

  const caretBtnClass = (open: boolean) => (
    `flex h-7 w-4 shrink-0 items-center justify-center rounded-md text-muted transition-colors ${
      open ? 'bg-surface-raised text-foreground' : 'hover:bg-surface-raised hover:text-foreground'
    }`
  );

  return (
    <div
      ref={toolbarRef}
      className="flex h-10 shrink-0 flex-nowrap items-center justify-between gap-1.5 border-b border-border/80 bg-surface px-2 text-xs text-foreground select-none"
    >
      {/* Left: [| ] Sidebar · 1 / 15 · [📄] Reading Mode */}
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={t('pdfToggleSidebar')}
          title={t('pdfToggleSidebar')}
          className={toolBtnClass(sidebarOpen)}
        >
          <IconSidebar />
        </button>

        {editingPage ? (
          <form
            onSubmit={e => {
              e.preventDefault();
              const parsed = Number.parseInt(pageDraft, 10);
              if (Number.isInteger(parsed) && parsed >= 1 && parsed <= pageCount) {
                onJumpToPage(parsed);
              }
              setEditingPage(false);
            }}
            className="flex items-center"
          >
            <input
              type="text"
              autoFocus
              inputMode="numeric"
              value={pageDraft}
              onChange={e => setPageDraft(e.target.value)}
              onBlur={() => setEditingPage(false)}
              className="h-6 w-12 rounded-md border border-[var(--dl-accent)] bg-background px-1.5 text-center text-xs tabular-nums focus:outline-none"
            />
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setPageDraft(String(currentPage));
              setEditingPage(true);
            }}
            title={t('pdfCurrentPage')}
            className="h-7 rounded-lg px-2 text-xs font-medium tabular-nums text-foreground hover:bg-surface-raised"
          >
            {currentPage} / {pageCount}
          </button>
        )}

        <button
          type="button"
          disabled={!engineAvailable}
          onClick={onToggleReadingMode}
          aria-label={t('pdfReadingMode')}
          title={t('pdfReadingMode')}
          className={toolBtnClass(readingMode)}
        >
          <IconReadingMode />
        </button>

        {busyAction && (
          <span className="max-w-[90px] truncate rounded-full bg-surface-raised px-2 py-0.5 text-[10px] text-muted">
            {busyAction}…
          </span>
        )}
      </div>

      {/* Center: Darkline 7-tool interactive group (Highlight ▾, Note, Draw ▾, EditText, AddText, Sign ▾, Stamp ▾) */}
      {!readingMode && engineAvailable && showCoreTools && (
        <div className="flex shrink-0 items-center gap-0.5">
          {/* 1. Highlight / Underline / Strike / Squiggly ▾ */}
          <div ref={el => { anchorRefs.current.markup = el; }} className="flex items-center">
            <button
              type="button"
              onClick={() => toggleTool(PdfInteractiveTool.Highlight)}
              title={t('pdfToolMarkup')}
              aria-label={t('pdfToolMarkup')}
              className={toolBtnClass(activeTool === PdfInteractiveTool.Highlight)}
            >
              <IconHighlighter />
            </button>
            <button
              type="button"
              onClick={() => togglePopover('markup')}
              aria-label={t('pdfToolMarkup')}
              className={caretBtnClass(openPopover === 'markup')}
            >
              <IconCaret />
            </button>
          </div>

          {/* 2. Sticky Note */}
          <button
            type="button"
            onClick={() => toggleTool(PdfInteractiveTool.Note)}
            title={t('pdfToolNote')}
            aria-label={t('pdfToolNote')}
            className={toolBtnClass(activeTool === PdfInteractiveTool.Note)}
          >
            <IconStickyNote />
          </button>

          {/* 3. Draw & Shapes ▾ */}
          <div ref={el => { anchorRefs.current.draw = el; }} className="flex items-center">
            <button
              type="button"
              onClick={() => toggleTool(PdfInteractiveTool.Draw)}
              title={t('pdfToolDraw')}
              aria-label={t('pdfToolDraw')}
              className={toolBtnClass(activeTool === PdfInteractiveTool.Draw)}
            >
              <IconDraw />
            </button>
            <button
              type="button"
              onClick={() => togglePopover('draw')}
              aria-label={t('pdfToolDraw')}
              className={caretBtnClass(openPopover === 'draw')}
            >
              <IconCaret />
            </button>
          </div>

          {/* 4. Edit Existing PDF Text (T_I) */}
          <button
            type="button"
            onClick={() => toggleTool(PdfInteractiveTool.EditText)}
            title={t('pdfToolEditText')}
            aria-label={t('pdfToolEditText')}
            className={toolBtnClass(activeTool === PdfInteractiveTool.EditText)}
          >
            <IconEditText />
          </button>

          {/* 5. Add Text Box (T) */}
          <button
            type="button"
            onClick={() => toggleTool(PdfInteractiveTool.AddText)}
            title={t('pdfToolAddText')}
            aria-label={t('pdfToolAddText')}
            className={toolBtnClass(activeTool === PdfInteractiveTool.AddText)}
          >
            <IconAddText />
          </button>

          {/* 6. Sign ▾ */}
          {showFullTools && (
            <div ref={el => { anchorRefs.current.sign = el; }} className="flex items-center">
              <button
                type="button"
                onClick={() => {
                  if (activeTool === PdfInteractiveTool.Sign) {
                    onSelectTool(PdfInteractiveTool.Select);
                  } else if (activeSignature) {
                    onSelectTool(PdfInteractiveTool.Sign);
                  } else {
                    onOpenSignatureModal();
                  }
                }}
                title={t('pdfToolSign')}
                aria-label={t('pdfToolSign')}
                className={toolBtnClass(activeTool === PdfInteractiveTool.Sign)}
              >
                <IconSignature />
              </button>
              <button
                type="button"
                onClick={() => togglePopover('sign')}
                aria-label={t('pdfToolSign')}
                className={caretBtnClass(openPopover === 'sign')}
              >
                <IconCaret />
              </button>
            </div>
          )}

          {/* 7. Stamp ▾ */}
          {showFullTools && (
            <div ref={el => { anchorRefs.current.stamp = el; }} className="flex items-center">
              <button
                type="button"
                onClick={() => toggleTool(PdfInteractiveTool.Stamp)}
                title={t('pdfToolStamp')}
                aria-label={t('pdfToolStamp')}
                className={toolBtnClass(activeTool === PdfInteractiveTool.Stamp)}
              >
                <IconStamp />
              </button>
              <button
                type="button"
                onClick={() => togglePopover('stamp')}
                aria-label={t('pdfToolStamp')}
                className={caretBtnClass(openPopover === 'stamp')}
              >
                <IconCaret />
              </button>
            </div>
          )}

          {undoCount > 0 && (
            <button
              type="button"
              onClick={onUndoEdit}
              title={`${t('pdfToolUndo')} (⌘Z)`}
              aria-label={t('pdfToolUndo')}
              className="ml-0.5 flex h-7 w-7 items-center justify-center rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground"
            >
              <IconUndo />
            </button>
          )}
        </div>
      )}

      {/* Right: [▯] Layout · − 145% + · 🔍 · 💬 Notes · ✨ Paper Guide · ⋯ */}
      <div className="flex shrink-0 items-center gap-1">
        {pluginDisabled ? (
          <span
            className="rounded-full border border-border/80 bg-surface-raised px-2 py-0.5 text-[11px] text-muted"
            title={t('pdfPluginDisabledTooltip')}
          >
            {t('pdfPluginDisabledHint')}
          </span>
        ) : !engineAvailable && engineStatus?.platformSupported && (
          <button
            type="button"
            disabled={installingEngine}
            onClick={onInstallEngine}
            className="h-7 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
          >
            {installingEngine ? t('pdfInstallingEngine') : t('pdfInstallEngine')}
          </button>
        )}

        {!readingMode && (
          <button
            type="button"
            onClick={onTogglePageLayout}
            title={pageLayout === PdfPageLayoutMode.Double ? t('pdfLayoutSingle') : t('pdfLayoutDouble')}
            aria-label={t('pdfLayoutDouble')}
            className={toolBtnClass(pageLayout === PdfPageLayoutMode.Double)}
          >
            {pageLayout === PdfPageLayoutMode.Double ? <IconLayoutDouble /> : <IconLayout />}
          </button>
        )}

        {!readingMode && showInlineZoom && (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={onZoomOut}
              title={`${t('pdfZoomOut')} (⌘−)`}
              aria-label={t('pdfZoomOut')}
              className={toolBtnClass(false)}
            >
              <IconMinus />
            </button>
            <button
              type="button"
              onClick={onResetZoom}
              title={`${t('pdfZoomReset')} (⌘0)`}
              className="h-7 min-w-[44px] rounded-lg px-1.5 text-xs font-medium tabular-nums text-foreground hover:bg-surface-raised"
            >
              {Math.round(zoomFactor * 100)}%
            </button>
            <button
              type="button"
              onClick={onZoomIn}
              title={`${t('pdfZoomIn')} (⌘+)`}
              aria-label={t('pdfZoomIn')}
              className={toolBtnClass(false)}
            >
              <IconPlus />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={onToggleFind}
          aria-label={t('pdfSidebarSearch')}
          title={`${t('pdfSidebarSearch')} (⌘F)`}
          className={toolBtnClass(findOpen)}
        >
          <IconSearch />
        </button>

        <button
          type="button"
          onClick={onToggleNotes}
          aria-label={t('pdfSidebarNotes')}
          title={t('pdfSidebarNotes')}
          className={`flex h-7 items-center gap-1 rounded-lg px-1.5 transition-colors ${
            notesOpen
              ? 'dl-accent-soft-bg'
              : 'text-secondary hover:bg-surface-raised hover:text-foreground'
          }`}
        >
          <IconStickyNote />
          {notesCount > 0 && <span className="text-[11px] tabular-nums">{notesCount}</span>}
        </button>

        {canAskAi && (
          <button
            type="button"
            onClick={onPaperGuide}
            title={t('pdfPaperGuideAction')}
            className="dl-btn-primary inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium"
          >
            <IconSparkle />
            <span className="hidden xl:inline">{t('pdfPaperGuideAction')}</span>
          </button>
        )}

        <button
          ref={el => { anchorRefs.current.more = el; }}
          type="button"
          onClick={() => togglePopover('more')}
          aria-expanded={openPopover === 'more'}
          aria-label={t('pdfToolsMenu')}
          title={t('pdfToolsMenu')}
          className={toolBtnClass(openPopover === 'more')}
        >
          <IconMore />
        </button>
      </div>

      {/* Portal Popovers (strictly clamped inside panel bounds) */}
      {openPopover && popoverPos && createPortal(
        <div
          ref={popoverRef}
          className="fixed z-[110] overflow-y-auto rounded-xl border border-border bg-surface p-2 text-xs text-foreground shadow-popover"
          style={{
            left: popoverPos.left,
            top: popoverPos.top,
            maxHeight: popoverPos.maxHeight,
            width: openPopover === 'markup' ? 212 : openPopover === 'draw' ? 224 : openPopover === 'sign' ? 220 : 236,
          }}
        >
          {openPopover === 'markup' && (
            <div className="space-y-2">
              <div className="space-y-0.5">
                {([
                  { kind: PdfMarkupKind.Highlight, label: t('pdfMarkupHighlight') },
                  { kind: PdfMarkupKind.Underline, label: t('pdfMarkupUnderline') },
                  { kind: PdfMarkupKind.Strike, label: t('pdfMarkupStrike') },
                  { kind: PdfMarkupKind.Squiggly, label: t('pdfMarkupSquiggly') },
                ] as const).map(item => (
                  <button
                    key={item.kind}
                    type="button"
                    onClick={() => {
                      onChangeMarkup(item.kind, markupColor);
                      onSelectTool(PdfInteractiveTool.Highlight);
                      setOpenPopover(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left ${
                      markupKind === item.kind ? 'dl-accent-soft-bg font-medium' : 'hover:bg-surface-raised'
                    }`}
                  >
                    <span>{item.label}</span>
                    {markupKind === item.kind && <span>✓</span>}
                  </button>
                ))}
              </div>
              <div className="border-t border-border/70 pt-2">
                <div className="flex items-center justify-around">
                  {MARKUP_COLORS.map(color => (
                    <button
                      key={color}
                      type="button"
                      onClick={() => {
                        onChangeMarkup(markupKind, color);
                        onSelectTool(PdfInteractiveTool.Highlight);
                      }}
                      className={`h-5 w-5 rounded-full border-2 transition-transform ${
                        markupColor === color ? 'scale-115 border-foreground' : 'border-black/15'
                      }`}
                      style={{ backgroundColor: PDF_HIGHLIGHT_HEX[color] }}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}

          {openPopover === 'draw' && (
            <div className="space-y-2">
              <div className="space-y-0.5">
                {([
                  { kind: PdfDrawKind.Ink, label: t('pdfDrawInk') },
                  { kind: PdfDrawKind.Square, label: t('pdfDrawSquare') },
                  { kind: PdfDrawKind.Circle, label: t('pdfDrawCircle') },
                  { kind: PdfDrawKind.Line, label: t('pdfDrawLine') },
                  { kind: PdfDrawKind.Arrow, label: t('pdfDrawArrow') },
                ] as const).map(item => (
                  <button
                    key={item.kind}
                    type="button"
                    onClick={() => {
                      onChangeDraw(item.kind, strokeColorHex, strokeWidth);
                      onSelectTool(PdfInteractiveTool.Draw);
                      setOpenPopover(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left ${
                      drawKind === item.kind ? 'dl-accent-soft-bg font-medium' : 'hover:bg-surface-raised'
                    }`}
                  >
                    <span>{item.label}</span>
                    {drawKind === item.kind && <span>✓</span>}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-around border-t border-border/70 pt-2">
                {DRAW_COLORS.map(hex => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => {
                      onChangeDraw(drawKind, hex, strokeWidth);
                      onSelectTool(PdfInteractiveTool.Draw);
                    }}
                    className={`h-5 w-5 rounded-full border-2 ${strokeColorHex === hex ? 'scale-115 border-foreground' : 'border-black/15'}`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
              <div className="flex items-center justify-between border-t border-border/70 pt-2">
                {[1.5, 2.5, 4].map(w => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => {
                      onChangeDraw(drawKind, strokeColorHex, w);
                      onSelectTool(PdfInteractiveTool.Draw);
                    }}
                    className={`flex-1 rounded-full py-1 text-center text-[11px] tabular-nums ${
                      strokeWidth === w ? 'dl-accent-soft-bg font-medium' : 'text-muted hover:bg-surface-raised'
                    }`}
                  >
                    {w}pt
                  </button>
                ))}
              </div>
            </div>
          )}

          {openPopover === 'sign' && (
            <div className="space-y-1.5">
              {savedSignatures.map((sig, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    onSelectSignature(sig);
                    onSelectTool(PdfInteractiveTool.Sign);
                    setOpenPopover(null);
                  }}
                  className={`flex h-12 w-full items-center justify-center rounded-lg border bg-white p-1.5 ${
                    activeSignature === sig ? 'border-[var(--dl-accent)] ring-1 ring-[var(--dl-accent)]' : 'border-border'
                  }`}
                >
                  <img src={sig} alt="Signature" className="max-h-full max-w-full object-contain" />
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setOpenPopover(null);
                  onOpenSignatureModal();
                }}
                className="dl-btn-primary w-full rounded-lg py-1.5 text-center text-xs font-medium"
              >
                {t('pdfSignCreateNew')}
              </button>
            </div>
          )}

          {openPopover === 'stamp' && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                {STAMP_PRESETS.map(item => {
                  const word = t(item.i18nKey);
                  return (
                    <button
                      key={item.preset}
                      type="button"
                      onClick={() => {
                        onChangeStamp(item.preset, word, item.colorHex);
                        onSelectTool(PdfInteractiveTool.Stamp);
                        setOpenPopover(null);
                      }}
                      className={`rounded-lg border px-2 py-1.5 text-center text-[11px] font-bold tracking-wide transition-colors ${
                        stampKind === item.preset ? 'bg-surface-raised ring-1 ring-[var(--dl-accent)]' : 'hover:bg-surface-raised'
                      }`}
                      style={{ borderColor: `${item.colorHex}55`, color: item.colorHex }}
                    >
                      {word}
                    </button>
                  );
                })}
              </div>
              <form
                onSubmit={e => {
                  e.preventDefault();
                  const word = customStampDraft.trim();
                  if (!word) return;
                  onChangeStamp(PdfStampPreset.Custom, word, '#dc2626');
                  onSelectTool(PdfInteractiveTool.Stamp);
                  setOpenPopover(null);
                }}
                className="flex gap-1 border-t border-border/70 pt-2"
              >
                <input
                  type="text"
                  value={customStampDraft}
                  onChange={e => setCustomStampDraft(e.target.value)}
                  placeholder={t('pdfStampCustomPlaceholder')}
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1 text-xs focus:border-[var(--dl-accent)] focus:outline-none"
                />
                <button type="submit" className="dl-btn-primary rounded-lg px-2.5 py-1 text-[11px] font-medium">
                  OK
                </button>
              </form>
            </div>
          )}

          {openPopover === 'more' && (
            <div className="space-y-0.5">
              {/* Folded interactive tools on narrow panes */}
              {!showFullTools && engineAvailable && !readingMode && (
                <>
                  {!showCoreTools && (
                    <>
                      <button type="button" onClick={() => { setOpenPopover(null); toggleTool(PdfInteractiveTool.Highlight); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised">{t('pdfToolMarkup')}</button>
                      <button type="button" onClick={() => { setOpenPopover(null); toggleTool(PdfInteractiveTool.Note); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised">{t('pdfToolNote')}</button>
                      <button type="button" onClick={() => { setOpenPopover(null); toggleTool(PdfInteractiveTool.Draw); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised">{t('pdfToolDraw')}</button>
                      <button type="button" onClick={() => { setOpenPopover(null); toggleTool(PdfInteractiveTool.EditText); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised">{t('pdfToolEditText')}</button>
                      <button type="button" onClick={() => { setOpenPopover(null); toggleTool(PdfInteractiveTool.AddText); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised">{t('pdfToolAddText')}</button>
                    </>
                  )}
                  <button type="button" onClick={() => { setOpenPopover(null); onOpenSignatureModal(); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised">{t('pdfToolSign')}</button>
                  <button type="button" onClick={() => { setOpenPopover(null); toggleTool(PdfInteractiveTool.Stamp); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised">{t('pdfToolStamp')}</button>
                  <div className="my-1 border-t border-border/70" />
                </>
              )}

              {engineAvailable && !readingMode && (
                <button
                  type="button"
                  onClick={() => { setOpenPopover(null); toggleTool(PdfInteractiveTool.Redact); }}
                  className={`block w-full rounded-lg px-2.5 py-1.5 text-left ${
                    activeTool === PdfInteractiveTool.Redact ? 'dl-accent-soft-bg font-medium' : 'hover:bg-surface-raised'
                  }`}
                >
                  {t('pdfToolRedact')}
                </button>
              )}

              {canAskAi && (
                <>
                  <button
                    type="button"
                    onClick={() => { setOpenPopover(null); onAutoAnnotate(); }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised"
                  >
                    <span className="dl-accent-text"><IconSparkle /></span>
                    <span>{t('pdfAutoAnnotateAction')}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={!engineAvailable || Boolean(busyAction)}
                onClick={() => { setOpenPopover(null); onOcrCurrentPage(); }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised disabled:opacity-40"
              >
                <span>{t('pdfOcrCurrentPage')}</span>
                {scannedPageCount > 0 && (
                  <span className="rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-amber-600 dark:text-amber-300">
                    {scannedPageCount}
                  </span>
                )}
              </button>

              <div className="my-1 border-t border-border/70" />
              <div className="px-2.5 py-0.5 text-[10px] font-medium text-muted">{t('pdfExportSection')}</div>
              <button type="button" disabled={!engineAvailable || Boolean(busyAction)} onClick={() => { setOpenPopover(null); onExportFormat(PdfExportFormat.Markdown); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised disabled:opacity-40">{t('pdfExportMarkdown')}</button>
              <button type="button" disabled={!engineAvailable || Boolean(busyAction)} onClick={() => { setOpenPopover(null); onExportFormat(PdfExportFormat.Docx); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised disabled:opacity-40">{t('pdfExportWord')}</button>
              <button type="button" disabled={!engineAvailable || Boolean(busyAction)} onClick={() => { setOpenPopover(null); onExportFormat(PdfExportFormat.Xlsx); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised disabled:opacity-40">{t('pdfExportExcel')}</button>

              <div className="my-1 border-t border-border/70" />
              <div className="px-2.5 py-0.5 text-[10px] font-medium text-muted">{t('pdfLocalEditSection')}</div>
              <button type="button" disabled={!engineAvailable || Boolean(busyAction)} onClick={() => { setOpenPopover(null); onQuickEdit(PdfEditAction.Rotate); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised disabled:opacity-40">{t('pdfEditRotatePage')}</button>
              <button type="button" disabled={!engineAvailable || pageCount <= 1 || Boolean(busyAction)} onClick={() => { setOpenPopover(null); onQuickEdit(PdfEditAction.DeletePages); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised disabled:opacity-40">{t('pdfEditDeletePage')}</button>
              <button type="button" disabled={!engineAvailable || Boolean(busyAction)} onClick={() => { setOpenPopover(null); onQuickEdit(PdfEditAction.Compress); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-raised disabled:opacity-40">{t('pdfEditCompress')}</button>

              <div className="my-1 border-t border-border/70" />
              <button type="button" onClick={() => { setOpenPopover(null); onSwitchNativePreview(); }} className="block w-full rounded-lg px-2.5 py-1.5 text-left text-muted hover:bg-surface-raised hover:text-foreground">{t('pdfSwitchNativePreview')}</button>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
};

/* ── Darkline Mode Row under Toolbar when an editing tool is active ─────── */

interface PdfActiveToolStripProps {
  activeTool: PdfInteractiveTool;
  undoCount: number;
  onUndo: () => void;
  onDone: () => void;
}

export const PdfActiveToolStrip: React.FC<PdfActiveToolStripProps> = ({
  activeTool,
  undoCount,
  onUndo,
  onDone,
}) => {
  if (activeTool === PdfInteractiveTool.Select) return null;
  const hintMap: Partial<Record<PdfInteractiveTool, string>> = {
    [PdfInteractiveTool.Highlight]: t('pdfModeHintHighlight'),
    [PdfInteractiveTool.Note]: t('pdfModeHintNote'),
    [PdfInteractiveTool.Draw]: t('pdfModeHintDraw'),
    [PdfInteractiveTool.EditText]: t('pdfModeHintEditText'),
    [PdfInteractiveTool.AddText]: t('pdfModeHintAddText'),
    [PdfInteractiveTool.Sign]: t('pdfModeHintSign'),
    [PdfInteractiveTool.Stamp]: t('pdfModeHintStamp'),
    [PdfInteractiveTool.Redact]: t('pdfModeHintRedact'),
  };

  return (
    <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-surface-raised/80 px-3 text-xs text-foreground">
      <span className="truncate text-[11px] text-secondary">{hintMap[activeTool]}</span>
      <div className="flex shrink-0 items-center gap-1.5">
        {undoCount > 0 && (
          <button
            type="button"
            onClick={onUndo}
            className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-surface px-2.5 text-[11px] text-foreground hover:bg-surface-raised"
          >
            <IconUndo />
            <span>{t('pdfToolUndo')}</span>
          </button>
        )}
        <button
          type="button"
          onClick={onDone}
          className="dl-btn-primary h-6 rounded-full px-3 text-[11px] font-medium"
        >
          {t('pdfToolDone')}
        </button>
      </div>
    </div>
  );
};

/* ── Darkline Bottom Concentric Capsule Bar (DESIGN.md) ─────────────────── */

interface PdfFloatingBarProps {
  currentPage: number;
  pageCount: number;
  zoomFactor: number;
  readingTheme: PdfReadingTheme;
  splitView: boolean;
  onJumpToPage: (page: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onCycleTheme: () => void;
  onToggleSplitView: () => void;
}

export const PdfFloatingBar: React.FC<PdfFloatingBarProps> = ({
  currentPage,
  pageCount,
  zoomFactor,
  readingTheme,
  splitView,
  onJumpToPage,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onCycleTheme,
  onToggleSplitView,
}) => {
  const [pageInput, setPageInput] = useState(String(currentPage));

  useEffect(() => {
    setPageInput(String(currentPage));
  }, [currentPage]);

  const themeLabel = readingTheme === PdfReadingTheme.Dark
    ? t('pdfThemeDark')
    : readingTheme === PdfReadingTheme.Sepia
      ? t('pdfThemeSepia')
      : t('pdfThemeLight');

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3.5 z-20 flex justify-center px-3">
      <div className="dl-capsule-bar pointer-events-auto flex max-w-full items-center gap-0.5 text-xs text-foreground select-none">
        <button
          type="button"
          disabled={currentPage <= 1}
          onClick={() => onJumpToPage(currentPage - 1)}
          aria-label={t('pdfPrevPage')}
          title={t('pdfPrevPage')}
          className="dl-capsule-btn flex w-7 items-center justify-center text-secondary hover:bg-black/5 hover:text-foreground disabled:opacity-30 dark:hover:bg-white/10"
        >
          <IconChevronLeft />
        </button>

        <form
          onSubmit={e => {
            e.preventDefault();
            const parsed = Number.parseInt(pageInput, 10);
            if (Number.isInteger(parsed) && parsed >= 1 && parsed <= pageCount) {
              onJumpToPage(parsed);
            } else {
              setPageInput(String(currentPage));
            }
          }}
          className="flex items-center gap-1 px-0.5"
        >
          <input
            type="text"
            inputMode="numeric"
            value={pageInput}
            onChange={e => setPageInput(e.target.value)}
            onBlur={() => setPageInput(String(currentPage))}
            aria-label={t('pdfCurrentPage')}
            className="w-8 rounded-full bg-black/5 py-0.5 text-center text-[11px] font-medium tabular-nums text-foreground focus:outline-none focus:ring-1 focus:ring-[var(--dl-accent)] dark:bg-white/10"
          />
          <span className="pr-1 text-[11px] tabular-nums text-muted">/ {pageCount}</span>
        </form>

        <button
          type="button"
          disabled={currentPage >= pageCount}
          onClick={() => onJumpToPage(currentPage + 1)}
          aria-label={t('pdfNextPage')}
          title={t('pdfNextPage')}
          className="dl-capsule-btn flex w-7 items-center justify-center text-secondary hover:bg-black/5 hover:text-foreground disabled:opacity-30 dark:hover:bg-white/10"
        >
          <IconChevronRight />
        </button>

        <span className="mx-1 h-4 w-px bg-border/80" />

        <button
          type="button"
          onClick={onZoomOut}
          aria-label={t('pdfZoomOut')}
          title={`${t('pdfZoomOut')} (⌘−)`}
          className="dl-capsule-btn flex w-7 items-center justify-center text-secondary hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10"
        >
          <IconMinus />
        </button>
        <button
          type="button"
          onClick={onResetZoom}
          title={`${t('pdfZoomReset')} (⌘0)`}
          className="dl-capsule-btn min-w-[44px] px-1.5 text-[11px] font-medium tabular-nums text-foreground hover:bg-black/5 dark:hover:bg-white/10"
        >
          {Math.round(zoomFactor * 100)}%
        </button>
        <button
          type="button"
          onClick={onZoomIn}
          aria-label={t('pdfZoomIn')}
          title={`${t('pdfZoomIn')} (⌘+)`}
          className="dl-capsule-btn flex w-7 items-center justify-center text-secondary hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10"
        >
          <IconPlus />
        </button>

        <span className="mx-1 h-4 w-px bg-border/80" />

        <button
          type="button"
          onClick={onCycleTheme}
          aria-label={t('pdfCycleTheme')}
          title={`${t('pdfCycleTheme')} · ${themeLabel}`}
          className={`dl-capsule-btn flex w-8 items-center justify-center ${
            readingTheme !== PdfReadingTheme.Light
              ? 'dl-accent-soft-bg'
              : 'text-secondary hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10'
          }`}
        >
          <IconTheme theme={readingTheme} />
        </button>

        <button
          type="button"
          onClick={onToggleSplitView}
          aria-label={t('pdfSplitView')}
          title={t('pdfSplitViewHint')}
          className={`dl-capsule-btn flex w-8 items-center justify-center ${
            splitView
              ? 'dl-accent-soft-bg'
              : 'text-secondary hover:bg-black/5 hover:text-foreground dark:hover:bg-white/10'
          }`}
        >
          <IconSplit />
        </button>
      </div>
    </div>
  );
};

/* ── Darkline Floating Top-Right Find Bar (⌘F) ──────────────────────────── */

interface PdfFindBarProps {
  query: string;
  hitCount: number;
  activeHitIndex: number;
  searching: boolean;
  engineAvailable: boolean;
  onQueryChange: (query: string) => void;
  onSubmit: (query: string) => void;
  onStepHit: (delta: -1 | 1) => void;
  onOpenSidebarList: () => void;
  onClose: () => void;
}

export const PdfFindBar: React.FC<PdfFindBarProps> = ({
  query,
  hitCount,
  activeHitIndex,
  searching,
  engineAvailable,
  onQueryChange,
  onSubmit,
  onStepHit,
  onOpenSidebarList,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  return (
    <div
      className="absolute right-3.5 top-3 z-30 flex max-w-[calc(100%-28px)] items-center gap-1 rounded-full border border-border bg-surface/95 px-2.5 py-1 text-xs text-foreground shadow-popover backdrop-blur-md"
      role="search"
    >
      <span className="text-muted"><IconSearch /></span>
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={e => onQueryChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (hitCount > 0 && e.shiftKey) {
              onStepHit(-1);
            } else if (hitCount > 0 && activeHitIndex >= 0) {
              onStepHit(1);
            } else {
              onSubmit(query);
            }
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder={engineAvailable ? t('pdfSearchPlaceholder') : t('pdfPluginDisabledHint')}
        disabled={!engineAvailable}
        className="w-40 min-w-0 bg-transparent px-1 py-0.5 text-xs text-foreground placeholder:text-muted focus:outline-none sm:w-52"
      />
      {searching ? (
        <span className="px-1 text-[11px] tabular-nums text-muted">…</span>
      ) : hitCount > 0 ? (
        <span className="px-1 text-[11px] tabular-nums text-muted">
          {activeHitIndex + 1} / {hitCount}
        </span>
      ) : query.trim() ? (
        <span className="px-1 text-[11px] text-muted">0</span>
      ) : null}

      <button
        type="button"
        disabled={hitCount === 0}
        onClick={() => onStepHit(-1)}
        aria-label={t('pdfFindPrev')}
        title={t('pdfFindPrev')}
        className="flex h-6 w-6 items-center justify-center rounded-full text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-30"
      >
        <IconChevronLeft />
      </button>
      <button
        type="button"
        disabled={hitCount === 0}
        onClick={() => onStepHit(1)}
        aria-label={t('pdfFindNext')}
        title={t('pdfFindNext')}
        className="flex h-6 w-6 items-center justify-center rounded-full text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-30"
      >
        <IconChevronRight />
      </button>
      {hitCount > 0 && (
        <button
          type="button"
          onClick={onOpenSidebarList}
          title={t('pdfFindOpenSidebar')}
          className="rounded-full px-2 py-0.5 text-[11px] text-secondary hover:bg-surface-raised hover:text-foreground"
        >
          {t('pdfSidebarSearch')}
        </button>
      )}
      <button
        type="button"
        onClick={onClose}
        aria-label={t('pdfCloseFind')}
        title={`${t('pdfCloseFind')} (Esc)`}
        className="flex h-6 w-6 items-center justify-center rounded-full text-muted hover:bg-surface-raised hover:text-foreground"
      >
        ×
      </button>
    </div>
  );
};
