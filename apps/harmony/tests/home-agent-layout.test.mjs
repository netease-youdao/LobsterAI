import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {homeAgentLayout} from '../entry/src/main/ets/model/HomeAgentLayout.ts';

test('normal and restored heights retain the Android halo, spacing and outer padding',()=>{
  for(const height of [168,720,168]){
    assert.deepEqual(homeAgentLayout(height,1,30),{inset:20,halo:84,gap:14});
  }
  assert.deepEqual(homeAgentLayout(198,1,60),{inset:20,halo:84,gap:14});
});

test('long draft above the keyboard keeps the full title and 56vp avatar',()=>{
  assert.deepEqual(homeAgentLayout(134,1,30),{inset:4,halo:82,gap:14});
  assert.deepEqual(homeAgentLayout(120,1,30),{inset:4,halo:68,gap:14});
  assert.deepEqual(homeAgentLayout(90,1,30),{inset:0,halo:56,gap:4});
  assert.deepEqual(homeAgentLayout(89,1,30),{inset:20,halo:0,gap:0});
});

test('a measured two-line name and scaled type reserve space before the decoration',()=>{
  assert.deepEqual(homeAgentLayout(134,1,60),{inset:4,halo:56,gap:10});
  assert.deepEqual(homeAgentLayout(134,1.5,90),{inset:20,halo:0,gap:0});
  assert.deepEqual(homeAgentLayout(120,1.5,0),homeAgentLayout(120,1.5,45));
  assert.deepEqual(homeAgentLayout(80,1.5,90),{inset:0,halo:0,gap:0});
  assert.deepEqual(homeAgentLayout(NaN,NaN,NaN),{inset:0,halo:0,gap:0});
});

test('every available height fits the title when possible, including fractional vp',()=>{
  for(const title of [28.2,30,45.12,60,81,92.1,120]){
    for(let height=0;height<300;height+=0.25){
      const {inset,halo,gap}=homeAgentLayout(height,1,title);
      assert.ok(inset>=0 && inset<=20);
      assert.ok(halo===0 ? gap===0 : halo>=56 && halo<=84 && gap>=4 && gap<=14);
      assert.ok(inset*2+halo+gap+title<=Math.max(title,height));
    }
  }
});

test('header measures actual title height, keeps warning actions outside the optional avatar',()=>{
  const component=readFileSync(new URL('../entry/src/main/ets/components/HomeAgentHeader.ets',import.meta.url),'utf8');
  assert.match(component,/homeAgentLayout\(this.viewportHeight,this.fontScale,this.titleHeight\)/);
  assert.match(component,/if \(this.headerLayout\(\).halo > 0\)[\s\S]*?diameter:56[\s\S]*?\n      \}\n      Text\(this.agent.label\)/);
  assert.match(component,/maxLines\(2\)[\s\S]*?onAreaChange[\s\S]*?this.titleHeight = height/);
  assert.match(component,/if \(this.warning\)[\s\S]*?this.action\(true\)[\s\S]*?this.action\(false\)/);
  assert.match(component,/padding\(\{top:this.headerLayout\(\).inset,bottom:this.headerLayout\(\).inset\}\)/);
});
