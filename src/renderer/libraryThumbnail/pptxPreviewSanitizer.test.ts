import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';

import { sanitizePptxForPreview } from './pptxPreviewSanitizer';

async function buildZipBuffer(entries: Record<string, string>): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [entryPath, content] of Object.entries(entries)) {
    zip.file(entryPath, content);
  }
  return await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

describe('sanitizePptxForPreview', () => {
  it('strips dangling [Content_Types].xml Override entries while preserving existing parts', async () => {
    const input = await buildZipBuffer({
      '[Content_Types].xml':
        '<?xml version="1.0" encoding="UTF-8"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
        + '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
        + '<Override PartName="/ppt/slideMasters/slideMaster2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
        + '<Override PartName=\'/ppt/slideMasters/slideMaster3.xml\' ContentType=\'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml\'></Override>'
        + '</Types>',
      'ppt/presentation.xml': '<p:presentation/>',
      'ppt/slideMasters/slideMaster1.xml': '<p:sldMaster/>',
    });

    const sanitized = await sanitizePptxForPreview(input);
    expect(sanitized).not.toBe(input);

    const parsed = await JSZip.loadAsync(sanitized);
    const contentTypes = await parsed.file('[Content_Types].xml')!.async('string');
    expect(contentTypes).toContain('/ppt/presentation.xml');
    expect(contentTypes).toContain('/ppt/slideMasters/slideMaster1.xml');
    expect(contentTypes).not.toContain('slideMaster2.xml');
    expect(contentTypes).not.toContain('slideMaster3.xml');
  });

  it('returns the original ArrayBuffer reference when all Override entries exist', async () => {
    const input = await buildZipBuffer({
      '[Content_Types].xml':
        '<?xml version="1.0" encoding="UTF-8"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
        + '</Types>',
      'ppt/presentation.xml': '<p:presentation/>',
    });

    const sanitized = await sanitizePptxForPreview(input);
    expect(sanitized).toBe(input);
  });

  it('returns short or malformed buffers unchanged without throwing', async () => {
    const tiny = new Uint8Array([1, 2, 3]).buffer;
    expect(await sanitizePptxForPreview(tiny)).toBe(tiny);

    const invalid = new Uint8Array(64).fill(0x41).buffer;
    expect(await sanitizePptxForPreview(invalid)).toBe(invalid);
  });
});
