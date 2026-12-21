import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const component = name=>readFileSync(new URL('../entry/src/main/ets/components/'+name+'.ets',import.meta.url),'utf8');

test('desktop retry controls do not fall through to the default Harmony button colours',()=>{
  for(const name of ['SessionHistory','ConversationTimeline','DeviceSetup','DrawerAgentDirectory',
    'HomeAgentChooser','SessionFiles','ArtifactCard','ConversationDecisions']) {
    assert.doesNotMatch(component(name),/Button\((?:this\.tr|interfaceText)\('[^']*(?:重试|重新加载)'/,name);
  }
  const state=component('ReadStateContent');
  assert.match(state,/backgroundColor\(\$r\('app\.color\.primary_action_surface'\)\)/);
  assert.match(state,/fontColor\(\$r\('app\.color\.primary_action_text'\)\)/);
  assert.match(state.slice(state.indexOf('export struct ReadRetryRow')),/backgroundColor\(Color\.Transparent\)/);
  assert.match(component('SessionFiles'),/ReadRetryRow\(\{[^}]*controlId:'files-retry'/);
  assert.match(component('ArtifactCard'),/id\('retry-original'\)[\s\S]{0,200}backgroundColor\(Color\.Transparent\)/);
  assert.match(component('DeviceSetup'),/ReadStateContent\(\{[^}]*controlId:'device-reload'[^}]*retryEnabled:this.canRefresh\(\)/);
});

test('manual approval-state retries supersede the timer and ignore a second tap or stale account',async()=>{
  const source=component('ConversationDecisions');
  const method=source.slice(source.indexOf('  private async retryStatus'),source.indexOf('  private request('));
  const cleared=[];
  const retry=runInNewContext(stripTypeScriptTypes('class Control {\n'+method+'\n}\nControl.prototype.retryStatus'),
    {clearTimeout:timer=>cleared.push(timer)});
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  let attempts=0;
  const state={conn:{},stale:true,busy:false,retrying:false,timer:7,refresh:()=>{attempts++;return pending;}};
  const request=retry.call(state);
  await retry.call(state);
  assert.deepEqual(cleared,[7]);
  assert.equal(state.retrying,true);
  finish();await request;
  assert.equal(state.retrying,false);
  await retry.call({...state,conn:undefined});
  await retry.call({...state,busy:true});
  await retry.call({...state,stale:false});
  assert.equal(attempts,1);
});
