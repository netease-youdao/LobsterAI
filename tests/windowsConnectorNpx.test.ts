import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

import { expect, test } from 'vitest';

// Run the packaged preload in its own process. Substitute Node for cmd so the
// same test exercises live pipes and npm's exit status on every CI platform.
test('the npx shell streams the prompt before reading input and preserves the exit status', async () => {
  const provider = `
    process.stdout.write('ready\\n');
    process.stdin.on('data', input => process.stderr.write(input));
    process.stdin.on('end', () => { process.exitCode = 7; });
  `;
  const launcher = `
    const cp = require('node:child_process');
    const launch = cp.spawn;
    cp.spawn = (file, args, opts) => {
      if (file !== 'cmd.exe' || !opts.windowsHide || opts.stdio !== 'pipe') process.exit(21);
      return launch(process.execPath, args, opts);
    };
    require(process.argv[1]);
    const child = cp.spawn('cmd.exe', ['-e', ${JSON.stringify(provider)}], {
      stdio: 'inherit', env: { ...process.env, npm_lifecycle_event: 'npx' },
    });
    if (child.stdin || child.stdout || child.stderr) process.exit(22);
    child.on('close', code => { process.exitCode = code; });
  `;
  const child = spawn(process.execPath, ['-e', launcher, resolve('resources/connector-cli/windows-hide.cjs')], {
    stdio: 'pipe', windowsHide: true, timeout: 4_000,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => {
    stdout += chunk;
    if (stdout === 'ready\n') child.stdin.end('连接器 input');
  });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    const code = await new Promise((accept, reject) => {
      child.once('error', reject);
      child.once('close', accept);
    });
    expect({ code, stdout, stderr }).toEqual({ code: 7, stdout: 'ready\n', stderr: '连接器 input' });
  } finally {
    child.kill();
  }
});
