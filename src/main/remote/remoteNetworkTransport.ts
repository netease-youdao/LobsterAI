import type { ChildProcess, fork, ForkOptions } from 'child_process';
import { randomUUID } from 'crypto';

import { RemoteTelemetryEvent as TelemetryEvent } from '../../shared/remote/telemetry';
import { PROCESS_START_TIMEOUT_MS, SupervisedProcess } from '../libs/supervisedProcess';
import { RemoteNetworkError } from './remoteNetworkError';
import {
  remoteNetworkBinaryDownload,
  RemoteNetworkBodyEncoding,
  remoteNetworkCapacities as capacities,
  RemoteNetworkFailure as Failure,
  remoteNetworkFailureValue,
  RemoteNetworkLane as Lane,
  RemoteNetworkLimit as Limit,
  RemoteNetworkMessage as Message,
  type RemoteNetworkRequestBody,
  remoteNetworkRequestLane as requestLane,
  remoteNetworkUploadBytes,
  type RemoteSocket,
  type RemoteSocketCloseDiagnostic,
  RemoteSocketCloseReason,
  sanitizeRemoteSocketCloseDiagnostic,
} from './remoteNetworkProtocol';
import { remotePerformance, RemotePerformanceEvent as PerformanceEvent, RemotePerformanceOutcome as PerformanceOutcome, RemotePerformanceReason as PerformanceReason, RemotePerformanceStage as PerformanceStage } from './remotePerformanceLog';
import { remoteDiagnosticLog } from './remoteSyncLog';
import { captureRemoteTelemetry, type RemoteTelemetryRequestTracker } from './remoteTelemetry';
import { currentRemoteTelemetryRequest, withRemoteTelemetryRequest } from './remoteTelemetryTransport';
import { RemoteWorkerFile, remoteWorkerPath } from './remoteWorkerPath';

type NetworkChild = ChildProcess | SupervisedProcess;
interface BodyAdmission { bytes: number; snapshot(): RemoteNetworkRequestBody }
function admitBody(url: string, options: RequestInit): BodyAdmission {
  const body = options.body;
  if (body === undefined || body === null) return { bytes: 0, snapshot: () => ({}) };
  if (typeof body === 'string') {
    if (Buffer.byteLength(body) > Limit.BodyBytes) throw new RemoteNetworkError(Failure.RequestBudget);
    return { bytes: Buffer.byteLength(JSON.stringify(body)), snapshot: () => ({ body }) };
  }
  const limit = remoteNetworkUploadBytes(url, options.method);
  if (!limit || !(body instanceof ArrayBuffer || ArrayBuffer.isView(body))) throw new RemoteNetworkError(Failure.RequestInvalid);
  // Shared memory could change during encoding; only a private immutable snapshot crosses IPC.
  const buffer = body instanceof ArrayBuffer ? body : body.buffer;
  if (!(buffer instanceof ArrayBuffer)) throw new RemoteNetworkError(Failure.RequestInvalid);
  const offset = body instanceof ArrayBuffer ? 0 : body.byteOffset, length = body.byteLength;
  if (length > limit) throw new RemoteNetworkError(Failure.RequestBudget);
  return { bytes: 4 * Math.ceil(length / 3), snapshot: () => ({ bodyEncoding: RemoteNetworkBodyEncoding.Base64,
    body: Buffer.from(buffer, offset, length).toString('base64') }) };
}
const MAX_QUEUE = 64;
const RESERVED_REQUESTS = capacities[Lane.Control];
const RESERVED_BYTES = 128 * 1024;
interface QueuedRequest { lane: Lane; bytes: number; urgent: boolean; start(): void; cancel(): void }

/** Use the existing control permits. A backlog of sync receipts must not block ticket renewal or command polling. */
function isConnectionControl(url: string, method = 'GET'): boolean {
  const path = new URL(url).pathname;
  return /^\/api\/remote\/v[124]\/(?:capabilities|device-connections|connection-tickets|devices\/[^/]+\/commands\/(?:claim|unresolved))$/u.test(path)
    || (method.toUpperCase() === 'POST'
      && /^\/api\/remote\/v1\/(?:commands\/[^/]+\/(?:ack|reconcile)|input-preparations\/[^/]+\/(?:renew|result))$/u.test(path));
}
interface Pending {
  lane: Lane; resolve(response: Response): void; reject(error: Error): void;
  cancel(error?: RemoteNetworkError): void; binary: boolean;
  message?: Record<string, unknown>;
  admittedAt: number; workerPid?: number; dispatchedAt?: number; transportStartedAt?: number; queueWaitMs: number;
  finishDiagnostic: ReturnType<typeof remotePerformance.begin>; diagnosticFinished?: boolean;
  workerTiming?: { transportMs?: number; replyDeliveryMs?: number };
  stream?: { controller: ReadableStreamDefaultController<Uint8Array>; seq: number; bytes: number; waiting: boolean; consumed?: () => void };
  removeAbort(): void; cancelled: boolean; dispatched: boolean; transportStarted: boolean; telemetry?: RemoteTelemetryRequestTracker;
}
const parsedResponses = new WeakMap<Response, { valid: boolean; value: unknown }>();
export function remoteResponseJson(response: Response, text: string): any {
  const parsed = parsedResponses.get(response);
  if (parsed) { if (!parsed.valid) throw new RemoteNetworkError(Failure.ResponseInvalid); return parsed.value; }
  return JSON.parse(text);
}
function responseFromWorker(message: any): Response {
  const build = (): Response => {
    const response = new Response([204,205,304].includes(message.status) ? null : message.body,
      { status: message.status, headers: message.headers });
    parsedResponses.set(response, { valid: message.jsonValid, value: message.json });
    response.json = async () => remoteResponseJson(response, message.body);
    response.clone = build;
    return response;
  };
  return build();
}
class NetworkSocket implements RemoteSocket {
  readyState = 0;
  closeDiagnostic?: RemoteSocketCloseDiagnostic;
  readonly id = randomUUID();
  private readonly listeners = new Map<string, Array<(event: any) => void>>();
  constructor(private readonly transport: RemoteNetworkTransport) {}
  addEventListener(type: string, listener: (event: any) => void): void {
    const values = this.listeners.get(type) || []; values.push(listener); this.listeners.set(type, values);
  }
  dispatch(type: string, event: any): void {
    for (const listener of this.listeners.get(type) || []) {
      try { listener(event); } catch { this.close(); }
    }
  }
  send(data: string): void {
    if (this.readyState !== 1 || Buffer.byteLength(data) > 4096) throw new RemoteNetworkError(Failure.SocketNotReady);
    this.transport.send({ type: Message.SocketSend, id: this.id, data });
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3; this.transport.closeSocket(this);
  }
}
/** One lazy, bounded network process per desktop profile. It has no core DB, tool or token-refresh access. */
export class RemoteNetworkTransport {
  private child: NetworkChild | null = null;
  private retiring: NetworkChild | null = null;
  private retirementObserver: ReturnType<typeof setInterval> | null = null;
  private starting: Promise<NetworkChild> | null = null;
  private abortStartup: (() => void) | null = null;
  private epoch = 0;
  private startingEpoch = 0;
  private readonly pending = new Map<string, Pending>();
  private currentSocket: NetworkSocket | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastAlive = 0;
  private lastWatchdogCheck = 0;
  private recoveryDeadline: number | null = null;
  private workerReady = false;
  private workerTelemetry: ReturnType<typeof captureRemoteTelemetry> | null = null;
  private readonly starts: number[] = [];
  private readonly queue: QueuedRequest[] = [];
  private workerDiagnostic: ReturnType<typeof remotePerformance.begin> | null = null;
  private readonly killTimes = new WeakMap<NetworkChild, number>();
  private draining = false;
  private urgentBurst = 0;
  constructor(private readonly spawn?: typeof fork, private readonly filename = remoteWorkerPath(RemoteWorkerFile.Network)) {}
  private async ensure(): Promise<NetworkChild> {
    if (this.starting && this.startingEpoch === this.epoch) return this.starting;
    if (this.child?.connected) return this.child;
    const epoch = this.epoch; this.startingEpoch = epoch;
    const starting = (async () => {
      // Foreground requests never wait indefinitely for a lost exit event.
      this.observeRetirement();
      if (this.retiring) throw new RemoteNetworkError(Failure.WorkerUnavailable);
      if (epoch !== this.epoch) throw new RemoteNetworkError(Failure.Cancelled);
      const now = performance.now(); while (this.starts.length && now - this.starts[0] > 60000) this.starts.shift();
      if (this.starts.length >= 5) {
        captureRemoteTelemetry().emit(TelemetryEvent.WorkerExit, { role: 'network', phase: 'starting', reason: 'WORKER_RESTART_BUDGET', worker_instance_id: randomUUID() });
        throw new RemoteNetworkError(Failure.RestartBudget);
      }
      this.starts.push(now);
      const telemetry = captureRemoteTelemetry({ role: 'network', worker_instance_id: randomUUID() });
      let child: NetworkChild;
      const finishDiagnostic = remotePerformance.begin(PerformanceStage.NetworkWorker);
      const options: ForkOptions = { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        execArgv: [`--max-old-space-size=${Limit.WorkerMemoryMb}`], stdio: ['ignore','ignore','ignore','ipc'], serialization: 'json',
        windowsHide: true };
      try {
        child = this.spawn ? this.spawn(this.filename, [], options) : new SupervisedProcess({ fork: this.filename, options });
      } catch (error) { finishDiagnostic(PerformanceOutcome.Failed, { reason: PerformanceReason.Spawn }); telemetry.emit(TelemetryEvent.WorkerExit, { phase: 'starting', reason: 'WORKER_SPAWN_ERROR' }); throw error; }
      this.child = child; this.lastAlive = this.lastWatchdogCheck = performance.now(); this.recoveryDeadline = null;
      this.workerReady = false; this.workerTelemetry = telemetry; this.workerDiagnostic = finishDiagnostic;
      const spawned = (syncMs?: number): void => {
        remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.Spawn, { workerPid: child.pid, activeCount: this.pending.size,
          queuedCount: this.queue.length, reason: PerformanceReason.Spawn, syncMs, elapsedMs: performance.now() - now });
        telemetry.emit(TelemetryEvent.WorkerRestart, { phase: 'starting', outcome: 'started', reason: 'STATE_CHANGED' });
      };
      child.on('message', (message: unknown) => { if (this.child === child) this.receive(message); });
      child.once('error', () => {
        remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.Instant, { workerPid: child.pid, reason: PerformanceReason.ChildError, outcome: PerformanceOutcome.Failed });
        this.failed(child, 'WORKER_SPAWN_ERROR');
      });
      child.once('exit', (code: number | null) => {
        const killedAt = this.killTimes.get(child);
        remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.Exit, { workerPid: child.pid, exitCode: code ?? undefined,
          ...(killedAt !== undefined ? { killToExitMs: performance.now() - killedAt } : {}), reason: PerformanceReason.WorkerExit });
        this.failed(child, 'WORKER_EXIT');
      });
      if (child instanceof SupervisedProcess) {
        child.once('spawn', spawned);
        // The request stays cancellable in pending until the worker has actually
        // installed its listener. Never queue a stale request behind CreateProcess.
        await new Promise<void>((resolve, reject) => {
          const abort = (): void => {
            cleanup();
            reject(new RemoteNetworkError(Failure.WorkerUnavailable));
          };
          const ready = (): void => {
            if (!this.workerReady || this.child !== child) return;
            cleanup();
            resolve();
          };
          const timer = setTimeout(() => this.failed(child, 'WORKER_WATCHDOG'), PROCESS_START_TIMEOUT_MS);
          const cleanup = (): void => {
            clearTimeout(timer);
            child.off('message', ready);
            this.abortStartup = null;
          };
          this.abortStartup = abort;
          child.on('message', ready);
        });
        if (this.child !== child || this.epoch !== epoch) throw new RemoteNetworkError(Failure.Cancelled);
        this.lastWatchdogCheck = performance.now();
      } else spawned();
      this.watchdog = setInterval(() => {
        if (this.child !== child) return;
        const checkedAt = performance.now(), checkIntervalMs = checkedAt - this.lastWatchdogCheck;
        const delayed = checkIntervalMs > 2 * Limit.WatchdogIntervalMs;
        this.lastWatchdogCheck = checkedAt;
        if (delayed && checkedAt - this.lastAlive <= Limit.WatchdogTimeoutMs) remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.Instant, { workerPid: child.pid,
          reason: PerformanceReason.ParentDelay, checkIntervalMs, lastAliveAgeMs: checkedAt - this.lastAlive,
          watchdogDelayMs: Math.max(0, checkIntervalMs - Limit.WatchdogIntervalMs), activeCount: this.pending.size, queuedCount: this.queue.length });
        if (checkedAt - this.lastAlive <= Limit.WatchdogTimeoutMs) return;
        // A paused supervisor cannot receive queued heartbeats. Give IPC one fixed recovery window;
        // only a heartbeat from this child may reset it, never another delayed watchdog tick.
        if (delayed && this.recoveryDeadline === null) {
          this.recoveryDeadline = checkedAt + Limit.WatchdogRecoveryMs;
          remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.RecoveryStarted, { workerPid: child.pid, reason: PerformanceReason.ParentDelay,
            recoveryRemainingMs: Limit.WatchdogRecoveryMs, lastAliveAgeMs: checkedAt - this.lastAlive, checkIntervalMs,
            watchdogDelayMs: Math.max(0, checkIntervalMs - Limit.WatchdogIntervalMs), activeCount: this.pending.size, queuedCount: this.queue.length });
        }
        if (this.recoveryDeadline !== null && checkedAt < this.recoveryDeadline) return;
        remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.Watchdog, { workerPid: child.pid, reason: PerformanceReason.Watchdog,
          lastAliveAgeMs: checkedAt - this.lastAlive, checkIntervalMs, recoveryRemainingMs: Math.max(0, (this.recoveryDeadline ?? checkedAt) - checkedAt),
          activeCount: this.pending.size, queuedCount: this.queue.length });
        this.failed(child, 'WORKER_WATCHDOG');
      }, Limit.WatchdogIntervalMs);
      this.watchdog.unref?.();
      remoteDiagnosticLog(TelemetryEvent.WorkerRestart, { lane: 'transport', result: 'success' }, 'info');
      return child;
    })();
    this.starting = starting;
    try { return await starting; } finally { if (this.starting === starting) this.starting = null; }
  }
  private failed(child: NetworkChild, reason: string): void {
    if (this.child !== child) return;
    this.abortStartup?.();
    this.workerTelemetry?.emit(TelemetryEvent.WorkerExit, { phase: 'exit', reason, outcome: reason === 'WORKER_DISPOSE' ? 'cancelled' : 'failed' });
    this.workerTelemetry = null;
    const diagnosticReason = reason === 'WORKER_DISPOSE' ? PerformanceReason.Dispose : reason === 'WORKER_WATCHDOG' ? PerformanceReason.Watchdog
      : reason === 'WORKER_MEMORY_LIMIT' ? PerformanceReason.MemoryLimit : reason === 'WORKER_IPC_FAILURE' ? PerformanceReason.IpcError
        : reason === 'WORKER_SPAWN_ERROR' ? PerformanceReason.ChildError : PerformanceReason.WorkerExit;
    if (reason === 'WORKER_DISPOSE') remotePerformance.event(PerformanceStage.WorkerRetirement, PerformanceEvent.Instant,
      { reason: PerformanceReason.Dispose, outcome: PerformanceOutcome.Cancelled, workerPid: child.pid, activeCount: this.pending.size, queuedCount: this.queue.length });
    this.workerDiagnostic?.(reason === 'WORKER_DISPOSE' ? PerformanceOutcome.Cancelled : PerformanceOutcome.Failed,
      { reason: diagnosticReason, workerPid: child.pid, lastAliveAgeMs: performance.now() - this.lastAlive, activeCount: this.pending.size, queuedCount: this.queue.length });
    this.workerDiagnostic = null;
    this.child = null; if (this.watchdog) clearInterval(this.watchdog); this.watchdog = null;
    if (child instanceof SupervisedProcess ? !child.closed : child.pid && child.exitCode === null && child.signalCode === null) {
      this.retiring = child;
      child.once('exit', () => this.finishRetirement(child));
      if (!(child instanceof SupervisedProcess)) {
        this.retirementObserver = setInterval(() => this.observeRetirement(), 1000);
        this.retirementObserver.unref?.();
      }
      this.killTimes.set(child, performance.now());
      try { child.kill('SIGKILL'); } catch { /* Keep the exact child fenced until absence is confirmed. */ }
    }
    for (const request of this.pending.values()) { request.removeAbort(); this.reject(request, new RemoteNetworkError(Failure.WorkerExit)); }
    this.pending.clear();
    for (const request of [...this.queue]) request.cancel();
    const socket = this.currentSocket; this.currentSocket = null;
    if (socket && socket.readyState !== 3) {
      socket.closeDiagnostic = { opened: socket.readyState === 1, wasClean: false, reason: RemoteSocketCloseReason.WorkerExit };
      socket.readyState = 3;
      socket.dispatch('close', { code: 1006 });
    }
    remoteDiagnosticLog(TelemetryEvent.WorkerExit, { lane: 'transport', reason: 'DEPENDENCY_UNAVAILABLE' }, 'warn');
  }
  private finishRetirement(child: NetworkChild): void {
    if (this.retiring !== child) return;
    const killedAt = this.killTimes.get(child);
    remotePerformance.event(PerformanceStage.WorkerRetirement, PerformanceEvent.Exit, { workerPid: child.pid, reason: PerformanceReason.WorkerExit,
      ...(killedAt !== undefined ? { exitWaitMs: performance.now() - killedAt } : {}) });
    this.retiring = null;
    if (this.retirementObserver) clearInterval(this.retirementObserver);
    this.retirementObserver = null;
  }
  private observeRetirement(): void {
    const child = this.retiring;
    if (!child || child instanceof SupervisedProcess) return;
    if (child.exitCode !== null || child.signalCode !== null) { this.finishRetirement(child); return; }
    if (!child.pid) return;
    try { process.kill(child.pid, 0); }
    catch (error) {
      // EPERM, missing metrics and a successful kill request are not exit evidence.
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') this.finishRetirement(child);
    }
  }
  send(message: Record<string, unknown>): void {
    const child = this.child;
    if (!child?.connected) throw new RemoteNetworkError(Failure.WorkerUnavailable);
    try {
      // false is Node's queued-write backpressure, not a failed send. Request/frame counts bound retained bytes.
      if (child instanceof SupervisedProcess) child.send(message);
      else child.send(message, error => { if (error) this.failed(child, 'WORKER_IPC_FAILURE'); });
    } catch { this.failed(child, 'WORKER_IPC_FAILURE'); throw new RemoteNetworkError(Failure.IpcFailed); }
  }
  private readWorkerTiming(request: Pending, message: any): void {
    const maximumMs = 24 * 60 * 60 * 1000;
    const validDuration = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= maximumMs;
    const transportMs: unknown = message.transportMs, sentAt: unknown = message.sentAtEpochMs;
    // Cross-process wall time is diagnostic only and may be skewed by clock adjustment.
    const delivery = typeof sentAt === 'number' && Number.isSafeInteger(sentAt) && sentAt >= 0 && sentAt <= 8640000000000000
      ? Date.now() - sentAt : undefined;
    request.workerTiming = { ...(validDuration(transportMs) ? { transportMs } : {}), ...(validDuration(delivery) ? { replyDeliveryMs: delivery } : {}) };
  }
  private finishRequestDiagnostic(request: Pending, error?: RemoteNetworkError): void {
    if (request.diagnosticFinished) return;
    request.diagnosticFinished = true;
    const now = performance.now();
    request.finishDiagnostic(error ? error.code === Failure.Cancelled ? PerformanceOutcome.Cancelled : PerformanceOutcome.Failed : PerformanceOutcome.Succeeded,
      { reason: !error ? PerformanceReason.None : error.code === Failure.Cancelled ? PerformanceReason.Aborted
        : error.code === Failure.WorkerExit ? PerformanceReason.WorkerExit : error.code === Failure.ResponseInvalid ? PerformanceReason.InvalidResult
          : error.code === Failure.ResponseBudget || error.code === Failure.RequestBudget ? PerformanceReason.Budget : PerformanceReason.Unavailable,
      ...request.workerTiming, workerPid: request.workerPid ?? this.child?.pid, queueWaitMs: request.queueWaitMs,
      workerWaitMs: (request.transportStartedAt ?? now) - (request.dispatchedAt ?? request.admittedAt),
      ...(request.transportStartedAt !== undefined ? { requestMs: now - request.transportStartedAt } : {}),
      activeCount: this.pending.size, queuedCount: this.queue.length });
  }
  private reject(request: Pending, error: RemoteNetworkError): void {
    this.finishRequestDiagnostic(request, error);
    request.reject(error);
    if (request.stream) {
      try { request.stream.controller.error(error); } catch { /* The consumer may already have cancelled. */ }
      request.stream.consumed?.(); request.stream.consumed = undefined;
    }
  }
  private streamMessage(message: any): void {
    const request = this.pending.get(message.id); if (!request) return;
    if (message.type === Message.StreamEnd) this.readWorkerTiming(request, message);
    if (request.cancelled) {
      if (message.type === Message.StreamEnd) { this.pending.delete(message.id); request.removeAbort(); queueMicrotask(() => this.drain()); }
      return;
    }
    try {
      if (!request.binary) throw new RemoteNetworkError(Failure.ResponseInvalid);
      if (message.type === Message.StreamStart) {
        if (request.stream || message.status !== 200 || !message.headers || typeof message.headers !== 'object'
          || Buffer.byteLength(JSON.stringify(message.headers)) > Limit.HeaderBytes) throw new RemoteNetworkError(Failure.ResponseInvalid);
        const length = message.headers['content-length'];
        if (length !== undefined && (typeof length !== 'string' || !/^\d+$/u.test(length) || Number(length) > Limit.BinaryBytes)) throw new RemoteNetworkError(Failure.ResponseBudget);
        const body = new ReadableStream<Uint8Array>({
          start: controller => { request.stream = { controller, seq: 0, bytes: 0, waiting: false }; },
          pull: () => new Promise<void>(resolve => {
            const stream = request.stream!; stream.waiting = true; stream.consumed = resolve;
            try { this.send({ type: Message.StreamPull, id: message.id, seq: stream.seq }); }
            catch { request.cancel(); }
          }),
          cancel: () => { request.cancel(); },
        }, { highWaterMark: 0 });
        request.resolve(new Response(body, { status: 200, headers: message.headers })); return;
      }
      const stream = request.stream;
      if (!stream || !stream.waiting) throw new RemoteNetworkError(Failure.ResponseInvalid);
      if (message.type === Message.StreamEnd) {
        if (message.bytes !== stream.bytes) throw new RemoteNetworkError(Failure.ResponseInvalid);
        this.finishRequestDiagnostic(request);
        this.pending.delete(message.id); request.removeAbort(); stream.controller.close();
        stream.consumed?.(); stream.consumed = undefined; queueMicrotask(() => this.drain()); return;
      }
      if (message.seq !== stream.seq || typeof message.body !== 'string' || message.body.length > 4 * Math.ceil(Limit.BinaryChunkBytes / 3)
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(message.body)) throw new RemoteNetworkError(Failure.ResponseInvalid);
      const chunk = Buffer.from(message.body, 'base64');
      if (!chunk.length || chunk.length > Limit.BinaryChunkBytes || chunk.toString('base64') !== message.body) throw new RemoteNetworkError(Failure.ResponseInvalid);
      stream.bytes += chunk.length;
      if (stream.bytes > Limit.BinaryBytes) throw new RemoteNetworkError(Failure.ResponseBudget);
      stream.waiting = false; stream.seq++; stream.controller.enqueue(chunk);
      stream.consumed?.(); stream.consumed = undefined;
    } catch (error) { request.cancel(error instanceof RemoteNetworkError ? error : new RemoteNetworkError(Failure.ResponseInvalid)); }
  }
  private receive(message: any): void {
    if (!message || typeof message !== 'object') return;
    if (message.type === Message.Alive) {
      if (typeof message.rss === 'number' && message.rss > 192 * 1024 * 1024) {
        remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.Instant, { workerPid: this.child?.pid, rssBytes: message.rss, reason: PerformanceReason.MemoryLimit, outcome: PerformanceOutcome.Failed });
        if (this.child) this.failed(this.child, 'WORKER_MEMORY_LIMIT'); return;
      }
      if (!this.workerReady) { this.workerReady = true;
        remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.Ready, { workerPid: this.child?.pid, reason: PerformanceReason.Ready });
        this.workerTelemetry?.emit(TelemetryEvent.WorkerRestart, { phase: 'ready', outcome: 'succeeded', reason: 'STATE_CHANGED' }); }
      if (this.recoveryDeadline !== null) remotePerformance.event(PerformanceStage.NetworkWorker, PerformanceEvent.RecoveryCompleted, { workerPid: this.child?.pid,
        reason: PerformanceReason.ParentRecovered, lastAliveAgeMs: performance.now() - this.lastAlive, recoveryRemainingMs: Math.max(0, this.recoveryDeadline - performance.now()) });
      this.lastAlive = performance.now(); this.recoveryDeadline = null; return;
    }
    if (message.type === Message.FetchStarted) {
      const request = this.pending.get(message.id);
      if (request && !request.transportStarted) {
        request.transportStarted = true; request.transportStartedAt = performance.now();
        try { request.telemetry?.transportStarted(); } catch { /* Telemetry cannot affect the pending response. */ }
      }
      return;
    }
    if ([Message.StreamStart, Message.StreamChunk, Message.StreamEnd].includes(message.type)) { this.streamMessage(message); return; }
    if (message.type === Message.Result) {
      const request = this.pending.get(message.id); if (!request) return;
      this.readWorkerTiming(request, message);
      this.pending.delete(message.id); request.removeAbort(); queueMicrotask(() => this.drain());
      if (request.cancelled) return;
      if (message.error || request.stream) { this.reject(request, new RemoteNetworkError(message.error ? remoteNetworkFailureValue(message.error) ?? Failure.RequestFailed : Failure.ResponseInvalid)); return; }
      try {
        if (request.binary && message.status === 200 || typeof message.body !== 'string' || Buffer.byteLength(message.body) > Limit.BodyBytes || !Number.isInteger(message.status)
          || message.status < 200 || message.status > 599 || Buffer.byteLength(JSON.stringify(message.headers || {})) > Limit.HeaderBytes) throw new RemoteNetworkError(Failure.ResponseInvalid);
        const response = responseFromWorker(message);
        this.finishRequestDiagnostic(request); request.resolve(response);
      } catch { this.reject(request, new RemoteNetworkError(Failure.ResponseInvalid)); }
      return;
    }
    const socket = this.currentSocket;
    if (!socket || socket.id !== message.id || socket.readyState === 3) return;
    if (message.type === Message.SocketOpened) { socket.readyState = 1; socket.dispatch('open', {}); }
    else if (message.type === Message.SocketClosed) {
      this.currentSocket = null; socket.readyState = 3;
      socket.closeDiagnostic = sanitizeRemoteSocketCloseDiagnostic(message.diagnostic);
      socket.dispatch('close', { code: Number.isInteger(message.code) ? message.code : 1006 });
    } else if (message.type === Message.Frame) {
      try {
        socket.dispatch('message', { data: '', parsedFrame: message.frame });
        this.send({ type: Message.FrameAck, id: socket.id, seq: message.seq });
      } catch { socket.close(); }
    }
  }
  readonly fetch = async (url: string, options: RequestInit = {}): Promise<Response> => {
    if (options.signal?.aborted) throw new RemoteNetworkError(Failure.Cancelled);
    const lane = requestLane(url, options.method);
    if (this.pending.size >= Limit.Requests || [...this.pending.values()].filter(value => value.lane === lane).length >= capacities[lane])
      throw new RemoteNetworkError(Failure.AdmissionBusy);
    const body = admitBody(url, options), headers = Object.fromEntries(new Headers(options.headers));
    if (Buffer.byteLength(JSON.stringify(headers)) > Limit.HeaderBytes) throw new RemoteNetworkError(Failure.RequestBudget);
    return this.fetchPrepared(url, { ...options, body: undefined, headers }, body.snapshot());
  };
  private readonly fetchPrepared = async (url: string, options: RequestInit, body: RemoteNetworkRequestBody, queueWaitMs = 0): Promise<Response> => {
    const telemetry = currentRemoteTelemetryRequest();
    const lane = requestLane(url, options.method), binary = remoteNetworkBinaryDownload(url, options.method);
    if (this.pending.size >= Limit.Requests || [...this.pending.values()].filter(value => value.lane === lane).length >= capacities[lane])
      throw new RemoteNetworkError(Failure.AdmissionBusy);
    const headers = options.headers;
    const id = randomUUID();
    return new Promise<Response>((resolve, reject) => {
      const signal = options.signal;
      const cancel = (error = new RemoteNetworkError(Failure.Cancelled)): void => {
        const item = this.pending.get(id); if (!item || item.cancelled) return;
        item.cancelled = true; this.reject(item, error);
        if (!item.dispatched) {
          this.pending.delete(id); item.removeAbort(); queueMicrotask(() => this.drain()); return;
        }
        if (this.child?.connected) { try { this.send({ type: Message.Cancel, id }); } catch { /* Worker failure rejects and releases every pending slot. */ } }
      };
      const aborted = (): void => cancel();
      this.pending.set(id, { lane, binary, resolve, reject, cancel, admittedAt: performance.now(), queueWaitMs,
        message: { type: Message.Fetch, id, url, method: options.method || 'GET', headers, ...body },
        finishDiagnostic: remotePerformance.begin(PerformanceStage.NetworkRequest),
        cancelled: false, dispatched: false, transportStarted: false, telemetry, removeAbort: () => signal?.removeEventListener('abort', aborted) });
      signal?.addEventListener('abort', aborted, { once: true });
      if (signal?.aborted) cancel();
      if (!this.pending.has(id)) return;
      void this.dispatchWhenReady(id);
    });
  };
  // Only retain the ID across a potentially long startup. Aborting releases
  // the pending slot and its headers/upload body immediately.
  private async dispatchWhenReady(id: string): Promise<void> {
    try {
      const child = await this.ensure();
      const item = this.pending.get(id);
      if (!item?.message || item.cancelled) return;
      if (child !== this.child) throw new RemoteNetworkError(Failure.Cancelled);
      item.dispatched = true;
      item.dispatchedAt = performance.now();
      item.workerPid = child.pid;
      const message = item.message;
      item.message = undefined;
      this.send(message);
    } catch (error) {
      const item = this.pending.get(id);
      if (!item) return;
      this.pending.delete(id);
      item.removeAbort();
      this.reject(item, error instanceof RemoteNetworkError ? error : new RemoteNetworkError(Failure.WorkerUnavailable));
      this.drain();
    }
  }
  /** Admission waits for an actual permit release; it never spins on the worker's Busy response. */
  readonly queuedFetch = (url: string, options: RequestInit = {}): Promise<Response> => {
    if (options.signal?.aborted) return Promise.reject(new RemoteNetworkError(Failure.Cancelled));
    let headers: Record<string, string>, body: BodyAdmission, lane: Lane;
    try { headers = Object.fromEntries(new Headers(options.headers)); body = admitBody(url, options); lane = requestLane(url, options.method); }
    catch (error) { return Promise.reject(error instanceof RemoteNetworkError ? error : new RemoteNetworkError(Failure.RequestInvalid)); }
    const headerBytes = Buffer.byteLength(JSON.stringify(headers)), urlBytes = Buffer.byteLength(JSON.stringify(url));
    if (headerBytes > Limit.HeaderBytes || urlBytes > Limit.HeaderBytes) return Promise.reject(new RemoteNetworkError(Failure.RequestBudget));
    // Include JSON/base64 IPC expansion before allocating the immutable body snapshot.
    const bytes = body.bytes + headerBytes + urlBytes + 256, background = lane === Lane.Background;
    const urgent = lane === Lane.Control && isConnectionControl(url, options.method);
    const capacity = background ? Limit.BackgroundQueueBytes : Limit.QueueBytes - (urgent ? 0 : RESERVED_BYTES);
    const queued = this.queue.filter(item => (item.lane === Lane.Background) === background);
    if (this.queue.length >= MAX_QUEUE - (urgent ? 0 : RESERVED_REQUESTS) || background && queued.length >= Limit.BackgroundQueueRequests
      || queued.reduce((sum, item) => sum + item.bytes, bytes) > capacity)
      return Promise.reject(new RemoteNetworkError(Failure.AdmissionBusy));
    let snapshot: RemoteNetworkRequestBody;
    try { snapshot = body.snapshot(); } catch { return Promise.reject(new RemoteNetworkError(Failure.RequestInvalid)); }
    // Drop caller-owned views after snapshotting, including when waiting behind another part.
    options = { ...options, body: undefined, headers };
    const tracker = currentRemoteTelemetryRequest();
    const queuedAt = performance.now(), finishQueue = remotePerformance.begin(PerformanceStage.NetworkQueue);
    return new Promise((resolve, reject) => {
      const remove = (): void => { const index = this.queue.indexOf(item); if (index >= 0) this.queue.splice(index, 1); options.signal?.removeEventListener('abort', item.cancel); };
      const item: QueuedRequest = { lane, bytes, urgent,
        cancel: () => { remove(); finishQueue(PerformanceOutcome.Cancelled, { reason: PerformanceReason.Aborted, queueWaitMs: performance.now() - queuedAt, activeCount: this.pending.size, queuedCount: this.queue.length }); reject(new RemoteNetworkError(Failure.Cancelled)); },
        start: () => {
          remove();
          const queueWaitMs = performance.now() - queuedAt;
          finishQueue(PerformanceOutcome.Succeeded, { reason: PerformanceReason.None, queueWaitMs, activeCount: this.pending.size, queuedCount: this.queue.length });
          const send = (): Promise<Response> => this.fetchPrepared(url, options, snapshot, queueWaitMs);
          void (tracker ? withRemoteTelemetryRequest(tracker, send) : send()).then(resolve, reject);
        } };
      if (options.signal?.aborted) { item.cancel(); return; }
      options.signal?.addEventListener('abort', item.cancel, { once: true });
      this.queue.push(item); this.drain();
    });
  };
  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    try {
      for (const lane of [Lane.Control, Lane.Live, Lane.Background]) {
        while (this.pending.size < Limit.Requests && [...this.pending.values()].filter(item => item.lane === lane).length < capacities[lane]) {
          const regular = this.queue.find(item => item.lane === lane && !item.urgent);
          // A continuous command stream may use one full control window before an older receipt gets a turn.
          const urgent = lane === Lane.Control && (!regular || this.urgentBurst < capacities[Lane.Control])
            ? this.queue.find(item => item.urgent) : undefined;
          const next = urgent ?? regular;
          if (!next) break;
          if (lane === Lane.Control) this.urgentBurst = urgent && regular ? this.urgentBurst + 1 : 0;
          next.start();
        }
      }
    } finally { this.draining = false; }
  }
  socket(url: string): RemoteSocket {
    this.currentSocket?.close();
    const socket = new NetworkSocket(this); this.currentSocket = socket;
    void this.ensure().then(() => {
      if (this.currentSocket === socket && socket.readyState !== 3) this.send({ type: Message.Socket, id: socket.id, url });
    }).catch(() => {
      if (this.currentSocket === socket) {
        this.currentSocket = null;
        socket.closeDiagnostic = { opened: false, wasClean: false, reason: RemoteSocketCloseReason.WorkerUnavailable };
        socket.readyState = 3;
        socket.dispatch('close', { code: 1006 });
      }
    });
    return socket;
  }
  closeSocket(socket: NetworkSocket): void {
    if (this.currentSocket !== socket) return;
    this.currentSocket = null;
    try { if (this.child?.connected) this.send({ type: Message.SocketClose, id: socket.id }); } catch { /* Local detach already fences old frames. */ }
  }
  dispose(): void {
    this.epoch++;
    this.urgentBurst = 0;
    for (const request of [...this.queue]) request.cancel();
    if (this.child) { this.failed(this.child, 'WORKER_DISPOSE'); return; }
    for (const request of this.pending.values()) { request.removeAbort(); this.reject(request, new RemoteNetworkError(Failure.Cancelled)); }
    this.pending.clear();
    this.currentSocket?.close();
  }
}
export const remoteNetworkTransport = new RemoteNetworkTransport();
