import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  AttachmentIntakeErrorCode,
  DSH_MAX_IMAGE_ATTACHMENT_BYTES,
  DshImageMediaType,
  DshPersistedAttachmentKind,
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import {
  type AttachmentImageEncoder,
  CoworkAttachmentStageService,
  type DshAttachmentUploader,
} from './coworkAttachmentStageService';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const BMP_MAGIC = Buffer.from([0x42, 0x4d, 0x00, 0x00, 0x00, 0x00]);
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');

function createMockUploader() {
  let counter = 0;
  const uploadSessionImage = vi.fn(async (params: {
    sessionId: string;
    bytes: Buffer;
    mediaType: DshImageMediaType;
    name?: string;
  }) => {
    counter += 1;
    return {
      receiptId: `img-rcpt-${counter}`,
      image: {
        attachmentId: `sha256:${String(counter).padStart(64, 'a')}`,
        mediaType: params.mediaType,
        bytes: params.bytes.byteLength,
        width: 1,
        height: 1,
        name: params.name,
      },
    };
  });
  const uploadSessionFile = vi.fn(async (params: {
    sessionId: string;
    bytes: Buffer;
    name: string;
  }) => {
    counter += 1;
    return {
      receiptId: `file-rcpt-${counter}`,
      file: {
        attachmentId: `sha256:${String(counter).padStart(64, 'b')}`,
        name: params.name,
        bytes: params.bytes.byteLength,
      },
    };
  });
  const uploader: DshAttachmentUploader = {
    uploadSessionImage,
    uploadSessionFile,
  };
  return { uploader, uploadSessionImage, uploadSessionFile };
}

describe('CoworkAttachmentStageService', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  test('stages bytes to disk, generates preview, reloads after restart, and discards cleanly', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-stage-'));
    tempDirs.push(dir);
    let now = 1_000;
    const service = new CoworkAttachmentStageService(dir, undefined, () => now);

    const empty = await service.stageBytes({ bytes: Buffer.alloc(0), fileName: 'empty.png', isImage: true });
    expect(empty).toMatchObject({ ok: false, errorCode: AttachmentIntakeErrorCode.Empty });

    const staged = await service.stageBytes({
      bytes: PNG_1X1,
      fileName: 'wechat-photo.png',
      mimeType: 'image/png',
      isImage: true,
    });
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;
    expect(staged.staged).toMatchObject({
      kind: StagedAttachmentKind.Image,
      name: 'wechat-photo.png',
      mimeType: DshImageMediaType.Png,
      byteSize: PNG_1X1.byteLength,
      width: 1,
      height: 1,
    });
    expect(staged.staged.previewDataUrl).toMatch(/^data:image\/png;base64,/);

    // Reload from disk via a fresh service instance
    const reloadedService = new CoworkAttachmentStageService(dir, undefined, () => now);
    const loaded = await reloadedService.readStaged(staged.staged.stageId);
    expect(loaded?.bytes).toEqual(PNG_1X1);
    expect(loaded?.meta.name).toBe('wechat-photo.png');

    // Discard removes both .bin and .meta.json
    await reloadedService.discard(staged.staged.stageId);
    expect(await reloadedService.readStaged(staged.staged.stageId)).toBeNull();
    now += 1;
  });

  test('rejects images larger than 50MB and cleans up expired drafts', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-stage-ttl-'));
    tempDirs.push(dir);
    const now = Date.UTC(2026, 0, 1);
    const service = new CoworkAttachmentStageService(dir, undefined, () => now);

    const hugeBuffer = Buffer.alloc(DSH_MAX_IMAGE_ATTACHMENT_BYTES + 1);
    const tooLarge = await service.stageBytes({ bytes: hugeBuffer, fileName: 'huge.png', isImage: true });
    expect(tooLarge).toMatchObject({ ok: false, errorCode: AttachmentIntakeErrorCode.TooLarge });

    const staged = await service.stageBytes({ bytes: PNG_1X1, fileName: 'old.png', isImage: true });
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;

    // Backdate mtime to trigger TTL cleanup
    const pastTime = new Date(now - 2 * 60 * 60 * 1000);
    await fs.utimes(path.join(dir, `${staged.staged.stageId}.bin`), pastTime, pastTime);
    await fs.utimes(path.join(dir, `${staged.staged.stageId}.meta.json`), pastTime, pastTime);

    const removed = await service.cleanupExpired(60 * 60 * 1000);
    expect(removed).toBeGreaterThanOrEqual(2);
    expect(await service.readStaged(staged.staged.stageId)).toBeNull();
  });

  test('keeps the original file path in message metadata across pre-upload without sending it to DSH', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-stage-file-'));
    tempDirs.push(dir);
    const service = new CoworkAttachmentStageService(dir);
    const { uploader, uploadSessionFile } = createMockUploader();
    const sourceLocalPath = '/Users/alice/Downloads/产品 介绍.docx';
    const staged = await service.stageBytes({
      bytes: Buffer.from('report'), fileName: '产品 介绍.docx', sourceLocalPath,
    });
    if (!staged.ok) throw new Error(staged.error);
    const params = { dshSessionId: 'dsh-file', uploader };
    await service.preUploadForSession({ ...params, stageId: staged.staged.stageId });
    const resolved = await service.resolveForDshPrompt([staged.staged.stageId], { ...params, useImageInput: true });
    expect(uploadSessionFile).toHaveBeenCalledTimes(1);
    expect(uploadSessionFile.mock.calls[0][0]).not.toHaveProperty('sourceLocalPath');
    expect(resolved.parts).toEqual([{ type: 'file', receiptId: 'file-rcpt-1' }]);
    expect(resolved.persistedRefs).toEqual([
      expect.objectContaining({ kind: DshPersistedAttachmentKind.File, sourceLocalPath }),
    ]);
  });

  test('caches image receipts and re-uploads verbatim when a host requires file input', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-stage-dsh-'));
    tempDirs.push(dir);
    const service = new CoworkAttachmentStageService(dir);
    const { uploader, uploadSessionImage, uploadSessionFile } = createMockUploader();

    const staged = await service.stageBytes({ bytes: PNG_1X1, fileName: 'chart.png', isImage: true });
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;

    // First vision resolve uploads image
    const vision1 = await service.resolveForDshPrompt([staged.staged.stageId], {
      dshSessionId: 'dsh-s1',
      useImageInput: true,
      uploader,
    });
    expect(uploadSessionImage).toHaveBeenCalledTimes(1);
    expect(vision1.parts).toEqual([{ type: 'file', receiptId: 'img-rcpt-1' }]);
    expect(vision1.persistedRefs[0]).toMatchObject({ kind: DshPersistedAttachmentKind.Image });
    expect(vision1.imagePreviews[0]?.dshAttachmentRef?.attachmentId).toBe(
      vision1.persistedRefs[0]?.attachmentId,
    );

    // Second resolve for same session reuses cached receipt without uploading again
    const vision2 = await service.resolveForDshPrompt([staged.staged.stageId], {
      dshSessionId: 'dsh-s1',
      useImageInput: true,
      uploader,
    });
    expect(uploadSessionImage).toHaveBeenCalledTimes(1);
    expect(vision2.parts).toEqual([{ type: 'file', receiptId: 'img-rcpt-1' }]);

    // A host that rejects image input can still receive the original file.
    const textOnly = await service.resolveForDshPrompt([staged.staged.stageId], {
      dshSessionId: 'dsh-s1',
      useImageInput: false,
      uploader,
    });
    expect(uploadSessionFile).toHaveBeenCalledTimes(1);
    expect(textOnly.parts).toEqual([{ type: 'file', receiptId: 'file-rcpt-2' }]);
    expect(textOnly.persistedRefs[0]).toMatchObject({
      kind: DshPersistedAttachmentKind.File,
      originalIsImage: true,
      name: 'chart.png',
    });
    expect(textOnly.imagePreviews[0]?.dshFileAttachmentRef).toMatchObject({
      name: 'chart.png',
      bytes: PNG_1X1.byteLength,
    });

    // forceReupload invalidates cache and uploads fresh receipt
    await service.resolveForDshPrompt([staged.staged.stageId], {
      dshSessionId: 'dsh-s1',
      useImageInput: true,
      forceReupload: true,
      uploader,
    });
    expect(uploadSessionImage).toHaveBeenCalledTimes(2);
  });

  test('converts BMP to PNG for vision models, routes SVG to verbatim file, and supports subagents + /goal commands', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-stage-formats-'));
    tempDirs.push(dir);
    const encoder: AttachmentImageEncoder = {
      createPreview: () => ({ previewDataUrl: `data:image/png;base64,${PNG_1X1.toString('base64')}`, width: 1, height: 1 }),
      convertToPng: vi.fn(() => PNG_1X1),
    };
    const service = new CoworkAttachmentStageService(dir, encoder);
    const { uploader, uploadSessionImage, uploadSessionFile } = createMockUploader();

    const bmp = await service.stageBytes({ bytes: BMP_MAGIC, fileName: 'legacy.bmp', isImage: true });
    const svg = await service.stageBytes({ bytes: SVG_BYTES, fileName: 'diagram.svg', mimeType: 'image/svg+xml', isImage: true });
    const csv = await service.stageBytes({ bytes: Buffer.from('a,b\n1,2'), fileName: 'data.csv', mimeType: 'text/csv', isImage: false });
    expect(bmp.ok && svg.ok && csv.ok).toBe(true);
    if (!bmp.ok || !svg.ok || !csv.ok) return;

    const resolved = await service.resolveForDshPrompt([bmp.staged.stageId, svg.staged.stageId], {
      dshSessionId: 'dsh-s2',
      useImageInput: true,
      uploader,
    });
    expect(encoder.convertToPng).toHaveBeenCalledTimes(1);
    expect(uploadSessionImage).toHaveBeenCalledWith(expect.objectContaining({
      mediaType: DshImageMediaType.Png,
      bytes: PNG_1X1,
    }));
    expect(uploadSessionFile).toHaveBeenCalledWith(expect.objectContaining({
      name: 'diagram.svg',
      bytes: SVG_BYTES,
    }));
    expect(resolved.parts).toHaveLength(2);

    // Subagent receives inline base64 image directly without calling fileUploads
    const subagentResolved = await service.resolveForDshPrompt([bmp.staged.stageId], {
      dshSessionId: 'subagent-1',
      useImageInput: true,
      isSubagent: true,
      uploader,
    });
    expect(subagentResolved.parts).toEqual([{
      type: 'image',
      mediaType: DshImageMediaType.Png,
      data: PNG_1X1.toString('base64'),
    }]);

    // /goal command returns inline image + uploaded file receipt
    const cmdResolved = await service.resolveForDshCommand([bmp.staged.stageId, csv.staged.stageId], {
      dshSessionId: 'dsh-s2',
      uploader,
    });
    expect(cmdResolved.attachments).toEqual([
      { type: 'image', mediaType: DshImageMediaType.Png, data: PNG_1X1.toString('base64'), name: 'legacy.bmp' },
      { type: 'file', receiptId: expect.stringMatching(/^file-rcpt-/) },
    ]);
  });
});
