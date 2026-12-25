import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { SupervisedProcess } from '../supervisedProcess';

const run = promisify(execFile);
interface Member { pid: number; parent: number; group: number; birth: string }
const win = process.platform === 'win32';
const windowsTableEnd = 'END';
const windowsQuery = [
  "$ErrorActionPreference='Stop'",
  "$rows=Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,CreationDate FROM Win32_Process'",
  "foreach ($row in $rows) { if ($row.CreationDate) { '{0} {1} 0 {2}' -f $row.ProcessId,$row.ParentProcessId,$row.CreationDate.ToUniversalTime().Ticks } }",
  `'${windowsTableEnd}'`,
].join('; ');

// CreateProcess can block synchronously on Windows, even with execFile.
// Keep it off Electron's event loop. A partial table cannot prove an exit.
export async function readWindowsProcessTable(child: SupervisedProcess, timeoutMs = 20_000): Promise<string> {
  const deadline = AbortSignal.timeout(timeoutMs);
  child.stderr.resume();
  try {
    const [[code], output] = await Promise.all([once(child, 'exit', { signal: deadline }), text(child.stdout)]);
    const rows = output.trim().split(/\r?\n/u);
    if (code !== 0 || rows.pop() !== windowsTableEnd || !rows.length || rows.some(row => !/^\d+ \d+ 0 \d+$/u.test(row))) {
      throw new Error('Incomplete Windows process table');
    }
    return rows.join('\n');
  } finally {
    if (!child.closed) child.kill('SIGKILL');
  }
}

// Numeric identity only. Never read command lines, environment or file paths.
async function processes(timeoutMs = 20_000): Promise<Member[]> {
  const stdout = win
    ? await readWindowsProcessTable(new SupervisedProcess({
      executable: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', windowsQuery],
      options: { cwd: process.cwd(), windowsHide: true, env: process.env },
    }), timeoutMs)
    : (await run('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,lstart='],
      { timeout: 5000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })).stdout;
  return stdout.split('\n').flatMap(line => {
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/u.exec(line.trim());
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), birth: match[4] }] : [];
  });
}

// Mac shell commands are detached process group leaders. Capture only private
// groups directly parented by this Host. Never signal the shared app group.
export function privateHostGroups(rows: Member[], host: number, windows = win): Member[] {
  const parent = rows.find(row => row.pid === host);
  if (!parent || parent.parent !== process.pid) throw new Error('Cannot verify desktop service owner');
  const direct = rows.filter(row => row.parent === host);
  const groups = new Set(direct.filter(row => row.group === row.pid && row.group > 1 && row.group !== parent.group)
    .map(row => row.group));
  const descendants = new Map([[host, parent]]);
  for (const [pid, origin] of descendants) {
    for (const child of rows) {
      if (child.parent !== pid || descendants.has(child.pid)) continue;
      // ParentProcessId survives the parent and can name a newer, unrelated
      // process. Check every edge. CIM ticks exceed Number.MAX_SAFE_INTEGER.
      if (windows ? BigInt(child.birth) >= BigInt(origin.birth) : groups.has(child.group)) {
        descendants.set(child.pid, child);
      }
    }
  }
  return rows.filter(row => row.pid !== host && descendants.has(row.pid));
}

export function remainingResources(owned: Member[], rows: Member[]): Member[] {
  const alive = owned.filter(old => rows.some(row => row.pid === old.pid && row.group === old.group && row.birth === old.birth));
  // If every witnessed member disappeared, an unknown group with the same
  // numeric id is not safe to signal or treat as a successful termination.
  if (!win && rows.some(row => owned.some(old => old.group === row.group) && !alive.some(old => old.group === row.group))) {
    throw new Error('Desktop process group identity changed');
  }
  return alive;
}

// Signal zero only probes existence. A reused PID or an access error still
// needs the birth-time comparison. Only ESRCH is positive exit evidence.
export function windowsCommandsExited(owned: Member[]): boolean {
  return owned.every(({ pid }) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
  });
}

async function checkExit(owned: Member[], timeoutMs: number): Promise<Member[]> {
  if (win && windowsCommandsExited(owned)) return [];
  try {
    return remainingResources(owned, await processes(timeoutMs));
  } catch (error) {
    // The Job may have finished while PowerShell was still starting.
    if (win && windowsCommandsExited(owned)) return [];
    throw error;
  }
}

export async function snapshotRestartResources(pid: number | null) {
  const started = Date.now();
  const owned = pid ? privateHostGroups(await processes(), pid) : [];
  console.info('[DshDesktopStop] Process snapshot', { pid, owned: owned.length, elapsedMs: Date.now() - started });
  const key = JSON.stringify(owned.map(row => [row.pid, row.group, row.birth]).sort());
  return {
    key,
    async drain(): Promise<void> {
      if (!owned.length) return;
      const start = Date.now();
      // A single Windows CIM sample can take longer than the POSIX kill
      // grace. Allow another sample after the Job owner has released its handles.
      const budgetMs = win ? 30_000 : 8_000;
      for (;;) {
        const remaining = budgetMs - (Date.now() - start);
        if (remaining <= 0) throw new Error('Unable to confirm desktop command exit');
        const alive = await checkExit(owned, Math.min(20_000, remaining));
        console.info('[DshDesktopStop] Process exit check', {
          pid, owned: owned.length, remaining: alive.length, elapsedMs: Date.now() - start,
          ...(alive.length ? { pendingPids: alive.slice(0, 10).map(row => row.pid) } : {}),
        });
        if (!alive.length) return;
        // The Windows Job Object is owned by the subprocess runner. Wait for
        // its close witness, never target a possibly reused Windows PID.
        if (!win) {
          for (const group of new Set(alive.map(row => row.group))) {
            try { process.kill(-group, Date.now() - start < 3000 ? 'SIGTERM' : 'SIGKILL'); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
          }
        }
        await delay(win ? 500 : 250);
      }
    },
  };
}
