import {analytics} from './analytics.mjs';
// LOBSTER_HARMONY_BUILD=/path/to/debug/project node --test tests/fixtures/model-picker-compiled.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const root = join(process.env.LOBSTER_HARMONY_BUILD ?? '.', 'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets');
const files = ['model/CloudModels','model/ModelPricing','model/ModelPickerPrices','model/ModelPromotion','components/ModelPriceBadge','components/GlassSurface','components/SheetIconButton','components/CloudModelSheet','components/ModelRestrictionDialog','components/DesktopModelList'];
const programs = files.map(file => stripTypeScriptTypes(readFileSync(join(root,file+'.ts'),'utf8')
  .replace(/^import .*?;$/gm,'').replace(/^@Observed$/gm,'').replace(/^export /gm,''),{mode:'transform'}));
const ids = ['glm-5.4','glm-5.3-flashx'];
const promotions = ['限时85折','限时6折'];
const catalog = {textModels:ids.map((modelId,i) => ({modelId,modelName:modelId,costMultiplier:'1.2',
  customTag:{text:promotions[i],textEn:i===0 ? 'Limited-time 15% off':'Limited-time 40% off'}})),imageModels:[],videoModels:[]};
const flush = () => new Promise(resolve=>setImmediate(resolve));

function fixture(desktop,english) {
  let deliver;
  const prices = new Promise(resolve => {deliver=resolve;});
  const painted = [], modelRowKeys=new Set(), header=[];
  class Property {
    constructor(value) {this.value=value;}
    get() {return this.value;} set(value) {this.value=value;} reset(value) {this.value=value;}
  }
  const ui = new Proxy({},{get:() => ()=>{}});
  const text = new Proxy({create:value=>painted.push(value)},{get:(obj,key)=>obj[key] || (()=>{})});
  class View {
    static create(child) {child.initialRender?.();}
    declareWatch() {}
    getUIContext() {return {getHostContext:()=>({config:{},getApplicationContext:()=>({eventHub:{on(){},off(){}}})})};}
    createStorageProp(key,fallback) {return new Property(key==='appLanguage' && english ? 'en':fallback);}
    ifElseBranchUpdateFunction(_,render) {render();}
    observeComponentCreation2(render) {render(1,true);}
    forEachUpdateFunction(_,list,render,key) {
      const isModel = list.some(row => row && typeof row==='object' && ('item' in row || 'model' in row || 'modelRef' in row || 'choice' in row));
      const next = isModel ? new Set() : undefined;
      list.forEach((row,i)=>{
        const id=key(row,i);
        if (isModel) {next.add(id); if (modelRowKeys.has(id)) return;}
        render(row,i);
      });
      if (next) {modelRowKeys.clear();next.forEach(id=>modelRowKeys.add(id));}
    }
  }
  const record=(name,props)=>new Proxy({}, {get:(_,key)=>props.includes(key)
    ? value=>header.push([name,key,value]) : ui[key]});
  const enumNames='FlexAlign HitTestMode AccessibilityRoleType BarState Alignment ButtonType Color DialogAlignment FlexWrap FontWeight GesturePriority HorizontalAlign ImageFit ItemAlign TextAlign TextOverflow'.split(' ');
  const uiNames='Button Column Divider Flex ForEach Gesture If Image LoadingProgress Row Scroll Search TapGesture'.split(' ');
  const bindings=createContext({analytics,...Object.fromEntries(enumNames.map(k=>[k,{}])),...Object.fromEntries(uiNames.map(k=>[k,ui])),
    ObservedObject:{GetRawObject:value=>value},SearchController:class {stopEditing() {}},ViewPU:View,ObservedPropertySimplePU:Property,ObservedPropertyObjectPU:Property,SynchedPropertyObjectOneWayPU:Property,
    SynchedPropertySimpleOneWayPU:Property,Text:text,ModelBrandIcon:class{},
    Row:record('row',['height']),Stack:record('face',['width','height','attributeModifier']),
    Button:record('button',['width','height','accessibilityText']),LengthMetrics:{vp:n=>n},
    setTimeout:()=>1,clearTimeout() {},loadCatalog:()=>prices,loadPresets:async()=>[],interfaceText:s=>s,iconTint:n=>n});
  for (const source of programs) runInContext(source,bindings);
  const Class=runInContext(desktop ? 'DesktopModelList':'CloudModelSheet',bindings);
  const rows=ids.map((id,index)=>({modelId:id,modelRef:desktop ? 'opaque-'+index:id,displayName:id,version:'v1',available:true,source:'subscription'}));
  const view = new Class(undefined,desktop ? {models:rows} : {rows});
  return {view,painted,header,deliver:()=>deliver(catalog)};
}

for (const desktop of [false,true]) for (const english of [false,true]) {
  test((desktop?'desktop':'cloud')+' picker '+(english?'English':'Chinese')+' paints both remote promotions when catalog arrives after the model rows',async()=>{
    const {view,painted,deliver}=fixture(desktop,english);
    view.aboutToAppear();view.initialRender();
    assert.ok(painted.includes('glm-5.4'));assert.ok(!painted.includes('限时85折'));
    deliver();await flush();painted.length=0;view.initialRender();
    assert.ok(painted.includes(english?'Limited-time 15% off':'限时85折'),JSON.stringify(painted));
    assert.ok(painted.includes(english?'Limited-time 40% off':'限时6折'));
    assert.ok(painted.includes('x1.20'));view.aboutToDisappear();
  });
}

test('cloud picker reserves a handle above both glass buttons without shrinking their hit areas',()=>{
  const {view,header}=fixture(false,false);
  view.initialRender();
  assert.deepEqual(header.slice(0,2),[['row','height',16],['row','height',4]]);
  for (const label of ['关闭','刷新']) {
    const i=header.findIndex(row=>row[2]===label);
    assert.ok(i>=4);
    assert.deepEqual(header.slice(i-2,i),[['button','width',44],['button','height',44]]);
    assert.deepEqual(header.slice(i+1,i+3),[['face','width',38],['face','height',38]]);
    assert.equal(typeof header[i+3][2].applyNormalAttribute,'function');
  }
});
