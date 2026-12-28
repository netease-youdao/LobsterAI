import test from 'node:test';
import assert from 'node:assert/strict';
import {readSessionCatalog,readSessionMessages,prependHistory,HistoryReadRoute,UnsupportedReadView,HistorySyncPending,HistoryBaselineRequired,provisionalMessages} from '../entry/src/main/ets/model/RemoteHistory.ts';

test('catalog follows cursors and refuses repeated cursors',async()=>{
  const paths=[];
  const page=(id,cursor)=>JSON.stringify({items:[{sessionId:id,deviceId:'d'}],nextCursor:cursor});
  const rows=await readSessionCatalog(async path=>{paths.push(path);return paths.length===1?page('s','a/b'):page('t',null)});
  assert.deepEqual(rows.map(r=>r.id),['s','t']);
  assert.match(paths[1],/cursor=a%2Fb$/);
  await assert.rejects(()=>readSessionCatalog(async()=>page('s','loop')),/游标/);
});

test('session snapshot identity and older page merge are scoped to the selected conversation',async()=>{
  const msg=(id,text)=>({messageId:id,role:'assistant',text});
  const snapshot={snapshotSeq:'9007199254740993',session:{sessionId:'a/b',deviceId:'d'},messages:{items:[msg('m','current')],beforeCursor:'x+'},tools:[]};
  const page=await readSessionMessages(async path=>{
    assert.equal(path,'/api/remote/v1/sessions/a%2Fb/snapshot?messageLimit=50');
    return JSON.stringify(snapshot);
  },'a/b','d','');
  await assert.rejects(()=>readSessionMessages(async()=>JSON.stringify(snapshot),'a/b','other',''),/身份/);
  const older=await readSessionMessages(async path=>{
    assert.equal(path,'/api/remote/v1/sessions/a%2Fb/messages?limit=50&beforeCursor=x%2B');
    return JSON.stringify({items:[msg('first','earlier'),msg('m','stale')]});
  },'a/b','d',page.before);
  assert.deepEqual(prependHistory(older.messages,page.messages).map(m=>m.text),['earlier','current']);
});

test('catalog projects preview and host before a conversation opens and uses local status only for explicit null runs',async()=>{
  const statuses=[{}, {run:null,localStatus:'running'}, {run:{status:'failed'}}, {run:{status:'succeeded'}}, {run:{}}];
  const rows=await readSessionCatalog(async()=>JSON.stringify({items:statuses.map((state,i)=>({
    sessionId:String(i),deviceId:'desktop',deviceName:'电脑',deviceHostName:'host.local',preview:'**摘要**',localStatus:'completed',...state
  }))}));
  assert.deepEqual(rows.map(r=>r.statusLabel),[undefined,'状态待确认','执行失败','已完成','未知状态']);
  assert.equal(rows[0].preview,'**摘要**');
  assert.equal(rows[0].deviceHostName,'host.local');
});

test('a failed subsequent catalog page can retry the same cursor without losing accepted pages or committing partial rows',async()=>{
  const {SessionCatalogRead}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const reader=new SessionCatalogRead();
  const row=id=>({sessionId:id,deviceId:'d'});
  const first=await reader.advance(async()=>JSON.stringify({items:[row('a')],nextCursor:'x/y'}));
  assert.equal(first[0].id,'a');
  await assert.rejects(reader.advance(async()=>JSON.stringify({items:[row('invalid-page'),{}]})));
  const second=await reader.advance(async path=>{
    assert.match(path,/cursor=x%2Fy$/);
    return JSON.stringify({items:[row('b')]});
  });
  assert.deepEqual(second.map(s=>s.id),['a','b']);
  assert.equal(reader.complete,true);
});

test('live snapshots replace the overlapping message window and retain earlier loaded pages',async()=>{
  const {mergeLiveHistory}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const msg=(messageId,text,blocks=[])=>({messageId,text,blocks,role:'assistant'});
  const current={messages:[msg('1','older',[{type:'tool_input',toolCallId:'old'}]),msg('2','partial'),msg('3','retracted')],
    tools:[{toolCallId:'old'},{toolCallId:'removed'}]};
  const fresh={sequence:'5',messages:[msg('2','complete'),msg('4','new')],before:'cursor-2',tools:[{toolCallId:'new'}]};
  const merged=mergeLiveHistory(fresh,current,'cursor-1');
  assert.equal(merged.before,'cursor-1');assert.deepEqual(merged.messages.map(m=>m.text),['older','complete','new']);
  assert.deepEqual(merged.tools.map(t=>t.toolCallId),['old','new']);
  assert.equal(mergeLiveHistory({...fresh,before:''},current,'cursor-1').messages.length,2);
});

test('fork and literal title markers are decoded once on desktop catalog reads',async()=>{
  const titles=['⑂·Draft','⑂=⑂·Literal','⑂·','Plain'];
  const rows=await readSessionCatalog(async()=>JSON.stringify({items:titles.map((title,index)=>({
    sessionId:String(index),deviceId:'desktop',title
  }))}));
  assert.deepEqual(rows.map(row=>[row.title,row.isForked]),[['Draft',true],['⑂·Literal',false],['未命名会话',true],['Plain',false]]);
});

test('visible HTTP-only detail continues checking for late messages after the run finishes', async () => {
  const {detailRefreshInterval,statusLabel} = await import('../entry/src/main/ets/model/RemoteHistory.ts');
  assert.equal(detailRefreshInterval('succeeded',false),6000);
  assert.equal(detailRefreshInterval('queued',true),3000);
  assert.equal(detailRefreshInterval('reconciling',false),15000);
  assert.equal(detailRefreshInterval('running',false,false),6000);
  assert.equal(detailRefreshInterval('succeeded',false,false),0);
  assert.equal(detailRefreshInterval('waiting_user',false,false,true),6000);
  const {detailHasStreaming} = await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const user = {role:'user',runId:'new',ordinal:'90071992547409995'};
  const reply = {role:'assistant',status:'streaming',runId:'old',ordinal:'90071992547409994'};
  assert.equal(detailHasStreaming({runId:'new',runStatus:'running',messages:[user,reply]}),false);
  assert.equal(detailHasStreaming({runId:'new',runStatus:'running',messages:[user,{...reply,runId:'new'}]}),true);
  assert.equal(detailHasStreaming({runId:'new',runStatus:'succeeded',messages:[user,{...reply,runId:'new'}]}),false);
  // A follow-up can start streaming before its run replaces the previous terminal summary.
  const followup = {...reply,runId:'new',ordinal:'90071992547409996'};
  assert.equal(detailHasStreaming({runId:'old',runStatus:'succeeded',messages:[user,followup]}),true);
  assert.equal(detailHasStreaming({runId:'old',runStatus:'succeeded',messages:[user,reply]}),false);
  assert.equal(statusLabel({run:{status:'queued'}}),'等待执行');
});

const viewReply = {viewVersion:'1',identity:{sessionId:'s',deviceId:'d'},session:{sessionId:'s',deviceId:'d',controlVersion:'7'},
  sessionState:'complete',displayState:'complete',decisions:{state:'complete'},control:{state:'ready'},readSeq:'90071992547409991',
  readerGeneration:'1',activeSnapshotVersion:'3',controlCheckpointVersion:'41',messages:{items:[{messageId:'m',role:'assistant',text:'hello'}]},
  tools:{items:[]},serverTime:'2026-12-10T01:00:00Z'};

test('a partial view exposes messages without authorizing commands, caching a sequence or recording unread facts',async()=>{
  const route = new HistoryReadRoute(true);
  const page = await route.read(async path=>{
    assert.equal(path,'/api/remote/v2/sessions/s/read-view?messageLimit=50');
    return JSON.stringify({...viewReply,session:null,sessionState:'unavailable',control:{state:'reconciling',retryAfterMs:2750}});
  },'s','d','');
  assert.equal(page.partial.retryMs,2750);
  assert.equal(page.messages[0].text,'hello');
  for(const key of ['sequence','fact','control']) assert.equal(page[key],undefined);
  const complete = await route.read(async()=>JSON.stringify(viewReply),'s','d','');
  assert.equal(complete.sequence,'90071992547409991');
  assert.equal(complete.control.version,'7');
  assert.equal(complete.route,'view');
  await assert.rejects(route.read(async()=>JSON.stringify(viewReply),'s','other',''),/身份/);
  await assert.rejects(route.read(async()=>JSON.stringify({...viewReply,readerGeneration:0}),'s','d',''),/版本/);
});

test('a paged read cannot replay a cursor after route rejection and access errors do not select a fallback',async()=>{
  const route = new HistoryReadRoute(true);
  await assert.rejects(route.read(async()=>{throw new Error('403')},'s','d',''),/403/);
  await assert.rejects(route.read(async path=>{
    assert.match(path,/v2.*beforeCursor=x%2Fy$/);
    throw new UnsupportedReadView();
  },'s','d','x/y','view'),HistoryBaselineRequired);
  await assert.rejects(route.read(async()=>assert.fail('stale cursor'),'s','d','x/y','view'),HistoryBaselineRequired);
  const snap = {...viewReply,snapshotSeq:'9',tools:[]};
  const restored=await route.read(async path=>{assert.match(path,/v1.*snapshot/);return JSON.stringify(snap)},'s','d','');
  assert.equal(restored.route,'legacy');
  const calls=[];
  const newRoute=new HistoryReadRoute(true);
  await newRoute.read(async path=>{calls.push(path);if (calls.length===1) throw new UnsupportedReadView();return JSON.stringify(snap)},'s','d','');
  assert.equal(calls.length,2);
});

test('provisional rows preserve missing messages, newer full content, and decimal ordering',()=>{
  const first={messageId:'a',role:'assistant',revision:'9',ordinal:'90071992547409931',text:'full'};
  const last={...first,messageId:'b',ordinal:'90071992547409933'};
  const middle={...first,messageId:'c',ordinal:'90071992547409932'};
  const rows=provisionalMessages([last,first],[{...first,type:'reference',text:''},middle,{...last,revision:'8',text:'outdated'}]);
  assert.deepEqual(rows,[first,middle,last]);
});

test('both read routes honor a synchronization response without reporting an empty complete snapshot',async()=>{
  for(const supported of [true,false]){
    const route=new HistoryReadRoute(supported);
    const result=await route.read(async()=>{throw new HistorySyncPending(1500)},'s','d','');
    assert.deepEqual(result.partial,{version:'pending',retryMs:1500});
    assert.equal(result.control,undefined);
    assert.equal(result.sequence,undefined);
  }
});

test('role-less history references can be expanded at an exact decimal revision without losing adjacent messages',async()=>{
  const {readMessageDetail,retainMessageDetails}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const {timelineParts}=await import('../entry/src/main/ets/model/ToolCalls.ts');
  const reference={messageId:'m/2',revision:'9007199254740993',type:'reference',preview:'summary',ordinal:'2'};
  const before={messageId:'m1',role:'assistant',text:'previous'};
  const after={messageId:'m3',role:'user',text:'next'};
  const page=await readSessionMessages(async()=>JSON.stringify({items:[before,reference,after]}),'s','d','cursor');
  const row=page.messages[1];
  assert.equal(row.role,'unknown');
  const references=timelineParts(page.messages,[],[]).filter(r=>r.reference);
  assert.equal(references.length,1);
  assert.equal(references[0].source,1);
  assert.equal(references[0].footerSource,undefined);
  const blocks=Array.from({length:53},(_,i)=>({type:'tool_output',toolCallId:'t'+i}));
  const full={messageId:row.messageId,revision:row.revision,role:'assistant',blocks};
  const paths=[];
  const detail=await readMessageDetail(async path=>{
    paths.push(path);
    if(paths.length===1)return JSON.stringify({message:full,tools:[{toolCallId:'t0'}],toolsNextCursor:'more'});
    return JSON.stringify({items:new URL('https://local'+path).searchParams.get('toolCallIds').split(',').map(toolCallId=>({toolCallId}))});
  },'a/b',row);
  assert.equal(paths[0],'/api/remote/v1/sessions/a%2Fb/messages/m%2F2?minRevision=9007199254740993');
  assert.equal(paths.length,3); assert.equal(detail.tools.length,53);
  const freshTool={toolCallId:'t1',status:'completed'};
  page.tools=[freshTool];
  const expanded=retainMessageDetails(page,{messages:[before,full,after],tools:detail.tools});
  assert.equal(expanded.items[1],full); assert.equal(expanded.tools.length,53); assert.equal(expanded.tools[0],freshTool);
  assert.equal(page.messages[1],row); assert.equal(page.tools.length,1);
  const newer={...row,revision:'9007199254740994'};
  assert.deepEqual(retainMessageDetails({...page,messages:[newer]},{messages:[full],tools:detail.tools}),{items:[newer],tools:[freshTool]});
});

test('only valid details and matching tombstones at or beyond the requested revision can resolve a reference',async()=>{
  const {readMessageDetail}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const reference={type:'reference',messageId:'m',revision:'9007199254740993'};
  const full={role:'user',messageId:'m',revision:reference.revision,blocks:[]};
  const read=(message,tombstone)=>readMessageDetail(async()=>JSON.stringify({message,tombstone,tools:[]}),'s',reference);
  assert.deepEqual((await read(full)).message,full);
  for (const row of [{...full,messageId:'other'},{...full,revision:'9007199254740992'},
      {...full,revision:1},{...full,type:'reference'},{...full,blocks:null}]) await assert.rejects(read(row));
  for(const deleted of [undefined,{messageId:'other',revision:'9007199254740994'},{messageId:'m',revision:'1'}])
    await assert.rejects(read(null,deleted));
  assert.equal((await read(null,{messageId:'m',revision:reference.revision})).message,null);
});

test('drawer queries match Android device and agent parameter order and keep pagination within the filter',async()=>{
  const {SessionCatalogRead}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const query=new SessionCatalogRead('laptop/A','agent & b');
  const paths=[];
  const rows=await query.visibleWindow(async path=>{
    paths.push(path);
    return JSON.stringify({items:[{sessionId:'s'+paths.length,deviceId:'laptop/A',agent:{agentId:'agent & b'}}],nextCursor:'c+'+paths.length});
  },2,()=>true);
  const first='/api/remote/v1/sessions?limit=50&deviceId=laptop%2FA&agentId=agent%20%26%20b';
  assert.deepEqual(paths,[first,first+'&cursor=c%2B1']);
  assert.equal(rows.length,2);
  assert.equal(query.matches(rows[0]),true);
  assert.equal(query.matches({...rows[0],agentId:'other'}),false);
  assert.equal(query.matches({...rows[0],deviceId:'other'}),false);
  assert.equal(new SessionCatalogRead('','agent').agent,'');
  await assert.rejects(query.advance(async()=>JSON.stringify({items:[{sessionId:'s3',deviceId:'other'}]})),/设备不匹配/);
});
test('refresh of an expanded drawer stops at visible rows, a superseded query or a non-advancing page',async()=>{
  const {SessionCatalogRead}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  for(const scenario of ['visible','stale','repeated']){
    let n=0;
    const query=new SessionCatalogRead();
    await query.visibleWindow(async()=>{
      ++n;
      assert.ok(n<=3);
      return JSON.stringify({items:[{sessionId:scenario==='repeated'?'same':String(n),deviceId:'d'}],nextCursor:String(n)});
    },3,()=>scenario!=='stale');
    assert.equal(n,{visible:3,stale:1,repeated:2}[scenario]);
  }
});

test('a refreshed catalog retains the unread facts of every accepted page across a temporary failure',async()=>{
  const {SessionCatalogRead}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const query=new SessionCatalogRead();
  const replies=[{items:[{sessionId:'recent',deviceId:'d'}],nextCursor:'older'},null,{items:[{sessionId:'older',deviceId:'d'}]}];
  const get=async()=>{
    const next=replies.shift();
    if(!next)throw new Error('interrupted');
    return JSON.stringify(next);
  };
  await assert.rejects(query.visibleWindow(get,2,()=>true),/interrupted/);
  await query.visibleWindow(get,2,()=>true);
  assert.deepEqual(query.facts.map(f=>f.sessionId),['recent','older']);
});
