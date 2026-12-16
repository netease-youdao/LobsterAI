// Sequence numbers arrive as decimal strings and may exceed SQLite's integer range.
export const createSnapshots = 'CREATE TABLE IF NOT EXISTS snapshots (scope TEXT NOT NULL, device TEXT NOT NULL, session TEXT NOT NULL, seq TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(scope, device, session))';
export const writeSnapshot = 'INSERT INTO snapshots(scope,device,session,seq,body) VALUES(?,?,?,?,?) ON CONFLICT(scope,device,session) DO UPDATE SET seq=excluded.seq, body=excluded.body WHERE length(excluded.seq)>length(snapshots.seq) OR (length(excluded.seq)=length(snapshots.seq) AND excluded.seq>=snapshots.seq)';
export const readSnapshot = 'SELECT body FROM snapshots WHERE scope=? AND device=? AND session=?';
export const snapshotBytes = 'SELECT COALESCE(SUM(length(CAST(body AS BLOB))),0) FROM snapshots';

export const deleteSnapshots = 'DELETE FROM snapshots';
export const compactSnapshotsDatabase = 'VACUUM';
export const truncateSnapshotJournal = 'PRAGMA wal_checkpoint(TRUNCATE)';
