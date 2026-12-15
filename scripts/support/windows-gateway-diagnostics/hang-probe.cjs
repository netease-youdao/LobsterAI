'use strict';

// Run only this file as a standalone Node process. Never import the app or open
// its databases. Compare the two IPC layouts with an empty system process.
const { fork, spawn } = require('node:child_process');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const Mode = { System: 'system', Display: 'display', Ipc: 'ipc' };
const round = ms => Math.round(ms * 100) / 100;

async function sample(mode) {
  const started = performance.now();
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const envMs = round(performance.now() - started);
  const cpu = process.cpuUsage();
  const before = performance.now();
  let child;
  try {
    if (mode === Mode.System) {
      child = spawn(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/c', 'exit 0'],
        { windowsHide: true, stdio: 'ignore', env });
    } else {
      const stdio = ['ignore', 'ignore', 'ignore', 'ipc'];
      if (mode === Mode.Display) stdio.push('overlapped');
      child = fork(__filename, ['--ping'], {
        env, stdio, serialization: 'json', execArgv: ['--max-old-space-size=96'], windowsHide: true,
      });
    }
  } catch {
    return { mode, envMs, callMs: round(performance.now() - before), status: 'launch_error' };
  }
  const returned = performance.now();
  const used = process.cpuUsage(cpu);
  const result = {
    mode, envMs, callMs: round(returned - before), cpuMs: round((used.user + used.system) / 1000),
  };
  // The call above can block. Separately time the wait after it returns.
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      finish('timeout');
      child.kill(); // Only the empty child created by this measurement.
    }, 5000);
    function finish(status) {
      clearTimeout(timer);
      resolve({ ...result, afterReturnMs: round(performance.now() - returned), status });
    }
    child.once('error', () => finish('launch_error'));
    child.once('message', message => {
      if (message === 'ready') result.readyMs = round(performance.now() - returned);
    });
    child.once('exit', code => finish(code === 0 && (mode === Mode.System || result.readyMs != null) ? 'ok' : 'failed'));
  });
}

async function main() {
  const started = performance.now();
  const modes = [Mode.Display, Mode.Ipc];
  if (process.platform === 'win32') modes.unshift(Mode.System);
  for (const mode of modes) {
    if (performance.now() - started > 65000) break;
    const result = await sample(mode);
    process.stdout.write(JSON.stringify(result) + '\n');
  }
}

if (process.argv[2] === '--ping') {
  process.send('ready', () => process.disconnect());
} else {
  main().catch(() => { process.exitCode = 1; });
}
