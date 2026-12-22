import { workspaceTeamId } from '../../entry/src/main/ets/model/Workspace.ts';
import {analytics} from './analytics.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {GiftError} from '../../entry/src/main/ets/model/DailyCheckIn.ts';

const root=join(process.env.LOBSTER_HARMONY_BUILD ?? '.', 'entry/build/default/cache/default/default@CompileArkTS/esmodule/debug/entry/src/main/ets');
function program(file) {
  const code=readFileSync(join(root,file+'.ts'),'utf8').replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  return stripTypeScriptTypes(code,{mode:'transform'});
}
const transport=program('model/DailyCheckInRequest');
const index=program('pages/Index');
function fixture(replies) {
  const initial={owner:'one',origin:'https://example.invalid',headers:{Authorization:'old'},login:1};
  const f={conn:initial,calls:[],routes:[],renewals:0,closed:0};
  const scope={workspaceTeamId,analytics,businessFormsConnection:()=>f.conn,sameBusinessLogin:(a,b)=>a.login===b.login,GiftError,
    accountService:{async refreshBusinessAuthorization(owner,origin,old){
      assert.deepEqual([owner,origin,old],[initial.owner,initial.origin,'old']);
      f.renewals++;
      f.conn={...initial,login:f.changed ? 2:1,headers:{Authorization:'new'}};
      f.onRefresh?.();
      return 'new';
    }},
    http:{RequestMethod:{GET:'get',POST:'post'},HttpDataType:{STRING:'string'},createHttp:()=>({
      async request(url,options){
        f.calls.push({url,...options});
        const reply=replies.shift();
        if(reply instanceof Error)throw reply;
        return {responseCode:reply===401 ? 401:200,result:JSON.stringify({code:reply,data:{ok:true}})};
      },destroy(){f.closed++}
    })}};
  const methods=runInNewContext(transport+';({giftRequest,currentGiftLogin})',scope);
  f.send=methods.giftRequest(initial,()=>true);
  const page=runInNewContext(index+';Index.prototype',{...scope,...methods,localPreview:false,ViewPU:class{},registerNamedRoute(){},
    router:{async pushUrl({url}){f.routes.push(url);}},util:{generateRandomUUID:()=> 'key'},
    claimGift:async(gift,key,request)=>{await request('/claim',key);return {credits:'50',days:2};}});
  const v=f.view={accountLabel:'existing',drawerOpen:true,pageVisible:true,giftOwner:initial,giftEpoch:1,
    gift:{authenticated:true,claimable:true},giftBusy:false,loginForGift:page.loginForGift,receiveGift:page.receiveGift,
    refreshGift:page.refreshGift,showAward:credits=>{f.credits=credits;}};
  return f;
}
test('gift renewal preserves request identity and reuses the new token within the login',async()=>{
  for(const code of [401,40100,40101]){
    const f=fixture([code,0,0]);
    const body=JSON.stringify({idempotencyKey:'stable'});
    await f.send('/claim',body);
    await f.send('/context');
    assert.equal(f.renewals,1);
    assert.deepEqual(f.calls.map(c=>c.header.Authorization),['old','new','new']);
    assert.deepEqual(f.calls.map(c=>c.extraData),[body,body,undefined]);
    assert.equal(f.closed,3);
  }
});
test('gift never replays a timeout, an unrelated rejection, or a claim across re-login',async()=>{
  for(const code of [new Error('timeout'),51102,51104,51106,401]){
    const f=fixture([code,0]);
    f.changed=true;
    await assert.rejects(f.send('/claim','same'));
    assert.equal(f.calls.length,1);
    assert.equal(f.renewals,code===401?1:0);
  }
});
test('expired gift opens login once with a stale account label and retains the drawer',async()=>{
  for(const replies of [[401,40101],[51102],[]]){
    const f=fixture(replies);
    if(!replies.length)f.view.gift=undefined;
    await f.view.receiveGift();
    await f.view.receiveGift();
    assert.deepEqual(f.routes,['pages/LoginMethod']);
    assert.equal(f.view.drawerOpen,true);
    assert.equal(f.view.giftBusy,false);
  }
});
test('credential renewal during a gift claim does not cancel it or mint a second key',async()=>{
  const f=fixture([401,0]);
  f.onRefresh=()=>f.view.refreshGift();
  await f.view.receiveGift();
  assert.equal(f.credits,'50');
  assert.deepEqual(f.calls.map(c=>c.extraData),['key','key']);
  assert.equal(f.view.giftBusy,false);
  assert.equal(f.view.giftKey,'');
  assert.deepEqual(f.routes,[]);
});
