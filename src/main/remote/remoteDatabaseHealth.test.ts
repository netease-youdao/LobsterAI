import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, it, vi } from 'vitest';

import { REMOTE_EXECUTION_HEALTH_TABLES, RemoteDatabaseHealth, type RemoteDatabaseHealthOptions } from './remoteDatabaseHealth';

const folders: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});
function fixture(options?: RemoteDatabaseHealthOptions) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-db-health-')); folders.push(directory);
  const file = path.join(directory, 'isolated.sqlite');
  const db = new Database(file); db.exec('CREATE TABLE evidence(id TEXT PRIMARY KEY); INSERT INTO evidence VALUES(\'known\')'); db.close();
  return { file, health: new RemoteDatabaseHealth(file, options) };
}
it('uses a real read-only SQLite integrity worker and keeps unknown closed until verified', async () => {
  const f = fixture(); expect(f.health.current()).toBe(false);
  await expect(f.health.verify()).resolves.toBe(true);
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(f.health.current()).toBe(true);
});
it('retains a verified healthy result across the default multi-minute cache window', async () => {
  const f = fixture();
  const base = 1_700_000_000_000;
  let now = base;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  await expect(f.health.verify()).resolves.toBe(true);
  now = base + 120_000;
  expect(f.health.current()).toBe(true);
  now = base + 5 * 60_000 + 1;
  expect(f.health.current()).toBe(false);
});
it('returns unknown after invalidation and fails closed on actual corrupted SQLite bytes', async () => {
  const f = fixture(); await f.health.verify(); f.health.invalidate();
  expect(f.health.current()).toBe(false);
  fs.writeFileSync(f.file, 'not a SQLite database');
  await expect(f.health.verify()).resolves.toBe(false); expect(f.health.current()).toBe(false);
});

it('verifies targeted execution tables without scanning unrelated payload tables and fails closed when targeted data corrupts', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-db-health-targeted-')); folders.push(directory);
  const file = path.join(directory, 'core.sqlite');
  const db = new Database(file);
  db.exec(`CREATE TABLE remote_state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO remote_state VALUES ('databaseInstance', '"db-1"');
    CREATE TABLE cowork_messages(id INTEGER PRIMARY KEY, content TEXT);`);
  const insert = db.prepare('INSERT INTO cowork_messages VALUES (?, ?)');
  db.transaction(() => { for (let i = 0; i < 200; i++) insert.run(i, 'x'.repeat(2000)); })();
  db.close();

  const health = new RemoteDatabaseHealth(file, { tables: REMOTE_EXECUTION_HEALTH_TABLES });
  await expect(health.verify()).resolves.toBe(true);
  expect(health.current()).toBe(true);

  health.invalidate();
  const bytes = fs.readFileSync(file);
  // Corrupt page 2 (root page of remote_state).
  bytes.fill(0xff, 4096, 4096 + 128);
  fs.writeFileSync(file, bytes);
  await expect(health.verify()).resolves.toBe(false);
  expect(health.current()).toBe(false);
});

it('rejects invalid table identifiers in targeted health options', () => {
  expect(() => new RemoteDatabaseHealth('/tmp/unused.sqlite', { tables: ['remote_state; DROP TABLE remote_state'] })).toThrow('Invalid database health table name');
});
