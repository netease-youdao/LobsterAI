import { randomUUID } from 'crypto';

import { PROCESS_START_TIMEOUT_MS, SupervisedProcess } from '../libs/supervisedProcess';
import { historyChildOptions, RemoteHistoryCommand } from './remoteHistoryChild';
import { remotePerformance, RemotePerformanceEvent as PerformanceEvent, RemotePerformanceOutcome as PerformanceOutcome, RemotePerformanceReason as PerformanceReason, RemotePerformanceStage as PerformanceStage } from './remotePerformanceLog';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

const stages = {
  REMOTE_PROJECTION: PerformanceStage.ProjectionWorker,
  REMOTE_IMPORT: PerformanceStage.ImportWorker,
  REMOTE_LIVE_ENCODER: PerformanceStage.LiveWorker,
  REMOTE_DISPLAY_HEALTH: PerformanceStage.DisplayWorker,
} as const;
interface JobOptions {
  timeoutMs: number; memoryMb: number; current: () => boolean; prefix: keyof typeof stages;
  resultLimitBytes?: number; keepAliveMs?: number; maxJobs?: number;
}
interface HistoryReply<T> { jobId: string; result?: T; error?: string }
interface Session {
  child: SupervisedProcess;
  workerPath: string;
  memoryMb: number;
  jobs: number;
  idleTimer?: NodeJS.Timeout;
  killStartedAt?: number;
}

/** SQLite and encoding remain in an independently killable process. The main
 * thread owns admission and context checks, never the OS process handle. */
export class RemoteHistoryJob {
  private session: Session | null = null;
  private disposed = false;
  private cancelCurrent: (() => void) | null = null;

  constructor(
    private readonly guardPath = remoteWorkerPath(RemoteWorkerFile.HistoryGuard),
    private readonly supervisorPath = remoteWorkerPath(RemoteWorkerFile.ProcessSupervisor),
    private readonly startupMs = PROCESS_START_TIMEOUT_MS,
  ) {}

  cancel(): void {
    if (this.cancelCurrent) this.cancelCurrent();
    else if (this.session) void this.retire(this.session);
  }

  private retire(session: Session): Promise<void> {
    clearTimeout(session.idleTimer);
    if (!session.child.closed && session.killStartedAt === undefined) {
      session.killStartedAt = performance.now();
      session.child.kill('SIGKILL');
    }
    return session.child.exited;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.cancel();
    return this.session ? this.retire(this.session) : Promise.resolve();
  }

  isReady(workerPath: string, memoryMb: number): boolean {
    const session = this.session;
    return !!session?.idleTimer && session.child.connected && !this.disposed
      && session.workerPath === workerPath && session.memoryMb === memoryMb;
  }

  /** No job, credentials or database path are queued behind a slow startup. */
  warm(workerPath: string, options: JobOptions): Promise<void> {
    return this.execute(workerPath, options);
  }

  run<T>(workerPath: string, input: unknown, options: JobOptions): Promise<T> {
    if (Buffer.byteLength(JSON.stringify(input)) > 64 * 1024) return Promise.reject(new Error(`${options.prefix}_BUDGET`));
    return this.execute(workerPath, options, { input });
  }

  private execute<T>(workerPath: string, options: JobOptions, job?: { input: unknown }): Promise<T> {
    const current = (): boolean => { try { return !this.disposed && options.current(); } catch { return false; } };
    const contextError = (): Error => new Error(`${options.prefix}_CONTEXT_CHANGED`);
    const workerExit = (): Error => new Error(`${options.prefix}_WORKER_EXIT`);
    if (this.cancelCurrent || !current()) return Promise.reject(contextError());
    const previous = this.session;
    if (previous && !this.isReady(workerPath, options.memoryMb)) {
      // A timed-out OS call may outlive the startup budget. Keep its seat
      // reserved without making the next caller wait on the same OS call.
      if (previous.killStartedAt !== undefined && !previous.child.pid) return Promise.reject(workerExit());
      return this.retire(previous).then(() => this.execute(workerPath, options, job));
    }
    const stage = stages[options.prefix];
    const startedAt = performance.now(), finishDiagnostic = remotePerformance.begin(stage);
    let session: Session;
    if (previous) {
      clearTimeout(previous.idleTimer);
      previous.idleTimer = undefined;
      session = previous;
    } else {
      const config = historyChildOptions(this.guardPath, options.memoryMb);
      config.env!.LOBSTERAI_HISTORY_READY = '1';
      let child: SupervisedProcess;
      try { child = new SupervisedProcess({ fork: workerPath, options: config }, this.supervisorPath); }
      catch {
        finishDiagnostic(PerformanceOutcome.Failed, { reason: PerformanceReason.Spawn });
        return Promise.reject(workerExit());
      }
      session = { child, workerPath, memoryMb: options.memoryMb, jobs: 0 };
      this.session = session;
      child.once('spawn', (syncMs: number) => remotePerformance.event(stage, PerformanceEvent.Spawn,
        { workerPid: child.pid, reason: PerformanceReason.Spawn, syncMs, elapsedMs: performance.now() - startedAt }));
      child.once('exit', (code: number | null) => {
        if (this.session === session) this.session = null;
        clearTimeout(session.idleTimer);
        remotePerformance.event(stage, PerformanceEvent.Exit, { workerPid: child.pid, exitCode: code ?? undefined,
          elapsedMs: performance.now() - startedAt, reason: PerformanceReason.WorkerExit,
          ...(session.killStartedAt !== undefined ? { killToExitMs: performance.now() - session.killStartedAt } : {}) });
      });
      // The supervisor also kills on errors received between requests.
      child.on('error', () => { void this.retire(session); });
    }
    const { child } = session;
    return new Promise<T>((resolve, reject) => {
      const jobId = randomUUID();
      let settled = false, deadline = 0;
      let timer: NodeJS.Timeout;
      const onError = (): void => finish(workerExit(), undefined, PerformanceReason.ChildError);
      const onExit = (_: number | null, signal: NodeJS.Signals | null): void => {
        if (signal === 'SIGABRT') finish(new Error(`${options.prefix}_BUDGET`), undefined, PerformanceReason.Budget);
        else if (deadline && performance.now() >= deadline) timeout();
        else finish(workerExit(), undefined, PerformanceReason.WorkerExit);
      };
      const timeout = (): void => finish(new Error(`${options.prefix}_BUDGET`), undefined, PerformanceReason.Timeout);
      const onMessage = (message: HistoryReply<T>): void => {
        if (performance.now() >= deadline) return timeout();
        if (!message || message.jobId !== jobId)
          finish(new Error(`${options.prefix}_INVALID_RESULT`), undefined, PerformanceReason.InvalidResult);
        else if (message.error) finish(new Error(message.error), undefined, PerformanceReason.ChildError);
        else if (!Object.hasOwn(message, 'result')) finish(new Error(`${options.prefix}_INVALID_RESULT`), undefined, PerformanceReason.InvalidResult);
        else finish(null, message.result);
      };
      const dispatch = (): void => {
        clearTimeout(timer);
        if (!current()) return finish(contextError(), undefined, PerformanceReason.ContextChanged);
        if (!job) return finish(null);
        session.jobs++;
        deadline = performance.now() + options.timeoutMs;
        timer = setTimeout(timeout, options.timeoutMs);
        child.once('message', onMessage);
        try {
          child.send({ type: RemoteHistoryCommand.Job, jobId, input: job.input },
            { deadline, resultLimitBytes: options.resultLimitBytes ?? 2 * 1024 * 1024 });
        }
        catch { finish(workerExit(), undefined, PerformanceReason.IpcError); }
      };
      const onReady = (message: { historyReady?: boolean }): void => {
        if (!child.connected || message?.historyReady !== true) return onError();
        remotePerformance.event(stage, PerformanceEvent.Ready,
          { workerPid: child.pid, reason: PerformanceReason.Ready, elapsedMs: performance.now() - startedAt });
        dispatch();
      };
      const finish = (error: Error | null, value?: T, reason: PerformanceReason = PerformanceReason.None): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(guard);
        child.off('message', onReady);
        child.off('message', onMessage);
        child.off('error', onError);
        child.off('exit', onExit);
        if (reason === PerformanceReason.Aborted || reason === PerformanceReason.ContextChanged) remotePerformance.event(stage, PerformanceEvent.Instant,
          { workerPid: child.pid, reason, outcome: PerformanceOutcome.Cancelled, elapsedMs: performance.now() - startedAt });
        const complete = (verified = false): void => {
          this.cancelCurrent = null;
          const fields = { workerPid: child.pid, reason, ...(session.killStartedAt !== undefined ? { exitWaitMs: performance.now() - session.killStartedAt } : {}) };
          if (error) {
            finishDiagnostic(reason === PerformanceReason.Aborted || reason === PerformanceReason.ContextChanged ? PerformanceOutcome.Cancelled : PerformanceOutcome.Failed, fields);
            reject(error);
          } else if (!verified && !current()) {
            finishDiagnostic(PerformanceOutcome.Cancelled, { ...fields, reason: PerformanceReason.ContextChanged });
            reject(contextError());
          } else { finishDiagnostic(PerformanceOutcome.Succeeded, fields); resolve(value!); }
        };
        if (!error && current() && child.connected && (options.keepAliveMs ?? 0) > 0 && session.jobs < (options.maxJobs ?? 32)) {
          session.idleTimer = setTimeout(() => { void this.retire(session); }, options.keepAliveMs);
          session.idleTimer.unref?.();
          complete(true);
        } else {
          // A timed-out writer may still hold SQLite locks. Never release the
          // slot or let the caller clean up its spool before the process exits.
          const exited = this.retire(session);
          if (!child.pid && reason === PerformanceReason.Timeout) complete();
          else void exited.then(() => complete());
        }
      };
      const guard = setInterval(() => { if (!current()) finish(contextError(), undefined, PerformanceReason.ContextChanged); }, 100);
      this.cancelCurrent = () => finish(contextError(), undefined, PerformanceReason.Aborted);
      child.once('error', onError);
      child.once('exit', onExit);
      if (previous) dispatch();
      else {
        timer = setTimeout(() => finish(workerExit(), undefined, PerformanceReason.Timeout), this.startupMs);
        child.once('message', onReady);
      }
    });
  }
}
