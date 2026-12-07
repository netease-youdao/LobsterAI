import { describe, expect, test, vi } from 'vitest';

import { LogReporterAction } from '../../shared/analytics/constants';
import {
  createProcessMemoryMonitor,
  DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS,
  formatMemoryTelemetryLine,
  MemoryTelemetryTrigger,
  resolveMemoryTelemetryIntervalMs,
  summarizeProcessMemorySnapshot,
} from './processMemoryTelemetry';
import { summarizeProcessTree } from './processTreeMemory';

const MB = 1024 * 1024;

describe('processMemoryTelemetry', () => {
  test('counts descendants once, excludes unrelated processes and handles a host that exited', () => {
    const rows = '8 99 8192\n3 8 1024\n4 3 2048\n9 7 65536\n8 4 8192';
    expect(summarizeProcessTree(rows, 8, new Set([8]))).toEqual({
      count: 3, rssBytes: 11 * MB, additionalRssBytes: 3 * MB,
    });
    expect(summarizeProcessTree(rows, 42, new Set())).toBeNull();
  });

  test('reports aggregate tree memory at the high watermark and keeps sampling when the host is unavailable', async () => {
    const report = vi.fn().mockResolvedValue(true);
    const logInfo = vi.fn();
    const monitor = createProcessMemoryMonitor({
      getAppMetrics: () => [{ pid: 8, type: 'Browser', memory: { workingSetSize: 10 * 1024 } }],
      getDshMemoryStats: async () => ({ pid: 8, rssBytes: 10 * MB, liveAgents: 1 }),
      getDshTreeMemory: async () => ({ count: 2, rssBytes: 30 * MB, additionalRssBytes: 20 * MB }),
      report, logInfo, logWarn: vi.fn(), highWatermarkMb: 25, now: () => 1_000_000,
    });
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({
      action: LogReporterAction.ProcessMemorySnapshot, trigger: MemoryTelemetryTrigger.HighWatermark,
      dsh_tree_rss_mb: 30, dsh_tree_processes: 2, combined_ws_mb: 30, dsh_live_agents: 1,
    }));
    const offline = createProcessMemoryMonitor({ getAppMetrics: () => [], logInfo, report });
    await offline.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    await offline.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(logInfo).toHaveBeenCalledTimes(2);
  });

  test('summarizes app metrics by process type alongside main and DSH stats', () => {
    const snapshot = summarizeProcessMemorySnapshot({
      appMetrics: [
        { pid: 100, type: 'Browser', memory: { workingSetSize: 300 * 1024 } },
        { pid: 101, type: 'Tab', memory: { workingSetSize: 250 * 1024 } },
        { pid: 102, type: 'Tab', memory: { workingSetSize: 150 * 1024 } },
        { pid: 103, type: 'GPU', memory: { workingSetSize: 200 * 1024 } },
      ],
      mainMemoryUsage: {
        rss: 300 * MB,
        heapTotal: 120 * MB,
        heapUsed: 80 * MB,
        external: 15 * MB,
        arrayBuffers: 5 * MB,
      },
      dshStats: {
        pid: 200,
        rssBytes: 220 * MB,
        heapUsedBytes: 95 * MB,
        liveAgents: 3,
        liveSessions: 3,
        liveTerminals: 2,
        activeTurns: 1,
        reapedTotal: 4,
      },
    });

    expect(snapshot.totalProcesses).toBe(4);
    expect(snapshot.totalWorkingSetMb).toBe(900);
    expect(snapshot.byType.Tab).toEqual({ count: 2, workingSetMb: 400 });
    expect(snapshot.mainRssMb).toBe(300);
    expect(snapshot.mainHeapUsedMb).toBe(80);
    expect(snapshot.dsh).toMatchObject({
      pid: 200,
      rssMb: 220,
      heapUsedMb: 95,
      liveAgents: 3,
      liveTerminals: 2,
      reapedTotal: 4,
    });

    const line = formatMemoryTelemetryLine(MemoryTelemetryTrigger.LogExport, snapshot);
    expect(line).toContain('[MemoryTelemetry] trigger=log_export');
    expect(line).toContain('totalWsMb=900');
    expect(line).toContain('tabCount=2 tabWsMb=400');
    expect(line).toContain('dshPid=200 dshRssMb=220');
    expect(line).toContain('dshAgents=3 dshTerminals=2 dshReaped=4');
  });

  test('resolves env interval override with safe minimum floor', () => {
    expect(resolveMemoryTelemetryIntervalMs({})).toBe(DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS);
    expect(resolveMemoryTelemetryIntervalMs({ LOBSTERAI_MEMORY_TELEMETRY_INTERVAL_MS: '5000' })).toBe(5000);
    expect(resolveMemoryTelemetryIntervalMs({ LOBSTERAI_MEMORY_TELEMETRY_INTERVAL_MS: '100' })).toBe(DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS);
    expect(resolveMemoryTelemetryIntervalMs({ LOBSTERAI_MEMORY_TELEMETRY_INTERVAL_MS: 'abc' })).toBe(DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS);
  });

  test('logs warning on high watermark during periodic capture and isolates DSH lookup failures', async () => {
    const logInfo = vi.fn();
    const logWarn = vi.fn();
    const monitor = createProcessMemoryMonitor({
      getAppMetrics: () => [
        { pid: 1, type: 'Browser', memory: { workingSetSize: 1000 * 1024 } },
        { pid: 2, type: 'Tab', memory: { workingSetSize: 800 * 1024 } },
      ],
      getMainMemoryUsage: () => ({
        rss: 400 * MB,
        heapTotal: 150 * MB,
        heapUsed: 90 * MB,
        external: 10 * MB,
        arrayBuffers: 2 * MB,
      }),
      getDshMemoryStats: async () => {
        throw new Error('DSH offline');
      },
      logInfo,
      logWarn,
      highWatermarkMb: 1500,
      now: () => 10_000_000,
    });

    const snap = await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(snap?.totalWorkingSetMb).toBe(1800);
    expect(logWarn).toHaveBeenCalledWith(expect.stringContaining('trigger=high_watermark'));
    expect(logInfo).not.toHaveBeenCalled();

    await monitor.captureSnapshot(MemoryTelemetryTrigger.LogExport);
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('trigger=log_export'));
  });
});
