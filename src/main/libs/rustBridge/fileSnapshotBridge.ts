import { perfBaseline, PerfFileSnapshotBackend, PerfRustSidecarEventKind } from '../perfBaseline';
import { resolveRustSidecarBinary } from './binaryPath';
import {
  RUST_SIDECAR_IDLE_REAP_MS,
  RustBridgeFallbackReason,
  RustRolloutMode,
  RustSidecarBinaryName,
  RustSidecarEnvVar,
  RustSidecarRole,
} from './constants';
import {
  getSharedCircuitBreaker,
  RustSidecarClient,
  RustSidecarDomainError,
  RustSidecarTransportError,
} from './sidecarClient';

const RUST_SUPPORTED_SNAPSHOT_OPS = new Set<string>(['capture', 'verify', 'input', 'htmlBundle']);

export interface RustFallbackEvent {
  op: string;
  reason: RustBridgeFallbackReason;
  detail?: string;
}

let modeOverride: RustRolloutMode | null = null;
let binaryPathOverride: (() => string | null) | null = null;
let fallbackObserver: ((event: RustFallbackEvent) => void) | null = null;
let client: RustSidecarClient | null = null;

export function parseRustRolloutEnvValue(raw: string | undefined): RustRolloutMode | null {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === '0' || normalized === 'false' || normalized === 'off' || normalized === 'disabled') {
    return RustRolloutMode.Disabled;
  }
  if (normalized === '1' || normalized === 'true' || normalized === 'auto') {
    return RustRolloutMode.Auto;
  }
  if (normalized === 'force' || normalized === 'forced') {
    return RustRolloutMode.Forced;
  }
  return null;
}

export function resolveRustRolloutMode(
  specificEnvKey: RustSidecarEnvVar,
  override: RustRolloutMode | null,
  env: NodeJS.ProcessEnv = process.env,
): RustRolloutMode {
  if (override !== null) return override;
  const specific = parseRustRolloutEnvValue(env[specificEnvKey]);
  if (specific !== null) return specific;
  const global = parseRustRolloutEnvValue(env[RustSidecarEnvVar.AllSidecarsMode]);
  return global ?? RustRolloutMode.Disabled;
}

export function resolveRustFileSnapshotMode(
  env: NodeJS.ProcessEnv = process.env,
): RustRolloutMode {
  return resolveRustRolloutMode(RustSidecarEnvVar.FileSnapshotMode, modeOverride, env);
}

export function setRustFileSnapshotMode(mode: RustRolloutMode | null): void {
  modeOverride = mode;
}

export function setRustFileSnapshotBinaryResolver(resolver: (() => string | null) | null): void {
  binaryPathOverride = resolver;
}

export function setRustFileSnapshotFallbackObserver(
  observer: ((event: RustFallbackEvent) => void) | null,
): void {
  fallbackObserver = observer;
}

function getClient(): RustSidecarClient {
  if (!client) {
    client = new RustSidecarClient({
      role: RustSidecarRole.FileSnapshot,
      circuitBreaker: getSharedCircuitBreaker(RustSidecarRole.FileSnapshot),
      idleTimeoutMs: RUST_SIDECAR_IDLE_REAP_MS,
      resolveBinaryPath: () => (
        binaryPathOverride
          ? binaryPathOverride()
          : resolveRustSidecarBinary(RustSidecarBinaryName.FileSnapshot)
      ),
    });
  }
  return client;
}

export function getRustFileSnapshotClient(): RustSidecarClient | null {
  return client;
}

/**
 * Wait until any terminating `lobster-file-snapshot` OS process has fully exited
 * before releasing a write lock to the TS fallback worker.
 */
export async function waitForRustFileSnapshotExit(): Promise<void> {
  if (!client) return;
  await client.waitForExit();
}

function notifyFallback(op: string, reason: RustBridgeFallbackReason, detail?: string): void {
  perfBaseline.recordRustSidecarEvent(RustSidecarRole.FileSnapshot, PerfRustSidecarEventKind.Fallback, reason);
  fallbackObserver?.({ op, reason, detail });
  if (reason !== RustBridgeFallbackReason.KillSwitch && reason !== RustBridgeFallbackReason.CapabilityUnsupported) {
    console.warn(`[RustBridge] file-snapshot op=${op} falling back to TS worker (reason=${reason}${detail ? `, detail=${detail}` : ''})`);
  }
}

export interface RustSnapshotTryResult<T> {
  handled: true;
  value: T;
}

export interface RustSnapshotFallbackResult {
  handled: false;
  reason: RustBridgeFallbackReason;
}

export async function tryRunRustFileSnapshotOp<T>(
  op: string,
  args: unknown,
  options: {
    payload?: Buffer;
    timeoutMs?: number;
    signal?: AbortSignal;
    bytesForMetrics?: number;
  } = {},
): Promise<RustSnapshotTryResult<T> | RustSnapshotFallbackResult> {
  const mode = resolveRustFileSnapshotMode();
  if (mode === RustRolloutMode.Disabled) {
    notifyFallback(op, RustBridgeFallbackReason.KillSwitch);
    return { handled: false, reason: RustBridgeFallbackReason.KillSwitch };
  }
  if (!RUST_SUPPORTED_SNAPSHOT_OPS.has(op)) {
    notifyFallback(op, RustBridgeFallbackReason.CapabilityUnsupported);
    return { handled: false, reason: RustBridgeFallbackReason.CapabilityUnsupported };
  }

  const sidecar = getClient();
  if (sidecar.isCircuitOpen()) {
    if (mode === RustRolloutMode.Forced) {
      throw new RustSidecarTransportError('Rust sidecar circuit breaker is open', 'CIRCUIT_OPEN');
    }
    notifyFallback(op, RustBridgeFallbackReason.CircuitOpen);
    return { handled: false, reason: RustBridgeFallbackReason.CircuitOpen };
  }

  const startedAt = performance.now();
  try {
    const value = await sidecar.request<T>(op, args, {
      payload: options.payload,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    perfBaseline.recordFileSnapshotOp(
      PerfFileSnapshotBackend.RustSidecar,
      op,
      performance.now() - startedAt,
      options.bytesForMetrics ?? 0,
      true,
    );
    return { handled: true, value };
  } catch (error) {
    perfBaseline.recordFileSnapshotOp(
      PerfFileSnapshotBackend.RustSidecar,
      op,
      performance.now() - startedAt,
      options.bytesForMetrics ?? 0,
      false,
    );
    if (error instanceof RustSidecarDomainError) {
      // Domain errors (e.g. FILE_CONTENT_INVALID, FILE_TOO_LARGE, FILE_SOURCE_CHANGED)
      // are deterministic business outcomes and must not silently fall back.
      throw error;
    }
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
        : detail === 'CAPABILITY_UNSUPPORTED'
          ? RustBridgeFallbackReason.CapabilityUnsupported
          : RustBridgeFallbackReason.TransportFailure;
    notifyFallback(op, reason, detail);
    return { handled: false, reason };
  }
}

export async function disposeRustFileSnapshotBridge(): Promise<void> {
  const current = client;
  client = null;
  if (current) {
    await current.dispose();
  }
}

export async function resetRustFileSnapshotBridgeForTests(): Promise<void> {
  await disposeRustFileSnapshotBridge();
  getSharedCircuitBreaker(RustSidecarRole.FileSnapshot).reset();
  modeOverride = null;
  binaryPathOverride = null;
  fallbackObserver = null;
}
