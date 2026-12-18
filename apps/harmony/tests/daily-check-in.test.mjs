import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {fixture} from './fixtures/business-forms.mjs';
import {readGift,claimGift,GiftError,showsHomeGift} from '../entry/src/main/ets/model/DailyCheckIn.ts';

test('home gift dismissal lasts for one process and one account',()=>{
  const eligible={claimed:false,claimable:true};
  const dismissed=['account-a'];
  assert.equal(showsHomeGift(eligible,false,false,false,'account-a',dismissed),false);
  assert.equal(showsHomeGift(eligible,false,false,false,'account-b',dismissed),true);
  assert.equal(showsHomeGift(eligible,false,false,false,'account-a',[]),true);
  assert.equal(showsHomeGift(eligible,false,false,false,'',[]),false);
  assert.equal(showsHomeGift({claimed:true},true,false,false,'account-a',[]),false);
});
test('home gift supports loading, retry and reauthentication but hides unavailable campaigns',()=>{
  assert.equal(showsHomeGift(undefined,true,false,false,'a',[]),true);
  assert.equal(showsHomeGift(undefined,false,true,false,'a',[]),true);
  assert.equal(showsHomeGift(undefined,false,false,true,'a',[]),true);
  assert.equal(showsHomeGift(undefined,false,false,false,'a',[]),false);
});

test('same claim key replays the receipt and an already claimed activity cannot be claimed again',async t=>{
  const server=fixture().listen(0,'127.0.0.1');
  await once(server,'listening'); t.after(()=>server.close());
  const request=async(path,body)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+path,{method:body?'POST':'GET',body,headers:{'Content-Type':'application/json'}});
    const data=await r.json(); if(data.code!==0)throw new GiftError(data.code);
    return JSON.stringify(data.data);
  };
  const gift=await readGift(request);
  assert.equal(gift.claimable,true);
  const award=await claimGift(gift,'retry-key',request);
  assert.equal(award.credits,'10'); assert.equal(award.days,7);
  assert.equal(award.next.claimable,false);
  assert.deepEqual(await claimGift(gift,'retry-key',request),award);
  await assert.rejects(claimGift(gift,'another-key',request),e=>e.code===51104);
  await assert.rejects(claimGift(await readGift(request),'unreachable',request),/不可领取/);
});
test('unsupported activity templates are hidden without requesting context',async()=>{
  let calls=0;
  assert.equal(await readGift(async()=>{calls++;return JSON.stringify({slotState:'available',activity:{activityType:'other'}});}),undefined);
  assert.equal(calls,1);
});
