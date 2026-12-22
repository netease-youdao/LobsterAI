import {recordingAnalytics} from './analytics.mjs';
// Run with node --test tests/fixtures/login-flow-compiled.mjs after an isolated debug assembleHap.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import { loginNumber, editedNumber, phoneRegions } from '../../entry/src/main/ets/model/PhoneInput.ts';
import { LoginCodeCooldowns } from '../../entry/src/main/ets/model/VerificationCode.ts';
import { interfaceText } from '../../entry/src/main/ets/model/InterfaceText.ts';

const project = process.env.LOBSTER_HARMONY_BUILD ?? fileURLToPath(new URL('../../',import.meta.url));
const compiled = readFileSync(join(project,'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/pages/LoginMethod.ts'), 'utf8');
const script = stripTypeScriptTypes(compiled.replace(/^import .*?;$/gm, ''), { mode: 'transform' });
function fixture(accepted = false) {
  const analytics=recordingAnalytics();
  const accountService = { sms: {}, browser: { cancel() {}, start() {} } };
  const state = new Map();
  let now = 100000;
  const { LoginFlow, LoginMethod, Step, WorkspaceStage } = runInNewContext(script + '\n;({ LoginFlow, LoginMethod, Step, WorkspaceStage })', {analytics,
    ViewPU: class {}, registerNamedRoute() {}, AppStorage: { get: key => state.get(key), setOrCreate:(key,value) => state.set(key,value) },
    installationAccepted:() => accepted, accessibility:{ isOpenTouchGuideSync:() => false, on() {}, off() {} },
    accountService, interfaceText, loginNumber, LoginCodeCooldowns,
    systemDateTime: { getUptime: () => now, TimeType: { STARTUP: 1 } },
    AccountSessionError: class extends Error {}, clearInterval() {}, setInterval() { return 1; }
  });
  // Exercise the compiled handlers, with ordinary data properties in place of ArkUI's observable storage.
  function component(cls, fields) {
    const instance = Object.create(cls.prototype);
    for (const [key, value] of Object.entries(fields)) {
      Object.defineProperty(instance, key, { writable:true, value });
    }
    return instance;
  }
  const fields = { workspace:WorkspaceStage.Idle, teams:[], step: Step.Phone, phone: '10000000000', code:'', error:'', agreed:true,
    seconds:0, active:true, busy:false, logoutPending:false, sendingCode:false, challenge:undefined, previewFlow:false, methodsOpen:false, touchGuide:false, readMotionPreference() {},
    employeeTarget:false, employeeConfirmation:'', loginLanguage:'zh-Hans', employeeWaiting:false, employeeFailed:false,
    challengeError:'', challengeNumber:'', cooldowns:new LoginCodeCooldowns(), prefix:'86', regionMenuOpen:false, timer:-1, getUIContext: () => ({ getHostContext: () => ({}) }) };
  return { events:analytics.events, flow:component(LoginFlow, fields), page:component(LoginMethod, fields), accountService, Step, WorkspaceStage, state, advance: ms => { now += ms; } };
}

test('new login starts unchecked regardless of installation consent and clears consent when leaving', () => {
  assert.match(compiled,/this\.__agreed = new ObservedPropertySimplePU\(false,/);
  for (const accepted of [false,true]) {
    const {flow, Step} = fixture(accepted);
    flow.agreed = false;
    flow.aboutToAppear();
    assert.equal(flow.agreed,false);
    flow.chooseMethod(false);
    assert.equal(flow.step,Step.Consent);
    flow.agreed = true;
    flow.chooseMethod(false);
    assert.equal(flow.step,Step.Phone);
    flow.aboutToDisappear();
    assert.equal(flow.agreed,false);
  }
});

test('consent, phone, cooldown, resume and resend use the same production handlers', async () => {
  const { flow, Step, advance, accountService } = fixture();
  let sends = 0;
  accountService.sms.sendCode = async () => { sends++; };
  flow.agreed = false;
  flow.chooseMethod(false);
  assert.equal(flow.step, Step.Consent);
  await flow.enterCode(false);
  assert.equal(sends, 0);
  flow.agreed = true;
  flow.proceedWithConsent();
  assert.equal(flow.step, Step.Phone);
  await flow.enterCode(false);
  assert.equal(sends, 1);
  assert.equal(flow.step, Step.Code);
  assert.equal(flow.seconds, 60);
  flow.step = Step.Phone;
  advance(30000);
  await flow.enterCode(false);
  await flow.enterCode(true);
  assert.equal(sends, 1);
  assert.equal(flow.seconds, 30);
  advance(30000);
  await flow.enterCode(true);
  assert.equal(sends, 2);
});

test('rejected code is cleared and the same six digits can be submitted again', async () => {
  const { flow, accountService, events } = fixture();
  let successes = 0;
  accountService.sms.verifyCode = async () => { throw Error('synthetic rejection'); };
  flow.code = '000000';
  await flow.verify(flow.code);
  assert.equal(flow.code, '');
  assert.equal(flow.error, '验证失败，请重试');
  assert.equal(flow.busy, false);
  accountService.sms.verifyCode = async () => {};
  flow.onSuccess = () => successes++;
  flow.code = '000000';
  await flow.verify(flow.code);
  assert.equal(successes, 1);
  const auth=events.filter(e=>e.action==='auth_action' && e.fields.stage==='end').map(e=>e.fields);
  assert.deepEqual(auth.map(e=>[e.operation,e.outcome]),[['verify_code','failed'],['verify_code','success'],['login','success']]);
  for(const fields of auth) assert.doesNotMatch(JSON.stringify(Object.values(fields)),/"10000000000"|"000000"|synthetic rejection/);
  assert.equal(flow.error, '');
});

test('upstream challenge keeps its origin on cancel or system Back and has independent error text', async () => {
  const { flow, page, Step, accountService } = fixture();
  const challenge = { number:'SERVICE', body:'TEST' };
  accountService.sms.sendCode = async () => challenge;
  accountService.sms.verifyCode = async () => { throw Error('synthetic upstream rejection'); };
  for (const origin of [Step.Phone, Step.Code]) {
    flow.step = origin;
    await flow.enterCode(origin === Step.Code);
    assert.equal(flow.challenge, challenge);
    flow.loginLanguage = 'en';
    assert.match(flow.smsInstructions(challenge), /text “TEST” to SERVICE/);
    flow.loginLanguage = 'zh-Hans';
    assert.match(flow.smsInstructions(challenge), /SERVICE 发送短信“TEST”/);
    await flow.verify();
    assert.ok(flow.challengeError);
    assert.equal(flow.error, '');
    flow.dismissChallenge();
    assert.equal(flow.step, origin);
    assert.equal(flow.challenge, undefined);
    page.step = origin;
    page.challenge = challenge;
    assert.equal(page.onBackPress(), true);
    assert.equal(page.step, origin);
    assert.equal(page.challenge, undefined);
  }
});

test('Back stays on the login page while local logout is pending', () => {
  const {page, Step} = fixture();
  page.step = Step.Method;
  page.logoutPending = true;
  assert.equal(page.onBackPress(),true);
  page.logoutPending = false;
  assert.equal(page.onBackPress(),false);
});

test('Back closes overlays before leaving pages and clears errors between forms', () => {
  const { page, Step } = fixture();
  page.regionMenuOpen = true;
  assert.equal(page.onBackPress(),true);
  assert.equal(page.regionMenuOpen,false);
  assert.equal(page.step,Step.Phone);
  page.step = Step.Method;
  page.methodsOpen = true;
  assert.equal(page.onBackPress(), true);
  assert.equal(page.methodsOpen, false);
  page.step = Step.Consent;
  assert.equal(page.onBackPress(), true);
  assert.equal(page.step, Step.Method);
  page.step = Step.Code;
  page.busy = true;
  assert.equal(page.onBackPress(), true);
  assert.equal(page.step, Step.Code);
  page.busy = false;
  page.error = 'old error';
  assert.equal(page.onBackPress(), true);
  assert.equal(page.step, Step.Phone);
  assert.equal(page.error, '');
  assert.equal(page.onBackPress(), true);
  assert.equal(page.step, Step.Method);
  assert.equal(page.onBackPress(), false);
});

test('leaving a pending send or verification suppresses late navigation', async () => {
  const { flow, accountService, Step } = fixture();
  let finish;
  let calls = 0;
  accountService.sms.sendCode = () => { calls++; return new Promise(resolve => { finish = resolve; }); };
  const pending = flow.enterCode(false);
  await flow.enterCode(false);
  assert.equal(calls, 1);
  flow.active = false;
  finish(undefined);
  await pending;
  assert.equal(flow.step, Step.Phone);
  assert.equal(flow.cooldowns.remaining(flow.phone,100000),0);
  flow.active = true;
  flow.busy = false;
  flow.onSuccess = () => assert.fail('closed page navigated');
  accountService.sms.verifyCode = () => new Promise(resolve => { finish = resolve; });
  const verify = flow.verify('000000');
  flow.active = false;
  finish();
  await verify;
});

test('requesting another number with an upstream challenge preserves the earlier countdown', async () => {
  const { flow, accountService, Step } = fixture();
  const original = flow.phone;
  let sends = 0;
  accountService.sms.sendCode = async phone => {
    sends++;
    return phone === original ? undefined : { number:'SERVICE', body:'TEST' };
  };
  await flow.enterCode(false);
  flow.step = Step.Phone;
  flow.phone = '10000000001';
  await flow.enterCode(false);
  flow.dismissChallenge();
  flow.phone = original;
  await flow.enterCode(false);
  assert.equal(flow.step, Step.Code);
  assert.equal(flow.seconds, 60);
  assert.equal(sends, 2);
});

test('all six destinations reach SMS delivery and verification with identical phone numbers',async () => {
  for (const [prefix,raw,expected] of [
    ['86','13800138000','13800138000'], ['886','0912345678','886-912345678'],
    ['852','51234567','852-51234567'], ['853','61234567','853-61234567'],
    ['60','0123456789','60-123456789'], ['65','81234567','65-81234567']
  ]) {
    const { flow, accountService, Step } = fixture();
    flow.prefix = prefix;
    flow.phone = raw;
    const sent = [];
    accountService.sms.sendCode = async phone => { sent.push(phone); };
    accountService.sms.verifyCode = async (phone,code) => { sent.push(phone,code); };
    flow.onSuccess = () => {};
    await flow.enterCode(false);
    assert.equal(flow.step,Step.Code);
    await flow.verify('000000');
    assert.deepEqual(sent,[expected,expected,'000000']);
    assert.equal(flow.agreed,false);
  }
});

test('region switches invalidate stale requests, challenge and code while keeping individual countdowns',async () => {
  const { flow, accountService, Step, advance } = fixture();
  const sent = [];
  flow.phone = '81234567';
  let finish;
  accountService.sms.sendCode = () => new Promise(resolve => { finish = resolve; });
  flow.prefix = '853';
  const pending = flow.enterCode(false);
  flow.prefix = '852';
  flow.destinationChanged();
  finish({number:'SERVICE',body:'TEST'});
  await pending;
  assert.equal(flow.challenge,undefined);
  accountService.sms.sendCode = async phone => { sent.push(phone); };
  for (const prefix of ['852','65','852']) {
    flow.step = Step.Phone;
    flow.prefix = prefix;
    flow.code = '123';
    flow.destinationChanged();
    assert.equal(flow.code,'');
    await flow.enterCode(false);
    advance(10000);
  }
  assert.equal(flow.seconds,40);
  assert.deepEqual(sent,['852-81234567','65-81234567']);
});

function compiledPhone() {
  const src = readFileSync(join(project,'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/components/LoginPhone.ts'),'utf8')
    .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  const proto = runInNewContext(stripTypeScriptTypes(src,{mode:'transform'})+'\n;LoginPhone.prototype',
    { ViewPU:class {}, phoneRegions, editedNumber });
  const view = Object.create(proto);
  for (const [key,value] of Object.entries({
    rowX:52,rowY:258,rowHeight:56,originX:28,originY:38,viewportWidth:390,viewportHeight:800,
    phone:'81234567',prefix:'65',start:0,end:0
  })) Object.defineProperty(view,key,{value,writable:true});
  return view;
}

test('region popup stays anchored with an 8vp gap, clamps horizontally, and flips above when space is limited',() => {
  const view = compiledPhone();
  assert.equal(view.down(),true);
  assert.equal(view.menuWidth(),230);
  assert.equal(view.menuX(),24);
  assert.equal(view.menuY(),284);
  assert.equal(view.available(),508);
  view.viewportHeight = 334;
  view.viewportWidth = 216;
  assert.equal(view.down(),false);
  assert.equal(view.menuWidth(),200);
  assert.equal(view.menuX(),8);
  assert.equal(view.menuY(),212);
  assert.equal(view.available(),204);
});

test('phone field replacement validates the whole selection, including formatted paste',() => {
  const view = compiledPhone();
  assert.equal(view.insertion('9',8),undefined);
  view.start = 1;
  view.end = 3;
  assert.equal(view.insertion('00',1),'80034567');
  view.prefix = '86';
  view.start = 0;
  view.end = 8;
  assert.equal(view.insertion('138 0013 8000',0),'13800138000');
  assert.equal(view.insertion('138 0013 8000 1',0),undefined);
});

test('SMS login auto-selects a personal-only account before navigating', async () => {
  const {flow,accountService} = fixture();
  const steps = [];
  accountService.sms.verifyCode = async () => {};
  accountService.workspaces = {
    discover: async () => [],
    select: async id => steps.push(id)
  };
  flow.onSuccess = () => steps.push('home');
  await flow.verify('000000');
  assert.deepEqual(steps,[undefined,'home']);
});

test('workspace selection blocks duplicate taps and retries discovery after an expired code', async () => {
  const {flow,accountService,WorkspaceStage} = fixture();
  let lookups = 0;
  const entered = [];
  accountService.sms.verifyCode = async () => {};
  accountService.workspaces = {
    discover: async () => { lookups++; return [{id:'42',name:'QA',administrator:false}]; },
    select: async id => {
      entered.push(id);
      if (lookups === 1) throw new Error('expired');
    }
  };
  flow.onSuccess = () => entered.push('home');
  await flow.verify('000000');
  assert.equal(flow.workspace,WorkspaceStage.Choosing);
  assert.equal(flow.busy,true);
  assert.deepEqual(entered,[]);
  await Promise.all([flow.enterWorkspace('42'),flow.enterWorkspace('42')]);
  assert.equal(flow.workspace,WorkspaceStage.Failed);
  await flow.discoverWorkspaces();
  await flow.enterWorkspace();
  assert.equal(lookups,2);
  assert.deepEqual(entered,['42',undefined,'home']);
});
