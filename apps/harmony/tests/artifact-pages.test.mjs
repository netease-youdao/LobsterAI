import assert from 'node:assert/strict';
import test from 'node:test';
import {ArtifactPages,localArtifactPages,StaleArtifactPage} from '../entry/src/main/ets/model/ArtifactPages.ts';

const row = id => ({id,versions:[{artifactId:id,name:id,artifactVersion:'1'}]});
const page = (ids,nextCursor=null,snapshotRevision='1') => ({rows:ids.map(row),nextCursor,snapshotRevision});
const noop = () => {};

test('local paging reads 50 records from the initial snapshot; refresh reads current messages', async () => {
  let items = Array.from({length:51},(_,i)=>row('f'+i));
  const read = localArtifactPages(()=>items);
  const first = await read(null); items=[];
  assert.equal(first.rows.length,50);
  assert.equal((await read(first.nextCursor)).rows.length,1);
  assert.deepEqual((await read(null)).rows,[]);
  await assert.rejects(read(first.nextCursor),StaleArtifactPage);
});

test('page retries reuse the failed cursor, refresh replaces all visible pages atomically', async () => {
  const p = new ArtifactPages(), cursors=[];
  let revision='1',fail=false;
  const read = async cursor=>{
    cursors.push(cursor);
    if(cursor && fail) throw Error();
    return cursor ? page(['b','c'],null,revision) : page(['a','b'],'next',revision);
  };
  await p.load('refresh',read,noop);
  fail=true;await p.load('more',read,noop);assert.deepEqual(p.rows.map(r=>r.id),['a','b']);
  fail=false;await p.retry(read,noop);assert.equal(p.rows.length,3);
  revision='2';fail=true;
  const before=p.rows;
  await p.load('refresh',read,noop);assert.equal(p.rows,before);assert.ok(p.error);
  fail=false;await p.retry(read,noop);assert.equal(p.more,false);assert.equal(p.error,'');
  assert.deepEqual(cursors,[null,'next','next',null,'next',null,'next']);
});

test('stale snapshots and repeated cursors restart on retry; empty pages may advance',async()=>{
  for(const bad of [page(['b'],'x'),page(['b'],null,'2')]){
    const p=new ArtifactPages();
    await p.load('refresh',async()=>page([],'x'),noop);
    assert.equal(p.more,true);
    await p.load('more',async()=>bad,noop);assert.ok(p.error);assert.deepEqual(p.rows,[]);
    await p.retry(async cursor=>{assert.equal(cursor,null);return page(['new'],null,'3')},noop);
    assert.deepEqual(p.rows.map(r=>r.id),['new']);
  }
});

test('double taps coalesce and closing a sheet ignores its in-flight response',async()=>{
  const p=new ArtifactPages();let resolve,calls=0;
  const read=()=>{calls++;return new Promise(r=>{resolve=r})};
  const first=p.load('refresh',read,noop);await p.load('refresh',read,noop);
  p.dispose();resolve(page(['late']));await first;
  assert.equal(calls,1);assert.deepEqual(p.rows,[]);
});

test('overlapping pages keep the newer manifest and a successful empty refresh clears removed files', async () => {
  const p = new ArtifactPages();
  const rowAt = revision => ({...row('a'),revision});
  const newest = rowAt('10000000000000001');
  await p.load('refresh',async()=>({rows:[newest],nextCursor:'after-a',snapshotRevision:'7'}),noop);
  await p.load('more',async()=>({rows:[rowAt('9999999999999999')],nextCursor:null,snapshotRevision:'7'}),noop);
  assert.deepEqual(p.rows,[newest]);
  await p.load('refresh',async()=>page([],null,'8'),noop);
  assert.deepEqual(p.rows,[]);assert.equal(p.more,false);assert.equal(p.error,'');
});

test('a retired sheet ignores delayed errors and queued retry taps after reopening the same session', async () => {
  const old = new ArtifactPages();
  await old.load('refresh', async () => page(['first'], 'next'), noop);
  await old.load('more', async () => { throw new Error('offline'); }, noop);
  let rejectRequest;
  let calls = 0;
  const pending = old.retry(() => new Promise((_, reject) => { rejectRequest = reject; }), () => calls++);
  old.dispose();
  const reopened = new ArtifactPages();
  await reopened.load('refresh', async cursor => {
    assert.equal(cursor, null);
    return page(['current']);
  }, noop);
  let obsoleteReads = 0;
  await old.retry(async () => { obsoleteReads++; return page(['obsolete']); }, noop);
  assert.equal(obsoleteReads, 0);
  rejectRequest(new Error('late failure'));
  await pending;
  assert.equal(calls, 1);
  assert.equal(reopened.error, '');
  assert.deepEqual(reopened.rows.map(row => row.id), ['current']);
});

test('overlapping pages cannot roll a manifest back with a zero-padded or absent revision',async()=>{
  const pages=new ArtifactPages();
  const first={...row('a'),revision:'10'};
  await pages.load('refresh',async()=>({rows:[first],nextCursor:'next',snapshotRevision:'2'}),noop);
  await pages.load('more',async()=>({rows:[{...row('a'),revision:'0009'},row('a')],nextCursor:null,snapshotRevision:'2'}),noop);
  assert.equal(pages.rows[0],first);
});

test('a lagging full snapshot or broken file row cannot resurrect older output versions or clear the current list',async()=>{
  const pages=new ArtifactPages(),revision='9007199254740993';
  await pages.load('refresh',async()=>page(['current'],null,revision),noop);
  for(const stale of [page(['obsolete'],null,'9007199254740992'),
    {rows:[{id:'invalid',versions:[]}],nextCursor:null,snapshotRevision:revision}]) {
    await pages.load('refresh',async()=>stale,noop);
    assert.ok(pages.refreshError && pages.error);
    assert.deepEqual(pages.rows.map(r=>r.id),['current']);
    await pages.retry(async cursor=>{assert.equal(cursor,null);return page(['current'],null,revision)},noop);
    assert.equal(pages.error,'');
  }
});
