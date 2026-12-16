import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { serviceOrigin, TestModeGesture, useTestServiceOrigin } from '../entry/src/main/ets/model/ServiceEnvironment.ts';

test('about logo requires ten taps in one three second window', () => {
  const gesture = new TestModeGesture();
  for (let i=0;i<9;i++) assert.equal(gesture.tap(i*300),false);
  assert.equal(gesture.tap(2999),true);
  assert.equal(gesture.tap(3000),false);
});

test('deadline, leaving About and a backwards clock discard the previous tap sequence', () => {
  for (const reset of ['deadline','page','clock']) {
    const gesture = new TestModeGesture();
    for (let i=0;i<9;i++) assert.equal(gesture.tap(4000+i),false);
    if (reset==='page') gesture.reset();
    const start = reset==='deadline' ? 7000 : reset==='clock' ? 3000 : 4009;
    for (let i=0;i<9;i++) assert.equal(gesture.tap(start+i),false);
    assert.equal(gesture.tap(start+9),true);
  }
});

test('public test mode is isolated until an extension supplies its HTTPS origin', () => {
  assert.equal(serviceOrigin(true),'https://example.invalid');
  for (const origin of ['http://test.example','https://user@test.example','https://test.example/path']) {
    assert.throws(() => useTestServiceOrigin(origin));
  }
  assert.equal(serviceOrigin(true),'https://example.invalid');
  useTestServiceOrigin('https://test.example');
  assert.equal(serviceOrigin(true),'https://test.example');
  assert.equal(serviceOrigin(false),'https://lobsterai-server.youdao.com');
  useTestServiceOrigin(undefined);
  assert.equal(serviceOrigin(true),'https://example.invalid');
});

test('the default provider has no sign-in and replacing an extension clears its test origin', () => {
  const source = readFileSync(new URL('../entry/src/main/ets/auth/provider.ets',import.meta.url),'utf8')
    .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
  const provider = runInNewContext(stripTypeScriptTypes(source)+'\n;({useAccountService, current:()=>accountService})',
    {useTestServiceOrigin});
  const fallback = provider.current();
  assert.equal(fallback.sms,undefined);
  assert.equal(fallback.browser,undefined);
  assert.throws(() => provider.useAccountService({testServiceOrigin:'http://test.example'}));
  assert.equal(provider.current(),fallback);
  provider.useAccountService({testServiceOrigin:'https://test.example'});
  assert.equal(serviceOrigin(true),'https://test.example');
  provider.useAccountService(fallback);
  assert.equal(serviceOrigin(true),'https://example.invalid');
});
