import {test} from 'node:test';
import assert from 'node:assert/strict';
import {drawerAgents,agentDisplayIcon,conversationAvatar,composerAgent,supportsAgentHistory} from '../entry/src/main/ets/model/DrawerAgents.ts';

const row=(agentVersion,agentIcon,deviceId='d',agentId='a')=>({id:'s',agentVersion,agentIcon,deviceId,agentId});
const catalog=(version,icon)=>({defaultAgentId:'main',syncStatus:'ready',items:[
  {agentId:'a',name:'Writer',version,icon,enabled:true,workspaceAvailable:true,defaultWorkspaceId:'w'}]});
function verify(expected,dir,...rows){
  assert.equal(agentDisplayIcon('d','a',dir,rows),expected);
  const agent=drawerAgents('d',rows,dir).find(a=>a.id==='a');
  assert.equal(agent?.icon ?? '',expected);
  if(dir)assert.equal(agent.reason,'');
  if(rows.length===1)assert.deepEqual(conversationAvatar(rows[0],dir),{icon:expected,main:false});
}
test('drawer, home, and detail select the newest avatar and honor explicit clears',()=>{
  verify('new',catalog('9','old'),row('10','new'));
  verify('new',catalog('10','new'),row('9','old'));
  verify('',catalog('10',null),row('9','old'),row('10','old'));
  verify('',catalog('9','old'),row('10',null));
  verify('catalog',catalog('0010','catalog'),row('10','stale'));
  verify('new',catalog('99999999999999999999','old'),row('100000000000000000000','new'));
});
test('history uses only rows on the target computer for this agent',()=>{
  verify('',undefined,row('8','old'),row('10',null),row('9','older'));
  verify('',undefined,row('99','foreign','x'),row('99','foreign','d','other'));
  verify('new',undefined,row(null,'legacy'),row('10','new'));
  verify('catalog',catalog('10','catalog'),row(undefined,'legacy'));
  verify('legacy',undefined,row('','legacy'),row('10','new'));
  verify('catalog',catalog('','catalog'),row('10','new'));
});
test('unassigned history keeps its own detail icon, never overwrites an identified main agent',()=>{
  const legacy={deviceId:'d',agentVersion:'20',agentIcon:'📋'};
  const dir=catalog('1','catalog');
  dir.defaultAgentId='a';
  assert.equal(agentDisplayIcon('d','main',undefined,[legacy]),'📋');
  assert.equal(agentDisplayIcon('d','a',dir,[legacy]),'catalog');
  assert.deepEqual(conversationAvatar(legacy,dir),{icon:'📋',main:true});
  assert.deepEqual(conversationAvatar(row('2','agent'),dir),{icon:'agent',main:true});
  assert.deepEqual(conversationAvatar({deviceId:'d'},dir),{icon:'catalog',main:true});
});
const caps=['session.create','session_agent_v1','agent_catalog_v1','agent_selection_v1'];
const online={deviceId:'d',protocolVersion:1,remoteEnabled:true,connectionStatus:'online',capabilities:caps,
  grant:{status:'active',permissions:['sessions:read','sessions:control']}};
const server={capabilities:caps,features:{textInput:true,sessionControl:true}};
const legacy={id:'legacy',deviceId:'d',agentIcon:'legacy'};
const groups=[{...row('1','✏️'),agentName:'Writer'},{...row('1','🗂','d','main'),agentName:'main'}];
test('missing catalog does not attribute anonymous or unsynced activity to main on a multi-agent computer',()=>{
  const multi=supportsAgentHistory(online,server);
  assert.equal(multi,true);
  assert.equal(supportsAgentHistory(online,{...server,capabilities:[]}),false);
  assert.equal(supportsAgentHistory({...online,remoteEnabled:false},server),false);
  assert.equal(supportsAgentHistory(undefined,undefined,catalog('1')),true);
  assert.deepEqual(drawerAgents('d',[legacy],undefined,[],['legacy'],[],0,multi),[]);
  assert.equal(agentDisplayIcon('d','main',undefined,[legacy],multi),'');
});
test('composer keeps the selector during discovery only for custom agents or multiple distinct groups',()=>{
  const display=(current,dir,rows)=>composerAgent(online,server,current,dir,rows,'主 Agent');
  assert.deepEqual(display('a',undefined,groups),{label:'Writer',main:false,icon:'✏️'});
  assert.equal(display('',undefined,groups).label,'主 Agent');
  assert.equal(display('',undefined,[legacy,groups[0]]).label,'');
  assert.equal(display('a',undefined,[]).label,'a');
  assert.equal(display('',undefined,[groups[1],row('2','x','other')]).label,'');
  for(const syncStatus of ['pending','cached','ready']){
    const dir=catalog('1','icon');
    dir.syncStatus=syncStatus;
    dir.items.push({agentId:'main',name:'lobster',version:'4'});
    assert.equal(display('',dir,[]).label,'主 Agent');
    assert.equal(display('a',dir,[row('2','new')]).icon,'new');
    assert.equal(composerAgent(online,undefined,'a',dir,groups,'Main Agent').label,'');
    assert.equal(composerAgent({...online,capabilities:[]},server,'a',dir,groups,'Main Agent').label,'');
    assert.equal(composerAgent(undefined,server,'a',dir,groups,'Main Agent').label,'');
  }
});

import {customHomeAgent,homeAgentRestriction} from '../entry/src/main/ets/model/DrawerAgents.ts';
test('home renders the selected non-default Agent with only the current desktop history and newest icon',()=>{
  const dir=catalog('2','older');
  const history=[{...row('5','wrong','other'),agentName:'Other'},{...row('4','correct'),agentName:'Local'}];
  for (const id of ['','main']) assert.equal(customHomeAgent('d',id,dir,history),undefined);
  assert.equal(customHomeAgent('', 'a',dir,history),undefined);
  assert.deepEqual(customHomeAgent('d','a',dir,history),{label:'Writer',main:false,icon:'correct'});
  assert.deepEqual(customHomeAgent('d','a',undefined,history),{label:'Local',main:false,icon:'correct'});
  assert.equal(customHomeAgent('d','a',{...dir,defaultAgentId:'a'},history),undefined);
  assert.equal(customHomeAgent('d','a',{...dir,items:[{...dir.items[0],kind:'default'}]},history),undefined);
  assert.equal(homeAgentRestriction('d','a',dir,history),'');
});
test('disabled, missing and history-only agents get the Android warning and pending catalogs stay neutral',()=>{
  const dir=catalog('2','older');
  const reason=override=>homeAgentRestriction('d','a',{...dir,items:[{...dir.items[0],...override}]},[]);
  assert.match(reason({enabled:false}),/已在电脑端停用/);
  assert.match(reason({workspaceAvailable:false}),/默认工作区不可用/);
  assert.match(reason({defaultWorkspaceId:' '}),/尚未配置默认工作区/);
  const empty={...dir,items:[]};
  const local={...row('3','new'),agentKind:'anonymous'};
  const deleted={...row('5','new'),agentState:'deleted'};
  assert.match(homeAgentRestriction('d','a',empty,[local,deleted]),/已在电脑端删除/);
  assert.match(homeAgentRestriction('d','a',empty,[local,{...deleted,deviceId:'other'}]),/仅保存在电脑本机/);
  assert.match(homeAgentRestriction('d','a',empty,[row('1','')]),/尚未同步到云端/);
  assert.match(homeAgentRestriction('d','a',empty,[]),/暂不可创建新任务/);
  assert.equal(homeAgentRestriction('d','a',{...empty,syncStatus:'pending'},[deleted]),'');
});
