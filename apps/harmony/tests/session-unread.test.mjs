import test from 'node:test';
import assert from 'node:assert/strict';
import {observeFact,displayedReply,decodeReadEntry,readReceipt} from '../entry/src/main/ets/model/SessionUnread.ts';
const baseline=Date.parse('2026-12-01T01:00:00Z');
const fact={sessionId:'task',deviceId:'pc',latestSeq:'90071992547409938',controlVersion:'3',
  run:{runId:'r',status:'succeeded',statusVersion:'3',finishedAt:'2026-12-01T01:01:00Z'}};
const observe=(f,old,read=false)=>observeFact(f,old,baseline,false,read);
test('服务器已读只匹配同设备同次完成，迟到目录可以清点但不能回退版本',()=>{
  const done=observe(fact);
  const marked={...fact,lastReadRunId:'r',latestSeq:'8'};
  assert.equal(observe({...marked,deviceId:'another'},done),undefined);
  assert.equal(observe({...marked,lastReadRunId:'previous'},done),undefined);
  const read=observe(marked,done);
  assert.equal(read.seq,done.seq);
  assert.equal(read.unread,false);
  assert.equal(read.pendingRead,false);
  assert.equal(observe(fact,read,true),undefined);
  const next=observe({...fact,latestSeq:'90071992547409939',run:{...fact.run,runId:'next'},lastReadRunId:'r'},read);
  assert.equal(next.unread,true);
  assert.equal(observe(marked,next),undefined);
  assert.equal(observe({...fact,lastReadRunId:'r'}).unread,false);
});
test('仅新展示的成功任务入队，控制版本更新和回退状态不能丢失待发回执',()=>{
  const done=observe(fact);
  const pending=observe(fact,done,true);
  assert.equal(pending.pendingRead,true);
  assert.equal(observeFact(fact,done,baseline,false,true,false).pendingRead,false);
  const update={...fact,controlVersion:'4'};
  assert.equal(observe({...update,run:{...fact.run,status:'running'}},pending),undefined);
  const newer=observe(update,pending);
  assert.equal(newer.pendingRead,true);
  assert.equal(observe({...fact,lastReadRunId:'r'},newer).pendingRead,false);
  const next=observe({...update,run:{...fact.run,runId:'next'}},pending);
  assert.equal(next.pendingRead,false);
  assert.equal(next.unread,true);
  for (const local of [{...fact,run:null,localStatus:'completed',createdAt:fact.run.finishedAt},
    {...fact,run:{...fact.run,status:'failed'},lastReadRunId:'r'}]) {
    const entry=observe(local);
    assert.equal(entry.unread,true);
    assert.equal(readReceipt(entry),undefined);
    assert.equal(observe(local,entry,true).pendingRead,false);
  }
});
test('旧缓存和损坏标志不会生成待发回执',()=>{
  const pending=observe(fact,observe(fact),true);
  const decode=change=>decodeReadEntry('task',JSON.stringify({...pending,...change}));
  assert.deepEqual(decode({}),pending);
  for (const pendingRead of [undefined,null,1,'true']) assert.equal(decode({pendingRead}).pendingRead,false);
  for (const invalid of [{unread:true},{terminal:'failed'},{run:''}]) assert.equal(decode(invalid).pendingRead,false);
  for (const invalid of [{session:'another'},{device:''},{status:'x'},{seq:'00'}]) assert.equal(decode(invalid),undefined);
  assert.equal(decodeReadEntry('task','{'),undefined);
});
test('完成只提示一次，过期目录、同序号的新 run 和其他设备不能覆盖已读',()=>{
  const entry=observe(fact); assert.equal(entry.unread,true);
  const read=observe(fact,entry,true); assert.equal(read.unread,false);
  assert.equal(observe(fact,read),undefined);
  assert.equal(observe({...fact,latestSeq:'90071992547409937'},read),undefined);
  assert.equal(observe({...fact,deviceId:'other'},read),undefined);
  assert.equal(observe({...fact,run:{...fact.run,runId:'next'}},read),undefined);
  assert.equal(observe({...fact,latestSeq:'90071992547409939',run:{...fact.run,runId:'next'}},read).unread,true);
});
test('首次同步跳过旧任务，后续执行失败单独标记，缺版本不能创建未读',()=>{
  const old=observe({...fact,run:{...fact.run,finishedAt:'2026-12-01T01:00:00Z'}});
  assert.equal(old.unread,false);
  const failed=observe({...fact,run:{...fact.run,statusVersion:'4',status:'failed'}},old);
  assert.equal(failed.terminal,'failed'); assert.equal(failed.unread,true);
  assert.equal(observe({...fact,latestSeq:null}),undefined);
  assert.equal(observeFact(fact,undefined,NaN,false,false),undefined);
  assert.equal(observe(fact,undefined,true),undefined);
});
test('完整快照展示最终回复才清除；旧快照、引用和用户后续提问保留未读',()=>{
  const reply={messageId:'m',role:'assistant',status:'complete',contentState:'complete',ordinal:'12',text:'完成'};
  const seen=messages=>displayedReply(fact,fact.latestSeq,messages);
  assert.equal(seen([reply]),true);
  assert.equal(displayedReply(fact,'1',[reply]),false);
  assert.equal(seen([{...reply,runId:'another'}]),false);
  assert.equal(seen([{...reply,blocks:[{type:'markdown',contentRef:{}}]}]),false);
  assert.equal(seen([reply,{...reply,role:'user',ordinal:'13'}]),false);
  assert.equal(seen([reply,{...reply,type:'reference',ordinal:'13'}]),false);
});

test('分页目录和详情快照共用服务端基准，翻页不会清除上一页未读',async()=>{
  const {SessionCatalogRead,readSessionMessages}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const catalog=new SessionCatalogRead(), entries=new Map();
  const time=new Date(baseline).toISOString();
  const other={...fact,sessionId:'other',run:{...fact.run,finishedAt:time}};
  const page=async path=>JSON.stringify(path.includes('cursor=') ? {serverTime:time,items:[other]} :
    {serverTime:time,items:[fact],nextCursor:'p2'});
  do {
    await catalog.advance(page);
    for (const f of catalog.facts) {
      const next=observeFact(f,entries.get(f.sessionId),Date.parse(catalog.serverTime),false,false);
      if (next) entries.set(f.sessionId,next);
    }
  } while (!catalog.complete);
  assert.deepEqual([...entries.values()].filter(e=>e.unread).map(e=>e.session),['task']);
  const detail=await readSessionMessages(async()=>JSON.stringify({serverTime:time,session:fact,snapshotSeq:fact.latestSeq,
    messages:{items:[{messageId:'m',role:'assistant',ordinal:'3',status:'complete',contentState:'complete',text:'完成'}]}}),'task','pc','');
  assert.equal(displayedReply(detail.fact,detail.sequence,detail.messages),true);
  assert.equal(observe(detail.fact,entries.get('task'),true).unread,false);
});

test('a loaded contentRef clears the dot only for its own message and every linked block, hidden upgrade rows do not qualify',()=>{
  const reply={messageId:'m',role:'assistant',status:'complete',contentState:'complete',ordinal:'12',
    blocks:[{type:'markdown',contentRef:{version:'1'}},{type:'text',contentRef:{version:'2'}}]};
  const visible=loaded=>displayedReply(fact,fact.latestSeq,[reply],loaded);
  assert.equal(visible((id,b)=>id==='m' && b.contentRef.version==='1'),false);
  assert.equal(visible((id,b)=>id==='other'),false);
  assert.equal(visible((id,b)=>id==='m' && !!b.contentRef),true);
  assert.equal(displayedReply(fact,fact.latestSeq,[{...reply,blocks:[{type:'text',text:'请升级 App 查看完整内容'}]}]),false);
  assert.equal(displayedReply(fact,fact.latestSeq,[{...reply,blocks:[{type:'artifact',artifactId:' '}]}]),false);
});

test('a partial read view can prove a displayed completion but grants no control and cannot verify a stale or unrelated reply',async()=>{
  const {HistoryReadRoute}=await import('../entry/src/main/ets/model/RemoteHistory.ts');
  const route=new HistoryReadRoute(true);
  const answer={messageId:'m',role:'assistant',status:'complete',contentState:'complete',ordinal:'12',runId:'r',text:'ok'};
  const reply={viewVersion:'1',identity:{sessionId:'task',deviceId:'pc'},session:fact,sessionState:'complete',displayState:'complete',
    decisions:{state:'complete'},control:{state:'repairing'},readSeq:fact.latestSeq,readerGeneration:'1',
    activeSnapshotVersion:'9',controlCheckpointVersion:'6',messages:{items:[answer]},tools:{items:[]}};
  const load=async overrides=>route.read(async()=>JSON.stringify({...reply,...overrides}),'task','pc','');
  const page=await load({});
  assert.ok(page.partial);assert.equal(page.control,undefined);assert.equal(page.fact,undefined);assert.equal(page.sequence,undefined);
  const proof=page.verifiedDisplay;
  assert.ok(displayedReply(proof.fact,proof.sequence,page.messages,undefined,proof.partialReply));
  assert.equal(displayedReply(fact,proof.sequence,[{...answer,text:'old'}],undefined,proof.partialReply),false);
  for (const change of [{sessionState:'partial'},{readSeq:'1'},{messages:{items:[answer,{...answer,type:'reference',revision:'1'}]}},
    {messages:{items:[answer,{...answer,role:'user'}]}},{session:{...fact,run:{...fact.run,status:'failed'}}}]) {
    assert.equal((await load(change)).verifiedDisplay,undefined);
  }
  const anonymous={...answer,runId:undefined,createdAt:'2026-12-01T01:00:00Z'};
  assert.equal(displayedReply(fact,proof.sequence,[anonymous],undefined,anonymous),false);
  assert.equal(displayedReply({...fact,run:{...fact.run,startedAt:'2026-12-01T00:59:59Z'}},proof.sequence,[anonymous],undefined,anonymous),true);
});

test('local read state keeps its original watermark on message-only changes, malformed identities are ignored',()=>{
  const original=observe(fact);
  const read=observe({...fact,latestSeq:'90071992547409939'},original,true);
  assert.equal(read.seq,original.seq);assert.equal(read.unread,false);
  assert.equal(observe({...fact,sessionId:' '},undefined),undefined);
  assert.equal(observe({...fact,deviceId:' '},undefined),undefined);
});
