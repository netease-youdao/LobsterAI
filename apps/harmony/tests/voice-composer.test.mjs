import {recordingAnalytics} from './fixtures/analytics.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import * as voiceInput from '../entry/src/main/ets/model/VoiceInput.ts';

const source=readFileSync(new URL('../entry/src/main/ets/components/HomeComposer.ets', import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
const code=stripTypeScriptTypes('new class {\n'+[
  section('  private draftChanged()', '  @Link editing:'),
  section('  private dismissVoice =', '  private appContext('),
  section('  aboutToAppear():void', '  private toast('),
  section('  private voiceFailure(', '  private drawWave(')
].join('\n')+'\n}');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

// Only run the composer's state transitions. No platform SDK, recorder, permission
// request, real time delay, transport, frame scheduling or haptic output is used.
function composer(editing=true) {
  const clock={now:0,intervals:new Map(),timeouts:new Map(),next:1};
  const state={captures:[],events:new Map(),frames:[],feedback:[],dialog:[],toasts:[],focus:[],
    conn:{owner:'user',origin:'https://example.invalid'},permission:true,grant:true,network:true,starts:0,
    onStart:()=>Promise.resolve()};
  class Capture {
    response=Promise.withResolvers();
    cancellations=0;
    requests=0;
    constructor(){state.captures.push(this);}
    start(limit,interrupt,meter) {
      Object.assign(this,{limit,interrupt,meter});
      return state.onStart();
    }
    cancel(){this.cancellations++;}
    observeRecognitionNetwork(_,offline){this.offline=offline;}
    recognize(_,language,allowed) {this.requests++;this.allowed=allowed;return this.response.promise;}
  }
  class Dialog {
    constructor(options){this.builder=options.builder;}
    open(){state.dialog.push(this.builder);}
    close(){this.closed=true;}
  }
  const analytics=recordingAnalytics();
  state.tracked=analytics.events;
  const globals={analytics,
    ...voiceInput,Error,VoiceCapture:Capture,playTapFeedback:kind=>state.feedback.push(kind),
    systemDateTime:{TimeType:{STARTUP:0},getUptime:()=>clock.now},
    setTimeout(fn,delay){clock.timeouts.set(clock.next,{fn,delay});return clock.next++;},
    clearTimeout(id){clock.timeouts.delete(id);},
    setInterval(fn,delay){clock.intervals.set(clock.next,{fn,delay});return clock.next++;},
    clearInterval(id){clock.intervals.delete(id);},
    sameBusinessLogin:(a,b)=>a===b || (a.owner===b.owner && a.origin===b.origin && b.renewedFrom===a),
    businessFormsConnection:()=>state.conn,hasMicrophoneAccess:()=>state.grant,voiceNetworkAvailable:()=>state.network,
    requestMicrophoneAccess:()=>{state.starts++;return state.permission;},
    microphoneDenied:'未获得麦克风权限',CustomDialogController:Dialog,SystemBarLayer:class {},NoticeDialog:x=>x,
    DialogAlignment:{Center:1},$r:key=>key,AfterDraftLayout:class {constructor(fn){this.fn=fn;}}
  };
  const view=runInNewContext(code,globals);
  const eventHub={on:(event,fn)=>state.events.set(event,fn),off:(event,fn)=>{if (state.events.get(event)===fn)state.events.delete(event);}};
  const ui={getHostContext:()=>({}),postFrameCallback:frame=>state.frames.push(frame.fn)};
  const bars={hide(){}};
  Object.assign(view,{draft:'原始草稿',generation:1,voiceEpoch:0,editorEpoch:0,editing,voicePhase:'',voiceEnabled:true,
    language:'zh-Hans',getUIContext:()=>ui,appContext:()=>({eventHub}),tr:x=>x,toast:text=>state.toasts.push(text),
    syncComposerBars(){},blurEditor(){view.editing=false;},focusEditor:(...args)=>state.focus.push(args),
    cancelPicker(){},editorBars:bars,modelBars:bars,parameterBars:bars,drawWave(){}});
  view.aboutToAppear();
  return {view,state,clock,get capture(){return state.captures.at(-1);}};
}

test('tap once to record, finish once, preserve draft and restore only the previously focused editor',async()=>{
  for (const focused of [true,false]) {
    const fixture=composer(focused);
    const {view,state,clock}=fixture;
    await Promise.all([view.toggleVoice(),view.toggleVoice()]);
    assert.equal(state.starts,1);
    assert.equal(view.voicePhase,'recording');
    assert.equal(view.editing,false);
    const done=view.endVoice();
    await view.endVoice();
    assert.equal(fixture.capture.requests,1);
    assert.equal(view.voicePhase,'recognizing');
    assert.equal(clock.intervals.size,0);
    fixture.capture.response.resolve('听写结果');
    await flush();
    const minimum=[...clock.timeouts.values()].find(v=>v.delay===500);
    assert.ok(minimum);
    assert.equal(view.draft,'原始草稿');
    minimum.fn();
    await done;
    assert.equal(view.voicePhase,'');
    assert.equal(view.voicePreview,true);
    assert.equal(view.draft,'原始草稿 听写结果');
    assert.equal(view.selectionStart,view.draft.length);
    state.frames.forEach(callback=>callback());
    assert.deepEqual(state.focus,focused?[[false,view.draft.length,view.draft.length]]:[]);
    assert.deepEqual(state.feedback,['recording','primary','success']);
    const events=state.tracked.filter(e=>e.action==='voice_input' && e.fields.operation==='record');
    assert.deepEqual(events.map(e=>e.fields.stage),['start','release','recording_end','end']);
    assert.equal(events.at(-1).fields.has_transcript,'true');
    assert.equal(new Set(events.map(e=>e.fields.operation_id)).size,1);
    assert.doesNotMatch(JSON.stringify(state.tracked),/听写结果|原始草稿/);
  }
});

test('a late grant or microphone acquisition cannot start recording after drawer, route or foreground changes',async()=>{
  for(const event of ['lobsterBackground','lobsterVoiceDismiss','lobsterIndexHidden']) {
    for(const phase of ['permission','start']) {
      const {view,state,clock}=composer();
      const pending=Promise.withResolvers();
      if (phase==='permission') state.permission=pending.promise;
      else state.onStart=()=>pending.promise;
      const done=view.toggleVoice();
      await flush();
      assert.equal(view.permissionPending,true);
      state.events.get(event)();
      pending.resolve(true);
      await done;
      assert.equal(view.voicePhase,'');
      assert.equal(view.permissionPending,false);
      assert.equal(state.captures.length,phase==='permission'?0:1);
      if (phase==='start') assert.equal(state.captures[0].cancellations,1);
      assert.equal(clock.intervals.size,0);
      assert.deepEqual(state.dialog,[]);
      view.aboutToDisappear();
      assert.equal(state.events.size,0);
    }
  }
});

test('a stalled PCM source still counts down and finishes once at the 60-second limit',async()=>{
  const fixture=composer();
  const {view,clock}=fixture;
  await view.toggleVoice();
  const [{fn,delay}]=clock.intervals.values();
  assert.equal(delay,1000);
  clock.now=50101;
  fn();
  assert.equal(view.seconds,50);
  clock.now=60000;
  fn();
  fixture.capture.limit();
  assert.equal(fixture.capture.requests,1);
  assert.equal(view.voicePhase,'recognizing');
  assert.equal(clock.intervals.size,0);
  view.cancelDictation();
  fixture.capture.response.resolve('旧结果');
  await flush();
  assert.equal(view.draft,'原始草稿');
  assert.equal(view.voicePreview,true);
  assert.equal(clock.timeouts.size,0);
});

test('user cancellation, a system interruption and a newer recording cannot race a stale result into the draft',async()=>{
  const fixture=composer();
  const {view,state}=fixture;
  await view.toggleVoice();
  fixture.capture.interrupt();
  assert.equal(state.dialog[0].message,'录音已被系统中断，请重新录制。');
  assert.equal(view.voicePhase,'');
  await view.toggleVoice();
  const old=fixture.capture;
  const done=view.endVoice();
  view.cancelDictation();
  assert.equal(old.allowed(),false);
  await view.toggleVoice();
  old.interrupt();old.offline();old.limit();old.response.resolve('过期内容');
  await done;
  assert.equal(view.voicePhase,'recording');
  assert.equal(view.draft,'原始草稿');
  assert.equal(state.dialog.length,1);
  view.cancelDictation();
  assert.equal(view.voicePhase,'');
  assert.equal(fixture.capture.requests,0);
});

test('failed recognition restores a readable draft without a focus request and uses a toast only for no speech',async()=>{
  for (const failure of [voiceInput.noSpeech,'offline','timeout','permission']) {
    const fixture=composer();
    const {view,state,clock}=fixture;
    await view.toggleVoice();
    if (failure==='permission') state.grant=false;
    const done=view.endVoice();
    clock.now=800;
    if (failure==='offline') fixture.capture.offline();
    if (failure==='timeout') [...clock.timeouts.values()].find(v=>v.delay===60000).fn();
    fixture.capture.response.reject(new Error(voiceInput.noSpeech));
    if (failure==='permission') fixture.capture.response.promise.catch(()=>{});
    await done;
    assert.equal(view.voicePhase,'');
    assert.equal(view.draft,'原始草稿');
    assert.equal(state.frames.length,0);
    assert.equal(clock.timeouts.size,0);
    assert.equal(clock.intervals.size,0);
    if (failure!=='permission') assert.equal(view.voicePreview,true);
    if (failure===voiceInput.noSpeech) {
      assert.deepEqual(state.toasts,[voiceInput.noSpeech]);
      assert.equal(state.dialog.length,0);
    } else {
      assert.equal(state.dialog.length,1);
      assert.ok(state.dialog[0].message.startsWith(failure==='permission'?'未获得麦克风权限':voiceInput.voiceServiceError));
    }
  }
});

test('owner, draft and availability changes during recognition suppress stale errors and pending focus callbacks',async()=>{
  for (const change of [
    (view,state)=>{state.conn={...state.conn,owner:'new'};},
    view=>{view.draft='后来输入的内容';view.draftChanged();},
    view=>{view.generating=true;view.inputAvailabilityChanged();},
    view=>{view.inputLocked=true;view.inputAvailabilityChanged();},
    view=>{view.voiceEnabled=false;view.inputAvailabilityChanged();}
  ]) {
    const fixture=composer();
    const {view,state,clock}=fixture;
    await view.toggleVoice();
    const done=view.endVoice();
    clock.now=1000;
    change(view,state);
    const draft=view.draft;
    fixture.capture.response.reject(new Error(voiceInput.noSpeech));
    await done;
    assert.equal(view.draft,draft);
    assert.deepEqual(state.toasts,[]);
    assert.deepEqual(state.dialog,[]);
    assert.equal(view.voicePhase,'');
  }
  const fixture=composer();
  const {view,state,clock}=fixture;
  await view.toggleVoice();
  const done=view.endVoice();
  clock.now=1000;
  fixture.capture.response.resolve('完成');
  await done;
  state.events.get('lobsterVoiceDismiss')();
  state.frames[0]();
  assert.deepEqual(state.focus,[]);
});

test('a new login for the same account invalidates an ongoing dictation, a verified renewal preserves it',async()=>{
  for(const renewal of [false,true]){
    const fixture=composer();
    const {view,state,clock}=fixture;
    await view.toggleVoice();
    const done=view.endVoice();
    const previous=state.conn;
    state.conn={...previous,renewedFrom:renewal ? previous:undefined};
    clock.now=750;
    fixture.capture.response.resolve('新内容');
    await done;
    assert.equal(view.draft,renewal?'原始草稿 新内容':'原始草稿');
    assert.equal(view.voicePhase,'');
    assert.equal(state.frames.length,renewal?1:0);
  }
});
