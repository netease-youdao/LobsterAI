import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  ATTACHMENT_DRAFT_TTL_MS,
  ATTACHMENT_PREVIEW_MAX_DIMENSION,
  ATTACHMENT_PREVIEW_PASSTHROUGH_MAX_BYTES,
  AttachmentIntakeErrorCode,
  DSH_MAX_IMAGE_ATTACHMENT_BYTES,
  DSH_MAX_STAGED_FILE_BYTES,
  DshImageMediaType,
  DshPersistedAttachmentKind,
  inferImageExtensionFromMime,
  inferImageMimeFromPath,
  isDshImageMediaType,
  isImageFilePath,
  isImageMimeType,
  normalizeMimeType,
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import type {
  DshFileAttachmentRef,
  DshImageAttachmentRef,
  DshPersistedAttachmentRef,
  StagedAttachmentDescriptor,
} from '../../../shared/attachments/types';
import {
  type CoworkImageAttachmentPreview,
  readImageDimensions,
  sniffImageMimeType,
} from '../../../shared/cowork/imageAttachments';
import type { DshCommandSubmitAttachment, DshPromptPart } from '../dsh/dshTypertClient';

export interface ImageTransformResult {
  pngBytes?: Buffer;
  previewDataUrl?: string;
  width?: number;
  height?: number;
}

export interface AttachmentImageEncoder {
  /** Generates a compact preview data URL (<= maxDimension px) and/or decodes dimensions. */
  createPreview(bytes: Buffer, mimeType: string, maxDimension: number): ImageTransformResult | null;
  /** Converts non-DSH raster formats (e.g. BMP, TIFF, ICO) into PNG bytes for vision models. */
  convertToPng(bytes: Buffer, mimeType: string): Buffer | null;
}

export interface DshAttachmentUploader {
  uploadSessionImage(params: {
    sessionId: string;
    bytes: Buffer;
    mediaType: DshImageMediaType;
    name?: string;
    signal?: AbortSignal;
  }): Promise<{ receiptId: string; image: DshImageAttachmentRef }>;
  uploadSessionFile(params: {
    sessionId: string;
    bytes: Buffer;
    name?: string;
    signal?: AbortSignal;
  }): Promise<{ receiptId: string; file: DshFileAttachmentRef }>;
}

interface PersistedDraftMeta {
  stageId: string;
  kind: StagedAttachmentKind;
  name: string;
  mimeType: string;
  byteSize: number;
  width?: number;
  height?: number;
  sourceLocalPath?: string;
  previewDataUrl?: string;
  createdAt: number;
}

interface CachedDshUpload {
  dshSessionId: string;
  mode: 'image' | 'file';
  receiptId: string;
  ref: DshPersistedAttachmentRef;
}

interface StagedDraftRecord {
  meta: PersistedDraftMeta;
  cachedUpload?: CachedDshUpload;
}

export interface ResolvedPromptStagedAttachments {
  parts: DshPromptPart[];
  persistedRefs: DshPersistedAttachmentRef[];
  imagePreviews: CoworkImageAttachmentPreview[];
  /** Stage IDs that actually contributed to this prompt (cleaned up once accepted). */
  consumedStageIds: string[];
}

export type StageBytesOutcome =
  | { ok: true; staged: StagedAttachmentDescriptor }
  | { ok: false; errorCode: AttachmentIntakeErrorCode; error: string };

const STAGE_ID_SAFE_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

function sanitizeLeafName(rawName: string | undefined, fallbackMime: string | undefined, isImage: boolean): string {
  const leaf = (rawName ?? '').split(/[\\/]/).pop()?.trim() ?? '';
  const cleaned = leaf
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .trim();
  if (cleaned && cleaned !== '.' && cleaned !== '..') {
    return cleaned;
  }
  if (isImage) {
    return `pasted-image${inferImageExtensionFromMime(fallbackMime)}`;
  }
  return 'attachment';
}

function stripPreviewDataUrl(dataUrl: string): { mimeType: string; base64Data: string } | null {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl.trim());
  if (!match || !match[2]) return null;
  return { mimeType: match[1], base64Data: match[2] };
}

function buildPreviewFromRecord(
  meta: PersistedDraftMeta,
  bytes: Buffer,
  persistedRef: DshPersistedAttachmentRef,
): CoworkImageAttachmentPreview | undefined {
  if (meta.kind !== StagedAttachmentKind.Image) return undefined;
  const parsedPreview = meta.previewDataUrl ? stripPreviewDataUrl(meta.previewDataUrl) : null;
  const attachmentRef = persistedRef.kind === DshPersistedAttachmentKind.Image
    ? {
        attachmentId: persistedRef.attachmentId,
        mediaType: persistedRef.mediaType,
        bytes: persistedRef.bytes,
        width: persistedRef.width,
        height: persistedRef.height,
        ...(persistedRef.name ? { name: persistedRef.name } : {}),
        ...(persistedRef.originalDimensions ? { originalDimensions: persistedRef.originalDimensions } : {}),
      }
    : undefined;
  const fileAttachmentRef = persistedRef.kind === DshPersistedAttachmentKind.File
    ? {
        attachmentId: persistedRef.attachmentId,
        name: persistedRef.name,
        bytes: persistedRef.bytes,
      }
    : undefined;
  if (parsedPreview) {
    return {
      name: meta.name,
      mimeType: parsedPreview.mimeType,
      base64Data: parsedPreview.base64Data,
      originalMimeType: meta.mimeType,
      originalSizeBytes: meta.byteSize,
      ...(meta.sourceLocalPath ? { localPath: meta.sourceLocalPath } : {}),
      ...(attachmentRef ? { dshAttachmentRef: attachmentRef } : {}),
      ...(fileAttachmentRef ? { dshFileAttachmentRef: fileAttachmentRef } : {}),
      isPreview: true,
    };
  }
  if (bytes.byteLength <= ATTACHMENT_PREVIEW_PASSTHROUGH_MAX_BYTES) {
    return {
      name: meta.name,
      mimeType: meta.mimeType,
      base64Data: bytes.toString('base64'),
      originalMimeType: meta.mimeType,
      originalSizeBytes: meta.byteSize,
      ...(meta.sourceLocalPath ? { localPath: meta.sourceLocalPath } : {}),
      ...(attachmentRef ? { dshAttachmentRef: attachmentRef } : {}),
      ...(fileAttachmentRef ? { dshFileAttachmentRef: fileAttachmentRef } : {}),
      isPreview: true,
    };
  }
  return undefined;
}

/**
 * Manages transient pre-submit attachment drafts under `userData/attachment-drafts/`
 * and bridges them onto DSH's native `fileUploads` + `LocalAttachmentStore` pipeline.
 *
 * - Eliminates duplicate `.cowork-temp/attachments/manual/` writes inside user workspaces.
 * - Supports home-page (pre-session) drafts, mid-draft model switches, and transparent
 *   re-upload when a DSH host restart invalidates in-memory `receiptId`s.
 */
export class CoworkAttachmentStageService {
  private readonly records = new Map<string, StagedDraftRecord>();

  constructor(
    private readonly rootDir: string,
    private readonly encoder?: AttachmentImageEncoder,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private binPath(stageId: string): string {
    return path.join(this.rootDir, `${stageId}.bin`);
  }

  private metaPath(stageId: string): string {
    return path.join(this.rootDir, `${stageId}.meta.json`);
  }

  private assertValidStageId(stageId: string): void {
    if (!STAGE_ID_SAFE_PATTERN.test(stageId)) {
      throw new Error(`Invalid staged attachment ID: "${stageId}"`);
    }
  }

  async cleanupExpired(ttlMs = ATTACHMENT_DRAFT_TTL_MS): Promise<number> {
    let entries: string[];
    try {
      entries = await fs.readdir(this.rootDir);
    } catch {
      return 0;
    }
    const cutoff = this.now() - ttlMs;
    let removed = 0;
    for (const entry of entries) {
      const fullPath = path.join(this.rootDir, entry);
      try {
        const stat = await fs.stat(fullPath);
        if (stat.mtimeMs < cutoff) {
          await fs.unlink(fullPath).catch((): void => {});
          removed += 1;
        }
      } catch {
        // Ignore racing deletions.
      }
    }
    return removed;
  }

  async stageBytes(input: {
    bytes: Buffer;
    fileName?: string;
    mimeType?: string;
    isImage?: boolean;
    sourceLocalPath?: string;
  }): Promise<StageBytesOutcome> {
    const { bytes } = input;
    if (!bytes || bytes.byteLength === 0) {
      return {
        ok: false,
        errorCode: AttachmentIntakeErrorCode.Empty,
        error: 'Attachment is empty',
      };
    }

    const sniffed = sniffImageMimeType(bytes);
    const declaredMime = normalizeMimeType(input.mimeType)
      || inferImageMimeFromPath(input.fileName)
      || inferImageMimeFromPath(input.sourceLocalPath);
    const resolvedMime = sniffed ?? (declaredMime || 'application/octet-stream');
    const isImage = Boolean(
      input.isImage
      || sniffed
      || isImageMimeType(resolvedMime)
      || isImageFilePath(input.fileName)
      || isImageFilePath(input.sourceLocalPath),
    );
    const kind = isImage ? StagedAttachmentKind.Image : StagedAttachmentKind.File;
    const maxBytes = isImage ? DSH_MAX_IMAGE_ATTACHMENT_BYTES : DSH_MAX_STAGED_FILE_BYTES;
    if (bytes.byteLength > maxBytes) {
      return {
        ok: false,
        errorCode: AttachmentIntakeErrorCode.TooLarge,
        error: `Attachment exceeds the ${Math.floor(maxBytes / (1024 * 1024))}MB limit`,
      };
    }

    const name = sanitizeLeafName(input.fileName, resolvedMime, isImage);
    const stageId = randomUUID();
    let width: number | undefined;
    let height: number | undefined;
    let previewDataUrl: string | undefined;

    if (isImage) {
      const dims = readImageDimensions(bytes);
      if (dims) {
        width = dims.width;
        height = dims.height;
      }
      if (this.encoder) {
        try {
          const transformed = this.encoder.createPreview(bytes, resolvedMime, ATTACHMENT_PREVIEW_MAX_DIMENSION);
          if (transformed?.previewDataUrl) {
            previewDataUrl = transformed.previewDataUrl;
          }
          if (!width && transformed?.width && transformed?.height) {
            width = transformed.width;
            height = transformed.height;
          }
        } catch {
          // Preview generation failure is non-fatal; fall back for small displayable images below.
        }
      }
      if (
        !previewDataUrl
        && bytes.byteLength <= ATTACHMENT_PREVIEW_PASSTHROUGH_MAX_BYTES
        && isImageMimeType(resolvedMime)
      ) {
        previewDataUrl = `data:${resolvedMime};base64,${bytes.toString('base64')}`;
      }
    }

    const meta: PersistedDraftMeta = {
      stageId,
      kind,
      name,
      mimeType: resolvedMime,
      byteSize: bytes.byteLength,
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      ...(input.sourceLocalPath ? { sourceLocalPath: input.sourceLocalPath } : {}),
      ...(previewDataUrl ? { previewDataUrl } : {}),
      createdAt: this.now(),
    };

    try {
      await fs.mkdir(this.rootDir, { recursive: true });
      await fs.writeFile(this.binPath(stageId), bytes, { mode: 0o600 });
      await fs.writeFile(this.metaPath(stageId), JSON.stringify(meta), { mode: 0o600 });
    } catch (error) {
      return {
        ok: false,
        errorCode: AttachmentIntakeErrorCode.StageFailed,
        error: error instanceof Error ? error.message : 'Failed to stage attachment on disk',
      };
    }

    this.records.set(stageId, { meta });
    return {
      ok: true,
      staged: {
        stageId: meta.stageId,
        kind: meta.kind,
        name: meta.name,
        mimeType: meta.mimeType,
        byteSize: meta.byteSize,
        ...(meta.previewDataUrl ? { previewDataUrl: meta.previewDataUrl } : {}),
        ...(meta.width ? { width: meta.width } : {}),
        ...(meta.height ? { height: meta.height } : {}),
        ...(meta.sourceLocalPath ? { sourceLocalPath: meta.sourceLocalPath } : {}),
      },
    };
  }

  private async loadRecord(stageId: string): Promise<{ record: StagedDraftRecord; bytes: Buffer } | null> {
    if (!STAGE_ID_SAFE_PATTERN.test(stageId)) return null;
    let record = this.records.get(stageId);
    if (!record) {
      try {
        const rawMeta = await fs.readFile(this.metaPath(stageId), 'utf8');
        const meta = JSON.parse(rawMeta) as PersistedDraftMeta;
        if (!meta || meta.stageId !== stageId) return null;
        record = { meta };
        this.records.set(stageId, record);
      } catch {
        return null;
      }
    }
    try {
      const bytes = await fs.readFile(this.binPath(stageId));
      return { record, bytes };
    } catch {
      this.records.delete(stageId);
      return null;
    }
  }

  async readStaged(stageId: string): Promise<{ meta: StagedAttachmentDescriptor; bytes: Buffer } | null> {
    const loaded = await this.loadRecord(stageId);
    if (!loaded) return null;
    const { meta } = loaded.record;
    return {
      meta: {
        stageId: meta.stageId,
        kind: meta.kind,
        name: meta.name,
        mimeType: meta.mimeType,
        byteSize: meta.byteSize,
        ...(meta.previewDataUrl ? { previewDataUrl: meta.previewDataUrl } : {}),
        ...(meta.width ? { width: meta.width } : {}),
        ...(meta.height ? { height: meta.height } : {}),
        ...(meta.sourceLocalPath ? { sourceLocalPath: meta.sourceLocalPath } : {}),
      },
      bytes: loaded.bytes,
    };
  }

  async discard(stageId: string): Promise<void> {
    if (!STAGE_ID_SAFE_PATTERN.test(stageId)) return;
    this.records.delete(stageId);
    await Promise.all([
      fs.unlink(this.binPath(stageId)).catch((): void => {}),
      fs.unlink(this.metaPath(stageId)).catch((): void => {}),
    ]);
  }

  async discardMany(stageIds: readonly string[]): Promise<void> {
    await Promise.all(stageIds.map(id => this.discard(id)));
  }

  invalidateReceipts(dshSessionId?: string): void {
    for (const record of this.records.values()) {
      if (!record.cachedUpload) continue;
      if (!dshSessionId || record.cachedUpload.dshSessionId === dshSessionId) {
        record.cachedUpload = undefined;
      }
    }
  }

  /**
   * Optional eager background upload when an active ordinary `dshSessionId` already
   * exists at paste/pick time. Non-fatal on error because submit-time resolution
   * always guarantees upload and retry.
   */
  async preUploadForSession(params: {
    stageId: string;
    dshSessionId: string;
    uploader: DshAttachmentUploader;
    signal?: AbortSignal;
  }): Promise<void> {
    try {
      await this.resolveSingleForSession({
        stageId: params.stageId,
        dshSessionId: params.dshSessionId,
        useImageInput: true,
        isSubagent: false,
        forceReupload: false,
        uploader: params.uploader,
        signal: params.signal,
      });
    } catch {
      // Non-fatal: submit-time resolution will retry with the final session & model.
    }
  }

  private prepareVisionImagePayload(
    bytes: Buffer,
    mimeType: string,
  ): { bytes: Buffer; mediaType: DshImageMediaType } | null {
    const sniffed = sniffImageMimeType(bytes);
    if (sniffed && isDshImageMediaType(sniffed)) {
      return { bytes, mediaType: sniffed };
    }
    if (isDshImageMediaType(mimeType)) {
      return { bytes, mediaType: mimeType };
    }
    // Non-DSH raster formats (e.g. BMP, TIFF, ICO) are converted to PNG when supported.
    if (normalizeMimeType(mimeType) !== 'image/svg+xml' && this.encoder) {
      try {
        const converted = this.encoder.convertToPng(bytes, mimeType);
        if (converted && converted.byteLength > 0) {
          return { bytes: converted, mediaType: DshImageMediaType.Png };
        }
      } catch {
        // Fall through to verbatim file upload.
      }
    }
    return null;
  }

  private async resolveSingleForSession(params: {
    stageId: string;
    dshSessionId: string;
    useImageInput: boolean;
    isSubagent: boolean;
    forceReupload: boolean;
    uploader: DshAttachmentUploader;
    signal?: AbortSignal;
  }): Promise<{
    part: DshPromptPart;
    persistedRef?: DshPersistedAttachmentRef;
    preview?: CoworkImageAttachmentPreview;
  } | null> {
    this.assertValidStageId(params.stageId);
    const loaded = await this.loadRecord(params.stageId);
    if (!loaded) {
      throw new Error(`Staged attachment "${params.stageId}" is no longer available. Please re-attach it.`);
    }
    const { record, bytes } = loaded;
    const { meta } = record;

    const visionPayload = meta.kind === StagedAttachmentKind.Image && params.useImageInput
      ? this.prepareVisionImagePayload(bytes, meta.mimeType)
      : null;

    if (visionPayload) {
      if (params.isSubagent) {
        return {
          part: {
            type: 'image',
            mediaType: visionPayload.mediaType,
            data: visionPayload.bytes.toString('base64'),
          },
        };
      }
      const cached = record.cachedUpload;
      if (
        !params.forceReupload
        && cached
        && cached.dshSessionId === params.dshSessionId
        && cached.mode === 'image'
      ) {
        return {
          part: { type: 'file', receiptId: cached.receiptId },
          persistedRef: cached.ref,
          preview: buildPreviewFromRecord(meta, visionPayload.bytes, cached.ref),
        };
      }
      const uploaded = await params.uploader.uploadSessionImage({
        sessionId: params.dshSessionId,
        bytes: visionPayload.bytes,
        mediaType: visionPayload.mediaType,
        name: meta.name,
        signal: params.signal,
      });
      const persistedRef: DshPersistedAttachmentRef = {
        kind: DshPersistedAttachmentKind.Image,
        ...uploaded.image,
      };
      record.cachedUpload = {
        dshSessionId: params.dshSessionId,
        mode: 'image',
        receiptId: uploaded.receiptId,
        ref: persistedRef,
      };
      return {
        part: { type: 'file', receiptId: uploaded.receiptId },
        persistedRef,
        preview: buildPreviewFromRecord(meta, visionPayload.bytes, persistedRef),
      };
    }

    if (params.isSubagent) {
      return null;
    }

    // Keep generic files, unsupported image formats and older hosts' fallback verbatim.
    const cached = record.cachedUpload;
    if (
      !params.forceReupload
      && cached
      && cached.dshSessionId === params.dshSessionId
      && cached.mode === 'file'
    ) {
      return {
        part: { type: 'file', receiptId: cached.receiptId },
        persistedRef: cached.ref,
        preview: buildPreviewFromRecord(meta, bytes, cached.ref),
      };
    }

    const uploaded = await params.uploader.uploadSessionFile({
      sessionId: params.dshSessionId,
      bytes,
      name: meta.name,
      signal: params.signal,
    });
    const persistedRef: DshPersistedAttachmentRef = {
      kind: DshPersistedAttachmentKind.File,
      ...uploaded.file,
      ...(meta.kind === StagedAttachmentKind.Image
        ? { originalIsImage: true }
        : { sourceLocalPath: meta.sourceLocalPath }),
    };
    record.cachedUpload = {
      dshSessionId: params.dshSessionId,
      mode: 'file',
      receiptId: uploaded.receiptId,
      ref: persistedRef,
    };
    return {
      part: { type: 'file', receiptId: uploaded.receiptId },
      persistedRef,
      preview: buildPreviewFromRecord(meta, bytes, persistedRef),
    };
  }

  async resolveForDshPrompt(
    stageIds: readonly string[],
    options: {
      dshSessionId: string;
      useImageInput: boolean;
      fileOnlyStageIds?: ReadonlySet<string>;
      isSubagent?: boolean;
      forceReupload?: boolean;
      uploader: DshAttachmentUploader;
      signal?: AbortSignal;
    },
  ): Promise<ResolvedPromptStagedAttachments> {
    const parts: DshPromptPart[] = [];
    const persistedRefs: DshPersistedAttachmentRef[] = [];
    const imagePreviews: CoworkImageAttachmentPreview[] = [];
    const consumedStageIds: string[] = [];

    for (const stageId of stageIds) {
      const resolved = await this.resolveSingleForSession({
        stageId,
        dshSessionId: options.dshSessionId,
        useImageInput: options.useImageInput && !options.fileOnlyStageIds?.has(stageId),
        isSubagent: Boolean(options.isSubagent),
        forceReupload: Boolean(options.forceReupload),
        uploader: options.uploader,
        signal: options.signal,
      });
      if (!resolved) continue;
      parts.push(resolved.part);
      consumedStageIds.push(stageId);
      if (resolved.persistedRef) {
        persistedRefs.push(resolved.persistedRef);
      }
      if (resolved.preview) {
        imagePreviews.push(resolved.preview);
      }
    }

    return { parts, persistedRefs, imagePreviews, consumedStageIds };
  }

  /**
   * Serializes staged attachments for DSH `/goal` and slash commands:
   * DSH `commands/execute` accepts inline images and file-upload receipts for generic files.
   */
  async resolveForDshCommand(
    stageIds: readonly string[],
    options: {
      dshSessionId: string;
      uploader: DshAttachmentUploader;
      signal?: AbortSignal;
    },
  ): Promise<{ attachments: DshCommandSubmitAttachment[]; consumedStageIds: string[] }> {
    const attachments: DshCommandSubmitAttachment[] = [];
    const consumedStageIds: string[] = [];

    for (const stageId of stageIds) {
      this.assertValidStageId(stageId);
      const loaded = await this.loadRecord(stageId);
      if (!loaded) {
        throw new Error(`Staged attachment "${stageId}" is no longer available. Please re-attach it.`);
      }
      const { meta } = loaded.record;
      const visionPayload = meta.kind === StagedAttachmentKind.Image
        ? this.prepareVisionImagePayload(loaded.bytes, meta.mimeType)
        : null;
      if (visionPayload) {
        attachments.push({
          type: 'image',
          mediaType: visionPayload.mediaType,
          data: visionPayload.bytes.toString('base64'),
          name: meta.name,
        });
        consumedStageIds.push(stageId);
        continue;
      }
      const uploaded = await options.uploader.uploadSessionFile({
        sessionId: options.dshSessionId,
        bytes: loaded.bytes,
        name: meta.name,
        signal: options.signal,
      });
      attachments.push({
        type: 'file',
        receiptId: uploaded.receiptId,
      });
      consumedStageIds.push(stageId);
    }

    return { attachments, consumedStageIds };
  }
}
