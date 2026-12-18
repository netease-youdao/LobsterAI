import {analytics} from './analytics.mjs';
// Run against a clean debug assembleHap with node --test tests/fixtures/login-bars-compiled.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const root = new URL('../../entry/', import.meta.url);
const output = new URL('build/default/', root);
const compiled = new URL('cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/', output);
function moduleExports(file, names, globals) {
  const source = readFileSync(new URL(file + '.ts', compiled), 'utf8').replace(/^import .*?;$/gm, '').replace(/^export /gm, '');
  return runInNewContext(stripTypeScriptTypes(source, { mode:'transform' }) + '\n;({' + names + '})', globals);
}
function component(cls, properties) {
  const obj = Object.create(cls.prototype);
  for (const [key,value] of Object.entries(properties)) {
    Object.defineProperty(obj,key,{value,writable:true});
  }
  return obj;
}
const tick = () => new Promise(done => setImmediate(done));
const resourceIds = new Map(readFileSync(new URL('intermediates/res/default/ResourceTable.txt', output), 'utf8')
  .split('\n').filter(s => s.startsWith('color ')).map(line => { const [,name,id] = line.split(' '); return [Number(id),name]; }));
function fixture(theme) {
  const colors = Object.fromEntries(JSON.parse(readFileSync(new URL('src/main/resources/'+theme+'/element/color.json', root))).color.map(({name,value})=>[name,value]));
  const frames = [], urls = [], routes = [], storage = new Map(), events = [];
  let releaseSave;
  const saved = new Promise(resolve => { releaseSave = resolve; });
  const accountService = { currentAccountId:async () => '' };
  const ctx = {
    resourceManager:{getColorSync(id) {
      const value=colors[resourceIds.get(id)].slice(1);
      return parseInt((value.length === 6 ? 'ff' : '') + value,16);
    }},
    startAbility: async want => { urls.push(want.uri); },
    terminateSelf: async () => { events.push('declined'); }
  };
  const router = {
    pushUrl:async route=>routes.push(route), replaceUrl:async route=>routes.push(route), back:()=>routes.pop(),
    clear:()=>routes.splice(0,Math.max(0,routes.length-1)),
    getParams:()=>routes.at(-1)?.params, getState:()=>({name:'LoginMethod'})
  };
  const ui = { getHostContext:()=>ctx, getRouter:()=>router,
    getPromptAction:()=>({showToast:({message})=>events.push(message)}) };
  const buttons = new Map(), copies = [];
  let buttonId;
  class View {
    getUIContext() { return ui; }
    observeComponentCreation2(build) { build(0,true); }
    static create(dialog) {
      dialog.controller.dialog = dialog;
      dialog.aboutToAppear();
      dialog.action(false);
      dialog.action(true);
    }
  }
  class DialogController {
    constructor(options) { this.options = options; }
    open() { this.options.onWillAppear?.(); this.options.builder(); }
    close() { this.dialog?.aboutToDisappear(); this.dialog = undefined; this.options.onDidDisappear?.(); }
  }
  const appGlobals = {analytics,deviceInfo:{deviceType:"tablet"},ViewPU:View,registerNamedRoute(){},
    Button:new Proxy({id:value=>{buttonId=value;},onClick:action=>buttons.set(buttonId,action)}, {
      get:(target,key)=>target[key] ?? (()=>{})
    }),
    ButtonType:{Normal:0}, DialogAlignment:{Center:0}, CustomDialogController:DialogController,
    ObservedPropertySimplePU:class {
      constructor(value) { this.value = value; }
      get() { return this.value; }
      set(value) { this.value = value; }
    },setTimeout,clearTimeout,interfaceText:value=>value,playCopyFeedback:async()=>{},
    pasteboard:{createData:(_,text)=>text,getSystemPasteboard:()=>({setData:async value=>{copies.push(value);}})}, ConfigurationConstant:{ColorMode:{}},router,accountService,acceptInstallationPrivacy:async () => { events.push('saving'); await saved; },
    AppStorage:{get:key=>storage.get(key), setOrCreate:(key,value)=>storage.set(key,value)}};
  const bar = moduleExports('model/AppTheme','SystemBarLayer,bindThemeWindow,releaseThemeWindow',appGlobals);
  bar.bindThemeWindow({setWindowBackgroundColor(){},setWindowSystemBarProperties:async frame => { frames.push(frame); }},ctx);
  const globals = {...appGlobals,...bar};
  const {InstallationPrivacy} = moduleExports('pages/InstallationPrivacy','InstallationPrivacy',globals);
  const {LoginMethod,LoginFlow,Step} = moduleExports('pages/LoginMethod','LoginMethod,LoginFlow,Step',globals);
  const {Profile} = moduleExports('pages/Profile','Profile',globals);
  const {CompactConfirmationDialog} = moduleExports('components/CompactConfirmationDialog','CompactConfirmationDialog',globals);
  globals.CompactConfirmationDialog = CompactConfirmationDialog;
  const layer = () => new bar.SystemBarLayer();
  const properties = {getUIContext:()=>ui,bars:layer(),overlayBars:layer(),visiblePage:true,step:Step.Method,
    employeeConfirmation:'', employeeFailed:false, error:'', methodsOpen:false,challenge:undefined,busy:false,sendingCode:false};
  const login = component(LoginMethod,properties);
  const flow = component(LoginFlow,{getUIContext:()=>ui});
  const privacy = component(InstallationPrivacy,{getUIContext:()=>ui,bars:layer(),overlayBars:layer(),saving:false});
  const policy = component(Profile,{getUIContext:()=>ui,bars:layer(),pageVisible:false,dialogOpen:false,signingOut:false,language:'zh-Hans',policy:'',page:'',returningFromPlans:false,
    unlockGesture:{reset(){}},testUnlocked:false,progress:0});
  const {LoginCode} = moduleExports('components/LoginCode','LoginCode',{...globals,CompactConfirmationDialog});
  const code = component(LoginCode,{getUIContext:()=>ui,loginLanguage:'zh-Hans',error:'',code:'',seconds:41});
  const frame = () => [frames.at(-1).statusBarColor, frames.at(-1).navigationBarColor];
  const color = name => colors[name].toLowerCase();
  const dim = name => {
    const base = color(name).slice(1), mask=color('modal_scrim').slice(1), a=parseInt(mask.slice(0,2),16)/255;
    return '#' + [0,2,4].map(i => Math.round(parseInt(base.slice(i,i+2),16)*(1-a)+parseInt(mask.slice(i+2,i+4),16)*a).toString(16).padStart(2,'0')).join('');
  };
  return {login,flow,privacy,policy,code,Step,frame,color,dim,urls,routes,storage,events,releaseSave,accountService,buttons,copies};
}

test('logout immediately routes to login and only shows progress for slow local cleanup',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {policy,accountService,routes,storage}=fixture('base');
  let finish;
  let calls=0;
  accountService.signOut=()=>new Promise(resolve=>{ calls++; finish=resolve; });
  const pending=policy.logout();
  await policy.logout();
  assert.equal(calls,1);
  assert.equal(routes.at(-1).url,'pages/LoginMethod');
  assert.equal(storage.get('logoutPending'),true);
  t.mock.timers.tick(299);
  assert.ok(!storage.get('logoutProgress'));
  t.mock.timers.tick(1);
  assert.equal(storage.get('logoutProgress'),true);
  finish();
  await pending;
  assert.equal(storage.get('logoutPending'),false);
  assert.equal(storage.get('logoutProgress'),false);
  assert.equal(storage.get('mandatoryLogin'),true);
});

test('a local logout failure returns to settings and a fast retry never flashes progress',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {policy,accountService,routes,storage,events}=fixture('base');
  accountService.signOut=async()=>{throw new Error('storage');};
  await policy.logout();
  assert.equal(storage.get('mandatoryLogin'),false);
  assert.equal(storage.get('logoutPending'),false);
  assert.equal(routes.length,0);
  assert.equal(events.at(-1),'退出失败，请重试');
  accountService.signOut=async()=>{};
  await policy.logout();
  t.mock.timers.tick(500);
  assert.equal(storage.get('logoutProgress'),false);
  assert.equal(storage.get('mandatoryLogin'),true);
  assert.equal(routes.at(-1).url,'pages/LoginMethod');
});

for (const theme of ['base','dark']) {
  test(theme + ' personal settings keep the native sign-out confirmation above both bars after resume',async () => {
    const {policy,frame,color,dim,buttons} = fixture(theme);
    policy.onPageShow();
    policy.confirmLogout(); await tick();
    assert.deepEqual(frame(),[dim('profile_canvas'),dim('profile_canvas')]);
    policy.onPageHide(); policy.onPageShow(); await tick();
    assert.deepEqual(frame(),[dim('profile_canvas'),dim('profile_canvas')]);
    buttons.get('logout-cancel')(); await tick();
    assert.deepEqual(frame(),[color('profile_canvas'),color('profile_canvas')]);
    assert.equal(policy.dialogOpen,false);
    policy.onPageHide(); await tick();
    assert.deepEqual(frame(),[color('home_canvas'),color('home_canvas')]);
  });

  test(theme + ' first-install policy links open outside and return to the undecided gate',async () => {
    const {privacy,frame,color,dim,urls,storage,events} = fixture(theme);
    for (const file of ['service_agreement.html','personal_information_processing.html']) {
      privacy.onPageShow(); await tick();
      assert.deepEqual(frame(),[dim('device_auxiliary'),dim('device_auxiliary')]);
      privacy.openPolicy(file);
      assert.equal(urls.at(-1),'https://c.youdao.com/dict/hardware/law/'+file);
      privacy.onPageHide(); await tick();
      assert.deepEqual(frame(),[color('home_canvas'),color('home_canvas')]);
      privacy.onPageShow(); await tick();
      assert.deepEqual(frame(),[dim('device_auxiliary'),dim('device_auxiliary')]);
      assert.equal(storage.size,0);
      assert.deepEqual(events,[]);
    }
  });

  test(theme + ' installation Back declines, and accepting blocks a late policy launch until navigation',async () => {
    const firstLaunch = fixture(theme);
    firstLaunch.privacy.onPageShow();
    assert.equal(firstLaunch.privacy.onBackPress(),true);
    assert.deepEqual(firstLaunch.events,['declined']);
    assert.equal(firstLaunch.storage.size,0);
    const {privacy,login,frame,color,urls,routes,storage,events,releaseSave} = fixture(theme);
    privacy.onPageShow();
    const accepting = privacy.accept();
    await privacy.accept();
    assert.equal(privacy.onBackPress(),true);
    privacy.openPolicy('personal_information_processing.html');
    assert.deepEqual(urls,[]);
    assert.deepEqual(events,['saving']);
    assert.ok(privacy.saving);
    releaseSave();
    await accepting;
    assert.equal(routes.at(-1).url,'pages/LoginMethod');
    assert.equal(storage.get('mandatoryLogin'),true);
    privacy.onPageHide();
    login.onPageShow(); await tick();
    assert.deepEqual(frame(),[color('login_top'),color('home_canvas')]);
  });

  test(theme + ' login terms route replaces both edges and returns to the pending consent prompt',async () => {
    const {login,flow,policy,Step,routes,frame,color,dim} = fixture(theme);
    login.step = Step.Consent;
    for (const [file,title] of [['service_agreement.html','服务协议'],['personal_information_processing.html','个人信息处理规则']]) {
      login.onPageShow();
      flow.openPolicy(file);
      assert.equal(routes.at(-1).params.policyFile,file);
      login.onPageHide();
      policy.openPolicy({file,title});
      policy.onPageShow();
      login.updateLoginStatusBar();
      await tick();
      assert.deepEqual(frame(),[color('profile_canvas'),color('profile_canvas')]);
      assert.equal(policy.onBackPress(),true);
      assert.equal(routes.length,0);
      policy.onPageHide();
      login.onPageShow(); await tick();
      assert.equal(login.step,Step.Consent);
      assert.deepEqual(frame(),[dim('login_top'),dim('home_canvas')]);
    }
  });

  test(theme + ' SMS help survives background and restores the code page on Cancel, Copy or system dismissal',async () => {
    const {login,code,Step,frame,color,dim,buttons,copies} = fixture(theme);
    login.step = Step.Code;
    login.onPageShow();
    for (const action of ['login-help-cancel','login-help-copy','system']) {
      code.help(); await tick();
      const masked = [dim('login_mid'),dim('home_canvas')];
      assert.deepEqual(frame(),masked);
      login.onPageHide(); login.onPageShow(); await tick();
      assert.deepEqual(frame(),masked);
      if (action === 'system') code.helpDialog.close();
      else buttons.get(action)();
      await tick();
      assert.deepEqual(frame(),[color('login_mid'),color('home_canvas')]);
      assert.equal(login.step,Step.Code);
      assert.equal(code.seconds,41);
    }
    assert.deepEqual(copies,['yddictservice@163.com']);
  });

  test(theme + ' replacing a suspended login frees all its layers even if native help disappears last',async () => {
    const {login,code,privacy,Step,frame,color,dim} = fixture(theme);
    login.step = Step.Code;
    login.onPageShow(); code.help();
    login.onPageHide(); privacy.onPageShow();
    login.aboutToDisappear(); code.aboutToDisappear();
    await tick();
    assert.deepEqual(frame(),[dim('device_auxiliary'),dim('device_auxiliary')]);
    privacy.onPageHide(); await tick();
    assert.deepEqual(frame(),[color('home_canvas'),color('home_canvas')]);
  });
}
