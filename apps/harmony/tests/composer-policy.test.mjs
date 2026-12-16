import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { editorHeightLimit, insertEditorNewline, canImportAlbumMedia, composerCanSubmit, minimumEditorHeight } from '../entry/src/main/ets/model/ComposerPolicy.ts';

test('visible editor space reserves a row for attachments and respects both bounds', () => {
  assert.equal(editorHeightLimit(720, true), 180);
  assert.equal(editorHeightLimit(420, true), 120);
  assert.equal(editorHeightLimit(220, false), 44);
});

test('newline inserts at the caret or replaces a selection in either direction', () => {
  assert.equal(insertEditorNewline('甲乙丙', 1, 1), '甲\n乙丙');
  assert.equal(insertEditorNewline('甲乙丙', 1, 3), '甲\n');
  assert.equal(insertEditorNewline('甲乙丙', 3, 1), '甲\n');
  assert.equal(insertEditorNewline('甲乙丙', 30, 30), '甲乙丙\n');
});

test('local album video cap is inclusive and does not limit source image size', () => {
  const limit = 64 * 1024 * 1024;
  assert.equal(canImportAlbumMedia(0, false), false);
  assert.equal(canImportAlbumMedia(limit, true), true);
  assert.equal(canImportAlbumMedia(limit + 1, true), false);
  assert.equal(canImportAlbumMedia(limit + 1, false), true);
});

test('the send button accepts attachment-only drafts', () => {
  const can = (draft, count, allowed = true, generating = false, picking = false) =>
    composerCanSubmit(allowed, generating, picking, draft, count);
  assert.equal(can('  \n', 0), false);
  assert.equal(can('  ', 1), true);
  assert.equal(can('任务', 0), true);
  assert.equal(can('任务', 1, false), false);
  assert.equal(can('任务', 1, true, true), false);
  assert.equal(can('任务', 1, true, false, true), false);
});

test('inline and expanded composer keyboards insert a newline and leave submission to the send button', () => {
  const source = readFileSync(new URL('../entry/src/main/ets/components/HomeComposer.ets', import.meta.url), 'utf8');
  const editor = source.split('textEditor(full:')[1].split('.onTextSelectionChange')[0];
  assert.match(editor, /\.enterKeyType\(EnterKeyType\.NEW_LINE\)/);
  assert.doesNotMatch(editor, /\.onSubmit\(|EnterKeyType\.(Done|Send)/);
});

test('minimum editor height includes the scaled line and Android home or detail padding', () => {
  assert.equal(minimumEditorHeight(23, true), 44);
  assert.equal(minimumEditorHeight(23, false), 47);
  assert.equal(minimumEditorHeight(46, true), 67);
});
