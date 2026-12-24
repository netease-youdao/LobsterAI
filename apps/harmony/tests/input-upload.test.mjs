import test from 'node:test';
import assert from 'node:assert/strict';
import {validateUpload,uploadPartSize} from '../entry/src/main/ets/model/InputUpload.ts';
import {prepareText} from '../entry/src/main/ets/model/RemoteContinue.ts';

const policy={features:{inputUpload:true},policyVersion:'p1',limits:{maxInputCount:3,maxInputBytes:'20',maxImageBytes:'9',maxImageFrameBytes:'12'},
  usage:{uploadRemainingBytes:'20'},types:[{extensions:['png'],category:'image',inputAllowed:true,maxFileBytes:'9'},
    {extensions:['pdf'],category:'document',inputAllowed:true,maxFileBytes:'14'}]};
const files=[{name:'照片.PNG',image:true,size:9},{name:'笔记.pdf',image:false,size:8}];
test('upload policy checks extension, individual size, quota and actual base64 framing',()=>{
  assert.equal(validateUpload(files,policy),17);
  for(const bad of [[{...files[0],name:'a.js'}],[{...files[1],image:true}],[{...files[1],size:15}],[{...files[1],size:0}]])
    assert.throws(()=>validateUpload(bad,policy));
  assert.throws(()=>validateUpload(files,{...policy,usage:{uploadRemainingBytes:'16'}}),/额度/);
  assert.throws(()=>validateUpload(files,{...policy,limits:{...policy.limits,maxImageFrameBytes:'11'}}),/图片总大小/);
});
test('accepts archive inputs when advertised by the server policy',()=>{
  const archivePolicy={...policy,types:[...policy.types,{extensions:['zip'],category:'archive',inputAllowed:true,maxFileBytes:'20'}]};
  assert.equal(validateUpload([{name:'bundle.zip',image:false,size:12}],archivePolicy),12);
});
test('resumed uploads honor server chunk size and validate the saved part indexes',()=>{
  const asset={assetId:'x',partBytes:'5',partCount:3,completedParts:[1,3]};
  assert.equal(uploadPartSize(asset,12),5);
  for (const bad of [{partBytes:'0'},{partBytes:'17000000'},{partCount:4},{completedParts:[0]}])
    assert.throws(()=>uploadPartSize({...asset,...bad},12));
});
test('attachment-only continuation binds the same draft and ready asset, with no text-only fallback',async()=>{
  const caps=['input_attachments_v1','input_schema_v2','session.continue'];
  const device={deviceId:'d',remoteEnabled:true,protocolVersion:1,connectionStatus:'online',grant:{status:'active',permissions:['sessions:control']},capabilities:caps};
  const target={device:'d',session:'s',version:'10',status:'',run:''};
  const upload={assetId:'asset',version:'2',kind:'uploaded_asset',intent:'file'};
  let uploads=0,prep;
  const selected={draftId:'draft',ids:['attachment'],labels:['报告.pdf'],images:false,upload:async()=>{uploads++;return [upload]}};
  const run=async(uploadEnabled)=>prepareText(async(path,raw)=>{
    if(raw){prep=JSON.parse(raw);return JSON.stringify({preparationId:prep.preparationId,status:'ready',inputDigest:'digest'});}
    if(path.endsWith('/input-capabilities'))return JSON.stringify({inputSchemaVersions:[2],capabilities:caps,
      features:{fileUpload:uploadEnabled,modelSelection:true,textInput:true},purposes:{send_message:{supported:true,available:true}},limits:{maxTextBytes:50,maxAttachments:1}});
    return JSON.stringify({enabled:true,protocolVersions:[1],projectionVersions:[4],capabilities:[...caps,'reply_content_v1'],
      features:{sessionControl:true,textInput:true,fileUpload:true},limits:{maxTextBytes:50},serverTime:'2026-12-09T09:00:00Z'});
  },target,device,'',()=> 'uuid',()=>true,()=>0,async()=>{},undefined,selected);
  await assert.rejects(run(false),/附件上传/);assert.equal(uploads,0);
  const pending=await run(true);
  assert.equal(uploads,1); assert.equal(prep.draftId,'draft');assert.deepEqual(prep.input.attachments,[upload]);
  assert.deepEqual(pending.attachmentIds,['attachment']);assert.equal(JSON.parse(pending.body).payload.inputDigest,'digest');
});
