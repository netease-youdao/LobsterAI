import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  listRustBinaryCandidates,
  resolveRustSidecarBinary,
  RUST_SIDECAR_RESOURCE_DIR,
  RustSidecarBinaryName,
  RustSidecarEnvVar,
} from '../src/main/libs/rustBridge';

const require = createRequire(import.meta.url);
const {
  BINARY_BASES,
  BINARY_ROLES,
  atomicInstallExecutable,
  smokeVerifySidecarBinary,
} = require('../scripts/build-rust-sidecars.cjs');
const {
  configureRustSidecarsPackage,
  MANIFEST_FILENAME,
  SIGNED_MAC_SMOKE_TIMEOUT_MS,
  signPackagedWindowsRustSidecars,
  stagePackagedRustSidecars,
  verifyUniversalPackagedRustSidecars,
} = require('../scripts/rust-sidecar-package.cjs');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-rust-pkg-'));
  tempDirs.push(dir);
  return dir;
}

function stageAllTargetFixtures(dir: string, target: string, tag: string): Record<string, string> {
  fs.mkdirSync(dir, { recursive: true });
  const suffix = target.startsWith('win') ? '.exe' : '';
  const files: Record<string, { sha256: string; sizeBytes: number }> = {};
  const written: Record<string, string> = {};
  for (const base of BINARY_BASES) {
    const filename = `${base}${suffix}`;
    const content = `${tag}:${filename}`;
    const filePath = path.join(dir, filename);
    fs.writeFileSync(filePath, content, { mode: 0o755 });
    files[filename] = {
      sha256: crypto.createHash('sha256').update(content).digest('hex'),
      sizeBytes: Buffer.byteLength(content),
    };
    written[filename] = filePath;
  }
  fs.writeFileSync(
    path.join(dir, MANIFEST_FILENAME),
    JSON.stringify({ schemaVersion: 1, target, files }),
  );
  return written;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Rust sidecar packaging, universal symmetry, atomic install & signing contracts', () => {
  test('stages exact target binaries cleanly without manifest.json inside app Resources', () => {
    const root = makeTempDir();
    const vendorRoot = path.join(root, 'vendor', RUST_SIDECAR_RESOURCE_DIR);
    stageAllTargetFixtures(path.join(vendorRoot, 'mac-arm64'), 'mac-arm64', 'ARM64');
    stageAllTargetFixtures(path.join(vendorRoot, 'mac-x64'), 'mac-x64', 'X64');
    stageAllTargetFixtures(path.join(vendorRoot, 'win-x64'), 'win-x64', 'WIN64');

    // Dual macOS arches present simultaneously: each build picks ONLY its exact target.
    const x64Resources = path.join(root, 'out-x64-resources');
    const x64Res = stagePackagedRustSidecars(x64Resources, 'mac-x64', { vendorRoot, required: true });
    expect(x64Res.present).toBe(true);
    expect(x64Res.target).toBe('mac-x64');
    expect(x64Res.files).toHaveLength(BINARY_BASES.length);
    expect(fs.readFileSync(path.join(x64Resources, RUST_SIDECAR_RESOURCE_DIR, 'lobster-remote-net'), 'utf8'))
      .toBe('X64:lobster-remote-net');
    // Crucial for @electron/universal@1.5.1: no differing plain manifest.json inside Resources/rust-sidecars/.
    expect(fs.existsSync(path.join(x64Resources, RUST_SIDECAR_RESOURCE_DIR, MANIFEST_FILENAME))).toBe(false);

    const armResources = path.join(root, 'out-arm64-resources');
    const armRes = stagePackagedRustSidecars(armResources, 'mac-arm64', { vendorRoot, required: true });
    expect(armRes.present).toBe(true);
    expect(fs.readFileSync(path.join(armResources, RUST_SIDECAR_RESOURCE_DIR, 'lobster-remote-net'), 'utf8'))
      .toBe('ARM64:lobster-remote-net');

    // Tampered staged binary fails SHA-256 verification before copying into package.
    fs.writeFileSync(path.join(vendorRoot, 'mac-arm64', 'lobster-file-snapshot'), 'tampered');
    expect(() =>
      stagePackagedRustSidecars(path.join(root, 'tampered-out'), 'mac-arm64', { vendorRoot, required: true }),
    ).toThrow(/mismatch/i);
  });

  test('enforces LOBSTERAI_RUST_SIDECARS_REQUIRED strictly per active target (Mac artifacts never satisfy Win)', () => {
    const root = makeTempDir();
    const vendorRoot = path.join(root, 'vendor', RUST_SIDECAR_RESOURCE_DIR);
    stageAllTargetFixtures(path.join(vendorRoot, 'mac-arm64'), 'mac-arm64', 'ARM64');

    const winResources = path.join(root, 'win-resources');
    expect(stagePackagedRustSidecars(winResources, 'win-x64', { vendorRoot, required: false }).present).toBe(false);
    expect(() =>
      stagePackagedRustSidecars(winResources, 'win-x64', { vendorRoot, required: true }),
    ).toThrow(/win-x64/);

    expect(() =>
      stagePackagedRustSidecars(path.join(root, 'x64-resources'), 'mac-x64', { vendorRoot, required: true }),
    ).toThrow(/mac-x64/);
  });

  test('wires macOS minimal-entitlements custom signing script in electron-builder config', () => {
    const config: Record<string, any> = { mac: {}, win: {} };
    configureRustSidecarsPackage(config);
    expect(config.mac.sign).toMatch(/scripts[/\\]mac-sign\.cjs$/);
    // Cold Gatekeeper scanning on freshly signed macOS bundles regularly exceeds 5s; afterSign smoke must allow >= 30s.
    expect(SIGNED_MAC_SMOKE_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });

  test('signs packaged Windows .exe sidecars through win-sign hook', async () => {
    const root = makeTempDir();
    const vendorRoot = path.join(root, 'vendor', RUST_SIDECAR_RESOURCE_DIR);
    stageAllTargetFixtures(path.join(vendorRoot, 'win-x64'), 'win-x64', 'MZ-fake-pe');

    const resourcesDir = path.join(root, 'win-resources');
    stagePackagedRustSidecars(resourcesDir, 'win-x64', { vendorRoot, required: true });

    const signFile = vi.fn(async () => true);
    const signed = await signPackagedWindowsRustSidecars(resourcesDir, signFile);
    expect(signed).toHaveLength(BINARY_BASES.length);
    for (const filePath of signed) {
      expect(signFile).toHaveBeenCalledWith(filePath);
    }
  });

  test('atomicInstallExecutable allocates a fresh inode on overwrite and passes real handshake smoke check', async () => {
    const builtSnap = resolveRustSidecarBinary(RustSidecarBinaryName.FileSnapshot, {
      projectRoot: PROJECT_ROOT,
    });
    expect(builtSnap, 'Expected built lobster-file-snapshot binary').toBeTruthy();

    const dir = makeTempDir();
    const dest = path.join(dir, process.platform === 'win32' ? 'lobster-file-snapshot.exe' : 'lobster-file-snapshot');

    atomicInstallExecutable(builtSnap!, dest, { refreshMacAdHocSignature: process.platform === 'darwin' });
    const firstInode = fs.statSync(dest).ino;
    await smokeVerifySidecarBinary(dest, BINARY_ROLES['lobster-file-snapshot']);

    // Overwriting an already-executed binary must allocate a brand-new inode (prevents macOS XNU SIGKILL).
    atomicInstallExecutable(builtSnap!, dest, { refreshMacAdHocSignature: process.platform === 'darwin' });
    const secondInode = fs.statSync(dest).ino;
    if (process.platform !== 'win32') {
      expect(secondInode).not.toBe(firstInode);
    }
    await smokeVerifySidecarBinary(dest, BINARY_ROLES['lobster-file-snapshot']);
    fs.unlinkSync(dest);
  });

  test('a rejected smoke handshake releases the executable before the caller removes it', async () => {
    const builtSnap = resolveRustSidecarBinary(RustSidecarBinaryName.FileSnapshot, { projectRoot: PROJECT_ROOT });
    expect(builtSnap).toBeTruthy();
    const dest = path.join(makeTempDir(), path.basename(builtSnap!));
    atomicInstallExecutable(builtSnap!, dest, { refreshMacAdHocSignature: process.platform === 'darwin' });
    await expect(smokeVerifySidecarBinary(dest, BINARY_ROLES[RustSidecarBinaryName.RemoteNet]))
      .rejects.toThrow(/handshake mismatch/);
    fs.unlinkSync(dest);
  });

  test('verifyUniversalPackagedRustSidecars fails when required universal binaries are missing', () => {
    const root = makeTempDir();
    expect(verifyUniversalPackagedRustSidecars(root, { required: false }).present).toBe(false);
    expect(() => verifyUniversalPackagedRustSidecars(root, { required: true })).toThrow(/universal/i);
  });

  test('prioritizes packaged resourcesPath and locks down binary resolution when isPackaged=true', () => {
    const root = makeTempDir();
    const resourcesDir = path.join(root, 'resources');
    const exeName = process.platform === 'win32' ? 'lobster-file-snapshot.exe' : 'lobster-file-snapshot';
    const packagedDir = path.join(resourcesDir, RUST_SIDECAR_RESOURCE_DIR);
    fs.mkdirSync(packagedDir, { recursive: true });
    const packagedExe = path.join(packagedDir, exeName);
    fs.writeFileSync(packagedExe, 'packaged-bin', { mode: 0o755 });

    const candidates = listRustBinaryCandidates(RustSidecarBinaryName.FileSnapshot, {
      resourcesPath: resourcesDir,
      projectRoot: root,
      isPackaged: true,
      env: { [RustSidecarEnvVar.FileSnapshotBinary]: '/tmp/should-be-ignored' },
    });
    expect(candidates).toEqual([packagedExe]);
    expect(
      resolveRustSidecarBinary(RustSidecarBinaryName.FileSnapshot, {
        resourcesPath: resourcesDir,
        projectRoot: root,
        isPackaged: true,
      }),
    ).toBe(packagedExe);
  });

  test('resolves staged vendor binary when bundled into dist-electron/main.js in dev mode', () => {
    const root = makeTempDir();
    const exeName = process.platform === 'win32' ? 'lobster-companion-native.exe' : 'lobster-companion-native';
    const targetId = process.platform === 'darwin'
      ? (process.arch === 'x64' ? 'mac-x64' : 'mac-arm64')
      : process.platform === 'win32'
        ? 'win-x64'
        : 'linux-x64';
    const stagedDir = path.join(root, 'vendor', RUST_SIDECAR_RESOURCE_DIR, targetId);
    fs.mkdirSync(stagedDir, { recursive: true });
    const stagedExe = path.join(stagedDir, exeName);
    fs.writeFileSync(stagedExe, 'dev-staged-bin', { mode: 0o755 });
    const bundledDistDir = path.join(root, 'dist-electron');
    fs.mkdirSync(bundledDistDir, { recursive: true });

    expect(
      resolveRustSidecarBinary(RustSidecarBinaryName.CompanionNative, {
        moduleDir: bundledDistDir,
        cwd: os.tmpdir(),
        resourcesPath: path.join(root, 'nonexistent-resources'),
        isPackaged: false,
      }),
    ).toBe(stagedExe);
  });
});
