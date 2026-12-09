import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, test } from 'vitest';

import { convertLegacyMessage, expandLegacyCheckpoints, packLegacyCheckpoint, sameLegacyMessage } from '../dsh-bundles/lobsterai-host/plugins/legacy-context-messages.mjs';
import { readLegacyContext } from '../dsh-bundles/lobsterai-host/plugins/legacy-openclaw-context.mjs';
import { prepareArchivedLegacyTranscripts } from '../src/main/migration/legacyTranscriptArchive';
import { collectDirectoryTarEntries, writeTarGzArchive } from '../src/main/migration/tarGzUtil';
import { LEGACY_OPENCLAW_BACKUP_DIR_NAME } from '../src/shared/dshEngine/hostConstants';
import { MIGRATION_V2_COMPLETED_KV_KEY } from '../src/shared/migration/constants';

const roots: string[] = [];
const key = 'agent:main:lobsterai:chat';
const agentDir = 'openclaw/state/agents/main';
const text = (role: string, content: string) => ({ role, content });
const row = (id: string, parentId: string | null, message: Record<string, unknown>) =>
  ({ type: 'message', id, parentId, message });
const cut = (id: string, parentId: string, firstKeptEntryId: string, summary: string) =>
  ({ type: 'compaction', id, parentId, firstKeptEntryId, summary });
const archived = row('retired', null, text('assistant', 'retired'));
const retained = row('kept', 'retired', text('user', 'keep'));
const boundary = cut('cut', 'kept', 'kept', 'one summary');
const after = row('after', 'cut', text('assistant', 'newer'));

function root() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-legacy-context-'));
  roots.push(dir);
  const app = new DatabaseSync(path.join(dir, 'lobsterai.sqlite'));
  app.exec("CREATE TABLE kv(key TEXT, value TEXT); CREATE TABLE cowork_sessions(id TEXT, agent_id TEXT, claude_session_id TEXT); INSERT INTO cowork_sessions VALUES ('chat','main','dsh:native')");
  app.close();
  return dir;
}

function jsonl(dir: string, entries: object[], binding = key, id = 'old') {
  const folder = path.join(dir, agentDir, 'sessions');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'sessions.json'), JSON.stringify({ [binding]: { sessionId: id } }));
  writeFileSync(path.join(folder, id + '.jsonl'),
    [{ type: 'session', id }, ...entries].map(entry => JSON.stringify(entry)).join('\r\n') + '\r\n');
}

function sqlite(dir: string, entries: { id: string; type: string }[], active: number[], dirty = false) {
  const folder = path.join(dir, agentDir, 'agent');
  mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(path.join(folder, 'openclaw-agent.sqlite'));
  try {
    db.exec('CREATE TABLE session_nodes(session_key TEXT,current_session_id TEXT);'
      + 'CREATE TABLE session_transcript_index_state(session_id TEXT, indexed_seq INTEGER, needs_rebuild INTEGER);'
      + 'CREATE TABLE transcript_events(session_id TEXT,seq INTEGER,event_json TEXT);'
      + 'CREATE TABLE session_transcript_active_events(session_id TEXT,active_position INTEGER,event_seq INTEGER);'
      + 'CREATE TABLE transcript_event_identities(session_id TEXT,seq INTEGER,event_id TEXT,event_type TEXT)');
    db.prepare('INSERT INTO session_nodes VALUES(?,?)').run(key, 'old');
    db.prepare('INSERT INTO session_transcript_index_state VALUES(?,?,?)').run('old', entries.length - 1, Number(dirty));
    entries.forEach((e, i) => {
      db.prepare('INSERT INTO transcript_events VALUES(?,?,?)').run('old', i, JSON.stringify(e));
      db.prepare('INSERT INTO transcript_event_identities VALUES(?,?,?,?)').run('old', i, e.id, e.type);
    });
    active.forEach((seq, pos) => db.prepare('INSERT INTO session_transcript_active_events VALUES(?,?,?)').run('old', pos, seq));
  } finally { db.close(); }
}

afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('OpenClaw working context', () => {
  test('reads the indexed active branch and latest summary, removing prior compacted and display-only messages', async () => {
    const dir = root();
    const older = cut('older', 'retired', 'retired', 'outdated summary');
    const hidden = row('display', 'after', { ...text('user', 'display only'), excludeFromContext: true });
    const abandoned = cut('abandoned', 'retired', 'retired', 'wrong fork');
    sqlite(dir, [archived, older, retained, boundary, after, hidden, abandoned], [0, 1, 2, 3, 4, 5]);
    const result = await readLegacyContext(dir, 'native');
    expect(result.summary).toContain('<summary>\none summary\n</summary>');
    expect(result.messages).toEqual([retained.message, after.message]);
    expect(await readLegacyContext(dir, 'another-session')).toBeUndefined();
  });

  test('uses the JSONL selected leaf and exact parent chain, including a keyed chat in a mixed-format installation', async () => {
    const dir = root();
    mkdirSync(path.join(dir, agentDir, 'agent'), { recursive: true });
    const other = new DatabaseSync(path.join(dir, agentDir, 'agent/openclaw-agent.sqlite'));
    other.exec("CREATE TABLE session_nodes(session_key TEXT,current_session_id TEXT); INSERT INTO session_nodes VALUES ('other','other')");
    other.close();
    jsonl(dir, [archived, retained, boundary, after, cut('other', 'retired', 'retired', 'wrong'),
      { type: 'leaf', id: 'leaf', parentId: 'other', targetId: 'after' }]);
    expect((await readLegacyContext(dir, 'native')).messages).toEqual([retained.message, after.message]);
  });

  test.each([false, true])('does not use a stale file when the canonical database owns this key (dirty=%s)', async dirty => {
    const dir = root();
    sqlite(dir, dirty ? [archived, retained, boundary, row('fork', 'retired', after.message)] : [archived], dirty ? [0, 1, 2] : [0], dirty);
    jsonl(dir, [archived, retained, cut('cut', 'kept', 'kept', 'stale')]);
    expect(await readLegacyContext(dir, 'native')).toBeUndefined();
  });

  test('recovers a dirty index from a provably linear canonical transcript', async () => {
    const dir = root();
    sqlite(dir, [archived, retained, boundary, after], [], true);
    expect((await readLegacyContext(dir, 'native')).messages).toEqual([retained.message, after.message]);
  });

  test('requires a provable anchor and a complete parent chain', async () => {
    const dir = root();
    jsonl(dir, [archived, cut('broken', 'retired', 'missing', 'invalid')]);
    expect(await readLegacyContext(dir, 'native')).toBeUndefined();
    jsonl(dir, [archived, retained, boundary, row('after', 'absent', text('user', 'tail'))]);
    expect(await readLegacyContext(dir, 'native')).toBeUndefined();
  });

  test('preserves only paired tool results and dialogue in the tail crossing a reset', async () => {
    const dir = root();
    const call = { role: 'assistant', content: [{ type: 'toolCall', id: 'tool', name: 'lookup', arguments: {} }] };
    const result = { role: 'toolResult', content: 'result', toolCallId: 'tool' };
    jsonl(dir, [archived, row('call', 'retired', call), row('result', 'call', result),
      row('orphan', 'result', { ...result, toolCallId: 'unknown' }),
      { type: 'reset', id: 'reset', parentId: 'orphan', firstKeptEntryId: 'call' },
      row('last', 'reset', after.message), { type: 'leaf', id: 'rewind', targetId: 'retired' }]);
    expect(await readLegacyContext(dir, 'native')).toEqual({ summary: '', messages: [call, result, after.message] });
  });

  test.each([false, true])('finds the original IM binding through a profile alias and rejects a different chat (archived=%s)', async archivedState => {
    const dir = realpathSync(root());
    const aliasRoot = mkdtempSync(path.join(tmpdir(), 'dsh-profile-alias-'));
    roots.push(aliasRoot);
    const alias = path.join(aliasRoot, 'profile');
    symlinkSync(dir, alias, 'junction');
    const backup = path.join(alias, LEGACY_OPENCLAW_BACKUP_DIR_NAME, 'old');
    mkdirSync(backup, { recursive: true });
    const snapshot = new DatabaseSync(path.join(backup, 'lobsterai.pre-v2.sqlite'));
    snapshot.exec("CREATE TABLE cowork_sessions(id TEXT,claude_session_id TEXT); INSERT INTO cowork_sessions VALUES('chat','agent:main:feishu:room')");
    snapshot.close();
    jsonl(dir, [archived, retained, boundary, after], 'agent:main:feishu:room');
    const app = new Database(path.join(dir, 'lobsterai.sqlite'));
    let state = path.join(dir, 'openclaw', 'state');
    try {
      app.prepare('INSERT INTO kv VALUES (?,?)').run(MIGRATION_V2_COMPLETED_KV_KEY, JSON.stringify({ backupDir: backup }));
      if (archivedState) {
        writeTarGzArchive(path.join(backup, 'legacy-openclaw-state.tar.gz'), collectDirectoryTarEntries(state, 'openclaw-state'));
        rmSync(state, { recursive: true });
        await prepareArchivedLegacyTranscripts(dir, app);
        state = path.join(backup, 'openclaw-transcripts', 'openclaw-state');
      }
    } finally { app.close(); }
    expect((await readLegacyContext(dir, 'native'))?.messages).toEqual([retained.message, after.message]);
    const index = path.join(state, 'agents', 'main', 'sessions', 'sessions.json');
    writeFileSync(index, JSON.stringify({ [key]: { sessionId: 'old' } }));
    expect(await readLegacyContext(dir, 'native')).toBeUndefined();
  });
});

test('a checkpoint round-trips missing native rows with their real roles, tool arguments, result and image', async () => {
  const attachments = { saveImage: async () => ({ id: 'image-ref' }) };
  const messages = await Promise.all([
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'prior reasoning' },
      { type: 'toolCall', name: 'lookup', id: 'c1', arguments: { q: 'original' } }] },
    { role: 'toolResult', toolCallId: 'c1', content: 'red' },
    { role: 'user', content: [{ type: 'text', text: 'photo' }, { type: 'image', mimeType: 'image/png', data: 'YWI=' }] },
  ].map(message => convertLegacyMessage(message, attachments)));
  const { content, provenance } = packLegacyCheckpoint('summary', messages);
  const checkpoint = { role: 'user', id: 'checkpoint', content, source: { kind: 'compact-checkpoint', ...provenance } };
  const native = { role: 'user', content: [{ type: 'text', text: 'after the upgrade' }] };
  const expanded = expandLegacyCheckpoints([checkpoint, native]);
  expect(expanded.slice(1, -1)).toEqual(messages);
  expect(expanded.at(-1)).toBe(native);
  expect(sameLegacyMessage(messages[1], { ...messages[1], content: [{ type: 'text', text: 'blue' }] })).toBe(false);
  expect(expandLegacyCheckpoints(expanded)).toBe(expanded);
  expect(JSON.stringify(checkpoint)).not.toContain('YWI=');
  const damaged = structuredClone(checkpoint);
  damaged.source.openClawReplay.replay[0].header.role = 'system';
  expect(expandLegacyCheckpoints([damaged])).toEqual([{ ...checkpoint, source: { kind: 'compact-checkpoint' } }]);
  expect(expandLegacyCheckpoints([{ ...checkpoint, ...packLegacyCheckpoint('', []),
    source: { kind: 'compact-checkpoint', ...packLegacyCheckpoint('', []).provenance } }])).toEqual([]);
});
