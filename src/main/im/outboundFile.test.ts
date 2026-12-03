import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { deliverImReplyFiles, ImFileDeliveryError, recoverWeixinFileReply } from './outboundFile';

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

test('recovers a single requested Weixin image from offered workspace aliases', async () => {
  const first = path.join(work, '小狗.jpg');
  const alias = path.join(work, 'dog.jpg');
  await writeFile(first, bytes);
  await writeFile(alias, bytes);
  const offer = ['图片在这儿，两份同一个文件：', '', '- `' + first + '`', '- `' + alias + '`（ASCII 名）',
    '', '源文件仍在 `~/Desktop/小狗.jpg`。'].join('\n');
  const request = '把这张图片发给我';
  expect(await recoverWeixinFileReply('描述这张图', offer, work)).toBe(offer);
  const example = '```\n' + offer + '\n```';
  expect(await recoverWeixinFileReply(request, example, work)).toBe(example);
  const reply = await recoverWeixinFileReply(request, offer, work);
  await deliverImReplyFiles(reply, work, send);
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: '小狗.jpg', dataBase64: bytes.toString('base64') });
  await writeFile(alias, 'another image');
  expect(await recoverWeixinFileReply(request, offer, work)).toBe(offer);
});

test('delivers the explicitly requested named file from a bold code path in a Weixin reply', async () => {
  const target = path.join(work, 'providers-export.json');
  await writeFile(target, bytes);
  const reply = '文件已找到并复制到工作区：\n\n**`' + target + '`**\n- 原路径 `~/Desktop/providers-export.json`';
  const recovered = await recoverWeixinFileReply('把桌面上的providers-export.json文件发给我', reply, work);
  await deliverImReplyFiles(recovered, work, send);
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: 'providers-export.json', dataBase64: bytes.toString('base64') });
  expect(await recoverWeixinFileReply('把桌面上的other.json文件发给我', reply, work)).toBe(reply);
});

test('uploads workspace images linked with the desktop preview scheme', async () => {
  const target = path.join(work, '小狗.jpg');
  await writeFile(target, bytes);
  const link = pathToFileURL(target).href.replace(/^file:/, 'localfile:');
  await deliverImReplyFiles('![小狗](' + link + ')', work, send);
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: '小狗.jpg', dataBase64: bytes.toString('base64') });
});

test('resolves a selected table row only within a pending send request', async () => {
  const name = 'report.json';
  await writeFile(path.join(work, name), bytes);
  const ask = { type: 'user', content: '把我电脑桌面上的杰森文件发送给我' };
  const table = { type: 'assistant', content: '| 文件 | 说明 |\n|---|---|\n| `report.json` | 已在工作区 |\n| 其他 | 文件 |' };
  const reply = '工作区副本：`' + path.join(work, name) + '`；源文件在桌面。';
  const selection = '就是你表格里的第一个文件';
  await deliverImReplyFiles(await recoverWeixinFileReply(selection, reply, work, [ask, table]), work, send);
  expect(send).toHaveBeenCalledExactlyOnceWith({ name, dataBase64: bytes.toString('base64') });
  for (const content of ['介绍这些文件', '不要发给我', '把文件列出来，不要发给我', '把文件发给我？']) {
    expect(await recoverWeixinFileReply(selection, reply, work, [{ ...ask, content }, table])).toBe(reply);
  }
  expect(await recoverWeixinFileReply('表格里的第二个文件', reply, work, [ask, table])).toBe(reply);
});
