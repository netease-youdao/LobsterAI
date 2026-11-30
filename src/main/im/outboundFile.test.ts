import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { deliverImReplyFiles, ImFileDeliveryError } from './outboundFile';

let root: string;
let work: string;
const bytes = Buffer.from([0, 1, 128, 255]);
const name = '测试 (1).pdf';
const receipt = { messageId: 'native-receipt' };
const send = vi.fn(async () => receipt);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'im-files-'));
  work = path.join(root, 'workspace');
  await mkdir(work);
  await writeFile(path.join(work, name), bytes);
  send.mockClear();
});
afterEach(() => rm(root, { recursive: true, force: true }));

test('delivers explicit and Markdown references to the same file once with the original bytes', async () => {
  const text = `下载 [报告](<./${name}>)\nMEDIA:${pathToFileURL(path.join(work, name)).href}`;
  await expect(deliverImReplyFiles(text, work, send)).resolves.toEqual({ text: '下载 报告', receipt });
  expect(send).toHaveBeenCalledExactlyOnceWith({ name, dataBase64: bytes.toString('base64') });
  await expect(deliverImReplyFiles('MEDIA:`./' + name + '`', work, send)).resolves.toEqual({ text: '', receipt });
});

test('leaves links to the web, code examples and non-files intact', async () => {
  const text = '[网页](https://example.org/a.pdf)\n[说明](./missing.md)\n\n```\nMEDIA:' + name + '\n```';
  expect((await deliverImReplyFiles(text, work, send)).text).toBe(text);
  expect(send).not.toHaveBeenCalled();
});

test('confines attachments to the real workspace, including directory junctions', async () => {
  const other = path.join(root, 'other');
  await mkdir(other);
  await writeFile(path.join(other, 'private.pdf'), bytes);
  await symlink(other, path.join(work, 'link'), 'junction');
  for (const ref of ['../other/private.pdf', 'link/private.pdf']) {
    await expect(deliverImReplyFiles('MEDIA:' + ref, work, send)).rejects.toBeInstanceOf(ImFileDeliveryError);
  }
  expect(send).not.toHaveBeenCalled();
});

test('propagates native delivery failure with the affected filename', async () => {
  send.mockRejectedValueOnce(new Error('platform refused the upload'));
  await expect(deliverImReplyFiles('MEDIA:' + name, work, send)).rejects.toMatchObject({ fileName: name });
});
test('preserves a literal percent in a workspace filename', async () => {
  const percentName = '进度 100%.txt';
  await writeFile(path.join(work, percentName), bytes);
  await deliverImReplyFiles('MEDIA:' + percentName, work, send);
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: percentName, dataBase64: bytes.toString('base64') });
});
