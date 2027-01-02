import type { ForkOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';

import { RemoteWorkerFile, remoteWorkerPath } from '../remote/remoteWorkerPath';

type Launch = { fork: string; options: ForkOptions }
  | {
    executable: string;
    args: string[];
    options: {
      cwd?: string;
      env: NodeJS.ProcessEnv;
      windowsHide: boolean;
      stdio?: Array<'ignore' | 'pipe'>;
    };
  };
type Notice = { spawned: { pid: number; createMs: number } }
  | { closed: { code: number | null; signal: NodeJS.Signals | null; pipeTimeout?: boolean } }
  | { failure: { message: string; code?: string } }
  | { message: unknown };

export const PROCESS_START_TIMEOUT_MS = 60_000;

/** No OS child handles on the main loop. The owner retains its slot until exit,
 * including when stop was requested while the OS was still creating the child. */
export class SupervisedProcess extends EventEmitter {
  private readonly worker: Worker;
  private readonly cancelled = new Int32Array(new SharedArrayBuffer(4));
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly exited: Promise<void>;
  pid?: number;
  connected = false;
  closed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;

  constructor(launch: Launch, supervisorPath = remoteWorkerPath(RemoteWorkerFile.ProcessSupervisor)) {
    super();
    const hasIpc = 'fork' in launch;
    this.worker = new Worker(supervisorPath, {
      workerData: { launch, cancelled: this.cancelled }, execArgv: [], stdout: true, stderr: true,
    });
    this.stdout = this.worker.stdout;
    this.stderr = this.worker.stderr;
    this.exited = new Promise(resolve => this.once('exit', () => resolve()));
    let failed = false;
    const fail = (error: Error): void => {
      if (failed || this.stopping) return;
      failed = true;
      this.kill('SIGKILL');
      this.emit('error', error);
    };
    this.worker.on('error', fail);
    this.worker.on('message', (notice: Notice) => {
      if ('closed' in notice) {
        this.exitCode = notice.closed.code;
        this.signalCode = notice.closed.signal;
        this.connected = false;
        if (notice.closed.pipeTimeout) {
          console.warn(`[SupervisedProcess] Releasing open pipes after process exit pid=${this.pid}`);
        }
      } else if ('spawned' in notice) {
        this.pid = notice.spawned.pid;
        if (this.stopping) return;
        this.connected = hasIpc;
        this.emit('spawn', notice.spawned.createMs);
      } else if ('failure' in notice) {
        fail(Object.assign(new Error(notice.failure.message), { code: notice.failure.code }));
      } else if (!this.stopping) {
        this.emit('message', notice.message);
      }
    });
    this.worker.once('exit', () => {
      this.connected = false;
      this.closed = true;
      this.emit('exit', this.exitCode, this.signalCode);
    });
  }

  private get stopping(): boolean { return Atomics.load(this.cancelled, 0) !== 0; }

  send(message: unknown, budget?: { deadline: number; resultLimitBytes: number }): void {
    if (!this.connected) throw new Error('Supervised process IPC is closed');
    this.worker.postMessage({ message, ...budget });
  }

  kill(signal: NodeJS.Signals): void {
    if (this.closed) return;
    Atomics.store(this.cancelled, 0, 1);
    this.connected = false;
    this.worker.postMessage({ signal });
  }
}
