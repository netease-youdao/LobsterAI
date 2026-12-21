// Run after a debug assembleHap. Exercise the generated controller with a deterministic window and clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { availableAppVersion, mobileVersionUrl } from '../../entry/src/main/ets/model/AppVersion.ts';

function load(module, name, globals) {
  const root = new URL('../../entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/', import.meta.url);
  const source = readFileSync(new URL(module+'.ts',root),'utf8').replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  return runInNewContext(stripTypeScriptTypes(source,{mode:'transform'})+'\n;'+name,globals);
}

function fixture() {
  const values = new Map(), events = new Map(), timers = new Map(), dialogs = [], launches = [];
  let seq = 0;
  const state = {focused:false,keyboard:0,overlay:false};
  const main = {
    isFocused:()=>state.focused, getWindowAvoidArea:()=>({bottomRect:{height:state.keyboard}}),
    on:(event,callback)=>events.set(event,callback),
    off:(event,callback)=>{ assert.equal(events.get(event),callback);events.delete(event); }
  };
  const ctx = {windowStage:{getMainWindowSync:()=>main}};
  class View {
    getUIContext() { return {getHostContext:()=>ctx,getPromptAction:()=>({})}; }
    createStorageProp(key,value) { return {get:()=>value}; }
    static create(view) { view.controller.content = view.options; }
  }
  const globals = {
    ViewPU:View, SynchedPropertySimpleOneWayPU:class {constructor(val) {this.get=()=>val;}},
    AppStorage:{setOrCreate:(key,value)=>values.set(key,value),get:key=>values.get(key)},
    clearTimeout:id=>timers.delete(id),setTimeout:(fn,ms)=>{ timers.set(++seq,{fn,ms});return seq; },
    window:{AvoidAreaType:{TYPE_KEYBOARD:1}},hasActiveOverlay:()=>state.overlay,
    SystemBarLayer:class {hide(){}}, interfaceText:text=>text, DialogAlignment:{Center:0},
    openUpdatePage:host=>launches.push(host),
    CompactConfirmationDialog:class {
      constructor(parent,options) {this.options=options;}
      setController(controller) {this.controller=controller;}
    },
    CustomDialogController:class {
      constructor(options) {this.options=options;}
      open() {this.options.builder();dialogs.push(this);}
      close() {this.closed=true;this.options.onWillDisappear();}
    }
  };
  const Prompt = load('components/AppUpdatePrompt','AppUpdatePrompt',globals);
  const prompt = new Prompt(null,{version:'1.0.3'});
  const tick = ms => {
    assert.equal(timers.size,1);
    const [[id,timer]]=timers;
    timers.delete(id);assert.equal(timer.ms,ms);timer.fn();
  };
  return {state,events,dialogs,prompt,ctx,timers,tick,values,launches,globals};
}

test('update waits for focus, keyboard and sheets, does not reopen on dialog focus changes',()=>{
  const {state,events,dialogs,prompt,timers,tick,values,launches} = fixture();
  prompt.aboutToAppear();
  assert.equal(timers.size,0);
  state.focused=true;events.get('windowEvent')();
  state.keyboard=400;events.get('keyboardHeightChange')();
  assert.equal(timers.size,0);
  state.overlay=true;state.keyboard=0;events.get('keyboardHeightChange')();
  tick(250);assert.equal(dialogs.length,0);
  state.overlay=false;tick(250);
  const [dialog]=dialogs;
  assert.equal(dialog.options.autoCancel,false);
  assert.equal(dialog.content.showBrand,true);
  assert.match(dialog.content.message,/1\.0\.3/);
  state.focused=false;events.get('windowEvent')();
  state.focused=true;events.get('windowEvent')();
  assert.equal(timers.size,0);
  dialog.content.cancelAction();
  assert.equal(values.get('dismissedAppVersion'),'1.0.3');
  assert.equal(launches.length,0);
  prompt.aboutToDisappear();
  assert.equal(events.size,0);
});

test('navigation cancels the delay and only explicit confirmation opens the store',()=>{
  const {state,dialogs,prompt,timers,tick,values,launches,ctx} = fixture();
  state.focused=true;prompt.aboutToAppear();prompt.aboutToDisappear();
  assert.equal(timers.size,0);
  prompt.aboutToAppear();tick(250);
  assert.equal(launches.length,0);
  dialogs[0].content.confirmAction();
  assert.deepEqual(launches,[ctx]);
  assert.equal(values.get('dismissedAppVersion'),'1.0.3');
  prompt.aboutToDisappear();
});

test('catalog is anonymous, bounded and ignores late responses and environment changes',async()=>{
  const {globals,values,tick} = fixture();
  let respond, destroyed=0;
  const request = {destroy:()=>destroyed++,request:(url,options)=>{
    assert.equal(url,mobileVersionUrl(!!values.get('testEnvironment')));
    assert.equal(options.header,undefined);assert.equal(options.maxRedirects,0);assert.equal(options.maxLimit,65536);
    return new Promise(resolve=>{respond=()=>resolve({responseCode:200,result:'{"code":0,"data":{"value":{"huawei":"1.0.3"}}}'});});
  }};
  const check = load('model/AppUpdate','checkAppUpdate',{...globals,availableAppVersion,mobileVersionUrl,
    bundleManager:{BundleFlag:{},getBundleInfoForSelfSync:()=>({versionName:'1.0.2'})},
    http:{createHttp:()=>request,HttpDataType:{STRING:1}}});
  let pending=check();values.set('testEnvironment',true);respond();await pending;
  assert.equal(values.get('availableAppVersion'),'');
  pending=check();tick(8000);respond();await pending;
  assert.equal(values.get('availableAppVersion'),'');
  pending=check();respond();await pending;
  assert.equal(values.get('availableAppVersion'),'1.0.3');
  assert.equal(destroyed,3);
});
