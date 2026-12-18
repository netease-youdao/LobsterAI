import test from 'node:test';
import assert from 'node:assert/strict';
import {sessionActionLayout} from '../entry/src/main/ets/model/SessionActionLayout.ts';

const host={x:0,y:36,width:360,height:700};
const row={x:16,y:280,width:270,height:44};

test('drawer action uses window coordinates once and sits 8 vp below the selected row',()=>{
  assert.deepEqual(sessionActionLayout(row,host,44,10),
    {x:16,y:244,width:270,height:44,menuX:26,menuY:296});
});

test('a disabled action with a wrapped explanation flips above the bottom row',()=>{
  const layout=sessionActionLayout({...row,y:680},host,98,10);
  assert.equal(layout.y,644);
  assert.equal(layout.menuY+98+8,layout.y);
});

test('a tall history card in a short window leaves the delete action reachable',()=>{
  const layout=sessionActionLayout({...row,x:0,y:90,width:420,height:310},{...host,height:260},70,0);
  assert.equal(layout.menuX,12);
  assert.equal(layout.width,336);
  assert.ok(layout.y>=12 && layout.y+layout.height<=248);
  assert.ok(layout.menuY>=12 && layout.menuY+70<=248);
  assert.equal(layout.menuY+70+8,layout.y);
});
