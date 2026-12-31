import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test } from 'vitest';

import {
  createBoundedJsonlWriter,
  isPerfBaselineEnvEnabled,
  percentile,
  PerfBaselineCollector,
  resolvePerfBaselineIntervalMs,
} from './baselineCollector';
import {
  PERF_BASELINE_FILENAME,
  PERF_BASELINE_OLD_FILENAME,
  PerfBaselineEnvVar,
  PerfCompanionSource,
  PerfFileSnapshotBackend,
  PerfProcessRole,
  PerfSqliteOp,
  PerfTransferDirection,
} from './constants';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-perf-baseline-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('PerfBaselineCollector', () => {
  test('computes percentiles and aggregates sqlite, remote, companion, and process metrics', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([1, 2, 3, 4, 100], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 100], 95)).toBe(100);

    let nowMs = 1_000;
    const collector = new PerfBaselineCollector(() => nowMs);
    collector.registerProcess(4242, PerfProcessRole.RustSidecar);
    collector.start({
      enabled: false,
      sampleAppMetrics: () => [
        { pid: process.pid, type: 'Browser', rssBytes: 120 * 1024 * 1024, cpuPercent: 1.5 },
        { pid: 4242, type: 'Utility', rssBytes: 18 * 1024 * 1024, cpuPercent: 0.4 },
        { pid: 9999, type: 'Tab', rssBytes: 240 * 1024 * 1024, cpuPercent: 4.2 },
      ],
      getAuxiliaryPids: () => [{ pid: 7777, role: PerfProcessRole.Dsh }],
    });

    collector.recordSqliteOp(PerfSqliteOp.KvGet, 1.5);
    collector.recordSqliteOp(PerfSqliteOp.KvGet, 25.0);
    collector.recordSqliteOp(PerfSqliteOp.WalCheckpoint, 42.3);
    collector.recordRemoteWorkerSpawn('network');
    collector.recordRemoteWorkerSpawn('network');
    collector.recordRemoteTransfer(PerfTransferDirection.Upload, 3_000_000, 4_000_000, 12.5);
    collector.recordFileSnapshotOp(PerfFileSnapshotBackend.TsWorker, 'capture', 18.2, 1024 * 1024, true);
    collector.recordFileSnapshotOp(PerfFileSnapshotBackend.RustSidecar, 'capture', 4.1, 1024 * 1024, true);
    collector.recordFileSnapshotOp(PerfFileSnapshotBackend.RustSidecar, 'capture', 6.3, 1024 * 1024, false);
    collector.recordCompanionWakeup(PerfCompanionSource.DragPoll);
    collector.recordCompanionWakeup(PerfCompanionSource.DragPoll);
    collector.recordCompanionSubprocessRestart(PerfCompanionSource.DragJxaSidecar);
    collector.recordCompanionEventLatency(7.5);

    nowMs = 6_000;
    const snap = collector.snapshot(true);
    collector.stop();

    expect(snap.windowMs).toBe(5_000);
    expect(snap.processes[PerfProcessRole.Main]).toMatchObject({
      processCount: 1,
      rssBytes: 120 * 1024 * 1024,
      peakRssBytes: 120 * 1024 * 1024,
    });
    expect(snap.processes[PerfProcessRole.RustSidecar]).toMatchObject({
      processCount: 1,
      rssBytes: 18 * 1024 * 1024,
      peakRssBytes: 18 * 1024 * 1024,
    });
    expect(snap.sqlite.ops[PerfSqliteOp.KvGet]).toMatchObject({
      count: 2,
      slowCount: 1,
      maxMs: 25,
    });
    expect(snap.sqlite.ops[PerfSqliteOp.WalCheckpoint]).toMatchObject({
      count: 1,
      slowCount: 1,
      maxMs: 42.3,
    });
    expect(snap.remote.workerSpawns.network).toBe(2);
    expect(snap.remote.transfers[PerfTransferDirection.Upload]).toEqual({
      count: 1,
      rawBytes: 3_000_000,
      encodedBytes: 4_000_000,
      overheadBytes: 1_000_000,
      encodeTotalMs: 12.5,
      encodeMaxMs: 12.5,
    });
    expect(snap.remote.fileSnapshots['rust-sidecar:capture']).toMatchObject({
      count: 2,
      failed: 1,
      bytes: 2 * 1024 * 1024,
      maxMs: 6.3,
    });
    expect(snap.companion.wakeups[PerfCompanionSource.DragPoll]).toBe(2);
    expect(snap.companion.subprocessRestarts[PerfCompanionSource.DragJxaSidecar]).toBe(1);
    expect(snap.companion.eventLatency.count).toBe(1);

    // Window counters were reset, while peakRss persists across windows.
    const nextSnap = collector.snapshot();
    expect(nextSnap.remote.workerSpawns).toEqual({});
    expect(nextSnap.sqlite.ops).toEqual({});
  });

  test('rotates bounded jsonl output and reads env flags safely', async () => {
    expect(isPerfBaselineEnvEnabled({})).toBe(false);
    expect(isPerfBaselineEnvEnabled({ [PerfBaselineEnvVar.Enabled]: '1' })).toBe(true);
    expect(resolvePerfBaselineIntervalMs(1000)).toBe(5_000);
    expect(resolvePerfBaselineIntervalMs(undefined, { [PerfBaselineEnvVar.IntervalMs]: '15000' })).toBe(15_000);

    const dir = makeTempDir();
    const file = path.join(dir, PERF_BASELINE_FILENAME);
    const writer = createBoundedJsonlWriter(file, 120);
    await writer(JSON.stringify({ idx: 1, payload: 'a'.repeat(50) }));
    await writer(JSON.stringify({ idx: 2, payload: 'b'.repeat(50) }));
    await writer(JSON.stringify({ idx: 3, payload: 'c'.repeat(50) }));

    const current = fs.readFileSync(file, 'utf8').trim();
    const rotated = fs.readFileSync(path.join(dir, PERF_BASELINE_OLD_FILENAME), 'utf8').trim();
    expect(JSON.parse(current).idx).toBe(3);
    expect(rotated.length).toBeGreaterThan(0);
  });

  test('flushes snapshots to configured logDir when enabled and tracks wal bytes', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'lobsterai.sqlite');
    fs.writeFileSync(`${dbPath}-wal`, Buffer.alloc(4096));

    const collector = new PerfBaselineCollector();
    collector.start({
      enabled: true,
      logDir: dir,
      intervalMs: 60_000,
      dbPath: () => dbPath,
    });
    const flushed = await collector.flush(true);
    collector.stop();

    expect(flushed).not.toBeNull();
    expect(flushed?.sqlite.walBytes).toBe(4096);
    const lines = fs.readFileSync(path.join(dir, PERF_BASELINE_FILENAME), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).sqlite.walBytes).toBe(4096);
  });
});
