import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {drawerChoices,readable} from '../entry/src/main/ets/model/DesktopCatalog.ts';
import {drawerAgents,supportsAgentHistory} from '../entry/src/main/ets/model/DrawerAgents.ts';
import {canCreate} from '../entry/src/main/ets/model/RemoteContinue.ts';

// Execute the event handlers that the real drawer uses, without an ArkUI window.
function handlers(component,names,globals={}) {
  const lines=readFileSync(new URL('../entry/src/main/ets/components/'+component+'.ets',import.meta.url),'utf8').split('\n');
  const methods=names.flatMap(name=>{
    const start=lines.findIndex(line=>line.startsWith('  private '+name+'('));
    assert.notEqual(start,-1,name);
    const end=lines[start].endsWith('}') ? start : lines.indexOf('  }',start);
    return lines.slice(start,end+1);
  });
  return runInNewContext(stripTypeScriptTypes('new class {\n'+methods.join('\n')+'\n}'),globals);
}

function drawer(localPreview=false) {
  const calls=[];
  const view=handlers('SessionDrawer',['openAccountPage','agentDevice','filterLabel','choices','devicesChanged','selectFilter','hasAgentDock'],{
    desktopConnection:()=>({}),playTapFeedback:()=>calls.push('feedback'),localPreview,
    readable,canCreate,drawerChoices,drawerPageSize:25,drawerAgents,supportsAgentHistory
  });
  const sync={deviceId:'sync',name:'Only.local',grant:{status:'active',permissions:['sessions:read']},
    protocolVersion:1,remoteEnabled:true,connectionStatus:'online',capabilities:['session.read']};
  const work={...sync,deviceId:'work',name:'Work.local',capabilities:['session.read','session.create'],
    grant:{...sync.grant,permissions:['sessions:read','sessions:control']}};
  return Object.assign(view,{calls,accountLabel:'',active:true,available:true,sessions:[],directories:new Map(),
    devices:[sync,work],homeDevice:'',agentDeviceId:'',browsingAgent:'',filter:{source:'all',deviceId:'',label:'全部'},
    tr:v=>v,onLogin:()=>calls.push('login'),rebuild(){}});
}

test('drawer routes search and devices to sign-in for guests but keeps local previews usable',()=>{
  const view=drawer();
  view.openAccountPage(()=>view.calls.push('search'));
  view.openAccountPage(()=>view.calls.push('devices'));
  assert.deepEqual(view.calls,['feedback','login','feedback','login']);
  view.accountLabel='signed in';
  view.openAccountPage(()=>view.calls.push('search'));
  view.openAccountPage(()=>view.calls.push('devices'),true);
  assert.deepEqual(view.calls.slice(4),['feedback','search','devices']);
  const local=drawer(true);
  local.openAccountPage(()=>local.calls.push('search'));
  assert.deepEqual(local.calls,['feedback','search']);
});

test('an explicit computer wins over home and over an otherwise preferred task-capable computer',()=>{
  const view=drawer();
  assert.equal(view.agentDevice().deviceId,'work');
  view.homeDevice='sync';
  assert.equal(view.agentDevice().deviceId,'sync');
  view.selectFilter(view.choices().find(c=>c.deviceId==='work'));
  view.browsingAgent='writer';view.browsingLabel='Writer';
  assert.equal(view.filterLabel(true),'Work');
  assert.equal(view.filterLabel(false),'Writer');
  view.selectFilter(view.choices().find(c=>c.source==='all'));
  assert.equal(view.browsingAgent,'');
  assert.equal(view.agentDevice().deviceId,'work');
});

test('all computers clears the device filter when cloud is unavailable',()=>{
  const view=drawer();
  view.available=false;
  view.selectFilter(view.choices().find(c=>c.deviceId==='work'));
  view.selectFilter(view.choices().find(c=>!c.deviceId));
  assert.equal(view.filter.source,'all');
  assert.equal(view.filter.deviceId,'');
  assert.equal(view.agentDevice().deviceId,'work');
});

test('all computers stays desktop-only when one remains and resets when the last one disappears',()=>{
  const view=drawer();
  view.selectFilter(view.choices().find(c=>c.source==='desktop'&&!c.deviceId));
  view.devices.pop();view.devicesChanged();
  assert.equal(view.filter.source,'desktop');
  assert.equal(view.filterLabel(true),'电脑');
  view.devices=[];view.devicesChanged();
  assert.equal(view.filter.source,'all');
});

test('only a multi-agent dock uses the compact empty state, including a history-only agent',()=>{
  const view=drawer();
  view.directories.set('work',{items:[{agentId:'main',name:'Main'}],syncStatus:'ready'});
  assert.equal(view.hasAgentDock(),false);
  view.sessions=[{id:'one',deviceId:'work',agentId:'past'}];
  assert.equal(view.hasAgentDock(),true);
  view.filter={source:'cloud',deviceId:'',label:'云端'};
  assert.equal(view.hasAgentDock(),false);
});

test('a stale agent menu cannot open a removed agent or launch a history-only agent',()=>{
  const taps=[];
  const view=handlers('DrawerAgentDirectory',['openAgent'],{playTapFeedback:kind=>taps.push(kind)});
  const agent={id:'a',history:false},history={...agent,history:true};
  const calls=[];
  Object.assign(view,{rows:[],current:()=>true,choose:item=>calls.push(item),home:id=>calls.push(id)});
  view.openAgent(agent);
  view.rows=[history];view.openAgent(agent);
  view.rows=[agent];view.openAgent(agent);
  assert.deepEqual(calls,[history,'a']);
  assert.deepEqual(taps,['selection','primary']);
});
