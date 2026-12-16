import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const file=name=>readFileSync(new URL('../entry/src/main/ets/'+name+'.ets',import.meta.url),'utf8');
function methods(source,from,to) {
  const a=source.indexOf(from),b=source.indexOf(to,a+from.length);
  assert.ok(a>=0&&b>a,from);
  return stripTypeScriptTypes('new class {\n'+source.slice(a,b)+'\n}');
}
const index=file('pages/Index');
const home=file('components/HomeComposer');
const drawer=methods(index,'  private drawerPanAllowed(', '  private settle(');
const editor=methods(home,'  private editorCurrent(', '  @Builder\n  textEditor(');
const target={tag:'chat-drawer'},CONTINUE=0,REJECT=1;
const TouchType={Down:0,Up:1,Move:2,Cancel:3};

function screen() {
  const state={events:[],rects:new Map()};
  const ui={
    vp2px:x=>x*3,
    getFocusController:()=>({clearFocus:()=>state.events.push('blur')}),
    getComponentUtils:()=>({getRectangleById:id=>{
      if(!state.rects.has(id))throw new Error('not mounted');
      return state.rects.get(id);
    }})
  };
  const view=runInNewContext(drawer,{GestureJudgeResult:{CONTINUE,REJECT},playTapFeedback:kind=>state.events.push(kind)});
  Object.assign(view,{pageVisible:true,inForeground:true,editing:true,drawerOpen:false,drawerWidth:300,
    syncShellBars(){state.drawingDrawer=this.drawingDrawer;},getUIContext:()=>ui,host:()=>({getApplicationContext:()=>({eventHub:{emit:name=>state.events.push(name)}})})});
  function pan(x,y,dx=14,dy=2){
    const event={offsetX:dx,offsetY:dy,fingerList:[{globalX:x+dx,globalY:y+dy}]};
    const result=view.judgeDrawerPan(target,event);
    if(result===CONTINUE)view.beginDrawerPan(event);
    return result;
  }
  return {state,view,pan};
}
const rect={windowOffset:{x:60,y:1200},size:{width:900,height:420}};

test('a right drag in chat dismisses the active keyboard at drag start, while vertical and opposite motion stay local',()=>{
  const {view,pan,state}=screen();
  state.rects.set('composer-touch-region',rect);
  assert.equal(pan(70,140,-24),REJECT);
  assert.equal(pan(70,140,12,10),REJECT);
  assert.equal(pan(70,140,10,20),REJECT);
  assert.deepEqual(state.events,[]);
  assert.equal(pan(70,140,16,6),CONTINUE);
  assert.equal(view.dragging,true);
  assert.equal(state.drawingDrawer,true);
  assert.deepEqual(state.events,['blur','lobsterVoiceDismiss']);
  view.drawerOpen=true;
  assert.equal(pan(80,450,-18),CONTINUE);
  assert.equal(pan(80,450,18),REJECT);
});

test('selection gestures are excluded by their original position in the active window, even outside the editor at claim time',()=>{
  for(const id of ['composer-touch-region','home-editor','cloud-question-answer','desktop-question-answer']){
    const {view,state,pan}=screen();
    state.rects.set(id,rect);
    assert.equal(pan(315,470,42),REJECT);
    assert.equal(pan(70,400,25,-9),REJECT);
    assert.equal(view.judgeDrawerPan({tag:'child-pan'},{}),CONTINUE);
    assert.equal(view.judgeDrawerPan({tag:undefined},{}),CONTINUE);
    assert.equal(view.judgeDrawerPan(target,{offsetX:20,offsetY:0,fingerList:[{},{}]}),REJECT);
    assert.deepEqual(state.events,[]);
    assert.equal(pan(80,397,20,5),CONTINUE);
    assert.equal(screen().pan(70,470),CONTINUE);
  }
});

test('modal routes, fullscreen editing, search, history, and inactive pages keep their gestures',()=>{
  const {view,state,pan}=screen();
  for(const key of ['loginRequired','deleting','desktopMenuId','filesOpen','agentSheet','showCases',
    'replyScrolling','detailMenuVisible','overlaySession','locationOpen','createModelOpen','historyOpen','historyDetail','searchOpen','searchDetail','pageVisible','inForeground']){
    const old=view[key];
    view[key]=!old;
    assert.equal(pan(40,140),REJECT,key);
    view[key]=old;
  }
  state.rects.set('composer-expanded-panel',rect);
  assert.equal(pan(40,140),REJECT);
  assert.deepEqual(state.events,[]);
  state.rects.clear();
  assert.equal(pan(40,140),CONTINUE);
});

test('a horizontal reply scroller holds the drag until release or cancellation',()=>{
  const {view,pan}=screen();
  const reply=file('components/ReplyMarkdown');
  const actions=runInNewContext(methods(reply,'  private regions:', '  selectionFeedback('));
  const web=runInNewContext(methods(reply,'  private holdingScroll:', '  aboutToDisappear():void'),{TouchType});
  Object.assign(web,{actions,onScrollTouch:active=>{view.replyScrolling=active;}});
  actions.setScrollRegions('[[0,0.25,1,2]]');
  const down=y=>web.replyTouch({type:TouchType.Down,touches:[{x:25,y}],target:{area:{width:360}}});
  for (const type of [TouchType.Up,TouchType.Cancel]) {
    down(180);
    assert.equal(pan(25,180),REJECT);
    web.replyTouch({type});
    assert.equal(pan(25,180),CONTINUE);
  }
  down(50);
  assert.equal(pan(25,50),CONTINUE);
  actions.setScrollRegions('[]');
  down(180);
  assert.equal(pan(25,180),CONTINUE);
});

test('drawer ignores the agent strip, accepts sparse single-touch IDs and only vibrates for a change',()=>{
  const {view,state,pan}=screen();
  assert.equal(view.judgeDrawerPan(target,{offsetX:18,offsetY:1,fingerList:[,{globalX:70,globalY:100}]}),CONTINUE);
  view.settle=open=>{view.drawerOpen=open;};
  view.toggleDrawer(false);
  view.toggleDrawer(true);
  state.rects.set('drawer-agent-strip',rect);
  assert.equal(pan(80,450,-18),REJECT);
  view.toggleDrawer(true);
  view.toggleDrawer(false);
  assert.deepEqual(state.events,['primary','primary']);
});

function compose(){
  const view=runInNewContext(editor,{TouchType});
  Object.assign(view,{editorEpoch:7,editing:false,fullscreen:false,voicePreview:false,limit:180,
    maximumHeight(){return this.limit},draftHeight(){return this.editing||this.voicePreview?230:44}});
  return view;
}

test('pressing a collapsed draft holds its layout through focus and keyboard resize until the finger lifts',()=>{
  const view=compose();
  view.observeEditorTouch(false,7,{type:TouchType.Down});
  view.editing=true;view.limit=92;
  view.observeEditorTouch(false,7,{type:TouchType.Move});
  assert.equal(view.inlineHeight(),44);
  assert.equal(view.showResize(),false);
  view.observeEditorTouch(false,7,{type:TouchType.Up});
  assert.equal(view.inlineHeight(),92);
  assert.equal(view.showResize(),true);
});

test('a selected multi-line draft retains its trailing space through blur, and cancellation releases the freeze',()=>{
  const view=compose();
  view.editing=true;
  view.observeEditorTouch(false,7,{type:TouchType.Down});
  view.editing=false;
  view.observeEditorTouch(false,7,{type:TouchType.Down});
  assert.equal(view.inlineHeight(),180);
  assert.equal(view.showResize(),true);
  view.observeEditorTouch(false,7,{type:TouchType.Cancel});
  assert.equal(view.inlineHeight(),44);
  assert.equal(view.showResize(),false);
});

test('replacement editors, fullscreen controls and stale touch events cannot inherit or release another selection',()=>{
  const view=compose();
  view.observeEditorTouch(false,7,{type:TouchType.Down});
  view.editorEpoch=8;view.editing=true;
  assert.equal(view.inlineHeight(),180);
  view.observeEditorTouch(false,8,{type:TouchType.Down});
  view.editing=false;
  view.observeEditorTouch(false,7,{type:TouchType.Up});
  view.observeEditorTouch(true,8,{type:TouchType.Cancel});
  assert.equal(view.inlineHeight(),180);
  view.observeEditorTouch(false,8,{type:TouchType.Up});
  assert.equal(view.inlineHeight(),44);
});
