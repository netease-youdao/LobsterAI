import { type RefObject, useLayoutEffect, useState } from 'react';

import { defaultConfig, ShortcutAction } from '@/config';
import { configService } from '@/services/config';
import { dshHostService } from '@/services/dshHost';
import { parseShortcut } from '@/services/shortcuts';

import { PreviewAction, type PreviewShortcut } from '../../../shared/dshEngine/workbench';
import { hasVisibleBlockingModal, isElementVisible } from '../cowork/pageFileDrop';
import { useMountedWorkbench } from './WorkbenchCommandContext';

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

// Native child views paint over even the highest z-index DOM menu. Temporarily
// uncover the host without navigating or destroying the plugin's web contents.
export function watchComposerMenus(dock: HTMLElement, viewId: string, show: (still: string | null) => void) {
  let covered = false;
  let revision = 0;
  const update = () => {
    // An expanded inline question resizes the transcript. Its disclosure
    // button does not open a popup over the native view.
    const open = Boolean(dock.querySelector(
      '[aria-expanded="true"]:not(.cowork-question-dock *), [data-workbench-picker], [role="menu"]:not([hidden])',
    ) || document.querySelector('body > [data-page-file-drop-overlay]'));
    if (open === covered) return;
    covered = open;
    const current = ++revision;
    void dshHostService.workbench.coverPreview(viewId, open).then(still => {
      if (current === revision) show(still);
    }).catch(() => {
      if (current === revision) show(null);
    });
  };
  const observer = new MutationObserver(update);
  // The page-wide file drop prompt is a portal, outside the composer.
  observer.observe(document.body, { childList: true });
  observer.observe(dock, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded', 'data-workbench-picker', 'hidden'],
  });
  update();
  return () => {
    revision++;
    observer.disconnect();
  };
}
