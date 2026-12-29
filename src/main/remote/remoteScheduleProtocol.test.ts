import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeliveryMode, PayloadKind, ScheduleKind, SessionTarget, TaskStatus, WakeMode } from '../../scheduledTask/constants';
import type { ScheduledTaskInput } from '../../scheduledTask/types';
import { ScheduleAccess, ScheduleOperation as Op } from '../../shared/remote/desktopSchedules';
import { LobsterScheduler } from '../scheduledTask/lobsterScheduler';
import { installHistoryLedger } from './automationHistoryLedger';
import { payloadHash, serverPayloadHash } from './canonical';
import { RemoteModelCatalog } from './remoteModelCatalog';
import { RemoteScheduleProtocol } from './remoteScheduleProtocol';
import { type ScheduleRequest } from './remoteScheduleTasks';
import { RemoteStore } from './remoteStore';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const now = () => new Date().toISOString();
const later = (ms = 60000) => new Date(Date.now() + ms).toISOString();
const owner = { userId: 'test-user', scopeKey: 'personal' };
const agent = { agentId: 'main', version: '1', defaultWorkspaceId: 'ws' };
const rule = { kind: ScheduleKind.Every, everyMs: 3600000, anchorMs: Date.now() + 600000 };
const value = { name: '试试🌞', message: '私人简报', enabled: false, schedule: rule, model: { mode: 'inherit' }, agent };
const input: ScheduledTaskInput = {
  ...value, description: '', sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now,
  payload: { kind: PayloadKind.AgentTurn, message: value.message },
};

async function fixture() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,scheduled_task_id TEXT,agent_id TEXT,
    parent_session_id TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);`);
  const store = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  const scheduler = new LobsterScheduler({ db, ownership: { remote: store, remoteCreationOwner: () => owner },
    executor: async (_task, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ stopped: true }))) });
  scheduler.start();
  const models = new RemoteModelCatalog(store, () => [{ identity: 'provider/test', runtimeRef: 'test/model', displayName: 'Test',
    source: 'custom', providerLabel: 'Test', available: true, image: false, toolCalling: true, thinking: { options: [] }, configuration: {} }]);
  const model = models.refresh(owner, 'desktop')[0];
  const connection = { owner, deviceId: 'desktop', route: 'https://example.test', dataSpaceId: 'space', dataGeneration: '1',
    connectionGeneration: '1', active: true };
  const phone = { mobileDeviceId: 'phone', bindingId: randomUUID(), displayName: 'Phone', grantId: 'grant', grantVersion: '1',
    bindingVersion: '0', accountEpoch: '1', canManage: true, mode: ScheduleAccess.Off as ScheduleAccess };
  let pending: ScheduleRequest | null = null;
  let losePermit = false, loseResponse = false;
  const permits: string[] = [];
  const claims = new Map<string, ScheduleRequest>();
  const replies = new Map<string, { status: string; result?: Record<string, unknown>; error?: { code: number } }>();
  const directory = realpathSync(process.cwd());
  const createProtocol = () => new RemoteScheduleProtocol({
    store, models, historyReadable: () => true, connection: () => connection, history: () => ({ owner, deviceId: connection.deviceId, targetId: 'target',
      route: connection.route, connection: connection.connectionGeneration, epoch: 1, writable: true, allowed: () => true }),
    cipher: { encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString(), isEncryptionAvailable: () => true },
    scheduler: () => scheduler, desktopName: () => 'Desktop', defaultCwd: () => directory,
    agents: { syncedAgent: () => ({ ...agent, kind: 'default', enabled: true, icon: null, name: 'Main', workspaceAvailable: true,
      unavailableReason: null, defaultInput: { modelRef: model.modelRef, modelVersion: model.version, thinkingLevel: null } }),
    resolve: () => directory },
    async request(path, method, body: Record<string, unknown>) {
      if (path.endsWith('/access')) {
        if (method === 'GET') return { items: [structuredClone(phone)] };
        phone.bindingVersion = String(Number(phone.bindingVersion) + 1);
        phone.mode = body.mode as ScheduleAccess;
        return structuredClone(phone);
      }
      if (path.endsWith('/claim')) {
        const request = pending; pending = null;
        if (request) claims.set(request.operationId, request);
        return { serverTime: now(), items: request ? [{
          ...phone, operationId: request.operationId, request, requestHash: serverPayloadHash(request),
          claimId: randomUUID(), claimToken: 'token', leaseUntil: later(10000), expiresAt: request.expiresAt,
        }] : [] };
      }
      const id = path.split('/')[2];
      if (path.endsWith('/permit')) {
        permits.push(id);
        if (losePermit) throw new Error('lost');
        return { permitId: randomUUID(), permitToken: 'permit', startBefore: later(5000), serverTime: now() };
      }
      if (path.endsWith('/result') || path.endsWith('/settle')) {
        if (loseResponse && body.status === 'applied' && path.endsWith('/result')) throw new Error('lost');
        replies.set(id, body as { status: string });
        return { operationId: id, status: body.status };
      }
      return { ok: true };
    },
  });
  const protocol = createProtocol();
  cleanups.push(() => { protocol.detach(); scheduler.stop(); db.close(); });
  const drain = async () => { protocol.tick(true); await new Promise(resolve => setImmediate(resolve)); };
  await drain();
  const access = async (mode: ScheduleAccess) => {
    const current = await protocol.access();
    await protocol.access({ token: current!.items[0].token, mode });
  };
  const send = async (input: Partial<ScheduleRequest>) => {
    const id = randomUUID();
    pending = { schemaVersion: 1, operationId: id, type: Op.List, issuedAt: now(), expiresAt: later(),
      bindingId: phone.bindingId, bindingVersion: phone.bindingVersion, accountEpoch: phone.accountEpoch, ...input };
    await drain();
    return replies.get(id);
  };
  const save = async (intent: NonNullable<ScheduleRequest['intent']>) => {
    const preview = await send({ type: Op.Preview, intent });
    expect(preview?.status).toEqual('succeeded');
    return send({ ...intent, previewId: preview!.result!.previewId as string });
  };
  return { db, scheduler, access, send, save, replies, permits, connection, phone, protocol, drain,
    createProtocol, losePermit: () => { losePermit = true; }, loseResponse: () => { loseResponse = true; },
    reclaim: async (id: string) => {
      const request = claims.get(id)!;
      pending = request;
      await drain();
      return replies.get(id);
    } };
}

describe('phone schedule control', () => {
  it('requires an explicit local grant and never publishes unowned or private fields in lists', async () => {
    const f = await fixture();
    const local = new LobsterScheduler({ db: f.db });
    local.createTask({ ...input, name: 'Unowned' });
    f.scheduler.createTask({ ...input, name: 'Published', delivery: { mode: DeliveryMode.Webhook, to: 'private' } });
    expect(await f.send({ type: Op.List })).toBeUndefined();
    await f.access(ScheduleAccess.View);
    const result = (await f.send({ type: Op.List }))!.result;
    expect(result?.items).toMatchObject([{ name: 'Published', allowedActions: [Op.Get, Op.Runs] }]);
    expect(JSON.stringify(result)).not.toMatch(/Unowned|private|私人简报/u);
    const [row] = result!.items as { scheduleId: string }[];
    expect((await f.send({ type: Op.Get, scheduleId: row.scheduleId }))?.result).not.toHaveProperty('message');
    expect((await f.send({ type: Op.Preview, intent: { type: Op.Create, value } }))?.status).toBe('rejected');
    expect(f.permits).toEqual([]);
    await f.access(ScheduleAccess.Off);
    expect(await f.send({ type: Op.List })).toBeUndefined();
  });

  it('commits a paused definition, edits without enabling, and rejects stale revisions and reused previews', async () => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    const create = { type: Op.Create, value };
    const preview = await f.send({ type: Op.Preview, intent: create });
    expect(preview?.result?.nextRunTimes).toHaveLength(3);
    expect(f.scheduler.listTasks()).toHaveLength(0);
    const request = { ...create, previewId: String(preview?.result?.previewId) };
    const created = (await f.send(request))!.result as { scheduleId: string; revision: string };
    expect(created).toMatchObject({ enabled: false, nextRunAt: null });
    expect((await f.send(request))?.error?.code).toBe(47304);
    const change = { type: Op.Update, scheduleId: created.scheduleId, expectedRevision: created.revision, patch: { name: '改名' } };
    expect((await f.save(change))?.result).toMatchObject({ enabled: false, nextRunAt: null });
    expect(f.scheduler.listTasks()).toMatchObject([{ name: '改名', enabled: false, schedule: rule }]);
    expect((await f.send({ type: Op.Preview, intent: change }))?.error?.code).toBe(47301);
    const row = f.scheduler.listTasks()[0];
    f.scheduler.toggleTask(row.id, true);
    expect(() => f.scheduler.updateTask(row.id, { expectedRevision: row.revision, name: 'stale' })).toThrow();
    const paused = await f.send({ type: Op.List, stateFilter: 'paused' });
    expect(paused!.result!.items).toEqual([]);
  });

  it('binds stop to one run and rejects a deletion confirmed before a test run', async () => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    const created = (await f.save({ type: Op.Create, value }))!.result!;
    const scheduleId = String(created.scheduleId);
    const row = (await f.send({ type: Op.Get, scheduleId }))!.result!;
    const intent = { scheduleId, expectedRevision: String(row.revision), expectedActivityRevision: String(row.activityRevision) };
    const started = (await f.save({ type: Op.RunNow, ...intent }))!.result!;
    expect(started.status).toBe(TaskStatus.Running);
    expect((await f.send({ type: Op.StopRun, ...intent, expectedRunId: 'wrong' }))?.error?.code).toBe(47302);
    expect((await f.send({ type: Op.StopRun, ...intent, expectedRunId: String(started.runId) }))?.status).toBe('applied');
    const history = await f.send({ type: Op.Runs, scheduleId });
    expect(history?.result?.items).toMatchObject([{ runId: started.runId, status: TaskStatus.Stopped }]);
    expect((await f.send({ type: Op.Delete, ...intent, confirmDelete: true }))?.error?.code).toBe(47302);
    expect(f.scheduler.listTasks()[0].enabled).toBe(false);
    const latest = (await f.send({ type: Op.Get, scheduleId }))!.result!;
    expect((await f.send({ type: Op.Delete, ...intent, expectedActivityRevision: String(latest.activityRevision),
      confirmDelete: true }))?.status).toBe('applied');
    expect(f.scheduler.listTasks()).toHaveLength(0);
  });

  it('offers only a confirmed history reference for the selected run, generation and current delivery', async () => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    installHistoryLedger(f.db);
    const created = (await f.save({ type: Op.Create, value }))!.result!;
    const scheduleId = String(created.scheduleId);
    const task = f.scheduler.listTasks()[0];
    const selector = payloadHash(['scheduled', task.id, 'main', null, JSON.stringify(task.delivery)]);
    const scope = JSON.stringify([owner.userId, owner.scopeKey, 'target', 'desktop']);
    f.db.prepare(`INSERT INTO automation_grants(id,scope,selector,ref,kind,since,anonymous)
      VALUES('source',?,?,?,'scheduled',1,0)`).run(scope, selector, task.id);
    f.db.prepare(`INSERT INTO lobster_scheduled_task_runs(id,task_id,status,started_at) VALUES('run',?,'success',?)`)
      .run(task.id, now());
    f.db.prepare(`INSERT INTO automation_objects(id,grant_id,generation,local_id) VALUES('object','source',1,'run')`).run();
    const read = async () => (await f.send({ type: Op.Runs, scheduleId }))!.result!.items;
    expect(await read()).not.toMatchObject([{ historyRef: expect.anything() }]);
    f.db.prepare('UPDATE automation_objects SET accepted=1').run();
    expect(await read()).toMatchObject([{ historyRef: { id: 'object', sourceId: 'source', revision: '1' } }]);
    f.db.prepare('UPDATE automation_grants SET generation=2').run();
    expect(await read()).not.toMatchObject([{ historyRef: expect.anything() }]);
    f.db.prepare('UPDATE automation_grants SET generation=1').run();
    f.scheduler.updateTask(task.id, { delivery: { mode: DeliveryMode.Webhook, to: 'private' } });
    expect(await read()).not.toMatchObject([{ historyRef: expect.anything() }]);
  });

  it.each([false, true])('settles only recorded receipts after reconnection, lost permit=%s', async lost => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    if (lost) f.losePermit();
    else f.loseResponse();
    expect(await f.save({ type: Op.Create, value })).toBeUndefined();
    f.connection.connectionGeneration = '2';
    await f.drain();
    expect(f.permits).toHaveLength(1);
    expect(f.scheduler.listTasks()).toHaveLength(lost ? 0 : 1);
    expect(f.replies.get(f.permits[0])?.status).toBe(lost ? 'rejected' : 'applied');
  });

  it('does not run a second time on a new claim following an unacknowledged permit request', async () => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    f.losePermit();
    expect(await f.save({ type: Op.Create, value })).toBeUndefined();
    expect((await f.reclaim(f.permits[0]))?.status).toBe('rejected');
    expect(f.permits).toHaveLength(1);
    expect(f.scheduler.listTasks()).toHaveLength(0);
  });

  it('filters before pagination, isolates cursors and invalidates a saved grant on offline revocation', async () => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    f.scheduler.createTask(input);
    f.scheduler.createTask(input);
    f.scheduler.createTask({ ...input, enabled: true });
    const page = (await f.send({ type: Op.List, limit: 1, stateFilter: 'paused' }))!.result!;
    expect(page.items).toMatchObject([{ scheduleState: 'paused' }]);
    expect((await f.send({ type: Op.List, stateFilter: 'enabled', cursor: String(page.nextCursor) }))?.error?.code).toBe(47008);
    const before = await f.protocol.access();
    f.connection.active = false;
    const panel = await f.protocol.access({ token: before!.items[0].token, mode: ScheduleAccess.Off });
    expect(panel!.items[0].pending).toBe(true);
    f.connection.active = true;
    f.connection.connectionGeneration = '2';
    await f.drain();
    expect(f.phone.mode).toBe(ScheduleAccess.Off);
    expect(await f.send({ type: Op.List })).toBeUndefined();
  });

  it('fences persisted access before the first connection of a fresh desktop process', async () => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    f.protocol.detach();
    const restarted = f.createProtocol();
    restarted.fence();
    const row = f.db.prepare('SELECT data FROM remote_schedule_access WHERE id=1').get() as { data: Buffer };
    expect(JSON.parse(row.data.toString())).toMatchObject({ epoch: '2', grants: [], identity: '' });
    expect(await restarted.access()).toBeNull();
  });

  it('checks the exact instant, field whitelist and authorization again before applying a preview', async () => {
    const f = await fixture();
    await f.access(ScheduleAccess.Manage);
    const at = later(3600000);
    const create = { type: Op.Create, value: { ...value, schedule: { kind: ScheduleKind.At, at } } };
    const preview = await f.send({ type: Op.Preview, intent: create });
    expect(preview?.result?.nextRunTimes).toEqual([at]);
    const extra = { ...create.value, workspace: '/arbitrary' };
    expect((await f.send({ type: Op.Preview, intent: { type: Op.Create, value: extra } }))?.status).toBe('rejected');
    await f.access(ScheduleAccess.View);
    expect((await f.send({ ...create, previewId: String(preview?.result?.previewId) }))?.status).toBe('rejected');
    expect(f.scheduler.listTasks()).toHaveLength(0);
  });

  it('never dispatches a manual run if receipt persistence rolls back', async () => {
    const f = await fixture();
    const task = f.scheduler.createTask(input);
    const started = vi.fn();
    f.scheduler.on('runUpdate', started);
    expect(() => f.scheduler.commitWithReceipt(() => {
      f.scheduler.startRunNow(task.id);
      throw new Error('simulated receipt failure');
    })).toThrow();
    expect(started).not.toHaveBeenCalled();
    expect(f.scheduler.getRunningTaskIds()).toEqual([]);
    expect(f.scheduler.listRuns(task.id)).toEqual([]);
  });
});
