import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import { DSH_CHANNELS_BUNDLE_NAME, DSH_HOST_BUNDLE_NAME } from '../../../shared/dshEngine/hostConstants';
import { OpenClawEngineErrorCode } from '../../../shared/openclawEngine/constants';
import { removeTreeNoFollowSync } from '../removeTreeNoFollow';
import { assertProfileDirectory } from './dshProfileFiles';
import { checkBundle, DshStartupError } from './dshStartupChecks';

export const BundleDirectory = {
  Root: 'dsh-bundles',
  Host: 'lobsterai-host',
  Channels: 'lobsterai-channels',
} as const;

// A stable path keeps file: dependencies and plugin rollback snapshots valid
// across upgrades. Only the private working copy is reachable via a junction.
export function managedBundlePaths(dshHomeDir: string) {
  const root = path.join(dshHomeDir, 'managed-bundles');
  return {
    root,
    host: path.join(root, BundleDirectory.Host),
    channels: path.join(root, BundleDirectory.Channels),
  };
}

// Include transitive imports, so a leftover manifest cannot mask a partial deletion.
function* sourceFiles(source: string, relative = ''): Generator<string> {
  for (const entry of fs.readdirSync(path.join(source, relative), { withFileTypes: true })) {
    const file = path.join(relative, entry.name);
    if (entry.isDirectory()) {
      yield* sourceFiles(source, file);
    } else if (entry.isFile()) {
      if (!/\.(test|spec)\./.test(entry.name)) yield file;
    } else {
      throw new Error('Unexpected built-in bundle entry');
    }
  }
}

type SourceResult = PromiseSettledResult<Map<string, Buffer>>;
export interface ManagedBundleSources {
  host: SourceResult;
  channels?: SourceResult;
}

type DevBundleCache = Map<string, { mtimeMs: number; bytes: Buffer }>;

// Optional build output from scripts/dsh-dev-bundles.cjs. The checkout
// determines every path we publish, including additions and deletions.
async function readDevBundles(runtime: string): Promise<DevBundleCache | undefined> {
  try {
    const file = await fs.promises.readFile(path.join(runtime, 'lib', 'lobsterai-bundles.zst'));
    const payload = file.subarray(32);
    if (!createHash('sha256').update(payload).digest().equals(file.subarray(0, 32))) return;
    const data = zstdDecompressSync(payload, { maxOutputLength: 16 * 1024 * 1024 });
    const end = data.indexOf(10);
    if (end < 0) return;
    const cache: DevBundleCache = new Map();
    let offset = end + 1;
    for (const [key, mtimeMs, size] of JSON.parse(data.toString('utf8', 0, end))) {
      if (!Number.isSafeInteger(size) || size < 0 || size > data.length - offset || cache.has(key)) return;
      cache.set(key, { mtimeMs, bytes: data.subarray(offset, offset + size) });
      offset += size;
    }
    if (offset === data.length) return cache;
  } catch {
    // Old runtime, damaged cache or incompatible decompressor: use live files.
  }
}

// First opens of loose installation files can take tens of milliseconds on Windows.
// Limit reads per bundle and preserve enumeration order for staging and verification.
async function readLooseSource(source: string, bundle: string, cache?: DevBundleCache): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const names = [...sourceFiles(source)];
  const useCache = cache && path.basename(source) === bundle && fs.lstatSync(source).isDirectory()
    && fs.lstatSync(path.dirname(source)).isDirectory();
  async function read(name: string) {
    const file = path.join(source, name);
    const row = useCache && cache.get(path.join(bundle, name));
    if (row) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile()) throw new Error('Unexpected built-in bundle entry');
      if (stat.size === row.bytes.length && stat.mtimeMs === row.mtimeMs) return row.bytes;
    }
    return fs.promises.readFile(file);
  }
  const batchSize = 8;
  for (let start = 0; start < names.length; start += batchSize) {
    const batch = names.slice(start, start + batchSize);
    const reads = await Promise.allSettled(batch.map(read));
    reads.forEach((result, i) => {
      if (result.status === 'rejected') throw result.reason;
      files.set(batch[i], result.value);
    });
  }
  return files;
}

export function prefetchManagedBundles(
  host: string, channels: string | null | undefined, platform: NodeJS.Platform = process.platform, runtime?: string,
): Promise<ManagedBundleSources> | undefined {
  // Keep Electron's synchronous ASAR reads and the non-Windows startup path.
  const sources = channels ? [host, channels] : [host];
  if (platform !== 'win32' || sources.some(dir => /(?:^|[\\/])app\.asar(?:\.unpacked)?[\\/]/i.test(dir))) return;
  // Report failures inside the usual per-bundle handling, so a broken IM
  // installation cannot prevent an otherwise healthy host from starting.
  const read = (cache?: DevBundleCache) => Promise.allSettled(sources.map((dir, i) =>
    readLooseSource(dir, i === 0 ? BundleDirectory.Host : BundleDirectory.Channels, cache),
  )).then(([host, channels]) => ({ host, channels }));
  return runtime ? readDevBundles(runtime).then(read) : read();
}

function matchesSource(dir: string, files: Map<string, Buffer>): boolean {
  const directories = new Set<string>();
  for (const file of files.keys()) {
    let parent = path.dirname(file);
    while (parent !== '.' && !directories.has(parent)) {
      directories.add(parent);
      parent = path.dirname(parent);
    }
  }
  let seen = 0;
  function visit(relative: string): boolean {
    const current = path.join(dir, relative);
    if (!fs.lstatSync(current).isDirectory()) return false;
    for (const name of fs.readdirSync(current)) {
      const child = path.join(relative, name);
      if (directories.has(child)) {
        if (!visit(child)) return false;
        continue;
      }
      const bytes = files.get(child);
      if (!bytes) return false;
      const file = path.join(dir, child);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes.length || !fs.readFileSync(file).equals(bytes)) {
        return false;
      }
      seen++;
    }
    return true;
  }
  try {
    return visit('') && seen === files.size;
  } catch {
    return false;
  }
}

function publishCopy(destination: string, files: Map<string, Buffer>): void {
  const staging = fs.mkdtempSync(destination + '-stage-');
  const previous = staging + '-old';
  let moved = false;
  try {
    for (const [relative, bytes] of files) {
      const file = path.join(staging, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
    }
    if (!matchesSource(staging, files)) throw new Error('Bundle verification failed');
    if (fs.lstatSync(destination, { throwIfNoEntry: false })) {
      fs.renameSync(destination, previous);
      moved = true;
    }
    fs.renameSync(staging, destination);
  } catch (error) {
    if (moved) fs.renameSync(previous, destination);
    throw error;
  } finally {
    removeTreeNoFollowSync(staging);
  }
  if (moved) {
    try {
      removeTreeNoFollowSync(previous);
    } catch (error) {
      console.warn('[DshStartup] Could not retire the previous bundle copy', error);
    }
  }
}

type PatchTransform = (original: string) => string;

function prepareCopy(
  source: string, destination: string, name: string, refresh: boolean, prefetched?: SourceResult, transform?: PatchTransform,
): void {
  checkBundle(source, name);
  if (prefetched?.status === 'rejected') throw prefetched.reason;
  const files = prefetched?.value ?? new Map(
    Array.from(sourceFiles(source), file => [file, fs.readFileSync(path.join(source, file))] as const),
  );
  // Verify the selected configuration as part of the same managed copy. A
  // subsequent launch with the default provider restores the shipped bytes.
  if (transform) {
    const file = 'cordis.patch.yml';
    files.set(file, Buffer.from(transform(files.get(file)!.toString('utf8'))));
  }
  if (!refresh && matchesSource(destination, files)) return;
  publishCopy(destination, files);
  console.log('[DshStartup] Rebuilt managed bundle', { name });
}

/** Called only with the host stopped, before restoring or editing the profile. */
export function prepareManagedBundles(
  home: string, host: string, channels: string | null | undefined, refresh: boolean,
  transformHostPatch?: PatchTransform, sources?: ManagedBundleSources,
) {
  const paths = managedBundlePaths(home);
  try {
    assertProfileDirectory(home);
    assertProfileDirectory(paths.root);
    fs.mkdirSync(paths.root, { recursive: true, mode: 0o700 });
    prepareCopy(host, paths.host, DSH_HOST_BUNDLE_NAME, refresh, sources?.host, transformHostPatch);
  } catch (error) {
    if (error instanceof DshStartupError) throw error;
    const code = (error as NodeJS.ErrnoException).code ?? 'invalid';
    console.warn('[DshStartup] Cannot prepare managed host bundle', { code });
    throw new DshStartupError(OpenClawEngineErrorCode.RuntimeFilesMissing,
      `${DSH_HOST_BUNDLE_NAME} (managed copy: ${code})`, error);
  }
  if (channels) {
    try {
      prepareCopy(channels, paths.channels, DSH_CHANNELS_BUNDLE_NAME, refresh, sources?.channels);
      return paths.channels;
    } catch (error) {
      console.warn('[DshStartup] IM bundle unavailable, continuing with chat', error);
    }
  }
  return null;
}
