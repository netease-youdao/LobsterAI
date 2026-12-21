import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {confirmedDraftIds} from '../entry/src/main/ets/model/RemoteContinue.ts';
import {attachmentFileName} from '../entry/src/main/ets/model/HomeAttachmentPolicy.ts';

const source=readFileSync(new URL('../entry/src/main/ets/model/RemoteDraftFiles.ets',import.meta.url),'utf8');
const code=stripTypeScriptTypes(source.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\nRemoteDraftFiles');
const cache='/app/cache',current=()=>true;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const uri='provider://external/report.pdf';
function setup(){
  const files=new Map(),guard=new Set(),handles=new Set();
  let next=0;
  const state={failRead:false,readSize:4,writeSize:2,infinite:false,packed:0,afterRead:()=>{}};
  const fileIo={
    OpenMode:{READ_ONLY:0,WRITE_ONLY:1,CREATE:2,NOFOLLOW:4},
    access:async path=>files.has(path),unlink:async path=>files.delete(path),
    open:async (path,mode)=>{
      if(mode){assert.ok(guard.has(path));files.set(path,Buffer.alloc(0))}
      if(!files.has(path))throw Error('permission expired');
      const fd={path,pos:0};handles.add(fd);return {fd};
    },close:async f=>assert.ok(handles.delete(f.fd)),
    lstat:async path=>({isFile:()=>files.has(path),size:files.get(path).length}),
    stat:async path=>({size:files.get(path).length}),
    read:async(fd,buf)=>{
      if(state.infinite)return buf.byteLength;
      if(state.failRead && fd.pos)throw Error('provider stopped responding');
      const bytes=files.get(fd.path).subarray(fd.pos,fd.pos+state.readSize);
      new Uint8Array(buf).set(bytes);fd.pos+=bytes.length;await state.afterRead();return bytes.length;
    },
    write:async(fd,data)=>{
      if(state.infinite)return data.byteLength;
      const fragment=Buffer.from(data).subarray(0,state.writeSize);
      files.set(fd.path,Buffer.concat([files.get(fd.path),fragment]));
      return fragment.length;
    }
  };
  const Drafts=runInNewContext(code,{fileIo,Error,attachmentFileName,
    fileUri:{FileUri:class{constructor(path){this.name=path.split('/').pop()}},getUriFromPath:path=>path},
    util:{generateRandomUUID:()=>String(++next)},verifiedVideoName:async()=>'',retainCameraPhotos:()=>()=>{},
    protectCacheFile:p=>guard.add(p),releaseCacheFile:p=>guard.delete(p),
    encodePhoto:async(src,path)=>{state.packed++;files.set(path,Buffer.concat([Buffer.from('jpeg:'),files.get(src)]))}
  });
  return {drafts:new Drafts(),files,guard,handles,state};
}

test('documents survive permission expiry, repeated failed uploads and same-name removal without owning the original',async()=>{
  const {drafts,files,guard,handles}=setup();
  files.set(uri,Buffer.from('first document'));
  const a=await drafts.importDocument('1',uri,cache,current);
  files.set(uri,Buffer.from('second document'));
  const b=await drafts.importDocument('2',uri,cache,current);
  assert.notEqual(a.uri,b.uri);
  assert.match(a.uri,/^\/app\/cache\/draft-input-\d+\.tmp$/);
  assert.equal(a.fileName,'report.pdf');
  assert.equal(files.get(uri).toString(),'second document');
  files.delete(uri);
  for(let attempt=0;attempt<3;attempt++){
    const [x,y]=await drafts.prepare([a,b],cache,current);
    assert.equal(files.get(x.uri).toString(),'first document');
    assert.equal(files.get(y.uri).toString(),'second document');
  }
  drafts.update([b]);await tick();
  assert.deepEqual([...guard],[b.uri]);assert.deepEqual([...files.keys()],[b.uri]);
  files.set(b.uri,Buffer.from('truncated'));
  await assert.rejects(drafts.prepare([b],cache,current),/无法读取所选附件/);
  drafts.close();drafts.close();await tick();
  assert.equal(files.size+guard.size+handles.size,0);
});

test('empty, failed, oversized and cancelled provider reads never publish partial copies',async()=>{
  for(const mode of ['empty','read','write','large','cancel','close']){
    const {drafts,files,guard,handles,state}=setup();
    files.set(uri,Buffer.from(mode==='empty'?'':'initial'));
    state.infinite=mode==='large';state.failRead=mode==='read';
    if(mode==='write')state.writeSize=0;
    const pending=Promise.withResolvers();let active=true;
    if(mode==='cancel'||mode==='close')state.afterRead=()=>pending.promise;
    const operation=drafts.importDocument('file',uri,cache,()=>active);
    if(mode==='cancel'||mode==='close'){
      await tick();assert.equal(guard.size,1);
      if(mode==='close')drafts.close();else active=false;
      pending.resolve();
    }
    await assert.rejects(operation,mode==='large'?/单个附件大小超过当前客户端允许的上限/:/无法读取所选附件/);
    assert.deepEqual([...files.keys()],[uri]);assert.equal(guard.size+handles.size,0);
  }
});

test('media snapshots keep the first converted JPEG and raw video without opening the provider again',async()=>{
  const {drafts,files,guard,state}=setup();
  const photo={id:'image',uri:'album://photo',label:'图片',image:true,fileName:'img.heic'};
  const video={id:'video',uri:'album://movie',label:'movie.mp4',image:false,fileName:'movie.mp4'};
  files.set(photo.uri,Buffer.from('image'));files.set(video.uri,Buffer.from('video'));
  for(let i=0;i<2;i++){
    const [a,b]=await drafts.prepare([photo,video],cache,current);
    assert.equal(a.fileName,'image-image.jpg');assert.equal(b.fileName,'movie.mp4');
    assert.equal(files.get(a.uri).toString(),'jpeg:image');assert.equal(files.get(b.uri).toString(),'video');
    files.delete(photo.uri);files.delete(video.uri);
  }
  assert.equal(state.packed,1);assert.equal(guard.size,2);
  drafts.close();await tick();assert.equal(files.size+guard.size,0);
});

test('only the matching successful command or its projected user row can consume the submitted IDs',()=>{
  const pending={id:'send',attachmentIds:['file']};
  for(const status of ['queued','claimed','applying','reconciling','rejected','expired'])
    assert.deepEqual(confirmedDraftIds(pending,'send',status),[]);
  for(const status of ['accepted','received','applied']){
    assert.deepEqual(confirmedDraftIds(pending,'old',status),[]);
    assert.deepEqual(confirmedDraftIds(pending,'send',status),['file']);
  }
  assert.deepEqual(confirmedDraftIds(pending,'old','',true),[]);
  assert.deepEqual(confirmedDraftIds(pending,'send','rejected',true),[]);
  assert.deepEqual(confirmedDraftIds(pending,'send','',true),['file']);
});
