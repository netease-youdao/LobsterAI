import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { Worker } from 'worker_threads';

import type { RemoteOwner } from '../../shared/remote/constants';
import { RemoteFileReason } from '../../shared/remote/files';
import { RemoteTelemetryEvent as TelemetryEvent } from '../../shared/remote/telemetry';
import { perfBaseline, PerfFileSnapshotBackend } from '../libs/perfBaseline';
import {
  resolveRustFileSnapshotMode,
  RustBridgeFallbackReason,
  RustRolloutMode,
  RustSidecarDomainError,
  tryRunRustFileSnapshotOp,
} from '../libs/rustBridge';
import { remoteDiagnostics } from './remoteDiagnostics';
import { RemoteFileRequestError } from './remoteFileRetry';
import { captureRemoteTelemetry } from './remoteTelemetry';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

export const REMOTE_FILE_CACHE_BYTES = 200 * 1024 * 1024;
export interface RemoteFileSnapshot { path: string; sizeBytes: string; sha256?: string; identity: string; cacheIdentity?: string; validatedUtf8?: true }
export function remoteFileCacheDirectory(root: string, owner: RemoteOwner): string {
  return path.join(root, createHash('sha256').update(owner.userId).digest('hex'), createHash('sha256').update(owner.scopeKey).digest('hex'));
}
const Work = { Capture: 'capture', Verify: 'verify', Input: 'input', HtmlReferences: 'htmlReferences', HtmlBundle: 'htmlBundle' } as const;
type WorkKind = typeof Work[keyof typeof Work];

const MAX_PENDING_JOBS = 16;
const MAX_QUEUED_BYTES = 32 * 1024 * 1024;
const MAX_CONCURRENT_RUST_VERIFY = 4;
const QUEUE_TIMEOUT_MS = 120_000;

interface LockWaiter {
  start: () => void;
  cancel: () => void;
}

let worker: Worker | null = null;
let workerTelemetry: ReturnType<typeof captureRemoteTelemetry> | null = null;
let terminating = false;
let active: number | null = null;
let sequence = 0;
let admittedJobs = 0;
let admittedBytes = 0;
let rustActiveVerify = 0;
const verifyWaiters: LockWaiter[] = [];
let writeLocked = false;
const writeWaiters: LockWaiter[] = [];

interface FileWork {
  kind: WorkKind; args: unknown; cancel: SharedArrayBuffer; assertAllowed: () => void; cleanupPath?: string;
  resolve: (value: unknown) => void; reject: (error: Error) => void;
  enqueued: number; started: number | null; timer: ReturnType<typeof setTimeout>; guard: ReturnType<typeof setInterval>; bytes: number;
}
const pending = new Map<number, FileWork>();
const unavailable = (): Error => new RemoteFileRequestError(RemoteFileReason.Transfer);

function isWriteWork(kind: WorkKind): boolean {
  return kind === Work.Capture || kind === Work.Input || kind === Work.HtmlBundle;
}

/**
 * Main-process write serialization across BOTH Rust sidecar and TS worker paths.
 * Acquires synchronously when uncontended (preserving immediate worker dispatch),
 * and queues overlapping writes with 50ms authorization polling and bounded queue
 * timeout so `admit()` quota checks and disk writes never race while cancelled
 * or expired waiters fail fast without stalling or leaking queue budget.
 */
function withExclusiveWrite<T>(
  fn: (remainingQueueMs: number) => Promise<T>,
  assertAllowed: () => void,
  queueTimeoutMs = QUEUE_TIMEOUT_MS,
): Promise<T> {
  const release = (): void => {
    const next = writeWaiters.shift();
    if (next) {
      next.start();
    } else {
      writeLocked = false;
    }
  };
  if (!writeLocked) {
    writeLocked = true;
    try {
      return fn(queueTimeoutMs).finally(release);
    } catch (error) {
      release();
      return Promise.reject(error);
    }
  }
  const enqueuedAt = performance.now();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      clearInterval(guard);
    };
    const waiter: LockWaiter = {
      start: () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          assertAllowed();
        } catch (error) {
          release();
          reject(error instanceof Error ? error : unavailable());
          return;
        }
        const remainingQueueMs = Math.max(1, queueTimeoutMs - (performance.now() - enqueuedAt));
        try {
          fn(remainingQueueMs).finally(release).then(resolve, reject);
        } catch (error) {
          release();
          reject(error);
        }
      },
      cancel: () => {
        if (settled) return;
        settled = true;
        cleanup();
        const index = writeWaiters.indexOf(waiter);
        if (index >= 0) writeWaiters.splice(index, 1);
        reject(unavailable());
      },
    };
    const timer = setTimeout(() => waiter.cancel(), queueTimeoutMs);
    const guard = setInterval(() => {
      try { assertAllowed(); } catch { waiter.cancel(); }
    }, 50);
    writeWaiters.push(waiter);
  });
}

function acquireVerifyPermit(
  assertAllowed: () => void,
  queueTimeoutMs = QUEUE_TIMEOUT_MS,
): Promise<() => void> {
  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = verifyWaiters.shift();
      if (next) {
        next.start();
      } else {
        rustActiveVerify = Math.max(0, rustActiveVerify - 1);
      }
    };
  };
  if (rustActiveVerify < MAX_CONCURRENT_RUST_VERIFY) {
    rustActiveVerify += 1;
    return Promise.resolve(makeRelease());
  }
  return new Promise<() => void>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      clearInterval(guard);
    };
    const waiter: LockWaiter = {
      start: () => {
        if (settled) return;
        settled = true;
        cleanup();
        const release = makeRelease();
        try {
          assertAllowed();
        } catch (error) {
          release();
          reject(error instanceof Error ? error : unavailable());
          return;
        }
        resolve(release);
      },
      cancel: () => {
        if (settled) return;
        settled = true;
        cleanup();
        const index = verifyWaiters.indexOf(waiter);
        if (index >= 0) verifyWaiters.splice(index, 1);
        reject(unavailable());
      },
    };
    const timer = setTimeout(() => waiter.cancel(), queueTimeoutMs);
    const guard = setInterval(() => {
      try { assertAllowed(); } catch { waiter.cancel(); }
    }, 50);
    verifyWaiters.push(waiter);
  });
}

function settle(id: number, error: Error | null, value?: unknown): void {
  const item = pending.get(id); if (!item) return;
  pending.delete(id); clearTimeout(item.timer); clearInterval(item.guard);
  if (active === id) active = null;
  if (item.started !== null) {
    const elapsedMs = performance.now() - item.started;
    remoteDiagnostics.gauge('files.durationMs', elapsedMs);
    perfBaseline.recordFileSnapshotOp(PerfFileSnapshotBackend.TsWorker, item.kind, elapsedMs, item.bytes, !error);
  }
  remoteDiagnostics.record(error ? 'files.failed' : 'files.completed');
  if (error && item.cleanupPath) {
    // This job has not published a path. On termination this runs only after actual worker exit.
    void fs.promises.rm(item.cleanupPath, { force: true }).catch(() => remoteDiagnostics.record('files.failed')).finally(() => item.reject(error));
  } else if (error) item.reject(error); else item.resolve(value);
}
function exited(current: Worker): void {
  if (worker !== current) return;
  worker = null; terminating = false; workerTelemetry = null;
  if (active !== null) settle(active, unavailable());
  pump();
}
function failWorker(current: Worker, reason: string): void {
  if (worker !== current || terminating) return;
  terminating = true; remoteDiagnostics.record('worker.failed');
  workerTelemetry?.emit(TelemetryEvent.WorkerExit, { role: 'file', phase: 'cancelling', reason, outcome: 'failed' });
  // Keep the worker and its active allocation fenced until actual exit. Unsent jobs retain their own queue budget.
  void current.terminate().then(() => exited(current), () => {
    // A rejected terminate is not proof of exit. The exit listener remains the only release path.
    workerTelemetry?.emit(TelemetryEvent.WorkerExit, { role: 'file', phase: 'cancelling', reason: 'WORKER_TERMINATION_FAILED', outcome: 'failed' });
  });
}
function getWorker(): Worker {
  if (worker) return worker;
  const telemetry = captureRemoteTelemetry({ role: 'file', worker_instance_id: randomUUID() });
  let current: Worker;
  try { current = new Worker(remoteWorkerPath(RemoteWorkerFile.FileSnapshot)); }
  catch (error) { telemetry.emit(TelemetryEvent.WorkerExit, { phase: 'starting', reason: 'WORKER_SPAWN_ERROR' }); throw error; }
  workerTelemetry = telemetry;
  telemetry.emit(TelemetryEvent.WorkerRestart, { phase: 'starting', reason: 'STATE_CHANGED' });
  current.once('online', () => { if (worker === current) telemetry.emit(TelemetryEvent.WorkerRestart, { phase: 'ready', reason: 'STATE_CHANGED' }); });
  current.unref(); worker = current;
  current.on('message', (reply: { id: number; value?: unknown; error?: string; transient?: boolean }) => {
    if (worker !== current || terminating || active !== reply.id) return;
    const error = reply.error ? reply.transient ? new RemoteFileRequestError(reply.error) : new Error(reply.error) : null;
    settle(reply.id, error, reply.value); pump();
  });
  current.on('error', () => failWorker(current, 'WORKER_SPAWN_ERROR'));
  current.on('exit', () => exited(current));
  return current;
}
function cancel(id: number): void {
  const item = pending.get(id); if (!item) return;
  Atomics.store(new Int32Array(item.cancel), 0, 1);
  if (active !== id) { settle(id, unavailable()); pump(); return; }
  clearInterval(item.guard); clearTimeout(item.timer);
  // Cooperative cancellation is task-local. Terminate only when the running job cannot acknowledge it.
  item.timer = setTimeout(() => { if (worker && active === id) failWorker(worker, 'WORKER_WATCHDOG'); }, 1000);
}
function pump(): void {
  if (terminating || active !== null || !pending.size) return;
  const [id, item] = pending.entries().next().value!;
  try { item.assertAllowed(); }
  catch (error) { settle(id, error instanceof Error ? error : unavailable()); pump(); return; }
  let current: Worker;
  try { current = getWorker(); }
  catch { settle(id, unavailable()); pump(); return; }
  active = id; item.started = performance.now(); clearTimeout(item.timer);
  remoteDiagnostics.gauge('files.queueWaitMs', item.started - item.enqueued);
  item.timer = setTimeout(() => cancel(id), 30000);
  try { current.postMessage({ id, kind: item.kind, args: item.args, cancel: item.cancel }); }
  catch { failWorker(current, 'WORKER_IPC_FAILURE'); }
}
function runOnTsWorker(
  kind: WorkKind,
  args: unknown,
  assertAllowed: () => void,
  bytes = 0,
  cleanupPath?: string,
  queueTimeoutMs = QUEUE_TIMEOUT_MS,
): Promise<unknown> {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => cancel(id), queueTimeoutMs);
    const guard = setInterval(() => { try { assertAllowed(); } catch { cancel(id); } }, 50);
    pending.set(id, { kind, args, cancel: new SharedArrayBuffer(4), assertAllowed, resolve, reject, cleanupPath,
      enqueued: performance.now(), started: null, timer, guard, bytes });
    pump();
  });
}
function prepareRustRequest(kind: WorkKind, args: unknown): { body: unknown; payload?: Buffer; bytes: number } {
  if (kind === Work.Input && args && typeof args === 'object') {
    const input = args as { directory: string; target?: string; base64?: string };
    if (typeof input.base64 === 'string') {
      const payload = Buffer.from(input.base64, 'base64');
      return {
        body: { directory: input.directory, target: input.target },
        payload,
        bytes: payload.length,
      };
    }
  }
  return { body: args, bytes: 0 };
}
async function executeRustPath(
  kind: WorkKind,
  args: unknown,
  assertAllowed: () => void,
  bytes: number,
  cleanupPath?: string,
  remainingQueueMs = QUEUE_TIMEOUT_MS,
): Promise<unknown> {
  const controller = new AbortController();
  const guard = setInterval(() => {
    try { assertAllowed(); }
    catch { controller.abort(); }
  }, 50);
  const startedAt = performance.now();
  const { body, payload, bytes: payloadBytes } = prepareRustRequest(kind, args);
  try {
    const result = await tryRunRustFileSnapshotOp(kind, body, {
      payload,
      timeoutMs: 30_000,
      signal: controller.signal,
      bytesForMetrics: payloadBytes || bytes,
      waitForExitOnDisconnect: isWriteWork(kind),
    });
    clearInterval(guard);
    if (result.handled === true) {
      remoteDiagnostics.gauge('files.durationMs', performance.now() - startedAt);
      remoteDiagnostics.record('files.completed');
      return result.value;
    }
    // The writer has exited and we still hold the exclusive write lock. Remove
    // only this job's unpublished output before quota admission and exclusive creation.
    if (cleanupPath && result.reason === RustBridgeFallbackReason.TransportFailure) {
      await fs.promises.rm(cleanupPath, { force: true });
    }
    assertAllowed();
    return await runOnTsWorker(kind, args, assertAllowed, bytes, cleanupPath, remainingQueueMs);
  } catch (error) {
    clearInterval(guard);
    remoteDiagnostics.gauge('files.durationMs', performance.now() - startedAt);
    remoteDiagnostics.record('files.failed');
    const mapped = error instanceof RustSidecarDomainError
      ? (error.transient ? new RemoteFileRequestError(error.code) : new Error(error.code))
      : error instanceof Error
        ? error
        : unavailable();
    if (cleanupPath) {
      await fs.promises.rm(cleanupPath, { force: true }).catch(() => remoteDiagnostics.record('files.failed'));
    }
    throw mapped;
  }
}
function run(kind: WorkKind, args: unknown, assertAllowed: () => void, bytes = 0, cleanupPath?: string): Promise<unknown> {
  assertAllowed();
  if (admittedJobs >= MAX_PENDING_JOBS || admittedBytes + bytes > MAX_QUEUED_BYTES) {
    return Promise.reject(unavailable());
  }

  admittedJobs += 1;
  admittedBytes += bytes;
  remoteDiagnostics.gauge('files.queue', admittedJobs);

  let released = false;
  const releaseBudget = (): void => {
    if (released) return;
    released = true;
    admittedJobs = Math.max(0, admittedJobs - 1);
    admittedBytes = Math.max(0, admittedBytes - bytes);
    remoteDiagnostics.gauge('files.queue', admittedJobs);
  };

  if (resolveRustFileSnapshotMode() === RustRolloutMode.Disabled || kind === Work.HtmlReferences) {
    if (isWriteWork(kind)) {
      return withExclusiveWrite(
        remainingQueueMs => runOnTsWorker(kind, args, assertAllowed, bytes, cleanupPath, remainingQueueMs),
        assertAllowed,
      ).finally(releaseBudget);
    }
    return runOnTsWorker(kind, args, assertAllowed, bytes, cleanupPath).finally(releaseBudget);
  }

  if (isWriteWork(kind)) {
    return withExclusiveWrite(
      remainingQueueMs => executeRustPath(kind, args, assertAllowed, bytes, cleanupPath, remainingQueueMs),
      assertAllowed,
    ).finally(releaseBudget);
  }

  return acquireVerifyPermit(assertAllowed)
    .then(releasePermit =>
      executeRustPath(kind, args, assertAllowed, bytes, cleanupPath).finally(releasePermit),
    )
    .finally(releaseBudget);
}
export async function writeRemoteTemporaryInput(root: string, owner: RemoteOwner, base64: string, assertAllowed: () => void): Promise<string> {
  if (base64.length > 14_000_000) throw new Error(RemoteFileReason.Size);
  const directory = remoteFileCacheDirectory(root, owner), target = path.join(directory, randomUUID());
  const file = await run(Work.Input, { directory, target, base64 }, assertAllowed, base64.length * 2, target) as string;
  try { assertAllowed(); return file; } catch (error) { await fs.promises.rm(file, { force: true }); throw error; }
}
/** Copies and hashes on a bounded worker. A mutable source proves a current version, not a past terminal boundary. */
export async function captureRemoteFileSnapshot(source: string, root: string, owner: RemoteOwner, maximumBytes: number,
  assertAllowed: () => void, validateUtf8 = false, requireCanonical = false): Promise<RemoteFileSnapshot> {
  const directory = remoteFileCacheDirectory(root, owner), target = path.join(directory, randomUUID());
  const snapshot = await run(Work.Capture, { source, directory, target, maximumBytes, validateUtf8, requireCanonical }, assertAllowed, 0, target) as RemoteFileSnapshot;
  try { assertAllowed(); return snapshot; } catch (error) { await fs.promises.rm(snapshot.path, { force: true }); throw error; }
}
export async function verifyRemoteFileSnapshot(snapshot: RemoteFileSnapshot, current: () => boolean, source?: string, validateUtf8 = false): Promise<string> {
  const assert = () => { if (!current()) throw new Error(RemoteFileReason.Access); };
  const digest = await run(Work.Verify, { snapshot, source, validateUtf8 }, assert) as string;
  assert(); return digest;
}
export interface RemoteHtmlReferences {
  omittedVisuals?: boolean;
  hasInlineStyles?: boolean;
  baseHref?: string;
  fileReferences: string[];
  documentReferences: string[];
}
export async function scanRemoteHtmlSnapshot(name: string, snapshot: RemoteFileSnapshot, assert: () => void): Promise<RemoteHtmlReferences | null> {
  return await run(Work.HtmlReferences, { name, snapshot }, assert) as RemoteHtmlReferences | null;
}
export async function sealRemoteHtmlBundle(root: string, owner: RemoteOwner, files: Array<{ name: string; snapshot: RemoteFileSnapshot }>,
  maximumBytes: number, assert: () => void): Promise<RemoteFileSnapshot | null> {
  const directory = remoteFileCacheDirectory(root, owner), target = path.join(directory, randomUUID());
  const bundle = await run(Work.HtmlBundle, { directory, target, files, maximumBytes }, assert, 0, target) as RemoteFileSnapshot | null;
  try { assert(); return bundle; } catch (error) { if (bundle) await fs.promises.rm(target, { force: true }); throw error; }
}
