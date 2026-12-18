import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { strFromU8, unzipSync } from 'fflate';
import { afterEach, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { OUTPUT_NAME, writeHangCollector } = require('../scripts/support/windows-gateway-diagnostics/build-hang-collector.cjs');
const directories: string[] = [];
const windows = process.platform === 'win32';
const shell = windows ? 'powershell.exe' : 'pwsh';
const shellArgs = ['-NoProfile', '-NonInteractive', '-Command'];
const haveShell = windows || spawnSync(shell, [...shellArgs, 'exit 0']).status === 0;

function fixtureDirectory() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'LobsterAI 卡顿 & 测试 ! '));
  directories.push(folder);
  return folder;
}

afterEach(() => {
  for (const folder of directories.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

test('ships only the standalone Windows launcher and instructions with no privilege or policy changes', () => {
  const { archive, script } = writeHangCollector(fixtureDirectory());
  const packageFiles = unzipSync(fs.readFileSync(archive));
  expect(Object.keys(packageFiles).sort()).toEqual([OUTPUT_NAME, '使用说明.txt']);
  const launcher = strFromU8(packageFiles[OUTPUT_NAME]);
  expect(launcher).toBe(fs.readFileSync(script, 'utf8'));
  expect(launcher.startsWith('<# : ')).toBe(true);
  expect(launcher.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  expect(launcher.split('#>')[0]).not.toMatch(/[^\x20-\x7e\r\n]/);
  expect(launcher).not.toMatch(/ExecutionPolicy|Verb RunAs|Invoke-WebRequest|Invoke-RestMethod|\.sqlite\b|Stop-Process/i);
  expect(launcher).toContain('function Export-RemoteTiming');
  expect(launcher).toContain('function Watch-Lobster');
  expect(launcher).toContain('function Measure-ChildStart');
});

test('measures both real fork layouts from the embedded empty probe', () => {
  const dir = fixtureDirectory();
  const text = fs.readFileSync(writeHangCollector(dir).script, 'utf8');
  const probe = text.split("$script:EmbeddedHangProbe = @'\r\n")[1].split("\r\n'@")[0];
  const file = path.join(dir, 'probe.cjs');
  fs.writeFileSync(file, probe);
  const output = execFileSync(process.execPath, [file], { encoding: 'utf8', timeout: 16000 });
  const metrics = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  expect(metrics.map(metric => metric.mode)).toEqual(windows ? ['system', 'display', 'ipc'] : ['display', 'ipc']);
  for (const metric of metrics) {
    expect(metric).toMatchObject({ status: 'ok', callMs: expect.any(Number), afterReturnMs: expect.any(Number) });
    if (metric.mode !== 'system') expect(metric.readyMs).toBeGreaterThanOrEqual(0);
  }
  expect(fs.readdirSync(dir).sort()).toEqual([OUTPUT_NAME, OUTPUT_NAME.replace('.cmd', '.zip'), 'probe.cjs']);
});

function replay(dir: string) {
  const { script } = writeHangCollector(dir);
  const dest = path.join(dir, '报告');
  execFileSync(shell, [...shellArgs, [
    '$source = [IO.File]::ReadAllText($env:LOBSTERAI_DIAG_SELF, [Text.Encoding]::UTF8)',
    '& ([ScriptBlock]::Create($source)) -LogDirectory $env:INPUT_LOGS -OutputDirectory $env:REPORT_DIR',
  ].join('; ')], {
    env: { ...process.env, LOBSTERAI_DIAG_SELF: script, INPUT_LOGS: dir, REPORT_DIR: dest },
    timeout: 15000,
  });
  const reports = fs.readdirSync(dest);
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatch(/^LobsterAI-Hang-Report-.*\.zip$/);
  const files = unzipSync(fs.readFileSync(path.join(dest, reports[0])));
  return { files, summary: JSON.parse(strFromU8(files['summary.json'])) };
}

test.runIf(haveShell)('replays rotated current logs, matches monotonic clocks by PID and does not export raw payloads', () => {
  const dir = fixtureDirectory();
  const secret = 'PRIVATE_SESSION_OR_KEY';
  function perf(fields: Record<string, unknown>) {
    return JSON.stringify({ timestamp: '2026-12-14T15:49:16.161Z', message: '[RemotePerformance]', fields: { ...fields, token: secret } });
  }
  const active = [{ stage: 'display_worker', elapsedMs: 30082.16, spanId: 1, prompt: secret }];
  const delayed = { stage: 'main_loop', event: 'event_loop_lag', lagMs: 29674.05, monotonicMs: 50027.06, active };
  fs.writeFileSync(path.join(dir, 'remote.old.log'), perf({ stage: 'display_worker', event: 'spawn', pid: 10, workerPid: 11, monotonicMs: 50000 }));
  fs.writeFileSync(path.join(dir, 'remote.log'), [
    perf({ ...delayed, pid: 9 }),
    perf({ ...delayed, pid: 10, reason: secret }),
    perf({ ...delayed, pid: 10, monotonicMs: 60000 }),
    perf({ stage: 'display_worker', event: 'span', pid: 10, reason: 'timeout' }),
    '{"timestamp":"2026-12-14T15:49:16.161Z","message":"[RemotePerformance]",',
  ].join('\n'));
  const main = path.join(dir, 'main-2026-12-14.log');
  const prefix = '[2026-12-14 23:49:16.159] [warn]  ';
  const raw = prefix + '[DSH] Mux disconnected (pid=77, closeCode=1006, token=' + secret + ')\n'
    + prefix + '[Auth] Bearer ' + secret + '\n' + prefix + '[RemoteDiagnostics] {\n  eventLoopMaxMs: 30012.5\n}\n';
  fs.writeFileSync(main, raw);
  fs.writeFileSync(path.join(dir, 'install-timing.log'),
    '2026-12-13 20:37:57 phase=custom-init-start installer_version=2026.12.11 user=' + secret +
    '\n2026-12-13 20:38:39 phase=install-complete attempt_id=1 scenario=fresh-install');
  const { files, summary } = replay(dir);
  expect(summary).toMatchObject({
    lagOver5s: { count: 3 }, lagNearDisplaySpawn: { count: 1, medianMs: 30055.1 },
    mux1006: 1, skippedRemoteLines: 1, displayTimeouts: 1, issues: [],
    installs: [{ scenario: 'fresh-install', version: '2026.12.11' }],
  });
  expect(strFromU8(files['main-timing.jsonl'])).toContain('30012.5');
  for (const bytes of Object.values(files)) expect(strFromU8(bytes)).not.toContain(secret);
  expect(fs.readFileSync(main, 'utf8')).toBe(raw);
});

test.runIf(haveShell)('still returns a report when no application log exists', () => {
  const { summary, files } = replay(fixtureDirectory());
  expect(summary).toMatchObject({ inputs: [], samples: 0, probe: 'skipped', lagOver5s: { count: 0 } });
  expect(strFromU8(files['摘要.txt'])).toContain('未找到可读取的应用日志');
});
