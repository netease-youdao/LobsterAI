import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inputAssetPath, inputFileEnabled, inputImageColumns, inputImageEnabled,
  isDirectoryAttachment, matchesInputFile, userAttachmentGroups
} from '../entry/src/main/ets/model/InputAttachment.ts';

test('image groups wrap at two or three columns without crossing files or unavailable images', () => {
  const photo = {type:'attachment', availability:'ready', assetId:'a', mimeType:'image/png'};
  const files = [photo, photo, {...photo, mimeType:'application/pdf'}, photo,
    {...photo, availability:'desktop_only'}, photo, photo, photo];
  const groups = userAttachmentGroups(files, inputImageEnabled);
  assert.deepEqual(groups.map(group => group.length), [2, 1, 1, 1, 3]);
  assert.deepEqual(groups.flat(), files);
  assert.deepEqual([2, 3, 4, 5, 6, 10].map(inputImageColumns), [2, 3, 2, 3, 3, 3]);
});

test('desktop folders are recognized independently of case and desktop-only labels cannot open a download', () => {
  for (const mimeType of ['inode/directory','INODE/DIRECTORY']) {
    assert.equal(isDirectoryAttachment(mimeType),true);
    assert.equal(inputFileEnabled({type:'attachment',availability:'desktop_only',mimeType}),false);
  }
  for (const mimeType of ['application/octet-stream','image/png',undefined]) assert.equal(isDirectoryAttachment(mimeType),false);
});

test('input file scope and version must match the chat projection before content download', () => {
  const m = {status:'ready',assetId:'a',version:'1',fileName:'notes.txt',mimeType:'text/plain',sizeBytes:'7',sha256:'a'.repeat(64)};
  const b = {...m,type:'attachment',availability:'ready',name:m.fileName};
  assert.ok(matchesInputFile(b,m));
  for (const [key,value] of Object.entries({assetId:'b',version:'2',status:'pending',fileName:'other',mimeType:'text/html',sizeBytes:'8',sha256:'bad'})) {
    assert.equal(matchesInputFile(b,{...m,[key]:value}),false,key);
  }
  for (const sizeBytes of ['0','01','134217729']) {
    assert.equal(matchesInputFile({...b,sizeBytes},{...m,sizeBytes}),false);
  }
  assert.equal(inputAssetPath('a/b','s?','m#',true),'/api/remote/v1/input-assets/a%2Fb/content?sessionId=s%3F&messageId=m%23');
});

test('ready chat images keep their photo viewer and can export a verified original', () => {
  const metadata = {status:'ready',assetId:'photo',version:'2',fileName:'photo.png',mimeType:'image/png',sizeBytes:'120',sha256:'a'.repeat(64)};
  const block = {type:'attachment',availability:'ready',name:'photo.png',...metadata};
  assert.equal(inputFileEnabled(block),false);
  assert.ok(matchesInputFile(block,metadata));
  assert.equal(matchesInputFile(block,{...metadata,sha256:'b'.repeat(64)}),false);
  assert.equal(matchesInputFile(block,{...metadata,version:'3'}),false);
  assert.equal(matchesInputFile({...block,availability:'missing'},metadata),false);
});
