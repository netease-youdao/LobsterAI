import test from 'node:test';
import assert from 'node:assert/strict';
import {parseReplyError} from '../entry/src/main/ets/model/ReplyError.ts';
import {timelineParts} from '../entry/src/main/ets/model/ToolCalls.ts';

test('only plan errors select the credit card; provider fields remain inspectable',() => {
  const text = '异常\nmodel: demo\nmodelSource: lobsterai-plan\nrawErrorPreview: Credits Exhausted';
  assert.deepEqual(parseReplyError(text),{title:'异常',model:'demo · LobsterAI 套餐',exhausted:true,details:text.slice(3)});
  assert.equal(parseReplyError(text.replace('lobsterai-plan','BYOK')).exhausted,false);
  assert.equal(parseReplyError('model: Demo').title,'执行出错');
  assert.equal(parseReplyError('执行失败').details,'');
});

test('credit history uses effective ordinal and excludes the latest user run',() => {
  const row = (runId,displayOrdinal) => ({role:'assistant',messageId:runId,runId,displayOrdinal,blocks:[{type:'error',text:''}]});
  const rows=timelineParts([row('old','99999999999999999'),row('current','1'),
    {role:'user',messageId:'u',ordinal:'100000000000000000',runId:'current'},row('next','100000000000000001')],[]);
  assert.deepEqual(rows.filter(r=>r.errorText!==undefined).map(r=>r.historical),[true,false,false]);
});

test('English error cards localize only generated fields and preserve the server title and details', () => {
  assert.equal(parseReplyError('model: Demo','en').title,'Execution error');
  const error = parseReplyError('执行出错\nmodel: Demo\nmodelSource: lobsterai-plan\nrawErrorPreview: 错误原文','en');
  assert.equal(error.title,'执行出错');
  assert.equal(error.model,'Demo · LobsterAI Plan');
  assert.equal(error.details,'model: Demo\nmodelSource: lobsterai-plan\nrawErrorPreview: 错误原文');
});
