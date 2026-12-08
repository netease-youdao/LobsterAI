import { describe, expect, test, vi } from 'vitest';

import { LogReporterAction } from '../../shared/analytics/constants';
import {
  createProcessMemoryMonitor,
  DEFAULT_DSH_MUX_DISCONNECT_COOLDOWN_MS,
  DEFAULT_DSH_TREE_POLL_INTERVAL_MS,
  DEFAULT_HIGH_WATERMARK_COOLDOWN_MS,
  DEFAULT_MEMORY_TELEMETRY_INTERVAL_MS,
  DEFAULT_REMOTE_PERIODIC_REPORT_INTERVAL_MS,
  DEFAULT_REMOTE_PERIODIC_SAMPLE_RATE,
  formatMemoryTelemetryLine,
  isInTelemetrySample,
  MemoryTelemetryTrigger,
  resolveMemoryTelemetryIntervalMs,
  resolveRemotePeriodicReportIntervalMs,
  resolveRemotePeriodicSampleRate,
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

  test('samples deterministic installation cohorts and resolves remote telemetry env overrides', () => {
    expect(isInTelemetrySample('install-a', 0)).toBe(false);
    expect(isInTelemetrySample('install-a', 1)).toBe(true);
    expect(isInTelemetrySample(null, 0.1)).toBe(false);
    expect(isInTelemetrySample('', 0.1)).toBe(false);
    expect(isInTelemetrySample('install-a', 0.1)).toBe(isInTelemetrySample('install-a', 0.1));

    let sampledCount = 0;
    for (let index = 0; index < 1000; index += 1) {
      if (isInTelemetrySample(`uuid-cohort-${index}`, DEFAULT_REMOTE_PERIODIC_SAMPLE_RATE)) {
        sampledCount += 1;
      }
    }
    expect(sampledCount).toBeGreaterThan(60);
    expect(sampledCount).toBeLessThan(150);

    expect(resolveRemotePeriodicReportIntervalMs({})).toBe(DEFAULT_REMOTE_PERIODIC_REPORT_INTERVAL_MS);
    expect(resolveRemotePeriodicReportIntervalMs({ LOBSTERAI_MEMORY_REMOTE_REPORT_INTERVAL_MS: '120000' })).toBe(120_000);
    expect(resolveRemotePeriodicReportIntervalMs({ LOBSTERAI_MEMORY_REMOTE_REPORT_INTERVAL_MS: '100' })).toBe(DEFAULT_REMOTE_PERIODIC_REPORT_INTERVAL_MS);
    expect(resolveRemotePeriodicSampleRate({})).toBe(DEFAULT_REMOTE_PERIODIC_SAMPLE_RATE);
    expect(resolveRemotePeriodicSampleRate({ LOBSTERAI_MEMORY_REMOTE_SAMPLE_RATE: '0.25' })).toBe(0.25);
    expect(resolveRemotePeriodicSampleRate({ LOBSTERAI_MEMORY_REMOTE_SAMPLE_RATE: '0' })).toBe(0);
    expect(resolveRemotePeriodicSampleRate({ LOBSTERAI_MEMORY_REMOTE_SAMPLE_RATE: '1.5' })).toBe(DEFAULT_REMOTE_PERIODIC_SAMPLE_RATE);
    expect(resolveRemotePeriodicSampleRate({ LOBSTERAI_MEMORY_REMOTE_SAMPLE_RATE: '-0.1' })).toBe(DEFAULT_REMOTE_PERIODIC_SAMPLE_RATE);
  });

  test('decouples 10-minute local logging from 60-minute sampled remote periodic reporting while always reporting anomalies', async () => {
    let sampledId = '';
    let unsampledId = '';
    for (let index = 0; index < 200; index += 1) {
      const candidate = `install-test-${index}`;
      if (!sampledId && isInTelemetrySample(candidate, 0.1)) sampledId = candidate;
      if (!unsampledId && !isInTelemetrySample(candidate, 0.1)) unsampledId = candidate;
      if (sampledId && unsampledId) break;
    }

    // 1) Unsampled installation: logs locally every tick, never reports normal Periodic,
    //    but always reports LogExport, HighWatermark, and DshMuxDisconnect.
    let currentTime = 1_000_000;
    const unsampledReport = vi.fn().mockResolvedValue(true);
    const unsampledLogInfo = vi.fn();
    const unsampledLogWarn = vi.fn();
    let wsKb = 200 * 1024;
    const unsampledMonitor = createProcessMemoryMonitor({
      getAppMetrics: () => [{ pid: 1, type: 'Browser', memory: { workingSetSize: wsKb } }],
      getSampleKey: () => unsampledId,
      report: unsampledReport,
      logInfo: unsampledLogInfo,
      logWarn: unsampledLogWarn,
      highWatermarkMb: 500,
      remotePeriodicSampleRate: 0.1,
      now: () => currentTime,
    });

    await unsampledMonitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    currentTime += DEFAULT_REMOTE_PERIODIC_REPORT_INTERVAL_MS;
    await unsampledMonitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(unsampledLogInfo).toHaveBeenCalledTimes(2);
    expect(unsampledReport).not.toHaveBeenCalled();

    // High watermark reports 100% even for unsampled installations.
    wsKb = 600 * 1024;
    currentTime += 10 * 60_000;
    await unsampledMonitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(unsampledReport).toHaveBeenCalledTimes(1);
    expect(unsampledReport).toHaveBeenLastCalledWith(expect.objectContaining({
      trigger: MemoryTelemetryTrigger.HighWatermark,
    }));

    // LogExport and DshMuxDisconnect also report 100% for unsampled installations.
    await unsampledMonitor.captureSnapshot(MemoryTelemetryTrigger.LogExport);
    await unsampledMonitor.captureSnapshot(MemoryTelemetryTrigger.DshMuxDisconnect);
    expect(unsampledReport).toHaveBeenCalledTimes(3);

    // 2) Sampled installation: logs locally every 10m, reports Periodic at most once per 60m.
    let sampledTime = 1_000_000;
    const sampledReport = vi.fn().mockResolvedValue(true);
    const sampledLogInfo = vi.fn();
    const sampledMonitor = createProcessMemoryMonitor({
      getAppMetrics: () => [{ pid: 1, type: 'Browser', memory: { workingSetSize: 200 * 1024 } }],
      getSampleKey: () => sampledId,
      report: sampledReport,
      logInfo: sampledLogInfo,
      logWarn: vi.fn(),
      highWatermarkMb: 1500,
      remotePeriodicSampleRate: 0.1,
      now: () => sampledTime,
    });

    for (let tick = 0; tick < 6; tick += 1) {
      await sampledMonitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
      sampledTime += 10 * 60_000;
    }
    expect(sampledLogInfo).toHaveBeenCalledTimes(6);
    expect(sampledReport).toHaveBeenCalledTimes(1);

    // After full 60 minutes, the next Periodic tick reports remotely again.
    await sampledMonitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(sampledLogInfo).toHaveBeenCalledTimes(7);
    expect(sampledReport).toHaveBeenCalledTimes(2);
  });

  test('enforces 30-minute high-watermark cooldown and 5-minute DSH mux disconnect cooldown', async () => {
    let currentTime = 0;
    const report = vi.fn().mockResolvedValue(true);
    const logInfo = vi.fn();
    const logWarn = vi.fn();
    const monitor = createProcessMemoryMonitor({
      getAppMetrics: () => [{ pid: 1, type: 'Browser', memory: { workingSetSize: 2000 * 1024 } }],
      getSampleKey: () => 'unsampled',
      report,
      logInfo,
      logWarn,
      highWatermarkMb: 1500,
      remotePeriodicSampleRate: 0,
      now: () => currentTime,
    });

    // T=0: fires HighWatermark.
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);

    // T=10m & T=20m: inside 30m cooldown -> falls back to Periodic local info log, no extra warn/report.
    currentTime += 10 * 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    currentTime += 10 * 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(logInfo).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(1);

    // T=30m: cooldown elapsed -> fires HighWatermark again.
    currentTime = DEFAULT_HIGH_WATERMARK_COOLDOWN_MS;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(logWarn).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(2);

    // DshMuxDisconnect burst within 5m cooldown is suppressed completely.
    const firstDisconnect = await monitor.captureSnapshot(MemoryTelemetryTrigger.DshMuxDisconnect);
    expect(firstDisconnect).not.toBeNull();
    expect(logWarn).toHaveBeenCalledTimes(3);
    expect(report).toHaveBeenCalledTimes(3);

    currentTime += 60_000;
    const suppressedDisconnect = await monitor.captureSnapshot(MemoryTelemetryTrigger.DshMuxDisconnect);
    expect(suppressedDisconnect).toBeNull();
    expect(logWarn).toHaveBeenCalledTimes(3);
    expect(report).toHaveBeenCalledTimes(3);

    currentTime += DEFAULT_DSH_MUX_DISCONNECT_COOLDOWN_MS;
    const nextDisconnect = await monitor.captureSnapshot(MemoryTelemetryTrigger.DshMuxDisconnect);
    expect(nextDisconnect).not.toBeNull();
    expect(logWarn).toHaveBeenCalledTimes(4);
    expect(report).toHaveBeenCalledTimes(4);
  });

  test('gates expensive DSH process-tree queries on idle periodic ticks while still querying on active, high-watermark, or diagnostic triggers', async () => {
    let currentTime = 0;
    let liveTerminals = 0;
    let activeTurns = 0;
    let electronWsKb = 200 * 1024;
    const getDshTreeMemory = vi.fn().mockResolvedValue({
      count: 2,
      rssBytes: 120 * MB,
      additionalRssBytes: 120 * MB,
    });
    const logInfo = vi.fn();

    const monitor = createProcessMemoryMonitor({
      getAppMetrics: () => [{ pid: 1, type: 'Browser', memory: { workingSetSize: electronWsKb } }],
      getDshMemoryStats: async () => ({
        pid: 42,
        rssBytes: 100 * MB,
        liveAgents: 0,
        liveTerminals,
        activeTurns,
      }),
      getDshTreeMemory,
      logInfo,
      logWarn: vi.fn(),
      highWatermarkMb: 1500,
      now: () => currentTime,
    });

    // First idle periodic tick polls process tree once.
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(1);
    expect(logInfo).toHaveBeenLastCalledWith(expect.stringContaining('dshTreeRssMb=120'));

    // Next idle ticks within 60m skip process tree query and omit empty tree fields from the log line.
    currentTime += 10 * 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    currentTime += 10 * 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(1);
    expect(logInfo).toHaveBeenLastCalledWith(expect.not.stringContaining('dshTreeRssMb='));

    // Active terminal immediately triggers a tree query.
    liveTerminals = 1;
    currentTime += 10 * 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(2);

    // Idle again -> skipped until full 60m interval elapses.
    liveTerminals = 0;
    currentTime += 10 * 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(2);

    // High base memory immediately triggers tree query.
    electronWsKb = 1600 * 1024;
    currentTime += 10 * 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(3);

    // Back to idle; after 60m poll interval elapses, tree query runs again.
    electronWsKb = 200 * 1024;
    currentTime += DEFAULT_DSH_TREE_POLL_INTERVAL_MS;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(4);

    // Diagnostic triggers always query the process tree.
    currentTime += 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.LogExport);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(5);

    // Active turn also triggers a tree query.
    activeTurns = 1;
    currentTime += 60_000;
    await monitor.captureSnapshot(MemoryTelemetryTrigger.Periodic);
    expect(getDshTreeMemory).toHaveBeenCalledTimes(6);
  });
});
