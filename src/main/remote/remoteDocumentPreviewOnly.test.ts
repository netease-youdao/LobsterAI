import { expect, it } from 'vitest';

import { documentRasterPdf } from './remoteDocumentPreviewOnly';

it('writes a readable image-only PDF with independent page dimensions and no interactive document objects', async () => {
  const pixels = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJoASmD/2Q==', 'base64');
  const output = documentRasterPdf([
    { width: 3, height: 2, widthPoints: 300, heightPoints: 200, pixels },
    { width: 3, height: 2, widthPoints: 240, heightPoints: 160, pixels },
  ]);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({ data: new Uint8Array(output), isEvalSupported: false }).promise;
  try {
    expect(document.numPages).toBe(2);
    expect(await document.getAttachments()).toBeNull();
    expect(await document.getJSActions()).toBeNull();
    for (const [index, dimensions] of [[300, 200], [240, 160]].entries()) {
      const page = await document.getPage(index + 1);
      expect(page.view).toEqual([0, 0, ...dimensions]);
      expect(await page.getAnnotations()).toEqual([]);
      expect((await page.getTextContent()).items).toEqual([]);
      expect((await page.getOperatorList()).fnArray).toContain(pdfjs.OPS.paintImageXObject);
    }
  } finally { await document.destroy(); }
});
