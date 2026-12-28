'use strict';

// Downloads and SHA-256 verifies the pinned Darkline v1.7.7 CLI binary into
// vendor/darkline/<target>/ so development and packaging share one deterministic
// native PDF engine. Supports LOBSTERAI_DARKLINE_CLI_URL (exact asset URL) and
// LOBSTERAI_DARKLINE_BASE_URL (mirror directory) for domestic/private CDNs.

const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const DARKLINE_VERSION = '1.7.7';
const GITHUB_RELEASE_BASE = `https://github.com/anomalyco/darkline/releases/download/v${DARKLINE_VERSION}`;

const TARGETS = {
  'mac-arm64': {
    filename: `darkline-${DARKLINE_VERSION}-darwin-arm64.tar.gz`,
    sha256: '6357a1995e10aa9a363b8d8a5f22e362dc54eddb51f8c74552c06ead2f077da7',
    size: 26731331,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
  'mac-x64': {
    filename: `darkline-${DARKLINE_VERSION}-darwin-x64.tar.gz`,
    sha256: '3ef62dd0f1c944d38664f44d2934246fea3015c5669e054a4633b863a96beda3',
    size: 30102626,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
  'win-x64': {
    filename: `darkline-${DARKLINE_VERSION}-windows-x64.exe`,
    sha256: 'caac92fc728b2b02264b5b7aa5867695394218e384b87295605e73dc8c907cdb',
    size: 72670136,
    archive: 'raw',
    binaryName: 'darkline.exe',
  },
  'win-arm64': {
    filename: `darkline-${DARKLINE_VERSION}-windows-arm64.exe`,
    sha256: '8021defe752270e2ce35d74e8b7775179991051422d068d8dd0970f410a02f8d',
    size: 59435448,
    archive: 'raw',
    binaryName: 'darkline.exe',
  },
  'linux-x64': {
    filename: `darkline-${DARKLINE_VERSION}-linux-x64-musl.tar.gz`,
    sha256: 'a9d73d9ef8c5ffbb64cc8ea119ff5c699d6dcfeac53fcecb7a444253bbdd574b',
    size: 31955964,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
  'linux-arm64': {
    filename: `darkline-${DARKLINE_VERSION}-linux-arm64-musl.tar.gz`,
    sha256: 'be06fb3c8b7809bc68c674cdd15b21b1b9e5ea0d0eaab34dbe1de963eb41523b',
    size: 29532623,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
};

function hostTarget() {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  }
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? 'win-arm64' : 'win-x64';
  }
  if (process.platform === 'linux') {
    return process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64';
  }
  throw new Error(`[DarklineSetup] Unsupported host platform: ${process.platform}-${process.arch}`);
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function downloadFile(url, destPath, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    const req = client.get(url, {
      headers: { 'User-Agent': `LobsterAI-DarklineSetup/${DARKLINE_VERSION}` },
    }, res => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error(`Too many redirects downloading ${url}`));
          return;
        }
        const nextUrl = new URL(res.headers.location, url).toString();
        downloadFile(nextUrl, destPath, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      if (status !== 200) {
        res.resume();
        reject(new Error(`HTTP ${status} downloading ${url}`));
        return;
      }
      const out = fs.createWriteStream(destPath);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
      res.on('error', reject);
    });
    req.setTimeout(120_000, () => {
      req.destroy(new Error(`Timed out downloading ${url}`));
    });
    req.on('error', reject);
  });
}

function resolveDownloadUrl(spec) {
  const exactUrl = (process.env.LOBSTERAI_DARKLINE_CLI_URL || '').trim();
  if (exactUrl) return exactUrl;
  const baseUrl = (process.env.LOBSTERAI_DARKLINE_BASE_URL || '').trim().replace(/\/+$/, '');
  if (baseUrl) return `${baseUrl}/${spec.filename}`;
  return `${GITHUB_RELEASE_BASE}/${spec.filename}`;
}

function findBinaryRecursive(dir, binaryName) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === binaryName) return full;
    if (entry.isDirectory()) {
      const nested = findBinaryRecursive(full, binaryName);
      if (nested) return nested;
    }
  }
  return null;
}

async function setupDarkline(targetArg) {
  const target = targetArg || hostTarget();
  const spec = TARGETS[target];
  if (!spec) {
    throw new Error(`[DarklineSetup] Unknown target "${target}". Valid targets: ${Object.keys(TARGETS).join(', ')}`);
  }

  const rootDir = path.resolve(__dirname, '..');
  const vendorRoot = path.join(rootDir, 'vendor', 'darkline');
  const targetDir = path.join(vendorRoot, target);
  const currentDir = path.join(vendorRoot, 'current');
  const markerPath = path.join(targetDir, '.darkline-manifest.json');
  const binaryPath = path.join(targetDir, spec.binaryName);

  const force = process.env.DARKLINE_FORCE_DOWNLOAD === '1' || process.argv.includes('--force');

  if (!force && fs.existsSync(binaryPath) && fs.existsSync(markerPath)) {
    try {
      const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
      if (marker.version === DARKLINE_VERSION && marker.sha256 === spec.sha256) {
        syncCurrent(targetDir, currentDir, spec.binaryName);
        console.log(`[DarklineSetup] Reusing verified Darkline v${DARKLINE_VERSION} (${target}) at ${binaryPath}`);
        return binaryPath;
      }
    } catch {
      // Re-download below if marker is corrupted.
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });
  const tempDownload = path.join(targetDir, `${spec.filename}.part`);
  const url = resolveDownloadUrl(spec);
  console.log(`[DarklineSetup] Downloading Darkline v${DARKLINE_VERSION} (${target}) from ${url} ...`);
  await downloadFile(url, tempDownload);

  const actualSha = await sha256File(tempDownload);
  if (actualSha !== spec.sha256) {
    fs.rmSync(tempDownload, { force: true });
    throw new Error(
      `[DarklineSetup] SHA-256 mismatch for ${spec.filename}: expected ${spec.sha256}, got ${actualSha}`,
    );
  }

  if (spec.archive === 'raw') {
    fs.renameSync(tempDownload, binaryPath);
  } else {
    const extractDir = path.join(targetDir, '.extract');
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    try {
      execFileSync('tar', ['-xzf', tempDownload, '-C', extractDir], { stdio: 'inherit' });
      const extractedBin = findBinaryRecursive(extractDir, spec.binaryName);
      if (!extractedBin) {
        throw new Error(`[DarklineSetup] Archive ${spec.filename} did not contain ${spec.binaryName}`);
      }
      fs.copyFileSync(extractedBin, binaryPath);
    } finally {
      fs.rmSync(extractDir, { recursive: true, force: true });
      fs.rmSync(tempDownload, { force: true });
    }
  }

  if (process.platform !== 'win32') {
    fs.chmodSync(binaryPath, 0o755);
  }

  fs.writeFileSync(
    markerPath,
    JSON.stringify({
      version: DARKLINE_VERSION,
      target,
      filename: spec.filename,
      sha256: spec.sha256,
      license: 'MIT OR Apache-2.0',
      source: 'https://github.com/anomalyco/darkline',
    }, null, 2) + '\n',
    'utf8',
  );

  syncCurrent(targetDir, currentDir, spec.binaryName);
  console.log(`[DarklineSetup] Installed Darkline v${DARKLINE_VERSION} (${target}) -> ${binaryPath}`);
  return binaryPath;
}

function syncCurrent(targetDir, currentDir, binaryName) {
  fs.mkdirSync(currentDir, { recursive: true });
  const srcBin = path.join(targetDir, binaryName);
  const dstBin = path.join(currentDir, binaryName);
  fs.copyFileSync(srcBin, dstBin);
  if (process.platform !== 'win32') {
    fs.chmodSync(dstBin, 0o755);
  }
  const srcManifest = path.join(targetDir, '.darkline-manifest.json');
  const dstManifest = path.join(currentDir, '.darkline-manifest.json');
  if (fs.existsSync(srcManifest)) {
    fs.copyFileSync(srcManifest, dstManifest);
  }
}

if (require.main === module) {
  const targetArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
  setupDarkline(targetArg).catch(err => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}

module.exports = {
  DARKLINE_VERSION,
  TARGETS,
  hostTarget,
  setupDarkline,
};
