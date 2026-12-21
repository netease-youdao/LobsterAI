import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../entry/src/main/ets/model/UploadImages.ets',import.meta.url),'utf8');
const code=stripTypeScriptTypes(source.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\n({uploadSize,withUploadImages})');
const photo=Object.freeze({id:'photo',label:'图片',image:true,uri:'content://album/7',fileName:'shot.heic'});
const document=Object.freeze({...photo,id:'doc',image:false});
const video=Object.freeze({...document,id:'video',uri:'content://album/2',fileName:'clip.mov'});
const cache='/private/cache';
function pipeline(onPack=async()=>{}) {
  const live=new Set(),files=new Set(),opened=[];
  let seq=0;
  function hold(props){
    const v={...props,release:async()=>assert.ok(live.delete(v))};
    live.add(v);
    return v;
  }
  const image={
    createImageSource:()=>hold({getImageInfo:async()=>({size:{width:4000,height:3000}}),
      createPixelMap:async({desiredSize})=>hold({size:desiredSize})}),
    createImagePacker:()=>hold({packToFile:onPack})
  };
  const fileIo={OpenMode:{READ_ONLY:0,CREATE:1,WRITE_ONLY:2,TRUNC:4},
    open:async(path,mode)=>{
      if(mode)files.add(path);
      opened.push(path);
      return hold({fd:opened.length});
    },close:file=>file.release(),unlink:async path=>{files.delete(path)}
  };
  const tools=runInNewContext(code,{image,fileIo,retainCameraPhotos:()=>()=>{},util:{generateRandomUUID:()=>String(++seq)},
    fileUri:{getUriFromPath:path=>'file://'+path}});
  return {...tools,opened,files,live};
}
test('photo decode uses Android power-of-two sampling on either axis and never upscales',()=>{
  const {uploadSize}=pipeline();
  for(const [w,h,x,y] of [[6000,4000,1500,1000],[3000,4000,1500,2000],[2048,1,2048,1],
    [90,60,90,60],[1,8000,1,2000],[4097,2048,2048,1024]]) {
    assert.deepEqual({...uploadSize(w,h)},{width:x,height:y});
  }
  assert.throws(()=>uploadSize(0,100));
});
test('only photos are encoded, metadata changes only within the upload scope and originals stay intact',async()=>{
  const {withUploadImages,files,live,opened}=pipeline(async (pixel,fd,opts)=>{
    assert.deepEqual({...pixel.size},{width:2000,height:1500});
    assert.deepEqual({...opts},{format:'image/jpeg',quality:90});
  });
  const result=await withUploadImages([photo,document,video],cache,()=>true,async ([pic,doc,movie])=>{
    assert.equal(files.size,1);
    assert.ok(files.has(pic.uri.slice(7)));
    assert.equal(live.size,0);
    assert.equal(pic.fileName,'image-photo.jpg');
    assert.ok(pic.image);
    assert.equal(pic.id,photo.id);
    assert.equal(doc,document);
    assert.equal(movie,video);
    return 101;
  });
  assert.equal(result,101);
  assert.equal(files.size,0);
  assert.deepEqual(opened,[photo.uri,cache+'/input-photo-1.jpg']);
  assert.equal(photo.fileName,'shot.heic');
});
test('partial encode failure or cancellation releases every handle and prevents a late upload',async()=>{
  for(const failure of ['encode','cancel','consume']) {
    let active=true,attempts=0,reached=false;
    const {withUploadImages,files,live}=pipeline(async ()=>{
      attempts++;
      if(attempts===2) {
        if(failure==='encode')throw Error('invalid input');
        if(failure==='cancel')active=false;
      }
    });
    await assert.rejects(withUploadImages([photo,{...photo,id:'two'}],cache,()=>active,async()=>{
      reached=true;throw Error('request failed');
    }),failure==='encode'?/无法读取所选图片/:failure==='cancel'?/当前输入已变化/:/request failed/);
    assert.equal(reached,failure==='consume');
    assert.equal(files.size,0);
    assert.equal(live.size,0);
  }
});
test('overlapping attempts do not delete each other’s JPEG',async()=>{
  const {withUploadImages,files}=pipeline();
  await withUploadImages([photo],cache,()=>true,async ([a])=>{
    await withUploadImages([photo],cache,()=>true,async ([b])=>{
      assert.notEqual(a.uri,b.uri);
      assert.equal(files.size,2);
    });
    assert.deepEqual([...files],[a.uri.slice(7)]);
  });
  assert.equal(files.size,0);
});
