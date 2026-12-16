import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createSnapshots } from '../entry/src/main/ets/model/SnapshotSql.ts';

const source = ['ConversationCache', 'ConversationDrafts', 'ConversationStores'].map(name =>
  readFileSync(new URL('../entry/src/main/ets/model/' + name + '.ets', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '')
).join('\n');

function fixture() {
  const pending = new Map();
  const context = {};
  const relationalStore = {
    SecurityLevel: { S3: 3 },
    getRdbStore(ctx, config) {
      assert.equal(ctx, context);
      assert.equal(config.securityLevel, 3);
      assert.equal(config.encrypt, true);
      const open = Promise.withResolvers();
      assert.ok(!pending.has(config.name));
      pending.set(config.name, open);
      return open.promise;
    }
  };
  const stores = runInNewContext(stripTypeScriptTypes(source) + '\nnew ConversationStores()', { relationalStore, createSnapshots });
  function finish(name, failSchema = false) {
    const handle = {
      statements: [], closed: 0,
      executeSync(sql) {
        if (failSchema) throw Error('schema failed');
        this.statements.push(sql);
      },
      async close() { this.closed++; }
    };
    pending.get(name).resolve(handle);
    pending.delete(name);
    return handle;
  }
  return { stores, context, finish, pending };
}

const cacheName = 'remote_conversations.db';
const draftsName = 'conversation_drafts.db';

test('API 20 opens encrypted stores once and only restores the latest visible page after both schemas exist', async () => {
  const { stores, context, finish, pending } = fixture();
  const first = stores.show(context, () => assert.fail('stale page resumed'));
  stores.hide();
  let restored = 0;
  stores.show(context, (cache, drafts) => {
    assert.ok(cache && drafts);
    restored++;
  });
  const drafts = finish(draftsName);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restored, 0);
  assert.ok(drafts.statements.some(sql => sql.includes('pending_text')));
  const cache = finish(cacheName);
  await first;
  assert.equal(restored, 1);
  assert.ok(cache.statements.includes(createSnapshots));
  await stores.show(context, () => restored++);
  assert.equal(restored, 2);
  assert.equal(pending.size, 0);
  stores.close();
  assert.equal(drafts.closed, 1);
  assert.equal(cache.closed, 1);
});

test('closing during an open releases both early and late handles without starting recovery', async () => {
  const { stores, context, finish } = fixture();
  const opening = stores.show(context, () => assert.fail('destroyed page resumed'));
  const cache = finish(cacheName);
  await new Promise(resolve => setImmediate(resolve));
  stores.close();
  assert.equal(cache.closed, 1);
  const drafts = finish(draftsName);
  await opening;
  assert.equal(drafts.closed, 1);
  assert.equal(cache.closed, 1);
});

test('a schema failure closes the failed handle, preserves drafts and retries only the missing cache', async () => {
  const { stores, context, finish, pending } = fixture();
  let original;
  const opening = stores.show(context, (cache, drafts) => {
    assert.equal(cache, undefined);
    assert.ok(drafts);
    original = drafts;
  });
  const failed = finish(cacheName, true);
  const drafts = finish(draftsName);
  await opening;
  assert.equal(failed.closed, 1);
  const retry = stores.show(context, (cache, current) => {
    assert.ok(cache);
    assert.equal(current, original);
  });
  assert.deepEqual([...pending.keys()], [cacheName]);
  finish(cacheName);
  await retry;
  stores.close();
  assert.equal(drafts.closed, 1);
});

test('a hidden page stays suspended when the draft database rejects its open', async () => {
  const { stores, context, finish, pending } = fixture();
  const opening = stores.show(context, () => assert.fail('hidden page resumed'));
  stores.hide();
  pending.get(draftsName).reject(Error('storage unavailable'));
  const cache = finish(cacheName);
  await opening;
  stores.close();
  assert.equal(cache.closed, 1);
});
