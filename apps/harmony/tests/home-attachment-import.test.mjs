import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {videoMime} from '../entry/src/main/ets/model/DownloadedVideoPolicy.ts';
import * as policy from '../entry/src/main/ets/model/HomeAttachmentPolicy.ts';
import {canImportAlbumMedia} from '../entry/src/main/ets/model/ComposerPolicy.ts';
import {validateCloudFiles} from '../entry/src/main/ets/model/CloudUploads.ts';
import {validateUpload} from '../entry/src/main/ets/model/InputUpload.ts';

const source=file=>readFileSync(new URL('../entry/src/main/ets/'+file+'.ets',import.meta.url),'utf8');
const section=(src,from,to)=>{
  const a=src.indexOf(from),b=src.indexOf(to,a+from.length);
  assert.ok(a>=0 && b>a);
  return src.slice(a,b);
};
const execute=(src,globals)=>runInNewContext(stripTypeScriptTypes(src.replace(/^export /gm,'')),{...policy,Error,analytics,...globals});
const home=source('model/HomeAttachment'),cloud=source('model/CloudInputUpload'),desktop=source('model/RemoteInputUpload');
const composer=source('components/HomeComposer');
const next=()=>new Promise(resolve=>setImmediate(resolve));
const item=id=>({id,label:id,image:false,uri:'mock://'+id});

function files(){
  const state={open:0,close:0,size:1234,read:0,verify:()=>''};
  const globals={
    retainCameraPhotos:()=>()=>{},
    videoMime,canImportAlbumMedia,util:{generateRandomUUID:()=> 'id'},
    verifiedVideoName:(uri,name)=>state.verify(name),pickedMedia:async()=>state.meta,
    fileUri:{FileUri:class {constructor(uri){this.name=uri.split('/').pop()}},getUriFromPath:path=>'file://'+path},
    image:{
      createImageSource:()=>({getImageInfo:async()=>({size:{width:6000,height:4000}}),
        createPixelMap:async options=>{state.decode=options;return {release:async()=>{}}},release:async()=>{}}),
      createImagePacker:()=>({packToFile:async(_pixels,_fd,options)=>{state.pack=options},release:async()=>{}})
    },
    fileIo:{OpenMode:{READ_ONLY:0,CREATE:1,WRITE_ONLY:2,TRUNC:4},unlink:async()=>{},open:async()=>{state.open++;return {fd:7}},close:async()=>{state.close++},
      read:async()=>{state.read++;return 1},stat:async()=>({size:state.size})},
    settingsRequest:()=>async()=>JSON.stringify({}),validateUpload:rows=>{state.measured=rows;throw new Error('stop before upload')},
    uniformTypeDescriptor:{getUniformDataTypeByFilenameExtension:()=>'',getTypeDescriptor:()=>({mimeTypes:['text/plain']})}
  };
  globals.withUploadImages=execute(source('model/UploadImages').replace(/^import .*$/gm,'')+'\nwithUploadImages',globals);
  const read=execute(section(home,'export async function readHomeAttachment','export function attachmentIcon')+'\nreadHomeAttachment',globals);
  const cloudFiles=execute(section(cloud,'export async function cloudLocalFiles','export async function uploadCloudInputs')+'\ncloudLocalFiles',globals);
  const remote=execute(section(desktop,'export async function uploadInputs','  let done = 0;')+'\n}\nuploadInputs',globals);
  const mime=execute(section(desktop,'export function mime','export async function readPart')+'\nmime',globals);
  return {read,cloudFiles,remote,mime,state};
}

test('clean provider paths and controls and bound by UTF-8 and UTF-16 without breaking emoji or suffix',()=>{
  assert.equal(policy.attachmentFileName('../outside\\folder/ 子\n片\u202e段.mp4 ', '42'),'子片段.mp4');
  assert.equal(policy.attachmentFileName('123','actual.jpg'),'actual.jpg');
  assert.equal(policy.attachmentFileName('','legacy.docx'),'legacy.docx');
  for(const stem of ['中文视频','🎬','abcdefgh']){
    const name=policy.attachmentFileName(stem.repeat(100)+'.MOV','42');
    assert.ok(Buffer.byteLength(name)<=255 && name.length<=180);
    assert.ok(name.endsWith('.MOV'));
    assert.equal(Buffer.from(name).toString(),name);
  }
  assert.throws(()=>policy.attachmentFileName('..','../'));
  assert.throws(()=>policy.attachmentFileName('a.'+'x'.repeat(33),'42'));
});

test('opaque photo URI keeps its preview metadata and both cloud and desktop policy checks use the prepared JPEG',async()=>{
  const {state,read,cloudFiles,remote}=files();
  state.meta={uri:'mock://album/42',name:'/provider/旅行.HEIC',kind:'image'};
  const photo=await read('mock://album/42','照片与视频',true,{});
  assert.equal(photo.label,'图片');assert.equal(photo.fileName,'旅行.HEIC');
  const cloudRows=await cloudFiles([photo],()=>true);
  await assert.rejects(remote({},'device','draft',[photo],()=>true),/stop before upload/);
  assert.equal(state.measured[0].name,'image-id.jpg');
  assert.equal(cloudRows[0].name,'image-id.jpg');
  assert.equal(photo.fileName,'旅行.HEIC');
  assert.deepEqual({...state.decode.desiredSize},{width:1500,height:1000});
  assert.deepEqual({...state.pack},{format:'image/jpeg',quality:90});
  const type={extensions:['jpg'],category:'image',inputAllowed:true,maxFileBytes:2048};
  validateCloudFiles(cloudRows,{fileTypes:[type],maxFileBytes:2048,maxInputFiles:1,maxInputBytes:2048});
  assert.equal(validateUpload(state.measured,{policyVersion:'1',types:[type],features:{inputUpload:true},
    usage:{uploadRemainingBytes:2048},limits:{maxInputCount:1,maxInputBytes:2048,maxImageBytes:2048,maxImageFrameBytes:2048}}),1234);
  assert.equal(state.open,state.close);
});

test('only verified wrapped videos change MIME and pass through the album video size limit',async()=>{
  const {state,read,mime}=files();
  const uri='mock://album/test.MOV.download.txt';
  assert.equal((await read(uri,'文件')).fileName,'test.MOV.download.txt');
  await assert.rejects(read(uri,'照片与视频'));
  state.verify=()=> 'test.MOV';
  const clip=await read(uri,'文件');
  assert.equal(clip.fileName,'test.MOV');
  assert.equal(clip.image,false);
  assert.equal(mime(clip.fileName),'video/quicktime');
  assert.equal(mime('test.3gp'),'video/3gpp');
  assert.equal(mime('test.M4V'),'video/x-m4v');
  assert.equal(mime('test.mp4.txt'),'text/plain');
  state.size=64*1024*1024+1;
  await assert.rejects(read(uri,'照片与视频'),/invalid media size/);
  assert.equal((await read(uri,'照片与视频',false)).label,'test.MOV');
  assert.equal(state.open,state.close);
});

function setup(log=analytics){
  const state={connection:{login:1},uris:['a'],read:async id=>item(id),toasts:[],notices:[],progress:false};
  const methods=section(composer,'  private cancelPicker()', '  private showAttachmentNotice(')+
    section(composer,'  private openAttachmentMenu()', '  private maximumHeight(');
  const view=execute('new class {\n'+methods+'\n}',{
    analytics:log,util:{generateRandomUUID:()=> 'draft-file'},
    DRAFT_TOO_LARGE:'单个附件大小超过当前客户端允许的上限。',
    setTimeout:(fn,delay)=>{state.timer={fn,delay};return 42},
    clearTimeout:id=>{assert.equal(id,42);state.timer=undefined},
    picker:{DocumentViewPicker:class {async select(){return state.uris;}}},
    takeCameraPhoto:async()=>{throw Error('当前设备没有可用的相机')},
    businessFormsConnection:()=>state.connection,sameBusinessLogin:(a,b)=>a.login===b.login,
    photoAccessHelper:{PhotoViewMIMETypes:{},PhotoViewPicker:class {async select(){return {photoUris:await state.uris}}}},
    readHomeAttachment:(id,_,limit,ctx,active)=>state.read(id,active)
  });
  Object.assign(view,{importSequence:0,generation:0,attachmentEnabled:true,inputLocked:false,picking:false,
    cloudLocation:false,cloudDetail:false,attachmentLimit:5,attachments:[item('prior')],submittedAttachmentIds:[],draft:'saved text',
    getUIContext:()=>({getHostContext:()=>({})}),toast:value=>state.toasts.push(value),
    showAttachmentNotice:(title,messages)=>state.notices.push([title,messages.join('')]),
    showImportProgress:()=>{state.progress=true},closeImportProgress:()=>{state.progress=false}});
  return {view,state};
}

test('only the next draft is visible while a remote turn is pending',()=>{
  const {view}=setup();
  view.remoteDetail=true;
  view.attachments=[item('one'),item('two'),item('later')];
  view.submittedAttachmentIds=['one','two'];
  assert.deepEqual(view.draftAttachments().map(file=>file.id),['later']);
  view.submittedAttachmentIds=[];
  assert.deepEqual(view.draftAttachments().map(file=>file.id),['one','two','later']);
});

test('cancel releases an indefinitely blocked provider, discards partial selection and preserves draft and next import',async()=>{
  const {view,state}=setup();
  const slow=Promise.withResolvers();let active;
  state.uris=['ok','stalled','next'];
  state.read=(id,allowed)=>{if(id==='stalled'){active=allowed;return slow.promise} return Promise.resolve(item(id))};
  const pending=view.selectMedia('照片与视频');
  await next();
  assert.equal(state.progress,true);
  view.cancelPicker();
  assert.equal(active(),false);
  assert.equal(await Promise.race([pending.then(()=>true),next().then(()=>false)]),true);
  assert.equal(state.progress,false);assert.equal(view.picking,false);
  state.uris=['fresh'];await view.selectMedia('照片与视频');
  slow.resolve(item('stalled'));await next();
  assert.deepEqual(view.attachments.map(a=>a.id),['prior','fresh']);
  assert.equal(view.draft,'saved text');
  assert.deepEqual(state.notices,[]);
});

test('picker result cannot follow an editor or account switch but survives an authorized renewal',async()=>{
  for(const mode of ['generation','account','renew']){
    const {view,state}=setup();
    const pending=view.selectMedia('照片与视频');
    if(mode==='generation')view.generation++;
    else state.connection={login:mode==='account'?2:1};
    await pending;
    assert.equal(view.attachments.length,mode==='renew'?2:1);
    assert.equal(view.draft,'saved text');
    assert.equal(view.picking,false);
  }
});

test('cloud rejection presents an alert at home and a toast in detail without losing the existing draft',async()=>{
  for(const home of [true,false]){
    const {view,state}=setup();
    view.cloudLocation=home;view.cloudDetail=!home;
    view.checkAttachments=async()=>{throw new Error('所选附件类型暂不支持。')};
    await view.selectMedia('照片与视频');
    assert.equal(state.progress,false);
    assert.deepEqual(state.notices,home?[['无法添加附件','所选附件类型暂不支持。']]:[]);
    assert.deepEqual(state.toasts,home?[]:['所选附件类型暂不支持。']);
    assert.equal(view.attachments.length,1);
    assert.equal(view.draft,'saved text');
  }
});

test('aborting a pending cloud check prevents a late rejection from dismissing the next import or changing its draft',async()=>{
  const {view,state}=setup();
  view.cloudLocation=true;
  const validation=Promise.withResolvers();
  view.checkAttachments=()=>validation.promise;
  const pending=view.selectMedia('照片与视频');
  await next();
  view.cancelPicker();
  view.checkAttachments=async()=>{};
  state.uris=['new'];
  await view.selectMedia('照片与视频');
  validation.reject(new Error('old validation'));
  await pending;
  assert.deepEqual(view.attachments.map(a=>a.id),['prior','new']);
  assert.deepEqual(state.notices,[]);
  assert.deepEqual(state.toasts,[]);
  assert.equal(view.draft,'saved text');
});

test('one corrupt item retains the successful items, original attachments and text',async()=>{
  const {view,state}=setup();
  state.uris=['1','2','3'];
  state.read=async id=>{if(id==='2')throw new Error('corrupt');return item(id)};
  await view.selectMedia('照片与视频');
  assert.deepEqual(view.attachments.map(a=>a.id),['prior','1','3']);
  assert.equal(state.notices.length,1);
  assert.match(state.notices[0][1],/部分内容未能导入，成功的内容已保留/);
  assert.equal(view.draft,'saved text');
});

test('remote detail checks attachment support before opening and again before launching a picker',async()=>{
  const {view,state}=setup();
  const reasons=['正在读取附件能力，请稍后再试','当前电脑暂不支持在会话中发送附件'];
  let checks=0,blurred=0;
  Object.assign(view,{mounted:true,remoteDetail:true,checkDetailAttachments:()=>reasons[checks++],blurEditor:()=>blurred++});
  view.openAttachmentMenu();
  await view.selectMedia('照片与视频');
  assert.equal(blurred,1);
  assert.equal(checks,2);
  assert.deepEqual(state.notices,reasons.map(reason=>['无法添加附件',reason]));
  assert.equal(view.picking,false);
  assert.deepEqual(view.attachments.map(a=>a.id),['prior']);
});

test('a sync-only computer uses a toast without opening a modal or launching a picker',async()=>{
  const {view,state}=setup();
  const reason='若要发送任务，请在电脑端开启“允许手机连接此电脑”。';
  Object.assign(view,{mounted:true,remoteDetail:true,checkDetailAttachments:()=>reason,blurEditor:()=>{}});
  view.openAttachmentMenu();
  await view.selectMedia('文件');
  assert.deepEqual(state.toasts,[reason,reason]);
  assert.deepEqual(state.notices,[]);
  assert.equal(view.picking,false);
  assert.deepEqual(view.attachments.map(a=>a.id),['prior']);
});

test('draft file icons follow Android extension and theme colors', () => {
  const icon = execute(home.slice(home.indexOf('export function attachmentIcon')) + '\nattachmentIcon', { $r: name => name });
  const resource = path => readFileSync(new URL('../entry/src/main/resources/' + path, import.meta.url), 'utf8');
  assert.match(composer, /attachmentIcon\(this\.item\.fileName \|\| this\.item\.label\)/);
  for (const theme of ['base', 'dark']) {
    const palette = JSON.parse(resource(theme + '/element/color.json')).color;
    for (const [name, kind, color = 'default'] of [
      ['csv','document_filled'], ['mp4','document_filled'], ['file.PDF','pdf','pdf'],
      ['file.md','document_filled'], ['file.docx','document_filled'], ['photo.PNG','document_filled'],
      ['file.CSV','table','table'], ['file.pptx','presentation','slides'], ['file.zip','archive'],
      ['file.mp3','waveform'], ['file.M4V','video'], ['file.M4V.txt','document_filled']
    ]) {
      assert.equal(icon(name), 'app.media.attachment_' + kind);
      const svg = resource(theme + '/media/attachment_' + kind + '.svg');
      const tint = palette.find(c => c.name === 'file_' + color).value;
      const filled = kind === 'document_filled' || kind === 'pdf';
      assert.ok(svg.includes((filled ? 'fill' : 'stroke') + '="' + tint + '"'), theme + '/' + name);
      if (!filled) assert.doesNotMatch(svg, /fill="(?!none)/);
    }
  }
});

test('attachment notice blocks reads until the current dialog closes, even after a replacement',()=>{
  const dialogs=[],hidden=[],readBlocks=[],toasts=[];
  const methods=section(composer,'  private showAttachmentNotice(', '  @Builder')+
    section(composer,'  private syncReadBarrier()', '  @State');
  const view=execute('new class {\n'+methods+'\n}',{
    SystemBarLayer:class {hide(){hidden.push(this)}},
    CustomDialogController:class {
      constructor(options){Object.assign(this,options);dialogs.push(this)}
      open(){if(this.builder.title==='failed')throw Error('unavailable')}
      close(){this.closed=true}
    },NoticeDialog:props=>props,DialogAlignment:{Center:0},$r:name=>name
  });
  Object.assign(view,{mounted:true,fullscreen:false,tr:t=>t,closeImportProgress:()=>{},
    onReadBlocked:value=>readBlocks.push(value),toast:t=>toasts.push(t)});
  view.showAttachmentNotice('first',['a']);
  view.showAttachmentNotice('second',['b','c']);
  assert.equal(dialogs[0].closed,true);
  assert.equal(dialogs[1].builder.message,'b\nc');
  assert.equal(dialogs[1].builder.confirmLabel,'知道了');
  dialogs[0].onWillDisappear();
  view.syncReadBarrier();
  dialogs[1].onWillDisappear();
  view.syncReadBarrier();
  view.showAttachmentNotice('failed',['retry']);
  view.syncReadBarrier();
  assert.deepEqual(hidden,dialogs.map(d=>d.builder.bars));
  assert.deepEqual(readBlocks,[true,false,false]);
  assert.deepEqual(toasts,['retry']);
});

test('album launch errors suggest Files, a system picker cancellation stays silent',async()=>{
  for(const remoteDetail of [false,true]) {
    const {view,state}=setup();
    view.remoteDetail=remoteDetail;
    state.uris=Promise.reject({code:16000050});
    await view.selectMedia('照片与视频');
    assert.deepEqual(state.notices,[]);
    state.uris=Promise.reject(Error('/private/provider'));
    await view.selectMedia('照片与视频');
    assert.deepEqual(state.notices,[['无法打开相册','请稍后重试或从文件入口选择。']]);
    assert.deepEqual(state.toasts,[]);
    assert.equal(view.picking,false);
    assert.equal(view.draft,'saved text');
  }
});

test('remote file and album failures use the conversation notice, including partial imports',async()=>{
  const {view,state}=setup();
  view.remoteDetail=true;
  state.read=async id=>{if(id==='bad') throw Error('unreadable'); return item(id)};
  state.uris=['bad'];
  await view.selectMedia('文件');
  assert.deepEqual(state.notices,[['无法添加附件','无法读取所选附件，请重新选择。']]);
  state.uris=['bad','ok'];
  await view.selectMedia('照片与视频');
  assert.equal(state.notices[1][0],'无法添加附件');
  assert.match(state.notices[1][1],/部分内容未能导入，成功的内容已保留/);
  assert.deepEqual(view.attachments.map(a=>a.id),['prior','ok']);
  assert.deepEqual(state.toasts,[]);
});

test('camera errors and ten-image limit use detail notices and home toasts',async()=>{
  const messages=['当前设备没有可用的相机','最多可添加 10 张图片'];
  for(const remoteDetail of [false,true]){
    const {view,state}=setup();
    view.remoteDetail=remoteDetail;
    await view.selectMedia('相机');
    view.attachments=Array.from({length:10},(_,i)=>({...item(i),image:true}));
    await view.selectMedia('相机');
    assert.deepEqual(state.notices,remoteDetail?[['无法打开相机',messages[0]],['图片数量已达上限',messages[1]]]:[]);
    assert.deepEqual(state.toasts,remoteDetail?[]:messages);
    assert.equal(view.attachments.length,10);
    assert.equal(view.draft,'saved text');
  }
});

test('a quota change during the file picker rejects the extra selection before reading it',async()=>{
  const {view,state}=setup();
  view.cloudDetail=true;
  const picked=Promise.withResolvers();
  state.uris=picked.promise;
  let reads=0;
  state.read=async id=>{reads++;return item(id)};
  const adding=view.selectMedia('文件');
  view.attachmentLimit=1;
  picked.resolve(['extra']);
  await adding;
  assert.equal(reads,0);
  assert.deepEqual(state.toasts,['附件数量已达上限，超出的附件未添加。']);
  assert.deepEqual(state.notices,[]);
  assert.deepEqual(view.attachments.map(a=>a.id),['prior']);
});

test('removal releases staged uploads once and a late size failure cannot report on a changed draft',async()=>{
  for(const target of ['cloudLocation','cloudDetail','remoteDetail']){
    const log=recordingAnalytics();
    const {view,state}=setup(log);
    const validation=Promise.withResolvers();
    let released=0;
    view[target]=true;
    view.onAttachmentRemoved=()=>released++;
    if(target!=='remoteDetail') view.checkAttachments=()=>validation.promise;
    const pending=target!=='remoteDetail'?view.selectMedia('文件'):undefined;
    await next();
    view.removeDraftAttachment('prior');
    view.removeDraftAttachment('prior');
    if(pending) validation.reject(Error('附件总大小超过 1 MB，请移除部分文件后发送。'));
    await pending;
    assert.equal(view.attachments.length,0);
    assert.equal(released,1);
    assert.equal(view.draft,'saved text');
    assert.deepEqual(state.notices,[]);
    assert.deepEqual(state.toasts,[]);
    const removed=log.events.filter(e=>e.fields.operation==='remove');
    assert.equal(removed.length,1);
    assert.equal(removed[0].fields.page,target==='remoteDetail'?'conversation':'new_task');
  }
});

test('desktop document reads delay the cancellable dialog, cancel immediately and reject stale results',async()=>{
  for(const remoteDetail of [true,false]){
    const {view,state}=setup();
    const read=Promise.withResolvers();
    const discarded=[];
    let active;
    view.remoteDetail=remoteDetail;
    view.desktopDrafts={
      importDocument:(id,uri,dir,live)=>{active=live;return read.promise},
      discard:id=>discarded.push(id)
    };
    const adding=view.selectMedia('文件');
    await next();
    assert.equal(state.progress,false);assert.equal(view.picking,true);
    assert.equal(state.timer.delay,350);
    state.timer.fn();assert.equal(state.progress,true);
    view.cancelPicker();await adding;
    assert.equal(active(),false);assert.equal(state.timer,undefined);
    assert.equal(view.picking,false);assert.equal(state.progress,false);
    read.resolve(item('draft-file'));await next();
    assert.deepEqual(discarded,['draft-file']);assert.deepEqual(state.notices,[]);
    assert.deepEqual(view.attachments.map(a=>a.id),['prior']);
  }
});

test('oversized desktop documents use an alert in both composers; quick imports bypass progress',async()=>{
  const message='单个附件大小超过当前客户端允许的上限。';
  for(const remoteDetail of [true,false]){
    const {view,state}=setup();
    view.remoteDetail=remoteDetail;
    let discardCount=0;
    view.desktopDrafts={importDocument:async()=>{throw Error(message)},discard:()=>discardCount++};
    await view.selectMedia('文件');
    assert.deepEqual(state.notices,[['无法添加附件',message]]);
    assert.equal(state.timer,undefined);assert.equal(discardCount,1);
    view.desktopDrafts.importDocument=async id=>item(id);
    await view.selectMedia('文件');
    assert.equal(state.progress,false);assert.equal(state.timer,undefined);
    assert.equal(discardCount,1);
    assert.deepEqual(view.attachments.map(a=>a.id),['prior','draft-file']);
  }
});
