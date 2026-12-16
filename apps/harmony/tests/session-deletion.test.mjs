import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {deleteRemoteSession,deleteAllowed} from '../entry/src/main/ets/model/SessionDeletion.ts';
const flag='session_delete_v1';
const caps={capabilities:[flag],sessionDeletion:{available:true}};
const device={deviceId:'d',connectionStatus:'offline',capabilities:[flag],grant:{status:'active',permissions:['sessions:control']}};
const row={id:'s/a',deviceId:'d',controlVersion:'14',deletionGuard:{version:'3',runId:null},runStatus:'running'};
const received={sessionId:row.id,deviceId:'d',operationId:'o/1',deletionVersion:'1',action:'stop_and_delete',
  state:'pending',stateVersion:'9007199254740993',retryAfterMs:2};
test('a removed detail returns to its entry point and leaves an already visible list in place',()=>{
  const page = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
  const method = page.slice(page.indexOf('  private leaveUnavailableDetail('),page.indexOf('  private openSessionHistory('));
  const close = runInNewContext(stripTypeScriptTypes('class Screen {\n'+method+'}\nScreen.prototype.leaveUnavailableDetail'));
  for (const [initial,revoked,route] of [
    [{},false,'home'],[{historyDetail:true},false,'history'],[{searchDetail:true},false,'search'],
    [{searchOpen:true},false,'search'],[{searchOpen:true},true,'search'],[{historyOpen:true},true,'history'],
    [{devicesOpen:true},false,'devices'],[{historyDetail:true},true,'devices'],[{},true,'devices']
  ]) {
    const screen = {...initial,currentId:'gone',selectSession(id,fresh,keepCloud) {
      assert.equal(id,'');
      if (route==='search') assert.equal(keepCloud,true);
      this.currentId=id; this.historyDetail=false; this.searchDetail=false; this.historyOpen=false; this.devicesOpen=false;
    },openDevices() { this.devicesOpen=true; }};
    close.call(screen,revoked);
    assert.equal(screen.currentId,'');
    assert.equal(screen.devicesOpen?'devices':screen.historyOpen?'history':screen.searchOpen?'search':'home',route);
  }
});
test('deletion requires service, device, control grant and both server guards',()=>{
  assert.ok(deleteAllowed(row,device,caps));
  assert.equal(deleteAllowed({...row,deletionGuard:undefined},device,caps),false);
  assert.equal(deleteAllowed({...row,controlVersion:undefined},device,caps),false);
  assert.equal(deleteAllowed(row,{...device,grant:{status:'active',permissions:['sessions:read']}},caps),false);
  assert.equal(deleteAllowed(row,device,{...caps,sessionDeletion:{available:false}}),false);
});
test('guarded delete uses an idempotency key and ignores obsolete terminal responses',async()=>{
  const polls=[{...received,stateVersion:'9007199254740992',state:'blocked'},{...received,state:'completed'}];
  const waits=[];
  await deleteRemoteSession(async(path,body)=>{
    if(path.endsWith('capabilities'))return JSON.stringify(caps);
    if(body){
      assert.equal(path,'/api/remote/v1/sessions/s%2Fa/deletions');
      assert.deepEqual(JSON.parse(body),{deviceId:'d',requestId:'retry',expectedControlVersion:'14',expectedDeletionGuard:'3',expectedRunId:null,action:'stop_and_delete'});
      return JSON.stringify(received);
    }
    assert.equal(path,'/api/remote/v1/session-deletions/o%2F1');
    return JSON.stringify(polls.shift());
  },row,device,'retry',async ms=>{waits.push(ms);});
  assert.deepEqual(waits,[1000,1000]);
});
test('mismatched acknowledgements and terminal refusals retain the task',async()=>{
  for(const result of [{...received,deviceId:'x'},{...received,sessionId:'x'},{...received,operationId:'other'},...['needs_confirmation','cancelled','blocked'].map(state=>({...received,state}))]){
    await assert.rejects(()=>deleteRemoteSession(async(path,body)=>JSON.stringify(path.endsWith('capabilities')?caps:body?received:result),row,device,'id',async()=>{}));
  }
});

test('list menu explains the first unmet requirement in Android order',async()=>{
  const {deletionUnavailable:reason}=await import('../entry/src/main/ets/model/SessionDeletion.ts');
  assert.equal(reason(row,undefined,undefined,false),'网络不可用，联网后可删除。');
  assert.equal(reason(row,undefined,undefined,true),'正在连接服务，暂时无法删除。');
  assert.equal(reason(row,undefined,{},true),'当前服务暂不支持从手机删除任务。');
  assert.equal(reason(row,undefined,{...caps,sessionDeletion:undefined},true),'服务暂未开放任务删除。');
  assert.equal(reason(row,undefined,caps,true),'电脑信息暂不可用，无法确认删除权限。');
  assert.equal(reason(row,{...device,capabilities:[]},caps,true),'当前电脑暂不支持从手机删除任务。');
  assert.equal(reason(row,{...device,grant:undefined},caps,true),'没有这台电脑的任务控制权限，无法删除。');
  assert.equal(reason({...row,deletionGuard:undefined,controlVersion:undefined},device,caps,true),'任务的删除校验信息尚未同步，暂时无法删除。');
  assert.equal(reason({...row,controlVersion:undefined},device,caps,true),'任务的控制信息尚未同步，暂时无法删除。');
  assert.equal(reason(row,device,caps,true),'');
});
