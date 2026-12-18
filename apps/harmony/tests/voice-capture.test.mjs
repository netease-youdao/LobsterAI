import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as voiceInput from '../entry/src/main/ets/model/VoiceInput.ts';

const source = readFileSync(new URL('../entry/src/main/ets/model/VoiceCapture.ets', import.meta.url), 'utf8');
const code = stripTypeScriptTypes(source.replace(/^import .*;$/gm, '').replace(/^export /gm, ''));
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(platform) {
  return runInNewContext(code + '\n;({VoiceCapture, requestMicrophoneAccess, voiceNetworkAvailable});',
    { ...voiceInput, ...platform });
}

test('the microphone button rechecks the system grant and prompts only while denied', async () => {
  const ctx = { applicationInfo: { accessTokenId: 7 } };
  const permission = 'ohos.permission.MICROPHONE';
  let granted = false;
  let prompts = 0;
  const manager = {
    checkAccessTokenSync(token, name) {
      assert.equal(token, 7);
      assert.equal(name, permission);
      return granted ? 0 : -1;
    },
    async requestPermissionsFromUser(host, names) {
      assert.equal(host, ctx);
      assert.deepEqual([...names], [permission]);
      prompts++;
      return { authResults: [-1] };
    }
  };
  const {requestMicrophoneAccess} = fixture({
    abilityAccessCtrl: {createAtManager: () => manager, GrantStatus: {PERMISSION_GRANTED: 0}}
  });
  assert.equal(await requestMicrophoneAccess(ctx), false);
  granted = true;
  assert.equal(await requestMicrophoneAccess(ctx), true);
  granted = false;
  assert.equal(await requestMicrophoneAccess(ctx), false);
  assert.equal(prompts, 2);
});

test('retry waits for native release even after cancelling during microphone acquisition', async () => {
  const acquired = Promise.withResolvers();
  const released = Promise.withResolvers();
  const calls = [];
  const audio = {
    AudioSamplingRate: {}, AudioChannel: {}, AudioSampleFormat: {}, AudioEncodingType: {},
    SourceType: {SOURCE_TYPE_VOICE_RECOGNITION: 1}, AudioState: {STATE_RUNNING: 2},
    async createAudioCapturer(options) {
      assert.equal(options.capturerInfo.source, 1);
      const id = calls.length ? 2 : 1;
      calls.push('acquire ' + id);
      if (id === 1) await acquired.promise;
      return {
        on() {},
        async start() { calls.push('start ' + id); },
        async release() {
          calls.push('release ' + id);
          if (id === 1) await released.promise;
        }
      };
    }
  };
  const {VoiceCapture} = fixture({audio});
  const first = new VoiceCapture();
  const retry = new VoiceCapture();
  const noop = () => {};
  const starting = first.start(noop, noop, noop);
  await tick();
  first.cancel();
  const restarting = retry.start(noop, noop, noop);
  acquired.resolve();
  await tick();
  assert.deepEqual(calls, ['acquire 1', 'release 1']);
  released.resolve();
  await Promise.all([starting, restarting]);
  assert.deepEqual(calls, ['acquire 1', 'release 1', 'acquire 2', 'start 2']);
  retry.cancel();
  await tick();
  assert.equal(calls.at(-1), 'release 2');
});

test('a network listener registered after cancellation is released and ignores late events', () => {
  const events = {};
  let registered;
  let released = 0;
  const {VoiceCapture} = fixture({connection: {
    createNetConnection: () => ({
      on(type, callback) { events[type] = callback; },
      register(callback) { registered = callback; },
      unregister() { released++; }
    }),
    hasDefaultNetSync: () => false
  }});
  const capture = new VoiceCapture();
  let failures = 0;
  capture.observeRecognitionNetwork({origin:'https://voice.invalid'}, () => failures++);
  capture.cancel();
  registered();
  events.netLost();
  assert.equal(failures, 0);
  assert.equal(released, 1);
});

test('an already destroyed request cannot interrupt cancellation or cause a second native release', async () => {
  const {VoiceCapture}=fixture({});
  const capture=new VoiceCapture();
  let destroyed=0,released=0;
  capture.request={destroy(){destroyed++;throw new Error('already closed');}};
  capture.network={unregister(){released++;}};
  capture.cancel();
  capture.cancel();
  await tick();
  assert.equal(destroyed,1);
  assert.equal(released,1);
  assert.equal(capture.request,undefined);
  assert.ok(capture.releasing);
});

function asrScenario() {
  const initial={owner:'test',origin:'https://voice.invalid',headers:{Authorization:'Bearer first'}};
  const state={conn:initial,requests:[],refreshes:0,closed:0,
    reply:{responseCode:200,result:JSON.stringify({code:0,data:{text:'测试内容'}})}};
  const renew=()=>{state.conn={...initial,headers:{Authorization:'Bearer renewed'},renewedFrom:initial};};
  const {VoiceCapture}=fixture({
    businessFormsConnection:()=>state.conn,
    sameBusinessLogin:(a,b)=>a===b||b.renewedFrom===a,
    businessAuthorizationExpiring:token=>token==='Bearer first',
    accountService:{async refreshBusinessAuthorization(owner,origin,rejected){
      state.refreshes++;
      assert.equal(owner,initial.owner);
      assert.equal(origin,initial.origin);
      assert.equal(rejected,'Bearer first');
      if(state.refresh) return state.refresh();
      renew();
      return state.conn.headers.Authorization;
    }},
    http:{RequestMethod:{POST:'POST'},HttpDataType:{STRING:1},createHttp:()=>({
      async request(url,options){state.requests.push({url,...options});return state.reply;},
      destroy(){state.closed++;}
    })}
  });
  const capture=new VoiceCapture();
  capture.pcm.set([5,7,11,13]); capture.length=4;
  return {capture,state,initial,renew,run:()=>capture.recognize(initial,'en',()=>true)};
}

test('ASR resolves the current credential after mic release and uploads a single mono WAV',async()=>{
  for(const renewed of [false,true]){
    const f=asrScenario();
    if(renewed) f.renew();
    assert.equal(await f.run(),'测试内容');
    const {requests,refreshes,closed}=f.state;
    assert.equal(refreshes,renewed?0:1);
    assert.equal(requests.length,1);
    assert.equal(closed,1);
    const r=requests[0];
    assert.equal(r.url,'https://voice.invalid/api/mobile/asr/recognize');
    assert.equal(r.header.Authorization,'Bearer renewed');
    assert.equal(r.header['Accept-Language'],'en');
    assert.equal(r.multiFormDataList[0].remoteFileName,'recording.wav');
    assert.deepEqual([...new Uint8Array(r.multiFormDataList[0].data,44)],[5,7,11,13]);
  }
});

test('ASR cancellation, re-login and unsuccessful renewal cannot send the capture',async()=>{
  for(const reason of ['cancel','login','failed','expired']){
    const f=asrScenario();
    f.state.refresh=()=>{
      if(reason==='failed')throw Error('offline');
      if(reason==='expired')return 'Bearer first';
      f.renew();
      if(reason==='cancel') f.capture.cancel();
      else delete f.state.conn.renewedFrom;
      return f.state.conn.headers.Authorization;
    };
    await assert.rejects(f.run());
    assert.equal(f.state.requests.length,0);
  }
});

test('ASR never retries a recording when the recognition endpoint rejects authentication',async()=>{
  const f=asrScenario();
  f.state.reply={responseCode:401,result:'{"code":40100}'};
  await assert.rejects(f.run(),/登录/);
  assert.equal(f.state.requests.length,1);
  assert.equal(f.state.closed,1);
});
