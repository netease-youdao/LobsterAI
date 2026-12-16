import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../entry/src/main/ets/model/UsageRequest.ets',import.meta.url),'utf8')
  .replace(/^import .*?;$/gm,'').replace('export ','');
class BusinessReadUnauthorized extends Error {}
function fixture() {
  const conn={origin:'example',owner:'account',login:1,headers:{Authorization:'access'}};
  const f={current:true,conn,events:[],renewals:0,replies:[new BusinessReadUnauthorized(),'ok']};
  f.rotate=()=>{f.conn={...conn,headers:{Authorization:'fresh'}};};
  const readUsage=runInNewContext(stripTypeScriptTypes(source+';readUsage'),{
    AppStorage:{get:()=>f.conn},sameBusinessLogin:(a,b)=>a.login===b.login,BusinessReadUnauthorized,
    historyRequest:input=>async path=>{
      f.events.push([input.headers.Authorization,path]);
      const value=f.replies.shift();
      if(value instanceof Error)throw value;
      return value;
    },
    accountService:{refreshBusinessAuthorization:async(owner,origin,rejected)=>{
      assert.deepEqual([owner,origin,rejected],['account','example','access']);
      f.renewals++;
      f.rotate();
      return 'fresh';
    }}
  });
  f.load=()=>readUsage(conn,'token-activity',()=>f.current);
  return f;
}
test('usage renews the active login once on an authentication rejection',async()=>{
  const f=fixture();
  assert.equal(await f.load(),'ok');
  assert.deepEqual(f.events,[['access','/api/user/token-activity'],['fresh','/api/user/token-activity']]);
  assert.equal(f.renewals,1);
});
test('usage does not loop on a second rejection or retry transport failures',async()=>{
  const f=fixture();
  f.replies[1]=new BusinessReadUnauthorized();
  await assert.rejects(f.load(),BusinessReadUnauthorized);
  assert.equal(f.events.length,2);
  const network=fixture();
  network.replies=[new Error('offline')];
  await assert.rejects(network.load(),/offline/);
  assert.equal(network.renewals,0);
});
test('concurrent usage reads reuse a previous renewal within the same login',async()=>{
  const f=fixture();
  const pending=f.load();f.rotate();
  assert.equal(await pending,'ok');
  assert.equal(f.renewals,0);
  assert.equal(f.events[1][0],'fresh');
});
test('re-login to the same account or disposal prevents replay and discards late responses',async()=>{
  for(const move of [f=>{f.conn={...f.conn,login:2}},f=>{f.current=false}]){
    const f=fixture();const failed=f.load();move(f);
    await assert.rejects(failed,/login/);
    assert.equal(f.renewals,0);assert.equal(f.events.length,1);
    const g=fixture();g.replies=['stale'];const late=g.load();move(g);
    await assert.rejects(late,/login/);
  }
});
