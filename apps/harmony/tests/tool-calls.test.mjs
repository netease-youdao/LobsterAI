import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineParts, callTitle, callDetail, callStatus } from '../entry/src/main/ets/model/ToolCalls.ts';
import { ReplyStream } from '../entry/src/main/ets/model/ReplyStream.ts';

const message = (id, blocks, status = 'complete') => ({ messageId: id, role: 'tool', blocks, status });
const block = (type, toolCallId, text) => ({ type, toolCallId, text });
const input = block('tool_input','one','{"command":"pwd"}');
const output = block('tool_output','one','{"output":"workspace"}');

test('interleaved calls retain independent identity and pair across messages', () => {
  const states = [{ toolCallId:'one', name:'bash', status:'succeeded' }];
  const source = [message('1',[input]),message('2',[block('tool_input','two','x')]),message('3',[output])];
  const rows = timelineParts(source,states);
  assert.equal(rows.length,2);
  assert.equal(rows[0].key,timelineParts(source.slice(0,1),states)[0].key);
  assert.equal(callTitle(rows[0].call),'运行了命令');
  assert.equal(callDetail(rows[0].call,false),'pwd');
  assert.equal(callDetail(rows[0].call,true),'workspace');
  assert.equal(callStatus(rows[1].call),'暂无执行结果');
});
test('output first and missing identifiers never merge unrelated calls', () => {
  const rows=timelineParts([message('m',[output,input,block('tool_input',undefined,'p'),block('tool_output',undefined,'r')])],[]);
  assert.equal(rows.length,3);
  assert.equal(rows[0].call.input,input);
  assert.equal(rows[1].call.output,undefined);
  assert.equal(rows[2].call.input,undefined);
});
test('Markdown before and after a tool keeps its order; streaming delta retains tool identity', () => {
  const rows=timelineParts([message('m',[{type:'markdown',text:'before'},input,output,{type:'markdown',text:'after'}])],[]);
  assert.deepEqual(rows.map(r=>r.text ?? r.call.input.toolCallId),['before','one','after']);
  const stream=new ReplyStream('task');
  const payload={role:'tool',messageId:'m',revision:'1',blocks:[{...output,blockId:'result',toolName:'bash'}]};
  assert.ok(stream.apply({taskId:'task',seq:'1',eventType:'message.upsert',payload}));
  assert.ok(stream.apply({taskId:'task',seq:'2',eventType:'message.delta',payload:{messageId:'m',revision:'2',baseRevision:'1',blockId:'result',text:'!'}}));
  assert.equal(stream.message.blocks[0].toolCallId,'one');
  assert.equal(stream.message.blocks[0].toolName,'bash');
});

test('copy footer follows final visible reply after tools and artifacts; excludes live and thinking-only turns',async()=>{
  const {replyCopyText}=await import('../entry/src/main/ets/model/ToolCalls.ts');
  const m=blocks=>({role:'assistant',messageId:'answer',blocks});
  const answer=m([{type:'thinking',text:'private'},input,{type:'text',text:'one'},{type:'markdown',text:'**two**'},{type:'artifact',artifactId:'file'}]);
  assert.equal(replyCopyText(answer),'one\n\n**two**');
  const rows=timelineParts([answer],[]);
  assert.equal(rows.at(-1).footerSource,0);
  assert.ok(rows.at(-1).artifacts);
  for(const value of [{...answer,status:'streaming'},m([{type:'text',text:'working'},input]),m([{type:'thinking',text:'private'}])]){
    assert.ok(timelineParts([value],[]).every(r=>r.footerSource===undefined));
  }
});

test('response groups each copy the last answer owner and ignore paired tool output after an answer',()=>{
  const messages = [
    {role:'assistant',messageId:'a',runId:'one',blocks:[input,{type:'text',text:'answer'}]},
    {role:'tool',messageId:'t',runId:'one',blocks:[output]},
    {role:'user',messageId:'u',text:'next'},
    {role:'assistant',messageId:'b',runId:'two',text:'first'},
    {role:'assistant',messageId:'c',runId:'two',text:'last'}
  ];
  assert.deepEqual(timelineParts(messages,[]).filter(r=>r.footerSource!==undefined).map(r=>r.footerSource),[0,4]);
});

test('input attachments remain in transcript order and outside the generated file list', () => {
  const file = { type:'attachment', name:'附件.pdf', availability:'desktop_only' };
  const rows = timelineParts([
    {messageId:'user',role:'user',blocks:[file]},
    {messageId:'answer',role:'assistant',status:'streaming',blocks:[{type:'text',text:'见附件'},file]}
  ],[]);
  assert.deepEqual(rows.map(row => row.key),['message:user','message:answer:text:0','message:answer:attachment:1','message:answer:activity']);
  assert.equal(rows[2].attachment,file);
  assert.ok(rows.every(row => !row.artifacts));
});

test('desktop-only replies, incomplete projections and streaming placeholders follow Android display precedence', () => {
  const row = extra => timelineParts([{messageId:'a',role:'assistant',...extra}],[])[0];
  assert.equal(row({contentState:'desktop_only',blocks:[input],text:'摘要'}).plainText,'摘要');
  assert.equal(row({contentState:'desktop_only',preview:'预览',text:'正文'}).plainText,'预览');
  assert.equal(row({contentUnavailableReason:'CONTENT_LIMIT_EXCEEDED'}).desktopHint,'回复内容超过同步限制，请在电脑查看');
  assert.equal(row({preview:'   '}).plainText,'暂无可显示内容');
  assert.equal(row({contentUnavailableReason:'OFFLINE'}).desktopHint,'完整回复暂不可用，请在电脑查看');
  const pending = row({status:'streaming',contentUnavailableReason:'OFFLINE'});
  assert.ok(pending.showActivity);
  assert.equal(pending.plainText,'');
  assert.equal(pending.desktopHint,undefined);
  assert.equal(row({text:'正常回复'}).plainText,undefined);
});

test('notice rows preserve order, manual wording and compaction states across wire formats', () => {
  const text = {type:'text',text:'回复'};
  const make = blocks => timelineParts([{messageId:'m',role:'assistant',blocks}],[]);
  const notices = ['running','retrying','failed','completed','pending'].map(status =>
    ({type:'notice',display:{kind:'context_compaction',status}}));
  const rows = make([text,...notices,{type:'notice',text:'等待模型重连',display:{kind:'model_reconnect'}}]);
  assert.deepEqual(rows.slice(1).map(row => row.notice),
    ['正在整理上下文','正在重试整理上下文','上下文整理失败','上下文已整理','上下文整理','等待模型重连']);
  assert.ok(rows.every(row => row.footerSource === undefined));
  const manual = {type:'notice',displayKind:'context_compaction',displayStatus:'running',displayMode:'manual',text:'手动整理'};
  assert.equal(make([manual,text])[0].notice,'手动整理');
  assert.equal(make([manual,text])[1].footerSource,0);
  assert.equal(make([{type:'notice',text:'  '}]).length,0);
});

test('literal and markdown blocks keep their own renderer and identity through streaming updates', () => {
  const blocks = [
    {type:'text',blockId:'a',text:'**literal**'},
    {type:'tool',text:'internal'},
    {type:'markdown',blockId:'b',text:'**bold**'},
    {type:'markdown',text:'请升级 App 查看完整内容'},
    {type:'future-type',text:'hidden'},
  ];
  const project = () => timelineParts([{messageId:'m',role:'assistant',blocks}],[]);
  const rows = project();
  assert.deepEqual(rows.map(r=>[r.text,r.literalBody,r.unsupported]),[
    ['**literal**',true,undefined],['**bold**',false,undefined],[undefined,undefined,true]]);
  blocks[0].text += '!';
  assert.equal(project()[0].key,rows[0].key);
  assert.equal(project()[0].text,'**literal**!');
});

test('completed process folds ordinary work, keeps pending actions and the final answer visible',() => {
  const user={messageId:'u',role:'user',createdAt:'2020-01-01T00:00:00Z'};
  const answer={messageId:'a',role:'assistant',createdAt:'2020-01-01T00:01:05Z',blocks:[
    {type:'thinking',text:'plan'},{type:'tool_input',toolCallId:'p'},{type:'markdown',text:'done'}]};
  const tools=[{toolCallId:'p',status:'waiting_approval'}];
  const closed=timelineParts([user,answer],tools,[]);
  assert.equal(closed[1].processTitle,'耗时 1分钟 5秒');
  assert.equal(closed[2].call.state.status,'waiting_approval');
  assert.equal(closed[3].text,'done');
  assert.equal(closed[3].footerSource,1);
  assert.equal(timelineParts([user,answer],tools,[closed[1].key])[2].thought,'plan');
  assert.ok(!timelineParts([user,{...answer,status:'streaming'}],tools,[]).some(r=>r.processTitle));
  assert.ok(!timelineParts([user,{...answer,blocks:answer.blocks.slice(0,2)}],tools,[]).some(r=>r.processTitle));
});

test('tool labels match host, media generation and search details',()=>{
  const label=(name,args)=>callTitle({input:{toolName:name,text:JSON.stringify(args)},active:true});
  assert.equal(label('WebFetch',{url:'https://user:password@Example.org:443/abc?q=hello'}),'正在读取网页 example.org');
  assert.equal(label('fetch',{url:'http://Example.org:8080/abc'}),'正在读取网页 example.org:8080');
  assert.equal(label('mcp__Web_Search',{q:'  开发   文档  '}),'正在搜索「开发 文档」');
  assert.equal(label('read',{content:'/project/a.ts\ntext'}),'正在读取 a.ts');
  assert.equal(label('lobsterai_video_generate',{action:'status',taskId:'1'}),'视频生成中...');
  assert.equal(label('CRON',{}),'正在使用 Cron');
});

test('English activity titles translate the action and preserve user-provided content', () => {
  const title = (toolName, args, active = false) => callTitle({active,input:{type:'tool_input', toolName, text:JSON.stringify(args)}},'en');
  assert.equal(title('read', {path:'/tmp/报告.md'}, true), 'Reading 报告.md');
  assert.equal(title('edit', {}), 'Edited a file');
  assert.equal(title('bash', {description:'正在读取文件'}), '正在读取文件');
  assert.equal(title('websearch', {query:'重试 response'}), 'Searched "重试 response"');
  assert.equal(title('webfetch', {url:'https://Example.org/report'}), 'Read example.org');
  assert.equal(title('viewImage', {paths:['a.jpg','b.jpg']}, true), 'Viewing 2 images');
  assert.equal(title('process', {action:'poll'}), 'Checked command output');
  assert.equal(title('mcp__local__自定义_Tool', {}), 'Used 自定义 Tool');
  assert.equal(callStatus({active:false,state:{status:'cancelled'}},'en'), 'Cancelled');
});

test('timeline localizes generated labels while preserving a preview and operator-supplied notices verbatim', () => {
  const tr = text => '[' + text + ']';
  const messages = [{messageId:'user',role:'user',text:'Check notes'},
    {messageId:'reply',role:'assistant',blocks:[{type:'thinking',text:'Plan'},{type:'tool_input',toolCallId:'t'},
      {type:'text',text:'Done'}]}];
  assert.equal(timelineParts(messages,[],[],tr).find(row=>row.processTitle)?.processTitle,'[执行过程]');
  const rows = timelineParts([
    {messageId:'empty',role:'assistant',contentUnavailableReason:'CONTENT_LIMIT_EXCEEDED'},
    {messageId:'server',role:'assistant',contentState:'desktop_only',preview:'暂无可显示的内容'},
    {messageId:'notice',role:'assistant',blocks:[
      {type:'notice',displayKind:'context_compaction',displayStatus:'completed'},
      {type:'notice',displayKind:'context_compaction',displayMode:'manual',text:'上下文已整理'}]}
  ],[],undefined,tr);
  assert.equal(rows[0].plainText,'[暂无可显示内容]');
  assert.equal(rows[0].desktopHint,'[回复内容超过同步限制，请在电脑查看]');
  assert.equal(rows[1].plainText,'暂无可显示的内容');
  assert.equal(rows[1].desktopHint,'[完整内容请在电脑查看]');
  assert.deepEqual(rows.slice(2).map(row=>row.notice),['[上下文已整理]','上下文已整理']);
});
