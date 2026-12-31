import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { getDbMutationToken, hasTableCached, prepareCached } from './sqliteStmtCache';

const openDbs: Database.Database[] = [];

function createDb(): Database.Database {
  const db = new Database(':memory:');
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop()!;
    if (db.open) db.close();
  }
});

describe('sqliteStmtCache', () => {
  test('reuses prepared statements and invalidates when schema_version changes', () => {
    const db = createDb();
    db.exec('CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT)');
    const s1 = prepareCached(db, 'SELECT val FROM items WHERE id = ?');
    const s2 = prepareCached(db, 'SELECT val FROM items WHERE id = ?');
    expect(s1).toBe(s2);

    db.exec('ALTER TABLE items ADD COLUMN extra TEXT');
    const s3 = prepareCached(db, 'SELECT val FROM items WHERE id = ?');
    expect(s3).not.toBe(s1);
  });

  test('caches table existence and invalidates on CREATE/DROP TABLE', () => {
    const db = createDb();
    expect(hasTableCached(db, 'sample_tbl')).toBe(false);
    expect(hasTableCached(db, 'sample_tbl')).toBe(false);

    db.exec('CREATE TABLE sample_tbl (id INTEGER PRIMARY KEY)');
    expect(hasTableCached(db, 'sample_tbl')).toBe(true);

    db.exec('DROP TABLE sample_tbl');
    expect(hasTableCached(db, 'sample_tbl')).toBe(false);
  });

  test('mutation token changes on writes and remains stable on reads', () => {
    const db = createDb();
    db.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT)');
    const t0 = getDbMutationToken(db);
    expect(getDbMutationToken(db)).toBe(t0);

    prepareCached(db, 'INSERT INTO kv VALUES (?, ?)').run('a', '1');
    const t1 = getDbMutationToken(db);
    expect(t1).not.toBe(t0);
    expect(getDbMutationToken(db)).toBe(t1);

    prepareCached(db, 'UPDATE kv SET v = ? WHERE k = ?').run('2', 'a');
    const t2 = getDbMutationToken(db);
    expect(t2).not.toBe(t1);
  });
});
