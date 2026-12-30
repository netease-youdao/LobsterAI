import { type RefObject, useLayoutEffect, useState } from 'react';

import { defaultConfig, ShortcutAction } from '@/config';
import { configService } from '@/services/config';
import { dshHostService } from '@/services/dshHost';
import { parseShortcut } from '@/services/shortcuts';

import { PreviewAction, PreviewCoverAction, type PreviewShortcut } from '../../../shared/dshEngine/workbench';
import { hasVisibleBlockingModal, isElementVisible } from '../cowork/pageFileDrop';
import { useMountedWorkbench } from './WorkbenchCommandContext';
import { BODY_POPUP_OVERLAY_SELECTOR, shouldCoverWorkbenchPreview } from './workbenchOverlays';
import { watchWorkbenchSidebarTransition } from './workbenchSidebarTransition';

export function workbenchShortcuts(): PreviewShortcut[] {
  const config = { ...defaultConfig.shortcuts, ...configService.getConfig().shortcuts };
  const navigation = [
    [ShortcutAction.NewChat, PreviewAction.NewTask],
    [ShortcutAction.Settings, PreviewAction.Settings],
    [ShortcutAction.ConversationSearch, PreviewAction.ConversationSearch],
    [ShortcutAction.Search, PreviewAction.Search],
    [ShortcutAction.ToggleSidebar, PreviewAction.ToggleSidebar],
    [ShortcutAction.ToggleArtifacts, PreviewAction.Artifacts],
    [ShortcutAction.FocusPrompt, PreviewAction.FocusInput],
  ] as const;
  return navigation.flatMap(([name, action]) => {
    const shortcut = parseShortcut(config[name]);
    return shortcut ? [{ ...shortcut, action }] : [];
  });
}

export function useWorkbenchComposer(marker: RefObject<HTMLElement | null>, sessionId?: string) {
  const [dock, setDock] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = marker.current?.closest('[data-skin-cowork]');
    if (!root || !sessionId) {
      setDock(null);
      return;
    }
    const update = () => {
      const match = root.querySelector<HTMLElement>('[data-workbench-composer]');
      setDock(match?.dataset.workbenchComposer === sessionId ? match : null);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-workbench-composer'] });
    return () => observer.disconnect();
  }, [marker, sessionId]);
  return dock;
}

export function useWorkbenchFileDrop(
  sessionId: string | undefined, anchor: RefObject<HTMLElement | null>, onDrop: (files: File[]) => void,
) {
  const viewId = useMountedWorkbench(sessionId ?? '')?.viewId;
  useLayoutEffect(() => {
    if (!sessionId || !viewId) return;
    return dshHostService.workbench.onPreviewInteraction((id, value) => {
      if (viewId !== id || !('droppedFiles' in value) || !isElementVisible(anchor.current)
        || hasVisibleBlockingModal(document)) return;
      // Restore the native path fallback used by attachmentIntake. The same
      // drop path as the host composer owns staging, permissions and errors.
      onDrop(value.droppedFiles.map(({ name, type, bytes, path }) => Object.assign(
        new File(bytes ? [bytes] : [], name, { type }), { path },
      )));
    });
  }, [anchor, onDrop, sessionId, viewId]);
}

async function waitForStillPaint(still: string): Promise<void> {
  if (typeof Image !== 'undefined') {
    const image = new Image();
    image.src = still;
    if (typeof image.decode === 'function') {
      await image.decode().catch(() => {});
    }
  }
  if (typeof requestAnimationFrame === 'function') {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }
}

// Native child views paint over even the highest z-index DOM menu. Temporarily
// uncover the host without navigating or destroying the plugin's web contents.
export function watchComposerMenus(
  dock: HTMLElement,
  viewId: string,
  show: (still: string | null) => void,
  anchor: HTMLElement,
  sidebar: HTMLElement | null,
  onSidebarTransition: (moving: boolean) => void,
) {
  let covered = false;
  let revision = 0;
  let sliding = false;
  let capture = Promise.resolve();
  const observedOverlays = new Set<Element>();
  const applyCover = async (open: boolean, current: number) => {
    if (!open) {
      try {
        await dshHostService.workbench.coverPreview(viewId, PreviewCoverAction.Show);
      } catch {
        // Best-effort restore when the preview view is already tearing down.
      } finally {
        if (current === revision) show(null);
      }
      return;
    }
    try {
      const still = await dshHostService.workbench.coverPreview(viewId, PreviewCoverAction.Capture);
      if (current !== revision) return;
      if (sliding && !still) return;
      show(still);
      if (still) await waitForStillPaint(still);
      if (current !== revision) return;
      await dshHostService.workbench.coverPreview(viewId,
        sliding ? PreviewCoverAction.StageResize : PreviewCoverAction.Hide);
    } catch {
      if (current === revision) show(null);
    }
  };
  const getAnchorRect = () => {
    const rect = anchor?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) return rect;
    const rootRect = anchor?.parentElement?.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    if (!rootRect || rootRect.width <= 0 || rootRect.height <= 0) return null;
    const left = Math.max(0, rootRect.left);
    const top = Math.max(0, rootRect.top);
    const right = Math.min(window.innerWidth, dockRect.right);
    const bottom = Math.max(top, dockRect.top);
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  };
  const update = () => {
    const open = sliding || shouldCoverWorkbenchPreview({
      dock,
      doc: document,
      anchorRect: getAnchorRect(),
    });
    if (open === covered) return;
    covered = open;
    const current = ++revision;
    capture = applyCover(open, current);
  };
  // The sidebar and the native transcript run in separate compositors. Hold
  // the previous layout during the CSS transition, then send one final size.
  const stopSidebar = watchWorkbenchSidebarTransition(sidebar, moving => {
    sliding = moving;
    onSidebarTransition(moving);
    update();
    return capture;
  });
  const portalAttrObserver = new MutationObserver(update);
  const syncOverlayObservers = () => {
    const current = new Set(Array.from(document.querySelectorAll(BODY_POPUP_OVERLAY_SELECTOR)));
    let changed = current.size !== observedOverlays.size;
    if (!changed) {
      for (const el of current) {
        if (!observedOverlays.has(el)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    portalAttrObserver.disconnect();
    observedOverlays.clear();
    for (const el of current) {
      observedOverlays.add(el);
      portalAttrObserver.observe(el, { attributes: true, attributeFilter: ['hidden', 'aria-hidden', 'style'] });
    }
  };
  const handleBodyMutation = () => {
    syncOverlayObservers();
    update();
  };
  const bodyObserver = new MutationObserver(handleBodyMutation);
  const dockObserver = new MutationObserver(update);
  // Track body portals (drop overlays, popovers, sidebar menus) without
  // observing #root subtrees.
  bodyObserver.observe(document.body, { childList: true });
  dockObserver.observe(dock, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['aria-expanded', 'aria-haspopup', 'data-workbench-picker', 'hidden'],
  });
  syncOverlayObservers();
  update();
  return () => {
    revision++;
    stopSidebar();
    bodyObserver.disconnect();
    dockObserver.disconnect();
    portalAttrObserver.disconnect();
    observedOverlays.clear();
  };
}
