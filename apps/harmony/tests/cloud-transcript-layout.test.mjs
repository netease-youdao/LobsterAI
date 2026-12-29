import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {cloudActivityRows} from '../entry/src/main/ets/model/CloudActivity.ts';
import {CloudTaskDetail,cloudToolDetails,cloudToolRef,cloudToolStatus,runNotice} from '../entry/src/main/ets/model/CloudTasks.ts';
import {cloudRowSpacing} from '../entry/src/main/ets/model/ConversationMessageSpacing.ts';
import {withCloudPendingInput} from '../entry/src/main/ets/model/CloudPendingInput.ts';
import {usageHosts,usageLabel} from '../entry/src/main/ets/model/CloudCredits.ts';
import {cloudCopyText} from '../entry/src/main/ets/model/Conversation.ts';
import {cloudShareRows} from '../entry/src/main/ets/model/CloudShare.ts';
import {selectedFor} from '../entry/src/main/ets/model/ConversationShare.ts';

const page=readFileSync(new URL('../entry/src/main/ets/components/CloudDetailContent.ets',import.meta.url),'utf8');
const methods=page.slice(page.indexOf('  private spaceTimeline('),page.indexOf('  @Builder\n  activityStep('))+
  page.slice(page.indexOf('  private toolRunStatus('),page.indexOf('  private async readMessage('));
const Page=runInNewContext(stripTypeScriptTypes('class Page {\n'+methods+'}\nPage'),{
  cloudRowSpacing,withCloudPendingInput,cloudActivityRows,usageHosts,usageLabel,runNotice,cloudCopyText,
  cloudToolDetails,cloudToolRef,cloudToolStatus,playTapFeedback(){},callTitle:()=>'Tool',cloudReplyModel:()=>'',Set,Map
});
function view(status='running'){
  const p=new Page();
  Object.assign(p,{expandedGroups:[],expandedTools:[],tr:s=>s,taskId:'t',detail:new CloudTaskDetail(),pastRuns:new Map(),syncFileNames(){},usages:new Map()});
  p.detail.run={id:'r',status};
  return p;
}
const msg=(id,role,firstSeq)=>({messageId:id,role,text:id,firstSeq,runId:'r'});
const tool=(id,firstSeq)=>({toolCallId:id,firstSeq,runId:'r',name:'read',status:'succeeded'});
const insets=rows=>Array.from(rows,row=>[row.key,row.rowTop,row.rowBottom]);
test('compact spacing only joins an answered question to the preceding tool in its run',()=>{
  const p=view();
  p.detail.tools=[tool('1','1')];
  const q={questionId:'q',runId:'r',version:'1',firstSeq:'3',status:'answered'};
  p.detail.questions=[q];
  p.updateRows();
  assert.deepEqual(insets(p.rows).slice(0,2),[['tool/1',10,4],['question/q',0,0]]);
  p.detail.run.status='succeeded';
  p.updateRows();
  assert.deepEqual(insets(p.rows),[['tool/1',10,4],['question/q',0,10]]);
  for (const other of [{...q,status:'pending'},{...q,status:'expired'},{...q,status:'cancelled'},{...q,runId:'other'}]) {
    p.detail.questions=[other];
    p.updateRows();
    assert.deepEqual(insets(p.rows),[['tool/1',10,22],['question/q',10,10]]);
  }
  p.detail.questions=[q];
  p.detail.messages=[msg('reply','assistant','2')];
  p.updateRows();
  assert.deepEqual(insets(p.rows).slice(-2),[['message/reply',2,22],['question/q',10,10]]);
});
test('cloud page treats a folded process as one padded section when expanded or collapsed',()=>{
  const p=view('succeeded');
  p.detail.messages=[msg('u','user','1'),msg('final','assistant','4')];
  p.detail.tools=[tool('1','2'),tool('2','3')];
  p.updateRows();
  assert.deepEqual(insets(p.rows),[['message/u',18,14],['process/activity/tool/1',10,0],['message/final',2,22]]);
  p.expandedGroups=['process/activity/tool/1','activity/tool/1'];
  p.updateRows();
  assert.deepEqual(insets(p.rows),[['message/u',18,14],['process/activity/tool/1',10,0],
    ['activity/tool/1',0,0],['tool/1',0,0],['tool/2',0,0],['message/final',2,22]]);
  assert.equal(p.rows[2].activityTool,'read');
  assert.ok(p.rows.every(row=>!row.indent));
  assert.equal(p.rows.at(-1).replyFooter,true);
});
test('progress after the last tool folds and only the final reply has actions and shares with the question',()=>{
  const p=view();
  p.detail.messages=[msg('q','user','1'),msg('progress','assistant','3'),
    {...msg('answer','assistant','4'),text:'',blocks:[{type:'markdown',text:'A CSV file.'},{type:'markdown',text:'Three rows.'}]}];
  p.detail.tools=[tool('read','2')];
  p.updateRows();
  assert.deepEqual(Array.from(p.rows,row=>row.key),['message/q','tool/read','message/progress','message/answer']);
  p.detail.run.status='succeeded';
  p.updateRows();
  assert.deepEqual(Array.from(p.rows,row=>row.key),['message/q','process/activity/tool/read','message/answer']);
  p.toggleGroup(p.rows[1].key);
  const progress=p.rows.find(row=>row.key==='message/progress');
  assert.equal(progress.sectionKind,'process');
  assert.deepEqual(Array.from(p.rows.filter(row=>row.replyFooter || row.shareable),row=>row.key),['message/answer']);
  const rows=cloudShareRows(p.detail.timeline(),new Map(),p.detail.run,p.pastRuns);
  assert.deepEqual(rows.map(row=>row.id),['q','answer']);
  assert.equal(rows[1].blocks[0].text,'A CSV file.\nThree rows.');
  assert.deepEqual(selectedFor(rows,'answer'),['q','answer']);
});
test('cloud thought notices and tools share one group in execution order above the answer',()=>{
  const p=view('succeeded');
  const thought=id=>({messageId:id,role:'assistant',firstSeq:id,runId:'r',
    blocks:[{type:'thinking',blockId:id,displayKind:'activity',text:'模型思考'}]});
  p.detail.messages=[msg('u','user','1'),thought('2'),thought('4'),thought('6'),msg('final','assistant','7')];
  p.detail.tools=['3','5'].map(id=>({...tool(id,id),name:'cloud_generate_image'}));
  p.updateRows();
  p.toggleGroup(p.rows[1].key);
  assert.equal(p.rows[2].header,'调用了 2 次工具');
  assert.equal(p.rows[2].activityTool,'cloud_generate_image');
  p.toggleGroup(p.rows[2].key);
  assert.deepEqual(Array.from(p.rows.slice(3,8),row=>row.notice ? row.thought : row.tool.toolCallId),
    ['模型思考','3','模型思考','5','模型思考']);
  assert.ok(p.rows.slice(2,8).every(row=>row.sectionKey===p.rows[1].key && !row.indent));
  assert.equal(p.rows[8].key,'message/final');
  assert.equal(p.rows[9].imageRun,'r');
  const first=p.rows[4].tool, second=p.rows[6].tool;
  assert.equal(p.toolDetails(first),'已完成');
  p.toggleTool(first);
  assert.deepEqual(Array.from(p.expandedTools),['3']);
  p.toggleTool(second);
  p.toggleTool(first);
  assert.deepEqual(Array.from(p.expandedTools),['5']);
  p.toggleGroup(p.rows[2].key);
  assert.equal(p.rows[3].key,'message/final');
});
test('status-only calls can expand without replacing provided details or loading referenced text early',()=>{
  const p=view('succeeded');
  const call={...tool('1','3'),summary:'Tool completed'};
  assert.equal(p.toolDetails(call),'已完成');
  assert.equal(p.toolDetails({...call,status:'running'}),'任务已结束，工具结果未确认');
  assert.equal(p.toolDetails({...call,outcome:'unknown'}),'结果待核对');
  assert.equal(p.toolDetails({...call,inputSummary:'  input',outputSummary:'output\n'}),'  input\noutput\n');
  assert.equal(p.hasDetails({toolCallId:'2',blocks:[{type:'tool_output',contentRef:{}}]}),true);
  assert.equal(p.hasDetails({toolCallId:'3'}),false);
});
test('failed turns keep their own run IDs and credits when the next reply arrives',()=>{
  const p=view('failed');
  p.access={turnCredits:true};
  p.detail.messages=[{...msg('previous','user','1'),runId:'old'},msg('current','user','2')];
  p.pastRuns.set('old',{id:'old',status:'failed',attemptId:'attempt-1',error:{code:'ERR',message:'failed'}});
  const usage={schemaVersion:1,source:'cloud_ledger',billingScope:'personal',status:'partial'};
  p.usages.set('old',{...usage,displayCreditsUsed:'1.20'});
  p.usages.set('r',{...usage,displayCreditsUsed:'2.76'});
  p.updateRows();
  const notices=()=>Array.from(p.rows.filter(row=>row.noticeRun),row=>[row.noticeRun.runId,row.credits]);
  assert.deepEqual(notices(),[['old','≥1.20'],['r','≥2.76']]);
  assert.equal(p.rows.find(row=>row.historical).noticeRun.diagnostics,'ERR\nt\nold\nattempt-1');
  assert.ok(p.rows.every(row=>!row.replyFooter));
  p.detail.run.status='succeeded';
  p.detail.messages.push(msg('reply','assistant','3'));
  p.updateRows();
  assert.deepEqual(notices(),[['old','≥1.20']]);
  assert.equal(p.rows.at(-1).credits,'≥2.76');
  assert.equal(p.rows.at(-1).replyFooter,true);
  assert.equal(p.rows.at(-1).shareable,true);
});
test('live status sits below the last response and moves to its own row after a question',()=>{
  const p=view();
  p.detail.messages=[msg('u','user','1'),msg('reply','assistant','3')];
  p.detail.tools=[tool('1','2')];
  p.updateRows();
  assert.deepEqual(insets(p.rows),[['message/u',18,14],['tool/1',10,0],['message/reply',8,22]]);
  assert.ok(p.rows.at(-1).inlineNotice);assert.equal(p.rows.at(-1).replyFooter,undefined);
  p.detail.questions=[{questionId:'q',firstSeq:'4',prompt:'?',runId:'r',status:'pending',version:'1'}];
  p.updateRows();
  assert.deepEqual(insets(p.rows).slice(-3),[['message/reply',8,22],['question/q',10,10],['current-run/r',undefined,undefined]]);
  assert.ok(p.rows.at(-1).noticeRun); assert.ok(p.rows.every(r=>!r.inlineNotice));
});
test('the rendered cloud list binds computed row insets, invalidates changed boundaries, and keeps attachments in the user bubble',()=>{
  assert.match(page,/List\(\{scroller:this\.scroller\}\)/);
  assert.match(page,/top:row\.rowTop \?\? ConversationMessageSpacing\.defaultTop,bottom:row\.rowBottom \?\? ConversationMessageSpacing\.defaultBottom/);
  assert.match(page,/JSON\.stringify\(\[row\.key,row\.rowTop,row\.rowBottom,row\.activityTool,row\.inlineNotice/);
  assert.match(page,/this\.userMessage\(row\.message!\)\s*\}\.justifyContent\(FlexAlign\.End\)/);
  assert.match(page,/this\.originalAttachments\(message\)\s*\}\.alignItems\(HorizontalAlign\.Start\)\.padding\(\{left:15,right:15,top:10,bottom:10\}\)/);
  assert.match(page,/contentStartOffset\(navigationHeight \+ 12\)\.contentEndOffset\(9\)/);
});
