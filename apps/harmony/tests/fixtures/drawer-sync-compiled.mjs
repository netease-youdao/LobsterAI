import {discoveryRead,seedDiscovery} from '../../entry/src/main/ets/model/RemoteDiscovery.ts';
import {analytics} from './analytics.mjs';
// Run after assembleHap with LOBSTER_HARMONY_BUILD pointing to the project.
import assert from 'node:assert/strict';
import test from 'node:test';
import {SessionCatalogRead,missingFromCatalogWindow,HistoryBaselineRequired} from '../../entry/src/main/ets/model/RemoteHistory.ts';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';

const root=join(process.env.LOBSTER_HARMONY_BUILD ?? '.', 'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets');
function prototype(file,name,dependencies={}){
  const source=readFileSync(join(root,file+'.ts'),'utf8').replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  return runInNewContext(stripTypeScriptTypes(source+'\n'+name+'.prototype',{mode:'transform'}),{
    analytics,discoveryRead,ViewPU:class {},registerNamedRoute(){},desktopConnection:()=>({}),focusControl:{requestFocus(){}},
    Context:{animateTo:(_,fn)=>fn()},Curve:{EaseOut:1},...dependencies
  });
}
// Exercise the compiled methods with plain fields in place of ArkUI's
// framework-owned observable properties.
function methods(proto) {
  return Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(proto))
    .filter(([key,d])=>key!=='constructor' && typeof d.value==='function').map(([key,d])=>[key,d.value]));
}
const drawer=prototype('components/SessionDrawer','SessionDrawer');
const home=prototype('pages/Index','Index');

test('only a populated all-sources list offers per-source retry and excludes failed cloud pagination',()=>{
  const state={filter:{source:'all'},browsingAgent:'',more:true,failed:true,timeline:{sections:[]},
    partialList:drawer.partialList,cloudMore:drawer.cloudMore};
  assert.equal(state.partialList(),false);
  state.timeline.sections.push({items:[{id:'desktop'}]});
  assert.equal(state.partialList(),true);
  assert.equal(drawer.canPageCloud.call(state),false);
  state.failed=false;
  assert.equal(drawer.canPageCloud.call(state),true);
  state.failed=true;
  state.browsingAgent='main';
  assert.equal(state.partialList(),false);
  assert.equal(drawer.canPageCloud.call(state),false);
  state.browsingAgent='';
  for(const source of ['cloud','desktop']){
    state.filter.source=source;
    assert.equal(state.partialList(),false);
    assert.equal(drawer.canPageCloud.call(state),source==='cloud');
  }
});

test('opening the drawer during startup reuses active reads and reopening refreshes idle sources',()=>{
  const calls=[];
  const voiceEvents=[];
  const state={drawerNavigationEpoch:0,drawerOpen:false,syncingHistory:true,catalogBusy:true,
    host:()=>({getApplicationContext:()=>({eventHub:{emit:event=>voiceEvents.push(event)}})}),
    syncHistory:()=>calls.push('history'),refreshCatalog:()=>calls.push('devices'),
    refreshGift:()=>calls.push('gift'),syncShellBars(){}};
  const settle=open=>home.settle.call(state,open);
  settle(true);
  assert.deepEqual(calls,['gift']);
  state.syncingHistory=false;
  state.catalogBusy=false;
  settle(true);
  assert.deepEqual(calls,['gift']);
  settle(false);
  settle(true);
  assert.deepEqual(calls,['gift','history','devices','gift']);
  assert.deepEqual(voiceEvents,['lobsterVoiceDismiss','lobsterVoiceDismiss']);
  state.catalogLoaded=true;
  calls.length=0;
  settle(false);settle(true);
  assert.deepEqual(calls,['history','gift']);
  calls.length=0;
  state.catalogError='network';
  settle(false);settle(true);
  assert.deepEqual(calls,['history','devices','gift']);
});

class SessionReadUnavailable extends Error {revoked=true}
function catalog(...answers){
  const conn={origin:'prod',owner:'test'};
  const paths=[];
  const state={unreadConfigured:true,historyScope:JSON.stringify([conn.origin,conn.owner]),sessions:[],
    catalogEpoch:0,manifestRows:[],remoteIds:new Set(),deletedRemote:new Set(),restrictedReads:new Set(),recordFacts(){},refreshManifests(){},
    inForeground:true,pageVisible:true,sessionAttachments:new Map(),versionsBySession:new Map(),refreshUnread(){},conn,paths};
  const index=prototype('pages/Index','Index',{clearTimeout,SessionCatalogRead,SessionReadUnavailable,
    HistoryBaselineRequired,missingFromCatalogWindow,AppStorage:{get:()=>state.conn},historyRequest:()=>async path=>{
      if(path.endsWith('/capabilities'))return '{}';
      paths.push(path);
      const next=answers.shift();
      if(next instanceof Error)throw next;
      if(typeof next==='function')return next(state);
      return JSON.stringify(next);
    }});
  return Object.assign(state,{runningStatus:index.runningStatus,refreshCapabilities:index.refreshCapabilities,syncHistory:index.syncHistory,dropRemoteRows:index.dropRemoteRows,revokeReadAccess:index.revokeReadAccess});
}
const first={items:[{sessionId:'s1',deviceId:'d'}],nextCursor:'a+b'};
const last={items:[{sessionId:'s2',deviceId:'d'}]};
test('catalog loads a page on demand and retry resumes the failed page without discarding earlier results',async()=>{
  const s=catalog(first,new Error('429'),last);
  await s.syncHistory();
  assert.equal(s.paths.length,1);
  assert.equal(s.catalogMore,true);
  await s.syncHistory(true);
  assert.equal(s.historySyncFailed,true);
  assert.equal(s.sessions[0].id,'s1');
  await s.syncHistory(true);
  assert.match(s.paths[1],/cursor=a%2Bb/);
  assert.equal(s.paths[2],s.paths[1]);
  assert.equal(s.catalogMore,false);
  assert.equal(s.historySyncFailed,false);
  assert.equal(s.catalogCount,2);
});
test('expired cursor restarts on retry and revoked access clears the list',async()=>{
  const s=catalog(first,new HistoryBaselineRequired(),first,new SessionReadUnavailable());
  await s.syncHistory();
  await s.syncHistory(true);
  assert.equal(s.catalogRead,undefined);
  assert.equal(s.historySyncFailed,true);
  await s.syncHistory(true);
  assert.equal(s.paths[2],s.paths[0]);
  await s.syncHistory(true);
  assert.equal(s.sessions.length,0);
  assert.equal(s.remoteIds.size,0);
  assert.equal(s.syncingHistory,false);
  assert.equal(s.historySyncFailed,true);
});
test('late revocation of a previous connection cannot clear another account',async()=>{
  const s=catalog(first,state=>{state.conn={owner:'new'};throw new SessionReadUnavailable()});
  await s.syncHistory();
  await s.syncHistory(true);
  assert.equal(s.sessions.length,1);
  assert.equal(s.historySyncFailed,false);
});
test('history expands exactly one page at the boundary and ignores repeated requests during loading',()=>{
  const history=prototype('components/SessionHistory','SessionHistory');
  let loads=0;
  const s={limit:50,serverCount:50,online:true,more:true,loadMore:()=>loads++,rows:()=>Array(50)};
  history.nextPage.call(s);
  assert.equal(s.limit,100);
  s.syncing=true;
  history.nextPage.call(s);
  assert.equal(s.limit,100);
  assert.equal(loads,1);
});

test('a completed device filter never replaces the global catalog or removes another device',async()=>{
  const s=catalog(last,new SessionReadUnavailable());
  const unrelated={id:'unrelated',deviceId:'other',messages:[]};
  s.sessions=[unrelated];s.remoteIds.add(unrelated.id);
  const writes=[];
  s.snapshotStore={saveCatalog:()=>writes.push('replace'),saveCatalogPage:(_,page)=>writes.push(page[0].id),
    forgetDeviceReads:(_,ids)=>{writes.push(...ids);return true;}};
  Object.assign(s,{drawerOpen:true,drawerCatalogDevice:'d',drawerCatalogAgent:'',drawerCatalogLimit:25,currentId:'unrelated'});
  await s.syncHistory();
  assert.deepEqual(writes,['s2']);
  assert.equal(s.remoteIds.size,2);
  assert.equal(s.sessions[1],unrelated);
  await s.syncHistory();
  assert.equal(s.remoteIds.size,1);
  assert.deepEqual(writes,['s2','d']);
  assert.deepEqual([...s.restrictedReads],['d']);
  assert.equal(s.sessions[0],unrelated);
});
test('fast switch from agent to all discards a delayed result and never consumes its cursor',async()=>{
  let resolve;
  const s=catalog(()=>new Promise(r=>{resolve=r}),last);
  Object.assign(s,{drawerOpen:true,drawerCatalogDevice:'d',drawerCatalogAgent:'a',drawerCatalogLimit:25});
  const held=s.syncHistory();
  s.drawerCatalogDevice='';s.drawerCatalogAgent='';
  await s.syncHistory();
  resolve(JSON.stringify(first));await held;
  assert.deepEqual(s.paths,['/api/remote/v1/sessions?limit=50&deviceId=d&agentId=a','/api/remote/v1/sessions?limit=50']);
  assert.equal(s.sessions.length,1);
  assert.equal(s.sessions[0].id,'s2');
  assert.equal(s.catalogMore,false);
  assert.equal(s.syncingHistory,false);
});

test('business renewal keeps the drawer position and redirects the activity subscription, re-login clears it',()=>{
  let conn={origin:'prod',owner:'same-user',login:1,token:'a'};
  const watches=[];
  const obj=prototype('components/SessionDrawer','SessionDrawer',{
    businessFormsConnection:()=>conn,sameBusinessLogin:(a,b)=>a.login===b.login,
    CloudTaskPages:class{},drawerPageSize:25
  });
  const s=Object.assign(methods(obj),{
    visible:true,active:true,scope:1,source:conn,loadAccount(){},load(){},rebuild(){},
    expandedByFilter:new Map([['d',75]]),limit:75,filter:{source:'desktop',deviceId:'d'},browsingAgent:'research',
    pages:{cursor:'next'},access:{environment:'live'},activity:{watch:c=>watches.push(c.token),stop(){}},
    cloudRows:[{id:'test'}],dismissDeletion(){},failed:false,busy:true
  });
  const pages=s.pages;
  conn={...conn,token:'b'};
  s.drawerOwnerChanged();
  assert.equal(s.current(),true);
  assert.equal(s.source,conn);
  assert.equal(s.pages,pages);
  assert.equal(s.limit,75);
  assert.equal(s.browsingAgent,'research');
  assert.equal(s.cloudRows.length,1);
  assert.deepEqual(watches,['b']);
  conn={...conn,login:2};
  assert.equal(s.current(),false);
  s.drawerOwnerChanged();
  assert.notEqual(s.pages,pages);
  assert.equal(s.scope,2);
  assert.equal(s.limit,25);
  assert.equal(s.filter.source,'all');
  assert.equal(s.browsingAgent,'');
  assert.equal(s.cloudRows.length,0);
  assert.equal(s.expandedByFilter.size,0);
  assert.equal(s.busy,false);
});
test('drawer Agent controls survive a renewed bearer but not a changed registration or stale search',()=>{
  let conn={owner:'generation',origin:'prod',headers:{Authorization:'old'}};
  const obj=prototype('components/DrawerAgentDirectory','DrawerAgentDirectory',{
    desktopConnection:()=>conn,drawerAgents:()=>[{id:'a'},{id:'b'}]
  });
  const s=Object.assign(methods(obj),{live:true,device:{deviceId:'d'},scope:JSON.stringify(['prod','generation','d']),
    query:'no matches',open:true,publishSelection(){}});
  assert.equal(s.current(),true);
  conn.headers.Authorization='new';
  assert.equal(s.current(),true);
  s.refreshRows();
  assert.equal(s.query,'');
  assert.equal(s.open,true);
  conn={...conn,owner:'other-generation'};
  assert.equal(s.current(),false);
});
test('failed or slow directory reads never silently redirect a saved draft to main',async()=>{
  const conn={owner:'g',origin:'prod'};
  let rejectRead;
  const obj=prototype('pages/Index','Index',{
    desktopConnection:()=>conn,canSelectAgent:()=>true,openable:()=>true,syncOnly:()=>false,
    preferences:{getPreferencesSync:()=>({getSync:()=> 'writer'})},historyRequest:()=>null,
    loadAgentDirectory:()=>new Promise((_,reject)=>{rejectRead=reject})
  });
  const s=Object.assign(methods(obj),{agentEpoch:0,selectedDesktop:'d',getUIContext:()=>({getHostContext:()=>({})})});
  const pending=s.refreshAgents({deviceId:'d',capabilities:[]});
  assert.equal(s.chosenAgent,'writer');
  rejectRead(new Error('timeout'));
  await pending;
  assert.equal(s.chosenAgent,'writer');
  assert.equal(s.agentCatalog,undefined);
});

test('Agent directory refreshes persisted pins and ignores removed and cross-account actions',()=>{
  let connection={owner:'user',origin:'prod'}, stored=['main'], feedback=0;
  const storage={
    getSync:()=>stored,putSync:(_,value)=>{stored=[...value];},flush:async()=>{}
  };
  const directory=prototype('components/DrawerAgentDirectory','DrawerAgentDirectory',{
    desktopConnection:()=>connection,playTapFeedback:()=>feedback++
  });
  const writer={id:'writer',name:'Writer',history:false};
  const main={id:'main',name:'Main',history:false};
  const archive={id:'past',name:'Past',history:true};
  const view=Object.assign(methods(directory),{device:{deviceId:'d'},store:()=>storage,pins:[],
    scope:JSON.stringify(['prod','user','d']),live:true,rows:[main,writer,archive],query:'',label:a=>a.name});
  view.pin(writer);
  assert.deepEqual(stored,['main','writer']);
  const ids=section=>Array.from(view.sectionRows(section),a=>a.id);
  assert.deepEqual(ids('pinned'),['main','writer']);
  assert.deepEqual(ids('history'),['past']);
  view.query='  WRITEr ';
  assert.deepEqual(ids('pinned'),[]);
  assert.deepEqual(ids('active'),['writer']);
  view.pin(writer);
  assert.deepEqual(stored,['main']);
  view.rows=[main,archive];
  view.pin(writer);
  connection={...connection,owner:'new'};
  view.pin(main);
  assert.deepEqual(stored,['main']);
  assert.equal(feedback,2);
  stored='bad';
  assert.equal(view.readPins().length,0);
});

test('unified computer filter keeps its Agent directory when returning to all tasks',()=>{
  const state={filter:{source:'all',deviceId:''},agentDeviceId:'first',browsingAgent:'writer',rebuild(){},
    devices:[{deviceId:'first'},{deviceId:'second'}],homeDevice:'first'};
  const view=prototype('components/SessionDrawer','SessionDrawer',{readable:()=>true,drawerPageSize:20});
  for(const choice of [{source:'desktop',deviceId:'second'},{source:'cloud',deviceId:''},{source:'all',deviceId:''}]){
    view.selectFilter.call(state,choice);
    assert.equal(state.browsingAgent,'');
    assert.equal(view.agentDevice.call(state).deviceId,'second');
    assert.equal(state.filter,choice);
  }
  state.devices.pop();
  assert.equal(view.agentDevice.call(state).deviceId,'first');
});

function capabilityScreen(){
  let active={owner:'one'};
  const reads=[],catalog=[];
  const index=prototype('pages/Index','Index',{
    desktopConnection:()=>active,AppStorage:{get:()=>active},
    historyRequest:conn=>path=>new Promise((resolve,reject)=>reads.push({conn,path,resolve,reject}))
  });
  const screen={refreshCapabilities:index.refreshCapabilities,retryHomeDesktop:index.retryHomeDesktop,
    historyScope:'one',pickerOnline:true,selectedDesktop:'pc',manifestRows:[],refreshManifests(){},
    refreshCatalog(){catalog.push(this.deletionCaps?.features.textInput);this.statusRetryDevice=undefined;}};
  return {screen,reads,catalog,seed:raw=>seedDiscovery(active,raw),read:()=>screen.refreshCapabilities(active),replace(){active={owner:'two'};}};
}
const supported=JSON.stringify({features:{textInput:true,sessionControl:true}});
test('capabilities survive a change of history filter, coalescing concurrent reads',async()=>{
  const {screen,reads,read}=capabilityScreen();
  const pending=read();
  screen.catalogEpoch=7;
  const other=read();
  await Promise.resolve();
  assert.equal(reads.length,1);
  assert.equal(screen.capsLoading,true);
  assert.equal(reads[0].path,'/api/remote/v1/capabilities');
  reads[0].resolve(supported);
  await Promise.all([pending,other]);
  assert.equal(screen.deletionCaps.features.sessionControl,true);
  assert.equal(screen.capsLoading,false);
});
test('failed capabilities retry refreshes both permission and computer list in order, ignoring repeated clicks',async()=>{
  const {screen,reads,read,catalog}=capabilityScreen();
  const pending=read();
  await Promise.resolve();
  reads[0].reject(new Error('network'));
  await pending;
  assert.equal(screen.capsLoading,false);
  const retry=screen.retryHomeDesktop();
  await screen.retryHomeDesktop();
  assert.equal(reads.length,2);
  assert.equal(catalog.length,0);
  reads[1].resolve(supported);
  await retry;
  assert.deepEqual(catalog,[true]);
});
test('old connection cannot enable sending or clear the next account loading indicator',async()=>{
  const {screen,reads,read,replace}=capabilityScreen();
  const old=read();
  await Promise.resolve();
  replace();
  const current=read();
  await Promise.resolve();
  reads[0].resolve(supported);
  await old;
  assert.equal(screen.deletionCaps,undefined);
  assert.equal(screen.capsLoading,true);
  reads[1].resolve('{"features":{"textInput":false}}');
  await current;
  assert.equal(screen.deletionCaps.features.textInput,false);
  assert.equal(screen.capsLoading,false);
});

test('synchronous AppStorage observer waits for registration to seed the wrapped binding',async()=>{
  const {screen,read,reads,seed}=capabilityScreen();
  const pending=read();
  assert.equal(screen.capsLoading,true);
  seed(JSON.stringify({capabilities:['sync_target_v1'],features:{textInput:true,sessionControl:true}}));
  await pending;
  assert.equal(reads.length,0);
  assert.equal(screen.deletionCaps.features.sessionControl,true);
  assert.equal(screen.capsLoading,false);
});
test('replaced binding never starts its queued capability read',async()=>{
  const {read,reads,replace}=capabilityScreen();
  const pending=read();
  replace();
  await pending;
  assert.equal(reads.length,0);
});

function realtimeCatalog(){
  let now=0,token=0;
  const timers=new Map(),calls=[],conn={origin:'prod',owner:'abc'};
  const proto=prototype('pages/Index','Index',{
    systemDateTime:{TimeType:{STARTUP:1},getUptime:()=>now},desktopConnection:()=>conn,
    clearTimeout:id=>timers.delete(id),setTimeout:(fn,delay)=>{timers.set(++token,{fn,at:now+delay});return token;}
  });
  const view=Object.assign(methods(proto),{
    inForeground:true,pageVisible:true,hintTimer:-1,hintReads:new Set(),hintedAgents:new Set(),hintedModels:new Set(),nextHistoryHint:0,
    sessions:[{id:'a',deviceId:'mac',agentId:'sheep'},{id:'b',deviceId:'mac',agentId:'bird'}],
    selectedDesktop:'mac',currentId:'a',current(){return this.sessions[0];},drawerOpen:true,
    drawerCatalogDevice:'mac',drawerCatalogAgent:'sheep',remoteIds:new Set(['a','b']),
    historyEpoch:2,liveRequestEpoch:0,snapshotRetry:{manual:false},snapshotDelay:()=>0,cancelLive(){},
    syncHistory(){calls.push(['history',now]);},restoreHistory(){calls.push(['detail',now]);},
    refreshCatalog(){calls.push(['devices',now]);},
    refreshHintedMetadata(){
      calls.push(['metadata',now,...this.hintedAgents,...this.hintedModels]);
      this.hintedAgents.clear();this.hintedModels.clear();
    }
  });
  const tick=ms=>{
    const end=now+ms;
    for(;;){
      const next=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next)break;
      timers.delete(next[0]);now=next[1].at;next[1].fn();
    }
    now=end;
  };
  return {view,calls,tick,notify:(sessionId,resource='sessions',deviceId='mac')=>view.remoteHint({type:'catalog.changed',sessionId,deviceId,resource})};
}
test('filtered catalog ignores known changes on other Agents and computers, retaining unknown sessions',()=>{
  const {view,notify,tick,calls}=realtimeCatalog();
  notify('b');notify('a','sessions','second');
  view.remoteHint({type:'session.event',deviceId:'mac',sessionId:'b'});
  tick(5000);assert.deepEqual(calls,[]);
  for(let i=0;i<20;i++)notify('new');
  tick(4999);assert.deepEqual(calls,[]);
  tick(1);assert.deepEqual(calls,[['history',10000]]);
});
test('prompt detail takes precedence over a queued batch and never bypasses history cooldown',()=>{
  const {view,notify,tick,calls}=realtimeCatalog();
  notify('other');
  tick(100);
  notify('a');
  tick(249);assert.equal(calls.length,0);
  tick(1);
  assert.deepEqual(calls,[['history',350],['detail',350]]);
  notify('a');
  tick(250);
  assert.deepEqual(calls.at(-1),['detail',600]);
  assert.equal(calls.length,3);
  tick(5000);
  assert.deepEqual(calls.at(-1),['history',5600]);
  view.pageVisible=false;
  notify('new');tick(5000);assert.equal(calls.length,4);
});
test('model and Agent hints merge without fetching sessions or interrupting a send',()=>{
  const {view,notify,tick,calls}=realtimeCatalog();
  view.sendingText=true;
  notify(undefined,'models');notify(undefined,'agents');notify(undefined,'agents');
  tick(5000);assert.equal(calls.length,0);
  view.sendingText=false;
  tick(5000);assert.deepEqual(calls,[['metadata',10000,'mac','mac']]);
});
test('successfully loaded capabilities stay scoped and are renewed after the registration interval',async()=>{
  const state=catalog(first,first,first);
  const refresh=state.refreshCapabilities;
  let count=0;
  state.refreshCapabilities=function(conn){count++;return refresh.call(this,conn);};
  await state.syncHistory();
  await state.capsRequest;
  await state.syncHistory();
  assert.equal(count,1);
  state.capsLoadedAt-=300000;
  await state.syncHistory();
  assert.equal(count,2);
});

test('device catalog preserves the last list on transient errors and drops access on revocation',async()=>{
  const {SettingsRejected}=await import('../../entry/src/main/ets/model/AgentSettings.ts');
  const {commandErrorMessage}=await import('../../entry/src/main/ets/model/RemoteContinue.ts');
  for(const [error,message,revoked] of [
    [new SettingsRejected('internal diagnostic',47011,429),'请求过于频繁，请稍后重试。',false],
    [new Error('TIMEOUT'),'请求超时，请稍后重试。',false],
    [new Error('getaddrinfo ENOTFOUND private.test'),'网络不可用，请检查网络连接。',false],
    [new SettingsRejected('forbidden',47002,403),'远程控制授权已失效。',true]
  ]){
    const conn={origin:'prod',owner:'user'};
    const index=prototype('pages/Index','Index',{
      desktopConnection:()=>conn,settingsRequest:()=>()=>{},historyRequest:()=>()=>{},
      systemDateTime:{TimeType:{STARTUP:1},getUptime:()=>0},SettingsRejected,commandErrorMessage,
      readDesktopCatalog:async()=>{throw error;}
    });
    const removed=[];
    const view=Object.assign(methods(index),{catalogBusy:false,desktopEpoch:0,selectedDesktop:'d',readyAgentIds:new Map(),
      catalog:{items:[{deviceId:'d'}]},dropRemoteRows:(kind)=>removed.push(kind),resetHomeMetadata(){},resetDesktopAccess(){}});
    await view.refreshCatalog();
    assert.equal(view.catalogBusy,false);
    assert.equal(view.catalogError,message);
    assert.equal(view.selectedDesktop,revoked?'':'d');
    assert.equal(view.catalog.items.length,revoked?0:1);
    assert.deepEqual(removed,revoked?['revoked']:[]);
  }
});
test('picker confirms transient offline display while task eligibility changes immediately',async()=>{
  const {DesktopSyncDisplay}=await import('../../entry/src/main/ets/model/DesktopSyncDisplay.ts');
  const {readable,syncOnly}=await import('../../entry/src/main/ets/model/DesktopCatalog.ts');
  const {canCreate}=await import('../../entry/src/main/ets/model/RemoteContinue.ts');
  const conn={origin:'prod',owner:'abc'};
  let now=0,alarm,checks=0;
  const proto=prototype('pages/Index','Index',{DesktopSyncDisplay,readable,syncOnly,canCreate,
    desktopConnection:()=>conn,systemDateTime:{getUptime:()=>now,TimeType:{STARTUP:1}},
    setTimeout(fn,ms){assert.equal(ms,4000);alarm=fn;return 1;},clearTimeout(){alarm=undefined;}});
  const d={deviceId:'d',connectionStatus:'online',remoteEnabled:true,protocolVersion:1,
    grant:{status:'active',permissions:['sessions:read','sessions:control']},capabilities:['session.create']};
  const view=Object.assign(methods(proto),{pickerPresence:new DesktopSyncDisplay('connection'),catalog:{items:[d]},
    pickerConfirmTimer:-1,locationOpen:true,inForeground:true,pageVisible:true,pickerOnline:true,refreshCatalog(){checks++;}});
  view.pickerScope=view.desktopPickerScope();
  function sample(){view.pickerPresence.update([d],now);view.publishPickerPresence();return view.pickerStatus(d);}
  assert.equal(sample(),'在线');
  d.connectionStatus='offline';
  assert.equal(sample(),'仅查看历史');
  assert.equal(canCreate(d),false);
  now=4000;alarm();assert.equal(checks,1);
  assert.equal(sample(),'电脑离线 · 可查看历史');
  assert.equal(alarm,undefined);
  d.connectionStatus='online';assert.equal(sample(),'在线');
  d.connectionStatus='offline';assert.equal(sample(),'仅查看历史');
  view.resetPickerPresence();
  assert.equal(alarm,undefined);
  assert.equal(view.pickerStatus(d),'电脑离线 · 可查看历史');
});
