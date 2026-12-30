import { type BrowserWindow, ipcMain, type WebContents } from 'electron';

import { MarkdownFileIpc, type SaveMarkdownFileRequest } from '../../shared/artifactPreview/markdownEditing';
import type { LibraryFileAccessPolicy } from '../library/libraryFileAccess';
import { readMarkdownFile, saveMarkdownFile } from '../libs/markdownFileEditing';

const unsafeEditors = new Set<WebContents>();
const observedEditors = new WeakSet<WebContents>();
const unsafeListeners = new Set<(unsafe: boolean) => void>();

export const hasUnsafeMarkdownEdits = (): boolean => unsafeEditors.size > 0;

export const onMarkdownUnsafeEditsChanged = (listener: (unsafe: boolean) => void): (() => void) => {
  unsafeListeners.add(listener);
  return () => { unsafeListeners.delete(listener); };
};

export function registerMarkdownEditingHandlers(
  getMainWindow: () => BrowserWindow | null,
  capture: LibraryFileAccessPolicy['capture'],
  getExtraContents?: () => readonly WebContents[],
): void {
  const notifyIfChanged = (before: boolean) => {
    const after = unsafeEditors.size > 0;
    if (before !== after) {
      for (const listener of unsafeListeners) listener(after);
    }
  };
  ipcMain.handle(MarkdownFileIpc.Read, (_event, filePath: string) => readMarkdownFile(filePath, capture));
  ipcMain.handle(MarkdownFileIpc.Save, (_event, request: SaveMarkdownFileRequest) => saveMarkdownFile(request, capture));
  ipcMain.on(MarkdownFileIpc.SetUnsafeEdits, (event, unsafe: unknown) => {
    if (typeof unsafe !== 'boolean') return;
    const candidates: WebContents[] = [];
    const main = getMainWindow()?.webContents;
    if (main && !main.isDestroyed()) candidates.push(main);
    for (const extra of getExtraContents?.() ?? []) {
      if (extra && !extra.isDestroyed() && !candidates.includes(extra)) candidates.push(extra);
    }
    const owner = candidates.find(candidate => event.sender === candidate && event.senderFrame === candidate.mainFrame);
    if (!owner) return;
    if (!observedEditors.has(owner)) {
      observedEditors.add(owner);
      const clear = () => {
        const before = unsafeEditors.size > 0;
        unsafeEditors.delete(owner);
        notifyIfChanged(before);
      };
      owner.once('destroyed', clear);
      owner.on('render-process-gone', clear);
      // Only clear on a committed navigation; beforeunload may cancel a reload.
      owner.on('did-navigate', clear);
    }
    const before = unsafeEditors.size > 0;
    if (unsafe) unsafeEditors.add(owner);
    else unsafeEditors.delete(owner);
    notifyIfChanged(before);
  });
}
