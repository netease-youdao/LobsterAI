import { describe, expect, test } from 'vitest';

import {
  AttachmentIntakeErrorCode,
  DshImageMediaType,
} from '../../../shared/attachments/constants';
import {
  type ClipboardBackend,
  CONCEALED_CLIPBOARD_FORMATS,
  readClipboardImageBytes,
} from './clipboardImageReader';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const GIF_1X1 = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64',
);

function createMockClipboard(options: {
  formats?: string[];
  buffers?: Record<string, Buffer>;
  imagePng?: Buffer;
  imageSize?: { width: number; height: number };
}): ClipboardBackend {
  const formats = options.formats ?? [];
  const buffers = options.buffers ?? {};
  return {
    availableFormats: () => formats,
    has: (format) => formats.includes(format) || Object.prototype.hasOwnProperty.call(buffers, format),
    readBuffer: (format) => buffers[format] ?? Buffer.alloc(0),
    readImage: () => ({
      isEmpty: () => !options.imagePng || options.imagePng.byteLength === 0,
      toPNG: () => options.imagePng ?? Buffer.alloc(0),
      getSize: () => options.imageSize ?? { width: 0, height: 0 },
    }),
  };
}

describe('clipboardImageReader', () => {
  test('rejects concealed password-manager clipboard payloads', () => {
    for (const marker of CONCEALED_CLIPBOARD_FORMATS) {
      const backend = createMockClipboard({
        formats: [marker, 'public.png'],
        buffers: { 'public.png': PNG_1X1 },
      });
      const result = readClipboardImageBytes(backend, 'darwin');
      expect(result).toMatchObject({
        ok: false,
        errorCode: AttachmentIntakeErrorCode.ClipboardConcealed,
      });
    }
  });

  test('preserves lossless GIF over PNG on macOS pasteboard', () => {
    const backend = createMockClipboard({
      formats: ['com.compuserve.gif', 'public.png'],
      buffers: {
        'com.compuserve.gif': GIF_1X1,
        'public.png': PNG_1X1,
      },
    });
    const result = readClipboardImageBytes(backend, 'darwin');
    expect(result).toMatchObject({
      ok: true,
      mimeType: DshImageMediaType.Gif,
      bytes: GIF_1X1,
      width: 1,
      height: 1,
    });
  });

  test('verifies magic bytes and skips corrupted pasteboard buffers to fall back to readImage PNG', () => {
    const backend = createMockClipboard({
      formats: ['public.png', 'public.tiff'],
      buffers: {
        'public.png': Buffer.from('not-actually-a-png'),
      },
      imagePng: PNG_1X1,
      imageSize: { width: 1, height: 1 },
    });
    const result = readClipboardImageBytes(backend, 'darwin');
    expect(result).toMatchObject({
      ok: true,
      mimeType: DshImageMediaType.Png,
      bytes: PNG_1X1,
      width: 1,
      height: 1,
    });
  });

  test('returns ClipboardEmpty when pasteboard has no image', () => {
    const backend = createMockClipboard({
      formats: ['text/plain'],
    });
    const result = readClipboardImageBytes(backend, 'darwin');
    expect(result).toMatchObject({
      ok: false,
      errorCode: AttachmentIntakeErrorCode.ClipboardEmpty,
    });
  });
});
