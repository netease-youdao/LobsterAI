import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { saveInboundFile } from './inboundFile';

test('keeps distinct attachments inside the workspace and preserves binary data and extensions on long Unicode filenames', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'inbound-file-'));
  try {
    const name = '../' + '验收'.repeat(80) + '.pdf';
    const bytes = Buffer.from([0, 255, 10, 127]);
    const [first, second] = await Promise.all([bytes.toString('base64'), ''].map(data => saveInboundFile(cwd, name, data)));
    expect(first).not.toBe(second);
    expect(path.relative(cwd, first).split(path.sep).slice(0, 3)).toEqual(['.cowork-temp', 'attachments', 'im']);
    expect(path.extname(first)).toBe('.pdf');
    expect(Buffer.byteLength(path.basename(first))).toBeLessThanOrEqual(240);
    expect(await readFile(first)).toEqual(bytes);
    expect((await readFile(second)).length).toBe(0);
    expect(path.basename(await saveInboundFile(cwd, '..\\CON.txt', ''))).toBe('_CON.txt');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
