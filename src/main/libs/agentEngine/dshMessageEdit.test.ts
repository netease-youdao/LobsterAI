import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { CoworkMessageEditPhase } from '../../../shared/cowork/messageEdit';
import { CoworkMessageEditStore } from '../coworkMessageEditStore';
import { CoworkMessageVersionStore } from '../coworkMessageVersionStore';
import { DshMessageEditCoordinator } from './dshMessageEdit';

const databases: Database.Database[] = [];

function createEditHarness(options?: {
  fork?: ReturnType<typeof vi.fn>;
  send?: ReturnType<typeof vi.fn>;
}) {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY,
      claude_session_id TEXT,
      status TEXT NOT NULL DEFAULT 'completed',
      updated_at INTEGER NOT NULL DEFAULT 1000
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL DEFAULT 1000,
      sequence INTEGER
    );
    CREATE TABLE cowork_session_capsules (
      session_id TEXT PRIMARY KEY,
      version INTEGER NOT NULL DEFAULT 1,
      revision INTEGER NOT NULL DEFAULT 1,
      capsule_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 1000,
      last_source TEXT NOT NULL DEFAULT 'post_run',
      last_compacted_at INTEGER
    );
  `);

  const write = <T>(_sessionId: string, operation: () => T): T => db.transaction(operation)();
  const edits = new CoworkMessageEditStore(db, write);
  const versions = new CoworkMessageVersionStore(db, write);

  db.prepare('INSERT INTO cowork_sessions (id, claude_session_id, status, updated_at) VALUES (?, ?, ?, ?)')
    .run('cw-1', 'dsh:orig-1', 'completed', 1000);
  db.prepare('INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('u1', 'cw-1', 'user', 'turn 1', null, 1001, 1);
  db.prepare('INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('a1', 'cw-1', 'assistant', 'reply 1', JSON.stringify({ dshSessionId: 'dsh:orig-1', seq: 5 }), 1002, 2);
  db.prepare('INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('u2', 'cw-1', 'user', 'turn 2', null, 1003, 3);
  db.prepare('INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('a2', 'cw-1', 'assistant', 'reply 2', JSON.stringify({ dshSessionId: 'dsh:orig-1', seq: 9 }), 1004, 4);

  const events: string[] = [];
  const fork = options?.fork ?? vi.fn(async () => 'dsh:fork-1');
  const send = options?.send ?? vi.fn(async () => {
    throw new Error('send failed');
  });
  const bindingChanged = vi.fn(() => {
    events.push('bindingChanged');
  });
  const finishBinding = vi.fn(() => {
    events.push('finishBinding');
  });
  const beginPendingBinding = vi.fn(() => {
    events.push('beginPendingBinding');
    return finishBinding;
  });
  const discardFork = vi.fn((sessionId: string, forkedSessionId: string) => {
    events.push(`discardFork:${sessionId}:${forkedSessionId}`);
  });

  const coordinator = new DshMessageEditCoordinator({
    edits,
    versions,
    getSession: (id) => {
      const row = db.prepare('SELECT claude_session_id, status FROM cowork_sessions WHERE id = ?')
        .get(id) as { claude_session_id: string | null; status: 'completed' | 'idle' | 'running' | 'error' } | undefined;
      return row ? { claudeSessionId: row.claude_session_id, status: row.status } : null;
    },
    latestUser: (id) => {
      const row = db.prepare("SELECT id, content, created_at FROM cowork_messages WHERE session_id = ? AND type = 'user' ORDER BY sequence DESC LIMIT 1")
        .get(id) as { id: string; content: string; created_at: number } | undefined;
      return row ? { id: row.id, type: 'user', content: row.content, timestamp: row.created_at } : null;
    },
    isRunning: () => false,
    fork: fork as (id: string, atSeq: number) => Promise<string>,
    send: send as (id: string, prompt: string, opts: unknown) => Promise<void>,
    bindingChanged,
    beginPendingBinding,
    discardFork,
  });

  return {
    db,
    edits,
    versions,
    coordinator,
    events,
    fork,
    send,
    bindingChanged,
    beginPendingBinding,
    finishBinding,
    discardFork,
  };
}

afterEach(() => {
  for (const db of databases.splice(0)) {
    if (db.open) db.close();
  }
});

describe('DshMessageEditCoordinator', () => {
  test('discards the newly forked DSH session before releasing beginPendingBinding when preparation fails', async () => {
    const h = createEditHarness();

    await expect(h.coordinator.edit(
      { sessionId: 'cw-1', messageId: 'u2', prompt: 'edited' },
      {
        checkAccount: () => {
          throw new Error('account switched');
        },
      },
    )).rejects.toThrow('account switched');

    expect(h.discardFork).toHaveBeenCalledTimes(1);
    expect(h.discardFork).toHaveBeenCalledWith('cw-1', 'dsh:fork-1');
    expect(h.events.indexOf('discardFork:cw-1:dsh:fork-1')).toBeLessThan(h.events.indexOf('finishBinding'));
    expect(h.db.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id = ?').get('cw-1'))
      .toEqual({ claude_session_id: 'dsh:orig-1' });
  });

  test('restores the original DSH session and discards the unused fork when replacement send fails', async () => {
    const h = createEditHarness({
      send: vi.fn(async () => {
        throw new Error('transport error');
      }),
    });

    await expect(h.coordinator.edit(
      { sessionId: 'cw-1', messageId: 'u2', prompt: 'edited' },
      {},
    )).rejects.toThrow('transport error');

    expect(h.db.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id = ?').get('cw-1'))
      .toEqual({ claude_session_id: 'dsh:orig-1' });
    expect(h.edits.pending('cw-1')).toBeNull();
    expect(h.discardFork).toHaveBeenCalledTimes(1);
    expect(h.discardFork).toHaveBeenCalledWith('cw-1', 'dsh:fork-1');
  });

  test('keeps the forked DSH session once replacement send accepts and commits the edit', async () => {
    let dbRef: Database.Database | null = null;
    const h = createEditHarness({
      send: vi.fn(async (sessionId: string, prompt: string, opts: { onAccepted?: () => void }) => {
        dbRef?.prepare('INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run('u2-v2', sessionId, 'user', prompt, null, 2000, 3);
        opts.onAccepted?.();
      }),
    });
    dbRef = h.db;

    await h.coordinator.edit(
      { sessionId: 'cw-1', messageId: 'u2', prompt: 'edited v2' },
      {},
    );

    expect(h.discardFork).not.toHaveBeenCalled();
    expect(h.db.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id = ?').get('cw-1'))
      .toEqual({ claude_session_id: 'dsh:fork-1' });
  });

  test('recover restores the original DSH session and discards the abandoned forked DSH session', () => {
    const h = createEditHarness();
    const operation = {
      operationId: 'op-crashed-1',
      sessionId: 'cw-1',
      sessionKey: '',
      messageId: 'u2',
      prompt: 'edited',
      phase: CoworkMessageEditPhase.Prepared,
      runId: 'run-1',
      prefixEntryIds: [],
      dsh: { originalSessionId: 'dsh:orig-1', forkedSessionId: 'dsh:fork-crashed' },
    };
    h.edits.prepare(operation);
    h.edits.truncate(operation);

    expect(h.db.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id = ?').get('cw-1'))
      .toEqual({ claude_session_id: 'dsh:fork-crashed' });

    h.coordinator.recover('cw-1', 'op-crashed-1');

    expect(h.db.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id = ?').get('cw-1'))
      .toEqual({ claude_session_id: 'dsh:orig-1' });
    expect(h.edits.pending('cw-1')).toBeNull();
    expect(h.discardFork).toHaveBeenCalledTimes(1);
    expect(h.discardFork).toHaveBeenCalledWith('cw-1', 'dsh:fork-crashed');
  });
});
