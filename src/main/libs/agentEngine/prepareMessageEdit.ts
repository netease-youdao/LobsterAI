import fs from 'node:fs/promises';

import {
  DshPersistedAttachmentKind,
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import type {
  CoworkStagedAttachmentInput,
  DshFileAttachmentRef,
  DshImageAttachmentRef,
} from '../../../shared/attachments/types';
import {
  COWORK_IMAGE_ATTACHMENT_MAX_BYTES,
  COWORK_IMAGE_ATTACHMENT_MODEL_MAX_BYTES,
  COWORK_IMAGE_ATTACHMENT_PREVIEW_FALLBACK_MAX_BYTES,
  type CoworkImageAttachmentPayload,
  type CoworkImageAttachmentPreview,
  isBrowserAnnotationTransportImage,
  isStoredOriginalImagePreview,
  sniffImageMimeType,
} from '../../../shared/cowork/imageAttachments';
import type { CoworkMessageEditRequest } from '../../../shared/cowork/messageEdit';
import type { ImageEditRequest } from '../../../shared/imageEditing/types';
import type { CoworkMessage } from '../../coworkStore';
import { t } from '../../i18n';
import {
  filterMediaReferencesByPrompt,
  type PersistedMediaReference,
  rebuildLegacyImageEditReferences,
  restoreMediaReferences,
} from './messageEditMedia';
import type { CoworkContinueOptions, CoworkMediaAttachmentRef } from './types';

export interface PrepareMessageEditDeps {
  /** Looks up a staged image-edit request; undefined once it no longer exists. */
  resolveImageEdit?: (sessionId: string, requestId: string) => ImageEditRequest | undefined;
  /** Re-encodes an original above the per-image model limit. */
  fitImage?: (bytes: Buffer, maxBytes: number) => { bytes: Buffer; mimeType: string };
  /** Reads a persisted DSH ImageAttachmentRef from `DSH_HOME/attachments/v1/`. */
  readDurableImage?: (
    sessionId: string,
    ref: DshImageAttachmentRef,
  ) => Promise<{ data?: string; mediaType?: string } | null>;
  /** Reads a persisted verbatim DSH FileAttachmentRef from `DSH_HOME/attachments/v1/files/`. */
  readDurableFile?: (ref: DshFileAttachmentRef) => Promise<Buffer | null>;
  /** Re-stages restored durable bytes into `CoworkAttachmentStageService` for DSH `fileUploads`. */
  stageRestoredBytes?: (input: {
    bytes: Buffer;
    fileName: string;
    mimeType?: string;
    isImage: boolean;
    sourceLocalPath?: string;
  }) => Promise<CoworkStagedAttachmentInput | null>;
  /** Reports whether the edit can be prepared, without loading attachment bytes. */
  validateOnly?: boolean;
}

type StoredImage = CoworkImageAttachmentPayload | CoworkImageAttachmentPreview;

type RestoredImageAttachment =
  | { kind: 'inline'; payload: CoworkImageAttachmentPayload }
  | { kind: 'staged'; staged: CoworkStagedAttachmentInput; referencePayload: CoworkImageAttachmentPayload };

async function restoreAttachment(
  image: StoredImage,
  sessionId: string,
  deps: PrepareMessageEditDeps,
): Promise<RestoredImageAttachment> {
  if (!('isPreview' in image && image.isPreview)) {
    return { kind: 'inline', payload: { ...image } };
  }
  const storedOriginal = isStoredOriginalImagePreview(image);
  const identity = {
    name: image.name,
    ...(image.localPath ? { localPath: image.localPath } : {}),
    ...(image.retainedOriginalPath ? { retainedOriginalPath: image.retainedOriginalPath } : {}),
    ...(image.role ? { role: image.role } : {}),
  };
  const stored = { ...identity, mimeType: image.originalMimeType, base64Data: image.base64Data };

  // Prefer DSH durable attachment reference first so editing never breaks when
  // an original file was moved, deleted, or lived inside a macOS sandbox container.
  if (image.dshAttachmentRef && deps.readDurableImage) {
    if (deps.validateOnly) {
      return { kind: 'inline', payload: stored };
    }
    try {
      const durable = await deps.readDurableImage(sessionId, image.dshAttachmentRef);
      if (durable?.data) {
        const durableBytes = Buffer.from(durable.data, 'base64');
        const mimeType = durable.mediaType || image.dshAttachmentRef.mediaType || image.originalMimeType;
        if (deps.stageRestoredBytes && !isBrowserAnnotationTransportImage(image)) {
          const staged = await deps.stageRestoredBytes({
            bytes: durableBytes,
            fileName: image.name,
            mimeType,
            isImage: true,
            sourceLocalPath: image.localPath,
          });
          if (staged) {
            return {
              kind: 'staged',
              staged,
              referencePayload: { ...identity, mimeType, base64Data: durable.data },
            };
          }
        }
        return {
          kind: 'inline',
          payload: {
            ...identity,
            mimeType,
            base64Data: durable.data,
            ...(durableBytes.byteLength > COWORK_IMAGE_ATTACHMENT_PREVIEW_FALLBACK_MAX_BYTES
              ? { previewMimeType: image.mimeType, previewBase64Data: image.base64Data }
              : {}),
          },
        };
      }
    } catch {
      // Fall through to verbatim file or legacy localPath / retainedOriginalPath restoration.
    }
  }

  if (image.dshFileAttachmentRef && deps.readDurableFile) {
    if (deps.validateOnly) {
      return { kind: 'inline', payload: stored };
    }
    try {
      const durableBytes = await deps.readDurableFile(image.dshFileAttachmentRef);
      if (durableBytes) {
        const mimeType = sniffImageMimeType(durableBytes) ?? image.originalMimeType;
        if (deps.stageRestoredBytes && !isBrowserAnnotationTransportImage(image)) {
          const staged = await deps.stageRestoredBytes({
            bytes: durableBytes,
            fileName: image.name,
            mimeType,
            isImage: true,
            sourceLocalPath: image.localPath,
          });
          if (staged) {
            return {
              kind: 'staged',
              staged,
              referencePayload: { ...identity, mimeType, base64Data: durableBytes.toString('base64') },
            };
          }
        }
        return {
          kind: 'inline',
          payload: {
            ...identity,
            mimeType,
            base64Data: durableBytes.toString('base64'),
            ...(durableBytes.byteLength > COWORK_IMAGE_ATTACHMENT_PREVIEW_FALLBACK_MAX_BYTES
              ? { previewMimeType: image.mimeType, previewBase64Data: image.base64Data }
              : {}),
          },
        };
      }
    } catch {
      // Fall through to legacy localPath / retainedOriginalPath restoration.
    }
  }

  const sourcePath = image.localPath ?? image.retainedOriginalPath;
  let bytes: Buffer | undefined;
  if (sourcePath) {
    try {
      const stat = await fs.stat(sourcePath);
      if (!stat.isFile() || stat.size > COWORK_IMAGE_ATTACHMENT_MAX_BYTES) throw new Error('Attachment is unavailable.');
      if (deps.validateOnly) return { kind: 'inline', payload: stored };
      bytes = await fs.readFile(sourcePath);
    } catch {
      // A small image is stored whole on the message, so a missing file loses nothing.
      if (!storedOriginal) throw new Error(t('coworkEditMissingAttachment'));
    }
  }
  if (!bytes) {
    // Never substitute a thumbnail for the original.
    if (!storedOriginal) throw new Error(t('coworkEditMissingAttachment'));
    return { kind: 'inline', payload: stored };
  }
  let mimeType = sniffImageMimeType(bytes) ?? image.originalMimeType;
  if (bytes.length > COWORK_IMAGE_ATTACHMENT_MODEL_MAX_BYTES) {
    try {
      if (!deps.fitImage) throw new Error('No image re-encoder is available.');
      ({ bytes, mimeType } = deps.fitImage(bytes, COWORK_IMAGE_ATTACHMENT_MODEL_MAX_BYTES));
    } catch (error) {
      console.warn('[CoworkEdit] could not fit an original image within the model limit:', error);
      throw new Error(t('coworkEditImageTooLarge'));
    }
  }
  return {
    kind: 'inline',
    payload: {
      ...identity,
      mimeType,
      base64Data: bytes.toString('base64'),
      // The resent message needs its thumbnail again; large originals are never stored whole.
      ...(bytes.length > COWORK_IMAGE_ATTACHMENT_PREVIEW_FALLBACK_MAX_BYTES
        ? { previewMimeType: image.mimeType, previewBase64Data: image.base64Data } : {}),
    },
  };
}

/** Restore attachments before touching either transcript. Never substitute a thumbnail. */
export async function prepareMessageEdit(
  message: CoworkMessage | null,
  request: CoworkMessageEditRequest,
  deps: PrepareMessageEditDeps = {},
): Promise<CoworkContinueOptions> {
  if (!message || message.type !== 'user' || typeof request.prompt !== 'string'
    || !request.sessionId || !request.messageId) throw new Error(t('coworkEditUnsupported'));
  const metadata = message.metadata ?? {};
  if (metadata.goalSetting) throw new Error(t('coworkEditUnsupported'));
  const editContext = metadata.editContext as (Pick<CoworkContinueOptions, 'skillIds' | 'mediaSelection' | 'workflowKind'>
    & { imageAttachmentCount?: number; mediaReferences?: PersistedMediaReference[] }) | undefined;
  const previews = metadata.imageAttachmentPreviews ?? [];
  const originals = metadata.imageAttachments ?? [];
  const images: StoredImage[] = previews.length ? previews : originals;
  if (editContext?.imageAttachmentCount !== undefined && editContext.imageAttachmentCount !== images.length) {
    throw new Error(t('coworkEditUnsupported'));
  }
  const removed = new Set(request.removedImageIndexes ?? []);
  for (const index of removed) {
    if (!Number.isInteger(index) || index < 0 || index >= images.length
      || isBrowserAnnotationTransportImage(images[index])) throw new Error(t('coworkEditUnsupported'));
  }
  const storedReferences = editContext?.mediaReferences;
  // Transport indices belong to browser annotations. Keep their ordering stable.
  if (removed.size && (metadata.browserAnnotations?.length || storedReferences?.length)) {
    throw new Error(t('coworkEditUnsupported'));
  }
  // Image edits sent before edit context was recorded: rebuild the reference
  // from the staged request, or let the user detach every source image so the
  // replacement becomes an ordinary text message.
  let legacyReferences: CoworkMediaAttachmentRef[] | undefined;
  if (metadata.imageEdits?.length && !storedReferences?.length
    && (!images.length || removed.size !== images.length)) {
    const rebuilt = removed.size ? null : rebuildLegacyImageEditReferences({
      originalPrompt: message.content,
      snapshots: metadata.imageEdits,
      images,
      resolveRequest: requestId => deps.resolveImageEdit?.(request.sessionId, requestId),
    });
    if (!rebuilt) throw new Error(t('coworkEditLegacyImageContext'));
    legacyReferences = rebuilt;
  }
  const attachments: CoworkImageAttachmentPayload[] = [];
  const stagedAttachments: CoworkStagedAttachmentInput[] = [];
  const attachmentsByIndex = new Map<number, CoworkImageAttachmentPayload>();
  for (const [index, image] of images.entries()) {
    if (removed.has(index)) continue;
    const restored = await restoreAttachment(image, request.sessionId, deps);
    if (restored.kind === 'staged') {
      stagedAttachments.push(restored.staged);
      attachmentsByIndex.set(index, restored.referencePayload);
    } else {
      attachments.push(restored.payload);
      attachmentsByIndex.set(index, restored.payload);
    }
  }

  // Restore any verbatim DSH file attachments persisted on the message (e.g.
  // virtual dropped files or images uploaded verbatim on text-only models).
  const persistedDshFiles = Array.isArray(metadata.dshAttachments)
    ? metadata.dshAttachments.filter(
      (item): item is Extract<typeof item, { kind: typeof DshPersistedAttachmentKind.File }> => (
        item.kind === DshPersistedAttachmentKind.File
      ),
    )
    : [];
  if (persistedDshFiles.length > 0 && deps.readDurableFile && deps.stageRestoredBytes) {
    let imageFileIndex = 0;
    for (const fileRef of persistedDshFiles) {
      if (fileRef.originalIsImage) {
        const removedThisImage = removed.has(imageFileIndex);
        imageFileIndex += 1;
        // Already handled individually via `images` + `dshFileAttachmentRef` when previews exist.
        if (images.length > 0 || removedThisImage) continue;
      }
      if (deps.validateOnly) continue;
      const fileBytes = await deps.readDurableFile(fileRef);
      if (!fileBytes) throw new Error(t('coworkEditMissingAttachment'));
      const staged = await deps.stageRestoredBytes({
        bytes: fileBytes,
        fileName: fileRef.name,
        isImage: Boolean(fileRef.originalIsImage),
        sourceLocalPath: fileRef.sourceLocalPath,
      });
      if (staged) {
        stagedAttachments.push({
          ...staged,
          kind: fileRef.originalIsImage ? StagedAttachmentKind.Image : StagedAttachmentKind.File,
        });
      }
    }
  }

  if (
    !request.prompt.trim()
    && !attachments.length
    && !stagedAttachments.length
    && !metadata.browserAnnotations?.length
    && !metadata.selectedTextSnippets?.length
    && !metadata.localMediaAttachments?.length
  ) {
    throw new Error(t('coworkEditEmpty'));
  }
  const references = legacyReferences ?? restoreMediaReferences(storedReferences, attachmentsByIndex);
  if (references === null) throw new Error(t('coworkEditMissingAttachment'));
  return {
    skillIds: editContext?.skillIds ?? metadata.skillIds,
    messageSkillIds: metadata.skillIds,
    kitIds: metadata.kitIds,
    kitReferences: metadata.kitReferences,
    resolvedKitCapabilities: metadata.resolvedKitCapabilities,
    imageAttachments: attachments,
    ...(stagedAttachments.length > 0 ? { stagedAttachments } : {}),
    localMediaAttachments: metadata.localMediaAttachments,
    mediaSelection: editContext?.mediaSelection,
    workflowKind: editContext?.workflowKind,
    mediaReferences: filterMediaReferencesByPrompt(references, request.prompt),
    selectedTextSnippets: metadata.selectedTextSnippets,
    browserAnnotations: metadata.browserAnnotations,
  };
}
