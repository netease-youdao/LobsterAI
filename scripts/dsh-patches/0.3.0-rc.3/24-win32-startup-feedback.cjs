'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Each ordinary command starts a fresh Electron Job runner. Keep feedback
// handling inside the runner so missing userData preloads cannot abort jobs.
const invocation = 'await new WindowsJobRunner(targetArgv, host, internals).run();';
const guarded = `if (process.platform === "win32" && process.versions.electron && process.env.ELECTRON_RUN_AS_NODE === "1") {
      try {
        const koffi = process.getBuiltinModule("node:module").createRequire(import.meta.url)("koffi");
        const user32 = koffi.load("user32.dll");
        const currentThread = koffi.load("kernel32.dll").func("uint32 __stdcall GetCurrentThreadId()");
        const peek = user32.func("int __stdcall PeekMessageW(void *, void *, uint32, uint32, uint32)");
        const post = user32.func("int __stdcall PostThreadMessageW(uint32, uint32, uintptr_t, intptr_t)");
        const get = user32.func("int __stdcall GetMessageW(void *, void *, uint32, uint32)");
        const msg = Buffer.alloc(64);
        const marker = 0x8000; // WM_APP, private to this runner's thread
        peek(msg, null, 0, 0, 0);
        if (post(currentThread(), marker, 0, 0)) get(msg, null, marker, marker);
      } catch {
        // Cursor feedback is optional. Always proceed to the Job IPC handshake.
      }
    }
    ${invocation}`;

// The Job target can itself be a GUI-subsystem executable (the Windows ACL
// wrapper). STARTF_FORCEOFFFEEDBACK suppresses its launch cursor at creation.
const startup = 'dwFlags: 257,\n\t\t\twShowWindow: 0,';
const quiet = startup.replace('257', '257 | 0x80');

module.exports = {
  description: 'suppress Windows launch feedback for the Job runner and its hidden targets',
  apply(runtimeRoot) {
    const edits = [
      ['dsh-subprocess-local/lib/runner.js', invocation, guarded, 1],
      ['dsh-win32-process/lib/index.js', startup, quiet, 2],
    ].map(([name, before, after, count]) => {
      const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai', name);
      const source = fs.readFileSync(file, 'utf8');
      const original = source.replaceAll(after, before);
      if (original.split(before).length !== count + 1) {
        throw new Error('Unexpected Windows launch sites in ' + name);
      }
      return { file, source, result: original.replaceAll(before, after) };
    });
    for (const { file, source, result } of edits) {
      if (result !== source) fs.writeFileSync(file, result);
    }
    return 'verified Windows Job runner and two hidden process launch sites';
  },
};
