import test from 'node:test';
import assert from 'node:assert/strict';
import {inputAdvanced,inputRetryDelays,submittedInput,InputVersionConflict,commandErrorMessage,restoreHomeModel,canContinue,parseSend,prepareText} from '../entry/src/main/ets/model/RemoteContinue.ts';

const target={session:'task',device:'d/a',run:'r',status:'succeeded',version:'11',inputVersion:'7'};
const device={deviceId:'d/a',protocolVersion:1,connectionStatus:'online',remoteEnabled:true,
  grant:{status:'active',permissions:['sessions:control']},capabilities:['session.continue','input_schema_v2']};
const server={enabled:true,protocolVersions:[1],projectionVersions:[4],capabilities:['reply_content_v1'],
  features:{sessionControl:true,textInput:true},limits:{maxTextBytes:5},serverTime:'2026-12-09T00:00:00Z'};
const input={inputSchemaVersions:[2],features:{modelSelection:true,textInput:true},purposes:{send_message:{available:true,supported:true}},limits:{maxTextBytes:50}};
function prepare(request,dev=device,draft=' 你好 ',current=()=>true) {
  let counter=0,clock=0;
  return prepareText(request,target,dev,draft,()=>String(++counter),current,()=>clock,async ms=>{clock+=ms});
}
test('resend requires an advance of the original input or control on the same device and session',()=>{
  const base=submittedInput({session:target.session,device:target.device,body:JSON.stringify({expectedControlVersion:'11',expectedInputVersion:'7'})});
  for(const stale of [{},{inputVersion:'007'},{version:'10',inputVersion:'8'},{version:'12',inputVersion:'6'},
    {version:'12',device:'other'},{version:'12',session:'other'},{inputVersion:'invalid'}]){
    assert.equal(inputAdvanced(base,{...target,...stale}),false);
  }
  assert.ok(inputAdvanced(base,{...target,version:'12'}));
  assert.ok(inputAdvanced(base,{...target,inputVersion:'1000000000000000000000'}));
  assert.deepEqual(inputRetryDelays,[1000,3000,6000,10000]);
});

test('only a fresh controllable idle or terminal run permits a continuation',()=>{
  assert.ok(canContinue(target,device));
  for(const state of [{version:'-1'},{status:'running'},{status:'waiting_user'},{status:'',run:'r'}])
    assert.equal(canContinue({...target,...state},device),false);
  assert.equal(canContinue(target,{...device,grant:{status:'active',permissions:['sessions:read']}}),false);
});
test('v2 keeps the session model and binds exactly the prepared input and control revisions',async()=>{
  const paths=[];
  const pending=await prepare(async(path,raw)=>{
    paths.push(path);
    if(path.endsWith('/capabilities'))return JSON.stringify(server);
    if(path.endsWith('/input-capabilities'))return JSON.stringify(input);
    if(raw){
      const prep=JSON.parse(raw);
      assert.equal(prep.expectedInputVersion,'7');assert.equal(prep.expectedControlVersion,'11');
      assert.deepEqual(prep.input,{text:'你好',model:{mode:'keep_session'},options:{},attachments:[]});
      return JSON.stringify({preparationId:prep.preparationId,status:'preparing'});
    }
    assert.equal(path,'/api/remote/v1/input-preparations/1');
    return JSON.stringify({preparationId:'1',status:'ready',inputDigest:'digest'});
  });
  assert.ok(paths.includes('/api/remote/v1/devices/d%2Fa/input-preparations'));
  assert.deepEqual(JSON.parse(pending.body).payload,{inputPreparationId:'1',inputDigest:'digest'});
  assert.equal(JSON.parse(pending.body).expiresAt,'2026-12-09T00:00:56.000Z');assert.equal(pending.draft,' 你好 ');
});
test('legacy text enforces byte limit and sends only the text payload',async()=>{
  const legacy={...device,capabilities:['session.continue']};
  await assert.rejects(prepare(async()=>JSON.stringify(server),legacy),/过长/);
  const p=await prepare(async()=>JSON.stringify(server),legacy,' 好 ');
  assert.deepEqual(JSON.parse(p.body).payload,{text:'好'});
  assert.equal(JSON.parse(p.body).inputSchemaVersion,undefined);
});
test('changing session during preparation prevents submission',async()=>{
  let current=true;
  await assert.rejects(prepare(async path=>{
    if(path.endsWith('/capabilities'))return JSON.stringify(server);
    if(path.endsWith('/input-capabilities'))return JSON.stringify(input);
    current=false;return JSON.stringify({preparationId:'1',status:'ready',inputDigest:'digest'});
  },device,'你好',()=>current),/切换/);
});
test('receipts require the original command and session; desktop received is a valid state',()=>{
  const pending={id:'c',session:'s',device:'d'};
  const receipt={commandId:'c',sessionId:'s',status:'received',statusVersion:'2'};
  assert.equal(parseSend(JSON.stringify(receipt),pending).status,'received');
  for(const changed of [{sessionId:null},{sessionId:'other'},{deviceId:'other'},{commandId:'other'}])
    assert.throws(()=>parseSend(JSON.stringify({...receipt,...changed}),pending),/不匹配/);
});

test('restore only a currently available model version and supported thinking level',()=>{
  const choice={ref:'local',version:'2',thinking:'deep'};
  const inherited={ref:'',version:'',thinking:''};
  const row={modelRef:'local',version:'2',available:true,thinking:{options:['deep']}};
  const saved=JSON.stringify(choice);
  assert.deepEqual(restoreHomeModel(saved,[row]),choice);
  for(const invalid of [{version:'1'},{available:false}]) {
    assert.deepEqual(restoreHomeModel(saved,[{...row,...invalid}]),inherited);
  }
  assert.deepEqual(restoreHomeModel(saved,[{...row,thinking:{options:[]}}]),{...choice,thinking:''});
  assert.deepEqual(restoreHomeModel('{',[row]),inherited);
  assert.deepEqual(restoreHomeModel(JSON.stringify({...inherited,thinking:'deep'}),[row],
    {defaultInput:{modelRef:'local',modelVersion:'2'}}),{...inherited,thinking:'deep'});
});

test('续聊用当前可选的模型和思考档位准备输入，目录撤回后保留草稿',async()=>{
  let prepared;
  const model={modelRef:'new',version:'2',available:true,thinking:{options:['high']},inputCapabilities:{image:true}};
  const choose={ref:'new',version:'2',thinking:'high'};
  const request=async(path,body)=>{
    if(path.endsWith('/input-capabilities'))return JSON.stringify(input);
    if(path.endsWith('/capabilities'))return JSON.stringify(server);
    if(path.endsWith('/models'))return JSON.stringify({items:[model]});
    prepared=JSON.parse(body);
    return JSON.stringify({preparationId:prepared.preparationId,status:'ready',inputDigest:'bound'});
  };
  const send=choice=>prepareText(request,target,device,'测试',()=> 'id',()=>true,()=>0,async()=>{},undefined,undefined,choice);
  await send(choose);
  assert.deepEqual(prepared.input.model,{mode:'selected',modelRef:'new',expectedVersion:'2'});
  assert.deepEqual(prepared.input.options,{thinkingLevel:'high'});
  prepared=undefined;
  await assert.rejects(send({...choose,thinking:'low'}),/思考档位/);
  await assert.rejects(send({...choose,version:'1'}),/模型列表/);
  model.available=false;
  await assert.rejects(send(choose),/模型列表/);
  assert.equal(prepared,undefined);
});

test('续聊图片按所选模型校验，跟随会话时识别同源的新版本',async()=>{
  const caps=['input_attachments_v1'];
  const desktop={...device,capabilities:[...device.capabilities,...caps]};
  const models=[
    {modelRef:'a',version:'2',source:'custom',available:true,inputCapabilities:{image:true}},
    {modelRef:'a',version:'2',source:'subscription',available:true,inputCapabilities:{image:false}},
    {modelRef:'b',version:'1',source:'subscription',available:true,inputCapabilities:{image:true}}
  ];
  let uploads=0;
  const files={draftId:'d',ids:['file'],labels:['photo.jpg'],images:true,upload:async()=>{uploads++;return []}};
  const request=async(path,body)=>{
    if(path.endsWith('/input-capabilities'))return JSON.stringify({...input,capabilities:caps,features:{...input.features,fileUpload:true},limits:{maxTextBytes:100,maxAttachments:1}});
    if(path.endsWith('/capabilities'))return JSON.stringify({...server,capabilities:[...server.capabilities,...caps],features:{...server.features,fileUpload:true}});
    if(path.endsWith('/models'))return JSON.stringify({items:models});
    return JSON.stringify({preparationId:JSON.parse(body).preparationId,status:'ready',inputDigest:'digest'});
  };
  const send=choice=>prepareText(request,{...target,modelRef:'a',modelVersion:'1',modelSource:'subscription'},desktop,'',()=> 'id',
    ()=>true,()=>0,async()=>{},undefined,files,choice);
  await assert.rejects(send(undefined),/图片输入/);
  assert.equal(uploads,0);
  await send({ref:'b',version:'1',thinking:''});
  assert.equal(uploads,1);
});

test('desktop command rejections use Android and iOS copy and preserve other business details', () => {
  const expected=['电脑当前离线，请上线后重试。','远程控制授权已失效。','电脑当前尚未准备好。','任务仍在运行，请稍后再试。',
    '会话状态已变化，请确认最新内容后再次提交。','命令一致性校验失败，请重新发起操作。','该审批已处理或内容已变化。'];
  expected.forEach((text,i)=>assert.equal(commandErrorMessage(47001+i,'服务端原文'),text));
  assert.equal(commandErrorMessage(47002,'ACCESS_DENIED'),expected[1]);
  assert.equal(commandErrorMessage(undefined,'会话有尚未核对的启动命令'),expected[3]);
  assert.equal(commandErrorMessage(47019,'更多上下文'),'更多上下文');
  assert.equal(commandErrorMessage(47019,'请重新选择 report.pdf'),'请重新选择 report.pdf');
  assert.equal(commandErrorMessage(undefined,'输入准备失败，草稿已保留'),'输入准备失败，草稿已保留');
  for(const text of ['','  ','UNKNOWN','CONNECTION_NOT_READY'])
    assert.equal(commandErrorMessage(undefined,text),'远程操作失败，请稍后重试。');
});

test('NetworkKit DNS, timeouts and wrapped I/O failures hide endpoints and credentials', () => {
  const offline='网络不可用，请检查网络连接。', timeout='请求超时，请稍后重试。', network='网络请求失败，请稍后重试。';
  for(const [code,expected] of [[2300005,offline],[2300006,offline],[2300028,timeout],[2300007,network],[2300056,network]]){
    const cause=Object.assign(new Error('private'),{code});
    assert.equal(commandErrorMessage(code,cause.message),expected);
    assert.equal(commandErrorMessage(undefined,'上传失败',new Error('上传失败',{cause})),expected);
  }
  for(const text of ['TIMEOUT','Timed out','ETIMEDOUT','SocketTimeoutException: private.example'])
    assert.equal(commandErrorMessage(undefined,text),timeout);
  for(const text of ['Could not resolve host: private.example','No route to host','getaddrinfo ENOTFOUND private.example'])
    assert.equal(commandErrorMessage(undefined,text),offline);
  for(const text of ['IOException: private','ECONNRESET private','https://private.example/path?ticket=abc','10.2.3.4:443'])
    assert.equal(commandErrorMessage(undefined,text),network);
  const dns=Object.assign(new Error('private.example'),{name:'UnknownHostException'});
  const wrapped=new Error('IOException',{cause:new Error('timeout',{cause:dns})});
  assert.equal(commandErrorMessage(undefined,wrapped.message,wrapped),offline);
  const circular=new Error('IOException');
  circular.cause=new Error('retry',{cause:circular});
  assert.equal(commandErrorMessage(undefined,circular.message,circular),network);
});

function preparationServer(respond) {
  let elapsed=0,reads=0;
  const paths=[],progress=[];
  const request=async(path,body)=>{
    if(path.endsWith('/capabilities'))return JSON.stringify(server);
    if(path.endsWith('/input-capabilities'))return JSON.stringify(input);
    paths.push([path,!!body]);
    const reply=await respond({elapsed,reads:reads++,advance:ms=>{elapsed+=ms;}});
    return JSON.stringify({preparationId:'input-id',status:'preparing',...reply});
  };
  return {paths,progress,elapsed:()=>elapsed,send:()=>prepareText(request,target,device,'draft',()=> 'input-id',
    ()=>true,()=>elapsed,async ms=>{elapsed+=ms;},undefined,undefined,undefined,status=>progress.push(status))};
}

test('preparation starts the 30s budget before POST, polling a late ready receipt never creates a command',async()=>{
  for(const receipt of [{},{serverTime:'invalid',expiresAt:'2030-01-01T00:00:00Z'},
    {serverTime:'2026-01-01T00:00:00Z',expiresAt:'2025-01-01T00:00:00Z'}]){
    const s=preparationServer(({advance,reads})=>{
      if(!reads) advance(27500);
      return receipt;
    });
    await assert.rejects(s.send,/电脑准备输入超时，草稿已保留/);
    assert.equal(s.elapsed(),30000);
    assert.equal(s.paths.length,3);
    assert.deepEqual(s.progress,['正在准备输入']);
  }
  const late=preparationServer(({advance})=>{advance(30001);return {status:'ready',inputDigest:'digest'};});
  await assert.rejects(late.send,/电脑准备输入超时/);
  assert.equal(late.paths.length,1);
});

test('a matching server TTL can extend the wait, never past two minutes, without retrying POST',async()=>{
  const stamp={serverTime:'2026-01-01T00:00:00Z',expiresAt:'2026-01-01T00:01:15Z'};
  const s=preparationServer(({elapsed})=>elapsed===0 ? {...stamp,status:'queued'} :
    elapsed===70000 ? {status:'ready',inputDigest:'digest'} : {status:'preparing'});
  const ready=await s.send();
  assert.equal(JSON.parse(ready.body).payload.inputDigest,'digest');
  assert.equal(s.paths.filter(p=>p[1]).length,1);
  const cap=preparationServer(()=>({...stamp,expiresAt:'2099-01-01T00:00:00Z'}));
  await assert.rejects(cap.send,/电脑准备输入超时/);
  assert.equal(cap.elapsed(),120000);
  assert.equal(cap.paths.length,120);
  const wrong=preparationServer(()=>({...stamp,preparationId:'wrong'}));
  await assert.rejects(wrong.send,/输入准备未完成/);
  assert.equal(wrong.paths.length,1);
});

test('terminal preparation receipts give actionable messages without echoing unknown reasons',async()=>{
  for(const [reason,expected] of [['AGENT_UNAVAILABLE',/Agent 不可用/],['MODEL_VERSION_CONFLICT',/重新选择模型/],
    ['MODEL_UNAVAILABLE',/所选模型当前不可用/],['INPUT_UNSUPPORTED',/更换模型或移除附件/],['ASSET_NOT_READY',/附件尚未准备完成/],
    ['ASSET_UNAVAILABLE',/读取或验证附件/],['ATTACHMENT_INVALID',/更换附件/],['WORKSPACE_UNAVAILABLE',/工作区/],
    ['INPUT_VERSION_CONFLICT',error=>error instanceof InputVersionConflict && error.message==='会话内容已更新，请刷新后重新发送。'],
    ['PREPARATION_FAILED',/检查电脑状态/],['UNKNOWN',/输入准备失败，请重试/]]){
    const s=preparationServer(()=>({status:'failed',reason}));
    await assert.rejects(s.send,expected);
    assert.equal(s.paths.length,1);
  }
  for(const status of ['cancelled','bound','invalidated','expired','ready']){
    const s=preparationServer(()=>({status,inputDigest:'  '}));
    await assert.rejects(s.send,/输入准备失败/);
    assert.equal(s.paths.length,1);
  }
});

test('a stalled preparation request releases locally and a late success does not post again',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let resolve,start;
  const began=new Promise(r=>{start=r;});
  const s=preparationServer(()=>{start();return new Promise(r=>{resolve=r;});});
  const pending=assert.rejects(s.send(),/电脑准备输入超时/);
  await began;
  t.mock.timers.tick(30000);
  await pending;
  resolve({status:'ready',inputDigest:'late'});
  await Promise.resolve();
  assert.equal(s.paths.length,1);
});
