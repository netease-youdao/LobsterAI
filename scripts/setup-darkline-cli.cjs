'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const PROJECT_ROOT = path.join(__dirname, '..');
const DARKLINE_VERSION = process.env.DARKLINE_VERSION || '1.5.2';
const OUTPUT_ROOT = path.join(PROJECT_ROOT, 'resources', 'darkline');
const GITHUB_RELEASE_ROOT = `https://github.com/anomalyco/darkline/releases/download/v${DARKLINE_VERSION}`;
const TARGETS = {
  'mac-arm64': { asset: `darkline-${DARKLINE_VERSION}-darwin-arm64.tar.gz`, platform: 'darwin' },
  'mac-x64': { asset: `darkline-${DARKLINE_VERSION}-darwin-x64.tar.gz`, platform: 'darwin' },
  'win-arm64': { asset: `darkline-${DARKLINE_VERSION}-windows-arm64.exe`, platform: 'win32' },
  'win-x64': { asset: `darkline-${DARKLINE_VERSION}-windows-x64.exe`, platform: 'win32' },
  'linux-arm64': { asset: `darkline-${DARKLINE_VERSION}-linux-arm64.tar.gz`, platform: 'linux' },
  'linux-x64': { asset: `darkline-${DARKLINE_VERSION}-linux-x64.tar.gz`, platform: 'linux' },
};

function hostTarget() {
  if (process.platform === 'darwin') return `mac-${process.arch}`;
  if (process.platform === 'win32') return `win-${process.arch}`;
  if (process.platform === 'linux') return `linux-${process.arch}`;
  return undefined;
}

function requestedTargets() {
  const value = process.env.DARKLINE_CLI_TARGETS || hostTarget();
  return value ? value.split(',').map(target => target.trim()).filter(Boolean) : [];
}

function pruneUnrequestedTargets(targets) {
  const requested = new Set(targets);
  for (const target of Object.keys(TARGETS)) {
    if (requested.has(target)) continue;
    fs.rmSync(path.join(OUTPUT_ROOT, target), { recursive: true, force: true });
  }
}

async function download(url) {
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Darkline download failed with HTTP ${response.status}: ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

function verifyChecksum(bytes, expected, label) {
  const actual = crypto.createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) {
    throw new Error(`Darkline checksum mismatch for ${label}: expected ${expected}, got ${actual}`);
  }
}

function findChecksum(checksums, asset) {
  const line = checksums
    .split(/\r?\n/)
    .find(entry => entry.trim().endsWith(`  ${asset}`) || entry.trim().endsWith(` *${asset}`));
  return line ? line.trim().split(/\s+/)[0] : undefined;
}

function extractTarball(archivePath, targetDirectory) {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-darkline-'));
  try {
    execFileSync('tar', ['-xzf', archivePath, '-C', temporaryDirectory], { stdio: 'inherit' });
    const binary = path.join(temporaryDirectory, 'darkline');
    if (!fs.existsSync(binary)) throw new Error(`Darkline archive did not contain a darkline binary: ${archivePath}`);
    fs.mkdirSync(targetDirectory, { recursive: true });
    fs.copyFileSync(binary, path.join(targetDirectory, 'darkline'));
    fs.chmodSync(path.join(targetDirectory, 'darkline'), 0o755);
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

async function installTarget(target, getChecksums) {
  const metadata = TARGETS[target];
  if (!Object.hasOwn(TARGETS, target)) throw new Error(`Unsupported Darkline target: ${target}`);
  const targetDirectory = path.join(OUTPUT_ROOT, target);
  const executableName = metadata.platform === 'win32' ? 'darkline.exe' : 'darkline';
  const executablePath = path.join(targetDirectory, executableName);
  const versionPath = path.join(targetDirectory, 'version.json');
  try {
    const version = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
    const file = fs.statSync(executablePath);
    const expected = metadata.platform === 'win32' ? version.sha256 : version.executableSha256;
    if (version.version === DARKLINE_VERSION && version.target === target && file.isFile() && file.size > 0
      && (!expected || crypto.createHash('sha256').update(fs.readFileSync(executablePath)).digest('hex') === expected)) {
      if (metadata.platform !== 'win32' && process.platform !== 'win32') fs.chmodSync(executablePath, 0o755);
      console.log(`[Darkline] Reusing ${target} CLI ${DARKLINE_VERSION}`);
      return;
    }
  } catch {
    // A missing or malformed install is repaired below.
  }
  const checksum = findChecksum(await getChecksums(), metadata.asset);
  if (!checksum) throw new Error(`No checksum found for Darkline asset ${metadata.asset}`);
  const bytes = await download(`${GITHUB_RELEASE_ROOT}/${metadata.asset}`);
  verifyChecksum(bytes, checksum, metadata.asset);

  fs.rmSync(targetDirectory, { recursive: true, force: true });
  fs.mkdirSync(targetDirectory, { recursive: true });
  const archivePath = path.join(targetDirectory, metadata.asset);
  fs.writeFileSync(archivePath, bytes);
  if (metadata.platform === 'win32') {
    fs.renameSync(archivePath, path.join(targetDirectory, 'darkline.exe'));
  } else {
    extractTarball(archivePath, targetDirectory);
    fs.rmSync(archivePath, { force: true });
  }
  fs.writeFileSync(path.join(targetDirectory, 'version.json'), JSON.stringify({
    version: DARKLINE_VERSION,
    target,
    asset: metadata.asset,
    sha256: checksum,
    executableSha256: crypto.createHash('sha256').update(fs.readFileSync(executablePath)).digest('hex'),
  }, null, 2) + '\n');
  console.log(`[Darkline] Installed ${target} CLI ${DARKLINE_VERSION}`);
}

async function main() {
  if (process.env.DARKLINE_SKIP_CLI === '1') {
    console.log('[Darkline] CLI setup skipped by DARKLINE_SKIP_CLI=1');
    return;
  }
  const targets = requestedTargets();
  if (targets.length === 0) throw new Error('Darkline CLI has no release target for this platform and architecture');
  let checksums;
  const getChecksums = async () => {
    checksums ??= (await download(`${GITHUB_RELEASE_ROOT}/SHA256SUMS`)).toString('utf8');
    return checksums;
  };
  for (const target of targets) await installTarget(target, getChecksums);
  pruneUnrequestedTargets(targets);
}

main().catch(error => {
  console.error(`[Darkline] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
