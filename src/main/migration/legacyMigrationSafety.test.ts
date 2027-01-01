import { syncBuiltinESMExports } from 'node:module';

import Database from 'better-sqlite3';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { DSH_PROFILE_DIR_NAME, LEGACY_OPENCLAW_BACKUP_DIR_NAME } from '../../shared/dshEngine/hostConstants';
import {
  MIGRATION_V2_COMPLETED_KV_KEY,
  MIGRATION_V2_REPORT_KV_KEY,
  MigrationV2Status,
} from '../../shared/migration/constants';
import { LegacyMigrationFiles, recoverLegacyMigrationFiles } from './legacyMigrationFiles';
import {
  canStartAfterMigration,
  LEGACY_SNAPSHOT_FILE,
  REPORT_EXPORT_PENDING,
  rollbackLegacyDatabase,
  snapshotLegacyDatabase,
  verifyInterruptedMigration,
} from './legacyMigrationSafety';
import { runLegacyOpenClawMigration } from './legacyOpenClawMigrator';

const roots: string[] = [];
const opened: Database.Database[] = [];

function connect(file: string) {
  const db = new Database(file, { timeout: 100 });
  opened.push(db);
  return db;
}

function fixture() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-safety-'));
  roots.push(userDataDir);
  fs.mkdirSync(path.join(userDataDir, 'openclaw', 'state'), { recursive: true });
  const sqlitePath = path.join(userDataDir, 'lobsterai.sqlite');
  const writer = connect(sqlitePath);
  writer.pragma('journal_mode = WAL');
  writer.exec(`
    CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER);
    INSERT INTO kv VALUES ('cowork.agent_engine', 'openclaw', 1);
    CREATE TABLE audit(value TEXT);
    INSERT INTO audit VALUES ('a');
  `);
  writer.pragma('wal_checkpoint(TRUNCATE)');
  const options = { userDataDir, sqlitePath, deferDisposableCacheCleanup: true };
  return { writer, options, migrate: () => runLegacyOpenClawMigration(options) };
}

function value(db: Database.Database, key: string) {
  return db.prepare('SELECT value FROM kv WHERE key=?').pluck().get(key);
}

function readEngineInFreshProcess(file: string) {
  return execFileSync(process.execPath, ['-e', `
    const db = require('better-sqlite3')(process.argv[1], { readonly: true });
    process.stdout.write(db.prepare("SELECT value FROM kv WHERE key='cowork.agent_engine'").pluck().get());
    db.close();
  `, file], { encoding: 'utf8' });
}

function failCommitMarker(writer: Database.Database) {
  writer.exec(`
    CREATE TRIGGER fail_commit_marker BEFORE INSERT ON kv
    WHEN NEW.key = '${MIGRATION_V2_COMPLETED_KV_KEY}'
    BEGIN SELECT RAISE(ABORT, 'simulated late failure'); END;
  `);
}

afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  for (const db of opened.splice(0)) if (db.open) db.close();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('legacy upgrade safety', () => {
  test.each(['session', 'image'])('keeps pending files when a new %s reference changes no row counts', async kind => {
    const { writer, options, migrate } = fixture();
    const root = options.userDataDir;
    const backupDir = path.join(root, LEGACY_OPENCLAW_BACKUP_DIR_NAME, '2026-10-01T00-00-00-000Z');
    fs.mkdirSync(backupDir, { recursive: true });
    writer.exec(`
      CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, claude_session_id TEXT, cwd TEXT);
      CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, metadata TEXT);
      INSERT INTO cowork_sessions VALUES ('a', NULL, '/a'), ('b', NULL, '/b');
      INSERT INTO cowork_messages VALUES ('m1', 'a', NULL), ('m2', 'b', NULL);
      BEGIN IMMEDIATE;
    `);
    await snapshotLegacyDatabase(writer, path.join(backupDir, LEGACY_SNAPSHOT_FILE));
    const files = LegacyMigrationFiles.begin(root, backupDir, options.sqlitePath);
    const log = path.join(root, DSH_PROFILE_DIR_NAME, 'sessions', 'cwd', 'pending', 'log.zst');
    const image = path.join(root, 'cowork-image-originals', 'b', 'image.jpg');
    files.write(log, Buffer.from('session'));
    files.write(image, Buffer.from('image'));
    writer.exec('ROLLBACK');

    if (kind === 'session') {
      writer.exec("UPDATE cowork_sessions SET claude_session_id='dsh:pending' WHERE id='b'");
    } else {
      writer.prepare("UPDATE cowork_messages SET metadata=? WHERE id='m2'").run(JSON.stringify({
        historyImageReferences: [{ path: image }],
      }));
    }
    expect(await migrate()).toMatchObject({
      status: MigrationV2Status.Failed, rolledBack: false, error: expect.stringContaining('file references changed'),
    });
    expect(fs.readFileSync(log, 'utf8')).toBe('session');
    expect(fs.readFileSync(image, 'utf8')).toBe('image');

    writer.exec('UPDATE cowork_sessions SET claude_session_id=NULL; UPDATE cowork_messages SET metadata=NULL');
    recoverLegacyMigrationFiles(root, writer);
    expect(fs.existsSync(log)).toBe(false);
    expect(fs.existsSync(image)).toBe(false);
  });

  test('accepts an unchanged legacy schema but blocks new file-reference columns on recovery', async () => {
    const { writer, options } = fixture();
    writer.exec(`
      CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, claude_session_id TEXT);
      CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, content TEXT);
      INSERT INTO cowork_sessions VALUES ('a', NULL);
      INSERT INTO cowork_messages VALUES ('m', 'text');
      BEGIN IMMEDIATE;
    `);
    await snapshotLegacyDatabase(writer, path.join(options.userDataDir, LEGACY_SNAPSHOT_FILE));
    writer.exec('ROLLBACK');
    const verify = writer.transaction(() => verifyInterruptedMigration(writer, options.userDataDir)).immediate;
    expect(verify).not.toThrow();
    writer.exec('ALTER TABLE cowork_messages ADD COLUMN metadata TEXT');
    expect(verify).toThrow('schema changed in cowork_messages');
  });

  test('includes a committed WAL row even when a reader pins the previous revision', async () => {
    const { writer, options, migrate } = fixture();
    const reader = connect(options.sqlitePath);
    reader.exec('BEGIN');
    expect(reader.prepare('SELECT COUNT(*) FROM audit').pluck().get()).toBe(1);
    writer.exec("INSERT INTO audit VALUES ('b')");
    writer.close();

    const result = await migrate();
    expect(result.status).toBe(MigrationV2Status.Completed);
    const backup = connect(result.report!.sqliteSnapshotPath);
    expect(backup.prepare('SELECT value FROM audit ORDER BY value').pluck().all()).toEqual(['a', 'b']);
    expect(value(backup, MIGRATION_V2_COMPLETED_KV_KEY)).toBeUndefined();
    expect(value(backup, 'cowork.agent_engine')).toBe('openclaw');
    expect(reader.prepare('SELECT COUNT(*) FROM audit').pluck().get()).toBe(1);
    reader.close();
    expect(value(connect(options.sqlitePath), 'cowork.agent_engine')).toBe('dsh');
  });

  test('rolls back earlier migration writes and restores moved MCP packages on a late failure', async () => {
    const { writer, options, migrate } = fixture();
    const legacy = path.join(options.userDataDir, 'openclaw', 'mcp-packages');
    fs.mkdirSync(legacy);
    fs.writeFileSync(path.join(legacy, 'package.txt'), 'keep');
    failCommitMarker(writer);
    writer.close();
    const pinned = connect(options.sqlitePath);
    pinned.exec('BEGIN');
    expect(value(pinned, 'cowork.agent_engine')).toBe('openclaw');
    const failure = await migrate();
    expect(failure).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: true });
    expect(failure.error).toContain('simulated late failure');
    pinned.close();
    expect(readEngineInFreshProcess(options.sqlitePath)).toBe('openclaw');
    const reopened = connect(options.sqlitePath);
    expect(reopened.prepare('SELECT key, value FROM kv').all()).toEqual([
      { key: 'cowork.agent_engine', value: 'openclaw' },
    ]);
    expect(fs.readFileSync(path.join(legacy, 'package.txt'), 'utf8')).toBe('keep');
    reopened.exec('DROP TRIGGER fail_commit_marker');
    reopened.close();
    expect((await migrate()).status).toBe(MigrationV2Status.Completed);
    expect((await migrate()).status).toBe(MigrationV2Status.Skipped);
  });

  test.each([false, true])('restores merged packages without touching existing files, cross-device=%s', async crossDevice => {
    const { writer, options, migrate } = fixture();
    const legacy = path.join(options.userDataDir, 'openclaw', 'mcp-packages');
    const current = path.join(options.userDataDir, 'mcp-packages');
    fs.mkdirSync(legacy);
    fs.mkdirSync(current);
    fs.writeFileSync(path.join(legacy, 'old'), 'original');
    fs.writeFileSync(path.join(legacy, 'shared'), 'legacy');
    fs.writeFileSync(path.join(current, 'shared'), 'installed');
    failCommitMarker(writer);
    writer.close();
    const rename = fs.renameSync;
    let copied = false;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (crossDevice && path.dirname(String(from)) === legacy) {
        copied = true;
        throw Object.assign(new Error('cross-device rename'), { code: 'EXDEV' });
      }
      rename(from, to);
    });
    syncBuiltinESMExports();
    expect(await migrate()).toMatchObject({
      status: MigrationV2Status.Failed, rolledBack: true, error: 'simulated late failure',
    });
    expect(copied).toBe(crossDevice);
    expect(fs.readFileSync(path.join(legacy, 'old'), 'utf8')).toBe('original');
    expect(fs.readFileSync(path.join(legacy, 'shared'), 'utf8')).toBe('legacy');
    expect(fs.readdirSync(current)).toEqual(['shared']);
    expect(fs.readFileSync(path.join(current, 'shared'), 'utf8')).toBe('installed');
  });

  test('reports incomplete rollback if MCP restoration fails after SQLite rollback', async () => {
    const { writer, options, migrate } = fixture();
    const legacy = path.join(options.userDataDir, 'openclaw', 'mcp-packages');
    fs.mkdirSync(legacy);
    fs.writeFileSync(path.join(legacy, 'package.txt'), 'keep');
    failCommitMarker(writer);
    writer.close();
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === legacy) throw new Error('cannot restore directory');
      rename(from, to);
    });
    syncBuiltinESMExports();
    expect(await migrate()).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: false });
    expect(value(connect(options.sqlitePath), 'cowork.agent_engine')).toBe('openclaw');
    expect(fs.readFileSync(path.join(options.userDataDir, 'mcp-packages', 'package.txt'), 'utf8')).toBe('keep');
  });

  test('defers a failed report export and retries it from the committed report on restart', async () => {
    const { writer, options, migrate } = fixture();
    writer.close();
    // The archive is written after the online backup and before COMMIT.
    const reader = connect(options.sqlitePath);
    const rename = fs.renameSync;
    const blocked = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (path.basename(String(to)) === 'incompatible-modules-backup.tar.gz') {
        reader.exec('BEGIN');
        expect(value(reader, 'cowork.agent_engine')).toBe('openclaw');
      }
      if (path.basename(String(to)) === 'migration-report.json') throw new Error('report unavailable');
      rename(from, to);
    });
    syncBuiltinESMExports();
    const result = await migrate();
    expect(result.status).toBe(MigrationV2Status.Completed);
    const reportFile = path.join(result.report!.backupDir, 'migration-report.json');
    expect(fs.existsSync(reportFile)).toBe(false);
    expect(fs.readdirSync(result.report!.backupDir).some(name => name.endsWith('.tmp'))).toBe(false);
    expect(reader.inTransaction).toBe(true);
    expect(fs.statSync(options.sqlitePath + '-wal').size).toBeGreaterThan(0);
    reader.close();
    expect(readEngineInFreshProcess(options.sqlitePath)).toBe('dsh');
    const db = connect(options.sqlitePath);
    expect(value(db, MIGRATION_V2_COMPLETED_KV_KEY)).toBeTruthy();
    expect(value(db, REPORT_EXPORT_PENDING)).toBe(result.report!.migratedAt);
    expect(JSON.parse(String(value(db, MIGRATION_V2_REPORT_KV_KEY)))).toEqual(result.report);
    db.close();
    blocked.mockRestore();
    syncBuiltinESMExports();
    expect((await migrate()).status).toBe(MigrationV2Status.Skipped);
    expect(JSON.parse(fs.readFileSync(reportFile, 'utf8'))).toEqual(result.report);
    expect(value(connect(options.sqlitePath), REPORT_EXPORT_PENDING)).toBeUndefined();
  });

  test('fails before mutation when the snapshot cannot be created', async () => {
    const { writer, options, migrate } = fixture();
    writer.close();
    fs.writeFileSync(path.join(options.userDataDir, LEGACY_OPENCLAW_BACKUP_DIR_NAME), 'occupied');
    const result = await migrate();
    expect(result).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: false });
    expect(value(connect(options.sqlitePath), 'cowork.agent_engine')).toBe('openclaw');
    expect(canStartAfterMigration(result.status)).toBe(false);
  });

  test('rejects a false rollback when a migration marker actually committed', async () => {
    const { writer, options } = fixture();
    writer.exec('BEGIN IMMEDIATE');
    const original = await snapshotLegacyDatabase(writer, path.join(options.userDataDir, 'pre.sqlite'));
    const reader = connect(options.sqlitePath);
    reader.exec('BEGIN');
    expect(value(reader, MIGRATION_V2_COMPLETED_KV_KEY)).toBeUndefined();
    writer.prepare('INSERT INTO kv VALUES (?, ?, 1)').run(MIGRATION_V2_COMPLETED_KV_KEY, 'committed');
    writer.exec('COMMIT');
    expect(rollbackLegacyDatabase(writer, original)).toBe(false);
    reader.close();
    expect(value(connect(options.sqlitePath), MIGRATION_V2_COMPLETED_KV_KEY)).toBe('committed');
  });

  test('stops seeding when SQLite rolls back the outer transaction during a session update', async () => {
    const { writer, options, migrate } = fixture();
    writer.exec(`
      CREATE TABLE cowork_sessions (id TEXT PRIMARY KEY, claude_session_id TEXT);
      CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT);
      INSERT INTO cowork_sessions VALUES ('a', NULL), ('b', NULL);
      INSERT INTO cowork_messages VALUES ('m1', 'a', 'user', 'first'), ('m2', 'b', 'user', 'second');
      CREATE TRIGGER cancel_seeding BEFORE UPDATE OF claude_session_id ON cowork_sessions
      WHEN OLD.id = 'a' BEGIN SELECT RAISE(ROLLBACK, 'simulated transaction loss'); END;
    `);
    writer.close();
    const result = await migrate();
    expect(result).toMatchObject({ status: MigrationV2Status.Failed, rolledBack: false });
    const reopened = connect(options.sqlitePath);
    expect(value(reopened, MIGRATION_V2_COMPLETED_KV_KEY)).toBeUndefined();
    expect(reopened.prepare('SELECT claude_session_id FROM cowork_sessions ORDER BY id').pluck().all())
      .toEqual([null, null]);
  });

  test('permits normal startup only after completion or an intentional skip', () => {
    expect(canStartAfterMigration(MigrationV2Status.Completed)).toBe(true);
    expect(canStartAfterMigration(MigrationV2Status.Skipped)).toBe(true);
    expect(canStartAfterMigration(MigrationV2Status.Failed)).toBe(false);
  });
});
