import assert from 'node:assert/strict';
import test from 'node:test';
import {desktopPermissionDefault,changePermission,permissionAvailable,reflectsPermissionChange} from '../entry/src/main/ets/model/SessionPermission.ts';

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

test('only a newer matching session snapshot resolves a permission change',()=>{
  const updated={...target,version:'8',permissionPreset:'read-only'};
  for (const patch of [{version:'7'},{version:'6'},{device:'other'},{session:'other'},{permissionPreset:'workspace-write'}]) {
    assert.equal(reflectsPermissionChange({...updated,...patch},target,'read-only'),false);
  }
  assert.equal(reflectsPermissionChange(updated,target,'read-only'),true);
  assert.equal(reflectsPermissionChange({...updated,version:'10000000000000001'},
    {...target,version:'10000000000000000'},'read-only'),true);
});

test('expired permission change reports timeout without resubmission',async()=>{
  let writes=0,expired=0;
  const request=async(path,body)=>{
    if(path.endsWith('/capabilities'))return JSON.stringify(server);
    if(body) writes++;
    return JSON.stringify({commandId:'c',sessionId:'s',status:body?'accepted':'expired'});
  };
  assert.equal(await changePermission(request,target,device,'read-only','c',()=>true,async()=>{},()=>{expired++;}),false);
  assert.equal(writes,1);
  assert.equal(expired,1);
});

test('desktop permission requires one recognized marker',()=>{
  for (const preset of ['read-only','workspace-write','danger-full-access']) {
    assert.equal(desktopPermissionDefault(['session.create','permission.default.'+preset]),preset);
  }
  assert.equal(desktopPermissionDefault([]),'');
  assert.equal(desktopPermissionDefault(['permission.default.unknown']),'');
  assert.equal(desktopPermissionDefault(['permission.default.read-only','permission.default.danger-full-access']),'');
});
