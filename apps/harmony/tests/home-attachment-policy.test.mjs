import test from 'node:test';
import assert from 'node:assert/strict';
import { albumMediaKind, fitSelection, readSelection } from '../entry/src/main/ets/model/HomeAttachmentPolicy.ts';

const attachment = (id, image = false) => ({ id, label:id, uri:id, image });

test('album recognizes video and image extensions or provider paths, and rejects unrelated data', () => {
  assert.equal(albumMediaKind('现场.MOV', 'file://media/Photo/42'), 'video');
  assert.equal(albumMediaKind('unknown', 'file://media/VIDEO/42'), 'video');
  assert.equal(albumMediaKind('合影.HEIC', 'file://media/Photo/43'), 'image');
  assert.equal(albumMediaKind('unknown', 'file://media/image/43'), 'image');
  assert.equal(albumMediaKind('notes.pdf', 'file://media/Photo/3?next=/video/1'), '');
});

test('deduplicate before capping ten, retain good items in picker order', async () => {
  const seen = [];
  const uris = ['0', '0', ...Array.from({length:11}, (_,i) => String(i+1))];
  const result = await readSelection(uris, async uri => {
    seen.push(uri);
    if (uri === '4') throw new Error('unreadable');
    return attachment(uri);
  }, () => true);
  assert.deepEqual(seen, ['0','1','2','3','4','5','6','7','8','9']);
  assert.deepEqual(result.items.map(a => a.id), ['0','1','2','3','5','6','7','8','9']);
  assert.equal(result.failed, true);
  assert.equal(result.truncated, true);
});

test('timeout skips the stalled item and its late result cannot enter the batch', async () => {
  let finish, stillReading;
  const slow = new Promise(resolve => { finish = resolve; });
  const result = await readSelection(['slow','good'], (uri, active) => {
    if (uri !== 'slow') return Promise.resolve(attachment(uri));
    stillReading = active;
    return slow;
  }, () => true, 10);
  assert.equal(stillReading(), false);
  finish(attachment('slow'));
  await slow;
  assert.deepEqual(result.items.map(a => a.id), ['good']);
  assert.equal(result.failed, true);
});

test('cancel or switch destinations while reading does not deliver the stale item or start another read', async () => {
  let current = true, finish;
  const seen = [];
  const work = readSelection(['old', 'next'], uri => {
    seen.push(uri);
    return new Promise(resolve => { finish = resolve; });
  }, () => current);
  current = false;
  finish(attachment('old'));
  assert.deepEqual((await work).items, []);
  assert.deepEqual(seen, ['old']);
});

test('recheck remaining slots and the image cap independently without dropping valid videos', () => {
  const items = [attachment('a',true),attachment('b',true),attachment('movie'),attachment('file')];
  const result = fitSelection(items, 2, 9);
  assert.deepEqual(result.items.map(a => a.id), ['a','movie']);
  assert.equal(result.fileLimit, true);
  assert.equal(result.imageLimit, true);
  const full = fitSelection(items, 0, 0);
  assert.deepEqual(full.items, []);
  assert.equal(full.fileLimit, true);
});
