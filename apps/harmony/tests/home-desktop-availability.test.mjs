import {recordingAnalytics} from './fixtures/analytics.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';
import {canCreate} from '../entry/src/main/ets/model/RemoteContinue.ts';
import { chooseCasePrompt,desktopConversationLock,homeDesktopState,homeDesktopSubtitle } from '../entry/src/main/ets/model/HomeDesktopAvailability.ts';

const ready = {deviceId:'d',remoteEnabled:true,connectionStatus:'online',protocolVersion:1,
  capabilities:['session.read','session.create'],grant:{status:'active',permissions:['sessions:read','sessions:control']}};
const state = (device,online=true,loading=false,failed=false,canSend=true) => homeDesktopState(device,online,loading,failed,canSend);

test('device sync errors keep the compact sendable summary and details action separate from stale refresh',()=>{
  const page=readFileSync(new URL('../entry/src/main/ets/components/DeviceSetup.ets',import.meta.url),'utf8');
  const method=page.slice(page.indexOf('  syncNotice('),page.indexOf('  private connected('));
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+method+'}'),{canCreate});
  const readOnly={...ready,capabilities:['session.read']};
  let notice,action,details;
  Object.assign(view,{
    canRefresh:()=>false,
    deviceNotice:(summary,label,refresh,enabled,id,click)=>{notice={summary,label,refresh,enabled};action=click;},
    openSyncHelp:d=>{details=d;},
    refreshManually:()=>assert.fail('sync error should open details')
  });
  view.syncNotice(ready,false);
  assert.deepEqual(notice,{summary:'仍可发任务，记录暂未更新',label:'查看原因',refresh:false,enabled:true});
  assert.equal(interfaceText(notice.summary,'en'),'You can still send tasks, but recent desktop history hasn’t updated.');
  action();
  assert.equal(details,ready);
  view.syncNotice(readOnly,false);
  assert.equal(notice.summary,'电脑端最近记录暂未更新');
  view.syncNotice(ready,true);
  assert.deepEqual(notice,{summary:'可正常发任务，最新记录可能稍后同步',label:'刷新',refresh:true,enabled:false});
  view.syncNotice(readOnly,true);
  assert.equal(notice.summary,'电脑端最新记录可能稍后同步');
});

test('connected computers shares one manual refresh cooldown and reserves pull feedback for a swipe',()=>{
  const page=readFileSync(new URL('../entry/src/main/ets/components/DeviceSetup.ets',import.meta.url),'utf8');
  const methods=page.slice(page.indexOf('  private canRefresh('),page.indexOf('  @State narrow:'));
  let expire,calls=0;
  const analytics=recordingAnalytics();
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+methods+'}'),{analytics,playTapFeedback(){},setTimeout:(fn,ms)=>{
    assert.equal(ms,3000); expire=fn; return 1;
  }});
  Object.assign(view,{online:true,check:()=>calls++});
  view.refreshManually(); view.refreshManually('devices_pull');
  assert.equal(calls,1); assert.equal(view.pullRequested,false);
  expire(); view.refreshManually('devices_pull');
  assert.equal(calls,2); assert.equal(view.pullRequested,true);
  view.loading=true; expire(); assert.equal(view.canRefresh(),false);
  view.loading=false; view.loadingChanged(); assert.equal(view.pullRequested,false);
  view.online=false; view.refreshManually(); assert.equal(calls,2);
  view.online=true;
  view.refreshManually('devices_empty_check'); expire(); view.refreshManually('devices_sync_stale');
  assert.deepEqual(analytics.events.map(({action,fields})=>[action,fields.operation,fields.entry]),
    ['devices','devices_pull','devices_empty_check','devices_sync_stale'].map(entry=>['device_action','refresh',entry]));
  assert.match(page,/Refresh\(\{refreshing:this\.pullRequested && this\.loading,builder:refreshIndicator\}\)/);
});

test('banner retry joins a running catalog read and reports its result once for the originally selected device', async () => {
  const index=readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
  const methods=index.slice(index.indexOf('  private async retryHomeDesktop('),index.indexOf('  private chooseHomeCase('));
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+methods+'}'),{
    desktopConnection:()=>({}),canCreate:()=>false,syncOnly:()=>false
  });
  const messages=[];
  Object.assign(view,{historyScope:'s',selectedDesktop:'original',catalogBusy:true,deletionCaps:{features:{textInput:true,sessionControl:true}},pickerOnline:true,pageVisible:true,inForeground:true,
    refreshCatalog:()=>assert.fail('duplicate request'),findDesktop:id=>id==='original'?{connectionStatus:'offline'}:undefined,
    tr:text=>text,getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>messages.push(message)})})});
  await view.retryHomeDesktop();
  view.selectedDesktop='new selection';
  await view.retryHomeDesktop();
  assert.equal(view.statusRetryDevice,'original');
  view.finishDesktopRetry('');
  view.finishDesktopRetry('');
  assert.deepEqual(messages,['电脑仍处于离线状态']);
  assert.equal(view.statusRetryDevice,undefined);
  await view.retryHomeDesktop();
  view.finishDesktopRetry('电脑列表加载失败');
  assert.deepEqual(messages,['电脑仍处于离线状态','电脑列表加载失败']);
  assert.match(index,/this\.catalogBusy = false;\s*if \(!this\.waitingRetryCaps\) this\.finishDesktopRetry\(this\.catalogError\)/);
});

test('unavailable desktop recommendations preserve the unsent draft and explain viable alternatives', () => {
  const draft = '尚未发送的草稿\n第二行';
  for (const status of [state(ready,false),state(ready,true,true),state(undefined),
    state({...ready,remoteEnabled:false}),state({...ready,connectionStatus:'offline'}),state({...ready,capabilities:['session.read']}),
    state(ready,true,false,false,false)]) {
    assert.deepEqual(chooseCasePrompt(status,true,draft,'案例'),{draft,warning:'当前电脑暂不可发任务，可先切换至云端运行'});
    assert.deepEqual(chooseCasePrompt(status,false,draft,'案例'),{draft,warning:'当前电脑暂不可发任务，请等待上线后重试'});
  }
  for (const status of [state(ready),undefined]) {
    assert.deepEqual(chooseCasePrompt(status,true,draft,'案例'),{draft:'案例',warning:''});
  }
});

test('desktop availability resolves offline, sync-only, missing access and unavailable in Android order', () => {
  assert.equal(state(undefined,false,true,true).kind,'network');
  assert.equal(state(undefined,true,true,true).kind,'loading');
  assert.equal(state({...ready,grant:undefined}).kind,'missing');
  assert.equal(state(undefined,true,false,true).kind,'unavailable');
  assert.equal(state({...ready,connectionBlockReason:'REMOTE_DISABLED',connectionStatus:'offline'}).kind,'disabled');
  assert.equal(state({...ready,connectionBlockReason:'OTHER',connectionStatus:'offline'}).kind,'unavailable');
  assert.equal(state({...ready,connectionStatus:'offline'}).kind,'offline');
  assert.equal(state({...ready,capabilities:['session.read']}).kind,'syncOnly');
  assert.equal(state(ready).kind,'ready');
  assert.equal(homeDesktopSubtitle('offline',true,true),'可切换到“云端运行”或其他在线电脑');
  assert.equal(desktopConversationLock({...ready,connectionStatus:'offline'},true),'设备离线，无法继续对话');
  assert.equal(desktopConversationLock(ready,false),'网络未连接，无法继续对话');
  assert.equal(desktopConversationLock(ready,true),'');
});
