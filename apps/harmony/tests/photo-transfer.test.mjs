import {recordingAnalytics} from './fixtures/analytics.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {attachmentFileName} from '../entry/src/main/ets/model/HomeAttachmentPolicy.ts';
import {videoMime} from '../entry/src/main/ets/model/DownloadedVideoPolicy.ts';
import {validateUpload,uploadPartSize} from '../entry/src/main/ets/model/InputUpload.ts';
import {uploadCloudAsset,validateCloudFiles,CloudDraftUploads} from '../entry/src/main/ets/model/CloudUploads.ts';

const methods=['UploadImages','RemoteDraftFiles','RemoteInputUpload','CloudInputUpload'].map(file=>
  readFileSync(new URL('../entry/src/main/ets/model/'+file+'.ets',import.meta.url),'utf8')
).join('\n').replace(/^import .*$/gm,'').replace(/^export /gm,'');
const code=stripTypeScriptTypes(methods+'\n({uploadInputs,uploadCloudInputs,RemoteDraftFiles})');
const body=Buffer.from([255,216,4,5,6,7,8,9,10,255,217]);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const rule={inputAllowed:true,category:'image',extensions:['jpg'],maxFileBytes:12};
const policy={fileTypes:[rule],types:[rule],maxInputFiles:1,maxInputBytes:12,maxFileBytes:12,
  policyVersion:'1',features:{inputUpload:true},usage:{uploadRemainingBytes:12},
  limits:{maxImageBytes:12,maxInputBytes:12,maxImageFrameBytes:16,maxInputCount:1}};

for(const mode of ['desktop','cloud','low disk'])test(mode+' hashes, measures and transfers JPEG bytes in protocol order',async()=>{
  const cloud=mode==='cloud';
  const photos=[{id:'test',uri:'album://original',fileName:'a.heic',image:true,label:'图片'}];
  const files=new Map([[photos[0].uri,Buffer.alloc(500)]]),parts=new Map();
  let allocation,complete,serial=0;
  const fileIo={
    OpenMode:{READ_ONLY:0,CREATE:1,WRITE_ONLY:2,TRUNC:4},WhenceType:{SEEK_SET:0},
    open:async path=>{
      if(mode==='low disk' && path.startsWith('cache/'))throw Error('cache full');
      if(path===photos[0].uri)assert.ok(files.has(path),'provider access has expired');
      return {fd:{path,pos:0}};
    },close:async()=>{},unlink:async path=>files.delete(path),
    access:async path=>files.has(path),
    stat:async fd=>({size:files.get(fd.path || fd).length}),
    lstat:async path=>({isFile:()=>files.has(path),size:files.get(path).length}),
    lseek:(fd,pos)=>{fd.pos=pos},
    read:async(fd,buf)=>{
      const block=files.get(fd.path).subarray(fd.pos,fd.pos+Math.min(buf.byteLength,3));
      fd.pos+=block.length;new Uint8Array(buf).set(block);return block.length;
    }
  };
  const release=async()=>{};
  const image={createImageSource:()=>({getImageInfo:async()=>({size:{width:20,height:30}}),
    createPixelMap:async()=>({release}),release}),
    createImagePacker:()=>({packToFile:async(pic,fd)=>files.set(fd.path,body),packToData:async()=>Uint8Array.from(body).buffer,release})};
  function request(path,data){
    if(path.includes('file-policy'))return JSON.stringify(policy);
    if(path.endsWith('input-assets')||path==='assets/uploads'){
      allocation=JSON.parse(data);
      return JSON.stringify({assetId:'asset',uploadId:'session',partCount:3,partBytes:4,
        uploadStatus:'uploading',missingParts:[3,1,2]});
    }
    if(path.endsWith('/complete'))complete=JSON.parse(data);
    return JSON.stringify({status:'ready',assetId:'asset',version:'1',uploadId:'session',
      uploadStatus:'ready',asset:{assetId:'asset',version:'1',sha256:hash(body)}});
  }
  const http={RequestMethod:{PUT:'PUT'},HttpDataType:{STRING:'string'},createHttp:()=>({
    destroy(){},async request(path,{header,extraData}){
      const n=Number(path.split('/').pop());
      const bytes=Buffer.from(extraData);
      parts.set(n,bytes);
      assert.equal(header['X-Content-SHA256'],hash(bytes));
      if(cloud)assert.equal(header['X-Cloud-Environment-Id'],'environment');
      return {responseCode:200,result:JSON.stringify({code:0,data:{
        received:true,uploadId:'session',partNo:n,sha256:hash(bytes)}})};
    }
  })};
  const cryptoFramework={createMd(){
    const h=createHash('sha256');
    return {update:async({data})=>h.update(data),digest:async()=>({data:h.digest()})};
  }};
  const analytics=recordingAnalytics();
  const {uploadInputs,uploadCloudInputs,RemoteDraftFiles}=runInNewContext(code,{analytics,protectCacheFile(){},releaseCacheFile(){},
    retainCameraPhotos:()=>()=>{},
    attachmentFileName,videoMime,validateUpload,uploadPartSize,uploadCloudAsset,validateCloudFiles,image,fileIo,http,
    fileUri:{FileUri:class{constructor(path){this.name=path.split('/').pop()}},getUriFromPath:path=>path},
    util:{generateRandomUUID:()=>String(++serial),TextEncoder:{create:()=>({encodeInto:s=>Buffer.from(s)})}},
    settingsRequest:()=>request,cloudRead:()=>(path,env,data)=>request(path,data),cryptoFramework,
    setTimeout:fn=>queueMicrotask(fn)
  });
  const conn={headers:{},origin:'fixture'};
  const drafts=new RemoteDraftFiles();
  const out=cloud?
    await uploadCloudInputs(conn,'environment',undefined,policy,'draft',photos,new CloudDraftUploads(),()=>true,false,'cache'):
    await uploadInputs(conn,'device','draft',photos,()=>true,()=>{},'cache',false,drafts);
  assert.equal(out[0].assetId,'asset');
  if(!cloud)assert.equal(out[0].intent,'image');
  assert.equal(allocation.fileName,'image-test.jpg');
  assert.equal(allocation.mimeType,'image/jpeg');
  assert.equal(allocation.sizeBytes,String(body.length));
  assert.equal(allocation.sha256,hash(body));
  assert.equal(complete.sha256,hash(body));
  assert.deepEqual(Buffer.concat([1,2,3].map(n=>parts.get(n))),body);
  if(mode==='desktop'){
    assert.equal(files.size,2);
    files.delete(photos[0].uri);
  }else assert.deepEqual([...files.keys()],[photos[0].uri]);
  const events=analytics.events.filter(e=>e.action==='file_action').map(e=>e.fields);
  assert.deepEqual(events.map(e=>[e.operation,e.outcome,e.attachment_count]),cloud?
    [['validate','accepted','1']]:[['upload','started','1'],['upload','success','1']]);
  assert.doesNotMatch(JSON.stringify(events),/album:|original|image-test|a\.heic/);
  if (!cloud) {
    const firstId=allocation.uploadRequestId;
    await uploadInputs(conn,'device','draft',photos,()=>true,()=>{},'cache',true,drafts);
    assert.equal(allocation.uploadRequestId,firstId);
    assert.equal(allocation.sha256,hash(body));
    drafts.close();
    assert.equal(files.size,mode==='desktop'?0:1);
    const resumed=analytics.events.filter(e=>e.fields.operation==='resume_upload');
    assert.deepEqual(resumed.map(e=>e.fields.outcome),['started','success']);
  }
});
