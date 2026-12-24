// Exercise emitted ArkUI handlers after assembleHap. These checks do not assert device pixels.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { interfaceText } from '../../entry/src/main/ets/model/InterfaceText.ts';
import { timelineParts, toolFileDiff, toolDiffHeight, waitingForDesktopReply } from '../../entry/src/main/ets/model/ToolCalls.ts';

const root = join(process.env.LOBSTER_HARMONY_BUILD ?? '.', 'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/components');
const files = ['GlassSurface','ReadStateContent','ConversationTimeline','SessionHistory','ToolFileChanges'];
const code = files.map(name => stripTypeScriptTypes(readFileSync(join(root,name+'.ts'),'utf8')
  .replace(/^import .*?;$/gm,'').replace(/^export /gm,''),{mode:'transform'})).join('\n');
const noop = () => {};
function renderFixture(scale=1) {
  const controls=[], texts=[], heights=[];
  let control, drawingItem=false;
  const mock=methods=>new Proxy(methods,{get:(obj,key)=>obj[key]??noop});
  class Prop {
    constructor(value){this.value=value;}
    get(){return this.value;}
    set(value){this.value=value;}
  }
  class View {
    static create(child){child.initialRender();}
    getUIContext(){return {fp2px:n=>n*scale,px2vp:n=>n,getHostContext:()=>({config:{fontSizeScale:scale}})};}
    createStorageProp(_,value){return new Prop(value);}
    declareWatch(){}
    observeComponentCreation2(draw){draw(1,true);}
    ifElseBranchUpdateFunction(_,draw){draw();}
    forEachUpdateFunction(_,items,draw){items.forEach(draw);}
  }
  const names='Blank Column Row If Image ImageFit ScrollDirection HorizontalAlign VerticalAlign Alignment ButtonType FontWeight TextAlign Refresh List ForEach FlexAlign ViewStackProcessor Stack Curve Context NestedScrollMode BarState CopyOptions'.split(' ');
  const widgets = Object.fromEntries(names.map(name=>[name,mock({})]));
  const program = runInNewContext(code+'\n;({ConversationTimeline, SessionHistory, ToolFileChanges})',{
    ...widgets,ViewPU:View,ObservedPropertySimplePU:Prop,SynchedPropertyObjectOneWayPU:Prop,SynchedPropertySimpleOneWayPU:Prop,
    iconTint:x=>x,interfaceText,toolDiffHeight,waitingForDesktopReply,refreshIndicator:noop,Color:{Transparent:'transparent'},
    If:mock({canRetake:()=>false}),Text:mock({create:value=>texts.push(value)}),
    Scroll:mock({height:value=>heights.push(value)}),
    ListItem:mock({create:(render,lazy)=>{
      if(!lazy || drawingItem)return;
      drawingItem=true;
      try { render(1,true); } finally { drawingItem=false; }
    }}),
    Button:mock({createWithChild:()=>{control={};controls.push(control);},id:id=>control.id=id,
      accessibilitySelected:selected=>control.selected=selected,
      backgroundColor:bg=>control.background=bg,constraintSize:v=>control.maxWidth=v.maxWidth,
      enabled:enabled=>control.enabled=enabled,onClick:click=>control.click=click})
  });
  return {program,controls,texts,heights,toView:data=>Object.assign(new View(),data)};
}

test('empty remote history enables one reload while online and respects the large-text button width',()=>{
  for (const [online,scale,failed] of [[false,1,true],[true,1,true],[true,1.5,true],[true,1,false]]) {
    const {program,controls,toView,texts}=renderFixture(scale);
    const reloads=[];
    const state=toView({online,failed,refreshing:false,syncing:false,listHeight:620,language:'zh-Hans',
      rows:()=>[],cloudAvailable:()=>false,filters:noop,supports:()=>false,tr:text=>text,
      reload:retry=>reloads.push(retry)});
    program.SessionHistory.prototype.initialRender.call(state);
    const button=controls.find(item=>item.id==='history-reload');
    assert.equal(!!button,online && failed);
    assert.ok(texts.includes(failed?'暂时无法加载会话':'暂无远程会话'));
    if(button){
      assert.equal(button.maxWidth,scale>=1.5?'100%':180);
      assert.equal(button.enabled,true);
      button.click();
      assert.deepEqual(reloads,[true]);
    }
  }
});

test('a desktop conversation offers reload only online and preserves visible messages on a partial failure',()=>{
  for (const [offline,hasData,busy] of [[true,false,false],[false,false,false],[false,true,false],[false,true,true]]) {
    const {program,controls,toView}=renderFixture();
    let attempts=0;
    const state=toView({appLanguage:'zh-Hans',rows:hasData?[{}]:[],readOffline:offline,
      viewportHeight:600,readBusy:busy,readError:'test',retryReading:()=>attempts++});
    program.ConversationTimeline.prototype.readRetryNotice.call(state);
    if (offline) { assert.equal(controls.length,0);continue; }
    assert.equal(controls.length,1);
    assert.equal(controls[0].id,hasData?'detail-read-retry':'detail-initial-retry');
    assert.equal(controls[0].enabled,!busy);
    if (hasData) assert.equal(controls[0].background,'transparent');
    else assert.equal(controls[0].maxWidth,180);
    if (controls[0].enabled) controls[0].click();
    assert.equal(attempts,busy?0:1);
  }
});

test('desktop waiting and inline indicators are mutually exclusive through send, approval and reply', () => {
  const {program} = renderFixture();
  const user = {messageId:'u', role:'user', runId:'r', text:'hello'};
  const reply = {messageId:'a', role:'assistant', runId:'r', status:'streaming'};
  const thought = {type:'thinking', text:'plan'};
  const question = {type:'tool_input', toolName:'ask_user_question', toolCallId:'q'};
  const approval = {toolCallId:'q', runId:'r', status:'waiting_approval'};
  function indicators(response, tools = [], awaitingInput = false) {
    const messages = response ? [user,response] : [user];
    const desktopRun = {id:'r', status:'running', awaitingInput};
    const rows = timelineParts(messages, tools, [], undefined, desktopRun);
    const waiting = program.ConversationTimeline.prototype.waitingForReply.call({
      messages, rows, tools, desktopRun, waitingRun:awaitingInput ? '' : 'r', optimisticCreate:awaitingInput
    });
    return [waiting, rows.filter(row => row.showActivity).length];
  }
  assert.deepEqual(indicators(undefined, [], true), [false,0]);
  assert.deepEqual(indicators(), [true,0]);
  assert.deepEqual(indicators({...reply, blocks:[{type:'text',text:''}]}), [true,0]);
  assert.deepEqual(indicators(undefined, [approval]), [false,0]);
  assert.deepEqual(indicators({...reply, role:'tool', blocks:[question]}, [approval]), [false,0]);
  assert.deepEqual(indicators({...reply, blocks:[question,thought]}, [approval]), [false,0]);
  assert.deepEqual(indicators({...reply, blocks:[thought]}, [{...approval,runId:'old'}]), [false,1]);
  assert.deepEqual(indicators({...reply, blocks:[thought]}), [false,1]);
});

test('compiled desktop edits toggle Unified / Split without resizing the viewport or losing empty insertions',()=>{
  const {program,controls,texts,heights}=renderFixture();
  const diff=toolFileDiff({input:{type:'tool_input',toolName:'Edit',text:'{"oldText":"","newText":"hello"}'}});
  const card=new program.ToolFileChanges(undefined,{diff});
  card.initialRender();
  assert.deepEqual(controls.map(c=>c.selected),[true,false]);
  assert.deepEqual(texts,['修改内容','Unified','Split','+','hello']);
  controls[1].click();
  texts.length=0;
  card.initialRender();
  assert.deepEqual(controls.slice(-2).map(c=>c.selected),[false,true]);
  assert.deepEqual(texts,['修改内容','Unified','Split',' ',' ','+','hello']);
  assert.deepEqual(heights,[80,80]);
  controls.at(-2).click();
  assert.equal(card.split,false);
});

test('compiled new file previews retain trailing lines without a split control',()=>{
  const {program,controls,texts}=renderFixture(1.6);
  const diff=toolFileDiff({input:{type:'tool_input',toolName:'Write',text:JSON.stringify({content:'hello\n'})}});
  const card=new program.ToolFileChanges(undefined,{diff});
  card.initialRender();
  assert.equal(controls.length,0);
  assert.deepEqual(texts,['修改内容','hello\n']);
});
