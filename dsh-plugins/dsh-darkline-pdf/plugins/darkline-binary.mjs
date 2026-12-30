import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DARKLINE_PINNED_VERSION = '1.7.7';
const GITHUB_RELEASE_BASE = `https://github.com/anomalyco/darkline/releases/download/v${DARKLINE_PINNED_VERSION}`;

export const DARKLINE_TARGETS = Object.freeze({
  'mac-arm64': {
    target: 'mac-arm64',
    filename: `darkline-${DARKLINE_PINNED_VERSION}-darwin-arm64.tar.gz`,
    sha256: '6357a1995e10aa9a363b8d8a5f22e362dc54eddb51f8c74552c06ead2f077da7',
    size: 26_731_331,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
  'mac-x64': {
    target: 'mac-x64',
    filename: `darkline-${DARKLINE_PINNED_VERSION}-darwin-x64.tar.gz`,
    sha256: '3ef62dd0f1c944d38664f44d2934246fea3015c5669e054a4633b863a96beda3',
    size: 30_102_626,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
  'win-x64': {
    target: 'win-x64',
    filename: `darkline-${DARKLINE_PINNED_VERSION}-windows-x64.exe`,
    sha256: 'caac92fc728b2b02264b5b7aa5867695394218e384b87295605e73dc8c907cdb',
    size: 72_670_136,
    archive: 'raw',
    binaryName: 'darkline.exe',
  },
  'win-arm64': {
    target: 'win-arm64',
    filename: `darkline-${DARKLINE_PINNED_VERSION}-windows-arm64.exe`,
    sha256: '8021defe752270e2ce35d74e8b7775179991051422d068d8dd0970f410a02f8d',
    size: 59_435_448,
    archive: 'raw',
    binaryName: 'darkline.exe',
  },
  'linux-x64': {
    target: 'linux-x64',
    filename: `darkline-${DARKLINE_PINNED_VERSION}-linux-x64-musl.tar.gz`,
    sha256: 'a9d73d9ef8c5ffbb64cc8ea119ff5c699d6dcfeac53fcecb7a444253bbdd574b',
    size: 31_955_964,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
  'linux-arm64': {
    target: 'linux-arm64',
    filename: `darkline-${DARKLINE_PINNED_VERSION}-linux-arm64-musl.tar.gz`,
    sha256: 'be06fb3c8b7809bc68c674cdd15b21b1b9e5ea0d0eaab34dbe1de963eb41523b',
    size: 29_532_623,
    archive: 'tar.gz',
    binaryName: 'darkline',
  },
});

export function resolveHostDarklineTarget(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return arch === 'arm64' ? DARKLINE_TARGETS['mac-arm64'] : DARKLINE_TARGETS['mac-x64'];
  if (platform === 'win32') return arch === 'arm64' ? DARKLINE_TARGETS['win-arm64'] : DARKLINE_TARGETS['win-x64'];
  if (platform === 'linux') return arch === 'arm64' ? DARKLINE_TARGETS['linux-arm64'] : DARKLINE_TARGETS['linux-x64'];
  return null;
}

function isExecutableFile(candidate) {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolvePluginDataDir(env = process.env) {
  const base = env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh');
  return path.join(base, 'dsh-darkline-pdf');
}

export function resolveDarklineBinary(options = {}) {
  const env = options.env ?? process.env;
  const spec = resolveHostDarklineTarget(options.platform, options.arch);
  const binaryName = spec?.binaryName ?? (process.platform === 'win32' ? 'darkline.exe' : 'darkline');

  const explicit = env.DARKLINE_BIN?.trim() || env.LOBSTERAI_DARKLINE_BIN?.trim();
  if (explicit && isExecutableFile(explicit)) {
    return { binaryPath: explicit, source: 'system' };
  }

  const pluginRoot = options.pluginRoot ?? fileURLToPath(new URL('..', import.meta.url));
  const pluginBin = path.join(pluginRoot, 'bin', binaryName);
  if (isExecutableFile(pluginBin)) {
    return { binaryPath: pluginBin, source: 'bundled' };
  }

  const extraDirs = [
    ...(options.searchDirs ?? []),
    ...(env.DARKLINE_SEARCH_DIRS ? env.DARKLINE_SEARCH_DIRS.split(path.delimiter) : []),
    ...(env.LOBSTERAI_DARKLINE_SEARCH_DIRS ? env.LOBSTERAI_DARKLINE_SEARCH_DIRS.split(path.delimiter) : []),
  ];
  for (const dir of extraDirs) {
    if (!dir?.trim()) continue;
    const candidate = path.join(dir.trim(), binaryName);
    if (isExecutableFile(candidate)) {
      const source = candidate.includes('vendor') ? 'vendor' : 'bundled';
      return { binaryPath: candidate, source };
    }
  }

  const dataDir = options.dataDir ?? resolvePluginDataDir(env);
  const userInstalled = path.join(dataDir, 'bin', `v${DARKLINE_PINNED_VERSION}`, binaryName);
  if (isExecutableFile(userInstalled)) {
    return { binaryPath: userInstalled, source: 'userData' };
  }

  const pathVar = env.PATH || '';
  for (const dir of pathVar.split(path.delimiter)) {
    if (!dir.trim()) continue;
    const candidate = path.join(dir, binaryName);
    if (isExecutableFile(candidate)) {
      return { binaryPath: candidate, source: 'system' };
    }
  }

  return null;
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

function downloadFile(url, destPath, redirectsLeft = 6, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https:') ? https : http;
    const req = client.get(url, {
      headers: { 'User-Agent': `dsh-darkline-pdf/${DARKLINE_PINNED_VERSION}` },
    }, res => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error(`Too many redirects downloading ${url}`));
          return;
        }
        downloadFile(
          new URL(res.headers.location, url).toString(),
          destPath,
          redirectsLeft - 1,
          timeoutMs,
        ).then(resolve, reject);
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
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Timed out downloading ${url}`)));
    req.on('error', reject);
  });
}

function findBinaryRecursive(dir, binaryName) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name === binaryName) return full;
    if (entry.isDirectory()) {
      const nested = findBinaryRecursive(full, binaryName);
      if (nested) return nested;
    }
  }
  return null;
}

function normalizeHttpUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeDarklineTargetKey(rawKey) {
  if (typeof rawKey !== 'string') return null;
  const token = rawKey.trim().toLowerCase();
  if (!token) return null;
  if (token === 'mac-arm64' || token === 'darwin-arm64') return 'mac-arm64';
  if (token === 'mac-x64' || token === 'darwin-x64') return 'mac-x64';
  if (token === 'win-x64' || token === 'win32-x64' || token === 'windows-x64') return 'win-x64';
  if (token === 'win-arm64' || token === 'win32-arm64' || token === 'windows-arm64') return 'win-arm64';
  if (token === 'linux-x64' || token === 'linux-x64-musl') return 'linux-x64';
  if (token === 'linux-arm64' || token === 'linux-arm64-musl') return 'linux-arm64';
  return null;
}

function resolveTargetUrlFromMap(urlMap, target) {
  if (!urlMap || typeof urlMap !== 'object' || Array.isArray(urlMap)) return null;
  for (const [key, value] of Object.entries(urlMap)) {
    if (normalizeDarklineTargetKey(key) !== target) continue;
    const valid = normalizeHttpUrl(value);
    if (valid) return valid;
  }
  return null;
}

function parseEnvMirrorMap(rawJson) {
  if (typeof rawJson !== 'string' || !rawJson.trim()) return null;
  try {
    const parsed = JSON.parse(rawJson);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Returns an ordered, deduplicated list of HTTP(S) download URLs for the given
 * Darkline target, preferring domestic/custom mirrors before falling back to
 * GitHub Releases. Every downloaded artifact is SHA-256 verified against the
 * pinned checksum regardless of source.
 */
export function resolveDarklineDownloadUrls(spec, options = {}) {
  const env = options.env ?? process.env;
  const candidates = [];
  const seen = new Set();

  const pushUrl = (raw) => {
    const valid = normalizeHttpUrl(raw);
    if (!valid || seen.has(valid)) return;
    seen.add(valid);
    candidates.push(valid);
  };

  const pushBaseDir = (rawBase) => {
    const validBase = normalizeHttpUrl(rawBase);
    if (!validBase) return;
    pushUrl(`${validBase.replace(/\/+$/, '')}/${spec.filename}`);
  };

  // 1. Per-call exact URL or per-target mirror map (e.g. Overmind NOS URLs).
  pushUrl(options.downloadUrl);
  pushUrl(resolveTargetUrlFromMap(options.binaryUrls, spec.target));
  pushBaseDir(options.baseUrl);

  // 2. Explicit single-target env override.
  pushUrl(env.DARKLINE_CLI_URL);
  pushUrl(env.LOBSTERAI_DARKLINE_CLI_URL);

  // 3. Per-target JSON map env override (supports NOS object URLs with prefixes).
  const envMirrorMap = parseEnvMirrorMap(env.DARKLINE_MIRROR_URLS_JSON)
    ?? parseEnvMirrorMap(env.LOBSTERAI_DARKLINE_MIRROR_URLS_JSON);
  pushUrl(resolveTargetUrlFromMap(envMirrorMap, spec.target));

  // 4. Mirror directory base URL env overrides.
  pushBaseDir(env.DARKLINE_BASE_URL);
  pushBaseDir(env.LOBSTERAI_DARKLINE_BASE_URL);

  // 5. Additional explicit fallback URLs if provided.
  if (Array.isArray(options.fallbackUrls)) {
    for (const url of options.fallbackUrls) pushUrl(url);
  }

  // 6. Upstream GitHub Release fallback.
  pushUrl(`${GITHUB_RELEASE_BASE}/${spec.filename}`);

  return candidates;
}

export function resolveDarklineDownloadUrl(spec, env = process.env) {
  return resolveDarklineDownloadUrls(spec, { env })[0];
}

export async function installDarklineBinary(options = {}) {
  const env = options.env ?? process.env;
  const spec = resolveHostDarklineTarget(options.platform, options.arch);
  if (!spec) {
    throw new Error(`Unsupported platform for Darkline PDF engine: ${options.platform ?? process.platform}-${options.arch ?? process.arch}`);
  }

  const dataDir = options.dataDir ?? resolvePluginDataDir(env);
  const installDir = path.join(dataDir, 'bin', `v${DARKLINE_PINNED_VERSION}`);
  const binaryPath = path.join(installDir, spec.binaryName);
  if (isExecutableFile(binaryPath)) {
    return { binaryPath, source: 'userData' };
  }

  fs.mkdirSync(installDir, { recursive: true });
  const candidateUrls = resolveDarklineDownloadUrls(spec, options);
  const downloader = options.downloadFile ?? downloadFile;
  const expectedSha = typeof options.expectedSha256 === 'string' && options.expectedSha256.trim()
    ? options.expectedSha256.trim().toLowerCase()
    : spec.sha256;
  const attemptTimeoutMs = typeof options.downloadTimeoutMs === 'number' && options.downloadTimeoutMs > 0
    ? options.downloadTimeoutMs
    : (candidateUrls.length > 1 ? 60_000 : 120_000);

  const attemptErrors = [];

  for (let i = 0; i < candidateUrls.length; i += 1) {
    const url = candidateUrls[i];
    const tempDownload = path.join(installDir, `${spec.filename}.${Date.now()}-${i}.part`);
    try {
      await downloader(url, tempDownload, 6, attemptTimeoutMs);
      const actualSha = await sha256File(tempDownload);
      if (actualSha !== expectedSha) {
        throw new Error(`SHA-256 verification failed for ${spec.filename} (expected ${expectedSha}, got ${actualSha})`);
      }
      if (spec.archive === 'raw') {
        fs.renameSync(tempDownload, binaryPath);
      } else {
        const extractDir = path.join(installDir, `.extract-${Date.now()}-${i}`);
        fs.mkdirSync(extractDir, { recursive: true });
        try {
          execFileSync('tar', ['-xzf', tempDownload, '-C', extractDir], { stdio: 'ignore' });
          const extracted = findBinaryRecursive(extractDir, spec.binaryName);
          if (!extracted) throw new Error(`Archive ${spec.filename} did not contain ${spec.binaryName}`);
          fs.copyFileSync(extracted, binaryPath);
        } finally {
          fs.rmSync(extractDir, { recursive: true, force: true });
          fs.rmSync(tempDownload, { force: true });
        }
      }
      if (process.platform !== 'win32') fs.chmodSync(binaryPath, 0o755);
      return { binaryPath, source: 'userData', downloadedFrom: url };
    } catch (error) {
      fs.rmSync(tempDownload, { force: true });
      const host = (() => {
        try { return new URL(url).host; } catch { return url; }
      })();
      const message = error instanceof Error ? error.message : String(error);
      attemptErrors.push(`${host}: ${message}`);
    }
  }

  throw new Error(
    `Failed to download Darkline v${DARKLINE_PINNED_VERSION} (${spec.target}) from ${candidateUrls.length} source(s): ${attemptErrors.join(' | ')}`,
  );
}
