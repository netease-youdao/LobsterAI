import type { Artifact } from './Artifacts';

const imageExtension = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

export function replacesImagePlaceholder(previous: Artifact, published: Artifact): boolean {
  if (!published.artifactId || published.artifactId !== previous.artifactId ||
      published.availability !== 'ready' || !published.name || !imageExtension.test(published.name)) return false;
  if (previous.name && previous.name !== published.name) return false;
  if (previous.artifactVersion && previous.artifactVersion !== published.artifactVersion) return false;
  if (previous.referenceMode === 'pinned' && !previous.artifactVersion) return false;
  if (previous.availability === 'ready') return !!previous.replyMessageIds && !published.replyMessageIds;
  return (previous.availability === 'desktop_only' || previous.availability === 'pending') &&
    ['', 'upload_pending', 'sync_pending'].includes((previous.reason ?? '').trim().toLowerCase());
}

// Only compare names with files in this reply. Paths in model output never grant file access.
export function generatedImageNames(files: Artifact[]): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    if (file.artifactId && file.name && imageExtension.test(file.name)) {
      names.add(file.name);
    }
  }
  return names;
}

function imagePathName(raw: string): string {
  let path = raw.trim().replace(/^`(.*)`$/, '$1').replace(/^file:\/\//, '');
  try { path = decodeURIComponent(path); } catch { /* A literal percent sign is valid in a file name. */ }
  path = path.replace(/\\/g, '/');
  return /^(?:[a-z]:)?\//i.test(path) ? path.slice(path.lastIndexOf('/') + 1) : '';
}

export function isImageDeliveryNotice(text: string, names: Set<string>): boolean {
  const link = text.trim().match(/^\[([^\]\n]+)\]\((file:\/\/[^\n()]+)\)$/);
  return !!link && names.has(link[1]) && imagePathName(link[2]) === link[1];
}

export function withoutImageMediaLines(text: string, names: Set<string>): string {
  if (!text.includes('MEDIA:')) return text;
  let fence = '';
  return text.split('\n').filter(line => {
    const trimmed = line.trim();
    const marker = trimmed.match(/^(?:`{3,}|~{3,})/)?.[0];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && trimmed === marker) fence = '';
      return true;
    }
    if (fence || line.startsWith('    ') || line.startsWith('\t') || !trimmed.startsWith('MEDIA:')) return true;
    return !names.has(imagePathName(trimmed.slice(6)));
  }).join('\n');
}
