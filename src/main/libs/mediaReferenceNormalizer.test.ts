import { describe, expect, test, vi } from 'vitest';

import {
  MEDIA_REFERENCE_ADMISSION_MAX_BYTES,
  MEDIA_REFERENCE_MAX_DIMENSION,
  MEDIA_REFERENCE_TARGET_MAX_BYTES,
  MEDIA_REFERENCE_TOTAL_TARGET_MAX_BYTES,
  MediaReferenceNormalizationAction,
  MediaReferenceRole,
} from '../../shared/media/constants';
import {
  allocateReferenceImageBudgets,
  hasTransparentPixels,
  type MediaReferenceDecodedImage,
  MediaReferenceError,
  MediaReferenceErrorCode,
  type MediaReferenceImageCodec,
  normalizeMediaReferenceImage,
  parseModelImageConstraints,
} from './mediaReferenceNormalizer';

function makePngBuffer(width: number, height: number, totalBytes = 64): Buffer {
  const buf = Buffer.alloc(Math.max(33, totalBytes), 0x55);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeWebpBuffer(width: number, height: number, totalBytes = 64): Buffer {
  const buf = Buffer.alloc(Math.max(30, totalBytes), 0x11);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

interface FakeCodecOptions {
  transparent?: boolean;
  empty?: boolean;
  jpegBytesFor?: (width: number, height: number, quality: number) => number;
  pngBytesFor?: (width: number, height: number) => number;
}

function createFakeCodec(options: FakeCodecOptions = {}) {
  const jpegCalls: Array<{ width: number; height: number; quality: number }> = [];
  const pngCalls: Array<{ width: number; height: number }> = [];
  const decodeCalls = vi.fn();

  const makeImage = (width: number, height: number): MediaReferenceDecodedImage => ({
    isEmpty: () => Boolean(options.empty),
    getSize: () => ({ width, height }),
    resize: ({ width: nextW, height: nextH }) => makeImage(
      nextW ?? Math.max(1, Math.round(width * ((nextH ?? height) / height))),
      nextH ?? Math.max(1, Math.round(height * ((nextW ?? width) / width))),
    ),
    toBitmap: () => {
      const bitmap = Buffer.alloc(16, 255);
      if (options.transparent) bitmap[3] = 0;
      return bitmap;
    },
    toPNG: () => {
      pngCalls.push({ width, height });
      const size = options.pngBytesFor
        ? options.pngBytesFor(width, height)
        : Math.max(33, Math.round(width * height * 2));
      return makePngBuffer(width, height, size);
    },
    toJPEG: (quality: number) => {
      jpegCalls.push({ width, height, quality });
      const size = options.jpegBytesFor
        ? options.jpegBytesFor(width, height, quality)
        : Math.max(64, Math.round((width * height * quality) / 300));
      const out = Buffer.alloc(size, 0xaa);
      out[0] = 0xff;
      out[1] = 0xd8;
      out[2] = 0xff;
      return out;
    },
  });

  const codec: MediaReferenceImageCodec = {
    decode: (bytes: Buffer) => {
      decodeCalls(bytes.length);
      if (options.empty) return makeImage(0, 0);
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      return makeImage(width, height);
    },
  };

  return { codec, jpegCalls, pngCalls, decodeCalls };
}

describe('mediaReferenceNormalizer', () => {
  test('hasTransparentPixels detects any alpha byte below 255', () => {
    expect(hasTransparentPixels(new Uint8Array([10, 20, 30, 255, 40, 50, 60, 255]))).toBe(false);
    expect(hasTransparentPixels(new Uint8Array([10, 20, 30, 255, 40, 50, 60, 254]))).toBe(true);
    expect(hasTransparentPixels(new Uint8Array([]))).toBe(false);
  });

  test('parseModelImageConstraints applies defaults and tightens with server parameterSpec', () => {
    const defaults = parseModelImageConstraints('MiniMax-H3-Image');
    expect(defaults).toEqual({
      admissionMaxBytes: MEDIA_REFERENCE_ADMISSION_MAX_BYTES,
      singleTargetBytes: MEDIA_REFERENCE_TARGET_MAX_BYTES,
      totalTargetBytes: MEDIA_REFERENCE_TOTAL_TARGET_MAX_BYTES,
      maxDimension: MEDIA_REFERENCE_MAX_DIMENSION,
      minDimension: 2,
    });

    const wan = parseModelImageConstraints('wan2.7-image', {
      parameterSpec: {
        inputImageConstraints: {
          maxBase64Bytes: 4 * 1024 * 1024,
          maxTotalBytes: 8 * 1024 * 1024,
          maxDimension: 2048,
          formats: ['image/jpeg', 'image/png'],
        },
      },
    });
    expect(wan.minDimension).toBe(240);
    expect(wan.singleTargetBytes).toBe(3 * 1024 * 1024);
    expect(wan.totalTargetBytes).toBe(8 * 1024 * 1024);
    expect(wan.maxDimension).toBe(2048);
    expect(wan.allowedMimes?.has('image/jpeg')).toBe(true);
    expect(wan.allowedMimes?.has('image/webp')).toBe(false);
  });

  test('allocateReferenceImageBudgets preserves full single cap for large photo beside small mask', () => {
    const budgets = allocateReferenceImageBudgets(
      [
        { bytesLength: 8 * 1024 * 1024, role: MediaReferenceRole.Auto },
        { bytesLength: 80 * 1024, role: MediaReferenceRole.Mask },
      ],
      {
        singleTargetBytes: 4 * 1024 * 1024,
        totalTargetBytes: 12 * 1024 * 1024,
      },
    );
    expect(budgets[0]).toBe(4 * 1024 * 1024);
    expect(budgets[1]).toBeGreaterThanOrEqual(80 * 1024);
    expect(budgets[0] + budgets[1]).toBeLessThanOrEqual(12 * 1024 * 1024);
  });

  test('allocateReferenceImageBudgets divides total budget evenly across four oversized photos', () => {
    const budgets = allocateReferenceImageBudgets(
      Array.from({ length: 4 }, () => ({ bytesLength: 6 * 1024 * 1024 })),
      {
        singleTargetBytes: 4 * 1024 * 1024,
        totalTargetBytes: 12 * 1024 * 1024,
      },
    );
    expect(budgets).toEqual([
      3 * 1024 * 1024,
      3 * 1024 * 1024,
      3 * 1024 * 1024,
      3 * 1024 * 1024,
    ]);
  });

  test('passes through a compliant image under target bytes without decoding', () => {
    const bytes = makePngBuffer(1024, 1024, 120 * 1024);
    const { codec, decodeCalls } = createFakeCodec();
    const result = normalizeMediaReferenceImage({
      bytes,
      mimeType: 'image/png',
      constraints: parseModelImageConstraints('MiniMax-H3-Image'),
      codec,
    });

    expect(result.action).toBe(MediaReferenceNormalizationAction.Passthrough);
    expect(result.bytes).toBe(bytes);
    expect(result.mimeType).toBe('image/png');
    expect(decodeCalls).not.toHaveBeenCalled();
  });

  test('re-encodes an 8 MB opaque PNG to high-quality JPEG at original resolution first', () => {
    const bytes = makePngBuffer(2048, 2048, 8 * 1024 * 1024);
    const { codec, jpegCalls } = createFakeCodec({
      transparent: false,
      jpegBytesFor: (_w, _h, quality) => (quality === 92 ? 1_200_000 : 800_000),
    });

    const result = normalizeMediaReferenceImage({
      bytes,
      mimeType: 'image/png',
      constraints: parseModelImageConstraints('MiniMax-H3-Image'),
      codec,
    });

    expect(result.action).toBe(MediaReferenceNormalizationAction.Reencoded);
    expect(result.mimeType).toBe('image/jpeg');
    expect(result.finalBytes).toBe(1_200_000);
    expect(result.finalDimensions).toEqual({ width: 2048, height: 2048 });
    expect(jpegCalls).toEqual([{ width: 2048, height: 2048, quality: 92 }]);
  });

  test('progressively downscales an opaque image when the full-resolution JPEG ladder still exceeds budget', () => {
    const bytes = makePngBuffer(3000, 2000, 9 * 1024 * 1024);
    const { codec, jpegCalls } = createFakeCodec({
      transparent: false,
      jpegBytesFor: (w, h, quality) => Math.round((w * h * quality) / 80),
    });

    const result = normalizeMediaReferenceImage({
      bytes,
      mimeType: 'image/png',
      constraints: parseModelImageConstraints('MiniMax-H3-Image'),
      codec,
    });

    expect(result.action).toBe(MediaReferenceNormalizationAction.Resized);
    expect(result.mimeType).toBe('image/jpeg');
    expect(result.finalBytes).toBeLessThanOrEqual(MEDIA_REFERENCE_TARGET_MAX_BYTES);
    expect(result.finalDimensions!.width).toBeLessThan(3000);
    expect(jpegCalls.slice(0, 3).map(call => call.quality)).toEqual([92, 85, 78]);
  });

  test('keeps transparent PNGs as PNG and downscales without flattening alpha to JPEG', () => {
    const bytes = makePngBuffer(2400, 2400, 9 * 1024 * 1024);
    const { codec, jpegCalls, pngCalls } = createFakeCodec({
      transparent: true,
      pngBytesFor: (w, h) => Math.round(w * h * 1.5),
    });

    const result = normalizeMediaReferenceImage({
      bytes,
      mimeType: 'image/png',
      constraints: parseModelImageConstraints('MiniMax-H3-Image'),
      codec,
    });

    expect(result.mimeType).toBe('image/png');
    expect(result.action).toBe(MediaReferenceNormalizationAction.Resized);
    expect(result.finalBytes).toBeLessThanOrEqual(MEDIA_REFERENCE_TARGET_MAX_BYTES);
    expect(jpegCalls).toHaveLength(0);
    expect(pngCalls.length).toBeGreaterThan(1);
  });

  test('never converts mask images to lossy JPEG', () => {
    const bytes = makePngBuffer(2048, 2048, 5 * 1024 * 1024);
    const { codec, jpegCalls, pngCalls } = createFakeCodec({
      transparent: false,
      pngBytesFor: (w, h) => Math.round(w * h * 1.1),
    });

    const result = normalizeMediaReferenceImage({
      bytes,
      mimeType: 'image/png',
      role: MediaReferenceRole.Mask,
      constraints: parseModelImageConstraints('MiniMax-H3-Image'),
      codec,
    });

    expect(result.mimeType).toBe('image/png');
    expect(result.finalBytes).toBeLessThanOrEqual(MEDIA_REFERENCE_TARGET_MAX_BYTES);
    expect(jpegCalls).toHaveLength(0);
    expect(pngCalls.length).toBeGreaterThan(0);
  });

  test('clamps downscale at wan 240px minimum and fails fast if still oversized', () => {
    const small = makePngBuffer(200, 200, 100 * 1024);
    const { codec: smallCodec } = createFakeCodec();
    expect(() => normalizeMediaReferenceImage({
      bytes: small,
      mimeType: 'image/png',
      constraints: parseModelImageConstraints('wan2.7-image'),
      codec: smallCodec,
    })).toThrow(MediaReferenceError);

    const stubborn = makePngBuffer(480, 480, 8 * 1024 * 1024);
    const { codec: stubbornCodec, jpegCalls } = createFakeCodec({
      transparent: false,
      jpegBytesFor: () => 5 * 1024 * 1024,
    });

    try {
      normalizeMediaReferenceImage({
        bytes: stubborn,
        mimeType: 'image/png',
        constraints: parseModelImageConstraints('wan2.7-image'),
        codec: stubbornCodec,
      });
      expect.unreachable('should fail fast when minDimension prevents further shrinking');
    } catch (error) {
      expect(error).toBeInstanceOf(MediaReferenceError);
      expect((error as MediaReferenceError).code).toBe(MediaReferenceErrorCode.InputTooLarge);
      expect(Math.min(...jpegCalls.map(call => Math.min(call.width, call.height)))).toBeGreaterThanOrEqual(240);
    }
  });

  test('passes through undecodable small WebP but fails fast on oversized undecodable WebP', () => {
    const smallWebp = makeWebpBuffer(800, 600, 500 * 1024);
    const { codec } = createFakeCodec({ empty: true });
    const passed = normalizeMediaReferenceImage({
      bytes: smallWebp,
      mimeType: 'image/webp',
      constraints: parseModelImageConstraints('MiniMax-H3-Image'),
      codec,
    });
    expect(passed.action).toBe(MediaReferenceNormalizationAction.Passthrough);
    expect(passed.mimeType).toBe('image/webp');

    const hugeWebp = makeWebpBuffer(3000, 3000, 9 * 1024 * 1024);
    try {
      normalizeMediaReferenceImage({
        bytes: hugeWebp,
        mimeType: 'image/webp',
        constraints: parseModelImageConstraints('MiniMax-H3-Image'),
        codec,
      });
      expect.unreachable('oversized undecodable WebP should fail fast');
    } catch (error) {
      expect(error).toBeInstanceOf(MediaReferenceError);
      expect((error as MediaReferenceError).code).toBe(MediaReferenceErrorCode.InputTooLarge);
    }
  });

  test('rejects images exceeding the 20 MiB admission cap immediately', () => {
    const oversized = makePngBuffer(1000, 1000, MEDIA_REFERENCE_ADMISSION_MAX_BYTES + 1);
    const { codec, decodeCalls } = createFakeCodec();
    try {
      normalizeMediaReferenceImage({
        bytes: oversized,
        mimeType: 'image/png',
        constraints: parseModelImageConstraints('MiniMax-H3-Image'),
        codec,
      });
      expect.unreachable('should reject above admission cap');
    } catch (error) {
      expect(error).toBeInstanceOf(MediaReferenceError);
      expect((error as MediaReferenceError).code).toBe(MediaReferenceErrorCode.InputTooLarge);
      expect(decodeCalls).not.toHaveBeenCalled();
    }
  });
});
