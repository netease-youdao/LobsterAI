import {recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {setImmediate} from 'node:timers/promises';
import {ArtifactPages} from '../entry/src/main/ets/model/ArtifactPages.ts';
import * as artifacts from '../entry/src/main/ets/model/Artifacts.ts';
import {thumbnailQueue,thumbnailUnavailable,thumbnailDelay,ArtifactHttpError} from '../entry/src/main/ets/model/ThumbnailQueue.ts';

const source=name=>readFileSync(new URL('../entry/src/main/ets/components/'+name+'.ets',import.meta.url),'utf8');
const cardCode=source('ArtifactCard').split('export struct ArtifactCard')[1].split('  @Builder')[0]
  .replace(/@(StorageProp|Prop|State|Watch)(\('[^']*'\))?\s*/g,'');
const cardJS=stripTypeScriptTypes('new class '+cardCode+'}');
const origin={artifactId:'a',artifactVersion:'1',referenceMode:'pinned',availability:'ready',name:'report.pdf'};
const row=file=>({id:file.artifactId,versions:[file]});
const page=(file,revision='1')=>({rows:file?[row(file)]:[],snapshotRevision:revision,nextCursor:null});
const noop=()=>{};
function fixture(file=origin) {
  const state={transfers:[],shares:[],toasts:[],loads:0};
  const analytics=recordingAnalytics();
  state.tracked=analytics.events;
  const card=runInNewContext(cardJS,{playTapFeedback(){},analytics,thumbnailQueue,thumbnailUnavailable,
    fileUri:{getUriFromPath:path=>'file://'+path},
    decodeArtifactImage:async (path,current,maxEdge)=>{
      assert.equal(maxEdge,720);
      return current() ? {path,getImageInfoSync:()=>({size:{width:480,height:640}})} : undefined;
    },
    ...artifacts,businessFormsConnection:noop,feedbackDiagnostics:{record:noop},interfaceText:text=>text,
    downloadFailureMessage:(_,fallback)=>fallback,shareArtifact:async exported=>state.shares.push(exported),
    verifiedVideoName:async(path,name)=>state.verify?state.verify(path,name):'',videoMime:()=> 'video/mp4'
  });
  Object.assign(card,{file,getUIContext:()=>({getHostContext:noop}),toast:value=>state.toasts.push(value),
    transferChanged:value=>state.transfers.push(value),loader:async()=>{state.loads++;return '/sample';}});
  return {card,state};
}
test('unavailable and pending files explain their status but never start a transfer',async()=>{
  for(const [availability,reason,syncState,subtitle,feedback] of [
    ['missing','upload_failed','','文件已不可用','该文件当前不可打开'],
    ['desktop_only',' STORAGE_UNAVAILABLE ','','同步暂不可用','该文件仅可在电脑端查看'],
    ['desktop_only','  ',' Uploading ','正在同步到云端','文件正在同步，请稍后重试'],
    ['desktop_only','','','尚未同步到手机','文件尚未同步到手机，可先在电脑查看。'],
    ['expired','','','暂不可用','该文件当前不可打开']
  ]){
    const {card,state}=fixture({...origin,availability,reason,syncState});
    assert.equal(card.detail(),'文档 · '+subtitle);
    await card.request('preview');assert.deepEqual(state.toasts,[feedback]);assert.equal(state.loads,0);
    card.artifactList=true;assert.equal(card.detail(),'文档 · 不可用');
  }
  assert.equal(fixture({...origin,sizeBytes:0}).card.detail(),'文档');
});

test('a closed or refreshed list prevents late preview, export, progress and stale repeat taps',async()=>{
  for(const mode of ['dismiss','withdraw','replace']){
    const pages=new ArtifactPages();
    await pages.load('refresh',async()=>page(origin),noop);
    const old=pages.rows[0],{card,state}=fixture();
    card.beginPresentation=()=>pages.presentation(old);
    let finish,progress;
    card.loader=async(_,notify)=>{state.loads++;progress=notify;return new Promise(resolve=>finish=resolve)};
    const pending=card.request(mode==='withdraw'?'preview':'share');
    await card.request('preview');progress(25);assert.equal(card.percent,25);
    if(mode==='dismiss')pages.dispose();
    else await pages.load('refresh',async()=>page(mode==='withdraw'?null:{...origin,artifactVersion:'2'},'2'),noop);
    progress(80);assert.equal(card.percent,25);finish('/sample');await pending;
    await card.request('preview');
    assert.equal(card.open,false);assert.equal(card.busy,false);assert.equal(state.loads,1);
    assert.deepEqual(state.shares,[]);assert.deepEqual(state.transfers,[true,false]);
  }
});

test('failed share retries the share and only verified video wrappers export with the video suffix',async()=>{
  for(const verified of [true,false]) {
    const file={...origin,name:'movie.mp4.download.txt',mimeType:'text/plain'};
    const {card,state}=fixture(file);
    card.loader=async()=>{if(!state.loads++)throw Error('offline');return '/cache/content.txt'};
    state.verify=(path,name)=>{assert.equal(path,'/cache/content.txt');assert.equal(name,file.name);return verified?'movie.mp4':''};
    await card.request('share');assert.equal(card.retry,'share');assert.equal(card.busy,false);
    await card.request(card.retry);
    assert.equal(card.open,false);assert.equal(state.shares.length,1);
    assert.equal(state.shares[0].name,verified?'movie.mp4':file.name);
    assert.equal(state.shares[0].mimeType,verified?'video/mp4':'text/plain');
    assert.equal(file.name,'movie.mp4.download.txt');
  }
});

test('a dismissed share is ignored even if the video probe is still in flight',async()=>{
  const {card,state}=fixture({...origin,name:'movie.mp4.txt'});
  let finish;
  state.verify=()=>new Promise(resolve=>finish=resolve);
  const pending=card.request('share');await setImmediate();card.aboutToDisappear();finish('movie.mp4');
  await pending;assert.deepEqual(state.shares,[]);assert.deepEqual(state.transfers,[true,false]);
});

test('slow image placeholder is tappable, a late thumbnail cannot overwrite the requested preview',async()=>{
  const {card}=fixture({...origin,name:'photo.png',sizeBytes:512});
  let finish,calls=0;
  card.loader=async()=>calls++?'/preview':new Promise(resolve=>finish=resolve);
  card.aboutToAppear();assert.equal(card.loadingThumbnail,true);
  await card.request('preview');finish('/thumbnail');await setImmediate();
  assert.equal(card.open,true);assert.equal(card.path,'/preview');assert.equal(card.loadingThumbnail,false);
  assert.equal(card.thumbnail.path,'/thumbnail');assert.equal(card.detail(),'图片 · 512 字节');
});

test('cached ready images wait for the session, then load once and retain preview and share actions',async()=>{
  const {card,state}=fixture({...origin,name:'generated-image-1.jpg',sizeBytes:'957000'});
  card.thumbnailsEnabled=false;
  card.aboutToAppear();
  assert.equal(state.loads,0);
  card.thumbnailsEnabled=true;
  await card.loadThumbnail();
  await card.loadThumbnail();
  assert.equal(state.loads,1);
  assert.equal(card.thumbnailRatio,0.75);
  assert.equal(card.thumbnail.path,'/sample');
  assert.equal(card.open,false);
  assert.deepEqual(state.transfers,[]);
  await card.request('preview');
  assert.equal(card.open,true);
  card.open=false;
  await card.request('share');
  assert.equal(state.shares[0].name,card.file.name);
});

test('cloud images and animated formats keep the file source, list rows skip automatic download',async()=>{
  for(const [name,cloud] of [['photo.jpg',true],['moving.GIF',false],['moving.webp',false]]) {
    const {card,state}=fixture({...origin,name});
    card.cloud=cloud;
    card.listRow=true;
    await card.loadThumbnail();
    assert.equal(state.loads,0);
    card.listRow=false;
    await card.loadThumbnail();
    assert.equal(card.thumbnail,'file:///sample');
  }
});

test('thumbnail retries are bounded and permanent failures keep their tile',async()=>{
  for (const status of [408,429,500,503]) {
    const failure = new ArtifactHttpError(status,'server');
    assert.deepEqual([0,1,2,3].map(n=>thumbnailDelay(failure,n)),[1000,3000,5000,0]);
  }
  for (const status of [403,404,410]) {
    const {card}=fixture({...origin,name:'photo.jpg'});
    card.loader=async()=>{throw new ArtifactHttpError(status,'unavailable');};
    await card.loadThumbnail();
    assert.equal(card.thumbnailFailed,true);
    assert.equal(card.unavailable,true);
    assert.equal(card.loadingThumbnail,false);
  }
});

test('two active image reads leave queued cards cancellable on session switch',async()=>{
  const gate=Promise.withResolvers();
  let count=0,visible=true;
  const load=async()=>{count++;return gate.promise;};
  const tasks=[thumbnailQueue.load(()=>true,load),thumbnailQueue.load(()=>true,load),
    thumbnailQueue.load(()=>visible,load)];
  assert.equal(count,2);
  visible=false;
  gate.resolve('/image');
  assert.deepEqual(await Promise.all(tasks),['/image','/image','']);
  assert.equal(count,2);
});

test('automatic image failures leave preview and share usable after a retry',async()=>{
  const {card,state}=fixture({...origin,name:'photo.jpg'});
  card.loader=async()=>{throw Error('offline')};
  await card.loadThumbnail();
  assert.equal(card.loadingThumbnail,false);
  assert.equal(card.thumbnail,undefined);
  assert.deepEqual(state.toasts,[]);
  await card.request('preview');
  assert.equal(card.retry,'preview');
  card.loader=async()=>'/preview';
  await card.request(card.retry);
  assert.equal(card.open,true);
  assert.equal(card.retry,'');
  card.open=false;
  await card.request('share');
  assert.equal(state.shares[0].name,'photo.jpg');
});

test('a stale image or oversized resolved version cannot replace a file card',async()=>{
  const {card,state}=fixture({...origin,name:'cat.png'});
  card.resolveFile=async file=>({...file,sizeBytes:10485761});
  await card.loadThumbnail();
  assert.equal(state.loads,0);
  card.resolveFile=undefined;
  const pending=Promise.withResolvers();
  card.loader=()=>pending.promise;
  const loading=card.loadThumbnail();
  card.aboutToDisappear();
  pending.resolve('/old');
  await loading;
  assert.equal(card.thumbnail,undefined);
});

test('several file changes during a read queue one new snapshot and a manual refresh failure remains recoverable',async()=>{
  const body=source('SessionFiles').split('export struct SessionFiles')[1].split('  @Builder')[0]
    .replace(/@(StorageProp|Prop|State|Watch)(\('[^']*'\))?\s*/g,'');
  const sheet=runInNewContext(stripTypeScriptTypes('new class '+body+'}'),{ArtifactPages,localArtifactPages:noop});
  let calls=0,finish;
  sheet.readPage=async cursor=>{
    assert.equal(cursor,null);
    switch(++calls) {
      case 1:return new Promise(resolve=>finish=resolve);
      case 2:return page({...origin,artifactVersion:'2'},'2');
      case 3:throw Error('offline');
      default:return page({...origin,artifactVersion:'3'},'3');
    }
  };
  sheet.aboutToAppear();sheet.filesChanged();sheet.filesChanged();assert.equal(calls,1);
  finish(page(origin));await setImmediate();
  assert.equal(calls,2);assert.equal(sheet.busy,false);assert.equal(sheet.rows[0].versions[0].artifactVersion,'2');
  sheet.refreshing=true;sheet.refresh();await setImmediate();
  assert.equal(sheet.refreshing,false);assert.ok(sheet.error && sheet.refreshError);
  assert.equal(sheet.rows[0].versions[0].artifactVersion,'2');
  await sheet.pages.retry(sheet.readPage,()=>sheet.sync());
  assert.equal(sheet.rows[0].versions[0].artifactVersion,'3');assert.equal(sheet.error,'');assert.equal(sheet.refreshError,false);
  sheet.aboutToDisappear();sheet.filesChanged();assert.equal(calls,4);
});

test('file telemetry distinguishes cloud attachments from pinned desktop artifacts and omits file names',async()=>{
  const {card,state}=fixture();
  await card.request('share');
  Object.assign(card,{cloud:true,inputAttachment:true});
  await card.request('preview');
  const events=state.tracked.filter(e=>e.action==='file_action' && e.fields.stage==='end').map(e=>e.fields);
  assert.deepEqual(events.map(e=>[e.operation,e.outcome]),[
    ['export','ready'],['present_share_sheet','presented'],['preview','ready'],['present_preview','presented']]);
  assert.equal(events[0].version_mode,'pinned');
  assert.equal(events[2].resource_source,'attachment');
  assert.equal(events[2].page,'cloud_conversation');
  assert.doesNotMatch(JSON.stringify(events),/report\.pdf|\/sample/);
});

test('cloud input attachments use thumbnails or the message label without export',async()=>{
  const inputs=source('CloudDetailContent').split('\n').find(line=>line.includes('inputAttachment:true'));
  assert.match(inputs,/inputAttachment:true.*showShare:false/);
  assert.doesNotMatch(inputs,/listRow:true/);
  assert.match(source('ArtifactCard'),/else if \(this.inputAttachment\) \{\s*MessageAttachmentLabel/);
  for (const name of ['cat.jpg','sheet.xlsx','data.csv']) {
    const {card,state}=fixture({...origin,name,sizeBytes:1024});
    Object.assign(card,{cloud:true,inputAttachment:true,showShare:false});
    await card.loadThumbnail();
    assert.equal(card.thumbnail,name==='cat.jpg' ? 'file:///sample' : undefined);
    await card.request('preview');
    assert.equal(card.open,true);
    assert.deepEqual(state.shares,[]);
  }
});
