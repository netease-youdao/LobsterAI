import Database from 'better-sqlite3';
import { expect, test } from 'vitest';

import { CoworkSessionSource } from '../../../shared/cowork/constants';
import { ensureTranscriptPageIndexes, findExternalAssistant } from './dshTranscriptPageRows';

test('matches an external assistant by both sessions, native sequence and message part across a database reopen', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE cowork_messages (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT)');
  ensureTranscriptPageIndexes(db);
  const insert = db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?, ?)');
  const metadata = { seq: 42, dshSessionId: 'native', externalSource: CoworkSessionSource.DshExternal };
  insert.run('invalid', 'cw', 'assistant', '', '{');
  insert.run('local', 'cw', 'assistant', '', JSON.stringify({ ...metadata, externalSource: CoworkSessionSource.Desktop }));
  insert.run('tool', 'cw', 'tool_use', '', JSON.stringify(metadata));
  insert.run('other-session', 'other', 'assistant', '', JSON.stringify(metadata));
  insert.run('other-log', 'cw', 'assistant', '', JSON.stringify({ ...metadata, dshSessionId: 'fork' }));
  insert.run('reasoning', 'cw', 'assistant', 'thought', JSON.stringify({ ...metadata, isThinking: true }));
  insert.run('answer', 'cw', 'assistant', 'text', JSON.stringify(metadata));
  const snapshot = db.serialize();
  db.close();
  const reopened = new Database(snapshot);
  try {
    expect(findExternalAssistant(reopened, 'cw', 'native', 42, false)).toEqual({ id: 'answer', content: 'text' });
    expect(findExternalAssistant(reopened, 'cw', 'native', 42, true)).toEqual({ id: 'reasoning', content: 'thought' });
    expect(findExternalAssistant(reopened, 'cw', 'native', 43, false)).toBeUndefined();
    expect(findExternalAssistant(reopened, 'cw', 'fork', 42, true)).toBeUndefined();
  } finally {
    reopened.close();
  }
});
