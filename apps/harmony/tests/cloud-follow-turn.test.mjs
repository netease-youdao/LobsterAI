import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fixture} from './fixtures/business-forms.mjs';
import {textTurn,resolveFollowTurn} from '../entry/src/main/ets/model/CloudFollowTurn.ts';

test('a lost response replays one exact follow-up and preserves a newer draft',async t=>{
  const server=fixture().listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/api/cloud/v1/';
  const headers={'X-Cloud-Environment-Id':'sample-cloud'};
  let value='', drop=true;
  const journal={get:()=>value,set:async raw=>{value=raw}};
  const seen=[];
  const post=async(route,body)=>{
    assert.ok(value);
    seen.push(body);
    const response=await fetch(url+route,{method:'POST',headers,body});
    assert.ok(response.ok);
    if(drop){ drop=false; throw Error('connection lost'); }
    return JSON.stringify((await response.json()).data);
  };
  const turn=textTurn('cloud-example','1','请继续整理','id-1',{modelRef:'yd-long',version:'3'});
  await assert.rejects(resolveFollowTurn(turn,journal,post,()=>false));
  assert.ok(value);
  const next=textTurn('cloud-example','1','另一条消息','id-2');
  assert.equal(await resolveFollowTurn(next,journal,post,()=>false),false);
  assert.equal(value,''); assert.equal(seen[0],seen[1]);
  assert.deepEqual(JSON.parse(seen[1]),{requestId:'id-1',input:{text:'请继续整理',assets:[]},expectedVersion:'1',model:{modelRef:'yd-long',version:'3'}});
  const snapshot=(await (await fetch(url+'tasks/cloud-example/snapshot',{headers})).json()).data;
  assert.equal(snapshot.run.status,'running');
  assert.deepEqual(snapshot.messages.items.filter(m=>m.role==='user').map(m=>m.text),['请继续整理']);
});

test('receipt scope and persistence control retry; implicit selection omits model',async()=>{
  let value=''; const journal={get:()=>value,set:async raw=>{value=raw}};
  const intent=textTurn('task','1','你好','req');
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(intent.body)),'model'),false);
  await assert.rejects(resolveFollowTurn(intent,journal,async()=>JSON.stringify({requestId:'req',task:{id:'wrong'},run:{id:'r'},inputMessageId:'m'}),()=>false));
  assert.ok(value);
  await assert.rejects(resolveFollowTurn(undefined,journal,async()=>{throw Error('conflict')},()=>true));
  assert.equal(value,'');
  let posted=false;
  await assert.rejects(resolveFollowTurn(intent,{...journal,set:async()=>{throw Error('full')}},async()=>{posted=true},()=>false));
  assert.equal(posted,false);
});

test('cloud rejection clears a confirmed rejection and retains the exact request for ambiguous failures',async()=>{
  const {cloudResponseFailure,turnRejected}=await import('../entry/src/main/ets/model/CloudFailure.ts');
  const {cloudFailureNotice,cloudAccess}=await import('../entry/src/main/ets/model/CloudTasks.ts');
  const failure=(data,v2=true,status=503)=>cloudResponseFailure(status,JSON.stringify({code:48010,data}),v2);
  const credit=failure({error:{code:'MONTHLY_QUOTA_EXCEEDED',businessCode:'40202',message:'本月额度已用完'},diagnosticId:'diag',requestId:'trace'});
  assert.equal(cloudAccess(JSON.stringify({protocolVersions:[1],environmentId:'dev',errorContractVersions:[1,2]})).errorContractV2,true);
  assert.deepEqual(cloudFailureNotice(credit.failure,['task',credit.diagnosticId,credit.requestId]),{
    label:'本月额度已用完',credit:true,budget:false,diagnostics:'MONTHLY_QUOTA_EXCEEDED\n40202\ntask\ndiag\ntrace'});
  const oldContract=failure({retryable:false},false), transient=failure({retryable:true});
  const terminal=failure({retryable:false}), storage=failure({reason:'STORAGE_NOT_READY'},false);
  for(const [error,cleared] of [[oldContract,false],[transient,false],[terminal,true],[storage,true],[credit,true],[cloudResponseFailure(503,'unavailable',true),false]]){
    let raw='';
    const journal={get:()=>raw,set:async v=>{raw=v}};
    await assert.rejects(resolveFollowTurn(textTurn('task','1','追问','abc'),journal,async()=>{throw error},turnRejected));
    assert.equal(raw==='',cleared);
    if(raw) assert.equal(JSON.parse(raw).body.requestId,'abc');
  }
});

test('home discovers the default model and opens the exact created task after receipt replay',async t=>{
  const {creationOptions,cloudPermitted}=await import('../entry/src/main/ets/model/CloudCreation.ts');
  const {createTurn}=await import('../entry/src/main/ets/model/CloudFollowTurn.ts');
  const server=fixture().listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/cloud/v1/';
  const request=async(path,body)=>{
    const r=await fetch(base+path,{method:body?'POST':'GET',headers:{'X-Cloud-Environment-Id':'sample-cloud'},body});
    assert.ok(r.ok);return JSON.stringify((await r.json()).data);
  };
  assert.equal(cloudPermitted(JSON.parse(await request('capabilities')).admission),true);
  const catalog=JSON.parse(await request('main-agent'));
  const opts=creationOptions(JSON.stringify(catalog));
  assert.equal(opts.model.modelRef,'yd-fast');
  catalog.executionModes[0].models[0].version='changed';
  assert.equal(creationOptions(JSON.stringify(catalog),opts).model,undefined);
  const intent=createTurn(opts.version,'standard','整理报告','req-new',{modelRef:'yd-fast',version:'1'});
  assert.equal(JSON.stringify(intent.body).includes('executionMode'),false);
  let value='',id='';
  const journal={get:()=>value,set:async v=>{value=v}};
  await assert.rejects(resolveFollowTurn(intent,journal,async(path,body)=>{await request(path,body);throw Error('lost receipt')},()=>false));
  assert.equal(await resolveFollowTurn(intent,journal,request,()=>false,task=>{id=task}),true);
  const snapshot=JSON.parse(await request('tasks/'+id+'/snapshot'));
  assert.equal(snapshot.task.title,'整理报告');
  assert.equal(snapshot.messages.items[0].text,'整理报告');
  assert.equal(JSON.parse(await request('task-activity')).items.filter(item=>item.id===id).length,1);
});

test('home recovery confirms a lost creation receipt with the persisted input and no active intent',async t=>{
  const {createTurn}=await import('../entry/src/main/ets/model/CloudFollowTurn.ts');
  const server=fixture().listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port+'/api/cloud/v1/';
  const intent=createTurn('catalog-1','standard','原始输入','recover-home',{modelRef:'yd-fast',version:'1'});
  let stored='',posts=0;
  const journal={get:()=>stored,set:async value=>{stored=value}};
  const post=async(route,body)=>{
    assert.equal(route,'tasks');
    assert.deepEqual(JSON.parse(body),JSON.parse(JSON.stringify(intent.body)));
    const res=await fetch(base+route,{method:'POST',headers:{'X-Cloud-Environment-Id':'sample-cloud'},body});
    assert.ok(res.ok);
    const data=(await res.json()).data;
    if (++posts===1) throw Error('lost receipt');
    return JSON.stringify(data);
  };
  await assert.rejects(resolveFollowTurn(intent,journal,post,()=>false),/lost receipt/);
  assert.equal(await resolveFollowTurn(undefined,journal,post,()=>false),false);
  assert.equal(stored,'');
  await resolveFollowTurn(undefined,journal,post,()=>false);
  assert.equal(posts,2);
});

test('receipt replay uses the recorded image capability, including journals from older installs',async()=>{
  for (const recorded of [true,false,undefined]) {
    const original=textTurn('task','1','图片','id');
    if (recorded===undefined) delete original.imageGeneration;
    else original.imageGeneration=recorded;
    let raw=JSON.stringify(original);
    const journal={get:()=>raw,set:async v=>{raw=v}};
    await resolveFollowTurn(undefined,journal,async(route,body,images)=>{
      assert.equal(images,recorded===true);
      assert.equal(route,'tasks/task/runs');
      assert.equal(Object.hasOwn(JSON.parse(body),'imageGeneration'),false);
      return JSON.stringify({requestId:'id',task:{id:'task'},run:{id:'run'},inputMessageId:'msg'});
    },()=>false);
    assert.equal(raw,'');
  }
});

test('submission distinguishes local persistence, rejection, uncertain receipt and cold recovery without sending draft fields',async()=>{
  const command='091d17aa-3f0c-4289-ab47-8fef63ca75a8';
  const intent=textTurn('task','1','private draft',command);
  let pending='';
  const journal={get:()=>pending,set:async value=>{pending=value}};
  const events=[];
  const stage=(...event)=>events.push(event);
  const fail=async()=>{throw Error('request interrupted')};
  const post=async(_route,_body,_images,id)=>JSON.stringify({requestId:id,task:{id:'task'},run:{id:'run'},inputMessageId:'msg'});
  await assert.rejects(resolveFollowTurn(intent,{...journal,set:fail},post,()=>false,undefined,stage));
  await assert.rejects(resolveFollowTurn(intent,journal,fail,()=>true,undefined,stage));
  assert.equal(pending,'');
  await assert.rejects(resolveFollowTurn(intent,journal,fail,()=>false,undefined,stage));
  assert.ok(pending);
  await resolveFollowTurn(undefined,journal,post,()=>false,undefined,stage);
  assert.deepEqual(events,[
    ['local_result','failed',command],['local_result','accepted',command],['receipt','rejected',command],
    ['local_result','accepted',command],['receipt','unconfirmed',command],['receipt','accepted',command]]);
  assert.equal(await resolveFollowTurn(intent,journal,post,()=>false,undefined,()=>{throw Error('observer');}),true);
  assert.equal(pending,'');
});
