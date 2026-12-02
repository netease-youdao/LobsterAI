import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { expect, test } from 'vitest';

import { findWeixinQuotedFiles, parseWeixinFileKeys } from './weixinFileReferences';

test('restores existing files from the referenced upload in the same session', () => {
  const db = new Database(':memory:');
  const key = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  const file = { localPath: fileURLToPath(import.meta.url), name: 'notes.txt', mimeType: 'text/plain' };
  const first = { ...file, weixinFileKeys: [key, other] };
  try {
    db.exec('CREATE TABLE cowork_messages(session_id TEXT, type TEXT, metadata TEXT, created_at INTEGER)');
    const insert = db.prepare("INSERT INTO cowork_messages VALUES (?, 'user', ?, 1)");
    insert.run('this-chat', JSON.stringify({ localMediaAttachments: [
      first, { ...first, localPath: first.localPath + '.removed' }, file,
    ] }));
    insert.run('this-chat', '{');
    insert.run('other-chat', JSON.stringify({ localMediaAttachments: [{ ...first, name: 'unrelated.txt' }] }));
    expect(findWeixinQuotedFiles(db, 'this-chat', [key, other])).toEqual([file]);
    expect(findWeixinQuotedFiles(db, 'this-chat', ['c'.repeat(64)])).toEqual([]);
    expect(parseWeixinFileKeys([key, key, null, 'filename.txt'])).toEqual([key]);
  } finally {
    db.close();
  }
});
