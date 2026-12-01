import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  readDshLocalFileAttachment,
  resolveDshLocalFileAttachmentPath,
} from './dshLocalAttachmentReader';

const VALID_SHA = 'a'.repeat(64);

describe('dshLocalAttachmentReader', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  test('resolves and reads content-addressed files inside DSH_HOME/attachments/v1/files', async () => {
    const dshHome = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-dsh-attach-'));
    tempDirs.push(dshHome);

    const targetDir = path.join(dshHome, 'attachments', 'v1', 'files', VALID_SHA.slice(0, 2), VALID_SHA);
    await fs.mkdir(targetDir, { recursive: true });
    const payload = Buffer.from('verbatim report contents');
    await fs.writeFile(path.join(targetDir, 'report.txt'), payload);

    const ref = {
      attachmentId: `sha256:${VALID_SHA}`,
      name: 'report.txt',
      bytes: payload.byteLength,
    };
    const resolved = resolveDshLocalFileAttachmentPath(dshHome, ref);
    expect(resolved).toBe(path.join(targetDir, 'report.txt'));

    const loaded = await readDshLocalFileAttachment(dshHome, ref);
    expect(loaded).toEqual(payload);
  });

  test('rejects malformed digests and path traversal leaf names', () => {
    expect(resolveDshLocalFileAttachmentPath('/tmp/dsh', {
      attachmentId: 'sha256:not-hex',
      name: 'report.txt',
      bytes: 10,
    })).toBeNull();

    expect(resolveDshLocalFileAttachmentPath('/tmp/dsh', {
      attachmentId: `sha256:${VALID_SHA}`,
      name: '../secret.txt',
      bytes: 10,
    })).toBeNull();

    expect(resolveDshLocalFileAttachmentPath('/tmp/dsh', {
      attachmentId: `sha256:${VALID_SHA}`,
      name: 'nested/file.txt',
      bytes: 10,
    })).toBeNull();

    expect(resolveDshLocalFileAttachmentPath('/tmp/dsh', {
      attachmentId: `sha256:${VALID_SHA}`,
      name: 'nested\\file.txt',
      bytes: 10,
    })).toBeNull();
  });
});
