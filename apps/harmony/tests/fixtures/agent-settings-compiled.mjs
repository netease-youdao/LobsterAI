// LOBSTER_HARMONY_BUILD=/path/to/debug/project node --test tests/fixtures/agent-settings-compiled.mjs
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {join} from 'node:path';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {recordingAnalytics} from './analytics.mjs';

const pageFile=join(process.env.LOBSTER_HARMONY_BUILD ?? '.',
  'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets/pages/AgentSettings.ts');
const compiled=stripTypeScriptTypes(readFileSync(pageFile,'utf8').replace(/^import .*?;$/gm,''),{mode:'transform'});

function fixture(updateAgentSettings) {
  const analytics=recordingAnalytics();
  const storage=new Map();
  const painted={};
  class Property {
    constructor(value){this.value=value;}
    get(){return this.value;}
    set(value){this.value=value;}
  }
  class View {
    static create(){}
    declareWatch(){}
    createStorageProp(key,fallback){
      const prop=new Property(fallback);
      storage.set(key,prop);
      return prop;
    }
    observeComponentCreation2(render){render(1,true);}
    ifElseBranchUpdateFunction(id,render){painted.branch=id;render();}
  }
  const widget=name=>new Proxy({}, {get:(_,key)=>value=>{painted[name+'.'+key]=value;}});
  const connection={owner:'owner',origin:'origin'};
  const page=runInNewContext(compiled+'\nnew AgentSettings(undefined,{})',{
    ViewPU:View,ObservedPropertySimplePU:Property,ObservedPropertyObjectPU:Property,
    registerNamedRoute(){},SystemBarLayer:class{},ProfileNavigationButton:class{},navigationPadding:()=>({left:16,right:16}),
    ...Object.fromEntries(['Column','Stack','Row','Text','Scroll','If'].map(name=>[name,widget(name)])),
    SheetType:{},Alignment:{},TextAlign:{},FontWeight:{},VerticalAlign:{},
    interfaceText:text=>text,settingsSections:['identity','model','collaboration','memory','user'],
    desktopConnection:()=>connection,settingsRequest:()=>({}),updateAgentSettings,
    util:{generateRandomUUID:()=>'operation-id'},analytics
  });
  page.params={...connection,device:'device',agent:'agent'};
  // Only the overview's leaf widgets are replaced. The page owns the width binding and layout branch.
  page.overviewIdentity=()=>{};
  page.groups=()=>{};
  return {page,storage,painted,analytics};
}

test('compiled AgentSettings retains state methods and responds to window and app font changes',()=>{
  const {page,painted,storage}=fixture();
  for(const method of ['isSaving','isLargeText','isWide']) assert.equal(typeof page[method],'function',method);
  page.initialRender();
  for(const [width,scale,large,wide] of [
    [759,1,false,false],[760,1,false,true],[760,1.49,false,true],[760,1.5,true,false],
    [1200,2,true,false],[1200,1,false,true],[380,1,false,false]
  ]){
    painted['Column.onAreaChange']({}, {width});
    storage.get('appFontScale').set(scale);
    page.initialRender();
    assert.equal(page.viewportWidth,width);
    assert.equal(page.isLargeText(),large);
    assert.equal(page.isWide(),wide);
    assert.equal(painted['Column.constraintSize'].maxWidth,wide ? 1080 : 680);
    assert.equal(painted.branch,wide ? 0 : 1);
  }
});

for(const timeout of [false,true]){
  test('compiled save blocks repeated submits and status checks until '+(timeout?'timeout':'acknowledgement'),async()=>{
    const calls=[],reopened=[];
    const gate=Promise.withResolvers();
    const {page,analytics}=fixture(async(_request,device,agent,section,id,_snapshot,value,pending)=>{
      calls.push({device,agent,section,id,value});
      if(calls.length>1) return 'applied';
      pending();
      return gate.promise;
    });
    Object.assign(page,{pageActive:true,section:2,editing:true,fromOverview:true,
      snapshot:{data:{value:{selected:[]}}},draftMembers:[{agentId:'other',agentVersion:'2'}],
      open:(...args)=>reopened.push(args)});
    assert.equal(page.isSaving(),false);
    const saving=page.save(false);
    assert.equal(page.isSaving(),true);
    assert.equal(page.savingSection,2);
    assert.equal(page.pendingId,'operation-id');
    assert.deepEqual([0,1,2,3,4].map(i=>page.canOpenSection(i)),[true,false,false,true,true]);
    await page.save(false);
    await page.save(true);
    page.retryOverview();
    assert.equal(calls.length,1);
    assert.equal(page.isSaving(),true);
    assert.equal(calls[0].section,'collaboration');
    assert.equal(calls[0].value.selected[0].agentId,'other');
    assert.deepEqual(reopened,[]);
    if(timeout) gate.reject(Error('TIMEOUT'));
    else gate.resolve('applied');
    await saving;
    assert.equal(page.isSaving(),false);
    assert.equal(page.savingSection,-1);
    assert.equal(page.canOpenSection(2),true);
    if(timeout){
      assert.equal(page.pendingId,'operation-id');
      assert.deepEqual(reopened,[]);
      await page.save(true);
      assert.equal(calls.length,2);
      assert.equal(calls[1].id,calls[0].id);
      assert.equal(calls[1].value,undefined);
    }
    assert.equal(calls.filter(call=>call.value!==undefined).length,1);
    assert.equal(page.pendingId,'');
    assert.deepEqual(reopened,[[2,true]]);
    assert.deepEqual(analytics.events.map(event=>event.fields.outcome),['started',timeout?'unconfirmed':'applied']);
  });
}
