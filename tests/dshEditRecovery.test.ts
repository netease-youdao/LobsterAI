import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from 'vitest';

const entry = path.resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-util-file-operations/lib/index.js');

test.skipIf(!existsSync(entry))('edit recovery preserves native creation permissions, existing file modes and version checks', async () => {
  const { fileOperation } = await import(pathToFileURL(entry).href);
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-edit-'));
  const env = { fs, path, platform: process.platform, cwd };
  const target = { path: path.join(cwd, 'sample.txt'), display: 'sample.txt' };
  const original = 'original value';
  try {
    await fileOperation({ ...target, op: 'write', content: original, basisMaxBytes: 0 }, env);
    if (process.platform !== 'win32') {
      expect((await fs.stat(target.path)).mode & 0o777).toBe(0o644 & ~process.umask());
      await fs.chmod(target.path, 0o600);
    }
    const { version } = await fileOperation({ ...target, op: 'stat' }, env);
    const edit = (oldString: string, newString: string) => fileOperation({
      ...target, op: 'edit', expected: version, edit: { oldString, newString },
    }, env);
    await expect(edit('1: original value', 'changed')).rejects.toThrow('Possible match near line 1');
    await expect(edit(original, original)).resolves.toMatchObject({ version, before: original, after: original });
    await edit(original, 'changed');
    await expect(edit('changed', 'stale')).rejects.toMatchObject({ code: 'FS_STALE_VERSION' });
    expect(await fs.readFile(target.path, 'utf8')).toBe('changed');
    if (process.platform !== 'win32') expect((await fs.stat(target.path)).mode & 0o777).toBe(0o600);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
