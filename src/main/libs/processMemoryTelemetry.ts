// Low-overhead process memory telemetry for Electron main, renderer/GPU/tab
// processes, and the bundled DSH host runtime. Pure formatting helpers live
// alongside the monitor so Vitest can test them without importing Electron.

import { LogReporterAction } from '../../shared/analytics/constants';
import type { MainLogEventParams } from './mainLogReporter';
import type { ProcessTreeMemory } from './processTreeMemory';

export const MemoryTelemetryTrigger = {
  Periodic: 'periodic',
  LogExport: 'log_export',
  DshMuxDisconnect: 'dsh_mux_disconnect',
  HighWatermark: 'high_watermark',
} as const;
export type MemoryTelemetryTrigger = typeof MemoryTelemetryTrigger[keyof typeof MemoryTelemetryTrigger];

export const DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS = 10 * 60_000;
export const DEFAULT_MEMORY_HIGH_WATERMARK_MB = 1536;
const MIN_MEMORY_TELEMETRY_INTERVAL_MS = 1_000;
const HIGH_WATERMARK_COOLDOWN_MS = 5 * 60_000;

export interface AppMetricMemoryLike {
  workingSetSize?: number;
  privateBytes?: number;
}

export interface AppMetricLike {
  pid: number;
  type: string;
  memory?: AppMetricMemoryLike;
}

export interface DshRuntimeMemoryStats {
  pid?: number | null;
  rssBytes?: number;
  heapUsedBytes?: number;
  heapTotalBytes?: number;
  externalBytes?: number;
  liveAgents?: number;
  liveSessions?: number;
  liveTerminals?: number;
  activeTurns?: number;
  reapedTotal?: number;
}

export interface ProcessMemoryGroupSummary {
  count: number;
  workingSetMb: number;
}

export interface ProcessMemorySnapshot {
  totalProcesses: number;
  totalWorkingSetMb: number;
  combinedWorkingSetMb: number;
  byType: Record<string, ProcessMemoryGroupSummary>;
  mainRssMb: number;
  mainHeapUsedMb: number;
  mainExternalMb: number;
  dsh?: {
    pid: number | null;
    rssMb: number | null;
    treeRssMb: number | null;
    treeProcesses: number | null;
    heapUsedMb: number | null;
    liveAgents: number | null;
    liveSessions: number | null;
    liveTerminals: number | null;
    activeTurns: number | null;
    reapedTotal: number | null;
  };
}

const bytesToMb = (bytes: number | undefined): number | null => {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
};

const kbToMb = (kb: number | undefined): number => {
  if (typeof kb !== 'number' || !Number.isFinite(kb) || kb <= 0) return 0;
  return kb / 1024;
};

const round1 = (value: number): number => Math.round(value * 10) / 10;

export function resolveMemoryTelemetryIntervalMs(
  env: NodeJS.ProcessEnv = process.env,
  fallbackMs = DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS,
): number {
  const raw = env.LOBSTERAI_MEMORY_TELEMETRY_INTERVAL_MS?.trim();
  if (!raw) return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_MEMORY_TELEMETRY_INTERVAL_MS) {
    return fallbackMs;
  }
  return Math.round(parsed);
}

export function summarizeProcessMemorySnapshot(input: {
  appMetrics: readonly AppMetricLike[];
  mainMemoryUsage: NodeJS.MemoryUsage;
  dshStats?: DshRuntimeMemoryStats | null;
  dshTree?: ProcessTreeMemory | null;
}): ProcessMemorySnapshot {
  const byTypeRaw = new Map<string, { count: number; workingSetMb: number }>();
  let totalWorkingSetMb = 0;

  for (const metric of input.appMetrics) {
    const type = metric.type || 'Other';
    const wsMb = kbToMb(metric.memory?.workingSetSize);
    totalWorkingSetMb += wsMb;
    const entry = byTypeRaw.get(type) ?? { count: 0, workingSetMb: 0 };
    entry.count += 1;
    entry.workingSetMb += wsMb;
    byTypeRaw.set(type, entry);
  }

  const byType: Record<string, ProcessMemoryGroupSummary> = {};
  for (const [type, summary] of byTypeRaw.entries()) {
    byType[type] = {
      count: summary.count,
      workingSetMb: round1(summary.workingSetMb),
    };
  }

  const dsh = input.dshStats
    ? {
        pid: typeof input.dshStats.pid === 'number' ? input.dshStats.pid : null,
        rssMb: bytesToMb(input.dshStats.rssBytes),
        treeRssMb: bytesToMb(input.dshTree?.rssBytes),
        treeProcesses: input.dshTree?.count ?? null,
        heapUsedMb: bytesToMb(input.dshStats.heapUsedBytes),
        liveAgents: typeof input.dshStats.liveAgents === 'number' ? input.dshStats.liveAgents : null,
        liveSessions: typeof input.dshStats.liveSessions === 'number' ? input.dshStats.liveSessions : null,
        liveTerminals: typeof input.dshStats.liveTerminals === 'number' ? input.dshStats.liveTerminals : null,
        activeTurns: typeof input.dshStats.activeTurns === 'number' ? input.dshStats.activeTurns : null,
        reapedTotal: typeof input.dshStats.reapedTotal === 'number' ? input.dshStats.reapedTotal : null,
      }
    : undefined;

  const hostAlreadyCounted = input.appMetrics.some(metric => metric.pid === dsh?.pid);
  const additionalMb = bytesToMb(input.dshTree?.additionalRssBytes) ?? (hostAlreadyCounted ? 0 : dsh?.rssMb ?? 0);
  return {
    totalProcesses: input.appMetrics.length,
    totalWorkingSetMb: round1(totalWorkingSetMb),
    combinedWorkingSetMb: round1(totalWorkingSetMb + additionalMb),
    byType,
    mainRssMb: bytesToMb(input.mainMemoryUsage.rss) ?? 0,
    mainHeapUsedMb: bytesToMb(input.mainMemoryUsage.heapUsed) ?? 0,
    mainExternalMb: bytesToMb(input.mainMemoryUsage.external) ?? 0,
    ...(dsh ? { dsh } : {}),
  };
}

export function formatMemoryTelemetryLine(
  trigger: MemoryTelemetryTrigger,
  snapshot: ProcessMemorySnapshot,
): string {
  const tab = snapshot.byType.Tab;
  const gpu = snapshot.byType.GPU;
  const browser = snapshot.byType.Browser;
  const utility = snapshot.byType.Utility;

  const parts = [
    `[MemoryTelemetry] trigger=${trigger}`,
    `totalWsMb=${snapshot.totalWorkingSetMb}`,
    `combinedWsMb=${snapshot.combinedWorkingSetMb}`,
    `procs=${snapshot.totalProcesses}`,
    `mainRssMb=${snapshot.mainRssMb}`,
    `mainHeapMb=${snapshot.mainHeapUsedMb}`,
    `browserWsMb=${browser?.workingSetMb ?? 0}`,
    `tabCount=${tab?.count ?? 0}`,
    `tabWsMb=${tab?.workingSetMb ?? 0}`,
    `gpuWsMb=${gpu?.workingSetMb ?? 0}`,
  ];
  if (utility) {
    parts.push(`utilityCount=${utility.count}`, `utilityWsMb=${utility.workingSetMb}`);
  }
  if (snapshot.dsh) {
    parts.push(
      `dshPid=${snapshot.dsh.pid ?? 'none'}`,
      `dshRssMb=${snapshot.dsh.rssMb ?? 'unknown'}`,
      `dshHeapMb=${snapshot.dsh.heapUsedMb ?? 'unknown'}`,
      `dshTreeRssMb=${snapshot.dsh.treeRssMb ?? 'unknown'}`,
      `dshTreeProcesses=${snapshot.dsh.treeProcesses ?? 'unknown'}`,
      `dshAgents=${snapshot.dsh.liveAgents ?? 'unknown'}`,
      `dshTerminals=${snapshot.dsh.liveTerminals ?? 'unknown'}`,
      `dshReaped=${snapshot.dsh.reapedTotal ?? 0}`,
    );
  }
  return parts.join(' ');
}

export interface ProcessMemoryMonitorDeps {
  getAppMetrics: () => readonly AppMetricLike[];
  getMainMemoryUsage?: () => NodeJS.MemoryUsage;
  getDshMemoryStats?: () => Promise<DshRuntimeMemoryStats | null>;
  getDshTreeMemory?: (pid: number, appPids: ReadonlySet<number>) => Promise<ProcessTreeMemory | null>;
  report?: (event: MainLogEventParams) => Promise<boolean>;
  logInfo?: (line: string) => void;
  logWarn?: (line: string) => void;
  intervalMs?: number;
  highWatermarkMb?: number;
  now?: () => number;
}

export interface ProcessMemoryMonitor {
  start: () => void;
  stop: () => void;
  captureSnapshot: (trigger: MemoryTelemetryTrigger) => Promise<ProcessMemorySnapshot | null>;
}

export function createProcessMemoryMonitor(deps: ProcessMemoryMonitorDeps): ProcessMemoryMonitor {
  const intervalMs = deps.intervalMs ?? resolveMemoryTelemetryIntervalMs();
  const highWatermarkMb = deps.highWatermarkMb ?? DEFAULT_MEMORY_HIGH_WATERMARK_MB;
  const getMainMemoryUsage = deps.getMainMemoryUsage ?? (() => process.memoryUsage());
  const logInfo = deps.logInfo ?? ((line: string) => console.log(line));
  const logWarn = deps.logWarn ?? ((line: string) => console.warn(line));
  const now = deps.now ?? (() => Date.now());

  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<ProcessMemorySnapshot | null> | null = null;
  let lastHighWatermarkLogAt = 0;

  const captureSnapshot = async (trigger: MemoryTelemetryTrigger): Promise<ProcessMemorySnapshot | null> => {
    if (inFlight && trigger === MemoryTelemetryTrigger.Periodic) {
      return inFlight;
    }
    const run = (async (): Promise<ProcessMemorySnapshot | null> => {
      try {
        const appMetrics = deps.getAppMetrics();
        const mainMemoryUsage = getMainMemoryUsage();
        let dshStats: DshRuntimeMemoryStats | null = null;
        if (deps.getDshMemoryStats) {
          dshStats = await deps.getDshMemoryStats().catch((): null => null);
        }
        const dshTree = dshStats?.pid && deps.getDshTreeMemory
          ? await deps.getDshTreeMemory(dshStats.pid, new Set(appMetrics.map(metric => metric.pid))).catch((): null => null)
          : null;
        const snapshot = summarizeProcessMemorySnapshot({
          appMetrics,
          mainMemoryUsage,
          dshStats,
          dshTree,
        });
        const currentNow = now();
        let effectiveTrigger = trigger;
        if (
          trigger === MemoryTelemetryTrigger.Periodic
          && snapshot.combinedWorkingSetMb >= highWatermarkMb
          && currentNow - lastHighWatermarkLogAt >= HIGH_WATERMARK_COOLDOWN_MS
        ) {
          lastHighWatermarkLogAt = currentNow;
          effectiveTrigger = MemoryTelemetryTrigger.HighWatermark;
        }
        const log = effectiveTrigger === MemoryTelemetryTrigger.HighWatermark || effectiveTrigger === MemoryTelemetryTrigger.DshMuxDisconnect
          ? logWarn : logInfo;
        log(formatMemoryTelemetryLine(effectiveTrigger, snapshot));
        void deps.report?.({
          action: LogReporterAction.ProcessMemorySnapshot,
          trigger: effectiveTrigger,
          electron_ws_mb: snapshot.totalWorkingSetMb,
          combined_ws_mb: snapshot.combinedWorkingSetMb,
          main_rss_mb: snapshot.mainRssMb,
          main_heap_mb: snapshot.mainHeapUsedMb,
          browser_ws_mb: snapshot.byType.Browser?.workingSetMb ?? 0,
          tab_count: snapshot.byType.Tab?.count ?? 0,
          tab_ws_mb: snapshot.byType.Tab?.workingSetMb ?? 0,
          gpu_ws_mb: snapshot.byType.GPU?.workingSetMb ?? 0,
          utility_ws_mb: snapshot.byType.Utility?.workingSetMb ?? 0,
          dsh_rss_mb: snapshot.dsh?.rssMb,
          dsh_tree_rss_mb: snapshot.dsh?.treeRssMb,
          dsh_tree_processes: snapshot.dsh?.treeProcesses,
          dsh_live_agents: snapshot.dsh?.liveAgents,
          dsh_live_sessions: snapshot.dsh?.liveSessions,
          dsh_live_terminals: snapshot.dsh?.liveTerminals,
          dsh_active_turns: snapshot.dsh?.activeTurns,
          dsh_reaped_total: snapshot.dsh?.reapedTotal,
        }).catch(() => {});
        return snapshot;
      } catch (error) {
        logWarn(`[MemoryTelemetry] failed to capture snapshot (trigger=${trigger}): ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    })();

    if (trigger === MemoryTelemetryTrigger.Periodic) {
      inFlight = run;
      void run.then(() => { if (inFlight === run) inFlight = null; });
    }
    return run;
  };

  return {
    start() {
      if (timer !== null) return;
      timer = setInterval(() => {
        void captureSnapshot(MemoryTelemetryTrigger.Periodic);
      }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
    captureSnapshot,
  };
}
