import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {albumVideoName,videoCandidate,videoMime} from '../entry/src/main/ets/model/DownloadedVideoPolicy.ts';
import {textPreviewPage} from '../entry/src/main/ets/model/TextPreviewPage.ts';

const source=path=>readFileSync(new URL('../entry/src/main/ets/'+path+'.ets',import.meta.url),'utf8');

test('only Android video double extensions permit a metadata probe, preserving the original extension',()=>{
  for (const [ext,type] of Object.entries({mp4:'mp4',mov:'quicktime',m4v:'x-m4v',webm:'webm','3gp':'3gpp'})) {
    const name='下载.'+ext.toUpperCase();
    assert.equal(videoCandidate('folder/'+name+'.DoWnLoAd.TxT'),name);
    assert.equal(videoCandidate(name+'.txt'),name);
    assert.equal(videoMime(name),'video/'+type);
  }
  for (const name of ['m.txt','mp4.txt','.mp4.txt','m.mp4.download','m.wav.txt','m.mp4.mp3.txt','m.mp4.txt.js']) {
    assert.equal(videoCandidate(name),'');
  }
  const long=videoCandidate('文'.repeat(200)+'.mp4.txt');
  assert.ok(Buffer.byteLength(long)<=255 && long.endsWith('.mp4'));
});

const probe=source('model/DownloadedVideo').replace(/^import .*$/gm,'').replace('export ','');
async function check(meta,expected,events=['open','release','close'],name='demo.mov.txt',album=false) {
  const calls=[];
  const fileIo={OpenMode:{READ_ONLY:0},open:async()=>{calls.push('open');return {fd:7}},close:async()=>calls.push('close')};
  const media={createAVMetadataExtractor:async()=>({
    async fetchMetadata(){assert.equal(this.fdSrc.fd,7);return meta()},
    async release(){calls.push('release')}
  })};
  const verify=runInNewContext(stripTypeScriptTypes(probe+'\nverifiedVideoName'),{fileIo,media,videoCandidate,albumVideoName});
  assert.equal(await verify('mock',name,album),expected);
  assert.deepEqual(calls,events);
}
test('actual tracks restore media names while normal text and audio-only resources keep their types',async()=>{
  await check(()=>({hasVideo:'yes'}),'demo.mov');
  await check(()=>({videoHeight:'240',videoWidth:'320'}),'demo.mov');
  await check(()=>({hasVideo:'no',videoWidth:'320',videoHeight:'240'}),'');
  await check(()=>({}),'');
  await check(()=>({hasVideo:'yes'}),'',[],'untouched.txt');
});
test('failed metadata probes release the extractor and close the file',()=>check(()=>{throw Error('invalid')},''));

function reader(bytes,limit=500,declared=bytes.length) {
  const preview=source('components/ArtifactPreview');
  const method=preview.slice(preview.indexOf('  private async loadText('),preview.indexOf('  private async decodeImage'));
  let offset=0,closed=0;
  const fileIo={
    stat:async()=>({size:declared}),open:async()=>({fd:8}),close:async()=>{closed++},
    OpenMode:{READ_ONLY:0},WhenceType:{SEEK_SET:0},lseek:(_,start)=>{offset=start},
    read:async(_,buffer)=>{
      const block=bytes.subarray(offset,offset+Math.min(limit,buffer.byteLength));
      new Uint8Array(buffer).set(block);
      offset+=block.length;
      return block.length;
    }
  };
  const util={TextDecoder:{create:encoding=>({decodeToString:bytes=>new TextDecoder(encoding).decode(bytes)})}};
  const view=runInNewContext(stripTypeScriptTypes('new class {'+method+'}'),{fileIo,textPreviewPage,util,previewKind:()=> 'text'});
  return Object.assign(view,{visible:true,ready:false,textGeneration:0,turning:false,failed:false,closed:()=>closed});
}
test('section turns keep the current preview visible, join short reads and ignore duplicate taps',async()=>{
  const view=reader(Buffer.from('x'.repeat(32768)+'y'.repeat(2000000)));
  await view.loadText(0);
  assert.equal(view.content,'x'.repeat(32768));
  const pending=view.loadText(1);
  assert.ok(view.ready && view.turning);
  assert.equal(view.content,'x'.repeat(32768));
  await Promise.all([pending,view.loadText(2)]);
  assert.equal(view.section,1);
  assert.equal(view.content,'y'.repeat(32768));
  assert.equal(view.closed(),2);
  assert.ok(view.ready && !view.turning && !view.failed);
});
test('closing while reading never replaces content and a truncated file goes to fallback',async()=>{
  const view=reader(Buffer.from('text'),1);
  const pending=view.loadText(0);
  view.visible=false;
  view.textGeneration++;
  await pending;
  assert.equal(view.closed(),1);
  assert.ok(!view.ready && !view.failed);
  const truncated=reader(Buffer.from('partial'),2,10);
  await truncated.loadText(0);
  assert.equal(truncated.closed(),1);
  assert.ok(truncated.failed && !truncated.ready);
});

test('extensionless album video uses the container MIME only with a verified track',async()=>{
  for(const [mime,extension] of [['video/mp4','mp4'],['VIDEO/QUICKTIME','mov'],['video/x-m4v','m4v'],['video/webm','webm']]){
    await check(()=>({mimeType:mime,hasVideo:'yes'}),'42.'+extension,undefined,'folder/42',true);
  }
  await check(()=>({mimeType:'video/mp4',hasVideo:'no'}),'',undefined,'42',true);
  await check(()=>({mimeType:'video/not-known',hasVideo:'yes'}),'',undefined,'42',true);
  assert.equal(albumVideoName('..','video/mp4'),'video.mp4');
});
