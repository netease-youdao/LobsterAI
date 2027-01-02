import { EventEmitter } from 'events';

import { perfBaseline, PerfCompanionSource, PerfRustSidecarEventKind } from '../perfBaseline';
import { resolveRustSidecarBinary } from './binaryPath';
import {
  RUST_COMPANION_HEARTBEAT_INTERVAL_MS,
  RUST_COMPANION_HEARTBEAT_MAX_MISSED,
  RUST_COMPANION_HEARTBEAT_TIMEOUT_MS,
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

export interface CompanionNativeStateSnapshot {
  appId: string | null;
  pid: number | null;
  cursorKind: 'text' | 'system' | 'custom' | null;
  userBusy: boolean;
}

export interface CompanionFallbackEvent {
  reason: RustBridgeFallbackReason;
  detail?: string;
}

let modeOverride: RustRolloutMode | null = null;
let binaryResolverOverride: (() => string | null) | null = null;
let fallbackObserver: ((event: CompanionFallbackEvent) => void) | null = null;

export function resolveRustCompanionMode(
  env: NodeJS.ProcessEnv = process.env,
): RustRolloutMode {
  return resolveRustRolloutMode(RustSidecarEnvVar.CompanionMode, modeOverride, env);
}

export function setRustCompanionMode(mode: RustRolloutMode | null): void {
  modeOverride = mode;
}

export function setRustCompanionBinaryResolver(resolver: (() => string | null) | null): void {
  binaryResolverOverride = resolver;
}

export function setRustCompanionFallbackObserver(
  observer: ((event: CompanionFallbackEvent) => void) | null,
): void {
  fallbackObserver = observer;
}

export function isRustCompanionBinaryAvailable(): boolean {
  const binaryPath = binaryResolverOverride
    ? binaryResolverOverride()
    : resolveRustSidecarBinary(RustSidecarBinaryName.CompanionNative);
  return binaryPath !== null;
}

/**
 * Shared native background monitor bridge for Desktop Companion Phase 1
 * (drag monitor & Windows foreground app monitor).
 *
 * Replaces macOS JXA `osascript` polling and Windows `koffi` foreground polling
 * while preserving instant fallback when Kill-Switch or circuit breaker trips.
 * On-demand zero-polling synchronous queries (`cursorKind`, `isUserBusy`) stay
 * in-process until Phase 2 `napi-rs` consolidation with `selection-hook`.
 */
export class RustCompanionNativeBridge extends EventEmitter {
  private client: RustSidecarClient | null = null;
  private dragSubscribers = 0;
  private foregroundSubscribers = 0;
  private unsubEvent: (() => void) | null = null;
  private unsubDisconnect: (() => void) | null = null;

  get pid(): number | undefined {
    return this.client?.pid;
  }

  isRunning(): boolean {
    return !!this.client?.isReady();
  }

  isCircuitOpen(): boolean {
    return getSharedCircuitBreaker(RustSidecarRole.CompanionNative).isOpen();
  }

  private getOrCreateClient(): RustSidecarClient {
    if (!this.client) {
      this.client = new RustSidecarClient({
        role: RustSidecarRole.CompanionNative,
        circuitBreaker: getSharedCircuitBreaker(RustSidecarRole.CompanionNative),
        heartbeat: {
          intervalMs: RUST_COMPANION_HEARTBEAT_INTERVAL_MS,
          timeoutMs: RUST_COMPANION_HEARTBEAT_TIMEOUT_MS,
          maxMissed: RUST_COMPANION_HEARTBEAT_MAX_MISSED,
          shouldPing: () => this.dragSubscribers > 0 || this.foregroundSubscribers > 0,
        },
        resolveBinaryPath: () => (
          binaryResolverOverride
            ? binaryResolverOverride()
            : resolveRustSidecarBinary(RustSidecarBinaryName.CompanionNative)
        ),
      });
      this.unsubEvent = this.client.onEvent((frame) => this.handleEvent(frame));
      this.unsubDisconnect = this.client.onDisconnect((reason) => {
        if (reason === 'DISPOSED') return;
        this.notifyFallback(RustBridgeFallbackReason.TransportFailure, reason);
        this.emit('fallback', { reason: RustBridgeFallbackReason.TransportFailure, detail: reason });
      });
    }
    return this.client;
  }

  private notifyFallback(reason: RustBridgeFallbackReason, detail?: string): void {
    perfBaseline.recordRustSidecarEvent(RustSidecarRole.CompanionNative, PerfRustSidecarEventKind.Fallback, reason);
    fallbackObserver?.({ reason, detail });
    if (reason !== RustBridgeFallbackReason.KillSwitch) {
      console.warn(`[RustBridge] companion-native falling back to TS/OS monitor (reason=${reason}${detail ? `, detail=${detail}` : ''})`);
    }
  }

  async subscribe(kind: 'drag' | 'foreground'): Promise<boolean> {
    const mode = resolveRustCompanionMode();
    if (mode === RustRolloutMode.Disabled) {
      this.notifyFallback(RustBridgeFallbackReason.KillSwitch);
      return false;
    }

    const sidecar = this.getOrCreateClient();
    if (sidecar.isCircuitOpen()) {
      if (mode === RustRolloutMode.Forced) {
        throw new RustSidecarTransportError('Companion Rust sidecar circuit is open', 'CIRCUIT_OPEN');
      }
      this.notifyFallback(RustBridgeFallbackReason.CircuitOpen);
      return false;
    }

    if (kind === 'drag') this.dragSubscribers += 1;
    else this.foregroundSubscribers += 1;

    try {
      await sidecar.ensureStarted();
      const neededCap = kind === 'drag' ? 'dragMonitor' : 'foregroundMonitor';
      if (!sidecar.capabilities.has(neededCap)) {
        if (kind === 'drag') this.dragSubscribers = Math.max(0, this.dragSubscribers - 1);
        else this.foregroundSubscribers = Math.max(0, this.foregroundSubscribers - 1);
        this.notifyFallback(RustBridgeFallbackReason.CapabilityUnsupported, neededCap);
        return false;
      }
      await this.syncSubscriptions(sidecar);
      return true;
    } catch (error) {
      if (kind === 'drag') this.dragSubscribers = Math.max(0, this.dragSubscribers - 1);
      else this.foregroundSubscribers = Math.max(0, this.foregroundSubscribers - 1);
      if (mode === RustRolloutMode.Forced) {
        throw error;
      }
      const detail = error instanceof RustSidecarTransportError
        ? error.causeCode ?? error.message
        : error instanceof Error
          ? error.message
          : String(error);
      const reason = detail === 'BINARY_MISSING'
        ? RustBridgeFallbackReason.BinaryMissing
        : detail === 'CIRCUIT_OPEN'
          ? RustBridgeFallbackReason.CircuitOpen
          : RustBridgeFallbackReason.TransportFailure;
      this.notifyFallback(reason, detail);
      return false;
    }
  }

  async unsubscribe(kind: 'drag' | 'foreground'): Promise<void> {
    if (kind === 'drag') this.dragSubscribers = Math.max(0, this.dragSubscribers - 1);
    else this.foregroundSubscribers = Math.max(0, this.foregroundSubscribers - 1);

    if (!this.client) return;
    if (this.dragSubscribers === 0 && this.foregroundSubscribers === 0) {
      await this.dispose();
      return;
    }
    if (this.client.isReady()) {
      try {
        await this.syncSubscriptions(this.client);
      } catch {
        // Best-effort unsubscribe.
      }
    }
  }

  async queryState(): Promise<CompanionNativeStateSnapshot | null> {
    const mode = resolveRustCompanionMode();
    if (mode === RustRolloutMode.Disabled) return null;
    const sidecar = this.getOrCreateClient();
    if (sidecar.isCircuitOpen()) return null;
    try {
      await sidecar.ensureStarted();
      const body = await sidecar.request<CompanionNativeStateSnapshot>('queryState', {}, { timeoutMs: 2_000 });
      return body;
    } catch {
      return null;
    }
  }

  private async syncSubscriptions(sidecar: RustSidecarClient): Promise<void> {
    await sidecar.request('set_subscriptions', {
      drag: this.dragSubscribers > 0,
      foreground: this.foregroundSubscribers > 0,
    }, { timeoutMs: 3_000 });
  }

  private handleEvent(frame: DecodedRustIpcFrame): void {
    const op = frame.envelope.op;
    const body = (frame.envelope.body ?? {}) as Record<string, unknown>;
    if (op === 'drag_start') {
      const paths = Array.isArray(body.paths)
        ? body.paths.filter((p): p is string => typeof p === 'string')
        : [];
      this.emit('drag-start', { paths });
    } else if (op === 'drag_end') {
      this.emit('drag-end');
    } else if (op === 'foreground_change') {
      const appId = typeof body.appId === 'string' ? body.appId : null;
      const pid = typeof body.pid === 'number' && Number.isSafeInteger(body.pid) ? body.pid : null;
      if (appId) {
        perfBaseline.recordCompanionWakeup(PerfCompanionSource.WorkspaceEvent);
        this.emit('foreground-change', { appId, pid });
      }
    }
  }

  async dispose(): Promise<void> {
    this.dragSubscribers = 0;
    this.foregroundSubscribers = 0;
    this.unsubEvent?.();
    this.unsubDisconnect?.();
    this.unsubEvent = null;
    this.unsubDisconnect = null;
    const current = this.client;
    this.client = null;
    if (current) {
      await current.dispose();
    }
  }
}

export const rustCompanionBridge = new RustCompanionNativeBridge();

export async function resetRustCompanionBridgeForTests(): Promise<void> {
  await rustCompanionBridge.dispose();
  rustCompanionBridge.removeAllListeners();
  getSharedCircuitBreaker(RustSidecarRole.CompanionNative).reset();
  modeOverride = null;
  binaryResolverOverride = null;
  fallbackObserver = null;
}
