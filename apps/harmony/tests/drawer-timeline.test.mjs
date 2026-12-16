import test from 'node:test';
import assert from 'node:assert/strict';
import {chronologicalDrawerRows,drawerPage,drawerPageSize,nextDrawerPages} from '../entry/src/main/ets/model/DrawerTimeline.ts';

test('drawer uses local calendar days, including the seventh day and undated active tasks',()=>{
  const now = new Date(2026,2,9,0,1);
  const tasks = [0,1,2,7,8].map(n=>({id:String(n),updatedAt:new Date(2026,2,9-n,0,0).toISOString()}));
  tasks.push({id:'waiting',runStatus:'waiting_input'},{id:'missing'});
  const page=drawerPage(tasks,25,now);
  assert.deepEqual(page.sections.map(s=>[s.label,s.items.map(t=>t.id)]),[
    ['今天',['0','waiting']],['昨天',['1']],['2–7 天前',['2','7']],['更早',['8','missing']]
  ]);
});

test('distinct sessions are sorted before taking 25, and the newer duplicate wins',()=>{
  const rows=Array.from({length:26},(_,i)=>({id:String(i),updatedAt:new Date(2026,2,i+1).toISOString()}));
  const now=new Date(2026,2,31);
  const latest={id:'0',updatedAt:now.toISOString()};
  const first=drawerPage([...rows,latest],drawerPageSize,now);
  assert.equal(first.more,true);
  assert.equal(first.sections.flatMap(s=>s.items).length,25);
  assert.equal(first.sections[0].items[0],latest);
  assert.equal(drawerPage([...rows,latest],50,now).more,false);
});

test('unified drawer preserves desktop and cloud tasks sharing the same id',()=>{
  const now=new Date(2026,11,9,12),desktop={id:'shared',updatedAt:new Date(2026,11,9,9).toISOString()};
  const cloud={...desktop,cloud:true,updatedAt:new Date(2026,11,9,10).toISOString()};
  const page=drawerPage([desktop,cloud],2,now,row=>(row.cloud?'cloud/':'desktop/')+row.id);
  assert.deepEqual(page.sections[0].items,[cloud,desktop]);
});

test('unified drawer loads the newer tail first beyond one day, otherwise both available sources',()=>{
  const start=Date.UTC(2026,11,9),row=ms=>({id:String(ms),updatedAt:new Date(start+ms).toISOString()});
  const cloud=[row(200000000),row(0)],sameDay=[row(86400000)],later=[row(86401000)];
  assert.deepEqual(nextDrawerPages(true,cloud,true,later),{cloud:false,desktop:true});
  assert.deepEqual(nextDrawerPages(true,later,true,cloud),{cloud:true,desktop:false});
  assert.deepEqual(nextDrawerPages(true,cloud,true,sameDay),{cloud:true,desktop:true});
  assert.deepEqual(nextDrawerPages(true,[...cloud,{id:'undated'}],true,later),{cloud:false,desktop:true});
  assert.deepEqual(nextDrawerPages(true,[],false,[]),{cloud:true,desktop:false});
  assert.deepEqual(nextDrawerPages(false,[],true,later),{cloud:false,desktop:true});
});

test('paging either drawer source appends older rows without moving the visible prefix',()=>{
  const now = new Date('2026-12-11T12:00:00Z');
  const dated = (id, days, cloud) => ({id, cloud, updatedAt:new Date(+now-days*86400000).toISOString()});
  const cloud = [dated('cloud-new',1,true),dated('cloud-old',10,true)];
  const desktop = [dated('desktop-new',3,false),dated('desktop-old',7,false)];
  const keys = (remote,more) => drawerPage(chronologicalDrawerRows(cloud,remote,true,more),100,now)
    .sections.flatMap(section => section.items.map(row => row.id));
  const first = keys(desktop,true);
  assert.deepEqual(first,['cloud-new','desktop-new','desktop-old']);
  const second = keys([...desktop,dated('desktop-next',9,false)],false);
  assert.deepEqual(second,[...first,'desktop-next','cloud-old']);
  const noDate = [{id:'finished'},{id:'active',runStatus:'waiting_user'}];
  assert.deepEqual(chronologicalDrawerRows(cloud,noDate,true,false).filter(row => !row.cloud).map(row=>row.id),['active']);
});
