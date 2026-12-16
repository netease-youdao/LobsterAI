import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {fixture} from './fixtures/business-forms.mjs';
import {uploadCloudAsset,validateCloudFiles} from '../entry/src/main/ets/model/CloudUploads.ts';
import {resolveFollowTurn,textTurn} from '../entry/src/main/ets/model/CloudFollowTurn.ts';
test('cloud file limits enforce both type-specific and total caps',()=>{
  const p={maxInputFiles:2,maxFileBytes:'8',maxInputBytes:'9',fileTypes:[{inputAllowed:true,extensions:['TXT'],maxFileBytes:5}]};
  validateCloudFiles([{name:'A.txt',size:5},{name:'B.Txt',size:4}],p);
  for(const list of [[['a.zip',1]],[['a.txt',6]],[['a.txt',0]],[['a.txt',5],['b.txt',5]],[['a.txt',1],['b.txt',1],['c.txt',1]]])
    assert.throws(()=>validateCloudFiles(list.map(([name,size])=>({name,size})),p));
});
test('cloud upload resumes missing parts after a lost receipt and sends a file-only follow-up',async t=>{
  const server=fixture().listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/cloud/v1/', headers={'X-Cloud-Environment-Id':'sample-cloud'};
  const json=async(path,body)=>{
    const r=await fetch(base+path,{method:body?'POST':'GET',headers,body});
    assert.ok(r.ok,await r.clone().text()); return JSON.stringify((await r.json()).data);
  };
  const bytes=Buffer.alloc(70000,32), sha=b=>createHash('sha256').update(b).digest('hex');
  const parts=[], io={json,wait:async()=>{},part:async(path,offset,length)=>{
    const chunk=bytes.subarray(offset,offset+length), hash=sha(chunk);
    const r=await fetch(base+path,{method:'PUT',headers:{...headers,'X-Content-SHA256':hash},body:chunk});
    assert.ok(r.ok); parts.push(offset);
    if(parts.length===1) throw Error('lost receipt');
    return {hash,receipt:JSON.stringify((await r.json()).data)};
  }};
  const spec={name:'report.txt',size:bytes.length,hash:sha(bytes),mime:'text/plain',draft:'d',createId:'a',completeId:'b',target:{taskId:'cloud-example'}};
  await assert.rejects(uploadCloudAsset(spec,io),/lost receipt/);
  const asset=await uploadCloudAsset(spec,io);
  assert.deepEqual(parts,[0,65536]);
  let journal='';
  assert.equal(await resolveFollowTurn(textTurn('cloud-example','1','','req',undefined,[asset]),{get:()=>journal,set:async v=>{journal=v}},json,()=>false),true);
});

test('discarding a draft releases known and late allocations exactly once, without touching another draft',async()=>{
  const {CloudDraftUploads}=await import('../entry/src/main/ets/model/CloudUploads.ts');
  const first=new CloudDraftUploads(), next=new CloudDraftUploads(), calls=[];
  first.track('allocated'); first.track('allocated');
  first.attempts.set('file',{createId:'c',completeId:'d'});
  first.discard(id=>calls.push(id));
  first.track('returned-after-removal'); first.track('returned-after-removal');
  next.track('other');
  first.discard(id=>calls.push(id));
  assert.deepEqual(calls,['allocated','returned-after-removal']);
  assert.equal(first.attempts.size,0);
  next.discard(id=>calls.push(id));
  assert.equal(calls.at(-1),'other');
});

test('confirmed or unconfirmed turns keep ownership of their referenced uploads',async()=>{
  const {CloudDraftUploads}=await import('../entry/src/main/ets/model/CloudUploads.ts');
  const draft=new CloudDraftUploads(), calls=[];
  draft.track('referenced');
  draft.discard();
  draft.track('late');
  draft.discard(id=>calls.push(id));
  assert.deepEqual(calls,[]);
});

test('an allocated upload can be discarded before its first part is sent',async t=>{
  const {CloudDraftUploads}=await import('../entry/src/main/ets/model/CloudUploads.ts');
  const server=fixture().listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/cloud/v1/';
  const request=async(path,body)=>{
    const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'X-Cloud-Environment-Id':'sample-cloud'},body});
    assert.ok(r.ok);
    return JSON.stringify((await r.json()).data);
  };
  const staged=new CloudDraftUploads();
  const cleanup=[];
  const io={json:request,allocated:id=>{
    staged.track(id);
    staged.discard(id=>cleanup.push(request('assets/uploads/'+id+'/abort',JSON.stringify({requestId:'cancel'}))));
  },part:async()=>{throw Error('draft changed')},wait:async()=>{}};
  await assert.rejects(uploadCloudAsset({name:'a.txt',size:1,mime:'text/plain',hash:'hash',draft:'d',target:{taskId:'cloud-example'},createId:'alloc',completeId:'finish'},io),/draft changed/);
  await Promise.all(cleanup);
  assert.equal(JSON.parse(await request('assets/uploads/alloc')).uploadStatus,'aborted');
});

test('home submits a file-only turn under the selected catalog and keeps its attachment on receipt replay',async t=>{
  const {createTurn}=await import('../entry/src/main/ets/model/CloudFollowTurn.ts');
  const server=fixture().listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/cloud/v1/', headers={'X-Cloud-Environment-Id':'sample-cloud'};
  const request=async(path,body)=>{
    const r=await fetch(base+path,{headers,method:body?'POST':'GET',body});
    if(!r.ok) throw new Error(String(r.status));
    return JSON.stringify((await r.json()).data);
  };
  const catalog=JSON.parse(await request('main-agent')), mode=catalog.executionModes[0];
  const bytes=Buffer.from('清单'), hash=createHash('sha256').update(bytes).digest('hex');
  const spec={name:'清单.txt',mime:'text/plain',size:bytes.length,hash,draft:'draft',createId:'home-file',completeId:'done',
    target:{catalogVersion:catalog.catalogVersion,executionMode:mode.executionMode}};
  validateCloudFiles([spec],mode.inputPolicy);
  const io={json:request,wait:async()=>{},part:async(path)=>{
    const r=await fetch(base+path,{method:'PUT',headers:{...headers,'X-Content-SHA256':hash},body:bytes});
    assert.ok(r.ok);return {hash,receipt:JSON.stringify((await r.json()).data)};
  }};
  await assert.rejects(uploadCloudAsset({...spec,target:{...spec.target,catalogVersion:'stale'}},io),/422/);
  const asset=await uploadCloudAsset(spec,io);
  const intent=createTurn(catalog.catalogVersion,mode.executionMode,'','create',{modelRef:'yd-fast',version:'1'},[asset]);
  let raw='',id='';
  const journal={get:()=>raw,set:async value=>{raw=value}};
  await assert.rejects(resolveFollowTurn(intent,journal,async(path,body)=>{await request(path,body);throw Error('lost')},()=>false));
  assert.equal(await resolveFollowTurn(intent,journal,request,()=>false,task=>{id=task}),true);
  const snapshot=JSON.parse(await request('tasks/'+id+'/snapshot'));
  assert.equal(snapshot.messages.items[0].text,'');
  assert.equal(snapshot.messages.items[0].assets[0].fileName,'清单.txt');
  assert.equal(snapshot.messages.items[0].assets[0].sha256,hash);
  await assert.rejects(request('assets/uploads/home-file/abort',JSON.stringify({requestId:'late'})),/409/);
});
