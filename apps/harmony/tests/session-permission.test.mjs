import assert from 'node:assert/strict';
import test from 'node:test';
import {changePermission,permissionAvailable} from '../entry/src/main/ets/model/SessionPermission.ts';

const target={session:'s',device:'d',version:'7',permissionPreset:'workspace-write'};
const capabilities=['session.permission_preset'];
const server={capabilities,features:{sessionControl:true},serverTime:'2026-12-17T01:00:00Z'};
const device={capabilities,deviceId:'d',protocolVersion:1,remoteEnabled:true,connectionStatus:'online',
  grant:{status:'active',permissions:['sessions:control']}};
test('permission changes require both capabilities and an active grant',()=>{
  assert.ok(permissionAvailable(target,device,server));
  assert.ok(!permissionAvailable(target,device,{...server,capabilities:[]}));
  for (const patch of [{capabilities:[]},{connectionStatus:'offline'},{grant:undefined}]) {
    assert.ok(!permissionAvailable(target,{...device,...patch},server));
  }
});
test('session change waits for applied receipt and does not bind a run',async()=>{
  const calls=[];
  const request=async(path,body)=>{
    calls.push(path);
    if (path.endsWith('/capabilities')) return JSON.stringify(server);
    if (body) assert.deepEqual(JSON.parse(body),{type:'set_permission_preset',commandId:'c',deviceId:'d',
      sessionId:'s',expectedControlVersion:'7',payload:{permissionPreset:'read-only'},expiresAt:'2026-12-17T01:00:30.000Z'});
    return JSON.stringify({commandId:'c',sessionId:'s',status:body?'accepted':'applied'});
  };
  assert.ok(await changePermission(request,target,device,'read-only','c',()=>true,async()=>{}));
  assert.equal(calls.at(-1),'/api/remote/v1/commands/c');
  assert.equal(calls.length,3);
});
