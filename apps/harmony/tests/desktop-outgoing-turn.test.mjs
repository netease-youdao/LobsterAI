import {InputVersionConflict,inputVersionCode,inputVersionReason,submittedInput,confirmedDraftIds,
  inputAdvanced,inputRetryDelays,inputSendTimeout} from '../entry/src/main/ets/model/RemoteContinue.ts';
import {SettingsRejected} from '../entry/src/main/ets/model/AgentSettings.ts';
import {analytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopOutgoingTurn } from '../entry/src/main/ets/model/DesktopOutgoingTurn.ts';

const row=(id,role,ordinal,data={})=>({messageId:id,role,ordinal:String(ordinal),...data});
const oldUser=row('old user','user',1,{text:'重复提问'});
const oldAnswer=row('old answer','assistant',2,{runId:'previous'});
const previous=[oldUser,oldAnswer];
const answer=row('new reply','assistant',4,{runId:'next',commandId:'c'});
const user=row('new user','user',3,{commandId:'c',text:'重复提问'});
const ids=rows=>Array.from(rows,row=>row.messageId);
function send() {
  return new DesktopOutgoingTurn('scope','device','session','tap',' 重复提问 ',[],previous,'previous');
}

test('a desktop continuation shows immediately, before preparation, a receipt or any remote rows',()=>{
  const turn=send();
  assert.deepEqual(ids(turn.forDisplay(previous)),['old user','old answer','pending:tap']);
  assert.equal(turn.forDisplay(previous).at(-1).text,'重复提问');
  assert.deepEqual(ids(previous),['old user','old answer']);
});

test('a reply may arrive before the command receipt or the desktop user row',()=>{
  const turn=send();
  let history=[...previous,answer];
  assert.deepEqual(ids(turn.forDisplay(history)),['old user','old answer','pending:tap','new reply']);
  turn.commandId='c';
  assert.deepEqual(ids(turn.forDisplay(history)),['old user','old answer','pending:tap','new reply']);
  turn.runId='next';
  history=[...previous,answer,user];
  assert.deepEqual(ids(turn.forDisplay(history)),['old user','old answer','new user','new reply']);
  assert.deepEqual(ids(history),['old user','old answer','new reply','new user']);
  assert.equal(turn.canRetire(history),false);
  assert.equal(turn.canRetire([...previous,user,answer]),true);
});

test('anonymous fragments wait for their user, previous run updates and older pages remain visible',()=>{
  const turn=send();
  turn.commandId='c';
  const earlier=row('old page','assistant',0);
  const oldTool=row('old tool','assistant',3,{runId:'previous'});
  const fragment=row('fragment','assistant',5);
  const history=[earlier,...previous,oldTool,fragment];
  assert.deepEqual(ids(turn.forDisplay(history)),['old page','old user','old answer','old tool','pending:tap']);
  const update=row('server user','user',4,{blocks:[{type:'text',text:'重复提问'}]});
  assert.deepEqual(ids(turn.forDisplay([...history.slice(0,-1),update,fragment])),
    ['old page','old user','old answer','old tool','server user','fragment']);
});

test('a concurrent user with the same text and a different command cannot acknowledge this send',()=>{
  const turn=send();
  turn.commandId='c';
  const other=row('other user','user',3,{text:'重复提问',commandId:'other'});
  const otherReply=row('other reply','assistant',4,{commandId:'other',runId:'other run'});
  assert.deepEqual(ids(turn.forDisplay([...previous,other,otherReply])),
    ['old user','old answer','other user','other reply','pending:tap']);
});

test('home creation preserves its bubble across session promotion and a reply-only first snapshot',()=>{
  const turn=new DesktopOutgoingTurn('s','device','','home','greet',[],[]);
  assert.deepEqual(ids(turn.forDisplay([])),['pending:home']);
  turn.commandId='c'; turn.session='real id'; turn.runId='next';
  assert.deepEqual(ids(turn.forDisplay([answer])),['pending:home','new reply']);
  assert.deepEqual(ids(turn.forDisplay([user,answer])),['new user','new reply']);
});

test('attachment-only input is replaced by the user directly preceding its correlated response',()=>{
  const file={id:'f',label:'photo.png',uri:'local',image:true};
  const turn=new DesktopOutgoingTurn('s','d','task','id','',[file],previous);
  turn.commandId='c';
  assert.deepEqual(turn.forDisplay(previous).at(-1).attachments,[file]);
  const attachment=row('file user','user',3,{blocks:[{type:'attachment',name:'photo.png'}]});
  assert.deepEqual(ids(turn.forDisplay([...previous,attachment,answer])),['old user','old answer','file user','new reply']);
});

import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const indexSource=readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
const method=name=>{
  const lines=indexSource.split('\n');
  const start=lines.findIndex(line=>new RegExp('^  private (async )?'+name+'\\(').test(line));
  assert.ok(start>=0,name);
  return lines.slice(start,lines.indexOf('  }',start+1)+1).join('\n');
};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject};};
function detailFixture() {
  const prep=deferred(),command=deferred(),saved=[],failures=[];
  const target={device:'pc',session:'session',run:'previous',version:'2',inputVersion:'1',status:'succeeded'};
  const device={deviceId:'pc'};
  const conn={}; let seq=0;
  const globals={analytics,InputVersionConflict,inputVersionCode,inputVersionReason,submittedInput,confirmedDraftIds,DesktopOutgoingTurn,AppStorage:{get:()=>conn},canContinue:()=>true,prepareText:()=>prep.promise,
    util:{generateRandomUUID:()=>String(++seq)},settingsRequest:()=>()=>command.promise,settingsConversation:{submitted(){},observe(){}},parseSend:JSON.parse,
    setTimeout,clearTimeout,SettingsRejected,inputAdvanced,inputRetryDelays,inputSendTimeout,ModelSelectionUnavailable:class extends Error {},
    commandErrorMessage:(_,reason)=>reason};
  const methods=['submitText','releaseSubmittedFiles','desktopDisplayMessages','submittedAttachmentIds','remoteTextEnabled','attachmentKey','leaveTextSend',
    'syncRejectedInput','retryInputSync','pauseInputSync','clearInputSync','resolveInputSync','refreshBeforeResend','cancelResend'];
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+methods.map(method).join('\n')+'\n}'),globals);
  const session={deviceId:'pc',id:'session',messages:[...previous]};
  Object.assign(view,{requestNotificationAccess(){this.requested=true},sendEpoch:1,currentId:'session',historyScope:'u',pageVisible:true,liveControl:target,attachments:[],draft:'重复提问',
    detailChoice:{},detailChanges:{notices:[]},current:()=>session,findDesktop:()=>device,pickerOnline:true,desktopLock:()=>false,
    draftDatabase:()=>({write:()=>{},savePending:(_,p)=>saved.push(p),finishPending:()=>saved.pop()}),tr:x=>x,
    getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>failures.push(message)})}),
    replaceDraft:text=>{view.draft=text},writeDraft:()=>{},cancelDraftSave:()=>{},scheduleLive:()=>{},queueTextCheck:()=>{}});
  return {view,session,prep,command,saved,failures};
}

async function conflictFixture(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  const {view,prep,failures}=detailFixture();
  view.inForeground=true;
  view.readLive=t.mock.fn();
  const done=view.submitText();
  prep.reject(new SettingsRejected(inputVersionReason,0,409));
  await done;
  assert.equal(view.inputSyncing,true);
  assert.equal(view.remoteTextEnabled(),true);
  assert.equal(view.draft,'重复提问');
  assert.deepEqual(failures,[]);
  const advance=async()=>{
    view.liveControl={...view.liveControl,inputVersion:'2'};
    view.resolveInputSync(view.liveControl);
    await Promise.resolve();
  };
  return {view,failures,advance};
}

test('a second tap and repeated snapshots cannot duplicate a send waiting for sync',async t=>{
  const {view,advance}=await conflictFixture(t);
  await view.submitText();
  await view.submitText();
  assert.equal(view.readLive.mock.callCount(),2);
  assert.equal(view.remoteTextEnabled(),false);
  view.submitText=t.mock.fn();
  view.resolveInputSync(view.liveControl);
  assert.equal(view.resendPending,true);
  await advance();
  await advance();
  assert.equal(view.submitText.mock.callCount(),1);
  assert.equal(view.remoteTextEnabled(),true);
});

test('sync retries stop, sending restarts them and late updates keep the timed-out draft',async t=>{
  const {view,advance,failures}=await conflictFixture(t);
  for (const delay of [1000,3000,6000,10000]) t.mock.timers.tick(delay);
  assert.equal(view.readLive.mock.callCount(),5);
  assert.equal(view.inputSyncPaused,true);
  await view.submitText();
  assert.equal(view.inputSyncPaused,false);
  view.submitText=t.mock.fn();
  t.mock.timers.tick(9999);
  assert.equal(view.resendPending,true);
  t.mock.timers.tick(1);
  assert.equal(view.remoteTextEnabled(),true);
  assert.deepEqual(failures,['消息未发送，草稿已保留，请稍后重试。']);
  await advance();
  assert.equal(view.submitText.mock.callCount(),0);
  assert.equal(view.draft,'重复提问');
});

test('an edit, attachment change, background or session switch cancels a waiting send',async t=>{
  const {view,advance}=await conflictFixture(t);
  const submit=view.submitText.bind(view);
  view.submitText=t.mock.fn();
  for (const change of [()=>{view.draft='新草稿';},()=>{view.attachments=[{id:'file'}];},
    ()=>view.pauseInputSync(),()=>{view.currentId='other';}]) {
    view.liveControl={...view.liveControl,inputVersion:'1'};
    view.syncRejectedInput(view.liveControl);
    await submit();
    assert.equal(view.resendPending,true);
    change();
    await advance();
    assert.equal(view.submitText.mock.callCount(),0);
  }
});

test('normal send entry displays before preparation, then survives an AI-only snapshot and applied receipt',async()=>{
  const {view,session,prep,command,saved}=detailFixture();
  const done=view.submitText();
  assert.equal(view.desktopDisplayMessages().at(-1).text,'重复提问');
  assert.equal(view.requested,true);
  assert.equal(saved.length,0);
  const pending={id:'c',body:'{}',draft:'重复提问',device:'pc',session:'session'};
  prep.resolve(pending);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(saved[0].baselineOrdinal,'2');
  session.messages.push(answer);
  assert.deepEqual(ids(view.desktopDisplayMessages()).slice(-2),['pending:1','new reply']);
  command.resolve(JSON.stringify({commandId:'c',status:'applied',runId:'next'}));await done;
  assert.equal(view.pendingText,undefined);
  assert.deepEqual(ids(view.desktopDisplayMessages()).slice(-2),['pending:1','new reply']);
  session.messages.push(user);
  assert.deepEqual(ids(view.desktopDisplayMessages()).slice(-2),['new user','new reply']);
  assert.equal(view.draft,'');
});

test('failed desktop preparation removes the local bubble and preserves the draft',async()=>{
  const {view,prep,failures}=detailFixture();
  const done=view.submitText();
  assert.equal(view.desktopDisplayMessages().length,3);
  prep.reject(new Error('准备失败'));await done;
  assert.deepEqual(ids(view.desktopDisplayMessages()),['old user','old answer']);
  assert.equal(view.draft,'重复提问');
  assert.deepEqual(failures,['准备失败']);
});

test('leaving during preparation restores only the original empty editor and ignores late callbacks',async()=>{
  for(const next of ['', '下一条']) {
    const {view,prep,saved}=detailFixture();
    const original=view.draft;
    Object.assign(view,{cancelLive(){},clearSnapshotRetry(){},readDraft:()=>original});
    const sending=view.submitText();
    assert.equal(view.draft,'');
    view.draft=next;
    view.leaveTextSend();
    assert.equal(view.draft,next || original);
    view.currentId='another';
    view.draft='other session';
    prep.resolve({id:'late',session:'session',device:'pc',draft:original});
    await sending;
    assert.equal(view.draft,'other session');
    assert.equal(saved.length,0);
  }
});

test('an uncertain receipt keeps the local user in its original account scope',async()=>{
  const {view,prep,command}=detailFixture();
  const done=view.submitText();
  prep.resolve({id:'c',body:'{}',draft:'重复提问',device:'pc',session:'session'});
  await new Promise(resolve=>setImmediate(resolve));
  command.reject(new Error('network'));await done;
  assert.equal(view.pendingText.id,'c');
  assert.deepEqual(ids(view.desktopDisplayMessages()).slice(-1),['pending:1']);
  view.historyScope='another user';
  assert.deepEqual(ids(view.desktopDisplayMessages()),['old user','old answer']);
});

test('a projected home session discovered in the catalog first retains its local bubble through promotion',()=>{
  const existing={id:'assigned',deviceId:'pc',messages:[answer]};
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+['openCreated','releaseSubmittedFiles','restoreOutgoing','desktopDisplayMessages'].map(method).join('\n')+'\n}'),{DesktopOutgoingTurn});
  const pending={id:'c',device:'pc',draft:'hello',session:''};
  Object.assign(view,{historyScope:'s',currentId:'',selectedDesktop:'pc',sessions:[existing],remoteIds:new Set(),draft:'hello',attachments:[],
    current:()=>view.sessions.find(s=>s.id===view.currentId),activeAgent:()=>undefined,findDesktop:()=>({name:'pc'}),
    draftDatabase:()=>({finishPending:()=>{}}),replaceDraft:text=>{view.draft=text},cancelDraftSave:()=>{},writeDraft:()=>{},
    selectSession:id=>{view.currentId=id}});
  view.restoreOutgoing(pending);
  assert.deepEqual(ids(view.desktopDisplayMessages()),['pending:c']);
  view.openCreated(pending,'assigned','next');
  assert.deepEqual(ids(view.desktopDisplayMessages()),['pending:c','new reply']);
  assert.deepEqual(ids(existing.messages),['new reply']);
  existing.messages=[user,answer];
  assert.deepEqual(ids(view.desktopDisplayMessages()),['new user','new reply']);
});

test('legacy persisted sends keep unrelated anonymous history visible during recovery',()=>{
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+['restoreOutgoing','desktopDisplayMessages'].map(method).join('\n')+'\n}'),{DesktopOutgoingTurn});
  const historical=row('old anonymous fragment','assistant',5);
  const session={id:'session',deviceId:'pc',messages:[...previous,historical]};
  Object.assign(view,{currentId:'session',historyScope:'s',attachments:[],current:()=>session});
  view.restoreOutgoing({id:'c',session:'session',device:'pc',draft:'重复提问'});
  assert.deepEqual(ids(view.desktopDisplayMessages()),['old user','old answer','old anonymous fragment','pending:c']);
  session.messages.push({...user,ordinal:'6'});
  assert.deepEqual(ids(view.desktopDisplayMessages()),['old user','old answer','old anonymous fragment','new user']);
});

test('the timeline binds the current source index if a previously hidden process row appears before an existing reply',async()=>{
  const {timelineParts}=await import('../entry/src/main/ets/model/ToolCalls.ts');
  const source=readFileSync(new URL('../entry/src/main/ets/components/ConversationTimeline.ets',import.meta.url),'utf8');
  const keyExpr=source.match(/\}, \(part: TimelinePart,index:number\) => (this\.sessionId[^\n]+)\)/)?.[1];
  assert.ok(keyExpr,'read the same key function used for each production timeline row');
  const key=runInNewContext('(function(part,index){return '+keyExpr+'})').bind({sessionId:'s'});
  const turn=send(); turn.commandId='c';
  const fragment=row('fragment','assistant',3,{blocks:[{type:'tool',toolCallId:'x'}]});
  const ai={...answer,blocks:[{type:'text',text:'answer'}]};
  const parts=messages=>timelineParts(turn.forDisplay(messages),[]);
  const before=parts([...previous,ai]);
  const after=parts([...previous,user,fragment,ai]);
  const first=before.findIndex(part=>part.key==='message:new reply:text:0');
  const next=after.findIndex(part=>part.key==='message:new reply:text:0');
  assert.ok(first>=0 && next>=0);
  assert.notEqual(before[first].source,after[next].source);
  assert.notEqual(key(before[first],first),key(after[next],next));
});

test('a pending turn clears its two images immediately and restores them alongside new edits on failure',async()=>{
  const {view,prep}=detailFixture();
  const photos=[{id:'first',image:true},{id:'second',image:true}];
  view.attachments=photos.slice();
  const send=view.submitText();
  assert.equal(view.draft,'');
  assert.deepEqual(view.desktopDisplayMessages().at(-1).attachments,photos);
  assert.deepEqual(view.submittedAttachmentIds(),['first','second']);
  view.attachments.push({id:'later',image:true});
  view.draft='下一条';
  prep.reject(new Error('准备失败'));
  await send;
  assert.equal(view.submittedAttachmentIds().length,0);
  assert.deepEqual(view.attachments.map(item=>item.id),['first','second','later']);
  assert.equal(view.draft,'下一条');
});

test('desktop continuation keeps rejected attachments and consumes only matching submitted IDs on confirmation',async()=>{
  for(const status of ['rejected','expired','reconciling','accepted','received','applied']) {
    const {view,prep,command}=detailFixture();
    const file={id:'old',uri:'cache://one',image:false,label:'report.pdf'};
    view.attachments=[file];
    const draft=view.draft;
    const send=view.submitText();
    view.attachments.push({...file,id:'new'});
    prep.resolve({id:'c',body:'{}',draft,session:view.currentId,device:'pc',attachmentIds:['old']});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(view.pendingText.id,'c');
    assert.deepEqual(view.submittedAttachmentIds(),['old']);
    command.resolve(JSON.stringify({commandId:'c',status,runId:'next'}));
    await send;
    const confirmed=['accepted','received','applied'].includes(status);
    assert.deepEqual(view.attachments.map(file=>file.id),confirmed?['new']:['old','new']);
  }
});
