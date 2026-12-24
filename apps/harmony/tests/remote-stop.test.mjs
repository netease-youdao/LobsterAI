import assert from 'node:assert/strict';
import test from 'node:test';
import {canStop,stopRun,stopReceipt,UnknownStopRun} from '../entry/src/main/ets/model/RemoteStop.ts';
const t={session:'s/1',device:'d',run:'r',version:'17',status:'running'};
const d={deviceId:'d',connectionStatus:'online',remoteEnabled:true,capabilities:['run.cancel'],grant:{status:'active',permissions:['sessions:control']}};
const receipt={commandId:'c',sessionId:'s/1',runId:'r',status:'accepted',statusVersion:'1'};
const caps={capabilities:['history_independent_cancel_v1'],serverTime:'2026-12-09T05:00:00Z'};
test('stop requires the selected online device, active control permission and an eligible run',()=>{
  assert.ok(canStop(t,d));
  const waiting={...t,status:'waiting_local'};
  assert.equal(canStop(waiting,d),false);
  assert.equal(canStop(waiting,d,'other'),false);
  assert.equal(canStop(waiting,d,t.run),true);
  for(const status of ['starting','cancelling','succeeded','waiting_user'])assert.ok(!canStop({...t,status},d));
  for(const device of [{...d,grant:{status:'active',permissions:['sessions:read']}},{...d,deviceId:'other'},{...d,connectionStatus:'offline'}])assert.ok(!canStop(t,device));
});
test('unknown run retries use identical command, expiry and negotiated protocol',async()=>{
  let now=0;const posts=[];
  const request=async(path,body)=>{
    if(!body)return JSON.stringify(caps);
    posts.push([path,body]); if(posts.length<3)throw new UnknownStopRun();
    return JSON.stringify(receipt);
  };
  assert.equal((await stopRun(request,t,'c',()=>true,()=>now,async ms=>{now+=ms})).status,'accepted');
  assert.equal(now,1500);assert.equal(posts.length,3);assert.deepEqual(posts[2],posts[0]);
  assert.equal(posts[0][0],'/api/remote/v4/sessions/s%2F1/run-cancellations');
  assert.deepEqual(JSON.parse(posts[0][1]),{commandId:'c',deviceId:'d',runId:'r',expectedControlVersion:'17',expiresAt:'2026-12-09T05:00:30.000Z'});
});
test('legacy protocol reconciles lost acknowledgement through GET without resubmitting',async()=>{
  const calls=[];
  await stopRun(async(path,body)=>{
    calls.push(path);
    if(path.endsWith('/capabilities'))return JSON.stringify({...caps,capabilities:[]});
    if(body){assert.equal(JSON.parse(body).payload.runId,'r');throw Error('timeout');}
    return JSON.stringify(receipt);
  },t,'c',()=>true,()=>0,async()=>{});
  assert.deepEqual(calls,['/api/remote/v1/capabilities','/api/remote/v1/commands','/api/remote/v1/commands/c']);
});
test('connection changes stop retries and receipts from another run are rejected',async()=>{
  let active=true,posts=0;
  await assert.rejects(stopRun(async(path,body)=>{
    if(!body)return JSON.stringify(caps);
    posts++;throw new UnknownStopRun();
  },t,'c',()=>active,()=>0,async()=>{active=false}),/状态已更新/);
  assert.equal(posts,1);
  for(const invalid of [{runId:'other'},{commandId:'other'},{sessionId:'other'},{statusVersion:''}])
    assert.throws(()=>stopReceipt(JSON.stringify({...receipt,...invalid}),t,'c'),/回执不匹配/);
});
