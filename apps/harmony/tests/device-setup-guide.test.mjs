import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceSetupContent, mobileSetupCode } from '../entry/src/main/ets/model/DeviceSetupGuide.ts';

const emptyAccount = { hasComputers: false, online: true, loaded: false, loading: false, failed: false, hasConnection: true };
function content(changes = {}) { return deviceSetupContent({ ...emptyAccount, ...changes }); }

test('a connected empty account sees the installation steps only after a successful catalogue read', () => {
  assert.equal(content(), 'waiting');
  assert.equal(content({ loading: true }), 'loading');
  assert.equal(content({ loaded: true }), 'guide');
  assert.equal(content({ loaded: true, loading: true }), 'guide');
});

test('offline and failed empty reads do not invite a connection check', () => {
  assert.equal(content({ online: false, loaded: true }), 'error');
  assert.equal(content({ loaded: true, failed: true }), 'error');
  assert.equal(content({ online: false, loading: true, hasConnection: false }), 'error');
});

test('cached computers remain visible on refresh failure and the build without a desktop service retains the guide', () => {
  assert.equal(content({ hasComputers: true, loaded: true, failed: true }), 'computers');
  assert.equal(content({ hasComputers: true, online: false, loaded: true, failed: true }), 'computers');
  assert.equal(content({ hasConnection: false }), 'guide');
});

test('only a local six-character hex identifier can identify this phone', () => {
  assert.equal(mobileSetupCode('5f09aB'), '5F09AB');
  for (const value of [undefined, '', '12345', '1234567', '12X456', ' 123456']) {
    assert.equal(mobileSetupCode(value), '');
  }
});

test('device card and management action keep distinct labels for online sync-only computers', async () => {
  const { readFileSync } = await import('node:fs');
  const { stripTypeScriptTypes } = await import('node:module');
  const { runInNewContext } = await import('node:vm');
  const source = readFileSync(new URL('../entry/src/main/ets/components/DeviceSetup.ets', import.meta.url), 'utf8');
  const methods = ['needsRecovery','currentDevice','actionLabel','managementLabel'].map(name =>
    source.match(new RegExp('  private '+name+'\\(.*?(?:\\n  \\}|\\}\\n)', 's'))[0]);
  const row = runInNewContext(stripTypeScriptTypes('new class {'+methods.join('\n')+'}'),
    { readable:d=>d.readable, syncOnly:d=>d.sync });
  row.tr = value=>value;
  row.selected = 'one';
  row.displayConnection = new Map();
  const one = {deviceId:'one',readable:true,sync:true,remoteEnabled:true,connectionStatus:'online'};
  assert.equal(row.actionLabel(one),'查看同步任务');
  assert.equal(row.managementLabel(one,'use'),'向此电脑发任务');
  assert.equal(row.actionLabel({...one,sync:false}),'向此电脑发任务');
  assert.equal(row.actionLabel({...one,remoteEnabled:false}),'查看历史任务');
  const two = {...one,deviceId:'two'};
  assert.equal(row.actionLabel(two),'切换到此电脑');
  assert.equal(row.managementLabel(two,'use'),'切换到此电脑');
  row.displayConnection.set('two','offline');
  assert.equal(row.actionLabel(two),'切换到此电脑 · 查看历史');
});
