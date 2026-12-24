import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cloudActivityRows} from '../entry/src/main/ets/model/CloudActivity.ts';

const message=(id,role,text,blocks=[],runId='r',time)=>({key:'message/'+id,message:{messageId:id,role,text,blocks,runId,createdAt:time}});
const tool=(id,name='read',status='succeeded',extra={})=>({key:'tool/'+id,tool:{toolCallId:id,name,status,runId:'r',...extra}});
const project=(list,status,expanded=[])=>cloudActivityRows(list,'r',status,expanded,t=>t.name);
test('completed turn folds intermediate replies, leaves final answer visible and groups unique work',()=>{
  const items=[message('u','user','问题',[],undefined,'2026-12-09T00:00:00Z'),message('p','assistant','正在查看'),tool('a'),
    tool('b','bash'),message('f','assistant','答复',[],'r','2026-12-09T00:01:02Z')];
  const rows=project(items,'succeeded');
  assert.deepEqual(rows.map(r=>r.key),['message/u','process/message/p','message/f']);
  assert.equal(rows[1].header,'耗时 1分钟 2秒');
  const opened=project(items,'succeeded',[rows[1].key]);
  assert.equal(opened[3].header,'运行了 1 个命令、读取了 1 个文件');
  assert.deepEqual(project(items,'succeeded',[rows[1].key,opened[3].key]).map(r=>r.key),
    ['message/u',rows[1].key,'message/p',opened[3].key,'tool/a','tool/b','message/f']);
});
test('only adjacent matching thinking notices collapse within a run', () => {
  const notice = {type:'thinking', displayKind:'activity', text:'模型思考'};
  const thought = {type:'thinking', text:'分析'};
  const items = [
    message('a','assistant','',[notice,notice]),
    message('b','assistant','',[{...notice,text:' 模型思考 '},notice]),
    tool('read'),
    message('c','assistant','生成中',[notice,thought,thought,notice,{...notice,text:'检索素材'},notice]),
    message('d','assistant','',[notice]),
    message('e','assistant','',[notice],'next')
  ];
  assert.deepEqual(project(items,'running').map(row => row.key), [
    'message/a/thinking/0','tool/read','message/c/thinking/0','message/c/thinking/1',
    'message/c/thinking/2','message/c/thinking/3','message/c/thinking/4','message/c/thinking/5',
    'message/c','message/d/thinking/0','message/e/thinking/0'
  ]);
  const live = project(items.slice(0,2),'running');
  assert.equal(live.length,1);
  assert.equal(live[0].active,true);
});
test('live window retains pending approvals and adjacent thought; transient updates only show at tail',()=>{
  const items=[tool('approval','exec','waiting_approval'),tool('old'),tool('old2'),message('thinking','assistant','',[
    {type:'thinking',displayKind:'activity',text:'活动'},{type:'thinking',displayKind:'summary',text:'摘要'}]),
    ...Array.from({length:5},(_,i)=>tool(String(i))),tool('todo','update_plan','running')];
  const rows=project(items,'running');
  assert.equal(rows[0].header,'显示更早的 2 步');
  assert.deepEqual(rows.slice(1).map(r=>r.key),['tool/approval','message/thinking/thinking/0','tool/0','tool/1','tool/2','tool/3','tool/4','tool/todo']);
  const again=project(items,'running',[rows[0].key]);
  assert.deepEqual(again[0].earlier.map(r=>r.key),['tool/old','tool/old2']);
  assert.equal(again.find(r=>r.thought)?.thought,'摘要');
});
test('run changes isolate process folding and waiting for a user does not mark a finished thought active',()=>{
  const items=[tool('old','read','succeeded',{runId:'prior'}),message('last','assistant','旧回复',[],'prior'),
    message('new','assistant','',[{type:'thinking',text:'等待'}])];
  const rows=project(items,'waiting_user');
  assert.deepEqual(rows.map(r=>r.key),['process/activity/tool/old','message/last','message/new/thinking/0']);
  assert.equal(!!rows[2].active,false);
  assert.equal(project(items,'running')[2].active,true);
});
test('search fixture opens an active report with earlier steps and a running file read',async t=>{
  const {fixture}=await import('./fixtures/business-forms.mjs');
  const {CloudTaskDetail}=await import('../entry/src/main/ets/model/CloudTasks.ts');
  const server=fixture().listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
  const detail=new CloudTaskDetail();
  await detail.load(async(path,env)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/cloud/v1/'+path,{headers:{'X-Cloud-Environment-Id':env}});
    assert.equal(response.status,200);return JSON.stringify((await response.json()).data);
  },{environment:'sample-cloud',projection:true},'cloud-second',false);
  const render=expanded=>cloudActivityRows(detail.timeline(),detail.run.id,detail.run.status,expanded,t=>t.name);
  const rows=render([]);
  assert.equal(rows[1].header,'显示更早的 2 步');assert.equal(rows.at(-1).tool.status,'running');
  assert.equal(render([rows[1].key])[1].earlier[0].thought,'逐份读取材料并核对来源。');
});
