import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudTaskDetail} from '../entry/src/main/ets/model/CloudTasks.ts';
import {withCloudPendingInput} from '../entry/src/main/ets/model/CloudPendingInput.ts';
import {resolveFollowTurn,textTurn} from '../entry/src/main/ets/model/CloudFollowTurn.ts';

const message = (messageId,role,runId,text,firstSeq) => ({messageId,role,runId,text,firstSeq,revision:'1'});
const keys = timeline => timeline.map(r=>r.key);

test('home seed is visible on an empty snapshot, including an attachment-only submission',()=>{
  const attachments = [{id:'a',label:'result.pdf',uri:'file://example',image:false}];
  const timeline = withCloudPendingInput([],{requestId:'home',afterSeq:'0',text:'',attachments});
  assert.deepEqual(timeline[0].message.attachments,attachments);
  assert.equal(timeline[0].message.role,'user');
});

test('follow-up displays before a faster assistant, reconciles its receipt, and survives an empty user payload',async()=>{
  const detail=new CloudTaskDetail(), pending={requestId:'req',afterSeq:'10',text:'repeat',attachments:[]};
  detail.messages=[message('previous','user','old','repeat','1'),message('first-reply','assistant','old','reply','2')];
  const rows = () => withCloudPendingInput(detail.timeline(),pending);
  assert.deepEqual(keys(rows()),['message/previous','message/first-reply','pending-input/req']);
  detail.messages.push(message('next-reply','assistant','new','quick response','11'));
  assert.deepEqual(keys(rows()).slice(-2),['pending-input/req','message/next-reply']);
  const receipt={requestId:'req',task:{id:'task'},run:{id:'new'},inputMessageId:'posted'};
  await resolveFollowTurn(textTurn('task','1','repeat','req'),{get:()=>'',set:async()=>{}},async()=>JSON.stringify(receipt),()=>false,
    (task,run,messageId)=>{ assert.equal(task,'task');pending.runId=run;pending.messageId=messageId; });
  detail.messages.push(message('posted','user','new','','12'));
  assert.deepEqual(keys(rows()).slice(-2),['message/posted','message/next-reply']);
  assert.equal(rows().at(-2).message.text,'repeat');
  detail.messages.at(-1).text='repeat';
  const authoritative=detail.timeline();
  assert.equal(withCloudPendingInput(authoritative,pending),authoritative);
  assert.deepEqual(keys(rows()).slice(-2),['message/posted','message/next-reply']);
});

test('an input echo arriving before the receipt suppresses only a matching new message',()=>{
  const detail=new CloudTaskDetail(), pending={requestId:'req',afterSeq:'20',text:'repeat',attachments:[]};
  detail.messages=[message('history','user','r0','repeat','12'),message('other','user','r1','different','21')];
  assert.ok(keys(withCloudPendingInput(detail.timeline(),pending)).includes('pending-input/req'));
  detail.messages.push(message('echo','user','r2','repeat','22'));
  const timeline=detail.timeline();
  assert.equal(withCloudPendingInput(timeline,pending),timeline);
});

test('late projection of the first input precedes tools without moving later questions from the same run',()=>{
  const detail=new CloudTaskDetail();
  detail.messages=[message('a','assistant','r','answer','7'),message('u1','user','r','input','9'),message('u2','user','r','clarification','10')];
  detail.tools=[{toolCallId:'t',firstSeq:'6',runId:'r'}];
  assert.deepEqual(keys(detail.timeline()),['message/u1','tool/t','message/a','message/u2']);
});
