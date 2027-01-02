import Database from 'better-sqlite3';
import { expect, test } from 'vitest';

import { ensureTranscriptPageIndexes } from './dshTranscriptPageRows';
import { ensureExternalUsageIndex, externalUserBefore, pendingExternalUsage } from './externalTurnUsage';

test('filters explicit pending work and binds late ends by durable sequence, not insertion order', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE cowork_messages (session_id TEXT, id TEXT PRIMARY KEY, type TEXT, metadata TEXT)');
    const insert = db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?)');
    const ticket = {
      sessionId: 'session', userMessageId: 'original', traceId: 'trace', attemptId: 'trace',
      dshSessionId: 'host', endSeq: 8, stopped: false,
    };
    insert.run('session', 'legacy', 'user', '{bad');
    insert.run('session', 'older', 'user', JSON.stringify({ seq: 1, dshSessionId: 'host', llmTrace: {} }));
    insert.run('session', 'original', 'user', JSON.stringify({ seq: 5, dshSessionId: 'host', externalUsagePending: ticket }));
    ensureTranscriptPageIndexes(db);
    ensureExternalUsageIndex(db);
    insert.run('session', 'foreign', 'user', JSON.stringify({ seq: 7, dshSessionId: 'other', externalUsagePending: ticket }));
    insert.run('session', 'later', 'user', JSON.stringify({ seq: 9, dshSessionId: 'host' }));
    insert.run('other', 'mismatch', 'user', JSON.stringify({ externalUsagePending: { ...ticket, userMessageId: 'mismatch' } }));
    expect(externalUserBefore(db, 'session', 'host', 8)).toBe('original');
    expect(externalUserBefore(db, 'session', 'host', 5)).toBe('older');
    expect(externalUserBefore(db, 'other', 'host', 8)).toBeUndefined();
    expect(pendingExternalUsage(db)).toEqual([ticket]);
    expect(() => db.transaction(() => {
      db.prepare('UPDATE cowork_messages SET metadata=NULL WHERE id=?').run('original');
      throw new Error('watermark write failed');
    })()).toThrow('watermark write failed');
    expect(pendingExternalUsage(db)).toEqual([ticket]);
    db.prepare('UPDATE cowork_messages SET metadata=NULL WHERE id=?').run('original');
    expect(pendingExternalUsage(db)).toEqual([]);
  } finally {
    db.close();
  }
});
