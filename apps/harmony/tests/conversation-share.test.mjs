import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {shareRows,selectedFor} from '../entry/src/main/ets/model/ConversationShare.ts';
import {shareReplyText} from '../entry/src/main/ets/model/ShareReplyContent.ts';
const msg=(messageId,role,blocks,extra={})=>({messageId,role,runId:'r',contentState:'complete',blocks,...extra});
const text=t=>({type:'markdown',text:t});
test('share the question and grouped answer; omit all process content',()=>{
  const rows=shareRows([msg('q','user',[text('question')]),msg('a','assistant',[{type:'thinking',text:'private'}]),
    msg('b','assistant',[text('answer')])],false,false,'');
  assert.deepEqual(selectedFor(rows,'b'),['q','a']);
  assert.deepEqual(rows[1].blocks,[{text:'answer'}]);
});
test('incomplete, active, legacy, and reference messages cannot be exported',()=>{
  for(const [messages,earlier,partial,active] of [
    [[msg('a','assistant',[text('p')])],true,false,''],[[msg('a','assistant',[text('p')])],false,true,''],
    [[msg('a','assistant',[text('p')])],false,false,'r'],[[msg('a','assistant',[text('请升级 App 查看完整内容')])],false,false,''],
    [[msg('a','assistant',[text('p')],{type:'reference'})],false,false,'']]){
    assert.deepEqual(selectedFor(shareRows(messages,earlier,partial,active),'a'),[]);
  }
});
test('fetch versioned reply chunks and reject a mismatched block or digest',async()=>{
  const digest=async b=>createHash('sha256').update(b).digest('hex');
  const encode=s=>new TextEncoder().encode(s);
  const val='完整正文',bytes=encode(val),hash=await digest(bytes);
  const ref={contentId:'c',version:'1',format:'markdown',sha256:hash,sizeBytes:String(bytes.length)};
  const meta={...ref,messageId:'m',blockId:'b',chunkCount:1};
  const chunk={index:0,text:val,sha256:hash,sizeBytes:ref.sizeBytes};
  const get=async p=>JSON.stringify(p.endsWith('chunks')?{...ref,items:[chunk]}:meta);
  const read=()=>shareReplyText(ref,'s','m','b',1024,get,encode,digest);
  assert.equal(await read(),val);
  chunk.text='错误正文'; await assert.rejects(read);
  chunk.text=val;meta.messageId='other';await assert.rejects(read);
});

test('reply blocks keep exact versions, pair tool requests across messages and resolve without changing the source',async()=>{
  const {timelineParts,blockContentKey,displayMessageBlocks}=await import('../entry/src/main/ets/model/ToolCalls.ts');
  const make=(type,id)=>({type,blockId:id,toolCallId:'call',contentRef:{contentId:id,version:'1',sha256:'abc',sizeBytes:'2',format:'text'}});
  const input=make('tool_input','b1'),output=make('tool_output','b2'),answer=make('markdown','b3');
  const msgs=[msg('m1','assistant',[input]),msg('m2','assistant',[output,answer])];
  const rows=timelineParts(msgs,[]);
  assert.deepEqual(rows[0].call.pending.map(p=>[p.message,p.block.blockId]),[['m1','b1'],['m2','b2']]);
  assert.equal(rows[1].pending[0].key,blockContentKey('m2',answer));
  const values=new Map(rows.flatMap(r=>r.pending??r.call?.pending??[]).map(p=>[p.key,'full '+p.block.blockId]));
  const resolved=timelineParts(msgs.map(m=>displayMessageBlocks(m,values)),[]);
  assert.equal(resolved[0].call.output.text,'full b2');
  assert.equal(resolved[1].text,'full b3');
  assert.equal(resolved[1].footerSource,1);
  assert.equal(resolved[1].pending,undefined);
  assert.equal(answer.text,undefined);
  for(const version of [{version:'2'},{sha256:'def'},{sizeBytes:'3'}]){
    const fresh={...answer,contentRef:{...answer.contentRef,...version}};
    const current=msg('m2','assistant',[fresh]);
    assert.equal(displayMessageBlocks(current,values),current);
  }
  assert.equal(displayMessageBlocks(msg('other','assistant',[answer]),values).blocks[0].text,undefined);
});

test('reject chunk bodies larger than the limit advertised by the connected service',async()=>{
  const encode=s=>new TextEncoder().encode(s);
  const digest=async b=>createHash('sha256').update(b).digest('hex');
  const text='中',sha256=await digest(encode(text));
  const ref={contentId:'c',version:'1',format:'text',sha256,sizeBytes:'3'};
  const get=async path=>JSON.stringify(path.endsWith('/chunks')?{...ref,items:[{index:0,text,sizeBytes:'3',sha256}]}:
    {...ref,messageId:'m',blockId:'b',chunkCount:1});
  await assert.rejects(shareReplyText(ref,'s','m','b',100,get,encode,digest,2));
  assert.equal(await shareReplyText(ref,'s','m','b',100,get,encode,digest,3),text);
});

test('selection localizes generated labels while preserving filenames, previews, and message text', () => {
  const label = key => key === '文件' ? 'File' : 'Full content loads when generating';
  const referenced = {type:'text', blockId:'b', contentRef:{contentId:'c'}};
  const messages = [
    msg('1','user',[text('文件'),{type:'attachment', name:'文件'},{type:'attachment'}]),
    {...msg('2','assistant',[referenced]), preview:'取消'},
    msg('3','user',[referenced])
  ];
  const rows = shareRows(messages,false,false,'',label);
  assert.deepEqual(rows[0].blocks.map(block => block.text ?? block.file), ['文件','文件','File']);
  assert.equal(rows[1].blocks[0].text, '取消');
  assert.equal(rows[2].blocks[0].text, 'Full content loads when generating');
});

test('preview-only desktop entries remain visible but cannot be exported as full messages',()=>{
  const rows=shareRows([msg('q','user',[],{preview:'truncated question'}),
    msg('a','assistant',[text('complete answer')]),
    msg('q2','user',[],{text:'local message'}),
    msg('a2','assistant',[],{preview:'truncated answer'}),
    msg('a3','assistant',[text('continuation')])],false,false,'');
  assert.equal(rows[0].blocks[0].text,'truncated question');
  assert.deepEqual(selectedFor(rows,'q'),[]);
  assert.deepEqual(selectedFor(rows,'a'),['a']);
  assert.deepEqual(selectedFor(rows,'q2'),['q2']);
  assert.deepEqual(selectedFor(rows,'a3'),[]);
});
