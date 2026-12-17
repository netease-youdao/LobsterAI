import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopPartInsets } from '../entry/src/main/ets/model/DesktopTimelineSpacing.ts';
import { timelineParts } from '../entry/src/main/ets/model/ToolCalls.ts';

const user = {messageId:'u',role:'user',runId:'r',text:'question'};
const reply = (id,blocks,runId='r') => ({messageId:id,role:'assistant',blocks,runId});
const text = text => ({type:'text',text});
const think = {type:'thinking',text:'thinking'};
const insets = (messages,rows=timelineParts(messages,[],[]),stopped='') =>
  rows.map((_,i)=>desktopPartInsets(rows,messages,i,stopped));

test('user, completed process, consecutive answer blocks and ordinary footer respect the same turn',()=>{
  const msgs=[user,reply('a',[think,text('one'),text('two')])];
  const rows=timelineParts(msgs,[],[]);
  assert.deepEqual(insets(msgs,rows),[
    {top:18,bottom:14,beforeFooter:0},
    {top:10,bottom:0,beforeFooter:0},
    {top:8,bottom:0,beforeFooter:0},
    {top:10,bottom:28,beforeFooter:2}
  ]);
  const expanded=timelineParts(msgs,[],[rows[1].key]);
  assert.deepEqual(insets(msgs,expanded).map(r=>r.top),[18,10,0,8,10]);
});

test('attachments separate answer from footer, while a new run receives its own insets',()=>{
  const msgs=[user,reply('a',[text('answer'),{type:'artifact',artifactId:'file',name:'f'}]),
    reply('b',[text('other')],'new')];
  assert.deepEqual(insets(msgs),[
    {top:18,bottom:14,beforeFooter:0},
    {top:16,bottom:6,beforeFooter:0},
    {top:2,bottom:28,beforeFooter:2},
    {top:16,bottom:28,beforeFooter:2}
  ]);
});

test('stopped user or tool leaves two units before the separate footer, references retain default insets',()=>{
  const onlyUser=timelineParts([user],[],[]);
  assert.deepEqual(insets([user],onlyUser,onlyUser[0].key),[{top:18,bottom:2,beforeFooter:0}]);
  const msgs=[user,reply('a',[think,{type:'tool_input',toolCallId:'t'}])];
  const rows=timelineParts(msgs,[],[]);
  assert.deepEqual(insets(msgs,rows,rows.at(-1).key).slice(1),[
    {top:10,bottom:0,beforeFooter:0},{top:0,bottom:2,beforeFooter:0}
  ]);
  const ref={messageId:'ref',type:'reference',role:'user'};
  const notice={source:-1,key:'n',showActivity:false,modelChange:{id:'n'}};
  assert.deepEqual(insets([ref],[...timelineParts([ref],[],[]),notice]),[
    {top:16,bottom:16,beforeFooter:0},{top:10,bottom:14,beforeFooter:0}
  ]);
});
