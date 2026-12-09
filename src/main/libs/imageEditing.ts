import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { type NativeImage, nativeImage } from 'electron';

import { imageGenerationSize, validImageSize } from '../../shared/imageEditing/geometry';
import { imageEditMessageSnapshot } from '../../shared/imageEditing/messageSnapshot';
import { imageEditPrompt } from '../../shared/imageEditing/prompts';
import {
  IMAGE_EDIT_MAX_BYTES,
  IMAGE_EDIT_MAX_REGIONS,
  IMAGE_EDIT_RATIOS,
  type ImageEditCrop,
  type ImageEditMessageSnapshot,
  ImageEditOperation,
  type ImageEditRequest,
  type ImageEditSnapshotImages,
  type ImageEditStageInput,
  type ImageVersion,
} from '../../shared/imageEditing/types';
import { t } from '../i18n';
import type { LibraryFileAccessPolicy } from '../library/libraryFileAccess';
import { blendErasePatch, eraseCropRect, imageMaskBounds } from './imageEditingErase';
import { imageEditingHeader } from './imageEditingHeader';
import { applyForegroundMatte } from './imageEditingMatte';
import type { PersistedGeneratedImageAsset } from './mediaAssetPersistence';
import { hasTransparentPixels } from './mediaReferenceNormalizer';

interface ImageEditingDependencies {
  directory: string;
  captureFile?: LibraryFileAccessPolicy['capture'];
  captureSession?: (id: string) => () => void;
  getCwd: (sessionId: string) => string | undefined;
  get: <T>(key: string) => T | undefined;
  set: (key: string, value: unknown) => void;
  changed: (version: ImageVersion) => void;
  publish: (version: ImageVersion) => void;
  getMessage?: (sessionId: string, messageId: string) => { type: string; metadata?: Record<string, unknown> } | null;
  saveMessageMetadata?: (sessionId: string, messageId: string, metadata: Record<string, unknown>) => void;
}
const STORE_PREFIX = 'image-editing:';
const IMAGE_EDIT_JPEG_QUALITY = 95;
export class ImageEditResultError extends Error {}
interface ImageEditingSession { versions: ImageVersion[]; requests: ImageEditRequest[] }

function imageHasTransparency(info: { mime: string; image: NativeImage }): boolean {
  return info.mime !== 'image/jpeg' && hasTransparentPixels(info.image.toBitmap());
}

function imageBytes(dataUrl: string): Buffer {
  if (typeof dataUrl !== 'string' || dataUrl.length > IMAGE_EDIT_MAX_BYTES * 1.4) throw new Error(t('imageEditTooLarge'));
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) throw new Error(t('imageEditUnsupported'));
  return Buffer.from(match[2], 'base64');
}

function inspectHeader(bytes: Buffer) {
  if (bytes.length > IMAGE_EDIT_MAX_BYTES) throw new Error(t('imageEditTooLarge'));
  let header: ReturnType<typeof imageEditingHeader>;
  try { header = imageEditingHeader(bytes); } catch { throw new Error(t('imageEditUnsupported')); }
  if (!validImageSize(header.width, header.height)) throw new Error(t('imageEditTooLarge'));
  return header;
}

function inspect(bytes: Buffer) {
  const header = inspectHeader(bytes);
  const image = nativeImage.createFromBuffer(bytes);
  const { width, height } = image.getSize();
  if (image.isEmpty() || !validImageSize(width, height)) throw new Error(t('imageEditTooLarge'));
  return { ...header, image, width, height };
}

/** These edits download the raw model output privately and publish only the result composed from the source. */
export function composesImageEditLocally(operation?: ImageEditOperation): boolean {
  return operation === ImageEditOperation.RemoveBackground || operation === ImageEditOperation.Erase;
}

/** Stores immutable originals, private guide images, and durable version lineage. */
export class ImageEditingService {
  constructor(private readonly deps: ImageEditingDependencies) {}

  private async readFile(filePath: string): Promise<Buffer> {
    const access = this.deps.captureFile?.(filePath);
    const bytes = await fs.readFile(filePath);
    access?.assertAllowed();
    return bytes;
  }

  private session(sessionId: string): ImageEditingSession {
    if (typeof sessionId !== 'string' || !this.deps.getCwd(sessionId)) throw new Error(t('imageEditFailed'));
    return this.deps.get<ImageEditingSession>(STORE_PREFIX + sessionId) ?? { versions: [], requests: [] };
  }

  private record(version: ImageVersion): ImageVersion {
    const state = this.session(version.sessionId);
    const existing = state.versions.find(value => value.id === version.id || (version.requestId && version.taskId
      && value.requestId === version.requestId && value.taskId === version.taskId && value.outputIndex === version.outputIndex));
    if (existing) return existing;
    state.versions.push(version);
    this.deps.set(STORE_PREFIX + version.sessionId, state);
    this.deps.changed(version);
    return version;
  }

  private version(sessionId: string, id: string): ImageVersion {
    const version = this.session(sessionId).versions.find(v => v.id === id);
    if (!version) throw new Error(t('imageEditFailed'));
    return version;
  }

  private async privateFile(sessionId: string, name: string, bytes: Buffer): Promise<string> {
    const current = this.deps.captureSession?.(sessionId);
    const directory = path.join(this.deps.directory, crypto.createHash('sha256').update(sessionId).digest('hex'));
    await fs.mkdir(directory, { recursive: true });
    current?.();
    const filePath = path.join(directory, name);
    await fs.writeFile(filePath, bytes, { flag: 'wx' });
    return filePath;
  }

  async open(input: { sessionId: string; title: string; filePath?: string; dataUrl?: string }) {
    const assertCurrent = this.deps.captureSession?.(input.sessionId);
    const state = this.session(input.sessionId);
    const known = input.filePath && state.versions.find(v => v.filePath === input.filePath);
    if (known) return this.read({ sessionId: input.sessionId, versionId: known.id });
    if (input.filePath) {
      const access = this.deps.captureFile?.(input.filePath);
      const stat = await fs.stat(input.filePath);
      access?.assertAllowed();
      if (stat.size > IMAGE_EDIT_MAX_BYTES) throw new Error(t('imageEditTooLarge'));
    }
    const bytes = input.filePath ? await this.readFile(input.filePath) : imageBytes(input.dataUrl ?? '');
    assertCurrent?.();
    const info = inspect(bytes);
    const id = crypto.createHash('sha256').update(input.sessionId).update(input.filePath ?? '').update(bytes).digest('hex');
    const existing = state.versions.find(v => v.id === id);
    if (existing) return this.read({ sessionId: input.sessionId, versionId: id });
    let filePath: string;
    try { filePath = await this.privateFile(input.sessionId, `${id}.${info.extension}`, bytes); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      filePath = path.join(this.deps.directory, crypto.createHash('sha256').update(input.sessionId).digest('hex'), `${id}.${info.extension}`);
    }
    assertCurrent?.();
    const version = this.record({ id, rootId: id, sessionId: input.sessionId, filePath, originalPath: input.filePath,
      title: input.title, width: info.width, height: info.height, operation: ImageEditOperation.Original, createdAt: Date.now() });
    return { version, dataUrl: `data:${info.mime};base64,${bytes.toString('base64')}` };
  }

  async read(input: { sessionId: string; versionId: string }) {
    const assertCurrent = this.deps.captureSession?.(input.sessionId);
    const version = this.version(input.sessionId, input.versionId);
    const bytes = await this.readFile(version.filePath);
    assertCurrent?.();
    const info = inspect(bytes);
    return { version, dataUrl: `data:${info.mime};base64,${bytes.toString('base64')}` };
  }

  list(input: { sessionId: string; rootId: string }): ImageVersion[] {
    return this.session(input.sessionId).versions.filter(v => v.rootId === input.rootId);
  }

  async save(input: { sessionId: string; sourceId: string; dataUrl: string; operation: ImageEditOperation }) {
    const assertCurrent = this.deps.captureSession?.(input.sessionId);
    if (input.operation !== ImageEditOperation.Markup && input.operation !== ImageEditOperation.Resize) throw new Error(t('imageEditFailed'));
    const source = this.version(input.sessionId, input.sourceId);
    const info = inspect(imageBytes(input.dataUrl));
    const hasAlpha = imageHasTransparency(info);
    const id = crypto.randomUUID();
    const extension = hasAlpha ? 'png' : 'jpg';
    const filename = `image-${input.operation}-${id.slice(0, 8)}.${extension}`;
    const filePath = path.join(this.deps.getCwd(input.sessionId)!, filename);
    await fs.writeFile(filePath, hasAlpha ? info.image.toPNG() : info.image.toJPEG(IMAGE_EDIT_JPEG_QUALITY), { flag: 'wx' });
    assertCurrent?.();
    const version = this.record({ id, rootId: source.rootId, parentId: source.id, sessionId: input.sessionId,
      filePath, title: filename, width: info.width, height: info.height, operation: input.operation, createdAt: Date.now() });
    this.deps.publish(version);
    return version;
  }

  async stage(input: ImageEditStageInput): Promise<ImageEditRequest> {
    const assertCurrent = this.deps.captureSession?.(input.sessionId);
    const source = this.version(input.sessionId, input.sourceId);
    const regions = input.regions ?? [];
    if (regions.length > IMAGE_EDIT_MAX_REGIONS || regions.some(r => !r.text.trim() || r.text.length > 4000
      || [r.x, r.y, r.width, r.height].some(v => !Number.isFinite(v) || v < 0 || v > 1)
      || r.width <= 0 || r.height <= 0 || r.x + r.width > 1.00001 || r.y + r.height > 1.00001)) throw new Error(t('imageEditFailed'));
    if (input.operation === ImageEditOperation.Comment && !regions.length) throw new Error(t('imageEditFailed'));
    if (input.operation === ImageEditOperation.Reframe && !(IMAGE_EDIT_RATIOS as readonly string[]).includes(input.aspectRatio ?? '')) throw new Error(t('imageEditFailed'));
    const id = crypto.randomUUID();
    const sourceBytes = await this.readFile(source.filePath);
    const sourceInfo = inspect(sourceBytes);
    const sourceHasAlpha = imageHasTransparency(sourceInfo);
    assertCurrent?.();
    const sourceSnapshot = await this.privateFile(input.sessionId, `${id}-source.${sourceInfo.extension}`, sourceBytes);
    let guidePath: string | undefined;
    let eraseCrop: ImageEditCrop | undefined;
    if (input.operation === ImageEditOperation.Markup || input.operation === ImageEditOperation.Erase) {
      const info = inspect(imageBytes(input.guideDataUrl ?? ''));
      if (info.width !== source.width || info.height !== source.height) throw new Error(t('imageEditInvalidSize'));
      const bounds = input.operation === ImageEditOperation.Erase ? imageMaskBounds(info.image.toBitmap(), info.width) : undefined;
      if (input.operation === ImageEditOperation.Erase && !bounds) throw new Error(t('imageEditFailed'));
      guidePath = await this.privateFile(input.sessionId, `${id}-guide.png`, info.image.toPNG());
      if (bounds) {
        // Small marks get lost in a full-size image; the model receives a close-up instead.
        const rect = eraseCropRect(bounds, info);
        const full = rect.width === info.width && rect.height === info.height;
        const cropSourceExt = sourceHasAlpha ? 'png' : 'jpg';
        const cropSourceBytes = full
          ? undefined
          : sourceHasAlpha
            ? sourceInfo.image.crop(rect).toPNG()
            : sourceInfo.image.crop(rect).toJPEG(IMAGE_EDIT_JPEG_QUALITY);
        eraseCrop = { ...rect,
          sourcePath: full ? sourceSnapshot : await this.privateFile(input.sessionId, `${id}-erase-source.${cropSourceExt}`, cropSourceBytes!),
          maskPath: full ? guidePath : await this.privateFile(input.sessionId, `${id}-erase-mask.png`, info.image.crop(rect).toPNG()) };
      }
    }
    assertCurrent?.();
    const request: ImageEditRequest = {
      id,
      source: { ...source, filePath: sourceSnapshot, originalPath: source.originalPath ?? source.filePath },
      sourceHasAlpha,
      operation: input.operation,
      regions,
      guidePath,
      eraseCrop,
      sourceVersionNumber: this.list({ sessionId: input.sessionId, rootId: source.rootId }).findIndex(v => v.id === source.id) + 1,
      aspectRatio: input.aspectRatio,
      instruction: input.instruction?.slice(0, 4000),
      createdAt: Date.now(),
    };
    imageEditPrompt(request); // Reject local-only/unknown operations before recording a request.
    const state = this.session(input.sessionId);
    state.requests.push(request);
    this.deps.set(STORE_PREFIX + input.sessionId, state);
    return request;
  }

  resolve(sessionId: string, requestId: string): ImageEditRequest {
    const request = this.session(sessionId).requests.find(r => r.id === requestId);
    if (!request) throw new Error(t('imageEditFailed'));
    return request;
  }

  history(input: { sessionId: string; messageId: string }): ImageEditMessageSnapshot[] {
    const state = this.session(input.sessionId);
    const message = this.deps.getMessage?.(input.sessionId, input.messageId);
    if (!message || message.type !== 'user') return [];
    if (Array.isArray(message.metadata?.imageEdits)) return message.metadata.imageEdits as ImageEditMessageSnapshot[];
    // Historical messages have an exact immutable attachment path. Never guess by title or time.
    const previews = message.metadata?.imageAttachmentPreviews;
    if (!Array.isArray(previews)) return [];
    const paths = new Set(previews.map(value => value?.localPath).filter(value => typeof value === 'string'));
    const snapshots = state.requests.filter(request => paths.has(request.source.filePath)).map(request => {
      const versions = state.versions.filter(version => version.rootId === request.source.rootId);
      return imageEditMessageSnapshot({ ...request,
        sourceVersionNumber: request.sourceVersionNumber ?? versions.findIndex(version => version.id === request.source.id) + 1,
      });
    });
    if (snapshots.length) this.deps.saveMessageMetadata?.(input.sessionId, input.messageId, { ...message.metadata, imageEdits: snapshots });
    return snapshots;
  }

  async readSnapshot(input: { sessionId: string; requestId: string; preview?: boolean }): Promise<ImageEditSnapshotImages> {
    const assertCurrent = this.deps.captureSession?.(input.sessionId);
    const request = this.resolve(input.sessionId, input.requestId);
    // Only downscaled previews need decoding. Full-size views send the stored bytes as-is: re-encoding a
    // multi-megapixel PNG with nativeImage blocks the main process for hundreds of milliseconds per image.
    const read = async (filePath: string) => {
      const bytes = await this.readFile(filePath);
      const { width, height, mime } = inspectHeader(bytes);
      const scale = input.preview ? Math.min(1, 512 / Math.max(width, height)) : 1;
      if (scale === 1) return { width, height, file: { bytes, mime } };
      const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
      return { width, height, file: { bytes: inspect(bytes).image.resize(size).toPNG(), mime: 'image/png' } };
    };
    const source = await read(request.source.filePath);
    const images: ImageEditSnapshotImages = { image: source.file };
    if ((request.operation === ImageEditOperation.Erase || request.operation === ImageEditOperation.Markup) && request.guidePath) {
      try {
        const guide = await read(request.guidePath);
        if (guide.width !== source.width || guide.height !== source.height) throw new Error('Snapshot guide dimensions do not match its source');
        if (request.operation === ImageEditOperation.Erase) images.mask = guide.file;
        else images.markup = guide.file;
      } catch (error) {
        // Keep the source viewable, with an explicit UI indication that the submitted guide is missing.
        console.warn('[ImageEditing] Snapshot guide unavailable', error);
      }
    }
    assertCurrent?.();
    return images;
  }

  async downloadDirectory(request: ImageEditRequest): Promise<string> {
    const directory = path.join(this.deps.directory, crypto.createHash('sha256').update(request.source.sessionId).digest('hex'), `result-${request.id}`);
    await fs.mkdir(directory, { recursive: true });
    return directory;
  }

  generation(request: ImageEditRequest, model: { capabilities?: string; parameterSpec?: Record<string, unknown>; pricing?: Record<string, unknown> }, additionalPrompt = '') {
    const spec = model.parameterSpec ?? model.pricing?.parameterSpec as Record<string, unknown> | undefined;
    const maxImages = (spec?.images as { maxItems?: number } | undefined)?.maxItems ?? 0;
    const required = request.guidePath ? 2 : 1;
    if (maxImages < required || !/编辑|edit/i.test(model.capabilities ?? '')) throw new Error(t('imageEditModelUnsupported'));
    // The matte and mask already say exactly what to change; the conversation model's own
    // description of the image can only contradict them.
    const fixedPrompt = request.operation === ImageEditOperation.RemoveBackground || request.operation === ImageEditOperation.Erase;
    const crop = request.operation === ImageEditOperation.Erase ? request.eraseCrop : undefined;
    const needsPngOutput = request.operation === ImageEditOperation.RemoveBackground
      || (request.sourceHasAlpha ?? !/\.jpe?g$/i.test(request.source.filePath));
    return { prompt: imageEditPrompt(request) + (additionalPrompt && !fixedPrompt
      ? `\nAdditional instructions: ${additionalPrompt}` : ''), params: {
      images: crop ? [crop.sourcePath, crop.maskPath] : [request.source.filePath, ...(request.guidePath ? [request.guidePath] : [])],
      n: 1, size: crop ? imageGenerationSize(crop.width, crop.height) : imageGenerationSize(request.source.width, request.source.height, request.aspectRatio),
      ...(request.aspectRatio ? { aspectRatio: request.aspectRatio } : {}), output_format: needsPngOutput ? 'png' : 'jpeg', watermark: false,
    } };
  }

  /** Applies a raw model output to the immutable source: a matte becomes a cutout, an erase close-up is blended back. */
  private async compose(
    request: ImageEditRequest,
    output: NativeImage,
    original: ReturnType<typeof inspect>,
  ): Promise<{ image: NativeImage; hasAlpha: boolean }> {
    const size = { width: original.width, height: original.height };
    let bytes: Uint8Array;
    if (request.operation === ImageEditOperation.RemoveBackground) {
      const matte = output.resize({ ...size, quality: 'best' });
      try { bytes = applyForegroundMatte(original.image.toBitmap(), matte.toBitmap(), original.width); }
      catch { throw new ImageEditResultError(t('imageEditMaskInvalid')); }
      return { image: nativeImage.createFromBitmap(Buffer.from(bytes), size), hasAlpha: true };
    } else {
      if (!request.guidePath) throw new ImageEditResultError(t('imageEditFailed'));
      const mask = inspect(await this.readFile(request.guidePath));
      // Requests staged before close-ups existed sent the full image.
      const crop = request.eraseCrop ?? { x: 0, y: 0, ...size };
      const patch = output.resize({ width: crop.width, height: crop.height, quality: 'best' });
      try { bytes = blendErasePatch(original.image.toBitmap(), mask.image.toBitmap(), patch.toBitmap(), original.width, crop); }
      catch { throw new ImageEditResultError(t('imageEditFailed')); }
      const hasAlpha = original.mime !== 'image/jpeg' && hasTransparentPixels(bytes);
      return { image: nativeImage.createFromBitmap(Buffer.from(bytes), size), hasAlpha };
    }
  }

  async finalize(request: ImageEditRequest, taskId: string, assets: PersistedGeneratedImageAsset[]) {
    const assertCurrent = this.deps.captureSession?.(request.source.sessionId);
    const finalized: PersistedGeneratedImageAsset[] = [];
    const composed = composesImageEditLocally(request.operation);
    const resultAsset = (asset: PersistedGeneratedImageAsset, filePath: string): PersistedGeneratedImageAsset => ({
      ...asset, filePath, localPath: filePath, filename: path.basename(filePath),
      ...(composed ? {
        url: pathToFileURL(filePath).href,
        originalUrl: pathToFileURL(filePath).href,
        mimeType: /\.jpe?g$/i.test(filePath) ? 'image/jpeg' : 'image/png',
      } : {}),
    });
    for (const [index, asset] of assets.entries()) {
      const existing = this.session(request.source.sessionId).versions.find(v => v.requestId === request.id && v.taskId === taskId && v.outputIndex === index);
      if (existing) { finalized.push(resultAsset(asset, existing.filePath)); continue; }
      let filePath = asset.filePath;
      let info = inspect(await this.readFile(filePath));
      if (composed) {
        const original = inspect(await this.readFile(request.source.filePath));
        const { image, hasAlpha } = await this.compose(request, info.image, original);
        const kind = request.operation === ImageEditOperation.RemoveBackground ? 'cutout' : 'erase';
        const extension = hasAlpha ? 'png' : 'jpg';
        assertCurrent?.();
        filePath = path.join(this.deps.getCwd(request.source.sessionId)!, `image-${kind}-${request.id}-${index}.${extension}`);
        try { await fs.writeFile(filePath, hasAlpha ? image.toPNG() : image.toJPEG(IMAGE_EDIT_JPEG_QUALITY), { flag: 'wx' }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
        info = { ...original, image };
      }
      assertCurrent?.();
      const version = this.record({ id: crypto.randomUUID(), rootId: request.source.rootId, parentId: request.source.id,
        sessionId: request.source.sessionId, filePath, title: path.basename(filePath), width: info.width, height: info.height,
        operation: request.operation, requestId: request.id, taskId, outputIndex: index, createdAt: Date.now() });
      finalized.push(resultAsset(asset, version.filePath));
    }
    return finalized;
  }
}
