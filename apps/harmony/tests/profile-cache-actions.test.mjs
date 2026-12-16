import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';

const source=readFileSync(new URL('../entry/src/main/ets/components/ProfileCacheRow.ets',import.meta.url),'utf8');
const handlers=source.match(/  private async refresh\(\)[\s\S]*?\n  }/)[0]+
  source.match(/  aboutToDisappear\(\)[\s\S]*?\n  private total\(\)[^\n]*/)[0]+
  source.match(/  private primaryLabel\(\)[\s\S]*?\n  private proceed\(\)[\s\S]*?\n  }/)[0];
function dialog(sizes){
  const Cache=runInNewContext(stripTypeScriptTypes('class Cache { '+handlers+' }\nCache',{mode:'transform'}));
  const view=new Cache();
  const calls=[];
  Object.assign(view,{sizes,scanRevision:0,scanning:false,language:'en',tr:key=>interfaceText(key,view.language),
    canAct:()=>true,bars:{hide(){}},controller:{close:()=>calls.push('close')},clear:()=>calls.push('clear')});
  return {view,calls};
}
test('empty cache offers Got it in English and only dismisses',()=>{
  const {view,calls}=dialog([0,0,0]);
  assert.equal(view.primaryLabel(),'Got it');
  view.language='zh-Hans';
  assert.equal(view.primaryLabel(),'知道了');
  view.proceed();
  assert.deepEqual(calls,['close']);
});
test('failed scan can retry and repeated taps never start two clears',async()=>{
  const {view,calls}=dialog([-1,123,0]);
  let finish;
  view.scan=()=>new Promise(resolve=>{finish=resolve;});
  assert.equal(view.primaryLabel(),'Retry');
  view.proceed();view.proceed();
  assert.equal(view.scanning,true);
  assert.deepEqual(calls,[]);
  finish({conversations:0,files:123,temporary:0});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(view.primaryLabel(),'Clear Cache');
  view.proceed();view.proceed();
  assert.deepEqual(calls,['close','clear']);
});
test('dismissal ignores a late cache scan result',async()=>{
  const {view,calls}=dialog([-1,-1,-1]);
  let finish;
  view.scan=()=>new Promise(resolve=>{finish=resolve;});
  const pending=view.refresh();
  view.aboutToDisappear();
  finish({conversations:1,files:2,temporary:3});
  await pending;
  assert.equal(view.total(),-1);
  assert.deepEqual(calls,[]);
});

test('dismissal prevents a queued confirmation from clearing files',()=>{
  const {view,calls}=dialog([1,0,0]);
  view.aboutToDisappear();
  view.proceed();
  assert.deepEqual(calls,[]);
});

test('cancel closes immediately even before the native dialog disappears',()=>{
  const {view,calls}=dialog([32,4,0]);
  view.dismiss();
  view.proceed();
  view.dismiss();
  assert.deepEqual(calls,['close']);
});

test('a closing parent or native dialog cannot retry or clear during its exit animation',()=>{
  for (const sizes of [[20,0,0],[-1,0,0]]) {
    const {view,calls}=dialog(sizes);
    view.canAct=()=>false;
    view.scan=()=>{calls.push('scan');return Promise.resolve({});};
    view.proceed();
    assert.deepEqual(calls,[]);
  }
});

function rowFixture(log=analytics){
  const methods=source.slice(source.indexOf('  private async scan()'),source.lastIndexOf('  build()'));
  const calls=[];
  let finish;
  const maintainCache=(_,remove)=>{
    calls.push(remove?'clear':'scan');
    if(remove) return new Promise(resolve=>{finish=resolve;});
    return Promise.resolve({conversations:2,files:3,temporary:0});
  };
  const row=runInNewContext(stripTypeScriptTypes('new class { '+methods+' }'),{
    analytics:log,maintainCache,displayBytes:n=>n+' B'
  });
  Object.assign(row,{language:'zh-Hans',revision:0,clearing:false,context:()=>({}),tr:text=>text,
    getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>calls.push(message)})})});
  return {row,calls,resolve:result=>finish(result)};
}

test('clearing ignores repeated taps, reports a partial result and rescans the remaining total',async()=>{
  const {row,calls,resolve}=rowFixture();
  const first=row.clear();
  await row.clear();
  assert.deepEqual(calls,['clear']);
  resolve({filesFailed:true});
  await first;
  assert.equal(row.clearing,false);
  assert.equal(row.totalBytes,5);
  assert.deepEqual(calls,['clear','部分内容未能清理，请重试。','scan']);
});

test('leaving the profile during cleanup does not touch a disposed context or rescan it',async()=>{
  const {row,calls,resolve}=rowFixture();
  const first=row.clear();
  row.aboutToDisappear();
  resolve({conversations:2,files:3,temporary:0});
  await first;
  assert.deepEqual(calls,['clear']);
  row.aboutToAppear();
  assert.equal(row.clearing,false);
  assert.deepEqual(calls,['clear','scan']);
});

test('one cache operation is measured per clear, partial failure does not look like success',async()=>{
  const log=recordingAnalytics();
  const {row,resolve}=rowFixture(log);
  const pending=row.clear();await row.clear();resolve({temporaryFailed:true});await pending;
  assert.deepEqual(log.events.map(({action,fields})=>[action,fields.operation,fields.category,fields.outcome]),[
    ['storage_action','clear','caches','started'],['storage_action','clear','caches','partial']
  ]);
});
