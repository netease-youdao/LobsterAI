import {RemoteCatalogRequestGate,SnapshotRateLimit} from '../entry/src/main/ets/model/RemoteReadRetry.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {HistoryBaselineRequired} from '../entry/src/main/ets/model/RemoteHistory.ts';
import {SettingsRejected} from '../entry/src/main/ets/model/AgentSettings.ts';
import {personalProfilePath,teamProfilePath} from '../entry/src/main/ets/model/Workspace.ts';
const code=['RemoteJsonRequest','AgentSettingsRequest','RemoteHistoryRequest','RemoteSessionReads'].map(file=>
  readFileSync(new URL('../entry/src/main/ets/model/'+file+'.ets',import.meta.url),'utf8')
    .replace(/^import .*?;$/gm,'').replace(/^export /gm,'')).join('\n');
const program=stripTypeScriptTypes(code+'\n({historyRequest,settingsRequest,sessionReadPost})');
function fixture(...responses){
 const conn={owner:'device',accountOwner:'owner',origin:'prod',headers:{Authorization:'Bearer first',
   'X-Remote-Device-Credential':'device.secret','X-Remote-Projection-Version':'5'}};
 const s={requests:[],now:0,closed:0,rotations:[],remoteInputConnection:conn,businessConnection:{owner:'owner',origin:'prod'},live:true};
 const api=runInNewContext(program,{personalProfilePath,teamProfilePath,SettingsRejected,RemoteCatalogRequestGate,SnapshotRateLimit,
   systemDateTime:{getUptime:()=>s.now,TimeType:{STARTUP:1}},setTimeout:(fn,ms)=>{s.now+=ms;fn();},HistoryBaselineRequired,AppStorage:{get:k=>s[k]},
   accountService:{refreshBusinessAuthorization:async(owner,origin,rejected)=>{
     assert.deepEqual([owner,origin],['owner','prod']);
     s.rotations.push(rejected);
     s.during?.();
     if(s.noToken)return '';
     return conn.headers.Authorization='Bearer second';
   }},
   businessAuthorizationExpiring:token=>s.expiring && token==='Bearer first',
   sameBusinessIdentity:()=>!s.changed,
   feedbackDiagnostics:{record(){}},retireChangedTarget(){},
   http:{RequestMethod:{GET:'GET',POST:'POST'},HttpDataType:{STRING:1},createHttp:()=>({
    destroy(){s.closed++},
    request:async(url,opt)=>{
      s.requests.push({url,at:s.now,...opt});
      const [responseCode,code,header,data]=responses.shift()??[200,0];
      return {responseCode,header,result:code===null?'proxy error':JSON.stringify({code,data:data??{ok:true}})};
    }})}});
 return Object.assign(s,{history:api.historyRequest(conn),read:api.settingsRequest(conn,()=>s.live,'4'),
   receipt:api.sessionReadPost(conn,()=>s.live),conn});
}
test('only opted-in tickets and catalog reads request session read state',async()=>{
 for(const supported of [false,true]){
  const data={items:[{lastReadRunId:'r'},{lastReadRunId:1}]};
  const detail={session:{lastReadRunId:'r'}};
  const s=fixture([200,0,{},data],[200,0,{},detail],[200,0,{},detail]);
  s.conn.supportsSessionReads=supported;
  const path='/api/remote/v1/sessions?limit=50&deviceId=d&cursor=c';
  assert.deepEqual(JSON.parse(await s.history(path)).items,supported?[{lastReadRunId:'r'},{}]:[{},{}]);
  assert.equal(s.requests[0].url,'prod'+path+(supported?'&readState=1':''));
  for(const route of ['v1/sessions/s/snapshot','v2/sessions/s/read-view?limit=50']){
   const value=await s.history('/api/remote/'+route);
   assert.deepEqual(JSON.parse(value),{session:{}});
  }
  await s.read('/api/remote/v1/connection-tickets','{}');
  await s.read('/api/remote/v1/commands','{}');
  assert.deepEqual(s.requests.map(r=>r.header['X-Remote-Session-Reads']),
    [undefined,undefined,undefined,supported?'1':undefined,undefined]);
  assert.ok(!s.requests.slice(1).some(r=>r.url.includes('readState=')));
 }
});
const query='/api/remote/v1/session-reads/query', upload='/api/remote/v1/sessions/S_2/read';
test('only negotiated receipt POSTs may renew and retry once with the same body and binding',async()=>{
 for(const path of [query,upload]){
  const s=fixture([401,40101],[200,0,{}, {accepted:true}]);
  const body=JSON.stringify(path===query?{deviceId:'D',sessionIds:['S_2']}:{runId:'r'});
  await assert.rejects(s.receipt(path,body),/CONNECTION_NOT_READY/);
  s.conn.supportsSessionReads=true;
  assert.equal(await s.receipt(path,body),'{"accepted":true}');
  assert.deepEqual(s.requests.map(r=>r.header.Authorization),['Bearer first','Bearer second']);
  for(const request of s.requests){
   assert.equal(request.method,'POST');
   assert.equal(request.url,'prod'+path);
   assert.equal(request.extraData,body);
   assert.equal(request.header['X-Remote-Session-Reads'],undefined);
  }
  const replaced=fixture([401,null]);
  replaced.conn.supportsSessionReads=true;
  replaced.during=()=>{replaced.remoteInputConnection={...replaced.conn}};
  await assert.rejects(replaced.receipt(path,body),/CONNECTION_NOT_READY/);
  assert.equal(replaced.requests.length,1);
 }
 for(const path of [upload+'?x',upload+'/other','/api/remote/v1/commands','/api/remote/v1/connection-tickets']){
  const s=fixture([401,40101]);
  s.conn.supportsSessionReads=true;
  await assert.rejects(s.receipt(path,'{}'),/CONNECTION_NOT_READY/);
  await assert.rejects(s.read(path,'{}'),SettingsRejected);
  assert.equal(s.requests.length,1);
 }
});
test('receipt failures retain HTTP and business status even on empty responses',async()=>{
 for(const [http,code] of [[410,null],[403,47002],[200,47002],[429,47011],[503,null]]){
  const s=fixture([http,code]);s.conn.supportsSessionReads=true;
  await assert.rejects(s.receipt(query,'{}'),e=>e instanceof SettingsRejected && e.httpStatus===http && e.code===(code??0));
  assert.equal(s.closed,1);
 }
});
test('desktop list and agent settings retry a rejected GET once with the same device and projection',async()=>{
 for(const rejection of [[401,null],[403,40100],[200,40101],[400,401]])for(const kind of ['history','read']){
  const s=fixture(rejection);
  const path='/api/remote/v1/sessions?limit=50';
  assert.equal(await s[kind](path),'{"ok":true}');
  assert.equal(s.closed,2);
  assert.deepEqual(s.rotations,['Bearer first']);
  assert.deepEqual(s.requests.map(r=>r.header.Authorization),['Bearer first','Bearer second']);
  for(const r of s.requests){
    assert.equal(r.url,'prod'+path);
    assert.equal(r.header['X-Remote-Device-Credential'],'device.secret');
    assert.equal(r.header['X-Remote-Projection-Version'],kind==='read'?'4':'5');
    assert.equal(r.method,'GET');
  }
 }
});
test('writes refresh an expiring ticket before submission and a rejected write is never replayed',async()=>{
 for(const expiring of [true,false]){
  const s=fixture([401,40100]);s.expiring=expiring;
  await assert.rejects(s.read('/api/remote/v1/commands','{}'),SettingsRejected);
  assert.equal(s.requests.length,1);
  assert.equal(s.requests[0].method,'POST');
  assert.equal(s.requests[0].header.Authorization,expiring?'Bearer second':'Bearer first');
  assert.equal(s.closed,1);
  assert.equal(s.rotations.length,Number(expiring));
 }
});
test('target replacement, failed renewal, identity or lifecycle changes stop recovery',async()=>{
 for(const change of [s=>s.live=false,s=>s.changed=true,s=>s.noToken=true,
     s=>s.remoteInputConnection={...s.conn},s=>s.businessConnection.origin='test',s=>s.businessConnection.owner='another']){
  const s=fixture([401,401]);s.during=()=>change(s);
  await assert.rejects(s.read('/sessions'),/CONNECTION_NOT_READY/);
  assert.equal(s.requests.length,1);
  assert.equal(s.closed,1);
 }
});
test('access revoked, throttling and a repeated rejection never create a renewal loop',async()=>{
 for(const status of [[429,47011],[403,47002],[401,40100]]){
  const s=fixture(status,status);
  await assert.rejects(s.history('/sessions'));
  assert.equal(s.requests.length,status[0]===401?2:1);
  assert.equal(s.closed,s.requests.length);
 }
});
test('session catalog distinguishes lost access, expired cursor and temporary failure',async()=>{
 const path='/api/remote/v1/sessions?limit=50';
 for(const status of [[403,null],[400,47002]]) {
  await assert.rejects(fixture(status).history(path),e=>e.revoked===true);
 }
 for(const status of [[410,null],[400,47008],[400,47015]]){
  await assert.rejects(fixture(status).history(path+'&cursor=c'),HistoryBaselineRequired);
  await assert.rejects(fixture(status).history(path),/会话读取失败/);
 }
 const s=fixture([429,47011]);
 assert.equal(await s.history(path+'&cursor=c'),'{"ok":true}');
 assert.deepEqual(s.requests.map(r=>r.at),[0,2000]);
});

test('desktop history preserves routing codes for unavailable computers without exposing raw error text',async()=>{
 for(const [httpStatus,code] of [[400,47001],[400,47009],[500,47001]]){
  const s=fixture([httpStatus,code]);
  await assert.rejects(s.history('/api/remote/v1/sessions/S/snapshot'),e=>e.code===code && e.message==='会话读取失败');
  assert.equal(s.closed,1);
 }
});

test('catalog pages share the Android retry budget, honor both server hints and preserve each cursor',async()=>{
 const s=fixture([429,47011,{'rETRy-aFTer':'5'},{retryAfterMs:3000}],[429,47011,{'Retry-After':'1'},{retryAfterMs:5000}]);
 const first='/api/remote/v1/sessions?limit=50&deviceId=pc';
 const next=first+'&cursor=page2';
 await Promise.all([s.history(first),s.history(next)]);
 assert.deepEqual(s.requests.map(r=>r.at),[0,5000,10000,10200]);
 assert.deepEqual(s.requests.map(r=>r.url),[first,first,first,next].map(p=>'prod'+p));
 assert.equal(s.closed,4);
});

test('four failed reads retain the 16s cooldown, unrelated reads and commands bypass it',async()=>{
 const s=fixture([429,null],[429,47011],[429,47011],[429,47011]);
 const path='/api/remote/v1/sessions?limit=50';
 await assert.rejects(s.history(path),SnapshotRateLimit);
 assert.deepEqual(s.requests.map(r=>r.at),[0,2000,6000,14000]);
 await s.history('/api/remote/v1/sessions/s/snapshot');
 await s.read('/api/remote/v1/commands','{}');
 await s.history(path);
 assert.deepEqual(s.requests.slice(4).map(r=>r.at),[14000,14000,30000]);
 assert.equal(s.requests.filter(r=>r.method==='POST').length,1);
 assert.equal(s.closed,7);
});

test('stale filters exit promptly and cannot reset the shared catalog cooldown',async()=>{
 let now=0,active=true;
 const times=[];
 const gate=new RemoteCatalogRequestGate(()=>now,async ms=>{now+=ms;active=false;});
 const old=gate.execute(()=>active,async()=>{times.push(now);throw new SnapshotRateLimit('');});
 const stale=gate.execute(()=>active,async()=>assert.fail('old queued filter sent'));
 const next=gate.execute(()=>true,async()=>{times.push(now);return 'ok';});
 await assert.rejects(old,/CONNECTION_NOT_READY/);
 assert.equal(now,250);
 await assert.rejects(stale,/CONNECTION_NOT_READY/);
 assert.equal(await next,'ok');
 assert.deepEqual(times,[0,2000]);
});
