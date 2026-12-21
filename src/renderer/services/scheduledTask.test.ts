import { afterEach, describe, expect, test, vi } from 'vitest';

import { PayloadKind, ScheduledTaskDataStatus, ScheduleKind, SessionTarget, WakeMode } from '../../scheduledTask/constants';
import type { ScheduledTaskInput } from '../../scheduledTask/types';
import {
  setAllRunsStatus,
  setTaskListStatus,
  setTasks,
} from '../store/slices/scheduledTaskSlice';

const { dispatch, auth } = vi.hoisted(() => ({ dispatch: vi.fn(), auth: { ownerAccountKey: 'a', accountGeneration: 1 } }));

vi.mock('../store', () => ({ store: { dispatch, getState: () => ({
  auth,
  scheduledTask: { tasks: [{ id: 'task-a', name: 'Previous account task', enabled: false }] },
}) } }));
vi.mock('./i18n', () => ({
  i18nService: { t: (key: string) => key },
}));

import { ScheduledTaskService } from './scheduledTask';

function stubScheduledTaskApi(overrides: Record<string, unknown>): void {
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
    electron: {
      scheduledTasks: {
        list: vi.fn(async () => ({ success: true, ready: true, tasks: [] })),
        listAllRuns: vi.fn(async () => ({ success: true, ready: true, runs: [] })),
        ...overrides,
      },
    },
  });
}

afterEach(() => {
  dispatch.mockReset();
  auth.accountGeneration = 1;
  vi.unstubAllGlobals();
});

describe('ScheduledTaskService startup state', () => {
  test('discards a task list arriving after the account changes', async () => {
    let finish!: () => void;
    stubScheduledTaskApi({ list: () => new Promise(resolve => {
      finish = () => resolve({ success: true, tasks: [] });
    }) });
    const loading = new ScheduledTaskService().loadTasks();
    auth.accountGeneration++;
    finish();
    await loading;
    expect(dispatch).not.toHaveBeenCalledWith(setTasks([]));
  });

  test('keeps the task list in starting state while the gateway is unavailable', async () => {
    stubScheduledTaskApi({
      list: vi.fn(async () => ({ success: true, ready: false, tasks: [] })),
    });
    const service = new ScheduledTaskService();

    await service.loadTasks();

    expect(dispatch.mock.calls.map(call => call[0])).toEqual([
      setTaskListStatus(ScheduledTaskDataStatus.Loading),
      setTaskListStatus(ScheduledTaskDataStatus.Starting),
    ]);
  });

  test('marks an empty task list ready only after a successful gateway query', async () => {
    stubScheduledTaskApi({});
    const service = new ScheduledTaskService();

    await service.loadTasks();

    expect(dispatch.mock.calls.map(call => call[0])).toEqual([
      setTaskListStatus(ScheduledTaskDataStatus.Loading),
      setTasks([]),
    ]);
  });

  test('keeps global history in starting state while the gateway is unavailable', async () => {
    stubScheduledTaskApi({
      listAllRuns: vi.fn(async () => ({ success: true, ready: false, runs: [] })),
    });
    const service = new ScheduledTaskService();

    await service.loadAllRuns(50, 0);

    expect(dispatch.mock.calls.map(call => call[0])).toEqual([
      setAllRunsStatus(ScheduledTaskDataStatus.Loading),
      setAllRunsStatus(ScheduledTaskDataStatus.Starting),
    ]);
  });
});

describe('ScheduledTaskService account-scoped writes', () => {
  const input: ScheduledTaskInput = {
    name: 'Previous account task', description: '', enabled: false,
    schedule: { kind: ScheduleKind.Every, everyMs: 60_000 },
    sessionTarget: SessionTarget.Isolated, wakeMode: WakeMode.Now,
    payload: { kind: PayloadKind.AgentTurn, message: 'Previous account prompt' },
  };

  test.each(['create', 'update', 'toggle'] as const)('ignores a late %s reply', async (method) => {
    const task = { ...input, id: 'task-a' };
    stubScheduledTaskApi({ [method]: vi.fn().mockResolvedValue({ success: true, task, warning: 'old warning' }) });
    const service = new ScheduledTaskService();
    const requests = {
      create: () => service.createTask(input),
      update: () => service.updateTaskById(task.id, input),
      toggle: () => service.toggleTask(task.id, true),
    };
    const pending = requests[method]();
    dispatch.mockClear();
    auth.accountGeneration++;
    expect(await pending).toBe(method === 'update' ? undefined : null);
    expect(dispatch).not.toHaveBeenCalled();
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  test('drops the optimistic toggle rollback and error after the account changes', async () => {
    stubScheduledTaskApi({ toggle: vi.fn().mockRejectedValue(new Error('Previous account failure')) });
    const pending = new ScheduledTaskService().toggleTask('task-a', true);
    expect(dispatch).toHaveBeenCalledOnce();
    dispatch.mockClear();
    auth.accountGeneration++;
    expect(await pending).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
    expect(window.dispatchEvent).not.toHaveBeenCalled();
  });

  test('preserves deferredVacuum when cleanStorage reports a deferred VACUUM', async () => {
    const summary = {
      databaseBytes: 100 * 1024 * 1024,
      reclaimableDbBytes: 2 * 1024 * 1024,
      scheduledMessagesBytes: 0,
      duplicateArchiveCount: 0,
      duplicateArchiveBytes: 0,
      orphanSessionCount: 0,
      orphanSessionBytes: 0,
      prunableRunsCount: 0,
      expiredOneShotCount: 0,
      cleanableBytes: 0,
      pendingVacuum: true,
    };
    stubScheduledTaskApi({
      cleanStorage: vi.fn(async () => ({
        success: true,
        vacuumed: false,
        deferredVacuum: true,
        bytesReclaimed: 0,
        summary,
      })),
    });
    const service = new ScheduledTaskService();
    const result = await service.cleanStorage();
    expect(result).toMatchObject({ vacuumed: false, deferredVacuum: true, bytesReclaimed: 0, summary });
  });
});
