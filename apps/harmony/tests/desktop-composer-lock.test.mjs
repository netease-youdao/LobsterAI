import {homeAgentRestriction} from '../entry/src/main/ets/model/DrawerAgents.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {desktopConversationLock,homeDesktopState} from '../entry/src/main/ets/model/HomeDesktopAvailability.ts';
import {canContinue,canCreate} from '../entry/src/main/ets/model/RemoteContinue.ts';

const source=readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
const section=(from,to)=>{
  const a=source.indexOf('  private '+from),b=source.indexOf(to,a+from.length);
  assert.ok(a>=0&&b>a,from);
  return source.slice(a,b);
};
const logic=stripTypeScriptTypes('new class {\n'+[
  section('desktopState()', '  private async retryHomeDesktop('),
  section('showRemoteStop()', '  private stopPhase()'),
  section('remoteTextEnabled()', '  private recoverText()'),
  section('agentBlocked()', '  private openCreated('),
  section('async submitText(', '  private sendLocal('),
  section('appBackground =', '  private drawerCatalogDevice:'),
  section('readDraft(', '  onPageHide()')
].join('\n')+'\n}');
function setup(detail=false){
  const status={toasts:[],highlights:0,taps:0,saved:[],timers:new Map(),requests:0};
  const device={deviceId:'pc',connectionStatus:'online',remoteEnabled:true,protocolVersion:1,
    grant:{status:'active',permissions:['sessions:read','sessions:control']},
    capabilities:['session.read','session.create','session.continue']};
  const view=runInNewContext(logic,{
    homeAgentRestriction,desktopConversationLock,homeDesktopState,canContinue,canCreate,localPreview:false,
    playTapFeedback:()=>status.taps++,settingsConversation:{setForeground(){}},
    settingsRequest:()=>{status.requests++;throw new Error('unexpected request')},
    AppStorage:{get:()=>({})},setTimeout:(fn,ms)=>{status.timers.set(ms,fn);return ms},
    clearTimeout:id=>status.timers.delete(id)
  });
  Object.assign(view,{
    currentId:detail?'session':'',remoteIds:new Set(['session']),accountLabel:'account',
    pickerOnline:true,selectedDesktop:'pc',historyScope:'scope',draft:'',attachments:[],
    deletionCaps:{features:{textInput:true,sessionControl:true}},
    current:()=>detail?{deviceId:'pc'}:undefined,
    liveControl:detail?{session:'session',device:'pc',version:'1',status:'succeeded'}:undefined,
    findDesktop:id=>id==='pc'?device:undefined,highlightHomeStatus:()=>status.highlights++,
    tr:message=>message,getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>status.toasts.push(message)})}),
    sessions:[],cancelResend(){},pauseInputSync(){},stopRealtime(){},cancelLive(){},stopPickerMonitor(){},stopBackground(){},
    savedDraft:'',draftOwner:'user',draftMemory:new Map(),draftTimer:-1,
    draftDatabase:()=>({write:(owner,id,value)=>status.saved.push([owner,id,value]),
      read:(owner,id)=>status.saved.findLast(([o,i])=>o===owner&&i===id)?.[2]||''})
  });
  return {view,status,device};
}

test('offline home and detail keep text and attachment drafts editable without enabling or posting a command',async()=>{
  for(const detail of [false,true]){
    const {view,status,device}=setup(detail);
    const allowed=()=>detail?view.remoteTextEnabled():view.homeRemoteEnabled();
    assert.equal(allowed(),true);
    view.draft='暂不发送\nsecond line';
    device.connectionStatus='offline';
    assert.equal(view.desktopEditorLocked(),false);
    assert.equal(allowed(),false);
    await view.submitText();
    assert.equal(view.draft,'暂不发送\nsecond line');
    view.draft='';view.attachments=[{id:'only'}];
    assert.equal(view.desktopEditorLocked(),false);
    assert.equal(allowed(),false);
    await view.submitText();
    assert.equal(status.requests,0);
    view.attachments=[];
    assert.equal(view.desktopEditorLocked(),true);
    device.connectionStatus='online';
    assert.equal(view.desktopEditorLocked(),false);
    assert.equal(allowed(),true);
  }
});

test('a stale online catalog cannot enable sending after phone network loss or missing home capabilities',async()=>{
  for(const detail of [false,true]){
    const {view,status}=setup(detail);
    view.draft=' ';
    view.pickerOnline=false;
    assert.equal(view.desktopEditorLocked(),false);
    assert.equal(detail?view.remoteTextEnabled():view.homeRemoteEnabled(),false);
    await view.submitText();
    assert.equal(status.requests,0);
    if(!detail){
      view.pickerOnline=true;view.deletionCaps.features.textInput=false;
      assert.equal(view.homeRemoteEnabled(),false);
    }
  }
});

test('locked home highlights the status, while detail displays the current reason and drops stale taps',()=>{
  const home=setup();
  home.view.pickerOnline=false;home.view.explainDesktopLock();
  assert.equal(home.status.highlights,1);
  assert.equal(home.status.taps,1);
  assert.deepEqual(home.status.toasts,[]);
  const {view,device,status}=setup(true);
  device.remoteEnabled=false;view.explainDesktopLock();
  device.connectionStatus='offline';view.explainDesktopLock();
  view.pickerOnline=false;view.explainDesktopLock();
  view.draft='already editing';view.explainDesktopLock();
  assert.deepEqual(status.toasts,['电脑端已关闭远控，无法继续对话','设备离线，无法继续对话','网络未连接，无法继续对话']);
});

test('running detail keeps its stop layout and allows drafting through a disconnect',()=>{
  const {view}=setup(true);
  view.pickerOnline=false;
  for(const status of ['running','queued','reconciling','cancelling']){
    view.liveControl.status=status;
    assert.equal(view.desktopLock(),'');
    assert.equal(view.desktopEditorLocked(),false);
    assert.equal(view.remoteTextEnabled(),false);
  }
  view.liveControl.status='succeeded';
  assert.equal(view.desktopEditorLocked(),true);
});

test('background flushes the latest 250ms draft immediately and only once per owner and conversation',()=>{
  for(const detail of [false,true]){
    const {view,status}=setup(detail);
    view.draft='old';view.scheduleDraftSave();
    view.draft='最新草稿';view.scheduleDraftSave();
    assert.ok(status.timers.has(250));
    view.appBackground();view.appBackground();
    assert.equal(status.timers.size,0);
    assert.deepEqual(status.saved,[['user',view.currentId,'最新草稿']]);
    view.draftMemory.clear();
    assert.equal(view.readDraft(view.currentId),'最新草稿');
    view.draft='';view.scheduleDraftSave();view.appBackground();
    assert.equal(status.saved.at(-1)[2],'');
  }
});

test('an online computer waiting on initial capabilities does not present an unavailable banner or enable submit',()=>{
  const {view,device}=setup();
  view.capsLoading=true;
  view.deletionCaps=undefined;
  assert.equal(view.desktopState().kind,'loading');
  assert.equal(view.desktopLock(),'');
  assert.equal(view.homeRemoteEnabled(),false);
  device.connectionStatus='offline';
  assert.equal(view.desktopState().kind,'offline');
  device.connectionStatus='online';
  view.capsLoading=false;
  assert.equal(view.desktopState().kind,'unavailable');
  view.deletionCaps={features:{sessionControl:true,textInput:true}};
  assert.equal(view.homeRemoteEnabled(),true);
});
test('home cannot post to a disabled Agent but preserves text and enables sending after refresh',()=>{
  const {view}=setup();
  view.chosenAgent='writer';
  view.draft='unsent draft';
  const item={agentId:'writer',workspaceAvailable:true,defaultWorkspaceId:'w',enabled:false};
  view.agentCatalog={items:[item],syncStatus:'ready',defaultAgentId:'main'};
  assert.equal(view.homeRemoteEnabled(),false);
  assert.equal(view.desktopEditorLocked(),false);
  item.enabled=true;
  assert.equal(view.homeRemoteEnabled(),true);
  assert.equal(view.draft,'unsent draft');
});
