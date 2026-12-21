import test from 'node:test';
import assert from 'node:assert/strict';
import { availableAppVersion, mobileVersionUrl } from '../entry/src/main/ets/model/AppVersion.ts';

const response = huawei => JSON.stringify({code:0,data:{value:{huawei,official:'8.0',ios:'9.0'}}});

test('the AppGallery update check uses the matching environment and only its own release channel', () => {
  const base = 'https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai';
  assert.equal(mobileVersionUrl(false),base+'/prod/mobile-version');
  assert.equal(mobileVersionUrl(true),base+'/test/mobile-version');
  assert.equal(availableAppVersion(response(' 1.10.0 '),'1.9.9'),'1.10.0');
  assert.equal(availableAppVersion(response('2'),'1.10.0'),'2');
  assert.equal(availableAppVersion(response('1.10'),'1.10.0'),'');
  assert.equal(availableAppVersion(response('1.9.1'),'1.10'),'');
  assert.equal(availableAppVersion(response(undefined),'1.0.2'),'');
});

test('failed catalog responses and invalid versions never trigger an update', () => {
  for (const raw of ['no JSON','null','{}',response(2),response(null),response('2').replace('"code":0','"code":1')]) {
    assert.equal(availableAppVersion(raw,'1.0.0'),'');
  }
  for (const invalid of ['', '2.', '2..1', '2.1.0.3', '2.0-beta', '2.+1', '2.１２', '99999999999']) {
    assert.equal(availableAppVersion(response(invalid),'1.0.0'),'');
    assert.equal(availableAppVersion(response('9'),invalid),'');
  }
});
