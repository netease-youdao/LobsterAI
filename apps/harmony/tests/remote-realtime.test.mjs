import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteHint, readReceipt } from '../entry/src/main/ets/model/RemoteRealtime.ts';

test('receipt events use only top-level valid IDs, query items may inherit their requested device',()=>{
  const type='session.read.changed';
  const receipt={deviceId:'PC_9',sessionId:'session-7',runId:'r'.repeat(64)};
  assert.deepEqual(remoteHint({type,...receipt,data:{runId:'other'}}),{type,receipt});
  assert.equal(remoteHint({type,data:receipt}),undefined);
  assert.deepEqual(readReceipt({...receipt,deviceId:undefined},receipt.deviceId),receipt);
  assert.equal(readReceipt(receipt,'other'),undefined);
  for(const field of Object.keys(receipt)) for(const value of [null,undefined,'',' ','bad/ID','r'.repeat(65),2,{},[]]){
    assert.equal(remoteHint({type,...receipt,[field]:value}),undefined);
  }
});

test('session artifact changes retain the scope needed to refresh an open file sheet', () => {
  for (const event of [{eventType:'artifact.changed'}, {event:{type:'artifact.changed'}}]) {
    const hint = remoteHint({type:'session.event',data:{sessionId:'a',deviceId:'b',...event}});
    assert.deepEqual(hint,{type:'artifact.changed',sessionId:'a',deviceId:'b',resource:undefined});
  }
});

test('session deletion is scoped even when the server sends a malformed frame', () => {
  for (const code of ['SESSION_DELETED',47010]) {
    assert.equal(remoteHint({type:'resync.required',code,sessionId:'id'}).type,'session.deleted');
    for (const sessionId of ['', undefined, {}, ' ']) {
      assert.equal(remoteHint({type:'resync.required',code,sessionId}),undefined);
    }
  }
});

test('access invalidation and catalog resources keep their original scope', () => {
  assert.equal(remoteHint({type:'resync.required',code:47002,deviceId:'a'}).deviceId,'a');
  assert.equal(remoteHint({type:'resync.required',code:'ACCESS_REVOKED'}).type,'access.revoked');
  assert.equal(remoteHint({type:'catalog.changed',data:{resource:'models'}}).resource,'models');
  for (const frame of [null,{type:'unknown'},{type:'session.event',data:'invalid'}])
    assert.equal(remoteHint(frame),undefined);
});

test('resync scopes survive supplemental data and cannot widen a session revocation to the entire account',()=>{
  const revoke=remoteHint({type:'resync.required',code:47002,sessionId:'s',deviceId:'d',data:{reason:'revoked'}});
  assert.equal(revoke.type,'access.revoked');assert.equal(revoke.sessionId,'s');assert.equal(revoke.deviceId,'d');
  const remove=remoteHint({type:'resync.required',code:47010,sessionId:'s',data:{sessionId:'other'}});
  assert.equal(remove.sessionId,'s');
  assert.equal(remoteHint({type:'resync.required',code:47002,sessionId:42,data:{}}),undefined);
});
