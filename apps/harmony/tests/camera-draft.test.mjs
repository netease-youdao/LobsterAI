import {analytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import * as policy from '../entry/src/main/ets/model/HomeAttachmentPolicy.ts';

const source=name=>readFileSync(new URL('../entry/src/main/ets/'+name+'.ets',import.meta.url),'utf8');
const method=(name,start,end)=>{
  const body=source(name), at=body.indexOf(start), stop=body.indexOf(end,at+start.length);
  assert.ok(at>=0 && stop>at);
  return body.slice(at,stop);
};
const sync=name=>method(name,'  private syncCameraDrafts():void {','\n  }')+'\n  }';
const code=['model/CameraDraft','model/UploadImages'].map(source).join('\n').replace(/^import .*$/gm,'').replace(/^export /gm,'');
const methods=method('components/HomeComposer','  private cancelPicker()', '  private showAttachmentNotice(');
const script=stripTypeScriptTypes(code+'\n({takeCameraPhoto,CameraDraftOwner,withUploadImages,view:new class {\n'+methods+
  '\n},home:new class {\n'+method('pages/Index','  private confirmCloudInput(','  private syncCameraDrafts(')+
  sync('pages/Index')+'\n},detail:new class {\n'+sync('components/CloudDetailContent')+'\n}})');
const host={cacheDir:'/private/cache'};
const path=host.cacheDir+'/camera-draft-1.jpg', uri='file://'+path;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const item=uri=>({uri,id:uri,image:true,label:'相机照片'});
function setup(){
  const files=new Set(),protectedPaths=new Set(),removed=[],toasts=[];
  const state={login:1,size:1234,read:async uri=>item(uri),pick:async dest=>({resultCode:0,resultUri:dest}),pack:async()=>{}};
  let seq=0,open=0;
  const fileIo={OpenMode:{READ_ONLY:0,CREATE:1,WRITE_ONLY:2,NOFOLLOW:4,TRUNC:8},
    access:async path=>files.has(path),
    lstat:async p=>({isFile:()=>files.has(p),size:state.size}),
    open:async (p,mode)=>{
      if(mode){assert.ok(!files.has(p));files.add(p)}
      else assert.ok(files.has(p.replace('file://','')));
      ++open;return {fd:1}
    },close:async()=>{--open},
    unlink:async p=>{removed.push(p);files.delete(p)}};
  const cameraPicker={PickerMediaType:{PHOTO:'photo'},pick:async(ctx,types,opts)=>{
    assert.equal(ctx,host);assert.equal(open,0);assert.deepEqual([...types],['photo']);
    assert.equal(opts.cameraPosition,'back');
    const target=opts.saveUri.replace('file://','');
    assert.ok(files.has(target));assert.ok(protectedPaths.has(target));
    return state.pick(opts.saveUri)
  }};
  const release=async()=>{};
  const image={createImageSource:()=>({getImageInfo:async()=>({size:{width:8,height:8}}),
    createPixelMap:async()=>({release}),release}),createImagePacker:()=>({packToFile:()=>state.pack(),release})};
  const api=runInNewContext(script,{analytics,...policy,Error,fileIo,cameraPicker,image,localPreview:false,
    util:{generateRandomUUID:()=>String(++seq)},fileUri:{getUriFromPath:path=>'file://'+path},
    camera:{CameraPosition:{CAMERA_POSITION_BACK:'back'}},protectCacheFile:p=>protectedPaths.add(p),releaseCacheFile:p=>protectedPaths.delete(p),
    businessFormsConnection:()=>({login:state.login}),sameBusinessLogin:(a,b)=>a.login===b.login,readHomeAttachment:uri=>state.read(uri)});
  const {view,home,detail,CameraDraftOwner}=api;
  Object.assign(home,{desktopDrafts:{update(){}},cameraDrafts:new CameraDraftOwner(),sessionAttachments:new Map(),homeCloud:[],homeAttachments:[],
    attachments:[],cloudAttachments:[],currentId:''});
  Object.assign(detail,{cameraDrafts:new CameraDraftOwner(),followAttachments:[]});
  Object.assign(view,{attachmentEnabled:true,attachmentLimit:5,generation:0,importSequence:0,closeImportProgress(){},
    getUIContext:()=>({getHostContext:()=>host}),toast:message=>toasts.push(message),showAttachmentNotice:(_,messages)=>toasts.push(...messages)});
  Object.defineProperty(view,'attachments',{get:()=>home.attachments,set:items=>{home.attachments=items;home.syncCameraDrafts()}});
  return {...api,files,state,removed,toasts,protectedPaths};
}
test('camera uses an existing private writable URI and only clears that file on removal',async()=>{
  const {view,files,removed,protectedPaths}=setup();
  const gallery=item('file://media/Photo/camera-draft-1.jpg');
  view.attachments=[gallery];
  await view.selectMedia('相机');
  assert.equal(view.attachments[1].uri,uri);
  assert.deepEqual([...files],[path]);assert.deepEqual([...protectedPaths],[path]);
  view.attachments=[gallery];view.attachments=[];await tick();
  assert.deepEqual(removed,[path]);assert.equal(protectedPaths.size,0);
});
test('a nonstandard result URI is never used for reads or cleanup when a private output is available',async()=>{
  const {view,state,removed}=setup();
  state.pick=async()=>({resultCode:0,resultUri:'file://media/photo'});
  await view.selectMedia('相机');
  assert.equal(view.attachments[0].uri,uri);
  view.attachments=[];assert.deepEqual(removed,[path]);
});
test('picker cancel, launch failure, empty output, mismatched public URI and rejection leave no private file',async()=>{
  for(const [pick,message] of [
    [async()=>({resultCode:-1}),undefined],
    [async()=>{throw {code:16000050}},undefined],
    [async()=>{throw new Error('/private/path')},'当前设备没有可用的相机'],
    [async()=>({resultCode:0}),'未获取到相机照片'],
    [async()=>({resultCode:0,resultUri:'file://media/photo'}),'未获取到相机照片'],
    [async()=>({resultCode:0,resultUri:uri}),'附件数量或大小超过限制']
  ]){
    const {view,state,removed,toasts,protectedPaths}=setup();
    view.checkAttachments=async()=>{throw new Error('附件数量或大小超过限制')};
    if(message==='未获取到相机照片')state.size=0;
    state.pick=pick;
    await view.selectMedia('相机');await tick();
    assert.deepEqual(removed,[path]);assert.equal(protectedPaths.size,0);
    assert.deepEqual(toasts,message?[message]:[]);assert.equal(view.attachments.length,0);
  }
});
test('a preexisting destination is never opened, overwritten or deleted',async()=>{
  const {view,files,removed,toasts}=setup();
  files.add(path);await view.selectMedia('相机');
  assert.ok(files.has(path));assert.deepEqual(removed,[]);assert.deepEqual(toasts,['无法准备相机照片，请稍后重试']);
});
test('account and editor changes during camera UI discard the late result only after picker returns',async()=>{
  for(const mode of ['account','editor']){
    const {view,state,removed}=setup(),pick=Promise.withResolvers();
    state.pick=()=>pick.promise;
    const pending=view.selectMedia('相机');await tick();
    if(mode==='account')state.login++;else view.generation++;
    assert.deepEqual(removed,[]);pick.resolve({resultCode:0,resultUri:uri});await pending;
    assert.deepEqual(removed,[path]);assert.equal(view.attachments.length,0);
  }
});
test('cancellation waits for a pending native photo read before cleanup',async()=>{
  const {view,state,removed}=setup(),read=Promise.withResolvers();
  state.read=()=>read.promise;
  const pending=view.selectMedia('相机');await tick();view.cancelPicker();await pending;
  assert.deepEqual(removed,[]);read.resolve(item(uri));await tick();
  assert.deepEqual(removed,[path]);assert.equal(view.attachments.length,0);
});
test('a background draft, optimistic desktop turn and in-flight image encoding independently pin the same file',async()=>{
  const {view,home,removed,withUploadImages,state,protectedPaths}=setup(),pack=Promise.withResolvers();
  await view.selectMedia('相机');
  home.homeAttachments=view.attachments;home.currentId='task';view.attachments=[];
  assert.deepEqual(removed,[]);
  home.currentId='';view.attachments=home.homeAttachments;
  home.outgoingTurn={user:{attachments:view.attachments}};
  state.pack=()=>pack.promise;
  const upload=withUploadImages(view.attachments,host.cacheDir,()=>true,async()=>{throw new Error('offline')});
  await tick();view.attachments=[];assert.deepEqual(removed,[]);
  home.outgoingTurn=undefined;home.syncCameraDrafts();home.cameraDrafts.close();
  assert.deepEqual(removed,[]);assert.ok(protectedPaths.has(path));pack.resolve();
  await assert.rejects(upload,/offline/);await tick();
  assert.deepEqual(removed.sort(),[path,host.cacheDir+'/input-photo-2.jpg']);assert.equal(protectedPaths.size,0);
});
test('an inactive session remains retryable until deleted, a restored active session ignores the stale saved copy',async()=>{
  for(const restore of [false,true]){
    const {view,home,removed}=setup();
    home.currentId='active';await view.selectMedia('相机');
    home.sessionAttachments.set('active',view.attachments);
    home.currentId='other';view.attachments=[];
    assert.deepEqual(removed,[]);
    if(restore){home.currentId='active';view.attachments=home.sessionAttachments.get('active');view.attachments=[]}
    else{home.sessionAttachments.clear();home.syncCameraDrafts()}
    assert.deepEqual(removed,[path]);
  }
});
test('cloud draft and pending follow-up photo survive send until replaced by task history or closed',async()=>{
  for(const close of [true,false]){
    const {takeCameraPhoto,detail,removed}=setup();
    const photo=await takeCameraPhoto(host,()=>true);
    detail.followAttachments=[item(photo.uri)];detail.syncCameraDrafts();
    photo.release();photo.release();
    detail.pendingInput={attachments:detail.followAttachments};detail.followAttachments=[];detail.syncCameraDrafts();
    assert.deepEqual(removed,[]);
    if(close)detail.cameraDrafts.close();
    else{detail.pendingInput=undefined;detail.syncCameraDrafts()}
    detail.cameraDrafts.close();assert.deepEqual(removed,[path]);
  }
});
test('first cloud input survives route promotion and releases on its own server echo only',async()=>{
  const {takeCameraPhoto,home,removed}=setup();
  const photo=await takeCameraPhoto(host,()=>true);
  home.cloudAttachments=[item(photo.uri)];home.syncCameraDrafts();photo.release();
  const initialInput={requestId:'unique',attachments:home.cloudAttachments};
  home.homeCloud=[{id:'',initialInput}];home.cloudAttachments=[];home.syncCameraDrafts();
  home.confirmCloudInput('unique');assert.deepEqual(removed,[]);
  home.homeCloud=[{id:'task',initialInput}];home.syncCameraDrafts();
  home.confirmCloudInput('old');assert.deepEqual(removed,[]);
  home.confirmCloudInput('unique');assert.deepEqual(removed,[path]);
});
