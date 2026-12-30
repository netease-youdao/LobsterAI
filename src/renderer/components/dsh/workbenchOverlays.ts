// Pure DOM classification helpers for DSH Workbench preview overlays.
// Separates blocking modal dialogs (which detach the native preview so the
// underlying host view is uncovered) from lightweight non-modal popovers/menus
// (which freeze the native preview behind an in-memory still without remounting).

export const MODAL_PORTAL_SELECTOR =
  'body > [data-app-modal], body > [role="dialog"][aria-modal="true"], body > :not(#root) [aria-modal="true"]';

export const COMPOSER_POPUP_SELECTOR =
  '[aria-haspopup][aria-expanded="true"], [data-workbench-picker], [role="menu"]:not([hidden])';

export const BODY_POPUP_OVERLAY_SELECTOR =
  'body > [role="dialog"]:not([aria-modal="true"]), body > [role="menu"]:not([hidden]):not([aria-hidden="true"])';

export const PAGE_FILE_DROP_OVERLAY_SELECTOR = 'body > [data-page-file-drop-overlay]';

// Stacking order inside [data-skin-cowork]:
//   session header (z-30) < preview anchor (35) < preview error (38)
//   < composer dock (42) < editor return bar (43)
//   < sidebar resize handle (46) < body popovers & modals (50+).
export const WorkbenchPreviewZIndex = {
  Anchor: 35,
  Error: 38,
  ComposerDock: 42,
  EditorReturn: 43,
} as const;
export type WorkbenchPreviewZIndex = typeof WorkbenchPreviewZIndex[keyof typeof WorkbenchPreviewZIndex];

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface OverlayElementLike {
  hasAttribute?: (name: string) => boolean;
  getAttribute?: (name: string) => string | null;
  style?: { visibility?: string; display?: string };
  getBoundingClientRect?: () => RectLike;
}

export interface QueryRootLike {
  querySelector: (selector: string) => unknown;
}

export interface OverlayDocumentLike extends QueryRootLike {
  querySelectorAll: (selector: string) => Iterable<OverlayElementLike>;
}

export function hasBlockingModalPortal(doc: QueryRootLike | null | undefined): boolean {
  if (!doc) return false;
  return Boolean(doc.querySelector(MODAL_PORTAL_SELECTOR));
}

export function rectsOverlap(a: RectLike, b: RectLike): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function isOverlayElementVisible(element: OverlayElementLike): boolean {
  if (element.hasAttribute?.('hidden')) return false;
  if (element.getAttribute?.('aria-hidden') === 'true') return false;
  if (element.style?.visibility === 'hidden' || element.style?.display === 'none') return false;
  return true;
}

export function hasOverlappingBodyPopup(
  doc: OverlayDocumentLike | null | undefined,
  anchorRect: RectLike | null | undefined,
): boolean {
  if (!doc || !anchorRect || anchorRect.width <= 0 || anchorRect.height <= 0) return false;
  for (const element of doc.querySelectorAll(BODY_POPUP_OVERLAY_SELECTOR)) {
    if (!isOverlayElementVisible(element)) continue;
    const rect = element.getBoundingClientRect?.();
    if (rect && rectsOverlap(rect, anchorRect)) return true;
  }
  return false;
}

export function shouldCoverWorkbenchPreview(options: {
  dock: QueryRootLike | null | undefined;
  doc: OverlayDocumentLike | null | undefined;
  anchorRect?: RectLike | null;
}): boolean {
  const { dock, doc, anchorRect } = options;
  if (dock?.querySelector(COMPOSER_POPUP_SELECTOR)) return true;
  if (doc?.querySelector(PAGE_FILE_DROP_OVERLAY_SELECTOR)) return true;
  return hasOverlappingBodyPopup(doc, anchorRect);
}
