import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import {
  scheduleSupport, registeredScheduleClient, canSchedule, planAction, desktopRule, scheduleIntent,
  checkedPreview, runSchedule, historyPath, validateHistory, ScheduleFailure
} from '../entry/src/main/ets/model/DesktopSchedules.ts';

const target = {version:1,dataSpaceId:'scope',dataGeneration:'9007199254740993'};
const headers = {Authorization:'Bearer test','X-Remote-Device-Credential':'registered',
  'X-Remote-Data-Space-Id':target.dataSpaceId,'X-Remote-Data-Generation':target.dataGeneration};
const now = Date.parse('2027-01-01T00:00:00.000Z');
const at = '2027-01-02T00:00:00.000Z';
const binding = {bindingId:'b',bindingVersion:'5',accountEpoch:'9007199254740994',mode:'manage'};
const access = {binding,serverTime:new Date(now).toISOString(),supported:true,online:true,
  actions:['list','get','runs','preview','create','update','runNow','stopRun','setEnabled','delete']};
const original = {scheduleId:'a',name:'Daily',message:'body',revision:'r1',enabled:false,activityRevision:'a6',
  allowedActions:['get','runs','update','resume','runNow','delete']};
const agent = {enabled:true,workspaceAvailable:true,defaultWorkspaceId:'home',agentId:'main',version:'7'};

test('requires registered phone and exact generation. History is independent of personal schedule access',()=>{
  const valid = h => registeredScheduleClient('https://service','phone','account',h);
  assert.equal(valid(headers),true);
  for (const name of Object.keys(headers)) assert.equal(valid({...headers,[name]:''}),false);
  assert.equal(registeredScheduleClient('http://127.0.0.1','local','local',headers),false);
  const capabilities = ['sync_target_v1','automation_history_read_v1','automation_follow_up_v1'];
  const caps = () => JSON.stringify({syncTarget:target,capabilities,features:{textInput:true,sessionControl:true}});
  assert.deepEqual(scheduleSupport(caps(),headers),{plans:false,results:true,follow:true});
  capabilities.push('desktop_schedules_v1');
  assert.equal(scheduleSupport(caps(),headers).plans,true);
  assert.deepEqual(scheduleSupport(caps(),{...headers,'X-Remote-Data-Generation':'1'}),{plans:false,results:false,follow:false});
  assert.equal(scheduleSupport('{}',headers).plans,false);
});

test('only discovery opts in while a rejected write never replays via token renewal',async()=>{
  const src = readFileSync(new URL('../entry/src/main/ets/model/RemoteJsonRequest.ets',import.meta.url),'utf8')
    .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  const conn = {origin:'https://service',headers,accountOwner:'account',owner:'phone'};
  const active = {remoteInputConnection:conn,businessConnection:{owner:'account',origin:conn.origin}};
  const calls=[];
  const request = runInNewContext(stripTypeScriptTypes(src+'\nrequestRemoteJson'),{
    AppStorage:{get:key=>active[key]},businessAuthorizationExpiring:()=>false,http:{
      RequestMethod:{GET:'GET',POST:'POST'},HttpDataType:{STRING:1},createHttp:()=>({
        request:async(url,options)=>{calls.push(options); return {responseCode:401,result:'{}'};},destroy(){}
      })
    }
  });
  await request(conn,'/api/remote/v1/capabilities').catch(()=>{});
  await request(conn,'/api/remote/v1/connection-tickets','{}');
  await request(conn,'/api/remote/v1/devices/desktop/desktop-schedules/operations','{}');
  assert.equal(calls.length,3);
  assert.equal(calls[0].header['X-Remote-Automation-History'],'automation_history_v1');
  assert.equal(calls[0].header['X-Remote-Desktop-Schedules'],'desktop_schedules_v1');
  assert.equal(calls[1].header['X-Remote-Desktop-Schedules'],undefined);
  assert.equal(calls[2].header['X-Remote-Desktop-Schedules'],undefined);
});

test('permissions require control, schedule binding, device and task action, and current run',()=>{
  assert.equal(canSchedule({...access,binding:undefined},'get',true,original),false);
  assert.equal(canSchedule({...access,binding:{...binding,mode:'view'}},'get',false,original),true);
  assert.equal(canSchedule({...access,binding:{...binding,mode:'view'}},'runNow',true,original),false);
  assert.equal(canSchedule(access,'resume',false,original),false);
  assert.equal(canSchedule(access,'resume',true,original),true);
  assert.equal(canSchedule(access,'pause',true,original),false);
  assert.equal(canSchedule(access,'delete',true,{...original,runningRunId:'running'}),false);
  assert.deepEqual(planAction(original,'delete'),{type:'delete',scheduleId:'a',expectedRevision:'r1',expectedActivityRevision:'a6',confirmDelete:true});
  assert.equal(planAction({...original,runningRunId:'one'},'stopRun').expectedRunId,'one');
  assert.throws(()=>planAction(original,'stopRun'));
});

test('explicit instants, interval anchors and five-field rules preserve exact schedule and state in preview',()=>{
  const once = desktopRule('at','','','2027-01-02T08:00:00+08:00','',now);
  const every = desktopRule('every','','',at,'525600',now);
  const cron = desktopRule('cron','0 9 * * 1-5','Asia/Shanghai','','',now);
  assert.deepEqual(once,{kind:'at',at});
  assert.deepEqual(every,{kind:'every',anchorMs:Date.parse(at),everyMs:31536000000});
  assert.throws(()=>desktopRule('every','','',at,'525601',now));
  assert.throws(()=>desktopRule('at','','','2027-02-30T12:00:00Z','',now));
  assert.throws(()=>desktopRule('at','','','2027-11-07T01:30:00','',now));
  assert.throws(()=>desktopRule('cron','* * * * * *','UTC','','',now));
  for (const schedule of [once,every,cron]) {
    const draft = scheduleIntent(undefined,' title ','do this',false,agent,undefined,schedule);
    assert.deepEqual(draft.value.agent,{agentId:'main',version:'7',defaultWorkspaceId:'home'});
    const preview = {previewId:'p',validUntil:at,timeZone:'Asia/Shanghai',enabled:false,schedule,nextRunTimes:[at]};
    assert.equal(checkedPreview(draft,preview,now),preview);
    assert.throws(()=>checkedPreview(draft,{...preview,enabled:true},now));
    assert.throws(()=>checkedPreview(draft,{...preview,schedule:{...schedule,at:'',expr:'',anchorMs:0}},now));
    assert.throws(()=>checkedPreview(draft,preview,Date.parse(at)));
  }
  assert.deepEqual(scheduleIntent(original,' Edited ','body',true,undefined,undefined,undefined).patch,{name:'Edited'});
  assert.throws(()=>scheduleIntent(undefined,'A','中'.repeat(5500),true,agent,undefined,cron));
});

test('unmatched result, other kinds and ambiguous history cannot be substituted',()=>{
  const ref = {id:'result',sourceId:'source',revision:'4'};
  assert.equal(historyPath('desk',undefined,ref),'/api/remote/v1/automation-history/result?deviceId=desk&actions=1&sourceId=source');
  const item = {id:'result',revision:'5',kind:'scheduled',status:'success'};
  assert.equal(validateHistory(item,ref),true);
  assert.equal(validateHistory({...item,id:'another'},ref),false);
  assert.equal(validateHistory({...item,kind:'im'},ref),false);
});

function operation(responses,change=false) {
  const calls=[],events=[];
  let current = true;
  const input = {id:'op',issuedAt:now,type:'delete',scheduleId:'a'};
  const journal = {save:async p=>events.push('save:'+p.id),clear:async id=>events.push('clear:'+id)};
  const run = runSchedule(async (path,body)=>{
    calls.push({path,body}); events.push(body?'post':'get');
    if(change) current=false;
    const response=responses.shift();
    if(response instanceof Error) throw response;
    return JSON.stringify({operationId:'op',statusVersion:'1',...response});
  },()=>current,'desk',access,true,planAction(original,'delete'),input,journal,()=>now,async()=>{},status=>events.push(status));
  return {calls,events,run};
}
test('lost admission reply and out-of-order versions resolve by original id without a second POST',async()=>{
  const op=operation([new Error('timeout'),{status:'accepted',statusVersion:'3'},
    {status:'applied',statusVersion:'2'},{status:'applied',statusVersion:'4',result:{deleted:true}}]);
  assert.deepEqual(JSON.parse(await op.run),{deleted:true});
  assert.deepEqual(op.events,['save:op','post','get','accepted','get','get','clear:op']);
  const body=JSON.parse(op.calls[0].body);
  assert.equal(body.accountEpoch,binding.accountEpoch);
  assert.equal(Date.parse(body.expiresAt)-Date.parse(body.issuedAt),60000);
  assert.equal(body.confirmDelete,true);
  assert.equal(op.calls.filter(c=>c.body).length,1);
  assert.ok(op.calls.slice(1).every(c=>c.path==='/api/remote/v1/desktop-schedule-operations/op'));
});
test('pending, wrong operation, business rejection and stale identity cannot be shown as saved',async()=>{
  for(const [response,code] of [[{status:'reconciling'},47307],[{status:'applied',operationId:'other'},47300],
    [{status:'rejected',error:{code:47301}},47301]]) {
    const op=operation([response]);
    await assert.rejects(op.run,e=>e instanceof ScheduleFailure && e.code===code);
    assert.equal(op.events.includes('clear:op'),code===47301);
  }
  const changed=operation([{status:'applied'}],true);
  await assert.rejects(changed.run,e=>e.code===47039);
  assert.equal(changed.events.includes('clear:op'),false);
});
