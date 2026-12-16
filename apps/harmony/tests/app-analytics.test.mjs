import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {AppAnalytics} from '../entry/src/main/ets/model/AppAnalytics.ts';
import {RLogReporter} from '../entry/src/main/ets/model/RLogReporter.ts';
import {validRLogEvent} from '../entry/src/main/ets/model/RLogEvent.ts';

function fixture(allow=true) {
  const client=new AppAnalytics(), events=[], gates=[];
  const state={allow,now:20,owner:'',ids:0};
  const session={
    id(){state.ids++;return randomUUID();},allowed:()=>state.allow,elapsed:()=>state.now,
    fields:()=>({user_id:state.owner}),select(owner){state.owner=owner;},invalidate(){},pause(){},refresh(){}
  };
  const sink={track(event){events.push(event);},configure(...args){gates.push(args);},close(){}};
  client.install(session,sink);
  return {client,state,events,gates,session,sink};
}
test('public build and disabled installations create no identifiers or events',()=>{
  const bare=new AppAnalytics();
  bare.active(true);bare.begin('auth_action').loginSucceeded();bare.close();
  const {client,state,events}=fixture(false);
  client.selectUser('user');client.active(true);
  const op=client.begin('auth_action');
  client.page('home');client.permissionChanged(true);
  assert.equal(state.ids,0);
  state.allow=true;client.permissionChanged(true);op.success();
  assert.deepEqual(events.map(e=>e.action),['app_started']);
});
test('startup waits for account restore and rejects a late stale account read',()=>{
  const {client,events}=fixture();
  client.active(true);assert.equal(events.length,0);
  client.selectUser('new');client.restoreUser('old');client.selectUser('new');
  client.page('new_task');client.page('new_task');client.page('profile');
  client.setting('language','en','en');client.setting('language','en','zh');
  assert.deepEqual(events.map(e=>e.action),['app_started','navigation','navigation','setting_changed']);
  assert.equal(events[2].fields.entry,'new_task');
  assert.ok(events.every(e=>e.context.user_id==='new' && validRLogEvent(e)));
});
test('foreground time excludes the background interval, background callback failures cannot leave delivery enabled',()=>{
  const {client,state,events,gates,session}=fixture();
  client.active(true);client.restoreUser('');
  session.pause=()=>{throw Error();};
  state.now+=30000;client.active(false);client.active(false);
  assert.deepEqual(gates.at(-1).slice(0,2),[true,false]);
  state.now+=60000;client.active(true);client.active(true);state.now+=250;client.active(false);
  assert.deepEqual(events.slice(1).map(e=>[e.fields.operation,e.fields.duration_ms]),
    [['background','30000'],['foreground',undefined],['background','250']]);
});
test('login uses the restored user, prior actions retain their original context and end only once',()=>{
  const {client,state,events}=fixture();
  client.restoreUser('');
  const before=client.begin('history_action',{operation:'delete'});
  const login=client.begin('auth_action',{operation:'login'});
  state.now+=10;client.selectUser('confirmed');login.loginSucceeded();login.failure();
  before.success();before.success();
  assert.deepEqual(events.slice(-2).map(e=>e.context.user_id),['confirmed','']);
  assert.equal(events.at(-1).fields.operation_id,events[1].fields.operation_id);
  assert.equal(events.at(-1).fields.duration_ms,'10');
  assert.equal(events.length,5);
});
test('revoke and re-enable or reinstall leaves all outstanding operations invalid',()=>{
  const {client,events,gates,session,sink}=fixture();
  client.active(true);
  const old=client.begin('file_action');client.permissionChanged(false);
  assert.deepEqual(gates.at(-1).slice(0,2),[false,true]);
  client.permissionChanged(true);old.success();
  const second=client.begin('input_submit');client.install(session,sink);
  second.failure();client.restoreUser('');client.close();
  assert.deepEqual(events.map(e=>e.action),['file_action','input_submit','app_started']);
});
test('resuming after a preferences error never restarts queued work',()=>{
  const {client,session,gates,events}=fixture();
  client.active(true);client.active(false);
  session.allowed=()=>{throw Error('unavailable');};
  client.active(true);client.record('search_action');
  assert.deepEqual(gates.at(-1).slice(0,2),[false,true]);
  assert.equal(events.length,1);
});
test('only bounded outcome values are stored, with no error message or unknown status',()=>{
  const {client,events}=fixture();
  for (const name of ['TimeoutError','NetworkError','AbortError','secret']) {
    client.begin('file_action').failure(Object.assign(Error('secret'),{name}));
  }
  client.begin('remote_command').command('secret');
  assert.deepEqual(events.filter(e=>e.fields.stage==='end').map(e=>e.fields.reason_code),['timeout','network','cancelled','failed',undefined]);
  assert.equal(JSON.stringify(events).includes('secret'),false);
  assert.ok(events.every(validRLogEvent));
});
test('revocation cancels the actual reporter transport and clears the pending queue',async()=>{
  const {client,session}=fixture();
  let resolve,start,allowed,requests=0;
  const opened=new Promise(r=>{start=r;});
  const reporter=new RLogReporter({
    send(url,permitted){requests++;allowed=permitted;start();return new Promise(r=>{resolve=r;});},
    cancel(){resolve?.({status:503});}
  },async()=>({uuid:randomUUID(),firstChannel:'official'}),'official');
  client.install(session,reporter);client.active(true);client.restoreUser('');
  client.page('profile');await opened;
  assert.equal(reporter.pendingCount(),2);
  client.permissionChanged(false);
  assert.equal(allowed(),false);
  client.permissionChanged(true);
  await new Promise(r=>setImmediate(r));
  assert.equal(reporter.pendingCount(),0);assert.equal(requests,1);
  client.close();
});
