export const PerfBaselineEnvVar = {
  Enabled: 'LOBSTERAI_PERF_BASELINE',
  IntervalMs: 'LOBSTERAI_PERF_BASELINE_INTERVAL_MS',
  OutputPath: 'LOBSTERAI_PERF_BASELINE_PATH',
  StallProfileEnabled: 'LOBSTERAI_STALL_PROFILE',
  StallThresholdMs: 'LOBSTERAI_STALL_THRESHOLD_MS',
} as const;
export type PerfBaselineEnvVar = typeof PerfBaselineEnvVar[keyof typeof PerfBaselineEnvVar];

export const PerfProcessRole = {
  Main: 'main',
  Dsh: 'dsh',
  RemoteWorker: 'remote-worker',
  RustSidecar: 'rust-sidecar',
  Renderer: 'renderer',
  Other: 'other',
} as const;
export type PerfProcessRole = typeof PerfProcessRole[keyof typeof PerfProcessRole];

export const PerfSqliteOp = {
  KvGet: 'kv_get',
  KvSet: 'kv_set',
  KvDelete: 'kv_delete',
  Transaction: 'transaction',
  WalCheckpoint: 'wal_checkpoint',
  Query: 'query',
} as const;
export type PerfSqliteOp = typeof PerfSqliteOp[keyof typeof PerfSqliteOp];

export const PerfFileSnapshotBackend = {
  TsWorker: 'ts-worker',
  RustSidecar: 'rust-sidecar',
} as const;
export type PerfFileSnapshotBackend = typeof PerfFileSnapshotBackend[keyof typeof PerfFileSnapshotBackend];

export const PerfCompanionSource = {
  ForegroundPoll: 'foreground_poll',
  DragPoll: 'drag_poll',
  DragJxaSidecar: 'drag_jxa_sidecar',
  WorkspaceEvent: 'workspace_event',
} as const;
export type PerfCompanionSource = typeof PerfCompanionSource[keyof typeof PerfCompanionSource];

export const PerfTransferDirection = {
  Upload: 'upload',
  Download: 'download',
} as const;
export type PerfTransferDirection = typeof PerfTransferDirection[keyof typeof PerfTransferDirection];

export const PerfRustSidecarEventKind = {
  EligibleLaunch: 'eligibleLaunches',
  HandshakeOk: 'handshakeOk',
  CircuitOpen: 'circuitOpens',
  Fallback: 'fallbacks',
} as const;
export type PerfRustSidecarEventKind = typeof PerfRustSidecarEventKind[keyof typeof PerfRustSidecarEventKind];

export const PERF_BASELINE_FILENAME = 'perf-baseline.jsonl';
export const PERF_BASELINE_OLD_FILENAME = 'perf-baseline.old.jsonl';
export const PERF_STALLS_FILENAME = 'perf-stalls.jsonl';
export const PERF_STALLS_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const PERF_STALL_DEFAULT_THRESHOLD_MS = 50;
export const PERF_STALL_SAMPLING_INTERVAL_US = 5_000;
export const PERF_STALL_ROLLING_WINDOW_MS = 30_000;
export const PERF_STALL_MIN_CAPTURE_GAP_MS = 10_000;
export const PERF_BASELINE_DEFAULT_INTERVAL_MS = 60_000;
export const PERF_BASELINE_MIN_INTERVAL_MS = 5_000;
export const PERF_BASELINE_MAX_FILE_BYTES = 5 * 1024 * 1024;
export const PERF_SQLITE_SLOW_MS = 20;
export const PERF_EVENT_LOOP_STALL_WARN_MS = 50;
export const PERF_EVENT_LOOP_STALL_CRIT_MS = 200;
