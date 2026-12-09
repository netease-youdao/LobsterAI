import Database from 'better-sqlite3';

import { type LiveProjectionInput, projectLiveMessage } from './remoteLiveProjection';

// This child never writes the core DB; supervisor kills on timeout, error, idle expiry, or maxJobs.
process.on('message', (request: { type?: string; jobId?: string; input?: LiveProjectionInput }) => {
  const input = request?.input, jobId = request?.jobId;
  let db: Database.Database | null = null;
  try {
    if (request?.type !== 'remote.history.job' || typeof jobId !== 'string' || !/^[a-f0-9-]{36}$/u.test(jobId) || !input || typeof input.database !== 'string' || typeof input.localId !== 'string' || typeof input.objectId !== 'string'
      || !/^[1-9]\d*$/u.test(input.revision)) throw new Error('REMOTE_LIVE_INVALID_JOB');
    db = new Database(input.database, { readonly: true, fileMustExist: true, timeout: 100 });
    const result = projectLiveMessage(db, input);
    db.close();
    db = null;
    process.send?.({ jobId, result });
  } catch (error) {
    try { db?.close(); } catch { /* Best-effort readonly close before worker exit. */ }
    process.send?.({ jobId, error: error instanceof Error ? error.message : 'REMOTE_LIVE_PROJECTION_FAILED' }, () => { process.exit(1); });
  }
});
