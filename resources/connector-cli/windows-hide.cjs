// Loaded only in the Windows connector's npx process tree. npm launches cmd.exe
// with spawn, and the pinned provider wrappers use spawn or execFileSync.
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

// npm may replace NODE_OPTIONS from its own node-options configuration.
const preload = `--require="${__filename.replace(/\\/g, '/')}"`;
function withPreload(options = '') {
  return options.includes(preload) ? options : [options, preload].filter(Boolean).join(' ');
}
process.env.npm_config_node_options = withPreload(process.env.npm_config_node_options ?? process.env.NODE_OPTIONS);
process.env.NODE_OPTIONS = withPreload(process.env.NODE_OPTIONS);

// libuv skips CREATE_NO_WINDOW when any stdio fd is inherited. npm uses
// stdio: 'inherit' for its npx shell. Relay the pipes live so authorization
// prompts, JSON output and stdin are available while the command is running.
function spawnNpxShell(launch, file, args, options) {
  const child = launch(file, args, { ...options, stdio: 'pipe' });
  const { stdin, stdout, stderr } = child;
  stdin.on('error', error => {
    if (error.code !== 'EPIPE' && error.code !== 'EOF') child.emit('error', error);
  });
  process.stdin.pipe(stdin);
  stdout.pipe(process.stdout, { end: false });
  stderr.pipe(process.stderr, { end: false });
  child.once('close', () => {
    process.stdin.unpipe(stdin);
    stdin.destroy();
  });
  // npm closes or buffers exposed streams. Preserve its inherited-stdio contract.
  child.stdin = child.stdout = child.stderr = null;
  return child;
}

for (const method of ['spawn', 'spawnSync', 'execFileSync']) {
  const launch = childProcess[method];
  childProcess[method] = function (file, args, options) {
    if (!Array.isArray(args)) {
      options = args ?? options;
      args = [];
    }
    options = { ...options, windowsHide: true };
    if (method === 'spawn' && options.env?.npm_lifecycle_event === 'npx' &&
        options.stdio === 'inherit' && /(?:^|[\\/])cmd(?:\.exe)?$/i.test(file) &&
        !process.stdin.isTTY && !process.stdout.isTTY && !process.stderr.isTTY) {
      return spawnNpxShell(launch, file, args, options);
    }
    return launch(file, args, options);
  };
}

// WeCom imports execFileSync as a named ES module export.
syncBuiltinESMExports();
