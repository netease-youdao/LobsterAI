import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {cloudActivityRows} from '../entry/src/main/ets/model/CloudActivity.ts';
import {CloudTaskDetail,runNotice} from '../entry/src/main/ets/model/CloudTasks.ts';
import {cloudRowSpacing} from '../entry/src/main/ets/model/ConversationMessageSpacing.ts';
import {withCloudPendingInput} from '../entry/src/main/ets/model/CloudPendingInput.ts';
import {usageHosts} from '../entry/src/main/ets/model/CloudCredits.ts';
import {cloudCopyText} from '../entry/src/main/ets/model/Conversation.ts';

const page=readFileSync(new URL('../entry/src/main/ets/components/CloudDetailContent.ets',import.meta.url),'utf8');
const methods=page.slice(page.indexOf('  private spaceTimeline('),page.indexOf('  private toggleGroup('));
const Page=runInNewContext(stripTypeScriptTypes('class Page {\n'+methods+'}\nPage'),{
  cloudRowSpacing,withCloudPendingInput,cloudActivityRows,usageHosts,runNotice,cloudCopyText,
  callTitle:()=>'Tool',cloudReplyModel:()=>'',Set,Map
});
function view(status='running'){
  const p=new Page();
  Object.assign(p,{expandedGroups:[],taskId:'t',detail:new CloudTaskDetail(),pastRuns:new Map(),syncFileNames(){},usages:new Map()});
  p.detail.run={id:'r',status};
  return p;
}
const msg=(id,role,firstSeq)=>({messageId:id,role,text:id,firstSeq,runId:'r'});
const tool=(id,firstSeq)=>({toolCallId:id,firstSeq,runId:'r',name:'read',status:'succeeded'});
const insets=rows=>Array.from(rows,row=>[row.key,row.rowTop,row.rowBottom]);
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
  assert.deepEqual(p.rows.slice(2,5).map(r=>r.indent).join(','),'12,24,24');
  assert.equal(p.rows.at(-1).replyFooter,true);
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
  assert.match(page,/JSON\.stringify\(\[row\.key,row\.rowTop,row\.rowBottom,row\.indent,row\.inlineNotice/);
  assert.match(page,/this\.userMessage\(row\.message!\)\s*\}\.justifyContent\(FlexAlign\.End\)/);
  assert.match(page,/this\.originalAttachments\(message\)\s*\}\.alignItems\(HorizontalAlign\.Start\)\.padding\(\{left:15,right:15,top:10,bottom:10\}\)/);
  assert.match(page,/contentStartOffset\(navigationHeight \+ 12\)\.contentEndOffset\(9\)/);
});
