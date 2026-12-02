// Loaded only in the Windows connector's npx process tree. npm launches cmd.exe
// with spawn, and the pinned provider wrappers use spawn or execFileSync.
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

for (const method of ['spawn', 'spawnSync', 'execFileSync']) {
  const launch = childProcess[method];
  childProcess[method] = function (file, args, options) {
    if (Array.isArray(args) || args == null) {
      return launch(file, args ?? [], { ...options, windowsHide: true });
    }
    return launch(file, { ...args, windowsHide: true });
  };
}

// WeCom imports execFileSync as a named ES module export.
syncBuiltinESMExports();
