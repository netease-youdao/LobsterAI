import {
  ScheduledTaskDataStatus,
  type ScheduledTaskRetentionPolicy,
} from '../../scheduledTask/constants';
import type {
  DeleteScheduledTaskOptions,
  RunFilter,
  ScheduledTask,
  ScheduledTaskChannelOption,
  ScheduledTaskConversationOption,
  ScheduledTaskInput,
  ScheduledTaskRetentionSettings,
  ScheduledTaskRunEvent,
  ScheduledTaskStatusEvent,
  ScheduledTaskStorageCleanResult,
  ScheduledTaskStorageSummary,
} from '../../scheduledTask/types';
import { store } from '../store';
import { captureAccountContext } from '../store/accountSessionBoundary';
import {
  addOrUpdateRun,
  addTask,
  appendAllRuns,
  appendRuns,
  markTaskRunning,
  removeTask,
  setAllRuns,
  setAllRunsError,
  setAllRunsStatus,
  setError,
  setRunNotices,
  setRuns,
  setTaskListError,
  setTaskListStatus,
  setTasks,
  updateTask,
  updateTaskState,
} from '../store/slices/scheduledTaskSlice';
import { i18nService } from './i18n';

function showToast(message: string): void {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
}

function hasTaskDataAnomaly(task: ScheduledTask): boolean {
  if (task.schedule.kind === 'every') {
    const ms = task.schedule.everyMs;
    if (!Number.isFinite(ms) || ms <= 0) return true;
  }
  if (task.schedule.kind === 'at') {
    const d = new Date(task.schedule.at);
    if (!Number.isFinite(d.getTime())) return true;
  }
  const ts = task.state;
  const nums = [ts.nextRunAtMs, ts.lastRunAtMs, ts.lastDurationMs, ts.runningAtMs];
  for (const v of nums) {
    if (v !== null && !Number.isFinite(v)) return true;
  }
  return false;
}

function checkTasksForAnomalies(tasks: ScheduledTask[]): void {
  const anomalous = tasks.filter(hasTaskDataAnomaly);
  if (anomalous.length === 0) return;

  const name = anomalous[0].name;
  const msg = i18nService.t('scheduledTasksDataAnomalyWarning').replace('{name}', name);
  showToast(msg);
}

function describeRunFilter(filter?: RunFilter): Record<string, string | undefined> | null {
  if (!filter) return null;
  return {
    startDate: filter.startDate,
    endDate: filter.endDate,
    status: filter.status,
  };
}

export class ScheduledTaskService {
  private cleanupFns: (() => void)[] = [];
  private initialized = false;
  private taskListRequestId = 0;
  private allRunsRequestId = 0;
  private runRequestIds = new Map<string, number>();
  private lastAllRunsRequest: { limit?: number; filter?: RunFilter } | null = null;

  private noticeRequest = 0;

  async refreshNotices(readIds?: string[]): Promise<void> {
    const current = captureAccountContext(() => store.getState().auth);
    const request = ++this.noticeRequest;
    try {
      const items = await window.electron?.scheduledTasks?.runNotices?.(readIds);
      if (items && current() && request === this.noticeRequest) store.dispatch(setRunNotices(items));
    } catch {
      // The scheduler emits a refresh after initialization.
    }
  }

  async init(): Promise<void> {
    void this.refreshNotices();
    if (this.initialized) return;
    this.initialized = true;

    this.setupListeners();
    await this.loadTasks();
  }

  destroy(): void {
    this.cleanupFns.forEach(fn => fn());
    this.cleanupFns = [];
    this.initialized = false;
  }

  private setupListeners(): void {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    const cleanupStatus = api.onStatusUpdate((event: ScheduledTaskStatusEvent) => {
      store.dispatch(
        updateTaskState({
          taskId: event.taskId,
          taskState: event.state,
          ...(event.enabled !== undefined ? { enabled: event.enabled } : {}),
        }),
      );
    });
    this.cleanupFns.push(cleanupStatus);

    const cleanupRun = api.onRunUpdate((event: ScheduledTaskRunEvent) => {
      store.dispatch(addOrUpdateRun(event.run));
      void this.refreshNotices();
    });
    this.cleanupFns.push(cleanupRun);

    // Listen for full refresh events (e.g., after first poll or migration)
    const cleanupRefresh = api.onRefresh(() => {
      void this.refreshNotices();
      void this.loadTasks();
      if (this.lastAllRunsRequest) {
        void this.loadAllRuns(
          this.lastAllRunsRequest.limit,
          0,
          this.lastAllRunsRequest.filter,
        );
      }
    });
    this.cleanupFns.push(cleanupRefresh);
  }

  async loadTasks(): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    const current = captureAccountContext(() => store.getState().auth);
    const requestId = this.taskListRequestId + 1;
    this.taskListRequestId = requestId;
    store.dispatch(setTaskListStatus(ScheduledTaskDataStatus.Loading));
    try {
      const result = await api.list();
      if (!current() || this.taskListRequestId !== requestId) return;
      if (result.ready === false) {
        store.dispatch(setTaskListStatus(ScheduledTaskDataStatus.Starting));
        return;
      }
      if (result.success && result.tasks) {
        checkTasksForAnomalies(result.tasks);
        store.dispatch(setTasks(result.tasks));
      } else {
        const message = result.error || 'Failed to load scheduled tasks';
        store.dispatch(setTaskListError(message));
      }
    } catch (err: unknown) {
      if (!current() || this.taskListRequestId !== requestId) return;
      const message = err instanceof Error ? err.message : String(err);
      store.dispatch(setTaskListError(message));
      store.dispatch(setError(message));
    }
  }

  async createTask(input: ScheduledTaskInput): Promise<string | null> {
    const api = window.electron?.scheduledTasks;
    if (!api) return null;
    const current = captureAccountContext(() => store.getState().auth);

    try {
      const result = await api.create(input);
      if (!current()) return null;
      if (result.success && result.task) {
        if (hasTaskDataAnomaly(result.task)) {
          const msg = i18nService
            .t('scheduledTasksDataAnomalyWarning')
            .replace('{name}', result.task.name);
          showToast(msg);
        }
        store.dispatch(addTask(result.task));
        return result.task.id;
      } else {
        throw new Error(result.error || 'Failed to create task');
      }
    } catch (err: unknown) {
      if (!current()) return null;
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      throw err;
    }
  }

  async updateTaskById(id: string, input: Partial<ScheduledTaskInput>): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;
    const current = captureAccountContext(() => store.getState().auth);

    try {
      const result = await api.update(id, input);
      if (!current()) return;
      if (result.success && result.task) {
        store.dispatch(updateTask(result.task));
      } else if (!result.success) {
        const errorMsg = result.error || 'Failed to update task';
        store.dispatch(setError(errorMsg));
        throw new Error(errorMsg);
      }
    } catch (err: unknown) {
      if (!current()) return;
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      throw err;
    }
  }

  async deleteTask(id: string, options?: DeleteScheduledTaskOptions): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;
    const current = captureAccountContext(() => store.getState().auth);

    try {
      const result = await api.delete(id, options);
      if (!current()) return;
      if (!result?.success) {
        throw new Error(result?.error || 'Failed to delete task');
      }
      store.dispatch(removeTask(id));
      void this.refreshNotices();
      if (options?.deleteSessions && (result.deletedSessionsCount ?? 0) > 0) {
        void import('./cowork').then(mod => mod.coworkService.loadSessions()).catch(() => undefined);
      }
    } catch (err: unknown) {
      if (!current()) return;
      const message = err instanceof Error ? err.message : String(err);
      showToast(`${i18nService.t('scheduledTasksDeleteFailed')}: ${message}`);
      store.dispatch(setError(message));
      throw err;
    }
  }

  async deleteTasks(ids: string[], options?: DeleteScheduledTaskOptions): Promise<number> {
    const api = window.electron?.scheduledTasks;
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (!api || uniqueIds.length === 0) return 0;
    const current = captureAccountContext(() => store.getState().auth);
    let deleted = 0;
    let deletedSessions = 0;
    for (const id of uniqueIds) {
      if (!current()) break;
      try {
        const result = await api.delete(id, options);
        if (result?.success) {
          deleted += 1;
          deletedSessions += result.deletedSessionsCount ?? 0;
          if (current()) store.dispatch(removeTask(id));
        }
      } catch {
        // Continue deleting remaining tasks; refresh below reconciles state.
      }
    }
    if (current()) {
      void this.refreshNotices();
      if (deleted < uniqueIds.length) {
        showToast(i18nService.t('scheduledTasksClearFinishedPartial'));
        await this.loadTasks();
      }
      if (deletedSessions > 0) {
        void import('./cowork').then(mod => mod.coworkService.loadSessions()).catch(() => undefined);
      }
    }
    return deleted;
  }

  async toggleTask(id: string, enabled: boolean): Promise<string | null> {
    const api = window.electron?.scheduledTasks;
    if (!api) return null;
    const current = captureAccountContext(() => store.getState().auth);

    const previous = store.getState().scheduledTask.tasks.find(t => t.id === id);
    // Optimistic: flip the switch immediately so it reacts to the tap, then
    // reconcile with the authoritative task (or roll back) once the call lands.
    if (previous) {
      store.dispatch(updateTask({ ...previous, enabled }));
    }
    try {
      const result = await api.toggle(id, enabled);
      if (!current()) return null;
      if (!result.success) {
        throw new Error(result.error || 'Failed to toggle task');
      }
      if (result.task) {
        store.dispatch(updateTask(result.task));
      }
      return result.warning ?? null;
    } catch (err: unknown) {
      if (!current()) return null;
      if (previous) {
        store.dispatch(updateTask(previous));
      }
      const message = err instanceof Error ? err.message : String(err);
      showToast(`${i18nService.t('scheduledTasksToggleFailed')}: ${message}`);
      store.dispatch(setError(message));
      throw err;
    }
  }

  async runManually(id: string): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;
    const current = captureAccountContext(() => store.getState().auth);

    const task = store.getState().scheduledTask.tasks.find(t => t.id === id);
    // Optimistic: flip the task to "running" right away so the button/status
    // react instantly instead of waiting for the next gateway status poll.
    store.dispatch(markTaskRunning(id));
    try {
      const result = await api.runManually(id);
      if (!current()) return;
      if (!result?.success) {
        throw new Error(result?.error || 'Failed to run task');
      }
      const name = task?.name?.trim();
      showToast(
        name
          ? i18nService.t('scheduledTasksRunStartedToast').replace('{name}', name)
          : i18nService.t('scheduledTasksRunStartedToastGeneric'),
      );
    } catch (err: unknown) {
      if (!current()) return;
      const message = err instanceof Error ? err.message : String(err);
      showToast(`${i18nService.t('scheduledTasksRunFailed')}: ${message}`);
      store.dispatch(setError(message));
      // Roll back the optimistic running state.
      void this.loadTasks();
      throw err;
    }
  }

  async stopTask(id: string): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;
    const current = captureAccountContext(() => store.getState().auth);

    try {
      await api.stop(id);
    } catch (err: unknown) {
      if (!current()) return;
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      throw err;
    }
  }

  async loadRuns(taskId: string, limit = 20, offset?: number, filter?: RunFilter): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    const current = captureAccountContext(() => store.getState().auth);
    const requestId = (this.runRequestIds.get(taskId) ?? 0) + 1;
    this.runRequestIds.set(taskId, requestId);
    try {
      const result = await api.listRuns(taskId, limit, offset, filter);
      if (!current() || this.runRequestIds.get(taskId) !== requestId) return;
      if (result.success && result.runs) {
        const hasMore = result.runs.length >= limit;
        if (offset && offset > 0) {
          store.dispatch(appendRuns({ taskId, runs: result.runs, hasMore }));
        } else {
          store.dispatch(setRuns({ taskId, runs: result.runs, hasMore }));
        }
      }
    } catch (err: unknown) {
      if (!current() || this.runRequestIds.get(taskId) !== requestId) return;
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
    }
  }

  async loadAllRuns(limit?: number, offset?: number, filter?: RunFilter): Promise<void> {
    const api = window.electron?.scheduledTasks;
    if (!api) return;

    const isInitialRequest = !offset || offset <= 0;
    if (isInitialRequest) {
      this.lastAllRunsRequest = { limit, filter };
      store.dispatch(setAllRunsStatus(ScheduledTaskDataStatus.Loading));
    }
    const current = captureAccountContext(() => store.getState().auth);
    const requestId = this.allRunsRequestId + 1;
    this.allRunsRequestId = requestId;
    try {
      console.debug('[ScheduledTasks] loading all run history', {
        limit,
        offset,
        initial: isInitialRequest,
        filter: describeRunFilter(filter),
      });
      const result = await api.listAllRuns(limit, offset, filter);
      if (!current() || this.allRunsRequestId !== requestId) return;
      if (result.ready === false) {
        console.debug('[ScheduledTasks] all run history request deferred; gateway is not ready', {
          limit,
          offset,
          filter: describeRunFilter(filter),
        });
        store.dispatch(setAllRunsStatus(ScheduledTaskDataStatus.Starting));
        return;
      }
      if (result.success && result.runs) {
        const hasMore = (result.runs as unknown[]).length >= (limit ?? 50);
        console.debug('[ScheduledTasks] loaded all run history', {
          limit,
          offset,
          returnedCount: result.runs.length,
          hasMore,
          filter: describeRunFilter(filter),
        });
        if (offset && offset > 0) {
          store.dispatch(appendAllRuns({ runs: result.runs, hasMore }));
        } else {
          store.dispatch(setAllRuns({ runs: result.runs, hasMore }));
        }
      } else if (isInitialRequest) {
        const message = result.error || 'Failed to load scheduled task history';
        console.warn('[ScheduledTasks] all run history request failed', {
          limit,
          offset,
          filter: describeRunFilter(filter),
          error: message,
        });
        store.dispatch(setAllRunsError(message));
      }
    } catch (err: unknown) {
      if (!current() || this.allRunsRequestId !== requestId) return;
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[ScheduledTasks] all run history request threw', {
        limit,
        offset,
        filter: describeRunFilter(filter),
        error: message,
      });
      if (isInitialRequest) {
        store.dispatch(setAllRunsError(message));
      }
      store.dispatch(setError(message));
    }
  }

  async getStorageSummary(): Promise<ScheduledTaskStorageSummary | null> {
    const result = await window.electron?.scheduledTasks?.getStorageSummary?.();
    return result?.success && result.summary ? result.summary : null;
  }

  async cleanStorage(): Promise<ScheduledTaskStorageCleanResult | null> {
    const result = await window.electron?.scheduledTasks?.cleanStorage?.();
    if (!result?.success || !result.summary) return null;
    if ((result.deletedArchiveSessions ?? 0) > 0 || (result.deletedOrphanSessions ?? 0) > 0) {
      void import('./cowork').then(mod => mod.coworkService.loadSessions()).catch(() => undefined);
    }
    if ((result.prunedRuns ?? 0) > 0 || (result.prunedNotices ?? 0) > 0 || (result.deletedExpiredOneShotTasks ?? 0) > 0) {
      void this.refreshNotices();
    }
    return {
      deletedArchiveSessions: result.deletedArchiveSessions ?? 0,
      deletedOrphanSessions: result.deletedOrphanSessions ?? 0,
      prunedRuns: result.prunedRuns ?? 0,
      prunedNotices: result.prunedNotices ?? 0,
      deletedExpiredOneShotTasks: result.deletedExpiredOneShotTasks ?? 0,
      evictedSessionIds: result.evictedSessionIds ?? [],
      bytesReclaimed: result.bytesReclaimed ?? 0,
      vacuumed: Boolean(result.vacuumed),
      deferredVacuum: Boolean(result.deferredVacuum),
      summary: result.summary,
    };
  }

  async getRetentionPolicy(): Promise<ScheduledTaskRetentionSettings | null> {
    const result = await window.electron?.scheduledTasks?.getRetentionPolicy?.();
    return result?.success && result.settings ? result.settings : null;
  }

  async setRetentionPolicy(policy: ScheduledTaskRetentionPolicy): Promise<ScheduledTaskRetentionSettings | null> {
    const result = await window.electron?.scheduledTasks?.setRetentionPolicy?.(policy);
    return result?.success && result.settings ? result.settings : null;
  }

  async listChannels(): Promise<ScheduledTaskChannelOption[]> {
    const api = window.electron?.scheduledTasks;
    if (!api?.listChannels) return [];

    try {
      const result = await api.listChannels();
      return result.success && result.channels ? result.channels : [];
    } catch (err: unknown) {
      store.dispatch(setError(err instanceof Error ? err.message : String(err)));
      return [];
    }
  }

  async listChannelConversations(
    channel: string,
    accountId?: string,
    filterAccountId?: string,
  ): Promise<ScheduledTaskConversationOption[]> {
    const api = window.electron?.scheduledTasks;
    if (!api?.listChannelConversations) return [];

    try {
      const result = await api.listChannelConversations(channel, accountId, filterAccountId);
      return result.success && result.conversations ? result.conversations : [];
    } catch {
      return [];
    }
  }
}

export const scheduledTaskService = new ScheduledTaskService();
