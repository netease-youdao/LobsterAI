import { afterEach, describe, expect, test, vi } from 'vitest';

import { DshPersistedAttachmentKind } from '../../shared/attachments/constants';
import { formatPastedTextBlock } from '../../shared/cowork/pastedText';
import { extractUserMessageFileAttachments } from '../utils/userMessageFileAttachments';
import {
  buildCopiedMessageHtml,
  copyMessageToClipboard,
  createCopiedMessageImageFile,
  extractCopiedMessageImages,
  resolveMessageCopyText,
  resolveMessageImagesForCopy,
} from './messageClipboard';

const PNG_BASE64 = Buffer.from('png-bytes').toString('base64');
const JPEG_BASE64 = Buffer.from('jpeg-bytes').toString('base64');

describe('resolveMessageCopyText', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const file = {
    kind: DshPersistedAttachmentKind.File,
    attachmentId: `sha256:${'a'.repeat(64)}`,
    name: '产品 介绍.docx',
    bytes: 123,
  };

  test('keeps plain text and existing folder and UNC references byte-for-byte', async () => {
    const content = '  Review\n\nInput Folder: C:\\Work\nInput Files: \\\\server\\share\\Report.pdf';
    const resolve = vi.fn();
    expect(await resolveMessageCopyText({ content }, '输入文件', resolve)).toBe(content);
    expect(resolve).not.toHaveBeenCalled();
  });

  test('keeps paths in both clipboard formats without duplicating the image as a file', async () => {
    const writeTextAndHtml = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('window', { electron: { clipboard: { writeTextAndHtml } } });
    const image = { name: 'photo.png', mimeType: 'image/png', base64Data: PNG_BASE64 };
    const sourceLocalPath = '/Users/alice/A & B.docx';
    const text = await resolveMessageCopyText({
      content: 'Review',
      metadata: { dshAttachments: [
        { ...file, sourceLocalPath },
        { ...file, name: image.name, originalIsImage: true },
      ] },
    }, 'Input Files');
    expect(await copyMessageToClipboard(text, [image])).toBe(true);
    const [payload] = writeTextAndHtml.mock.calls[0];
    expect(payload.text).toBe(`Review\n\nInput Files: ${sourceLocalPath}`);
    expect(payload.html).toContain('Input Files: /Users/alice/A &amp; B.docx');
    expect(extractCopiedMessageImages(payload.html)).toEqual([image]);
  });

  test('a missing managed file does not hide other path cards after pasting and resending', async () => {
    const sourceLocalPath = '/Downloads/new.docx';
    const text = await resolveMessageCopyText({
      content: 'Review\n\nInput Folder: /project',
      metadata: { dshAttachments: [{ ...file, sourceLocalPath }, file] },
    }, 'Input Files', async () => null);
    const parsed = extractUserMessageFileAttachments(text);
    expect(parsed.attachments.map(item => item.path)).toEqual(['/project', sourceLocalPath]);
    expect(parsed.text).toContain(file.name);
  });

  test('copies the macOS source path with the prompt, keeping images out of the file lines', async () => {
    const sourceLocalPath = '/Users/alice/Downloads/产品 介绍.docx';
    const resolvePath = vi.fn();
    const text = await resolveMessageCopyText({
      content: '检查一下有没有错别字',
      metadata: { dshAttachments: [
        { ...file, sourceLocalPath },
        { ...file, name: 'image.png', originalIsImage: true },
      ] },
    }, '输入文件', resolvePath);
    expect(text).toBe(`检查一下有没有错别字\n\n输入文件: ${sourceLocalPath}`);
    expect(resolvePath).not.toHaveBeenCalled();
  });

  test('preserves existing Windows paths and adds each missing file once after expanded text', async () => {
    const block = formatPastedTextBlock({ id: 'block', text: 'Review' });
    const content = block + '\n\nInput Files: C:\\Docs\\A.docx';
    const next = { ...file, sourceLocalPath: 'C:\\Docs\\B.docx' };
    const text = await resolveMessageCopyText({
      content,
      metadata: { dshAttachments: [{ ...file, sourceLocalPath: 'c:/docs/a.docx' }, next, next] },
    }, 'Input Files');
    expect(text).toBe('Review\n\nInput Files: C:\\Docs\\A.docx\nInput Files: C:\\Docs\\B.docx');
  });

  test('uses a single-line saved path for macOS file names containing a newline', async () => {
    const sourceLocalPath = '/Downloads/产品\n介绍.docx';
    const saved = '/data/attachments/产品介绍.docx';
    const text = await resolveMessageCopyText({
      content: '',
      metadata: { dshAttachments: [{ ...file, sourceLocalPath }] },
    }, '输入文件', async () => saved);
    expect(text).toBe(`输入文件: ${saved}`);
  });

  test('uses the saved copy for an older file-only message and falls back to its name if unavailable', async () => {
    const message = { content: '', metadata: { dshAttachments: [file] } };
    const saved = '/data/attachments/产品 介绍.docx';
    const resolvePath = vi.fn().mockResolvedValueOnce(saved).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error());
    expect(await resolveMessageCopyText(message, '输入文件', resolvePath)).toBe(`输入文件: ${saved}`);
    expect(resolvePath).toHaveBeenCalledWith(file);
    expect(await resolveMessageCopyText(message, '输入文件', resolvePath)).toBe(`输入文件: ${file.name}`);
    expect(await resolveMessageCopyText(message, '输入文件', resolvePath)).toBe(`输入文件: ${file.name}`);
  });
});

describe('buildCopiedMessageHtml / extractCopiedMessageImages', () => {
  test('round-trips every image with its name', () => {
    const html = buildCopiedMessageHtml('看看这两张图', [
      { name: 'first "shot".png', mimeType: 'image/png', base64Data: PNG_BASE64 },
      { name: '截屏 <2>.jpg', mimeType: 'image/jpeg', base64Data: JPEG_BASE64 },
    ]);

    expect(extractCopiedMessageImages(html)).toEqual([
      { name: 'first "shot".png', mimeType: 'image/png', base64Data: PNG_BASE64 },
      { name: '截屏 <2>.jpg', mimeType: 'image/jpeg', base64Data: JPEG_BASE64 },
    ]);
  });

  test('escapes the message text so it cannot inject markup', () => {
    const html = buildCopiedMessageHtml('a <img src="data:image/png;base64,AAAA"> & b\nnext', [
      { name: 'real.png', mimeType: 'image/png', base64Data: PNG_BASE64 },
    ]);

    expect(html).toContain('a &lt;img src=&quot;data:image/png;base64,AAAA&quot;&gt; &amp; b<br>next');
    expect(extractCopiedMessageImages(html)).toEqual([
      { name: 'real.png', mimeType: 'image/png', base64Data: PNG_BASE64 },
    ]);
  });

  test('survives the wrapping the OS clipboard adds around HTML', () => {
    const fragment = buildCopiedMessageHtml('', [
      { name: 'shot.png', mimeType: 'image/png', base64Data: PNG_BASE64 },
    ]);
    const html = `<html><body>\r\n<!--StartFragment-->${fragment}<!--EndFragment-->\r\n</body></html>`;

    expect(extractCopiedMessageImages(html)).toEqual([
      { name: 'shot.png', mimeType: 'image/png', base64Data: PNG_BASE64 },
    ]);
  });

  test('ignores HTML that was not written by the message copy button', () => {
    expect(extractCopiedMessageImages(`<p>hi</p><img src="data:image/png;base64,${PNG_BASE64}">`)).toEqual([]);
    expect(extractCopiedMessageImages('<p>data-lobsterai-copied-message</p><img src="data:image/png;base64,AAAA">')).toEqual([]);
    expect(extractCopiedMessageImages('')).toEqual([]);
  });

  test('skips non-image and remote sources', () => {
    const html = '<div data-lobsterai-copied-message="1">'
      + '<img src="https://example.com/a.png">'
      + '<img src="data:text/html;base64,PGI+">'
      + `<img src="data:image/webp;base64,${PNG_BASE64}">`
      + '</div>';

    expect(extractCopiedMessageImages(html)).toEqual([
      { name: 'image-1', mimeType: 'image/webp', base64Data: PNG_BASE64 },
    ]);
  });
});

describe('createCopiedMessageImageFile', () => {
  test('decodes the image into a typed file', async () => {
    const file = createCopiedMessageImageFile({ name: 'shot.png', mimeType: 'image/png', base64Data: PNG_BASE64 });

    expect(file.name).toBe('shot.png');
    expect(file.type).toBe('image/png');
    expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('png-bytes');
  });
});

describe('resolveMessageImagesForCopy', () => {
  test('prefers the original file over the stored preview', async () => {
    const readFileAsDataUrl = vi.fn(async () => ({ success: true, dataUrl: `data:image/png;base64,${PNG_BASE64}` }));

    const images = await resolveMessageImagesForCopy([
      { name: 'shot.png', mimeType: 'image/jpeg', base64Data: JPEG_BASE64, originalMimeType: 'image/png', localPath: '/tmp/shot.png' },
    ], readFileAsDataUrl);

    expect(readFileAsDataUrl).toHaveBeenCalledWith('/tmp/shot.png');
    expect(images).toEqual([{ name: 'shot.png', mimeType: 'image/png', base64Data: PNG_BASE64 }]);
  });

  test('reads retainedOriginalPath for pasted screenshots when localPath is absent', async () => {
    const readFileAsDataUrl = vi.fn(async () => ({ success: true, dataUrl: `data:image/png;base64,${PNG_BASE64}` }));

    const images = await resolveMessageImagesForCopy([
      {
        name: 'pasted.png',
        mimeType: 'image/jpeg',
        base64Data: JPEG_BASE64,
        originalMimeType: 'image/png',
        retainedOriginalPath: '/appData/cowork-image-originals/s1/abc.png',
      },
    ], readFileAsDataUrl);

    expect(readFileAsDataUrl).toHaveBeenCalledWith('/appData/cowork-image-originals/s1/abc.png');
    expect(images).toEqual([{ name: 'pasted.png', mimeType: 'image/png', base64Data: PNG_BASE64 }]);
  });

  test('keeps the recorded image type when the original reads back untyped', async () => {
    const readFileAsDataUrl = async () => ({ success: true, dataUrl: `data:application/octet-stream;base64,${PNG_BASE64}` });

    const images = await resolveMessageImagesForCopy([
      { name: 'shot.heic', mimeType: 'image/jpeg', base64Data: JPEG_BASE64, originalMimeType: 'image/heic', localPath: '/tmp/shot.heic' },
    ], readFileAsDataUrl);

    expect(images).toEqual([{ name: 'shot.heic', mimeType: 'image/heic', base64Data: PNG_BASE64 }]);
  });

  test('falls back to the stored image when the original is missing', async () => {
    const readFileAsDataUrl = vi.fn()
      .mockResolvedValueOnce({ success: false })
      .mockRejectedValueOnce(new Error('ENOENT'));

    const images = await resolveMessageImagesForCopy([
      { name: 'gone.png', mimeType: 'image/jpeg', base64Data: JPEG_BASE64, localPath: '/tmp/gone.png' },
      { name: 'broken.png', mimeType: 'image/png', base64Data: PNG_BASE64, localPath: '/tmp/broken.png' },
      { name: '', mimeType: 'image/png', base64Data: PNG_BASE64 },
    ], readFileAsDataUrl);

    expect(images).toEqual([
      { name: 'gone.png', mimeType: 'image/jpeg', base64Data: JPEG_BASE64 },
      { name: 'broken.png', mimeType: 'image/png', base64Data: PNG_BASE64 },
      { name: 'image-3', mimeType: 'image/png', base64Data: PNG_BASE64 },
    ]);
  });

  test('drops images that have no usable data', async () => {
    expect(await resolveMessageImagesForCopy([
      { name: 'empty.png', mimeType: 'image/png', base64Data: '' },
      { name: 'not-image.bin', mimeType: 'application/octet-stream', base64Data: PNG_BASE64 },
    ])).toEqual([]);
  });
});
