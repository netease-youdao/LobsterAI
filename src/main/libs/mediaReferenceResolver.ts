import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ArtifactPreviewProtocol } from '../../shared/artifactPreview/constants';
import { type ImageDimensions, sniffImageMimeType } from '../../shared/cowork/imageAttachments';
import {
  ImageProcessingOperation,
  MEDIA_REFERENCE_MEDIA_MAX_BYTES,
  MediaReferenceNormalizationAction,
  MediaReferenceRole,
  MediaReferenceSourceKind,
} from '../../shared/media/constants';
import {
  allocateReferenceImageBudgets,
  MediaReferenceError,
  MediaReferenceErrorCode,
  type MediaReferenceImageCodec,
  type MediaReferenceInputConstraints,
  normalizeMediaReferenceImage,
  parseModelImageConstraints,
} from './mediaReferenceNormalizer';

const MEDIA_MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

const REFERENCE_FAILURE_PATTERN = /参考素材|参考图|无法读取|reference|too large|过大|size limit/i;

export const MEDIA_REFERENCE_AGENT_GUIDANCE =
  'Note for assistant: LobsterAI already normalizes reference images automatically before submission. '
  + 'Do not run shell commands or scripts to inspect, copy, or recompress files in LobsterAI\'s private image-editing directory. '
  + 'Report the error clearly to the user and let them retry from the editor or choose another source image.';

export const MEDIA_IMAGE_EDIT_ALREADY_FAILED_MESSAGE =
  'This image edit already failed in the current turn. Do not bypass the editor by running shell scripts or retrying with a recompressed copy; '
  + 'explain the failure to the user so they can retry from the image editor or select another source image.';

export function buildMediaReferenceFailureGuidance(options: {
  errorMessage?: string;
  isImageEdit?: boolean;
  isReferenceError?: boolean;
}): string | undefined {
  if (
    options.isImageEdit
    || options.isReferenceError
    || (typeof options.errorMessage === 'string' && REFERENCE_FAILURE_PATTERN.test(options.errorMessage))
  ) {
    return MEDIA_REFERENCE_AGENT_GUIDANCE;
  }
  return undefined;
}

export interface MediaReferenceErrorMessages {
  inputTooLarge: string;
  imageTooSmall: (minSize: number) => string;
  invalidSource: string;
  videoUrlRequired: string;
}

export interface MediaReferenceSummaryItem {
  index: number;
  field: string;
  role: MediaReferenceRole;
  sourceKind: MediaReferenceSourceKind;
  originalMimeType: string;
  finalMimeType: string;
  originalBytes: number;
  finalBytes: number;
  originalDimensions?: ImageDimensions;
  finalDimensions?: ImageDimensions;
  action: MediaReferenceNormalizationAction;
}

export interface ResolveMediaReferencesInput {
  params: Record<string, unknown>;
  selectedModel: string;
  modelCapability?: { parameterSpec?: Record<string, unknown>; pricing?: Record<string, unknown> };
  imageOperation?: string;
  sessionCwd?: string;
  maskPaths?: ReadonlyArray<string>;
  preserveAlphaPaths?: ReadonlyArray<string>;
  codec: MediaReferenceImageCodec;
  resolveLocalFileProtocolPath: (url: string) => string;
  messages: MediaReferenceErrorMessages;
}

export interface ResolveMediaReferencesResult {
  params: Record<string, unknown>;
  resolvedLocalFileBySource: Map<string, string>;
  summary: MediaReferenceSummaryItem[];
}

interface PendingImageSlot {
  field: string;
  sourceKind: typeof MediaReferenceSourceKind.File | typeof MediaReferenceSourceKind.DataUrl;
  localPath?: string;
  mimeType: string;
  bytes: Buffer;
  role: MediaReferenceRole;
  apply: (resolvedValue: string) => void;
}

function translateReferenceError(error: unknown, messages: MediaReferenceErrorMessages): never {
  if (error instanceof MediaReferenceError) {
    switch (error.code) {
      case MediaReferenceErrorCode.InputTooLarge:
        throw new MediaReferenceError(error.code, messages.inputTooLarge);
      case MediaReferenceErrorCode.ImageTooSmall:
        throw new MediaReferenceError(
          error.code,
          messages.imageTooSmall(error.minSize ?? 2),
          { minSize: error.minSize },
        );
      case MediaReferenceErrorCode.VideoUrlRequired:
        throw new MediaReferenceError(error.code, messages.videoUrlRequired);
      case MediaReferenceErrorCode.InvalidSource:
      default:
        throw new MediaReferenceError(error.code, messages.invalidSource);
    }
  }
  throw error;
}

function normalizePathSet(paths?: ReadonlyArray<string>): Set<string> {
  const result = new Set<string>();
  for (const entry of paths ?? []) {
    if (typeof entry === 'string' && entry.trim()) {
      result.add(path.resolve(entry));
    }
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function resolveLocalPath(
  ref: string,
  sessionCwd: string | undefined,
  resolveLocalFileProtocolPath: (url: string) => string,
): string {
  if (ref.startsWith('file://')) return fileURLToPath(ref);
  if (ref.startsWith(`${ArtifactPreviewProtocol.LocalFile}://`)) return resolveLocalFileProtocolPath(ref);
  if (sessionCwd && !path.isAbsolute(ref)) return path.resolve(sessionCwd, ref);
  return path.resolve(ref);
}

function parseImageDataUrl(
  ref: string,
  admissionMaxBytes: number,
  strict: boolean,
): { mimeType: string; bytes: Buffer } | null {
  const commaIndex = ref.indexOf(',');
  if (commaIndex < 0) {
    if (strict) {
      throw new MediaReferenceError(MediaReferenceErrorCode.InvalidSource, 'Invalid image data URL.');
    }
    return null;
  }
  const header = ref.slice(0, commaIndex + 1);
  if (!header.endsWith(';base64,')) {
    if (strict) {
      throw new MediaReferenceError(MediaReferenceErrorCode.InvalidSource, 'Image data URL must be base64 encoded.');
    }
    return null;
  }
  const base64Length = ref.length - (commaIndex + 1);
  if (base64Length > 4 * Math.ceil(admissionMaxBytes / 3)) {
    throw new MediaReferenceError(
      MediaReferenceErrorCode.InputTooLarge,
      'Inline image data URL exceeds the admission byte cap.',
    );
  }
  const mimeMatch = /^data:([^;,]+);base64,$/.exec(header);
  const mimeType = mimeMatch?.[1]?.toLowerCase() ?? 'image/png';
  const bytes = Buffer.from(ref.slice(commaIndex + 1), 'base64');
  return { mimeType, bytes };
}

/**
 * Resolves local file paths and inline image data URLs across all media generation parameter fields,
 * allocates per-image byte budgets against the request total budget, and normalizes images before
 * encoding them into data URLs.
 */
export async function resolveMediaGenerationParamsReferences(
  input: ResolveMediaReferencesInput,
): Promise<ResolveMediaReferencesResult> {
  const constraints: MediaReferenceInputConstraints = parseModelImageConstraints(
    input.selectedModel,
    input.modelCapability,
  );
  const maskPathSet = normalizePathSet(input.maskPaths);
  const preserveAlphaPathSet = normalizePathSet(input.preserveAlphaPaths);
  const resolvedLocalFileBySource = new Map<string, string>();
  const summary: MediaReferenceSummaryItem[] = [];
  const pendingImages: PendingImageSlot[] = [];

  const nextParams: Record<string, unknown> = { ...input.params };
  const strictDataUrl = input.imageOperation === ImageProcessingOperation.EraseWatermark;

  const inspectRef = async (
    ref: string,
    field: string,
    apply: (resolved: string) => void,
  ): Promise<void> => {
    if (!ref) return;
    if (ref.startsWith('http://') || ref.startsWith('https://') || ref.startsWith('oss://')) {
      summary.push({
        index: summary.length,
        field,
        role: MediaReferenceRole.Auto,
        sourceKind: MediaReferenceSourceKind.RemoteUrl,
        originalMimeType: 'remote',
        finalMimeType: 'remote',
        originalBytes: 0,
        finalBytes: 0,
        action: MediaReferenceNormalizationAction.Passthrough,
      });
      return;
    }

    if (ref.startsWith('data:')) {
      if (!ref.startsWith('data:image/')) return;
      const parsed = parseImageDataUrl(ref, constraints.admissionMaxBytes, strictDataUrl);
      if (!parsed) return;
      pendingImages.push({
        field,
        sourceKind: MediaReferenceSourceKind.DataUrl,
        mimeType: parsed.mimeType,
        bytes: parsed.bytes,
        role: MediaReferenceRole.Auto,
        apply,
      });
      return;
    }

    const filePath = resolveLocalPath(ref, input.sessionCwd, input.resolveLocalFileProtocolPath);
    const extensionMime = MEDIA_MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()];
    if (input.selectedModel.toLowerCase().includes('seedance') && extensionMime?.startsWith('video/')) {
      throw new MediaReferenceError(
        MediaReferenceErrorCode.VideoUrlRequired,
        'Seedance requires an accessible HTTP(S) reference video URL.',
      );
    }

    const stat = await fs.stat(filePath);
    const maxFileBytes = extensionMime?.startsWith('image/')
      ? constraints.admissionMaxBytes
      : MEDIA_REFERENCE_MEDIA_MAX_BYTES;
    if (stat.size > maxFileBytes) {
      throw new MediaReferenceError(
        MediaReferenceErrorCode.InputTooLarge,
        `Local media reference exceeds ${maxFileBytes} bytes.`,
      );
    }

    const buf = await fs.readFile(filePath);
    // DSH stores attached images at content-addressed paths without extensions.
    const mime = extensionMime ?? sniffImageMimeType(buf) ?? 'application/octet-stream';
    if (mime.startsWith('image/')) {
      const normalizedFilePath = path.resolve(filePath);
      const role = maskPathSet.has(normalizedFilePath)
        ? MediaReferenceRole.Mask
        : preserveAlphaPathSet.has(normalizedFilePath)
          ? MediaReferenceRole.PreserveAlpha
          : MediaReferenceRole.Auto;
      pendingImages.push({
        field,
        sourceKind: MediaReferenceSourceKind.File,
        localPath: filePath,
        mimeType: mime,
        bytes: buf,
        role,
        apply,
      });
      return;
    }

    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    resolvedLocalFileBySource.set(dataUrl, filePath);
    apply(dataUrl);
  };

  try {
    const inspectStringField = async (name: string): Promise<void> => {
      if (typeof nextParams[name] === 'string') {
        await inspectRef(nextParams[name] as string, name, resolved => {
          nextParams[name] = resolved;
        });
      }
    };

    const inspectStringArrayField = async (name: string): Promise<void> => {
      if (!Array.isArray(nextParams[name])) return;
      const cloned = [...(nextParams[name] as unknown[])];
      nextParams[name] = cloned;
      for (let i = 0; i < cloned.length; i += 1) {
        const entry = cloned[i];
        if (typeof entry !== 'string') continue;
        await inspectRef(entry, `${name}[${i}]`, resolved => {
          cloned[i] = resolved;
        });
      }
    };

    await inspectStringArrayField('images');
    await inspectStringField('firstFrame');
    await inspectStringField('lastFrame');
    await inspectStringArrayField('referenceImages');
    await inspectStringArrayField('videos');

    if (Array.isArray(nextParams.media)) {
      const clonedMedia = [...(nextParams.media as unknown[])];
      nextParams.media = clonedMedia;
      for (let i = 0; i < clonedMedia.length; i += 1) {
        const item = clonedMedia[i];
        if (typeof item === 'string') {
          await inspectRef(item, `media[${i}]`, resolved => {
            clonedMedia[i] = resolved;
          });
          continue;
        }
        if (!isRecord(item)) continue;
        const clonedItem: Record<string, unknown> = { ...item };
        clonedMedia[i] = clonedItem;
        if (typeof clonedItem.url === 'string') {
          await inspectRef(clonedItem.url, `media[${i}].url`, resolved => {
            clonedItem.url = resolved;
          });
        }
        for (const key of ['image_url', 'video_url', 'audio_url'] as const) {
          const nested = clonedItem[key];
          if (isRecord(nested) && typeof nested.url === 'string') {
            const nestedUrl = nested.url;
            const clonedNested = { ...nested };
            clonedItem[key] = clonedNested;
            await inspectRef(nestedUrl, `media[${i}].${key}.url`, resolved => {
              clonedNested.url = resolved;
            });
          }
        }
      }
    }

    const budgets = allocateReferenceImageBudgets(
      pendingImages.map(slot => ({ bytesLength: slot.bytes.length, role: slot.role })),
      constraints,
    );

    for (let i = 0; i < pendingImages.length; i += 1) {
      const slot = pendingImages[i];
      const normalized = normalizeMediaReferenceImage({
        bytes: slot.bytes,
        mimeType: slot.mimeType,
        role: slot.role,
        targetBytes: budgets[i],
        constraints,
        codec: input.codec,
      });
      const dataUrl = `data:${normalized.mimeType};base64,${normalized.bytes.toString('base64')}`;
      if (slot.localPath) {
        resolvedLocalFileBySource.set(dataUrl, slot.localPath);
      }
      slot.apply(dataUrl);
      summary.push({
        index: summary.length,
        field: slot.field,
        role: normalized.role,
        sourceKind: slot.sourceKind,
        originalMimeType: normalized.originalMimeType,
        finalMimeType: normalized.mimeType,
        originalBytes: normalized.originalBytes,
        finalBytes: normalized.finalBytes,
        originalDimensions: normalized.originalDimensions,
        finalDimensions: normalized.finalDimensions,
        action: normalized.action,
      });
    }
  } catch (error) {
    translateReferenceError(error, input.messages);
  }

  return {
    params: nextParams,
    resolvedLocalFileBySource,
    summary,
  };
}
