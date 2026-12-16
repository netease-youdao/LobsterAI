import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

function notifications(api = 23) {
  const source=readFileSync(new URL('../entry/src/main/ets/model/SessionNotification.ets',import.meta.url),'utf8')
    .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  const state={badge:0,visible:0,enabled:true,events:[]};
  const manager={
    SlotType:{CONTENT_INFORMATION:1},SlotLevel:{LEVEL_NONE:0},getSlots:async()=>state.slot ? [state.slot] : [],ContentType:{NOTIFICATION_CONTENT_BASIC_TEXT:1},
    getActiveNotifications:async()=>state.last?[{id:4102},...(state.visible?[{id:4101}]:[])]:[],
    isNotificationEnabled:async()=>state.enabled,
    publish:async notification=>{
      assert.equal(notification.id,4101);
      state.visible=notification.badgeNumber;
      state.last=notification;
    },
    cancel:async id=>{assert.equal(id,4101);state.visible=0;},
    setBadgeNumber:async count=>{state.badge=count;}
  };
  const update=runInNewContext(stripTypeScriptTypes(source)+'\nupdateTaskNotification',{
    deviceInfo:{sdkApiVersion:api},feedbackDiagnostics:{recordBadge:(_,entry)=>state.events.push(entry)},
    notificationManager:manager,wantAgent:{OperationType:{START_ABILITY:1},WantAgentFlags:{UPDATE_PRESENT_FLAG:1},
      getWantAgent:async options=>options}
  });
  return {state,manager,notify:count=>update({abilityInfo:{name:'main',bundleName:'test'}},count)};
}

test('a failed permission query or notification publish clears the previous unread badge and allows later updates',async()=>{
  for(const method of ['isNotificationEnabled','publish']){
    const {state,manager,notify}=notifications();
    notify(5);await setImmediate();assert.equal(state.badge,5);
    const original=manager[method];
    manager[method]=async()=>{throw Error('notification service unavailable');};
    notify(3);await setImmediate();
    assert.equal(state.badge,0);assert.equal(state.visible,0);
    manager[method]=original;
    notify(1);await setImmediate();assert.equal(state.badge,1);assert.equal(state.visible,1);
  }
});

test('revoking permission or logging out while a post is in flight cannot resurrect a stale unread count',async()=>{
  const {state,manager,notify}=notifications();
  notify(7);await setImmediate();
  state.enabled=false;notify(6);await setImmediate();
  assert.equal(state.badge,0);assert.equal(state.visible,0);
  state.enabled=true;
  const original=manager.publish;
  let release;
  manager.publish=async payload=>{await new Promise(resolve=>{release=resolve;});await original(payload);};
  const badges=[];
  manager.setBadgeNumber=async count=>{badges.push(count);};
  notify(2);await setImmediate();notify(0);release();await setImmediate();
  assert.deepEqual(badges,[0]);assert.equal(state.visible,0);
});

test('the completed-task summary opens the existing ability without a session or account and remains until read',async()=>{
  const {state,notify}=notifications();
  notify(2);await setImmediate();
  const {content,wantAgent,tapDismissed,isAlertOnce}=state.last;
  assert.equal(content.normal.title,'任务已完成');
  assert.equal(content.normal.text,'有 2 个任务结果待查看');
  assert.deepEqual(JSON.parse(JSON.stringify(wantAgent.wants)),[{bundleName:'test',abilityName:'main'}]);
  assert.equal(wantAgent.requestCode,4101);assert.equal(tapDismissed,false);assert.equal(isAlertOnce,true);
  notify(0);await setImmediate();assert.equal(state.badge,0);assert.equal(state.visible,0);
});

test('an individually disabled content slot clears the existing badge even when app notifications remain enabled',async()=>{
  const {state,notify}=notifications();
  for(const slot of [{enabled:false},{notificationLevel:0},{level:0}]) {
    state.slot=undefined;notify(4);await setImmediate();assert.equal(state.badge,4);
    state.slot={notificationType:1,...slot};notify(2);await setImmediate();
    assert.equal(state.badge,0);assert.equal(state.visible,0);
  }
  state.slot={notificationType:2,enabled:false};notify(3);await setImmediate();assert.equal(state.badge,3);
});

test('a disabled launcher badge leaves the summary available and a current channel level supersedes the legacy field',async()=>{
  const {state,notify}=notifications();
  state.slot={notificationType:1,badgeFlag:false,notificationLevel:2,level:0};
  notify(3);await setImmediate();
  assert.equal(state.last.content.normal.text,'有 3 个任务结果待查看');
  assert.equal(state.last.badgeNumber,0);
  assert.equal(state.badge,0);
  assert.equal(state.events.find(e=>e.event==='permission').badge,false);
  assert.ok(state.events.some(e=>e.event==='posted'));
});

test('feedback snapshots count only the task summary, excluding sync notifications, and never cancel on diagnostic failure',async()=>{
  const {state,manager,notify}=notifications();
  notify(4);await setImmediate();
  assert.equal(state.events.at(-1).active,1);
  notify(0);await setImmediate();
  assert.equal(state.events.at(-1).active,0);
  manager.getActiveNotifications=async()=>{throw Error('unavailable')};
  notify(2);await setImmediate();
  assert.equal(state.badge,2);
  assert.equal(state.visible,2);
  assert.equal(state.events.at(-1).event,'posted');
});

test('an API 12 channel with notifications disabled never reads the newer level field',async()=>{
  const {state,notify}=notifications(12);
  state.slot={notificationType:1,level:0,get notificationLevel(){throw Error('unavailable')}};
  notify(3);await setImmediate();
  assert.ok(state.events.some(e=>e.event==='blocked'));
  assert.equal(state.badge,0);
  assert.equal(state.last,undefined);
});
