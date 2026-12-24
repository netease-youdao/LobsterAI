import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { EnterpriseAccountMode, EnterpriseMemberRole } from '../shared/enterpriseAccount/constants';
import { AccountStoreKey, mediaScopeForIdentity, readAccountIdentity, remoteOwnerForIdentity } from './accountIdentity';

describe('account identity reads', () => {
  let db: Database.Database;
  const write = (key: string, value: unknown) => {
    db.prepare('INSERT OR REPLACE INTO kv VALUES (?, ?)').run(key, JSON.stringify(value));
  };
  const remote = () => remoteOwnerForIdentity(readAccountIdentity(db));
  const media = (enterprise = false) => mediaScopeForIdentity(readAccountIdentity(db), 7, enterprise);

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    write(AccountStoreKey.Tokens, { accessToken: 'fixture' });
    write(AccountStoreKey.User, { userId: 42 });
  });
  afterEach(() => { db.close(); });

  test('reuses only the statement, including across a rollback, a direct update and sign-out', () => {
    const prepare = vi.spyOn(db, 'prepare');
    expect(remote()).toEqual({ userId: '42', scopeKey: 'personal' });
    expect(media()).toEqual({ ownerAccountKey: 'personal:42', accountGeneration: 7 });
    expect(prepare).toHaveBeenCalledTimes(1);
    db.exec('BEGIN');
    write(AccountStoreKey.User, { id: 73 });
    expect(remote()?.userId).toBe('73');
    db.exec('ROLLBACK');
    expect(remote()?.userId).toBe('42');
    write(AccountStoreKey.RemotePending, true);
    expect(remote()).toBeNull();
    expect(media()?.ownerAccountKey).toBe('personal:42');
    db.prepare('DELETE FROM kv WHERE key = ?').run(AccountStoreKey.Tokens);
    expect(media()).toBeNull();
    expect(remote()).toBeNull();
  });

  test('an enterprise identity cannot fall back to personal while context is pending', () => {
    expect(media(true)).toBeNull();
    write(AccountStoreKey.User, { userId: 42, accountMode: EnterpriseAccountMode.Enterprise });
    expect(media()).toBeNull();
    expect(remote()).toBeNull();
    write(AccountStoreKey.Enterprise, {
      enterpriseId: 15, memberId: 42, role: EnterpriseMemberRole.Member, enterpriseName: 'fixture',
    });
    expect(media(true)?.ownerAccountKey).toBe('enterprise:42:15');
    expect(remote()).toEqual({ userId: '42', scopeKey: 'enterprise:15' });
  });

  test('remote access still requires a positive numeric server id', () => {
    write(AccountStoreKey.User, { yid: 'alias' });
    expect(media()?.ownerAccountKey).toBe('personal:alias');
    expect(remote()).toBeNull();
    for (const id of ['0', '-7', '01', Number.MAX_SAFE_INTEGER + 1]) {
      write(AccountStoreKey.User, { id });
      expect(remote()).toBeNull();
    }
    db.prepare('UPDATE kv SET value = ? WHERE key = ?').run('{', AccountStoreKey.Tokens);
    expect(readAccountIdentity(db)).toBeNull();
  });
});
