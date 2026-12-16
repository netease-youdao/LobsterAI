import { randomUUID } from 'crypto';
import { Worker } from 'worker_threads';

import type { RemoteDisplayHealthInput, RemoteDisplayHealthResult } from './remoteDisplayHealth';
import type { DisplayRequest, DisplayResponse } from './remoteDisplaySupervisorWorker';
import type { OwnershipContentSyncInput, OwnershipContentSyncSnapshot } from './remoteOwnershipContentSync';
import { remotePerformance, RemotePerformanceEvent as Event, RemotePerformanceOutcome as Outcome, RemotePerformanceReason as Reason, RemotePerformanceStage } from './remotePerformanceLog';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

const stage = RemotePerformanceStage.DisplayWorker;
const limits = { startupMs: 60_000, idleMs: 30_000, jobs: 120, retryMs: 5000, maxRetryMs: 30_000 } as const;
interface Supervisor {
  worker: Worker;
  pid?: number;
  timer?: NodeJS.Timeout;
  stopping: boolean;
  exited: Promise<void>;
  jobs: number;
}
interface ActiveRead {
  dispatch(): void;
  receive(id: string, result: unknown): void;
  fail(reason: Reason): void;
}
type DisplayInput = RemoteDisplayHealthInput | OwnershipContentSyncInput;
type DisplayResult = RemoteDisplayHealthResult | OwnershipContentSyncSnapshot;

/** A single guarded, reusable read-only child per display lane. All process operations
 * run in the supervisor thread. No expired read is queued behind a slow fork. */
export class RemoteDisplayJob {
  private session?: Supervisor;
  private active?: ActiveRead;
  private disposed = false;
  private retryAt = 0;
  private retryMs: number = limits.retryMs;

  constructor(
    private readonly filename = remoteWorkerPath(RemoteWorkerFile.DisplaySupervisor),
    private readonly timeoutMs = 5000,
  ) {}

  private start(): Supervisor {
    const startedAt = performance.now();
    const worker = new Worker(this.filename, { execArgv: [] });
    const exited = new Promise<void>(resolve => worker.once('exit', () => resolve()));
    const session: Supervisor = { worker, exited, stopping: false, jobs: 0 };
    this.session = session;
    session.timer = setTimeout(() => this.retire(session), limits.startupMs);
    worker.on('message', (response: DisplayResponse) => {
      if (session.stopping) return;
      if ('workerPid' in response) {
        session.pid = response.workerPid;
        remotePerformance.event(stage, Event.Spawn, {
          workerPid: session.pid, reason: Reason.Spawn, elapsedMs: performance.now() - startedAt,
        });
        clearTimeout(session.timer);
        // A slow startup can outlive the original read. Keep the empty process for
        // the next visible refresh, without replaying the timed-out request.
        this.retryAt = 0;
        if (this.active) this.active.dispatch();
        else this.idle(session);
      } else {
        this.active?.receive(response.jobId, response.result);
      }
    });
    worker.once('error', () => this.active?.fail(Reason.ChildError));
    worker.once('exit', exitCode => {
      clearTimeout(session.timer);
      remotePerformance.event(stage, Event.Exit, { workerPid: session.pid, exitCode, reason: Reason.WorkerExit });
      this.session = undefined;
      this.active?.fail(Reason.WorkerExit);
    });
    return session;
  }

  private idle(session: Supervisor): void {
    if (session.jobs >= limits.jobs) return this.retire(session);
    session.timer = setTimeout(() => this.retire(session), limits.idleMs);
    session.timer.unref();
  }

  private retire(session: Supervisor): void {
    if (session.stopping) return;
    session.stopping = true;
    clearTimeout(session.timer);
    // Do not terminate the thread in the middle of fork. It must reap its child.
    session.worker.postMessage(null);
  }

  reset(): void {
    this.active?.fail(Reason.Aborted);
    if (this.session) this.retire(this.session);
    this.retryAt = 0;
    this.retryMs = limits.retryMs;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.reset();
    await this.session?.exited;
  }

  run(input: OwnershipContentSyncInput, signal: AbortSignal, current: () => boolean): Promise<OwnershipContentSyncSnapshot | null>;
  run(input: RemoteDisplayHealthInput, signal: AbortSignal, current: () => boolean): Promise<RemoteDisplayHealthResult | null>;
  async run(input: DisplayInput, signal: AbortSignal, current: () => boolean): Promise<DisplayResult | null> {
    const startedAt = performance.now();
    const valid = (): boolean => {
      try { return !this.disposed && !signal.aborted && current(); } catch { return false; }
    };
    if (this.active || this.session?.stopping || startedAt < this.retryAt || !valid()) return null;
    if (Buffer.byteLength(JSON.stringify(input)) > 64 * 1024) return null;
    const deadline = startedAt + this.timeoutMs;
    const jobId = randomUUID();
    const finish = remotePerformance.begin(stage);
    let session: Supervisor;
    try { session = this.session ?? this.start(); }
    catch {
      this.backoff();
      finish(Outcome.Failed, { reason: Reason.Spawn });
      return null;
    }

    return new Promise(resolve => {
      let sent = false;
      const complete = (reason: Reason, result?: DisplayResult): void => {
        if (this.active !== read) return;
        this.active = undefined;
        clearTimeout(timer);
        clearInterval(guard);
        signal.removeEventListener('abort', cancel);
        const cancelled = reason === Reason.Aborted || reason === Reason.ContextChanged;
        finish(result ? Outcome.Succeeded : cancelled ? Outcome.Cancelled : Outcome.Failed, { workerPid: session.pid, reason });
        if (result) {
          this.retryMs = limits.retryMs;
          this.idle(session);
          resolve(result);
          return;
        }
        if (!cancelled) this.backoff();
        if (!sent && reason === Reason.Timeout) {
          // Only an empty startup can remain in flight. The slot is still owned by
          // this supervisor so subsequent requests cannot spawn another process.
          if (session.pid) this.idle(session);
          resolve(null);
          return;
        }
        this.retire(session);
        // Do not release a cancelled read while it may hold a SQLite transaction.
        void session.exited.then(() => resolve(null));
      };
      const cancel = (): void => complete(Reason.Aborted);
      const read: ActiveRead = {
        dispatch: () => {
          if (!valid()) return complete(Reason.ContextChanged);
          if (performance.now() >= deadline) return complete(Reason.Timeout);
          clearTimeout(session.timer);
          session.jobs++;
          sent = true;
          try { session.worker.postMessage({ jobId, input, deadline } satisfies DisplayRequest); }
          catch { complete(Reason.IpcError); }
        },
        receive: (id, result) => {
          if (id !== jobId || !sent || !result) return complete(Reason.InvalidResult);
          if (!valid()) return complete(Reason.ContextChanged);
          if (performance.now() >= deadline) return complete(Reason.Timeout);
          complete(Reason.None, result as DisplayResult);
        },
        fail: complete,
      };
      this.active = read;
      const timer = setTimeout(() => complete(Reason.Timeout), Math.max(0, deadline - performance.now()));
      const guard = setInterval(() => { if (!valid()) complete(Reason.ContextChanged); }, 100);
      signal.addEventListener('abort', cancel, { once: true });
      if (session.pid) read.dispatch();
    });
  }

  private backoff(): void {
    this.retryAt = performance.now() + this.retryMs;
    this.retryMs = Math.min(limits.maxRetryMs, this.retryMs * 2);
  }
}
