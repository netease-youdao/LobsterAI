import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  BODY_POPUP_OVERLAY_SELECTOR,
  COMPOSER_POPUP_SELECTOR,
  hasBlockingModalPortal,
  MODAL_PORTAL_SELECTOR,
  type OverlayDocumentLike,
  type OverlayElementLike,
  PAGE_FILE_DROP_OVERLAY_SELECTOR,
  type QueryRootLike,
  type RectLike,
  rectsOverlap,
  shouldCoverWorkbenchPreview,
  WorkbenchPreviewZIndex,
} from './workbenchOverlays';

function makeRect(left: number, top: number, width: number, height: number): RectLike {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function makeDoc(options: {
  modal?: boolean;
  fileDrop?: boolean;
  bodyPopups?: OverlayElementLike[];
} = {}): OverlayDocumentLike {
  return {
    querySelector(selector: string) {
      if (selector === MODAL_PORTAL_SELECTOR) return options.modal ? {} : null;
      if (selector === PAGE_FILE_DROP_OVERLAY_SELECTOR) return options.fileDrop ? {} : null;
      return null;
    },
    querySelectorAll(selector: string) {
      if (selector === BODY_POPUP_OVERLAY_SELECTOR) return options.bodyPopups ?? [];
      return [];
    },
  };
}

function makeDock(hasPopup: boolean): QueryRootLike {
  return {
    querySelector(selector: string) {
      return selector === COMPOSER_POPUP_SELECTOR && hasPopup ? {} : null;
    },
  };
}

describe('workbenchOverlays', () => {
  test('modal selector targets blocking modal portals and excludes non-modal dialog popovers', () => {
    expect(MODAL_PORTAL_SELECTOR).toContain('body > [data-app-modal]');
    expect(MODAL_PORTAL_SELECTOR).toContain('body > [role="dialog"][aria-modal="true"]');
    expect(MODAL_PORTAL_SELECTOR).toContain('body > :not(#root) [aria-modal="true"]');
    expect(MODAL_PORTAL_SELECTOR).not.toMatch(/body > \[role="dialog"\](?!\[aria-modal="true"\])/);
    expect(hasBlockingModalPortal(makeDoc({ modal: true }))).toBe(true);
    expect(hasBlockingModalPortal(makeDoc({ modal: false }))).toBe(false);
    expect(hasBlockingModalPortal(null)).toBe(false);
  });

  test('composer popup selector requires aria-haspopup on expanded triggers so inline disclosures never freeze DSH', () => {
    expect(COMPOSER_POPUP_SELECTOR).toContain('[aria-haspopup][aria-expanded="true"]');
    expect(COMPOSER_POPUP_SELECTOR).toContain('[data-workbench-picker]');
    expect(COMPOSER_POPUP_SELECTOR).toContain('[role="menu"]:not([hidden])');
    expect(COMPOSER_POPUP_SELECTOR).not.toContain('.cowork-question-dock');
  });

  test('rectsOverlap handles overlap, touching edges, disjoint rectangles, and empty areas', () => {
    const anchor = makeRect(260, 0, 640, 700);
    expect(rectsOverlap(makeRect(580, 430, 268, 290), anchor)).toBe(true);
    expect(rectsOverlap(makeRect(240, 300, 180, 180), anchor)).toBe(true);
    expect(rectsOverlap(makeRect(900, 80, 180, 200), anchor)).toBe(false);
    expect(rectsOverlap(makeRect(80, 300, 180, 180), anchor)).toBe(false);
    expect(rectsOverlap(makeRect(940, 96, 180, 224), anchor)).toBe(false);
    expect(rectsOverlap(makeRect(300, 300, 0, 100), anchor)).toBe(false);
  });

  test('shouldCoverWorkbenchPreview covers composer popups, page file drop, and overlapping body popups only', () => {
    const anchorRect = makeRect(260, 0, 640, 700);

    expect(shouldCoverWorkbenchPreview({
      dock: makeDock(true),
      doc: makeDoc(),
      anchorRect,
    })).toBe(true);

    expect(shouldCoverWorkbenchPreview({
      dock: makeDock(false),
      doc: makeDoc({ fileDrop: true }),
      anchorRect,
    })).toBe(true);

    // Non-modal popover overlapping the DSH preview (e.g. sidebar menu or context popover)
    expect(shouldCoverWorkbenchPreview({
      dock: makeDock(false),
      doc: makeDoc({
        bodyPopups: [{ getBoundingClientRect: () => makeRect(248, 300, 176, 180) }],
      }),
      anchorRect,
    })).toBe(true);

    // Right-hand Office toolbar popover stays outside the DSH preview column
    expect(shouldCoverWorkbenchPreview({
      dock: makeDock(false),
      doc: makeDoc({
        bodyPopups: [{ getBoundingClientRect: () => makeRect(940, 96, 180, 224) }],
      }),
      anchorRect,
    })).toBe(false);

    // Hidden or fading-out portals are ignored even if their bounding box overlaps
    expect(shouldCoverWorkbenchPreview({
      dock: makeDock(false),
      doc: makeDoc({
        bodyPopups: [
          {
            getAttribute: (name) => (name === 'aria-hidden' ? 'true' : null),
            getBoundingClientRect: () => makeRect(300, 200, 200, 200),
          },
          {
            hasAttribute: (name) => name === 'hidden',
            getBoundingClientRect: () => makeRect(300, 200, 200, 200),
          },
          {
            style: { visibility: 'hidden' },
            getBoundingClientRect: () => makeRect(300, 200, 200, 200),
          },
          {
            style: { display: 'none' },
            getBoundingClientRect: () => makeRect(300, 200, 200, 200),
          },
        ],
      }),
      anchorRect,
    })).toBe(false);
  });

  test('composer dock stacks above preview still anchor without trapping inline menus or covering z-50 portals', () => {
    const sessionTitlebarZ = 30;
    const sidebarResizeHandleZ = 46;
    const bodyPortalMinZ = 50;

    expect(WorkbenchPreviewZIndex.Anchor).toBeGreaterThan(sessionTitlebarZ);
    expect(WorkbenchPreviewZIndex.Error).toBeGreaterThan(WorkbenchPreviewZIndex.Anchor);
    expect(WorkbenchPreviewZIndex.ComposerDock).toBeGreaterThan(WorkbenchPreviewZIndex.Error);
    expect(WorkbenchPreviewZIndex.EditorReturn).toBeGreaterThan(WorkbenchPreviewZIndex.ComposerDock);
    expect(WorkbenchPreviewZIndex.EditorReturn).toBeLessThan(sidebarResizeHandleZ);
    expect(WorkbenchPreviewZIndex.EditorReturn).toBeLessThan(bodyPortalMinZ);

    const coworkViewSource = fs.readFileSync(
      path.resolve(__dirname, '../cowork/CoworkView.tsx'),
      'utf8',
    );
    const sessionWrapperMatch = coworkViewSource.match(
      /\{currentSession \? \([\s\S]*?<div className="([^"]+)">\s*<CoworkSessionDetail/,
    );
    expect(sessionWrapperMatch).not.toBeNull();
    expect(sessionWrapperMatch?.[1]).not.toMatch(/\bz-(?:\d+|\[)/);

    const previewSource = fs.readFileSync(
      path.resolve(__dirname, './WorkbenchPreview.tsx'),
      'utf8',
    );
    expect(previewSource).toContain('String(WorkbenchPreviewZIndex.ComposerDock)');
    expect(previewSource).toContain(`z-[${WorkbenchPreviewZIndex.Anchor}]`);
    expect(previewSource).toContain(`z-[${WorkbenchPreviewZIndex.Error}]`);
    expect(previewSource).toContain(`z-[${WorkbenchPreviewZIndex.EditorReturn}]`);
  });
});
