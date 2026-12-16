import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {syncOnly} from '../entry/src/main/ets/model/DesktopCatalog.ts';
import {supportsInputAttachments,detailModelNotice} from '../entry/src/main/ets/model/RemoteContinue.ts';
import {settingsModels,selectableModels,SettingsRejected} from '../entry/src/main/ets/model/AgentSettings.ts';

const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
const methods = source.slice(source.indexOf('  private async loadDetailModels('),source.indexOf('  private sessionDefault('));
const code = stripTypeScriptTypes('(class Detail {\n'+methods+'})');
function fixture() {
  const conn = {};
  const feature = 'input_attachments_v1';
  const page = {conn,requests:[],device:{deviceId:'d',remoteEnabled:true,capabilities:['session.read','session.continue','input_schema_v2',feature]},
    server:{projectionVersions:[6],features:{fileUpload:true},capabilities:[feature]},
    input:{inputSchemaVersions:[2],capabilities:[feature],features:{textInput:true,modelSelection:true,fileUpload:true},
      purposes:{send_message:{supported:true,available:false}},models:[{modelRef:'fallback',version:'1',available:true}]}};
  const Detail = runInNewContext(code,{syncOnly,detailModelNotice,supportsInputAttachments,settingsModels,selectableModels,SettingsRejected,
    AppStorage:{get:()=>page.conn},settingsRequest:()=>async path=>{
      page.requests.push(path);
      if(path.endsWith('/capabilities'))return JSON.stringify(page.server);
      if(path.endsWith('/input-capabilities'))return JSON.stringify(await page.input);
      if(page.error)throw page.error;
      return JSON.stringify({items:[]});
    }});
  const d = Object.assign(new Detail(),{currentId:'s',liveControl:{device:'d',session:'s'},modelRequest:0,pageVisible:true,
    current:()=>page.device,findDesktop:id=>id===page.device.deviceId?page.device:undefined});
  return Object.assign(page,{d,load:()=>d.loadDetailModels(conn,d.liveControl),check:()=>d.checkDetailAttachments()});
}
test('desktop picker needs upload on the server and input and all three attachment capabilities',async()=>{
  for(const key of ['server','input','device','serverFlag','inputFlag','schema','text','purpose','projection']) {
    const f=fixture();
    if(key.endsWith('Flag'))f[key.slice(0,-4)].features.fileUpload=false;
    else if(key==='schema') f.device.capabilities.splice(2,1);
    else if(key==='text') f.input.features.textInput=false;
    else if(key==='purpose') f.input.purposes.send_message.supported=false;
    else if(key==='projection') f.server.projectionVersions=[1];
    else f[key].capabilities.pop();
    await f.load();
    assert.match(f.check(),/当前电脑暂不支持/,key);
    assert.equal(f.check(),'正在读取附件能力，请稍后再试');
    assert.equal(f.requests.filter(path=>path.endsWith('/capabilities')).length,2);
  }
});
test('temporary model list error retains current input catalog and attachment support while send is temporarily unavailable', async()=>{
  const f=fixture();
  f.error=new Error('timeout');
  await f.load();
  assert.equal(f.check(),'');
  assert.equal(f.d.detailModels[0].modelRef,'fallback');
  assert.equal(f.requests.length,3);
  f.device.capabilities=['session.read'];
  assert.match(f.check(),/允许手机连接/);
  assert.equal(f.requests.length,3);
});
test('revoked model access and replaced login cannot reuse a positive attachment check',async()=>{
  const f=fixture();
  await f.load();
  assert.equal(f.check(),'');
  f.conn={};
  assert.notEqual(f.check(),'');
  const denied=fixture();
  denied.error=new SettingsRejected('denied',47002,403);
  await denied.load();
  assert.equal(denied.d.detailSupportsModels,false);
  assert.notEqual(denied.check(),'');
});
test('old input response cannot release the picker in another session',async()=>{
  const f=fixture();
  const original=f.input;
  let resolve;
  f.input=new Promise(r=>{resolve=r});
  const pending=f.load();
  await Promise.resolve();
  assert.match(f.check(),/正在读取/);
  f.d.currentId='other';
  resolve(original);
  await pending;
  assert.notEqual(f.check(),'');
  assert.ok(!f.requests.some(path=>path.endsWith('/models')));
});
test('metadata notice differentiates server, device, input and unavailable purpose',()=>{
  const f=fixture();
  f.server.features.modelSelection=true;
  f.server.capabilities.push('input_schema_v2','model_selection_v1');
  const notice=()=>detailModelNotice(f.server,f.device,f.input);
  assert.match(notice(),/重启桌面客户端/);
  f.device.capabilities.push('model_selection_v1');
  assert.match(notice(),/电脑在线/);
  f.input.purposes.send_message.supported=false;
  assert.match(notice(),/此处选择模型/);
  f.input=undefined;
  assert.match(notice(),/点击重试/);
  f.server.features.modelSelection=false;
  assert.match(notice(),/服务端环境/);
  f.server.projectionVersions=[1];
  assert.match(notice(),/projection 1/);
});
test('metadata retry is single-flight and sync-only refreshes devices without duplicating control notice',async()=>{
  const f=fixture(),d=f.d;
  let refreshes=0;
  Object.assign(d,{remoteIds:new Set(['s']),hideDesktopComposer:()=>false,refreshCatalog:()=>refreshes++,detailControlState:()=>''});
  f.server.projectionVersions=[1];
  await f.load();
  assert.match(d.detailInputNotice(),/projection 1/);
  d.refreshDetailInput();
  d.refreshDetailInput();
  assert.equal(d.detailInputNotice(),'正在同步模型能力…');
  assert.equal(f.requests.length,2);
  f.device.capabilities=['session.read'];
  assert.match(d.detailInputNotice(),/点击刷新/);
  d.refreshDetailInput();
  assert.equal(refreshes,1);
  d.detailControlState=()=>'syncOnly';
  assert.equal(d.detailInputNotice(),'');
});
