import test from 'node:test';
import assert from 'node:assert/strict';
import {cachedModelRequiringConfirmation,effectiveSessionModel,modelSynced,recordModelChange,insertModelChanges} from '../entry/src/main/ets/model/SessionModelSelection.ts';

const first={ref:'a',source:'subscription',name:'原模型'};
const next={ref:'b',source:'custom',name:'自定义'};
const messages=[{messageId:'u',role:'user',ordinal:'7'},{messageId:'r',role:'assistant',runId:'run1',ordinal:'9'}];
const initial={notices:[],pending:''};
test('确认弹窗只在已有对话切离缓存模型时出现，下一轮重新判断',()=>{
  const cached = cachedModelRequiringConfirmation;
  assert.equal(cached(initial,first,next,[],false),undefined);
  assert.equal(cached(initial,first,next,[messages[1]],true),first);
  assert.equal(cached(initial,first,next,messages,false),first);
  assert.equal(initial.notices.length,0);
  const pending = recordModelChange(initial,first,next,messages,'one');
  assert.equal(cached(pending,next,next,messages,false),undefined);
  assert.equal(cached(pending,next,first,messages,false),undefined);
  assert.equal(cached(pending,next,{...next,source:'subscription'},messages,false),first);
  assert.equal(cached({...pending,pending:''},next,first,messages,false),next);
  const extended = [...messages,{role:'user',messageId:'u2',ordinal:'10'}];
  assert.equal(cached(pending,next,first,extended,false),next);
});
test('未发送的模型切换合并，撤回取消提示，已提交或新用户消息隔开连续切换',()=>{
  const state=recordModelChange(initial,first,next,messages,'one');
  assert.deepEqual(recordModelChange(state,next,first,messages,'two'),initial);
  const newer={...next,ref:'c'};
  assert.equal(recordModelChange(state,next,newer,messages,'three').notices[0].previous.ref,'a');
  assert.equal(recordModelChange({...state,pending:''},next,first,messages,'four').notices.length,2);
  const extended=[...messages,{role:'user',messageId:'u2',ordinal:'10'}];
  assert.equal(recordModelChange(state,next,first,extended,'five').notices.length,2);
  const grouped=[...messages,{role:'assistant',messageId:'r2',ordinal:'10'},{role:'user',messageId:'u2',ordinal:'11'}];
  const rows=grouped.map((m,i)=>({key:m.messageId,source:i}));
  assert.deepEqual(insertModelChanges(rows,grouped,state.notices).map(r=>r.key),['u','r','r2','model:one','u2']);
});
test('会话当前模型按来源、可用性和十进制版本匹配，提交回执须和快照对应',()=>{
  const control={session:'s',modelRef:'a',modelSource:'subscription',modelVersion:'9007199254740993',inputVersion:'7',modelThinking:'high'};
  const m={modelRef:'a',source:'subscription',version:'9007199254740994',available:true};
  assert.equal(effectiveSessionModel(control,[{...m,source:'custom'},{...m,version:'9007199254740992'},m]),m);
  assert.equal(effectiveSessionModel(control,[{...m,available:false}]),undefined);
  const send={session:'s',command:'c',inputVersion:'7',ref:'a',thinking:'high',applied:false};
  assert.equal(modelSynced(send,control,[]),false);
  assert.equal(modelSynced(send,control,[{role:'user',commandId:'c'}]),true);
  assert.equal(modelSynced({...send,applied:true},{...control,inputVersion:'6'},[]),false);
  assert.equal(modelSynced({...send,applied:true},{...control,modelThinking:'off'},[]),false);
  assert.equal(modelSynced({...send,applied:true},{...control,inputVersion:'8',modelRef:'other'},[]),true);
});
