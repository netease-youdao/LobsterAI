import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  DshImageMediaType,
  DshPersistedAttachmentKind,
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import { DshRemoteError } from '../dsh/dshTypertClient';
import {
  CoworkAttachmentStageService,
  type DshAttachmentUploader,
} from './coworkAttachmentStageService';
import {
  buildInitialStagedImagePreviews,
  submitDshPromptWithStagedAttachments,
} from './dshPromptAttachmentHelper';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('dshPromptAttachmentHelper', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  test('buildInitialStagedImagePreviews builds previews only for staged images with previewDataUrl', () => {
    const previews = buildInitialStagedImagePreviews([
      {
        stageId: 's1',
        name: 'photo.png',
        kind: StagedAttachmentKind.Image,
        mimeType: DshImageMediaType.Png,
        byteSize: 123,
        previewDataUrl: `data:image/png;base64,${PNG_1X1.toString('base64')}`,
      },
      {
        stageId: 's2',
        name: 'doc.pdf',
        kind: StagedAttachmentKind.File,
        byteSize: 456,
      },
    ]);
    expect(previews).toHaveLength(1);
    expect(previews?.[0]).toMatchObject({
      name: 'photo.png',
      mimeType: 'image/png',
      originalMimeType: 'image/png',
      originalSizeBytes: 123,
      isPreview: true,
    });
  });

  test('staged artwork stays a file alongside a vision reference, even across a cached image and a missing receipt', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-file-art-'));
    tempDirs.push(dir);
    const service = new CoworkAttachmentStageService(dir);
    const staged = async (fileName: string) => {
      const result = await service.stageBytes({ bytes: PNG_1X1, fileName, isImage: true });
      if (!result.ok) throw new Error('Failed to stage the fixture.');
      return result.staged.stageId;
    };
    const art = await staged('art.png'), ref = await staged('ref.png');
    const uploaded: string[] = [];
    const uploader: DshAttachmentUploader = {
      uploadSessionImage: async ({ name }) => {
        uploaded.push('image-' + name);
        return { receiptId: 'image-' + name, image: { attachmentId: 'image-id', mediaType: DshImageMediaType.Png,
          bytes: PNG_1X1.byteLength, width: 1, height: 1 } };
      },
      uploadSessionFile: async ({ name, bytes }) => {
        uploaded.push('file-' + name);
        expect(Buffer.from(bytes)).toEqual(PNG_1X1);
        return { receiptId: 'file-' + name, file: { attachmentId: 'file-id', name, bytes: PNG_1X1.byteLength } };
      },
    };
    const dshSessionId = 'mixed';
    await service.resolveForDshPrompt([art], { dshSessionId, uploader, useImageInput: true });
    expect(uploaded.splice(0)).toEqual(['image-art.png']);
    const submit = vi.fn().mockRejectedValueOnce(new DshRemoteError('session/attachment-invalid', 'receipt missing', {
      reason: 'FILE_NOT_STAGED',
    })).mockResolvedValueOnce({ accepted: true });
    const result = await submitDshPromptWithStagedAttachments({
      dshSessionId, stageService: service, modelSupportsImage: true, uploader, baseParts: [], submit,
      stagedAttachments: [{ stageId: art, name: 'art.png', kind: StagedAttachmentKind.File },
        { stageId: ref, name: 'ref.png', kind: StagedAttachmentKind.Image }],
    });
    expect(uploaded).toEqual(['file-art.png', 'image-ref.png', 'file-art.png', 'image-ref.png']);
    expect(result.resolved?.persistedRefs.map(r => r.kind)).toEqual([DshPersistedAttachmentKind.File, DshPersistedAttachmentKind.Image]);
  });

  test.each([false, true])('retains an image receipt after FILE_NOT_STAGED (modelSupportsImage=%s)', async (modelSupportsImage) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-helper-retry-'));
    tempDirs.push(dir);
    const service = new CoworkAttachmentStageService(dir);
    const staged = await service.stageBytes({ bytes: PNG_1X1, fileName: 'pic.png', isImage: true });
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;

    let uploadCount = 0;
    const uploader: DshAttachmentUploader = {
      uploadSessionImage: vi.fn(async () => {
        uploadCount += 1;
        return {
          receiptId: `rcpt-${uploadCount}`,
          image: {
            attachmentId: `sha256:${'a'.repeat(64)}`,
            mediaType: DshImageMediaType.Png,
            bytes: PNG_1X1.byteLength,
            width: 1,
            height: 1,
          },
        };
      }),
      uploadSessionFile: vi.fn(),
    };

    let attempts = 0;
    const submit = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new DshRemoteError('session/attachment-invalid', 'receipt missing', {
          reason: 'FILE_NOT_STAGED',
        });
      }
      return { accepted: true };
    });

    const result = await submitDshPromptWithStagedAttachments({
      stageService: service,
      stagedAttachments: [{ stageId: staged.staged.stageId, name: 'pic.png', kind: StagedAttachmentKind.Image }],
      dshSessionId: 'dsh-s1',
      modelSupportsImage,
      uploader,
      baseParts: [{ type: 'text', text: 'check this' }],
      submit,
    });

    expect(result.admission).toEqual({ accepted: true });
    expect(result.resolved?.persistedRefs[0]?.kind).toBe(DshPersistedAttachmentKind.Image);
    expect(uploader.uploadSessionFile).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(uploader.uploadSessionImage).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]?.[0]).toEqual([
      { type: 'text', text: 'check this' },
      { type: 'file', receiptId: 'rcpt-2' },
    ]);
  });

  test.each([false, true])('falls back to a verbatim file on older hosts (modelSupportsImage=%s)', async (modelSupportsImage) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-helper-textonly-'));
    tempDirs.push(dir);
    const service = new CoworkAttachmentStageService(dir);
    const staged = await service.stageBytes({ bytes: PNG_1X1, fileName: 'pic.png', isImage: true });
    expect(staged.ok).toBe(true);
    if (!staged.ok) return;

    const uploader: DshAttachmentUploader = {
      uploadSessionImage: vi.fn(async () => ({
        receiptId: 'img-rcpt-1',
        image: {
          attachmentId: `sha256:${'a'.repeat(64)}`,
          mediaType: DshImageMediaType.Png,
          bytes: PNG_1X1.byteLength,
          width: 1,
          height: 1,
        },
      })),
      uploadSessionFile: vi.fn(async () => ({
        receiptId: 'file-rcpt-1',
        file: {
          attachmentId: `sha256:${'b'.repeat(64)}`,
          name: 'pic.png',
          bytes: PNG_1X1.byteLength,
        },
      })),
    };

    const submit = vi.fn()
      .mockRejectedValueOnce(new DshRemoteError('session/attachment-invalid', 'text only model', {
        reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES',
      }))
      .mockResolvedValueOnce({ accepted: true });

    const result = await submitDshPromptWithStagedAttachments({
      stageService: service,
      stagedAttachments: [{ stageId: staged.staged.stageId, name: 'pic.png', kind: StagedAttachmentKind.Image }],
      dshSessionId: 'dsh-s1',
      modelSupportsImage,
      uploader,
      baseParts: [{ type: 'text', text: 'describe' }],
      submit,
    });

    expect(result.admission).toEqual({ accepted: true });
    expect(uploader.uploadSessionImage).toHaveBeenCalledTimes(1);
    expect(uploader.uploadSessionFile).toHaveBeenCalledTimes(1);
    expect(result.resolved?.persistedRefs[0]).toMatchObject({
      kind: DshPersistedAttachmentKind.File,
      originalIsImage: true,
    });
  });
});
