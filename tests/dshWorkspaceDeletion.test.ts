import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test } from 'vitest';

test('binds literal rm arguments to the workspace and original target identities', async () => {
  const { workspaceDeletion } = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/workspace-deletion.mjs')).href);
  const dir = mkdtempSync(path.join(tmpdir(), 'lobster-workspace-delete-'));
  try {
    const root = path.join(dir, 'workspace');
    mkdirSync(root);
    const file = path.join(root, '示例.txt');
    writeFileSync(file, 'original');
    mkdirSync(path.join(root, 'subdir'));
    symlinkSync(dir, path.join(root, 'outside'), 'dir');
    const command = '/bin/rm -rf -- ./示例.txt subdir';
    const proof = workspaceDeletion(command, root);
    expect(proof).toMatchObject({ targets: ['示例.txt', 'subdir'], recursive: true });
    expect(workspaceDeletion(command, root)).toEqual(proof);
    for (const invalid of ['rm *', 'rm /etc', 'rm ../workspace/示例.txt', 'rm outside/workspace/示例.txt', 'rm subdir/.',
      'rm ./', 'rm 示例.txt; pwd', 'rm 示例.txt\npwd', 'mv 示例.txt subdir', 'rm "$TARGET"']) {
      expect(workspaceDeletion(invalid, root)).toBeUndefined();
    }
    const missing = workspaceDeletion('rm -f missing.txt', root);
    expect(missing.targets).toEqual(['missing.txt']);
    writeFileSync(path.join(root, 'missing.txt'), 'new');
    expect(workspaceDeletion('rm -f missing.txt', root).fingerprint).not.toBe(missing.fingerprint);
    renameSync(file, path.join(root, 'original'));
    writeFileSync(file, 'replacement');
    expect(workspaceDeletion(command, root)?.fingerprint).not.toEqual(proof.fingerprint);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
