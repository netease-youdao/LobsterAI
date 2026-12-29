// Validate ArkUI builder output after assembleHap without depending on device pixels.
import {sessionActionLayout} from '../../entry/src/main/ets/model/SessionActionLayout.ts';
import {questionDraftKey} from '../../entry/src/main/ets/model/CloudQuestions.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const build = join(process.env.LOBSTER_HARMONY_BUILD ?? '.', 'entry/build/default');
const root = join(build, 'cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/components');
const source = name => readFileSync(join(root,name+'.ts'),'utf8');
const compile = code => stripTypeScriptTypes(code.replace(/^import .*?;$/gm,'').replace(/^export /gm,''),{mode:'transform'});
const render = {observeComponentCreation2:draw=>draw(1,true),ifElseBranchUpdateFunction:(_,draw)=>draw()};
const noop=()=>{};

test('answered details toggle independently and a new question version starts collapsed',()=>{
  const code=source('CloudDetailContent');
  const method=code.slice(code.indexOf('    answeredQuestion('),code.indexOf('    toolRow('));
  const widget=methods=>new Proxy(methods,{get:(target,key)=>target[key]??noop});
  const node=widget({});
  let click,details;
  const draw=runInNewContext(compile('class RowView {\n'+method+'\n}\nRowView.prototype.answeredQuestion'),{
    Column:node,Row:node,Text:node,Image:node,If:node,Circle:node,Scroll:node,ViewPU:node,
    Button:widget({onClick:fn=>click=fn}),ButtonType:{},Color:{},HorizontalAlign:{},TextOverflow:{},
    Alignment:{},NestedScrollMode:{},BarState:{},playTapFeedback:noop,iconTint:noop,
    QuestionMarkdown:class {constructor(_,props){details=props.source;}}
  });
  const view={...render,expandedAnswers:[],tr:s=>s};
  const first={runId:'r',questionId:'q',version:'1',prompt:'First line\nFull details'};
  const second={...first,questionId:'q2',prompt:'Another question'};
  function check(question,expected) {
    details=undefined;
    draw.call(view,question,questionDraftKey('task',question),'Summary');
    assert.equal(details,expected);
  }
  check(first,undefined);
  click();
  check({...first},first.prompt);
  check({...first,version:'2'},undefined);
  check(second,undefined);
  click();
  check(first,first.prompt);
  click();
  check(first,undefined);
  check(second,second.prompt);
});

test('expanded table measures the safe viewport and rotates only in portrait',()=>{
  const code=source('ReplyMarkdown');
  const stage=code.slice(code.indexOf('class LandscapeTableStage extends'),code.indexOf('export class ReplyMarkdown extends'));
  const frames=[];
  let measure;
  const initialRender=runInNewContext(compile(stage)+';LandscapeTableStage.prototype.initialRender',{
    ViewPU:class{}, Alignment:{Center:1}, If:{create:noop,pop:noop},
    Stack:{create:noop,pop:noop,clip:noop,onAreaChange:fn=>measure=fn,
      width:w=>{if(typeof w==='number')frames.push([w]);},
      height:h=>{if(typeof h==='number')frames.at(-1).push(h);},
      rotate:({angle})=>frames.at(-1).push(angle)}
  });
  const view={...render,stageWidth:0,stageHeight:0,content:noop};
  initialRender.call(view);
  assert.equal(frames.length,0);
  for(const [width,height] of [[360,780],[780,360],[420,420]]) {
    measure({}, {width,height});
    initialRender.call(view);
  }
  assert.deepEqual(frames,[[780,360,90],[780,360,0],[420,420,0]]);
});

test('only the header strip samples the page and its fade never captures gestures',()=>{
  const rows=[];
  let hitTest;
  const glass=runInNewContext(compile(source('GlassSurface'))+';({navigationBackdrop,navigationHeight})',{
    HitTestMode:{None:'none'},GradientDirection:{Bottom:1},Color:{Transparent:0},
    Column:{create:noop,width:noop,height:noop,pop:noop,accessibilityLevel:noop,hitTestBehavior:v=>hitTest=v},
    Row:{create:()=>rows.push({}),width:noop,height:h=>rows.at(-1).height=h,pop:noop,
      backgroundEffect:options=>rows.at(-1).blur=options,linearGradient:options=>rows.at(-1).fade=options.colors}
  });
  glass.navigationBackdrop.call(render);
  assert.equal(hitTest,'none');
  assert.equal(rows.length,2);
  assert.equal(rows[0].height,glass.navigationHeight);
  assert.ok(rows[0].blur.radius>0);
  assert.equal(rows[1].blur,undefined);
  const [[start],[end]]=rows[1].fade;
  assert.equal(start.id,rows[0].blur.color.id);
  const table=readFileSync(join(build,'intermediates/res/default/ResourceTable.txt'),'utf8');
  const names=new Map([...table.matchAll(/^color (\w+) (0x[\da-f]+)/gmi)].map(([,name,id])=>[Number(id),name]));
  for(const theme of ['base','dark']) {
    const path=new URL('../../entry/src/main/resources/'+theme+'/element/color.json',import.meta.url);
    const colors=new Map(JSON.parse(readFileSync(path,'utf8')).color.map(c=>[c.name,c.value]));
    const top=colors.get(names.get(start.id)), bottom=colors.get(names.get(end.id));
    assert.match(top,/^#[0-9A-F]{8}$/);
    assert.equal(top.slice(3),colors.get('home_canvas').slice(1),'match the canvas beneath the status bar');
    assert.ok(parseInt(top.slice(1,3),16)>=235,'keep text behind the menu from affecting the navigation');
    assert.equal(bottom,'#00'+top.slice(3),theme+' fade must change only opacity');
  }
});

test('drawer shadow follows a single round silhouette behind both system bars throughout a drag',()=>{
  const page=source('../pages/Index');
  const draw=page.slice(page.indexOf('private revealRadius('),page.indexOf('private drawerPanAllowed('));
  const layers=[];
  const node=new Proxy({create:options=>layers.push({options}),pop:noop,expandSafeArea:(_,edges)=>layers.at(-1).edges=[...edges]},
    {get:(target,key)=>target[key]??(v=>layers.at(-1)[key]=v)});
  const view=runInNewContext(compile('new class {'+draw+'}'),{
    Column:node,Stack:node,Alignment:{End:'right'},HitTestMode:{None:'none'},
    SafeAreaType:{SYSTEM:1,CUTOUT:2},SafeAreaEdge:{TOP:'top',BOTTOM:'bottom'}
  });
  for(const progress of [0,.05,.5,1]) {
    layers.length=0;
    Object.assign(view,render,{progress,drawerWidth:300,getUIContext:()=>({vp2px:n=>n*3})}).revealShadow();
    assert.equal(layers.length,2);
    const [shadow,shape]=layers;
    for(const layer of layers) {
      assert.equal(layer.height,'100%');
      assert.deepEqual(layer.edges,['top','bottom']);
    }
    assert.equal(shadow.opacity,progress);
    assert.equal(shadow.hitTestBehavior,'none');
    assert.equal(shadow.options.alignContent,'right');
    assert.equal(shadow.width-shape.width+shadow.translate.x,0);
    assert.equal(shadow.blur,12);
    assert.equal(shape.borderRadius,view.revealRadius());
    assert.ok(shape.width>=shape.borderRadius*2);
  }
});

test('navigation targets share a 16 vp visible gutter and a centered back glyph',()=>{
  const stack={},icon={};
  const node=state=>new Proxy({pop:noop},{get:(target,key)=>target[key]??(value=>state[key]=value)});
  const glass=runInNewContext(compile(source('GlassSurface'))+';({navigationPadding,glassBackFace})',{
    Stack:node(stack),Image:node(icon),Alignment:{Center:'center'},ImageFit:{Contain:'contain'},iconTint:noop
  });
  glass.glassBackFace.call(render);
  assert.equal(stack.create.alignContent,'center');
  assert.equal(stack.width,40);
  assert.equal(icon.objectFit,'contain');
  assert.equal(icon.width,16.5);
  assert.equal(icon.height,icon.width);
  for(const size of [40,44,48]) {
    const padding=glass.navigationPadding(size);
    assert.equal(padding.left+(size-stack.width)/2,16);
    assert.equal(padding.left,padding.right);
  }
});

test('long press lifts the source row, shades the bars and only requests confirmation on an enabled tap',()=>{
  const widget=methods=>new Proxy(methods,{get:(target,key)=>target[key]??noop});
  const controls=[];
  let longPress,cover,dim,bar,confirmed=0,opened=0;
  const program=runInNewContext(compile(source('SessionActions'))+';SessionActionItem.prototype',{
    ViewPU:class{},sessionActionLayout,analytics:{record:noop},playTapFeedback:noop,interfaceText:x=>x,iconTint:noop,
    Gesture:widget({}),GesturePriority:{},LongPressGesture:widget({onAction:fn=>longPress=fn}),
    HorizontalAlign:{},HitTestMode:{},Alignment:{},FlexAlign:{},ButtonType:{},Color:{},ModalTransition:{},
    Column:widget({backgroundColor:c=>{dim??=c;}}),Stack:widget({}),Image:widget({}),Text:widget({}),Row:widget({}),If:widget({}),
    Button:widget({createWithChild:()=>controls.push({}),onClick:fn=>controls.at(-1).click=fn,
      border:value=>controls.at(-1).border=value,clip:value=>controls.at(-1).clip=value,
      bindContentCover:(_,builder,opts)=>cover={...builder,...opts},enabled:v=>controls.at(-1).enabled=v})
  });
  const view={...render,showing:false,selected:true,history:false,reason:'',menuHeight:44,
    host:{x:0,y:36,width:360,height:700},content:noop,getUIContext:()=>({getHostContext:noop}),
    open:()=>opened++,remove:()=>confirmed++,bars:{dialog:(_,color)=>bar=color,hide:()=>bar=null}};
  for(const key of ['showActions','placement','actionsAppeared','actionLayer','deleteButton'])view[key]=program[key];
  program.initialRender.call(view);
  assert.equal(controls[0].border.radius,12);
  assert.equal(controls[0].clip,true);
  longPress({target:{area:{globalPosition:{x:16,y:280},width:270,height:44}}});
  controls[0].click();
  assert.equal(opened,0);
  cover.onWillAppear();
  view.reason='offline';
  cover.builder();
  assert.equal(dim.id,bar.id);
  assert.equal(controls.at(-1).enabled,false);
  controls.at(-1).click();
  assert.equal(confirmed,0);
  view.reason='';
  cover.builder();
  assert.equal(controls.at(-1).enabled,true);
  controls.at(-1).click();
  controls.at(-1).click();
  assert.equal(confirmed,1);
  assert.equal(view.showing,false);
  cover.onWillDisappear();
  assert.equal(bar,null);
});
