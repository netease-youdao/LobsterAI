// Bounded, content-free baseline performance collector for Step 0 observability.
// Pure Node.js (zero Electron imports): app metrics and file paths are injected
// by callers so all aggregation and persistence logic stays testable in Vitest.

import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';

import {
  PERF_BASELINE_DEFAULT_INTERVAL_MS,
  PERF_BASELINE_FILENAME,
  PERF_BASELINE_MAX_FILE_BYTES,
  PERF_BASELINE_MIN_INTERVAL_MS,
  PERF_BASELINE_OLD_FILENAME,
  PERF_EVENT_LOOP_STALL_CRIT_MS,
  PERF_EVENT_LOOP_STALL_WARN_MS,
  PERF_SQLITE_SLOW_MS,
  PERF_STALLS_MAX_FILE_BYTES,
  PerfBaselineEnvVar,
  type PerfCompanionSource,
  type PerfFileSnapshotBackend,
  PerfProcessRole,
  PerfRustSidecarEventKind,
  type PerfSqliteOp,
  type PerfTransferDirection,
} from './constants';
import {
  defaultStallsLogPath,
  isStallProfilerEnvEnabled,
  MainStallProfiler,
  type StallCaptureRecord,
} from './mainStallProfiler';

const MAX_SAMPLES_PER_BUCKET = 1024;
const EVENT_LOOP_RESOLUTION_MS = 20;

export interface RawProcessMetric {
  pid: number;
  type?: string;
  name?: string;
  rssBytes: number;
  cpuPercent?: number;
}

export interface AuxiliaryPidEntry {
  pid: number;
  role: PerfProcessRole;
}

export interface LatencyDistribution {
  count: number;
  slowCount: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

export interface EventLoopBaseline {
  samples: number;
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  maxMs: number | null;
  stallsOver50Ms: number;
  stallsOver200Ms: number;
}

export interface ProcessRoleMetrics {
  processCount: number;
  rssBytes: number;
  peakRssBytes: number;
  cpuPercent: number;
}

export interface RemoteTransferMetrics {
  count: number;
  rawBytes: number;
  encodedBytes: number;
  overheadBytes: number;
  encodeTotalMs: number;
  encodeMaxMs: number;
}

export interface FileSnapshotMetrics {
  count: number;
  failed: number;
  bytes: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface CompanionMetrics {
  wakeups: Record<string, number>;
  subprocessRestarts: Record<string, number>;
  eventLatency: LatencyDistribution;
}

export interface RustSidecarRolloutMetrics {
  eligibleLaunches: number;
  handshakeOk: number;
  circuitOpens: number;
  fallbacks: number;
  fallbackReasons: Record<string, number>;
}

export interface PerfBaselineSnapshot {
  timestamp: string;
  platform: NodeJS.Platform;
  arch: string;
  pid: number;
  windowMs: number;
  eventLoop: EventLoopBaseline;
  processes: Record<string, ProcessRoleMetrics>;
  sqlite: {
    walBytes: number | null;
    ops: Record<string, LatencyDistribution>;
  };
  remote: {
    workerSpawns: Record<string, number>;
    transfers: Record<string, RemoteTransferMetrics>;
    fileSnapshots: Record<string, FileSnapshotMetrics>;
  };
  companion: CompanionMetrics;
  rustSidecars?: Record<string, RustSidecarRolloutMetrics>;
}

export interface PerfBaselineStartOptions {
  logDir?: string;
  outputPath?: string;
  intervalMs?: number;
  enabled?: boolean;
  stallProfile?: boolean;
  stallThresholdMs?: number;
  dbPath?: () => string | null | undefined;
  sampleAppMetrics?: () => RawProcessMetric[];
  getAuxiliaryPids?: () => AuxiliaryPidEntry[];
  readProcessRss?: (pid: number) => number | null;
  onFlush?: (snapshot: PerfBaselineSnapshot) => void | Promise<void>;
}

interface LatencyAccumulator {
  count: number;
  slowCount: number;
  maxMs: number;
  samples: number[];
  sampleCursor: number;
}

interface FileSnapshotAccumulator extends LatencyAccumulator {
  failed: number;
  bytes: number;
}

function round2(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

export function percentile(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const clamped = Math.min(100, Math.max(0, p));
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((clamped / 100) * sortedValues.length) - 1),
  );
  return round2(sortedValues[idx]);
}

function createLatencyAccumulator(): LatencyAccumulator {
  return { count: 0, slowCount: 0, maxMs: 0, samples: [], sampleCursor: 0 };
}

function pushSample(acc: LatencyAccumulator, elapsedMs: number, slowThresholdMs: number): void {
  const safe = Number.isFinite(elapsedMs) && elapsedMs >= 0 ? elapsedMs : 0;
  acc.count += 1;
  if (slowThresholdMs > 0 && safe >= slowThresholdMs) acc.slowCount += 1;
  if (safe > acc.maxMs) acc.maxMs = safe;
  if (acc.samples.length < MAX_SAMPLES_PER_BUCKET) {
    acc.samples.push(safe);
  } else {
    // Bounded ring overwrite keeps memory O(1) per bucket while preserving recent distribution.
    acc.samples[acc.sampleCursor] = safe;
    acc.sampleCursor = (acc.sampleCursor + 1) % MAX_SAMPLES_PER_BUCKET;
  }
}

function summarizeLatency(acc: LatencyAccumulator): LatencyDistribution {
  const sorted = [...acc.samples].sort((a, b) => a - b);
  return {
    count: acc.count,
    slowCount: acc.slowCount,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: round2(acc.maxMs),
  };
}

export function isPerfBaselineEnvEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env[PerfBaselineEnvVar.Enabled] ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

export function resolvePerfBaselineIntervalMs(
  override?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const fromEnv = Number(env[PerfBaselineEnvVar.IntervalMs]);
  const candidate = override ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : PERF_BASELINE_DEFAULT_INTERVAL_MS);
  return Math.max(PERF_BASELINE_MIN_INTERVAL_MS, Math.trunc(candidate));
}

export function createBoundedJsonlWriter(
  filePath: string,
  maxBytes = PERF_BASELINE_MAX_FILE_BYTES,
): (line: string) => Promise<void> {
  const rotatedPath = path.join(
    path.dirname(filePath),
    path.basename(filePath) === PERF_BASELINE_FILENAME
      ? PERF_BASELINE_OLD_FILENAME
      : `${path.basename(filePath)}.old`,
  );
  let initialized = false;
  let currentBytes = 0;

  return async (line: string) => {
    const payload = line.endsWith('\n') ? line : `${line}\n`;
    const added = Buffer.byteLength(payload, 'utf8');
    if (added > maxBytes) return;
    if (!initialized) {
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      try {
        currentBytes = (await fsp.stat(filePath)).size;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      initialized = true;
    }
    if (currentBytes + added > maxBytes) {
      try { await fsp.unlink(rotatedPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      try { await fsp.rename(filePath, rotatedPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      currentBytes = 0;
    }
    await fsp.appendFile(filePath, payload, { encoding: 'utf8', mode: 0o600 });
    currentBytes += added;
  };
}

function classifyProcessRole(
  metric: RawProcessMetric,
  auxPidRoles: Map<number, PerfProcessRole>,
): PerfProcessRole {
  const explicit = auxPidRoles.get(metric.pid);
  if (explicit) return explicit;
  if (metric.pid === process.pid || metric.type === 'Browser') return PerfProcessRole.Main;
  if (metric.type === 'Tab' || metric.type === 'Renderer') return PerfProcessRole.Renderer;
  const label = `${metric.type ?? ''} ${metric.name ?? ''}`.toLowerCase();
  if (label.includes('dsh')) return PerfProcessRole.Dsh;
  if (label.includes('remote')) return PerfProcessRole.RemoteWorker;
  if (label.includes('rust') || label.includes('sidecar')) return PerfProcessRole.RustSidecar;
  return PerfProcessRole.Other;
}

export class PerfBaselineCollector {
  private histogram: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private lastTickAt = 0;
  private windowStartedAt = 0;
  private stallsOver50Ms = 0;
  private stallsOver200Ms = 0;
  private readonly peakRssByRole = new Map<PerfProcessRole, number>();
  private readonly sqliteOps = new Map<string, LatencyAccumulator>();
  private readonly workerSpawns = new Map<string, number>();
  private readonly transfers = new Map<string, RemoteTransferMetrics>();
  private readonly fileSnapshots = new Map<string, FileSnapshotAccumulator>();
  private readonly companionWakeups = new Map<string, number>();
  private readonly companionRestarts = new Map<string, number>();
  private companionLatency: LatencyAccumulator = createLatencyAccumulator();
  private readonly rustSidecarRollout = new Map<string, RustSidecarRolloutMetrics>();
  private readonly trackedAuxPids = new Map<number, PerfProcessRole>();
  private options: PerfBaselineStartOptions = {};
  private writer: ((line: string) => Promise<void>) | null = null;
  private stallProfiler: MainStallProfiler | null = null;
  private flushing = false;
  private readonly clock: () => number;

  constructor(clock: () => number = () => performance.now()) {
    this.clock = clock;
    this.windowStartedAt = this.clock();
  }

  registerProcess(pid: number, role: PerfProcessRole): void {
    if (Number.isSafeInteger(pid) && pid > 0) {
      this.trackedAuxPids.set(pid, role);
    }
  }

  unregisterProcess(pid: number): void {
    this.trackedAuxPids.delete(pid);
  }

  recordSqliteOp(op: PerfSqliteOp, elapsedMs: number): void {
    let acc = this.sqliteOps.get(op);
    if (!acc) {
      acc = createLatencyAccumulator();
      this.sqliteOps.set(op, acc);
    }
    pushSample(acc, elapsedMs, PERF_SQLITE_SLOW_MS);
  }

  recordRemoteWorkerSpawn(role: string): void {
    const key = role.trim() || 'unknown';
    this.workerSpawns.set(key, (this.workerSpawns.get(key) ?? 0) + 1);
  }

  recordRemoteTransfer(
    direction: PerfTransferDirection,
    rawBytes: number,
    encodedBytes: number,
    encodeMs = 0,
  ): void {
    const safeRaw = Number.isFinite(rawBytes) && rawBytes > 0 ? Math.trunc(rawBytes) : 0;
    const safeEncoded = Number.isFinite(encodedBytes) && encodedBytes > 0 ? Math.trunc(encodedBytes) : safeRaw;
    const safeEncodeMs = Number.isFinite(encodeMs) && encodeMs > 0 ? encodeMs : 0;
    let entry = this.transfers.get(direction);
    if (!entry) {
      entry = { count: 0, rawBytes: 0, encodedBytes: 0, overheadBytes: 0, encodeTotalMs: 0, encodeMaxMs: 0 };
      this.transfers.set(direction, entry);
    }
    entry.count += 1;
    entry.rawBytes += safeRaw;
    entry.encodedBytes += safeEncoded;
    entry.overheadBytes += Math.max(0, safeEncoded - safeRaw);
    entry.encodeTotalMs = round2(entry.encodeTotalMs + safeEncodeMs);
    if (safeEncodeMs > entry.encodeMaxMs) entry.encodeMaxMs = round2(safeEncodeMs);
  }

  recordFileSnapshotOp(
    backend: PerfFileSnapshotBackend,
    kind: string,
    elapsedMs: number,
    bytes = 0,
    ok = true,
  ): void {
    const key = `${backend}:${kind}`;
    let acc = this.fileSnapshots.get(key);
    if (!acc) {
      acc = { ...createLatencyAccumulator(), failed: 0, bytes: 0 };
      this.fileSnapshots.set(key, acc);
    }
    pushSample(acc, elapsedMs, 0);
    if (!ok) acc.failed += 1;
    if (Number.isFinite(bytes) && bytes > 0) acc.bytes += Math.trunc(bytes);
  }

  recordCompanionWakeup(source: PerfCompanionSource): void {
    this.companionWakeups.set(source, (this.companionWakeups.get(source) ?? 0) + 1);
  }

  recordCompanionSubprocessRestart(source: PerfCompanionSource): void {
    this.companionRestarts.set(source, (this.companionRestarts.get(source) ?? 0) + 1);
  }

  recordCompanionEventLatency(elapsedMs: number): void {
    pushSample(this.companionLatency, elapsedMs, PERF_EVENT_LOOP_STALL_WARN_MS);
  }

  recordRustSidecarEvent(role: string, kind: PerfRustSidecarEventKind, reason?: string): void {
    let entry = this.rustSidecarRollout.get(role);
    if (!entry) {
      entry = {
        eligibleLaunches: 0,
        handshakeOk: 0,
        circuitOpens: 0,
        fallbacks: 0,
        fallbackReasons: {},
      };
      this.rustSidecarRollout.set(role, entry);
    }
    entry[kind] += 1;
    if (kind === PerfRustSidecarEventKind.Fallback && reason) {
      entry.fallbackReasons[reason] = (entry.fallbackReasons[reason] ?? 0) + 1;
    }
  }

  start(options: PerfBaselineStartOptions = {}): void {
    this.options = options;
    this.windowStartedAt = this.clock();
    if (!this.histogram) {
      try {
        this.histogram = monitorEventLoopDelay({ resolution: EVENT_LOOP_RESOLUTION_MS });
        this.histogram.enable();
      } catch {
        this.histogram = null;
      }
    }
    if (!this.tickTimer) {
      this.lastTickAt = this.clock();
      this.tickTimer = setInterval(() => {
        const now = this.clock();
        const lagMs = Math.max(0, now - this.lastTickAt - 1000);
        this.lastTickAt = now;
        if (lagMs >= PERF_EVENT_LOOP_STALL_WARN_MS) this.stallsOver50Ms += 1;
        if (lagMs >= PERF_EVENT_LOOP_STALL_CRIT_MS) this.stallsOver200Ms += 1;
      }, 1000);
      this.tickTimer.unref?.();
    }

    const shouldPersist = options.enabled ?? isPerfBaselineEnvEnabled();
    const resolvedPath = options.outputPath
      ?? process.env[PerfBaselineEnvVar.OutputPath]?.trim()
      ?? (options.logDir ? path.join(options.logDir, PERF_BASELINE_FILENAME) : undefined);

    if (shouldPersist && resolvedPath && !this.writer) {
      this.writer = createBoundedJsonlWriter(resolvedPath);
    }
    if ((shouldPersist || options.onFlush) && !this.flushTimer) {
      const intervalMs = resolvePerfBaselineIntervalMs(options.intervalMs);
      this.flushTimer = setInterval(() => {
        void this.flush(true);
      }, intervalMs);
      this.flushTimer.unref?.();
    }

    const shouldProfileStalls = options.stallProfile ?? isStallProfilerEnvEnabled();
    if (shouldProfileStalls && !this.stallProfiler) {
      const stallsPath = options.logDir ? defaultStallsLogPath(options.logDir) : undefined;
      const stallWriter = stallsPath ? createBoundedJsonlWriter(stallsPath, PERF_STALLS_MAX_FILE_BYTES) : undefined;
      this.stallProfiler = new MainStallProfiler({
        thresholdMs: options.stallThresholdMs,
        writeLine: stallWriter,
      });
      this.stallProfiler.start();
    }
  }

  getRecentStalls(): readonly StallCaptureRecord[] {
    return this.stallProfiler?.captures ?? [];
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.tickTimer = null;
    this.flushTimer = null;
    this.histogram?.disable();
    this.histogram = null;
    this.stallProfiler?.stop();
    this.stallProfiler = null;
    this.writer = null;
  }

  private sampleProcesses(): Record<string, ProcessRoleMetrics> {
    const auxRoles = new Map<number, PerfProcessRole>(this.trackedAuxPids);
    try {
      for (const entry of this.options.getAuxiliaryPids?.() ?? []) {
        if (Number.isSafeInteger(entry.pid) && entry.pid > 0) {
          auxRoles.set(entry.pid, entry.role);
        }
      }
    } catch {
      // Auxiliary PID inspection is best-effort.
    }

    let rawMetrics: RawProcessMetric[];
    try {
      rawMetrics = this.options.sampleAppMetrics?.() ?? [
        { pid: process.pid, type: 'Browser', rssBytes: process.memoryUsage().rss },
      ];
    } catch {
      rawMetrics = [{ pid: process.pid, type: 'Browser', rssBytes: process.memoryUsage().rss }];
    }

    // Electron can omit OS children spawned outside Chromium. Preserve any
    // metrics Electron supplied and look up only the missing working sets.
    const byPid = new Map(rawMetrics.map(metric => [metric.pid, metric]));
    for (const pid of auxRoles.keys()) {
      const existing = byPid.get(pid);
      if (existing && existing.rssBytes > 0) continue;
      try {
        const rssBytes = this.options.readProcessRss?.(pid);
        if (rssBytes != null && Number.isSafeInteger(rssBytes) && rssBytes > 0) {
          byPid.set(pid, { ...existing, pid, rssBytes });
        }
      } catch {
        // A child may exit between enumeration and the OS query.
      }
    }

    const aggregated = new Map<PerfProcessRole, ProcessRoleMetrics>();
    for (const item of byPid.values()) {
      const role = classifyProcessRole(item, auxRoles);
      const current = aggregated.get(role) ?? {
        processCount: 0,
        rssBytes: 0,
        peakRssBytes: this.peakRssByRole.get(role) ?? 0,
        cpuPercent: 0,
      };
      current.processCount += 1;
      current.rssBytes += Math.max(0, Math.trunc(item.rssBytes || 0));
      current.cpuPercent = round2(current.cpuPercent + Math.max(0, item.cpuPercent ?? 0));
      aggregated.set(role, current);
    }

    const result: Record<string, ProcessRoleMetrics> = {};
    for (const [role, entry] of aggregated) {
      const peak = Math.max(this.peakRssByRole.get(role) ?? 0, entry.rssBytes);
      this.peakRssByRole.set(role, peak);
      entry.peakRssBytes = peak;
      result[role] = entry;
    }
    return result;
  }

  private sampleWalBytes(): number | null {
    try {
      const dbPath = this.options.dbPath?.();
      if (!dbPath) return null;
      const walPath = `${dbPath}-wal`;
      return fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
    } catch {
      return null;
    }
  }

  snapshot(resetWindow = false): PerfBaselineSnapshot {
    const now = this.clock();
    const histogram = this.histogram;
    const measured = !!histogram && histogram.count > 0;
    const eventLoop: EventLoopBaseline = {
      samples: measured ? histogram!.count : 0,
      p50Ms: measured ? round2(histogram!.percentile(50) / 1e6) : null,
      p95Ms: measured ? round2(histogram!.percentile(95) / 1e6) : null,
      p99Ms: measured ? round2(histogram!.percentile(99) / 1e6) : null,
      maxMs: measured ? round2(histogram!.max / 1e6) : null,
      stallsOver50Ms: this.stallsOver50Ms,
      stallsOver200Ms: this.stallsOver200Ms,
    };

    const sqliteOpsSummary: Record<string, LatencyDistribution> = {};
    for (const [op, acc] of this.sqliteOps) {
      sqliteOpsSummary[op] = summarizeLatency(acc);
    }

    const fileSnapshotSummary: Record<string, FileSnapshotMetrics> = {};
    for (const [key, acc] of this.fileSnapshots) {
      const dist = summarizeLatency(acc);
      fileSnapshotSummary[key] = {
        count: acc.count,
        failed: acc.failed,
        bytes: acc.bytes,
        p50Ms: dist.p50Ms,
        p95Ms: dist.p95Ms,
        maxMs: dist.maxMs,
      };
    }

    const transfersCopy: Record<string, RemoteTransferMetrics> = {};
    for (const [dir, entry] of this.transfers) {
      transfersCopy[dir] = { ...entry };
    }

    const snap: PerfBaselineSnapshot = {
      timestamp: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      pid: process.pid,
      windowMs: round2(Math.max(0, now - this.windowStartedAt)),
      eventLoop,
      processes: this.sampleProcesses(),
      sqlite: {
        walBytes: this.sampleWalBytes(),
        ops: sqliteOpsSummary,
      },
      remote: {
        workerSpawns: Object.fromEntries(this.workerSpawns),
        transfers: transfersCopy,
        fileSnapshots: fileSnapshotSummary,
      },
      companion: {
        wakeups: Object.fromEntries(this.companionWakeups),
        subprocessRestarts: Object.fromEntries(this.companionRestarts),
        eventLatency: summarizeLatency(this.companionLatency),
      },
      ...(this.rustSidecarRollout.size > 0
        ? {
          rustSidecars: Object.fromEntries(
            [...this.rustSidecarRollout.entries()].map(([role, entry]) => [
              role,
              { ...entry, fallbackReasons: { ...entry.fallbackReasons } },
            ]),
          ),
        }
        : {}),
    };

    if (resetWindow) {
      this.resetWindow();
    }
    return snap;
  }

  resetWindow(): void {
    this.windowStartedAt = this.clock();
    this.histogram?.reset();
    this.stallsOver50Ms = 0;
    this.stallsOver200Ms = 0;
    this.sqliteOps.clear();
    this.workerSpawns.clear();
    this.transfers.clear();
    this.fileSnapshots.clear();
    this.companionWakeups.clear();
    this.companionRestarts.clear();
    this.companionLatency = createLatencyAccumulator();
    this.rustSidecarRollout.clear();
  }

  async flush(resetWindow = false): Promise<PerfBaselineSnapshot | null> {
    if (this.flushing) return null;
    this.flushing = true;
    try {
      const snap = this.snapshot(resetWindow);
      if (this.writer) {
        await this.writer(JSON.stringify(snap));
      }
      if (this.options.onFlush) {
        await this.options.onFlush(snap);
      }
      return snap;
    } catch {
      // Baseline telemetry must never disrupt application execution.
      return null;
    } finally {
      this.flushing = false;
    }
  }
}

export const perfBaseline = new PerfBaselineCollector();
