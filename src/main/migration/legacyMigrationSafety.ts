import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import { LEGACY_OPENCLAW_BACKUP_DIR_NAME } from '../../shared/dshEngine/hostConstants';
import {
  MIGRATION_V2_COMPLETED_KV_KEY,
  MIGRATION_V2_REPORT_KV_KEY,
  type MigrationV2Report,
  MigrationV2Status,
} from '../../shared/migration/constants';
import { createDataMigrationSqliteSnapshot } from '../libs/dataMigration/sqliteMigrationSnapshot';

export const REPORT_EXPORT_PENDING = 'engine.migration.v2.reportExportPending';
const REPORT_FILE = 'migration-report.json';

// Read key migration state and table sizes without materializing the message history.
function readMigrationState(db: Database.Database): string {
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").pluck().all() as string[];
  const counts = names.map(name => {
    const identifier = name.replace(/"/g, '""');
    return [name, db.prepare(`SELECT COUNT(*) FROM "${identifier}"`).pluck().get()];
  });
  const markers = names.includes('kv')
    ? db.prepare('SELECT key, value FROM kv WHERE key IN (?, ?, ?) ORDER BY key')
      .all(MIGRATION_V2_COMPLETED_KV_KEY, MIGRATION_V2_REPORT_KV_KEY, 'cowork.agent_engine')
    : [];
  return JSON.stringify({ counts, markers });
}

function verifyState(file: string, expected: string, checkIntegrity: boolean): void {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    db.exec('BEGIN');
    if (checkIntegrity && db.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error('SQLite rollback integrity check failed');
    }
    if (readMigrationState(db) !== expected) {
      throw new Error('Migration markers or table counts differ from the pre-migration state');
    }
  } finally {
    db.close();
  }
}

// The writer holds BEGIN IMMEDIATE across the online backup and all migration writes.
// A separate read connection lets SQLite include committed WAL frames even with old readers.
export async function snapshotLegacyDatabase(writer: Database.Database, destination: string): Promise<string> {
  if (!writer.inTransaction) throw new Error('Migration requires the SQLite writer lock');
  const expected = readMigrationState(writer);
  const reader = new Database(writer.name, { readonly: true, fileMustExist: true });
  try {
    await createDataMigrationSqliteSnapshot(reader, destination);
  } finally {
    reader.close();
  }
  verifyState(destination, expected, false);
  return expected;
}

export function rollbackLegacyDatabase(db: Database.Database, expected: string | undefined): boolean {
  try {
    const active = db.inTransaction;
    if (active) db.exec('ROLLBACK');
    db.close();
    if (expected === undefined) return false;
    verifyState(db.name, expected, true);
    // Counts and markers alone cannot rule out a commit that only updated existing rows.
    return active;
  } catch (error) {
    console.error('[MigrationV2] Could not verify SQLite rollback', error);
    return false;
  }
}

// SQLite is the durable report source. Retries only write to a local migration directory.
export function exportLegacyMigrationReport(db: Database.Database, userDataDir: string): void {
  try {
    const read = db.prepare('SELECT value FROM kv WHERE key = ?').pluck();
    const pending = read.get(REPORT_EXPORT_PENDING);
    if (!pending) return;
    const report = JSON.parse(String(read.get(MIGRATION_V2_REPORT_KV_KEY))) as MigrationV2Report;
    const root = path.join(userDataDir, LEGACY_OPENCLAW_BACKUP_DIR_NAME);
    const directory = report.backupDir;
    if (report.migratedAt !== pending || path.dirname(directory) !== root
      || !fs.lstatSync(directory).isDirectory() || !fs.lstatSync(root).isDirectory()) {
      throw new Error('Invalid migration report destination');
    }
    const file = path.join(directory, REPORT_FILE);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    db.prepare('DELETE FROM kv WHERE key = ? AND value = ?').run(REPORT_EXPORT_PENDING, pending);
  } catch (error) {
    console.warn('[MigrationV2] Report export deferred until next startup', error);
  }
}

export function canStartAfterMigration(status: MigrationV2Status): boolean {
  return status === MigrationV2Status.Completed || status === MigrationV2Status.Skipped;
}
