import {recordingAnalytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fixture} from './fixtures/business-forms.mjs';
import {CloudTaskDetail} from '../entry/src/main/ets/model/CloudTasks.ts';
import {cloudActivityRows} from '../entry/src/main/ets/model/CloudActivity.ts';
import {pendingQuestion,questionStatus,answeredQuestionSummary,cloudAnswer,sendCloudCommand} from '../entry/src/main/ets/model/CloudQuestions.ts';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';

test('answered summaries show a quote or first line and preserve the full prompt',()=>{
  const prompt='是否使用 Seedream 5.5 生成一张 2K PNG 图片？\n本次最多使用 23 积分。\n\n图片描述\nHeadphones';
  const q={status:'answered',prompt};
  for (const lineBreak of ['\n','\r\n']) {
    const original=prompt.replaceAll('\n',lineBreak);
    const row={...q,prompt:original};
    assert.equal(answeredQuestionSummary(row,s=>s),'生成图片 · Seedream 5.5 · 最多 23 积分');
    assert.equal(answeredQuestionSummary(row,s=>interfaceText(s,'en')),'Image generation · Seedream 5.5 · Up to 23 credits');
    assert.equal(row.prompt,original);
  }
  assert.equal(answeredQuestionSummary({...q,prompt:'**Which size?**\nDetails'},s=>s),'Which size?');
});

test('pending state and accepted answers follow run, expiry and input policy',()=>{
  const q={runId:'run',questionId:'q',version:'1',status:'pending',expiresAt:new Date(1000).toISOString(),options:[{id:'b'},{id:'a'}]};
  assert.equal(pendingQuestion(q,'run','waiting_user',999),true);
  assert.equal(pendingQuestion(q,'other','waiting_user',999),false);
  assert.equal(pendingQuestion(q,'run','running',999),false);
  assert.equal(pendingQuestion(q,'run','waiting_user',1000),false);
  assert.equal(questionStatus(q,1000),'问题已过期');
  assert.deepEqual(cloudAnswer(q,' 文本 ',['b','a','a']),{text:'文本',optionIds:['a','b']});
  assert.equal(cloudAnswer(q,' ',[]),undefined);
  assert.equal(cloudAnswer(q,'',['unknown']),undefined);
  assert.equal(cloudAnswer({...q,inputPolicy:{multiple:false}},'',['b','a']),undefined);
  assert.equal(cloudAnswer({...q,inputPolicy:{allowText:false}},'内容',['a']),undefined);
});
test('answer accepted over HTTP, lost receipt recovered by command id without sending another answer',async t=>{
  const server=fixture().listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const access={environment:'sample-cloud',projection:true},detail=new CloudTaskDetail();
  let posts=0,persisted='',lose=true;
  const request=async(path,body)=>{
    if(body) posts++;
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/cloud/v1/'+path,{method:body?'POST':'GET',body,
      headers:{'Content-Type':'application/json','X-Cloud-Environment-Id':access.environment}});
    if(!r.ok) throw Object.assign(Error('HTTP'),{status:r.status});
    if(body && lose){lose=false;throw Error('connection interrupted');}
    return JSON.stringify((await r.json()).data);
  };
  const read=path=>request(path);
  await detail.load(read,access,'cloud-question',false);
  const rows=cloudActivityRows(detail.timeline(),detail.run.id,detail.run.status,[],t=>t.name);
  const q=rows.at(-1).question;
  assert.equal(pendingQuestion(q,detail.run.id,detail.run.status,Date.now()),true);
  const journal={get:()=>persisted,set:async value=>{persisted=value}};
  const intent={task:'cloud-question',question:q.questionId,version:q.version,command:'test-id',answer:cloudAnswer(q,'',['md'])};
  await assert.rejects(sendCloudCommand(intent,journal,request,e=>e.status),/interrupted/);
  assert.equal(JSON.parse(persisted).command,'test-id');
  assert.equal(await sendCloudCommand({...intent,command:'second-id'},journal,request,e=>e.status),true);
  assert.equal(posts,1);assert.equal(persisted,'');
  await detail.load(read,access,'cloud-question',false);
  assert.equal(questionStatus(detail.questions[0],Date.now()),'已回答');
});
test('question history retains its snapshot and restores the expanded page on refresh',async()=>{
  const detail=new CloudTaskDetail(), access={environment:'demo',projection:false};
  const q={runId:'r',questionId:'one',version:'1',status:'answered'};
  let seq='1',wrong=false;
  const read=async path=>JSON.stringify(path.includes('/snapshot') ?
    {task:{id:'t'},snapshotId:'s'+seq,snapshotSeq:seq,messages:{items:[]},questions:{items:[q],beforeCursor:'older'}} :
    {snapshotId:wrong?'wrong':'s'+seq,snapshotSeq:seq,items:[{...q,questionId:'two'}]});
  await detail.load(read,access,'t',false);await detail.load(read,access,'t',true);
  assert.equal(detail.questionCursor,'');assert.equal(detail.questions.length,2);
  seq='2';wrong=true;await assert.rejects(detail.load(read,access,'t',false));assert.equal(detail.sequence,'1');
  wrong=false;await detail.load(read,access,'t',false);
  assert.equal(detail.sequence,'2');assert.deepEqual(detail.questions.map(q=>q.questionId),['one','two']);
});
test('unconfirmed answer reuses the saved payload after lookup returns 404; terminal rejection releases it',async()=>{
  const original={task:'first',question:'q1',command:'id1',version:'1',answer:{text:'first answer'}};
  const next={task:'second',question:'q2',command:'id2',version:'1',answer:{text:'other answer'}};
  let record=JSON.stringify(original);
  const journal={get:()=>record,set:async s=>{record=s}};
  const lookup=async(path,body)=>{
    if (path==='commands/id1') throw Object.assign(Error('not found'),{status:404});
    assert.equal(path,'questions/q1/answer');
    assert.deepEqual(JSON.parse(body),{commandId:'id1',expectedVersion:'1',answer:original.answer});
    return JSON.stringify({taskId:'first',commandId:'id1',kind:'answer',status:'applied'});
  };
  assert.equal(await sendCloudCommand(next,journal,lookup,e=>e.status),false);
  assert.equal(record,'');
  await assert.rejects(sendCloudCommand(next,journal,async()=>{throw Object.assign(Error('expired'),{status:410})},e=>e.status));
  assert.equal(record,'');
});

test('question draft identity is stable on refresh and isolated across tasks, runs and versions',async()=>{
  const {questionDraftKey,toggleAnswerOption}=await import('../entry/src/main/ets/model/CloudQuestions.ts');
  const q={questionId:'q',version:'1',runId:'r'};
  const key=questionDraftKey('a',q);
  assert.equal(questionDraftKey('a',{...q}),key);
  for(const other of [questionDraftKey('b',q),questionDraftKey('a',{...q,runId:'next'}),questionDraftKey('a',{...q,version:'2'}),questionDraftKey('a',undefined)]) assert.notEqual(other,key);
  assert.deepEqual(toggleAnswerOption(['a'],'b',true),['a','b']);
  assert.deepEqual(toggleAnswerOption(['a'],'b',false),['b']);
  assert.deepEqual(toggleAnswerOption(['b'],'b',false),[]);
});

test('delete requires the task version, survives lost receipt and retires the fixture from search',async t=>{
  const server=fixture().listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const access={environment:'sample-cloud',projection:true},detail=new CloudTaskDetail();
  let sends=0,lose=true,saved='';
  const journal={get:()=>saved,set:async raw=>{saved=raw}};
  const request=async(path,body)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/cloud/v1/'+path,{method:body?'POST':'GET',body,
      headers:{'X-Cloud-Environment-Id':access.environment}});
    if (!res.ok) throw Object.assign(Error('HTTP '+res.status),{status:res.status});
    if (body) {sends++;if(lose){lose=false;throw Error('response lost');}}
    return JSON.stringify((await res.json()).data);
  };
  const retired=[];
  const run=intent=>sendCloudCommand(intent,journal,request,e=>e.status,id=>retired.push(id));
  const active=new CloudTaskDetail();
  await active.load(path=>request(path),access,'cloud-second',false);assert.equal(active.deletionVersion('cloud-second'),'');
  await detail.load(path=>request(path),access,'cloud-example',false);
  const intent={kind:'delete',task:'cloud-example',command:'fixture-delete',version:detail.deletionVersion('cloud-example')};
  assert.equal(intent.version,'1');assert.equal(detail.deletionVersion('other'),'');
  await assert.rejects(run({...intent,version:'2'}),/409/);assert.equal(saved,'');
  await assert.rejects(run(intent),/response lost/);assert.equal(JSON.parse(saved).command,intent.command);
  assert.deepEqual(retired,[]);
  assert.equal(await run({...intent,task:'cloud-second'}),false);
  assert.deepEqual(retired,['cloud-example']);assert.equal(sends,1);assert.equal(saved,'');
  assert.deepEqual(JSON.parse(await request('task-activity')).items,[]);
  await assert.rejects(request('tasks/cloud-example/snapshot'),/404/);
});

test('stopping a run uses the run version and recovers the accepted command after disconnect',async t=>{
  const server=fixture().listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const access={environment:'sample-cloud',projection:true},detail=new CloudTaskDetail();
  let saved='',writes=0;
  const journal={get:()=>saved,set:async value=>{saved=value}};
  const request=async(path,body)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/cloud/v1/'+path,{method:body?'POST':'GET',body,
      headers:{'X-Cloud-Environment-Id':access.environment}});
    if(!res.ok) throw Object.assign(Error('HTTP '+res.status),{status:res.status});
    if(body && ++writes===1) throw Error('disconnected');
    return JSON.stringify((await res.json()).data);
  };
  await detail.load(path=>request(path),access,'cloud-second',false);
  const intent={kind:'cancel',command:'stop-once',task:'cloud-second',run:detail.run.id,version:detail.run.version};
  await assert.rejects(sendCloudCommand(intent,journal,request,e=>e.status),/disconnected/);
  await assert.rejects(sendCloudCommand(intent,journal,async path=>JSON.stringify({...JSON.parse(await request(path)),runId:'other'}),e=>e.status),/回执/);
  assert.ok(saved);
  assert.equal(await sendCloudCommand(intent,journal,request,e=>e.status),true);
  assert.equal(writes,1);
  await detail.load(path=>request(path),access,'cloud-second',false);
  assert.equal(detail.run.status,'cancelling');
});

test('cloud command tracking records only the confirmed outcome and never the answer or raw failure',async()=>{
  const analytics=recordingAnalytics();
  const intent={task:'t',question:'q',version:'1',command:'a',answer:{text:'private answer'}};
  const journal={get:()=>'',set:async()=>{}};
  const dispatch=request=>sendCloudCommand(intent,journal,request,e=>e.status,undefined,
    analytics.begin('conversation_action',{operation:'answer',page:'cloud_conversation'}));
  const raw={taskId:'t',kind:'answer',commandId:'a',status:'applied'};
  assert.equal(await dispatch(async()=>JSON.stringify(raw)),true);
  await assert.rejects(dispatch(async()=>JSON.stringify({...raw,commandId:'b'})),/回执/);
  for(const status of [422,503]) {
    await assert.rejects(dispatch(async()=>{throw Object.assign(Error('raw failure'),{status});}),/raw failure/);
  }
  const events=analytics.events.filter(e=>e.action==='conversation_action');
  assert.deepEqual(events.filter(e=>e.fields.stage==='end').map(e=>e.fields.outcome),['applied','failed','rejected','unconfirmed']);
  assert.equal(events.length,8);
  assert.doesNotMatch(JSON.stringify(events),/private answer|raw failure/);
});
