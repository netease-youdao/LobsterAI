import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  ImageProcessingOperation,
  MediaReferenceNormalizationAction,
  MediaReferenceRole,
  MediaReferenceSourceKind,
} from '../../shared/media/constants';
import {
  type MediaReferenceDecodedImage,
  MediaReferenceError,
  MediaReferenceErrorCode,
  type MediaReferenceImageCodec,
} from './mediaReferenceNormalizer';
import {
  buildMediaReferenceFailureGuidance,
  MEDIA_REFERENCE_AGENT_GUIDANCE,
  resolveMediaGenerationParamsReferences,
} from './mediaReferenceResolver';

function makePng(width: number, height: number, bytesLength = 64): Buffer {
  const buf = Buffer.alloc(Math.max(33, bytesLength), 0x44);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function createFakeCodec(options?: { transparent?: boolean; jpegSize?: number; pngSize?: number }): MediaReferenceImageCodec {
  const makeImage = (width: number, height: number): MediaReferenceDecodedImage => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize: ({ width: nextW, height: nextH }) => makeImage(nextW ?? width, nextH ?? height),
    toBitmap: () => {
      const bitmap = Buffer.alloc(16, 255);
      if (options?.transparent) bitmap[3] = 0;
      return bitmap;
    },
    toPNG: () => makePng(width, height, options?.pngSize ?? Math.min(200 * 1024, Math.max(64, width * height))),
    toJPEG: () => {
      const out = Buffer.alloc(options?.jpegSize ?? 900 * 1024, 0xbb);
      out[0] = 0xff;
      out[1] = 0xd8;
      out[2] = 0xff;
      return out;
    },
  });
  return {
    decode: bytes => makeImage(bytes.readUInt32BE(16), bytes.readUInt32BE(20)),
  };
}

const MESSAGES = {
  inputTooLarge: 'TOO_LARGE',
  imageTooSmall: (size: number) => `TOO_SMALL:${size}`,
  invalidSource: 'INVALID_SOURCE',
  videoUrlRequired: 'VIDEO_URL_REQUIRED',
};

describe('mediaReferenceResolver', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-media-ref-resolver-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test('normalizes an 8 MB opaque source PNG to JPEG while keeping the mask PNG lossless', async () => {
    const sourcePath = path.join(tempDir, 'source.png');
    const maskPath = path.join(tempDir, 'mask.png');
    await fs.writeFile(sourcePath, makePng(2048, 2048, 8 * 1024 * 1024));
    await fs.writeFile(maskPath, makePng(2048, 2048, 80 * 1024));

    const result = await resolveMediaGenerationParamsReferences({
      params: { images: [sourcePath, maskPath] },
      selectedModel: 'MiniMax-H3-Image',
      maskPaths: [maskPath],
      codec: createFakeCodec({ jpegSize: 1_100_000 }),
      resolveLocalFileProtocolPath: value => value,
      messages: MESSAGES,
    });

    const images = result.params.images as string[];
    expect(images).toHaveLength(2);
    expect(images[0].startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(images[1].startsWith('data:image/png;base64,')).toBe(true);
    expect(result.resolvedLocalFileBySource.get(images[0])).toBe(sourcePath);
    expect(result.resolvedLocalFileBySource.get(images[1])).toBe(maskPath);
    expect(result.summary).toEqual([
      expect.objectContaining({
        field: 'images[0]',
        role: MediaReferenceRole.Auto,
        sourceKind: MediaReferenceSourceKind.File,
        originalMimeType: 'image/png',
        finalMimeType: 'image/jpeg',
        originalBytes: 8 * 1024 * 1024,
        finalBytes: 1_100_000,
        action: MediaReferenceNormalizationAction.Reencoded,
      }),
      expect.objectContaining({
        field: 'images[1]',
        role: MediaReferenceRole.Mask,
        sourceKind: MediaReferenceSourceKind.File,
        originalMimeType: 'image/png',
        finalMimeType: 'image/png',
        originalBytes: 80 * 1024,
        finalBytes: 80 * 1024,
        action: MediaReferenceNormalizationAction.Passthrough,
      }),
    ]);
  });

  test('normalizes inline data URLs including EraseWatermark fallback and nested media objects', async () => {
    const bigPng = makePng(2048, 2048, 7 * 1024 * 1024);
    const dataUrl = `data:image/png;base64,${bigPng.toString('base64')}`;

    const result = await resolveMediaGenerationParamsReferences({
      params: {
        images: [dataUrl],
        media: [{ type: 'reference_image', image_url: { url: dataUrl } }, { url: 'https://cdn.example/a.jpg' }],
      },
      selectedModel: 'MiniMax-H3-Image',
      imageOperation: ImageProcessingOperation.EraseWatermark,
      codec: createFakeCodec({ jpegSize: 950_000 }),
      resolveLocalFileProtocolPath: value => value,
      messages: MESSAGES,
    });

    expect((result.params.images as string[])[0].startsWith('data:image/jpeg;base64,')).toBe(true);
    const media = result.params.media as Array<Record<string, unknown>>;
    expect(((media[0].image_url as Record<string, string>).url).startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(media[1].url).toBe('https://cdn.example/a.jpg');
    expect(result.summary.map(item => item.sourceKind)).toEqual([
      MediaReferenceSourceKind.RemoteUrl,
      MediaReferenceSourceKind.DataUrl,
      MediaReferenceSourceKind.DataUrl,
    ]);
  });

  test('sniffs extensionless DSH image files and preserves seedance video URL requirement', async () => {
    const dshObjectPath = path.join(tempDir, 'a1b2c3d4');
    await fs.writeFile(dshObjectPath, makePng(1024, 768, 6 * 1024 * 1024));

    const result = await resolveMediaGenerationParamsReferences({
      params: { firstFrame: 'a1b2c3d4' },
      selectedModel: 'MiniMax-H3-Image',
      sessionCwd: tempDir,
      codec: createFakeCodec({ jpegSize: 800_000 }),
      resolveLocalFileProtocolPath: value => value,
      messages: MESSAGES,
    });
    expect(String(result.params.firstFrame).startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(result.resolvedLocalFileBySource.get(String(result.params.firstFrame))).toBe(dshObjectPath);

    const videoPath = path.join(tempDir, 'clip.mp4');
    await fs.writeFile(videoPath, Buffer.alloc(1024));
    await expect(resolveMediaGenerationParamsReferences({
      params: { videos: [videoPath] },
      selectedModel: 'doubao-seedance-1.5',
      codec: createFakeCodec(),
      resolveLocalFileProtocolPath: value => value,
      messages: MESSAGES,
    })).rejects.toMatchObject({
      code: MediaReferenceErrorCode.VideoUrlRequired,
      message: 'VIDEO_URL_REQUIRED',
    });
  });

  test('translates MediaReferenceError codes to localized error messages', async () => {
    const tinyPath = path.join(tempDir, 'tiny.png');
    await fs.writeFile(tinyPath, makePng(100, 100, 1024));

    try {
      await resolveMediaGenerationParamsReferences({
        params: { images: [tinyPath] },
        selectedModel: 'wan2.7-image',
        codec: createFakeCodec(),
        resolveLocalFileProtocolPath: value => value,
        messages: MESSAGES,
      });
      expect.unreachable('should reject tiny image for wan');
    } catch (error) {
      expect(error).toBeInstanceOf(MediaReferenceError);
      expect((error as MediaReferenceError).code).toBe(MediaReferenceErrorCode.ImageTooSmall);
      expect((error as MediaReferenceError).message).toBe('TOO_SMALL:240');
    }
  });

  test('buildMediaReferenceFailureGuidance triggers for image edits and reference errors only', () => {
    expect(buildMediaReferenceFailureGuidance({ isImageEdit: true })).toBe(MEDIA_REFERENCE_AGENT_GUIDANCE);
    expect(buildMediaReferenceFailureGuidance({ isReferenceError: true })).toBe(MEDIA_REFERENCE_AGENT_GUIDANCE);
    expect(buildMediaReferenceFailureGuidance({
      errorMessage: '生成服务无法读取参考素材，请重新上传或更换可访问的素材链接。',
    })).toBe(MEDIA_REFERENCE_AGENT_GUIDANCE);
    expect(buildMediaReferenceFailureGuidance({
      errorMessage: 'Network timeout while polling server.',
    })).toBeUndefined();
  });
});
