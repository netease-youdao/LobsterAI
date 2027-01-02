import { EventEmitter } from 'events';
import fs from 'fs';

import { perfBaseline, PerfRustSidecarEventKind } from '../perfBaseline';
import { isPackagedElectronRuntime, resolveRustSidecarBinary } from './binaryPath';
import {
  RustBridgeFallbackReason,
  RustRolloutMode,
  RustSidecarBinaryName,
  RustSidecarEnvVar,
  RustSidecarRole,
} from './constants';
import { resolveRustRolloutMode } from './fileSnapshotBridge';
import { type DecodedRustIpcFrame } from './ipcFrame';
import {
  getSharedCircuitBreaker,
  RustSidecarClient,
  RustSidecarTransportError,
} from './sidecarClient';

export interface RustRemoteNetFallbackEvent {
  reason: RustBridgeFallbackReason;
  detail?: string;
}

let modeOverride: RustRolloutMode | null = null;
let binaryResolverOverride: (() => string | null) | null = null;
let extraEnvOverride: (() => Record<string, string | undefined>) | null = null;
let caPemProviderOverride: (() => string | null) | null = null;
let allowInsecureLoopbackOverride: boolean | null = null;
let fallbackObserver: ((event: RustRemoteNetFallbackEvent) => void) | null = null;

export function resolveRustRemoteNetMode(
  env: NodeJS.ProcessEnv = process.env,
): RustRolloutMode {
  return resolveRustRolloutMode(RustSidecarEnvVar.RemoteNetMode, modeOverride, env);
}

export function setRustRemoteNetMode(mode: RustRolloutMode | null): void {
  modeOverride = mode;
}

export function setRustRemoteNetBinaryResolver(resolver: (() => string | null) | null): void {
  binaryResolverOverride = resolver;
}

export function setRustRemoteNetExtraEnv(provider: (() => Record<string, string | undefined>) | null): void {
  extraEnvOverride = provider;
}

export function setRustRemoteNetCaPemProvider(provider: (() => string | null) | null): void {
  caPemProviderOverride = provider;
}

export function setRustRemoteNetAllowInsecureLoopback(allowed: boolean | null): void {
  allowInsecureLoopbackOverride = allowed;
}

export function setRustRemoteNetFallbackObserver(
  observer: ((event: RustRemoteNetFallbackEvent) => void) | null,
): void {
  fallbackObserver = observer;
}

export function isRustRemoteNetCircuitOpen(): boolean {
  return getSharedCircuitBreaker(RustSidecarRole.RemoteNet).isOpen();
}

export function recordRustRemoteNetFailure(reason: string): boolean {
  return getSharedCircuitBreaker(RustSidecarRole.RemoteNet).recordFailure(reason);
}

export function isRustRemoteNetBinaryAvailable(): boolean {
  const binaryPath = binaryResolverOverride
    ? binaryResolverOverride()
    : resolveRustSidecarBinary(RustSidecarBinaryName.RemoteNet);
  return binaryPath !== null;
}

/**
 * Resolve controlled CA PEM content inside Electron Main so `lobster-remote-net`
 * never needs to open arbitrary filesystem paths directly.
 */
function resolveControlledCaPem(extraEnv?: Record<string, string | undefined>): string | null {
  if (caPemProviderOverride) {
    return caPemProviderOverride();
  }
  const candidatePath = (!isPackagedElectronRuntime() ? extraEnv?.LOBSTERAI_RUST_NET_EXTRA_CA_PEM : undefined)
    ?? process.env.NODE_EXTRA_CA_CERTS;
  if (!candidatePath?.trim()) return null;
  try {
    return fs.readFileSync(candidatePath.trim(), 'utf8');
  } catch {
    return null;
  }
}

/**
 * Child-process-shaped adapter backed by the isolated `lobster-remote-net`
 * Rust sidecar over authenticated UDS / Named Pipe binary IPC.
 *
 * Preserves responsibility and credential minimization: no core DB handles,
 * no local tool bridge, no login refresh tokens, allowlisted env, and
 * supervisor-delivered CA PEM content.
 */
export class RustRemoteNetProcess extends EventEmitter {
  readonly isRustRemoteNet = true;
  private readonly client: RustSidecarClient;
  private _closed = false;
  private _exitCode: number | null = null;
  private _signalCode: NodeJS.Signals | null = null;
  private readonly unsubEvent: () => void;
  private readonly unsubDisconnect: () => void;

  constructor(options?: {
    resolveBinaryPath?: () => string | null;
    extraEnv?: () => Record<string, string | undefined>;
    caPem?: () => string | null;
    allowInsecureLoopback?: boolean;
  }) {
    super();
    const envProvider = options?.extraEnv ?? extraEnvOverride ?? undefined;
    this.client = new RustSidecarClient({
      role: RustSidecarRole.RemoteNet,
      circuitBreaker: getSharedCircuitBreaker(RustSidecarRole.RemoteNet),
      resolveBinaryPath: options?.resolveBinaryPath
        ?? binaryResolverOverride
        ?? (() => resolveRustSidecarBinary(RustSidecarBinaryName.RemoteNet)),
      // Keep env strictly minimal; translate legacy test env overrides into HelloAck payload.
      extraEnv: () => ({}),
      buildHelloAckPayload: () => {
        const extra = envProvider?.();
        const caPem = options?.caPem ? options.caPem() : resolveControlledCaPem(extra);
        const allowInsecure = options?.allowInsecureLoopback
          ?? allowInsecureLoopbackOverride
          ?? (extra?.LOBSTERAI_RUST_NET_ALLOW_LOOPBACK_HTTP === '1');
        return {
          ...(caPem ? { caPem } : {}),
          ...(allowInsecure ? { allowInsecureLoopback: true } : {}),
        };
      },
    });
    this.unsubEvent = this.client.onEvent((frame) => this.handleEventFrame(frame));
    this.unsubDisconnect = this.client.onDisconnect((reason) => {
      if (this._closed) return;
      this._closed = true;
      this._exitCode = reason === 'DISPOSED' ? 0 : 1;
      this.emit('exit', this._exitCode, this._signalCode);
    });
  }

  get pid(): number | undefined {
    return this.client.pid;
  }

  get connected(): boolean {
    return !this._closed && this.client.isReady();
  }

  get closed(): boolean {
    return this._closed;
  }

  get exitCode(): number | null {
    return this._exitCode;
  }

  get signalCode(): NodeJS.Signals | null {
    return this._signalCode;
  }

  waitForExit(): Promise<void> {
    return this.client.waitForExit();
  }

  async start(): Promise<void> {
    await this.client.ensureStarted();
    this.emit('spawn', 0);
  }

  send(message: Record<string, unknown>, binaryPayload?: Buffer): void {
    if (this._closed || !this.client.isReady()) {
      throw new RustSidecarTransportError('Rust remote-net sidecar is not connected', 'NOT_CONNECTED');
    }
    const op = typeof message.type === 'string' ? message.type : '';
    const payload = binaryPayload ?? (Buffer.isBuffer(message.binaryPayload) ? message.binaryPayload : Buffer.alloc(0));
    if ('binaryPayload' in message) {
      const { binaryPayload: _drop, ...clean } = message;
      this.client.sendEvent(op, clean, payload);
      return;
    }
    this.client.sendEvent(op, message, payload);
  }

  kill(signal: NodeJS.Signals = 'SIGKILL'): void {
    if (this._closed) return;
    this._signalCode = signal;
    this.unsubEvent();
    this.unsubDisconnect();
    void this.client.dispose().finally(() => {
      if (this._closed) return;
      this._closed = true;
      this._exitCode = null;
      this.emit('exit', this._exitCode, this._signalCode);
    });
  }

  private handleEventFrame(frame: DecodedRustIpcFrame): void {
    if (this._closed) return;
    const raw = frame.envelope.body;
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as Record<string, unknown>;
    if (frame.payload.length > 0 || msg.bodyFrame === true) {
      this.emit('message', { ...msg, binaryPayload: frame.payload });
    } else {
      this.emit('message', msg);
    }
  }
}

export function notifyRustRemoteNetFallback(reason: RustBridgeFallbackReason, detail?: string): void {
  perfBaseline.recordRustSidecarEvent(RustSidecarRole.RemoteNet, PerfRustSidecarEventKind.Fallback, reason);
  fallbackObserver?.({ reason, detail });
  if (reason !== RustBridgeFallbackReason.KillSwitch) {
    console.warn(`[RustBridge] remote-net falling back to Node worker (reason=${reason}${detail ? `, detail=${detail}` : ''})`);
  }
}

export function resetRustRemoteNetBridgeForTests(): void {
  modeOverride = null;
  binaryResolverOverride = null;
  extraEnvOverride = null;
  caPemProviderOverride = null;
  allowInsecureLoopbackOverride = null;
  fallbackObserver = null;
  getSharedCircuitBreaker(RustSidecarRole.RemoteNet).reset();
}
