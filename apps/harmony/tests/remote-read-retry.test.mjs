import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {setImmediate} from 'node:timers/promises';
import * as history from '../entry/src/main/ets/model/RemoteHistory.ts';
import {personalProfilePath,teamProfilePath} from '../entry/src/main/ets/model/Workspace.ts';
import {SnapshotRateLimit,SnapshotReadRetry} from '../entry/src/main/ets/model/RemoteReadRetry.ts';
import {CloudTaskDetail} from '../entry/src/main/ets/model/CloudTasks.ts';

const source = name=>readFileSync(new URL('../entry/src/main/ets/'+name+'.ets',import.meta.url),'utf8');
const index = source('pages/Index');
const methods = (from,to,code=index)=>code.slice(code.indexOf('  private '+from),code.indexOf('  private '+to));
const limit = (data={},code=47011)=>new SnapshotRateLimit(JSON.stringify({code,message:'稍后重试',data}));
const answer = {messageId:'answer',role:'assistant',status:'complete',text:'完整回复',revision:'1'};
const target = {device:'d',session:'a',run:'r',status:'succeeded'};
const snapshot = {control:target,sequence:'4',messages:[answer],tools:[],before:''};

test('desktop snapshot and read-view both propagate 429 and respect the later server deadline',async()=>{
  const file=source('model/RemoteHistoryRequest');
  const remote=source('model/RemoteJsonRequest').replace(/^import .*?;$/gm,'');
  const js=stripTypeScriptTypes((remote+file.slice(file.indexOf('interface HistoryError'))).replaceAll('export ','')+'\nreadDesktopHistory');
  const paths=[];let destroyed=0;
  const read=runInNewContext(js,{...history,personalProfilePath,teamProfilePath,SnapshotRateLimit,feedbackDiagnostics:{record(){}},http:{RequestMethod:{GET:'GET'},HttpDataType:{STRING:1},createHttp:()=>({
    request:async path=>{
      paths.push(path);
      return {responseCode:429,result:JSON.stringify({code:47011,data:{retryAfterMs:5500,reasonDetail:'请稍后'}}),
        header:{'rEtRy-AfTeR':paths.length===1?'7':'4'}};
    },destroy:()=>destroyed++
  })}});
  for(const supportsReadView of [false,true]){
    await assert.rejects(read({origin:'',headers:{},supportsReadView},'a','d',''),e=>e instanceof SnapshotRateLimit &&
      e.delay===(supportsReadView?5500:7000) && e.canRetry && e.message==='请稍后');
  }
  assert.equal(destroyed,2);
  assert.match(paths[0],/v1\/sessions\/a\/snapshot/);assert.match(paths[1],/v2\/sessions\/a\/read-view/);
  const proxy=new SnapshotRateLimit('html',{'Retry-After':'Mon, 14 Dec 2026 01:00:10 GMT'},Date.parse('2026-12-14T01:00:00Z'));
  assert.equal(proxy.canRetry,true);assert.equal(proxy.delay,10000);
  assert.equal(proxy.message,'请求过于频繁，请稍后重试。');
  assert.equal(new SnapshotRateLimit('',{'retry-after':'9999999999'}).delay,2147483647);
});

function desktop(...responses){
  const code=methods('scheduleHints()','appForeground =')+methods('showHistory(','historyEpoch:')+
    methods('liveTimer:','selectSession(')+methods('leaveTextSend()','remoteTextEnabled()')+
    methods('async refreshStoppedRun(','async stopRemote(');
  let now=0,next=0;
  const timers=new Map(),reads=[],conn={owner:'me',origin:'local'};
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+code.replaceAll('@State ','')+'}'),{
    ...history,SnapshotReadRetry,SnapshotRateLimit,SessionReadUnavailable:class extends Error{},
    cacheGeneration:()=>1,AppStorage:{get:()=>conn},deviceNetwork:{hasDefaultNetSync:()=>true},
    desktopConnection:()=>conn,systemDateTime:{getUptime:()=>now,TimeType:{STARTUP:1}},
    clearTimeout:id=>timers.delete(id),setTimeout:(run,ms)=>{timers.set(++next,{run,at:now+ms});return next;},
    readDesktopHistory:async(_,id,device,before)=>{
      reads.push({at:now,id,device,before});
      const response=responses.shift();
      if(response instanceof Error) throw response;
      return response;
    }
  });
  const noop=()=>{};
  Object.assign(view,{historyEpoch:1,remoteIds:new Set(['a','b']),hintReads:new Set(),hintTimer:-1,
    currentId:'a',inForeground:true,pageVisible:true,readingMessages:false,messageReadFailed:false,sendingText:false,
    realtime:{watching:()=>true,watchSession:noop},liveControl:target,liveSequence:'4',olderCursors:new Set(),
    sessions:[{id:'a',deviceId:'d',messages:[answer],runStatus:'succeeded'},{id:'b',deviceId:'d',messages:[]}],
    current:()=>view.sessions.find(s=>s.id===view.currentId),beforeMessage:'',stopRecords:new Map(),stopIds:new Map(),
    stopKey:()=>'',recordStop:noop,refreshManifests:noop,loadDetailModels:noop,reconcileModel:noop,recoverText:noop,
    clearManifests:noop});
  const tick=async ms=>{
    const end=now+ms;
    await setImmediate();
    for(;;){
      const event=[...timers].filter(([,e])=>e.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!event) break;
      timers.delete(event[0]);now=event[1].at;
      event[1].run();await setImmediate();
    }
    now=end;
  };
  return {view,reads,tick,hint:()=>{view.hintReads.add('detail');view.scheduleHints();}};
}

test('foreground preserves older pages only for the verified completed snapshot',async()=>{
  for (const changed of [{},{sequence:'5'},{route:'legacy'},{viewVersion:'v2'},
    {control:{...target,status:'running'}},{control:{...target,version:'2'}}]) {
    const {view,reads}=desktop({...snapshot,route:'view',viewVersion:'v1',before:'latest',...changed});
    const messages=[{...answer,messageId:'older'},answer];
    view.current().messages=messages;
    Object.assign(view,{historyScope:JSON.stringify(['local','me']),historyRoute:'view',liveViewVersion:'v1',
      olderCursors:new Set(['latest','earlier']),beforeMessage:'earlier',liveControl:undefined});
    await view.restoreHistory('a','',0,target);
    assert.equal(reads.length,1);
    assert.equal(view.messageReadFailed,false);
    assert.equal(view.liveControl,changed.control ?? target);
    const stable=Object.keys(changed).length===0;
    assert.equal(view.current().messages===messages,stable);
    assert.equal(view.beforeMessage,stable?'earlier':'latest');
    assert.equal(view.olderCursors.has('earlier'),stable);
  }
});

test('completed replies survive 2/4/8s backoff, then require one explicit read even under repeated socket hints',async()=>{
  const {view,reads,hint,tick}=desktop(limit(),limit(),limit(),limit(),snapshot);
  await view.readLive(target,1,6000);
  assert.equal(view.snapshotUnverified,true);
  assert.match(index,/baseline:!this.snapshotUnverified && !this.liveStale/);
  for(const [i,delay] of [2000,4000,8000].entries()){
    for(let n=0;n<4;n++) {hint();await tick(250);}
    await view.refreshStoppedRun(target);
    await tick(delay-1001);
    assert.equal(reads.length,i+1);assert.equal(view.snapshotError,'');
    assert.equal(view.messageReadFailed,false);assert.equal(view.liveStale,false);
    assert.deepEqual(view.current().messages,[answer]);
    await tick(1);
  }
  assert.deepEqual(reads.map(r=>r.at),[0,2000,6000,14000]);
  assert.equal(view.snapshotError,'稍后重试');assert.equal(view.messageReadFailed,true);
  for(let i=0;i<10;i++) {hint();await tick(250);}
  view.scheduleLive();await tick(60000);
  assert.equal(reads.length,4);assert.deepEqual(view.current().messages,[answer]);
  view.retrySnapshot('a');view.retrySnapshot('a');await tick(0);
  assert.equal(reads.length,5);assert.equal(view.snapshotError,'');assert.equal(view.snapshotUnverified,false);
  assert.equal(view.messageReadFailed,false);assert.equal(view.liveStale,false);assert.equal(view.liveTimer,-1);
});

test('server delay survives backgrounding, a successful refresh resets attempts and stale reads cannot replace a newer answer',async()=>{
  const newer={...answer,text:'完整回复!',revision:'2'};
  const {view,reads,tick}=desktop(limit({retryAfterMs:9500}),{...snapshot,sequence:'3',messages:[]},
    {...snapshot,sequence:'5',messages:[newer]},limit(),snapshot);
  await view.readLive(target,1,6000);view.inForeground=false;view.cancelLive();await tick(7000);
  view.inForeground=true;view.scheduleLive();await tick(2499);
  assert.equal(reads.length,1);await tick(1);
  assert.deepEqual(view.current().messages,[answer]);assert.equal(view.snapshotUnverified,true);
  await tick(6000);assert.equal(view.current().messages[0].text,newer.text);assert.equal(view.snapshotUnverified,false);
  await view.readLive(target,1,6000);assert.equal(view.snapshotDelay(),2000);
});

test('non-retryable limits pause initial loads and live polling, session switches discard manual state and late failures',async()=>{
  for(const error of [limit({retryable:false}),limit({},47013),...['mobile_connections','device_reconnect_cooldown',
    'device_connection_closing'].map(limitKind=>limit({limitKind}))]){
    const {view,reads,tick,hint}=desktop(error,{...snapshot,control:{...target,session:'b'}});
    view.current().messages=[];view.awaitingCreatedSnapshot='a';
    await view.restoreHistory('a');hint();await tick(60000);
    assert.equal(view.snapshotError,'稍后重试');assert.equal(reads.length,1);
    view.leaveTextSend();view.currentId='b';await view.restoreHistory('b');
    assert.equal(view.snapshotError,'');assert.equal(reads[1].id,'b');assert.equal(view.current().messages[0].text,answer.text);
  }
  let reject;
  const {view}=desktop(new Promise((_,fail)=>{reject=fail;}));
  const pending=view.readLive(target,1,6000);view.leaveTextSend();view.currentId='b';view.historyEpoch++;
  reject(limit());await pending;
  assert.equal(view.snapshotUnverified,false);assert.equal(view.liveTimer,-1);
});

test('reopening a completed run skips its cached streaming prefix and keeps offline fallback static',async()=>{
  const partial = {...snapshot,sequence:'3',control:{...target,status:'running'},
    messages:[{...answer,runId:'r',status:'streaming',text:'完整'}]};
  for (const offline of [false,true]) {
    let resolve;
    const {view}=desktop(new Promise(done=>{resolve=done}));
    Object.assign(view.current(),{runId:'r',messages:[]});
    view.snapshotStore={read:()=>partial,save:()=>{}};
    const pending=view.restoreHistory('a');
    assert.equal(view.current().messages.length,0);
    resolve(offline ? Promise.reject(limit()) : snapshot);
    await pending;
    assert.equal(view.current().runStatus,'succeeded');
    assert.equal(view.current().messages[0].text,offline ? '完整' : answer.text);
    assert.equal(history.detailHasStreaming(view.current()),false);
  }
});

test('a cache-only read shows immediate retry without losing the answer or allowing hints to skip Retry-After',async()=>{
  const {view,reads,hint,tick}=desktop(limit({retryAfterMs:12000}),snapshot);
  view.current().messages=[];view.snapshotStore={read:()=>snapshot,save:()=>{}};
  await view.restoreHistory('a');assert.equal(view.snapshotError,'稍后重试');assert.equal(view.current().messages[0].text,answer.text);
  hint();await tick(11000);assert.equal(reads.length,1);
  view.retrySnapshot('a');await tick(0);assert.equal(reads.length,2);assert.equal(view.snapshotError,'');
});

test('a partial view preserves live content and its pending status until a complete snapshot arrives',async()=>{
  const {view,reads,tick}=desktop({...snapshot,partial:{version:'pending',retryMs:1000}},limit(),snapshot);
  await view.readLive(target,1,6000);await tick(1000);
  assert.equal(view.snapshotError,'');assert.equal(view.current().messages[0].text,answer.text);
  await tick(2000);assert.equal(reads.length,3);assert.equal(view.partialHistory,undefined);
});

test('cloud detail keeps rendered answers on 429 and resumes from the next successful snapshot',async()=>{
  const code=methods('async load(older:','syncQuestion()',source('components/CloudDetailContent'));
  const conn={origin:'local',owner:'me'};
  class CloudReadFailure extends Error {status=429}
  let seq=1;
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+code+'}'),{
    businessFormsConnection:()=>conn,CloudReadFailure,MissingTaskSnapshot:class extends Error{},
    cloudRead:()=>async()=>{
      if(seq===2)throw new CloudReadFailure();
      return JSON.stringify({snapshotId:'snap'+seq,snapshotSeq:String(seq),task:{id:'a'},messages:{items:[answer]}});
    }
  });
  const noop=()=>{};
  Object.assign(view,{epoch:0,task:{...conn,id:'a',environment:'e'},access:{environment:'e',projection:true},
    detail:new CloudTaskDetail(),stopStream:noop,watch:noop,fetchPastRuns:noop,loadModels:noop,
    display:()=>{view.rows=view.detail.timeline();}});
  await view.load(false);assert.equal(view.snapshotReady,true);const rows=view.rows;
  seq++;await view.load(false);
  assert.equal(view.failed,true);assert.equal(view.snapshotReady,true);assert.equal(view.rows,rows);
  assert.equal(view.detail.messages[0].text,answer.text);
  seq++;await view.load(false);assert.equal(view.detail.sequence,'3');assert.equal(view.failed,false);
});

test('expired desktop cursors recover via one fresh snapshot and never cross a route change',async()=>{
  const file=source('model/RemoteHistoryRequest');
  const remote=source('model/RemoteJsonRequest').replace(/^import .*?;$/gm,'');
  const js=stripTypeScriptTypes((remote+file.slice(file.indexOf('interface HistoryError'))).replaceAll('export ','')+'\nreadDesktopHistory');
  for(const code of [47008,47015]){
    const paths=[];
    const read=runInNewContext(js,{...history,personalProfilePath,teamProfilePath,SnapshotRateLimit,feedbackDiagnostics:{record(){}},retireChangedTarget:()=>{},
      http:{RequestMethod:{GET:'GET'},HttpDataType:{STRING:1},createHttp:()=>({destroy(){},request:async path=>{
        paths.push(path);
        return {responseCode:409,result:JSON.stringify({code})};
      }})}});
    for(const supportsReadView of [false,true]) {
      await assert.rejects(read({origin:'',headers:{},supportsReadView},'a','d','old/?',supportsReadView?'view':'legacy'),
        history.HistoryBaselineRequired);
    }
    assert.equal(paths.length,2);
    for(const path of paths)assert.match(path,/beforeCursor=old%2F%3F/);
  }
  for(const rejected of [new history.HistoryBaselineRequired(),{...snapshot,before:'already-seen'}]){
    const {view,reads}=desktop(rejected,{...snapshot,route:'legacy',before:'fresh'});
    Object.assign(view,{pickerOnline:true,beforeMessage:'expired',historyRoute:'view'});
    view.olderCursors.add('already-seen');
    view.pickerOnline=false;await view.loadEarlier('a');
    view.pickerOnline=true;await view.loadEarlier('b');
    view.snapshotUnverified=true;await view.loadEarlier('a');
    assert.equal(reads.length,0);
    view.snapshotUnverified=false;await view.loadEarlier('a');
    assert.deepEqual(reads.map(r=>r.before),['expired','']);
    assert.equal(view.historyRoute,'legacy');assert.equal(view.beforeMessage,'fresh');
    assert.equal(view.current().messages[0].text,answer.text);assert.equal(view.readingMessages,false);
  }
});

test('desktop pull-to-refresh prepends history without jumping to the top or scrolling down to the answer',async()=>{
  const timeline=source('components/ConversationTimeline');
  const code=timeline.slice(timeline.indexOf('  private async pullHistory()'),timeline.indexOf("  @State @Watch('overlayChanged') photoOpen"));
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+code+'}'));
  const offsets=[];
  let offset=12, firstRowTop=12;
  const row={key:'original'};
  Object.assign(view,{earlier:true,historyEnabled:true,contentHeight:900,rows:[row],
    rowTop:i=>i===0?12:firstRowTop,
    scroller:{scrollTo:({yOffset})=>{offsets.push(yOffset);offset=yOffset;},currentOffset:()=>({yOffset:offset}),scrollEdge:()=>assert.fail('followed tail')},
    loadEarlier:async()=>{view.rows=[{key:'earlier'},row];},updateBottom:()=>{}});
  await view.pullHistory();
  // On the phone, both new and existing markdown rows initially occupy a
  // full viewport. Changes after the anchor must not affect its position.
  firstRowTop=4012;view.contentChanged(9000);
  firstRowTop=562;view.contentChanged(1450);view.contentChanged(1460);
  assert.deepEqual(offsets,[4012,562]);assert.equal(view.followTail,false);assert.equal(view.pullingHistory,false);
  view.historyAnchor='';firstRowTop=500;view.contentChanged(1398);
  view.readOffline=true;view.loadEarlier=()=>assert.fail('offline history request');
  await view.pullHistory();assert.deepEqual(offsets,[4012,562]);
});

test('the stop notice offers retry only for an unresolved current run with no outstanding stop command',()=>{
  const code=methods('stopKey(','stoppedFooterRun(');
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+code+'}'));
  Object.assign(view,{currentId:'a',remoteIds:new Set(['a']),stopRecords:new Map(),stopIds:new Map(),
    liveControl:{...target,status:'running'}});
  assert.equal(view.stopPhase(),'');
  const key=view.stopKey(view.liveControl);
  view.recordStop(key,'submitting');assert.equal(view.stopPhase(),'stopping');
  view.liveControl.status='reconciling';assert.equal(view.stopPhase(),'stopping');
  view.recordStop(key,'');assert.equal(view.stopPhase(),'retry');
  view.currentId='b';assert.equal(view.stopPhase(),'');
  view.currentId='a';view.liveControl.status='cancelling';assert.equal(view.stopPhase(),'stopping');
  view.liveControl.status='cancelled';assert.equal(view.stopPhase(),'');
});

test('a failed new run with no messages is authoritative and does not enter the retry loop',async()=>{
  for(const control of [{...target,status:'failed'},{...target,status:'timed_out'},{...target,status:'interrupted'},
    {...target,status:'',run:'',runLabel:'执行失败'}]){
    const {view,reads}=desktop({...snapshot,control,messages:[]});
    view.current().messages=[];view.awaitingCreatedSnapshot='a';
    await view.restoreHistory('a');
    assert.equal(reads.length,1);
    assert.equal(view.messageReadFailed,false);
    assert.equal(view.awaitingCreatedSnapshot,'');
    assert.equal(view.liveControl.status,control.status);
  }
  for(const status of ['running','queued','starting','succeeded','']){
    assert.equal(history.createdSnapshotReady({...snapshot,control:{...target,status},messages:[]}),false);
  }
});

test('new desktop projection waits for the three second detail timer and keeps the local user row',async()=>{
  const {view,reads,tick}=desktop({...snapshot,messages:[],control:{...target,status:'queued'}},snapshot);
  const outgoing={session:'a',commandId:'sent-once'};
  view.current().messages=[];view.awaitingCreatedSnapshot='a';view.outgoingTurn=outgoing;
  await view.restoreHistory('a');
  await tick(2999);
  assert.equal(reads.length,1);
  assert.equal(view.messageReadFailed,false);
  assert.equal(view.outgoingTurn,outgoing);
  await tick(1);
  assert.deepEqual(reads.map(r=>r.at),[0,3000]);
  assert.equal(view.awaitingCreatedSnapshot,'');
  assert.equal(view.current().messages[0].messageId,'answer');
});

test('only confirmed outgoing tasks use bounded background retries for temporary database admission limits',async()=>{
  const busy=limit({limitKind:'database_admission',retryable:true,retryAfterMs:3500});
  const {view,reads,tick}=desktop(busy,busy,busy,busy);
  view.current().messages=[];view.awaitingCreatedSnapshot='a';view.outgoingTurn={session:'a',commandId:'sent-once'};
  await view.restoreHistory('a');
  await tick(15499);
  assert.equal(view.snapshotError,'');assert.equal(view.messageReadFailed,false);
  await tick(60000);
  assert.deepEqual(reads.map(r=>r.at),[0,3500,7500,15500]);
  assert.equal(view.snapshotError,'稍后重试');
  assert.equal(view.snapshotRetry.manual,true);
  for(const [error,session] of [[busy,'b'],[limit({limitKind:'database_admission',retryable:false}),'a'],[limit(),'a']]){
    const other=desktop(error).view;
    other.current().messages=[];other.awaitingCreatedSnapshot='a';other.outgoingTurn={session};
    await other.restoreHistory('a');
    assert.equal(other.snapshotError,'稍后重试');
  }
});

const activityPage = (id,before)=>({...snapshot,before,messages:[
  {messageId:id,role:'assistant',runId:'r',blocks:[{type:'thinking',text:id}]}
]});

test('opening a long activity turn loads preceding pages only up to its user message',async()=>{
  const {view,reads,tick}=desktop(activityPage('last','p2'),activityPage('middle','p1'),
    {...snapshot,before:'previous-turn',messages:[{role:'user',messageId:'question',runId:'r'}]});
  view.pickerOnline=true;
  await view.restoreHistory('a');
  await tick(1000);
  assert.deepEqual(reads.map(r=>r.before),['','p2','p1']);
  assert.deepEqual(Array.from(view.current().messages,m=>m.messageId),['question','middle','last']);
  assert.equal(view.beforeMessage,'previous-turn');
  assert.equal(view.readingMessages,false);
});

test('automatic history stops at run boundaries, references, duplicate messages and switched sessions',async()=>{
  for(const older of [{messageId:'other',role:'assistant',runId:'old'},
    {messageId:'ref',type:'reference',revision:'1'}, {messageId:'last',role:'assistant'}]){
    const {view,reads,tick}=desktop(activityPage('last','p2'),{...snapshot,before:'p1',messages:[older]});
    view.pickerOnline=true;
    await view.restoreHistory('a');
    await tick(1000);
    assert.deepEqual(reads.map(r=>r.before),['','p2']);
  }
  const {view,reads,tick}=desktop(activityPage('last','p2'));
  view.pickerOnline=true;
  await view.restoreHistory('a');
  view.currentId='b';
  await tick(1000);
  assert.equal(reads.length,1);
});

test('automatic cursor recovery refreshes once without a pagination loop',async()=>{
  const page=activityPage('last','p2');
  const {view,reads,tick}=desktop(page,activityPage('middle','p2'),page);
  view.pickerOnline=true;
  await view.restoreHistory('a');
  await tick(1000);
  assert.deepEqual(reads.map(r=>r.before),['','p2','']);
});
