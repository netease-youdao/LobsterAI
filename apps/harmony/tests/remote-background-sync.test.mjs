import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {backgroundHarness} from './fixtures/remote-background-sync.mjs';

function setup(){
  const {RemoteBackgroundSync,state,tick}=backgroundHarness();
  const start=(refresh=async()=>true,language='zh-Hans',onSessionRead)=>{
    const sync=new RemoteBackgroundSync();
    sync.start({abilityInfo:{bundleName:'example',name:'EntryAbility'}},language,{origin:'https://example'},()=>true,refresh,onSessionRead);
    return sync;
  };
  return {state,tick,start};
}

test('background receipt hints reach the same read tracker without forcing an extra snapshot',async()=>{
  const {state,start}=setup(), events=[];
  const sync=start(undefined,undefined,h=>events.push(h.type));
  await setImmediate();
  const stream=state.streams[0];
  for(const type of ['session.read.flush','session.read.changed','session.read.reconcile']) stream.hint({type});
  assert.ok(![...state.timers.values()].some(t=>t.ms===250));
  sync.stop();
  stream.hint({type:'session.read.changed'});
  assert.deepEqual(events,['session.read.flush','session.read.changed','session.read.reconcile']);
});

test('a stuck read cannot outlive the shorter of the system grant and 30 seconds',async()=>{
  for(const budget of [6500,180000,0]){
    const {state,tick,start}=setup();
    state.budget=budget;
    const sync=start(()=>new Promise(()=>{}));
    if(budget){
      tick(Math.min(budget,30000));
      assert.ok(state.streams[0].closed);
    }else assert.equal(state.streams.length,0);
    assert.equal(sync.active(),false);
    state.expire();
    assert.deepEqual(state.cancelled,[1]);
    assert.equal(state.timers.size,0);
  }
});

test('realtime hints coalesce without concurrent reads and polling resumes after the burst',async()=>{
  const {state,tick,start}=setup();
  let count=0,release;
  start(async()=>{if(++count===1) await new Promise(resolve=>release=resolve);return true});
  const stream=state.streams[0];
  const burst=()=>{for(let i=0;i<10;i++)stream.hint({type:'catalog.changed'})};
  burst();
  assert.equal(count,1);
  release();await setImmediate();
  await tick(250);
  assert.equal(count,2);
  burst();await tick(250);await tick(2000);
  assert.equal(count,4);
  stream.hint({type:'access.revoked'});
  assert.equal(state.timers.size,0);
  assert.ok(stream.closed);
  assert.equal(state.published.length,0);
});

test('stop button only ends this background window and leaves the unread notification untouched',async()=>{
  const {state,start}=setup();
  state.enabled=true;
  const sync=start();
  await setImmediate();
  const post=state.published[0],sub=state.subscription;
  assert.equal(post.id,4102);
  assert.equal(post.actionButtons[0].title,'停止同步');
  const agent=post.actionButtons[0].wantAgent;
  assert.equal(agent.actionType,4);
  assert.equal(agent.wants[0].bundleName,sub.publisherBundleName);
  assert.equal(agent.wants[0].action,sub.events[0]);
  assert.ok(post.autoDeletedTime>Date.now());
  sub.send(null,{event:'unrelated'});
  assert.ok(sync.active());
  sub.send(null,{event:sub.events[0]});
  assert.equal(sync.active(),false);
  assert.ok(sub.closed);
  assert.deepEqual(state.removed,[[4102,post.label]]);
  assert.deepEqual(state.cancelled,[1]);
  assert.equal(state.timers.size,0);
  assert.ok(state.streams[0].closed);
});

test('a late publish after foreground handoff is withdrawn without cancelling its successor',async()=>{
  const {state,start}=setup();
  state.enabled=true;
  let release;
  state.delay=new Promise(resolve=>release=resolve);
  const old=start();await setImmediate();
  const oldSub=state.subscription;
  old.stop();
  state.delay=undefined;
  const next=start();await setImmediate();
  release();await setImmediate();
  assert.equal(state.published.length,2);
  assert.deepEqual(state.removed,[[4102,state.published[1].label]]);
  assert.notEqual(state.published[0].label,state.published[1].label);
  oldSub.send(null,{event:oldSub.events[0]});
  assert.ok(next.active());
  next.stop();
});

test('a denied transient task grant starts no network work or notification',async()=>{
  const {state,start}=setup();
  state.denied=true;state.enabled=true;
  let reads=0;
  const sync=start(async()=>{reads++;return true});
  await setImmediate();
  assert.equal(sync.active(),false);
  assert.equal(reads,0);
  assert.equal(state.streams.length,0);
  assert.equal(state.timers.size,0);
  assert.equal(state.published.length,0);
});

test('the sync notification respects the selected interface language',async()=>{
  const {state,start}=setup();
  state.enabled=true;
  const sync=start(undefined,'en');
  await setImmediate();
  const post=state.published[0];
  assert.equal(post.actionButtons[0].title,'Stop syncing');
  assert.equal(post.content.normal.title,'Syncing task results');
  assert.match(post.content.normal.text,/30 seconds/);
  sync.stop();
});
