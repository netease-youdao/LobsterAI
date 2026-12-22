import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  clearDshCleanShutdownMarker,
  clearDshHostPidRecord,
  findOrphanedDshRuntimes,
  isDshWebCommand,
  isWindowsDshWebCommand,
  parseProcessTable,
  type ProcessTableRow,
  readDshHostPidRecord,
  reapOrphanedDshRuntimes,
  writeDshCleanShutdownMarker,
  writeDshHostPidRecord,
} from './dshOrphanReaper';
import { buildDshWebArgs } from './dshRuntime';

const EXEC = '/Applications/LobsterAI.app/Contents/MacOS/LobsterAI';
const DEV_EXEC = '/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
const INSTALLED_ENTRY = '/Users/me/Library/Application Support/LobsterAI/dsh-runtime/0.2.2-rc.5/lib/bin.js';

function dshCommand(executablePath: string, entry: string, port: number): string {
  return [executablePath, '--expose-internals', ...buildDshWebArgs(entry, port)].join(' ');
}

describe('parseProcessTable', () => {
  test('reads right-aligned pid/ppid columns and keeps spaces in the command', () => {
    const rows = parseProcessTable(
      `    1     0 /sbin/launchd\n90204 89768 ${dshCommand(EXEC, INSTALLED_ENTRY, 57437)}\n\ngarbage line\n`
    );

    expect(rows).toEqual([
      { pid: 1, ppid: 0, command: '/sbin/launchd' },
      { pid: 90204, ppid: 89768, command: dshCommand(EXEC, INSTALLED_ENTRY, 57437) },
    ]);
  });
});

describe('isDshWebCommand', () => {
  const LAUNCHER_ENTRY = '/Users/me/Library/Application Support/LobsterAI/dsh-profile/dsh-launcher/launch.mjs';

  test('matches the spawned runtime, through bin.js, profile boot, or a generated launcher', () => {
    expect(isDshWebCommand(dshCommand(EXEC, INSTALLED_ENTRY, 57437), EXEC)).toBe(true);
    expect(isDshWebCommand(`${EXEC} --expose-internals ${INSTALLED_ENTRY} --profile lobsterai --no-open`, EXEC)).toBe(true);
    expect(
      isDshWebCommand(
        `${EXEC} --expose-internals /Users/me/Library/Application Support/LobsterAI/dsh-profile/dsh-launcher/launch.mjs --profile lobsterai --no-open --host 127.0.0.1 --port 0`,
        EXEC,
      ),
    ).toBe(true);
    expect(isDshWebCommand(dshCommand(EXEC, '/Users/me/Library/Application Support/LobsterAI/dsh-launcher/launch.mjs', 1), EXEC)).toBe(true);
    expect(
      isDshWebCommand(
        `${EXEC} --expose-internals ${LAUNCHER_ENTRY} --profile lobsterai --no-open --host 127.0.0.1 --port 0`,
        EXEC,
      ),
    ).toBe(true);
  });

  test('ignores another install, the main process, plugin CLI runs, and other Node-mode children', () => {
    expect(isDshWebCommand(dshCommand(DEV_EXEC, INSTALLED_ENTRY, 57437), EXEC)).toBe(false);
    expect(isDshWebCommand(EXEC, EXEC)).toBe(false);
    expect(isDshWebCommand(`${EXEC} /runtime/openclaw.mjs gateway --port 18789`, EXEC)).toBe(false);
    expect(isDshWebCommand(`${EXEC} --expose-internals ${INSTALLED_ENTRY} plugin install foo`, EXEC)).toBe(false);
    expect(
      isDshWebCommand(`${EXEC} --expose-internals ${LAUNCHER_ENTRY} plugin --profile lobsterai add foo`, EXEC),
    ).toBe(false);
    expect(
      isDshWebCommand(`${EXEC} --expose-internals ${LAUNCHER_ENTRY} plugin --profile lobsterai add --no-open`, EXEC),
    ).toBe(false);
    expect(
      isDshWebCommand(
        `${EXEC} --expose-internals /Users/me/Library/Application Support/LobsterAI/dsh-profile/dsh-launcher/launch.mjs plugin --profile lobsterai add foo`,
        EXEC,
      ),
    ).toBe(false);
  });
});

describe('findOrphanedDshRuntimes', () => {
  const main: ProcessTableRow = { pid: 500, ppid: 1, command: EXEC };
  const owned: ProcessTableRow = { pid: 501, ppid: 500, command: dshCommand(EXEC, INSTALLED_ENTRY, 4000) };
  const orphan: ProcessTableRow = { pid: 600, ppid: 1, command: dshCommand(EXEC, INSTALLED_ENTRY, 4001) };

  test('keeps a runtime whose LobsterAI main process is alive', () => {
    expect(findOrphanedDshRuntimes([main, owned], EXEC)).toEqual([]);
  });

  test('preserves Helper children of a live Electron instance, including relative or unobserved parents', () => {
    const helper = '/private/test/Electron.app/Contents/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper';
    const child = { ...owned, command: `${helper} --expose-internals /runtime/bin.js --profile lobsterai --no-open` };
    const relativeMain = { ...main, command: 'output/test/Electron.app/Contents/MacOS/Electron .' };
    expect(findOrphanedDshRuntimes([relativeMain, child], helper)).toEqual([]);
    expect(findOrphanedDshRuntimes([child], helper)).toEqual([]);
    expect(findOrphanedDshRuntimes([{ ...child, ppid: 1 }], helper)).toHaveLength(1);
  });

  test('reclaims a runtime reparented to launchd', () => {
    expect(findOrphanedDshRuntimes([main, owned, orphan], EXEC)).toEqual([orphan]);
  });

  test('reclaims a runtime adopted by a non-LobsterAI subreaper', () => {
    const subreaper: ProcessTableRow = { pid: 42, ppid: 1, command: '/usr/lib/systemd/systemd --user' };
    const adopted: ProcessTableRow = { ...orphan, ppid: 42 };
    expect(findOrphanedDshRuntimes([subreaper, adopted], EXEC)).toEqual([adopted]);
  });

  test("never touches another install's runtime, orphaned or not", () => {
    const devOrphan: ProcessTableRow = { pid: 700, ppid: 1, command: dshCommand(DEV_EXEC, '/repo/vendor/dsh-runtime/mac-arm64/lib/bin.js', 4002) };
    expect(findOrphanedDshRuntimes([devOrphan], EXEC)).toEqual([]);
  });
});

describe('reapOrphanedDshRuntimes', () => {
  test('does not force-kill a PID now owned by a live instance', async () => {
    const command = dshCommand(EXEC, INSTALLED_ENTRY, 4000);
    let scan = 0;
    const signals: string[] = [];
    await reapOrphanedDshRuntimes({
      platform: 'darwin', executablePath: EXEC, graceMs: 0,
      listProcesses: async () => `600 ${++scan === 1 ? 1 : 500} ${command}`,
      isAlive: () => true, sendSignal: (_pid, signal) => { signals.push(signal); },
    });
    expect(signals).toEqual(['SIGTERM']);
  });
  const table = `  500     1 ${EXEC}\n  501   500 ${dshCommand(EXEC, INSTALLED_ENTRY, 4000)}\n  600     1 ${dshCommand(EXEC, INSTALLED_ENTRY, 4001)}\n`;

  test('sends SIGTERM to orphans only and stops once they exit', async () => {
    const alive = new Set([500, 501, 600]);
    const signals: Array<[number, NodeJS.Signals]> = [];
    const found = await reapOrphanedDshRuntimes({
      executablePath: EXEC,
      platform: 'darwin',
      listProcesses: async () => table,
      sendSignal: (pid, signal) => {
        signals.push([pid, signal]);
        alive.delete(pid);
      },
      isAlive: (pid) => alive.has(pid),
    });

    expect(found).toBe(1);
    expect(signals).toEqual([[600, 'SIGTERM']]);
    expect(alive.has(501)).toBe(true);
  });

  test('escalates to SIGKILL when an orphan ignores SIGTERM', async () => {
    const signals: Array<[number, NodeJS.Signals]> = [];
    await reapOrphanedDshRuntimes({
      executablePath: EXEC,
      platform: 'darwin',
      listProcesses: async () => table,
      sendSignal: (pid, signal) => signals.push([pid, signal]),
      isAlive: () => true,
      graceMs: 0,
    });

    expect(signals).toEqual([
      [600, 'SIGTERM'],
      [600, 'SIGKILL'],
    ]);
  });

  test('skips Windows and survives a failed scan', async () => {
    const neverCalled = async () => {
      throw new Error('should not scan');
    };
    expect(await reapOrphanedDshRuntimes({ platform: 'win32', listProcesses: neverCalled })).toBe(0);
    expect(await reapOrphanedDshRuntimes({ platform: 'darwin', listProcesses: neverCalled })).toBe(0);
  });

  test('skips process table scan when clean shutdown marker matches executablePath', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-orphan-marker-'));
    const markerPath = path.join(dir, 'dsh-clean-shutdown.json');
    try {
      writeDshCleanShutdownMarker(markerPath, EXEC);
      const listProcesses = vi.fn(async () => table);

      expect(await reapOrphanedDshRuntimes({
        platform: 'darwin',
        executablePath: EXEC,
        cleanShutdownMarkerPath: markerPath,
        listProcesses,
      })).toBe(0);
      expect(listProcesses).not.toHaveBeenCalled();

      // Different executable path must still scan.
      expect(await reapOrphanedDshRuntimes({
        platform: 'darwin',
        executablePath: DEV_EXEC,
        cleanShutdownMarkerPath: markerPath,
        listProcesses,
      })).toBe(0);
      expect(listProcesses).toHaveBeenCalledTimes(1);

      // Clearing the marker (as on host start / crash recovery) restores scanning.
      clearDshCleanShutdownMarker(markerPath);
      expect(fs.existsSync(markerPath)).toBe(false);
      await reapOrphanedDshRuntimes({
        platform: 'darwin',
        executablePath: EXEC,
        cleanShutdownMarkerPath: markerPath,
        listProcesses,
        sendSignal: () => undefined,
        isAlive: () => false,
      });
      expect(listProcesses).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('matches Windows quoted and unquoted DSH commands while rejecting other executables and plugin CLI runs', () => {
    const winExec = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\LobsterAI\\LobsterAI.exe';
    const quotedCmd = `"${winExec}" --expose-internals --max-old-space-size=2048 --require "C:\\Users\\Alice\\AppData\\Roaming\\LobsterAI\\dsh-profile\\win32-app-starting-guard.cjs" "C:\\Users\\Alice\\AppData\\Roaming\\LobsterAI\\dsh-profile\\dsh-launcher\\launch.mjs" --profile lobsterai --no-open --host 127.0.0.1 --port 0`;
    expect(isWindowsDshWebCommand(quotedCmd, winExec, winExec.toLowerCase())).toBe(true);
    expect(
      isWindowsDshWebCommand(
        'C:/LobsterAI/LobsterAI.exe --expose-internals C:/LobsterAI/dsh-launcher/launch.mjs --profile lobsterai --no-open',
        'C:\\LobsterAI\\LobsterAI.exe',
      ),
    ).toBe(true);
    expect(
      isWindowsDshWebCommand(
        `"${winExec}" --expose-internals "C:\\launch.mjs" plugin --profile lobsterai add foo`,
        winExec,
      ),
    ).toBe(false);
    expect(isWindowsDshWebCommand(quotedCmd, 'C:\\Other\\LobsterAI.exe', winExec)).toBe(false);
    expect(isWindowsDshWebCommand('"C:\\Windows\\System32\\notepad.exe"', winExec)).toBe(false);
    for (const tail of [
      'fixture.cjs lookalike --profile sample --no-open',
      'fixture.cjs --profile lobsterai --no-open',
      'fixture.cjs C:/app/dsh-launcher/launch.mjs --profile lobsterai --no-open',
      'C:/app/dsh-launcher/launch.mjs --profile sample --no-open',
      'C:/app/dsh-launcher/launch.mjs --profile lobsterai --no-open --host 0.0.0.0 --port 0',
    ]) {
      expect(isWindowsDshWebCommand(`"${winExec}" --expose-internals ${tail}`, winExec, winExec)).toBe(false);
    }
  });

  test('checks the tracked home, fallback entry and creation time before terminating a Windows host', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '中文 用户-'));
    const pidFilePath = path.join(dir, 'dsh-host.pid.json');
    const executablePath = 'C:/程序 目录/Electron.exe';
    const runtimeDir = 'C:/程序 目录/resources/app.asar/dsh-runtime';
    const entry = path.win32.join(dir, 'dsh-launcher', 'launch.mjs');
    const command = (script: string) => `"${executablePath}" --expose-internals --max-old-space-size=2048 "${script}" --profile lobsterai-base-0123456789abcdef --no-open --host 127.0.0.1 --port 0`;
    try {
      const sendSignal = vi.fn();
      const run = async (script: string, offsetMs: number) => {
        writeDshHostPidRecord(pidFilePath, 2345, executablePath);
        const createdAt = readDshHostPidRecord(pidFilePath)!.startedAt + offsetMs;
        return reapOrphanedDshRuntimes({
          platform: 'win32', pidFilePath, executablePath, runtimeDir, sendSignal,
          isAlive: () => !sendSignal.mock.calls.length,
          inspectWindowsProcess: async () => ({ executablePath, commandLine: command(script), createdAt }),
        });
      };
      expect(await run('C:/other/dsh-launcher/launch.mjs', -5)).toBe(0);
      expect(await run('C:/other/lib/bin.js', -5)).toBe(0);
      expect(await run(entry, 5_000)).toBe(0);
      expect(await run(entry.replace('中文', '\uFFFD'), -5)).toBe(0);
      expect(fs.existsSync(pidFilePath)).toBe(true);
      expect(sendSignal).not.toHaveBeenCalled();
      expect(await run(entry, -5)).toBe(1);
      expect(sendSignal).toHaveBeenCalledWith(2345, 'SIGTERM');
      sendSignal.mockClear();
      expect(await run(`${runtimeDir}/lib/bin.js`, -5)).toBe(1);
      expect(sendSignal).toHaveBeenCalledWith(2345, 'SIGTERM');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('tracks and reaps verified Windows orphaned DSH runtime by PID file without harming unrelated PIDs', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobsterai-win-pid-'));
    const pidFilePath = path.join(dir, 'dsh-host.pid.json');
    const winExec = 'C:\\Users\\Alice\\AppData\\Local\\Programs\\LobsterAI\\LobsterAI.exe';
    const winCmd = `"${winExec}" --expose-internals "${path.win32.join(dir, 'dsh-launcher', 'launch.mjs')}" --profile lobsterai --no-open --host 127.0.0.1 --port 0`;
    try {
      // 1. Expected-PID guard prevents an old child exit from removing a newer child's PID record.
      writeDshHostPidRecord(pidFilePath, 2222, winExec);
      expect(readDshHostPidRecord(pidFilePath)?.pid).toBe(2222);
      clearDshHostPidRecord(pidFilePath, 1111);
      expect(readDshHostPidRecord(pidFilePath)?.pid).toBe(2222);

      // 2. Live verified Windows orphan is terminated and its PID file cleared.
      const alive = new Set([2222]);
      const signals: Array<[number, NodeJS.Signals]> = [];
      const reaped = await reapOrphanedDshRuntimes({
        platform: 'win32',
        executablePath: winExec,
        pidFilePath,
        isAlive: (pid) => alive.has(pid),
        sendSignal: (pid, signal) => {
          signals.push([pid, signal]);
          alive.delete(pid);
        },
        inspectWindowsProcess: async () => ({ executablePath: winExec, commandLine: winCmd, createdAt: Date.now() - 500 }),
      });
      expect(reaped).toBe(1);
      expect(signals).toEqual([[2222, 'SIGTERM']]);
      expect(fs.existsSync(pidFilePath)).toBe(false);

      // 3. Reused PID owned by another app is NOT killed, and stale PID file is cleaned up.
      writeDshHostPidRecord(pidFilePath, 3333, winExec);
      const reusedSignals: Array<[number, NodeJS.Signals]> = [];
      const reusedReaped = await reapOrphanedDshRuntimes({
        platform: 'win32',
        executablePath: winExec,
        pidFilePath,
        isAlive: () => true,
        sendSignal: (pid, signal) => reusedSignals.push([pid, signal]),
        inspectWindowsProcess: async () => ({
          executablePath: 'C:\\Windows\\System32\\notepad.exe',
          commandLine: '"C:\\Windows\\System32\\notepad.exe"',
          createdAt: Date.now() - 500,
        }),
      });
      expect(reusedReaped).toBe(0);
      expect(reusedSignals).toEqual([]);
      expect(fs.existsSync(pidFilePath)).toBe(false);

      // 4. Already-exited PID clears stale file without spawning process inspection.
      writeDshHostPidRecord(pidFilePath, 4444, winExec);
      const inspectNeverCalled = vi.fn(async () => null);
      const deadReaped = await reapOrphanedDshRuntimes({
        platform: 'win32',
        executablePath: winExec,
        pidFilePath,
        isAlive: () => false,
        inspectWindowsProcess: inspectNeverCalled,
      });
      expect(deadReaped).toBe(0);
      expect(inspectNeverCalled).not.toHaveBeenCalled();
      expect(fs.existsSync(pidFilePath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
