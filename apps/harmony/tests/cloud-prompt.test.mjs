import {analytics} from './fixtures/analytics.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import * as question from '../entry/src/main/ets/model/CloudQuestions.ts';

const page=readFileSync(new URL('../entry/src/main/ets/components/CloudDetailContent.ets',import.meta.url),'utf8');
const section=(start,end)=>{
  const at=page.indexOf(start),stop=page.indexOf(end,at+start.length);
  assert.ok(at>=0 && stop>at,start);
  return page.slice(at,stop);
};
const code=stripTypeScriptTypes('new class {\n'+[
  section('  private syncQuestion()', '  private async recoverCommand('),
  section('  private showQuestion()', '  private largeQuestionText()'),
  section('  private hostVisibilityChanged()', '  private stopStream()'),
  section('  private foreground =', '  aboutToAppear()')
].join('\n')+'\n}');
const first={questionId:'q',runId:'r',version:'1',status:'pending',expiresAt:new Date(5000).toISOString(),options:[{id:'a'},{id:'b'}]};
function setup(){
  const state={now:1000,loads:0,focus:0,scroll:[],timers:new Map()};
  let serial=0;
  const view=runInNewContext(code,{playTapFeedback(){},analytics,...question,Date:{now:()=>state.now,parse:Date.parse},Edge:{Top:'top'},$r:s=>s,
    clearTimeout:id=>state.timers.delete(id),setTimeout:(fn,ms)=>{state.timers.set(++serial,{fn,ms});return serial}});
  Object.assign(view,{hostVisible:true,visible:true,activeWindow:true,snapshotReady:true,questionKey:'',taskId:'task',composerGeneration:0,
    detail:{run:{id:'r',status:'waiting_user'},questions:[{...first}]},questionScroller:{scrollEdge:edge=>state.scroll.push(edge)},
    getUIContext:()=>({getFocusController:()=>({clearFocus:()=>state.focus++})}),
    load:()=>{state.loads++},host:()=>({}),pageBars:{page(){},hide(){}},suspendWatch(){this.activeWindow=false;state.timers.clear()}});
  view.syncQuestion();
  return {view,state};
}

test('defer, back and reopen preserve the current answer; menu, drawer and covers temporarily hide the prompt',()=>{
  const {view,state}=setup();
  assert.equal(view.showQuestion(),true);assert.equal(view.canAnswer(),false);
  view.answerText='draft';view.choices=['a'];assert.equal(view.canAnswer(),true);
  for(const key of ['menuOpen','filesOpen','sharing','deleteConfirmOpen','modelOpen','linkedOpen']){
    view[key]=true;assert.equal(view.showQuestion(),false);
    view[key]=false;assert.equal(view.showQuestion(),true);
  }
  assert.equal(view.handleBack(),true);assert.equal(view.showQuestion(),false);assert.equal(state.focus,1);
  view.hostVisible=false;view.hostVisibilityChanged();view.hostVisible=true;view.hostVisibilityChanged();
  assert.equal(view.showQuestion(),false);assert.equal(state.timers.size,1);
  view.reopenQuestion(first);
  assert.equal(view.showQuestion(),true);assert.equal(view.answerText,'draft');assert.deepEqual(view.choices,['a']);
  view.deferQuestion();view.syncQuestion();assert.equal(view.showQuestion(),false);
  assert.equal(view.handleBack(),false);
});

test('an old question cannot reopen a newer version, and the next question starts at the top with a clean draft',()=>{
  const {view,state}=setup();
  view.questionMounted=true;view.answerText='stale';view.choices=['b'];
  const current={...first,version:'2'};
  view.detail.questions=[current];view.syncQuestion();
  assert.equal(view.answerText,'');assert.equal(view.choices.length,0);assert.deepEqual(state.scroll,['top']);
  assert.equal(state.focus,1);assert.equal(view.showQuestion(),true);
  view.deferQuestion();view.reopenQuestion(first);assert.equal(view.showQuestion(),false);
  view.reopenQuestion(current);assert.equal(view.showQuestion(),true);
  view.submitted=view.questionKey;view.reopenQuestion(current);assert.equal(view.showQuestion(),false);
});

test('returning from the background or drawer expires a question even when the network cannot refresh',()=>{
  for(const drawer of [false,true]){
    const {view,state}=setup();
    if(drawer){view.hostVisible=false;view.hostVisibilityChanged()}else{view.suspendWatch()}
    state.now=5000;
    if(drawer){view.hostVisible=true;view.hostVisibilityChanged()}else view.foreground();
    assert.equal(state.loads,1);assert.equal(view.question,undefined);assert.equal(view.showQuestion(),false);
    assert.equal(state.timers.size,0);assert.equal(question.questionStatus(first,view.clock),'问题已过期');
    view.reopenQuestion(first);assert.equal(view.showQuestion(),false);
  }
});

test('same question resumes expiry after background; disabled controls never accept blank or disallowed answers',()=>{
  const {view,state}=setup();view.answerText='  ';assert.equal(view.canAnswer(),false);
  view.question.inputPolicy={allowText:false,multiple:false};
  view.answerText='text';assert.equal(view.canAnswer(),false);
  view.answerText='';view.choices=['a','b'];assert.equal(view.canAnswer(),false);
  view.choices=['b'];assert.equal(view.canAnswer(),true);
  for(const key of ['sending','stopping','deleting','submitted']){
    view[key]=true;assert.equal(view.canAnswer(),false);view[key]=false;
  }
  view.suspendWatch();state.now=3500;view.foreground();
  const timer=state.timers.values().next().value;
  assert.equal(timer.ms,1501);state.now+=timer.ms;timer.fn();
  assert.equal(view.showQuestion(),false);assert.equal(state.timers.size,0);
});

test('question body follows the available area above the composer, releasing its reserve when the keyboard opens',()=>{
  const {cloudPromptLayout:layout}=question;
  assert.deepEqual(layout(1000,120,false,false),{reserve:120,available:864,body:350});
  assert.deepEqual(layout(616,100,false,false),{reserve:100,available:500,body:220});
  assert.deepEqual(layout(416,100,true,false),{reserve:0,available:400,body:176});
  for(const stacked of [true,false])for(const keyboard of [true,false])for(const height of [150,280,340,414,700]){
    const {reserve,body,available}=layout(height,180,keyboard,stacked);
    assert.ok(reserve>=0 && reserve<=180);assert.equal(reserve+available+16,height);
    if(keyboard)assert.equal(reserve,0);
    assert.ok(body>=64 && body<=350);
    const controls=stacked?180:128;
    if(height>=controls+80)assert.ok(body+controls<=available);
  }
});

test('transparent modal leaves system bars unchanged and uses Android prompt surfaces, glyphs and scrollable options',()=>{
  const overlay=section("      .bindContentCover($$this.linkedOpen", "      .bindContentCover($$this.sharing");
  assert.match(overlay,/HitTestMode.Block/);assert.match(overlay,/bottom:this.promptLayout\(\).reserve\+8/);
  assert.doesNotMatch(overlay,/questionBars|#33000000/);
  const prompt=section('  questionActions()','  private syncCurrentUsage(');
  for(const text of ['app.media.conversation_question_bubble',"SheetIconButton({controlId:'cloud-question-close'",'app.color.session_modal_surface',
    'app.color.primary_action_surface','ConversationChoiceMark','NestedScrollMode.SELF_FIRST','this.questionScroller.scrollEdge(Edge.Bottom)',
    'cloud-question-choice-','layoutWeight(1)','cloud-question-answer','cloud-question-submit'])assert.ok(prompt.includes(text),text);
});
