import type Database from 'better-sqlite3';

import { RemoteHistoryJob } from './remoteHistoryJob';
import { type LiveProjection, type LiveProjectionInput, projectLiveMessage } from './remoteLiveProjection';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

const liveOptions = { memoryMb: 96, prefix: 'REMOTE_LIVE_ENCODER', resultLimitBytes: 128 * 1024, keepAliveMs: 30_000, maxJobs: 32 } as const;

export class RemoteLiveProjectionJob {
  private readonly encoder = new RemoteHistoryJob();
  private running = false;
  private generation = 0;
  private retryAt = 0;
  private failures = 0;

  constructor(private readonly workerPath = remoteWorkerPath(RemoteWorkerFile.LiveProjection), private readonly timeoutMs = 2000) {}

  cancel(): void {
    this.generation++;
    this.encoder.cancel();
  }

  dispose(): Promise<void> { this.cancel(); return this.encoder.dispose(); }

  private backoff(): void {
    this.failures = Math.min(4, this.failures + 1);
    this.retryAt = performance.now() + Math.min(30_000, 5_000 * 2 ** (this.failures - 1));
  }

  /** Called before claiming an object. Never hold a recovery claim, session
   * snapshot or publisher turn while waiting for the OS to start a process. */
  ensureReady(db: Database.Database, wake: () => void): boolean {
    if (db.name === ':memory:') return true;
    if (this.running || performance.now() < this.retryAt) return false;
    if (this.encoder.isReady(this.workerPath, liveOptions.memoryMb)) return true;
    const generation = this.generation;
    this.running = true;
    void this.encoder.warm(this.workerPath, {
      ...liveOptions, timeoutMs: this.timeoutMs, current: () => db.open && generation === this.generation,
    }).then(() => {
      this.running = false;
      if (generation === this.generation && db.open) wake();
    }, () => {
      this.running = false;
      if (generation === this.generation && db.open) this.backoff();
    });
    return false;
  }

  async project(db: Database.Database, input: LiveProjectionInput, current: () => boolean = () => true): Promise<LiveProjection | null> {
    if (this.running) throw new Error('REMOTE_LIVE_ENCODER_BUSY');
    if (db.name === ':memory:') return projectLiveMessage(db, input);
    this.running = true;
    const generation = this.generation;
    try {
      const projection = await this.encoder.run<LiveProjection | null>(this.workerPath, input, {
        ...liveOptions, timeoutMs: this.timeoutMs, current: () => db.open && generation === this.generation && current(),
      });
      this.failures = this.retryAt = 0;
      return projection;
    } catch (error) {
      if (generation === this.generation && error instanceof Error && /^REMOTE_LIVE_ENCODER_(?:BUDGET|WORKER_EXIT)$/u.test(error.message)) this.backoff();
      throw error;
    } finally { this.running = false; }
  }
}
