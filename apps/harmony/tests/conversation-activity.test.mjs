import test from 'node:test';
import assert from 'node:assert/strict';
import {conversationActivity} from '../entry/src/main/ets/model/ConversationActivity.ts';

const base={id:'s',title:'任务',deviceName:'开发电脑',runStatus:'running',runId:'2',messages:[
  {role:'assistant',runId:'1',status:'streaming',blocks:[{type:'tool_input',toolCallId:'old'}]},
  {role:'user'}, {role:'assistant',runId:'2',status:'streaming',blocks:[{type:'thinking'}]}],
  tools:[{toolCallId:'old',runId:'1',status:'waiting_approval'}]};
test('header reflects only the current turn and its live tools',()=>{
  assert.equal(conversationActivity(base,false).label,'思考中…');
  const text={...base,messages:[...base.messages,{role:'assistant',runId:'2',status:'streaming',blocks:[{type:'text'}]}]};
  assert.equal(conversationActivity(text,false).label,'正在回复');
  assert.equal(conversationActivity({...text,tools:[{toolCallId:'new',runId:'2',status:'running'}]},false).label,'执行中…');
  assert.equal(conversationActivity({...text,tools:[{toolCallId:'new',runId:'2',status:'waiting_user'}]},false).label,'待回答');
  assert.equal(conversationActivity(text,true).label,'等待同步或确认');
});
test('terminal states supersede leftover streaming messages',()=>{
  for(const [runStatus,label] of Object.entries({cancelled:'开发电脑',succeeded:'开发电脑',failed:'执行失败',interrupted:'已中断'})) {
    assert.deepEqual(conversationActivity({...base,runStatus},true).label,label);
  }
});

test('completion highlight follows only the observed session and run',async()=>{
  const {ConversationCompletion}=await import('../entry/src/main/ets/model/ConversationActivity.ts');
  const tracker=new ConversationCompletion();
  function update(id,runId,runStatus) {
    const session={...base,id,runId,runStatus};
    return tracker.update(session,conversationActivity(session,false),false);
  }
  assert.equal(update('a','1','succeeded'),false);
  assert.equal(update('a','2','running'),false);
  assert.equal(update('b','2','succeeded'),false);
  assert.equal(update('b','3','running'),false);
  assert.equal(update('b','4','succeeded'),false);
  assert.equal(update('b','5','waiting_approval'),false);
  assert.equal(update('b','5','succeeded'),true);
  assert.equal(update('b','5','succeeded'),false);
});

test('executing header uses the latest running tool in the current run',async()=>{
  const {callTitle}=await import('../entry/src/main/ets/model/ToolCalls.ts');
  const blocks=[{type:'tool_input',toolCallId:'read',text:'{"path":"/tmp/example.pdf"}'}];
  const session={...base,messages:[{role:'user'},{role:'assistant',blocks}],tools:[
    {toolCallId:'shell',runId:'2',status:'running',name:'bash'},
    {toolCallId:'read',status:'running',name:'ReadFile'},
    {toolCallId:'old',runId:'1',status:'running',name:'write'}]};
  assert.equal(callTitle(conversationActivity(session,false).runningTool),'正在读取 example.pdf');
  assert.equal(conversationActivity({...session,runId:undefined,messages:[
    {role:'assistant',runId:'1',status:'streaming',blocks}],tools:[]},false).runningTool,undefined);
  assert.equal(conversationActivity({...session,runId:undefined,runStatus:undefined,messages:[
    {role:'assistant',runId:'1',status:'streaming',blocks}]},false).moving,false);
});
