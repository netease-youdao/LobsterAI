import assert from 'node:assert/strict';
import test from 'node:test';
import { artifactKind, previewKind, artifactStatus, inlineImage, fileGroups, safeName } from '../entry/src/main/ets/model/Artifacts.ts';
import { ReplyStream } from '../entry/src/main/ets/model/ReplyStream.ts';

test('generic file MIME falls back to the delivered filename', () => {
  for (const [ext, kind, preview] of [
    ['xlsx','电子表格','office'], ['md','文档','markdown'], ['txt','文本','text'],
    ['png','图片','image'], ['jpg','图片','image'], ['pdf','文档','pdf'], ['html','网页','html']
  ]) {
    const file = {name: 'Example.' + ext, mimeType: 'application/octet-stream'};
    assert.equal(artifactKind(file), kind);
    assert.equal(previewKind(file), preview);
  }
});

test('only available small raster originals appear inline', () => {
  const image = {name: 'image.png', availability: 'ready', sizeBytes: 10485760};
  assert.ok(inlineImage(image));
  assert.ok(!inlineImage({...image, sizeBytes: 10485761}));
  assert.ok(!inlineImage({...image, name:'image.svg'}));
  assert.ok(!inlineImage({...image, availability:'desktop_only'}));
  assert.equal(artifactStatus({...image, availability:'desktop_only'}), '尚未同步到手机');
  const main = {name:'final.xlsx'}, notes = {name:'notes.md'};
  assert.deepEqual(fileGroups([main,notes,image], ''), {primary:[main], process:[notes], images:[image]});
  assert.equal(safeName('../../folder/report.xlsx'), 'report.xlsx');
});

test('stream deltas keep the run and versioned artifact metadata', () => {
  const stream = new ReplyStream('session');
  const block = {type:'artifact', blockId:'f', artifactId:'file', artifactVersion:'2', availability:'ready'};
  const base = {messageId:'m', revision:'1', runId:'run', blocks:[block]};
  assert.ok(stream.apply({taskId:'session',seq:'1',eventType:'message.upsert',payload:base}));
  assert.ok(stream.apply({taskId:'session',seq:'2',eventType:'message.delta',
    payload:{messageId:'m',revision:'2',baseRevision:'1',blockId:'f',text:'a'}}));
  assert.deepEqual(stream.message.blocks[0], {...block,text:'a'});
  assert.equal(stream.message.runId, 'run');
});

test('Android preview representations keep export bound to the versioned original', async () => {
  const { representation, exportFile } = await import('../entry/src/main/ets/model/Artifacts.ts');
  const digest = 'a'.repeat(64);
  for (const [mime, target] of [['image/bmp','image/png'],['image/avif','image/png'],['video/quicktime','video/mp4'],['video/webm','video/mp4'],['video/mp4','video/mp4']]) {
    const file = {name:'example.bin',mimeType:mime,compatiblePreview:{mimeType:target, sizeBytes:'200',sha256:digest}};
    assert.equal(representation(file,'preview').representation,'compatible-preview');
    assert.equal(representation(file,'preview').mimeType,target);
    assert.equal(exportFile(file),file);
    assert.equal(representation(file,'content'),file);
    assert.equal(representation({...file,originalAvailable:false,previewOnly:{originalName:"origin.bin"}},'preview').representation,undefined);
    assert.equal(exportFile({...file,originalAvailable:false,previewOnly:{originalName:"origin.bin"}}).name,'example (仅预览副本).bin');
  }
  const file = {name:'index.html',mimeType:'text/html',sizeBytes:110,sha256:digest,previewBundle:{sizeBytes:'500',sha256:digest}};
  assert.equal(representation(file,'preview').representation,'preview-bundle');
  assert.equal(exportFile(file).name,'index.zip');
  assert.equal(representation(file,'content'),file);
  assert.throws(() => representation({...file,name:'../index.html'},'preview'));
  assert.throws(() => representation({...file,previewBundle:{sizeBytes:'500',sha256:''}},'export'));
  assert.throws(() => representation({...file,previewBundle:{sizeBytes:104857601,sha256:digest}},'export'));
});

test('copy export uses published filename, preserves suffix and fits 255 UTF-8 bytes', async () => {
  const { exportFile, isPreviewCopy } = await import('../entry/src/main/ets/model/Artifacts.ts');
  const file = {originalAvailable:false, previewOnly:{originalName:'源文件.psd'}, name:'中文😀'.repeat(80)+'.png'};
  const name = exportFile(file).name;
  assert.ok(isPreviewCopy(file));
  assert.ok(name.endsWith(' (仅预览副本).png'));
  assert.ok(Buffer.byteLength(name) <= 255);
  assert.ok(!name.includes('�'));
  const english = exportFile({...file,name:'😀'.repeat(100)+'.png'},'Preview copy only').name;
  assert.ok(english.endsWith(' (Preview copy only).png'));
  assert.ok(Buffer.byteLength(english)<=255);
  assert.equal(english,english.toWellFormed());
  assert.equal(exportFile({...file,name:'无扩展名'}).name,'无扩展名 (仅预览副本)');
  assert.throws(() => exportFile({originalAvailable:false,name:'缺失.png'}));
  assert.equal(isPreviewCopy({...file,originalAvailable:true}),false);
  assert.equal(isPreviewCopy({...file,previewOnly:[]}),false);
});

test('Android preview routing honors text hints and uses MIME and extension in order', () => {
  assert.equal(previewKind({name:'page.html', mimeType:' text/html ; charset=utf-8', previewKind:'code'}), 'text');
  assert.equal(previewKind({name:'page.html', mimeType:'text/html'}), 'html');
  assert.equal(previewKind({name:'file.bin', mimeType:'application/xml'}), 'text');
  assert.equal(previewKind({name:'file.pdf', mimeType:'application/pdf', previewKind:'text'}), 'pdf');
  assert.equal(previewKind({name:'movie.mkv', mimeType:'application/octet-stream'}), 'external');
  assert.equal(previewKind({name:'movie.mkv', mimeType:'video/x-matroska'}), 'media');
});

test('deliverable mentions decode links and match whole filenames rather than suffixes',()=>{
  const first={name:'report.pdf'}, second={name:'final-report.pdf'}, third={name:'总结+1.pdf'};
  const files=[first,second,third];
  assert.deepEqual(fileGroups(files,'[下载](final-report.pdf)').primary,[second]);
  assert.deepEqual(fileGroups(files,encodeURIComponent(third.name)).primary,[third]);
  assert.deepEqual(fileGroups(files,'bad%xy '+first.name).primary,[first]);
});
