import {analytics} from './fixtures/analytics.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { SettingsRejected } from '../entry/src/main/ets/model/AgentSettings.ts';
import { InputVersionConflict,inputVersionCode,inputVersionReason,submittedInput,confirmedDraftIds,parseSend,canContinue,canCreate,commandErrorMessage } from '../entry/src/main/ets/model/RemoteContinue.ts';
import { recoverDesktopSend,UnsentCommand } from '../entry/src/main/ets/model/DesktopSendRecovery.ts';
import { DesktopOutgoingTurn } from '../entry/src/main/ets/model/DesktopOutgoingTurn.ts';

const path='/api/remote/v1/commands';
const missing=()=>new SettingsRejected('missing',47016,404);
const server=Date.parse('2026-12-15T00:00:00Z');
const source=file=>readFileSync(new URL('../entry/src/main/ets/'+file+'.ets',import.meta.url),'utf8');
const conn={origin:'example',owner:'binding'};
const scope=JSON.stringify([conn.origin,conn.owner]);
function staged(home=false){
  const expires=server+55000;
  const command={commandId:'a',deviceId:'pc',type:home?'create_session':'send_message',sessionId:home?undefined:'s',
    expectedControlVersion:home?undefined:'10',expectedInputVersion:home?undefined:'3',inputSchemaVersion:2,
    payload:{inputPreparationId:'plan',inputDigest:'digest'},expiresAt:new Date(expires).toISOString()};
  return {id:'a',device:'pc',session:home?'':'s',body:JSON.stringify(command),draft:'my task',expires,delivery:'unconfirmed'};
}
const receipt=JSON.stringify({commandId:'a',deviceId:'pc',sessionId:'s',statusVersion:'1',status:'accepted'});
const caps=(elapsed=0)=>JSON.stringify({enabled:true,serverTime:new Date(server+elapsed).toISOString(),features:{sessionControl:true,textInput:true}});

function recovery(pending=staged()){
  const events=[];
  let now=0;
  const ctx={
    current:()=>true,allowed:()=>true,
    now:()=>now,wait:async ms=>{events.push(ms);now+=ms;},
    claim:()=>{events.push('claim');return true;},
    read:async url=>{
      if (url==='/api/remote/v1/capabilities') {events.push('clock');return caps(now);}
      assert.equal(url,path+'/a');
      events.push('GET');
      throw missing();
    },
    post:async guard=>{assert.equal(guard(),true);events.push('POST');return receipt;},
    recheck:ms=>events.push('later')
  };
  return {events,ctx,pending,run:()=>recoverDesktopSend(pending,ctx)};
}

test('create-session uses the Android lookups before one retry, continuation uses one status query',async()=>{
  for(const home of [true,false]){
    const {run,events,pending}=recovery(staged(home));
    assert.equal(await run(),receipt);
    assert.equal(pending.delivery,'retried');
    assert.deepEqual(events,home?['GET',500,'GET',750,'GET',1000,'GET',1500,'GET',2000,'GET','clock','claim','POST']:
      ['GET','clock','claim','POST']);
    await assert.rejects(run());
    assert.equal(events.filter(e=>e==='POST').length,1);
  }
});

test('a late command receipt cancels create retry, and a generic 404, timeout or 429 is not proof of absence',async()=>{
  const {ctx,run,events}=recovery(staged(true));
  let n=0;
  ctx.read=async()=>{if(++n<4)throw missing();return receipt;};
  assert.equal(await run(),receipt);
  assert.equal(n,4);
  assert.deepEqual(events,[500,750,1000]);
  for(const error of [new Error('offline'),new SettingsRejected('other',47000,404),
    new SettingsRejected('wrong status',47016,403),new SettingsRejected('limit',47011,429)]) {
    const other=recovery();
    other.ctx.read=async()=>{throw error;};
    await assert.rejects(other.run());
    assert.deepEqual(other.events,[]);
  }
});

test('only an unconfirmed text command for this device and exact original request is eligible',async()=>{
  for(const replacement of [{delivery:undefined},{delivery:'confirmed'},{delivery:'retried'},{device:'other'},
    {session:'other'},{id:'other'},{body:'{'},{expires:server+50000}]){
    const row=staged();
    Object.assign(row,replacement);
    const {ctx,events,run}=recovery(row);
    ctx.read=async url=>{if(url.endsWith('capabilities'))return caps();throw missing();};
    await assert.rejects(run());
    assert.ok(!events.includes('POST')&&!events.includes('claim'));
  }
  for(const replacement of [{type:'cancel_run'},{type:'create_session'},{expectedControlVersion:undefined},
    {payload:{}},{inputSchemaVersion:1},{commandId:'different'}]){
    const row=staged();
    row.body=JSON.stringify({...JSON.parse(row.body),...replacement});
    const {events,run}=recovery(row);
    await assert.rejects(run());
    assert.ok(!events.includes('claim'));
  }
});

test('server expiry, a stale clock, clock-fetch latency and lost authority never replay a command',async()=>{
  for(const [ms,loss] of [[55001,0],[53000,0],[52000,1001],[-5000,0]]){
    const {ctx,events,run}=recovery();
    ctx.read=async url=>{if(!url.endsWith('capabilities'))throw missing();await ctx.wait(loss);return caps(ms);};
    await assert.rejects(run(),e=>(e instanceof UnsentCommand)===(ms>=55000));
    assert.ok(!events.includes('claim'));
  }
  const fixture=recovery();
  fixture.ctx.read=async url=>{if(url.endsWith('capabilities'))return '{}';throw missing();};
  await assert.rejects(fixture.run());
  assert.ok(!fixture.events.includes('claim'));
  for(const fault of [{allowed:()=>false},{claim:()=>false},{claim:()=>{throw new Error('disk full');}}]){
    const {ctx,run,events}=recovery();
    Object.assign(ctx,fault);
    await assert.rejects(run());
    assert.ok(!events.includes('POST'));
  }
});

test('connection change after lookup or retry reservation prevents sending',async()=>{
  for(const step of ['wait','claim']){
    const {ctx,run,events}=recovery(staged(true));
    ctx[step]=()=>{ctx.current=()=>false;return true;};
    await assert.rejects(run());
    assert.ok(!events.includes('POST'));
  }
});

test('lost retry response uses only the command query, even when the command remains missing',async()=>{
  const {ctx,run,events}=recovery(staged(true));
  ctx.post=async()=>{events.push('POST');throw new Error('timeout');};
  await assert.rejects(run());
  assert.deepEqual(events.slice(-8),['POST',500,'GET',1000,'GET',1500,'GET','later']);
  ctx.read=async()=>receipt;
  assert.equal(await run(),receipt);
  assert.equal(events.filter(e=>e==='POST').length,1);
});

// Adapt the small synchronous ArkData surface to in-memory SQLite. Run the
// production SQL and its compare-and-set predicate, including stale readers.
function database(t){
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const store={
    executeSync(sql,args=[]){db.prepare(sql).run(...args);},
    querySqlSync(sql,args){
      const row=db.prepare(sql).get(...args);
      return {goToFirstRow:()=>!!row,getString:()=>row.body,close(){}};
    },
    updateSync(value,predicate){
      return db.prepare('UPDATE '+predicate.table+' SET body=? WHERE '+predicate.where.join(' AND '))
        .run(value.body,...predicate.params).changes;
    }
  };
  class RdbPredicates{
    constructor(table){this.table=table;this.params=[];this.where=[];}
    equalTo(name,value){this.where.push(name+'=?');this.params.push(value);return this;}
  }
  const relationalStore={RdbPredicates};
  const code=source('model/ConversationDrafts').replace(/^import .*;$/gm,'').replace('export class','class');
  const instance=runInNewContext(stripTypeScriptTypes(code+'\nnew ConversationDrafts(store)'),{relationalStore,store});
  return {instance,store};
}
test('SQLite reservations are scoped and durable against simultaneous reads, changed requests and restart',t=>{
  const {instance:journal,store}=database(t);
  const pending=staged();
  journal.savePending(scope,pending);
  const sibling=journal.pending(scope,'s','pc');
  assert.equal(journal.sealPending('other',pending,'retried'),false);
  assert.equal(journal.sealPending(scope,{...pending,body:pending.body+' '},'retried'),false);
  const update=store.updateSync;
  store.updateSync=(value,predicate)=>{
    store.updateSync=update;
    assert.equal(journal.sealPending(scope,sibling,'confirmed'),true);
    return update(value,predicate);
  };
  assert.equal(journal.sealPending(scope,pending,'retried'),false);
  assert.equal(journal.pending(scope,'s','pc').delivery,'confirmed');
  journal.finishPending(scope,pending);
  journal.savePending(scope,pending);
  assert.equal(journal.sealPending(scope,pending,'retried'),true);
  assert.equal(journal.sealPending(scope,sibling,'retried'),false);
  const restored=journal.pending(scope,'s','pc');
  assert.equal(restored.delivery,'retried');
  assert.equal(restored.body,pending.body);
  assert.equal(journal.sealPending(scope,restored,'retried'),false);
});

// Exercise the actual ArkUI handler with durable state and a simulated transport.
// Assertions check the recorded actions outside the handler's error boundary.
function screen(t,home=false,initial=false) {
  const {instance:journal}=database(t);
  const saved=staged(home);
  if (!initial) journal.savePending(scope,saved);
  const posts=[],opened=[],waiting=[],toasts=[];
  const device={deviceId:'pc',protocolVersion:1,connectionStatus:'online',remoteEnabled:true,
    grant:{status:'active',permissions:['sessions:control','sessions:read']},capabilities:['session.create','session.continue']};
  const transport={conn,now:0,lookup:()=>{throw missing();},duringCaps:()=>{},beforePost:()=>{},reply:()=>receipt};
  const globals={analytics,
    AppStorage:{get:()=>transport.conn},canContinue,canCreate,settingsConversation:{submitted(){},observe(){}},InputVersionConflict,inputVersionCode,inputVersionReason,submittedInput,confirmedDraftIds,parseSend,SettingsRejected,commandErrorMessage,
    DesktopOutgoingTurn,prepareText:async()=>({...saved}),util:{generateRandomUUID:()=>'local-id'},
    UnsentCommand,recoverDesktopSend,clearTimeout(){},setTimeout(fn,ms){transport.now+=ms;fn();},
    systemDateTime:{getUptime:()=>transport.now,TimeType:{STARTUP:1}},
    settingsRequest:(_,guard)=>async(route,body)=>{
      if (!guard()) throw Error('inactive');
      if (route===path+'/a') return transport.lookup();
      if (route.endsWith('/capabilities')) {
        transport.duringCaps();
        return caps(transport.now);
      }
      if (route===path && body) {
        transport.beforePost();
        if (!guard()) throw Error('inactive');
        posts.push({body,delivery:journal.pending(scope,saved.session,saved.device)?.delivery});
        return transport.reply();
      }
      throw Error('unexpected path');
    }
  };
  const src=source('pages/Index');
  const method=src.slice(src.indexOf('  private releaseSubmittedFiles('),src.indexOf('  private openCreated('))+src.slice(src.indexOf('  private async submitText('),src.indexOf('  private sendLocal('));
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+method+'\n}'),globals);
  Object.assign(view,{requestNotificationAccess(){transport.requestedAtSend=this.sendingText},pendingText:journal.pending(scope,saved.session,saved.device),inForeground:true,pageVisible:true,
    historyScope:scope,sendEpoch:2,currentId:saved.session,selectedDesktop:'pc',cloudLocation:false,homeCloud:[],
    liveControl:{session:'s',device:'pc',run:'old',version:'10',inputVersion:'3',status:'succeeded'},
    attachments:[],draft:saved.draft,findDesktop:()=>device,draftDatabase:()=>journal,tr:x=>x,
    cancelDraftSave(){},replaceDraft(value){this.draft=value},writeDraft(id,value){journal.write(this.draftOwner,id,value)},
    remoteTextEnabled:()=>true,homeRemoteEnabled:()=>true,current:()=>undefined,draftOwner:'owner',detailChanges:{notices:[]},
    queueTextCheck:ms=>waiting.push(ms),getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>toasts.push(message)})}),
    openCreated:(_,session)=>opened.push(session)});
  return {view,transport,journal,saved,posts,opened,waiting,toasts};
}

test('an uncertain first POST permits one confirmed-missing retry, while a rejection preserves the draft without retry',async t=>{
  for (const failure of [new Error('offline'),new SettingsRejected('rate limited',47011,429),
    new SettingsRejected('device offline',47001,400)]) {
    const {view,transport,journal,saved,posts,waiting}=screen(t,false,true);
    transport.reply=()=>{throw failure;};
    await view.submitText(false);
    assert.equal(transport.requestedAtSend,true);
    assert.equal(journal.read('owner','s'),saved.draft);
    assert.deepEqual(posts,[{body:saved.body,delivery:'unconfirmed'}]);
    if (failure.code===47001) {
      assert.deepEqual(waiting,[]);
      assert.equal(journal.pending(scope,'s','pc'),undefined);
      continue;
    }
    assert.equal(waiting.length,1);
    await view.submitText(true);
    await view.submitText(true);
    assert.deepEqual(posts,[{body:saved.body,delivery:'unconfirmed'},{body:saved.body,delivery:'retried'}]);
    assert.equal(journal.pending(scope,'s','pc').delivery,'retried');
  }
});

test('submitText checks and persists before resending byte-identical command bodies in both routes',async t=>{
  for(const home of [false,true]) {
    const {view,saved,posts,opened,waiting,toasts}=screen(t,home);
    await view.submitText(true);
    assert.deepEqual(posts,[{body:saved.body,delivery:'retried'}]);
    assert.deepEqual(opened,home?['s']:[]);
    assert.equal(waiting.length,home?0:1);
    assert.deepEqual(toasts,[]);
    assert.equal(view.sendingText,false);
  }
});

test('a delayed applied receipt keeps identical new text and an active attachment picker',async t=>{
  for (const retype of [false,true]) {
    const {view,transport,saved}=screen(t,false,true);
    view.editorGeneration=0;
    view.scheduleLive=()=>{};
    await view.submitText(false);
    assert.equal(view.draft,'');
    const generation=view.editorGeneration;
    if (retype) view.draft=saved.draft;
    transport.lookup=()=>JSON.stringify({...JSON.parse(receipt),status:'applied',runId:'old'});
    await view.submitText(true);
    assert.equal(view.pendingText,undefined);
    assert.equal(view.draft,retype?saved.draft:'');
    assert.equal(view.editorGeneration,generation);
  }
});

test('receipt found via query survives restart and can never re-enable the POST',async t=>{
  const {view,transport,journal,posts}=screen(t);
  const absent=transport.lookup;
  transport.lookup=()=>receipt;
  await view.submitText(true);
  view.pendingText=journal.pending(scope,'s','pc');
  assert.equal(view.pendingText.delivery,'confirmed');
  transport.lookup=absent;
  await view.submitText(true);
  assert.deepEqual(posts,[]);
  assert.equal(view.pendingText.delivery,'confirmed');
});

test('pending send stays with original owner and session when view or controls change during query',async t=>{
  const updates=[
    v=>{v.inForeground=false;},v=>{v.pageVisible=false;},v=>{v.historyScope='other';},
    v=>{v.sendEpoch++;},(v,net)=>{net.conn={...conn};},v=>{v.pendingText.id='new';},
    v=>{v.currentId='other';},v=>{v.liveControl={...v.liveControl,device:'other'};},
    v=>{v.liveControl.version='11';},v=>{v.liveControl.inputVersion='4';},
    v=>{v.liveStale=true;},v=>{v.messageReadFailed=true;}
  ];
  const homeUpdates=[
    v=>{v.selectedDesktop='other';},v=>{v.cloudLocation=true;},v=>{v.homeCloud=['cloud'];},v=>{v.chosenAgent='other';}
  ];
  for(const home of [false,true]) {
    for(const update of home?homeUpdates:updates) {
      const {view,transport,journal,saved,posts}=screen(t,home);
      transport.duringCaps=()=>update(view,transport);
      await view.submitText(true);
      assert.deepEqual(posts,[]);
      assert.equal(journal.pending(scope,saved.session,saved.device).delivery,'unconfirmed');
    }
  }
});

test('a change during authorization after reservation blocks transmission and expiry restores the draft',async t=>{
  const {view,transport,journal,posts,saved}=screen(t);
  transport.beforePost=()=>{transport.now+=54000;};
  await view.submitText(true);
  assert.deepEqual(posts,[]);
  assert.equal(journal.pending(scope,'s','pc').delivery,'retried');
  transport.now=56000;
  await view.submitText(true);
  assert.deepEqual(posts,[]);
  assert.equal(view.pendingText,undefined);
  assert.equal(journal.pending(scope,'s','pc'),undefined);
  assert.equal(view.draft,saved.draft);
});

test('a legacy home command migrates only for its desktop, keeping the one-shot reservation and bytes',t=>{
  const {instance:journal,store}=database(t);
  const a={...staged(true),delivery:'retried'};
  const b={...staged(true),id:'b',device:'other'};
  b.body=JSON.stringify({...JSON.parse(b.body),commandId:b.id,deviceId:b.device});
  store.executeSync('INSERT INTO pending_text(scope,session,id,body) VALUES(?,?,?,?)',[scope,'',a.id,JSON.stringify(a)]);
  assert.equal(journal.pending(scope,'','other'),undefined);
  assert.throws(()=>journal.savePending(scope,staged(true)));
  journal.savePending(scope,b);
  const original=journal.pending(scope,'','pc');
  assert.equal(JSON.stringify(original),JSON.stringify(a));
  assert.equal(journal.sealPending(scope,staged(true),'retried'),false);
  assert.equal(journal.sealPending(scope,b,'confirmed'),true);
  journal.finishPending(scope,{...a,device:b.device});
  assert.equal(journal.pending(scope,'','other').delivery,'confirmed');
  assert.equal(journal.pending(scope,'','pc').delivery,'retried');
  assert.equal(journal.pending('different-owner','','pc'),undefined);
  journal.finishPending(scope,original);
  assert.equal(journal.pending(scope,'','pc'),undefined);
  assert.equal(journal.pending(scope,'','other').id,'b');
  journal.savePending(scope,staged());
  assert.equal(journal.pending(scope,'s','other'),undefined);
});

test('a transient command lookup failure keeps polling the same command with bounded backoff, silently',async t=>{
  for(const home of [false,true]){
    const {view,transport,posts,toasts,waiting,opened}=screen(t,home);
    transport.lookup=()=>{throw new Error('offline');};
    for(let i=0;i<6;i++) await view.submitText(true,true);
    assert.deepEqual(waiting,[3000,6000,12000,24000,30000,30000]);
    assert.equal(view.pendingText.id,'a');
    assert.equal(view.pendingText.delivery,'unconfirmed');
    assert.deepEqual(toasts,[]);
    transport.lookup=()=>receipt;
    await view.submitText(true,true);
    assert.equal(view.checkBackoff,0);
    assert.deepEqual(opened,home?['s']:[]);
    assert.deepEqual(posts,[]);
    if (!home) {
      transport.lookup=()=>{throw new SettingsRejected('slow down',47011,429);};
      await view.submitText(true,true);
      assert.equal(waiting.at(-1),3000);
      assert.equal(view.pendingText.delivery,'confirmed');
      assert.deepEqual(posts,[]);
    }
  }
});

test('an explicit expiry recheck is not shortened by a generic network retry',async t=>{
  const {view,waiting,posts}=screen(t);
  view.liveStale=true;
  await view.submitText(true,true);
  assert.deepEqual(waiting,[55250]);
  assert.deepEqual(posts,[]);
});

test('switching desktops or opening cloud disarms stale timers and returning checks the original home ID',t=>{
  const {instance:journal}=database(t);
  const a=staged(true);
  journal.savePending(scope,a);
  const src=source('pages/Index');
  const methods=['leaveTextSend','recoverHome','queueTextCheck'].map(name=>{
    const start=src.indexOf('  private '+name+'(');
    return src.slice(start,src.indexOf('\n  }',start)+4);
  }).join('\n');
  const timers=[],calls=[];
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+methods+'\n}'),{
    clearTimeout(){},setTimeout(fn,delay){timers.push({fn,delay});return timers.length;}
  });
  Object.assign(view,{historyScope:scope,currentId:'',homeCloud:[],cloudLocation:false,inForeground:true,
    selectedDesktop:'pc',sendEpoch:1,pageVisible:true,draftDatabase:()=>journal,restoreOutgoing(){},
    cancelLive(){},clearSnapshotRetry(){},clearInputSync(){},submitText:(check,auto)=>calls.push([check,auto,view.pendingText?.id])});
  view.recoverHome();
  assert.equal(timers[0].delay,250);
  view.selectedDesktop='other';
  view.recoverHome();
  assert.equal(view.pendingText,undefined);
  view.selectedDesktop='pc';
  view.recoverHome();
  timers[0].fn();
  assert.deepEqual(calls,[]);
  timers[1].fn();
  assert.deepEqual(calls,[[true,true,'a']]);
  view.cloudLocation=true;
  view.recoverHome();
  assert.equal(view.pendingText,undefined);
  view.cloudLocation=false;
  view.recoverHome();
  view.inForeground=false;
  timers[2].fn();
  assert.equal(calls.length,1);
  assert.equal(journal.pending(scope,'','pc').delivery,'unconfirmed');
});
