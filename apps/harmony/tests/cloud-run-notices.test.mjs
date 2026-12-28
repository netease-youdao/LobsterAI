import test from 'node:test';
import assert from 'node:assert/strict';
import {runNotice,readPastRuns,CloudTaskDetail,cloudFailureNotice} from '../entry/src/main/ets/model/CloudTasks.ts';
const notice=(run,m=[],t=[],historical=false)=>runNotice('task',run,m,t,historical);
test('run failure precedence, personal credits and stable diagnostic fields match Android',()=>{
  const failed={id:'r',attemptId:'try',status:'failed'};
  assert.deepEqual(notice({...failed,reason:'RUN_BUDGET_EXCEEDED',error:{code:'different',message:'old'}}),{
    runId:'r',budget:true,credit:false,label:'本轮执行时间已用完。',diagnostics:'RUN_BUDGET_EXCEEDED\ntask\nr\ntry'});
  assert.equal(notice({...failed,reason:'EXTERNAL_RESULT_UNCONFIRMED'}).label,'本次回复未能完整保存。');
  assert.equal(notice({...failed,reason:'TOOL_OUTCOME_UNKNOWN'}).label,'写入结果未能确认。');
  assert.equal(notice({...failed,error:{code:'FREE_QUOTA_EXCEEDED',businessCode:41606,message:'企业额度不足'}}).credit,false);
  const credit=notice({...failed,error:{code:'MONTHLY_QUOTA_EXCEEDED',businessCode:'40201',message:'本月额度已用完'}},[],[],true);
  assert.equal(credit.credit,true);assert.equal(credit.label,'本月额度已用完');
  assert.equal(credit.diagnostics,'MONTHLY_QUOTA_EXCEEDED\n40201\ntask\nr\ntry');
  assert.equal(notice({status:'succeeded'}),undefined);
});
test('failure footer identifies the current or historical run even without a reply',()=>{
  const failed={id:'run-1',attemptId:'attempt',status:'failed'};
  assert.equal(notice(failed).runId,'run-1');
  assert.equal(notice({...failed,id:'run-2',error:{message:'failed'}},[],[],true).runId,'run-2');
  assert.equal(notice({...failed,id:'bad id'}).runId,undefined);
  assert.equal(notice({...failed,id:undefined}).runId,undefined);
  assert.equal(cloudFailureNotice({message:'rejected'},['task','diagnostic']).runId,undefined);
});
test('queue, active tool and reconciliation hints use only the current run',()=>{
  assert.equal(notice({status:'queued',queueInfo:{reason:'SANDBOX_STARTING',aheadInScope:5}}).label,'云端正在为任务做准备');
  assert.equal(notice({status:'queued',queueInfo:{aheadInScope:3}}).label,'你还有 3 个任务排在前面');
  assert.equal(notice({status:'queued',queueInfo:{reason:'SANDBOX_IN_USE',aheadInScope:'3'}}).label,'正在等待其他任务结束');
  const run={id:'r',status:'running'};
  assert.equal(notice(run,[],[{runId:'old',status:'running',name:'read'}]).waiting,true);
  assert.equal(notice(run,[{messageId:'reply',runId:'r',role:'assistant',blocks:[{text:'正文'}]}]).label,'正在处理');
  assert.equal(notice(run,[],[{runId:'r',status:'running',name:'read'}]).label,'正在读取文件');
  const recovery={effectCheckUntil:'2030-03-01T01:01:00Z',checkError:{code:'RECOVERY_DEPENDENCY_UNAVAILABLE'}};
  assert.equal(notice({status:'reconciling',recovery}).hint,'核对服务暂不可用，正在等待恢复。');
  assert.equal(notice({status:'reconciling',recovery:{effectCheckUntil:recovery.effectCheckUntil}}).until,recovery.effectCheckUntil);
});
test('run error from an event survives incomplete failed snapshot and does not move to a new attempt',async()=>{
  const d=new CloudTaskDetail(),access={environment:'e'};let seq='1',run={id:'r',attemptId:'a',status:'running'};
  const read=async()=>JSON.stringify({task:{id:'t'},snapshotSeq:seq,snapshotId:'s'+seq,messages:{items:[]},run});
  await d.load(read,access,'t',false);
  const event={taskId:'t',seq:'2',eventType:'run.updated',runId:'r',payload:{id:'r',status:'failed',reason:'RUN_BUDGET_EXCEEDED'}};
  assert.equal(d.apply('t',{...event,runId:'other'}),'refresh');assert.equal(d.run.error,undefined);
  assert.equal(d.apply('t',event),'refresh');assert.equal(d.run.error.code,'RUN_BUDGET_EXCEEDED');
  seq='2';run.status='failed';await d.load(read,access,'t',false);
  assert.equal(d.run.error.code,'RUN_BUDGET_EXCEEDED');
  seq='3';run.attemptId='b';await d.load(read,access,'t',false);assert.equal(d.run.error,undefined);
});
test('prior run lookups page to the wanted id, ignoring cross-task and non-terminal runs',async()=>{
  const requests=[];const read=async path=>{
    requests.push(path);
    return JSON.stringify(requests.length===1?{items:[{taskId:'else',id:'past',status:'failed'},{taskId:'t',id:'current',status:'running'}],nextCursor:'older/2'}:
      {items:[{taskId:'t',id:'past',status:'failed'}],nextCursor:'older/2'});
  };
  const runs=await readPastRuns(read,{environment:'e'},'t',new Set(['past']));
  assert.deepEqual(requests,['tasks/t/runs','tasks/t/runs?cursor=older%2F2']);assert.deepEqual(runs.map(r=>r.id),['past']);
});

test('waiting phases, spoken long-wait label and elapsed time follow the Android thresholds',async()=>{
  const {processLabel,elapsedLabel}=await import('../entry/src/main/ets/model/CloudProcess.ts');
  const label=(ms,reduced=false)=>processLabel('正在处理',true,ms,reduced);
  assert.equal(label(2199),'正在思考');
  assert.equal(label(2200),'正在分析');
  assert.equal(label(2200,true),'正在思考');
  assert.equal(label(30000,true),'模型仍在响应，请耐心等待…');
  const run={id:'r',status:'running'};
  for(const msg of [{text:'hello'},{messageId:'a',text:'   '},{messageId:'a',blocks:[{text:'\n'}]}]){
    assert.equal(notice(run,[{...msg,runId:'r',role:'assistant'}]).waiting,true);
  }
  const start='2026-12-01T00:00:00Z', origin=Date.parse(start);
  assert.equal(elapsedLabel(start,origin+61000),'1m 1s');
  assert.equal(elapsedLabel(start,origin+3661000),'1h 1m');
  assert.equal(elapsedLabel('invalid',origin),'');
});

test('English queue copy uses singular and plural and prioritizes service recovery',async()=>{
  const {interfaceText}=await import('../entry/src/main/ets/model/InterfaceText.ts');
  const queue=(aheadInScope,reason)=>interfaceText(notice({status:'queued',queueInfo:{aheadInScope,reason}}).label,'en');
  assert.equal(queue(1),'1 of your tasks is ahead in the queue');
  assert.equal(queue(3),'3 of your tasks are ahead in the queue');
  assert.equal(queue(3,'SANDBOX_RECOVERING'),interfaceText('正在等待云端服务恢复','en'));
});
