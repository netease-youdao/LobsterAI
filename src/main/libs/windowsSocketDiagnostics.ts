import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const sampleIntervalMs = 5 * 60_000;
let nextSampleAt = 0;

// Keep addresses, process names and command lines out of the application log.
// TIME_WAIT sockets can have PID 0, so count them separately from live owners.
const query = String.raw`
$ErrorActionPreference = 'Stop'
$total = 0
$owners = @{}
$states = @{}
$ports = @{}
$range = @(& "$env:SystemRoot\System32\netsh.exe" int ipv4 show dynamicport tcp |
  ForEach-Object { if ($_ -match ':\s*(\d+)\s*$') { [int]$Matches[1] } })
Get-NetTCPConnection | ForEach-Object {
  $row = $_
  $total++
  $ownerId = [int64]$row.OwningProcess
  if ($ownerId -gt 0) { $owners[$ownerId]++ }
  $states[[int]$row.State]++
  if ($range.Count -eq 2 -and $row.LocalAddress -notmatch ':' -and
      $row.LocalPort -ge $range[0] -and $row.LocalPort -lt ($range[0] + $range[1])) {
    $ports[$row.LocalPort] = 1
  }
}
$top = $owners.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1
function handlesFor([long]$ownerId) {
  if ($ownerId -gt 0) { return (Get-Process -Id $ownerId -ErrorAction SilentlyContinue).HandleCount }
}
@{
  total = $total
  established = [int]$states[5]
  closeWait = [int]$states[8]
  timeWait = [int]$states[11]
  mainTcp = [int]$owners[$mainId]
  hostTcp = [int]$owners[$hostId]
  mainHandles = handlesFor $mainId
  hostHandles = handlesFor $hostId
  topPid = $top.Key
  topTcp = $top.Value
  ipv4Start = $range[0]
  ipv4Count = $range[1]
  ipv4PortsInRange = $ports.Count
} | ConvertTo-Json -Compress
`;

const metrics = [
  'total', 'established', 'closeWait', 'timeWait', 'mainTcp', 'hostTcp',
  'mainHandles', 'hostHandles', 'topPid', 'topTcp', 'ipv4Start', 'ipv4Count', 'ipv4PortsInRange',
];

export function parseSocketMetrics(raw: string): Record<string, number> {
  const data = JSON.parse(raw);
  const values: Record<string, number> = {};
  for (const key of metrics) {
    if (Number.isSafeInteger(data?.[key]) && data[key] >= 0) values[key] = data[key];
  }
  if (values.total === undefined) throw new Error('Missing TCP count');
  return values;
}

export async function logSocketPressure(hostPid?: number | null): Promise<void> {
  if (process.platform !== 'win32' || performance.now() < nextSampleAt) return;
  nextSampleAt = performance.now() + sampleIntervalMs;
  const hostId = hostPid && Number.isSafeInteger(hostPid) && hostPid > 0 ? hostPid : 0;
  try {
    const { resolveWindowsPowerShellPath } = await import('./appUpdateInstaller');
    const executable = resolveWindowsPowerShellPath();
    if (!executable) throw new Error('System PowerShell unavailable');
    const command = `$mainId = [long]${process.pid}\n$hostId = [long]${hostId}\n${query}`;
    const { stdout } = await promisify(execFile)(executable, ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 8_000, maxBuffer: 16_384,
    });
    console.warn('[DSH] Windows TCP snapshot', { mainPid: process.pid, hostPid: hostId, ...parseSocketMetrics(stdout) });
  } catch {
    console.warn('[DSH] Windows TCP snapshot unavailable');
  }
}
