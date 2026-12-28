import './pdfReader.css';

import { CoworkSelectedTextSource } from '@shared/cowork/selectedText';
import { formatReadingNotesMarkdown } from '@shared/pdf/citation';
import {
  PDF_HIGHLIGHT_HEX,
  PdfAnnotationAuthor,
  PdfDrawKind,
  PdfEditAction,
  PdfExportFormat,
  PdfHighlightColor,
  PdfInteractiveTool,
  PdfMarkupKind,
  PdfPageLayoutMode,
  PdfQuickPromptAction,
  PdfReadingTheme,
  PdfSidebarTab,
  PdfStampPreset,
} from '@shared/pdf/constants';
import type {
  NormalizedPdfRect,
  PdfAnnotationItem,
  PdfDocumentInfo,
  PdfEditRequest,
  PdfEngineStatus,
  PdfNavigatePayload,
  PdfOutlineEntry,
  PdfSearchHit,
  PdfTextRun,
} from '@shared/pdf/types';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '@/services/i18n';
import { emitPdfQuickPrompt, subscribePdfNavigate } from '@/services/pdf/pdfNavigationBus';
import { buildPdfQuickPrompt } from '@/services/pdf/pdfPaperPrompts';
import { pdfService } from '@/services/pdf/pdfService';
import type { Artifact } from '@/types/artifact';
import { showToast } from '@/utils/localFileActions';

import { type ArtifactSelectedTextContext, artifactSnippet } from '../../artifactSelectedText';
import { normalizeLocalFilePath, useFileContent } from '../documentFileContent';
import { useRegisterOfficePreviewZoomControls } from '../office/common/OfficePreviewActionsContext';
import { useOfficePreviewZoom } from '../office/common/OfficeZoomControls';
import { PdfEditOverlay } from './PdfEditOverlay';
import {
  type PdfActivePointer,
  type PdfJsDocumentProxy,
  PdfPageViewport,
  type PdfSelectionPayload,
} from './PdfPageViewport';
import { PdfReadingModeView } from './PdfReadingModeView';
import { PdfSidebar } from './PdfSidebar';
import { PdfSignatureModal } from './PdfSignatureModal';
import { PdfActiveToolStrip, PdfFindBar, PdfFloatingBar, PdfToolbar } from './PdfToolbar';

const t = (key: string) => i18nService.t(key);
const PDF_PAGE_GAP = 18;
const SAVED_SIGNATURES_STORAGE_KEY = 'lobsterai.pdf.savedSignatures.v1';
const QUICK_HIGHLIGHT_COLORS: readonly PdfHighlightColor[] = [
  PdfHighlightColor.Yellow,
  PdfHighlightColor.Green,
  PdfHighlightColor.Blue,
  PdfHighlightColor.Red,
  PdfHighlightColor.Purple,
];

function loadSavedSignatures(): string[] {
  try {
    const raw = localStorage.getItem(SAVED_SIGNATURES_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((s): s is string => typeof s === 'string' && s.startsWith('data:image/')).slice(0, 3)
      : [];
  } catch {
    return [];
  }
}

function getPdfJsAssetUrl(assetPath: string): string {
  if (import.meta.env.DEV) {
    return new URL(`/pdfjs/${assetPath}`, window.location.origin).href;
  }
  return new URL(`../pdfjs/${assetPath}`, import.meta.url).href;
}

function pathsMatch(a?: string, b?: string): boolean {
  if (!a || !b) return true;
  const norm = (p: string) => normalizeLocalFilePath(p).replace(/\\/g, '/').toLowerCase();
  return norm(a) === norm(b);
}

async function extractPdfJsOutline(pdfDoc: PdfJsDocumentProxy): Promise<PdfOutlineEntry[]> {
  if (!pdfDoc.getOutline) return [];
  try {
    const raw = await pdfDoc.getOutline();
    if (!raw?.length) return [];

    const resolvePage = async (dest: unknown): Promise<number | null> => {
      try {
        let destArray: unknown[] | null = null;
        if (typeof dest === 'string' && pdfDoc.getDestination) {
          destArray = await pdfDoc.getDestination(dest);
        } else if (Array.isArray(dest)) {
          destArray = dest;
        }
        if (destArray && destArray[0] && pdfDoc.getPageIndex) {
          const idx = await pdfDoc.getPageIndex(destArray[0]);
          return idx + 1;
        }
      } catch {
        // Ignore unresolvable bookmark destination
      }
      return null;
    };

    const mapNodes = async (items: unknown[], level: number): Promise<PdfOutlineEntry[]> => {
      const result: PdfOutlineEntry[] = [];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as { title?: unknown; dest?: unknown; items?: unknown[] };
        const title = typeof rec.title === 'string' ? rec.title.trim() : '';
        if (!title) continue;
        const page = rec.dest ? await resolvePage(rec.dest) : null;
        const children = Array.isArray(rec.items) ? await mapNodes(rec.items, level + 1) : [];
        result.push({ title, page, level, children });
      }
      return result;
    };

    return mapNodes(raw, 0);
  } catch {
    return [];
  }
}

interface PdfReaderProps {
  artifact: Artifact;
  selectedTextContext?: ArtifactSelectedTextContext;
  onSwitchNativePreview: () => void;
}

export const PdfReader: React.FC<PdfReaderProps> = ({
  artifact,
  selectedTextContext,
  onSwitchNativePreview,
}) => {
  const filePath = useMemo(
    () => (artifact.filePath ? normalizeLocalFilePath(artifact.filePath) : ''),
    [artifact.filePath],
  );
  const fileName = artifact.fileName || artifact.title || 'document.pdf';

  const [localReloadVersion, setLocalReloadVersion] = useState(0);
  const effectiveArtifact = useMemo(
    () => ({ ...artifact, contentVersion: (artifact.contentVersion ?? 0) + localReloadVersion }),
    [artifact, localReloadVersion],
  );
  const { data, loading, error: loadError } = useFileContent(effectiveArtifact);
  const [pdfDoc, setPdfDoc] = useState<PdfJsDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [estimatedAspectRatio, setEstimatedAspectRatio] = useState(1.294);
  const [error, setError] = useState<string | null>(null);

  const [currentPage, setCurrentPage] = useState(1);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<PdfSidebarTab>(PdfSidebarTab.Thumbnails);
  const [findOpen, setFindOpen] = useState(false);
  const [splitView, setSplitView] = useState(false);
  const [readingTheme, setReadingTheme] = useState<PdfReadingTheme>(PdfReadingTheme.Light);
  const [pageLayout, setPageLayout] = useState<PdfPageLayoutMode>(PdfPageLayoutMode.Single);

  // Darkline Reading Mode state
  const [readingMode, setReadingMode] = useState(false);
  const [readingMarkdown, setReadingMarkdown] = useState<string | null>(null);
  const [readingLoading, setReadingLoading] = useState(false);
  const [readingFontSize, setReadingFontSize] = useState(16);
  const [readingSerif, setReadingSerif] = useState(true);

  // Darkline Interactive Editing Toolset state
  const [activeTool, setActiveTool] = useState<PdfInteractiveTool>(PdfInteractiveTool.Select);
  const [markupKind, setMarkupKind] = useState<PdfMarkupKind>(PdfMarkupKind.Highlight);
  const [markupColor, setMarkupColor] = useState<PdfHighlightColor>(PdfHighlightColor.Yellow);
  const [drawKind, setDrawKind] = useState<PdfDrawKind>(PdfDrawKind.Ink);
  const [strokeColorHex, setStrokeColorHex] = useState('#0a7659');
  const [strokeWidth, setStrokeWidth] = useState(2.5);
  const [savedSignatures, setSavedSignatures] = useState<string[]>(loadSavedSignatures);
  const [activeSignature, setActiveSignature] = useState<string | null>(() => loadSavedSignatures()[0] ?? null);
  const [signModalOpen, setSignModalOpen] = useState(false);
  const [stampKind, setStampKind] = useState<PdfStampPreset>(PdfStampPreset.Approved);
  const [stampWord, setStampWord] = useState(() => t('pdfStampApproved'));
  const [stampColorHex, setStampColorHex] = useState('#15803d');
  const [textRunsByPage, setTextRunsByPage] = useState<Record<number, PdfTextRun[]>>({});
  const [undoCount, setUndoCount] = useState(0);

  const [engineStatus, setEngineStatus] = useState<PdfEngineStatus | null>(null);
  const [installingEngine, setInstallingEngine] = useState(false);
  const [docInfo, setDocInfo] = useState<PdfDocumentInfo | null>(null);
  const [outline, setOutline] = useState<PdfOutlineEntry[]>([]);
  const [outlineSource, setOutlineSource] = useState<'embedded' | 'generated' | null>(null);
  const [annotations, setAnnotations] = useState<PdfAnnotationItem[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<PdfSearchHit[]>([]);
  const [activeSearchHitIndex, setActiveSearchHitIndex] = useState(-1);
  const [searching, setSearching] = useState(false);

  const [activePointer, setActivePointer] = useState<PdfActivePointer | null>(null);
  const [selectionPopup, setSelectionPopup] = useState<{
    selection: PdfSelectionPayload;
    left: number;
    top: number;
  } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [ocrResult, setOcrResult] = useState<{ page: number; engine: string; text: string } | null>(null);

  const frameRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const [renderWidth, setRenderWidth] = useState(0);

  const { zoomFactor, zoomIn, zoomOut, resetZoom, handleWheelZoom } = useOfficePreviewZoom();
  // PdfToolbar renders its own inline zoom controls; suppress duplicate panel-header controls.
  useRegisterOfficePreviewZoomControls(null);

  const registerPageElement = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) {
      pageElementsRef.current.set(pageNum, el);
    } else {
      pageElementsRef.current.delete(pageNum);
    }
  }, []);

  // Measure scroll viewport width cleanly.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return undefined;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const measure = () => {
      const nextWidth = Math.max(240, container.clientWidth - 40);
      setRenderWidth(prev => (Math.abs(nextWidth - prev) > 6 ? nextWidth : prev));
    };

    measure();
    const ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(measure, 120);
    });
    ro.observe(container);
    return () => {
      ro.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [sidebarOpen, pdfDoc]);

  // Load PDF document bytes into pdfjs-dist.
  useEffect(() => {
    if (loadError) {
      setError(loadError);
      return undefined;
    }
    if (!data) return undefined;

    let cancelled = false;
    let loadedDoc: PdfJsDocumentProxy | null = null;

    const load = async () => {
      try {
        setError(null);
        const pdfjsLib = await import('pdfjs-dist');
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).href;

        const doc = (await pdfjsLib.getDocument({
          data: new Uint8Array(data),
          cMapUrl: getPdfJsAssetUrl('cmaps/'),
          cMapPacked: true,
          standardFontDataUrl: getPdfJsAssetUrl('standard_fonts/'),
          disableFontFace: false,
          useSystemFonts: true,
        }).promise) as unknown as PdfJsDocumentProxy;

        if (cancelled) {
          void doc.destroy?.();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setPageCount(doc.numPages);
        setCurrentPage(prev => Math.min(Math.max(1, prev), doc.numPages));

        // Measure first page aspect ratio for accurate virtual placeholder heights.
        try {
          const firstPage = await doc.getPage(1);
          if (!cancelled) {
            const vp = firstPage.getViewport({ scale: 1 });
            if (vp.width > 0 && vp.height > 0) {
              setEstimatedAspectRatio(vp.height / vp.width);
            }
          }
        } catch {
          // Keep default A4/Letter ratio
        }

        // Load fallback PDF.js bookmarks immediately if Darkline outline hasn't populated yet.
        const fallbackOutline = await extractPdfJsOutline(doc);
        if (!cancelled && fallbackOutline.length > 0) {
          setOutline(prev => (prev.length === 0 ? fallbackOutline : prev));
          setOutlineSource(prev => prev ?? 'embedded');
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
      void loadedDoc?.destroy?.();
    };
  }, [data, loadError]);

  // Load Darkline engine status, document inspection, auto-outline, and local annotations.
  const refreshDarklineMetadata = useCallback(async () => {
    if (!pdfService.isAvailable()) return;
    const status = await pdfService.getEngineStatus();
    setEngineStatus(status);
    if (!filePath) return;

    const annDoc = await pdfService.listAnnotations(filePath);
    if (annDoc) setAnnotations(annDoc.annotations);

    if (!status?.available) return;
    const [info, outlineRes] = await Promise.all([
      pdfService.inspect(filePath),
      pdfService.outline(filePath, true),
    ]);
    if (info) setDocInfo(info);
    if (outlineRes && outlineRes.entries.length > 0) {
      setOutline(outlineRes.entries);
      setOutlineSource(outlineRes.source);
    }
  }, [filePath]);

  useEffect(() => {
    void refreshDarklineMetadata();
  }, [refreshDarklineMetadata, artifact.contentVersion]);

  const jumpToPage = useCallback((page: number, rects?: NormalizedPdfRect[], label?: string, quote?: string) => {
    const clamped = Math.max(1, Math.min(pageCount || page, page));
    setCurrentPage(clamped);
    const targetEl = pageElementsRef.current.get(clamped);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (rects?.length || label) {
      setActivePointer({
        page: clamped,
        rects: rects ?? [],
        label,
        quote,
        nonce: Date.now(),
      });
    }
  }, [pageCount]);

  // Listen to both main-process `pdf_show` events and Markdown `#pdf-ref?...` citation clicks.
  useEffect(() => {
    const handleNavigate = (payload: PdfNavigatePayload) => {
      if (payload.filePath && filePath && !pathsMatch(payload.filePath, filePath)) return;
      jumpToPage(payload.page, payload.rects, payload.label, payload.quote);
      // Reload annotations in case AI saved a new study highlight alongside `pdf_show`.
      if (filePath) {
        void pdfService.listAnnotations(filePath).then(doc => {
          if (doc) setAnnotations(doc.annotations);
        });
      }
    };

    const unsubIpc = pdfService.onNavigate(handleNavigate);
    const unsubBus = subscribePdfNavigate(handleNavigate);
    const unsubDocUpdated = pdfService.onDocumentUpdated(payload => {
      if (filePath && pathsMatch(payload.filePath, filePath)) {
        void refreshDarklineMetadata();
      }
    });
    return () => {
      unsubIpc();
      unsubBus();
      unsubDocUpdated();
    };
  }, [filePath, jumpToPage, refreshDarklineMetadata]);

  // Load native editable text runs on demand when Edit Text (`T_I`) mode is active.
  useEffect(() => {
    if (activeTool !== PdfInteractiveTool.EditText || !filePath || !engineStatus?.available) return;
    if (textRunsByPage[currentPage]) return;
    let cancelled = false;
    void pdfService.getTextRuns(filePath, currentPage).then(({ result }) => {
      if (cancelled) return;
      const runs = result?.runs ?? [];
      setTextRunsByPage(prev => ({ ...prev, [currentPage]: runs }));
      if (runs.length === 0) {
        showToast(t('pdfNoEditableRuns'));
      }
    });
    return () => { cancelled = true; };
  }, [activeTool, currentPage, engineStatus?.available, filePath, textRunsByPage]);

  // Load reflowed Markdown on demand when Reading Mode is toggled on.
  useEffect(() => {
    if (!readingMode || !filePath || readingMarkdown !== null) return;
    let cancelled = false;
    setReadingLoading(true);
    void pdfService.exportDocument({ filePath, format: PdfExportFormat.Markdown }).then(({ result, error: err }) => {
      if (cancelled) return;
      setReadingLoading(false);
      if (err || !result?.content) {
        showToast(err || t('pdfActionFailed'));
        setReadingMode(false);
        return;
      }
      setReadingMarkdown(result.content);
    });
    return () => { cancelled = true; };
  }, [filePath, readingMarkdown, readingMode]);

  const handleCommitInteractiveEdit = useCallback(async (request: PdfEditRequest) => {
    setBusyAction(t('pdfEditing'));
    try {
      const { result, error: editErr } = await pdfService.edit(request);
      if (editErr || !result) {
        showToast(editErr || t('pdfActionFailed'));
        return;
      }
      if (typeof result.undoAvailable === 'number') {
        setUndoCount(result.undoAvailable);
      }
      if (request.inPlace) {
        setTextRunsByPage({});
        setReadingMarkdown(null);
        setLocalReloadVersion(v => v + 1);
      }
    } finally {
      setBusyAction(null);
    }
  }, []);

  const handleUndoEdit = useCallback(async () => {
    if (!filePath || undoCount <= 0) return;
    setBusyAction(t('pdfEditing'));
    try {
      const { result, error: undoErr } = await pdfService.undoEdit(filePath);
      if (undoErr || !result) {
        showToast(undoErr || t('pdfActionFailed'));
        return;
      }
      setUndoCount(result.remainingUndos);
      setTextRunsByPage({});
      setReadingMarkdown(null);
      setLocalReloadVersion(v => v + 1);
      showToast(t('pdfUndoSuccess'));
    } finally {
      setBusyAction(null);
    }
  }, [filePath, undoCount]);

  // Keyboard shortcuts following Darkline DESIGN.md: ⌘F find bar, ⌘Z undo, ⌘±/0 zoom, ←/→ page, Esc dismiss.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inEditable = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable),
      );
      const frame = frameRef.current;
      const insideFrame = Boolean(
        frame && (frame.contains(document.activeElement) || document.activeElement === document.body),
      );

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        if (insideFrame) {
          event.preventDefault();
          setFindOpen(true);
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !event.shiftKey && !inEditable && insideFrame && undoCount > 0) {
        event.preventDefault();
        void handleUndoEdit();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && insideFrame && !inEditable) {
        if (event.key === '=' || event.key === '+') {
          event.preventDefault();
          zoomIn();
          return;
        }
        if (event.key === '-') {
          event.preventDefault();
          zoomOut();
          return;
        }
        if (event.key === '0') {
          event.preventDefault();
          resetZoom();
          return;
        }
      }
      if (event.key === 'Escape') {
        setSelectionPopup(null);
        setFindOpen(false);
        setActiveTool(PdfInteractiveTool.Select);
        return;
      }
      if (!inEditable && insideFrame && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault();
          jumpToPage(currentPage - 1);
        } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault();
          jumpToPage(currentPage + 1);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentPage, handleUndoEdit, jumpToPage, resetZoom, undoCount, zoomIn, zoomOut]);

  // Dismiss selection popup when clicking outside it.
  useEffect(() => {
    if (!selectionPopup) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-pdf-selection-popup]')) return;
      setSelectionPopup(null);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [selectionPopup]);

  const handlePageSelection = useCallback((selection: PdfSelectionPayload) => {
    // In Darkline Markup tool mode, dragging text writes real highlight/underline/strike/squiggly immediately!
    if (activeTool === PdfInteractiveTool.Highlight && filePath && selection.rects.length > 0) {
      window.getSelection()?.removeAllRanges();
      const actionMap: Record<PdfMarkupKind, PdfEditAction> = {
        [PdfMarkupKind.Highlight]: PdfEditAction.Highlight,
        [PdfMarkupKind.Underline]: PdfEditAction.Underline,
        [PdfMarkupKind.Strike]: PdfEditAction.Strike,
        [PdfMarkupKind.Squiggly]: PdfEditAction.Squiggly,
      };
      void handleCommitInteractiveEdit({
        filePath,
        action: actionMap[markupKind],
        inPlace: true,
        page: selection.page,
        rects: selection.rects,
        color: markupColor,
        noteText: selection.text.slice(0, 200),
      });
      return;
    }

    const ESTIMATED_HALF_WIDTH = 190;
    const rawLeft = selection.anchorClientRect.left + selection.anchorClientRect.width / 2;
    const rawTop = selection.anchorClientRect.top - 48;
    const left = Math.max(ESTIMATED_HALF_WIDTH + 8, Math.min(window.innerWidth - ESTIMATED_HALF_WIDTH - 8, rawLeft));
    const top = Math.max(12, Math.min(window.innerHeight - 60, rawTop));
    setSelectionPopup({ selection, left, top });
  }, [activeTool, filePath, handleCommitInteractiveEdit, markupColor, markupKind]);

  const buildPdfSnippet = useCallback((selection: PdfSelectionPayload) => (
    artifactSnippet(
      artifact,
      CoworkSelectedTextSource.ArtifactPdf,
      selection.text,
      `P.${selection.page}`,
    )
  ), [artifact]);

  const handleAddSelectionToChat = useCallback(() => {
    if (!selectionPopup || !selectedTextContext?.enabled) return;
    selectedTextContext.onAddSelectedText(buildPdfSnippet(selectionPopup.selection));
    window.getSelection()?.removeAllRanges();
    setSelectionPopup(null);
    showToast(t('pdfAddedToChat'));
  }, [buildPdfSnippet, selectedTextContext, selectionPopup]);

  const handleSelectionQuickPrompt = useCallback((action: PdfQuickPromptAction) => {
    if (!selectionPopup) return;
    const snippet = buildPdfSnippet(selectionPopup.selection);
    const language = i18nService.getLanguage() === 'en' ? 'en' : 'zh';
    const prompt = buildPdfQuickPrompt({
      action,
      fileName,
      filePath,
      page: selectionPopup.selection.page,
      language,
    });
    const dispatched = emitPdfQuickPrompt({ prompt, snippet, autoSubmit: false });
    if (!dispatched && selectedTextContext?.enabled) {
      selectedTextContext.onAddSelectedText(snippet);
    }
    window.getSelection()?.removeAllRanges();
    setSelectionPopup(null);
  }, [buildPdfSnippet, fileName, filePath, selectedTextContext, selectionPopup]);

  const handleHighlightSelection = useCallback(async (color: PdfHighlightColor) => {
    if (!selectionPopup) return;
    const now = Date.now();
    const item: PdfAnnotationItem = {
      id: `pdf-ann-${now}-${Math.random().toString(36).slice(2, 8)}`,
      page: selectionPopup.selection.page,
      color,
      quote: selectionPopup.selection.text,
      rects: selectionPopup.selection.rects,
      author: PdfAnnotationAuthor.User,
      createdAt: now,
      updatedAt: now,
    };
    const next = [...annotations, item];
    setAnnotations(next);
    window.getSelection()?.removeAllRanges();
    setSelectionPopup(null);
    if (filePath) {
      await pdfService.saveAnnotations(filePath, next);
    }
  }, [annotations, filePath, selectionPopup]);

  const handleUpdateAnnotationNote = useCallback(async (id: string, note: string) => {
    const next = annotations.map(item => (
      item.id === id
        ? { ...item, note: note.trim() || undefined, updatedAt: Date.now() }
        : item
    ));
    setAnnotations(next);
    if (filePath) {
      await pdfService.saveAnnotations(filePath, next);
    }
  }, [annotations, filePath]);

  const handleDeleteAnnotation = useCallback(async (id: string) => {
    const next = annotations.filter(item => item.id !== id);
    setAnnotations(next);
    if (filePath) {
      await pdfService.saveAnnotations(filePath, next);
    }
  }, [annotations, filePath]);

  const handleRunSearch = useCallback(async (query: string) => {
    if (!filePath || !query.trim()) {
      setSearchHits([]);
      setActiveSearchHitIndex(-1);
      return;
    }
    setSearching(true);
    try {
      const { result, error: searchErr } = await pdfService.search({
        filePath,
        query: query.trim(),
        maxHits: 100,
      });
      if (searchErr || !result) {
        showToast(searchErr || t('pdfActionFailed'));
        return;
      }
      setSearchHits(result.hits);
      if (result.hits.length > 0) {
        setActiveSearchHitIndex(0);
        const first = result.hits[0];
        jumpToPage(first.page, first.rects, `P.${first.page}`);
      } else {
        setActiveSearchHitIndex(-1);
      }
    } finally {
      setSearching(false);
    }
  }, [filePath, jumpToPage]);

  const handleSelectSearchHit = useCallback((index: number) => {
    const hit = searchHits[index];
    if (!hit) return;
    setActiveSearchHitIndex(index);
    jumpToPage(hit.page, hit.rects, `P.${hit.page}`);
  }, [jumpToPage, searchHits]);

  const handleStepSearchHit = useCallback((delta: -1 | 1) => {
    if (searchHits.length === 0) return;
    const nextIdx = activeSearchHitIndex < 0
      ? 0
      : (activeSearchHitIndex + delta + searchHits.length) % searchHits.length;
    handleSelectSearchHit(nextIdx);
  }, [activeSearchHitIndex, handleSelectSearchHit, searchHits.length]);

  const handleDocumentQuickPrompt = useCallback((action: PdfQuickPromptAction) => {
    const language = i18nService.getLanguage() === 'en' ? 'en' : 'zh';
    const prompt = buildPdfQuickPrompt({ action, fileName, filePath, language });
    const dispatched = emitPdfQuickPrompt({ prompt, autoSubmit: false });
    if (!dispatched) {
      void navigator.clipboard?.writeText(prompt);
      showToast(t('pdfPromptCopiedFallback'));
    }
  }, [fileName, filePath]);

  const handleOcrCurrentPage = useCallback(async () => {
    if (!filePath) return;
    setBusyAction(t('pdfOcrRunning'));
    try {
      const lang = i18nService.getLanguage() === 'en' ? 'en' : 'zh-Hans,en';
      const { result, error: ocrErr } = await pdfService.ocr({
        filePath,
        pages: String(currentPage),
        lang,
        force: true,
      });
      if (ocrErr || !result?.pages.length) {
        showToast(ocrErr || t('pdfOcrEmpty'));
        return;
      }
      const first = result.pages[0];
      setOcrResult({ page: first.page, engine: first.engine, text: first.text });
    } finally {
      setBusyAction(null);
    }
  }, [currentPage, filePath]);

  const handleExportFormat = useCallback(async (format: PdfExportFormat) => {
    if (!filePath) return;
    setBusyAction(t('pdfExporting'));
    try {
      const extMap: Record<PdfExportFormat, string> = {
        [PdfExportFormat.Markdown]: '.md',
        [PdfExportFormat.Text]: '.txt',
        [PdfExportFormat.Docx]: '.docx',
        [PdfExportFormat.Xlsx]: '.xlsx',
        [PdfExportFormat.Json]: '.json',
      };
      const stem = filePath.replace(/\.pdf$/i, '');
      const outputPath = `${stem}.exported${extMap[format]}`;
      const { result, error: exportErr } = await pdfService.exportDocument({
        filePath,
        format,
        outputPath,
      });
      if (exportErr || !result) {
        showToast(exportErr || t('pdfActionFailed'));
        return;
      }
      showToast(`${t('pdfExportSuccess')}: ${result.outputPath || outputPath}`);
    } finally {
      setBusyAction(null);
    }
  }, [filePath]);

  const handleQuickEdit = useCallback(async (action: PdfEditAction) => {
    if (!filePath) return;
    setBusyAction(t('pdfEditing'));
    try {
      const { result, error: editErr } = await pdfService.edit({
        filePath,
        action,
        inPlace: false,
        ...(action === PdfEditAction.Rotate ? { pages: String(currentPage), degrees: 90 } : {}),
        ...(action === PdfEditAction.DeletePages ? { pages: String(currentPage) } : {}),
        ...(action === PdfEditAction.Compress ? { targetSize: '2M' } : {}),
      });
      if (editErr || !result) {
        showToast(editErr || t('pdfActionFailed'));
        return;
      }
      showToast(`${t('pdfEditSuccess')}: ${result.outputPath}`);
    } finally {
      setBusyAction(null);
    }
  }, [currentPage, filePath]);

  const handleExportNotesMarkdown = useCallback(async () => {
    if (!filePath || annotations.length === 0) return;
    const markdown = formatReadingNotesMarkdown({
      title: docInfo?.title || fileName,
      fileName,
      annotations,
    });
    const { outputPath, error: exportErr } = await pdfService.exportNotesMarkdown(filePath, markdown);
    if (exportErr || !outputPath) {
      showToast(exportErr || t('pdfActionFailed'));
      return;
    }
    showToast(`${t('pdfNotesExported')}: ${outputPath}`);
  }, [annotations, docInfo?.title, fileName, filePath]);

  const handleEmbedHighlightsToPdf = useCallback(async () => {
    if (!filePath) return;
    const highlightable = annotations.filter(item => item.rects.length > 0);
    if (highlightable.length === 0) {
      showToast(t('pdfEmbedNoHighlights'));
      return;
    }
    setBusyAction(t('pdfEditing'));
    try {
      let targetPath = filePath.replace(/\.pdf$/i, '.annotated.pdf');
      for (let i = 0; i < highlightable.length; i += 1) {
        const ann = highlightable[i];
        const res = await pdfService.edit({
          filePath: i === 0 ? filePath : targetPath,
          action: PdfEditAction.Highlight,
          inPlace: i > 0,
          ...(i === 0 ? { outputPath: targetPath } : {}),
          page: ann.page,
          rects: ann.rects,
          color: ann.color,
          noteText: ann.note || ann.quote.slice(0, 200),
          author: ann.author === PdfAnnotationAuthor.Agent ? 'LobsterAI' : 'User',
        });
        if (res.error) {
          showToast(res.error);
          return;
        }
        if (res.result?.outputPath) targetPath = res.result.outputPath;
      }
      showToast(`${t('pdfEmbedSuccess')}: ${targetPath}`);
    } finally {
      setBusyAction(null);
    }
  }, [annotations, filePath]);

  const handleInstallEngine = useCallback(async () => {
    setInstallingEngine(true);
    try {
      const { status, error: installErr } = await pdfService.installEngine();
      if (installErr || !status?.available) {
        showToast(installErr || t('pdfInstallEngineFailed'));
        return;
      }
      setEngineStatus(status);
      showToast(t('pdfInstallEngineSuccess'));
      void refreshDarklineMetadata();
    } finally {
      setInstallingEngine(false);
    }
  }, [refreshDarklineMetadata]);

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotationItem[]>();
    for (const ann of annotations) {
      const list = map.get(ann.page) ?? [];
      list.push(ann);
      map.set(ann.page, list);
    }
    return map;
  }, [annotations]);

  const searchHitsByPage = useMemo(() => {
    const map = new Map<number, { hit: PdfSearchHit; index: number }[]>();
    searchHits.forEach((hit, index) => {
      const list = map.get(hit.page) ?? [];
      list.push({ hit, index });
      map.set(hit.page, list);
    });
    return map;
  }, [searchHits]);

  const pages = useMemo(() => Array.from({ length: pageCount }, (_, i) => i + 1), [pageCount]);
  const isDoublePage = pageLayout === PdfPageLayoutMode.Double && (renderWidth || 600) >= 620;
  const zoomedWidth = isDoublePage
    ? Math.max(220, Math.floor((((renderWidth || 600) - PDF_PAGE_GAP) / 2) * zoomFactor))
    : Math.max(200, Math.floor((renderWidth || 600) * zoomFactor));
  const rootThemeClass = readingTheme === PdfReadingTheme.Dark
    ? 'lobster-pdf-theme-dark'
    : readingTheme === PdfReadingTheme.Sepia
      ? 'lobster-pdf-theme-sepia'
      : '';

  if (error) {
    return (
      <div className="lobster-pdf-root flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-red-500">
        <div>{t('artifactDocumentError')}: {error}</div>
        <button
          type="button"
          onClick={onSwitchNativePreview}
          className="rounded-full border border-border bg-surface px-3.5 py-1.5 text-xs text-foreground hover:bg-surface-raised"
        >
          {t('pdfSwitchNativePreview')}
        </button>
      </div>
    );
  }

  // Keep existing rendered pdfDoc on screen during background in-place edit reloads (DESIGN.md: zero flash).
  if (!pdfDoc && loading) {
    return (
      <div className="lobster-pdf-root lobster-pdf-canvas flex h-full items-center justify-center text-sm text-muted">
        {t('artifactDocumentLoading')}
      </div>
    );
  }
  if (!pdfDoc) {
    return null;
  }

  return (
    <div ref={frameRef} className={`lobster-pdf-root relative flex h-full flex-col overflow-hidden ${rootThemeClass}`}>
      <PdfToolbar
        currentPage={currentPage}
        pageCount={pageCount}
        zoomFactor={zoomFactor}
        sidebarOpen={sidebarOpen}
        notesOpen={sidebarOpen && sidebarTab === PdfSidebarTab.Notes}
        notesCount={annotations.length}
        findOpen={findOpen}
        readingMode={readingMode}
        pageLayout={pageLayout}
        activeTool={activeTool}
        markupKind={markupKind}
        markupColor={markupColor}
        drawKind={drawKind}
        strokeColorHex={strokeColorHex}
        strokeWidth={strokeWidth}
        savedSignatures={savedSignatures}
        activeSignature={activeSignature}
        stampKind={stampKind}
        stampWord={stampWord}
        undoCount={undoCount}
        engineStatus={engineStatus}
        installingEngine={installingEngine}
        busyAction={busyAction}
        scannedPageCount={docInfo?.scannedPages.length ?? 0}
        canAskAi={Boolean(selectedTextContext?.enabled)}
        onToggleSidebar={() => setSidebarOpen(v => !v)}
        onToggleReadingMode={() => {
          setActiveTool(PdfInteractiveTool.Select);
          setReadingMode(v => !v);
        }}
        onJumpToPage={page => jumpToPage(page)}
        onSelectTool={tool => {
          setSelectionPopup(null);
          setActiveTool(tool);
        }}
        onChangeMarkup={(kind, color) => {
          setMarkupKind(kind);
          setMarkupColor(color);
        }}
        onChangeDraw={(kind, colorHex, width) => {
          setDrawKind(kind);
          setStrokeColorHex(colorHex);
          setStrokeWidth(width);
        }}
        onSelectSignature={sig => setActiveSignature(sig)}
        onOpenSignatureModal={() => setSignModalOpen(true)}
        onChangeStamp={(preset, word, colorHex) => {
          setStampKind(preset);
          setStampWord(word);
          setStampColorHex(colorHex);
        }}
        onUndoEdit={() => { void handleUndoEdit(); }}
        onTogglePageLayout={() => setPageLayout(prev => (
          prev === PdfPageLayoutMode.Single ? PdfPageLayoutMode.Double : PdfPageLayoutMode.Single
        ))}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
        onResetZoom={resetZoom}
        onToggleFind={() => setFindOpen(v => !v)}
        onToggleNotes={() => {
          if (sidebarOpen && sidebarTab === PdfSidebarTab.Notes) {
            setSidebarOpen(false);
          } else {
            setSidebarOpen(true);
            setSidebarTab(PdfSidebarTab.Notes);
          }
        }}
        onPaperGuide={() => handleDocumentQuickPrompt(PdfQuickPromptAction.PaperGuide)}
        onAutoAnnotate={() => handleDocumentQuickPrompt(PdfQuickPromptAction.AutoAnnotate)}
        onOcrCurrentPage={() => { void handleOcrCurrentPage(); }}
        onExportFormat={fmt => { void handleExportFormat(fmt); }}
        onQuickEdit={act => { void handleQuickEdit(act); }}
        onInstallEngine={() => { void handleInstallEngine(); }}
        onSwitchNativePreview={onSwitchNativePreview}
      />

      {!readingMode && (
        <PdfActiveToolStrip
          activeTool={activeTool}
          undoCount={undoCount}
          onUndo={() => { void handleUndoEdit(); }}
          onDone={() => setActiveTool(PdfInteractiveTool.Select)}
        />
      )}

      {/* Scanned PDF notice banner when Darkline detects image-only pages */}
      {!readingMode && docInfo && docInfo.scannedPages.length > 0 && !ocrResult && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-surface-raised/80 px-3 py-1.5 text-[11px] text-secondary">
          <span>
            {t('pdfScannedBanner').replace('{count}', String(docInfo.scannedPages.length))}
          </span>
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => { void handleOcrCurrentPage(); }}
            className="dl-btn-primary shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium disabled:opacity-50"
          >
            {t('pdfOcrCurrentPage')}
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {sidebarOpen && (
          <PdfSidebar
            pdfDoc={pdfDoc}
            activeTab={sidebarTab}
            onChangeTab={setSidebarTab}
            pageCount={pageCount}
            currentPage={currentPage}
            estimatedAspectRatio={estimatedAspectRatio}
            outline={outline}
            outlineSource={outlineSource}
            annotations={annotations}
            searchQuery={searchQuery}
            searchHits={searchHits}
            activeSearchHitIndex={activeSearchHitIndex}
            searching={searching}
            engineAvailable={Boolean(engineStatus?.available)}
            onJumpToPage={(page, rects, label) => jumpToPage(page, rects, label)}
            onSearchQueryChange={setSearchQuery}
            onRunSearch={q => { void handleRunSearch(q); }}
            onSelectSearchHit={handleSelectSearchHit}
            onUpdateAnnotationNote={(id, note) => { void handleUpdateAnnotationNote(id, note); }}
            onDeleteAnnotation={id => { void handleDeleteAnnotation(id); }}
            onExportNotesMarkdown={() => { void handleExportNotesMarkdown(); }}
            onEmbedHighlightsToPdf={() => { void handleEmbedHighlightsToPdf(); }}
          />
        )}

        {readingMode ? (
          <PdfReadingModeView
            markdown={readingMarkdown}
            loading={readingLoading}
            fontSizePx={readingFontSize}
            serif={readingSerif}
            readingTheme={readingTheme}
            onChangeFontSize={setReadingFontSize}
            onToggleSerif={() => setReadingSerif(v => !v)}
            onExit={() => setReadingMode(false)}
          />
        ) : (
        /* Main Darkline reading & interactive editing canvas */
        <div className="lobster-pdf-canvas relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {findOpen && (
            <PdfFindBar
              query={searchQuery}
              hitCount={searchHits.length}
              activeHitIndex={activeSearchHitIndex}
              searching={searching}
              engineAvailable={Boolean(engineStatus?.available)}
              onQueryChange={setSearchQuery}
              onSubmit={q => { void handleRunSearch(q); }}
              onStepHit={handleStepSearchHit}
              onOpenSidebarList={() => {
                setSidebarOpen(true);
                setSidebarTab(PdfSidebarTab.Search);
              }}
              onClose={() => setFindOpen(false)}
            />
          )}

          {splitView && (
            <div className="flex h-[42%] shrink-0 flex-col border-b border-border/80">
              <div className="flex shrink-0 items-center justify-between bg-surface/90 px-3 py-1 text-[11px] text-muted">
                <span>{t('pdfSplitReferencePane')}</span>
                <button
                  type="button"
                  onClick={() => setSplitView(false)}
                  className="rounded-full px-1.5 py-0.5 hover:bg-surface-raised hover:text-foreground"
                >
                  ×
                </button>
              </div>
              <div className="flex-1 overflow-auto p-4" onWheel={handleWheelZoom}>
                {pages.map(pageNum => (
                  <div key={`split-${pageNum}`} style={{ marginBottom: PDF_PAGE_GAP }}>
                    <PdfPageViewport
                      pdfDoc={pdfDoc}
                      pageNumber={pageNum}
                      width={Math.max(200, Math.floor(zoomedWidth * 0.92))}
                      estimatedAspectRatio={estimatedAspectRatio}
                      annotations={annotationsByPage.get(pageNum) ?? []}
                      searchHits={searchHitsByPage.get(pageNum) ?? []}
                      activeSearchHitIndex={activeSearchHitIndex}
                      activePointer={null}
                      onSelectText={handlePageSelection}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div
            ref={scrollContainerRef}
            className="flex-1 overflow-auto px-5 pb-20 pt-5"
            onWheel={handleWheelZoom}
          >
            <div className={isDoublePage ? 'mx-auto grid max-w-fit grid-cols-2 gap-4' : ''}>
              {pages.map(pageNum => (
                <div key={pageNum} style={isDoublePage ? undefined : { marginBottom: PDF_PAGE_GAP }}>
                  <PdfPageViewport
                    pdfDoc={pdfDoc}
                    pageNumber={pageNum}
                    width={zoomedWidth}
                    estimatedAspectRatio={estimatedAspectRatio}
                    annotations={annotationsByPage.get(pageNum) ?? []}
                    searchHits={searchHitsByPage.get(pageNum) ?? []}
                    activeSearchHitIndex={activeSearchHitIndex}
                    activePointer={activePointer}
                    onSelectText={handlePageSelection}
                    onBecomeVisible={setCurrentPage}
                    registerPageElement={registerPageElement}
                    renderOverlay={filePath && activeTool !== PdfInteractiveTool.Select && activeTool !== PdfInteractiveTool.Highlight
                      ? ({ width: pw, height: ph }) => (
                        <PdfEditOverlay
                          filePath={filePath}
                          pageNumber={pageNum}
                          width={pw}
                          height={ph}
                          activeTool={activeTool}
                          drawKind={drawKind}
                          strokeColorHex={strokeColorHex}
                          strokeWidth={strokeWidth}
                          textRuns={textRunsByPage[pageNum] ?? []}
                          signatureDataUrl={activeSignature}
                          stampKind={stampKind}
                          stampWord={stampWord}
                          stampColorHex={stampColorHex}
                          onCommitEdit={handleCommitInteractiveEdit}
                        />
                      )
                      : undefined}
                  />
                </div>
              ))}
            </div>
          </div>

          {!ocrResult && (
            <PdfFloatingBar
              currentPage={currentPage}
              pageCount={pageCount}
              zoomFactor={zoomFactor}
              readingTheme={readingTheme}
              splitView={splitView}
              onJumpToPage={page => jumpToPage(page)}
              onZoomIn={zoomIn}
              onZoomOut={zoomOut}
              onResetZoom={resetZoom}
              onCycleTheme={() => {
                setReadingTheme(prev => (
                  prev === PdfReadingTheme.Light
                    ? PdfReadingTheme.Sepia
                    : prev === PdfReadingTheme.Sepia
                      ? PdfReadingTheme.Dark
                      : PdfReadingTheme.Light
                ));
              }}
              onToggleSplitView={() => setSplitView(v => !v)}
            />
          )}

          {/* On-demand OCR Result Drawer */}
          {ocrResult && (
            <div className="shrink-0 border-t border-border bg-surface p-3 text-xs text-foreground shadow-lg">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="font-medium">
                  {t('pdfOcrResultTitle').replace('{page}', String(ocrResult.page))}
                  <span className="ml-1.5 text-[10px] font-normal text-muted">({ocrResult.engine})</span>
                </span>
                <div className="flex items-center gap-1.5">
                  {selectedTextContext?.enabled && ocrResult.text.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        selectedTextContext.onAddSelectedText(
                          artifactSnippet(
                            artifact,
                            CoworkSelectedTextSource.ArtifactPdf,
                            ocrResult.text,
                            `P.${ocrResult.page} (OCR)`,
                          ),
                        );
                        showToast(t('pdfAddedToChat'));
                      }}
                      className="dl-btn-primary rounded-full px-2.5 py-0.5 text-[11px]"
                    >
                      {t('coworkSelectedTextAddToChat')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(ocrResult.text);
                      showToast(t('copied'));
                    }}
                    className="rounded-full border border-border px-2.5 py-0.5 text-[11px] hover:bg-surface-raised"
                  >
                    {t('copy')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setOcrResult(null)}
                    className="rounded-full px-1.5 py-0.5 text-muted hover:bg-surface-raised hover:text-foreground"
                  >
                    ×
                  </button>
                </div>
              </div>
              <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border/70 bg-background p-2.5 font-sans text-[11px] leading-relaxed text-secondary">
                {ocrResult.text || t('pdfOcrEmpty')}
              </pre>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Signature Pad Modal */}
      <PdfSignatureModal
        open={signModalOpen}
        onClose={() => setSignModalOpen(false)}
        onConfirm={pngDataUrl => {
          setActiveSignature(pngDataUrl);
          setSavedSignatures(prev => {
            const next = [pngDataUrl, ...prev.filter(s => s !== pngDataUrl)].slice(0, 3);
            try { localStorage.setItem(SAVED_SIGNATURES_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
            return next;
          });
          setSignModalOpen(false);
          setActiveTool(PdfInteractiveTool.Sign);
        }}
      />

      {/* Concentric Darkline Floating Academic Selection Capsule */}
      {selectionPopup && createPortal(
        <div
          data-pdf-selection-popup
          onMouseDown={e => e.preventDefault()}
          className="fixed z-[100] flex max-w-[calc(100vw-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1 rounded-full border border-border bg-surface/95 p-1 text-xs text-foreground shadow-popover backdrop-blur-md"
          style={{ left: selectionPopup.left, top: selectionPopup.top }}
        >
          {selectedTextContext?.enabled && (
            <>
              <button
                type="button"
                onClick={handleAddSelectionToChat}
                className="dl-btn-primary h-7 rounded-full px-3 text-[11px] font-medium"
              >
                {t('coworkSelectedTextAddToChat')}
              </button>
              <button
                type="button"
                onClick={() => handleSelectionQuickPrompt(PdfQuickPromptAction.TranslateExplain)}
                className="h-7 rounded-full px-2.5 text-[11px] text-foreground hover:bg-surface-raised"
              >
                {t('pdfSelectionTranslate')}
              </button>
              <button
                type="button"
                onClick={() => handleSelectionQuickPrompt(PdfQuickPromptAction.ExplainFormula)}
                className="h-7 rounded-full px-2.5 text-[11px] text-foreground hover:bg-surface-raised"
              >
                {t('pdfSelectionExplainFormula')}
              </button>
              <span className="h-4 w-px bg-border" />
            </>
          )}
          <div className="flex items-center gap-1.5 px-1.5">
            {QUICK_HIGHLIGHT_COLORS.map(color => (
              <button
                key={color}
                type="button"
                onClick={() => { void handleHighlightSelection(color); }}
                title={t('pdfSelectionHighlight')}
                className="h-4 w-4 rounded-full border border-black/15 transition-transform hover:scale-115"
                style={{ backgroundColor: PDF_HIGHLIGHT_HEX[color] }}
              />
            ))}
          </div>
          <span className="h-4 w-px bg-border" />
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(selectionPopup.selection.text);
              window.getSelection()?.removeAllRanges();
              setSelectionPopup(null);
              showToast(t('copied'));
            }}
            className="h-7 rounded-full px-2.5 text-[11px] text-secondary hover:bg-surface-raised hover:text-foreground"
          >
            {t('copy')}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
};
