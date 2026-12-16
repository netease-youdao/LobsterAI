import {recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {CloudReadFailure} from '../entry/src/main/ets/model/CloudFailure.ts';
import {CloudTaskPages,cloudAccess} from '../entry/src/main/ets/model/CloudTasks.ts';
import {blockingSearchError,mergeSearchResults,searchTasks} from '../entry/src/main/ets/model/TaskSearch.ts';

const source=readFileSync(new URL('../entry/src/main/ets/components/TaskSearch.ets',import.meta.url),'utf8');
const methods=source.slice(source.indexOf('  private readErrorDialog'),source.indexOf('  aboutToAppear()'))
  .replace(/@\w+(?:\('[^']+'\))? /g,'');
const code=stripTypeScriptTypes('new class {\n'+methods+'\n}');
const caps={environmentId:'test',protocolVersions:[1]};
const conn=(login=1)=>({owner:'a',origin:'test',login});
const row=id=>({id,title:'task '+id});
const page=(id,nextCursor)=>({items:[row(id)],nextCursor});
function fixture(){
  const requests=[],opens=[],watchers=[],timers=new Map();
  let n=0;
  const state={conn:conn(),desktop:[row('local')],reads:0,taps:0,scrolls:0,
    respond:path=>path==='capabilities'?caps:page('first','page 2')};
  const analytics=recordingAnalytics();
  state.tracked=analytics.events;
  const view=runInNewContext(code,{analytics,
    CloudReadFailure,CloudTaskPages,cloudAccess,blockingSearchError,mergeSearchResults,searchTasks,
    cloudRead:c=>async path=>{
      requests.push(path);
      return JSON.stringify(await state.respond(path,c));
    },
    businessFormsConnection:()=>state.conn,sameBusinessLogin:(a,b)=>a.login===b.login,
    playTapFeedback(){state.taps++},
    setTimeout(fn,ms){timers.set(++n,{fn,ms});return n},clearTimeout:id=>timers.delete(id),
    Scroller:class {scrollEdge(){state.scrolls++}},Edge:{Top:0},
    router:{pushUrl(args){opens.push(args.params);return state.open?.()}},
    TextInputController:class {stopEditing(){}},
    CloudActivityWatch:class {watch(c,access,busy,refresh){watchers.push({c,access,busy,refresh})}stop(){}}
  });
  view.readTasks=()=>{state.reads++;if(state.offline)throw new Error('cache');return state.desktop};
  view.mounted=true;
  view.source=state.conn;
  return {view,state,requests,opens,watchers,timers};
}

test('catalog updates respect IME and debounce, and a submitted search runs once',()=>{
  const {view,state,timers}=fixture();
  view.runSearch();
  view.change('ta',{value:'ta'});
  view.desktopChanged();view.submit();
  assert.equal(state.reads,1);
  view.change('task');
  view.desktopChanged();
  assert.equal(state.reads,1);
  assert.equal([...timers.values()][0].ms,200);
  view.submit();view.submit();
  assert.equal(timers.size,0);
  assert.equal(state.reads,2);
  assert.equal(view.loaded,'task');
  view.change('nothing');view.submit();
  assert.equal(view.rows().length,0);
  assert.equal(state.scrolls,2);
});

test('changing scope clears old rows even during composition, and partial errors stay nonblocking',async()=>{
  const {view,state}=fixture();
  await view.discover();
  view.runSearch();
  state.offline=true;
  view.desktopChanged();
  assert.equal(view.failed,true);
  assert.equal(view.rows().length,2);
  assert.equal(view.blockingError(),'');
  view.change('a',{value:'a'});
  view.chooseScope('电脑');view.chooseScope('电脑');
  assert.equal(state.taps,1);
  assert.equal(view.rows().length,0);
  assert.equal(view.failed,false);
  view.change('a');view.submit();
  assert.equal(view.blockingError(),'本地任务读取失败，请重试');
  view.chooseScope('云端');
  assert.equal(view.blockingError(),'');
  assert.equal(view.rows()[0].id,'first');
});

test('negative cloud discovery after choosing cloud restores desktop results instead of an empty list',async()=>{
  const {view,state}=fixture();
  state.respond=()=>({protocolVersions:[]});
  view.runSearch();
  const pending=view.discover();
  view.chooseScope('云端');
  await pending;
  assert.equal(view.cloudAvailable,false);
  assert.equal(view.scope,'全部');
  assert.equal(view.rows()[0].id,'local');
});

test('a renewed login retains the search, consumes the pending page once and binds the new notification source',async()=>{
  const {view,state,requests,watchers}=fixture();
  await view.discover();
  view.chooseScope('云端'); view.change('task'); view.submit();
  state.respond=()=>page('second','next');
  const pending=view.loadCloud(true);
  state.conn=conn();view.sourceChanged();
  await Promise.all([pending,view.loadCloud(true)]);
  assert.equal(view.scope,'云端');
  assert.equal(view.loaded,'task');
  assert.equal(view.pages.cursor,'next');
  assert.deepEqual(view.cloudRows.map(r=>r.id),['first','second']);
  assert.equal(watchers.at(-1).c,state.conn);
  assert.deepEqual(requests,['capabilities','tasks','tasks?cursor=page%202']);
});

test('re-login under the same owner invalidates pending requests, previous rows, query and errors',async()=>{
  const {view,state,timers}=fixture();
  await view.discover();
  view.runSearch();view.change('secret');
  view.chooseScope('电脑');view.change('new');
  state.respond=()=>page('stale');
  const pending=view.loadCloud(true);
  state.conn=conn(2);state.desktop=[];state.offline=true;
  state.respond=()=>({protocolVersions:[]});
  view.sourceChanged();
  await pending;
  assert.equal(timers.size,0);
  assert.equal(view.loaded,'');assert.equal(view.query,'');
  assert.equal(view.scope,'全部');
  assert.equal(view.rows().length,0);
  assert.equal(view.cloudRows.length,0);
});

test('pagination failure retains visible matches and retries a live cursor or restarts on expiry',async()=>{
  for(const status of [410,503]){
    const {view,state,requests}=fixture();
    await view.discover();
    state.respond=()=>{throw new CloudReadFailure(status)};
    await view.loadCloud(true);
    assert.equal(view.cloudFailed,true);
    assert.equal(view.rows().length,1);
    state.respond=()=>page('second');
    await view.loadCloud(view.failedMore);
    await view.loadCloud(true);
    assert.equal(view.cloudFailed,false);
    assert.equal(view.rows().length,status===410?1:2);
    assert.deepEqual(requests,['capabilities','tasks','tasks?cursor=page%202',status===410?'tasks':'tasks?cursor=page%202']);
  }
});

test('opening a row resolves current metadata and ignores a second tap or stale route failure after account switch',async()=>{
  const {view,state,opens}=fixture();
  await view.discover();
  state.open=()=>Promise.reject(new Error('route'));
  const previous={...view.cloudRows[0],title:'old',composerWhileLoading:true};
  const open=view.open(previous);
  const second=view.open(previous);
  state.conn=conn(2);view.sourceChanged();
  await Promise.all([open,second]);
  assert.equal(opens.length,1);
  assert.equal(opens[0].title,'task first');
  assert.equal(opens[0].composerWhileLoading,false);
  assert.equal(view.opening,'');
});

test('failed cloud discovery recovers through the visible watcher and binds renewed credentials',async()=>{
  const {view,state,watchers,requests}=fixture();
  view.hasDesktop=false;
  state.respond=()=>{throw new CloudReadFailure(503)};
  await view.discover();
  assert.equal(view.blockingError(),'任务同步失败');
  assert.equal(watchers[0].access,undefined);
  state.respond=path=>path==='capabilities'?caps:page('recovered');
  const retry=watchers[0].refresh();
  state.conn=conn();view.sourceChanged();
  await retry;
  assert.deepEqual(requests,['capabilities','capabilities','tasks']);
  assert.equal(view.blockingError(),'');
  assert.equal(view.rows()[0].id,'recovered');
  assert.equal(watchers.at(-1).c,state.conn);
});

test('a failed desktop read keeps rows for an unchanged keyword and clears them for a different keyword',()=>{
  const {view,state}=fixture();
  view.change('task');view.submit();
  state.offline=true;
  view.desktopChanged();
  assert.equal(view.failed,true);
  assert.equal(view.rows().length,1);
  view.change('another');view.submit();
  assert.equal(view.rows().length,0);
  assert.equal(view.blockingError(),'本地任务读取失败，请重试');
  state.offline=false;state.desktop=[row('another')];
  view.retrySearch();
  assert.equal(view.blockingError(),'');
  assert.equal(view.rows()[0].id,'another');
});

test('search counts submitted results once per edit and never includes the query or task title',()=>{
  const {view,state}=fixture();
  state.desktop=[{id:'private-id',title:'sensitive query title'}];
  view.runSearch();
  view.change('sensitive query');view.submit();view.submit();
  view.desktopChanged();
  const events=state.tracked.filter(e=>e.action==='search_action');
  assert.deepEqual(events.map(e=>e.fields.stage),['start','end']);
  assert.equal(events[1].fields.result_count,'1');
  assert.equal(events[1].fields.operation_id,events[0].fields.operation_id);
  assert.doesNotMatch(JSON.stringify(events),/sensitive|private-id|title/);
});

test('switching to cloud mid-composition no longer displays matches for a previous query',async()=>{
  const {view,state}=fixture();
  await view.discover();
  view.change('first');view.submit();
  assert.equal(view.rows().length,1);
  const reads=state.reads;
  view.change('different',{value:'different'});
  view.chooseScope('云端');
  assert.equal(view.rows().length,0);
  assert.equal(state.reads,reads);
  view.change('first');view.submit();
  assert.equal(view.rows().length,1);
});
