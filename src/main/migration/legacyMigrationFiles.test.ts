import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { buildSync } from 'esbuild';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { LEGACY_OPENCLAW_BACKUP_DIR_NAME } from '../../shared/dshEngine/hostConstants';
import { MIGRATION_V2_COMPLETED_KV_KEY, MigrationV2Status } from '../../shared/migration/constants';
import { runLegacyOpenClawMigration } from './legacyOpenClawMigrator';

const roots: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-files-'));
  roots.push(userDataDir);
  const file = (name: string) => path.join(userDataDir, name);
  const write = (name: string, value: string) => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), value);
  };
  const read = (name: string) => fs.readFileSync(file(name), 'utf8');
  const list = (name: string) => fs.existsSync(file(name))
    ? fs.readdirSync(file(name), { recursive: true, withFileTypes: true })
      .filter(item => item.isFile()).map(item => path.join(item.parentPath, item.name)).sort()
    : [];
  const options = { userDataDir, sqlitePath: file('lobsterai.sqlite'), deferDisposableCacheCleanup: true };
  const sql = <T>(action: (db: Database.Database) => T): T => {
    const db = new Database(options.sqlitePath);
    try { return action(db); } finally { db.close(); }
  };
  sql(db => {
    db.pragma('journal_mode = WAL');
    db.exec(`
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER);
      INSERT INTO kv VALUES ('cowork.agent_engine', 'openclaw', 1);
      CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, claude_session_id TEXT);
      CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT);
      INSERT INTO cowork_sessions VALUES ('a', NULL), ('b', NULL);
      INSERT INTO cowork_messages VALUES ('m1', 'a', 'user', 'first', NULL), ('m2', 'b', 'user', 'second', NULL);
      CREATE TABLE user_memories (text TEXT);
      INSERT INTO user_memories VALUES ('remember-before');
    `);
    db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='m1'").run(JSON.stringify({
      imageAttachmentPreviews: [{ name: 'picked', base64Data: '/9j/4AA=', mimeType: 'image/jpeg' }],
    }));
  });
  write('openclaw/mcp-packages/sample/readme', 'package');
  write('openclaw/state/skills/good/SKILL.md', 'good');
  write('openclaw/state/skills/existing/SKILL.md', 'unused');
  write('SKILLs/existing/notes.txt', 'keep');
  write('openclaw/state/workspace-main/SOUL.md', 'legacy');
  write('workspaces/main/MEMORY.md', 'user');
  write('workspaces/main/custom.md', 'unrelated');
  write('auth/xai-oauth.json', 'unknown format');
  write('openclaw/state/auth-profiles.json', JSON.stringify({
    profiles: { 'xai:test': { type: 'oauth', provider: 'xai', access: 'test-only' } },
  }));
  return {
    file, write, read, list, sql, options,
    migrate: () => runLegacyOpenClawMigration({ ...options, now: () => new Date('2026-10-01T00:00:00Z') }),
  };
}

const KillPoint = { Before: 'before', After: 'after' } as const;

// Bundle the current TypeScript source, independent of dist-electron. Only the
// isolated child terminates itself. No JS catch/finally can run after SIGKILL.
function interrupt(options: ReturnType<typeof fixture>['options'], point: typeof KillPoint[keyof typeof KillPoint]) {
  const bundle = buildSync({
    entryPoints: ['src/main/migration/legacyOpenClawMigrator.ts'],
    bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  }).outputFiles[0].text;
  const child = spawnSync(process.execPath, ['-', JSON.stringify(options)], {
    encoding: 'utf8', timeout: 20_000,
    input: bundle + `
      {
        const options = JSON.parse(process.argv[2]);
        const DB = require('better-sqlite3');
        const exec = DB.prototype.exec;
        DB.prototype.exec = function(sql) {
          if (this.name === options.sqlitePath && sql === 'COMMIT'
              && this.prepare('SELECT 1 FROM kv WHERE key = ?').get('${MIGRATION_V2_COMPLETED_KV_KEY}')) {
            if (${point === KillPoint.After}) exec.call(this, sql);
            require('node:fs').writeFileSync(options.sqlitePath + '.interrupted', 'yes');
            process.kill(process.pid, 'SIGKILL');
          }
          return exec.call(this, sql);
        };
        module.exports.runLegacyOpenClawMigration(options).then(result => console.error(result));
      }
    `,
  });
  expect(child.error).toBeUndefined();
  expect(fs.existsSync(options.sqlitePath + '.interrupted'), child.stderr).toBe(true);
  if (process.platform !== 'win32') expect(child.signal).toBe('SIGKILL');
}

describe('legacy migration file recovery', () => {
  test.each([true, false])('retains an editor save during the manifest flush, existing=%s', async existing => {
    const { file, write, read, migrate } = fixture();
    const name = path.join('workspaces', 'main', 'MEMORY.md');
    if (!existing) fs.unlinkSync(file(name));
    const append = fs.appendFileSync;
    const spy = vi.spyOn(fs, 'appendFileSync').mockImplementation((dest, line, options) => {
      append(dest, line, options);
      if (String(dest).endsWith('migration-manifest.jsonl') && JSON.parse(String(line)).target === name) {
        write(name, 'editor saved');
      }
    });
    syncBuiltinESMExports();
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: true });
    expect(read(name)).toBe('editor saved');
    spy.mockRestore();
    syncBuiltinESMExports();
    expect((await migrate()).status).toBe(MigrationV2Status.Completed);
    expect(read(name).trim()).toBe('editor saved\n\n- remember-before');
  });

  test('restores a save racing the final move of an existing original', async () => {
    const { file, write, read, migrate } = fixture();
    const name = 'workspaces/main/MEMORY.md';
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (from === file(name)) write(name, 'last save');
      rename(from, to);
    });
    syncBuiltinESMExports();
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: true });
    expect(read(name)).toBe('last save');
  });

  test('retains a package installed while the move was being recorded', async () => {
    const { write, read, migrate } = fixture();
    const append = fs.appendFileSync;
    vi.spyOn(fs, 'appendFileSync').mockImplementation((dest, line, options) => {
      append(dest, line, options);
      if (String(dest).endsWith('migration-manifest.jsonl') && JSON.parse(String(line)).target === 'mcp-packages') {
        write('mcp-packages/user', 'installed');
      }
    });
    syncBuiltinESMExports();
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: true });
    expect(read('mcp-packages/user')).toBe('installed');
    expect(read('openclaw/mcp-packages/sample/readme')).toBe('package');
  });

  test('restores an exclusive copy on filesystems without hard links', async () => {
    const { read, sql, migrate } = fixture();
    vi.spyOn(fs, 'linkSync').mockImplementation(() => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); });
    syncBuiltinESMExports();
    sql(db => db.exec(`
      CREATE TRIGGER fail_commit BEFORE INSERT ON kv WHEN NEW.key = '${MIGRATION_V2_COMPLETED_KV_KEY}'
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;
    `));
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: true, error: 'late failure' });
    expect(read('workspaces/main/MEMORY.md')).toBe('user');
    expect(read('auth/xai-oauth.json')).toBe('unknown format');
  });

  test('undoes all six destinations after a late failure and reimports the current data on retry', async () => {
    const { file, read, list, write, sql, migrate } = fixture();
    sql(db => db.exec(`
      CREATE TRIGGER fail_commit BEFORE INSERT ON kv WHEN NEW.key = '${MIGRATION_V2_COMPLETED_KV_KEY}'
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;
    `));
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: true });
    expect(read('workspaces/main/MEMORY.md')).toBe('user');
    expect(read('workspaces/main/custom.md')).toBe('unrelated');
    expect(read('auth/xai-oauth.json')).toBe('unknown format');
    expect(read('SKILLs/existing/notes.txt')).toBe('keep');
    expect(read('openclaw/mcp-packages/sample/readme')).toBe('package');
    for (const dir of ['workspaces/main/SOUL.md', 'SKILLs/good', 'cowork-image-originals', 'dsh-profile', 'mcp-packages']) {
      expect(fs.existsSync(file(dir))).toBe(false);
    }
    sql(db => db.exec("DROP TRIGGER fail_commit; UPDATE user_memories SET text='remember-after'"));
    write('openclaw/state/workspace-main/SOUL.md', 'latest');
    expect((await migrate()).status).toBe(MigrationV2Status.Completed);
    expect(read('workspaces/main/MEMORY.md').trim()).toBe('user\n\n- remember-after');
    expect(read('workspaces/main/SOUL.md')).toBe('latest');
    expect(JSON.parse(read('auth/xai-oauth.json')).credential.access).toBe('test-only');
    expect(read('SKILLs/good/SKILL.md')).toBe('good');
    expect(list('SKILLs/existing')).toHaveLength(1);
    expect(list('cowork-image-originals')).toHaveLength(1);
    expect(list('dsh-profile/sessions')).toHaveLength(2);
    expect(read('mcp-packages/sample/readme')).toBe('package');
  });

  test.each([KillPoint.Before, KillPoint.After])('recovers SIGKILL %s SQLite commit', async point => {
    const { options, list, read, sql, migrate } = fixture();
    interrupt(options, point);
    const logs = list('dsh-profile/sessions');
    const bindings = () => sql(db => db.prepare(
      'SELECT claude_session_id FROM cowork_sessions WHERE claude_session_id IS NOT NULL',
    ).pluck().all());
    const committed = point === KillPoint.After;
    expect(logs).toHaveLength(2);
    expect(bindings()).toHaveLength(committed ? 2 : 0);
    expect((await migrate()).status).toBe(committed ? MigrationV2Status.Skipped : MigrationV2Status.Completed);
    expect(bindings()).toHaveLength(2);
    expect(list('dsh-profile/sessions')).toHaveLength(2);
    expect(list('dsh-profile/sessions').every(item => logs.includes(item))).toBe(committed);
    expect(list('cowork-image-originals')).toHaveLength(1);
    expect(read('workspaces/main/MEMORY.md').trim()).toBe('user\n\n- remember-before');
    expect(read('mcp-packages/sample/readme')).toBe('package');
    expect(list(LEGACY_OPENCLAW_BACKUP_DIR_NAME).some(item => item.endsWith('migration-manifest.jsonl'))).toBe(false);
    expect((await migrate()).status).toBe(MigrationV2Status.Skipped);
  }, 30_000);

  test('preserves concurrent edits and blocks startup when ownership cannot be verified', async () => {
    const { options, write, read, migrate } = fixture();
    interrupt(options, KillPoint.Before);
    write('SKILLs/good/new.txt', 'user edit');
    for (let i = 0; i < 2; i++) {
      expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: false });
      expect(read('SKILLs/good/new.txt')).toBe('user edit');
      expect(read('openclaw/mcp-packages/sample/readme')).toBe('package');
    }
  }, 30_000);

  test('replays a pending manifest only against its original database and rejects path traversal', async () => {
    const { file, options, list, read, migrate } = fixture();
    interrupt(options, KillPoint.Before);
    const manifest = list(LEGACY_OPENCLAW_BACKUP_DIR_NAME).find(item => item.endsWith('migration-manifest.jsonl'))!;
    const original = fs.readFileSync(manifest);
    fs.renameSync(options.sqlitePath, file('original.sqlite'));
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: false });
    fs.renameSync(file('original.sqlite'), options.sqlitePath);
    fs.appendFileSync(manifest, JSON.stringify({ kind: 'directory', target: 'workspaces/../auth' }) + '\n');
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: false });
    expect(read('mcp-packages/sample/readme')).toBe('package');
    fs.writeFileSync(manifest, original);
    expect((await migrate()).status).toBe(MigrationV2Status.Completed);
    expect(list('dsh-profile/sessions')).toHaveLength(2);
  }, 30_000);

  test('recovers a lost outer transaction without keeping unbound DSH logs', async () => {
    const { list, sql, migrate } = fixture();
    sql(db => db.exec(`
      CREATE TRIGGER lose_transaction BEFORE UPDATE OF claude_session_id ON cowork_sessions
      WHEN OLD.id = 'b' BEGIN SELECT RAISE(ROLLBACK, 'lost transaction'); END;
    `));
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: false });
    const logs = list('dsh-profile/sessions');
    expect(logs.length).toBeGreaterThan(0);
    sql(db => db.exec('DROP TRIGGER lose_transaction'));
    expect((await migrate()).status).toBe(MigrationV2Status.Completed);
    expect(list('dsh-profile/sessions')).toHaveLength(2);
    expect(list('dsh-profile/sessions').some(item => logs.includes(item))).toBe(false);
    expect(list('cowork-image-originals')).toHaveLength(1);
  });

  test('skips an incomplete legacy skill without publishing a partial tree or discarding its source', async () => {
    const { file, read, write, migrate } = fixture();
    write('openclaw/state/skills/broken/SKILL.md', 'intact');
    fs.symlinkSync(file('missing'), file('openclaw/state/skills/broken/linked'), 'junction');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await migrate();
    expect(result.status).toBe(MigrationV2Status.Completed);
    expect(result.report?.summary).toMatchObject({ skillsMigrated: 1, skippedSkills: ['broken'] });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipped incomplete legacy skill'), 'broken');
    expect(fs.existsSync(file('SKILLs/broken'))).toBe(false);
    expect(read('openclaw/state/skills/broken/SKILL.md')).toBe('intact');
    expect(read('SKILLs/good/SKILL.md')).toBe('good');
  });
});
