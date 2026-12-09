import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, it, vi } from 'vitest';

import { RemoteDatabaseHealth, type RemoteDatabaseHealthOptions } from './remoteDatabaseHealth';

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
