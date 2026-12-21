import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';
import {cloudAccess,CloudTaskPages} from '../entry/src/main/ets/model/CloudTasks.ts';

const source=['CloudTaskStream','CloudActivityWatch'].map(file=>readFileSync(
  new URL('../entry/src/main/ets/model/'+file+'.ets',import.meta.url),'utf8')
  .replace(/^import .*?;$/gm,'').replace(/^export /gm,'')).join('\n');
const program=stripTypeScriptTypes(source)+'\n({CloudTaskStream,CloudActivityWatch})';
const origin='https://cloud.example';
const access=cloudAccess(JSON.stringify({protocolVersions:[1],environmentId:'env',messageProjectionVersions:[2],
  features:{activityNotifications:true,activityTaskList:true}}));
const address='wss://cloud.example/api/cloud/v1/ws?ticket=opaque&protocolVersion=1';
const ticket=(wsUrl=address,overrides={})=>JSON.stringify({protocolVersion:1,expiresAt:new Date(Date.now()+60000),wsUrl,...overrides});

function fixture(){
  const sent=[],connections=[],closed=[],tickets=[],errors=[],timers=new Map(),events=[],ends=[],refreshes=[];
  const conn={origin,owner:'owner'}, hub=new EventEmitter(), network=new EventEmitter();
  const ctx={getApplicationContext:()=>({eventHub:hub})};
  const state={account:conn,online:true,busy:false,send:true};
  let seq=0;
  const read=async(path,env,raw)=>{
    tickets.push([path,env,JSON.parse(raw)]);
    return ticket(address.replace('opaque','ticket'+tickets.length));
  };
  const {CloudTaskStream,CloudActivityWatch}=runInNewContext(program,{
    url:{URL},console:{info:text=>errors.push(text)},util:{generateRandomUUID:()=>'uuid-'+ ++seq},
    setTimeout(fn,delay){timers.set(++seq,{fn,delay});return seq;},clearTimeout:id=>timers.delete(id),
    businessFormsConnection:()=>state.account,cloudRead:()=>read,
    connection:{createNetConnection:()=>network,hasDefaultNetSync:()=>state.online},
    nativeSocket:{start(url,emit){connections.push({url,emit});return connections.length;},
      send(handle,data){sent.push([handle,JSON.parse(data)]);return state.send;},close:id=>closed.push(id)}
  });
  network.register=cb=>cb();
  network.unregister=()=>network.removeAllListeners();
  const stream=new CloudTaskStream(), watcher=new CloudActivityWatch();
  const start=(request=read)=>stream.start(request,access,origin,'task','42',()=>state.account===conn,
    e=>events.push(e.seq),()=>events.push('ready'),refresh=>ends.push(refresh));
  const watch=(caps=access,refresh=async current=>{if(current())refreshes.push('list')})=>
    watcher.watch(conn,caps,()=>state.busy,refresh);
  const frame=(type,extra={},link=connections.at(-1))=>link.emit(2,0,JSON.stringify({type,...extra}));
  const hello=()=>frame('hello',{protocolVersion:1,heartbeatSeconds:25});
  const tick=async ms=>{
    const t=[...timers.entries()].find(([,v])=>v.delay===ms);
    assert.ok(t,'missing timer '+ms+' in '+JSON.stringify([...timers.values()].map(v=>v.delay)));
    timers.delete(t[0]);await t[1].fn();await setImmediate();
  };
  return {sent,connections,closed,tickets,errors,timers,events,ends,refreshes,ctx,hub,network,state,
    stream,watcher,start,watch,frame,hello,tick};
}

test('cloud details use a fresh native ticket and match task, cursor and protocol before delivering events',async()=>{
  const f=fixture();
  await f.start();
  assert.deepEqual(f.tickets,[['connection-tickets','env',{protocolVersion:1,clientConnectionId:'uuid-1'}]]);
  assert.equal(f.connections[0].url,address.replace('opaque','ticket1'));
  f.hello();
  const request=f.sent[0][1];
  assert.deepEqual(request,{type:'subscribe',requestId:'uuid-2',tasks:[{taskId:'task',afterSeq:'42',messageProjectionVersion:2}]});
  f.frame('subscribed',{...request,type:'subscribed'});
  f.frame('task.event',{taskId:'task',protocolVersion:1,seq:'43'});
  f.frame('resync.required',{taskId:'task'});
  f.frame('task.event',{taskId:'task',protocolVersion:1,seq:'44'});
  assert.deepEqual(f.events,['ready','43']);
  assert.deepEqual(f.ends,[true]);
  assert.deepEqual(f.closed,[1]);
  assert.equal(f.timers.size,0);
});

test('cloud ticket checks are independent of desktop and reject malformed, expired or cross-origin endpoints',async()=>{
  for (const raw of [ticket(address.replace('wss:','ws:')),ticket(address.replace('cloud.example','user@cloud.example')),
    ticket(address.replace('cloud.example','cloud.example:9443')),ticket(address.replace('cloud.example','other.example')),
    ticket(address.replace('/cloud/','/remote/')),ticket(address.replace('/api/','/abc/../api/')),ticket(address+'#'),
    ticket(address.replace('opaque','')),ticket(address+'&ticket=duplicate'),ticket(address.replace('opaque','x\n')),
    ticket(address,{expiresAt:new Date(0)}),ticket(address,{protocolVersion:2})]){
    const f=fixture();
    await f.start(async()=>raw);
    assert.equal(f.connections.length,0);
    assert.deepEqual(f.ends,[false]);
  }
  const f=fixture();await f.start(async()=>ticket('wss://cloud.example:443/api/cloud/v1/ws?protocolVersion=1&ticket=abc_-'));
  assert.equal(f.connections.length,1);
});

test('protocol errors, timeout and network failures trigger exactly one fallback without exposing the ticket',async()=>{
  for(const failure of ['hello','ack','event','oversize','timeout','write','handshake','missed']){
    const f=fixture();await f.start();
    if(failure==='timeout') await f.tick(20000);
    else if(failure==='hello') f.frame('hello',{protocolVersion:2});
    else if(failure==='handshake') f.connections[0].emit(4,403,address);
    else{
      if(failure==='write') f.state.send=false;
      f.hello();
      if(failure!=='write'){
        const {requestId,tasks}=f.sent[0][1];
        f.frame('subscribed',{requestId,tasks:failure==='ack'?[{taskId:'task',afterSeq:'41'}]:tasks});
        if(failure==='event')f.frame('task.event',{taskId:'other',seq:'43',protocolVersion:1});
        if(failure==='oversize')f.connections[0].emit(2,0,' '.repeat(65537));
        if(failure==='missed'){
          await f.tick(25000);await f.tick(25000);await f.tick(25000);
          assert.deepEqual(f.sent.map(([,r])=>r.type),['subscribe','ping','ping']);
        }
      }
    }
    f.connections[0].emit(3,1006,'');
    assert.deepEqual(f.ends,[false],failure);
    assert.equal(f.timers.size,0);
    assert.doesNotMatch(f.errors.join(' '),/ticket/);
  }
});

test('cancelled and replaced owners cannot consume stale tickets or receive events',async()=>{
  for(const cancel of [f=>f.stream.close(),f=>{f.state.account={owner:'other'}}]){
    const f=fixture();const first=f.start();cancel(f);await first;
    assert.equal(f.connections.length,0);
    const g=fixture();await g.start();cancel(g);g.hello();
    assert.equal(g.sent.length,0);
    assert.equal(g.timers.size,0);
    assert.deepEqual(g.closed,[1]);
    assert.deepEqual(g.ends,[]);
  }
});

test('activity requires its own capability and conflates invalidations during a busy or throttled list read',async()=>{
  const f=fixture();
  f.watcher.mount(f.ctx);
  f.watch({...access,activityNotifications:false});
  assert.equal(f.tickets.length,0);
  f.watch();f.watch();await setImmediate();f.hello();
  assert.equal(f.tickets.length,1);
  const request=f.sent[0][1];
  assert.deepEqual(request,{type:'task-activity.subscribe',requestId:'uuid-2'});
  f.state.busy=true;
  f.frame('task-activity.subscribed',{requestId:request.requestId});await f.tick(0);
  f.frame('task-activity.invalidated');f.frame('task-activity.invalidated');
  f.state.busy=false;await f.tick(75);
  assert.equal(f.refreshes.length,1);
  f.frame('task-activity.invalidated');f.frame('task-activity.invalidated');
  await f.tick(300);assert.equal(f.refreshes.length,2);
  await f.tick(300);assert.equal(f.refreshes.length,2);
  f.watcher.unmount(f.ctx);
  assert.deepEqual(f.closed,[1]);
  assert.equal(f.timers.size,0);
  assert.equal(f.hub.eventNames().length,0);
  assert.equal(f.network.eventNames().length,0);
});

test('activity renews tickets after backoff and pauses when hidden, offline, or no longer mounted',async()=>{
  const f=fixture();f.watcher.mount(f.ctx);f.watch();await setImmediate();
  f.connections[0].emit(4,503,'');await f.tick(2000);
  f.connections[1].emit(3,1013,'');await f.tick(4000);
  f.hello();f.frame('task-activity.subscribed',{requestId:f.sent.at(-1)[1].requestId});
  f.connections[2].emit(3,1006,'');await f.tick(2000);
  f.hub.emit('lobsterIndexHidden');f.hub.emit('lobsterBackground');f.hub.emit('lobsterIndexVisible');
  assert.equal(f.tickets.length,4);assert.equal(f.timers.size,0);
  f.hub.emit('lobsterForeground');await setImmediate();assert.equal(f.tickets.length,5);
  f.state.online=false;f.network.emit('netLost');assert.equal(f.timers.size,0);
  f.state.online=true;f.network.emit('netAvailable');await setImmediate();
  assert.equal(f.tickets.length,6);
  assert.equal(new Set(f.connections.map(c=>c.url)).size,6);
  f.watcher.unmount(f.ctx);f.hub.emit('lobsterForeground');assert.equal(f.tickets.length,6);
});

test('activity reload preserves paginated rows after a new task, atomic failure, deletion or visibility change',async()=>{
  const list=new CloudTaskPages(),calls=[];
  const page=(ids,nextCursor)=>JSON.stringify({items:ids.map(id=>({id})),nextCursor});
  await list.load(async()=>page(['one','two'],'a'),access,false);
  await list.load(async()=>page(['three','four'],'b'),access,true);
  const refresh=async path=>{
    calls.push(path);
    if(path.endsWith('=a'))return page(['two','three'],'b');
    if(path.endsWith('=b'))return page(['four','five'],'c');
    return page(['new','one'],'a');
  };
  await list.refresh(refresh,access,()=>true);
  assert.deepEqual(calls,['task-activity','task-activity?cursor=a','task-activity?cursor=b']);
  assert.deepEqual(list.rows.map(r=>r.id),['new','one','two','three','four','five']);
  const before=list.rows;
  await assert.rejects(list.refresh(async path=>{if(path.includes('?'))throw Error('offline');return page(['new'],'a')},access,()=>true));
  assert.equal(list.rows,before);assert.equal(list.cursor,'c');
  let active=true;
  await list.refresh(async()=>{active=false;return page(['late'])},access,()=>active);
  assert.equal(list.rows,before);
  await list.refresh(async path=>{
    if(path.includes('?')){list.retire('new');return page(['two','three'],'a')}
    return page(['new','one'],'a');
  },access,()=>true);
  assert.deepEqual(list.rows.map(r=>r.id),['one','two','three']);
  assert.equal(list.cursor,'');
});

test('reopening a drawer while loading an older page restores live updates without a second read',async()=>{
  const src=readFileSync(new URL('../entry/src/main/ets/components/SessionDrawer.ets',import.meta.url),'utf8');
  const conn={origin,owner:'one',headers:{}};
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+
    src.slice(src.indexOf('  private current():boolean'),src.indexOf('  private async remove(row:SearchRow)'))+'}'),
    {businessFormsConnection:()=>conn,sameBusinessLogin:(a,b)=>a===b,CloudTaskPages});
  const f=fixture();
  f.watcher.mount(f.ctx);
  let reads=0;
  Object.assign(view,{scope:1,source:conn,active:true,access,busy:true,
    activity:{watch:(connection,caps,busy,refresh)=>{assert.equal(connection,conn);assert.equal(busy(),true);f.watch(caps,refresh);}},
    load:()=>{reads++}});
  view.startCloud();await setImmediate();
  assert.equal(reads,0);
  assert.equal(f.connections.length,1);
  f.watcher.unmount(f.ctx);
});

test('a first capabilities failure recovers on connectivity return without an activity ticket or a retry loop',async()=>{
  const f=fixture();
  f.state.online=false;
  f.watcher.mount(f.ctx);
  f.watcher.watch(f.state.account,undefined,()=>f.state.busy,async current=>{if(current()) f.refreshes.push('capabilities');});
  f.network.emit('netLost');
  assert.equal(f.timers.size,0);
  f.state.online=true;
  f.network.emit('netAvailable');f.network.emit('netAvailable');
  await f.tick(0);
  assert.deepEqual(f.refreshes,['capabilities']);
  assert.equal(f.tickets.length,0);
  await f.tick(300);
  assert.equal(f.timers.size,0);
  f.watch();
  await setImmediate();
  assert.equal(f.tickets.length,1);
  f.watcher.unmount(f.ctx);
});

test('reopening a foreground list restores HTTP even if the socket never subscribes, but socket backoff alone does not poll',async()=>{
  const f=fixture();f.watcher.mount(f.ctx);f.watch();await setImmediate();
  f.hub.emit('lobsterBackground');f.hub.emit('lobsterForeground');
  await setImmediate();
  f.connections.at(-1).emit(4,503,'');
  f.state.busy=true;await f.tick(0);
  assert.equal(f.refreshes.length,0);
  f.state.busy=false;await f.tick(75);
  assert.equal(f.refreshes.length,1);
  await f.tick(300);await f.tick(2000);
  assert.equal(f.refreshes.length,1);
  f.hub.emit('lobsterIndexHidden');f.hub.emit('lobsterIndexVisible');
  f.watcher.unmount(f.ctx);
  assert.equal(f.timers.size,0);
  assert.equal(f.refreshes.length,1);
});

test('terminal cloud runs survive stale activity pages while the next run can replace them',async()=>{
  const row=(version,id,status)=>({id:'t',version,latestRunId:id,...status&&{run:{runId:id,status}}});
  const read=(...items)=>async()=>JSON.stringify({items});
  for(const status of ['succeeded','failed','cancelled']){
    const pages=new CloudTaskPages();
    await pages.load(read(row('5','first',status)),access,false);
    await pages.refresh(read({...row('5','first','running'),preview:'new preview'}),access,()=>true);
    assert.equal(pages.rows[0].preview,'new preview');
    assert.equal(pages.rows[0].runStatus,status);
    assert.equal(pages.rows[0].composerWhileLoading,false);
    await pages.load(read(row('5','first')),access,false);
    assert.equal(pages.rows[0].runStatus,status);
    await pages.refresh(read(row('6','second','queued')),access,()=>true);
    await pages.refresh(read(row('5','first',status)),access,()=>true);
    assert.equal(pages.rows[0].runStatus,'queued');
    assert.equal(pages.rows[0].version,'6');
    await pages.load(read(row('7','second')),access,false);
    assert.equal(pages.rows[0].runStatus,undefined);
    await pages.load(read(row('8','second',status)),access,false);
    await pages.load(read({...row('8','second'),run:null}),access,false);
    assert.equal(pages.rows[0].runStatus,undefined);
  }
});

test('a stale second activity page cannot overwrite a newer version beyond integer precision',async()=>{
  const pages=new CloudTaskPages();
  const first=async()=>JSON.stringify({items:[{id:'a'}],nextCursor:'next'});
  await pages.load(first,access,false);
  await pages.load(async()=>JSON.stringify({items:[{id:'b',title:'new',version:'9007199254740993'}]}),access,true);
  await pages.refresh(path=>path.includes('?')?Promise.resolve(JSON.stringify({items:[
    {id:'b',title:'stale',version:'9007199254740992'}]})):first(),access,()=>true);
  assert.equal(pages.rows[1].title,'new');
  assert.equal(pages.rows[1].version,'9007199254740993');
});
