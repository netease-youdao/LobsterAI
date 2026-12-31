import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  DeliveryMode,
  PayloadKind,
  RunDeliveryStatus,
  ScheduleKind,
  SessionTarget,
  TaskStatus,
  WakeMode,
} from '../../scheduledTask/constants';
import { RemoteStore } from '../remote/remoteStore';
import {
  computeNextRunAtMs,
  LobsterScheduler,
  parseCronExpression,
} from './lobsterScheduler';

const openDbs: Database.Database[] = [];

function createMemoryDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close();
  }
});

describe('computeNextRunAtMs', () => {
  test('computes cron schedule in an explicit IANA timezone', () => {
    // 2026-11-19T00:30:00Z = 2026-11-19 08:30 Asia/Shanghai
    const nowMs = Date.parse('2026-11-19T00:30:00.000Z');
    const nextMs = computeNextRunAtMs(
      { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' },
      nowMs,
    );
    // 2026-11-19 09:00 Asia/Shanghai = 2026-11-19T01:00:00.000Z
    expect(nextMs).toBe(Date.parse('2026-11-19T01:00:00.000Z'));
  });

  test('computes every and one-shot at schedules', () => {
    const nowMs = 1_000_000;
    expect(computeNextRunAtMs({ kind: 'every', everyMs: 60_000, anchorMs: 970_000 }, nowMs)).toBe(1_030_000);
    expect(computeNextRunAtMs({ kind: 'at', at: new Date(nowMs + 5000).toISOString() }, nowMs)).toBe(nowMs + 5000);
    expect(computeNextRunAtMs({ kind: 'at', at: new Date(nowMs - 5000).toISOString() }, nowMs)).toBeNull();
  });

  test('supports standard cron macros, named months/weekdays, and 6-field expressions', () => {
    expect(parseCronExpression('@daily')).toEqual(parseCronExpression('0 0 * * *'));
    expect(parseCronExpression('@MIDNIGHT')).toEqual(parseCronExpression('0 0 * * *'));
    expect(parseCronExpression('@hourly')).toEqual(parseCronExpression('0 * * * *'));
    expect(parseCronExpression('@weekly')).toEqual(parseCronExpression('0 0 * * 0'));
    expect(parseCronExpression('@monthly')).toEqual(parseCronExpression('0 0 1 * *'));
    expect(parseCronExpression('@yearly')).toEqual(parseCronExpression('0 0 1 1 *'));
    expect(parseCronExpression('@annually')).toEqual(parseCronExpression('0 0 1 1 *'));

    const weekdays = parseCronExpression('30 9 * JAN-MAR MON-FRI');
    expect([...weekdays.months]).toEqual([1, 2, 3]);
    expect([...weekdays.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);

    const weekend = parseCronExpression('0 10 * dec fri-sun');
    expect([...weekend.months]).toEqual([12]);
    expect([...weekend.daysOfWeek].sort((a, b) => a - b)).toEqual([0, 5, 6]);

    // 6-field cron (leading seconds field) used by migrated legacy OpenClaw cron tasks.
    const sixField = parseCronExpression('0 30 9 * * MON-FRI');
    expect([...sixField.minutes]).toEqual([30]);
    expect([...sixField.hours]).toEqual([9]);
    expect([...sixField.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);

    // 2026-11-20 is Friday. Next MON-FRI 09:30 Asia/Shanghai after Friday 10:00 is Monday 2026-11-23 09:30+08:00.
    const friMorning = Date.parse('2026-11-20T02:00:00.000Z');
    expect(
      computeNextRunAtMs(
        { kind: 'cron', expr: '0 30 9 * * MON-FRI', tz: 'Asia/Shanghai' },
        friMorning,
      ),
    ).toBe(Date.parse('2026-11-23T01:30:00.000Z'));

    // @daily in Asia/Shanghai: next midnight after 2026-11-20 08:00+08:00 is 2026-11-21 00:00+08:00.
    expect(
      computeNextRunAtMs(
        { kind: 'cron', expr: '@daily', tz: 'Asia/Shanghai' },
        Date.parse('2026-11-20T00:00:00.000Z'),
      ),
    ).toBe(Date.parse('2026-11-20T16:00:00.000Z'));
  });

  test('computes Feb-29, yearly, and impossible crons with tz quickly without brute-force minute scanning', () => {
    const afterLeap = Date.parse('2024-03-01T00:00:00.000Z');
    const start = performance.now();

    const nextFeb29Shanghai = computeNextRunAtMs(
      { kind: 'cron', expr: '0 9 29 FEB *', tz: 'Asia/Shanghai' },
      afterLeap,
    );
    const nextFeb29NewYork = computeNextRunAtMs(
      { kind: 'cron', expr: '0 9 29 2 *', tz: 'America/New_York' },
      afterLeap,
    );
    const nextYearlyNy = computeNextRunAtMs(
      { kind: 'cron', expr: '@yearly', tz: 'America/New_York' },
      Date.parse('2026-01-01T06:00:00.000Z'),
    );
    const impossibleFeb31 = computeNextRunAtMs(
      { kind: 'cron', expr: '0 9 31 2 *', tz: 'Asia/Shanghai' },
      afterLeap,
    );
    const elapsedMs = performance.now() - start;

    // 2028-02-29 09:00 Asia/Shanghai = 2028-02-29T01:00:00Z
    expect(nextFeb29Shanghai).toBe(Date.parse('2028-02-29T01:00:00.000Z'));
    // 2028-02-29 09:00 EST (UTC-5) = 2028-02-29T14:00:00Z
    expect(nextFeb29NewYork).toBe(Date.parse('2028-02-29T14:00:00.000Z'));
    // 2027-01-01 00:00 EST (UTC-5) = 2027-01-01T05:00:00Z
    expect(nextYearlyNy).toBe(Date.parse('2027-01-01T05:00:00.000Z'));
    expect(impossibleFeb31).toBeNull();
    // Generous ceiling for loaded shared CI runners while still catching O(minutes) regressions.
    expect(elapsedMs).toBeLessThan(500);
  });

  test('handles America/New_York spring-forward and fall-back DST transitions accurately', () => {
    // 2026-03-08: DST springs forward at 02:00 EST -> 03:00 EDT.
    // 02:30 does not exist on 2026-03-08, so next 02:30 is 2026-03-09 02:30 EDT (UTC-4).
    const beforeSpring = Date.parse('2026-03-08T05:00:00.000Z'); // 00:00 EST
    expect(
      computeNextRunAtMs(
        { kind: 'cron', expr: '30 2 * * *', tz: 'America/New_York' },
        beforeSpring,
      ),
    ).toBe(Date.parse('2026-03-09T06:30:00.000Z'));

    // 09:00 on spring-forward day is 09:00 EDT (UTC-4) = 13:00Z.
    expect(
      computeNextRunAtMs(
        { kind: 'cron', expr: '0 9 * * *', tz: 'America/New_York' },
        beforeSpring,
      ),
    ).toBe(Date.parse('2026-03-08T13:00:00.000Z'));

    // 2026-11-01: DST falls back at 02:00 EDT -> 01:00 EST.
    // After 01:30 EDT (05:30Z), the repeated 01:30 EST occurs at 06:30Z.
    const firstOneThirty = Date.parse('2026-11-01T05:30:00.000Z');
    expect(
      computeNextRunAtMs(
        { kind: 'cron', expr: '30 1 * * *', tz: 'America/New_York' },
        firstOneThirty,
      ),
    ).toBe(Date.parse('2026-11-01T06:30:00.000Z'));

    // 09:00 on fall-back day is 09:00 EST (UTC-5) = 14:00Z.
    expect(
      computeNextRunAtMs(
        { kind: 'cron', expr: '0 9 * * *', tz: 'America/New_York' },
        firstOneThirty,
      ),
    ).toBe(Date.parse('2026-11-01T14:00:00.000Z'));
  });
});

describe('LobsterScheduler', () => {
  test('persists CRUD, executes due tasks, records runs, and auto-disables one-shot jobs', async () => {
    let clock = Date.parse('2026-11-19T01:00:00.000Z');
    const executor = vi.fn(async (task) => ({
      sessionId: `cw-${task.id}`,
      summary: `Ran ${task.name}`,
    }));

    const scheduler = new LobsterScheduler({
      db: createMemoryDb(),
      executor,
      now: () => clock,
    });

    const created = scheduler.createTask({
      name: 'Morning Digest',
      description: 'Daily summary',
      enabled: true,
      schedule: { kind: 'at', at: '2026-11-19T01:05:00.000Z' },
      sessionTarget: SessionTarget.Isolated,
      wakeMode: WakeMode.Now,
      payload: { kind: 'agentTurn', message: 'Summarize news' },
      delivery: { mode: DeliveryMode.None },
    });

    expect(scheduler.listTasks()).toHaveLength(1);
    expect(created.state.nextRunAtMs).toBe(Date.parse('2026-11-19T01:05:00.000Z'));

    // Before due time -> nothing fires.
    expect(await scheduler.tick()).toEqual([]);

    // Advance clock to due time -> executes once and disables one-shot task.
    clock = Date.parse('2026-11-19T01:05:00.000Z');
    expect(await scheduler.tick()).toEqual([created.id]);
    expect(executor).toHaveBeenCalledTimes(1);

    const after = scheduler.getTask(created.id)!;
    expect(after.enabled).toBe(false);
    expect(after.state.lastStatus).toBe(TaskStatus.Success);
    expect(after.state.nextRunAtMs).toBeNull();

    const runs = scheduler.listRuns(created.id);
    expect(runs).toHaveLength(1);
    expect(runs[0].summary).toBe('Ran Morning Digest');
    expect(scheduler.listAllRuns()).toHaveLength(1);
    expect(scheduler.runNotices()).toEqual([{ id: runs[0].id, taskId: created.id, status: TaskStatus.Success, deliveryFailed: false }]);
    expect(scheduler.listAllRuns(50, 0, { runIds: [runs[0].id] })[0].id).toBe(runs[0].id);
    expect(scheduler.runNotices([runs[0].id])).toEqual([]);
  });

  test('skips overdue runs on startup when skipMissedJobs is enabled', () => {
    let clock = Date.parse('2026-11-19T01:00:00.000Z');
    const scheduler = new LobsterScheduler({
      db: createMemoryDb(),
      now: () => clock,
      skipMissedJobs: true,
    });

    const task = scheduler.createTask({
      name: 'Hourly Sync',
      description: '',
      enabled: true,
      schedule: { kind: 'every', everyMs: 3_600_000, anchorMs: clock },
      sessionTarget: SessionTarget.Isolated,
      wakeMode: WakeMode.Now,
      payload: { kind: 'agentTurn', message: 'Sync' },
    });

    // Simulate laptop sleeping for 5 hours.
    clock += 5 * 3_600_000;
    const skipped = scheduler.reconcileMissedJobs();
    expect(skipped).toBe(1);
    const updated = scheduler.getTask(task.id)!;
    expect(updated.state.nextRunAtMs).toBeGreaterThan(clock);
  });

  test('imports legacy jobs and runs idempotently while enforcing FK safety and backfilling lastRun state', () => {
    const nowMs = Date.parse('2026-11-20T02:00:00.000Z');
    const scheduler = new LobsterScheduler({
      db: createMemoryDb(),
      now: () => nowMs,
    });

    const importedJobs = scheduler.importLegacyJobs([
      {
        id: 'legacy-job-1',
        input: {
          name: 'Morning Briefing',
          description: 'Daily tech news',
          enabled: true,
          schedule: { kind: 'cron', expr: '30 8 * * 1,2,3,4,5', tz: 'Asia/Shanghai' },
          sessionTarget: SessionTarget.Isolated,
          wakeMode: WakeMode.Now,
          payload: { kind: 'agentTurn', message: 'Summarize news' },
          delivery: { mode: DeliveryMode.None },
        },
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-11-19T01:00:00.000Z',
      },
    ]);
    expect(importedJobs).toBe(1);

    const importedRuns = scheduler.importLegacyRuns([
      {
        id: 'legacy-run-1',
        taskId: 'legacy-job-1',
        status: TaskStatus.Success,
        startedAt: '2026-11-19T00:30:00.000Z',
        finishedAt: '2026-11-19T00:32:00.000Z',
        durationMs: 120_000,
        summary: 'Briefing complete',
      },
      {
        // Orphan run for a deleted/internal job must be skipped cleanly without FK violation.
        id: 'legacy-run-orphan',
        taskId: 'deleted-job-999',
        status: TaskStatus.Success,
        startedAt: '2026-11-19T00:30:00.000Z',
      },
      {
        // Duplicate timestamp for same task must be skipped.
        id: 'legacy-run-1-dup',
        taskId: 'legacy-job-1',
        status: TaskStatus.Success,
        startedAt: '2026-11-19T00:30:00.000Z',
      },
    ]);
    expect(importedRuns).toBe(1);

    const task = scheduler.getTask('legacy-job-1')!;
    expect(task.createdAt).toBe('2026-08-01T00:00:00.000Z');
    expect(task.state.nextRunAtMs).toBeGreaterThan(nowMs);
    expect(task.state.lastRunAtMs).toBe(Date.parse('2026-11-19T00:30:00.000Z'));
    expect(task.state.lastStatus).toBe(TaskStatus.Success);
    expect(scheduler.countRuns('legacy-job-1')).toBe(1);

    // Re-importing is idempotent.
    expect(
      scheduler.importLegacyJobs([
        {
          id: 'legacy-job-1',
          input: {
            name: 'Changed Name',
            description: '',
            enabled: false,
            schedule: { kind: 'every', everyMs: 60_000 },
            sessionTarget: SessionTarget.Isolated,
            wakeMode: WakeMode.Now,
            payload: { kind: 'agentTurn', message: 'Other' },
          },
        },
      ]),
    ).toBe(0);
    expect(scheduler.getTask('legacy-job-1')!.name).toBe('Morning Briefing');
  });
});

const recurringJob = {
  name: 'Cancellable task',
  enabled: false,
  schedule: { kind: 'every', everyMs: 60_000 },
  sessionTarget: SessionTarget.Isolated,
  wakeMode: WakeMode.Now,
  payload: { kind: 'agentTurn', message: 'Wait' },
} as const;

test('keeps unread results across pages, restart and subsequent success until the exact run is read', async () => {
  const db = createMemoryDb();
  let count = 0;
  const scheduler = new LobsterScheduler({
    db, executor: async () => ++count === 1 ? { error: 'failed' } : { summary: 'ok' },
  });
  const task = scheduler.createTask(recurringJob);
  db.prepare('INSERT INTO lobster_scheduled_task_runs(id,task_id,status,started_at) VALUES(?,?,?,?)')
    .run('import', task.id, TaskStatus.Success, new Date(0).toISOString());
  expect(scheduler.runNotices()).toEqual([]);
  const first = await scheduler.runNow(task.id);
  for (let index = 0; index < 51; index++) await scheduler.runNow(task.id);
  const reopened = new LobsterScheduler({ db });
  const notices = reopened.runNotices();
  expect(notices).toHaveLength(52);
  const success = notices.filter(row => row.status === TaskStatus.Success).map(row => row.id);
  expect(reopened.runNotices(success)).toEqual([expect.objectContaining({ id: first.id, status: TaskStatus.Error })]);
  expect(reopened.runNotices([first.id])).toEqual([]);
  expect(reopened.listAllRuns(100)).toHaveLength(53);
});

test('separates older and imported task origins without changing their schedule or enabled state', () => {
  const db = createMemoryDb();
  const seed = new LobsterScheduler({ db });
  const old = seed.createTask({ ...recurringJob, enabled: true });
  db.exec('ALTER TABLE lobster_scheduled_tasks DROP COLUMN creation_guard_version');
  const upgraded = new LobsterScheduler({ db });
  upgraded.importLegacyJobs([{ id: 'imported', input: recurringJob }]);
  const current = upgraded.createTask(recurringJob);
  const reopened = new LobsterScheduler({ db });
  expect(reopened.getTask(old.id)).toMatchObject({ requiresOriginReview: true, enabled: true, schedule: old.schedule });
  expect(reopened.getTask('imported')).toMatchObject({ requiresOriginReview: true, enabled: false });
  expect(reopened.listTasks().find(task => task.id === current.id)?.requiresOriginReview).toBeUndefined();
});

test('deleteAfterRun removes a one-shot task only after an automated successful delivered run', async () => {
  const db = createMemoryDb();
  let now = Date.parse('2026-12-16T08:00:00.000Z');
  let mode: 'ok' | 'fail' | 'undelivered' = 'ok';
  const scheduler = new LobsterScheduler({
    db,
    now: () => now,
    skipMissedJobs: false,
    executor: async () => {
      if (mode === 'fail') return { error: 'boom' };
      if (mode === 'undelivered') return { summary: 'done', deliveryStatus: RunDeliveryStatus.NotDelivered };
      return { summary: 'done' };
    },
  });
  let refreshed = 0;
  scheduler.on('refresh', () => { refreshed += 1; });

  const oneShot = (name: string) => scheduler.createTask({
    ...recurringJob,
    name,
    enabled: true,
    schedule: { kind: ScheduleKind.At, at: new Date(now + 1_000).toISOString(), deleteAfterRun: true },
  });

  // Manual run keeps the task definition.
  const manual = oneShot('manual');
  await scheduler.runNow(manual.id);
  expect(scheduler.getTask(manual.id)).not.toBeNull();
  scheduler.deleteTask(manual.id);

  // Failed run keeps the task definition.
  mode = 'fail';
  const failed = oneShot('failed');
  now += 2_000;
  expect(await scheduler.tick()).toEqual([failed.id]);
  expect(scheduler.getTask(failed.id)).not.toBeNull();
  expect(scheduler.getTask(failed.id)?.enabled).toBe(false);

  // Undelivered run keeps the task definition.
  mode = 'undelivered';
  const undelivered = oneShot('undelivered');
  now += 2_000;
  expect(await scheduler.tick()).toEqual([undelivered.id]);
  expect(scheduler.getTask(undelivered.id)).not.toBeNull();

  // Successful automated run removes the task and emits refresh.
  mode = 'ok';
  const ok = oneShot('ok');
  now += 2_000;
  expect(await scheduler.tick()).toEqual([ok.id]);
  expect(scheduler.getTask(ok.id)).toBeNull();
  expect(refreshed).toBe(1);
});

test('checks the selected Agent on create and update before changing the task', () => {
  const scheduler = new LobsterScheduler({ db: createMemoryDb(), ownership: {
    agentOwnership: { canView: agentId => agentId === 'main' },
  } });
  expect(() => scheduler.createTask({ ...recurringJob, agentId: 'foreign' })).toThrow();
  const task = scheduler.createTask(recurringJob);
  expect(() => scheduler.updateTask(task.id, { agentId: 'foreign', name: 'denied' })).toThrow();
  expect(scheduler.getTask(task.id)?.name).toBe(recurringJob.name);
});

test('isolates owner-bound DSH tasks and run history without claiming imported tasks', async () => {
  const db = createMemoryDb();
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER)`);
  const remote = new RemoteStore(db, { restoreRuns: false });
  const alice = { userId: 'alice', scopeKey: 'personal' };
  const bob = { userId: 'bob', scopeKey: 'personal' };
  let actor = alice;
  const scheduler = new LobsterScheduler({ db, ownership: { remote, remoteCreationOwner: () => actor },
    executor: async () => ({ summary: 'private summary' }) });
  const task = scheduler.createTask(recurringJob);
  scheduler.importLegacyJobs([{ id: 'legacy', input: recurringJob }]);
  await scheduler.runNow(task.id);
  expect(remote.sourceOwner(`cron:${task.id}`)).toEqual(alice);
  expect(remote.sourceOwner('cron:legacy')).toBeNull();
  const [notice] = scheduler.runNotices();
  expect(notice.taskId).toBe(task.id);
  actor = bob;
  expect(scheduler.runNotices([notice.id])).toEqual([]);
  expect(scheduler.listTasks().map(entry => entry.id)).toEqual(['legacy']);
  expect(scheduler.getTask(task.id)).toBeNull();
  expect(scheduler.updateTask(task.id, { name: 'changed' })).toBeNull();
  expect(scheduler.deleteTask(task.id)).toBe(false);
  expect(scheduler.listAllRuns()).toEqual([]);
  expect(scheduler.countRuns(task.id)).toBe(0);
  await expect(scheduler.runNow(task.id)).rejects.toThrow();
  actor = alice;
  expect(scheduler.runNotices()).toEqual([notice]);
  expect(scheduler.listRuns(task.id)[0]?.summary).toBe('private summary');
});

test('scheduler and chat stops both close the run, including late completion and duplicate run requests', async () => {
  const scheduler = new LobsterScheduler({
    db: createMemoryDb(),
    executor: (_task, signal) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve({ sessionId: 'stopped-by-scheduler' }), { once: true });
    }),
  });
  const task = scheduler.createTask(recurringJob);
  const run = scheduler.runNow(task.id);
  await expect(scheduler.runNow(task.id)).rejects.toThrow('already running');
  expect(scheduler.stopTask(task.id)).toBe(true);
  expect(await run).toMatchObject({ status: TaskStatus.Stopped, sessionId: 'stopped-by-scheduler', finishedAt: expect.any(String) });
  expect(scheduler.getTask(task.id)?.state).toMatchObject({ runningAtMs: null, lastStatus: TaskStatus.Stopped });
  const chat = new LobsterScheduler({ db: createMemoryDb(), executor: async () => ({ stopped: true, sessionId: 'stopped-in-chat' }) });
  const other = chat.createTask(recurringJob);
  expect(await chat.runNow(other.id)).toMatchObject({ status: TaskStatus.Stopped, sessionId: 'stopped-in-chat' });
});

test('startup closes an interrupted manual run of a disabled task without replaying it', () => {
  const db = createMemoryDb();
  const scheduler = new LobsterScheduler({ db, skipMissedJobs: false });
  const task = scheduler.createTask(recurringJob);
  const started = Date.now() - 1000;
  db.prepare('UPDATE lobster_scheduled_tasks SET state_json = ? WHERE id = ?')
    .run(JSON.stringify({ ...task.state, lastStatus: TaskStatus.Running, runningAtMs: started }), task.id);
  db.prepare('INSERT INTO lobster_scheduled_task_runs (id, task_id, status, started_at) VALUES (?, ?, ?, ?)')
    .run('interrupted-run', task.id, TaskStatus.Running, new Date(started).toISOString());
  scheduler.start();
  try {
    expect(scheduler.listRuns(task.id)[0]).toMatchObject({ status: TaskStatus.Stopped, finishedAt: expect.any(String), durationMs: null });
    expect(scheduler.getTask(task.id)).toMatchObject({ enabled: false, state: { runningAtMs: null, lastStatus: TaskStatus.Stopped } });
  } finally {
    scheduler.stop();
  }
});

test('idle scheduler ticks skip ownership and payload reads for disabled and future tasks', async () => {
  const db = createMemoryDb();
  const scheduler = new LobsterScheduler({ db, now: () => 100_000 });
  scheduler.createTask(recurringJob);
  scheduler.createTask({ ...recurringJob, enabled: true });
  const canAccess = vi.spyOn(scheduler as unknown as { canAccess(id: string): boolean }, 'canAccess');
  const list = vi.spyOn(scheduler, 'listTasks');
  expect(await scheduler.tick()).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  expect(canAccess).not.toHaveBeenCalled();
});

test('overlapping ticks do not replay a job completed while another job was pending', async () => {
  let clock = 100_000;
  const completions = new Map<string, () => void>();
  const scheduler = new LobsterScheduler({
    db: createMemoryDb(), now: () => clock,
    executor: task => new Promise(resolve => { completions.set(task.id, () => resolve({})); }),
  });
  const jobs = ['a', 'b'].map(name => scheduler.createTask({
    ...recurringJob, name, enabled: true, schedule: { kind: 'at', at: new Date(clock + 1000).toISOString() },
  }));
  clock += 1000;
  const firstTick = scheduler.tick();
  const first = [...completions.keys()][0];
  const secondTick = scheduler.tick();
  const second = [...completions.keys()].find(id => id !== first);
  expect(second).toBeDefined();
  completions.get(second!)!();
  await secondTick;
  completions.get(first)!();
  await firstTick;
  expect(jobs.map(task => scheduler.countRuns(task.id))).toEqual([1, 1]);
});

test('manual runNow on a future one-shot at task preserves enabled & future nextRunAtMs until scheduled tick fires', async () => {
  let clock = Date.parse('2026-11-22T01:00:00.000Z');
  const futureAt = '2026-11-22T05:00:00.000Z';
  const futureAtMs = Date.parse(futureAt);
  const statusEvents: Array<{ taskId: string; enabled?: boolean; nextRunAtMs: number | null }> = [];

  const scheduler = new LobsterScheduler({
    db: createMemoryDb(),
    now: () => clock,
    executor: async (task) => ({ sessionId: `cw-${task.id}`, summary: 'ok' }),
  });
  scheduler.on('statusUpdate', (evt: { taskId: string; enabled?: boolean; state: { nextRunAtMs: number | null } }) => {
    statusEvents.push({ taskId: evt.taskId, enabled: evt.enabled, nextRunAtMs: evt.state.nextRunAtMs });
  });

  const task = scheduler.createTask({
    ...recurringJob,
    name: 'Future reminder',
    enabled: true,
    schedule: { kind: 'at', at: futureAt },
  });

  // Manual test run 4 hours before scheduled time must NOT disable the task.
  const manualRun = await scheduler.runNow(task.id);
  expect(manualRun.status).toBe(TaskStatus.Success);

  const afterManual = scheduler.getTask(task.id)!;
  expect(afterManual.enabled).toBe(true);
  expect(afterManual.state.nextRunAtMs).toBe(futureAtMs);
  expect(statusEvents.at(-1)).toEqual({
    taskId: task.id,
    enabled: true,
    nextRunAtMs: futureAtMs,
  });

  // Scheduled tick at target time fires once and auto-disables with statusUpdate.enabled === false.
  clock = futureAtMs;
  expect(await scheduler.tick()).toEqual([task.id]);

  const afterScheduled = scheduler.getTask(task.id)!;
  expect(afterScheduled.enabled).toBe(false);
  expect(afterScheduled.state.nextRunAtMs).toBeNull();
  expect(statusEvents.at(-1)).toEqual({
    taskId: task.id,
    enabled: false,
    nextRunAtMs: null,
  });
  expect(scheduler.countRuns(task.id)).toBe(2);
});

test('reconcileMissedJobs disables expired one-shot at tasks and emits statusUpdate with enabled=false', () => {
  let clock = Date.parse('2026-11-22T01:00:00.000Z');
  const statusEvents: Array<{ taskId: string; enabled?: boolean; nextRunAtMs: number | null }> = [];
  const scheduler = new LobsterScheduler({
    db: createMemoryDb(),
    now: () => clock,
    skipMissedJobs: true,
  });
  scheduler.on('statusUpdate', (evt: { taskId: string; enabled?: boolean; state: { nextRunAtMs: number | null } }) => {
    statusEvents.push({ taskId: evt.taskId, enabled: evt.enabled, nextRunAtMs: evt.state.nextRunAtMs });
  });

  const oneShot = scheduler.createTask({
    ...recurringJob,
    name: 'Missed one-shot',
    enabled: true,
    schedule: { kind: 'at', at: '2026-11-22T01:30:00.000Z' },
  });

  // Laptop wakes 2 hours later.
  clock = Date.parse('2026-11-22T03:30:00.000Z');
  expect(scheduler.reconcileMissedJobs()).toBe(1);

  const updated = scheduler.getTask(oneShot.id)!;
  expect(updated.enabled).toBe(false);
  expect(updated.state.nextRunAtMs).toBeNull();
  expect(statusEvents.at(-1)).toEqual({
    taskId: oneShot.id,
    enabled: false,
    nextRunAtMs: null,
  });
});

test('startRunNow launches execution without blocking and records sessionId on executor error result', async () => {
  let finishExecutor!: (result: { sessionId: string; error: string; deliveryStatus: RunDeliveryStatus }) => void;
  const runEvents: Array<{ id: string; status: TaskStatus; taskName: string }> = [];

  const scheduler = new LobsterScheduler({
    db: createMemoryDb(),
    executor: () => new Promise(resolve => {
      finishExecutor = resolve;
    }),
  });
  scheduler.on('runUpdate', (evt: { run: { id: string; status: TaskStatus; taskName: string } }) => {
    runEvents.push({ id: evt.run.id, status: evt.run.status, taskName: evt.run.taskName });
  });

  const task = scheduler.createTask({ ...recurringJob, name: 'Background Job' });
  const { runId, completion } = scheduler.startRunNow(task.id);

  // Immediately marked running and duplicate start rejected while executor is still pending.
  expect(scheduler.getTask(task.id)?.state.lastStatus).toBe(TaskStatus.Running);
  expect(() => scheduler.startRunNow(task.id)).toThrow('already running');
  expect(runEvents).toEqual([{ id: runId, status: TaskStatus.Running, taskName: 'Background Job' }]);

  finishExecutor({
    sessionId: 'cw-timed-out-1',
    error: 'Scheduled task timed out after 5s',
    deliveryStatus: RunDeliveryStatus.NotRequested,
  });

  const finalRun = await completion;
  expect(finalRun).toMatchObject({
    id: runId,
    sessionId: 'cw-timed-out-1',
    status: TaskStatus.Error,
    error: 'Scheduled task timed out after 5s',
  });
  expect(scheduler.getTask(task.id)?.state.consecutiveErrors).toBe(1);
  expect(runEvents.at(-1)).toEqual({ id: runId, status: TaskStatus.Error, taskName: 'Background Job' });
});

test('prompt edits and repeated interval settings keep the pending occurrence until timing actually changes', () => {
  let clock = 100_000;
  const scheduler = new LobsterScheduler({ db: createMemoryDb(), now: () => clock });
  const task = scheduler.createTask({ ...recurringJob, enabled: true });
  const original = task.state.nextRunAtMs;
  clock += 20_000;
  const edited = scheduler.updateTask(task.id, { payload: { kind: PayloadKind.AgentTurn, message: 'Updated' } });
  expect(edited?.state.nextRunAtMs).toBe(original);
  clock += 10_000;
  const echoed = scheduler.updateTask(task.id, {
    enabled: true, schedule: { everyMs: 60_000, kind: ScheduleKind.Every },
  });
  expect(echoed?.state.nextRunAtMs).toBe(original);

  const interval = { kind: ScheduleKind.Every, everyMs: 90_000 } as const;
  expect(scheduler.updateTask(task.id, { schedule: interval })?.state.nextRunAtMs).toBe(clock + 90_000);
  const anchored = { ...interval, anchorMs: clock + 5_000 };
  expect(scheduler.updateTask(task.id, { schedule: anchored })?.state.nextRunAtMs).toBe(anchored.anchorMs);
  expect(scheduler.toggleTask(task.id, false)?.state.nextRunAtMs).toBeNull();
  clock += 30_000;
  expect(scheduler.updateTask(task.id, { name: 'Renamed' })?.state.nextRunAtMs).toBeNull();
  expect(scheduler.toggleTask(task.id, true)?.state.nextRunAtMs).toBe(anchored.anchorMs + interval.everyMs);
});

test('a repeated cron during the tick window still runs the updated prompt exactly once', async () => {
  let clock = Date.parse('2026-12-29T10:19:00Z');
  const executor = vi.fn(async () => ({}));
  const scheduler = new LobsterScheduler({ db: createMemoryDb(), now: () => clock, executor });
  const schedule = { kind: ScheduleKind.Cron, expr: '20 18 * * *', tz: 'Asia/Shanghai' } as const;
  const task = scheduler.createTask({ ...recurringJob, schedule, enabled: true });
  clock = Date.parse('2026-12-29T10:20:02Z');
  const payload = { kind: PayloadKind.AgentTurn, message: 'Updated' } as const;
  const updated = scheduler.updateTask(task.id, { schedule: { ...schedule }, enabled: true, payload });
  expect(updated?.state.nextRunAtMs).toBe(Date.parse('2026-12-29T10:20:00Z'));
  expect(await scheduler.tick()).toEqual([task.id]);
  expect(await scheduler.tick()).toEqual([]);
  expect(executor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ payload }), expect.anything(), expect.any(String));
  const moved = scheduler.updateTask(task.id, { schedule: { ...schedule, tz: 'UTC' } });
  expect(moved?.state.nextRunAtMs).toBe(Date.parse('2026-12-29T18:20:00Z'));
});

test('editing a due one-shot keeps its pending occurrence even if the ISO offset changes', () => {
  let clock = Date.parse('2026-12-29T10:19:00Z');
  const scheduler = new LobsterScheduler({ db: createMemoryDb(), now: () => clock });
  const task = scheduler.createTask({
    ...recurringJob, enabled: true, schedule: { kind: ScheduleKind.At, at: '2026-12-29T10:20:00Z' },
  });
  clock += 60_001;
  const updated = scheduler.updateTask(task.id, {
    name: 'Renamed', schedule: { kind: ScheduleKind.At, at: '2026-12-29T18:20:00+08:00', deleteAfterRun: true },
  });
  expect(updated?.state.nextRunAtMs).toBe(task.state.nextRunAtMs);
});

test('task revisions increase across same-millisecond edits, clock rollback and run state writes', async () => {
  let clock = 100_000;
  const scheduler = new LobsterScheduler({ db: createMemoryDb(), now: () => clock, executor: async () => ({}) });
  const task = scheduler.createTask(recurringJob);
  const edit = scheduler.updateTask(task.id, { name: 'First' })!;
  expect(Date.parse(edit.updatedAt)).toBeGreaterThan(Date.parse(task.updatedAt));
  clock -= 10_000;
  const next = scheduler.updateTask(task.id, { name: 'Second' })!;
  expect(Date.parse(next.updatedAt)).toBeGreaterThan(Date.parse(edit.updatedAt));
  const run = scheduler.startRunNow(task.id);
  const started = scheduler.getTask(task.id)!;
  expect(Date.parse(started.updatedAt)).toBeGreaterThan(Date.parse(next.updatedAt));
  const during = scheduler.updateTask(task.id, { name: 'While running' })!;
  const result = await run.completion;
  const after = scheduler.getTask(task.id)!;
  expect(Date.parse(after.updatedAt)).toBeGreaterThan(Date.parse(during.updatedAt));
  expect(after.name).toBe(during.name);
  expect(Date.parse(result.finishedAt!)).toBe(clock);
});

test('updateTask preserves bound workingDirectory and timeoutSeconds when partial UI payload omits them', () => {
  const scheduler = new LobsterScheduler({ db: createMemoryDb() });
  const created = scheduler.createTask({
    ...recurringJob,
    name: 'Project Meal Summary',
    payload: {
      kind: PayloadKind.AgentTurn,
      message: 'Initial prompt',
      workingDirectory: '/tmp/project-a',
      timeoutSeconds: 120,
    },
  });

  const updated = scheduler.updateTask(created.id, {
    payload: {
      kind: PayloadKind.AgentTurn,
      message: 'Updated from UI form',
      model: 'lobsterai-server/qwen3.8-flash',
    },
  });

  expect(updated?.payload).toEqual({
    kind: PayloadKind.AgentTurn,
    message: 'Updated from UI form',
    model: 'lobsterai-server/qwen3.8-flash',
    workingDirectory: '/tmp/project-a',
    timeoutSeconds: 120,
  });
});

test.each(['restart', 'expired', 'disabled', 'manual', 'ambiguous', 'edited', 'changed', 'stop', 'crash'])(
  'only retries the reserved unsubmitted one-shot (%s)', async mode => {
    const db = createMemoryDb();
    let clock = Date.parse('2026-11-19T01:00:00.000Z');
    const ids: string[] = [];
    const dispatched: string[] = [];
    const scheduler = () => new LobsterScheduler({
      db, now: () => clock,
      executor: async (_task, _signal, id) => {
        ids.push(id);
        if (mode === 'ambiguous') throw new Error('receipt lost');
        if (ids.length === 1) return { blockedBeforeDispatch: true, error: 'prior session active' };
        dispatched.push(id);
        if (mode === 'crash') return new Promise<never>(() => {});
        return { summary: 'once' };
      },
    });
    const first = scheduler();
    const task = first.createTask({
      name: 'once', description: '', enabled: true, sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now,
      schedule: { kind: ScheduleKind.At, at: new Date(clock + 60_000).toISOString() },
      payload: { kind: PayloadKind.AgentTurn, message: 'execute' }, delivery: { mode: DeliveryMode.None },
    });
    clock += 60_000;
    await first.tick();
    const original = ids[0];
    if (mode === 'ambiguous') expect(first.getTask(task.id)?.enabled).toBe(false);
    else expect(first.getTask(task.id)?.state.waitingRun?.id).toBe(original);
    if (mode === 'disabled') first.toggleTask(task.id, false);
    if (mode === 'stop') expect(first.stopTask(task.id)).toBe(true);
    if (mode === 'changed') first.updateTask(task.id, { payload: { kind: PayloadKind.AgentTurn, message: 'different' } });
    if (mode === 'edited') first.updateTask(task.id, { name: 'edited' });
    if (mode === 'manual') await first.runNow(task.id);
    clock += mode === 'expired' ? 301_000 : 60_000;
    const second = scheduler();
    second.reconcileMissedJobs();
    if (mode === 'crash') {
      void second.tick();
      const restored = scheduler();
      restored.start();
      restored.stop();
      await restored.tick();
    } else {
      await Promise.all([second.tick(), second.tick()]);
      await second.tick();
    }
    expect(dispatched).toHaveLength(['restart', 'manual', 'edited', 'crash'].includes(mode) ? 1 : 0);
    expect(second.getTask(task.id)?.state.waitingRun).toBeUndefined();
    if (mode === 'manual') expect(dispatched[0]).not.toBe(original);
    else {
      expect(second.countRuns(task.id)).toBe(1);
      expect(ids.every(id => id === original)).toBe(true);
    }
    if (mode === 'restart') expect(second.listRuns(task.id)[0].status).toBe(TaskStatus.Success);
  },
);

test('a failed terminal write cannot dispatch an already executed reservation again', async () => {
  const db = createMemoryDb();
  let clock = 100_000;
  const requests: string[] = [];
  const scheduler = new LobsterScheduler({
    db, now: () => clock,
    executor: async (_task, _signal, id) => {
      requests.push(id);
      if (requests.length === 1) return { blockedBeforeDispatch: true, error: 'busy' };
      return { summary: 'external action complete' };
    },
  });
  const task = scheduler.createTask({
    ...recurringJob, enabled: true, schedule: { kind: ScheduleKind.At, at: new Date(clock + 1000).toISOString() },
  });
  clock += 1000;
  await scheduler.tick();
  db.exec(`CREATE TRIGGER fail_run_write BEFORE UPDATE ON lobster_scheduled_task_runs
    WHEN NEW.status='${TaskStatus.Success}' BEGIN SELECT RAISE(ABORT, 'write failed'); END`);
  clock += 20_000;
  await expect(scheduler.tick()).rejects.toThrow('write failed');
  db.exec('DROP TRIGGER fail_run_write');
  clock += 20_000;
  expect(await scheduler.tick()).toEqual([]);
  expect(await scheduler.tick()).toEqual([]);
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(scheduler.listRuns(task.id)).toEqual([expect.objectContaining({ status: TaskStatus.Stopped })]);
  expect(scheduler.getTask(task.id)).toMatchObject({ enabled: false, state: { runningAtMs: null, nextRunAtMs: null } });
});

test.each([false, true])('stop invalidates a tick awaiting another task even after immediate restart (%s)', async restart => {
  let clock = 100_000;
  const started: string[] = [];
  let release!: () => void;
  const scheduler = new LobsterScheduler({
    db: createMemoryDb(), now: () => clock,
    executor: async task => {
      started.push(task.id);
      if (started.length === 1) await new Promise<void>(resolve => { release = resolve; });
      return {};
    },
  });
  for (const name of ['a', 'b']) scheduler.createTask({
    ...recurringJob, name, enabled: true, schedule: { kind: ScheduleKind.At, at: new Date(clock + 1000).toISOString() },
  });
  scheduler.start();
  try {
    clock += 1000;
    const pending = scheduler.tick();
    scheduler.stop();
    if (restart) scheduler.start();
    release();
    expect(await pending).toEqual([started[0]]);
    expect(started).toHaveLength(1);
    if (restart) {
      expect(await scheduler.tick()).toHaveLength(1);
      expect(new Set(started).size).toBe(2);
    }
  } finally {
    scheduler.stop();
  }
});
