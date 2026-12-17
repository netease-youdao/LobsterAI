import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { HistoryReadRoute } from '../entry/src/main/ets/model/RemoteHistory.ts';
import { historicalError, presentDesktopRun, runProgress, syncWarningDelay } from '../entry/src/main/ets/model/DesktopRunPresentation.ts';

const read = file => readFileSync(new URL('../entry/src/main/ets/'+file+'.ets',import.meta.url),'utf8');
const run = {id:'r',status:'running'};
const failed = {...run,status:'failed',failure:'  No available model   '};
const error = {messageId:'e',runId:'r',role:'assistant',blocks:[{type:'error',text:'failure'}]};
const show = (status,messages=[],offline=false,late=false,readError=false) => presentDesktopRun(status,messages,offline,late,readError);

test('legacy and complete read-view expose the same scoped failure message and sync state',async()=>{
  const identity = {deviceId:'d',sessionId:'s'};
  const session = {...identity,syncStatus:'stale',run:{runId:'r',status:'failed',error:{message:'No available model'}}};
  const messages = {items:[]};
  for (const view of [true,false]) {
    const route = new HistoryReadRoute(view);
    const snapshot = view ? {viewVersion:'1',session,identity,sessionState:'complete',displayState:'complete',decisions:{state:'complete'},
      control:{state:'ready'},readSeq:'2',readerGeneration:'1',activeSnapshotVersion:'3',controlCheckpointVersion:'4',
      messages,tools:{items:[]}} : {session,snapshotSeq:'2',messages,tools:[]};
    const result=await route.read(async()=>JSON.stringify(snapshot),'s','d','');
    assert.equal(result.control.runErrorMessage,'No available model');
    assert.equal(result.control.runLabel,'执行失败');
    assert.equal(result.control.syncStatus,'stale');
  }
});

test('current run error is deduplicated, errors on old turns and hidden blocks never suppress a new failure',()=>{
  assert.equal(show(failed,[error]).notice,undefined);
  for (const override of [{runId:'older'},{role:'user'},{type:'reference'},{contentState:'desktop_only'}]) {
    assert.deepEqual(show(failed,[{...error,...override}]).notice,{title:'执行失败',detail:'No available model'});
  }
  assert.equal(show({...failed,awaitingInput:true}).notice,undefined);
});

test('terminal fallback does not animate, interruption has no invented reason and explicit null differs from missing run',()=>{
  const fallback={title:'执行失败',detail:'尚未获取错误详情，请在电脑查看。'};
  assert.deepEqual(show({...run,status:'timed_out'}).notice,fallback);
  assert.deepEqual(show({...run,status:'interrupted'}).notice,{title:'已中断',detail:''});
  assert.deepEqual(show({label:'执行失败'}).notice,fallback);
  assert.equal(show({label:'执行失败'},[error]).notice,undefined);
  assert.equal(show({}).notice,undefined);
  assert.equal(show({label:'状态待确认'}).notice.title,'暂时无法确认任务状态');
  assert.equal(show({label:'未知状态',verifying:true}).notice,undefined);
  for(const status of ['failed','timed_out','interrupted','succeeded','cancelled']){
    const state = show({...run,status},[{...error,status:'streaming'}],true);
    assert.equal(state.banner,'');assert.ok(state.paused);
  }
});

test('phone and desktop network interruptions pause existing streaming and thinking immediately',()=>{
  const existing = [{...error,blocks:[],status:'streaming'}];
  const phone = show({...run,offline:true},existing,true);
  assert.equal(phone.banner,'连接中断，任务状态暂未更新。');assert.equal(phone.paused,true);
  const desktop = show({...run,offline:true},existing);
  assert.equal(desktop.banner,'电脑离线');assert.equal(desktop.paused,true);
  assert.equal(show(run,existing).paused,false);
  assert.equal(show(undefined,existing,true).paused,false);
});

test('sync warnings wait 90s, do not replace read retries or warn on healthy long thinking',()=>{
  assert.equal(syncWarningDelay,90000);
  const stalled={...run,interrupted:true};
  assert.equal(show(stalled).banner,'');
  assert.equal(show(stalled,[],false,true).banner,'消息同步中断，任务状态暂未更新。');
  assert.equal(show(stalled,[],false,true,true).banner,'');
  assert.equal(show(run,[],false,true).banner,'');
  assert.equal(show({...run,status:'reconciling'},[],false,true).banner,'任务状态暂未更新，请稍后查看。');
  const pending=show({projectionPending:true},[],false,true);
  assert.ok(pending.informational);
  assert.equal(runProgress(run,[error],[]),'');
  const key=runProgress(stalled,[error],[]);
  assert.equal(runProgress({...stalled},[{...error}],[]),key);
  assert.notEqual(runProgress(stalled,[{...error,revision:'2'}],[]),key);
  assert.notEqual(runProgress(stalled,[error],[{runId:'r',toolCallId:'t',status:'running'}]),key);
  assert.equal(runProgress(stalled,[error],[{runId:'old',toolCallId:'t',status:'running'}]),key);
});

test('production stop guard gates keyboard and inline controls on phone connectivity and command id',()=>{
  const source=read('pages/Index');
  const section=source.slice(source.indexOf('  private stopAllowed()'),source.indexOf('  private pollStoppedRun('));
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+section+'\n}'),{canStop:()=>true});
  Object.assign(view,{pickerOnline:false,currentId:'s',liveControl:{session:'s',run:'r'},stopKey:()=> 'r',findDesktop:()=>({}),stopRecords:new Map()});
  assert.equal(view.stopAllowed(),false);
  view.pickerOnline=true;
  assert.equal(view.stopAllowed(),true);
  view.stopRecords.set('r','submitting');
  assert.equal(view.stopAllowed(),false);
});

test('current plan exhaustion alone opens the purchase route, reentrant taps cannot stack multiple pages',async()=>{
  const source=read('components/ReplyErrorCard');
  let loggedIn=false, complete;
  const routes=[];
  const section=source.slice(source.indexOf('  private showPlans()'),source.indexOf('  aboutToAppear()'));
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+section+'\n}'),{
    localPreview:false,businessFormsConnection:()=>loggedIn,
    router:{pushUrl:({url})=>{routes.push(url);return new Promise(resolve=>{complete=resolve})}},
  });
  view.error={exhausted:true};
  await view.openPlans();
  loggedIn=true;
  view.historical=true;
  await view.openPlans();
  view.historical=false;
  view.error.exhausted=false;
  await view.openPlans();
  assert.equal(routes.length,0);
  view.error.exhausted=true;
  const first=view.openPlans();
  await view.openPlans();
  assert.deepEqual(routes,['pages/PurchasePlans']);
  complete();await first;
  assert.equal(view.openingPlans,false);
});

test('production timeline timer survives identical polls, resets on progress and ignores stale callbacks',()=>{
  const source=read('components/ConversationTimeline');
  const section=source.slice(source.indexOf('  private refreshActivity()'),source.indexOf('  @Prop readBusy:'));
  const timers=[];
  const view=runInNewContext(stripTypeScriptTypes('new class {\n'+section+'\n}'),{
    presentDesktopRun,runProgress,syncWarningDelay,clearTimeout(){},
    setTimeout(callback,delay){timers.push({callback,delay});return timers.length},
  });
  Object.assign(view,{desktopRun:{...run,interrupted:true},messages:[],tools:[],runState:show(run)});
  view.refreshActivity();view.refreshActivity();
  assert.equal(timers.length,1);
  assert.equal(timers[0].delay,90000);
  view.messages.push({...error,revision:'2',blocks:[{type:'text',text:'ok'}]});
  view.refreshActivity();
  assert.equal(timers.length,2);
  timers[0].callback();
  assert.equal(view.runState.banner,'');
  timers[1].callback();
  assert.equal(view.runState.banner,'消息同步中断，任务状态暂未更新。');
  const tool={active:true,state:{status:'running'}};
  assert.equal(view.displayedCall(tool).active,false);
  assert.equal(tool.active,true);
  view.desktopRun=run;
  view.refreshActivity();
  assert.equal(view.displayedCall(tool).active,true);
  assert.equal(view.runState.banner,'');
});

test('optimistic user input immediately retires the previous credit CTA without hiding the new one',()=>{
  const messages=[{...error,ordinal:'9988'},{role:'user',messageId:'pending:x',contentState:'pending'}, {...error,ordinal:'9999'}];
  assert.equal(historicalError(messages,0,false),true);
  assert.equal(historicalError(messages,2,false),false);
  assert.equal(historicalError([error],0,true),true);
});

test('optimistic user input does not mask a failed desktop startup before the first server row',()=>{
  const input={messageId:'pending:1',role:'user',contentState:'pending'};
  assert.equal(show({label:'执行失败'},[input]).notice?.title,'执行失败');
  assert.equal(show({label:'执行失败',awaitingInput:true},[input]).notice,undefined);
});
