import assert from 'node:assert/strict';
import test from 'node:test';
import { LoginCodeCooldowns, codeDigits, displayPhone, resendSeconds } from '../entry/src/main/ets/model/VerificationCode.ts';

test('verification code preserves leading zero and accepts six ASCII digits', () => {
  assert.equal(codeDigits('0-12３3456'), '012345');
  assert.equal(codeDigits(''), '');
});

test('phone display and countdown match the Android screen', () => {
  assert.equal(displayPhone('65-81234567'),'+65 81234567');
  assert.equal(displayPhone('13800000000'), '138 0000 0000');
  assert.equal(resendSeconds(60000, 0), 60);
  assert.equal(resendSeconds(60000, 59999), 1);
  assert.equal(resendSeconds(60000, 61000), 0);
});

test('cooldowns are independent per canonical destination and expire on elapsed time', () => {
  const cooldowns = new LoginCodeCooldowns();
  cooldowns.record('886-912345678',1000);
  cooldowns.record('852-81234567',11000);
  assert.equal(cooldowns.remaining('65-81234567',11000),0);
  assert.equal(cooldowns.remaining('886-912345678',11000),50);
  assert.equal(cooldowns.remaining('886-912345678',61000),0);
  assert.equal(cooldowns.remaining('852-81234567',61000),10);
  assert.equal(cooldowns.remaining('852-81234567',71000),0);
});
