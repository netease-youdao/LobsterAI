/**
 * Unit tests for CoworkStore – resilient metadata parsing.
 *
 * Verifies that corrupt JSON in the metadata column of cowork_messages does NOT
 * prevent a session from loading.  Valid/null metadata must still work correctly.
 *
 * Mocks the `electron` module so CoworkStore can be imported outside Electron.
 */
import { beforeEach, expect, test, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mock electron so the import of coworkStore.ts succeeds in Node
// ---------------------------------------------------------------------------
vi.mock('electron', () => ({
  app: { getAppPath: () => '/mock' },
}));

// ---------------------------------------------------------------------------
// Now import the class under test
// ---------------------------------------------------------------------------
import BetterSqlite3 from 'better-sqlite3';

import { CoworkSystemMessageKind } from '../common/coworkSystemMessages';
import { TaskStatus } from '../scheduledTask/constants';
import { AgentAvatarSvg, DefaultAgentAvatarIcon, encodeAgentAvatarIcon } from '../shared/agent/avatar';
import {
  AgentId,
  AgentModelSelectionMode,
  AgentSource,
  SubagentCollaborationMode,
} from '../shared/agent/constants';
import {
  COWORK_MESSAGE_PAGE_SIZE,
  COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS,
  COWORK_SEARCH_MESSAGE_PAGE_MAX_CONTENT_BYTES,
  CoworkForkMode,
  CoworkSessionStatusValue,
} from '../shared/cowork/constants';
import { buildCoworkTurnUsage, CoworkTurnUsageStatus } from '../shared/cowork/llmTurnUsage';
import { getMessageModelLabel } from '../shared/cowork/messageModelLabel';
import { OpenClawCronRunMetadataKey } from '../shared/cowork/openclawCronSessionKey';
import { DshPermissionPreset } from '../shared/dshEngine/hostConstants';
import { ModelPresetId } from '../shared/modelPresets/constants';
import { ModelThinkingLevel } from '../shared/providers/modelThinking';
import { RemoteDeletion } from '../shared/remote/deletions';
import { CoworkStore } from './coworkStore';
import { setLanguage, t } from './i18n';
import { buildCoworkContinuityCapsule, ContinuityCapsuleSource } from './libs/agentEngine/coworkContinuityCapsule';
import { deriveForkToolUseId } from './libs/coworkForkToolUseIds';
import { LocalDshSessionDeletions } from './libs/dsh/localDshSessionDeletions';
import type { SessionProjectionChanges } from './libs/sessionProjectionNotifications';
import { ownershipOperationGate } from './ownershipOperationGate';
import { publishedFollowUp, resolveRunFollowUp } from './remote/automationFollowUp';
import { AutomationHistory } from './remote/automationHistory';
import { replyInputModel } from './remote/remoteReplyModel';
import { configureRemoteTelemetry, shutdownRemoteTelemetry } from './remote/remoteTelemetry';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let db: BetterSqlite3.Database;
let store: CoworkStore;

/** Initialise a fresh in-memory database with the minimum schema. */
function setupDb(): void {
  db = new BetterSqlite3(':memory:');

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      claude_session_id TEXT,
      scheduled_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      cwd TEXT NOT NULL,
      system_prompt TEXT NOT NULL DEFAULT '',
      model_override TEXT NOT NULL DEFAULT '',
      model_preset_id TEXT,
      context_window_override INTEGER,
      context_window_owner_key TEXT,
      thinking_level TEXT NOT NULL DEFAULT '',
      execution_mode TEXT NOT NULL DEFAULT 'local',
      active_skill_ids TEXT,
      agent_id TEXT DEFAULT 'main',
      parent_session_id TEXT,
      forked_from_message_id TEXT,
      forked_at INTEGER,
      fork_mode TEXT NOT NULL DEFAULT 'none',
      fork_workspace_path TEXT,
      fork_git_branch TEXT,
      fork_git_base_ref TEXT,
      goal_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS subagent_runs (
      id TEXT PRIMARY KEY,
      parent_session_id TEXT,
      child_cowork_session_id TEXT
    );

    CREATE TABLE IF NOT EXISTS cowork_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL,
      sequence INTEGER,
      FOREIGN KEY (session_id) REFERENCES cowork_sessions(id) ON DELETE CASCADE
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS library_artifact_sessions (
      artifact_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      PRIMARY KEY (artifact_id, session_id)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_config (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS im_session_mappings (
      im_conversation_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      cowork_session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'main',
      openclaw_session_key TEXT,
      created_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      PRIMARY KEY (im_conversation_id, platform, agent_id)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      identity TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      model_selection_mode TEXT NOT NULL DEFAULT '${AgentModelSelectionMode.Explicit}',
      thinking_level TEXT NOT NULL DEFAULT '',
      working_directory TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      icon_customized INTEGER,
      skill_ids TEXT NOT NULL DEFAULT '[]',
      subagent_collaboration_mode TEXT NOT NULL DEFAULT '${SubagentCollaborationMode.All}',
      subagent_allow_agent_ids TEXT NOT NULL DEFAULT '[]',
      subagent_allow_agent_ids_snapshot TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      pinned INTEGER NOT NULL DEFAULT 0,
      pin_order INTEGER,
      sort_order INTEGER,
      is_default INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'custom',
      preset_id TEXT NOT NULL DEFAULT '',
      preset_revision INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_memories (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0.75,
      is_explicit INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'created',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_used_at INTEGER
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_memory_sources (
      id TEXT PRIMARY KEY,
      memory_id TEXT NOT NULL,
      session_id TEXT,
      message_id TEXT,
      role TEXT NOT NULL DEFAULT 'system',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_user_memories (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      fingerprint TEXT NOT NULL DEFAULT '',
      confidence REAL NOT NULL DEFAULT 0.5,
      is_explicit INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL
    );
  `);

  // CoworkStore only needs (db)
  store = new CoworkStore(db);
}

/** Insert a session row directly. */
function insertSession(
  id: string,
  agentId: string | null = 'main',
  title = 'test',
  updatedAt = Date.now(),
  pinned = 0,
  pinOrder: number | null = null,
): void {
  const now = updatedAt;
  db.prepare(
    `INSERT INTO cowork_sessions (id, title, claude_session_id, status, pinned, pin_order, cwd, system_prompt, execution_mode, active_skill_ids, agent_id, created_at, updated_at)
     VALUES (?, ?, NULL, 'idle', ?, ?, '/tmp', '', 'local', '[]', ?, ?, ?)`,
  ).run(id, title, pinned, pinOrder, agentId, now, now);
}

test('finds the persisted origin trace without choosing the latest turn or a fork copy', () => {
  insertSession('origin');
  insertSession('fork');
  const traceId = 'a'.repeat(32);
  const metadata = JSON.stringify({ llmTrace: {
    traceId, startedAt: 1000,
    usageContext: { sessionId: 'origin', ownerAccountKey: 'personal:user-a', serverBaseUrl: 'https://server.example' },
  } });
  insertMessage('original-message', 'origin', 'user', 'original', metadata, 1);
  insertMessage('next-message', 'origin', 'user', 'next', JSON.stringify({ llmTrace: { traceId: 'b'.repeat(32), startedAt: 2000 } }), 2);
  insertMessage('broken-message', 'origin', 'user', 'broken', '{broken', 3);
  insertMessage('fork-copy', 'fork', 'user', 'original', metadata, 1);

  expect(store.findUserMessageByTrace(traceId)).toMatchObject({ sessionId: 'origin', message: { id: 'original-message' } });
  expect(store.findUserMessageByTrace(traceId, 'origin')?.message.id).toBe('original-message');
  expect(store.findUserMessageByTrace(traceId, 'fork')).toBeNull();
  expect(store.findUserMessageByTrace('invalid')).toBeNull();
  insertMessage('ambiguous-message', 'origin', 'user', 'duplicate', metadata, 4);
  expect(store.findUserMessageByTrace(traceId)).toBeNull();
});

/** Insert a message row directly, bypassing CoworkStore.addMessage. */
function insertMessage(
  id: string,
  sessionId: string,
  type: string,
  content: string,
  metadata: string | null,
  sequence: number,
  createdAt = Date.now(),
): void {
  db.prepare(
    `INSERT INTO cowork_messages (id, session_id, type, content, metadata, created_at, sequence)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, sessionId, type, content, metadata, createdAt, sequence);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  setupDb();
});

test('authorizes visible deliverable destinations without matching code or filename substrings', () => {
  insertSession('delivery');
  insertMessage('link', 'delivery', 'assistant',
    '[成片](file:///work/My%20Files/成片.mp4) [网页](dist/index.html) `[example](hidden.png)`', null, 1);
  expect(store.hasDocumentMention('delivery', '/work/My Files/成片.mp4')).toBe(true);
  expect(store.hasDocumentMention('delivery', 'dist/index.html')).toBe(true);
  expect(store.hasDocumentMention('delivery', 'index.html')).toBe(false);
  expect(store.hasDocumentMention('delivery', 'hidden.png')).toBe(false);
});

test('matches partially escaped Office links only in the active conversation', () => {
  insertSession('slides');
  insertSession('other');
  const path = '/work/My Files/老人与海.pptx';
  const content = '下载 [演示](file:///work/My%20Files/老人与海.pptx)';
  insertMessage('link', 'slides', 'assistant', content, null, 1);
  insertMessage('tool', 'other', 'tool_result', content, null, 1);
  expect(store.hasDocumentMention('slides', path)).toBe(true);
  expect(store.hasDocumentMention('slides', '/work/Other Files/老人与海.pptx')).toBe(false);
  expect(store.hasDocumentMention('other', path)).toBe(false);
});

test('getSession returns all messages when one has corrupt metadata', () => {
  const sid = 'sess-1';
  insertSession(sid);

  insertMessage('msg-valid', sid, 'user', 'hello', '{"key":"value"}', 1);
  insertMessage('msg-corrupt', sid, 'tool_use', 'do something', '{broken', 2);
  insertMessage('msg-null', sid, 'assistant', 'reply', null, 3);

  const session = store.getSession(sid);
  expect(session).not.toBeNull();
  expect(session!.messages).toHaveLength(3);

  // Valid metadata preserved
  const validMsg = session!.messages.find((m) => m.id === 'msg-valid')!;
  expect(validMsg.metadata).toEqual({ key: 'value' });

  // Corrupt metadata discarded
  const corruptMsg = session!.messages.find((m) => m.id === 'msg-corrupt')!;
  expect(corruptMsg.metadata).toBeUndefined();
  expect(corruptMsg.content).toBe('do something');
  expect(corruptMsg.type).toBe('tool_use');

  // Null metadata → undefined
  const nullMsg = session!.messages.find((m) => m.id === 'msg-null')!;
  expect(nullMsg.metadata).toBeUndefined();
});

test('paged metadata: getSession opens a long session with corrupt metadata in the latest page', () => {
  const sid = 'paged-corrupt-session';
  const corruptId = 'paged-corrupt-message';
  insertSession(sid);
  insertMessage('earlier-user', sid, 'user', 'earlier message', '{}', 1, 1000);
  for (let index = 1; index <= COWORK_MESSAGE_PAGE_SIZE; index++) {
    const corrupt = index === COWORK_MESSAGE_PAGE_SIZE;
    insertMessage(
      corrupt ? corruptId : `page-message-${index}`,
      sid,
      corrupt ? 'tool_use' : 'assistant',
      corrupt ? 'preserved tool content' : `reply ${index}`,
      corrupt ? '{broken' : JSON.stringify({ index }),
      index + 1,
      1000 + index,
    );
  }

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const session = store.getSession(sid);
    expect(session).not.toBeNull();
    expect(session).toMatchObject({ messagesOffset: 1, totalMessages: COWORK_MESSAGE_PAGE_SIZE + 1 });
    expect(session!.messages).toHaveLength(COWORK_MESSAGE_PAGE_SIZE);
    expect(session!.messages[0]).toMatchObject({ id: 'page-message-1', metadata: { index: 1 } });
    expect(session!.messages.at(-1)).toEqual({
      id: corruptId,
      type: 'tool_use',
      content: 'preserved tool content',
      timestamp: 1000 + COWORK_MESSAGE_PAGE_SIZE,
      metadata: undefined,
    });
    expect(warnSpy).toHaveBeenCalledExactlyOnceWith(
      `[CoworkStore] corrupt metadata detected for message ${corruptId} in session ${sid}, discarding metadata`,
    );
    expect(db.prepare('SELECT metadata FROM cowork_messages WHERE id = ?').get(corruptId))
      .toEqual({ metadata: '{broken' });
  } finally {
    warnSpy.mockRestore();
  }
});

test('paged metadata: direct paging preserves order and content when one selected row is corrupt', () => {
  const sid = 'paged-mixed-session';
  const corruptId = 'selected-corrupt';
  insertSession(sid);
  insertMessage('excluded-corrupt', sid, 'tool_use', 'outside this page', '{broken', 1, 1000);
  insertMessage('selected-valid', sid, 'user', 'valid content', '{"keep":true}', 2, 2000);
  insertMessage(corruptId, sid, 'tool_use', 'corrupt metadata content', '{broken', 3, 3000);
  insertMessage('selected-null', sid, 'assistant', 'null metadata content', null, 4, 4000);

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(store.getPagedSessionMessages(sid, 3, 1)).toEqual([
      { id: 'selected-valid', type: 'user', content: 'valid content', timestamp: 2000, metadata: { keep: true } },
      { id: corruptId, type: 'tool_use', content: 'corrupt metadata content', timestamp: 3000, metadata: undefined },
      { id: 'selected-null', type: 'assistant', content: 'null metadata content', timestamp: 4000, metadata: undefined },
    ]);
    expect(warnSpy).toHaveBeenCalledExactlyOnceWith(
      `[CoworkStore] corrupt metadata detected for message ${corruptId} in session ${sid}, discarding metadata`,
    );
  } finally {
    warnSpy.mockRestore();
  }
});

test('paged metadata: valid and null metadata and empty pages remain unchanged without warnings', () => {
  const sid = 'paged-valid-session';
  insertSession(sid);
  insertMessage('valid', sid, 'user', 'valid content', '{"nested":{"keep":true}}', 1, 1000);
  insertMessage('null', sid, 'assistant', 'null content', null, 2, 2000);

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(store.getPagedSessionMessages(sid, 2, 0)).toEqual([
      { id: 'valid', type: 'user', content: 'valid content', timestamp: 1000, metadata: { nested: { keep: true } } },
      { id: 'null', type: 'assistant', content: 'null content', timestamp: 2000, metadata: undefined },
    ]);
    expect(store.getPagedSessionMessages(sid, 2, 2)).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
  } finally {
    warnSpy.mockRestore();
  }
});

test.each([
  { name: 'getRecentConversationMessages', read: (id: string) => store.getRecentConversationMessages(id, 3) },
  { name: 'getAllConversationMessages', read: (id: string) => store.getAllConversationMessages(id) },
])('$name preserves messages with corrupt stored metadata', ({ read }) => {
  const sid = 'conversation-metadata';
  insertSession(sid);
  insertMessage('excluded-tool', sid, 'tool_use', 'excluded tool', '{broken', 1, 1000);
  insertMessage('valid', sid, 'user', 'valid content', '{"nested":{"keep":true}}', 2, 4000);
  insertMessage('corrupt', sid, 'assistant', 'preserved content', '{broken', 3, 2000);
  insertMessage('null', sid, 'assistant', 'null metadata', null, 4, 3000);

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect(read(sid)).toEqual([
      { id: 'valid', type: 'user', content: 'valid content', timestamp: 4000, metadata: { nested: { keep: true } } },
      { id: 'corrupt', type: 'assistant', content: 'preserved content', timestamp: 2000, metadata: undefined },
      { id: 'null', type: 'assistant', content: 'null metadata', timestamp: 3000, metadata: undefined },
    ]);
    expect(warnSpy).toHaveBeenCalledExactlyOnceWith(
      `[CoworkStore] corrupt metadata detected for message corrupt in session ${sid}, discarding metadata`,
    );
    expect(db.prepare('SELECT metadata FROM cowork_messages WHERE id = ?').get('corrupt'))
      .toEqual({ metadata: '{broken' });
  } finally {
    warnSpy.mockRestore();
  }
});

test('getSessionSearchMessagePage keeps absolute mixed-message offsets without returning metadata or tool content', () => {
  const sid = 'search-page-session';
  insertSession(sid);

  insertMessage('user-0', sid, 'user', 'first visible message', '{"localMediaAttachments":[{"localPath":"/large/path.png"}]}', 1);
  insertMessage('tool-1', sid, 'tool_result', 'x'.repeat(20_000), '{"large":"metadata"}', 2);
  insertMessage('thinking-2', sid, 'assistant', 'private chain of thought', '{"isThinking":true,"large":"metadata"}', 3);
  insertMessage('assistant-3', sid, 'assistant', 'visible response', '{"large":"metadata"}', 4);
  insertMessage('system-4', sid, 'system', 'large system payload', null, 5);
  insertMessage('user-5', sid, 'user', 'last visible message', null, 6);

  const countMessagesSpy = vi.spyOn(store, 'countSessionMessages');
  const firstPage = store.getSessionSearchMessagePage(sid, 3, 0);
  expect(firstPage).toEqual({
    messages: [{
      id: 'user-0',
      type: 'user',
      content: 'first visible message',
      timestamp: expect.any(Number),
      absoluteMessageIndex: 0,
    }],
    offset: 0,
    nextOffset: 3,
    nextCursor: {
      sortValue: 3,
      createdAt: expect.any(Number),
      rowId: expect.any(Number),
    },
    total: 6,
  });

  expect(store.getSessionSearchMessagePage(
    sid,
    3,
    3,
    firstPage.nextCursor,
    firstPage.total,
  )).toEqual({
    messages: [
      {
        id: 'assistant-3',
        type: 'assistant',
        content: 'visible response',
        timestamp: expect.any(Number),
        absoluteMessageIndex: 3,
      },
      {
        id: 'user-5',
        type: 'user',
        content: 'last visible message',
        timestamp: expect.any(Number),
        absoluteMessageIndex: 5,
      },
    ],
    offset: 3,
    nextOffset: 6,
    nextCursor: {
      sortValue: 6,
      createdAt: expect.any(Number),
      rowId: expect.any(Number),
    },
    total: 6,
  });
  expect(countMessagesSpy).toHaveBeenCalledTimes(1);
});

test('getSessionSearchMessagePage treats corrupt assistant metadata as non-thinking', () => {
  const sid = 'search-corrupt-metadata-session';
  insertSession(sid);
  insertMessage('assistant-corrupt', sid, 'assistant', 'still searchable', '{broken', 1);

  expect(store.getSessionSearchMessagePage(sid, 10, 0).messages).toEqual([{
    id: 'assistant-corrupt',
    type: 'assistant',
    content: 'still searchable',
    timestamp: expect.any(Number),
    absoluteMessageIndex: 0,
  }]);
});

test('getSessionMessageRailIndex numbers visible messages by full message order', () => {
  const sid = 'rail-index-session';
  insertSession(sid);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cowork_messages_session_order
    ON cowork_messages(session_id, COALESCE(sequence, created_at), created_at)`);

  insertMessage('user-0', sid, 'user', 'first question', null, 1);
  insertMessage('tool-1', sid, 'tool_use', 'tool call', JSON.stringify({ large: 'x'.repeat(100_000) }), 2);
  insertMessage('thinking-2', sid, 'assistant', 'private chain of thought', '{"isThinking":true}', 3);
  insertMessage('assistant-3', sid, 'assistant', 'visible answer', '{"isThinking":false}', 4);
  insertMessage('corrupt-4', sid, 'assistant', 'answer with corrupt metadata', '{broken', 5);
  insertMessage('blank-5', sid, 'assistant', '   ', null, 6);
  insertMessage('user-6', sid, 'user', 'follow up', null, 7);
  insertMessage(
    'user-image-only-7',
    sid,
    'user',
    '',
    JSON.stringify({ localMediaAttachments: [{ localPath: '/tmp/weixin.png', mimeType: 'image/png' }] }),
    8,
  );

  expect(store.getSessionMessageRailIndex(sid).map(item => [item.messageId, item.messageOffset, item.sequence]))
    .toEqual([
      ['user-0', 0, 1],
      ['assistant-3', 3, 4],
      ['corrupt-4', 4, 5],
      ['user-6', 6, 7],
      ['user-image-only-7', 7, 8],
    ]);
  expect(store.getSessionMessageRailIndex(sid)[1]).toMatchObject({
    type: 'assistant',
    preview: 'visible answer',
    contentLen: 'visible answer'.length,
  });
  expect(store.getSessionMessageRailIndex(sid)[4]).toMatchObject({
    type: 'user',
    preview: 'Turn 5',
    contentLen: 0,
  });
});

test('findMediaTaskMessages finds the call, its result and status checks of one task', () => {
  const sid = 'media-task-session';
  insertSession(sid);
  insertSession('other-session');
  insertMessage('generate-call', sid, 'tool_use', '', JSON.stringify({ toolUseId: 'call-1', toolInput: { prompt: 'cat' } }), 1);
  insertMessage('generate-result', sid, 'tool_result', '', JSON.stringify({ toolUseId: 'call-1', toolResultDetails: { taskId: '133' } }), 2);
  insertMessage('status-call', sid, 'tool_use', '', JSON.stringify({ toolUseId: 'call-2', toolInput: { action: 'status', taskId: 133 } }), 3);
  insertMessage('status-card', sid, 'tool_use', '', JSON.stringify({ toolUseId: 'call-3', mediaStatusDetails: { taskId: '133' } }), 4);
  insertMessage('similar-task', sid, 'tool_use', '', JSON.stringify({ toolUseId: 'call-4', toolInput: { taskId: '1334' } }), 5);
  insertMessage('corrupt', sid, 'tool_result', '', '{"toolUseId":"call-1"', 6);
  insertMessage('assistant', sid, 'assistant', 'call-1 133', JSON.stringify({ toolUseId: 'call-1' }), 7);
  insertMessage('other-session-call', 'other-session', 'tool_use', '', JSON.stringify({ toolUseId: 'call-1' }), 1);

  const found = store.findMediaTaskMessages(sid, 'call-1', '133');

  expect(found.map(row => row.id).sort()).toEqual(['generate-call', 'generate-result', 'status-call', 'status-card']);
  expect(found.find(row => row.id === 'status-call')?.metadata.toolUseId).toBe('call-2');
});

test('message writes keep generated media as file references', () => {
  const sid = 'media-metadata-session';
  insertSession(sid);
  const dataUrl = `data:image/png;base64,${'A'.repeat(200_000)}`;
  const asset = { type: 'image', url: dataUrl, originalUrl: dataUrl, filePath: '/tmp/generated.png' };

  const added = store.addMessage(sid, {
    type: 'tool_result',
    content: 'Task ID: 1',
    metadata: { toolResultDetails: { mediaType: 'image', resultUrls: [dataUrl], assets: [asset] } },
  });
  store.updateMessage(sid, added.id, {
    metadata: { ...added.metadata, mediaStatusDetails: { mediaType: 'image', resultUrls: [dataUrl], assets: [asset] } },
  });

  const stored = db.prepare('SELECT metadata FROM cowork_messages WHERE id = ?').get(added.id) as { metadata: string };
  expect(stored.metadata).not.toContain('base64');
  expect(stored.metadata.length).toBeLessThan(2_000);
  expect(JSON.stringify(added.metadata)).not.toContain('base64');
  expect(store.getSession(sid)?.messages[0].metadata?.toolResultDetails).toMatchObject({
    assets: [{ filePath: '/tmp/generated.png', url: expect.stringMatching(/^file:/) }],
  });
});

test('getSessionSearchMessagePage bounds user and assistant content while preserving an over-limit sentinel', () => {
  const sid = 'search-content-limit-session';
  insertSession(sid);
  const projectedLength = COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS + 1;
  const userContent = `${'u'.repeat(projectedLength)}user tail`;
  const assistantContent = `${'a'.repeat(projectedLength)}assistant tail`;
  insertMessage('oversized-user', sid, 'user', userContent, null, 1);
  insertMessage('oversized-assistant', sid, 'assistant', assistantContent, null, 2);

  const messages = store.getSessionSearchMessagePage(sid, 10, 0).messages;

  expect(messages).toHaveLength(2);
  expect(messages[0].content).toBe(userContent.slice(0, projectedLength));
  expect(messages[1].content).toBe(assistantContent.slice(0, projectedLength));
  expect(messages.every(message => message.content.length === projectedLength)).toBe(true);
});

test('getSessionSearchMessagePage leaves UTF-16 surrogate overflow detectable by the renderer', () => {
  const sid = 'search-surrogate-limit-session';
  insertSession(sid);
  const content = '🦞'.repeat(
    Math.floor(COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS / 2) + 1,
  );
  insertMessage('oversized-surrogate-user', sid, 'user', content, null, 1);

  const [message] = store.getSessionSearchMessagePage(sid, 10, 0).messages;

  // SQLite SUBSTR counts Unicode code points, while JavaScript String.length
  // counts UTF-16 code units. Returning this bounded value still crosses the
  // renderer's explicit per-message limit instead of silently truncating it.
  expect(message.content).toBe(content);
  expect(message.content.length).toBeGreaterThan(
    COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS,
  );
});

test('getSessionSearchMessagePage enforces its aggregate UTF-8 payload budget without losing page progress', () => {
  const sid = 'search-page-payload-limit-session';
  insertSession(sid);
  const fullSizeMessage = 'p'.repeat(
    COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS,
  );
  const messagesAtLimit = Math.floor(
    COWORK_SEARCH_MESSAGE_PAGE_MAX_CONTENT_BYTES
      / COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS,
  );
  for (let index = 0; index < messagesAtLimit; index += 1) {
    insertMessage(`payload-${index}`, sid, 'user', fullSizeMessage, null, index + 1);
  }

  const exactLimitPage = store.getSessionSearchMessagePage(sid, 20, 0);
  expect(exactLimitPage.messages).toHaveLength(messagesAtLimit);
  expect(exactLimitPage.messages.reduce(
    (total, message) => total + Buffer.byteLength(message.content, 'utf8'),
    0,
  )).toBe(COWORK_SEARCH_MESSAGE_PAGE_MAX_CONTENT_BYTES);

  insertMessage('payload-overflow', sid, 'user', 'x', null, messagesAtLimit + 1);
  const overLimitPage = store.getSessionSearchMessagePage(sid, 20, 0);

  expect(overLimitPage.messages).toEqual([{
    id: 'payload-0',
    type: 'user',
    content: expect.any(String),
    timestamp: expect.any(Number),
    absoluteMessageIndex: 0,
  }]);
  expect(overLimitPage.messages[0].content).toHaveLength(
    COWORK_SEARCH_HISTORY_MAX_MESSAGE_CONTENT_CODE_UNITS + 1,
  );
  expect(overLimitPage).toMatchObject({
    offset: 0,
    nextOffset: messagesAtLimit + 1,
    nextCursor: {
      sortValue: messagesAtLimit + 1,
      createdAt: expect.any(Number),
      rowId: expect.any(Number),
    },
    total: messagesAtLimit + 1,
  });
});

test('getSessionSearchMessagePage keyset cursor preserves ROWID order for legacy ties', () => {
  const sid = 'search-keyset-tie-session';
  insertSession(sid);
  for (let index = 0; index < 5; index += 1) {
    insertMessage(`tie-${index}`, sid, 'user', `message ${index}`, null, index + 1, 100);
  }
  db.prepare('UPDATE cowork_messages SET sequence = NULL WHERE session_id = ?').run(sid);

  const firstPage = store.getSessionSearchMessagePage(sid, 2, 0);
  const secondPage = store.getSessionSearchMessagePage(sid, 2, 2, firstPage.nextCursor);
  const thirdPage = store.getSessionSearchMessagePage(sid, 2, 4, secondPage.nextCursor);

  expect([
    ...firstPage.messages,
    ...secondPage.messages,
    ...thirdPage.messages,
  ].map(message => [message.id, message.absoluteMessageIndex])).toEqual([
    ['tie-0', 0],
    ['tie-1', 1],
    ['tie-2', 2],
    ['tie-3', 3],
    ['tie-4', 4],
  ]);
  expect(thirdPage.nextOffset).toBe(5);
});

test('listFilteredSessions combines status, session ids and time across all agents', () => {
  insertSession('running-old', 'main', 'Running old', 1000);
  insertSession('running-new', 'writer', 'Running new', 3000);
  insertSession('failed', 'main', 'Failed', 2000);
  insertSession('done', 'main', 'Done', 4000);
  db.prepare("UPDATE cowork_sessions SET status = 'running' WHERE id IN ('running-old', 'running-new')").run();
  db.prepare("UPDATE cowork_sessions SET status = 'error' WHERE id = 'failed'").run();
  db.prepare("UPDATE cowork_sessions SET status = 'completed' WHERE id = 'done'").run();

  const ids = (sessions: { id: string }[]) => sessions.map(session => session.id);
  expect(ids(store.listFilteredSessions({ statuses: ['running'] }))).toEqual(['running-new', 'running-old']);
  expect(ids(store.listFilteredSessions({ statuses: ['running'], updatedSince: 2000 }))).toEqual(['running-new']);
  expect(ids(store.listFilteredSessions({ sessionIds: ['done', 'failed', 'missing'] }))).toEqual(['done', 'failed']);
  expect(ids(store.listFilteredSessions({ updatedSince: 2500 }))).toEqual(['done', 'running-new']);
  expect(ids(store.listFilteredSessions({ limit: 1 }))).toEqual(['done']);
  expect(store.listFilteredSessions({ statuses: [] })).toEqual([]);
  expect(store.listFilteredSessions({ sessionIds: [] })).toEqual([]);
});

test('listFilteredSessions pinnedOnly returns pinned tasks across agents newest-pinned first with cwd', () => {
  insertSession('legacy-null-pin', 'main', 'Legacy pin', 4000, 1, null);
  insertSession('first-pin', 'main', 'First pin', 1000);
  insertSession('second-pin', 'writer', 'Second pin', 2000);
  insertSession('unpinned', 'main', 'Unpinned', 5000);
  db.prepare('UPDATE cowork_sessions SET cwd = ?, fork_git_branch = ? WHERE id = ?')
    .run('/Users/demo/Dev/lobsterai', 'feat/pinned-sidebar', 'second-pin');

  const firstOrder = store.setSessionPinned('first-pin', true);
  const secondOrder = store.setSessionPinned('second-pin', true);

  expect(firstOrder).not.toBeNull();
  expect(secondOrder).not.toBeNull();
  expect(secondOrder!).toBeGreaterThan(firstOrder!);

  const pinned = store.listFilteredSessions({ pinnedOnly: true });
  expect(pinned.map((session) => session.id)).toEqual([
    'second-pin',
    'first-pin',
    'legacy-null-pin',
  ]);
  expect(pinned[0]?.cwd).toBe('/Users/demo/Dev/lobsterai');
  expect(pinned[0]?.forkGitBranch).toBe('feat/pinned-sidebar');

  // Chronological preview mode keeps per-agent list ordered purely by recency.
  const chronological = store.listSessions(10, 0, 'main', { pinnedFirst: false });
  expect(chronological.map((session) => session.id)).toEqual([
    'unpinned',
    'legacy-null-pin',
    'first-pin',
  ]);
});

test('reorderPinnedSessions persists manual order without mutating updated_at and keeps new pins on top', () => {
  insertSession('pin-a', 'main', 'Pin A', 1000);
  const writer = store.createAgent({ name: 'Writer' }, null);
  insertSession('pin-b', writer.id, 'Pin B', 2000);
  insertSession('pin-c', 'main', 'Pin C', 3000);
  insertSession('pin-d', 'main', 'Pin D', 4000);

  store.setSessionPinned('pin-a', true);
  store.setSessionPinned('pin-b', true);
  store.setSessionPinned('pin-c', true);

  // Move pin-a first, pin-c second, omit pin-b (should remain appended at end).
  const reordered = store.reorderPinnedSessions(['pin-a', 'pin-c']);
  expect(reordered.map((session) => session.id)).toEqual(['pin-a', 'pin-c', 'pin-b']);
  expect(reordered.find((session) => session.id === 'pin-a')?.updatedAt).toBe(1000);
  expect(reordered.find((session) => session.id === 'pin-c')?.updatedAt).toBe(3000);

  // Pinning a new session still places it above the saved manual order.
  store.setSessionPinned('pin-d', true);
  const afterNewPin = store.listFilteredSessions({ pinnedOnly: true });
  expect(afterNewPin.map((session) => session.id)).toEqual(['pin-d', 'pin-a', 'pin-c', 'pin-b']);
});

test('searchSessionContent returns one hit per session from user and visible assistant messages', () => {
  insertSession('older', 'main', 'Ski poster', 1000);
  insertSession('newer', 'main', 'Jacket edit', 2000);
  insertSession('thinking-only', 'main', 'Thinking only', 3000);
  insertSession('tool-only', 'main', 'Tool only', 4000);
  insertSession('other-agent', 'writer', 'Other agent', 5000);

  insertMessage('older-user', 'older', 'user', 'Remove the zipper on the left arm', null, 1, 100);
  insertMessage('newer-user', 'newer', 'user', 'Keep the zipper', null, 1, 200);
  insertMessage('newer-reply', 'newer', 'assistant', 'Done: the ZIPPER now matches.', '{"isFinal":true}', 2, 300);
  insertMessage('newer-unrelated', 'newer', 'assistant', 'Anything else?', null, 3, 400);
  insertMessage('thinking', 'thinking-only', 'assistant', 'zipper reasoning', '{"isThinking":true}', 1, 500);
  insertMessage('tool', 'tool-only', 'tool_result', 'zipper.png', null, 1, 600);
  insertMessage('other', 'other-agent', 'user', 'zipper on another agent', '{broken', 1, 700);

  const results = store.searchSessionContent({ query: 'zipper' });
  expect(results.map(result => result.session.id)).toEqual(['other-agent', 'newer', 'older']);

  const newer = results.find(result => result.session.id === 'newer');
  expect(newer?.match).toMatchObject({
    messageId: 'newer-reply',
    messageType: 'assistant',
    matchCount: 2,
    matchedAt: 300,
  });
  const snippet = newer?.match.snippet ?? '';
  const highlightStart = newer?.match.highlightStart ?? -1;
  expect(snippet.slice(highlightStart, highlightStart + 6)).toBe('ZIPPER');

  expect(store.searchSessionContent({ query: 'zipper', agentId: 'writer' }).map(result => result.session.id))
    .toEqual(['other-agent']);
  expect(store.searchSessionContent({ query: 'zipper', limit: 1 })).toHaveLength(1);
  expect(store.searchSessionContent({ query: '   ' })).toEqual([]);
});

test('searchSessionContent treats LIKE wildcards in the query literally', () => {
  insertSession('percent', 'main', 'Percent', 1000);
  insertSession('plain', 'main', 'Plain', 2000);
  insertMessage('percent-msg', 'percent', 'user', 'Discount is 50% off', null, 1, 100);
  insertMessage('plain-msg', 'plain', 'user', 'Discount is 500 off', null, 1, 200);

  expect(store.searchSessionContent({ query: '50%' }).map(result => result.session.id)).toEqual(['percent']);
});

test('searchSessions finds matching titles beyond the recent page', () => {
  for (let index = 0; index < 105; index += 1) {
    insertSession(`recent-${index}`, 'main', `Recent filler ${index}`, 2000 + index);
  }
  insertSession('deep-match', 'main', 'Deep history search needle', 1000);

  expect(store.listSessions(100, 0).some((session) => session.id === 'deep-match')).toBe(false);

  const results = store.searchSessions({
    query: 'history search needle',
    limit: 10,
    offset: 0,
  });

  expect(results.map((session) => session.id)).toEqual(['deep-match']);
  expect(store.countSearchSessions({ query: 'history search needle' })).toBe(1);
});

test('scheduled task sessions preserve their task id in session details and list summaries', () => {
  const session = store.createSession(
    'Daily summary',
    '/tmp',
    '',
    'local',
    [],
    'main',
    '',
    { scheduledTaskId: 'job-daily-summary' },
  );

  expect(session.scheduledTaskId).toBe('job-daily-summary');
  expect(store.getSession(session.id)?.scheduledTaskId).toBe('job-daily-summary');
  expect(store.getSession(session.id)?.userQuestionsDisabled).toBe(true);
  expect(store.listSessions(10, 0, 'main')[0]?.scheduledTaskId).toBe('job-daily-summary');
  expect(store.searchSessions({ query: 'Daily summary' })[0]?.scheduledTaskId).toBe(
    'job-daily-summary',
  );

  insertSession('newer-fork', 'main', 'Forked daily summary', Date.now() + 10_000);
  db.prepare(
    `UPDATE cowork_sessions
     SET scheduled_task_id = ?, parent_session_id = ?
     WHERE id = ?`,
  ).run('job-daily-summary', session.id, 'newer-fork');

  expect(store.getSessionIdByScheduledTaskId('job-daily-summary', 'main')).toBe(session.id);
  expect(store.getSessionIdByScheduledTaskId('job-daily-summary', 'other-agent')).toBeNull();
});

test('list and search session summaries include IM platform from mappings', () => {
  insertSession('weixin-session', 'main', '[微信] group:o9cq', 2_000);
  insertSession('popo-group', 'main', '[POPO] group:8054099', 3_000);
  insertSession('regular-session', 'main', '[微信] user-written title', 1_000);
  const mapSession = db.prepare(
    `INSERT INTO im_session_mappings (
      im_conversation_id,
      platform,
      cowork_session_id,
      agent_id,
      openclaw_session_key,
      created_at,
      last_active_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  mapSession.run(
    'group:o9cq',
    'weixin',
    'weixin-session',
    'main',
    'agent:main:openclaw-weixin:group:o9cq',
    1_000,
    2_000,
  );
  mapSession.run('8054099', 'popo:instance-a', 'popo-group', 'main', null, 3_000, 3_000);

  const listed = store.listSessions(10, 0);
  expect(listed.find((session) => session.id === 'weixin-session')?.imPlatform).toBe('weixin');
  expect(listed.find((session) => session.id === 'popo-group')?.imPlatform).toBe('popo');
  expect(store.getSession('popo-group')?.imPlatform).toBe('popo');
  expect(listed.find((session) => session.id === 'regular-session')?.imPlatform).toBeNull();

  const searched = store.searchSessions({ query: 'group:o9cq', limit: 10, offset: 0 });
  expect(searched[0]?.imPlatform).toBe('weixin');
});

test('scheduled task session lookup uses a stable newest-created top-level session', () => {
  insertSession('older-session', 'main', 'Older daily summary', 1_000);
  insertSession('newer-session', 'main', 'Newer daily summary', 2_000);
  db.prepare(
    `UPDATE cowork_sessions
     SET scheduled_task_id = ?
     WHERE id IN (?, ?)`,
  ).run('job-daily-summary', 'older-session', 'newer-session');

  // A user interaction may update an older history row. It must not change the
  // canonical destination chosen for future scheduled runs.
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?')
    .run(3_000, 'older-session');

  expect(store.getSessionIdByScheduledTaskId('job-daily-summary', 'main'))
    .toBe('newer-session');
});

test('agent sidebar excludes unpinned scheduled conversations before counting and paging', () => {
  insertSession('chat', AgentId.Main, '[Cron] My notes', 1);
  for (const [id, status, time] of [
    ['pinned', CoworkSessionStatusValue.Completed, 2],
    ['fork', CoworkSessionStatusValue.Completed, 3],
    ['active', CoworkSessionStatusValue.Running, 4],
    ['failed', CoworkSessionStatusValue.Error, 5],
    ['finished', CoworkSessionStatusValue.Completed, 6],
  ] as const) {
    insertSession(id, AgentId.Main, id, time, id === 'pinned' ? 1 : 0);
    db.prepare('UPDATE cowork_sessions SET scheduled_task_id = ?, status = ?, parent_session_id = ? WHERE id = ?')
      .run('job-' + id, status, id === 'fork' ? 'finished' : null, id);
  }
  const options = { query: '', agentId: AgentId.Main, agentSidebar: true, limit: 2 };
  const first = store.listVisibleSessionPage(options, null, false);
  expect(first.total).toBe(3);
  expect(first.sessions.map(session => session.id)).toEqual(['fork', 'pinned']);
  expect(store.listVisibleSessionPage({ ...options, offset: 2 }, null, false).sessions.map(session => session.id))
    .toEqual(['chat']);
  expect(store.listFilteredSessions({ sessionIds: ['finished', 'active'], showScheduled: false })).toEqual([]);
  expect(store.listFilteredSessions({ sessionIds: ['finished', 'active'] })
    .map(session => session.id)).toEqual(['finished', 'active']);
  expect(store.listDeletableScheduledTaskSessionIds('job-finished', null)).toEqual([]);
  expect(store.listDeletableScheduledTaskSessionIds('job-pinned', null)).toEqual([]);
  expect(store.listDeletableScheduledTaskSessionIds('job-active', null)).toEqual([]);
  expect(store.listDeletableScheduledTaskSessionIds('job-failed', null)).toEqual(['failed']);
  expect(store.countSessions()).toBe(6);
  expect(store.searchSessions({ query: 'finished' })[0]?.id).toBe('finished');
  expect(store.getSessionIdByScheduledTaskId('job-finished', AgentId.Main)).toBe('finished');
  db.prepare('INSERT OR IGNORE INTO cowork_scheduled_session_archives VALUES (?, ?)').run('failed', 'finished');
  store.evictLocalSessions(['failed']);
  expect(store.getSession('failed')).toBeNull();
  expect(db.prepare("SELECT 1 FROM cowork_scheduled_session_archives WHERE session_id='failed'").get()).toBeUndefined();
  expect(store.remote.get('localGcDeleted:failed')).toBeNull();
  expect(store.countSessions()).toBe(5);
});

test('folds prior runs once by task and agent, retaining original transcripts and pinning', () => {
  const traceId = 'c'.repeat(32);
  for (const [id, agent, time] of [
    ['old', null, 100], ['middle', '', 200], ['latest', 'main', 300],
    ['other-agent', 'ops', 400], ['other-task', 'main', 500], ['fork', 'main', 600],
  ] as const) {
    insertSession(id, agent, 'Same name', time, id === 'old' ? 1 : 0);
    db.prepare('UPDATE cowork_sessions SET scheduled_task_id = ?, parent_session_id = ? WHERE id = ?')
      .run(id === 'other-task' ? 'job-2' : 'job', id === 'fork' ? 'old' : null, id);
    insertMessage(id + '-user', id, 'user', id, id === 'old' ? JSON.stringify({ llmTrace: { traceId } }) : null, 1);
    insertMessage(id + '-reply', id, 'assistant', 'same reply', id === 'middle' ? '{broken' : null, 2);
  }
  const migrated = new CoworkStore(db);
  expect(migrated.countSessions()).toBe(4);
  expect(migrated.listSessions(10).map(s => s.id).sort()).toEqual(['fork', 'latest', 'other-agent', 'other-task']);
  expect(migrated.listFilteredSessions({ pinnedOnly: true }).map(s => s.id)).toEqual(['latest']);
  const expected = ['old', 'same reply', 'middle', 'same reply', 'latest', 'same reply'];
  expect(migrated.getSession('latest')?.messages.map(m => m.content)).toEqual(expected);
  expect(migrated.getSession('old')?.messages.map(m => m.id)).toEqual(['old-user', 'old-reply']);
  expect(migrated.findUserMessageByTrace(traceId)?.message.id).toBe('old-user');
  expect(new CoworkStore(db).getSession('latest')?.messages.map(m => m.content)).toEqual(expected);
  migrated.deleteSession('latest');
  expect(migrated.getSessionIdByScheduledTaskId('job', 'main')).toBeNull();
  expect(migrated.getSession('old')?.messages).toHaveLength(2);
});

test('folds and reuses scheduled runs only within their owner and publication scope', () => {
  const alice = { userId: 'alice', scopeKey: 'personal' };
  const bob = { ...alice, userId: 'bob' };
  let route = 'https://test.example';
  store.remote.publicationOrigins.setRouteProvider(() => route);
  store.remote.bindSource('cron:job', alice);
  function add(id: string, owner: typeof alice | null, createdAt: number) {
    store.createSession(id, '/tmp', '', 'auto', [], 'main', '', { id, scheduledTaskId: 'job', owner });
    store.addMessage(id, { type: 'user', content: id });
    store.runSessionTransaction(() => db.prepare('UPDATE cowork_sessions SET created_at=? WHERE id=?').run(createdAt, id));
  }
  add('first', alice, 1);
  add('second', alice, 2);
  add('other-owner', bob, 3);
  add('anonymous', null, 4);
  route = 'https://production.example';
  add('other-route', alice, 5);

  const reopened = new CoworkStore(db);
  reopened.remoteCreationOwner = () => alice;
  expect(reopened.getSession('second')?.messages.map(m => m.content)).toEqual(['first', 'second']);
  for (const id of ['other-owner', 'anonymous', 'other-route']) {
    expect(reopened.getSession(id)?.messages.map(m => m.content)).toEqual([id]);
  }
  const options = { taskId: 'job', agentId: 'main', title: 'Daily', cwd: '/current' };
  expect(reopened.prepareScheduledTaskSession(options)).toBe('second');
  expect(reopened.remote.owner('second')).toEqual(alice);
  reopened.remoteCreationOwner = () => bob;
  expect(() => reopened.prepareScheduledTaskSession(options)).toThrow();
});

function followUpFixture() {
  db.prepare("INSERT INTO agents (id,name,created_at,updated_at) VALUES ('main','Main',1,1)").run();
  const owner = { userId: '7', scopeKey: 'personal' };
  store.remoteCreationOwner = () => owner;
  store.remote.publicationOrigins.setRouteProvider(() => 'https://test.example');
  store.remote.bindSource('cron:job', owner);
  const options = { taskId: 'job', agentId: AgentId.Main, title: 'Daily', cwd: '/schedule', modelOverride: 'schedule-only' };
  const id = store.prepareScheduledTaskSession(options);
  db.exec(`CREATE TABLE lobster_scheduled_tasks(id TEXT PRIMARY KEY,agent_id TEXT);
    CREATE TABLE lobster_scheduled_task_runs(id TEXT PRIMARY KEY,task_id TEXT,session_id TEXT,started_at TEXT,finished_at TEXT,status TEXT,summary TEXT);
    INSERT INTO lobster_scheduled_tasks VALUES('job','main')`);
  const row = db.prepare("INSERT INTO lobster_scheduled_task_runs VALUES(?,'job',?,'2026-12-01','2026-12-02',?,?)");
  row.run('run1', id, TaskStatus.Success, 'fallback');
  row.run('run2', id, TaskStatus.Success, 'second fallback');
  row.run('run3', null, TaskStatus.Success, 'legacy summary');
  row.run('ongoing', id, TaskStatus.Running, 'incomplete');
  store.runSessionTransaction(() => {
    insertMessage('m1', id, 'user', 'private instructions', '{"requestId":"run1"}', 1);
    insertMessage('m2', id, 'assistant', '<think>hidden</think>first result', null, 2);
    insertMessage('m3', id, 'user', 'another prompt', '{"requestId":"run2"}', 3);
    insertMessage('m4', id, 'assistant', 'another result', null, 4);
  });
  const deps = { store: () => store, history: (): AutomationHistory | undefined => undefined, owner: () => owner,
    epoch: () => 'account', cwd: (agentId: string) => (agentId === 'analyst' ? '/analyst' : '/ordinary'), canView: () => true };
  return { deps, options, id, owner };
}

test('first question creates one ordinary task for just this result and cannot redirect the next scheduled execution', async () => {
  const { deps, options, id, owner } = followUpFixture();
  expect(store.prepareScheduledTaskSession(options)).toBe(id);
  const input = { runId: 'run1', question: 'why?' };
  expect(await resolveRunFollowUp(deps, { runId: input.runId })).toEqual({});
  expect(await resolveRunFollowUp(deps, { runId: 'ongoing', question: 'why?' })).toBeNull();
  expect(store.remote.sessions(owner)).toHaveLength(0);
  const first = (await resolveRunFollowUp(deps, input))!;
  expect(first.report).toBe('first result');
  expect(first.submissionId).toBeTruthy();
  expect(first.sessionId).not.toBe(id);
  expect(store.getSession(first.sessionId!)).toMatchObject({ scheduledTaskId: null, cwd: '/ordinary', modelOverride: '', messages: [] });
  expect(store.remote.sync(first.sessionId!)?.session_id).toBeTruthy();
  expect(publishedFollowUp(store.remote, owner, 'run1', 'other-target')).toBeUndefined();
  expect(await resolveRunFollowUp(deps, input)).toEqual(first);
  store.addMessage(first.sessionId!, { type: 'user', content: 'why?' });
  expect(await resolveRunFollowUp(deps, input)).toEqual({ sessionId: first.sessionId });
  expect(store.remote.sessions(owner)).toHaveLength(1);
  const other = await resolveRunFollowUp(deps, { ...input, runId: 'run2' });
  expect(other?.sessionId).not.toBe(first.sessionId);
  expect(other?.report).toBe('another result');
  expect((await resolveRunFollowUp(deps, { ...input, runId: 'run3' }))?.report).toBe('legacy summary');
  expect(store.prepareScheduledTaskSession(options)).toBe(id);
  expect(store.remote.sync(id)).toBeNull();
  expect(store.getSession(id)?.messages).toHaveLength(4);
  expect(await resolveRunFollowUp({ ...deps, owner: () => ({ ...owner, userId: 'another' }) }, input)).toBeNull();
  expect(await resolveRunFollowUp({ ...deps, canView: () => false }, input)).toBeNull();
});

test('follow-up keeps the custom agent and cwd, and refuses runs after the agent is deleted', async () => {
  const { deps, owner } = followUpFixture();
  store.createAgent({ id: 'analyst', name: 'Analyst' }, owner);
  store.remote.bindSource('cron:custom-job', owner);
  const customSessionId = store.prepareScheduledTaskSession({
    taskId: 'custom-job', agentId: 'analyst', title: 'Report', cwd: '/schedule',
  });
  db.prepare("INSERT INTO lobster_scheduled_tasks VALUES('custom-job','analyst')").run();
  const insertRun = db.prepare("INSERT INTO lobster_scheduled_task_runs VALUES(?,'custom-job',?,'2026-12-01','2026-12-02',?,?)");
  insertRun.run('c-run1', customSessionId, TaskStatus.Success, 'analyst summary');
  insertRun.run('c-run2', null, TaskStatus.Success, 'after delete');

  const kept = (await resolveRunFollowUp(deps, { runId: 'c-run1', question: 'details?' }))!;
  expect(kept).not.toBeNull();
  expect(store.getSession(kept.sessionId!)).toMatchObject({ agentId: 'analyst', cwd: '/analyst', scheduledTaskId: null });

  store.deleteAgent('analyst', owner);
  expect(await resolveRunFollowUp(deps, { runId: 'c-run2', question: 'still here?' })).toBeNull();
});

test('desktop resolves a mobile winner, handles in-flight sync and aborts on account transition or run deletion', async () => {
  const { deps, owner } = followUpFixture();
  const history = new AutomationHistory(store.remote, () => null, async () => ({ receipts: [] }));
  deps.history = () => history;
  const input = { runId: 'run1', question: 'why?' };
  const answer = { mine: false, sessionId: 'cc38c920-c88d-4172-8ff0-58c7bc6e9e06' };
  const resolve = vi.spyOn(history, 'followUp').mockResolvedValue(answer);
  expect(await resolveRunFollowUp(deps, input)).toEqual({ pending: true });
  const mobile = store.createSession('phone', '/mobile', '', 'local', [], AgentId.Main, '', { owner });
  store.remote.bindRemote(mobile.id, answer.sessionId, '');
  expect(await resolveRunFollowUp(deps, { runId: 'run1' })).toEqual({ sessionId: mobile.id });
  expect(await resolveRunFollowUp(deps, input)).toEqual({ sessionId: mobile.id, pending: true });
  resolve.mockResolvedValue({ ...answer, mine: true, sessionId: 'f6ccb51e-370f-448c-9a25-086edfa269fa' });
  const desktop = await resolveRunFollowUp(deps, { ...input, runId: 'run2' });
  expect(store.remote.sync(desktop!.sessionId!)?.session_id).toBe('f6ccb51e-370f-448c-9a25-086edfa269fa');
  const pending = resolveRunFollowUp(deps, input);
  deps.epoch = () => 'other';
  expect(await pending).toBeNull();
  const removal = resolveRunFollowUp(deps, input);
  db.exec("DELETE FROM lobster_scheduled_task_runs WHERE id='run1'");
  expect(await removal).toBeNull();
  expect(store.remote.sessions(owner)).toHaveLength(2);
});

test('reuses the conversation after task edits and reads the selected run beyond the chat page', () => {
  const options = {
    taskId: 'job', agentId: 'main', title: 'Daily', cwd: '/one', modelOverride: 'a/one', systemPrompt: 'Initial prompt',
  };
  const id = store.prepareScheduledTaskSession(options);
  expect(store.getSession(id, 0)?.systemPrompt).toBe('Initial prompt');
  store.updateSession(id, { title: 'My report' });
  const sameId = store.prepareScheduledTaskSession({
    ...options, cwd: '/two', modelOverride: undefined, systemPrompt: 'Updated prompt',
  });
  expect(sameId).toBe(id);
  expect(store.getSession(id, 0)).toMatchObject({
    title: 'My report', cwd: '/two', modelOverride: '', systemPrompt: 'Updated prompt',
  });
  const message = (seq: number, type: string, content: string, requestId?: string) =>
    insertMessage('msg-' + seq, id, type, content, requestId ? JSON.stringify({ requestId }) : null, seq, seq);
  message(1, 'user', 'prompt one', 'run-1');
  for (let i = 2; i <= 120; i++) message(i, 'assistant', 'first result');
  message(121, 'user', 'prompt two', 'run-2');
  message(122, 'assistant', 'second result');
  message(123, 'user', 'manual follow-up', 'manual');
  expect(store.getScheduledRunSession(id, 'run-1')?.messages).toHaveLength(120);
  expect(store.getScheduledRunSession(id, 'run-2')?.messages.map(m => m.id)).toEqual(['msg-121', 'msg-122']);
  expect(store.getScheduledRunSummary(id, 'run-2')).toBe('second result');
  message(124, 'user', 'no answer', 'run-3');
  insertMessage('thinking', id, 'assistant', 'reasoning', '{"isThinking":true}', 125);
  expect(store.getScheduledRunSummary(id, 'run-3')).toBe('');
  store.updateSession(id, { status: 'running' });
  expect(() => store.prepareScheduledTaskSession(options)).toThrow();
  expect(store.getSession(id, 0)?.cwd).toBe('/two');
});

test('searchSessions preserves pinned ordering and pagination', () => {
  insertSession('unpinned-old', 'main', 'Shared searchable task', 1000);
  insertSession('unpinned-new', 'main', 'Shared searchable task', 3000);
  insertSession('pinned-second', 'main', 'Shared searchable task', 2000, 1, 20);
  insertSession('pinned-first', 'main', 'Shared searchable task', 1500, 1, 10);

  const firstPage = store.searchSessions({
    query: 'searchable',
    limit: 3,
    offset: 0,
  });
  const secondPage = store.searchSessions({
    query: 'searchable',
    limit: 3,
    offset: 3,
  });

  expect(firstPage.map((session) => session.id)).toEqual([
    'pinned-first',
    'pinned-second',
    'unpinned-new',
  ]);
  expect(secondPage.map((session) => session.id)).toEqual(['unpinned-old']);
});

test('searchSessions treats LIKE wildcard characters as literal input', () => {
  insertSession('literal-wildcards', 'main', 'Report 100%_complete marker', 1000);
  insertSession('expanded-match', 'main', 'Report 100AAcomplete marker', 2000);

  const results = store.searchSessions({
    query: '100%_complete',
    limit: 10,
    offset: 0,
  });

  expect(results.map((session) => session.id)).toEqual(['literal-wildcards']);
  expect(store.countSearchSessions({ query: '100%_complete' })).toBe(1);
});

test('searchSessions can be limited to one agent', () => {
  insertSession('main-task', 'main', 'Agent scoped search task', 1000);
  insertSession('writer-task', 'writer', 'Agent scoped search task', 2000);

  const results = store.searchSessions({
    query: 'scoped search',
    agentId: 'writer',
    limit: 10,
    offset: 0,
  });

  expect(results.map((session) => session.id)).toEqual(['writer-task']);
  expect(store.countSearchSessions({ query: 'scoped search', agentId: 'writer' })).toBe(1);
});

test('continuity capsule upsert stores one rolling capsule per session', () => {
  const sid = 'capsule-session';
  insertSession(sid);

  store.upsertContinuityCapsule(sid, {
    version: 1,
    sessionId: sid,
    revision: 1,
    updatedAt: 100,
    lastSource: ContinuityCapsuleSource.UserMessage,
    currentObjective: 'Improve compaction continuity.',
    userConstraints: ['Do not change user model.'],
    decisions: [],
    recentActions: [],
    touchedFiles: [],
    keySymbols: [],
    verification: [],
    nextSteps: ['Add bridge injection.'],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });
  store.upsertContinuityCapsule(sid, {
    version: 1,
    sessionId: sid,
    revision: 2,
    updatedAt: 200,
    lastSource: ContinuityCapsuleSource.PreCompaction,
    lastCompactedAt: 200,
    currentObjective: 'Improve compaction continuity.',
    userConstraints: ['Do not change user model.'],
    decisions: ['Use a session capsule row.'],
    recentActions: [],
    touchedFiles: [{ path: 'src/main/coworkStore.ts' }],
    keySymbols: [],
    verification: [],
    nextSteps: ['Inject bridge.'],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });

  const rows = db.prepare('SELECT COUNT(*) AS count FROM cowork_session_capsules WHERE session_id = ?').get(sid) as { count: number };
  const capsule = store.getContinuityCapsule(sid);

  expect(rows.count).toBe(1);
  expect(capsule?.revision).toBe(2);
  expect(capsule?.lastCompactedAt).toBe(200);
  expect(capsule?.touchedFiles[0]?.path).toBe('src/main/coworkStore.ts');
});

test('deleteSession removes the continuity capsule row', () => {
  const sid = 'capsule-delete';
  insertSession(sid);
  store.upsertContinuityCapsule(sid, {
    version: 1,
    sessionId: sid,
    revision: 1,
    updatedAt: 100,
    lastSource: ContinuityCapsuleSource.UserMessage,
    userConstraints: [],
    decisions: [],
    recentActions: [],
    touchedFiles: [],
    keySymbols: [],
    verification: [],
    nextSteps: [],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });

  store.deleteSession(sid);

  const rows = db.prepare('SELECT COUNT(*) AS count FROM cowork_session_capsules WHERE session_id = ?').get(sid) as { count: number };
  expect(rows.count).toBe(0);
});

test('listChannelSessionModelOverrides returns IM sessions pinned to their own model', () => {
  const sessionKey = 'agent:main:moltbot-popo:bot:direct:user@example.com';
  const im = store.createSession('IM', '/tmp', '', 'local', [], 'main', 'deepseek/deepseek-v4-flash');
  const imAgentModel = store.createSession('IM agent model', '/tmp');
  const unmapped = store.createSession('IM without key', '/tmp', '', 'local', [], 'main', 'deepseek/deepseek-v4-flash');
  store.createSession('Desktop', '/tmp', '', 'local', [], 'main', 'deepseek/deepseek-v4-flash');
  const insertMapping = db.prepare(
    `INSERT INTO im_session_mappings (
      im_conversation_id, platform, cowork_session_id, agent_id, openclaw_session_key, created_at, last_active_at
    ) VALUES (?, 'popo', ?, 'main', ?, 1, 1)`,
  );
  insertMapping.run('direct:user', im.id, sessionKey);
  insertMapping.run('direct:other', imAgentModel.id, 'agent:main:moltbot-popo:bot:direct:other');
  insertMapping.run('direct:legacy', unmapped.id, null);

  expect(store.listChannelSessionModelOverrides()).toEqual([
    { sessionId: im.id, modelOverride: 'deepseek/deepseek-v4-flash', sessionKey },
  ]);

  store.updateSession(im.id, { modelOverride: '' });
  expect(store.listChannelSessionModelOverrides()).toEqual([]);
});

test('forkSession copies the source continuity capsule to the forked session', () => {
  const source = store.createSession('Source', '/tmp');
  store.upsertContinuityCapsule(source.id, {
    version: 1,
    sessionId: source.id,
    revision: 3,
    updatedAt: 100,
    lastSource: ContinuityCapsuleSource.PostRun,
    currentObjective: 'Keep context after compaction.',
    userConstraints: [],
    decisions: ['Use a dedicated capsule table.'],
    recentActions: [],
    touchedFiles: [{ path: 'src/main/libs/agentEngine/openclawRuntimeAdapter.ts' }],
    keySymbols: [],
    verification: [],
    nextSteps: ['Inject capsule bridge.'],
    recentFailures: [],
    activeCapabilities: [],
    openQuestions: [],
  });

  const forked = store.forkSession({
    sourceSessionId: source.id,
    forkMode: CoworkForkMode.Conversation,
  });
  const capsule = store.getContinuityCapsule(forked.id);

  expect(capsule?.sessionId).toBe(forked.id);
  expect(capsule?.revision).toBe(1);
  expect(capsule?.lastSource).toBe(ContinuityCapsuleSource.Fork);
  expect(capsule?.currentObjective).toBe('Keep context after compaction.');
});

test('a message fork builds its continuity capsule from the copied prefix', () => {
  const parent = store.createSession('Source', '/tmp');
  store.addMessage(parent.id, { type: 'user', content: 'Prepare a summary of the blue folder.' });
  const cut = store.addMessage(parent.id, { type: 'assistant', content: 'The blue-folder summary is ready.' });
  store.addMessage(parent.id, { type: 'user', content: 'Now use the later red folder.' });
  store.upsertContinuityCapsule(parent.id, buildCoworkContinuityCapsule({
    sessionId: parent.id,
    source: ContinuityCapsuleSource.PostRun,
    messages: store.getSession(parent.id)!.messages,
  }));
  const child = store.forkSession({ sourceSessionId: parent.id, forkedFromMessageId: cut.id });
  const capsule = store.getContinuityCapsule(child.id);
  expect(capsule?.currentObjective).toContain('blue folder');
  expect(capsule?.lastSourceMessageId).toBe(child.messages[child.messages.length - 1].id);
  expect(JSON.stringify(capsule)).not.toContain('red folder');
  expect(store.getContinuityCapsule(parent.id)?.currentObjective).toContain('red folder');
});

test('main agent lists legacy sessions with null agent id', () => {
  insertSession('legacy-main', null);
  insertSession('empty-main', '');
  insertSession('explicit-main', 'main');

  expect(store.countSessions('main')).toBe(3);
  expect(store.listSessions(20, 0, 'main').map(session => session.id).sort()).toEqual([
    'empty-main',
    'explicit-main',
    'legacy-main',
  ]);
});

test('replaceConversationMessages preserves existing timestamps and uses gateway timestamps', () => {
  const sid = 'sess-replace-timestamps';
  insertSession(sid, 'main', 'test', 500);

  insertMessage('msg-user', sid, 'user', 'old user', '{}', 1, 1000);
  insertMessage('msg-assistant', sid, 'assistant', 'old assistant', '{}', 2, 2000);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: 'old user' },
    { role: 'assistant', text: 'old assistant' },
    { role: 'user', text: 'new user', timestamp: 3000 },
  ]);

  const session = store.getSession(sid);
  expect(session?.messages.map((message) => ({
    type: message.type,
    content: message.content,
    timestamp: message.timestamp,
  }))).toEqual([
    { type: 'user', content: 'old user', timestamp: 1000 },
    { type: 'assistant', content: 'old assistant', timestamp: 2000 },
    { type: 'user', content: 'new user', timestamp: 3000 },
  ]);
  expect(session?.updatedAt).toBe(3000);
});

test('replaceConversationMessages never moves the session updated time backwards', () => {
  const sid = 'sess-replace-backwards';
  insertSession(sid, 'main', 'test', 5000);

  store.replaceConversationMessages(sid, [
    { role: 'user', text: 'old prompt', timestamp: 3000 },
    { role: 'assistant', text: 'old reply', timestamp: 3500 },
  ]);

  expect(store.getSession(sid)?.updatedAt).toBe(5000);
});

test('replaceConversationMessages ignores assistant-only entries for the updated time', () => {
  const sid = 'sess-replace-assistant-only';
  insertSession(sid, 'main', 'test', 2000);

  store.replaceConversationMessages(sid, [
    { role: 'assistant', text: 'streamed reply', timestamp: 9000 },
  ]);

  expect(store.getSession(sid)?.updatedAt).toBe(2000);
});

test('getRecentConversationMessages reads beyond the session page and excludes non-conversation messages', () => {
  const sid = 'sess-recent-conversation';
  insertSession(sid);

  for (let index = 1; index <= 31; index += 1) {
    insertMessage(
      `msg-${index}`,
      sid,
      index % 2 === 0 ? 'assistant' : 'user',
      `message ${index}`,
      '{}',
      index,
      index,
    );
  }
  insertMessage('tool-32', sid, 'tool_use', 'ignored tool', '{}', 32, 32);

  expect(store.getSession(sid)?.messages).toHaveLength(30);
  expect(store.getRecentConversationMessages(sid, 50).map(message => message.content)).toEqual(
    Array.from({ length: 31 }, (_, index) => `message ${index + 1}`),
  );
  expect(store.getRecentConversationMessages(sid, 3).map(message => message.content)).toEqual([
    'message 29',
    'message 30',
    'message 31',
  ]);
  expect(store.getAllConversationMessages(sid).map(message => message.content)).toEqual(
    Array.from({ length: 31 }, (_, index) => `message ${index + 1}`),
  );
  expect(store.getRecentConversationMessages(sid, 0)).toEqual([]);
  expect(store.getRecentConversationMessages(sid, Number.POSITIVE_INFINITY)).toEqual([]);
});

test('getTurnStartTimestampAt finds where the turn of a paged window began', () => {
  const sid = 'sess-turn-start';
  insertSession(sid);
  insertMessage('user-1', sid, 'user', 'long task', null, 1, 1000);
  for (let index = 2; index <= 40; index += 1) {
    insertMessage(`tool-${index}`, sid, index % 2 === 0 ? 'tool_use' : 'tool_result', 'step', null, index, index * 1000);
  }
  insertMessage('user-2', sid, 'user', 'follow up', null, 41, 50_000);
  insertMessage('assistant-2', sid, 'assistant', 'answer', null, 42, 51_000);

  // The default page starts mid-way through the first turn.
  const firstPage = store.getSession(sid, 30);
  expect(firstPage?.messagesOffset).toBe(12);
  expect(firstPage?.messages[0]?.type).not.toBe('user');
  expect(store.getTurnStartTimestampAt(sid, 12)).toBe(1000);

  expect(store.getTurnStartTimestampAt(sid, 40)).toBe(50_000);
  expect(store.getTurnStartTimestampAt(sid, 41)).toBe(50_000);
  expect(store.getTurnStartTimestampAt(sid, -1)).toBeNull();
  expect(store.getTurnStartTimestampAt('missing-session', 3)).toBeNull();
});

test('getTurnStartTimestampAt uses the earliest time when a channel user message is stamped late', () => {
  const sid = 'sess-turn-start-channel';
  insertSession(sid);
  insertMessage('assistant-0', sid, 'assistant', 'before any request', null, 1, 500);
  insertMessage('user-1', sid, 'user', 'from IM', null, 2, 3000);
  insertMessage('assistant-1', sid, 'assistant', 'streamed first', null, 3, 2000);
  insertMessage('tool-1', sid, 'tool_use', 'exec', null, 4, 4000);

  expect(store.getTurnStartTimestampAt(sid, 3)).toBe(2000);
  // Without an earlier user message the turn starts at its first message.
  expect(store.getTurnStartTimestampAt(sid, 0)).toBe(500);
});

test.each([null, ModelPresetId.Balanced, ModelPresetId.Ultimate])(
  'getSession retains paged turn usage after a model-change notice (%s)',
  (presetId) => {
    const sid = 'sess-model-change-usage';
    insertSession(sid);
    const turnUsage = buildCoworkTurnUsage({
      requestCount: 1,
      failedRequestCount: 0,
      models: ['deepseek-v4.1-flash'],
      creditsUsed: 1.25,
      uncachedInputTokens: 100,
      outputTokens: 50,
    }, { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', now: 40_000 });
    expect(turnUsage?.status).toBe(CoworkTurnUsageStatus.Settled);
    insertMessage('user-1', sid, 'user', 'long task', JSON.stringify({ turnUsage }), 1, 1000);
    for (let index = 2; index <= COWORK_MESSAGE_PAGE_SIZE; index += 1) {
      insertMessage(`reply-${index}`, sid, 'assistant', 'reply', null, index, index * 1000);
    }
    expect(store.getSession(sid)?.messages[0]?.metadata?.turnUsage).toEqual(turnUsage);

    store.updateSession(sid, { modelOverride: 'next-model', modelPresetId: presetId });
    store.addMessage(sid, {
      type: 'system',
      content: '',
      metadata: {
        kind: CoworkSystemMessageKind.ModelChanged,
        modelChange: { previousModelRef: 'deepseek-v4.1-flash', nextModelRef: 'next-model', nextPresetId: presetId },
      },
    });

    // The notice pushes the user message, which owns the usage, outside the page.
    const session = store.getSession(sid);
    expect(session?.messagesOffset).toBe(1);
    expect(session?.messages).toHaveLength(COWORK_MESSAGE_PAGE_SIZE);
    expect(session?.messages.some(message => message.id === 'user-1')).toBe(false);
    expect(session?.leadingTurnUsage).toEqual({ userMessageId: 'user-1', turnUsage });
    expect(session?.leadingTurnStartTimestamp).toBe(1000);
    expect(store.getMessage(sid, 'user-1')?.metadata?.turnUsage).toEqual(turnUsage);

    // Once the user message is loaded, usage comes from its metadata directly.
    expect(store.getSession(sid, COWORK_MESSAGE_PAGE_SIZE + 1)?.leadingTurnUsage).toBeNull();
  },
);

test('getSession does not inherit usage when the page starts with a new user message', () => {
  const sid = 'sess-usage-new-turn';
  insertSession(sid);
  insertMessage('user-1', sid, 'user', 'first task', null, 1, 1000);
  insertMessage('assistant-1', sid, 'assistant', 'first reply', null, 2, 2000);
  insertMessage('user-2', sid, 'user', 'next task', null, 3, 3000);
  insertMessage('assistant-2', sid, 'assistant', 'next reply', null, 4, 4000);

  const session = store.getSession(sid, 2);
  expect(session?.messagesOffset).toBe(2);
  expect(session?.leadingTurnUsage).toBeNull();
  expect(session?.leadingTurnStartTimestamp).toBe(3000);

  const contextSpy = vi.spyOn(store, 'getTurnContextAt');
  expect(store.getSession(sid, 0)?.messages).toEqual([]);
  expect(contextSpy).not.toHaveBeenCalled();
});

test('getSession returns all messages when ALL have corrupt metadata', () => {
  const sid = 'sess-2';
  insertSession(sid);

  insertMessage('m1', sid, 'user', 'one', '{bad1', 1);
  insertMessage('m2', sid, 'assistant', 'two', '{{bad2', 2);
  insertMessage('m3', sid, 'tool_use', 'three', 'not json at all', 3);

  const session = store.getSession(sid);
  expect(session).not.toBeNull();
  expect(session!.messages).toHaveLength(3);

  for (const msg of session!.messages) {
    expect(msg.metadata).toBeUndefined();
    expect(msg.id).toBeTruthy();
    expect(msg.content).toBeTruthy();
  }
});

test('console.warn is called exactly once for single corrupt metadata row', () => {
  const sid = 'sess-3';
  insertSession(sid);

  insertMessage('msg-ok', sid, 'user', 'hi', '{"a":1}', 1);
  insertMessage('msg-bad', sid, 'tool_use', 'oops', '{broken', 2);
  insertMessage('msg-nil', sid, 'assistant', 'reply', null, 3);

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  store.getSession(sid);

  expect(warnSpy).toHaveBeenCalledTimes(1);

  const warnMessage = warnSpy.mock.calls[0][0] as string;
  expect(warnMessage).toContain('[CoworkStore]');
  expect(warnMessage).toContain('msg-bad');
  expect(warnMessage).toContain(sid);

  warnSpy.mockRestore();
});

test('no console.warn when all metadata is valid or null', () => {
  const sid = 'sess-4';
  insertSession(sid);

  insertMessage('m1', sid, 'user', 'hi', '{"ok":true}', 1);
  insertMessage('m2', sid, 'assistant', 'reply', null, 2);

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

  store.getSession(sid);

  expect(warnSpy).not.toHaveBeenCalled();

  warnSpy.mockRestore();
});

test('updateMessage preserves the session updated time', () => {
  const sid = 'sess-update-time';
  insertSession(sid);
  insertMessage('msg-edit', sid, 'assistant', 'draft', null, 1);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);
  db.prepare('UPDATE cowork_messages SET created_at = ? WHERE id = ?').run(1000, 'msg-edit');

  store.updateMessage(sid, 'msg-edit', { content: 'final' });

  const session = store.getSession(sid);
  expect(session?.updatedAt).toBe(1000);
  expect(session?.messages[0]?.content).toBe('final');
});

test('updateMessage keeps rendered tool details and cannot replace remote attribution', () => {
  const sid = 'sess-display-patch';
  insertSession(sid);
  insertMessage('result-patch', sid, 'tool_result', 'partial', JSON.stringify({
    toolUseId: 'call', toolName: 'Read', isStreaming: true, remoteRunId: 'run', remoteCommandId: 'command',
    toolResultDetails: { assets: ['image'], pollCount: 4, status: 'running' },
  }), 1);
  store.updateMessage(sid, 'result-patch', { content: 'final', metadata: {
    isStreaming: false, isFinal: true, remoteRunId: 'forged',
    toolResultDetails: { pollCount: 2, status: 'succeeded' },
  } });
  const row = db.prepare('SELECT metadata FROM cowork_messages WHERE id=?').get('result-patch') as { metadata: string };
  expect(JSON.parse(row.metadata)).toEqual({ toolUseId: 'call', toolName: 'Read', isStreaming: false, isFinal: true,
    remoteRunId: 'run', remoteCommandId: 'command', toolResultDetails: { assets: ['image'], pollCount: 4, status: 'succeeded' } });
});

test('message patches preserve model preset provenance alongside remote attribution', () => {
  const sid = 'sess-preset-attribution';
  insertSession(sid);
  insertMessage('preset-message', sid, 'assistant', 'partial', JSON.stringify({
    modelPresetId: ModelPresetId.Balanced, resolvedModelId: 'original-model',
    remoteRunId: 'original-run', remoteCommandId: 'original-command',
  }), 1);

  store.updateMessage(sid, 'preset-message', { metadata: {
    modelPresetId: ModelPresetId.Ultimate, resolvedModelId: 'replacement-model',
    remoteRunId: 'replacement-run', remoteCommandId: 'replacement-command', isFinal: true,
  } });

  expect(store.getMessage(sid, 'preset-message')?.metadata).toEqual({
    modelPresetId: ModelPresetId.Balanced, resolvedModelId: 'original-model',
    remoteRunId: 'original-run', remoteCommandId: 'original-command', isFinal: true,
  });
});

test('media compaction preserves remote attribution and frozen model provenance when patching messages', () => {
  const sid = 'sess-media-remote';
  insertSession(sid);
  insertMessage('media-remote', sid, 'tool_result', 'partial', JSON.stringify({
    remoteRunId: 'run', remoteCommandId: 'command',
    modelPresetId: ModelPresetId.Balanced, resolvedModelId: 'original-model',
    toolResultDetails: { mediaType: 'image', assets: [{ filePath: '/tmp/image.png', url: 'data:image/png;base64,AAAA' }] },
  }), 1);
  store.updateMessage(sid, 'media-remote', { metadata: {
    remoteRunId: 'forged', remoteCommandId: 'forged', modelPresetId: ModelPresetId.Ultimate,
    resolvedModelId: 'replacement', toolResultDetails: { status: 'succeeded' },
  } });
  const metadata = store.getMessage(sid, 'media-remote')?.metadata;
  expect(metadata).toMatchObject({
    remoteRunId: 'run', remoteCommandId: 'command',
    modelPresetId: ModelPresetId.Balanced, resolvedModelId: 'original-model',
    toolResultDetails: { status: 'succeeded', assets: [{ filePath: '/tmp/image.png', url: 'file:///tmp/image.png' }] },
  });
  expect(JSON.stringify(metadata)).not.toContain('data:image');
});

test('addMessage refreshes the session updated time only for user messages', () => {
  const sid = 'sess-add-message-time';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.addMessage(sid, { type: 'assistant', content: 'streamed reply' });
  expect(store.getSession(sid)?.updatedAt).toBe(1000);

  store.addMessage(sid, { type: 'tool_use', content: 'tool call' });
  expect(store.getSession(sid)?.updatedAt).toBe(1000);

  const beforeUserMessage = Date.now();
  store.addMessage(sid, { type: 'user', content: 'follow up' });
  expect(store.getSession(sid)?.updatedAt).toBeGreaterThanOrEqual(beforeUserMessage);
});

test('updateSession refreshes the session updated time on a status transition', () => {
  const sid = 'sess-update-session-time';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  const beforeUpdate = Date.now();

  store.updateSession(sid, { status: 'completed' });

  const session = store.getSession(sid);
  expect(session?.status).toBe('completed');
  expect(session?.updatedAt).toBeGreaterThanOrEqual(beforeUpdate);
});

test('updateSession keeps the session updated time when status is unchanged', () => {
  const sid = 'sess-status-noop';
  insertSession(sid);
  db.prepare("UPDATE cowork_sessions SET status = 'running', updated_at = ? WHERE id = ?").run(1000, sid);

  store.updateSession(sid, { status: 'running' });

  const session = store.getSession(sid);
  expect(session?.status).toBe('running');
  expect(session?.updatedAt).toBe(1000);
});

test('updateSession leaves the session updated time by default for non-status updates', () => {
  const sid = 'sess-title-default';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(sid, { title: 'Renamed without touch' });

  const session = store.getSession(sid);
  expect(session?.title).toBe('Renamed without touch');
  expect(session?.updatedAt).toBe(1000);
});

test('updateSession can patch model override without refreshing the session updated time', () => {
  const sid = 'sess-model-only';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(
    sid,
    { modelOverride: 'lobsterai-server/qwen3.6-plus-YoudaoInner' },
    { touchUpdatedAt: false },
  );

  const session = store.getSession(sid);
  expect(session?.modelOverride).toBe('lobsterai-server/qwen3.6-plus-YoudaoInner');
  expect(session?.updatedAt).toBe(1000);
});

test('create and update session persist the selected thinking level', () => {
  const session = store.createSession(
    'Thinking session',
    '/tmp',
    '',
    'local',
    [],
    'main',
    'lobsterai-server/deepseek-v4-flash',
    { thinkingLevel: 'high' },
  );

  expect(store.getSession(session.id)?.thinkingLevel).toBe('high');

  store.updateSession(session.id, { thinkingLevel: 'max' }, { touchUpdatedAt: false });
  expect(store.getSession(session.id)?.thinkingLevel).toBe('max');
});

test('updateSession can rename without refreshing the session updated time', () => {
  const sid = 'sess-title-only';
  insertSession(sid);
  db.prepare('UPDATE cowork_sessions SET updated_at = ? WHERE id = ?').run(1000, sid);

  store.updateSession(sid, { title: 'Renamed task' }, { touchUpdatedAt: false });

  const session = store.getSession(sid);
  expect(session?.title).toBe('Renamed task');
  expect(session?.updatedAt).toBe(1000);
});

test('deleteSession removes messages without relying on foreign key cascade', () => {
  const sid = 'sess-delete-hard';
  insertSession(sid);
  insertMessage('msg-delete-hard', sid, 'user', 'remove me', '{}', 1);
  db.prepare(`
    INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)
  `).run('artifact-delete-hard', sid);

  const affectedArtifactIds = store.deleteSession(sid);

  expect(store.getSession(sid)).toBeNull();
  const messageCount = db
    .prepare('SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?')
    .get(sid) as { count: number };
  expect(messageCount.count).toBe(0);
  const relationCount = db
    .prepare('SELECT COUNT(*) AS count FROM library_artifact_sessions WHERE session_id = ?')
    .get(sid) as { count: number };
  expect(relationCount.count).toBe(0);
  expect(affectedArtifactIds).toEqual(['artifact-delete-hard']);
});

test('forkSession copies stable history and records fork metadata', () => {
  const sid = 'sess-fork-source';
  insertSession(sid);
  insertMessage('msg-user', sid, 'user', 'start here', JSON.stringify({
    keep: true,
    remoteCommandId: 'parent-cmd-1',
    [OpenClawCronRunMetadataKey.SessionKey]: 'agent:main:cron:job-1:run:run-1',
    [OpenClawCronRunMetadataKey.EntryIndex]: 0,
  }), 1, 1000);
  insertMessage(
    'msg-streaming',
    sid,
    'assistant',
    'unfinished draft',
    '{"isStreaming":true,"toolUseId":"tool-live"}',
    2,
    2000,
  );
  insertMessage(
    'msg-assistant',
    sid,
    'assistant',
    'finished answer',
    '{"toolUseId":"tool-done","requestId":"req-1","remoteRunId":"parent-run-1","remoteCommandId":"parent-cmd-1","keep":"yes"}',
    3,
    3000,
  );

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-assistant',
  });

  expect(fork.id).not.toBe(sid);
  expect(fork.title).toBe('test (1)');
  expect(fork.cwd).toBe('/tmp');
  expect(fork.status).toBe('idle');
  expect(fork.parentSessionId).toBe(sid);
  expect(fork.parentSessionTitle).toBe('test');
  expect(fork.parentSessionAgentId).toBe('main');
  expect(fork.forkedFromMessageId).toBe('msg-assistant');
  expect(fork.forkMode).toBe(CoworkForkMode.Conversation);
  expect(fork.messages).toHaveLength(2);
  expect(fork.messages.map((message) => message.content)).toEqual(['start here', 'finished answer']);
  expect(fork.messages.every((message) => !['msg-user', 'msg-assistant'].includes(message.id))).toBe(true);
  expect(fork.messages[0].metadata).toEqual({ keep: true, isForkedRemoteUserMessage: true });
  expect(fork.messages[1].metadata).toEqual({
    keep: 'yes',
    toolUseId: deriveForkToolUseId(fork.id, 'tool-done'),
  });

  const forkRows = db
    .prepare('SELECT content, sequence FROM cowork_messages WHERE session_id = ? ORDER BY sequence ASC')
    .all(fork.id) as Array<{ content: string; sequence: number | null }>;
  expect(forkRows).toEqual([
    { content: 'start here', sequence: 1 },
    { content: 'finished answer', sequence: 3 },
  ]);
});

test('forkSession increments trailing fork numbers without collisions and exposes live parent title', () => {
  const source = store.createSession('周报整理', '/tmp');
  const firstFork = store.forkSession({ sourceSessionId: source.id });
  const secondFork = store.forkSession({ sourceSessionId: source.id });
  const nestedFork = store.forkSession({ sourceSessionId: firstFork.id });

  expect(firstFork.title).toBe('周报整理 (1)');
  expect(secondFork.title).toBe('周报整理 (2)');
  expect(nestedFork.title).toBe('周报整理 (3)');
  expect(firstFork.parentSessionTitle).toBe('周报整理');
  expect(nestedFork.parentSessionTitle).toBe('周报整理 (1)');

  const fullWidthSource = store.createSession('需求评审（1）', '/tmp');
  const fullWidthFork = store.forkSession({ sourceSessionId: fullWidthSource.id });
  expect(fullWidthFork.title).toBe('需求评审（2）');

  const summaries = store.listSessions();
  const firstSummary = summaries.find((item) => item.id === firstFork.id);
  expect(firstSummary?.parentSessionId).toBe(source.id);
  expect(firstSummary?.parentSessionTitle).toBe('周报整理');

  store.updateSession(source.id, { title: '周报整理（已定稿）' });
  expect(store.getSession(firstFork.id, 0)?.parentSessionTitle).toBe('周报整理（已定稿）');
  expect(store.listSessions().find((item) => item.id === firstFork.id)?.parentSessionTitle).toBe('周报整理（已定稿）');

  store.deleteSession(source.id);
  expect(store.getSession(firstFork.id, 0)?.parentSessionTitle).toBeNull();
  expect(store.listSessions().find((item) => item.id === firstFork.id)?.parentSessionTitle).toBeNull();
});

test('forkSession keeps parallel tool results paired with their calls', () => {
  const sid = 'sess-fork-parallel-tools';
  insertSession(sid);
  insertMessage('msg-user-parallel', sid, 'user', 'write three files', null, 1, 1000);
  insertMessage('use-1', sid, 'tool_use', 'Using tool: write', JSON.stringify({ toolName: 'write', toolUseId: 'call_00_a' }), 2, 2000);
  insertMessage('use-2', sid, 'tool_use', 'Using tool: write', JSON.stringify({ toolName: 'write', toolUseId: 'call_01_b' }), 3, 2001);
  insertMessage('result-2', sid, 'tool_result', 'wrote 2', JSON.stringify({ toolResult: 'wrote 2', toolUseId: 'call_01_b' }), 4, 2002);
  insertMessage('result-1', sid, 'tool_result', 'wrote 1', JSON.stringify({ toolResult: 'wrote 1', toolUseId: 'call_00_a' }), 5, 2003);
  insertMessage('msg-done-parallel', sid, 'assistant', 'done', null, 6, 3000);

  const fork = store.forkSession({ sourceSessionId: sid });
  const toolUseIdByContent = new Map(fork.messages.map(message => [message.content, message.metadata?.toolUseId]));

  expect(toolUseIdByContent.get('wrote 1')).toBe(deriveForkToolUseId(fork.id, 'call_00_a'));
  expect(toolUseIdByContent.get('wrote 2')).toBe(deriveForkToolUseId(fork.id, 'call_01_b'));
  const [firstUse, secondUse] = fork.messages.filter(message => message.type === 'tool_use');
  expect(firstUse.metadata?.toolUseId).toBe(toolUseIdByContent.get('wrote 1'));
  expect(secondUse.metadata?.toolUseId).toBe(toolUseIdByContent.get('wrote 2'));
  expect(fork.messages.some(message => message.metadata?.toolUseId === 'call_00_a')).toBe(false);
});

test('forkSession keeps the selected plan message when its streaming flag is stale', () => {
  const sid = 'sess-fork-stale-plan';
  insertSession(sid);
  insertMessage('msg-user-plan', sid, 'user', 'Create a plan', null, 1, 1000);
  insertMessage(
    'msg-plan',
    sid,
    'assistant',
    '<proposed_plan>\n## Summary\n- Build the page.\n</proposed_plan>',
    '{"isStreaming":true,"isFinal":false}',
    2,
    2000,
  );

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-plan',
  });

  expect(fork.messages).toHaveLength(2);
  expect(fork.messages[1].content).toContain('<proposed_plan>');
  expect(fork.messages[1].metadata).toEqual({ isFinal: true });
});

test('forkSession remaps selected text source message ids', () => {
  const sid = 'sess-fork-selected-text';
  insertSession(sid);
  insertMessage('msg-assistant-source', sid, 'assistant', 'source answer', null, 1, 1000);
  insertMessage(
    'msg-user-selected-text',
    sid,
    'user',
    'follow up',
    JSON.stringify({
      selectedTextSnippets: [{
        id: 'snippet-1',
        text: 'source answer',
        sourceMessageId: 'msg-assistant-source',
        sourceMessageType: 'assistant',
        createdAt: 2000,
      }],
    }),
    2,
    2000,
  );

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-user-selected-text',
  });

  expect(fork.messages[1].metadata?.selectedTextSnippets?.[0].sourceMessageId).toBe(fork.messages[0].id);
});

test('forkSession can persist hidden compaction bridge messages', () => {
  const sid = 'sess-fork-compacted-source';
  insertSession(sid);
  insertMessage('msg-user', sid, 'user', 'continue the plan', null, 1, 1000);

  const fork = store.forkSession({
    sourceSessionId: sid,
    contextMessages: [{
      content: 'The source session was compacted after deciding the implementation plan.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        sourceSessionId: sid,
        sourceSessionKey: 'agent:main:session:sess-fork-compacted-source',
        checkpointId: 'checkpoint-1',
      },
    }],
  });

  expect(fork.messages).toHaveLength(2);
  const summaryMessage = fork.messages.find((message) => (
    message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
  ));
  expect(summaryMessage?.type).toBe('system');
  expect(summaryMessage?.content).toContain('source session was compacted');
  expect(summaryMessage?.metadata).toMatchObject({
    hidden: true,
    kind: CoworkSystemMessageKind.ForkCompactionSummary,
    sourceSessionId: sid,
    checkpointId: 'checkpoint-1',
  });
  expect(fork.messages.some((message) => message.content === 'continue the plan')).toBe(true);
});

test('forkSession skips compaction bridge messages newer than the fork point', () => {
  const sid = 'sess-fork-compaction-boundary';
  insertSession(sid);
  insertMessage('msg-early', sid, 'assistant', 'early answer', null, 1, 1000);
  insertMessage('msg-late', sid, 'assistant', 'late answer', null, 2, 3000);

  const fork = store.forkSession({
    sourceSessionId: sid,
    forkedFromMessageId: 'msg-early',
    contextMessages: [{
      content: 'This summary was created after the selected fork point.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 2000,
      },
    }],
  });

  expect(fork.messages.map((message) => message.content)).toEqual(['early answer']);
  expect(fork.messages.every((message) => (
    message.metadata?.kind !== CoworkSystemMessageKind.ForkCompactionSummary
  ))).toBe(true);
});

test('forkSession inherits one compaction bridge message when a fork is forked again', () => {
  const sid = 'sess-fork-compaction-inheritance';
  insertSession(sid);
  insertMessage('msg-answer', sid, 'assistant', 'original answer', null, 1, 1000);

  const firstFork = store.forkSession({
    sourceSessionId: sid,
    contextMessages: [{
      content: 'Inherited compacted context.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 500,
      },
    }],
  });

  const secondFork = store.forkSession({
    sourceSessionId: firstFork.id,
    forkedFromMessageId: firstFork.messages.find((message) => message.content === 'original answer')?.id,
  });
  const summaries = secondFork.messages.filter((message) => (
    message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
  ));

  expect(summaries).toHaveLength(1);
  expect(summaries[0].content).toBe('Inherited compacted context.');
});

test('forkSession prefers a new compaction bridge over an inherited summary', () => {
  const sid = 'sess-fork-compaction-replacement';
  insertSession(sid);
  insertMessage('msg-answer', sid, 'assistant', 'original answer', null, 1, 1000);

  const firstFork = store.forkSession({
    sourceSessionId: sid,
    contextMessages: [{
      content: 'Older compacted context.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 500,
      },
    }],
  });
  const secondFork = store.forkSession({
    sourceSessionId: firstFork.id,
    contextMessages: [{
      content: 'Newer compacted context.',
      metadata: {
        kind: CoworkSystemMessageKind.ForkCompactionSummary,
        checkpointCreatedAt: 1500,
      },
    }],
  });
  const summaries = secondFork.messages.filter((message) => (
    message.metadata?.kind === CoworkSystemMessageKind.ForkCompactionSummary
  ));

  expect(summaries).toHaveLength(1);
  expect(summaries[0].content).toBe('Newer compacted context.');
});

test('agent CRUD stores model preferences and working directory independently', () => {
  const agent = store.createAgent({
    name: 'Docs Agent',
    model: 'openai/gpt-4o',
    thinkingLevel: 'high',
    workingDirectory: '/tmp/docs-project',
  });

  expect(agent.thinkingLevel).toBe('high');
  expect(agent.workingDirectory).toBe('/tmp/docs-project');

  const updated = store.updateAgent(agent.id, {
    thinkingLevel: 'max',
    workingDirectory: '/tmp/docs-next',
  });

  expect(updated?.thinkingLevel).toBe('max');
  expect(updated?.workingDirectory).toBe('/tmp/docs-next');
  expect(store.getAgent(agent.id)?.thinkingLevel).toBe('max');
  expect(store.getAgent(agent.id)?.workingDirectory).toBe('/tmp/docs-next');
});

test('inherited expert bindings persist independently and startup backfill does not freeze an empty inheritance', () => {
  const expert = store.createAgent({ name: 'Inherited expert', source: AgentSource.Preset, modelSelectionMode: AgentModelSelectionMode.Inherit });
  const custom = store.createAgent({ name: 'Custom agent' });
  expect(store.backfillEmptyAgentModels('custom/fallback')).toBe(1);
  expect(store.getAgent(expert.id)).toMatchObject({ model: '', modelSelectionMode: AgentModelSelectionMode.Inherit });
  expect(store.getAgent(custom.id)).toMatchObject({ model: 'custom/fallback', modelSelectionMode: AgentModelSelectionMode.Explicit });
  store.updateAgent(expert.id, { model: 'lobsterai-server/yd-fast', thinkingLevel: ModelThinkingLevel.High });
  expect(store.listAgents().find(agent => agent.id === expert.id)).toMatchObject({
    model: 'lobsterai-server/yd-fast', thinkingLevel: ModelThinkingLevel.High, modelSelectionMode: AgentModelSelectionMode.Inherit,
  });
});

test('deleteAgent removes its task history before an agent with the same name is recreated', () => {
  const agent = store.createAgent({ name: 'Docs Agent' });
  const session = store.createSession('Old Docs Task', '/tmp/docs-project', '', 'local', [], agent.id);
  insertMessage('msg-agent-delete', session.id, 'assistant', 'old result', '{}', 1);

  expect(store.listSessionIdsByAgent(agent.id)).toEqual([session.id]);
  expect(store.deleteAgent(agent.id)).toBe(true);

  expect(store.getAgent(agent.id)).toBeNull();
  expect(store.listSessions(20, 0, agent.id)).toEqual([]);
  const messageCount = db
    .prepare('SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?')
    .get(session.id) as { count: number };
  expect(messageCount.count).toBe(0);

  const recreated = store.createAgent({ name: 'Docs Agent' });
  expect(recreated.id).not.toBe(agent.id);
  expect(store.listSessions(20, 0, recreated.id)).toEqual([]);
});

test('createAgent preserves orphaned task history left by legacy agent deletion', () => {
  const agent = store.createAgent({ name: 'Legacy Deleted Agent' });
  const session = store.createSession('Legacy Orphan Task', '/tmp/docs-project', '', 'local', [], agent.id);
  insertMessage('msg-legacy-orphan', session.id, 'assistant', 'legacy result', '{}', 1);
  db.prepare('DELETE FROM agents WHERE id = ?').run(agent.id);

  const recreated = store.createAgent({ name: 'Legacy Deleted Agent' });

  expect(recreated.id).not.toBe(agent.id);
  expect(store.listSessions(20, 0, recreated.id)).toEqual([]);
  const messageCount = db
    .prepare('SELECT COUNT(*) AS count FROM cowork_messages WHERE session_id = ?')
    .get(session.id) as { count: number };
  expect(messageCount.count).toBe(1);
  expect(store.getSession(session.id)).not.toBeNull();
  expect(() => store.createAgent({ id: agent.id, name: 'Reuse' })).toThrow();
});

test('agent CRUD normalizes legacy icons to the default svg avatar', () => {
  const designedIcon = encodeAgentAvatarIcon({
    svg: AgentAvatarSvg.Artboard,
  });

  const missingIconAgent = store.createAgent({ name: 'Missing Icon Agent' });
  const legacyIconAgent = store.createAgent({ name: 'Legacy Icon Agent', icon: 'legacy-icon' });
  const legacyDesignedIconAgent = store.createAgent({
    name: 'Legacy Designed Icon Agent',
    icon: 'agent-avatar:blue:code',
  });
  const designedIconAgent = store.createAgent({ name: 'Designed Icon Agent', icon: designedIcon });

  expect(missingIconAgent.icon).toBe(DefaultAgentAvatarIcon);
  expect(legacyIconAgent.icon).toBe(DefaultAgentAvatarIcon);
  expect(legacyDesignedIconAgent.icon).toBe(DefaultAgentAvatarIcon);
  expect(designedIconAgent.icon).toBe(designedIcon);

  const updated = store.updateAgent(designedIconAgent.id, { icon: 'legacy-icon' });
  expect(updated?.icon).toBe(DefaultAgentAvatarIcon);
});

test('preset avatar refresh respects persisted user ownership and leaves other settings unchanged', () => {
  const agent = store.createAgent({ id: 'office-expert', name: 'My expert', source: AgentSource.Preset,
    presetId: 'office-expert', systemPrompt: 'Custom instructions' });
  expect(agent.iconCustomized).toBe(false);
  const icon = 'https://ydhardwarecommon.nosdn.127.net/category-office.webp';
  expect(store.updatePresetAgentAvatar(agent.id, icon)).toMatchObject({
    icon, iconCustomized: false, name: 'My expert', systemPrompt: 'Custom instructions',
  });
  expect(store.updateAgent(agent.id, { name: 'Renamed', icon })?.iconCustomized).toBe(false);
  const chosen = encodeAgentAvatarIcon({ svg: AgentAvatarSvg.Heart });
  expect(store.updateAgent(agent.id, { icon: chosen })?.iconCustomized).toBe(true);
  expect(store.updatePresetAgentAvatar(agent.id, icon)).toMatchObject({ icon: chosen, iconCustomized: true });
  store.updateAgent(agent.id, { icon: DefaultAgentAvatarIcon });
  expect(store.updatePresetAgentAvatar(agent.id, icon)?.icon).toBe(DefaultAgentAvatarIcon);
});

test('preset avatar refresh keeps agent ownership and rejects another account', () => {
  const owner = { userId: 'avatar-owner', scopeKey: 'personal' };
  const other = { userId: 'other-owner', scopeKey: 'personal' };
  const agent = store.createAgent({ name: 'Preset', source: AgentSource.Preset, presetId: 'office-expert' }, owner);
  const icon = 'https://ydhardwarecommon.nosdn.127.net/category-office.webp';

  expect(() => store.updatePresetAgentAvatar(agent.id, icon, other)).toThrow();
  expect(store.getVisibleAgent(agent.id, owner)?.icon).toBe(agent.icon);
  expect(store.updatePresetAgentAvatar(agent.id, icon, owner)?.icon).toBe(icon);
  expect(store.getVisibleAgent(agent.id, owner)?.icon).toBe(icon);
  expect(store.getVisibleAgent(agent.id, other)).toBeNull();
});

test('legacy defaults migrate conservatively and main/custom agents never receive catalog avatars', () => {
  const original = encodeAgentAvatarIcon({ svg: AgentAvatarSvg.Data });
  const agent = store.createAgent({ id: 'renamed-preset', name: 'Old expert', source: AgentSource.Preset,
    presetId: 'data-advisor', icon: original });
  store.agentOwnership.transaction(() => db.prepare('UPDATE agents SET icon_customized = NULL WHERE id = ?').run(agent.id));
  expect(store.getAgent(agent.id)?.iconCustomized).toBe(false);
  const edited = encodeAgentAvatarIcon({ svg: AgentAvatarSvg.Creation });
  store.agentOwnership.transaction(() => db.prepare('UPDATE agents SET icon = ? WHERE id = ?').run(edited, agent.id));
  expect(store.getAgent(agent.id)?.iconCustomized).toBe(true);
  const icon = 'https://ydhardwarecommon.nosdn.127.net/category-research.webp';
  expect(store.updatePresetAgentAvatar(agent.id, icon)?.icon).toBe(edited);
  db.prepare("INSERT INTO agents (id,name,created_at,updated_at) VALUES ('main','Main',1,1)").run();
  for (const protectedAgent of [
    store.getAgent(AgentId.Main)!,
    store.createAgent({ id: 'user-agent', name: 'User agent', icon: original }),
  ]) {
    expect(store.updatePresetAgentAvatar(protectedAgent.id, icon)?.icon).toBe(protectedAgent.icon);
  }
});

test('agent pinning stores first-pinned-first order', () => {
  const first = store.createAgent({ name: 'First Agent' });
  const second = store.createAgent({ name: 'Second Agent' });

  const pinnedFirst = store.updateAgent(first.id, { pinned: true });
  const pinnedSecond = store.updateAgent(second.id, { pinned: true });

  expect(pinnedFirst?.pinned).toBe(true);
  expect(pinnedSecond?.pinned).toBe(true);
  expect(pinnedFirst?.pinOrder).toBe(1);
  expect(pinnedSecond?.pinOrder).toBe(2);
});

test('agent unpinning clears pin order', () => {
  const agent = store.createAgent({ name: 'Pinned Agent' });
  store.updateAgent(agent.id, { pinned: true });

  const unpinned = store.updateAgent(agent.id, { pinned: false });

  expect(unpinned?.pinned).toBe(false);
  expect(unpinned?.pinOrder).toBeNull();
});

test('reorderAgents persists explicit agent order', () => {
  const first = store.createAgent({ name: 'First Sort Agent' });
  const second = store.createAgent({ name: 'Second Sort Agent' });
  const third = store.createAgent({ name: 'Third Sort Agent' });

  const reordered = store.reorderAgents([third.id, first.id, second.id]);

  expect(reordered.map(agent => agent.id).slice(0, 3)).toEqual([third.id, first.id, second.id]);
  expect(reordered.find(agent => agent.id === third.id)?.sortOrder).toBe(1);
  expect(reordered.find(agent => agent.id === first.id)?.sortOrder).toBe(2);
  expect(reordered.find(agent => agent.id === second.id)?.sortOrder).toBe(3);
});

test('getConfig defaults skipMissedJobs to true when config is missing', () => {
  const config = store.getConfig();

  expect(config.skipMissedJobs).toBe(true);
});

test('getConfig defaults OpenClaw heartbeat to disabled when config is missing', () => {
  const config = store.getConfig();

  expect(config.openClawHeartbeatEnabled).toBe(false);
});

test('getConfig returns the stored executionMode instead of forcing local', () => {
  // #735: executionMode is written by setConfig but used to be hardcoded back to 'local'.
  expect(store.getConfig().executionMode).toBe('local');

  store.setConfig({ executionMode: 'auto' });
  expect(store.getConfig().executionMode).toBe('auto');
  expect(new CoworkStore(db).getConfig().executionMode).toBe('auto');

  store.setConfig({ executionMode: 'sandbox' });
  expect(new CoworkStore(db).getConfig().executionMode).toBe('sandbox');
});

test.each([
  ['container', 'local'],
  ['unknown', 'local'],
  [' AUTO ', 'auto'],
])('reads stored execution mode "%s" as %s', (raw, expected) => {
  db.prepare('INSERT INTO cowork_config (key, value, updated_at) VALUES (?, ?, ?)')
    .run('executionMode', raw, Date.now());
  expect(store.getConfig().executionMode).toBe(expected);
});

test('defaults automatic skill review to disabled for users without the setting', () => {
  store.setConfig({ openClawHeartbeatEnabled: true });

  expect(store.getConfig().openClawSkillReviewEnabled).toBe(false);
});

test('persists skill review opt-in and opt-out independently of other settings', () => {
  store.setConfig({ openClawSkillReviewEnabled: true });
  store.setConfig({ openClawHeartbeatEnabled: true });
  const reloadedStore = new CoworkStore(db);

  expect(reloadedStore.getConfig()).toMatchObject({
    openClawSkillReviewEnabled: true,
    openClawHeartbeatEnabled: true,
  });

  reloadedStore.setConfig({ openClawSkillReviewEnabled: false });
  expect(new CoworkStore(db).getConfig()).toMatchObject({
    openClawSkillReviewEnabled: false,
    openClawHeartbeatEnabled: true,
  });
});

test('defaults memory flush to disabled for users without the setting', () => {
  store.setConfig({ openClawHeartbeatEnabled: true, openClawSkillReviewEnabled: true });

  expect(store.getConfig().openClawMemoryFlushEnabled).toBe(false);
});

test('persists memory flush opt-in and opt-out independently of other maintenance settings', () => {
  store.setConfig({ openClawMemoryFlushEnabled: true });
  store.setConfig({ openClawHeartbeatEnabled: true, openClawSkillReviewEnabled: true });
  const reloadedStore = new CoworkStore(db);

  expect(reloadedStore.getConfig()).toMatchObject({
    openClawMemoryFlushEnabled: true,
    openClawHeartbeatEnabled: true,
    openClawSkillReviewEnabled: true,
  });

  reloadedStore.setConfig({ openClawMemoryFlushEnabled: false });
  expect(new CoworkStore(db).getConfig()).toMatchObject({
    openClawMemoryFlushEnabled: false,
    openClawHeartbeatEnabled: true,
    openClawSkillReviewEnabled: true,
  });
});

test('backfillEmptyAgentModels assigns the current default model to empty agents only', () => {
  const now = Date.now();
  db.prepare(
    `INSERT INTO agents (id, name, model, icon, skill_ids, enabled, is_default, source, preset_id, description, system_prompt, identity, created_at, updated_at)
     VALUES
     ('main', 'main', '', '', '[]', 1, 1, 'custom', '', '', '', '', ?, ?),
     ('writer', 'Writer', '', '', '[]', 1, 0, 'custom', '', '', '', '', ?, ?),
     ('stockexpert', 'Stock Expert', 'qwen3.5-plus', '', '[]', 1, 0, 'preset', 'stockexpert', '', '', '', ?, ?)`,
  ).run(now, now, now, now, now, now);

  expect(store.backfillEmptyAgentModels('deepseek-v3.2')).toBe(2);

  const rows = (db.prepare(`SELECT id, model FROM agents ORDER BY id`).all() as Array<{ id: string; model: string }>).map((r) => [r.id, r.model]);
  expect(rows).toEqual([
    ['main', 'deepseek-v3.2'],
    ['stockexpert', 'qwen3.5-plus'],
    ['writer', 'deepseek-v3.2'],
  ]);
});

test('session projection notifications cover creation, fork and listener disposal after commit', () => {
  const events: SessionProjectionChanges[] = [];
  const unsubscribe = store.onSessionProjectionChanges(changes => {
    expect(db.inTransaction).toBe(false);
    events.push(changes);
  });
  const source = store.createSession('Source', '/tmp');
  const fork = store.forkSession({ sourceSessionId: source.id });
  expect(events.map(event => event.changedSessionIds)).toEqual([[source.id], [fork.id]]);
  unsubscribe();
  store.updateSession(source.id, { title: 'After unsubscribe' });
  expect(events).toHaveLength(2);
});

test('projection notifications follow actual changes, including forced touches and backward user times', () => {
  insertSession('projection', 'main', 'Original', 1000);
  const events: SessionProjectionChanges[] = [];
  store.onSessionProjectionChanges(changes => events.push(changes));
  store.updateSession('projection', { status: 'idle' });
  store.updateSession('projection', { modelOverride: 'other' });
  store.addMessage('projection', { type: 'assistant', content: 'stream' });
  store.addMessage('projection', { type: 'tool_use', content: 'tool' });
  store.setSessionPinned('projection', true);
  expect(events).toHaveLength(0);
  store.updateSession('projection', { title: 'Renamed' });
  expect(store.getSession('projection')?.updatedAt).toBe(1000);
  store.updateSession('projection', {}, { touchUpdatedAt: true });
  store.addMessage('projection', { type: 'user', content: 'backwards' }, 500.25);
  expect(store.getSession('projection')?.updatedAt).toBe(500.25);
  store.updateSession('projection', { status: 'completed' });
  expect(events.map(event => event.changedSessionIds)).toEqual(
    Array.from({ length: 4 }, () => ['projection']),
  );
});

test.each([true, false])('insertMessageBeforeId notifies once with existing target=%s', existing => {
  insertSession('insert-projection', 'main', 'Original', 1000);
  if (existing) insertMessage('target', 'insert-projection', 'assistant', 'reply', null, 1);
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  store.insertMessageBeforeId('insert-projection', 'target', { type: 'user', content: 'prompt' });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0].changedSessionIds).toEqual(['insert-projection']);
});

test.each([true, false])('history replacement only notifies newer fractional user times (conversation=%s)', conversation => {
  insertSession('history-projection', 'main', 'Original', 5000);
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  const replace = (timestamp: number) => {
    if (conversation) {
      store.replaceConversationMessages('history-projection', [{ role: 'user', text: 'prompt', timestamp }]);
    } else {
      store.replaceSessionMessages('history-projection', [{ type: 'user', content: 'prompt', timestamp }]);
    }
  };
  replace(3000.25);
  expect(listener).not.toHaveBeenCalled();
  replace(6000.75);
  expect(store.getSession('history-projection')?.updatedAt).toBe(6000.75);
  expect(listener).toHaveBeenCalledTimes(1);
});

test('resetRunningSessions batches changed projections, resets stale running subagent runs, and leaves no-op reset silent', () => {
  insertSession('reset-a', 'main', 'A', 1);
  insertSession('reset-b', 'main', 'B', 1);
  db.prepare("UPDATE cowork_sessions SET status = 'running'").run();
  db.exec(`
    DROP TABLE subagent_runs;
    CREATE TABLE subagent_runs (
      id TEXT PRIMARY KEY,
      parent_session_id TEXT,
      child_cowork_session_id TEXT,
      status TEXT,
      ended_at INTEGER
    );
    INSERT INTO subagent_runs VALUES ('run-stale', 'reset-a', NULL, 'running', NULL);
    INSERT INTO subagent_runs VALUES ('run-done', 'reset-b', NULL, 'done', 123);
  `);
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  expect(store.resetRunningSessions()).toBe(2);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0].changedSessionIds.sort()).toEqual(['reset-a', 'reset-b']);
  const staleRun = db.prepare('SELECT status, ended_at FROM subagent_runs WHERE id = ?').get('run-stale') as {
    status: string;
    ended_at: number | null;
  };
  expect(staleRun.status).toBe('error');
  expect(typeof staleRun.ended_at).toBe('number');
  const doneRun = db.prepare('SELECT status, ended_at FROM subagent_runs WHERE id = ?').get('run-done') as {
    status: string;
    ended_at: number | null;
  };
  expect(doneRun).toEqual({ status: 'done', ended_at: 123 });
  expect(store.resetRunningSessions()).toBe(0);
  expect(listener).toHaveBeenCalledTimes(1);
});

test('subagent upsert notifies creation and actual repeated running timestamp writes', () => {
  db.prepare("INSERT INTO agents (id,name,created_at,updated_at) VALUES ('main','Main',1,1)").run();
  insertSession('parent-projection');
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  const options = {
    id: 'child-projection',
    parentSessionId: 'parent-projection',
    childSessionKey: 'child-key',
    title: 'Child',
    agentId: 'main',
  };
  store.upsertSubagentChildSession(options);
  db.prepare('UPDATE cowork_sessions SET updated_at = 1 WHERE id = ?').run(options.id);
  store.upsertSubagentChildSession(options);
  expect(listener).toHaveBeenCalledTimes(2);
  expect(listener.mock.calls.map(call => call[0].changedSessionIds)).toEqual([[options.id], [options.id]]);
});

test('subagent materialization refuses an anonymously running parent after its target becomes private', () => {
  db.prepare("INSERT INTO agents (id,name,created_at,updated_at) VALUES ('main','Main',1,1)").run();
  insertSession('anonymous-parent');
  const agent = store.createAgent({ name: 'Target' });
  store.agentOwnership.transaction(() => store.agentOwnership.associateHistorical(agent.id, { userId: '1001', scopeKey: 'personal' }, Date.now()));
  expect(() => store.upsertSubagentChildSession({ id: 'blocked-child', parentSessionId: 'anonymous-parent', childSessionKey: 'child-key', title: 'Child', agentId: agent.id })).toThrow();
  expect(store.getSession('blocked-child')).toBeNull();
});

test('subagent materialization cannot pass an exclusive parent ownership reservation', () => {
  db.prepare("INSERT INTO agents (id,name,created_at,updated_at) VALUES ('main','Main',1,1)").run();
  insertSession('reserved-parent');
  const release = ownershipOperationGate.tryAcquire({ agentIds: [], sessionIds: ['reserved-parent'] });
  expect(release).not.toBeNull();
  try {
    expect(() => store.upsertSubagentChildSession({ id: 'blocked-child', parentSessionId: 'reserved-parent', childSessionKey: 'child-key', title: 'Child', agentId: 'main' })).toThrow();
    expect(store.getSession('blocked-child')).toBeNull();
  } finally { release?.(); }
});

test('subagent upsert seeds the spawn task as the first user message once', () => {
  db.prepare("INSERT INTO agents (id,name,created_at,updated_at) VALUES ('main','Main',1,1)").run();
  insertSession('parent-task');
  const options = {
    id: 'child-task',
    parentSessionId: 'parent-task',
    childSessionKey: 'agent:blog:subagent:child-task',
    title: 'Publish',
    agentId: 'main',
    task: '  Publish the translated article.\n',
    createdAt: 1234,
  };
  store.upsertSubagentChildSession(options);
  store.addMessage(options.id, { type: 'system', content: 'Subagent failed.' }, 2000);
  store.upsertSubagentChildSession({ ...options, status: 'error' });

  expect(store.getSession(options.id)?.messages.map(({ type, content, timestamp }) => ({ type, content, timestamp })))
    .toEqual([
      { type: 'user', content: 'Publish the translated article.', timestamp: 1234 },
      { type: 'system', content: 'Subagent failed.', timestamp: 2000 },
    ]);
});

test('subagent upsert without a task leaves the child transcript empty', () => {
  db.prepare("INSERT INTO agents (id,name,created_at,updated_at) VALUES ('main','Main',1,1)").run();
  insertSession('parent-no-task');
  store.upsertSubagentChildSession({
    id: 'child-no-task',
    parentSessionId: 'parent-no-task',
    childSessionKey: 'agent:blog:subagent:child-no-task',
    title: 'Child',
    agentId: 'main',
    task: '   ',
  });

  expect(store.getSession('child-no-task')?.messages).toEqual([]);
});

test('outer session transaction publishes final values once and drops rollback or reverted writes', () => {
  insertSession('transaction-projection', 'main', 'Original', 1000);
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  store.runSessionTransaction(() => {
    store.updateSession('transaction-projection', { title: 'Temporary' });
    store.runSessionTransaction(() => store.updateSession('transaction-projection', { title: 'Original' }));
    expect(listener).not.toHaveBeenCalled();
  });
  expect(listener).not.toHaveBeenCalled();
  expect(() => store.runSessionTransaction(() => {
    store.updateSession('transaction-projection', { title: 'Rolled back' });
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(store.getSession('transaction-projection')?.title).toBe('Original');
  expect(listener).not.toHaveBeenCalled();
  store.runSessionTransaction(() => {
    store.updateSession('transaction-projection', { title: 'Committed' });
    store.addMessage('transaction-projection', { type: 'user', content: 'New' }, 2000);
    expect(listener).not.toHaveBeenCalled();
  });
  expect(listener).toHaveBeenCalledTimes(1);
});

test.each([false, true])('single and batch deletions publish unique artifact/session IDs once (batch=%s)', batch => {
  insertSession('delete-a');
  insertSession('delete-b');
  db.prepare('INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)').run('shared-file', 'delete-a');
  db.prepare('INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)').run('shared-file', 'delete-b');
  const listener = vi.fn();
  store.onSessionProjectionChanges(listener);
  if (batch) store.deleteSessions(['delete-a', 'delete-a', 'delete-b']);
  else store.deleteSession('delete-a');
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0]).toEqual({
    changedSessionIds: [],
    deletedSessionIds: batch ? ['delete-a', 'delete-b'] : ['delete-a'],
    affectedArtifactIds: ['shared-file'],
  });
});

test.each([false, true])('removes only the deleted parents’ subagent history in the session transaction (batch=%s)', batch => {
  for (const id of ['source', 'second', 'kept', 'promoted']) insertSession(id);
  insertMessage('standalone', 'promoted', 'user', 'continue here', null, 10);
  db.exec(`
    CREATE TABLE subagent_messages (id TEXT PRIMARY KEY, run_id TEXT, content TEXT);
    CREATE TABLE dsh_subagent_agent_bindings (child_session_id TEXT PRIMARY KEY, root_cowork_session_id TEXT);
    CREATE TABLE dsh_deleted_subagents (parent_session_id TEXT, child_id TEXT);
    INSERT INTO subagent_runs VALUES
      ('outer', 'source', 'promoted'), ('nested', 'source', NULL),
      ('another', 'second', NULL), ('untouched', 'kept', NULL);
    INSERT INTO subagent_messages SELECT id, id, 'saved transcript' FROM subagent_runs;
    INSERT INTO dsh_subagent_agent_bindings SELECT id, parent_session_id FROM subagent_runs;
    INSERT INTO dsh_deleted_subagents SELECT parent_session_id, id FROM subagent_runs;
  `);
  const remove = () => batch ? store.deleteSessions(['source', 'second', 'source']) : store.deleteSession('source');
  const checkHistory = (ids: string[]) => {
    for (const query of [
      'SELECT id FROM subagent_runs',
      'SELECT run_id FROM subagent_messages',
      'SELECT child_session_id FROM dsh_subagent_agent_bindings',
      'SELECT child_id FROM dsh_deleted_subagents',
    ]) expect(db.prepare(query).pluck().all().sort()).toEqual(ids);
  };
  expect(() => store.runSessionTransaction(() => {
    remove();
    throw new Error('rollback');
  })).toThrow('rollback');
  checkHistory(['another', 'nested', 'outer', 'untouched']);
  remove();
  checkHistory(batch ? ['untouched'] : ['another', 'untouched']);
  expect(store.getSession('promoted')?.messages.map(message => message.content)).toEqual(['continue here']);
});

test('commits DSH deletion receipts with the session and retries pending files on restart', async () => {
  insertSession('deleted');
  insertSession('retained');
  store.updateSession('deleted', { claudeSessionId: 'dsh:target' });
  store.updateSession('retained', { claudeSessionId: 'dsh:shared' });
  const addVersion = db.prepare(`INSERT INTO cowork_message_versions
    (id, session_id, fork_key, ordinal, active, head_message_id, snapshot_json)
    VALUES (?, 'deleted', 'fork', 0, 0, 'head', ?)`);
  for (const id of ['previous', 'shared']) addVersion.run(id, JSON.stringify({ storedSessionId: 'dsh:' + id }));
  const receipts = new LocalDshSessionDeletions(db);
  expect(() => store.runSessionTransaction(() => {
    store.deleteSession('deleted');
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(receipts.has('target')).toBe(false);

  store.deleteSession('deleted');
  await receipts.cleanFiles(async () => ({ skipped: true }));
  const restarted = new LocalDshSessionDeletions(db);
  const removed: string[] = [];
  const remove = async (id: string) => { removed.push(id); return {}; };
  await Promise.all([restarted.cleanFiles(remove), restarted.cleanFiles(remove)]);
  await restarted.cleanFiles(remove);
  expect(removed.sort()).toEqual(['previous', 'target']);
  expect(restarted.has('target')).toBe(true);
  expect(restarted.has('shared')).toBe(false);
  expect(store.getSession('retained')?.claudeSessionId).toBe('dsh:shared');
});

test('keeps case-alias history owned by another session and retries a locked history file', async () => {
  for (const id of ['deleted', 'retained', 'archived', 'locked']) insertSession(id);
  store.updateSession('deleted', { claudeSessionId: 'dsh:session-ABC' });
  store.updateSession('retained', { claudeSessionId: 'dsh:session-abc' });
  store.updateSession('locked', { claudeSessionId: 'dsh:session-locked' });
  store.updateSession('archived', { claudeSessionId: 'dsh:session-Version' });
  db.prepare(`INSERT INTO cowork_message_versions
    (id, session_id, fork_key, ordinal, active, head_message_id, snapshot_json)
    VALUES ('old', 'retained', 'fork', 0, 0, 'head', ?)`).run(JSON.stringify({ storedSessionId: 'dsh:session-version' }));
  store.deleteSessions(['deleted', 'archived', 'locked']);
  const receipts = new LocalDshSessionDeletions(db);
  const remove = vi.fn(async (_id: string): Promise<Record<string, unknown>> => ({}));
  remove.mockRejectedValueOnce(Object.assign(new Error('File is in use'), { code: 'EBUSY' }));
  await receipts.cleanFiles(remove);
  expect(remove.mock.calls).toEqual([['session-locked']]);
  expect(receipts.has('session-ABC')).toBe(true);
  expect(receipts.has('session-abc')).toBe(false);

  const restarted = new LocalDshSessionDeletions(db);
  await restarted.cleanFiles(remove);
  await restarted.cleanFiles(remove);
  expect(remove.mock.calls).toEqual([['session-locked'], ['session-locked']]);
  expect(store.getSession('retained')?.claudeSessionId).toBe('dsh:session-abc');
});

test('agent transaction preserves deleted artifact IDs after commit', () => {
  store.createAgent({ id: 'projection-agent', name: 'Agent' });
  insertSession('agent-session', 'projection-agent');
  db.prepare('INSERT INTO library_artifact_sessions (artifact_id, session_id) VALUES (?, ?)').run('agent-file', 'agent-session');
  const listener = vi.fn(changes => {
    expect(db.inTransaction).toBe(false);
    expect(store.getSession('agent-session')).toBeNull();
    expect(store.getAgent('projection-agent')).toBeNull();
    return changes;
  });
  store.onSessionProjectionChanges(listener);
  expect(store.deleteAgent('projection-agent')).toBe(true);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener.mock.calls[0][0]).toEqual({
    changedSessionIds: [],
    deletedSessionIds: ['agent-session'],
    affectedArtifactIds: ['agent-file'],
  });
});


test('binding lookup reads only the current stored ID, including a clear or deletion', () => {
  const id = 'binding';
  const write = db.prepare('UPDATE cowork_sessions SET claude_session_id = ? WHERE id = ?');
  insertSession(id);
  expect(store.getClaudeSessionId(id)).toBeNull();
  write.run('dsh:first', id);
  expect(store.getClaudeSessionId(id)).toBe('dsh:first');
  write.run('dsh:second', id);
  expect(store.getClaudeSessionId(id)).toBe('dsh:second');
  write.run(null, id);
  expect(store.getClaudeSessionId(id)).toBeNull();
  write.run('dsh:third', id);
  db.prepare('DELETE FROM cowork_sessions WHERE id = ?').run(id);
  expect(store.getClaudeSessionId(id)).toBeNull();
});

test('sidebar lookup rebinds the actor and rechecks ownership and visibility on every read', () => {
  const id = 'sidebar';
  const owner = { userId: 'a', scopeKey: 'personal' };
  insertSession(id);
  expect(store.getVisibleSidebarSession(id, null)?.id).toBe(id);
  store.remote.transaction(() => store.remote.assignNew(id, owner, 'local_create'));
  expect(store.getVisibleSidebarSession(id, null)).toBeNull();
  expect(store.getVisibleSidebarSession(id, owner)?.id).toBe(id);
  expect(store.getVisibleSidebarSession(id, { ...owner, userId: 'b' })).toBeNull();
  expect(store.getVisibleSidebarSession(id, { ...owner, scopeKey: 'other' })).toBeNull();
  store.remote.transaction(() => {
    db.prepare("UPDATE cowork_sessions SET scheduled_task_id = 'clock' WHERE id = ?").run(id);
    expect(store.getVisibleSidebarSession(id, owner)).toBeNull();
    db.prepare("UPDATE cowork_sessions SET pinned = 1, title = 'renamed' WHERE id = ?").run(id);
  });
  expect(store.getVisibleSidebarSession(id, owner)?.title).toBe('renamed');
  // An out-of-band edit quarantines the session even for the previous owner.
  db.prepare("UPDATE cowork_sessions SET title = 'external' WHERE id = ?").run(id);
  expect(store.getVisibleSidebarSession(id, owner)).toBeNull();
});

test('session visibility is applied before pagination, counts, search and recent directories', () => {
  const owner = { userId: 'a', scopeKey: 'personal' };
  insertSession('anonymous', 'main', 'query anonymous', 1);
  insertSession('mine', 'main', 'query mine', 2);
  insertSession('other', 'main', 'query other', 3);
  insertSession('quarantined', 'main', 'query quarantine', 4);
  store.remote.transaction(() => {
    store.remote.assignNew('mine', owner, 'local_create');
    store.remote.assignNew('other', { userId: 'b', scopeKey: 'personal' }, 'local_create');
    store.remote.assignNew('quarantined', owner, 'local_create');
  });
  db.prepare("UPDATE cowork_session_ownership SET ownership_status='quarantined' WHERE session_id='quarantined'").run();
  expect(store.countSessions(undefined, owner)).toBe(2);
  expect(store.countSessions(undefined, null)).toBe(1);
  expect(store.countSessions()).toBe(4);
  expect(store.listSessions(1, 0, undefined, owner).map(row => row.id)).toEqual(['mine']);
  expect(store.listSessions(1, 1, undefined, owner).map(row => row.id)).toEqual(['anonymous']);
  expect(store.countSearchSessions({ query: 'query' }, owner)).toBe(2);
  expect(store.searchSessions({ query: 'query', limit: 1 }, owner).map(row => row.id)).toEqual(['mine']);
  store.remote.transaction(() => {
    for (const id of ['anonymous', 'mine', 'other', 'quarantined']) {
      insertMessage(`${id}-message`, id, 'user', `query ${id}`, null, 1, 100);
    }
  });
  expect(store.searchSessionContent({ query: 'query', limit: 1 }, owner).map(row => row.session.id)).toEqual(['mine']);
  expect(store.searchSessionContent({ query: 'query' }, null).map(row => row.session.id)).toEqual(['anonymous']);
  expect(store.searchSessionContent({ query: 'query' }, { userId: 'a', scopeKey: 'enterprise:42' }).map(row => row.session.id)).toEqual(['anonymous']);
  expect(store.listFilteredSessions({ statuses: ['idle'], limit: 1 }, owner).map(row => row.id)).toEqual(['mine']);
  expect(store.listFilteredSessions({ sessionIds: ['mine', 'other', 'quarantined'] }, owner).map(row => row.id)).toEqual(['mine']);
  expect(store.listFilteredSessions({}, null).map(row => row.id)).toEqual(['anonymous']);
  store.remote.transaction(() => {
    db.prepare("UPDATE cowork_sessions SET cwd='/mine' WHERE id='mine'").run();
    db.prepare("UPDATE cowork_sessions SET cwd='/private' WHERE id='other'").run();
  });
  expect(store.listRecentCwds(8, owner)).toEqual(['/mine', '/tmp']);
  expect(store.canReadSession('quarantined', owner)).toBe(false);
});

test('sidebar hides historical self-spawns while preserving expert work, forks and direct access', () => {
  const parent = store.createSession('parent', '/tmp', '', 'local', [], 'main');
  const self = store.createSession('child self', '/tmp', '', 'local', [], 'main');
  const expert = store.createSession('child expert', '/tmp', '', 'local', [], 'writer');
  const fork = store.createSession('child fork', '/tmp', '', 'local', [], 'main');
  for (const child of [self, expert, fork]) {
    db.prepare('UPDATE cowork_sessions SET parent_session_id = ? WHERE id = ?').run(parent.id, child.id);
  }
  for (const child of [self, expert]) {
    db.prepare('INSERT INTO subagent_runs VALUES (?, ?, ?)').run(child.id, parent.id, child.id);
  }
  expect(store.listSessions(100).map(session => session.id)).toEqual(expect.arrayContaining([parent.id, expert.id, fork.id]));
  expect(store.listSessions(100).map(session => session.id)).not.toContain(self.id);
  expect(store.countSessions()).toBe(3);
  expect(store.countSessions('main')).toBe(2);
  expect(store.searchSessions({ query: 'child' }).map(session => session.id)).not.toContain(self.id);
  expect(store.searchSessions({ query: 'child', agentId: 'main' }).map(session => session.id)).toEqual([fork.id]);
  expect(store.countSearchSessions({ query: 'child' })).toBe(2);
  expect(store.countSearchSessions({ query: 'child', agentId: 'main' })).toBe(1);
  expect(store.getSession(self.id)?.id).toBe(self.id);

  const owner = { userId: 'a', scopeKey: 'personal' };
  store.remote.transaction(() => {
    for (const session of [parent, self, expert]) {
      store.remote.assignNew(session.id, owner, 'local_create');
    }
    store.remote.assignNew(fork.id, { userId: 'b', scopeKey: 'personal' }, 'local_create');
  });
  expect(store.countSessions(undefined, owner)).toBe(2);
  expect(store.countSessions('main', owner)).toBe(1);
  expect(store.countSessions(undefined, null)).toBe(0);
  expect(store.searchSessions({ query: 'child', limit: 1 }, owner).map(session => session.id)).toEqual([expert.id]);
  expect(store.countSearchSessions({ query: 'child' }, owner)).toBe(1);
  expect(store.canReadSession(self.id, owner)).toBe(true);
  expect(store.canReadSession(fork.id, owner)).toBe(false);
});


test('final-message telemetry observes the committed outer transaction and drops rolled-back writes', async () => {
  const owner = { userId: 'telemetry-owner', scopeKey: 'personal' }; store.remoteCreationOwner = () => owner;
  const session = store.createSession('private title', '/tmp', '', 'local', [], 'main', '', { owner });
  const uploaded: string[] = [];
  const reporter = configureRemoteTelemetry({ context: { epoch: 'test', enabled: true, appVersion: '1', installationId: 'installation',
    environment: 'test', remoteOwnerId: owner.userId, ownerScopeId: owner.scopeKey },
    autoStart: false, fetch: async url => { uploaded.push(url); return { ok: true, status: 200 }; } })!;
  try {
    expect(() => store.runSessionTransaction(() => {
      store.addMessage(session.id, { type: 'assistant', content: 'private answer', metadata: { isFinal: true } });
      expect(reporter.snapshot().queued).toBe(0); throw new Error('rollback');
    })).toThrow('rollback');
    expect(reporter.snapshot().queued).toBe(0);
    store.addMessage(session.id, { type: 'assistant', content: 'private answer', metadata: { isFinal: true } });
    expect(reporter.snapshot().queued).toBe(1); await reporter.pump();
    expect(new URL(uploaded[0]).searchParams.get('event_name')).toBe('desktop.message.final_persisted');
    expect(uploaded[0]).not.toContain('private');
  } finally { await shutdownRemoteTelemetry(); }
});


test.each(['zh', 'en'] as const)('retains a local admission failure atomically in %s without creating a run', language => {
  setLanguage(language);
  try {
    const owner = { userId: 'owner', scopeKey: 'personal' };
    const session = store.createSession('Task', '/work', '', 'local', [], 'main', '', { owner });
    const assertCurrent = vi.fn();
    const input = { content: 'Original input', metadata: { skillIds: ['skill'] }, timestamp: session.createdAt };
    const retained = store.recordLocalStartFailure(session.id, owner, input, assertCurrent);
    expect(assertCurrent).toHaveBeenCalledOnce();
    expect(retained?.status).toBe('error');
    expect(retained?.messages.map(message => [message.type, message.content])).toEqual([
      ['user', input.content], ['system', t('coworkSessionAdmissionFailed')],
    ]);
    expect(retained?.messages[0].metadata?.skillIds).toEqual(['skill']);
    expect(retained?.messages[0].timestamp).toBe(input.timestamp);
    expect(retained?.messages.every(message => !message.metadata?.remoteRunId)).toBe(true);
    expect(store.remote.run(session.id)).toBeNull();
    expect(store.recordLocalStartFailure(session.id, owner, input, assertCurrent)).toBeNull();
    expect(store.countSessionMessages(session.id)).toBe(2);
  } finally { setLanguage('zh'); }
});

test.each(['message', 'run', 'running', 'deleted'] as const)('does not retain a failure over existing %s state', existing => {
  const session = store.createSession('Task', '/work');
  if (existing === 'message') store.addMessage(session.id, { type: 'user', content: 'Existing input' });
  if (existing === 'run') store.remote.beginRun(session.id);
  if (existing === 'running') store.updateSession(session.id, { status: 'running' });
  if (existing === 'deleted') store.deleteSession(session.id);
  const before = store.getSession(session.id);
  expect(store.recordLocalStartFailure(session.id, null, { content: 'Rejected input', timestamp: 1 }, () => {})).toBeNull();
  expect(store.getSession(session.id)).toEqual(before);
});

test.each(['account', 'owner', 'deletion'] as const)('rejects a changed %s before saving a failed input', change => {
  const owner = { userId: 'owner', scopeKey: 'personal' };
  const session = store.createSession('Task', '/work', '', 'local', [], 'main', '', { owner });
  if (change === 'deletion') store.remote.put(`${RemoteDeletion.Closed}${session.id}`, true);
  const actor = change === 'owner' ? { userId: 'other', scopeKey: 'personal' } : owner;
  expect(() => store.recordLocalStartFailure(session.id, actor, { content: 'Private input', timestamp: 1 }, () => {
    if (change === 'account') throw new Error('Account epoch changed');
  })).toThrow();
  expect(store.countSessionMessages(session.id)).toBe(0);
  expect(store.getSession(session.id)?.status).toBe('idle');
});

test('rolls back the user message when persisting the fixed failure message fails', () => {
  const session = store.createSession('Task', '/work');
  const add = store.addMessage.bind(store);
  const spy = vi.spyOn(store, 'addMessage').mockImplementation((...args) => {
    if (args[1].type === 'system') throw new Error('Storage unavailable');
    return add(...args);
  });
  try {
    expect(() => store.recordLocalStartFailure(session.id, null, { content: 'Private input', timestamp: 1 }, () => {}))
      .toThrow('Storage unavailable');
    expect(store.countSessionMessages(session.id)).toBe(0);
    expect(store.getSession(session.id)?.status).toBe('idle');
  } finally { spy.mockRestore(); }
});


test.each([ModelPresetId.Balanced, ModelPresetId.Ultimate])('mobile messages retain the frozen tier in desktop and phone labels: %s', modelPresetId => {
  const sid = 'mobile-preset-message'; insertSession(sid);
  const binding = vi.spyOn(store.remote, 'messageRunBinding').mockReturnValue({ runId: 'mobile-run', commandId: 'mobile-command' });
  try {
    store.remote.put('inputRun:mobile-run', { modelPresetId });
    const user = store.addMessage(sid, { type: 'user', content: 'weather' });
    const reply = store.addMessage(sid, { type: 'assistant', content: '', metadata: { model: 'yd-fast', isStreaming: true } });
    expect(user.metadata?.modelPresetId).toBe(modelPresetId);
    expect(reply.metadata?.modelPresetId).toBe(modelPresetId);
    // Later session changes must not relabel this run's reply.
    db.prepare('UPDATE cowork_sessions SET model_preset_id=?, model_override=? WHERE id=?')
      .run(ModelPresetId.Ultimate, 'provider/later-model', sid);
    store.updateMessage(sid, reply.id, { content: 'sunny', metadata: {
      resolvedModelId: 'provider/deepseek-flash-YoudaoInner', isStreaming: false, isFinal: true,
      modelPresetId: modelPresetId === ModelPresetId.Balanced ? ModelPresetId.Ultimate : ModelPresetId.Balanced,
    } });
    const updated = store.getMessage(sid, reply.id)!;
    expect(updated.metadata?.modelPresetId).toBe(modelPresetId);
    const expected = `${modelPresetId === ModelPresetId.Balanced ? '快速' : '旗舰'}（deepseek-flash）`;
    expect(getMessageModelLabel(updated.metadata, id => id === ModelPresetId.Balanced ? '快速' : '旗舰')).toBe(expected);
    expect(replyInputModel('assistant', updated.metadata ?? {}, { displayName: 'old' },
      { balanced: '快速', ultimate: '旗舰' })).toMatchObject({ displayName: expected });
    store.updateMessage(sid, reply.id, { metadata: { resolvedModelId: 'provider/later-model' } });
    expect(store.getMessage(sid, reply.id)?.metadata?.resolvedModelId).toBe('provider/deepseek-flash-YoudaoInner');
    const tool = store.addMessage(sid, { type: 'tool_result', content: 'result' });
    expect(tool.metadata?.modelPresetId).toBeUndefined();
  } finally { binding.mockRestore(); }
});


test.each([undefined, 'yd-fast', 'desktop-model'])('desktop model provenance remains immutable: %s', resolvedModelId => {
  const sid = 'desktop-provenance'; insertSession(sid);
  insertMessage('desktop-reply', sid, 'assistant', 'partial', JSON.stringify({
    modelPresetId: ModelPresetId.Balanced, resolvedModelId,
  }), 1);
  store.updateMessage(sid, 'desktop-reply', { metadata: {
    modelPresetId: ModelPresetId.Ultimate, resolvedModelId: 'replacement', isFinal: true,
  } });
  expect(store.getMessage(sid, 'desktop-reply')?.metadata).toMatchObject({ modelPresetId: ModelPresetId.Balanced });
  expect(store.getMessage(sid, 'desktop-reply')?.metadata?.resolvedModelId).toBe(resolvedModelId);
});

test('desktop sends retain their own preset after a mobile run', () => {
  const sid = 'desktop-after-mobile'; insertSession(sid);
  store.remote.beginRun(sid, 'earlier-mobile', 'mobile-command');
  store.remote.put('inputRun:earlier-mobile', { modelPresetId: ModelPresetId.Balanced });
  store.remote.updateRun(sid, 'succeeded');
  store.remote.beginRun(sid, 'next-desktop');
  db.prepare('UPDATE cowork_sessions SET model_preset_id=?, model_override=? WHERE id=?')
    .run(ModelPresetId.Ultimate, 'provider/desktop-model', sid);
  const reply = store.addMessage(sid, { type: 'assistant', content: 'reply' });
  expect(reply.metadata).toMatchObject({ modelPresetId: ModelPresetId.Ultimate, resolvedModelId: 'desktop-model', remoteRunId: 'next-desktop' });
});

test('an explicit mobile non-preset selection does not inherit the desktop session tier', () => {
  const sid = 'mobile-custom-model'; insertSession(sid);
  store.remote.beginRun(sid, 'custom-run', 'command');
  store.remote.put('inputRun:custom-run', { modelPresetId: null });
  db.prepare('UPDATE cowork_sessions SET model_preset_id=?, model_override=? WHERE id=?')
    .run(ModelPresetId.Balanced, 'provider/actual', sid);
  const reply = store.addMessage(sid, { type: 'assistant', content: 'reply', metadata: { model: 'provider/actual' } });
  expect(reply.metadata?.modelPresetId).toBeUndefined();
  expect(getMessageModelLabel(reply.metadata, () => '快速')).toBe('actual');
});

test('agent CRUD persists subagentCollaborationMode and defaults new agents to all', () => {
  const defaultAgent = store.createAgent({ id: 'translator', name: '翻译专家' });
  expect(defaultAgent.subagentCollaborationMode).toBe(SubagentCollaborationMode.All);
  expect(defaultAgent.subagentAllowAgentIds).toEqual([]);

  const restricted = store.createAgent({
    id: 'blog-publisher',
    name: '博客自动发布',
    subagentCollaborationMode: SubagentCollaborationMode.Allowlist,
    subagentAllowAgentIds: ['translator'],
  });
  expect(restricted.subagentCollaborationMode).toBe(SubagentCollaborationMode.Allowlist);
  expect(restricted.subagentAllowAgentIds).toEqual(['translator']);

  const updated = store.updateAgent('blog-publisher', {
    subagentCollaborationMode: SubagentCollaborationMode.Disabled,
  });
  expect(updated?.subagentCollaborationMode).toBe(SubagentCollaborationMode.Disabled);
  expect(updated?.subagentAllowAgentIds).toEqual(['translator']);
});

test('persists per-session permissionPreset independently, copies on fork, and survives reload', () => {
  const sessionA = store.createSession('Session A', '/tmp/a', '', 'local', [], 'main', '', {
    permissionPreset: DshPermissionPreset.FullAccess,
  });
  const sessionB = store.createSession('Session B', '/tmp/b', '', 'local', [], 'main');

  expect(sessionA.permissionPreset).toBe(DshPermissionPreset.FullAccess);
  expect(sessionB.permissionPreset).toBeNull();

  store.updateSession(sessionB.id, { permissionPreset: DshPermissionPreset.ReadOnly });

  // Reload store on same DB and confirm both sessions keep isolated persisted presets.
  const reloaded = new CoworkStore(db);
  expect(reloaded.getSession(sessionA.id)?.permissionPreset).toBe(DshPermissionPreset.FullAccess);
  expect(reloaded.getSession(sessionB.id)?.permissionPreset).toBe(DshPermissionPreset.ReadOnly);

  // Forking a session preserves its explicit permission preset.
  const forked = reloaded.forkSession({ sourceSessionId: sessionA.id, title: 'Forked A' });
  expect(forked.permissionPreset).toBe(DshPermissionPreset.FullAccess);

  // Clearing back to null falls back to default preset inheritance.
  reloaded.updateSession(sessionA.id, { permissionPreset: null });
  expect(reloaded.getSession(sessionA.id)?.permissionPreset).toBeNull();
  expect(reloaded.getSession(sessionB.id)?.permissionPreset).toBe(DshPermissionPreset.ReadOnly);
});

test('getSession populates imPlatform from im_session_mappings and returns null for desktop chats', () => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS im_session_mappings (
      im_conversation_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      cowork_session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'main',
      created_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      PRIMARY KEY (im_conversation_id, platform, agent_id)
    )
  `);
  const desktop = store.createSession('Desktop chat', '/tmp/desktop', '', 'local', [], 'main');
  const imSession = store.createSession('[飞书] Alice', '/tmp/im', '', 'local', [], 'main');
  db.prepare(
    'INSERT INTO im_session_mappings (im_conversation_id, platform, cowork_session_id, agent_id, created_at, last_active_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('feishu:dm:ou_1', 'feishu', imSession.id, 'main', 1000, 2000);

  expect(desktop.imPlatform).toBeNull();
  expect(store.getSession(desktop.id)?.imPlatform).toBeNull();
  expect(store.getSession(imSession.id)?.imPlatform).toBe('feishu');
  expect(store.getSession(desktop.id)?.userQuestionsDisabled).toBe(false);
  expect(store.getSession(imSession.id)?.userQuestionsDisabled).toBe(true);

  db.prepare('UPDATE im_session_mappings SET platform = ? WHERE cowork_session_id = ?').run('feishu:bot-2', imSession.id);
  expect(store.getSession(imSession.id)?.userQuestionsDisabled).toBe(true);
});

test('sessions and forks created while cloud sync is off retain local owner isolation without remote_sync rows', () => {
  const ownerA = { userId: 'u-a', scopeKey: 'personal' };
  const ownerB = { userId: 'u-b', scopeKey: 'personal' };
  let cloudSyncOn = false;
  store.remoteCloudSyncEnabled = () => cloudSyncOn;

  const localSession = store.createSession('Local Task', '/tmp/local', '', 'local', [], 'main', '', {
    owner: ownerA,
  });
  expect(store.remote.owner(localSession.id)).toEqual(ownerA);
  expect(store.remote.sync(localSession.id)).toBeNull();
  expect(store.remote.isLocalOnlyOwned(localSession.id, ownerA)).toBe(true);
  expect(store.remote.isLocalOnlyOwned(localSession.id, ownerB)).toBe(false);
  expect(() => store.remote.assertActor(localSession.id, ownerA)).not.toThrow();
  expect(() => store.remote.assertActor(localSession.id, ownerB)).toThrow();
  expect(() => store.remote.assertActor(localSession.id, null)).toThrow();
  expect(store.listSessions(50, 0, undefined, ownerA).map(s => s.id)).toContain(localSession.id);
  expect(store.listSessions(50, 0, undefined, ownerB).map(s => s.id)).not.toContain(localSession.id);
  expect(
    db.prepare("SELECT 1 FROM remote_publication_origins WHERE kind='session' AND local_id=?").get(localSession.id),
  ).toBeUndefined();

  // Adding messages while local-only must not create a remote_sync row or mark it for cloud upload.
  store.addMessage(localSession.id, { type: 'user', content: 'hello local' });
  expect(store.remote.sync(localSession.id)).toBeNull();

  // Forking a local-only session keeps the fork local-only even after cloud sync is turned back on.
  cloudSyncOn = true;
  const forkOfLocal = store.forkSession({ sourceSessionId: localSession.id, title: 'Fork of Local' });
  expect(store.remote.owner(forkOfLocal.id)).toEqual(ownerA);
  expect(store.remote.sync(forkOfLocal.id)).toBeNull();
  expect(store.remote.isLocalOnlyOwned(forkOfLocal.id, ownerA)).toBe(true);

  // Turning cloud sync on does not silently attach remote_sync to tasks created while off,
  // while newly created tasks DO receive remote_sync rows.
  expect(store.remote.sync(localSession.id)).toBeNull();
  const syncedSession = store.createSession('Synced Task', '/tmp/synced', '', 'local', [], 'main', '', {
    owner: ownerA,
  });
  expect(store.remote.owner(syncedSession.id)).toEqual(ownerA);
  expect(store.remote.sync(syncedSession.id)).not.toBeNull();
  expect(store.remote.isLocalOnlyOwned(syncedSession.id, ownerA)).toBe(false);

  // Forking a synced session while cloud sync is off keeps the fork local-only.
  cloudSyncOn = false;
  const forkWhileOff = store.forkSession({ sourceSessionId: syncedSession.id, title: 'Fork While Off' });
  expect(store.remote.owner(forkWhileOff.id)).toEqual(ownerA);
  expect(store.remote.sync(forkWhileOff.id)).toBeNull();
  expect(store.remote.isLocalOnlyOwned(forkWhileOff.id, ownerA)).toBe(true);

  // Explicit syncEnabled: true override (e.g. mobile-initiated create_session) still creates remote_sync.
  const explicitSynced = store.createSession('Mobile Task', '/tmp/mobile', '', 'local', [], 'main', '', {
    owner: ownerA,
    syncEnabled: true,
  });
  expect(store.remote.sync(explicitSynced.id)).not.toBeNull();
});

test('deleteSession snapshots active, bound, and archived DSH session IDs into local_dsh_session_deletions and clears local bindings without duplicating into excluded sessions', () => {
  const session = store.createSession('To Delete', '/work');
  store.updateSession(session.id, { claudeSessionId: 'dsh:sess-del-active' });
  db.exec(`
    CREATE TABLE IF NOT EXISTS local_dsh_session_bindings (
      cowork_session_id TEXT PRIMARY KEY,
      dsh_session_id TEXT NOT NULL UNIQUE,
      synced_seq INTEGER NOT NULL DEFAULT -1,
      title_seq INTEGER NOT NULL DEFAULT -1,
      origin TEXT NOT NULL DEFAULT 'desktop',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS local_dsh_excluded_sessions (
      dsh_session_id TEXT PRIMARY KEY,
      cowork_session_id TEXT,
      reason TEXT NOT NULL,
      needs_file_cleanup INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
  `);
  db.prepare(
    'INSERT INTO local_dsh_session_bindings (cowork_session_id, dsh_session_id, synced_seq, origin, updated_at) VALUES (?, ?, 3, ?, ?)',
  ).run(session.id, 'sess-del-bound', 'desktop', 1000);
  db.prepare(
    `INSERT INTO cowork_message_versions (id, session_id, fork_key, ordinal, active, head_message_id, leaf_entry_id, snapshot_json)
     VALUES (?, ?, ?, 1, 0, 'm-old', NULL, ?)`,
  ).run('ver-del-1', session.id, 'fk-1', JSON.stringify({ storedSessionId: 'dsh:sess-del-archived', messages: [] }));

  store.deleteSession(session.id);

  const deletionRows = db
    .prepare(
      `SELECT dsh_session_id, files_pending
       FROM local_dsh_session_deletions
       ORDER BY dsh_session_id`,
    )
    .all() as Array<{ dsh_session_id: string; files_pending: number }>;
  expect(deletionRows).toEqual([
    { dsh_session_id: 'sess-del-active', files_pending: 1 },
    { dsh_session_id: 'sess-del-archived', files_pending: 1 },
    { dsh_session_id: 'sess-del-bound', files_pending: 1 },
  ]);
  expect(db.prepare('SELECT 1 FROM local_dsh_session_bindings WHERE cowork_session_id = ?').get(session.id)).toBeUndefined();
  expect(db.prepare('SELECT 1 FROM local_dsh_excluded_sessions').get()).toBeUndefined();
});

test('reconcileStaleTurnUsages settles stopped partial snapshots and clears zero-billing failed placeholders idempotently', () => {
  const sid = 'reconcile-stale-usage';
  insertSession(sid);
  const tracePartial = 'a'.repeat(32);
  const traceFailed = 'b'.repeat(32);
  const traceGenuineFailed = 'c'.repeat(32);

  insertMessage('msg-partial', sid, 'user', 'stopped prompt', JSON.stringify({
    llmTrace: { traceId: tracePartial, startedAt: 1_000 },
    turnOutcome: 'stopped',
    turnUsage: {
      traceId: tracePartial,
      status: 'partial',
      billingScope: 'personal',
      requestCount: 23,
      failedRequestCount: 0,
      models: ['deepseek-flash'],
      creditsUsed: 51.428536,
      displayCreditsUsed: 51.42,
      uncachedInputTokens: 100,
      cacheReadTokens: 200,
      cacheWriteTokens: 0,
      inputTokens: 300,
      outputTokens: 50,
      totalTokens: 350,
      observedCompletedRequests: 23,
      observedRequests: 24,
      updatedAt: 10_000,
    },
  }), 1);

  insertMessage('msg-failed-empty', sid, 'user', 'scheduled prompt', JSON.stringify({
    llmTrace: { traceId: traceFailed, startedAt: 2_000 },
    turnOutcome: 'failed',
    turnUsage: {
      traceId: traceFailed,
      status: 'failed',
      requestCount: 0,
      failedRequestCount: 0,
      models: [],
      creditsUsed: 0,
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      observedCompletedRequests: 0,
      updatedAt: 20_000,
    },
  }), 2);

  insertMessage('msg-failed-real', sid, 'user', 'real prompt', JSON.stringify({
    llmTrace: { traceId: traceGenuineFailed, startedAt: 3_000 },
    turnOutcome: 'completed',
    turnUsage: {
      traceId: traceGenuineFailed,
      status: 'failed',
      requestCount: 0,
      failedRequestCount: 0,
      models: [],
      creditsUsed: 0,
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      observedCompletedRequests: 2,
      updatedAt: 30_000,
    },
  }), 3);

  expect(store.reconcileStaleTurnUsages(200_000)).toEqual({ settled: 1, cleared: 1 });
  expect(store.getMessage(sid, 'msg-partial')?.metadata?.turnUsage).toMatchObject({
    status: 'settled',
    requestCount: 23,
    displayCreditsUsed: 51.42,
  });
  expect(store.getMessage(sid, 'msg-failed-empty')?.metadata?.turnUsage).toBeUndefined();
  expect(store.getMessage(sid, 'msg-failed-empty')?.metadata?.llmTrace).toMatchObject({ traceId: traceFailed });
  expect(store.getMessage(sid, 'msg-failed-real')?.metadata?.turnUsage).toMatchObject({
    status: 'failed',
    observedCompletedRequests: 2,
  });

  // Second run is a clean no-op.
  expect(store.reconcileStaleTurnUsages(200_000)).toEqual({ settled: 0, cleared: 0 });
});

test('finalizeStreamingMessages clears isStreaming only on target session assistant rows while preserving content and metadata', () => {
  const sidA = 'finalize-stream-a';
  const sidB = 'finalize-stream-b';
  insertSession(sidA);
  insertSession(sidB);

  insertMessage('a-user', sidA, 'user', 'hello', JSON.stringify({ requestId: 'req-1' }), 1);
  insertMessage('a-partial', sidA, 'assistant', 'Partial reply before host stop', JSON.stringify({
    isStreaming: true,
    remoteRunId: 'run-a',
  }), 2);
  insertMessage('a-thinking', sidA, 'assistant', 'Thought process', JSON.stringify({
    isThinking: true,
    isStreaming: true,
  }), 3);
  insertMessage('a-done', sidA, 'assistant', 'Already committed', JSON.stringify({
    isStreaming: false,
    seq: 9,
  }), 4);
  insertMessage('b-partial', sidB, 'assistant', 'Other session streaming', JSON.stringify({
    isStreaming: true,
  }), 1);

  const finalized = store.finalizeStreamingMessages(sidA);
  expect(finalized.map(m => m.id)).toEqual(['a-partial', 'a-thinking']);
  expect(store.getMessage(sidA, 'a-partial')).toMatchObject({
    content: 'Partial reply before host stop',
    metadata: expect.objectContaining({ isStreaming: false, remoteRunId: 'run-a' }),
  });
  expect(store.getMessage(sidA, 'a-thinking')).toMatchObject({
    content: 'Thought process',
    metadata: expect.objectContaining({ isThinking: true, isStreaming: false }),
  });
  expect(store.getMessage(sidA, 'a-done')?.metadata).toMatchObject({ isStreaming: false, seq: 9 });
  expect(store.getMessage(sidB, 'b-partial')?.metadata).toMatchObject({ isStreaming: true });

  // Second call is an empty no-op.
  expect(store.finalizeStreamingMessages(sidA)).toEqual([]);
});
