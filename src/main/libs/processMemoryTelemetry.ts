// Low-overhead process memory telemetry for Electron main, renderer/GPU/tab
// processes, and the bundled DSH host runtime. Pure formatting helpers live
// alongside the monitor so Vitest can test them without importing Electron.

import * as v8 from 'node:v8';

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
export const DEFAULT_HIGH_WATERMARK_COOLDOWN_MS = 30 * 60_000;
export const DEFAULT_DSH_MUX_DISCONNECT_COOLDOWN_MS = 5 * 60_000;
export const DEFAULT_REMOTE_PERIODIC_REPORT_INTERVAL_MS = 60 * 60_000;
export const DEFAULT_REMOTE_PERIODIC_SAMPLE_RATE = 0.1;
export const DEFAULT_DSH_TREE_POLL_INTERVAL_MS = 60 * 60_000;
const MIN_MEMORY_TELEMETRY_INTERVAL_MS = 1_000;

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

export interface TopProcessMemoryEntry {
  pid: number;
  type: string;
  workingSetMb: number;
  privateMb: number | null;
}

export interface MainHeapDiagnosticSummary {
  heapLimitMb: number;
  mallocedMb: number;
  peakMallocedMb: number;
  oldSpaceUsedMb: number | null;
  largeObjectSpaceUsedMb: number | null;
  codeSpaceUsedMb: number | null;
}

export interface ProcessMemorySnapshot {
  totalProcesses: number;
  totalWorkingSetMb: number;
  combinedWorkingSetMb: number;
  byType: Record<string, ProcessMemoryGroupSummary>;
  topProcesses?: TopProcessMemoryEntry[];
  mainRssMb: number;
  mainHeapTotalMb: number;
  mainHeapUsedMb: number;
  mainExternalMb: number;
  mainArrayBuffersMb: number;
  mainHeapStats?: MainHeapDiagnosticSummary;
  mainDiagnostics?: Record<string, number>;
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

const MAX_TOP_PROCESSES = 4;

export function collectMainHeapDiagnostics(): MainHeapDiagnosticSummary | null {
  try {
    const stats = v8.getHeapStatistics();
    const spaces = v8.getHeapSpaceStatistics();
    const findSpaceMb = (name: string): number | null => {
      const entry = spaces.find(space => space.space_name === name);
      return entry ? bytesToMb(entry.space_used_size) : null;
    };
    return {
      heapLimitMb: bytesToMb(stats.heap_size_limit) ?? 0,
      mallocedMb: bytesToMb(stats.malloced_memory) ?? 0,
      peakMallocedMb: bytesToMb(stats.peak_malloced_memory) ?? 0,
      oldSpaceUsedMb: findSpaceMb('old_space'),
      largeObjectSpaceUsedMb: findSpaceMb('large_object_space'),
      codeSpaceUsedMb: findSpaceMb('code_space'),
    };
  } catch {
    return null;
  }
}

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

export function resolveRemotePeriodicReportIntervalMs(
  env: NodeJS.ProcessEnv = process.env,
  fallbackMs = DEFAULT_REMOTE_PERIODIC_REPORT_INTERVAL_MS,
): number {
  const raw = env.LOBSTERAI_MEMORY_REMOTE_REPORT_INTERVAL_MS?.trim();
  if (!raw) return fallbackMs;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_MEMORY_TELEMETRY_INTERVAL_MS) {
    return fallbackMs;
  }
  return Math.round(parsed);
}

export function resolveRemotePeriodicSampleRate(
  env: NodeJS.ProcessEnv = process.env,
  fallbackRate = DEFAULT_REMOTE_PERIODIC_SAMPLE_RATE,
): number {
  const raw = env.LOBSTERAI_MEMORY_REMOTE_SAMPLE_RATE?.trim();
  if (!raw) return fallbackRate;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
    return fallbackRate;
  }
  return parsed;
}

/**
 * Deterministic per-installation sampling via 32-bit FNV-1a hash so sampled
 * installations emit continuous hourly trajectories while keeping fleet-wide
 * remote periodic volume bounded.
 */
export function isInTelemetrySample(
  sampleKey: string | null | undefined,
  sampleRate: number,
): boolean {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return false;
  if (sampleRate >= 1) return true;
  const trimmed = sampleKey?.trim();
  if (!trimmed) return false;
  let hash = 0x811c9dc5;
  for (let index = 0; index < trimmed.length; index += 1) {
    hash ^= trimmed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x1_0000_0000 < sampleRate;
}

export function summarizeProcessMemorySnapshot(input: {
  appMetrics: readonly AppMetricLike[];
  mainMemoryUsage: NodeJS.MemoryUsage;
  mainHeapStats?: MainHeapDiagnosticSummary | null;
  mainDiagnostics?: Record<string, number> | null;
  dshStats?: DshRuntimeMemoryStats | null;
  dshTree?: ProcessTreeMemory | null;
}): ProcessMemorySnapshot {
  const byTypeRaw = new Map<string, { count: number; workingSetMb: number }>();
  const topCandidates: TopProcessMemoryEntry[] = [];
  let totalWorkingSetMb = 0;

  for (const metric of input.appMetrics) {
    const type = metric.type || 'Other';
    const wsMb = kbToMb(metric.memory?.workingSetSize);
    const privateKb = metric.memory?.privateBytes;
    const privateMb = typeof privateKb === 'number' && Number.isFinite(privateKb) && privateKb >= 0
      ? round1(privateKb / 1024)
      : null;
    totalWorkingSetMb += wsMb;
    const entry = byTypeRaw.get(type) ?? { count: 0, workingSetMb: 0 };
    entry.count += 1;
    entry.workingSetMb += wsMb;
    byTypeRaw.set(type, entry);
    topCandidates.push({
      pid: metric.pid,
      type,
      workingSetMb: round1(wsMb),
      privateMb,
    });
  }
  topCandidates.sort((a, b) => b.workingSetMb - a.workingSetMb);
  const topProcesses = topCandidates.slice(0, MAX_TOP_PROCESSES);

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
  const hasDiagnostics = input.mainDiagnostics && Object.keys(input.mainDiagnostics).length > 0;
  return {
    totalProcesses: input.appMetrics.length,
    totalWorkingSetMb: round1(totalWorkingSetMb),
    combinedWorkingSetMb: round1(totalWorkingSetMb + additionalMb),
    byType,
    ...(topProcesses.length > 0 ? { topProcesses } : {}),
    mainRssMb: bytesToMb(input.mainMemoryUsage.rss) ?? 0,
    mainHeapTotalMb: bytesToMb(input.mainMemoryUsage.heapTotal) ?? 0,
    mainHeapUsedMb: bytesToMb(input.mainMemoryUsage.heapUsed) ?? 0,
    mainExternalMb: bytesToMb(input.mainMemoryUsage.external) ?? 0,
    mainArrayBuffersMb: bytesToMb(input.mainMemoryUsage.arrayBuffers) ?? 0,
    ...(input.mainHeapStats ? { mainHeapStats: input.mainHeapStats } : {}),
    ...(hasDiagnostics ? { mainDiagnostics: input.mainDiagnostics! } : {}),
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
  const isDiagnostic = trigger !== MemoryTelemetryTrigger.Periodic;

  const parts = [
    `[MemoryTelemetry] trigger=${trigger}`,
    `totalWsMb=${snapshot.totalWorkingSetMb}`,
    `combinedWsMb=${snapshot.combinedWorkingSetMb}`,
    `procs=${snapshot.totalProcesses}`,
    `mainRssMb=${snapshot.mainRssMb}`,
    `mainHeapMb=${snapshot.mainHeapUsedMb}`,
    `mainHeapTotalMb=${snapshot.mainHeapTotalMb}`,
    `mainExternalMb=${snapshot.mainExternalMb}`,
    `mainArrayBuffersMb=${snapshot.mainArrayBuffersMb}`,
    `browserWsMb=${browser?.workingSetMb ?? 0}`,
    `tabCount=${tab?.count ?? 0}`,
    `tabWsMb=${tab?.workingSetMb ?? 0}`,
    `gpuWsMb=${gpu?.workingSetMb ?? 0}`,
  ];
  if (utility) {
    parts.push(`utilityCount=${utility.count}`, `utilityWsMb=${utility.workingSetMb}`);
  }
  if (isDiagnostic && snapshot.mainHeapStats) {
    const heap = snapshot.mainHeapStats;
    parts.push(
      `mainHeapLimitMb=${heap.heapLimitMb}`,
      `mainMallocMb=${heap.mallocedMb}`,
      `mainOldSpaceMb=${heap.oldSpaceUsedMb ?? 'unknown'}`,
      `mainLargeObjMb=${heap.largeObjectSpaceUsedMb ?? 'unknown'}`,
    );
  }
  if (isDiagnostic && snapshot.topProcesses?.length) {
    const formattedTop = snapshot.topProcesses
      .map(proc => `${proc.type}(${proc.pid}):${proc.workingSetMb}MB${proc.privateMb !== null ? `/priv=${proc.privateMb}MB` : ''}`)
      .join(',');
    parts.push(`topProcs=${formattedTop}`);
  }
  if (isDiagnostic && snapshot.mainDiagnostics) {
    const entries = Object.entries(snapshot.mainDiagnostics);
    if (entries.length > 0) {
      parts.push(`mainDiag=${entries.map(([key, value]) => `${key}=${value}`).join(',')}`);
    }
  }
  if (snapshot.dsh) {
    parts.push(
      `dshPid=${snapshot.dsh.pid ?? 'none'}`,
      `dshRssMb=${snapshot.dsh.rssMb ?? 'unknown'}`,
      `dshHeapMb=${snapshot.dsh.heapUsedMb ?? 'unknown'}`,
    );
    if (snapshot.dsh.treeRssMb !== null || snapshot.dsh.treeProcesses !== null) {
      parts.push(
        `dshTreeRssMb=${snapshot.dsh.treeRssMb ?? 'unknown'}`,
        `dshTreeProcesses=${snapshot.dsh.treeProcesses ?? 'unknown'}`,
      );
    }
    parts.push(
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
  getMainHeapDiagnostics?: () => MainHeapDiagnosticSummary | null;
  getMainDiagnostics?: () => Record<string, number> | null;
  getDshMemoryStats?: () => Promise<DshRuntimeMemoryStats | null>;
  getDshTreeMemory?: (pid: number, appPids: ReadonlySet<number>) => Promise<ProcessTreeMemory | null>;
  getSampleKey?: () => string | null | undefined;
  report?: (event: MainLogEventParams) => Promise<boolean>;
  onHighWatermark?: (snapshot: ProcessMemorySnapshot) => void;
  logInfo?: (line: string) => void;
  logWarn?: (line: string) => void;
  intervalMs?: number;
  highWatermarkMb?: number;
  highWatermarkCooldownMs?: number;
  dshMuxDisconnectCooldownMs?: number;
  remotePeriodicReportIntervalMs?: number;
  remotePeriodicSampleRate?: number;
  dshTreePollIntervalMs?: number;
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
  const highWatermarkCooldownMs = deps.highWatermarkCooldownMs ?? DEFAULT_HIGH_WATERMARK_COOLDOWN_MS;
  const dshMuxDisconnectCooldownMs = deps.dshMuxDisconnectCooldownMs ?? DEFAULT_DSH_MUX_DISCONNECT_COOLDOWN_MS;
  const remotePeriodicReportIntervalMs = deps.remotePeriodicReportIntervalMs ?? resolveRemotePeriodicReportIntervalMs();
  const remotePeriodicSampleRate = deps.remotePeriodicSampleRate ?? resolveRemotePeriodicSampleRate();
  const dshTreePollIntervalMs = deps.dshTreePollIntervalMs ?? DEFAULT_DSH_TREE_POLL_INTERVAL_MS;
  const getMainMemoryUsage = deps.getMainMemoryUsage ?? (() => process.memoryUsage());
  const getMainHeapDiagnostics = deps.getMainHeapDiagnostics ?? collectMainHeapDiagnostics;
  const logInfo = deps.logInfo ?? ((line: string) => console.log(line));
  const logWarn = deps.logWarn ?? ((line: string) => console.warn(line));
  const now = deps.now ?? (() => Date.now());

  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<ProcessMemorySnapshot | null> | null = null;
  let lastHighWatermarkLogAt: number | null = null;
  let lastDshMuxDisconnectAt: number | null = null;
  let lastRemotePeriodicReportAt: number | null = null;
  let lastDshTreePollAt: number | null = null;

  const captureSnapshot = async (trigger: MemoryTelemetryTrigger): Promise<ProcessMemorySnapshot | null> => {
    if (inFlight && trigger === MemoryTelemetryTrigger.Periodic) {
      return inFlight;
    }
    const triggerNow = now();
    if (
      trigger === MemoryTelemetryTrigger.DshMuxDisconnect
      && lastDshMuxDisconnectAt !== null
      && triggerNow - lastDshMuxDisconnectAt < dshMuxDisconnectCooldownMs
    ) {
      return null;
    }
    if (trigger === MemoryTelemetryTrigger.DshMuxDisconnect) {
      lastDshMuxDisconnectAt = triggerNow;
    }

    const run = (async (): Promise<ProcessMemorySnapshot | null> => {
      try {
        const appMetrics = deps.getAppMetrics();
        const mainMemoryUsage = getMainMemoryUsage();
        let dshStats: DshRuntimeMemoryStats | null = null;
        if (deps.getDshMemoryStats) {
          dshStats = await deps.getDshMemoryStats().catch((): null => null);
        }
        const pollNow = now();
        const shouldQueryDshTree = (() => {
          if (!dshStats?.pid || !deps.getDshTreeMemory) return false;
          if (trigger !== MemoryTelemetryTrigger.Periodic) return true;
          const hostAlreadyCounted = appMetrics.some(metric => metric.pid === dshStats.pid);
          const electronWsMb = appMetrics.reduce((sum, metric) => sum + kbToMb(metric.memory?.workingSetSize), 0);
          const baseCombinedMb = electronWsMb + (hostAlreadyCounted ? 0 : bytesToMb(dshStats.rssBytes) ?? 0);
          if (baseCombinedMb >= highWatermarkMb) return true;
          if ((dshStats.liveTerminals ?? 0) > 0 || (dshStats.activeTurns ?? 0) > 0) return true;
          return lastDshTreePollAt === null || pollNow - lastDshTreePollAt >= dshTreePollIntervalMs;
        })();
        let dshTree: ProcessTreeMemory | null = null;
        if (shouldQueryDshTree && dshStats?.pid && deps.getDshTreeMemory) {
          lastDshTreePollAt = pollNow;
          dshTree = await deps.getDshTreeMemory(
            dshStats.pid,
            new Set(appMetrics.map(metric => metric.pid)),
          ).catch((): null => null);
        }
        let snapshot = summarizeProcessMemorySnapshot({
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
          && (lastHighWatermarkLogAt === null || currentNow - lastHighWatermarkLogAt >= highWatermarkCooldownMs)
        ) {
          lastHighWatermarkLogAt = currentNow;
          effectiveTrigger = MemoryTelemetryTrigger.HighWatermark;
        }
        if (effectiveTrigger !== MemoryTelemetryTrigger.Periodic) {
          let mainHeapStats: MainHeapDiagnosticSummary | null = null;
          let mainDiagnostics: Record<string, number> | null = null;
          try { mainHeapStats = getMainHeapDiagnostics(); } catch { mainHeapStats = null; }
          try { mainDiagnostics = deps.getMainDiagnostics?.() ?? null; } catch { mainDiagnostics = null; }
          if (mainHeapStats || (mainDiagnostics && Object.keys(mainDiagnostics).length > 0)) {
            snapshot = {
              ...snapshot,
              ...(mainHeapStats ? { mainHeapStats } : {}),
              ...(mainDiagnostics && Object.keys(mainDiagnostics).length > 0 ? { mainDiagnostics } : {}),
            };
          }
        }
        const log = effectiveTrigger === MemoryTelemetryTrigger.HighWatermark || effectiveTrigger === MemoryTelemetryTrigger.DshMuxDisconnect
          ? logWarn : logInfo;
        log(formatMemoryTelemetryLine(effectiveTrigger, snapshot));
        if (effectiveTrigger === MemoryTelemetryTrigger.HighWatermark && deps.onHighWatermark) {
          try {
            deps.onHighWatermark(snapshot);
          } catch (error) {
            logWarn(`[MemoryTelemetry] high-watermark hook failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }

        const shouldReportRemote = (() => {
          if (!deps.report) return false;
          if (effectiveTrigger === MemoryTelemetryTrigger.HighWatermark) {
            lastRemotePeriodicReportAt = currentNow;
            return true;
          }
          if (
            effectiveTrigger === MemoryTelemetryTrigger.DshMuxDisconnect
            || effectiveTrigger === MemoryTelemetryTrigger.LogExport
          ) {
            return true;
          }
          const inSample = isInTelemetrySample(deps.getSampleKey?.(), remotePeriodicSampleRate);
          if (!inSample) return false;
          if (
            lastRemotePeriodicReportAt !== null
            && currentNow - lastRemotePeriodicReportAt < remotePeriodicReportIntervalMs
          ) {
            return false;
          }
          lastRemotePeriodicReportAt = currentNow;
          return true;
        })();

        if (shouldReportRemote) {
          void deps.report?.({
            action: LogReporterAction.ProcessMemorySnapshot,
            trigger: effectiveTrigger,
            electron_ws_mb: snapshot.totalWorkingSetMb,
            combined_ws_mb: snapshot.combinedWorkingSetMb,
            main_rss_mb: snapshot.mainRssMb,
            main_heap_total_mb: snapshot.mainHeapTotalMb,
            main_heap_mb: snapshot.mainHeapUsedMb,
            main_external_mb: snapshot.mainExternalMb,
            main_array_buffers_mb: snapshot.mainArrayBuffersMb,
            ...(snapshot.mainHeapStats ? {
              main_malloc_mb: snapshot.mainHeapStats.mallocedMb,
              main_old_space_mb: snapshot.mainHeapStats.oldSpaceUsedMb,
              main_large_obj_mb: snapshot.mainHeapStats.largeObjectSpaceUsedMb,
            } : {}),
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
        }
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
