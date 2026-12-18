import test from 'node:test';
import assert from 'node:assert/strict';
import {activityChart,compactTokens,metricLayout} from '../entry/src/main/ets/model/TokenActivity.ts';

const now = Date.parse('2026-12-08T16:01:00Z');
const sample = [['2026-12-05',4],['2026-12-06',9],['2026-12-08',2],['2026-12-09',3]].map(([date,totalTokens])=>({date,totalTokens}));
test('activity uses Shanghai dates, fills missing dates and measures the latest streak',()=>{
  const chart=activityChart(sample,now,'每日');
  const cells=chart.weeks.flatMap(w=>w.cells);
  assert.equal(cells.length,365);
  assert.equal(cells.at(-1).date,'2026-12-09');
  assert.equal(cells.at(-1).row,2);
  assert.deepEqual([chart.total,chart.peak,chart.streak,chart.longest],[18,9,2,2]);
  assert.equal(cells.at(-3).value,0);
  assert.equal(activityChart([],now,'每日').peak,0);
});
test('weekly totals respect Monday boundaries, empty days retain an uncolored cell',()=>{
  const chart=activityChart(sample,now,'每周');
  const last=chart.weeks.at(-1).cells;
  assert.deepEqual(last.map(c=>c.value),[5,5,5]);
  assert.deepEqual(last.map(c=>c.level),[0,2,2]);
  assert.equal(chart.weeks.at(-2).cells.at(-1).value,13);
  assert.equal(last[2].description,'2026年12月7日 当周使用了 5 个 Token');
});
test('cumulative starts at the year window, deduplicates dates, clamps negatives and rejects invalid counts',()=>{
  const chart=activityChart([...sample,{date:'2025-01-01',totalTokens:300},{date:'2026-12-08',totalTokens:-1}],now,'累计');
  assert.equal(chart.weeks.at(-1).cells.at(-1).value,16);
  assert.equal(chart.weeks.at(-1).cells.at(-1).level,4);
  assert.equal(compactTokens(11700),'1.2万');
  assert.throws(()=>activityChart([{date:'2026-12-08',totalTokens:NaN}],now,'每日'));
});

test('English activity uses Android compact units and ISO Monday for weekly details',()=>{
  assert.deepEqual([999,1000,11700,1000000,1000000000].map(n=>compactTokens(n,'en')),['999','1.0K','11.7K','1.0M','1.0B']);
  assert.equal(activityChart(sample,now,'每周','en').weeks.at(-1).cells.at(-1).description,'2026-12-07 used 5 tokens that week');
});

test('metric sizes keep the full number, moving the unit below it only when necessary',()=>{
  const widthAt=size=>4*size;
  assert.deepEqual(metricLayout(122,18,widthAt),{size:26,stacked:false});
  assert.deepEqual(metricLayout(121,18,widthAt),{size:25,stacked:false});
  assert.deepEqual(metricLayout(86,18,widthAt),{size:17,stacked:false});
  assert.deepEqual(metricLayout(85,18,widthAt),{size:21,stacked:true});
  assert.deepEqual(metricLayout(67,0,widthAt),{size:18,stacked:true});
});
