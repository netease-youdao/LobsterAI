import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import test from 'node:test';

const source=readFileSync(new URL('../entry/src/main/ets/components/ModelThinkingSheet.ets',import.meta.url),'utf8');
const sizing=source.slice(source.indexOf('function thinkingOptions('),source.indexOf('@Component')).replace('export ','');
const methods=source.slice(source.indexOf('  private options('),source.indexOf('  @Builder'));
const program=stripTypeScriptTypes(sizing+'\nclass Sheet {\n'+methods+'\n}\n({Sheet,modelThinkingHeight})');
const {Sheet,modelThinkingHeight}=runInNewContext(program);

function open(options,preset,initial=''){
  const page=new Sheet();
  Object.assign(page,{model:{thinking:{options,default:preset}},initial});
  page.aboutToAppear();
  return page;
}

test('thinking sheet sizes only the available controls and omits duplicate or malformed options',()=>{
  for(const [options,rows,clearance=0] of [[undefined,0],['high',0],[[null,false,''],0],[['off'],0],[['off','high','high'],1],
    [['high'],1],[['medium','high'],1,44],[['off','medium','high'],2,44]]){
    const page=open(options,'off');
    assert.equal(modelThinkingHeight(page.model,false),142+57*rows+clearance);
    assert.equal(modelThinkingHeight(page.model,true),142+57*(rows+1));
  }
});

test('nested bottom sheet uses rendered window coordinates and converts only measured pixels',()=>{
  const page=open(['off','high','max'],'high');
  const frame=(x,y,width,height)=>({
    getPositionToWindowWithTransform:()=>({x,y}),
    getMeasuredSize:()=>({width:width*3,height:height*3})
  });
  const nodes={
    'effort-overlay':frame(0,32,390,844),
    'effort-options':frame(20,134+580,350,56)
  };
  page.getUIContext=()=>({getAttachedFrameNodeById:id=>nodes[id],px2vp:px=>px/3});
  page.updatePlacement();
  page.menuHeight=142;
  page.selectedCenter=43;
  assert.equal(page.menuLeft()+240,370);
  assert.equal(page.menuTop()+43+32,742);
  nodes['effort-options']=frame(20,134+520,350,56);
  page.updatePlacement();
  page.selectedCenter=105;
  assert.equal(page.menuTop()+105+32,682);
});

test('effort menu aligns the selected option to the row inside the visible window',()=>{
  const page=open(['off','high','max'],'high');
  page.viewport={x:40,y:32,width:390,height:844};
  page.effortRow={x:60,y:712,width:350,height:56};
  page.menuHeight=120;
  page.selectedCenter=34;
  assert.equal(page.menuLeft(),130);
  assert.equal(page.menuTop(),674);
  page.selectedCenter=86;
  assert.equal(page.menuTop(),622);
  page.effortRow.y=810;
  assert.equal(page.menuTop(),712);
  page.effortRow.y=40;
  assert.equal(page.menuTop(),12);
});

test('selecting effort closes only the options and keeps the new level as a draft',()=>{
  const page=open(['off','high','max'],'high');
  page.close=()=>assert.fail('closed the parameter sheet');
  page.commit=()=>assert.fail('committed before Done');
  page.effortOpen=true;
  page.chooseLevel('max');
  assert.equal(page.effortOpen,false);
  assert.equal(page.level,'max');
  page.toggleThinking();
  page.toggleThinking();
  assert.equal(page.level,'max');
});

test('thinking toggle remembers the last enabled choice and reset removes the explicit override',()=>{
  const page=open(['off','low','high'],'high','low');
  page.toggleThinking();
  assert.equal(page.level,'off');
  page.toggleThinking();
  assert.equal(page.level,'low');
  page.chooseLevel('high');
  page.toggleThinking();
  page.toggleThinking();
  assert.equal(page.level,'high');
  page.chooseLevel('low');
  page.resetLevel();
  assert.equal(page.level,'');
  assert.equal(page.effective(page.level),'high');
  page.toggleThinking();
  page.toggleThinking();
  assert.equal(page.level,'high');
});

test('an unsupported selection falls back to the first option and cannot re-enable a retired level',()=>{
  const page=open(['off','medium','high'],'high','retired');
  assert.equal(page.level,'off');
  page.toggleThinking();
  assert.equal(page.level,'high');
  page.chooseLevel('retired');
  assert.equal(page.level,'high');
  const alwaysEnabled=open(['low','high'],'high');
  alwaysEnabled.toggleThinking();
  assert.equal(alwaysEnabled.level,'high');
  const disabled=open(['off','low'],'off');
  disabled.toggleThinking();
  assert.equal(disabled.level,'low');
});
