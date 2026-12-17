import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as idle} from 'node:timers/promises';
import {RemoteSessionReadSync} from '../entry/src/main/ets/model/RemoteSessionReadSync.ts';
import {SettingsRejected} from '../entry/src/main/ets/model/AgentSettings.ts';
import {readReceipt,receiveRead,sameReadReceipt} from '../entry/src/main/ets/model/SessionUnread.ts';

const entry=(session,device='pc',run='r',unread=true)=>({device,session,run,terminal:'done',unread,pendingRead:!unread});
const pending=session=>entry(session,'pc','r',false);
const accepted={accepted:true};
function setup(rows,answer,delays=[0]) {
  const calls=[],applied=[],map=new Map(rows.map(row=>[row.session,row]));
  const sync=new RemoteSessionReadSync(async(path,body)=>{
    const request=JSON.parse(body);
    calls.push({path,...request});
    return JSON.stringify(await answer(request,calls.length));
  },()=>map,id=>map.get(id),receipts=>{
    applied.push(...receipts);
    for(const receipt of receipts) {
      const old=map.get(receipt.sessionId);
      if(sameReadReceipt(readReceipt(old),receipt))map.set(old.session,receiveRead(old)??old);
    }
  },delays);
  return {map,sync,calls,applied};
}

test('serialized uploads deduplicate concurrent flushes and back off without blocking other sessions',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {sync,calls,map}=setup([pending('a'),pending('b')],(_,n)=>n===2||n===6?accepted:{accepted:false,retryable:true},[2000,8000,30000]);
  sync.flush();sync.flush();await idle();
  assert.deepEqual(calls,[{path:'/api/remote/v1/sessions/a/read',runId:'r'},{path:'/api/remote/v1/sessions/b/read',runId:'r'}]);
  assert.equal(map.get('b').pendingRead,false);
  for(const delay of [2000,8000,30000]) {
    const n=calls.length;
    t.mock.timers.tick(delay-1);await idle();assert.equal(calls.length,n);
    t.mock.timers.tick(1);await idle();assert.equal(calls.length,n+1);
  }
  t.mock.timers.tick(60000);await idle();
  assert.equal(calls.length,5);assert.equal(map.get('a').pendingRead,true);
  sync.flush();await idle();
  assert.equal(map.get('a').pendingRead,false);
});

test('terminal denials stop uploads while missing booleans and transient errors remain pending',async()=>{
  const answers=[{accepted:false,retryable:false},403,410,47002,401,500,{accepted:'true'},{retryable:false}];
  const {sync,map}=setup(answers.map((_,i)=>pending(String(i))),(_,n)=>{
    const answer=answers[n-1];
    if(typeof answer==='number')throw new SettingsRejected('denied',answer===47002?answer:0,answer===47002?400:answer);
    return answer;
  },[]);
  sync.flush();await idle();
  assert.deepEqual([...map.values()].map(row=>row.pendingRead),[false,false,false,false,true,true,true,true]);
});

test('switching identity or replacing a run cancels stale writes and queued work',async()=>{
  for(const replace of [true,false]){
    const gate=Promise.withResolvers();
    const {sync,calls,map,applied}=setup([pending('a'),pending('b')],()=>gate.promise);
    sync.flush();await idle();assert.equal(calls.length,1);
    if(replace){ map.set('a',entry('a','pc','new'));map.delete('b'); }
    else sync.cancel();
    gate.resolve(accepted);await idle();
    assert.equal(calls.length,1);assert.deepEqual(applied,[]);
  }
});

test('reconnect batches 100 per computer, excluding failed, invalid, stale and unsolicited markers',async()=>{
  const rows=Array.from({length:201},(_,i)=>entry('s'+i));
  rows.push(entry('bad id'),entry('other','bad!'),entry('b','pc2'),{...entry('err'),terminal:'failed'});
  const {sync,calls,applied}=setup(rows,({sessionIds})=>({items:[
    null,{deviceId:'wrong',sessionId:sessionIds[0],runId:'r'},{sessionId:sessionIds[0],runId:'old'},
    {sessionId:'outside',runId:'r'},...sessionIds.map(sessionId=>({sessionId,runId:'r'}))
  ]}));
  sync.reconcile();await idle();
  assert.ok(calls.every(c=>c.path==='/api/remote/v1/session-reads/query'));
  assert.deepEqual(calls.map(c=>[c.deviceId,c.sessionIds.length]),[['pc',100],['pc',100],['pc',1],['pc2',1]]);
  assert.equal(applied.length,202);
});

test('reconciliation while a query is pending checks the latest run and coalesces queued details',async()=>{
  const gate=Promise.withResolvers();
  const {sync,calls,map}=setup([entry('a'),entry('b')],(_,n)=>n===1?gate.promise:{items:[]});
  sync.reconcile([readReceipt(map.get('a'))]);
  sync.reconcile([readReceipt(map.get('b'))]);sync.reconcile();
  map.set('a',entry('a','pc','new'));map.delete('b');
  gate.resolve({items:[{sessionId:'a',runId:'r'}]});await idle();
  assert.equal(map.get('a').unread,true);
  assert.deepEqual(calls.map(c=>c.sessionIds),[['a'],['a']]);
  const late=entry('late');map.set('late',late);
  sync.reconcile([readReceipt(late),readReceipt(late)]);await idle();
  assert.deepEqual(calls.at(-1).sessionIds,['late']);
});

test('a malformed query is retried once, cancellation interrupts backoff and access denied is final',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const mode of ['cancel','retry','denied']){
    const {sync,calls}=setup([entry('a')],()=>{
      if(mode==='denied')throw new SettingsRejected('denied',0,403);
      return {items:'bad'};
    },[2000]);
    sync.reconcile();await idle();
    if(mode==='cancel')sync.cancel();
    t.mock.timers.tick(2000);await idle();t.mock.timers.tick(4000);await idle();
    assert.equal(calls.length,mode==='retry'?2:1);
  }
});
