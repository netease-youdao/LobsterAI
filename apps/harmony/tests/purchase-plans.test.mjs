import assert from 'node:assert/strict';
import test from 'node:test';
import { purchasePlans } from '../entry/src/main/ets/model/PurchasePlans.ts';
const plan = {id:1,name:'standard',displayName:'标准',displayNameEn:'Standard',monthlyPrice:'19.90',monthlyCredits:'5000.00',features:'{}'};

test('paid monthly catalog replaces the previous standard tier and keeps independently priced options', () => {
  const raw = JSON.stringify([plan,{...plan,id:2,name:'standard_v2'},{...plan,id:3,name:'professional'},
    {...plan,id:4,name:'professional_b'}, {...plan,id:5,monthlyPrice:0}, {...plan,id:6,status:0}]);
  const rows=purchasePlans(raw,'zh-CN');
  assert.deepEqual(rows.map(p=>[p.id,p.tier]),[['2','standard_v2'],['3','professional'],['4','professional']]);
  assert.equal(rows[0].points,'5,000 积分');
});
test('use the requested language and server-supplied expiry, labels and benefits', () => {
  const row={...plan,monthlyPresentation:{version:1,locale:'en',title:'Studio',subscriptionText:'Monthly renewal',
    credits:{mainText:'Up to 5,000 credits',validityText:'Valid for the current subscription period'},sortOrder:10,
    benefits:[{code:'sharing',text:'Sharing'}],nextChangeAtEpochMs:1234}};
  const result=purchasePlans(JSON.stringify([row]),'en')[0];
  assert.deepEqual([result.title,result.validity,result.benefits[0].text,result.nextChange],['Studio','Valid for 1 month','Sharing',1234]);
  assert.deepEqual(purchasePlans(JSON.stringify([row]),'zh-CN')[0].benefits,[]);
});
test('legacy presentation only applies a live campaign and matching model discounts', () => {
  const raw=JSON.stringify([{...plan,bonusCredits:50}]);
  const campaign={active:true,startAtEpochMs:2,serverTimeEpochMs:3,endAtEpochMs:4,subscriptionBonusRate:'0.2'};
  const discount={enabled:true,planNames:['standard'],textEn:'Member discount'};
  const row=purchasePlans(raw,'en',campaign,discount)[0];
  assert.equal(row.bonus,'1,000 bonus credits in the first benefit month');
  assert.equal(row.benefits[0].text,'Member discount');
  assert.equal(purchasePlans(raw,'en',{...campaign,serverTimeEpochMs:4})[0].bonus,'Bonus 50 credits');
});
test('server monthly cards separate check-in and badge and retain catalog order on equal priorities', () => {
  const p = {version:1,locale:'zh-CN',title:'会员',sortOrder:1,bonusBadgeText:'首月加赠20%',subscriptionText:'自动续订，可随时取消。',
    benefits:[{code:'daily_check_in',text:'在客户端签到 30 天共 3,000 积分'},{code:'voice',text:'语音输入'}],
    credits:{mainText:'每月固定积分',validityText:'当前订阅周期内有效'}};
  const rows = purchasePlans(JSON.stringify([{...plan,id:2,monthlyPrice:25,monthlyPresentation:p},{...plan,id:1,monthlyPresentation:p}]),'zh-CN');
  assert.deepEqual(rows.map(r => r.id),['2','1']);
  assert.equal(rows[0].subscription,'每月自动续订，可随时取消。');
  assert.equal(rows[0].monthlyPoints,'每月固定积分');
  assert.equal(rows[0].checkIn,'签到得3,000积分每月');
  assert.deepEqual(rows[0].benefits.map(b => b.code),['voice']);
  assert.equal(rows[0].bonusBadge,'首月加赠20%');
  assert.match(rows[1].displayPrice,/19\.90$/);
});
test('legacy feature bonuses, invalid metadata, and decimal currencies', () => {
  const row = purchasePlans(JSON.stringify([{...plan,currency:'USD',features:'{"bonusCredits":125}',monthlyPrice:'19.9'}]),'en')[0];
  assert.equal(row.bonusBadge,'+2.5% bonus');
  assert.equal(row.displayPrice,'$19.90');
  assert.equal(row.monthlyPoints,'5,000 credits monthly');
  const invalid = purchasePlans(JSON.stringify([{...plan,tag:'首月加赠250',features:'invalid'}]),'zh-CN')[0];
  assert.deepEqual(invalid.benefits,[]);
  assert.equal(invalid.bonusBadge,'加赠5%');
});
test('English check-in copy is split from benefits and invalid presentations never advertise a reward', () => {
  const presentation = {version:1,locale:'en',title:'Standard',subscriptionText:'Renews monthly.',
    benefits:[{code:'daily_check_in',text:'Check in daily in the app to claim 100 credits.'}],
    credits:{mainText:'5,000 credits monthly',validityText:'Valid for 1 month'}};
  const result = purchasePlans(JSON.stringify([{...plan,monthlyPresentation:presentation}]),'en')[0];
  assert.equal(result.checkIn,'Check in daily for 100 credits');
  assert.deepEqual(result.benefits,[]);
  const mismatch = purchasePlans(JSON.stringify([{...plan,monthlyPresentation:presentation}]),'zh-CN')[0];
  assert.equal(mismatch.checkIn,'');
  assert.equal(mismatch.bonusBadge,'');
});
