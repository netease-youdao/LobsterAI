import { declaredArtifactFiles } from '../artifactPreview/declaredFiles';
import { isConversationArtifactFileName } from '../artifactPreview/displayPolicy';

// Share the desktop delivery policy. Previewing a file in the library does
// not automatically make it a deliverable (for example, helper scripts).
export function workbenchDocumentFormat(file: string) {
  if (!isConversationArtifactFileName(file)) return undefined;
  return file.slice(file.lastIndexOf('.') + 1).toLowerCase();
}

// Markdown destinations are encoded. DSH button titles are already decoded
// and must never be passed through this function a second time.
export function workbenchDocumentPath(href: string): string | null {
  if (!href || href.length > 16_384 || /[?#]|%2f|%5c/iu.test(href)) return null;
  const localUrl = /^file:\/\/(?:localhost)?(?=\/)/iu;
  let file: string;
  try {
    file = decodeURIComponent(href.replace(localUrl, ''));
  } catch {
    return null;
  }
  if (localUrl.test(href)) file = file.replace(/^\/([a-z]:\/)/iu, '$1');
  if (file.length > 4096 || /^(?:[\\/]{2}|(?![a-z]:[\\/])[a-z][a-z0-9+.-]*:)/iu.test(file)
    || /[\u0000-\u001f\u007f]/u.test(file) || file.split(/[\\/]/u).includes('..')) return null;
  return workbenchDocumentFormat(file) ? file : null;
}

// The turn-tail slot receives the original closing text, including the
// author's percent escapes. Parse only visible links, never code examples.
export function workbenchDocumentLinks(content: unknown) {
  if (typeof content !== 'string' || content.length > 65_536 || !content.includes('](')) return [];
  return declaredArtifactFiles(content, undefined,
    (target, markdown) => markdown ? workbenchDocumentPath(target) : null, true,
  ).map(({ filePath }) => ({
    path: filePath,
    name: filePath.split(/[\\/]/u).pop(),
    format: workbenchDocumentFormat(filePath),
  }));
}
