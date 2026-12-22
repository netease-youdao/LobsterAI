import test from 'node:test';
import assert from 'node:assert/strict';
import { thinkingBody, thinkingSummary, previewGlyphs, thinkingTail } from '../entry/src/main/ets/model/Thinking.ts';
import { desktopActivityLabel, timelineParts } from '../entry/src/main/ets/model/ToolCalls.ts';
import { interfaceText } from '../entry/src/main/ets/model/InterfaceText.ts';

test('incomplete or complete signature prefix never appears in the row', () => {
  assert.equal(thinkingBody('<signature>partial'), '');
  assert.equal(thinkingBody('<signature>opaque</signature>\r\n正文'), '正文');
  assert.equal(thinkingSummary('\n## **标题**　 摘要\n下一行'), '标题 摘要');
  const emoji = '👩🏽‍💻';
  assert.equal(thinkingSummary(emoji.repeat(161)), emoji.repeat(157) + '...');
  assert.equal(thinkingTail(previewGlyphs(emoji.repeat(221)),221), '…'+emoji.repeat(220));
});

test('streaming, completion and neighboring steps preserve each thinking identity', () => {
  const msg = { messageId:'m',role:'assistant',status:'streaming',blocks:[{type:'thinking',blockId:'t',text:''}] };
  const first = timelineParts([msg],[])[0];
  assert.equal(first.thought,''); assert.ok(first.thinkingLive);
  msg.blocks[0].text='更多内容';
  assert.equal(timelineParts([msg],[])[0].key,first.key);
  msg.blocks.push({type:'thinking',blockId:'t2',text:'second'});
  let rows=timelineParts([msg],[]).filter(r=>r.thought!==undefined);
  assert.deepEqual(rows.map(r=>r.thinkingLive),[false,true]);
  assert.notEqual(rows[0].key, rows[1].key);
  msg.blocks.push({type:'markdown',text:'answer'});
  assert.equal(timelineParts([msg],[])[1].thinkingLive,false);
  msg.blocks.pop();msg.status='complete';
  assert.equal(timelineParts([msg],[])[1].thinkingLive,false);
});

test('a subsequent user, tool or answer ends the prior live preview', () => {
  const msg={messageId:'m',role:'assistant',status:'streaming',blocks:[{type:'thinking',text:'a'}]};
  for(const next of [{role:'user',text:'next'}, {role:'assistant',blocks:[{type:'markdown',text:'answer'}]},
    {role:'tool',blocks:[{type:'tool_input',toolCallId:'1'}]}]) {
    assert.equal(timelineParts([msg,{messageId:'n',status:'streaming',...next}],[])[0].thinkingLive,false);
  }
});

const currentRun = {id:'r', status:'running'};
const assistant = (messageId, blocks) => ({messageId, blocks, role:'assistant', runId:'r', status:'streaming'});
const progress = (messages, run = currentRun, tools = [], language = 'zh-Hans') =>
  timelineParts(messages, tools, [], undefined, run, language)
    .filter(row => row.showActivity)
    .map(row => interfaceText(desktopActivityLabel(row, language), language));

test('one indicator follows a tool, the next thought and the reply even between streaming updates', () => {
  const call = {type:'tool_input',toolName:'pwsh',toolCallId:'t'};
  const messages = [assistant('a', [call])];
  assert.deepEqual(progress(messages), ['正在使用 pwsh']);
  messages.push({messageId:'output',role:'tool',runId:'r',blocks:[{type:'tool_output',toolCallId:'t'}]});
  assert.deepEqual(progress(messages), ['正在处理']);
  messages.push(assistant('b', [{type:'thinking',text:'plan'}]));
  const rows = timelineParts(messages, [], [], undefined, currentRun);
  assert.equal(rows.at(-1).thinkingLive, true);
  assert.equal(rows.at(-1).showActivity, true);
  assert.deepEqual(progress(messages), ['正在思考']);
  messages.at(-1).status = 'complete';
  messages.push(assistant('c', []));
  assert.deepEqual(progress(messages), ['正在思考']);
  assert.deepEqual(progress(messages, currentRun, [], 'en'), ['Thinking']);
  messages.at(-1).blocks.push({type:'markdown',text:'reply'});
  assert.deepEqual(progress(messages), ['正在生成回复']);
  assert.deepEqual(progress(messages, {...currentRun,status:'succeeded'}), []);
});

test('waiting for user action, stopping and stale responses never show a working indicator', () => {
  const messages = [assistant('a', [{type:'tool_input',toolName:'ask_user_question',toolCallId:'q'}])];
  assert.deepEqual(progress(messages), ['正在准备提问']);
  for (const status of ['waiting_user','waiting_local','waiting_approval','cancelling','cancelled','failed','reconciling']) {
    assert.deepEqual(progress(messages, {...currentRun,status}), [], status);
  }
  assert.deepEqual(progress(messages, currentRun, [{toolCallId:'q',status:'waiting_user'}]), []);
  assert.deepEqual(progress(messages, {...currentRun,id:'another'}), []);
  assert.deepEqual(progress([...messages,{role:'user',messageId:'u',text:'next'}]), []);
});
