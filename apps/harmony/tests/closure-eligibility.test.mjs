import assert from 'node:assert/strict';
import test from 'node:test';
import { closureReason,closureRisks } from '../entry/src/main/ets/model/ClosureEligibility.ts';

test('only a confirmed zero balance and inactive subscription qualify for closure', () => {
  const reason = (amount,subscriptionStatus) => closureReason({totalCreditsRemaining:amount},{subscriptionStatus});
  for (const status of ['free','expired','cancelled']) assert.equal(reason('0.000000',status),'');
  assert.match(reason('0.000001','active'),/积分.*订阅/);
  assert.match(reason('0','active'),/订阅/);
  for (const amount of [undefined,null,-1,NaN,'','-0.1']) assert.throws(() => reason(amount,'free'));
  assert.throws(() => reason(0,'unknown'));
});

test('closure requires a valid risk list from the account service', () => {
  const risk = {name:'产品',tips:['失去权益']};
  assert.deepEqual(closureRisks(JSON.stringify({code:0,data:[risk]})),[risk]);
  for (const input of [{code:2005,data:[risk]},{code:0,data:[]},{code:0,data:[{name:'产品',tips:[3]}]}])
    assert.throws(() => closureRisks(JSON.stringify(input)));
});
