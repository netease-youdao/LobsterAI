import { createHash } from 'crypto';
import { expect, test } from 'vitest';

import { stableJson } from './canonical';
import { importSnapshotJson } from './remoteImportPartEncoding';

test('matches the server import digest for all C0 characters, literal escapes and Unicode', () => {
  const esc = String.fromCharCode(27);
  const controls = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join('');
  const payload = { records: [{
    z: '中文😀' + controls,
    a: '\\u001b | ' + esc + ' | ' + '\\\\u001b | ' + '\\' + esc,
    [esc]: '\\u000b',
  }] };
  const encoded = importSnapshotJson(payload);
  // RemoteValues.hash(readMap(json)) with the server's Jackson 2.13.5 ObjectMapper.
  expect(createHash('sha256').update(encoded).digest('hex'))
    .toBe('2f12254220e685d6498d1b747e20672f97b0941cae94aea8aaf6e749bf1931e9');
  expect(JSON.parse(encoded)).toEqual(payload);
  expect(encoded).not.toBe(stableJson(payload));
});

test('keeps ordinary existing snapshots and literal escape sequences byte-for-byte compatible', () => {
  const payload = { records: [{ text: '路径、\n\t😀' + String.raw`\u001b \u000f \\u001f`, sequence: '41' }] };
  expect(importSnapshotJson(payload)).toBe(stableJson(payload));
});
