import {approvalDetails,shownPreview} from '../entry/src/main/ets/model/ApprovalDetails.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {decisionAllowed,decisionBody,decisionProjection,validAnswer,readDecisions} from '../entry/src/main/ets/model/RemoteDecisions.ts';
const now=Date.parse('2026-12-09T11:30:00Z');
const caps={enabled:true,features:{sessionControl:true,remoteApproval:true},capabilities:['approval_dual_control_v1','question_response_v1','partial_read_view_v1'],projectionVersions:[5]};
const device={deviceId:'d',connectionStatus:'online',remoteEnabled:true,capabilities:['approval.respond','approval_dual_control_v1','question_response_v1'],grant:{status:'active',permissions:['sessions:control']}};
const view={session:'s',device:'d',run:'run',status:'waiting_user',ready:true,serverTime:now};
const base={status:'pending',runId:'run',operationDigest:'a'.repeat(64),remoteAllowed:true,requiresLocalAction:false,expiresAt:new Date(now+12000).toISOString()};
const approval={...base,approvalId:'a',approvalVersion:'3',resolution:{phase:'idle',confirmedDecision:null,confirmedAt:null,source:null}};
const item={questionId:'q',question:'选择',isOther:true,multiSelect:true,options:[{label:'A'},{label:'B'}]};
const question={...base,questionId:'Q',questionVersion:'9',resolution:{phase:'idle'},questions:[item],allowCancel:true};
test('approvals require complete evidence, grants, matching run, usable time and untruncated context',()=>{
  assert.ok(decisionAllowed(approval,view,caps,device,now));
  for(const change of [{summaryTruncated:true},{remoteAllowed:false},{requiresLocalAction:true},{runId:'other'},{resolution:{phase:'idle'}},{expiresAt:new Date(now).toISOString()}])
    assert.equal(decisionAllowed({...approval,...change},view,caps,device,now),false);
  assert.ok(!decisionAllowed(approval,{...view,ready:false},caps,device,now));
  assert.ok(!decisionAllowed(approval,view,caps,{...device,grant:{status:'active',permissions:[]}},now));
  assert.deepEqual(JSON.parse(decisionBody('c',approval,view,'deny',{},now)).payload,
    {runId:'run',approvalId:'a',approvalVersion:'3',operationDigest:approval.operationDigest,decision:'deny'});
});
test('questions constrain answer keys, number of choices, duplicates, free text and UTF-8 size',()=>{
  assert.ok(decisionAllowed(question,view,caps,device,now));
  assert.ok(!decisionAllowed(question,{...view,status:'interrupted'},caps,device,now));
  assert.ok(validAnswer(item,['A','例外']));
  for(const bad of [[],['A','A'],['例外','第二个'],['字'.repeat(1334)]]) assert.ok(!validAnswer(item,bad));
  assert.ok(!validAnswer({...item,isOther:false},['例外']));
  assert.ok(!validAnswer({...item,multiSelect:false},['A','B']));
  assert.ok(validAnswer({...item,allowSkip:true},[]));
  assert.throws(()=>decisionBody('c',question,view,'answer',{wrong:['A']},now));
  assert.throws(()=>decisionBody('c',{...question,allowCancel:false},view,'cancel',{},now));
  const cmd=JSON.parse(decisionBody('c',question,view,'answer',{q:['A','B']},now));
  assert.equal(cmd.expiresAt,question.expiresAt);assert.deepEqual(cmd.payload.answers,{q:['A','B']});
});
const page={viewVersion:'1',displayState:'complete',readerGeneration:'0',activeSnapshotVersion:'3',controlCheckpointVersion:'8',identity:{sessionId:'s',deviceId:'d'},session:{sessionId:'s',deviceId:'d',run:{runId:'run',status:'waiting_user'}},sessionState:'complete',
  readSeq:'100',serverTime:new Date(now).toISOString(),control:{state:'ready'},decisions:{state:'complete',questions:[question],approvals:[]}};
test('decisions paginate within one session and read sequence; partial pages cannot enable actions',async()=>{
  const calls=[];
  const v=await readDecisions(async path=>{
    calls.push(path);
    return JSON.stringify(calls.length===1?{...page,decisions:{...page.decisions,approvalsNextCursor:'a/b'}}:
      {...page,decisions:{...page.decisions,approvals:[approval]}});
  },caps,'s','d');
  assert.equal(v.rows.length,2);assert.equal(v.rows[0].questionId,'Q');assert.ok(calls[1].endsWith('approvalsCursor=a%2Fb'));
  assert.equal((await readDecisions(async()=>JSON.stringify({...page,control:{state:'reconciling'}}),caps,'s','d')).ready,false);
  await assert.rejects(readDecisions(async()=>JSON.stringify(page),caps,'other','d'),/身份/);
  await assert.rejects(readDecisions(async p=>JSON.stringify({...page,readSeq:p.includes('Cursor')?'101':'100',decisions:{...page.decisions,questionsNextCursor:'q'}}),caps,'s','d'),/已更新/);
});
test('v4 legacy snapshot can expose approvals with pagination and uses the server clock',async()=>{
  const legacy={...caps,projectionVersions:[4],capabilities:['reply_content_v1','approval_dual_control_v1']};
  assert.equal(decisionProjection(legacy),4);
  const v=await readDecisions(async p=>JSON.stringify(p.includes('snapshot')?{session:page.session,snapshotSeq:'100',serverTime:page.serverTime,pendingApprovals:[],approvalsNextCursor:'next'}:{items:[approval]}),legacy,'s','d');
  assert.ok(decisionAllowed(v.rows[0],v,legacy,device,now));assert.equal(v.serverTime,now);
});
test('workspace temp write previews allow only desktop-authorized decisions',()=>{
  const target='C:\\Users\\demo\\project\\.dsh-temp\\pomodoro-qa\\cdp-smoke.cjs';
  const preview='// timer smoke test\n'.repeat(180)+'…（共 12000 字符，完整内容请在电脑查看）';
  const summary='仅本次允许放宽沙箱限制，创建或覆盖以下文件。\n'+target+'\n\n'+preview;
  const write={...approval,title:'确认写入文件',summary,summaryTruncated:false};
  const card=approvalDetails(write.title,write.summary);
  assert.equal(card.sandboxNote,true);
  assert.equal(card.target,target);
  assert.equal(card.preview,preview);
  const waiting={...view,status:'waiting_approval',rows:[write]};
  assert.ok(decisionAllowed(write,waiting,caps,device,now));
  for (const decision of ['approve','deny']) {
    const command=JSON.parse(decisionBody('c',write,waiting,decision,{},now));
    assert.equal(command.payload.decision,decision);
    assert.equal(command.payload.operationDigest,write.operationDigest);
  }
  for (const change of [{summaryTruncated:true},{remoteAllowed:false},{requiresLocalAction:true}]) {
    assert.equal(decisionAllowed({...write,...change},waiting,caps,device,now),false);
  }
});
test('native approval details retain paths and preview, including collapsed and expanded changes',async()=>{
  const patch=Array.from({length:9},(_,i)=>'+'+i).join('\n');
  const d=approvalDetails('审批','仅本次允许修改以下文件。\r\n项目说明.md\r\n\r\n'+patch);
  assert.equal(d.title,'确认修改文件');assert.equal(d.target,'项目说明.md');assert.ok(d.diff);
  assert.equal(shownPreview(d.preview,false).split('\n').length,6);assert.equal(shownPreview(d.preview,true),patch);
  assert.equal(approvalDetails('审批','未知格式\n原始信息').text,'未知格式\n原始信息');
});
test('older runs and terminal runs do not reopen pending cards',async()=>{
  for(const run of [{runId:'other',status:'running'},{runId:'run',status:'cancelled'}]){
    const v=await readDecisions(async()=>JSON.stringify({...page,session:{...page.session,run}}),caps,'s','d');
    assert.deepEqual(v.rows,[]);
  }
});
test('media confirmation separates video specs, cost and the entire generation prompt',async()=>{
  const {mediaQuestion}=await import('../entry/src/main/ets/model/RemoteDecisions.ts');
  const q={...item,questionId:'media_confirm_video',question:'预计 30 积分\n\n模型：M\n时长：十秒\n\n视频说明\n\n生成描述：第一段\n\n第二段'};
  assert.deepEqual(mediaQuestion([q]),{video:true,text:'视频说明',cost:'预计 30 积分',specs:['模型：M','时长：十秒'],prompt:'第一段\n\n第二段'});
  assert.equal(mediaQuestion([item]),undefined);
  assert.equal(mediaQuestion([q,q]),undefined);
});
test('final confirmation refuses changed text, scope, expiry, evidence or permission before creating a command',async()=>{
  const {confirmedDecisionBody}=await import('../entry/src/main/ets/model/RemoteDecisions.ts');
  const fresh={...view,rows:[approval]};
  const submit=(v,dev=device,run='run',ready=true)=>confirmedDecisionBody('c',approval,v,caps,dev,run,ready,'approve',{});
  assert.equal(JSON.parse(submit(fresh)).type,'approval_response');
  assert.throws(()=>submit({...fresh,rows:[{...approval,summary:'changed'}]}));
  assert.throws(()=>submit({...fresh,rows:[{...approval,approvalVersion:'4'}]}));
  assert.throws(()=>submit({...fresh,serverTime:Date.parse(approval.expiresAt)}));
  assert.throws(()=>submit(fresh,device,'other'));
  assert.throws(()=>submit(fresh,{...device,grant:{status:'revoked',permissions:[]}}));
  assert.throws(()=>submit(fresh,device,'run',false));
});

test('a decision cursor cannot cross a snapshot or checkpoint change at the same read sequence',async()=>{
  for (const field of ['readerGeneration','activeSnapshotVersion','controlCheckpointVersion']) {
    await assert.rejects(readDecisions(async path=>JSON.stringify(path.includes('Cursor') ? {...page,[field]:'99'} :
      {...page,decisions:{...page.decisions,questionsNextCursor:'next'}}),caps,'s','d'),/已更新/);
  }
});

test('unsupported read-view pagination restarts decisions from the legacy baseline',async()=>{
  const {SettingsRejected}=await import('../entry/src/main/ets/model/AgentSettings.ts');
  const paths=[];
  const result=await readDecisions(async path=>{
    paths.push(path);
    if(path.includes('questionsCursor')) throw new SettingsRejected('UNSUPPORTED',47017);
    if(path.includes('read-view')) return JSON.stringify({...page,decisions:{...page.decisions,questionsNextCursor:'viewCursor'}});
    assert.match(path,/snapshot\?messageLimit=1$/);
    return JSON.stringify({session:page.session,snapshotSeq:'101',serverTime:page.serverTime,pendingApprovals:[approval],pendingQuestions:[]});
  },caps,'s','d');
  assert.equal(paths.length,3);
  assert.equal(result.seq,'101');
  assert.deepEqual(result.rows.map(r=>r.approvalId),[approval.approvalId]);
});

test('approval labels distinguish product copy from verbatim task content', () => {
  const custom = approvalDetails('需要确认','执行目录');
  assert.ok(!custom.generatedTitle && !custom.generatedText);
  assert.equal(custom.title,'需要确认');
  assert.equal(custom.text,'执行目录');
  const parsed = approvalDetails('','仅本次允许修改以下文件。\n取消\n\n+ 需要确认');
  assert.ok(parsed.generatedTitle && parsed.generatedText);
  assert.equal(parsed.target,'取消');
  assert.equal(parsed.preview,'+ 需要确认');
});

test('video confirmation retains multiline descriptions in both languages and image confirmations have no prompt toggle',async()=>{
  const {mediaQuestion}=await import('../entry/src/main/ets/model/RemoteDecisions.ts');
  const parse=(id,text)=>mediaQuestion([{...item,questionId:id,question:text}]);
  assert.deepEqual(parse('media_confirm_video','120 credits\r\n\r\nModel: Test\nDuration: 5s\n\nA short movie\n\nDESCRIPTION: Look out to sea.\nTurn left.\n\nFade out.'),
    {video:true,cost:'120 credits',specs:['Model: Test','Duration: 5s'],text:'A short movie',prompt:'Look out to sea.\nTurn left.\n\nFade out.'});
  assert.equal(parse('media_confirm_video','生成描述：海浪').prompt,'海浪');
  assert.equal(parse('media_confirm_image','绘制海边灯塔').prompt,undefined);
});
