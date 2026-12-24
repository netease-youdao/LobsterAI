import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {fixture} from './fixtures/business-forms.mjs';
import {CloudTaskDetail,cloudAccess} from '../entry/src/main/ets/model/CloudTasks.ts';
import {cloudArtifact,cloudLinkedFile,matchingOriginals,cloudShareRows} from '../entry/src/main/ets/model/CloudShare.ts';
import {artifactKind,exportFile,inlineImage,officePreviewName,previewKind} from '../entry/src/main/ets/model/Artifacts.ts';
import {selectedFor} from '../entry/src/main/ets/model/ConversationShare.ts';

test('cloud share selects the adjacent question and reply with exact original and generated image versions',async t=>{
  const server=fixture().listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const get=(path,env)=>fetch('http://localhost:'+server.address().port+'/api/cloud/v1/'+path,{headers:{'X-Cloud-Environment-Id':env}});
  const read=async(path,env)=>{const res=await get(path,env);assert.equal(res.status,200);return JSON.stringify((await res.json()).data)};
  const detail=new CloudTaskDetail(),access=cloudAccess(await read('capabilities','')),task='cloud-example';
  await detail.load(read,access,task,false);await detail.load(read,access,task,true);
  const originals=new Map(),rows=()=>cloudShareRows(detail.timeline(),originals,detail.run,new Map());
  assert.equal(access.inputAttachmentHistory,true);assert.deepEqual(selectedFor(rows(),'a1'),['a1']);
  const files=JSON.parse(await read('tasks/'+task+'/messages/u1/attachments',access.environment)).items;
  originals.set('u1',files);
  const selected=rows();assert.deepEqual(selectedFor(selected,'a1'),['u1','a1']);
  for(const row of selected){
    const block=row.blocks.at(-1).source;const path=row.user?'messages/u1/attachments/'+block.assetId:'artifacts/'+block.artifactId;
    const r=await get('tasks/'+task+'/'+path+'/versions/'+block.version+'/content',access.environment);
    assert.equal(r.status,200);
    assert.equal(createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex'),block.sha256);
  }
  originals.set('u1',[{...files[0],version:'2'}]);assert.equal(rows()[0].eligible,false);
});
test('thinking alone preserves separate replies, files on the last reply and reference eligibility',()=>{
  const msg=(id,run,fields)=>({messageId:id,runId:run,role:'assistant',revision:'1',...fields});
  const messages=[msg('thought','old',{blocks:[{type:'thinking',text:'过程'}]}),msg('a','old',{text:'中间结果'}),msg('b','old',{text:'完整结果'}),
    msg('ref','live',{contentRef:{}}),msg('active','live',{text:'生成中'})];
  const detail=new CloudTaskDetail();detail.messages=messages;
  detail.artifacts=[{artifactId:'file',version:'1',sha256:'hash',messageId:'a',runId:'old',fileName:'结果.pdf'}];
  const rows=cloudShareRows(detail.timeline(),new Map(),{id:'live',status:'running'},new Map([['old',{status:'succeeded'}]]));
  assert.deepEqual(rows.map(r=>r.id),['a','b']);
  assert.ok(rows.every(row=>row.eligible));
  assert.equal(rows[1].blocks.at(-1).file,'结果.pdf');
  assert.deepEqual(selectedFor(rows,'b'),['b']);
  const finished=cloudShareRows(detail.timeline(),new Map(),{id:'live',status:'succeeded'},new Map([['old',{status:'succeeded'}]]));
  assert.equal(finished.find(row=>row.id==='ref').eligible,false);
  detail.messages=messages.slice(1);
  const plain=cloudShareRows(detail.timeline(),new Map(),{id:'live',status:'running'},new Map([['old',{status:'succeeded'}]]));
  assert.deepEqual(plain.filter(row=>row.eligible).map(row=>row.id),['a','b']);
});

test('cloud share keeps the question and final answer across multiple tool calls',()=>{
  const detail=new CloudTaskDetail();
  const message=(messageId,firstSeq,text,role='assistant')=>({messageId,firstSeq,text,role,runId:'r'});
  detail.messages=[
    message('q','1','整理三条 AI 新闻','user'),
    message('plan','2','先检索新闻。'),
    message('check','4','正在核对原文。'),
    message('progress','6','准备整理。'),
    message('answer','7','以下是三条新闻。')
  ];
  detail.tools=[
    {toolCallId:'search',runId:'r',firstSeq:'3',status:'succeeded'},
    {toolCallId:'read',runId:'r',firstSeq:'5',status:'succeeded'}
  ];
  const choices=status=>cloudShareRows(detail.timeline(),new Map(),{id:'r',status},new Map());
  assert.deepEqual(choices('running').map(row=>row.id),['q']);
  const rows=choices('succeeded');
  assert.deepEqual(rows.map(row=>row.id),['q','answer']);
  assert.deepEqual(selectedFor(rows,'answer'),['q','answer']);
  assert.deepEqual(rows.filter(row=>row.eligible).flatMap(row=>row.blocks.map(block=>block.text)),
    ['整理三条 AI 新闻','以下是三条新闻。']);
  detail.messages=detail.messages.slice(0,3);
  assert.deepEqual(choices('succeeded').map(row=>row.id),['q']);
});

test('file-only result stays shareable after progress and a tool call',()=>{
  const detail=new CloudTaskDetail();
  detail.messages=[
    {messageId:'q',runId:'r',role:'user',firstSeq:'1',text:'Export'},
    {messageId:'plan',runId:'r',role:'assistant',firstSeq:'2',text:'Preparing'},
    {messageId:'progress',runId:'r',role:'assistant',firstSeq:'4',text:'Checking'},
    {messageId:'result',runId:'r',role:'assistant',firstSeq:'5'}
  ];
  detail.tools=[{toolCallId:'write',runId:'r',firstSeq:'3',status:'succeeded'}];
  detail.artifacts=[{artifactId:'report',version:'1',messageId:'result',fileName:'report.pdf'}];
  const rows=cloudShareRows(detail.timeline(),new Map(),{id:'r',status:'succeeded'},new Map());
  assert.deepEqual(rows.map(row=>row.id),['q','result']);
  assert.deepEqual(rows[1].blocks.map(block=>block.file),['report.pdf']);
  assert.deepEqual(selectedFor(rows,'result'),['q','result']);
});

test('original attachment cards follow message order and require every referenced version and hash',()=>{
  const first={assetId:'one',version:'1',sha256:'abc'}, second={assetId:'two',version:'3',sha256:'def'};
  const message={messageId:'input',role:'user',assets:[first,second]};
  const files=[{...second,fileName:'notes.md'},{...first,fileName:'image.png'}];
  assert.deepEqual(matchingOriginals(message,files),[files[1],files[0]]);
  assert.equal(matchingOriginals(message,[files[0]]),undefined);
  for(const change of [{assetId:'other'},{version:'2'},{sha256:'changed'}]) {
    assert.equal(matchingOriginals(message,[files[0],{...files[1],...change}]),undefined);
  }
});

test('timeline moves files to the last answer in sequence and keeps pending run files independent',()=>{
  const detail=new CloudTaskDetail();
  detail.messages=['9','2','4'].map(seq=>({role:'assistant',messageId:'m'+seq,runId:'r',firstSeq:seq,text:'正文'}));
  detail.artifacts=[
    {artifactId:'later',version:'2',runId:'r',firstSeq:'8'},
    {artifactId:'early',version:'1',messageId:'m2',firstSeq:'7'},
    {artifactId:'pending',version:'1',runId:'r2',firstSeq:'12'},
    {artifactId:'unassigned',version:'1'}
  ];
  const rows=detail.timeline();
  assert.deepEqual(rows.map(row=>row.key),['message/m2','message/m4','message/m9','artifact/pending/1']);
  assert.deepEqual(rows[2].files.map(f=>f.artifactId),['early','later']);
  assert.equal(rows[0].files,undefined);
  assert.equal(rows[3].files[0].artifactId,'pending');
});

test('cloud ZIP cards, links and exports use the original archive name and type',()=>{
  const file={artifactId:'site',version:'1',sha256:'a'.repeat(64),sizeBytes:'43000',mimeType:'text/plain',
    fileName:'static-website.zip.download.txt',originalFileName:'static-website.zip',previewMode:'downloadOnly'};
  const card=cloudArtifact(file);
  assert.deepEqual(cloudArtifact(file,true),card);
  assert.equal(card.name,'static-website.zip');
  assert.equal(artifactKind(card),'压缩包');
  assert.equal(previewKind(card),'external');
  assert.equal(cloudLinkedFile('downloads/static-website.zip',[],[file]),file);
  assert.equal(cloudLinkedFile('downloads/static-website.zip.download.txt',[],[file]),file);
  assert.equal(cloudLinkedFile(file.fileName,[],[file,{...file,version:'2'}]),undefined);
  assert.equal(exportFile(card).name,'static-website.zip');
  assert.equal(exportFile(card).mimeType,'application/zip');
  const legacy=cloudArtifact({...file,originalFileName:undefined,previewMode:undefined});
  assert.equal(legacy.name,'static-website.zip');
  assert.equal(previewKind(legacy),'external');
  const explicitText=cloudArtifact({...file,originalFileName:undefined,previewMode:'text'});
  assert.equal(explicitText.name,file.fileName);
  assert.equal(previewKind(explicitText),'text');
});

test('cloud downloadOnly overrides readers while ordinary text stays readable',()=>{
  for(const name of ['payload.txt','report.html','report.docx','photo.png','clip.mov.download.txt']){
    const file=cloudArtifact({fileName:'payload.txt',originalFileName:name,previewMode:'downloadOnly'});
    assert.equal(file.name,name);
    assert.equal(previewKind(file),'external');
    assert.equal(officePreviewName(file),'');
    assert.equal(inlineImage(file),false);
  }
  const text=cloudArtifact({fileName:'notes.txt',originalFileName:'../unsafe.zip'});
  assert.equal(text.name,'notes.txt');
  assert.equal(previewKind(text),'text');
});

test('cloud Markdown links accept one case-insensitive basename across message and task versions',()=>{
  const file={artifactId:'report',version:'1',fileName:'out/报价+A.PDF',sha256:'abc'};
  const raw='sandbox:/mnt/data/'+encodeURIComponent('报价+a.pdf')+'?download=1#page=2';
  assert.equal(cloudLinkedFile(raw,[file],[{...file}]),file);
  assert.equal(cloudLinkedFile(raw,[],[file]),file);
  assert.equal(cloudLinkedFile(raw,[file],[{...file,version:'2'}]),undefined);
  assert.equal(cloudLinkedFile(raw,[file],[{...file,artifactId:'other'}]),undefined);
  assert.equal(cloudLinkedFile('missing.pdf',[file],[]),undefined);
  assert.equal(cloudLinkedFile('sandbox:/folder/',[file],[]),undefined);
});

test('cloud file sizes accept an explicitly empty pinned file and reject absent or malformed sizes',async()=>{
  const {cloudFileSize}=await import('../entry/src/main/ets/model/CloudShare.ts');
  for (const value of [0,'0',32,'32',268435456]) assert.equal(cloudFileSize(value),Number(value));
  for (const value of [undefined,null,'',' ',false,-1,'1.5',268435457]) assert.throws(()=>cloudFileSize(value));
});
