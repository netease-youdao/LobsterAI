import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { DSH_CHANNELS_BUNDLE_NAME, DSH_HOST_BUNDLE_NAME } from '../../../shared/dshEngine/hostConstants';
import {
  BundleDirectory, managedBundlePaths, type ManagedBundleSources, prefetchManagedBundles, prepareManagedBundles,
} from './dshManagedBundles';

const require = createRequire(import.meta.url);
const { buildDevBundles } = require('../../../../scripts/dsh-dev-bundles.cjs');
const asset = path.join('plugins', 'nested', 'data.bin');
const hostBytes = Buffer.from([0, 255, 128]);
const channelBytes = Buffer.from([255, 0, 129]);
const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bundles-'));
  tempDirs.push(home);
  const root = path.join(home, BundleDirectory.Root);
  const runtime = path.join(home, 'runtime');
  fs.mkdirSync(path.join(runtime, 'lib'), { recursive: true });
  function bundle(folder: string, name: string, entry: string, bytes: Buffer) {
    const dir = path.join(root, folder);
    fs.mkdirSync(path.dirname(path.join(dir, asset)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: ['./cordis.patch.yml'] } } }));
    fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), '[]');
    fs.writeFileSync(path.join(dir, 'plugins', entry), '// stub');
    fs.writeFileSync(path.join(dir, asset), bytes);
    fs.utimesSync(path.join(dir, asset), 1700000000, 1700000000);
    fs.writeFileSync(path.join(dir, 'plugins', 'skip.test.mjs'), 'test');
    fs.writeFileSync(path.join(dir, 'skip.spec.ts'), 'spec');
    return dir;
  }
  const host = bundle(BundleDirectory.Host, DSH_HOST_BUNDLE_NAME, 'ops-rpc.mjs', hostBytes);
  const channels = bundle(BundleDirectory.Channels, DSH_CHANNELS_BUNDLE_NAME, 'channels-service.mjs', channelBytes);
  await buildDevBundles(root, runtime);
  const archive = path.join(runtime, 'lib', 'lobsterai-bundles.zst');
  return { home, host, channels, runtime, archive };
}

function files(result: ManagedBundleSources['host'] | undefined) {
  if (result?.status !== 'fulfilled') throw new Error('Expected bundle sources to load');
  return result.value;
}

describe('Windows development bundle snapshot', () => {
  test('reads one archive in loose file order and applies the host patch only to the private copy', async () => {
    const { home, host, channels, runtime, archive } = await fixture();
    const loose = await prefetchManagedBundles(host, channels, 'win32');
    const read = vi.spyOn(fs.promises, 'readFile');
    const sources = await prefetchManagedBundles(host, channels, 'win32', runtime);
    expect(read.mock.calls.map(([file]) => file)).toEqual([archive]);
    expect([...files(sources?.host)]).toEqual([...files(loose?.host)]);
    expect([...files(sources?.channels)]).toEqual([...files(loose?.channels)]);
    prepareManagedBundles(home, host, channels, false, text => text + ' # transformed', sources);
    const copies = managedBundlePaths(home);
    for (const [dir, bytes] of [[copies.host, hostBytes], [copies.channels, channelBytes]] as const) {
      expect(fs.readFileSync(path.join(dir, asset))).toEqual(bytes);
      expect(fs.existsSync(path.join(dir, 'plugins', 'skip.test.mjs'))).toBe(false);
      expect(fs.existsSync(path.join(dir, 'skip.spec.ts'))).toBe(false);
    }
    expect(fs.readFileSync(path.join(copies.host, 'cordis.patch.yml'), 'utf8')).toBe('[] # transformed');
    expect(fs.readFileSync(path.join(copies.channels, 'cordis.patch.yml'), 'utf8')).toBe('[]');
    expect(fs.readFileSync(path.join(host, 'cordis.patch.yml'), 'utf8')).toBe('[]');
  });

  test('reads only changed and added files and never publishes deleted entries', async () => {
    const { home, host, channels, runtime, archive } = await fixture();
    const changed = path.join(host, asset);
    const added = path.join(host, 'new.mjs');
    fs.writeFileSync(changed, 'xyz');
    fs.utimesSync(changed, 1700000010, 1700000010);
    fs.writeFileSync(added, 'new');
    fs.unlinkSync(path.join(channels, asset));
    const read = vi.spyOn(fs.promises, 'readFile');
    const sources = await prefetchManagedBundles(host, channels, 'win32', runtime);
    expect(read.mock.calls.map(([file]) => file).sort()).toEqual([archive, changed, added].sort());
    prepareManagedBundles(home, host, channels, false, undefined, sources);
    const copies = managedBundlePaths(home);
    expect(fs.readFileSync(path.join(copies.host, asset), 'utf8')).toBe('xyz');
    expect(fs.readFileSync(path.join(copies.host, 'new.mjs'), 'utf8')).toBe('new');
    expect(fs.existsSync(path.join(copies.channels, asset))).toBe(false);
  });

  test.each(['missing', 'corrupt'])('falls back to loose files when the archive is %s', async state => {
    const { host, channels, runtime, archive } = await fixture();
    if (state === 'missing') fs.unlinkSync(archive);
    else {
      const data = fs.readFileSync(archive);
      data[0] ^= 1;
      fs.writeFileSync(archive, data);
    }
    const loose = await prefetchManagedBundles(host, channels, 'win32');
    const read = vi.spyOn(fs.promises, 'readFile');
    const sources = await prefetchManagedBundles(host, channels, 'win32', runtime);
    expect(files(sources?.host)).toEqual(files(loose?.host));
    expect(files(sources?.channels)).toEqual(files(loose?.channels));
    expect(read.mock.calls.map(([file]) => file)).toContain(path.join(host, asset));
  });

  test('does not read files behind a junction when building the snapshot', async () => {
    const { home, host, channels, runtime, archive } = await fixture();
    const external = path.join(home, 'external');
    const link = path.join(channels, 'plugins', 'linked');
    fs.mkdirSync(external);
    fs.writeFileSync(path.join(external, 'outside.mjs'), 'external');
    fs.symlinkSync(external, link, 'junction');
    fs.unlinkSync(archive);
    const read = vi.spyOn(fs.promises, 'readFile');
    await buildDevBundles(path.dirname(host), runtime);
    const paths = read.mock.calls.map(([file]) => file);
    expect(paths).toContain(path.join(host, asset));
    expect(paths).not.toContain(path.join(link, 'outside.mjs'));
  });

  test('rejects a directory replaced by a junction even when its contents match the snapshot', async () => {
    const { home, host, channels, runtime } = await fixture();
    const original = path.join(home, 'original');
    const nested = path.dirname(path.join(channels, asset));
    fs.renameSync(nested, original);
    fs.symlinkSync(original, nested, 'junction');
    const sources = await prefetchManagedBundles(host, channels, 'win32', runtime);
    expect(sources?.host.status).toBe('fulfilled');
    expect(sources?.channels?.status).toBe('rejected');
  });

  test('does not reuse identical file metadata across swapped or custom bundle names', async () => {
    const { home, host, channels, runtime } = await fixture();
    const read = vi.spyOn(fs.promises, 'readFile');
    const swapped = await prefetchManagedBundles(channels, host, 'win32', runtime);
    expect(files(swapped?.host).get(asset)).toEqual(channelBytes);
    expect(files(swapped?.channels).get(asset)).toEqual(hostBytes);
    const paths = read.mock.calls.map(([file]) => file);
    expect(paths).toContain(path.join(host, asset));
    expect(paths).toContain(path.join(channels, asset));
    const custom = path.join(home, 'custom');
    fs.renameSync(channels, custom);
    const sources = await prefetchManagedBundles(custom, null, 'win32', runtime);
    expect(files(sources?.host).get(asset)).toEqual(channelBytes);
    expect(read.mock.calls.map(([file]) => file)).toContain(path.join(custom, asset));
  });

  test('leaves packaged and non-Windows reads synchronous', async () => {
    const { home, host, channels, runtime } = await fixture();
    const read = vi.spyOn(fs.promises, 'readFile');
    for (const platform of ['darwin', 'linux'] as const) {
      expect(prefetchManagedBundles(host, channels, platform, runtime)).toBeUndefined();
    }
    for (const dir of ['app.asar', 'app.asar.unpacked']) {
      const packaged = path.join(home, dir, BundleDirectory.Root, BundleDirectory.Host);
      expect(prefetchManagedBundles(packaged, null, 'win32', runtime)).toBeUndefined();
    }
    expect(read).not.toHaveBeenCalled();
  });
});
