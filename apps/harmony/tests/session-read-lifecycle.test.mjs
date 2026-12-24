import test from 'node:test';
import {backgroundHarness} from './fixtures/remote-background-sync.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {setImmediate} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {openCache} from './fixtures/conversation-cache.mjs';
import {RemoteSessionReadSync} from '../entry/src/main/ets/model/RemoteSessionReadSync.ts';
import {displayedReply,observeFact,readReceipt} from '../entry/src/main/ets/model/SessionUnread.ts';
import {compareRevision} from '../entry/src/main/ets/model/ArtifactHistory.ts';
import {parseSend} from '../entry/src/main/ets/model/RemoteContinue.ts';

const source=name=>readFileSync(new URL('../entry/src/main/ets/'+name+'.ets',import.meta.url),'utf8');
const index=source('pages/Index');
function methods(...slices){
  return stripTypeScriptTypes('new class {\n'+slices.map(([start,end])=>{
    const a=index.indexOf('  private '+start),b=index.indexOf('  private '+end,a+1);
    assert.ok(a>0&&b>a,start);
    return index.slice(a,b);
  }).join('\n')+'\n}');
}
const fact={sessionId:'s',deviceId:'pc',latestSeq:'45',controlVersion:'2',run:{runId:'r',statusVersion:'1',status:'succeeded'}};
const reply={messageId:'m',role:'assistant',status:'complete',contentState:'complete',ordinal:'9',runId:'r',blocks:[{type:'text',contentRef:{contentId:'c'}}]};

test('real rendered frame waits for window focus and overlay dismissal; replacing the view revokes all queued callbacks',()=>{
  const body=source('model/SessionReadFrame').replace(/^import .*?;$/gm,'').replace('export class','class');
  const retries=[],frames=[],reads=[];
  let covered=true,focused=false;
  const ui={postFrameCallback:cb=>frames.push(()=>cb.onIdle()),getHostContext:()=>({windowStage:{getMainWindowSync:()=>({isFocused:()=>focused})}})};
  const frame=runInNewContext(stripTypeScriptTypes(body)+'\nnew SessionReadFrame()',{
    FrameCallback:class {},hasActiveOverlay:()=>covered,clearTimeout(){},setTimeout:cb=>retries.push(cb)});
  frame.schedule(ui,()=>reads.push('discarded'));
  frame.schedule(ui,()=>reads.push('live'));
  frames.shift()();frames.shift()();
  assert.equal(retries.length,1);assert.deepEqual(reads,[]);
  covered=false;retries.shift()();frames.shift()();assert.deepEqual(reads,[]);
  focused=true;retries.shift()();frames.shift()();assert.deepEqual(reads,['live']);
  frame.schedule(ui,()=>reads.push('unmounted'));
  frame.cancel();frames.shift()();assert.deepEqual(reads,['live']);
});

test('read acknowledgement is guarded by app visibility, scope, detail sequence, loaded body and exact session',()=>{
  const conn={origin:'local',owner:'a',supportsSessionReads:true},scope=JSON.stringify(['local','a']);
  const view=runInNewContext(methods(['visibleRead(','catalogTimer:']),{displayedReply,readReceipt,compareRevision,cacheGeneration:()=>3,AppStorage:{get:()=>conn}});
  const writes=[],uploads=[];
  let entry=observeFact(fact,undefined,0,true,false);
  Object.assign(view,{currentId:'s',current:()=>({deviceId:'pc',runId:'r',runStatus:'succeeded',controlVersion:'2',runStatusVersion:'1'}),
    readSerial:1,readProof:{fact,sequence:'45'},readScope:scope,historyScope:scope,readSequences:new Map(),readGeneration:3,
    inForeground:true,pageVisible:true,progress:0,homeCloud:[],unreadDone:['s'],unreadFailed:[],remoteIds:new Set(['s']),
    restrictedReads:new Set(),readSync:{upload:r=>uploads.push(r)},
    snapshotStore:{observe(...args){
      writes.push(args);
      entry=observeFact(args[1][0],entry,0,false,args[4],args[5]);
      return !!entry;
    },readEntry:(owner,id)=>owner===scope&&id==='s'?entry:undefined},refreshUnread(){this.unreadDone=[]}});
  const ack=()=>view.acknowledgeRead('s',1,[reply],(message,block)=>message==='m'&&block.contentRef.contentId==='c');
  for(const [key,value] of Object.entries({inForeground:false,pageVisible:false,progress:0.2,drawerOpen:true,filesOpen:true,locationOpen:true,
      detailMenuVisible:true,composerReadBlocked:true,overlaySession:'s',currentId:'other',readingMessages:true,
      readSerial:2,historyScope:'other',readGeneration:4,partialHistory:{}})) {
    const prior=view[key];view[key]=value;ack();view[key]=prior;assert.equal(writes.length,0,key);
  }
  conn.owner='b';ack();conn.owner='a';
  view.restrictedReads.add('pc');ack();view.restrictedReads.clear();
  view.readSequences.set('s','46');ack();view.readSequences.set('s','45');
  view.acknowledgeRead('s',1,[reply],()=>false);
  assert.equal(writes.length,0);
  ack();ack();
  assert.equal(writes.length,1);assert.equal(writes[0][0],scope);
  assert.equal(writes[0][1][0],fact);assert.equal(writes[0][4],true);
  assert.deepEqual(uploads,[{deviceId:'pc',sessionId:'s',runId:'r'}]);
  conn.supportsSessionReads=false;
  entry=observeFact(fact,undefined,0,true,false);
  view.unreadDone=['s'];ack();
  assert.equal(entry.unread,false);
  assert.equal(entry.pendingRead,false);
  assert.equal(uploads.length,1);
});

test('重新订阅后仅补查旧目录和详情的新完成，实时回执清点，切号后忽略旧账号应答',async t=>{
  const sqlite=new DatabaseSync(':memory:');
  const {cache}=openCache(sqlite);
  const scope=JSON.stringify(['local','A']);
  let conn={origin:'local',owner:'A',accountOwner:'A',supportsSessionReads:true};
  const requests=[],delayed=Promise.withResolvers();
  const post=async(path,raw)=>{
    const body=JSON.parse(raw);
    requests.push([path,body]);
    if (body.sessionIds.includes('late')) await delayed.promise;
    return JSON.stringify({items:body.sessionIds.map(sessionId=>({sessionId,runId:'r'}))});
  };
  const view=runInNewContext(methods(['readSync?', 'stopBackground(']),{
    AppStorage:{get:()=>conn},RemoteSessionReadSync,sessionReadPost:()=>post,compareRevision,
    settingsConversation:{observeRun(){}}
  });
  t.after(()=>{view.configureReadSync(undefined);sqlite.close()});
  Object.assign(view,{snapshotStore:cache,historyScope:scope,readSequences:new Map(),unreadDone:[],
    refreshUnread(){this.unreadDone=cache.unread(this.historyScope,'done')},requestNotificationAccess(){}});
  const observe=(sessionId,version)=>view.recordFacts([{...fact,sessionId,
    run:{...fact.run,finishedAt:'2026-12-16T00:01:00Z'}}],'2026-12-16T00:00:00Z',version);
  view.configureReadSync(conn);
  observe('first',0);
  assert.equal(requests.length,0);
  view.handleReadHint({type:'session.read.reconcile'});
  await setImmediate();
  observe('stale',0);
  await setImmediate();
  observe('detail');
  await setImmediate();
  observe('fresh',1);
  assert.deepEqual(requests,['first','stale','detail'].map(id=>['/api/remote/v1/session-reads/query',{deviceId:'pc',sessionIds:[id]}]));
  assert.deepEqual([...view.unreadDone],['fresh']);
  view.handleReadHint({type:'session.read.changed',receipt:{deviceId:'pc',sessionId:'fresh',runId:'r'}});
  assert.deepEqual([...view.unreadDone],[]);
  view.revokeReadAccess(['pc']);
  observe('restricted');
  assert.equal(cache.readEntries(scope).size,0);
  view.restrictedReads.clear();
  observe('late');
  assert.equal(requests.length,4);
  conn={...conn,owner:'B',accountOwner:'B'};
  view.historyScope=JSON.stringify(['local','B']);
  view.configureReadSync(conn);
  delayed.resolve();
  await setImmediate();
  assert.deepEqual([...cache.unread(scope,'done')],['late']);
  assert.equal(cache.readEntries(view.historyScope).size,0);
});

test('notification permission is requested once per installation even after denial; an interrupted query does not consume a prompt',async()=>{
  let asked=0,requested=false;
  const preferences={getPreferencesSync:()=>({getSync:()=>requested,putSync:(_k,v)=>requested=v,flush:async()=>{}})};
  const notificationManager={isNotificationEnabled:async()=>false,requestEnableNotification:async()=>{asked++;throw Error('denied')}};
  const code=methods(['async requestNotificationAccess(','recordFacts(']);
  const page=()=>Object.assign(runInNewContext(code,{preferences,notificationManager,localPreview:false}),{
    historyScope:'active',inForeground:true,pageVisible:true,host:()=>({})});
  const view=page();
  const pending=view.requestNotificationAccess();view.inForeground=false;await pending;
  assert.equal(requested,false);
  view.inForeground=true;await view.requestNotificationAccess();await page().requestNotificationAccess();
  assert.equal(asked,1);assert.equal(requested,true);
});

test('failed sessions show an in-app marker but do not inflate the launcher count; losing the login clears the previous count',()=>{
  const conn={origin:'local',owner:'a'},counts=[];
  const view=runInNewContext(methods(['refreshUnread(','async requestNotificationAccess(']),{
    AppStorage:{get:()=>conn},updateTaskNotification:(_,n)=>counts.push(n)});
  let requested=0;
  Object.assign(view,{requestNotificationAccess:()=>requested++,historyScope:JSON.stringify(['local','a']),host:()=>({}),snapshotStore:{unread:(_,kind)=>kind==='done'?['1','2']:['3']}});
  view.refreshUnread();assert.equal(view.unreadFailed.length,1);
  conn.owner='other';view.refreshUnread();assert.equal(view.unreadDone.length,0);
  assert.deepEqual(counts,[2,0]);assert.equal(requested,1);
});

function background(){
  const conn={origin:'local',owner:'a'},calls=[],observed=[],pages=[];
  const {RemoteBackgroundSync,state:runtime,tick}=backgroundHarness();
  const timers=runtime.timers;
  const noop=()=>{};
  const state={receipt:{commandId:'id/1',deviceId:'pc',sessionId:'s',runId:'new',status:'applied',statusVersion:'2'}};
  const view=runInNewContext(methods(['runningStatus(','realtime ='],['appForeground =','drawerCatalogDevice:']),{
    settingsConversation:{setForeground:noop},RemoteBackgroundSync,BusinessReadUnauthorized:class extends Error{},
    AppStorage:{get:()=>conn},parseSend,SnapshotRateLimit:class extends Error{},SessionReadUnavailable:class extends Error{},
    historyRequest:()=>async(...args)=>{calls.push(args);return JSON.stringify(state.receipt)},
    readDesktopHistory:async(_,id,device)=>{calls.push([id,device]);return pages.shift()},
    clearTimeout:noop
  });
  Object.assign(view,{historyScope:JSON.stringify(['local','a']),sessions:[],remoteIds:new Set(['s']),host:()=>({}),inForeground:true,
    flushDraft:noop,pauseInputSync:noop,stopRealtime:noop,cancelLive:noop,stopPickerMonitor:noop,startRealtime:noop,syncPickerMonitor:noop,refreshUnread:noop,
    recordFacts:f=>observed.push(...f)});
  return {conn,view,calls,observed,timers,pages,state,tick,runtime};
}

test('waiting for approval or local action remains eligible for short background completion checks',async()=>{
  for(const status of ['waiting_local','waiting_approval']){
    const {view,pages,observed,calls}=background();
    view.sessions=[{id:'s',deviceId:'pc',runStatus:status}];pages.push({fact});
    view.appBackground();await setImmediate();
    assert.deepEqual(calls,[['s','pc']]);assert.deepEqual(observed,[fact]);
  }
});

test('background can discover a pending session through GET only; the old run cannot complete it or mutate the foreground draft',async()=>{
  const {view,observed,calls,pages,timers,tick}=background();
  const pending={id:'id/1',device:'pc',session:'',draft:'local'};
  view.pendingText=pending;
  const next={...fact,run:{...fact.run,runId:'new'}};
  pages.push({fact},{fact:next});
  view.appBackground();await setImmediate();
  assert.deepEqual(calls,[['/api/remote/v1/commands/id%2F1'],['s','pc']]);
  assert.equal(observed.length,0);
  await tick(2000);
  assert.deepEqual(observed,[next]);assert.equal(view.pendingText,pending);
  assert.equal(view.pendingText.draft,'local');assert.equal(timers.size,0);
});

test('foreground handoff and account switch discard late background completions',async()=>{
  for(const change of ['account','foreground']){
    const {view,observed,conn,pages,timers}=background();
    view.sessions=[{id:'s',deviceId:'pc',runStatus:'running'}];
    pages.push({fact});
    view.appBackground();
    if(change==='account') conn.owner='b';else view.appForeground();
    await setImmediate();assert.equal(observed.length,0);assert.equal(timers.size,0);
  }
});

test('duplicate background signals cannot renew the 30 second window, even after a user stop',async()=>{
  const {view,pages,runtime}=background();
  view.sessions=[{id:'s',deviceId:'pc',runStatus:'running'}];
  pages.push({fact:{...fact,run:{...fact.run,status:'running'}}});
  view.appBackground();view.appBackground();await setImmediate();
  assert.equal(runtime.requests,1);
  view.stopBackground();view.appBackground();
  assert.equal(runtime.requests,1);
  assert.deepEqual(runtime.cancelled,[1]);
  view.appForeground();view.appBackground();
  assert.equal(runtime.requests,2);
  view.stopBackground();
});

test('time spent waiting on the network counts against the budget, even if the timer has not fired yet',async()=>{
  const {view,pages,runtime,observed}=background();
  view.sessions=[{id:'s',deviceId:'pc',runStatus:'running'}];
  pages.push({fact});
  view.appBackground();runtime.now=30000;await setImmediate();
  assert.equal(observed.length,0);
  assert.deepEqual(runtime.cancelled,[1]);
});

test('a failed permission probe and a login switch during the probe do not consume the prompt',async()=>{
  let asked=0,requested=false;
  const preferences={getPreferencesSync:()=>({getSync:()=>requested,putSync:(_k,v)=>requested=v,flush:async()=>{}})};
  const notificationManager={isNotificationEnabled:async()=>{throw Error('interrupted')},requestEnableNotification:async()=>{asked++}};
  const view=Object.assign(runInNewContext(methods(['async requestNotificationAccess(','recordFacts(']),{
    preferences,notificationManager,localPreview:false}),{historyScope:'one',inForeground:true,pageVisible:true,host:()=>({}),refreshUnread(){}});
  await view.requestNotificationAccess();
  notificationManager.isNotificationEnabled=async()=>false;
  const pending=view.requestNotificationAccess();view.historyScope='two';await pending;
  assert.equal(requested,false);
  await view.requestNotificationAccess();
  assert.equal(asked,1);
});

test('a failed preferences flush before a prompt allows the next valid foreground request',async()=>{
  let requested=false,attempts=0,asked=0;
  const preferences={getPreferencesSync:()=>({getSync:()=>requested,putSync:(_k,v)=>requested=v,
    flush:async()=>{if(++attempts===1)throw Error('interrupted')}})};
  const notificationManager={isNotificationEnabled:async()=>false,requestEnableNotification:async()=>{asked++}};
  const view=Object.assign(runInNewContext(methods(['async requestNotificationAccess(','recordFacts(']),{
    preferences,notificationManager,localPreview:false}),{historyScope:'one',inForeground:true,pageVisible:true,host:()=>({}),refreshUnread(){}});
  await view.requestNotificationAccess();
  assert.equal(requested,false);assert.equal(asked,0);
  await view.requestNotificationAccess();await view.requestNotificationAccess();
  assert.equal(requested,true);assert.equal(asked,1);
});
