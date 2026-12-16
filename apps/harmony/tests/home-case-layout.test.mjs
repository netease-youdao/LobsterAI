import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import * as layout from '../entry/src/main/ets/model/HomeCaseLayout.ts';

test('landscape and large type skip the partial case sheet, including during rotation', () => {
  assert.deepEqual([false,true,false].map(landscape => layout.caseLargeOnly(landscape,1)),[false,true,false]);
  assert.equal(layout.caseLargeOnly(false,1.49),false);
  assert.equal(layout.caseLargeOnly(false,1.5),true);
  assert.equal(layout.caseLargeOnly(true,2),true);
  assert.equal(layout.largeCaseText(1.49),false);
  assert.equal(layout.largeCaseText(1.5),true);
});

test('case sheet uses the narrow insets below 400vp and keeps tablet side margins', () => {
  assert.equal(layout.caseInset(399,1),12);
  assert.equal(layout.caseInset(400,1),16);
  assert.equal(layout.caseInset(399,1.5),16);
  assert.equal(layout.caseSheetWidth(360),344);
  assert.equal(layout.caseSheetWidth(1200),624);
  assert.equal(layout.caseSheetWidth(0),1);
});

test('tabs include the widest translated title, individual padding, gaps and track insets', () => {
  assert.equal(layout.caseTabsFit(351,1,54,4),true);
  assert.equal(layout.caseTabsFit(350,1,54,4),false);
  assert.equal(layout.caseTabsFit(390,1,118,4),false);
  assert.equal(layout.caseTabsFit(850,1,118,4),true);
  assert.equal(layout.caseTabsFit(850,1,125,4),false);
  assert.equal(layout.caseTabsFit(850,1.5,54,4),false);
  assert.equal(layout.caseTabsFit(850,1,NaN,4),false);
});

test('the picker measures labels in vp and repositions tabs and cases independently', () => {
  const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
  const methods = source.slice(source.indexOf('  private caseNarrow('),source.indexOf('  @Builder\n  caseTab('));
  const picker = runInNewContext(stripTypeScriptTypes('new class {\n'+methods+'}'),{playTapFeedback(){},
    ...layout,capabilities:['a','b','c','d'].map(title => ({title})),ScrollAlign:{START:'start'}
  });
  const scrolls = [];
  Object.assign(picker,{
    category:0,caseFontScale:1,overlayWindowWidth:360,tr:text => text,
    getUIContext:()=>({px2vp:n => n/3,getMeasureUtils:()=>({
      measureTextSize:({textContent}) => ({width:textContent==='long label' ? 354 : 162})
    })}),
    caseContentScroller:{scrollTo:({yOffset,animation}) => scrolls.push(['body',yOffset,animation])},
    caseTabScroller:{scrollToIndex:(...args) => scrolls.push(['tabs',...args])}
  });
  assert.equal(picker.caseTabsSegmented(),true);
  picker.tr=text => text==='c' ? 'long label' : text;
  assert.equal(picker.caseTabsSegmented(),false);
  picker.chooseCaseCategory(3,true);
  picker.chooseCaseCategory(3,true);
  picker.overlayWindowWidth=800;
  assert.equal(picker.caseTabsSegmented(),true);
  picker.chooseCaseCategory(1,false);
  assert.deepEqual(scrolls,[['body',0,false],['tabs',3,true,'start'],['body',0,false]]);
  assert.equal(picker.category,1);
  picker.caseFontScale=1.5;
  assert.equal(picker.caseTabsSegmented(),false);
});
