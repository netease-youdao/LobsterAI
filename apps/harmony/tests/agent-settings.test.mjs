import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readAgentSettings, updateAgentSettings, settingsModels, subscriptionLocked} from '../entry/src/main/ets/model/AgentSettings.ts';

const now = Date.parse('2026-12-09T01:00:00Z');
const binding = {id:'b',version:'2',accountEpoch:'1'};
const caps = {schemaVersion:1,deviceId:'d',agentId:'a',supported:true,online:true,
  binding,serverTime:new Date(now).toISOString(),sections:{identity:{readable:true},model:{readable:true,directEditable:true}}};
const read = {operationId:'r',type:'read',section:'identity',status:'succeeded',result:{revision:'1',
  documentState:'present',readAt:caps.serverTime,value:{text:'助手身份'},expiresAt:new Date(now+30000).toISOString()}};
function transport(handle,access=()=>caps) {
  return async (path,body) => JSON.stringify(path.endsWith('/capabilities') ? {capabilities:['agent_settings_v1']} :
    path.endsWith('/settings-capabilities') ? access() : await handle(path,body));
}
function load(request) {
  return readAgentSettings(request,'d','a','identity','r',()=>true,()=>now,async()=>{});
}
test('read verifies identity and expiry before displaying the document',async()=>{
  assert.equal((await load(transport(()=>read))).deadline,now+30000);
  for (const invalid of [{...read,operationId:'other'},{...read,result:{...read.result,value:{text:''}}},
    {...read,result:{...read.result,expiresAt:caps.serverTime}}]) {
    await assert.rejects(load(transport(()=>invalid)),/INVALID_RESULT|EXPIRED/);
  }
  let accessCount=0;
  await assert.rejects(load(transport(()=>read,()=>++accessCount===1 ? caps :
    {...caps,binding:{...binding,accountEpoch:'2'}})),/SETTINGS_ACCESS_REVOKED/);
});
const snapshot={data:{revision:'4',value:{}},binding,access:caps.sections.model,deadline:now+30000};
function update(request, snap=snapshot) {
  return updateAgentSettings(request,'d','a','model','w',snap,{modelRef:'m',modelVersion:'1'},()=>{},()=>true,()=>now,async()=>{});
}
test('write reconciles a lost acknowledgement without submitting twice',async()=>{
  let writes=0,polls=0;
  const result=await update(transport((path,body)=>{
    if (body) {
      writes++; const payload=JSON.parse(body);
      assert.equal(payload.expectedRevision,'4'); assert.equal(payload.operationId,'w');
      throw Error('connection lost');
    }
    assert.equal(path,'/api/remote/v1/agent-settings-operations/w');
    return {operationId:'w',type:'update',section:'model',status:++polls===1?'applying':'applied',result:{effect:'future_safe_boundary'}};
  }));
  assert.equal(result,'applied'); assert.equal(writes,1); assert.equal(polls,2);
});
test('write rejects expired data, changed binding and revoked editing before submission',async()=>{
  let sends=0;
  const request=transport(()=>{sends++});
  await assert.rejects(update(request,{...snapshot,deadline:now}),/EXPIRED/);
  await assert.rejects(update(request,{...snapshot,binding:{...binding,version:'3'}}),/SETTINGS_ACCESS_REVOKED/);
  await assert.rejects(update(transport(()=>{sends++},()=>({...caps,sections:{model:{readable:true}}}))),/SETTINGS_ACCESS_REVOKED/);
  assert.equal(sends,0);
});

test('模型选择器保留可查看的订阅锁定项，过滤离线和无权使用的自定义模型',async()=>{
  const locked={modelRef:'subscriber',version:'1',source:'subscription',available:false,unavailableReason:'PERMISSION_DENIED'};
  const selectable={...locked,modelRef:'enabled',available:true};
  const custom={...locked,modelRef:'custom',source:'custom'};
  const offline={...locked,modelRef:'offline',unavailableReason:'DEVICE_OFFLINE'};
  const rows=await settingsModels(async()=>JSON.stringify({items:[selectable,locked,custom,offline]}),'desktop');
  assert.deepEqual(rows,[selectable,locked]);
  assert.deepEqual(rows.map(subscriptionLocked),[false,true]);
});

test('saved model readback retains confirmation without restoring old directory defaults', async () => {
  const { readFileSync } = await import('node:fs');
  const { stripTypeScriptTypes } = await import('node:module');
  const { runInNewContext } = await import('node:vm');
  const src = readFileSync(new URL('../entry/src/main/ets/pages/AgentSettings.ets',import.meta.url),'utf8');
  const methods = ['refreshingSavedModel','previewModel','overviewChoice','subtitle'].map(name =>
    src.match(new RegExp('  private '+name+'\\(.*?\\n  \\}', 's'))[0]);
  const state = runInNewContext(stripTypeScriptTypes('new class {'+methods.join('\n')+'}'),
    {settingsHints:['','hint'],thinkingLabel:level=>level});
  state.preview = () => undefined;
  state.tr = key => key;
  state.params = {agent:'a',modelLabel:'old model'};
  state.catalogMember = () => ({defaultInput:{modelRef:'m',modelVersion:'1',thinkingLevel:'high'}});
  state.overviewModels=[{modelRef:'m',version:'1'}];
  state.section=1;
  assert.equal(state.overviewChoice()?.modelRef,'m');
  assert.equal(state.subtitle(1),'思考等级 · high');
  state.savedOverview=true;
  assert.equal(state.overviewChoice(),undefined);
  assert.equal(state.subtitle(1),'hint');
  state.error='TIMEOUT';
  assert.equal(state.overviewChoice(),undefined);
  assert.equal(state.subtitle(1),'hint');
  assert.match(src,/if \(this\.savedOverview && !this\.isSaving\(\)\) \{[\s\S]*?id\('settings-saved'\)/);
  assert.match(src,/\(!this.refreshingSavedModel\(\) && this.params.modelLabel\)/);
  assert.match(src,/onPageShow\(\):void \{[\s\S]*?this.open\(this.section,this.savedOverview\)/);
  state.snapshot={data:{}};
  state.preview=() => ({snapshot:{data:{value:{modelRef:'new',modelVersion:'2',thinkingLevel:'low'}}}});
  state.overviewModels.push({modelRef:'new',version:'2'});
  assert.equal(state.overviewChoice()?.modelRef,'new');
  assert.equal(state.subtitle(1),'思考等级 · low');
  state.preview=() => ({snapshot:{data:{value:{modelRef:'new',modelVersion:'2'}}}});
  assert.equal(state.subtitle(1),'hint');
});

async function pageMethods(file, names, bindings) {
  const {readFileSync} = await import('node:fs');
  const {stripTypeScriptTypes} = await import('node:module');
  const {runInNewContext} = await import('node:vm');
  const source = readFileSync(new URL('../entry/src/main/ets/'+file+'.ets',import.meta.url),'utf8');
  const methods = names.map(name => {
    const match = source.match(new RegExp('^  private (?:async )?'+name+'\\(', 'm'));
    assert.ok(match,file+' must define '+name+'() as a method');
    const start = match.index;
    const next = source.indexOf('\n  ', start+2);
    if (source.slice(start,next).endsWith('}')) return source.slice(start,next);
    return source.slice(start,source.indexOf('\n  }',start)+4);
  });
  return runInNewContext(stripTypeScriptTypes('new class {'+methods.join('\n')+'}'),{analytics,...bindings});
}

test('collaboration receipt arriving while reading identity refreshes only after returning, retries reads without resending', async () => {
  const keys=['identity','model','collaboration','memory','user'];
  const writes=[], reads=[];
  let respond;
  const page = await pageMethods('pages/AgentSettings',
    ['isSaving','canOpenSection','back','save','open','reset','fail','updateOverview'],{
      settingsSections:keys,desktopConnection:()=>({owner:'o',origin:'h'}),clock:()=>now,wait:async()=>{},
      util:{generateRandomUUID:()=>'w'},settingsRequest:()=>({}),clearTimeout(){},setTimeout(){return 0;},
      updateAgentSettings:async (_r,_d,_a,key,id,_s,_v,pending,current) => {
        writes.push([key,id]); pending();
        await new Promise(resolve=>{respond=resolve;});
        assert.ok(current());
        return 'applied';
      }
    });
  Object.assign(page,{params:{device:'d',agent:'a'},section:2,pageEpoch:1,epoch:1,savingSection:-1,deferredSavedSection:-1,
    editing:true,snapshot,previews:[{section:'collaboration'}],reads:new Map(),pending:new Map(),
    pendingId:'',fromOverview:true,pageCurrent:e=>e===page.pageEpoch,valid:e=>e===page.epoch,
    editValue:()=>({selected:[{agentId:'a'}]})});
  page.readSection=async (key,fresh)=>{
    reads.push([key,fresh]);
    if (key==='identity') return {deadline:now+1000,data:{value:{text:'助手身份'}},access:{}};
    if (reads.length <=3) throw Error('TIMEOUT');
    return {deadline:now+1000,data:{value:{selected:[{agentId:'a'}]}},access:{}};
  };
  const writing=page.save(false);
  assert.equal(page.isSaving(),true);
  assert.deepEqual(keys.map((_,i)=>page.canOpenSection(i)),[true,false,false,true,true]);
  await page.open(0);
  assert.equal(page.snapshot.data.value.text,'助手身份');
  assert.equal(page.isSaving(),true);
  respond(); await writing;
  assert.equal(page.isSaving(),false);
  assert.equal(page.section,0);
  assert.equal(page.snapshot.data.value.text,'助手身份');
  assert.equal(page.error,'');
  assert.ok(!page.previews.length);
  assert.deepEqual(reads,[['identity',false]]);
  page.back();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.section,2);
  assert.equal(page.savedOverview,true);
  assert.equal(page.error,'TIMEOUT');
  assert.deepEqual(reads,[['identity',false],['collaboration',true],['collaboration',true]]);
  await page.open(page.section,page.savedOverview,false);
  assert.equal(page.error,'');
  assert.equal(page.snapshot.data.value.selected.length,1);
  assert.deepEqual(writes,[['collaboration','w']]);
});

test('locked active key never checks or promotes a model, absent custom source falls back and stale restriction closes', async () => {
  const page=await pageMethods('components/DesktopModelList',
    ['modelKey','source','selected','effectiveSource','rows','shownHeading','modelsChanged'],{subscriptionLocked});
  const available={source:'subscription',modelRef:'a',version:'v',displayName:'A',available:true};
  const locked={...available,modelRef:'b',displayName:'B',available:false,unavailableReason:'PERMISSION_DENIED'};
  Object.assign(page,{models:[available,locked],activeKey:page.modelKey(locked),modelSource:'custom',modelQuery:''});
  assert.deepEqual(page.rows().map(m=>m.modelRef),['a','b']);
  assert.equal(page.effectiveSource(),'subscription');
  assert.equal(page.selected(locked),false);
  assert.equal(page.shownHeading(available,0),'全部模型');
  assert.equal(page.shownHeading(locked,1),'');
  let close=0;
  page.restrictedKey=page.modelKey(locked); page.notice={close:()=>close++};
  page.modelsChanged(); assert.equal(close,0);
  page.models=[available,{...locked,available:true}];
  page.modelsChanged(); assert.equal(close,1);
  assert.deepEqual(page.rows().map(m=>m.modelRef),['b','a']);
  assert.equal(page.shownHeading(page.rows()[0],0),'当前使用');
  assert.equal(page.shownHeading(available,1),'更多');
  page.modelQuery='A';
  assert.deepEqual(page.rows().map(m=>m.modelRef),['a']);
  assert.equal(page.shownHeading(available,0),'');
  page.modelQuery='';
  page.models.push({...available,modelRef:'c',source:'custom'});
  assert.equal(page.effectiveSource(),'custom');
  assert.deepEqual(page.rows().map(m=>m.modelRef),['c']);
});

test('failed direct editor reads move to detail and retry stays there without reopening an editor', async()=>{
  for(const index of [1,2]){
    let available=true,resolveRead,requests=0;
    const state=await pageMethods('pages/AgentSettings',
      ['isSaving','canOpenSection','open','reset','fail','retryDetail','updateOverview','back','title','detail'],{
      settingsSections:['identity','model','collaboration'],desktopConnection:()=>available?{}:undefined,
      settingsModels:async()=>[{modelRef:'m',available:true}],settingsRequest:()=>({}),clock:()=>now,
      clearTimeout(){},setTimeout(){return 1;}
    });
    Object.assign(state,{epoch:0,section:-1,savingSection:-1,deferredSavedSection:-1,previews:[],pending:new Map(),pageActive:true,
      valid:e=>e===state.epoch,params:{device:'d'},beginPrefetch:()=>{},
      readSection:async()=>{if(++requests===1) throw Error('TIMEOUT');return await new Promise(done=>resolveRead=done);},
      beginEdit:()=>assert.fail('retry should not open the editor')});
    await state.open(index);
    assert.equal(state.section,index);
    assert.equal(state.fromOverview,false);
    assert.equal(state.detail(),'读取超时，请确认电脑在线后重试。');
    state.retryDetail();state.retryDetail();
    assert.equal(requests,2);assert.equal(state.busy,true);
    assert.equal(state.canOpenSection(index),false);
    resolveRead({data:{value:{}},deadline:now+30000,access:{directEditable:true}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(state.busy,false);assert.ok(state.snapshot);
    assert.equal(state.fromOverview,false);assert.equal(state.editing,false);
    state.back();assert.equal(state.section,-1);
    available=false;
    await state.open(index);
    assert.equal(state.fromOverview,false);
    assert.equal(state.title(),'等待电脑连接');
  }
});

test('overview checks existing writes by id and saved reads by section without resubmitting',async()=>{
  const calls=[];
  const state=await pageMethods('pages/AgentSettings',['isSaving','retryOverview'],{});
  Object.assign(state,{pageActive:true,savingSection:-1,section:2,pendingId:'old',savedOverview:false,
    save:check=>calls.push(['verify',check]),open:(...args)=>calls.push(['open',...args])});
  state.retryOverview();
  state.pendingId='';state.savedOverview=true;
  state.retryOverview();
  state.busy=true;state.retryOverview();
  state.busy=false;state.pageActive=false;state.retryOverview();
  assert.deepEqual(calls,[['verify',true],['open',2,true,false]]);
});

test('assistant save reports stable section and outcome once, a subsequent status check is not a second save',async()=>{
  for(const [answer,outcome,reason] of [['applied','applied',undefined],['permission','failed','rejected'],['TIMEOUT','unconfirmed','timeout']]){
    const log=recordingAnalytics();
    const page=await pageMethods('pages/AgentSettings',['isSaving','save'],{
      analytics:log,settingsSections:['model'],desktopConnection:()=>({}),clock:()=>now,wait:async()=>{},
      util:{generateRandomUUID:()=>'private-command'},settingsRequest:()=>({}),
      updateAgentSettings:async()=>{if(answer==='TIMEOUT')throw Error(answer);return answer;}
    });
    Object.assign(page,{params:{device:'private-device',agent:'private-agent'},section:0,pageEpoch:1,savingSection:-1,
      editing:true,previews:[],reads:new Map(),pending:new Map(),pendingId:'',fromOverview:true,pageCurrent:()=>true,
      editValue:()=>({modelRef:'private-model'}),open(){},fail(){}});
    await page.save(false);
    page.pendingId='private-command';await page.save(true);
    assert.deepEqual(log.events.map(({action,fields})=>[action,fields.operation,fields.section,fields.outcome,fields.reason_code]),[
      ['agent_settings_action','save','model','started',undefined],
      ['agent_settings_action','save','model',outcome,reason]
    ]);
    assert.doesNotMatch(JSON.stringify(log.events),/private/);
  }
});
