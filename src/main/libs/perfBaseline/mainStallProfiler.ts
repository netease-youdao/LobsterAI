// Rolling V8 CPU sampling profiler that captures exact main-thread call stacks
// whenever an event-loop stall exceeds the configured threshold (default 50ms).
//
// Uses `node:inspector`'s in-process V8 CpuProfiler sampler thread so stalls
// inside synchronous JS, SQLite native calls, fs.*Sync, JSON.parse, or GC are
// sampled even while the JS main thread is completely blocked.
//
// Pure Node.js (zero Electron imports) and strictly content-free: only sanitized
// script basenames, symbol names, and 1-indexed line/column coordinates are kept.

import inspector from 'node:inspector';
import path from 'node:path';

import {
  PERF_STALL_DEFAULT_THRESHOLD_MS,
  PERF_STALL_MIN_CAPTURE_GAP_MS,
  PERF_STALL_ROLLING_WINDOW_MS,
  PERF_STALL_SAMPLING_INTERVAL_US,
  PERF_STALLS_FILENAME,
  PERF_STALLS_MAX_FILE_BYTES,
  PerfBaselineEnvVar,
} from './constants';

export interface CpuProfileCallFrame {
  functionName: string;
  scriptId: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
}

export interface CpuProfileNode {
  id: number;
  callFrame: CpuProfileCallFrame;
  hitCount?: number;
  children?: number[];
}

export interface CpuProfileLike {
  nodes: CpuProfileNode[];
  startTime: number;
  endTime: number;
  samples?: number[];
  timeDeltas?: number[];
}

export interface StallHotFrame {
  frame: string;
  selfMs: number;
  samples: number;
}

export interface StallHotStack {
  stack: string;
  selfMs: number;
  samples: number;
}

export interface StallCaptureRecord {
  timestamp: string;
  pid: number;
  lagMs: number;
  windowMs: number;
  activeCpuMs: number;
  idleMs: number;
  gcMs: number;
  nativeMs: number;
  topFrames: StallHotFrame[];
  topStacks: StallHotStack[];
}

export interface MainStallProfilerOptions {
  thresholdMs?: number;
  samplingIntervalUs?: number;
  rollingWindowMs?: number;
  minCaptureGapMs?: number;
  tickIntervalMs?: number;
  writeLine?: (line: string) => Promise<void>;
  onCapture?: (record: StallCaptureRecord) => void;
  now?: () => number;
}

const IGNORED_LEAF_FUNCTIONS = new Set(['(idle)', '(root)']);
const MAX_TOP_FRAMES = 6;
const MAX_TOP_STACKS = 5;
const MAX_STACK_DEPTH = 7;

function round2(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

export function sanitizeScriptLabel(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '<native>';
  if (trimmed.startsWith('node:')) return trimmed;
  const cleaned = trimmed.replace(/^file:\/\//i, '');
  const normalized = cleaned.replace(/\\/g, '/');
  // Keep at most the last 2 path segments (e.g. `dist-electron/main.js` or `remote/remoteStore.ts`)
  // so user home directories and workspace paths are never logged.
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= 2) return parts.join('/') || '<native>';
  return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
}

export function formatCallFrame(cf: CpuProfileCallFrame): string {
  const fn = cf.functionName && cf.functionName.trim() ? cf.functionName.trim() : '<anonymous>';
  if (fn.startsWith('(') && fn.endsWith(')')) return fn;
  const script = sanitizeScriptLabel(cf.url);
  const line = cf.lineNumber >= 0 ? cf.lineNumber + 1 : 0;
  const col = cf.columnNumber >= 0 ? cf.columnNumber + 1 : 0;
  return line > 0 ? `${fn}@${script}:${line}:${col}` : `${fn}@${script}`;
}

/**
 * Summarize a V8 CpuProfile into top self-time frames and leaf-to-caller stacks,
 * separating active JS/native/GC time from `(idle)` time.
 */
export function summarizeCpuProfile(
  profile: CpuProfileLike,
  lagMs: number,
  pid: number = process.pid,
): StallCaptureRecord {
  const nodesById = new Map<number, CpuProfileNode>();
  const parentById = new Map<number, number>();
  for (const node of profile.nodes || []) {
    nodesById.set(node.id, node);
    if (Array.isArray(node.children)) {
      for (const childId of node.children) {
        parentById.set(childId, node.id);
      }
    }
  }

  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  const defaultDeltaUs = PERF_STALL_SAMPLING_INTERVAL_US;

  const frameStats = new Map<string, { us: number; samples: number }>();
  const stackStats = new Map<string, { us: number; samples: number }>();
  let activeUs = 0;
  let idleUs = 0;
  let gcUs = 0;
  let nativeUs = 0;

  const buildStackKey = (leafId: number): string => {
    const chain: string[] = [];
    let current: number | undefined = leafId;
    const seen = new Set<number>();
    while (current !== undefined && chain.length < MAX_STACK_DEPTH && !seen.has(current)) {
      seen.add(current);
      const node = nodesById.get(current);
      if (!node) break;
      const fn = node.callFrame.functionName;
      if (fn !== '(root)' && fn !== '(idle)') {
        chain.push(formatCallFrame(node.callFrame));
      }
      current = parentById.get(current);
    }
    return chain.join(' <- ');
  };

  for (let i = 0; i < samples.length; i += 1) {
    const nodeId = samples[i];
    const node = nodesById.get(nodeId);
    if (!node) continue;
    // timeDeltas[i] is elapsed microseconds between sample i-1 and sample i;
    // attribute delta[i+1] (or delta[i] for the last sample) to sample i.
    const rawDeltaUs = i + 1 < deltas.length ? deltas[i + 1] : (deltas[i] ?? defaultDeltaUs);
    const deltaUs = Number.isFinite(rawDeltaUs) && rawDeltaUs > 0 ? rawDeltaUs : defaultDeltaUs;

    const fn = node.callFrame.functionName;
    if (IGNORED_LEAF_FUNCTIONS.has(fn)) {
      idleUs += deltaUs;
      continue;
    }
    activeUs += deltaUs;
    if (fn === '(garbage collector)') gcUs += deltaUs;
    if (fn === '(program)' || node.callFrame.url === '') nativeUs += deltaUs;

    const label = formatCallFrame(node.callFrame);
    const fEntry = frameStats.get(label) ?? { us: 0, samples: 0 };
    fEntry.us += deltaUs;
    fEntry.samples += 1;
    frameStats.set(label, fEntry);

    const stackKey = buildStackKey(nodeId);
    if (stackKey) {
      const sEntry = stackStats.get(stackKey) ?? { us: 0, samples: 0 };
      sEntry.us += deltaUs;
      sEntry.samples += 1;
      stackStats.set(stackKey, sEntry);
    }
  }

  const topFrames: StallHotFrame[] = [...frameStats.entries()]
    .sort((a, b) => b[1].us - a[1].us)
    .slice(0, MAX_TOP_FRAMES)
    .map(([frame, stat]) => ({ frame, selfMs: round2(stat.us / 1000), samples: stat.samples }));

  const topStacks: StallHotStack[] = [...stackStats.entries()]
    .sort((a, b) => b[1].us - a[1].us)
    .slice(0, MAX_TOP_STACKS)
    .map(([stack, stat]) => ({ stack, selfMs: round2(stat.us / 1000), samples: stat.samples }));

  const windowUs = Math.max(0, (profile.endTime ?? 0) - (profile.startTime ?? 0));
  return {
    timestamp: new Date().toISOString(),
    pid,
    lagMs: round2(lagMs),
    windowMs: round2(windowUs / 1000),
    activeCpuMs: round2(activeUs / 1000),
    idleMs: round2(idleUs / 1000),
    gcMs: round2(gcUs / 1000),
    nativeMs: round2(nativeUs / 1000),
    topFrames,
    topStacks,
  };
}

export function isStallProfilerEnvEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const explicit = (env[PerfBaselineEnvVar.StallProfileEnabled] ?? '').trim().toLowerCase();
  return explicit === '1' || explicit === 'true' || explicit === 'yes';
}

export function resolveStallThresholdMs(
  override?: number,
  env: NodeJS.ProcessEnv = process.env,
): number {
  const fromEnv = Number(env[PerfBaselineEnvVar.StallThresholdMs]);
  const candidate = override ?? (Number.isFinite(fromEnv) && fromEnv >= 10 ? fromEnv : PERF_STALL_DEFAULT_THRESHOLD_MS);
  return Math.max(10, Math.trunc(candidate));
}

export function defaultStallsLogPath(logDir: string): string {
  return path.join(logDir, PERF_STALLS_FILENAME);
}

export class MainStallProfiler {
  private session: inspector.Session | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private rotating = false;
  private profilingActive = false;
  private lastTickAt = 0;
  private windowStartedAt = 0;
  private lastCaptureAt = 0;
  private captureCount = 0;
  private readonly recentCaptures: StallCaptureRecord[] = [];
  private readonly thresholdMs: number;
  private readonly samplingIntervalUs: number;
  private readonly rollingWindowMs: number;
  private readonly minCaptureGapMs: number;
  private readonly tickIntervalMs: number;
  private readonly clock: () => number;

  constructor(private readonly options: MainStallProfilerOptions = {}) {
    this.thresholdMs = resolveStallThresholdMs(options.thresholdMs);
    this.samplingIntervalUs = options.samplingIntervalUs ?? PERF_STALL_SAMPLING_INTERVAL_US;
    this.rollingWindowMs = options.rollingWindowMs ?? PERF_STALL_ROLLING_WINDOW_MS;
    this.minCaptureGapMs = options.minCaptureGapMs ?? PERF_STALL_MIN_CAPTURE_GAP_MS;
    this.tickIntervalMs = Math.max(20, options.tickIntervalMs ?? 50);
    this.clock = options.now ?? (() => performance.now());
  }

  get captures(): readonly StallCaptureRecord[] {
    return this.recentCaptures;
  }

  get totalCaptures(): number {
    return this.captureCount;
  }

  start(): boolean {
    if (this.running) return true;
    try {
      const session = new inspector.Session();
      session.connect();
      this.session = session;
      this.running = true;
      this.lastTickAt = this.clock();
      this.windowStartedAt = this.lastTickAt;
      this.post(session, 'Profiler.enable')
        .then(() => this.post(session, 'Profiler.setSamplingInterval', { interval: this.samplingIntervalUs }))
        .then(() => this.startWindow(session))
        .catch(() => {
          this.stop();
        });

      this.tickTimer = setInterval(() => this.onTick(), this.tickIntervalMs);
      this.tickTimer.unref?.();
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  stop(): void {
    this.running = false;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    const session = this.session;
    this.session = null;
    this.profilingActive = false;
    this.rotating = false;
    if (session) {
      try { session.disconnect(); } catch { /* Best-effort cleanup. */ }
    }
  }

  /** Trigger an explicit stall capture for diagnostics or deterministic tests. */
  async captureNow(lagMs: number): Promise<StallCaptureRecord | null> {
    const session = this.session;
    if (!this.running || !session || !this.profilingActive || this.rotating) return null;
    this.rotating = true;
    try {
      const result = await this.post<{ profile: CpuProfileLike }>(session, 'Profiler.stop');
      this.profilingActive = false;
      const record = summarizeCpuProfile(result.profile, lagMs);
      this.captureCount += 1;
      this.lastCaptureAt = this.clock();
      this.recentCaptures.push(record);
      if (this.recentCaptures.length > 20) this.recentCaptures.shift();

      const primary = record.topStacks[0]?.stack ?? record.topFrames[0]?.frame ?? 'unknown';
      const primaryMs = record.topStacks[0]?.selfMs ?? record.topFrames[0]?.selfMs ?? 0;
      console.warn(
        `[PerfStall] main-thread stall ${record.lagMs}ms (cpu=${record.activeCpuMs}ms, gc=${record.gcMs}ms, native=${record.nativeMs}ms) top=${primary} (${primaryMs}ms)`,
      );

      if (this.options.writeLine) {
        await this.options.writeLine(JSON.stringify(record)).catch((): void => undefined);
      }
      this.options.onCapture?.(record);

      if (this.running && this.session === session) {
        await this.startWindow(session);
      }
      return record;
    } catch {
      return null;
    } finally {
      this.rotating = false;
    }
  }

  private onTick(): void {
    if (!this.running) return;
    const now = this.clock();
    const lagMs = Math.max(0, now - this.lastTickAt - this.tickIntervalMs);
    this.lastTickAt = now;

    if (!this.profilingActive || this.rotating) return;

    if (lagMs >= this.thresholdMs && now - this.lastCaptureAt >= this.minCaptureGapMs) {
      void this.captureNow(lagMs);
      return;
    }

    if (now - this.windowStartedAt >= this.rollingWindowMs) {
      void this.rotateCleanWindow();
    }
  }

  private async rotateCleanWindow(): Promise<void> {
    const session = this.session;
    if (!this.running || !session || !this.profilingActive || this.rotating) return;
    this.rotating = true;
    try {
      await this.post(session, 'Profiler.stop');
      this.profilingActive = false;
      if (this.running && this.session === session) {
        await this.startWindow(session);
      }
    } catch {
      // Ignore inspector rotation failures.
    } finally {
      this.rotating = false;
    }
  }

  private async startWindow(session: inspector.Session): Promise<void> {
    if (!this.running || this.session !== session) return;
    await this.post(session, 'Profiler.start');
    this.profilingActive = true;
    this.windowStartedAt = this.clock();
  }

  private post<T = Record<string, unknown>>(
    session: inspector.Session,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const cb = (err: Error | null, res?: unknown) => {
        if (err) reject(err);
        else resolve((res ?? {}) as T);
      };
      if (params) session.post(method, params, cb);
      else session.post(method, cb);
    });
  }
}

export { PERF_STALLS_MAX_FILE_BYTES };
