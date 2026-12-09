import { type ChildProcess, fork } from 'child_process';
import { randomUUID } from 'crypto';

import { remotePerformance, RemotePerformanceEvent as PerformanceEvent, RemotePerformanceOutcome as PerformanceOutcome, RemotePerformanceReason as PerformanceReason, RemotePerformanceStage as PerformanceStage } from './remotePerformanceLog';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

interface HistoryReply<T> { jobId: string; result?: T; error?: string }
interface IdleWorker {
  child: ChildProcess;
  workerPath: string;
  memoryMb: number;
  jobs: number;
  timer: NodeJS.Timeout;
  onExit: () => void;
  onError: () => void;
}
/** Encoding has a separate OS process: native heap failure and cancellation cannot kill the control runtime. */
export class RemoteHistoryJob {
  private child: ChildProcess | null = null;
  private idle: IdleWorker | null = null;
  private disposed = false;
  private cancelCurrent: (() => void) | null = null;
  constructor(private readonly guardPath = remoteWorkerPath(RemoteWorkerFile.HistoryGuard)) {}
  cancel(): void { this.cancelCurrent?.(); }

  private retireIdle(): Promise<void> {
    const idle = this.idle;
    if (!idle) return Promise.resolve();
    this.idle = null;
    clearTimeout(idle.timer);
    idle.child.off('exit', idle.onExit);
    idle.child.off('error', idle.onError);
    if (!idle.child.pid || idle.child.exitCode !== null || idle.child.signalCode !== null) return Promise.resolve();
    const closed = new Promise<void>(resolve => idle.child.once('close', () => resolve()));
    idle.child.kill('SIGKILL');
    return closed;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    const retire = this.retireIdle();
    const child = this.child;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return retire;
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    this.cancel();
    return Promise.all([retire, closed]).then((): void => undefined);
  }

  run<T>(workerPath: string, input: unknown, options: {
    timeoutMs: number; memoryMb: number; current: () => boolean; prefix: 'REMOTE_PROJECTION' | 'REMOTE_IMPORT' | 'REMOTE_LIVE_ENCODER' | 'REMOTE_DISPLAY_HEALTH';
    resultLimitBytes?: number; keepAliveMs?: number; maxJobs?: number;
  }): Promise<T> {
    const current = (): boolean => { try { return options.current(); } catch { return false; } };
    if (this.disposed || this.child || !current()) return Promise.reject(new Error(`${options.prefix}_CONTEXT_CHANGED`));
    if (Buffer.byteLength(JSON.stringify(input)) > 64 * 1024) return Promise.reject(new Error(`${options.prefix}_BUDGET`));
    return new Promise((resolve, reject) => {
      const jobId = randomUUID();
      const stage = options.prefix === 'REMOTE_PROJECTION' ? PerformanceStage.ProjectionWorker : options.prefix === 'REMOTE_IMPORT' ? PerformanceStage.ImportWorker
        : options.prefix === 'REMOTE_LIVE_ENCODER' ? PerformanceStage.LiveWorker : PerformanceStage.DisplayWorker;
      const startedAt = performance.now(), finishDiagnostic = remotePerformance.begin(stage);
      let child: ChildProcess;
      let jobs = 1;
      const pooled = this.idle;
      if (pooled && pooled.workerPath === workerPath && pooled.memoryMb === options.memoryMb
        && pooled.child.connected && pooled.child.exitCode === null && pooled.child.signalCode === null) {
        this.idle = null;
        clearTimeout(pooled.timer);
        pooled.child.off('exit', pooled.onExit);
        pooled.child.off('error', pooled.onError);
        child = pooled.child;
        jobs = pooled.jobs + 1;
      } else {
        if (pooled) void this.retireIdle();
        try { child = fork(workerPath, [], {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          execArgv: [`--max-old-space-size=${options.memoryMb}`, '--require', this.guardPath],
          // fd 4 belongs to this exact parent lifetime, avoiding PID reuse and orphan writers.
          stdio: ['ignore', 'ignore', 'ignore', 'ipc', 'overlapped'], serialization: 'json',
        }); } catch (error) { finishDiagnostic(PerformanceOutcome.Failed, { reason: PerformanceReason.Spawn }); throw error; }
        remotePerformance.event(stage, PerformanceEvent.Spawn, { workerPid: child.pid, reason: PerformanceReason.Spawn });
      }
      this.child = child;
      let settled = false, killStartedAt: number | undefined;
      const keepAliveMs = options.keepAliveMs && options.keepAliveMs > 0 ? options.keepAliveMs : 0;
      const maxJobs = options.maxJobs && options.maxJobs > 0 ? options.maxJobs : 32;
      const onMessage = (message: HistoryReply<T>): void => {
        if (!message || message.jobId !== jobId || Buffer.byteLength(JSON.stringify(message)) > (options.resultLimitBytes ?? 2 * 1024 * 1024))
          finish(new Error(`${options.prefix}_INVALID_RESULT`), undefined, PerformanceReason.InvalidResult);
        else if (message.error) finish(new Error(message.error), undefined, PerformanceReason.ChildError);
        else if (!Object.prototype.hasOwnProperty.call(message, 'result')) finish(new Error(`${options.prefix}_INVALID_RESULT`), undefined, PerformanceReason.InvalidResult);
        else finish(null, message.result);
      };
      const onError = (error: Error): void => { finish(error, undefined, PerformanceReason.ChildError); };
      const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
        remotePerformance.event(stage, PerformanceEvent.Exit, { workerPid: child.pid, exitCode: code ?? undefined, elapsedMs: performance.now() - startedAt,
          ...(killStartedAt !== undefined ? { killToExitMs: performance.now() - killStartedAt } : {}), reason: PerformanceReason.WorkerExit });
        finish(new Error(`${options.prefix}_${signal === 'SIGABRT' ? 'BUDGET' : 'WORKER_EXIT'}`), undefined, signal === 'SIGABRT' ? PerformanceReason.Budget : PerformanceReason.WorkerExit);
      };
      const finish = (error: Error | null, value?: T, reason: PerformanceReason = PerformanceReason.None): void => {
        if (settled) return;
        settled = true; clearTimeout(timer); clearInterval(guard);
        child.off('message', onMessage);
        child.off('error', onError);
        if (reason === PerformanceReason.Aborted || reason === PerformanceReason.ContextChanged) remotePerformance.event(stage, PerformanceEvent.Instant,
          { workerPid: child.pid, reason, outcome: PerformanceOutcome.Cancelled, elapsedMs: performance.now() - startedAt });
        const complete = (): void => {
          if (this.child === child) { this.child = null; this.cancelCurrent = null; }
          const fields = { workerPid: child.pid, reason, ...(killStartedAt !== undefined ? { exitWaitMs: performance.now() - killStartedAt } : {}) };
          if (error) {
            finishDiagnostic(reason === PerformanceReason.Aborted || reason === PerformanceReason.ContextChanged ? PerformanceOutcome.Cancelled : PerformanceOutcome.Failed, fields);
            reject(error);
          } else if (!current()) {
            finishDiagnostic(PerformanceOutcome.Cancelled, { ...fields, reason: PerformanceReason.ContextChanged });
            reject(new Error(`${options.prefix}_CONTEXT_CHANGED`));
          } else { finishDiagnostic(PerformanceOutcome.Succeeded, fields); resolve(value!); }
        };
        const canReuse = !error && !this.disposed && keepAliveMs > 0 && jobs < maxJobs && current()
          && child.connected && child.exitCode === null && child.signalCode === null;
        if (canReuse) {
          child.off('exit', onExit);
          const onIdleCleanup = (): void => {
            if (this.idle?.child === child) {
              clearTimeout(this.idle.timer);
              this.idle = null;
            }
          };
          const idleTimer = setTimeout(() => { void this.retireIdle(); }, keepAliveMs);
          idleTimer.unref?.();
          child.once('exit', onIdleCleanup);
          child.once('error', onIdleCleanup);
          this.idle = { child, workerPath, memoryMb: options.memoryMb, jobs, timer: idleTimer, onExit: onIdleCleanup, onError: onIdleCleanup };
          complete();
          return;
        }
        // Do not release the encoding lane while a timed-out child is still consuming memory or holding a read transaction.
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) complete();
        else { child.once('exit', complete); killStartedAt = performance.now(); child.kill('SIGKILL'); }
      };
      const timer = setTimeout(() => finish(new Error(`${options.prefix}_BUDGET`), undefined, PerformanceReason.Timeout), options.timeoutMs);
      const guard = setInterval(() => { if (!current()) finish(new Error(`${options.prefix}_CONTEXT_CHANGED`), undefined, PerformanceReason.ContextChanged); }, 100);
      this.cancelCurrent = () => finish(new Error(`${options.prefix}_CONTEXT_CHANGED`), undefined, PerformanceReason.Aborted);
      child.once('message', onMessage);
      child.once('error', onError);
      child.once('exit', onExit);
      child.send({ type: 'remote.history.job', jobId, input }, error => { if (error) finish(error, undefined, PerformanceReason.IpcError); });
    });
  }
}
