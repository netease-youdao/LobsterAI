import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import * as draft from '../entry/src/main/ets/model/FeedbackDraft.ts';

// Exercise the view's ArkTS handlers with local picker, decoder, navigation and submission doubles.
const source=readFileSync(new URL('../entry/src/main/ets/pages/Feedback.ets',import.meta.url),'utf8');
const handlers=source.slice(source.indexOf('struct Feedback {'),source.indexOf('  @Builder'))
  .replace('struct Feedback','new class').replace(/@(StorageProp|Watch|State)(\('[^']*'\))?\s*/g,'');
const code=stripTypeScriptTypes(handlers+'}',{mode:'transform'});
function fixture(log=analytics){
  const state={images:['a'],limits:[],reads:[],releases:[],events:[],back:0,dialogs:[],calls:[],timers:new Map(),
    owner:{origin:'sample',owner:'local'},layers:[],next:0,opened:0};
  const view=runInNewContext(code,{
    analytics:log,...draft,interfaceText:s=>s,$r:s=>s,DialogAlignment:{Center:'center'},businessFormsConnection:()=>state.owner,
    feedbackDiagnostics:{record:(_,kind)=>state.events.push(kind)},util:{generateRandomUUID:()=>String(++state.next)},
    TextAreaController:class {stopEditing(){}},router:{back:()=>state.back++},
    SystemBarLayer:class {page(){if(!state.layers.includes(this))state.layers.push(this)}
      hide(){state.layers=state.layers.filter(layer=>layer!==this)}},
    CompactConfirmationDialog:args=>args,
    CustomDialogController:class {
      constructor(options){this.options=options}
      open(){state.dialogs.push(this);state.layers.push(this.options.builder.bars)}
      close(){this.options.onWillDisappear();this.options.onDidDisappear()}
    },
    setTimeout:(fn,ms)=>{state.timers.set(ms,fn);return ms},clearTimeout:ms=>state.timers.delete(ms),
    photoAccessHelper:{PhotoViewMIMETypes:{IMAGE_TYPE:'image'},PhotoViewPicker:class {
      async select(options){state.limits.push(options.maxSelectNumber);if(state.cancel) throw {code:16000050};
        return {photoUris:state.images}}
    }},
    fileIo:{OpenMode:{READ_ONLY:1},open:async uri=>({fd:{uri}}),close:async file=>state.reads.push(file.fd.uri),
      read:async(fd,buffer)=>{if(fd.done)return 0;fd.done=true;
        new Uint8Array(buffer).set(fd.uri==='bad'?[1,2,3]:[255,216,255]);return 3}},
    image:{createImageSource:()=>{
      if(state.decodeError)throw Error('bad decoder');
      return {getImageInfo:async()=>({size:{width:3200,height:1800}}),release:async()=>{},
        createPixelMap:async({desiredSize})=>{
          const id=++state.opened;
          if(state.decode)await state.decode;
          return {width:desiredSize.width,release:async()=>state.releases.push(id)};
        }};
    }},
    submitFeedback:async(_ctx,_conn,_current,id,category,text,photos)=>{
      state.calls.push({id,category,text,photos});
      if(state.submit)return await state.submit;
      throw Error('提交超时，请稍后重试');
    }
  });
  view.owner=state.owner;
  view.getUIContext=()=>({getHostContext:()=>({}),animateTo:(options,run)=>{run();options.onFinish()}});
  return {state,view};
}

test('picker cancellation is silent, an invalid batch rolls back, and retry uses the remaining image quota',async()=>{
  const {view,state}=fixture();
  view.updateText('draft');state.cancel=true;await view.pick();assert.equal(view.notice,'');
  state.cancel=false;state.images=[];await view.pick();assert.equal(view.reading,false);
  state.images=['a','bad'];await view.pick();
  assert.equal(view.photos.length,0);assert.match(view.notice,/格式/);assert.deepEqual(state.releases,[1]);
  state.images=Array(9).fill('a');await view.pick();
  assert.equal(view.photos[0].thumbnail.width,200);assert.equal(view.notice,'');
  state.images=['b'];await view.pick();await view.pick();
  assert.equal(state.limits.at(-1),1);assert.equal(state.limits.length,5);
  assert.equal(view.photos.length,10);assert.equal(view.draft,'draft');
});

test('canceling an import suppresses delayed thumbnails and keeps the next import intact',async()=>{
  const {view,state}=fixture();
  let finish;state.decode=new Promise(resolve=>finish=resolve);
  const pending=view.pick();await setImmediate();
  state.timers.get(250)();assert.equal(view.showImport,true);
  view.cancelImport();assert.equal(view.reading,false);
  state.decode=null;await view.pick();finish();await pending;
  assert.deepEqual(state.releases,[1]);assert.equal(view.photos.length,1);
  assert.deepEqual(state.events,['image_import_ok']);assert.equal(view.showImport,false);
});

test('a decoding failure shows a closable preview, retry opens it, back closes only the preview',async()=>{
  const {view,state}=fixture();await view.pick();const photo=view.photos[0];
  state.decodeError=true;await view.openPhoto(photo);assert.equal(view.previewFailed,true);
  view.back();state.decodeError=false;await view.openPhoto(photo);await view.openPhoto(photo);
  assert.equal(view.previewBitmap.width,1600);assert.equal(view.previewFailed,false);
  view.back();assert.equal(view.preview,'');assert.equal(state.back,0);assert.deepEqual(state.releases,[2]);
  view.removePhoto(photo);view.removePhoto(photo);assert.deepEqual(state.releases,[2,1]);
  view.back();assert.equal(state.back,1);
});

test('one discard dialog stays above the page after resume, keep editing preserves the draft, discard cancels an import',async()=>{
  const {view,state}=fixture();view.onPageShow();view.updateText('draft');
  view.back();view.back();assert.equal(state.dialogs.length,1);
  const dialog=state.dialogs[0];view.onPageHide();view.onPageShow();
  assert.equal(state.layers.at(-1),dialog.options.builder.bars);
  dialog.close();assert.equal(view.draft,'draft');assert.equal(state.layers.length,1);
  let finish;state.decode=new Promise(resolve=>finish=resolve);
  const pending=view.pick();await setImmediate();view.back();
  const discard=state.dialogs[1];discard.close();discard.options.builder.confirmAction();
  assert.equal(state.back,1);assert.equal(view.reading,false);
  finish();await pending;assert.equal(view.photos.length,0);assert.deepEqual(state.releases,[1]);
});

test('submit retry keeps the same request and photos until editing, busy and completed submissions cannot repeat',async()=>{
  const {view,state}=fixture();await view.pick();view.updateText('first');
  await view.send();await view.send();
  assert.equal(view.notice,'提交超时，请稍后重试');assert.equal(view.draft,'first');
  assert.equal(state.calls[0].id,state.calls[1].id);
  assert.equal(state.calls[0].photos[0],state.calls[1].photos[0]);
  view.updateText('updated');let finish;state.submit=new Promise(resolve=>finish=resolve);
  const pending=view.send();await view.send();view.back();await view.pick();view.removePhoto(view.photos[0]);
  assert.notEqual(state.calls[2].id,state.calls[0].id);assert.equal(state.back,0);
  assert.equal(state.dialogs.length,0);assert.equal(view.photos.length,1);
  finish('12345');await pending;await view.send();await view.pick();
  assert.equal(state.calls.length,3);assert.equal(state.limits.length,1);
  assert.equal(view.receipt,'12345');view.back();assert.equal(state.back,1);
});

test('account change closes a loading preview and late pixels cannot replace cleared content',async()=>{
  const {view,state}=fixture();await view.pick();view.updateText('old');
  let finish;state.decode=new Promise(resolve=>finish=resolve);
  const pending=view.openPhoto(view.photos[0]);await setImmediate();
  state.owner={...state.owner,owner:'other'};view.connectionChanged();finish();await pending;
  assert.equal(view.previewBitmap,undefined);assert.equal(view.preview,'');assert.equal(view.draft,'');
  assert.equal(view.photos.length,0);assert.deepEqual(state.releases,[1,2]);
});

test('feedback reports category, photo count and log choice without contact, text or receipt',async()=>{
  const log=recordingAnalytics();
  const {view,state}=fixture(log);
  await view.pick();
  view.category=2;view.logs=true;view.updateText('sensitive draft with name and phone');
  state.submit=Promise.resolve('private-receipt');
  await view.send();await view.send();
  assert.equal(log.events.length,2);
  const [start,end]=log.events;
  assert.equal(start.fields.operation_id,end.fields.operation_id);
  assert.deepEqual(log.events.map(({action,fields:{operation_id,duration_ms,...fields}})=>({action,...fields})),[
    {action:'feedback_action',category:'ai_report',image_count:'1',include_logs:'true',stage:'start',outcome:'started'},
    {action:'feedback_action',category:'ai_report',image_count:'1',include_logs:'true',stage:'end',outcome:'success'}
  ]);
});

test('the diagnostics card discloses exported fields and the upload cap in both languages',()=>{
  const {view}=fixture();
  for(const language of ['zh-Hans','en']) {
    view.language=language;
    const text=view.diagnosticSummary();
    assert.match(text,/50 MB/);
    assert.match(text,/运行状态|app status/);
    assert.match(text,/设备信息|device information/);
    assert.match(text,/通知|notification/);
  }
});

test('image action uses the centered 16vp Android photo symbol and preserves touch spacing',()=>{
  const start=source.indexOf("Image($r('app.media.profile_photo'))");
  const action=source.slice(start,source.indexOf('Blank()',start));
  assert.match(action,/feedback-add-photo-icon'\)\.width\(16\)\.height\(16\)/);
  assert.match(action,/feedback-add-photo-label[\s\S]*alignItems\(VerticalAlign\.Center\)/);
  assert.match(action,/minHeight:48/);
  assert.doesNotMatch(action,/\.translate\(|\.offset\(/);
});
