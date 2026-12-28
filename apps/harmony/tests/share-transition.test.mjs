import {recordingAnalytics} from './fixtures/analytics.mjs';
import {sharePanel} from './fixtures/share-panel.mjs';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { ShareExportGeometry } from '../entry/src/main/ets/model/ShareExportGeometry.ts';
import { SharePreviewGeometry } from '../entry/src/main/ets/model/SharePreviewGeometry.ts';

const read=name=>readFileSync(new URL('../entry/src/main/ets/components/'+name+'.ets',import.meta.url),'utf8');
const strip=code=>stripTypeScriptTypes(code.replace('@Component','').replace('export struct','class')
  .replace(/@(StorageProp|Prop|Watch|State)(\('[^']*'\))?\s*/g,'')+'\n}');
const component=strip(read('ConversationShare').split('  @Builder')[0].split('\n').filter(s=>!s.startsWith('import ')).join('\n'));
const preview=strip(read('ShareImagePreview').split('  build()')[0].split('\n').filter(s=>!s.startsWith('import ')).join('\n'));
const tick=()=>new Promise(resolve=>setImmediate(resolve));

// The web renderer, file writes, timers and share sheets in this test are inert
// substitutes. No external file is created and no system sheet opens.
function fixture() {
  const state={clock:0,timers:new Map(),removed:[],saved:[],sheets:[],shown:0,closed:0,
    show:async()=>{},exists:true,owner:{},render:async()=>{},valid:true};
  class Web {
    calls=[];
    refreshes=0;
    refresh(){this.refreshes++;}
    async runJavaScript(text) {
      this.calls.push(text);
      if(text.includes('window.cardHeight()'))return 250;
      return this.action?.(text);
    }
  }
  class Sheet {
    constructor(){state.sheets.push(this);}
    on(event,cb){this[event]=cb;}
    off(event,cb){assert.equal(cb,this[event]);this[event]=undefined;}
    show(){state.shown++;return state.show();}
  }
  const analytics=recordingAnalytics();
  state.tracked=analytics.events;
  const Share=runInNewContext(component+'\nConversationShare',{analytics,...sharePanel(),
    webview:{WebviewController:Web},SystemBarLayer:class{hide(){}},AppStorage:{get:()=>state.owner},
    util:{TextEncoder:class{encodeInto(text){return Buffer.from(text);}},generateRandomUUID:()=>String(++state.clock)},
    fileIo:{mkdir:async()=>{},OpenMode:{CREATE:1,WRITE_ONLY:2},open:async()=>({fd:1}),close:async()=>{},
      access:async()=>state.exists,unlink:async path=>state.removed.push(path)},
    systemShare:{ShareController:Sheet,SharedData:class{}},fileUri:{getUriFromPath:path=>path},
    interfaceText:text=>text,writeSharePng:()=>state.render(),maintainActivityShares:async()=>{},
    protectCacheFile:path=>state.saved.push(path),ShareExportGeometry,
    setTimeout(fn,delay){if (delay<1000)fn();else state.timers.set(++state.clock,fn);return state.clock;},
    clearTimeout:id=>state.timers.delete(id)
  });
  const view=new Share();
  Object.assign(view,{active:true,selectorReady:true,selected:['m'],rows:[{id:'m',eligible:true,blocks:[{text:'hello'}]}],
    close(){state.closed++;},validateRows:()=>state.valid,ctx:()=>({cacheDir:'virtual'})});
  const generate=async()=>{view.act('select');await view.generate(view.renderToken);};
  return {state,view,generate};
}

test('a burst of taps and repeated page-end callbacks can start only one export for the selected rows',async()=>{
  const {state,view}=fixture();
  view.act('select');
  const token=view.renderToken;
  view.act('select');
  assert.equal(view.phase,'generate');
  await Promise.all([view.generate(token),view.generate(token)]);
  assert.equal(view.web.calls.filter(s=>s.startsWith('window.prepareCard')).length,1);
  assert.equal(state.saved.length,1);
  const events=state.tracked.filter(e=>e.fields.operation==='generate_share_image');
  assert.deepEqual(events.map(e=>e.fields.outcome),['started','success']);
  assert.doesNotMatch(JSON.stringify(events),/hello|virtual/);
  assert.equal(view.phase,'preview');
  assert.equal(state.timers.size,0);
  const path=view.output;
  view.act('generate');
  assert.equal(view.phase,'preview');
  view.back();
  assert.equal(view.output,'');
  assert.deepEqual(state.removed,[path]);
  assert.deepEqual(view.selected,['m']);
  view.back();view.back();
  assert.equal(state.closed,1);
});

test('a cancelled renderer cannot append to the next document or clear its timeout',async()=>{
  const {view,state}=fixture();
  view.start();
  const latch=Promise.withResolvers();
  const token=view.renderToken;
  view.web.action=()=>latch.promise;
  const running=view.generate(token);
  const staleTimer=state.timers.get(view.renderTimeout);
  view.back();view.start();
  const current=view.renderToken;
  staleTimer();
  await view.generate(token);
  latch.resolve();await running;
  assert.notEqual(token,current);
  assert.deepEqual(view.web.calls,[]);
  assert.equal(view.notice,'');
  assert.equal(state.timers.size,1);
  await view.generate(current);
  assert.equal(view.phase,'preview');
});

test('when a renderer stops responding, keep the failed stage, reject late output and allow another attempt',async()=>{
  const {view,state,generate}=fixture();
  const write=Promise.withResolvers();
  state.render=()=>write.promise;
  const done=generate();
  await tick();
  assert.equal(view.stage,2);
  state.timers.get(view.renderTimeout)();
  assert.match(view.notice,/超时/);
  assert.equal(view.phase,'generate');
  view.act('generate');
  await tick();
  state.render=async()=>{};
  await generate();
  const latest=view.output;
  write.resolve();await done;
  assert.equal(view.phase,'preview');
  assert.equal(view.output,latest);
  assert.equal(view.notice,'');
  assert.equal(state.removed.length,1);
  assert.notEqual(state.removed[0],latest);
});

test('a loading selector cannot toggle rows, a timeout enables one reload, and disposal invalidates queued callbacks',async()=>{
  const {view,state}=fixture();
  const pending=Promise.withResolvers();
  view.selector.action=()=>pending.promise;
  const loading=view.prepareSelection();
  view.bridge.toggle('m');
  view.start();
  assert.equal(view.phase,'select');
  assert.deepEqual(view.selected,['m']);
  state.timers.get(view.selectionTimeout)();
  assert.equal(view.selectorFailed,true);
  view.retrySelection();view.retrySelection();
  assert.equal(view.selector.refreshes,1);
  view.aboutToDisappear();
  pending.resolve();await loading;
  await view.prepareSelection();
  assert.equal(view.selectorReady,false);
  assert.deepEqual(view.selected,['m']);
});

test('only shareCompleted shows success, once per active sheet',async()=>{
  const {view,state,generate}=fixture();
  const messages=[];
  view.getUIContext=()=>({getPromptAction:()=>({showToast:({message})=>messages.push(message)})});
  await generate();
  await view.deliver();
  const late=state.sheets[0].shareCompleted;
  state.sheets[0].dismiss();
  late();
  assert.deepEqual(messages,[]);
  await view.deliver();
  const completed=state.sheets[1].shareCompleted;
  completed();
  completed();
  state.sheets[1].dismiss();
  assert.deepEqual(messages,['操作成功']);
  assert.equal(state.sheets[1].shareCompleted,undefined);
});

test('the sheet remains single-flight through dismissal and a late failure cannot affect another export',async()=>{
  const {view,state,generate}=fixture();
  await generate();
  const first=view.output;
  await Promise.all([view.deliver(),view.deliver()]);
  assert.equal(state.shown,1);
  assert.equal(view.delivering,true);
  const old=state.sheets[0].dismiss;
  old();
  assert.equal(view.delivering,false);
  const result=Promise.withResolvers();
  state.show=()=>result.promise;
  const pending=view.deliver();
  await tick();
  old();
  assert.equal(view.delivering,true);
  view.back();
  assert.equal(state.sheets[1].dismiss,undefined);
  await generate();
  result.reject(Error('late failure'));await pending;
  assert.notEqual(view.output,first);
  assert.equal(state.removed.includes(first),false);
  assert.equal(view.notice,'');
  assert.equal(view.delivering,false);
});

test('missing files, changed owners or rows and preview decoding errors prevent a handoff',async()=>{
  for(const change of [
    (view,state)=>{state.exists=false;},(view,state)=>{state.owner={};},
    (view,state)=>{state.valid=false;},view=>{view.previewFailed=true;}
  ]) {
    const {view,state,generate}=fixture();
    await generate();
    change(view,state);
    await view.deliver();
    assert.equal(state.shown,0);
    assert.equal(view.delivering,false);
    if (!view.previewFailed)assert.match(view.notice,/重新生成/);
  }
});

test('a failed system presentation can be retried, with the old error dismissed', async()=>{
  const {view,state,generate}=fixture();
  await generate();
  state.show=async()=>{throw new Error('sheet unavailable');};
  await view.deliver();
  assert.equal(view.delivering,false);
  assert.match(view.notice,/重新生成/);
  state.show=async()=>{};
  await view.deliver();
  assert.equal(view.notice,'');
  assert.equal(state.shown,2);
  state.sheets[1].dismiss();
  assert.equal(view.delivering,false);
});

test('a tall preview requests a sampled PNG crop and zooming back in restores detail',async()=>{
  for(const sdkApiVersion of [12,18]) {
    const calls=[],released=[];
    const Preview=runInNewContext(preview+'\nShareImagePreview',{
      SharePreviewGeometry,deviceInfo:{sdkApiVersion},image:{
        CropAndScaleStrategy:sdkApiVersion>=18?{CROP_FIRST:2}:undefined,
        createImageSource:()=>({
          createPixelMap:async options=>{
            calls.push(options);
            return {release:async()=>released.push(options)};
          },release:async()=>{}
        })
      }
    });
    const view=new Preview();
    Object.assign(view,{pixelWidth:1080,pixelHeight:32000});
    view.aboutToAppear();
    view.geometry.layout(780,1280,1080,32000);view.sync();await tick();
    assert.equal(calls[0].desiredSize.width,540);
    assert.equal(calls[0].desiredSize.height,Math.floor(calls[0].desiredRegion.size.height/2));
    assert.equal(calls[0].cropAndScaleStrategy,sdkApiVersion>=18?2:undefined);
    view.geometry.setZoom(2.5,390,400);view.sync();await tick();
    assert.equal(calls.length,2);
    assert.equal(calls[1].desiredSize,undefined);
    assert.deepEqual(released,[calls[0]]);
    view.aboutToDisappear();
  }
});

test('rotation and a fast pan discard an obsolete region and release outstanding pixels after exit',async()=>{
  const calls=[];
  const Preview=runInNewContext(preview+'\nShareImagePreview',{
    SharePreviewGeometry,image:{createImageSource:()=>({
      createPixelMap:({desiredRegion})=>{
        const next=Promise.withResolvers();
        calls.push({...next,region:desiredRegion});return next.promise;
      },release:async()=>{throw Error('already closed');}
    })}
  });
  const view=new Preview();
  Object.assign(view,{pixelWidth:1080,pixelHeight:32000});
  view.aboutToAppear();
  view.geometry.layout(420,700,1080,32000);view.sync();
  view.geometry.layout(840,380,1080,32000);view.geometry.pan(0,-7000);view.sync();
  const released=[];
  const makePixel=id=>({release:async()=>{released.push(id);}});
  calls[0].resolve(makePixel(1));await tick();
  assert.equal(calls.length,2);
  assert.ok(calls[1].region.y>calls[0].region.y);
  assert.equal(view.pixels,undefined);
  const visible=makePixel(2);
  calls[1].resolve(visible);await tick();
  assert.equal(view.pixels,visible);
  view.geometry.pan(0,6000);view.sync();
  view.aboutToDisappear();
  calls[2].resolve(makePixel(3));await tick();
  assert.equal(view.pixels,undefined);
  assert.deepEqual(released,[1,2,3]);
  assert.equal(view.fallback,false);
});
