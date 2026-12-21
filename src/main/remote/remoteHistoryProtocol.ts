export const HistoryProtocol = {
  Header: 'X-Remote-History', CoverageParam: 'historyCoverage',
  Priority: 'history.priority', Capability: 'history_coverage_v1', Check: '/sync/history-coverage', Batch: '/sync/history-projections',
  RepairPaused: 'history_repair_paused_v1',
  Verify: 'verify', Probe: 'probe', Progress: 'progress', Version: '1', MaxBytes: 128 * 1024,
} as const;
export const HistoryMode = { Compatibility: 0, Repair: 1, AuditOnly: 2 } as const;
export const HistoryStatus = {
  Checking: 'checking', Verified: 'verified', Partial: 'partial', Restart: 'restart', Syncing: 'syncing',
  Apply: 'apply', Reconcile: 'reconcile', Compared: 'compared',
} as const;
export const HistoryRoute = {
  Check: /^\/sync\/history-coverage$/u,
  Batch: /^\/sync\/history-projections$/u,
} as const;
