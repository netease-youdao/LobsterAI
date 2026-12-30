// Loaded only by Node 24 descendants of the Windows ACL runner. Named-pipe
// clients cannot reopen a default pipe for writing under WRITE_RESTRICTED.
// CreatePipe returns BOTH ends without reopening a pathname. Keep libuv in
// charge of the parent stream, the spawn, backpressure and process lifetime.
import cp from 'node:child_process';
import { tracingChannel } from 'node:diagnostics_channel';
import { closeSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker, receiveMessageOnPort, workerData } from 'node:worker_threads';

const filename = fileURLToPath(import.meta.url);

function pipeFactory() {
  const koffi = createRequire(import.meta.url)('koffi');
  const kernel = koffi.load('kernel32.dll');
  const pair = kernel.func('int __stdcall CreatePipe(void *, void *, void *, uint32_t)');
  const close = kernel.func('int __stdcall CloseHandle(void *)');
  // Node and ucrtbase.dll do not necessarily share a descriptor table.
  const open = koffi.load(null).func('int uv_open_osfhandle(void *)');
  return input => {
    const rd = Buffer.alloc(8);
    const wr = Buffer.alloc(8);
    if (!pair(rd, wr, null, 65536)) throw new Error('CreatePipe failed');
    const read = rd.readBigUInt64LE();
    const write = wr.readBigUInt64LE();
    const parent = open(input ? write : read);
    const child = open(input ? read : write);
    if (parent < 0 || child < 0) {
      if (parent < 0) close(input ? write : read); else closeSync(parent);
      if (child < 0) close(input ? read : write); else closeSync(child);
      throw new Error('uv_open_osfhandle failed');
    }
    return { parent, child };
  };
}

export function installPipes(factory = pipeFactory) {
  let create;
  const pending = new WeakMap();
  function release({ process: proc }) {
    const fds = pending.get(proc);
    if (!fds) return;
    pending.delete(proc);
    for (const fd of fds) closeSync(fd);
  }
  // Node 24 publishes the normalized stdio array before uv_spawn and still
  // wraps its original Pipe objects after spawn. Never replace IPC channels.
  const channel = tracingChannel('child_process.spawn');
  const hooks = {
    start(event) {
      const { process: proc, options } = event;
      const stdio = options?.stdio;
      if (!Array.isArray(stdio) || stdio.some(s => s?.ipc)) return;
      const targets = stdio.map((s, i) => ({ s, i })).filter(({ s }) => s?.type === 'pipe');
      if (!targets.length || targets.some(({ s }) => typeof s.handle?.open !== 'function')) return;
      const fds = [];
      pending.set(proc, fds);
      try {
        create ??= factory();
        for (const { s, i } of targets) {
          const { parent, child } = create(i === 0);
          fds.push(child);
          if (s.handle.open(parent) !== 0) {
            closeSync(parent);
            throw new Error('Unable to attach child stdio');
          }
          s.type = 'fd';
          s.fd = child;
        }
        // A synchronous validation exception need not publish an end event.
        process.nextTick(release, event);
      } catch {
        release(event);
        // A subscriber must never throw. The failing pipe remains native;
        // any partial setup has closed descriptors and cannot be inherited.
        for (const { s } of targets) {
          if (s.type !== 'fd') continue;
          s.handle.close();
        }
      }
    },
    end: release,
    error: release,
  };
  channel.subscribe(hooks);
  return () => channel.unsubscribe(hooks);
}

// A synchronous spawn has its own native event loop, with no spawn channel.
// Drain ordinary piped commands in a worker so neither stream can block the
// other. The worker inherits the same token and Windows Job. No temp files.
function runCapture({ file, args, opts, port, state }) {
  let child;
  let error;
  let timer;
  const chunks = [null, [], []];
  let size = 0;
  function finish(status, signal) {
    clearTimeout(timer);
    const output = chunks.map(parts => parts && Buffer.concat(parts));
    port.postMessage({ status, signal, output, pid: child?.pid ?? 0, error });
    port.close();
    Atomics.store(state, 0, 2);
    Atomics.notify(state, 0);
  }
  function stop(code) {
    if (error) return;
    error = { code, syscall: 'spawnSync ' + file, path: file };
    child.kill(opts.killSignal);
  }
  if (Atomics.compareExchange(state, 0, 0, 1) !== 0) return;
  Atomics.notify(state, 0);
  process.once('exit', () => {
    if (Atomics.compareExchange(state, 0, 1, -1) === 1) {
      child?.kill();
      Atomics.notify(state, 0);
    }
  });
  try {
    child = cp.spawn(file, args, { ...opts, timeout: 0, stdio: 'pipe' });
  } catch (err) {
    error = { message: err.message, ...err };
    finish(null, null);
    return;
  }
  child.on('error', err => { error ??= { message: err.message, ...err }; });
  child.on('close', (code, signal) => finish(error ? null : code, signal));
  for (const i of [1, 2]) {
    child.stdio[i].on('data', part => {
      size += part.length;
      if (size > (opts.maxBuffer ?? 1024 * 1024)) stop('ENOBUFS');
      if (!error) chunks[i].push(part);
    });
  }
  if (opts.timeout) timer = setTimeout(() => stop('ETIMEDOUT'), opts.timeout);
  child.stdin.on('error', err => {
    if (err.code !== 'EPIPE') error ??= { message: err.message, ...err };
  });
  child.stdin.end(opts.input, opts.encoding === 'buffer' ? undefined : opts.encoding);
}

function capture(file, args, opts) {
  const { port1, port2 } = new MessageChannel();
  const state = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(filename, {
    workerData: { capture: filename, file, args, opts, port: port2, state },
    transferList: [port2],
    execArgv: [],
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  worker.on('error', () => {}); // Errors below are delivered synchronously.
  try {
    // A worker that cannot initialize must never start a delayed command.
    Atomics.wait(state, 0, 0, 15000);
    if (Atomics.compareExchange(state, 0, 0, -1) === 0) throw new Error('Pipe worker startup timed out');
    const budget = opts.timeout > 0 ? opts.timeout + 15000 : Infinity;
    Atomics.wait(state, 0, 1, budget);
    const res = receiveMessageOnPort(port1)?.message;
    if (!res) throw new Error('Pipe worker did not report a result');
    res.output = res.output.map(data => {
      if (data === null) return null;
      const buf = Buffer.from(data);
      return opts.encoding && opts.encoding !== 'buffer' ? buf.toString(opts.encoding) : buf;
    });
    [, res.stdout, res.stderr] = res.output;
    if (res.error) res.error = Object.assign(new Error(res.error.message || res.error.code), res.error);
    else delete res.error;
    return res;
  } finally {
    port1.close();
    worker.terminate();
  }
}

export function installSync() {
  for (const method of ['spawnSync', 'execFileSync', 'execSync']) {
    const original = cp[method];
    cp[method] = function (file, argv, options) {
      const args = Array.isArray(argv) ? argv : [];
      const opts = (Array.isArray(argv) ? options : argv ?? options) ?? {};
      const stdio = opts.stdio;
      if (typeof file !== 'string' || opts.signal || (stdio != null && stdio !== 'pipe'
        && !(Array.isArray(stdio) && stdio.length <= 3 && stdio.every(s => s == null || s === 'pipe')))) {
        return original.apply(this, arguments);
      }
      const cwd = opts.cwd instanceof URL ? fileURLToPath(opts.cwd) : opts.cwd;
      const shell = method === 'execSync' ? opts.shell || true : opts.shell;
      const res = capture(file, args, { ...opts, cwd, shell, env: opts.env ?? { ...process.env } });
      if (method === 'spawnSync') return res;
      if (!stdio && res.stderr) process.stderr.write(res.stderr);
      if (res.error || res.status !== 0) {
        const err = res.error || new Error('Command failed: ' + [file, ...args].join(' ') + '\n' + res.stderr);
        delete res.error;
        throw Object.assign(err, res);
      }
      return res.stdout;
    };
  }
  syncBuiltinESMExports();
}

if (workerData?.capture === filename) {
  if (process.platform === 'win32') installPipes();
  runCapture(workerData);
}
