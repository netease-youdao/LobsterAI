import test from 'node:test';
import assert from 'node:assert/strict';
import { ImageTransform,previewDecodeSize } from '../entry/src/main/ets/model/ImageTransform.ts';
import { searchTasks, highlightTitle } from '../entry/src/main/ets/model/TaskSearch.ts';

test('fitted image zooms about focus, bounds pan and resets on rotation', () => {
  const t = new ImageTransform();
  t.layout(400,200,100,100);
  t.scale(2.5,170,70);
  assert.deepEqual([t.zoom,t.x,t.y],[2.5,45,45]);
  t.pan(-999,999);
  assert.deepEqual([t.x,t.y],[-50,150]);
  t.scale(20,200,100);
  assert.equal(t.zoom,4);
  t.layout(200,400,100,100);
  assert.deepEqual([t.zoom,t.x,t.y],[1,0,0]);
});

test('task search combines title and agent tokens and limits recent titles', () => {
  const tasks = Array.from({length:110},(_,i)=>({id:String(i),title:'Test '+i,agentName:i===0?'Note':''}));
  assert.equal(searchTasks(tasks,' ').length,100);
  assert.deepEqual(searchTasks(tasks,' note   TEST '),[tasks[0]]);
  assert.deepEqual(searchTasks(tasks,'109'),[tasks[109]]);
});

test('search highlights repeated and overlapping matches without changing the title', () => {
  assert.deepEqual(highlightTitle('Test TESTing','te test'), [
    {text:'Test',match:true},{text:' ',match:false},{text:'TEST',match:true},{text:'ing',match:false}
  ]);
});

test('desktop search metadata preserves custom names and only normalizes main-agent aliases',async()=>{
  const {searchSubtitle}=await import('../entry/src/main/ets/model/TaskSearch.ts');
  assert.equal(searchSubtitle('Work.LOCAL','main','Lobster AI'),'Work · 主 Agent');
  assert.equal(searchSubtitle('.local',undefined,undefined),'.local');
  assert.equal(searchSubtitle('Mac.local','helper','Lobster'),'Mac · Lobster');
  assert.equal(searchSubtitle(undefined,'helper',''),'helper');
});

test('search includes recent Agent matches with older title matches and sorts the final rows by instant',()=>{
  const rows=[
    {id:'old',title:'Writer report',updatedAt:'2026-11-01T00:00:00Z'},
    {id:'A',title:'Budget',agentName:'Writer',updatedAt:'2026-12-01T12:00:00+08:00'},
    {id:'B',title:'Writer notes',updatedAt:'2026-12-01T04:00:00Z'},
    {id:'bad',title:'Writer',updatedAt:'unknown'}
  ];
  assert.deepEqual(searchTasks(rows,'writer').map(r=>r.id),['B','A','old','bad']);
  assert.deepEqual(searchTasks(rows,'budget writer').map(r=>r.id),['A']);
  assert.equal(searchTasks([...rows,rows[1]],'writer').length,4);
});

test('file preview bounds decoded pixels for square images and panoramas',()=>{
  assert.deepEqual(previewDecodeSize(2048,2048),{width:2048,height:2048});
  assert.deepEqual(previewDecodeSize(4096,4096),{width:2048,height:2048});
  assert.deepEqual(previewDecodeSize(17000,1),{width:2125,height:1});
  assert.throws(()=>previewDecodeSize(0,32));
});

test('task search blocks only when every visible source fails',async()=>{
  const {blockingSearchError}=await import('../entry/src/main/ets/model/TaskSearch.ts');
  assert.equal(blockingSearchError(true,true,true,false),'');
  assert.equal(blockingSearchError(true,true,false,true),'');
  assert.equal(blockingSearchError(true,true,true,true),'本地任务读取失败，请重试');
  assert.equal(blockingSearchError(false,true,true,true),'任务同步失败');
  assert.equal(blockingSearchError(true,false,false,true),'');
});

test('Unicode search keeps highlight offsets in the original mixed-language title',()=>{
  assert.deepEqual(highlightTitle('İ文-ı', 'i'),[
    {text:'İ',match:true},{text:'文-',match:false},{text:'ı',match:true}
  ]);
  assert.deepEqual(highlightTitle('İ报告', '报告'),[{text:'İ',match:false},{text:'报告',match:true}]);
  assert.equal(searchTasks([{id:'a',title:'Straße'}],'ss').length,0);
  assert.deepEqual(searchTasks([{id:'a',title:'Istanbul',agentName:'Yazıcı'}],'ıstanbul yazici').map(task=>task.id),['a']);
});
test('merged search preserves nanosecond order and distinct source identities',async()=>{
  const {mergeSearchResults}=await import('../entry/src/main/ets/model/TaskSearch.ts');
  const a={id:'a',title:'İ任务',updatedAt:'2026-12-01T04:00:00.123000002Z'};
  const z={...a,id:'z',updatedAt:'2026-12-01T12:00:00.123000001+08:00'};
  const cloud={...a,cloud:true};
  assert.deepEqual(mergeSearchResults([z,a,a],[cloud,cloud],'i任务'),[a,cloud,z]);
});
