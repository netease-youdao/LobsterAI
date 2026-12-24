import {analytics} from './fixtures/analytics.mjs';
import {sharePanel} from './fixtures/share-panel.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, open, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import * as artifacts from '../entry/src/main/ets/model/Artifacts.ts';

const source = path => readFileSync(new URL('../entry/src/main/ets/'+path+'.ets',import.meta.url),'utf8');
const files = source('model/ArtifactFiles').replace(/^import .*;$/gm,'').replaceAll('export async','async');
function method(component,name,globals) {
  const lines = source(component).split('\n');
  const i = lines.findIndex(line => line.startsWith('  private async '+name+'('));
  assert.ok(i>=0);
  return runInNewContext(stripTypeScriptTypes('new class {\n'+lines.slice(i,lines.indexOf('  }',i+1)+1).join('\n')+'\n}'),globals);
}

test('Office preview spaces concurrent launches and drops a request closed during the wait',async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:5000});
  const launches = [];
  const preview = runInNewContext(stripTypeScriptTypes(files)+'\npreviewOffice',{
    ...artifacts,fileIo:{access:async () => true},protectCacheFile:()=>{},
    fileUri:{getUriFromPath:path=>path},systemDateTime:{getUptime:Date.now,TimeType:{}},setTimeout,
    filePreview:{canPreview:async () => true,openPreview:async (_,file) => launches.push([file.title,Date.now()])}
  });
  const show = (name,current=()=>true) => preview(name,'/cache/original',{},current);
  await show('a.pptx');
  let active = true;
  const pending = [show('closed.pptx',()=>active),show('b.docx'),show('c.xlsx')];
  await new Promise(resolve=>setImmediate(resolve));
  active = false;
  t.mock.timers.tick(1000);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(launches,[['a.pptx',5000],['b.docx',6000]]);
  t.mock.timers.tick(1000);
  assert.deepEqual(await Promise.all(pending),[false,true,true]);
  assert.deepEqual(launches.at(-1),['c.xlsx',7000]);
});

test('Office preview handles unsupported devices, dismissed requests and a failed system launch',async () => {
  const opened = [];
  const filePreview = {
    canPreview:async () => false,
    openPreview:async (_,file) => { opened.push(file); }
  };
  const preview = runInNewContext(stripTypeScriptTypes(files)+'\npreviewOffice',{
    ...artifacts,filePreview,fileIo:{access:async () => true},protectCacheFile:()=>{},
    fileUri:{getUriFromPath:path=>'file://'+path},systemDateTime:{getUptime:Date.now,TimeType:{}},setTimeout
  });
  let active = true;
  const open = () => preview('报告.pptx','/cache/original',{},() => active);
  assert.equal(await open(),false);
  filePreview.canPreview = async () => { active = false; return true; };
  assert.equal(await open(),false);
  assert.equal(opened.length,0);
  active = true;
  filePreview.canPreview = async () => true;
  assert.equal(await open(),true);
  assert.equal(opened[0].uri,'file:///cache/shared/报告.pptx');
  assert.equal(opened[0].title,'报告.pptx');
  filePreview.openPreview = async () => { throw Error('permission denied'); };
  assert.equal(await open(),false);
});

test('gallery publication submits source bytes once with an image extension, including a nameless JPEG',async t => {
  const root = await mkdtemp(join(tmpdir(),'gallery-action-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const sourcePath = join(root,'original');
  const bytes = Buffer.from([0xff,0xd8,0xff,0xe0,0x01,0xff,0xd9]);
  await writeFile(sourcePath,bytes);
  const committed = [];
  let rejectResource = false;
  const save = runInNewContext(stripTypeScriptTypes(files)+'\nsaveArtifactPhoto',{
    ...artifacts, fileIo:{access:async path=>access(path).then(()=>true,()=>false),copyFile,mkdir,rename,unlink},
    fileUri:{getUriFromPath:path=>path},util:{generateRandomUUID:randomUUID},protectCacheFile:()=>{},
    uniformTypeDescriptor:{getUniformDataTypeByMIMEType:mime=>mime,getTypeDescriptor:mime=>mime==='image/jpeg'?{filenameExtensions:['.jpg']}:undefined},
    photoAccessHelper:{PhotoType:{IMAGE:1},ResourceType:{IMAGE_RESOURCE:1},
      MediaAssetChangeRequest:{createAssetRequest:(_ctx,type,extension,{title})=>({
        type,extension,title,addResource(kind,uri){if (rejectResource) throw Error('unreadable');this.uri=uri;assert.equal(kind,1);}
      })},getPhotoAccessHelper:()=>({applyChanges:async request=>committed.push({...request,bytes:await readFile(request.uri)})})}
  });
  const file = {name:'旅行:照片',mimeType:'image/jpeg; quality=90'};
  await save(file,sourcePath,{},()=>true);
  assert.equal(committed.length,1);
  assert.equal(committed[0].title,'旅行_照片');
  assert.equal(committed[0].extension,'jpg');
  assert.equal(committed[0].uri,join(root,'shared','original.jpg'));
  assert.deepEqual(committed[0].bytes,bytes);
  rejectResource = true;
  await assert.rejects(save(file,sourcePath,{},()=>true),/unreadable/);
  await save(file,sourcePath,{},()=>false);
  await assert.rejects(save({name:'unknown'},sourcePath,{},()=>true),/Unknown image format/);
  assert.equal(committed.length,1);
});

test('file preview distinguishes share and direct save, retrying an expired grant with the downloaded original',async () => {
  const routes=[], messages=[];
  let attempts=0, loads=0;
  const taps=[];
  const view=method('components/ArtifactPreview','performExport',{
    playTapFeedback:()=>taps.push('share'),playCopyFeedback:()=>taps.push('saved'),
    analytics,...artifacts,downloadFailureMessage:()=>'',shareArtifact:async(_file,path)=>routes.push(['share',path]),
    saveArtifactPhoto:async(_file,path)=>{routes.push(['album',path]);if (++attempts===1) throw {code:201};}
  });
  Object.assign(view,{file:{name:'original.bmp',mimeType:'image/bmp',compatiblePreview:{sha256:'a'.repeat(64),sizeBytes:45,mimeType:'image/png'}},
    path:'preview.png',visible:true,ctx:()=>({}),tr:s=>s,toast:s=>messages.push(s),
    loader:async()=>{loads++;return 'original.bmp';}
  });
  await view.performExport('photo');
  assert.deepEqual(messages,['请再点一次保存到相册']);
  await view.performExport('photo');
  assert.equal(loads,1);
  await view.performExport('share');
  assert.deepEqual(routes,[['album','original.bmp'],['album','original.bmp'],['share','original.bmp']]);
  assert.deepEqual(messages,['请再点一次保存到相册','已保存到相册']);
  view.loader=async()=>{view.visible=false;return 'late.bmp';};
  await view.performExport('photo');
  assert.equal(routes.length,3);
  view.visible=true;
  view.file={...view.file,originalAvailable:false};
  await view.performExport('photo');
  assert.equal(messages.at(-1),'原文件不可用');
  assert.deepEqual(taps,['saved','share']);
  assert.equal(routes.length,3);
});

test('Token and current conversation PNGs go to the system sheet with default actions intact',async () => {
  const sent=[];
  const sdk={analytics,fileUri:{getUriFromPath:path=>'file://'+path},systemShare:{
    SharedData:class {constructor(data){Object.assign(this,data);}},
    ShareController:class {constructor(data){this.data=data;} async show(_ctx,options){sent.push([this.data,options]);}}
  }};
  const panel=sharePanel(sdk.systemShare);
  const token=method('pages/TokenActivity','share',{...sdk,...panel});
  const convo=method('components/ConversationShare','deliver',{...sdk,...panel,fileIo:{access:async path=>path==='conversation.png'}});
  Object.assign(token,{ctx:()=>({}),tr:s=>s,previewPath:'token.png',previewLoaded:true});
  Object.assign(convo,{active:true,phase:'preview',ctx:()=>({}),tr:s=>s,current:()=>{},output:'conversation.png'});
  await token.share();await convo.deliver();
  convo.current=()=>{throw Error('stale');};
  await convo.deliver();
  assert.deepEqual(sent.map(([r,options])=>[r.utd,r.uri,r.title,Object.keys(options)]),[
    ['general.png','file://token.png','Token 活动',[]],['general.png','file://conversation.png','对话分享',[]]
  ]);
  assert.ok(convo.notice);
});


test('share completion listeners detach on failure and allow a clean retry', async () => {
  const sheets = [];
  const notices = [];
  class Sheet {
    constructor() { sheets.push(this); }
    on(event, callback) { this[event] = callback; }
    off(event, callback) { assert.equal(this[event], callback); delete this[event]; }
    async show() {
      this.late = this.shareCompleted;
      if (sheets.length === 1) throw Error('presentation failed');
    }
  }
  const {showSharePanel} = sharePanel({ShareController:Sheet});
  const open = () => showSharePanel({}, {}, () => notices.push('success'));
  await assert.rejects(open(), /presentation failed/);
  assert.equal(sheets[0].dismiss, undefined);
  assert.equal(sheets[0].shareCompleted, undefined);
  await open();
  sheets[0].late();
  assert.deepEqual(notices, []);
  sheets[1].shareCompleted();
  sheets[1].dismiss();
  sheets[1].late();
  assert.deepEqual(notices, ['success']);
});

test('saving to Files uses the picked destination and copies every original byte, including cancellation',async t => {
  const root=await mkdtemp(join(tmpdir(),'artifact-document-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const original=join(root,'original.zip'),dest=join(root,'selected-document');
  const bytes=Buffer.from([0x50,0x4b,0x03,0x04,0,0xff]);
  await writeFile(original,bytes);
  await writeFile(dest,Buffer.alloc(64));
  let choices=[],opens=0,outs=new Map();
  const fileIo={
    OpenMode:{WRITE_ONLY:1,TRUNC:2},open:async path=>{
      opens++;
      const handle=await open(path,'w');
      outs.set(handle.fd,handle);
      return handle;
    },
    close:async handle=>{outs.delete(handle.fd);await handle.close();},
    copyFile:async(path,fd)=>outs.get(fd).writeFile(await readFile(path))
  };
  const exportDocument=runInNewContext(stripTypeScriptTypes(files)+'\nexportArtifact',{
    ...artifacts,fileIo,
    picker:{DocumentViewPicker:class {
      async save({newFileNames}) {assert.equal(newFileNames[0],'sample.zip');return choices;}
    }}
  });
  assert.equal(await exportDocument({name:'sample.zip'},original,{}),false);
  assert.equal(opens,0);
  choices=[dest];
  assert.equal(await exportDocument({name:'sample.zip'},original,{}),true);
  assert.deepEqual(await readFile(dest),bytes);
  assert.equal(outs.size,0);
  await assert.rejects(exportDocument({name:'sample.zip'},join(root,'missing'),{}),/ENOENT/);
  assert.equal(outs.size,0);
});
