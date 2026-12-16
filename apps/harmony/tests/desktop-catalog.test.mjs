import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {drawerChoices, deviceMetadata, deviceStatus, lastSeenLabel, openable, syncOnly} from '../entry/src/main/ets/model/DesktopCatalog.ts';

const desktop = {name:'我的电脑', platform:'darwin', hostName:'我的电脑', instanceLabel:'Default', appVersion:'2',
  remoteEnabled:true, connectionStatus:'online', grant:{status:'active',permissions:['sessions:read']}, capabilities:['session.read']};
test('read-only sync and execution workspaces follow advertised commands', () => {
  assert.equal(syncOnly(desktop),true);
  for (const cmd of ['session.create','session.continue','run.cancel','approval.respond','question_response_v1']) {
    assert.equal(syncOnly({...desktop,capabilities:['session.read',cmd]}),false);
  }
  assert.equal(openable(desktop),true);
  assert.equal(openable({...desktop,grant:{status:'expired',permissions:['sessions:read']}}),false);
  assert.equal(openable({...desktop,connectionBlockReason:'ONLINE_DESKTOP_LIMIT'}),false);
  assert.equal(deviceStatus({...desktop,connectionStatus:'offline'}),'电脑离线 · 已授权');
  assert.equal(deviceStatus({...desktop,remoteEnabled:false}),'远控已关闭');
  assert.equal(deviceMetadata(desktop),'macOS · v2');
});

test('agent chooser checks negotiated capabilities, sorts the default first and searches aliases and IDs',async()=>{
  const {loadAgentDirectory,matchingAgents,catalogLabel,usableAgent}=await import('../entry/src/main/ets/model/AgentCatalog.ts');
  const calls=[];
  const base={enabled:true,workspaceAvailable:true,defaultWorkspaceId:'w',version:'1'};
  const catalog=await loadAgentDirectory(async path=>{
    calls.push(path);
    return JSON.stringify(calls.length===1 ? {capabilities:['agent_selection_v1','agent_catalog_v1','session_agent_v1']} :
      {defaultAgentId:'main',syncStatus:'ready',items:[{...base,agentId:'beta',name:'研究助手',enabled:false},{...base,agentId:'main',name:'Lobster AI'}]});
  },'mac/a');
  assert.match(calls[1],/mac%2Fa\/agents$/);
  assert.equal(catalogLabel(matchingAgents(catalog,'')[0]),'主 Agent');
  assert.equal(matchingAgents(catalog,'beta 研究')[0].agentId,'beta');
  assert.equal(usableAgent(catalog.items[0]),false);
  assert.equal(await loadAgentDirectory(async()=>JSON.stringify({capabilities:['agent_catalog_v1']}),'d'),undefined);
});

test('agent names and search use the interface locale and preserve custom names', async () => {
  const {matchingAgents,catalogLabel} = await import('../entry/src/main/ets/model/AgentCatalog.ts');
  const agent = (agentId,name) => ({agentId,name,version:'1'});
  const main = agent('main','Lobster AI');
  const custom = agent('custom','设置');
  const catalog = {defaultAgentId:'main',items:[agent('ba','八'),main,agent('a','阿'),custom]};
  assert.equal(catalogLabel(custom,'Main Agent'),'设置');
  assert.deepEqual(matchingAgents(catalog,'agent lob','en','Main Agent'),[main]);
  const sorted = locale => matchingAgents(catalog,'',locale,'Main Agent').map(a => a.agentId);
  assert.equal(sorted('en')[0],'main');
  assert.ok(sorted('en').indexOf('ba') < sorted('en').indexOf('a'));
  assert.ok(sorted('zh-Hans').indexOf('a') < sorted('zh-Hans').indexOf('ba'));
});

test('ready directory clears the deleted history selection and restores home to the default on that computer only',()=>{
  const src=readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
  const methods=['acceptAgentDirectory','removeCachedRows'].map(name=>src.match(new RegExp('  private '+name+'\\([\\s\\S]*?\\n  \\}'))[0]);
  let saved='work';
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+methods.join('\n')+'\n}'),{
    desktopConnection:()=>({origin:'o',owner:'u'}),localPreview:false,
    preferences:{getPreferencesSync:()=>({getSync:()=>saved,putSync:(_,id)=>{saved=id;},flush:async()=>{}})}
  });
  const row=(deviceId,agentId)=>({id:deviceId+'-'+agentId,deviceId,agentId});
  const rows=[row('one','work'),row('two','work'),row('one','legacy')];
  Object.assign(view,{historyScope:'["o","u"]',selectedDesktop:'one',historyDevice:'one',historyAgent:'work',chosenAgent:'work',
    readyAgentIds:new Map(),agentDirectories:new Map(),agentKey:()=>'',host:()=>({}),sessions:rows,
    remoteIds:new Set(rows.map(r=>r.id)),sessionAttachments:new Map(),versionsBySession:new Map(),refreshUnread(){}});
  const directory=(readOrder,syncStatus,ids)=>({readOrder,syncStatus,defaultAgentId:'main',items:ids.map(agentId=>({agentId}))});
  view.acceptAgentDirectory('one',directory(1,'ready',['main','work']));
  view.acceptAgentDirectory('one',directory(2,'pending',['main']));
  assert.equal(view.historyAgent,'work');
  assert.equal(view.sessions.length,3);
  view.acceptAgentDirectory('one',directory(4,'ready',['main']));
  view.acceptAgentDirectory('one',directory(3,'ready',['main','work']));
  assert.equal(view.historyAgent,'');
  assert.equal(view.chosenAgent,'main');
  assert.equal(saved,'main');
  assert.deepEqual(view.sessions.map(r=>r.id),['two-work','one-legacy']);
  assert.equal(view.agentCatalog.readOrder,4);
});

test('drawer filter options follow readable devices and preserve distinct IDs for matching labels',()=>{
  const mac={...desktop,deviceId:'mac',name:'Studio.local'};
  const other={...mac,deviceId:'other',name:'Studio.LOCAL',connectionStatus:'offline'};
  const revoked={...desktop,deviceId:'revoked',grant:{status:'expired',permissions:['sessions:read']}};
  assert.deepEqual(drawerChoices([mac,revoked],true).map(x=>[x.deviceId,x.label]),[['','全部'],['','云端'],['mac','电脑']]);
  assert.deepEqual(drawerChoices([mac,other,revoked],false).map(x=>[x.deviceId,x.label]),[['','全部电脑'],['mac','Studio'],['other','Studio']]);
  assert.deepEqual(drawerChoices([revoked],false),[]);
});

test('drawer agent directory keeps legacy default attribution separate from multi-agent history',async()=>{
  const {drawerAgents,drawerAgentId}=await import('../entry/src/main/ets/model/DrawerAgents.ts');
  const sessions=[{id:'legacy',deviceId:'a'},{id:'history',deviceId:'a',agentId:'old',agentName:'Earlier'},
    {id:'other',deviceId:'b',agentId:'foreign'}];
  assert.deepEqual(drawerAgents('a',sessions).map(a=>a.id),['main','old']);
  const catalog={syncStatus:'ready',defaultAgentId:'primary',items:[{agentId:'primary',name:'Primary',enabled:false}]};
  const agents=drawerAgents('a',sessions,catalog);
  assert.deepEqual(agents.map(a=>[a.id,a.main,a.reason]),[['primary',true,'Agent 已停用'],['old',false,'未同步 · 历史记录']]);
  assert.equal(drawerAgentId(sessions[0],catalog),'');
  const old=sessions[1];
  const history=drawerAgents('a',[{...old,agentKind:'anonymous',agentVersion:'9'},
    {...old,agentState:'deleted',agentVersion:'10'}],catalog);
  assert.equal(history.find(a=>a.id==='old').reason,'已删除 · 历史记录');
});

test('drawer agent badges follow scoped eligibility, precedence, pin order and activity expiry',async()=>{
  const {drawerAgents}=await import('../entry/src/main/ets/model/DrawerAgents.ts');
  const now=Date.UTC(2026,11,9,12), device='a';
  const row=(id,agentId,runStatus)=>({id,agentId,runStatus,deviceId:device,runId:id+'-run',runStatusVersion:'3',updatedAt:new Date(now).toISOString()});
  const rows=[row('1','a1','waiting_user'),row('2','a1','failed'),row('3','a2','succeeded'),
    row('4','a3','running'),row('5','a4','waiting_input'),row('6','main','running'),
    {...row('7','a3','failed'),deviceId:'b'}];
  const result=(t,pins=[])=>drawerAgents(device,rows,undefined,pins,['1','3','4','5'],['2','5','7'],t).map(a=>[a.id,a.badge]);
  assert.deepEqual(result(now),[['main',''],['a1','failed'],['a4','attention'],['a2','unread'],['a3','']]);
  assert.deepEqual(result(now,['a3','a2']).map(r=>r[0]),['a3','a2','main','a1','a4']);
  assert.equal(result(now+599999).find(r=>r[0]==='a3')[1],'');
  assert.equal(result(now+600000).find(r=>r[0]==='a3')[1],'unread');
  assert.equal(drawerAgents(device,rows.filter(r=>r.id!=='2'),undefined,[],[],['7'],now).find(a=>a.id==='a1').badge,'attention');
});

test('all-agent shortcut prioritizes issues outside the selection, including unattributed and cloud tasks',async()=>{
  const {otherAgentBadge}=await import('../entry/src/main/ets/model/DrawerAgents.ts');
  const rows=[{id:'current',badge:'failed'},{id:'other',badge:'unread'}];
  const pending={id:'pending-question',runStatus:'waiting_user'};
  assert.equal(otherAgentBadge(rows,'current',[],[],[],false,0),'unread');
  assert.equal(otherAgentBadge(rows,'current',[],[],[],true,0),'attention');
  assert.equal(otherAgentBadge(rows,'current',[pending],[],[pending.id],false,0),'attention');
  assert.equal(otherAgentBadge(rows,'current',[{id:'old'}],[],['old'],true,0),'failed');
  assert.equal(otherAgentBadge(rows,'',[],[],[],true,0),'');
});

test('drawer status summarizes every desktop independently of the selected device', async () => {
  const {drawerDeviceStatus} = await import('../entry/src/main/ets/model/DesktopCatalog.ts');
  const status = items => drawerDeviceStatus(items, text => text);
  const offline = {...desktop, connectionStatus:'offline'};
  assert.equal(status([]), '未连接');
  assert.equal(status([offline]), '离线');
  assert.equal(status([{...offline, remoteEnabled:false}]), '远控已关闭');
  assert.equal(status([desktop]), '仅同步');
  assert.equal(status([{...desktop, capabilities:['session.create']}]), '在线');
  assert.equal(status([offline, desktop]), '1 台在线');
  assert.equal(status([offline, offline]), '全部离线');
});

test('a stale sync notice waits for confirmation and never carries over to another computer', async () => {
  const {DesktopSyncDisplay} = await import('../entry/src/main/ets/model/DesktopSyncDisplay.ts');
  const display = new DesktopSyncDisplay();
  const ready = {...desktop,deviceId:'a',syncStatus:'ready'};
  const stale = {...ready,syncStatus:'stale'};
  display.update([ready],0);
  display.update([stale],1000);
  display.update([stale],4999);
  assert.equal(display.status(stale),'ready');
  assert.equal(display.needsConfirmation,true);
  display.update([stale],5000);
  assert.equal(display.status(stale),'stale');
  display.update([ready],6000);
  display.update([stale],7000);
  display.update([ready],7100);
  assert.equal(display.needsConfirmation,false);
  display.update([stale],8000);
  display.expire(20000);
  assert.equal(display.status(stale),'stale');
  display.update([ready],21000);
  display.update([stale],22000);
  display.confirmationFailed();
  assert.equal(display.status(stale),'stale');
  display.update([{...stale,deviceId:'b',syncStatus:'error'}],23000);
  assert.equal(display.status(ready),'ready');
  assert.equal(display.needsConfirmation,false);
});

test('offline confirmation affects presentation only and is scoped to the readable computer', async () => {
  const { DesktopSyncDisplay } = await import('../entry/src/main/ets/model/DesktopSyncDisplay.ts');
  const display = new DesktopSyncDisplay('connection');
  const offline = {...desktop,connectionStatus:'offline'};
  for (const outcome of ['confirmed','failed','timeout','revoked','reconnected']) {
    display.update([desktop],0);
    display.update([offline,{...offline,deviceId:'other'}],100);
    assert.equal(display.status(offline),'online');
    assert.equal(display.status({...offline,deviceId:'other'}),'offline');
    if (outcome === 'confirmed') display.update([offline],4100);
    if (outcome === 'failed') display.confirmationFailed();
    if (outcome === 'timeout') display.expire(12100);
    if (outcome === 'revoked') display.update([{...offline,grant:undefined}],200);
    if (outcome === 'reconnected') display.update([desktop],200);
    const expected = {confirmed:'offline',failed:'unknown',timeout:'unknown',revoked:'offline',reconnected:'online'};
    assert.equal(display.status(offline),expected[outcome]);
    assert.equal(display.needsConfirmation,false);
  }
});

test('last seen uses the Android minute, hour and day boundaries in both languages', () => {
  const seen = '2026-12-09T11:03:00+08:00';
  const at = Date.parse(seen);
  for (const [seconds,zh,en] of [[0,'刚刚','just now'],[59,'刚刚','just now'],[60,'1分钟前','1m ago'],
    [3599,'59分钟前','59m ago'],[3600,'1小时前','1h ago'],[86400,'1天前','1d ago']]) {
    assert.equal(lastSeenLabel(seen,'en',at+seconds*1000),en);
    assert.equal(lastSeenLabel(seen,'zh-Hans',at+seconds*1000),zh);
  }
  for (const value of [undefined,'bad','2026-12-01',new Date(at+1).toISOString()]) {
    assert.equal(lastSeenLabel(value,'en',at),'');
  }
});

test('drawer menu distinguishes offline, selected, and grouped computer rows',async()=>{
  const {drawerFilterRows}=await import('../entry/src/main/ets/model/DesktopCatalog.ts');
  const first={...desktop,deviceId:'first',connectionStatus:'online'};
  const last={...desktop,deviceId:'last',connectionStatus:'offline'};
  const filter={source:'desktop',deviceId:'last',label:'Saved'};
  const rows=drawerFilterRows([first,last],true,filter);
  assert.deepEqual(rows.map(row=>row.online),[undefined,undefined,undefined,true,false]);
  assert.deepEqual(rows.map(row=>row.divider),[false,false,false,true,false]);
  assert.deepEqual(rows.filter(row=>row.selected).map(row=>row.choice.deviceId),['last']);
  const all={source:'all',deviceId:'',label:'全部'};
  assert.equal(drawerFilterRows([first,last],false,all)[0].selected,true);
  const local=drawerFilterRows([last],true,filter).at(-1);
  assert.equal(local.selected,true);
  assert.equal(local.online,undefined);
  assert.equal(local.multiple,false);
});

test('computer cards use weeks, months and years without changing the conversation last-seen label', () => {
  const seen = '2025-01-01T10:00:00Z';
  for (const [days,zh,en] of [[1,'1天前','1 day ago'],[6,'6天前','6 days ago'],[7,'1周前','1 week ago'],
    [29,'4周前','4 weeks ago'],[30,'1个月前','1 month ago'],[364,'12个月前','12 months ago'],
    [365,'1年前','1 year ago'],[731,'2年前','2 years ago']]) {
    const now = Date.parse(seen) + days * 86400000;
    assert.equal(lastSeenLabel(seen,'en',now,true),en);
    assert.equal(lastSeenLabel(seen,'zh-Hans',now,true),zh);
    assert.equal(lastSeenLabel(seen,'en',now),days+'d ago');
    assert.equal(lastSeenLabel(seen,'zh-Hans',now),days+'天前');
  }
});

test('blank display names fall back to the host without repeating it in the metadata', async () => {
  const {deviceName}=await import('../entry/src/main/ets/model/DesktopCatalog.ts');
  const item={...desktop,name:'   ',hostName:'sample.local',platform:'mac',appVersion:'1.0.2',instanceLabel:'default'};
  assert.equal(deviceName(item),'sample.local');
  assert.equal(deviceMetadata(item),'macOS · v1.0.2');
});

test('every connection state on the computer cards has an English label', async () => {
  const {interfaceText}=await import('../entry/src/main/ets/model/InterfaceText.ts');
  const online={...desktop,connectionStatus:'online',remoteEnabled:true,connectionBlockReason:undefined,
    capabilities:['session.create','session.read'],grant:{status:'active',permissions:['sessions:read']}};
  for(const [patch,english] of [
    [{},'Online · Ready'],[{syncStatus:'syncing'},'Online · Syncing…'],[{syncStatus:'stale'},'Online · Sync delayed'],
    [{syncStatus:'error'},'Online · Sync issue'],[{grant:undefined},'Online · Needs authorization'],
    [{capabilities:['session.read']},'Online · Cloud sync only (remote control off)'],
    [{connectionStatus:'unknown'},'Status Unknown'],[{connectionBlockReason:'BUSY'},'Can’t Connect'],
    [{connectionStatus:'offline'},'Offline · Authorized'],[{connectionBlockReason:'ONLINE_DESKTOP_LIMIT'},'Remote Computer Limit Reached']
  ]) assert.equal(interfaceText(deviceStatus({...online,syncStatus:'ok',...patch}),'en'),english);
});
