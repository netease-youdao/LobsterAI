import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopCreditsEnabled, desktopReplyCredits, stoppedMessage, stoppedTurnFooter } from '../entry/src/main/ets/model/DesktopTurnCredits.ts';
import { tokenRows } from '../entry/src/main/ets/model/TurnTokens.ts';
import { timelineParts } from '../entry/src/main/ets/model/ToolCalls.ts';

const usage={schemaVersion:1,source:'desktop_ledger_snapshot',billingScope:'personal',status:'settled',displayCreditsUsed:'0.00',
  mediaPending:false,requestCount:2,failedRequestCount:0,updatedAt:'2026-12-10T03:04:05.000Z'};
const user=(id,ordinal,turnUsage)=>({messageId:id,role:'user',ordinal,turnUsage});
const reply=(id,ordinal,type='text')=>({messageId:id,role:'assistant',ordinal,blocks:[{type}]});

test('token details follow only the last billed answer, excluding tools and invalid counts',()=>{
  const details = {uncachedInputTokens:177,cacheReadTokens:13800,cacheWriteTokens:0,outputTokens:108,sessionTpsTenths:1030};
  const byMessage = new Map();
  desktopReplyCredits([user('u','1',{...usage,details}),reply('a','2'),reply('b','3'),reply('tool','4','tool_input')],byMessage);
  assert.deepEqual([...byMessage.keys()],['b']);
  assert.equal(tokenRows(byMessage.get('b')).at(-1).value,'103 tok/s');
  assert.deepEqual(tokenRows({...details,outputTokens:-1}),[]);
});

test('desktop charges follow display order and belong to the final answer in each turn',()=>{
  const rows=[reply('two','90071992547409994'),user('q1','90071992547409990',usage),
    reply('first draft','90071992547409991'),reply('one','90071992547409992'),
    user('q2','90071992547409999',{...usage,status:'partial',displayCreditsUsed:'1.23'}),reply('tool','90071992547409995','tool_input')];
  rows[4].displayOrdinal='90071992547409993';
  assert.deepEqual([...desktopReplyCredits(rows)],[['one','0.00'],['two','≥1.23']]);
});

test('unknown attribution, malformed amounts, and reference boundaries never transfer charges',()=>{
  for(const data of [{source:'cloud_ledger'},{displayCreditsUsed:1},{displayCreditsUsed:'1.2'},{requestCount:-1},
    {mediaPending:1},{updatedAt:'tomorrow'},{failedRequestCount:3}]){
    assert.equal(desktopReplyCredits([user('q','1',{...usage,...data}),reply('a','2')]).size,0);
  }
  const reference={...reply('ref','3'),type:'reference'};
  assert.equal(desktopReplyCredits([user('q','1',usage),reply('before','2'),reference,reply('after','4')]).size,0);
  for(const [status,label] of [['pending','统计中'],['failed','统计未完成'],['partial','部分统计'],['settled','已统计']]){
    assert.equal(desktopReplyCredits([user('q','1',{...usage,status,displayCreditsUsed:null}),reply('a','2')]).get('a'),label);
  }
});

test('a cancelled turn retains exactly one footer for user-only, thinking and tool-only replies',()=>{
  const q={...user('q','1',usage),runId:'run',inputModel:{displayName:'Model'},createdAt:'2026-12-10T03:04:00Z'};
  const end='2026-12-10T03:08:00Z';
  for (const block of [null,{type:'thinking',text:'work'},{type:'tool_input',toolCallId:'abc',toolName:'exec'}]) {
    const messages=block ? [q,{...reply('a','2'),runId:'run',blocks:[block]}] : [q];
    const rows=timelineParts(messages,[],[]);
    const f=stoppedTurnFooter(messages,rows,'run',end,desktopReplyCredits(messages));
    assert.equal(f.source,messages.length-1);
    assert.equal(f.extra,true);
    assert.equal(f.timestamp,end);
    assert.equal(f.model,'Model');
    assert.equal(f.copyText,'');
    assert.equal(f.credits,'0.00');
    assert.equal(f.after,rows.at(-1).key);
    assert.equal(stoppedTurnFooter(messages,rows,'another',end,new Map()),undefined);
  }
});

test('a visible answer followed by an artifact retains the answer footer and its stopped turn charge',()=>{
  const q={...user('q','1',usage),runId:'run'};
  const answer={...reply('a','2'),blocks:[{type:'markdown',text:'Done'}],runId:'run',createdAt:'2026-12-10T03:04:30Z'};
  const artifact={...reply('asset','3','artifact'),runId:'run'};
  const messages=[q,answer,artifact], rows=timelineParts(messages,[],[]), credits=desktopReplyCredits(messages);
  assert.equal(credits.has('a'),false);
  const f=stoppedTurnFooter(messages,rows,'run','2026-12-10T03:08:00Z',credits);
  assert.equal(f.source,1);
  assert.equal(f.extra,false);
  assert.equal(f.copyText,'Done');
  assert.equal(f.timestamp,answer.createdAt);
  assert.equal(f.credits,'0.00');
  const errors=[q,{...reply('err','2','error'),runId:'run'}];
  assert.equal(stoppedTurnFooter(errors,timelineParts(errors,[]),'run','',new Map()),undefined);
  const streaming={...answer,status:'streaming'};
  assert.equal(stoppedMessage(streaming,'next'),streaming);
  assert.equal(stoppedMessage(streaming,'run').status,'cancelled');
  assert.equal(streaming.status,'streaming');
});

test('desktop credit details require projection 6 and read access to a device advertising credits',()=>{
  const capabilities=['task_credits_v1','reply_content_v1','question_response_v1'];
  const server={projectionVersions:[4,5,6],capabilities};
  const device={grant:{status:'active',permissions:['sessions:read']},capabilities:['task_credits_v1']};
  assert.equal(desktopCreditsEnabled(server,device),true);
  assert.equal(desktopCreditsEnabled({...server,projectionVersions:[4,5]},device),false);
  assert.equal(desktopCreditsEnabled({...server,capabilities:capabilities.slice(0,2)},device),false);
  assert.equal(desktopCreditsEnabled(server,{...device,grant:{status:'revoked',permissions:['sessions:read']}}),false);
  assert.equal(desktopCreditsEnabled(server,{...device,capabilities:[]}),false);
});
