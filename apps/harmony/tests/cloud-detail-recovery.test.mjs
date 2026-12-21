import {analytics} from './fixtures/analytics.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {CloudTaskDetail,cloudAccess,cloudFailureNotice,cloudId} from '../entry/src/main/ets/model/CloudTasks.ts';
import {cloudPermitted,creationOptions} from '../entry/src/main/ets/model/CloudCreation.ts';
import {CloudReadFailure,cloudModelChanged,cloudAdmissionChanged,cloudOperationMessage,cloudSubmitMessage,turnRejected} from '../entry/src/main/ets/model/CloudFailure.ts';
import {pendingQuestion,cloudAnswer,sendCloudCommand} from '../entry/src/main/ets/model/CloudQuestions.ts';
import {createTurn,textTurn,resolveFollowTurn} from '../entry/src/main/ets/model/CloudFollowTurn.ts';
import {followModelRows,selectedFollowModel} from '../entry/src/main/ets/model/CloudModels.ts';

const source=path=>readFileSync(new URL('../entry/src/main/ets/'+path+'.ets',import.meta.url),'utf8');
function methods(file,names){
  const body=source(file);
  return names.map(name=>{
    const start=body.indexOf('  private '+name+'('),end=body.indexOf('\n  }',start);
    assert.ok(start>=0 && end>start,name);
    return body.slice(start,end+4);
  }).join('\n');
}
const script=stripTypeScriptTypes('new class {\n'+methods('components/CloudDetailContent',[
  'fileScope','stopStream','watch','async load','async loadModels','selectedModel','async sendFollowup',
  'async stopCurrentRun','async submitAnswer','async deleteTask','deferQuestion'
])+'\n'+methods('pages/Index',['async discoverLocation','async sendCloudHome'])+'\n'+methods('components/SessionDrawer',['async remove'])+'\n}');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const old={modelRef:'m',displayName:'Model',version:'v1'},updated={...old,version:'v2'};
const catalog=model=>JSON.stringify({catalogVersion:model.version,executionModes:[{executionMode:'standard',models:[model],inputPolicy:{}}]});
const capabilities=JSON.stringify({environmentId:'e',protocolVersions:[1],admission:{available:true},limits:{},
  features:{fileUpload:true,mainAgent:true,turnSelection:true}});
const snapshot=seq=>JSON.stringify({snapshotId:'s'+seq,snapshotSeq:String(seq),task:{id:'a',version:'7',canContinue:true},
  run:{id:'r',status:'succeeded',version:'2'},messages:{items:[{role:'user',messageId:'u',text:'saved',revision:'1'}]}});
function setup(){
  const conn={owner:'me',origin:'https://fixture.invalid',headers:{Authorization:'Bearer 1'}};
  const key=JSON.stringify([conn.origin,conn.owner,'e']);
  const streams=[],requests=[],toasts=[],timers=new Map(),activeCloudWrites=new Set();
  const state={conn,seq:1,reads:[],reason:'CATALOG_CHANGED',status:409,record:'',removed:0,exits:0,recoveries:0};
  let serial=0;
  const request=async(path,env,body)=>{
    requests.push({path,body});
    if(body && state.post)return state.post(path,body);
    if(body)throw new CloudReadFailure(state.status,48021,{reason:state.reason,error:state.failure});
    if(path==='capabilities')return capabilities;
    if(path==='main-agent')return catalog(updated);
    if(path==='tasks/a')return state.options ? state.options() : JSON.stringify({id:'a',version:'7',nextRunOptions:{models:[updated]}});
    if(path==='tasks/a/snapshot'){
      if(state.reads.length)throw state.reads.shift();
      return snapshot(++state.seq);
    }
    throw new Error('Unexpected request '+path);
  };
  const view=runInNewContext(script,{playTapFeedback(){},analytics,
    CloudReadFailure,cloudAccess,cloudFailureNotice,cloudId,cloudPermitted,creationOptions,
    cloudModelChanged,cloudAdmissionChanged,cloudOperationMessage,cloudSubmitMessage,turnRejected,createTurn,textTurn,
    resolveFollowTurn,followModelRows,selectedFollowModel,pendingQuestion,cloudAnswer,sendCloudCommand,
    activeCloudWrites,Error,MissingTaskSnapshot:class extends Error{},localPreview:true,
    businessFormsConnection:()=>state.conn,sameBusinessLogin:(a,b)=>a.owner===b.owner && a.origin===b.origin,
    cloudRead:()=>request,cloudCommandJournal:()=>({get:()=>state.command||'',set:async value=>{state.command=value}}),
    cloudTurnJournal:()=>({get:()=>state.record,set:async value=>{state.record=value}}),
    uploadCloudInputs:async()=>[{assetId:'file',sha256:'digest'}],
    CloudTaskStream:class {
      start(read,access,origin,id,after,current,event,ready,end){Object.assign(this,{after,event,end});streams.push(this);ready()}
      close(){this.closed=true}
    },
    setTimeout:(fn,ms)=>{timers.set(++serial,{fn,ms});return serial},clearTimeout:id=>timers.delete(id),
    util:{generateRandomUUID:()=>String(++serial),TextEncoder:class {encodeInto(s){return Buffer.from(s)}}}
  });
  const access=cloudAccess(capabilities),attachments=[{id:'file',uri:'fixture://file'}];
  Object.assign(view,{task:{id:'a',origin:conn.origin,owner:conn.owner,environment:'e'},taskId:'a',epoch:0,
    detail:new CloudTaskDetail(),access,activeWindow:true,visible:true,backoff:2000,offline:false,modelRequest:0,language:'zh-Hans',
    modelRows:[old],modelExplicit:old,modelVersion:'7',followDraft:'preserve me',followAttachments:attachments,filePolicy:{},
    stagedUploads:{},syncCameraDrafts(){},display(){},fetchPastRuns(){},updateRows(){},tr:s=>s,host:()=>({getApplicationContext:()=>({eventHub:{}})}),
    onExit(){state.exits++},retired(){state.removed++},getUIContext:()=>({getFocusController:()=>({clearFocus(){}}),
      getPromptAction:()=>({showToast:({message})=>toasts.push(message)})}),
    locationAccess:access,locationOwner:JSON.stringify([conn.origin,conn.owner]),locationKey:key,locationEpoch:0,
    locationCurrent:()=>state.conn===conn,cloudLocation:true,cloudOptions:creationOptions(catalog(old)),homeCloud:[],
    closeHomeCloud(){this.homeCloud=[]},pageVisible:true,currentId:'',cloudDraft:'my draft',cloudAttachments:attachments,
    homeUploads:{},recoverCloudHome(){state.recoveries++}});
  async function fire(ms){
    assert.equal(timers.size,1);
    const [id,timer]=timers.entries().next().value;
    assert.equal(timer.ms,ms);
    timers.delete(id);timer.fn();await tick();
  }
  return {view,state,requests,toasts,streams,fire,timers,attachments};
}

test('home catalog conflict reads only the directory, preserves the draft and opens selection on the next submit',async()=>{
  const {view,state,requests,toasts,attachments}=setup();
  await view.sendCloudHome();await tick();
  assert.deepEqual(requests.map(r=>r.path),['tasks','capabilities','main-agent']);
  assert.equal(state.record,'');assert.equal(state.recoveries,0);assert.equal(view.homeCloud.length,0);
  assert.equal(view.cloudOptions.model,undefined);assert.equal(view.cloudOptions.mode.models[0].version,'v2');
  assert.equal(view.cloudAttachments,attachments);assert.equal(view.cloudDraft,'my draft');
  assert.match(toasts[0],/草稿已保留/);
  await view.sendCloudHome();
  assert.equal(view.createModelOpen,true);assert.equal(requests.length,3);
});

test('follow-up reloads models at unchanged task version, keeps text and files, and blocks stale model reuse',async()=>{
  for(const [status,reason] of [[409,'CATALOG_CHANGED'],[403,'MODEL_NOT_ALLOWED'],[503,'MODEL_NOT_READY']]){
    const {view,state,requests,toasts,attachments}=setup();
    Object.assign(state,{status,reason});
    if(status===403)state.failure={message:'Model not permitted'};
    await view.load(false);requests.length=0;
    await view.sendFollowup();await tick();
    assert.deepEqual(requests.map(r=>r.path),['tasks/a/runs','tasks/a/snapshot','tasks/a']);
    assert.equal(view.modelVersion,'7');assert.equal(view.modelRows[0].version,'v2');
    assert.equal(view.modelExplicit,old);assert.equal(view.selectedModel(),undefined);
    assert.equal(view.followDraft,'preserve me');assert.equal(view.followAttachments,attachments);
    if(state.failure){assert.equal(toasts.length,0);assert.equal(view.rejection.label,state.failure.message)}
    else assert.match(toasts[0],/重新选择模型/);
    await view.sendFollowup();
    assert.equal(requests.filter(r=>r.body).length,1);
    if(status===503)assert.ok(state.record,'uncertain write must not be cleared or replayed');
  }
});

test('late options from the same version cannot replace refreshed choices',async()=>{
  const {view,state}=setup();
  await view.load(false);
  const delayed=Promise.withResolvers();
  state.options=()=>delayed.promise;
  const first=view.loadModels(true);
  view.modelExplicit=undefined;
  state.options=undefined;
  await view.sendFollowup();await tick();
  delayed.resolve(JSON.stringify({id:'a',version:'7',nextRunOptions:{models:[old]}}));
  await first;
  assert.equal(view.modelRows[0].version,'v2');
});

test('a failed resync keeps the prior snapshot, backs off, and subscribes from the next snapshot without writing',async()=>{
  for(const trigger of ['event','subscription']){
    const {view,state,requests,streams,timers,fire}=setup();
    await view.load(false);
    state.reads.push(new CloudReadFailure(503),new CloudReadFailure(429),new Error('offline'));
    const before=view.detail.messages;
    if(trigger==='event')streams[0].event({taskId:'a',eventType:'run.updated',seq:'3'});
    else streams[0].end(true);
    await tick();
    assert.ok(streams[0].closed);assert.ok(view.failed);assert.equal(view.detail.messages,before);
    await fire(2000);await fire(4000);await fire(8000);
    assert.equal(timers.size,0);assert.equal(streams.length,2);assert.equal(streams[1].after,'3');
    assert.equal(view.failed,false);assert.equal(view.backoff,2000);
    assert.ok(requests.every(r=>!r.body));
  }
});

test('account, visibility, network, manual refresh and environment changes suppress stale resync timers',async()=>{
  for(const mode of ['account','hidden','offline','manual','environment']){
    const {view,state,requests,streams,timers}=setup();
    await view.load(false);
    state.reads.push(new CloudReadFailure(503));
    streams[0].end(true);await tick();
    const stale=timers.values().next().value;
    if(mode==='account')state.conn={...state.conn,owner:'other'};
    if(mode==='hidden')view.activeWindow=false;
    if(mode==='offline')view.offline=true;
    if(mode==='environment')view.access={...view.access,environment:'other'};
    if(mode==='manual'){await view.load(false);assert.equal(timers.size,0)}
    const count=requests.length;
    stale.fn();await tick();
    assert.equal(requests.length,count);
  }
});

test('a missing or forbidden task never enters an automatic retry loop, first load stays manual',async()=>{
  for(const status of [403,404,409,410]){
    const {view,state,streams,timers}=setup();
    await view.load(false);state.reads.push(new CloudReadFailure(status));streams[0].end(true);await tick();
    assert.equal(timers.size,0);assert.equal(state.removed,status===404?1:0);assert.equal(state.exits,state.removed);
  }
  const {view,state,timers}=setup();
  state.reads.push(new CloudReadFailure(503));await view.load(false);
  assert.equal(view.failed,true);assert.equal(timers.size,0);
});

test('stop requests map service responses, DNS and timeout without exposing transport errors or retrying a write',async()=>{
  const transport=code=>Object.assign(new Error('network details must stay private'),{code});
  for(const [error,message] of [
    [new CloudReadFailure(403),'当前账号无法访问这项云端服务'],
    [new CloudReadFailure(409,48014),'任务状态已变化，请刷新后重试'],
    [new CloudReadFailure(429),'操作过于频繁，请稍后重试'],
    [new CloudReadFailure(503,48010,{error:{message:'服务端状态说明'}}),'服务端状态说明'],
    [transport(2300006),'网络连接失败，请检查网络'],
    [transport(2300028),'请求超时，请稍后重试'],
    [transport(0),'暂时无法完成操作，请稍后重试']
  ]){
    const {view,state,requests,toasts}=setup();
    await view.load(false);requests.length=0;
    Object.assign(view.detail.run,{status:'running'});view.stopRunStatus='running';
    state.post=async()=>{throw error};
    await view.stopCurrentRun();
    assert.deepEqual(toasts,[message]);assert.equal(view.stopping,false);
    assert.deepEqual(requests.map(r=>r.path),['runs/r/cancel','tasks/a/snapshot']);
    assert.equal(JSON.parse(requests[0].body).expectedVersion,'2');
    assert.equal(!!state.command,![403,409].includes(error.status));
  }
});

test('no repeated cancel while already stopping; an account switch suppresses an old error and refresh',async()=>{
  const {view,state,requests,toasts}=setup();
  await view.load(false);requests.length=0;
  view.stopRunStatus='cancelling';await view.stopCurrentRun();assert.equal(requests.length,0);
  const wait=Promise.withResolvers();
  state.post=()=>wait.promise;view.stopRunStatus='running';
  const stopping=view.stopCurrentRun();await tick();await view.stopCurrentRun();
  state.conn={...state.conn,owner:'another'};
  wait.reject(new CloudReadFailure(429));await stopping;
  assert.equal(requests.length,1);assert.deepEqual(toasts,[]);assert.equal(view.stopping,false);
});

test('answers retain input and show the mapped error only while the question is current',async()=>{
  for(const stale of [false,true]){
    const {view,state,requests,toasts}=setup();
    await view.load(false);requests.length=0;
    view.detail.run.status='waiting_user';
    view.question={questionId:'q',runId:'r',version:'1',status:'pending',expiresAt:new Date(Date.now()+60000).toISOString()};
    view.questionKey='original';view.answerText='keep answer';view.choices=[];
    state.post=async()=>{if(stale)view.questionKey='replacement';throw new CloudReadFailure(429)};
    await view.submitAnswer();
    assert.deepEqual(toasts,stale?[]:['操作过于频繁，请稍后重试']);
    assert.equal(view.answerText,'keep answer');assert.equal(requests.length,1);
    assert.equal(requests[0].path,'questions/q/answer');assert.equal(view.sending,false);
  }
});

test('answer submission is single-flight and cannot reopen a stream after leaving the foreground',async()=>{
  for(const background of [false,true]){
    const {view,state,requests,toasts}=setup();
    await view.load(false);requests.length=0;
    view.detail.run.status='waiting_user';
    view.question={questionId:'q',runId:'r',version:'1',status:'pending',expiresAt:new Date(Date.now()+60000).toISOString()};
    view.questionKey='key';view.questionOpen=true;view.answerText=' answer ';view.choices=[];view.syncQuestion=()=>{};
    const received=Promise.withResolvers();
    state.post=async(path,body)=>{
      assert.equal(path,'questions/q/answer');
      assert.deepEqual(JSON.parse(body).answer,{text:'answer'});
      await received.promise;
      return JSON.stringify({commandId:JSON.parse(body).commandId,kind:'answer',status:'accepted',taskId:'a'});
    };
    const first=view.submitAnswer();await tick();
    assert.equal(view.sending,true);await view.submitAnswer();
    view.activeWindow=!background;received.resolve();await first;
    assert.equal(requests.filter(r=>r.body).length,1);
    assert.equal(requests.length,background?1:2);
    assert.equal(view.questionOpen,background);
    assert.equal(view.sending,false);assert.deepEqual(toasts,[]);
  }
});

test('list deletion uses the Android active-task override, detail deletion uses the command error',async()=>{
  for(const list of [true,false]){
    const {view,state,toasts}=setup();
    await view.load(false);
    state.post=async()=>{throw new CloudReadFailure(409,48016)};
    view.current=()=>true;view.pages={checkDeletion:async()=>{}};
    if(list)await view.remove({id:'a',version:'7'});
    else await view.deleteTask(view.task,'7',view.fileScope());
    assert.deepEqual(toasts,[list?'任务仍在运行，请稍后再试。':'任务状态已变化，请刷新后重试']);
  }
});

test('submission failures distinguish admission, unavailable history, and temporary service errors',async()=>{
  for(const [creating,status,reason,expected,refresh] of [
    [true,503,'ADMISSION_CLOSED','暂时无法新建云端任务',true],
    [true,503,'STORAGE_NOT_READY','暂时无法新建云端任务',false],
    [true,429,undefined,'操作过于频繁，请稍后重试',false],
    [false,409,'HISTORY_ROUTE_UNVERIFIED','可查看聊天记录，如需继续请新建任务',false],
    [false,503,undefined,'云端服务暂不可用，请稍后重试',false]
  ]){
    const {view,state,requests,toasts}=setup();
    Object.assign(state,{status,reason});
    if(creating)await view.sendCloudHome();
    else{await view.load(false);await view.sendFollowup()}
    await tick();
    assert.deepEqual(toasts,[expected]);assert.equal(requests.some(r=>r.path==='main-agent'),refresh);
    assert.equal(requests.filter(r=>r.body).length,1);
  }
});
