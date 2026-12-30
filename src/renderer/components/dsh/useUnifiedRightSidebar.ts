import { type BlankDocumentKind } from '@shared/artifactPreview/blankDocument';
import type { CoworkSelectedTextSnippet } from '@shared/cowork/selectedText';
import { ArtifactSurfaceAction } from '@shared/dshEngine/artifactSurface';
import {
  RightSidebarGuideAction,
  type RightSidebarLayoutState,
} from '@shared/dshEngine/rightSidebarSlots';
import { useCallback, useEffect, useRef, useState } from 'react';

import { dshHostService } from '@/services/dshHost';
import { showToast } from '@/utils/localFileActions';

export function computeUnifiedPromptPaddingRight(
  isLegacyPanelOpen: boolean,
  layout?: RightSidebarLayoutState,
): number {
  if (isLegacyPanelOpen || !layout?.expanded || layout.fullscreen) return 0;
  return layout.rightbarWidth > 0 ? Math.round(layout.rightbarWidth) : 0;
}

export interface UnifiedRightSidebarFallbackHandlers {
  onCreateBlankDocument: (kind: BlankDocumentKind) => void;
  onOpenFileList: () => void;
  onOpenBrowser: (url?: string) => void;
  onOpenSideChat: () => void;
  onOpenLocalFile: () => void;
  onToggleInput?: () => void;
  onOpenFilePath: (filePath: string) => void;
  onAddSelectedText?: (snippet: CoworkSelectedTextSnippet) => void;
}

export function useUnifiedRightSidebarFallback(
  sessionId: string | undefined,
  handlers: UnifiedRightSidebarFallbackHandlers,
): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    if (!sessionId) return undefined;
    const stopFallback = dshHostService.workbench.onRightSidebarFallbackAction?.(event => {
      if (event.coworkSessionId !== sessionId) return;
      const current = ref.current;
      switch (event.action) {
        case RightSidebarGuideAction.CreateBlankDocument:
          if (event.blankKind) current.onCreateBlankDocument(event.blankKind);
          break;
        case RightSidebarGuideAction.ToggleInput:
          current.onToggleInput?.();
          break;
        case RightSidebarGuideAction.OpenFiles:
          current.onOpenFileList();
          break;
        case RightSidebarGuideAction.OpenBrowser:
          current.onOpenBrowser();
          break;
        case RightSidebarGuideAction.OpenUrl:
          current.onOpenBrowser(event.url);
          break;
        case RightSidebarGuideAction.OpenSideChat:
          current.onOpenSideChat();
          break;
        case RightSidebarGuideAction.OpenLocalFile:
          current.onOpenLocalFile();
          break;
        case RightSidebarGuideAction.OpenItem:
          if (event.filePath) current.onOpenFilePath(event.filePath);
          break;
        default:
          break;
      }
    });
    const stopSurfaceAction = dshHostService.workbench.onArtifactSurfaceAction?.((targetSessionId, event) => {
      if (targetSessionId !== sessionId) return;
      const current = ref.current;
      switch (event.action) {
        case ArtifactSurfaceAction.Toast:
          if (event.text) showToast(event.text);
          break;
        case ArtifactSurfaceAction.Shortcut:
          if (event.shortcut?.metaKey || event.shortcut?.ctrlKey) {
            document.dispatchEvent(new KeyboardEvent('keydown', {
              ...event.shortcut,
              bubbles: true,
              cancelable: true,
            }));
          }
          break;
        case ArtifactSurfaceAction.AddToChat:
          if (event.snippet) current.onAddSelectedText?.(event.snippet);
          break;
        case ArtifactSurfaceAction.Download:
          if (event.filePath) {
            void window.electron?.dialog?.saveFileCopy?.(event.filePath);
          }
          break;
        default:
          break;
      }
    });
    return () => {
      stopFallback?.();
      stopSurfaceAction?.();
    };
  }, [sessionId]);
}

export function useUnifiedRightSidebarFullscreenInput(isFullscreen: boolean) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setHidden(isFullscreen);
  }, [isFullscreen]);

  const toggle = useCallback(() => {
    setHidden(prev => !prev);
  }, []);

  return {
    isUnifiedFullscreenInputHidden: isFullscreen && hidden,
    toggleUnifiedFullscreenInput: toggle,
  };
}
