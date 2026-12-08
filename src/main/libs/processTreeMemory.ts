import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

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

export async function readProcessTreeMemory(
  pid: number,
  appPids: ReadonlySet<number>,
): Promise<ProcessTreeMemory | null> {
  const options = { windowsHide: true, timeout: 4000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' as const };
  try {
    const { stdout } = process.platform === 'win32'
      ? await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PROCESS_QUERY], options)
      : await runProcess('ps', ['-axo', 'pid=,ppid=,rss='], options);
    return summarizeProcessTree(stdout, pid, appPids);
  } catch {
    // A missing OS utility, timeout or an exiting host must not delay the next sample.
    return null;
  }
}
