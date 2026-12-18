import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { SupervisedProcess } from './supervisedProcess';

const runProcess = promisify(execFile);

export interface ProcessTreeMemory {
  count: number;
  rssBytes: number;
  additionalRssBytes: number;
}

export function summarizeProcessTree(
  table: string,
  rootPid: number,
  appPids: ReadonlySet<number>,
): ProcessTreeMemory | null {
  const memory = new Map<number, number>();
  const children = new Map<number, number[]>();
  for (const line of table.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (!row) continue;
    const pid = Number(row[1]);
    const parent = Number(row[2]);
    if (!pid || memory.has(pid)) continue;
    memory.set(pid, Number(row[3]) * 1024);
    const siblings = children.get(parent);
    if (siblings) siblings.push(pid);
    else children.set(parent, [pid]);
  }

  if (!memory.has(rootPid)) return null;
  const queue = [rootPid];
  const seen = new Set<number>();
  let rssBytes = 0;
  let additionalRssBytes = 0;
  for (const pid of queue) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    const bytes = memory.get(pid) ?? 0;
    rssBytes += bytes;
    if (!appPids.has(pid)) additionalRssBytes += bytes;
    queue.push(...(children.get(pid) ?? []));
  }
  return { count: seen.size, rssBytes, additionalRssBytes };
}

// Read numeric columns only. Both platforms return KiB in the third column.
const WINDOWS_PROCESS_QUERY = [
  "Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,WorkingSetSize FROM Win32_Process'",
  "ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, [math]::Floor($_.WorkingSetSize / 1KB) }",
].join(' | ');

// The diagnostic itself must not block Electron when Windows stalls creating
// PowerShell. Skip overlapping samples, even if an earlier launch is retiring.
let sampling = false;
async function windowsProcessTable(): Promise<string> {
  if (sampling) return '';
  const child = new SupervisedProcess({
    executable: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_QUERY],
    options: { windowsHide: true, env: process.env, cwd: process.cwd() },
  });
  sampling = true;
  return new Promise(resolve => {
    let table = '';
    const cancel = (): void => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolve('');
    };
    const timer = setTimeout(cancel, 4000);
    child.once('error', cancel);
    child.stderr.resume();
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      if (table.length + chunk.length > 2 * 1024 * 1024) cancel();
      else table += chunk;
    });
    child.once('exit', (code: number | null) => {
      sampling = false;
      clearTimeout(timer);
      resolve(code === 0 ? table : '');
    });
  });
}

export async function readProcessTreeMemory(
  pid: number,
  appPids: ReadonlySet<number>,
): Promise<ProcessTreeMemory | null> {
  const options = { windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' as const };
  try {
    const stdout = process.platform === 'win32'
      ? await windowsProcessTable()
      : (await runProcess('ps', ['-axo', 'pid=,ppid=,rss='], options)).stdout;
    return summarizeProcessTree(stdout, pid, appPids);
  } catch {
    // A missing OS utility, timeout or an exiting host must not delay the next sample.
    return null;
  }
}
