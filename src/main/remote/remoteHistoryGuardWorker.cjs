const { Socket } = require('net');
const { Worker, isMainThread, workerData } = require('worker_threads');

// An IPC disconnect handler on the encoder's main thread cannot run during synchronous
// SQLite/encoding work. A separate thread observes the parent's OS-owned pipe instead.
const stop = () => process.kill(process.pid, 'SIGKILL');
if (isMainThread) {
  if (process.platform === 'win32' && process.env.ELECTRON_RUN_AS_NODE === '1' && process.versions.electron) {
    try {
      const koffi = require('koffi');
      const user32 = koffi.load('user32.dll');
      const kernel32 = koffi.load('kernel32.dll');
      const getCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()');
      const peekMessageW = user32.func(
        'bool __stdcall PeekMessageW(void *lpMsg, void *hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax, uint32 wRemoveMsg)',
      );
      const postThreadMessageW = user32.func(
        'bool __stdcall PostThreadMessageW(uint32 idThread, uint32 Msg, uintptr_t wParam, intptr_t lParam)',
      );
      const getMessageW = user32.func(
        'int __stdcall GetMessageW(void *lpMsg, void *hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax)',
      );
      const msgBuf = Buffer.alloc(64);
      peekMessageW(msgBuf, null, 0, 0, 0);
      postThreadMessageW(getCurrentThreadId(), 0x0012, 0, 0);
      getMessageW(msgBuf, null, 0, 0);
    } catch {
      // Fail silently; never block worker startup.
    }
  }
  const ready = new Int32Array(new SharedArrayBuffer(4));
  const guard = new Worker(__filename, { execArgv: [], workerData: { ready: ready.buffer } });
  guard.on('error', stop);
  guard.on('exit', stop);
  // This preload runs only inside the child. Do not let encoding start before the guard.
  Atomics.wait(ready, 0, 0, 5000);
  if (Atomics.load(ready, 0) !== 1) stop();
  // The guard is a preload. A PID (or the guard alone) says nothing about
  // loading SQLite and installing the job handler in the actual entry point.
  if (process.env.LOBSTERAI_HISTORY_READY === '1') {
    function onListener(event) {
      if (event !== 'message') return;
      process.off('newListener', onListener);
      setImmediate(() => {
        if (!process.connected || !process.listenerCount('message')) return stop();
        process.send({ historyReady: true });
      });
    }
    process.on('newListener', onListener);
  }
} else {
  try {
    const pipe = new Socket({ fd: 4, readable: true, writable: false });
    pipe.on('error', stop); pipe.on('end', stop); pipe.on('close', stop); pipe.resume();
    const ready = new Int32Array(workerData.ready);
    Atomics.store(ready, 0, 1); Atomics.notify(ready, 0);
  } catch { stop(); }
}
