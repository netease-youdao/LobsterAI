import {recordingAnalytics} from './fixtures/analytics.mjs';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const page = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets',import.meta.url),'utf8');
const method = page.slice(page.indexOf('  private async submitDeletion('),page.indexOf('  private openFiles()'));
const body = stripTypeScriptTypes('class Screen {\n'+method+'}\nScreen.prototype.submitDeletion');
function fixture(request) {
  const connection = {}, feedback = [];
  const row = {id:'test-session',deviceId:'pc',controlVersion:'7',deletionGuard:{version:'3'}};
  const analytics=recordingAnalytics();
  const submit = runInNewContext(body,{analytics,AppStorage:{get:()=>connection},util:{generateRandomUUID:()=>'key'},
    deleteRemoteSession:request,settingsRequest:()=>{},deletionStopsRun:()=>false});
  const screen = {sessions:[row],deleting:'',deletionAttempt:0,findDesktop:()=>({deviceId:'pc'}),deletionReason:()=>'',
    deletionIds:new Map(),deletedRemote:new Set(),remoteIds:new Set([row.id]),versionsBySession:new Map(),
    sessionAttachments:new Map(),writeDraft(){},refreshUnread(){},tr:value=>value,
    getUIContext:()=>({getPromptAction:()=>({showToast:({message})=>feedback.push({message,loading:screen.deleting})})})};
  return {screen,row,feedback,events:analytics.events,confirm:()=>submit.call(screen,row,connection)};
}

test('confirming deletion rechecks current access and reports why it changed',async()=>{
  let calls=0;
  const f=fixture(async()=>{calls++;});
  f.screen.deletionReason=()=>'网络不可用，联网后可删除。';
  await f.confirm();
  assert.equal(calls,0);
  assert.deepEqual(f.feedback,[{message:'网络不可用，联网后可删除。',loading:''}]);
});

test('a newer task version needs confirmation again even if deletion is still allowed',async()=>{
  let calls=0;
  const f=fixture(async()=>{calls++;});
  f.screen.sessions=[{...f.row,controlVersion:'8'}];
  await f.confirm();
  assert.equal(calls,0);
  assert.deepEqual(f.feedback,[{message:'任务状态已变化，删除尚未完成。',loading:''}]);
});

test('the deletion overlay closes before success or failure feedback',async()=>{
  for (const ok of [true,false]) {
    const f=fixture(async()=>{if(!ok) throw Error('删除已取消，任务已保留。');});
    await f.confirm();
    assert.deepEqual(f.events.map(e=>e.fields.outcome),['started',ok?'completed':'failed']);
    assert.equal(f.events[1].fields.operation,'delete');
    assert.equal(JSON.stringify(f.events).includes(f.row.id),false);
    assert.deepEqual(f.feedback,[{message:ok?'任务已删除':'删除已取消，任务已保留。',loading:''}]);
    assert.equal(f.screen.sessions.length,ok?0:1);
    assert.equal(f.screen.deletionIds.has(f.row.id),!ok);
  }
});

test('a superseded deletion cannot touch another attempt or present stale feedback',async()=>{
  let resolve;
  const f=fixture(()=>new Promise(done=>{resolve=done;}));
  const done=f.confirm();
  f.screen.deletionAttempt++;
  f.screen.deleting='next';
  resolve();
  await done;
  assert.equal(f.screen.deleting,'next');
  assert.equal(f.screen.sessions.length,1);
  assert.deepEqual(f.feedback,[]);
});
