import {
  ArrowTopRightOnSquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import {
  createZoomAnchor,
  getAnchoredScrollDelta,
  type ZoomAnchor,
  type ZoomPoint,
} from '../artifacts/renderers/zoomPan';
import {
  createModalEscapeLayerId,
  isDismissEscapeEvent,
  isTopModalEscapeLayer,
  registerModalEscapeLayer,
  unregisterModalEscapeLayer,
} from '../common/modalEscape';
import MessageCopiedIcon from '../icons/MessageCopiedIcon';
import MessageCopyIcon from '../icons/MessageCopyIcon';
import {
  applyImagePreviewKeyAction,
  type ImagePreviewSource,
  resolveActiveImagePreview,
  resolveImagePreviewKeyAction,
  stepImagePreviewIndex,
} from './imagePreviewNavigation';
import {
  clampImagePreviewScale,
  computeImagePreviewLayout,
  formatZoomPercentage,
  getWheelImagePreviewZoomScale,
  IMAGE_PREVIEW_MAX_SCALE,
  IMAGE_PREVIEW_MIN_SCALE,
  ImagePreviewZoomKeyAction,
  ImagePreviewZoomMode,
  type PreviewDimensions,
  resolveDoubleClickZoomTarget,
  resolveImagePreviewZoomKeyAction,
  resolveToggleActualSizeTarget,
  stepImagePreviewZoomScale,
} from './imagePreviewZoom';

export type { ImagePreviewSource };

interface ImagePreviewModalProps {
  image?: ImagePreviewSource | null;
  images?: readonly ImagePreviewSource[];
  currentIndex?: number | null;
  onIndexChange?: (index: number) => void;
  onClose: () => void;
}

interface ZoomState {
  mode: ImagePreviewZoomMode;
  customScale: number;
  anchor: ZoomAnchor | null;
}

interface MeasuredImageSize extends PreviewDimensions {
  src: string;
}

interface PanState {
  pointerId: number;
  clientX: number;
  clientY: number;
  scrollLeft: number;
  scrollTop: number;
  dragging: boolean;
}

const PAN_DRAG_THRESHOLD_PX = 3;

const STAGE_PADDING_Y_PX = 16;
const STAGE_PADDING_X_SINGLE_PX = 24;
const STAGE_PADDING_X_GALLERY_PX = 68;
// Matches `p-1` (4px * 2) on the image frame so Fit never triggers 1px scrollbars.
const IMAGE_FRAME_CHROME_PX = 8;
const COPIED_FEEDBACK_MS = 2000;

const INITIAL_ZOOM_STATE: ZoomState = {
  mode: ImagePreviewZoomMode.Fit,
  customScale: 1,
  anchor: null,
};

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function getImageLabel(image: ImagePreviewSource): string {
  const label = image.name || image.title || image.alt;
  return label?.trim() || i18nService.t('artifactImageAlt');
}

function isPointOnScrollbar(element: HTMLElement, clientX: number, clientY: number): boolean {
  const rect = element.getBoundingClientRect();
  return clientX >= rect.left + element.clientWidth || clientY >= rect.top + element.clientHeight;
}

const ImagePreviewModal: React.FC<ImagePreviewModalProps> = ({
  image,
  images,
  currentIndex,
  onIndexChange,
  onClose,
}) => {
  const mouseDownOnBackdropRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stageInnerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const layerIdRef = useRef<number | null>(null);
  const panRef = useRef<PanState | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  const [failedSrcs, setFailedSrcs] = useState<ReadonlySet<string>>(() => new Set());
  const [naturalSize, setNaturalSize] = useState<MeasuredImageSize | null>(null);
  const [stageSize, setStageSize] = useState<PreviewDimensions>({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<ZoomState>(INITIAL_ZOOM_STATE);
  const [isPannable, setIsPannable] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [copied, setCopied] = useState(false);
  const appliedZoomRef = useRef<ZoomState>(zoom);

  const { items, activeIndex, activeImage } = resolveActiveImagePreview({
    image,
    images,
    currentIndex,
  });
  const isOpen = activeImage !== null;
  const canNavigate = items.length > 1 && typeof onIndexChange === 'function';
  const stagePaddingX = canNavigate ? STAGE_PADDING_X_GALLERY_PX : STAGE_PADDING_X_SINGLE_PX;

  const isUsingFallback = Boolean(
    activeImage?.fallbackSrc && activeImage.src && failedSrcs.has(activeImage.src),
  );
  const displaySrc = activeImage
    ? (isUsingFallback ? activeImage.fallbackSrc! : activeImage.src)
    : '';

  const currentNatural = naturalSize && naturalSize.src === displaySrc ? naturalSize : null;
  const layout = currentNatural
    ? computeImagePreviewLayout({
      natural: currentNatural,
      stage: stageSize,
      mode: zoom.mode,
      customScale: zoom.customScale,
    })
    : null;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  if (isOpen && layerIdRef.current === null) {
    layerIdRef.current = createModalEscapeLayerId();
  } else if (!isOpen) {
    layerIdRef.current = null;
  }
  const layerId = layerIdRef.current;

  useEffect(() => () => {
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setFailedSrcs(new Set());
      setNaturalSize(null);
      setZoom(INITIAL_ZOOM_STATE);
      setIsPannable(false);
      setIsPanning(false);
      setCopied(false);
      panRef.current = null;
    }
  }, [isOpen]);

  // Reset zoom and capture already-decoded dimensions when switching images.
  useIsomorphicLayoutEffect(() => {
    if (!isOpen || !displaySrc) return;
    setZoom(INITIAL_ZOOM_STATE);
    setCopied(false);
    panRef.current = null;
    setIsPanning(false);
    if (stageRef.current) {
      stageRef.current.scrollLeft = 0;
      stageRef.current.scrollTop = 0;
    }
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0 && img.naturalHeight > 0 && img.getAttribute('src') === displaySrc) {
      setNaturalSize({ src: displaySrc, width: img.naturalWidth, height: img.naturalHeight });
    }
  }, [isOpen, displaySrc]);

  const zoomModeRef = useRef<ImagePreviewZoomMode>(zoom.mode);
  zoomModeRef.current = zoom.mode;

  const applyZoomTarget = useCallback((
    getTarget: (current: {
      mode: ImagePreviewZoomMode;
      scale: number;
      fitScale: number;
    }) => { mode: ImagePreviewZoomMode; scale: number },
    point?: ZoomPoint,
  ) => {
    const currentLayout = layoutRef.current;
    if (!currentLayout) return;
    const target = getTarget({
      mode: zoomModeRef.current,
      scale: currentLayout.scale,
      fitScale: currentLayout.fitScale,
    });
    const nextScale = clampImagePreviewScale(target.scale);
    let anchor: ZoomAnchor | null = null;
    if (target.mode === ImagePreviewZoomMode.Custom && stageRef.current && imgRef.current) {
      const stageRect = stageRef.current.getBoundingClientRect();
      anchor = createZoomAnchor(
        point ?? {
          clientX: stageRect.left + stageRef.current.clientWidth / 2,
          clientY: stageRect.top + stageRef.current.clientHeight / 2,
        },
        imgRef.current.getBoundingClientRect(),
      );
    }
    setZoom((prev) => {
      if (prev.mode === target.mode && Math.abs(prev.customScale - nextScale) < 0.0005) {
        return prev;
      }
      return {
        mode: target.mode,
        customScale: nextScale,
        anchor,
      };
    });
  }, []);

  const zoomIn = useCallback((point?: ZoomPoint) => {
    applyZoomTarget(
      ({ scale }) => ({
        mode: ImagePreviewZoomMode.Custom,
        scale: stepImagePreviewZoomScale(scale, 1),
      }),
      point,
    );
  }, [applyZoomTarget]);

  const zoomOut = useCallback((point?: ZoomPoint) => {
    applyZoomTarget(
      ({ scale }) => ({
        mode: ImagePreviewZoomMode.Custom,
        scale: stepImagePreviewZoomScale(scale, -1),
      }),
      point,
    );
  }, [applyZoomTarget]);

  const resetToFit = useCallback(() => {
    setZoom(INITIAL_ZOOM_STATE);
    if (stageRef.current) {
      stageRef.current.scrollLeft = 0;
      stageRef.current.scrollTop = 0;
    }
  }, []);

  const toggleActualSize = useCallback((point?: ZoomPoint) => {
    applyZoomTarget(
      ({ mode, scale, fitScale }) => resolveToggleActualSizeTarget(mode, scale, fitScale),
      point,
    );
  }, [applyZoomTarget]);

  const handleImageDoubleClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    applyZoomTarget(
      ({ mode, scale, fitScale }) => resolveDoubleClickZoomTarget(mode, scale, fitScale),
      { clientX: event.clientX, clientY: event.clientY },
    );
  }, [applyZoomTarget]);

  // Keep the zoomed point fixed under the cursor after the layout size updates.
  useIsomorphicLayoutEffect(() => {
    if (appliedZoomRef.current === zoom) return;
    appliedZoomRef.current = zoom;
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img) return;
    if (zoom.mode === ImagePreviewZoomMode.Fit) {
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
      return;
    }
    if (!zoom.anchor) return;
    const delta = getAnchoredScrollDelta(zoom.anchor, img.getBoundingClientRect());
    stage.scrollLeft += delta.x;
    stage.scrollTop += delta.y;
  }, [zoom]);

  // Measure the available stage box dynamically so fit-to-viewport works under any
  // window size or Electron page zoom level.
  useIsomorphicLayoutEffect(() => {
    if (!isOpen) return;
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const nextWidth = Math.max(0, stage.clientWidth - stagePaddingX * 2 - IMAGE_FRAME_CHROME_PX);
      const nextHeight = Math.max(0, stage.clientHeight - STAGE_PADDING_Y_PX * 2 - IMAGE_FRAME_CHROME_PX);
      setStageSize((prev) => (
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      ));
      setIsPannable(
        stage.scrollWidth > stage.clientWidth + 1 || stage.scrollHeight > stage.clientHeight + 1,
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    if (frameRef.current) observer.observe(frameRef.current);
    return () => observer.disconnect();
  }, [isOpen, stagePaddingX, layout?.width, layout?.height]);

  // Trackpad pinch and Ctrl/Cmd + wheel zoom smoothly around the cursor; plain
  // two-finger scroll pans natively when zoomed in.
  useEffect(() => {
    if (!isOpen) return;
    const stage = stageRef.current;
    if (!stage) return;
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      applyZoomTarget(
        ({ scale }) => ({
          mode: ImagePreviewZoomMode.Custom,
          scale: getWheelImagePreviewZoomScale(scale, event.deltaY),
        }),
        { clientX: event.clientX, clientY: event.clientY },
      );
    };
    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => stage.removeEventListener('wheel', handleWheel);
  }, [isOpen, applyZoomTarget]);

  useEffect(() => {
    if (layerId === null) return;
    registerModalEscapeLayer(layerId);
    return () => {
      unregisterModalEscapeLayer(layerId);
    };
  }, [layerId]);

  useEffect(() => {
    if (layerId === null) return;
    const handler = (event: KeyboardEvent) => {
      if (!isTopModalEscapeLayer(layerId)) return;
      if (isDismissEscapeEvent(event)) {
        event.preventDefault();
        onClose();
        return;
      }
      const zoomAction = resolveImagePreviewZoomKeyAction(event);
      if (zoomAction) {
        event.preventDefault();
        event.stopPropagation();
        if (zoomAction === ImagePreviewZoomKeyAction.ZoomIn) zoomIn();
        else if (zoomAction === ImagePreviewZoomKeyAction.ZoomOut) zoomOut();
        else if (zoomAction === ImagePreviewZoomKeyAction.Fit) resetToFit();
        else toggleActualSize();
        return;
      }
      if (!canNavigate) return;
      const action = resolveImagePreviewKeyAction(event, items.length);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      const nextIndex = applyImagePreviewKeyAction(activeIndex, action, items.length);
      if (nextIndex >= 0 && nextIndex !== activeIndex) {
        onIndexChange?.(nextIndex);
      }
    };
    document.addEventListener('keydown', handler);
    return () => {
      document.removeEventListener('keydown', handler);
    };
  }, [activeIndex, canNavigate, items.length, layerId, onClose, onIndexChange, resetToFit, toggleActualSize, zoomIn, zoomOut]);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [isOpen]);

  const handleStagePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage || !isPannable || event.button !== 0 || event.pointerType !== 'mouse') return;
    if (!frameRef.current?.contains(event.target as Node)) return;
    panRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop,
      dragging: false,
    };
  }, [isPannable]);

  const handleStagePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const dx = event.clientX - pan.clientX;
    const dy = event.clientY - pan.clientY;
    if (!pan.dragging) {
      if (Math.hypot(dx, dy) < PAN_DRAG_THRESHOLD_PX) return;
      pan.dragging = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setIsPanning(true);
    }
    event.currentTarget.scrollLeft = pan.scrollLeft - dx;
    event.currentTarget.scrollTop = pan.scrollTop - dy;
  }, []);

  const handleStagePointerEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    panRef.current = null;
    if (pan.dragging) {
      setIsPanning(false);
    }
  }, []);

  if (!activeImage) return null;

  const label = getImageLabel(activeImage);
  const originalLocalPath = !isUsingFallback ? activeImage.localPath?.trim() || undefined : undefined;
  const hasElectronClipboard = typeof window !== 'undefined' && Boolean(window.electron?.clipboard);
  const canCopyImage = hasElectronClipboard && Boolean(originalLocalPath || displaySrc.startsWith('data:'));
  const canOpenExternally = typeof window !== 'undefined'
    && Boolean(originalLocalPath && window.electron?.shell?.openPath);

  const navigateBy = (delta: number) => {
    if (!canNavigate) return;
    const nextIndex = stepImagePreviewIndex(activeIndex, delta, items.length);
    if (nextIndex >= 0 && nextIndex !== activeIndex) {
      onIndexChange?.(nextIndex);
    }
  };

  const handleCopyImage = async () => {
    if (!canCopyImage) return;
    try {
      const result = originalLocalPath
        ? await window.electron?.clipboard?.writeImageFromFile(originalLocalPath)
        : await window.electron?.clipboard?.writeImageFromDataUrl(displaySrc);
      if (!result?.success) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: result?.error || i18nService.t('copyFailed'),
        }));
        return;
      }
      setCopied(true);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    } catch {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('copyFailed') }));
    }
  };

  const handleOpenExternally = async () => {
    if (!originalLocalPath) return;
    try {
      await window.electron?.shell?.openPath(originalLocalPath);
    } catch {
      // Ignore shell open failures; user remains in the modal.
    }
  };

  const isBackdropTarget = (event: React.MouseEvent<HTMLElement>): boolean => {
    const target = event.target;
    if (target === dialogRef.current || target === stageInnerRef.current) return true;
    if (target === stageRef.current && stageRef.current) {
      return !isPointOnScrollbar(stageRef.current, event.clientX, event.clientY);
    }
    return false;
  };

  const handleBackdropMouseDown: React.MouseEventHandler<HTMLDivElement> = (event) => {
    event.stopPropagation();
    mouseDownOnBackdropRef.current = isBackdropTarget(event);
  };

  const handleBackdropClick: React.MouseEventHandler<HTMLDivElement> = (event) => {
    event.stopPropagation();
    if (mouseDownOnBackdropRef.current && isBackdropTarget(event)) {
      mouseDownOnBackdropRef.current = false;
      onClose();
      return;
    }
    mouseDownOnBackdropRef.current = false;
  };

  const imageCursorClass = isPanning
    ? 'cursor-grabbing'
    : isPannable
      ? 'cursor-grab'
      : 'cursor-zoom-in';

  const canZoomOut = Boolean(layout && layout.scale > IMAGE_PREVIEW_MIN_SCALE + 0.001);
  const canZoomIn = Boolean(layout && layout.scale < IMAGE_PREVIEW_MAX_SCALE - 0.001);
  const showFitToggleLabel = Boolean(layout && layout.isAtActualSize && !layout.isAtFit);
  const toggleActualSizeDisabled = Boolean(!layout || (layout.isAtActualSize && layout.isAtFit));

  const modal = (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className="fixed inset-0 z-[10000] flex flex-col select-none"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
        if (!buttons?.length) return;
        event.stopPropagation();
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        const active = document.activeElement;
        if (buttons.length === 1 || !dialogRef.current?.contains(active)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }}
      onMouseDown={handleBackdropMouseDown}
      onClick={handleBackdropClick}
    >
      {/* Separate mask layer so backdrop-filter never blurs the image or controls. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-neutral-950/75 backdrop-blur-sm"
      />

      {/* Top header bar */}
      <div className="pointer-events-none relative z-20 flex shrink-0 items-center justify-between gap-3 px-4 pt-3 pb-1">
        <div className="w-9 shrink-0" aria-hidden="true" />
        <div
          className="pointer-events-auto flex max-w-[min(80vw,720px)] items-center gap-2 rounded-full bg-black/45 px-3.5 py-1 text-center text-xs font-medium text-white/90 ring-1 ring-white/10 backdrop-blur-sm"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <span className="truncate">{label}</span>
          {currentNatural && (
            <span className="shrink-0 tabular-nums text-white/55">
              {currentNatural.width} × {currentNatural.height}
            </span>
          )}
          {items.length > 1 && (
            <span className="shrink-0 tabular-nums text-white/65">
              {activeIndex + 1} / {items.length}
            </span>
          )}
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
          className="pointer-events-auto inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/35 text-white/85 ring-1 ring-white/15 backdrop-blur-sm transition-colors hover:bg-black/55 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/40"
          title={i18nService.t('close')}
          aria-label={i18nService.t('close')}
        >
          <XMarkIcon className="h-5 w-5" />
        </button>
      </div>

      {/* Main zoom/pan stage */}
      <div className="relative z-10 flex min-h-0 flex-1">
        {canNavigate && (
          <>
            <button
              type="button"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                navigateBy(-1);
              }}
              className="absolute left-4 top-1/2 z-20 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/85 ring-1 ring-white/15 backdrop-blur-sm transition-colors hover:bg-black/60 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/40"
              title={i18nService.t('imagePreviewPrevious')}
              aria-label={i18nService.t('imagePreviewPrevious')}
            >
              <ChevronLeftIcon className="h-5 w-5" />
            </button>
            <button
              type="button"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                navigateBy(1);
              }}
              className="absolute right-4 top-1/2 z-20 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white/85 ring-1 ring-white/15 backdrop-blur-sm transition-colors hover:bg-black/60 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/40"
              title={i18nService.t('imagePreviewNext')}
              aria-label={i18nService.t('imagePreviewNext')}
            >
              <ChevronRightIcon className="h-5 w-5" />
            </button>
          </>
        )}

        <div
          ref={stageRef}
          className="h-full w-full overflow-auto"
          onMouseDown={handleBackdropMouseDown}
          onClick={handleBackdropClick}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerEnd}
          onPointerCancel={handleStagePointerEnd}
          onLostPointerCapture={handleStagePointerEnd}
        >
          <div
            ref={stageInnerRef}
            className={`flex min-h-full min-w-full ${layout ? 'w-max' : ''}`}
            style={{
              paddingTop: STAGE_PADDING_Y_PX,
              paddingBottom: STAGE_PADDING_Y_PX,
              paddingLeft: stagePaddingX,
              paddingRight: stagePaddingX,
            }}
          >
            <div
              ref={frameRef}
              className={`m-auto shrink-0 rounded-xl bg-white/95 p-1 shadow-2xl ring-1 ring-white/15 ${imageCursorClass}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={handleImageDoubleClick}
            >
              <img
                ref={imgRef}
                src={displaySrc}
                alt={activeImage.alt ?? label}
                style={layout ? { width: layout.width, height: layout.height } : undefined}
                className={`block rounded-lg ${
                  layout
                    ? 'max-w-none'
                    : canNavigate
                      ? 'max-h-[calc(100vh-15rem)] max-w-[calc(100vw-8.5rem)] object-contain'
                      : 'max-h-[calc(100vh-11rem)] max-w-[calc(100vw-3.5rem)] object-contain'
                }`}
                onLoad={(event) => {
                  const target = event.currentTarget;
                  if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                    setNaturalSize({
                      src: displaySrc,
                      width: target.naturalWidth,
                      height: target.naturalHeight,
                    });
                  }
                }}
                onError={() => {
                  if (activeImage.fallbackSrc && !failedSrcs.has(activeImage.src)) {
                    setNaturalSize(null);
                    setFailedSrcs((prev) => {
                      const next = new Set(prev);
                      next.add(activeImage.src);
                      return next;
                    });
                  }
                }}
                draggable={false}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Bottom floating controls + optional multi-image strip */}
      <div className="pointer-events-none relative z-20 flex shrink-0 flex-col items-center gap-2 px-4 pt-1 pb-4">
        <div
          className="pointer-events-auto flex items-center gap-1 rounded-full bg-black/50 px-2 py-1 text-xs text-white/90 ring-1 ring-white/15 backdrop-blur-md"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            disabled={!canZoomOut}
            onClick={() => zoomOut()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:cursor-default disabled:opacity-35 focus:outline-none focus:ring-2 focus:ring-white/40"
            title={i18nService.t('imagePreviewZoomOut')}
            aria-label={i18nService.t('imagePreviewZoomOut')}
          >
            <MinusIcon className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!layout || layout.isAtFit}
            onClick={resetToFit}
            className="min-w-[3.25rem] rounded-full px-2 py-1 text-center text-xs font-medium tabular-nums text-white/90 transition-colors hover:bg-white/15 disabled:cursor-default disabled:opacity-75 focus:outline-none focus:ring-2 focus:ring-white/40"
            title={i18nService.t('imagePreviewZoomFit')}
            aria-label={i18nService.t('imagePreviewZoomFit')}
          >
            {layout ? formatZoomPercentage(layout.scale) : '100%'}
          </button>
          <button
            type="button"
            disabled={!canZoomIn}
            onClick={() => zoomIn()}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:cursor-default disabled:opacity-35 focus:outline-none focus:ring-2 focus:ring-white/40"
            title={i18nService.t('imagePreviewZoomIn')}
            aria-label={i18nService.t('imagePreviewZoomIn')}
          >
            <PlusIcon className="h-3.5 w-3.5" />
          </button>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-white/15" />
          <button
            type="button"
            disabled={toggleActualSizeDisabled}
            onClick={() => toggleActualSize()}
            className="rounded-full px-2.5 py-1 text-xs font-medium text-white/90 transition-colors hover:bg-white/15 disabled:cursor-default disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-white/40"
            title={showFitToggleLabel ? i18nService.t('imagePreviewZoomFit') : i18nService.t('imagePreviewActualSize')}
            aria-label={showFitToggleLabel ? i18nService.t('imagePreviewZoomFit') : i18nService.t('imagePreviewActualSize')}
          >
            {showFitToggleLabel ? i18nService.t('imagePreviewZoomFit') : '1:1'}
          </button>
          {(canCopyImage || canOpenExternally) && (
            <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-white/15" />
          )}
          {canCopyImage && (
            <button
              type="button"
              onClick={() => void handleCopyImage()}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/40"
              title={copied ? i18nService.t('copied') : i18nService.t('imagePreviewCopy')}
              aria-label={copied ? i18nService.t('copied') : i18nService.t('imagePreviewCopy')}
            >
              {copied ? (
                <MessageCopiedIcon className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <MessageCopyIcon className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          {canOpenExternally && (
            <button
              type="button"
              onClick={() => void handleOpenExternally()}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/40"
              title={i18nService.t('imagePreviewOpenExternal')}
              aria-label={i18nService.t('imagePreviewOpenExternal')}
            >
              <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {canNavigate && (
          <div
            role="group"
            aria-label={i18nService.t('imagePreviewThumbnails')}
            className="pointer-events-auto flex max-w-[calc(100vw-8.5rem)] items-center gap-1.5 overflow-x-auto rounded-xl bg-black/40 p-1.5 ring-1 ring-white/10 backdrop-blur-sm"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            {items.map((item, index) => {
              const isActive = index === activeIndex;
              const itemLabel = getImageLabel(item);
              return (
                <button
                  key={`${item.src}-${index}`}
                  type="button"
                  aria-label={`${itemLabel} (${index + 1} / ${items.length})`}
                  aria-current={isActive ? 'true' : undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    onIndexChange?.(index);
                  }}
                  className={`h-10 w-10 shrink-0 overflow-hidden rounded-lg transition-all focus:outline-none focus:ring-2 focus:ring-white/60 ${
                    isActive
                      ? 'opacity-100 ring-2 ring-white'
                      : 'opacity-55 ring-1 ring-white/20 hover:opacity-90'
                  }`}
                >
                  <img
                    src={item.thumbSrc || item.src}
                    alt={item.alt ?? itemLabel}
                    className="h-full w-full object-cover"
                    draggable={false}
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return modal;
  }

  return createPortal(modal, document.body);
};

export default ImagePreviewModal;
