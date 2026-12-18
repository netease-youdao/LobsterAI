// Pure zoom & layout helpers for the full-screen ImagePreviewModal lightbox.
//
// Like artifact ZoomPanViewport, zooming changes the rendered image's CSS width
// and height rather than applying a CSS transform so scrollbars, two-finger
// trackpad panning, drag-to-pan, and crisp HiDPI rasterization all stay intact
// regardless of Electron's page zoom level.

export const IMAGE_PREVIEW_MIN_SCALE = 0.1;
export const IMAGE_PREVIEW_MAX_SCALE = 8;
export const IMAGE_PREVIEW_ZOOM_STEP_FACTOR = 1.25;
export const IMAGE_PREVIEW_DOUBLE_CLICK_SCALE = 2;

const WHEEL_ZOOM_SENSITIVITY = 0.008;
const WHEEL_ZOOM_MAX_DELTA = 12;
const SCALE_SNAP_EPSILON = 0.03;

export const ImagePreviewZoomMode = {
  Fit: 'fit',
  Custom: 'custom',
} as const;
export type ImagePreviewZoomMode =
  typeof ImagePreviewZoomMode[keyof typeof ImagePreviewZoomMode];

export const ImagePreviewZoomKeyAction = {
  ZoomIn: 'zoom-in',
  ZoomOut: 'zoom-out',
  Fit: 'fit',
  ActualSize: 'actual-size',
} as const;
export type ImagePreviewZoomKeyAction =
  typeof ImagePreviewZoomKeyAction[keyof typeof ImagePreviewZoomKeyAction];

export interface ImagePreviewZoomKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
}

export interface PreviewDimensions {
  width: number;
  height: number;
}

export interface PreviewZoomLayout {
  width: number;
  height: number;
  scale: number;
  fitScale: number;
  isAtFit: boolean;
  isAtActualSize: boolean;
}

export interface PreviewZoomTarget {
  mode: ImagePreviewZoomMode;
  scale: number;
}

export function clampImagePreviewScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(IMAGE_PREVIEW_MAX_SCALE, Math.max(IMAGE_PREVIEW_MIN_SCALE, scale));
}

/**
 * Scale that fits the image inside the measured stage without enlarging small
 * images past their 1:1 intrinsic pixel size.
 */
export function computeImagePreviewFitScale(
  natural: PreviewDimensions,
  stage: PreviewDimensions,
): number {
  if (
    !(natural.width > 0)
    || !(natural.height > 0)
    || !(stage.width > 0)
    || !(stage.height > 0)
  ) {
    return 1;
  }
  return clampImagePreviewScale(
    Math.min(1, stage.width / natural.width, stage.height / natural.height),
  );
}

export function computeImagePreviewLayout(params: {
  natural: PreviewDimensions;
  stage: PreviewDimensions;
  mode: ImagePreviewZoomMode;
  customScale: number;
}): PreviewZoomLayout | null {
  const { natural, stage, mode, customScale } = params;
  if (
    !(natural.width > 0)
    || !(natural.height > 0)
    || !(stage.width > 0)
    || !(stage.height > 0)
  ) {
    return null;
  }
  const fitScale = computeImagePreviewFitScale(natural, stage);
  const scale = mode === ImagePreviewZoomMode.Fit
    ? fitScale
    : clampImagePreviewScale(customScale);
  return {
    width: Math.max(1, natural.width * scale),
    height: Math.max(1, natural.height * scale),
    scale,
    fitScale,
    isAtFit: mode === ImagePreviewZoomMode.Fit || Math.abs(scale - fitScale) < 0.015,
    isAtActualSize: Math.abs(scale - 1) < 0.015,
  };
}

/**
 * Multiplicative step zoom for `+` / `-` buttons and keyboard shortcuts.
 * Snaps cleanly to `1` (100% actual size) when crossing it so users can hit
 * pixel-accurate 1:1 without hunting.
 */
export function stepImagePreviewZoomScale(currentScale: number, direction: 1 | -1): number {
  const safeCurrent = clampImagePreviewScale(currentScale);
  const rawNext = direction > 0
    ? safeCurrent * IMAGE_PREVIEW_ZOOM_STEP_FACTOR
    : safeCurrent / IMAGE_PREVIEW_ZOOM_STEP_FACTOR;
  const crossedActualSize =
    (direction > 0 && safeCurrent < 1 - SCALE_SNAP_EPSILON && rawNext > 1 + SCALE_SNAP_EPSILON)
    || (direction < 0 && safeCurrent > 1 + SCALE_SNAP_EPSILON && rawNext < 1 - SCALE_SNAP_EPSILON);
  if (crossedActualSize || Math.abs(rawNext - 1) <= SCALE_SNAP_EPSILON) {
    return 1;
  }
  return clampImagePreviewScale(Math.round(rawNext * 1000) / 1000);
}

/** Smooth multiplicative zoom for trackpad pinch and Ctrl/Cmd + wheel. */
export function getWheelImagePreviewZoomScale(currentScale: number, deltaY: number): number {
  const delta = Math.max(-WHEEL_ZOOM_MAX_DELTA, Math.min(WHEEL_ZOOM_MAX_DELTA, deltaY));
  return clampImagePreviewScale(currentScale * Math.exp(-delta * WHEEL_ZOOM_SENSITIVITY));
}

/**
 * Double-click toggles between Fit and zoomed inspection: large images jump to
 * crisp 1:1 actual pixels; images already near 1:1 zoom to 200%.
 */
export function resolveDoubleClickZoomTarget(
  mode: ImagePreviewZoomMode,
  currentScale: number,
  fitScale: number,
): PreviewZoomTarget {
  if (mode === ImagePreviewZoomMode.Custom && Math.abs(currentScale - fitScale) >= 0.02) {
    return { mode: ImagePreviewZoomMode.Fit, scale: fitScale };
  }
  const targetScale = fitScale < 0.9 ? 1 : IMAGE_PREVIEW_DOUBLE_CLICK_SCALE;
  return { mode: ImagePreviewZoomMode.Custom, scale: clampImagePreviewScale(targetScale) };
}

/** Toggles between 1:1 actual pixels and Fit-to-window. */
export function resolveToggleActualSizeTarget(
  mode: ImagePreviewZoomMode,
  currentScale: number,
  fitScale: number,
): PreviewZoomTarget {
  const isAtActualSize = Math.abs(currentScale - 1) < 0.015;
  if (isAtActualSize && mode === ImagePreviewZoomMode.Custom && fitScale < 0.98) {
    return { mode: ImagePreviewZoomMode.Fit, scale: fitScale };
  }
  if (isAtActualSize && fitScale >= 0.98) {
    return { mode: ImagePreviewZoomMode.Fit, scale: fitScale };
  }
  return { mode: ImagePreviewZoomMode.Custom, scale: 1 };
}

/** Resolves single-key zoom shortcuts when the preview modal is active. */
export function resolveImagePreviewZoomKeyAction(
  event: ImagePreviewZoomKeyEventLike,
): ImagePreviewZoomKeyAction | null {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return null;
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  if (event.key === '+' || event.key === '=') return ImagePreviewZoomKeyAction.ZoomIn;
  if (event.key === '-' || event.key === '_') return ImagePreviewZoomKeyAction.ZoomOut;
  if (event.key === '0') return ImagePreviewZoomKeyAction.Fit;
  if (event.key === '1') return ImagePreviewZoomKeyAction.ActualSize;
  return null;
}

export function formatZoomPercentage(scale: number): string {
  return `${Math.round(clampImagePreviewScale(scale) * 100)}%`;
}
