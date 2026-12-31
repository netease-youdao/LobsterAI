import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';

import { expect, test } from 'vitest';

import {
  CUA_MANIFEST, CUA_RESOURCE, CuaTarget, cuaTrialPatch, pinnedCuaDirectory, verifyCuaTransport, verifyPinnedCuaTransport,
} from '../src/main/libs/dsh/cuaExperiment';
import { managedBundlePaths, prepareManagedBundles } from '../src/main/libs/dsh/dshManagedBundles';

const require = createRequire(import.meta.url);
const { configureCuaPackage, preparePackagedCua } = require('../scripts/dsh-workbench/cua-package.cjs');
const { createPackage, extractFile } = require('@electron/asar');
const version = require('../package.json').dsh.version;

test.each([CuaTarget.AppleSilicon, CuaTarget.Windows])('checks Computer Use in the archived Host bundle for %s', async target => {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-cua-'));
  const write = (file: string, data: string) => {
    const location = path.join(resources, file);
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, data);
  };
  try {
    const source = path.join(resources, 'staging');
    const files: Record<string, string> = {};
    for (const name of ['frame-forwarding.json', 'frame-forwarding.node', 'shared-texture-hop.node', 'shared-texture-ingress.node']) {
      const data = name.endsWith('.json') ? JSON.stringify({ platform: target, protocolVersion: 2 }) : name;
      write('staging/' + name, data);
      files[name] = createHash('sha256').update(data).digest('hex');
    }
    const manifest = { version, target, files };
    write('staging/manifest.json', JSON.stringify(manifest));
    if (target === CuaTarget.AppleSilicon) {
      // An explicit build input can be self-consistent without being an
      // approved Desktop release. Never trust such a directory automatically.
      const pinned = pinnedCuaDirectory(resources);
      expect(pinned).toBe(path.join(resources, 'vendor', CUA_RESOURCE, version, target));
      fs.cpSync(source, pinned, { recursive: true });
      expect(() => verifyPinnedCuaTransport(pinned, version)).toThrow(/Invalid transport/);
      expect(() => verifyPinnedCuaTransport(pinned, version, true)).toThrow(/Invalid transport/);
    }
    const config = {
      extraResources: [] as { from: string; to: string; filter: string[] }[],
      extraMetadata: {},
      mac: { signIgnore: ['existing-setting'] },
    };
    configureCuaPackage(config, '');
    expect(config.extraResources).toHaveLength(0);
    configureCuaPackage(config, source);
    expect(config.extraMetadata).toEqual({ [CUA_MANIFEST]: manifest });
    const [payload] = config.extraResources;
    expect(payload.filter).toEqual(Object.keys(files));
    const ignored = config.mac.signIgnore.map(pattern => new RegExp(pattern));
    expect(config.mac.signIgnore[0]).toBe('existing-setting');
    const native = '/Example.app/Contents/Resources/' + payload.to + '/';
    for (const file of [...payload.filter, 'other.node', 'frame-forwarding.node.extra']) {
      const validMacAddon = target !== CuaTarget.Windows && payload.filter.includes(file) && file.endsWith('.node');
      expect(ignored.some(pattern => pattern.test(native + file))).toBe(validMacAddon);
    }
    for (const name of payload.filter) write(path.join(payload.to, name), fs.readFileSync(path.join(source, name), 'utf8'));
    const backend = target === CuaTarget.Windows ? 'dsh-cua-windows' : 'dsh-cua-macos';
    write('app/package.json', JSON.stringify({ ...config.extraMetadata, dsh: { version } }));
    write('app/dsh-runtime/node_modules/@deepseek-ai/' + backend + '/package.json', JSON.stringify({ version }));
    const bundle = 'dsh-bundles/lobsterai-host/';
    const patch = fs.readFileSync(path.join(process.cwd(), bundle, 'cordis.patch.yml'), 'utf8');
    write('app/' + bundle + 'cordis.patch.yml', patch);
    write('app/' + bundle + 'plugins/cua-transport.mjs', 'export {}');
    const archive = path.join(resources, 'app.asar');
    // asar 3 resolves with the output stream before the last writes have flushed.
    const output = await createPackage(path.join(resources, 'app'), archive);
    await finished(output);
    expect(preparePackagedCua(resources, target)).toEqual(payload.filter
      .filter(file => file.endsWith('.node')).map(file => path.join(resources, payload.to, file)));
    expect(extractFile(archive, path.join(bundle, 'cordis.patch.yml')).toString('utf8')).toBe(patch);
    expect(fs.existsSync(path.join(resources, CUA_RESOURCE, 'lobsterai-host'))).toBe(false);
    expect(() => preparePackagedCua(resources, 'unsupported')).toThrow(/mismatch/);
    expect(() => verifyCuaTransport(source, manifest, target, 'old')).toThrow(/mismatch/);
    write(payload.to + '/shared-texture-hop.node', 'modified');
    expect(() => preparePackagedCua(resources, target)).toThrow(/Invalid transport/);
  } finally {
    fs.rmSync(resources, { recursive: true, force: true });
  }
});

test('applies Computer Use only to the managed Host and restores defaults on the next normal start', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-cua-managed-'));
  const source = path.join(process.cwd(), 'dsh-bundles', 'lobsterai-host');
  const read = (dir: string) => fs.readFileSync(path.join(dir, 'cordis.patch.yml'), 'utf8');
  const original = read(source);
  const { host } = managedBundlePaths(home);
  try {
    prepareManagedBundles(home, source, null, false, cuaTrialPatch);
    expect(read(host)).toBe(cuaTrialPatch(original));
    expect(read(host)).toContain('blockSystemInput: true');
    expect(read(host)).toContain('lobster-cua-transport');
    expect(read(source)).toBe(original);
    expect(() => cuaTrialPatch(read(host))).toThrow(/guard/);
    prepareManagedBundles(home, source, null, false);
    expect(read(host)).toBe(original);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
