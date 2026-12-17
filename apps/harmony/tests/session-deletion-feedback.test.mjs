import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {deleteAllowed,deleteRemoteSession} from '../entry/src/main/ets/model/SessionDeletion.ts';

const flag='session_delete_v1';
const caps={capabilities:[flag],sessionDeletion:{available:true}};
const device={deviceId:'desk',capabilities:[flag],grant:{status:'active',permissions:['sessions:control']}};
const row={id:'task',deviceId:'desk',controlVersion:'5',deletionGuard:{version:'7',runId:'run'},runStatus:'completed'};
const receipt={sessionId:'task',deviceId:'desk',operationId:'delete-me',state:'completed',action:'delete',stateVersion:'2',deletionVersion:'1'};
const json=JSON.stringify;
const testDelete=(request,wait=async()=>{})=>deleteRemoteSession(request,row,device,'same-id',wait);

test('untrusted service, desktop and grant flags cannot enable deletion via substring matching',()=>{
  assert.equal(deleteAllowed(row,device,{...caps,capabilities:flag}),false);
  assert.equal(deleteAllowed(row,{...device,capabilities:flag},caps),false);
  assert.equal(deleteAllowed(row,{...device,grant:{status:'active',permissions:'sessions:control'}},caps),false);
  assert.equal(deleteAllowed({...row,controlVersion:' '},device,caps),false);
  assert.equal(deleteAllowed({...row,deletionGuard:{version:' '}},device,caps),false);
});

test('incomplete deletion acknowledgements cannot retire a session, including at poll time',async()=>{
  const malformed=['null','[]','not-json',...['operationId','state','action','deletionVersion'].flatMap(key=>
    [undefined,'  '].map(value=>json({...receipt,[key]:value})))];
  for(const answer of malformed)for(const duringPoll of [false,true]){
    let posts=0;
    await assert.rejects(testDelete(async(path,body)=>{
      if(path.endsWith('capabilities'))return json(caps);
      if(body){
        posts++;
        if(duringPoll)return json({...receipt,state:'processing'});
      }
      return answer;
    }),/服务返回的删除任务不匹配/);
    assert.equal(posts,1);
  }
});

test('Android deletion failures show user-facing messages and never repeat the mutation',async()=>{
  for(const [error,message] of [
    [{message:'TIMEOUT'},'请求超时，请稍后重试。'],
    [{message:'UNKNOWN'},'删除任务失败，请稍后重试。'],
    [{message:'CONNECTION_NOT_READY'},'正在连接服务，暂时无法删除。'],
    [{message:'DEVICE_NOT_READY'},'服务尚未就绪，请稍后重试。'],
    [{message:'Service Data Identity not ready'},'服务尚未就绪，请稍后重试。'],
    [{message:'服务数据身份尚未就绪，请稍后重试'},'服务尚未就绪，请稍后重试。'],
    [{message:'Rejected',code:47009},'远控环境版本未就绪，请更新服务端和桌面端后重试'],
    [{message:'TARGET_CHANGED',code:47039},'服务数据已更新，正在重新连接。'],
    [{code:47130},'删除状态已变化，请刷新后重试'],
    [{code:47130,message:'任务已有不同的删除申请'},'任务已有不同的删除申请'],
    [{code:47011,message:'待删除任务较多，请稍后重试'},'待删除任务较多，请稍后重试'],
    [{code:47131},'任务已有新的活动，请刷新后重新确认'],
    [{code:47132},'请确认任务的新状态后删除'],
    [{code:47133},'任务已开始删除，正在核对结果'],
    [{httpStatus:429},'请求过于频繁，请稍后重试。'],
    [{code:2300007},'网络请求失败，请稍后重试。'],
    [{message:'  暂时不能删除  '},'暂时不能删除']
  ]){
    let posts=0;
    await assert.rejects(testDelete(async(path,body)=>{
      if(!body)return json(caps);
      posts++;
      throw Object.assign(new Error(),error);
    }),{message});
    assert.equal(posts,1);
  }
});

test('an unavailable service fails before sending and a malformed delay cannot busy-loop',async()=>{
  let posts=0;
  await assert.rejects(testDelete(async(path,body)=>{
    if(body)posts++;
    throw new Error('TIMEOUT');
  }),/请求超时/);
  assert.equal(posts,0);
  const waits=[];
  for(const delay of [undefined,null,'wrong',2147483648,0,2500]){
    await testDelete(async(path,body)=>{
      if(path.endsWith('capabilities'))return json(caps);
      if(body){
        posts++;
        assert.equal(JSON.parse(body).action,'delete');
        return json({...receipt,state:'processing',retryAfterMs:delay});
      }
      return json(receipt);
    },ms=>waits.push(ms));
  }
  assert.deepEqual(waits,[5000,5000,5000,5000,1000,2500]);
  assert.equal(posts,6);
});

test('close, cancel and confirm resolve a deletion prompt at most once during dismissal',()=>{
  const source=readFileSync(new URL('../entry/src/main/ets/components/SessionActions.ets',import.meta.url),'utf8');
  const code=source.slice(source.indexOf('  private finish('),source.indexOf('  @Builder'));
  const finish=runInNewContext(stripTypeScriptTypes('class Dialog {'+code+'}\nDialog.prototype.finish'));
  for(const primary of [false,true]){
    const calls=[];
    const target={controller:{close:()=>calls.push('close')},confirm:()=>calls.push('submit')};
    finish.call(target,primary);
    finish.call(target,true);
    assert.deepEqual(calls,primary?['close','submit']:['close']);
  }
});
