import assert from 'node:assert/strict';
import test from 'node:test';
import {orderedDevices} from '../entry/src/main/ets/model/DeviceListOrder.ts';
import {canCreate} from '../entry/src/main/ets/model/RemoteContinue.ts';

const ready={deviceId:'ready',name:'Laptop',connectionStatus:'online',protocolVersion:1,remoteEnabled:true,
  capabilities:['session.create'],grant:{status:'active',permissions:['sessions:read','sessions:control']}};
const offline={...ready,deviceId:'history',connectionStatus:'offline'};
const unpaired={...ready,deviceId:'unpaired',grant:undefined};
const ids=(rows,display=new Map())=>orderedDevices(rows,display).map(d=>d.deviceId);

test('connection list prioritizes online computers and keeps stable order without changing selection inputs',()=>{
  const rows=Object.freeze([{...unpaired,deviceId:'locked',connectionStatus:'offline'},offline,unpaired,ready,
    {...ready,deviceId:'viewer',capabilities:['session.read']},{...ready,deviceId:'another',syncStatus:'syncing'}]);
  assert.deepEqual(ids(rows),['ready','another','viewer','unpaired','history','locked']);
  assert.equal(rows[0].deviceId,'locked');
  assert.equal(orderedDevices(rows,new Map())[0],ready);
});
test('only the current readable computer is pinned, even when offline',()=>{
  const rows=Object.freeze([offline,ready,unpaired,{...ready,deviceId:'another'}]);
  const order=selected=>orderedDevices(rows,new Map(),selected).map(d=>d.deviceId);
  assert.deepEqual(order('another'),['another','ready','unpaired','history']);
  assert.deepEqual(order('ready'),['ready','another','unpaired','history']);
  assert.deepEqual(order('history'),['history','ready','another','unpaired']);
  assert.deepEqual(order('unpaired'),order(''));
});
test('transient disconnect follows displayed presence without permitting sends',()=>{
  const rows=[unpaired,offline,ready];
  assert.deepEqual(ids(rows,new Map([['history','online']])),['ready','history','unpaired']);
  assert.equal(canCreate(offline),false);
  assert.deepEqual(ids(rows),['ready','unpaired','history']);
});
test('removed, blocked and unknown computers cannot jump ahead on stale online flags',()=>{
  const disabled=[{connection:{connectionState:'removed'}},{connectionBlockReason:'BLOCKED'},{remoteEnabled:false},
    {connectionBlockReason:'ONLINE_DESKTOP_LIMIT'},{connectionStatus:'unknown'}].map((row,i)=>({...ready,...row,deviceId:String(i)}));
  assert.deepEqual(ids([...disabled,unpaired,ready]),['ready','unpaired','0','1','2','3','4']);
});
