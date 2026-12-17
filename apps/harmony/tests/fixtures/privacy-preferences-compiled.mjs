import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import test from 'node:test';

const root=join(process.env.LOBSTER_HARMONY_BUILD??'.','entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets');
const source=readFileSync(join(root,'components/ProfilePrivacy.ts'),'utf8').replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
const compiled=stripTypeScriptTypes(source,{mode:'transform'});
function fixture(){
  const store={value:undefined,getSync(_key,d){return this.value??d;},putSync(_key,value){this.value=value;},flush:async()=>{}};
  const errors=[],permissions=[];
  const proto=runInNewContext(compiled+';ProfilePrivacy.prototype',{analytics:{permissionChanged:v=>permissions.push(v)},ViewPU:class{},preferences:{getPreferencesSync:()=>store}});
  const view={ctx:()=>({}),readAnalytics:proto.readAnalytics,setAnalytics:proto.setAnalytics,tr:s=>s,
    getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>errors.push(message)})})};
  return {view,store,errors,permissions};
}
test('analytics read error leaves the control unavailable until working preferences can be read',async()=>{
  const {view,store}=fixture();
  view.readAnalytics();
  assert.equal(view.analytics,true);
  const read=store.getSync;
  store.getSync=()=>{throw Error('busy');};
  view.readAnalytics();
  assert.equal(view.analytics,false);
  assert.equal(view.analyticsUnavailable,true);
  await view.setAnalytics(true);
  assert.equal(store.value,undefined);
  store.getSync=read;store.value=false;view.readAnalytics();
  assert.equal(view.analyticsUnavailable,false);assert.equal(view.analytics,false);
});
test('failed preference persistence restores the prior choice in the view and shared store',async()=>{
  const {view,store,errors}=fixture();
  store.value=false;
  view.readAnalytics();
  store.flush=async()=>{throw Error('write failed');};
  await view.setAnalytics(true);
  assert.equal(store.value,false);assert.equal(view.analytics,false);assert.equal(view.savingAnalytics,false);
  assert.deepEqual(errors,['统计设置保存失败']);
  store.putSync=()=>{throw Error('busy');};
  await view.setAnalytics(true);
  assert.equal(view.analytics,false);assert.equal(errors.length,2);
});
test('the analytics control cannot submit a second write before the current change settles',async()=>{
  const {view,store}=fixture();
  view.readAnalytics();
  let finish;
  store.flush=()=>new Promise(resolve=>{finish=resolve;});
  const pending=view.setAnalytics(false);
  assert.equal(view.savingAnalytics,true);
  await view.setAnalytics(true);
  finish();await pending;
  assert.equal(store.value,false);assert.equal(view.savingAnalytics,false);
});

test('opt out cancels analytics before disk writes and opt in waits for a successful flush',async()=>{
  const {view,store,permissions}=fixture();
  view.readAnalytics();
  let done;
  store.flush=()=>new Promise(resolve=>{done=resolve});
  const off=view.setAnalytics(false);
  assert.equal(permissions.at(-1),false);
  done(); await off;
  permissions.length=0;
  const on=view.setAnalytics(true);
  assert.equal(permissions.includes(true),false);
  done(); await on;
  assert.equal(permissions.at(-1),true);
});
