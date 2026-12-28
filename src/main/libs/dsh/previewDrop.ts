import { DSH_MAX_AUTO_STAGE_FILE_BYTES, isProtectedMacOsContainerPath } from '../../../shared/attachments/constants';
import type { PreviewDroppedFile } from '../../../shared/dshEngine/workbench';

// Called only by the isolated preload, on the same input event turn as the
// trusted drop. A File cannot itself cross Electron IPC. Keep regular files
// and directories as native paths. Virtual files and protected containers
// need the transient Chromium read grant before the event returns.
export function readPreviewDrop(files: FileList, pathFor: (file: File) => string): Promise<PreviewDroppedFile[]> {
  let remaining = DSH_MAX_AUTO_STAGE_FILE_BYTES;
  return Promise.all(Array.from(files, async file => {
    let path = '';
    try { path = pathFor(file); } catch { /* Virtual files can still supply bytes. */ }
    const entry: PreviewDroppedFile = { path, name: file.name, type: file.type };
    if ((!path || isProtectedMacOsContainerPath(path)) && file.size <= remaining) {
      remaining -= file.size;
      entry.bytes = await file.arrayBuffer().catch((): undefined => undefined);
    }
    return entry;
  }));
}

export function validPreviewDrop(files: unknown, absolute: (path: string) => boolean): files is PreviewDroppedFile[] {
  if (!Array.isArray(files) || !files.length) return false;
  let remaining = DSH_MAX_AUTO_STAGE_FILE_BYTES;
  return files.every(item => {
    if (!item || typeof item !== 'object') return false;
    const { path, name, type, bytes } = item;
    if (typeof path !== 'string' || path.includes('\0') || (path && !absolute(path))
      || typeof name !== 'string' || !name || name.includes('\0') || typeof type !== 'string') return false;
    if (bytes === undefined) return true;
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > remaining) return false;
    remaining -= bytes.byteLength;
    return true;
  });
}
