import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { previewDocument } from '../src/main/libs/dsh/previewDocument';
import { previewInteraction } from '../src/shared/dshEngine/workbench';

test('only local regular deliverables under the canonical project directory can open', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'wb-document-'));
  try {
    const root = path.join(directory, 'workspace');
    mkdirSync(root);
    const name = '总结 1.PPTX';
    const file = path.join(root, name);
    writeFileSync(file, '');
    const outside = path.join(directory, name);
    writeFileSync(outside, '');
    await expect(previewDocument(root, name)).resolves.toBe(realpathSync(file));
    await expect(previewDocument(root, file)).resolves.toBe(realpathSync(file));
    for (const local of ['page.html', 'film.mp4', 'image.png', 'cover.jpg', 'README.md', 'result.pdf']) {
      const target = path.join(root, local);
      writeFileSync(target, '');
      await expect(previewDocument(root, local)).resolves.toBe(realpathSync(target));
    }
    writeFileSync(path.join(root, 'build.sh'), '');
    await expect(previewDocument(root, 'build.sh')).resolves.toBeNull();
    mkdirSync(path.join(root, 'directory.docx'));
    for (const candidate of [outside, '../' + name, 'missing.docx', 'directory.docx', 'https://a/b.xlsx', 'a.txt', '//share/a.xlsx']) {
      await expect(previewDocument(root, candidate)).resolves.toBeNull();
    }
    const link = path.join(root, 'alias');
    symlinkSync(directory, link, 'junction');
    await expect(previewDocument(root, path.join(link, name))).resolves.toBeNull();
    writeFileSync(path.join(directory, 'other.html'), '');
    await expect(previewDocument(root, path.join(link, 'other.html'))).resolves.toBeNull();
    expect(previewInteraction({ documentPath: file })).toBeNull();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
