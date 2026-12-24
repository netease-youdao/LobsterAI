import {analytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {setImmediate} from 'node:timers/promises';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';
import * as usage from '../entry/src/main/ets/model/Usage.ts';

const source=file=>readFileSync(new URL('../entry/src/main/ets/'+file+'.ets',import.meta.url),'utf8');
const failures=source('components/UsageFailure').replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
const viewCode=source('components/ProfileUsage');
const handlers=viewCode.slice(viewCode.indexOf('  private async section('),viewCode.indexOf('  @Builder\n  retryAction('));
class BusinessReadUnauthorized extends Error {}
function usagePage(){
  const log=[];
  const view=runInNewContext(stripTypeScriptTypes(failures+'\nnew class {\n'+handlers+'}'),{
    analytics,...usage,BusinessReadUnauthorized,signInFromProfile:async name=>log.push(name),localPreview:false
  });
  Object.assign(view,{errors:[],pending:[],problems:new Map(),busy:'',refreshing:false,epoch:1,turnEpoch:1,
    snapshot:'abc',range:'range=one',connection:{},balance:undefined,onBalanceChanged:v=>log.push(v),
    expanded:'task',turns:usage.emptyPage(),get:async path=>{log.push(path);return '{"totalCreditsRemaining":"51.2"}'}});
  return {view,log};
}

test('usage distinguishes timeout, network, other and expired credentials, even with a connection still bound',()=>{
  const {view,log}=usagePage();
  for(const [error,expected] of [[{code:2300028},'请求超时，请稍后重试。'],[{code:2300006},'网络不可用，请检查网络连接。'],
    [new Error('failed'),'加载失败，请稍后重试。'],[new BusinessReadUnauthorized(),'登录已失效，请重新登录。']]){
    view.recordProblem('balance',error);
    assert.equal(view.problem('balance'),expected);
    assert.notEqual(interfaceText(expected,'en'),expected);
  }
  view.retryProblem('balance',false);
  assert.deepEqual(log,['Usage']);
});

test('balance retry only reloads the failed section and ignores rapid repeat taps',async()=>{
  const {view,log}=usagePage();
  for(const key of ['balance','stats'])view.recordProblem(key,new Error('offline'));
  view.retryProblem('balance',false);view.retryProblem('balance',false);
  await setImmediate();
  assert.deepEqual(log,['profile-summary','51.20']);
  assert.deepEqual([...view.errors],['stats']);
  assert.equal(view.pending.length,0);
});

test('usage paging retry respects concurrent loads, then requests the first failed page exactly once',async()=>{
  const {view,log}=usagePage();
  view.recordProblem('turns',new Error('offline'));
  view.pending=['balance'];view.retryProblem('turns',true);view.pending=[];
  view.refreshing=true;view.retryProblem('turns',true);view.refreshing=false;
  view.errors.push('records');view.retryProblem('turns',true);view.errors.pop();
  assert.equal(log.length,0);
  view.get=async path=>{log.push(path);return '{"page":1,"total":1,"pageSize":10,"items":[{"turnId":"1"}]}'};
  view.retryProblem('turns',true);view.retryProblem('turns',true);await setImmediate();
  assert.deepEqual(log,['usage-conversations/turns?range=one&snapshotId=abc&sessionId=task&page=1']);
  assert.equal(view.turns.items[0].turnId,'1');assert.equal(view.busy,'');assert.equal(view.errors.length,0);
});

test('Token activity resets the loading guard after a failure and rejects a stale account response',async()=>{
  const src=source('pages/TokenActivity');
  const body=src.slice(src.indexOf('  private async load()'),src.indexOf('  private choose('));
  const change=src.slice(src.indexOf('  private accountChanged()'),src.indexOf('  private reference:'));
  let conn={owner:'first'},released,calls=0;
  const view=runInNewContext(stripTypeScriptTypes(failures+'\nnew class {\n'+change+body+'}'),{
    BusinessReadUnauthorized,AppStorage:{get:()=>conn},localPreview:false,
    sameBusinessLogin:(a,b)=>a===b,readUsage:async()=>{
      calls++;
      if(calls===1)throw new BusinessReadUnauthorized();
      if(calls===2)return new Promise(resolve=>{released=resolve});
      return '{"daily":[{"totalTokens":8}]}';
    },activityChart:days=>days[0].totalTokens
  });
  Object.assign(view,{epoch:0,loading:false});
  await view.load();assert.equal(view.failure,'登录已失效，请重新登录。');
  const pending=view.load();await view.load();assert.equal(calls,2);
  conn={owner:'second'};view.accountChanged();await setImmediate();
  released('{"daily":[{"totalTokens":777}]}');await pending;
  assert.equal(view.chart,8);assert.equal(view.loading,false);assert.equal(view.failure,'');
});

test('retry text remains readable in both themes and matches the Android catalog retry symbol',()=>{
  for(const [folder,accent,error] of [['base','#4F46E5','#EF4444'],['dark','#818CF8','#FF7773']]){
    const colors=JSON.parse(readFileSync(new URL('../entry/src/main/resources/'+folder+'/element/color.json',import.meta.url),'utf8')).color;
    assert.equal(colors.find(c=>c.name==='profile_retry').value,error);
    assert.equal(colors.find(c=>c.name==='history_active').value,accent);
  }
  const svg=readFileSync(new URL('../entry/src/main/resources/base/media/profile_retry.svg',import.meta.url),'utf8');
  assert.match(svg,/A7.1 7.1 0 1 0 17.1 12.2 M16.9 3.7 V7.8 H12.7/);
  const button=source('components/ProfileRetryAction');
  assert.match(button,/backgroundColor\(Color.Transparent\)/);
  assert.match(button,/minHeight:48,minWidth:48/);
  for(const page of ['Profile','Billing','PurchasePlans','ModelPricing','TokenActivity']){
    const content=source('pages/'+page);
    assert.match(content,/ProfileRetryAction\(\{/);
    assert.doesNotMatch(content,/Button\(this\.(tr|t)\([^\n]*?(重新加载|重试|去登录)/);
  }
});

function retryClick(view,file,id,globals={}){
  const src=source('pages/'+file);
  const start=src.indexOf("ProfileRetryAction({controlId:'"+id+"'");
  assert.ok(start>=0,id);
  const arg=src.slice(start+'ProfileRetryAction('.length,src.indexOf('}})',start)+2);
  const action=runInNewContext(stripTypeScriptTypes('(function(){return ('+arg+')})'),{analytics,...globals}).call(view);
  assert.equal(action.controlId,id);
  return action.action;
}

test('pricing and subscription catalog taps leave the failure state, retry once and restore the loaded page',async()=>{
  for(const [page,key] of [['ModelPricing','pricing-retry'],['PurchasePlans','plan-retry']]){
    const src=source('pages/'+page);
    const reload=src.match(/  private async reload\(\):Promise<void> \{[\s\S]*?\n  \}/)[0];
    const store={plans:[{id:'one',serverDriven:true}],baseline:[],expiresAt:0};
    let calls=0;
    const read=async()=>{if(++calls===1)throw Error('offline');return store};
    const view=runInNewContext(stripTypeScriptTypes('new class {\n'+reload+'}'),{
      loadCatalog:read,loadPurchasePlans:read,clearTimeout(){},setTimeout(){return 1}
    });
    Object.assign(view,{epoch:0,plans:[],selected:'one',language:'zh-Hans',tr:s=>s,t:s=>s,
      chosen:()=>undefined,updatePrices(){this.plans=this.catalog},scheduleExpiry(){}});
    await view.reload();assert.equal(view.failed,true);
    const onClick=retryClick(view,page,key);
    onClick();onClick();
    assert.equal(view.failed,false);await setImmediate();
    assert.equal(calls,2);
    if(page==='ModelPricing')assert.equal(view.catalog,store);
    else{assert.equal(view.busy,false);assert.equal(view.plans,store.plans);}
  }
});

test('billing routes expired credentials to sign-in, retries the list or reloads only the current invoice',async()=>{
  const calls=[],first={orderNo:'example'};
  const view={tr:v=>v,loading:false,failure:'offline',reload:()=>calls.push('list'),detailError:'failed',
    orders:[first],loadDetail:row=>calls.push(row.orderNo)};
  const click=retryClick(view,'Billing','billing-retry',{billingLoginExpired:'expired',signInFromProfile:async page=>calls.push(page)});
  click();view.failure='expired';click();
  const detail=retryClick(view,'Billing','invoice-retry');
  detail();view.orders=[];detail();
  assert.deepEqual(calls,['list','Billing','example']);
});
