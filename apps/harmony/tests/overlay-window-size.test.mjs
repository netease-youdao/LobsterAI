import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../entry/src/main/ets/entryability/EntryAbility.ets',import.meta.url),'utf8');
const abilityCode=stripTypeScriptTypes(source.replace(/^import .*$/gm,'').replace('export default class','class'));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const noop=()=>{};

function makeWindow() {
  const observer=new EventEmitter();
  const main=new EventEmitter();
  const ui={getUIObserver:()=>observer,density:3,px2vp:n=>n/ui.density};
  const rect={width:1080,height:2160};
  main.getWindowProperties=()=>({windowRect:rect});
  main.getUIContext=()=>ui;
  const stage={getMainWindowSync:()=>main,loadContent:async()=>{}};
  return {stage,main,ui,rect,observer};
}

function fixture() {
  const data=new Map();
  const ability=runInNewContext(abilityCode+'\nnew EntryAbility()',{
    window:{AvoidAreaType:{TYPE_KEYBOARD:1}},UIAbility:class {},AdaptiveOrientation:class { attach(){} refresh(){} detach(){} },
    AppStorage:{setOrCreate:(key,value)=>data.set(key,value)},restoreTheme:noop,bindThemeWindow:noop,
    releaseThemeWindow:noop,restoreLanguage:noop,applyFont:noop,readFont:noop,updateSystemBars:noop,
    console:{warn:noop}
  });
  ability.context={getApplicationContext:()=>({eventHub:{emit:noop}})};
  const size=()=>['overlayWindowWidth','overlayWindowHeight','overlayLandscape'].map(key=>data.get(key));
  return {ability,size,data,...makeWindow()};
}

test('API 12 per-window density updates reflow overlays without a resize, even before px2vp catches up',async()=>{
  const {ability,size,stage,observer,main,rect,ui}=fixture();
  ability.onWindowStageCreate(stage);
  await tick();
  assert.deepEqual(size(),[360,720,false]);
  assert.equal(main.listenerCount('displayIdChange'),0);
  observer.emit('densityUpdate',{context:ui,density:2});
  assert.deepEqual(size(),[540,1080,false]);
  ui.density=2;
  Object.assign(rect,{width:2160,height:1080});
  main.emit('windowSizeChange',rect);
  assert.deepEqual(size(),[1080,540,true]);
  observer.emit('densityUpdate',{context:ui,density:3});
  assert.deepEqual(size(),[720,360,true]);
});

test('foreground and configuration changes recover after a transient or missing window event',async()=>{
  const {ability,size,stage,observer,main,ui}=fixture();
  observer.on=()=>{throw Error('observer unavailable')};
  ability.onWindowStageCreate(stage);
  await tick();
  main.emit('windowSizeChange',{width:0,height:0});
  assert.deepEqual(size(),[360,720,false]);
  const get=main.getWindowProperties;
  main.getWindowProperties=()=>{throw Error('window moving')};
  ability.onConfigurationUpdate({});
  assert.deepEqual(size(),[360,720,false]);
  main.getWindowProperties=get;
  ui.density=1.5;
  ability.onForeground();
  assert.deepEqual(size(),[720,1440,false]);
  ui.density=2.25;
  ability.onConfigurationUpdate({});
  assert.deepEqual(size(),[480,960,false]);
});

test('destroy releases only our listeners and stale size callbacks cannot overwrite a replacement stage',async()=>{
  const {ability,size,stage,main,observer}=fixture();
  observer.on('densityUpdate',noop);
  main.on('windowSizeChange',noop);
  ability.onWindowStageCreate(stage);
  await tick();
  const staleResize=main.listeners('windowSizeChange')[1];
  const staleDensity=observer.listeners('densityUpdate')[1];
  ability.onWindowStageDestroy();
  assert.deepEqual(main.listeners('windowSizeChange'),[noop]);
  assert.deepEqual(observer.listeners('densityUpdate'),[noop]);
  const next=makeWindow();
  next.ui.density=2;
  ability.onWindowStageCreate(next.stage);
  await tick();
  staleResize({width:10,height:20});
  staleDensity({density:1});
  assert.deepEqual(size(),[540,1080,false]);
});

test('a late page load does not install observers on a destroyed window',async()=>{
  const {ability,size,stage,main,observer}=fixture();
  let finish;
  stage.loadContent=()=>new Promise(resolve=>{finish=resolve});
  ability.onWindowStageCreate(stage);
  ability.onWindowStageDestroy();
  finish();
  await tick();
  assert.equal(main.listenerCount('windowSizeChange'),0);
  assert.equal(observer.listenerCount('densityUpdate'),0);
  assert.deepEqual(size(),[undefined,undefined,undefined]);
});

test('a replacement stage releases prior observers and only active density updates recheck orientation',async()=>{
  const {ability,stage,main,observer,size}=fixture();
  let updates=0;
  ability.orientation.refresh=()=>{updates++;};
  ability.onWindowStageCreate(stage);
  await tick();
  const staleDensity=observer.listeners('densityUpdate')[0];
  observer.emit('densityUpdate',{density:2});
  assert.equal(updates,1);
  const replacement=makeWindow();
  ability.onWindowStageCreate(replacement.stage);
  await tick();
  assert.equal(main.listenerCount('windowSizeChange'),0);
  assert.equal(observer.listenerCount('densityUpdate'),0);
  replacement.observer.emit('densityUpdate',{density:1.5});
  staleDensity({density:1});
  assert.equal(updates,2);
  assert.deepEqual(size(),[720,1440,false]);
  ability.onWindowStageDestroy();
  assert.equal(replacement.observer.listenerCount('densityUpdate'),0);
});

test('both detail footers follow actual keyboard coverage across resume and release',async()=>{
  const {ability,stage,main,data}=fixture();
  let height=0;
  main.getWindowAvoidArea=()=>({bottomRect:{height}});
  ability.onWindowStageCreate(stage);
  await tick();
  assert.equal(data.get('keyboardVisible'),false);
  main.emit('keyboardHeightChange',480);
  assert.equal(data.get('keyboardVisible'),true);
  ability.onForeground();
  assert.equal(data.get('keyboardVisible'),false);
  const stale=main.listeners('keyboardHeightChange')[0];
  ability.onWindowStageDestroy();
  assert.equal(main.listenerCount('keyboardHeightChange'),0);
  stale(480);
  assert.equal(data.get('keyboardVisible'),false);
});
