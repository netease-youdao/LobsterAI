import {analytics,recordingAnalytics} from './fixtures/analytics.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import {setImmediate} from 'node:timers/promises';
import * as eligibility from '../entry/src/main/ets/model/ClosureEligibility.ts';
import {interfaceText} from '../entry/src/main/ets/model/InterfaceText.ts';

// Execute only the page handlers. No real authentication, HTTP client, or
// deletion provider is imported, including when testing the final confirmation.
const source=readFileSync(new URL('../entry/src/main/ets/pages/AccountClosure.ets',import.meta.url),'utf8');
const handlers=source.slice(source.indexOf('struct AccountClosure {'),source.indexOf('  @Builder\n  statusIcon'))
  .replace('struct AccountClosure','class AccountClosure').replace(/@StorageProp\('appLanguage'\) |@State /g,'');
const code=stripTypeScriptTypes('let closingAccount=false;\n'+handlers+'}\nnew AccountClosure()');
class BusinessReadUnauthorized extends Error {}
function fixture(log=analytics){
  const initial={owner:'account',origin:'example.invalid',headers:{Authorization:'old'},login:1};
  const f={conn:initial,credits:'0',plan:'free',code:0,reads:[],dialogs:[],logouts:0,requests:0,renewals:0,routes:[],offset:0};
  const page=f.page=runInNewContext(code,{
    analytics:log,...eligibility,interfaceText,clearTimeout,setTimeout:()=>0,BusinessReadUnauthorized,Edge:{Top:0},DialogAlignment:{Center:0},
    SystemBarLayer:class {hide(){}},$r:()=>null,
    Scroller:class {
      scrollEdge(){f.offset=0;}
      currentOffset(){return {yOffset:f.offset};}
      scrollTo({yOffset}){f.offset=yOffset;}
    },
    CompactConfirmationDialog:options=>options,
    CustomDialogController:class {
      constructor(options){Object.assign(this,options);}
      open(){f.dialogs.push(this);this.onWillAppear();}
      close(){this.onWillDisappear();this.onDidDisappear();}
      accept(){this.builder.confirmAction();this.close();}
    },
    AppStorage:{get:()=>f.conn,setOrCreate:(k,v)=>{f[k]=v;}},
    sameBusinessLogin:(a,b)=>a.login===b.login,
    historyRequest:conn=>async path=>{
      f.reads.push(conn.headers.Authorization+path);
      f.onRead?.(path);
      return path==='/api/subscription' ? JSON.stringify({subscriptionStatus:f.plan}) : JSON.stringify({totalCreditsRemaining:f.credits});
    },
    router:{pushUrl:async ({params})=>f.routes.push(params.policyFile),clear(){},replaceUrl:async ({url})=>f.routes.push(url)},
    accountService:{
      async refreshBusinessAuthorization(owner,origin,old){
        assert.deepEqual([owner,origin,old],[initial.owner,initial.origin,'old']);
        f.renewals++;
        f.conn={...initial,headers:{Authorization:'new'},login:f.switched?2:1};
        return 'new';
      },
      async closePhoneAccount(owner,check){
        assert.equal(owner,initial.owner);
        if(check)return JSON.stringify({code:0,data:[{name:'Product',tips:['tip']}]});
        f.requests++;
        await f.onSubmit?.();
        return JSON.stringify({code:f.code});
      },
      async signOut(){f.logouts++;f.onLogout?.();}
    }
  });
  page.connection=initial;page.visible=true;
  page.getUIContext=()=>({px2vp:n=>n/2,getComponentUtils:()=>({getRectangleById:id=>id==='closure-content' ?
    {windowOffset:{y:100},size:{height:500}}:{windowOffset:{y:1100-f.offset*2},size:{height:160}}})});
  f.begin=()=>{page.accepted=true;page.prompt(false);};
  f.confirm=async()=>{f.begin();f.dialogs.at(-1).accept();f.dialogs.at(-1).accept();await setImmediate();};
  return f;
}

test('missing consent scrolls just enough to reveal the checkbox and its inline error',async()=>{
  const f=fixture();await f.page.load();
  f.page.prompt(false);
  assert.equal(f.offset,330);
  assert.equal(f.page.error,'请同意注销须知');
  assert.equal(f.dialogs.length,0);
  f.page.document(false);
  assert.deepEqual(f.routes,['cancel_account.html']);
  assert.equal(f.page.accepted,false);
});

test('double taps cannot skip either confirmation or reuse a dismissed dialog',async()=>{
  const f=fixture();await f.page.load();
  f.begin();f.begin();
  assert.equal(f.dialogs.length,1);
  const first=f.dialogs[0];
  assert.equal(first.builder.confirmId,'closure-continue');
  first.accept();first.builder.confirmAction();
  assert.equal(f.dialogs.length,2);
  const last=f.dialogs[1];
  assert.equal(last.builder.confirmId,'closure-confirm-final');
  last.close();last.builder.confirmAction();
  assert.equal(f.requests,0);
  assert.equal(f.page.phase,'ready');
  await f.confirm();
  assert.equal(f.requests,1);
  assert.equal(f.logouts,1);
  assert.equal(f.page.phase,'success');
  assert.equal(f.mandatoryLogin,true);
  await f.page.leave();
  assert.deepEqual(f.routes,['pages/LoginMethod']);
});

test('LobsterAI balance and subscription are checked again before committing',async()=>{
  const f=fixture();await f.page.load();
  f.plan='active';f.credits='0.01';f.offset=200;
  await f.confirm();
  assert.equal(f.requests,0);
  assert.equal(f.page.phase,'blocked');
  assert.equal(f.page.blocks.length,1);
  assert.match(f.page.blocks[0].message,/积分.*订阅/);
  assert.equal(f.offset,0);
  f.page.document(true);
  assert.deepEqual(f.routes,['closure-manual']);
});

test('shared service rejection shows different translated reasons for three products',async()=>{
  const f=fixture();f.code=2005;await f.page.load();await f.confirm();
  assert.equal(f.page.phase,'blocked');
  assert.equal(f.logouts,0);
  const rows=f.page.blocks;
  assert.deepEqual(rows.map(r=>interfaceText(r.title,'en')),['Youdao Dictionary','Youdao Translator','Youdao Courses']);
  assert.match(interfaceText(rows[0].message,'en'),/withdrawn/);
  assert.match(interfaceText(rows[2].message,'en'),/paid courses/);
});

test('renewal replays the two read-only checks together, once, never after re-login',async()=>{
  for(const switched of [true,false]){
    const f=fixture();f.switched=switched;
    f.onRead=()=>{if(f.reads.length===2)throw new BusinessReadUnauthorized();};
    await f.page.load();
    const paths=['old/api/user/profile-summary','old/api/subscription'];
    if(!switched)paths.push('new/api/user/profile-summary','new/api/subscription');
    assert.deepEqual(f.reads,paths);
    assert.equal(f.page.phase,switched?'failed':'ready');
    assert.equal(f.renewals,1);
  }
  const g=fixture();g.onRead=()=>{throw new BusinessReadUnauthorized();};
  await g.page.load();
  assert.equal(g.reads.length,2);assert.equal(g.renewals,1);assert.equal(g.page.phase,'failed');
});

test('changing login at final confirmation or during eligibility prevents submission',async()=>{
  for(const when of ['dialog','read']){
    const f=fixture();await f.page.load();f.begin();f.dialogs[0].accept();
    const change=()=>{f.conn={...f.conn,login:2};};
    if(when==='dialog')change();else f.onRead=change;
    f.dialogs[1].accept();await setImmediate();
    assert.equal(f.page.phase,'failed');
    assert.match(f.page.error,/登录状态已变化/);
    assert.equal(f.requests,0);
  }
});

test('pending request blocks back and resubmission, failed mutation cannot be replayed',async()=>{
  const f=fixture();await f.page.load();
  let reject;
  f.onSubmit=()=>new Promise((_,fail)=>{reject=fail;});
  await f.confirm();
  assert.equal(f.page.phase,'submitting');
  assert.equal(f.page.onBackPress(),true);
  f.page.document(false);f.page.prompt(false);
  assert.equal(f.dialogs.length,2);assert.deepEqual(f.routes,[]);
  reject(new BusinessReadUnauthorized());await setImmediate();
  assert.equal(f.page.phase,'ready');assert.equal(f.page.accepted,true);
  assert.equal(f.requests,1);assert.equal(f.renewals,0);assert.equal(f.logouts,0);
});

test('a late success clears its own login after teardown, never a replacement login',async()=>{
  for(const switched of [true,false]){
    const f=fixture();await f.page.load();
    f.onSubmit=()=>{f.page.aboutToDisappear();if(switched)f.conn={...f.conn,login:2};};
    await f.confirm();
    assert.equal(f.logouts,switched?0:1);
    assert.equal(f.mandatoryLogin,switched?undefined:true);
  }
});

test('cancel and native dismissal invalidate queued confirmation actions before disappearance',async()=>{
  for(const native of [false,true]){
    const f=fixture();await f.page.load();f.begin();f.dialogs[0].accept();
    const last=f.dialogs.at(-1);
    let dismissed=false;
    if(native)last.onWillDismiss({dismiss(){dismissed=true;}});else last.builder.cancelAction();
    assert.equal(dismissed,native);
    last.builder.confirmAction();
    assert.equal(f.page.phase,'ready');
    last.close();
    assert.equal(f.requests,0);
    f.begin();
    assert.equal(f.dialogs.at(-1).builder.confirmId,'closure-continue');
  }
});

test('backgrounding a mounted confirmation keeps its system bars above the page',async()=>{
  const f=fixture();await f.page.load();f.begin();
  const calls=[];
  f.page.bars={hide(){calls.push('hide');},page(){calls.push('page');}};
  f.page.onPageHide();f.page.onPageShow();
  assert.deepEqual(calls,[]);
  f.page.onPageHide();
  f.dialogs[0].close();
  assert.deepEqual(calls,['hide']);
});

test('revoked consent and failed final eligibility each stop the mutation',async()=>{
  const f=fixture();await f.page.load();f.begin();f.dialogs.at(-1).accept();
  f.page.accepted=false;
  f.dialogs.at(-1).accept();await setImmediate();
  assert.equal(f.requests,0);assert.equal(f.page.phase,'ready');
  assert.equal(f.page.error,'请同意注销须知');
  f.onRead=()=>{throw Error('offline');};
  await f.confirm();
  assert.equal(f.page.phase,'ready');assert.equal(f.page.accepted,true);
  assert.equal(f.requests,0);assert.equal(f.logouts,0);
  assert.equal(f.page.error,'网络错误，请稍后再试~');
});

test('missing, fractional and string result codes cannot delete a session',async()=>{
  for(const code of [undefined,null,0.001,'0','2005',2035]){
    const f=fixture();f.code=code;await f.page.load();await f.confirm();
    assert.equal(f.page.phase,'ready');
    assert.equal(f.requests,1);assert.equal(f.logouts,0);
    assert.equal(f.mandatoryLogin,undefined);
  }
});

test('a read, blocked eligibility and cancellation do not count as a closure attempt',async()=>{
  const log=recordingAnalytics();
  const blocked=fixture(log);blocked.credits='1';await blocked.page.load();blocked.begin();assert.equal(blocked.page.phase,'blocked');
  const cancelled=fixture(log);await cancelled.page.load();cancelled.begin();cancelled.dialogs[0].close();
  assert.deepEqual(log.events,[]);
  const f=fixture(log);f.code=2005;await f.page.load();await f.confirm();
  assert.deepEqual(log.events.map(({action,fields})=>[action,fields.operation,fields.outcome]),[
    ['auth_action','close_account','started'],['auth_action','close_account','blocked']
  ]);
});
