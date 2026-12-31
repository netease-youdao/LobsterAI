export const RUST_IPC_PROTOCOL_VERSION = 1;
export const RUST_IPC_MAX_HEADER_BYTES = 1024 * 1024; // 1 MiB
export const RUST_IPC_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024; // 16 MiB
export const RUST_IPC_HANDSHAKE_TIMEOUT_MS = 5_000;
export const RUST_SIDECAR_CIRCUIT_WINDOW_MS = 5 * 60_000;
export const RUST_SIDECAR_CIRCUIT_MAX_FAILURES = 3;
export const RUST_SIDECAR_IDLE_REAP_MS = 5 * 60_000;
export const RUST_COMPANION_HEARTBEAT_INTERVAL_MS = 30_000;
export const RUST_COMPANION_HEARTBEAT_TIMEOUT_MS = 5_000;
export const RUST_COMPANION_HEARTBEAT_MAX_MISSED = 2;

export const RustIpcMessageKind = {
  Hello: 'hello',
  HelloAck: 'hello_ack',
  Request: 'request',
  Response: 'response',
  Event: 'event',
  Cancel: 'cancel',
  Heartbeat: 'heartbeat',
} as const;
export type RustIpcMessageKind = typeof RustIpcMessageKind[keyof typeof RustIpcMessageKind];

export const RustRemoteBodyKind = {
  None: 'none',
  Utf8: 'utf8',
  Binary: 'binary',
} as const;
export type RustRemoteBodyKind = typeof RustRemoteBodyKind[keyof typeof RustRemoteBodyKind];

export const RustSidecarRole = {
  FileSnapshot: 'file-snapshot',
  RemoteNet: 'remote-net',
  CompanionNative: 'companion-native',
} as const;
export type RustSidecarRole = typeof RustSidecarRole[keyof typeof RustSidecarRole];

export const RustSidecarBinaryName = {
  FileSnapshot: 'lobster-file-snapshot',
  RemoteNet: 'lobster-remote-net',
  CompanionNative: 'lobster-companion-native',
} as const;
export type RustSidecarBinaryName = typeof RustSidecarBinaryName[keyof typeof RustSidecarBinaryName];

export const RustSidecarEnvVar = {
  Socket: 'LOBSTERAI_RUST_IPC_SOCKET',
  Secret: 'LOBSTERAI_RUST_IPC_SECRET',
  Epoch: 'LOBSTERAI_RUST_IPC_EPOCH',
  AllSidecarsMode: 'LOBSTERAI_RUST_SIDECARS',
  FileSnapshotMode: 'LOBSTERAI_RUST_FILE_SNAPSHOT',
  FileSnapshotBinary: 'LOBSTERAI_RUST_FILE_SNAPSHOT_BIN',
  RemoteNetMode: 'LOBSTERAI_RUST_REMOTE_NET',
  RemoteNetBinary: 'LOBSTERAI_RUST_REMOTE_NET_BIN',
  CompanionMode: 'LOBSTERAI_RUST_COMPANION',
  CompanionBinary: 'LOBSTERAI_RUST_COMPANION_BIN',
} as const;
export type RustSidecarEnvVar = typeof RustSidecarEnvVar[keyof typeof RustSidecarEnvVar];

/**
 * Minimal OS environment variable allowlist passed to isolated Rust sidecars.
 * Avoids leaking API keys, auth tokens, or stale shell proxy variables from `process.env`.
 */
export const RUST_SIDECAR_ENV_ALLOWLIST = [
  'PATH',
  'Path',
  'SYSTEMROOT',
  'SystemRoot',
  'WINDIR',
  'SystemDrive',
  'COMSPEC',
  'ComSpec',
  'TMPDIR',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'LANG',
  'LC_ALL',
  'TZ',
] as const;

export const RustRolloutMode = {
  Disabled: 'disabled',
  Auto: 'auto',
  Forced: 'forced',
} as const;
export type RustRolloutMode = typeof RustRolloutMode[keyof typeof RustRolloutMode];

export const RustBridgeFallbackReason = {
  KillSwitch: 'kill_switch',
  BinaryMissing: 'binary_missing',
  CapabilityUnsupported: 'capability_unsupported',
  CircuitOpen: 'circuit_open',
  TransportFailure: 'transport_failure',
} as const;
export type RustBridgeFallbackReason = typeof RustBridgeFallbackReason[keyof typeof RustBridgeFallbackReason];

export const RUST_SIDECAR_RESOURCE_DIR = 'rust-sidecars';
