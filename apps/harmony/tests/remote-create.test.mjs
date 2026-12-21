import test from 'node:test';
import assert from 'node:assert/strict';
import {canCreate,parseSend,prepareText} from '../entry/src/main/ets/model/RemoteContinue.ts';

const agentCaps=['session_agent_v1','agent_catalog_v1','agent_selection_v1'];
const device={deviceId:'d',protocolVersion:1,connectionStatus:'online',remoteEnabled:true,capabilities:['session.create','input_schema_v2',...agentCaps],
  grant:{status:'active',permissions:['sessions:read','sessions:control']}};
const server={enabled:true,protocolVersions:[1],projectionVersions:[4],capabilities:['reply_content_v1',...agentCaps],
  features:{sessionControl:true,textInput:true},limits:{maxTextBytes:100},serverTime:'2026-12-09T09:00:00Z'};
const agent={agentId:'writer',version:'a2',enabled:true,workspaceAvailable:true,defaultWorkspaceId:'w',defaultInput:{modelRef:'m',modelVersion:'v'}};
const selection={selected:'writer',catalog:{defaultAgentId:'main',syncStatus:'ready',items:[agent]}};
const model={modelRef:'m',version:'v',available:true,thinking:{options:['high']}};
async function create({home=selection,desktop=device,service=server,models=[model],beforePreparation=()=>{},isCurrent=()=>true}={}) {
  const calls=[];let seq=0;
  const pending=await prepareText(async(path,body)=>{
    calls.push([path,body]);
    if(path.endsWith('/input-capabilities'))return JSON.stringify({inputSchemaVersions:[2],features:{textInput:true,modelSelection:true},
      purposes:{create_session:{supported:true,available:true}},limits:{maxTextBytes:64}});
    if(path.endsWith('/capabilities'))return JSON.stringify(service);
    if(path.endsWith('/models'))return JSON.stringify({items:models});
    const prep=JSON.parse(body);beforePreparation();
    return JSON.stringify({preparationId:prep.preparationId,status:'ready',inputDigest:'hash'});
  },{session:'',device:'d',run:'',status:''},desktop,' 首条消息 ',()=>String(++seq),isCurrent,()=>0,async()=>{},home);
  return {command:JSON.parse(pending.body),prep:calls.find(([p])=>p.endsWith('/input-preparations'))?.[1],pending};
}
test('only explicit creation overrides use the negotiated permission field',async()=>{
  const cap='session.create_permission_preset';
  const desktop={...device,capabilities:[...device.capabilities,cap]};
  const service={...server,capabilities:[...server.capabilities,cap]};
  const home={...selection,initialPermissionPreset:'read-only'};
  assert.equal('initialPermissionPreset' in (await create()).command,false);
  await assert.rejects(create({desktop,home}));
  await assert.rejects(create({service,home}));
  const result=await create({desktop,service,home});
  assert.equal(result.command.initialPermissionPreset,'read-only');
  assert.equal(JSON.parse(result.pending.body).initialPermissionPreset,'read-only');
});
test('create with inherited Agent model uses the create purpose, selected Agent version and no session revisions',async()=>{
  const {command,prep,pending}=await create();
  assert.equal(command.type,'create_session');
  for(const field of ['sessionId','expectedInputVersion','expectedControlVersion']) {
    assert.ok(!(field in command));assert.ok(!(field in JSON.parse(prep)));
  }
  assert.equal(JSON.parse(prep).purpose,'create_session');
  assert.deepEqual(JSON.parse(prep).input.agent,{agentId:'writer',expectedVersion:'a2'});
  assert.deepEqual(JSON.parse(prep).input.model,{mode:'inherit_agent'});
  assert.deepEqual(command.payload,{inputPreparationId:'1',inputDigest:'hash'});
  assert.equal(pending.draft,' 首条消息 '); assert.equal(pending.agentId,'writer');
});
test('model override is bound to its current version and allowed thinking options',async()=>{
  const home={...selection,model:{ref:'override',version:'v2',thinking:'high'}};
  const models=[{...model,modelRef:'override',version:'v2'}];
  const {prep}=await create({home,models});
  assert.deepEqual(JSON.parse(prep).input.model,{mode:'selected',modelRef:'override',expectedVersion:'v2'});
  assert.deepEqual(JSON.parse(prep).input.options,{thinkingLevel:'high'});
  await assert.rejects(create({home,models:[model]}),/模型不可用/);
  await assert.rejects(create({home:{...home,model:{...home.model,thinking:'invalid'}},models}),/思考等级/);
});
test('invalid agent, model, access and a device change all prevent creation',async()=>{
  assert.equal(canCreate({...device,grant:{status:'active',permissions:['sessions:read']}}),false);
  await assert.rejects(create({home:{...selection,selected:'gone'}}),/电脑尚未同步所选 Agent/);
  await assert.rejects(create({models:[]}),/默认模型/);
  let current=true;await assert.rejects(create({beforePreparation:()=>{current=false},isCurrent:()=>current}),/切换/);
});
test('legacy create can select an Agent or defer to the main Agent without advertising v2',async()=>{
  const desktop={...device,capabilities:['session.create',...agentCaps]};
  const {command}=await create({desktop});
  assert.equal(command.inputSchemaVersion,undefined);assert.deepEqual(command.payload,{text:'首条消息',agentId:'writer',expectedAgentVersion:'a2'});
  const basic=await create({desktop:{...desktop,capabilities:['session.create']},home:{selected:''}});
  assert.deepEqual(basic.command.payload,{text:'首条消息'});
});
test('create accepts the assigned session only on a matching command and device',async()=>{
  const {pending}=await create();
  const receipt={commandId:pending.id,deviceId:'d',sessionId:'assigned',status:'accepted',statusVersion:'1'};
  assert.equal(parseSend(JSON.stringify(receipt),pending).sessionId,'assigned');
  assert.throws(()=>parseSend(JSON.stringify({...receipt,deviceId:'other'}),pending),/不匹配/);
});

test('missing selection support, an unfinished directory and a disabled agent have distinct recovery prompts',async()=>{
  const desktop={...device,capabilities:['session.create']};
  await assert.rejects(create({desktop}),/Agent 选择能力暂不可用/);
  await assert.rejects(create({home:{selected:'writer'}}),/目录尚未同步完成/);
  await assert.rejects(create({home:{...selection,catalog:{...selection.catalog,syncStatus:'pending'}}}),/目录尚未同步完成/);
  await assert.rejects(create({home:{...selection,catalog:{...selection.catalog,items:[{...agent,enabled:false}]}}}),/不可用于新任务/);
});
