import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {mobileSetupCode} from '../entry/src/main/ets/model/DeviceSetupGuide.ts';
import {discoveryRead,seedDiscovery} from '../entry/src/main/ets/model/RemoteDiscovery.ts';
import {loadAgentDirectory} from '../entry/src/main/ets/model/AgentCatalog.ts';
import {readDesktopCatalog} from '../entry/src/main/ets/model/RemoteDesktopPages.ts';

const path='/api/remote/v1/capabilities';
const doc=JSON.stringify({features:{textInput:true},capabilities:['session_agent_v1','agent_catalog_v1','agent_selection_v1']});
test('home, device and agent discovery share one capability read, other resources remain independent',async()=>{
  const calls=[],conn={};
  let resolve;
  const get=async url=>{
    calls.push(url);
    if(url===path)return new Promise(r=>{resolve=r;});
    if(url.startsWith('/api/remote/v1/devices?'))return '{"items":[]}';
    if(url.endsWith('/agents'))return '{"items":[],"syncStatus":"ready"}';
    throw Error(url);
  };
  const screen=discoveryRead(conn,get)(path);
  const devices=readDesktopCatalog(get,()=>'',()=>false,discoveryRead(conn,get));
  const agents=loadAgentDirectory(discoveryRead(conn,get),'d');
  resolve(doc);
  assert.equal(await screen,doc);
  assert.equal((await agents).syncStatus,'ready');
  assert.deepEqual((await devices).items,[]);
  await loadAgentDirectory(discoveryRead(conn,get),'d');
  assert.equal(calls.filter(v=>v===path).length,1);
  assert.equal(calls.filter(v=>v.endsWith('/agents')).length,2);
});
test('new binding, explicit refresh, expiry and clock rollback never reuse prior permissions',async ctx=>{
  let n=0;
  const next=async()=>JSON.stringify({n:++n});
  ctx.mock.timers.enable({apis:['Date'],now:5000});
  const conn={owner:'one'},read=discoveryRead(conn,next);
  assert.equal(await read(path),'{"n":1}');
  assert.equal(await discoveryRead({...conn},next)(path),'{"n":2}');
  assert.equal(await read(path),'{"n":1}');
  assert.equal(await discoveryRead(conn,next,true)(path),'{"n":3}');
  ctx.mock.timers.tick(3000);
  assert.equal(await read(path),'{"n":4}');
  ctx.mock.timers.setTime(4999);
  assert.equal(await read(path),'{"n":5}');
});
test('a failed, empty or malformed capability read is retryable immediately',async()=>{
  for(const result of [null,'','[]','null']){
    const conn={};
    await assert.rejects(discoveryRead(conn,async()=>{if(result===null)throw Error('network');return result;})(path));
    assert.equal(await discoveryRead(conn,async()=>doc)(path),doc);
  }
});

test('registration seeds only the startup fields, including nested allowlists',async()=>{
  const conn={};
  const wanted={
    capabilities:[...JSON.parse(doc).capabilities,'same_account_access','session_delete_v1','task_credits_v1'],
    projectionVersions:[4,5,6],features:{textInput:true,sessionControl:false,artifactDownload:true},
    sessionDeletion:{available:false},deviceConnectionPolicy:{version:2},mobileConnectionPolicy:{managementAvailable:true},
    limits:{reconcileIntervalSeconds:45}
  };
  const raw={...wanted,enabled:true,protocolVersions:[1],syncTarget:{dataSpaceId:'secret',dataGeneration:'1'},
    headers:{Authorization:'Bearer secret'},accessToken:'secret',deviceKey:'secret'};
  for(const field of ['features','sessionDeletion','deviceConnectionPolicy','mobileConnectionPolicy','limits']){
    raw[field]={...wanted[field],token:'secret',syncTarget:{id:'secret'},Authorization:'secret'};
  }
  seedDiscovery(conn,JSON.stringify(raw));
  const calls=[];
  const get=async url=>{
    calls.push(url);
    if(url.startsWith('/api/remote/v1/devices?'))return '{"items":[]}';
    if(url.endsWith('/agents'))return '{"items":[],"syncStatus":"ready"}';
    if(url.endsWith('/device-connections'))return '{"observedAt":"now","quota":{},"connections":[],"presenceAvailable":true}';
    throw Error(url);
  };
  const read=discoveryRead(conn,get);
  const seeded=await read(path);
  assert.deepEqual(JSON.parse(seeded),wanted);
  assert.doesNotMatch(seeded,/secret|syncTarget|Authorization|token/);
  assert.equal((await loadAgentDirectory(read,'d')).syncStatus,'ready');
  assert.equal((await readDesktopCatalog(get,()=>'',()=>false,read)).presenceAvailable,true);
  assert.deepEqual(calls,['/api/remote/v1/devices/d/agents','/api/remote/v1/devices?kind=desktop&limit=100','/api/remote/v2/device-connections']);
});

test('a seed lasts 30 seconds without sliding and cannot cross identical-looking bindings',async ctx=>{
  ctx.mock.timers.enable({apis:['Date'],now:5000});
  const conn={owner:'same',origin:'same'},other={...conn};
  const network=JSON.stringify({capabilities:['session_delete_v1']});
  let n=0;
  const get=async()=>{n++;return network;};
  const read=discoveryRead(conn,get);
  seedDiscovery(conn,doc);
  assert.equal(await discoveryRead(other,get)(path),network);
  ctx.mock.timers.tick(29999);
  assert.deepEqual(JSON.parse(await read(path)),JSON.parse(doc));
  assert.equal(n,1);
  ctx.mock.timers.tick(1);
  assert.equal(await read(path),network);
  assert.equal(n,2);
  ctx.mock.timers.tick(3000);
  assert.equal(await read(path),network);
  assert.equal(n,3);
  seedDiscovery(conn,doc);
  ctx.mock.timers.setTime(4999);
  assert.equal(await read(path),network);
  assert.equal(n,4);
});

test('explicit refresh supersedes a seed and a late seed cannot displace a pending refresh',async()=>{
  const conn={};
  const gate=Promise.withResolvers();
  const next='{"capabilities":["session_delete_v1"]}';
  const read=discoveryRead(conn,async()=>assert.fail('duplicate request'));
  seedDiscovery(conn,doc);
  let calls=0;
  const refreshing=discoveryRead(conn,()=>{calls++;return gate.promise;},true)(path);
  assert.equal(calls,1);
  seedDiscovery(conn,doc);
  seedDiscovery(conn,'not JSON');
  assert.equal(read(path),refreshing);
  gate.resolve(next);
  assert.equal(await refreshing,next);
  assert.equal(await read(path),next);
});

test('failed forced refresh discards the seed and pending result even on synchronous exceptions',async()=>{
  for(const fail of [()=>{throw Error('network');},async()=>{throw Error('network');},async()=>'not JSON',async()=>'null']){
    const conn={};
    seedDiscovery(conn,doc);
    await assert.rejects(discoveryRead(conn,fail,true)(path));
    let calls=0;
    assert.equal(await discoveryRead(conn,async()=>{calls++;return doc;})(path),doc);
    assert.equal(calls,1);
  }
});

test('malformed seeds cannot grant permissions or keep an earlier seed alive',async()=>{
  const invalid=['','{','null','false','[]','{}',...[
    {capabilities:null},{capabilities:'session_delete_v1'},{capabilities:[]},{capabilities:['']},
    {capabilities:['ok',{}]},{capabilities:['Bearer credential']},{features:[]},{features:null},
    {features:{textInput:'true'}},{features:{sessionControl:1}},{features:{artifactDownload:{}}},
    {projectionVersions:[4,'6']},{projectionVersions:[-1]},{projectionVersions:[]},{projectionVersions:'4'},
    {limits:null},{limits:[]},{limits:{reconcileIntervalSeconds:'60'}},{limits:{reconcileIntervalSeconds:-1}},
    {sessionDeletion:null},{sessionDeletion:{available:'true'}},{deviceConnectionPolicy:{version:'2'}},
    {deviceConnectionPolicy:{version:0}},{mobileConnectionPolicy:null},{mobileConnectionPolicy:[]},
    {mobileConnectionPolicy:{managementAvailable:'true'}},{mobileConnectionPolicy:{managementAvailable:1}}
  ].map(overrides=>JSON.stringify({...JSON.parse(doc),...overrides}))];
  for(const raw of invalid){
    const conn={};
    seedDiscovery(conn,doc);
    seedDiscovery(conn,raw);
    let calls=0;
    await discoveryRead(conn,async()=>{calls++;return doc;})(path);
    assert.equal(calls,1,raw);
  }
});

const deviceSource=readFileSync(new URL('../entry/src/main/ets/components/DeviceSetup.ets',import.meta.url),'utf8');
const readCode=stripTypeScriptTypes('new class {\n'+deviceSource.slice(
  deviceSource.indexOf('  private async readMobileIdentity()'),deviceSource.indexOf('  private mobileLabel('))+'}');
const mobilePath='/api/remote/v1/mobile-connections?limit=50';
const enabled={capabilities:['mobile_connection_management_v1'],mobileConnectionPolicy:{managementAvailable:true}};
function phone(getCapabilities) {
  const conn={owner:'owner',origin:'service',mobileShortLabel:'ABCDEF'};
  const calls=[];
  const view=runInNewContext(readCode,{discoveryRead,mobileSetupCode,desktopConnection:()=>conn,
    historyRequest:()=>async url=>{calls.push(url);return getCapabilities();},
    settingsRequest:()=>async url=>{
      calls.push(url);
      return JSON.stringify({currentDevice:{shortLabel:'ABCDEF',registeredName:'Phone'}});
    }});
  view.identityEpoch=0;
  return {conn,calls,view};
}

test('device identity lookup joins in-flight capability discovery and only reads the authorized phone',async()=>{
  let finish;
  const {conn,calls,view}=phone(()=>new Promise(resolve=>{finish=resolve;}));
  const pending=view.readMobileIdentity();
  const other=discoveryRead(conn,async()=>{throw Error('duplicate request')})(path);
  finish(JSON.stringify(enabled));
  await Promise.all([pending,other]);
  assert.deepEqual(calls,[path,mobilePath]);
  assert.equal(view.mobileIdentity.registeredName,'Phone');
});

test('startup policy allows identity lookup without another capabilities request',async()=>{
  const {conn,calls,view}=phone(()=>{throw Error('unexpected GET')});
  seedDiscovery(conn,JSON.stringify(enabled));
  await view.readMobileIdentity();
  assert.deepEqual(calls,[mobilePath]);
});

test('device identity lookup requires both an advertised capability and explicit management permission',async()=>{
  for(const caps of [{capabilities:enabled.capabilities},{...enabled,capabilities:[]},
    {...enabled,capabilities:'mobile_connection_management_v1'},...['true',false,1,null].map(value=>({
      ...enabled,mobileConnectionPolicy:{managementAvailable:value}}))]){
    const {calls,view}=phone(()=>JSON.stringify(caps));
    await view.readMobileIdentity();
    assert.deepEqual(calls,[path]);
    assert.equal(view.mobileIdentity,undefined);
  }
});

test('dismissing device setup cancels its identity lookup without invalidating shared discovery',async()=>{
  let finish;
  const {conn,calls,view}=phone(()=>new Promise(resolve=>{finish=resolve;}));
  const pending=view.readMobileIdentity();
  view.identityEpoch++;
  finish(JSON.stringify(enabled));
  await pending;
  await discoveryRead(conn,async()=>{throw Error('cache lost')})(path);
  assert.deepEqual(calls,[path]);
  assert.equal(view.mobileIdentity,undefined);
});
