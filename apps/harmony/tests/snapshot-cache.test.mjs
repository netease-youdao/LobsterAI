import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createSnapshots,writeSnapshot,readSnapshot,snapshotBytes,deleteSnapshots,compactSnapshotsDatabase,truncateSnapshotJournal} from '../entry/src/main/ets/model/SnapshotSql.ts';
import {missingFromCatalogWindow,readSessionMessages} from '../entry/src/main/ets/model/RemoteHistory.ts';
import {openCache} from './fixtures/conversation-cache.mjs';

test('partial catalog pruning preserves equal timestamps, older sessions and unknown dates until the full list arrives',()=>{
  const rows=['2026-10-06','2026-10-05','2026-10-04','unknown'].map((updatedAt,id)=>({id:String(id),updatedAt}));
  const current=[{id:'seen',updatedAt:'2026-10-05'}];
  assert.deepEqual(missingFromCatalogWindow(rows,current,false),[rows[0]]);
  assert.deepEqual(missingFromCatalogWindow(rows,[{id:'seen'}],false),[]);
  assert.deepEqual(missingFromCatalogWindow(rows,[rows[0]],true),rows.slice(1));
});

const time='2026-12-16T00:00:00Z';
const completed={deviceId:'pc',sessionId:'s',latestSeq:'10',controlVersion:'2',
  run:{runId:'r',status:'succeeded',statusVersion:'2',finishedAt:'2026-12-16T00:01:00Z'}};
const receipt={deviceId:'pc',sessionId:'s',runId:'r'};
test('离线展示后重开数据库仍可上传，确认只清除当前账号、设备及同次运行的待发回执',t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  const {cache}=openCache(sqlite);
  for (const scope of ['A','B']) {
    cache.observe(scope,[completed],time,'',false);
    cache.observe(scope,[completed],undefined,'',true);
  }
  const restored=openCache(sqlite).cache;
  assert.equal(restored.readEntries('A').get('s').pendingRead,true);
  assert.equal(restored.applyReadReceipts('A',[{...receipt,deviceId:'other'},{...receipt,runId:'other'}]),false);
  assert.equal(restored.applyReadReceipts('A',[receipt]),true);
  assert.equal(restored.applyReadReceipts('A',[receipt]),false);
  assert.equal(openCache(sqlite).cache.readEntry('A','s').pendingRead,false);
  assert.equal(restored.readEntry('B','s').pendingRead,true);
  assert.deepEqual([...restored.unread('A','done')],[]);
});
test('提前到达的推送等到匹配完成才生效，查询应答、失败、其他账号、删除的会话不串用',t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  const {cache}=openCache(sqlite);
  const ids=['s','query','wrong','removed','failed'];
  cache.applyReadReceipts('A',[{...receipt,sessionId:'query'}]);
  cache.applyReadReceipts('A',[receipt,{...receipt,sessionId:'wrong',deviceId:'other'},
    {...receipt,sessionId:'removed'},{...receipt,sessionId:'failed'}],true);
  cache.forgetSession('A','removed','pc');
  cache.observe('A',[{...completed,run:{...completed.run,status:'running',statusVersion:'1'}}],time,'',false);
  cache.observe('A',ids.map(sessionId=>({...completed,sessionId,
    run:sessionId==='failed'?{...completed.run,status:'failed'}:completed.run})),time,'',false);
  assert.deepEqual([...cache.unread('A','done')].sort(),['query','removed','wrong']);
  assert.deepEqual([...cache.unread('A','failed')],['failed']);
  cache.observe('B',[completed],time,'',false);
  assert.deepEqual([...cache.unread('B','done')],['s']);
});
test('设备失去权限时也清除目录外待发回执和早到推送，保留其他设备及账号的进度',t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  const {cache}=openCache(sqlite);
  const page=[completed,{...completed,deviceId:'tablet',sessionId:'tablet-session'}];
  for (const scope of ['A','B']) {
    cache.observe(scope,page,time,'',false);
    cache.observe(scope,page,undefined,'',true);
    cache.applyReadReceipts(scope,[{...receipt,sessionId:'early'}],true);
  }
  assert.equal(cache.forgetDeviceReads('A',['pc']),true);
  assert.equal(cache.forgetDeviceReads('A',['pc']),false);
  assert.equal(cache.readEntry('A','s'),undefined);
  assert.equal(cache.readEntry('A','tablet-session').pendingRead,true);
  assert.equal(cache.readEntry('B','s').pendingRead,true);
  for (const scope of ['A','B']) cache.observe(scope,[{...completed,sessionId:'early'}],time,'',false);
  assert.equal(cache.readEntry('A','early').unread,true);
  assert.equal(cache.readEntry('B','early').unread,false);
});
test('目录补查仅收集新出现的未读运行，事务回滚不消费提前推送或发起补查',t=>{
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  const {cache}=openCache(sqlite);
  cache.applyReadReceipts('A',[receipt],true);
  const checks=[];
  const page=[completed,{...completed,sessionId:'new'},{...completed,sessionId:'stop'}];
  const observe=facts=>cache.observe('A',facts,time,'',false,true,checks);
  sqlite.exec("CREATE TRIGGER fail_read BEFORE INSERT ON read_entries WHEN NEW.session='stop' BEGIN SELECT RAISE(ABORT,'failed'); END");
  assert.throws(()=>observe(page),/failed/);
  assert.deepEqual(checks,[]);
  assert.equal(cache.readEntries('A').size,0);
  observe(page.slice(0,2));
  observe(page.slice(0,2));
  observe([{...page[1],controlVersion:'3'}]);
  assert.deepEqual(checks,[{...receipt,sessionId:'new'}]);
  assert.deepEqual([...cache.unread('A','done')],['new']);
  observe([{...page[1],latestSeq:'12',controlVersion:'4',run:{...completed.run,runId:'r2'}}]);
  assert.deepEqual(checks[1],{...receipt,sessionId:'new',runId:'r2'});
  assert.equal(cache.applyReadReceipts('A',[checks[0]]),false);
  assert.equal(cache.applyReadReceipts('A',[checks[1]]),true);
});

test('updating a ready Agent directory retires only its removed agents and prunes snapshots, history and unread badges atomically',()=>{
  const sqlite=new DatabaseSync(':memory:');
  const {cache,store}=openCache(sqlite);
  const session=(id,deviceId,agentId)=>({id,deviceId,agentId,title:id,messages:[]});
  const rows=[session('one','pc','deleted'),session('two','pc','main'),session('three','other','deleted'),session('four','pc','history-only')];
  try {
    for (const scope of ['alice','bob']) {
      cache.saveCatalog(scope,rows.slice(1));
      cache.saveCatalogPage(scope,[rows[0]]);
      for (const row of rows) {
        cache.save(scope,row.deviceId,row.id,{sequence:'1'},0);
        store.executeSync('INSERT INTO read_entries VALUES(?,?,?,?,?)',[scope,row.id,'{}','done',1]);
      }
      assert.deepEqual([...cache.reconcileAgentIds(scope,'pc',['main','deleted'])],[]);
    }
    sqlite.exec("CREATE TRIGGER fail_snapshot BEFORE DELETE ON snapshots BEGIN SELECT RAISE(ABORT,'failed'); END");
    assert.throws(()=>cache.reconcileAgentIds('alice','pc',['main']),/failed/);
    assert.equal(cache.catalog('alice').length,4);
    sqlite.exec('DROP TRIGGER fail_snapshot');
    assert.deepEqual([...cache.reconcileAgentIds('alice','pc',['main'])],['deleted']);
    assert.deepEqual([...cache.catalog('alice')].map(row=>row.id).sort(),['four','three','two']);
    assert.deepEqual([...cache.unread('alice','done')].sort(),['four','three','two']);
    assert.equal(cache.read('alice','pc','one'),undefined);
    assert.ok(cache.read('alice','other','three'));
    assert.equal(cache.catalog('bob').length,4);
    assert.ok(cache.read('bob','pc','one'));
  } finally { sqlite.close(); }
});

test('disk snapshots isolate owners, devices and sessions and never replace a newer sequence',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(createSnapshots);
    const save=db.prepare(writeSnapshot), read=db.prepare(readSnapshot);
    const key=['owner','pad','s'];
    save.run(...key,'9999999999999999999','旧');
    save.run(...key,'10000000000000000000','新');
    save.run(...key,'9999999999999999999','迟到');
    assert.equal(read.get(...key).body,'新');
    for (const other of [['other','pad','s'],['owner','phone','s'],['owner','pad','t']]) {
      assert.equal(read.get(...other),undefined);
      save.run(...other,'1','A');
    }
    assert.equal(Object.values(db.prepare(snapshotBytes).get())[0],6);
    db.exec('DELETE FROM snapshots');
    assert.equal(Object.values(db.prepare(snapshotBytes).get())[0],0);
  } finally { db.close(); }
});
test('validated snapshots retain the decimal sequence with leading zeroes normalized',async()=>{
  const load=seq=>readSessionMessages(async()=>JSON.stringify({snapshotSeq:seq,session:{sessionId:'s',deviceId:'d'},messages:{items:[]}}),'s','d','');
  assert.equal((await load('00000')).sequence,'0');
  assert.equal((await load('00012345678901234567890')).sequence,'12345678901234567890');
  await assert.rejects(load(23));
});

test('clearing snapshots reclaims SQLite pages and the WAL while retaining the catalog',()=>{
  const directory=mkdtempSync(join(tmpdir(),'lobster-snapshot-test-'));
  const path=join(directory,'test.db');
  const db=new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode=WAL');
    db.exec(createSnapshots);
    db.exec("CREATE TABLE catalogs(body TEXT); INSERT INTO catalogs VALUES ('session')");
    db.prepare(writeSnapshot).run('owner','pad','s','1','a'.repeat(1024*1024));
    db.prepare(truncateSnapshotJournal).get();
    const before=statSync(path).size;
    db.exec('BEGIN');
    db.exec(deleteSnapshots);
    db.exec('COMMIT');
    db.exec(compactSnapshotsDatabase);
    db.prepare(truncateSnapshotJournal).get();
    assert.equal(statSync(path+'-wal').size,0);
    assert.ok(statSync(path).size<before);
    assert.equal(db.prepare('SELECT body FROM catalogs').get().body,'session');
    assert.equal(Object.values(db.prepare(snapshotBytes).get())[0],0);
  } finally {
    db.close();
    rmSync(directory,{recursive:true,force:true});
  }
});
