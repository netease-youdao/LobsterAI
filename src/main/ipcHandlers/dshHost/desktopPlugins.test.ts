import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { DesktopPluginSource } from '../../../shared/dshEngine/desktopPlugins';
import { matchesDesktopPlugin, readDesktopPlugins } from './desktopPlugins';

let home: string;
let source: string;
let target: string;
const sha = 'ab'.repeat(20);
const save = (dir: string, data: unknown) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(data));
};
const bundle = (name: string) => ({
  name, version: '1.2.3', dsh: { bundle: { patch: './cordis.patch.yml' }, compatibility: { dsh: '0.2.1-rc.2' } },
});
const lock = (specs: Record<string, [string, string]>) => {
  const dependencies = Object.fromEntries(Object.entries(specs).map(([name, [specifier, version]]) => [name, { specifier, version }]));
  writeFileSync(path.join(source, 'pnpm-lock.yaml'), JSON.stringify({ importers: { '.': { dependencies } } }));
};

describe('standalone DSH plugin discovery', () => {
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'desktop-plugin-'));
    source = path.join(home, '.dsh', 'profiles', 'desktop');
    target = path.join(home, 'lobster');
    save(target, {});
  });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });

  test('supports absent and damaged profiles without exposing file contents', async () => {
    expect(await readDesktopPlugins(home, target)).toEqual({ ok: true, plugins: [] });
    mkdirSync(source, { recursive: true });
    writeFileSync(path.join(source, 'package.json'), 'broken');
    expect(await readDesktopPlugins(home, target)).toEqual({ ok: false, plugins: [] });
  });

  test('pins exact versions and commits, skips managed bundles and rechecks conflicts before install', async () => {
    const deps = { 'a-plugin': '^1.0.0', '@demo/work': 'github:Demo/work', '@lobsterai/managed': 'link:.', '../escape': '*' };
    save(source, { dependencies: deps, account: 'not-returned' });
    save(target, { dependencies: { 'a-plugin': '^0.8.0' } });
    for (const name of ['a-plugin', '@demo/work']) save(path.join(source, 'node_modules', name), bundle(name));
    lock({
      'a-plugin': ['^1.0.0', '1.2.3(peer@1)'],
      '@demo/work': ['github:Demo/work', `https://codeload.github.com/demo/work/tar.gz/${sha}(peer@2)`],
    });
    const spec = `github:Demo/work#${sha}`;
    const list = await readDesktopPlugins(home, target);
    expect(list.plugins).toEqual([
      { name: '@demo/work', version: '1.2.3', source: DesktopPluginSource.GitHub, declaredDsh: '0.2.1-rc.2', spec, installed: false },
      { name: 'a-plugin', version: '1.2.3', source: DesktopPluginSource.Registry, declaredDsh: '0.2.1-rc.2', spec: 'a-plugin@1.2.3', installed: true },
    ]);
    expect(await matchesDesktopPlugin(home, target, '@demo/work', spec)).toBe(true);
    expect(await matchesDesktopPlugin(home, target, '@demo/work', 'github:Demo/work')).toBe(false);
    expect(await matchesDesktopPlugin(home, target, 'a-plugin', 'a-plugin@1.2.3')).toBe(false);
    save(target, { dsh: { profile: { bundles: ['@demo/work'] } } });
    expect(await matchesDesktopPlugin(home, target, '@demo/work', spec)).toBe(false);
  });

  test('never forwards an unchecked repo, loose package, credentialed URL, or symlink outside the profile', async () => {
    const deps = { sample: 'github:owner/repo', outside: '^1.2.3', stale: '^1.0.0', url: 'https://secret@example.org' };
    save(source, { dependencies: deps });
    save(path.join(source, 'node_modules', 'sample'), bundle('sample'));
    save(path.join(source, 'node_modules', 'stale'), bundle('stale'));
    save(path.join(home, 'outside'), bundle('outside'));
    symlinkSync(path.join(home, 'outside'), path.join(source, 'node_modules', 'outside'), 'junction');
    lock({
      outside: ['^1.2.3', '1.2.3'], stale: ['^1.0.0', '1.2.5'],
      sample: ['github:owner/repo', `https://codeload.github.com/another/repo/tar.gz/${sha}`],
    });
    const list = await readDesktopPlugins(home, target);
    expect(list.plugins).toHaveLength(4);
    expect(list.plugins.every(item => !item.spec && item.source === DesktopPluginSource.Unknown)).toBe(true);
    expect(JSON.stringify(list)).not.toContain('secret');
    expect(list.plugins.find(p => p.name === 'outside')?.version).toBeUndefined();
  });

  test('requires a user-selected directory containing a bundle with the expected name', async () => {
    save(source, { dependencies: { local: 'link:../../private-folder' } });
    const folder = path.join(home, 'chosen');
    const list = await readDesktopPlugins(home, target);
    expect(list.plugins).toEqual([{ name: 'local', installed: false, source: DesktopPluginSource.Directory }]);
    save(folder, bundle('another'));
    expect(await matchesDesktopPlugin(home, target, 'local', folder)).toBe(false);
    save(folder, { name: 'local' });
    expect(await matchesDesktopPlugin(home, target, 'local', folder)).toBe(false);
    save(folder, bundle('local'));
    expect(await matchesDesktopPlugin(home, target, 'local', folder)).toBe(true);
  });
});
