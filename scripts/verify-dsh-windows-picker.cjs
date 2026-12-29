'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');

const DIALOG_TITLE = 'Select folder';
const SYNCHRONIZE = 0x00100000;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const WAIT_OBJECT_0 = 0;
const WAIT_TIMEOUT = 258;

// A modal chooser need not be the main window. Hold the actual process
// handle across cancellation, even if Windows has already hidden the HWND.
function pickerObserver(runtimeDir) {
  const koffi = require(path.join(runtimeDir, 'node_modules', 'koffi'));
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const find = user32.func('__stdcall', 'FindWindowExW', 'void *', ['void *', 'void *', 'str16', 'str16']);
  const visible = user32.func('__stdcall', 'IsWindowVisible', 'int', ['void *']);
  const owner = user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['void *', '_Out_ uint32 *']);
  const open = kernel32.func('__stdcall', 'OpenProcess', 'void *', ['uint32', 'int', 'uint32']);
  const wait = kernel32.func('__stdcall', 'WaitForSingleObject', 'uint32', ['void *', 'uint32']);
  const getExit = kernel32.func('__stdcall', 'GetExitCodeProcess', 'int', ['void *', '_Out_ uint32 *']);
  const close = kernel32.func('__stdcall', 'CloseHandle', 'int', ['void *']);

  return {
    visiblePids() {
      const pids = new Set();
      let window = null;
      while ((window = find(null, window, '#32770', DIALOG_TITLE))) {
        const pid = [0];
        if (visible(window) && owner(window, pid)) pids.add(pid[0]);
      }
      return pids;
    },
    watch(pid) {
      const handle = open(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
      assert(handle, 'Unable to observe directory picker pid=' + pid);
      return {
        exitCode() {
          const state = wait(handle, 0);
          if (state === WAIT_TIMEOUT) return null;
          assert.equal(state, WAIT_OBJECT_0, 'Cannot wait for directory picker exit');
          const code = [0];
          assert(getExit(handle, code), 'Cannot read directory picker exit code');
          return code[0];
        },
        close() { close(handle); },
      };
    },
  };
}

// A pre-existing or unrelated picker must never stand in for the test host.
async function parentPid(pid) {
  assert(Number.isSafeInteger(pid) && pid > 0);
  const { stdout } = await promisify(execFile)('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ParentProcessId`,
  ], { windowsHide: true, timeout: 10_000 });
  return Number(stdout.trim());
}

async function exercisePicker(host, observer, stopHost) {
  const before = observer.visiblePids();
  const hostPid = host.getStatus().pid;
  const controller = new AbortController();
  let settled = false;
  let worker;
  try {
    void host.getClient().call('directoryPicker/pick', {}, controller.signal).then(
      () => { settled = true; }, () => { settled = true; },
    );
    const deadline = Date.now() + 20_000;
    let pid;
    while (!pid && !settled && Date.now() < deadline) {
      await delay(100);
      const added = [...observer.visiblePids()].filter(id => !before.has(id));
      assert(added.length <= 1, 'Multiple new native folder pickers appeared');
      pid = added[0];
    }
    assert(pid && !settled, 'Native picker failed to open and stay visible');
    worker = observer.watch(pid);
    assert.equal(await parentPid(pid), hostPid, 'Unexpected native picker owner');
    assert(!settled && observer.visiblePids().has(pid), 'Native picker closed before cancellation');

    const start = Date.now();
    if (stopHost) await host.stop();
    else controller.abort();

    while (Date.now() - start < 10_000) {
      const code = worker.exitCode();
      if (code !== null && !observer.visiblePids().has(pid)) {
        console.log(`[e2e-dsh] Native picker ${stopHost ? 'host stop' : 'abort'} host=${hostPid} pid=${pid} exit=${code} elapsed=${Date.now() - start}ms`);
        // A host shutdown can terminate its child. An ordinary abort must
        // unwind Show normally, never reach the driver's forced kill.
        if (!stopHost) assert.equal(code, 0, 'Native picker did not exit normally on abort');
        return;
      }
      await delay(50);
    }
    throw new Error(`Native picker still open or running after 10s (host=${hostPid} pid=${pid})`);
  } finally {
    controller.abort();
    worker?.close();
  }
}

async function verifyWindowsPicker(host, runtimeDir) {
  const observer = pickerObserver(runtimeDir);
  // The second cancellation reuses the same DSH host and Koffi type registry.
  await exercisePicker(host, observer, false);
  await exercisePicker(host, observer, false);
  await exercisePicker(host, observer, true);
}

module.exports = { verifyWindowsPicker, pickerObserver };
