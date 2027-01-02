import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { dsh } from '../package.json';
import { DshHostBundleEnvVar } from '../src/shared/dshEngine/hostConstants';

const require = createRequire(import.meta.url);
const patch = require(`../scripts/dsh-patches/${dsh.version}/26-win32-cold-start.cjs`);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-module-load-'));
const entry = (name: string) => path.join(root, 'node_modules/@deepseek-ai', name, 'lib/index.js');
const boot = entry('dsh-app-boot');
const otel = entry('dsh-otel');
const plugins = entry('dsh-plugin-manager');
const reporters = path.join(path.dirname(otel), 'lobsterai-reporters.mjs');

beforeAll(() => {
  for (const file of [boot, otel, plugins]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(boot, `
    import { readFile, realpath } from "node:fs/promises";
    function collectInstallationScopePackages(installAnchor, skippedBundles) {
      const links = new Map(), versions = new Map(), declarers = new Map();
      const queue = [{anchor: installAnchor, manifest: rootDeps}];
      for (let next = queue.shift(); next !== void 0; next = queue.shift())
      for (const dep of next.manifest) {
        if (links.has(dep)) continue;
        const dir = next.anchor + "/" + dep;
        const manifestPath = dir + "/package.json";
        let manifest;
        try {
          manifest = skippedBundles.has(dep) ? readProfileManifest("dsh", dir) : readPackageManifest(manifestPath);
        } catch (error) {
          if (!skippedBundles.has(dep)) throw error;
          continue;
        }
        links.set(dep, dir);
        declarers.set(dep, next.anchor);
        versions.set(dep, manifest.version);
\t\tqueue.push({anchor: manifestPath, manifest});
      }
\treturn {
\t\tpackageNames: new Set(links.keys()), declarers
      };
    }
    async function resolve(installAnchor) {
      const {packageNames, declarers} = collectInstallationScopePackages(installAnchor, new Set(["missing"]));
      return {packageNames, declarers};
    }
  `);
  fs.writeFileSync(otel, `
    import { addAbortListener } from "node:events";
    class EventLogReporter { constructor(options) { this.id = options; } }
    //#region lib/types/probe.js
    export const probe = 42;
    //#region lib/types/session-log.js
    class SessionLogReporter extends EventLogReporter {}
    //#region lib/types/index.js
    export function event(options) { return new EventLogReporter(options); }
    export function session(options) { return new SessionLogReporter(options); }
  `);
  fs.writeFileSync(plugins, 'import { execa } from "execa";\n' +
    'export async function launch(args) {\n' + 'if (args) return {child: execa(args)};\n'.repeat(7) + '}');
  patch.apply(root);
  patch.apply(root);
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function resolveGraph(
  rootDeps: string[], readFile: (file: string) => Promise<string>, env: NodeJS.ProcessEnv = {},
  loadLayeredEnv?: () => void,
) {
  const source = fs.readFileSync(boot, 'utf8');
  return runInNewContext(source.slice(source.indexOf('let lobsteraiStartupPool')) +
    '\nloadLayeredEnv?.(); resolve("root")', {
    rootDeps, readFile, loadLayeredEnv, process: { platform: 'win32', env },
    readProfileManifest() { throw new Error('Skipped bundle'); },
  });
}

describe('Windows DSH cold start', () => {
  test('applies the same bounded loader on macOS without changing other targets', () => {
    const mac = require(`../scripts/dsh-patches/${dsh.version}/26-darwin-cold-start.cjs`);
    expect(mac.platform).toBe('darwin');
    expect(mac.apply).toBe(patch.apply);
    expect(patch.platform).toBe('win32');
  });

  test.each([8, 48])('bounds reads to %i and keeps the first declarer even when it finishes last', async limit => {
    const deps = Array.from({ length: 64 }, (_, i) => 'package' + i);
    const env: NodeJS.ProcessEnv = limit === 48
      ? { UV_THREADPOOL_SIZE: '32', [DshHostBundleEnvVar.StartupPool]: '32' }
      : { UV_THREADPOOL_SIZE: '16' };
    let active = 0;
    let peak = 0;
    const reads: string[] = [];
    const result = await resolveGraph([...deps, 'missing'], async file => {
      reads.push(file);
      peak = Math.max(peak, ++active);
      if (file === 'root/package0/package.json') await new Promise(resolve => setImmediate(resolve));
      else await Promise.resolve();
      --active;
      return JSON.stringify(file.includes('/shared/') ? [] : ['shared']);
    }, env);
    expect(env[DshHostBundleEnvVar.StartupPool]).toBeUndefined();
    expect(env.UV_THREADPOOL_SIZE).toBe(limit === 48 ? undefined : '16');
    expect(peak).toBe(limit);
    expect(reads).toHaveLength(deps.length + 1);
    expect([...result.packageNames]).toEqual([...deps, 'shared']);
    expect(result.declarers.get('shared')).toBe('root/package0/package.json');
  });

  test('reserves slots for disk reads only and bounds lookahead over cached entries', async () => {
    const deps = Array.from({ length: 160 }, (_, i) => 'package' + i);
    const slow = Promise.withResolvers<string>();
    const reads: string[] = [];
    const checked: string[] = [];
    // Emulate the synchronous hit path injected later by the Windows source patch.
    const source = fs.readFileSync(boot, 'utf8');
    const graph = runInNewContext(source.slice(source.indexOf('let lobsteraiStartupPool'))
      .replace('await readFile(item.anchor, "utf8")', 'cached(item.anchor) ?? await readFile(item.anchor, "utf8")') +
      '\nresolve("root")', {
      rootDeps: deps,
      process: { platform: 'win32', env: { [DshHostBundleEnvVar.StartupPool]: '32' } },
      cached(file: string) {
        checked.push(file);
        if (checked.length % 3 !== 1) return '[]';
      },
      async readFile(file: string) {
        reads.push(file);
        return reads.length === 1 ? slow.promise : '[]';
      },
    });
    await new Promise(resolve => setImmediate(resolve));
    expect(checked).toHaveLength(96);
    expect(reads).toHaveLength(32);
    slow.resolve('[]');
    expect([...(await graph).packageNames]).toEqual(deps);
    expect(checked).toHaveLength(deps.length);
    expect(reads).toHaveLength(54);
  });

  test('refills the first eight slots while a later group waits and expands parents in order', async () => {
    const deps = Array.from({ length: 64 }, (_, i) => 'package' + i);
    const slow = Promise.withResolvers<string>();
    const reads: string[] = [];
    const result = resolveGraph(deps, async file => {
      reads.push(file);
      if (file === 'root/package12/package.json') return slow.promise;
      return file === 'root/package48/package.json' ? '["shared"]' : '[]';
    }, { [DshHostBundleEnvVar.StartupPool]: '16' });
    await new Promise(resolve => setImmediate(resolve));
    const started = reads.slice();
    slow.resolve('["shared"]');
    const graph = await result;
    expect(started).toEqual(deps.slice(0, 56).map(name => `root/${name}/package.json`));
    expect(graph.declarers.get('shared')).toBe('root/package12/package.json');
    expect(reads).toHaveLength(deps.length + 1);
  });

  test.each([true, false])('observes future read failures before their turn, earlier failure=%s', async earlier => {
    const deps = Array.from({ length: 48 }, (_, i) => 'package' + i);
    const slow = Promise.withResolvers<string>();
    const first = new Error('first group failed');
    const later = new Error('later group failed');
    let laterStarted = false;
    const result = resolveGraph(deps, async file => {
      if (file === 'root/package0/package.json') return slow.promise;
      if (file === 'root/package47/package.json') {
        laterStarted = true;
        throw later;
      }
      return '[]';
    }, { [DshHostBundleEnvVar.StartupPool]: '16' });
    const rejection = expect(result).rejects.toBe(earlier ? first : later);
    // Leave a full event loop turn for an unobserved rejection to surface.
    await new Promise(resolve => setImmediate(resolve));
    const prefetched = laterStarted;
    if (earlier) slow.reject(first);
    else slow.resolve('[]');
    await rejection;
    expect(prefetched).toBe(true);
  });

  test('propagates errors from installed manifests', async () => {
    await expect(resolveGraph(['broken'], async () => '{')).rejects.toThrow();
    await expect(resolveGraph(['unreadable'], async () => { throw new Error('denied'); })).rejects.toThrow('denied');
  });

  test.each([['16', '6'], ['32', '6'], ['32', '32']])('clears default %s before loading tool pool size %s', async (pool, size) => {
    const env: NodeJS.ProcessEnv = { UV_THREADPOOL_SIZE: pool, [DshHostBundleEnvVar.StartupPool]: pool };
    await resolveGraph(['one'], async () => '[]', env, () => {
      expect({ ...env }).toEqual({});
      env.UV_THREADPOOL_SIZE ??= size;
    });
    expect(env).toEqual({ UV_THREADPOOL_SIZE: size });
  });

  test('keeps probes independent of the exporter and both factories synchronous', () => {
    const moved = reporters + '.pending';
    fs.renameSync(reporters, moved);
    try {
      const service = require(otel);
      expect(service.probe).toBe(42);
      fs.renameSync(moved, reporters);
      expect(service.event(1).id).toBe(1);
      expect(service.session(2).id).toBe(2);
    } finally {
      if (fs.existsSync(moved)) fs.renameSync(moved, reporters);
    }
  });

  test('loads execa only on demand and keeps the immediate child handle', async () => {
    const { launch } = require(plugins);
    const dir = path.join(root, 'node_modules/execa');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module","main":"index.js"}');
    fs.writeFileSync(path.join(dir, 'index.js'), 'export const execa = pid => Object.assign(Promise.resolve(0), {pid});');
    const { child } = await launch(42);
    expect(child.pid).toBe(42);
    await expect(child).resolves.toBe(0);
  });

  test('rejects drift before changing the input', () => {
    expect(patch.platform).toBe('win32');
    const original = fs.readFileSync(plugins, 'utf8');
    fs.writeFileSync(plugins, 'export const changed = true;');
    try {
      expect(() => patch.apply(root)).toThrow('Unexpected DSH cold-start patch site');
      expect(fs.readFileSync(plugins, 'utf8')).toBe('export const changed = true;');
    } finally {
      fs.writeFileSync(plugins, original);
    }
  });
});
