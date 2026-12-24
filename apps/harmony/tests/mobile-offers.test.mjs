import assert from 'node:assert/strict';
import test from 'node:test';
import { trialOffer, mobileAds, MobileRoute, chooseAd } from '../entry/src/main/ets/model/MobileOffers.ts';
import { availableCredits } from '../entry/src/main/ets/model/Usage.ts';
import { pricedPlans } from '../entry/src/main/ets/model/PurchasePlans.ts';

const trial = {active:true,eligible:true,campaignCode:'intro',planId:3,credits:1000,trialDays:7,price:'0.01',
  serverTimeEpochMs:100,startAtEpochMs:80,endAtEpochMs:160,renewalPrice:'69',firstRenewalPrice:'69.00',clientMenuEntryVisible:true};

test('trial uses server time, requires eligibility and rejects mismatched recurring terms',()=>{
  assert.deepEqual(trialOffer(trial,1000),{planId:'3',campaign:'intro',expires:1060,menu:true});
  for (const patch of [{eligible:false},{active:false},{credits:0},{trialDays:8},{startAtEpochMs:101},{endAtEpochMs:100},
    {firstRenewalPrice:'25'},{firstRenewalDiscountEnabled:true},{price:'1'},{campaignCode:''}])
    assert.equal(trialOffer({...trial,...patch},1000),undefined);
});

test('trial ads require eligibility and a trusted destination on both buttons',()=>{
  const row = {id:1,revision:3,placement:'mobile_launch_modal',weight:2,card:{headline:'Try',platform:'both'},
    linkUrl:MobileRoute.trial,offlineAtEpochMs:300};
  const read = (patch={},offer=trialOffer(trial,1000))=>mobileAds({serverTimeEpochMs:100,banners:[{...row,...patch}]},1000,true,true,offer);
  assert.equal(read()[0].key,'1.3');
  assert.equal(read({},null).length,0);
  for (const patch of [{imageUrl:'http://example.org/a'},{linkUrl:'javascript:alert(1)'},{offlineAtEpochMs:90},
    {card:{...row.card,platform:'ios'}},{card:{...row.card,secondaryLink:'https://evil.com@example.org'}}])
    assert.equal(read(patch).length,0);
  const mixed=mobileAds({serverTimeEpochMs:100,banners:[null,{...row,card:{...row.card,headline:42}},row]},
    1000,true,true,trialOffer(trial,1000));
  assert.deepEqual(mixed.map(ad=>ad.key),['1.3']);
  const ads=[...read(),...read({id:2,weight:1})];
  assert.equal(chooseAd(ads,0.65).key,'1.3');
  assert.equal(chooseAd(ads,0.70).key,'2.3');
});

test('zero balances are hidden while positive fractional balances retain their order',()=>{
  assert.deepEqual(availableCredits([null,{}, {creditsRemaining:true},{creditsRemaining:'5'}]),[{creditsRemaining:'5'}]);
  assert.deepEqual(availableCredits([0,'0.00','0.01',1000,-1].map(creditsRemaining=>({creditsRemaining})))
    .map(row=>row.creditsRemaining),['0.01',1000]);
});

test('conversion and employee prices belong to the authenticated account only',()=>{
  const rows=[{code:'standard',id:'1',amount:98,displayPrice:'¥98'},{code:'standard_v2',id:'2',amount:99,displayPrice:'¥99'}];
  assert.deepEqual(pricedPlans(rows,[{id:'1',monthlyFen:4900,convertLegacy:true}]).map(row=>row.displayPrice),['¥49','¥99']);
  assert.deepEqual(pricedPlans(rows,[]),[rows[1]]);
  assert.equal(rows[0].displayPrice,'¥98');
});
