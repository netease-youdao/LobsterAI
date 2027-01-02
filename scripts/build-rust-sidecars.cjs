'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(PROJECT_ROOT, 'rust', 'Cargo.toml');
const VENDOR_ROOT = path.join(PROJECT_ROOT, 'vendor', 'rust-sidecars');
const BINARY_BASES = [
  'lobster-file-snapshot',
  'lobster-remote-net',
  'lobster-companion-native',
];
const BINARY_ROLES = {
  'lobster-file-snapshot': 'file-snapshot',
  'lobster-remote-net': 'remote-net',
  'lobster-companion-native': 'companion-native',
};

const TARGET_TRIPLES = {
  'mac-arm64': { triple: 'aarch64-apple-darwin', suffix: '' },
  'mac-x64': { triple: 'x86_64-apple-darwin', suffix: '' },
  'win-x64': { triple: 'x86_64-pc-windows-msvc', suffix: '.exe' },
  'linux-x64': { triple: 'x86_64-unknown-linux-gnu', suffix: '' },
  'linux-arm64': { triple: 'aarch64-unknown-linux-gnu', suffix: '' },
};

function resolveHostTargetId(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return arch === 'x64' ? 'mac-x64' : 'mac-arm64';
  if (platform === 'win32') return 'win-x64';
  if (platform === 'linux') return arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
  throw new Error(`[RustBuild] Unsupported host platform: ${platform}/${arch}`);
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function hasCargo() {
  const res = spawnSync('cargo', ['--version'], { stdio: 'pipe', encoding: 'utf8' });
  return res.status === 0;
}

/**
 * Atomically stage an executable onto a brand-new inode.
 *
 * On Apple Silicon macOS, overwriting an existing Mach-O file in-place via
 * `fs.copyFileSync` reuses the old vnode whose XNU UBC code-signature page
 * cache becomes poisoned (`SIGKILL (Code Signature Invalid)` on execve even
 * when static `codesign --verify` passes). Writing to a temp sibling file and
 * atomically renaming guarantees a fresh inode every time.
 */
function atomicInstallExecutable(srcPath, destPath, { refreshMacAdHocSignature = false } = {}) {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(destPath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  try {
    fs.copyFileSync(srcPath, tmpPath);
    if (!destPath.toLowerCase().endsWith('.exe')) {
      fs.chmodSync(tmpPath, 0o755);
    }
    if (refreshMacAdHocSignature && process.platform === 'darwin') {
      const signRes = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', tmpPath], {
        stdio: 'pipe',
        encoding: 'utf8',
      });
      if (signRes.status !== 0) {
        throw new Error(
          `[RustBuild] Failed to apply ad-hoc codesign to ${tmpPath}: ${(signRes.stderr || '').trim()}`,
        );
      }
    }
    fs.renameSync(tmpPath, destPath);
  } catch (error) {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* Best effort cleanup. */ }
    throw error;
  }
}

function encodeSmokeFrame(envelope) {
  const header = Buffer.from(JSON.stringify(envelope), 'utf8');
  const prefix = Buffer.allocUnsafe(8);
  prefix.writeUInt32BE(header.length, 0);
  prefix.writeUInt32BE(0, 4);
  return Buffer.concat([prefix, header]);
}

// Windows can keep the executable locked after kill() returns. Resolve only
// once the child and its stdio have closed, including on handshake failure.
function stopSmokeChild(child, binaryPath) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  return new Promise((resolve, reject) => {
    const forceKill = setTimeout(() => child.kill('SIGKILL'), 1000);
    const deadline = setTimeout(() => {
      child.stderr?.destroy();
      child.unref();
      reject(new Error(`[RustSmoke] Timed out waiting for ${binaryPath} (pid=${child.pid}) to exit`));
    }, 5000);
    child.once('close', () => {
      clearTimeout(forceKill);
      clearTimeout(deadline);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

/**
 * Spawn a real sidecar executable and verify it boots, passes kernel code
 * signature enforcement, connects over UDS / Named Pipe, and completes the
 * authenticated Hello / HelloAck handshake with the expected role.
 */
function smokeVerifySidecarBinary(binaryPath, expectedRole, { timeoutMs = 5000 } = {}) {
  let child = null;
  return new Promise((resolve, reject) => {
    const secret = crypto.randomBytes(32).toString('hex');
    const epoch = 1;
    const rand = crypto.randomBytes(5).toString('hex');
    const socketPath = process.platform === 'win32'
      ? `\\\\.\\pipe\\lobsterai-smoke-${process.pid}-${rand}`
      : path.posix.join(os.tmpdir(), `lai-smk-${process.pid}-${rand}.sock`);

    if (process.platform !== 'win32') {
      try { fs.unlinkSync(socketPath); } catch { /* Stale socket cleanup. */ }
    }

    let settled = false;
    let conn = null;
    let timer = null;
    let stderrTail = '';
    let readBuf = Buffer.alloc(0);

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (conn && !conn.destroyed) conn.destroy();
      try { server.close(); } catch { /* Best effort. */ }
      if (process.platform !== 'win32') {
        try { fs.unlinkSync(socketPath); } catch { /* Best effort. */ }
      }
    };

    const fail = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`[RustSmoke] ${path.basename(binaryPath)} (${binaryPath}): ${message}`));
    };

    const succeed = (caps) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ binaryPath, role: expectedRole, capabilities: caps });
    };

    const server = net.createServer((socket) => {
      if (conn) {
        socket.destroy();
        return;
      }
      conn = socket;
      socket.on('data', (chunk) => {
        readBuf = readBuf.length ? Buffer.concat([readBuf, chunk]) : chunk;
        while (readBuf.length >= 8) {
          const hLen = readBuf.readUInt32BE(0);
          const pLen = readBuf.readUInt32BE(4);
          const total = 8 + hLen + pLen;
          if (readBuf.length < total) break;
          const env = JSON.parse(readBuf.toString('utf8', 8, 8 + hLen));
          readBuf = readBuf.length === total ? Buffer.alloc(0) : Buffer.from(readBuf.subarray(total));
          if (env.kind !== 'hello') {
            fail(`unexpected first frame kind=${env.kind}`);
            return;
          }
          const body = env.body || {};
          if (body.secret !== secret || body.role !== expectedRole) {
            fail(`handshake mismatch (role=${body.role}, expected=${expectedRole})`);
            return;
          }
          const caps = Array.isArray(body.capabilities) ? body.capabilities : [];
          socket.write(encodeSmokeFrame({
            protocolVersion: 1,
            kind: 'hello_ack',
            epoch,
            body: { accepted: true, capabilities: caps },
          }));
          succeed(caps);
          return;
        }
      });
      socket.on('error', (err) => fail(`socket error: ${err.message}`));
    });

    server.once('error', (err) => fail(`IPC listen error: ${err.message}`));
    server.listen(socketPath, () => {
      if (process.platform !== 'win32') {
        try { fs.chmodSync(socketPath, 0o600); } catch { /* Best effort. */ }
      }
      child = spawn(binaryPath, [], {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        env: {
          PATH: process.env.PATH || '',
          ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
          ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
          ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
          ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
          LOBSTERAI_RUST_IPC_SOCKET: socketPath,
          LOBSTERAI_RUST_IPC_SECRET: secret,
          LOBSTERAI_RUST_IPC_EPOCH: String(epoch),
        },
      });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (text) => { stderrTail = `${stderrTail}${text}`.slice(-512); });
      child.on('error', (err) => fail(`spawn error: ${err.message}`));
      child.once('exit', (code, signal) => {
        if (!settled) {
          fail(
            `exited before handshake (code=${code}, signal=${signal})${stderrTail ? `: ${stderrTail.trim()}` : ''}`,
          );
        }
      });
      timer = setTimeout(() => fail(`handshake timed out after ${timeoutMs}ms`), timeoutMs);
    });
  }).finally(() => stopSmokeChild(child, binaryPath));
}

async function buildAndStage(targetId, { optional = false, skipSmoke = false } = {}) {
  const requiredByEnv = process.env.LOBSTERAI_RUST_SIDECARS_REQUIRED === '1';
  const effectiveOptional = optional && !requiredByEnv;
  const hostTarget = resolveHostTargetId();
  const resolvedTarget = targetId || hostTarget;
  const spec = TARGET_TRIPLES[resolvedTarget];
  if (!spec) {
    throw new Error(`[RustBuild] Unknown target "${resolvedTarget}". Expected one of: ${Object.keys(TARGET_TRIPLES).join(', ')}`);
  }

  if (!hasCargo()) {
    const message = '[RustBuild] cargo not found in PATH; skipping Rust sidecar build (TS fallback remains active).';
    if (effectiveOptional) {
      console.warn(message);
      return null;
    }
    throw new Error(message);
  }

  const isCross = resolvedTarget !== hostTarget;
  const args = ['build', '--manifest-path', MANIFEST_PATH, '--release', '--workspace'];
  if (isCross) {
    args.push('--target', spec.triple);
  }

  console.log(`[RustBuild] Building ${BINARY_BASES.join(', ')} for ${resolvedTarget} (${spec.triple})...`);
  const startedAt = Date.now();
  const res = spawnSync('cargo', args, { stdio: 'inherit', cwd: PROJECT_ROOT });
  if (res.status !== 0) {
    throw new Error(`[RustBuild] cargo build failed for ${resolvedTarget} with exit code ${res.status}`);
  }

  const targetDir = path.join(VENDOR_ROOT, resolvedTarget);
  const currentDir = path.join(VENDOR_ROOT, 'current');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.mkdirSync(currentDir, { recursive: true });

  const refreshMacAdHocSignature = process.platform === 'darwin' && resolvedTarget.startsWith('mac-');
  const files = {};
  const stagedBinaries = [];
  for (const base of BINARY_BASES) {
    const exe = `${base}${spec.suffix}`;
    const builtBinary = isCross
      ? path.join(PROJECT_ROOT, 'rust', 'target', spec.triple, 'release', exe)
      : path.join(PROJECT_ROOT, 'rust', 'target', 'release', exe);
    if (!fs.existsSync(builtBinary)) {
      throw new Error(`[RustBuild] Built binary missing at ${builtBinary}`);
    }
    const stagedBinary = path.join(targetDir, exe);
    atomicInstallExecutable(builtBinary, stagedBinary, { refreshMacAdHocSignature });
    const sizeBytes = fs.statSync(stagedBinary).size;
    const sha256 = sha256File(stagedBinary);
    files[exe] = { sha256, sizeBytes };
    stagedBinaries.push({ base, exe, stagedBinary });
    console.log(`[RustBuild]   ${exe}: ${(sizeBytes / 1024).toFixed(1)} KiB (sha256=${sha256.slice(0, 12)}...)`);
  }

  const manifest = {
    schemaVersion: 1,
    target: resolvedTarget,
    triple: spec.triple,
    builtAt: new Date().toISOString(),
    files,
  };
  const manifestJson = JSON.stringify(manifest, null, 2) + '\n';
  fs.writeFileSync(path.join(targetDir, 'manifest.json'), manifestJson);

  // Also atomically refresh `vendor/rust-sidecars/current/` with fresh inodes.
  for (const entry of fs.readdirSync(currentDir)) {
    fs.rmSync(path.join(currentDir, entry), { recursive: true, force: true });
  }
  for (const { exe, stagedBinary } of stagedBinaries) {
    atomicInstallExecutable(stagedBinary, path.join(currentDir, exe), { refreshMacAdHocSignature });
  }
  fs.writeFileSync(path.join(currentDir, 'manifest.json'), manifestJson);

  if (!skipSmoke && resolvedTarget === hostTarget) {
    for (const { base, stagedBinary } of stagedBinaries) {
      const role = BINARY_ROLES[base];
      await smokeVerifySidecarBinary(stagedBinary, role);
      await smokeVerifySidecarBinary(path.join(currentDir, path.basename(stagedBinary)), role);
    }
    console.log(`[RustBuild] Smoke handshake verified for all ${BINARY_BASES.length} binaries in ${targetDir} and ${currentDir}`);
  }

  console.log(
    `[RustBuild] Staged ${BINARY_BASES.length} binaries in ${((Date.now() - startedAt) / 1000).toFixed(1)}s -> ${targetDir}`,
  );
  return {
    targetDir,
    currentDir,
    stagedBinaries: stagedBinaries.map((s) => s.stagedBinary),
    manifest,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const optional = args.includes('--optional');
  const skipSmoke = args.includes('--skip-smoke');
  const targetArg = args.find((a) => !a.startsWith('-'));
  buildAndStage(targetArg, { optional, skipSmoke }).catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = {
  BINARY_BASES,
  BINARY_ROLES,
  TARGET_TRIPLES,
  VENDOR_ROOT,
  atomicInstallExecutable,
  buildAndStage,
  resolveHostTargetId,
  sha256File,
  smokeVerifySidecarBinary,
};
