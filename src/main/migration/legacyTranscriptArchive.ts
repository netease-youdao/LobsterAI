import { promises as fs } from 'node:fs';
import path from 'node:path';

import type Database from 'better-sqlite3';

import { LEGACY_OPENCLAW_BACKUP_DIR_NAME } from '../../shared/dshEngine/hostConstants';
import { MIGRATION_V2_COMPLETED_KV_KEY } from '../../shared/migration/constants';
import { extractMatchingEntriesFromTarGz } from './tarGzUtil';

/** Early v2 builds archived the entire state directory. Publish a read-only
 * transcript source once, without putting old runtime files back in service. */
export async function prepareArchivedLegacyTranscripts(userData: string, db: Database.Database): Promise<void> {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(MIGRATION_V2_COMPLETED_KV_KEY) as
    { value: string } | undefined;
  if (!row) return;
  let marker: { backupDir?: string } | null;
  try { marker = JSON.parse(row.value); } catch { return; }
  if (typeof marker?.backupDir !== 'string') return;
  const backups = path.resolve(userData, LEGACY_OPENCLAW_BACKUP_DIR_NAME);
  const directory = path.resolve(marker.backupDir);
  if (path.dirname(directory) !== backups) return;
  const archive = path.join(directory, 'legacy-openclaw-state.tar.gz');
  const cache = path.join(directory, 'openclaw-transcripts');
  if (await fs.stat(cache).catch((): null => null) || !await fs.stat(archive).catch((): null => null)) return;
  const actualDirectory = await fs.realpath(directory);
  if (path.dirname(actualDirectory) !== await fs.realpath(backups)
    || await fs.realpath(archive) !== path.join(actualDirectory, path.basename(archive))) return;

  const temporary = await fs.mkdtemp(path.join(directory, '.openclaw-transcripts-'));
  try {
    await extractMatchingEntriesFromTarGz(archive, temporary, entry =>
      /^openclaw-state\/(?:agents\/[\w-]+\/agent\/openclaw-agent\.sqlite(?:-wal|-shm)?|(?:agents\/[\w-]+\/)?sessions\/(?:sessions\.json|[\w-]+\.jsonl))$/.test(entry));
    await fs.rename(temporary, cache);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}
