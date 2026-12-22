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

test('tool previews stay out of the reply when structured output is missing', () => {
  const tool = { ...message('output', []), contentState:'desktop_only', preview:'<path>filler.txt</path>' };
  const rows = timelineParts([
    message('read', [input]), tool, { ...tool, messageId:'empty', contentState:'complete' },
    { messageId:'answer', role:'assistant', contentState:'desktop_only', preview:'Final answer' }
  ], []);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].call.input, input);
  assert.equal(rows[1].plainText, 'Final answer');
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

const thought = text => ({type:'thinking',text});
const invoke = (toolCallId,toolName,text='') => ({type:'tool_input',toolCallId,toolName,text});
const finalAnswer = {role:'assistant',messageId:'final',runId:'r',blocks:[{type:'text',text:'done'}]};

test('completed steps pair across pages and keep both disclosures open when earlier activity arrives',()=>{
  const current = [
    message('a',[thought('plan'),invoke('one','bash'),thought('check')]),
    {...message('b',[output]),text:output.text},
    message('c',[invoke('read','read_file'),invoke('wait','process','{"action":"poll"}')]),
    finalAnswer
  ];
  const closed = timelineParts(current,[],[]);
  assert.equal(closed.length,2);
  assert.equal(closed[1].footerSource,3);
  const process = closed[0].key;
  const summary = timelineParts(current,[],[process]);
  assert.equal(summary[1].activityTitle,'运行了 1 个命令、读取了 1 个文件');
  const group = summary[1].key;
  const previous = message('previous',[invoke('search','web_search')]);
  const open = timelineParts([previous,...current],[],[process,group]);
  assert.equal(open[1].activityTitle,'运行了 1 个命令、读取了 1 个文件、调用了 1 次工具');
  assert.deepEqual(open.slice(2,-1).map(row=>row.thought ?? row.call.input.toolCallId),
    ['search','plan','one','check','read','wait']);
  assert.equal(open[4].call.output,output);
  assert.equal(open.at(-1).footerSource,4);
  assert.deepEqual(timelineParts(current,[],[group]),closed);
});

test('thoughts, a single tool and separate sections do not get a second disclosure',()=>{
  for (const blocks of [[thought('a'),thought('b')],[thought('a'),input,output],
    [input,{type:'text',text:'progress'},invoke('two','read')]]) {
    const source=[message('t',blocks),finalAnswer];
    const [process]=timelineParts(source,[],[]);
    const open=timelineParts(source,[],[process.key]);
    assert.ok(open.every(row=>!row.activityTitle));
    assert.equal(open.length,blocks.filter(b=>b!==output).length+2);
  }
});

test('failed edits are marked and successful edits to a single file count once',()=>{
  const calls=['a','b','c','d'].map(id=>invoke(id,'Edit','{"path":"src/app.ts"}'));
  const rows=timelineParts([message('m',calls)],[
    {toolCallId:'c',status:'failed'},{toolCallId:'d',status:'running'}
  ],[]);
  assert.equal(rows[0].activityError,true);
  assert.equal(rows[0].activityTitle,'已修改 1 个文件、有 1 次修改失败、有文件修改未完成');
});

test('live activity keeps approvals and five recent calls with their preceding thoughts',()=>{
  const blocks=[invoke('approval','bash'),invoke('early','read'),thought('first'),thought('second'),
    ...Array.from({length:5},(_,i)=>invoke(String(i),'exec')),invoke('plan','update_plan'),thought('next')];
  const source=[{...message('m',blocks,'streaming'),role:'assistant',runId:'r'}];
  const project=expanded=>timelineParts(source,[{toolCallId:'approval',status:'waiting_user'}],
    expanded,undefined,{id:'r',status:'running'});
  const recent=project([]);
  assert.equal(recent[0].activityTitle,'显示更早的 1 步');
  assert.deepEqual(recent.slice(1).map(row=>row.thought ?? row.call.input.toolCallId),
    ['approval','first','second','0','1','2','3','4','next']);
  assert.deepEqual(recent.filter(r=>r.thinkingLive).map(r=>r.thought),['next']);
  const open=project([recent[0].key]);
  assert.equal(open[0].activityTitle,'收起更早的 1 步');
  assert.equal(open[2].call.input.toolCallId,'early');
});

test('terminal run overrides stale streaming, keeps answer footer and folds steps before failure notice',()=>{
  const source=[{...message('a',[thought('plan'),input],'streaming'),role:'assistant',runId:'r'}];
  const done=timelineParts([...source,finalAnswer],[],[],undefined,{id:'r',status:'succeeded'});
  assert.equal(done[0].processTitle,'执行过程');
  assert.equal(done[1].footerSource,1);
  const failed=timelineParts(source,[],[],undefined,{id:'r',status:'failed'},'zh-Hans',true);
  assert.equal(failed.length,1);
  assert.equal(failed[0].processTitle,'执行过程');
});

test('multi-query search previews use the same compact label as a single search',()=>{
  const label=queries=>callTitle({input:invoke('search','web_search',JSON.stringify({queries})),active:false});
  assert.equal(label(['  Notion   AI ',null,'','飞书']),'搜索了「Notion AI / 飞书」');
  assert.equal(label(['x'.repeat(41)]),'搜索了「'+'x'.repeat(37)+'...」');
});
