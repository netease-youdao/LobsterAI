import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {decisionKey,decisionProjection,validAnswer} from '../entry/src/main/ets/model/RemoteDecisions.ts';

const source=readFileSync(new URL('../entry/src/main/ets/components/ConversationDecisions.ets',import.meta.url),'utf8');
function between(a,b) {
  const start=source.indexOf(a),end=source.indexOf(b,start+1);
  assert.ok(start>=0 && end>start,a);
  return source.slice(start,end);
}
const Panel=runInNewContext(stripTypeScriptTypes('class Panel {\n'+
  between('  private setReplyFocus','  private panel:')+
  between('  private values(','  private title(')+
  between('  private nextLabel(','  private promptCanExpand(')+
  between('  private decisionStatus(','  @Builder')+'}\nPanel'),
  {decisionKey,decisionProjection,playTapFeedback(){},validAnswer,Edge:{Top:1}});
function fixture() {
  const options=[{label:'A'},{label:'B'}];
  const questions=[{questionId:'one',options,isOther:true},{questionId:'two',options,multiSelect:true,isOther:true,allowSkip:true},
    {questionId:'three',options}];
  const d={questionId:'q',questionVersion:'1',runId:'r',questions,remoteAllowed:true,expiresAt:'2050-01-01T00:00:00Z'};
  const sent=[],focus=[];
  const state=Object.assign(new Panel(),{
    step:0,selected:decisionKey(d),choices:new Map(),other:new Map(),panel:{scrollEdge(){}},tr:s=>s,
    canRespond(){return !this.busy && !this.pending && !this.stale;},
    send(row,action,answers){this.busy=true;sent.push(JSON.parse(JSON.stringify(answers)));},
    onReplyFocus:v=>focus.push(v), getUIContext:()=>({getFocusController:()=>({clearFocus(){}})}),
    now:()=>0,view:{ready:true,run:'r'},run:'r',baseline:true,
    device:{connectionStatus:'online',remoteEnabled:true,grant:{status:'active',permissions:['sessions:control']}},
    caps:{projectionVersions:[5],capabilities:['question_response_v1']}
  });
  return {state,d,sent,focus,questions};
}

test('desktop question input and single choice are exclusive and dismiss the reply keyboard',()=>{
  const {state:s,d,focus,questions:[q]}=fixture();
  s.setReplyFocus(true);
  s.writeReply(d,q,'  文字  ');
  assert.deepEqual([...s.values(q)],['文字']);
  s.toggle(d,q,'B');
  assert.deepEqual(focus,[true,false]);
  assert.deepEqual([...s.values(q)],['B']);
  s.writeReply(d,q,'字'.repeat(1334));
  assert.equal(s.canAdvance(d,q),false);
  s.advance(d,q,false);
  assert.equal(s.step,0);
  s.writeReply(d,q,'字'.repeat(1333));
  assert.equal(s.canAdvance(d,q),true);
});
test('stepper keeps answers, prevents stale actions and returns to unanswered required questions',()=>{
  const {state:s,d,sent,questions:[a,b,c]}=fixture();
  s.goTo(d,1);
  s.toggle(d,b,'B');s.toggle(d,b,'A');s.writeReply(d,b,'B');
  assert.deepEqual([...s.values(b)],['A','B']);
  s.writeReply(d,b,' custom ');
  s.advance(d,b,false);
  assert.equal(s.nextLabel(d),'提交');
  s.toggle(d,c,'A');
  assert.equal(s.nextLabel(d),'去答第 1 题');
  s.advance(d,c,false);
  assert.equal(s.step,0);
  s.toggle(d,a,'A');
  s.advance(d,a,false);
  s.advance(d,a,false);
  assert.equal(s.step,1);
  s.advance(d,b,false);
  s.advance(d,c,false);
  s.advance(d,c,false);
  assert.deepEqual(sent,[{one:['A'],two:['A','B','custom'],three:['A']}]);
});
test('skip clears only the optional question and a stale or folded card cannot change answers',()=>{
  const {state:s,d,questions:[a,b]}=fixture();
  s.advance(d,a,true);assert.equal(s.step,0);
  for(const key of ['folded','pending','busy','stale']) {
    s[key]=true;s.toggle(d,a,'A');s.writeReply(d,a,'text');
    assert.equal(s.values(a).length,0);s[key]=false;
  }
  s.toggle({...d,questionVersion:'2'},a,'B');
  assert.equal(s.values(a).length,0);
  s.toggle(d,a,'A');s.advance(d,a,false);
  assert.equal(s.canAdvance(d,b),false);
  s.toggle(d,b,'B');s.writeReply(d,b,'text');s.advance(d,b,true);
  assert.equal(s.step,2);assert.equal(s.values(b).length,0);
  assert.deepEqual([...s.values(a)],['A']);
});
test('question status distinguishes local action, expiry, offline, resync and pending',()=>{
  const {state:s,d}=fixture();
  s.stale=true;assert.equal(s.decisionStatus(d),'问题状态正在同步，可在电脑上回答');
  s.device.connectionStatus='offline';assert.equal(s.decisionStatus(d),'电脑离线');
  s.caps=undefined;assert.equal(s.decisionStatus(d),'请在电脑处理');
  d.expiresAt='invalid';assert.equal(s.decisionStatus(d),'问题已过期');
  d.remoteAllowed=false;assert.equal(s.decisionStatus(d),'请在电脑处理');
  s.pending=true;assert.equal(s.decisionStatus(d),'正在核对处理结果');
});

test('media confirmation separates wrapped actions and reserves the filled button for the first option',()=>{
  const button=between('  mediaAction(', '  @Builder');
  const card=between('  media(d:Decision', '  private largeQuestions');
  assert.match(button,/primary \? \$r\('app.color.primary_action_surface'\) : Color.Transparent/);
  assert.match(button,/primary \? \$r\('app.color.primary_action_text'\) : \$r\('app.color.ink'\)/);
  assert.match(button,/width:primary \? 0 : 1/);
  assert.match(card,/main:LengthMetrics.vp\(8\),cross:LengthMetrics.vp\(8\)/);
  assert.match(card,/if \(d.allowCancel\).*mediaAction\(this.tr\('取消'\),false/);
  assert.match(card,/mediaAction\(o.label,o.label===q.options!\[0\].label/);
  assert.match(card,/Scroll\(\)[\s\S]*this.mediaDetails[\s\S]*\.nestedScroll[\s\S]*info.cost[\s\S]*this.canRespond/);
});
