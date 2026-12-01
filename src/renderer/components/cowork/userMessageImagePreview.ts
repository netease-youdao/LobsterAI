import { ArtifactPreviewHost, ArtifactPreviewProtocol } from '@shared/artifactPreview/constants';
import type {
  CoworkImageAttachmentPayload,
  CoworkImageAttachmentPreview,
} from '@shared/cowork/imageAttachments';

import type { ImagePreviewSource } from './imagePreviewNavigation';

function normalizeLocalFilePath(filePath: string): string {
  let normalized = filePath.trim();
  const hadFileScheme = /^file:/i.test(normalized);
  if (normalized.startsWith('file:///')) {
    normalized = normalized.slice(7);
  } else if (normalized.startsWith('file://')) {
    normalized = normalized.slice(7);
  } else if (normalized.startsWith('file:/')) {
    normalized = normalized.slice(5);
  }
  if (hadFileScheme) {
    try {
      normalized = decodeURIComponent(normalized);
    } catch {
      // Keep the raw path when it contains a literal percent sequence.
    }
  }
  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }
  return normalized.replace(/\\/g, '/');
}

/**
 * Encodes an absolute local file path into a `localfile://local/...` URL served
 * by the main-process media protocol. Only decodes percent escapes when stripping
 * a `file:` URI so OS filenames containing literal `%20` stay intact.
 */
export function buildOriginalLocalFileUrl(filePath: string, cacheKey?: number): string {
  const normalized = normalizeLocalFilePath(filePath);
  const pathForUrl = normalized.startsWith('/') ? normalized : `/${normalized}`;
  const encoded = pathForUrl.split('/').map(encodeURIComponent).join('/');
  const query = typeof cacheKey === 'number' && Number.isFinite(cacheKey) ? `?v=${cacheKey}` : '';
  return `${ArtifactPreviewProtocol.LocalFile}://${ArtifactPreviewHost.LocalFile}${encoded}${query}`;
}

export type UserMessageImageAttachment = CoworkImageAttachmentPayload | CoworkImageAttachmentPreview;

/** Returns the best on-disk original path for a sent user image attachment, if one exists. */
export function resolveUserMessageImageOriginalPath(image: UserMessageImageAttachment): string | undefined {
  const localPath = image.localPath?.trim();
  if (localPath) return localPath;
  const retainedOriginalPath = image.retainedOriginalPath?.trim();
  if (retainedOriginalPath) return retainedOriginalPath;
  return undefined;
}

/**
 * Resolves the preview source for a user-message image attachment.
 * Prefers the original file on disk (`localPath` or `retainedOriginalPath`) via
 * `localfile://` so clicking a bubble thumbnail opens the full-resolution image,
 * while keeping the inline `data:` preview as both instant gallery thumbnail and
 * automatic fallback if the original file was moved or deleted.
 */
export function resolveUserMessageImagePreviewSource(
  image: UserMessageImageAttachment,
  cacheKey?: number,
): ImagePreviewSource {
  const storedDataUrl = image.base64Data
    ? `data:${image.mimeType};base64,${image.base64Data}`
    : '';
  const originalPath = resolveUserMessageImageOriginalPath(image);

  if (originalPath) {
    return {
      src: buildOriginalLocalFileUrl(originalPath, cacheKey),
      ...(storedDataUrl ? { fallbackSrc: storedDataUrl, thumbSrc: storedDataUrl } : {}),
      localPath: originalPath,
      alt: image.name,
      name: image.name,
    };
  }

  return {
    src: storedDataUrl,
    alt: image.name,
    name: image.name,
  };
}
