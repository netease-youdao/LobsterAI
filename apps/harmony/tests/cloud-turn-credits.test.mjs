import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fixture} from './fixtures/business-forms.mjs';
import {cloudAccess,CloudTaskDetail,cloudReplyModel,readPastRuns} from '../entry/src/main/ets/model/CloudTasks.ts';
import {cloudActivityRows} from '../entry/src/main/ets/model/CloudActivity.ts';
import {validUsage,mergeUsage,usageLabel,refreshCurrentUsage,usageHosts} from '../entry/src/main/ets/model/CloudCredits.ts';
const settled={schemaVersion:1,source:'cloud_ledger',billingScope:'enterprise',status:'settled',displayCreditsUsed:'0.00'};
test('ledger validation and display preserve exact amounts, scope and settlement status',()=>{
  assert.equal(usageLabel(settled),'0.00');
  const pending={...settled,status:'pending',displayCreditsUsed:null};
  assert.equal(usageLabel(pending),'统计中');
  assert.equal(mergeUsage(settled,pending),settled);
  for (const invalid of [{source:'desktop_ledger_snapshot'},{billingScope:'unknown'},{schemaVersion:'1'},{status:'missing'},
    {status:'pending'},{displayCreditsUsed:'01.00'},{displayCreditsUsed:2},{displayCreditsUsed:'2'},{displayCreditsUsed:'1234567890123.23'}]) {
    assert.equal(validUsage({...settled,...invalid}),false);assert.equal(mergeUsage(settled,{...settled,...invalid}),settled);
  }
  assert.equal(usageLabel({...settled,status:'partial'}),'≥0.00');
  assert.equal(usageLabel({...pending,status:'unavailable'}),'');
});
test('current and historical usage use environment-scoped endpoints and attach to the last eligible reply',async t=>{
  const server=fixture().listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const read=async(path,env)=>{
    const res=await fetch('http://localhost:'+server.address().port+'/api/cloud/v1/'+path,{headers:{'X-Cloud-Environment-Id':env}});
    assert.equal(res.status,200);return JSON.stringify((await res.json()).data);
  };
  const access=cloudAccess(await read('capabilities',''));assert.equal(access.turnCredits,true);
  const detail=new CloudTaskDetail();await detail.load(read,access,'cloud-example',false);
  assert.equal(cloudReplyModel(detail.run,'旧名称'),'均衡（示例模型）');
  assert.equal(cloudReplyModel({selection:{model:{displayName:'目录名'}}},'旧名称'),'旧名称');
  const labels=[],delays=[];let usage;
  await refreshCurrentUsage('cloud-example',detail.run.id,p=>read(p,access.environment),()=>true,u=>{
    usage=mergeUsage(usage,u);labels.push(usageLabel(usage));return usage;
  },async ms=>delays.push(ms),()=>0);
  assert.deepEqual(labels,['统计中','≥1.20','2.35']);assert.deepEqual(delays,[2000,5000]);
  const rows=cloudActivityRows(detail.timeline(),detail.run.id,detail.run.status,[],()=> '');
  assert.equal(usageHosts(rows,detail.run.id).get('r1'),'message/a1');
  const prior=await readPastRuns(read,access,'cloud-second',new Set(['prior']));
  assert.equal(usageLabel(prior[0].turnUsage),'0.00');
});
test('content references, users and thinking-only rows cannot host turn credits',()=>{
  const rows=[{key:'1',message:{role:'assistant',text:'答复'}},{key:'2',message:{role:'user',text:'问题'}},
    {key:'3',message:{runId:'r',role:'assistant',contentRef:{},text:'摘要'}},
    {key:'4',message:{runId:'r',role:'assistant',blocks:[{type:'thinking',text:'思考'}]}},
    {key:'5',message:{runId:'old',role:'assistant',blocks:[{type:'markdown',text:'旧回复'}]}}];
  assert.deepEqual([...usageHosts(rows,'r')],[['r','1'],['old','5']]);
});
test('polling is bounded; losing scope or receiving a foreign run never updates the turn',async()=>{
  let active=true,writes=0,calls=0;
  await refreshCurrentUsage('task','run',async()=>{active=false;return '{}'},()=>active,()=>{writes++},async()=>{},()=>0);
  await refreshCurrentUsage('task','run',async()=>'{"id":"run","taskId":"else"}',()=>true,()=>{writes++},async()=>{},()=>0);
  assert.equal(writes,0);
  const delays=[];
  await refreshCurrentUsage('task','run',async()=>{calls++;throw Error('offline')},()=>true,()=>undefined,async ms=>delays.push(ms),()=>503);
  assert.equal(calls,4);assert.deepEqual(delays,[2000,5000,15000]);
  await refreshCurrentUsage('task','run',async()=>{calls++;throw Error('forbidden')},()=>true,()=>undefined,()=>assert.fail('should not retry'),()=>403);
  assert.equal(calls,5);
});
