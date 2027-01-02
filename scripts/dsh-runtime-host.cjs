'use strict';

// Build and activate the dsh runtime for the current host platform/arch.

const fs = require('node:fs');
const path = require('path');
const { spawnSync } = require('child_process');

function fail(message) {
  console.error(`[dsh-runtime-host] ${message}`);
  process.exit(1);
}

function resolveHostTargetId() {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  }
  if (process.platform === 'win32') {
    return 'win-x64';
  }
  if (process.platform === 'linux') {
    return 'linux-x64';
  }
  return null;
}

const targetId = resolveHostTargetId();
if (!targetId) {
  fail(`Unsupported host platform: ${process.platform}`);
}

for (const script of ['build-dsh-runtime.cjs', 'sync-dsh-runtime-current.cjs']) {
  const result = spawnSync(process.execPath, [path.join(__dirname, script), targetId], { stdio: 'inherit' });
  if (result.status !== 0) {
    fail(`${script} ${targetId} exited with code ${result.status}`);
  }
}

if (targetId === 'mac-arm64') require('./dsh-workbench/cua-package.cjs').prepareDevCua();

// Only the development entrypoint needs loose bundle sources. Don't scan the
// checkout again on a reused runtime. Edits are read live by the host.
if (targetId === 'win-x64') {
  const root = path.resolve(__dirname, '..');
  const runtime = path.join(root, 'vendor', 'dsh-runtime', targetId);
  if (!fs.existsSync(path.join(runtime, 'lib', 'lobsterai-bundles.zst'))) {
    const result = spawnSync(process.execPath, [
      path.join(__dirname, 'dsh-dev-bundles.cjs'), path.join(root, 'dsh-bundles'), runtime,
    ], { stdio: 'inherit', env: { ...process.env, UV_THREADPOOL_SIZE: '16' } });
    if (result.status !== 0) console.warn('[dsh-runtime-host] Using loose development bundles');
  }
}
