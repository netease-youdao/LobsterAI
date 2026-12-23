// Finds and stops dsh runtimes that an earlier LobsterAI run left behind.
//
// The runtime is Electron in Node mode started as a plain child process, so
// nothing ties its lifetime to ours: a main process that exits without
// stopping it (a crash, a force quit, the quit watchdog, or a build whose quit
// path never stopped dsh) leaves it reparented to launchd, still serving its
// port and writing the dsh home, while the next run's manager reports
// "stopped" and may start a second writer next to it. A run never adopts that
// child (its launch token is gone), so it is stopped instead.
//
// On POSIX, orphans are found via `ps`. On Windows, DshHostManager records the
// spawned host PID in a local PID file (`dsh-host.pid.json`) and startup checks
// that single PID via Win32_Process before terminating any verified leftover.

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { DSH_PROFILE_NAME } from '../../shared/dshEngine/hostConstants';
import { DSH_LAUNCHER_DIR_NAME, DSH_LAUNCHER_FILENAME, DSH_RUNTIME_ENTRY_RELPATH } from './dshRuntime';
import { WIN32_APP_STARTING_GUARD_FILENAME } from './win32AppStartingGuard';

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export interface ProcessTableRow {
  pid: number;
  ppid: number;
  command: string;
}

// Matches both the App-Owned Profile host (through `lib/bin.js` or the generated
// `dsh-launcher/launch.mjs`: `--expose-internals <entry> --profile lobsterai --no-open ...`)
// and legacy `web --port <n> --no-open` runs spawned by this executable, while
// excluding `dsh plugin --profile ...` CLI invocations.
const DSH_WEB_COMMAND_TAIL = /^ --expose-internals (?!.+ plugin --profile ).+ (?:web --port \d+ --no-open|--profile \S+ --no-open\b.*)$/;

// dsh shuts itself down within 5s of SIGTERM (PROCESS_SHUTDOWN_TIMEOUT_MS in
// its profile boot), so a little over that before escalating.
const DEFAULT_GRACE_MS = 6_000;
const ALIVE_POLL_INTERVAL_MS = 100;
const PS_MAX_BUFFER = 16 * 1024 * 1024;
const WINDOWS_INSPECT_TIMEOUT_MS = 3_000;

export interface WindowsProcessInfo {
  executablePath?: string;
  commandLine?: string;
  createdAt?: number;
}

export interface DshHostPidRecord {
  pid: number;
  executablePath: string;
  startedAt: number;
}

function normalizeWindowsPath(filePath: string): string {
  return filePath.trim().replace(/^"(.*)"$/, '$1').replace(/\//g, '\\').toLowerCase();
}

export function isWindowsDshWebCommand(
  commandLine: string,
  executablePath: string,
  processExecutablePath?: string,
  layout?: { homeDir: string; runtimeDir?: string },
): boolean {
  const expectedExe = normalizeWindowsPath(executablePath);
  if (!expectedExe) return false;
  if (processExecutablePath && normalizeWindowsPath(processExecutablePath) !== expectedExe) {
    return false;
  }
  // Only accept the argv shape emitted by spawnAndWaitForLaunchUrl. The same
  // Electron executable also runs other scripts with --profile / --no-open.
  const raw = commandLine.trim();
  const args = raw.match(/"[^"]+"|[^\s"]+/g);
  if (!args || args.join(' ') !== raw || normalizeWindowsPath(args[0]) !== expectedExe) return false;
  let i = 1;
  if (args[i++] !== '--expose-internals') return false;
  if (args[i] === '--max-old-space-size=2048') i++;
  if (args[i] === '--require') {
    const guard = normalizeWindowsPath(args[i + 1] ?? '');
    if (layout
      ? guard !== normalizeWindowsPath(path.win32.join(layout.homeDir, WIN32_APP_STARTING_GUARD_FILENAME))
      : path.win32.basename(guard) !== WIN32_APP_STARTING_GUARD_FILENAME) return false;
    i += 2;
  }
  const entry = normalizeWindowsPath(args[i++] ?? '');
  const launcher = path.win32.join(DSH_LAUNCHER_DIR_NAME, DSH_LAUNCHER_FILENAME);
  const isLauncher = layout
    ? entry === normalizeWindowsPath(path.win32.join(layout.homeDir, launcher))
    : entry.endsWith(path.win32.sep + launcher);
  const isDirect = layout?.runtimeDir
    && entry === normalizeWindowsPath(path.win32.join(layout.runtimeDir, DSH_RUNTIME_ENTRY_RELPATH));
  if (!isLauncher && !isDirect) return false;
  if (args[i++] !== '--profile') return false;
  const profile = args[i++] ?? '';
  if (profile !== DSH_PROFILE_NAME && !/^lobsterai-base-[0-9a-f]{16}$/.test(profile)) return false;
  if (args[i++] !== '--no-open') return false;
  return i === args.length || args.slice(i).join(' ') === '--host 127.0.0.1 --port 0';
}

export function writeDshHostPidRecord(pidFilePath: string, pid: number, executablePath: string): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    fs.mkdirSync(path.dirname(pidFilePath), { recursive: true });
    fs.writeFileSync(
      pidFilePath,
      JSON.stringify({ pid, executablePath, startedAt: Date.now() }),
      { mode: 0o600 },
    );
  } catch {
    // Best-effort tracking only.
  }
}

export function readDshHostPidRecord(pidFilePath: string): DshHostPidRecord | null {
  try {
    if (!fs.existsSync(pidFilePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(pidFilePath, 'utf8')) as Partial<DshHostPidRecord> | null;
    if (
      !parsed
      || typeof parsed.pid !== 'number'
      || !Number.isInteger(parsed.pid)
      || parsed.pid <= 0
      || typeof parsed.executablePath !== 'string'
      || !parsed.executablePath.trim()
    ) {
      return null;
    }
    return {
      pid: parsed.pid,
      executablePath: parsed.executablePath,
      startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : 0,
    };
  } catch {
    return null;
  }
}

export function clearDshHostPidRecord(pidFilePath: string, expectedPid?: number): void {
  try {
    if (expectedPid !== undefined) {
      const current = readDshHostPidRecord(pidFilePath);
      if (current && current.pid !== expectedPid) return;
    }
    fs.rmSync(pidFilePath, { force: true });
  } catch {
    // Best-effort cleanup.
  }
}

export function parseProcessTable(output: string): ProcessTableRow[] {
  const rows: ProcessTableRow[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line.replace(/\r$/, ''));
    if (!match) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3].trim() });
  }
  return rows;
}

// Only runtimes this same install spawned: the executable path keeps a dev
// build and a packaged app from stopping each other's runtimes.
export function isDshWebCommand(command: string, executablePath: string): boolean {
  if (!command.startsWith(`${executablePath} `)) return false;
  return DSH_WEB_COMMAND_TAIL.test(command.slice(executablePath.length));
}

// macOS launches the runtime through Electron Helper, while its live parent
// is the Electron main binary (and may have a relative argv[0]). Only reclaim
// children demonstrably adopted by init or a known Linux subreaper.
export function findOrphanedDshRuntimes(rows: readonly ProcessTableRow[], executablePath: string): ProcessTableRow[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  return rows.filter((row) => {
    if (!isDshWebCommand(row.command, executablePath)) return false;
    if (row.ppid === 1) return true;
    const parent = byPid.get(row.ppid);
    return Boolean(parent && /^(?:\S*\/)?(?:systemd|tini|dumb-init)(?:\s|$)/.test(parent.command));
  });
}

export interface DshOrphanReapOptions {
  executablePath?: string;
  runtimeDir?: string;
  platform?: NodeJS.Platform;
  listProcesses?: () => Promise<string>;
  sendSignal?: (pid: number, signal: NodeJS.Signals) => void;
  isAlive?: (pid: number) => boolean;
  graceMs?: number;
  /**
   * Optional sentinel file written on graceful shutdown and cleared before
   * spawning DSH. When present for the same executable, the previous run shut
   * down cleanly and the `ps` scan can be skipped.
   */
  cleanShutdownMarkerPath?: string;
  /**
   * Optional PID record file written by DshHostManager on spawn and cleared on
   * exit. Enables safe single-PID orphan reaping on Windows without scanning
   * the entire process table.
   */
  pidFilePath?: string;
  inspectWindowsProcess?: (pid: number) => Promise<WindowsProcessInfo | null>;
}

export function writeDshCleanShutdownMarker(markerPath: string, executablePath: string): void {
  try {
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(
      markerPath,
      JSON.stringify({ clean: true, executablePath, stoppedAt: Date.now() }),
      { mode: 0o600 },
    );
  } catch {
    // Best-effort optimization only.
  }
}

export function clearDshCleanShutdownMarker(markerPath: string): void {
  try {
    fs.rmSync(markerPath, { force: true });
  } catch {
    // Best-effort cleanup.
  }
}

function consumeCleanShutdownMarker(markerPath: string, executablePath: string): boolean {
  try {
    if (!fs.existsSync(markerPath)) return false;
    const raw = fs.readFileSync(markerPath, 'utf8');
    fs.rmSync(markerPath, { force: true });
    const parsed = JSON.parse(raw) as { clean?: unknown; executablePath?: unknown };
    return parsed?.clean === true && parsed.executablePath === executablePath;
  } catch {
    clearDshCleanShutdownMarker(markerPath);
    return false;
  }
}

function listProcessesWithPs(): Promise<string> {
  return new Promise((resolve, reject) => {
    // `-ww`: never truncate the command column, whatever the terminal width.
    execFile('ps', ['-axww', '-o', 'pid=,ppid=,command='], { maxBuffer: PS_MAX_BUFFER }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function inspectWindowsProcessWithCim(pid: number): Promise<WindowsProcessInfo | null> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    // Windows PowerShell 5.1 otherwise uses the local console code page for
    // redirected stdout (e.g. CP936), while execFile decodes it as UTF-8.
    const script = [
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
      `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"`
        + ' | Select-Object ExecutablePath,CommandLine,@{Name="CreatedAt";Expression={([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}}'
        + ' | ConvertTo-Json -Compress',
    ].join('; ');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: WINDOWS_INSPECT_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        const trimmed = stdout.trim();
        if (!trimmed) {
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(trimmed) as { ExecutablePath?: unknown; CommandLine?: unknown; CreatedAt?: unknown } | null;
          if (!parsed || typeof parsed !== 'object') {
            resolve(null);
            return;
          }
          resolve({
            executablePath: typeof parsed.ExecutablePath === 'string' ? parsed.ExecutablePath : undefined,
            commandLine: typeof parsed.CommandLine === 'string' ? parsed.CommandLine : undefined,
            createdAt: typeof parsed.CreatedAt === 'number' ? parsed.CreatedAt : undefined,
          });
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  });
}

async function reapWindowsTrackedDshRuntime(options: {
  pidFilePath: string;
  executablePath: string;
  runtimeDir?: string;
  sendSignal: (pid: number, signal: NodeJS.Signals) => void;
  isAlive: (pid: number) => boolean;
  inspectWindowsProcess: (pid: number) => Promise<WindowsProcessInfo | null>;
  graceMs: number;
}): Promise<number> {
  const { pidFilePath, executablePath, sendSignal, isAlive, inspectWindowsProcess, graceMs } = options;
  if (!fs.existsSync(pidFilePath)) return 0;
  const record = readDshHostPidRecord(pidFilePath);
  if (!record) {
    clearDshHostPidRecord(pidFilePath);
    return 0;
  }
  if (
    record.pid === process.pid
    || normalizeWindowsPath(record.executablePath) !== normalizeWindowsPath(executablePath)
  ) {
    return 0;
  }
  if (!isAlive(record.pid)) {
    clearDshHostPidRecord(pidFilePath, record.pid);
    return 0;
  }

  let info: WindowsProcessInfo | null;
  try {
    info = await inspectWindowsProcess(record.pid);
  } catch (error) {
    console.warn(`[DSH] Could not inspect tracked Windows runtime pid=${record.pid}`, error);
    return 0;
  }
  // Missing or undecodable CIM data is not evidence that the PID was reused.
  if (!info?.executablePath || !info.commandLine || !info.createdAt
    || info.executablePath.includes('\uFFFD') || info.commandLine.includes('\uFFFD')) {
    if (!isAlive(record.pid)) clearDshHostPidRecord(pidFilePath, record.pid);
    return 0;
  }
  const layout = { homeDir: path.win32.dirname(pidFilePath), runtimeDir: options.runtimeDir };
  // The PID file is written *after* spawn. A newer process cannot be that child.
  if (info.createdAt > record.startedAt
    || !isWindowsDshWebCommand(info.commandLine, executablePath, info.executablePath, layout)) {
    clearDshHostPidRecord(pidFilePath, record.pid);
    return 0;
  }

  console.warn(`[DSH] Stopping orphaned Windows runtime left by an earlier run: pid=${record.pid}`);
  try {
    sendSignal(record.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }

  const deadline = Date.now() + graceMs;
  while (isAlive(record.pid) && Date.now() < deadline) {
    await delay(ALIVE_POLL_INTERVAL_MS);
  }

  if (isAlive(record.pid)) {
    try {
      const current = await inspectWindowsProcess(record.pid);
      if (
        current
        && current.createdAt === info.createdAt
        && current.executablePath === info.executablePath
        && current.commandLine === info.commandLine
      ) {
        console.warn(`[DSH] Leftover Windows runtime ignored SIGTERM, killing: ${record.pid}`);
        try {
          sendSignal(record.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    } catch (error) {
      console.warn(`[DSH] Could not recheck orphaned Windows runtime pid=${record.pid}`, error);
    }
  }

  clearDshHostPidRecord(pidFilePath, record.pid);
  return 1;
}

// Resolves the number of leftover runtimes found. Never throws: a failed scan
// only means nothing is reclaimed this time.
export async function reapOrphanedDshRuntimes(options: DshOrphanReapOptions = {}): Promise<number> {
  const platform = options.platform ?? process.platform;
  const executablePath = options.executablePath ?? process.execPath;
  const sendSignal = options.sendSignal ?? ((pid, signal) => process.kill(pid, signal));
  const isAlive = options.isAlive ?? isProcessAlive;
  const graceMs = options.graceMs ?? DEFAULT_GRACE_MS;

  if (platform === 'win32') {
    if (!options.pidFilePath) return 0;
    return reapWindowsTrackedDshRuntime({
      pidFilePath: options.pidFilePath,
      executablePath,
      runtimeDir: options.runtimeDir,
      sendSignal,
      isAlive,
      inspectWindowsProcess: options.inspectWindowsProcess ?? inspectWindowsProcessWithCim,
      graceMs,
    });
  }
  if (
    options.cleanShutdownMarkerPath
    && consumeCleanShutdownMarker(options.cleanShutdownMarkerPath, executablePath)
  ) {
    return 0;
  }
  const listProcesses = options.listProcesses ?? listProcessesWithPs;

  let orphans: ProcessTableRow[];
  try {
    orphans = findOrphanedDshRuntimes(parseProcessTable(await listProcesses()), executablePath);
  } catch (error) {
    console.warn('[DSH] Could not scan for runtimes left by an earlier run', error);
    return 0;
  }
  if (orphans.length === 0) return 0;

  console.warn(
    `[DSH] Stopping ${orphans.length} runtime(s) left by an earlier run: ` +
      orphans.map((row) => `pid=${row.pid} ppid=${row.ppid}`).join(', ')
  );
  const signalAll = (pids: number[], signal: NodeJS.Signals) => {
    for (const pid of pids) {
      try {
        sendSignal(pid, signal);
      } catch {
        // Already gone.
      }
    }
  };

  signalAll(orphans.map((row) => row.pid), 'SIGTERM');
  const deadline = Date.now() + graceMs;
  let survivors = orphans.map((row) => row.pid).filter(isAlive);
  while (survivors.length > 0 && Date.now() < deadline) {
    await delay(ALIVE_POLL_INTERVAL_MS);
    survivors = survivors.filter(isAlive);
  }
  if (survivors.length > 0) {
    // A PID can be reused during the grace period. Check the executable,
    // command line and adoptive parent again before escalating.
    try {
      const current = findOrphanedDshRuntimes(parseProcessTable(await listProcesses()), executablePath);
      const verified = current.filter(row => survivors.includes(row.pid)
        && orphans.some(original => original.pid === row.pid && original.command === row.command));
      if (verified.length) {
        console.warn(`[DSH] Leftover runtime(s) ignored SIGTERM, killing: ${verified.map(row => row.pid).join(', ')}`);
        signalAll(verified.map(row => row.pid), 'SIGKILL');
      }
    } catch (error) {
      console.warn('[DSH] Could not recheck orphaned runtimes before forced termination', error);
    }
  }
  return orphans.length;
}
