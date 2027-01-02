import { type ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';

import { RemoteWorkerFile, remoteWorkerPath } from '../../remote/remoteWorkerPath';
import { perfBaseline, PerfProcessRole, PerfRustSidecarEventKind } from '../perfBaseline';
import { SupervisedProcess } from '../supervisedProcess';
import {
  RUST_IPC_HANDSHAKE_TIMEOUT_MS,
  RUST_IPC_PROTOCOL_VERSION,
  RUST_SIDECAR_CIRCUIT_MAX_FAILURES,
  RUST_SIDECAR_CIRCUIT_WINDOW_MS,
  RUST_SIDECAR_ENV_ALLOWLIST,
  RustIpcMessageKind,
  RustSidecarEnvVar,
  type RustSidecarRole,
} from './constants';
import {
  buildRustSidecarSocketPath,
  cleanupPosixSocket,
  type DecodedRustIpcFrame,
  encodeIpcFrame,
  IpcFrameDecoder,
  preparePosixSocketDir,
  type RustIpcEnvelope,
} from './ipcFrame';

export class RustSidecarTransportError extends Error {
  readonly isTransport = true;

  constructor(message: string, readonly causeCode?: string) {
    super(message);
    this.name = 'RustSidecarTransportError';
  }
}

export class RustSidecarDomainError extends Error {
  constructor(
    readonly code: string,
    readonly transient: boolean,
  ) {
    super(code);
    this.name = 'RustSidecarDomainError';
  }
}

/**
 * Role-scoped sliding-window circuit breaker shared across sidecar restarts
 * so crash loops reliably trip fallback even when a supervisor instantiates
 * fresh `RustSidecarClient` handles per launch.
 */
export class RustSidecarCircuitBreaker {
  private readonly failureTimestamps: number[] = [];
  private wasOpen = false;

  constructor(
    private readonly role: RustSidecarRole,
    private readonly windowMs: number = RUST_SIDECAR_CIRCUIT_WINDOW_MS,
    private readonly maxFailures: number = RUST_SIDECAR_CIRCUIT_MAX_FAILURES,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  private prune(): void {
    const cutoff = this.clock() - this.windowMs;
    while (this.failureTimestamps.length > 0 && this.failureTimestamps[0] < cutoff) {
      this.failureTimestamps.shift();
    }
    if (this.failureTimestamps.length < this.maxFailures) {
      this.wasOpen = false;
    }
  }

  isOpen(): boolean {
    this.prune();
    return this.failureTimestamps.length >= this.maxFailures;
  }

  recentFailureCount(): number {
    this.prune();
    return this.failureTimestamps.length;
  }

  recordFailure(reason: string): boolean {
    this.prune();
    this.failureTimestamps.push(this.clock());
    const openNow = this.failureTimestamps.length >= this.maxFailures;
    if (openNow && !this.wasOpen) {
      this.wasOpen = true;
      perfBaseline.recordRustSidecarEvent(this.role, PerfRustSidecarEventKind.CircuitOpen, reason);
      console.warn(
        `[RustBridge] Circuit breaker opened for role=${this.role} after ${this.failureTimestamps.length} failures (last=${reason})`,
      );
    }
    return openNow;
  }

  reset(): void {
    this.failureTimestamps.length = 0;
    this.wasOpen = false;
  }
}

const sharedBreakers = new Map<RustSidecarRole, RustSidecarCircuitBreaker>();

export function getSharedCircuitBreaker(role: RustSidecarRole): RustSidecarCircuitBreaker {
  let breaker = sharedBreakers.get(role);
  if (!breaker) {
    breaker = new RustSidecarCircuitBreaker(role);
    sharedBreakers.set(role, breaker);
  }
  return breaker;
}

export function resetSharedCircuitBreakersForTests(): void {
  for (const breaker of sharedBreakers.values()) {
    breaker.reset();
  }
  sharedBreakers.clear();
}

export function buildAllowlistedSidecarEnv(
  sourceEnv: NodeJS.ProcessEnv = process.env,
  extraEnv?: Record<string, string | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of RUST_SIDECAR_ENV_ALLOWLIST) {
    const val = sourceEnv[key];
    if (typeof val === 'string') {
      out[key] = val;
    }
  }
  if (extraEnv) {
    for (const [key, val] of Object.entries(extraEnv)) {
      if (typeof val === 'string') {
        out[key] = val;
      }
    }
  }
  return out;
}

function resolveProcessSupervisorPath(): string | null {
  const bundled = remoteWorkerPath(RemoteWorkerFile.ProcessSupervisor);
  if (fs.existsSync(bundled)) return bundled;
  const sourceFallback = path.resolve(__dirname, '../../remote', RemoteWorkerFile.ProcessSupervisor);
  if (fs.existsSync(sourceFallback)) return sourceFallback;
  return null;
}

interface PendingRequest {
  requestId: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cancelTimer?: ReturnType<typeof setTimeout>;
}

interface HelloBody {
  secret?: unknown;
  role?: unknown;
  pid?: unknown;
  capabilities?: unknown;
}

export interface RustSidecarHeartbeatOptions {
  intervalMs: number;
  timeoutMs: number;
  maxMissed: number;
  shouldPing?: () => boolean;
}

export type RustSidecarEventListener = (frame: DecodedRustIpcFrame) => void;
export type RustSidecarDisconnectListener = (reason: string) => void;

export interface RustSidecarClientOptions {
  role: RustSidecarRole;
  resolveBinaryPath: () => string | null;
  handshakeTimeoutMs?: number;
  circuitWindowMs?: number;
  circuitMaxFailures?: number;
  circuitBreaker?: RustSidecarCircuitBreaker;
  extraEnv?: () => Record<string, string | undefined>;
  buildHelloAckPayload?: () => Record<string, unknown>;
  useProcessSupervisor?: boolean;
  idleTimeoutMs?: number;
  heartbeat?: RustSidecarHeartbeatOptions;
  now?: () => number;
}

type ManagedChild = ChildProcess | SupervisedProcess;

function timingSafeSecretEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isChildAlive(child: ManagedChild): boolean {
  if (child instanceof SupervisedProcess) {
    return !child.closed;
  }
  return child.exitCode === null && child.signalCode === null;
}

/**
 * Supervises one OS-isolated Rust sidecar process communicating over a
 * per-launch UDS / Windows Named Pipe with secret authentication, epoch
 * fencing, cooperative cancellation, Worker-Thread process supervision,
 * allowlisted environment, optional idle reaping/heartbeat, and shared
 * crash-loop circuit breaking.
 */
export class RustSidecarClient {
  private server: net.Server | null = null;
  private socket: net.Socket | null = null;
  private socketPath: string | null = null;
  private child: ManagedChild | null = null;
  private handshakePid: number | undefined;
  private lastExitPromise: Promise<void> = Promise.resolve();
  private secret: string | null = null;
  private epoch = 0;
  private ready = false;
  private terminating = false;
  private starting: Promise<void> | null = null;
  private negotiatedCapabilities = new Set<string>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly eventListeners = new Set<RustSidecarEventListener>();
  private readonly disconnectListeners = new Set<RustSidecarDisconnectListener>();
  private readonly decoder = new IpcFrameDecoder();
  private readonly handshakeTimeoutMs: number;
  private readonly circuitBreaker: RustSidecarCircuitBreaker;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimeout: ReturnType<typeof setTimeout> | null = null;
  private pendingHeartbeatId: string | null = null;
  private missedHeartbeats = 0;

  constructor(private readonly options: RustSidecarClientOptions) {
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? RUST_IPC_HANDSHAKE_TIMEOUT_MS;
    if (options.circuitBreaker) {
      this.circuitBreaker = options.circuitBreaker;
    } else if (
      options.circuitWindowMs !== undefined
      || options.circuitMaxFailures !== undefined
      || options.now !== undefined
    ) {
      this.circuitBreaker = new RustSidecarCircuitBreaker(
        options.role,
        options.circuitWindowMs ?? RUST_SIDECAR_CIRCUIT_WINDOW_MS,
        options.circuitMaxFailures ?? RUST_SIDECAR_CIRCUIT_MAX_FAILURES,
        options.now ?? (() => Date.now()),
      );
    } else {
      this.circuitBreaker = getSharedCircuitBreaker(options.role);
    }
  }

  get pid(): number | undefined {
    return this.child?.pid ?? this.handshakePid;
  }

  get currentEpoch(): number {
    return this.epoch;
  }

  get capabilities(): ReadonlySet<string> {
    return this.negotiatedCapabilities;
  }

  isCircuitOpen(): boolean {
    return this.circuitBreaker.isOpen();
  }

  recentFailureCount(): number {
    return this.circuitBreaker.recentFailureCount();
  }

  resetCircuit(): void {
    this.circuitBreaker.reset();
  }

  recordExternalFailure(reason: string): void {
    this.circuitBreaker.recordFailure(reason);
  }

  /** Resolves once the current (or most recently terminated) OS process has exited. */
  waitForExit(): Promise<void> {
    return this.lastExitPromise;
  }

  onEvent(listener: RustSidecarEventListener): () => void {
    this.eventListeners.add(listener);
    return () => { this.eventListeners.delete(listener); };
  }

  onDisconnect(listener: RustSidecarDisconnectListener): () => void {
    this.disconnectListeners.add(listener);
    return () => { this.disconnectListeners.delete(listener); };
  }

  isReady(): boolean {
    return this.ready && !!this.socket && !this.socket.destroyed && !!this.child && !this.terminating;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleReap(): void {
    this.clearIdleTimer();
    const idleMs = this.options.idleTimeoutMs;
    if (!idleMs || idleMs <= 0 || !this.ready || this.pending.size > 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.ready && this.pending.size === 0 && !this.terminating) {
        void this.dispose();
      }
    }, idleMs);
    this.idleTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = null;
    }
    this.pendingHeartbeatId = null;
    this.missedHeartbeats = 0;
  }

  private startHeartbeat(epoch: number): void {
    this.stopHeartbeat();
    const cfg = this.options.heartbeat;
    if (!cfg || cfg.intervalMs <= 0) return;
    this.heartbeatInterval = setInterval(() => {
      if (this.epoch !== epoch || !this.isReady()) return;
      if (cfg.shouldPing && !cfg.shouldPing()) return;
      if (this.pendingHeartbeatId) return;

      const pingId = crypto.randomUUID();
      this.pendingHeartbeatId = pingId;
      const env: RustIpcEnvelope = {
        protocolVersion: RUST_IPC_PROTOCOL_VERSION,
        kind: RustIpcMessageKind.Heartbeat,
        epoch,
        requestId: pingId,
      };
      try {
        this.socket?.write(encodeIpcFrame(env));
      } catch {
        this.handleUnexpectedCrash(epoch, 'HEARTBEAT_WRITE_ERROR');
        return;
      }

      this.heartbeatTimeout = setTimeout(() => {
        if (this.epoch !== epoch || this.pendingHeartbeatId !== pingId) return;
        this.pendingHeartbeatId = null;
        this.missedHeartbeats += 1;
        if (this.missedHeartbeats >= cfg.maxMissed) {
          this.handleUnexpectedCrash(epoch, 'HEARTBEAT_TIMEOUT');
        }
      }, cfg.timeoutMs);
      this.heartbeatTimeout.unref?.();
    }, cfg.intervalMs);
    this.heartbeatInterval.unref?.();
  }

  sendEvent(op: string, body: unknown, payload: Buffer = Buffer.alloc(0), requestId?: string): void {
    if (!this.ready || !this.socket || this.socket.destroyed) {
      throw new RustSidecarTransportError('Rust sidecar connection unavailable', 'NOT_CONNECTED');
    }
    this.clearIdleTimer();
    const envelope: RustIpcEnvelope = {
      protocolVersion: RUST_IPC_PROTOCOL_VERSION,
      kind: RustIpcMessageKind.Event,
      epoch: this.epoch,
      ...(requestId ? { requestId } : {}),
      op,
      body,
    };
    try {
      this.socket.write(encodeIpcFrame(envelope, payload));
    } catch (error) {
      this.handleUnexpectedCrash(this.epoch, 'IPC_WRITE_ERROR');
      throw new RustSidecarTransportError(
        `Failed to write IPC event: ${error instanceof Error ? error.message : String(error)}`,
        'IPC_WRITE_ERROR',
      );
    }
  }

  async ensureStarted(): Promise<void> {
    if (this.ready && this.socket && !this.socket.destroyed && this.child && !this.terminating) {
      return;
    }
    if (this.isCircuitOpen()) {
      throw new RustSidecarTransportError('Rust sidecar circuit breaker is open', 'CIRCUIT_OPEN');
    }
    if (this.starting) {
      return this.starting;
    }
    const startPromise = this.launch().finally(() => {
      if (this.starting === startPromise) {
        this.starting = null;
      }
    });
    this.starting = startPromise;
    return startPromise;
  }

  private async launch(): Promise<void> {
    const binaryPath = this.options.resolveBinaryPath();
    if (!binaryPath) {
      throw new RustSidecarTransportError('Rust sidecar binary not found', 'BINARY_MISSING');
    }

    await this.disposeInternal(false);

    const epoch = ++this.epoch;
    const secret = crypto.randomBytes(32).toString('hex');
    const socketPath = buildRustSidecarSocketPath(this.options.role);
    preparePosixSocketDir(socketPath);

    this.secret = secret;
    this.socketPath = socketPath;
    this.ready = false;
    this.terminating = false;
    this.negotiatedCapabilities.clear();
    this.decoder.reset();

    perfBaseline.recordRustSidecarEvent(this.options.role, PerfRustSidecarEventKind.EligibleLaunch);

    let handshakeResolve!: () => void;
    let handshakeReject!: (error: Error) => void;
    let handshakeSettled = false;
    let failureRecorded = false;
    const recordLaunchFailure = (reason: string) => {
      if (failureRecorded) return;
      failureRecorded = true;
      this.circuitBreaker.recordFailure(reason);
    };
    const handshakePromise = new Promise<void>((resolve, reject) => {
      handshakeResolve = () => {
        if (handshakeSettled) return;
        handshakeSettled = true;
        resolve();
      };
      handshakeReject = (error: Error) => {
        if (handshakeSettled) return;
        handshakeSettled = true;
        reject(error);
      };
    });

    const server = net.createServer((conn) => {
      if (this.epoch !== epoch || this.socket) {
        conn.destroy();
        return;
      }
      this.socket = conn;
      conn.on('data', (chunk: Buffer) => {
        if (this.epoch !== epoch) return;
        try {
          const frames = this.decoder.push(chunk);
          for (const frame of frames) {
            this.handleFrame(epoch, conn, frame, handshakeResolve, handshakeReject);
          }
        } catch (error) {
          const err = new RustSidecarTransportError(
            `Rust IPC decode error: ${error instanceof Error ? error.message : String(error)}`,
            'IPC_DECODE_ERROR',
          );
          handshakeReject(err);
          this.handleUnexpectedCrash(epoch, 'IPC_DECODE_ERROR');
        }
      });
      conn.on('error', () => {
        if (this.epoch !== epoch) return;
        handshakeReject(new RustSidecarTransportError('Rust IPC socket error', 'IPC_SOCKET_ERROR'));
        this.handleUnexpectedCrash(epoch, 'IPC_SOCKET_ERROR');
      });
      conn.on('close', () => {
        if (this.epoch !== epoch) return;
        if (!handshakeSettled) {
          handshakeReject(new RustSidecarTransportError('Rust IPC socket closed before handshake', 'IPC_EOF'));
        }
        if (!this.terminating) {
          this.handleUnexpectedCrash(epoch, 'IPC_CLOSED');
        }
      });
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => {
        if (process.platform !== 'win32') {
          try { fs.chmodSync(socketPath, 0o600); } catch { /* Best effort. */ }
        }
        resolve();
      });
    });

    const childEnv: Record<string, string> = {
      ...buildAllowlistedSidecarEnv(process.env, this.options.extraEnv?.()),
      [RustSidecarEnvVar.Socket]: socketPath,
      [RustSidecarEnvVar.Secret]: secret,
      [RustSidecarEnvVar.Epoch]: String(epoch),
    };

    const supervisorPath = this.options.useProcessSupervisor === false
      ? null
      : resolveProcessSupervisorPath();
    let child: ManagedChild;
    if (supervisorPath) {
      child = new SupervisedProcess(
        {
          executable: binaryPath,
          args: [],
          options: {
            env: childEnv,
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe'],
          },
        },
        supervisorPath,
      );
    } else {
      const raw = spawn(binaryPath, [], {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        env: childEnv,
      });
      raw.unref();
      child = raw;
    }
    this.child = child;

    let resolveExit!: () => void;
    this.lastExitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    perfBaseline.recordRemoteWorkerSpawn(`rust-${this.options.role}`);
    if (child.pid) {
      perfBaseline.registerProcess(child.pid, PerfProcessRole.RustSidecar);
    } else if (child instanceof SupervisedProcess) {
      child.once('spawn', () => {
        if (child.pid) {
          perfBaseline.registerProcess(child.pid, PerfProcessRole.RustSidecar);
        }
      });
    }

    let stderrTail = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (text: string) => {
      stderrTail = `${stderrTail}${text}`.slice(-512);
    });

    child.once('error', (error: Error) => {
      if (this.epoch !== epoch) return;
      handshakeReject(new RustSidecarTransportError(`Rust sidecar spawn error: ${error.message}`, 'SPAWN_ERROR'));
      if (handshakeSettled) {
        this.handleUnexpectedCrash(epoch, 'SPAWN_ERROR');
      } else {
        recordLaunchFailure('SPAWN_ERROR');
      }
    });
    child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (child.pid) perfBaseline.unregisterProcess(child.pid);
      resolveExit();
      if (this.epoch !== epoch) return;
      const reason = `EXIT_${code ?? signal ?? 'UNKNOWN'}`;
      if (!handshakeSettled) {
        handshakeReject(new RustSidecarTransportError(
          `Rust sidecar exited before handshake (${reason})${stderrTail ? `: ${stderrTail.trim()}` : ''}`,
          reason,
        ));
        recordLaunchFailure(reason);
        return;
      }
      if (!this.terminating) {
        this.handleUnexpectedCrash(epoch, reason);
      }
    });

    const timer = setTimeout(() => {
      handshakeReject(new RustSidecarTransportError('Rust sidecar handshake timed out', 'HANDSHAKE_TIMEOUT'));
      recordLaunchFailure('HANDSHAKE_TIMEOUT');
    }, this.handshakeTimeoutMs);
    timer.unref?.();

    try {
      await handshakePromise;
      if (this.epoch !== epoch || this.terminating) {
        throw new RustSidecarTransportError('Rust sidecar disposed during startup', 'DISPOSED');
      }
      perfBaseline.recordRustSidecarEvent(this.options.role, PerfRustSidecarEventKind.HandshakeOk);
      this.startHeartbeat(epoch);
      this.scheduleIdleReap();
    } catch (error) {
      if (this.epoch === epoch && !this.terminating) {
        recordLaunchFailure(
          error instanceof RustSidecarTransportError ? (error.causeCode ?? 'START_FAILED') : 'START_FAILED',
        );
      }
      await this.disposeInternal(false);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private handleFrame(
    epoch: number,
    conn: net.Socket,
    frame: DecodedRustIpcFrame,
    onHandshakeOk: () => void,
    onHandshakeFail: (err: Error) => void,
  ): void {
    const env = frame.envelope;
    if (env.protocolVersion !== RUST_IPC_PROTOCOL_VERSION || env.epoch !== epoch) {
      onHandshakeFail(new RustSidecarTransportError('Rust IPC protocol/epoch mismatch', 'PROTOCOL_MISMATCH'));
      this.handleUnexpectedCrash(epoch, 'PROTOCOL_MISMATCH');
      return;
    }

    if (!this.ready) {
      if (env.kind !== RustIpcMessageKind.Hello) {
        onHandshakeFail(new RustSidecarTransportError('Unexpected frame before Hello', 'HANDSHAKE_PROTOCOL'));
        this.handleUnexpectedCrash(epoch, 'HANDSHAKE_PROTOCOL');
        return;
      }
      const body = (env.body ?? {}) as HelloBody;
      const receivedSecret = typeof body.secret === 'string' ? body.secret : '';
      const validSecret = this.secret !== null && timingSafeSecretEqual(this.secret, receivedSecret);
      const validRole = body.role === this.options.role;
      const caps = Array.isArray(body.capabilities)
        ? body.capabilities.filter((item): item is string => typeof item === 'string')
        : [];
      if (!validSecret || !validRole) {
        const rejectAck: RustIpcEnvelope = {
          protocolVersion: RUST_IPC_PROTOCOL_VERSION,
          kind: RustIpcMessageKind.HelloAck,
          epoch,
          body: { accepted: false, capabilities: [] },
        };
        try { conn.write(encodeIpcFrame(rejectAck)); } catch { /* Best effort. */ }
        onHandshakeFail(new RustSidecarTransportError('Rust sidecar failed handshake auth', 'AUTH_FAILED'));
        this.handleUnexpectedCrash(epoch, 'AUTH_FAILED');
        return;
      }

      this.negotiatedCapabilities = new Set(caps);
      if (typeof body.pid === 'number' && Number.isSafeInteger(body.pid) && body.pid > 0) {
        this.handshakePid = body.pid;
        perfBaseline.registerProcess(body.pid, PerfProcessRole.RustSidecar);
      }
      this.ready = true;
      const extraAck = this.options.buildHelloAckPayload?.() ?? {};
      const ack: RustIpcEnvelope = {
        protocolVersion: RUST_IPC_PROTOCOL_VERSION,
        kind: RustIpcMessageKind.HelloAck,
        epoch,
        body: { ...extraAck, accepted: true, capabilities: caps },
      };
      conn.write(encodeIpcFrame(ack));
      onHandshakeOk();
      return;
    }

    if (env.kind === RustIpcMessageKind.Heartbeat) {
      if (!this.pendingHeartbeatId || !env.requestId || env.requestId === this.pendingHeartbeatId) {
        this.pendingHeartbeatId = null;
        this.missedHeartbeats = 0;
        if (this.heartbeatTimeout) {
          clearTimeout(this.heartbeatTimeout);
          this.heartbeatTimeout = null;
        }
      }
      return;
    }

    if (env.kind === RustIpcMessageKind.Event) {
      for (const listener of this.eventListeners) {
        try { listener(frame); } catch { /* Listener errors must not corrupt IPC loop. */ }
      }
      return;
    }

    if (env.kind === RustIpcMessageKind.Response && env.requestId) {
      const entry = this.pending.get(env.requestId);
      if (!entry) return;
      this.pending.delete(env.requestId);
      clearTimeout(entry.timer);
      if (entry.cancelTimer) clearTimeout(entry.cancelTimer);
      this.scheduleIdleReap();
      if (env.errorCode) {
        entry.reject(new RustSidecarDomainError(env.errorCode, env.transient === true));
      } else {
        entry.resolve(env.body);
      }
    }
  }

  private handleUnexpectedCrash(epoch: number, reason: string): void {
    if (this.epoch !== epoch || this.terminating) return;
    this.circuitBreaker.recordFailure(reason);
    void this.disposeInternal(true, reason);
  }

  async request<T>(
    op: string,
    body: unknown,
    options: {
      payload?: Buffer;
      timeoutMs?: number;
      signal?: AbortSignal;
      waitForExitOnDisconnect?: boolean;
    } = {},
  ): Promise<T> {
    await this.ensureStarted();
    if (!this.negotiatedCapabilities.has(op)) {
      throw new RustSidecarTransportError(`Capability not supported: ${op}`, 'CAPABILITY_UNSUPPORTED');
    }
    const conn = this.socket;
    if (!conn || conn.destroyed || !this.ready) {
      throw new RustSidecarTransportError('Rust sidecar connection unavailable', 'NOT_CONNECTED');
    }
    this.clearIdleTimer();

    const requestId = crypto.randomUUID();
    const epoch = this.epoch;
    // A concurrent read can restart the sidecar before the writer retries.
    // Fence only the process that actually received this request.
    const processExit = this.lastExitPromise;
    const timeoutMs = options.timeoutMs ?? 30_000;

    return new Promise<T>((resolve, reject) => {
      const cleanupAbort = () => {
        if (options.signal) options.signal.removeEventListener('abort', onAbort);
      };

      const settleResolve = (value: unknown) => {
        cleanupAbort();
        resolve(value as T);
      };
      const settleReject = (error: Error) => {
        cleanupAbort();
        reject(error);
      };

      const triggerCancel = (reason: string) => {
        const current = this.pending.get(requestId);
        if (!current) return;
        this.sendCancelFrame(epoch, requestId);
        if (!current.cancelTimer) {
          // Cooperative cancel grace window; force-terminate sidecar only if it fails to acknowledge.
          current.cancelTimer = setTimeout(() => {
            if (this.pending.has(requestId) && this.epoch === epoch) {
              this.handleUnexpectedCrash(epoch, reason);
            }
          }, 1_000);
          current.cancelTimer.unref?.();
        }
      };

      const onAbort = () => triggerCancel('CANCEL_WATCHDOG');
      if (options.signal?.aborted) {
        settleReject(new RustSidecarDomainError('FILE_ACCESS_DENIED', true));
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => triggerCancel('REQUEST_TIMEOUT'), timeoutMs);
      timer.unref?.();

      this.pending.set(requestId, {
        requestId,
        resolve: settleResolve,
        reject: settleReject,
        timer,
      });

      const envelope: RustIpcEnvelope = {
        protocolVersion: RUST_IPC_PROTOCOL_VERSION,
        kind: RustIpcMessageKind.Request,
        epoch,
        requestId,
        op,
        timeoutMs,
        body,
      };
      try {
        conn.write(encodeIpcFrame(envelope, options.payload));
      } catch (error) {
        this.pending.delete(requestId);
        clearTimeout(timer);
        cleanupAbort();
        this.handleUnexpectedCrash(epoch, 'IPC_WRITE_ERROR');
        reject(new RustSidecarTransportError(
          `Failed to write IPC request: ${error instanceof Error ? error.message : String(error)}`,
          'IPC_WRITE_ERROR',
        ));
      }
    }).catch(async (error: unknown) => {
      if (options.waitForExitOnDisconnect && error instanceof RustSidecarTransportError) {
        await processExit;
      }
      throw error;
    });
  }

  private sendCancelFrame(epoch: number, requestId: string): void {
    if (this.epoch !== epoch || !this.socket || this.socket.destroyed) return;
    const cancelEnvelope: RustIpcEnvelope = {
      protocolVersion: RUST_IPC_PROTOCOL_VERSION,
      kind: RustIpcMessageKind.Cancel,
      epoch,
      requestId,
    };
    try {
      this.socket.write(encodeIpcFrame(cancelEnvelope));
    } catch {
      // If socket write fails, crash handler will settle pending requests.
    }
  }

  private async disposeInternal(rejectPending: boolean, reason = 'DISPOSED'): Promise<void> {
    this.terminating = true;
    this.ready = false;
    this.clearIdleTimer();
    this.stopHeartbeat();
    this.negotiatedCapabilities.clear();
    this.secret = null;
    this.decoder.reset();

    const socket = this.socket;
    this.socket = null;
    if (socket && !socket.destroyed) {
      socket.destroy();
    }

    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise<void>(resolve => {
        try { server.close(() => resolve()); } catch { resolve(); }
      });
    }

    const child = this.child;
    this.child = null;
    if (this.handshakePid) {
      perfBaseline.unregisterProcess(this.handshakePid);
      this.handshakePid = undefined;
    }
    if (child && isChildAlive(child)) {
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(killTimer);
          resolve();
        };
        child.once('exit', done);
        const killTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch { /* Already exited. */ }
          done();
        }, 500);
        killTimer.unref?.();
        try { child.kill('SIGTERM'); } catch { done(); }
      });
    }

    cleanupPosixSocket(this.socketPath);
    this.socketPath = null;

    if (rejectPending) {
      const error = new RustSidecarTransportError(`Rust sidecar disconnected (${reason})`, reason);
      for (const [id, entry] of this.pending) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        if (entry.cancelTimer) clearTimeout(entry.cancelTimer);
        entry.reject(error);
      }
      for (const listener of this.disconnectListeners) {
        try { listener(reason); } catch { /* Disconnect observers must not throw. */ }
      }
    }
    this.terminating = false;
  }

  async dispose(): Promise<void> {
    this.epoch += 1;
    await this.disposeInternal(true, 'DISPOSED');
  }
}
