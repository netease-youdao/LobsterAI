import { ArtifactSurfaceSessionAction } from '@shared/dshEngine/artifactSurface';

import { getMarkdownDocument } from './markdownDocument';

interface SurfaceDocument {
  readonly dirty: boolean;
  getSnapshot(): { ready: boolean; needsResolution?: boolean; errorCode?: string };
  subscribe(listener: () => void): () => void;
  setClosePending(pending: boolean): void;
  flush(): Promise<void>;
  resolveConflict(keepMine: boolean): Promise<void>;
}

// The editor registries deduplicate acquisition by canonical path. Observe
// the same buffer as the editor, including edits that already have a draft.
async function getDocument(filePath: string): Promise<SurfaceDocument | undefined> {
  if (/\.(?:md|markdown|mdx)$/i.test(filePath)) return getMarkdownDocument(filePath);
  const result = /\.docx$/i.test(filePath)
    ? await (await import('./office/word/wordEditorSession')).acquireWordEditor(filePath)
    : /\.xlsx$/i.test(filePath)
      ? await (await import('./office/sheet/sheetEditorSession')).acquireSheetEditor(filePath)
      : /\.pptx$/i.test(filePath)
        ? await (await import('./office/slides/slidesEditorSession')).acquireSlidesEditor(filePath)
        : undefined;
  return result?.success ? result.value.document : undefined;
}

export function observeSurfaceDocument(filePath: string, report: (dirty: boolean) => void) {
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  let previous: boolean | undefined;
  void getDocument(filePath).then(document => {
    if (!document || stopped) return;
    const publish = () => {
      const dirty = document.dirty || Boolean(document.getSnapshot().needsResolution);
      if (dirty !== previous) report(dirty);
      previous = dirty;
    };
    unsubscribe = document.subscribe(publish);
    publish();
  }).catch(error => console.warn('[ArtifactSurface] Unable to observe document', error));
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}

export async function settleSurfaceDocument(filePath: string, action: ArtifactSurfaceSessionAction): Promise<boolean> {
  const document = await getDocument(filePath);
  if (!document?.getSnapshot().ready) return false;
  if (action === ArtifactSurfaceSessionAction.Hold) {
    document.setClosePending(true);
    await document.flush(); // Office checkpoints the draft. Markdown already persisted it on edit.
    return true;
  }
  document.setClosePending(false);
  if (action === ArtifactSurfaceSessionAction.Resume) return true;
  if (action === ArtifactSurfaceSessionAction.Discard) await document.resolveConflict(false);
  else if (action === ArtifactSurfaceSessionAction.Close) await document.flush();
  else return false;
  const snapshot = document.getSnapshot();
  return !document.dirty && !snapshot.needsResolution && !snapshot.errorCode;
}
