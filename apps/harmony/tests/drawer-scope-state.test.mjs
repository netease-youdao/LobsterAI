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

function conversationPage() {
  const view=handlers('../pages/Index',['selectSession','cloudKey','clearHomeCloud','closeHomeCloud',
    'openSearchTask','returnToSearch','leaveSearch'],{
    analytics:{page(){}},settingsConversation:{navigate(){},observeRun(){},clear(){}},clearTimeout(){}
  });
  const cloud={id:'a',origin:'example',owner:'me',environment:'prod'};
  const drafts=new Map([['desktop','desktop draft']]);
  return Object.assign(view,{
    opened:[],recoveries:0,sessions:[{id:'desktop',deviceId:'computer'}],
    currentId:'',homeCloud:[cloud],cloudBack:()=>true,remoteIds:new Set(['desktop','other']),
    attachments:[],sessionAttachments:new Map(),olderCursors:new Map(),realtime:{watchSession(){}},
    clearManifests(){},leaveTextSend(){},closeFiles(){},flushDraft(){drafts.set(this.currentId,this.draft)},
    readDraft(id){return drafts.get(id)},replaceDraft(text){this.draft=text},
    settle(){},current(){return {deviceId:'computer'}},refreshCatalog(){},
    restoreHistory(id){this.opened.push(id)},recoverHome(){this.recoveries++}
  });
}

test('one drawer selection replaces cloud detail without recovering Home or applying a late exit',()=>{
  const view=conversationPage();
  const cloud=view.homeCloud[0];
  view.selectSession('desktop');
  assert.equal(view.currentId,'desktop');
  assert.equal(view.homeCloud.length,0);
  assert.equal(view.cloudBack,undefined);
  view.closeHomeCloud(cloud);
  view.selectSession('other');
  assert.deepEqual(view.opened,['desktop','other']);
  assert.equal(view.recoveries,0);
});

test('a late cloud exit leaves the newly opened cloud task visible',()=>{
  const view=conversationPage();
  const cloud=view.homeCloud[0];
  const next={...cloud,id:'b'};
  view.homeCloud=[next];
  view.closeHomeCloud(cloud);
  assert.equal(view.homeCloud[0],next);
  view.closeHomeCloud(next);
  assert.equal(view.homeCloud.length,0);
  assert.equal(view.recoveries,1);
});

test('search preserves the cloud source and restores desktop drafts and attachments on reentry',()=>{
  const view=conversationPage();
  const cloud=view.homeCloud[0];
  view.searchOpen=true;
  view.searchOrigin='';
  assert.equal(view.openSearchTask(view.sessions[0]),true);
  assert.equal(view.draft,'desktop draft');
  view.draft='edited';
  view.attachments=['file'];
  view.returnToSearch();
  view.leaveSearch();
  assert.equal(view.homeCloud[0],cloud);
  assert.equal(view.currentId,'');
  assert.equal(view.attachments.length,0);
  view.selectSession('desktop');
  assert.equal(view.draft,'edited');
  assert.deepEqual(view.attachments,['file']);
  assert.equal(view.homeCloud.length,0);
});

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
