import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source=readFileSync(new URL('../entry/src/main/ets/components/VideoAttachmentPreview.ets',import.meta.url),'utf8');
const code=stripTypeScriptTypes(source.split('  @Builder')[0].replace(/^import .*;$/gm,'')
  .replace('@Component','').replace('export struct','class')
  .replace(/@(StorageProp|State|Prop|Watch)(?:\('[^']+'\))?\s*/g,'')+'\n}\nnew VideoAttachmentPreview()');
const mode={Begin:0,Moving:1,End:2,Click:3};

function screen(sdkApiVersion=18) {
  const state={calls:[],timers:new Map(),clock:0,events:new Map(),failures:0};
  class VideoController {
    start(){state.calls.push('start');}
    stop(){state.calls.push('stop');}
    pause(){state.calls.push('pause');}
    setCurrentTime(value,seek){state.calls.push(['seek',value,seek]);}
  }
  const view=runInNewContext(code,{
    VideoController,deviceInfo:{sdkApiVersion},fileUri:{getUriFromPath:path=>'file://'+path},
    SliderChangeMode:mode,SeekMode:{Accurate:'accurate'},
    clearTimeout:id=>state.timers.delete(id),
    setTimeout(fn,delay){state.timers.set(++state.clock,{fn,delay});return state.clock;}
  });
  view.path='/sandbox/short.mp4';
  view.context=()=>({eventHub:{
    on:(event,callback)=>state.events.set(event,callback),
    off:(event,callback)=>{assert.equal(state.events.get(event),callback);state.events.delete(event);}
  }});
  view.onFailure=()=>state.failures++;
  view.aboutToAppear();
  return {view,state};
}

test('poster is the first frame without autoplay, with a precise pre-play seek on API 12–17',()=>{
  for(const version of [12,17,18,26]) {
    const {view,state}=screen(version);
    view.toggle();
    assert.deepEqual(state.calls,[]);
    const options=view.options();
    assert.equal(options.src,'file:///sandbox/short.mp4');
    assert.equal(options.controller,view.player);
    assert.equal(!!options.posterOptions?.showFirstFrame,version>=18);
    view.ready(0,180);
    assert.equal(view.prepared,true);
    assert.deepEqual(state.calls,version>=18?[]:[['seek',0.001,'accurate']]);
    assert.equal(view.playing,false);
    assert.equal(view.controlsVisible,false);
    view.aboutToDisappear();
  }
});

test('a single tap starts once, the panel hides after three seconds and remains visible on manual pause',()=>{
  const {view,state}=screen();
  view.ready(0,156);
  view.toggle();view.toggle();
  assert.deepEqual(state.calls,['start']);
  view.started(0);
  assert.equal(view.playing,true);
  assert.equal(view.controlsVisible,true);
  const autoHide=state.timers.get(view.hideTimer);
  assert.equal(autoHide.delay,3000);
  autoHide.fn();
  assert.equal(view.controlsVisible,false);
  view.toggleControls();
  assert.equal(view.controlsVisible,true);
  const stale=state.timers.get(view.hideTimer);
  view.toggle();
  view.paused(0);
  stale.fn();
  assert.equal(view.playing,false);
  assert.equal(view.controlsVisible,true);
  assert.deepEqual(state.calls,['start','pause']);
  view.toggleControls();assert.equal(view.controlsVisible,false);
  view.toggleControls();assert.equal(view.controlsVisible,true);
  assert.equal(state.timers.size,0);
});

test('dragging owns the time label and defers the exact seek until release; restoring a surface preserves the reading position',()=>{
  const {view,state}=screen();
  view.ready(0,3800);
  view.toggle();view.started(0);
  view.seek(7,mode.Begin);
  view.seek(3723.4,mode.Moving);
  view.update(0,9);
  assert.equal(view.time(view.elapsedSeconds),'1:02:03');
  assert.equal(view.time(64.1),'1:04');
  assert.equal(state.timers.size,0);
  assert.deepEqual(state.calls,['start']);
  view.seek(3723.4,mode.End);
  assert.deepEqual(state.calls.at(-1),['seek',3723.4,'accurate']);
  assert.equal(state.timers.get(view.hideTimer).delay,3000);
  view.paused(0);
  view.seek(3900,mode.Click);assert.equal(view.elapsedSeconds,3800);
  view.seek(57,mode.Click);
  view.ready(0,3800);
  assert.deepEqual(state.calls.at(-1),['seek',57,'accurate']);
  assert.equal(view.playing,false);
});

test('completion hides the controller, ignores a late update and allows replay from zero',()=>{
  const {view,state}=screen();
  view.ready(0,30);view.toggle();view.started(0);
  view.completed(0);
  assert.equal(view.playing,false);
  assert.equal(view.controlsVisible,false);
  view.update(0,29.5);
  assert.equal(view.elapsedSeconds,30);
  view.toggle();
  assert.deepEqual(state.calls.slice(-2),[['seek',0,'accurate'],'start']);
  assert.equal(view.elapsedSeconds,0);
});

test('foreground return never resumes audio by itself, even when pause races a pending start',()=>{
  for (const started of [false,true]) {
    const {view,state}=screen();
    view.ready(0,71);view.toggle();
    if(started) view.started(0);
    state.events.get('lobsterBackground')();
    assert.equal(state.calls.at(-1),'pause');
    assert.equal(view.controlsVisible,false);
    state.events.get('lobsterForeground')();
    view.started(0);
    assert.equal(view.playing,false);
    assert.equal(state.calls.at(-1),'pause');
    view.toggle();view.started(0);
    state.events.get('lobsterIndexHidden')();
    assert.equal(view.playing,false);
    assert.equal(view.controlsVisible,false);
    view.aboutToDisappear();
    assert.equal(state.calls.at(-1),'stop');
    assert.equal(state.events.size,0);
    assert.equal(state.timers.size,0);
    view.fail(0);view.started(0);
    assert.equal(state.failures,0);
    assert.equal(view.playing,false);
  }
});

test('replacement video ignores errors and time updates from the original; fallback is issued once per file',()=>{
  const {view,state}=screen();
  view.ready(0,17);view.toggle();view.started(0);
  const old=view.player;
  view.fail(0);view.fail(0);
  assert.equal(state.failures,1);
  view.path='/sandbox/compatible.mp4';
  view.replaceSource();
  assert.notEqual(old,view.player);
  view.fail(0);view.update(0,72);view.ready(0,999);
  assert.equal(view.duration,0);
  assert.equal(view.elapsedSeconds,0);
  assert.equal(state.failures,1);
  view.ready(1,11);view.toggle();view.started(1);
  assert.equal(view.playing,true);
  view.fail(1);view.fail(1);
  assert.equal(state.failures,2);
  assert.equal(view.playing,false);
  assert.equal(state.timers.size,0);
});

test('a focus-denied start leaves a retryable play button instead of a permanently locked start',()=>{
  const {view,state}=screen();
  view.ready(0,8);view.toggle();
  state.timers.get(view.startTimer).fn();
  view.toggle();
  assert.deepEqual(state.calls,['start','start']);
  assert.equal(state.failures,0);
});

test('the video canvas stays inline, black, centered, and exposes the preview controls for device tests',()=>{
  assert.match(source,/\.objectFit\(ImageFit\.Contain\)\.controls\(false\)\.autoPlay\(false\)/);
  assert.match(source,/id\('preview-video-toggle'\)\.width\(56\)\.height\(56\).*#BB28282C/);
  assert.match(source,/id\('preview-video'\).*backgroundColor\(Color\.Black\)/);
  assert.doesNotMatch(source,/requestFullscreen|setPreferredOrientation/);
  for(const id of ['surface','controls','play-pause','seek','position','duration'])assert.ok(source.includes("id('preview-video-"+id+"')"));
});
