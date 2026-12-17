import assert from 'node:assert/strict';
import test from 'node:test';
import { shouldOpenDrawer } from '../entry/src/main/ets/model/DrawerGesture.ts';

test('slow drags settle at the same midpoint as Android', () => {
  assert.equal(shouldOpenDrawer(300, false, 150, 100), false);
  assert.equal(shouldOpenDrawer(300, false, 151, 100), true);
  assert.equal(shouldOpenDrawer(300, true, -149, -100), true);
  assert.equal(shouldOpenDrawer(300, true, -150, -100), false);
});

test('a decisive flick follows its release direction', () => {
  assert.equal(shouldOpenDrawer(300, false, 18, 450), true);
  assert.equal(shouldOpenDrawer(300, true, -18, -450), false);
  assert.equal(shouldOpenDrawer(300, false, 250, -451), false);
  assert.equal(shouldOpenDrawer(0, false, 80, 500), false);
});
