import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mergeSearchResults} from '../entry/src/main/ets/model/TaskSearch.ts';
import {once} from 'node:events';
import {fixture} from './fixtures/business-forms.mjs';
import {cloudArtifact,cloudShareRows} from '../entry/src/main/ets/model/CloudShare.ts';
import {cloudAccess,CloudTaskPages,CloudTaskDetail,cloudToolPath,cloudToolRef,cloudToolTitle,cloudToolDetails} from '../entry/src/main/ets/model/CloudTasks.ts';
test('cloud discovery, activity pages, mixed-source search and pinned older messages',async t=>{
  const server=fixture().listen(0,'127.0.0.1'); await once(server,'listening'); t.after(()=>server.close());
  const read=async(path,environment)=>{
    const r=await fetch('http://localhost:'+server.address().port+'/api/cloud/v1/'+path,{headers:{'X-Cloud-Environment-Id':environment}});
    if (!r.ok) throw Error(String(r.status));
    return JSON.stringify((await r.json()).data);
  };
  const access=cloudAccess(await read('capabilities','')), list=new CloudTaskPages();
  await list.load(read,access,false);
  await assert.rejects(list.load(read,{...access,environment:'wrong'},true));
  assert.equal(list.cursor,'page/2'); assert.equal(list.rows.length,1);
  await list.load(read,access,true);
  assert.equal(list.rows.length,3); assert.equal(list.cursor,'');
  const desktop={id:list.rows[0].id,title:'报告',updatedAt:list.rows[0].updatedAt};
  const matches=mergeSearchResults([desktop],list.rows,'报告');
  assert.equal(matches.length,3); assert.deepEqual(matches.filter(r=>r.id===desktop.id).map(r=>!!r.cloud),[false,true]);
  assert.deepEqual(mergeSearchResults([],list.rows,'第二 云端').map(r=>r.id),['cloud-second']);
  const detail=new CloudTaskDetail();
  await detail.load(read,access,desktop.id,false);
  await assert.rejects(detail.load(async()=>JSON.stringify({snapshotId:'other',snapshotSeq:'4',items:[]}),access,desktop.id,true));
  assert.equal(await detail.replay(read,access,desktop.id),'changed');
  assert.equal(detail.sequence,'5');
  assert.equal(detail.messages[0].blocks[0].text,'**报告已完成**。');
  assert.equal(await detail.replay(read,access,desktop.id),'same');
  assert.equal(detail.cursor,'older/1');
  await detail.load(read,access,desktop.id,true);
  assert.deepEqual(detail.timeline().map(r=>r.key),['message/u1','tool/read1','message/a1']);
  const tool=detail.tools[0],ref=cloudToolRef(tool,'output');
  assert.equal(cloudToolTitle(tool,'succeeded',x=>x),'读取文件');
  assert.equal(cloudToolDetails(tool),'报告.md\n读取完毕…');
  const path=cloudToolPath(desktop.id,tool,'output',ref);
  const response=await fetch('http://localhost:'+server.address().port+'/api/cloud/v1/'+path,{headers:{'X-Cloud-Environment-Id':access.environment}});
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.length,Number(ref.sizeBytes));assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.sha256);
  assert.throws(()=>cloudToolPath('cloud-second',tool,'output',ref));
  assert.throws(()=>cloudToolPath(desktop.id,{...tool,revision:'2'},'output',ref));
  assert.deepEqual(detail.messages.map(m=>m.messageId),['u1','a1']); assert.equal(detail.cursor,'');
});
test('legacy task route, cursor cycles and unsupported protocols',async()=>{
  assert.equal(cloudAccess('{"environmentId":"x","protocolVersions":[2]}'),undefined);
  const access=cloudAccess('{"environmentId":"x","protocolVersions":[1]}');
  const list=new CloudTaskPages();
  const paths=[];
  const read=async path=>{paths.push(path);return '{"items":[],"nextCursor":"same"}';};
  await list.load(read,access,false);await list.load(read,access,true);
  assert.deepEqual(paths,['tasks','tasks?cursor=same']); assert.equal(list.cursor,'');
});
test('rejects invalid task ids without partially committing a failed page',async()=>{
  const list=new CloudTaskPages();
  const access={activity:false,environment:'demo',projection:false};
  await list.load(async()=>'{"items":[{"id":"ok","title":"first"}],"nextCursor":"two"}',access,false);
  await assert.rejects(list.load(async()=>'{"items":[{"id":"new"},{}]}',access,true));
  assert.deepEqual(list.rows.map(r=>r.id),['ok']); assert.equal(list.cursor,'two');
});
test('refresh repages expanded history atomically and rejects late snapshots',async()=>{
  const access={environment:'e',projection:true}, detail=new CloudTaskDetail();
  const row=id=>({messageId:id,role:'assistant',text:id,revision:'1'});
  let seq='9007199254740993',fail=false;
  const read=async path=>{
    const head={snapshotId:'snap'+seq,snapshotSeq:seq};
    if(path.includes('snapshot')) return JSON.stringify({...head,task:{id:'t'},messages:{items:[row('last')],beforeCursor:'back'}});
    if(fail) throw Error('offline');
    return JSON.stringify({...head,items:[row('first')]});
  };
  await detail.load(read,access,'t',false);await detail.load(read,access,'t',true);
  const evt={taskId:'t',seq:'9007199254740994',eventType:'message.delta',payload:{messageId:'last',revision:'2',baseRevision:'1',text:'!'}};
  assert.equal(detail.apply('t',{...evt,taskId:'other'}),'refresh');
  assert.equal(detail.apply('t',{...evt,seq:'9007199254740995'}),'refresh');
  assert.equal(detail.apply('t',{...evt,payload:{...evt.payload,baseRevision:'0'}}),'refresh');
  assert.equal(detail.apply('t',evt),'changed');assert.equal(detail.apply('t',evt),'same');
  await detail.load(read,access,'t',false);
  assert.equal(detail.messages[1].text,'last!');
  seq='9007199254740995';fail=true;
  await assert.rejects(detail.load(read,access,'t',false),/offline/);
  assert.equal(detail.sequence,evt.seq);assert.equal(detail.messages[1].text,'last!');
  fail=false;await detail.load(read,access,'t',false);
  assert.equal(detail.sequence,seq);assert.deepEqual(detail.messages.map(m=>m.text),['first','last']);
});
test('a failed resync leaves a partially replayed event batch available for retry',async()=>{
  const detail=new CloudTaskDetail(),access={environment:'e',projection:false};
  await detail.load(async()=>JSON.stringify({snapshotId:'s',snapshotSeq:'1',task:{id:'t'},messages:{items:[]}}),access,'t',false);
  const read=async path=>{
    if(path.includes('snapshot')) throw Error('offline');
    return JSON.stringify({latestSeq:'4',items:[{taskId:'t',seq:'2',eventType:'message.upsert',payload:{messageId:'m',revision:'1',role:'assistant'}}]});
  };
  await assert.rejects(detail.replay(read,access,'t'),/offline/);
  assert.equal(detail.sequence,'1');assert.deepEqual(detail.messages,[]);
});
test('tool history and live revisions retain ordering across refresh',async()=>{
  let seq='8',broken=false;
  const detail=new CloudTaskDetail(),access={environment:'e',projection:true};
  const tool={toolCallId:'read',firstSeq:'2',revision:'1',status:'running',name:'read'};
  const read=async path=>{
    const head={snapshotSeq:seq,snapshotId:'snap'+seq};
    if(path.includes('/snapshot')) return JSON.stringify({...head,task:{id:'task'},messages:{items:[]},
      run:{id:'r',status:'running'},tools:{items:[tool],nextCursor:'two'}});
    assert.match(path,/tools\?cursor=two$/);
    return JSON.stringify({...head,snapshotId:broken?'wrong':head.snapshotId,items:[tool,{...tool,toolCallId:'earlier',firstSeq:'1'}],nextCursor:'two'});
  };
  await detail.load(read,access,'task',false);
  await detail.load(read,access,'task',true);
  assert.equal(detail.toolCursor,'');assert.deepEqual(detail.timeline().map(r=>r.key),['tool/earlier','tool/read']);
  const evt={taskId:'task',seq:'9',runId:'r',eventType:'tool.upsert',payload:{...tool,revision:'2',outcome:'failed',reason:'读取失败'}};
  assert.equal(detail.apply('task',evt),'changed');assert.equal(detail.apply('task',evt),'same');
  assert.equal(detail.tools[0].runId,'r');assert.equal(detail.tools[0].firstSeq,'2');
  assert.equal(cloudToolDetails(detail.tools[0]),'读取失败');
  assert.equal(cloudToolTitle(tool,'running',x=>x),'正在读取文件');
  assert.equal(cloudToolTitle(tool,'succeeded',x=>x),'读取文件 · 任务已结束，工具结果未确认');
  assert.equal(cloudToolTitle(detail.tools[0],'running',x=>x),'读取文件 · 执行失败');
  seq='10';broken=true;await assert.rejects(detail.load(read,access,'task',false));
  assert.equal(detail.sequence,'9');assert.equal(detail.tools[0].revision,'2');
  broken=false;await detail.load(read,access,'task',false);
  assert.equal(detail.sequence,'10');assert.equal(detail.tools.length,2);
});
test('complete projected reply loads from its pinned HTTP resource and retains the run and timeline position',async t=>{
  const server=fixture().listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const detail=new CloudTaskDetail(),access={environment:'sample-cloud',projection:true};
  const read=async(path,environment,body,ref)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/cloud/v1/'+path,{headers:{'X-Cloud-Environment-Id':environment}});
    assert.equal(response.status,200);
    if (!ref) return JSON.stringify((await response.json()).data);
    const bytes=Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.length,Number(ref.sizeBytes));assert.equal(createHash('sha256').update(bytes).digest('hex'),ref.sha256);
    return bytes.toString('utf8');
  };
  await detail.load(read,access,'cloud-second',false);
  await detail.load(read,access,'cloud-second',true);
  const stub=detail.messages[0];
  assert.ok(Number(stub.contentRef.sizeBytes)>8192);
  assert.equal(await detail.fullMessage(read,access.environment,'cloud-second',stub,()=>true),true);
  const full=detail.messages[0];
  assert.equal(full.runId,'prior');assert.equal(full.firstSeq,'0');assert.equal(full.contentRef,undefined);
  assert.match(full.blocks[0].text,/材料 180/);assert.equal(detail.sequence,'10');
});
test('complete reply cannot replace another revision or update a hidden task',async()=>{
  const detail=new CloudTaskDetail(),task='t',env='demo';
  const ref={url:'/api/cloud/v1/tasks/t/messages/m/content?revision=1&readToken=proof',sizeBytes:'32',sha256:'a'.repeat(64)};
  const stub={messageId:'m',role:'assistant',revision:'1',firstSeq:'2',contentRef:ref};
  detail.messages=[stub];detail.sequence='2';
  for(const variant of [{...ref,url:ref.url.replace('/t/','/other/')},{...ref,url:ref.url+'#x'},{...ref,sizeBytes:8388609}]) {
    await assert.rejects(detail.fullMessage(()=>assert.fail('invalid ref must not request content'),env,task,{...stub,contentRef:variant},()=>true));
  }
  for(const content of [{role:'assistant',messageId:'else',revision:'1'},{role:'assistant',messageId:'m',revision:'2'}]) {
    await assert.rejects(detail.fullMessage(async()=>JSON.stringify(content),env,task,stub,()=>true));
    assert.equal(detail.messages[0],stub);
  }
  let visible=true;
  assert.equal(await detail.fullMessage(async()=>{visible=false;return ''},env,task,stub,()=>visible),false);
  const deferred=Promise.withResolvers();
  const load=detail.fullMessage(()=>deferred.promise,env,task,stub,()=>true);
  assert.equal(detail.apply(task,{taskId:task,seq:'3',eventType:'message.upsert',payload:{messageId:'m',role:'assistant',text:'新版',revision:'2'}}),'changed');
  deferred.resolve(JSON.stringify({messageId:'m',revision:'1',role:'assistant',text:'旧版'}));
  assert.equal(await load,false);assert.equal(detail.messages[0].text,'新版');
});
test('cloud copy uses the displayed Markdown, excludes reasoning and follows run state',async()=>{
  const {cloudCopyText}=await import('../entry/src/main/ets/model/Conversation.ts');
  const message={messageId:'a',role:'assistant',revision:'1',blocks:[
    {type:'thinking',text:'思考过程'},{type:'markdown',text:' **结论**'},{type:'text',text:'第二行  '}]};
  assert.equal(cloudCopyText(message,false,'running'),'');
  assert.equal(cloudCopyText(message,false,'waiting_user'),'');
  assert.equal(cloudCopyText(message,true,'succeeded'),'');
  assert.equal(cloudCopyText(message,false,'failed'),'**结论**\n第二行');
  assert.equal(cloudCopyText({...message,text:' 已投影的正文 '},false,'succeeded'),'已投影的正文');
  assert.equal(cloudCopyText({...message,role:'user',text:' 问题 '},false,'running'),'问题');
  assert.equal(cloudCopyText({...message,blocks:[message.blocks[0]]},false,'succeeded'),'');
});

test('cloud outputs retry the same snapshot cursor, deduplicate overlap and restore expanded pages on refresh',async t=>{
  const server=fixture().listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const id='cloud-example', detail=new CloudTaskDetail(), access={environment:'sample-cloud',projection:true};
  const base='http://127.0.0.1:'+server.address().port+'/api/cloud/v1/';
  const read=async(path,env)=>{
    const r=await fetch(base+path,{headers:{'X-Cloud-Environment-Id':env}});
    assert.equal(r.status,200);return JSON.stringify((await r.json()).data);
  };
  await detail.load(read,access,id,false);
  const before=detail.artifacts, messages=detail.cursor;
  await assert.rejects(detail.load(async()=>JSON.stringify({snapshotId:'other',snapshotSeq:'4',items:[]}),access,id,true,true));
  assert.equal(detail.artifacts,before);assert.equal(detail.artifactCursor,'outputs/2');
  await detail.load(read,access,id,true,true);
  assert.deepEqual(detail.artifacts.map(f=>f.fileName),['结果.png','整理记录.txt']);
  assert.equal(detail.cursor,messages);assert.equal(detail.artifactCursor,'');
  await detail.load(read,access,id,false);
  assert.equal(detail.artifacts.length,2);
  const file=detail.artifacts[1];
  const body=await fetch(base+'tasks/'+id+'/artifacts/'+file.artifactId+'/versions/'+file.version+'/content',{headers:{'X-Cloud-Environment-Id':access.environment}});
  assert.equal(createHash('sha256').update(Buffer.from(await body.arrayBuffer())).digest('hex'),file.sha256);
});

test('cloud title follows the active run and latest unfinished tool',async()=>{
  const {cloudHeader}=await import('../entry/src/main/ets/model/CloudTasks.ts');
  const msg={role:'assistant',runId:'r',status:'streaming',blocks:[{type:'text'}]};
  const tools=[{runId:'other',name:'edit',status:'running'},{runId:'r',name:'read',status:'running'}];
  const label=(status,messages=[msg],items=tools)=>cloudHeader({id:'r',status},messages,items).label;
  assert.equal(label('running'),'正在读取文件');
  assert.equal(label('running',[msg],tools.map(t=>({...t,outcome:'succeeded'}))),'正在回复');
  assert.equal(label('running',[{...msg,blocks:[{type:'thinking'}]}]),'思考中…');
  assert.equal(label('waiting_user'),'待回答');assert.equal(label('preparing'),'等待执行');
  assert.equal(label('succeeded'),'云端运行');assert.equal(label('failed'),'执行失败');
});

test('completion badge requires observing the same active run and fires once',async()=>{
  const {cloudHeader,CloudCompletion}=await import('../entry/src/main/ets/model/CloudTasks.ts');
  const state=new CloudCompletion();
  const sample=(id,status)=>state.update(id,cloudHeader({id,status},[],[]));
  assert.equal(sample('old','succeeded'),false);
  assert.equal(sample('a','running'),false);assert.equal(sample('b','succeeded'),false);
  assert.equal(sample('b','waiting_user'),false);assert.equal(sample('b','succeeded'),true);
  assert.equal(sample('b','succeeded'),false);
  assert.equal(cloudHeader({id:'a',status:'running'},[],[],true).kind,'waiting');
});

test('cloud replies show the latest same-name file even when linked to an earlier message',()=>{
  const detail=new CloudTaskDetail();
  detail.messages=[{role:'assistant',messageId:'answer',runId:'r',firstSeq:'180',text:'done'}];
  detail.artifacts=[
    {artifactId:'final',assetId:'new',messageId:'answer',firstSeq:'205',version:'1',fileName:'年度总结.docx',sizeBytes:'81920'},
    {artifactId:'draft',assetId:'old',runId:'r',firstSeq:'190',version:'1',fileName:'年度总结.docx',sizeBytes:'81920'},
    {artifactId:'pdf',runId:'r',firstSeq:'200',version:'1',fileName:'年度总结.pdf',sizeBytes:'81920'}
  ];
  const files=detail.timeline()[0].files;
  assert.deepEqual(files.map(file=>file.artifactId),['final','pdf']);
  assert.equal(files[0].assetId,'new');
  assert.equal(detail.artifacts.length,3);
  detail.artifacts.push({artifactId:'legacy',runId:'r',version:'1',fileName:'年度总结.docx'});
  assert.deepEqual(detail.timeline()[0].files,files);
  assert.equal(cloudArtifact(files[0]).artifactId,'final');
  assert.equal(cloudArtifact({assetId:'input',version:'1'}).artifactId,'input');
  const shared=cloudShareRows(detail.timeline(),new Map(),{id:'r',status:'succeeded'},new Map());
  assert.deepEqual(shared[0].blocks.filter(b=>b.fileKey).map(b=>JSON.parse(b.fileKey)[0]),['final','pdf']);
});

test('cloud file-only replies keep runs separate and compare versions numerically',()=>{
  const detail=new CloudTaskDetail();
  detail.artifacts=[
    {artifactId:'a',runId:'r',version:'10',fileName:'report.docx'},
    {artifactId:'a',runId:'r',version:'9',fileName:'report.docx'},
    {artifactId:'b',runId:'other',version:'1',fileName:'report.docx'},
    {artifactId:'c',runId:'other',version:'1'},
    {artifactId:'d',runId:'other',version:'1'}
  ];
  assert.deepEqual(detail.timeline().map(row=>row.key),['artifact/a/10','artifact/b/1','artifact/c/1','artifact/d/1']);
});

test('unassigned outputs appear once and move to their reply when older messages arrive',()=>{
  const detail=new CloudTaskDetail();
  detail.artifacts=[{artifactId:'a',version:'1',messageId:'m'}, {artifactId:'b',version:'2'}, {artifactId:'c',version:'1',runId:'run'}];
  assert.deepEqual(detail.unassignedArtifacts().map(f=>f.artifactId),['a','b']);
  detail.messages=[{messageId:'m',role:'assistant',text:'完成'}];
  assert.deepEqual(detail.unassignedArtifacts().map(f=>f.artifactId),['b']);
  assert.equal(detail.timeline()[0].files[0].artifactId,'a');
});

test('read-only hints follow the committed task snapshot and clear when continuation becomes available',async()=>{
  const d=new CloudTaskDetail();
  const snapshot={task:{id:'task',canContinue:false,recoveryState:'unavailable'},run:{status:'failed'},messages:{items:[]},snapshotId:'s',snapshotSeq:'8'};
  const load=()=>d.load(async()=>JSON.stringify(snapshot),{environment:'env'},'task',false);
  await load();assert.equal(d.continuationHint(),'可查看聊天记录，如需继续请新建任务');
  snapshot.run.reason='QUEUE_TIMEOUT';await load();assert.equal(d.continuationHint(),'任务等待超时，请新建任务重试');
  snapshot.run.reason='CHECKPOINT_LIMIT_EXCEEDED';await load();assert.equal(d.continuationHint(),'任务保存的数据已达上限，如需继续请新建任务');
  snapshot.task.canContinue=true;snapshot.messages.items=null;await assert.rejects(load());
  assert.match(d.continuationHint(),/数据已达上限/);
  snapshot.messages.items=[];await load();assert.equal(d.continuationHint(),'');
  snapshot.task.canContinue=false;snapshot.run.status='running';await load();assert.equal(d.continuationHint(),'');
  snapshot.run={status:'succeeded'};snapshot.task.recoveryState='ready';await load();assert.equal(d.continuationHint(),'');
});

test('drawer deletion rechecks the listed version and legacy run state before confirming',async()=>{
  const pages=new CloudTaskPages(),access={environment:'test',activity:false};
  await pages.load(async()=>JSON.stringify({items:[{id:'cloud',version:'1'}]}),access,false);
  const row=pages.rows[0];
  const metadata=async(path,environment)=>{
    assert.equal(path,'tasks/cloud');assert.equal(environment,'test');
    return JSON.stringify({id:'cloud',version:'1',run:{status:'failed'}});
  };
  await pages.checkDeletion(row,metadata,access);
  await assert.rejects(pages.checkDeletion(row,async()=>JSON.stringify({id:'cloud',version:'1',run:{status:'running'}}),access),/仍在运行/);
  await assert.rejects(pages.checkDeletion(row,async()=>JSON.stringify({id:'cloud',version:'2'}),access),/状态已变化/);
  await assert.rejects(pages.checkDeletion(row,async(...args)=>{pages.retire(row.id);return metadata(...args)},access),/状态已变化/);
});

test('retiring a cloud task while an older list request is in flight keeps it out of that drawer', async () => {
  const access = {environment:'test',activity:true};
  const response = JSON.stringify({items:[
    {id:'done',version:'7',run:{status:'succeeded'}},
    {id:'busy',version:'1',run:{status:'running'}}
  ]});
  const pages = new CloudTaskPages();
  await pages.load(async () => response,access,false);
  const [done,busy] = pages.rows;
  assert.equal(pages.deletionReason(done),'');
  assert.match(pages.deletionReason(busy),/仍在运行/);

  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const refreshing = pages.load(() => pending,access,false);
  pages.retire(done.id);
  finish(response);
  await refreshing;
  assert.deepEqual(pages.rows.map(row => row.id),['busy']);
  assert.match(pages.deletionReason(done),/状态已变化/);

  const otherAccount = new CloudTaskPages();
  await otherAccount.load(async () => response,access,false);
  assert.equal(otherAccount.deletionReason(done),'');
});

test('follow-up picker is scoped to the snapshot and preserves Android grouping',async t=>{
  const {followModelRows,followPickerItems,selectedFollowModel}=await import('../entry/src/main/ets/model/CloudModels.ts');
  const server=fixture().listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const read=async(path,environment)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/cloud/v1/'+path,
      {headers:{'X-Cloud-Environment-Id':environment}});
    assert.equal(response.status,200);
    return JSON.stringify((await response.json()).data);
  };
  const access=cloudAccess(await read('capabilities',''));
  assert.equal(access.turnSelection,true);
  const detail=new CloudTaskDetail();
  await detail.load(read,access,'cloud-example',false);
  const version=detail.followVersion('cloud-example');
  assert.equal(version,'1');
  assert.equal(detail.followVersion('cloud-second'),'');
  const raw=await read('tasks/cloud-example',access.environment);
  assert.throws(()=>followModelRows(raw,'cloud-second',version));
  assert.throws(()=>followModelRows(raw,'cloud-example','2'));
  const rows=followModelRows(raw,'cloud-example',version);
  const current=selectedFollowModel(rows,undefined,detail.run.selection.model.modelRef);
  assert.equal(current.modelRef,'yd-fast');
  assert.deepEqual(followPickerItems(rows,current).map(item=>item.heading),['全部模型','','']);
  assert.equal(rows[1].reason,'当前套餐不可用');
  const plain=[rows[2],{...current,presetId:undefined}];
  const grouped=followPickerItems(plain,current);
  assert.deepEqual(grouped.map(item=>[item.choice.modelRef,item.heading,item.selected,item.divider]),
    [['yd-fast','当前使用',true,false],['yd-long','更多',false,false]]);
  assert.equal(selectedFollowModel(rows,{...rows[2],version:'old'},current.modelRef),undefined);
});

test('home cloud picker searches each term across the name and reference, preserving preset rows',async()=>{
  const {cloudModelRows,followPickerItems}=await import('../entry/src/main/ets/model/CloudModels.ts');
  const mode={models:[{modelRef:'acme-mini',version:'3',displayName:'轻量对话'},
    {modelRef:'yd-fast',version:'2',presetId:'balanced',displayName:'均衡'}],
    unavailablePresets:[{presetId:'ultimate',displayName:'极致',reason:'当前不可用'},{presetId:'balanced',displayName:'旧均衡'}]};
  const rows=cloudModelRows(mode);
  assert.deepEqual(rows.map(m=>m.displayName),['均衡','极致','轻量对话']);
  const match=followPickerItems(rows,mode.models[0],'  ACME  对话 ');
  assert.equal(match.length,1);assert.equal(match[0].selected,true);assert.equal(match[0].heading,'搜索结果');
  assert.equal(followPickerItems(rows,undefined,'极致')[0].choice.modelRef,undefined);
  assert.deepEqual(followPickerItems(rows,undefined,'acme 大模型'),[]);
  assert.equal(followPickerItems(rows,undefined,'  ')[0].heading,'全部模型');
});

test('cloud history cards prefer the latest message and omit repeated titles',async()=>{
  const list=new CloudTaskPages();
  const items=[
    {id:'one',title:'任务',latestMessagePreview:'  任务 ',preview:'old'},
    {id:'two',title:'报告',preview:'  摘要 ',run:{status:'waiting_user'}},
    {id:'three',latestMessagePreview:'最新内容',preview:'旧内容',run:{status:'succeeded'}}
  ];
  await list.load(async()=>JSON.stringify({items}),{activity:false},false);
  assert.deepEqual(list.rows.map(row=>[row.preview,row.statusLabel]),[['',''],['摘要','待回答'],['最新内容','已完成']]);
});

test('cloud detail reserves the composer while opening active or recoverable tasks from a list',async()=>{
  const list=new CloudTaskPages();
  const items=[
    {id:'running',run:{status:'running'}},
    {id:'cancelling',run:{status:'cancelling'}},
    {id:'completed',run:{status:'succeeded'}},
    {id:'ready',canContinue:true,recoveryState:'ready'},
    {id:'legacy',canContinue:true},
    {id:'restoring',canContinue:true,recoveryState:'restoring'},
    {id:'unknown'}
  ];
  await list.load(async()=>JSON.stringify({items}),{environment:'e'},false);
  assert.deepEqual(list.rows.filter(row=>row.composerWhileLoading).map(row=>row.id),['running','cancelling','ready','legacy']);
});

test('cloud reconnect retires a deleted task even when an earlier replay entry requires a snapshot',async()=>{
  const detail=new CloudTaskDetail();
  detail.sequence='7';
  const requests=[];
  const read=async path=>{
    requests.push(path);
    assert.match(path,/events\?afterSeq=7/);
    return JSON.stringify({latestSeq:'10',items:[
      {taskId:'t',seq:'8',eventType:'run.updated',payload:{}},
      {taskId:'other',seq:'9',eventType:'task.deleted'},
      {taskId:'t',seq:'10',eventType:'task.deleted'}
    ]});
  };
  assert.equal(await detail.replay(read,{environment:'e'},'t'),'deleted');
  assert.equal(requests.length,1);
  assert.equal(detail.sequence,'7');
});
