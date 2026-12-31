// This is a standalone Node entry in both tsc output and app.asar.unpacked.
// Keep each subprocess on its own thread: even an asynchronous spawn() may
// synchronously wait in CreateProcess, and kill() can block independently.
const { fork, spawn } = require('node:child_process');
const { parentPort: port, workerData } = require('node:worker_threads');

const { launch, cancelled } = workerData;
const stopping = () => Atomics.load(cancelled, 0) !== 0;
const PIPE_DRAIN_MS = 250;
let child;
let deadlineTimer;
let resultLimitBytes;
let failed = false;

function stop(signal = 'SIGKILL') {
  clearTimeout(deadlineTimer);
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try { child.kill(signal); }
    catch (error) {
      // A rejected signal is not confirmation of death. Keep observing close.
      if (!failed) {
        failed = true;
        port.postMessage({ failure: { message: error.message, code: error.code } });
      }
    }
  }
}

function fail(error) {
  if (failed) return;
  failed = true;
  port.postMessage({ failure: { message: error.message, code: error.code } });
  stop();
}

function start() {
  if (stopping()) return port.close();
  const startTime = performance.now();
  child = launch.fork
    ? fork(launch.fork, [], launch.options)
    : spawn(launch.executable, launch.args, {
      ...launch.options,
      stdio: launch.options?.stdio ?? ['ignore', 'pipe', 'pipe'],
    });
  const createMs = performance.now() - startTime;
  child.on('error', fail);
  // On Windows a concurrently launched sibling may keep a copy of an IPC
  // pipe open long after the real child has exited. Allow final messages and
  // output to drain normally, but never wait on the sibling's lifetime.
  let drainTimer;
  child.once('exit', (code, signal) => {
    clearTimeout(deadlineTimer);
    drainTimer = setTimeout(() => {
      port.postMessage({ closed: { code, signal, pipeTimeout: true } });
      // This exits only this dedicated worker, after confirmed OS exit.
      process.exit(0);
    }, PIPE_DRAIN_MS);
  });
  child.once('close', (code, signal) => {
    clearTimeout(deadlineTimer);
    clearTimeout(drainTimer);
    port.postMessage({ closed: { code, signal } });
    port.close();
  });
  port.once('close', () => stop());
  port.on('message', request => {
    if (request.signal) return stop(request.signal);
    if (stopping() || failed || child.exitCode !== null || child.signalCode !== null) return;
    if (request.deadline !== undefined) {
      resultLimitBytes = request.resultLimitBytes;
      const remaining = request.deadline - performance.now();
      if (remaining <= 0) return stop();
      deadlineTimer = setTimeout(stop, remaining);
    }
    try { child.send(request.message, error => { if (error) fail(error); }); }
    catch (error) { fail(error); }
  });
  child.on('message', message => {
    if (stopping() || failed) return;
    clearTimeout(deadlineTimer);
    // Check JSON IPC sizes here, before structured cloning to Electron.
    if (resultLimitBytes && Buffer.byteLength(JSON.stringify(message)) > resultLimitBytes) {
      port.postMessage({ message: null });
      return stop();
    }
    port.postMessage({ message });
  });
  if (child.pid) port.postMessage({ spawned: { pid: child.pid, createMs } });
  if (child.stdout) child.stdout.pipe(process.stdout, { end: false });
  if (child.stderr) child.stderr.pipe(process.stderr, { end: false });
  // A cancel can land during CreateProcess, before the worker can read its port.
  if (stopping()) stop();
}

try { start(); } catch (error) { fail(error); port.close(); }
