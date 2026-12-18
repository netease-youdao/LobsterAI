import { describe, expect, test, vi } from 'vitest';

import {
  DshImageMediaType,
  DshPersistedAttachmentKind,
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import type { CoworkMessage } from '../../coworkStore';
import { prepareMessageEdit } from './prepareMessageEdit';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function makeUserMessage(metadata: CoworkMessage['metadata']): CoworkMessage {
  return {
    id: 'msg-1',
    type: 'user',
    content: 'Analyze this attachment',
    timestamp: 1_700_000_000_000,
    metadata,
  };
}

describe('prepareMessageEdit DSH durable attachment restoration', () => {
  test('restores a DSH-hosted image from dshAttachmentRef even when no localPath exists', async () => {
    const readDurableImage = vi.fn(async () => ({
      data: PNG_1X1.toString('base64'),
      mediaType: DshImageMediaType.Png,
    }));
    const stageRestoredBytes = vi.fn(async (input: { fileName: string; isImage: boolean }) => ({
      stageId: 'restored-stage-1',
      name: input.fileName,
      kind: input.isImage ? StagedAttachmentKind.Image : StagedAttachmentKind.File,
      mimeType: DshImageMediaType.Png,
      byteSize: PNG_1X1.byteLength,
    }));

    const message = makeUserMessage({
      imageAttachmentPreviews: [{
        name: 'wechat-pasted.png',
        mimeType: 'image/jpeg',
        base64Data: 'dGh1bWI=',
        originalMimeType: 'image/png',
        originalSizeBytes: 500_000,
        dshAttachmentRef: {
          attachmentId: `sha256:${'a'.repeat(64)}`,
          mediaType: DshImageMediaType.Png,
          bytes: 500_000,
          width: 1000,
          height: 800,
          name: 'wechat-pasted.png',
        },
        isPreview: true,
      }],
    });

    const prepared = await prepareMessageEdit(
      message,
      { sessionId: 'session-1', messageId: 'msg-1', prompt: 'Updated prompt' },
      { readDurableImage, stageRestoredBytes },
    );

    expect(readDurableImage).toHaveBeenCalledWith('session-1', message.metadata?.imageAttachmentPreviews?.[0]?.dshAttachmentRef);
    expect(stageRestoredBytes).toHaveBeenCalledTimes(1);
    expect(prepared.stagedAttachments).toEqual([{
      stageId: 'restored-stage-1',
      name: 'wechat-pasted.png',
      kind: StagedAttachmentKind.Image,
      mimeType: DshImageMediaType.Png,
      byteSize: PNG_1X1.byteLength,
    }]);
    expect(prepared.imageAttachments).toEqual([]);
  });

  test('restores text-only image from dshFileAttachmentRef and respects removedImageIndexes', async () => {
    const readDurableFile = vi.fn(async (ref: { name: string }) => Buffer.concat([PNG_1X1, Buffer.from(ref.name)]));
    let stageSeq = 0;
    const stageRestoredBytes = vi.fn(async (input: { fileName: string; isImage: boolean }) => {
      stageSeq += 1;
      return {
        stageId: `restored-file-${stageSeq}`,
        name: input.fileName,
        kind: input.isImage ? StagedAttachmentKind.Image : StagedAttachmentKind.File,
        mimeType: DshImageMediaType.Png,
        byteSize: PNG_1X1.byteLength,
      };
    });

    const fileRef1 = { attachmentId: `sha256:${'1'.repeat(64)}`, name: 'first.png', bytes: 100 };
    const fileRef2 = { attachmentId: `sha256:${'2'.repeat(64)}`, name: 'second.png', bytes: 200 };
    const docRef = {
      attachmentId: `sha256:${'3'.repeat(64)}`, name: 'spec.csv', bytes: 50, sourceLocalPath: '/Downloads/spec.csv',
    };

    const message = makeUserMessage({
      imageAttachmentPreviews: [
        {
          name: 'first.png',
          mimeType: 'image/jpeg',
          base64Data: 'dGh1bWIx',
          originalMimeType: 'image/png',
          originalSizeBytes: 100_000,
          dshFileAttachmentRef: fileRef1,
          isPreview: true,
        },
        {
          name: 'second.png',
          mimeType: 'image/jpeg',
          base64Data: 'dGh1bWIy',
          originalMimeType: 'image/png',
          originalSizeBytes: 200_000,
          dshFileAttachmentRef: fileRef2,
          isPreview: true,
        },
      ],
      dshAttachments: [
        { kind: DshPersistedAttachmentKind.File, originalIsImage: true, ...fileRef1 },
        { kind: DshPersistedAttachmentKind.File, originalIsImage: true, ...fileRef2 },
        { kind: DshPersistedAttachmentKind.File, ...docRef },
      ],
    });

    const prepared = await prepareMessageEdit(
      message,
      {
        sessionId: 'session-1',
        messageId: 'msg-1',
        prompt: 'Keep only second image and CSV',
        removedImageIndexes: [0],
      },
      { readDurableFile, stageRestoredBytes },
    );

    expect(readDurableFile).toHaveBeenCalledTimes(2);
    expect(readDurableFile).toHaveBeenNthCalledWith(1, fileRef2);
    expect(readDurableFile).toHaveBeenNthCalledWith(2, expect.objectContaining(docRef));
    expect(stageRestoredBytes).toHaveBeenCalledWith(expect.objectContaining({ sourceLocalPath: docRef.sourceLocalPath }));
    expect(prepared.stagedAttachments).toEqual([
      expect.objectContaining({ name: 'second.png', kind: StagedAttachmentKind.Image }),
      expect.objectContaining({ name: 'spec.csv', kind: StagedAttachmentKind.File }),
    ]);
  });

  test('validateOnly accepts DSH-backed messages without reading bytes', async () => {
    const readDurableImage = vi.fn();
    const readDurableFile = vi.fn();
    const message = makeUserMessage({
      imageAttachmentPreviews: [{
        name: 'shot.png',
        mimeType: 'image/jpeg',
        base64Data: 'dGh1bWI=',
        originalMimeType: 'image/png',
        originalSizeBytes: 500_000,
        dshAttachmentRef: {
          attachmentId: `sha256:${'d'.repeat(64)}`,
          mediaType: DshImageMediaType.Png,
          bytes: 500_000,
          width: 400,
          height: 300,
        },
        isPreview: true,
      }],
    });

    await expect(prepareMessageEdit(
      message,
      { sessionId: 'session-1', messageId: 'msg-1', prompt: 'Validate' },
      { readDurableImage, readDurableFile, validateOnly: true },
    )).resolves.toBeDefined();

    expect(readDurableImage).not.toHaveBeenCalled();
    expect(readDurableFile).not.toHaveBeenCalled();
  });
});
