import assert from 'node:assert/strict';
import test from 'node:test';
import { canRequestCode, editedNumber, loginNumber, maskPhoneNumber, phoneRegions, phoneRegion } from '../entry/src/main/ets/model/PhoneInput.ts';

test('match Android region ordering and the canonical SMS recipient for every supported region', () => {
  assert.deepEqual(phoneRegions.map(v => v.prefix), ['86','886','852','853','60','65']);
  assert.equal(phoneRegion('').prefix,'86');
  for (const [prefix,raw,expected] of [
    ['86','13800138000','13800138000'], ['886','0912345678','886-912345678'],
    ['852','51234567','852-51234567'], ['853','61234567','853-61234567'],
    ['60','0123456789','60-123456789'], ['60','01112345678','60-1112345678'],
    ['65','81234567','65-81234567']
  ]) {
    assert.equal(editedNumber('',raw,prefix),raw);
    assert.equal(loginNumber(raw,prefix),expected);
    assert.equal(loginNumber(raw.replace(/^0/,''),prefix),expected);
    assert.ok(canRequestCode(raw,false,prefix));
    assert.equal(canRequestCode(raw,true,prefix),false);
    assert.equal(editedNumber('',raw+'00',prefix),undefined);
    for (const invalid of [raw+'00','0'+raw,'','１２３４５６７８']) {
      assert.equal(loginNumber(invalid,prefix),'');
    }
  }
});

test('region-specific prefixes and deletion after switching to a shorter number', () => {
  for (const [prefix,raw] of [['86','23800138000'],['886','0812345678'],['60','0234567890'],['852','01234567']]) {
    assert.equal(loginNumber(raw,prefix),'');
  }
  assert.equal(editedNumber('','5123-4567','852'),undefined);
  assert.equal(editedNumber('13800138000','1380013800','852'),'1380013800');
  assert.equal(loginNumber('1380013800','852'),'');
});

test('allow complete formatted mainland paste but never silently truncate or remove arbitrary characters', () => {
  for (const raw of ['138 0013 8000','138-0013-8000']) assert.equal(editedNumber('',raw,'86'),'13800138000');
  for (const raw of ['138 0013 8000 1','138a00138000','+86 138 0013 8000','138 0013','13800138000９']) {
    assert.equal(editedNumber('',raw,'86'),undefined);
  }
});

test('mask phone numbers but preserve unrelated numeric nicknames', () => {
  assert.equal(maskPhoneNumber('852-51234567'),'852-51****67');
  assert.equal(maskPhoneNumber('51234567','852-51234567'),'51****67');
  assert.equal(maskPhoneNumber('12345678','852-51234567'),'12345678');
  assert.equal(maskPhoneNumber('+65 81234567'),'+65 81****67');
  assert.equal(maskPhoneNumber('+886912345678'),'+88691****78');
  assert.equal(maskPhoneNumber('13800138000'),'138****8000');
});

test('Android language labels for region names and explicit consent are available in English',async () => {
  const {interfaceText} = await import('../entry/src/main/ets/model/InterfaceText.ts');
  assert.deepEqual(phoneRegions.map(region => interfaceText(region.label,'en')),[
    'Mainland China','Taiwan, China','Hong Kong, China','Macao, China','Malaysia','Singapore'
  ]);
  assert.equal(interfaceText('选择国家或地区','en'),'Choose country or region');
  assert.equal(interfaceText('已同意协议','en'),'Agreements accepted');
  assert.equal(interfaceText('6 位验证码','en'),'6-digit code');
});
