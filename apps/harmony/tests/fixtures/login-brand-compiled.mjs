// Run inside a debug Harmony project after assembleHap.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const root = new URL('../../entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/', import.meta.url);
function load(file,names) {
  const source = readFileSync(new URL(file+'.ts',root),'utf8').replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  return runInNewContext(stripTypeScriptTypes(source,{mode:'transform'})+'\n;({'+names+'})',{ViewPU:class{},registerNamedRoute() {}});
}
const { LoginFlow,Step }=load('pages/LoginMethod','LoginFlow,Step');
const { LoginBrandMotion }=load('components/LoginBrandMotion','LoginBrandMotion');
function component(cls,fields) {
  const result = Object.create(cls.prototype);
  for (const [key,value] of Object.entries(fields)) Object.defineProperty(result,key,{value,writable:true});
  return result;
}
test('motion only runs on the visible welcome page outside overlays and with normal accessibility motion',()=>{
  const fields={visiblePage:true,step:Step.Method,methodsOpen:false,employeeConfirmation:'',employeeFailed:false,error:'',touchGuide:false,reducedMotion:false};
  assert.equal(component(LoginFlow,fields).brandMotionAllowed(),true);
  for (const changed of [{visiblePage:false},{step:Step.Consent},{step:Step.Phone},{methodsOpen:true},{error:'error'},
    {employeeConfirmation:'account'},{employeeFailed:true},{touchGuide:true},{reducedMotion:true}]) {
    assert.equal(component(LoginFlow,{...fields,...changed}).brandMotionAllowed(),false);
  }
});
for (const eyebrow of [false,true]) test((eyebrow?'eyebrow':'brand')+' uses Android timing and resets on pause, resume and unmount',()=>{
  const animations=[];
  function createAnimator(opts) {
    const animation={...opts,active:false,play(){this.active=true;},cancel(){this.active=false;}};
    animations.push(animation);return animation;
  }
  const view=component(LoginBrandMotion,{eyebrow,running:true,phase:0,entrance:1,getUIContext:()=>({createAnimator})});
  view.aboutToAppear();const [entrance,pulse]=animations;
  assert.equal(entrance.duration,460);assert.equal(entrance.delay,eyebrow?50:0);assert.equal(pulse.duration,eyebrow?2200:3200);
  assert.equal(pulse.direction,'alternate');assert.equal(pulse.iterations,-1);
  entrance.onFrame(.5);pulse.onFrame(1);assert.ok(view.entrance>.5);assert.ok(view.scaleFactor()>1);
  view.running=false;view.syncMotion();assert.ok(!pulse.active);assert.ok(!entrance.active);assert.equal(view.scaleFactor(),1);
  assert.equal(view.entrance,1);pulse.onFrame(.5);assert.equal(view.phase,0);
  view.running=true;view.syncMotion();assert.equal(animations.length,3);
  view.aboutToDisappear();assert.ok(animations.every(a=>!a.active));
  view.running=false;view.aboutToAppear();assert.equal(animations.length,3);assert.equal(view.entrance,1);
});
