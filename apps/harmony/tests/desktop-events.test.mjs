import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {recordingAnalytics} from './fixtures/analytics.mjs';

const source=name=>readFileSync(new URL('../entry/src/main/ets/components/'+name+'.ets',import.meta.url),'utf8');
function methods(page,bindings,...blocks) {
  const body=blocks.map(([a,b])=>{
    const start=page.indexOf(a),end=page.indexOf(b,start+1);
    assert.ok(start>=0 && end>start,a);
    return page.slice(start,end);
  }).join('\n');
  return runInNewContext(stripTypeScriptTypes('new class {\n'+body+'}'),bindings);
}

test('history records only changed filters and an explicit page request, without device or agent IDs',()=>{
  const analytics=recordingAnalytics();
  const view=methods(source('SessionHistory'),{analytics},['  private nextPage(','  @State listHeight:'],
    ['  private selectFilter(','  @Builder']);
  Object.assign(view,{device:'',agent:'',scroller:{scrollTo(){}},rows:()=>Array(180)});
  view.selectFilter(false,'private-device'); view.selectFilter(false,'private-device');
  view.selectFilter(true,'private-agent'); view.selectFilter(true,'');
  view.selectFilter(false,'');
  view.nextPage(); view.nextPage(true);
  view.syncing=true; view.nextPage(true);
  assert.equal(view.limit,150);
  assert.deepEqual(analytics.events.map(e=>e.fields),[
    {operation:'filter_device',outcome:'selected'},{operation:'filter_agent',outcome:'selected'},
    {operation:'filter_agent',outcome:'all'},{operation:'filter_device',outcome:'all'},
    {operation:'load_more',entry:'history'}
  ]);
  assert.ok(analytics.events.every(e=>e.action==='history_action'));
});

test('opening a history or drawer context menu logs its entry only when the menu appears',()=>{
  const analytics=recordingAnalytics();
  const scrims=[];
  const view=methods(source('SessionActions'),{analytics,$r:key=>key,areaBounds:area=>area,playTapFeedback(){}},
    ['  private showActions(','  private placement(']);
  Object.assign(view,{getUIContext:()=>({getHostContext:()=>({})}),bars:{dialog:(_,scrim)=>scrims.push(scrim)}});
  for(const history of [true,false]) {
    view.showing=false;
    view.history=history;
    const count=analytics.events.length;
    view.showActions({});
    assert.equal(analytics.events.length,count);
    view.actionsAppeared();
    assert.equal(scrims.at(-1),'app.color.session_action_scrim');
  }
  assert.deepEqual(analytics.events.map(e=>e.fields),['history','drawer'].map(entry=>({operation:'open_menu',entry})));
});

function decisions(status) {
  const analytics=recordingAnalytics();
  const view=methods(source('ConversationDecisions'),{playTapFeedback(){},
    analytics,clearTimeout(){},submitted:new Map(),SettingsRejected:class extends Error{},
    settingsRequest:()=>async()=>'{}',readDecisions:async()=>({serverTime:0}),confirmedDecisionBody:()=>({}),
    util:{generateRandomUUID:()=> 'command'},commandErrorMessage:()=> 'error'
  },['  private observe(','  private canRespond('],['  private async send(','  private values(']);
  Object.assign(view,{session:'private-session',deviceId:'private-device',epoch:0,conn:{},caps:{},valid:()=>true,
    getUIContext:()=>({getPromptAction:()=>({showToast(){}})}),tr:s=>s,
    canRespond:()=>!view.busy,requestKey:()=> 'key',refresh(){},
    request:()=>async()=>{
      if(status instanceof Error) throw status;
      return JSON.stringify({commandId:'command',sessionId:view.session,deviceId:view.deviceId,status});
    }});
  return {view,analytics};
}

test('desktop decisions log command receipts once, without approval text, answers or session identifiers',async()=>{
  for(const [decision,status,outcome] of [['approve','applied','accepted'],['deny','expired','rejected'],
    ['answer','queued','accepted'],['cancel','private-status','unknown']]) {
    const {view,analytics}=decisions(status);
    const question=['answer','cancel'].includes(decision);
    const row=question?{questionId:'private-question'}:{approvalId:'private-approval'};
    const type=question?'question_response':'approval_response';
    const first=view.send(row,decision,{text:['private-answer']});
    await view.send(row,decision,{});
    await first;
    assert.deepEqual(analytics.events.map(({action,fields:f})=>[action,f.operation,f.command_type,f.decision,f.stage,f.outcome]),[
      ['remote_command',type,type,decision,'start','started'],['remote_command',type,type,decision,'end',outcome]]);
    const end=analytics.events[1].fields;
    assert.equal(end.command_id,'command');
    assert.equal(end.command_status,outcome==='unknown'?'unknown':status);
    assert.doesNotMatch(JSON.stringify(analytics.events),/private-/);
  }
});

test('desktop command transport errors and stale preflight each close the operation once',async()=>{
  for(const stale of [true,false]) {
    const {view,analytics}=decisions(new Error('private-error'));
    view.valid=()=>!stale;
    await view.send({questionId:'private-question'},'cancel',{});
    assert.deepEqual(analytics.events.map(e=>e.fields.outcome),['started',stale?'cancelled':'failed']);
    assert.doesNotMatch(JSON.stringify(analytics.events),/private-/);
  }
});

test('drawer source marks follow theme and selection for both cloud and computer rows',()=>{
  const view=methods(source('SessionDrawer'),{$r:id=>id},['  private sourceTint(','  @Builder\n  taskRowContent(']);
  Object.assign(view,{selectedId:'computer',selectedCloudId:'cloud'});
  for(const cloud of [false,true]) {
    const row={cloud,id:cloud?'cloud':'computer'};
    view.dark=false;
    assert.equal(view.sourceTint(row),'app.color.profile_secondary');
    view.dark=true;
    assert.equal(view.sourceTint(row),'app.color.ink');
    row.id='other';
    assert.equal(view.sourceTint(row),'app.color.supporting_icon');
    view.dark=false;
    assert.equal(view.sourceTint(row),'app.color.profile_tertiary');
  }
});
