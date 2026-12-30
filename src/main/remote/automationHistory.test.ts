import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { TaskStatus } from '../../scheduledTask/constants';
import { HistoryKind } from '../../shared/remote/automationHistory';
import { RemoteDeletion } from '../../shared/remote/deletions';
import { AutomationHistory } from './automationHistory';
import { type HistoryContext, shareText } from './automationHistoryContent';
import { historyTable, recordImHistoryTurn } from './automationHistoryLedger';
import { cloudSyncExcludedSessionSql, isCloudSyncExcludedSession, shouldSuppressRemoteUpload } from './remoteCloudSyncPolicy';
import { disableRemoteBeforeInitialization } from './remoteDisableIntent';
import { RemoteNetworkLane, remoteNetworkRequestLane } from './remoteNetworkProtocol';
import { RemoteStore } from './remoteStore';

vi.mock('electron', () => ({ app: { getAppPath: () => '/mock' } }));
const databases: Database.Database[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of databases.splice(0)) db.close();
});

const owner = { userId: '7', scopeKey: 'personal' };
const route = 'https://test.example';
const baseNow = Date.parse('2026-11-16T08:30:00.000Z');
const day = 86_400_000;
type Packet = {
  id: string;
  sourceId: string;
  revision: string;
  digest: string;
  body?: string;
  verify?: boolean;
  deleted?: boolean;
  fence?: boolean;
  generation: string;
};

function fixture(anonymous = false) {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,scheduled_task_id TEXT,parent_session_id TEXT,agent_id TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
    CREATE TABLE remote_sync_targets(target_id TEXT PRIMARY KEY,sync_target_json TEXT);
    CREATE TABLE lobster_scheduled_tasks(id TEXT PRIMARY KEY,name TEXT,agent_id TEXT,session_key TEXT,delivery_json TEXT);
    CREATE TABLE lobster_scheduled_task_runs(id TEXT PRIMARY KEY,task_id TEXT REFERENCES lobster_scheduled_tasks(id) ON DELETE CASCADE,
      session_id TEXT,status TEXT,started_at TEXT,finished_at TEXT,summary TEXT,delivery_error TEXT,delivery_status TEXT);
    CREATE TABLE im_session_mappings(im_conversation_id TEXT,platform TEXT,agent_id TEXT,cowork_session_id TEXT);
    INSERT INTO lobster_scheduled_tasks VALUES('daily','Daily','main',NULL,'{"mode":"none"}');
    INSERT INTO cowork_sessions VALUES('s','Daily','daily',NULL,'main'),('i','Private',NULL,NULL,'main');
    INSERT INTO im_session_mappings VALUES('private-route','bot:one','main','i');`);
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  db.prepare('INSERT INTO remote_sync_targets VALUES(?,?)').run('space', JSON.stringify({ version: 1, dataSpaceId: 'test', dataGeneration: '1' }));
  store.publicationOrigins.setRouteProvider(() => route);
  store.publicationOrigins.setCurrentTargetProvider(() => ({ owner, route, dataSpaceId: 'test' }));
  const actor = anonymous ? null : owner;
  for (const [id, source] of [['s', 'cron:daily'], ['i', 'im:bot:one']]) {
    store.bindSource(source, actor);
    store.transaction(() => store.assignNew(id, actor, 'bound_automation', undefined, source, false));
  }
  const ctx: HistoryContext = {
    owner,
    deviceId: 'desk',
    targetId: 'space',
    epoch: 1,
    connection: 'active',
    route,
    writable: true,
    allowed: () => true,
  };
  let active = true;
  const sent: Packet[] = [];
  const post = vi.fn(async (value: unknown) => {
    const { items } = value as { items: Packet[] };
    sent.push(...items);
    return {
      receipts: items.map(item => ({
        id: item.fence ? item.sourceId : item.id,
        revision: item.fence ? item.generation : item.revision,
        digest: item.digest,
        verified: !!item.verify,
      })),
    };
  });
  const restart = () => new AutomationHistory(store, () => (active ? { ...ctx } : null), post);
  const history = restart();
  const addTask = (taskId: string, sessionId: string, deliveryJson = '{"mode":"none"}', bindOwner = actor) => {
    db.prepare('INSERT INTO lobster_scheduled_tasks VALUES(?,?,?,NULL,?)').run(taskId, taskId, 'main', deliveryJson);
    db.prepare('INSERT INTO cowork_sessions VALUES(?,?,?,NULL,?)').run(sessionId, taskId, taskId, 'main');
    store.bindSource(`cron:${taskId}`, bindOwner);
    store.transaction(() => store.assignNew(sessionId, bindOwner, 'bound_automation', undefined, `cron:${taskId}`, false));
  };
  const run = (id: string, time: number, session: string | null = 's', summary: string | null = id, taskId = 'daily') => {
    db.prepare('INSERT INTO lobster_scheduled_task_runs(id,task_id,session_id,status,started_at) VALUES(?,?,?,?,?)')
      .run(id, taskId, session, TaskStatus.Running, new Date(time).toISOString());
    db.prepare('UPDATE lobster_scheduled_task_runs SET status=?,finished_at=?,summary=? WHERE id=?')
      .run(TaskStatus.Success, new Date(time + 1000).toISOString(), summary, id);
  };
  const message = (session: string, id: string, type: string, content: string, position: number, metadata = {}, createdAt = baseNow + position) =>
    store.transaction(() => db.prepare('INSERT INTO cowork_messages VALUES(?,?,?,?,?,?,?)')
      .run(id, session, type, content, JSON.stringify(metadata), createdAt, position));
  const im = (started = Date.now() + 1000, chatId = 'private-route', group = false, sessionId = 'i', prefix = '') => {
    const user = { id: `${prefix}u`, type: 'user', content: 'question\n/Users/me/secret.txt\nQuoted Feishu messages (reference material): hidden' };
    const reply = { id: `${prefix}a`, type: 'assistant', content: '<think>private</think>answer' };
    message(sessionId, user.id, user.type, user.content, 1, {}, started);
    message(sessionId, `${prefix}tool`, 'tool_result', 'unshared', 2, {}, started);
    message(sessionId, reply.id, reply.type, reply.content, 3, {}, started);
    recordImHistoryTurn(db, { storedPlatform: 'bot:one', storedChatId: chatId, agentId: 'main' }, sessionId, group,
      started, ['question'], [user, reply], [8]);
  };
  const counts = () => db.prepare(`SELECT
    SUM(CASE WHEN accepted=0 AND deleted=0 THEN 1 ELSE 0 END) AS pending,
    SUM(CASE WHEN accepted=1 AND deleted=0 THEN 1 ELSE 0 END) AS accepted,
    SUM(CASE WHEN verified=1 AND deleted=0 THEN 1 ELSE 0 END) AS verified
    FROM automation_objects`).get() as { pending: number | null; accepted: number | null; verified: number | null };
  // One tick can yield after a single object when SQLite work uses up the time slice.
  const drain = async (count: number, publisher = history) => {
    for (let tick = 0; tick < count + 4 && sent.length < count; tick++) await publisher.publish();
    expect(sent).toHaveLength(count);
  };
  return { db, store, ctx, sent, post, restart, history, addTask, run, im, message, counts, drain, offline: () => { active = false; } };
}

describe('separate automation history', () => {
  test('only uploads records created after sync starts and never backfills pre-enable history', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    f.addTask('digest', 'sd', '{"mode":"announce","channel":"weixin"}');
    for (let i = 1; i <= 5; i++) f.run(`old-${i}`, baseNow - day * i);
    f.im(baseNow - 5000, 'private-route', false, 'i', 'old-');

    await f.history.publish();
    expect(f.sent).toEqual([]);
    expect(f.store.sync('s')).toBeFalsy();
    expect(shouldSuppressRemoteUpload(f.db, 's')).toBe(true);

    f.run('new-daily', baseNow + 1000);
    f.run('new-digest', baseNow + 2000, 'sd', 'digest-body', 'digest');
    f.im(baseNow + 3000, 'private-route', false, 'i', 'new-');
    await f.drain(6, f.restart());

    const bodies = f.sent.filter(item => item.body).map(item => JSON.parse(item.body!));
    expect(bodies.map(item => item.answer).sort()).toEqual(['answer', 'digest-body', 'new-daily']);
    expect(f.counts()).toEqual({ pending: 0, accepted: 3, verified: 3 });
  });

  test('newly created task catches up post-enable runs up to 7 days without duplicating across edits', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    await f.history.publish();

    // Existing task runs after enable and is verified.
    vi.setSystemTime(baseNow + 10_000);
    f.run('daily-1', baseNow + 10_000);
    await f.drain(2);

    // Brand-new task created while sync is already active runs before next reconcile tick.
    f.addTask('fresh', 'sf');
    f.run('fresh-pre', baseNow - 1000, 'sf', 'pre-enable', 'fresh');
    f.run('fresh-1', baseNow + 12_000, 'sf', 'fresh-body', 'fresh');

    // Existing task's delivery config changes (selector changes) and runs before reconcile.
    f.db.prepare("UPDATE lobster_scheduled_tasks SET delivery_json=? WHERE id='daily'")
      .run('{"mode":"announce","channel":"weixin"}');
    f.run('daily-2', baseNow + 15_000);

    vi.setSystemTime(baseNow + 40_000);
    await f.drain(6);
    const uploaded = f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer).sort();
    expect(uploaded).toEqual(['daily-1', 'daily-2', 'fresh-body']);

    // Catch-up for a newly discovered source is capped to 7 days.
    vi.setSystemTime(baseNow + 10 * day);
    f.addTask('late', 'sl');
    f.run('late-old', baseNow + 1 * day, 'sl', 'too-old', 'late');
    f.run('late-recent', baseNow + 9 * day, 'sl', 'recent', 'late');
    await f.drain(8);
    expect(f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer)).toContain('recent');
    expect(f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer)).not.toContain('too-old');
  });

  test('publishes a running task once after completion during pause, excluding starts before authorization', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    const start = f.db.prepare(`INSERT INTO lobster_scheduled_task_runs(id,task_id,session_id,status,started_at)
      VALUES(?,'daily','s',?,?)`);
    start.run('before', TaskStatus.Running, new Date(baseNow - 1000).toISOString());
    await f.history.publish();
    start.run('after', TaskStatus.Running, new Date(baseNow + 1000).toISOString());
    vi.setSystemTime(baseNow + 40_000);
    await f.history.publish();
    expect(f.sent).toEqual([]);
    f.ctx.writable = false;
    f.db.prepare('UPDATE lobster_scheduled_task_runs SET status=?,finished_at=?,summary=id')
      .run(TaskStatus.Success, new Date(Date.now()).toISOString());
    await f.restart().publish();
    expect(f.sent).toEqual([]);
    f.ctx.writable = true;
    await f.drain(2, f.restart());
    await f.restart().publish();
    expect(f.sent).toHaveLength(2);
    expect(f.sent.filter(packet => packet.body).map(packet => JSON.parse(packet.body!).answer)).toEqual(['after']);
    expect(f.counts()).toEqual({ pending: 0, accepted: 1, verified: 1 });
  });

  test('preserves a sealed scheduled run across a lost receipt, delivery edit and restart', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    await f.history.publish();
    f.run('sealed', baseNow + 1000);
    const post = f.post.getMockImplementation()!;
    f.post.mockImplementationOnce(async body => {
      await post(body);
      throw new Error('response lost');
    });
    await expect(f.history.publish()).rejects.toThrow('response lost');
    const [sent] = f.sent;
    f.db.prepare("UPDATE lobster_scheduled_tasks SET delivery_json=? WHERE id='daily'")
      .run('{"mode":"announce","channel":"weixin"}');
    vi.setSystemTime(baseNow + 40_000);
    const resumed = f.restart();
    await resumed.publish();
    expect(f.sent[1]).toEqual(sent);
    await resumed.publish();
    expect(f.sent[2]).toMatchObject({ id: sent.id, sourceId: sent.sourceId, verify: true, digest: sent.digest });
    expect(f.counts()).toEqual({ pending: 0, accepted: 1, verified: 1 });
    f.run('next', baseNow + 41_000);
    await resumed.publish();
    expect(f.sent[3].sourceId).not.toBe(sent.sourceId);
    expect(JSON.parse(f.sent[3].body!).answer).toBe('next');
  });

  test('isolates an inaccessible catch-up grant and retries its original page after restart', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    await f.history.publish();
    f.addTask('locked', 'sl');
    f.run('locked-run', baseNow + 1000, 'sl', 'locked', 'locked');
    f.store.put(RemoteDeletion.Fence + 'sl', { phase: RemoteDeletion.Reconciling });
    f.run('ready-run', baseNow + 2000);
    vi.setSystemTime(baseNow + 40_000);
    await f.history.publish();
    expect(f.sent.map(item => JSON.parse(item.body!).answer)).toEqual(['ready-run']);
    const pending = () => f.db.prepare('SELECT before_id,retry_at FROM automation_auto_catchup').get();
    expect(pending()).toEqual({ before_id: null, retry_at: baseNow + 100_000 });

    f.store.remove(RemoteDeletion.Fence + 'sl');
    f.addTask('other', 'so');
    f.run('other-run', baseNow + 5000, 'so', 'other', 'other');
    const publisher = f.restart();
    await f.drain(4, publisher);
    expect(pending()).toEqual({ before_id: null, retry_at: baseNow + 100_000 });
    vi.setSystemTime(baseNow + 100_000);
    await f.drain(6, publisher);
    expect(f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer)).toEqual(['ready-run', 'other', 'locked']);
    expect(pending()).toBeUndefined();
  });

  test.each([99, 100, 101])('resumes a bounded catch-up for %i same-time scheduled runs across restart', async count => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    await f.history.publish();
    f.addTask('late', 'sl');
    for (let i = 0; i < count; i++) f.run('id-' + i, baseNow + 2000, 'sl', 'answer-' + i, 'late');
    f.run('excluded', baseNow, 'sl', 'not authorized', 'late');
    vi.setSystemTime(baseNow + 40_000);
    await f.history.publish();
    if (count > 100) expect(f.db.prepare('SELECT before_id FROM automation_auto_catchup').get()).toBeTruthy();
    f.ctx.writable = false;
    const previous = f.sent.length;
    await f.restart().publish();
    expect(f.sent).toHaveLength(previous);
    f.ctx.writable = true;
    await f.drain(count * 2, f.restart());
    const answers = f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer);
    expect(new Set(answers)).toEqual(new Set(Array.from({ length: count }, (_, i) => 'answer-' + i)));
    expect(f.counts()).toMatchObject({ pending: 0, accepted: count, verified: count });
    expect(f.db.prepare('SELECT 1 FROM automation_auto_catchup').get()).toBeUndefined();
  });

  test('isolates missing and contradictory receipts, then reconciles their original IDs after restart', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    await f.history.publish();
    for (let i = 0; i < 7; i++) f.run('run-' + i, baseNow + 1000 + i);
    const post = f.post.getMockImplementation()!;
    f.post.mockImplementationOnce(async body => {
      const { receipts } = await post(body);
      return { receipts: [receipts[0], { ...receipts[0], verified: true }] };
    });
    await f.history.publish();
    const first = [...f.sent];
    expect(f.counts()).toEqual({ pending: 7, accepted: 0, verified: 0 });
    const restored = f.restart();
    for (let i = 0; i < 14; i++) await restored.publish();
    expect(f.counts().verified).toBe(7 - first.length);
    for (const packet of first) expect(f.sent.filter(item => item.id === packet.id)).toEqual([packet]);
    vi.setSystemTime(baseNow + 60_000);
    for (let i = 0; i < 14; i++) await restored.publish();
    expect(f.counts()).toEqual({ pending: 0, accepted: 7, verified: 7 });
    for (const packet of first)
      expect(f.sent.filter(item => item.id === packet.id && item.body)).toEqual([packet, packet]);
  });

  test('reserving a follow-up is scoped and stable across lost replies and restart', async () => {
    const f = fixture();
    await f.history.publish();
    f.run('job', Date.now() + 1000);
    await f.drain(2);
    const lookup = vi.fn(async (raw: unknown) => ({ sessionId: (raw as { sessionId?: string }).sessionId ?? null }));
    const client = () => new AutomationHistory(f.store, () => ({ ...f.ctx }), f.post, lookup);
    expect(await client().followUp('job', owner, true)).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    f.ctx.followUp = true;
    expect(await client().followUp('job', owner, false)).toBeNull();
    expect(lookup.mock.calls[0][0]).not.toHaveProperty('sessionId');
    lookup.mockRejectedValueOnce(new Error('timeout'));
    await expect(client().followUp('job', owner, true)).rejects.toThrow('timeout');
    const saved = await client().followUp('job', owner, true);
    expect(saved?.mine).toBe(true);
    expect(lookup.mock.calls[1][0]).toEqual(lookup.mock.calls[2][0]);
    expect(lookup.mock.calls[1][0]).toEqual({
      id: f.sent[0].id,
      deviceId: 'desk',
      revision: '1',
      connectionGeneration: 'active',
      sessionId: saved!.sessionId,
    });
    const late = client().followUp('job', owner, true);
    f.ctx.epoch++;
    await expect(late).rejects.toThrow();
    expect(remoteNetworkRequestLane('https://test.example/api/remote/v1/automation-history/follow-up', 'POST')).toBe(RemoteNetworkLane.Control);
  });

  test('excludes anonymous sources, paused servers, blocked/read-only claims, foreign owners, and IM group chats', async () => {
    const anon = fixture(true);
    await anon.history.publish();
    anon.run('anon-run', Date.now() + 1000);
    await anon.history.publish();
    expect(anon.sent).toEqual([]);
    expect(anon.store.sourceOwner('cron:daily')).toBeNull();

    const paused = fixture();
    paused.ctx.writable = false;
    await paused.history.publish();
    expect(historyTable(paused.db, 'automation_grants')).toBe(false);
    expect(paused.sent).toEqual([]);

    const f = fixture();
    // Group chat with no "group" keyword in ID (e.g. Feishu oc_xxx).
    f.db.exec(`INSERT INTO cowork_sessions VALUES('g','Room',NULL,NULL,'main');
      INSERT INTO im_session_mappings VALUES('oc_123456','bot:one','main','g');`);
    f.store.transaction(() => f.store.assignNew('g', owner, 'bound_automation', undefined, 'im:bot:one', false));
    await f.history.publish();

    f.im(Date.now() + 1000, 'oc_123456', true, 'g', 'grp-');
    // Even if a stale unaccepted row was already queued for that group chat, publish drops it.
    const groupGrant = f.db.prepare("SELECT id FROM automation_grants WHERE ref='g'").get() as { id: string } | undefined;
    if (groupGrant) {
      f.db.prepare("INSERT OR IGNORE INTO automation_objects(id,grant_id,local_id,session_id,generation) VALUES('stale',?,'grp-u','g',1)")
        .run(groupGrant.id);
    }
    await f.history.publish();
    expect(f.sent).toEqual([]);
    expect(f.db.prepare("SELECT id FROM automation_objects WHERE id='stale'").get()).toBeUndefined();

    // Disallowed agent/session, foreign owner, and read-only restored claim cannot publish.
    f.run('blocked', Date.now() + 2000);
    f.ctx.allowed = () => false;
    await f.history.publish();
    f.ctx.allowed = () => true;
    f.ctx.owner = { ...owner, scopeKey: 'other' };
    await f.history.publish();
    f.ctx.owner = owner;
    f.im(Date.now() + 3000, 'private-route', false, 'i', 'ro-');
    f.db.exec("UPDATE cowork_session_ownership SET source='restored_im_claim' WHERE session_id='i'");
    await f.history.publish();
    expect(f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer)).toEqual([]);
  });

  test('shared transcript uses request id and never includes the next manual follow-up, tools, or thinking', async () => {
    const f = fixture();
    await f.history.publish();
    f.message('s', 'question', 'user', 'private task prompt', 1, { requestId: 'run1' });
    f.message('s', 'answer', 'assistant', 'correct', 2);
    f.message('s', 'thinking', 'assistant', 'internal', 3, { isThinking: true });
    f.message('s', 'manual', 'user', 'manual followup', 4);
    f.message('s', 'reply', 'assistant', 'wrong', 5);
    f.run('run1', Date.now() + 1000, 's', null);
    f.run('status', Date.now() + 2000, null, null);
    await f.drain(4);
    expect(f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer).sort()).toEqual(['', 'correct']);
    expect(JSON.stringify(f.sent)).not.toMatch(/wrong|manual|internal|private task prompt/u);
  });

  test('IM direct chat uses inbound boundary and final response only; mapping move stays excluded and delete sends tombstone', async () => {
    const f = fixture();
    await f.history.publish();
    f.im();
    await f.history.publish();
    expect(f.sent).toHaveLength(1);
    expect(JSON.parse(f.sent[0].body!)).toMatchObject({ question: 'question', answer: 'answer', kind: HistoryKind.Im });
    expect(JSON.stringify(f.sent)).not.toMatch(/Users|private-route|hidden|unshared|bot:one/u);
    f.db.exec("UPDATE cowork_session_ownership SET source='legacy_batch_claim' WHERE session_id='i'; UPDATE im_session_mappings SET cowork_session_id='other'");
    expect(isCloudSyncExcludedSession(f.db, 'i')).toBe(true);
    expect(f.db.prepare('SELECT ' + cloudSyncExcludedSessionSql(f.db, "'i'")).pluck().get()).toBe(1);
    f.db.exec("DELETE FROM cowork_messages WHERE id='a'");
    await f.history.publish();
    expect(f.sent.at(-1)).toMatchObject({ deleted: true });
  });

  test('offline restart, stale acknowledgement and cascade tombstones preserve identity and prevent revival', async () => {
    const f = fixture();
    await f.history.publish();
    f.run('after', Date.now() + 1000);
    f.post.mockRejectedValueOnce(new Error('429'));
    await expect(f.history.publish()).rejects.toThrow('429');
    const attempt = f.restart().publish();
    f.db.exec("DELETE FROM lobster_scheduled_tasks WHERE id='daily'");
    await attempt;
    f.ctx.writable = false;
    await f.restart().publish();
    expect(f.sent.at(-1)).toMatchObject({ id: f.sent[0].id, deleted: true, revision: '2' });
    expect(f.sent.at(-1)?.body).toBeUndefined();
  });

  test('disable closes future grants, excludes disabled interval, and preserves fences on re-enable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    await f.history.publish();
    f.run('pending', baseNow + 1000);
    f.history.disable(owner);
    f.run('disabled', baseNow + 2000);

    vi.setSystemTime(baseNow + 5000);
    await f.history.publish(); // re-enrolls with since = baseNow + 5000 and sends first fence
    f.run('new', baseNow + 6000);
    await f.drain(3); // 2 fences (daily + i) + 1 new run
    expect(f.sent.slice(0, 2).every(item => item.fence === true)).toBe(true);
    expect(JSON.parse(f.sent[2].body!).answer).toBe('new');
  });

  test('disableRemoteBeforeInitialization clears automation_auto_sync only for that owner so disabled-window runs are not caught up', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(baseNow);
    const f = fixture();
    await f.history.publish();
    const otherScope = JSON.stringify(['99', 'personal', 'target-other', 'device-other']);
    f.db.prepare('INSERT INTO automation_auto_sync(scope,since) VALUES(?,?)').run(otherScope, baseNow);

    disableRemoteBeforeInitialization(f.store, owner, route);
    expect(f.db.prepare('SELECT scope FROM automation_auto_sync').all()).toEqual([{ scope: otherScope }]);
    f.run('disabled', baseNow + 2000);

    vi.setSystemTime(baseNow + 5000);
    await f.restart().publish();
    f.run('after', baseNow + 6000);
    await f.drain(3);
    expect(f.sent.filter(item => item.body).map(item => JSON.parse(item.body!).answer)).toEqual(['after']);
  });

  test('when every read exceeds the time slice, new results and verification still converge after reconnect', async () => {
    const f = fixture();
    await f.history.publish();
    for (let i = 0; i < 7; i++) f.run('busy-' + i, Date.now() + 1000 + i);
    let time = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => time += 10);
    try {
      await f.history.publish();
      expect(f.sent).toHaveLength(1);
      f.ctx.connection = 'second-connection';
      await f.drain(14, f.restart());
      expect(f.post).toHaveBeenCalledTimes(14);
    } finally {
      clock.mockRestore();
    }
    expect(f.sent.filter(item => item.body)).toHaveLength(7);
    expect(new Set(f.sent.filter(item => item.verify).map(item => item.id)).size).toBe(7);
    expect(f.counts()).toEqual({ pending: 0, accepted: 7, verified: 7 });
  });

  test('a completed receipt from a former connection cannot advance verification, even after a rename', async () => {
    const f = fixture();
    await f.history.publish();
    f.run('pending', Date.now() + 1000);
    const old = f.history.publish();
    f.ctx.connection = 'new-generation';
    await old;
    expect(f.counts()).toEqual({ pending: 1, accepted: 0, verified: 0 });
    await f.history.publish();
    expect(f.sent[1]).toEqual(f.sent[0]);
    f.db.exec("UPDATE lobster_scheduled_tasks SET name='Renamed'");
    await f.history.publish();
    expect(f.sent[2]).toMatchObject({ id: f.sent[0].id, verify: true, digest: f.sent[0].digest });
    expect(f.sent[2].body).toBeUndefined();
    expect(f.counts().verified).toBe(1);
  });

  test('history uses the background budget and text is bounded and scrubbed', () => {
    expect(remoteNetworkRequestLane('https://test.example/api/remote/v1/automation-history', 'POST')).toBe(RemoteNetworkLane.Background);
    const scrubbed = shareText([
      'ok',
      'secret=xxx',
      'C:\\work\\file.txt',
      'file:///Users/alice/private.txt',
      'path: /Users/alice/secret.md and ~/notes.md',
      'see [repo](https://github.com/netease-youdao/LobsterAI?tab=readme) and http://news.example.com/a',
      'signed https://s3.example.com/r.pdf?X-Amz-Signature=sig123',
      'token https://files.example.com/doc?token=tok456',
      'cred https://user:pass@example.com/private',
      'local http://127.0.0.1:5175/api and http://localhost:8080/x and http://192.168.1.2/y',
      '<think>internal',
    ].join('\n'));
    expect(scrubbed).toContain('https://github.com/netease-youdao/LobsterAI?tab=readme');
    expect(scrubbed).toContain('http://news.example.com/a');
    expect(scrubbed).not.toMatch(/xxx|work|alice|notes\.md|sig123|tok456|pass@|127\.0\.0\.1|localhost|192\.168\.1\.2|internal/u);
  });
});
