import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import {sharePanel} from './fixtures/share-panel.mjs';
import test from 'node:test';
import { teamCredits, teamQuotaFraction, workspaceProfilePath, workspaceTeamId } from '../entry/src/main/ets/model/Workspace.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { activityChart } from '../entry/src/main/ets/model/TokenActivity.ts';

const source = path => readFileSync(new URL('../entry/src/main/ets/'+path+'.ets',import.meta.url),'utf8');
const errors = source('components/UsageFailure').replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
class BusinessReadUnauthorized extends Error {}
function handlers(file,names,globals={}) {
  const lines=source(file).split('\n');
  const methods=names.flatMap(name=>{
    const start=lines.findIndex(line=>new RegExp('^  (private )?(async )?'+name+'[(]').test(line));
    assert.ok(start>=0,name);
    const end=lines[start].endsWith('}') ? start : lines.indexOf('  }',start+1);
    assert.ok(end>=start,name);
    return lines.slice(start,end+1);
  });
  return runInNewContext(stripTypeScriptTypes(errors+'\nnew class {\n'+methods.join('\n')+'\n}'),{
    workspaceProfilePath,workspaceTeamId,clearTimeout,wechatCheckoutAvailable:false,fetchTrial:async()=>undefined,json:{parse:JSON.parse,BigIntMode:{PARSE_AS_BIGINT:1}},analytics,BusinessReadUnauthorized,$r:value=>value,localPreview:false,...globals
  });
}

test('team quota bar shows the remaining share and handles zero and excess balances',()=>{
  assert.equal(teamQuotaFraction('25','100'),.25);
  assert.equal(teamQuotaFraction(25,0),0);
  assert.equal(teamQuotaFraction(-1,100),0);
  assert.equal(teamQuotaFraction(105,100),1);
});

test('team profile and drawer use matching workspace data and skip personal subscriptions',async()=>{
  const connection={owner:'user:enterprise:42'}, requests=[];
  const team={enterpriseId:42,enterpriseName:'Studio',role:'member',
    permissions:{manageEnterprise:false},memberQuota:{remaining:7974.59,limit:8000}};
  const globals={
    AppStorage:{get:()=>connection},accountService:{},profileName:v=>v,profileAvatar:v=>v,teamCredits,
    historyRequest:()=>async path=>{
      requests.push(path);
      return JSON.stringify({enterpriseContext:team});
    }
  };
  const page=handlers('pages/Profile',['loadSummary'],globals);
  Object.assign(page,{generation:0,balanceRevision:0});
  await page.loadSummary();
  assert.equal(page.team.enterpriseName,'Studio');
  assert.equal(page.balance,'7,974.59 / 8,000');
  const drawer=handlers('components/SessionDrawer',['loadAccount','subtitle'],globals);
  Object.assign(drawer,{connection,active:true,profileRevision:0});
  await drawer.loadAccount();
  assert.equal(drawer.subtitle(),'Studio');
  assert.deepEqual(requests,['/api/user/profile','/api/user/profile']);

  team.enterpriseId=43;
  page.team=undefined;
  await page.loadSummary();
  assert.equal(page.summaryFailed,true);
  assert.equal(page.team,undefined);
});

test('profile resumes refresh once, internal returns refresh balance and hidden usage skips background reads',async()=>{
  const connection={}, requests=[];
  const page=handlers('pages/Profile',['onPageShow','onPageHide','rememberSection','loadSummary','accountChanged','refreshTrial'],{
    AppStorage:{get:()=>connection,setOrCreate(){}},accountService:{},profileName:v=>v,summaryBalance:String,
    historyRequest:()=>async path=>{ requests.push(path);return '{"totalCreditsRemaining":3}'; }
  });
  Object.assign(page,{page:'我的',generation:0,balanceRevision:0,bars:{hide(){}},refreshProfileBars(){},resetGesture(){}});
  page.onPageShow();page.onPageShow();await setImmediate();
  assert.deepEqual(requests,['/api/user/profile-summary','/api/subscription']);
  page.onPageHide();page.accountChanged();await setImmediate();assert.equal(requests.length,2);
  page.onPageShow();await setImmediate();assert.equal(requests.length,4);
  page.page='语言';page.rememberSection();await setImmediate();assert.equal(requests.length,4);
  page.page='我的';page.rememberSection();await setImmediate();assert.equal(requests.length,6);
  page.onPageHide();page.returningFromPlans=true;page.onPageShow();await setImmediate();
  assert.equal(requests.length,8);
  const usage=handlers('components/ProfileUsage',['refreshVisible']);
  let reads=0;
  usage.reload=()=>reads++;
  usage.pageVisible=false;usage.refreshVisible();assert.equal(reads,0);
  usage.pageVisible=true;usage.refreshVisible();assert.equal(reads,1);
});

function activity(read,globals={}) {
  const connection={owner:'one'};
  const page=handlers('pages/TokenActivity',['load','activityMode','choose','generate','share','onPageShow','onPageHide'],{
    AppStorage:{get:()=>connection},readUsage:read,accountService:{},activityChart,...sharePanel(globals.systemShare),...globals
  });
  return Object.assign(page,{ctx:()=>({}),bars:{page(){},hide(){}},epoch:0,mode:'每日',language:'en'});
}
const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const payload=JSON.stringify({daily:[{date:today,totalTokens:5}]});
test('returning to Token activity reloads once and retains the preview or peak dialog bar layer',async()=>{
  let reads=0,bars=0;
  const page=activity(async()=>{reads++;return payload;});
  page.bars={page(){bars++},hide(){bars--}};
  page.onPageShow();await setImmediate();
  for (const key of ['preview','peakInfoOpen']) {
    page[key]=true;page.onPageHide();page.onPageShow();await setImmediate();
    assert.equal(reads,1);assert.equal(bars,1);page[key]=false;
  }
  page.onPageHide();page.onPageShow();await setImmediate();
  assert.equal(reads,2);assert.equal(bars,1);
});

test('refresh failure preserves the valid chart and source data but prevents sharing until recovery',async()=>{
  let result=payload,renders=0;
  const page=activity(async()=>{if(result instanceof Error)throw result;return result;},{
    renderActivityCard:async()=>{renders++;return 'card.png';}
  });
  await page.load();const chart=page.chart;
  result=new Error('network');await page.load();
  assert.equal(page.chart,chart);assert.ok(page.failure);
  await page.generate();assert.equal(renders,0);
  result='{"daily":[{}]}';await page.load();page.choose('每周');
  assert.equal(page.chart.total,5);assert.ok(page.failure);
  result=payload;await page.load();assert.equal(page.failure,'');
  await page.generate();assert.equal(renders,1);assert.equal(page.preview,true);
  result=new BusinessReadUnauthorized();await page.load();
  assert.equal(page.chart,undefined);assert.equal(page.days.length,0);assert.equal(page.preview,false);
});

test('generation failure remains inline until retry and failed system sharing can retry in the preview',async()=>{
  let attempt=0;
  const page=activity(async()=>payload,{
    renderActivityCard:async()=>{if(!attempt++)throw Error('render');return 'card.png';},
    fileUri:{getUriFromPath:path=>path},systemShare:{SharedData:class {constructor(){throw Error('unavailable')}}}
  });
  page.tr=s=>s;
  await page.load();await page.generate();assert.equal(page.shareFailed,true);
  page.choose('每周');assert.equal(page.shareFailed,true);
  await page.generate();assert.equal(page.shareFailed,false);
  await page.share();assert.equal(page.previewFailed,false);
  page.previewLoaded=true;
  await page.share();assert.equal(page.previewFailed,true);
  assert.equal(page.sharing,false);assert.equal(page.preview,true);assert.equal(page.shareFailed,false);
});

test('activity cards use the current masked account and discard a render after account change',async()=>{
  let complete;
  const removed=[],names=[];
  const page=activity(async()=>payload,{
    accountService:{accountDisplay:async()=>({name:'new masked display'})},
    renderActivityCard:async(_ctx,_chart,name)=>{names.push(name);return new Promise(resolve=>{complete=resolve;});},
    fileIo:{unlink:async path=>removed.push(path)}
  });
  page.name='stale route display';
  await page.load();
  const call=page.generate();await setImmediate();
  page.epoch++;
  complete('obsolete.png');await call;
  assert.deepEqual(names,['new masked display']);assert.deepEqual(removed,['obsolete.png']);
  assert.ok(!page.preview);assert.equal(page.generating,false);
});

test('a share controller in flight blocks repeated taps and does not report failure in a later preview',async()=>{
  let fail,calls=0;
  const page=activity(async()=>payload,{
    fileUri:{getUriFromPath:path=>path},systemShare:{SharedData:class{},ShareController:class {
      show(){calls++;return new Promise((_,reject)=>{fail=reject;});}
    }}
  });
  Object.assign(page,{preview:true,previewLoaded:true,previewPath:'old.png',tr:s=>s});
  const first=page.share();await page.share();
  assert.equal(calls,1);
  page.previewPath='next.png';fail(new Error('dismissed'));await first;
  assert.equal(page.previewFailed,false);assert.equal(page.sharing,false);
});

test('activity statistics send stable modes, ignore reselection and suppress duplicate generation',async()=>{
  const log=recordingAnalytics();
  const page=activity(async()=>payload,{analytics:log,renderActivityCard:async()=>'/private/account.png'});
  await page.load();
  for(const choice of ['每日','每周','每周','累计'])page.choose(choice);
  await Promise.all([page.generate(),page.generate()]);
  assert.deepEqual(log.events.map(({action,fields})=>[action,fields.operation,fields.activity_mode]),[
    ['usage_action','change_mode','weekly'],['usage_action','change_mode','cumulative'],
    ['usage_action','generate_share_image','cumulative']
  ]);
  assert.doesNotMatch(JSON.stringify(log.events),/private|account\.png/);
});

test('returning to My Profile while a read is pending coalesces one refresh after a stale failure',async()=>{
  const connection={},requests=[];
  let fail;
  const page=handlers('pages/Profile',['onPageShow','onPageHide','rememberSection','loadSummary','accountChanged','refreshTrial'],{
    AppStorage:{get:()=>connection,setOrCreate(){}},accountService:{},profileName:v=>v,summaryBalance:String,
    historyRequest:()=>async path=>{
      requests.push(path);
      if(requests.length===1) return new Promise((_,reject)=>{fail=reject});
      return path.endsWith('profile-summary') ? '{"totalCreditsRemaining":37}' : '{"planId":"current"}';
    }
  });
  Object.assign(page,{page:'我的',generation:0,balanceRevision:0,bars:{hide(){}},refreshProfileBars(){},resetGesture(){}});
  page.onPageShow(); await setImmediate();
  for(const section of ['语言','帮助与反馈']) {
    page.page=section; page.rememberSection();
    page.page='我的'; page.rememberSection();
  }
  assert.equal(requests.length,1);
  fail(Error('offline')); await setImmediate();
  assert.deepEqual(requests,['/api/user/profile-summary','/api/user/profile-summary','/api/subscription']);
  assert.equal(page.balance,'37');
  assert.equal(page.plan.planId,'current');
  assert.equal(page.summaryFailed,false);
  assert.equal(page.loadingSummary,false);
});

test('a queued profile refresh cannot leak into a hidden page or another account',async()=>{
  for(const switchAccount of [false,true]) {
    let connection={owner:'original'},complete;
    const reads=[];
    const page=handlers('pages/Profile',['onPageShow','onPageHide','rememberSection','loadSummary','accountChanged','refreshTrial'],{
      AppStorage:{get:()=>connection,setOrCreate(){}},accountService:{},profileName:v=>v,summaryBalance:String,
      historyRequest:conn=>async path=>{
        if(!path.endsWith('profile-summary')) return '{}';
        reads.push(conn.owner);
        if(reads.length===1) return new Promise(resolve=>{complete=resolve});
        return '{"totalCreditsRemaining":18}';
      }
    });
    Object.assign(page,{page:'我的',generation:0,balanceRevision:0,bars:{hide(){}},refreshProfileBars(){},resetGesture(){}});
    page.onPageShow(); await setImmediate();
    page.page='语言';page.rememberSection();page.page='我的';page.rememberSection();
    if(switchAccount) {
      page.connection=connection={owner:'replacement'};
      page.accountChanged();
    } else page.onPageHide();
    complete('{"totalCreditsRemaining":1}');
    await setImmediate();
    if(!switchAccount) {
      assert.deepEqual(reads,['original']);
      page.onPageShow();await setImmediate();
    }
    assert.deepEqual(reads,['original',connection.owner]);
    assert.equal(page.balance,'18');
  }
});
