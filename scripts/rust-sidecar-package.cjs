'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  BINARY_BASES,
  BINARY_ROLES,
  atomicInstallExecutable,
  smokeVerifySidecarBinary,
} = require('./build-rust-sidecars.cjs');

const RUST_SIDECAR_RESOURCE_DIR = 'rust-sidecars';
const MANIFEST_FILENAME = 'manifest.json';
// First execution of a freshly Developer-ID-signed Mach-O inside a ~300 MiB `.app`
// triggers macOS Gatekeeper (`syspolicyd`) whole-bundle assessment (~5+ seconds),
// so post-sign smoke checks use a generous budget compared to warm dev launches.
const SIGNED_MAC_SMOKE_TIMEOUT_MS = 30_000;

const DISALLOWED_MAC_SIDECAR_ENTITLEMENTS = [
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.allow-dyld-environment-variables',
  'com.apple.security.cs.disable-library-validation',
];

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function readManifest(directory) {
  const manifestPath = path.join(directory, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) return null;
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || !parsed.files || typeof parsed.files !== 'object') {
    throw new Error(`[RustPackage] Invalid manifest at ${manifestPath}`);
  }
  return parsed;
}

/**
 * Configure macOS custom signing wrapper so packaged Rust sidecars receive
 * minimal empty entitlements (Hardened Runtime without JIT / DYLD env vars).
 *
 * Binary staging itself is performed per exact build target inside `afterPack`
 * (`stagePackagedRustSidecars`) so macOS `x64` / `arm64` / `universal` and
 * Windows `x64` builds never mismatch architectures or trigger `@electron/universal`
 * non-binary `manifest.json` conflicts.
 */
function configureRustSidecarsPackage(config) {
  config.mac = config.mac || {};
  if (!config.mac.sign) {
    config.mac.sign = path.join(__dirname, 'mac-sign.cjs');
  }
  return config;
}

function resolveStagedTargetDir(vendorRoot, targetId) {
  const exactDir = path.join(vendorRoot, targetId);
  const exactManifest = readManifest(exactDir);
  if (exactManifest && exactManifest.target === targetId) {
    return { dir: exactDir, manifest: exactManifest };
  }
  const currentDir = path.join(vendorRoot, 'current');
  const currentManifest = readManifest(currentDir);
  if (currentManifest && currentManifest.target === targetId) {
    return { dir: currentDir, manifest: currentManifest };
  }
  return null;
}

/**
 * Atomically stage the exact target's Rust sidecars into `<resourcesDir>/rust-sidecars/`
 * WITHOUT copying `manifest.json` into the app bundle (symmetric Mach-O paths let
 * `@electron/universal@1.5.1` merge x64 + arm64 via `lipo -create` cleanly).
 *
 * Strictly validates `required` against the active `targetId` so a Mac build
 * never masks missing Windows binaries (or vice versa).
 */
function stagePackagedRustSidecars(
  resourcesDir,
  targetId,
  {
    vendorRoot = path.resolve(__dirname, '..', 'vendor', RUST_SIDECAR_RESOURCE_DIR),
    required = process.env.LOBSTERAI_RUST_SIDECARS_REQUIRED === '1',
  } = {},
) {
  const resolved = resolveStagedTargetDir(vendorRoot, targetId);
  if (!resolved) {
    if (required) {
      throw new Error(
        `[RustPackage] LOBSTERAI_RUST_SIDECARS_REQUIRED=1 but no staged binaries for target "${targetId}" `
        + `were found under ${vendorRoot}. Run \`npm run rust:build:${targetId}\` first.`,
      );
    }
    return { present: false, target: targetId, files: [] };
  }

  const { dir: sourceDir, manifest } = resolved;
  const suffix = targetId.startsWith('win') ? '.exe' : '';
  const destDir = path.join(resourcesDir, RUST_SIDECAR_RESOURCE_DIR);
  fs.mkdirSync(destDir, { recursive: true });

  const stagedFiles = [];
  for (const base of BINARY_BASES) {
    const filename = `${base}${suffix}`;
    const meta = manifest.files[filename];
    if (!meta) {
      throw new Error(`[RustPackage] Manifest in ${sourceDir} is missing required binary entry "${filename}"`);
    }
    const srcPath = path.join(sourceDir, filename);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`[RustPackage] Missing staged binary at ${srcPath}`);
    }
    const srcStat = fs.statSync(srcPath);
    if (!srcStat.isFile() || srcStat.size <= 0) {
      throw new Error(`[RustPackage] Empty or non-file staged binary at ${srcPath}`);
    }
    if (meta.sizeBytes && srcStat.size !== meta.sizeBytes) {
      throw new Error(
        `[RustPackage] Size mismatch for ${filename}: expected ${meta.sizeBytes}, got ${srcStat.size}`,
      );
    }
    const srcSha = sha256File(srcPath);
    if (meta.sha256 && srcSha !== meta.sha256) {
      throw new Error(
        `[RustPackage] SHA-256 mismatch for ${filename}: expected ${meta.sha256}, got ${srcSha}`,
      );
    }

    const destPath = path.join(destDir, filename);
    atomicInstallExecutable(srcPath, destPath, {
      refreshMacAdHocSignature: false,
    });
    const destSha = sha256File(destPath);
    if (destSha !== srcSha) {
      throw new Error(`[RustPackage] Packaged SHA-256 mismatch after copy for ${destPath}`);
    }
    stagedFiles.push(destPath);
  }

  return { present: true, target: targetId, files: stagedFiles };
}

/**
 * Verify a combined macOS universal `.app` contains fat Mach-O binaries
 * (`x86_64` and `arm64`) under `Contents/Resources/rust-sidecars/`.
 */
function verifyUniversalPackagedRustSidecars(
  resourcesDir,
  { required = process.env.LOBSTERAI_RUST_SIDECARS_REQUIRED === '1' } = {},
) {
  const sidecarDir = path.join(resourcesDir, RUST_SIDECAR_RESOURCE_DIR);
  if (!fs.existsSync(sidecarDir)) {
    if (required) {
      throw new Error(`[RustPackage] Missing packaged universal ${sidecarDir}`);
    }
    return { present: false, target: 'mac-universal', files: [] };
  }
  const verified = [];
  for (const base of BINARY_BASES) {
    const filePath = path.join(sidecarDir, base);
    if (!fs.existsSync(filePath)) {
      throw new Error(`[RustPackage] Missing universal Rust sidecar binary: ${filePath}`);
    }
    if (process.platform === 'darwin') {
      const archs = execFileSync('/usr/bin/lipo', ['-archs', filePath], { encoding: 'utf8' })
        .trim()
        .split(/\s+/);
      if (!archs.includes('x86_64') || !archs.includes('arm64')) {
        throw new Error(
          `[RustPackage] Expected universal (x86_64 + arm64) Mach-O at ${filePath}, got: ${archs.join(', ')}`,
        );
      }
    }
    verified.push(filePath);
  }
  return { present: true, target: 'mac-universal', files: verified };
}

/**
 * Post-sign (`afterSign` / pre-notarization) verification for packaged macOS
 * Rust sidecars: checks code signature validity, Hardened Runtime flag,
 * absence of forbidden JIT / DYLD entitlements, and live IPC handshake boot.
 */
async function verifySignedMacRustSidecars(
  appPath,
  {
    requireDeveloperId = Boolean(process.env.CSC_LINK || process.env.APPLE_ID),
    runSmoke = process.platform === 'darwin',
    smokeTimeoutMs = SIGNED_MAC_SMOKE_TIMEOUT_MS,
  } = {},
) {
  const sidecarDir = path.join(appPath, 'Contents', 'Resources', RUST_SIDECAR_RESOURCE_DIR);
  if (!fs.existsSync(sidecarDir)) {
    return { present: false, files: [] };
  }
  const verified = [];
  for (const base of BINARY_BASES) {
    const filePath = path.join(sidecarDir, base);
    if (!fs.existsSync(filePath)) {
      throw new Error(`[RustSignVerify] Missing signed Rust sidecar: ${filePath}`);
    }

    if (process.platform === 'darwin') {
      const verifyArgs = ['--verify', '--strict'];
      if (requireDeveloperId) {
        verifyArgs.push(
          '-R=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
        );
      }
      verifyArgs.push(filePath);
      execFileSync('/usr/bin/codesign', verifyArgs, { stdio: 'pipe', encoding: 'utf8' });

      const details = require('child_process').spawnSync(
        '/usr/bin/codesign',
        ['--display', '--verbose=4', filePath],
        { encoding: 'utf8' },
      );
      const combined = `${details.stdout || ''}\n${details.stderr || ''}`;
      if (requireDeveloperId && !/flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/i.test(combined)) {
        throw new Error(`[RustSignVerify] Missing Hardened Runtime flag on ${filePath}`);
      }

      const entRes = require('child_process').spawnSync(
        '/usr/bin/codesign',
        ['-d', '--entitlements', ':-', filePath],
        { encoding: 'utf8' },
      );
      const entXml = `${entRes.stdout || ''}`;
      for (const forbidden of DISALLOWED_MAC_SIDECAR_ENTITLEMENTS) {
        if (entXml.includes(forbidden)) {
          throw new Error(
            `[RustSignVerify] Forbidden entitlement "${forbidden}" inherited by Rust sidecar ${filePath}`,
          );
        }
      }

      if (runSmoke) {
        await smokeVerifySidecarBinary(filePath, BINARY_ROLES[base], { timeoutMs: smokeTimeoutMs });
      }
    }
    verified.push(filePath);
  }
  return { present: true, files: verified };
}

/**
 * Ensure packaged Windows Rust sidecars (.exe) pass through win-sign.cjs so
 * inner executables are never left unsigned for security software to freeze.
 */
async function signPackagedWindowsRustSidecars(resourcesDir, signFileFn) {
  const sidecarDir = path.join(resourcesDir, RUST_SIDECAR_RESOURCE_DIR);
  if (!fs.existsSync(sidecarDir)) return [];
  const signed = [];
  for (const entry of fs.readdirSync(sidecarDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.exe')) continue;
    const filePath = path.join(sidecarDir, entry.name);
    await signFileFn(filePath);
    signed.push(filePath);
  }
  return signed;
}

module.exports = {
  DISALLOWED_MAC_SIDECAR_ENTITLEMENTS,
  MANIFEST_FILENAME,
  RUST_SIDECAR_RESOURCE_DIR,
  SIGNED_MAC_SMOKE_TIMEOUT_MS,
  configureRustSidecarsPackage,
  signPackagedWindowsRustSidecars,
  stagePackagedRustSidecars,
  verifySignedMacRustSidecars,
  verifyUniversalPackagedRustSidecars,
};
