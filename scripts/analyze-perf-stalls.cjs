'use strict';

/**
 * Summarizes LobsterAI main-thread stall profiles (`perf-stalls.jsonl`),
 * periodic baseline metrics (`perf-baseline.jsonl`), and `[RemotePerformance]`
 * synchronous spans from `remote.log`.
 *
 * Usage:
 *   npm run perf:analyze
 *   npm run perf:analyze -- --latest
 *   node scripts/analyze-perf-stalls.cjs --log-dir ~/Library/Logs/LobsterAI --pid 192
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function defaultLogDir() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Logs', 'LobsterAI');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || os.homedir(), 'LobsterAI', 'logs');
  }
  return path.join(os.homedir(), '.config', 'LobsterAI', 'logs');
}

function readJsonLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf8');
  const out = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      // Skip malformed/truncated lines.
    }
  }
  return out;
}

function parseArgs(argv) {
  let logDir = defaultLogDir();
  let pidFilter = null;
  let latestOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--log-dir' && argv[i + 1]) {
      logDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--pid' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n)) pidFilter = n;
    } else if (argv[i] === '--latest') {
      latestOnly = true;
    }
  }
  return { logDir, pidFilter, latestOnly };
}

function formatMb(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return 'n/a';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function main() {
  const { logDir, latestOnly } = parseArgs(process.argv.slice(2));
  let { pidFilter } = parseArgs(process.argv.slice(2));

  const allBaselines = readJsonLines(path.join(logDir, 'perf-baseline.jsonl'));
  if (latestOnly && pidFilter === null && allBaselines.length > 0) {
    const latestRow = allBaselines[allBaselines.length - 1];
    if (typeof latestRow?.pid === 'number') pidFilter = latestRow.pid;
  }

  const scopeLabel = pidFilter !== null ? `, pid=${pidFilter}${latestOnly ? ' (latest)' : ''}` : '';
  console.log(`\n=== LobsterAI Main-Thread Stall & Baseline Report (${logDir}${scopeLabel}) ===\n`);

  // 1. perf-baseline.jsonl
  const baselines = allBaselines.filter((item) => pidFilter === null || item.pid === pidFilter);

  if (baselines.length === 0) {
    console.log('1) perf-baseline.jsonl: no records found (run with LOBSTERAI_PERF_BASELINE=1).');
  } else {
    const byPid = new Map();
    for (const row of baselines) {
      const list = byPid.get(row.pid) || [];
      list.push(row);
      byPid.set(row.pid, list);
    }
    console.log('1) Event-Loop Lag & RSS Summary (from perf-baseline.jsonl):');
    console.log('| PID | Windows | p95 range (ms) | p99 range (ms) | Max Lag (ms) | >50ms / >200ms | Main Peak RSS | WAL Bytes |');
    console.log('|---:|---:|---:|---:|---:|---:|---:|---:|');
    for (const [pid, rows] of byPid) {
      const p95s = rows.map((r) => r.eventLoop?.p95Ms).filter((n) => typeof n === 'number');
      const p99s = rows.map((r) => r.eventLoop?.p99Ms).filter((n) => typeof n === 'number');
      const maxes = rows.map((r) => r.eventLoop?.maxMs).filter((n) => typeof n === 'number');
      const over50 = rows.reduce((s, r) => s + (r.eventLoop?.stallsOver50Ms || 0), 0);
      const over200 = rows.reduce((s, r) => s + (r.eventLoop?.stallsOver200Ms || 0), 0);
      const peakRss = Math.max(...rows.map((r) => r.processes?.main?.peakRssBytes || 0));
      const wal = Math.max(...rows.map((r) => r.sqlite?.walBytes || 0));
      const fmtRange = (arr) => (arr.length ? `${Math.min(...arr).toFixed(1)}–${Math.max(...arr).toFixed(1)}` : 'n/a');
      console.log(
        `| ${pid} | ${rows.length} | ${fmtRange(p95s)} | ${fmtRange(p99s)} | ${(maxes.length ? Math.max(...maxes).toFixed(1) : 'n/a')} | ${over50} / ${over200} | ${formatMb(peakRss)} | ${formatMb(wal)} |`,
      );
    }
  }

  // 2. perf-stalls.jsonl (V8 CPU sampler captures)
  const stalls = readJsonLines(path.join(logDir, 'perf-stalls.jsonl'))
    .filter((item) => pidFilter === null || item.pid === pidFilter);

  console.log('');
  if (stalls.length === 0) {
    console.log('2) perf-stalls.jsonl: no V8 stall captures for this scope (opt-in via LOBSTERAI_STALL_PROFILE=1).');
  } else {
    const stackAgg = new Map();
    let totalGcMs = 0;
    let totalNativeMs = 0;
    let totalActiveMs = 0;
    for (const s of stalls) {
      totalGcMs += s.gcMs || 0;
      totalNativeMs += s.nativeMs || 0;
      totalActiveMs += s.activeCpuMs || 0;
      for (const item of s.topStacks || []) {
        const cur = stackAgg.get(item.stack) || { count: 0, totalMs: 0, maxMs: 0, maxLag: 0 };
        cur.count += 1;
        cur.totalMs += item.selfMs || 0;
        cur.maxMs = Math.max(cur.maxMs, item.selfMs || 0);
        cur.maxLag = Math.max(cur.maxLag, s.lagMs || 0);
        stackAgg.set(item.stack, cur);
      }
    }
    console.log(
      `2) Top V8 Main-Thread Stall Culprits (${stalls.length} captures | active=${totalActiveMs.toFixed(1)}ms, gc=${totalGcMs.toFixed(1)}ms, native=${totalNativeMs.toFixed(1)}ms):`,
    );
    console.log('| Hits | Total Self (ms) | Max Self (ms) | Max Lag (ms) | Leaf -> Caller Stack |');
    console.log('|---:|---:|---:|---:|---|');
    for (const [stack, stat] of [...stackAgg.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs).slice(0, 15)) {
      console.log(`| ${stat.count} | ${stat.totalMs.toFixed(1)} | ${stat.maxMs.toFixed(1)} | ${stat.maxLag.toFixed(1)} | \`${stack}\` |`);
    }
  }

  // 3. remote.log [RemotePerformance] synchronous spans & event_loop_lag
  const remoteRows = readJsonLines(path.join(logDir, 'remote.log'))
    .filter((row) => row.message === '[RemotePerformance]' && (pidFilter === null || row.fields?.pid === pidFilter));

  console.log('');
  if (remoteRows.length === 0) {
    console.log('3) remote.log: no [RemotePerformance] records found.');
  } else {
    const syncAgg = new Map();
    let lagEvents = 0;
    let unattributedLag = 0;
    let maxLag = 0;
    for (const row of remoteRows) {
      const f = row.fields || {};
      if (f.event === 'event_loop_lag') {
        lagEvents += 1;
        if (typeof f.lagMs === 'number' && f.lagMs > maxLag) maxLag = f.lagMs;
        if ((!f.recentSlow || f.recentSlow.length === 0) && (!f.active || f.active.length === 0)) {
          unattributedLag += 1;
        }
      } else if (f.event === 'sync' && typeof f.syncMs === 'number') {
        const key = f.caller ? `${f.stage} (${f.caller})` : String(f.stage || 'unknown');
        const cur = syncAgg.get(key) || { count: 0, totalMs: 0, maxMs: 0 };
        cur.count += 1;
        cur.totalMs += f.syncMs;
        cur.maxMs = Math.max(cur.maxMs, f.syncMs);
        syncAgg.set(key, cur);
      }
    }
    console.log(
      `3) Remote/Core Sync Spans in remote.log (lagEvents=${lagEvents}, unattributedByRemote=${unattributedLag}, maxLag=${maxLag.toFixed(1)}ms):`,
    );
    console.log('| Count | Total Sync (ms) | Max Sync (ms) | Stage / Caller |');
    console.log('|---:|---:|---:|---|');
    for (const [key, stat] of [...syncAgg.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs).slice(0, 12)) {
      console.log(`| ${stat.count} | ${stat.totalMs.toFixed(1)} | ${stat.maxMs.toFixed(1)} | \`${key}\` |`);
    }
  }
  console.log('');
}

main();
