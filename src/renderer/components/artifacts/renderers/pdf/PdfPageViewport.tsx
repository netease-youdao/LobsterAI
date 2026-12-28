import { PDF_HIGHLIGHT_HEX } from '@shared/pdf/constants';
import type {
  NormalizedPdfRect,
  PdfAnnotationItem,
  PdfSearchHit,
} from '@shared/pdf/types';
import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface PdfSelectionPayload {
  page: number;
  text: string;
  rects: NormalizedPdfRect[];
  anchorClientRect: { left: number; top: number; width: number; height: number };
}

export interface PdfActivePointer {
  page: number;
  rects: NormalizedPdfRect[];
  label?: string;
  quote?: string;
  nonce: number;
}

interface PdfJsViewport {
  width: number;
  height: number;
  scale: number;
}

interface PdfJsPageProxy {
  getViewport: (params: { scale: number }) => PdfJsViewport;
  render: (params: { canvasContext: CanvasRenderingContext2D; viewport: PdfJsViewport }) => {
    promise: Promise<void>;
    cancel: () => void;
  };
  getTextContent: () => Promise<unknown>;
}

export interface PdfJsDocumentProxy {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfJsPageProxy>;
  getOutline?: () => Promise<unknown[] | null>;
  getDestination?: (dest: string) => Promise<unknown[] | null>;
  getPageIndex?: (ref: unknown) => Promise<number>;
  destroy?: () => Promise<void> | void;
}

interface PdfPageViewportProps {
  pdfDoc: PdfJsDocumentProxy;
  pageNumber: number;
  width: number;
  estimatedAspectRatio: number;
  annotations: readonly PdfAnnotationItem[];
  searchHits: readonly { hit: PdfSearchHit; index: number }[];
  activeSearchHitIndex: number;
  activePointer: PdfActivePointer | null;
  onSelectText?: (payload: PdfSelectionPayload) => void;
  onBecomeVisible?: (pageNumber: number) => void;
  registerPageElement?: (pageNumber: number, el: HTMLDivElement | null) => void;
  renderOverlay?: (dims: { width: number; height: number }) => React.ReactNode;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export const PdfPageViewport: React.FC<PdfPageViewportProps> = React.memo(({
  pdfDoc,
  pageNumber,
  width,
  estimatedAspectRatio,
  annotations,
  searchHits,
  activeSearchHitIndex,
  activePointer,
  onSelectText,
  onBecomeVisible,
  registerPageElement,
  renderOverlay,
}) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);
  const textLayerTaskRef = useRef<{ cancel: () => void } | null>(null);

  const [inRange, setInRange] = useState(pageNumber <= 3);
  const [renderedHeight, setRenderedHeight] = useState<number>(Math.max(240, Math.round(width * estimatedAspectRatio)));

  const setRefs = useCallback((el: HTMLDivElement | null) => {
    (wrapperRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
    registerPageElement?.(pageNumber, el);
  }, [pageNumber, registerPageElement]);

  // Lazy mount rendering when page approaches viewport; report active visible page.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInRange(true);
      return undefined;
    }

    const renderObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInRange(true);
          }
        }
      },
      { rootMargin: '600px 0px' },
    );

    const visibilityObserver = new IntersectionObserver(
      entries => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.35) {
            onBecomeVisible?.(pageNumber);
          }
        }
      },
      { threshold: [0.35, 0.6] },
    );

    renderObserver.observe(el);
    visibilityObserver.observe(el);
    return () => {
      renderObserver.disconnect();
      visibilityObserver.disconnect();
    };
  }, [onBecomeVisible, pageNumber]);

  // Always force render if search match or AI pointer targets this page.
  useEffect(() => {
    if (activePointer?.page === pageNumber) {
      setInRange(true);
    }
  }, [activePointer?.page, pageNumber]);

  useEffect(() => {
    if (!inRange || !pdfDoc || width <= 0) return undefined;
    const canvas = canvasRef.current;
    const textLayerDiv = textLayerRef.current;
    if (!canvas || !textLayerDiv) return undefined;

    if (renderTaskRef.current) {
      renderTaskRef.current.cancel();
      renderTaskRef.current = null;
    }
    if (textLayerTaskRef.current) {
      textLayerTaskRef.current.cancel();
      textLayerTaskRef.current = null;
    }

    let cancelled = false;

    const renderPage = async () => {
      try {
        const pdfjsLib = await import('pdfjs-dist');
        if (cancelled) return;

        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const scale = width / baseViewport.width;
        const scaledViewport = page.getViewport({ scale });
        const cssWidth = Math.floor(scaledViewport.width);
        const cssHeight = Math.floor(scaledViewport.height);
        setRenderedHeight(cssHeight);

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        canvas.width = Math.floor(cssWidth * dpr);
        canvas.height = Math.floor(cssHeight * dpr);
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx || cancelled) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const renderTask = page.render({ canvasContext: ctx, viewport: scaledViewport });
        renderTaskRef.current = renderTask;
        await renderTask.promise;
        renderTaskRef.current = null;
        if (cancelled) return;

        // Render pixel-aligned selectable text layer over the canvas.
        const textContent = await page.getTextContent();
        if (cancelled) return;

        textLayerDiv.innerHTML = '';
        textLayerDiv.style.setProperty('--scale-factor', String(scaledViewport.scale));
        textLayerDiv.style.width = `${cssWidth}px`;
        textLayerDiv.style.height = `${cssHeight}px`;

        const TextLayerCtor = (pdfjsLib as unknown as {
          TextLayer?: new (params: {
            textContentSource: unknown;
            container: HTMLElement;
            viewport: PdfJsViewport;
          }) => { render: () => Promise<void>; cancel: () => void };
        }).TextLayer;

        if (TextLayerCtor) {
          const textLayer = new TextLayerCtor({
            textContentSource: textContent,
            container: textLayerDiv,
            viewport: scaledViewport,
          });
          textLayerTaskRef.current = textLayer;
          await textLayer.render();
          textLayerTaskRef.current = null;
        }
      } catch (err) {
        if (err instanceof Error && (err.message.includes('Rendering cancelled') || err.name === 'AbortException')) {
          return;
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
        renderTaskRef.current = null;
      }
      if (textLayerTaskRef.current) {
        textLayerTaskRef.current.cancel();
        textLayerTaskRef.current = null;
      }
    };
  }, [inRange, pageNumber, pdfDoc, width]);

  const handleMouseUp = useCallback(() => {
    if (!onSelectText) return;
    const wrapper = wrapperRef.current;
    const selection = window.getSelection();
    if (!wrapper || !selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!wrapper.contains(range.commonAncestorContainer)) return;

    const text = selection.toString().trim();
    if (!text) return;

    const wrapperRect = wrapper.getBoundingClientRect();
    if (wrapperRect.width <= 0 || wrapperRect.height <= 0) return;

    const clientRects = Array.from(range.getClientRects()).filter(r => r.width > 1 && r.height > 1);
    const normalizedRects: NormalizedPdfRect[] = [];
    for (const r of clientRects) {
      const x = round4(clamp01((r.left - wrapperRect.left) / wrapperRect.width));
      const y = round4(clamp01((r.top - wrapperRect.top) / wrapperRect.height));
      const w = round4(clamp01(Math.min(r.width / wrapperRect.width, 1 - x)));
      const h = round4(clamp01(Math.min(r.height / wrapperRect.height, 1 - y)));
      if (w > 0 && h > 0) {
        normalizedRects.push({ x, y, width: w, height: h });
      }
    }

    const anchor = clientRects[0] ?? range.getBoundingClientRect();
    onSelectText({
      page: pageNumber,
      text,
      rects: normalizedRects,
      anchorClientRect: {
        left: anchor.left,
        top: anchor.top,
        width: anchor.width,
        height: anchor.height,
      },
    });
  }, [onSelectText, pageNumber]);

  const pointerOnThisPage = activePointer && activePointer.page === pageNumber ? activePointer : null;

  return (
    <div
      ref={setRefs}
      data-pdf-page={pageNumber}
      className="lobster-pdf-page"
      style={{ width, height: renderedHeight }}
      onMouseUp={handleMouseUp}
    >
      <canvas ref={canvasRef} className="block" />

      {/* Persisted highlights & search hit overlays */}
      <div className="lobster-pdf-overlay-layer">
        {annotations.map(ann => ann.rects.map((rect, rectIndex) => (
          <div
            key={`${ann.id}-${rectIndex}`}
            className="lobster-pdf-highlight-rect"
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`,
              backgroundColor: `${PDF_HIGHLIGHT_HEX[ann.color] ?? '#facc15'}55`,
            }}
          />
        )))}
        {searchHits.map(({ hit, index }) => hit.rects.map((rect, rectIndex) => (
          <div
            key={`search-${index}-${rectIndex}`}
            className={`lobster-pdf-search-rect ${index === activeSearchHitIndex ? 'lobster-pdf-search-rect-active' : ''}`}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`,
            }}
          />
        )))}
      </div>

      {/* Selectable text layer */}
      <div ref={textLayerRef} className="lobster-pdf-text-layer" />

      {/* Interactive editing layer (Note / Draw / EditText / AddText / Sign / Stamp / Redact) */}
      {renderOverlay?.({ width, height: renderedHeight })}

      {/* AI Citation / Agent Pointer Highlight Layer */}
      {pointerOnThisPage && (
        <div className="lobster-pdf-pointer-layer" key={pointerOnThisPage.nonce}>
          {pointerOnThisPage.rects.map((rect, idx) => (
            <div
              key={idx}
              className="lobster-pdf-citation-rect"
              style={{
                left: `${Math.max(0, rect.x * 100 - 0.3)}%`,
                top: `${Math.max(0, rect.y * 100 - 0.3)}%`,
                width: `${Math.min(100, rect.width * 100 + 0.6)}%`,
                height: `${Math.min(100, rect.height * 100 + 0.6)}%`,
              }}
            />
          ))}
          {pointerOnThisPage.label && (
            <div
              className="dl-btn-primary absolute z-10 rounded-full px-2.5 py-0.5 text-[11px] font-medium shadow-md"
              style={{
                left: pointerOnThisPage.rects[0]
                  ? `${Math.min(72, Math.max(2, pointerOnThisPage.rects[0].x * 100))}%`
                  : '12px',
                top: pointerOnThisPage.rects[0]
                  ? `${Math.max(1, pointerOnThisPage.rects[0].y * 100 - 3.6)}%`
                  : '12px',
              }}
            >
              {pointerOnThisPage.label}
            </div>
          )}
        </div>
      )}

      {/* Subtle page number watermark on corner */}
      <div className="pointer-events-none absolute bottom-1.5 right-2 z-10 rounded bg-black/5 px-1.5 py-0.5 text-[10px] tabular-nums text-neutral-500">
        {pageNumber}
      </div>
    </div>
  );
});

PdfPageViewport.displayName = 'PdfPageViewport';
