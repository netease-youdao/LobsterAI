import { isAbsolute } from 'node:path';

import { expect, test, vi } from 'vitest';

import { DSH_MAX_AUTO_STAGE_FILE_BYTES } from '../../../shared/attachments/constants';
import { previewInteraction } from '../../../shared/dshEngine/workbench';
import { readPreviewDrop, validPreviewDrop } from './previewDrop';

test('native files cross by path, protected and virtual files are read in the drop event', async () => {
  const local = new File(['local'], 'notes.txt');
  const wechat = new File(['protected'], 'photo.png', { type: 'image/png' });
  const virtual = new File(['virtual'], 'draft.md');
  const files = [local, wechat, virtual];
  const reads = files.map(file => vi.spyOn(file, 'arrayBuffer'));
  const result = readPreviewDrop(files as unknown as FileList, file => {
    if (file === wechat) return '/Users/user/Library/Containers/com.tencent.xinWeChat/Data/photo.png';
    if (file === local) return '/tmp/notes.txt';
    return '';
  });
  expect(reads.map(read => read.mock.calls.length)).toEqual([0, 1, 1]);
  const entries = await result;
  expect(entries[0]).toEqual({ name: 'notes.txt', path: '/tmp/notes.txt', type: '' });
  expect(entries[1].bytes?.byteLength).toBe(9);
  expect(entries[2].bytes?.byteLength).toBe(7);
  expect(validPreviewDrop(entries, isAbsolute)).toBe(true);
  expect(previewInteraction({ droppedFiles: entries })).toBeNull();
});

test('an unreadable file still reaches the composer error path without unbounded reads', async () => {
  const stale = new File(['data'], 'lost.bin');
  const large = new File(['data'], 'large.bin');
  Object.defineProperty(large, 'size', { value: DSH_MAX_AUTO_STAGE_FILE_BYTES });
  vi.spyOn(stale, 'arrayBuffer').mockRejectedValueOnce(new Error('stale handle'));
  const read = vi.spyOn(large, 'arrayBuffer');
  const result = await readPreviewDrop([stale, large] as unknown as FileList, () => '');
  expect(read).not.toHaveBeenCalled();
  expect(result.map(f => [f.name, f.bytes])).toEqual([['lost.bin', undefined], ['large.bin', undefined]]);
});

test('rejects malformed transfers and relative file paths before forwarding to the host', () => {
  const file = { name: 'a', path: '/tmp/a', type: 'text/plain' };
  for (const value of [null, [], [null], [file.path], [file, { ...file, path: '../b' }],
    [{ ...file, name: '' }], [{ ...file, path: '/tmp/a\0b' }], [{ ...file, bytes: { byteLength: 9 } }]]) {
    expect(validPreviewDrop(value, isAbsolute)).toBe(false);
  }
});
